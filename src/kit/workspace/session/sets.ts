/**
 * Set promotion, and a folder where the caller names: a document listed on
 * its own made a set (`makeSet`) and the way back (`unmakeSet`), and a new
 * folder at a full path (`addFolder`). Tier 5 of the session parts
 * (docs/architecture/workspace-session.md); it takes the core, `places`,
 * `placing`, `follow`, and, one way within its tier, `relinkOnMove` and
 * `structure` (`refuseBundleName`); and as a hook the facade's `persist`, so
 * a test that replaces `persist` on a session still sees every write.
 */

import { readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { bundleOf } from "../../lib/bundles.ts";
import type { DocLinkFixes, WikiBreak } from "../protocol";
import { docNode, listedFile } from "../tree";
import { GoneError, SessionError } from "./errors.ts";
import type { Follow } from "./follow.ts";
import { bundleNameAt, tilde } from "./names.ts";
import { movedPairs, outsideMembers, realOr } from "./paths.ts";
import type { Places } from "./places.ts";
import type { Placing } from "./placing.ts";
import type { RelinkOnMove } from "./relinkOnMove.ts";
import type { State } from "./state.ts";
import type { Structure } from "./structure.ts";

export class Sets {
  constructor(
    private readonly core: State,
    private readonly places: Places,
    private readonly placing: Placing,
    private readonly follow: Follow,
    private readonly relinkOnMove: RelinkOnMove,
    private readonly structure: Structure,
    private readonly hooks: { persist: () => void },
  ) {}

  /**
   * A document listed on its own becomes a set: a folder named for it beside
   * it (the next free name: `solo`, else `solo 2`), the document moved in, and
   * the SAME entry, by id, now mirroring that folder. What is keyed by the
   * document's slug (its versions, notes, a chat reference's `doc`) and by
   * the entry's id follows, as it does a move.
   *
   * Refused (400) for anything else: a document already in a set ("make a
   * folder there instead"), a set's own folder, an image, a bundle.
   * `opts.links`: the links the move broke, as `move` finds them; nothing is
   * rewritten.
   */
  makeSet(
    rawPath: string,
    opts: { links?: boolean } = {},
  ): {
    path: string;
    from: string;
    folder: string;
    entry: string;
    links?: DocLinkFixes[];
    wiki?: WikiBreak[];
  } {
    const item = this.places.itemOrDie(rawPath);
    const e = item.entry;
    if (e.membership !== "listed" || !item.whole)
      throw new SessionError(
        `${this.places.display(item.abs)} is already in a set: make a folder there instead`,
        400,
      );
    if (listedFile(e)?.kind !== "doc")
      throw new SessionError(
        `${this.places.display(item.abs)} is not a document: only a document listed on its own becomes a set`,
        400,
      );
    const parent = dirname(item.abs);
    const stem = basename(item.abs, extname(item.abs)) || "Untitled";
    const name = this.placing.freeName(parent, stem, true);
    this.structure.refuseBundleName(name, "the set's folder");
    const folder = join(parent, name);
    const to = join(folder, basename(item.abs));
    // The one set guard, and the backstop: never a set among the sessions.
    this.places.notOwnSourceOrDie(item.abs);
    this.places.mayBeASetOrDie(folder);
    const pins = opts.links ? this.relinkOnMove.pinLinks([item.abs]) : null;
    try {
      this.places.world.mkdir(folder);
    } catch (err) {
      if (err instanceof SessionError) throw err;
      throw new SessionError(
        `cannot make the folder ${tilde(folder)}: ${(err as NodeJS.ErrnoException).code ?? String(err)}`,
        409,
      );
    }
    try {
      this.relinkOnMove.renameOrDie(item.abs, to);
    } catch (err) {
      // Nothing moved: the folder made for it goes, so a refusal changes nothing.
      try {
        this.places.world.rmdir(folder);
      } catch {
        /* left empty: a later rescan shows it, nothing is lost */
      }
      throw err;
    }
    // The entry switches BEFORE the model follows the move: a listed entry
    // would otherwise follow its document to the new folder as a listed one.
    e.membership = "mirrored";
    e.root = folder;
    e.realRoot = realOr(folder);
    e.label = basename(folder);
    e.nodes = [];
    delete e.truncated;
    this.follow.followMove(item.abs, to);
    this.hooks.persist();
    const links = pins
      ? this.relinkOnMove.planRelink(pins, movedPairs(item.abs, to, null, null))
      : null;
    return {
      path: to,
      from: item.abs,
      folder,
      entry: e.id,
      ...(links ? { links: links.fixes, wiki: links.wiki } : {}),
    };
  }

  /**
   * The way back from `makeSet`: the document at `rawPath`, alone in a set's
   * own folder, goes back up beside that folder, the folder (now empty) is
   * removed, and the same entry lists the document again. Refuses before it
   * changes anything: a folder that is no set's now (`GoneError`: it can never
   * apply again), one that holds anything else, a name taken beside it.
   */
  unmakeSet(rawPath: string): { path: string; from: string; folder: string; entry: string } {
    const abs = this.places.contextForm(resolve(rawPath));
    const folder = dirname(abs);
    const e = this.core.m.context.find((x) => x.membership === "mirrored" && x.root === folder);
    let left: string[] | null = null;
    try {
      left = statSync(abs).isFile() ? readdirSync(folder) : null;
    } catch {
      left = null;
    }
    if (!e || left === null)
      throw new GoneError(
        `${tilde(abs)} is no longer a document in a set of its own: it cannot be turned back`,
        409,
      );
    if (left.length !== 1)
      throw new SessionError(
        `${this.places.display(folder)} holds more than ${basename(abs)} now (${left.length} items): move the rest out first`,
        409,
        left.slice(0, 10),
      );
    const to = join(dirname(folder), basename(abs));
    this.places.mayBeASetOrDie(to, true);
    this.placing.refuseExisting(to);
    this.relinkOnMove.renameOrDie(abs, to);
    try {
      this.places.world.rmdir(folder);
    } catch {
      /* not empty after all, or gone: the document is out either way */
    }
    e.membership = "listed";
    e.root = dirname(to);
    e.realRoot = realOr(e.root);
    e.label = basename(to);
    e.nodes = [docNode(basename(to), to)];
    delete e.truncated;
    this.follow.followMove(abs, to);
    this.hooks.persist();
    return { path: to, from: abs, folder, entry: e.id };
  }

  /**
   * A new, empty folder at `rawPath`, a full path the caller names. Where a
   * set shows folders (a set, a folder in one, a bundle's member folder) it is
   * a folder there, as `createFolder` makes one. Anywhere else on disk whose
   * parent folder exists, it is added to the context as a set of its own: a
   * new entry. Never inside a bundle, never over anything that exists, never
   * among the app's sessions.
   */
  addFolder(rawPath: string): { path: string; entry: string; set: boolean } {
    // Named by where its parent folder really is: the folder itself does not
    // exist yet, so a link on the way there is followed through the parent.
    const raw = resolve(rawPath);
    const name = basename(raw);
    const abs = join(this.places.contextForm(dirname(raw)), name);
    // Never among the sessions or in the app home, even where a set shows it.
    this.places.notOwnPlaceOrDie(raw, 400);
    this.places.notOwnPlaceOrDie(abs, 400);
    if (this.places.nameOrDie(name) !== name)
      throw new SessionError(`"${name}" is not a usable name: no space at either end`, 400);
    this.structure.refuseBundleName(name, "a new folder");
    const parent = dirname(abs);
    let shown = false;
    try {
      this.places.destinationOrDie(parent);
      shown = true;
    } catch (err) {
      // Inside a set but not where it shows folders (a hidden one, a bundle's
      // own files): refused as `new-folder` refuses it.
      if (this.places.coveringEntry(parent) || !(err instanceof SessionError) || err.status !== 400)
        throw err;
    }
    if (!shown) {
      // Where it would really be: its parent's realpath and its name, since a
      // path that does not exist yet has no realpath of its own.
      const real = join(realOr(parent), name);
      const inBundle = bundleOf(abs) ?? bundleOf(real);
      if (inBundle)
        throw new SessionError(
          `${tilde(abs)} is inside the ${inBundle.type.label} ${bundleNameAt(inBundle.root)}: ${outsideMembers(inBundle.type)}`,
          409,
        );
      const sessions = dirname(this.core.dir);
      const realSessions = realOr(sessions);
      const among = (p: string, root: string) => p === root || p.startsWith(root + sep);
      if (among(abs, sessions) || among(real, realSessions))
        throw new SessionError(`${tilde(abs)} is among the sessions' own folders`, 400);
      this.places.mayBeASetOrDie(abs);
      let isDir = false;
      try {
        isDir = statSync(parent).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir)
        throw new SessionError(
          `${tilde(parent)} is not a folder on disk: name a place whose folder exists`,
          400,
        );
    }
    this.placing.refuseExisting(abs);
    try {
      this.places.world.mkdir(abs);
    } catch (err) {
      if (err instanceof SessionError) throw err;
      throw new SessionError(
        `cannot make the folder ${tilde(abs)}: ${(err as NodeJS.ErrnoException).code ?? String(err)}`,
        409,
      );
    }
    this.placing.adoptNew(abs);
    this.hooks.persist();
    // The entry that shows it: a set (its own, when it made one), or a bundle
    // listed on its own whose member folder it was made in.
    const e =
      this.places.coveringEntry(abs) ??
      this.core.m.context.find((x) => {
        const only = listedFile(x);
        return only?.kind === "bundle" && abs.startsWith(only.abs + sep);
      });
    return { path: abs, entry: e?.id ?? "", set: e?.root === abs };
  }
}
