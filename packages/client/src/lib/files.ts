import { DRIVE_FILE_BYTES, UPLOAD_PART_BYTES } from "@agenteschat/tokens/files";
import { SKILL_ASSET_BYTES, SKILL_TEXT_BYTES, SKILL_ZIP_BYTES } from "@agenteschat/tokens/skills";
import { numberFormat } from "./format";

/**
 * The most a file sent in one request, or read whole, may have. A file sent by a person may be larger, up to what the
 * server says (`useMaxFileBytes`); a server too old to say takes this.
 */
export const MAX_UPLOAD_BYTES = DRIVE_FILE_BYTES;
export const MAX_UPLOAD_MB = MAX_UPLOAD_BYTES / 1024 / 1024;
/** The text and scripts, and the images and other files, a skill keeps, in MB. */
export const SKILL_TEXT_MB = SKILL_TEXT_BYTES / 1024 / 1024;
export const SKILL_ASSET_MB = SKILL_ASSET_BYTES / 1024 / 1024;
export { SKILL_ZIP_BYTES };
/** The largest skill .zip the server takes, in whole MB: what the apps say, a little under what they let through. */
export const SKILL_ZIP_MB = Math.floor(SKILL_ZIP_BYTES / 1024 / 1024);

/** Previews bigger than this are download-only (the bytes load into memory). Videos stream instead: any size plays. */
export const MAX_PREVIEW_BYTES = 25 * 1024 * 1024;

/**
 * How a file shows inline: from its bytes (`image`, `pdf`, `video`, `audio`, and `page`, an HTML file drawn as a page
 * in the isolated frame an agent's page runs in, ADR 0019), or as the server read it (ADR 0198): a workbook drawn by
 * the spreadsheet view (`office-sheet`), a deck by the slides view (`office-slides`), a Word document's HTML in an
 * isolated frame (`office-doc`).
 */
export type PreviewKind = "image" | "pdf" | "video" | "audio" | "page" | OfficePreviewKind;

/** The Office previews, which the server reads (`…/preview`) instead of the apps loading the bytes. */
export type OfficePreviewKind = "office-sheet" | "office-slides" | "office-doc";

/** Whether a preview is an Office file's (drawn from the server's reading, never from its bytes). */
export const isOfficePreview = (kind: PreviewKind | null | undefined): kind is OfficePreviewKind =>
  kind === "office-sheet" || kind === "office-slides" || kind === "office-doc";

/**
 * The only types previewed inline (ADR 0025): raster images and PDF, loaded
 * from the download as a blob of exactly this type; videos and audio, played by a
 * media player straight from the download (in parts), never as a page; HTML as a
 * page, only in the isolated frame (no `allow-same-origin`, no network) an agent's
 * page runs in (ADR 0019); and Office files the server reads for the apps to draw
 * (ADR 0198). An SVG is none of them (`isSvgFile`); the rest are download-only.
 */
const PREVIEW: Record<string, PreviewKind> = {
  "image/png": "image",
  "image/jpeg": "image",
  "image/gif": "image",
  "image/webp": "image",
  "application/pdf": "pdf",
  "video/mp4": "video",
  "video/webm": "video",
  "video/quicktime": "video",
  "audio/mpeg": "audio",
  "audio/mp3": "audio",
  "audio/mp4": "audio",
  "audio/x-m4a": "audio",
  "audio/aac": "audio",
  "audio/wav": "audio",
  "audio/x-wav": "audio",
  "audio/wave": "audio",
  "audio/ogg": "audio",
  "audio/opus": "audio",
  "audio/webm": "audio",
  "audio/flac": "audio",
  "audio/x-flac": "audio",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "office-sheet",
  "application/vnd.ms-excel": "office-sheet",
  "application/vnd.oasis.opendocument.spreadsheet": "office-sheet",
  "text/csv": "office-sheet",
  "text/tab-separated-values": "office-sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "office-slides",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "office-doc",
  "text/html": "page",
};

/** "relatorio.final.PDF" → "pdf" ("" without one). */
export const extensionOf = (name: string) => {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name.trim());
  return m?.[1]?.toLowerCase() ?? "";
};

