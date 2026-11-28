/**
 * THE DAEMON'S MESSAGES: the chat on the agent's tail. The snooze the agent
 * asked for and the messages already nudged, what a human message is about
 * (its subject and refs, with their advisories: `aboutFor`), a `say`'s `via`
 * (`viaOf`), whether a save asks anything of the agent (`saveWakes`), and the
 * reply hint a human message goes out with (`pickReplyHint`). `boot()`
 * (`../server.ts`) builds it after presence. Tier 2 of the daemon parts
 * (docs/architecture/workspace-session.md): it imports no other part at run
 * time. The snooze, the messages nudged and the proposals a save has woken
 * the agent for are its own.
 */

import type { Finding } from "../doctor";
import type { SaveWake } from "../events";
import {
  cleanVia,
  KIT_REF_ROLES,
  KIT_VIA,
  MAX_REFS,
  refRole,
  roleAdvisory,
  VIA_MAX,
  viaAdvisory,
} from "../messageParts";
import type { MessageAbout, MessageRef, Selection } from "../protocol";
import type { AppDeclaration, WorkspaceSession } from "../session";
import { replyHint } from "../waiting";
import { findingsKey, messageOf } from "./rules.ts";
import type { MessageHintInput, WorkspaceDaemonOptions } from "./types.ts";

/** What messages are handed: `boot()`'s values, the held selection, and `activeOf` as an arrow. */
export type MessagesNeeds = {
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "via" | "refRoles" | "messageHint">;
  app: AppDeclaration;
  sessionId: string;
  heldSelection: () => Selection | null;
  /** A document's active version, or the open document's; null for none. */
  activeOf: (doc?: string) => { doc: string; version: number; path: string | null } | null;
};

/** The messages part `boot()` builds. */
export type DaemonMessages = ReturnType<typeof createMessages>;

