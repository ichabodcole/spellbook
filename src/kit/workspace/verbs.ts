/**
 * The workspace CLI: the agent's half. A thin client of the per-session daemon
 * (`server.ts`): `open` spawns one, every other verb finds it through the
 * session pointer in the OS temp directory and speaks HTTP. `tail` streams the
 * session's events as JSON lines for the agent's Monitor to wrap.
 *
 * The kit's verbs are here, registered through the CLI registry, and an app adds
 * its own to the same table (`createWorkspaceCli({ commands })`). The argument
 * parsing (flags, the usage refusal, the token readers) is in `verbs/parse.ts`,
 * re-exported here; finding and calling the daemon is in `verbs/client.ts`;
 * `open` is in `verbs/lifecycle.ts`, and `tail` with `state`, `workspace` and
 * `import` in `verbs/tail.ts`. The kit's rows of the table are in
 * `verbs/rows/`, by topic, assembled here in the order help lists them.
 *
 * Failure contract (`../wire/errors`): every failure is one JSON envelope on
 * stderr, stdout empty. A daemon refusal maps off its HTTP status (400 usage,
 * 404 not_found, 409 conflict, else internal); the daemon's body rides verbatim
 * under `server`, and when the daemon named the valid set (a doc slug, a
 * version) that set is also lifted into `choices`.
 *
 * Prose goes through `--body-file <path>` or `--stdin`, never through an
 * unquoted argument: a word that happens to start with `--` or a shell that
 * eats a backtick must not be able to change what the agent says.
 */

import { readFileSync } from "node:fs";
import {
  type Cli,
  type CommandSpec,
  defineCli,
  type Invocation,
  type OptionsTable,
} from "../cli/registry";
import { printJson } from "../lib/printJson";
import type { DiscoveryOptions, SessionPointer } from "../wire/discovery";
import { CliError, die, reportCliError } from "../wire/errors";
import { WINDOW_HELP } from "../wire/tailHandoff";
import { type HomeDeclaration, hasHomeWorkspace } from "./noHome";
import { createCliClient } from "./verbs/client.ts";
import { createLifecycleCommands, DEFAULT_START_TIMEOUT_MS } from "./verbs/lifecycle.ts";
import {
  callerNamed,
  docArg,
  type Flags,
  KIT_OPTIONS,
  NO_HOME_OPTIONS,
  pathArg,
  UsageError,
} from "./verbs/parse.ts";
import { chatRows } from "./verbs/rows/chat.ts";
import { notesRows } from "./verbs/rows/notes.ts";
import { readingRows } from "./verbs/rows/reading.ts";
import type { Row } from "./verbs/rows/row.ts";
import { sessionRows } from "./verbs/rows/session.ts";
import { structureRows } from "./verbs/rows/structure.ts";
import { createTailCommands } from "./verbs/tail.ts";

export { writesSession } from "./verbs/client.ts";
export { DEFAULT_START_TIMEOUT_MS } from "./verbs/lifecycle.ts";
export type { KitFlag } from "./verbs/parse.ts";
export {
  callerNamed,
  contextPaths,
  defaultWorkspace,
  docArg,
  edgeList,
  flagSeconds,
  KIT_OPTIONS,
  NO_HOME_OPTIONS,
  openingFolder,
  parseCount,
  parseSide,
  parseTailSince,
  parseVersion,
  pathArg,
  STDIN_SILENT,
  UsageError,
} from "./verbs/parse.ts";

