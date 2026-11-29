---
type: item
title: Pin the CLI lifecycle's and tail's untested behaviour
description:
  "Tests for what V3's planted faults showed no test sees: log pruning's order,
  restore's running check, the start timeout's floor, the tail's one-time
  disconnect line and its hooks, and a re-arm keeping --all."
status: draft
lifecycle: triage
id: 01a225d0-29a8-7357-8667-22664a674ece
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-28 }
parent: feature/kit-split
from: items/kit-split-v3/sessions/2026-11-28-kit-split-v3.md
---

# Pin the CLI lifecycle's and tail's untested behaviour

V3's adversarial review planted 28 faults in `verbs/lifecycle.ts` and
`verbs/tail.ts`. These passed the Definition of done's tests and the wider
suite; only its differential saw them. The first five predate the split.

- `pruneLogs` keeping the oldest logs instead of the newest.
- A restore that skips the already-running check.
- The start timeout's floor (a `--start-timeout` below one second).
- The tail's "lost the daemon" line printed on every drop, not once.
- A tail re-arm that drops `--all`.
- No kit-level test drives the tail's `disconnected` / `reconnected` hooks (from
  the regular review).

The sixth, the tail's own ended-session grace, was closed on the branch
(`121c7d03`): the tail now waits on the value `cli.tailEndedGraceMs` exports,
which `verbs.test.ts` pins.

## Definition of done

- [ ] Each fault above, planted in `verbs/lifecycle.ts` or `verbs/tail.ts`,
      fails at least one test.
- [ ] No test opens a real daemon on a shared port, touches the real
      `~/.scriptorium`, or opens a browser.
- [ ] The gate passes.

## Related Documents

- [verbs.ts's lifecycle and tail out (V3) — 2026-11-28](./kit-split-v3/sessions/2026-11-28-kit-split-v3.md)
- [Test the CLI client's untested paths](./cli-client-test-gaps.md)
