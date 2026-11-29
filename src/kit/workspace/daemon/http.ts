/**
 * THE DAEMON'S ROUTES: a refusal as an answer (`refusal`), the event stream
 * (`eventsResponse`), and the server itself (`Bun.serve`): every HTTP route
 * and the WebSocket's handlers, with an app's pending writes made before a
 * kit act (`beforeKitAct`). Every request passes the origin guard before
 * anything else. `boot()` (`../server.ts`) builds it last, where `Bun.serve`
 * ran, and keeps the server it binds for the unwind and `close`; it arms no
 * timer of its own. Tier 5 of the daemon parts
 * (docs/architecture/workspace-session.md).
 */

import { closeSync } from "node:fs";
import { refuseForeignOrigin } from "../../wire/origin.ts";
import { serveFromDist } from "../../wire/serveDist.ts";
import { sseResponse } from "../../wire/sse.ts";
import {
  AGENT_ALL_PARAM,
  AGENT_ONCE_PARAM,
  AGENT_TAIL_PARAM,
  IDLE_TIMEOUT_SEC,
  NOT_PRESENCE_HEADER,
  SSE_HEARTBEAT_MS,
} from "../heartbeat";
import {
  crossSite,
  IMAGE_MAX_BYTES,
  ImageError,
  imageRefusal,
  imageResponse,
  readAllFd,
  readCapped,
  THUMB_SOURCE_MAX_BYTES,
  THUMB_WIDTHS,
  thumbnail,
} from "../images";
import type { AgentCmd, ClientOp, ServerOp } from "../protocol";
import { type AppDeclaration, SessionError, type WorkspaceSession } from "../session";
import { listDir, PathError } from "../tree";
import type { DaemonAgentOps } from "./agentOps.ts";
import type { DaemonCore } from "./core.ts";
import type { DaemonImagesIn } from "./imagesIn.ts";
import { expandHome, surfacePath } from "./landings.ts";
import type { DaemonPresence } from "./presence.ts";
import { checkAgentCmd, ImageTakenError, messageOf, QUIET } from "./rules.ts";
import type { DaemonSaving } from "./saving.ts";
import type { DaemonSurfaceOps } from "./surfaceOps.ts";
import type { PageSocket, VerbHandler, WorkspaceContext, WorkspaceDaemonOptions } from "./types.ts";
import type { DaemonViews } from "./views.ts";

/** What the routes are handed: `boot()`'s values and the parts they call, each built before them. */
export type HttpNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: WorkspaceDaemonOptions;
  app: AppDeclaration;
  /** Release or dev (`createWorkspaceDaemon`'s). */
  mode: "dev" | "release";
  /** The dev HTML entry, when there is one (`boot()`'s), and the routes made from it. */
  devIndex: unknown;
  routes: Record<string, never>;
  ctx: WorkspaceContext;
  /** The app's verbs (`createWorkspaceDaemon`'s map). */
  verbs: Map<string, VerbHandler>;
  /** The open document's active version, or one named (`boot()`'s). */
  activeOf: (doc?: string) => { doc: string; version: number; path: string | null } | null;
  /** A create with no folder (`dir`), from either route: a 400 with the app's hint (`boot()`'s). */
  refuseMissingDir: (cmd: { op?: unknown; dir?: unknown }) => void;
  replyRaw: (
    ws: PageSocket,
    frame: ServerOp | { op: string },
    requestId: string | number | undefined,
  ) => void;
  viewState: DaemonViews["viewState"];
  sendState: DaemonViews["sendState"];
  presence: Pick<
    DaemonPresence,
    "holdAgent" | "agentGraceMs" | "agentTailOpened" | "agentTailClosed"
  >;
  imagesIn: Pick<DaemonImagesIn, "imageIn" | "imageIntoBundle" | "imageBeside">;
  saving: Pick<DaemonSaving, "markEditTaken">;
  callVerb: DaemonAgentOps["callVerb"];
  handleAgentCmd: DaemonAgentOps["handleAgentCmd"];
  handleClientOp: DaemonSurfaceOps["handleClientOp"];
};

/** The routes part `boot()` builds: the server it bound. */
export type DaemonHttp = ReturnType<typeof createHttp>;

