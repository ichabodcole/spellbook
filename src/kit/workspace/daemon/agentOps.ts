/**
 * THE AGENT'S COMMANDS: an app's own verb from either side (`callVerb`), the
 * agent pointing the human's view at a change, a passage or a heading
 * (`showForAgent`), and every kit command `POST /cmd` takes
 * (`handleAgentCmd`), which answers the structure ops first and names a
 * command it does not know with the list of what it takes. `boot()`
 * (`../server.ts`) builds it after the surface's ops, where its code ran; it
 * has no timers. Tier 5 of the daemon parts
 * (docs/architecture/workspace-session.md).
 */

import { readFileSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import {
  findHeading,
  headingPlainText,
  lineRange,
  nearestHeading,
} from "../../lib/headingAnchor.ts";
import { headingsOf } from "../../lib/headings.ts";
import {
  describeImageImport,
  IMAGE_PREF_KEYS,
  readImageImportSettings,
} from "../../lib/imageImport.ts";
import { IMAGE_SOURCES } from "../../lib/sidecar.ts";
import { linesOf, quoteLabel } from "../anchors";
import { unified } from "../diff";
import type { ClosedBy } from "../events";
import type { History } from "../history";
import type { AgentCmd, DiffHunk, MessageAbout, ShowTarget } from "../protocol";
import { SessionError, sideName, type WorkspaceSession } from "../session";
import type { TaskEngine } from "../tasks";
import { DEFAULT_SNOOZE_MS, waitingOn } from "../waiting";
import type { DaemonCore } from "./core.ts";
import type { DaemonImagesIn } from "./imagesIn.ts";
import { anchorSurfacePaths, edgeKinds, graphOptions } from "./landings.ts";
import type { DaemonLinkFollow } from "./linkFollow.ts";
import type { DaemonMessages } from "./messages.ts";
import type { DaemonPrefs } from "./prefs.ts";
import { isStructureOp, STRUCTURE_OPS } from "./rules.ts";
import type { DaemonSaving } from "./saving.ts";
import type { DaemonStructure } from "./structure.ts";
import type { VerbCall, VerbHandler, WorkspaceContext, WorkspaceDaemonOptions } from "./types.ts";
import type { DaemonViews } from "./views.ts";
import type { DaemonWatching } from "./watching.ts";

/** What the agent's commands are handed: `boot()`'s values and the parts they call, each built before them. */
export type AgentOpsNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "stallMs">;
  ctx: WorkspaceContext;
  /** The app's verbs (`createWorkspaceDaemon`'s map). */
  verbs: Map<string, VerbHandler>;
  engine: TaskEngine;
  /** The context's undo history (`boot()`'s): handed in, since in a module `history` is the DOM's. */
  history: History;
  /** The prefs file (`boot()`'s), named in `image-settings`' answer. */
  prefsFile: string;
  line: DaemonViews["line"];
  announce: DaemonViews["announce"];
  revealPath: DaemonViews["revealPath"];
  /** A document as a chat line names it (`boot()`'s). */
  docName: (slug: string) => string;
  /** Ends the daemon (`createWorkspaceDaemon`'s, set once its promise is made). */
  resolveDone: (v: { code: number; reason: string; by: ClosedBy }) => void;
  prefs: Pick<DaemonPrefs, "readPrefs" | "setPrefs">;
  messages: Pick<DaemonMessages, "viaOf" | "snooze" | "nudge">;
  watching: Pick<DaemonWatching, "syncWatchers" | "tellInvalidJson">;
  imagesIn: Pick<DaemonImagesIn, "addPaths">;
  saving: Pick<DaemonSaving, "activate" | "slugOf" | "mayDeleteVersion" | "afterDelete">;
  structure: Pick<DaemonStructure, "structure">;
  linkFollow: Pick<DaemonLinkFollow, "relink">;
};

/** The agent's commands part `boot()` builds. */
export type DaemonAgentOps = ReturnType<typeof createAgentOps>;

