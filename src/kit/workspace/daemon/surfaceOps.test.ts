// The dispatchers' maps (kit-split-d9): the surface's topic maps, merged, hold
// one handler for every op `handleClientOp` does not answer first, no more and
// no fewer, and no op in two topics, so no op falls into the wrong map or to
// the unknown op's refusal; the merged keys are the case labels of the switch
// they replaced; and an op neither the structure ops nor the map knows, a name
// on `Object.prototype` among them, still gets the refusal with its unchanged
// list. The agent's unknown command keeps its list too. A builder calls
// nothing while it is built, so each is built here from empty parts.
//
// Ported from Story Studio's `daemon/surfaceOps.test.ts`; what differs: our
// ops, our only op answered first (the structure ops), and the agent's
// commands, still one switch here (no agent map to compare).

import { describe, expect, test } from "bun:test";
import type { ClientOp, ServerOp } from "../protocol";
import { SessionError } from "../session";
import { createAgentOps } from "./agentOps.ts";
import { CLIENT_OPS, STRUCTURE_OPS } from "./rules.ts";
import { createChatOps } from "./surfaceOps/chats.ts";
import { createDocumentOps } from "./surfaceOps/documents.ts";
import { createTreeOps } from "./surfaceOps/tree.ts";
import { createSurfaceOps, surfaceOpMap } from "./surfaceOps.ts";
import type { PageSocket } from "./types.ts";

/** The ops `handleClientOp` answers before the map: the structure ops. */
const ANSWERED_FIRST: ReadonlySet<string> = STRUCTURE_OPS;

/** `CLIENT_OPS` as it was on develop at 570b55c1, before the split: the unknown op's list. */
const CLIENT_OPS_BEFORE = [
  "open",
  "open.doc",
  "image.close",
  "edit",
  "select",
  "history.undo",
  "history.redo",
  "say",
  "activate",
  "version.new",
  "version.delete",
  "note.add",
  "note.edit",
  "note.resolve",
  "note.remove",
  "task.create",
  "task.cancel",
  "task.remove",
  "tasks.clear",
  "save",
  "revert",
  "context.add",
  "context.remove",
  "fs.list",
  "fs.same",
  "read",
  "diff",
  "merge",
  "prefs.set",
  "reveal",
  "reveal.version",
  "pick",
  "search",
  "link.open",
  "link.targets",
  "link.headings",
  "link.embeds",
  "link.drop",
  "link.backlinks",
  "profile",
  "link.check",
  "link.graph",
  "close",
  "doc.close",
  "trash.preview",
  "trash",
  "relink",
  "relink.leave",
  "doc.create",
  "folder.create",
  "folder.add",
  "set.make",
  "bundle.create",
  "duplicate",
  "move",
  "rename",
  "import",
  "workspace.set",
];

/** The case labels of `handleClientOp`'s switch on develop at 570b55c1, before the split. */
const SWITCH_CASES_BEFORE = [
  "open",
  "image.close",
  "link.open",
  "open.doc",
  "edit",
  "history.undo",
  "history.redo",
  "select",
  "say",
  "activate",
  "note.add",
  "note.edit",
  "note.resolve",
  "note.remove",
  "task.create",
  "task.cancel",
  "task.remove",
  "tasks.clear",
  "version.delete",
  "version.new",
  "save",
  "doc.close",
  "trash.preview",
  "trash",
  "relink",
  "relink.leave",
  "revert",
  "context.add",
  "reveal",
  "reveal.version",
  "pick",
  "context.remove",
  "read",
  "diff",
  "merge",
  "prefs.set",
  "close",
  "search",
  "link.targets",
  "link.headings",
  "link.embeds",
  "link.drop",
  "link.backlinks",
  "profile",
  "link.check",
  "link.graph",
  "fs.list",
  "fs.same",
];

/** The keys of each topic map, and of the merge, against `CLIENT_OPS` less what is answered first. */
function surfaceKeys(
  topics: Record<string, string[]>,
  merged: string[],
): { missing: string[]; extra: string[]; twice: string[]; answeredFirst: string[] } {
  const want = CLIENT_OPS.filter((op) => !ANSWERED_FIRST.has(op));
  const seen = new Map<string, number>();
  for (const keys of Object.values(topics))
    for (const k of keys) seen.set(k, (seen.get(k) ?? 0) + 1);
  return {
    missing: want.filter((op) => !merged.includes(op)).sort(),
    extra: merged.filter((op) => !want.includes(op)).sort(),
    twice: [...seen]
      .filter(([, n]) => n > 1)
      .map(([k]) => k)
      .sort(),
    answeredFirst: merged.filter((op) => ANSWERED_FIRST.has(op)).sort(),
  };
}

