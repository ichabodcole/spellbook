---
type: item
title: Test the daemon's dispatch paths no test sees
description:
  Tests for what D9's planted faults showed no test catches in the surface and
  agent ops and the HTTP routes, and a wider sweep for the origin-guard ward.
status: draft
lifecycle: triage
id: 01a226c1-73fe-71e4-a8d3-c2ac201ea2b7
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-29 }
parent: feature/kit-split
from: items/kit-split-d9/sessions/2026-11-29-kit-split-d9.md
---

# Test the daemon's dispatch paths no test sees

D9's adversarial review planted 30 faults in `daemon/surfaceOps/*`,
`agentOps.ts` and `http.ts`. These eleven passed every test (the Definition of
done's and the wider suite); its differential saw all but the first two. All
predate the split.

- PathError answered 400 instead of 404.
- The websocket close not calling `dropSocket`.
- `edit` finding its document through `views.doc` instead of
  `documents.findDoc`.
- `note.resolve` not broadcasting the state.
- `/cmd` running `beforeKitAct` before `refuseMissingDir`.
- `structure.done` dropping `from` on a move.
- `callVerb` losing its `await`.
- `/state`'s chat tail length changed.
- `say`'s `withAppAbout` given the wrong surface.
- A non-string `op` refused as though it were a string.
- The agent's `backlinks` dropping an edge.

And one ward: `grimoire/origin-guard-ward.test.ts` reads `daemon/http.ts` by
name, so a `Bun.serve` added to another file under `kit/workspace/` would not be
swept.

## Definition of done

- [ ] Each fault above, planted, fails at least one test.
- [ ] The origin-guard ward finds every file under `src/` that calls
      `Bun.serve`, and its population is unchanged.
- [ ] No test opens the real Trash, a native picker or a browser, or touches the
      real `~/.scriptorium`.
- [ ] The gate passes.

## Related Documents

- [The daemon's dispatchers and routes out (D9) — 2026-11-29](./kit-split-d9/sessions/2026-11-29-kit-split-d9.md)
