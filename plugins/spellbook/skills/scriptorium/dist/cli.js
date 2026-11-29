// @bun
// src/scriptorium/backend/cli.ts
import { existsSync as existsSync5, readFileSync as readFileSync8 } from "fs";
import { dirname as dirname7, join as join8 } from "path";

// src/scriptorium/backend/kit/cli.ts
import { resolve as resolve8 } from "path";

// src/kit/workspace/verbs.ts
import { readFileSync as readFileSync7 } from "fs";

// src/kit/cli/registry.ts
import { parseArgs } from "util";

// src/kit/lib/exitOnBrokenPipe.ts
function exitOnBrokenPipe(stream = process.stdout, exit = (code) => process.exit(code)) {
  stream.on("error", (e) => {
    if (e.code === "EPIPE")
      exit(0);
    else
      throw e;
  });
}

// src/kit/lib/printJson.ts
function printJson(data) {
  process.stdout.write(`${JSON.stringify(data)}
`);
}

// src/kit/wire/errors.ts
var EXIT_FOR = {
  usage: 2,
  internal: 1,
  not_found: 5,
  conflict: 6
};
var currentCommand = null;
function setCurrentCommand(command) {
  currentCommand = command;
}
function errorEnvelope(kind, message, extra) {
  return `${JSON.stringify({
    ok: false,
    error: {
      kind,
      exit_code: EXIT_FOR[kind],
      retryable: false,
      message,
      ...extra?.token ? { token: extra.token } : {},
      ...extra?.hint ? { hint: extra.hint } : {},
      ...extra?.choices ? { choices: extra.choices } : {},
      ...extra?.server !== undefined ? { server: extra.server } : {}
    },
    meta: { command: currentCommand }
  })}
`;
}

class CliError extends Error {
  kind;
  extra;
  constructor(kind, message, extra) {
    super(message);
    this.name = "CliError";
    this.kind = kind;
    this.extra = extra;
  }
  get exitCode() {
    return EXIT_FOR[this.kind];
  }
}
function die(message, kind = "usage", extra) {
  throw new CliError(kind, message, extra);
}
function reportCliError(e, err = process.stderr) {
  if (!(e instanceof CliError))
    return null;
  err.write(errorEnvelope(e.kind, e.message, e.extra));
  return e.exitCode;
}

// src/kit/cli/registry.ts
var pipeWatched = false;
var INTERCEPTORS = [
  { name: "--help", runs: "help" },
  { name: "-h", runs: "help" },
  { name: "--version", runs: "version" },
  { name: "-V", runs: "version" }
];
var INTERCEPTOR_CHOICES = INTERCEPTORS.map((i) => i.name).sort((a, b) => Number(b.startsWith("--")) - Number(a.startsWith("--")));
var errCode = (e) => e && typeof e === "object" && ("code" in e) ? String(e.code) : "";
var errMessage = (e) => e instanceof Error ? e.message : String(e);
function defineCli(spec) {
  const cliName = spec.name;
  const optionKeys = Object.keys(spec.options);
  const known = new Set(optionKeys);
  const grammar = spec.grammar ?? "verb-first";
  const globals = [...spec.globalFlags ?? []];
  const hides = new Set(spec.usageHides ?? []);
  for (const g of globals) {
    if (!known.has(g))
      throw new Error(`defineCli(${cliName}): global flag "${g}" is not in options`);
  }
  if ((spec.commands?.length ?? 0) === 0 && spec.root === undefined) {
    throw new Error(`defineCli(${cliName}): give commands, a root, or both`);
  }
  const parseOptions = Object.fromEntries(optionKeys.map((k) => {
    const { default: _d, ...rest } = spec.options[k];
    return [k, rest];
  }));
  const shortToKey = new Map;
  for (const k of optionKeys) {
    const s = spec.options[k]?.short;
    if (s !== undefined)
      shortToKey.set(s, k);
  }
  const acceptedOf = (own) => {
    const set = new Set([...globals, ...own]);
    return optionKeys.filter((k) => set.has(k));
  };
  const toRow = (c, auto) => {
    for (const f of c.flags) {
      if (!known.has(f)) {
        throw new Error(`defineCli(${cliName}): row "${c.name}" names flag "${f}", not in options`);
      }
    }
    for (const f of c.requiredFlags ?? []) {
      if (!c.flags.includes(f))
        throw new Error(`defineCli(${cliName}): row "${c.name}" requires flag "${f}", not one of its own`);
    }
    return {
      name: c.name,
      aliases: [...c.aliases ?? []],
      flags: [...c.flags],
      accepted: acceptedOf(c.flags),
      positionals: c.positionals.map((p) => ({ ...p })),
      describe: c.describe,
      auto,
      rejectHint: c.rejectHint,
      allowPositionals: c.allowPositionals ?? true,
      flagHelp: { ...c.flagHelp ?? {} },
      examples: [...c.examples ?? []],
      required: new Set(c.requiredFlags ?? []),
      check: c.check,
      run: c.run
    };
  };
  const rows = (spec.commands ?? []).map((c) => toRow(c, false));
  const cli = {};
  const autoRows = [
    {
      name: "version",
      flags: [],
      positionals: [],
      describe: "this CLI's {name, version} as JSON (alias: --version, -V)",
      run: async () => {
        printJson(await spec.version());
      }
    },
    {
      name: "schema",
      flags: [],
      positionals: [],
      describe: "this CLI's machine-readable interface (acc declaration v0)",
      run: () => {
        process.stdout.write(`${JSON.stringify(cli.declaration(), null, 2)}
`);
      }
    },
    {
      name: "help",
      flags: [],
      positionals: [{ name: "verb", required: false, variadic: true }],
      describe: "show this message (alias: --help, -h); `help <verb>` shows one verb: its usage, each flag, and examples",
      run: (inv) => {
        const text = inv.pos.length > 0 ? cli.renderVerbHelp(inv.pos.join(" ")) : cli.renderHelp();
        process.stdout.write(text.endsWith(`
`) ? text : `${text}
`);
      }
    }
  ];
  for (const a of autoRows) {
    if (!rows.some((r) => r.name === a.name))
      rows.push(toRow(a, true));
  }
  const rootRow = spec.root === undefined ? undefined : toRow({ ...spec.root, name: "" }, false);
  const byToken = new Map;
  for (const r of rows) {
    for (const t of [r.name, ...r.aliases]) {
      const parts = t.split(" ");
      if (t.trim() !== t || parts.length > 2 || parts.some((p) => p === "" || p.startsWith("-"))) {
        throw new Error(`defineCli(${cliName}): bad command name "${t}"`);
      }
      if (t !== r.name && parts.length !== r.name.split(" ").length) {
        throw new Error(`defineCli(${cliName}): alias "${t}" must nest like "${r.name}"`);
      }
      if (parts.length === 2 && t !== r.name && parts[0] !== r.name.split(" ")[0]) {
        throw new Error(`defineCli(${cliName}): alias "${t}" must share the group of "${r.name}"`);
      }
      if (byToken.has(t))
        throw new Error(`defineCli(${cliName}): "${t}" is defined twice`);
      byToken.set(t, r);
    }
  }
  const subsOf = new Map;
  for (const t of byToken.keys()) {
    const [group, sub] = t.split(" ");
    if (group !== undefined && sub !== undefined) {
      subsOf.set(group, [...subsOf.get(group) ?? [], sub]);
    }
  }
  for (const g of Object.keys(spec.groups ?? {})) {
    if (!subsOf.has(g))
      throw new Error(`defineCli(${cliName}): group "${g}" has no sub-verbs`);
  }
  const paths = [...byToken.keys()];
  const verbs = [...new Set(paths.map((p) => p.split(" ")[0]))];
  const rowFor = (path) => path === "" ? rootRow : byToken.get(path);
  const flagsFor = (path) => [...rowFor(path)?.accepted ?? []].map((k) => `--${k}`).sort();
  const label = (r) => r.name || cliName;
  const rootChoices = (() => {
    const all = [...flagsFor(""), ...INTERCEPTOR_CHOICES];
    const long = all.filter((f) => f.startsWith("--")).sort();
    return [...long, ...all.filter((f) => !f.startsWith("--"))];
  })();
  const renderPositional = (p) => {
    const inner = p.variadic ? `${p.name}...` : p.name;
    return p.required ? `<${inner}>` : `[${inner}]`;
  };
  const renderFlag = (k, required = false) => {
    const flag = spec.options[k]?.type === "boolean" ? `--${k}` : `--${k} ..`;
    return required ? flag : `[${flag}]`;
  };
  const usageLine = (r) => [
    label(r),
    ...r.positionals.map(renderPositional),
    ...r.flags.filter((k) => !hides.has(k)).map((k) => renderFlag(k, r.required.has(k)))
  ].join(" ");
  const expects = (r) => `expects: ${usageLine(r)}`;
  const renderHelp = () => {
    if (spec.help !== undefined)
      return spec.help();
    const listed = [...rootRow ? [rootRow] : [], ...rows];
    const lines = listed.map((r) => [usageLine(r), r.describe]);
    const width = Math.min(Math.max(...lines.map(([u]) => u.length)), 44);
    const body = lines.map(([u, d]) => u.length <= width ? `  ${u.padEnd(width)}  ${d}` : `  ${u}
  ${"".padEnd(width)}  ${d}`).join(`
`);
    const head = spec.summary ? `${cliName} \u2014 ${spec.summary}` : cliName;
    const tokens = `  ${INTERCEPTORS.map((i) => i.name).join(" | ")}  root tokens: help, or {name, version} as JSON`;
    return `${head}

${body}
${tokens}${spec.helpFooter ? `

${spec.helpFooter}` : ""}`;
  };
  const renderRowHelp = (r) => {
    const line = (k) => {
      const value = spec.options[k]?.type === "boolean" ? `--${k}` : `--${k} <${k}>`;
      return [value, r.flagHelp[k] ?? ""];
    };
    const isGlobal = (k) => !r.flags.includes(k) || globals.includes(k);
    const own = r.accepted.filter((k) => !isGlobal(k) && !hides.has(k)).map(line);
    const global = r.accepted.filter(isGlobal).map(line);
    const hidden = r.accepted.filter((k) => !isGlobal(k) && hides.has(k)).map(line);
    const width = Math.min(Math.max(0, ...[...own, ...global, ...hidden].map(([f]) => f.length)), 28);
    const render = (flags) => flags.map(([f, d]) => d === "" ? `  ${f}` : f.length <= width ? `  ${f.padEnd(width)}  ${d}` : `  ${f}
  ${"".padEnd(width)}  ${d}`);
    return [
      `usage: ${usageLine(r)}`,
      ...r.describe !== "" ? ["", r.describe] : [],
      ...own.length > 0 ? ["", "flags:", ...render(own)] : [],
      ...global.length > 0 ? ["", "global flags:", ...render(global)] : [],
      ...hidden.length > 0 ? ["", "also accepted:", ...render(hidden)] : [],
      ...r.examples.length > 0 ? ["", "examples:", ...r.examples.map((e) => `  ${e}`)] : []
    ].join(`
`);
  };
  const renderVerbHelp = (path) => {
    const r = byToken.get(path);
    if (r === undefined)
      return die(`help: no verb "${path}"`, "usage", {
        choices: paths,
        hint: "help with no verb lists them all"
      });
    return renderRowHelp(r);
  };
  const helpOptions = known.has("help") ? undefined : {
    ...parseOptions,
    help: shortToKey.has("h") ? { type: "boolean" } : { type: "boolean", short: "h" }
  };
  const asksForHelp = (row, args) => {
    if (helpOptions === undefined)
      return false;
    try {
      const { tokens } = parseArgs({
        args: [...args],
        options: helpOptions,
        strict: true,
        allowPositionals: row.allowPositionals,
        tokens: true
      });
      return tokens.some((t) => t.kind === "option" && t.name === "help");
    } catch {
      return false;
    }
  };
  const declaration = () => {
    const arg = (k) => ({
      name: `--${k}`,
      type: spec.options[k].type,
      status: "valid"
    });
    const commands = [
      {
        path: [],
        args: [
          ...INTERCEPTORS.map((i) => ({
            name: i.name,
            type: "boolean",
            status: "valid"
          })),
          ...rootRow ? rootRow.accepted.map(arg) : []
        ],
        positionals: rootRow ? rootRow.positionals.map((p) => ({ ...p })) : [{ name: spec.verbPositional ?? "command", required: true }]
      }
    ];
    for (const r of rows) {
      for (const t of [r.name, ...r.aliases]) {
        commands.push({
          path: t.split(" "),
          args: r.accepted.map(arg),
          positionals: r.positionals.map((p) => ({ ...p }))
        });
      }
    }
    const schemaRow = byToken.get("schema");
    return {
      formatVersion: "0",
      provenance: "emitted",
      selfDescription: { args: [schemaRow.name] },
      commands
    };
  };
  const scanPositional = (args, stopAtTerminator) => {
    for (let i = 0;i < args.length; i++) {
      const a = args[i];
      if (a === "--")
        return stopAtTerminator || i + 1 >= args.length ? -1 : i + 1;
      if (a.startsWith("--")) {
        if (a.includes("="))
          continue;
        if (spec.options[a.slice(2)]?.type === "string")
          i++;
        continue;
      }
      if (a.startsWith("-") && a.length > 1) {
        const key = a.length === 2 ? shortToKey.get(a.slice(1)) : undefined;
        if (key !== undefined && spec.options[key]?.type === "string")
          i++;
        continue;
      }
      return i;
    }
    return -1;
  };
  const without = (args, i) => [
    ...args.slice(0, i),
    ...args.slice(i + 1)
  ];
  const noCommand = () => die("expected a command", "usage", {
    choices: [...verbs],
    hint: `run \`${cliName} help\` (or --help) for usage`
  });
  const resolve = (cand, rest) => {
    const subs = subsOf.get(cand);
    if (subs !== undefined) {
      const at = spec.groups?.[cand]?.subVerbAt ?? "adjacent";
      let i = -1;
      if (at === "adjacent") {
        const next = rest[0];
        i = next !== undefined && !next.startsWith("-") ? 0 : -1;
      } else {
        i = scanPositional(rest, true);
      }
      const sub = i >= 0 ? rest[i] : undefined;
      const full = sub === undefined ? undefined : byToken.get(`${cand} ${sub}`);
      if (full !== undefined && sub !== undefined) {
        return { row: full, token: `${cand} ${sub}`, args: without(rest, i) };
      }
      const own = byToken.get(cand);
      if (own !== undefined)
        return { row: own, token: cand, args: rest };
      const extra = { choices: [...subs], hint: `run \`${cliName} help\` for usage` };
      if (sub === undefined) {
        const flag = rest.find((a) => a.startsWith("-") && a !== "--" && a.length > 1);
        if (flag === undefined)
          die(`${cand}: expected a sub-command`, "usage", extra);
        const name = flag.split("=")[0];
        die(`${cand}: expected a sub-command before any flag, got ${name}`, "usage", {
          choices: extra.choices,
          hint: `put the sub-command first: ${cliName} ${cand} <sub-command> ${name}`
        });
      }
      die(`unknown ${cand} sub-command: "${sub}"`, "usage", extra);
    }
    const row = byToken.get(cand);
    if (row === undefined) {
      die(`unknown command "${cand}"`, "usage", {
        choices: [...verbs],
        hint: `run \`${cliName} help\` for usage`
      });
    }
    return { row, token: cand, args: rest };
  };
  const warnDemoted = (row, accepted, tokens) => {
    const end = tokens?.findIndex((t) => t.kind === "option-terminator") ?? -1;
    if (tokens === undefined || end < 0)
      return;
    const demoted = [];
    for (const t of tokens.slice(end + 1)) {
      if (t.kind !== "positional")
        continue;
      const v = t.value;
      let key;
      if (v.startsWith("--"))
        key = v.slice(2).split("=")[0];
      else if (v.length === 2 && v.startsWith("-"))
        key = shortToKey.get(v.slice(1));
      if (key !== undefined && key !== "" && accepted.has(key))
        demoted.push(v);
    }
    if (demoted.length === 0)
      return;
    const which = demoted.join(", ");
    const one = demoted.length === 1;
    const it = one ? "it" : "them";
    const was = one ? "was" : "were";
    const asFlag = one ? "as a flag" : "as flags";
    process.stderr.write(`# warning: ${cliName}${row.name === "" ? "" : ` ${row.name}`}: ${which} after \`--\` ${was} read as text, not ${asFlag}; to use ${it} ${asFlag}, move ${it} before \`--\`
`);
  };
  const runRow = async (row, token, args) => {
    setCurrentCommand(row.name === "" ? null : row.name);
    const name = label(row);
    if (asksForHelp(row, args)) {
      process.stdout.write(`${renderRowHelp(row)}
`);
      return 0;
    }
    const accepted = new Set(row.accepted);
    const choices = row.name === "" ? rootChoices : flagsFor(row.name);
    const flagHint = () => [row.rejectHint, choices.length === 0 ? `${name} takes no flags` : undefined].filter((s) => s !== undefined).join("; ") || undefined;
    let values;
    let positionals;
    let tokens;
    try {
      ({ values, positionals, tokens } = parseArgs({
        args,
        options: parseOptions,
        strict: true,
        allowPositionals: row.allowPositionals,
        tokens: true
      }));
    } catch (e) {
      if (errCode(e) === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
        die(`${name}: ${errMessage(e)}`, "usage", { choices, hint: flagHint() });
      }
      die(`${name}: ${errMessage(e)}`, "usage", { hint: row.rejectHint ?? expects(row) });
    }
    const stray = Object.keys(values).find((k) => !accepted.has(k));
    if (stray !== undefined) {
      die(`--${stray} is not accepted by \`${name}\` (it is a recognized ${cliName} flag, just not this ${row.name === "" ? "command" : "verb"}'s)`, "usage", { choices, hint: flagHint() });
    }
    const required = row.positionals.filter((p) => p.required).length;
    const variadic = row.positionals.some((p) => p.variadic);
    if (positionals.length < required) {
      const missing = row.positionals[positionals.length];
      die(`${name}: missing required <${missing?.name ?? "argument"}>`, "usage", {
        hint: expects(row)
      });
    }
    if (!variadic && positionals.length > row.positionals.length) {
      die(`${name}: unexpected argument ${JSON.stringify(positionals[row.positionals.length])}`, "usage", { hint: row.positionals.length === 0 ? `${name} takes no arguments` : expects(row) });
    }
    const flags = { ...values };
    for (const k of row.accepted) {
      const d = spec.options[k].default;
      if (flags[k] === undefined && d !== undefined) {
        flags[k] = Array.isArray(d) ? [...d] : d;
      }
    }
    for (const k of row.required)
      if (flags[k] === undefined)
        die(`${name}: missing required --${k}`, "usage", { hint: expects(row) });
    const inv = { path: row.name, token, pos: positionals, flags };
    const refused = row.check?.(inv);
    if (refused !== undefined)
      die(`${name}: ${refused}`, "usage", { hint: expects(row) });
    warnDemoted(row, accepted, tokens);
    const out = await row.run(inv);
    return typeof out === "number" ? out : 0;
  };
  const dispatch = async (argv) => {
    if (!pipeWatched) {
      pipeWatched = true;
      exitOnBrokenPipe();
    }
    setCurrentCommand(argv[0] ?? null);
    const first = argv[0];
    const interceptor = INTERCEPTORS.find((i) => i.name === first);
    if (interceptor !== undefined) {
      return runRow(byToken.get(interceptor.runs), interceptor.runs, argv.slice(1));
    }
    if (rootRow !== undefined) {
      if (first !== undefined && (byToken.has(first) || subsOf.has(first))) {
        const r = resolve(first, argv.slice(1));
        return runRow(r.row, r.token, r.args);
      }
      return runRow(rootRow, "", argv);
    }
    if (first === undefined)
      return noCommand();
    let cand;
    let rest;
    if (grammar === "verb-first") {
      if (first === "--") {
        if (argv[1] === undefined)
          return noCommand();
        cand = argv[1];
        rest = ["--", ...argv.slice(2)];
      } else if (first.startsWith("-")) {
        return die(`unknown flag at the root: ${first}`, "usage", {
          choices: [...INTERCEPTOR_CHOICES],
          hint: `commands (each takes its own flags): ${verbs.join(" ")}`
        });
      } else {
        cand = first;
        rest = argv.slice(1);
      }
    } else {
      const i = scanPositional(argv, false);
      if (i < 0) {
        setCurrentCommand(null);
        try {
          parseArgs({ args: argv, options: parseOptions, strict: true, allowPositionals: true });
        } catch (e) {
          die(errMessage(e), "usage", {
            choices: [...INTERCEPTOR_CHOICES],
            hint: `no command given \u2014 commands: ${verbs.join(" ")} (run: ${cliName} help)`
          });
        }
        return noCommand();
      }
      cand = argv[i];
      rest = without(argv, i);
    }
    setCurrentCommand(cand);
    const r = resolve(cand, rest);
    return runRow(r.row, r.token, r.args);
  };
  const main = async (argv) => {
    try {
      return await dispatch(argv);
    } catch (e) {
      const reported = reportCliError(e);
      if (reported !== null)
        return reported;
      return reportCliError(new CliError("internal", errMessage(e))) ?? 1;
    }
  };
  const view = (r) => ({
    name: r.name,
    aliases: r.aliases,
    flags: r.flags,
    accepted: r.accepted,
    positionals: r.positionals,
    describe: r.describe,
    auto: r.auto
  });
  Object.assign(cli, {
    name: cliName,
    main,
    dispatch,
    declaration,
    renderHelp,
    renderVerbHelp,
    usageOf: (path) => {
      const r = rowFor(path);
      return r === undefined ? "" : usageLine(r);
    },
    verbs,
    paths,
    flagsFor,
    recognizedFlags: optionKeys.map((k) => `--${k}`),
    rows: rows.map(view)
  });
  return cli;
}

