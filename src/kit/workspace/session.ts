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
import type { Disk } from "./disk";
import type { ClosedBy } from "./events";
import { openNoFollow, readHeadFd, stampOf } from "./images";
import {
  keepPreMigrate,
  migrateRefusal,
  PRE_MIGRATE_FILE,
  runManifestMigrate,
} from "./manifestMigrate";
import { hasHomeWorkspace, holdsOwnPlaces, inOwnPlaces, notAddedWhole, notASet } from "./noHome";
import type { ContextEntry, ImageView, Session } from "./protocol";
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
import { type AppDeclaration, checkApp, type RestoreReport } from "./session/types.ts";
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
    s.workspacePart.setAppHome(opts.appHome);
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

  get openDocSlug(): string | null {
    return this.core.m.openDoc;
  }

  get context(): readonly ContextEntry[] {
    return this.core.m.context;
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

  isOwnWrite(path: string, text: string): boolean {
    return this.writes.isOwnWrite(path, text);
  }

  static readonly OWN_BUNDLE_ECHO_MS = Writes.OWN_BUNDLE_ECHO_MS;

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

  // ── images: shown in the tree, opened in the viewer, served, brought in ─
  //
  // An image is a node of its own kind (`image`), shown inside a mirrored set
  // or as a listed entry of its own (a loose image: dropped on the context list,
  // or added by path). It is never a `Doc`: no versions, no text, no Compare.
  // Opening one sets `openImage` and puts the open document aside; its bytes
  // leave the daemon only through the file route, after `imageFile` has passed
  // them.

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
}
