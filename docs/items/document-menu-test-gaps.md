---
type: item
title: Test the document menu's listeners and refusal text
description:
  No DocumentPane test fails when the menu's window listeners leak, its
  native-menu reset breaks, it reads a stale shown, or the clipboard refusal
  names the wrong key.
status: draft
lifecycle: triage
id: 01a22059-1579-7188-bd01-c65015ee7a70
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-27 }
parent: feature/kit-split
from: items/kit-split-p2/sessions/2026-11-27-kit-split-p2.md
---

# Test the document menu's listeners and refusal text

P2's adversarial review planted 15 faults in `useDocumentMenu.ts`. The 21
`DocumentPane*.test.tsx` missed five, none of them new with P2:

- the window listeners' cleanup dropped (a leak on unmount);
- a stale `shown` passed to the hook;
- `nativeNext` not reset after a keyboard context menu (`spent`);
- the mousedown listener registered without capture;
- the ⌘/Ctrl name in the clipboard refusal inverted (the tests check the
  announcement's title, never its body).

## Definition of done

- [ ] A test fails for each of the five.
- [ ] No existing test's expectations change, and the gate passes.

## Related Documents

- [DocumentPane's document menu out (P2) — 2026-11-27](./kit-split-p2/sessions/2026-11-27-kit-split-p2.md)
