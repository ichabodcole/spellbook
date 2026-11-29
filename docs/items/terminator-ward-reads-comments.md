---
type: item
title: The terminator ward reads comments as imports
description:
  terminator-invariant's import scan runs over raw source, so a comment
  mentioning import above a type-only registry import counts as a value import.
status: draft
lifecycle: triage
id: 01a226f7-cdeb-746e-bf18-ae650255b8e2
kind: bug
generated: { by: claude-opus-5-5, at: 2026-11-29 }
from: items/kit-split-v4/sessions/2026-11-29-kit-split-v4.md
---

# The terminator ward reads comments as imports

`grimoire/terminator-invariant.test.ts` finds the files that value-import
`src/kit/cli/registry` with a regex (`IMPORT_SPEC`) over raw source. Its
`[^;'"]*?` runs across lines, so the word "import" in a doc comment, followed by
a real `import type { … } from ".../cli/registry"`, reads as one value import.
V4 hit it in `verbs/rows/row.ts` and reworded the comment; any later comment can
trip it, making a file a red "unreadable" adopter.

## Definition of done

- [ ] The ward strips comments (or parses imports) before it matches.
- [ ] A test shows a comment mentioning import above a type-only registry import
      is not counted, and a real value import still is.
- [ ] The ward's population is unchanged.
- [ ] The gate passes.

## Related Documents

- [verbs.ts's command rows out (V4) — 2026-11-29](./kit-split-v4/sessions/2026-11-29-kit-split-v4.md)
