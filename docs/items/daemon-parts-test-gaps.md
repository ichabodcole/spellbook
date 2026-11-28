---
type: item
title: Test the daemon's snooze, nudges, presence timers and prefs limits
description:
  Planted faults in D3's prefs, presence and messages parts passed the whole
  suite; tests should catch them.
status: draft
lifecycle: triage
id: 01a22112-dc93-7292-ab20-044966e9c801
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-27 }
parent: feature/kit-split
from: items/kit-split-d3/sessions/2026-11-27-kit-split-d3.md
---

# Test the daemon's snooze, nudges, presence timers and prefs limits

D3's adversarial review planted 35 faults in `daemon/prefs.ts`,
`daemon/presence.ts`, `daemon/messages.ts` and their wiring in `server.ts`.
These got past `src/kit`, `grimoire` and `tests/architecture`, each already
untested before D3:

- the views reading `acknowledgedUntil` by value, so the surface never shows
  `acknowledged`;
- `working` not calling `messages.nudge`, so a snoozed message is nudged again;
- the tick's `waitingOn` ignoring a standing snooze;
- the tick not recording its nudge (shows only when the attention key changes
  while the same message stays stalled);
- the kernel reading `agentListening` once (extra presence broadcasts);
- `presence.stop()` dropped from `close`, `holdAgent`'s closed guard, a tail
  open keeping the old hold, a tail close holding with tails still open, the
  grace timer firing early;
- the prefs 64-key cap off by one, `readPrefs` keeping over-long values,
  `setPrefs` writing when unchanged;
- the `messageHint` failure log line dropped.

## Definition of done

- [ ] A daemon test fails for each fault above when it is planted.
- [ ] No production code changes.
- [ ] The gate passes.

## Related Documents

- [The daemon's prefs, presence and messages out (D3) — 2026-11-27](./kit-split-d3/sessions/2026-11-27-kit-split-d3.md)
