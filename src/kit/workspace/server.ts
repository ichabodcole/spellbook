/**
 * The workspace daemon: the per-session process a surface talks to over a
 * WebSocket and the CLI talks to over HTTP, composed once for every workspace.
 * An app supplies its name and manifest slot, its task runners, its own verbs
 * and its own events; everything else is here.
 *
 * Routes: `/ws` (the surface), `GET /state`, `POST /cmd` and `GET /events?since=`
 * (the CLI), `GET /fs/*` (read-only: a directory listing for path completion, a
 * version's text), the built surface at `/` in release mode, and whatever the
 * app's `http` hook answers first.
 *
 * Every request passes the origin guard before anything else: a page the human
 * is merely browsing must not be able to drive a daemon on loopback.
 *
 * Lifecycle: long-running, one daemon per session, idle timeout (30 minutes by
 * default; the daemon exits with code 124). The event log is in memory and its
 * ids restart at 1, even under `--restore` (which restores the manifest, not the
 * log), so the log is stamped with a per-boot epoch and a tail resets its cursor
 * when the epoch changes.
 *
 * Teardown order, fixed: stop housekeeping, clear the attention timer, close the
 * watchers, abort the runners, persist the manifest, unlink discovery, emit
 * `closed`, drain, release the session's lock. Discovery goes before the
 * `closed` frame so a tail that sees `closed` and a CLI verb that runs right
 * after it both find no pointer to a
 * daemon that is leaving; the other order leaves a window in which a verb
 * resolves a session that will refuse it.
 */

import { existsSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs as nodeParseArgs } from "node:util";
import { homeDir } from "../lib/home.ts";
import { type DaemonLock, releaseDaemonLock, takeDaemonLock } from "../wire/daemonLock.ts";
import { pointerPath, publishPointer, recordLastOpened, removePointer } from "../wire/discovery.ts";
import { drainAndStop, readSeconds, startHousekeeping } from "../wire/housekeeping.ts";
import { resolveMode } from "../wire/serveDist.ts";
import { createAgentOps } from "./daemon/agentOps.ts";
import { createAppWork } from "./daemon/appWork.ts";
import { createCore } from "./daemon/core.ts";
import { createHttp } from "./daemon/http.ts";
import { createImagesIn } from "./daemon/imagesIn.ts";
import { createLinkFollow } from "./daemon/linkFollow.ts";
import { createMessages } from "./daemon/messages.ts";
import { createPicker } from "./daemon/picker.ts";
import { createPrefs } from "./daemon/prefs.ts";
import { createPresence } from "./daemon/presence.ts";
import { messageOf, SessionLockedError } from "./daemon/rules.ts";
import { createSaving } from "./daemon/saving.ts";
import { createStructure } from "./daemon/structure.ts";
import { createSurfaceOps } from "./daemon/surfaceOps.ts";
import { createTrash } from "./daemon/trash.ts";
import type { WorkspaceContext, WorkspaceDaemon, WorkspaceDaemonOptions } from "./daemon/types.ts";
import { createViews } from "./daemon/views.ts";
import { createWatching } from "./daemon/watching.ts";
import { overlapMessage, summary } from "./doctor";
import { type ClosedBy, KIT_EVENT_TAIL, type TailRule } from "./events";
import { History } from "./history";
import { missingDir } from "./noHome";
import { pickerCommand } from "./picker";
import type { MessageAboutOnTail, ServerOp } from "./protocol";
import { checkApp, checkSessionId, newSessionId, SessionError, WorkspaceSession } from "./session";
import { TaskEngine } from "./tasks";
import { attentionKey, notesWaiting, waitingHint, waitingOn } from "./waiting";

export {
  expandHome,
  headingLanding,
  isDotPath,
  rebaseLines,
  surfacePath,
} from "./daemon/landings.ts";
export {
  AGENT_GRACE_MS,
  AGENT_ONCE_GRACE_MS,
  CONTEXT_CHANGED_MAX_WAIT_MS,
  CONTEXT_CHANGED_SETTLE_MS,
  checkAgentCmd,
  IMAGE_ARRIVAL_SETTLE_MS,
  LATE_EDIT_MS,
  SessionLockedError,
} from "./daemon/rules.ts";
export type {
  EmitOptions,
  LogEvent,
  MessageHintInput,
  VerbCall,
  VerbHandler,
  WorkspaceContext,
  WorkspaceDaemon,
  WorkspaceDaemonOptions,
} from "./daemon/types.ts";

