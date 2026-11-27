/**
 * Images coming in: a description started for an image (`describeImage`) and
 * the name it came in with (`m.importedAs`, `rememberImportName`), a dropped,
 * pasted or copied image written where it lands (`importImage`,
 * `importImageIntoBundle`, `copyImageIntoBundle`, `importImageBeside`), a
 * replacement staged and put in place (`replaceTargetOrDie`, `stageImage`,
 * `placeStaged`, `unstage`), the undo's check that a made thing is unchanged
 * (`unchangedOrDie`), and an image's description kept with it through a
 * rename or a move (`refuseLoneSidecar`, `carrySidecar`). Tier 5 of the
 * session parts (docs/architecture/workspace-session.md); it takes the core,
 * `places`, `media`, `placing`, the `context`, the `documents` and `trash`
 * (tier 4, for the image a replace sends to the Trash), and as a hook the
 * facade's `persist`, so a test that replaces `persist` on a session still
 * sees every write.
 */

import { closeSync, existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { bundleOf } from "../../lib/bundles.ts";
import {
  docFormat,
  EXTENSION_OF,
  IMAGE_EXTENSIONS,
  type ImageType,
  isHeicName,
  isImageName,
  isSvgName,
  SVG_REFUSED,
  sniffImage,
} from "../../lib/docFormat.ts";
import { type ImageSource, imageOfSidecar, sidecarOf, sidecarSkeleton } from "../../lib/sidecar.ts";
import { IMAGE_MAX_BYTES, openNoFollow, readAllFd, readHeadFd } from "../images";
import { relativeHref } from "../links";
import { findNode, isDocName, sidecarFile, toPosix } from "../tree";
import type { Context } from "./context.ts";
import type { Documents } from "./documents.ts";
import { SessionError } from "./errors.ts";
import { IMAGES_DIR, IMPORT_NAMES_MAX } from "./facts.ts";
import type { Media } from "./media.ts";
import { contentHash, randHex } from "./names.ts";
import { realOr, rootReal, treeHash } from "./paths.ts";
import type { Places } from "./places.ts";
import type { Placing } from "./placing.ts";
import type { State } from "./state.ts";
import type { Trash } from "./trash.ts";

export class ImageImport {
  constructor(
    private readonly core: State,
    private readonly places: Places,
    private readonly media: Media,
    private readonly placing: Placing,
    private readonly context: Context,
    private readonly documents: Documents,
    private readonly trash: Trash,
    private readonly hooks: { persist: () => void },
  ) {}

  /**
   * Refuse to rename or move an image's description on its own: it would stop
   * describing its image, which would keep its old name. The image is what to
   * rename or move, and its description goes with it.
   */
  refuseLoneSidecar(abs: string, act: "rename" | "move"): void {
    const image = imageOfSidecar(abs);
    if (image === null || sidecarFile(image) !== abs) return;
    throw new SessionError(
      `${this.places.display(abs)} is ${basename(image)}'s description: ${act} the image instead, and its description goes with it`,
      409,
    );
  }

  /**
   * Undo of `describe-image`: the description goes to the Trash only while its
   * file is still the skeleton that was written (by hash). One that has been
   * written into is refused, so undo never takes a description away.
   */
  unchangedOrDie(path: string, hash: string): void {
    // A bundle (a folder the act made whole, `bundle.create` or `duplicate`) is
    // judged by everything in it.
    let dir = false;
    try {
      dir = lstatSync(path).isDirectory();
    } catch {
      /* gone: said below */
    }
    let now: string | null = null;
    try {
      if (dir) now = treeHash(path);
      else if (lstatSync(path).isFile()) now = contentHash(readFileSync(path, "utf8"));
    } catch {
      now = null;
    }
    if (now === null)
      throw new SessionError(
        `${this.places.display(path)} is not where it was: what this would undo has moved or gone`,
        409,
      );
    if (now !== hash)
      throw new SessionError(
        `${this.places.display(path)} has been written into since it was ${dir ? "made" : "started"}, so undo leaves it: delete it from the sidebar if it should go`,
        409,
      );
    const held = this.core.m.docs.find(
      (d) => (d.original === path || d.original.startsWith(path + sep)) && !d.missing,
    );
    if (held && this.documents.isDirty(held))
      throw new SessionError(
        `${this.places.display(path)} has unsaved edits, so undo leaves it: delete it from the sidebar if it should go`,
        409,
      );
  }

  /**
   * Move an image's sidecar after the image has moved from `from` to `to`. If
   * the sidecar cannot move, the image goes back where it was, so the two are
   * never parted by a half-done move.
   */
  carrySidecar(from: string, to: string, sidecar: string, sidecarTo: string): void {
    try {
      this.places.world.rename(sidecar, sidecarTo);
    } catch (e) {
      try {
        this.places.world.rename(to, from);
      } catch {
        /* the refusal below still says what failed */
      }
      throw new SessionError(
        `cannot move ${this.places.display(sidecar)}, the description of ${basename(from)}, with it: ${(e as NodeJS.ErrnoException).code ?? String(e)}. Nothing was moved.`,
        409,
      );
    }
  }

  /**
   * Start a description for the image at `rawImage`: write its sidecar beside
   * it with the frontmatter an origin records (`type: image`, `source` and that
   * origin's fields, a web licence `unknown`), and show it. Refused when the
   * image is not shown, or when a sidecar is already there (it is edited as a
   * version, like any document).
   */
  describeImage(
    rawImage: string,
    source: ImageSource = "user",
  ): { path: string; image: string; hash: string } {
    if (!isAbsolute(rawImage))
      throw new SessionError(`"${rawImage}" is not a full path: start it with /`, 400);
    const abs = this.places.contextForm(resolve(rawImage));
    if (!isImageName(abs) || !this.media.imageNodeAt(abs))
      throw new SessionError(
        `${abs} is not an image shown in this session: add it, or its folder, first`,
        400,
      );
    const path = sidecarOf(abs);
    let taken = false;
    try {
      lstatSync(path);
      taken = true;
    } catch {
      /* free */
    }
    if (taken)
      throw new SessionError(
        `${this.places.display(abs)} already has a description, ${basename(path)}: change it with version-new --doc ${path}`,
        409,
      );
    let added = new Date();
    try {
      added = statSync(abs).mtime;
    } catch {
      /* today, then */
    }
    // A converted image's description records the name it came in with.
    const cameAs = this.core.m.importedAs?.[abs];
    const text = sidecarSkeleton(cameAs ?? basename(abs), source, added);
    this.places.world.writeFile(path, text, { flag: "wx" });
    if (cameAs !== undefined && this.core.m.importedAs) {
      delete this.core.m.importedAs[abs];
      if (Object.keys(this.core.m.importedAs).length === 0) delete this.core.m.importedAs;
    }
    if (!this.places.itemAt(path)) this.placing.adoptNew(path);
    this.hooks.persist();
    return { path, image: abs, hash: contentHash(text) };
  }

  /**
   * The name a dropped image is written under, or a refusal saying why it is
   * not brought in. SVG is refused (it can carry script); a HEIC photo becomes a
   * `.jpg` (the daemon converts it); anything else that is not a shown image
   * type is refused with the types that are.
   */
  imageNameIn(name: string): { name: string; heic: boolean; given: string } {
    const n = this.places.nameOrDie(name);
    if (isSvgName(n)) throw new SessionError(SVG_REFUSED, 400);
    if (isHeicName(n))
      return { name: n.replace(/\.(?:heic|heif)$/i, ".jpg"), heic: true, given: n };
    if (!isImageName(n))
      throw new SessionError(
        `${n} is not an image the workspace shows (${IMAGE_EXTENSIONS.join(" ")})`,
        400,
        [...IMAGE_EXTENSIONS],
      );
    return { name: n, heic: false, given: n };
  }

  /**
   * Remember the name an image brought in at `abs` came in with, when it was
   * written under another (converted to WebP, or from HEIC), so the
   * description `describeImage` starts records it as `original-name`; or
   * forget any name remembered for `abs` when it came in under its own. Kept
   * in the manifest, follows a rename or a move, and is let go once a
   * description has recorded it.
   */
  rememberImportName(abs: string, given: string): void {
    const at = this.places.contextForm(resolve(abs));
    const names = { ...(this.core.m.importedAs ?? {}) };
    delete names[at];
    if (given !== basename(at)) names[at] = given;
    const keys = Object.keys(names);
    // Bounded: a name nobody describes is dropped, oldest first.
    for (const k of keys.slice(0, Math.max(0, keys.length - IMPORT_NAMES_MAX))) delete names[k];
    if (Object.keys(names).length > 0) this.core.m.importedAs = names;
    else delete this.core.m.importedAs;
    this.hooks.persist();
  }

  /**
   * Where a dropped image lands: the set or folder it was dropped on, or, with
   * none (a drop on the context list), the workspace folder. In a set it shows
   * in the set's tree; in a workspace folder no set covers it becomes a listed
   * entry of its own, as a dropped document does. `destinationOrDie` admits
   * only a set, a folder in one, or the workspace, so nothing else is reached.
   */
  private imageDestinationOrDie(rawDir?: string): string {
    const dir = rawDir ? this.places.destinationOrDie(rawDir) : this.places.workspaceOrDie();
    const set = this.places.coveringEntry(dir);
    if (!set) {
      if (this.places.isWorkspace(dir)) return dir;
      throw new SessionError(
        this.core.hasHome
          ? `${this.places.display(dir)} is not a set, a folder in one, or the workspace: drop it on one of those`
          : `${this.places.display(dir)} is not a set or a folder in one: drop it on one of those`,
        400,
      );
    }
    // Not through a linked folder that leads out of the set: the file would land elsewhere.
    const real = realOr(dir);
    const root = rootReal(set);
    if (real !== root && !real.startsWith(root + sep))
      throw new SessionError(
        `${this.places.display(dir)} leads outside ${set.label} through a link: drop it on a folder that is really in the set`,
        400,
      );
    return dir;
  }

  /** The checks every incoming image's bytes pass, after any conversion. */
  private imageBytesOrDie(name: string, bytes: Uint8Array): void {
    if (bytes.byteLength > IMAGE_MAX_BYTES)
      throw new SessionError(
        `${name} is larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB: not brought in`,
        400,
      );
    if (!sniffImage(bytes.subarray(0, 32)))
      throw new SessionError(
        `${name} is not a PNG, JPEG, WebP, GIF or AVIF image inside, whatever its name says: not brought in`,
        400,
      );
  }

  /**
   * A dropped image: its bytes written as a plain file into `dir` (or the
   * workspace). Never over a file already there: with `onTaken: "ask"` a taken
   * name is refused with the choices `replace` and `keep-both`, for the surface
   * to put to the human; `keep-both` writes it under a free name. Replacing is
   * the daemon's (`replaceTargetOrDie`), since it needs the Trash.
   */
  importImage(
    name: string,
    bytes: Uint8Array,
    opts: { dir?: string; onTaken: "ask" | "keep-both" },
  ): { path: string } {
    this.imageBytesOrDie(name, bytes);
    const dir = this.imageDestinationOrDie(opts.dir);
    let file = name;
    if (existsSync(join(dir, file))) {
      if (opts.onTaken === "ask")
        throw new SessionError(
          `${file} is already in ${this.places.display(dir)}`,
          409,
          ["replace", "keep-both"],
          "replace it (the old file goes to the Trash), or keep both under a new name",
        );
      file = this.placing.freeImageName(dir, file);
    } else if (existsSync(sidecarOf(join(dir, file)))) {
      // Only a description is there, its image gone: the new image takes a
      // name of its own rather than that description.
      file = this.placing.freeImageName(dir, file);
    }
    const abs = join(dir, file);
    this.places.world.writeFile(abs, bytes, { flag: "wx" });
    this.placing.adoptNew(abs);
    this.hooks.persist();
    return { path: abs };
  }

  /**
   * ⛔ A bundle a set shows, for writing into its own folder (a board's
   * `assets/`): its folder's path exactly, a bundle node in a mirrored set's
   * tree, really inside that set, and an `assets/` that is a plain folder (or
   * not there yet), never a link. Anything else is refused before a byte is
   * written. A listed bundle is refused: its entry admits the folder alone.
   */
  private bundleAssetsOrDie(rawBundle: string): { bundle: string; assets: string } {
    if (!rawBundle || !isAbsolute(rawBundle))
      throw new SessionError(`"${rawBundle}" is not a full path: start it with /`, 400);
    const abs = this.places.contextForm(resolve(rawBundle));
    const b = bundleOf(abs);
    if (!b || b.root !== abs || b.inner !== "")
      throw new SessionError(`${this.places.display(abs)} is not a bundle's folder`, 400);
    const entry = this.core.m.context.find(
      (e) =>
        e.membership === "mirrored" &&
        abs.startsWith(e.root + sep) &&
        findNode(e.nodes, toPosix(relative(e.root, abs)))?.kind === "bundle",
    );
    if (!entry)
      throw new SessionError(`${this.places.display(abs)} is not a bundle a set shows`, 404);
    this.places.realInsideOrDie(abs, entry, "not written into");
    this.places.notOwnPlaceOrDie(abs);
    const assets = join(abs, "assets");
    let st: ReturnType<typeof lstatSync> | null = null;
    try {
      st = lstatSync(assets);
    } catch {
      /* not there yet: made below */
    }
    if (st && !st.isDirectory())
      throw new SessionError(
        `${this.places.display(assets)} is not a plain folder: not written into`,
        400,
      );
    if (!st) this.places.world.mkdir(assets);
    return { bundle: abs, assets };
  }

  /**
   * An image dropped on a bundle's view (a board): its bytes, already
   * brought in as any dropped image is (the image settings, the metadata
   * strip), written into the bundle's `assets/` under a free name. Never a
   * question: the human is placing a card. Returns the file and the path a
   * card writes for it (`./assets/…`). A paste's extension is the bytes'
   * (the surface guessed it from the clipboard's type), as for a paste into a
   * document (`importImageBeside`); a drop keeps its own name.
   */
  importImageIntoBundle(
    rawBundle: string,
    name: string,
    bytes: Uint8Array,
    how: "paste" | "drop" = "drop",
  ): { path: string; card: string } {
    this.imageBytesOrDie(name, bytes);
    const { assets } = this.bundleAssetsOrDie(rawBundle);
    let given = basename(name);
    if (how === "paste") {
      const type = sniffImage(bytes.subarray(0, 32)) as ImageType;
      given = `${given.slice(0, given.length - extname(given).length)}${EXTENSION_OF[type]}`;
    }
    // A free name counts a description left without its image, so a new
    // image never takes over an orphaned sidecar.
    const file = this.placing.freeImageName(assets, given);
    const abs = join(assets, file);
    this.places.world.writeFile(abs, bytes, { flag: "wx" });
    return { path: abs, card: `./assets/${file}` };
  }

  /**
   * An image the tree shows, copied into a bundle's `assets/` (a board that
   * keeps its own copy), with its description: a sidecar beside the image
   * comes along beside the copy. The bytes are the shown file's, read through
   * the file route's guard, so only an image the session shows is copied.
   */
  copyImageIntoBundle(
    rawImage: string,
    rawBundle: string,
  ): { path: string; card: string; sidecar?: string } {
    const f = this.media.imageFile(rawImage);
    let bytes: Uint8Array;
    try {
      bytes = readAllFd(f.fd, f.size);
    } finally {
      closeSync(f.fd);
    }
    const { assets } = this.bundleAssetsOrDie(rawBundle);
    if (f.abs.startsWith(assets + sep))
      throw new SessionError(`${basename(f.abs)} is already this board's own`, 400);
    const file = this.placing.freeImageName(assets, basename(f.abs));
    const abs = join(assets, file);
    this.places.world.writeFile(abs, bytes, { flag: "wx" });
    const from = sidecarOf(f.abs);
    const to = sidecarOf(abs);
    let sidecar: string | undefined;
    try {
      if (lstatSync(from).isFile() && !existsSync(to)) {
        this.places.world.writeFile(to, readFileSync(from), { flag: "wx" });
        sidecar = to;
      }
    } catch {
      /* no description to bring */
    }
    return { path: abs, card: `./assets/${file}`, ...(sidecar ? { sidecar } : {}) };
  }

  /**
   * An image pasted or dropped into a markdown document's editor
   * (kit-image-paste): written into the `images/` folder beside the document,
   * made if it is not there, under a free name (never a question: the human is
   * typing, and a dialog would stop them). A paste's name is the date the
   * surface gave it, with the extension of the type its bytes say; a drop keeps
   * its own. Returns the image and the path to write in the embed, relative to
   * the document as the link picker writes it.
   *
   * Where `images/` may be is where any dropped image may land: in the set the
   * document is in, or, for a loose document directly in the workspace folder,
   * in the workspace folder, where each image becomes a listed entry of its own
   * as a loose image dropped on the list does (the file routes serve only what
   * the context shows, so an unlisted file could not be drawn). A document
   * anywhere else is refused: there is no folder of the session's to write in.
   */
  importImageBeside(
    rawDoc: string,
    name: string,
    bytes: Uint8Array,
    how: "paste" | "drop",
  ): { path: string; doc: string; href: string } {
    const doc = this.places.contextForm(resolve(rawDoc));
    const item = this.places.itemOrDie(doc);
    if (item.dir || docFormat(doc) !== "markdown" || !isDocName(doc))
      throw new SessionError(
        `${this.places.display(doc)} is not a markdown document to embed in`,
        400,
      );
    this.imageBytesOrDie(name, bytes);
    let file = name;
    if (how === "paste") {
      // The surface guessed the extension from the clipboard's type; the bytes decide.
      const type = sniffImage(bytes.subarray(0, 32)) as ImageType;
      file = `${file.slice(0, file.length - extname(file).length)}${EXTENSION_OF[type]}`;
    }
    const dir = this.imagesDirBeside(doc);
    file = this.placing.freeImageName(dir, file);
    const abs = join(dir, file);
    this.places.world.writeFile(abs, bytes, { flag: "wx" });
    const set = this.places.coveringEntry(abs);
    if (set) this.context.rescan(set.id);
    else this.placing.adoptNew(abs);
    this.hooks.persist();
    return { path: abs, doc, href: relativeHref(doc, abs) };
  }

  /**
   * The `images/` folder beside a document, ready to write into: made when it
   * is not there, and refused when something else holds the name (a file, or a
   * link leading out of the set). See `importImageBeside` for where it may be.
   */
  private imagesDirBeside(doc: string): string {
    const docDir = dirname(doc);
    this.places.notOwnPlaceOrDie(docDir);
    const dir = join(docDir, IMAGES_DIR);
    const set = this.places.coveringEntry(docDir);
    if (!set && !this.places.isWorkspace(docDir))
      throw new SessionError(
        `${this.places.display(doc)} is not in a set${this.core.hasHome ? " or in the workspace folder" : ""}, so an image has nowhere of the session's to go beside it: move the document into one first`,
        400,
      );
    // Before anything is made: the document's folder must really be in the set
    // (a linked folder leading out of it is refused), so nothing is ever
    // created outside the set, even on the way to a refusal.
    if (set) {
      const real = realOr(docDir);
      const root = rootReal(set);
      if (real !== root && !real.startsWith(root + sep))
        throw new SessionError(
          `${this.places.display(docDir)} leads outside ${set.label} through a link: an image cannot go beside ${basename(doc)}`,
          400,
        );
    }
    let st: ReturnType<typeof lstatSync> | null = null;
    try {
      st = lstatSync(dir);
    } catch {
      /* not there yet */
    }
    let made = false;
    if (st === null) {
      this.places.world.mkdir(dir);
      made = true;
      if (set) this.context.rescan(set.id);
    } else if (!st.isDirectory() && !(set && st.isSymbolicLink()))
      throw new SessionError(
        `${this.places.display(dir)} is already there and is not a folder: rename it to bring images in beside ${basename(doc)}`,
        409,
      );
    if (!set) return dir;
    // In a set: a folder the tree shows, really inside the set (a link out is
    // refused). One made outside since the last scan is read in first. A
    // folder this call made is taken away again when it is refused.
    try {
      try {
        return this.imageDestinationOrDie(dir);
      } catch {
        this.context.rescan(set.id);
        return this.imageDestinationOrDie(dir);
      }
    } catch (e) {
      if (made) {
        try {
          this.places.world.rmdir(dir);
        } catch {
          /* not empty, or gone: leave it */
        }
        this.context.rescan(set.id);
      }
      throw e;
    }
  }

  /**
   * The image a replacing drop of `name` into `dir` would send to the Trash: an
   * image the tree shows there (in a set, or a loose image's own entry), which
   * `trashPreview` lets go; or, in a workspace folder no set covers, a plain
   * image file directly in it that the context no longer shows (a loose image
   * removed from the list). Refuses anything else, so a replace can never reach
   * a document, a folder, a link, or a file outside the set or the workspace.
   */
  replaceTargetOrDie(name: string, rawDir?: string): string {
    const dir = this.imageDestinationOrDie(rawDir);
    const abs = join(dir, name);
    if (!this.media.imageNodeAt(abs)) {
      if (!this.places.coveringEntry(dir) && !this.places.itemAt(abs) && isImageName(abs)) {
        let st: ReturnType<typeof lstatSync> | null = null;
        try {
          st = lstatSync(abs);
        } catch {
          /* gone */
        }
        // A plain file that really is an image inside, sniffed from a
        // descriptor opened without following a link: nothing else goes to the Trash.
        if (st?.isFile() && realOr(abs) === join(realOr(dir), name)) {
          const fd = openNoFollow(abs);
          if (fd !== null) {
            let type: ImageType | null = null;
            try {
              type = sniffImage(readHeadFd(fd));
            } finally {
              closeSync(fd);
            }
            if (type) return abs;
          }
        }
      }
      throw new SessionError(
        `${this.places.display(abs)} is not an image shown here to replace`,
        404,
      );
    }
    const pre = this.trash.trashPreview(abs);
    if (pre.dir || pre.link)
      throw new SessionError(`${pre.shown} is not a plain image file to replace`, 409);
    return pre.path;
  }

  /**
   * The new bytes of a replacement, written beside `target` under a dotted name
   * (which the tree does not show), to be put in place once the old file is in
   * the Trash. Returns the staged path.
   */
  stageImage(target: string, name: string, bytes: Uint8Array): string {
    this.imageBytesOrDie(name, bytes);
    this.places.notOwnPlaceOrDie(dirname(target));
    const staged = join(dirname(target), `.${basename(target)}.incoming-${randHex(4)}`);
    this.places.world.writeFile(staged, bytes, { flag: "wx" });
    return staged;
  }

  /** Put a staged replacement in place of `target`, whose old file is now in the Trash. */
  placeStaged(staged: string, target: string): { path: string } {
    this.placing.refuseExisting(target);
    this.places.world.rename(staged, target);
    // A loose image's entry is still there (only the file went to the Trash); one
    // the context no longer showed is given an entry again, as a new drop would be.
    if (this.places.itemAt(target)) this.context.rescanAround(target);
    else this.placing.adoptNew(target);
    this.hooks.persist();
    return { path: target };
  }

  /** Drop a staged replacement that will not be used. */
  unstage(staged: string): void {
    try {
      this.places.world.unlink(staged);
    } catch {
      /* already gone, or refused: nothing removed */
    }
  }
}
