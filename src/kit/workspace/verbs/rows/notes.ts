/**
 * The workspace CLI's verbs for notes and tasks, `note` to `task-cancel`.
 * Rows of `createWorkspaceCli`'s table, which assembles them in order.
 */

import { printJson } from "../../../lib/printJson";
import { die } from "../../../wire/errors";
import type { CliClient } from "../client.ts";
import { type ReadBody, type Row, SESSION, withDoc } from "./row.ts";

/** What these rows call, from the client and the CLI's prose reader. */
export type NotesRowNeeds = Pick<CliClient, "postCmd"> & { readBody: ReadBody };

export function notesRows({ postCmd, readBody }: NotesRowNeeds): Row[] {
  return [
    {
      name: "note",
      flags: [...SESSION, "doc", "quote", "stdin", "body-file"],
      positionals: [{ name: "text", required: false, variadic: true }],
      describe:
        "note a passage of the active version (--quote 'exact text'; prose: --body-file or --stdin)",
      run: async (pos, flags, session) => {
        if (typeof flags.quote !== "string" || flags.quote.trim() === "")
          die("note: --quote is required: the exact text the note is about", "usage", {
            hint: "run: state (the active version's path is listed; quote from that file)",
          });
        printJson(
          await postCmd(session, {
            op: "note.add",
            quote: flags.quote,
            body: await readBody(pos, flags, "note"),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "notes",
      flags: [...SESSION, "doc", "full"],
      positionals: [],
      describe:
        "the notes on a document, placed in the active version (--full includes resolved ones)",
      run: async (_pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "notes",
            ...(flags.full ? { all: true } : {}),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "note-edit",
      flags: [...SESSION, "doc", "stdin", "body-file"],
      positionals: [
        { name: "id", required: true },
        { name: "text", required: false, variadic: true },
      ],
      describe:
        "rewrite one of your own notes; its passage stays (prose: --body-file or --stdin). A note the human wrote, or rewrote last, is refused: answer it with note-reply",
      run: async (pos, flags, session) => {
        const [id, ...text] = pos;
        printJson(
          await postCmd(session, {
            op: "note.edit",
            id: id as string,
            body: await readBody(text, flags, "note-edit"),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "note-reply",
      flags: [...SESSION, "doc", "stdin", "body-file"],
      positionals: [
        { name: "id", required: true },
        { name: "text", required: false, variadic: true },
      ],
      describe:
        "answer a note: your reply shows with the note and its words stay as written (prose: --body-file or --stdin)",
      run: async (pos, flags, session) => {
        const [id, ...text] = pos;
        printJson(
          await postCmd(session, {
            op: "note.reply",
            id: id as string,
            body: await readBody(text, flags, "note-reply"),
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "note-resolve",
      flags: [...SESSION, "doc", "reopen"],
      positionals: [{ name: "id", required: true }],
      describe: "mark a note dealt with (--reopen puts it back)",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "note.resolve",
            id: pos[0] as string,
            resolved: !flags.reopen,
            ...withDoc(flags),
          }),
        );
      },
    },
    {
      name: "task",
      flags: [...SESSION, "parent", "stdin", "body-file"],
      positionals: [{ name: "text", required: false, variadic: true }],
      describe:
        "say you have started something; prints the id to finish it with (--parent <id> when delegating for another task)",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "task.create",
            title: await readBody(pos, flags, "task"),
            ...(typeof flags.parent === "string" ? { parent: flags.parent } : {}),
          }),
        );
      },
    },
    {
      name: "task-status",
      flags: SESSION,
      positionals: [
        { name: "id", required: true },
        { name: "status", required: true, variadic: true },
      ],
      describe:
        "say what step a task is on (picks up a human's open task; for work worth watching)",
      run: async (pos, _flags, session) => {
        printJson(
          await postCmd(session, {
            op: "task.status",
            id: pos[0] as string,
            detail: pos.slice(1).join(" "),
          }),
        );
      },
    },
    {
      name: "task-done",
      flags: [...SESSION, "failed", "stdin", "body-file"],
      positionals: [
        { name: "id", required: true },
        { name: "outcome", required: false, variadic: true },
      ],
      describe:
        "mark a task finished, optionally saying what came of it (prose: --body-file <path> or --stdin; --failed marks it failed, and the words say why)",
      run: async (pos, flags, session) => {
        // The outcome is optional; when one is given, it comes from one place.
        const words = pos.slice(1);
        const given =
          words.join("").trim() !== "" ||
          flags.stdin === true ||
          typeof flags["body-file"] === "string";
        const outcome = given ? await readBody(words, flags, "task-done") : "";
        printJson(
          await postCmd(session, {
            op: "task.done",
            id: pos[0] as string,
            ...(outcome ? { outcome } : {}),
            ...(flags.failed ? { failed: true } : {}),
          }),
        );
      },
    },
    {
      name: "task-cancel",
      flags: SESSION,
      positionals: [{ name: "id", required: true }],
      describe: "cancel a task you started or one the human asked for",
      run: async (pos, _flags, session) => {
        printJson(await postCmd(session, { op: "task.cancel", id: pos[0] as string }));
      },
    },
  ];
}
