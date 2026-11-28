/**
 * THE DAEMON'S TRASH: the human's delete from the tree (`trashForHuman`, an
 * image's description going with it), something an act made, to the Trash
 * for an undo (`trashMade`), and the one-at-a-time rule every move to the
 * Trash keeps, the images' replacing among them (`trashing()`,
 * `markTrashing()`, `markTrashDone()`). `boot()` (`../server.ts`) builds it
 * after the app's context, where the Trash function was chosen; it has no
 * timers. Tier 3 of the daemon parts (docs/architecture/workspace-session.md):
 * it takes the views' `announce` and watching's `syncWatchers`, one way.
 */

import { underTest } from "../../lib/home.ts";
import { SessionError, type WorkspaceSession } from "../session";
import { systemTrash, type TrashFn } from "../trash";
import { surfacePath } from "./landings.ts";
import { messageOf } from "./rules.ts";
import type { WorkspaceDaemonOptions } from "./types.ts";
import type { DaemonViews } from "./views.ts";
import type { DaemonWatching } from "./watching.ts";

/** What the Trash is handed: `boot()`'s values, the views' `announce`, watching's `syncWatchers`, and an arrow to what is built later. */
export type TrashNeeds = {
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "trash">;
  /** The platform the system Trash is for. */
  platform: string;
  announce: DaemonViews["announce"];
  syncWatchers: DaemonWatching["syncWatchers"];
  /** Where an item is, as a chat line says it. */
  placeOf: (p: string, word?: string) => string;
};

/** The Trash part `boot()` builds. */
export type DaemonTrash = ReturnType<typeof createTrash>;

export function createTrash(n: TrashNeeds) {
  const { session, opts, platform, announce, syncWatchers, placeOf } = n;

  // --- the Trash: the human's delete, never the agent's ---------------------
  const trashFn: TrashFn =
    opts.trash ??
    // `underTest()`, not `process.env.NODE_ENV`: a build that defines the
    // latter would compile this refusal out (see `../lib/home.ts`).
    (underTest()
      ? async () => {
          throw new SessionError(
            "the real Trash is not used under test: pass a trash function",
            409,
          );
        }
      : systemTrash(platform));
  let trashing = false;
  /** Move one path to the Trash for the human, and say so in the chat and on the log. */
  const trashForHuman = async (raw: string): Promise<string> => {
    const pre = session.trash.trashPreview(surfacePath(raw));
    // Named before anything moves: once gone, a loose file's entry is too,
    // and it would be named by its whole path.
    const sidecarShown = pre.sidecar ? session.places.display(pre.sidecar) : null;
    // One at a time: a second click while the first runs is refused, not queued.
    if (trashing) throw new SessionError("a move to the Trash is already running", 409);
    trashing = true;
    // An image's description goes with it. The image first: if it cannot go,
    // nothing has. If the description then cannot, it stays, and is said.
    let sidecarLeft: string | null = null;
    try {
      await trashFn(pre.path);
      if (pre.sidecar) {
        try {
          await trashFn(pre.sidecar);
        } catch (e) {
          sidecarLeft = messageOf(e);
        }
      }
    } catch (e) {
      throw e instanceof SessionError ? e : new SessionError(messageOf(e), 409);
    } finally {
      trashing = false;
    }
    const r = session.trash.trashed(pre.path);
    if (pre.sidecar && sidecarLeft === null)
      r.docs.push(...session.trash.trashed(pre.sidecar).docs);
    syncWatchers();
    const described = sidecarShown
      ? sidecarLeft === null
        ? ` and its description, ${sidecarShown},`
        : ` (its description, ${sidecarShown}, could not go: ${sidecarLeft})`
      : "";
    // A bundle goes whole, as the one item its row is.
    const what = pre.bundle
      ? `the ${pre.bundle.label} ${pre.bundle.name} (${placeOf(pre.path)})`
      : pre.dir
        ? `the folder ${pre.shown} (${pre.truncated ? "at least " : ""}${pre.files} ${pre.files === 1 ? "file" : "files"})`
        : `${pre.shown}${described}`;
    const names = r.docs.map((slug) => pre.docs.find((d) => d.slug === slug)?.name ?? slug);
    const kept =
      names.length === 0 ? "" : ` The versions of ${names.join(", ")} are kept in the session.`;
    announce(`You moved ${what} to the Trash.${kept}`, {
      fact: "trash",
      by: "human",
      path: pre.path,
      dir: pre.dir,
      files: pre.files,
      docs: r.docs,
      ...(r.closed ? { closed: r.closed } : {}),
      ...(pre.sidecar && sidecarLeft === null ? { sidecar: pre.sidecar } : {}),
    });
    return pre.path;
  };

  /** Something an act made, to the Trash for an undo: one move to the Trash at a time. */
  const trashMade = async (path: string): Promise<void> => {
    if (trashing) throw new SessionError("a move to the Trash is already running", 409);
    trashing = true;
    try {
      await trashFn(path);
    } catch (e) {
      throw e instanceof SessionError ? e : new SessionError(messageOf(e), 409);
    } finally {
      trashing = false;
    }
    session.trash.trashed(path);
  };

  return {
    trashFn,
    trashForHuman,
    trashMade,
    /** Whether a move to the Trash is running now. */
    trashing: () => trashing,
    /** A move to the Trash starts (an image's replacing): the next is refused until it is done. */
    markTrashing: () => {
      trashing = true;
    },
    /** That move to the Trash is done, whether or not it went. */
    markTrashDone: () => {
      trashing = false;
    },
  };
}
