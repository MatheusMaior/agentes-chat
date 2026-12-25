import type { ArtifactContent, ArtifactDetail } from "@agenteschat/client";
import {
  isLiveFileKind,
  useArtifact,
  useArtifactBlob,
  useArtifactVersions,
  useChannels,
  useSaveArtifact,
} from "@agenteschat/client";
import { artifactText, KIND_ICON } from "@agenteschat/client/lib/artifacts";
import { artifactPlace } from "@agenteschat/client/lib/drive";
import { errorText } from "@agenteschat/client/lib/errors";
import { fileIcon, formatBytes, isPreviewImage, mediaKindOfArtifact, previewKind } from "@agenteschat/client/lib/files";
import { keepWhole, relativeTime } from "@agenteschat/client/lib/format";
import type { OpenTarget } from "@agenteschat/client/lib/notifications";
import { can } from "@agenteschat/client/lib/permissions";
import {
  Alert,
  Button,
  Chip,
  CloseButton,
  cx,
  DetailsDialog,
  Field,
  FormActions,
  Input,
  KindMark,
  Locked,
  Menu,
  MenuItem,
  MoreMenu,
} from "@agenteschat/ui";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { type ReactNode, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { MenuEntries } from "@/components/DesktopMenus";
import { UploadProgress } from "@/components/drive/DriveUploads";
import { ErrorState, LoadingList } from "@/components/Loading";
import { ViewerCommentsButton } from "@/components/live/media/ViewerBits";
import { ViewerComments } from "@/components/live/media/ViewerComments";
import { FilePanelContext, openLivePage } from "@/components/live/open";
import { useOrg } from "@/components/org-context";
import { PlaceLink } from "@/components/PlaceLink";
import { useMatchMedia } from "@/hooks/useMatchMedia";
import { Trans } from "@/i18n/Trans";
import { copyText, type MenuEntry } from "@/lib/context-menu";
import { lazyDialog } from "@/lib/lazy-dialog";
import type { FilePanelPlace } from "@/lib/open-param";
import { useToast } from "@/lib/toast";
import { type DownloadFormat, useArtifactDownload, useArtifactEntries, useDeleteArtifact } from "./ArtifactActions";
import { fileSaver } from "./fileSaver";
import { markColor } from "./kind-mark";
import { useDriveUpload, useFilePicker } from "./Upload";
import { FileLock, useAuthorName, type ViewerCommentsAt, type ViewerItem } from "./viewer-context";
import { ArtifactContentView, TableEditor } from "./views";

export {
  ArtifactViewerProvider,
  artifactLink,
  ImageSet,
  useArtifactViewer,
  useAuthorName,
  useMaybeArtifactViewer,
  type ViewerCommentsAt,
  type ViewerItem,
} from "./viewer-context";
export { fileSaver };

/** Where the viewer is a phone's full-screen sheet (DetailsDialog's CSS): "2 de 4" leads the line under the title. */
const SHEET_QUERY = "(max-width: 640px)";
/** Where the comments take the whole viewer (media.css): they open only when asked, never over the file by default. */
const NARROW_QUERY = "(max-width: 760px)";

/** A live file opened from inside the viewer, over it (the live editor comes only then). */
const FilePanel = lazyDialog(() => import("@/components/live/FilePanel").then((m) => m.FilePanel));

export function ArtifactViewer({
  id,
  version,
  set,
  comments,
  onVersion,
  onMove,
  onClose,
}: {
  id: string;
  version?: number | undefined;
  /** The pictures it moves through (`ImageSet`): ‹ and › on the stage's sides, ← and →, a swipe, "2 de 4". */
  set?: ViewerItem[] | undefined;
  /** A picture, a video, a PDF or a page: opens with its comments open (ADR 0208). */
  comments?: ViewerCommentsAt | undefined;
  onVersion: (version: number | undefined) => void;
  onMove: (item: ViewerItem) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const authorName = useAuthorName();
  const channels = useChannels(org.id);
  const query = useArtifact(org.id, id, version);
  const [editing, setEditing] = useState(false);
  const remover = useDeleteArtifact(onClose);
  const fileEntries = useArtifactEntries();
  const a = query.data;
  const navigate = useNavigate();
  const search = useRouterState({ select: (s) => s.location.search }) as Record<string, unknown>;
  const searchArtifact = search.artifact;
  // Opened before its kind was known (a link, a notification): a live file goes to its own page (ADR 0196 §9), in
  // place of the Drive's link to it when that is what opened it.
  const liveId = a && isLiveFileKind(a.kind) ? a.id : null;
  useEffect(() => {
    if (!liveId) return;
    onClose();
    openLivePage(navigate, org.id, liveId, { version, replace: searchArtifact === liveId });
  }, [liveId, onClose, navigate, org.id, version, searchArtifact]);
  const channel = a?.channelId ? channels.data?.find((c) => c.id === a.channelId) : undefined;
  const old = a ? a.shownVersion < a.version : false;
  const uploader = useDriveUpload((saved) => {
    toast.show(t("artifacts.saved", { version: saved.version }));
    onVersion(undefined);
  });
  const [uploadHidden, setUploadHidden] = useState(false);
  const downloads = useArtifactDownload();
  const picker = useFilePicker({
    label: t("files.uploadVersion"),
    onFiles: (files) => {
      setUploadHidden(false);
      if (a) void uploader.upload(files.slice(0, 1), { artifactId: a.id });
    },
  });
  const save = (format?: DownloadFormat) => {
    if (a) void downloads.save(a, format, a.shownVersion, a.content);
  };
  const download = () => save();
  const formats = a ? downloads.formats(a.kind) : [];
  // The whole text of what's shown (a text or code file, a document, a page's source), copied in one click.
  const text = a && !editing ? artifactText(a.content) : undefined;
  // "Edit as spreadsheet" over a table is its one Edit; here only for who may not make files. A document is a live file
  // edited on its own page (ADR 0200).
  const canEditNow = Boolean(a?.canEdit && !old && !editing && a?.kind === "table" && !can(org, "upload_files"));
  // A snapshot (a screenshot, a photo) has no versions: no history beside it, no "Enviar nova versão" (ADR 0019).
  const versioned = a?.versioned !== false;
  const canUploadVersion = Boolean(a?.canEdit && !old && a?.kind === "file" && versioned);
  // A picture or a video: its stage takes the frame's height, with its zoom or its player.
  const image =
    a?.content.kind === "file" && (previewKind(a.content.contentType) === "video" || isPreviewImage(a.content));
  // The versions open from the name's menu, as the right column (in the comments' place while they show).
  const [versionsOpen, setVersionsOpen] = useState(false);
  const sideVersions = versioned && versionsOpen;
  // A picture, a video, a PDF or a page has comments (ADR 0208): "Comentários" opens them as the right column, in
  // place of the versions while open. A PDF or a page then takes the whole viewer too, drawn here with their pins.
  const media = a ? mediaKindOfArtifact(a) : null;
  // The comments open with the file, beside it: an empty card says there are none yet and takes the first one. Where
  // they would cover the file (a narrow window), one that already has comments opens with them, as it stood when it
  // opened (a comment arriving later never moves the file under whoever is looking at it). From then on it is the
  // person's choice.
  const narrow = useMatchMedia(NARROW_QUERY);
  const [talkChoice, setTalkOpen] = useState<boolean | null>(comments ? true : null);
  const openedWith = useRef<{ id: string; comments: boolean } | null>(null);
  const commented = Boolean(media) && (!narrow || (a?.conversation?.count ?? 0) > 0);
  // Settled once the file is read (a card's older copy of it may not count the last comments yet).
  if (a && !query.isFetching && openedWith.current?.id !== a.id) {
    openedWith.current = { id: a.id, comments: commented };
  }
  const talkOpen = talkChoice ?? (a && openedWith.current?.id === a.id ? openedWith.current.comments : commented);
  const filled = image || media === "pdf" || media === "page";
  const focusVersions = () =>
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".artifact-viewer__versions button")?.focus());
  // Where this picture is among its message's, and the ones beside it.
  const at = set ? set.findIndex((i) => i.id === id) : -1;
  const prev = at > 0 ? set?.[at - 1] : undefined;
  const next = at >= 0 ? set?.[at + 1] : undefined;
  const [moved, setMoved] = useState<"prev" | "next" | null>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  // A live file clicked inside (a document in a video's comments) opens in the side panel over the viewer, as a thread
  // does over its channel, instead of on its own page behind the viewer; closing it shows the viewer again.
  const [over, setOver] = useState<{ place: FilePanelPlace; box: Element } | null>(null);
  const openOver = useCallback(
    (fileId: string, version?: number) => {
      const box = viewerRef.current?.closest(".ac-details");
      if (box) return setOver({ place: { fileId, ...(version ? { version } : {}) }, box });
      onClose();
      openLivePage(navigate, org.id, fileId, { version });
    },
    [onClose, navigate, org.id],
  );
  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const move = (dir: 1 | -1) => {
    const item = dir === 1 ? next : prev;
    if (!item) return;
    flushSync(() => {
      setMoved(dir === 1 ? "next" : "prev");
      onMove(item);
    });
    // The focus stays in the viewer: what had it left with the old picture (its stage, or the button that ran out at
    // the first or the last one), so it goes to a button that moves on.
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const [ahead, back] = dir === 1 ? [nextRef, prevRef] : [prevRef, nextRef];
    (ahead.current ?? back.current)?.focus();
  };
  const moveRef = useRef(move);
  moveRef.current = move;
  const many = at >= 0;
  // "2 de 4": under the picture, or leading the line under the title on a phone's sheet.
  const place = many && set ? t("files.nav.place", { index: at + 1, count: set.length }) : null;
  const sheet = useMatchMedia(SHEET_QUERY);
  // ← and → wherever the focus is in the viewer; a zoomed picture takes them first, to move around in it.
  useEffect(() => {
    if (!many) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (!viewerRef.current?.closest('[role="dialog"]')?.contains(e.target as Node)) return;
      e.preventDefault();
      moveRef.current(e.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [many]);
  const openVersions = versioned
    ? () => {
        setTalkOpen(false);
        setVersionsOpen(true);
        focusVersions();
      }
    : undefined;
  // What this view adds to the file's menu: the text whole, a new version of an upload, a table's edit.
  const extras: MenuEntry[] = a
    ? [
        ...(text
          ? ([
              {
                kind: "item",
                id: "copy-text",
                label: t("contextMenu.copyText"),
                icon: "copy",
                run: () => void copyText(text, () => toast.show(t("contextMenu.textCopied"))),
              },
            ] satisfies MenuEntry[])
          : []),
        ...(canUploadVersion
          ? ([
              {
                kind: "item",
                id: "upload-version",
                label: uploader.busy ? t("files.uploadingVersion") : t("files.uploadVersion"),
                icon: "upload",
                disabled: uploader.busy,
                run: picker.open,
              },
            ] satisfies MenuEntry[])
          : []),
        ...(canEditNow
          ? ([
              { kind: "item", id: "edit", label: t("artifacts.edit"), icon: "edit", run: () => setEditing(true) },
            ] satisfies MenuEntry[])
          : []),
      ]
    : [];
  // The ⋯, as a live file's: Copiar link, where it was posted, what this view adds (before Versões and the trash),
  // Versões, Lixeira. Share is the head's own button, in the menu too on a phone, where the head has no room for it.
  const fileMenu = (file: ArtifactDetail) => {
    const list = fileEntries(file, {
      onVersions: openVersions,
      onDelete: () => remover.ask(file),
      share: sheet,
    });
    const cut = list.findIndex((e) => e.kind === "separator" || (e.kind === "item" && e.id === "versions"));
    list.splice(cut < 0 ? list.length : cut, 0, ...extras);
    return list;
  };
  // On the head's right what is used while looking, the comments and Baixar, then Share and the ⋯, as a live file's.
  const actions = a && (
    <>
      {media && (
        <ViewerCommentsButton
          artifact={a}
          open={talkOpen}
          onToggle={() => {
            if (!talkOpen) setVersionsOpen(false);
            setTalkOpen(!talkOpen);
          }}
        />
      )}
      {a.kind === "file" ? (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="download"
          className="artifact-download"
          aria-label={t("artifacts.download")}
          title={t("artifacts.download")}
          onClick={download}
        />
      ) : (
        <Menu
          align="end"
          label={t("artifacts.downloadMenu")}
          trigger={
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="download"
              className="artifact-download"
              aria-label={t("artifacts.downloadMenu")}
              title={t("artifacts.downloadMenu")}
            />
          }
        >
          {formats.map((f) => (
            <MenuItem key={f.key} icon={f.icon} onSelect={() => save(f.format)}>
              {f.label}
            </MenuItem>
          ))}
        </Menu>
      )}
      {!sheet && a.inDrive !== false && (
        <Button size="sm" icon="personAdd" onClick={() => fileEntries.share(a)}>
          {t("share.button")}
        </Button>
      )}
      <MoreMenu label={t("artifacts.more", { title: a.title })} title={t("artifacts.moreShort")}>
        <MenuEntries entries={fileMenu(a)} />
      </MoreMenu>
    </>
  );
  /** The viewer's body: the file (with its pins, for a picture, a video or a PDF) and the column beside it. */
  const body = (shown: ArtifactDetail, stage: ReactNode, panel: ReactNode) => (
    <div
      ref={viewerRef}
      className={cx(
        "artifact-viewer",
        !panel && !sideVersions && "artifact-viewer--single",
        filled && "artifact-viewer--image",
        Boolean(panel) && "artifact-viewer--talk",
      )}
      data-moved={moved ?? undefined}
    >
      <div className="artifact-viewer__main">
        {prev && (
          <Button
            ref={prevRef}
            className="artifact-nav artifact-nav--prev"
            variant="ghost"
            iconOnly
            icon="chevronLeft"
            aria-label={t("files.nav.previous")}
            title={t("files.nav.previous")}
            onClick={() => move(-1)}
          />
        )}
        {stage}
        {next && (
          <Button
            ref={nextRef}
            className="artifact-nav artifact-nav--next"
            variant="ghost"
            iconOnly
            icon="chevronRight"
            aria-label={t("files.nav.next")}
            title={t("files.nav.next")}
            onClick={() => move(1)}
          />
        )}
        {place && !sheet && (
          <span className="artifact-viewer__place tabular" aria-live="polite">
            {place}
          </span>
        )}
        {set?.map((item, i) =>
          Math.abs(i - at) <= PRELOAD_AHEAD ? (
            <Preload key={item.id} item={item} bytes={item === prev || item === next} />
          ) : null,
        )}
      </div>
      {panel ??
        (sideVersions && <Versions artifact={shown} onVersion={onVersion} onClose={() => setVersionsOpen(false)} />)}
    </div>
  );
  // On its way to its own page.
  if (liveId) return null;
  // A sound file's mark is the sound icon (the file lists keep the plain file one).
  const kindIcon = a
    ? a.content.kind === "file"
      ? previewKind(a.content.contentType, a.content.name) === "audio"
        ? "sound"
        : fileIcon(a.content.name, a.content.contentType)
      : KIND_ICON[a.kind]
    : null;
  return (
    <DetailsDialog
      open
      size="xl"
      // Every file in the same frame, the window's size: the file, and its comments beside it.
      fill
      onOpenChange={(o) => !o && onClose()}
      // With a file over it, Esc closes the file first; one its editor, its conversation or a menu took stays theirs.
      onEscapeKeyDown={
        over
          ? (e) => {
              const theirs =
                e.defaultPrevented || (e.target instanceof Element && e.target.closest(".lf-editor, .lf-talk-inline"));
              e.preventDefault();
              if (!theirs) setOver(null);
            }
          : undefined
      }
      closeLabel={t("artifacts.close")}
      className="artifact-sheet artifact-sheet--image"
      // A conversation's head (ADR 0208 amendment): the kind's mark where a channel has its # and a DM its face, who
      // sent it and where on the line under.
      title={a ? a.title : t("artifacts.loading")}
      icon={kindIcon ? <KindMark color={markColor(kindIcon)} icon={kindIcon} size={32} /> : undefined}
      subtitle={
        a ? (
          <span className="artifact-sheet__by">
            {place && sheet && <span className="artifact-sheet__place tabular">{place}</span>}
            <ActorAvatar
              actor={a.createdBy}
              name={authorName(a.createdBy)}
              size="xs"
              className="artifact-sheet__face"
            />
            <span className="artifact-sheet__byline">
              {/* Each fact whole: a narrow head breaks the line between facts, never inside one. */}
              <FileSender
                name={authorName(a.createdBy)}
                where={channel ? `#${channel.name}` : null}
                to={artifactPlace(a)}
                onLeave={onClose}
              />
              {/* Each "·" ends its line, never starts one. */}
              {[
                relativeTime(t, i18n.language, a.updatedAt),
                // Its number only on an old version, with the way back to the newest beside it.
                versioned && old ? t("artifacts.versionShort", { version: a.shownVersion }) : null,
                a.content.kind === "file" ? formatBytes(i18n.language, a.content.size) : null,
              ]
                .filter(Boolean)
                .map((fact) => `\u00a0· ${keepWhole(fact as string)}`)
                .join("")}
              {versioned && old && (
                <>
                  {"\u00a0· "}
                  <Button variant="link" wrap className="ac-link--muted" onClick={() => onVersion(undefined)}>
                    {t("artifacts.backToLatest")}
                  </Button>
                </>
              )}
              {/* A private file: a lock, its hint who sees it. */}
              <FileLock artifact={a} className="artifact-sheet__lock" />
            </span>
          </span>
        ) : undefined
      }
      actions={actions}
    >
      <FilePanelContext.Provider value={openOver}>
        {query.isError && <Alert>{t("artifacts.notFound")}</Alert>}
        {a &&
          (media ? (
            // A picture of the set starts afresh: fitted, its zoom gone, its own comments.
            <ViewerComments
              key={a.id}
              artifact={a}
              media={media}
              open={talkOpen}
              onOpen={setTalkOpen}
              at={comments?.at}
              onSwipe={many ? move : undefined}
              onLeave={onClose}
            >
              {({ stage, panel }) => body(a, stage, panel)}
            </ViewerComments>
          ) : (
            body(
              a,
              editing ? (
                <Editor
                  artifact={a}
                  onDone={(saved) => {
                    setEditing(false);
                    if (saved) onVersion(undefined);
                  }}
                />
              ) : (
                // A picture of the set starts afresh: fitted, its zoom gone.
                <ArtifactContentView
                  key={a.id}
                  content={a.content}
                  title={a.title}
                  source={{ id: a.id, version: a.shownVersion, agentId: a.createdBy.id }}
                  onSwipe={many ? move : undefined}
                />
              ),
              null,
            )
          ))}
        {remover.dialog}
        {fileEntries.dialog}
        {picker.input}
        {uploader.queue.length > 0 && !(uploadHidden && uploader.busy) && (
          <UploadProgress
            queue={uploader.queue}
            onHide={() => (uploader.busy ? setUploadHidden(true) : uploader.dismiss())}
            onCancel={uploader.cancel}
            onRetry={uploader.retry}
          />
        )}
        {over && (
          <Suspense fallback={null}>
            <FilePanel key={over.place.fileId} place={over.place} over={over.box} onClose={() => setOver(null)} />
          </Suspense>
        )}
      </FilePanelContext.Provider>
    </DetailsDialog>
  );
}

/** "Ana Souza em #design": who sent the file and, when it was posted somewhere, that place, a way back to it. */
function FileSender({
  name,
  where,
  to,
  onLeave,
}: {
  name: string;
  where: string | null;
  /** The place, when this person may go there. */
  to: OpenTarget | null;
  onLeave: () => void;
}) {
  if (!where) return <>{keepWhole(name)}</>;
  return (
    <Trans
      i18nKey="artifacts.sentIn"
      values={{ name: keepWhole(name), where }}
      components={{
        // In the line's own ink; the viewer closes as it goes there.
        where: to ? <PlaceLink target={to} className="ac-link ac-link--muted" onClick={onLeave} /> : <span />,
      }}
    />
  );
}

/** How far either side of the one shown the set loads ahead: a message's "+ N files" set can hold a hundred. */
const PRELOAD_AHEAD = 3;

/**
 * A file of the set near the one shown loads ahead: its details (the head follows at once, however fast the moves),
 * and a picture's bytes when it is beside the one shown (the picture is there at once too). A video's never: it loads
 * on its own page.
 */
function Preload({ item, bytes }: { item: ViewerItem; bytes: boolean }) {
  const { org } = useOrg();
  const a = useArtifact(org.id, item.id, item.version).data;
  const picture = a?.content.kind === "file" && isPreviewImage(a.content);
  useArtifactBlob(org.id, item.id, a?.shownVersion ?? 0, bytes && picture);
  return null;
}

function Versions({
  artifact,
  onVersion,
  onClose,
}: {
  artifact: ArtifactDetail;
  onVersion: (v: number | undefined) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const versions = useArtifactVersions(org.id, artifact.id);
  const authorName = useAuthorName();
  return (
    <nav className="artifact-viewer__versions" aria-label={t("artifacts.history")}>
      <div className="artifact-viewer__vtop">
        <h3 className="ac-eyebrow">{t("artifacts.history")}</h3>
        <CloseButton label={t("artifacts.closeVersions")} onClick={onClose} />
      </div>
      {versions.isLoading && <LoadingList count={3} avatar={false} />}
      {versions.isError && !versions.data && (
        <ErrorState error={versions.error} onRetry={() => void versions.refetch()} />
      )}
      <ol>
        {(versions.data ?? []).map((v) => {
          const current = v.version === artifact.shownVersion;
          return (
            <li key={v.version}>
              <button
                type="button"
                className="ac-navcard"
                aria-current={current ? "true" : undefined}
                onClick={() => onVersion(v.version === artifact.version ? undefined : v.version)}
              >
                <span className="artifact-viewer__vhead">
                  <span className="artifact-viewer__vname">
                    {t("artifacts.versionBy", {
                      version: v.version,
                      name: authorName(v.author),
                      when: relativeTime(t, i18n.language, v.createdAt),
                    })}
                  </span>
                  {v.version === artifact.version && <Chip icon="check">{t("artifacts.latest")}</Chip>}
                </span>
                <span className="small muted">{v.note ?? t("artifacts.noNote")}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Editor({ artifact, onDone }: { artifact: ArtifactDetail; onDone: (saved: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const save = useSaveArtifact(org.id, artifact.id);
  const [content, setContent] = useState<ArtifactContent>(artifact.content);
  const [note, setNote] = useState("");
  const [stale, setStale] = useState(false);
  return (
    <form
      className="ac-form"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(
          { content, note: note.trim() || null, baseVersion: artifact.version },
          {
            onSuccess: (saved) => {
              toast.show(t("artifacts.saved", { version: saved.version }));
              onDone(true);
            },
            onError: (error) => {
              if ((error as { status?: number }).status === 409) setStale(true);
              else toast.show(errorText(t, error, i18n.language), "error");
            },
          },
        );
      }}
    >
      <p className="small muted">{t("artifacts.editing", { version: artifact.version + 1 })}</p>
      <Locked when={save.isPending}>
        {content.kind === "table" && (
          <TableEditor
            columns={content.columns}
            rows={content.rows}
            onChange={(rows) => setContent({ ...content, rows })}
          />
        )}
        <Field label={t("artifacts.note")} id="artifact-note">
          <Input value={note} placeholder={t("artifacts.notePlaceholder")} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </Locked>
      {stale && (
        <div className="stack-4" style={{ gap: 8 }}>
          <Alert>{t("artifacts.stale")}</Alert>
          <div className="row">
            <Button type="button" size="sm" onClick={() => onDone(true)}>
              {t("artifacts.backToLatest")}
            </Button>
          </div>
        </div>
      )}
      <FormActions>
        <Button type="button" onClick={() => onDone(false)}>
          {t("artifacts.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={stale} loading={save.isPending}>
          {t("artifacts.save")}
        </Button>
      </FormActions>
    </form>
  );
}
