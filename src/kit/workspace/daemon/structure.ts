/**
 * THE DAEMON'S STRUCTURE: one structure change from either party
 * (`structure`: create, add, make a set, duplicate, move, rename, import, set
 * the workspace), and how an act names what it acted on (`isBundleRoot`,
 * `nameOf`, `named`, `placeOf`, `renamedNames`), with `set.make`'s own way
 * back (`setMakeInverse`). A move, rename or `set.make` that breaks links
 * hands them to the links that follow (`./linkFollow.ts`), through the
 * functions it is handed as arrows, since that part is built after it.
 * `boot()` (`../server.ts`) builds it after saving, where its code ran; it
 * has no timers. Tier 4 of the daemon parts
 * (docs/architecture/workspace-session.md): it takes the kernel, the views'
 * `announce` and watching's `syncWatchers`, one way.
 */

import { basename, dirname } from "node:path";
import { bundleDisplayName, bundleOf, bundleTypeOf } from "../../lib/bundles.ts";
import {
  type After,
  type Follow,
  FollowError,
  type History,
  type Inverse,
  planInverse,
  reverseLinkEdits,
} from "../history";
import type { DocLinkFixes, StructureOp, WikiBreak } from "../protocol";
import type { AppDeclaration, WorkspaceSession } from "../session";
import type { DaemonCore } from "./core.ts";
import type { DaemonLinkFollow } from "./linkFollow.ts";
import { messageOf } from "./rules.ts";
import type { WorkspaceContext, WorkspaceDaemonOptions } from "./types.ts";
import type { DaemonViews } from "./views.ts";
import type { DaemonWatching } from "./watching.ts";

/** What structure is handed: the kernel, `boot()`'s values, the views' `announce`, watching's `syncWatchers`, and arrows to the links that follow, built after it. */
export type StructureNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "hooks">;
  app: AppDeclaration;
  ctx: WorkspaceContext;
  /** The context's undo history (`boot()`'s): handed in, since in a module `history` is the DOM's. */
  history: History;
  announce: DaemonViews["announce"];
  syncWatchers: DaemonWatching["syncWatchers"];
  // The links that follow (`./linkFollow.ts`), built after structure: arrows.
  noteRedoBroke: DaemonLinkFollow["noteRedoBroke"];
  clearRelinkOffer: DaemonLinkFollow["clearRelinkOffer"];
  setRelinkOffer: DaemonLinkFollow["setRelinkOffer"];
  carriesLinks: DaemonLinkFollow["carriesLinks"];
  carryLinks: DaemonLinkFollow["carryLinks"];
  linkEditsOf: DaemonLinkFollow["linkEditsOf"];
  applyLinkEdits: DaemonLinkFollow["applyLinkEdits"];
  plural: DaemonLinkFollow["plural"];
  linksDone: DaemonLinkFollow["linksDone"];
  linksFactOf: DaemonLinkFollow["linksFactOf"];
  wikiNote: DaemonLinkFollow["wikiNote"];
  brokenText: DaemonLinkFollow["brokenText"];
  brokenFact: DaemonLinkFollow["brokenFact"];
};

/** The structure part `boot()` builds. */
export type DaemonStructure = ReturnType<typeof createStructure>;

