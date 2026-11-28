/**
 * The workspace CLI's client of the daemon: finding a session (the newest, or
 * the one named), the refusal when none answers, the HTTP call to it, and the
 * refusal of a write that names no session while several are live.
 * `createWorkspaceCli` builds one and hands it to its verbs; its only state is
 * the options it is given. Part of the CLI's start path, so it imports only
 * what `../verbs.ts` imports; `verbs.ts` re-exports every name it exported
 * before.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  LAST_OPENED,
  livePointers,
  pidAlive,
  readLastOpened,
  readPointer,
  type SessionPointer,
} from "../../wire/discovery";
import { die, type ErrExtra, type ErrKind } from "../../wire/errors";
import { NOT_PRESENCE_HEADER } from "../heartbeat";
import type { WorkspaceCliOptions } from "../verbs.ts";

/**
 * The `/cmd` ops that only read a session (#137). Everything else writes: the
 * chat, a task, a version, a note, the files, the human's view (`show`,
 * `reveal`), their pulse (`working`), or the session's life (`close`). An op not
 * listed here, nor in the app's own `readOps`, is a write, so a new verb is safe
 * before anyone classifies it. `state` and `workspace` with no folder read over GET and
 * `tail` streams; none of them goes through here, and all of them read.
 *
 * ⛔ A read with no `--session` stays lenient: it goes to the newest session as
 * it always has, whatever else is live. A write is refused while several are
 * live (`refuseAmbiguousWrite`): a read of the wrong session misleads the agent,
 * a write to it puts the agent's words in another human's project.
 */
const READ_OPS: ReadonlySet<string> = new Set([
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
  "doctor",
]);

/**
 * Whether a `/cmd` writes to its session. `image.settings` with nothing to set
 * prints them. `appReads` is the app's own read ops (`WorkspaceCliOptions.readOps`).
 */
export function writesSession(
  msg: { op: string; [key: string]: unknown },
  appReads: readonly string[] = [],
): boolean {
  if (msg.op === "image.settings")
    return ["format", "quality", "maxSide"].some((k) => msg[k] !== undefined);
  return !READ_OPS.has(msg.op) && !appReads.includes(msg.op);
}

/** A daemon's refusal, mapped to the house taxonomy. */
export function daemonRefused(what: string, status: number, data: unknown): never {
  const kind: ErrKind =
    status === 400
      ? "usage"
      : status === 404
        ? "not_found"
        : status === 409
          ? "conflict"
          : "internal";
  const body = (data ?? {}) as { error?: unknown; choices?: unknown; hint?: unknown };
  const choices = Array.isArray(body.choices) ? body.choices.map(String) : undefined;
  // The daemon's own hint, forwarded: a refusal that knows what to do next must
  // not drop that knowledge on the floor.
  const hint = typeof body.hint === "string" ? body.hint : undefined;
  die(typeof body.error === "string" ? body.error : `${what} failed (HTTP ${status})`, kind, {
    ...(hint ? { hint } : {}),
    ...(choices ? { choices } : {}),
    ...(data !== null && data !== undefined ? { server: data } : {}),
  });
}

/** What the client reads of the CLI's options. */
export type CliClientOptions = Pick<
  WorkspaceCliOptions,
  "app" | "sessionsRoot" | "discovery" | "readOps"
>;

/** The daemon client a workspace CLI's verbs share. */
export type CliClient = ReturnType<typeof createCliClient>;

