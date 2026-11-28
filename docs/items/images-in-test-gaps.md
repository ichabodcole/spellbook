---
type: item
title: Test the incoming images' timer, stop and Trash flag
description:
  "Pre-existing test gaps in daemon/imagesIn.ts found reviewing D6: the arrival
  settle timer and stop(), the replace's Trash flag, the lastImport cache, and a
  few dropped broadcasts."
status: draft
lifecycle: triage
id: 01a22475-1150-7024-8830-30b5e8be3229
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-28 }
parent: feature/kit-split
from: items/kit-split-d6/sessions/2026-11-28-kit-split-d6.md
---

# Test the incoming images' timer, stop and Trash flag

Reviewing D6 (the move of `daemon/imagesIn.ts` out of `server.ts`), both
reviewers planted faults in the moved code that no test catches. The move did
not cause them; old and new behave the same. A sibling of
[saving-trash-picker-test-gaps](./saving-trash-picker-test-gaps.md).

- **The arrival settle timer and `stop()`:** `stop()` leaving the timers armed,
  or doing nothing; the clear before a re-arm dropped; `imagesIn.stop()` dropped
  from `close`. No test checks that close leaves no arrival timer.
- **Arrivals keyed by document:** keyed by the raw `doc` rather than the
  canonical one, a burst reached through a symlinked set splits into two facts.
- **The replace's Trash flag:** dropping `markTrashDone()` leaves every later
  Trash refused as already running; dropping the `trashing()` refusal (the 409)
  passes the whole suite.
- **The `lastImport` cache:** reuse, a miss when the settings change, and its
  120 s expiry.
- **`unstage`** when `placeStaged` throws.
- **Smaller drops:** a paste's name remembered, `opts` not passed (the default
  settle time applies), `imageBeside` without `broadcastState`,
  `imageIntoBundle` without `rememberImportName`, notes always in the fact.

The adversarial review's harness and fault runner are a starting point (a
scratchpad copy, which will not last).

## Definition of done

- [ ] Each fault above, planted in `daemon/imagesIn.ts`, fails at least one
      test.
- [ ] The tests use fake timers and a fake Trash; no real Trash or picker.
- [ ] The gate passes.

## Related Documents

- [The daemon's incoming images out (D6) — 2026-11-28](./kit-split-d6/sessions/2026-11-28-kit-split-d6.md)
