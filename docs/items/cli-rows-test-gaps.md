---
type: item
title: Test what the CLI's rows send
description:
  "Tests for what V4's planted faults showed no test sees: the request body each
  row sends, its error wording, and help for an app with a home workspace."
status: draft
lifecycle: triage
id: 01a226f7-cd39-7695-81df-29c48db3257c
kind: task
generated: { by: claude-opus-5-5, at: 2026-11-29 }
parent: feature/kit-split
from: items/kit-split-v4/sessions/2026-11-29-kit-split-v4.md
---

# Test what the CLI's rows send

V4's adversarial review planted 26 faults in `verbs/rows/*`. These passed the
Definition of done's tests (`verbs`, `noHome`, `noteGuard.lazy`, the CLI spawn
suites and `cli-golden`); its differential caught all but the first. All predate
the split.

- `note-resolve` not passing `--doc` through `withDoc` (caught by nothing).
- `merge`'s pre-diff not passing it.
- `withDoc` sending `--doc` unresolved.
- `note-edit` putting the id into the body.
- `note-reply`'s error naming the wrong verb.
- `task-done --stdin` with no words ignored.
- An op renamed (`profile.check`, `version.delete`).
- `close` printing the wrong session field.
- `rename` resolving its new name to a path.
- `graph --rel` not case-folded.
- `say`'s advisory printed on stdout.

And help for an app with a home workspace is not snapshotted: `cli-golden`
covers Scriptorium, which has none, so a change to a row's home help passes. (A
first-party static import on the start path is in `cli-client-test-gaps`.)

## Definition of done

- [ ] Each fault above, planted in `verbs/rows/`, fails at least one test.
- [ ] A golden snapshot covers the help of an app with a home workspace.
- [ ] No test opens a real daemon on a shared port, a browser, or the real
      `~/.scriptorium`.
- [ ] The gate passes.

## Related Documents

- [verbs.ts's command rows out (V4) — 2026-11-29](./kit-split-v4/sessions/2026-11-29-kit-split-v4.md)
- [Test the CLI client's untested paths](./cli-client-test-gaps.md)