// src/kit/wire/tailEvents.ts
var DEFAULT_IDLE_MS = 45000;
var DEFAULT_RETRY = { initialMs: 250, maxMs: 5000 };
function parseSseFrame(block) {
  const comments = [];
  const dataLines = [];
  let event = "message";
  let sawData = false;
  for (const line of block.split(`
`)) {
    if (line === "")
      continue;
    if (line.startsWith(":")) {
      comments.push(line.slice(1));
      continue;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" "))
      value = value.slice(1);
    if (field === "data") {
      dataLines.push(value);
      sawData = true;
    } else if (field === "event") {
      event = value;
    }
  }
  if (!sawData)
    return { frame: null, comments };
  return { frame: { event, data: dataLines.join(`
`) }, comments };
}
async function tailEvents(opts) {
  const out = opts.out ?? process.stdout;
  const err = opts.err ?? process.stderr;
  const idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
  const retry = opts.retry ?? DEFAULT_RETRY;
  const cursorPolicy = opts.cursorPolicy ?? "monotonic";
  let cursor = opts.since;
  let epoch = opts.sinceEpoch ?? null;
  let everResolved = false;
  let everConnected = false;
  let firstConnect = true;
  let delay = retry.initialMs;
  let code = 0;
  let ending = "stopped";
  let stopped = false;
  let attempt = null;
  let wakeBackoff = null;
  const stop = (exitCode) => {
    stopped = true;
    code = exitCode;
    attempt?.abort();
    wakeBackoff?.();
  };
  const backoff = (ms) => new Promise((resolveSleep) => {
    if (stopped)
      return resolveSleep();
    const finish = () => {
      clearTimeout(timer);
      wakeBackoff = null;
      resolveSleep();
    };
    const timer = setTimeout(finish, ms);
    wakeBackoff = finish;
  });
  const onSignal = () => stop(0);
  const useSignals = opts.signals !== false;
  if (useSignals) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  const onOutError = (e) => {
    if (e?.code === "EPIPE")
      stop(0);
  };
  const outEmitter = out;
  outEmitter.on?.("error", onOutError);
  const onCallerAbort = () => stop(0);
  opts.signal?.addEventListener("abort", onCallerAbort);
  if (opts.signal?.aborted)
    stop(0);
  const emit = (line) => {
    out.write(`${line}
`);
  };
  const note = (line) => {
    if (line !== null && line !== undefined)
      err.write(`${line}
`);
  };
  try {
    while (!stopped) {
      const base = await opts.resolve();
      if (stopped)
        break;
      if (base === null) {
        const verdict = opts.onUnresolved?.({ everResolved, everConnected }) ?? "retry";
        if (verdict === "stop") {
          ending = "unresolved";
          return code;
        }
        await backoff(delay);
        delay = Math.min(delay * 2, retry.maxMs);
        continue;
      }
      everResolved = true;
      const params = opts.query?.(cursor, firstConnect) ?? {
        since: String(cursor)
      };
      const askedSince = cursor;
      let restartNoted = false;
      let fromTop = false;
      const qs = new URLSearchParams(params).toString();
      const url = `${base}${opts.path}${qs ? `?${qs}` : ""}`;
      attempt = new AbortController;
      const controller = attempt;
      let watchdog = null;
      const resetWatchdog = () => {
        if (idleMs <= 0)
          return;
        if (watchdog !== null)
          clearTimeout(watchdog);
        watchdog = setTimeout(() => controller.abort(), idleMs);
      };
      let res;
      try {
        res = await fetch(url, { signal: controller.signal });
      } catch (e) {
        if (watchdog !== null)
          clearTimeout(watchdog);
        attempt = null;
        if (stopped)
          break;
        note(opts.onDisconnect?.({ cause: "connect-failed", error: e }));
        await backoff(delay);
        delay = Math.min(delay * 2, retry.maxMs);
        continue;
      }
      try {
        if (!res.ok) {
          await opts.onHttpError?.(res);
          await res.body?.cancel().catch(() => {});
          note(opts.onDisconnect?.({ cause: "http", status: res.status }));
          await backoff(delay);
          delay = Math.min(delay * 2, retry.maxMs);
          continue;
        }
        if (!res.body) {
          note(opts.onDisconnect?.({ cause: "no-body", status: res.status }));
          await backoff(delay);
          delay = Math.min(delay * 2, retry.maxMs);
          continue;
        }
        everConnected = true;
        firstConnect = false;
        resetWatchdog();
        const reader = res.body.getReader();
        const decoder = new TextDecoder;
        let buf = "";
        while (!stopped) {
          let chunk;
          try {
            chunk = await reader.read();
          } catch (e) {
            if (!stopped)
              note(opts.onDisconnect?.({ cause: "stream-error", error: e }));
            break;
          }
          if (chunk.done) {
            if (!stopped)
              note(opts.onDisconnect?.({ cause: "stream-end" }));
            break;
          }
          delay = retry.initialMs;
          resetWatchdog();
          buf += decoder.decode(chunk.value, { stream: true });
          for (let sep = buf.indexOf(`

`);sep >= 0; sep = buf.indexOf(`

`)) {
            const block = buf.slice(0, sep);
            buf = buf.slice(sep + 2);
            const { frame, comments } = parseSseFrame(block);
            for (const text of comments)
              note(opts.onComment?.(text));
            if (!frame)
              continue;
            let ev;
            try {
              ev = JSON.parse(frame.data);
            } catch (e) {
              note(opts.onMalformed?.(frame, e));
              continue;
            }
            const n = opts.cursorOf?.(ev);
            let epochReset = false;
            if (opts.epochOf) {
              const next = opts.epochOf(ev);
              if (typeof next === "string") {
                if (epoch !== null && next !== epoch) {
                  cursor = 0;
                  epochReset = true;
                  const line = opts.onEpochChange?.(next) ?? null;
                  if (line !== null)
                    emit(line);
                  if (askedSince > 0 && typeof n === "number" && n > askedSince) {
                    epoch = next;
                    fromTop = true;
                    break;
                  }
                }
                epoch = next;
              }
            }
            if (opts.restartOnReplay === true && !epochReset && !restartNoted && askedSince >= 0 && typeof n === "number" && n <= askedSince) {
              restartNoted = true;
              cursor = 0;
              const line = opts.onEpochChange?.(opts.epochOf?.(ev) ?? "unknown") ?? null;
              if (line !== null)
                emit(line);
            }
            if (typeof n === "number" && Number.isFinite(n)) {
              cursor = cursorPolicy === "assign" ? n : Math.max(cursor, n);
            }
            const accepted = opts.accept?.(ev, frame) ?? true;
            const isTerminal = opts.terminal?.(ev, frame, accepted) ?? false;
            if (accepted || isTerminal && opts.terminalEmitsFiltered === true) {
              const line = opts.render ? opts.render(ev, frame) : frame.data;
              if (line !== null)
                emit(line);
            }
            if (isTerminal) {
              controller.abort();
              ending = "terminal";
              return code;
            }
          }
          if (fromTop) {
            controller.abort();
            break;
          }
        }
      } finally {
        if (watchdog !== null)
          clearTimeout(watchdog);
        attempt = null;
      }
      if (stopped)
        break;
      if (fromTop) {
        delay = retry.initialMs;
        continue;
      }
      await backoff(delay);
      delay = Math.min(delay * 2, retry.maxMs);
    }
    return code;
  } finally {
    if (useSignals) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
    outEmitter.off?.("error", onOutError);
    opts.signal?.removeEventListener("abort", onCallerAbort);
    opts.onEnd?.({ cursor, epoch, reason: ending });
  }
}