/** The names of the previewed types above. */
const PREVIEW_BY_EXTENSION: Record<string, PreviewKind> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  pdf: "pdf",
  mp4: "video",
  webm: "video",
  mov: "video",
  mp3: "audio",
  m4a: "audio",
  aac: "audio",
  wav: "audio",
  ogg: "audio",
  oga: "audio",
  opus: "audio",
  flac: "audio",
  xlsx: "office-sheet",
  xls: "office-sheet",
  ods: "office-sheet",
  csv: "office-sheet",
  tsv: "office-sheet",
  pptx: "office-slides",
  docx: "office-doc",
  html: "page",
  htm: "page",
};

/**
 * `image`, `pdf`, `video`, `audio`, `page`, an Office preview, or null (download only). `contentType` may carry
 * parameters; `name`, when given, says what a generic type (`application/octet-stream`, `text/plain`) doesn't, for
 * Office, audio and HTML files only.
 */
export function previewKind(contentType: string, name?: string): PreviewKind | null {
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const byType = PREVIEW[base];
  if (byType) return byType;
  const byName = name ? PREVIEW_BY_EXTENSION[extensionOf(name)] : undefined;
  return byName && (isOfficePreview(byName) || byName === "audio" || byName === "page") ? byName : null;
}

/**
 * What a file's name says its preview is ("tela.png"), for the box a message's attachment keeps before its details
 * load: a message names its files, their types come with each file.
 */
export const previewKindOfName = (name: string): PreviewKind | null => PREVIEW_BY_EXTENSION[extensionOf(name)] ?? null;

/** A file the viewer shows as a picture, with its zoom: a raster image small enough to load whole. */
export const isPreviewImage = (content: { contentType: string; size: number }) =>
  previewKind(content.contentType) === "image" && content.size <= MAX_PREVIEW_BYTES;

const THUMBNAIL_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
/** Pictures the server makes small for a tile (`thumbUrl`): a GIF keeps its animation, anything else its own path. */
export const hasThumbnail = (contentType: string) => THUMBNAIL_TYPES.has(previewType(contentType));

/** The clean MIME type for a preview blob (never what the browser would sniff). */
export const previewType = (contentType: string) => contentType.split(";")[0]?.trim().toLowerCase() ?? "";

/** The design system icons a file can show (all exist in `@agenteschat/ui`'s `IconName`). */
export type FileIconName = "image" | "video" | "document" | "table" | "slides" | "archive" | "code" | "page" | "file";

const BY_EXTENSION: Record<string, FileIconName> = {
  pptx: "slides",
  ppt: "slides",
  odp: "slides",
  key: "slides",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  svg: "image",
  bmp: "image",
  heic: "image",
  mp4: "video",
  m4v: "video",
  mov: "video",
  webm: "video",
  mkv: "video",
  avi: "video",
  pdf: "document",
  doc: "document",
  docx: "document",
  odt: "document",
  rtf: "document",
  txt: "document",
  md: "document",
  csv: "table",
  tsv: "table",
  xls: "table",
  xlsx: "table",
  ods: "table",
  zip: "archive",
  tar: "archive",
  gz: "archive",
  tgz: "archive",
  bz2: "archive",
  xz: "archive",
  "7z": "archive",
  rar: "archive",
  json: "code",
  js: "code",
  mjs: "code",
  ts: "code",
  tsx: "code",
  jsx: "code",
  py: "code",
  rb: "code",
  go: "code",
  rs: "code",
  java: "code",
  sh: "code",
  yml: "code",
  yaml: "code",
  toml: "code",
  sql: "code",
  html: "page",
  htm: "page",
  patch: "code",
  diff: "code",
};

/** Code files read in the code font, highlighted by their extension; any other text in the app's. */
const CODE_EXT = new Set(
  "ts tsx js jsx mjs cjs json py rb go rs java kt swift c h cc cpp hpp cs php sh bash zsh yml yaml toml sql css scss html xml vue svelte lua dart".split(
    " ",
  ),
);

/** A file whose name says it is code ("app.ts"). */
export const isCodeName = (name: string) => CODE_EXT.has(extensionOf(name));

/** A Markdown file, by its name or its type: the viewers draw it as a document. */
export const isMarkdownFile = (name: string, contentType = "") =>
  ["md", "markdown", "mdx"].includes(extensionOf(name)) || previewType(contentType) === "text/markdown";

/** An SVG, by its name or its type: a picture that may carry scripts, so never a blob of the app's (`previewKind`). */
export const isSvgFile = (name: string, contentType = "") =>
  extensionOf(name) === "svg" || previewType(contentType) === "image/svg+xml";

