/**
 * THE SURFACE'S DOCUMENT OPS: opening a document or an image (a link
 * followed among them), the human's edit, undo and redo, switching, making
 * and deleting versions, the notes, Save and Revert, closing a document,
 * reading a version, comparing and merging, and a version revealed. A
 * function from the parts to a `{ [op]: handler }` map, which
 * `../surfaceOps.ts` merges with the others; it builds the map and calls
 * nothing. Tier 5 of the daemon parts (docs/architecture/workspace-session.md).
 */

import { isImageName } from "../../../lib/docFormat.ts";
import { splitTarget } from "../../../lib/linkTarget.ts";
import { deletesOf, type History } from "../../history";
import type { Note, ServerOp } from "../../protocol";
import {
  GoneError,
  loadNoteGuard,
  SessionError,
  sideName,
  UnseenChangeError,
  type WorkspaceSession,
} from "../../session";
import { noteEventFacts } from "../../waiting";
import type { DaemonCore } from "../core.ts";
import { headingLanding, surfacePath } from "../landings.ts";
import type { DaemonLinkFollow } from "../linkFollow.ts";
import type { DaemonMessages } from "../messages.ts";
import { findingsKey, historyRefusal, messageOf, PartialUndo } from "../rules.ts";
import type { DaemonSaving } from "../saving.ts";
import type { SurfaceOpMap } from "../types.ts";
import type { DaemonViews } from "../views.ts";
import type { DaemonWatching } from "../watching.ts";

/** What the document ops are handed: `boot()`'s values and the parts they call, each built before them. */
export type DocumentOpsNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  sessionId: string;
  /** The context's undo history (`boot()`'s): handed in, since in a module `history` is the DOM's. */
  history: History;
  announce: DaemonViews["announce"];
  revealPath: DaemonViews["revealPath"];
  /** A document as a chat line names it (`boot()`'s). */
  docName: (slug: string) => string;
  watching: Pick<DaemonWatching, "syncWatchers" | "handleFileEvent">;
  saving: DaemonSaving;
  linkFollow: DaemonLinkFollow;
  messages: Pick<DaemonMessages, "saveWakes">;
};

