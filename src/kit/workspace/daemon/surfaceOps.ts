/**
 * THE SURFACE'S OPS, DISPATCHED: the topic maps merged in one place
 * (`surfaceOpMap`: `surfaceOps/documents.ts`, `chats.ts`, `tree.ts`), and
 * `handleClientOp`, which answers the structure ops first, then the op's
 * handler by its name, and names an op it does not know with the list of what
 * it takes (`CLIENT_OPS`, `rules.ts`). `boot()` (`../server.ts`) builds it
 * after the picker, where its code ran; it has no timers. Tier 5 of the daemon
 * parts (docs/architecture/workspace-session.md).
 */

import type { ClientOp, ServerOp } from "../protocol";
import { anchorSurfacePaths } from "./landings.ts";
import { CLIENT_OPS, isStructureOp } from "./rules.ts";
import type { DaemonStructure } from "./structure.ts";
import { type ChatOpsNeeds, createChatOps } from "./surfaceOps/chats.ts";
import { createDocumentOps, type DocumentOpsNeeds } from "./surfaceOps/documents.ts";
import { createTreeOps, type TreeOpsNeeds } from "./surfaceOps/tree.ts";
import type { SurfaceHandler, SurfaceOpMap, VerbHandler } from "./types.ts";

/** What the surface's ops are handed: what each topic takes, and structure and the app's verbs for the ops answered first and the unknown one. */
export type SurfaceOpsNeeds = DocumentOpsNeeds &
  ChatOpsNeeds &
  TreeOpsNeeds & {
    structure: Pick<DaemonStructure, "structure">;
    /** A create with no folder (`dir`), from either route: a 400 with the app's hint (`boot()`'s). */
    refuseMissingDir: (cmd: { op?: unknown; dir?: unknown }) => void;
    /** The app's verbs (`createWorkspaceDaemon`'s map), named in the unknown op's choices. */
    verbs: Map<string, VerbHandler>;
  };

/** The topic maps, merged: one handler per op `handleClientOp` does not answer first. */
export const surfaceOpMap = (n: SurfaceOpsNeeds): SurfaceOpMap => ({
  ...createDocumentOps(n),
  ...createChatOps(n),
  ...createTreeOps(n),
});

/** The surface's ops part `boot()` builds. */
export type DaemonSurfaceOps = ReturnType<typeof createSurfaceOps>;

export function createSurfaceOps(n: SurfaceOpsNeeds) {
  const { structure, refuseMissingDir, replyRaw, verbs } = n;
  const ops = surfaceOpMap(n);

  const handleClientOp = async (
    ws: import("bun").ServerWebSocket<unknown>,
    msg: ClientOp,
    rid: string | number | undefined,
  ): Promise<void> => {
    const reply = (w: import("bun").ServerWebSocket<unknown>, f: ServerOp | { op: string }) =>
      replyRaw(w, f, rid);
    if (isStructureOp(msg)) {
      refuseMissingDir(msg);
      const r = structure.structure(anchorSurfacePaths(msg), "human");
      if (typeof r.path === "string")
        reply(ws, {
          op: "structure.done",
          of: msg.op,
          path: r.path,
          ...(msg.op === "doc.create" && msg.stay === true ? { stay: true as const } : {}),
          ...(msg.op === "bundle.create" && msg.stay === "rename"
            ? { stay: "rename" as const }
            : {}),
          ...((msg.op === "rename" || msg.op === "move") && typeof r.from === "string"
            ? { from: r.from }
            : {}),
        });
      return;
    }
    // The op's handler, by its name. Only the map's own keys: a frame named
    // `constructor` or `toString` is not an op, as the switch never took it.
    const handler =
      typeof msg.op === "string" && Object.hasOwn(ops, msg.op) ? ops[msg.op] : undefined;
    if (handler) {
      await (handler as SurfaceHandler<ClientOp["op"]>)(msg, ws, reply, rid);
      return;
    }
    {
      // Named, with what would have been accepted, like `/cmd` does: a frame
      // the daemon does not know must not vanish without a word.
      const op = (msg as { op?: unknown }).op;
      reply(ws, {
        op: "error",
        message:
          typeof op === "string"
            ? `unrecognised op ${JSON.stringify(op)}: nothing was applied`
            : "a frame needs an op: nothing was applied",
        choices: [...CLIENT_OPS, ...verbs.keys()],
      });
    }
  };

  return { handleClientOp };
}
