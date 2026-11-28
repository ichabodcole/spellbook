---
type: item
title: The document menu's Cut acts on stale offsets after a reload
description:
  With DocumentPane's right-click menu open, a change on disk shifts the text,
  and Cut then removes the wrong range; the replace guard quotes the text at the
  old offsets when clicked, so it cannot see the change.
status: draft
lifecycle: triage
id: 01a22059-14dc-7012-bd51-85965a1f173d
kind: bug
generated: { by: claude-opus-5-5, at: 2026-11-27 }
parent: feature/kit-split
from: items/kit-split-p2/sessions/2026-11-27-kit-split-p2.md
---

# The document menu's Cut acts on stale offsets after a reload

Found by P2's adversarial review, on develop and on the branch alike. With the
right-click menu open over a selection, a change on disk that shifts the text (a
line added above it) re-renders the pane; clicking Cut then removes the text at
the old offsets. In the trace, selecting `two\nsee` in a file, adding a line
above it on disk, then Cut removed `"\none\ntw"`.

The cause: `menuEdits`' `quote()` (`src/kit/document/useDocumentMenu.ts`) reads
the text at the menu's offsets when the item is clicked, so the `{ at, text }`
guard on `replaceRange` always matches and cannot detect that the text moved.
Paste has the same shape.

## Definition of done

- [ ] A Cut or Paste from a menu opened before the text changed acts on the text
      the human selected, or is refused with a line that says the document
      changed.
- [ ] A test opens the menu, changes the file on disk, and checks the result.
- [ ] The gate passes.

## Related Documents

- [DocumentPane's document menu out (P2) — 2026-11-27](./kit-split-p2/sessions/2026-11-27-kit-split-p2.md)