// src/kit/wire/tailHandoff.ts
var MONITOR_CAP_MS = 1800000;
var WINDOW_MARGIN_MS = 60000;
var DEFAULT_WINDOW_MS = MONITOR_CAP_MS - WINDOW_MARGIN_MS;
var WINDOW_ENV = "SPELLBOOK_TAIL_WINDOW_MS";
var WINDOW_HELP = "ends itself before Monitor's 30-minute cap with a line naming the next act; a human watching a terminal keeps it open with SPELLBOOK_TAIL_WINDOW_MS=0";
var LOST_AFTER_REFUSALS = 3;
function resolveWindowMs(raw) {
  if (raw === undefined || raw.trim() === "")
    return DEFAULT_WINDOW_MS;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_WINDOW_MS;
}
var RUN_WITH_LAUNCHER = "bun <this skill's directory>/scripts/cli.ts <command>";
var COME_BACK = (why, lead = "To bring it back") => `${why} ${lead}, run ${RUN_WITH_LAUNCHER}; then arm the tail again with no --since, on the session id it prints where there is one (a restarted daemon starts a new event log, so the old bookmark does not apply)`;
function handoff(s, cmd) {
  const base = { spell: s.spell, events: s.events, cursor: s.cursor };
  const stopBase = s.cursor >= 0 ? base : { spell: s.spell, events: s.events };
  switch (s.end) {
    case "stopped":
      return null;
    case "closed":
      return {
        type: "tail.closed",
        ...stopBase,
        ...s.by ? { by: s.by } : {},
        next: "stop",
        command: cmd.comeBack(),
        hint: s.by === "human" ? COME_BACK("the human ended this session on purpose; stop watching, and do not reopen it unless they ask.", "If they ask") : COME_BACK("the session closed; there is nothing left to watch.")
      };
    case "lost":
      return {
        type: "tail.lost",
        ...stopBase,
        next: "stop",
        command: cmd.comeBack(),
        hint: COME_BACK("lost the daemon (it crashed or was killed); nothing is listening.")
      };
    case "event":
      return {
        type: "tail.woke",
        ...base,
        next: "monitor",
        command: cmd.tail({ since: s.cursor, once: false, ...s.epoch ? { epoch: s.epoch } : {} }),
        hint: `handle the event above, then arm Monitor (timeout_ms 1800000) running ${RUN_WITH_LAUNCHER}`
      };
    case "window":
      if (s.presence || s.events > 0)
        return {
          type: "tail.window",
          ...base,
          next: "monitor",
          command: cmd.tail({
            since: s.cursor,
            once: false,
            ...s.epoch ? { epoch: s.epoch } : {}
          }),
          hint: `the window ended before Monitor's cap; arm Monitor (timeout_ms 1800000) running ${RUN_WITH_LAUNCHER}`
        };
      return {
        type: "tail.quiet",
        ...base,
        next: "background",
        command: cmd.tail({ since: s.cursor, once: true, ...s.epoch ? { epoch: s.epoch } : {} }),
        hint: `nothing on the log this window; run ${RUN_WITH_LAUNCHER} as a background Bash task (run_in_background) \u2014 it exits on the next event`
      };
  }
}
function shellQuote(arg) {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;
}
function parseBookmark(token) {
  const at = token.indexOf("@");
  const id = at === -1 ? token : token.slice(0, at);
  const epoch = at === -1 ? "" : token.slice(at + 1);
  if (!/^-?\d+$/.test(id.trim()))
    return null;
  if (at !== -1 && epoch === "")
    return null;
  return { since: Number.parseInt(id, 10), ...epoch ? { epoch } : {} };
}
function readSince(token, o) {
  const min = o.min ?? -1;
  const b = parseBookmark(token);
  if (b !== null && b.since >= min && (b.epoch === undefined || o.epoch))
    return { ok: true, since: b.since, ...b.epoch ? { epoch: b.epoch } : {} };
  const id = min < 0 ? "an event id (an integer; --since=-1 for everything)" : `an event id (an integer, ${min} or more)`;
  const forms = o.epoch ? `${id}, or <id>@<epoch> as a handoff line prints it` : id;
  const why = !o.epoch && token.includes("@") ? `; this spell's log stamps no epoch, so pass the id without the "@\u2026" part` : "";
  return {
    ok: false,
    message: `--since: "${token}" is not a bookmark this tail accepts \u2014 give ${forms}${why}`
  };
}
function commandLine(argv) {
  return argv.map(shellQuote).join(" ");
}
function tailCommand(prefix, since, once, epoch) {
  const mark = epoch ? `${since}@${epoch}` : String(since);
  const at = since < 0 ? [`--since=${mark}`] : ["--since", mark];
  return commandLine([...prefix, ...at, ...once ? ["--once"] : []]);
}
async function tailWithHandoff(tail, h) {
  const out = tail.out ?? process.stdout;
  const windowMs = h.windowMs ?? resolveWindowMs(process.env[WINDOW_ENV]);
  const counts = h.counts ?? (() => true);
  const endOnLost = !h.presence;
  const ac = new AbortController;
  const onCallerAbort = () => ac.abort();
  tail.signal?.addEventListener("abort", onCallerAbort);
  if (tail.signal?.aborted)
    ac.abort();
  let events = 0;
  let cursor = tail.since;
  let epoch = tail.sinceEpoch;
  let frameHasId = false;
  const isLogFrame = (ev, frame) => frameHasId && counts(ev, frame);
  let end = null;
  let closedBy;
  let refusals = 0;
  const finish = (e) => {
    if (end === null)
      end = e;
    ac.abort();
  };
  const timer = h.mode === "watch" && windowMs > 0 ? setTimeout(() => finish("window"), windowMs) : null;
  try {
    const code = await tailEvents({
      ...tail,
      signal: ac.signal,
      restartOnReplay: true,
      cursorOf: (ev) => {
        const n = tail.cursorOf?.(ev);
        frameHasId = typeof n === "number" && Number.isFinite(n);
        return n;
      },
      onUnresolved: (s) => {
        const verdict = tail.onUnresolved?.(s) ?? "retry";
        if (verdict === "stop" && end === null) {
          end = "closed";
          closedBy = h.goneBy?.();
        }
        return verdict;
      },
      render: (ev, frame) => {
        refusals = 0;
        const line = tail.render ? tail.render(ev, frame) : frame.data;
        if (line !== null && isLogFrame(ev, frame))
          events += 1;
        return line;
      },
      terminal: (ev, frame, accepted) => {
        if (tail.terminal?.(ev, frame, accepted)) {
          if (end === null) {
            end = (h.isClosed ?? (() => true))(ev) ? "closed" : "event";
            if (end === "closed")
              closedBy = h.closedBy?.(ev);
          }
          return true;
        }
        if (h.mode === "once" && accepted && isLogFrame(ev, frame)) {
          if (end === null)
            end = "event";
          return true;
        }
        return false;
      },
      onComment: (text) => {
        refusals = 0;
        return tail.onComment?.(text) ?? null;
      },
      onDisconnect: (info) => {
        const line = tail.onDisconnect?.(info) ?? null;
        if (info.cause === "connect-failed") {
          refusals += 1;
          if (endOnLost && refusals >= LOST_AFTER_REFUSALS)
            finish("lost");
        } else {
          refusals = 0;
        }
        return line;
      },
      onEnd: (s) => {
        cursor = s.cursor;
        epoch = s.epoch ?? undefined;
        tail.onEnd?.(s);
      }
    });
    const line = handoff({
      end: end ?? "stopped",
      ...closedBy ? { by: closedBy } : {},
      mode: h.mode,
      events,
      cursor,
      ...epoch ? { epoch } : {},
      presence: h.presence,
      spell: h.spell
    }, h.commands);
    if (line !== null)
      out.write(`${JSON.stringify(line)}
`);
    return code;
  } finally {
    if (timer !== null)
      clearTimeout(timer);
    tail.signal?.removeEventListener("abort", onCallerAbort);
  }
}

// src/kit/workspace/noHome.ts
import { lstatSync, readlinkSync, realpathSync } from "fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "path";

// src/kit/lib/home.ts
import { homedir, userInfo } from "os";
var SCRATCH_HOME = /\/spellbook-test\/run-\d+-[^/]+\/home$/;
function underTest(env = process.env) {
  return env.NODE_ENV === "test" || SCRATCH_HOME.test(env.HOME ?? "");
}
function homeDir() {
  const home = process.env.HOME || homedir();
  if (underTest() && !SCRATCH_HOME.test(home))
    throw new Error(`refusing the real home folder (${home}) in a test run: no scratch HOME was preloaded. ` + "Run `bun test` from the repo root or a spell's folder, whose bunfig.toml preloads " + "src/kit/lib/scratchHome.ts, or pass --preload <repo>/src/kit/lib/scratchHome.ts.");
  return home;
}

// src/kit/workspace/noHome.ts
var hasHomeWorkspace = (app) => app.homeWorkspace !== false;
var DEFAULT_LOCATION_HINT = "name a folder inside a set (`state` lists the sets), or add a folder that exists with `add <folder>`";
var locationHint = (app) => app.locationHint ?? DEFAULT_LOCATION_HINT;
var MAKES_IN_DIR = new Set(["doc.create", "folder.create", "bundle.create"]);
var realOr = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
function notAddedWhole(path, sessionsRoot, appHome) {
  const at = realOr(path);
  const home = realOr(homeDir());
  if (at === home)
    return `${path} is your home folder, which is not added whole`;
  if (at === dirname(at) || home.startsWith(at + sep))
    return `${path} holds your home folder, which is not added whole`;
  const sessions = realOr(sessionsRoot);
  if (at === sessions || at.startsWith(sessions + sep))
    return `${path} is among the sessions' own folders`;
  if (sessions.startsWith(at + sep))
    return `${path} holds the sessions' own folders`;
  if (appHome !== undefined) {
    const own = realOr(appHome);
    if (at === own || at.startsWith(own + sep))
      return `${path} is in the app's own folder (${appHome}), where its sessions live`;
  }
  return null;
}

// src/kit/workspace/verbs/client.ts
import { existsSync as existsSync2, readdirSync as readdirSync2, readFileSync as readFileSync2, statSync as statSync2 } from "fs";
import { dirname as dirname2, join as join3 } from "path";

// src/kit/wire/discovery.ts
import {
  existsSync,
  lstatSync as lstatSync2,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "fs";
import { tmpdir } from "os";
import { join as join2 } from "path";
var SPELL_NAME = /^[a-z][a-z0-9-]*$/;
function pointerPath(spell, id, opts = {}) {
  if (!SPELL_NAME.test(spell))
    throw new Error(`invalid spell name for discovery: ${spell}`);
  if (id !== undefined && (!/^[A-Za-z0-9_.-]+$/.test(id) || id.toLowerCase() === "latest")) {
    throw new Error(`invalid session id for discovery: ${id}`);
  }
  return join2(opts.tmp ?? tmpdir(), `${spell}.${id ?? "latest"}.json`);
}
var LAST_OPENED = "last-opened.json";
var SESSION_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;
function readLastOpened(dir) {
  const path = join2(dir, LAST_OPENED);
  try {
    const st = lstatSync2(path);
    if (!st.isFile())
      return { kind: "untrusted", why: "it is not a plain file" };
    if (!ownedByMe(path))
      return { kind: "untrusted", why: "it is another user's" };
  } catch (e) {
    if (e.code === "ENOENT")
      return { kind: "none" };
    return { kind: "untrusted", why: "it cannot be read" };
  }
  try {
    const id = JSON.parse(readFileSync(path, "utf8"))?.session_id;
    if (typeof id === "string" && SESSION_ID.test(id))
      return { kind: "ok", id };
    return { kind: "untrusted", why: "it names no session" };
  } catch {
    return { kind: "untrusted", why: "it is not valid JSON" };
  }
}
function readPointer(spell, id, opts = {}) {
  const path = pointerPath(spell, id, opts);
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT")
      return id === undefined ? newestLivePointer(spell, opts) : null;
    throw new Error(`cannot read the ${spell} pointer: ${path}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`the ${spell} pointer is not valid JSON: ${path}`);
  }
  if (id === undefined) {
    if (isPointer(parsed) && ownedByMe(path))
      return parsed;
    if (!isPointerShape(parsed))
      throw new Error(`the ${spell} pointer has the wrong shape: ${path}`);
    return newestLivePointer(spell, opts);
  }
  if (!isPointer(parsed))
    throw new Error(`the ${spell} pointer has the wrong shape: ${path}`);
  if (parsed.session_id !== id)
    throw new Error(`the ${spell} pointer for ${id} names another session: ${path}`);
  if (!ownedByMe(path))
    throw new Error(`the ${spell} pointer is another user's: ${path}`);
  return parsed;
}
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}
function ownedByMe(path) {
  const uid = process.getuid?.();
  if (uid === undefined)
    return true;
  try {
    return statSync(path).uid === uid;
  } catch {
    return false;
  }
}
function livePointers(spell, opts = {}) {
  const dir = opts.tmp ?? tmpdir();
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const found = [];
  for (const name of names) {
    if (!name.startsWith(`${spell}.`) || !name.endsWith(".json"))
      continue;
    if (name === `${spell}.latest.json`)
      continue;
    const path = join2(dir, name);
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8"));
      if (!isPointer(parsed) || name !== `${spell}.${parsed.session_id}.json`)
        continue;
      if (!ownedByMe(path) || !pidAlive(parsed.pid))
        continue;
      found.push({ pointer: parsed, at: statSync(path).mtimeMs });
    } catch {}
  }
  return found.sort((a, b) => b.at - a.at).map((f) => f.pointer);
}
function newestLivePointer(spell, opts) {
  return livePointers(spell, opts)[0] ?? null;
}
function isPointerShape(v) {
  if (typeof v !== "object" || v === null)
    return false;
  const p = v;
  return typeof p.url === "string" && typeof p.port === "number" && typeof p.session_id === "string" && typeof p.dir === "string" && typeof p.pid === "number";
}
function isPointer(v) {
  return isPointerShape(v) && Number.isInteger(v.pid) && v.pid > 0;
}

// src/kit/wire/heartbeat.ts
var DEFAULT_HEARTBEAT_MS = 15000;
var MISSED_BEATS = 3;
function tailIdleMs(beatMs) {
  return beatMs * MISSED_BEATS;
}

// src/kit/workspace/heartbeat.ts
var SSE_HEARTBEAT_MS = DEFAULT_HEARTBEAT_MS;
var TAIL_IDLE_MS = tailIdleMs(SSE_HEARTBEAT_MS);
var AGENT_TAIL_PARAM = "agent";
var AGENT_ONCE_PARAM = "once";
var AGENT_ALL_PARAM = "all";
var NOT_PRESENCE_HEADER = "x-spellbook-not-presence";

