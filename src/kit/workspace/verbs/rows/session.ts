/**
 * The workspace CLI's verbs from `open` to `tail`: opening a session and
 * bringing files into it, the workspace, and the session's state and watch.
 * Rows of `createWorkspaceCli`'s table, which assembles them in order.
 */

import { printJson } from "../../../lib/printJson";
import type { CliClient } from "../client.ts";
import type { createLifecycleCommands } from "../lifecycle.ts";
import { contextPaths, parseTailSince } from "../parse.ts";
import type { createTailCommands } from "../tail.ts";
import { type Row, SESSION } from "./row.ts";

/** What these rows call, from the client and the commands built before the table. */
export type SessionRowNeeds = { noHome: boolean } & Pick<CliClient, "postCmd"> &
  Pick<ReturnType<typeof createLifecycleCommands>, "cmdOpen"> &
  Pick<
    ReturnType<typeof createTailCommands>,
    "cmdState" | "cmdWorkspace" | "cmdImport" | "cmdTail"
  >;

export function sessionRows({
  noHome,
  postCmd,
  cmdOpen,
  cmdState,
  cmdWorkspace,
  cmdImport,
  cmdTail,
}: SessionRowNeeds): Row[] {
  return [
    {
      name: "open",
      flags: ["no-open", "restore", "timeout", "start-timeout"],
      positionals: [{ name: "path", required: false, variadic: true }],
      describe: noHome
        ? "start a session (opens the browser), adding paths; with none, the current folder is added as a set; prints {url, port, session_id, entries}. --restore <id> brings a saved one back; --timeout <seconds> sets the idle close (default 1800); --timeout 0 stands until closed"
        : "start a session (opens the browser), adding paths; prints {url, port, session_id, workspace}; the workspace is the folder holding the one folder given, else the current folder, never a set's folder. --restore <id> brings a saved one back; --timeout <seconds> sets the idle close (default 1800); --timeout 0 stands until closed",
      run: (pos, flags) => cmdOpen(pos, flags),
    },
    {
      name: "add",
      flags: SESSION,
      positionals: [{ name: "path", required: true, variadic: true }],
      describe:
        "add files or folders to the context list (a document, an image, or a folder shown as a set)",
      run: async (pos, _flags, session) => {
        printJson(await postCmd(session, { op: "context.add", paths: contextPaths(pos, "add") }));
      },
    },
    noHome
      ? {
          name: "import",
          flags: [...SESSION, "into"],
          positionals: [{ name: "file", required: true }],
          describe:
            "copy a document into --into <folder> (a set, or a folder in one) and show the copy (what dropping a file does); --into is required",
          run: (pos, flags, session) =>
            cmdImport(
              pos[0] as string,
              session,
              typeof flags.into === "string" ? flags.into : undefined,
            ),
        }
      : {
          name: "import",
          flags: SESSION,
          positionals: [{ name: "file", required: true }],
          describe:
            "copy a document into the workspace folder and show the copy (what dropping a file does)",
          run: (pos, _flags, session) => cmdImport(pos[0] as string, session),
        },
    // No home workspace, no `workspace` verb: there is nothing to print or set.
    ...(noHome
      ? []
      : [
          {
            name: "workspace",
            flags: SESSION,
            positionals: [{ name: "dir", required: false }],
            describe:
              "print the workspace (where drops and new top-level documents land), or set it to a folder",
            run: (pos, _flags, session) => cmdWorkspace(pos[0], session),
          } satisfies Row,
        ]),
    {
      name: "state",
      flags: [...SESSION, "full"],
      positionals: [],
      describe: "the session: context, docs and versions (with paths), tasks, selection, waiting",
      run: (_pos, flags, session) => cmdState(session, flags.full === true),
    },
    {
      name: "tail",
      flags: [...SESSION, "since", "once", "all"],
      positionals: [],
      describe:
        "the session's events (the human's messages with their selection, new tasks, notes) as JSON lines: wrap with Monitor; its last line names the next act. Events that ask nothing of you (the human opening a document) stay off it; --all includes them",
      run: (_pos, flags, session) => {
        const b = typeof flags.since === "string" ? parseTailSince(flags.since) : { since: -1 };
        return cmdTail(session, b.since, {
          once: flags.once === true,
          all: flags.all === true,
          sinceGiven: typeof flags.since === "string",
          ...(b.epoch ? { epoch: b.epoch } : {}),
        });
      },
    },
  ];
}
