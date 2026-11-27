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
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { isImageName, sniffImage } from "../lib/docFormat.ts";
import type { JsonProblem } from "../lib/json.ts";
import type { ImageDescription, ImageSource } from "../lib/sidecar.ts";
import type { Disk } from "./disk";
import { type Finding, findings, type Overlap } from "./doctor";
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
import { overlapOf, realOr, shownOverlap } from "./session/paths.ts";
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
import { Workspace } from "./session/workspace.ts";
import { Writes } from "./session/writes.ts";
import { docPaths, entryForPath } from "./tree";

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
  /** Tier 1 (docs/architecture/workspace-session.md): the core every part takes, built first. */
  private readonly core: State;
  private readonly places: Places;
  private readonly writes: Writes;
  /** Tier 2: the chat. */
  private readonly chats: Chats;
  /** Tier 2: the context and its scan filter (`contextPart`, since `context` is a public getter). */
  private readonly contextPart: Context;
  /** Tier 2: our own workspace and no home (`workspacePart`, since `workspace` is a public getter). */
  private readonly workspacePart: Workspace;
  /** Tier 2: what is on screen, the only writer of `openDoc`, `openImage` and `docAside`. */
  private readonly viewer: Viewer;
  /** Tier 2: the images the session shows, as files. */
  private readonly media: Media;
  /** Tier 2: an image's description, its sidecar. */
  private readonly sidecars: Sidecars;
  /** Tier 2: placing a new thing on disk (free names, adopting what landed). */
  private readonly placing: Placing;
  /** Tier 3: the documents the session holds, and their versions. */
  private readonly documents: Documents;
  /** Tier 3: following a move, and the moves this daemon made. */
  private readonly follow: Follow;
  /** Tier 3: the task list (`taskList`, since `tasks()` is a public verb). */
  private readonly taskList: Tasks;
  /** Tier 4: comparing and merging (`comparePart`, since `compare()` is a public verb). */
  private readonly comparePart: Compare;
  /** Tier 4: the watcher's question, whose write was that (reconcile). */
  private readonly reconcile: Reconcile;
  /** Tier 4: saving, the one write to an original. */
  private readonly saving: Saving;
  /** Tier 4: the notes on a document. */
  private readonly notes: Notes;
  /** Tier 4: the read side (S5): the read index, resolving, profiles, relations, search. */
  private readonly readIndex: ReadIndex;
  private readonly linkResolve: LinkResolve;
  /** `profilesPart`, `relationsPart`, `searchPart`: `profiles()`, `relations()` and `search()` are public verbs. */
  private readonly profilesPart: Profiles;
  private readonly relationsPart: Relations;
  private readonly searchPart: Search;
  /** Tier 5: the link check (`linkCheckPart`, since `linkCheck()` is a public verb) and the link reports. */
  private readonly linkCheckPart: LinkChecker;
  private readonly linkReports: LinkReports;
  /** Tier 4: the Trash, the human's delete. */
  private readonly trash: Trash;
  /** Tier 5: links that follow a rename or move, and undoing a creation. */
  private readonly relinkOnMove: RelinkOnMove;
  /** Tier 5: images coming in, and a description kept with its image. */
  private readonly imageImport: ImageImport;
  /** Tier 5: the move preview (`movePlanPart`, since `movePlan()` is a public verb). */
  private readonly movePlanPart: MovePlanner;
  /** Tier 5: structure, real changes on disk. */
  private readonly structure: Structure;
  /** Tier 5: set promotion, and a folder where the caller names. */
  private readonly sets: Sets;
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
  }

  /**
   * The app's part of the link layer (kit-link-edges-slot): edges it adds
   * beside the body links, and a resolver for its own forms. Set once, as the
   * daemon boots (`WorkspaceDaemonOptions.links`); what was read before is
   * read again.
   */
  setLinkSlot(slot: LinkSlot | undefined): void {
    this.readIndex.setLinkSlot(slot);
  }

  /**
   * What the app asks of the link check (`WorkspaceDaemonOptions.linkCheck`):
   * the links leaving their set, and its word for a set. Set once, as the
   * daemon boots; without it the check is the kit's own.
   */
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

  /** Point the workspace at an existing folder (relative paths resolve against the daemon's cwd: callers send absolute ones). */
  setWorkspace(rawPath: string): { path: string; from: string } {
    return this.workspacePart.setWorkspace(rawPath);
  }

  /**
   * The set the workspace folder is, or is inside, or null. A session from
   * before the block (`kit-workspace-set-overlap`) can still hold one: it opens,
   * and the daemon says what to change.
   */
  workspaceOverlap(): Overlap | null {
    return this.workspacePart.workspaceOverlap();
  }

  /**
   * The overlap to say at startup, with its paths as the app shows them, or
   * null: said once per session, and again only when it changed (another
   * workspace or another set). A session that no longer overlaps forgets it.
   */
  overlapToSay(): (Overlap & { workspace: string }) | null {
    return this.workspacePart.overlapToSay();
  }

  get openDocSlug(): string | null {
    return this.core.m.openDoc;
  }

  get context(): readonly ContextEntry[] {
    return this.core.m.context;
  }

  /** The app's slot data, without its `version` (a copy: change it through `updateApp`). */
  get appSlot(): Record<string, unknown> {
    return this.workspacePart.appSlot;
  }

  /** Change the app's slot and persist. The slot is the app's; the `version` key is not. */
  updateApp(change: (slot: Record<string, unknown>) => void): void {
    this.workspacePart.updateApp(change);
  }

  /**
   * Every directory the watcher must see: the session's docs, each entry root,
   * and the real directory of every opened original.
   *
   * Each root is watched at its realpath, and an event is reported under the
   * path form the session stores. A watch on a symlinked directory saw nothing
   * when the target changed (FSEvents reports real paths); a symlinked original
   * is matched back to its doc by realpath in `onFileEvent`.
   */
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

  /** Name the app's own folder (`appHome`): guarded as the sessions root is. */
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

  /**
   * Take an entry out of the context (the files stay on disk). Returns the
   * entry and where it stood, which `restoreContext` takes to put it back.
   */
  removeContext(id: string): { entry: ContextEntry; index: number } {
    return this.contextPart.removeContext(id);
  }

  /**
   * Put back an entry `removeContext` took out: the SAME id, root and
   * membership, at `index` (clamped to the list), so whatever names it by id
   * (an app's slot, an act on the history) finds it again. What it shows is
   * read again from disk, a set's through the app's filter. A `GoneError` when
   * it can never come back this way: its id or its folder (or item) is in the
   * context already, or what it showed is gone from disk or is no longer the
   * same kind of entry. A 409 when a set would hold the workspace, as
   * `addContext` refuses it. Persists. For an app's undo of a removal
   * (Scriptorium's `hide` of a whole entry).
   */
  restoreContext(entry: ContextEntry, index = this.core.m.context.length): ContextEntry {
    return this.contextPart.restoreContext(entry, index);
  }

  /** Re-mirror a folder entry. Returns whether its nodes changed. */
  rescan(entryId: string): boolean {
    return this.contextPart.rescan(entryId);
  }

  /**
   * Scan sets again through the app's filter (`AppDeclaration.scan`), after
   * the app changed what it reads: one entry, or every set. The tree, search
   * and links follow; an open document or image the context no longer shows
   * is closed in the view (its versions stay). Persists. Returns whether any
   * tree changed.
   */
  refilter(entryId?: string): boolean {
    return this.contextPart.refilter(entryId);
  }

  /**
   * Where the context shows a path: its entry, its `rel` from the entry's
   * root, and whether it is the whole entry (a set's own folder, a listed
   * item). A 404 when nothing shows it. For an app act on what the tree shows
   * (Scriptorium's `hide`).
   */
  shownAt(rawPath: string): { abs: string; entryId: string; rel: string; whole: boolean } {
    return this.contextPart.shownAt(rawPath);
  }

  // ── documents and versions ─────────────────────────────────────────────

  /**
   * A doc by slug, by original path, or by a unique original basename. A
   * bundle's folder (with or without a trailing `/`) names its main file, and
   * a bundle's main file also answers to its alias (`docAlias`): the slug of
   * the name its bundle has now, when it was renamed since it was opened.
   */
  /**
   * The documents the session holds, by their original's path (as opened):
   * one pass, no file-system calls. For an app that asks of many paths
   * whether the session holds each, where `findDoc` on a miss would try every
   * way of naming a document for every one.
   */
  heldPaths(): Map<string, string> {
    return this.documents.heldPaths();
  }

  findDoc(key: string): Doc | undefined {
    return this.documents.findDoc(key);
  }

  /**
   * An item's name as a person reads it: a bundle by its title (else its
   * folder's name without the extension), anything else by its file or folder
   * name. `title` stands in for the one on disk (what it was before an act).
   */
  itemName(abs: string, title?: string): string {
    return this.documents.itemName(abs, title);
  }

  /** A bundle's title on disk, when its `info.json` has one. */
  bundleTitleAt(abs: string): string | undefined {
    return this.documents.bundleTitleAt(abs);
  }

  /**
   * Open a document by its original's path: v1 is written from the original
   * the first time. `focus: false` (the agent's implicit open through
   * `version-new --doc <path>`) does not move the human's open document.
   *
   * Admission: only a document-type file inside a context entry is opened;
   * `context.add` stays the one way in. Without it any path of any type could
   * be opened, and Save would then write it: a foreign web page could write
   * into a file outside the context.
   */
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

  /**
   * The human's buffer reaches the active version's file (debounced by the
   * surface).
   *
   * Check before write. Before the human's edit is written, the file on disk is
   * hashed: if it is not the daemon's own last write, someone else wrote the
   * active version. That text is kept as a new agent version, and only then is
   * the edit written. Detection used to depend on the watcher's settle timer
   * firing before the next keystroke; a burst of edits clobbered an outside
   * write unannounced. Now nothing is lost whatever the timing: the one window
   * left is the microseconds between this read and this write.
   */
  edit(
    slug: string,
    n: number,
    text: string,
  ): { dirtyChanged: boolean; preserved: (Version & { path: string }) | null } {
    return this.documents.edit(slug, n, text);
  }

  /**
   * The human's edit to a version that stopped being active while the edit
   * waited out its pause: the agent (or another viewer) activated another
   * version, and the human's client could not send the edit first as it does
   * before its own switch (`kit-agent-activate-pending-edit`).
   *
   * The text was typed in version `n`, so it is written there when that file is
   * still what the daemon last wrote to it. When it is not (the agent rewrote
   * `n` with its own tools once it was no longer active) or `n` is gone, the
   * text is kept as a new version by the human instead, made from `n` (or from
   * the active version when `n` is gone) and not activated. Never refused: it
   * is the last of what the human typed in that version.
   */
  editLeft(
    slug: string,
    n: number,
    text: string,
  ): { saved: number; kept: null | "changed" | "deleted"; path: string } {
    return this.documents.editLeft(slug, n, text);
  }

  /**
   * Copy a version to a new file; the agent then edits that file with its own
   * tools. With `body`, the new file holds that text instead of the copy, in the
   * same act; `fromVersion` still names the version it was made from.
   */
  newVersion(opts: { doc?: string; from?: number; label?: string; body?: string; by: Author }): {
    slug: string;
    version: Version & { path: string };
  } {
    return this.documents.newVersion(opts);
  }

  /**
   * Remove a version and its file.
   *
   * The active version cannot be deleted, and refusing is better than picking a
   * replacement: choosing one for the human would silently move where their
   * edits and Save are pointed, which is the one thing the write rules exist to
   * keep explicit. Because exactly one version is always active, this also means
   * the last version can never be deleted.
   *
   * `fromVersion` pointers on other versions are left as they are: "made from
   * v2" stays true after v2 is gone.
   */
  /** The refusals a version delete would meet, without deleting: returns the slug. */
  checkDeletable(opts: { doc?: string; version: number }): string {
    return this.documents.checkDeletable(opts);
  }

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

  /**
   * Compare the active version (left) against another side (right).
   *
   * With `pick`, the side is the first whose text differs from the active
   * version's: the file on disk, then the other versions, newest first. A
   * comparison opened on a side that matches could only say "identical" (the
   * agent's `version-new` without a body is an untouched copy). When none
   * differs it is `against`, and the payload says `everyMatches`.
   */
  compare(opts: { doc?: string; against: DiffSide; pick?: boolean }): DiffPayload {
    return this.comparePart.compare(opts);
  }

  /**
   * Take named hunks from `against` into the active version.
   *
   * The write goes through `edit`, which is what makes a merge obey every rule
   * an ordinary keystroke obeys: it lands on the active version and never the
   * original, and check-before-write preserves an outside write as a new
   * version first. A merge writing the file directly would be the one path into
   * the document that could silently clobber the agent.
   */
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

  /**
   * Note a range of the active version's text (the human selects) or a quote
   * found in it (the agent quotes: it has no offsets).
   */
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

  /**
   * The lines a note covers in the active version now, or null when its text is
   * gone. Placed, not remembered, for the reason notes are.
   */
  noteLines(doc: string, note: Note): { from: number; to: number } | null {
    return this.notes.noteLines(doc, note);
  }

  /** The slug of the document that holds note `id`, or undefined when no document does. */
  noteDoc(id: string): string | undefined {
    return this.notes.noteDoc(id);
  }

  /** Notes on a document, placed; `all` includes the resolved ones. */
  notesOf(opts: { doc?: string; all?: boolean }): { slug: string; notes: PlacedNote[] } {
    return this.notes.notesOf(opts);
  }

  /**
   * Every document's notes as stored: no placement, so no file reads. The
   * attention tick asks this every second, and `view()` would place every note.
   */
  noteFacts(): { slug: string; notes: readonly Note[] }[] {
    return this.notes.noteFacts();
  }

  /**
   * Change what a note says. Its anchor is untouched: it is still about the same
   * passage. Who rewrote it is stored, because it decides whether the note is
   * owed an answer (`notesWaiting`). The agent's rewrite keeps the words it
   * replaced (the first it replaced, while it goes on rewriting), so the human
   * can see them and put them back; the human's own rewrite lets them go.
   *
   * A body that is the same is not a rewrite (`changed: false`): nothing is
   * stamped or stored, so a Save with nothing changed does not put the note in
   * front of the agent again.
   *
   * THE AGENT NEVER REWRITES THE HUMAN'S WORDS. A note the human wrote, or
   * rewrote last, is refused to the agent, which answers it with a reply
   * instead (`replyToNote`): the reply sits beside the note, its words untouched.
   */
  editNote(opts: { doc?: string; id: string; body: string; by: Author }): {
    slug: string;
    note: Note;
    changed: boolean;
  } {
    return this.notes.editNote(opts);
  }

  /**
   * The agent's answer to a note: a message in the conversation about it
   * (`about.noteId`), the shape the agent's `say` already stores when it names
   * a note. The note is untouched; the surface shows the answer with it. A
   * note that does not exist is refused, so an answer never points at nothing.
   */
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

  /**
   * Where a version of a JSON document stops parsing, or null: when it parses,
   * or the document is not JSON (markdown is never checked).
   */
  jsonProblemOf(slug: string, version: number): JsonProblem | null {
    return this.documents.jsonProblemOf(slug, version);
  }

  /**
   * Save: the active version's text over the original. The only write to it.
   *
   * An original that is gone from disk is recreated only when `recreate` says
   * so, and its folder only with `recreate: "folder"`: Save never quietly brings
   * back a file, or a folder, that someone deleted.
   */
  save(
    slug: string,
    opts: { recreate?: "file" | "folder" } = {},
  ): { original: string; version: number; recreated?: "file" | "folder"; unchanged?: true } {
    return this.saving.save(slug, opts);
  }

  /**
   * Put a document away: the view closes it. The record and every version stay
   * in the session, so opening the file again (or restoring it from the Trash)
   * finds them.
   */
  closeDoc(slug: string): { slug: string } {
    return this.saving.closeDoc(slug);
  }

  /**
   * Forget a document whose file is gone: its record goes, with the way to
   * its versions, so the session stops offering it back and its slug is free.
   * Refused (409) while the file is on disk: forgetting a live document's
   * record would throw away its history while the document sits there. The
   * version files are left where they are: nothing reads them once the record
   * is gone, and removing them would be a second deletion nobody asked for.
   */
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

  /**
   * ⛔ THE FILE ROUTE'S GUARD. An image this session shows, checked before a
   * byte of it is served, or a refusal that says why:
   *
   * - an absolute path, with no `..` segment and no NUL;
   * - an image name (`IMAGE_EXTENSIONS`): a document, a script or anything else
   *   is refused before the disk is looked at;
   * - an image node in a mirrored context entry right now, or the one image a
   *   listed entry holds: what the tree shows, and nothing else, so a path
   *   outside every entry is refused, and so is a sibling beside a loose image.
   *   An image inside a bundle the tree shows (a board's `assets/`) counts as
   *   shown, since the bundle's row stands for its files;
   * - whose realpath is inside that entry's root by realpath: a symlink in the
   *   set that leads out of it is refused, however its name looks. A loose
   *   image's realpath must be the listed file itself (its folder's realpath and
   *   its own name): a loose image that is a link is refused wherever it leads;
   * - a regular file whose first bytes are one of the shown image types: a page
   *   or a script saved under an image's name is refused, never served.
   *
   * Every refusal outside the context is a 404, so a probe learns nothing about
   * what exists where.
   */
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

  /**
   * Put the open image away, and bring back the document it was opened over,
   * when that document is still held (closed or gone, nothing comes back).
   */
  closeImage(): void {
    this.viewer.closeImage();
    this.persist();
  }

  /** The stamp of every image the context shows now: the thumbnails worth keeping. */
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

  /**
   * The sidecar of the image at `abs`, when the session shows it as a document
   * (in a set, listed beside a loose image, or held): its path, else null. A
   * file nobody added is never read for the viewer.
   */
  sidecarDocOf(abs: string, index?: ContextIndex): string | null {
    return this.sidecars.sidecarDocOf(abs, index);
  }

  /**
   * The image a document describes, when the document is a sidecar and the
   * session shows that image: its path, else null.
   */
  imageOfDoc(path: string, index?: ContextIndex): string | null {
    return this.sidecars.imageOfDoc(path, index);
  }

  /** What the viewer shows of an image's sidecar, or undefined when it has none the session shows. */
  imageDescription(abs: string, index?: ContextIndex): ImageDescription | undefined {
    return this.sidecars.imageDescription(abs, index);
  }

  /**
   * An image's sidecar on disk beside it, when it is a plain file: what a
   * rename, move or Trash of the image carries with it. A link or a folder of
   * that name is not carried.
   */
  sidecarFileOf(imageAbs: string): string | null {
    return this.sidecars.sidecarFileOf(imageAbs);
  }

  /**
   * Undo of `describe-image`: the description goes to the Trash only while its
   * file is still the skeleton that was written (by hash). One that has been
   * written into is refused, so undo never takes a description away.
   */
  unchangedOrDie(path: string, hash: string): void {
    this.imageImport.unchangedOrDie(path, hash);
  }

  /**
   * Start a description for the image at `rawImage`: write its sidecar beside
   * it with the frontmatter an origin records (`type: image`, `source` and that
   * origin's fields, a web licence `unknown`), and show it. Refused when the
   * image is not shown, or when a sidecar is already there (it is edited as a
   * version, like any document).
   */
  describeImage(
    rawImage: string,
    source: ImageSource = "user",
  ): { path: string; image: string; hash: string } {
    return this.imageImport.describeImage(rawImage, source);
  }

  /**
   * The name a dropped image is written under, or a refusal saying why it is
   * not brought in. SVG is refused (it can carry script); a HEIC photo becomes a
   * `.jpg` (the daemon converts it); anything else that is not a shown image
   * type is refused with the types that are.
   */
  imageNameIn(name: string): { name: string; heic: boolean; given: string } {
    return this.imageImport.imageNameIn(name);
  }

  /**
   * Remember the name an image brought in at `abs` came in with, when it was
   * written under another (converted to WebP, or from HEIC), so the
   * description `describeImage` starts records it as `original-name`; or
   * forget any name remembered for `abs` when it came in under its own. Kept
   * in the manifest, follows a rename or a move, and is let go once a
   * description has recorded it.
   */
  rememberImportName(abs: string, given: string): void {
    this.imageImport.rememberImportName(abs, given);
  }

  /**
   * A dropped image: its bytes written as a plain file into `dir` (or the
   * workspace). Never over a file already there: with `onTaken: "ask"` a taken
   * name is refused with the choices `replace` and `keep-both`, for the surface
   * to put to the human; `keep-both` writes it under a free name. Replacing is
   * the daemon's (`replaceTargetOrDie`), since it needs the Trash.
   */
  importImage(
    name: string,
    bytes: Uint8Array,
    opts: { dir?: string; onTaken: "ask" | "keep-both" },
  ): { path: string } {
    return this.imageImport.importImage(name, bytes, opts);
  }

  /**
   * An image dropped on a bundle's view (a board): its bytes, already
   * brought in as any dropped image is (the image settings, the metadata
   * strip), written into the bundle's `assets/` under a free name. Never a
   * question: the human is placing a card. Returns the file and the path a
   * card writes for it (`./assets/…`). A paste's extension is the bytes'
   * (the surface guessed it from the clipboard's type), as for a paste into a
   * document (`importImageBeside`); a drop keeps its own name.
   */
  importImageIntoBundle(
    rawBundle: string,
    name: string,
    bytes: Uint8Array,
    how: "paste" | "drop" = "drop",
  ): { path: string; card: string } {
    return this.imageImport.importImageIntoBundle(rawBundle, name, bytes, how);
  }

  /**
   * An image the tree shows, copied into a bundle's `assets/` (a board that
   * keeps its own copy), with its description: a sidecar beside the image
   * comes along beside the copy. The bytes are the shown file's, read through
   * the file route's guard, so only an image the session shows is copied.
   */
  copyImageIntoBundle(
    rawImage: string,
    rawBundle: string,
  ): { path: string; card: string; sidecar?: string } {
    return this.imageImport.copyImageIntoBundle(rawImage, rawBundle);
  }

  /**
   * An image pasted or dropped into a markdown document's editor
   * (kit-image-paste): written into the `images/` folder beside the document,
   * made if it is not there, under a free name (never a question: the human is
   * typing, and a dialog would stop them). A paste's name is the date the
   * surface gave it, with the extension of the type its bytes say; a drop keeps
   * its own. Returns the image and the path to write in the embed, relative to
   * the document as the link picker writes it.
   *
   * Where `images/` may be is where any dropped image may land: in the set the
   * document is in, or, for a loose document directly in the workspace folder,
   * in the workspace folder, where each image becomes a listed entry of its own
   * as a loose image dropped on the list does (the file routes serve only what
   * the context shows, so an unlisted file could not be drawn). A document
   * anywhere else is refused: there is no folder of the session's to write in.
   */
  importImageBeside(
    rawDoc: string,
    name: string,
    bytes: Uint8Array,
    how: "paste" | "drop",
  ): { path: string; doc: string; href: string } {
    return this.imageImport.importImageBeside(rawDoc, name, bytes, how);
  }

  /**
   * The image a replacing drop of `name` into `dir` would send to the Trash: an
   * image the tree shows there (in a set, or a loose image's own entry), which
   * `trashPreview` lets go; or, in a workspace folder no set covers, a plain
   * image file directly in it that the context no longer shows (a loose image
   * removed from the list). Refuses anything else, so a replace can never reach
   * a document, a folder, a link, or a file outside the set or the workspace.
   */
  replaceTargetOrDie(name: string, rawDir?: string): string {
    return this.imageImport.replaceTargetOrDie(name, rawDir);
  }

  /**
   * The new bytes of a replacement, written beside `target` under a dotted name
   * (which the tree does not show), to be put in place once the old file is in
   * the Trash. Returns the staged path.
   */
  stageImage(target: string, name: string, bytes: Uint8Array): string {
    return this.imageImport.stageImage(target, name, bytes);
  }

  /** Put a staged replacement in place of `target`, whose old file is now in the Trash. */
  placeStaged(staged: string, target: string): { path: string } {
    return this.imageImport.placeStaged(staged, target);
  }

  /** Drop a staged replacement that will not be used. */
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

  /**
   * What moving `rawPath` to the Trash would take, and the refusal when it may
   * not go: only a document, image or folder shown inside a set, or a single
   * listed document or image. A set's own folder is refused (Remove from context is the way to
   * stop showing it; deleting the folder is the file manager's job).
   */
  trashPreview(rawPath: string): TrashPreview {
    return this.trash.trashPreview(rawPath);
  }

  /**
   * After `path` went to the Trash: the documents under it are marked missing
   * (their records and versions stay), the open one closes, a single listed
   * document's or image's entry goes, and the sets that held it are re-read. Returns the
   * slugs of the documents it held.
   */
  trashed(path: string): { docs: string[]; closed: string | null } {
    return this.trash.trashed(path);
  }

  /**
   * Read a bundle's row again, after an app wrote into it directly (a stage
   * act copying documents into `docs/`): its contents and its member
   * documents are the context's at once, not when the watcher next says so,
   * so a document just copied in opens by its path straight away.
   */
  refreshBundle(abs: string): void {
    this.reconcile.refreshBundle(abs);
  }

  /**
   * The documents whose originals are at or under `abs`, checked against the
   * disk after a watcher event there. A deleted folder may be reported only as
   * the folder, so its documents are asked after by path; a folder put back is
   * found the same way.
   */
  originalsUnder(abs: string): FileEvent[] {
    return this.reconcile.originalsUnder(abs);
  }

  /** Revert: the original's text back over the active version. */
  revert(slug: string): { version: number; text: string } {
    return this.reconcile.revert(slug);
  }

  // ── the watcher's question: whose write was that? ──────────────────────

  /**
   * Classify one filesystem event, as `onFileEvent` does, with what follows
   * from it: a held document in an expandable bundle's member folder is
   * classified as a document (reloaded, or asked about), and its change is a
   * change to its bundle as well, so a view of the bundle hears of it.
   */
  onFileEvents(abs: string): FileEvent[] {
    return this.reconcile.onFileEvents(abs);
  }

  /**
   * Classify one filesystem event. Reads the file; returns `null` when it is
   * the daemon's own write, unchanged, gone, or not ours to care about.
   */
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

  /**
   * A new document in `rawDir` (a set, a folder in one, or the workspace; never
   * inside a bundle). `opts.text` is what it starts with; `opts.free` takes the
   * next free name when `name` is taken, rather than refusing.
   */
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

  /**
   * A new, empty bundle in `rawDir`, wherever a new document may go (a set, a
   * folder in one, or the workspace) and so never inside another bundle: its
   * folder, its `info.json` and its main file from the type's template, and
   * nothing else (`assets/` waits until something needs it). The type is the
   * one registered for `extension`, else the first registered. `name` is the
   * title; it defaults to a free "Untitled". Returns the folder, and the hash
   * of what was written, so the undo can tell the bundle is still as made.
   */
  createBundle(rawDir: string, extension?: string, name?: string): { path: string; hash: string } {
    return this.structure.createBundle(rawDir, extension, name);
  }

  /**
   * A copy of a document or a bundle, beside it, named as Finder names one
   * (`copyName`): `Ch 4 copy.md`, then `Ch 4 copy 2.md`. A bundle is copied
   * whole, its own files with it and its links as written, and its copy's
   * title takes the same words ("The well copy"), so the two rows can be
   * told apart; a copy that fails part way is removed. A document is copied
   * as it is on disk: unsaved edits stay with the one they were made in. A
   * plain folder is not duplicated. Returns the copy, and the hash of what
   * was written, so the undo can tell it is still as made.
   */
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

  /**
   * What `move` would do, without doing it (kit-move-plan): the item, where it
   * would land, how many documents go with it, and the links it would break,
   * each with the rewrite `move --update-links` would offer (`./movePlan.ts`),
   * and the app edges it would break. Refuses exactly what `move` refuses, so a
   * move confirmed from the plan is admitted. It writes nothing: no file, no
   * manifest.
   */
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
  // Before a move, every markdown link and embed in the session's documents
  // that lands on the moved thing (or inside it), or is written inside it, is
  // pinned with where it landed. After the move each pin is resolved again from
  // where its document is now; one that no longer lands where its target went
  // is broken by the move, and is offered rewritten as the link picker writes
  // it. Wiki links name a page, not a path, and are left alone.

  /**
   * The text of a document at `src` as a COPY of it at `dest` must read so
   * that its links keep resolving (`rebaseCopy`): for an app that copies a
   * document elsewhere, as Sound Stage copies one onto a stage. A leading `/`
   * means the root of the context entry that holds `src`, as it does for any
   * link; `copies` maps the other originals copied in the same act to their
   * copies, so links among them follow. Text in, text out: nothing is
   * written, and the caller writes the copy.
   */
  rebaseCopy(
    text: string,
    src: string,
    dest: string,
    copies?: ReadonlyMap<string, string>,
  ): { text: string; count: number } {
    return this.relinkOnMove.rebaseCopy(text, src, dest, copies);
  }

  /**
   * Rewrite link targets in documents: in each document at `path`, every
   * markdown link or embed written exactly as a swap's `from` is written as
   * its `to`. Label, `?rel=`, anchor and `!` are kept (`retarget` built `to`
   * with them).
   *
   * ⛔ THE SAVE RULE, AND HOW THIS KEEPS IT. A document's text reaches its file
   * only by Save; this is not a document's text but a structure act's tail,
   * like the rename it follows, and it writes the world folder directly:
   *
   * - a document the session does not hold: its file;
   * - a document it holds: its file (the ORIGINAL's text, rewritten, never the
   *   active version's) AND its active version, the same links rewritten in
   *   both. Unsaved edits stay in the active version and stay unsaved; a clean
   *   document stays clean. Save later writes the user's text with the new
   *   links, so it cannot put the old ones back. Other versions are left as
   *   they were written.
   * - a held document whose file changed outside the session, or is gone, is
   *   skipped and named: the outside-change banner is the user's to answer
   *   first. The file is hashed here, not only the flag read: an outside write
   *   the watcher has not reported yet would otherwise be folded into the
   *   rewrite, the watcher would then find "our own" hash and say nothing, and
   *   the next Save would lose it. Such a change is classified exactly as the
   *   watcher would (`onFileEvent`), its event returned in `events` for the
   *   daemon to announce: a clean document reloads and is then rewritten, a
   *   dirty one is marked changed and skipped.
   *
   * A bundle's main file whose type reads references (a board) has its
   * references swapped by its type, never as markdown.
   *
   * A held document that `opts.held` takes (an app holding the document's
   * text in memory, as Atlas holds an open board; it answers undefined for
   * any other) has its active version changed by the app, through the app's
   * own changes, never written under it here; the kit writes the file as
   * above, and only once the app has said how many it changed. A
   * `SessionError` from `held` leaves the document as it was, named in
   * `skipped` with the reason.
   */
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

  /**
   * Remove something this session created (undo of a creation).
   *
   * A non-empty directory is refused, and no dialog can authorise it. Undo works
   * backwards, so it empties a folder before it reaches that folder's creation;
   * if the folder still has contents then something put them there that the
   * history does not know about, and removing a directory tree is a different
   * act from removing the empty thing you just made.
   *
   * It also refuses anything that is not where the history said it was: a path
   * that has become a directory, or a directory that has become a file, means
   * the world moved and the recorded inverse no longer describes it.
   */
  removeCreated(rawPath: string, dir: boolean): { path: string; removed: boolean } {
    return this.relinkOnMove.removeCreated(rawPath, dir);
  }

  // ── set promotion, and a folder where the caller names ───────────────────

  /**
   * A document listed on its own becomes a set: a folder named for it beside
   * it (the next free name: `solo`, else `solo 2`), the document moved in, and
   * the SAME entry, by id, now mirroring that folder. What is keyed by the
   * document's slug (its versions, notes, a chat reference's `doc`) and by
   * the entry's id follows, as it does a move.
   *
   * Refused (400) for anything else: a document already in a set ("make a
   * folder there instead"), a set's own folder, an image, a bundle.
   * `opts.links`: the links the move broke, as `move` finds them; nothing is
   * rewritten.
   */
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

  /**
   * The way back from `makeSet`: the document at `rawPath`, alone in a set's
   * own folder, goes back up beside that folder, the folder (now empty) is
   * removed, and the same entry lists the document again. Refuses before it
   * changes anything: a folder that is no set's now (`GoneError`: it can never
   * apply again), one that holds anything else, a name taken beside it.
   */
  unmakeSet(rawPath: string): { path: string; from: string; folder: string; entry: string } {
    return this.sets.unmakeSet(rawPath);
  }

  /**
   * A new, empty folder at `rawPath`, a full path the caller names. Where a
   * set shows folders (a set, a folder in one, a bundle's member folder) it is
   * a folder there, as `createFolder` makes one. Anywhere else on disk whose
   * parent folder exists, it is added to the context as a set of its own: a
   * new entry. Never inside a bundle, never over anything that exists, never
   * among the app's sessions.
   */
  addFolder(rawPath: string): { path: string; entry: string; set: boolean } {
    return this.sets.addFolder(rawPath);
  }

  /** The most text one import carries: a document, not a data dump. */
  static readonly IMPORT_MAX_BYTES = Structure.IMPORT_MAX_BYTES;

  /**
   * A dropped file: a copy of its text, written under a free name into the
   * workspace folder (or `into`: a set the drop landed on), then shown like any
   * other document. A drop never replaces a file already there.
   */
  importText(name: string, text: string, into?: string): { path: string } {
    return this.structure.importText(name, text, into);
  }

  // ── chat ───────────────────────────────────────────────────────────────

  addMessage(input: Parameters<Chats["addMessage"]>[0]): Message {
    return this.chats.addMessage(input);
  }

  /** The conversation, without building a snapshot around it. */
  messages(): readonly Message[] {
    return this.chats.messages();
  }

  // ── tasks ──────────────────────────────────────────────────────────────

  /**
   * One list, three creators. A task starts `open` (or `running`, when its
   * creator is already on it) and only ever moves along `TASK_NEXT`.
   */
  createTask(input: NewTask): Task {
    return this.taskList.createTask(input);
  }

  task(id: string): Task {
    return this.taskList.task(id);
  }

  /**
   * Move a task along its transitions. Idempotent on purpose: a task finished
   * twice (an agent retrying, a human clicking as the agent reports) is not an
   * error, and refusing would make the surface handle a race it did not cause.
   * An illegal move (done to running, cancelled to done) is a conflict.
   */
  transitionTask(
    id: string,
    to: TaskStatus,
    patch: { detail?: string; outcome?: string } = {},
  ): { task: Task; from: TaskStatus; changed: boolean } {
    return this.taskList.transitionTask(id, to, patch);
  }

  /**
   * Set a task's detail without persisting: it rides progress reports, which are
   * runtime, and is written with the next status change.
   */
  setTaskDetail(id: string, detail: string): Task {
    return this.taskList.setTaskDetail(id, detail);
  }

  /** Forget a finished task: one started by mistake, or no longer worth listing. */
  removeTask(id: string): Task {
    return this.taskList.removeTask(id);
  }

  /** Forget every finished task. Outstanding ones are untouched. */
  clearFinishedTasks(): number {
    return this.taskList.clearFinishedTasks();
  }

  /** Newest first: a queue is read from the top. */
  tasks(): Task[] {
    return this.taskList.tasks();
  }

  // ── views ──────────────────────────────────────────────────────────────

  docView(d: Doc): DocView {
    let hash = "";
    try {
      hash = contentHash(readFileSync(this.core.versionPath(d, d.active), "utf8"));
    } catch {
      hash = "";
    }
    const alias = this.documents.docAlias(d);
    return {
      slug: d.slug,
      ...(alias !== undefined ? { alias } : {}),
      // A bundle's main file is shown as its bundle: by its title, never as
      // the name every main file of its type shares.
      name: this.documents.docName(d),
      original: d.original,
      entryId: d.entryId,
      rel: d.rel,
      ext: d.ext,
      versions: d.versions.map((v) => ({ ...v, path: this.core.versionPath(d, v.n) })),
      active: d.active,
      hash,
      dirty: !d.missing && this.documents.isDirty(d),
      outsideChanged: d.outsideChanged,
      ...(d.outsideChanged && d.outsideHash ? { outsideHash: d.outsideHash } : {}),
      ...(d.missing ? { missing: existsSync(dirname(d.original)) ? "file" : "folder" } : {}),
      notes: this.notes.placedNotes(d),
    };
  }

  /** `takesPath`: as `docOrDie`'s, for a verb that takes an absolute path (`show`). */
  doc(slug: string, opts: { takesPath?: boolean } = {}): DocView {
    return this.docView(this.documents.docOrDie(slug, opts));
  }

  /**
   * Search the context: fuzzy on names, exact in text. A document the session
   * holds is read as its ACTIVE VERSION, which lives under the session folder and
   * not at the original path, so an edit made a minute ago is found and `grep`
   * over the workspace would miss it. A document not yet opened is read from disk.
   */
  search(opts: { query: string; limit?: number }): SearchReport {
    return this.searchPart.search(opts);
  }

  /**
   * `search` for several queries in one pass: each document's text is read
   * once, however many queries there are, and each query gets its own report,
   * as `search` would give it. For a caller that asks about several words at
   * once (Atlas's impact check), where a search per word would read the whole
   * context once per word.
   */
  searchEach(opts: { queries: readonly string[]; limit?: number }): SearchReport[] {
    return this.searchPart.searchEach(opts);
  }

  /**
   * The link picker's second step: the headings of the document at `path`,
   * each with the anchor a link writes for it (`anchorFor`: the heading's
   * text, or the path of headings that names a repeat alone), encoded. Only a
   * document in the context is read; anything else has no headings to offer.
   */
  linkHeadings(slug: string, path: string): LinkHeadings {
    return this.linkResolve.linkHeadings(slug, path);
  }

  /**
   * What a link written in document `slug` can point at: every OTHER document in
   * the session, each with the relative target to write, and the `?rel=` values
   * the session's documents already use (read as search reads them, so a
   * relation typed a minute ago is offered). It only reads; the link is typed
   * into the editor by the human like any other text.
   */
  linkTargets(slug: string): LinkTargets {
    return this.linkResolve.linkTargets(slug);
  }

  /**
   * The relations in force at `path` (a file or folder in the context, read as
   * a document there would be: its folder's vocabulary, the nearest file
   * winning per relation), offered as the link picker offers them, with how
   * the world's typed links use each relation between each pair of kinds, and
   * the nearest vocabulary file. For an app that types something between two
   * documents other than a link in one. It only reads.
   */
  relationsAt(path: string): RelationsAt {
    return this.relationsPart.relationsAt(path);
  }

  /**
   * The world's relation vocabulary and how its links use it: every vocabulary
   * file (broken ones with why), each declared relation with the links using it
   * where its definition is the one in force, the relations used where a
   * vocabulary is in force but does not declare them, and every relation in
   * use. It only reads. The `relations` verb answers from here.
   */
  relations(): RelationsReport {
    return this.relationsPart.relations();
  }

  /**
   * Where a link written in document `from` (a slug, or null for a link in the
   * chat with no document open) goes. See `links.ts` for what the root and "in
   * the session" mean here. It only resolves: the caller opens an `in-context`
   * target, and nothing is ever added to the context.
   */
  resolveLink(target: string, from: string | null, origin: LinkOrigin = "document"): Resolution {
    return this.linkResolve.resolveLink(target, from, origin);
  }

  /**
   * What sidebar rows dropped onto document `slug` write there
   * (kit-tree-drag-into-document): `DroppedLink` says the shape. An image the
   * tree shows is embedded, and a document is linked; a folder, an image's
   * description and the document itself write nothing. Only what lies under the
   * root of the document's own context entry is written: anything in another
   * set is refused rather than linked by a path that leaves the set, which
   * would break when either moves. Reads no image's bytes; a sidecar's title is
   * read as the viewer reads it. Link text is one line, its whitespace
   * collapsed, so a multi-line title cannot split the link.
   */
  droppedLinks(slug: string, paths: readonly string[]): DroppedLink[] {
    return this.linkResolve.droppedLinks(slug, paths);
  }

  /**
   * What each embed (`![alt](target)`) written in document `slug` shows, for
   * the rendered view: the image, when the target lands on one the tree shows
   * and the file route would serve it (the same guard, so a page saved as
   * `x.png` or a link out of the set is refused here, not drawn broken), or the
   * reason it is not, in words. Resolved exactly as a link from that document
   * is (relative to it, `?rel=` stripped). A remote image is never fetched and
   * an SVG is never served. Reads no image's bytes beyond the first few the
   * guard sniffs; distinct targets only, at most EMBED_CAP.
   */
  embeds(slug: string, targets: readonly string[]): EmbedView[] {
    return this.linkResolve.embeds(slug, targets);
  }

  /**
   * The world's profiles: each usable profile file with the documents it is
   * the nearest for, the `type` values no profile defines, the documents with no
   * `type`, the documents whose frontmatter does not parse, and the broken files
   * with why. It only reads.
   */
  profiles(): ProfilesReport {
    return this.profilesPart.profiles();
  }

  /**
   * How one document matched a profile: its kind, the profile's label and the
   * file it came from, its warnings, and what the profile expects field by
   * field; when nothing matched, why. `key` is a slug or a held document's name
   * (the open document when absent), or the absolute path of any document in
   * the context. It only reads. The header chip and the map read a document's
   * profile from here.
   */
  documentProfile(key?: string): DocumentProfile {
    return this.profilesPart.documentProfile(key);
  }

  /**
   * Every profile warning in the session, each with its document, field, rule
   * and a fix in words, and every broken profile file with why: shaped like the
   * link check. A document lists at most PROFILE_WARNINGS_PER_DOC warnings
   * (`more` counts the rest), so one document cannot fill the list, and the
   * list is cut at PROFILE_CHECK_CAP; `count` is always the whole. It only
   * reads; a warning never blocks a save.
   */
  profileCheck(): ProfileCheck {
    return this.profilesPart.profileCheck();
  }

  /**
   * The link check: every link in the session's documents that nothing answers,
   * links whose scheme nothing here opens (Operator's `op:doc/…`) kept apart,
   * and documents whose file names collide, each with a suggested rename. It
   * only reads; a dangling link is reported, never an error, and nothing is
   * renamed.
   *
   * The documents read are the ones search and backlinks read (`candidates`),
   * through the same per-file link cache and one context index, so a second
   * check after an edit re-reads only the document that changed.
   */
  linkCheck(opts: { edge?: readonly string[] } = {}): LinkCheck {
    return this.linkCheckPart.linkCheck(opts);
  }

  /**
   * Of `paths`, the ones that are documents in the session's context, each in
   * the context's own form, by the rule `linkSubject` uses: absolute, the same
   * file by realpath, and listed by a context entry. A path that only looks
   * like one (`/etc/passwd`, a `..` that climbs out) is dropped. For what a page
   * says it points at, which the agent then reads.
   */
  contextDocs(paths: readonly unknown[]): string[] {
    return this.linkResolve.contextDocs(paths);
  }

  /**
   * Each path as `contextDocs` keeps it, in place: canonical when it is a
   * document or an image the tree shows, undefined when it is not. The
   * context's index is built once for the whole list (a message's refs).
   */
  contextDocEach(paths: readonly unknown[]): (string | undefined)[] {
    return this.linkResolve.contextDocEach(paths);
  }

  /**
   * The link graph: the session's documents and the typed links between them,
   * filtered by focus, hops, relation, kind and folder, then cut at GRAPH_CAP (or
   * `limit`) by degree, so a hub survives a cut a leaf does not (see `linkGraph`
   * in `links.ts`). It only reads.
   *
   * The documents read are the ones search, backlinks and the link check read
   * (`candidates`), through the same per-file cache and one context index, so a
   * second ask after an edit re-reads only the document that changed. A kind is
   * `kindOf`'s answer.
   */
  linkGraph(opts: GraphOptions = {}): LinkGraph {
    return this.linkReports.linkGraph(opts);
  }

  /**
   * What links to a document: every link, in the session's other documents,
   * that lands on it when followed from where it is written. `key` is a slug or
   * a held document's name (the open document when absent), or the absolute
   * path of any document in the context, held or not, so the agent can ask about
   * one the human has not opened. It only reads.
   *
   * The documents read are the ones search reads (`candidates`), bounded the
   * same way; the answer carries at most BACKLINK_CAP links and says when it was
   * cut. Each document's links come from `linksOf`'s cache, so asking again
   * after an edit re-reads only the document that changed.
   */
  backlinks(key?: string, opts: { edge?: readonly string[] } = {}): Backlinks {
    return this.linkReports.backlinks(key, opts);
  }

  /**
   * Each of `paths` that is a markdown document in the session, as a report
   * names it: its path, name, title, and its kind, label and canon as the
   * profiles say (`kindView`, the one place that is decided). Paths that are
   * not documents here are dropped. One profile pass, and each document's facts
   * from the link cache, so asking about many costs one read each at most. It
   * only reads.
   */
  summaries(paths: readonly string[]): DocSummary[] {
    return this.linkReports.summaries(paths);
  }

  /**
   * `summaries`, with what a card on a board shows besides: each document's
   * frontmatter `description` and how many links it writes. From the same
   * cache, so a board of many cards costs one read per changed document.
   */
  cardSummaries(paths: readonly string[]): DocCardSummary[] {
    return this.linkReports.cardSummaries(paths);
  }

  /**
   * The links among `paths`: for each that is a markdown document in the
   * session, every link it writes that lands on another of them, followed from
   * where it is written as backlinks follow it, with the heading it names
   * (`anchor`, as written after `#`) when it names one. Each pair and heading
   * once. For a board's faint lines between its document cards. One context
   * index and each document's links from the cache, so a board of many cards
   * costs one read per changed document. It only reads.
   */
  linksAmong(paths: readonly string[]): { from: string; to: string; anchor?: string }[] {
    return this.linkReports.linksAmong(paths);
  }

  /**
   * One document's text as the session holds it: its active version (an unsaved
   * edit counts, as search reads it), a held version when `version` names one,
   * or the file for a document the session does not hold. `key` is what
   * backlinks takes. It only reads.
   */
  documentText(key?: string, version?: number): DocText {
    return this.linkReports.documentText(key, version);
  }

  /**
   * The links a document writes, each followed from where it is written as
   * backlinks follow them, with where it landed: a document in the session, a
   * file outside it, nothing, or a scheme (`op:doc/…` opens nothing here;
   * `https:` opens outward). Read from the active version, or the held version
   * `version` names. `key` is what backlinks takes. It only reads.
   */
  outlinks(key?: string, version?: number): Outlinks {
    return this.linkReports.outlinks(key, version);
  }

  /**
   * The findings a save can change and the agent reports on: the profile
   * check's and the relation vocabulary's, as `doctor` words them. A save of a
   * profile or relations file that changes them wakes the agent (`saved` in
   * `events.ts`); a document's own warnings follow its unsaved text, so its
   * save changes nothing here. The link check's are left out: informational,
   * and shown by the status bar mark.
   */
  reportedFindings(): Finding[] {
    const profiles = this.profileCheck();
    return findings({
      docs: [],
      nodes: [],
      profiles: {
        warnings: profiles.warnings.count,
        documents: profiles.warnings.documents,
        broken: profiles.broken.count,
      },
      relations: this.relationsPart.vocabularyHealth(this.places.contextIndex()),
    });
  }

  /**
   * Everything worth looking at in this session. It only looks: repairing would
   * mean deciding for the human that a ghost entry is not wanted back and that
   * versions held for a vanished file are not worth saving.
   */
  checkup(): Finding[] {
    const nodes: { entry: string; path: string; shown: string; exists: boolean }[] = [];
    for (const e of this.core.m.context)
      for (const p of docPaths(e))
        nodes.push({ entry: e.id, path: p, shown: this.display(p), exists: existsSync(p) });
    const check = this.linkCheck();
    const profiles = this.profileCheck();
    const overlap = this.workspaceOverlap();
    return findings({
      ...(overlap ? { overlap: shownOverlap(overlap, this.workspace) } : {}),
      profiles: {
        warnings: profiles.warnings.count,
        documents: profiles.warnings.documents,
        broken: profiles.broken.count,
      },
      relations: this.relationsPart.vocabularyHealth(this.places.contextIndex()),
      links: {
        // A bundle's broken references (a board's cards) are broken links too.
        dangling: check.dangling.count + check.references.count,
        unsupported: check.unsupported.count,
        schemes: check.unsupported.schemes,
        duplicates: check.duplicates.count,
        headings: check.headings.count,
        proposed: check.proposed?.count ?? 0,
      },
      docs: this.core.m.docs.map((d) => ({
        slug: d.slug,
        name: d.name,
        original: d.original,
        exists: existsSync(d.original),
        versions: d.versions.length,
      })),
      nodes,
    });
  }

  /**
   * The session's half of the snapshot. The daemon adds what it alone knows:
   * the mode, the selection, who is waiting, the undo history, the prefs, task
   * progress and the app's own view.
   */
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
    return {
      sessionId: this.core.m.sessionId,
      dir: this.dir,
      workspace: this.workspace,
      context: this.core.m.context,
      docs: this.core.m.docs.map((d) => this.docView(d)),
      openDoc: this.core.m.openDoc,
      openImage: this.imageView(),
      chat: this.core.m.chat,
      tasks: this.tasks(),
    };
  }
}
