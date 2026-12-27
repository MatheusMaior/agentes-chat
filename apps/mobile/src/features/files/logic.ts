import type { ArtifactDetail, ArtifactKind } from "@agenteschat/client";
import {
  extensionOf,
  fileIcon,
  formatBytes,
  hasThumbnail,
  isCodeName,
  isJsonFile,
  isMarkdownFile,
  previewKind,
  previewType,
} from "@agenteschat/client/lib/files";
import { filePath } from "@agenteschat/client/lib/message-links";
import { cutRoom, type NameShape } from "@agenteschat/ui/file-name";
import { type LiveScreen, liveRoute, opensLive, type PhoneLiveKind } from "../live-files/routes";
import { albumHeight } from "./mosaic";

/**
 * Files on a message: which ones show as pictures, the card's tile and
 * line ("MD", "Documento · 4 KB"), how a viewer shows each, and the name a shared copy gets.
 */

/**
 * How the app shows a file: inline picture or video, the document screen (Markdown, text, PDF, an audio file's
 * player), a live file's own screen (ADR 0196), an Office file as the server read it (ADR 0198: a workbook's grid, a
 * deck's slides, a Word document's page; an old table in the same grid), or only its card.
 */
export type FileView =
  | "image"
  | "video"
  | "audio"
  | "markdown"
  | "text"
  | "pdf"
  | "html"
  | "live"
  | "sheet"
  | "deck"
  | "word"
  | "other";

/** The word under the name ("Imagem", "PDF", "Documento"…): `mobile.files.type.<key>`. */
export type FileTypeKey =
  | "image"
  | "video"
  | "pdf"
  | "document"
  | "table"
  | "code"
  | "archive"
  | "diff"
  | "diagram"
  | "page"
  | "text"
  | "spreadsheet"
  | "slides"
  | "canvas"
  | "file";

export interface FileInfo {
  /** The name shown, with its extension ("Resumo da home.md", "home.png"). */
  name: string;
  view: FileView;
  type: FileTypeKey;
  /** The tile's label: the extension in capitals, at most 4 letters ("MD", "PDF", "CSV"). */
  ext: string;
  /** Bytes, when known. */
  size: number | null;
  /** The clean MIME type ("" when unknown). */
  mime: string;
}

/** Raster types the app draws (expo-image); SVG and the rest open as a card. */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/heic", "image/heif"]);
/** Video types the phones play (expo-video); WebM only plays on Android, so iPhone falls back to the card. */
const VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/x-m4v", "video/webm"]);
/** Names that already say "video" while the file's details load (no jump from card to player). */
export const VIDEO_EXT = new Set(["mp4", "mov", "m4v", "webm"]);
/** Names that say "picture": while the details load, and when the stored type doesn't (an upload typed as bytes). */
export const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "heic", "heif"]);

/** Use the upload type first, then the name on older messages. Details arriving cannot move the caption. */
interface PhotoRef {
  title?: string | undefined;
  deleted?: boolean;
  name?: string;
  contentType?: string;
}

export function photoRef(file: PhotoRef) {
  if (file.deleted) return false;
  const mime = previewType(file.contentType ?? "");
  return mime && mime !== "application/octet-stream"
    ? IMAGE_TYPES.has(mime)
    : IMAGE_EXT.has(extensionOf(file.name || file.title || ""));
}

/** A standalone photo or an album can carry a caption. A single video keeps the inline player. */
export function photoCaption(files: readonly PhotoRef[], local: readonly { type: string }[] = []): boolean {
  if (files.length) {
    if (local.length) return false;
    return files.every((file) => photoRef(file) || (files.length > 1 && videoRef(file)));
  }
  return (
    local.length > 0 &&
    local.every((f) => f.type.startsWith("image/") || (local.length > 1 && f.type.startsWith("video/")))
  );
}

export function videoRef(file: PhotoRef) {
  if (file.deleted) return false;
  const mime = previewType(file.contentType ?? "");
  return mime && mime !== "application/octet-stream"
    ? VIDEO_TYPES.has(mime)
    : VIDEO_EXT.has(extensionOf(file.name || file.title || ""));
}

/** The same quiet line before and after an upload. A missing size or extension leaves no dangling separator. */
export function fileFacts(name: string, size: number | undefined, locale: string): string {
  const ext = extensionOf(name).toUpperCase();
  return [ext, size === undefined ? "" : formatBytes(locale, size)].filter(Boolean).join(" · ");
}
const TEXT_EXT = new Set(["txt", "log", "csv", "tsv", "json", "yml", "yaml", "toml", "xml", "ini", "env", "mmd"]);

