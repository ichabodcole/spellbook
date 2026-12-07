---
type: item
title: A human's save of an agent version they took wakes the agent
description:
  When the human activates an agent's version and then saves it, tell the agent
  the version is now on disk; plain edits and saves stay quiet.
status: draft
lifecycle: triage
id: 01a25240-c11f-7721-ad68-f6df9ab693c9
kind: task
generated: { by: claude-opus-5-5, at: 2026-12-07 }
---

# A human's save of an agent version they took wakes the agent

From Cole's use, 2026-12-07. The agent makes a new version and Cole activates
it. He then saves, so the version is on disk and not just the active one. The
agent was told of the activation but not the save, so it says "I see you've
activated the file" as though it were still unsaved.

**Why it happens.** `saveWakes` in `src/kit/workspace/daemon/messages.ts` gives
a save the reason `version` only for an agent version newer than the active one
(`v.n > d.active`), a proposal not yet taken. Once the human activates the
agent's version it is the active one, so saving it is a plain save and quiet
(`saved` is `quiet` in `KIT_EVENT_TAIL`; it wakes only with a `because`).

**What Cole wants.** Wake the agent for this case: a human save that writes an
agent-made version they activated. Ordinary editing stays quiet: quick edits,
saves of the human's own versions, and an autosave if one comes
(`kit-agent-modes-and-autosave`).

**Open at shaping:**

- Does a later save of the same taken version wake again? One wake per taken
  version, like a proposal's, seems right.
- If the human edits the taken version before saving, does the save still wake?
  It still carries the agent's work.
- What is the new `SaveWake` reason called, and does the skill text name it?

## Definition of done

- [ ] Activating an agent's version, then saving it, gives a `saved` frame on
      the agent's tail with a reason naming the taken version.
- [ ] A save of a version the human made, and a second save of an
      already-reported taken version, stay quiet; a test shows both.
- [ ] The app skill tells the agent what the new reason means.
