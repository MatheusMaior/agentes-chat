import type { ArtifactFileContent } from "@agenteschat/client";
import { useArtifactBlob } from "@agenteschat/client";
import { fileCards } from "@agenteschat/client/lib/card-files";
import {
  extensionOf,
  fileIcon,
  fitsMarkdown,
  formatBytes,
  isCodeName,
  isConvertedPicture,
  isFontFile,
  isJsonFile,
  isMarkdownFile,
  isOfficePreview,
  isSvgFile,
  MAX_COLORED_CHARS,
  MAX_CONVERTED_BYTES,
  MAX_FILE_PARTS,
  MAX_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  previewKind,
  previewType,
  textOfBytes,
} from "@agenteschat/client/lib/files";
import { type NotebookPart, notebookParts } from "@agenteschat/client/lib/ipynb";
import { Button, Icon, KindMark, Spinner, Tip, VideoPlayer, type VideoPlayerLabels } from "@agenteschat/ui";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { CodeBlock } from "@/components/CodeBlock";
import { OfficePreview } from "@/components/live/office/OfficePreview";
import { useOrg } from "@/components/org-context";
import { ownLetters } from "@/lib/font-letters";
import { Markdown } from "@/lib/markdown";
import { objectUrls } from "@/lib/object-urls";
import { drawsTooMuch } from "@/lib/svg-size";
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

/**
 * The blob of a previewable file as an object URL of exactly the allowed type (null until loaded). A PDF that isn't one
 * fails here: the browser's viewer would answer it with an error page of its own.
 */
export function usePreviewUrl(artifactId: string, version: number, contentType: string, enabled: boolean) {
  const { org } = useOrg();
  const blob = useArtifactBlob(org.id, artifactId, version, enabled);
  const [url, setUrl] = useState<string | null>(null);
  const [notPdf, setNotPdf] = useState(false);
  useEffect(() => {
    setNotPdf(false);
    if (!blob.data) return;
    // Exactly the allowed type, whatever the server or the bytes say.
    const type = previewType(contentType);
    const typed = new Blob([blob.data], { type });
    let live = true;
    let next: string | null = null;
    const show = () => {
      next = objectUrls.create(typed);
      setUrl(next);
    };
    if (type !== "application/pdf") show();
    else
      void typed
        .slice(0, 1024)
        .text()
        .then((start) => live && (start.includes("%PDF-") ? show() : setNotPdf(true)));
    return () => {
      live = false;
      if (next) objectUrls.revoke(next);
    };
  }, [blob.data, contentType]);
  return { url, failed: blob.isError || notPdf };
}

/**
 * A file's text, to draw it (an HTML page, an SVG, a Mermaid diagram, a long log): what the server kept (a small file),
 * else the download, read once per version (null until here). `binary`: its bytes are no text.
 */
export function usePageText(content: ArtifactFileContent, artifactId: string, version: number, enabled: boolean) {
  const { org } = useOrg();
  const kept = content.text;
  const blob = useArtifactBlob(org.id, artifactId, version, enabled && kept === undefined);
  const [read, setRead] = useState<string | null>(null);
  const [binary, setBinary] = useState(false);
  useEffect(() => {
    setRead(null);
    setBinary(false);
    if (!blob.data) return;
    let live = true;
    void blob.data.arrayBuffer().then((bytes) => {
      if (!live) return;
      const text = textOfBytes(new Uint8Array(bytes));
      setRead(text);
      setBinary(text === null);
    });
    return () => {
      live = false;
    };
  }, [blob.data]);
  return { text: kept ?? read, failed: kept === undefined && (blob.isError || binary), binary };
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
 * frame an agent's page runs in (ADR 0019), and the text of text files, read-only (JSON formatted, as a code block
 * reads it, code highlighted, Markdown, notebooks, events and contacts drawn). Mermaid is drawn as its diagram, an SVG
 * as a picture its own way (`FileSvg`), a font set in itself, and a picture this browser may not draw once converted.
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
  // An Illustrator file is a PDF inside, whatever type it was sent with.
  const read = extensionOf(content.name) === "ai" ? "pdf" : previewKind(content.contentType, content.name);
  const kind = isOfficePreview(read) ? null : read;
  // A video or an audio file streams from the download: any size plays. The rest load whole, up to the preview limit.
  const streams = kind === "video" || kind === "audio";
  const canPreview = kind !== null && (streams || content.size <= MAX_PREVIEW_BYTES);
  // A page loads as text (`FilePage`), never as a blob URL of ours.
  const { url, failed } = usePreviewUrl(
    artifactId,
    version,
    kind === "pdf" ? "application/pdf" : content.contentType,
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
          <NoPreview content={content} artifactId={artifactId} version={version} why={t("files.previewFailed")} />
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
          fallback={
            <NoPreview content={content} artifactId={artifactId} version={version} why={t("files.previewFailed")} />
          }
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

  const converted = isConvertedPicture(content.name, content.contentType);
  if (converted && content.size <= MAX_CONVERTED_BYTES) {
    return (
      <ConvertedPicture content={content} artifactId={artifactId} version={version} title={title} onSwipe={onSwipe} />
    );
  }
  const font = isFontFile(content.name);
  if (font && content.size <= MAX_PREVIEW_BYTES) {
    return <FileFont content={content} artifactId={artifactId} version={version} title={title} />;
  }
  if (kind === null) {
    // One a view above would have drawn, were it smaller.
    const known = read !== null || converted || font || isSvgFile(content.name, content.contentType);
    return <FileRest content={content} artifactId={artifactId} version={version} title={title} known={known} />;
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
      {canPreview && !failed && (
        <div className={kind === "pdf" ? "file-view__preview file-view__preview--pdf" : "file-view__preview"}>
          {!url ? <Loading /> : <iframe className="file-view__pdf" src={url} title={t("files.pdfFrame", { title })} />}
        </div>
      )}
      {(!canPreview || failed) && (
        <NoPreview
          content={content}
          artifactId={artifactId}
          version={version}
          why={t(canPreview ? "files.previewFailed" : "files.tooBigToPreview")}
        />
      )}
    </div>
  );
}

