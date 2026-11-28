---
type: item
title: Test the daemon watching's coalescing, close and unwind
description:
  Planted faults in daemon/watching.ts passed the whole suite; only a
  differential saw them.
status: draft
lifecycle: triage
id: 01a221b6-93ef-706a-80ad-1bf896754075
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-28 }
parent: feature/kit-split
from: items/kit-split-d4/sessions/2026-11-28-kit-split-d4.md
---

# Test the daemon watching's coalescing, close and unwind

D4's adversarial review planted 30 faults in
`src/kit/workspace/daemon/watching.ts` and its wiring. These passed `src/kit`,
`grimoire` and `tests/architecture`, each already untested before D4; its
differential (a fake `opts.watch` that delivers each event itself) caught them:

- `pending.delete` dropped after a settle;
- `resyncSoon` not coalesced, and the recheck per path not coalesced;
- `syncWatchers` called when the part is built;
- `stop` leaving the rechecks or the pending timers armed;
- the failed-boot unwind closing watchers after `server.stop`;
- `watching.stop()` run before `core.stop()` in `close`;
- `syncWatchers` never closing a removed root's watcher;
- the state frame sent before `version.text`;
- a watch event that carries no file name dropped.

Also seen: `onFs` has no closed guard, so a watcher event after close would arm
a pending timer on the closed session. Real `fs.watch` should not deliver after
`close()`; decide whether a guard is wanted.

## Definition of done

- [ ] A daemon test fails for each fault above when it is planted, using a fake
      watcher where real fs events cannot make it deterministic.
- [ ] The `onFs` closed guard is decided, and added or left with a reason.
- [ ] The gate passes.

## Related Documents

- [The daemon's watching out (D4) — 2026-11-28](./kit-split-d4/sessions/2026-11-28-kit-split-d4.md)
