/**
 * THE DAEMON'S WATCHING, AND THE NEWS FROM OUTSIDE: the watchers on what the
 * session keeps a reading of, the reads they wait for (each path's settle and
 * the missing recheck), the cue that the context changed, the watchers'
 * resync, and what a change from outside is said as (`handleFileEvent`,
 * `announceOutside`, `tellInvalidJson`). `boot()` (`../server.ts`) builds it
 * after the app's context, where its code ran, and arms the first watchers
 * once the server listens. Tier 2 of the daemon parts
 * (docs/architecture/workspace-session.md): it takes the kernel and the
 * views' lines, one way. The watchers, the timers and the paths waiting are
 * its own; `stop()` closes and clears them where `close` did, and
 * `closeWatchers()` closes the watchers where a failed boot did.
 */

import { type FSWatcher, watch } from "node:fs";
import { join } from "node:path";
import { describeJsonProblem } from "../../lib/json.ts";
import { pruneThumbs } from "../images";
import type { DocView } from "../protocol";
import type { AppDeclaration, FileEvent, WorkspaceSession } from "../session";
import type { DaemonCore } from "./core.ts";
import { isDotPath } from "./landings.ts";
import {
  CONTEXT_CHANGED_MAX_WAIT_MS,
  CONTEXT_CHANGED_SETTLE_MS,
  MISSING_RECHECK_MS,
  WATCH_SETTLE_MS,
} from "./rules.ts";
import type { WorkspaceDaemonOptions } from "./types.ts";
import type { DaemonViews } from "./views.ts";

/** What watching is handed: the kernel, `boot()`'s values, the views' lines and `docName`. */
export type WatchingNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "watch">;
  app: AppDeclaration;
  refreshAppView: DaemonViews["refreshAppView"];
  line: DaemonViews["line"];
  announce: DaemonViews["announce"];
  /** A document as a chat line names it for the human. */
  docName: (slug: string) => string;
};

/** The watching part `boot()` builds. */
export type DaemonWatching = ReturnType<typeof createWatching>;

