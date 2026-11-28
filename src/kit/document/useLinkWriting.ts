// WRITING A LINK in the centre pane: asking for one (the shortcut, `](` and
// `[[`, Add link in the right-click menu), the link picker's targets and
// headings, closing it, and writing the choice, through the raw editor or, in
// the rendered view alone, through `writeText`. A hook of `DocumentPane`'s,
// called where this section began in it, before the right-click menu.
//
// The section was not contiguous in the pane: the picker's targets were asked
// for after the menu, and the effect that closes the picker sat after the
// backlinks, embeds and profile. Those two effects now run earlier, beside the
// rest of the section; see the P3 commit for why that changes nothing. Among
// themselves the section's effects keep their order.
//
// Whether a link can be written (`canLink`) and whether the raw editor is
// mounted stay the pane's, since the menu, the drops and the text offer read
// them too. The link being written (`linking`) stays the pane's state, since
// the pane clears it on leaving a document; it is handed in with `setLinking`,
// and so is `setNoteAt`, since opening the picker closes the right-click menu.
// The text offer reads `shownBefore` and `replay`, so they are returned.

import { type RefObject, useEffect, useRef, useState } from "react";
import type { At } from "../chat/NoteAtSelection.tsx";
import type { Workspace } from "../context/workspace.ts";
import type { HeadingOffer, LinkHeadings, LinkTargets } from "../workspace/protocol";
import { type EditorHandle, editorOffset } from "./DocumentView.tsx";
import {
  insertionGuard,
  insideLinkProblem,
  type LinkKind,
  type LinkRequest,
  type LinkTracker,
  linkTextProblem,
  typedFrom,
} from "./linkInsert.ts";
import { applyChanges, minimalChange, type TextChange } from "./text.ts";

/** Which view a link picker writes through. */
export type LinkVia = "editor" | "rendered";
/** A rendered view's tracked range. */
type RenderedTracked = { from: number; to: number };

/** `pos` after `c`, leaning right (1) or left (-1) when the change touches it. */
function mapThrough(pos: number, c: TextChange, assoc: 1 | -1): number {
  if (pos < c.from) return pos;
  if (pos > c.to) return pos + c.insert.length - (c.to - c.from);
  return assoc < 0 ? c.from : c.from + c.insert.length;
}