/** Kept here for callers that imported it from the daemon; defined in `protocol.ts`. */
export type { MessageAboutOnTail };

export function createWorkspaceDaemon(opts: WorkspaceDaemonOptions): WorkspaceDaemon {
  const app = checkApp(opts.app);
  const appEvents = new Map(Object.entries(opts.events ?? {}));
  for (const [e, rule] of appEvents) {
    if (!e.startsWith(`${app.name}.`) || e.length === app.name.length + 1)
      throw new Error(`app event "${e}" must be named ${app.name}.<event>`);
    if (rule !== "wake" && rule !== "quiet")
      throw new Error(`app event "${e}" must say whether it wakes the agent: "wake" or "quiet"`);
  }
  const verbs = new Map(Object.entries(opts.verbs ?? {}));
  for (const name of verbs.keys())
    if (!name.startsWith(`${app.name}.`) || name.length === app.name.length + 1)
      throw new Error(`app verb "${name}" must be named ${app.name}.<op>`);
  const tailRules = new Map<string, TailRule>([...Object.entries(KIT_EVENT_TAIL), ...appEvents]);
  const platform = opts.platform ?? process.platform;
  const timeoutS = opts.timeoutS ?? 1800;
  const sessionId = opts.restore ?? newSessionId();
  const dir = join(opts.sessionsRoot, sessionId);
  const mode = opts.surface?.distDir ? resolveMode(opts.surface.distDir) : "dev";

  let resolveDone!: (v: { code: number; reason: string; by: ClosedBy }) => void;
  const done = new Promise<{ code: number; reason: string; by: ClosedBy }>((r) => {
    resolveDone = r;
  });
  let resolveShutdown!: () => void;
  const shutdown = new Promise<void>((r) => {
    resolveShutdown = r;
  });

  // Everything the running daemon owns lives in `run`, set by `start`.
  let run: { port: number; session: WorkspaceSession; ctx: WorkspaceContext } | null = null;
  /** While `boot` runs past binding: what a throw must undo. Cleared once it returns. */
  let unwindBoot: (() => void) | null = null;
  /** This session's daemon lock, held from before the session is read until teardown. */
  let lock: DaemonLock | null = null;
  const unlock = () => {
    if (lock) releaseDaemonLock(lock);
    lock = null;
  };
  /**
   * ⛔ ONE DAEMON PER SESSION. Taken before the session is read or written and
   * before a port is bound, so a second daemon on it (two `open --restore` at
   * once, which the CLI's check alone cannot stop) refuses here.
   */
  const lockOrRefuse = () => {
    const r = takeDaemonLock(dir, undefined, sessionId);
    if (!r.ok) throw new SessionLockedError(sessionId, r.holder.pid, r.path);
    lock = r.lock;
  };

  // A function, not a generic arrow: `<T>(` reads as JSX to a tsx parser,
  // and the import-boundary ward audits every file with one.
  function need<T>(v: T | undefined | null, what: string): T {
    if (v === undefined || v === null) throw new Error(`the daemon is not started (${what})`);
    return v;
  }

  return {
    async start() {
      if (run) throw new Error("the daemon is already started");
      try {
        run = await boot();
      } catch (e) {
        // A start that failed after binding leaves nothing behind: no port
        // still listening, no pointer naming it for `close` to get a 500 from.
        unwindBoot?.();
        unlock();
        throw e;
      } finally {
        unwindBoot = null;
      }
    },
    async stop() {
      if (!run) return;
      resolveDone({ code: 0, reason: "stop", by: "agent" });
      await shutdown;
    },
    get url() {
      return `http://127.0.0.1:${need(run, "url").port}`;
    },
    get port() {
      return need(run, "port").port;
    },
    sessionId,
    dir,
    mode,
    done,
    shutdown,
    get session() {
      return need(run, "session").session;
    },
    get context() {
      return need(run, "context").ctx;
    },
  };

  async function boot() {
    const devIndex = mode === "dev" ? await opts.surface?.devIndex?.() : undefined;
    const routes = (devIndex ? { "/": devIndex } : {}) as Record<string, never>;

    // A saved session is locked before it is read. A new one's folder is made
    // by `create`, under an id minted here that nobody else can name yet, and
    // locked straight after. No folder: `restore` refuses it (404). The id is
    // checked first: `--restore ..` must not lock the sessions root's parent.
    if (opts.restore && existsSync(join(opts.sessionsRoot, checkSessionId(opts.restore))))
      lockOrRefuse();
    const session = opts.restore
      ? WorkspaceSession.restore(opts.sessionsRoot, app, opts.restore, {
          ...(opts.appHome !== undefined ? { appHome: opts.appHome } : {}),
        })
      : WorkspaceSession.create(opts.sessionsRoot, app, sessionId, opts.workspace);
    if (!opts.restore) lockOrRefuse();
    if (opts.links) session.readIndex.setLinkSlot(opts.links);
    if (opts.linkCheck) session.readIndex.setLinkCheck(opts.linkCheck);
    if (opts.appHome !== undefined) session.workspacePart.setAppHome(opts.appHome);

    // The prefs file, beside the sessions; the prefs (`daemon/prefs.ts`) read and
    // write it, and `image.import.settings` names it.
    const prefsFile = join(dirname(opts.sessionsRoot), "prefs.json");
    const userHome = homeDir();
    /** Where a Linux zenity is; whether there is a native picker at all is said in the state. */
    const zenity = platform === "linux" ? Bun.which("zenity") : null;
    const hasPicker =
      opts.pick !== undefined || pickerCommand(platform, "folder", "", zenity) !== null;

    /** The context's undo history, in memory on purpose (see `history.ts`). */
    const history = new History();

    // --- channels -------------------------------------------------------------
    // The kernel (`daemon/core.ts`): the sockets, the event log and its SSE
    // clients, `send`, `emit`, the state broadcast and its edit pause. Nothing
    // broadcasts before the views below are built, and presence, built next,
    // is read through an arrow.
    const core = createCore({
      app,
      appEvents,
      tailRules,
      opts,
      agentListening: () => presence.agentListening(),
      viewState: () => views.viewState(),
      sendState: (ws, state, view, frames) => views.sendState(ws, state, view, frames),
    });
    const { log, sseClients, send, emit, broadcastState, touch } = core;
    // Presence (`daemon/presence.ts`): the held selection, and the agent's
    // tails and the grace that holds it.
    const presence = createPresence({ core, session, opts });
    const { heldSelection, agentListening } = presence;
    // The prefs (`daemon/prefs.ts`), read fresh from their file.
    const prefs = createPrefs({ core, prefsFile });
    const { readPrefs } = prefs;
    // The chat on the tail (`daemon/messages.ts`): the snooze and the nudges,
    // a human message's subject and `via`, a save's wakes and the reply hint.
    const messages = createMessages({
      session,
      opts,
      app,
      sessionId,
      heldSelection,
      activeOf: (doc) => activeOf(doc),
    });

    // The task engine is built before the snapshot because the snapshot reads it.
    const engine = new TaskEngine(session, opts.runners ?? {}, {
      emit,
      say: (m) => {
        session.chats.addMessage(m);
        broadcastState();
      },
      changed: () => broadcastState(),
      context: () => ctx,
    });

    const appCtx = (): WorkspaceContext => ctx;
    // The views (`daemon/views.ts`): the snapshot, the state frames, the
    // chat's system lines and the reveal.
    const views = createViews({
      core,
      session,
      opts,
      app,
      sessionId,
      mode,
      platform,
      agentListening,
      heldSelection,
      engine,
      acknowledgedUntil: messages.acknowledgedUntil,
      history,
      relinkView: () => linkFollow.relinkView(),
      readPrefs,
      userHome,
      hasPicker,
      appCtx,
    });
    const { viewState, sendState, refreshAppView, line, announce, revealPath } = views;

    /**
     * A document as a chat line names it for the human: where the sidebar
     * shows it (`set/rel`, `session.places.display`), never the agent's slug. Two
     * documents with one file name (`docs/beta.md`, `other/beta.md`) are told
     * apart this way; the slug (`beta-2`) is the agent's handle, kept for the
     * event's own fields.
     */
    const docName = (slug: string): string => {
      const d = session.documents.findDoc(slug);
      return d ? session.places.display(d.original) : slug;
    };

    /** A create with no folder (`dir`), from either route: a 400 with the app's hint (`missingDir`). */
    const refuseMissingDir = (cmd: { op?: unknown; dir?: unknown }): void => {
      const r = missingDir(app, cmd);
      if (r) throw new SessionError(r.message, 400, undefined, r.hint);
    };

    // --- an app's act onto the history (daemon/appWork.ts) -----------------------
    // Built where its code ran, before `ctx`: building it makes no call.
    const appWork = createAppWork({ core, session, history });
    const { pushAppAct } = appWork;

    const ctx: WorkspaceContext = {
      app: app.name,
      session,
      tasks: engine,
      emit,
      line,
      announce,
      send,
      // An app verb may have changed the context (a stage made in the
      // workspace is a new listed entry): its watches are armed again with the
      // snapshot, so an outside change inside it is seen.
      broadcast: () => {
        syncWatchers();
        broadcastState();
      },
      edit: (doc, version, text) => editActive(doc, version, text),
      history: { push: (act) => pushAppAct(act) },
      touch,
      reveal: revealPath,
      pick: (kind, prompt, defaultName) => pickGuarded(kind, prompt, defaultName),
    };

    // --- the watcher, and the news from outside (daemon/watching.ts) ---------
    // The watchers, the settle and recheck timers, the context cue and what a
    // change from outside is said as. Built where its code ran: building it
    // makes no call and arms no timer or watcher.
    const watching = createWatching({
      core,
      session,
      opts,
      app,
      refreshAppView,
      line,
      announce,
      docName,
    });
    const { syncWatchers, pruneImageThumbs, handleFileEvent, announceOutside } = watching;

    const activeOf = (doc?: string) => {
      const slug = doc ?? session.openDocSlug;
      if (!slug) return null;
      try {
        const v = session.views.doc(slug);
        return { doc: v.slug, version: v.active, path: session.documents.activePath(v.slug) };
      } catch {
        return null;
      }
    };

    // --- the Trash: the human's delete, never the agent's (daemon/trash.ts) ---
    // The Trash function, the one-at-a-time rule, the human's delete and an
    // undo's. Built where its code ran: the Trash function is chosen here, as
    // it was; building it makes no other call and arms no timer.
    const trash = createTrash({
      session,
      opts,
      platform,
      announce,
      syncWatchers,
      placeOf: (p, word) => placeOf(p, word),
    });

    // --- images brought in from outside, and addPaths (daemon/imagesIn.ts) ----
    // Every image from outside as it will be written, the human's drop, a
    // board's and an editor's images with their arrivals, and the shared act
    // of adding paths. Built where its code ran: building it makes no call and
    // arms no timer; the arrivals' settle timers are armed as images arrive.
    const imagesIn = createImagesIn({
      core,
      session,
      opts,
      history,
      announce,
      readPrefs,
      syncWatchers,
      trash,
    });
    const { addPaths } = imagesIn;

    // --- saving (daemon/saving.ts) ----------------------------------------------
    // Switching versions, deleting them, and the edit relay. Built where the
    // switches were kept: building it makes no call and arms no timer.
    const saving = createSaving({
      core,
      session,
      opts,
      ctx,
      announce,
      announceOutside,
      docName,
      forgetRewrite: (slug) => forgetRewrite(slug),
    });
    const { editActive } = saving;

    // --- structure, and how an act names what it acted on (daemon/structure.ts)
    // One structure change from either party, and the names an act gives.
    // Built where its code ran: building it makes no call and arms no timer.
    // The links that follow are built right after it, so it takes their
    // functions as arrows.
    const structure = createStructure({
      core,
      session,
      opts,
      app,
      ctx,
      history,
      announce,
      syncWatchers,
      noteRedoBroke: (m, dir) => linkFollow.noteRedoBroke(m, dir),
      clearRelinkOffer: () => linkFollow.clearRelinkOffer(),
      setRelinkOffer: (o) => linkFollow.setRelinkOffer(o),
      carriesLinks: (inv) => linkFollow.carriesLinks(inv),
      carryLinks: (inv, back, what) => linkFollow.carryLinks(inv, back, what),
      linkEditsOf: (fixes) => linkFollow.linkEditsOf(fixes),
      applyLinkEdits: (edits, what) => linkFollow.applyLinkEdits(edits, what),
      plural: (count, word) => linkFollow.plural(count, word),
      linksDone: (done) => linkFollow.linksDone(done),
      linksFactOf: (done, fixes) => linkFollow.linksFactOf(done, fixes),
      wikiNote: (wiki, what) => linkFollow.wikiNote(wiki, what),
      brokenText: (fixes, wiki, what) => linkFollow.brokenText(fixes, wiki, what),
      brokenFact: (fixes, wiki) => linkFollow.brokenFact(fixes, wiki),
    });
    const { isBundleRoot, nameOf, renamedNames, placeOf } = structure;

    // --- links that follow a rename or move, and undo and redo (daemon/linkFollow.ts)
    // The relink offer, the words and facts for links, the editor following a
    // rewrite, and `applyInverse`. Built right after structure, where its code
    // ran: every need is built before it, so none is an arrow; building it
    // makes no call and arms no timer.
    const linkFollow = createLinkFollow({
      core,
      session,
      opts,
      app,
      ctx,
      history,
      announce,
      handleFileEvent,
      trash,
      isBundleRoot,
      nameOf,
      renamedNames,
    });
    const { forgetRewrite } = linkFollow;

    // --- the native picker, one dialog at a time (daemon/picker.ts) --------------
    // Built where its code ran: building it makes no call and arms no timer.
    const picker = createPicker({
      core,
      session,
      opts,
      app,
      platform,
      zenity,
      addPaths,
      replyRaw: (ws, frame, requestId) => replyRaw(ws, frame, requestId),
    });
    const { pickGuarded } = picker;

    // --- surface messages (WebSocket) ------------------------------------------
    /**
     * Answer one socket. `requestId` is the `rid` of the client frame being
     * answered, bound by whoever dispatched it (never read from shared state),
     * and is echoed on every reply to that request, success frames included.
     */
    const replyRaw = (
      ws: import("bun").ServerWebSocket<unknown>,
      frame: ServerOp | { op: string },
      requestId: string | number | undefined,
    ) => {
      try {
        const out = requestId !== undefined ? { ...frame, requestId } : frame;
        ws.send(JSON.stringify(out));
      } catch {
        /* gone */
      }
    };

    // --- the surface's ops, by topic (daemon/surfaceOps.ts, daemon/surfaceOps/)
    // `handleClientOp` and the topic maps it dispatches to. Built where its
    // code ran, after the picker: every need is built before it, so none is
    // an arrow but `resolveDone`; building it makes no call and arms no timer.
    const surfaceOps = createSurfaceOps({
      core,
      session,
      opts,
      app,
      sessionId,
      ctx,
      engine,
      history,
      verbs,
      announce,
      revealPath,
      docName,
      refuseMissingDir,
      replyRaw,
      resolveDone: (v) => resolveDone(v),
      messages,
      presence,
      prefs,
      watching,
      trash,
      imagesIn,
      saving,
      structure,
      linkFollow,
      picker,
    });

    // --- agent commands (POST /cmd) (daemon/agentOps.ts) --------------------------
    // An app's verb, `show`, and every kit command. Built where its code ran:
    // building it makes no call and arms no timer.
    const agentOps = createAgentOps({
      core,
      session,
      opts,
      ctx,
      verbs,
      engine,
      history,
      prefsFile,
      line,
      announce,
      revealPath,
      docName,
      resolveDone: (v) => resolveDone(v),
      prefs,
      messages,
      watching,
      imagesIn,
      saving,
      structure,
      linkFollow,
    });

    // --- serve (daemon/http.ts) ----------------------------------------------------
    // The routes and the WebSocket. Built where `Bun.serve` ran: building it
    // binds the port, as that line did, and arms no timer.
    const http = createHttp({
      core,
      session,
      opts,
      app,
      mode,
      devIndex,
      routes,
      ctx,
      verbs,
      activeOf,
      refuseMissingDir,
      replyRaw,
      viewState,
      sendState,
      presence,
      imagesIn,
      saving,
      callVerb: agentOps.callVerb,
      handleAgentCmd: agentOps.handleAgentCmd,
      handleClientOp: surfaceOps.handleClientOp,
    });
    const { server } = http;

    const boundPort = server.port as number;
    unwindBoot = () => {
      watching.closeWatchers();
      try {
        removePointer(app.name, sessionId, { tmp: opts.tmp });
      } catch {
        /* gone, fine */
      }
      server.stop(true);
    };
    // --- discovery -------------------------------------------------------------------
    const publishOwnPointer = (latest: boolean) => {
      try {
        publishPointer(
          app.name,
          {
            url: `http://127.0.0.1:${boundPort}`,
            port: boundPort,
            session_id: sessionId,
            dir: session.dir,
            pid: process.pid,
          },
          { tmp: opts.tmp },
          { latest },
        );
      } catch {
        /* discovery is best-effort */
      }
    };
    publishOwnPointer(true);
    /**
     * The pointer put back when it is gone while the daemon runs (the OS
     * cleaning the temp folder under a long session, or a hand): without it a
     * live daemon is unreachable, and the session's lock refuses every restore
     * that would replace it. Checked on the attention clock below. Only its own
     * pointer: `latest` may name a newer session by now.
     */
    const ownPointer = pointerPath(app.name, sessionId, { tmp: opts.tmp });
    const keepPointer = () => {
      if (!existsSync(ownPointer)) publishOwnPointer(false);
    };
    // The newest session, for every CLI verb with no --session: this one,
    // started new or restored. It outlives this daemon, unlike the pointer.
    try {
      recordLastOpened(dirname(opts.sessionsRoot), sessionId);
    } catch {
      /* best-effort: the CLI then says the newest session is unknown */
    }

    syncWatchers();
    // The session says what its own timeout is. `--timeout 0` has always meant
    // "stand until closed" and there was no way to confirm from outside that a
    // daemon had taken it.
    emit("ready", {
      app: app.name,
      mode,
      session_id: sessionId,
      restored: !!opts.restore,
      idle_timeout_s: timeoutS,
    });

    // What changed on disk while no daemon was watching, and what a restore had
    // to settle.
    const report = session.restoreReport;
    // Said first: everything below is about the session as converted.
    if (report.manifestMigrated)
      announce(
        `${report.manifestMigrated.note ?? `This session was converted for ${app.name}.`} The manifest it had is kept at ${report.manifestMigrated.kept}.`,
        { fact: "manifest.migrated", kept: report.manifestMigrated.kept },
      );
    for (const f of report.outside)
      announce(
        f.missing
          ? `${f.original} is gone from disk since this session was last open. The text and its versions are still here: Save recreates the file only when asked; Revert cannot run.`
          : `${f.original} changed on disk while this session was closed. Save overwrites it with the active version; Revert takes the file's version.`,
        { fact: "original.conflict", doc: f.doc, whileClosed: true },
      );
    for (const t of report.tasks) {
      emit(t.now === "failed" ? "task.failed" : "task.cancelled", {
        task: t.id,
        title: t.title,
        by: "daemon",
        was: t.was,
        restored: true,
        ...(t.now === "failed" ? { message: session.taskList.task(t.id).detail } : {}),
      });
      line(
        t.now === "failed"
          ? `${t.title} was running when the daemon stopped, so it is marked failed.`
          : `${t.title} had not started when the daemon stopped, so it is cancelled.`,
      );
    }
    if (report.workspaceDefaulted !== undefined)
      announce(
        `This session was saved before it had a workspace folder, so ${report.workspaceDefaulted} is the workspace now. Change it with the pencil in the sidebar or \`workspace <dir>\`.`,
        { fact: "workspace.defaulted", path: report.workspaceDefaulted },
      );
    if (report.workspaceAdded !== undefined)
      announce(
        `This session was saved with ${report.workspaceAdded} as its workspace folder. ${app.name} has no default folder now, so it is a set in the sidebar: its files are still here, and a new file goes where you point.`,
        { fact: "workspace.added", path: report.workspaceAdded },
      );
    for (const o of report.ownPlaceSets ?? [])
      announce(
        o.outcome === "dropped"
          ? `${o.label} is no longer in the context: ${o.why}, which no set shows. Its files stay where they are.`
          : `${o.label} stays a set, but ${app.name}'s own folder inside it (${o.why}), where its sessions live, is left out of its tree, search and links.`,
        { fact: `set.${o.outcome}`, path: o.root },
      );
    // A session from before the overlap block still opens, and says what to
    // change: once, not at every restore (`doctor` keeps listing it).
    {
      const overlap = session.workspacePart.overlapToSay();
      const raw = session.workspacePart.workspaceOverlap();
      if (overlap && raw)
        announce(overlapMessage(overlap), {
          fact: "workspace.overlap",
          path: session.workspace,
          set: raw.root,
        });
    }
    if (report.slotMigratedFrom !== undefined)
      announce(
        `This session's ${app.name} data was brought forward from version ${report.slotMigratedFrom}.`,
        {
          fact: "slot.migrated",
          from: report.slotMigratedFrom,
        },
      );

    // One line when the session has something worth looking at, and silence when
    // it does not. A summary, not a repeat: the per-document conflicts above say
    // their own piece with the Save/Revert nuance; this counts what is there,
    // including the things those lines never covered (a context entry pointing at
    // nothing), and points at the verb.
    {
      const list = session.views.checkup();
      const text = summary(list);
      // The chat line leaves the link check's findings to the status bar mark.
      if (text) announce(text, { fact: "doctor", findings: list.length });
      // The agent gets the whole report on its tail, link findings included, so
      // an agent that arrives later does not have to ask or parse the sentence.
      if (list.length > 0) emit("doctor", { count: list.length, findings: list });
    }

    /**
     * The attention tick. Separate from housekeeping because it is about the
     * human's patience rather than the daemon's lifetime, and because it runs on
     * a slower clock: a 250 ms sweep re-broadcasting state would be churn for a
     * value that changes twice in a wait.
     */
    let lastWaiting: string | null = null;
    const attentionTimer = setInterval(() => {
      keepPointer();
      const now = Date.now();
      const w = waitingOn(session.chats.messages(), now, {
        acknowledgedUntil: messages.acknowledgedUntil(),
        stallMs: opts.stallMs,
      });
      // A note flipping to "may be stuck" is a change the surface must see too.
      // Not a nudge: the mark is the human's, and the event that delivered the
      // note already carried it to the agent.
      const notes = notesWaiting(session.notes.noteFacts(), session.chats.messages(), now, {
        acknowledgedUntil: messages.acknowledgedUntil(),
        stallMs: opts.stallMs,
      });
      const key = attentionKey(w, notes);
      if (key === lastWaiting) return;
      lastWaiting = key;
      // The badge changed, so the surface needs the new snapshot.
      broadcastState();
      if (!w) return;
      if (w.badge !== "stalled" || messages.nudged(w.messageId)) return;
      messages.nudge(w.messageId);
      // The nudge goes to the agent's tail and nowhere else. The human already
      // sees the badge; putting this in the chat as well would be telling them
      // what they are looking at. It carries the message text because an agent
      // that has been away needs to know what is pending, not just that
      // something is, and it names the two ways out.
      const pendingMsg = session.chats.messages().find((m) => m.id === w.messageId);
      emit("waiting", {
        message_id: w.messageId,
        seconds: Math.round((Date.now() - Date.parse(w.since)) / 1000),
        ...(pendingMsg ? { text: pendingMsg.text } : {}),
        hint: waitingHint(sessionId),
      });
    }, opts.attentionMs ?? 1000);

    const stopHousekeeping = startHousekeeping({
      subscriberCount: () => core.sockets().size + sseClients.size,
      idleMs: () => performance.now() - core.lastActivity(),
      touch,
      timeoutMs: timeoutS * 1000,
      onIdleClose: () => resolveDone({ code: 124, reason: "timeout", by: "timeout" }),
    });

    const close = async (by: ClosedBy, announce: boolean) => {
      if (core.closed()) return;
      // What an app still holds in memory is written while the session can take it.
      try {
        opts.hooks?.beforeClose?.(ctx);
      } catch (e) {
        process.stderr.write(`${app.name}: beforeClose failed: ${messageOf(e)}\n`);
      }
      core.markClosed();
      stopHousekeeping();
      clearInterval(attentionTimer);
      core.stop();
      presence.stop();
      imagesIn.stop();
      watching.stop();
      pruneImageThumbs();
      // A running job must not outlive the session that owns it.
      try {
        await engine.abortAll();
      } catch {
        /* best-effort */
      }
      try {
        // Who ended it outlives the daemon, for a tail re-armed after the end.
        // A programmatic `stop()` (a restart, a test) is not an end.
        if (announce) session.markEnded(by);
        session.persist();
      } catch {
        /* best-effort */
      }
      try {
        removePointer(app.name, sessionId, { tmp: opts.tmp });
      } catch {
        /* gone, fine */
      }
      log.emit({ type: "closed", by });
      // The surface hears it too, so it can say "Session ended" and stop retrying.
      // A programmatic `stop()` (a restart, a test) is not an end: the page keeps
      // retrying and finds the daemon when it is back.
      if (announce) send({ op: "closed", by });
      await drainAndStop({
        server,
        clients: sseClients,
        sockets: core.sockets(),
        ...(opts.drainGraceMs !== undefined ? { graceMs: opts.drainGraceMs } : {}),
      });
      // Last: nothing of this daemon writes the session after the drain.
      unlock();
      resolveShutdown();
    };
    void done.then((v) => close(v.by, v.reason !== "stop"));

    return { port: boundPort, session, ctx };
  }
}

