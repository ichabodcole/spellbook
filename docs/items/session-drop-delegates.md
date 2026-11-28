---
type: item
title: "Drop the session's delegates: callers use the parts"
description:
  Callers reach session.documents.save() and the like directly, so session.ts
  falls under 1,200 lines and its override goes.
status: draft
lifecycle: triage
id: 01a21eed-fc13-7160-bbbc-3377be195992
kind: chore
generated: { by: claude-opus-5-5, at: 2026-11-27 }
parent: feature/kit-split
from: items/kit-split-s11/item.md
---

# Drop the session's delegates: callers use the parts

After S11, `session.ts` is the lifecycle plus about 130 one-line delegates, and
the parts are public `readonly` fields. Biome counts the delegates at four to
six lines each once formatted. That is why `session.ts` still needs an override
after S11: measured on develop after S10, removing every comment would still
leave Biome's count at about 1,290 once the views move.

Dropping the delegates would have callers write `session.documents.save(…)` in
place of `session.save(…)`. That means `server.ts`, the verbs and many tests,
and it changes the session's public surface. Ruled out of S11 on 2026-11-27 for
that reason, and filed here to decide on its own.

Open questions for whoever shapes it:

- Does every delegate go, or only those whose part a caller already holds?
- Is the app-facing surface (what Story Studio and the plugins call) kept as
  delegates while the daemon's own calls move to the parts?

## Definition of done

- [ ] `session.ts` is under 1,200 lines and its override is removed.
- [ ] Every caller of a dropped delegate calls the part's method, with arguments
      and results unchanged.
- [ ] The gate passes (`bun run gate`).

## Related Documents

- [Finish the session split: views out, the facade left, the parts public](./kit-split-s11/item.md)