// src/kit/workspace/verbs/client.ts
var READ_OPS = new Set([
  "diff",
  "notes",
  "search",
  "backlinks",
  "link.check",
  "graph",
  "profiles",
  "profile",
  "profile.check",
  "relations",
  "doctor"
]);
function writesSession(msg, appReads = []) {
  if (msg.op === "image.settings")
    return ["format", "quality", "maxSide"].some((k) => msg[k] !== undefined);
  return !READ_OPS.has(msg.op) && !appReads.includes(msg.op);
}
function daemonRefused(what, status, data) {
  const kind = status === 400 ? "usage" : status === 404 ? "not_found" : status === 409 ? "conflict" : "internal";
  const body = data ?? {};
  const choices = Array.isArray(body.choices) ? body.choices.map(String) : undefined;
  const hint = typeof body.hint === "string" ? body.hint : undefined;
  die(typeof body.error === "string" ? body.error : `${what} failed (HTTP ${status})`, kind, {
    ...hint ? { hint } : {},
    ...choices ? { choices } : {},
    ...data !== null && data !== undefined ? { server: data } : {}
  });
}
function createCliClient(opts) {
  const app = opts.app.name;
  function restorable() {
    const dir = opts.sessionsRoot();
    try {
      return readdirSync2(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync2(join3(dir, e.name, "manifest.json"))).map((e) => ({ id: e.name, at: statSync2(join3(dir, e.name, "manifest.json")).mtimeMs })).sort((a, b) => b.at - a.at).map((e) => e.id);
    } catch {
      return [];
    }
  }
  function endedBy(id) {
    try {
      const m = JSON.parse(readFileSync2(join3(opts.sessionsRoot(), id, "manifest.json"), "utf8"));
      return typeof m.ended?.by === "string" ? m.ended.by : undefined;
    } catch {
      return;
    }
  }
  function newestSession() {
    const r = readLastOpened(dirname2(opts.sessionsRoot()));
    if (r.kind === "none")
      return restorable()[0];
    const why = r.kind === "untrusted" ? r.why : existsSync2(join3(opts.sessionsRoot(), r.id, "manifest.json")) ? null : `it names session ${r.id}, which is no longer saved here`;
    if (why === null && r.kind === "ok")
      return r.id;
    const ids = restorable();
    return die(`the newest ${app} session is unknown: the record of the last one started (${join3(dirname2(opts.sessionsRoot()), LAST_OPENED)}) cannot be trusted: ${why}`, "not_found", {
      hint: ids.length === 0 ? "no session is saved here: run `open <path>`" : "name one with --session (the saved sessions are the choices); opening or restoring a session records it again",
      choices: ids.slice(0, 10)
    });
  }
  function readSession(session) {
    if (session !== undefined && !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(session))
      die(`"${session}" is not a session id`, "usage", {
        hint: "a session id is the session_id that `open` printed"
      });
    const id = session ?? newestSession();
    if (id === undefined)
      return null;
    try {
      return readPointer(app, id, opts.discovery);
    } catch (e) {
      return die(e instanceof Error ? e.message : String(e), "internal");
    }
  }
  function noSession(session) {
    const ids = restorable();
    const id = session ?? newestSession();
    if (id === undefined)
      return {
        message: `no running ${app} session`,
        extra: { hint: "no session has been opened yet: run `open <path>`" }
      };
    if (!ids.includes(id))
      return {
        message: `no ${app} session ${id} is saved here (${opts.sessionsRoot()})`,
        extra: {
          hint: ids.length === 0 ? "no session has been saved here yet: run `open <path>`" : "pass --session one of the saved sessions, or drop it for the most recent",
          choices: ids.slice(0, 10)
        }
      };
    if (endedBy(id) === "human")
      return {
        message: `the human ended session ${id}`,
        extra: {
          hint: `the human ended this session on purpose; do not reopen it unless they ask. If they ask: \`open --restore ${id}\``
        }
      };
    return {
      message: `no running ${app} session ${id}`,
      extra: {
        hint: `no daemon is running for session ${id}, but its work is on disk: bring it back with \`open --restore ${id}\``,
        choices: [id]
      }
    };
  }
  function requireSession(session) {
    const found = readSession(session);
    const s = found !== null && pidAlive(found.pid) ? found : null;
    if (!s) {
      const { message, extra } = noSession(session);
      die(message, "not_found", extra);
    }
    return s;
  }
  async function api(port, method, path, body, extraHeaders = {}) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json", ...extraHeaders } : extraHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    let data = null;
    try {
      data = await res.json();
    } catch {}
    return { status: res.status, data };
  }
  function foldersOf(id) {
    try {
      const m = JSON.parse(readFileSync2(join3(opts.sessionsRoot(), id, "manifest.json"), "utf8"));
      return (m.context ?? []).flatMap((e) => typeof e.root === "string" ? [e.root] : []);
    } catch {
      return [];
    }
  }
  function refuseAmbiguousWrite() {
    const root = opts.sessionsRoot();
    const live = livePointers(app, opts.discovery).filter((p) => existsSync2(join3(root, p.session_id, "manifest.json")));
    if (live.length < 2)
      return;
    const ids = live.map((p) => p.session_id);
    const which = ids.map((id) => {
      const folders = foldersOf(id);
      return `${id} (${folders.length > 0 ? folders.join(", ") : "no folders"})`;
    }).join("; ");
    die(`${live.length} ${app} sessions are running, so a write with no --session could land in another one: name yours`, "usage", {
      token: "ambiguous_session",
      hint: `pass --session <id> with your session's id (the session_id \`open\` printed, and your tail's grounding line), on every write. Live, newest first: ${which}`,
      choices: ids
    });
  }
  async function postCmd(session, msg, o = {}) {
    const writes = writesSession(msg, opts.readOps);
    if (session === undefined && writes)
      refuseAmbiguousWrite();
    const s = requireSession(session);
    const named = (data) => writes ? { ...data, session: s.session_id } : data;
    let status;
    let data;
    try {
      ({ status, data } = await api(s.port, "POST", "/cmd", msg, o.presence === false ? { [NOT_PRESENCE_HEADER]: "1" } : {}));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (msg.op === "close" && (code === "ECONNRESET" || message.includes("ECONNRESET")))
        return named({ ok: true });
      throw err;
    }
    if (status !== 200)
      daemonRefused(msg.op, status, data);
    return data !== null && typeof data === "object" && !Array.isArray(data) ? named(data) : data;
  }
  return {
    restorable,
    endedBy,
    newestSession,
    readSession,
    requireSession,
    api,
    postCmd
  };
}

// src/kit/workspace/verbs/lifecycle.ts
import { spawn as spawn2 } from "child_process";
import { existsSync as existsSync4, mkdirSync as mkdirSync2, readdirSync as readdirSync4, unlinkSync as unlinkSync3 } from "fs";
import { dirname as dirname5, join as join6 } from "path";

// src/kit/wire/daemonLock.ts
import { linkSync, readdirSync as readdirSync3, readFileSync as readFileSync3, unlinkSync as unlinkSync2, writeFileSync as writeFileSync2 } from "fs";
import { join as join4 } from "path";
var DAEMON_LOCK = "daemon.lock";
var SESSION_ID2 = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;
var heldHere = new Set;
var START_SLACK_MS = 1500;
function readRecord(path) {
  let raw;
  try {
    raw = readFileSync3(path, "utf8");
  } catch (e) {
    return e.code === "ENOENT" ? "absent" : "unreadable";
  }
  try {
    const r = JSON.parse(raw);
    if (Number.isInteger(r.pid) && r.pid > 0 && typeof r.nonce === "string" && /^[a-f0-9]{8,64}$/.test(r.nonce) && typeof r.at === "number" && (r.session === undefined || typeof r.session === "string" && SESSION_ID2.test(r.session)))
      return {
        pid: r.pid,
        nonce: r.nonce,
        at: r.at,
        ...r.session !== undefined ? { session: r.session } : {}
      };
  } catch {}
  return "unreadable";
}
function parseEtime(s) {
  const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(s);
  if (!m)
    return null;
  const [, d, h, mi, se] = m;
  return ((Number(d ?? 0) * 24 + Number(h ?? 0)) * 60 + Number(mi)) * 60 + Number(se);
}
var elapsedSeconds = (pid) => {
  try {
    const ps = Bun.spawnSync(["ps", "-o", "etime=", "-p", String(pid)], {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 2000
    });
    return parseEtime(ps.stdout.toString());
  } catch {
    return null;
  }
};
var startedBy = (elapsedS, at, now = Date.now()) => now - elapsedS * 1000 <= at + START_SLACK_MS;
function processCommand(pid) {
  try {
    const ps = Bun.spawnSync(["ps", "-ww", "-o", "command=", "-p", String(pid)], {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 2000
    });
    const out = ps.stdout.toString().trim();
    return ps.exitCode === 0 && out !== "" ? out : null;
  } catch {
    return null;
  }
}
function readDaemonLock(dir) {
  const r = readRecord(join4(dir, DAEMON_LOCK));
  return typeof r === "object" ? r : null;
}

// src/kit/wire/detach.ts
import { spawn } from "child_process";
import { closeSync, mkdirSync, openSync, readFileSync as readFileSync4 } from "fs";
import { dirname as dirname3 } from "path";
function tailOf(path, lines = 12) {
  try {
    return readFileSync4(path, "utf8").split(`
`).slice(-lines).join(`
`).trim();
  } catch {
    return "";
  }
}
function signal(pid, sig) {
  try {
    process.kill(-pid, sig);
    return true;
  } catch {
    try {
      process.kill(pid, sig);
      return true;
    } catch {
      return false;
    }
  }
}
async function killGroup(pid, graceMs) {
  if (!signal(pid, "SIGTERM"))
    return;
  const end = Date.now() + graceMs;
  while (Date.now() < end) {
    if (!signal(pid, 0))
      return;
    await new Promise((r) => setTimeout(r, 25));
  }
  signal(pid, "SIGKILL");
}
async function startDaemon(opts, deps = {}) {
  mkdirSync(dirname3(opts.logFile), { recursive: true });
  const logFd = openSync(opts.logFile, "a");
  let child;
  try {
    child = (deps.spawn ?? spawn)(opts.command, [...opts.args], {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      detached: true,
      stdio: ["ignore", "pipe", logFd]
    });
  } finally {
    closeSync(logFd);
  }
  child.unref();
  const timeoutMs = opts.startTimeoutMs ?? 45000;
  const graceMs = opts.killGraceMs ?? 2000;
  return await new Promise((resolve, reject) => {
    let buf = "";
    let settled = false;
    const settle = (fn) => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.removeAllListeners("data");
      child.stdout?.destroy();
      fn();
    };
    const fail = (message, kill) => settle(() => {
      const pid = child.pid;
      const killed = kill && pid !== undefined ? killGroup(pid, graceMs) : Promise.resolve();
      killed.then(() => {
        const log = tailOf(opts.logFile);
        reject(new Error(log ? `${message}
${log}` : message));
      });
    });
    const timer = setTimeout(() => fail(`daemon start timeout (${timeoutMs / 1000}s)`, true), timeoutMs);
    child.on("error", (e) => fail(`cannot start the daemon: ${e.message}`, false));
    child.on("exit", (code) => fail(`the daemon exited before it was ready (code ${code})`, false));
    child.stdout?.on("data", (chunk) => {
      buf += chunk.toString();
      const nl = buf.indexOf(`
`);
      if (nl < 0)
        return;
      const line = buf.slice(0, nl);
      let ready;
      try {
        const parsed = JSON.parse(line);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error("not an object");
        }
        ready = parsed;
      } catch {
        fail(`the daemon's first line was not a JSON object: ${line.slice(0, 200)}`, true);
        return;
      }
      const pid = child.pid;
      if (pid === undefined)
        fail("the daemon said ready but has no pid", false);
      else
        settle(() => resolve({ pid, ready }));
    });
  });
}

// src/kit/wire/housekeeping.ts
function readSeconds(token) {
  const t = token.trim();
  if (!/^\d+(\.\d+)?$/.test(t) || !Number.isFinite(Number(t)))
    return {
      ok: false,
      message: `"${token}" is not a number of seconds: write one such as 90 or 0.5 (0 or more, no sign or exponent)`
    };
  return { ok: true, seconds: Number(t) };
}
var TIMER_MAX_S = Math.floor((2 ** 31 - 1) / 1000);

// src/kit/workspace/verbs/parse.ts
import { existsSync as existsSync3, readFileSync as readFileSync5, realpathSync as realpathSync2, statSync as statSync3 } from "fs";
import { dirname as dirname4, join as join5, resolve as resolve2, sep as sep2 } from "path";

// src/kit/lib/bundles.ts
var registry = new Map;

// src/kit/lib/docFormat.ts
var DOC_EXTENSIONS = [".md", ".markdown", ".txt", ".json"];
var appKinds = new Map;
function registerDocExtension(extension, format = "markdown") {
  const ext = extension.toLowerCase();
  if (!/^\.[a-z0-9]+$/.test(ext))
    throw new Error(`a document extension is a dot and letters or digits: ${extension}`);
  if (DOC_EXTENSIONS.includes(ext) || isImageName(`x${ext}`))
    throw new Error(`${ext} already has its meaning in the kit`);
  appKinds.set(ext, format);
}
function docExtensions() {
  return [...DOC_EXTENSIONS, ...appKinds.keys()];
}
function isDocName(name) {
  const lower = name.toLowerCase();
  return docExtensions().some((ext) => lower.endsWith(ext));
}
var IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"];
function isImageName(name) {
  const lower = name.toLowerCase();
  return IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}
function isHeicName(name) {
  return /\.(?:heic|heif)$/i.test(name);
}
function isSvgName(name) {
  return /\.svgz?$/i.test(name);
}
var SVG_REFUSED = "SVG is not brought in: an SVG can carry script, which would run inside the app. Export it as PNG or WebP instead.";
var IMAGE_HEAD_BYTES = 64 * 1024;

// src/kit/wire/stdinPeek.ts
import { fstatSync } from "fs";
var STDIN_PEEK_MS = 100;
var POLLIN = 1;
var MSG_PEEK = 2;
var MSG_DONTWAIT = process.platform === "darwin" ? 128 : 64;
var libc;
async function loadLibc() {
  if (libc !== undefined)
    return libc;
  try {
    const { dlopen, FFIType, ptr } = await import("bun:ffi");
    const name = process.platform === "darwin" ? "libc.dylib" : "libc.so.6";
    const { symbols } = dlopen(name, {
      poll: {
        args: [FFIType.ptr, process.platform === "darwin" ? FFIType.u32 : FFIType.u64, FFIType.i32],
        returns: FFIType.i32
      },
      recv: { args: [FFIType.i32, FFIType.ptr, FFIType.u64, FFIType.i32], returns: FFIType.i64 }
    });
    const one = new Uint8Array(1);
    libc = {
      poll: (fds, nfds, timeoutMs) => symbols.poll(ptr(fds), nfds, timeoutMs),
      recvPeek: (fd) => Number(symbols.recv(fd, ptr(one), 1, MSG_PEEK | MSG_DONTWAIT))
    };
  } catch {
    libc = null;
  }
  return libc;
}
async function stdinWaiting(graceMs = STDIN_PEEK_MS) {
  try {
    const st = fstatSync(0);
    if (st.isFile())
      return st.size > 0 ? "text" : "none";
    const fifo = st.isFIFO();
    if (!fifo && !st.isSocket())
      return "none";
    const c = await loadLibc();
    if (!c)
      return process.platform === "darwin" && st.size > 0 ? "text" : "none";
    const pfd = new Int16Array(4);
    pfd[2] = POLLIN;
    const ready = c.poll(pfd, 1, graceMs);
    if (ready === 0)
      return "silent";
    if (ready < 0)
      return "none";
    if (process.platform === "darwin")
      return fstatSync(0).size > 0 ? "text" : "none";
    if (!fifo)
      return c.recvPeek(0) > 0 ? "text" : "none";
    return ((pfd[3] ?? 0) & POLLIN) !== 0 ? "text" : "none";
  } catch {
    return "none";
  }
}

// src/kit/workspace/verbs/parse.ts
var KIT_OPTIONS = {
  against: { type: "string" },
  all: { type: "boolean" },
  "body-file": { type: "string" },
  context: { type: "string" },
  doc: { type: "string" },
  edge: { type: "string" },
  failed: { type: "boolean" },
  focus: { type: "string" },
  for: { type: "string" },
  from: { type: "string" },
  full: { type: "boolean" },
  hunk: { type: "string" },
  hunks: { type: "string" },
  hops: { type: "string" },
  kind: { type: "string" },
  label: { type: "string" },
  limit: { type: "string" },
  "no-open": { type: "boolean" },
  once: { type: "boolean" },
  parent: { type: "string" },
  patch: { type: "boolean" },
  quote: { type: "string" },
  heading: { type: "string" },
  rel: { type: "string" },
  reopen: { type: "boolean" },
  restore: { type: "string" },
  session: { type: "string" },
  since: { type: "string" },
  source: { type: "string" },
  "start-timeout": { type: "string" },
  stdin: { type: "boolean" },
  timeout: { type: "string" },
  untyped: { type: "boolean" },
  "update-links": { type: "boolean" },
  via: { type: "string" },
  kindless: { type: "boolean" },
  bundles: { type: "boolean" },
  within: { type: "string" },
  format: { type: "string" },
  quality: { type: "string" },
  "max-side": { type: "string" }
};
var NO_HOME_OPTIONS = {
  into: { type: "string" }
};

