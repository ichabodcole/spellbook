---
type: item
title: Decide where DocumentPane's reader-mode toggle lives
description:
  No split step moves the reader toggle; Story Studio keeps it in
  useFocusMode.ts, a name ours already uses for editor focus.
status: draft
lifecycle: triage
id: 01a22140-0d15-7402-a5f1-a6cb3ea7c0ba
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-28 }
parent: feature/kit-split
from: items/kit-split-p5/sessions/2026-11-28-kit-split-p5.md
---

# Decide where DocumentPane's reader-mode toggle lives

The kit split's write-up names P5 "reader mode, 548–670", but P5 moved the
rendered view's reads (`useRenderedReads.ts`), following its description and
Story Studio's file of that name. The reader-mode toggle (`isReader`,
`toggleReader`, the quiet layout effects, the fade) stays in `DocumentPane.tsx`,
and P6 does not cover it.

Story Studio keeps the toggle in `useFocusMode.ts`, renamed reader to focus.
Ours already has a `useFocusMode.ts` (P1), holding editor-focus forwarding. So
moving the toggle needs a name, and porting back between the two kits needs the
collision settled.

## Definition of done

- [ ] A decision is recorded: the toggle moves (and to which file and name), or
      it stays in the pane.
- [ ] If it moves, the move follows the split's rules: behaviour unchanged, the
      21 `DocumentPane*.test.tsx` pass, the override is lowered, the gate
      passes.

## Related Documents

- [DocumentPane's rendered reads out (P5) — 2026-11-28](./kit-split-p5/sessions/2026-11-28-kit-split-p5.md)
