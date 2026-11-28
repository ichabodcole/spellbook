---
type: item
title: Test the daemon kernel's throttle and close path
description:
  No test fails when the state broadcast's throttle goes, or when the kernel's
  close guards, send fan-out or live reads break; D2's review planted 32 faults
  and the suite missed 17.
status: draft
lifecycle: triage
id: 01a22044-396a-709a-aa44-285dae3b74e0
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-27 }
parent: feature/kit-split
from: items/kit-split-d2/sessions/2026-11-27-kit-split-d2.md
---

# Test the daemon kernel's throttle and close path

D2's adversarial review (see the session record this came from) planted 32
faults in `daemon/core.ts` and `daemon/views.ts`. The kit suite caught 15. The
DoD's claim "the state broadcast keeps its throttle" rests on that review's
harness, not on a test. None of the gaps came in with D2.

Uncaught, by any test in the kit suite:

- The throttle: removed, a timer per edit, or the 250 ms pause set to 0.
- The close path: the `closed` check inside the edit timer, `core.stop()` in
  `close`, and `stop()` clearing the timer (each redundant with the others).
- `send` reaching only the first socket; `touch` doing nothing; housekeeping not
  counting SSE clients; the drain handed a copy of the sockets.
- The presence marks (`refreshAppView`, `broadcastState`, after close).
- `acknowledgedUntil` read once at construction instead of live.
- Surface ids starting at 0; the epoch id and the first clock read swapped.

The review's harness and fault table were in its scratch and are not kept.

## Definition of done

- [ ] A test fails when the throttle is removed, reset per edit, or its pause
      set to 0 (it counts state frames against edits).
- [ ] A test fails when a pending edit broadcast fires after `close`.
- [ ] A test fails when `send` skips a connected page, and when
      `acknowledgedUntil` is read once instead of live.
- [ ] No existing test's expectations change, and the gate passes.

## Related Documents

- [The daemon's kernel out (D2) — 2026-11-27](./kit-split-d2/sessions/2026-11-27-kit-split-d2.md)
