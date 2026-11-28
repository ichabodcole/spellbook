---
type: item
title: "Finish the session split: views out, the facade left, the parts public"
description:
  The views move to session/views.ts, session.ts is left as the lifecycle and
  its delegates with low-value comments trimmed and its override lowered, the
  tier test runs strict, and the parts become public readonly fields.
status: stable
lifecycle: done
id: 01a20f86-9134-771c-84f4-f5e4034f54de
kind: chore
generated: { by: claude-opus-5-5, at: 2026-11-24 }
tags: [kit, refactor]
blocked_by: [01a20f86-90a6-7488-81de-acac08e2ef93]
parent: feature/kit-split
from: 01a17a8e-259e-77a4-b704-af6c786e9732
cycle: 2026-12-kit-split
---

# Finish the session split: views out, the facade left, the parts public

This is step S11 of the kit split
([feature](../../features/kit-split/feature.md)). `views`. The facade is then
`create`, `restore`, `listSaved`, the constructor and a delegate per public
member. The tier test runs strict, and the parts become public `readonly` fields
(`session.documents`, …) as Story Studio's did.

Detail, risks and the lessons that apply:
[the write-up](../kit-split-oversized-modules/write-up.md#the-proposed-module-map-sessionts),
and its
[step table](../kit-split-oversized-modules/write-up.md#the-build-steps).

## Definition of done

- [x] `server.test.ts`, `show.test.ts` and `doctor.test.ts` pass.
- [x] The views move out, and `session.ts`'s low-value comments are trimmed: a
      comment stays when it states a contract or a reason the code cannot show,
      and is cut when it restates the signature; a delegate keeps a one-line
      summary and a `{@link}` to the part's method, which carries the full text.
- [x] `session.ts`'s override is lowered to its new count. (Under 1,200 with no
      override needs the delegates dropped: a separate item.)
- [x] The tier test runs strict over every part.
- [x] The parts are public `readonly` fields on the session.
- [x] Behaviour is unchanged: no test's expectations change (a test that reached
      into moved private state is only repointed to the same state at its new
      address).
- [x] The gate passes (`bun run gate`, whose type-check ward covers the kit).

## Related Documents

- [Split the kit's oversized modules, starting with session.ts](../kit-split-oversized-modules/item.md)
