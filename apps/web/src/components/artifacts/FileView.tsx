import type { ArtifactFileContent } from "@agenteschat/client";
import { useArtifactBlob } from "@agenteschat/client";
import {
  extensionOf,
  fileIcon,
  formatBytes,
  isCodeName,
  isJsonFile,
  isMarkdownFile,
  isOfficePreview,
  isSvgFile,
  MAX_PREVIEW_BYTES,
  previewKind,
  previewType,
} from "@agenteschat/client/lib/files";
import { Button, Icon, KindMark, Spinner, Tip, VideoPlayer, type VideoPlayerLabels } from "@agenteschat/ui";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { CodeBlock } from "@/components/CodeBlock";
import { OfficePreview } from "@/components/live/office/OfficePreview";
import { useOrg } from "@/components/org-context";
import { Markdown } from "@/lib/markdown";
import { objectUrls } from "@/lib/object-urls";
import { useArtifactDownload } from "./ArtifactActions";
import { FileAudio } from "./FileAudio";
import { PageView } from "./HtmlFrame";
import { ImageZoom } from "./ImageZoom";
import { markColor } from "./kind-mark";
import { MermaidOrCode } from "./Mermaid";

/** "relatorio.pdf · 1,2 MB" with the type's icon. */
export function FileSummary({ content }: { content: ArtifactFileContent }) {
  const { i18n } = useTranslation();
  return (
    <span className="file-summary">
      <span className="file-summary__icon">
        <Icon name={fileIcon(content.name, content.contentType)} />
      </span>
      <span className="file-summary__text">
        <span className="file-summary__name" title={content.name}>
          {content.name}
        </span>
        <span className="small muted tabular">{formatBytes(i18n.language, content.size)}</span>
      </span>
    </span>
  );
}

/** The video player's words in the active language. */
export function useVideoLabels(): VideoPlayerLabels {
  const { t } = useTranslation();
  return useMemo(
    () => ({
      play: t("files.video.play"),
      pause: t("files.video.pause"),
      replay: t("files.video.replay"),
      seek: t("files.video.seek"),
      volume: t("files.video.volume"),
      mute: t("files.video.mute"),
      unmute: t("files.video.unmute"),
      speed: (speed: number) => t("files.video.speed", { speed }),
      fullscreen: t("files.video.fullscreen"),
      exitFullscreen: t("files.video.exitFullscreen"),
      open: t("files.video.open"),
    }),
    [t],
  );
}

/** Images up to this size get a thumbnail in the chat card (bigger ones only in the viewer). */
export const MAX_THUMB_BYTES = 8 * 1024 * 1024;

/** The blob of a previewable file as an object URL of exactly the allowed type (null until loaded). */
export function usePreviewUrl(artifactId: string, version: number, contentType: string, enabled: boolean) {
  const { org } = useOrg();
  const blob = useArtifactBlob(org.id, artifactId, version, enabled);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob.data) return;
    // Exactly the allowed type, whatever the server or the bytes say.
    const typed = new Blob([blob.data], { type: previewType(contentType) });
    const next = objectUrls.create(typed);
    setUrl(next);
    return () => {
      if (next) objectUrls.revoke(next);
    };
  }, [blob.data, contentType]);
  return { url, failed: blob.isError };
}

/**
 * A file's text, to draw it (an HTML page, an SVG, a Mermaid diagram): what the server kept (a small file), else the
 * download, read once per version (null until here).
 */
export function usePageText(content: ArtifactFileContent, artifactId: string, version: number, enabled: boolean) {
  const { org } = useOrg();
  const kept = content.text;
  const blob = useArtifactBlob(org.id, artifactId, version, enabled && kept === undefined);
  const [read, setRead] = useState<string | null>(null);
  useEffect(() => {
    setRead(null);
    if (!blob.data) return;
    let live = true;
    void blob.data.text().then((text) => {
      if (live) setRead(text);
    });
    return () => {
      live = false;
    };
  }, [blob.data]);
  return { text: kept ?? read, failed: kept === undefined && blob.isError };
}

/**
 * A video on a chat message: our player in the tile's one box, played right there in parts (it starts at once,
 * whatever its size); its corner group opens the viewer, then the caller's actions; `tip`, its name and size, on hover
 * or the keys' focus, as a picture's. One this browser can't play (a codec it lacks) shows `fallback` instead, the
 * file's tile.
 */
