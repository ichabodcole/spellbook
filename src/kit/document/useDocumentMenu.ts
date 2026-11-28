// THE PANE'S RIGHT-CLICK MENU: opening it, and what it offers at a place (Add
// note's refusal, the link act's refusal, Cut, Copy and Paste). A hook of
// `DocumentPane`'s, called where this section sat in it, so the hooks keep
// their order.
//
// Every right-click in the text opens it (see `NoteAtSelection`), and the
// browser's own menu stays one gesture away. A page cannot open that menu
// itself; it can only not cancel the event. So a right-click while ours is
// open, or with Shift held, is left to the browser.
//
// Where the menu is open (`noteAt`) stays the pane's state, since the pane
// reads and clears it too (leaving the document, the link picker, the note
// popover); it is handed in. The link picker stays with the link section,
// which owns its state; the menu only reads `canLink`.

import { type RefObject, useEffect, useRef } from "react";
import type { At, MenuEdits } from "../chat/NoteAtSelection.tsx";
import type { Workspace } from "../context/workspace.ts";
import { onMac } from "../lib/platform.ts";
import { type EditorHandle, editorOffset } from "./DocumentView.tsx";
import { insideLinkProblem, linkTextProblem } from "./linkInsert.ts";

export function useDocumentMenu({
  w,
  daemon,
  noteAt,
  setNoteAt,
  editorHandle,
  shown,
  canLink,
}: {
  w: Pick<Workspace, "announce">;
  daemon: Pick<Workspace["daemon"], "connection">;
  /** Where the menu is open, or `null`: the pane's state. */
  noteAt: (At & { via: "raw" | "rendered" }) | null;
  setNoteAt: (at: (At & { via: "raw" | "rendered" }) | null) => void;
  editorHandle: RefObject<EditorHandle | null>;
  shown: string | undefined;
  canLink: boolean;
}) {
  const menuOpen = useRef(false);
  menuOpen.current = noteAt !== null;
  /** The press under way is a context press made while our menu was open. */
  const nativeNext = useRef(false);
  useEffect(() => {
    // Capture: ahead of the menu's own outside-press, which closes it.
    const down = (e: MouseEvent) => {
      nativeNext.current = menuOpen.current && (e.button === 2 || (e.button === 0 && e.ctrlKey));
    };
    // After every view's handler has asked: the press is spent either way.
    const spent = () => {
      nativeNext.current = false;
    };
    window.addEventListener("mousedown", down, true);
    window.addEventListener("contextmenu", spent);
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("contextmenu", spent);
    };
  }, []);
  const openMenu =
    (via: "raw" | "rendered") =>
    ({ point, ...at }: At & { point: number | null }, how: { shiftKey: boolean }): boolean => {
      // A right-click away from a selection is a caret at the point, as a
      // browser takes it (#146): the menu acts there (Insert a link, Paste) and
      // offers nothing on the distant passage (no Cut, Copy or Add note). The
      // selection itself is left as it is, so closing the menu loses nothing.
      // Chromium can keep a selection on such a click (after Cmd+Z, say), and
      // the rendered view has no caret to move, so both views ask the same.
      const away = point !== null && at.from < at.to && (point < at.from || point > at.to);
      const open = away
        ? { x: at.x, y: at.y, from: point, to: point, noteIds: at.noteIds, via }
        : { ...at, via };
      // A menu with nothing usable in it (an ended session, a caret only) is
      // no menu: the browser's own is more use than an empty one.
      if (how.shiftKey || nativeNext.current || !menuUsable(open)) {
        nativeNext.current = false;
        setNoteAt(null);
        return false;
      }
      setNoteAt(open);
      return true;
    };
  /**
   * Why Add note is off over a passage, when it is: the session ended, or the
   * view could not place the selection (`noteRefusal`, which the rendered view
   * works out once per selection, so the human hears it before typing a word).
   */
  const noteRefusalAt = (at: { noteRefusal?: string }): string | undefined =>
    daemon.connection === "ended"
      ? "The session has ended, so no note can be added."
      : at.noteRefusal;
  /** Why the link act is off, when an existing link is in the way. */
  // The menu's offsets are in the daemon's count from either view (a CRLF
  // counted twice), so they are read against the text in that count: `shown`.
  const menuLinkRefusal = (at: At & { via: "raw" | "rendered" }): string | null => {
    if (shown === undefined) return null;
    const selected = at.from < at.to ? shown.slice(at.from, at.to) : "";
    return (
      (selected ? linkTextProblem(selected) : null) ?? insideLinkProblem(shown, at.from, at.to)
    );
  };
  /** Whether the menu at `at` would hold one act that can be taken. */
  const menuUsable = (at: At & { via: "raw" | "rendered" }): boolean =>
    at.noteIds.length > 0 ||
    (at.from < at.to && noteRefusalAt(at) === undefined) ||
    (canLink && menuLinkRefusal(at) === null) ||
    Object.keys(menuEdits(at)).length > 0;
  const announceClipboard = (act: "copy" | "cut" | "paste") => {
    const key = `${onMac() ? "⌘" : "Ctrl "}${act === "paste" ? "V" : act === "cut" ? "X" : "C"}`;
    w.announce(
      act === "paste" ? "Couldn't paste" : act === "cut" ? "Couldn't cut" : "Couldn't copy",
      act === "paste"
        ? `The browser did not let the page read the clipboard. ${key} pastes as usual.`
        : `The browser did not let the page write to the clipboard. ${key} still works.`,
    );
  };
  /**
   * Cut, Copy and Paste for the menu, as the browser's menu offered them: Cut
   * and Copy over a selection, Cut and Paste where the text can be edited (the
   * raw editor, while the session is live). The rendered view is read, not
   * typed in, so it offers Copy alone, as the browser's menu did there. Through
   * the clipboard API: a paste needs the browser's permission, and a refusal
   * says so and names the shortcut, which needs none.
   */
  const menuEdits = (at: At & { via: "raw" | "rendered" }): MenuEdits => {
    const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    const passage = at.from < at.to;
    const ed = at.via === "raw" ? editorHandle.current : null;
    const writable = !!ed && daemon.connection !== "ended";
    // The menu speaks the daemon's count; the editor holds each CRLF once.
    const from = ed && shown !== undefined ? editorOffset(shown, at.from) : at.from;
    const to = ed && shown !== undefined ? editorOffset(shown, at.to) : at.to;
    const quote = () =>
      ed
        ? ed.text().slice(from, to)
        : // What the reader sees, when the browser still holds it; else the source.
          window.getSelection()?.toString() || (shown ?? "").slice(at.from, at.to);
    const write = (text: string) =>
      clip ? clip.writeText(text) : Promise.reject(new Error("no clipboard"));
    return {
      ...(passage && {
        copy: () => {
          write(quote()).catch(() => announceClipboard("copy"));
        },
      }),
      ...(passage &&
        writable && {
          cut: () => {
            const text = quote();
            write(text).then(
              () => {
                if (!ed?.replaceRange(from, to, "", { at: from, text }, "delete.cut"))
                  w.announce(
                    "Not cut",
                    "The text changed under the menu. Select it and try again.",
                  );
              },
              () => announceClipboard("cut"),
            );
          },
        }),
      ...(writable && {
        paste: () => {
          const text = ed?.text().slice(from, to) ?? "";
          (clip ? clip.readText() : Promise.reject(new Error("no clipboard"))).then(
            (pasted) => {
              if (!ed?.replaceRange(from, to, pasted, { at: from, text }, "input.paste"))
                w.announce("Not pasted", "The text changed under the menu. Try again.");
            },
            () => announceClipboard("paste"),
          );
        },
      }),
    };
  };
  return { openMenu, noteRefusalAt, menuLinkRefusal, menuEdits };
}
