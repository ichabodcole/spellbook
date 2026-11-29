---
type: item
title: Test the CLI client's untested paths
description:
  "Tests for what V2's planted faults showed no test sees in verbs/client.ts:
  the start path's first-party imports, foldersOf's order, close on a reset, and
  the #137 count's home filter."
status: draft
lifecycle: triage
id: 01a2251c-ffe9-7447-833d-1e4b013474a7
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-28 }
parent: feature/kit-split
from: items/kit-split-v2/sessions/2026-11-28-kit-split-v2.md
---

# Test the CLI client's untested paths

Reviewing V2 (the move of `verbs/client.ts` out of `verbs.ts`), the adversarial
reviewer planted faults in the moved code that no test catches. The move did not
cause them; old and new behave the same over 2,852 differential cases a side.

- **The start path's first-party imports:** `noteGuard.lazy.test.ts` checks
  third-party packages and `session|server|micromark|mdast` only. A static
  import of `../../lib/fuzzy.ts` in `client.ts` passes every test, though the
  item for each CLI step says its parts import only what `verbs.ts` does. A
  snapshot of the start path's module set would close it.
- **`foldersOf`'s order:** reversed, the folder list in the ambiguous-session
  refusal passes; no test checks the list.
- **`close` on a connection reset:** counted as success today; dropping that
  passes. Only glamour's tests produce an ECONNRESET.
- **The #137 live count's home filter:** dropped, another home's live session
  makes a write ambiguous. `ambiguousSession` has no foreign-home case.
- **Smaller:** `daemonRefused`'s fallback message, and the "no folders" wording.
  (Dropping the `x-spellbook-not-presence` header on `context.add` is caught,
  but only by `daemon.integration.test.ts`.)

The adversarial review's fake daemon and fault runner are a starting point (a
scratchpad copy, which will not last).

## Definition of done

- [ ] Each fault above, planted in `verbs/client.ts`, fails at least one test.
- [ ] The start-path test fails on a new first-party static import.
- [ ] No test opens a real daemon on a shared port or touches the real
      `~/.scriptorium`.
- [ ] The gate passes.

## Related Documents

- [verbs.ts's daemon client out (V2) — 2026-11-28](./kit-split-v2/sessions/2026-11-28-kit-split-v2.md)
