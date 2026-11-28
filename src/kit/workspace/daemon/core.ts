/**
 * THE DAEMON'S KERNEL: the pages' sockets and their ids, the event log and its
 * SSE clients, `touch`, `send` (a frame to every page), `emit` (an event on
 * the log), `broadcastState` and the edit pause that throttles it, and whether
 * the daemon is closed. `boot()` (`../server.ts`) builds it first and every
 * other part calls through it. Tier 1 of the daemon parts
 * (docs/architecture/workspace-session.md): it imports no part, only tier 0.
 * Its `let`s are its own: it hands out functions and reads, never a `let` to
 * change. The event log and the SSE clients' set are handed out as objects,
 * because the SSE response and the drain register and close clients on them.
 */

import { createEventLog } from "../../wire/eventLog.ts";
import type { SseClients } from "../../wire/sse.ts";
import type { TailRule } from "../events";
import type { PublicState } from "../protocol";
import type { AppDeclaration } from "../session";
import { QUIET } from "./rules.ts";
import type { EmitOptions, LogEvent, WorkspaceDaemonOptions } from "./types.ts";

/** One state frame to one connection (the views' `sendState`). */
type SendState = (
  ws: import("bun").ServerWebSocket<unknown>,
  state: PublicState,
  view: string | null,
  frames: { full?: string; same?: string },
) => void;

/**
 * What the kernel is handed: `boot()`'s values, and the views' snapshot and
 * sender as arrows (the views are built after the kernel, and nothing
 * broadcasts before they are).
 */
export type CoreNeeds = {
  app: AppDeclaration;
  /** The app's own events, for the refusal of an unknown one. */
  appEvents: ReadonlyMap<string, unknown>;
  tailRules: ReadonlyMap<string, TailRule>;
  opts: Pick<WorkspaceDaemonOptions, "appState">;
  agentListening: () => boolean;
  viewState: () => PublicState;
  sendState: SendState;
};

/** The kernel `boot()` builds and its parts call through. */
export type DaemonCore = ReturnType<typeof createCore>;

export function createCore(n: CoreNeeds) {
  const { app, appEvents, tailRules, opts, agentListening, viewState, sendState } = n;

  const sockets = new Set<import("bun").ServerWebSocket<unknown>>();
  /** An id per connected page, for an app that keeps something per page (`VerbCall.surface`). */
  const surfaceIds = new WeakMap<import("bun").ServerWebSocket<unknown>, string>();
  let surfaceSeq = 0;
  const surfaceId = (ws: import("bun").ServerWebSocket<unknown>): string => {
    let id = surfaceIds.get(ws);
    if (!id) {
      id = `s${++surfaceSeq}`;
      surfaceIds.set(ws, id);
    }
    return id;
  };
  const log = createEventLog<LogEvent>({ epoch: crypto.randomUUID() });
  const sseClients: SseClients = new Set();
  /** Whether the agent was shown listening in the last state broadcast: presence compares it. */
  let presenceShown = false;
  let lastActivity = performance.now();
  const touch = () => {
    lastActivity = performance.now();
  };

  const send = (frame: { op: string; [key: string]: unknown }) => {
    const s = JSON.stringify(frame);
    for (const ws of sockets) {
      try {
        ws.send(s);
      } catch {
        /* socket closed */
      }
    }
  };

  const emit = (type: string, fields: Record<string, unknown> = {}, o: EmitOptions = {}) => {
    const rule = tailRules.get(type);
    if (rule === undefined)
      throw new Error(
        `unknown event "${type}": kit events are fixed, and ${app.name} declares ${
          appEvents.size === 0 ? "none" : [...appEvents.keys()].join(", ")
        }`,
      );
    // Marked before the log fans it out: a live tail's filter runs inside `emit`.
    const quiet = !(o.wake ?? rule === "wake");
    log.emit({ ...fields, type, ...(quiet ? { [QUIET]: true } : {}) });
  };

  let closed = false;
  // An app's own view can depend on the text (an app that hashes the active
  // version), and the kit only broadcasts an edit when the dirty flag flips, so a
  // daemon with an `appState` hook also broadcasts after a pause in typing.
  // The frame carries the documents' hashes as well; an unchanged view rides
  // it marked, not whole (`sendState`).
  let editTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleEditBroadcast = () => {
    if (editTimer) return;
    editTimer = setTimeout(() => {
      editTimer = null;
      if (!closed) broadcastState();
    }, 250);
  };
  const broadcastState = () => {
    presenceShown = agentListening();
    const state = viewState();
    const view = opts.appState ? JSON.stringify(state.appState) : null;
    const frames = {};
    for (const ws of sockets) sendState(ws, state, view, frames);
  };

  return {
    log,
    sseClients,
    send,
    emit,
    broadcastState,
    scheduleEditBroadcast,
    touch,
    surfaceId,
    /** A page's id if it was given one (`surfaceId` gives one). */
    surfaceIdOf: (ws: import("bun").ServerWebSocket<unknown>): string | undefined =>
      surfaceIds.get(ws),
    /** A page connected. */
    addSocket: (ws: import("bun").ServerWebSocket<unknown>): void => {
      sockets.add(ws);
    },
    /** A page went away. */
    dropSocket: (ws: import("bun").ServerWebSocket<unknown>): void => {
      sockets.delete(ws);
    },
    /** The connected pages, to count, to send to and, at the end, to drain: read-only. */
    sockets: (): ReadonlySet<import("bun").ServerWebSocket<unknown>> => sockets,
    lastActivity: () => lastActivity,
    presenceShown: () => presenceShown,
    /** A frame that carries presence went out other than by `broadcastState` (`refreshAppView`). */
    markPresenceShown: (): void => {
      presenceShown = agentListening();
    },
    closed: () => closed,
    /** The daemon has stopped taking work (`closed`). */
    markClosed: (): void => {
      closed = true;
    },
    /** What `close` does for the kernel: the edit pause, cleared. */
    stop(): void {
      if (editTimer) clearTimeout(editTimer);
    },
  };
}