/** Non-file artifacts: the extension their download gets (as the server names them). */
const KIND_EXT: Record<Exclude<ArtifactKind, "file">, string> = {
  document: "md",
  table: "csv",
  diff: "patch",
  diagram: "mmd",
  html: "html",
  block: "html",
  poll: "json",
  choices: "json",
  // A live file downloads as the Office file other apps open (ADR 0198); a canvas as its shapes.
  spreadsheet: "xlsx",
  slides: "pptx",
  canvas: "json",
};

const KIND_TYPE: Record<Exclude<ArtifactKind, "file">, FileTypeKey> = {
  document: "document",
  table: "table",
  diff: "diff",
  diagram: "diagram",
  html: "page",
  block: "page",
  poll: "file",
  choices: "file",
  spreadsheet: "spreadsheet",
  slides: "slides",
  canvas: "canvas",
};

export { extensionOf, isCodeName, stillAt, videoClock } from "@agenteschat/client/lib/files";

/** The tile's label: "MD", "PDF", "JPEG" (4 letters at most); "" → the caller shows an icon. */
export const extLabel = (ext: string) => ext.slice(0, 4).toUpperCase();

/** A break the eye doesn't see: where a name without spaces may part (`nameText`). */
const BREAK = "\u200b";
/** A join the eye doesn't see: a line never parts there. */
const JOIN = "\u2060";

/**
 * A name's shape (the kit's `nameShape`, `cutShape`, as the web's card draws it) as one string for a `Text`: its head
 * may wrap where the web's does (after a space or a "-", and after a "_" or a "." too), with one more break before its
 * tail, and the tail never parts (its spaces and hyphens the kinds that don't break, and a join after a cut's "…",
 * after which a line may otherwise part), so the extension stays with the last word, or with a cut name's end.
 */
export function nameText(shape: NameShape): string {
  const head = shape.head.replace(/([_.])/gu, `$1${BREAK}`);
  const tail = shape.tail.replace(/ /g, "\u00a0").replace(/-/g, "\u2011").replace(/…/g, `…${JOIN}`);
  return head && !head.endsWith(BREAK) ? `${head}${BREAK}${tail}` : `${head}${tail}`;
}

/**
 * Where the search for a name's longest cut that fits stands (`FileNameText`), in the letters a cut keeps
 * (`cutShape`): the longest known to fit and the shortest known not to.
 */
export interface CutSearch {
  fit: number;
  over: number;
}

/**
 * The search once the whole name didn't fit: only the "…" and the extension known to fit (all a cut can be), the
 * whole name known not to.
 */
export const cutSearch = (name: string): CutSearch => ({ fit: 0, over: cutRoom(name) + 1 });

/** The cut to measure next, halving what is left as the web's card does (`fitName`); null once `fit` is the answer. */
export const nextCut = ({ fit, over }: CutSearch): number | null => (over - fit > 1 ? (fit + over) >> 1 : null);

/** What a cut measured says. */
export const measuredCut = (search: CutSearch, keep: number, fits: boolean): CutSearch =>
  fits ? { ...search, fit: keep } : { ...search, over: keep };

