/**
 * THE DAEMON'S IMAGES COMING IN: every image from outside as it will be
 * written (`incoming`, with the last import kept a little while so the same
 * bytes are not encoded twice), a dropped image (`imageIn`), an image pasted
 * or dropped into a board (`imageIntoBundle`) or a document in the editor
 * (`imageBeside`), whose arrivals are told to the agent once they settle, and
 * the shared act of adding paths to the context (`addPaths`). `boot()`
 * (`../server.ts`) builds it after the Trash, where its code ran. Tier 4 of
 * the daemon parts (docs/architecture/workspace-session.md): it takes the
 * kernel, the views' `announce`, the prefs, watching and the Trash, one way.
 * The arrivals' settle timers are its own, cleared by `stop()` where `close`
 * cleared them.
 */

import { basename, dirname, extname, relative, sep } from "node:path";
import { EXTENSION_OF, sniffImage } from "../../lib/docFormat.ts";
import { readImageImportSettings } from "../../lib/imageImport.ts";
import type { History } from "../history";
import { IMAGE_MAX_BYTES, type ImportedBytes, imageDecodes, optimiseImport } from "../images";
import { SessionError, type WorkspaceSession } from "../session";
import type { DaemonCore } from "./core.ts";
import type { DaemonPrefs } from "./prefs.ts";
import { IMAGE_ARRIVAL_SETTLE_MS, ImageTakenError, messageOf } from "./rules.ts";
import type { DaemonTrash } from "./trash.ts";
import type { WorkspaceDaemonOptions } from "./types.ts";
import type { DaemonViews } from "./views.ts";
import type { DaemonWatching } from "./watching.ts";

/** What the images coming in are handed: the kernel, `boot()`'s values, the views' `announce`, the prefs, watching and the Trash. */
export type ImagesInNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "imageArrivalMs">;
  /** The context's undo history (`boot()`'s). */
  history: History;
  announce: DaemonViews["announce"];
  readPrefs: DaemonPrefs["readPrefs"];
  syncWatchers: DaemonWatching["syncWatchers"];
  trash: Pick<DaemonTrash, "trashFn" | "trashing" | "markTrashing" | "markTrashDone">;
};

/** The images coming in part `boot()` builds. */
export type DaemonImagesIn = ReturnType<typeof createImagesIn>;

