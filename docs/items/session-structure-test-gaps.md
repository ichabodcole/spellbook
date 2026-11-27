---
type: item
title: Catch the move and rename faults the tests miss, first a dropped persist
description:
  At S10 the tests missed a dropped or hook-bypassing persist in move and
  rename, and every reordering of its steps but one.
status: draft
lifecycle: triage
id: 01a21edd-0b11-74f5-8f56-1e06d466bb46
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-27 }
parent: feature/kit-split
from: items/kit-split-s10/sessions/2026-11-27-kit-split-s10.md
---

# Catch the move and rename faults the tests miss, first a dropped persist

S10's two reviews planted faults in `session/structure.ts`, the part that owns
`move` and `rename`. They ran the Definition of done's files, and the regular
reviewer also ran the full suite. The tests caught only a `renameOrDie` or
`pinEdges` run too early. None of these gaps came in with S10.

**The one that matters most:** drop `hooks.persist()` from `rename` or `move`
and every test still passes. The manifest then goes stale, so after a restart
the session no longer knows the document moved.

**Bypassing the hook:** `manifest.test.ts` replaces `s.persist`, but it never
runs a part, so a part that calls `core.persist()` directly goes unseen.

**Order inside `move` and `rename`, unguarded:**

- `persist` moved after `planRelink` and `brokenEdges`.
- The two `followMove`s swapped.
- `adoptNew` before `followMove`.
- `carrySidecar` after the `followMove`s.
- `seedJson` after `persist`.

The adversarial reviewer's harness (98 scripted steps, an 860-call log) could be
adapted into a call-sequence test. It lived in the session's scratchpad, so it
has to be rebuilt from its description in the
[session record](./kit-split-s10/sessions/2026-11-27-kit-split-s10.md).

## Definition of done

- [ ] A test fails when `move`, `rename`, `renameBundle`, `duplicate`, `makeSet`
      or `unmakeSet` skips saving the manifest. For example, restore the session
      after the change and check the document followed it.
- [ ] A test that replaces `s.persist` runs the structure, image and set verbs
      and counts their writes.
- [ ] Each reordering listed above fails a test, or is shown to be harmless and
      noted here.

## Related Documents

- [Changes that span the tree (S10) — 2026-11-27](./kit-split-s10/sessions/2026-11-27-kit-split-s10.md)