/** UTF-8 bytes of a text (the size of a document artifact, which has no stored size here). */
export function utf8Bytes(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** Adds `.ext` unless the name already ends with it. */
export function withExtension(name: string, ext: string): string {
  if (!ext) return name;
  return extensionOf(name) === ext.toLowerCase() ? name : `${name}.${ext}`;
}

/** What a viewer and a card need to know about an artifact. */
export function fileInfo(a: Pick<ArtifactDetail, "kind" | "title" | "content">): FileInfo {
  const c = a.content;
  if (c.kind === "file") {
    const name = c.name || a.title;
    const ext = extensionOf(name);
    const mime = previewType(c.contentType);
    // The type says what it is; a file stored as plain bytes goes by its name.
    const untyped = !mime || mime === "application/octet-stream";
    // Spreadsheets, decks and Word documents the server reads for the app to draw (ADR 0198), CSV included.
    const office = OFFICE_VIEW[previewKind(mime, name) ?? ""];
    let view: FileView = "other";
    if (IMAGE_TYPES.has(mime) || (untyped && IMAGE_EXT.has(ext))) view = "image";
    else if (VIDEO_TYPES.has(mime) || (untyped && VIDEO_EXT.has(ext))) view = "video";
    else if (mime === "application/pdf" || ext === "pdf") view = "pdf";
    else if (previewKind(mime) === "audio" || (untyped && previewKind("", name) === "audio")) view = "audio";
    else if (office) view = office;
    // A page is shown as a page (its source isn't the point), before the text types it is one of.
    else if (mime === "text/html" || ext === "html" || ext === "htm") view = "html";
    else if (isMarkdownFile(name, mime)) view = "markdown";
    else if (TEXT_EXT.has(ext) || mime.startsWith("text/") || isJsonFile(name, mime) || (untyped && isCodeName(name)))
      view = "text";
    return { name, view, type: fileType(name, mime, view), ext: extLabel(ext), size: c.size, mime };
  }
  const ext = KIND_EXT[c.kind];
  const name = withExtension(a.title, ext);
  // A document is a live file (ADR 0200): it opens on its own screen as every live kind.
  const view: FileView = opensLive(c.kind)
    ? "live"
    : c.kind === "html"
      ? "html"
      : c.kind === "table"
        ? "sheet"
        : "other";
  const size = c.kind === "document" ? utf8Bytes(c.markdown) : null;
  return { name, view, type: KIND_TYPE[c.kind], ext: extLabel(ext), size, mime: "" };
}

/** The Office previews, by the kind `previewKind` names them. */
const OFFICE_VIEW: Record<string, FileView> = {
  "office-sheet": "sheet",
  "office-slides": "deck",
  "office-doc": "word",
};

function fileType(name: string, mime: string, view: FileView): FileTypeKey {
  if (view === "image") return "image";
  if (view === "video") return "video";
  if (view === "pdf") return "pdf";
  if (view === "markdown") return "document";
  const icon = fileIcon(name, mime);
  if (icon === "image") return "image";
  if (icon === "table") return "table";
  if (icon === "code") return "code";
  if (icon === "archive") return "archive";
  if (icon === "page") return "page";
  if (icon === "slides") return "slides";
  if (icon === "document") return view === "text" ? "text" : "document";
  return view === "text" ? "text" : "file";
}

/**
 * A video's height for `width` in a message: one box (16:9), the video whole inside it. Its own shape is known only
 * once it loads, and a box that took it then would move the rows around it.
 */
export const videoHeight = (width: number) => Math.round((width * 9) / 16);

/** A lone picture's height for `width`: one box (4:3), the picture whole inside it, for the video's reason. */
export const singleImageHeight = (width: number) => Math.round(width * 0.75);

/** Keep a long screenshot wide enough to recognise. Only the preview uses this crop. */
export const MIN_PHOTO_RATIO = 3 / 4;

function fitBox(width: number, maxHeight: number, ratio: number) {
  const height = Math.round(width / ratio);
  return height <= maxHeight ? { width, height } : { width: Math.round(maxHeight * ratio), height: maxHeight };
}

/**
 * A lone photo fits inside the space of a four-tile album, even in a narrow reply. Keep the same frame while
 * uploading and once sent. Older messages with no dimensions reserve a 4:3 box before decoding.
 */
export function singleImageBox(
  width: number,
  ratio: number | undefined,
  bubbled = false,
): { width: number; height: number } {
  const available = bubbled ? Math.min(width, 240) : width;
  if (!ratio) return { width: available, height: singleImageHeight(available) };
  return fitBox(available, albumHeight(width), Math.max(MIN_PHOTO_RATIO, ratio));
}

/**
 * A standalone video plays in place with its entire frame visible, up to 400 points tall. Without dimensions
 * reserve a 16:9 player.
 */
export const videoBox = (width: number, ratio: number | undefined) =>
  ratio ? fitBox(width, 400, ratio) : { width, height: videoHeight(width) };

/** The widths the server makes a picture small to for a tile (`thumbUrl`; its 96 is for faces). */
export type TileWidth = 480 | 960;

/**
 * The small copy a tile loads, for a tile `points` across at its longest side on a screen of `scale` pixels per point:
 * 480 while that covers the tile's pixels, else 960. The server fits the picture inside a square of that side, so the
 * longest side is the one that has to be covered.
 */
export const tileWidthFor = (points: number, scale: number): TileWidth => (points * scale <= 480 ? 480 : 960);

/** A tile's small copy in the image cache: its file, version and width (the whole file's entry is `id@version`). */
export const tileKey = (id: string, version: number, width: TileWidth) => `${id}@${version}@${width}`;

/** Names of the pictures the server makes small, for a file whose type isn't known yet (or says nothing). */
const SMALL_EXT = new Set(["jpg", "jpeg", "png", "webp"]);

/**
 * Whether the server makes this picture small for a tile (`hasThumbnail`): a JPEG, PNG or WebP by its type, or by its
 * name while its details haven't come (or its type says nothing, an upload stored as plain bytes). A GIF keeps its
 * frames and the rest (a HEIC) shows as its own file.
 */
export function makesSmall(detail: Pick<ArtifactDetail, "title" | "content"> | undefined, title: string): boolean {
  const content = detail?.content.kind === "file" ? detail.content : null;
  const mime = content ? previewType(content.contentType) : "";
  if (mime && mime !== "application/octet-stream") return hasThumbnail(mime);
  return SMALL_EXT.has(extensionOf(content?.name || detail?.title || title));
}

/** The thumbnail and the lightbox open the same revision. Without it a tile would fetch the full image. */
export function messagePicture(ref: FileRef) {
  const version = ref.version ?? ref.detail?.shownVersion;
  const id = version === undefined ? null : ref.id;
  return { id, version, small: id !== null && makesSmall(ref.detail, ref.name || ref.title || "") };
}

/**
 * A safe file name for a copy in the cache (and the name the share sheet shows): no folders, no
 * characters iOS or other apps refuse, not empty, not too long (the extension is kept).
 */
export function safeFileName(name: string, fallback = "file"): string {
  const cleaned = name
    .normalize("NFC")
    // Path separators and characters file systems refuse.
    .replace(/[/\\:*?"<>|]/g, "-")
    // Control characters.
    .replace(/\p{Cc}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    // No leading dots (hidden files) or trailing dots/spaces.
    .replace(/^[.\s]+/, "")
    .replace(/[.\s]+$/, "");
  const base = cleaned || fallback;
  const MAX = 120;
  if (base.length <= MAX) return base;
  const ext = extensionOf(base);
  // Never half of an emoji, which no path can hold.
  const cut = (text: string, max: number) =>
    text
      .slice(0, max)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trim();
  if (!ext) return cut(base, MAX);
  const stem = base.slice(0, base.length - ext.length - 1);
  return `${cut(stem, MAX - ext.length - 1)}.${ext}`;
}

/** The web Drive opened at this file (`filePath`), the address a file's link carries. */
export function driveWebUrl(apiUrl: string, orgId: string, id: string, version?: number): string {
  return `${apiUrl.replace(/\/+$/, "")}${filePath(orgId, id, version)}`;
}

/** A download URL the server returned: signed (absolute, no session needed) or ours (relative, needs it). */
export function resolveDownloadUrl(apiUrl: string, url: string): { uri: string; needsSession: boolean } {
  if (/^https?:\/\//i.test(url)) {
    // A signed storage URL can share the API URL's text prefix without sharing
    // its origin. Never send the app session cookie to that host.
    return { uri: url, needsSession: new URL(url).origin === new URL(apiUrl).origin };
  }
  const base = apiUrl.replace(/\/+$/, "");
  return { uri: `${base}${url.startsWith("/") ? "" : "/"}${url}`, needsSession: true };
}

/**
 * Where a shared copy comes from: the text the app already has (documents, diagrams, pages, small
 * text files), or a download (uploaded files, tables and code changes as CSV / .patch exports, live files as the
 * Office file other apps open).
 */
export type ShareSource =
  | { from: "text"; text: string; name: string; mime: string }
  | { from: "download"; name: string; mime: string }
  /** Made by the server: a table's CSV, a change's .patch, a live file as it is now (no format: a canvas's JSON). */
  | { from: "export"; format?: "csv" | "patch" | "xlsx" | "pptx"; name: string; mime: string };

export function shareSource(a: Pick<ArtifactDetail, "kind" | "title" | "content">): ShareSource {
  const info = fileInfo(a);
  const name = safeFileName(info.name);
  const c = a.content;
  switch (c.kind) {
    case "document":
      return { from: "text", text: c.markdown, name, mime: "text/markdown" };
    case "diagram":
      return { from: "text", text: c.mermaid, name, mime: "text/plain" };
    case "html":
      return { from: "text", text: c.html, name, mime: "text/html" };
    case "block":
      return c.spec
        ? {
            from: "text",
            text: JSON.stringify(c.spec, null, 2),
            name: safeFileName(withExtension(a.title, "json")),
            mime: "application/json",
          }
        : { from: "text", text: c.html ?? "", name, mime: "text/html" };
    case "poll":
      return { from: "text", text: [c.question, ...c.options].join("\n"), name, mime: "text/plain" };
    case "choices":
      return {
        from: "text",
        text: c.questions.map((q) => [q.question, ...q.options.map((o) => o.label)].join("\n")).join("\n\n"),
        name,
        mime: "text/plain",
      };
    case "table":
      return { from: "export", format: "csv", name, mime: "text/csv" };
    case "diff":
      return { from: "export", format: "patch", name, mime: "text/x-patch" };
    // A live file as the Office file other apps open, made from it as it is now (ADR 0198).
    case "spreadsheet":
      return {
        from: "export",
        format: "xlsx",
        name,
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      };
    case "slides":
      return {
        from: "export",
        format: "pptx",
        name,
        mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      };
    case "canvas":
      return { from: "export", name, mime: "application/json" };
    case "file":
      return { from: "download", name, mime: info.mime };
  }
}

/** The picture `by` away in the viewer, which doesn't wrap round: its index, or null past the first or the last. */
export function pageStep(index: number, by: -1 | 1, count: number): number | null {
  const to = index + by;
  return to >= 0 && to < count ? to : null;
}

interface ViewerControls {
  zoomed: boolean;
  chrome: boolean;
  restore: boolean;
}

/** Show how to leave and navigate immediately. A playing video can then hide its controls on idle. */
export const initialViewerControls: ViewerControls = { zoomed: false, chrome: true, restore: false };

/** Zoom hides the bars temporarily. A tap or the video's own controls make an explicit choice instead. */
export function viewerControls(
  state: ViewerControls,
  action: "zoom" | "fit" | "tap" | "show" | "hide" | "page",
): ViewerControls {
  if (action === "page") return initialViewerControls;
  if (action === "zoom") return state.zoomed ? state : { zoomed: true, chrome: false, restore: state.chrome };
  if (action === "fit")
    return state.zoomed ? { zoomed: false, chrome: state.restore || state.chrome, restore: false } : state;
  const chrome = action === "tap" ? !state.chrome : action === "show";
  return state.chrome === chrome && !state.restore ? state : { zoomed: state.zoomed, chrome, restore: false };
}

/**
 * A tap that started on the bars is theirs: on Android their ⋮ is a native menu the page's own tap still saw, so the
 * bars went away as it opened. A page tap this soon after a touch on the bars is let go.
 */
export const BAR_TAP_MS = 600;

/**
 * The page's tap was the bars' own (`BAR_TAP_MS`). Both times come from a clock that only runs forward
 * (`performance.now()`): the wall clock can stand still or jump, and then a touch on the bars kept every later
 * tap.
 */
export const barsTookTap = (now: number, barsTouchedAt: number | null) =>
  barsTouchedAt !== null && now - barsTouchedAt <= BAR_TAP_MS;

/** Keep the arrow positions stable across digit changes. Leave 72 points for a conversation with an unread
 * badge when possible. The PDF reader already has Send a copy in its native header. */
export function viewerToolbar(width: number, touch: number, position: string, scale: number, sendCopy = true) {
  const room = width - (sendCopy ? touch + 8 : 0) - (position ? 2 * touch + 8 : 0);
  const minTalk = Math.max(touch, Math.min(72, room - 32));
  const counter = position ? Math.max(0, Math.min(room - minTalk, Math.ceil(position.length * 8 * scale))) : 0;
  const talkWidth = room - counter;
  const talk = talkWidth >= 224 * scale ? "preview" : talkWidth >= 120 * scale ? "label" : "icon";
  return { counter, talk } as const;
}

/** The sender identifies a picture or video. Keep filenames (including generated ones) whole in More. */
export function viewerHeading(author: string, name: string, date: string, audience: string | null) {
  return {
    title: author.trim() || name,
    subtitle: date,
    spoken: [author.trim(), name, date, audience].filter(Boolean).join(", "),
  };
}

/** `id@version` pairs for the picture viewer's route (`?files=a@2,b@1`), and back. */
/** A picture or a video, when the place a viewer opened from knew which (`mediaViewOf`). */
export type MediaView = "image" | "video";

/**
 * The files a viewer pages through, in its link: `id@version`, and `~v` or `~i` when the place knew a video or a
 * picture, so its page draws it at once instead of waiting for the file's details.
 */
export function encodeFileList(
  files: { id: string; version?: number | undefined; view?: MediaView | undefined }[],
): string {
  return files
    .map((f) => `${f.version ? `${f.id}@${f.version}` : f.id}${f.view ? `~${f.view === "video" ? "v" : "i"}` : ""}`)
    .join(",");
}

/**
 * The version a viewer's page shows: the one the place names (the Drive's), else an older one its details show, else
 * none (the newest, as a message's tiles draw it). The tile and the page read the same cache entry and hand-off
 * (`pictureKey`) with it.
 */
export const viewerVersion = (ref: FileRef): number | undefined =>
  ref.version ?? (ref.detail && ref.detail.shownVersion < ref.detail.version ? ref.detail.shownVersion : undefined);

/** A file's picture or video, by its details or else its name; undefined when neither says. */
export function mediaViewOf(ref: FileRef): MediaView | undefined {
  if (ref.detail) {
    const view = fileInfo(ref.detail).view;
    return view === "image" || view === "video" ? view : undefined;
  }
  return photoRef(ref) ? "image" : videoRef(ref) ? "video" : undefined;
}

/** A file as it's opened from where it shows: what's known of it before (or once) its details load. */
export interface FileRef {
  id: string;
  /** The version shown there, when it's a particular one. */
  version?: number | undefined;
  /** Its name: "print.png" already says it's a picture while its details load. */
  title?: string | undefined;
  name?: string;
  contentType?: string;
  kind?: ArtifactKind | undefined;
  /** Its details, once loaded: what it is for sure. */
  detail?: Pick<ArtifactDetail, "kind" | "title" | "content" | "shownVersion" | "version"> | undefined;
}

/**
 * A picture or a video, which open in the picture viewer: by its details when they're known (`fileInfo`), else by
 * its name, as `fileInfo` reads an upload stored without a type.
 */
export function isMediaFile(ref: FileRef): boolean {
  if (!ref.detail && ref.kind !== undefined && ref.kind !== "file") return false;
  return mediaViewOf(ref) !== undefined;
}

export type FileRoute =
  | { pathname: "/images"; params: { files: string; at: string; from?: string } }
  | { pathname: "/file/[id]"; params: { id: string; v?: string } }
  | { pathname: LiveScreen; params: { id: string } };

/** A live file's kind, from its details or from the kind the place names (ADR 0196). */
export function liveKindOfRef(ref: FileRef): PhoneLiveKind | null {
  const kind = ref.detail?.kind ?? ref.kind;
  return opensLive(kind) ? kind : null;
}

/**
 * Where a file opens, the one way in from every place that shows one: a picture or a video straight in the picture
 * viewer, among the pictures and videos beside it (`siblings`, in the order they show, so the viewer pages through
 * them) at the one tapped; a live file on its own screen, as it is now (ADR 0196 §9); anything else in the file screen,
 * at an older version when that's the one shown. `from`: the deck it opened from, told where the person stops.
 */
export function fileRoute(ref: FileRef, siblings?: readonly FileRef[]): FileRoute {
  const live = liveKindOfRef(ref);
  if (live) return liveRoute(live, ref.id);
  if (!isMediaFile(ref)) {
    // Its details say whether the version shown is an older one; without them, the version the place names.
    const older = ref.detail && ref.detail.shownVersion < ref.detail.version ? ref.detail.shownVersion : undefined;
    const v = ref.detail ? older : ref.version;
    return { pathname: "/file/[id]", params: { id: ref.id, ...(v ? { v: String(v) } : {}) } };
  }
  const media = (siblings ?? []).filter(isMediaFile);
  const at = media.findIndex((f) => f.id === ref.id);
  const pages = at >= 0 ? media : [ref];
  return {
    pathname: "/images",
    params: {
      files: encodeFileList(pages.map((f) => ({ id: f.id, version: viewerVersion(f), view: mediaViewOf(f) }))),
      at: String(Math.max(at, 0)),
    },
  };
}

export function decodeFileList(
  raw: string | string[] | undefined,
): { id: string; version?: number; view?: MediaView }[] {
  const s = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  return s.split(",").flatMap((part) => {
    const [head = "", mark] = part.trim().split("~");
    const [id = "", v] = head.split("@");
    if (!/^[\w-]{1,64}$/.test(id)) return [];
    const n = v ? Number(v) : Number.NaN;
    const view: MediaView | undefined = mark === "v" ? "video" : mark === "i" ? "image" : undefined;
    return [{ id, ...(Number.isInteger(n) && n > 0 ? { version: n } : {}), ...(view ? { view } : {}) }];
  });
}

/** The message an album lists the pictures and videos of: its words, who sent it, and what answering it does. */
export interface AlbumFrom {
  channelId: string;
  messageId: string;
  threadId?: string | null | undefined;
}

/** A picture or a video in an album, with its shape (width over height) when the place knew it. */
export interface AlbumEntry {
  ref: FileRef;
  ratio: number | null | undefined;
}

/**
 * The album screen's link (`/album`): a message's pictures and videos one under the other, as a chat app lists an
 * album, opened at the one tapped. The files as the viewer's link names them (`encodeFileList`), their shapes (`r`, so
 * the list lays out at once, before any detail comes) and the message they came on.
 */
export function albumRoute(entries: readonly AlbumEntry[], at: number, from: AlbumFrom | null) {
  const files = encodeFileList(
    entries.map(({ ref }) => ({ id: ref.id, version: viewerVersion(ref), view: mediaViewOf(ref) })),
  );
  const r = entries
    .map(({ ratio }) => (ratio && Number.isFinite(ratio) ? String(Number(ratio.toFixed(3))) : ""))
    .join(",");
  return {
    pathname: "/album" as const,
    params: {
      files,
      r,
      at: String(Math.max(0, Math.min(at, entries.length - 1))),
      ...(from ? { c: from.channelId, m: from.messageId, ...(from.threadId ? { t: from.threadId } : {}) } : {}),
    },
  };
}

/**
 * A file a viewer's or an album's link names (`decodeFileList`) as the screens open it: with its details once they
 * came; before them, the picture or video its link said it was, so it opens among the others at once.
 */
export function linkedRef(
  linked: { id: string; version?: number | undefined; view?: MediaView | undefined },
  detail: FileRef["detail"],
): FileRef {
  const stand = linked.view === "video" ? "video/mp4" : linked.view === "image" ? "image/jpeg" : undefined;
  return {
    id: linked.id,
    ...(linked.version ? { version: linked.version } : {}),
    ...(detail ? { detail, title: detail.title } : stand ? { contentType: stand } : {}),
  };
}

/** Shapes an album's link names (`albumRoute`), one per file: null where it named none or nothing sensible. */
export function decodeRatios(raw: string | string[] | undefined, count: number): (number | null)[] {
  const parts = (Array.isArray(raw) ? raw.join(",") : (raw ?? "")).split(",");
  return Array.from({ length: count }, (_, i) => {
    const n = Number(parts[i] ?? "");
    return parts[i] && Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, 0.25), 4) : null;
  });
}

/** The tallest an album's picture shows, against its width: a taller one is cropped to it. */
export const ALBUM_TALLEST = 1.5;

/** An album item's height across `width`: its own shape, at most `ALBUM_TALLEST` (a shape not known: square). */
export const albumItemHeight = (width: number, ratio: number | null | undefined) =>
  Math.round(width * Math.min(1 / (ratio || 1), ALBUM_TALLEST));

/** Where each item of an album starts and how tall it is, `gap` apart (a list's `getItemLayout`). */
export function albumOffsets(heights: readonly number[], gap: number) {
  let offset = 0;
  return heights.map((length) => {
    const at = { offset, length };
    offset += length + gap;
    return at;
  });
}

/** How many pictures and how many videos an album holds; one not known yet counts as a picture. */
export function albumCounts(views: readonly (MediaView | undefined)[]) {
  const videos = views.filter((v) => v === "video").length;
  return { photos: views.length - videos, videos };
}

/**
 * The soft edge under an album's clear bar (iOS): from the screen's top down to where its first item rests, `gap` under
 * the bar (`bar`, the status bar's height included), the page's color held strong under the status bar (`hold`, a share
 * of the band). Nothing at rest lies under it; an item scrolled up blurs and fades under the bar's title and buttons, as
 * under the system's own edge. None before the bar is measured.
 */
export function albumEdge(bar: number, statusBar: number, gap: number) {
  if (bar <= 0) return null;
  const band = bar + gap;
  return { band, hold: Math.min(1, Math.max(0, statusBar / band)) };
}

/** Names that are never a picture or a video: they open the file screen without asking for the details first. */
const DOCUMENT_EXT = new Set([
  ...["md", "markdown", "mdx", "txt", "log", "csv", "tsv", "json", "yml", "yaml", "toml", "xml", "ini", "env"],
  ...["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "rtf", "html", "htm"],
  ...["zip", "tar", "gz", "patch", "diff", "js", "ts", "tsx", "py", "rb", "go", "rs", "java", "swift", "sql", "sh"],
]);

/**
 * Its details, or its kind and name, already say where a file opens: a picture's or a video's name, or a document's.
 * A name with no extension, or one the app doesn't know (a video in a rarer format), says nothing.
 */
export function whereKnown(ref: FileRef): boolean {
  if (ref.detail) return true;
  if (ref.kind !== undefined && ref.kind !== "file") return true;
  return isMediaFile(ref) || DOCUMENT_EXT.has(extensionOf(ref.title ?? ""));
}

/**
 * A long text in pieces of at most `lines` lines and `chars` characters each, drawn one under the other: one text view
 * as tall as a long file goes past what the phone can draw in one piece, and showed blank. A line longer than a piece
 * (minified code, data on one line) is cut into pieces of its own, so a cut inside a line falls between two pieces and
 * every newline left inside a piece is the text's own.
 */
export function textChunks(text: string, lines = 120, chars = 6000): string[] {
  const out: string[] = [];
  let piece: string[] = [];
  let size = 0;
  for (const whole of text.split("\n")) {
    for (const line of lineParts(whole, chars)) {
      if (piece.length > 0 && (piece.length >= lines || size + line.length > chars)) {
        out.push(piece.join("\n"));
        piece = [];
        size = 0;
      }
      piece.push(line);
      size += line.length + 1;
    }
  }
  if (piece.length > 0 || out.length === 0) out.push(piece.join("\n"));
  return out;
}

/** `line` in parts of at most `size` characters, never between the two halves of one character (an emoji). */
function lineParts(line: string, size: number): string[] {
  const parts: string[] = [];
  let at = 0;
  while (line.length - at > size) {
    let end = at + size;
    const code = line.charCodeAt(end);
    if (code >= 0xdc00 && code <= 0xdfff) end -= 1;
    parts.push(line.slice(at, end));
    at = end;
  }
  parts.push(line.slice(at));
  return parts;
}

// ── A PDF's first page on its cards (`pdf-preview.tsx`) ──────────────────────────────────────────────────────────

/**
 * The most a PDF may weigh for a card to draw its first page: the phone's renderer reads the whole file, and past this
 * a card would download a large file only to show the top of a page. Heavier ones keep their type's tile.
 */
export const PDF_PREVIEW_MAX_BYTES = 15 * 1024 * 1024;

/** The query a PDF's copy in the cache and its pages' sizes are read under: its screen and its previews share it. */
export const pdfCopyKey = (orgId: string, id: string, version: number) =>
  ["org", orgId, "artifacts", "pdf", id, version] as const;

/** A PDF whose first page a card draws: a file read as a PDF, of a known size up to `PDF_PREVIEW_MAX_BYTES`. */
export function pdfPreviewable(detail: Pick<ArtifactDetail, "kind" | "title" | "content"> | undefined): boolean {
  if (detail?.content.kind !== "file") return false;
  const info = fileInfo(detail);
  return info.view === "pdf" && info.size !== null && info.size > 0 && info.size <= PDF_PREVIEW_MAX_BYTES;
}

/** A file picked on the phone that is a PDF (by its type, else by its name). */
export const isLocalPdf = (f: { type: string; name: string }) =>
  f.type === "application/pdf" || extensionOf(f.name) === "pdf";

/**
 * The path the renderer reads for a file on the phone: it takes a path, not a link, and only drops `file://` from one
 * (a picked file's name keeps its spaces and accents escaped in the link, which the path must not have).
 */
export function localPdfPath(uri: string): string {
  const path = uri.replace(/^file:\/\//, "");
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** What holding a file offers, in order. */
export type FileHoldKey = "open" | "download" | "copy" | "photos" | "share" | "drive";

/**
 * Open and Download can start from a message's file reference while its details load. The other actions depend on
 * the file's type and whether it lives in the Drive (ADR 0113).
 */
export function fileHoldKeys(view: string | null, inDrive: boolean): FileHoldKey[] {
  if (view === null) return ["open", "download"];
  return [
    "open",
    "download",
    ...(view === "image" || view === "video" ? (["photos"] as const) : []),
    "copy",
    ...(inDrive ? (["share", "drive"] as const) : []),
  ];
}

/** A choice of the picture viewer's ⋯ (`viewerMenu`). */
export type ViewerMenuKey = "photos" | "copyImage" | "download" | "show" | "drive" | "share";

/**
 * The picture viewer's ⋯, in three groups, as its bars show them: keeping it (Save to Photos, Copy image for a picture,
 * Download), where it lives (Show in conversation, when the viewer opened away from its message, and See in the Drive),
 * then who sees it (Share). Send a copy is the bar's own button. A file whose details haven't come: Download alone.
 */
export function viewerMenu(
  view: FileView | null,
  inDrive: boolean,
  canShow: boolean,
): { key: ViewerMenuKey; section: "keep" | "where" | "who" }[] {
  if (view === null) return [{ key: "download", section: "keep" }];
  const media = view === "image" || view === "video";
  return [
    ...(media ? [{ key: "photos" as const, section: "keep" as const }] : []),
    ...(view === "image" ? [{ key: "copyImage" as const, section: "keep" as const }] : []),
    { key: "download", section: "keep" },
    ...(canShow ? [{ key: "show" as const, section: "where" as const }] : []),
    ...(inDrive
      ? [
          { key: "drive" as const, section: "where" as const },
          { key: "share" as const, section: "who" as const },
        ]
      : []),
  ];
}

/**
 * The viewer's strip of the album's pictures under the words, on each system's look. iOS (as Photos): thin frames 40
 * tall, `thin` wide and `apart` from each other, the one in sight at its own shape (`MIN` to `MAX` wide), `around` from its
 * neighbours. Android: squares `size` across, `step` apart, the one in sight ringed (`ring` wide, `ringGap` out).
 */
export const STRIP = {
  ios: { height: 40, thin: 26, apart: 2, around: 6, min: 30, max: 64, radius: 4 },
  android: { size: 44, step: 52, radius: 6, ring: 2, ringGap: 2 },
} as const;

/** Where each frame of the strip stands (`left` from the strip's start, `width`), the one in sight centred on `middle`. */
export function stripFrames(
  count: number,
  current: number,
  ratio: number | null,
  middle: number,
  look: "ios" | "android",
): { left: number; width: number }[] {
  if (look === "android") {
    const { size, step } = STRIP.android;
    return Array.from({ length: count }, (_, i) => ({ left: middle - size / 2 + (i - current) * step, width: size }));
  }
  const { height, thin, apart, around, min, max } = STRIP.ios;
  const shown = Math.min(Math.max(Math.round(height * (ratio && ratio > 0 ? ratio : 1)), min), max);
  const start = middle - shown / 2;
  return Array.from({ length: count }, (_, i) => {
    if (i === current) return { left: start, width: shown };
    if (i < current) return { left: start - around - (current - i) * (thin + apart) + apart, width: thin };
    return { left: start + shown + around + (i - current - 1) * (thin + apart), width: thin };
  });
}
