---
type: item
title: Test the pane header's untested wirings
description:
  "The DocumentPane tests miss several header wirings that planted faults
  showed: a cancelled delete, the menu's Compare after the session ends, reveal,
  and four inert setters."
status: draft
lifecycle: triage
id: 01a220de-907e-71ee-8cb6-b2e7711a0e89
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-27 }
parent: feature/kit-split
from: items/kit-split-p4/sessions/2026-11-27-kit-split-p4.md
---

# Test the pane header's untested wirings

P4's adversarial review planted 26 faults in `PaneHeader.tsx`. The 21
`DocumentPane*.test.tsx` and all of `src/kit` missed these, each already
untested on develop before P4:

- the delete confirm ignored (`if (ok)` dropped): no test cancels a delete;
- the version menu's Compare used after the session ended;
- the menu's reveal dropped;
- `chooseSide`, `setPick` or `setCompareFocus` made no-ops;
- `modeIds` set to empty (the mode buttons lose their ids);
- `showing={shownMode}` for a JSON document.

The review's differential harness is in the session record's scratch folder and
may be gone; the fault list above is enough to write the tests.

## Definition of done

- [ ] A pane test fails for each fault above when it is planted.
- [ ] No production code changes.
- [ ] The gate passes.

## Related Documents

- [DocumentPane's header out (P4) — 2026-11-27](./kit-split-p4/sessions/2026-11-27-kit-split-p4.md)