class UsageError extends CliError {
  constructor(message, extra) {
    super("usage", message, extra);
  }
}
var STDIN_SILENT = "open but silent: not read (pass --stdin to wait for text)";
async function versionBody(flags) {
  const verb = "version-new";
  const file = typeof flags["body-file"] === "string" ? flags["body-file"] : undefined;
  if (file !== undefined && flags.stdin === true)
    die(`${verb} takes its text from one place: --body-file or --stdin`, "usage", {
      choices: ["--body-file", "--stdin"]
    });
  let text;
  if (flags.stdin === true)
    text = await new Response(Bun.stdin.stream()).text();
  else {
    const look = await stdinWaiting();
    const waiting = look === "text";
    if (file !== undefined) {
      if (waiting)
        die(`${verb}: text was piped in and --body-file names another: give one`, "usage", {
          hint: "drop the pipe, or pass --stdin instead of --body-file to use the piped text"
        });
      try {
        text = readFileSync5(file, "utf8");
      } catch (e) {
        const code = e && typeof e === "object" && "code" in e ? String(e.code) : "unreadable";
        return die(`${verb}: --body-file ${file} cannot be read (${code})`, "not_found");
      }
    } else if (waiting)
      return die(`${verb}: text was piped in, and nothing was made`, "usage", {
        hint: "text was piped in; pass --stdin to use it as the version's body, or --body-file",
        choices: ["--stdin", "--body-file"]
      });
    else
      return look === "silent" ? { silent: true } : {};
  }
  if (!text.trim())
    die(`${verb}: the text is empty`, "usage", {
      hint: "to copy a version, give no text (no --body-file or --stdin)"
    });
  return { body: text };
}
function parseTailSince(token) {
  const r = readSince(token, { epoch: true });
  if (!r.ok)
    die(r.message, "usage");
  return r.epoch ? { since: r.since, epoch: r.epoch } : { since: r.since };
}
function parseVersion(token, what) {
  const m = /^v?(\d+)$/.exec(token.trim());
  if (!m || Number(m[1]) < 1)
    die(`${what}: "${token}" is not a version: write v1, v2, ...`, "usage", {
      hint: "run: state (each doc lists its versions)"
    });
  return Number(m[1]);
}
function parseCount(token, what) {
  const t = token.trim();
  if (!/^\d+$/.test(t))
    die(`${what}: "${token}" is not a whole number`, "usage");
  return Number(t);
}
function flagSeconds(v, flag, hint, max) {
  if (v === undefined)
    return;
  if (typeof v !== "string")
    die(`open ${flag}: give it once, as a number of seconds`, "usage", { hint });
  const r = readSeconds(v);
  if (!r.ok)
    die(`open ${flag}: ${r.message}`, "usage", { hint });
  if (max !== undefined && r.seconds > max)
    die(`open ${flag}: ${r.seconds} seconds is longer than the longest wait (${max})`, "usage", {
      hint
    });
  return r.seconds;
}
function edgeList(v, verb) {
  if (v === undefined)
    return;
  if (typeof v !== "string")
    die(`${verb} --edge: name at least one edge kind`, "usage");
  const names = v.split(",").map((s) => s.trim()).filter((s) => s !== "");
  if (names.length === 0)
    die(`${verb} --edge: name at least one edge kind`, "usage");
  return names;
}
function parseSide(token, what) {
  const t = token.trim().toLowerCase();
  if (t === "original" || t === "file" || t === "saved")
    return "original";
  return parseVersion(token, what);
}
function callerNamed(argv, e) {
  const path = e && typeof e === "object" && "path" in e ? e.path : null;
  if (typeof path !== "string" || path === "")
    return false;
  for (const arg of argv) {
    const value = arg.startsWith("--") && arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
    if (value === "" || value.startsWith("--"))
      continue;
    if (value === path || resolve2(value) === resolve2(path))
      return true;
  }
  return false;
}
function docArg(token) {
  if (token.includes("/") || existsSync3(resolve2(token)))
    return resolve2(token);
  return token;
}
function pathArg(token, verb) {
  if (token === "~" || token.startsWith("~/")) {
    const meant = token === "~" ? homeDir() : join5(homeDir(), token.slice(2));
    const here = existsSync3(resolve2(token)) ? `; for the ${resolve2(token)} here, write ./${token}` : "";
    die(`${verb}: "${token}" arrived with its ~ unexpanded (quoted, or from a script): nothing was done`, "usage", {
      hint: `write the full path (${meant}), or leave the ~ unquoted for the shell to expand${here}`
    });
  }
  return resolve2(token);
}
function contextPaths(pos, verb = "add") {
  const paths = pos.map((p) => pathArg(p, verb));
  for (const p of paths) {
    let st;
    try {
      st = statSync3(p);
    } catch {
      die(`no such file or folder: ${p}`, "not_found");
    }
    if (!st.isDirectory() && isSvgName(p))
      die(`${SVG_REFUSED} (${p})`, "usage");
    if (!st.isDirectory() && isHeicName(p))
      die(`a HEIC photo is not shown as it is: drop it on the context list, which converts it to JPEG, or export it as JPEG first: ${p}`, "usage");
    if (!st.isDirectory() && !isDocName(p) && !isImageName(p))
      die(`not a document or image the workspace opens: ${p}`, "usage", {
        hint: "add a folder, or a file with one of these extensions",
        choices: [...docExtensions(), ...IMAGE_EXTENSIONS]
      });
  }
  return paths;
}
function defaultWorkspace(paths, cwd) {
  const real = (p) => {
    try {
      return realpathSync2(p);
    } catch {
      return p;
    }
  };
  const folders = paths.filter((p) => statSync3(p).isDirectory()).map(real);
  const only = paths.length === 1 ? folders[0] : undefined;
  let ws = only !== undefined ? only : real(cwd);
  let stepped = false;
  for (;; ) {
    const holder = folders.find((f) => ws === f || ws.startsWith(f + sep2));
    if (holder === undefined)
      break;
    if (dirname4(holder) === holder)
      return;
    ws = dirname4(holder);
    stepped = true;
  }
  const home = real(homeDir());
  if (stepped && (ws === home || home.startsWith(ws + sep2) || ws === dirname4(ws)))
    return;
  return ws;
}
function openingFolder(cwd, sessionsRoot, appHome) {
  const why = notAddedWhole(cwd, sessionsRoot, appHome);
  return why === null ? { path: cwd } : { skipped: why };
}

// src/kit/workspace/verbs/lifecycle.ts
var LOG_KEEP = 10;
function pruneLogs(logDir) {
  let names = [];
  try {
    names = readdirSync4(logDir).filter((n) => /^daemon-\d+-\d+\.log$/.test(n));
  } catch {
    return;
  }
  const byAge = names.sort((a, b) => Number(a.split("-")[1]) - Number(b.split("-")[1]));
  for (const n of byAge.slice(0, Math.max(0, byAge.length - (LOG_KEEP - 1)))) {
    try {
      unlinkSync3(join6(logDir, n));
    } catch {}
  }
}
var DEFAULT_START_TIMEOUT_MS = 45000;
var POINTER_HEAL_MS = 2500;
var ANSWER_MS = 3000;
function createLifecycleCommands(opts, client) {
  const app = opts.app.name;
  const noHome = !hasHomeWorkspace(opts.app);
  const { restorable, readSession, postCmd } = client;
  const answers = (p) => fetch(`http://127.0.0.1:${p.port}/state`, { signal: AbortSignal.timeout(ANSWER_MS) }).then((r) => r.status === 200, () => false);
  function alreadyRunning(id, url) {
    return die(`session ${id} is already running at ${url}`, "conflict", {
      hint: `use it: state --session ${id}`
    });
  }
  async function refuseLockedRestore(id, pid, waitMs) {
    const dir = join6(opts.sessionsRoot(), id);
    const rec = readDaemonLock(dir);
    const since = rec !== null && rec.pid === pid ? rec.at : Date.now();
    const deadline = Math.max(since + waitMs, Date.now() + POINTER_HEAL_MS);
    while (Date.now() < deadline && pidAlive(pid)) {
      const p = readSession(id);
      if (p && p.pid === pid && await answers(p))
        alreadyRunning(id, p.url);
      await Bun.sleep(100);
    }
    if (!pidAlive(pid))
      return die(`session ${id} was held by another daemon (pid ${pid}), which stopped before it answered`, "conflict", { hint: `bring it back: open --restore ${id}` });
    const held = Math.round((Date.now() - since) / 1000);
    const lockPath = join6(dir, DAEMON_LOCK);
    const confirmed = confirmHolder(id, pid, rec);
    if (confirmed === true)
      return die(`session ${id} is held by another daemon (pid ${pid}, for ${held}s), which does not answer (lock: ${lockPath})`, "conflict", {
        hint: `if that daemon is stuck, stop it with \`kill ${pid}\`, then \`open --restore ${id}\` (its lock is then recovered)`
      });
    return die(`session ${id} is locked by pid ${pid}, which does not answer as its daemon (lock: ${lockPath})`, "conflict", {
      hint: `pid ${pid} could not be confirmed as this session's ${app} daemon (${confirmed}), so do not stop it on this word: check it with \`ps -p ${pid} -o command=\`. If it is not this session's daemon, the lock is stale: remove ${lockPath}, then \`open --restore ${id}\``
    });
  }
  function confirmHolder(id, pid, rec) {
    if (rec === null || rec.pid !== pid)
      return "the lock no longer names it";
    if (rec.session !== id)
      return rec.session === undefined ? "the lock does not say which session it was taken for" : `the lock was taken for session ${rec.session}`;
    const cmd = processCommand(pid);
    if (cmd === null)
      return "`ps` cannot say what it is";
    const entry = opts.daemon.args.at(-1);
    if (entry !== undefined && !cmd.includes(entry))
      return `it is not running ${entry}`;
    const restoring = /(?:^|\s)--restore\s+(\S+)/.exec(cmd)?.[1];
    if (restoring !== undefined && restoring !== id)
      return `it is the daemon of session ${restoring}`;
    const e = elapsedSeconds(pid);
    if (e === null)
      return "`ps` cannot say when it started";
    if (!startedBy(e, rec.at))
      return "it started after the lock was taken, so its pid was reused";
    return true;
  }
  async function cmdOpen(pos, flags) {
    const timeoutS = flagSeconds(flags.timeout, "--timeout", "seconds idle before the session closes (default 1800); 0 stands until closed");
    const startTimeoutS = flagSeconds(flags["start-timeout"], "--start-timeout", `seconds to wait for the daemon to start (at least 5, at most ${TIMER_MAX_S})`, TIMER_MAX_S);
    const root = opts.sessionsRoot();
    const opening = noHome && pos.length === 0 && typeof flags.restore !== "string" ? openingFolder(process.cwd(), root, opts.appHome?.()) : null;
    const paths = opening && "path" in opening ? [opening.path] : contextPaths(pos, "open");
    if (typeof flags.restore === "string") {
      const id = flags.restore;
      if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(id))
        die(`"${id}" is not a session id`, "usage", {
          hint: "a session id is the session_id that `open` printed"
        });
      if (!existsSync4(join6(root, id, "manifest.json"))) {
        const saved = restorable();
        die(`no saved session "${id}" under ${root}`, "not_found", {
          choices: saved.sort(),
          ...saved.length === 0 ? { hint: "no saved sessions yet" } : {}
        });
      }
      const live = readSession(id);
      if (live && await answers(live))
        alreadyRunning(id, live.url);
    }
    const daemonArgs = [...opts.daemon.args];
    if (timeoutS !== undefined)
      daemonArgs.push("--timeout", String(flags.timeout).trim());
    if (typeof flags.restore === "string")
      daemonArgs.push("--restore", flags.restore);
    else if (!noHome) {
      const ws = defaultWorkspace(paths, process.cwd());
      if (ws !== undefined)
        daemonArgs.push("--workspace", ws);
    }
    if (opts.daemon.cwd !== undefined && !existsSync4(opts.daemon.cwd))
      die(`${app} cannot start its daemon: the working directory it needs is missing: ${opts.daemon.cwd}`, "internal");
    const logDir = join6(dirname5(root), "logs");
    mkdirSync2(logDir, { recursive: true });
    pruneLogs(logDir);
    const logFile = join6(logDir, `daemon-${Date.now()}-${process.pid}.log`);
    daemonArgs.push("--log", logFile);
    const startTimeoutMs = startTimeoutS !== undefined ? Math.max(5000, Math.round(startTimeoutS * 1000)) : DEFAULT_START_TIMEOUT_MS;
    let hs;
    try {
      ({ ready: hs } = await startDaemon({
        command: opts.daemon.command,
        args: daemonArgs,
        ...opts.daemon.cwd ? { cwd: opts.daemon.cwd } : {},
        env: opts.daemon.env ?? process.env,
        logFile,
        startTimeoutMs
      }));
    } catch (err) {
      die(`${app} daemon failed to start: ${err instanceof Error ? err.message : String(err)}`, "internal", { hint: `daemon log: ${logFile}` });
    }
    if (hs.ok === false && typeof hs.locked_by === "number" && typeof flags.restore === "string")
      await refuseLockedRestore(flags.restore, hs.locked_by, startTimeoutMs);
    if (hs.ok === false)
      daemonRefused("open", hs.status ?? 500, hs);
    let entries = [];
    if (paths.length > 0) {
      const r = await postCmd(hs.session_id, { op: "context.add", paths }, { presence: false });
      entries = r.entries ?? [];
    }
    printJson({
      ...hs,
      ...paths.length > 0 ? { entries } : {},
      ...opening && "skipped" in opening ? {
        entries: [],
        note: `nothing was added: ${opening.skipped}. Add a folder with \`add <folder>\``
      } : {}
    });
    if (!flags["no-open"]) {
      const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
      spawn2(opener, [hs.url], { detached: true, stdio: "ignore" }).unref();
    }
  }
  return { cmdOpen };
}

// src/kit/workspace/verbs/rows/row.ts
var SESSION = ["session"];
var withDoc = (flags) => typeof flags.doc === "string" ? { doc: docArg(flags.doc) } : {};

