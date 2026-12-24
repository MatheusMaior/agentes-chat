import "./attachment-tiles.css";
import type { Artifact, ArtifactContent, ArtifactFileContent, ArtifactRef } from "@agenteschat/client";
import { isLiveFileKind, useArtifact } from "@agenteschat/client";
import { KIND_ICON, patchCounts } from "@agenteschat/client/lib/artifacts";
import {
  extensionOf,
  fileIcon,
  formatBytes,
  hasThumbnail,
  pictureRatio,
  previewKind,
  previewKindOfName,
} from "@agenteschat/client/lib/files";
import { Button, Icon, type IconName, MoreMenu, Tip } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { type CSSProperties, type ReactNode, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useArtifactViewer } from "@/components/artifacts/viewer-context";
import { ChoicesCard } from "@/components/blocks/ChoicesCard";
import { LiveBlockCard } from "@/components/blocks/LiveBlock";
import { PollCard } from "@/components/blocks/PollCard";
import { MenuEntries } from "@/components/DesktopMenus";
import { useOpenLive } from "@/components/live/open";
import { useOrg } from "@/components/org-context";
import { canCopyImage, contextMenuHandler, copyImage, type MenuEntry } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import { useArtifactDownload, useDeleteArtifact } from "./ArtifactActions";
import { FileAudio } from "./FileAudio";
import { FileRow, GoneFileRow, LoadingFileRow } from "./FileRow";
import { FileVideo, MAX_THUMB_BYTES, usePreviewUrl } from "./FileView";
import { useFileShare } from "./ShareDialog";
import { AlbumVideo } from "./VideoCover";

/**
 * An attachment on a message. A file is a row of the message's list (`FileRow`: icon, name, kind and size); what it
 * holds is one click away. A picture is only the picture and a video its player: their name and size are in their tip
 * and in the viewer's header. A lone photo fits in an album's space, with a portrait crop for very tall images (CSS:
 * `.artifact-cards > :only-child`). Each has its size before what it holds loads (`LoadingTile`), and one whose card
 * carries its file's facts (`quickFile`) draws from them at once, while its details load. `alone`: the only one of its
 * group, drawn bigger. `compact`: beside an album, where every picture of the message already is.
 */
