import type { Artifact } from "@agenteschat/client";
import { isLiveFileKind, useArtifacts } from "@agenteschat/client";
import { relativeTime } from "@agenteschat/client/lib/format";
import { Button, CloseButton, cx, Icon } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useArtifactViewer, useAuthorName } from "@/components/artifacts/viewer-context";
import { DrivePreview } from "@/components/drive/DrivePreview";
import { useOpenLive } from "@/components/live/open";
import { useOrg } from "@/components/org-context";
import { PanelGrip, SIDE_COLUMN_DOCK } from "@/components/PanelGrip";
import { useNow } from "@/hooks/useNow";
import { queryVisible } from "@/lib/activity-dom";
import { leaveAnimated } from "@/lib/leave";
import { recentFilesFilters } from "@/lib/prefetch";
import { STORAGE_KEYS, storage, storedStrings } from "@/lib/storage";
import "./side-column.css";
import { ErrorState } from "@/components/Loading";

/** Files listed before "See all". */
const FILES = 3;

/**
 * The column's header (a panel's, threads.css): its title and the × that closes it, as tall as the conversation's
 * header beside it (`--side-head-h`, set by `SideSheet`), so the lines under the two meet.
 */
export function SideHead({ onClose }: { onClose?: (() => void) | undefined }) {
  const { t } = useTranslation();
  return (
    <header className="channel__header side-col__head">
      <h2 className="channel__title side-col__title">{t("sideColumn.title")}</h2>
      {onClose && <CloseButton className="side-col__close" onClick={onClose} />}
    </header>
  );
}

/**
 * A section of a conversation's right column (a DM's details, a channel's files), headed as the sidebar's own parts
 * are (layout.css `.sidebar__section--part`). The chevron follows the title and count, with the action ("See all")
 * at the row's end. The toggle spans the whole row under the action. Hovering it brightens the words.
 * The header stays on top while the body scrolls. Folding unmounts the body so pictures stop polling.
 * The person's choice applies across conversations (`sideColumnFolded`). A header without children cannot fold.
 */