/** A JSON file, by its name or its type (`application/json`, `…+json`): the viewers show it formatted. */
export const isJsonFile = (name: string, contentType = "") =>
  extensionOf(name) === "json" || /^application\/(?:[\w.-]+\+)?json$/.test(previewType(contentType));

/** An icon for a file from its name, then its type. */
export function fileIcon(name: string, contentType = ""): FileIconName {
  const byName = BY_EXTENSION[extensionOf(name)];
  if (byName) return byName;
  const type = previewType(contentType);
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type === "application/pdf") return "document";
  if (type.includes("presentation") || type === "application/vnd.ms-powerpoint") return "slides";
  if (type.startsWith("text/")) return "document";
  if (type.includes("zip") || type.includes("compressed")) return "archive";
  return "file";
}

/** "820 bytes", "1,2 MB" in the active locale (Intl units: no strings to translate). */
export function formatBytes(locale: string, bytes: number) {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;
  let value = Math.max(0, bytes);
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  const digits = i === 0 || value >= 10 ? 0 : 1;
  // Rounded here too: the phone's engine (Hermes on iOS) drops `maximumFractionDigits` for a unit and wrote 38,882 MB.
  const rounded = Math.round(value * 10 ** digits) / 10 ** digits;
  // A kept formatter (`numberFormat`): file rows call this on every render, and a new one asks the platform's ICU.
  return numberFormat(locale, {
    style: "unit",
    unit: units[i],
    // English's short byte is "byte" whatever the count ("820 byte"): the long one is plural where it should be.
    unitDisplay: i === 0 ? "long" : "short",
    maximumFractionDigits: digits,
  }).format(rounded);
}

/** Within the upload limit (`useMaxFileBytes`), checked before sending; the server checks again. */
export const fitsUpload = (file: { size: number }, maxBytes: number) => file.size <= maxBytes;

/** Files this large go up in parts (ADR 0328); a smaller one is a single request. */
export const goesInParts = (file: { size: number }) => file.size > UPLOAD_PART_BYTES;

/** `onChange` once per whole percent of an upload's progress (0 to 1), not on every packet. */
export function byPercent(onChange: (share: number) => void) {
  let last = -1;
  return (share: number) => {
    const percent = Math.floor(share * 100);
    if (percent === last) return;
    last = percent;
    onChange(share);
  };
}

/**
 * A picture's or a video's width over its height, when the server read both (`width`/`height` on the file's content or
 * on its ref in a message), kept between 1:4 and 4:1: a lone picture and every video in a conversation take that shape
 * before they load.
 */
export const pictureRatio = (size: { width?: number; height?: number } | null | undefined) =>
  size?.width && size.height && size.width > 0 && size.height > 0
    ? Math.min(4, Math.max(0.25, size.width / size.height))
    : undefined;

/** A video's cover, a fifth of the way in, never further than this (seconds). */
const STILL_MAX_S = 2;
const STILL_SHARE = 0.2;

/**
 * Where a video's cover is taken (seconds), the phone's stills and the web's Drive cards alike: a moment into it, not
 * its first frame, which is often black (a fade in, a recording's first instant); 0 when its length isn't known.
 */
export function stillAt(duration: number): number {
  return duration > 0 ? Math.min(STILL_MAX_S, duration * STILL_SHARE) : 0;
}

/** "0:07", "12:05", "1:02:09": a video's time. */
export function videoClock(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/**
 * Files with comments in the viewer (ADR 0208), by type: a picture, a video, a PDF, or an HTML file, a page (the
 * server's `mediaOfType`, the same list); null for any other file. Comments there point at a place in them.
 */
export function mediaKindOfType(contentType: string | null | undefined): "image" | "video" | "pdf" | "page" | null {
  const kind = PREVIEW[(contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? ""];
  return kind === "image" || kind === "video" || kind === "pdf" || kind === "page" ? kind : null;
}

/** `mediaKindOfType` of an artifact as the apps hold it (its `content`, when it carries one); an agent's page too. */
export function mediaKindOfArtifact(
  artifact: { kind: string; content?: { kind?: string; contentType?: string } } | null | undefined,
): "image" | "video" | "pdf" | "page" | null {
  if (artifact?.kind === "html") return "page";
  if (artifact?.kind !== "file" || artifact.content?.kind !== "file") return null;
  return mediaKindOfType(artifact.content.contentType);
}