export function ArtifactCard({
  artifact: ref,
  alone = false,
  album = false,
  compact = false,
  overflow,
}: {
  artifact: ArtifactRef;
  alone?: boolean;
  album?: boolean;
  compact?: boolean;
  overflow?: TileProps["overflow"];
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const viewer = useArtifactViewer();
  const download = useArtifactDownload();
  const share = useFileShare();
  const remove = useDeleteArtifact();
  const toast = useToast();
  // A file in a message is the file as it is now, whichever version the message named (ADR 0196 §7 for live files):
  // older versions open from its menu's Versões.
  const query = useArtifact(org.id, ref.deleted ? null : ref.id);
  const full = query.data;
  const a = full ?? quickFile(ref);
  const openLive = useOpenLive();
  const live = Boolean(a && isLiveFileKind(a.kind));
  // Deleted (to the trash): a quiet placeholder, never a broken card.
  if (ref.deleted) {
    return <GoneFileRow icon="trash">{t("artifacts.removedFile")}</GoneFileRow>;
  }
  if (overflow && (!a || (query.isError && !full)))
    return (
      <Button
        variant="bare"
        className="artifact-tile artifact-tile--more"
        onClick={overflow.open}
        aria-label={overflow.label}
      >
        {`+${overflow.count}`}
      </Button>
    );
  if (query.isError && !full) {
    return <GoneFileRow icon="file">{t("artifacts.notFound")}</GoneFileRow>;
  }
  if (!a) return <LoadingTile artifact={ref} album={album} compact={compact} />;
  // What lives in the conversation isn't a file: the thing itself, not a tile that opens it (ADR 0113).
  if (a.kind === "block") return <LiveBlockCard id={a.id} version={a.shownVersion} />;
  if (a.kind === "poll") return <PollCard id={a.id} version={a.shownVersion} />;
  if (a.kind === "choices") return <ChoicesCard id={a.id} version={a.shownVersion} />;
  // A live file opens beside the conversation or on its own page (ADR 0196 §9); the rest in the viewer.
  const open = () => (live ? openLive(a.id) : viewer.open(a.id));
  const save = () => void download.save(a, undefined, undefined, a.content);
  const picture = a.content.kind === "file" && previewKind(a.content.contentType) === "image";
  const copyPicture = () =>
    copyImage(
      api.artifacts.fileBlob(org.id, a.id, a.shownVersion),
      () => toast.show(t("contextMenu.imageCopied")),
      () => toast.show(t("contextMenu.copyImageFailed"), "error"),
    );
  // Open, download, Copiar imagem, Compartilhar, its link (through the share dialog while only its conversation sees it), and the
  // trash for who may delete it: the right click and the More menu.
  const actions = (): MenuEntry[] => [
    { kind: "item", id: "open", label: t("contextMenu.open"), icon: "eye", run: open },
    { kind: "item", id: "download", label: t("contextMenu.download"), icon: "download", run: save },
    ...(picture && canCopyImage()
      ? ([
          { kind: "item", id: "copy-image", label: t("contextMenu.copyImage"), icon: "image", run: copyPicture },
        ] as const)
      : []),
    // Sharing and deleting go by what the file's details say (who may, where it lives): only once they loaded.
    ...(full && full.inDrive !== false
      ? ([
          { kind: "item", id: "share", label: t("share.button"), icon: "personAdd", run: () => share.open(full) },
        ] as const)
      : []),
    ...(full
      ? ([
          {
            kind: "item",
            id: "copy-link",
            label: t("publicLink.workspace"),
            icon: "link",
            run: () => share.copyLink(full),
          },
        ] as const)
      : []),
    ...(full?.canDelete
      ? ([
          { kind: "separator" },
          {
            kind: "item",
            id: "delete",
            label: t("artifacts.delete"),
            icon: "trash",
            danger: true,
            run: () => remove.ask(full),
          },
        ] as const)
      : []),
  ];
  const withDialogs = (body: ReactNode) => (
    <>
      {body}
      {remove.dialog}
      {share.dialog}
    </>
  );
  const row = (icon: IconName, meta: string) => (
    <FileRow title={a.title} icon={icon} meta={meta} liveId={live ? a.id : undefined} actions={actions} onOpen={open} />
  );
  const content = a.content;
  if (content.kind !== "file") return withDialogs(row(KIND_ICON[a.kind], metaOf(t, content)));
  const meta = fileMeta(content, formatBytes(i18n.language, content.size));
  const icon = fileIcon(content.name, content.contentType);
  const kind = previewKind(content.contentType);
  const tile = (cover: ReactNode, ratio?: number) =>
    withDialogs(
      <Tile artifact={a} meta={meta} cover={cover} ratio={ratio} overflow={overflow} actions={actions} onOpen={open} />,
    );
  if (kind === "video" && album)
    return tile(<AlbumVideo src={api.artifacts.fileUrl(org.id, a.id, { version: a.shownVersion })} />);
  if (kind === "video" && !compact)
    return withDialogs(
      <FileVideo
        content={content}
        artifactId={a.id}
        version={a.shownVersion}
        onOpen={open}
        ratio={pictureRatio(content) ?? pictureRatio(ref)}
        tip={`${a.title} · ${meta}`}
        actions={<TileActions title={a.title} actions={actions} quick="download" />}
        // A video this browser can't play is a file's row.
        fallback={row(icon, meta)}
      />,
    );
  if (kind === "audio" && !album)
    return withDialogs(
      <AudioAttachment
        artifact={a}
        content={content}
        meta={meta}
        icon={icon}
        actions={actions}
        onOpen={open}
        fallback={row(icon, meta)}
      />,
    );
  const drawable = kind === "image" && (hasThumbnail(content.contentType) || content.size <= MAX_THUMB_BYTES);
  if (drawable && !compact)
    return tile(
      <PictureCover content={content} artifactId={a.id} version={a.shownVersion} title={a.title} alone={alone} />,
      pictureRatio(content) ?? pictureRatio(ref),
    );
  // An album's cell keeps its place in the grid whatever its file turns out to be.
  return album ? tile(<TypeCover content={content} />) : withDialogs(row(icon, meta));
}

/**
 * An attachment before its file's details arrive, in the box it keeps once they do, so the rows around it never move: a
 * picture, a video or a sound by its name ("tela.png"), as the phone reads it; anything else its row.
 */
function LoadingTile({ artifact: ref, album, compact }: { artifact: ArtifactRef; album: boolean; compact: boolean }) {
  const title = ref.title || ref.name || "";
  const kind = previewKindOfName(title);
  if (!album && kind === "audio")
    return (
      <div className="artifact-audio" aria-busy="true">
        <div className="ac-voice">
          <div className="ac-voice__card artifact-audio__wait" />
        </div>
        <div className="artifact-audio__foot" aria-hidden="true">
          <span className="artifact-audio__label ac-iconline">
            <Icon name={fileIcon(title)} size={16} />
            <span className="artifact-audio__title">{title}</span>
          </span>
        </div>
      </div>
    );
  if (!album && !compact && kind === "video")
    return (
      <div className="artifact-tile artifact-tile--loading" data-kind="video" aria-busy="true">
        <span className="ac-video ac-video--tile" {...ratioProps(pictureRatio(ref))}>
          <span className="ac-video__media" />
        </span>
      </div>
    );
  // Even before an old file's details arrive, the group knows which are pictures and which are rows.
  if (!album && (compact || kind !== "image")) return <LoadingFileRow artifact={ref} />;
  return (
    <div
      className="artifact-tile artifact-tile--loading"
      data-media
      {...ratioProps(pictureRatio(ref))}
      aria-busy="true"
    >
      <div className="artifact-tile__cover" />
    </div>
  );
}

/** A tile in a picture's proportions: alone on its message it is that shape (CSS: `[data-ratio]`); a video's always. */
const ratioProps = (ratio: number | undefined) =>
  ratio ? { "data-ratio": true, style: { "--ratio": String(ratio) } as CSSProperties } : {};

/** "PDF · 1,2 MB": the file's extension stands for its kind (no word to translate), then its size. */
function fileMeta(content: ArtifactFileContent, size: string) {
  const ext = extensionOf(content.name).toUpperCase();
  return ext ? `${ext} · ${size}` : size;
}

/** At a row's end: its kind and how big it is ("Tabela · 15 linhas", "5 arquivos · +58 −31"). Versions stay in Versões. */
function metaOf(t: TFunction, content: ArtifactContent) {
  const kind = t(`artifacts.kind.${content.kind}`);
  switch (content.kind) {
    case "table":
      return `${kind} · ${t("artifacts.rows", { count: content.rows.length })}`;
    case "diff": {
      const total = { added: 0, removed: 0 };
      for (const f of content.files) {
        const c = patchCounts(f.patch);
        total.added += c.added;
        total.removed += c.removed;
      }
      return `${t("artifacts.files", { count: content.files.length })} · ${t("artifacts.counts", total)}`;
    }
    // Live files (ADR 0196): how many sheets or slides; a canvas by its kind alone.
    case "spreadsheet":
      return content.preview.sheets > 1
        ? `${kind} · ${t("live.kinds.sheetCount", { count: content.preview.sheets })}`
        : kind;
    case "slides":
      return `${kind} · ${t("live.kinds.slideCount", { count: content.preview.count })}`;
    default:
      return kind;
  }
}

interface TileProps {
  artifact: Pick<Artifact, "kind" | "title">;
  meta: string;
  cover: ReactNode;
  overflow?: { count: number; label: string; open: () => void } | undefined;
  /** A picture's width over its height: alone on its message, its tile takes that shape. */
  ratio?: number | undefined;
  actions: () => MenuEntry[];
  onOpen: () => void;
}

/** A picture, or an album's video: only the preview, with its name and size in its tip. */
function Tile({ artifact: a, meta, cover, overflow, ratio, actions, onOpen }: TileProps) {
  const { t } = useTranslation();
  const sizeId = useId();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right click only; the open button inside is the accessible way
    <div
      className="artifact-tile"
      data-kind={a.kind}
      data-media
      {...ratioProps(ratio)}
      onContextMenu={contextMenuHandler(() => [{ kind: "header", label: a.title }, ...actions()])}
    >
      <Tip className="artifact-tile__tip" tip={overflow?.label ?? `${a.title} · ${meta}`} look="ac-msg__tip">
        {/* The whole tile opens the viewer; the actions sit above it. */}
        <Button
          variant="bare"
          className="artifact-tile__open"
          aria-label={overflow?.label ?? t("artifacts.open", { title: a.title })}
          aria-describedby={sizeId}
          onClick={overflow?.open ?? onOpen}
        />
        <span id={sizeId} hidden>
          {overflow ? t("artifacts.moreFiles", { count: overflow.count }) : meta}
        </span>
      </Tip>
      <div className="artifact-tile__cover">
        {cover}
        {overflow && <span className="artifact-tile__count" aria-hidden="true">{`+${overflow.count}`}</span>}
      </div>
      <span className="artifact-tile__acts">
        <TileActions title={a.title} actions={actions} quick="open" />
      </span>
    </div>
  );
}

