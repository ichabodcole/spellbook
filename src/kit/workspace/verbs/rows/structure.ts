/**
 * The workspace CLI's verbs from `new-doc` to `image-settings`: making and
 * moving documents and folders, relinking, and images. Rows of
 * `createWorkspaceCli`'s table, which assembles them in order.
 */

import { basename, dirname, resolve } from "node:path";
import { printJson } from "../../../lib/printJson";
import type { CliClient } from "../client.ts";
import { pathArg } from "../parse.ts";
import { type Row, SESSION } from "./row.ts";

/** What these rows call, from the client. */
export type StructureRowNeeds = { noHome: boolean } & Pick<CliClient, "postCmd">;

export function structureRows({ noHome, postCmd }: StructureRowNeeds): Row[] {
  return [
    {
      name: "new-doc",
      flags: SESSION,
      positionals: [{ name: "path", required: true }],
      describe: noHome
        ? "create an empty document at <path> (its folder must be a set or a folder in one)"
        : "create an empty document (its folder must be a set, a folder in one, or the workspace)",
      run: async (pos, _flags, session) => {
        const abs = pathArg(pos[0] as string, "new-doc");
        printJson(
          await postCmd(session, { op: "doc.create", dir: dirname(abs), name: basename(abs) }),
        );
      },
    },
    {
      name: "new-folder",
      flags: SESSION,
      positionals: [{ name: "path", required: true }],
      describe: noHome
        ? "create a folder at <path> inside a set or a folder in one"
        : "create a folder inside a set, or in the workspace as a new set",
      run: async (pos, _flags, session) => {
        const abs = pathArg(pos[0] as string, "new-folder");
        printJson(
          await postCmd(session, { op: "folder.create", dir: dirname(abs), name: basename(abs) }),
        );
      },
    },
    {
      name: "rename",
      flags: [...SESSION, "update-links"],
      positionals: [
        { name: "path", required: true },
        { name: "name", required: true },
      ],
      describe:
        "rename a document or folder in place; prints `broken`, the links the rename broke (each document, line, the link as written and as it would be written) (wiki links it broke under `wiki`, never rewritten), which `relink` updates, or with --update-links updates them in the same act and prints them as `links`",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "rename",
            path: resolve(pos[0] as string),
            name: pos[1] as string,
            ...(flags["update-links"] === true ? { updateLinks: true } : {}),
          }),
        );
      },
    },
    {
      name: "move",
      flags: [...SESSION, "update-links"],
      positionals: [
        { name: "path", required: true },
        { name: "into", required: true },
      ],
      describe:
        "move a document or folder into another folder (a real move on disk); prints `broken`, the links the move broke (wiki links it broke under `wiki`, never rewritten), which `relink` updates, or with --update-links updates them in the same act and prints them as `links`",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "move",
            path: resolve(pos[0] as string),
            into: resolve(pos[1] as string),
            ...(flags["update-links"] === true ? { updateLinks: true } : {}),
          }),
        );
      },
    },
    {
      name: "relink",
      flags: SESSION,
      positionals: [],
      describe:
        "update the links the last rename, move or set made from a document broke (its `broken`), each rewritten from its own document with its label, ?rel= and #anchor kept, as part of that act: one undo puts back both. Refused once anything else has changed the context's shape. A document open with unsaved edits keeps them, unsaved",
      run: async (_pos, _flags, session) => {
        printJson(await postCmd(session, { op: "relink" }));
      },
    },
    {
      name: "describe-image",
      flags: [...SESSION, "source", "label"],
      positionals: [{ name: "image", required: true }],
      describe:
        "start an image's description: writes its sidecar <image>.md beside it (type: image, --source user|web and that origin's fields, default user) and prints a new version's path to write the description into",
      run: async (pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "image.describe",
            image: resolve(pos[0] as string),
            ...(typeof flags.source === "string" ? { source: flags.source } : {}),
            ...(typeof flags.label === "string" ? { label: flags.label } : {}),
          }),
        );
      },
    },
    {
      name: "image-settings",
      flags: [...SESSION, "format", "quality", "max-side"],
      positionals: [],
      describe:
        "the app's image import settings, the same for every session: how an image the user drops or pastes in is written. With no flags, prints them; --format keep|webp, --quality 1-100 (WebP, and a JPEG made smaller), --max-side <px>|none (the longest side, never enlarged) set the ones given. The user's preference: change it only when they ask; the change is said in their chat",
      run: async (_pos, flags, session) => {
        printJson(
          await postCmd(session, {
            op: "image.settings",
            ...(typeof flags.format === "string" ? { format: flags.format } : {}),
            ...(typeof flags.quality === "string" ? { quality: flags.quality } : {}),
            ...(typeof flags["max-side"] === "string" ? { maxSide: flags["max-side"] } : {}),
          }),
        );
      },
    },
  ];
}
