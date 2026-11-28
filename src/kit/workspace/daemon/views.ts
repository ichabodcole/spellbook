/**
 * THE DAEMON'S VIEWS AND LINES: the snapshot (`viewState`), one state frame
 * to one connection (`sendState`, with the app's view as each connection was
 * last sent it), the app's view asked for again (`refreshAppView`), the
 * chat's system lines (`line`, `announce`) and showing a path in the file
 * manager (`revealPath`). `boot()` (`../server.ts`) builds it after the
 * kernel, handing it the kernel and the reads the snapshot is made of. Tier 1
 * of the daemon parts (docs/architecture/workspace-session.md).
 */

import type { History } from "../history";
import type {
  Message,
  MessageAbout,
  PublicState,
  RelinkOffer,
  Selection,
  ServerOp,
  StateFrame,
} from "../protocol";
import { revealCommand } from "../reveal";
import type { AppDeclaration, WorkspaceSession } from "../session";
import { SessionError } from "../session/errors.ts";
import type { TaskEngine } from "../tasks";
import { notesWaiting, waitingOn } from "../waiting";
import type { DaemonCore } from "./core.ts";
import type { WorkspaceContext, WorkspaceDaemonOptions } from "./types.ts";

/** What the views are handed: the kernel, and the reads the snapshot is made of. */
export type ViewsNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "appState" | "stallMs" | "reveal">;
  app: AppDeclaration;
  sessionId: string;
  mode: PublicState["mode"];
  platform: string;
  agentListening: () => boolean;
  heldSelection: () => Selection | null;
  engine: TaskEngine;
  /** Until when the agent snoozed the waits: a getter, since it changes. */
  acknowledgedUntil: () => number | undefined;
  history: History;
  relinkView: () => RelinkOffer | null;
  readPrefs: () => Record<string, string>;
  userHome: string;
  hasPicker: boolean;
  appCtx: () => WorkspaceContext;
};

/** The views `boot()` builds. */
export type DaemonViews = ReturnType<typeof createViews>;

export function createViews(n: ViewsNeeds) {
  const {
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
    acknowledgedUntil,
    history,
    relinkView,
    readPrefs,
    userHome,
    hasPicker,
    appCtx,
  } = n;

  /** The snapshot; `pre` is the app's view when the caller already asked for it. */
  const viewState = (pre?: { appState: unknown }): PublicState => {
    const base = session.views.view();
    return {
      app: app.name,
      ...(app.title ? { appTitle: app.title } : {}),
      sessionId,
      dir: session.dir,
      ...(session.hasHome ? { workspace: session.workspace } : {}),
      mode,
      agentListening: agentListening(),
      context: base.context,
      docs: base.docs,
      openDoc: base.openDoc,
      openImage: base.openImage,
      selection: heldSelection(),
      chat: base.chat,
      tasks: engine.view(),
      waiting: waitingOn(base.chat, Date.now(), {
        acknowledgedUntil: acknowledgedUntil(),
        stallMs: opts.stallMs,
      }),
      // The same rule for notes, over the whole conversation: a reply that
      // answers a note may be older than the chat a snapshot carries.
      notesWaiting: notesWaiting(session.notes.noteFacts(), session.chats.messages(), Date.now(), {
        acknowledgedUntil: acknowledgedUntil(),
        stallMs: opts.stallMs,
      }),
      history: history.view(),
      ...((offer) => (offer ? { relink: offer } : {}))(relinkView()),
      prefs: readPrefs(),
      userHome,
      picker: hasPicker,
      ...(app.launcher ? { launcher: app.launcher } : {}),
      appState: pre ? pre.appState : (opts.appState?.(appCtx()) ?? null),
    };
  };
  /**
   * The app's view as each connection was last sent it, serialized. A state
   * frame carries the view only to a connection whose copy differs, and marks
   * it unchanged (`appStateUnchanged`, see `StateFrame`) to the rest. Every
   * connection gets every broadcast, but this is kept per connection anyway:
   * a frame Bun drops (`send` answers 0) leaves that one connection behind,
   * and its next frame must carry the view whole. An app without the hook
   * sends `appState: null` on every frame, as before.
   */
  const viewSent = new WeakMap<import("bun").ServerWebSocket<unknown>, string>();
  /** One state frame to one connection, the app's view whole or marked unchanged. */
  const sendState = (
    ws: import("bun").ServerWebSocket<unknown>,
    state: PublicState,
    view: string | null,
    frames: { full?: string; same?: string },
  ) => {
    const same = view !== null && viewSent.get(ws) === view;
    let text: string;
    if (same) {
      if (frames.same === undefined) {
        const { appState: _, ...rest } = state;
        const marked: StateFrame = { ...rest, appStateUnchanged: true };
        frames.same = JSON.stringify({ op: "state", state: marked } satisfies ServerOp);
      }
      text = frames.same;
    } else {
      const whole: StateFrame = state;
      frames.full ??= JSON.stringify({ op: "state", state: whole } satisfies ServerOp);
      text = frames.full;
    }
    try {
      const n = ws.send(text);
      if (view === null || n === 0) viewSent.delete(ws);
      else viewSent.set(ws, view);
    } catch {
      viewSent.delete(ws); /* socket closed */
    }
  };
  /**
   * The app's view asked for again, and broadcast only if some connection
   * holds a different copy. An app's view can read files the session does not
   * hold (an unopened document's frontmatter), and a change to one on disk
   * sends no other state frame. Called once a burst of watcher events settles,
   * so a `git checkout` of hundreds of files is one evaluation and at most one
   * frame, and a view that did not change sends nothing.
   */
  const refreshAppView = () => {
    const sockets = core.sockets();
    if (!opts.appState || sockets.size === 0) return;
    let appState: unknown;
    try {
      appState = opts.appState(appCtx()) ?? null;
    } catch (e) {
      process.stderr.write(`${app.name}: appState: ${e}\n`);
      return;
    }
    const view = JSON.stringify(appState);
    let stale = false;
    for (const ws of sockets) if (viewSent.get(ws) !== view) stale = true;
    if (!stale) return;
    core.markPresenceShown();
    const state = viewState({ appState });
    const frames = {};
    for (const ws of sockets) sendState(ws, state, view, frames);
  };

  /** A line in the chat. */
  const line = (text: string, about?: MessageAbout): Message => {
    const m = session.chats.addMessage({
      from: "system",
      type: "info",
      text,
      ...(about ? { about } : {}),
    });
    core.broadcastState();
    return m;
  };

  /**
   * A system line in the chat and, because the agent must know it too, on the
   * log. `agentText`, when given, is the event's sentence, where the chat
   * line's names a document as the human sees it (`docName`): the agent's
   * sentence keeps the absolute path or the slug, the names it can pass back
   * to `--doc`.
   */
  const announce = (text: string, fact: Record<string, unknown> = {}, agentText = text) => {
    const m = session.chats.addMessage({ from: "system", type: "info", text });
    core.emit("system", { text: agentText, ts: m.ts, ...fact });
    core.broadcastState();
  };

  const revealPath = (raw: string): string => {
    const target = session.places.revealTarget(raw);
    const argv = revealCommand(platform, target);
    if (!argv)
      throw new SessionError(`no file manager to reveal in on this system (${platform})`, 409);
    if (opts.reveal) opts.reveal(argv);
    else {
      const [cmd, ...args] = argv;
      Bun.spawn([cmd as string, ...args], { stdio: ["ignore", "ignore", "ignore"] }).unref();
    }
    return target;
  };

  return { viewState, sendState, refreshAppView, line, announce, revealPath };
}