/** How `open` starts the daemon: the app's own launcher. */
export type DaemonLauncher = {
  /** The runtime, usually `bun`. */
  command: string;
  /** The arguments up to the daemon's own flags: `["run", "<path to server.ts>"]`. */
  args: readonly string[];
  /** The working directory a dev-mode daemon needs. */
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

/** What an app's own verbs get to reach the daemon with. */
export type CliHelpers = {
  readonly app: string;
  /** `["session"]`: list it in a verb's `flags` for the verb to accept `--session`. */
  readonly SESSION: readonly ["session"];
  /** The session a verb was asked about (`--session`), or undefined for the latest. */
  sessionOf(inv: Invocation<string>): string | undefined;
  /** POST one command to the session's daemon; throws the mapped `CliError` on a refusal. */
  postCmd(
    session: string | undefined,
    msg: { op: string; [key: string]: unknown },
  ): Promise<Record<string, unknown>>;
  /** The resolved pointer for a session, or a `not_found` with the way back. */
  requireSession(session: string | undefined): SessionPointer;
  /** Prose from exactly one of: the arguments, `--stdin`, `--body-file`. */
  readBody(pos: string[], flags: Flags, verb: string): Promise<string>;
  docArg: typeof docArg;
  /** A path argument made absolute, a literal `~` refused (`pathArg`). */
  pathArg: typeof pathArg;
  printJson: typeof printJson;
};

export type WorkspaceCliOptions = {
  /**
   * The app's name: it fixes the discovery names the CLI reads. Its
   * `homeWorkspace: false` (the app declaration's, `./noHome.ts`) changes the
   * verbs that would write to a place nobody named: `open` with no paths adds
   * the folder it ran in as an ordinary entry, `import` takes `--into`, and
   * there is no `workspace` verb.
   */
  app: HomeDeclaration;
  /** One line for the help's first line. */
  summary?: string;
  /** The app's own flags, beside the kit's. */
  options?: OptionsTable;
  /** The app's own verbs; they share the table, the failure contract and `--session`. */
  commands?: (h: CliHelpers) => readonly CommandSpec<string>[];
  /**
   * The app's own `/cmd` ops that only read the session. Any op not listed (and
   * not one of the kit's reads) is a write: refused with no `--session` while
   * several sessions are live, and its reply names the session (#137).
   */
  readOps?: readonly string[];
  /** How `open` starts a daemon. */
  daemon: DaemonLauncher;
  /** Where sessions live (the same folder the daemon is given). Lazy, so `help` reads no environment. */
  sessionsRoot: () => string;
  /**
   * The app's own folder, which holds its sessions and settings (Scriptorium's
   * `$SCRIPTORIUM_HOME`): never added as the folder `open` ran in. Lazy, as
   * `sessionsRoot` is.
   */
  appHome?: () => string;
  /** The `version` row's payload. */
  version: () => Record<string, unknown> | Promise<Record<string, unknown>>;
  /** Appended to the help. */
  helpFooter?: string;
  /** Where discovery pointers are read from; default the OS temp directory. */
  discovery?: DiscoveryOptions;
  /**
   * How long a bare `tail` keeps waiting on a newest session that has ended
   * before it says `tail.closed` about it. Default `open`'s start timeout: a
   * daemon `open` is starting records itself as the newest only once it is up.
   */
  tailEndedGraceMs?: number;
};

export type WorkspaceCli = Cli & {
  /** Runs the CLI, triaging a thrown non-`CliError` the way the kit does. */
  run(argv: string[]): Promise<number>;
  /** How long a bare `tail` waits out an ended newest session (`tailEndedGraceMs`, else the default). */
  tailEndedGraceMs: number;
};

/** Every flag rejection's hint: the one repair for prose in which a word happens to start with `--`. */
const DASH_HINT = "for free text containing dashes, put it after a bare --";

export function createWorkspaceCli(opts: WorkspaceCliOptions): WorkspaceCli {
  const app = opts.app.name;
  const endedGraceMs = opts.tailEndedGraceMs ?? DEFAULT_START_TIMEOUT_MS;
  /** The app has no home workspace: nothing is written where the caller did not point. */
  const noHome = !hasHomeWorkspace(opts.app);
  const options = {
    ...KIT_OPTIONS,
    ...(noHome ? NO_HOME_OPTIONS : {}),
    ...(opts.options ?? {}),
  } as OptionsTable;

  // ── finding the daemon (verbs/client.ts) ────────────────────────────────

  const client = createCliClient(opts);
  const { requireSession, postCmd } = client;

  // ── prose ───────────────────────────────────────────────────────────────

  async function readBody(pos: string[], flags: Flags, verb: string): Promise<string> {
    const sources = [
      pos.length > 0,
      flags.stdin === true,
      typeof flags["body-file"] === "string",
    ].filter(Boolean).length;
    if (sources !== 1)
      die(
        sources === 0
          ? `${verb} needs text`
          : `${verb} takes its text from exactly one place: arguments, --stdin or --body-file`,
        "usage",
        {
          hint: "give the text as arguments, or prose through --body-file <path> / --stdin (never an unquoted heredoc)",
          choices: ["--stdin", "--body-file"],
        },
      );
    let text: string;
    if (flags.stdin === true) text = await new Response(Bun.stdin.stream()).text();
    else if (typeof flags["body-file"] === "string")
      text = readFileSync(flags["body-file"] as string, "utf8");
    else text = pos.join(" ");
    if (!text.trim()) die(`${verb}: the text is empty`, "usage");
    return text.trim();
  }

  // ── the verbs (verbs/lifecycle.ts, verbs/tail.ts) ───────────────────────

  const { cmdOpen } = createLifecycleCommands(opts, client);
  const { cmdState, cmdWorkspace, cmdImport, cmdTail } = createTailCommands(
    { app: opts.app, endedGraceMs },
    client,
  );

  // ── the table ───────────────────────────────────────────────────────────

  const helpers: CliHelpers = {
    app,
    SESSION: ["session"],
    sessionOf: (inv) => (typeof inv.flags.session === "string" ? inv.flags.session : undefined),
    postCmd,
    requireSession,
    readBody,
    docArg,
    pathArg,
    printJson,
  };

  /** Adapt a `(pos, flags, session)` handler to the registry's `run(inv)`. */
  const on =
    (h: Row["run"]) =>
    (inv: Invocation<string>): unknown => {
      const flags = inv.flags as Flags;
      return h(inv.pos, flags, typeof flags.session === "string" ? flags.session : undefined);
    };

  // The table's rows, by topic (`./verbs/rows/`), in the order help and schema list them.
  const rowNeeds = {
    noHome,
    readBody,
    postCmd,
    cmdOpen,
    cmdState,
    cmdWorkspace,
    cmdImport,
    cmdTail,
  };
  const ROWS: Row[] = [
    ...sessionRows(rowNeeds),
    ...chatRows(rowNeeds),
    ...notesRows(rowNeeds),
    ...structureRows(rowNeeds),
    ...readingRows(rowNeeds),
  ];

  /** `help <verb>`'s line for the flag every session verb takes. */
  const SESSION_HELP = {
    session:
      "the session to talk to (default: the most recent; a write is refused without it while several sessions are running)",
  };
  const kitCommands = ROWS.map(
    (r) =>
      ({
        ...r,
        run: on(r.run),
        rejectHint: DASH_HINT,
        flagHelp: SESSION_HELP,
      }) as unknown as CommandSpec<string>,
  );
  const appCommands = (opts.commands?.(helpers) ?? []).map((c) => ({
    ...c,
    flagHelp: { ...SESSION_HELP, ...c.flagHelp },
    rejectHint: c.rejectHint ?? DASH_HINT,
  }));

  // Building the table has no side effects: `defineCli` only validates and
  // indexes, so a test can import an app's CLI and read the table.
  const cli = defineCli({
    name: app,
    ...(opts.summary ? { summary: opts.summary } : {}),
    options,
    commands: [...kitCommands, ...appCommands],
    // `<app> --session x state` runs `state`; a bare `--` makes the next token
    // the verb.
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
  ${WINDOW_HELP}.${opts.helpFooter ? `\n\n${opts.helpFooter}` : ""}`,
  });

  // `dispatch`, not the registry's `main`: the kit does not triage a
  // non-CliError; this does. A file the CALLER named (--body-file, or any other
  // path argument) that is not there or cannot be read (ENOENT, EACCES) is the
  // caller's: usage. The same errors on a path of ours (the session home, its
  // logs) are ours: internal, since no change to the command line fixes them.
  async function run(argv: string[]): Promise<number> {
    try {
      return await cli.dispatch(argv);
    } catch (e) {
      const reported = reportCliError(e);
      if (reported !== null) return reported;
      const code =
        e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code) : "";
      const msg = e instanceof Error ? e.message : String(e);
      if ((code === "ENOENT" || code === "EACCES") && callerNamed(argv, e))
        return reportCliError(new UsageError(msg)) ?? 2;
      return reportCliError(new CliError("internal", msg)) ?? 1;
    }
  }

  return Object.assign(cli, { run, tailEndedGraceMs: endedGraceMs });
}
