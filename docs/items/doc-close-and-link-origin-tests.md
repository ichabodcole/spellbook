---
type: item
title: Test doc.close's refusal and persist, and resolveLink's default origin
description:
  "Two behaviours no test guards: doc.close refuses an unknown slug and persists
  the manifest; resolveLink's default origin resolves relative to the document."
status: draft
lifecycle: triage
id: 01a25270-f9d4-736c-b65e-95fc4f331171
kind: task
generated: { by: claude-opus-5-5, at: 2026-12-07 }
parent: feature/kit-split
from: items/session-drop-delegates/sessions/2026-12-07-session-drop-delegates.md
---

# Test doc.close's refusal and persist, and resolveLink's default origin

Found by session-drop-delegates' adversarial review, 2026-12-07. Both existed
before that branch; it got both right, but nothing would notice if it had not.

- **`doc.close`.** `daemon/surfaceOps/documents.ts` calls
  `session.saving.closeDoc(msg.doc)`. `Viewer` has a `closeDoc(slug): boolean`
  too, and pointing the call there compiles (the result is unused) and passes
  the whole suite, while skipping `docOrDie` (an unknown slug is no longer
  refused with a 404) and `hooks.persist()` (a restart reopens the document).
- **`resolveLink`'s default origin.** `LinkResolve.resolveLink` defaults
  `origin` to `"document"`. The daemon's caller passes it explicitly, so only
  tests use the default; changing it to `"chat"` passes the suite.

## Definition of done

- [ ] A test closes an unknown slug through `doc.close` and sees it refused.
- [ ] A test closes a document, restores the session, and sees it not reopened.
- [ ] A test calls `resolveLink` with two arguments and sees `./x` resolved
      relative to the document.