export function FileVideo({
  content,
  artifactId,
  version,
  onOpen,
  actions,
  fallback,
  tip,
  ratio,
}: {
  content: ArtifactFileContent;
  artifactId: string;
  version: number;
  onOpen: () => void;
  actions?: ReactNode;
  fallback: ReactNode;
  tip?: string;
  /** Its width over its height, when the server read them (`pictureRatio`): the tile's shape before it loads. */
  ratio?: number | undefined;
}) {
  const { org } = useOrg();
  const api = useApi();
  const [failed, setFailed] = useState(false);
  const labels = useVideoLabels();
  if (failed) return <>{fallback}</>;
  return (
    <div className="artifact-tile" data-kind="video">
      <Tip className="artifact-tile__tip" tip={tip} look="ac-msg__tip">
        <VideoPlayer
          src={api.artifacts.fileUrl(org.id, artifactId, { version })}
          name={content.name}
          ratio={ratio}
          labels={labels}
          onOpen={onOpen}
          actions={actions}
          onFailed={() => setFailed(true)}
          handoff={artifactId}
        />
      </Tip>
    </div>
  );
}

/**
 * An uploaded file in the viewer (its name, size and Baixar are in the viewer's header): an inline preview only for
 * raster images and PDF (a blob of exactly that type, never the file's own origin), videos in our player and audio in
 * the voice-message player (a media element never runs the file as a page), an HTML file as a page in the isolated
 * frame an agent's page runs in (ADR 0019), and the text of small text files, read-only (JSON formatted, as a code
 * block reads it, code highlighted, Markdown drawn). Mermaid is drawn as its diagram, an SVG as a picture its own way
 * (`FileSvg`).
 */
