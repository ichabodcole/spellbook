/**
 * The Trash, the human's delete: what moving a path to the Trash would take,
 * and the refusal when it may not go (`trashPreview`, which is also the
 * check), and the session brought in line after it went (`trashed`). Not a
 * structure op: the agent has no way to it, and it has no undo here. Tier 4
 * of the session parts (docs/architecture/workspace-session.md); it takes the
 * core, `places`, the `viewer`, the `sidecars`, the `context` and the
 * `documents`, and as a hook the facade's `persist`, so a test that replaces
 * `persist` on a session still sees every write.
 */

import { lstatSync, readdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import type { TrashPreview } from "../protocol";
import { listedFile } from "../tree";
import type { Context } from "./context.ts";
import type { Documents } from "./documents.ts";
import { SessionError } from "./errors.ts";
import { bundleNameAt } from "./names.ts";
import { realOr, rootReal } from "./paths.ts";
import type { Places } from "./places.ts";
import type { Sidecars } from "./sidecars.ts";
import type { State } from "./state.ts";
import type { Viewer } from "./viewer.ts";

export class Trash {
  constructor(
    private readonly core: State,
    private readonly places: Places,
    private readonly viewer: Viewer,
    private readonly sidecars: Sidecars,
    private readonly context: Context,
    private readonly documents: Documents,
    private readonly hooks: { persist: () => void },
  ) {}

  /** The most entries a preview counts before it says "at least". */
  static readonly TRASH_COUNT_CAP = 10_000;

  /**
   * What moving `rawPath` to the Trash would take, and the refusal when it may
   * not go: only a document, image or folder shown inside a set, or a single
   * listed document or image. A set's own folder is refused (Remove from context is the way to
   * stop showing it; deleting the folder is the file manager's job).
   */
  trashPreview(rawPath: string): TrashPreview {
    if (!isAbsolute(rawPath)) throw new SessionError(`"${rawPath}" is not a full path`, 400);
    const item = this.places.itemOrDie(rawPath);
    this.places.notOwnSourceOrDie(item.abs);
    const shown = this.places.display(item.abs);
    if (item.whole && item.dir && !item.bundle)
      throw new SessionError(
        `${shown} is a whole set: remove it from the context to stop showing it, or delete the folder in your file manager`,
        409,
      );
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(item.abs);
    } catch {
      throw new SessionError(`${item.abs} is not on disk`, 404);
    }
    const within = (p: string, root: string): boolean => p === root || p.startsWith(root + sep);
    // Where the item really is: its folders' realpath, the item itself not
    // followed, so a link is judged where it sits and trashing it moves the link.
    const real = join(realOr(dirname(item.abs)), basename(item.abs));
    // Not out through a link: a path through a linked folder inside the set
    // names a place outside it, and that place is not the set's to delete.
    if (!within(real, rootReal(item.entry)))
      throw new SessionError(
        `${shown} leads outside ${item.entry.label} through a link: delete it in your file manager if you mean to`,
        409,
      );
    // Never a set's own folder (one nested in this set counts too), and never
    // the workspace or the session's own store.
    const holds = (p: string) => within(p, item.abs) || within(realOr(p), real);
    for (const e of this.core.m.context) {
      if (e.id === item.entry.id) continue;
      if (e.membership === "mirrored" && holds(e.root))
        throw new SessionError(
          `${shown} holds the set ${e.label}: remove that set from the context first, or delete the folder in your file manager`,
          409,
        );
    }
    for (const [what, p] of [
      ["the workspace folder", this.core.workspace],
      ["this session's folder", this.core.dir],
      ["the sessions folder", this.core.sessionsRoot],
    ] as const)
      if (holds(p))
        throw new SessionError(
          `${shown} holds ${what}, so it cannot go to the Trash from here`,
          409,
        );
    const link = st.isSymbolicLink();
    const dir = st.isDirectory();
    let files = 0;
    let folders = 0;
    let truncated = false;
    if (!dir) files = 1;
    else {
      const stack = [item.abs];
      walk: while (stack.length > 0) {
        const at = stack.pop() as string;
        let names: string[];
        try {
          names = readdirSync(at);
        } catch {
          continue;
        }
        for (const name of names) {
          if (files + folders >= Trash.TRASH_COUNT_CAP) {
            truncated = true;
            break walk;
          }
          const p = join(at, name);
          let isDir = false;
          try {
            // lstat: a link is one entry, and what it points at is not taken.
            isDir = lstatSync(p).isDirectory();
          } catch {
            /* gone meanwhile */
          }
          if (isDir) {
            folders++;
            stack.push(p);
          } else files++;
        }
      }
    }
    // An image's description goes to the Trash with it.
    const sidecar = dir || link ? null : this.sidecars.sidecarFileOf(item.abs);
    if (sidecar) files++;
    const inside = (p: string) =>
      p === item.abs || p.startsWith(item.abs + sep) || (sidecar !== null && p === sidecar);
    const docs = this.core.m.docs
      .filter((d) => inside(d.original) && !d.missing)
      .map((d) => ({
        slug: d.slug,
        name: this.documents.docName(d),
        unsaved: this.documents.isDirty(d),
        versions: d.versions.length,
        open: this.core.m.openDoc === d.slug,
      }));
    return {
      path: item.abs,
      shown,
      dir,
      ...(link ? { link: true as const } : {}),
      files,
      folders,
      ...(truncated ? { truncated: true as const } : {}),
      docs,
      ...(sidecar ? { sidecar } : {}),
      ...(item.bundle
        ? {
            bundle: {
              label: item.bundle.label,
              name: bundleNameAt(item.abs),
            },
          }
        : {}),
    };
  }

  /**
   * After `path` went to the Trash: the documents under it are marked missing
   * (their records and versions stay), the open one closes, a single listed
   * document's or image's entry goes, and the sets that held it are re-read. Returns the
   * slugs of the documents it held.
   */
  trashed(path: string): { docs: string[]; closed: string | null } {
    const inside = (p: string) => p === path || p.startsWith(path + sep);
    const docs: string[] = [];
    let closed: string | null = null;
    for (const d of this.core.m.docs) {
      if (!inside(d.original)) continue;
      d.missing = true;
      docs.push(d.slug);
      if (this.viewer.closeDoc(d.slug)) closed = d.slug;
    }
    // An image has no record to keep: its viewer simply closes.
    this.viewer.closeImageInside(inside);
    for (const e of [...this.core.m.context]) {
      const only = listedFile(e);
      if (only && inside(only.abs)) this.context.removeContext(e.id);
    }
    this.context.rescanAround(path);
    this.context.relink();
    this.hooks.persist();
    return { docs, closed };
  }
}
