// WHAT IS DROPPED INTO THE CENTRE PANE'S TEXT: images pasted or dropped, rows
// dragged in from the sidebar, and the rendered view's hint that images go in
// the raw view. A hook of `DocumentPane`'s, called where this section sat in
// it. It holds no state and no effect: each act goes through the daemon, the
// editor's handle and the workspace's notices.

import type { RefObject } from "react";
import { carriesRows, readRowDrag } from "../context/rowDrag.ts";
import type { Workspace } from "../context/workspace.ts";
import type { DroppedLink } from "../workspace/protocol";
import type { EditorHandle, ImageArrival, RowArrival } from "./DocumentView.tsx";
import {
  clipboardImages,
  droppedEmbed,
  embedFor,
  embedsText,
  isImageLike,
  pastedImageName,
} from "./imagePaste.ts";

export function useDocumentDrops({
  w,
  daemon,
  doc,
  isJson,
  editorHandle,
  canLink,
}: {
  w: Pick<Workspace, "announce">;
  daemon: Pick<Workspace["daemon"], "request" | "importImage" | "connection">;
  doc: Workspace["openDoc"];
  isJson: boolean;
  editorHandle: RefObject<EditorHandle | null>;
  canLink: boolean;
}) {
  const { request } = daemon;
  // ── images pasted or dropped in (kit-image-paste) ────────────────────────
  // Each file is sent to the daemon, which writes it into `images/` beside the
  // document and answers with the path to embed. The embeds then go in at the
  // tracked range as ONE edit through the editor, so one Undo takes them all
  // back; the files stay, and the link check lists any nothing links to or embeds. A
  // refusal (too large, SVG, not an image inside) is a quiet notice, and no
  // embed is written for it.
  const { importImage } = daemon;
  const takeImages = (r: ImageArrival) => {
    if (!doc || isJson || daemon.connection === "ended") {
      r.track.release();
      return;
    }
    const docPath = doc.original;
    const at = new Date();
    void (async () => {
      const embeds: string[] = [];
      const refused: string[] = [];
      /** Images the import settings would have converted, but left as they came, and why. */
      const left: string[] = [];
      for (const f of r.files) {
        const name = r.how === "paste" ? pastedImageName(at, f.type) : f.name;
        const got = await importImage(f, { doc: docPath, how: r.how, name });
        if (got.ok && got.href) {
          embeds.push(embedFor(got.path, got.href));
          if (got.kept && got.note)
            left.push(`${r.how === "paste" ? "The pasted image" : f.name} was ${got.note}.`);
        } else
          refused.push(
            `${r.how === "paste" ? "The pasted image" : f.name} was not added: ${got.ok ? "the workspace gave no path for it" : got.error}`,
          );
      }
      const range = r.track.range();
      r.track.release();
      if (embeds.length > 0) {
        const ed = editorHandle.current;
        const insert = embedsText(embeds);
        // The selection a paste replaces must still be there; when it is not,
        // the embeds go in after where it was, replacing nothing.
        const ok =
          !!ed &&
          !!range &&
          (ed.replaceRange(range.from, range.to, insert, { at: range.from, text: r.quote }) ||
            ed.replaceRange(range.to, range.to, insert));
        if (!ok)
          w.announce(
            embeds.length === 1 ? "Image saved, not embedded" : "Images saved, not embedded",
            "The editor closed while they were sent. They are in the images folder beside the document; embed them from the link picker.",
          );
      }
      if (refused.length > 0)
        w.announce(
          refused.length === r.files.length
            ? r.files.length === 1
              ? "Image not added"
              : "Images not added"
            : "Some images not added",
          refused.join(" "),
        );
      if (left.length > 0)
        w.announce(
          left.length === 1 ? "Image not converted" : "Images not converted",
          left.join(" "),
        );
    })();
  };
  // ── rows dragged in from the sidebar (kit-tree-drag-into-document) ────────
  // The daemon says what each row writes: an image in reach is embedded,
  // relative to the document, its sidecar title as the alt; one in another
  // part of the context is refused in words. Nothing is copied or moved. The
  // embeds go in at the drop point as ONE edit, so one Undo takes them back.
  // A document row writes a link to it, its title as the text (the user's
  // choice, 2026-10-06), by the same rules. A folder or a set writes nothing.
  const takeRows = (r: RowArrival) => {
    const paths = r.rows
      .filter((row) => row.kind === "image" || row.kind === "document")
      .map((row) => row.path);
    if (!doc || isJson || daemon.connection === "ended" || paths.length === 0) {
      r.track.release();
      return;
    }
    const onlyImages = r.rows.every((row) => row.kind !== "document");
    const notEmbedded = (n: number) =>
      onlyImages ? (n === 1 ? "Image not embedded" : "Images not embedded") : "Not inserted";
    request({ op: "link.drop", doc: doc.slug, paths })
      .then((frame) => {
        const { links } = frame as unknown as { links: DroppedLink[] };
        const range = r.track.range();
        r.track.release();
        const embeds: string[] = [];
        const refused: string[] = [];
        for (const l of links) {
          if ("refused" in l) refused.push(l.refused);
          else embeds.push(droppedEmbed(l));
        }
        if (embeds.length > 0) {
          const ed = editorHandle.current;
          if (!ed || !range || !ed.replaceRange(range.from, range.to, embedsText(embeds)))
            w.announce(
              notEmbedded(embeds.length),
              onlyImages
                ? "The editor closed before the embed could go in. Drop the image again."
                : "The editor closed before the text could go in. Drop it again.",
            );
        }
        if (refused.length > 0) w.announce(notEmbedded(refused.length), refused.join(" "));
      })
      .catch((e: unknown) => {
        r.track.release();
        w.announce(notEmbedded(paths.length), e instanceof Error ? e.message : String(e));
      });
  };
  /**
   * An image pasted or dropped on the rendered view: refused with a hint. It is
   * for reading, and pastes no text either; the caret that says where an embed
   * goes is the raw editor's. Taking the drop also keeps the browser from
   * leaving the app to show the file.
   */
  const hintRaw = () =>
    w.announce(
      "Paste images in the raw view",
      "The rendered view is for reading. Put the caret in the raw text (Raw, or the left half of Split) where the image belongs, and paste or drop it there.",
    );
  const renderedImageEvents = canLink
    ? {
        onPaste: (e: React.ClipboardEvent) => {
          if (clipboardImages(e.clipboardData).length === 0) return;
          e.preventDefault();
          hintRaw();
        },
        onDragOver: (e: React.DragEvent) => {
          if (Array.from(e.dataTransfer.types).includes("Files") || carriesRows(e.dataTransfer))
            e.preventDefault();
        },
        onDrop: (e: React.DragEvent) => {
          // An image row from the sidebar is hinted at as a dropped image file is.
          if (carriesRows(e.dataTransfer)) {
            e.preventDefault();
            if (readRowDrag(e.dataTransfer)?.some((r) => r.kind === "image")) hintRaw();
            return;
          }
          if (!Array.from(e.dataTransfer.types).includes("Files")) return;
          e.preventDefault();
          if (Array.from(e.dataTransfer.files).some(isImageLike)) hintRaw();
        },
      }
    : {};
  return { takeImages, takeRows, renderedImageEvents };
}