function Loading() {
  const { t } = useTranslation();
  return (
    <span className="row small muted" style={{ gap: 8 }} role="status">
      <Spinner />
      {t("files.previewLoading")}
    </span>
  );
}

type FileParts = Pick<Parameters<typeof FileView>[0], "content" | "artifactId" | "version" | "title">;

/** What no other view draws: its text when it holds text, whatever its name, else its card. */
function FileRest({ content, artifactId, version, title, known }: FileParts & { known: boolean }) {
  const { t } = useTranslation();
  const small = content.size <= MAX_TEXT_PREVIEW_BYTES;
  const { text, failed, binary } = usePageText(content, artifactId, version, small);
  const long = !small && (known || previewType(content.contentType).startsWith("text/") || isCodeName(content.name));
  const why = failed && !binary ? "files.previewFailed" : long ? "files.tooBigToPreview" : "files.downloadOnly";
  return (
    <div className="file-view">
      {text !== null ? (
        <FileText content={content} text={text} title={title} />
      ) : small && !failed ? (
        <Loading />
      ) : (
        <NoPreview content={content} artifactId={artifactId} version={version} why={t(why)} />
      )}
    </div>
  );
}

/** Under the pages, cells or cards of a file: how many more it has than are shown. */
function NotShown({ left }: { left: number }) {
  const { t } = useTranslation();
  if (left <= 0) return null;
  return (
    <p className="small muted">
      +{left} · {t("files.previewFailed")}
    </p>
  );
}

/** A picture most browsers can't draw, converted here once it is open: on the stage, or a scan's pages in a column. */
function ConvertedPicture({
  content,
  artifactId,
  version,
  title,
  onSwipe,
}: FileParts & Pick<Parameters<typeof FileView>[0], "onSwipe">) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { name, contentType } = content;
  const blob = useArtifactBlob(org.id, artifactId, version, true);
  const [pages, setPages] = useState<{ url: string; width: number; height: number }[] | null>(null);
  const [left, setLeft] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setPages(null);
    setFailed(false);
    if (!blob.data) return;
    const closed = new AbortController();
    let made: NonNullable<typeof pages> = [];
    const file = new Blob([blob.data], { type: previewType(contentType) });
    import("@/lib/picture-file")
      .then((m) => m.drawablePictures(file, name, closed.signal))
      .then(({ pictures, left }) => {
        if (closed.signal.aborted) return;
        made = pictures.flatMap(({ blob, width, height }) => {
          const url = objectUrls.create(blob);
          return url ? [{ url, width, height }] : [];
        });
        setPages(made);
        setLeft(left);
      })
      .catch(() => !closed.signal.aborted && setFailed(true));
    return () => {
      closed.abort();
      for (const { url } of made) objectUrls.revoke(url);
    };
  }, [blob.data, name, contentType]);
  const alt = t("files.imageAlt", { title });
  if (failed || blob.isError)
    return (
      <div className="file-view">
        <NoPreview content={content} artifactId={artifactId} version={version} why={t("files.previewFailed")} />
      </div>
    );
  if (pages && pages.length + left > 1)
    return (
      <div className="file-view file-view__pages">
        {pages.map((page, i) => (
          <img
            key={page.url}
            src={page.url}
            width={page.width}
            height={page.height}
            alt={`${alt} (${i + 1}/${pages.length + left})`}
            loading="lazy"
          />
        ))}
        <NotShown left={left} />
      </div>
    );
  const src = pages?.[0]?.url ?? null;
  return (
    <div className="file-view file-view--image">
      <ImageZoom key={src} src={src} alt={alt} onSwipe={onSwipe} />
    </div>
  );
}

/** Halves of the alphabet, so a narrow viewer breaks a line between them. */
const FONT_SAMPLE = "ABCDEFGHIJKLM NOPQRSTUVWXYZ abcdefghijklm nopqrstuvwxyz 0123456789 &!?@%()";

