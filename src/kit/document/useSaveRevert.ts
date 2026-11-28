// SAVE AND REVERT in the centre pane: Save (with its refusal of JSON that does
// not parse), Revert, Save over a missing original, and ⌘S. A hook of
// `DocumentPane`'s, called where this section sat in it, so the hooks keep
// their order: its two refs and its effect are where they were.
//
// The JSON problem shown (`jsonRefused`) stays the pane's state, since the
// pane finds one too when a version is made active and clears it as the text
// is fixed; Save only sets it, so the setter is handed in. So does what a
// format view does before a Save (`prepareSave`), which the pane keeps for
// the view.

import { type RefObject, useEffect, useRef } from "react";
import type { Workspace } from "../context/workspace.ts";
import { type JsonProblem, jsonProblem } from "../lib/json.ts";
import type { FormatView } from "./DocumentPane.tsx";
import type { EditorHandle } from "./DocumentView.tsx";

export function useSaveRevert({
  daemon,
  doc,
  isJson,
  shown,
  editorHandle,
  formatView,
  prepareSave,
  setJsonRefused,
}: {
  daemon: Pick<Workspace["daemon"], "send" | "flushText" | "connection">;
  doc: Workspace["openDoc"];
  isJson: boolean;
  shown: string | undefined;
  editorHandle: RefObject<EditorHandle | null>;
  formatView: FormatView | undefined;
  /** What the format view does just before a Save: the pane's. */
  prepareSave: RefObject<(() => void) | null>;
  /** Show the JSON problem a Save was refused for: the pane's state. */
  setJsonRefused: (refused: {
    slug: string;
    why: "save";
    problem: JsonProblem;
    seen: string | undefined;
  }) => void;
}) {
  const { send, flushText } = daemon;
  /**
   * JSON that does not parse is not saved. Checked here, against the editor's
   * own text (ahead of the daemon's while typing), so the problem is shown
   * beside the editor rather than as a refusal; the daemon checks again and
   * refuses on its own. The unsaved text stays where it is, to be fixed.
   */
  const refuseJson = (): boolean => {
    if (!doc || !isJson) return false;
    const now = editorHandle.current?.text() ?? shown;
    const problem = now === undefined ? null : jsonProblem(now);
    if (!problem) return false;
    setJsonRefused({ slug: doc.slug, why: "save", problem, seen: shown });
    return true;
  };
  const onSave = () => {
    // A missing file is saved only from its banner, which says what Save would make.
    if (!doc || doc.missing) return;
    if (formatView) prepareSave.current?.();
    flushText(doc.slug);
    if (refuseJson()) return;
    send({ op: "save", doc: doc.slug });
  };
  const onRevert = () => {
    if (!doc) return;
    // Revert discards unsaved work: a write still in its pause is dropped, not
    // sent after the revert to land on top of the file's text. Pressing Revert
    // takes focus from whatever had it, and a view that writes when focus
    // leaves (a board's note card being typed in) queues one just now. The
    // client drops it as it sends the revert.
    send({ op: "revert", doc: doc.slug });
  };
  /** Save over a missing original: the human's explicit choice, the folder included. */
  const onRecreate = () => {
    if (!doc?.missing) return;
    flushText(doc.slug);
    if (refuseJson()) return;
    send({ op: "save", doc: doc.slug, recreate: doc.missing });
  };
  // ⌘S belongs to the pane, not to the editor's focus: in the rendered view, and
  // with focus anywhere else on the page, no editor is there to claim it, and the
  // browser's own Save Page dialog opened. The raw editor keeps its own binding
  // (it flushes its buffer first) and marks the key as taken, so one press is
  // one save. Here it saves what the Save button would: a document with
  // unsaved changes, while the session is live.
  const saveKey = useRef(onSave);
  saveKey.current = onSave;
  const dirtyNow = useRef(false);
  dirtyNow.current = !!doc?.dirty && daemon.connection !== "ended";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "s" || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey)
        return;
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (dirtyNow.current) saveKey.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return { onSave, onRevert, onRecreate };
}
