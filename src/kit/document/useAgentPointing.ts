// WHERE THE PANE IS TOLD TO LOOK: a reveal in the rendered view alone, marked
// for a moment, and the agent pointing at a passage or a change (`show`). A
// hook of `DocumentPane`'s, called where this section sat in it, so the hooks
// keep their order: the flash's state, the reveal's effect, the flash's
// expiry, the `show` listener, the effect that lands a pointed target. It owns
// the flash, since both mark with it, and returns it with the reveal meant for
// this document, which the raw editor applies itself.
//
// The comparison's state stays the pane's (`useCompare.ts`); a pointed change
// opens the comparison through its setters, handed in with the pane's mode.

import { useEffect, useRef, useState } from "react";
import type { Workspace } from "../context/workspace.ts";
import type { DiffSide, ShowTarget } from "../workspace/protocol";
import { type CompareFocus, FLASH_MS } from "./CompareView.tsx";
import { pointedRange, type ViewMode } from "./pane.ts";
import type { Place } from "./place.ts";
import { lineAt } from "./projection.ts";

export function useAgentPointing({
  w,
  daemon,
  doc,
  slug,
  active,
  text,
  shown,
  showing,
  place,
  setPick,
  setAgainst,
  setOwnMode,
  onMode,
  setCompareFocus,
}: {
  w: Pick<Workspace, "reveal" | "revealApplied" | "announce">;
  daemon: Pick<Workspace["daemon"], "onFrame">;
  doc: Workspace["openDoc"];
  slug: string | undefined;
  active: number | undefined;
  /** The active version's own text, not a stand-in kept from another version. */
  text: string | undefined;
  /** The text on screen. */
  shown: string | undefined;
  showing: ViewMode;
  place: Place;
  setPick: (pick: boolean) => void;
  setAgainst: (side: DiffSide) => void;
  setOwnMode: (mode: ViewMode) => void;
  onMode: ((mode: ViewMode) => void) | undefined;
  setCompareFocus: (focus: CompareFocus | null) => void;
}) {
  const { onFrame } = daemon;
  const revealHere =
    doc && w.reveal && w.reveal.doc === doc.slug && w.reveal.version === doc.active
      ? {
          from: w.reveal.from,
          to: w.reveal.to,
          seq: w.reveal.seq,
          ...(w.reveal.heading ? { heading: w.reveal.heading } : {}),
        }
      : null;

  // The raw editor selects and shows a revealed range itself (in split too, and
  // the rendered half follows its scroll through the place). The rendered view
  // alone has no selection to move, so a reveal there scrolls it to the range's
  // line, by reporting that line to the place the two views share, and is spent.
  // It is marked for a moment too, since nothing is selected to say which passage.
  const { revealApplied } = w;
  /**
   * A passage marked for a moment. `agent` marks one the agent pointed at, which
   * the raw editor marks too (instead of selecting it); a reveal's mark is the
   * rendered view's alone, since the editor selects a reveal.
   */
  const [flash, setFlash] = useState<{
    from: number;
    to: number;
    seq: number;
    agent?: boolean;
  } | null>(null);
  const flashSeq = useRef(0);
  useEffect(() => {
    if (showing !== "rendered" || !revealHere || shown === undefined) return;
    place.report("reveal", lineAt(shown, revealHere.from));
    // A heading is marked by its line; the reveal itself is only its caret.
    const mark = revealHere.heading ?? revealHere;
    setFlash({ from: mark.from, to: mark.to, seq: ++flashSeq.current });
    revealApplied(revealHere.seq);
  }, [showing, revealHere, shown, place, revealApplied]);
  // Spent once it has shown, so a rendered view mounted later does not mark it again.
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(t);
  }, [flash]);

  // ── the agent pointing (`show`) ─────────────────────────────────────────
  // The daemon makes the document the open one first, then says where to look.
  // Held until that document is the one here: the snapshot that opens it can
  // arrive a render after the frame. A change goes to the comparison against
  // the side its hunk was numbered in; a passage is scrolled to and marked in
  // the view on screen, or on its line in compare.
  //
  // POINTING IS NOT CHOOSING. Unlike a search result or a note, the agent's
  // passage is never selected and never takes focus: the human may be typing in
  // the chat, and a selection in a focused editor would turn their next keys
  // into a replacement of the passage. Their selection and the chat's context
  // stay what they were.
  const [pointed, setPointed] = useState<(ShowTarget & { seq: number }) | null>(null);
  const pointSeq = useRef(0);
  useEffect(
    () =>
      onFrame((frame) => {
        if (frame.op !== "show") return;
        const { op: _op, ...target } = frame as { op: "show" } & ShowTarget;
        setPointed({ ...target, seq: ++pointSeq.current });
      }),
    [onFrame],
  );
  const { announce } = w;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list moved unchanged; the setters are the pane's state setters, stable.
  useEffect(() => {
    if (!pointed || slug !== pointed.doc) return;
    if ("hunk" in pointed) {
      setPointed(null);
      setPick(false);
      setAgainst(pointed.against);
      setOwnMode("compare");
      onMode?.("compare");
      setCompareFocus({ seq: pointed.seq, hunk: pointed.hunk, against: pointed.against });
      return;
    }
    // The active version's own text, not a stand-in kept from another version.
    if (text === undefined) return;
    setPointed(null);
    // Another version became active before the passage landed: its offsets were
    // for the old text, so the quote is found again in this one, or the chat's
    // line is corrected rather than left claiming something was shown.
    const at = pointedRange(pointed, active ?? 0, text);
    if (!at) {
      announce(
        "Not shown",
        `The passage the agent pointed at is not in v${active}: another version became active first.`,
      );
      return;
    }
    const { from, to } = at;
    if (showing === "compare") {
      setCompareFocus({ seq: pointed.seq, line: lineAt(text, from) - 1 });
      return;
    }
    if (showing === "rendered") place.report("reveal", lineAt(text, from));
    setFlash({ from, to, seq: ++flashSeq.current, agent: true });
  }, [pointed, slug, active, text, showing, onMode, announce, place]);
  return { revealHere, flash };
}