export function FileView({
  content,
  artifactId,
  version,
  title,
  onSwipe,
}: {
  content: ArtifactFileContent;
  artifactId: string;
  version: number;
  title: string;
  /** A picture: a finger's sideways swipe moves to the next or previous one. */
  onSwipe?: ((dir: 1 | -1) => void) | undefined;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  // An Office file is drawn from the server's reading of it (ADR 0198), never from its bytes here.
  const read = previewKind(content.contentType, content.name);
  const kind = isOfficePreview(read) ? null : read;
  // A video or an audio file streams from the download: any size plays. The rest load whole, up to the preview limit.
  const streams = kind === "video" || kind === "audio";
  const canPreview = kind !== null && (streams || content.size <= MAX_PREVIEW_BYTES);
  // A page loads as text (`FilePage`), never as a blob URL of ours.
  const { url, failed } = usePreviewUrl(
    artifactId,
    version,
    content.contentType,
    canPreview && !streams && kind !== "page",
  );
  const [mediaFailed, setMediaFailed] = useState(false);
  const videoLabels = useVideoLabels();

  // A spreadsheet, a presentation or a Word document the server reads for the apps to draw (ADR 0198).
  if (isOfficePreview(read) && content.size <= MAX_PREVIEW_BYTES) {
    return <OfficePreview artifactId={artifactId} version={version} content={content} title={title} kind={read} />;
  }

  // A video fills the viewer, with its controls.
  if (kind === "video") {
    return (
      <div className="file-view file-view--image">
        {mediaFailed ? (
          <p className="small muted">{t("files.previewFailed")}</p>
        ) : (
          <VideoPlayer
            key={`${artifactId}:${version}`}
            variant="viewer"
            src={api.artifacts.fileUrl(org.id, artifactId, { version })}
            name={content.name}
            labels={videoLabels}
            onFailed={() => setMediaFailed(true)}
            handoff={artifactId}
          />
        )}
      </div>
    );
  }

  // Audio plays in the voice-message player, from the download in parts.
  if (kind === "audio") {
    return (
      <div className="file-view file-view--audio">
        <FileAudio
          artifactId={artifactId}
          version={version}
          content={content}
          size="lg"
          fallback={<p className="small muted">{t("files.previewFailed")}</p>}
        />
      </div>
    );
  }

  // A page is drawn as a page, as an agent's is.
  if (kind === "page" && canPreview) {
    return <FilePage content={content} artifactId={artifactId} version={version} title={title} />;
  }

  if (["mmd", "mermaid"].includes(extensionOf(content.name)) && content.size <= MAX_PREVIEW_BYTES) {
    return <FileDiagram content={content} artifactId={artifactId} version={version} />;
  }
  if (isSvgFile(content.name, content.contentType) && content.size <= MAX_PREVIEW_BYTES) {
    return <FileSvg content={content} artifactId={artifactId} version={version} title={title} onSwipe={onSwipe} />;
  }

  // A picture fills the viewer, with its zoom: its stage at once, the picture as soon as its bytes are here.
  if (kind === "image" && canPreview && !failed) {
    return (
      <div className="file-view file-view--image">
        <ImageZoom key={url} src={url} alt={t("files.imageAlt", { title })} onSwipe={onSwipe} />
      </div>
    );
  }
  return (
    <div className={kind === "image" && canPreview ? "file-view file-view--image" : "file-view"}>
      {canPreview && (
        <div className={kind === "pdf" ? "file-view__preview file-view__preview--pdf" : "file-view__preview"}>
          {failed ? (
            <p className="small muted">{t("files.previewFailed")}</p>
          ) : !url ? (
            <span className="row small muted" style={{ gap: 8 }} role="status">
              <Spinner />
              {t("files.previewLoading")}
            </span>
          ) : (
            <iframe className="file-view__pdf" src={url} title={t("files.pdfFrame", { title })} />
          )}
        </div>
      )}
      {kind !== null && !canPreview && (
        <NoPreview content={content} artifactId={artifactId} version={version} why={t("files.tooBigToPreview")} />
      )}
      {kind === null && content.text !== undefined && <FileText content={content} text={content.text} title={title} />}
      {kind === null && content.text === undefined && (
        <NoPreview content={content} artifactId={artifactId} version={version} why={t("files.downloadOnly")} />
      )}
    </div>
  );
}

/**
 * A file with nothing to draw (a .zip, one too big to preview): its own card in the viewer's middle, the kind's mark
 * large, its name, type and size, why there is no preview, and Baixar.
 */
function NoPreview({
  content,
  artifactId,
  version,
  why,
}: {
  content: ArtifactFileContent;
  artifactId: string;
  version: number;
  why: string;
}) {
  const { t, i18n } = useTranslation();
  const download = useArtifactDownload();
  const icon = fileIcon(content.name, content.contentType);
  const ext = extensionOf(content.name).toUpperCase();
  return (
    <div className="file-none">
      <div className="ac-card file-none__card">
        <KindMark className="file-none__mark" color={markColor(icon)} icon={icon} size={56} />
        <p className="file-none__name">{content.name}</p>
        <p className="file-none__meta tabular">
          {[ext, formatBytes(i18n.language, content.size)].filter(Boolean).join(" · ")}
        </p>
        <p className="file-none__why">{why}</p>
        <Button
          icon="download"
          onClick={() => void download.save({ id: artifactId, kind: "file", title: content.name }, undefined, version)}
        >
          {t("artifacts.download")}
        </Button>
      </div>
    </div>
  );
}

/** An HTML file in the viewer: the page as soon as its text is here. */
function FilePage({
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
  const { text: html, failed } = usePageText(content, artifactId, version, true);
  if (html !== null) return <PageView html={html} title={title} />;
  return (
    <div className="file-view">
      {failed ? (
        <p className="small muted">{t("files.previewFailed")}</p>
      ) : (
        <span className="row small muted" style={{ gap: 8 }} role="status">
          <Spinner />
          {t("files.previewLoading")}
        </span>
      )}
    </div>
  );
}

/** A Mermaid file as its diagram, in the card a ```mermaid block draws in. */
function FileDiagram({
  content,
  artifactId,
  version,
}: Pick<Parameters<typeof FileView>[0], "content" | "artifactId" | "version">) {
  const { t } = useTranslation();
  const { text, failed } = usePageText(content, artifactId, version, true);
  return (
    <div className="file-view">
      {text !== null ? (
        <MermaidOrCode text={text} />
      ) : failed ? (
        <p className="small muted">{t("files.previewFailed")}</p>
      ) : (
        <span className="row small muted" style={{ gap: 8 }} role="status">
          <Spinner />
          {t("files.previewLoading")}
        </span>
      )}
    </div>
  );
}

/**
 * An SVG as a picture. Only ever an `<img>` (which runs no script and loads nothing) of a `data:` address, never a blob
 * of ours: opened alone in a tab, a blob's scripts would run as the app's.
 */
function FileSvg({
  content,
  artifactId,
  version,
  title,
  onSwipe,
}: Pick<Parameters<typeof FileView>[0], "content" | "artifactId" | "version" | "title" | "onSwipe">) {
  const { t } = useTranslation();
  const { text: svg, failed } = usePageText(content, artifactId, version, true);
  const src = useMemo(() => svg && `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, [svg]);
  return (
    <div className="file-view file-view--image">
      {failed ? (
        <p className="small muted">{t("files.previewFailed")}</p>
      ) : (
        <ImageZoom src={src || null} alt={t("files.imageAlt", { title })} onSwipe={onSwipe} />
      )}
    </div>
  );
}

/** A small text file's text: JSON formatted and code highlighted as a code block reads them, Markdown drawn. */
function FileText({ content, text, title }: { content: ArtifactFileContent; text: string; title: string }) {
  if (isJsonFile(content.name, content.contentType)) return <CodeBlock lang="json" text={text} />;
  if (isMarkdownFile(content.name, content.contentType))
    return (
      <div className="file-view__doc">
        <Markdown source={text} title={title} />
      </div>
    );
  if (isCodeName(content.name)) return <CodeBlock lang={extensionOf(content.name)} text={text} />;
  return (
    <pre className="file-view__text">
      <code>{text}</code>
    </pre>
  );
}