/** A font file's letters and figures, those it has, set in it at a title's, a heading's and a text's size. */
function FileFont({ content, artifactId, version, title }: FileParts) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const blob = useArtifactBlob(org.id, artifactId, version, true);
  const [letters, setLetters] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const family = `file-${artifactId}-${version}`;
  useEffect(() => {
    setLetters(null);
    setFailed(false);
    if (!blob.data) return;
    let live = true;
    let face: FontFace | null = null;
    blob.data
      .arrayBuffer()
      .then((bytes) => new FontFace(family, bytes).load())
      .then((loaded) => {
        if (!live) return;
        face = loaded;
        document.fonts.add(loaded);
        const own = ownLetters(family, FONT_SAMPLE);
        setLetters(own);
        // One of icons, or of another alphabet alone: the sample would be drawn in some other font.
        setFailed(!/[a-z]/i.test(own));
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
      if (face) document.fonts.delete(face);
    };
  }, [blob.data, family]);
  return (
    <div className="file-view">
      {failed || blob.isError ? (
        <NoPreview content={content} artifactId={artifactId} version={version} why={t("files.previewFailed")} />
      ) : letters === null ? (
        <Loading />
      ) : (
        <div className="file-view__font" role="img" aria-label={title} style={{ fontFamily: `"${family}"` }}>
          {["min(56px, 10cqi)", "min(28px, 9cqi)", "16px"].map((size) => (
            <p key={size} style={{ fontSize: size }}>
              {letters}
            </p>
          ))}
        </div>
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
    <div className="file-view">{failed ? <p className="small muted">{t("files.previewFailed")}</p> : <Loading />}</div>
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
        <Loading />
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
  const tooMuch = useMemo(() => svg !== null && drawsTooMuch(svg), [svg]);
  const src = useMemo(() => svg && `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, [svg]);
  return (
    <div className="file-view file-view--image">
      {failed || tooMuch ? (
        <p className="small muted">{t("files.previewFailed")}</p>
      ) : (
        <ImageZoom src={src || null} alt={t("files.imageAlt", { title })} onSwipe={onSwipe} />
      )}
    </div>
  );
}

/** A notebook's plot. One whose bytes are damaged says so: the browser would leave its place empty. */
function Plot({ part, title }: { part: Extract<NotebookPart, { kind: "image" }>; title: string }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="small muted">{t("live.canvas.imageFailed")}</p>;
  return (
    <img
      src={part.src}
      width={part.width}
      height={part.height}
      alt={t("files.imageAlt", { title })}
      onError={() => setFailed(true)}
    />
  );
}

/**
 * A text file's text: JSON formatted and code highlighted as a code block reads them, Markdown and a notebook's cells
 * drawn, a calendar's events and a contact file's people as what they say. A very long one is plain text, and so are
 * the cells of a notebook with that much to color or draw. A notebook or a contact file with nothing to draw is the
 * text it is.
 */
function FileText({ content, text, title }: { content: ArtifactFileContent; text: string; title: string }) {
  const { t, i18n } = useTranslation();
  const ext = extensionOf(content.name);
  const parts = useMemo(() => (ext === "ipynb" && notebookParts(text)) || [], [ext, text]);
  const cards = useMemo(
    () => (["ics", "vcf"].includes(ext) ? fileCards(text, i18n.language) : []),
    [ext, text, i18n.language],
  );
  const drawn = useMemo(
    () => fitsMarkdown(parts.flatMap((p) => (p.kind === "markdown" || p.kind === "code" ? [p.text] : [])).join("\n")),
    [parts],
  );
  if (!text.trim()) return <p className="small muted">{t("missions.files.empty")}</p>;
  if (parts.length > 0)
    return (
      <div className="file-view__doc file-view__cells">
        {parts.slice(0, MAX_FILE_PARTS).map((part, i) => {
          // biome-ignore-start lint/suspicious/noArrayIndexKey: a file's parts never move
          if (part.kind === "markdown" && drawn) return <Markdown key={i} source={part.text} title={title} />;
          if (part.kind === "code" && drawn) return <CodeBlock key={i} lang={part.lang} text={part.text} />;
          if (part.kind === "image") return <Plot key={i} part={part} title={title} />;
          return (
            <pre key={i} className="file-view__text">
              <code>{part.text}</code>
            </pre>
          );
          // biome-ignore-end lint/suspicious/noArrayIndexKey: a file's parts never move
        })}
        <NotShown left={parts.length - MAX_FILE_PARTS} />
      </div>
    );
  if (cards.length > 0)
    return (
      <div className="file-view__doc file-view__cells">
        {cards.slice(0, MAX_FILE_PARTS).map((card, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a file's cards never move
          <section key={i} className="file-view__card">
            <h3>{card.title || content.name}</h3>
            {card.lines.length > 0 && <p>{card.lines.join("\n")}</p>}
          </section>
        ))}
        <NotShown left={cards.length - MAX_FILE_PARTS} />
      </div>
    );
  if (text.length > MAX_COLORED_CHARS)
    return (
      <pre className="file-view__text">
        <code>{text}</code>
      </pre>
    );
  if (isJsonFile(content.name, content.contentType)) return <CodeBlock lang="json" text={text} />;
  if (isMarkdownFile(content.name, content.contentType) && fitsMarkdown(text))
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