export function useLinkWriting({
  w,
  daemon,
  doc,
  slug,
  shown,
  editorHandle,
  canLink,
  editorMounted,
  linking,
  setLinking,
  setNoteAt,
}: {
  w: Pick<Workspace, "announce">;
  daemon: Pick<Workspace["daemon"], "request" | "writeText" | "flushText">;
  doc: Workspace["openDoc"];
  slug: string | undefined;
  shown: string | undefined;
  editorHandle: RefObject<EditorHandle | null>;
  canLink: boolean;
  editorMounted: boolean;
  /** The link being written, while its picker is open: the pane's state. */
  linking: (LinkRequest & { initialQuery: string; via: LinkVia }) | null;
  setLinking: (linking: (LinkRequest & { initialQuery: string; via: LinkVia }) | null) => void;
  setNoteAt: (at: (At & { via: "raw" | "rendered" }) | null) => void;
}) {
  const { writeText, flushText, request } = daemon;
  // The rendered view's own tracking: with no editor to map a range through,
  // the pane maps it through each change to the text it shows.
  const renderedTrackers = useRef(new Set<RenderedTracked>());
  const shownBefore = useRef(shown);
  useEffect(() => {
    const prev = shownBefore.current;
    shownBefore.current = shown;
    if (prev === undefined || shown === undefined) return;
    const c = minimalChange(prev, shown);
    if (!c) return;
    for (const t of renderedTrackers.current) {
      t.from = mapThrough(t.from, c, 1);
      t.to = mapThrough(t.to, c, -1);
    }
  }, [shown]);
  const trackRendered = (from: number, to: number): LinkTracker => {
    const t: RenderedTracked = { from, to };
    renderedTrackers.current.add(t);
    return {
      range: () => ({ from: t.from, to: Math.max(t.from, t.to) }),
      release: () => {
        renderedTrackers.current.delete(t);
      },
    };
  };
  /** Links written in the rendered view since the raw editor last mounted, for its undo. */
  const replay = useRef<{ slug: string; base: string; changes: TextChange[] } | null>(null);

  /** An existing link in the way of one written at `from`..`to`: see `insideLinkProblem`. */
  const linkPlaceProblem = (via: LinkVia, from: number, to: number): string | null => {
    const t = via === "rendered" ? shown : editorHandle.current?.text();
    return t === undefined ? null : insideLinkProblem(t, from, to);
  };
  const askLink = (r: LinkRequest, via: LinkVia = "editor") => {
    if (!canLink) {
      r.track.release();
      return;
    }
    // A selection that cannot be one link is refused before the picker opens,
    // rather than written as markdown that does not render as a link; so is a
    // caret or a selection inside an existing link, which would nest one link
    // in another.
    const problem =
      r.kind === "wrap" ? (linkTextProblem(r.quote) ?? linkPlaceProblem(via, r.from, r.to)) : null;
    if (problem) {
      r.track.release();
      w.announce(r.from === r.to ? "Can't link here" : "Can't link this selection", problem);
      return;
    }
    // Keys typed after `](` or `[[` before the picker opened are its first query.
    const range = r.track.range();
    const initialQuery =
      r.kind !== "wrap" && range
        ? (editorHandle.current?.text() ?? "").slice(typedFrom(r.kind, range), range.to)
        : "";
    setNoteAt(null);
    setLinking({ ...r, initialQuery, via });
  };
  /**
   * Add link from the right-click menu. With the editor mounted, offsets and
   * quote are read from it, as the shortcut does; in the rendered view alone,
   * from the text it shows, which is what its selection was mapped onto.
   */
  const askLinkAt = (at: { from: number; to: number; x: number; y: number }) => {
    const ed = editorMounted ? editorHandle.current : null;
    if (ed) {
      // Both views' right-clicks say the daemon's count; the editor holds each
      // CRLF once.
      const from = shown === undefined ? at.from : editorOffset(shown, at.from);
      const to = shown === undefined ? at.to : editorOffset(shown, at.to);
      askLink({
        kind: "wrap",
        ...at,
        from,
        to,
        quote: ed.text().slice(from, to),
        track: ed.track("wrap", from, to),
      });
      return;
    }
    if (shown === undefined) return;
    askLink(
      {
        kind: "wrap",
        ...at,
        quote: shown.slice(at.from, at.to),
        track: trackRendered(at.from, at.to),
      },
      "rendered",
    );
  };
  // Whatever ends the picker (a choice, a close, another document, the session
  // ending) stops its range being tracked.
  useEffect(() => () => linking?.track.release(), [linking]);

  const [linkTargets, setLinkTargets] = useState<LinkTargets | null>(null);
  const [linkFailure, setLinkFailure] = useState<string | null>(null);
  // The targets are asked for each time the picker opens, so a document added a
  // moment ago is there and the relations are the ones in use now.
  const linkingOpen = linking !== null;
  useEffect(() => {
    if (!linkingOpen || slug === undefined) return;
    let current = true;
    setLinkTargets(null);
    setLinkFailure(null);
    request({ op: "link.targets", doc: slug })
      .then((frame) => {
        if (current) setLinkTargets(frame as unknown as LinkTargets);
      })
      .catch((e: unknown) => {
        if (current) setLinkFailure(e instanceof Error ? e.message : String(e));
      });
    return () => {
      current = false;
    };
  }, [linkingOpen, slug, request]);
  /** The link picker's second step: one document's headings, asked for when wanted. */
  const headingsFor = async (path: string): Promise<HeadingOffer[]> => {
    if (slug === undefined) return [];
    const frame = (await daemon.request({
      op: "link.headings",
      doc: slug,
      path,
    })) as unknown as LinkHeadings;
    return frame.headings;
  };
  // The session ending, or the view the picker writes through going, closes it:
  // nothing could be written.
  const linkVia = linking?.via;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list moved unchanged; `setLinking` is the pane's state setter, stable.
  useEffect(() => {
    if (
      !canLink ||
      (linkVia === "editor" && !editorMounted) ||
      (linkVia === "rendered" && editorMounted)
    )
      setLinking(null);
  }, [canLink, linkVia, editorMounted]);
  /**
   * Closing without a choice. In `complete` and `wiki` the picker took the
   * keystrokes that followed the trigger, so what is in its search box goes
   * into the text where they would have landed: `[link](http`, Escape, keeps
   * `http`.
   */
  const closeLink = (query: string) => {
    const l = linking;
    setLinking(null);
    const ed = editorHandle.current;
    const range = l?.track.range();
    if (l && ed && range && l.kind !== "wrap") {
      const start = typedFrom(l.kind, range);
      if (ed.text().slice(start, range.to) !== query)
        ed.replaceRange(start, range.to, query, insertionGuard(l.kind, range, ""));
    }
    ed?.focus();
  };
  const chooseLink = (
    kind: LinkKind,
    quote: string,
    insert: string,
    l: LinkRequest & { via: LinkVia },
  ) => {
    setLinking(null);
    if (l.via === "rendered") {
      chooseRendered(quote, insert, l);
      return;
    }
    const ed = editorHandle.current;
    const range = l.track.range();
    // Through the editor, as the human's own edit: the daemon client writes it
    // to the active version like any keystroke.
    const ok =
      !!ed &&
      !!range &&
      (kind !== "wrap" || range.to - range.from === quote.length) &&
      ed.replaceRange(range.from, range.to, insert, insertionGuard(kind, range, quote));
    if (!ok) {
      ed?.focus();
      w.announce(
        "Link not added",
        "The text changed while the picker was open. Select it and try again.",
      );
    }
  };

  /**
   * The rendered view's write: the same guard (the selection must still stand
   * at its mapped range), then the whole text through `writeText`, sent at once.
   * The change is kept for the raw editor's undo history.
   */
  const chooseRendered = (quote: string, insert: string, l: LinkRequest) => {
    const range = l.track.range();
    const now = shownBefore.current;
    if (
      !doc ||
      !range ||
      now === undefined ||
      range.to - range.from !== quote.length ||
      now.slice(range.from, range.to) !== quote
    ) {
      w.announce(
        "Link not added",
        "The text changed while the picker was open. Select it and try again.",
      );
      return;
    }
    const change = { from: range.from, to: range.to, insert };
    const next = applyChanges(now, [change]);
    if (!writeText(doc, doc.active, next)) {
      w.announce("Link not added", "Only the active version can be edited.");
      return;
    }
    flushText(doc.slug);
    const r = replay.current;
    replay.current =
      r && r.slug === doc.slug && applyChanges(r.base, r.changes) === now
        ? { ...r, changes: [...r.changes, change] }
        : { slug: doc.slug, base: now, changes: [change] };
  };
  return {
    shownBefore,
    replay,
    askLink,
    askLinkAt,
    linkTargets,
    linkFailure,
    headingsFor,
    closeLink,
    chooseLink,
  };
}
