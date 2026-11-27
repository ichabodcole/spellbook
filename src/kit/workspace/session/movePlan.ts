/**
 * The move preview (kit-move-plan): what `move` would do, without doing it
 * (`movePlan`), the context as it would be after the move (`planWorld`,
 * `listedAfter`, `entryAfter`, `docsAfter`), and the app edges a move breaks
 * (`pinEdges`, `brokenEdges`), which `move` reports too. The pure planner is
 * the sibling `../movePlan.ts`. Tier 5 of the session parts
 * (docs/architecture/workspace-session.md); it takes the core, `places`,
 * `placing`, the `sidecars`, the `readIndex`, `linkResolve`, `relinkOnMove`
 * and `imageImport` (`refuseLoneSidecar`), one way. It writes nothing.
 */

import { statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { bundleTypeOf } from "../../lib/bundles.ts";
import { sidecarOf } from "../../lib/sidecar.ts";
import type { ResolvableDocument } from "../linkEdges";
import { type EdgeBreak, type MovedWorld, type MovePlan, movedWorld, treeOrder } from "../movePlan";
import type { ContextEntry } from "../protocol";
import { listedFile } from "../tree";
import { SessionError } from "./errors.ts";
import type { ImageImport } from "./imageImport.ts";
import type { LinkResolve } from "./linkResolve.ts";
import { movedPairs } from "./paths.ts";
import type { Places } from "./places.ts";
import type { Placing } from "./placing.ts";
import type { ReadIndex } from "./readIndex.ts";
import type { RelinkOnMove } from "./relinkOnMove.ts";
import type { Sidecars } from "./sidecars.ts";
import type { State } from "./state.ts";
import type { ContextIndex, EdgePin, EntryAfter, PlanWorld } from "./types.ts";

export class MovePlanner {
  constructor(
    private readonly core: State,
    private readonly places: Places,
    private readonly placing: Placing,
    private readonly sidecars: Sidecars,
    private readonly readIndex: ReadIndex,
    private readonly linkResolve: LinkResolve,
    private readonly relinkOnMove: RelinkOnMove,
    private readonly imageImport: ImageImport,
  ) {}

  /**
   * What `move` would do, without doing it (kit-move-plan): the item, where it
   * would land, how many documents go with it, and the links it would break,
   * each with the rewrite `move --update-links` would offer (`./movePlan.ts`),
   * and the app edges it would break. Refuses exactly what `move` refuses, so a
   * move confirmed from the plan is admitted. It writes nothing: no file, no
   * manifest.
   */
  movePlan(rawPath: string, rawInto: string): MovePlan {
    const item = this.places.itemOrDie(rawPath);
    if (!item.dir) this.imageImport.refuseLoneSidecar(item.abs, "move");
    const into = this.places.destinationOrDie(rawInto);
    if (into === item.abs || into.startsWith(item.abs + sep))
      throw new SessionError(`cannot move ${this.places.display(item.abs)} into itself`, 400);
    if (dirname(item.abs) === into)
      throw new SessionError(`${this.places.display(item.abs)} is already in that folder`, 400);
    const to = join(into, basename(item.abs));
    this.placing.refuseExisting(to);
    const sidecar = item.dir ? null : this.sidecars.sidecarFileOf(item.abs);
    const sidecarTo = sidecar ? sidecarOf(to) : null;
    if (sidecarTo) this.placing.refuseExisting(sidecarTo);
    const pairs = movedPairs(item.abs, to, sidecar, sidecarTo);
    const moved = sidecar ? [item.abs, sidecar] : [item.abs];
    const pins = this.relinkOnMove.pinLinks(moved);
    const edgePins = this.pinEdges(moved);
    // As `move` adopts them: the item where it lands, and an image's
    // description the tree shows, each given an entry when nothing shows it.
    const adopted = [
      to,
      ...(sidecar && sidecarTo && this.places.itemAt(sidecar) ? [sidecarTo] : []),
    ];
    const world = this.planWorld(movedWorld(pairs), adopted);
    const plan = this.relinkOnMove.planRelink(pins, pairs, world);
    const docs = item.dir
      ? [...this.places.contextIndex().entryOf.keys()].filter((p) => p.startsWith(item.abs + sep))
          .length
      : 1;
    return {
      from: item.abs,
      to,
      into,
      name: basename(item.abs),
      folder: item.dir,
      docs,
      ...(sidecarTo ? { sidecar: sidecarTo } : {}),
      links: plan.fixes,
      wiki: plan.wiki,
      edges: this.brokenEdges(edgePins, pairs, world),
      references: pins.filter((p) => p.kind === "reference").length,
      checked: pins.length + edgePins.length,
    };
  }

  /**
   * The context as it would be after a move that has not happened, entry by
   * entry in context order, as `followMove` and then `adoptNew` would leave
   * it: each entry with its root where it would be (a listed entry's one item
   * too), less an entry the move takes into a set that covers it, and then an
   * entry for each of `adopted` that nothing would show: a set rooted at a
   * folder, a listed item for a file or a bundle, as `entryForPath` makes them.
   */
  private planWorld(world: MovedWorld, adopted: readonly string[]): PlanWorld {
    const entries: EntryAfter[] = [];
    for (const e of this.core.m.context) {
      const only = e.membership === "listed" ? listedFile(e) : null;
      if (e.membership === "listed" && !only) continue;
      const was = only ? only.abs : e.root;
      const now = world.forward(was);
      if (now !== was && this.places.coveringEntry(now, e.id)) continue;
      entries.push({ e: { ...e, root: only ? dirname(now) : now }, file: only ? now : null });
    }
    for (const p of adopted) {
      const shown = entries.some(({ e, file }) =>
        file !== null
          ? p === file || p.startsWith(file + sep)
          : e.membership === "mirrored" && (p === e.root || p.startsWith(e.root + sep)),
      );
      if (shown) continue;
      const at = world.back(p);
      let dir = false;
      try {
        dir = at !== null && statSync(at).isDirectory();
      } catch {
        continue;
      }
      const set = dir && bundleTypeOf(p) === null;
      const e: ContextEntry = {
        id: `c-plan-${entries.length}`,
        label: basename(p),
        root: set ? p : dirname(p),
        membership: set ? "mirrored" : "listed",
        nodes: [],
        realRoot: set ? p : dirname(p),
      };
      entries.push({ e, file: set ? null : p });
    }
    return { ...world, entries };
  }

  /**
   * The first entry of the world after a move that lists `path` (its listed
   * item, or under a set's root), as the context index would answer once the
   * move is made; -1 when none does.
   */
  private listedAfter(path: string, world: PlanWorld): number {
    return world.entries.findIndex(({ e, file }) =>
      file !== null ? path === file || path.startsWith(file + sep) : path.startsWith(e.root + sep),
    );
  }

  /**
   * The context entry a path is in after a move that has not happened, with
   * its root where it would be, as `entryFinder` would answer once the move
   * is made: a path the move leaves where it is keeps its entry; a moved one
   * is in the first entry that would list it, else under whose root it lies
   * (`planWorld` holds the entries, the one `adoptNew` would make among them).
   */
  entryAfter(
    path: string,
    world: PlanWorld,
    entryOf: (path: string) => ContextEntry | undefined,
  ): ContextEntry | undefined {
    if (world.back(path) === path) {
      const e = entryOf(path);
      return e && { ...e, root: world.forward(e.root) };
    }
    const at = this.listedAfter(path, world);
    if (at >= 0) return world.entries[at]?.e;
    return world.entries.find(({ e }) => path.startsWith(e.root + sep))?.e;
  }

  /**
   * The documents an app's resolver is handed in the world after a move, in
   * the order the session will have them then (`candidates`): each entry's
   * documents in context order, each set's as its scan lists them
   * (`treeOrder`), then the documents no entry lists, as they were. An app's
   * resolver that takes the first match of a name (a wiki link) then matches
   * what it will match after the move. Built once per plan.
   */
  docsAfter(index: ContextIndex, world: PlanWorld): readonly ResolvableDocument[] {
    if (world.docs) return world.docs;
    const keyed = this.readIndex.resolvableDocs(index).map((d, i) => {
      const path = world.forward(d.path);
      const at = this.listedAfter(path, world);
      return { d: { ...d, path }, i, at: at < 0 ? Number.POSITIVE_INFINITY : at };
    });
    keyed.sort((a, b) => {
      if (a.at !== b.at) return a.at - b.at;
      const e = world.entries[a.at]?.e;
      if (!e) return a.i - b.i;
      return treeOrder(relative(e.root, a.d.path), relative(e.root, b.d.path)) || a.i - b.i;
    });
    world.docs = keyed.map((k) => k.d);
    return world.docs;
  }

  /**
   * Every app edge (the link slot's `edges`) that a move of `moved` could
   * break: one that lands on the moved thing (or inside it), or is written in
   * a document inside it, with where it lands now. None for an app without
   * edges.
   */
  pinEdges(moved: readonly string[]): EdgePin[] {
    if (!this.readIndex.appEdges) return [];
    const under = (p: string) => moved.some((m) => p === m || p.startsWith(m + sep));
    const index = this.places.contextIndex();
    const entryOf = this.readIndex.entryFinder(index);
    const read = new Set<string>();
    const pins: EdgePin[] = [];
    for (const c of this.readIndex.markdownCandidates()) {
      const inside = under(c.path);
      for (const e of this.readIndex.readOf(c, read)?.edges ?? []) {
        // Resolved as the link check resolves an edge.
        const r = this.linkResolve.resolveFrom(
          e.target,
          c.path,
          entryOf(c.path),
          "document",
          index,
        );
        if (r.state === "missing" || (!inside && !under(r.path))) continue;
        pins.push({
          kind: e.kind,
          src: c.path,
          raw: e.target,
          target: r.path,
          ...(e.key !== undefined ? { key: e.key } : {}),
          ...(e.line !== undefined ? { line: e.line } : {}),
        });
      }
    }
    return pins;
  }

  /**
   * The pinned app edges the move broke (or, with `world`, would break): each
   * that no longer lands where its target went. Reported, never rewritten: an
   * edge is the app's text, written in the app's form.
   */
  brokenEdges(
    pins: readonly EdgePin[],
    pairs: readonly (readonly [string, string])[],
    world?: PlanWorld,
  ): EdgeBreak[] {
    if (pins.length === 0) return [];
    const map = movedWorld(pairs).forward;
    const index = this.places.contextIndex();
    const entryOf = this.readIndex.entryFinder(index);
    const out: EdgeBreak[] = [];
    for (const pin of pins) {
      const src = map(pin.src);
      const entry = world ? this.entryAfter(src, world, entryOf) : entryOf(src);
      const r = this.linkResolve.resolveFrom(
        pin.raw,
        src,
        entry,
        "document",
        index,
        "markdown",
        world,
      );
      if (r.state !== "missing" && r.path === map(pin.target)) continue;
      out.push({
        kind: pin.kind,
        source: src,
        ...(pin.key !== undefined ? { key: pin.key } : {}),
        ...(pin.line !== undefined ? { line: pin.line } : {}),
        raw: pin.raw,
      });
    }
    return out;
  }
}
