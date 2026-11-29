---
type: item
title: Test the move, link-follow and relink offer's untested paths
description:
  "Tests for what D7's planted faults showed no test sees in daemon/structure.ts
  and linkFollow.ts: the move → follow → link-rewrite order, the offer's
  untested clears, import's dir and the redo offer's author."
status: draft
lifecycle: triage
id: 01a2255a-c543-7484-8c19-1db53b1c1685
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-28 }
parent: feature/kit-split
from: items/kit-split-d7/sessions/2026-11-28-kit-split-d7.md
---

# Test the move, link-follow and relink offer's untested paths

Reviewing D7 (the move of `daemon/structure.ts`, `linkFollow.ts` and
`appWork.ts` out of `server.ts`), both reviewers found faults in the moved code
that no test catches. The move did not cause them; old and new behave the same.
A sibling of [images-in-test-gaps](./images-in-test-gaps.md).

- **The order of move, follow and link rewrite:** rewriting links before the
  follow, in `structure` or in `applyInverse`, fails no test. Only the follow
  hook's view of the files tells them apart. This is the risk D7's item names.
- **The offer's untested clears:** an op that pushes no undo entry (for example
  `workspace.set`) after a move that broke links should end the offer, so a
  later `relink` is refused (409); a second redo that breaks nothing should not
  offer the first redo's links (`clearRedoBroke`).
- **Smaller drops:** `import` dropping its `dir`; the redo's fresh offer tagged
  `by: "agent"`; undo skipping `clearLinkNote()`; the follow's `rev` not bumped.

The adversarial review's differential and fault runner are a starting point (a
scratchpad copy, which will not last).

## Definition of done

- [ ] Each fault above, planted in `daemon/structure.ts` or `linkFollow.ts`,
      fails at least one test.
- [ ] A test pins the order of `move`, the follow hook and the link rewrite, by
      what the hook sees on disk.
- [ ] The tests use a fake Trash; no real Trash or picker.
- [ ] The gate passes.

## Related Documents

- [The daemon's structure, link-following and app work out (D7) — 2026-11-28](./kit-split-d7/sessions/2026-11-28-kit-split-d7.md)