export function SideSection({
  id,
  title,
  count,
  action,
  children,
  className,
}: {
  /** What the person's fold is kept by. */
  id: string;
  title: string;
  /** How many: a number, or a word for more than the list holds ("50+"). */
  count?: number | string;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const bodyId = useId();
  const [folded, toggle] = useFolded(id);
  const folds = children !== undefined && children !== null && children !== false;
  const open = folds && !folded;
  const words = (
    <>
      <span className="side-sec__title">{title}</span>
      {count !== undefined && <span className="side-sec__count">{count}</span>}
    </>
  );
  return (
    <section className={cx("side-sec", className)} aria-label={title} data-folded={(folds && folded) || undefined}>
      <div className="side-sec__head">
        {folds ? (
          <Button
            variant="ghost"
            className="side-sec__toggle"
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            onClick={toggle}
          >
            {words}
          </Button>
        ) : (
          <span className="side-sec__toggle side-sec__toggle--still">{words}</span>
        )}
        {/* A press on it lands on the toggle's hit area under it. */}
        {folds && <Icon name="chevronDown" size={14} className="side-sec__chev" />}
        {action && <span className="side-sec__action">{action}</span>}
      </div>
      {open && (
        <div id={bodyId} className="side-sec__body">
          {children}
        </div>
      )}
    </section>
  );
}

/** Whether the person folded the section `id`, kept per person and workspace in this browser, and what folds it. */
function useFolded(id: string): [boolean, () => void] {
  const { org, me } = useOrg();
  const key = `${STORAGE_KEYS.sideColumnFolded}.${me.user.id}.${org.id}`;
  const [folded, setFolded] = useState(() => storedStrings(key).includes(id));
  const toggle = () => {
    const rest = storedStrings(key).filter((k) => k !== id);
    storage.set(key, JSON.stringify(folded ? rest : [...rest, id]));
    setFolded(!folded);
  };
  return [folded, toggle];
}

/** What `useRecentFiles` read: the newest files to list, and whether its first read is still out. */
export interface RecentFilesRead {
  shown: Artifact[];
  pending: boolean;
  /** The read failed with nothing to show: reads it again. */
  retry?: (() => void) | undefined;
}

/**
 * The conversation's newest files (a DM is a conversation too), newest change first; blocks and polls stay in their
 * messages (`inDrive: false`). The column reads them once, waits on that read and hands it to `RecentFiles`: two reads
 * of one list hear its answer in turn, so the column's other sections showed a frame before the files pushed them down.
 */
export { recentFilesFilters };

export function useRecentFiles(channelId: string): RecentFilesRead {
  const { org } = useOrg();
  const files = useArtifacts(org.id, recentFilesFilters(channelId));
  return {
    shown: (files.artifacts ?? []).filter((a) => a.inDrive !== false).slice(0, FILES),
    pending: files.isPending,
    retry: files.isError && !files.data ? () => void files.refetch() : undefined,
  };
}

/**
 * The files `useRecentFiles` read: each opens where a file clicked in the conversation does (a live file beside it,
 * the rest in the viewer); "See all" opens the Drive on this conversation's files. None: nothing, unless the section
 * is the column's only one (`alone`), which then says where files will show.
 */
export function RecentFiles({
  channelId,
  files,
  alone = false,
}: {
  channelId: string;
  files: RecentFilesRead;
  alone?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { shown } = files;
  const title = t("sideColumn.files");
  if (shown.length === 0) {
    if (files.pending || (!alone && !files.retry)) return null;
    return (
      <SideSection id="files" title={title}>
        {files.retry ? (
          <ErrorState onRetry={files.retry} />
        ) : (
          <p className="side-sec__empty">{t("sideColumn.filesEmpty")}</p>
        )}
      </SideSection>
    );
  }
  return (
    <SideSection
      id="files"
      title={title}
      action={
        <Link to="/org/$orgId/drive" params={{ orgId: org.id }} search={{ in: channelId }} className="side-sec__all">
          {t("sideColumn.seeAllFiles")}
        </Link>
      }
    >
      <ul className="side-rows">
        {shown.map((a) => (
          <FileLine key={a.id} file={a} />
        ))}
      </ul>
    </SideSection>
  );
}

/**
 * The file itself in small (`DrivePreview`: an image's thumbnail, a document's page, a table's cells), in the faces'
 * place, then its name kept to one line with an ellipsis (the whole name on hover) and when it last changed at the
 * line's end; who changed it under the name.
 */
function FileLine({ file: a }: { file: Artifact }) {
  const { t, i18n } = useTranslation();
  const { me } = useOrg();
  const viewer = useArtifactViewer();
  const openLive = useOpenLive();
  const authorName = useAuthorName();
  const now = useNow(60_000);
  const live = isLiveFileKind(a.kind);
  const who =
    a.updatedBy.type === "person" && a.updatedBy.id === me.user.id ? t("sideColumn.you") : authorName(a.updatedBy);
  return (
    <li>
      <Button
        variant="ghost"
        className="side-row side-row--press"
        // A live file opens beside the conversation, the rest in the viewer (a dialog).
        aria-haspopup={live ? undefined : "dialog"}
        title={a.title}
        onClick={() => (live ? openLive(a.id) : viewer.open(a.id))}
      >
        <DrivePreview artifact={a} size="xs" />
        <span className="side-row__text">
          <span className="side-row__line ac-captop">
            <span className="side-row__title">{a.title}</span>
            <time className="side-row__time" dateTime={a.updatedAt}>
              {relativeTime(t, i18n.language, a.updatedAt, new Date(now))}
            </time>
          </span>
          <span className="side-row__sub side-row__sub--name" title={who}>
            {who}
          </span>
        </span>
      </Button>
    </li>
  );
}

/** How soon after the person's toggle a column that comes or goes glides (a page's first paint never does). */
const MOVED_MS = 600;

/**
 * The docked right column as a sheet of its own (side-column.css): beside the conversation's page on the work's sheet
 * (`pages`), which steps back so both stand on the sidebar's paper, 8 apart, as a file's page and its conversation do.
 * Its handle is the gap between them (`PanelGrip`, its width on `pages`). Opened or closed by hand (`moved`, when the
 * toggle was pressed), it glides in and out at its final width (`leaveAnimated` plays the exit over the chat).
 */
export function SideSheet({
  pages,
  moved,
  children,
}: {
  pages: HTMLElement;
  moved: RefObject<number>;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const head = useRef<{ of: HTMLElement; sheet: HTMLElement; stop: () => void } | null>(null);
  useLayoutEffect(() => {
    const sheet = queryVisible(SIDE_COLUMN_DOCK.panel, pages);
    // Never pressed (0): a page drawn within its first 600 ms of `performance.now()` would read as just toggled.
    const byHand = () => moved.current > 0 && performance.now() - moved.current < MOVED_MS;
    // Only its own glide ends it: what moves inside it (a row coming in) bubbles up here too.
    const entered = (e: AnimationEvent) => {
      if (sheet && e.target === sheet) delete sheet.dataset.entering;
    };
    if (sheet && byHand()) {
      sheet.dataset.entering = "";
      sheet.addEventListener("animationend", entered);
    }
    return () => {
      sheet?.removeEventListener("animationend", entered);
      if (!sheet || !byHand()) return;
      // The grip drops its width as it leaves. The header height already belongs to the sheet.
      sheet.style.setProperty("--side-col-w", `${sheet.offsetWidth}px`);
      leaveAnimated([sheet]);
    };
  }, [pages, moved]);
  // Its header as tall as the page's (`SideHead`), followed as that one grows or another takes its place.
  useLayoutEffect(() => {
    // A message landing changes neither node. Activity disconnects this effect while the page is hidden.
    if (head.current?.of.isConnected && head.current.sheet.isConnected) return;
    head.current?.stop();
    head.current = null;
    const of = queryVisible(":scope > .shell__main > .channel__header", pages);
    const sheet = queryVisible(SIDE_COLUMN_DOCK.panel, pages);
    if (!of || !sheet) return;
    // Putting the height on pages would invalidate inherited styles in every conversation on each switch.
    const fit = (height: number) => {
      const next = `${Math.round(height)}px`;
      if (sheet.style.getPropertyValue("--side-head-h") !== next) sheet.style.setProperty("--side-head-h", next);
    };
    // ResizeObserver delivers the first height before paint, without forcing a layout in the reveal commit.
    const watch =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(([entry]) => fit(entry?.borderBoxSize?.[0]?.blockSize ?? of.offsetHeight))
        : null;
    if (watch) watch.observe(of, { box: "border-box" });
    else fit(of.offsetHeight);
    head.current = { of, sheet, stop: () => watch?.disconnect() };
  });
  useLayoutEffect(
    () => () => {
      head.current?.stop();
      head.current = null;
    },
    [],
  );
  return createPortal(
    <>
      {children}
      <PanelGrip
        work={pages}
        dock={SIDE_COLUMN_DOCK}
        label={t("sideColumn.resize")}
        hint={t("live.conversation.resizeHint")}
        className="side-col-grip"
      />
    </>,
    pages,
  );
}
