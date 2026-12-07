---
type: architecture
title: The workspace session
description:
  "How WorkspaceSession and the workspace daemon are to be split into parts in
  workspace/session/ and workspace/daemon/: the tiers, which part owns which
  state, the parts Spellbook has that Story Studio does not, and the checks that
  keep it split."
tags: [kit, refactor, architecture]
status: draft
generated: { by: claude-opus-5-5, at: 2026-11-24 }
---

# The workspace session

## Overview

`WorkspaceSession` (`src/kit/workspace/session.ts`) is one sitting of the daemon
on a workspace: its record (the manifest), the tree, the open documents and
their versions, the chat, the link layer, and every verb that changes them. On
2026-11-24 it is one class of 9,072 lines (7,848 as Biome counts them). It is to
be split into **parts** in `src/kit/workspace/session/`, each owning a piece of
the state, along the plan in
[Splitting the kit's oversized modules](../items/kit-split-oversized-modules/write-up.md),
whose steps are the items of [the kit split](../features/kit-split/feature.md).

This page is ported from Story Studio's `docs/architecture/workspace-session.md`
(their develop at `b2abead4`), where the same split is built. Their table lists
only their parts and points here for ours, so this page is the record of the
parts Spellbook has that Story Studio does not. We keep their tiers and their
part names, so a port between the two kits is a diff between files of the same
name.

G1 put the guard in place: the size limit, the tier test with empty tables, and
the start-path test (below). **S2 built tier 0**: `errors`, `names`, `paths`,
`facts`, `types` and `manifest` are files in `session/`, and `session.ts`
imports them and re-exports every name it exported before, so no import outside
the file changed. **S3 built tier 1**: `state`, `places` and `writes` (below,
"The core"). **S4 built `chats` (tier 2) and `tasks` (tier 3)** (below, "The
chat and the tasks"). **S5 built the read side**: `readIndex`, `linkResolve`,
`profiles`, `relations` and `search` (tier 4), `linkCheck` and `linkReports`
(tier 5) (below, "The read side"). **S6 built the small tier 2 parts**: `media`,
`sidecars`, `placing` and `viewer` (below, "What is on screen, and the images").
**S7 built the documents**: `documents` and `follow` (tier 3), `compare`,
`saving` and `notes` (tier 4) (below, "The documents, and what saves, compares
and notes them"). **S8 built the tree**: `workspace` and `context` (tier 2)
(below, "The tree: the context and the workspace"). **S9 built the watcher's
side**: `reconcile` (tier 4) (below, "The watcher's question: reconcile"). **S10
built the changes that span the tree**: `trash` (tier 4), `relinkOnMove`,
`imageImport`, `movePlan`, `structure` and `sets` (tier 5) (below, "The changes
that span the tree"). **S11 built the whole view**: `views` (tier 5), and made
the parts public `readonly` fields on the session (below, "The whole view, and
the facade"). The other parts are still planned. When a step builds a part, it
adds the part's row here and in the tier test, in the same change.

## Why parts, and why tiers

A size limit alone would split the file into `session2.ts`. The parts split it
by ownership instead: a part's state is private to it, so a new behaviour has to
go in the part that owns the state it touches, and the file stays split once it
is split. The tiers keep the parts from tangling again: a part imports only
downward, so no part can reach back up to the facade or the server, and the
order the parts can be lifted in follows the tiers.

## The parts, by tier

A part owns the fields and manifest keys its row lists, and only that part
writes them. Other parts may read them. `session.ts` stays at its path as the
**facade**: `create`, `restore`, `listSaved`, building the parts, the members
that read the private core or `writes`, and the four methods with logic across
parts (`openImage`, `closeImage`, `imageView`, `writeShown`). Since S11 each
part is a public `readonly` field on the session (`session.documents`), under
the name the facade gives it, and callers call the part
(`session.saving.save(slug)`): the one-line delegates the split kept for its
callers were dropped once every caller had moved (session-drop-delegates). Where
a pure sibling module of `workspace/` has the same topic (`movePlan.ts` is the
pure planner; `session/movePlan.ts` holds the session's move preview; `tasks.ts`
is the daemon's task engine, `session/tasks.ts` the task list and its verbs),
the folder says which is which.

The planned parts. A name in _italics_ is ours and not Story Studio's; their
parts we don't have are in the last column.

| Tier | Holds                                          | Parts (tier 0 built at S2, tier 1 at S3, `chats` and `tasks` at S4, the read side at S5, `media`, `sidecars`, `placing` and `viewer` at S6, `documents`, `follow`, `compare`, `saving` and `notes` at S7, `workspace` and `context` at S8, `reconcile` at S9, `trash`, `relinkOnMove`, `structure`, `imageImport`, `movePlan` and `sets` at S10, `views` at S11; the rest planned) | Story Studio's, not ours                 |
| ---- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 0    | Pure code, no session state                    | `errors`, `names`, `paths`, `facts`, `types`, _`manifest`_                                                                                                                                                                                                                                                                                                                         |                                          |
| 1    | The core, which every part takes               | `state` (the manifest `m`, `persist`), `places` (display, the path guards, _our own-places guards_), `writes`                                                                                                                                                                                                                                                                      |                                          |
| 2    | The tree, what is on screen, the conversation  | `context` (with _the scan filter_), `placing`, `viewer`, `media`, `sidecars`, `chats`, _`workspace`_                                                                                                                                                                                                                                                                               | `bundleStamps`, `top`, `copyIn`          |
| 3    | Documents                                      | `documents`, `follow`, `tasks`, `images`                                                                                                                                                                                                                                                                                                                                           | `unseen`, `audio`, `orders`              |
| 4    | What reacts, saves and reads across documents  | `reconcile`, `saving`, `compare`, `notes`, `readIndex` (with _the app's link slot_), `linkResolve`, `profiles`, `relations`, `search`, `trash`                                                                                                                                                                                                                                     | `markers`, `copyRecords`, `libraryLinks` |
| 5    | Changes that span the tree, and the whole view | `linkCheck`, `linkReports`, `relinkOnMove`, `structure`, `imageImport`, _`movePlan`_, _`sets`_, `views`                                                                                                                                                                                                                                                                            | `copySource`, `projectMeta`              |

What each part owns, member by member, is in the write-up's
[module map](../items/kit-split-oversized-modules/write-up.md#the-proposed-module-map-sessionts).

### Ours, not Story Studio's

| Part or addition                    | Tier | What it holds                                                                                                                                                             | Story Studio keeps it in |
| ----------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `session/manifest.ts`               | 0    | The manifest refusals (`refuseMalformedManifest`, `refuseForeignManifest`, `looksLikeScriptorium`) and `migrateSlot`, which `restore` runs on a raw record                | (no counterpart)         |
| our own-places guards, in `places`  | 1    | `ownPlaces`, `notOwnPlaceOrDie`, `notOwnSourceOrDie`, `mayBeASetOrDie`, `ownFileOrDie` (S3 put `pinDir` and `dirStillOrDie` in `state`; `writeShown` waits in the facade) | (no counterpart)         |
| `session/workspace.ts`              | 2    | No home and the workspace: `setWorkspace`, `workspaceOverlap`, `overlapToSay`, `setAppHome`, `appSlot`, `updateApp`, `m.overlapSaid`                                      | `projectMeta` (tier 5)   |
| the scan filter, in `context`       | 2    | `scanGuard`, `scanSkip`, `filteredOut`, `refilter`                                                                                                                        | (no counterpart)         |
| the app's link slot, in `readIndex` | 4    | `linkSlot`, `linkCheckOpts`, `resolvable`                                                                                                                                 | (no counterpart)         |
| `session/movePlan.ts`               | 5    | The move preview: `movePlan`, `planWorld`, `listedAfter`, `entryAfter`, `docsAfter`, `pinEdges`, `brokenEdges` (the pure planner is `../movePlan.ts`)                     | (no counterpart)         |
| `session/sets.ts`                   | 5    | Set promotion: `makeSet`, `unmakeSet`, `addFolder`                                                                                                                        | (no counterpart)         |

**Same name, smaller part.** Our `session/chats.ts` holds one chat (`m.chat`,
`addMessage`, `messages`), where theirs holds many chats and a timer. We keep
their name so their code ports into the file of the same name.

### The core (tier 1, built at S3)

The facade builds the core first and each tier 1 part from it, in its
constructor:

```ts
this.core = new State(sessionsRoot, app, manifest);
this.dir = this.core.dir;
this.places = new Places(this.core);
this.writes = new Writes(this.core, this.places);
```

A part receives the core as `core` (`constructor(private readonly core: State)`)
and reads and changes the record as `this.core.m`; `writes` also takes `places`.
The facade keeps the three as fields (`this.core`, `this.places`, `this.writes`,
private until S11 made `places` public) and calls them directly. The members
that moved out of the core and `writes` (`id`, `docsDir`, `hasHome`,
`workspace`, `own`, `markEnded`, `persist`, `isOwnWrite`, `OWN_BUNDLE_ECHO_MS`)
stay on the facade as one-line delegates, since both fields are private; what
moved to `places` (`display`, `shownFolderOrDie`, `revealTarget` and the rest)
is called on `session.places`.

| Part        | Owns                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state.ts`  | The record `m`, `dir`, `id`, `docsDir`, `versionPath`, `workspace`, `hasHome`, `markEnded`, `persist`, and `addToRecord`, the hook a part uses to put its own state into the record just before each write (none uses it yet). With `persist` come what it needs: `own` (the session's writer), `refuseWrite`, `realDir`, `pinDir`, `dirStillOrDie`; and `appHome`, which `places` reads. |
| `places.ts` | `display`, `contextForm`, `coveringEntry`, `contextIndex`, `canonical`, `realInsideOrDie`, `revealTarget`, the `…OrDie` guards (`destinationOrDie`, `shownFolderOrDie`, `notThroughLinkOrDie`, `folderOrDie`, `itemOrDie`, `nameOrDie`, `docNameOrDie`), `namedAsContext`, `itemAt`, `isWorkspace`, `workspaceOrDie`, our own-places guards, and the world's writer `world`.              |
| `writes.ts` | `owned` and `ownBundles`, both private: `writeVersion`, `writeOwned`, `isOwnWrite`, `wroteBundle`, and `own`, `disown` and `isOwnBundleEcho` for the facade's writes that do not go through `writeOwned`.                                                                                                                                                                                 |

Where S3 left the write-up's map, and why:

- **Down into `state`**: `own`, `realDir`, `pinDir`, `dirStillOrDie`,
  `refuseWrite`. `persist` writes through `own` after `dirStillOrDie`, and
  `state` cannot call `places`, so the map's `pinDir` and `dirStillOrDie` (in
  `places`) would have been a cycle. `appHome` is `state`'s too: `ownPlaces`
  reads it; `setAppHome` (the `workspace` part's, S8) stays in the facade and
  sets `core.appHome`.
- **Into `places`, though the map does not list them**: `isWorkspace` and
  `workspaceOrDie` (which `destinationOrDie` calls, and which need only the
  core), and `namedAsContext` and `itemAt` (each a wrapper of a `places` guard).
- **Left in the facade, waiting on a higher part**: `writeShown` goes through
  `shownAt` (`context`, tier 2); `adoptActive` and `writeActive` write
  `activeHash` and `lastActiveText`, which are `documents`' (tier 3); and
  `preserveOutside` also takes a version number (`takeVersion`, `documents`).
  Each moves with the part that owns what it needs.

### The chat and the tasks (tiers 2 and 3, built at S4)

The facade builds both after the core, each with the core and a `persist` hook:

```ts
this.chats = new Chats(this.core, { persist: () => this.persist() });
this.taskList = new Tasks(this.core, { persist: () => this.persist() });
```

| Part       | Tier | Owns                                                                                                                                          |
| ---------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `chats.ts` | 2    | `m.chat`: `addMessage`, `messages`.                                                                                                           |
| `tasks.ts` | 3    | `m.tasks`: `createTask`, `task`, `transitionTask`, `setTaskDetail`, `removeTask`, `clearFinishedTasks`, `tasks`, and the private `taskOrDie`. |

Each public verb kept a one-line delegate on the facade until
session-drop-delegates; callers now call `session.chats` and `session.taskList`.
The facade's field for the task list is `taskList`, since `tasks()` was one of
the verbs.

- **`tasks` moved whole at S4, though it is tier 3.** The write-up's S7 row says
  "`tasks` if not in S4", in case the verbs needed `documents` or another part
  not yet built. They need only the core and tier 0 (`SessionError`, `nowIso`,
  `randHex`, `isFinished`, `TASK_NEXT`), so the whole part moved.
- **Not `../tasks.ts`.** `src/kit/workspace/tasks.ts` is the daemon's task
  engine (`TaskEngine`), which runs tasks and drives them through these verbs on
  the facade; it imports the facade at run time, so no part may import it.
  `session/tasks.ts` imports neither.
- **Left in the facade**: `restore`'s pass that fails or cancels the daemon's
  own tasks a stopped daemon left behind writes `m.tasks` too. It stays with
  `restore`, the facade's, as it was; moving it into `Tasks` would be a new
  method, not a move.
- **Both write through the `persist` hook**, not `core.persist`:
  `manifest.test.ts` replaces `persist` on a session and counts
  `transitionTask`'s write (see "Gotchas").

### The read side (tiers 4 and 5, built at S5)

The facade builds the seven parts after the tasks, lower before higher. Each
takes the core and `places` where it uses them, the read parts below it, and the
facade's members it still needs as a hooks object:

```ts
this.readIndex = new ReadIndex(this.core, this.places, {
  activeText,
  filteredOut,
  mainOf,
  findDoc,
  docOrDie,
});
this.linkResolve = new LinkResolve(this.core, this.places, this.readIndex, {
  docOrDie,
  imageOfDoc, // S6: these four went; it takes `media` and `sidecars`
  imageDescription,
  imageFile,
  imageNodeAt,
  docsAfter,
  typedLinks: (index, all) => this.relationsPart.typedLinks(index, all),
  relationPass: (index) => this.relationsPart.relationPass(index),
});
this.profilesPart = new Profiles(this.core, this.places, this.readIndex);
this.relationsPart = new Relations(
  this.places,
  this.readIndex,
  this.linkResolve,
  this.profilesPart
);
this.searchPart = new Search(this.places, this.readIndex, { imageOfDoc }); // S6: `sidecars`
this.linkCheckPart = new LinkChecker(
  this.core,
  this.places,
  this.readIndex,
  this.linkResolve,
  this.relationsPart,
  { movedFrom, movedTarget }
);
this.linkReports = new LinkReports(
  this.core,
  this.places,
  this.readIndex,
  this.linkResolve,
  this.profilesPart,
  this.relationsPart,
  { findDoc, versionOrDie }
);
```

(Each hook is an arrow to the facade's member, `(d) => this.activeText(d)`,
shortened here.) The fields for `profiles`, `relations`, `search` and
`linkCheck` carry `Part` because each verb of that name is public; the link
check's class is `LinkChecker`, since `LinkCheck` is the report's type.

| Part             | Tier | Owns                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `readIndex.ts`   | 4    | `linkCache`, `headingCache`, and the app's link slot (`linkSlot`, `linkCheckOpts`, `resolvable`, `setLinkSlot`, `setLinkCheck`, `appEdges`); `candidates`, `markdownCandidates`, `candidateText`, `readOf`, `linksOf`, `headingsAt`, `entryFinder`, `pruneLinkCache`, `resolvableDocs`, `inContextAt`, `linkSubject`, and a bundle's references (`referenceCandidates`, `placeOf`, `resolveReference`, `referenceView`). |
| `linkResolve.ts` | 4    | `resolveFrom`, `resolveLink`, `linkTargets`, `linkHeadings`, `droppedLinks` with `droppedDocTitle`, `embeds`, `contextDocs`, `contextDocEach`, `imageInside`.                                                                                                                                                                                                                                                            |
| `profiles.ts`    | 4    | `profileReader`; `kindOf` and `kindView` (where a document's kind is decided), `profilePass`, `profileSurvey`, `profiles`, `documentProfile`, `profileCheck`.                                                                                                                                                                                                                                                            |
| `relations.ts`   | 4    | `relationsReader`; `relationPass`, `typedLinks`, `relationsAt`, `relations`, `vocabularyHealth`.                                                                                                                                                                                                                                                                                                                         |
| `search.ts`      | 4    | `search`, `searchEach`, `labelBundleHit`.                                                                                                                                                                                                                                                                                                                                                                                |
| `linkCheck.ts`   | 5    | `linkCheck`, whole (about 500 lines of one method).                                                                                                                                                                                                                                                                                                                                                                      |
| `linkReports.ts` | 5    | `linkGraph`, `backlinks`, `outlinks`, `summaries`, `cardSummaries`, `linksAmong`, `documentText`, with `summariesOf` and `subjectText`.                                                                                                                                                                                                                                                                                  |

Each public verb kept a one-line delegate on the facade, with its comment, until
session-drop-delegates; callers now call the part. The facade's own callers of
the read side (the move preview, relink, `pinEdges`, the doctor's counts) call
the parts. `linkSlot`, `linkCheckOpts` and `headingCache` are not private:
`linkResolve` reads the slot's resolver, the link check reads `linkCheckOpts`
and prunes `headingCache`. No moved code writes a file, the ledger or the
record.

Where S5 left the write-up's map, by dependency direction:

- **Two parts that call each other.** `linkTargets` (in `linkResolve`) reads
  `typedLinks` and `relationPass`, and `relations` resolves its typed links
  through `linkResolve.resolveFrom`. `relations` is the higher of the two, so it
  imports `linkResolve`, and `linkResolve` reaches it through two hooks.
- **Down into `readIndex`**: `headingsAt` (the map's `linkResolve`), with the
  `headingCache` it fills; `linkSubject` (the map's `linkCheck`, tier 5), which
  `profiles` calls; and the unlisted `candidateText`, `inContextAt`,
  `resolvableDocs`, `linksOf` and `appEdges`, which the parts above read.
- **Into `linkResolve`**: `imageInside` (the map's `linkCheck`), which
  `contextDocEach` calls, and the unlisted `droppedDocTitle` and
  `contextDocEach`.
- **Unlisted, with their callers**: `kindOf`, `kindView`, `profilePass` and
  `profileSurvey` in `profiles`; `relationPass` in `relations`; `labelBundleHit`
  in `search`; `summariesOf` and `subjectText` in `linkReports`.
- **Left in the facade**: `moves`, `movedTo`, `movedFrom` and `movedTarget`,
  which the map files under `follow` (tier 3, S7); the link check takes
  `movedFrom` and `movedTarget` as hooks. `movedTarget` calls
  `linkResolve.resolveFrom` (tier 4), so S7 has to give `follow` that through a
  hook too, or leave `movedTarget` higher.

### What is on screen, and the images (tier 2, built at S6)

The facade builds the four after the chat, before the read side, which now takes
two of them:

```ts
this.viewer = new Viewer(this.core);
this.media = new Media(this.core, this.places);
this.sidecars = new Sidecars(this.core, this.places, { activeText });
this.placing = new Placing(this.core, this.places, {
  // S8: these six went; it takes `context`
  listedBundleHolding,
  rescan,
  refreshListed,
  scanSkip,
  scanGuard,
  relink,
});
// …
this.linkResolve = new LinkResolve(
  this.core,
  this.places,
  this.readIndex,
  this.media,
  this.sidecars,
  { docOrDie, docsAfter, typedLinks, relationPass }
);
this.searchPart = new Search(this.places, this.readIndex, this.sidecars);
```

| Part          | Tier | Owns                                                                                                                                                                                                          |
| ------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `viewer.ts`   | 2    | `m.openDoc`, `m.openImage`, `m.docAside`, and nothing else writes them: `showDoc`, `showImage`, `closeImage`, `closeDoc`, `closeOrphaned`, `closeImageInside`, `followMove`, `docForgotten`, `docsForgotten`. |
| `media.ts`    | 2    | `imageNodeAt`, `bundleImageAt`, `imageFile` (the file route's guard), `imageStamps`.                                                                                                                          |
| `sidecars.ts` | 2    | `sidecarDocOf`, `imageOfDoc`, `sidecarText`, `imageDescription`, `withDescription`, `sidecarFileOf`.                                                                                                          |
| `placing.ts`  | 2    | `adoptNew`, `freeName`, `freeImageName`, `refuseExisting`.                                                                                                                                                    |

`media`, `sidecars` and `placing` moved verbatim. Their public members
(`imageFile`, `imageStamps`, `sidecarDocOf`, `imageOfDoc`, `imageDescription`,
`sidecarFileOf`) keep one-line delegates with their comments; the facade's own
calls go to the parts. No tier 2 part imports another.

**The viewer is the one part that is not a move.** On develop, 17 writes of the
three keys sat in 9 facade methods (the write-up estimated 19 in 8). Each became
a named transition that is the code it replaced, in the same order, and none
persists: the facade's `persist` stays where it was. `focusDoc` became
`showDoc`, `closeOrphanedOpenDoc` became `closeOrphaned`, and `openImage`,
`closeImage`, `closeDoc`, `forgetDoc`, `trashed`, `followMove` and `forgetPath`
call the viewer. `removeContext` and `refilter` still close an image the context
no longer shows through the facade's `closeImage`, which brings back the
document aside and persists. Two transitions look alike and are kept apart:
`docForgotten(slug)` (a `forgetDoc`) moves the screen only when that document
was on it, where `docsForgotten()` (a delete) moves it whenever the open
document is no longer held; they differ on a record whose `openDoc` names no
document, which a restore accepts. `viewer.session.test.ts` pins all three keys
after each act, written against develop before the viewer was built.

Where S6 left the write-up's map, by dependency direction:

- **Hooks from S5, now parts.** `linkResolve` took `imageOfDoc`,
  `imageDescription`, `imageFile` and `imageNodeAt`, and `search` took
  `imageOfDoc`, as hooks on the facade. Both now take `media` and `sidecars`
  (tier 2) directly.
- **Left in the facade, reached as hooks**: `placing.adoptNew` calls `rescan`,
  `refreshListed`, `relink` and the scan filter (`scanSkip`, `scanGuard`), which
  the map puts in `context` (tier 2, not built), and the unlisted
  `listedBundleHolding`, which `rescanAround` calls too. `sidecars` reaches
  `activeText` (`documents`, tier 3) as a hook.

### The documents, and what saves, compares and notes them (tiers 3 and 4, built at S7)

The facade builds `documents` and `follow` after the tier 2 parts, and
`compare`, `saving` and `notes` before the read side, which now takes
`documents`:

```ts
this.documents = new Documents(this.core, this.places, this.writes, this.viewer, {
  persist,
});
this.follow = new Follow(this.core, this.places, this.viewer, {
  // S8: rescan, refreshListedContents and relink went; it takes `context`
  rescan,
  refreshListedContents,
  relink,
  resolveFrom: (…) => this.linkResolve.resolveFrom(…),
});
this.comparePart = new Compare(this.core, this.documents);
this.saving = new Saving(this.core, this.places, this.writes, this.viewer, this.documents, {
  persist,
  onFileEvent, // S9: went; it takes `reconcile`
  rescanAround, // S8: these two went; it takes `context`
  relink,
});
this.notes = new Notes(this.core, this.chats, this.documents, { persist });
// S8: filteredOut went; it takes `context`
this.readIndex = new ReadIndex(this.core, this.places, this.documents, { filteredOut });
// …
this.linkResolve = new LinkResolve(
  this.core,
  this.places,
  this.readIndex,
  this.media,
  this.sidecars,
  this.documents,
  { docsAfter, typedLinks, relationPass }
);
// …
this.linkCheckPart = new LinkChecker(
  this.core,
  this.places,
  this.readIndex,
  this.linkResolve,
  this.relationsPart,
  this.follow
);
this.linkReports = new LinkReports(
  this.core,
  this.places,
  this.readIndex,
  this.linkResolve,
  this.profilesPart,
  this.relationsPart,
  this.documents
);
```

| Part           | Tier | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `documents.ts` | 3    | `activeHash`, `lastActiveText`; `adoptActive`, `writeActive`, `preserveOutside`, `docOrDie`, `unopenedNamed`, `heldPaths`, `findDoc`, `docAlias`, `takeVersion`, `versionOrDie`, `mainOf`, `docName`, `itemName`, `bundleTitleAt`, `slugFor`, `openPath`, `openSlug`, `readVersion`, `activePath`, `edit`, `editLeft`, `newVersion`, `checkDeletable`, `deleteVersion`, `activate`, `activeText`, `isDirty`, `jsonProblemOf`, `refuseInvalidJson`. |
| `follow.ts`    | 3    | `moves`; `followMove`, `movedTo`, `movedFrom`, `movedTarget`.                                                                                                                                                                                                                                                                                                                                                                                      |
| `compare.ts`   | 4    | `sideText`, `compare`, `merge`.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `saving.ts`    | 4    | `save`, `closeDoc`.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `notes.ts`     | 4    | The note guard (`noteGuard`, `loadNoteGuard`, `guardLoaded`), `placeNote`; `placedNotes`, `addNote`, `noteLines`, `noteDoc`, `notesOf`, `noteOrDie`, `noteFacts`, `editNote`, `replyToNote`, `resolveNote`, `removeNote`.                                                                                                                                                                                                                          |

All five moved verbatim: the only changes are `this.` to the part, the hook or
the core (`this.own` became `core.own`, `this.isOwnWrite` became
`writes.isOwnWrite`), and a relative import one folder deeper. Their public
members keep one-line delegates with their comments; the facade's own calls,
`restore`'s included, go to the parts, and a member the facade still calls is no
longer `private` in its part. `documents`, `saving` and `notes` write the record
through the facade's `persist` hook, as `tasks` does. The facade field for
`compare` is `comparePart`, since `compare()` is a public verb. **The note guard
stays lazy**: `notes.ts` keeps `loadNoteGuard`'s
`await import("../../document/projection.ts")` and imports `NOT_PLACED` from
`notPlaced.ts`; `session.ts` re-exports `loadNoteGuard`, so the daemon and
`noteGuard.lazy.test.ts` import it from where they did. The daemon's way in is
the part, `session.notes.addNote` (`daemon/agentOps.ts`), so
`DocumentPane.contextMenu.test.tsx` replaces `daemon.session.notes.addNote` to
see every call.

Where S7 left the write-up's map, by dependency direction:

- **Hooks from S5 and S6, now parts.** `readIndex` took `activeText`, `mainOf`,
  `findDoc` and `docOrDie`, `linkResolve` took `docOrDie`, and `linkReports`
  took `findDoc` and `versionOrDie`, as hooks on the facade; all three now take
  `documents` (tier 3) directly, and `linkReports`' hooks object went. The link
  check took `movedFrom` and `movedTarget` as hooks; it now takes `follow` (tier
  3), and its hooks object went. `sidecars` (tier 2) still reaches `activeText`
  as a hook, since `documents` is above it. So the facade's members are no
  longer points of interception for these parts: replacing `findDoc` on a
  session no longer redirects the link reads. Nothing in the repo did so; the
  only members tests replace are `addNote` and `persist`, both still reached
  through the facade.
- **Rehomed with `documents`**: `activeText` (filed under notes), `isDirty`
  (under trash), `jsonProblemOf` and `refuseInvalidJson` (under save), as the
  map says; `adoptActive`, `writeActive` and `preserveOutside`, which the map
  lists under `writes` and S3 left waiting on `documents` (they write
  `activeHash` and `lastActiveText` and call `takeVersion`); and the unlisted
  `itemName` and `bundleTitleAt`, which sat beside them.
- **Reached as hooks**: `follow.movedTarget` asks `linkResolve.resolveFrom`
  (tier 4) whether a moved target lands, and `followMove` calls the context's
  `rescan`, `refreshListedContents` and `relink`, still on the facade. `saving`
  calls the watcher's `onFileEvent` (`reconcile`, tier 4, not built; S9 built
  it, and `saving` takes it directly) and the context's `rescanAround` and
  `relink`.
- **Taken directly**: `notes.replyToNote` called the facade's `addMessage`, a
  delegate to the chat; it now calls `chats.addMessage` (tier 2).
- **Nothing task-related was left**: the verbs moved at S4, and `restore`'s pass
  over the daemon's own tasks stays with `restore` (see "The chat and the
  tasks").

### The tree: the context and the workspace (tier 2, built at S8)

The facade builds `workspace` after the chat, and `context` after the other tier
2 parts it takes, before `placing` and everything that now takes it:

```ts
this.chats = new Chats(this.core, { persist });
this.workspacePart = new Workspace(this.core, this.places, { persist });
this.viewer = new Viewer(this.core);
this.media = new Media(this.core, this.places);
this.sidecars = new Sidecars(this.core, this.places, { activeText });
this.contextPart = new Context(
  this.core,
  this.places,
  this.viewer,
  this.media,
  this.sidecars,
  this.workspacePart,
  { persist, closeImage }
);
this.placing = new Placing(this.core, this.places, this.contextPart);
this.documents = new Documents(/* … */);
this.follow = new Follow(
  this.core,
  this.places,
  this.viewer,
  this.contextPart,
  {
    resolveFrom,
  }
);
// …
this.saving = new Saving(
  this.core,
  this.places,
  this.writes,
  this.viewer,
  this.documents,
  this.contextPart,
  { persist, onFileEvent } // S9: onFileEvent went; it takes `reconcile`
);
// …
this.readIndex = new ReadIndex(
  this.core,
  this.places,
  this.documents,
  this.contextPart
);
```

| Part           | Tier | Owns                                                                                                                                                                                                                                                      |
| -------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context.ts`   | 2    | `addContext`, `removeContext`, `restoreContext`, `rescan`, `rescanAround`, `relink`, `refreshListed`, `refreshListedContents`, `listedBundleHolding`, `shownAt`, `watchRoots`; the scan filter, ours: `scanGuard`, `scanSkip`, `filteredOut`, `refilter`. |
| `workspace.ts` | 2    | Ours (Story Studio keeps these in `projectMeta`): `setWorkspace` (refused for an app with no home workspace), `workspaceOverlap`, `overlapToSay` (`m.overlapSaid`), `setAppHome`, `appSlot`, `updateApp`.                                                 |

Both moved verbatim: the only changes are `this.` to the part, the hook or the
core (`this.hasHome`, `this.workspace`, `this.app` and `this.docsDir` became the
core's, which the facade's getters read), and dropping `private` from the
members the facade or another part still calls. Their public members keep
one-line delegates with their comments; the facade's own calls, `restore`'s
included, go to the parts. The facade fields are `contextPart` and
`workspacePart`, since `context` and `workspace` are public getters. Both write
the record through the facade's `persist` hook, and the context puts away an
image it no longer shows through the facade's `closeImage` (the viewer's
transition, then `persist`), as `removeContext` and `refilter` did.

**`relink` and the rescans keep their order.** Every call of `relink`, `rescan`,
`rescanAround`, `refreshListed` and `refreshListedContents` is the same call in
the same place: 23 methods call them, and each one's sequence of those calls
(with `persist` and `closeImage` between them) is the same before and after, in
the facade and in the parts.

Where S8 left the write-up's map, by dependency direction:

- **Within tier 2, one way.** `context` takes `viewer` (`closeOrphaned`),
  `media` (`imageNodeAt`), `sidecars` (`sidecarFileOf`, for the description that
  comes with a loose image) and `workspace` (the app's slot, which `scanSkip`
  hands the app's filter). `placing` takes `context`. Nothing in tier 2 takes
  `placing`, and `workspace` takes no other tier 2 part.
- **Hooks from S6 and S7, now the part.** `placing` took `listedBundleHolding`,
  `rescan`, `refreshListed`, the scan filter and `relink`, `follow` took
  `rescan`, `refreshListedContents` and `relink`, `saving` took `rescanAround`
  and `relink`, and `readIndex` took `filteredOut`, all as hooks on the facade;
  each now takes `context`, and the hooks objects of `placing` and `readIndex`
  went. Nothing in `src`, the tests or the plugins replaces any of these on a
  session (all but `rescan` were private), so no interception was lost. `follow`
  keeps its `resolveFrom` hook (tier 4), `saving` its `persist` and
  `onFileEvent` (`reconcile`, not built; since S9 `saving` takes it directly).
- **Rehomed with `context`**: `refreshListedContents` and `listedBundleHolding`,
  unlisted, which sat under structure and which `followMove`, `rescanAround` and
  `adoptNew` call.
- **Left with `restore` in the facade**: `settleOwnPlaceSets` (the restore's
  pass that drops or narrows a set among the app's own places) and
  `keepDroppedWorkspace` (a no-home restore's old workspace folder, added as a
  set unpersisted), as `restore`'s pass over the daemon's tasks stayed with it.
  `keepDroppedWorkspace` calls the context's scan filter and `relink`. So does
  `writeShown`, which waits in the facade (above) and asks `shownAt`.
- **Not yet the only writer of `m.context`.** Entries are still added, dropped
  or re-rooted outside `context`: by `placing.adoptNew`, `follow.followMove`,
  the two restore passes above, and the structure and set verbs still in the
  facade (`forgetPath`, `makeSet`, `unmakeSet`). They move at S10, where the
  write-up puts them (S10: `forgetPath` is `relinkOnMove`'s, `makeSet` and
  `unmakeSet` are `sets`').

### The watcher's question: reconcile (tier 4, built at S9)

The facade builds `reconcile` after `documents` and the context, and before
`saving`, which now takes it:

```ts
this.comparePart = new Compare(this.core, this.documents);
this.reconcile = new Reconcile(
  this.core,
  this.places,
  this.writes,
  this.viewer,
  this.documents,
  this.contextPart,
  { persist }
);
this.saving = new Saving(
  this.core,
  this.places,
  this.writes,
  this.viewer,
  this.documents,
  this.contextPart,
  this.reconcile,
  { persist }
);
```

| Part           | Tier | Owns                                                                                                                     |
| -------------- | ---- | ------------------------------------------------------------------------------------------------------------------------ |
| `reconcile.ts` | 4    | `onFileEvents`, `onFileEvent`, `shownBundleOf`, `markMissing`, `originalsUnder`, `refreshBundle`, `revert`, `forgetDoc`. |

It moved verbatim: the only changes are `this.` to the part, the hook or the
core (`this.isOwnWrite` became `writes.isOwnWrite`, `this.own` `core.own`,
`this.docsDir` `core.docsDir`, `this.display` `places.display`), and dropping
`private` from `markMissing`, which the facade's `rewriteLinks` still calls. Its
public members keep one-line delegates with their comments; the facade's own
calls (`rewriteLinks`' `markMissing` and `onFileEvent`) go to the part. It
writes the record through the facade's `persist` hook, so a test that replaces
`persist` on a session still sees every write. The daemon's side of the watcher
(the watches, the coalescing, asking again with `originalsUnder` a moment after
a gap) stays in `server.ts`, and calls the facade's delegates.

**Whose write was that, unchanged.** The ledger stays in `writes` (tier 1):
`reconcile` asks `isOwnWrite` of a version file before anything else, `own`s a
version it adopts or renumbers before the rename lands, and asks
`isOwnBundleEcho` after re-reading a bundle's row. An original is the daemon's
own when its hash is the one recorded (`originalHash`), as before. Every
`persist`, `rescanAround`, `refreshListed`, `rescan`, `relink`, `own`,
`isOwnWrite`, `writeActive` and `preserveOutside` call of the eight members is
the same call in the same place and order, and nothing in them branches on the
platform: the realpath match for a symlinked original and the quiet `null` for
an original that is unreadable for a moment are the same lines.

Where S9 left the write-up's map, by dependency direction:

- **The S7 hook, now the part.** `saving` took the facade's `onFileEvent` as a
  hook while `reconcile` was not built. Both are tier 4, and `reconcile` takes
  nothing that takes `saving`, so `saving` takes `reconcile` directly, one way
  within the tier as `linkResolve` takes `readIndex`; its hooks object keeps
  only `persist`. Nothing in `src`, the tests or the plugins replaces
  `onFileEvent` on a session, so no interception was lost.
- **Still in the facade, calling the part**: `rewriteLinks` (`relinkOnMove`,
  S10) marks a rewritten original gone, or classifies it, through
  `reconcile.markMissing` and `reconcile.onFileEvent`.
- **Rehomed beside the map**: none. `forgetDoc`, filed under reconcile though it
  is a verb, sat beside `closeDoc` and moved as the map says.

### The changes that span the tree (tiers 4 and 5, built at S10)

The facade builds the six parts last, after the link reports, lower before
higher, so each takes the parts it calls directly:

```ts
this.trash = new Trash(
  this.core,
  this.places,
  this.viewer,
  this.sidecars,
  this.contextPart,
  this.documents,
  { persist }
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
    persist,
    entryAfter: (path, world, entryOf) =>
      this.movePlanPart.entryAfter(path, world, entryOf),
  }
);
this.imageImport = new ImageImport(
  this.core,
  this.places,
  this.media,
  this.placing,
  this.contextPart,
  this.documents,
  this.trash,
  { persist }
);
this.movePlanPart = new MovePlanner(
  this.core,
  this.places,
  this.placing,
  this.sidecars,
  this.readIndex,
  this.linkResolve,
  this.relinkOnMove,
  this.imageImport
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
  { persist }
);
this.sets = new Sets(
  this.core,
  this.places,
  this.placing,
  this.follow,
  this.relinkOnMove,
  this.structure,
  { persist }
);
```

| Part              | Tier | Owns                                                                                                                                                                                                                                                                                                               |
| ----------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `trash.ts`        | 4    | `trashPreview`, `trashed`, `TRASH_COUNT_CAP`.                                                                                                                                                                                                                                                                      |
| `relinkOnMove.ts` | 5    | `pinLinks`, `planRelink`, `rebaseCopy`, `rewriteLinks`, `renameOrDie`, `removeCreated`, `forgetPath`.                                                                                                                                                                                                              |
| `imageImport.ts`  | 5    | `m.importedAs`; `describeImage`, `imageNameIn`, `rememberImportName`, `importImage`, `importImageIntoBundle`, `copyImageIntoBundle`, `importImageBeside`, `replaceTargetOrDie`, staging (`stageImage`, `placeStaged`, `unstage`), `unchangedOrDie`, `refuseLoneSidecar`, `carrySidecar`, and their private guards. |
| `movePlan.ts`     | 5    | `movePlan`, `planWorld`, `listedAfter`, `entryAfter`, `docsAfter`, `pinEdges`, `brokenEdges` (class `MovePlanner`, field `movePlanPart`; the pure planner is still the sibling `../movePlan.ts`).                                                                                                                  |
| `structure.ts`    | 5    | `createDoc`, `createFolder`, `createBundle`, `duplicate`, `move`, `rename`, `renameBundle`, `refuseBundleName`, `seedJson`, `importText`, `IMPORT_MAX_BYTES`.                                                                                                                                                      |
| `sets.ts`         | 5    | `makeSet`, `unmakeSet`, `addFolder`.                                                                                                                                                                                                                                                                               |

It moved verbatim, each member in its old order within its part: the only
changes are `this.` to the part, the hook or the core (`this.display` became
`places.display`, `this.isWorkspace` `places.isWorkspace`, `this.hasHome`,
`this.dir`, `this.workspace` and `this.sessionsRoot` the core's, a call to a
member another part now owns that part's), the two statics read as the part's
own (`Trash.TRASH_COUNT_CAP`, `Structure.IMPORT_MAX_BYTES`), `renameBundle`'s
return type named by `Structure["rename"]` (a part may not name the facade), and
`private` dropped from the ten members another part calls. The facade keeps both
statics, as it keeps `OWN_BUNDLE_ECHO_MS`
(`static readonly TRASH_COUNT_CAP = Trash.TRASH_COUNT_CAP`), and a one-line
delegate for each public member with its comment and signature. Every part that
writes does so through the facade's `persist` hook, so a test that replaces
`persist` on a session still sees every write; none of the moved code calls
`closeImage`.

**`move` and `rename` in their order.** Each call in `move`, `rename`,
`renameBundle`, `duplicate`, `makeSet`, `unmakeSet` and the image imports is the
same call in the same place: in `move`, the refusals, the sidecar's
`refuseExisting`, `pinLinks`, `pinEdges`, `renameOrDie`, `carrySidecar`, the two
`followMove`s, the two `adoptNew`s, `persist`, then `planRelink` and
`brokenEdges`; in `rename`, `pinLinks`, `renameOrDie`, `carrySidecar`, the two
`followMove`s, `seedJson`, `persist`, then `planRelink`. Only the receiver of a
call changed.

Where S10 left the write-up's map, by dependency direction:

- **`trash` in tier 4**, as on Story Studio's table and the write-up's tier 4
  table (its step row lists it with the tier 5 parts): it takes nothing above
  tier 3, and `imageImport` takes it for the image a replace sends to the Trash
  (`replaceTargetOrDie`).
- **Two tier 5 parts that call each other.** `movePlan` calls `pinLinks` and
  `planRelink`, and `planRelink` asks the plan's `entryAfter` for a path's entry
  in the world after a move. `movePlan` takes `relinkOnMove`, and `relinkOnMove`
  reaches `entryAfter` through a hook, as `linkResolve` reaches `relations`.
  `linkResolve`'s `docsAfter` hook (S5) now goes to the part.
- **The image's description with the images.** `refuseLoneSidecar` and
  `carrySidecar`, which `move`, `rename` and the move preview call, sat in the
  map's `imageImport` range and stayed with it, so `structure` and `movePlan`
  take `imageImport`; in `structure` they would have made `movePlan` and
  `structure` call each other. `unchangedOrDie` (undo's check that a made thing
  is unchanged, for a bundle or a copy as well as a description) is in the same
  range and moved with it.
- **Unlisted, with their callers**: `refuseBundleName` in `structure`, which
  `sets` takes for it; the image guards (`imageDestinationOrDie`,
  `imageBytesOrDie`, `bundleAssetsOrDie`, `imagesDirBeside`) in `imageImport`.
- **No test repointed.** No test reaches a moved private member; the only member
  a test replaces on a session is `persist`.

### The whole view, and the facade (tier 5, built at S11)

The facade builds `views` last, after `sets`:

```ts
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
  { imageView: () => this.imageView() }
);
```

| Part       | Tier | Owns                                                                                                                                                      |
| ---------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `views.ts` | 5    | `docView` (one document as the snapshot carries it), `doc`, `reportedFindings`, `checkup` and `view` (the session's half of the snapshot). It only reads. |

It moved verbatim, in its old order. The only changes are the receivers: a call
to a public verb went to the part behind it (`this.profileCheck()` to
`profiles.profileCheck()`, `this.linkCheck()` to `linkCheck.linkCheck()`,
`this.workspaceOverlap()` to `workspace.workspaceOverlap()`, `this.tasks()` to
`tasks.tasks()`, `this.display` to `places.display`), `this.dir` and
`this.workspace` to the core's, and `this.relationsPart` to `relations`. The
open image's view (`imageView`) stays with the images on the facade, so `views`
reaches it through a hook. Within tier 5, `views` takes `linkCheck`, one way.
The other members under the views banner (`search`, the link reports, the
profiles and the rest) were already one-line delegates, and went with the rest
at session-drop-delegates. `failAfterBind.ts` replaced `checkup` on the facade's
prototype; since the daemon calls `session.views.checkup`, it now replaces
`Views.prototype.checkup`, so the daemon still sees the planted failure.

**The parts are public, except the core and `writes`.** Every other part field
on the session is a public `readonly` field: `session.documents`,
`session.notes`, `session.views`, so daemon code can call the part directly. The
fields keep their names. `contextPart`, `workspacePart`, `movePlanPart`,
`comparePart`, `profilesPart`, `relationsPart`, `searchPart`, `linkCheckPart`
and `taskList` exist because the plain name was a public member when they were
named (`context`, `workspace`, `movePlan()`, …); of those, only the getters
`context` and `workspace` are still members of the session. `readonly` stops a
caller replacing a part, not changing what the part holds, so the two whose
contents carry the session's rules stay private: the core (`State`), whose `m`
is the manifest and whose `persist()` would skip the facade's `persist` hook,
and `writes`, the own-write record the watcher reads to tell our writes from
someone else's. The tests that need `core.m` cast past `private`
(`ownPlaces.test.ts`, `viewer.session.test.ts`). Story Studio keeps more private
(the core, `writes`, `viewer`, `placing`, the read index, search and others);
ours opens the rest because nothing in them lets a caller forge state another
part trusts. Ruled by Cole, 2026-11-27, at S11's review. The delegates stayed
while callers used them, and were then dropped
([session-drop-delegates](../items/session-drop-delegates/item.md)): callers
call the part.

**The facade's comments.** A comment on `session.ts` stays when it states a
contract or a reason the code cannot show, and is cut when it restates the
signature. A delegate keeps a one-line summary and a `{@link}` to the part's
method, which carries the full text:

```ts
/** Save: the active version's text over the original, the only write to it ({@link Saving.save}). */
save(…) {
  return this.saving.save(slug, opts);
}
```

So a change to what a verb does is written once, on the part. What stays whole
on the facade: the tier comments on the fields, the lifecycle's reasons
(`create`, `restore` and their helpers), the members with bodies of their own
(`writeShown`, `openImage`, `imageView`), the section banners whose rules live
nowhere else (images, the sidecar, the Trash, structure's two rules), and the
doc comments inside a signature (`move`'s and `rename`'s options and results).
At S11, before each comment was shortened, its part's method was checked to
carry the same text. Two blocks that sat above the wrong member, on the facade
and in `documents.ts` (`findDoc`'s above `heldPaths`, `deleteVersion`'s above
`checkDeletable`), moved to the member they describe. Biome does not count the
lines inside a JSDoc block, so the trim took `wc -l` from 2,283 to 1,691 and
left Biome's count, 1,628, where the views move had put it.

Since session-drop-delegates the delegates to public parts, and their comments,
are gone. The facade keeps the lifecycle, the members that read the private core
or `writes`, and `openImage`, `closeImage`, `imageView` and `writeShown`, with
the images banner above them; the banners whose members all left went with them,
since each part's header carries its rules (the Trash's and structure's
included). Biome counts `session.ts` at 762 lines, under the house limit, so its
override is gone.

```text
tier 5  linkCheck  linkReports  relinkOnMove  structure  imageImport  movePlan  sets  views
          │
tier 4  reconcile  saving  compare  notes  readIndex  linkResolve  profiles  relations  search  trash
          │
tier 3  documents  follow  tasks  images
          │
tier 2  context  placing  viewer  media  sidecars  chats  workspace
          │
tier 1  state  ←  places  ←  writes
          │
tier 0  errors  names  paths  facts  types  manifest   (and the existing pure siblings:
                                                       links.ts, tree.ts, movePlan.ts, …)
```

## The rules

- **A part imports only parts in lower tiers**, or in its own tier where the
  call graph already goes one way (within tier 1, `writes` and `places` take
  `state`, and `writes` takes `places`; within tier 4, `linkResolve`, `profiles`
  and `search` take `readIndex`, and `relations` takes `readIndex`,
  `linkResolve` and `profiles`; within tier 2, `context` takes `viewer`,
  `media`, `sidecars` and `workspace`, and `placing` takes `context`; within
  tier 5, `movePlan` takes `relinkOnMove` and `imageImport`, `structure` takes
  those three, `sets` takes `relinkOnMove` and `structure`, and `views` takes
  `linkCheck`; the other one-way edges within a tier are recorded here as each
  step finds them).
- **Tiers 0 and 1 import no part above them.** Tier 0 imports no part outside
  tier 0.
- **Nothing in `session/` imports the facade (`session.ts`) or `server.ts`**, or
  anything that opens a socket or a watcher.
- **A lower part that needs a higher one exposes a hook** instead of importing
  upward (Story Studio needed two: `state.persist` asks the chats what to add to
  the record, and `context.removeContext` tells the viewer an entry went).
- **A part takes what it needs in its constructor**, as an object of functions
  built in the facade (`{ docOrDie: (s) => this.docOrDie(s), … }`), never the
  facade itself. So parts can move in any order: while `docOrDie` is still a
  private method of the facade, the facade supplies it; once `documents` is
  lifted, `documents` does.
- **Pure logic goes in a sibling module of `workspace/`**, not in a part.

The playbook that applies these when adding behaviour or splitting a file is
[Splitting an oversized module](../playbooks/splitting-a-module-playbook.md).

## How it is checked

- **`tests/architecture/session-tiers.test.ts`** holds every part's tier, from
  the tables above. It fails on an import cycle among the parts, an import from
  a higher tier, a tier 0 or 1 file importing a part above it, any import of the
  facade or `server.ts`, and a file in `session/` that has no tier. It also
  follows a part's run-time imports of sibling modules through the kit's source,
  since several (`tasks.ts`, the `index.ts` barrel and others) import the facade
  today: a part that reaches it that way fails too. Type-only imports are not
  followed. It is strict from the start: every part in its table must be a file
  in `session/`, as every file there must have a tier. Its tables are empty
  until S2 (and D1 for the daemon); a change that adds a part gives it a tier in
  the test and here, and one that removes a part takes its row out of both, in
  the same change. Story Studio's also refuses an import of the kit by its
  package name; ours has none, so the port leaves that rule out.
- **The size limit**: Biome's `style/noExcessiveLinesPerFile` in `biome.json`,
  at 1,200 lines for every source file under `src/` (test files left out), as an
  error. Biome counts code, line comments and blank lines between tokens, but
  not the lines inside a JSDoc block comment or a template literal, nor anything
  after the last token, so a file's decisions written in JSDoc do not push it
  over. The 15 files over it on 2026-11-24 each have their own override at their
  Biome count, which the step splitting the file lowers, and removes once the
  file is under 1,200. `session.ts` was frozen at 7,848, S2 lowered it to 7,210,
  S3 to 6,768, S4 to 6,700, S5 to 4,649, S6 to 4,462, S7 to 3,671, S8 to 3,386,
  S9 to 3,189, S10 to 1,690, S11 to 1,628 and D9 to 1,468 (still over 1,200
  while the delegates with callers stay); `server.ts` was frozen at 4,876, D1
  lowered it to 4,367, D2 to 4,216, D3 to 3,918, D4 to 3,641, D5 to 3,361, D6 to
  3,095 and D7 to 2,482, and D9 removed it (861, under the limit).
- **The start path** (`src/kit/workspace/noteGuard.lazy.test.ts`, ours): the CLI
  entry loads neither `session.ts` nor `server.ts`, nor micromark or mdast; the
  daemon entry loads no `document/projection` or mdast until `loadNoteGuard`
  runs; and the daemon's third-party packages at start are exactly 28 (`yaml`,
  micromark and its family). The split adds modules of our own on purpose, so it
  counts packages, not modules.
- **The gate typechecks every move**, through
  `grimoire/type-check-ward.test.ts`. Story Studio also kept a temporary
  snapshot of the facade's public members (`session.members.test.ts`) while
  callers still used it; we have not ported it.

## The daemon's parts, by tier

`server.ts` (`createWorkspaceDaemon` and its `boot()`) is split the same way,
into `src/kit/workspace/daemon/`, in the D steps (D1 to D7 and D9; there is no
D8, since we have no auto mode or projects). A daemon part is a closure, not a
class: its module exports a `create…` function that takes what it needs (`n`)
and returns its functions and reads. Its state lives inside it as `let`s and
maps, so only its own functions change it. `boot()` builds each part where its
code ran before the split, or earlier when building it makes no call and arms no
timer (D3's three parts, below), so boot runs in the order it always did; that
is not tier order. A need built before the part is handed to it as a value; one
built after it is handed as an arrow (`viewState: () => views.viewState()`, the
kernel's need of the views), which is read only when called.

| Tier | Modules (tier 0 built at D1, tier 1 at D2, tier 2 at D3 and D4, tier 3 at D5, tier 4 at D6 and D7, tier 5 at D9) | Story Studio's, not ours                                   |
| ---- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 0    | `types`, `rules`, `landings`                                                                                     | `askStudio`, `navFacts`, `vocabularyVersions`, `verbChain` |
| 1    | `core` (the kernel), `views`                                                                                     |                                                            |
| 2    | `prefs`, `presence`, `messages`, `watching`                                                                      |                                                            |
| 3    | `saving`, `trash`, `picker`                                                                                      | `asks`, `libraryLinks`                                     |
| 4    | `imagesIn`, `structure`, `linkFollow`, `appWork`                                                                 | `adding` (ours is one function), `auto`, `projects`        |
| 5    | `surfaceOps/documents`, `surfaceOps/chats`, `surfaceOps/tree`, `surfaceOps`, `agentOps`, `http`                  |                                                            |

What each module owns is in the write-up's
[module map for server.ts](../items/kit-split-oversized-modules/write-up.md#the-proposed-module-map-serverts).
`server.ts` keeps the shell: `createWorkspaceDaemon`, the lock, `boot()`
building the parts and `ctx` (with `replyRaw`, `docName`, `refuseMissingDir` and
`activeOf`, which parts on both sides take), the pointer, the restore report,
the attention timer, `close` and `runWorkspaceDaemon`.

**D1 built tier 0**: `types.ts`, `rules.ts` and `landings.ts`, the module-level
code of `server.ts` moved as it was. They hold no daemon state and import no
other daemon module; `rules.ts` and `landings.ts` take `SessionError` (and
`GoneError`) from `session/errors.ts`. `server.ts` imports them and re-exports
every name it exported before, so no import outside the file changed. Where D1
left the write-up's map:

- **`rules.ts` also holds what the map did not name**: `ImageTakenError` (beside
  `SessionLockedError`), `PartialUndo` and `QUIET`. The "refusal sentences" are
  `messageOf`, `findingsKey` and `historyRefusal`.
- **`SURFACE_OPS` and `CLIENT_OPS` were consts inside `boot()`**, with the
  typecheck that every client op is listed. They are literals only, so they
  moved to module level in `rules.ts`, as the map has them.
- **`anchorSurfacePaths` is in `landings.ts`**, beside `surfacePath`, the one
  function it calls.
- `MessageAboutOnTail`'s re-export (a type from `protocol.ts`) stays in
  `server.ts`, where callers import it.

**D2 built tier 1**: `core.ts` (the kernel) and `views.ts`, the first closure
parts, moved line for line out of `boot()`.

- **`core`** owns the sockets and their surface ids, the event log, the SSE
  clients, `touch` and the last activity, `send`, `emit`, whether the daemon is
  closed, `broadcastState`, and the edit timer that throttles the broadcast
  while typing (`scheduleEditBroadcast`, 250 ms). It also owns `presenceShown`,
  what the last state frame said of the agent, since `broadcastState` sets it;
  the agent's tails and grace stayed in `boot()` until D3 built `presence`.
  `boot()` hands it the views' `viewState` and `sendState` as arrows, and since
  D3 presence's `agentListening` as one too.
- **`views`** owns the snapshot (`viewState`), the app's view as each connection
  was last sent it (`viewSent`) with `sendState`, `refreshAppView`, `line`,
  `announce` and `revealPath`. `docName` and `refuseMissingDir`, which sat among
  them, stay in `server.ts`.
- **Where `boot()` builds them.** The kernel is built where the channels were,
  after the presence `let`s (which touch none of its state and arm nothing); the
  views where the snapshot was, after the task engine. The kernel's two side
  effects at construction, the log's epoch and the first `lastActivity`, keep
  their order, and nothing broadcasts before the views exist (the task engine's
  constructor calls none of its hooks). `boot()` destructures the parts'
  functions, so the code around them reads as before; what read the kernel's
  `let`s goes through its reads and marks (`core.closed()`, `core.markClosed()`,
  `core.presenceShown()`, `core.lastActivity()`), and `close` clears the edit
  timer with `core.stop()` where it did.
- **Handed out, as the wire needs them**: the event log and the SSE clients'
  set, which `sseResponse` registers clients on and `drainAndStop` closes. The
  sockets are handed out read-only (`core.sockets()`); a page joins and leaves
  through `addSocket` and `dropSocket`. `refreshAppView` marks presence shown
  through `core.markPresenceShown()`.
- **The session calls** in `views` go through the parts: `session.views`,
  `session.notes`, `session.chats` and `session.places`. `session.hasHome` and
  `session.workspace` stay on the facade, since their delegates read the
  session's private core. The kernel makes no session calls.
- The disk-write ward's counted `Bun.spawn` for the reveal moved with it, to
  `daemon/views.ts`.

**D3 built tier 2, but `watching`**: `prefs.ts`, `presence.ts` and
`messages.ts`, moved line for line out of `boot()`.

- **`prefs`** owns `readPrefs`, `setPrefs` and their limits (`PREF_KEY`,
  `PREF_VALUE_MAX`, `PREF_KEYS_MAX`). The file's path (`prefsFile`) stays a
  const in `boot()`, which hands it over: `image.import.settings` names it too.
- **`presence`** owns the held selection (`screen`, `heldSelection`, and
  `select`, which the page's `select` op calls), the agent's tails and grace
  (`agentListening`, `presenceMaybeChanged`, `holdAgent`, `agentTailOpened`,
  `agentTailClosed`, and `agentGraceMs()` for the `/cmd` hold). Its `stop()`
  clears the grace timer, called in `close` straight after `core.stop()`, where
  the timer was cleared before.
- **`messages`** owns the snooze and the nudges, read and set through
  `acknowledgedUntil()`, `snooze`, `nudged` and `nudge`, and `refsFor`,
  `subjectPaths`, `aboutFor`, `viaOf`, `saveWakes` (with `toldOfProposal`) and
  `pickReplyHint`. The views take `messages.acknowledgedUntil` as their getter.
  `withAppAbout`, which sat among them, stays in `server.ts`: it reads `ctx`.
- **Where `boot()` builds them**: right after the kernel, presence, prefs, then
  messages, each taking the kernel (or nothing above tier 0) one way. The kernel
  reads `agentListening` through an arrow. Their code ran before the kernel (the
  selection, prefs and snooze `let`s) or long after it (the handlers); building
  them makes no calls and arms no timer, as declaring those `let`s did not, and
  nothing calls them before the views exist. `messages` takes `activeOf`,
  defined later in `boot()`, as an arrow.
- **The session calls** go through the parts: `session.documents`,
  `session.linkResolve`, `session.views` and `session.taskList`.
  `session.openDocSlug` and `session.openImagePath` stay on the facade, since
  their getters read the session's private core. `prefs` makes no session calls.
- Two wards were repointed. The disk-write ward's counted `writeFileAtomic` (the
  prefs file) moved to `daemon/prefs.ts`. The daemon lifecycle ward reads the
  kit daemon as `server.ts` and `daemon/*.ts`, since its pointer-writer clause
  matched that same prefs write.

**D4 built `watching`**, the last of tier 2: `watching.ts`, moved line for line
out of `boot()`.

- **`watching`** owns the watchers, the paths waiting for their settle
  (`pending`, `WATCH_SETTLE_MS`) and their missing rechecks
  (`MISSING_RECHECK_MS`), the context cue with its settle and cap
  (`cueContextChanged`), the resync (`resyncSoon`), `syncWatchers`,
  `pruneImageThumbs`, and what a change from outside is said as:
  `handleFileEvent`, `announceOutside` and `tellInvalidJson`. It takes the
  kernel, `session`, `opts` (for `watch`, read on each sync), `app`, the views'
  `refreshAppView`, `line` and `announce`, and `docName`, which stays in
  `server.ts` (many other lines there name a document). `activeOf`, which sat
  among them, stays too: `messages` reads it.
- **Where `boot()` builds it**: where its code ran, right after `ctx`. Every
  need is built before it, so none is an arrow; building it makes no call and
  arms no timer or watcher, as the consts and `let`s it replaces did not. The
  watchers are armed by `syncWatchers()` where they were, so the order of the
  settles, the rechecks and the resync is the order it was.
- **Its `stop()`** closes the watchers, then clears the paths waiting, the
  rechecks, the context cue and the resync, in that order, called in `close`
  where they were: after `core.stop()`, `presence.stop()` and the image
  arrivals, before `pruneImageThumbs()`. One departure from the shape the other
  parts have: a boot that fails after binding closes the watchers
  (`unwindBoot`), so the part also returns `closeWatchers()`, which that unwind
  calls where it closed them. Story Studio's server has no such unwind.
- **The session calls** go through the parts: `session.contextPart`,
  `session.places`, `session.documents`, `session.media`, `session.reconcile`
  and `session.views`. `session.docsDir` stays on the facade, since its getter
  reads the session's private core; `session.dir` is the session's own field,
  not a delegate.
- No ward was repointed: the moved code makes no counted disk write.

**D5 built tier 3**: `saving.ts`, `trash.ts` and `picker.ts`, moved line for
line out of `boot()`. None of them owns a timer, so `close` is unchanged.

- **`saving`** owns the recent switches (`switches`, `recordSwitch`,
  `switchLeaving`) and `activate`; deleting a version (`slugOf`,
  `mayDeleteVersion`, `afterDelete`); and the human's text reaching a version:
  the newest edit each surface sent (`editTaken`, stamped through
  `markEditTaken(ws, rid)` where the socket handler set it), `relayEdit`,
  `editActive` and `editLeft`. It takes the kernel, `opts` (`hooks`,
  `appState`), `ctx`, the views' `announce`, watching's `announceOutside` and
  `docName`, with `forgetRewrite` (built later) as an arrow. Story Studio's
  `saving` holds autosave, which ours has not; its `editActive`, `editLeft` and
  the deleting live in its `auto`, and it has no `relayEdit`.
- **`trash`** owns the Trash function (`trashFn`), the one-at-a-time flag, the
  human's delete (`trashForHuman`) and an undo's (`trashMade`). The flag is read
  and set through `trashing()`, `markTrashing()` and `markTrashDone()`, which
  the images' replace and the app act's undo call where they read and set it. It
  takes the session, `opts.trash`, `platform`, the views' `announce` and
  watching's `syncWatchers`, with `placeOf` (built later) as an arrow.
- **`picker`** owns `pickerOpen`, `nativePick`, `pickGuarded`, `isDirectory` and
  `openPicker`. It takes the kernel (`touch`), the session, `opts.pick`, `app`,
  `platform`, `zenity` and `addPaths`, with `replyRaw` (built later) as an
  arrow. **Departure from the write-up's map**: `zenity` and `hasPicker` stay in
  `boot()`, since the views, built long before, read `hasPicker`; `zenity` is
  handed in, and `Bun.which` runs where it did. `answerSame`, which sat between
  the picker's halves, stays in `server.ts`.
- **Where `boot()` builds them**, each where the first of its code ran: `trash`
  where the Trash function was chosen, after watching and `activeOf`
  (`underTest()` and `systemTrash(platform)` run there as before, and it makes
  no other call); `saving` where the switches were kept, after `addPaths`;
  `picker` where its header and `pickGuarded` were, before `answerSame`. The
  rest of each part's code (`trashMade`, the deleting and the edit relay,
  `openPicker`) moved up with it: building it makes no call and arms no timer,
  and nothing calls it before the surface's messages.
- **The session calls** go through the parts: `session.documents`,
  `session.views`, `session.chats`, `session.places` and `session.trash`.
  `session.openDocSlug` (in `slugOf`) stays on the facade, since its getter
  reads the session's private core.
- The disk-write ward's counted `Bun.spawn` for the native picker moved to
  `daemon/picker.ts`. No test replaces or counts a facade member these parts
  call, so no blind test was repointed; faults planted in the new files (the
  relay's call, the `editSeen` stamp, `editLeft`'s call and chat line, the
  human's trash) each failed the DoD tests, and the picker's add failed
  `server.test.ts`'s native-picker tests (`picker.test.ts` covers only the pure
  `picker.ts`).

**D6 built `imagesIn`**, the first of tier 4: `imagesIn.ts`, moved line for line
out of `boot()`.

- **`imagesIn`** owns the images coming in: `decodesOrDie`, `incoming` with
  `lastImport` (the last result kept a little while, so the same bytes are not
  encoded twice), what is said of how an image came (`metaOf`, `howItCame`,
  `noteOf`, `toldOf`), the human's drop (`imageIn`, whose replace keeps the
  Trash's one-at-a-time rule through `trash.trashing()`, `markTrashing()` and
  `markTrashDone()`), a board's image (`imageIntoBundle`) and an editor's
  (`imageBeside`), with the arrivals map, `tellArrival` and their settle timers;
  and the shared act `addPaths`. It takes the kernel (`emit`, `broadcastState`,
  `closed`), the session, `opts` (`imageArrivalMs`), the context's undo
  `history`, the views' `announce`, the prefs' `readPrefs`, watching's
  `syncWatchers` and the Trash (`trashFn` and the flag). Story Studio's
  `imagesIn` also holds `copyIn`, which ours has not; its `addPaths` is in
  `adding`, a part we do not have, so ours sits here, as the write-up's map has
  it.
- **Where `boot()` builds it**: where its code ran, right after the Trash and
  before `saving`. Every need is built before it, so none is an arrow; building
  it makes no call and arms no timer. `addPaths` reaches the picker (built
  later) and the surface's and the agent's `add` from the part's destructure:
  the same function as before, at every call.
- **Its timers**: one settle timer per document with arrivals, armed in
  `imageBeside` as each image arrives (`opts.imageArrivalMs`, else
  `IMAGE_ARRIVAL_SETTLE_MS`) and re-armed by the next. Its `stop()` clears them
  and drops the arrivals, called in `close` where they were cleared: after
  `presence.stop()`, before `watching.stop()`. A failed boot's unwind never
  cleared them, and still does not.
- **The session calls** go through the parts: `session.imageImport`,
  `session.places`, `session.sidecars` and `session.contextPart`. None needs the
  session's private core, so none stays on the facade.
- No ward was repointed: the moved code makes no counted disk write (the
  session's image import writes the files). No test replaces or counts a facade
  member it calls, so no blind test was repointed; faults planted in the new
  file (the arrival's fact, the drop's import, `addPaths`' add) each failed the
  DoD tests, or `server.test.ts`'s native-picker tests for `addPaths`. Faults in
  the settle timer, `stop()` and the replace's Trash flag fail no test (filed as
  `images-in-test-gaps`).

**D7 built `structure`, `linkFollow` and `appWork`**, the rest of the daemon's
tier 4: `structure.ts`, `linkFollow.ts` and `appWork.ts`, moved line for line
out of `boot()`. None of them owns a timer, so `close` is unchanged.

- **`structure`** owns one structure change from either party (`structure`:
  create, add a folder, make a set, duplicate, move, rename, import, set the
  workspace) and how an act names what it acted on (`isBundleRoot`, `nameOf`,
  `named`, `placeOf`, `renamedNames`), with `set.make`'s own way back
  (`setMakeInverse`). It takes the kernel (`send`, `broadcastState`), the
  session, `opts` (`hooks.followMove`), `app`, `ctx`, the context's undo
  `history`, the views' `announce` and watching's `syncWatchers`.
- **`linkFollow`** owns the relink offer (`relinkOffer`, read by the pages as
  `relinkView`, ended by `clearRelinkOffer()` and made by `setRelinkOffer()`),
  the words and facts for links broken and rewritten (`plural`, `brokenText`,
  `wikiNote`, `brokenFact`, `linksDone`, `linksFactOf`), rewriting them
  (`linkEditsOf`, `applyLinkEdits`, `carriesLinks`, `carryLinks`), the editor
  following a rewrite it had not seen (`followRewrite`, `followedEdit`,
  `forgetRewrite`, with `textRev` and the follow map), `relink`, and undo and
  redo's `applyInverse` with what they say of links (`linkNote()`,
  `clearLinkNote()`), what a redo broke again (`redoBrokeNow()`,
  `clearRedoBroke()`, `noteRedoBroke`) and the app's follow (`runFollow`). It
  takes the kernel, the session, `opts` (`hooks.rewriteHeld`), `app`, `ctx`,
  `history`, the views' `announce`, watching's `handleFileEvent`, the Trash
  (`trashMade`, `trashing()`) and structure's `isBundleRoot`, `nameOf` and
  `renamedNames`.
- **`appWork`** owns `pushAppAct`, an app's act onto the history
  (`ctx.history.push`). It takes the kernel's `broadcastState`, the session and
  `history`.
- **Where `boot()` builds them**, each where its code ran: `appWork` where
  `pushAppAct` was, before `ctx`; `structure` after `saving`; `linkFollow`
  straight after it, before the picker. Every other need is built before its
  part, so is a value. **The arrow between them**: `structure` and `linkFollow`
  call each other, and `structure`'s code ran first, so it is built first and
  takes the thirteen `linkFollow` functions it calls as arrows
  (`clearRelinkOffer: () => linkFollow.clearRelinkOffer()`, and so on), read
  only when `structure` or `setMakeInverse`'s redo runs; `linkFollow` takes
  `structure`'s names as values. Inside `structure` the move, the app's follow,
  the planned inverse, the offer or the rewrite, and `history.did` run in the
  order they did.
- **What moved position**: the relink offer's `let` and `relinkView` sat at the
  top of `boot()`, before the kernel, for the views to read. They are
  `linkFollow`'s state, so they moved with it, and the views take
  `relinkView: () => linkFollow.relinkView()` as an arrow. Declaring them made
  no call, and nothing reads the snapshot before `linkFollow` is built.
- **State is not handed out**: what wrote the offer, `linkNote` or `redoBroke`
  (`structure`, and the surface's undo, redo and `relink.leave`) calls
  `linkFollow`'s functions at the line that wrote it, and the undo and redo
  lines read `linkNote()`.
- **Free names**: every moved name resolves to the binding it had in `boot()`.
  `history` is handed in, as Story Studio's D7 learned (in a module it is the
  DOM's). A type-checker scan of each new file's free identifiers finds only the
  ES library's types and `performance`, a global in `server.ts` too.
- **Departures from Story Studio's map**: ours has no `@studio` guard, nested
  walks, `structureAsking`, thumbnails, `followMerge`, re-rooted offers or
  piecewise undo, so the parts are smaller (322, 567 and 64 lines against their
  716, 1,211 and 490). Their `appWork` also holds the app's words and the
  agent's image work; ours is `pushAppAct` alone. Their `structure` hands
  `linkFollow` a whole move's fixes (`acceptFixes`); ours calls the rewriting
  functions one by one, as `boot()` did, so it takes more arrows. The part and
  its function are both `structure`, so the surface's and the agent's dispatch
  call `structure.structure(…)`, as theirs call `structure.structureAsking(…)`.
- **The session calls** go through the parts: `session.structure`,
  `session.sets`, `session.workspacePart`, `session.places`,
  `session.documents`, `session.relinkOnMove`, `session.imageImport` and
  `session.views`. `session.context` (in `folder.create`) stays on the facade,
  since its getter reads the session's private core.
- No ward was repointed: the moved code makes no counted disk write (the
  session's parts write the files). No test replaces or counts a facade member
  these parts call, so no blind test was repointed. One test was repointed:
  `events.test.ts`'s check that every emitted `fact` is a system fact read
  `server.ts` alone, and counts structure's `fact: op.op` once; it now reads
  `server.ts` and every `daemon/` part, so it also sees the facts D4 to D6 moved
  out, which it had stopped checking (all are listed). Faults planted in the new
  files (the offer not made, the rebase skipped, the undo's link note dropped,
  structure's `brokenText` arrow, the redo's fresh offer) each failed the DoD
  tests; `pushAppAct`'s `history.did` dropped failed
  `history.app.server.test.ts`. Dropping `structure`'s `clearRelinkOffer()` or
  `clearRedoBroke()`'s body fails no test, though either is observable: an op
  that pushes no undo entry (such as `workspace.set`) after a move that broke
  links would leave the offer up, and a second redo that breaks nothing would
  offer the first one's links (filed as `link-follow-test-gaps`).

**D9 built tier 5, the dispatchers**, and left `server.ts` the shell:
`surfaceOps.ts` with its topic maps in `surfaceOps/` (`documents.ts`,
`chats.ts`, `tree.ts`), `agentOps.ts` and `http.ts`, moved out of `boot()`. None
owns a timer, so `close` is unchanged; it reads `http`'s `server`.

| Module                    | Lines (wc / Biome) | Owns                                                                                                                                                                                                                                                        |
| ------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `surfaceOps.ts`           | 94 / 86            | `handleClientOp`: the structure ops first, as before, then the op's handler by its name (`Object.hasOwn`, so `constructor` is not an op), then the unknown op's refusal with `CLIENT_OPS` and the app's verbs; `surfaceOpMap`, the three topic maps merged. |
| `surfaceOps/documents.ts` | 526 / 518          | `open`, `open.doc`, `image.close`, `link.open`, `edit`, `history.undo`, `history.redo`, `activate`, the versions, the notes, `save`, `revert`, `doc.close`, `read`, `diff`, `merge`, `reveal.version`, with `openForHuman` and `noteFacts`.                 |
| `surfaceOps/chats.ts`     | 216 / 202          | `say` with `withAppAbout`, `select`, the human's tasks, `prefs.set`, `close`.                                                                                                                                                                               |
| `surfaceOps/tree.ts`      | 228 / 215          | `fs.list`, `fs.same` (`answerSame`), `context.add`, `context.remove`, `reveal`, `pick`, `trash` and its preview, `relink` and `relink.leave`, `search`, the link pickers and reports, `profile`.                                                            |
| `agentOps.ts`             | 652 / 638          | `callVerb`, `showForAgent` and `handleAgentCmd`, whole.                                                                                                                                                                                                     |
| `http.ts`                 | 441 / 432          | `beforeKitAct`, `refusal`, `eventsResponse`, and `Bun.serve` with its `fetch` and `websocket` handlers; it returns the server it bound.                                                                                                                     |

- **A switch became a map.** Each of the switch's 48 cases is its handler's
  body, token for token (a whitespace-blind comparison of every case and every
  moved block against the old file found each exactly once):
  `case "x": … return;` is `"x": (msg, ws, reply, rid) => { … return; }`. No
  case fell through. `say`'s third parameter is `_reply`, since its body
  declares its own `reply` (the hint). A handler that does not await is not
  `async`; a throw in one still rejects `handleClientOp`, which the WebSocket's
  handler answers as an error frame, as before. The handler's shape
  (`SurfaceHandler`, `SurfaceOpMap`, `PageSocket`) is in `types.ts`, as Story
  Studio's.
- **Where `boot()` builds them**, each where its code ran: `surfaceOps`,
  `agentOps` and `http` after the picker and `replyRaw`, in that order. Every
  need is built before them, so the only arrow is `resolveDone`
  (`createWorkspaceDaemon`'s, set before `boot()` runs). Building `http` binds
  the port, as the `Bun.serve` line did; the others make no call.
- **Free names**: a type-checker scan of each new file's free identifiers finds
  only the ES and DOM library's types (`Request`, `Response`, `URL` and
  `TextDecoder`, as in `server.ts`), `Bun` and `process`. `history` is handed
  in; planted dropped, it resolved to the DOM's and failed the typecheck.
- **Departures from Story Studio's map**: ours has no auto mode, projects, asks
  or `adding`, so the maps are smaller and `handleClientOp` answers only the
  structure ops first (theirs also a dropped document and Save As). `CLIENT_OPS`
  stays in `rules.ts` (theirs moved to `surfaceOps.ts`). The agent's commands
  stay one switch, with no agent map. `Bun.serve` is in `http.ts`, as the
  write-up's map has it, where theirs stays in `server.ts` and takes `http`'s
  `fetch` and `websocket`: the origin-guard ward reads the file that calls
  `Bun.serve`, and the guard must be in it. `server.ts` is 920 lines (Biome
  861), where theirs stopped at 1,274.
- **The session calls** go through the parts: `session.documents`,
  `session.views`, `session.notes`, `session.chats`, `session.comparePart`,
  `session.saving`, `session.reconcile`, `session.taskList`,
  `session.contextPart`, `session.places`, `session.linkResolve`,
  `session.linkReports`, `session.linkCheckPart`, `session.profilesPart`,
  `session.relationsPart`, `session.searchPart`, `session.trash`,
  `session.media` and `session.imageImport`. `openImage`, `closeImage` and
  `openDocSlug` stay on the facade, since they read or write the session's
  private core.
- **The delegates with no caller left are retired** (decision 5). Of the
  facade's 124 delegates (a member whose whole body forwards to a public part
  with the same arguments), the language service's references over `src/`,
  `grimoire/`, `tests/`, `plugins/` (not `dist/`), `scripts/` and `scaffold/`
  found 29 with none once the dispatchers called the parts: `isWorkspace`,
  `namedAsContext`, `heldPaths`, `itemName`, `bundleTitleAt`, `editLeft`,
  `checkDeletable`, `noteDoc`, `imageFile`, the sidecar four, `unchangedOrDie`,
  the image import's seven, `refreshBundle`, `rebaseCopy`, `docView`,
  `linkHeadings`, `droppedLinks`, `embeds`, `contextDocs` and `contextDocEach`.
  They went. The other 95 stay: 32 have a caller in source (the shell,
  `tasks.ts`, Scriptorium's wiki, and an app through `ctx.session`), 63 only in
  tests, which were not repointed. `session.ts` is 1,535 lines, Biome's count
  1,468, its override lowered to it.
- **Tests and wards.** `daemon/surfaceOps.test.ts` (new) holds the merged map's
  keys to `CLIENT_OPS` less the structure ops, with no op in two topics, and to
  the old switch's case labels; `CLIENT_OPS` unchanged; and an unknown op, or
  one named for `Object.prototype`, refused with the list, as the agent's
  unknown command is with its own. Planted, a renamed key, an op in two topics
  and a lookup without `Object.hasOwn` each failed it. The tier test lists the
  six and checks that its walk reads `daemon/`'s subfolders. The origin-guard
  ward reads `daemon/http.ts` where it read `server.ts` (the same nine servers);
  the daemon lifecycle ward reads `daemon/**/*.ts`. `DocumentPane.contextMenu`'s
  lone-CR test stubbed `daemon.session.addNote`, which the surface's `note.add`
  no longer calls, and failed; it stubs `daemon.session.notes.addNote`, and with
  `seen` planted out of `note.add` it fails again.

The rules. The import rules and strictness are checked by the second half of
`tests/architecture/session-tiers.test.ts` (`DAEMON_TIERS`, `daemonBreaks`); the
two marked _(review)_ are conventions that review enforces, not the test:

- **A daemon module imports only lower tiers**, or its own tier one way (`views`
  takes `core`), so there are no import cycles in `daemon/`.
- **The kernel imports no part**: `core.ts` imports only tier 0.
- **Nothing in `daemon/` imports `server.ts`**, directly or through a sibling
  module at run time. A part may import the session and its parts; **nothing in
  `session/` imports `daemon/`**.
- _(review)_ **A factory only stores what it is handed**: it calls no need while
  it is built, so a part built earlier may be handed an arrow to a later one.
- _(review)_ **State is never handed out.** A part returns functions and reads
  (`core.closed()`), never its `let` or its map. A write another part makes is a
  function of the owner's, and a part's timers are cleared by its `stop()`,
  called where `close` cleared them.
- **Strict from the start**: every file in `daemon/` has a tier, and every
  module in the table is a file. A module in a subfolder is named with it
  (`surfaceOps/tree`). A step that adds a part gives it a tier in the test and
  here, in the same change.

## Gotchas

What Story Studio's build hit, kept here because each will apply to ours. A step
that finds the same in our code records our instance under it.

- **Measure a file with Biome, not `wc -l`.** The limit is Biome's count
  (above), so `wc -l` overstates how close a file is. Run
  `bunx biome lint <file>`: when a file is over its limit, the message prints
  its count.
- **A spy on a module export works only where the export is defined.** Story
  Studio's `spyOn(sessionModule, "newSessionId")` kept `newSessionId` in
  `session.ts` when tier 0 moved out. Grep for `spyOn(` on the session module
  before moving a module-level name. Ours had none at S2: no test spies on an
  export of `session.ts`, so every tier 0 name moved.
- **Tier 0 parts must not import back across the tier in a cycle.** Where two
  pure parts need each other's helpers, keep the shared helper in the one lower
  in the chain (their `names` kept `entryAt` and `tilde` rather than importing
  `paths`). Ours does the same at S2: `copyName` in `names` uses `entryAt` and
  `tilde`, so both live in `names`, and `paths` imports `names` (`contentHash`
  for `treeHash`, `bundleNameAt` for the bundle refusals, `tilde` for the paths
  it shows), never the reverse.
- **A write the session makes is the daemon's own only if `writes` knows it.**
  `owned` is private to `writes`: a write that does not go through `writeOwned`
  is remembered with `writes.own(path, text)` before it lands, and a file the
  session removes is disowned. One that is not shows only as the watcher
  announcing the daemon's own write as foreign. Ours at S3: the facade's five
  other ledger writes (`adoptActive`, an edit's staged rename, a renumbered or
  adopted version file, a version the watcher saw land) call `writes.own`, a
  deleted version calls `writes.disown`, and the bundle echo check is
  `writes.isOwnBundleEcho`. Dropping the edit's `writes.own` fails two of
  `session.test.ts`'s self-write tests.
- **A test that reaches the core reaches the part.** Since S3 the record is
  `core.m`: `ownPlaces.test.ts` reads `core.m.docs`, the one test that reached
  `m`.
- **A part calls a facade member a test replaces through a hook.** Tests replace
  `persist` and other members on a session to count calls; a part that calls one
  of them takes it as a hook built in the facade
  (`persist: () => this.persist()`), never its own copy, so the count still sees
  it. Calls between parts go direct. Ours at S3: `manifest.test.ts` replaces
  `persist` on a session to count writes; no tier 1 part calls `persist`, and
  the facade's own calls still go through its `persist`, so the count moves.
  Ours at S4: `chats` and `tasks` call `persist` through the hook; with
  `core.persist` instead, that test's count of `transitionTask`'s write reads 0
  and fails. The daemon's parts, once callers move, call the session's parts
  directly, so a test that counts calls must spy on the part's method; the
  facade's delegate passes through it, so one spy on the part sees both.
- **A test that reaches a read-side cache reaches its part.** Ours at S5:
  `profiles.cost`, `profiles.session`, `relations.cost` and `relations.session`
  read `parsed` on `profileReader` and `relationsReader`, which were the
  session's; they now read them on `profilesPart` and `relationsPart`. Pointed
  at a dummy reader instead, all four fail (`parsed` reads 0), so the counters
  they read are the ones the session's passes move.
- **What is on screen has one writer.** Only the viewer writes `openDoc`,
  `openImage` and `docAside`. Its methods are not one rule applied everywhere (a
  Trash or a delete closes an open image without bringing back the document
  aside); keep each as it is unless a change means to alter what the human sees.
  Ours at S6: `closeImageInside` (Trash, delete) leaves `docAside` as it was, so
  a later `closeImage` still brings that document back; `viewer.session.test.ts`
  fails if it clears it, and the Close tests in `images.guards.test.ts` and
  `images.links.test.ts` fail if `closeImage` stops bringing it back.
- **The caches are pruned only after a pass that read every candidate**, in the
  order the facade pruned them, each by a method on the part that owns it. Ours
  at S5: every cache is one instance, held by one part (`linkCache`,
  `headingCache` and `resolvable` by `readIndex`, `profileReader` by `profiles`,
  `relationsReader` by `relations`). `linkCache` is pruned by
  `readIndex.pruneLinkCache` and cleared by `setLinkSlot`; the readers by their
  own `prune`. The link check still prunes `headingCache` with the loop it had,
  through `readIndex.headingCache`, since S5 moved code and added no method.
- **A dispatcher looks a handler up by the map's own key** (`Object.hasOwn`), so
  a frame named for `Object.prototype` (`constructor`, `toString`) is an unknown
  op, as it was to the switch; and the merged surface map holds `CLIENT_OPS`
  with no op in two topics (a spread merge would let a later map win silently).
- **The note guard stays lazy.** `loadNoteGuard` moves with the notes and keeps
  its `await import("../../document/projection.ts")` (one folder deeper than
  today's `../document/projection.ts`); `notes.ts` imports `NOT_PLACED` from
  `document/notPlaced.ts`, never from `projection.ts`, which re-exports it. The
  start-path test fails if the parser joins the daemon's start.

## Related Documentation

- [Splitting the kit's oversized modules](../items/kit-split-oversized-modules/write-up.md)
- [The kit split](../features/kit-split/feature.md)
- [Splitting an oversized module](../playbooks/splitting-a-module-playbook.md)
- [Spell backends](./spell-backend-architecture.md)
- Story Studio: `docs/architecture/workspace-session.md`,
  `tests/architecture/session-tiers.test.ts`,
  `docs/playbooks/implementing-a-branch-playbook.md` (rules 19 and 20)

---

## Revision History

- **2026-11-24**: Ported from Story Studio's page (develop `b2abead4`) at
  kit-split G1: the tiers and planned parts, ours that they don't have, the tier
  test with empty tables, the size limit and the start-path test, before any
  part is built.
- **2026-11-25**: S2 built tier 0 (`errors`, `names`, `paths`, `facts`, `types`,
  `manifest`); the tier test lists them, and `session.ts`'s override went from
  7,848 to 7,210.
- **2026-11-25**: S3 built tier 1 (`state`, `places`, `writes`): the core, how
  parts receive it, and where S3 left the write-up's map; the tier test lists
  them, and `session.ts`'s override went from 7,210 to 6,768.
- **2026-11-25**: S4 built `chats` (tier 2) and `tasks` (tier 3), both whole,
  each writing through a `persist` hook; the tier test lists them, and
  `session.ts`'s override went from 6,768 to 6,700.
- **2026-11-25**: S5 built the read side: `readIndex`, `linkResolve`,
  `profiles`, `relations`, `search` (tier 4), `linkCheck` and `linkReports`
  (tier 5); where it left the write-up's map; the read-side caches' owners; the
  tier test lists the parts, and `session.ts`'s override went from 6,700 to
  4,649.
- **2026-11-25**: S6 built `media`, `sidecars`, `placing` and `viewer` (tier 2):
  the viewer's nine transitions for the 17 writes, the S5 hooks that became
  parts, and where S6 left the write-up's map; the tier test lists them, and
  `session.ts`'s override went from 4,649 to 4,462.
- **2026-11-25**: S7 built `documents` and `follow` (tier 3) and `compare`,
  `saving` and `notes` (tier 4), the note guard still loaded lazily: the helpers
  rehomed with `documents`, the S5 and S6 hooks that became parts (`readIndex`,
  `linkResolve`, `linkReports`, the link check), the facade no longer a point of
  interception for them, and where S7 left the write-up's map; the tier test
  lists them, and `session.ts`'s override went from 4,462 to 3,671.
- **2026-11-25**: S8 built `workspace` and `context` (tier 2): what each owns,
  how the facade builds them, `relink` and the rescans in their order, the hooks
  from S6 and S7 that became the part (`placing`, `follow`, `saving`,
  `readIndex`), and where S8 left the write-up's map; the tier test lists them,
  and `session.ts`'s override went from 3,671 to 3,386.
- **2026-11-25**: D1 built the daemon's tier 0 (`types`, `rules`, `landings`)
  and where it left the write-up's map; `DAEMON_TIERS` lists them, and
  `server.ts`'s override went from 4,876 to 4,367.
- **2026-11-26**: S9 built `reconcile` (tier 4): what it owns, how the facade
  builds it, whose write was that in its order, `saving`'s `onFileEvent` hook
  that became the part, and where S9 left the write-up's map; the tier test
  lists it, and `session.ts`'s override went from 3,386 to 3,189.
- **2026-11-27**: S10 built `trash` (tier 4), `relinkOnMove`, `imageImport`,
  `movePlan`, `structure` and `sets` (tier 5): what each owns, how the facade
  builds them, `move` and `rename` in their order, the hook between the move
  plan and the relink, and where S10 left the write-up's map; the tier test
  lists them, and `session.ts`'s override went from 3,189 to 1,690.
- **2026-11-27**: S11 built `views` (tier 5) and made the parts public
  `readonly` fields, the core with them: what `views` owns, how the facade
  builds it, its `imageView` hook, and the rule for the facade's comments (a
  delegate keeps a one-line summary and a `{@link}` to the part). The tier test
  lists it, and `session.ts`'s override went from 1,690 to 1,628.
- **2026-11-27**: D2 built the daemon's tier 1, `core` (the kernel) and `views`:
  what each owns, where `boot()` builds them, what they hand out, and their
  session calls moved onto the parts; `DAEMON_TIERS` lists them, and
  `server.ts`'s override went from 4,367 to 4,216.
- **2026-11-27**: D3 built three of the daemon's tier 2, `prefs`, `presence` and
  `messages`: what each owns, where `boot()` builds them, the grace timer in
  `presence.stop()`, their session calls moved onto the parts, and the two wards
  repointed; `DAEMON_TIERS` lists them, and `server.ts`'s override went from
  4,216 to 3,918.
- **2026-11-28**: D5 built the daemon's tier 3, `saving`, `trash` and `picker`:
  what each owns, where `boot()` builds them, the Trash flag's reads and marks,
  `zenity` and `hasPicker` left in `boot()`, their session calls moved onto the
  parts, and the picker's ward entry repointed; `DAEMON_TIERS` lists them, and
  `server.ts`'s override went from 3,641 to 3,361.
- **2026-11-28**: D6 built `imagesIn`, the first of the daemon's tier 4: the
  images coming in, the arrivals with their settle timers and `addPaths`, where
  `boot()` builds it, its `stop()` in `close`, and its session calls moved onto
  the parts; `DAEMON_TIERS` lists it, and `server.ts`'s override went from 3,361
  to 3,095.
- **2026-11-28**: D7 built the rest of the daemon's tier 4, `structure`,
  `linkFollow` and `appWork`: what each owns, where `boot()` builds them, the
  arrows `structure` takes to `linkFollow`, the relink offer moved with its
  owner and the views' arrow to it, the free-name check, the departures from
  Story Studio's, and their session calls moved onto the parts; `DAEMON_TIERS`
  lists them, and `server.ts`'s override went from 3,095 to 2,482.
- **2026-11-28**: D9 built the daemon's tier 5, the dispatchers (`surfaceOps`
  with `surfaceOps/documents`, `chats` and `tree`, `agentOps`, `http`), and left
  `server.ts` the shell: what each owns, the switch become a map, where `boot()`
  builds them, the departures from Story Studio's, their session calls moved
  onto the parts, and the 29 delegates with no caller retired; `DAEMON_TIERS`
  lists them, `server.ts`'s override is removed, and `session.ts`'s went from
  1,628 to 1,468.
