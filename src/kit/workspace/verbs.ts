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
 * `import` in `verbs/tail.ts`.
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
import { basename, dirname, resolve } from "node:path";
import {
  type Cli,
  type CommandSpec,
  defineCli,
  type FlagValue,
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
  contextPaths,
  docArg,
  edgeList,
  type Flags,
  KIT_OPTIONS,
  type KitFlag,
  NO_HOME_OPTIONS,
  type NoHomeFlag,
  parseCount,
  parseSide,
  parseTailSince,
  parseVersion,
  pathArg,
  STDIN_SILENT,
  UsageError,
  versionBody,
} from "./verbs/parse.ts";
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

  type Row = Omit<CommandSpec<KitFlag | NoHomeFlag>, "run" | "rejectHint"> & {
    run: (pos: string[], flags: Flags, session: string | undefined) => unknown;
  };

  /** Adapt a `(pos, flags, session)` handler to the registry's `run(inv)`. */
  const on =
    (h: Row["run"]) =>
    (inv: Invocation<string>): unknown => {
      const flags = inv.flags as Flags;
      return h(inv.pos, flags, typeof flags.session === "string" ? flags.session : undefined);
    };

  const SESSION = ["session"] as const satisfies readonly KitFlag[];
  const withDoc = (flags: Flags) =>
    typeof flags.doc === "string" ? { doc: docArg(flags.doc) } : {};

  const ROWS: Row[] = [
    {
      name: "open",
      flags: ["no-open", "restore", "timeout", "start-timeout"],
      positionals: [{ name: "path", required: false, variadic: true }],
      describe: noHome
        ? "start a session (opens the browser), adding paths; with none, the current folder is added as a set; prints {url, port, session_id, entries}. --restore <id> brings a saved one back; --timeout <seconds> sets the idle close (default 1800); --timeout 0 stands until closed"
        : "start a session (opens the browser), adding paths; prints {url, port, session_id, workspace}; the workspace is the folder holding the one folder given, else the current folder, never a set's folder. --restore <id> brings a saved one back; --timeout <seconds> sets the idle close (default 1800); --timeout 0 stands until closed",
      run: (pos, flags) => cmdOpen(pos, flags),
    },
    {
      name: "add",
      flags: SESSION,
      positionals: [{ name: "path", required: true, variadic: true }],
      describe:
        "add files or folders to the context list (a document, an image, or a folder shown as a set)",
      run: async (pos, _flags, session) => {
        printJson(await postCmd(session, { op: "context.add", paths: contextPaths(pos, "add") }));
      },
    },
    noHome
      ? {
          name: "import",
          flags: [...SESSION, "into"],
          positionals: [{ name: "file", required: true }],
          describe:
            "copy a document into --into <folder> (a set, or a folder in one) and show the copy (what dropping a file does); --into is required",
          run: (pos, flags, session) =>
            cmdImport(
              pos[0] as string,
              session,
              typeof flags.into === "string" ? flags.into : undefined,
            ),
        }
      : {
          name: "import",
          flags: SESSION,
          positionals: [{ name: "file", required: true }],
          describe:
            "copy a document into the workspace folder and show the copy (what dropping a file does)",
          run: (pos, _flags, session) => cmdImport(pos[0] as string, session),
        },
    // No home workspace, no `workspace` verb: there is nothing to print or set.
    ...(noHome
      ? []
      : [
          {
            name: "workspace",
            flags: SESSION,
            positionals: [{ name: "dir", required: false }],
            describe:
              "print the workspace (where drops and new top-level documents land), or set it to a folder",
            run: (pos, _flags, session) => cmdWorkspace(pos[0], session),
          } satisfies Row,
        ]),
    {
      name: "state",
      flags: [...SESSION, "full"],
      positionals: [],
      describe: "the session: context, docs and versions (with paths), tasks, selection, waiting",
      run: (_pos, flags, session) => cmdState(session, flags.full === true),
    },
    {
      name: "tail",
      flags: [...SESSION, "since", "once", "all"],
      positionals: [],
      describe:
        "the session's events (the human's messages with their selection, new tasks, notes) as JSON lines: wrap with Monitor; its last line names the next act. Events that ask nothing of you (the human opening a document) stay off it; --all includes them",
      run: (_pos, flags, session) => {
        const b = typeof flags.since === "string" ? parseTailSince(flags.since) : { since: -1 };
        return cmdTail(session, b.since, {
          once: flags.once === true,
          all: flags.all === true,
          sinceGiven: typeof flags.since === "string",
          ...(b.epoch ? { epoch: b.epoch } : {}),
        });
      },
    },
    {
      name: "say",
      flags: [...SESSION, "stdin", "body-file", "via"],
      positionals: [{ name: "text", required: false, variadic: true }],
      describe:
        'post a chat message from the agent (prose: --body-file <path> or --stdin). --via <gesture> says what it came through (default "chat", the kit\'s only one; an app adds its own): a value the app does not list is stored as sent, and the advisory is printed to stderr',
      run: async (pos, flags, session) => {
        const text = await readBody(pos, flags, "say");
        const via = typeof flags.via === "string" ? flags.via : undefined;
        const r = await postCmd(session, { op: "say", text, ...(via ? { via } : {}) });
        if (typeof r.warning === "string") process.stderr.write(`${r.warning}\n`);
        printJson(r);
      },
    },
    {
      name: "working",
      flags: [...SESSION, "for"],
      positionals: [],
      describe: "say you are still on it: silences the waiting nudge, keeps the human's pulse",
      run: async (_pos, flags, session) => {
        const seconds =
          typeof flags.for === "string" ? parseCount(flags.for, "working --for") : undefined;
        printJson(
          await postCmd(session, { op: "working", ...(seconds !== undefined ? { seconds } : {}) }),
        );
      },
    },
    {
      name: "version-new",
      flags: [...SESSION, "doc", "from", "label", "body-file", "stdin"],
      positionals: [],
      describe:
        "make a new version from another (--from vN, default: the active one) and print its path; its text is --body-file <path> or --stdin when given, else a copy to edit (text piped in without --stdin is refused, never dropped)",
      run: async (_pos, flags, session) => {
        const from =
          typeof flags.from === "string" ? parseVersion(flags.from, "--from") : undefined;
        const { body, silent } = await versionBody(flags);
        const r = await postCmd(session, {
          op: "version.new",
          ...withDoc(flags),
          ...(from !== undefined ? { from } : {}),
          ...(typeof flags.label === "string" ? { label: flags.label } : {}),
          ...(body !== undefined ? { body } : {}),
        });
        // A pipe still open but silent was not read: said, so a slow writer's
        // text is never dropped without a word.
        printJson(silent ? { ...r, stdin: STDIN_SILENT } : r);
      },
    },
    {
      name: "activate",
      flags: [...SESSION, "doc"],
      positionals: [{ name: "vN", required: true }],
      describe:
        "make a version the active one (the one the human edits and Save writes); only when the human asks",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "activate",
            version: parseVersion(pos[0] ?? "", "activate"),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "diff",
      flags: [...SESSION, "doc", "context", "patch"],
      positionals: [{ name: "against", required: true }],
      describe:
        "compare the active version with another (vN or 'saved' for the file on disk); --patch for plain unified text",
      run: async (pos, flags, session) => {
        const r = await postCmd(session, {
          op: "diff",
          against: parseSide(pos[0] ?? "", "diff"),
          ...withDoc(flags),
          ...(typeof flags.context === "string"
            ? { context: parseCount(flags.context, "--context") }
            : {}),
        });
        if (flags.patch) process.stdout.write(String(r.unified ?? ""));
        else printJson(r);
      },
    },
    {
      name: "merge",
      flags: [...SESSION, "doc", "hunks"],
      positionals: [{ name: "against", required: true }],
      describe:
        "take changes from another version into the active one (--hunks 1,3; default: all of them)",
      run: async (pos, flags, session) => {
        const against = parseSide(pos[0] ?? "", "merge");
        // Without --hunks this takes every hunk, which is the whole-document
        // merge. The ids come from `diff` and are only valid against the text it
        // saw: the daemon re-diffs and refuses ids it cannot find rather than
        // applying a number to a document that has moved underneath it.
        const listed =
          typeof flags.hunks === "string"
            ? flags.hunks.split(",").map((h) => parseCount(h, "--hunks"))
            : null;
        const hunks =
          listed ??
          (
            (await postCmd(session, { op: "diff", against, ...withDoc(flags) })) as {
              hunks?: { id: number }[];
            }
          ).hunks?.map((h) => h.id) ??
          [];
        printJson(await postCmd(session, { op: "merge", against, hunks, ...withDoc(flags) }));
      },
    },
    {
      name: "show",
      flags: [...SESSION, "doc", "hunk", "against", "quote", "heading"],
      positionals: [],
      describe:
        "scroll the human's view to a change (--hunk <id> from diff, --against vN or saved, default saved), a passage of the active version (--quote 'exact text'), or a heading (--heading 'its text', as a link's #anchor names it: the text, a GitHub slug, or Parent#Child for a repeated one); opens the document for them and says so in the chat",
      run: async (_pos, flags, session) => {
        const hunk = typeof flags.hunk === "string" ? parseCount(flags.hunk, "--hunk") : undefined;
        const quote = typeof flags.quote === "string" ? flags.quote : undefined;
        const heading = typeof flags.heading === "string" ? flags.heading : undefined;
        const named = [
          hunk !== undefined,
          quote !== undefined && quote.trim() !== "",
          heading !== undefined && heading.trim() !== "",
        ].filter(Boolean).length;
        if (named !== 1)
          die(
            "show: name one of --hunk <id> (a change), --quote '<exact text>' (a passage) or --heading '<heading>' (a heading)",
            "usage",
            {
              hint: "run: diff <vN|saved> (each hunk has an id)",
            },
          );
        if (typeof flags.against === "string" && hunk === undefined)
          die("show: --against goes with --hunk: a quote is found in the active version", "usage");
        printJson(
          await postCmd(session, {
            op: "show",
            ...withDoc(flags),
            ...(hunk !== undefined
              ? {
                  hunk,
                  against:
                    typeof flags.against === "string"
                      ? parseSide(flags.against, "--against")
                      : "original",
                }
              : heading !== undefined
                ? { heading }
                : { quote }),
          }),
        );
      },
    },
    {
      name: "version-delete",
      flags: [...SESSION, "doc"],
      positionals: [{ name: "vN", required: true }],
      describe: "remove a version and its file (never the active one: activate another first)",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "version.delete",
            version: parseVersion(pos[0] ?? "", "version-delete"),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "note",
      flags: [...SESSION, "doc", "quote", "stdin", "body-file"],
      positionals: [{ name: "text", required: false, variadic: true }],
      describe:
        "note a passage of the active version (--quote 'exact text'; prose: --body-file or --stdin)",
      run: async (pos, flags, session) => {
        if (typeof flags.quote !== "string" || flags.quote.trim() === "")
          die("note: --quote is required: the exact text the note is about", "usage", {
            hint: "run: state (the active version's path is listed; quote from that file)",
          });
        printJson(
          await postCmd(session, {
            op: "note.add",
            quote: flags.quote,
            body: await readBody(pos, flags, "note"),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "notes",
      flags: [...SESSION, "doc", "full"],
      positionals: [],
      describe:
        "the notes on a document, placed in the active version (--full includes resolved ones)",
      run: async (_pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "notes",
            ...(flags.full ? { all: true } : {}),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "note-edit",
      flags: [...SESSION, "doc", "stdin", "body-file"],
      positionals: [
        { name: "id", required: true },
        { name: "text", required: false, variadic: true },
      ],
      describe:
        "rewrite one of your own notes; its passage stays (prose: --body-file or --stdin). A note the human wrote, or rewrote last, is refused: answer it with note-reply",
      run: async (pos, flags, session) => {
        const [id, ...text] = pos;
        printJson(
          await postCmd(session, {
            op: "note.edit",
            id: id as string,
            body: await readBody(text, flags, "note-edit"),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "note-reply",
      flags: [...SESSION, "doc", "stdin", "body-file"],
      positionals: [
        { name: "id", required: true },
        { name: "text", required: false, variadic: true },
      ],
      describe:
        "answer a note: your reply shows with the note and its words stay as written (prose: --body-file or --stdin)",
      run: async (pos, flags, session) => {
        const [id, ...text] = pos;
        printJson(
          await postCmd(session, {
            op: "note.reply",
            id: id as string,
            body: await readBody(text, flags, "note-reply"),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "note-resolve",
      flags: [...SESSION, "doc", "reopen"],
      positionals: [{ name: "id", required: true }],
      describe: "mark a note dealt with (--reopen puts it back)",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "note.resolve",
            id: pos[0] as string,
            resolved: !flags.reopen,
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "task",
      flags: [...SESSION, "parent", "stdin", "body-file"],
      positionals: [{ name: "text", required: false, variadic: true }],
      describe:
        "say you have started something; prints the id to finish it with (--parent <id> when delegating for another task)",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "task.create",
            title: await readBody(pos, flags, "task"),
            ...(typeof flags.parent === "string" ? { parent: flags.parent } : {}),
          }),
        );
      },
    },
    {
      name: "task-status",
      flags: SESSION,
      positionals: [
        { name: "id", required: true },
        { name: "status", required: true, variadic: true },
      ],
      describe:
        "say what step a task is on (picks up a human's open task; for work worth watching)",
      run: async (pos, _flags, session) => {
        printJson(
          await postCmd(session, {
            op: "task.status",
            id: pos[0] as string,
            detail: pos.slice(1).join(" "),
          }),
        );
      },
    },
    {
      name: "task-done",
      flags: [...SESSION, "failed", "stdin", "body-file"],
      positionals: [
        { name: "id", required: true },
        { name: "outcome", required: false, variadic: true },
      ],
      describe:
        "mark a task finished, optionally saying what came of it (prose: --body-file <path> or --stdin; --failed marks it failed, and the words say why)",
      run: async (pos, flags, session) => {
        // The outcome is optional; when one is given, it comes from one place.
        const words = pos.slice(1);
        const given =
          words.join("").trim() !== "" ||
          flags.stdin === true ||
          typeof flags["body-file"] === "string";
        const outcome = given ? await readBody(words, flags, "task-done") : "";
        printJson(
          await postCmd(session, {
            op: "task.done",
            id: pos[0] as string,
            ...(outcome ? { outcome } : {}),
            ...(flags.failed ? { failed: true } : {}),
          }),
        );
      },
    },
    {
      name: "task-cancel",
      flags: SESSION,
      positionals: [{ name: "id", required: true }],
      describe: "cancel a task you started or one the human asked for",
      run: async (pos, _flags, session) => {
        printJson(await postCmd(session, { op: "task.cancel", id: pos[0] as string }));
      },
    },
    {
      name: "new-doc",
      flags: SESSION,
      positionals: [{ name: "path", required: true }],
      describe: noHome
        ? "create an empty document at <path> (its folder must be a set or a folder in one)"
        : "create an empty document (its folder must be a set, a folder in one, or the workspace)",
      run: async (pos, _flags, session) => {
        const abs = pathArg(pos[0] as string, "new-doc");
        printJson(
          await postCmd(session, { op: "doc.create", dir: dirname(abs), name: basename(abs) }),
        );
      },
    },
    {
      name: "new-folder",
      flags: SESSION,
      positionals: [{ name: "path", required: true }],
      describe: noHome
        ? "create a folder at <path> inside a set or a folder in one"
        : "create a folder inside a set, or in the workspace as a new set",
      run: async (pos, _flags, session) => {
        const abs = pathArg(pos[0] as string, "new-folder");
        printJson(
          await postCmd(session, { op: "folder.create", dir: dirname(abs), name: basename(abs) }),
        );
      },
    },
    {
      name: "rename",
      flags: [...SESSION, "update-links"],
      positionals: [
        { name: "path", required: true },
        { name: "name", required: true },
      ],
      describe:
        "rename a document or folder in place; prints `broken`, the links the rename broke (each document, line, the link as written and as it would be written) (wiki links it broke under `wiki`, never rewritten), which `relink` updates, or with --update-links updates them in the same act and prints them as `links`",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "rename",
            path: resolve(pos[0] as string),
            name: pos[1] as string,
            ...(flags["update-links"] === true ? { updateLinks: true } : {}),
          }),
        );
      },
    },
    {
      name: "move",
      flags: [...SESSION, "update-links"],
      positionals: [
        { name: "path", required: true },
        { name: "into", required: true },
      ],
      describe:
        "move a document or folder into another folder (a real move on disk); prints `broken`, the links the move broke (wiki links it broke under `wiki`, never rewritten), which `relink` updates, or with --update-links updates them in the same act and prints them as `links`",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "move",
            path: resolve(pos[0] as string),
            into: resolve(pos[1] as string),
            ...(flags["update-links"] === true ? { updateLinks: true } : {}),
          }),
        );
      },
    },
    {
      name: "relink",
      flags: SESSION,
      positionals: [],
      describe:
        "update the links the last rename, move or set made from a document broke (its `broken`), each rewritten from its own document with its label, ?rel= and #anchor kept, as part of that act: one undo puts back both. Refused once anything else has changed the context's shape. A document open with unsaved edits keeps them, unsaved",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "relink" }));
      },
    },
    {
      name: "describe-image",
      flags: [...SESSION, "source", "label"],
      positionals: [{ name: "image", required: true }],
      describe:
        "start an image's description: writes its sidecar <image>.md beside it (type: image, --source user|web and that origin's fields, default user) and prints a new version's path to write the description into",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "image.describe",
            image: resolve(pos[0] as string),
            ...(typeof flags.source === "string" ? { source: flags.source } : {}),
            ...(typeof flags.label === "string" ? { label: flags.label } : {}),
          }),
        );
      },
    },
    {
      name: "image-settings",
      flags: [...SESSION, "format", "quality", "max-side"],
      positionals: [],
      describe:
        "the app's image import settings, the same for every session: how an image the user drops or pastes in is written. With no flags, prints them; --format keep|webp, --quality 1-100 (WebP, and a JPEG made smaller), --max-side <px>|none (the longest side, never enlarged) set the ones given. The user's preference: change it only when they ask; the change is said in their chat",
      run: async (_pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "image.settings",
            ...(typeof flags.format === "string" ? { format: flags.format } : {}),
            ...(typeof flags.quality === "string" ? { quality: flags.quality } : {}),
            ...(typeof flags["max-side"] === "string" ? { maxSide: flags["max-side"] } : {}),
          }),
        );
      },
    },
    {
      name: "search",
      flags: [...SESSION, "limit"],
      positionals: [{ name: "query", required: true, variadic: true }],
      describe:
        "search the context: fuzzy on document names, exact in text, reading each document's ACTIVE version (grep sees only the saved file); --limit n caps the results",
      run: async (pos, flags, session) => {
        const query = pos.join(" ").trim();
        if (query === "") die("search: the query is empty", "usage");
        const limit =
          typeof flags.limit === "string" ? parseCount(flags.limit, "search --limit") : undefined;
        if (limit === 0) die("search: --limit must be at least 1", "usage");
        printJson(
          await postCmd(session, {
            op: "search",
            query,
            ...(limit !== undefined ? { limit } : {}),
          }),
        );
      },
    },
    {
      name: "backlinks",
      flags: [...SESSION, "doc", "edge"],
      positionals: [],
      describe:
        "what links to a document or an image (--doc: a path, or the open one): each link's source, line, target as written and relations, read from each source's ACTIVE version; a bare link has rel [], an embed (![alt](x.png)) has embed: true; bundles lists apart the bundles it is on (an app's boards: name, noun, and each card's id, line, path as written and subpath), which are not canon; edges lists apart the app's own edges that land on it, when it adds any (edge: its kind, raw: the target as written, key: what carries it), counted in edgeCount, not count; --edge a,b keeps those edge kinds only (link: the body links)",
      run: async (_pos, flags, session) => {
        const edge = edgeList(flags.edge, "backlinks");
        printJson(
          await postCmd(session, { op: "backlinks", ...withDoc(flags), ...(edge ? { edge } : {}) }),
        );
      },
    },
    {
      name: "link-check",
      flags: [...SESSION, "edge"],
      positionals: [],
      describe:
        "check the session's links, in sections: dangling (file, line, the link as written, where it looked), proposed (links broken in a version you proposed, made by the agent and never active, as a move's relink rewrites only the active version: the document, doc (its slug), version, line in that version, the link as written, where it looked, suggest (where the target went, when a move or rename explains the break) and act (the fix, one per version: every broken link of vN fixed in ONE new version, version-new --from vN with vN's --label, then the old proposal deleted, version-delete vN); a link the active version has broken too is in dangling alone; counted as problems), unsupported (a scheme nothing here opens, like op:), duplicates (shared file names, each with a suggested rename, never applied), unusedImages (images in an images/ folder that no link or embed reaches, as an undone paste leaves them; never deleted), symmetry (hints: a relation the world's _relations.json declares symmetric, written one way only, the document linked to not linking back; never a problem), headings (links whose document opens but whose #anchor names no heading in it, a link that is only #heading read against its own document, each with the anchor decoded, the target and the nearest remaining heading, often the heading reworded; counted as problems), and ambiguousHeadings (hints: a bare #anchor naming a repeated heading, which lands on the first; write Parent#Child to name one); references (a bundle's references whose file is gone, an app's board cards: the bundle, the card's id, line, path as written, where it looked, and a sentence saying so; counted as problems); edges (the app's own edges that nothing answers and that are written as a path, with an extension or a leading /, ./ or ../, when it adds any: the edge's kind, the target as written, the key that carries it, where it looked, and its line, from and to when found; counted as problems); unresolved (beside edges: the app's edges that nothing answers and that are not written as a path, such as feature/some-slug, a reference in a convention this tool does not know; the same fields; listed, not counted); leaving (only when the app turns it on: the answer then has a leaving section, absent otherwise; links and edges that land on a file the session does not hold (a link to any of the session's own documents never leaves, whichever set it is in): the source, line, the link as written, edge for an app edge, the target, targetShown and targetSet, the label of the set whose folder holds the target; not a problem); every entry carries set, the id of the set its source is in (the innermost, when sets nest), and sets lists those sets in the context's order with their label and total (what the human's sign counts of the set: unresolved and leaving are not in it), what the human's list groups by; noun, when present, is the app's word for a set; unusedImages, symmetry, ambiguousHeadings, unresolved and leaving are kept out of count, which counts link problems only (leaving is never counted anywhere, but is still yours to read: offer to add the files it lands on); --edge a,b keeps those edge kinds only (link: the body links' sections); reports, exits 0",
      run: async (_pos, flags, session) => {
        const edge = edgeList(flags.edge, "link-check");
        printJson(await postCmd(session, { op: "link.check", ...(edge ? { edge } : {}) }));
      },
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
        "edge",
      ],
      positionals: [],
      describe:
        "the session's documents and the typed links between them: nodes (path, title, kind, the kind's label, canon, links in and out) and edges (from, to, rel, count; rel [] is an untyped link), read from each document's ACTIVE version. --focus <doc> centres on one, --hops n (0-3, default 1) says how far; --kind a,b keeps documents of those kinds (the matched profile's kind, else the frontmatter type) and drops the rest BEFORE the hop search, so a focus reaches only through those kinds, and documents with no kind go too unless --kindless; --rel a,b keeps links with those relations (--untyped keeps untyped ones too) and keeps every document, though a focus then reaches only along the kept links; --within <folder> keeps one folder; --limit n keeps the n best connected (at most 500). relations and untyped count the links in view before --rel, kinds the documents before --kind; total.links counts links, total.edges folded pairs; warnings says what in the filter matched nothing. --bundles adds the bundles whose type reads references (an app's boards) as nodes of their own kind, not canon (bundle: { noun }), with an edge marked reference: true to each file their cards point at. An app that adds edges of its own has them in edges too, marked edge: <kind> (frontmatter), with edgeKinds counting links per kind (link: the body links); --edge a,b keeps those kinds only",
      run: async (_pos, flags, session) => {
        const list = (v: FlagValue | undefined, what: string): string[] | undefined => {
          if (typeof v !== "string") return undefined;
          const names = v
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s !== "");
          if (names.length === 0) die(`graph ${what}: name at least one`, "usage");
          return names;
        };
        // Relations are read case-folded (`parseRel`), so a filter is too.
        const rel = list(flags.rel, "--rel")?.map((r) => r.toLowerCase());
        const kind = list(flags.kind, "--kind");
        const edge = edgeList(flags.edge, "graph");
        const hops =
          typeof flags.hops === "string" ? parseCount(flags.hops, "graph --hops") : undefined;
        if (hops !== undefined && hops > 3) die("graph --hops: at most 3", "usage");
        const limit =
          typeof flags.limit === "string" ? parseCount(flags.limit, "graph --limit") : undefined;
        if (limit === 0) die("graph --limit: must be at least 1", "usage");
        printJson(
          await postCmd(session, {
            op: "graph",
            ...(typeof flags.focus === "string" ? { focus: docArg(flags.focus) } : {}),
            ...(hops !== undefined ? { hops } : {}),
            ...(rel ? { rel } : {}),
            ...(flags.untyped === true ? { untyped: true } : {}),
            ...(kind ? { kind } : {}),
            ...(flags.kindless === true ? { kindless: true } : {}),
            ...(typeof flags.within === "string" ? { within: resolve(flags.within) } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(flags.bundles === true ? { bundles: true } : {}),
            ...(edge ? { edge } : {}),
          }),
        );
      },
    },
    {
      name: "profiles",
      flags: SESSION,
      positionals: [],
      describe:
        "the world's document profiles (_meta/profiles/<kind>.json, the nearest folder's file winning per kind): each kind with its label and canon (false for a kind the world marks not canon), the file it came from and how many documents match it (and how many of those have warnings), the frontmatter types no profile defines, how many documents have no type, and broken profile files with why",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "profiles" }));
      },
    },
    {
      name: "profile",
      flags: [...SESSION, "doc"],
      positionals: [],
      describe:
        "how one document (--doc: a path, or the open one) matched a profile: its type, kind and canon, the profile's label and the file it came from, its warnings (each with a fix in words), and the fields the profile expects with each one's rule and description; when nothing matched, why; read from its ACTIVE version",
      run: async (_pos, flags, session) => {
        printJson(await postCmd(session, { op: "profile", ...withDoc(flags) }));
      },
    },
    {
      name: "profile-check",
      flags: SESSION,
      positionals: [],
      describe:
        "every profile warning in the session (file, field, rule, what is wrong and a fix in words), read from each document's ACTIVE version, and every broken profile file with why; a warning never blocks a save; reports, exits 0",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "profile.check" }));
      },
    },
    {
      name: "relations",
      flags: SESSION,
      positionals: [],
      describe:
        "the world's relation vocabulary (_meta/profiles/_relations.json, the nearest file winning per relation) and how the links use it: files (each vocabulary file, broken ones with why and the line and column), declared (each relation with its label, means, symmetric, inverse, color, the file and how many links use it there), undeclared (relations links use where a vocabulary is in force but does not declare them), used (every relation in use, by count); a broken file defines nothing until fixed",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "relations" }));
      },
    },
    {
      name: "reveal",
      flags: SESSION,
      positionals: [{ name: "path", required: true }],
      describe:
        "show a path in the file manager; only the session folder and what the context shows, anything else is not_found",
      run: async (pos, _flags, session) => {
        printJson(await postCmd(session, { op: "reveal", path: resolve(pos[0] as string) }));
      },
    },
    {
      name: "doctor",
      flags: SESSION,
      positionals: [],
      describe: "what is worth looking at in this session, each finding saying what to do",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "doctor" }));
      },
    },
    {
      name: "close",
      flags: SESSION,
      positionals: [],
      describe: "shut the session down (the manifest stays, for open --restore)",
      run: async (_pos, _flags, session) => {
        const r = await postCmd(session, { op: "close" });
        printJson({ ok: true, sent: "close", session: r.session });
      },
    },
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
