/**
 * What the workspace CLI's table is made of: a `Row`, the kit's verb as the
 * rows in this folder write it (`createWorkspaceCli` adapts its `run` to the
 * registry's), and the small helpers several rows share. Part of the CLI's
 * start path, so each row module imports only what `../../verbs.ts` imports.
 */

import type { CommandSpec } from "../../../cli/registry";
import type { CliHelpers } from "../../verbs.ts";
import { docArg, type Flags, type KitFlag, type NoHomeFlag } from "../parse.ts";

export type Row = Omit<CommandSpec<KitFlag | NoHomeFlag>, "run" | "rejectHint"> & {
  run: (pos: string[], flags: Flags, session: string | undefined) => unknown;
};

/** Prose from exactly one of: the arguments, `--stdin`, `--body-file` (`createWorkspaceCli`'s). */
export type ReadBody = CliHelpers["readBody"];

export const SESSION = ["session"] as const satisfies readonly KitFlag[];
export const withDoc = (flags: Flags) =>
  typeof flags.doc === "string" ? { doc: docArg(flags.doc) } : {};
