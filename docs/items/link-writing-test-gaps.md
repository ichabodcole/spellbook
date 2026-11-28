---
type: item
title: Test the link picker's late answers, headings and closing
description:
  No DocumentPane test fails when the link picker accepts a stale targets
  answer, skips its heading step, keeps old targets on reopen, ignores a failed
  request, or misses a closing path.
status: draft
lifecycle: triage
id: 01a22091-9321-7244-8fb9-c57f4873da0f
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-27 }
parent: feature/kit-split
from: items/kit-split-p3/sessions/2026-11-27-kit-split-p3.md
---

# Test the link picker's late answers, headings and closing

P3's reviews planted faults in `src/kit/document/useLinkWriting.ts`. The 21
`DocumentPane*.test.tsx` missed these, none of them new with P3:

- the targets effect's cancel dropped, so a late `link.targets` answer after the
  picker reopens or the document switches is shown;
- `headingsFor` returning nothing (no test uses the heading step);
- the targets not reset when the picker reopens;
- `linkFailure` never set when the request fails;
- `chooseRendered` not flushing the text first;
- the picker closing when the editor unmounts under an editor picker, or mounts
  under a rendered one (only the ended session is tested).

## Definition of done

- [ ] A test fails for each of the six.
- [ ] No existing test's expectations change, and the gate passes.

## Related Documents

- [DocumentPane's link writing, save and drops out (P3) — 2026-11-27](./kit-split-p3/sessions/2026-11-27-kit-split-p3.md)