export function createWatching(n: WatchingNeeds) {
  const { core, session, opts, app, refreshAppView, line, announce, docName } = n;
  const { send, emit, broadcastState } = core;

  // --- the watcher ----------------------------------------------------------
  //
  // `node:fs` `watch` (Bun's built-in), not a native watcher addon: an addon's
  // loader does a runtime `require()` of a per-platform package that a bundle
  // does not inline. Measured under Bun on macOS: a recursive directory watch
  // reports an in-place write, an atomic tmp+rename save, and both again in a
  // subdirectory. The hash-compare and self-write suppression live in the
  // session.
  const watchers = new Map<string, FSWatcher>();
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  // A file under the context changed on disk: tell the surfaces, once a burst
  // settles, so a view of the whole context (the link check) can ask again. A
  // change to a document the session does not hold sends no snapshot, so
  // without this such a view would go stale. Carries nothing; it is a cue.
  // The app's view is asked for again at the same moment (`refreshAppView`),
  // and a state frame goes out only if it changed.
  // The session's own version files are not the context: an edit's write
  // lands there, and the surface that sent the edit already knows of it.
  // The settle is trailing, with a cap: a steady trickle of writes (one every
  // few hundred ms) never settles, so while events keep coming the cue fires
  // at least every `CONTEXT_CHANGED_MAX_WAIT_MS`.
  let contextChanged: ReturnType<typeof setTimeout> | null = null;
  let contextChangedSince = 0;
  const cueContextChanged = () => {
    if (contextChanged) clearTimeout(contextChanged);
    else contextChangedSince = performance.now();
    const capLeft = contextChangedSince + CONTEXT_CHANGED_MAX_WAIT_MS - performance.now();
    contextChanged = setTimeout(
      () => {
        contextChanged = null;
        if (core.closed()) return;
        send({ op: "context.changed" });
        pruneImageThumbs();
        refreshAppView();
      },
      Math.max(0, Math.min(CONTEXT_CHANGED_SETTLE_MS, capLeft)),
    );
    contextChanged.unref?.();
  };
  /**
   * Drop cached thumbnails no image in the context has now (a file changed,
   * renamed away, deleted), once the context settles and on close. Best-effort.
   */
  const pruneImageThumbs = () => {
    try {
      pruneThumbs(session.dir, session.media.imageStamps());
    } catch {
      /* a cache: the next prune tries again */
    }
  };
  const onFs = (abs: string, inContext = true) => {
    if (inContext) cueContextChanged();
    const t = pending.get(abs);
    if (t) clearTimeout(t);
    pending.set(
      abs,
      setTimeout(() => {
        pending.delete(abs);
        let evs: FileEvent[] = [];
        try {
          evs = session.reconcile.onFileEvents(abs);
        } catch (e) {
          process.stderr.write(`${app.name}: watcher: ${e}\n`);
        }
        for (const ev of evs) handleFileEvent(ev);
        // The documents at or under the path are asked after by path (a
        // deleted folder may be reported only as the folder), a moment later,
        // so a file gone only for an instant is never called missing.
        const prev = rechecks.get(abs);
        if (prev) clearTimeout(prev);
        rechecks.set(
          abs,
          setTimeout(() => {
            rechecks.delete(abs);
            if (core.closed()) return;
            try {
              for (const gone of session.reconcile.originalsUnder(abs)) handleFileEvent(gone);
            } catch (e) {
              process.stderr.write(`${app.name}: watcher: ${e}\n`);
            }
          }, MISSING_RECHECK_MS),
        );
      }, WATCH_SETTLE_MS),
    );
  };
  const rechecks = new Map<string, ReturnType<typeof setTimeout>>();
  // Watchers synced again once a burst under a listed folder settles, so a
  // `_meta/profiles/` made after the session started is watched too.
  let resync: ReturnType<typeof setTimeout> | null = null;
  const resyncSoon = () => {
    if (resync) clearTimeout(resync);
    resync = setTimeout(() => {
      resync = null;
      if (!core.closed()) syncWatchers();
    }, CONTEXT_CHANGED_SETTLE_MS);
    resync.unref();
  };
  const syncWatchers = () => {
    const want = new Map(
      session.contextPart
        .watchRoots()
        .map((r) => [`${r.recursive ? "R" : "F"}:${r.watch}>${r.path}`, r]),
    );
    for (const [key, w] of watchers)
      if (!want.has(key)) {
        w.close();
        watchers.delete(key);
      }
    for (const [key, r] of want) {
      if (watchers.has(key)) continue;
      try {
        const inContext = r.path !== session.docsDir;
        // Watched at the realpath, reported under the stored path form.
        const w = (opts.watch ?? watch)(r.watch, { recursive: r.recursive }, (_event, name) => {
          // A listed document's folder is watched alone, and its
          // `_meta/profiles/` beside it only once it exists (`watchRoots`):
          // a `_meta` appearing there is a cue to look again.
          if (name && !r.recursive && r.entryId && name.toString() === "_meta") resyncSoon();
          if (name) onFs(join(r.path, name.toString()), inContext && !isDotPath(name.toString()));
          else if (r.entryId) onFs(r.path, inContext);
        });
        w.on("error", () => {
          /* the directory went away; the next sync drops it */
        });
        watchers.set(key, w);
      } catch {
        /* unwatchable (gone, permissions): outside changes there go unseen */
      }
    }
  };

  const announceOutside = (
    doc: string,
    version: number,
    path: string,
    preservedAs: number,
    preservedPath: string,
  ) => {
    emit("version.created", {
      doc,
      version: preservedAs,
      fromVersion: version,
      by: "agent",
      path: preservedPath,
      preserved: true,
    });
    announce(
      `v${version} of ${docName(doc)} is the active version and was written from outside the editor. That text is kept as v${preservedAs}; the active version keeps your text. Agent edits belong in a new version (version-new).`,
      { fact: "active.outside", doc, version, path, preservedAs, preservedPath },
      `v${version} of ${doc} is the active version and was written from outside the editor. That text is kept as v${preservedAs}; the active version keeps your text. Agent edits belong in a new version (version-new).`,
    );
  };

  /**
   * A version written from outside (the agent's own tools, after
   * `version-new`) that leaves a JSON document not parsing: said to the agent
   * on the log, with where and why, since Save will refuse it. Not in the
   * chat: the human has not asked for it and may never activate it.
   */
  const tellInvalidJson = (doc: string, version: number) => {
    let p: ReturnType<typeof session.documents.jsonProblemOf>;
    let view: DocView;
    try {
      p = session.documents.jsonProblemOf(doc, version);
      view = session.views.doc(doc);
    } catch {
      return;
    }
    if (!p) return;
    const { name } = view;
    const path = view.versions.find((v) => v.n === version)?.path ?? "";
    emit("system", {
      text: `v${version} of ${name} is not valid JSON (${describeJsonProblem(p)}). Save, and your activate and merge, refuse it until it parses: fix ${path}.`,
      fact: "json.invalid",
      doc,
      version,
      path,
      line: p.line,
      column: p.column,
      problem: p.problem,
    });
  };

  const handleFileEvent = (ev: FileEvent) => {
    switch (ev.kind) {
      case "version.changed":
        send({
          op: "version.text",
          doc: ev.doc,
          version: ev.version,
          text: ev.text,
          origin: "remote",
        });
        broadcastState();
        tellInvalidJson(ev.doc, ev.version);
        return;
      case "version.created":
        emit("version.created", {
          doc: ev.doc,
          version: ev.version,
          by: "agent",
          path: ev.path,
          adopted: true,
          ...(ev.renamedFrom !== undefined ? { renamedFrom: ev.renamedFrom } : {}),
        });
        line(
          ev.renamedFrom !== undefined
            ? `A file written directly as v${ev.renamedFrom} of ${docName(ev.doc)} reused a number that was already taken, so it is kept as v${ev.version} (${ev.path}).`
            : `v${ev.version} of ${docName(ev.doc)} appeared (written directly to ${ev.path})`,
        );
        tellInvalidJson(ev.doc, ev.version);
        return;
      case "active.outside": {
        // The agent never writes the version the human is editing. The outside
        // text is kept as a new agent version and the active version keeps the
        // human's text: nothing is lost, and the human's buffer is not touched.
        announceOutside(ev.doc, ev.version, ev.path, ev.preservedAs, ev.preservedPath);
        tellInvalidJson(ev.doc, ev.preservedAs);
        return;
      }
      case "original.reloaded":
        send({
          op: "version.text",
          doc: ev.doc,
          version: ev.version,
          text: ev.text,
          origin: "remote",
        });
        announce(
          `${session.places.display(ev.original)} changed on disk: reloaded (you had no unsaved edits).`,
          {
            fact: "original.reloaded",
            doc: ev.doc,
          },
          `${ev.original} changed on disk: reloaded (you had no unsaved edits).`,
        );
        return;
      case "original.conflict":
        announce(
          `${session.places.display(ev.original)} changed on disk while you have unsaved edits. Save overwrites it with yours; Revert takes the file's version.`,
          { fact: "original.conflict", doc: ev.doc },
          `${ev.original} changed on disk while you have unsaved edits. Save overwrites it with yours; Revert takes the file's version.`,
        );
        return;
      case "original.missing":
        announce(
          ev.folder
            ? `${session.places.display(ev.original)} is gone from disk, and so is its folder (deleted or moved outside the app). The text and its versions are still here: Close puts it away, and Save makes the folder and the file again only when asked.`
            : `${session.places.display(ev.original)} is gone from disk (deleted or moved outside the app). The text and its versions are still here: Close puts it away, and Save recreates the file only when asked.`,
          { fact: "original.missing", doc: ev.doc, original: ev.original, folder: ev.folder },
        );
        return;
      case "original.back":
        announce(`${session.places.display(ev.original)} is back on disk, as it was.`, {
          fact: "original.back",
          doc: ev.doc,
          original: ev.original,
        });
        return;
      case "tree":
        broadcastState();
        return;
      case "bundle": {
        // Quiet: the file is on disk to read, and a view of the bundle is
        // told directly. Its row may have a new title, so the state goes too.
        send({ op: "bundle.changed", path: ev.path, file: ev.file });
        emit(
          "system",
          {
            text: `${session.places.display(ev.file)} changed on disk, in ${session.places.display(ev.path)}.`,
            fact: "bundle.changed",
            path: ev.path,
            file: ev.file,
          },
          { wake: false },
        );
        broadcastState();
        return;
      }
    }
  };

  return {
    syncWatchers,
    pruneImageThumbs,
    handleFileEvent,
    announceOutside,
    tellInvalidJson,
    /** What a boot that failed after binding does for watching: the watchers, closed. */
    closeWatchers(): void {
      for (const w of watchers.values()) w.close();
      watchers.clear();
    },
    /**
     * What `close` does for watching, in its order: the watchers closed, then
     * the paths waiting to be read, the missing rechecks, the context cue and
     * the resync cleared.
     */
    stop(): void {
      for (const w of watchers.values()) w.close();
      watchers.clear();
      for (const t of pending.values()) clearTimeout(t);
      for (const t of rechecks.values()) clearTimeout(t);
      if (contextChanged) clearTimeout(contextChanged);
      if (resync) clearTimeout(resync);
    },
  };
}
