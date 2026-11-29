/**
 * THE SURFACE'S TREE OPS: what the context panel and the links ask of the
 * tree. A folder listed for completion, a file asked about before a copy
 * (`fs.same`), a path added to or removed from the context, a path revealed,
 * the native picker, the human's delete and its preview, the relink offer
 * taken or left, search, the link pickers and reports, and a document's
 * profile. A function from the parts to a `{ [op]: handler }` map, which
 * `../surfaceOps.ts` merges with the others; it builds the map and calls
 * nothing. Tier 5 of the daemon parts (docs/architecture/workspace-session.md).
 */

import { join } from "node:path";
import { PICK_WANTS, type ServerOp } from "../../protocol";
import { SessionError, type WorkspaceSession } from "../../session";
import { listDir, sameFileAt } from "../../tree";
import type { DaemonCore } from "../core.ts";
import type { DaemonImagesIn } from "../imagesIn.ts";
import { expandHome, graphOptions, surfacePath } from "../landings.ts";
import type { DaemonLinkFollow } from "../linkFollow.ts";
import type { DaemonPicker } from "../picker.ts";
import { messageOf } from "../rules.ts";
import type { DaemonTrash } from "../trash.ts";
import type { PageSocket, SurfaceOpMap } from "../types.ts";
import type { DaemonViews } from "../views.ts";
import type { DaemonWatching } from "../watching.ts";

/** What the tree ops are handed: `boot()`'s values and the parts they call, each built before them. */
export type TreeOpsNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  announce: DaemonViews["announce"];
  revealPath: DaemonViews["revealPath"];
  replyRaw: (
    ws: PageSocket,
    frame: ServerOp | { op: string },
    requestId: string | number | undefined,
  ) => void;
  watching: Pick<DaemonWatching, "syncWatchers" | "pruneImageThumbs">;
  trash: Pick<DaemonTrash, "trashForHuman">;
  imagesIn: Pick<DaemonImagesIn, "addPaths">;
  linkFollow: Pick<DaemonLinkFollow, "relinkView" | "clearRelinkOffer" | "plural" | "relink">;
  picker: Pick<DaemonPicker, "openPicker">;
};