/**
 * An audio file on a message plays in place, in the voice-message player, with its name under it (which opens it) and
 * its file's actions. One this browser can't play is its file's row (`fallback`).
 */
function AudioAttachment({
  artifact: a,
  content,
  meta,
  icon,
  actions,
  onOpen,
  fallback,
}: Pick<TileProps, "meta" | "actions" | "onOpen"> & {
  artifact: Pick<Artifact, "id" | "title"> & { shownVersion: number };
  content: ArtifactFileContent;
  icon: IconName;
  fallback: ReactNode;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right click only; its name and its buttons are the accessible ways
    <div
      className="artifact-audio"
      onContextMenu={contextMenuHandler(() => [{ kind: "header", label: a.title }, ...actions()])}
    >
      <FileAudio
        artifactId={a.id}
        version={a.shownVersion}
        content={content}
        fallback={null}
        onFailed={() => setFailed(true)}
      />
      <div className="artifact-audio__foot">
        <span className="artifact-audio__label ac-iconline">
          <Icon name={icon} size={16} />
          <button
            type="button"
            className="artifact-audio__name"
            aria-label={t("artifacts.open", { title: a.title })}
            onClick={onOpen}
          >
            <span className="artifact-audio__title">{a.title}</span>
            <span className="tabular">{meta}</span>
          </button>
        </span>
        <TileActions title={a.title} actions={actions} quick="download" />
      </div>
    </div>
  );
}

