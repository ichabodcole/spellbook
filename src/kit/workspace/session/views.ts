/**
 * The whole view: one document as the snapshot carries it (`docView`, `doc`),
 * the session's half of the snapshot (`view`), and what the doctor and the
 * agent's wake are told (`checkup`, `reportedFindings`). Tier 5 of the session
 * parts (docs/architecture/workspace-session.md); it takes the core, `places`,
 * the `workspace`, the `documents`, the task list, the `notes`, `profiles`,
 * `relations` and the link check, and as a hook the facade's `imageView`,
 * which is still the facade's own. It only reads.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { type Finding, findings } from "../doctor";
import type { ContextEntry, Doc, DocView, ImageView, Message, Task } from "../protocol";
import { docPaths } from "../tree";
import type { Documents } from "./documents.ts";
import type { LinkChecker } from "./linkCheck.ts";
import { contentHash } from "./names.ts";
import type { Notes } from "./notes.ts";
import { shownOverlap } from "./paths.ts";
import type { Places } from "./places.ts";
import type { Profiles } from "./profiles.ts";
import type { Relations } from "./relations.ts";
import type { State } from "./state.ts";
import type { Tasks } from "./tasks.ts";
import type { Workspace } from "./workspace.ts";

export class Views {
  constructor(
    private readonly core: State,
    private readonly places: Places,
    private readonly workspace: Workspace,
    private readonly documents: Documents,
    private readonly tasks: Tasks,
    private readonly notes: Notes,
    private readonly profiles: Profiles,
    private readonly relations: Relations,
    private readonly linkCheck: LinkChecker,
    private readonly hooks: { imageView: () => ImageView | null },
  ) {}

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
   * The findings a save can change and the agent reports on: the profile
   * check's and the relation vocabulary's, as `doctor` words them. A save of a
   * profile or relations file that changes them wakes the agent (`saved` in
   * `events.ts`); a document's own warnings follow its unsaved text, so its
   * save changes nothing here. The link check's are left out: informational,
   * and shown by the status bar mark.
   */
  reportedFindings(): Finding[] {
    const profiles = this.profiles.profileCheck();
    return findings({
      docs: [],
      nodes: [],
      profiles: {
        warnings: profiles.warnings.count,
        documents: profiles.warnings.documents,
        broken: profiles.broken.count,
      },
      relations: this.relations.vocabularyHealth(this.places.contextIndex()),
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
        nodes.push({ entry: e.id, path: p, shown: this.places.display(p), exists: existsSync(p) });
    const check = this.linkCheck.linkCheck();
    const profiles = this.profiles.profileCheck();
    const overlap = this.workspace.workspaceOverlap();
    return findings({
      ...(overlap ? { overlap: shownOverlap(overlap, this.core.workspace) } : {}),
      profiles: {
        warnings: profiles.warnings.count,
        documents: profiles.warnings.documents,
        broken: profiles.broken.count,
      },
      relations: this.relations.vocabularyHealth(this.places.contextIndex()),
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
      dir: this.core.dir,
      workspace: this.core.workspace,
      context: this.core.m.context,
      docs: this.core.m.docs.map((d) => this.docView(d)),
      openDoc: this.core.m.openDoc,
      openImage: this.hooks.imageView(),
      chat: this.core.m.chat,
      tasks: this.tasks.tasks(),
    };
  }
}