export function createImagesIn(n: ImagesInNeeds) {
  const { core, session, opts, history, announce, readPrefs, syncWatchers, trash } = n;
  const { emit, broadcastState } = core;
  const { trashFn } = trash;

  // --- images brought in from outside (the human's drop) ---------------------
  /**
   * Bytes that sniff as an image and stop before their format's end (cut
   * short in transit) are refused rather than written, whether or not they
   * decode. What does not sniff as an image is left to the session's own
   * check, which says so in its words.
   */
  const decodesOrDie = async (raw: string, bytes: Uint8Array): Promise<void> => {
    if (sniffImage(bytes.subarray(0, 32)) && !(await imageDecodes(bytes)))
      throw new SessionError(
        `${raw} is cut short: it stops before its format's end (cut short in transit): not brought in`,
        400,
      );
  };

  /**
   * An image from outside as it will be written: its name, and its bytes
   * after the app's image import settings (`optimiseImport`: WebP, quality, a
   * longest side; a HEIC photo always converted), checked to decode. The
   * one path every drop and paste goes through. A re-encoded image takes the
   * extension of what it now is and keeps its stem; `given` is the name it
   * came in with, which its description will record.
   */
  let lastImport: { key: string; at: number; r: ImportedBytes } | null = null;
  const incoming = async (
    raw: string,
    bytes: Uint8Array,
  ): Promise<{
    name: string;
    given: string;
    body: Uint8Array;
    done?: string;
    left?: string;
    already?: true;
    stripped?: string;
    metaKept?: string;
  }> => {
    const { name, heic, given } = session.imageImport.imageNameIn(raw);
    if (bytes.byteLength > IMAGE_MAX_BYTES)
      throw new SessionError(
        `${raw} is larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB: not brought in`,
        400,
      );
    let r: ImportedBytes;
    try {
      const settings = readImageImportSettings(readPrefs());
      // The same bytes sent again (the human's answer to a taken name) are
      // not encoded twice: the last result is kept a little while.
      const key = `${Bun.hash(bytes)}:${bytes.byteLength}:${heic}:${JSON.stringify(settings)}`;
      const hit =
        lastImport && lastImport.key === key && performance.now() - lastImport.at < 120_000
          ? lastImport.r
          : null;
      r = hit ?? (await optimiseImport(bytes, settings, { heic }));
      lastImport = { key, at: performance.now(), r };
    } catch (e) {
      throw new SessionError(`${raw} was not brought in: ${messageOf(e)}`, 400);
    }
    await decodesOrDie(raw, r.bytes);
    let file = name;
    // `.jpeg` stays `.jpeg`: the name already says JPEG.
    if (r.done && r.type && !(r.type === "image/jpeg" && /\.jpe?g$/i.test(name)))
      file = `${name.slice(0, name.length - extname(name).length)}${EXTENSION_OF[r.type]}`;
    return {
      name: file,
      given,
      body: r.bytes,
      ...(r.done ? { done: r.done } : {}),
      ...(r.left ? { left: r.left } : {}),
      ...(r.already ? { already: true as const } : {}),
      ...(r.stripped ? { stripped: r.stripped } : {}),
      ...(r.metaKept ? { metaKept: r.metaKept } : {}),
    };
  };
  type Came = {
    done?: string;
    left?: string;
    already?: true;
    stripped?: string;
    metaKept?: string;
  };
  /** What became of its metadata, in words, when anything is to be said. */
  const metaOf = (i: Came) => i.stripped ?? i.metaKept;
  /** What became of an incoming image, as the chat line ends: ", converted …" or ", as it came: …". */
  const howItCame = (i: Came) => {
    const how = i.done ? `, ${i.done}` : i.left ? `, as it came: ${i.left}` : "";
    const meta = metaOf(i);
    return meta ? `${how}${how ? ";" : ","} ${meta}` : how;
  };
  /** The same for the surface to show: what was done, or why it was left. */
  const noteOf = (i: Came) => {
    const how = i.done ?? (i.left ? `kept as it came: ${i.left}` : undefined);
    const meta = metaOf(i);
    return how && meta ? `${how}; ${meta}` : (how ?? meta);
  };
  /**
   * What the answer to the surface says of it: `converted`, or `kept` when
   * the settings would have converted it and could not or should not (not
   * when it already was what they ask for), and the note in words.
   */
  const toldOf = (i: Came) => {
    const note = noteOf(i);
    return {
      ...(i.done ? { converted: true as const } : {}),
      ...(i.left && !i.already ? { kept: true as const } : {}),
      ...(note ? { note } : {}),
    };
  };

  /**
   * One dropped image, from `POST /fs/image`: written as a plain file, or put
   * in place of the image of the same name, whose old file goes to the Trash.
   * Written as the image import settings say (`incoming`); a HEIC photo is
   * converted on the way in. Never the agent's: it has files of its own to
   * write with.
   */
  const imageIn = async (
    raw: string,
    bytes: Uint8Array,
    opts: { dir?: string; onTaken: "ask" | "keep-both" | "replace" },
  ): Promise<{
    path: string;
    replaced?: true;
    converted?: true;
    kept?: true;
    note?: string;
    sidecarKept?: true;
  }> => {
    const i = await incoming(raw, bytes);
    const body = i.body;
    const how = howItCame(i);
    const told = toldOf(i);
    if (opts.onTaken !== "replace") {
      let r: { path: string };
      try {
        r = session.imageImport.importImage(i.name, body, { dir: opts.dir, onTaken: opts.onTaken });
      } catch (e) {
        // The question names the file that would be written (`photo.webp`
        // for a converted `photo.jpg`): that is what is taken, and replaced.
        if (e instanceof SessionError && e.status === 409 && e.choices?.includes("replace"))
          throw new ImageTakenError(e, i.name);
        throw e;
      }
      session.imageImport.rememberImportName(r.path, i.given);
      syncWatchers();
      history.did({
        label: `copied in ${basename(r.path)}`,
        inverse: { kind: "delete", path: r.path, dir: false },
      });
      announce(`You copied ${raw} in as ${session.places.display(r.path)}${how}.`, {
        fact: "image.import",
        by: "human",
        path: r.path,
      });
      return { path: r.path, ...told };
    }
    const name = i.name;
    // Replace: the new bytes are staged beside the old file first, so a
    // failure at any step leaves the old one where it was.
    const target = session.imageImport.replaceTargetOrDie(name, opts.dir);
    if (trash.trashing()) throw new SessionError("a move to the Trash is already running", 409);
    const staged = session.imageImport.stageImage(target, name, body);
    trash.markTrashing();
    try {
      await trashFn(target);
    } catch (e) {
      session.imageImport.unstage(staged);
      throw e instanceof SessionError ? e : new SessionError(messageOf(e), 409);
    } finally {
      trash.markTrashDone();
    }
    try {
      session.imageImport.placeStaged(staged, target);
    } catch (e) {
      session.imageImport.unstage(staged);
      throw e;
    }
    session.imageImport.rememberImportName(target, i.given);
    syncWatchers();
    // Its description is kept: it may still say what the new image shows (a
    // retouched photo, a re-export), and only someone looking can tell.
    const sidecar = session.sidecars.sidecarFileOf(target);
    const kept = sidecar
      ? ` Its description, ${session.places.display(sidecar)}, was kept: check that it still fits.`
      : "";
    announce(
      `You replaced ${session.places.display(target)} with ${raw}${how}; the old file is in the Trash.${kept}`,
      {
        fact: "image.replace",
        by: "human",
        path: target,
        ...(sidecar ? { sidecar, sidecarKept: true } : {}),
      },
    );
    return {
      path: target,
      replaced: true,
      ...told,
      ...(sidecar ? { sidecarKept: true as const } : {}),
    };
  };

  /**
   * Images that arrived in a document's editor (`POST /fs/image?doc=`), told
   * to the agent once they settle: one `image.pasted` fact per document and
   * burst, naming the document and every image, so the agent can offer to
   * describe and name them before anything else links to them. A fact on the
   * log only, never a chat line: the human already sees the embed.
   */
  const arrivals = new Map<
    string,
    {
      images: string[];
      /** What the import settings did to each image, or why they left it, by path. */
      notes: Record<string, string>;
      how: Set<"paste" | "drop">;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  const tellArrival = (doc: string) => {
    const a = arrivals.get(doc);
    arrivals.delete(doc);
    if (!a || core.closed()) return;
    const how = a.how.size > 1 ? "both" : a.how.has("drop") ? "drop" : "paste";
    const what = a.images.length === 1 ? "An image" : `${a.images.length} images`;
    const verb = { paste: "pasted", drop: "dropped", both: "pasted and dropped" }[how];
    // Each image as the embed names it, from the document's own folder
    // (`images/w.png`), whatever entry lists it, with what the import settings did.
    const shown = a.images.map((p) => {
      const rel = relative(dirname(doc), p).split(sep).join("/");
      return a.notes[p] ? `${rel} (${a.notes[p]})` : rel;
    });
    emit("system", {
      fact: "image.pasted",
      by: "human",
      doc,
      images: a.images,
      how,
      ...(Object.keys(a.notes).length > 0 ? { notes: a.notes } : {}),
      text: `${what} ${verb} into ${session.places.display(doc)}: ${shown.join(", ")}.`,
    });
  };
  /**
   * One image pasted or dropped into a markdown document in the editor:
   * written to the `images/` folder beside it under a free name, and never
   * put in the undo history (`Undo` in the editor takes the embed back and
   * leaves the file, which the link check then lists as embedded nowhere).
   */
  /** An image dropped on a bundle's own view (a board): into its `assets/`, never asked about. */
  const imageIntoBundle = async (
    bundle: string,
    raw: string,
    bytes: Uint8Array,
    how: "paste" | "drop",
  ): Promise<{ path: string; card: string; converted?: true; kept?: true; note?: string }> => {
    const i = await incoming(raw, bytes);
    const r = session.imageImport.importImageIntoBundle(bundle, i.name, i.body, how);
    session.imageImport.rememberImportName(r.path, i.given);
    announce(`You copied ${raw} into ${session.places.display(bundle)}${howItCame(i)}.`, {
      fact: "image.import",
      by: "human",
      path: r.path,
    });
    return { ...r, ...toldOf(i) };
  };

  const imageBeside = async (
    doc: string,
    raw: string,
    bytes: Uint8Array,
    how: "paste" | "drop",
  ): Promise<{ path: string; href: string; converted?: true; kept?: true; note?: string }> => {
    const i = await incoming(raw, bytes);
    const r = session.imageImport.importImageBeside(doc, i.name, i.body, how);
    // A paste's name is the surface's dated one, not the user's: nothing to keep.
    if (how === "drop") session.imageImport.rememberImportName(r.path, i.given);
    syncWatchers();
    broadcastState();
    const a = arrivals.get(r.doc) ?? {
      images: [],
      notes: {},
      how: new Set<"paste" | "drop">(),
    };
    if (a.timer) clearTimeout(a.timer);
    a.images.push(r.path);
    const note = noteOf(i);
    if (note) a.notes[r.path] = note;
    a.how.add(how);
    a.timer = setTimeout(() => tellArrival(r.doc), opts.imageArrivalMs ?? IMAGE_ARRIVAL_SETTLE_MS);
    arrivals.set(r.doc, a);
    return {
      path: r.path,
      href: r.href,
      ...toldOf(i),
    };
  };

  // --- shared acts (surface and agent reach the same code) -------------------
  const addPaths = (paths: string[]) => {
    // A refusal part-way (a set that would hold the workspace) keeps what was
    // added before it, and the watchers and the surface still learn of those.
    try {
      return paths.map((p) => session.contextPart.addContext(p));
    } finally {
      syncWatchers();
      broadcastState();
    }
  };

  return {
    imageIn,
    imageIntoBundle,
    imageBeside,
    addPaths,
    /** The arrivals not yet told: their settle timers cleared and the arrivals dropped, where `close` did it. */
    stop: () => {
      for (const a of arrivals.values()) if (a.timer) clearTimeout(a.timer);
      arrivals.clear();
    },
  };
}
