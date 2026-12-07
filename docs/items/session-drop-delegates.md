---
type: item
title: "Drop the session's delegates: callers use the parts"
description:
  Callers call the part that does the work (session.documents.save() in place of
  session.save()); the session keeps its lifecycle, its parts and the few
  methods with logic of their own, and falls under 1,200 lines.
status: stable
lifecycle: review
id: 01a21eed-fc13-7160-bbbc-3377be195992
kind: chore
generated: { by: claude-opus-5-5, at: 2026-11-27 }
parent: feature/kit-split
from: items/kit-split-s11/item.md
cycle: 2026-12-kit-split
---

# Drop the session's delegates: callers use the parts

After the split, `session.ts` is the lifecycle, about 20 public `readonly`
parts, and 106 methods that only pass a call on (`save` returns
`this.saving.save(slug, opts)`). Biome counts each at four to six lines, which
is why the file still needs an override at 1,468.

**Why they go** (Cole, 2026-12-07). They are left over from the split, whose
rule was to keep every caller working, and they do no work of their own:

- They hide nothing: the parts are public, and the daemon parts moved in the
  D-steps already call them directly.
- They offer nothing the parts don't: one method for one method.
- No caller is outside this repo; Story Studio has its own copy of the kit.
- Agents never see them: an agent reaches the session through the CLI and the
  daemon.

Keeping them leaves two names for every call (`session.save()` in `server.ts`,
`session.documents.save()` in the daemon parts). This parts from Story Studio's
session, which keeps its delegates; a ported line that calls a dropped delegate
fails to compile and is renamed to the part.

**What stays on the session:**

- The lifecycle (`create`, `restore`, `listSaved`, `keepDroppedWorkspace`,
  `settleOwnPlaceSets`, `stop` and the like).
- The pass-throughs that read the private `core` or `writes` (9; Cole ruled both
  stay private), such as `openDocSlug`.
- The methods with logic of their own across parts: `openImage`, `closeImage`,
  `imageView`, `writeShown`. Each stays, or moves into a part where one fits;
  the session record says which.

## Definition of done

- [ ] Every pure pass-through that does not read `core` or `writes` is gone, and
      its callers (the daemon, the verbs, Scriptorium and the tests) call the
      part's method, with arguments and results unchanged.
- [ ] No test's expectations change; only the name it calls.
- [ ] `session.ts` is under 1,200 lines by Biome's count and its override is
      removed.
- [ ] The gate passes (`bun run gate`).

## Related Documents

- [Finish the session split: views out, the facade left, the parts public](./kit-split-s11/item.md)
