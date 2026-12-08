---
type: session
title: yaml off the CLI's start path — 2026-11-27
description:
  "Decision 6 of the kit split: the CLI takes its two doc-name helpers from
  lib/docFormat.ts, so no verb loads yaml at start, and a test locks that in."
tags: [kit, refactor]
status: stable
generated: { by: claude-opus-5-5, at: 2026-11-27 }
---

# yaml off the CLI's start path — 2026-11-27

Part of [Split the kit](../../../cycles/_archive/2026-12-kit-split.md), decision
6 of [feature/kit-split](../../../features/kit-split/feature.md).

## Context

Run in lane B beside P5, after D3 landed. The CLI got `docExtensions` and
`isDocName` through `tree.ts`, which re-exports them from `lib/docFormat.ts` and
pulls in `yaml`. Cole approved the item with the cycle's other open items on
2026-11-27, as filed and without a per-item read.

## What Happened

- `verbs.ts` and `verbs/parse.ts` import the two helpers from
  `lib/docFormat.ts`. They are the same bindings, from the same module, so the
  doc-kind registry Scriptorium adds `.mdx` to is shared as before.
- **Departures from the item's DoD, recorded here:**
  - The DoD names only `verbs.ts`. `verbs/parse.ts`, split out of it in V1, had
    the same import, and either one alone keeps `yaml` on the path, so both
    changed.
  - The DoD asks the test to assert no `yaml`. The new test in
    `noteGuard.lazy.test.ts` asserts the CLI entry loads no third-party package
    at all, so a package that joins the path later fails with its name. It fails
    on develop with `["yaml"]`.
- The CLI entry loads 25 modules, down from 100 (72 of them `yaml`; the
  write-up's 98 predates the tree's growth). `dist/cli.js` went from 10,238 to
  3,239 lines. The daemon, which parses frontmatter, is unchanged
  (`dist/server.js` byte-identical).

## Review

Dual review. Both reviewers are general-purpose (they have shell access).
`feature-dev:code-reviewer` was rejected because it has no shell, and
`code-simplifier` because it edits code. Each reviewer worked in its own clone.

- **Regular: With fixes.** The bindings, the fail-on-revert evidence and the
  built CLI against a temp home (frontmatter verbs included) checked out. The
  fix asked for was the DoD's wording; the item text is Cole's, so the
  departures are recorded above instead.
- **Adversarial: Yes.** 151 CLI invocations, from source and from the shipped
  dist copied outside the repo with no `node_modules` and `bun --no-install`,
  gave byte-identical stdout, stderr and exit codes old and new. The new dist
  imports nothing outside itself. Planted faults that put `tree.ts` or a package
  back on the start path were all caught; an unused import and a lazy
  `import("yaml")` pass, correctly, and the bundler inlines the latter.

## Gate

The implementer's and both reviewers' gates exited 0 with 6,540 pass and 0 fail.
