/**
 * THE DAEMON'S SAVING: switching a document's version (`activate`, and the
 * recent switches an edit typed late is checked against), deleting a version
 * (asked of the app first, `mayDeleteVersion`, and tidied after,
 * `afterDelete`), and the human's text reaching a version: the edit relay to
 * the other surfaces (`relayEdit`, with the newest edit each surface sent,
 * `markEditTaken`), `editActive` and `editLeft`. `boot()` (`../server.ts`)
 * builds it where the switches were kept; it has no timers. Tier 3 of the
 * daemon parts (docs/architecture/workspace-session.md): it takes the kernel,
 * the views' `announce` and watching's `announceOutside`, one way.
 */

import type { ServerOp } from "../protocol";
import { SessionError, type WorkspaceSession } from "../session";
import type { Actor } from "../tasks";
import type { DaemonCore } from "./core.ts";
import { LATE_EDIT_MS, messageOf } from "./rules.ts";
import type { WorkspaceContext, WorkspaceDaemonOptions } from "./types.ts";
import type { DaemonViews } from "./views.ts";
import type { DaemonWatching } from "./watching.ts";

/** What saving is handed: the kernel, `boot()`'s values, the views' `announce`, watching's `announceOutside`, and an arrow to what is built later. */
export type SavingNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "hooks" | "appState">;
  ctx: WorkspaceContext;
  announce: DaemonViews["announce"];
  announceOutside: DaemonWatching["announceOutside"];
  /** A document as a chat line names it for the human. */
  docName: (slug: string) => string;
  /** Forget a rewrite of the old active version (the link following's). */
  forgetRewrite: (slug: string) => void;
};

/** The saving part `boot()` builds. */
export type DaemonSaving = ReturnType<typeof createSaving>;