export function createCliClient(opts: CliClientOptions) {
  const app = opts.app.name;

  // ── finding the daemon ──────────────────────────────────────────────────

  /**
   * Sessions whose work is still on disk, newest first. A dead session is not a
   * lost one: the manifest and every version file live on disk, so a daemon that
   * has exited (the idle timeout, a crash, a reboot) costs the URL and nothing
   * else, and the only thing the tooling said was "no running session", which
   * reads like the work is gone.
   */
  function restorable(): string[] {
    const dir = opts.sessionsRoot();
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "manifest.json")))
        .map((e) => ({ id: e.name, at: statSync(join(dir, e.name, "manifest.json")).mtimeMs }))
        .sort((a, b) => b.at - a.at)
        .map((e) => e.id);
    } catch {
      return [];
    }
  }

  /** Who ended a saved session, read from its manifest (which outlives the daemon). */
  function endedBy(id: string): string | undefined {
    try {
      const m = JSON.parse(
        readFileSync(join(opts.sessionsRoot(), id, "manifest.json"), "utf8"),
      ) as {
        ended?: { by?: unknown };
      };
      return typeof m.ended?.by === "string" ? m.ended.by : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The newest session: the one a daemon last started (new or restored), as
   * its record beside the sessions folder says (`recordLastOpened`), which
   * outlives the daemon and its pointer. A home with no record at all (none of
   * its daemons has started since the record existed) falls back to the newest
   * manifest.
   *
   * One rule for every verb with no `--session`, live or not. A verb never
   * reaches past the newest session to an older one that happens to be live:
   * the newest ended, or crashed, is said, by name. The temp directory's
   * `latest` pointer is not consulted: a clean exit removes it, and the scan
   * that stands in for it picks whatever is still live.
   *
   * A record that cannot be trusted (corrupt, not a plain file of this user's,
   * or naming a session no longer saved here) is refused, never replaced by a
   * guess: guessing is how a verb reaches a sibling.
   */
  function newestSession(): string | undefined {
    const r = readLastOpened(dirname(opts.sessionsRoot()));
    if (r.kind === "none") return restorable()[0];
    const why =
      r.kind === "untrusted"
        ? r.why
        : existsSync(join(opts.sessionsRoot(), r.id, "manifest.json"))
          ? null
          : `it names session ${r.id}, which is no longer saved here`;
    if (why === null && r.kind === "ok") return r.id;
    const ids = restorable();
    return die(
      `the newest ${app} session is unknown: the record of the last one started (${join(dirname(opts.sessionsRoot()), LAST_OPENED)}) cannot be trusted: ${why}`,
      "not_found",
      {
        hint:
          ids.length === 0
            ? "no session is saved here: run `open <path>`"
            : "name one with --session (the saved sessions are the choices); opening or restoring a session records it again",
        choices: ids.slice(0, 10),
      },
    );
  }

  /** Null means "no session", and nothing else: ENOENT is the only absence. */
  function readSession(session?: string): SessionPointer | null {
    if (session !== undefined && !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(session))
      die(`"${session}" is not a session id`, "usage", {
        hint: "a session id is the session_id that `open` printed",
      });
    const id = session ?? newestSession();
    if (id === undefined) return null;
    try {
      return readPointer(app, id, opts.discovery);
    } catch (e) {
      return die(e instanceof Error ? e.message : String(e), "internal");
    }
  }

  /**
   * What to say when no daemon answers: about the session asked about
   * (`--session`), or the newest saved one when none was named.
   *
   * A named session is the one the hint names. Offering the newest saved
   * session whatever was asked sent `close --session a` to "bring it back with
   * `open --restore b`", another session. An id that is not saved here (a typo,
   * another app's id, or a session of another home) is said to be not here,
   * with the saved ones as `choices`, not told to restore itself.
   *
   * A human end is routed on the manifest's `ended.by`, not on prose: the human
   * ended it on purpose, so the refusal says so, names that session, and offers
   * no reopen as the next act (`choices` would invite one too).
   */
  function noSession(session?: string): { message: string; extra: ErrExtra } {
    const ids = restorable();
    const id = session ?? newestSession();
    if (id === undefined)
      return {
        message: `no running ${app} session`,
        extra: { hint: "no session has been opened yet: run `open <path>`" },
      };
    if (!ids.includes(id))
      return {
        message: `no ${app} session ${id} is saved here (${opts.sessionsRoot()})`,
        extra: {
          hint:
            ids.length === 0
              ? "no session has been saved here yet: run `open <path>`"
              : "pass --session one of the saved sessions, or drop it for the most recent",
          choices: ids.slice(0, 10),
        },
      };
    if (endedBy(id) === "human")
      return {
        message: `the human ended session ${id}`,
        extra: {
          hint: `the human ended this session on purpose; do not reopen it unless they ask. If they ask: \`open --restore ${id}\``,
        },
      };
    return {
      message: `no running ${app} session ${id}`,
      extra: {
        // The command, with the id already in it. A hint that says "you can
        // restore a session" leaves the reader to find the id and guess the flag.
        hint: `no daemon is running for session ${id}, but its work is on disk: bring it back with \`open --restore ${id}\``,
        // Only this session: the act on offer is restoring it, and another
        // saved session (perhaps a live one) is not a way to do that.
        choices: [id],
      },
    };
  }

  function requireSession(session?: string): SessionPointer {
    const found = readSession(session);
    // A pointer whose daemon is gone (a crash, a kill -9) names a session that
    // is not running: said as such, with its own way back, rather than a
    // transport failure on its port.
    const s = found !== null && pidAlive(found.pid) ? found : null;
    if (!s) {
      const { message, extra } = noSession(session);
      die(message, "not_found", extra);
    }
    return s;
  }

  async function api(
    port: number,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ status: number; data: unknown }> {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers:
        body !== undefined ? { "content-type": "application/json", ...extraHeaders } : extraHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, data };
  }

  /**
   * The folders a saved session shows (its context entries' roots), read from
   * its manifest: what tells two live sessions apart for the agent choosing.
   * Best-effort: a manifest that cannot be read shows none.
   */
  function foldersOf(id: string): string[] {
    try {
      const m = JSON.parse(
        readFileSync(join(opts.sessionsRoot(), id, "manifest.json"), "utf8"),
      ) as { context?: { root?: unknown }[] };
      return (m.context ?? []).flatMap((e) => (typeof e.root === "string" ? [e.root] : []));
    } catch {
      return [];
    }
  }

  /**
   * #137: a write with no `--session` while more than one session of this app is
   * live is refused, never sent to the newest. The newest is whichever session
   * a daemon last started, so a second session opened for another project
   * silently became the target of an agent that never named one, and every
   * write answered `ok: true`.
   *
   * Live is the pointer's daemon answering to `pidAlive` (a dead pointer is a
   * crash and does not count), among the sessions saved in this home: another
   * home's sessions are never the newest here, so they cannot be reached by
   * mistake. One live session, or none, and the verb goes on as before.
   *
   * `usage` (exit 2): the caller fixes it by changing the command, adding
   * `--session`; nothing about the sessions is wrong. `token` is
   * `ambiguous_session`, the stable name to route on.
   */
  function refuseAmbiguousWrite(): void {
    const root = opts.sessionsRoot();
    const live = livePointers(app, opts.discovery).filter((p) =>
      existsSync(join(root, p.session_id, "manifest.json")),
    );
    if (live.length < 2) return;
    const ids = live.map((p) => p.session_id);
    const which = ids
      .map((id) => {
        const folders = foldersOf(id);
        return `${id} (${folders.length > 0 ? folders.join(", ") : "no folders"})`;
      })
      .join("; ");
    die(
      `${live.length} ${app} sessions are running, so a write with no --session could land in another one: name yours`,
      "usage",
      {
        token: "ambiguous_session",
        hint: `pass --session <id> with your session's id (the session_id \`open\` printed, and your tail's grounding line), on every write. Live, newest first: ${which}`,
        choices: ids,
      },
    );
  }

  async function postCmd(
    session: string | undefined,
    msg: { op: string; [key: string]: unknown },
    o: { presence?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const writes = writesSession(msg, opts.readOps);
    if (session === undefined && writes) refuseAmbiguousWrite();
    const s = requireSession(session);
    // A write's reply names the session it went to: the agent can see where its
    // words landed, pinned or not.
    const named = (data: Record<string, unknown>): Record<string, unknown> =>
      writes ? { ...data, session: s.session_id } : data;
    let status: number;
    let data: unknown;
    try {
      ({ status, data } = await api(
        s.port,
        "POST",
        "/cmd",
        msg,
        o.presence === false ? { [NOT_PRESENCE_HEADER]: "1" } : {},
      ));
    } catch (err) {
      // `close` stops the server; a reset is its success. A refused connection
      // (a stale pointer) is a transport failure like any other.
      const message = err instanceof Error ? err.message : String(err);
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (msg.op === "close" && (code === "ECONNRESET" || message.includes("ECONNRESET")))
        return named({ ok: true });
      throw err;
    }
    if (status !== 200) daemonRefused(msg.op, status, data);
    return data !== null && typeof data === "object" && !Array.isArray(data)
      ? named(data as Record<string, unknown>)
      : (data as Record<string, unknown>);
  }

  return {
    restorable,
    endedBy,
    newestSession,
    readSession,
    requireSession,
    api,
    postCmd,
  };
}
