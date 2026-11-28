/**
 * THE DAEMON'S PRESENCE: the human's held selection and the agent's presence
 * (its open tails, and the grace that holds it after the last lets go, or
 * after its last call: `holdAgent`). `boot()` (`../server.ts`) builds it
 * after the kernel, which reads `agentListening` through an arrow. Tier 2 of
 * the daemon parts (docs/architecture/workspace-session.md): it takes the
 * kernel, one way. Its state is its own, and its grace timer is cleared by
 * `stop()`, where `close` cleared it.
 */

import type { Selection } from "../protocol";
import { type Screen, selectionOnScreen } from "../selection";
import type { WorkspaceSession } from "../session";
import type { DaemonCore } from "./core.ts";
import { AGENT_GRACE_MS, AGENT_ONCE_GRACE_MS } from "./rules.ts";
import type { WorkspaceDaemonOptions } from "./types.ts";

/** What presence is handed: the kernel and `boot()`'s values. */
export type PresenceNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "agentGraceMs" | "agentOnceGraceMs">;
};

/** The presence `boot()` builds. */
export type DaemonPresence = ReturnType<typeof createPresence>;

export function createPresence(n: PresenceNeeds) {
  const { core, session, opts } = n;

  let selection: Selection | null = null;
  /** The document text on screen: the open document at its active version. */
  const screen = (): Screen | null => {
    const d = session.openDocSlug ? session.documents.findDoc(session.openDocSlug) : undefined;
    return d ? { doc: d.slug, version: d.active } : null;
  };
  /**
   * The held selection, once the text it was made in is still the text on
   * screen. Read through this, never `selection` directly: the open document
   * moves under it from many places (the surface's `open` and `open.doc`, the
   * agent, a version activated, an entry removed), and a check at each of them
   * is a check some future path forgets. Dropping it here, on the next read, is
   * why going back to the first document does not revive it.
   */
  const heldSelection = (): Selection | null => {
    selection = selectionOnScreen(selection, screen());
    return selection;
  };
  /**
   * Agent presence, derived from what the agent's CLI does and never from a
   * claim the agent makes: how many of its tails are open, and until when the
   * last tail to let go, or its last call, holds it (`AGENT_GRACE_MS`,
   * `AGENT_ONCE_GRACE_MS`). The kernel's `presenceShown` is what the surface
   * was last sent.
   */
  let agentTails = 0;
  let agentHeldUntil = 0;
  let agentGraceTimer: ReturnType<typeof setTimeout> | null = null;
  const agentGraceMs = opts.agentGraceMs ?? AGENT_GRACE_MS;
  const agentOnceGraceMs = opts.agentOnceGraceMs ?? AGENT_ONCE_GRACE_MS;
  const agentListening = (): boolean => agentTails > 0 || performance.now() < agentHeldUntil;
  /** Tell the surface when presence is not what it was last sent. */
  const presenceMaybeChanged = () => {
    if (!core.closed() && agentListening() !== core.presenceShown()) core.broadcastState();
  };
  /** Hold presence for at least `ms` from now, and look again when the hold runs out. */
  const holdAgent = (ms: number) => {
    // A closing daemon drains its tails, and each close lands here: a hold armed
    // then would keep the process alive for its whole length.
    if (core.closed()) return;
    agentHeldUntil = Math.max(agentHeldUntil, performance.now() + ms);
    if (agentGraceTimer) clearTimeout(agentGraceTimer);
    agentGraceTimer = setTimeout(
      () => {
        agentGraceTimer = null;
        presenceMaybeChanged();
      },
      agentHeldUntil - performance.now() + 5,
    );
    // Presence is never a reason for the process to stay up.
    agentGraceTimer.unref?.();
    presenceMaybeChanged();
  };
  /** A tail of the agent's attached: it ends any hold, which its own close renews. */
  const agentTailOpened = () => {
    agentTails++;
    agentHeldUntil = 0;
    if (agentGraceTimer) clearTimeout(agentGraceTimer);
    agentGraceTimer = null;
    presenceMaybeChanged();
  };
  /** The last tail let go: a woken `--once` holds longer than a watch's re-arm. */
  const agentTailClosed = (woken: boolean) => {
    agentTails = Math.max(0, agentTails - 1);
    if (agentTails > 0) return;
    holdAgent(woken ? agentOnceGraceMs : agentGraceMs);
  };

  return {
    heldSelection,
    /** The page's selection, held when it was made in the text on screen. */
    select: (sel: Selection | null): void => {
      selection = selectionOnScreen(sel, screen());
    },
    agentListening,
    /** How long the agent's last call holds its presence (`AGENT_GRACE_MS`). */
    agentGraceMs: () => agentGraceMs,
    holdAgent,
    agentTailOpened,
    agentTailClosed,
    /** What `close` does for presence: the agent's grace timer, cleared. */
    stop(): void {
      if (agentGraceTimer) clearTimeout(agentGraceTimer);
    },
  };
}
