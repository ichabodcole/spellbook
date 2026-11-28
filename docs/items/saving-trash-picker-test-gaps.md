---
type: item
title: Test the Trash's one-at-a-time flag and the daemon's picker
description:
  Planted faults in daemon/trash.ts and saving.ts passed the whole suite; only a
  differential saw them.
status: draft
lifecycle: triage
id: 01a22423-bdb0-7226-bc7c-46c2a2703f73
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-28 }
parent: feature/kit-split
from: items/kit-split-d5/sessions/2026-11-28-kit-split-d5.md
---

# Test the Trash's one-at-a-time flag and the daemon's picker

D5's reviews planted faults in `src/kit/workspace/daemon/trash.ts`, `saving.ts`
and `picker.ts` and their wiring. These passed `src/kit`, `grimoire` and
`tests/architecture`, each already untested before D5; only the adversarial
review's differential (a holdable fake Trash) caught the first seven:

- the images' replace never clearing the Trash flag (`markTrashDone`);
- `trashForHuman` never clearing the flag;
- the flag checked after it is set;
- the undo of an app's act ignoring the flag;
- `slugOf` no longer falling back to the open document (`openDocSlug`);
- the image description's kept versions dropped from the trash event;
- `trashMade` skipping `session.trash.trashed`;
- `nativePick` itself: the `Bun.spawn`, the "no file picker on this system"
  refusal and a failed exit. Every daemon test injects `opts.pick`, and
  `picker.test.ts` covers only the pure helpers.

`trash.test.ts` uses a fresh daemon per test and never trashes twice.

## Definition of done

- [ ] A daemon test fails for each fault above when it is planted, holding a
      fake Trash or picker where timing needs it.
- [ ] `nativePick`'s refusal and failed exit are tested without launching a real
      picker.

## Related Documents

- [The daemon's saving, trash and picker out (D5) — 2026-11-28](./kit-split-d5/sessions/2026-11-28-kit-split-d5.md)