/** Empty parts: each builder destructures its parts' functions and calls none. */
const parts = {
  core: {},
  watching: {},
  saving: {},
  linkFollow: {},
  messages: {},
  prefs: {},
  trash: {},
  imagesIn: {},
  picker: {},
} as never;
const topicKeys = () => ({
  documents: Object.keys(createDocumentOps(parts)),
  chats: Object.keys(createChatOps(parts)),
  tree: Object.keys(createTreeOps(parts)),
});

describe("the surface's ops", () => {
  test("the merged map's keys are CLIENT_OPS, less the structure ops answered first; no op is in two topics", () => {
    expect(surfaceKeys(topicKeys(), Object.keys(surfaceOpMap(parts)))).toEqual({
      missing: [],
      extra: [],
      twice: [],
      answeredFirst: [],
    });
  });

  test("the merged map's keys are the switch's case labels it replaced", () => {
    expect(Object.keys(surfaceOpMap(parts)).sort()).toEqual([...SWITCH_CASES_BEFORE].sort());
  });

  test("the check names a missing, an extra, a doubled and an answered-first op (fixtures, not the tree)", () => {
    const t = topicKeys();
    const documents = t.documents.filter((k) => k !== "save");
    const tree = [...t.tree, "edit", "made.up", "move"];
    const merged = [...new Set([...documents, ...t.chats, ...tree])];
    expect(surfaceKeys({ documents, chats: t.chats, tree }, merged)).toEqual({
      missing: ["save"],
      extra: ["made.up", "move"],
      twice: ["edit"],
      answeredFirst: ["move"],
    });
  });

  test("CLIENT_OPS, the unknown op's list, is unchanged", () => {
    expect([...CLIENT_OPS]).toEqual(CLIENT_OPS_BEFORE);
  });

  test("an unknown op, and one named for Object.prototype, is refused with CLIENT_OPS and the app's verbs", async () => {
    const sent: (ServerOp | { op: string })[] = [];
    const { handleClientOp } = createSurfaceOps({
      ...(parts as object),
      replyRaw: (_ws: PageSocket, frame: ServerOp | { op: string }) => sent.push(frame),
      verbs: new Map([["app.thing", () => null]]),
    } as never);
    const ws = {} as PageSocket;
    for (const op of ["made.up", "constructor", "toString", "__proto__", "hasOwnProperty"])
      await handleClientOp(ws, { op } as unknown as ClientOp, 1);
    await handleClientOp(ws, {} as ClientOp, 2);
    const choices = [...CLIENT_OPS_BEFORE, "app.thing"];
    expect(sent).toEqual([
      ...["made.up", "constructor", "toString", "__proto__", "hasOwnProperty"].map((op) => ({
        op: "error",
        message: `unrecognised op ${JSON.stringify(op)}: nothing was applied`,
        choices,
      })),
      { op: "error", message: "a frame needs an op: nothing was applied", choices },
    ]);
  });
});

describe("the agent's commands", () => {
  test("an unknown command, and one named for Object.prototype, is refused with the unchanged list", async () => {
    const { handleAgentCmd } = createAgentOps({
      ...(parts as object),
      verbs: new Map([["app.thing", () => null]]),
    } as never);
    for (const op of ["made.up", "constructor", "toString", "__proto__"]) {
      const e = await handleAgentCmd({ op } as never).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(SessionError);
      expect((e as SessionError).message).toBe(
        `unrecognised command ${JSON.stringify(op)}: nothing was applied`,
      );
      expect((e as SessionError).status).toBe(400);
      expect((e as SessionError).choices).toEqual([
        "context.add",
        "version.new",
        "say",
        "activate",
        "close",
        "doctor",
        "search",
        "backlinks",
        "link.check",
        "graph",
        "profiles",
        "profile",
        "profile.check",
        "relations",
        "image.describe",
        "image.settings",
        "reveal",
        ...STRUCTURE_OPS,
        "app.thing",
      ]);
    }
  });
});