// src/kit/workspace/verbs/rows/chat.ts
function chatRows({ postCmd, readBody }) {
  return [
    {
      name: "say",
      flags: [...SESSION, "stdin", "body-file", "via"],
      positionals: [{ name: "text", required: false, variadic: true }],
      describe: `post a chat message from the agent (prose: --body-file <path> or --stdin). --via <gesture> says what it came through (default "chat", the kit's only one; an app adds its own): a value the app does not list is stored as sent, and the advisory is printed to stderr`,
      run: async (pos, flags, session) => {
        const text = await readBody(pos, flags, "say");
        const via = typeof flags.via === "string" ? flags.via : undefined;
        const r = await postCmd(session, { op: "say", text, ...via ? { via } : {} });
        if (typeof r.warning === "string")
          process.stderr.write(`${r.warning}
`);
        printJson(r);
      }
    },
    {
      name: "working",
      flags: [...SESSION, "for"],
      positionals: [],
      describe: "say you are still on it: silences the waiting nudge, keeps the human's pulse",
      run: async (_pos, flags, session) => {
        const seconds = typeof flags.for === "string" ? parseCount(flags.for, "working --for") : undefined;
        printJson(await postCmd(session, { op: "working", ...seconds !== undefined ? { seconds } : {} }));
      }
    },
    {
      name: "version-new",
      flags: [...SESSION, "doc", "from", "label", "body-file", "stdin"],
      positionals: [],
      describe: "make a new version from another (--from vN, default: the active one) and print its path; its text is --body-file <path> or --stdin when given, else a copy to edit (text piped in without --stdin is refused, never dropped)",
      run: async (_pos, flags, session) => {
        const from = typeof flags.from === "string" ? parseVersion(flags.from, "--from") : undefined;
        const { body, silent } = await versionBody(flags);
        const r = await postCmd(session, {
          op: "version.new",
          ...withDoc(flags),
          ...from !== undefined ? { from } : {},
          ...typeof flags.label === "string" ? { label: flags.label } : {},
          ...body !== undefined ? { body } : {}
        });
        printJson(silent ? { ...r, stdin: STDIN_SILENT } : r);
      }
    },
    {
      name: "activate",
      flags: [...SESSION, "doc"],
      positionals: [{ name: "vN", required: true }],
      describe: "make a version the active one (the one the human edits and Save writes); only when the human asks",
      run: async (pos, flags, session) => {
        printJson(await postCmd(session, {
          op: "activate",
          version: parseVersion(pos[0] ?? "", "activate"),
          ...withDoc(flags)
        }));
      }
    },
    {
      name: "diff",
      flags: [...SESSION, "doc", "context", "patch"],
      positionals: [{ name: "against", required: true }],
      describe: "compare the active version with another (vN or 'saved' for the file on disk); --patch for plain unified text",
      run: async (pos, flags, session) => {
        const r = await postCmd(session, {
          op: "diff",
          against: parseSide(pos[0] ?? "", "diff"),
          ...withDoc(flags),
          ...typeof flags.context === "string" ? { context: parseCount(flags.context, "--context") } : {}
        });
        if (flags.patch)
          process.stdout.write(String(r.unified ?? ""));
        else
          printJson(r);
      }
    },
    {
      name: "merge",
      flags: [...SESSION, "doc", "hunks"],
      positionals: [{ name: "against", required: true }],
      describe: "take changes from another version into the active one (--hunks 1,3; default: all of them)",
      run: async (pos, flags, session) => {
        const against = parseSide(pos[0] ?? "", "merge");
        const listed = typeof flags.hunks === "string" ? flags.hunks.split(",").map((h) => parseCount(h, "--hunks")) : null;
        const hunks = listed ?? (await postCmd(session, { op: "diff", against, ...withDoc(flags) })).hunks?.map((h) => h.id) ?? [];
        printJson(await postCmd(session, { op: "merge", against, hunks, ...withDoc(flags) }));
      }
    },
    {
      name: "show",
      flags: [...SESSION, "doc", "hunk", "against", "quote", "heading"],
      positionals: [],
      describe: "scroll the human's view to a change (--hunk <id> from diff, --against vN or saved, default saved), a passage of the active version (--quote 'exact text'), or a heading (--heading 'its text', as a link's #anchor names it: the text, a GitHub slug, or Parent#Child for a repeated one); opens the document for them and says so in the chat",
      run: async (_pos, flags, session) => {
        const hunk = typeof flags.hunk === "string" ? parseCount(flags.hunk, "--hunk") : undefined;
        const quote = typeof flags.quote === "string" ? flags.quote : undefined;
        const heading = typeof flags.heading === "string" ? flags.heading : undefined;
        const named = [
          hunk !== undefined,
          quote !== undefined && quote.trim() !== "",
          heading !== undefined && heading.trim() !== ""
        ].filter(Boolean).length;
        if (named !== 1)
          die("show: name one of --hunk <id> (a change), --quote '<exact text>' (a passage) or --heading '<heading>' (a heading)", "usage", {
            hint: "run: diff <vN|saved> (each hunk has an id)"
          });
        if (typeof flags.against === "string" && hunk === undefined)
          die("show: --against goes with --hunk: a quote is found in the active version", "usage");
        printJson(await postCmd(session, {
          op: "show",
          ...withDoc(flags),
          ...hunk !== undefined ? {
            hunk,
            against: typeof flags.against === "string" ? parseSide(flags.against, "--against") : "original"
          } : heading !== undefined ? { heading } : { quote }
        }));
      }
    },
    {
      name: "version-delete",
      flags: [...SESSION, "doc"],
      positionals: [{ name: "vN", required: true }],
      describe: "remove a version and its file (never the active one: activate another first)",
      run: async (pos, flags, session) => {
        printJson(await postCmd(session, {
          op: "version.delete",
          version: parseVersion(pos[0] ?? "", "version-delete"),
          ...withDoc(flags)
        }));
      }
    }
  ];
}

// src/kit/workspace/verbs/rows/notes.ts
function notesRows({ postCmd, readBody }) {
  return [
    {
      name: "note",
      flags: [...SESSION, "doc", "quote", "stdin", "body-file"],
      positionals: [{ name: "text", required: false, variadic: true }],
      describe: "note a passage of the active version (--quote 'exact text'; prose: --body-file or --stdin)",
      run: async (pos, flags, session) => {
        if (typeof flags.quote !== "string" || flags.quote.trim() === "")
          die("note: --quote is required: the exact text the note is about", "usage", {
            hint: "run: state (the active version's path is listed; quote from that file)"
          });
        printJson(await postCmd(session, {
          op: "note.add",
          quote: flags.quote,
          body: await readBody(pos, flags, "note"),
          ...withDoc(flags)
        }));
      }
    },
    {
      name: "notes",
      flags: [...SESSION, "doc", "full"],
      positionals: [],
      describe: "the notes on a document, placed in the active version (--full includes resolved ones)",
      run: async (_pos, flags, session) => {
        printJson(await postCmd(session, {
          op: "notes",
          ...flags.full ? { all: true } : {},
          ...withDoc(flags)
        }));
      }
    },
    {
      name: "note-edit",
      flags: [...SESSION, "doc", "stdin", "body-file"],
      positionals: [
        { name: "id", required: true },
        { name: "text", required: false, variadic: true }
      ],
      describe: "rewrite one of your own notes; its passage stays (prose: --body-file or --stdin). A note the human wrote, or rewrote last, is refused: answer it with note-reply",
      run: async (pos, flags, session) => {
        const [id, ...text] = pos;
        printJson(await postCmd(session, {
          op: "note.edit",
          id,
          body: await readBody(text, flags, "note-edit"),
          ...withDoc(flags)
        }));
      }
    },
    {
      name: "note-reply",
      flags: [...SESSION, "doc", "stdin", "body-file"],
      positionals: [
        { name: "id", required: true },
        { name: "text", required: false, variadic: true }
      ],
      describe: "answer a note: your reply shows with the note and its words stay as written (prose: --body-file or --stdin)",
      run: async (pos, flags, session) => {
        const [id, ...text] = pos;
        printJson(await postCmd(session, {
          op: "note.reply",
          id,
          body: await readBody(text, flags, "note-reply"),
          ...withDoc(flags)
        }));
      }
    },
    {
      name: "note-resolve",
      flags: [...SESSION, "doc", "reopen"],
      positionals: [{ name: "id", required: true }],
      describe: "mark a note dealt with (--reopen puts it back)",
      run: async (pos, flags, session) => {
        printJson(await postCmd(session, {
          op: "note.resolve",
          id: pos[0],
          resolved: !flags.reopen,
          ...withDoc(flags)
        }));
      }
    },
    {
      name: "task",
      flags: [...SESSION, "parent", "stdin", "body-file"],
      positionals: [{ name: "text", required: false, variadic: true }],
      describe: "say you have started something; prints the id to finish it with (--parent <id> when delegating for another task)",
      run: async (pos, flags, session) => {
        printJson(await postCmd(session, {
          op: "task.create",
          title: await readBody(pos, flags, "task"),
          ...typeof flags.parent === "string" ? { parent: flags.parent } : {}
        }));
      }
    },
    {
      name: "task-status",
      flags: SESSION,
      positionals: [
        { name: "id", required: true },
        { name: "status", required: true, variadic: true }
      ],
      describe: "say what step a task is on (picks up a human's open task; for work worth watching)",
      run: async (pos, _flags, session) => {
        printJson(await postCmd(session, {
          op: "task.status",
          id: pos[0],
          detail: pos.slice(1).join(" ")
        }));
      }
    },
    {
      name: "task-done",
      flags: [...SESSION, "failed", "stdin", "body-file"],
      positionals: [
        { name: "id", required: true },
        { name: "outcome", required: false, variadic: true }
      ],
      describe: "mark a task finished, optionally saying what came of it (prose: --body-file <path> or --stdin; --failed marks it failed, and the words say why)",
      run: async (pos, flags, session) => {
        const words = pos.slice(1);
        const given = words.join("").trim() !== "" || flags.stdin === true || typeof flags["body-file"] === "string";
        const outcome = given ? await readBody(words, flags, "task-done") : "";
        printJson(await postCmd(session, {
          op: "task.done",
          id: pos[0],
          ...outcome ? { outcome } : {},
          ...flags.failed ? { failed: true } : {}
        }));
      }
    },
    {
      name: "task-cancel",
      flags: SESSION,
      positionals: [{ name: "id", required: true }],
      describe: "cancel a task you started or one the human asked for",
      run: async (pos, _flags, session) => {
        printJson(await postCmd(session, { op: "task.cancel", id: pos[0] }));
      }
    }
  ];
}

// src/kit/workspace/verbs/rows/reading.ts
import { resolve as resolve3 } from "path";
function readingRows({ postCmd }) {
  return [
    {
      name: "search",
      flags: [...SESSION, "limit"],
      positionals: [{ name: "query", required: true, variadic: true }],
      describe: "search the context: fuzzy on document names, exact in text, reading each document's ACTIVE version (grep sees only the saved file); --limit n caps the results",
      run: async (pos, flags, session) => {
        const query = pos.join(" ").trim();
        if (query === "")
          die("search: the query is empty", "usage");
        const limit = typeof flags.limit === "string" ? parseCount(flags.limit, "search --limit") : undefined;
        if (limit === 0)
          die("search: --limit must be at least 1", "usage");
        printJson(await postCmd(session, {
          op: "search",
          query,
          ...limit !== undefined ? { limit } : {}
        }));
      }
    },
    {
      name: "backlinks",
      flags: [...SESSION, "doc", "edge"],
      positionals: [],
      describe: "what links to a document or an image (--doc: a path, or the open one): each link's source, line, target as written and relations, read from each source's ACTIVE version; a bare link has rel [], an embed (![alt](x.png)) has embed: true; bundles lists apart the bundles it is on (an app's boards: name, noun, and each card's id, line, path as written and subpath), which are not canon; edges lists apart the app's own edges that land on it, when it adds any (edge: its kind, raw: the target as written, key: what carries it), counted in edgeCount, not count; --edge a,b keeps those edge kinds only (link: the body links)",
      run: async (_pos, flags, session) => {
        const edge = edgeList(flags.edge, "backlinks");
        printJson(await postCmd(session, { op: "backlinks", ...withDoc(flags), ...edge ? { edge } : {} }));
      }
    },
    {
      name: "link-check",
      flags: [...SESSION, "edge"],
      positionals: [],
      describe: "check the session's links, in sections: dangling (file, line, the link as written, where it looked), proposed (links broken in a version you proposed, made by the agent and never active, as a move's relink rewrites only the active version: the document, doc (its slug), version, line in that version, the link as written, where it looked, suggest (where the target went, when a move or rename explains the break) and act (the fix, one per version: every broken link of vN fixed in ONE new version, version-new --from vN with vN's --label, then the old proposal deleted, version-delete vN); a link the active version has broken too is in dangling alone; counted as problems), unsupported (a scheme nothing here opens, like op:), duplicates (shared file names, each with a suggested rename, never applied), unusedImages (images in an images/ folder that no link or embed reaches, as an undone paste leaves them; never deleted), symmetry (hints: a relation the world's _relations.json declares symmetric, written one way only, the document linked to not linking back; never a problem), headings (links whose document opens but whose #anchor names no heading in it, a link that is only #heading read against its own document, each with the anchor decoded, the target and the nearest remaining heading, often the heading reworded; counted as problems), and ambiguousHeadings (hints: a bare #anchor naming a repeated heading, which lands on the first; write Parent#Child to name one); references (a bundle's references whose file is gone, an app's board cards: the bundle, the card's id, line, path as written, where it looked, and a sentence saying so; counted as problems); edges (the app's own edges that nothing answers and that are written as a path, with an extension or a leading /, ./ or ../, when it adds any: the edge's kind, the target as written, the key that carries it, where it looked, and its line, from and to when found; counted as problems); unresolved (beside edges: the app's edges that nothing answers and that are not written as a path, such as feature/some-slug, a reference in a convention this tool does not know; the same fields; listed, not counted); leaving (only when the app turns it on: the answer then has a leaving section, absent otherwise; links and edges that land on a file the session does not hold (a link to any of the session's own documents never leaves, whichever set it is in): the source, line, the link as written, edge for an app edge, the target, targetShown and targetSet, the label of the set whose folder holds the target; not a problem); every entry carries set, the id of the set its source is in (the innermost, when sets nest), and sets lists those sets in the context's order with their label and total (what the human's sign counts of the set: unresolved and leaving are not in it), what the human's list groups by; noun, when present, is the app's word for a set; unusedImages, symmetry, ambiguousHeadings, unresolved and leaving are kept out of count, which counts link problems only (leaving is never counted anywhere, but is still yours to read: offer to add the files it lands on); --edge a,b keeps those edge kinds only (link: the body links' sections); reports, exits 0",
      run: async (_pos, flags, session) => {
        const edge = edgeList(flags.edge, "link-check");
        printJson(await postCmd(session, { op: "link.check", ...edge ? { edge } : {} }));
      }
    },
    {
      name: "graph",
      flags: [
        ...SESSION,
        "focus",
        "hops",
        "rel",
        "untyped",
        "kind",
        "kindless",
        "within",
        "limit",
        "bundles",
        "edge"
      ],
      positionals: [],
      describe: "the session's documents and the typed links between them: nodes (path, title, kind, the kind's label, canon, links in and out) and edges (from, to, rel, count; rel [] is an untyped link), read from each document's ACTIVE version. --focus <doc> centres on one, --hops n (0-3, default 1) says how far; --kind a,b keeps documents of those kinds (the matched profile's kind, else the frontmatter type) and drops the rest BEFORE the hop search, so a focus reaches only through those kinds, and documents with no kind go too unless --kindless; --rel a,b keeps links with those relations (--untyped keeps untyped ones too) and keeps every document, though a focus then reaches only along the kept links; --within <folder> keeps one folder; --limit n keeps the n best connected (at most 500). relations and untyped count the links in view before --rel, kinds the documents before --kind; total.links counts links, total.edges folded pairs; warnings says what in the filter matched nothing. --bundles adds the bundles whose type reads references (an app's boards) as nodes of their own kind, not canon (bundle: { noun }), with an edge marked reference: true to each file their cards point at. An app that adds edges of its own has them in edges too, marked edge: <kind> (frontmatter), with edgeKinds counting links per kind (link: the body links); --edge a,b keeps those kinds only",
      run: async (_pos, flags, session) => {
        const list = (v, what) => {
          if (typeof v !== "string")
            return;
          const names = v.split(",").map((s) => s.trim()).filter((s) => s !== "");
          if (names.length === 0)
            die(`graph ${what}: name at least one`, "usage");
          return names;
        };
        const rel = list(flags.rel, "--rel")?.map((r) => r.toLowerCase());
        const kind = list(flags.kind, "--kind");
        const edge = edgeList(flags.edge, "graph");
        const hops = typeof flags.hops === "string" ? parseCount(flags.hops, "graph --hops") : undefined;
        if (hops !== undefined && hops > 3)
          die("graph --hops: at most 3", "usage");
        const limit = typeof flags.limit === "string" ? parseCount(flags.limit, "graph --limit") : undefined;
        if (limit === 0)
          die("graph --limit: must be at least 1", "usage");
        printJson(await postCmd(session, {
          op: "graph",
          ...typeof flags.focus === "string" ? { focus: docArg(flags.focus) } : {},
          ...hops !== undefined ? { hops } : {},
          ...rel ? { rel } : {},
          ...flags.untyped === true ? { untyped: true } : {},
          ...kind ? { kind } : {},
          ...flags.kindless === true ? { kindless: true } : {},
          ...typeof flags.within === "string" ? { within: resolve3(flags.within) } : {},
          ...limit !== undefined ? { limit } : {},
          ...flags.bundles === true ? { bundles: true } : {},
          ...edge ? { edge } : {}
        }));
      }
    },
    {
      name: "profiles",
      flags: SESSION,
      positionals: [],
      describe: "the world's document profiles (_meta/profiles/<kind>.json, the nearest folder's file winning per kind): each kind with its label and canon (false for a kind the world marks not canon), the file it came from and how many documents match it (and how many of those have warnings), the frontmatter types no profile defines, how many documents have no type, and broken profile files with why",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "profiles" }));
      }
    },
    {
      name: "profile",
      flags: [...SESSION, "doc"],
      positionals: [],
      describe: "how one document (--doc: a path, or the open one) matched a profile: its type, kind and canon, the profile's label and the file it came from, its warnings (each with a fix in words), and the fields the profile expects with each one's rule and description; when nothing matched, why; read from its ACTIVE version",
      run: async (_pos, flags, session) => {
        printJson(await postCmd(session, { op: "profile", ...withDoc(flags) }));
      }
    },
    {
      name: "profile-check",
      flags: SESSION,
      positionals: [],
      describe: "every profile warning in the session (file, field, rule, what is wrong and a fix in words), read from each document's ACTIVE version, and every broken profile file with why; a warning never blocks a save; reports, exits 0",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "profile.check" }));
      }
    },
    {
      name: "relations",
      flags: SESSION,
      positionals: [],
      describe: "the world's relation vocabulary (_meta/profiles/_relations.json, the nearest file winning per relation) and how the links use it: files (each vocabulary file, broken ones with why and the line and column), declared (each relation with its label, means, symmetric, inverse, color, the file and how many links use it there), undeclared (relations links use where a vocabulary is in force but does not declare them), used (every relation in use, by count); a broken file defines nothing until fixed",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "relations" }));
      }
    },
    {
      name: "reveal",
      flags: SESSION,
      positionals: [{ name: "path", required: true }],
      describe: "show a path in the file manager; only the session folder and what the context shows, anything else is not_found",
      run: async (pos, _flags, session) => {
        printJson(await postCmd(session, { op: "reveal", path: resolve3(pos[0]) }));
      }
    },
    {
      name: "doctor",
      flags: SESSION,
      positionals: [],
      describe: "what is worth looking at in this session, each finding saying what to do",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "doctor" }));
      }
    },
    {
      name: "close",
      flags: SESSION,
      positionals: [],
      describe: "shut the session down (the manifest stays, for open --restore)",
      run: async (_pos, _flags, session) => {
        const r = await postCmd(session, { op: "close" });
        printJson({ ok: true, sent: "close", session: r.session });
      }
    }
  ];
}

