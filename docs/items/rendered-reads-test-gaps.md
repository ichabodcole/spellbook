---
type: item
title: "Test the rendered view's reads: embeds, profile skips and guards"
description:
  Planted faults in useRenderedReads.ts passed all of src/kit; tests should
  catch the observable ones.
status: draft
lifecycle: triage
id: 01a22140-0c61-737b-a885-1063c170b9d8
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-28 }
parent: feature/kit-split
from: items/kit-split-p5/sessions/2026-11-28-kit-split-p5.md
---

# Test the rendered view's reads: embeds, profile skips and guards

P5's adversarial review planted 25 faults in
`src/kit/document/useRenderedReads.ts`. The 21 `DocumentPane*.test.tsx` caught 4
and the rest of `src/kit` none more. These have an observable effect, shown by
the review's differential, and no test:

- dropping the embeds `doc === slug` check: a document briefly shows another
  document's image for the same target;
- dropping the slug from the embeds key: the second of two twin documents stays
  on placeholders;
- ignoring `isJson`: a JSON document's profile is asked for in compare view;
- split view not counted as rendered: the reads stop;
- a GIF embed thumbnailed instead of drawn from the file;
- a zero backlinks pause: bursts are not coalesced;
- the profile not re-asked on the viewer's own unsaved edit (`edits`);
- a stale slug in the backlinks or profile request;
- embed refusal clearing the views instead of keeping placeholders;
- the backlinks timer not cleared.

The cancel guards for backlinks and profile, and the `live` and unsubscribe
guards, were invisible under every harness; testing them is optional.

## Definition of done

- [ ] A pane test fails for each observable fault above when it is planted.
- [ ] No production code changes.
- [ ] The gate passes.

## Related Documents

- [DocumentPane's rendered reads out (P5) — 2026-11-28](./kit-split-p5/sessions/2026-11-28-kit-split-p5.md)
