/**
 * THE DAEMON'S LINKS THAT FOLLOW: the offer to update the links the last
 * rename, move or `set.make` broke (`relinkOffer`, as the pages see it
 * `relinkView`), accepting it as part of that act (`relink`), the words and
 * facts for links broken and rewritten, the editor following a rewrite it
 * had not seen (`followRewrite`, `followedEdit`, `forgetRewrite`), and undo
 * and redo of the daemon's own acts (`applyInverse`), with the links they
 * carried and what a redo broke again. It is handed structure's names for
 * what an act acted on; structure is handed its functions as arrows.
 * `boot()` (`../server.ts`) builds it right after structure; it has no
 * timers (a rewrite's follow ends by age, read when an edit arrives). Tier 4
 * of the daemon parts (docs/architecture/workspace-session.md): it takes the
 * kernel, the views' `announce`, watching's `handleFileEvent` and the Trash,
 * one way.
 */

import { basename, dirname } from "node:path";
import { linkPlacesText } from "../../lib/bundles.ts";
import {
  type Act,
  type Follow,
  FollowError,
  type History,
  type Inverse,
  type LinkEdit,
  reverseLinkEdits,
} from "../history";
import type { DocLinkFixes, RelinkOffer, WikiBreak } from "../protocol";
import { type AppDeclaration, SessionError, type WorkspaceSession } from "../session";
import type { DaemonCore } from "./core.ts";
import { rebaseLines } from "./landings.ts";
import { messageOf, PartialUndo, RELINK_FOLLOW_MS } from "./rules.ts";
import type { DaemonTrash } from "./trash.ts";
import type { WorkspaceContext, WorkspaceDaemonOptions } from "./types.ts";
import type { DaemonViews } from "./views.ts";
import type { DaemonWatching } from "./watching.ts";

/** What the links that follow are handed: the kernel, `boot()`'s values, the views' `announce`, watching, the Trash and structure's names, all built before it. */
export type LinkFollowNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "hooks">;
  app: AppDeclaration;
  ctx: WorkspaceContext;
  /** The context's undo history (`boot()`'s): handed in, since in a module `history` is the DOM's. */
  history: History;
  announce: DaemonViews["announce"];
  handleFileEvent: DaemonWatching["handleFileEvent"];
  trash: Pick<DaemonTrash, "trashMade" | "trashing">;
  /** Whether a path is a bundle's own folder (structure's). */
  isBundleRoot: (p: string) => boolean;
  /** An item's name as an act gives it (structure's). */
  nameOf: (p: string, title?: { was: string | undefined }) => string;
  /** A bundle rename's names, before and after (structure's). */
  renamedNames: (m: { path: string; from: string; title?: { from?: string; to?: string } }) => {
    from: string;
    to: string;
  };
};

/** The links-that-follow part `boot()` builds. */
export type DaemonLinkFollow = ReturnType<typeof createLinkFollow>;

