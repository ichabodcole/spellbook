/**
 * Structure: real changes on disk, one path for both parties. A new
 * document, folder or bundle (`createDoc`, `createFolder`, `createBundle`), a
 * copy (`duplicate`), a move and a rename (`move`, `rename`, `renameBundle`,
 * with `refuseBundleName` and `seedJson`), and a dropped file's text brought
 * in (`importText`). Nothing is deleted and nothing overwritten. Tier 5 of the
 * session parts (docs/architecture/workspace-session.md); it takes the core,
 * `places`, `writes`, `placing`, the `sidecars`, the `context`, the
 * `documents`, `follow`, the `readIndex`, and, one way within its tier,
 * `relinkOnMove`, `imageImport` and the move plan (`pinEdges`,
 * `brokenEdges`); and as a hook the facade's `persist`, so a test that
 * replaces `persist` on a session still sees every write.
 */

import { constants, existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import {
  BUNDLE_INFO,
  type BundleType,
  bundleStem,
  bundleTypeOf,
  bundleTypes,
  newBundleInfo,
  writeBundleInfo,
} from "../../lib/bundles.ts";
import { docFormat, isImageName } from "../../lib/docFormat.ts";
import { sidecarOf } from "../../lib/sidecar.ts";
import type { EdgeBreak } from "../movePlan";
import type { DocLinkFixes, WikiBreak } from "../protocol";
import { docExtensions, isDocName, readBundleInfo } from "../tree";
import type { Context } from "./context.ts";
import type { Documents } from "./documents.ts";
import { GoneError, SessionError } from "./errors.ts";
import type { Follow } from "./follow.ts";
import type { ImageImport } from "./imageImport.ts";
import type { MovePlanner } from "./movePlan.ts";
import { bundleNameAt, contentHash, copyName, fitName, tilde, uncopied } from "./names.ts";
import { bundleHolding, movedPairs, realOr, treeHash } from "./paths.ts";
import type { Places } from "./places.ts";
import type { Placing } from "./placing.ts";
import type { ReadIndex } from "./readIndex.ts";
import type { RelinkOnMove } from "./relinkOnMove.ts";
import type { Sidecars } from "./sidecars.ts";
import type { State } from "./state.ts";
import type { Writes } from "./writes.ts";

export class Structure {
  constructor(
    private readonly core: State,
    private readonly places: Places,
    private readonly writes: Writes,
    private readonly placing: Placing,
    private readonly sidecars: Sidecars,
    private readonly context: Context,
    private readonly documents: Documents,
    private readonly follow: Follow,
    private readonly readIndex: ReadIndex,
    private readonly relinkOnMove: RelinkOnMove,
    private readonly imageImport: ImageImport,
    private readonly planner: MovePlanner,
    private readonly hooks: { persist: () => void },
  ) {}

  /**
   * A new document in `rawDir` (a set, a folder in one, or the workspace; never
   * inside a bundle). `opts.text` is what it starts with; `opts.free` takes the
   * next free name when `name` is taken, rather than refusing.
   */
  createDoc(
    rawDir: string,
    name?: string,
    opts: { text?: string; free?: boolean } = {},
  ): { path: string } {
    const dir = this.places.destinationOrDie(rawDir);
    const wanted = name === undefined ? "Untitled.md" : this.places.docNameOrDie(name);
    const file =
      name === undefined || opts.free === true ? this.placing.freeName(dir, wanted, false) : wanted;
    const abs = join(dir, file);
    this.placing.refuseExisting(abs);
    if (opts.text !== undefined && Buffer.byteLength(opts.text) > Structure.IMPORT_MAX_BYTES)
      throw new SessionError(
        `a new document's text is larger than ${Structure.IMPORT_MAX_BYTES / 1024 / 1024} MB: not created`,
        400,
      );
    // A new JSON document starts as the smallest JSON there is, so its first
    // Save is not refused for being empty.
    const text = opts.text ?? (docFormat(file) === "json" ? "{}\n" : "");
    this.places.world.writeFile(abs, text, { flag: "wx" });
    this.placing.adoptNew(abs);
    this.hooks.persist();
    return { path: abs };
  }

  createFolder(rawDir: string, name?: string): { path: string } {
    const dir = this.places.destinationOrDie(rawDir);
    // One made in the workspace gets an entry of its own (`adoptNew`): a set,
    // and named as one. Inside a set it is a folder.
    const makesSet = !this.places.coveringEntry(dir) && this.places.isWorkspace(dir);
    const folder =
      name === undefined
        ? this.placing.freeName(dir, makesSet ? "New set" : "New folder", true)
        : this.places.nameOrDie(name);
    this.refuseBundleName(folder, "a new folder");
    const abs = join(dir, folder);
    this.placing.refuseExisting(abs);
    this.places.world.mkdir(abs);
    this.placing.adoptNew(abs);
    this.hooks.persist();
    return { path: abs };
  }

  /**
   * A new, empty bundle in `rawDir`, wherever a new document may go (a set, a
   * folder in one, or the workspace) and so never inside another bundle: its
   * folder, its `info.json` and its main file from the type's template, and
   * nothing else (`assets/` waits until something needs it). The type is the
   * one registered for `extension`, else the first registered. `name` is the
   * title; it defaults to a free "Untitled". Returns the folder, and the hash
   * of what was written, so the undo can tell the bundle is still as made.
   */
  createBundle(rawDir: string, extension?: string, name?: string): { path: string; hash: string } {
    const type =
      extension === undefined
        ? bundleTypes()[0]
        : bundleTypes().find((t) => t.extension === extension.toLowerCase());
    if (!type)
      throw new SessionError(
        extension === undefined
          ? "no kind of bundle is registered in this app"
          : `no kind of bundle is registered for ${extension}`,
        400,
        bundleTypes().map((t) => t.extension),
      );
    const dir = this.places.destinationOrDie(rawDir);
    // A member folder takes documents, never a bundle inside a bundle.
    const holder = bundleHolding(dir);
    if (holder)
      throw new SessionError(
        `a ${type.label} is not made inside the ${holder.type.label} ${bundleNameAt(holder.root)}: make it beside it`,
        409,
      );
    const given = name === undefined ? null : this.places.nameOrDie(name);
    const folder =
      given === null
        ? this.placing.freeName(dir, `Untitled${type.extension}`, false)
        : bundleTypeOf(given) === type
          ? given
          : fitName(given, type.extension);
    const abs = join(dir, folder);
    this.placing.refuseExisting(abs);
    this.writes.wroteBundle(abs);
    this.places.world.mkdir(abs);
    this.places.world.writeFile(join(abs, BUNDLE_INFO), newBundleInfo(type, bundleStem(folder)), {
      flag: "wx",
    });
    this.places.world.writeFile(join(abs, type.main), type.mainTemplate, { flag: "wx" });
    this.placing.adoptNew(abs);
    this.hooks.persist();
    return { path: abs, hash: treeHash(abs) };
  }

  /**
   * A copy of a document or a bundle, beside it, named as Finder names one
   * (`copyName`): `Ch 4 copy.md`, then `Ch 4 copy 2.md`. A bundle is copied
   * whole, its own files with it and its links as written, and its copy's
   * title takes the same words ("The well copy"), so the two rows can be
   * told apart; a copy that fails part way is removed. A document is copied
   * as it is on disk: unsaved edits stay with the one they were made in. A
   * plain folder is not duplicated. Returns the copy, and the hash of what
   * was written, so the undo can tell it is still as made.
   */
  duplicate(rawPath: string): { path: string; from: string; hash: string; dir: boolean } {
    const item = this.places.itemOrDie(rawPath);
    this.places.notOwnPlaceOrDie(dirname(item.abs));
    const isDoc = !item.dir && isDocName(item.abs) && !isImageName(item.abs);
    if (!item.bundle && !isDoc)
      throw new SessionError(
        `${this.places.display(item.abs)} cannot be duplicated: only a document or a bundle can`,
        400,
      );
    // A link is not copied: the copy would be a second link to the same
    // folder, and writing its title would write into the original.
    if (lstatSync(item.abs).isSymbolicLink())
      throw new SessionError(
        `${this.places.display(item.abs)} is a link to ${tilde(realOr(item.abs))}: duplicate it where it really is`,
        409,
      );
    const dir = dirname(item.abs);
    const ext = item.bundle ? item.bundle.extension : extname(item.abs);
    const { name, suffix } = copyName(dir, basename(item.abs), ext);
    const to = join(dir, name);
    const refused = (e: unknown) =>
      new SessionError(
        `cannot copy ${this.places.display(item.abs)}: ${(e as NodeJS.ErrnoException).code ?? String(e)}`,
        409,
      );
    if (item.bundle) {
      this.writes.wroteBundle(to);
      // ⛔ The copy's folder is made here first, alone (no `recursive`), so it
      // fails if anything is at `to` by now (a link, a folder another process
      // just made): only a folder this act made is ever removed below.
      try {
        this.places.world.mkdir(to);
      } catch (e) {
        if (e instanceof SessionError) throw e;
        throw refused(e);
      }
      try {
        // Into the folder just made, one entry at a time (a folder copied
        // onto an existing one is refused). `verbatimSymlinks`: a link inside
        // is copied as written, so a relative one (`../a.md`) still leads
        // inside the copy, never back into the original.
        for (const name of readdirSync(item.abs))
          this.places.world.cp(join(item.abs, name), join(to, name), {
            recursive: true,
            errorOnExist: true,
            force: false,
            verbatimSymlinks: true,
          });
      } catch (e) {
        // Part of a copy is no copy: the folder this act made goes again.
        try {
          this.places.world.rm(to, { recursive: true, force: true });
        } catch {
          /* said below either way */
        }
        throw refused(e);
      }
      // `readBundleInfo` reads only a plain file (never through a link) that
      // parses: anything else is copied as it was, and not written. The title
      // takes the folder's words: "The well copy 2" copied is "The well copy 3".
      const info = readBundleInfo(to);
      const title = typeof info?.title === "string" ? info.title : bundleStem(basename(item.abs));
      if (info !== null)
        this.places.world.writeFile(
          join(to, BUNDLE_INFO),
          writeBundleInfo(info, item.bundle, { title: `${uncopied(title)}${suffix}` }),
        );
    } else {
      this.placing.refuseExisting(to);
      try {
        this.places.world.copyFile(item.abs, to, constants.COPYFILE_EXCL);
      } catch (e) {
        if (e instanceof SessionError) throw e;
        throw refused(e);
      }
    }
    this.placing.adoptNew(to);
    this.hooks.persist();
    return { path: to, from: item.abs, hash: treeHash(to), dir: item.bundle !== undefined };
  }

  move(
    rawPath: string,
    rawInto: string,
    opts: {
      /**
       * Undo or redo of a recorded move: `rawInto` is the folder the item was
       * in, which may be no set or workspace now (a set's whole folder moved
       * into the workspace came from elsewhere on disk). Any existing folder is
       * taken, so a move is always reversible. Never from a party's request.
       */
      back?: boolean;
      /** Find the links the move breaks (`links` in the result); nothing is rewritten. */
      links?: boolean;
    } = {},
  ): {
    path: string;
    from: string;
    /** An image's description moved with it: where it is now. */
    sidecar?: string;
    /** With `opts.links`: the links the move broke, by document, each with its new target. */
    links?: DocLinkFixes[];
    /** With `opts.links`: the wiki links it broke, which are never rewritten. */
    wiki?: WikiBreak[];
    /** With `opts.links`, for an app with edges: the app edges it broke, which are never rewritten. */
    edges?: EdgeBreak[];
  } {
    // A recorded move whose item has gone from disk can never be replayed.
    if (opts.back && !existsSync(resolve(rawPath)))
      throw new GoneError(
        `${tilde(resolve(rawPath))} is gone: the move this would undo cannot go back`,
        409,
      );
    const item = this.places.itemOrDie(rawPath);
    if (!item.dir) this.imageImport.refuseLoneSidecar(item.abs, "move");
    const into = opts.back
      ? this.places.folderOrDie(rawInto)
      : this.places.destinationOrDie(rawInto);
    if (into === item.abs || into.startsWith(item.abs + sep))
      throw new SessionError(`cannot move ${this.places.display(item.abs)} into itself`, 400);
    if (dirname(item.abs) === into)
      throw new SessionError(`${this.places.display(item.abs)} is already in that folder`, 400);
    const to = join(into, basename(item.abs));
    this.placing.refuseExisting(to);
    // An image's description goes with it, or nothing moves.
    const sidecar = item.dir ? null : this.sidecars.sidecarFileOf(item.abs);
    const sidecarTo = sidecar ? sidecarOf(to) : null;
    if (sidecarTo) this.placing.refuseExisting(sidecarTo);
    const sidecarShown = sidecar !== null && this.places.itemAt(sidecar);
    const pins = opts.links
      ? this.relinkOnMove.pinLinks(sidecar ? [item.abs, sidecar] : [item.abs])
      : null;
    // The app's edges it breaks are said as the plan says them, never rewritten.
    const edgePins =
      opts.links && this.readIndex.appEdges
        ? this.planner.pinEdges(sidecar ? [item.abs, sidecar] : [item.abs])
        : null;
    this.relinkOnMove.renameOrDie(item.abs, to);
    if (sidecar && sidecarTo) this.imageImport.carrySidecar(item.abs, to, sidecar, sidecarTo);
    this.follow.followMove(item.abs, to);
    if (sidecar && sidecarTo) this.follow.followMove(sidecar, sidecarTo);
    if (!this.places.itemAt(to)) this.placing.adoptNew(to);
    if (sidecarTo && sidecarShown && !this.places.itemAt(sidecarTo))
      this.placing.adoptNew(sidecarTo);
    this.hooks.persist();
    const pairs = movedPairs(item.abs, to, sidecar, sidecarTo);
    const links = pins ? this.relinkOnMove.planRelink(pins, pairs) : null;
    const edges = edgePins ? this.planner.brokenEdges(edgePins, pairs) : null;
    return {
      path: to,
      from: item.abs,
      ...(sidecarTo ? { sidecar: sidecarTo } : {}),
      ...(links ? { links: links.fixes, wiki: links.wiki } : {}),
      ...(edges ? { edges } : {}),
    };
  }

  rename(
    rawPath: string,
    name: string,
    opts: {
      /** Find the links the rename breaks (`links` in the result); nothing is rewritten. */
      links?: boolean;
      /**
       * A bundle's title to write in place of the name given (an undo putting
       * the old one back); null removes it, so the row shows the folder's name.
       */
      title?: string | null;
    } = {},
  ): {
    path: string;
    from: string;
    /** A bundle's title, before and after (absent: it had none, or has none now). */
    title?: { from?: string; to?: string };
    /** An empty document renamed to JSON was given `{}`: the held version's new text. */
    seeded?: { doc: string; version: number; text: string };
    /** An image's description was renamed with it: its new path. */
    sidecar?: string;
    /** With `opts.links`: the links the rename broke, by document, each with its new target. */
    links?: DocLinkFixes[];
    /** With `opts.links`: the wiki links it broke, which are never rewritten. */
    wiki?: WikiBreak[];
  } {
    const item = this.places.itemOrDie(rawPath);
    if (item.bundle) return this.renameBundle(item.abs, item.bundle, name, opts);
    if (!item.dir) this.imageImport.refuseLoneSidecar(item.abs, "rename");
    let next = this.places.nameOrDie(name);
    if (item.dir) this.refuseBundleName(next, "a folder");
    // A document keeps a document extension: "notes" renames notes.md to
    // notes.md, not to an extensionless file the workspace would stop showing.
    // An image keeps an image extension the same way, and above all never
    // takes a document's: `fox.png` renamed `fox.md` would be opened as text.
    if (!item.dir && isImageName(item.abs)) {
      if (!isImageName(next)) next += extname(item.abs);
    } else if (!item.dir && !isDocName(next)) next += extname(item.abs) || ".md";
    const to = join(dirname(item.abs), next);
    if (to === item.abs) return { path: to, from: item.abs };
    // A case-only rename on a case-insensitive disk finds "itself" existing.
    const caseOnly = to.toLowerCase() === item.abs.toLowerCase();
    if (!caseOnly) this.placing.refuseExisting(to);
    // An image's description is renamed with it (`fox.png.md` to `wolf.png.md`),
    // or nothing is renamed.
    const sidecar = item.dir ? null : this.sidecars.sidecarFileOf(item.abs);
    const sidecarTo = sidecar ? sidecarOf(to) : null;
    if (sidecarTo && !caseOnly) this.placing.refuseExisting(sidecarTo);
    const pins = opts.links
      ? this.relinkOnMove.pinLinks(sidecar ? [item.abs, sidecar] : [item.abs])
      : null;
    this.relinkOnMove.renameOrDie(item.abs, to);
    if (sidecar && sidecarTo) this.imageImport.carrySidecar(item.abs, to, sidecar, sidecarTo);
    this.follow.followMove(item.abs, to);
    if (sidecar && sidecarTo) this.follow.followMove(sidecar, sidecarTo);
    const seeded = item.dir ? undefined : this.seedJson(item.abs, to);
    this.hooks.persist();
    const links = pins
      ? this.relinkOnMove.planRelink(pins, movedPairs(item.abs, to, sidecar, sidecarTo))
      : null;
    return {
      path: to,
      from: item.abs,
      ...(seeded ? { seeded } : {}),
      ...(sidecarTo ? { sidecar: sidecarTo } : {}),
      ...(links ? { links: links.fixes, wiki: links.wiki } : {}),
    };
  }

  /**
   * Rename a bundle: its row's name is its title, so the name given becomes
   * both. "The dry well" renames `The well.canvasbundle` to `The dry
   * well.canvasbundle` and writes `"title": "The dry well"` into its
   * `info.json`, every other key kept. A name that already ends in the
   * extension names the folder exactly, and the title is its stem. Links that
   * point at the bundle or into it are found as for any rename.
   */
  private renameBundle(
    from: string,
    type: BundleType,
    name: string,
    opts: { links?: boolean; title?: string | null },
  ): ReturnType<Structure["rename"]> {
    const given = this.places.nameOrDie(name);
    const exact = bundleTypeOf(given) === type;
    const folder = exact ? given : fitName(given, type.extension);
    if (!exact && bundleTypeOf(folder) !== type)
      throw new SessionError(`"${name}" is not a usable name for a ${type.label}`, 400);
    // The title is written only into an `info.json` that is there, a plain
    // file, and parses (`readBundleInfo`). One that is missing is not made by
    // a rename (the row shows the folder's name, which is the name given);
    // one that does not parse, or is a link, is left byte for byte as it was.
    const before = readBundleInfo(from);
    const titleFrom = typeof before?.title === "string" ? before.title : undefined;
    const titleTo =
      before === null
        ? titleFrom
        : opts.title === null
          ? undefined
          : (opts.title ?? (exact ? bundleStem(given) : given));
    const to = join(dirname(from), folder);
    const caseOnly = to !== from && to.toLowerCase() === from.toLowerCase();
    if (to !== from && !caseOnly) this.placing.refuseExisting(to);
    const pins = opts.links && to !== from ? this.relinkOnMove.pinLinks([from]) : null;
    if (to !== from) {
      this.relinkOnMove.renameOrDie(from, to);
      this.writes.wroteBundle(to);
      this.follow.followMove(from, to);
    }
    if (titleTo !== titleFrom) {
      this.writes.wroteBundle(to);
      this.places.world.writeFile(
        join(to, BUNDLE_INFO),
        writeBundleInfo(before, type, { title: titleTo }),
      );
      this.context.rescanAround(to);
      this.context.refreshListed(to);
    }
    this.hooks.persist();
    const links = pins ? this.relinkOnMove.planRelink(pins, [[from, to]]) : null;
    return {
      path: to,
      from,
      ...(titleTo !== titleFrom
        ? {
            title: {
              ...(titleFrom !== undefined ? { from: titleFrom } : {}),
              ...(titleTo !== undefined ? { to: titleTo } : {}),
            },
          }
        : {}),
      ...(links ? { links: links.fixes, wiki: links.wiki } : {}),
    };
  }

  /**
   * Refuse a name that would make a folder a bundle: a folder does not become
   * one by its name (its insides would vanish from the tree), and a bundle is
   * made with its own New.
   */
  refuseBundleName(name: string, what: string): void {
    const type = bundleTypeOf(name);
    if (type)
      throw new SessionError(
        `"${name}" would make ${what} a ${type.label}: make a new ${type.label} instead`,
        400,
      );
  }

  /**
   * An empty document that a rename made JSON (the sidebar's "New document"
   * makes `Untitled.md`, which is then named `fresh.json`) starts as `{}`, as
   * `createDoc` would have made it, so its first Save is not refused for being
   * empty. A held, untouched copy follows; one with text of its own is left
   * alone, and so is any file that is not empty.
   */
  private seedJson(
    from: string,
    to: string,
  ): { doc: string; version: number; text: string } | null {
    if (docFormat(to) !== "json" || docFormat(from) === "json") return null;
    try {
      if (statSync(to).size !== 0) return null;
    } catch {
      return null;
    }
    const text = "{}\n";
    const d = this.core.m.docs.find((x) => x.original === to);
    if (d && this.documents.activeText(d) !== "") return null;
    this.writes.writeOwned(to, text, this.places.world);
    if (!d) return null;
    this.documents.edit(d.slug, d.active, text);
    d.originalHash = contentHash(text);
    d.outsideChanged = false;
    delete d.outsideHash;
    return { doc: d.slug, version: d.active, text };
  }

  /** The most text one import carries: a document, not a data dump. */
  static readonly IMPORT_MAX_BYTES = 8 * 1024 * 1024;

  /**
   * A dropped file: a copy of its text, written under a free name into the
   * workspace folder (or `into`: a set the drop landed on), then shown like any
   * other document. A drop never replaces a file already there.
   */
  importText(name: string, text: string, into?: string): { path: string } {
    const file = this.places.nameOrDie(name);
    if (!isDocName(file))
      throw new SessionError(
        `not a document the workspace opens (${docExtensions().join(" ")}): ${file}`,
        400,
        docExtensions(),
        "a folder cannot be dropped: add it with the file picker, or `add <folder>`",
      );
    if (Buffer.byteLength(text) > Structure.IMPORT_MAX_BYTES)
      throw new SessionError(
        `${file} is larger than ${Structure.IMPORT_MAX_BYTES / 1024 / 1024} MB: not imported`,
        400,
      );
    const dir = into ? this.places.destinationOrDie(into) : this.places.workspaceOrDie();
    const abs = join(dir, this.placing.freeName(dir, file, false));
    this.places.world.writeFile(abs, text, { flag: "wx" });
    this.placing.adoptNew(abs);
    this.hooks.persist();
    return { path: abs };
  }
}
