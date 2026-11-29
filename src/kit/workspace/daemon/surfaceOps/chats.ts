/**
 * THE SURFACE'S CHAT OPS: the human's message (`say`), with what the app
 * adds to its `about` (`withAppAbout`), the human's tasks, the ambient
 * selection, a preference set, and the page's close. A function from the
 * parts to a `{ [op]: handler }` map, which `../surfaceOps.ts` merges with
 * the others; it builds the map and calls nothing. Tier 5 of the daemon parts
 * (docs/architecture/workspace-session.md).
 */

import type { ClosedBy } from "../../events";
import { cleanAppAbout, messageVia } from "../../messageParts";
import type { MessageAbout, MessageAboutOnTail, ServerOp } from "../../protocol";
import { type AppDeclaration, SessionError, type WorkspaceSession } from "../../session";
import type { TaskEngine } from "../../tasks";
import { askOutstanding } from "../../waiting";
import type { DaemonCore } from "../core.ts";
import type { DaemonMessages } from "../messages.ts";
import type { DaemonPrefs } from "../prefs.ts";
import type { DaemonPresence } from "../presence.ts";
import { messageOf } from "../rules.ts";
import type {
  PageSocket,
  SurfaceOpMap,
  WorkspaceContext,
  WorkspaceDaemonOptions,
} from "../types.ts";

/** What the chat ops are handed: `boot()`'s values and the parts they call, each built before them. */
export type ChatOpsNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "hooks">;
  app: AppDeclaration;
  sessionId: string;
  ctx: WorkspaceContext;
  engine: TaskEngine;
  replyRaw: (
    ws: PageSocket,
    frame: ServerOp | { op: string },
    requestId: string | number | undefined,
  ) => void;
  /** Ends the daemon (`createWorkspaceDaemon`'s, set once its promise is made). */
  resolveDone: (v: { code: number; reason: string; by: ClosedBy }) => void;
  messages: Pick<DaemonMessages, "viaOf" | "aboutFor" | "pickReplyHint">;
  presence: Pick<DaemonPresence, "select">;
  prefs: Pick<DaemonPrefs, "setPrefs">;
};

