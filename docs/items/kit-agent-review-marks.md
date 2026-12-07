---
type: item
title: The agent marks files in the tree for the human to review
description:
  An agent can mark chosen files in the sidebar's tree as waiting for the
  human's review, and either side can clear the mark.
status: draft
lifecycle: triage
id: 01a25240-c1dc-734b-a805-21f7a04edfa3
kind: task
generated: { by: claude-opus-5-5, at: 2026-12-07 }
---

# The agent marks files in the tree for the human to review

From Cole's use, 2026-12-07. Cole has a set of files open for planning, such as
a cycle's items, and the agent adds or changes some. He asks which ones he
should look at, and the agent can only answer in chat. It should be able to mark
particular files in the sidebar's tree as waiting for his review, so they stand
out among the rest.

It is a mark the agent sets on purpose, for files it chooses. It is not shown on
every file the agent creates or touches.

**Clearing.** Either side clears a mark: the agent when it no longer needs the
look, the human from the row. Per the one-state rule, it is one daemon state
mirrored to the surface, not a local "seen" flag.

**References.** Story Studio's tree has no such mark
(`~/Projects/dreamwood/story-studio/packages/kit/src/context/EntryTree.tsx`).
The nearest things are its inbox (U2 in
`story-studio-document-ux-port/write-up.md`, now the `scriptorium-inbox` feature
in backlog) and the canvas's tours. A marked file may belong in the inbox's "For
you" too; settle that at shaping.

**Open at shaping:**

- Does opening a marked file clear the mark, or only an explicit act?
- Can the agent add a short reason to a mark ("new since your pass")?
- Is it in the kit for every app, like the tree?
- Does it live only for the session, or persist?

## Definition of done

- [ ] The agent can mark and unmark files through a CLI verb; a marked row looks
      different in the tree.
- [ ] The human clears a mark from the row, and the agent's `state` shows it
      cleared.
- [ ] Marks are one daemon state, and the surface mirrors it.
