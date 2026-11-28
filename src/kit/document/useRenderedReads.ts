// WHAT THE RENDERED VIEW READS in the centre pane: the backlinks for its foot,
// what its embeds show, and the document's profile for the frontmatter
// header, with the disk-change cue (`context.changed`) that asks for the
// profile again. A hook of `DocumentPane`'s, called where this section sat in
// it, so the hooks keep their order: the backlinks' effect, the embeds', the
// `context.changed` listener, the profile's. It owns the state they set.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Workspace } from "../context/workspace.ts";
import type { Backlinks as BacklinksData, DocumentProfile, EmbedView } from "../workspace/protocol";
import type { EmbedSource } from "./embeds.tsx";
import type { ViewMode } from "./pane.ts";

/** How long the backlinks wait after a change before asking: a burst of snapshots is one ask. */
const BACKLINKS_PAUSE_MS = 150;

/** No embed answered yet: one map, so the view is not redrawn for nothing. */
const NO_EMBEDS: ReadonlyMap<string, EmbedView> = new Map();

export function useRenderedReads({
  w,
  daemon,
  slug,
  showing,
  isJson,
  send,
}: {
  w: Pick<Workspace, "state">;
  daemon: Pick<Workspace["daemon"], "request" | "connection" | "imageUrl" | "onFrame" | "texts">;
  slug: string | undefined;
  showing: ViewMode;
  isJson: boolean;
  send: Workspace["daemon"]["send"];
}) {
  const { request } = daemon;
  // What links here, for the foot of the rendered view. Asked for when the
  // document changes and again whenever the snapshot does (an edit or a save in
  // another document can add or remove one), a beat later so a burst of
  // snapshots is one ask. The daemon re-reads only the documents that changed, so
  // asking is cheap; an answer equal to the last is not set again.
  const [backlinks, setBacklinks] = useState<BacklinksData | null>(null);
  const lastBacklinks = useRef("");
  const readingRendered = showing !== "raw";
  const live = daemon.connection === "open";
  const snapshot = w.state;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new snapshot is the trigger to ask again.
  useEffect(() => {
    if (slug === undefined || !readingRendered || !live) return;
    let current = true;
    const t = setTimeout(() => {
      request({ op: "link.backlinks", doc: slug })
        .then((frame) => {
          if (!current) return;
          const {
            op: _op,
            requestId: _rid,
            ...data
          } = frame as unknown as BacklinksData & {
            op: string;
            requestId?: unknown;
          };
          const key = JSON.stringify(data);
          if (key === lastBacklinks.current) return;
          lastBacklinks.current = key;
          setBacklinks(data);
        })
        // The list is a convenience: a refusal (the document went) leaves it as it was.
        .catch(() => {});
    }, BACKLINKS_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [slug, readingRendered, live, request, snapshot]);
  // What the document's embeds show (`![alt](x.png)`): the targets the rendered
  // view found, asked about when they change and again on a new snapshot (an
  // image added, replaced or removed), a beat later, as the backlinks are. An
  // answer equal to the last is not set again, so the images do not redraw.
  const [embedTargets, setEmbedTargets] = useState<string[]>([]);
  const embedKey = embedTargets.join("\n");
  const onEmbedTargets = useCallback((targets: string[]) => {
    setEmbedTargets((was) => (was.join("\n") === targets.join("\n") ? was : targets));
  }, []);
  const [embedViews, setEmbedViews] = useState<{
    doc: string;
    views: ReadonlyMap<string, EmbedView>;
  } | null>(null);
  const lastEmbeds = useRef("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new snapshot is the trigger to ask again.
  useEffect(() => {
    if (slug === undefined || !readingRendered || !live || embedKey === "") return;
    let current = true;
    const t = setTimeout(() => {
      request({ op: "link.embeds", doc: slug, targets: embedKey.split("\n") })
        .then((frame) => {
          if (!current) return;
          const { embeds } = frame as unknown as { embeds: EmbedView[] };
          const key = `${slug}\0${JSON.stringify(embeds)}`;
          if (key === lastEmbeds.current) return;
          lastEmbeds.current = key;
          setEmbedViews({ doc: slug, views: new Map(embeds.map((e) => [e.target, e])) });
        })
        // A refusal (the document went) leaves the placeholders as they were.
        .catch(() => {});
    }, BACKLINKS_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [slug, readingRendered, live, request, snapshot, embedKey]);
  const { imageUrl } = daemon;
  const embeds = useMemo<EmbedSource>(
    () => ({
      views: embedViews && embedViews.doc === slug ? embedViews.views : NO_EMBEDS,
      // The 1024 px thumbnail for reading: a photograph is megabytes, and the
      // column is narrower than that. A GIF is drawn from the file, so it
      // still moves; the viewer always shows the file.
      src: (v) =>
        v.type === "image/gif"
          ? imageUrl(v.path, { stamp: v.stamp })
          : imageUrl(v.path, { stamp: v.stamp, thumb: 1024 }),
      open: (path) => send({ op: "open", path }),
    }),
    [embedViews, slug, imageUrl, send],
  );
  // The document's profile, for the frontmatter header: its kind's label and
  // its warnings. Read by the daemon from the ACTIVE VERSION, as the agent's
  // `profile` and `profile-check` verbs read it, so the chip and the agent
  // agree about the text on screen. Asked again, a beat later, after a snapshot
  // (a save, another version made active), after this viewer's own edit is
  // sent (`texts`: a plain edit sends no snapshot), and after the daemon says
  // something on disk changed (`context.changed`: a profile file saved, here or
  // outside). A JSON document has no frontmatter to match, and is not asked about.
  const [profile, setProfile] = useState<DocumentProfile | null>(null);
  const lastProfile = useRef("");
  const [diskChanged, setDiskChanged] = useState(0);
  const onDaemonFrame = daemon.onFrame;
  useEffect(
    () =>
      onDaemonFrame((f) => {
        if (f.op === "context.changed") setDiskChanged((n) => n + 1);
      }),
    [onDaemonFrame],
  );
  const edits = daemon.texts;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each cue (snapshot, edit, disk change) is a trigger to ask again.
  useEffect(() => {
    if (slug === undefined || isJson || !readingRendered || !live) return;
    let current = true;
    const t = setTimeout(() => {
      request({ op: "profile", doc: slug })
        .then((frame) => {
          if (!current) return;
          const {
            op: _op,
            requestId: _rid,
            ...data
          } = frame as unknown as DocumentProfile & { op: string; requestId?: unknown };
          const key = JSON.stringify(data);
          if (key === lastProfile.current) return;
          lastProfile.current = key;
          setProfile(data);
        })
        // A convenience, like the backlinks: a refusal leaves the header as it was.
        .catch(() => {});
    }, BACKLINKS_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [slug, isJson, readingRendered, live, request, snapshot, edits, diskChanged]);
  return { backlinks, embeds, onEmbedTargets, profile };
}