export function createTreeOps(n: TreeOpsNeeds): SurfaceOpMap {
  const {
    core,
    session,
    announce,
    revealPath,
    replyRaw,
    watching,
    trash,
    imagesIn,
    linkFollow,
    picker,
  } = n;
  const { emit, broadcastState } = core;
  const { syncWatchers, pruneImageThumbs } = watching;
  const { trashForHuman } = trash;
  const { addPaths } = imagesIn;
  const { relinkView, clearRelinkOffer, plural, relink } = linkFollow;
  const { openPicker } = picker;

  /**
   * `fs.same`, asked before a copy: only a name in a folder the session shows
   * (the destination the human just chose), never any path on disk, and each
   * field checked, so a bad frame is refused in words.
   */
  const answerSame = async (
    ws: import("bun").ServerWebSocket<unknown>,
    msg: Record<string, unknown>,
    rid: string | number | undefined,
  ) => {
    const reply = (f: ServerOp) => replyRaw(ws, f, rid);
    const { dir, name, size, sha256 } = msg;
    if (
      typeof dir !== "string" ||
      typeof name !== "string" ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      typeof sha256 !== "string" ||
      !/^[0-9a-f]{64}$/i.test(sha256)
    ) {
      reply({
        op: "error",
        message:
          "fs.same takes { dir, name, size, sha256 }: a folder the session shows, a file name, its byte count and its hex SHA-256",
      });
      return;
    }
    if (name === "" || name === "." || name === ".." || /[/\\\0]/.test(name)) {
      reply({ op: "error", message: `fs.same: ${JSON.stringify(name)} is not a file name` });
      return;
    }
    try {
      const at = session.places.shownFolderOrDie(surfacePath(dir));
      reply({ op: "fs.same", dir, name, ...(await sameFileAt(join(at, name), size, sha256)) });
    } catch (e) {
      reply({ op: "error", message: messageOf(e) });
    }
  };

  return {
    "trash.preview": (msg, ws, reply) => {
      reply(ws, { op: "trash.preview", ...session.trash.trashPreview(surfacePath(msg.path)) });
      return;
    },
    trash: async (msg, ws, reply) => {
      const path = await trashForHuman(msg.path);
      reply(ws, { op: "trash.done", path });
      return;
    },
    relink: () => {
      relink("human");
      return;
    },
    "relink.leave": () => {
      const offer = relinkView();
      clearRelinkOffer();
      if (offer)
        announce(
          `You left ${plural(offer.count, "link")} pointing at where ${offer.what} was; the link check lists ${offer.count === 1 ? "it" : "them"}.`,
          { fact: "relink.left", by: "human", count: offer.count },
        );
      return;
    },
    "context.add": (msg, ws, reply) => {
      if (typeof msg.path !== "string") {
        reply(ws, { op: "error", message: "context.add takes { path }: a full path, as text" });
        return;
      }
      const added = addPaths([surfacePath(msg.path)]);
      // The asker learns it landed, so one waiting on it (a dialog) can go on.
      reply(ws, { op: "context.added", ids: added.map((a) => a.entry.id) });
      return;
    },
    reveal: (msg) => {
      const target = revealPath(surfacePath(msg.path));
      emit("system", { fact: "reveal", by: "human", path: target, text: `Revealed ${target}` });
      return;
    },
    pick: (msg, ws, reply, rid) => {
      if (!(PICK_WANTS as readonly unknown[]).includes(msg.want)) {
        reply(ws, {
          op: "error",
          message: `pick takes want ${PICK_WANTS.join(", ")}: ${JSON.stringify(msg.want)} is none of them, and no dialog was opened`,
          choices: [...PICK_WANTS],
        });
        return;
      }
      void openPicker(ws, msg.want, rid);
      return;
    },
    "context.remove": (msg) => {
      session.contextPart.removeContext(msg.id);
      syncWatchers();
      broadcastState();
      // The thumbnails of the images it showed are no longer worth keeping.
      pruneImageThumbs();
      return;
    },
    search: (msg, ws, reply) => {
      reply(ws, { op: "search.results", ...session.searchPart.search(msg) });
      return;
    },
    "link.targets": (msg, ws, reply) => {
      reply(ws, { op: "link.targets", ...session.linkResolve.linkTargets(msg.doc) });
      return;
    },
    "link.headings": (msg, ws, reply) => {
      reply(ws, { op: "link.headings", ...session.linkResolve.linkHeadings(msg.doc, msg.path) });
      return;
    },
    "link.embeds": (msg, ws, reply) => {
      const targets: unknown = msg.targets;
      if (!Array.isArray(targets) || !targets.every((t) => typeof t === "string"))
        throw new SessionError("link.embeds: targets must be a list of strings", 400);
      reply(ws, {
        op: "link.embeds",
        doc: msg.doc,
        embeds: session.linkResolve.embeds(msg.doc, targets),
      });
      return;
    },
    "link.drop": (msg, ws, reply) => {
      const paths: unknown = msg.paths;
      if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string"))
        throw new SessionError("link.drop: paths must be a list of strings", 400);
      reply(ws, {
        op: "link.drop",
        doc: msg.doc,
        links: session.linkResolve.droppedLinks(msg.doc, paths),
      });
      return;
    },
    "link.backlinks": (msg, ws, reply) => {
      reply(ws, { op: "link.backlinks", ...session.linkReports.backlinks(msg.doc) });
      return;
    },
    profile: (msg, ws, reply) => {
      reply(ws, { op: "profile", ...session.profilesPart.documentProfile(msg.doc) });
      return;
    },
    "link.check": (_msg, ws, reply) => {
      reply(ws, { op: "link.check", ...session.linkCheckPart.linkCheck() });
      return;
    },
    "link.graph": (msg, ws, reply) => {
      const { op: _op, ...opts } = msg;
      reply(ws, { op: "link.graph", ...session.linkReports.linkGraph(graphOptions(opts)) });
      return;
    },
    "fs.list": (msg, ws, reply) => {
      try {
        reply(ws, { op: "fs.list", path: msg.path, entries: listDir(expandHome(msg.path)) });
      } catch (e) {
        reply(ws, { op: "fs.list", path: msg.path, entries: [], error: messageOf(e) });
      }
      return;
    },
    "fs.same": (msg, ws, _reply, rid) => {
      void answerSame(ws, msg as unknown as Record<string, unknown>, rid);
      return;
    },
  };
}
