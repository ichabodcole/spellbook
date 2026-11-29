/**
 * The workspace CLI's verbs from `say` to `version-delete`: the chat, and
 * proposing, comparing and showing versions. Rows of `createWorkspaceCli`'s
 * table, which assembles them in order.
 */

import { printJson } from "../../../lib/printJson";
import { die } from "../../../wire/errors";
import type { CliClient } from "../client.ts";
import { parseCount, parseSide, parseVersion, STDIN_SILENT, versionBody } from "../parse.ts";
import { type ReadBody, type Row, SESSION, withDoc } from "./row.ts";

/** What these rows call, from the client and the CLI's prose reader. */
export type ChatRowNeeds = Pick<CliClient, "postCmd"> & { readBody: ReadBody };

export function chatRows({ postCmd, readBody }: ChatRowNeeds): Row[] {
  return [
    {
      name: "say",
      flags: [...SESSION, "stdin", "body-file", "via"],
      positionals: [{ name: "text", required: false, variadic: true }],
      describe:
        'post a chat message from the agent (prose: --body-file <path> or --stdin). --via <gesture> says what it came through (default "chat", the kit\'s only one; an app adds its own): a value the app does not list is stored as sent, and the advisory is printed to stderr',
      run: async (pos, flags, session) => {
        const text = await readBody(pos, flags, "say");
        const via = typeof flags.via === "string" ? flags.via : undefined;
        const r = await postCmd(session, { op: "say", text, ...(via ? { via } : {}) });
        if (typeof r.warning === "string") process.stderr.write(`${r.warning}\n`);
        printJson(r);
      },
    },
    {
      name: "working",
      flags: [...SESSION, "for"],
      positionals: [],
      describe: "say you are still on it: silences the waiting nudge, keeps the human's pulse",
      run: async (_pos, flags, session) => {
        const seconds =
          typeof flags.for === "string" ? parseCount(flags.for, "working --for") : undefined;
        printJson(
          await postCmd(session, { op: "working", ...(seconds !== undefined ? { seconds } : {}) }),
        );
      },
    },
    {
      name: "version-new",
      flags: [...SESSION, "doc", "from", "label", "body-file", "stdin"],
      positionals: [],
      describe:
        "make a new version from another (--from vN, default: the active one) and print its path; its text is --body-file <path> or --stdin when given, else a copy to edit (text piped in without --stdin is refused, never dropped)",
      run: async (_pos, flags, session) => {
        const from =
          typeof flags.from === "string" ? parseVersion(flags.from, "--from") : undefined;
        const { body, silent } = await versionBody(flags);
        const r = await postCmd(session, {
          op: "version.new",
          ...withDoc(flags),
          ...(from !== undefined ? { from } : {}),
          ...(typeof flags.label === "string" ? { label: flags.label } : {}),
          ...(body !== undefined ? { body } : {}),
        });
        // A pipe still open but silent was not read: said, so a slow writer's
        // text is never dropped without a word.
        printJson(silent ? { ...r, stdin: STDIN_SILENT } : r);
      },
    },
    {
      name: "activate",
      flags: [...SESSION, "doc"],
      positionals: [{ name: "vN", required: true }],
      describe:
        "make a version the active one (the one the human edits and Save writes); only when the human asks",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "activate",
            version: parseVersion(pos[0] ?? "", "activate"),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "diff",
      flags: [...SESSION, "doc", "context", "patch"],
      positionals: [{ name: "against", required: true }],
      describe:
        "compare the active version with another (vN or 'saved' for the file on disk); --patch for plain unified text",
      run: async (pos, flags, session) => {
        const r = await postCmd(session, {
          op: "diff",
          against: parseSide(pos[0] ?? "", "diff"),
          ...withDoc(flags),
          ...(typeof flags.context === "string"
            ? { context: parseCount(flags.context, "--context") }
            : {}),
        });
        if (flags.patch) process.stdout.write(String(r.unified ?? ""));
        else printJson(r);
      },
    },
    {
      name: "merge",
      flags: [...SESSION, "doc", "hunks"],
      positionals: [{ name: "against", required: true }],
      describe:
        "take changes from another version into the active one (--hunks 1,3; default: all of them)",
      run: async (pos, flags, session) => {
        const against = parseSide(pos[0] ?? "", "merge");
        // Without --hunks this takes every hunk, which is the whole-document
        // merge. The ids come from `diff` and are only valid against the text it
        // saw: the daemon re-diffs and refuses ids it cannot find rather than
        // applying a number to a document that has moved underneath it.
        const listed =
          typeof flags.hunks === "string"
            ? flags.hunks.split(",").map((h) => parseCount(h, "--hunks"))
            : null;
        const hunks =
          listed ??
          (
            (await postCmd(session, { op: "diff", against, ...withDoc(flags) })) as {
              hunks?: { id: number }[];
            }
          ).hunks?.map((h) => h.id) ??
          [];
        printJson(await postCmd(session, { op: "merge", against, hunks, ...withDoc(flags) }));
      },
    },
    {
      name: "show",
      flags: [...SESSION, "doc", "hunk", "against", "quote", "heading"],
      positionals: [],
      describe:
        "scroll the human's view to a change (--hunk <id> from diff, --against vN or saved, default saved), a passage of the active version (--quote 'exact text'), or a heading (--heading 'its text', as a link's #anchor names it: the text, a GitHub slug, or Parent#Child for a repeated one); opens the document for them and says so in the chat",
      run: async (_pos, flags, session) => {
        const hunk = typeof flags.hunk === "string" ? parseCount(flags.hunk, "--hunk") : undefined;
        const quote = typeof flags.quote === "string" ? flags.quote : undefined;
        const heading = typeof flags.heading === "string" ? flags.heading : undefined;
        const named = [
          hunk !== undefined,
          quote !== undefined && quote.trim() !== "",
          heading !== undefined && heading.trim() !== "",
        ].filter(Boolean).length;
        if (named !== 1)
          die(
            "show: name one of --hunk <id> (a change), --quote '<exact text>' (a passage) or --heading '<heading>' (a heading)",
            "usage",
            {
              hint: "run: diff <vN|saved> (each hunk has an id)",
            },
          );
        if (typeof flags.against === "string" && hunk === undefined)
          die("show: --against goes with --hunk: a quote is found in the active version", "usage");
        printJson(
          await postCmd(session, {
            op: "show",
            ...withDoc(flags),
            ...(hunk !== undefined
              ? {
                  hunk,
                  against:
                    typeof flags.against === "string"
                      ? parseSide(flags.against, "--against")
                      : "original",
                }
              : heading !== undefined
                ? { heading }
                : { quote }),
          }),
        );
      },
    },
    {
      name: "version-delete",
      flags: [...SESSION, "doc"],
      positionals: [{ name: "vN", required: true }],
      describe: "remove a version and its file (never the active one: activate another first)",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "version.delete",
            version: parseVersion(pos[0] ?? "", "version-delete"),
            ...withDoc(flags),
          }),
        );
      },
    },
  ];
}
