/**
 * THE DAEMON'S NATIVE PICKER: the system's file dialog, one at a time, for
 * the app (`pickGuarded`) and for the page (`openPicker`). `boot()`
 * (`../server.ts`) builds it where its code ran, before the surface's
 * messages; it has no timers. Tier 3 of the daemon parts
 * (docs/architecture/workspace-session.md): it takes the kernel.
 */

import { statSync } from "node:fs";
import { type PickKind, parsePickerOutput, pickerCommand, wasCancelled } from "../picker";
import type { PickWant, ServerOp } from "../protocol";
import { SessionError, tilde, type WorkspaceSession } from "../session";
import type { DaemonCore } from "./core.ts";
import { messageOf } from "./rules.ts";
import type { WorkspaceDaemonOptions } from "./types.ts";

/** What the picker is handed: the kernel, `boot()`'s values, `addPaths`, and an arrow to what is built later. */
export type PickerNeeds = {
  core: DaemonCore;
  session: WorkspaceSession;
  opts: Pick<WorkspaceDaemonOptions, "pick">;
  app: { name: string };
  /** The platform the dialog is for. */
  platform: string;
  /** Where a Linux zenity is (`boot()`'s, which also says in the state whether there is a picker). */
  zenity: string | null;
  /** Add the paths chosen to the context (`boot()`'s shared act). */
  addPaths: (paths: string[]) => unknown;
  /** Answer one socket, echoing the request's id. */
  replyRaw: (
    ws: import("bun").ServerWebSocket<unknown>,
    frame: ServerOp | { op: string },
    requestId: string | number | undefined,
  ) => void;
};

/** The picker part `boot()` builds. */
export type DaemonPicker = ReturnType<typeof createPicker>;

export function createPicker(n: PickerNeeds) {
  const { core, session, opts, app, platform, zenity, addPaths, replyRaw } = n;
  const { touch } = core;

  // --- the native picker (one dialog at a time) ---------------------------------
  //
  // A modal dialog owns the human's attention, and a second one behind the
  // first cannot be seen or dismissed, so a request while one is open is
  // refused in words rather than queued.
  let pickerOpen = false;
  const nativePick = async (
    kind: PickKind,
    prompt: string,
    defaultName?: string,
  ): Promise<{ paths: string[]; cancelled: boolean }> => {
    const cmd = pickerCommand(platform, kind, prompt, zenity, defaultName);
    if (!cmd)
      throw new SessionError(
        `no file picker on this system (${platform}): type the path instead`,
        409,
      );
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    const paths = parsePickerOutput(out);
    if (paths.length === 0 && !wasCancelled(code, out))
      throw new SessionError(`the file picker failed (exit ${code})`, 409);
    return { paths, cancelled: paths.length === 0 };
  };
  /** The app's request for a dialog: the same one-at-a-time rule, refused as a conflict. */
  const pickGuarded = async (
    kind: PickKind,
    prompt: string,
    defaultName?: string,
  ): Promise<{ paths: string[]; cancelled: boolean }> => {
    if (pickerOpen) throw new SessionError("a file picker is already open", 409);
    pickerOpen = true;
    try {
      const r = await (opts.pick ?? nativePick)(kind, prompt, defaultName);
      touch();
      return r;
    } finally {
      pickerOpen = false;
    }
  };

  const isDirectory = (p: string) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const openPicker = async (
    ws: import("bun").ServerWebSocket<unknown>,
    want: PickWant,
    rid: string | number | undefined,
  ) => {
    const reply = (w: import("bun").ServerWebSocket<unknown>, f: ServerOp | { op: string }) =>
      replyRaw(w, f, rid);
    if (pickerOpen) {
      reply(ws, { op: "error", message: "a file picker is already open" });
      return;
    }
    const kind: PickKind = want === "context-file" || want === "choose-file" ? "file" : "folder";
    const prompt =
      want === "context-folder"
        ? `Choose a folder to add to ${app.name}`
        : want === "choose-folder"
          ? "Choose a folder"
          : want === "choose-file"
            ? "Choose the file to add where it is"
            : `Choose documents to add to ${app.name}`;
    pickerOpen = true;
    try {
      const { paths } = await (opts.pick ?? nativePick)(kind, prompt);
      touch(); // a human stood at a dialog; the session is not idle
      if (want === "choose-folder" || want === "choose-file") {
        // Only the asker learns what was chosen (`chosen`), named as the
        // context names it (a realpath of a place it shows is that place);
        // nothing is added. A file asked for is never a folder, whatever the
        // dialog let through: a folder alone is refused in words.
        const kept = paths.filter((p) => want === "choose-folder" || !isDirectory(p));
        if (kept.length === 0 && paths.length > 0) {
          reply(ws, {
            op: "error",
            message: `${tilde(paths[0] as string)} is a folder, not a file: choose the file itself`,
          });
          return;
        }
        const named = kept.map((p) => session.places.namedAsContext(p));
        reply(ws, { op: "chosen", paths: named, cancelled: named.length === 0 });
        return;
      }
      // Nothing chosen is a cancelled dialog: nothing said.
      if (paths.length > 0) addPaths(paths);
    } catch (e) {
      reply(ws, { op: "error", message: messageOf(e) });
    } finally {
      pickerOpen = false;
    }
  };

  return { pickGuarded, openPicker };
}
