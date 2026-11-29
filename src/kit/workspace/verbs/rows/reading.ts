/**
 * The workspace CLI's verbs from `search` to `close`: reading the session's
 * links, graph and profiles, `reveal`, `doctor`, and ending the session. Rows
 * of `createWorkspaceCli`'s table, which assembles them in order.
 */

import { resolve } from "node:path";
import type { FlagValue } from "../../../cli/registry";
import { printJson } from "../../../lib/printJson";
import { die } from "../../../wire/errors";
import type { CliClient } from "../client.ts";
import { docArg, edgeList, parseCount } from "../parse.ts";
import { type Row, SESSION, withDoc } from "./row.ts";

/** What these rows call, from the client. */
export type ReadingRowNeeds = Pick<CliClient, "postCmd">;

export function readingRows({ postCmd }: ReadingRowNeeds): Row[] {
  return [
    {
      name: "search",
      flags: [...SESSION, "limit"],
      positionals: [{ name: "query", required: true, variadic: true }],
      describe:
        "search the context: fuzzy on document names, exact in text, reading each document's ACTIVE version (grep sees only the saved file); --limit n caps the results",
      run: async (pos, flags, session) => {
        const query = pos.join(" ").trim();
        if (query === "") die("search: the query is empty", "usage");
        const limit =
          typeof flags.limit === "string" ? parseCount(flags.limit, "search --limit") : undefined;
        if (limit === 0) die("search: --limit must be at least 1", "usage");
        printJson(
          await postCmd(session, {
            op: "search",
            query,
            ...(limit !== undefined ? { limit } : {}),
          }),
        );
      },
    },
    {
      name: "backlinks",
      flags: [...SESSION, "doc", "edge"],
      positionals: [],
      describe:
        "what links to a document or an image (--doc: a path, or the open one): each link's source, line, target as written and relations, read from each source's ACTIVE version; a bare link has rel [], an embed (![alt](x.png)) has embed: true; bundles lists apart the bundles it is on (an app's boards: name, noun, and each card's id, line, path as written and subpath), which are not canon; edges lists apart the app's own edges that land on it, when it adds any (edge: its kind, raw: the target as written, key: what carries it), counted in edgeCount, not count; --edge a,b keeps those edge kinds only (link: the body links)",
      run: async (_pos, flags, session) => {
        const edge = edgeList(flags.edge, "backlinks");
        printJson(
          await postCmd(session, { op: "backlinks", ...withDoc(flags), ...(edge ? { edge } : {}) }),
        );
      },
    },
    {
      name: "link-check",
      flags: [...SESSION, "edge"],
      positionals: [],
      describe:
        "check the session's links, in sections: dangling (file, line, the link as written, where it looked), proposed (links broken in a version you proposed, made by the agent and never active, as a move's relink rewrites only the active version: the document, doc (its slug), version, line in that version, the link as written, where it looked, suggest (where the target went, when a move or rename explains the break) and act (the fix, one per version: every broken link of vN fixed in ONE new version, version-new --from vN with vN's --label, then the old proposal deleted, version-delete vN); a link the active version has broken too is in dangling alone; counted as problems), unsupported (a scheme nothing here opens, like op:), duplicates (shared file names, each with a suggested rename, never applied), unusedImages (images in an images/ folder that no link or embed reaches, as an undone paste leaves them; never deleted), symmetry (hints: a relation the world's _relations.json declares symmetric, written one way only, the document linked to not linking back; never a problem), headings (links whose document opens but whose #anchor names no heading in it, a link that is only #heading read against its own document, each with the anchor decoded, the target and the nearest remaining heading, often the heading reworded; counted as problems), and ambiguousHeadings (hints: a bare #anchor naming a repeated heading, which lands on the first; write Parent#Child to name one); references (a bundle's references whose file is gone, an app's board cards: the bundle, the card's id, line, path as written, where it looked, and a sentence saying so; counted as problems); edges (the app's own edges that nothing answers and that are written as a path, with an extension or a leading /, ./ or ../, when it adds any: the edge's kind, the target as written, the key that carries it, where it looked, and its line, from and to when found; counted as problems); unresolved (beside edges: the app's edges that nothing answers and that are not written as a path, such as feature/some-slug, a reference in a convention this tool does not know; the same fields; listed, not counted); leaving (only when the app turns it on: the answer then has a leaving section, absent otherwise; links and edges that land on a file the session does not hold (a link to any of the session's own documents never leaves, whichever set it is in): the source, line, the link as written, edge for an app edge, the target, targetShown and targetSet, the label of the set whose folder holds the target; not a problem); every entry carries set, the id of the set its source is in (the innermost, when sets nest), and sets lists those sets in the context's order with their label and total (what the human's sign counts of the set: unresolved and leaving are not in it), what the human's list groups by; noun, when present, is the app's word for a set; unusedImages, symmetry, ambiguousHeadings, unresolved and leaving are kept out of count, which counts link problems only (leaving is never counted anywhere, but is still yours to read: offer to add the files it lands on); --edge a,b keeps those edge kinds only (link: the body links' sections); reports, exits 0",
      run: async (_pos, flags, session) => {
        const edge = edgeList(flags.edge, "link-check");
        printJson(await postCmd(session, { op: "link.check", ...(edge ? { edge } : {}) }));
      },
    },
    {
      name: "graph",
      flags: [
        ...SESSION,
        "focus",
        "hops",
        "rel",
        "untyped",
        "kind",
        "kindless",
        "within",
        "limit",
        "bundles",
        "edge",
      ],
      positionals: [],
      describe:
        "the session's documents and the typed links between them: nodes (path, title, kind, the kind's label, canon, links in and out) and edges (from, to, rel, count; rel [] is an untyped link), read from each document's ACTIVE version. --focus <doc> centres on one, --hops n (0-3, default 1) says how far; --kind a,b keeps documents of those kinds (the matched profile's kind, else the frontmatter type) and drops the rest BEFORE the hop search, so a focus reaches only through those kinds, and documents with no kind go too unless --kindless; --rel a,b keeps links with those relations (--untyped keeps untyped ones too) and keeps every document, though a focus then reaches only along the kept links; --within <folder> keeps one folder; --limit n keeps the n best connected (at most 500). relations and untyped count the links in view before --rel, kinds the documents before --kind; total.links counts links, total.edges folded pairs; warnings says what in the filter matched nothing. --bundles adds the bundles whose type reads references (an app's boards) as nodes of their own kind, not canon (bundle: { noun }), with an edge marked reference: true to each file their cards point at. An app that adds edges of its own has them in edges too, marked edge: <kind> (frontmatter), with edgeKinds counting links per kind (link: the body links); --edge a,b keeps those kinds only",
      run: async (_pos, flags, session) => {
        const list = (v: FlagValue | undefined, what: string): string[] | undefined => {
          if (typeof v !== "string") return undefined;
          const names = v
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s !== "");
          if (names.length === 0) die(`graph ${what}: name at least one`, "usage");
          return names;
        };
        // Relations are read case-folded (`parseRel`), so a filter is too.
        const rel = list(flags.rel, "--rel")?.map((r) => r.toLowerCase());
        const kind = list(flags.kind, "--kind");
        const edge = edgeList(flags.edge, "graph");
        const hops =
          typeof flags.hops === "string" ? parseCount(flags.hops, "graph --hops") : undefined;
        if (hops !== undefined && hops > 3) die("graph --hops: at most 3", "usage");
        const limit =
          typeof flags.limit === "string" ? parseCount(flags.limit, "graph --limit") : undefined;
        if (limit === 0) die("graph --limit: must be at least 1", "usage");
        printJson(
          await postCmd(session, {
            op: "graph",
            ...(typeof flags.focus === "string" ? { focus: docArg(flags.focus) } : {}),
            ...(hops !== undefined ? { hops } : {}),
            ...(rel ? { rel } : {}),
            ...(flags.untyped === true ? { untyped: true } : {}),
            ...(kind ? { kind } : {}),
            ...(flags.kindless === true ? { kindless: true } : {}),
            ...(typeof flags.within === "string" ? { within: resolve(flags.within) } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(flags.bundles === true ? { bundles: true } : {}),
            ...(edge ? { edge } : {}),
          }),
        );
      },
    },
    {
      name: "profiles",
      flags: SESSION,
      positionals: [],
      describe:
        "the world's document profiles (_meta/profiles/<kind>.json, the nearest folder's file winning per kind): each kind with its label and canon (false for a kind the world marks not canon), the file it came from and how many documents match it (and how many of those have warnings), the frontmatter types no profile defines, how many documents have no type, and broken profile files with why",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "profiles" }));
      },
    },
    {
      name: "profile",
      flags: [...SESSION, "doc"],
      positionals: [],
      describe:
        "how one document (--doc: a path, or the open one) matched a profile: its type, kind and canon, the profile's label and the file it came from, its warnings (each with a fix in words), and the fields the profile expects with each one's rule and description; when nothing matched, why; read from its ACTIVE version",
      run: async (_pos, flags, session) => {
        printJson(await postCmd(session, { op: "profile", ...withDoc(flags) }));
      },
    },
    {
      name: "profile-check",
      flags: SESSION,
      positionals: [],
      describe:
        "every profile warning in the session (file, field, rule, what is wrong and a fix in words), read from each document's ACTIVE version, and every broken profile file with why; a warning never blocks a save; reports, exits 0",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "profile.check" }));
      },
    },
    {
      name: "relations",
      flags: SESSION,
      positionals: [],
      describe:
        "the world's relation vocabulary (_meta/profiles/_relations.json, the nearest file winning per relation) and how the links use it: files (each vocabulary file, broken ones with why and the line and column), declared (each relation with its label, means, symmetric, inverse, color, the file and how many links use it there), undeclared (relations links use where a vocabulary is in force but does not declare them), used (every relation in use, by count); a broken file defines nothing until fixed",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "relations" }));
      },
    },
    {
      name: "reveal",
      flags: SESSION,
      positionals: [{ name: "path", required: true }],
      describe:
        "show a path in the file manager; only the session folder and what the context shows, anything else is not_found",
      run: async (pos, _flags, session) => {
        printJson(await postCmd(session, { op: "reveal", path: resolve(pos[0] as string) }));
      },
    },
    {
      name: "doctor",
      flags: SESSION,
      positionals: [],
      describe: "what is worth looking at in this session, each finding saying what to do",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "doctor" }));
      },
    },
    {
      name: "close",
      flags: SESSION,
      positionals: [],
      describe: "shut the session down (the manifest stays, for open --restore)",
      run: async (_pos, _flags, session) => {
        const r = await postCmd(session, { op: "close" });
        printJson({ ok: true, sent: "close", session: r.session });
      },
    },
  ];
}