export function createStructure(n: StructureNeeds) {
  const {
    core,
    session,
    opts,
    app,
    ctx,
    history,
    announce,
    syncWatchers,
    noteRedoBroke,
    clearRelinkOffer,
    setRelinkOffer,
    carriesLinks,
    carryLinks,
    linkEditsOf,
    applyLinkEdits,
    plural,
    linksDone,
    linksFactOf,
    wikiNote,
    brokenText,
    brokenFact,
  } = n;
  const { send, broadcastState } = core;

  /**
   * One structure change, from either party: the same session method, the
   * same announcement (naming who did it), the same log fact. Returns the path
   * the change landed at, which the surface uses to open or rename it.
   */
  // --- how an act names what it acted on -------------------------------------
  //
  // A bundle is named by its title wherever a person reads it (a chat line,
  // an undo's label), never by its folder or its main file.
  const isBundleRoot = (p: string) => bundleOf(p)?.inner === "";
  /** An item's name: a bundle's title (`title` as it was, when given), else its file or folder name. */
  const nameOf = (p: string, title?: { was: string | undefined }) =>
    isBundleRoot(p)
      ? title
        ? bundleDisplayName(basename(p), title.was)
        : session.documents.itemName(p)
      : basename(p);
  /** An item as a chat line names it: `the canvas The well`, or its path as the context shows it. */
  const named = (p: string, name?: string) => {
    const type = isBundleRoot(p) ? bundleTypeOf(p) : null;
    return type ? `the ${type.label} ${name ?? nameOf(p)}` : session.places.display(p);
  };
  /** Where an item now is, as a chat line says it: `in world/places`, `in the workspace`. */
  const placeOf = (p: string, word = "in") =>
    session.places.isWorkspace(dirname(p))
      ? `${word} the workspace`
      : `${word} ${session.places.display(dirname(p))}`;
  /** A bundle rename's names, before and after, by the titles the rename read and wrote. */
  const renamedNames = (m: {
    path: string;
    from: string;
    title?: { from?: string; to?: string };
  }) => {
    const before = m.title ? m.title.from : session.documents.bundleTitleAt(m.path);
    const after = m.title ? m.title.to : session.documents.bundleTitleAt(m.path);
    return {
      from: nameOf(m.from, { was: before }),
      to: nameOf(m.path, { was: after }),
    };
  };

  /**
   * The way back from `set.make`, and forward again: the session's own
   * (`unmakeSet`, `makeSet`), following where the document is after each.
   */
  type AppInverse = Extract<Inverse, { kind: "app" }>;
  const setMakeInverse = (from: string, at: string): AppInverse => {
    let now = at;
    const undo = () => {
      now = session.sets.unmakeSet(now).path;
    };
    // Made again, it breaks the links the first make did: said and offered as
    // that make's were. (One that carried its links rewrites them instead:
    // `applyInverse` follows them after this and drops what this noted.)
    const redo = () => {
      const m = session.sets.makeSet(now, { links: true });
      now = m.path;
      noteRedoBroke(m, "redo");
    };
    return { kind: "app", label: `turned ${basename(from)} into a set`, undo, redo };
  };

  const structure = (op: StructureOp, by: "human" | "agent"): Record<string, unknown> => {
    const who = by === "agent" ? "Agent" : "You";
    const shown = (p: string) => session.places.display(p);
    let r: Record<string, unknown> & { path?: string };
    let text: string;
    let fixes: DocLinkFixes[] = [];
    let wiki: WikiBreak[] = [];
    // What a creation wrote, for its undo only: never said or returned.
    let hash: string | undefined;
    // A bundle's names before and after, by its title, for the undo's label.
    let names: { from?: string; to?: string } | undefined;
    // A folder creation made a set (a folder with its own entry), for its words.
    let madeSet = false;
    // An act whose way back the session holds (`set.make`).
    let own: { inverse: AppInverse } | undefined;
    switch (op.op) {
      case "doc.create":
        r = session.structure.createDoc(op.dir, op.name, {
          ...(typeof op.text === "string" ? { text: op.text } : {}),
          ...(op.free === true ? { free: true } : {}),
        });
        text = `${who} created ${shown(r.path as string)}.`;
        break;
      case "folder.create":
        r = session.structure.createFolder(op.dir, op.name);
        // One made in the workspace has an entry of its own: a set, and said so.
        madeSet = session.context.some((e) => e.root === r.path);
        text = `${who} created the ${madeSet ? "set" : "folder"} ${shown(r.path as string)}.`;
        break;
      case "folder.add":
        r = session.sets.addFolder(op.path);
        madeSet = r.set === true;
        text = `${who} created the ${madeSet ? "set" : "folder"} ${shown(r.path as string)}.`;
        break;
      case "set.make": {
        // The move into the folder can break links into and out of the
        // document: said and offered for updating (`relink`), as a move's are.
        const { links, wiki: w, ...m } = session.sets.makeSet(op.path, { links: true });
        fixes = links ?? [];
        wiki = w ?? [];
        r = m;
        text = `${who} turned ${basename(m.from)} into a set: ${shown(m.folder)}.`;
        own = { inverse: setMakeInverse(m.from, m.path) };
        break;
      }
      case "bundle.create": {
        const { hash: h, ...made } = session.structure.createBundle(op.dir, op.extension, op.name);
        hash = h;
        r = made;
        names = { to: nameOf(made.path) };
        text = `${who} created ${named(made.path)} ${placeOf(made.path)}.`;
        break;
      }
      case "duplicate": {
        const { hash: h, dir, ...made } = session.structure.duplicate(op.path);
        hash = h;
        r = made;
        if (dir) {
          names = { from: nameOf(made.from), to: nameOf(made.path) };
          text = `${who} duplicated ${named(made.from)} as ${names.to}.`;
          r = { ...made, dir };
        } else text = `${who} duplicated ${shown(made.from)} as ${shown(made.path)}.`;
        break;
      }
      case "move": {
        // Every move by either party lands here: the human's "Move to…"
        // dialog and drags in the sidebar, and the agent's `move`. What moved
        // and where is known in full only here: `m.from` to `m.path`, and an
        // image's description to `m.sidecar`. (An undo or redo of a move goes
        // through `applyInverse` instead, as its own act.)
        const { links, wiki: w, ...m } = session.structure.move(op.path, op.into, { links: true });
        fixes = links ?? [];
        wiki = w ?? [];
        r = m;
        if (isBundleRoot(m.path)) {
          names = { from: nameOf(m.path), to: nameOf(m.path) };
          text = `${who} moved ${named(m.path)} ${placeOf(m.path, "to")}.`;
        } else {
          const where = session.places.isWorkspace(dirname(m.path))
            ? "the workspace"
            : shown(m.path);
          text = `${who} moved ${shown(m.from)} to ${where}${m.sidecar ? ", with its description" : ""}.`;
        }
        break;
      }
      case "rename": {
        const {
          seeded,
          links,
          wiki: w,
          ...m
        } = session.structure.rename(op.path, op.name, {
          links: true,
        });
        fixes = links ?? [];
        wiki = w ?? [];
        r = m;
        // An empty document renamed to JSON was given `{}`: an open editor shows it.
        if (seeded) send({ op: "version.text", ...seeded, origin: "remote" });
        if (isBundleRoot(m.path)) {
          names = renamedNames(m);
          text = `${who} renamed ${named(m.from, names.from)} to ${names.to}.`;
        } else
          text = `${who} renamed ${shown(m.from)} to ${shown(m.path)}${m.sidecar ? ", with its description" : ""}.`;
        break;
      }
      case "import":
        r = session.structure.importText(op.name, op.text, op.dir);
        text = `${who} copied ${op.name} in as ${shown(r.path as string)}.`;
        break;
      case "workspace.set":
        r = session.workspacePart.setWorkspace(op.path);
        text = `${who} set the workspace to ${shown(r.path as string)}.`;
        break;
    }
    syncWatchers();
    // Any change to the context's shape ends the last offer to update links.
    clearRelinkOffer();
    // The app follows what moved (a stage's entry and audio), on the same act.
    let follow: Follow | undefined;
    let followNote = "";
    if ((op.op === "move" || op.op === "rename") && r.from !== r.path && opts.hooks?.followMove)
      try {
        follow = opts.hooks.followMove(
          { op: op.op, from: r.from as string, to: r.path as string, by },
          ctx,
        );
      } catch (e) {
        // Done in part: what it did do is still undone with the act.
        if (e instanceof FollowError) follow = e.follow;
        followNote = ` ${app.title ?? app.name} could not follow it: ${messageOf(e)}.`;
      }
    // The way back, planned now and from what was true now.
    const act = planInverse(op, {
      ...(r as After),
      ...(hash !== undefined ? { hash } : {}),
      ...(names ? { names } : {}),
      ...(madeSet ? { set: true } : {}),
      ...(own ? { inverse: own.inverse } : {}),
    });
    if (follow && (act?.inverse.kind === "move" || act?.inverse.kind === "rename"))
      act.inverse.follow = follow;
    let linkFact: Record<string, unknown> = {};
    if ((fixes.length > 0 || wiki.length > 0) && act && carriesLinks(act.inverse)) {
      const what = names?.from ?? basename(r.from as string);
      if (fixes.length > 0 && "updateLinks" in op && op.updateLinks) {
        // Asked for in the same act: rewritten now, and the undo takes both back.
        const edits = linkEditsOf(fixes);
        const done = applyLinkEdits(edits, what);
        carryLinks(act.inverse, reverseLinkEdits(edits), what);
        act.label += `, updating ${plural(done.count, "link")}`;
        text = `${text.slice(0, -1)}, updating ${linksDone(done)}.${wikiNote(wiki, what)}`;
        linkFact = {
          links: linksFactOf(done, fixes),
          ...(wiki.length > 0 ? { broken: brokenFact([], wiki) } : {}),
        };
      } else {
        if (fixes.length > 0) setRelinkOffer({ act, fixes, wiki, what, by });
        text += ` ${brokenText(fixes, wiki, what)}`;
        linkFact = { broken: brokenFact(fixes, wiki) };
      }
    }
    history.did(act);
    announce(text + followNote, { fact: op.op, by, ...r, ...linkFact });
    broadcastState();
    return { ...r, ...linkFact };
  };

  return { isBundleRoot, nameOf, named, placeOf, renamedNames, structure };
}
