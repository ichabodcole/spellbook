// AN APP'S OFFER OF TEXT FOR THE TOP of the document (`textOffer`): asking the
// app for it, and taking it. A hook of `DocumentPane`'s, called where this
// section sat in it, so the hooks keep their order: the `taking` state, then
// the ref the answer is checked against. Ours; Story Studio has no offer.
//
// Whether the raw editor is mounted stays the pane's, since the link section
// and the drops read it too. The text offer writes the way the rendered view's
// links do, so it takes the link section's `shownBefore` and `replay`.

import { type RefObject, useRef, useState } from "react";
import type { Workspace } from "../context/workspace.ts";
import type { DocumentPaneSlots, TextOffer } from "./DocumentPane.tsx";
import type { EditorHandle } from "./DocumentView.tsx";
import { applyChanges, type TextChange } from "./text.ts";

export function useTextOffer({
  w,
  daemon,
  doc,
  editorMounted,
  textOffer,
  editorHandle,
  shownBefore,
  replay,
  isJson,
  appActive,
  shown,
}: {
  w: Pick<Workspace, "announce">;
  daemon: Pick<Workspace["daemon"], "writeText" | "flushText">;
  doc: Workspace["openDoc"];
  editorMounted: boolean;
  textOffer: DocumentPaneSlots["textOffer"];
  editorHandle: RefObject<EditorHandle | null>;
  /** The text on screen before the last change (`useLinkWriting.ts`). */
  shownBefore: RefObject<string | undefined>;
  /** The edits the raw editor replays when it mounts (`useLinkWriting.ts`). */
  replay: RefObject<{ slug: string; base: string; changes: TextChange[] } | null>;
  isJson: boolean;
  /** The app's own view is showing: nothing is offered. */
  appActive: boolean;
  shown: string | undefined;
}) {
  const { writeText, flushText } = daemon;
  // Taken, the text goes in as the human's own edit: through the editor when
  // it is mounted (one undo step, the caret after it), otherwise through
  // `writeText` as the rendered view's links are, kept for the editor's undo.
  // Never to the file: Save puts it there.
  const [taking, setTaking] = useState(false);
  /** What the answer is checked against when it arrives, a render or more later. */
  const offerNow = useRef({ doc, editorMounted, textOffer });
  offerNow.current = { doc, editorMounted, textOffer };
  const takeOffer = (offer: TextOffer) => {
    if (!doc || taking) return;
    const at = { slug: doc.slug, active: doc.active };
    setTaking(true);
    void (async () => {
      let insert: string | null;
      try {
        insert = await offer.take();
      } catch (e) {
        w.announce(`Not done: ${offer.label}`, e instanceof Error ? e.message : String(e));
        return;
      } finally {
        setTaking(false);
      }
      const { doc: now, editorMounted: mounted, textOffer: ask } = offerNow.current;
      if (!insert || !now || now.slug !== at.slug || now.active !== at.active) return;
      const ed = mounted ? editorHandle.current : null;
      const before = ed ? ed.text() : shownBefore.current;
      // The text may have changed while the offer was fetched: asked again, it still stands.
      if (before === undefined || ask?.(now, before)?.id !== offer.id) return;
      if (ed) {
        if (!ed.replaceRange(0, 0, insert)) return;
      } else {
        const change = { from: 0, to: 0, insert };
        if (!writeText(now, now.active, applyChanges(before, [change]))) return;
        const r = replay.current;
        replay.current =
          r && r.slug === now.slug && applyChanges(r.base, r.changes) === before
            ? { ...r, changes: [...r.changes, change] }
            : { slug: now.slug, base: before, changes: [change] };
      }
      flushText(now.slug);
    })();
  };
  const offer =
    textOffer && doc && !isJson && !appActive && shown !== undefined ? textOffer(doc, shown) : null;
  return { offer, taking, takeOffer };
}