// src/kit/workspace/verbs/rows/session.ts
function sessionRows({
  noHome,
  postCmd,
  cmdOpen,
  cmdState,
  cmdWorkspace,
  cmdImport,
  cmdTail
}) {
  return [
    {
      name: "open",
      flags: ["no-open", "restore", "timeout", "start-timeout"],
      positionals: [{ name: "path", required: false, variadic: true }],
      describe: noHome ? "start a session (opens the browser), adding paths; with none, the current folder is added as a set; prints {url, port, session_id, entries}. --restore <id> brings a saved one back; --timeout <seconds> sets the idle close (default 1800); --timeout 0 stands until closed" : "start a session (opens the browser), adding paths; prints {url, port, session_id, workspace}; the workspace is the folder holding the one folder given, else the current folder, never a set's folder. --restore <id> brings a saved one back; --timeout <seconds> sets the idle close (default 1800); --timeout 0 stands until closed",
      run: (pos, flags) => cmdOpen(pos, flags)
    },
    {
      name: "add",
      flags: SESSION,
      positionals: [{ name: "path", required: true, variadic: true }],
      describe: "add files or folders to the context list (a document, an image, or a folder shown as a set)",
      run: async (pos, _flags, session) => {
        printJson(await postCmd(session, { op: "context.add", paths: contextPaths(pos, "add") }));
      }
    },
    noHome ? {
      name: "import",
      flags: [...SESSION, "into"],
      positionals: [{ name: "file", required: true }],
      describe: "copy a document into --into <folder> (a set, or a folder in one) and show the copy (what dropping a file does); --into is required",
      run: (pos, flags, session) => cmdImport(pos[0], session, typeof flags.into === "string" ? flags.into : undefined)
    } : {
      name: "import",
      flags: SESSION,
      positionals: [{ name: "file", required: true }],
      describe: "copy a document into the workspace folder and show the copy (what dropping a file does)",
      run: (pos, _flags, session) => cmdImport(pos[0], session)
    },
    ...noHome ? [] : [
      {
        name: "workspace",
        flags: SESSION,
        positionals: [{ name: "dir", required: false }],
        describe: "print the workspace (where drops and new top-level documents land), or set it to a folder",
        run: (pos, _flags, session) => cmdWorkspace(pos[0], session)
      }
    ],
    {
      name: "state",
      flags: [...SESSION, "full"],
      positionals: [],
      describe: "the session: context, docs and versions (with paths), tasks, selection, waiting",
      run: (_pos, flags, session) => cmdState(session, flags.full === true)
    },
    {
      name: "tail",
      flags: [...SESSION, "since", "once", "all"],
      positionals: [],
      describe: "the session's events (the human's messages with their selection, new tasks, notes) as JSON lines: wrap with Monitor; its last line names the next act. Events that ask nothing of you (the human opening a document) stay off it; --all includes them",
      run: (_pos, flags, session) => {
        const b = typeof flags.since === "string" ? parseTailSince(flags.since) : { since: -1 };
        return cmdTail(session, b.since, {
          once: flags.once === true,
          all: flags.all === true,
          sinceGiven: typeof flags.since === "string",
          ...b.epoch ? { epoch: b.epoch } : {}
        });
      }
    }
  ];
}

// src/kit/workspace/verbs/rows/structure.ts
import { basename as basename2, dirname as dirname6, resolve as resolve4 } from "path";
function structureRows({ noHome, postCmd }) {
  return [
    {
      name: "new-doc",
      flags: SESSION,
      positionals: [{ name: "path", required: true }],
      describe: noHome ? "create an empty document at <path> (its folder must be a set or a folder in one)" : "create an empty document (its folder must be a set, a folder in one, or the workspace)",
      run: async (pos, _flags, session) => {
        const abs = pathArg(pos[0], "new-doc");
        printJson(await postCmd(session, { op: "doc.create", dir: dirname6(abs), name: basename2(abs) }));
      }
    },
    {
      name: "new-folder",
      flags: SESSION,
      positionals: [{ name: "path", required: true }],
      describe: noHome ? "create a folder at <path> inside a set or a folder in one" : "create a folder inside a set, or in the workspace as a new set",
      run: async (pos, _flags, session) => {
        const abs = pathArg(pos[0], "new-folder");
        printJson(await postCmd(session, { op: "folder.create", dir: dirname6(abs), name: basename2(abs) }));
      }
    },
    {
      name: "rename",
      flags: [...SESSION, "update-links"],
      positionals: [
        { name: "path", required: true },
        { name: "name", required: true }
      ],
      describe: "rename a document or folder in place; prints `broken`, the links the rename broke (each document, line, the link as written and as it would be written) (wiki links it broke under `wiki`, never rewritten), which `relink` updates, or with --update-links updates them in the same act and prints them as `links`",
      run: async (pos, flags, session) => {
        printJson(await postCmd(session, {
          op: "rename",
          path: resolve4(pos[0]),
          name: pos[1],
          ...flags["update-links"] === true ? { updateLinks: true } : {}
        }));
      }
    },
    {
      name: "move",
      flags: [...SESSION, "update-links"],
      positionals: [
        { name: "path", required: true },
        { name: "into", required: true }
      ],
      describe: "move a document or folder into another folder (a real move on disk); prints `broken`, the links the move broke (wiki links it broke under `wiki`, never rewritten), which `relink` updates, or with --update-links updates them in the same act and prints them as `links`",
      run: async (pos, flags, session) => {
        printJson(await postCmd(session, {
          op: "move",
          path: resolve4(pos[0]),
          into: resolve4(pos[1]),
          ...flags["update-links"] === true ? { updateLinks: true } : {}
        }));
      }
    },
    {
      name: "relink",
      flags: SESSION,
      positionals: [],
      describe: "update the links the last rename, move or set made from a document broke (its `broken`), each rewritten from its own document with its label, ?rel= and #anchor kept, as part of that act: one undo puts back both. Refused once anything else has changed the context's shape. A document open with unsaved edits keeps them, unsaved",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "relink" }));
      }
    },
    {
      name: "describe-image",
      flags: [...SESSION, "source", "label"],
      positionals: [{ name: "image", required: true }],
      describe: "start an image's description: writes its sidecar <image>.md beside it (type: image, --source user|web and that origin's fields, default user) and prints a new version's path to write the description into",
      run: async (pos, flags, session) => {
        printJson(await postCmd(session, {
          op: "image.describe",
          image: resolve4(pos[0]),
          ...typeof flags.source === "string" ? { source: flags.source } : {},
          ...typeof flags.label === "string" ? { label: flags.label } : {}
        }));
      }
    },
    {
      name: "image-settings",
      flags: [...SESSION, "format", "quality", "max-side"],
      positionals: [],
      describe: "the app's image import settings, the same for every session: how an image the user drops or pastes in is written. With no flags, prints them; --format keep|webp, --quality 1-100 (WebP, and a JPEG made smaller), --max-side <px>|none (the longest side, never enlarged) set the ones given. The user's preference: change it only when they ask; the change is said in their chat",
      run: async (_pos, flags, session) => {
        printJson(await postCmd(session, {
          op: "image.settings",
          ...typeof flags.format === "string" ? { format: flags.format } : {},
          ...typeof flags.quality === "string" ? { quality: flags.quality } : {},
          ...typeof flags["max-side"] === "string" ? { maxSide: flags["max-side"] } : {}
        }));
      }
    }
  ];
}

// src/kit/workspace/verbs/tail.ts
import { readFileSync as readFileSync6, statSync as statSync4 } from "fs";
import { basename as basename3, resolve as resolve5 } from "path";
function createTailCommands(opts, client) {
  const app = opts.app.name;
  const { endedGraceMs } = opts;
  const noHome = !hasHomeWorkspace(opts.app);
  const { endedBy, newestSession, readSession, requireSession, api, postCmd } = client;
  async function cmdState(session, full) {
    const s = requireSession(session);
    const { status, data } = await api(s.port, "GET", `/state${full ? "?full=1" : ""}`);
    if (status !== 200)
      daemonRefused("state", status, data);
    printJson(data);
  }
  async function cmdWorkspace(dir, session) {
    if (dir === undefined) {
      const s = requireSession(session);
      const { status, data } = await api(s.port, "GET", "/state");
      if (status !== 200)
        daemonRefused("workspace", status, data);
      printJson({ workspace: data.workspace });
      return;
    }
    const abs = resolve5(dir);
    let st;
    try {
      st = statSync4(abs);
    } catch {
      die(`no such folder: ${abs}`, "not_found");
    }
    if (!st.isDirectory())
      die(`the workspace must be a folder: ${abs}`, "usage");
    printJson(await postCmd(session, { op: "workspace.set", path: abs }));
  }
  async function cmdImport(file, session, into) {
    if (noHome && into === undefined)
      die(`import: name the folder the copy goes in with --into <folder>: ${app} has no default folder`, "usage", { hint: locationHint(opts.app) });
    const abs = resolve5(file);
    let st;
    try {
      st = statSync4(abs);
    } catch {
      die(`no such file: ${abs}`, "not_found");
    }
    if (st.isDirectory())
      die(`${abs} is a folder: a folder cannot be imported`, "usage", {
        hint: "add it with `add <folder>` instead"
      });
    if (!st.isFile() || !isDocName(abs))
      die(`not a document the workspace opens: ${abs}`, "usage", { choices: docExtensions() });
    printJson(await postCmd(session, {
      op: "import",
      name: basename3(abs),
      text: readFileSync6(abs, "utf8"),
      ...into !== undefined ? { dir: resolve5(into) } : {}
    }));
  }
  let disconnected = false;
  async function cmdTail(session, since, o) {
    let boundId = session;
    const reArm = session !== undefined || o.sinceGiven;
    let endedSeen;
    let grounded = o.sinceGiven;
    const pin = () => [
      ...boundId !== undefined ? ["--session", boundId] : [],
      ...o.all ? ["--all"] : []
    ];
    return await tailWithHandoff({
      resolve: () => {
        const s = readSession(boundId);
        if (!s)
          return null;
        if (!boundId)
          boundId = s.session_id;
        if (!grounded) {
          grounded = true;
          process.stdout.write(`${JSON.stringify({ type: "grounding", spell: app, session_id: s.session_id, port: s.port })}
`);
        }
        return `http://127.0.0.1:${s.port}`;
      },
      onUnresolved: ({ everResolved }) => {
        if (everResolved || reArm)
          return "stop";
        const newest = newestSession();
        const by = newest !== undefined ? endedBy(newest) : undefined;
        if (newest !== undefined && by === "agent") {
          boundId = newest;
          return "stop";
        }
        if (newest !== undefined && by !== undefined) {
          const now = Date.now();
          if (endedSeen?.id !== newest) {
            endedSeen = { id: newest, at: now };
            process.stderr.write(`# session ${newest} was ended (by ${by}); waiting ${Math.round(endedGraceMs / 1000)}s for a new one before stopping...
`);
          }
          if (now - endedSeen.at >= endedGraceMs) {
            boundId = newest;
            return "stop";
          }
          return "retry";
        }
        endedSeen = undefined;
        process.stderr.write(`# no session yet, retrying...
`);
        return "retry";
      },
      path: "/events",
      since,
      query: (cursor) => ({
        since: String(cursor),
        [AGENT_TAIL_PARAM]: "1",
        ...o.once ? { [AGENT_ONCE_PARAM]: "1" } : {},
        ...o.all ? { [AGENT_ALL_PARAM]: "1" } : {}
      }),
      ...o.epoch ? { sinceEpoch: o.epoch } : {},
      cursorOf: (ev) => typeof ev.id === "number" ? ev.id : undefined,
      epochOf: (ev) => typeof ev.epoch === "string" ? ev.epoch : undefined,
      onEpochChange: (epoch) => JSON.stringify({ type: "epoch.changed", epoch }),
      terminal: (ev) => ev.type === "closed",
      idleMs: TAIL_IDLE_MS,
      onComment: () => {
        if (!disconnected)
          return `: ${app}-keepalive`;
        disconnected = false;
        return JSON.stringify({ type: "tail.reconnected" });
      },
      onDisconnect: ({ cause, status }) => {
        if (disconnected)
          return null;
        disconnected = true;
        return JSON.stringify({
          type: "tail.disconnected",
          cause,
          ...status !== undefined ? { status } : {},
          note: "retrying; the session may have closed or crashed"
        });
      }
    }, {
      spell: app,
      mode: o.once ? "once" : "watch",
      presence: false,
      closedBy: (ev) => typeof ev.by === "string" ? ev.by : undefined,
      goneBy: () => boundId !== undefined ? endedBy(boundId) : undefined,
      commands: {
        tail: ({ since: at, once, epoch }) => tailCommand(["tail", ...pin()], at, once, epoch),
        comeBack: () => commandLine(["open", "--restore", boundId ?? "<id>", "--no-open"])
      }
    });
  }
  return { cmdState, cmdWorkspace, cmdImport, cmdTail };
}

