/**
 * Links that follow a rename or move (kit-rename-updates-references): the
 * links pinned before a move (`pinLinks`) and the ones it broke, each with its
 * rewrite (`planRelink`), the rewrite itself (`rewriteLinks`), a copy's text
 * rebased (`rebaseCopy`), the one rename on disk (`renameOrDie`), and undoing
 * a creation (`removeCreated`, `forgetPath`). Tier 5 of the session parts
 * (docs/architecture/workspace-session.md); it takes the core, `places`,
 * `writes`, the `viewer`, the `context`, the `documents`, `reconcile`, the
 * `readIndex` and `linkResolve`, and as hooks the facade's `persist` (so a
 * test that replaces `persist` on a session still sees every write) and the
 * move plan's `entryAfter` (`movePlan` takes this part, so it is reached back
 * through a hook).
 *
 * Before a move, every markdown link and embed in the session's documents
 * that lands on the moved thing (or inside it), or is written inside it, is
 * pinned with where it landed. After the move each pin is resolved again from
 * where its document is now; one that no longer lands where its target went
 * is broken by the move, and is offered rewritten as the link picker writes
 * it. Wiki links name a page, not a path, and are left alone.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { bundleOf, referencingBundle } from "../../lib/bundles.ts";
import { rebaseCopy, retarget, swapLinkTargets } from "../links";
import type { ContextEntry, ContextNode, DocLinkFixes, WikiBreak } from "../protocol";
import type { Context } from "./context.ts";
import type { Documents } from "./documents.ts";
import { SessionError } from "./errors.ts";
import type { LinkResolve } from "./linkResolve.ts";
import { contentHash } from "./names.ts";
import type { Places } from "./places.ts";
import type { ReadIndex } from "./readIndex.ts";
import type { Reconcile } from "./reconcile.ts";
import type { State } from "./state.ts";
import type { FileEvent, LinkPin, PlanWorld } from "./types.ts";
import type { Viewer } from "./viewer.ts";
import type { Writes } from "./writes.ts";

export class RelinkOnMove {
  constructor(
    private readonly core: State,
    private readonly places: Places,
    private readonly writes: Writes,
    private readonly viewer: Viewer,
    private readonly context: Context,
    private readonly documents: Documents,
    private readonly reconcile: Reconcile,
    private readonly readIndex: ReadIndex,
    private readonly linkResolve: LinkResolve,
    private readonly hooks: {
      persist: () => void;
      entryAfter: (
        path: string,
        world: PlanWorld,
        entryOf: (path: string) => ContextEntry | undefined,
      ) => ContextEntry | undefined;
    },
  ) {}

  /** Every path link that a move of `moved` could break, with where it lands now. */
  pinLinks(moved: readonly string[]): LinkPin[] {
    const under = (p: string) => moved.some((m) => p === m || p.startsWith(m + sep));
    const index = this.places.contextIndex();
    const entryOf = this.readIndex.entryFinder(index);
    const read = new Set<string>();
    const pins: LinkPin[] = [];
    for (const c of this.readIndex.markdownCandidates()) {
      const inside = under(c.path);
      for (const l of this.readIndex.linksOf(c, read)) {
        if (l.scheme !== undefined) continue;
        const r = this.linkResolve.resolveFrom(
          l.raw,
          c.path,
          entryOf(c.path),
          "document",
          index,
          l.kind,
        );
        if (r.state === "missing" || (!inside && !under(r.path))) continue;
        pins.push({
          kind: l.kind,
          src: c.path,
          raw: l.raw,
          target: r.path,
          line: l.line,
          ...(l.label !== undefined ? { label: l.label } : {}),
          ...(l.embed ? { embed: true as const } : {}),
        });
      }
    }
    // A bundle's references (a board's cards) that land on the moved thing,
    // or are written inside it, pinned the same way.
    for (const c of this.readIndex.referenceCandidates()) {
      const inside = under(c.path);
      for (const ref of this.readIndex.readOf(c, read)?.refs ?? []) {
        const r = this.readIndex.resolveReference(ref.raw, c.path, entryOf(c.path), index);
        if (r.state === "missing" || (!inside && !under(r.path))) continue;
        pins.push({
          kind: "reference",
          src: c.path,
          raw: ref.raw,
          target: r.path,
          line: ref.line,
          id: ref.id,
          ...(ref.label !== undefined ? { label: ref.label } : {}),
        });
      }
    }
    return pins;
  }

  /**
   * The pinned links the move broke, by the document they are in (`path`
   * where it is now, `was` where it was), each with the target that lands
   * where its old one went. `pairs` are the moves made: the item, and an
   * image's description beside it.
   */
  planRelink(
    pins: readonly LinkPin[],
    pairs: readonly (readonly [string, string])[],
    /**
     * Plan only (`movePlan`): the move has not happened, and links are
     * resolved in this world after it. A bundle's references are skipped
     * here: the caller counts them.
     */
    world?: PlanWorld,
  ): { fixes: DocLinkFixes[]; wiki: WikiBreak[] } {
    const wiki: WikiBreak[] = [];
    if (pins.length === 0) return { fixes: [], wiki };
    const map = (p: string): string => {
      for (const [a, b] of pairs) {
        if (p === a) return b;
        if (p.startsWith(a + sep)) return b + p.slice(a.length);
      }
      return p;
    };
    const index = this.places.contextIndex();
    const entryOf = this.readIndex.entryFinder(index);
    const byDoc = new Map<string, DocLinkFixes>();
    // One verdict per document and target as written: the same text in the
    // same document always lands in the same place.
    const verdicts = new Map<string, string | null>();
    for (const pin of pins) {
      if (world && pin.kind === "reference") continue;
      const src = map(pin.src);
      const to = map(pin.target);
      const key = `${src}\0${pin.kind}\0${pin.raw}`;
      const entry = world ? this.hooks.entryAfter(src, world, entryOf) : entryOf(src);
      const rb = pin.kind === "reference" ? referencingBundle(src) : null;
      const lands = (raw: string) => {
        const r =
          pin.kind === "reference"
            ? this.readIndex.resolveReference(raw, src, entry, index)
            : this.linkResolve.resolveFrom(raw, src, entry, "document", index, pin.kind, world);
        return r.state !== "missing" && r.path === to;
      };
      // A wiki link names a page, not a path: one the move broke is counted
      // and named, and never rewritten.
      if (pin.kind === "wiki") {
        if (!lands(pin.raw)) wiki.push({ path: src, line: pin.line, raw: pin.raw });
        continue;
      }
      let next = verdicts.get(key);
      if (next === undefined) {
        if (lands(pin.raw)) next = null;
        else if (pin.kind === "reference") {
          // Written by the bundle's type, to a bundle's folder rather than its
          // main file, as a card names a board.
          const tb = bundleOf(to);
          const dest = tb && tb.inner === tb.type.main ? tb.root : to;
          const written =
            rb?.references.write(dest, this.readIndex.placeOf(src, rb.root, entry)) ?? null;
          next = written !== null && lands(written) ? written : null;
        } else {
          const written = retarget(pin.raw, src, to, entry?.root ?? null);
          // Offered only when it is sure to land: anything else is left for the link check.
          next = lands(written) ? written : null;
        }
        verdicts.set(key, next);
      }
      if (next === null) continue;
      let doc = byDoc.get(src);
      if (!doc) {
        doc = { path: src, was: pin.src, fixes: [], ...(rb ? { noun: rb.references.noun } : {}) };
        byDoc.set(src, doc);
      }
      doc.fixes.push({
        line: pin.line,
        ...(pin.label !== undefined ? { label: pin.label } : {}),
        ...(pin.embed ? { embed: true as const } : {}),
        ...(pin.id !== undefined ? { id: pin.id } : {}),
        from: pin.raw,
        to: next,
      });
    }
    return { fixes: [...byDoc.values()], wiki };
  }

  /**
   * The text of a document at `src` as a COPY of it at `dest` must read so
   * that its links keep resolving (`rebaseCopy`): for an app that copies a
   * document elsewhere, as Sound Stage copies one onto a stage. A leading `/`
   * means the root of the context entry that holds `src`, as it does for any
   * link; `copies` maps the other originals copied in the same act to their
   * copies, so links among them follow. Text in, text out: nothing is
   * written, and the caller writes the copy.
   */
  rebaseCopy(
    text: string,
    src: string,
    dest: string,
    copies?: ReadonlyMap<string, string>,
  ): { text: string; count: number } {
    const holders = this.core.m.context.filter((e) => src.startsWith(e.root + sep));
    const root = holders.sort((a, b) => b.root.length - a.root.length)[0]?.root ?? null;
    const stat = (p: string) => {
      try {
        return statSync(p);
      } catch {
        return null;
      }
    };
    return rebaseCopy(text, src, dest, {
      root,
      exists: (p) => stat(p)?.isFile() === true,
      isDir: (p) => stat(p)?.isDirectory() === true,
      ...(copies ? { copies } : {}),
    });
  }

  /**
   * Rewrite link targets in documents: in each document at `path`, every
   * markdown link or embed written exactly as a swap's `from` is written as
   * its `to`. Label, `?rel=`, anchor and `!` are kept (`retarget` built `to`
   * with them).
   *
   * ⛔ THE SAVE RULE, AND HOW THIS KEEPS IT. A document's text reaches its file
   * only by Save; this is not a document's text but a structure act's tail,
   * like the rename it follows, and it writes the world folder directly:
   *
   * - a document the session does not hold: its file;
   * - a document it holds: its file (the ORIGINAL's text, rewritten, never the
   *   active version's) AND its active version, the same links rewritten in
   *   both. Unsaved edits stay in the active version and stay unsaved; a clean
   *   document stays clean. Save later writes the user's text with the new
   *   links, so it cannot put the old ones back. Other versions are left as
   *   they were written.
   * - a held document whose file changed outside the session, or is gone, is
   *   skipped and named: the outside-change banner is the user's to answer
   *   first. The file is hashed here, not only the flag read: an outside write
   *   the watcher has not reported yet would otherwise be folded into the
   *   rewrite, the watcher would then find "our own" hash and say nothing, and
   *   the next Save would lose it. Such a change is classified exactly as the
   *   watcher would (`onFileEvent`), its event returned in `events` for the
   *   daemon to announce: a clean document reloads and is then rewritten, a
   *   dirty one is marked changed and skipped.
   *
   * A bundle's main file whose type reads references (a board) has its
   * references swapped by its type, never as markdown.
   *
   * A held document that `opts.held` takes (an app holding the document's
   * text in memory, as Atlas holds an open board; it answers undefined for
   * any other) has its active version changed by the app, through the app's
   * own changes, never written under it here; the kit writes the file as
   * above, and only once the app has said how many it changed. A
   * `SessionError` from `held` leaves the document as it was, named in
   * `skipped` with the reason.
   */
  rewriteLinks(
    edits: readonly { path: string; swaps: readonly (readonly [string, string])[] }[],
    opts: {
      held?: (doc: string, swaps: readonly (readonly [string, string])[]) => number | undefined;
    } = {},
  ): {
    docs: { path: string; count: number; noun?: string }[];
    count: number;
    /** Active versions rewritten, for an open editor to follow. */
    texts: { doc: string; version: number; text: string; was: string }[];
    skipped: { path: string; reason: string }[];
    /** Outside changes found on the way, as the watcher would have reported them. */
    events: FileEvent[];
  } {
    const events: FileEvent[] = [];
    const docs: { path: string; count: number; noun?: string }[] = [];
    const texts: { doc: string; version: number; text: string; was: string }[] = [];
    const skipped: { path: string; reason: string }[] = [];
    let total = 0;
    for (const edit of edits) {
      const swaps = new Map(edit.swaps);
      const swap = (raw: string) => swaps.get(raw);
      const rb = referencingBundle(edit.path);
      const swapIn = (text: string) =>
        rb ? rb.references.swap(text, swap) : swapLinkTargets(text, swap);
      const noun = rb ? { noun: rb.references.noun } : {};
      // ⛔ A document among the sessions or in the app home (one a set shows
      // only because it shows them) is never rewritten: named, and left.
      const refused = this.places.world.refusal(edit.path);
      if (refused !== null) {
        skipped.push({ path: edit.path, reason: refused });
        continue;
      }
      const read = (p: string): string | null => {
        try {
          return readFileSync(p, "utf8");
        } catch {
          return null;
        }
      };
      const d = this.core.m.docs.find((x) => x.original === edit.path);
      if (d) {
        if (!d.missing && !d.outsideChanged) {
          const now = read(d.original);
          if (now === null || contentHash(now) !== d.originalHash) {
            const ev =
              now === null ? this.reconcile.markMissing(d) : this.reconcile.onFileEvent(d.original);
            if (ev) events.push(ev);
          }
        }
        if (d.missing || d.outsideChanged) {
          skipped.push({
            path: edit.path,
            reason: d.missing
              ? "its file is gone from disk"
              : "its file changed outside the session: answer that first",
          });
          continue;
        }
        const file = read(d.original);
        if (file === null) {
          skipped.push({ path: edit.path, reason: "its file could not be read" });
          continue;
        }
        const onDisk = swapIn(file);
        // An app that holds the document's text changes it itself, first: if
        // it cannot, nothing is written.
        let heldCount: number | undefined;
        if (opts.held)
          try {
            heldCount = opts.held(d.slug, edit.swaps);
          } catch (e) {
            if (!(e instanceof SessionError)) throw e;
            skipped.push({ path: edit.path, reason: e.message });
            continue;
          }
        if (onDisk.count > 0) {
          // Before the write, so the watcher finds its own write already known.
          d.originalHash = contentHash(onDisk.text);
          this.writes.writeOwned(d.original, onDisk.text, this.places.world);
        }
        let activeCount = heldCount ?? 0;
        if (heldCount === undefined) {
          const was = this.documents.activeText(d);
          const active = swapIn(was);
          activeCount = active.count;
          if (active.count > 0) {
            this.documents.writeActive(d, active.text);
            texts.push({ doc: d.slug, version: d.active, text: active.text, was });
          }
        }
        const n = Math.max(onDisk.count, activeCount);
        if (n > 0) docs.push({ path: edit.path, count: n, ...noun });
        total += n;
        continue;
      }
      const text = read(edit.path);
      if (text === null) {
        skipped.push({ path: edit.path, reason: "its file could not be read" });
        continue;
      }
      const out = swapIn(text);
      if (out.count === 0) continue;
      this.places.world.writeFile(edit.path, out.text);
      docs.push({ path: edit.path, count: out.count, ...noun });
      total += out.count;
    }
    if (texts.length > 0 || docs.length > 0) this.hooks.persist();
    return { docs, count: total, texts, skipped, events };
  }

  renameOrDie(from: string, to: string): void {
    this.places.notOwnSourceOrDie(from);
    this.places.notOwnPlaceOrDie(to);
    try {
      this.places.world.rename(from, to);
    } catch (e) {
      if (e instanceof SessionError) throw e;
      const code = (e as NodeJS.ErrnoException).code;
      throw new SessionError(
        code === "EXDEV"
          ? `cannot move ${from} to another disk (${to}): copy it instead`
          : `cannot move ${from} to ${to}: ${code ?? String(e)}`,
        409,
      );
    }
  }

  /**
   * Remove something this session created (undo of a creation).
   *
   * A non-empty directory is refused, and no dialog can authorise it. Undo works
   * backwards, so it empties a folder before it reaches that folder's creation;
   * if the folder still has contents then something put them there that the
   * history does not know about, and removing a directory tree is a different
   * act from removing the empty thing you just made.
   *
   * It also refuses anything that is not where the history said it was: a path
   * that has become a directory, or a directory that has become a file, means
   * the world moved and the recorded inverse no longer describes it.
   */
  removeCreated(rawPath: string, dir: boolean): { path: string; removed: boolean } {
    const abs = this.places.notOwnSourceOrDie(resolve(rawPath));
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(abs);
    } catch {
      // Already gone: the undo has nothing to do, which is not an error.
      return { path: abs, removed: false };
    }
    if (st.isDirectory() !== dir)
      throw new SessionError(
        `${this.places.display(abs)} is ${st.isDirectory() ? "a folder" : "a file"} now: the change this would undo no longer describes it`,
        409,
      );
    if (dir) {
      const left = readdirSync(abs);
      if (left.length > 0)
        throw new SessionError(
          `${this.places.display(abs)} is not empty (${left.length} item${left.length === 1 ? "" : "s"}): move what is inside it out first`,
          409,
          left.slice(0, 10),
        );
      // `rmdir` rather than a recursive remove on purpose: it throws
      // ENOTEMPTY, a second net under the emptiness check above. A recursive
      // delete would make the bug it prevents unrecoverable rather than loud.
      this.places.world.rmdir(abs);
    } else {
      this.places.world.unlink(abs);
    }
    this.forgetPath(abs);
    return { path: abs, removed: true };
  }

  /**
   * Forget a path that is no longer on disk: prune it from every context entry,
   * drop the entry if that empties it, and forget any document record for it.
   *
   * `rescan` is not enough: it returns early for any entry whose membership is
   * not `mirrored`, and a single document is a `listed` entry, so deleting one
   * would leave its node in the sidebar forever. The document record would also
   * outlive the file, keeping its slug taken, so the next `Untitled.md` would
   * become `untitled-2` while the file on disk was plain `Untitled.md`.
   *
   * The version files under the session folder are left where they are. The
   * record is gone, so nothing reads them, and removing them would be a second
   * deletion the human was never asked about.
   */
  private forgetPath(abs: string): void {
    const inside = (p: string) => p === abs || p.startsWith(abs + sep);
    for (const e of [...this.core.m.context]) {
      if (e.membership === "mirrored" && !inside(e.root)) {
        this.context.rescan(e.id);
        continue;
      }
      // A `listed` entry (or a mirrored one that was the deleted folder): prune
      // the nodes by hand, since `rescan` will not look at it.
      const prune = (nodes: ContextNode[]): ContextNode[] =>
        nodes
          .filter((n) => !inside(join(e.root, n.rel)))
          .map((n) => (n.kind === "group" ? { ...n, children: prune(n.children) } : n));
      e.nodes = prune(e.nodes);
      if (e.nodes.length === 0 || inside(e.root)) this.context.removeContext(e.id);
    }
    this.core.m.docs = this.core.m.docs.filter((d) => !inside(d.original));
    this.viewer.closeImageInside(inside);
    this.viewer.docsForgotten();
    this.context.relink();
    this.viewer.closeOrphaned();
    this.hooks.persist();
  }
}