export function createChatOps(n: ChatOpsNeeds): SurfaceOpMap {
  const {
    core,
    session,
    opts,
    app,
    sessionId,
    ctx,
    engine,
    replyRaw,
    resolveDone,
    messages,
    presence,
    prefs,
  } = n;
  const { emit, broadcastState, surfaceId } = core;
  const { aboutFor, viaOf, pickReplyHint } = messages;
  const { setPrefs } = prefs;

  /**
   * The `about` a human message is stored with and the agent's tail gets: the
   * kit's, plus what the app adds from what the sending page shows
   * (`hooks.messageAbout`). A part may not take a kit key or a reserved name,
   * and an app hook that throws costs its parts, never the message. A part
   * JSON cannot carry, or over the size caps, costs only itself, and the
   * `advice` says so (`cleanAppAbout`).
   */
  const withAppAbout = (
    about: MessageAbout | undefined,
    surface: string,
  ): { about: MessageAboutOnTail | undefined; advice: string[] } => {
    const hook = opts.hooks?.messageAbout;
    if (!hook) return { about, advice: [] };
    let given: unknown;
    try {
      given = hook(surface, ctx);
    } catch (e) {
      process.stderr.write(`${app.name}: messageAbout failed: ${messageOf(e)}\n`);
    }
    const { parts, advice } = cleanAppAbout(given);
    if (parts.length === 0) return { about, advice };
    return { about: { ...(about ?? {}), ...Object.fromEntries(parts) }, advice };
  };

  return {
    select: (msg) => {
      // Ambient state: stored and shown, never pushed onto the agent's tail.
      // One naming a document that is not on screen is a stale echo from
      // before a switch, and is not held.
      presence.select(msg.selection);
      return;
    },
    say: (msg, ws, _reply, rid) => {
      const text = msg.text.trim();
      if (!text) return;
      // The gesture, stored as sent (cut to its length); one outside the
      // app's list is answered on the tail's message, never refused.
      const { via, advice: viaAdvice } = viaOf(msg.via);
      // One ask at a time: `via: "ask"` naming a note whose last ask is
      // still owed an answer is a double-click, so it is not sent, and only
      // the sender is told. Any other `via` naming a note is a typed
      // follow-up, and always goes.
      const asking =
        via === "ask" && typeof msg.about?.noteId === "string" && msg.about.noteId
          ? msg.about.noteId
          : undefined;
      if (asking) {
        const n = session.notes
          .noteFacts()
          .flatMap((d) => d.notes)
          .find((x) => x.id === asking);
        if (n && askOutstanding(n, session.chats.messages())) {
          replyRaw(
            ws,
            {
              op: "error",
              message: `note ${asking} is already with the agent, and the agent has not answered yet: the ask was not sent again`,
            },
            rid,
          );
          return;
        }
      }
      const { about: kitAbout, advice: aboutAdvice } = aboutFor(msg.withSelection, msg.about);
      // What the app adds to `about` from what this page shows (Atlas: its
      // map). Stored with the message as the tail carries it: the record
      // shows what was sent, and the chip names the app's parts in the
      // app's words (`ChatSidebar`'s `aboutPart`).
      const { about, advice: appAdvice } = withAppAbout(kitAbout, surfaceId(ws));
      const advice = [...viaAdvice, ...aboutAdvice, ...appAdvice];
      const m = session.chats.addMessage({
        from: "human",
        type: "message",
        text,
        ...(about ? { about } : {}),
        ...(via ? { via } : {}),
      });
      // Every human message names the three honest answers: the one that
      // goes wrong is work done with no task, which the human cannot see.
      const reply = pickReplyHint({
        session: sessionId,
        messageId: m.id,
        text,
        ...(about ? { about } : {}),
      });
      // The note's own document, which need not be the one open now.
      const noteSlug = about?.noteId ? session.notes.noteDoc(about.noteId) : undefined;
      const noteDoc = noteSlug ? ` --doc ${noteSlug}` : "";
      emit("message", {
        message_id: m.id,
        text,
        // Always said, so the agent can tell a typed question from a pressed button.
        via: messageVia(m),
        ...(about ? { about } : {}),
        // What the page sent that was not taken as sent: said to the agent,
        // who can act on it, rather than to a log nobody reads.
        ...(advice.length > 0 ? { warning: advice.join(" ") } : {}),
        ts: m.ts,
        hint: about?.noteId
          ? `about note ${about.noteId}: \`notes --session ${sessionId}${noteDoc}\` has it whole, \`note-reply ${about.noteId} --session ${sessionId}${noteDoc} "<answer>"\` answers it beside the note (its words stay the human's), and \`note-resolve ${about.noteId} --session ${sessionId}${noteDoc}\` when it is dealt with. ${reply}`
          : reply,
      });
      broadcastState();
      return;
    },
    "task.create": (msg) => {
      // A human task is a request for the agent, not a chat message: it is
      // how the human hands work over without one. One made from a chat
      // message keeps that message's id.
      if (msg.messageId && !session.chats.messages().some((m) => m.id === msg.messageId))
        throw new SessionError(`no message ${msg.messageId} in this session`, 404);
      engine.create({
        title: msg.title,
        by: "human",
        ...(msg.detail ? { detail: msg.detail } : {}),
        ...(msg.parent ? { parent: msg.parent } : {}),
        ...(msg.messageId ? { messageId: msg.messageId } : {}),
      });
      return;
    },
    "task.cancel": (msg) => {
      engine.cancel(msg.id, "human");
      return;
    },
    "task.remove": (msg) => {
      session.taskList.removeTask(msg.id);
      broadcastState();
      return;
    },
    "tasks.clear": () => {
      session.taskList.clearFinishedTasks();
      broadcastState();
      return;
    },
    "prefs.set": (msg) => {
      // The image import settings are among them, checked here; the agent
      // reads them with `image-settings` when it needs them.
      setPrefs({ [msg.key]: msg.value });
      return;
    },
    close: () => {
      // The page already asked the human to confirm. Same teardown as the
      // CLI's close, and the agent's tail hears `closed` with `by: "human"`.
      resolveDone({ code: 0, reason: "close", by: "human" });
      return;
    },
  };
}