export function createMessages(n: MessagesNeeds) {
  const { session, opts, app, sessionId, heldSelection, activeOf } = n;

  /**
   * The snooze the agent asked for, and the messages already nudged.
   *
   * One nudge per message is the whole anti-nag rule: a message id enters
   * `nudged` the first time it is reported, or the moment the agent snoozes
   * it, and never leaves. A snooze expiring therefore changes what the human
   * sees (back to "may be stuck", because they are owed the truth) without
   * pinging the agent again.
   *
   * In memory, not in the manifest, deliberately: a restored session whose
   * human was left waiting should tell the agent that arrives.
   */
  let acknowledgedUntil: number | undefined;
  const nudged = new Set<string>();

  const viaKnown: readonly string[] = [...KIT_VIA, ...(opts.via ?? [])];
  const rolesKnown: readonly string[] = [...KIT_REF_ROLES, ...(opts.refRoles ?? [])];

  /**
   * The refs a message draws on, from what the page sent: each kept only when
   * its path is a document or image in the session's context (the agent
   * reads it), canonical; one naming the subject is dropped, and so is a
   * second with the same path. At most `MAX_REFS`. Dedup is against the
   * kit's subject only, never an app's `about` part. What was dropped as
   * outside the context or past the cap is counted, for the advisory; one
   * naming the subject, or a repeat, is no loss and is not.
   */
  const refsFor = (
    raw: unknown,
    subject: ReadonlySet<string>,
  ): { refs: MessageRef[]; outside: number; over: number } => {
    if (!Array.isArray(raw)) return { refs: [], outside: 0, over: 0 };
    const given = raw.filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
    // One read of the context for the whole list, however many refs it holds.
    const kept = session.linkResolve.contextDocEach(given.map((r) => r.path));
    const refs: MessageRef[] = [];
    const seen = new Set<string>();
    let outside = 0;
    let over = 0;
    given.forEach((ref, i) => {
      const path = kept[i];
      if (!path) {
        outside++;
        return;
      }
      if (subject.has(path) || seen.has(path)) return;
      seen.add(path);
      if (refs.length === MAX_REFS) {
        over++;
        return;
      }
      refs.push({
        path,
        ...(typeof ref.doc === "string" ? { doc: ref.doc } : {}),
        ...(typeof ref.version === "number" ? { version: ref.version } : {}),
        ...(typeof ref.role === "string" ? { role: ref.role } : {}),
        ...(typeof ref.label === "string" ? { label: ref.label } : {}),
        ...(typeof ref.text === "string" ? { text: ref.text } : {}),
      });
    });
    return { refs, outside, over };
  };

  /** The subject's own paths: its file, and a document's original beside its version's. */
  const subjectPaths = (about: MessageAbout): Set<string> => {
    const paths = new Set<string>();
    if (about.path) paths.add(about.path);
    if (about.doc) {
      const d = session.documents.findDoc(about.doc);
      if (d) paths.add(d.original);
    }
    return paths;
  };

  /**
   * What a human message is about, and what it is answered with: the
   * advisories for a subject named outside the context, refs dropped, and a
   * role outside the app's list. They ride the tail's message as `warning`.
   */
  const aboutFor = (
    withSelection: boolean,
    extra?: Pick<MessageAbout, "noteId" | "path" | "refs">,
  ): { about: MessageAbout | undefined; advice: string[] } => {
    const advice: string[] = [];
    // A backstop: every path that moves the open document or its version
    // broadcasts first, and the broadcast's read has already dropped a stale
    // selection. It reads through the rule anyway, for the path somebody adds
    // without a broadcast.
    const sel = withSelection ? heldSelection() : null;
    // With no selection the page may name the subject itself, a whole
    // document or image (an open image, a document a view points at): kept
    // only when it is in the session's context. A document the session holds
    // is said as its active version, as the open document is. One named
    // outside the context is no subject at all: the human pointed at it, so
    // the open document would be the wrong answer.
    const asked = !sel && typeof extra?.path === "string" ? extra.path : undefined;
    const named = asked !== undefined ? session.linkResolve.contextDocEach([asked])[0] : undefined;
    if (asked !== undefined && !named)
      advice.push(
        `the subject ${JSON.stringify(asked)} is not a document or image in the session's context: the message names no subject.`,
      );
    const namedDoc = named ? session.documents.findDoc(named) : undefined;
    // With nothing named and no selection, an open image is the subject before
    // the document behind it.
    const image = !sel && asked === undefined ? session.openImagePath : null;
    const active = sel
      ? activeOf(sel.doc)
      : asked !== undefined
        ? namedDoc
          ? activeOf(namedDoc.slug)
          : null
        : image
          ? null
          : activeOf();
    const wholePath = named && !namedDoc ? named : image;
    const about: MessageAbout = {
      ...(active
        ? {
            doc: active.doc,
            version: active.version,
            ...(active.path ? { path: active.path } : {}),
          }
        : wholePath
          ? { path: wholePath }
          : {}),
      ...(sel
        ? {
            doc: sel.doc,
            version: sel.version,
            path: sel.path,
            fromLine: sel.fromLine,
            toLine: sel.toLine,
            text: sel.text,
          }
        : {}),
      ...(extra?.noteId ? { noteId: extra.noteId } : {}),
    };
    const { refs, outside, over } = refsFor(extra?.refs, subjectPaths(about));
    if (refs.length > 0) about.refs = refs;
    if (outside > 0)
      advice.push(
        `${outside} ${outside === 1 ? "ref was" : "refs were"} dropped: not a document or image in the session's context.`,
      );
    if (over > 0)
      advice.push(
        `${over} ${over === 1 ? "ref was" : "refs were"} dropped past the first ${MAX_REFS}.`,
      );
    const role = roleAdvisory(refs.map(refRole), rolesKnown);
    if (role) advice.push(role);
    return { about: Object.keys(about).length > 0 ? about : undefined, advice };
  };

  /** A `say`'s `via`, as stored: cut to its length, with the advisories it earns. */
  const viaOf = (
    raw: unknown,
    by: "human" | "agent" = "human",
  ): { via: string | undefined; advice: string[] } => {
    const { via, cut } = cleanVia(raw);
    const advice: string[] = [];
    if (cut)
      advice.push(
        `via was longer than ${VIA_MAX} characters: it was cut to ${JSON.stringify(via)}.`,
      );
    const unknown = viaAdvisory(via, viaKnown, cut ? "cut" : "as sent");
    if (unknown) advice.push(unknown);
    // Every value past `chat` names a button the human presses: from the
    // agent it says something that did not happen. Stored, never refused.
    if (by === "agent" && via !== undefined && via !== "chat" && viaKnown.includes(via))
      advice.push(
        `via ${JSON.stringify(via)} is a button the human presses: the message was stored with it, and shows as if pressed. Leave via out (or "chat") for your own messages.`,
      );
    return { via, advice };
  };

  /**
   * Whether the human's save asks anything of the agent (`saved` in
   * `events.ts`), and why. Never when it changed nothing on disk. Otherwise,
   * when it may overtake the agent's work in flight: a version of this
   * document the agent made after the one saved (a proposal not taken yet;
   * once per proposal), a running task the agent is working, its own or a
   * human's it picked up (tasks name no document, so any counts; a daemon's
   * render does not), or a note of the
   * human's on this document still open (the agent is answering it). Or when
   * the saved file is a profile or relations file and the save changed the
   * profile or relation findings the agent reports.
   */
  /** The agent proposals a save has already woken the agent for, `<slug>:<n>`. */
  const toldOfProposal = new Set<string>();
  const saveWakes = (
    slug: string,
    r: { unchanged?: true },
    findingsBefore: string,
  ): { because: SaveWake[]; findings?: Finding[] } => {
    if (r.unchanged) return { because: [] };
    const because: SaveWake[] = [];
    const d = session.views.doc(slug);
    // Once per proposal: the first save that may overtake it says so, and the
    // saves after it, while it still sits there untaken, do not.
    const fresh = d.versions.filter(
      (v) => v.by === "agent" && v.n > d.active && !toldOfProposal.has(`${d.slug}:${v.n}`),
    );
    if (fresh.length > 0) {
      for (const v of fresh) toldOfProposal.add(`${d.slug}:${v.n}`);
      because.push("version");
    }
    // The agent's work: a task running that is not the daemon's. Only a
    // runner's task is `by: "daemon"`, and only the agent moves anyone else's
    // task to running (its own, or a human's it picked up with task-status).
    if (session.taskList.tasks().some((t) => t.status === "running" && t.by !== "daemon"))
      because.push("task");
    if (d.notes.some((n) => n.by === "human" && !n.resolved)) because.push("note");
    const after = session.views.reportedFindings();
    if (findingsKey(after) !== findingsBefore) {
      because.push("findings");
      return { because, findings: after };
    }
    return { because };
  };

  /** The slot's hint, or the fixed one when it has none or fails: the message goes out regardless. */
  const pickReplyHint = (input: MessageHintInput): string => {
    try {
      const picked = opts.messageHint?.(input);
      if (typeof picked === "string" && picked.trim() !== "") return picked;
    } catch (e) {
      process.stderr.write(`${app.name}: messageHint failed: ${messageOf(e)}\n`);
    }
    return replyHint(sessionId);
  };

  return {
    /** Until when the agent snoozed the waits. */
    acknowledgedUntil: () => acknowledgedUntil,
    /** The agent snoozed the waits until `until` (`Date.now()` time). */
    snooze: (until: number): void => {
      acknowledgedUntil = until;
    },
    /** Whether the agent was nudged for this message. */
    nudged: (messageId: string): boolean => nudged.has(messageId),
    /** The agent was nudged for this message, or snoozed it: it is never nudged again. */
    nudge: (messageId: string): void => {
      nudged.add(messageId);
    },
    aboutFor,
    viaOf,
    saveWakes,
    pickReplyHint,
  };
}
