/**
 * The workspace CLI's `tail`, the watch the agent's Monitor wraps, and the
 * smaller commands beside it: `state`, `workspace` and `import`.
 * `createWorkspaceCli` builds them with the daemon client (`./client.ts`);
 * their only state is whether the tail has reported losing the daemon. Part of
 * the CLI's start path, so it imports only what `../verbs.ts` imports.
 */

import { readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { docExtensions, isDocName } from "../../lib/docFormat.ts";
import { printJson } from "../../lib/printJson";
import { die } from "../../wire/errors";
import { commandLine, tailCommand, tailWithHandoff } from "../../wire/tailHandoff";
import { AGENT_ALL_PARAM, AGENT_ONCE_PARAM, AGENT_TAIL_PARAM, TAIL_IDLE_MS } from "../heartbeat";
import { hasHomeWorkspace, locationHint } from "../noHome";
import type { WorkspaceCliOptions } from "../verbs.ts";
import { type CliClient, daemonRefused } from "./client.ts";

/**
 * What the tail and the commands beside it read of the CLI's options.
 * `endedGraceMs` is the CLI's resolved grace, the one `cli.tailEndedGraceMs`
 * exports, so the value tested is the value the tail waits on.
 */
export type TailOptions = Pick<WorkspaceCliOptions, "app"> & { endedGraceMs: number };

export function createTailCommands(opts: TailOptions, client: CliClient) {
  const app = opts.app.name;
  const { endedGraceMs } = opts;
  /** The app has no home workspace: nothing is written where the caller did not point. */
  const noHome = !hasHomeWorkspace(opts.app);
  const { endedBy, newestSession, readSession, requireSession, api, postCmd } = client;

  async function cmdState(session: string | undefined, full: boolean): Promise<void> {
    const s = requireSession(session);
    const { status, data } = await api(s.port, "GET", `/state${full ? "?full=1" : ""}`);
    if (status !== 200) daemonRefused("state", status, data);
    printJson(data);
  }

  /** `workspace` alone prints it; `workspace <dir>` sets it (relative to the caller's cwd). */
  async function cmdWorkspace(dir: string | undefined, session: string | undefined): Promise<void> {
    if (dir === undefined) {
      const s = requireSession(session);
      const { status, data } = await api(s.port, "GET", "/state");
      if (status !== 200) daemonRefused("workspace", status, data);
      printJson({ workspace: (data as { workspace?: unknown }).workspace });
      return;
    }
    const abs = resolve(dir);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(abs);
    } catch {
      die(`no such folder: ${abs}`, "not_found");
    }
    if (!st.isDirectory()) die(`the workspace must be a folder: ${abs}`, "usage");
    printJson(await postCmd(session, { op: "workspace.set", path: abs }));
  }

  /** `import <file>`: the file's text is sent, so the daemon writes a copy into the workspace folder. */
  async function cmdImport(
    file: string,
    session: string | undefined,
    into?: string,
  ): Promise<void> {
    // No home workspace: the copy goes where the caller points, or nowhere.
    if (noHome && into === undefined)
      die(
        `import: name the folder the copy goes in with --into <folder>: ${app} has no default folder`,
        "usage",
        { hint: locationHint(opts.app) },
      );
    const abs = resolve(file);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(abs);
    } catch {
      die(`no such file: ${abs}`, "not_found");
    }
    if (st.isDirectory())
      die(`${abs} is a folder: a folder cannot be imported`, "usage", {
        hint: "add it with `add <folder>` instead",
      });
    if (!st.isFile() || !isDocName(abs))
      die(`not a document the workspace opens: ${abs}`, "usage", { choices: docExtensions() });
    printJson(
      await postCmd(session, {
        op: "import",
        name: basename(abs),
        text: readFileSync(abs, "utf8"),
        ...(into !== undefined ? { dir: resolve(into) } : {}),
      }),
    );
  }

  /**
   * Whether the tail has already reported that it lost the daemon. One per CLI
   * (each `createTailCommands` call) because a tail is one process doing one
   * thing, and the two hooks that read it are handed to a client that owns its
   * own loop.
   */
  let disconnected = false;

  /**
   * The watch. Ends itself before Monitor's cap with one line naming the next
   * act (`../wire/tailHandoff.ts`): re-arm Monitor, go to a background `--once`,
   * or come back from a closed or lost session with `open --restore`. A `--since`
   * re-arm prints no grounding line: the agent already knows the session, and the
   * line would count as noise in the window's wake.
   */
  async function cmdTail(
    session: string | undefined,
    since: number,
    o: { once: boolean; all: boolean; sinceGiven: boolean; epoch?: string },
  ): Promise<number> {
    let boundId = session;
    const reArm = session !== undefined || o.sinceGiven;
    /** The ended newest session a bare tail is waiting out, and since when. */
    let endedSeen: { id: string; at: number } | undefined;
    let grounded = o.sinceGiven;
    // `--all` rides every re-arm: a tail asked for the quiet events keeps asking.
    const pin = () => [
      ...(boundId !== undefined ? ["--session", boundId] : []),
      ...(o.all ? ["--all"] : []),
    ];
    return await tailWithHandoff<{ id?: number; epoch?: string; type?: string; by?: unknown }>(
      {
        resolve: () => {
          const s = readSession(boundId);
          if (!s) return null;
          if (!boundId) boundId = s.session_id;
          if (!grounded) {
            grounded = true;
            process.stdout.write(
              `${JSON.stringify({ type: "grounding", spell: app, session_id: s.session_id, port: s.port })}\n`,
            );
          }
          return `http://127.0.0.1:${s.port}`;
        },
        onUnresolved: ({ everResolved }) => {
          // A tail given --session or a bookmark is re-arming an existing
          // session, so not finding it means it closed (in the gap, say): the
          // handoff says `tail.closed`, never a silent retry-forever.
          if (everResolved || reArm) return "stop";
          // A bare tail routes as every other verb does: to the newest session
          // only, re-read on every retry, so a session that comes up binds.
          //
          // ⚠ AN ENDED NEWEST SESSION MAY BE ABOUT TO BE REPLACED. A daemon
          // that `open` is starting (new, or restoring this one) records itself
          // as the newest only once it is up (`recordLastOpened`, after its
          // pointer), and an agent often arms the tail and runs `open` in the
          // same breath. So the end must hold through the grace window
          // (`open`'s start timeout) before the tail says `tail.closed` about
          // it, with its `by`, rather than waiting forever for a daemon that
          // will not come back. A newest session with no end recorded, or none
          // at all, is waited on as before.
          //
          // An end `by: "agent"` stops at once: the agent closed it itself, and
          // is the one who would be opening the next.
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
              process.stderr.write(
                `# session ${newest} was ended (by ${by}); waiting ${Math.round(endedGraceMs / 1000)}s for a new one before stopping...\n`,
              );
            }
            if (now - endedSeen.at >= endedGraceMs) {
              boundId = newest;
              return "stop";
            }
            return "retry";
          }
          endedSeen = undefined;
          process.stderr.write("# no session yet, retrying...\n");
          return "retry";
        },
        path: "/events",
        since,
        // Marks this reader as the agent's, so the surface can say one is listening.
        query: (cursor) => ({
          since: String(cursor),
          [AGENT_TAIL_PARAM]: "1",
          ...(o.once ? { [AGENT_ONCE_PARAM]: "1" } : {}),
          ...(o.all ? { [AGENT_ALL_PARAM]: "1" } : {}),
        }),
        ...(o.epoch ? { sinceEpoch: o.epoch } : {}),
        cursorOf: (ev) => (typeof ev.id === "number" ? ev.id : undefined),
        epochOf: (ev) => (typeof ev.epoch === "string" ? ev.epoch : undefined),
        // A different epoch on reconnect means the daemon restarted; ids began again.
        onEpochChange: (epoch) => JSON.stringify({ type: "epoch.changed", epoch }),
        terminal: (ev) => ev.type === "closed",
        idleMs: TAIL_IDLE_MS,
        // A keepalive is proof of life, so it is also what clears a reported
        // disconnection. There is no `onConnect` hook and this is the honest
        // substitute: the daemon only sends comments down a live stream.
        onComment: () => {
          if (!disconnected) return `: ${app}-keepalive`;
          disconnected = false;
          return JSON.stringify({ type: "tail.reconnected" });
        },
        // One line per episode, not per attempt. The client reconnects with
        // backoff forever, so a hook that spoke every time would emit a line
        // every few seconds for as long as the daemon stayed down, which is how
        // a watcher gets muted. Without it a dead daemon and a quiet one are the
        // same thing from out here: a graceful close emits `closed` and ends the
        // tail, but a crash, a kill -9 or a sleeping laptop emits nothing.
        onDisconnect: ({ cause, status }) => {
          if (disconnected) return null;
          disconnected = true;
          return JSON.stringify({
            type: "tail.disconnected",
            cause,
            ...(status !== undefined ? { status } : {}),
            note: "retrying; the session may have closed or crashed",
          });
        },
      },
      {
        spell: app,
        mode: o.once ? "once" : "watch",
        presence: false,
        // The `closed` event says who ended it; `tail.closed` carries it as
        // `by`, and a human end tells the agent to stop and not reopen.
        closedBy: (ev) => (typeof ev.by === "string" ? ev.by : undefined),
        // A re-arm after the end never sees `closed`; the manifest's
        // `ended.by` is the same fact, and it outlives the daemon.
        goneBy: () => (boundId !== undefined ? endedBy(boundId) : undefined),
        commands: {
          tail: ({ since: at, once, epoch }) => tailCommand(["tail", ...pin()], at, once, epoch),
          comeBack: () => commandLine(["open", "--restore", boundId ?? "<id>", "--no-open"]),
        },
      },
    );
  }

  return { cmdState, cmdWorkspace, cmdImport, cmdTail };
}