export function createDocumentOps(n: DocumentOpsNeeds): SurfaceOpMap {
  const {
    core,
    session,
    sessionId,
    history,
    announce,
    revealPath,
    docName,
    watching,
    saving,
    linkFollow,
    messages,
  } = n;
  const { send, emit, broadcastState } = core;
  const { syncWatchers, handleFileEvent } = watching;
  const {
    recordSwitch,
    switchLeaving,
    activate,
    mayDeleteVersion,
    afterDelete,
    editActive,
    editLeft,
  } = saving;
  const {
    clearRelinkOffer,
    setRelinkOffer,
    brokenFact,
    forgetRewrite,
    followedEdit,
    linkNote,
    clearLinkNote,
    clearRedoBroke,
    redoBrokeNow,
    withoutLinkCount,
    applyInverse,
  } = linkFollow;
  const { saveWakes } = messages;

  const noteFacts = (slug: string, note: Note) =>
    noteEventFacts(slug, note, session.notes.noteLines(slug, note), sessionId);

  /** Open a document for the human, and send the opener its text straight away. */
  const openForHuman = (
    ws: import("bun").ServerWebSocket<unknown>,
    path: string,
    reply: (w: import("bun").ServerWebSocket<unknown>, f: ServerOp | { op: string }) => void,
  ): { slug: string; version: number; text: string } => {
    const r = session.documents.openPath(path);
    syncWatchers();
    broadcastState();
    // The opener gets the active version's text straight away: the
    // snapshot carries no texts, and a viewer must not wait on a second ask.
    const d = session.views.doc(r.slug);
    const text = session.documents.readVersion(r.slug, d.active).text;
    reply(ws, {
      op: "version.text",
      doc: r.slug,
      version: d.active,
      text,
      origin: "load",
    });
    if (r.created)
      emit("doc.opened", { doc: r.slug, path: session.documents.activePath(r.slug), by: "human" });
    return { slug: r.slug, version: d.active, text };
  };

  return {
    open: (msg, ws, reply) => {
      const path = surfacePath(msg.path);
      // An image opens in the viewer, never as a document: no text is read.
      if (isImageName(path)) {
        session.openImage(path);
        broadcastState();
        return;
      }
      openForHuman(ws, path, reply);
      return;
    },
    "image.close": () => {
      session.closeImage();
      broadcastState();
      return;
    },
    "link.open": (msg, ws, reply) => {
      // Followed only when the target is in the session; one outside it is
      // reported so the surface can say which folder to add, never added.
      const r = session.linkResolve.resolveLink(
        msg.target,
        msg.doc ?? null,
        msg.from ?? "document",
      );
      // A link to an image the tree shows lands in the context like a
      // document's, and opens it in the viewer, as a click on its row would
      // (Close brings the document back). One that is not shown answers
      // `not-a-doc`, and the surface says it as an image.
      if (r.state === "in-context" && isImageName(r.path)) {
        try {
          const { path } = session.openImage(r.path);
          broadcastState();
          reply(ws, { op: "link.target", target: msg.target, state: "in-context", path });
        } catch (e) {
          // Shown in the tree, yet refused (a link leading out of its set):
          // the answer to the link names why, rather than a bare error.
          reply(ws, { op: "link.target", target: msg.target, ...r, refused: messageOf(e) });
        }
        return;
      }
      if (r.state !== "in-context") {
        reply(ws, { op: "link.target", target: msg.target, ...r });
        return;
      }
      const opened = openForHuman(ws, r.path, reply);
      // A `#anchor` names a heading (kit-heading-links-build), found in the
      // version just opened, so the surface can show it; one not found
      // still opened the document, and the surface says which heading.
      const anchor = splitTarget(msg.target).anchor;
      const heading = anchor === undefined ? undefined : headingLanding(opened, anchor);
      reply(ws, {
        op: "link.target",
        target: msg.target,
        ...r,
        ...(heading ? { heading } : {}),
      });
      return;
    },
    "open.doc": (msg) => {
      session.documents.openSlug(msg.doc);
      broadcastState();
      return;
    },
    edit: (msg, ws) => {
      // Typed in a version that a switch just left while the edit waited
      // out its pause (the agent switched): it goes to that version. Any
      // other version that is not active is refused, below, as before.
      const typedIn = session.documents.findDoc(msg.doc);
      const left =
        typedIn && typedIn.active !== msg.version
          ? switchLeaving(typedIn.slug, msg.version)
          : undefined;
      if (left) {
        editLeft(msg.doc, msg.version, msg.text, left.by);
        return;
      }
      const followed = followedEdit(msg.doc, msg.version, msg.text, msg.base);
      // A stale edit was rebased onto a link rewrite: the editor is told the text kept.
      editActive(
        msg.doc,
        msg.version,
        followed.text,
        followed.rev !== null ? followed.rev : undefined,
        ws,
      );
      return;
    },
    "history.undo": async (msg, ws, reply) => {
      const act = history.peekUndo();
      if (!act) return;
      // A deleting undo needs the human's word, carried explicitly. A client
      // that simply omits the flag gets a refusal rather than a deletion, so
      // "forgot to confirm" can never become "deleted anyway".
      const deletes = deletesOf(act);
      if (deletes && msg.confirmDelete !== true) {
        const more = deletes.also?.length ?? 0;
        reply(ws, {
          op: "error",
          message: `Undoing "${act.label}" would delete ${session.places.display(deletes.path)}${more > 0 ? ` and ${more} more` : ""}: confirm it first.`,
        });
        return;
      }
      try {
        clearLinkNote();
        history.tookUndo(await applyInverse(act.inverse, "undo"));
        // Only a done undo ends the offer: a refused one changed nothing.
        clearRelinkOffer();
        syncWatchers();
        announce(`You undid: ${withoutLinkCount(act.label)}.${linkNote()}`, {
          fact: "history.undo",
        });
        broadcastState();
      } catch (e) {
        // The refusal the human needs to read: a folder with things in it, or
        // a world that has moved under a recorded inverse. The act stays on
        // the stack: nothing happened, so nothing should be forgotten. Unless
        // it can never succeed (a place it names is gone): then it comes off,
        // or it would hide every older act.
        if (e instanceof GoneError) {
          history.dropUndo();
          // An undo done only in part changed the context: the watches
          // follow it, and the chat (so the agent too) says what was done.
          if (e instanceof PartialUndo) {
            syncWatchers();
            announce(`You undid in part: ${e.message}.`, { fact: "history.undo" });
          }
          broadcastState();
        }
        reply(ws, { op: "error", message: historyRefusal(e) });
      }
      return;
    },
    "history.redo": async (_msg, ws, reply) => {
      const act = history.peekRedo();
      if (!act) return;
      try {
        clearLinkNote();
        clearRedoBroke();
        const back = await applyInverse(act.inverse, "redo");
        history.tookRedo(back);
        clearRelinkOffer();
        // Read through a call: set inside `applyInverse`, which the compiler cannot see.
        const broke = redoBrokeNow();
        if (broke && back && broke.fixes.length > 0)
          setRelinkOffer({ act: back, ...broke, by: "human" });
        syncWatchers();
        announce(`You redid: ${withoutLinkCount(act.label)}.${linkNote()}`, {
          fact: "history.redo",
          ...(broke ? { broken: brokenFact(broke.fixes, broke.wiki) } : {}),
        });
        broadcastState();
      } catch (e) {
        if (e instanceof GoneError) {
          history.dropRedo();
          broadcastState();
        }
        reply(ws, { op: "error", message: historyRefusal(e, "redo") });
      }
      return;
    },
    activate: (msg) => {
      activate(msg.doc, msg.version, "human");
      return;
    },
    "note.add": async (msg) => {
      if (msg.seen !== undefined && typeof msg.seen !== "string")
        throw new SessionError(
          "note.add: seen must be the selected text: nothing was applied",
          400,
        );
      // Loaded on the first note that needs it, not at start (`loadNoteGuard`).
      if (msg.seen !== undefined) await loadNoteGuard();
      const r = session.notes.addNote({
        doc: msg.doc,
        body: msg.body,
        by: "human",
        range: { from: msg.from, to: msg.to },
        ...(msg.seen !== undefined ? { seen: msg.seen } : {}),
      });
      // The event carries the note itself when it is short, and names the
      // act that closes it: an agent should not have to go and ask what just
      // arrived before it can start.
      emit("note.added", {
        doc: r.slug,
        note: r.note.id,
        by: "human",
        ...noteFacts(r.slug, r.note),
      });
      broadcastState();
      return;
    },
    "note.edit": (msg) => {
      const r = session.notes.editNote({ doc: msg.doc, id: msg.id, body: msg.body, by: "human" });
      // A Save with nothing changed is not a rewrite: nothing to tell anyone.
      if (!r.changed) return;
      // A human's rewrite is owed an answer again, so it says what the note
      // now says, as `note.added` does.
      emit("system", {
        fact: "note.edited",
        doc: r.slug,
        note: r.note.id,
        by: "human",
        ...noteFacts(r.slug, r.note),
      });
      broadcastState();
      return;
    },
    "note.resolve": (msg) => {
      const r = session.notes.resolveNote({
        doc: msg.doc,
        id: msg.id,
        resolved: msg.resolved,
        by: "human",
      });
      emit("note.resolved", {
        doc: r.slug,
        note: r.note.id,
        by: "human",
        resolved: r.note.resolved,
        // A human reopening a note is asking again, so it carries what
        // `note.added` carries.
        ...(r.note.resolved ? {} : noteFacts(r.slug, r.note)),
      });
      broadcastState();
      return;
    },
    "note.remove": (msg) => {
      const r = session.notes.removeNote({ doc: msg.doc, id: msg.id });
      emit("system", { fact: "note.removed", doc: r.slug, note: r.note.id, by: "human" });
      broadcastState();
      return;
    },
    "version.delete": async (msg) => {
      await mayDeleteVersion(msg.doc, msg.version, "human");
      const r = session.documents.deleteVersion({ doc: msg.doc, version: msg.version });
      await afterDelete(r.slug, r.version, "human");
      const m = session.chats.addMessage({
        from: "system",
        type: "info",
        text: `Deleted v${r.version} of ${docName(r.slug)}${r.label ? `: ${r.label}` : ""}.`,
      });
      emit("version.deleted", { doc: r.slug, version: r.version, by: "human", ts: m.ts });
      broadcastState();
      return;
    },
    "version.new": (msg) => {
      const r = session.documents.newVersion({
        doc: msg.doc,
        ...(msg.from === undefined ? {} : { from: msg.from }),
        ...(msg.label ? { label: msg.label } : {}),
        by: "human",
      });
      // Say where they are, not just what was made: announcing the new
      // version and going quiet about which one the human is editing is how
      // someone types into v1 believing they are in v2.
      if (msg.activate) {
        const a = session.documents.activate({ doc: r.slug, version: r.version.n });
        recordSwitch(r.slug, a.previous, "human");
      }
      const m = session.chats.addMessage({
        from: "system",
        type: "info",
        text:
          `Made v${r.version.n} of ${docName(r.slug)} from v${r.version.fromVersion}${msg.label ? `: ${msg.label}` : ""}. ` +
          (msg.activate
            ? `You are now editing v${r.version.n}.`
            : `You are still editing v${r.version.fromVersion}.`),
      });
      emit("version.created", {
        doc: r.slug,
        version: r.version.n,
        fromVersion: r.version.fromVersion,
        ...(msg.label ? { label: msg.label } : {}),
        activated: msg.activate === true,
        by: "human",
        path: r.version.path,
        ts: m.ts,
      });
      broadcastState();
      return;
    },
    save: (msg) => {
      // Asked before the write, to tell whether the save changed a finding.
      const findingsBefore = findingsKey(session.views.reportedFindings());
      let r: ReturnType<typeof session.saving.save>;
      try {
        r = session.saving.save(
          msg.doc,
          msg.recreate === "file" || msg.recreate === "folder" ? { recreate: msg.recreate } : {},
        );
      } catch (e) {
        // A refused Save may have found the file gone and marked it, or
        // changed unseen and said what the watcher would have: show that.
        if (e instanceof UnseenChangeError && e.event) handleFileEvent(e.event);
        broadcastState();
        throw e;
      }
      const m = session.chats.addMessage({
        from: "system",
        type: "info",
        text:
          r.recreated === "folder"
            ? `Saved v${r.version} to ${r.original}, making its folder again.`
            : r.recreated === "file"
              ? `Saved v${r.version} to ${r.original}, recreating the file.`
              : `Saved v${r.version} to ${r.original}.`,
      });
      const wakes = saveWakes(msg.doc, r, findingsBefore);
      emit(
        "saved",
        {
          doc: msg.doc,
          version: r.version,
          original: r.original,
          by: "human",
          ts: m.ts,
          ...(r.recreated ? { recreated: r.recreated } : {}),
          ...(r.unchanged ? { unchanged: true } : {}),
          ...(wakes.because.length > 0 ? { because: wakes.because } : {}),
          ...(wakes.findings ? { findings: wakes.findings } : {}),
        },
        { wake: wakes.because.length > 0 },
      );
      broadcastState();
      return;
    },
    "doc.close": (msg) => {
      session.saving.closeDoc(msg.doc);
      forgetRewrite(msg.doc);
      broadcastState();
      return;
    },
    revert: (msg) => {
      const r = session.reconcile.revert(msg.doc);
      send({
        op: "version.text",
        doc: msg.doc,
        version: r.version,
        text: r.text,
        origin: "remote",
      });
      const m = session.chats.addMessage({
        from: "system",
        type: "info",
        text: `Reverted v${r.version} of ${docName(msg.doc)} to the saved file.`,
      });
      emit("reverted", { doc: msg.doc, version: r.version, by: "human", ts: m.ts });
      broadcastState();
      return;
    },
    "reveal.version": (msg) => {
      // The daemon resolves it, so the surface never names a path outside
      // what the session already owns.
      const target = revealPath(session.documents.readVersion(msg.doc, msg.version).path);
      emit("system", { fact: "reveal", by: "human", path: target, text: `Revealed ${target}` });
      return;
    },
    read: (msg, ws, reply) => {
      reply(ws, {
        op: "version.text",
        doc: msg.doc,
        version: msg.version,
        text: session.documents.readVersion(msg.doc, msg.version).text,
        origin: "load",
      });
      return;
    },
    diff: (msg, ws, reply) => {
      reply(ws, {
        op: "diff",
        ...session.comparePart.compare({
          doc: msg.doc,
          against: msg.against,
          ...(msg.pick ? { pick: true } : {}),
        }),
      });
      return;
    },
    merge: (msg) => {
      const r = session.comparePart.merge({ doc: msg.doc, against: msg.against, hunks: msg.hunks });
      // The buffer the human is looking at must be told: the merge wrote the
      // active version's file, and the editor's text is now behind it.
      send({
        op: "version.text",
        doc: r.slug,
        version: r.version,
        text: r.text,
        origin: "remote",
      });
      const m = session.chats.addMessage({
        from: "system",
        type: "info",
        text: `Took ${r.applied} change${r.applied === 1 ? "" : "s"} from ${sideName(msg.against, session.views.doc(r.slug).name)} into v${r.version} of ${docName(r.slug)}.`,
      });
      emit("merged", {
        doc: r.slug,
        version: r.version,
        against: msg.against,
        hunks: msg.hunks,
        by: "human",
        ts: m.ts,
      });
      broadcastState();
      return;
    },
  };
}
