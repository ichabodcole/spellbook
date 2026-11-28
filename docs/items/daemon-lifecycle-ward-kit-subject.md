---
type: item
title: Make the daemon lifecycle ward match the kit's real pointer write
description:
  The lifecycle ward counts the kit as a pointer writer only through the prefs
  file write, and its widened kit row also widens the idleTimeout clause.
status: draft
lifecycle: triage
id: 01a22112-dd93-73c0-9337-65d64b4924b5
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-27 }
parent: feature/kit-split
from: items/kit-split-d3/sessions/2026-11-27-kit-split-d3.md
---

# Make the daemon lifecycle ward match the kit's real pointer write

`grimoire`'s `daemon-lifecycle-ward` lists the kit among the daemons that write
a session pointer. After D3 it matches the kit only through `daemon/prefs.ts`'s
`writeFileAtomic` (the prefs file), not the real pointer write, which
`server.ts` does through `publishPointer`. Before D3 the same prefs write in
`server.ts` was what matched. If prefs stopped writing atomically, the ward
would drop the kit and its population pin would fail for the wrong reason.

D3 also widened the kit row to `server.ts` plus `daemon/*.ts`. That widens the
ward's `idleTimeout:` clause to every part too. No part sets one today, so this
is latent.

## Definition of done

- [ ] The ward's pointer-writer clause matches the kit through `publishPointer`
      (or the pointer write itself), not the prefs write.
- [ ] The `idleTimeout:` clause is scoped to the file that serves, or the
      widening is stated in the ward as intended.
- [ ] Planting a non-atomic pointer write in `server.ts` still fails the ward.
- [ ] The gate passes.

## Related Documents

- [The daemon's prefs, presence and messages out (D3) — 2026-11-27](./kit-split-d3/sessions/2026-11-27-kit-split-d3.md)