export function createAgentOps(n: AgentOpsNeeds) {
  const {
    core,
    session,
    opts,
    ctx,
    verbs,
    engine,
    history,
    prefsFile,
    line,
    announce,
    revealPath,
    docName,
    resolveDone,
    prefs,
    messages,
    watching,
    imagesIn,
    saving,
    structure,
    linkFollow,
  } = n;
  const { send, emit, broadcastState } = core;
  const { readPrefs, setPrefs } = prefs;
  const { viaOf } = messages;
  const { syncWatchers, tellInvalidJson } = watching;
  const { addPaths } = imagesIn;
  const { activate, slugOf, mayDeleteVersion, afterDelete } = saving;
  const { relink } = linkFollow;

  /** An app's own op, from either side; `null` when the name is not one of its verbs. */
  const callVerb = async (
    name: string,
    args: Record<string, unknown>,
    call: VerbCall,
  ): Promise<{ result: unknown } | null> => {
    const handler = verbs.get(name);
    if (!handler) return null;
    return { result: await handler(ctx, args, call) };
  };

  /**
   * `show`: the agent points the human's view at a change or a passage. Checked
   * first and moved second, so a hunk or a quote that is not there moves
   * nothing. The document becomes the open one, every surface is told where to
   * scroll, and the chat says so: a view that moves on its own must say why.
   */
  const showForAgent = (cmd: Extract<AgentCmd, { op: "show" }>): Record<string, unknown> => {
    const byHunk = cmd.hunk !== undefined;
    const byQuote = typeof cmd.quote === "string" && cmd.quote !== "";
    const byHeading = typeof cmd.heading === "string" && cmd.heading.trim() !== "";
    if ([byHunk, byQuote, byHeading].filter(Boolean).length !== 1)
      throw new SessionError(
        "show needs one of hunk (a change), quote (a passage) or heading (a heading)",
        400,
      );
    /** The heading named in `text`, or a 404 naming the nearest one. */
    const headingIn = (text: string, where: string) => {
      const hs = headingsOf(text);
      const m = findHeading(hs, cmd.heading as string);
      if (m) return m;
      const near = nearestHeading(hs, cmd.heading as string);
      throw new SessionError(
        `${where} has no heading "${cmd.heading}"${
          near ? `; the nearest is "${headingPlainText(near.text)}"` : ""
        }`,
        404,
        hs.map((h) => headingPlainText(h.text)),
      );
    };
    if (byHunk && (!Number.isInteger(cmd.hunk) || (cmd.hunk as number) < 1))
      throw new SessionError(`show: ${String(cmd.hunk)} is not a hunk id`, 400);
    // A path the session does not hold yet is checked before it is opened, so a
    // target that is not there leaves the session as it was. Not held, it has
    // no versions but the copy of its file that opening makes, so it has no
    // change to show; a passage is looked for in the file itself. Then it is
    // opened the way `version-new` opens one, under the same admission rule;
    // the human's view moves only below.
    if (cmd.doc && isAbsolute(cmd.doc) && !session.documents.findDoc(cmd.doc)) {
      if (byHunk)
        throw new SessionError(
          `${basename(cmd.doc)} is not open in this session, so it has no changes to show`,
          404,
          undefined,
          "run: version-new --doc <path>, write the version, then diff and show",
        );
      let onDisk: string;
      try {
        onDisk = readFileSync(cmd.doc, "utf8");
      } catch {
        throw new SessionError(`no document at ${cmd.doc}`, 404);
      }
      if (byHeading) headingIn(onDisk, basename(cmd.doc));
      else if (!onDisk.includes(cmd.quote as string))
        throw new SessionError(
          `${basename(cmd.doc)} does not contain that text: quote it exactly as it appears`,
          404,
        );
      const o = session.documents.openPath(cmd.doc, { focus: false });
      syncWatchers();
      if (o.created)
        emit("doc.opened", {
          doc: o.slug,
          path: session.documents.activePath(o.slug),
          by: "agent",
        });
    }
    const key = cmd.doc ?? session.openDocSlug;
    if (!key) throw new SessionError("no document is open: name one with --doc", 409);
    const d = session.views.doc(slugOf(key), { takesPath: true });

    let target: ShowTarget;
    let said: string;
    let answer: Record<string, unknown>;
    if (byHunk) {
      const against = cmd.against ?? "original";
      const p = session.comparePart.compare({ doc: d.slug, against });
      const hunks = p.diff.hunks;
      const i = hunks.findIndex((h) => h.id === cmd.hunk);
      const side = sideName(against, d.name);
      if (i === -1)
        throw new SessionError(
          hunks.length === 0
            ? `v${d.active} of ${d.slug} has no changes against ${side}`
            : `v${d.active} of ${d.slug} has no hunk ${cmd.hunk} against ${side}: run diff again for the ids`,
          404,
          hunks.map((h) => String(h.id)),
        );
      const h = hunks[i] as DiffHunk;
      target = { doc: d.slug, version: d.active, hunk: h.id, against };
      said = `Agent is showing you change ${i + 1} of ${hunks.length} in ${docName(d.slug)}, v${d.active} compared with ${side}.`;
      answer = { hunk: h.id, of: hunks.length, against, line: h.aFrom + 1 };
    } else if (byHeading) {
      // A heading is pointed at as its whole line: the passage path the
      // surface already marks without selecting or taking focus.
      const text = session.documents.readVersion(d.slug, d.active).text;
      const m = headingIn(text, `v${d.active} of ${d.slug}`);
      const { from, to } = lineRange(text, m.heading.line);
      const quote = text.slice(from, to);
      const name = headingPlainText(m.heading.text);
      target = { doc: d.slug, version: d.active, from, to, quote };
      said = `Agent is showing you the heading "${quoteLabel(name)}" in ${docName(d.slug)}.`;
      answer = {
        heading: name,
        from,
        to,
        line: m.heading.line,
        ...(m.ambiguous ? { ambiguous: true } : {}),
      };
    } else {
      const quote = cmd.quote as string;
      const text = session.documents.readVersion(d.slug, d.active).text;
      const at = text.indexOf(quote);
      if (at === -1)
        throw new SessionError(
          `v${d.active} of ${d.slug} does not contain that text: quote it exactly as it appears`,
          404,
        );
      target = { doc: d.slug, version: d.active, from: at, to: at + quote.length, quote };
      said = `Agent is showing you "${quoteLabel(quote)}" in ${docName(d.slug)}.`;
      answer = { quote, from: at, to: at + quote.length, line: linesOf(text, at, at + 1).from };
    }

    if (session.openDocSlug !== d.slug) {
      session.documents.openSlug(d.slug);
      broadcastState();
    }
    send({ op: "show", ...target });
    line(said);
    // How many pages were told: none means nobody saw it, and the agent should
    // say so in words instead.
    return { doc: d.slug, version: d.active, ...answer, surfaces: core.sockets().size };
  };

  // --- agent commands (POST /cmd) -----------------------------------------------
  const handleAgentCmd = async (cmd: AgentCmd): Promise<Record<string, unknown>> => {
    if (isStructureOp(cmd)) return structure.structure(anchorSurfacePaths(cmd), "agent");
    switch (cmd.op) {
      case "doctor": {
        const list = session.views.checkup();
        return { findings: list, count: list.length };
      }
      case "search":
        return { ...session.searchPart.search(cmd) };
      case "backlinks": {
        const edge = edgeKinds(cmd.edge, "backlinks");
        return { ...session.linkReports.backlinks(cmd.doc, edge ? { edge } : {}) };
      }
      case "link.check": {
        const edge = edgeKinds(cmd.edge, "link-check");
        return { ...session.linkCheckPart.linkCheck(edge ? { edge } : {}) };
      }
      case "graph": {
        const { op: _op, ...opts } = cmd;
        return { ...session.linkReports.linkGraph(graphOptions(opts)) };
      }
      case "profiles":
        return { ...session.profilesPart.profiles() };
      case "profile":
        return { ...session.profilesPart.documentProfile(cmd.doc) };
      case "profile.check":
        return { ...session.profilesPart.profileCheck() };
      case "relations":
        return { ...session.relationsPart.relations() };
      case "image.settings": {
        // The app's image import settings: read, or set the ones given. The
        // user's preference, so a change by the agent is said in the chat.
        const given: Record<string, string> = {};
        for (const [field, key] of Object.entries(IMAGE_PREF_KEYS)) {
          const v = cmd[field as keyof typeof IMAGE_PREF_KEYS];
          if (v !== undefined) given[key] = String(v).trim();
        }
        const before = readImageImportSettings(readPrefs());
        // Refused whole, before anything is written, when any value is bad.
        if (Object.keys(given).length > 0) setPrefs(given);
        const settings = readImageImportSettings(readPrefs());
        const changed = JSON.stringify(before) !== JSON.stringify(settings);
        if (changed) {
          // Each change named, so one the summary does not show (a quality
          // while the format is kept) is still said.
          const what = [
            ...(before.format !== settings.format
              ? [settings.format === "webp" ? "convert to WebP" : "keep the format they come in"]
              : []),
            ...(before.quality !== settings.quality ? [`quality ${settings.quality}`] : []),
            ...(before.maxSide !== settings.maxSide
              ? [
                  settings.maxSide === null
                    ? "no limit on size"
                    : `longest side ${settings.maxSide} px`,
                ]
              : []),
          ];
          line(
            `Agent changed the image import settings: ${what.join(", ")}. Images brought in are now ${describeImageImport(settings)}.`,
          );
        }
        return { settings, summary: describeImageImport(settings), changed, file: prefsFile };
      }
      case "image.describe": {
        const source = cmd.source ?? "user";
        if (!(IMAGE_SOURCES as readonly string[]).includes(source))
          throw new SessionError(
            `describe-image: --source must be one of ${IMAGE_SOURCES.join(", ")}`,
            400,
            [...IMAGE_SOURCES],
          );
        const made = session.imageImport.describeImage(cmd.image, source);
        syncWatchers();
        // Undone like any creation: the empty description is the session's own.
        // On the one undo stack, as every structure act is, the agent's
        // included (`new-doc`, `rename`, `move`). Its undo sends the
        // description to the Trash only while it is still the skeleton.
        history.did({
          label: `created ${basename(made.path)}`,
          inverse: { kind: "delete", path: made.path, dir: false, unchanged: made.hash },
        });
        announce(
          `Agent started a description of ${session.places.display(made.image)}, in ${session.places.display(made.path)}.`,
          { fact: "image.describe", by: "agent", path: made.path, image: made.image },
        );
        const o = session.documents.openPath(made.path, { focus: false });
        if (o.created)
          emit("doc.opened", {
            doc: o.slug,
            path: session.documents.activePath(o.slug),
            by: "agent",
          });
        const label = cmd.label ?? "Description";
        const v = session.documents.newVersion({ doc: o.slug, label, by: "agent" });
        line(
          `Agent created v${v.version.n} of ${docName(v.slug)} from v${v.version.fromVersion}: ${label}.`,
        );
        emit("version.created", {
          doc: v.slug,
          version: v.version.n,
          fromVersion: v.version.fromVersion,
          label,
          by: "agent",
          path: v.version.path,
        });
        broadcastState();
        return {
          image: made.image,
          sidecar: made.path,
          doc: v.slug,
          version: v.version.n,
          from: v.version.fromVersion,
          path: v.version.path,
        };
      }
      case "reveal": {
        const target = revealPath(cmd.path);
        emit("system", { fact: "reveal", by: "agent", path: target, text: `Revealed ${target}` });
        return { path: target, revealed: true };
      }
      case "version.delete": {
        await mayDeleteVersion(cmd.doc, cmd.version, "agent");
        const r = session.documents.deleteVersion({ doc: cmd.doc, version: cmd.version });
        await afterDelete(r.slug, r.version, "agent");
        line(`Agent deleted v${r.version} of ${docName(r.slug)}${r.label ? `: ${r.label}` : ""}.`);
        emit("version.deleted", { doc: r.slug, version: r.version, by: "agent" });
        return { doc: r.slug, version: r.version, remaining: r.remaining };
      }
      case "note.add": {
        const r = session.notes.addNote({
          doc: cmd.doc,
          body: cmd.body,
          by: "agent",
          quote: cmd.quote,
        });
        line(`Agent noted "${quoteLabel(r.note.quote)}" on ${docName(r.slug)}.`);
        // The agent's own acts on notes stay on the log and off its tail: it
        // knows what it just did, and its reply already says it.
        emit("note.added", { doc: r.slug, note: r.note.id, by: "agent" }, { wake: false });
        return { doc: r.slug, note: r.note.id, quote: r.note.quote };
      }
      case "notes": {
        const r = session.notes.notesOf({ doc: cmd.doc, ...(cmd.all ? { all: true } : {}) });
        return { doc: r.slug, notes: r.notes };
      }
      case "note.reply": {
        // The agent's answer to a note: a message about it, shown with the
        // note. It answers this note's wait and the chat's, no other note's.
        const r = session.notes.replyToNote({ doc: cmd.doc, id: cmd.id, text: cmd.body });
        broadcastState();
        return { id: r.message.id, doc: r.slug, note: r.note.id };
      }
      case "note.edit": {
        // Only the agent's own note: the session refuses one in the human's
        // words, naming `note-reply`. A rewrite answers the note
        // (`notesWaiting`): an act on this note, seen on this note.
        const r = session.notes.editNote({ doc: cmd.doc, id: cmd.id, body: cmd.body, by: "agent" });
        if (!r.changed) return { doc: r.slug, note: r.note.id, body: r.note.body, unchanged: true };
        line(`Agent rewrote a note on ${docName(r.slug)}: "${quoteLabel(r.note.quote)}".`);
        emit(
          "system",
          { fact: "note.edited", doc: r.slug, note: r.note.id, by: "agent" },
          { wake: false },
        );
        return { doc: r.slug, note: r.note.id, body: r.note.body };
      }
      case "note.resolve": {
        const r = session.notes.resolveNote({
          doc: cmd.doc,
          id: cmd.id,
          resolved: cmd.resolved,
          by: "agent",
        });
        line(
          `Agent ${cmd.resolved ? "resolved" : "reopened"} a note on ${docName(r.slug)}: "${quoteLabel(r.note.quote)}".`,
        );
        emit(
          "note.resolved",
          { doc: r.slug, note: r.note.id, by: "agent", resolved: r.note.resolved },
          { wake: false },
        );
        return { doc: r.slug, note: r.note.id, resolved: r.note.resolved };
      }
      case "working": {
        // The snooze. It does not post to the chat: an agent saying "still
        // working" in the conversation is a reply, and it can do that with
        // `say`. This is the quieter thing, for when there is nothing to
        // report yet but the alarm should stop.
        const ms = cmd.seconds !== undefined ? cmd.seconds * 1000 : DEFAULT_SNOOZE_MS;
        const acknowledgedUntil = Date.now() + Math.max(0, ms);
        messages.snooze(acknowledgedUntil);
        // Whatever is pending is acknowledged, so it is never nudged again.
        const w = waitingOn(session.chats.messages(), Date.now(), {
          acknowledgedUntil,
          stallMs: opts.stallMs,
        });
        if (w) messages.nudge(w.messageId);
        broadcastState();
        return {
          until: new Date(acknowledgedUntil).toISOString(),
          seconds: Math.round(Math.max(0, ms) / 1000),
          ...(w ? { waiting: w.messageId } : {}),
        };
      }
      case "task.create": {
        // A task the agent creates is announced as a chat message from the
        // agent and keeps that message's id, so the two stay one thing: the
        // conversation reads as a narrative and the list reads as state. The
        // agent is starting it, so it is `running` from the first moment.
        const title = cmd.title.trim();
        if (!title) throw new SessionError("a task needs to say what the work is", 400);
        // Checked before the announcement is posted, so a refusal leaves no
        // orphan line in the chat.
        if (cmd.parent) session.taskList.task(cmd.parent);
        const m = session.chats.addMessage({ from: "agent", type: "message", text: title });
        const t = engine.create({
          title,
          by: "agent",
          status: "running",
          messageId: m.id,
          ...(cmd.detail ? { detail: cmd.detail } : {}),
          ...(cmd.parent ? { parent: cmd.parent } : {}),
        });
        return { task: t.id, title: t.title, status: t.status, message_id: m.id };
      }
      case "task.status": {
        const t = engine.setDetail(cmd.id, cmd.detail, "agent");
        return { task: t.id, status: t.status, detail: t.detail };
      }
      case "task.done": {
        const r = engine.finish(
          cmd.id,
          cmd.failed ? "failed" : "done",
          cmd.failed ? { detail: cmd.outcome } : { outcome: cmd.outcome },
          "agent",
        );
        return { task: r.task.id, status: r.task.status, already: r.already };
      }
      case "task.cancel": {
        const r = engine.cancel(cmd.id, "agent");
        return { task: r.task.id, status: r.task.status, already: r.already };
      }
      case "diff": {
        const p = session.comparePart.compare({ doc: cmd.doc, against: cmd.against });
        return {
          doc: p.doc,
          active: p.active,
          against: p.against,
          same: p.diff.same,
          coarse: p.diff.coarse,
          hunks: p.diff.hunks,
          unified: unified(p.diff, {
            from: `v${p.active}`,
            to: sideName(p.against, session.views.doc(p.doc).name),
            ...(cmd.context === undefined ? {} : { context: cmd.context }),
          }),
        };
      }
      case "merge": {
        const r = session.comparePart.merge({
          doc: cmd.doc,
          against: cmd.against,
          hunks: cmd.hunks,
          json: "refuse",
        });
        send({
          op: "version.text",
          doc: r.slug,
          version: r.version,
          text: r.text,
          origin: "remote",
        });
        line(
          `Agent took ${r.applied} change${r.applied === 1 ? "" : "s"} from ${sideName(cmd.against, session.views.doc(r.slug).name)} into v${r.version} of ${docName(r.slug)}.`,
        );
        emit("merged", {
          doc: r.slug,
          version: r.version,
          against: cmd.against,
          hunks: cmd.hunks,
          by: "agent",
        });
        return { doc: r.slug, version: r.version, applied: r.applied };
      }
      case "show":
        return showForAgent(cmd);
      case "context.add": {
        const added = addPaths(cmd.paths);
        return { entries: added.map((a) => ({ ...a.entry, added: a.added })) };
      }
      case "version.new": {
        // The agent may name a doc the human has not opened, by absolute path
        // (the CLI resolves it against its own cwd); it is opened implicitly
        // under the same admission rule as the surface's `open` (a
        // document-type file inside a context entry) without moving the human's
        // open document.
        if (cmd.doc && isAbsolute(cmd.doc) && !session.documents.findDoc(cmd.doc)) {
          const o = session.documents.openPath(cmd.doc, { focus: false });
          syncWatchers();
          if (o.created)
            emit("doc.opened", {
              doc: o.slug,
              path: session.documents.activePath(o.slug),
              by: "agent",
            });
        }
        if (cmd.body !== undefined && typeof cmd.body !== "string")
          throw new SessionError("version.new: body must be text", 400);
        const r = session.documents.newVersion({
          doc: cmd.doc,
          from: cmd.from,
          label: cmd.label,
          ...(cmd.body !== undefined ? { body: cmd.body } : {}),
          by: "agent",
        });
        line(
          `Agent created v${r.version.n} of ${docName(r.slug)} from v${r.version.fromVersion}${cmd.label ? `: ${cmd.label}` : ""}.`,
        );
        // Written in the same act, so no file event carries it: say here what
        // the watcher says of a JSON version that does not parse.
        if (cmd.body !== undefined) tellInvalidJson(r.slug, r.version.n);
        emit("version.created", {
          doc: r.slug,
          version: r.version.n,
          fromVersion: r.version.fromVersion,
          ...(cmd.label ? { label: cmd.label } : {}),
          by: "agent",
          path: r.version.path,
        });
        return {
          doc: r.slug,
          version: r.version.n,
          from: r.version.fromVersion,
          path: r.version.path,
          written: cmd.body !== undefined,
        };
      }
      case "say": {
        // Only what an agent's message may point at: a note. The rest of
        // `MessageAbout` is the human's (`refs`, `docs`, a subject and a
        // passage are what the human pointed at), so it is dropped, not
        // stored as sent, and so is any other key sent (the retired
        // `entryIds` among them).
        const raw = cmd.about as Partial<MessageAbout> | null | undefined;
        const noteId = typeof raw?.noteId === "string" && raw.noteId ? raw.noteId : undefined;
        const about: Pick<MessageAbout, "noteId"> | undefined = noteId ? { noteId } : undefined;
        const { via, advice } = viaOf(cmd.via, "agent");
        const m = session.chats.addMessage({
          from: "agent",
          type: "message",
          text: cmd.text,
          ...(about ? { about } : {}),
          ...(via ? { via } : {}),
        });
        broadcastState();
        // Stored as sent; one outside the list is answered, not refused.
        return { id: m.id, ...(advice.length > 0 ? { warning: advice.join(" ") } : {}) };
      }
      case "activate":
        return activate(cmd.doc, cmd.version, "agent");
      case "relink":
        return relink("agent");
      case "close":
        resolveDone({ code: 0, reason: "close", by: "agent" });
        return {};
      default:
        throw new SessionError(
          `unrecognised command ${JSON.stringify((cmd as { op?: unknown }).op)}: nothing was applied`,
          400,
          [
            "context.add",
            "version.new",
            "say",
            "activate",
            "close",
            "doctor",
            "search",
            "backlinks",
            "link.check",
            "graph",
            "profiles",
            "profile",
            "profile.check",
            "relations",
            "image.describe",
            "image.settings",
            "reveal",
            ...STRUCTURE_OPS,
            ...verbs.keys(),
          ],
        );
    }
  };

  return { callVerb, showForAgent, handleAgentCmd };
}