/** The daemon's private argv: the CLI spawns it with exactly these. */
const DAEMON_OPTIONS = {
  log: { type: "string" },
  port: { type: "string" },
  restore: { type: "string" },
  timeout: { type: "string" },
  workspace: { type: "string" },
} as const;

/**
 * A daemon process's entry: parse its argv, boot, print the handshake line the
 * CLI waits for, wait for the end. Returns the exit code (0 closed, 124 idle,
 * and the `not_found`/`conflict` codes for a restore that was refused).
 *
 * `build` makes the daemon from what the command line said; everything else the
 * app decided is already in it.
 */
export async function runWorkspaceDaemon(
  argv: string[],
  build: (flags: {
    port: number;
    restore?: string;
    timeoutS?: number;
    workspace?: string;
  }) => WorkspaceDaemon,
  name = "workspace",
): Promise<number> {
  let flags: Record<string, string | undefined>;
  try {
    flags = nodeParseArgs({ args: argv, options: DAEMON_OPTIONS, strict: true }).values as Record<
      string,
      string | undefined
    >;
  } catch (e) {
    process.stderr.write(
      `${name}: ${messageOf(e)}\n  recognized flags: ${Object.keys(DAEMON_OPTIONS)
        .map((k) => `--${k}`)
        .join(" ")}\n`,
    );
    return 2;
  }
  // Not a number is refused, never handed on as NaN (which never idle-closes):
  // the CLI refuses it first, and a daemon started directly refuses it here.
  let timeoutS: number | undefined;
  if (flags.timeout !== undefined) {
    const r = readSeconds(flags.timeout);
    if (!r.ok) {
      process.stderr.write(`${name}: --timeout: ${r.message}; 0 stands until closed\n`);
      return 2;
    }
    timeoutS = r.seconds;
  }
  let d: WorkspaceDaemon;
  try {
    d = build({
      port: flags.port ? Number(flags.port) : 0,
      ...(flags.restore ? { restore: flags.restore } : {}),
      ...(timeoutS !== undefined ? { timeoutS } : {}),
      ...(flags.workspace ? { workspace: flags.workspace } : {}),
    });
    await d.start();
  } catch (e) {
    // The handshake line is JSON either way, so the CLI reads one shape.
    const status = e instanceof SessionError ? e.status : 500;
    // The refusal's hint rides along: `open` forwards it to the envelope.
    const hint = e instanceof SessionError && e.hint ? { hint: e.hint } : {};
    // Who holds the session, for `open` to wait on and name.
    const lockedBy = e instanceof SessionLockedError ? { locked_by: e.pid } : {};
    process.stdout.write(
      `${JSON.stringify({ ok: false, status, error: messageOf(e), ...hint, ...lockedBy })}\n`,
    );
    return status === 404 ? 5 : status === 409 ? 6 : 1;
  }
  process.stdout.write(
    // `workspace` rides the handshake so `open` can name it, restored or new;
    // left out (undefined) for an app with no home workspace.
    `${JSON.stringify({ url: d.url, port: d.port, session_id: d.sessionId, mode: d.mode, dir: d.dir, workspace: d.session.hasHome ? d.session.workspace : undefined })}\n`,
  );
  const res = await d.done;
  await d.shutdown;
  // A clean close leaves no empty log behind.
  if (res.code === 0 && flags.log) {
    try {
      if (statSync(flags.log).size === 0) unlinkSync(flags.log);
    } catch {
      /* already gone */
    }
  }
  return res.code;
}
