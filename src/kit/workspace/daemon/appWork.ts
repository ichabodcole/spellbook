/**
 * THE DAEMON'S APP WORK: an app's act onto the context's undo history
 * (`pushAppAct`, which `ctx.history.push` calls), what it made hashed as it
 * was made so its undo can tell it untouched. `boot()` (`../server.ts`)
 * builds it where its code ran, before `ctx`; it has no timers. Tier 4 of the
 * daemon parts (docs/architecture/workspace-session.md): it takes the kernel's
 * `broadcastState`, one way.
 */

import { readFileSync } from "node:fs";
import type { AppAct, Created, History } from "../history";
import { contentHash, SessionError, treeHash, type WorkspaceSession } from "../session";
import type { DaemonCore } from "./core.ts";

/** What the app work is handed: the kernel and `boot()`'s values. */
export type AppWorkNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  /** The context's undo history (`boot()`'s): handed in, since in a module `history` is the DOM's. */
  history: History;
};

/** The app work part `boot()` builds. */
export type DaemonAppWork = ReturnType<typeof createAppWork>;

export function createAppWork(n: AppWorkNeeds) {
  const { core, session, history } = n;
  const { broadcastState } = core;

  /**
   * An app's act onto the context's history (`ctx.history.push`). What it
   * made is hashed now, as it was made, so its undo can tell it untouched.
   */
  const pushAppAct = (act: AppAct): void => {
    const label = typeof act.label === "string" ? act.label.trim() : "";
    if (!label) throw new SessionError("history.push: an act needs a label", 400);
    if (typeof act.undo !== "function")
      throw new SessionError("history.push: an act needs an undo", 400);
    const creates: Created[] = (act.creates ?? []).map((c) => {
      try {
        return {
          path: c.path,
          dir: c.dir,
          unchanged: c.dir ? treeHash(c.path) : contentHash(readFileSync(c.path, "utf8")),
        };
      } catch {
        throw new SessionError(`history.push: ${session.places.display(c.path)} is not there`, 400);
      }
    });
    history.did({
      label,
      inverse: {
        kind: "app",
        label,
        undo: act.undo,
        ...(act.redo && creates.length === 0 ? { redo: act.redo } : {}),
        ...(creates.length > 0 ? { creates } : {}),
      },
    });
    broadcastState();
  };

  return { pushAppAct };
}
