/**
 * The workspace CLI's command that starts things: `open`, a new session or a
 * saved one brought back (`--restore`), with the refusal when another daemon
 * holds the session. `createWorkspaceCli` builds it with the daemon client
 * (`./client.ts`); its only state is the options and the client it is given.
 * Part of the CLI's start path, so it imports only what `../verbs.ts` imports;
 * `verbs.ts` re-exports every name it exported before.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { printJson } from "../../lib/printJson";
import {
  DAEMON_LOCK,
  elapsedSeconds,
  type LockRecord,
  processCommand,
  readDaemonLock,
  startedBy,
} from "../../wire/daemonLock";
import { startDaemon } from "../../wire/detach";
import { pidAlive, type SessionPointer } from "../../wire/discovery";
import { die } from "../../wire/errors";
import { TIMER_MAX_S } from "../../wire/housekeeping";
import { hasHomeWorkspace } from "../noHome";
import type { WorkspaceCliOptions } from "../verbs.ts";
import { type CliClient, daemonRefused } from "./client.ts";
import { contextPaths, defaultWorkspace, type Flags, flagSeconds, openingFolder } from "./parse.ts";

/** Keep the newest `LOG_KEEP - 1` daemon logs, so the one about to be written makes `LOG_KEEP`. */
const LOG_KEEP = 10;
function pruneLogs(logDir: string): void {
  let names: string[] = [];
  try {
    names = readdirSync(logDir).filter((n) => /^daemon-\d+-\d+\.log$/.test(n));
  } catch {
    return;
  }
  const byAge = names.sort((a, b) => Number(a.split("-")[1]) - Number(b.split("-")[1]));
  for (const n of byAge.slice(0, Math.max(0, byAge.length - (LOG_KEEP - 1)))) {
    try {
      unlinkSync(join(logDir, n));
    } catch {
      /* already gone */
    }
  }
}

/** How long `open` waits for its daemon by default, and so how long a bare tail waits on an ended newest session. */
export const DEFAULT_START_TIMEOUT_MS = 45_000;

/** How long `open` waits at least for a running daemon to put back a pointer that went: it checks every second. */
const POINTER_HEAL_MS = 2500;

/** How long `open` gives a running daemon to answer `/state` before it counts as not answering. */
const ANSWER_MS = 3000;

/** What the lifecycle command reads of the CLI's options. */
export type LifecycleOptions = Pick<
  WorkspaceCliOptions,
  "app" | "daemon" | "sessionsRoot" | "appHome"
>;

