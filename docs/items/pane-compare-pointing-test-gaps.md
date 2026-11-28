---
type: item
title: Test DocumentPane's compare guards, flash expiry and text offer state
description:
  "Pre-existing test gaps in useCompare, useAgentPointing and useTextOffer found
  reviewing P6: the outside Show diff guards, the picked answer, Not shown,
  flash expiry and taking."
status: draft
lifecycle: triage
id: 01a2247b-21d4-7185-a8e1-dca782ef36d0
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-28 }
parent: feature/kit-split
from: items/kit-split-p6/sessions/2026-11-28-kit-split-p6.md
---

# Test DocumentPane's compare guards, flash expiry and text offer state

Reviewing P6 (DocumentPane's compare, the agent's pointing and the text offer
moved into `useCompare`, `useAgentPointing` and `useTextOffer`), both reviewers
planted faults that the 21 `DocumentPane*.test.tsx` miss. The move did not cause
them; old and new behave the same. A sibling of
[document-pane-hooks-test-gaps](./document-pane-hooks-test-gaps.md), from P1.

- **`useCompare`:** the outside "Show diff" request (nothing passes `showDiff`
  to the pane; its seq and document guards, and the order of the two);
  `pickTaken`, that the picked answer is not asked for again, and the picked
  answer's document check; leaving a document mid-compare restoring the mode and
  clearing `against`, `compareFocus`, `noteAt` and `linking`.
- **`useAgentPointing`:** the "Not shown" announcement when `pointedRange` fails
  in the pane; the flash's 1,600 ms expiry and its cleanup (hidden behind the
  child views' own timers); `flashSeq`; the reveal's version check; a hunk
  resetting `pick`; a heading reveal not marking the caret.
- **`useTextOffer`:** `taking` being set, and cleared after a take throws; the
  text the offer is asked with (`shown`, not `shownBefore`).

The adversarial review's differential harness (a recording WebSocket, a fake
`CSS.highlights`) is a starting point, in a scratchpad copy that will not last.

## Definition of done

- [ ] Each fault above, planted in its hook, fails at least one test.
- [ ] The tests run in happy-dom with fake timers; no real picker or Trash.
- [ ] The gate passes.

## Related Documents

- [DocumentPane's compare, pointing and text offer into hooks (P6) — 2026-11-28](./kit-split-p6/sessions/2026-11-28-kit-split-p6.md)