export function createLinkFollow(n: LinkFollowNeeds) {
  const {
    core,
    session,
    opts,
    app,
    ctx,
    history,
    announce,
    handleFileEvent,
    trash,
    isBundleRoot,
    nameOf,
    renamedNames,
  } = n;
  const { send, broadcastState } = core;
  const { trashMade } = trash;

  /**
   * Links the last rename, move or `set.make` broke, offered for updating (`relink`): good
   * while that act is still the top of the undo stack and nothing has changed
   * the context's shape since.
   */
  let relinkOffer: {
    act: Act;
    fixes: DocLinkFixes[];
    wiki: WikiBreak[];
    what: string;
    by: "human" | "agent";
  } | null = null;
  const relinkView = (): RelinkOffer | null => {
    const o = relinkOffer;
    if (!o || history.peekUndo() !== o.act) return null;
    return {
      what: o.what,
      by: o.by,
      count: o.fixes.reduce((n, d) => n + d.fixes.length, 0),
      docs: o.fixes.map((d) => ({
        path: d.path,
        // A bundle's references are shown under the bundle's name, as its row is.
        shown: d.noun
          ? session.documents.itemName(dirname(d.path))
          : session.places.display(d.path),
        fixes: d.fixes,
        ...(d.noun ? { noun: d.noun } : {}),
      })),
      wiki: o.wiki.map((w) => ({ ...w, shown: session.places.display(w.path) })),
    };
  };
  /** Any change to the context's shape ends the offer (structure's, an undo's, a redo's, a leave's). */
  const clearRelinkOffer = () => {
    relinkOffer = null;
  };
  /** A new offer: the links an act just broke (structure's, a redo's). */
  const setRelinkOffer = (o: NonNullable<typeof relinkOffer>) => {
    relinkOffer = o;
  };

  // --- links that follow a rename or move -----------------------------------
  //
  // A rename or move that breaks links offers to update them (`relinkOffer`),
  // until the next change to the context's shape. Accepting rewrites them as
  // part of that act: its undo entry grows to cover them, so one undo puts the
  // file and its links back. `move --update-links` does both at once.
  // `set.make` moves a document into its new folder, and offers the same.

  /** An act whose way back can carry link edits: a move, a rename, or `set.make`'s own. */
  const carriesLinks = (inv: Inverse): boolean =>
    inv.kind === "move" || inv.kind === "rename" || inv.kind === "app";
  /** Link edits (already reversed) for the act's way back to put back after it. */
  const carryLinks = (inv: Inverse, back: LinkEdit[], what: string): void => {
    if (inv.kind === "move" || inv.kind === "rename") inv.links = back;
    else if (inv.kind === "app") inv.links = { edits: back, what };
  };
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const points = (n: number) => (n === 1 ? "points" : "point");
  const linkCount = (fixes: readonly DocLinkFixes[]) =>
    fixes.reduce((n, d) => n + d.fixes.length, 0);
  /** What the chat says of the links an act broke, the wiki links it cannot update among them. */
  const brokenText = (fixes: readonly DocLinkFixes[], wiki: readonly WikiBreak[], what: string) =>
    fixes.length === 0
      ? `${plural(wiki.length, "wiki link")} still ${points(wiki.length)} at where ${what} was, and cannot be updated: ${wiki.length === 1 ? "it names" : "they name"} a page, not a path.`
      : `${plural(linkCount(fixes), "link")} in ${linkPlacesText(fixes)} still ${points(linkCount(fixes))} at where ${what} was${
          wiki.length > 0 ? `, and ${plural(wiki.length, "wiki link")} it can't update` : ""
        }.`;
  const wikiNote = (wiki: readonly WikiBreak[], what: string) =>
    wiki.length > 0
      ? ` ${plural(wiki.length, "wiki link")} still ${points(wiki.length)} at where ${what} was, and cannot be updated.`
      : "";
  const brokenFact = (fixes: readonly DocLinkFixes[], wiki: readonly WikiBreak[]) => ({
    count: linkCount(fixes),
    docs: fixes.map((d) => ({
      path: d.path,
      ...(d.noun ? { noun: d.noun } : {}),
      links: d.fixes.map(fixFact),
    })),
    ...(wiki.length > 0 ? { wiki } : {}),
    hint:
      fixes.length > 0
        ? "`relink` updates them all in one act (one undo); the human may update or leave them from the context sidebar. Left, the link check lists them. Wiki links are never rewritten."
        : "Wiki links name a page, not a path, and are never rewritten; the link check lists them.",
  });
  const fixFact = (f: DocLinkFixes["fixes"][number]) => ({
    line: f.line,
    ...(f.id !== undefined ? { id: f.id } : {}),
    from: f.from,
    to: f.to,
  });

  /** One edit per document, each target as written swapped once. */
  const linkEditsOf = (fixes: readonly DocLinkFixes[]): LinkEdit[] =>
    fixes.map((d) => ({
      at: d.path,
      was: d.was,
      swaps: [...new Map(d.fixes.map((f) => [f.from, f.to])).entries()],
    }));

  /** Rewrite links, and let an open editor follow an active version that changed. */
  /** `what`: what moved, as the chat names it ("glade.md"). */
  const applyLinkEdits = (edits: readonly LinkEdit[], what: string) => {
    const held = opts.hooks?.rewriteHeld;
    const done = session.relinkOnMove.rewriteLinks(
      edits.map((e) => ({ path: e.at, swaps: e.swaps })),
      held ? { held: (doc, swaps) => held(doc, swaps, ctx) } : {},
    );
    for (const ev of done.events) handleFileEvent(ev);
    for (const t of done.texts) {
      const original = session.views.doc(t.doc).original;
      const rev = followRewrite(t, edits.find((e) => e.at === original)?.swaps ?? [], what);
      send({
        op: "version.text",
        doc: t.doc,
        version: t.version,
        text: t.text,
        origin: "remote",
        rev,
      });
    }
    return done;
  };

  /**
   * Link rewrites an open editor may not have taken yet, by document.
   *
   * ⚠ THE DEBOUNCE RACE. A surface with a write waiting for a document drops a
   * `version.text` for it (its pending write is newer), and that write then
   * sends the buffer typed before the rewrite: the old link, back in the
   * active version, and Save puts it in the file.
   *
   * Staleness is decided by what the surface had seen: each rewritten text is
   * sent with a `rev`, the surface's edits carry the newest `rev` it took
   * (`base`), and only an edit based on an older one is stale. A stale edit
   * is rebased, never searched for old targets: its lines unchanged from the
   * text it was typed over (`pre`) take the rewritten text's lines (`post`),
   * and every line the human added or changed stays exactly as typed, so a
   * link written on purpose is never touched. The rebased text is sent back
   * with a new `rev`. An entry goes when an up-to-date edit arrives, when
   * the document is closed or another version made active, and after
   * `RELINK_FOLLOW_MS` in any case.
   */
  const linkFollow = new Map<
    string,
    {
      version: number;
      rev: number;
      pre: string;
      post: string;
      swaps: Map<string, string>;
      what: string;
      at: number;
    }
  >();
  let textRev = 0;
  const followRewrite = (
    t: { doc: string; version: number; text: string; was: string },
    swaps: readonly (readonly [string, string])[],
    what: string,
  ) => {
    const rev = ++textRev;
    const prev = linkFollow.get(t.doc);
    // A second rewrite before the surface caught up, over the first's text:
    // the surface's edits are still typed over the first `pre`, which lines
    // up with this rewrite line for line, and the two rewrites compose.
    const stacked =
      prev &&
      prev.version === t.version &&
      prev.post === t.was &&
      performance.now() - prev.at < RELINK_FOLLOW_MS;
    const next = new Map(swaps);
    if (stacked)
      for (const [a, b] of prev.swaps) {
        const c = next.get(b) ?? b;
        if (a !== c) next.set(a, c);
        else next.delete(a);
      }
    linkFollow.set(t.doc, {
      version: t.version,
      rev,
      pre: stacked ? prev.pre : t.was,
      post: t.text,
      swaps: next,
      what,
      at: performance.now(),
    });
    return rev;
  };
  const forgetRewrite = (slug: string) => linkFollow.delete(slug);
  /** An edit's text, rebased onto a rewrite its surface had not seen, and the `rev` to send back. */
  const followedEdit = (slug: string, version: number, text: string, base: number | undefined) => {
    const f = linkFollow.get(slug);
    if (!f) return { text, rev: null };
    if (f.version !== version || performance.now() - f.at >= RELINK_FOLLOW_MS) {
      linkFollow.delete(slug);
      return { text, rev: null };
    }
    if ((base ?? 0) >= f.rev) {
      linkFollow.delete(slug);
      return { text, rev: null };
    }
    const rebased = rebaseLines(f.pre, f.post, text, f.swaps);
    const rev = ++textRev;
    linkFollow.set(slug, { ...f, rev, pre: text, post: rebased.text });
    // Old targets the rebase kept are said, not saved silently: the agent
    // must not believe the update reached them.
    if (rebased.kept.length > 0) {
      const d = session.views.doc(slug);
      const lines = [...new Set(rebased.kept.map((k) => k.line))].join(", ");
      announce(
        `An edit to ${session.places.display(d.original)} typed over its old text kept ${plural(
          rebased.kept.length,
          "link",
        )} to where ${f.what} was (line ${lines}); the link check lists ${
          rebased.kept.length === 1 ? "it" : "them"
        }.`,
        { fact: "relink.kept", doc: slug, path: d.original, links: rebased.kept },
      );
    }
    return { text: rebased.text, rev };
  };

  /** "3 links in 2 documents", and any document left alone with why. */
  const linksDone = (done: ReturnType<typeof applyLinkEdits>) =>
    `${plural(done.count, "link")} in ${linkPlacesText(done.docs)}${
      done.skipped.length > 0
        ? ` (left ${done.skipped.map((x) => `${session.places.display(x.path)}: ${x.reason}`).join("; ")})`
        : ""
    }`;

  const linksFactOf = (
    done: ReturnType<typeof applyLinkEdits>,
    fixes: readonly DocLinkFixes[],
  ) => ({
    count: done.count,
    docs: done.docs.map((d) => ({
      path: d.path,
      ...(d.noun ? { noun: d.noun } : {}),
      links: (fixes.find((f) => f.path === d.path)?.fixes ?? []).map(fixFact),
    })),
    ...(done.skipped.length > 0 ? { skipped: done.skipped } : {}),
  });

  /** Accept the offer: the links the last rename, move or `set.make` broke, rewritten as part of that act. */
  const relink = (by: "human" | "agent"): Record<string, unknown> => {
    const offer = relinkOffer;
    relinkOffer = null;
    if (!offer || history.peekUndo() !== offer.act)
      throw new SessionError(
        "no links to update: the offer lasts until the next change to the context's shape (a move, a rename, an undo). Run `link-check` for what is broken now",
        409,
      );
    const inverse = offer.act.inverse;
    if (!carriesLinks(inverse)) throw new SessionError("no links to update", 409);
    const edits = linkEditsOf(offer.fixes);
    const done = applyLinkEdits(edits, offer.what);
    carryLinks(inverse, reverseLinkEdits(edits), offer.what);
    offer.act.label += `, updating ${plural(done.count, "link")}`;
    const who = by === "agent" ? "Agent" : "You";
    const fact = linksFactOf(done, offer.fixes);
    announce(`${who} updated ${linksDone(done)} to follow ${offer.what}.`, {
      fact: "relink",
      by,
      ...fact,
    });
    broadcastState();
    return fact;
  };

  /**
   * Apply one recorded inverse, and return the act that would reverse that,
   * which is what goes onto the other stack.
   *
   * A delete has no way back, and says so by returning null. Once a created
   * file is gone its contents are gone with it, so a redo that "re-creates" it
   * would hand back an empty file wearing the same name, which is the kind of
   * lie an undo stack must not tell. Confirmed deletions are therefore one-way,
   * which is also why they are confirmed.
   */
  /**
   * What an undo or redo did to links, for its chat line: set by
   * `followLinks`, and by a redo that broke links again (`redoBroke`).
   */
  let linkNote = "";
  /** A redo of an act that carried no link edits found links it broke: offered afresh. */
  let redoBroke: {
    fixes: DocLinkFixes[];
    wiki: WikiBreak[];
    what: string;
  } | null = null;
  const redoBrokeNow = () => redoBroke;
  /** An undo or redo starts with nothing said of links. */
  const clearLinkNote = () => {
    linkNote = "";
  };
  /** A redo starts with nothing found broken. */
  const clearRedoBroke = () => {
    redoBroke = null;
  };

  /** The links an undone or redone act carried, put as they were with it. */
  const followLinks = (edits: LinkEdit[], what: string): { back: LinkEdit[]; label: string } => {
    const done = applyLinkEdits(edits, what);
    linkNote = ` Links: ${linksDone(done)} followed it.`;
    return { back: reverseLinkEdits(edits), label: `, with ${plural(done.count, "link")}` };
  };

  /** After a redo with no link edits: what it broke, to offer as a fresh act does. */
  const noteRedoBroke = (
    m: { from: string; links?: DocLinkFixes[]; wiki?: WikiBreak[] },
    dir: "undo" | "redo",
  ) => {
    if (dir !== "redo") return;
    const fixes = m.links ?? [];
    const wiki = m.wiki ?? [];
    if (fixes.length === 0 && wiki.length === 0) return;
    const what = basename(m.from);
    redoBroke = { fixes, wiki, what };
    linkNote = ` ${brokenText(fixes, wiki, what)}`;
  };

  /**
   * The app's part of an undone or redone rename or move, put as it was with
   * it (`hooks.followMove`). The kit's part is done by now, so a failure is
   * said with the undo's line, and the step keeps the way back from whatever
   * part the app did do (a `FollowError`'s `follow`), else none.
   */
  const runFollow = (f: Follow): Follow | undefined => {
    try {
      return f();
    } catch (e) {
      linkNote += ` ${app.title ?? app.name} could not follow it: ${messageOf(e)}.`;
      return e instanceof FollowError ? e.follow : undefined;
    }
  };

  /** An act's label without the link count it was given when done: the chat line says what happened now. */
  const withoutLinkCount = (label: string) => label.replace(/, (?:updating|with) \d+ links?$/, "");

  const applyInverse = async (inv: Inverse, dir: "undo" | "redo" = "undo"): Promise<Act | null> => {
    switch (inv.kind) {
      case "move": {
        // Back to where it was, whether or not that is a set or the workspace now.
        // A redo with no link edits looks for the links it breaks, as the act did.
        const m = session.structure.move(inv.path, inv.into, {
          back: true,
          links: !inv.links && dir === "redo",
        });
        noteRedoBroke(m, dir);
        const what = nameOf(m.path);
        const links = inv.links ? followLinks(inv.links, what) : null;
        const follow = inv.follow ? runFollow(inv.follow) : undefined;
        return {
          label: `moved ${what} back into ${basename(dirname(m.path))}${links?.label ?? ""}`,
          inverse: {
            kind: "move",
            path: m.path,
            into: dirname(m.from),
            ...(links ? { links: links.back } : {}),
            ...(follow ? { follow } : {}),
          },
        };
      }
      case "rename": {
        // A bundle's title goes back with its name: the one it had, or none.
        const m = session.structure.rename(inv.path, inv.name, {
          links: !inv.links && dir === "redo",
          ...(inv.title ? { title: inv.title.to ?? null } : {}),
        });
        noteRedoBroke(m, dir);
        const n = isBundleRoot(m.path)
          ? renamedNames(m)
          : { from: basename(m.from), to: basename(m.path) };
        const links = inv.links ? followLinks(inv.links, n.from) : null;
        const follow = inv.follow ? runFollow(inv.follow) : undefined;
        return {
          label: `renamed ${n.from} back to ${n.to}${links?.label ?? ""}`,
          inverse: {
            kind: "rename",
            path: m.path,
            name: basename(m.from),
            ...(links ? { links: links.back } : {}),
            ...(follow ? { follow } : {}),
            ...(m.title ? { title: m.title.from !== undefined ? { to: m.title.from } : {} } : {}),
          },
        };
      }
      case "delete": {
        if (inv.unchanged === undefined) {
          session.relinkOnMove.removeCreated(inv.path, inv.dir);
          return null;
        }
        // Written by the act: to the Trash, and only while unchanged.
        session.imageImport.unchangedOrDie(inv.path, inv.unchanged);
        await trashMade(inv.path);
        return null;
      }
      case "app": {
        // An app's act: what it made is checked first, all of it, so a
        // refusal changes nothing; then the app's own way back, which
        // refuses before it writes; then what it made goes to the Trash,
        // each checked again just before it goes.
        //
        // The app's undo runs before the Trash, not after: once it has run,
        // a copy the Trash then fails to take is left as an ordinary file
        // (a stage shows it as unplaced), where the other order would leave
        // the app's record naming files already gone.
        const made = inv.creates ?? [];
        for (const c of made) session.imageImport.unchangedOrDie(c.path, c.unchanged);
        if (made.length > 0 && trash.trashing())
          throw new SessionError("a move to the Trash is already running", 409);
        await inv.undo();
        // Links rewritten with the act (an accepted `relink` after `set.make`):
        // put as they were with it, as a move's are. They are the whole account
        // of its links, so what its own run noted as broken is dropped.
        const links = inv.links ? followLinks(inv.links.edits, inv.links.what) : null;
        if (links) redoBroke = null;
        // Past this point the world has changed: a failure is reported with
        // what was done, and the step comes off the list (a GoneError), since
        // it can never be undone as a whole again.
        const gone: string[] = [];
        for (const c of made) {
          try {
            session.imageImport.unchangedOrDie(c.path, c.unchanged);
            await trashMade(c.path);
            gone.push(c.path);
          } catch (e) {
            const left = made.filter((m) => !gone.includes(m.path));
            throw new PartialUndo(
              `undoing "${inv.label}" was done only in part: ${
                gone.length > 0
                  ? `${gone.map((p) => session.places.display(p)).join(", ")} went to the Trash, but `
                  : ""
              }${left.map((m) => session.places.display(m.path)).join(", ")} did not (${messageOf(e)}), and ${
                left.length === 1 ? "stays" : "stay"
              } where ${left.length === 1 ? "it is" : "they are"}`,
              409,
            );
          }
        }
        // Put back the other way: the label stays the act's own.
        return inv.redo && made.length === 0
          ? {
              label: `${inv.label}${links?.label ?? ""}`,
              inverse: {
                kind: "app",
                label: inv.label,
                undo: inv.redo,
                redo: inv.undo,
                ...(links && inv.links
                  ? { links: { edits: links.back, what: inv.links.what } }
                  : {}),
              },
            }
          : null;
      }
    }
  };

  return {
    relinkView,
    clearRelinkOffer,
    setRelinkOffer,
    carriesLinks,
    carryLinks,
    plural,
    brokenText,
    wikiNote,
    brokenFact,
    linkEditsOf,
    applyLinkEdits,
    forgetRewrite,
    followedEdit,
    linksDone,
    linksFactOf,
    relink,
    /** What the last undo or redo said of links, for its chat line. */
    linkNote: () => linkNote,
    clearLinkNote,
    clearRedoBroke,
    redoBrokeNow,
    noteRedoBroke,
    withoutLinkCount,
    applyInverse,
  };
}
