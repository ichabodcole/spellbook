/**
 * The session: the daemon's state, and the only code that writes a file.
 *
 * The daemon owns the session (context, docs, versions, which is active, the
 * chat, the tasks) and persists it as `manifest.json`; every version's text is
 * a file in the session folder, so the agent edits versions with its own file
 * tools.
 *
 *     <sessions root>/<sessionId>/
 *       manifest.json              written atomically, on status changes only
 *       docs/<slug>/v1.md, v2.md   one file per version
 *
 * The write rules, each a decision rather than a habit:
 *
 * - The original is written only by `save`. Opening copies it to v1; nothing
 *   else touches it.
 * - Every write this module makes is remembered by content hash (the `owned`
 *   map, in `session/writes.ts`), so the watcher can tell the daemon's own writes from anyone else's. A
 *   write to the active version that is not ours is a mistake the daemon
 *   announces.
 * - The agent never writes the active version. That is enforced socially by the
 *   skill and detected here, not prevented: the file is the agent's medium.
 * - The manifest is written on status changes, never on progress ticks.
 *
 * Nothing here knows about sockets, HTTP or the event log. The daemon calls a
 * method, gets a result, and decides what to broadcast; that split is what
 * lets the unit tests drive the whole model with a temp folder.
 */

// ⛔ No raw write from `node:fs` here: every write goes through `./disk.ts`
// (`this.places.world` for the world the sets show, `this.own` for the session's
// own files), which checks each path at the syscall. The ward
// `grimoire/kit-disk-write-ward.test.ts` holds this file to it.
import { closeSync, existsSync, fstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { isImageName, sniffImage } from "../lib/docFormat.ts";
import type { JsonProblem } from "../lib/json.ts";
import type { ImageDescription, ImageSource } from "../lib/sidecar.ts";
import type { Disk } from "./disk";
import type { Finding, Overlap } from "./doctor";
import type { ClosedBy } from "./events";
import { openNoFollow, readHeadFd, stampOf } from "./images";
import type { LinkSlot } from "./linkEdges";
import type { LinkOrigin, Resolution } from "./links";
import {
  keepPreMigrate,
  migrateRefusal,
  PRE_MIGRATE_FILE,
  runManifestMigrate,
} from "./manifestMigrate";
import type { EdgeBreak, MovePlan } from "./movePlan";
import { hasHomeWorkspace, holdsOwnPlaces, inOwnPlaces, notAddedWhole, notASet } from "./noHome";
import type {
  Author,
  Backlinks,
  ContextEntry,
  DiffPayload,
  DiffSide,
  Doc,
  DocCardSummary,
  DocLinkFixes,
  DocSummary,
  DocText,
  DocumentProfile,
  DocView,
  DroppedLink,
  EmbedView,
  GraphOptions,
  ImageView,
  LinkCheck,
  LinkCheckOptions,
  LinkGraph,
  LinkHeadings,
  LinkTargets,
  Message,
  Note,
  Outlinks,
  PlacedNote,
  ProfileCheck,
  ProfilesReport,
  RelationsAt,
  RelationsReport,
  SearchReport,
  Session,
  Task,
  TaskStatus,
  TrashPreview,
  Version,
  WikiBreak,
} from "./protocol";
import { Chats } from "./session/chats.ts";
import { Compare } from "./session/compare.ts";
import { Context } from "./session/context.ts";
import { Documents } from "./session/documents.ts";
import { SessionError } from "./session/errors.ts";
import { IMPORTED_DIR, MANIFEST_FORMAT } from "./session/facts.ts";
import { Follow } from "./session/follow.ts";
import { ImageImport } from "./session/imageImport.ts";
import { LinkChecker } from "./session/linkCheck.ts";
import { LinkReports } from "./session/linkReports.ts";
import { LinkResolve } from "./session/linkResolve.ts";
import { migrateSlot, refuseForeignManifest, refuseMalformedManifest } from "./session/manifest.ts";
import { Media } from "./session/media.ts";
import { MovePlanner } from "./session/movePlan.ts";
import { checkSessionId, contentHash, newSessionId, nowIso, randHex } from "./session/names.ts";
import { Notes } from "./session/notes.ts";
import { overlapOf, realOr } from "./session/paths.ts";
import { Places } from "./session/places.ts";
import { Placing } from "./session/placing.ts";
import { Profiles } from "./session/profiles.ts";
import { ReadIndex } from "./session/readIndex.ts";
import { Reconcile } from "./session/reconcile.ts";
import { Relations } from "./session/relations.ts";
import { RelinkOnMove } from "./session/relinkOnMove.ts";
import { Saving } from "./session/saving.ts";
import { Search } from "./session/search.ts";
import { Sets } from "./session/sets.ts";
import { Sidecars } from "./session/sidecars.ts";
import { State } from "./session/state.ts";
import { Structure } from "./session/structure.ts";
import { Tasks } from "./session/tasks.ts";
import { Trash } from "./session/trash.ts";
import {
  type AppDeclaration,
  type ContextIndex,
  checkApp,
  type FileEvent,
  type NewTask,
  type RestoreReport,
} from "./session/types.ts";
import { Viewer } from "./session/viewer.ts";
import { Views } from "./session/views.ts";
import { Workspace } from "./session/workspace.ts";
import { Writes } from "./session/writes.ts";
import { entryForPath } from "./tree";

// Tier 0 of the session parts (docs/architecture/workspace-session.md): every
// name this module exported before the split, still exported from here.
export { GoneError, SessionError, UnseenChangeError } from "./session/errors.ts";
export {
  BACKLINK_CAP,
  EMBED_CAP,
  GRAPH_CAP,
  IMAGES_DIR,
  IMPORTED_DIR,
  LINK_CHECK_CAP,
  MANIFEST_FORMAT,
  PROFILE_CHECK_CAP,
  PROFILE_WARNINGS_PER_DOC,
} from "./session/facts.ts";
export {
  bundleNameAt,
  caseInsensitiveAt,
  checkSessionId,
  contentHash,
  copyName,
  entryAt,
  fitName,
  NAME_MAX_BYTES,
  newSessionId,
  nowIso,
  sideName,
  tilde,
  uncopied,
} from "./session/names.ts";
// The note guard lives with the notes (`session/notes.ts`), loaded lazily
// there; re-exported so the daemon and its tests import it from here.
export { loadNoteGuard } from "./session/notes.ts";
export { bundleHolding, overlapOf, realOr, treeHash } from "./session/paths.ts";
export {
  type AppDeclaration,
  type AppSlot,
  checkApp,
  FINISHED,
  type FileEvent,
  isFinished,
  type NewTask,
  type RestoreReport,
  type ScanAt,
  type ScanRule,
} from "./session/types.ts";

export class WorkspaceSession {
  readonly dir: string;
  /**
   * Tier 1 (docs/architecture/workspace-session.md): the core every part takes,
   * built first. `core` and `writes` stay private: the manifest and the
   * own-write record are written only through the parts that own them.
   */
  private readonly core: State;
  readonly places: Places;
  private readonly writes: Writes;
  /** Tier 2: the chat. */
  readonly chats: Chats;
  /** Tier 2: the context and its scan filter (`contextPart`, since `context` is a public getter). */
  readonly contextPart: Context;
  /** Tier 2: our own workspace and no home (`workspacePart`, since `workspace` is a public getter). */
  readonly workspacePart: Workspace;
  /** Tier 2: what is on screen, the only writer of `openDoc`, `openImage` and `docAside`. */
  readonly viewer: Viewer;
  /** Tier 2: the images the session shows, as files. */
  readonly media: Media;
  /** Tier 2: an image's description, its sidecar. */
  readonly sidecars: Sidecars;
  /** Tier 2: placing a new thing on disk (free names, adopting what landed). */
  readonly placing: Placing;
  /** Tier 3: the documents the session holds, and their versions. */
  readonly documents: Documents;
  /** Tier 3: following a move, and the moves this daemon made. */
  readonly follow: Follow;
  /** Tier 3: the task list (`taskList`, since `tasks()` is a public verb). */
  readonly taskList: Tasks;
  /** Tier 4: comparing and merging (`comparePart`, since `compare()` is a public verb). */
  readonly comparePart: Compare;
  /** Tier 4: the watcher's question, whose write was that (reconcile). */
  readonly reconcile: Reconcile;
  /** Tier 4: saving, the one write to an original. */
  readonly saving: Saving;
  /** Tier 4: the notes on a document. */
  readonly notes: Notes;
  /** Tier 4: the read side (S5): the read index, resolving, profiles, relations, search. */
  readonly readIndex: ReadIndex;
  readonly linkResolve: LinkResolve;
  /** `profilesPart`, `relationsPart`, `searchPart`: `profiles()`, `relations()` and `search()` are public verbs. */
  readonly profilesPart: Profiles;
  readonly relationsPart: Relations;
  readonly searchPart: Search;
  /** Tier 4: the Trash, the human's delete. */
  readonly trash: Trash;
  /** Tier 5: the link check (`linkCheckPart`, since `linkCheck()` is a public verb) and the link reports. */
  readonly linkCheckPart: LinkChecker;
  readonly linkReports: LinkReports;
  /** Tier 5: links that follow a rename or move, and undoing a creation. */
  readonly relinkOnMove: RelinkOnMove;
  /** Tier 5: images coming in, and a description kept with its image. */
  readonly imageImport: ImageImport;
  /** Tier 5: the move preview (`movePlanPart`, since `movePlan()` is a public verb). */
  readonly movePlanPart: MovePlanner;
  /** Tier 5: structure, real changes on disk. */
  readonly structure: Structure;
  /** Tier 5: set promotion, and a folder where the caller names. */
  readonly sets: Sets;
  /** Tier 5: the whole view, the snapshot's half and the findings. */
  readonly views: Views;
  /** What a restore found changed while no daemon was watching. */
  restoreReport: RestoreReport = { outside: [], tasks: [] };

  private constructor(
    readonly sessionsRoot: string,
    readonly app: AppDeclaration,
    manifest: Session,
  ) {
    this.core = new State(sessionsRoot, app, manifest);
    this.dir = this.core.dir;
    this.places = new Places(this.core);
    this.writes = new Writes(this.core, this.places);
    this.chats = new Chats(this.core, { persist: () => this.persist() });
    this.workspacePart = new Workspace(this.core, this.places, { persist: () => this.persist() });
    this.viewer = new Viewer(this.core);
    this.media = new Media(this.core, this.places);
    this.sidecars = new Sidecars(this.core, this.places, {
      activeText: (d) => this.documents.activeText(d),
    });
    this.contextPart = new Context(
      this.core,
      this.places,
      this.viewer,
      this.media,
      this.sidecars,
      this.workspacePart,
      { persist: () => this.persist(), closeImage: () => this.closeImage() },
    );
    this.placing = new Placing(this.core, this.places, this.contextPart);
    this.documents = new Documents(this.core, this.places, this.writes, this.viewer, {
      persist: () => this.persist(),
    });
    this.follow = new Follow(this.core, this.places, this.viewer, this.contextPart, {
      resolveFrom: (target, src, entry, origin, index, kind) =>
        this.linkResolve.resolveFrom(target, src, entry, origin, index, kind),
    });
    this.taskList = new Tasks(this.core, { persist: () => this.persist() });
    this.comparePart = new Compare(this.core, this.documents);
    this.reconcile = new Reconcile(
      this.core,
      this.places,
      this.writes,
      this.viewer,
      this.documents,
      this.contextPart,
      { persist: () => this.persist() },
    );
    this.saving = new Saving(
      this.core,
      this.places,
      this.writes,
      this.viewer,
      this.documents,
      this.contextPart,
      this.reconcile,
      { persist: () => this.persist() },
    );
    this.notes = new Notes(this.core, this.chats, this.documents, {
      persist: () => this.persist(),
    });
    this.readIndex = new ReadIndex(this.core, this.places, this.documents, this.contextPart);
    this.linkResolve = new LinkResolve(
      this.core,
      this.places,
      this.readIndex,
      this.media,
      this.sidecars,
      this.documents,
      {
        docsAfter: (index, world) => this.movePlanPart.docsAfter(index, world),
        typedLinks: (index, all) => this.relationsPart.typedLinks(index, all),
        relationPass: (index) => this.relationsPart.relationPass(index),
      },
    );
    this.profilesPart = new Profiles(this.core, this.places, this.readIndex);
    this.relationsPart = new Relations(
      this.places,
      this.readIndex,
      this.linkResolve,
      this.profilesPart,
    );
    this.searchPart = new Search(this.places, this.readIndex, this.sidecars);
    this.linkCheckPart = new LinkChecker(
      this.core,
      this.places,
      this.readIndex,
      this.linkResolve,
      this.relationsPart,
      this.follow,
    );
    this.linkReports = new LinkReports(
      this.core,
      this.places,
      this.readIndex,
      this.linkResolve,
      this.profilesPart,
      this.relationsPart,
      this.documents,
    );
    this.trash = new Trash(
      this.core,
      this.places,
      this.viewer,
      this.sidecars,
      this.contextPart,
      this.documents,
      { persist: () => this.persist() },
    );
    this.relinkOnMove = new RelinkOnMove(
      this.core,
      this.places,
      this.writes,
      this.viewer,
      this.contextPart,
      this.documents,
      this.reconcile,
      this.readIndex,
      this.linkResolve,
      {
        persist: () => this.persist(),
        entryAfter: (path, world, entryOf) => this.movePlanPart.entryAfter(path, world, entryOf),
      },
    );
    this.imageImport = new ImageImport(
      this.core,
      this.places,
      this.media,
      this.placing,
      this.contextPart,
      this.documents,
      this.trash,
      { persist: () => this.persist() },
    );
    this.movePlanPart = new MovePlanner(
      this.core,
      this.places,
      this.placing,
      this.sidecars,
      this.readIndex,
      this.linkResolve,
      this.relinkOnMove,
      this.imageImport,
    );
    this.structure = new Structure(
      this.core,
      this.places,
      this.writes,
      this.placing,
      this.sidecars,
      this.contextPart,
      this.documents,
      this.follow,
      this.readIndex,
      this.relinkOnMove,
      this.imageImport,
      this.movePlanPart,
      { persist: () => this.persist() },
    );
    this.sets = new Sets(
      this.core,
      this.places,
      this.placing,
      this.follow,
      this.relinkOnMove,
      this.structure,
      { persist: () => this.persist() },
    );
    this.views = new Views(
      this.core,
      this.places,
      this.workspacePart,
      this.documents,
      this.taskList,
      this.notes,
      this.profilesPart,
      this.relationsPart,
      this.linkCheckPart,
      { imageView: () => this.imageView() },
    );
  }

  /** The app's part of the link layer, set once as the daemon boots ({@link ReadIndex.setLinkSlot}). */
  setLinkSlot(slot: LinkSlot | undefined): void {
    this.readIndex.setLinkSlot(slot);
  }

  /** What the app asks of the link check, set once as the daemon boots ({@link ReadIndex.setLinkCheck}). */
  setLinkCheck(opts: LinkCheckOptions | undefined): void {
    this.readIndex.setLinkCheck(opts);
  }

  static create(
    sessionsRoot: string,
    app: AppDeclaration,
    sessionId: string = newSessionId(),
    workspace?: string,
  ): WorkspaceSession {
    checkApp(app);
    checkSessionId(sessionId);
    // A new session never overwrites a saved one.
    if (existsSync(join(sessionsRoot, sessionId, "manifest.json")))
      throw new SessionError(`session ${sessionId} already exists: restore it instead`, 409);
    const s = new WorkspaceSession(sessionsRoot, app, {
      format: MANIFEST_FORMAT,
      sessionId,
      appName: app.name,
      createdAt: nowIso(),
      // Where `open` ran (the CLI passes its cwd). Nothing said: the session's
      // own `imported/` folder, made on demand. Never the home folder. An app
      // with no home workspace keeps none, whatever was passed.
      ...(hasHomeWorkspace(app)
        ? {
            workspace: workspace ? resolve(workspace) : join(sessionsRoot, sessionId, IMPORTED_DIR),
          }
        : {}),
      context: [],
      docs: [],
      openDoc: null,
      chat: [],
      tasks: [],
      app: { ...app.slot.migrate({}, 0), version: app.slot.version },
    });
    s.own.mkdir(join(s.dir, "docs"), { recursive: true });
    s.core.pinDir();
    s.persist();
    return s;
  }

  /** Reload a session from its manifest (`open --restore <id>`). */
  static restore(
    sessionsRoot: string,
    app: AppDeclaration,
    sessionId: string,
    opts: { appHome?: string } = {},
  ): WorkspaceSession {
    checkApp(app);
    checkSessionId(sessionId);
    const path = join(sessionsRoot, sessionId, "manifest.json");
    if (!existsSync(path)) throw new SessionError(`no saved session ${sessionId}`, 404);
    let raw: Record<string, unknown>;
    const stored = readFileSync(path, "utf8");
    try {
      raw = JSON.parse(stored) as Record<string, unknown>;
    } catch {
      throw new SessionError(`session ${sessionId} has a manifest that is not valid JSON`, 409);
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw))
      throw new SessionError(`session ${sessionId} has a manifest that is not a JSON object`, 409);
    // The app's whole-manifest migrate, before any check: what it returns is
    // checked below exactly as a stored manifest is, and nothing is written
    // until every check has passed.
    const migrateAt = { sessionId, dir: join(sessionsRoot, sessionId), sessionsRoot };
    const migrated = runManifestMigrate(app.migrateManifest, raw, migrateAt, (reason) => {
      throw new SessionError(migrateRefusal(app.name, sessionId, reason), 409);
    });
    raw = migrated.raw;
    // The app's write check for a conversion, asked now (before anything in the
    // session folder is touched) and again just before the conversion is written.
    const migrateWriteOrDie = (): void => {
      const why = migrated.migration ? (app.migrateWriteRefusal?.(migrateAt) ?? null) : null;
      if (why !== null) throw new SessionError(migrateRefusal(app.name, sessionId, why), 409);
    };
    migrateWriteOrDie();
    // An unknown format is refused, never guessed at: a newer kit may have
    // written fields this one would silently drop on the next write.
    if (raw.format !== MANIFEST_FORMAT)
      throw new SessionError(
        `session ${sessionId} has manifest format ${JSON.stringify(raw.format)}; this build reads format ${MANIFEST_FORMAT}`,
        409,
      );
    refuseForeignManifest(raw, app, sessionId);
    if (raw.sessionId !== sessionId)
      throw new SessionError(
        `session ${sessionId}'s manifest says it is ${JSON.stringify(raw.sessionId)}`,
        409,
      );
    // ⛔ CHECKED WHOLE, BEFORE ANYTHING IS CHANGED OR WRITTEN. A restore that
    // failed part-way (a document with no `notes`) had already marked outside
    // changes and persisted the manifest, then answered a 500.
    refuseMalformedManifest(raw, sessionId);
    const m = raw as unknown as Session;
    // A restored session is live again: whoever ended it before, nobody has
    // now. Written below, so a daemon that dies without closing leaves no
    // stale `ended` for a re-armed tail to read.
    const wasEnded = m.ended !== undefined;
    delete m.ended;
    // A kit manifest from before the name was stamped: its slot passed the
    // shape check, so it is this app's. Written with the next change.
    m.appName = app.name;
    const report: RestoreReport = { outside: [], tasks: [] };
    if (migrated.migration)
      report.manifestMigrated = {
        ...(migrated.migration.note !== undefined ? { note: migrated.migration.note } : {}),
        kept: join(sessionsRoot, sessionId, PRE_MIGRATE_FILE),
      };
    m.app = migrateSlot(app, m.app, sessionId, report);
    // A manifest written before the workspace existed: the first context entry's
    // folder, else the session's own `imported/` folder (what drops did before).
    // Never the home folder: drops and new documents would write straight into it.
    // Not a set's own folder, though: the workspace may not overlap a set
    // (`overlapOf`), so a first entry that is a set gives way to `imported/`.
    // An app with no home workspace keeps none: one a manifest still holds
    // (written before the app declared none) is dropped, never used. Its files
    // stay reachable: a folder that holds some becomes a set, below.
    let droppedWorkspace = false;
    let storedWorkspace: string | undefined;
    if (!hasHomeWorkspace(app)) {
      if (m.workspace !== undefined) {
        if (typeof m.workspace === "string" && m.workspace !== "") storedWorkspace = m.workspace;
        delete m.workspace;
        droppedWorkspace = true;
      }
    } else if (typeof m.workspace !== "string" || m.workspace === "") {
      const first = m.context[0]?.root;
      m.workspace =
        first !== undefined && overlapOf(first, m.context) === null
          ? first
          : join(sessionsRoot, sessionId, IMPORTED_DIR);
      report.workspaceDefaulted = m.workspace;
    }
    const s = new WorkspaceSession(sessionsRoot, app, m);
    s.restoreReport = report;
    s.setAppHome(opts.appHome);
    s.own.mkdir(join(s.dir, "docs"), { recursive: true });
    s.core.pinDir();
    // ⛔ A SET FROM AN OLDER MANIFEST NEVER SHOWS THE APP'S OWN PLACES. One
    // that lies among the sessions or in the app home is dropped; one that
    // holds them in plain sight is kept, narrowed by the scan's guard, which
    // leaves them out of it. Said in the chat either way.
    s.settleOwnPlaceSets(report);
    // Mirrors are re-read, not trusted: the folder may have changed while no
    // daemon was watching it.
    for (const e of s.core.m.context) if (e.membership === "mirrored") s.contextPart.rescan(e.id);
    // A manifest from before entries kept their root's realpath: taken now.
    for (const e of s.core.m.context) if (!e.realRoot) e.realRoot = realOr(e.root);
    if (storedWorkspace !== undefined) {
      const added = s.keepDroppedWorkspace(storedWorkspace);
      if (added) report.workspaceAdded = added;
    }
    for (const d of s.core.m.docs) {
      const p = s.core.versionPath(d, d.active);
      const text = existsSync(p) ? readFileSync(p, "utf8") : "";
      s.documents.adoptActive(d, text);
      // An original changed while the session was closed was invisible here, so
      // the next Save overwrote it unannounced. The manifest holds the
      // original's hash as of the last open, save, revert or reload; a
      // different hash now is an outside change, marked exactly as a live one
      // with a dirty buffer is: asked, never merged or reloaded.
      let now: string | null = null;
      try {
        now = contentHash(readFileSync(d.original, "utf8"));
      } catch {
        now = null;
      }
      // A file that is gone is marked missing rather than changed: the pane says
      // so, and Save recreates it only when asked.
      if (now === null) {
        d.missing = true;
        report.outside.push({ doc: d.slug, original: d.original, missing: true });
      } else {
        delete d.missing;
        if (now !== d.originalHash) {
          // Already asked before the restart: still about the text asked about
          // then, so a newer one is asked about at Save, not kept over unseen.
          if (!d.outsideChanged) d.outsideHash = now;
          d.outsideChanged = true;
          report.outside.push({ doc: d.slug, original: d.original, missing: false });
        }
      }
    }
    // The daemon that ran a daemon task is gone, so nothing will finish it: a
    // running one failed, a queued one is cancelled (re-running it unasked could
    // spend money). The agent outlives the daemon, so an agent task is left as
    // it was, and so is a human task.
    for (const t of s.core.m.tasks) {
      if (t.by !== "daemon") continue;
      const was = t.status;
      if (was === "running") {
        t.status = "failed";
        t.detail = "the daemon stopped while this was running (session restored)";
      } else if (was === "open") {
        t.status = "cancelled";
        t.detail = "the daemon stopped before this started (session restored)";
      } else continue;
      t.updatedAt = nowIso();
      report.tasks.push({ id: t.id, title: t.title, was, now: t.status });
    }
    if (
      wasEnded ||
      report.outside.length > 0 ||
      report.tasks.length > 0 ||
      report.workspaceDefaulted ||
      droppedWorkspace ||
      (report.ownPlaceSets?.length ?? 0) > 0 ||
      report.slotMigratedFrom !== undefined ||
      report.manifestMigrated
    ) {
      // A converted manifest keeps what it replaced, written first: a failure
      // between the two leaves the original readable.
      if (report.manifestMigrated) {
        migrateWriteOrDie();
        keepPreMigrate(s.dir, stored, s.own);
      }
      s.persist();
    }
    return s;
  }

  static listSaved(sessionsRoot: string): string[] {
    try {
      return readdirSync(sessionsRoot).filter((id) =>
        existsSync(join(sessionsRoot, id, "manifest.json")),
      );
    } catch {
      return [];
    }
  }

  /**
   * A restored no-home session's dropped workspace folder, added as an
   * ordinary set when it still holds files (as the converter adds the shipped
   * session's old workspace), so they stay reachable as a destination. Not the
   * session's own `imported/`, a folder a set already shows, or one no set
   * should mirror whole (`notAddedWhole`). Returns the folder when added.
   */
  private keepDroppedWorkspace(folder: string): string | undefined {
    if (realOr(folder) === realOr(join(this.dir, IMPORTED_DIR))) return undefined;
    if (notAddedWhole(folder, this.sessionsRoot) !== null) return undefined;
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return undefined; // gone, or not a folder
    }
    if (!names.some((n) => !n.startsWith("."))) return undefined;
    const real = realOr(folder);
    if (
      this.core.m.context.some(
        (e) =>
          e.membership === "mirrored" &&
          (real === realOr(e.root) || real.startsWith(realOr(e.root) + sep)),
      )
    )
      return undefined;
    // As `addContext` does, but unpersisted: the restore writes the manifest
    // once, after it keeps any pre-migrate copy.
    const id = `c-${randHex(3)}`;
    const entry = entryForPath(
      resolve(folder),
      id,
      (root) => this.contextPart.scanSkip(id, root),
      this.contextPart.scanGuard(),
    );
    if (entry.membership !== "mirrored") return undefined;
    this.core.m.context.push(entry);
    this.contextPart.relink();
    return folder;
  }

  /** Point the workspace at an existing folder ({@link Workspace.setWorkspace}). */
  setWorkspace(rawPath: string): { path: string; from: string } {
    return this.workspacePart.setWorkspace(rawPath);
  }

  /** The set the workspace folder is, or is inside, or null ({@link Workspace.workspaceOverlap}). */
  workspaceOverlap(): Overlap | null {
    return this.workspacePart.workspaceOverlap();
  }

  /** The overlap to say at startup, or null ({@link Workspace.overlapToSay}). */
  overlapToSay(): (Overlap & { workspace: string }) | null {
    return this.workspacePart.overlapToSay();
  }

  get openDocSlug(): string | null {
    return this.core.m.openDoc;
  }

  get context(): readonly ContextEntry[] {
    return this.core.m.context;
  }

  /** The app's slot data, without its `version` (a copy) ({@link Workspace.appSlot}). */
  get appSlot(): Record<string, unknown> {
    return this.workspacePart.appSlot;
  }

  /** Change the app's slot and persist ({@link Workspace.updateApp}). */
  updateApp(change: (slot: Record<string, unknown>) => void): void {
    this.workspacePart.updateApp(change);
  }

  /** Every directory the watcher must see, each watched at its realpath ({@link Context.watchRoots}). */
  watchRoots(): { path: string; watch: string; recursive: boolean; entryId?: string }[] {
    return this.contextPart.watchRoots();
  }

  // ── persistence ────────────────────────────────────────────────────────

  // The core's public members, delegated (`session/state.ts`, `places.ts`, `writes.ts`).
  get id(): string {
    return this.core.id;
  }

  get docsDir(): string {
    return this.core.docsDir;
  }

  get hasHome(): boolean {
    return this.core.hasHome;
  }

  get workspace(): string {
    return this.core.workspace;
  }

  get own(): Disk {
    return this.core.own;
  }

  markEnded(by: ClosedBy): void {
    this.core.markEnded(by);
  }

  persist(): void {
    this.core.persist();
  }

  isWorkspace(abs: string): boolean {
    return this.places.isWorkspace(abs);
  }

  display(abs: string): string {
    return this.places.display(abs);
  }

  shownFolderOrDie(dir: string): string {
    return this.places.shownFolderOrDie(dir);
  }

  namedAsContext(path: string): string {
    return this.places.namedAsContext(path);
  }

  revealTarget(rawPath: string): string {
    return this.places.revealTarget(rawPath);
  }

  isOwnWrite(path: string, text: string): boolean {
    return this.writes.isOwnWrite(path, text);
  }

  static readonly OWN_BUNDLE_ECHO_MS = Writes.OWN_BUNDLE_ECHO_MS;

  /** Name the app's own folder (`appHome`) ({@link Workspace.setAppHome}). */
  setAppHome(appHome: string | undefined): void {
    this.workspacePart.setAppHome(appHome);
  }

  /**
   * An app verb's write of a file the context shows (an app's own edit of a
   * document, such as Scriptorium's frontmatter verbs): through the world's
   * writer, so never among the sessions or in the app home, whatever the sets
   * show. Not remembered as the session's own write: the watcher treats it as
   * any write to an opened original.
   */
  writeShown(rawPath: string, text: string): string {
    const { abs } = this.contextPart.shownAt(rawPath);
    this.places.world.writeFile(abs, text);
    return abs;
  }

  /**
   * At restore, before any scan: drop each entry that lies among the app's
   * own places (a set's root, or a listed file, as written or as the disk
   * resolves it), and note each set that holds them in plain sight, which the
   * scan's guard narrows. Older manifests could hold either; `add` refuses
   * both now (`notASet`).
   */
  private settleOwnPlaceSets(report: RestoreReport): void {
    const own = this.places.ownPlaces;
    const out: NonNullable<RestoreReport["ownPlaceSets"]> = [];
    this.core.m.context = this.core.m.context.filter((e) => {
      const paths =
        e.membership === "mirrored"
          ? [e.root]
          : [e.root, ...e.nodes.map((n) => join(e.root, n.rel))];
      const inside = paths.map((p) => inOwnPlaces(p, own)).find((w) => w !== null);
      if (inside) {
        out.push({ label: e.label, root: e.root, outcome: "dropped", why: inside });
        return false;
      }
      if (e.membership === "mirrored" && holdsOwnPlaces(e.root, own) !== null) {
        // Said only when the scan would have shown them (`notASet`'s rule);
        // the line names what is left out, the outermost own folder it holds.
        if (notASet(e.root, own) !== null) {
          const holds = (r: string) => holdsOwnPlaces(e.root, { sessionsRoot: r }) !== null;
          const left =
            own.appHome !== undefined && holds(own.appHome) ? own.appHome : own.sessionsRoot;
          out.push({ label: e.label, root: e.root, outcome: "narrowed", why: left });
        }
      }
      return true;
    });
    if (out.length > 0) {
      report.ownPlaceSets = out;
      this.viewer.closeOrphaned();
    }
  }

  // ── context ────────────────────────────────────────────────────────────

  addContext(rawPath: string): { entry: ContextEntry; added: boolean } {
    return this.contextPart.addContext(rawPath);
  }

  /** Take an entry out of the context (the files stay on disk) ({@link Context.removeContext}). */
  removeContext(id: string): { entry: ContextEntry; index: number } {
    return this.contextPart.removeContext(id);
  }

  /** Put back an entry `removeContext` took out, by the same id ({@link Context.restoreContext}). */
  restoreContext(entry: ContextEntry, index = this.core.m.context.length): ContextEntry {
    return this.contextPart.restoreContext(entry, index);
  }

  /** Re-mirror a folder entry; whether its nodes changed ({@link Context.rescan}). */
  rescan(entryId: string): boolean {
    return this.contextPart.rescan(entryId);
  }

  /** Scan sets again through the app's filter; whether any tree changed ({@link Context.refilter}). */
  refilter(entryId?: string): boolean {
    return this.contextPart.refilter(entryId);
  }

  /** Where the context shows a path, or a 404 ({@link Context.shownAt}). */
  shownAt(rawPath: string): { abs: string; entryId: string; rel: string; whole: boolean } {
    return this.contextPart.shownAt(rawPath);
  }

  // ── documents and versions ─────────────────────────────────────────────

  /** The documents the session holds, by their original's path ({@link Documents.heldPaths}). */
  heldPaths(): Map<string, string> {
    return this.documents.heldPaths();
  }

  /** A doc by slug, by original path, or by a unique original basename ({@link Documents.findDoc}). */
  findDoc(key: string): Doc | undefined {
    return this.documents.findDoc(key);
  }

  /** An item's name as a person reads it ({@link Documents.itemName}). */
  itemName(abs: string, title?: string): string {
    return this.documents.itemName(abs, title);
  }

  /** A bundle's title on disk ({@link Documents.bundleTitleAt}). */
  bundleTitleAt(abs: string): string | undefined {
    return this.documents.bundleTitleAt(abs);
  }

  /** Open a document by its original's path (only one the context shows) ({@link Documents.openPath}). */
  openPath(rawPath: string, opts: { focus?: boolean } = {}): { slug: string; created: boolean } {
    return this.documents.openPath(rawPath, opts);
  }

  openSlug(slug: string): void {
    this.documents.openSlug(slug);
  }

  readVersion(slug: string, n: number): { text: string; path: string } {
    return this.documents.readVersion(slug, n);
  }

  activePath(slug?: string): string | null {
    return this.documents.activePath(slug);
  }

  /** The human's buffer to the active version's file, checked before the write ({@link Documents.edit}). */
  edit(
    slug: string,
    n: number,
    text: string,
  ): { dirtyChanged: boolean; preserved: (Version & { path: string }) | null } {
    return this.documents.edit(slug, n, text);
  }

  /** The human's edit to a version that stopped being active while it waited ({@link Documents.editLeft}). */
  editLeft(
    slug: string,
    n: number,
    text: string,
  ): { saved: number; kept: null | "changed" | "deleted"; path: string } {
    return this.documents.editLeft(slug, n, text);
  }

  /** Copy a version to a new file, or write `body` there ({@link Documents.newVersion}). */
  newVersion(opts: { doc?: string; from?: number; label?: string; body?: string; by: Author }): {
    slug: string;
    version: Version & { path: string };
  } {
    return this.documents.newVersion(opts);
  }

  /** The refusals a version delete would meet, without deleting ({@link Documents.checkDeletable}). */
  checkDeletable(opts: { doc?: string; version: number }): string {
    return this.documents.checkDeletable(opts);
  }

  /** Remove a version and its file; never the active one ({@link Documents.deleteVersion}). */
  deleteVersion(opts: { doc?: string; version: number }): {
    slug: string;
    version: number;
    label?: string;
    remaining: number;
  } {
    return this.documents.deleteVersion(opts);
  }

  activate(opts: { doc?: string; version: number; json?: "refuse" }): {
    slug: string;
    previous: number;
  } {
    return this.documents.activate(opts);
  }

  // ── comparing and merging ──────────────────────────────────────────────

  /** Compare the active version (left) against another side (right) ({@link Compare.compare}). */
  compare(opts: { doc?: string; against: DiffSide; pick?: boolean }): DiffPayload {
    return this.comparePart.compare(opts);
  }

  /** Take named hunks from `against` into the active version, through `edit` ({@link Compare.merge}). */
  merge(opts: { doc?: string; against: DiffSide; hunks: number[]; json?: "refuse" }): {
    slug: string;
    version: number;
    text: string;
    applied: number;
    preserved: (Version & { path: string }) | null;
  } {
    return this.comparePart.merge(opts);
  }

  // ── notes ──────────────────────────────────────────────────────────────

  /** Note a range of the active version's text, or a quote found in it ({@link Notes.addNote}). */
  addNote(opts: {
    doc?: string;
    body: string;
    by: Author;
    range?: { from: number; to: number };
    /**
     * With `range`: the text the human selected, as their view showed it. When
     * given, a range that does not hold it is refused (`showsSelection`).
     */
    seen?: string;
    quote?: string;
  }): { slug: string; note: Note; how: "selection" | "quote" } {
    return this.notes.addNote(opts);
  }

  /** The lines a note covers in the active version now, or null ({@link Notes.noteLines}). */
  noteLines(doc: string, note: Note): { from: number; to: number } | null {
    return this.notes.noteLines(doc, note);
  }

  /** The slug of the document that holds note `id` ({@link Notes.noteDoc}). */
  noteDoc(id: string): string | undefined {
    return this.notes.noteDoc(id);
  }

  /** Notes on a document, placed ({@link Notes.notesOf}). */
  notesOf(opts: { doc?: string; all?: boolean }): { slug: string; notes: PlacedNote[] } {
    return this.notes.notesOf(opts);
  }

  /** Every document's notes as stored, with no file reads ({@link Notes.noteFacts}). */
  noteFacts(): { slug: string; notes: readonly Note[] }[] {
    return this.notes.noteFacts();
  }

  /** Change what a note says; the agent never rewrites the human's words ({@link Notes.editNote}). */
  editNote(opts: { doc?: string; id: string; body: string; by: Author }): {
    slug: string;
    note: Note;
    changed: boolean;
  } {
    return this.notes.editNote(opts);
  }

  /** The agent's answer to a note, as a message about it ({@link Notes.replyToNote}). */
  replyToNote(opts: { doc?: string; id: string; text: string }): {
    slug: string;
    note: Note;
    message: Message;
  } {
    return this.notes.replyToNote(opts);
  }

  resolveNote(opts: { doc?: string; id: string; resolved: boolean; by: Author }): {
    slug: string;
    note: Note;
  } {
    return this.notes.resolveNote(opts);
  }

  removeNote(opts: { doc?: string; id: string }): { slug: string; note: Note } {
    return this.notes.removeNote(opts);
  }

  // ── save and revert ────────────────────────────────────────────────────

  /** Where a version of a JSON document stops parsing, or null ({@link Documents.jsonProblemOf}). */
  jsonProblemOf(slug: string, version: number): JsonProblem | null {
    return this.documents.jsonProblemOf(slug, version);
  }

  /** Save: the active version's text over the original, the only write to it ({@link Saving.save}). */
  save(
    slug: string,
    opts: { recreate?: "file" | "folder" } = {},
  ): { original: string; version: number; recreated?: "file" | "folder"; unchanged?: true } {
    return this.saving.save(slug, opts);
  }

  /** Put a document away; its record and versions stay ({@link Saving.closeDoc}). */
  closeDoc(slug: string): { slug: string } {
    return this.saving.closeDoc(slug);
  }

  /** Forget a document whose file is gone ({@link Reconcile.forgetDoc}). */
  forgetDoc(ref?: string): { slug: string; name: string; original: string; versions: number } {
    return this.reconcile.forgetDoc(ref);
  }

  // ── images: shown in the tree, opened in the viewer, served, brought in ─
  //
  // An image is a node of its own kind (`image`), shown inside a mirrored set
  // or as a listed entry of its own (a loose image: dropped on the context list,
  // or added by path). It is never a `Doc`: no versions, no text, no Compare.
  // Opening one sets `openImage` and puts the open document aside; its bytes
  // leave the daemon only through the file route, after `imageFile` has passed
  // them.

  /** ⛔ The file route's guard: an image this session shows, or a refusal ({@link Media.imageFile}). */
  imageFile(rawPath: string): ReturnType<Media["imageFile"]> {
    return this.media.imageFile(rawPath);
  }

  /**
   * Open an image in the centre's viewer for the human. Only an image the tree
   * shows; the open document is put aside (its record and versions stay, and
   * clicking it brings it back).
   */
  openImage(rawPath: string): { path: string } {
    if (!isAbsolute(rawPath))
      throw new SessionError(`"${rawPath}" is not a full path: start it with /`, 400);
    const abs = this.places.contextForm(resolve(rawPath));
    const at = isImageName(abs) ? this.media.imageNodeAt(abs) : null;
    if (!at)
      throw new SessionError(
        `${abs} is not an image shown in this session: add its folder to the context first`,
        400,
      );
    this.places.realInsideOrDie(abs, at.entry, "not opened");
    // The document on screen is put aside, not forgotten: closing the image
    // brings it back. A second image opened over the first keeps the same one.
    this.viewer.showImage(abs);
    this.persist();
    return { path: abs };
  }

  /** Put the open image away, and bring back the document it was opened over ({@link Viewer.closeImage}). */
  closeImage(): void {
    this.viewer.closeImage();
    this.persist();
  }

  /** The stamp of every image the context shows now ({@link Media.imageStamps}). */
  imageStamps(): Set<string> {
    return this.media.imageStamps();
  }

  /** The open image's path, or null. */
  get openImagePath(): string | null {
    return this.core.m.openImage ?? null;
  }

  /**
   * The open image as the snapshot carries it, or null when none is open or it
   * has left the tree. Reads its size and first bytes, never more.
   */
  imageView(): ImageView | null {
    const abs = this.core.m.openImage;
    if (!abs) return null;
    const at = this.media.imageNodeAt(abs);
    if (!at) return null;
    // Nothing is read through a link that leads out of the set, not even its size.
    let real: string;
    try {
      real = this.places.realInsideOrDie(abs, at.entry, "not shown");
    } catch {
      return null;
    }
    const fd = openNoFollow(real);
    if (fd === null) return null;
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) return null;
      return {
        path: abs,
        name: basename(abs),
        entryId: at.entry.id,
        rel: at.rel,
        size: st.size,
        type: sniffImage(readHeadFd(fd)),
        stamp: stampOf(st),
        ...this.sidecars.withDescription(abs),
      };
    } finally {
      closeSync(fd);
    }
  }

  // ── an image's description: its sidecar ─────────────────────────────────
  //
  // `fox.png.md` beside `fox.png`, an ordinary document of `type: image`
  // (`lib/sidecar.ts`). Search, links, versions and profiles meet it as the
  // document it is; what follows is only how it is tied to its image.

  /** The sidecar of the image at `abs`, when the session shows it, else null ({@link Sidecars.sidecarDocOf}). */
  sidecarDocOf(abs: string, index?: ContextIndex): string | null {
    return this.sidecars.sidecarDocOf(abs, index);
  }

  /** The image a sidecar document describes, when the session shows it, else null ({@link Sidecars.imageOfDoc}). */
  imageOfDoc(path: string, index?: ContextIndex): string | null {
    return this.sidecars.imageOfDoc(path, index);
  }

  /** What the viewer shows of an image's sidecar ({@link Sidecars.imageDescription}). */
  imageDescription(abs: string, index?: ContextIndex): ImageDescription | undefined {
    return this.sidecars.imageDescription(abs, index);
  }

  /** An image's sidecar on disk beside it, when it is a plain file ({@link Sidecars.sidecarFileOf}). */
  sidecarFileOf(imageAbs: string): string | null {
    return this.sidecars.sidecarFileOf(imageAbs);
  }

  /** Undo's check that a made thing is still as it was written (by hash) ({@link ImageImport.unchangedOrDie}). */
  unchangedOrDie(path: string, hash: string): void {
    this.imageImport.unchangedOrDie(path, hash);
  }

  /** Start a description for an image: write its sidecar, and show it ({@link ImageImport.describeImage}). */
  describeImage(
    rawImage: string,
    source: ImageSource = "user",
  ): { path: string; image: string; hash: string } {
    return this.imageImport.describeImage(rawImage, source);
  }

  /** The name a dropped image is written under, or a refusal ({@link ImageImport.imageNameIn}). */
  imageNameIn(name: string): { name: string; heic: boolean; given: string } {
    return this.imageImport.imageNameIn(name);
  }

  /** Remember (or forget) the name an image brought in at `abs` came in with ({@link ImageImport.rememberImportName}). */
  rememberImportName(abs: string, given: string): void {
    this.imageImport.rememberImportName(abs, given);
  }

  /** A dropped image, written into `dir` (or the workspace), never over a file ({@link ImageImport.importImage}). */
  importImage(
    name: string,
    bytes: Uint8Array,
    opts: { dir?: string; onTaken: "ask" | "keep-both" },
  ): { path: string } {
    return this.imageImport.importImage(name, bytes, opts);
  }

  /** An image dropped on a bundle's view, written into its `assets/` ({@link ImageImport.importImageIntoBundle}). */
  importImageIntoBundle(
    rawBundle: string,
    name: string,
    bytes: Uint8Array,
    how: "paste" | "drop" = "drop",
  ): { path: string; card: string } {
    return this.imageImport.importImageIntoBundle(rawBundle, name, bytes, how);
  }

  /** An image the tree shows, copied into a bundle's `assets/` with its description ({@link ImageImport.copyImageIntoBundle}). */
  copyImageIntoBundle(
    rawImage: string,
    rawBundle: string,
  ): { path: string; card: string; sidecar?: string } {
    return this.imageImport.copyImageIntoBundle(rawImage, rawBundle);
  }

  /** An image pasted or dropped into a markdown document, into `images/` beside it ({@link ImageImport.importImageBeside}). */
  importImageBeside(
    rawDoc: string,
    name: string,
    bytes: Uint8Array,
    how: "paste" | "drop",
  ): { path: string; doc: string; href: string } {
    return this.imageImport.importImageBeside(rawDoc, name, bytes, how);
  }

  /** The image a replacing drop would send to the Trash, or a refusal ({@link ImageImport.replaceTargetOrDie}). */
  replaceTargetOrDie(name: string, rawDir?: string): string {
    return this.imageImport.replaceTargetOrDie(name, rawDir);
  }

  /** A replacement's new bytes, staged beside `target` ({@link ImageImport.stageImage}). */
  stageImage(target: string, name: string, bytes: Uint8Array): string {
    return this.imageImport.stageImage(target, name, bytes);
  }

  /** Put a staged replacement in place of `target` ({@link ImageImport.placeStaged}). */
  placeStaged(staged: string, target: string): { path: string } {
    return this.imageImport.placeStaged(staged, target);
  }

  /** Drop a staged replacement that will not be used ({@link ImageImport.unstage}). */
  unstage(staged: string): void {
    this.imageImport.unstage(staged);
  }

  // ── the Trash: the human's delete ──────────────────────────────────────
  //
  // Not a structure op: the agent has no way to it, and it has no undo here
  // (the Trash is the way back). The daemon asks `trashPreview` (which is also
  // the check), moves the path to the Trash, then tells the session with
  // `trashed`.

  /** The most entries a preview counts before it says "at least". */
  static readonly TRASH_COUNT_CAP = Trash.TRASH_COUNT_CAP;

  /** What moving `rawPath` to the Trash would take, or the refusal ({@link Trash.trashPreview}). */
  trashPreview(rawPath: string): TrashPreview {
    return this.trash.trashPreview(rawPath);
  }

  /** After `path` went to the Trash: the session brought in line ({@link Trash.trashed}). */
  trashed(path: string): { docs: string[]; closed: string | null } {
    return this.trash.trashed(path);
  }

  /** Read a bundle's row again, after an app wrote into it directly ({@link Reconcile.refreshBundle}). */
  refreshBundle(abs: string): void {
    this.reconcile.refreshBundle(abs);
  }

  /** The documents at or under `abs`, checked against the disk ({@link Reconcile.originalsUnder}). */
  originalsUnder(abs: string): FileEvent[] {
    return this.reconcile.originalsUnder(abs);
  }

  /** Revert: the original's text back over the active version ({@link Reconcile.revert}). */
  revert(slug: string): { version: number; text: string } {
    return this.reconcile.revert(slug);
  }

  // ── the watcher's question: whose write was that? ──────────────────────

  /** Classify one filesystem event, with what follows from it ({@link Reconcile.onFileEvents}). */
  onFileEvents(abs: string): FileEvent[] {
    return this.reconcile.onFileEvents(abs);
  }

  /** Classify one filesystem event, or null ({@link Reconcile.onFileEvent}). */
  onFileEvent(abs: string): FileEvent | null {
    return this.reconcile.onFileEvent(abs);
  }

  // ── structure: real changes on disk, one path for both parties ─────────
  //
  // Every method below does the change on disk and then brings the context
  // model back in line with it. The surface reaches them through menus and drag
  // and drop, the agent through CLI verbs; the daemon announces each one under
  // the name of whoever did it. Two rules hold throughout:
  //
  // - Nothing is deleted by a structure change. (Undoing a creation removes
  //   what the session itself made, behind a confirmation: see `history.ts`.
  //   The human's Delete moves a path to the Trash, and is not a structure
  //   change: see `trashPreview`.)
  // - Nothing is overwritten. A destination that exists is refused (an explicit
  //   name) or given a free name (a default one, a drop); files are created with
  //   the exclusive flag, so a race cannot clobber either.

  /** A new document in `rawDir` ({@link Structure.createDoc}). */
  createDoc(
    rawDir: string,
    name?: string,
    opts: { text?: string; free?: boolean } = {},
  ): { path: string } {
    return this.structure.createDoc(rawDir, name, opts);
  }

  createFolder(rawDir: string, name?: string): { path: string } {
    return this.structure.createFolder(rawDir, name);
  }

  /** A new, empty bundle in `rawDir` ({@link Structure.createBundle}). */
  createBundle(rawDir: string, extension?: string, name?: string): { path: string; hash: string } {
    return this.structure.createBundle(rawDir, extension, name);
  }

  /** A copy of a document or a bundle, beside it ({@link Structure.duplicate}). */
  duplicate(rawPath: string): { path: string; from: string; hash: string; dir: boolean } {
    return this.structure.duplicate(rawPath);
  }

  move(
    rawPath: string,
    rawInto: string,
    opts: {
      /**
       * Undo or redo of a recorded move: `rawInto` is the folder the item was
       * in, which may be no set or workspace now (a set's whole folder moved
       * into the workspace came from elsewhere on disk). Any existing folder is
       * taken, so a move is always reversible. Never from a party's request.
       */
      back?: boolean;
      /** Find the links the move breaks (`links` in the result); nothing is rewritten. */
      links?: boolean;
    } = {},
  ): {
    path: string;
    from: string;
    /** An image's description moved with it: where it is now. */
    sidecar?: string;
    /** With `opts.links`: the links the move broke, by document, each with its new target. */
    links?: DocLinkFixes[];
    /** With `opts.links`: the wiki links it broke, which are never rewritten. */
    wiki?: WikiBreak[];
    /** With `opts.links`, for an app with edges: the app edges it broke, which are never rewritten. */
    edges?: EdgeBreak[];
  } {
    return this.structure.move(rawPath, rawInto, opts);
  }

  /** What `move` would do, without doing it ({@link MovePlanner.movePlan}). */
  movePlan(rawPath: string, rawInto: string): MovePlan {
    return this.movePlanPart.movePlan(rawPath, rawInto);
  }

  rename(
    rawPath: string,
    name: string,
    opts: {
      /** Find the links the rename breaks (`links` in the result); nothing is rewritten. */
      links?: boolean;
      /**
       * A bundle's title to write in place of the name given (an undo putting
       * the old one back); null removes it, so the row shows the folder's name.
       */
      title?: string | null;
    } = {},
  ): {
    path: string;
    from: string;
    /** A bundle's title, before and after (absent: it had none, or has none now). */
    title?: { from?: string; to?: string };
    /** An empty document renamed to JSON was given `{}`: the held version's new text. */
    seeded?: { doc: string; version: number; text: string };
    /** An image's description was renamed with it: its new path. */
    sidecar?: string;
    /** With `opts.links`: the links the rename broke, by document, each with its new target. */
    links?: DocLinkFixes[];
    /** With `opts.links`: the wiki links it broke, which are never rewritten. */
    wiki?: WikiBreak[];
  } {
    return this.structure.rename(rawPath, name, opts);
  }

  // ── links that follow a rename or move (kit-rename-updates-references) ──
  //
  // How links are pinned before a move and offered rewritten after it lives
  // in session/relinkOnMove.ts.

  /** A document's text as a copy of it elsewhere must read, its links kept ({@link RelinkOnMove.rebaseCopy}). */
  rebaseCopy(
    text: string,
    src: string,
    dest: string,
    copies?: ReadonlyMap<string, string>,
  ): { text: string; count: number } {
    return this.relinkOnMove.rebaseCopy(text, src, dest, copies);
  }

  /** ⛔ Rewrite link targets in documents, keeping the save rule ({@link RelinkOnMove.rewriteLinks}). */
  rewriteLinks(
    edits: readonly { path: string; swaps: readonly (readonly [string, string])[] }[],
    opts: {
      held?: (doc: string, swaps: readonly (readonly [string, string])[]) => number | undefined;
    } = {},
  ): {
    docs: { path: string; count: number; noun?: string }[];
    count: number;
    /** Active versions rewritten, for an open editor to follow. */
    texts: { doc: string; version: number; text: string; was: string }[];
    skipped: { path: string; reason: string }[];
    /** Outside changes found on the way, as the watcher would have reported them. */
    events: FileEvent[];
  } {
    return this.relinkOnMove.rewriteLinks(edits, opts);
  }

  /** Remove something this session created (undo of a creation) ({@link RelinkOnMove.removeCreated}). */
  removeCreated(rawPath: string, dir: boolean): { path: string; removed: boolean } {
    return this.relinkOnMove.removeCreated(rawPath, dir);
  }

  // ── set promotion, and a folder where the caller names ───────────────────

  /** A document listed on its own becomes a set, the same entry by id ({@link Sets.makeSet}). */
  makeSet(
    rawPath: string,
    opts: { links?: boolean } = {},
  ): {
    path: string;
    from: string;
    folder: string;
    entry: string;
    links?: DocLinkFixes[];
    wiki?: WikiBreak[];
  } {
    return this.sets.makeSet(rawPath, opts);
  }

  /** The way back from `makeSet` ({@link Sets.unmakeSet}). */
  unmakeSet(rawPath: string): { path: string; from: string; folder: string; entry: string } {
    return this.sets.unmakeSet(rawPath);
  }

  /** A new, empty folder at a full path the caller names ({@link Sets.addFolder}). */
  addFolder(rawPath: string): { path: string; entry: string; set: boolean } {
    return this.sets.addFolder(rawPath);
  }

  /** The most text one import carries: a document, not a data dump. */
  static readonly IMPORT_MAX_BYTES = Structure.IMPORT_MAX_BYTES;

  /** A dropped file's text, written under a free name ({@link Structure.importText}). */
  importText(name: string, text: string, into?: string): { path: string } {
    return this.structure.importText(name, text, into);
  }

  // ── chat ───────────────────────────────────────────────────────────────

  addMessage(input: Parameters<Chats["addMessage"]>[0]): Message {
    return this.chats.addMessage(input);
  }

  /** The conversation, without building a snapshot around it ({@link Chats.messages}). */
  messages(): readonly Message[] {
    return this.chats.messages();
  }

  // ── tasks ──────────────────────────────────────────────────────────────

  /** A new task: one list, three creators ({@link Tasks.createTask}). */
  createTask(input: NewTask): Task {
    return this.taskList.createTask(input);
  }

  task(id: string): Task {
    return this.taskList.task(id);
  }

  /** Move a task along its transitions (idempotent) ({@link Tasks.transitionTask}). */
  transitionTask(
    id: string,
    to: TaskStatus,
    patch: { detail?: string; outcome?: string } = {},
  ): { task: Task; from: TaskStatus; changed: boolean } {
    return this.taskList.transitionTask(id, to, patch);
  }

  /** Set a task's detail without persisting ({@link Tasks.setTaskDetail}). */
  setTaskDetail(id: string, detail: string): Task {
    return this.taskList.setTaskDetail(id, detail);
  }

  /** Forget a finished task ({@link Tasks.removeTask}). */
  removeTask(id: string): Task {
    return this.taskList.removeTask(id);
  }

  /** Forget every finished task ({@link Tasks.clearFinishedTasks}). */
  clearFinishedTasks(): number {
    return this.taskList.clearFinishedTasks();
  }

  /** The tasks, newest first ({@link Tasks.tasks}). */
  tasks(): Task[] {
    return this.taskList.tasks();
  }

  // ── views ──────────────────────────────────────────────────────────────

  docView(d: Doc): DocView {
    return this.views.docView(d);
  }

  /** One document's view, by slug (or, with `takesPath`, by absolute path) ({@link Views.doc}). */
  doc(slug: string, opts: { takesPath?: boolean } = {}): DocView {
    return this.views.doc(slug, opts);
  }

  /** Search the context: fuzzy on names, exact in text ({@link Search.search}). */
  search(opts: { query: string; limit?: number }): SearchReport {
    return this.searchPart.search(opts);
  }

  /** `search` for several queries in one pass ({@link Search.searchEach}). */
  searchEach(opts: { queries: readonly string[]; limit?: number }): SearchReport[] {
    return this.searchPart.searchEach(opts);
  }

  /** The headings of the document at `path`, each with its anchor ({@link LinkResolve.linkHeadings}). */
  linkHeadings(slug: string, path: string): LinkHeadings {
    return this.linkResolve.linkHeadings(slug, path);
  }

  /** What a link written in document `slug` can point at ({@link LinkResolve.linkTargets}). */
  linkTargets(slug: string): LinkTargets {
    return this.linkResolve.linkTargets(slug);
  }

  /** The relations in force at `path` ({@link Relations.relationsAt}). */
  relationsAt(path: string): RelationsAt {
    return this.relationsPart.relationsAt(path);
  }

  /** The world's relation vocabulary and how its links use it ({@link Relations.relations}). */
  relations(): RelationsReport {
    return this.relationsPart.relations();
  }

  /** Where a link written in document `from` goes ({@link LinkResolve.resolveLink}). */
  resolveLink(target: string, from: string | null, origin: LinkOrigin = "document"): Resolution {
    return this.linkResolve.resolveLink(target, from, origin);
  }

  /** What sidebar rows dropped onto document `slug` write there ({@link LinkResolve.droppedLinks}). */
  droppedLinks(slug: string, paths: readonly string[]): DroppedLink[] {
    return this.linkResolve.droppedLinks(slug, paths);
  }

  /** What each embed written in document `slug` shows ({@link LinkResolve.embeds}). */
  embeds(slug: string, targets: readonly string[]): EmbedView[] {
    return this.linkResolve.embeds(slug, targets);
  }

  /** The world's profiles ({@link Profiles.profiles}). */
  profiles(): ProfilesReport {
    return this.profilesPart.profiles();
  }

  /** How one document matched a profile ({@link Profiles.documentProfile}). */
  documentProfile(key?: string): DocumentProfile {
    return this.profilesPart.documentProfile(key);
  }

  /** Every profile warning in the session, and every broken profile file ({@link Profiles.profileCheck}). */
  profileCheck(): ProfileCheck {
    return this.profilesPart.profileCheck();
  }

  /** The link check: every link nothing answers, and colliding names ({@link LinkChecker.linkCheck}). */
  linkCheck(opts: { edge?: readonly string[] } = {}): LinkCheck {
    return this.linkCheckPart.linkCheck(opts);
  }

  /** Of `paths`, the ones that are documents in the context ({@link LinkResolve.contextDocs}). */
  contextDocs(paths: readonly unknown[]): string[] {
    return this.linkResolve.contextDocs(paths);
  }

  /** Each path as `contextDocs` keeps it, in place ({@link LinkResolve.contextDocEach}). */
  contextDocEach(paths: readonly unknown[]): (string | undefined)[] {
    return this.linkResolve.contextDocEach(paths);
  }

  /** The link graph, filtered and cut by degree ({@link LinkReports.linkGraph}). */
  linkGraph(opts: GraphOptions = {}): LinkGraph {
    return this.linkReports.linkGraph(opts);
  }

  /** What links to a document ({@link LinkReports.backlinks}). */
  backlinks(key?: string, opts: { edge?: readonly string[] } = {}): Backlinks {
    return this.linkReports.backlinks(key, opts);
  }

  /** Each of `paths` that is a markdown document, as a report names it ({@link LinkReports.summaries}). */
  summaries(paths: readonly string[]): DocSummary[] {
    return this.linkReports.summaries(paths);
  }

  /** `summaries`, with what a card on a board shows besides ({@link LinkReports.cardSummaries}). */
  cardSummaries(paths: readonly string[]): DocCardSummary[] {
    return this.linkReports.cardSummaries(paths);
  }

  /** The links among `paths` ({@link LinkReports.linksAmong}). */
  linksAmong(paths: readonly string[]): { from: string; to: string; anchor?: string }[] {
    return this.linkReports.linksAmong(paths);
  }

  /** One document's text as the session holds it ({@link LinkReports.documentText}). */
  documentText(key?: string, version?: number): DocText {
    return this.linkReports.documentText(key, version);
  }

  /** The links a document writes, each with where it landed ({@link LinkReports.outlinks}). */
  outlinks(key?: string, version?: number): Outlinks {
    return this.linkReports.outlinks(key, version);
  }

  /** The findings a save can change and the agent reports on ({@link Views.reportedFindings}). */
  reportedFindings(): Finding[] {
    return this.views.reportedFindings();
  }

  /** Everything worth looking at in this session; it only looks ({@link Views.checkup}). */
  checkup(): Finding[] {
    return this.views.checkup();
  }

  /** The session's half of the snapshot ({@link Views.view}). */
  view(): {
    sessionId: string;
    dir: string;
    workspace: string;
    context: ContextEntry[];
    docs: DocView[];
    openDoc: string | null;
    openImage: ImageView | null;
    chat: Message[];
    tasks: Task[];
  } {
    return this.views.view();
  }
}