// src/kit/workspace/verbs.ts
var DASH_HINT = "for free text containing dashes, put it after a bare --";
function createWorkspaceCli(opts) {
  const app = opts.app.name;
  const endedGraceMs = opts.tailEndedGraceMs ?? DEFAULT_START_TIMEOUT_MS;
  const noHome = !hasHomeWorkspace(opts.app);
  const options = {
    ...KIT_OPTIONS,
    ...noHome ? NO_HOME_OPTIONS : {},
    ...opts.options ?? {}
  };
  const client = createCliClient(opts);
  const { requireSession, postCmd } = client;
  async function readBody(pos, flags, verb) {
    const sources = [
      pos.length > 0,
      flags.stdin === true,
      typeof flags["body-file"] === "string"
    ].filter(Boolean).length;
    if (sources !== 1)
      die(sources === 0 ? `${verb} needs text` : `${verb} takes its text from exactly one place: arguments, --stdin or --body-file`, "usage", {
        hint: "give the text as arguments, or prose through --body-file <path> / --stdin (never an unquoted heredoc)",
        choices: ["--stdin", "--body-file"]
      });
    let text;
    if (flags.stdin === true)
      text = await new Response(Bun.stdin.stream()).text();
    else if (typeof flags["body-file"] === "string")
      text = readFileSync7(flags["body-file"], "utf8");
    else
      text = pos.join(" ");
    if (!text.trim())
      die(`${verb}: the text is empty`, "usage");
    return text.trim();
  }
  const { cmdOpen } = createLifecycleCommands(opts, client);
  const { cmdState, cmdWorkspace, cmdImport, cmdTail } = createTailCommands({ app: opts.app, endedGraceMs }, client);
  const helpers = {
    app,
    SESSION: ["session"],
    sessionOf: (inv) => typeof inv.flags.session === "string" ? inv.flags.session : undefined,
    postCmd,
    requireSession,
    readBody,
    docArg,
    pathArg,
    printJson
  };
  const on = (h) => (inv) => {
    const flags = inv.flags;
    return h(inv.pos, flags, typeof flags.session === "string" ? flags.session : undefined);
  };
  const rowNeeds = {
    noHome,
    readBody,
    postCmd,
    cmdOpen,
    cmdState,
    cmdWorkspace,
    cmdImport,
    cmdTail
  };
  const ROWS = [
    ...sessionRows(rowNeeds),
    ...chatRows(rowNeeds),
    ...notesRows(rowNeeds),
    ...structureRows(rowNeeds),
    ...readingRows(rowNeeds)
  ];
  const SESSION_HELP = {
    session: "the session to talk to (default: the most recent; a write is refused without it while several sessions are running)"
  };
  const kitCommands = ROWS.map((r) => ({
    ...r,
    run: on(r.run),
    rejectHint: DASH_HINT,
    flagHelp: SESSION_HELP
  }));
  const appCommands = (opts.commands?.(helpers) ?? []).map((c) => ({
    ...c,
    flagHelp: { ...SESSION_HELP, ...c.flagHelp },
    rejectHint: c.rejectHint ?? DASH_HINT
  }));
  const cli = defineCli({
    name: app,
    ...opts.summary ? { summary: opts.summary } : {},
    options,
    commands: [...kitCommands, ...appCommands],
    grammar: "flags-anywhere",
    verbPositional: "verb",
    usageHides: ["session"],
    version: opts.version,
    helpFooter: `  Add --session <id> to any verb that talks to a session (default: most recent).
  Each verb accepts only the flags on its row.

  Output: JSON on stdout, one document per answer, except tail (one JSON line
  per event) and help (prose). tail's stderr also carries \`: ${app}-keepalive\`
  lines while the stream is quiet, and \`# \` status lines while it waits: not
  JSON, so a reader of both streams skips any line starting with \`:\` or \`#\`.
  Failures: one JSON envelope on stderr, exit 2 = usage, 1 = internal, 5 = not
  found, 6 = conflict. tail waits for a session rather than failing, and ends 0
  when its session closes; with no --session, it follows the newest session,
  and if the human or the idle timeout ended it and no new one comes up within
  open's default start timeout (${DEFAULT_START_TIMEOUT_MS / 1000} s), it ends 0 with tail.closed saying who
  ended it; ended by the agent, it ends at once. tail
  ${WINDOW_HELP}.${opts.helpFooter ? `

${opts.helpFooter}` : ""}`
  });
  async function run(argv) {
    try {
      return await cli.dispatch(argv);
    } catch (e) {
      const reported = reportCliError(e);
      if (reported !== null)
        return reported;
      const code = e && typeof e === "object" && "code" in e ? String(e.code) : "";
      const msg = e instanceof Error ? e.message : String(e);
      if ((code === "ENOENT" || code === "EACCES") && callerNamed(argv, e))
        return reportCliError(new UsageError(msg)) ?? 2;
      return reportCliError(new CliError("internal", msg)) ?? 1;
    }
  }
  return Object.assign(cli, { run, tailEndedGraceMs: endedGraceMs });
}

// src/scriptorium/backend/kit/app.ts
import { join as join7, resolve as resolve6 } from "path";
function hiddenLists(slot) {
  const h = slot.hidden;
  if (h === null || typeof h !== "object" || Array.isArray(h))
    return {};
  const out = {};
  for (const [id, rels] of Object.entries(h))
    if (Array.isArray(rels))
      out[id] = rels.filter((r) => typeof r === "string");
  return out;
}
function scriptoriumHome(env = process.env) {
  return resolve6(env.SCRIPTORIUM_HOME ?? join7(homeDir(), ".scriptorium"));
}
function sessionsRoot(env = process.env) {
  return join7(scriptoriumHome(env), "sessions");
}
var scriptoriumApp = {
  name: "scriptorium",
  title: "Scriptorium",
  slot: { version: 2, migrate: (prev) => ({ ...prev, hidden: hiddenLists(prev) }) },
  scan: ({ entryId, slot }) => {
    const rels = hiddenLists(slot)[entryId];
    if (!rels?.length)
      return;
    const skip = new Set(rels);
    return { skip: (rel) => skip.has(rel) };
  },
  homeWorkspace: false,
  locationHint: "name a place inside a set (`state` lists them), such as the folder of the document under discussion: `new-doc <folder>/<name>.md`, `new-folder <folder>/<name>`, `import <file> --into <folder>`. To make a new place: `add-folder <path>` (anywhere, as a new set), `make-set <doc>`, or `add <folder>` for one that exists"
};

// src/scriptorium/backend/kit/commands.ts
function scriptoriumKitCommands(h) {
  return [
    {
      name: "make-set",
      flags: [...h.SESSION],
      positionals: [{ name: "path", required: true }],
      describe: "turn a document listed on its own into a set: a folder named for it beside it, the document moved in, the same entry; prints `broken`, the links the move broke (wiki links under `wiki`, never rewritten), which `relink` updates as part of the act",
      run: async (inv) => {
        h.printJson(await h.postCmd(h.sessionOf(inv), {
          op: "set.make",
          path: h.pathArg(inv.pos[0], "make-set")
        }));
      }
    },
    {
      name: "add-folder",
      flags: [...h.SESSION],
      positionals: [{ name: "path", required: true }],
      describe: "create an empty folder at <path>, anywhere on disk whose parent exists: a new set in the context, or a folder inside the set that shows that place",
      run: async (inv) => {
        h.printJson(await h.postCmd(h.sessionOf(inv), {
          op: "folder.add",
          path: h.pathArg(inv.pos[0], "add-folder")
        }));
      }
    }
  ];
}

// src/scriptorium/backend/kit/docKinds.ts
var SCRIPTORIUM_DOC_EXTENSIONS = [".mdx"];
for (const ext of SCRIPTORIUM_DOC_EXTENSIONS)
  registerDocExtension(ext);

// src/scriptorium/backend/kit/wikiCommands.ts
import { resolve as resolve7 } from "path";
var WIKI_OPTIONS = {
  type: { type: "string" },
  status: { type: "string" },
  lifecycle: { type: "string" },
  tag: { type: "string" },
  by: { type: "string" }
};
function sinceDate(token) {
  const t = token.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(Date.parse(t)))
    throw new CliError("usage", `find --since: "${token}" is not a date \u2014 write it as YYYY-MM-DD`);
  return t;
}
function scriptoriumWikiCommands(h) {
  const { SESSION, postCmd, printJson, sessionOf, docArg } = h;
  return [
    {
      name: "meta",
      flags: [...SESSION],
      positionals: [{ name: "path", required: false }],
      describe: "a document's frontmatter as the daemon read it (no path: every context document), with its trust tier and stale",
      run: async (inv) => {
        printJson(await postCmd(sessionOf(inv), {
          op: "scriptorium.meta",
          ...inv.pos[0] !== undefined ? { path: resolve7(inv.pos[0]) } : {}
        }));
      }
    },
    {
      name: "find",
      flags: [...SESSION, "type", "status", "lifecycle", "tag", "since"],
      positionals: [],
      describe: "documents by frontmatter \u2014 filters AND, all optional; an empty result is an answer (count)",
      run: async (inv) => {
        const filter = {};
        for (const k of ["type", "status", "lifecycle", "tag"]) {
          const v = inv.flags[k];
          if (typeof v === "string")
            filter[k] = v;
        }
        if (typeof inv.flags.since === "string")
          filter.since = sinceDate(inv.flags.since);
        printJson(await postCmd(sessionOf(inv), { op: "scriptorium.find", filter }));
      }
    },
    {
      name: "meta-init",
      flags: [...SESSION, "type", "by"],
      positionals: [{ name: "path", required: true }],
      describe: "add a frontmatter block to a document that has none (type guessed from its neighbours)",
      run: async (inv) => {
        printJson(await postCmd(sessionOf(inv), {
          op: "scriptorium.meta.init",
          path: resolve7(inv.pos[0]),
          ...typeof inv.flags.type === "string" ? { metaType: inv.flags.type } : {},
          ...typeof inv.flags.by === "string" ? { by: inv.flags.by } : {}
        }));
      }
    },
    {
      name: "meta-set",
      flags: [...SESSION],
      positionals: [
        { name: "path", required: true },
        { name: "key=value", required: true, variadic: true }
      ],
      describe: "set frontmatter keys \u2014 one line edit each, everything else untouched",
      run: async (inv) => {
        const fields = {};
        for (const pair of inv.pos.slice(1)) {
          const eq = pair.indexOf("=");
          if (eq <= 0)
            throw new CliError("usage", `"${pair}" is not key=value`, {
              hint: "meta-set <path> status=stable lifecycle=live"
            });
          fields[pair.slice(0, eq)] = pair.slice(eq + 1);
        }
        printJson(await postCmd(sessionOf(inv), {
          op: "scriptorium.meta.set",
          path: resolve7(inv.pos[0]),
          fields
        }));
      }
    },
    {
      name: "forget",
      flags: [...SESSION, "doc"],
      positionals: [],
      describe: "forget a document whose file of record is gone (refused while the file exists \u2014 use hide to take one out of the context)",
      run: async (inv) => {
        printJson(await postCmd(sessionOf(inv), {
          op: "scriptorium.forget",
          ...typeof inv.flags.doc === "string" ? { doc: docArg(inv.flags.doc) } : {}
        }));
      }
    },
    {
      name: "move-plan",
      flags: [...SESSION],
      positionals: [
        { name: "path", required: true },
        { name: "into", required: true }
      ],
      describe: "what move <path> <into> would do, without doing it: what moves (docs), whether it leaves its git working tree (leavesRepo), and links, the links it would break, each with the rewrite move --update-links would offer; refuses what move refuses; writes nothing",
      run: async (inv) => {
        printJson(await postCmd(sessionOf(inv), {
          op: "scriptorium.move.plan",
          path: resolve7(inv.pos[0]),
          into: resolve7(inv.pos[1])
        }));
      }
    },
    {
      name: "note-remove",
      flags: [...SESSION, "doc"],
      positionals: [{ name: "id", required: true }],
      describe: "delete a note",
      run: async (inv) => {
        printJson(await postCmd(sessionOf(inv), {
          op: "scriptorium.note.remove",
          id: inv.pos[0],
          ...typeof inv.flags.doc === "string" ? { doc: docArg(inv.flags.doc) } : {}
        }));
      }
    },
    {
      name: "task-remove",
      flags: [...SESSION],
      positionals: [{ name: "id", required: true }],
      describe: "forget a finished task entirely \u2014 for one started by mistake, cancel it first (task-cancel)",
      run: async (inv) => {
        printJson(await postCmd(sessionOf(inv), {
          op: "scriptorium.task.remove",
          id: inv.pos[0]
        }));
      }
    },
    {
      name: "tasks-clear",
      flags: [...SESSION],
      positionals: [],
      describe: "forget every finished task; outstanding ones are left alone",
      run: async (inv) => {
        printJson(await postCmd(sessionOf(inv), { op: "scriptorium.tasks.clear" }));
      }
    },
    {
      name: "info",
      flags: [...SESSION],
      positionals: [],
      describe: "print the resolved session pointer",
      run: (inv) => {
        printJson(h.requireSession(sessionOf(inv)));
      }
    }
  ];
}

// src/scriptorium/backend/kit/cli.ts
function scriptoriumKitCli(deps) {
  return createWorkspaceCli({
    app: scriptoriumApp,
    summary: "a co-present markdown editor: the human edits, you write new versions.",
    daemon: {
      command: "bun",
      args: ["run", deps.serverScript],
      cwd: deps.daemonCwd(),
      env: { ...process.env }
    },
    sessionsRoot: () => sessionsRoot(),
    appHome: () => scriptoriumHome(),
    version: deps.version,
    options: WIKI_OPTIONS,
    readOps: ["scriptorium.meta", "scriptorium.find", "scriptorium.move.plan"],
    commands: (h) => [
      ...scriptoriumKitCommands(h),
      ...scriptoriumWikiCommands(h),
      {
        name: "hide",
        flags: [...h.SESSION],
        positionals: [{ name: "path", required: true }],
        describe: "remove a document, folder or set from Scriptorium \u2014 the files stay on disk",
        run: async (inv) => {
          h.printJson(await h.postCmd(h.sessionOf(inv), {
            op: "scriptorium.hide",
            path: resolve8(inv.pos[0])
          }));
        }
      },
      {
        name: "unhide",
        flags: [...h.SESSION],
        positionals: [{ name: "entry", required: true }],
        describe: "bring back everything hidden in a set (its entry id, from state)",
        run: async (inv) => {
          h.printJson(await h.postCmd(h.sessionOf(inv), { op: "scriptorium.unhide", entry: inv.pos[0] }));
        }
      }
    ],
    helpFooter: `  Sessions live under $SCRIPTORIUM_HOME/sessions. A session the earlier
  Scriptorium saved is converted the first time it is restored; its old
  manifest is kept beside it as manifest.pre-migrate.json. The surface
  is the kit's workspace shell: the sets, the open document (raw, rendered or
  split, with versions and compare), and chat, notes and tasks, where the human
  reads and edits while you work through these verbs.`
  });
}
async function runKitCli(argv, deps) {
  return await scriptoriumKitCli(deps).run(argv);
}

// src/scriptorium/backend/cli.ts
var SCRIPT_DIR = dirname7(Bun.fileURLToPath(import.meta.url));
var SKILL_ROOT = join8(SCRIPT_DIR, "..");
var DIST_DIR = join8(SKILL_ROOT, "dist");
var SERVER_SCRIPT = join8(SCRIPT_DIR, "..", "scripts", "server.ts");
var SURFACE_CWD = join8(SCRIPT_DIR, "..", "..", "..", "..", "..", "src", "scriptorium");
function daemonCwd() {
  if (process.env.SPELLBOOK_SURFACE_MODE === "release")
    return SKILL_ROOT;
  if (process.env.SPELLBOOK_SURFACE_MODE === "dev")
    return SURFACE_CWD;
  return existsSync5(join8(DIST_DIR, "index.html")) ? SKILL_ROOT : SURFACE_CWD;
}
function versionInfo() {
  try {
    const raw = readFileSync8(join8(SKILL_ROOT, "..", "..", ".claude-plugin", "plugin.json"), "utf8");
    const pkg = JSON.parse(raw);
    if (typeof pkg.version === "string")
      return { name: "scriptorium", version: pkg.version };
  } catch {}
  return { name: "scriptorium", version: "unknown" };
}
async function run() {
  return await runKitCli(process.argv.slice(2), {
    serverScript: SERVER_SCRIPT,
    daemonCwd,
    version: versionInfo
  });
}
export {
  daemonCwd,
  run
};
