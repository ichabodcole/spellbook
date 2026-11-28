// The header row of the centre pane (`DocumentPane.tsx`): the version menu, the
// document's name and its format's icon and chip, Revert and Save, the view
// modes, an app's own view, the line-number toggle and reader mode. Without a
// document, the word "Document", the app's view and reader mode.
//
// Rendered by the pane where the header was. It holds no state and no hook:
// everything it shows and does is the pane's, or the pane's hooks', and is
// handed in (the view buttons' id prefix too, so `useId` stays the pane's).

import {
  BookOpenIcon,
  Columns2Icon,
  FileBracesIcon,
  FileCodeIcon,
  FileTextIcon,
  GitCompareIcon,
  GlassesIcon,
  ListOrderedIcon,
  SaveIcon,
  UndoDotIcon,
} from "lucide-react";
import { type Dispatch, Fragment, type SetStateAction } from "react";
import type { Workspace } from "../context/workspace.ts";
import type { bundleOf } from "../lib/bundles.ts";
import { cn } from "../lib/cn.ts";
import {
  Button,
  DisabledReason,
  disabledReasonProps,
  QUIET_GROUP,
  Separator,
  type useConfirm,
} from "../ui/index.ts";
import type { DiffSide, DocView } from "../workspace/protocol";
import { type CompareFocus, NOTHING_TO_COMPARE, nothingToCompare } from "./CompareView.tsx";
import type { AppView, DocumentPaneSlots, FormatView } from "./DocumentPane.tsx";
import type { VersionIntent } from "./NewVersionDialog.tsx";
import { hasEditor, SPLIT_MIN_PX, type ViewMode } from "./pane.ts";
import { readerStaysLoud } from "./reader.ts";
import type { useSaveRevert } from "./useSaveRevert.ts";
import { VersionMenu } from "./VersionMenu.tsx";

const MODE_BUTTONS: { mode: ViewMode; label: string; icon: typeof FileTextIcon }[] = [
  { mode: "raw", label: "Raw text", icon: FileCodeIcon },
  { mode: "rendered", label: "Rendered", icon: BookOpenIcon },
  { mode: "split", label: "Raw and rendered side by side", icon: Columns2Icon },
  { mode: "compare", label: "Compare with another version", icon: GitCompareIcon },
];

/** The line-number toggle's name. */
export const LINE_NUMBERS_LABEL = "Line numbers";

/** The reader toggle's tooltip, for entering and for leaving. */
export const READER_LABEL = {
  enter: "Reader mode: rendered, with both columns out of the way",
  leave: "Leave reader mode and bring the columns back",
} as const;

/** The disabled split button's tooltip: why it cannot be pressed, not only that it cannot. */
export const SPLIT_TOO_NARROW = `Raw and rendered side by side: the pane is too narrow (split needs ${SPLIT_MIN_PX} px)`;

type SaveRevert = ReturnType<typeof useSaveRevert>;

/** What the header row is given by the pane. */
export type PaneHeaderProps = {
  doc: DocView | null;
  daemon: Pick<Workspace["daemon"], "connection">;
  send: Workspace["daemon"]["send"];
  confirm: ReturnType<typeof useConfirm>["confirm"];
  versionDeleteWarnings: DocumentPaneSlots["versionDeleteWarnings"];
  chooseSide: (side: DiffSide) => void;
  setMode: (picked: ViewMode) => void;
  setNaming: Dispatch<SetStateAction<VersionIntent | null>>;
  onSave: SaveRevert["onSave"];
  onRevert: SaveRevert["onRevert"];
  formatView: FormatView | undefined;
  bundle: ReturnType<typeof bundleOf>;
  isJson: boolean;
  splitView: boolean;
  splitRoom: boolean;
  /** The prefix of the view buttons' reason notes (`disabledReason.tsx`). */
  modeIds: string;
  showing: ViewMode;
  setCompareFocus: Dispatch<SetStateAction<CompareFocus | null>>;
  setPick: Dispatch<SetStateAction<boolean>>;
  appView: AppView | undefined;
  appActive: boolean;
  /** Reader mode (`reader.ts`), its toggle and the fade it puts on the header. */
  reader: boolean;
  toggleReader: () => void;
  fade: string | undefined;
  /** The line-number gutter: offered by the app, and the human's choice. */
  lineNumbers: boolean;
  numbered: boolean;
  toggleNumbered: () => void;
};