export function createSaving(n: SavingNeeds) {
  const { core, session, opts, ctx, announce, announceOutside, docName, forgetRewrite } = n;
  const { send, emit, broadcastState, scheduleEditBroadcast } = core;

  /**
   * Each document's recent switches: the version that was active just before,
   * who switched and when. Only an edit to one of these versions, within
   * `LATE_EDIT_MS` of its switch, is taken late (`editLeft`). In memory only.
   */
  const switches = new Map<string, { from: number; by: "human" | "agent"; at: number }[]>();
  const recordSwitch = (slug: string, from: number, by: "human" | "agent") => {
    const now = performance.now();
    const recent = (switches.get(slug) ?? []).filter((x) => now - x.at < LATE_EDIT_MS);
    recent.push({ from, by, at: now });
    switches.set(slug, recent);
  };
  /** The switch that just left `version`, if it is recent enough for an edit typed there to be taken. */
  const switchLeaving = (slug: string, version: number) => {
    const now = performance.now();
    return (switches.get(slug) ?? [])
      .filter((x) => x.from === version && now - x.at < LATE_EDIT_MS)
      .at(-1);
  };
  const activate = (doc: string | undefined, version: number, by: "human" | "agent") => {
    // Another version active: a rewrite of the old one is nothing its edits rebase onto.
    if (doc !== undefined) forgetRewrite(doc);
    const r = session.documents.activate({
      doc,
      version,
      ...(by === "agent" ? { json: "refuse" } : {}),
    });
    recordSwitch(r.slug, r.previous, by);
    const view = session.views.doc(r.slug);
    const path = view.versions.find((v) => v.n === version)?.path ?? null;
    send({
      op: "version.text",
      doc: r.slug,
      version,
      text: session.documents.readVersion(r.slug, version).text,
      origin: "load",
    });
    const m = session.chats.addMessage({
      from: "system",
      type: "info",
      text: `${by === "agent" ? "Agent" : "You"} made v${version} of ${docName(r.slug)} active (was v${r.previous}).`,
    });
    emit("activated", { by, doc: r.slug, version, previous: r.previous, path, ts: m.ts });
    broadcastState();
    return { doc: r.slug, version, previous: r.previous, path };
  };

  /** The slug a version delete is about, resolved the way the session resolves it. */
  const slugOf = (doc: string | undefined): string => {
    const want = doc ?? session.openDocSlug ?? "";
    return session.documents.findDoc(want)?.slug ?? want;
  };
  const mayDeleteVersion = async (
    doc: string | undefined,
    version: number,
    by: Actor,
  ): Promise<void> => {
    // The kit's own checks first (the document and version exist, and the
    // version is not active): its message wins, and the app's hook is never
    // asked about a delete that could not happen anyway.
    const slug = session.documents.checkDeletable({ doc, version });
    const check = opts.hooks?.beforeVersionDelete;
    if (!check) return;
    const r = await check(slug, version, ctx, { by });
    if (!r.allow)
      throw new SessionError(r.reason ?? `v${version} of ${slugOf(doc)} may not be deleted`, 409);
  };

  /**
   * The app's tidy-up after a delete. The version is already gone, so a hook that
   * throws must not skip the chat line and the event that follow: it is reported
   * as a system line instead.
   */
  const afterDelete = async (slug: string, version: number, by: Actor): Promise<void> => {
    try {
      await opts.hooks?.afterVersionDelete?.(slug, version, ctx, { by });
    } catch (e) {
      announce(
        `Deleted v${version} of ${docName(slug)}, but tidying up after it failed: ${messageOf(e)}`,
        {},
        `Deleted v${version} of ${slug}, but tidying up after it failed: ${messageOf(e)}`,
      );
    }
  };

  /** The `rid` of the newest `edit` each surface sent that the daemon has answered, taken or refused (`editSeen`). */
  const editTaken = new WeakMap<import("bun").ServerWebSocket<unknown>, string | number>();

  /**
   * The text a surface's edit left, to every other surface: a second tab on
   * the version shows what the first typed. The typing surface is not sent
   * its own text back, unless it was rebased onto a rewrite (`rev`), which it
   * must take. Each frame carries what the daemon had taken from its
   * receiver (`editSeen`), so a surface whose own edit is still on its way
   * keeps its text: that edit is taken next and sent on in turn.
   */
  const relayEdit = (
    from: import("bun").ServerWebSocket<unknown>,
    doc: string,
    version: number,
    text: string,
    rev: number | undefined,
  ) => {
    const frame = {
      op: "version.text",
      doc,
      version,
      text,
      origin: "remote",
      ...(rev !== undefined ? { rev } : {}),
    } satisfies ServerOp;
    // The text is serialized once; only the stamp differs per surface.
    const head = JSON.stringify(frame).slice(0, -1);
    for (const ws of core.sockets()) {
      if (ws === from && rev === undefined) continue;
      try {
        ws.send(`${head},"editSeen":${JSON.stringify(editTaken.get(ws) ?? null)}}`);
      } catch {
        /* socket closed */
      }
    }
  };

  /**
   * The human's text reaches the active version: the editor's `edit` (`from`,
   * the surface that typed it), and an app writing what it holds (`ctx.edit`,
   * which tells the surfaces itself). `rev`: the edit was rebased onto a link
   * rewrite, and every editor is told the text kept.
   */
  const editActive = (
    doc: string,
    version: number,
    text: string,
    rev?: number,
    from?: import("bun").ServerWebSocket<unknown>,
  ) => {
    const r = session.documents.edit(doc, version, text);
    if (from) relayEdit(from, doc, version, text, rev);
    else if (rev !== undefined)
      send({ op: "version.text", doc, version, text, origin: "remote", rev });
    if (r.preserved) {
      const d = session.views.doc(doc);
      announceOutside(
        d.slug,
        version,
        session.documents.activePath(d.slug) ?? "",
        r.preserved.n,
        r.preserved.path,
      );
    } else if (r.dirtyChanged) broadcastState();
    else if (opts.appState) scheduleEditBroadcast();
  };

  /**
   * The human's edit to a version that is no longer active: the switch
   * overtook it in the client's pause, which only the human's own switch can
   * prevent (its client sends the edit first). The edit is saved where it was
   * typed, or kept as a version of its own (`session.documents.editLeft`),
   * and the human is told in the chat. The agent is not: nothing on its tail
   * asks it to act, and the version it moved to is untouched.
   */
  const editLeft = (doc: string, version: number, text: string, by: "human" | "agent") => {
    const r = session.documents.editLeft(doc, version, text);
    const d = session.documents.findDoc(doc);
    if (!d) return;
    const name = `v${version} of ${session.places.display(d.original)}`;
    const why = r.kept === "changed" ? "changed" : "was deleted";
    // The human's own switch (a key typed after the click, before the switch
    // was seen) is said as theirs; the agent's names the agent.
    const said =
      by === "agent"
        ? r.kept === null
          ? `Your last edit was saved to ${name}; the agent made v${d.active} active.`
          : `Your last edit to ${name} was kept as v${r.saved}, because v${version} ${why} after the switch; the agent made v${d.active} active.`
        : r.kept === null
          ? `Your last edit was saved to ${name} before you switched to v${d.active}.`
          : `Your last edit to ${name} was kept as v${r.saved}, because v${version} ${why} after you switched to v${d.active}.`;
    session.chats.addMessage({ from: "system", type: "info", text: said });
    broadcastState();
  };

  return {
    recordSwitch,
    switchLeaving,
    activate,
    slugOf,
    mayDeleteVersion,
    afterDelete,
    editActive,
    editLeft,
    /** A surface's `edit` is the daemon's to answer from here: the stamp on what it is sent next (`editSeen`). */
    markEditTaken: (ws: import("bun").ServerWebSocket<unknown>, rid: string | number) => {
      editTaken.set(ws, rid);
    },
  };
}