export function createLifecycleCommands(opts: LifecycleOptions, client: CliClient) {
  const app = opts.app.name;
  /** The app has no home workspace: nothing is written where the caller did not point. */
  const noHome = !hasHomeWorkspace(opts.app);
  const { restorable, readSession, postCmd } = client;

  /** Whether the daemon a pointer names answers. */
  /**
   * Whether the daemon a pointer names answers, within a bound: a stuck
   * process's port still accepts the connection and then never replies, and
   * an unbounded wait on it hung `open` for as long as the fetch would wait.
   */
  const answers = (p: SessionPointer): Promise<boolean> =>
    fetch(`http://127.0.0.1:${p.port}/state`, { signal: AbortSignal.timeout(ANSWER_MS) }).then(
      (r) => r.status === 200,
      () => false,
    );

  function alreadyRunning(id: string, url: string): never {
    return die(`session ${id} is already running at ${url}`, "conflict", {
      hint: `use it: state --session ${id}`,
    });
  }

  /**
   * The daemon `open --restore` started refused: another daemon holds the
   * session's lock (two restores at once, both past the check above). The
   * loser gets the same refusal a restore of a running session gets, naming
   * the winner's URL, whatever the timing: an agent reads one outcome for one
   * state.
   *
   * The holder is found through its pointer. One still starting has none yet,
   * so this waits out what is left of the holder's own start window, counted
   * from when it took the lock (the lock's `at`), never a fresh one: a daemon
   * that has held the session for an hour is not starting. One that is up but
   * whose pointer went (the OS cleaned the temp folder) puts it back within a
   * second, so that much is always waited. A holder found neither way does not
   * answer: the refusal names its pid and lock and how to stop it. It never
   * offers a verb that finds the session by its pointer, which would fail and
   * send the agent back here.
   */
  async function refuseLockedRestore(id: string, pid: number, waitMs: number): Promise<never> {
    const dir = join(opts.sessionsRoot(), id);
    const rec = readDaemonLock(dir);
    const since = rec !== null && rec.pid === pid ? rec.at : Date.now();
    const deadline = Math.max(since + waitMs, Date.now() + POINTER_HEAL_MS);
    while (Date.now() < deadline && pidAlive(pid)) {
      const p = readSession(id);
      if (p && p.pid === pid && (await answers(p))) alreadyRunning(id, p.url);
      await Bun.sleep(100);
    }
    if (!pidAlive(pid))
      return die(
        `session ${id} was held by another daemon (pid ${pid}), which stopped before it answered`,
        "conflict",
        { hint: `bring it back: open --restore ${id}` },
      );
    const held = Math.round((Date.now() - since) / 1000);
    const lockPath = join(dir, DAEMON_LOCK);
    const confirmed = confirmHolder(id, pid, rec);
    if (confirmed === true)
      return die(
        `session ${id} is held by another daemon (pid ${pid}, for ${held}s), which does not answer (lock: ${lockPath})`,
        "conflict",
        {
          hint: `if that daemon is stuck, stop it with \`kill ${pid}\`, then \`open --restore ${id}\` (its lock is then recovered)`,
        },
      );
    // ⛔ NEVER A STOP VERB ON A PID NOT SHOWN TO BE THIS SESSION'S DAEMON: an
    // agent acts on a hint as written, and a lock can name a reused pid or
    // another session's healthy daemon.
    return die(
      `session ${id} is locked by pid ${pid}, which does not answer as its daemon (lock: ${lockPath})`,
      "conflict",
      {
        hint: `pid ${pid} could not be confirmed as this session's ${app} daemon (${confirmed}), so do not stop it on this word: check it with \`ps -p ${pid} -o command=\`. If it is not this session's daemon, the lock is stale: remove ${lockPath}, then \`open --restore ${id}\``,
      },
    );
  }

  /**
   * Whether `pid` is shown to be this app's daemon for session `id`: the lock
   * names it and this session, its command line is this app's daemon, and it
   * was running when the lock was written (not a reused pid). True, or why not.
   */
  function confirmHolder(id: string, pid: number, rec: LockRecord | null): true | string {
    if (rec === null || rec.pid !== pid) return "the lock no longer names it";
    if (rec.session !== id)
      return rec.session === undefined
        ? "the lock does not say which session it was taken for"
        : `the lock was taken for session ${rec.session}`;
    const cmd = processCommand(pid);
    if (cmd === null) return "`ps` cannot say what it is";
    const entry = opts.daemon.args.at(-1);
    if (entry !== undefined && !cmd.includes(entry)) return `it is not running ${entry}`;
    const restoring = /(?:^|\s)--restore\s+(\S+)/.exec(cmd)?.[1];
    if (restoring !== undefined && restoring !== id)
      return `it is the daemon of session ${restoring}`;
    const e = elapsedSeconds(pid);
    if (e === null) return "`ps` cannot say when it started";
    if (!startedBy(e, rec.at)) return "it started after the lock was taken, so its pid was reused";
    return true;
  }

  async function cmdOpen(pos: string[], flags: Flags): Promise<void> {
    // Read before anything starts: a value that is not a number is refused
    // here, so no daemon is ever spawned on it (`readSeconds`).
    const timeoutS = flagSeconds(
      flags.timeout,
      "--timeout",
      "seconds idle before the session closes (default 1800); 0 stands until closed",
    );
    const startTimeoutS = flagSeconds(
      flags["start-timeout"],
      "--start-timeout",
      `seconds to wait for the daemon to start (at least 5, at most ${TIMER_MAX_S})`,
      // One `setTimeout` (`startDaemon`); `--timeout` has no such ceiling.
      TIMER_MAX_S,
    );
    const root = opts.sessionsRoot();
    // No home workspace: a new session opened on nothing shows the folder it
    // was opened in, as an ordinary entry (a set) the human sees and can
    // remove, never a hidden destination. Given paths, those are the session.
    const opening =
      noHome && pos.length === 0 && typeof flags.restore !== "string"
        ? openingFolder(process.cwd(), root, opts.appHome?.())
        : null;
    const paths = opening && "path" in opening ? [opening.path] : contextPaths(pos, "open");

    if (typeof flags.restore === "string") {
      const id = flags.restore;
      if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(id))
        die(`"${id}" is not a session id`, "usage", {
          hint: "a session id is the session_id that `open` printed",
        });
      if (!existsSync(join(root, id, "manifest.json"))) {
        const saved = restorable();
        die(`no saved session "${id}" under ${root}`, "not_found", {
          choices: saved.sort(),
          ...(saved.length === 0 ? { hint: "no saved sessions yet" } : {}),
        });
      }
      const live = readSession(id);
      if (live && (await answers(live))) alreadyRunning(id, live.url);
    }

    const daemonArgs = [...opts.daemon.args];
    // The token as given (trimmed), not `String(n)`: a large count prints as
    // `1e+21`, which the daemon's own read would refuse.
    if (timeoutS !== undefined) daemonArgs.push("--timeout", String(flags.timeout).trim());
    if (typeof flags.restore === "string") daemonArgs.push("--restore", flags.restore);
    // A new session's workspace is the folder holding the one folder it was
    // given, else where `open` ran, never a set's folder (`defaultWorkspace`).
    // None at all: the session's own `imported/`. A restored one keeps its own.
    // An app with no home workspace is given none.
    else if (!noHome) {
      const ws = defaultWorkspace(paths, process.cwd());
      if (ws !== undefined) daemonArgs.push("--workspace", ws);
    }

    if (opts.daemon.cwd !== undefined && !existsSync(opts.daemon.cwd))
      die(
        `${app} cannot start its daemon: the working directory it needs is missing: ${opts.daemon.cwd}`,
        "internal",
      );

    // The daemon's stderr goes to a log file, not to this CLI's stderr. An
    // inherited stderr outlives the CLI inside the detached daemon, so any caller
    // that reads `open`'s stderr to EOF (a test harness, a tool runner) waits for
    // the whole session. A file holds no pipe, and a start failure quotes its tail.
    const logDir = join(dirname(root), "logs");
    mkdirSync(logDir, { recursive: true });
    pruneLogs(logDir);
    const logFile = join(logDir, `daemon-${Date.now()}-${process.pid}.log`);
    daemonArgs.push("--log", logFile);

    const startTimeoutMs =
      startTimeoutS !== undefined
        ? Math.max(5000, Math.round(startTimeoutS * 1000))
        : DEFAULT_START_TIMEOUT_MS;

    type Handshake = {
      url: string;
      port: number;
      session_id: string;
      mode?: string;
      dir?: string;
      /** Where drops and new top-level documents land: what `open` names for the agent. */
      workspace?: string;
      ok?: boolean;
      status?: number;
      error?: string;
      /** The pid of the daemon that holds the session's lock, when this one refused for it. */
      locked_by?: number;
    };
    let hs: Handshake;
    try {
      ({ ready: hs } = await startDaemon<Handshake>({
        command: opts.daemon.command,
        args: daemonArgs,
        ...(opts.daemon.cwd ? { cwd: opts.daemon.cwd } : {}),
        env: opts.daemon.env ?? process.env,
        logFile,
        startTimeoutMs,
      }));
    } catch (err) {
      die(
        `${app} daemon failed to start: ${err instanceof Error ? err.message : String(err)}`,
        "internal",
        { hint: `daemon log: ${logFile}` },
      );
    }
    if (hs.ok === false && typeof hs.locked_by === "number" && typeof flags.restore === "string")
      await refuseLockedRestore(flags.restore, hs.locked_by, startTimeoutMs);
    if (hs.ok === false) daemonRefused("open", hs.status ?? 500, hs);

    let entries: unknown[] = [];
    if (paths.length > 0) {
      // The CLI's own act, not the agent's: no "agent listening" before a tail.
      const r = await postCmd(hs.session_id, { op: "context.add", paths }, { presence: false });
      entries = (r.entries as unknown[]) ?? [];
    }
    printJson({
      ...hs,
      ...(paths.length > 0 ? { entries } : {}),
      // The opening folder was not added, and why: the session starts empty.
      ...(opening && "skipped" in opening
        ? {
            entries: [],
            note: `nothing was added: ${opening.skipped}. Add a folder with \`add <folder>\``,
          }
        : {}),
    });

    if (!flags["no-open"]) {
      const opener =
        process.platform === "darwin"
          ? "open"
          : process.platform === "win32"
            ? "start"
            : "xdg-open";
      spawn(opener, [hs.url], { detached: true, stdio: "ignore" }).unref();
    }
  }

  return { cmdOpen };
}