export function PaneHeader({
  doc,
  daemon,
  send,
  confirm,
  versionDeleteWarnings,
  chooseSide,
  setMode,
  setNaming,
  onSave,
  onRevert,
  formatView,
  bundle,
  isJson,
  splitView,
  splitRoom,
  modeIds,
  showing,
  setCompareFocus,
  setPick,
  appView,
  appActive,
  reader,
  toggleReader,
  fade,
  lineNumbers,
  numbered,
  toggleNumbered,
}: PaneHeaderProps) {
  // Last in the header, beside the view modes, whether or not a document is open:
  // reader mode is the columns as much as the view, and the way out must be where
  // the way in was. With a document it wraps with the view modes, never alone.
  const readerToggle = (
    <button
      type="button"
      onClick={toggleReader}
      aria-pressed={reader}
      aria-label={READER_LABEL[reader ? "leave" : "enter"]}
      title={READER_LABEL[reader ? "leave" : "enter"]}
      data-slot="reader-toggle"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-sm outline-none",
        "hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/60",
        !doc && "ml-auto",
        reader ? "bg-surface-raised text-ink" : "text-ink-faint",
        fade,
      )}
    >
      <GlassesIcon aria-hidden className="size-3.5" />
    </button>
  );
  // Only where the raw editor is drawn and numbers would be its choice: not in
  // the rendered view (no source lines), not for JSON (always numbered), not
  // over an app's own view.
  const numbersToggle =
    lineNumbers && doc && !isJson && !formatView && !appActive && hasEditor(showing) ? (
      <button
        type="button"
        // A press with the pointer leaves focus where it was, so the caret stays
        // in the editor and the next key types there. The keyboard still reaches
        // the button by Tab and works it with Enter or Space.
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggleNumbered}
        aria-pressed={numbered}
        aria-label={LINE_NUMBERS_LABEL}
        title={numbered ? `${LINE_NUMBERS_LABEL}: on` : `${LINE_NUMBERS_LABEL}: off`}
        data-slot="line-numbers-toggle"
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-sm outline-none",
          "hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/60",
          numbered ? "bg-surface-raised text-ink" : "text-ink-faint",
          fade,
        )}
      >
        <ListOrderedIcon aria-hidden className="size-3.5" />
      </button>
    ) : null;
  const appViewButton = appView ? (
    <button
      type="button"
      onClick={() => appView.onActive(!appActive)}
      aria-pressed={appActive}
      aria-label={appView.label}
      title={appActive ? `${appView.label}: back to the document` : appView.label}
      data-slot="app-view-toggle"
      className={cn(
        "flex size-6 items-center justify-center rounded-sm text-ink-faint outline-none",
        "hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/60",
        appActive && "bg-bg text-ink shadow-sm",
      )}
    >
      {appView.icon}
    </button>
  ) : null;

  return (
    <div
      className={cn(
        "flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-1",
        // The joiner does not resolve conflicts, so one border colour or the other.
        reader ? `${QUIET_GROUP} border-transparent` : "border-edge",
      )}
    >
      {doc ? (
        <>
          <div className={cn("flex min-w-0 items-center gap-2", fade)}>
            <VersionMenu
              versions={doc.versions}
              active={doc.active}
              onActivate={(n) => {
                // An edit still in its pause belongs to the version it was
                // typed in: the client sends it first (`FLUSH_FIRST`).
                send({ op: "activate", doc: doc.slug, version: n });
              }}
              onCompare={(n) => {
                if (daemon.connection === "ended") return;
                chooseSide(n);
                setMode("compare");
              }}
              onNewVersion={setNaming}
              onReveal={(n) => send({ op: "reveal.version", doc: doc.slug, version: n })}
              onDelete={async (n) => {
                const v = doc.versions.find((x) => x.n === n);
                // Asked, because this removes a FILE. The version's own text is
                // the only copy of whatever was tried in it: the original on disk
                // and the active version both survive, but what was written here
                // does not. Anything of the app's that goes with it is named by
                // the app's lines: the daemon lets the human's delete through
                // because this is where that is confirmed.
                const ok = await confirm({
                  title: `Delete ${v?.label?.trim() ? `“${v.label.trim()}”` : `v${n}`}?`,
                  message: `v${n} and its file are removed from this session. The file on disk and the version you are editing are untouched.`,
                  warning: [
                    "Anything written only in this version is lost.",
                    ...(versionDeleteWarnings?.(doc, n) ?? []),
                  ]
                    .filter(Boolean)
                    .join(" "),
                  confirmLabel: "Delete",
                  confirmClassName: "bg-danger text-bg hover:bg-danger/90",
                });
                if (ok) send({ op: "version.delete", doc: doc.slug, version: n });
              }}
            />
            <Separator orientation="vertical" className="my-2 shrink-0" />
            {formatView && bundle?.type.icon ? (
              // A bundle drawn in its app's own view: its type's icon, as its row has.
              <span
                aria-hidden
                data-slot="format-icon"
                className="flex size-3.5 shrink-0 items-center justify-center [&>svg]:size-3.5"
              >
                {bundle.type.icon}
              </span>
            ) : isJson ? (
              <FileBracesIcon aria-hidden className="size-3.5 shrink-0 text-ink-faint" />
            ) : (
              <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-ink-faint" />
            )}
            <span className="truncate text-sm text-ink" title={doc.original}>
              {doc.name}
            </span>
            {formatView && bundle && (
              // What kind of thing this is, as the type names one: `canvas`.
              <span
                data-slot="format-chip"
                className="shrink-0 rounded-sm bg-surface-raised px-1.5 py-px font-mono text-[10.5px] text-ink-dim"
              >
                {bundle.type.label}
              </span>
            )}
          </div>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={onRevert}
              disabled={
                (!doc.dirty && !doc.outsideChanged) ||
                !!doc.missing ||
                daemon.connection === "ended"
              }
              title="Take the file on disk back over your edits"
              className={cn("h-7 gap-1.5 px-2 text-xs", fade)}
            >
              <UndoDotIcon className="size-3.5" />
              Revert
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={onSave}
              disabled={!doc.dirty || daemon.connection === "ended"}
              title={`Save v${doc.active} to ${doc.name}, the file in your folder (⌘S)`}
              className={cn("h-7 gap-1.5 px-2 text-xs", !readerStaysLoud("save", doc) && fade)}
            >
              <SaveIcon className="size-3.5" />
              Save
            </Button>
            <div
              role="toolbar"
              aria-label="How to show this document"
              className={cn("flex items-center gap-0.5 rounded-md bg-surface-raised p-0.5", fade)}
            >
              {MODE_BUTTONS.filter(
                ({ mode: m }) =>
                  (m !== "split" || splitView) &&
                  // JSON is raw text or a comparison; there is nothing to render.
                  (!isJson || m === "raw" || m === "compare"),
              ).map(({ mode: m, label: modeLabel, icon: Icon }) => {
                // A bundle in its app's own view: "raw" is that view, named
                // for the type ("Canvas"), with the type's icon.
                const ownView = m === "raw" && formatView && bundle ? bundle.type : null;
                const label = ownView
                  ? ownView.label.charAt(0).toUpperCase() + ownView.label.slice(1)
                  : modeLabel;
                // Disabled before the click, and the tooltip says why, so the
                // human is not left to guess what would make it work.
                const noRoom = m === "split" && !splitRoom;
                // The comparison is asked of the daemon, which has gone.
                const ended = m === "compare" && daemon.connection === "ended";
                // One version that matches its file: nothing to compare.
                const noCompare = m === "compare" && nothingToCompare(doc);
                const why = noRoom
                  ? SPLIT_TOO_NARROW
                  : ended
                    ? "The session has ended, so there is nothing to compare"
                    : noCompare
                      ? NOTHING_TO_COMPARE
                      : null;
                // Off, it stays in the tab order with its reason as its
                // description (`disabledReason.tsx`), not mouse-only.
                const whyId = `${modeIds}-${m}-why`;
                return (
                  <Fragment key={m}>
                    <button
                      type="button"
                      onClick={() => {
                        if (why) return;
                        if (appActive) appView?.onActive(false);
                        // Opened by the human, a comparison starts on a side
                        // with something to show: the daemon picks it.
                        if (m === "compare" && showing !== "compare") {
                          setCompareFocus(null);
                          setPick(true);
                        }
                        setMode(m);
                      }}
                      {...disabledReasonProps(why, whyId)}
                      aria-pressed={!appActive && showing === m}
                      aria-label={label}
                      title={why ?? label}
                      className={cn(
                        "flex size-6 items-center justify-center rounded-sm text-ink-faint outline-none",
                        "hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/60",
                        "aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:text-ink-faint",
                        !appActive && showing === m && "bg-bg text-ink shadow-sm",
                      )}
                    >
                      {ownView?.icon ? (
                        <span
                          aria-hidden
                          className="flex size-3.5 items-center justify-center [&>svg]:size-3.5"
                        >
                          {ownView.icon}
                        </span>
                      ) : (
                        <Icon aria-hidden className="size-3.5" />
                      )}
                    </button>
                    <DisabledReason reason={why} id={whyId} />
                  </Fragment>
                );
              })}
              {appViewButton}
            </div>
            {numbersToggle}
            {!isJson && readerToggle}
          </div>
        </>
      ) : (
        <span className={cn("text-xs font-medium tracking-wide text-ink-dim uppercase", fade)}>
          Document
        </span>
      )}
      {!doc && appViewButton && (
        <div
          role="toolbar"
          aria-label="How to show the centre"
          className={cn(
            "ml-auto flex items-center gap-0.5 rounded-md bg-surface-raised p-0.5",
            fade,
          )}
        >
          {appViewButton}
        </div>
      )}
      {!doc && readerToggle}
    </div>
  );
}