/**
 * One of the right click's actions as a button of its own (`quick`), then More with the rest, as small ghost buttons.
 * A tile whose cover opens it shows Open there, so what the cover does is also named; a player shows Download.
 */
function TileActions({
  title,
  actions,
  quick,
}: {
  title: string;
  actions: () => MenuEntry[];
  quick: "open" | "download";
}) {
  const { t } = useTranslation();
  const label = t("artifacts.more", { title });
  const first = actions().find((e) => e.kind === "item" && e.id === quick);
  return (
    <>
      {first?.kind === "item" && (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon={first.icon}
          aria-label={first.label}
          title={first.label}
          onClick={first.run}
        />
      )}
      <MoreMenu label={label} title={t("artifacts.moreShort")}>
        <MenuEntries entries={actions().filter((e) => !(e.kind === "item" && e.id === quick))} />
      </MoreMenu>
    </>
  );
}

/** A picture's cover: its box is the tile's from the first paint, the picture comes into it. */
function PictureCover({
  content,
  artifactId,
  version,
  title,
  alone = false,
}: {
  content: ArtifactFileContent;
  artifactId: string;
  version: number;
  title: string;
  alone?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  // What the server can't make small (a picture it can't decode): the file itself, as before, when not too big.
  const [whole, setWhole] = useState(!hasThumbnail(content.contentType));
  if (whole)
    return content.size <= MAX_THUMB_BYTES ? (
      <WholePicture content={content} artifactId={artifactId} version={version} title={title} />
    ) : (
      <TypeCover content={content} />
    );
  const src = (width: 480 | 960) => api.artifacts.thumbUrl(org.id, artifactId, { version, width });
  return (
    <span className="artifact-tile__picture">
      <img
        src={src(480)}
        srcSet={`${src(480)} 480w, ${src(960)} 960w`}
        sizes={alone ? "400px" : "206px"}
        alt={t("files.imageAlt", { title })}
        loading="lazy"
        decoding="async"
        // Loaded after it showed (a picture just sent, not one the browser kept): it comes in softly.
        ref={(img) => {
          if (img && !img.complete)
            img.addEventListener("load", () => img.setAttribute("data-fresh", ""), { once: true });
        }}
        onError={() => setWhole(true)}
      />
    </span>
  );
}

/** A picture's whole file, for one the server doesn't make small. */
function WholePicture({
  content,
  artifactId,
  version,
  title,
}: {
  content: ArtifactFileContent;
  artifactId: string;
  version: number;
  title: string;
}) {
  const { t } = useTranslation();
  const { url, failed } = usePreviewUrl(artifactId, version, content.contentType, true);
  // Fetched after it showed (a picture just made or sent, not one read again from the cache): it comes in softly.
  const fresh = useRef(url === null);
  if (failed) return <TypeCover content={content} />;
  return (
    <span className="artifact-tile__picture">
      {url && (
        <img
          src={url}
          alt={t("files.imageAlt", { title })}
          loading="lazy"
          decoding="async"
          data-fresh={fresh.current || undefined}
        />
      )}
    </span>
  );
}

/**
 * A card's file as its facts tell it (`ArtifactRef`, servers from 2026-11 on): enough to draw its tile or its row at
 * once, never what its actions need (who may share or delete it), which come with its details.
 */
function quickFile(ref: ArtifactRef) {
  const { name, contentType, size, version } = ref;
  if (ref.deleted || !name || !contentType || size === undefined || !version) return null;
  const kind = previewKind(contentType);
  // A sound's player and a picture the server can't make small read the file itself: they wait for its details.
  if (kind === "audio" || (kind === "image" && !hasThumbnail(contentType))) return null;
  const content: ArtifactFileContent = {
    kind: "file",
    name,
    contentType,
    size,
    sha256: "",
    ...(ref.width && ref.height ? { width: ref.width, height: ref.height } : {}),
  };
  return { id: ref.id, kind: "file" as const, title: ref.title ?? name, version, shownVersion: version, content };
}

/** No preview: the type's icon and its extension, quiet in the middle. */
function TypeCover({ content }: { content: ArtifactFileContent }) {
  const ext = extensionOf(content.name).toUpperCase();
  return (
    <span className="artifact-tile__type">
      <Icon name={fileIcon(content.name, content.contentType)} size={20} />
      {ext && <span>{ext}</span>}
    </span>
  );
}