export function createHttp(n: HttpNeeds) {
  const {
    core,
    session,
    opts,
    app,
    mode,
    devIndex,
    routes,
    ctx,
    verbs,
    activeOf,
    refuseMissingDir,
    replyRaw,
    viewState,
    sendState,
    presence,
    imagesIn,
    saving,
    callVerb,
    handleAgentCmd,
    handleClientOp,
  } = n;
  const { log, sseClients, touch, surfaceId } = core;
  const { holdAgent, agentTailOpened, agentTailClosed } = presence;
  const { imageIn, imageIntoBundle, imageBeside } = imagesIn;

  /** An app's own pending writes, made before a kit act reads or replaces a document. */
  const beforeKitAct = (op: unknown) => {
    if (typeof op !== "string" || !opts.hooks?.beforeKitAct) return;
    opts.hooks.beforeKitAct(op, ctx);
  };

  const refusal = (e: unknown): Response => {
    if (e instanceof SessionError)
      return Response.json(
        {
          ok: false,
          error: e.message,
          ...(e.choices ? { choices: e.choices } : {}),
          ...(e.hint ? { hint: e.hint } : {}),
          ...(e instanceof ImageTakenError ? { name: e.takenName } : {}),
        },
        { status: e.status },
      );
    if (e instanceof PathError)
      return Response.json({ ok: false, error: e.message }, { status: 404 });
    return Response.json({ ok: false, error: String(e) }, { status: 500 });
  };

  const eventsResponse = (req: Request, url: URL): Response => {
    touch();
    const agent = url.searchParams.get(AGENT_TAIL_PARAM) === "1";
    const once = url.searchParams.get(AGENT_ONCE_PARAM) === "1";
    const all = url.searchParams.get(AGENT_ALL_PARAM) === "1";
    const since = Number.parseInt(url.searchParams.get("since") ?? "-1", 10);
    // Whether this stream sent a frame: a `--once` that did woke the agent. Not
    // the log's cursor, which quiet frames the agent was never sent also move.
    let sent = false;
    return sseResponse({
      log,
      since,
      heartbeatMs: SSE_HEARTBEAT_MS,
      clients: sseClients,
      signal: req.signal,
      // ⛔ ONLY THE AGENT'S TAIL IS FILTERED. A quiet event is still on the log
      // and every other reader is sent it. The agent's cursor stays at the
      // last frame it was sent, so a re-arm's `--since` replays the quiet
      // frames after it and they are filtered again: nothing lost, nothing doubled.
      filter: (frame) => {
        const pass = !agent || all || !(QUIET in frame);
        if (pass) sent = true;
        return pass;
      },
      onOpen: () => {
        touch();
        if (agent) agentTailOpened();
      },
      onClose: () => {
        touch();
        // A `--once` that closes having been sent a frame: the agent was woken,
        // and is at work.
        if (agent) agentTailClosed(once && sent);
      },
    });
  };

  // --- serve ------------------------------------------------------------------
  const distDir = opts.surface?.distDir;
  const server = Bun.serve({
    port: opts.port ?? 0,
    hostname: "127.0.0.1",
    routes,
    idleTimeout: IDLE_TIMEOUT_SEC,
    development: { hmr: mode === "dev" && devIndex !== undefined },
    async fetch(req, srv) {
      // Refused on the request, not on a list of paths: no inventory of
      // "dangerous routes" can go stale.
      {
        const refused = refuseForeignOrigin(req, srv.port, srv.hostname);
        if (refused) return refused;
      }
      const url = new URL(req.url);
      const path = url.pathname;
      if (path === "/ws")
        return srv.upgrade(req) ? undefined : new Response("upgrade required", { status: 426 });
      if (req.method === "GET" && path === "/state") {
        touch();
        const state = viewState();
        const full = url.searchParams.get("full") === "1";
        return Response.json({
          ...state,
          chat: full ? state.chat : state.chat.slice(-10),
          chatTotal: state.chat.length,
          active: activeOf(),
          cursor: log.cursor(),
          epoch: log.epoch,
        });
      }
      if (req.method === "GET" && path === "/events") return eventsResponse(req, url);
      if (req.method === "GET" && path === "/fs/version") {
        touch();
        try {
          return Response.json(
            session.documents.readVersion(
              url.searchParams.get("doc") ?? "",
              Number.parseInt(url.searchParams.get("v") ?? "", 10),
            ),
          );
        } catch (e) {
          return refusal(e);
        }
      }
      if (req.method === "GET" && path === "/fs/list") {
        touch();
        try {
          return Response.json({
            entries: listDir(expandHome(url.searchParams.get("path") ?? "~")),
          });
        } catch (e) {
          return Response.json({ ok: false, error: messageOf(e) }, { status: 404 });
        }
      }
      // Images: the bytes of an image the tree shows, a cached thumbnail of
      // one, and a dropped image coming in. `imageFile` is the guard.
      if (req.method === "GET" && (path === "/fs/file" || path === "/fs/thumb")) {
        touch();
        if (crossSite(req)) return imageRefusal(403, "images are served to this app's own page");
        const w = Number(url.searchParams.get("w") ?? THUMB_WIDTHS[0]);
        const width = THUMB_WIDTHS.find((x) => x === w);
        if (path === "/fs/thumb" && width === undefined)
          return imageRefusal(400, `a thumbnail is ${THUMB_WIDTHS.join(" or ")} pixels wide`);
        try {
          // The guard opens the file once; every byte below comes from `f.fd`.
          const f = session.media.imageFile(url.searchParams.get("path") ?? "");
          const original = { fd: f.fd, size: f.size };
          if (path === "/fs/file" || width === undefined)
            return imageResponse(req, original, f.type, f.stamp);
          try {
            const out = await thumbnail(
              session.dir,
              () => {
                if (f.size > THUMB_SOURCE_MAX_BYTES)
                  throw new ImageError("the image is too large to preview", "too-large");
                return readAllFd(f.fd, f.size);
              },
              f.stamp,
              width,
            );
            closeSync(f.fd);
            return imageResponse(req, { path: out }, "image/webp", `${f.stamp}-${width}`);
          } catch {
            // A machine that cannot decode it (an AVIF without an AV1
            // decoder): the original stands in, which the browser may read.
            return imageResponse(req, original, f.type, f.stamp);
          }
        } catch (e) {
          return refusal(e);
        }
      }
      if (req.method === "POST" && path === "/fs/image") {
        touch();
        if (crossSite(req)) return imageRefusal(403, "images come in from this app's own page");
        try {
          const q = url.searchParams;
          const onTaken = q.get("onTaken") ?? "ask";
          if (onTaken !== "ask" && onTaken !== "keep-both" && onTaken !== "replace")
            throw new SessionError(`onTaken is ask, keep-both or replace, not ${onTaken}`, 400, [
              "ask",
              "keep-both",
              "replace",
            ]);
          const dir = q.get("dir");
          const doc = q.get("doc");
          const how = q.get("how") ?? "drop";
          if (how !== "paste" && how !== "drop")
            throw new SessionError(`how is paste or drop, not ${how}`, 400, ["paste", "drop"]);
          const tooLarge = () =>
            new SessionError(
              `that file is larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB: not brought in`,
              400,
            );
          const declared = Number(req.headers.get("content-length") ?? 0);
          if (declared > IMAGE_MAX_BYTES) throw tooLarge();
          // Counted as it streams in: a chunked body with no length stops at the cap.
          const bytes = await readCapped(req.body, IMAGE_MAX_BYTES);
          if (!bytes) throw tooLarge();
          // A body that ended before its declared length is a cut-off upload:
          // written as it stands it would be a broken file under a good name.
          // Bun aborts the read when the connection closes early (the catch
          // below refuses it); this holds should a body ever end short instead.
          if (req.headers.has("content-length") && bytes.byteLength < declared)
            throw new SessionError(
              `the upload ended after ${bytes.byteLength} of ${declared} bytes: not brought in`,
              400,
            );
          // Onto a bundle's view (a board): into its own `assets/`.
          const bundle = q.get("bundle");
          if (bundle)
            return Response.json({
              ok: true,
              ...(await imageIntoBundle(surfacePath(bundle), q.get("name") ?? "", bytes, how)),
            });
          // Into a document's editor: beside the document, never asked about.
          if (doc)
            return Response.json({
              ok: true,
              ...(await imageBeside(surfacePath(doc), q.get("name") ?? "", bytes, how)),
            });
          const r = await imageIn(q.get("name") ?? "", bytes, {
            ...(dir ? { dir: surfacePath(dir) } : {}),
            onTaken,
          });
          return Response.json({ ok: true, ...r });
        } catch (e) {
          return refusal(e);
        }
      }
      if (req.method === "POST" && path === "/cmd") {
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return Response.json({ ok: false, error: "bad json" }, { status: 400 });
        }
        touch();
        // Only the agent's CLI posts here: a call is the agent at work, unless
        // the CLI says it is its own bookkeeping (`open` adding its paths).
        if (req.headers.get(NOT_PRESENCE_HEADER) !== "1") holdAgent(presence.agentGraceMs());
        if (body === null || typeof body !== "object" || Array.isArray(body))
          return Response.json(
            { ok: false, error: 'a command must be a JSON object, with its "op"' },
            { status: 400 },
          );
        try {
          const cmd = body as Record<string, unknown> & { op?: string };
          const hit = typeof cmd.op === "string" ? verbs.has(cmd.op) : false;
          if (hit) {
            const r = await callVerb(cmd.op as string, cmd, { from: "agent", reply: () => {} });
            const result = r?.result;
            return Response.json({
              ok: true,
              ...(result && typeof result === "object" ? (result as object) : {}),
            });
          }
          refuseMissingDir(cmd);
          checkAgentCmd(cmd);
          beforeKitAct(cmd.op);
          return Response.json({ ok: true, ...(await handleAgentCmd(body as AgentCmd)) });
        } catch (e) {
          return refusal(e);
        }
      }
      const custom = await opts.http?.(req, url, ctx);
      if (custom) return custom;
      if (mode === "release" && distDir) {
        const asset = serveFromDist(distDir, path === "/" ? "index.html" : path.slice(1));
        if (asset) return asset;
      }
      return Response.json({ error: "not found" }, { status: 404 });
    },
    websocket: {
      open(ws) {
        core.addSocket(ws);
        touch();
        // A new connection (a reconnect too) is a new key in `viewSent`, so
        // its first frame carries the app's view whole.
        const state = viewState();
        sendState(ws, state, opts.appState ? JSON.stringify(state.appState) : null, {});
      },
      async message(ws, raw) {
        touch();
        let msg: ClientOp;
        let rid: string | number | undefined;
        try {
          msg = JSON.parse(
            typeof raw === "string" ? raw : new TextDecoder().decode(raw),
          ) as ClientOp;
        } catch (e) {
          process.stderr.write(`${app.name}: bad json from browser: ${e}\n`);
          return;
        }
        const idOf = (msg as { rid?: unknown } | null)?.rid;
        rid = typeof idOf === "string" || typeof idOf === "number" ? idOf : undefined;
        // An edit is the daemon's to answer from here, taken or refused (an
        // app's `beforeKitAct`, a non-active version): the stamp on what this
        // surface is sent next (`relayEdit`). Set before anything can refuse
        // it, or the surface would wait on it, passing over every relay.
        if (rid !== undefined && (msg as { op?: unknown } | null)?.op === "edit")
          saving.markEditTaken(ws, rid);
        try {
          const name = (msg as { op?: unknown } | null)?.op;
          if (typeof name === "string" && verbs.has(name)) {
            await callVerb(name, msg as unknown as Record<string, unknown>, {
              from: "surface",
              surface: surfaceId(ws),
              reply: (frame) => replyRaw(ws, frame, rid),
            });
            return;
          }
          beforeKitAct(name);
          await handleClientOp(ws, msg, rid);
        } catch (e) {
          // A refusal the human caused (edit a non-active version, open a
          // vanished file) reaches them as an error frame the surface shows: a
          // chat-visible system line would be too loud for a keystroke.
          replyRaw(
            ws,
            {
              op: "error",
              message: messageOf(e),
              ...(e instanceof SessionError && e.hint ? { hint: e.hint } : {}),
            },
            rid,
          );
        }
      },
      close(ws) {
        core.dropSocket(ws);
        const id = core.surfaceIdOf(ws);
        if (id && opts.hooks?.onSurfaceClose) {
          try {
            opts.hooks.onSurfaceClose(id, ctx);
          } catch (e) {
            process.stderr.write(`${app.name}: onSurfaceClose failed: ${messageOf(e)}\n`);
          }
        }
      },
    },
  });

  return { server };
}
