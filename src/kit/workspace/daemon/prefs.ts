/**
 * THE DAEMON'S PREFS: the app's preferences, outliving a session's port.
 * Browser storage is keyed by origin, port included, and every session gets
 * a new port, so a pane size kept in localStorage resets at the next `open`.
 * They live beside the sessions instead, shared by every session of the app
 * and the same for every world: per-viewer conveniences, and the app
 * preferences the daemon itself reads (the image import settings,
 * `lib/imageImport.ts`), whose values are checked when set. `boot()`
 * (`../server.ts`) builds it after the kernel and hands it the file. Tier 2
 * of the daemon parts (docs/architecture/workspace-session.md): it takes the
 * kernel, one way.
 */

import { readFileSync } from "node:fs";
import { imagePrefRefusal } from "../../lib/imageImport.ts";
import { writeFileAtomic } from "../../wire/discovery.ts";
import { SessionError } from "../session/errors.ts";
import type { DaemonCore } from "./core.ts";

/** What the prefs are handed: the kernel, and the prefs file, which `boot()` reads too. */
export type PrefsNeeds = {
  core: DaemonCore;
  /** `prefs.json`, beside the sessions root. */
  prefsFile: string;
};

/** The prefs `boot()` builds. */
export type DaemonPrefs = ReturnType<typeof createPrefs>;

export function createPrefs(n: PrefsNeeds) {
  const { core, prefsFile } = n;

  const PREF_KEY = /^[a-z][a-z0-9:._-]{0,63}$/;
  const PREF_VALUE_MAX = 4096;
  const PREF_KEYS_MAX = 64;
  /**
   * Read the prefs fresh. Several sessions can share one folder, each its own
   * daemon, so a copy loaded once at boot and written back whole would erase a
   * key another session wrote since. Every write is therefore read, set one
   * key, write, and every snapshot reads the file. Only well-formed entries
   * survive a read; a bad file reads as empty and is replaced by the next write.
   */
  const readPrefs = (): Record<string, string> => {
    const out: Record<string, string> = {};
    try {
      const raw = JSON.parse(readFileSync(prefsFile, "utf8")) as unknown;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw))
          if (PREF_KEY.test(k) && typeof v === "string" && v.length <= PREF_VALUE_MAX) out[k] = v;
      }
    } catch {
      /* no prefs yet, or unreadable: empty */
    }
    return out;
  };
  /**
   * Set some prefs at once, read fresh and written whole (see `readPrefs`),
   * and tell every page. Refuses a bad key or value, or one key too many,
   * before anything is written. False when nothing changed.
   */
  const setPrefs = (entries: Record<string, string>): boolean => {
    for (const [key, value] of Object.entries(entries)) {
      if (!PREF_KEY.test(key) || typeof value !== "string" || value.length > PREF_VALUE_MAX)
        throw new SessionError(`refused pref ${JSON.stringify(key)}`, 400);
      const why = imagePrefRefusal(key, value);
      if (why) throw new SessionError(why, 400);
    }
    const current = readPrefs();
    const next = { ...current, ...entries };
    if (Object.entries(entries).every(([k, v]) => current[k] === v)) return false;
    if (
      Object.keys(next).length > PREF_KEYS_MAX &&
      Object.keys(next).length > Object.keys(current).length
    )
      throw new SessionError(
        `refused prefs ${Object.keys(entries).join(", ")}: ${PREF_KEYS_MAX} keys already kept`,
        400,
      );
    writeFileAtomic(prefsFile, `${JSON.stringify(next, null, 2)}\n`);
    core.broadcastState();
    return true;
  };

  return { readPrefs, setPrefs };
}
