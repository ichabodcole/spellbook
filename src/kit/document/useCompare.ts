// COMPARING in the centre pane: asking the daemon for the diff, taking the
// side it picks, leaving the comparison when the document changes, and opening
// it on a request from outside (a toast's "Show diff"). A hook of
// `DocumentPane`'s, called where this section sat in it, so the hooks keep
// their order: the diff request, the picked side, the reset on a new document,
// the outside request.
//
// The comparison's state (the side, `against`; whether the daemon picks it,
// `pick`; what it is to bring into view, `compareFocus`) stays the pane's: it
// is declared before the text on screen, the header and the banners choose a
// side with it, and the agent's pointing sets it. The pane hands in the
// setters, with its own mode's and the right-click menu's and the link
// picker's, since leaving a document resets them too.

import { useEffect, useRef } from "react";
import type { At } from "../chat/NoteAtSelection.tsx";
import type { Workspace } from "../context/workspace.ts";
import type { KeptStorage } from "../lib/storage.ts";
import type { DiffSide } from "../workspace/protocol";
import type { CompareFocus } from "./CompareView.tsx";
import type { ShowDiff } from "./DocumentPane.tsx";
import type { LinkRequest } from "./linkInsert.ts";
import { readViewMode, type ViewMode } from "./pane.ts";
import type { LinkVia } from "./useLinkWriting.ts";

export function useCompare({
  daemon,
  doc,
  slug,
  active,
  mode,
  against,
  pick,
  setAgainst,
  setPick,
  setCompareFocus,
  setOwnMode,
  onMode,
  kept,
  viewModeKey,
  splitView,
  setNoteAt,
  setLinking,
  showDiff,
}: {
  daemon: Pick<Workspace["daemon"], "send" | "diff">;
  doc: Workspace["openDoc"];
  slug: string | undefined;
  active: number | undefined;
  mode: ViewMode;
  /** The side compared against: the pane's state. */
  against: DiffSide;
  /** The daemon is to choose the side: the pane's state. */
  pick: boolean;
  setAgainst: (side: DiffSide) => void;
  setPick: (pick: boolean) => void;
  setCompareFocus: (focus: CompareFocus | null) => void;
  setOwnMode: (mode: ViewMode) => void;
  onMode: ((mode: ViewMode) => void) | undefined;
  kept: KeptStorage;
  viewModeKey: string;
  splitView: boolean;
  setNoteAt: (at: (At & { via: "raw" | "rendered" }) | null) => void;
  setLinking: (linking: (LinkRequest & { initialQuery: string; via: LinkVia }) | null) => void;
  showDiff: ShowDiff | null | undefined;
}) {
  const { send } = daemon;
  // Asked for whenever the document, its active version, its text or the chosen side
  // changes, so a merge refreshes what is left to take.
  const hash = doc?.hash;
  // The file's text a banner asks about: a newer one is compared again.
  const outsideHash = doc?.outsideHash;
  /**
   * The document the comparison's state (the mode and the side, `against`)
   * belongs to. On the render another document arrives, that state is still the
   * last one's until the reset below runs, and effects run in order: asked then,
   * the diff named the new document with the old side ("beta has no v3").
   */
  const compareSlug = useRef(slug);
  /**
   * Set when the daemon's picked answer is taken: that answer already IS the
   * comparison of the side it names, so it is not asked for again (asked, the
   * plain answer would drop what the picked one said, `everyMatches`).
   */
  const pickTaken = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the active version, the text hash and the outside hash are triggers, not inputs.
  useEffect(() => {
    if (compareSlug.current !== slug) return;
    if (pickTaken.current) {
      pickTaken.current = false;
      return;
    }
    if (mode === "compare" && slug !== undefined)
      send({ op: "diff", doc: slug, against, ...(pick ? { pick: true } : {}) });
  }, [mode, slug, active, hash, outsideHash, against, pick, send]);
  // The daemon's pick, once it answers: from then on that side is asked for.
  const picked = daemon.diff?.picked === true && daemon.diff.doc === slug ? daemon.diff : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list moved unchanged; `setPick` and `setAgainst` are the pane's state setters, stable.
  useEffect(() => {
    if (!pick || !picked) return;
    pickTaken.current = true;
    setPick(false);
    setAgainst(picked.against);
  }, [pick, picked]);
  // Leaving the document leaves the comparison.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different document is the trigger.
  useEffect(() => {
    compareSlug.current = slug;
    if (mode === "compare") {
      const m = readViewMode(kept.getItem(viewModeKey), { split: splitView });
      setOwnMode(m);
      onMode?.(m);
    }
    setAgainst("original");
    setPick(true);
    setNoteAt(null);
    setLinking(null);
    setCompareFocus(null);
  }, [slug]);
  // A toast's "Show diff", or any other request from outside, opens the comparison.
  const lastShowDiff = useRef<number>(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list moved unchanged; the setters are the pane's state setters, stable.
  useEffect(() => {
    if (!showDiff || showDiff.seq === lastShowDiff.current) return;
    lastShowDiff.current = showDiff.seq;
    if (showDiff.doc !== slug) return;
    setPick(false);
    setAgainst(showDiff.version);
    setOwnMode("compare");
    onMode?.("compare");
  }, [showDiff, slug, onMode]);
}
