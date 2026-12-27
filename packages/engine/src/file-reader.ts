import { inflateSync } from "node:zlib";
import { readEmailFile } from "@agenteschat/adapters";
import type { WorkbookData } from "@agenteschat/live";
import { PDF_MEDIA_TYPE, type ToolImage } from "@agenteschat/providers";
import {
  findInside,
  gunzipped,
  heldFile,
  type InnerFile,
  isGzip,
  isTar,
  LOCKED_ENTRY,
  tarFiles,
  tidyPath,
  zipFiles,
} from "./archive";
import { fileContentType } from "./artifacts";
import { MODEL_IMAGE_BYTES, sniffModelImage } from "./avatars";
import {
  docText,
  type EmailWords,
  emailText,
  epubText,
  isRtf,
  msgContents,
  odfText,
  pptText,
  REST_UNREAD,
  rtfText,
} from "./document-text";
import { ValidationError } from "./errors";
import { decodeXmlEntities, formatBytes, tableToCsv, textOfBytes } from "./format";
import { imageSize } from "./image-size";
import { CompoundFile } from "./office/cfb";
import { writeCsv } from "./office/csv";
import { OFFICE_LIMITS, officeEncrypted, officeTooLarge } from "./office/limits";
import { readOds } from "./office/ods-read";
import { isCompoundFile } from "./office/package";
import { readBiff } from "./office/xls-read";
import { untrustedBlock } from "./untrusted";

/**
 * Any file as an AI reads it (`fileForModel`, `read_file`): a picture or a PDF as itself, text and code as text,
 * documents and emails as their text, a spreadsheet as CSV per sheet, an archive as its listing and the text in its
 * files, and any one file inside another the same way (`inside`). What can't be shown gets a note with the exact
 * cause and one way out, never a bare "binary".
 *
 * `note` is read outside the block that marks untrusted text, so it holds our own words and numbers alone: a name or
 * an error taken from the file goes in `text`.
 */

/** A file past this is never read whole to be shown: a note says so. */
export const MODEL_FILE_READ_BYTES = 50_000_000;
/** The longest side a picture shown to an AI may have: past it Anthropic refuses a request with over 20 pictures. */
const MODEL_IMAGE_SIDE = 3_000;
/** The longest side of the copy made of a picture past either limit. */
const SMALLER_SIDE = 2_000;
/** Bigger pictures aren't decoded here: their pixels alone would take hundreds of MB. */
const DECODE_PIXELS = 50_000_000;
/** The biggest PDF shown at once: its base64 fits a computer's 8 MB frame (`MAX_FRAME_BYTES`) with room to spare. */
export const MODEL_PDF_BYTES = 5_000_000;
/** The most pages a PDF shown at once may have (Anthropic's limit per request). */
export const MODEL_PDF_PAGES = 100;
/** Text decoded from a file of no known text type, at most (a log or code under an odd type). */
const ANY_TEXT_BYTES = 5_000_000;
/** A declared text type (`text/csv`, `application/json`, YAML, XML): decoded at any size, `read_artifact` pages it. */
const TEXT_TYPE = /^text\/|json|xml|yaml/;
/** A PDF's text a connection that takes no PDFs reads in its place, at most (about 12,000 tokens). */
export const MODEL_PDF_TEXT_CHARS = 50_000;
/** The pages and time spent reading a PDF's text: past them the rest goes unread, and the AI is told so. */
const PDF_TEXT_PAGES = 500;
const PDF_TEXT_MS = 20_000;
/** An archive's files: how many are opened for their text, how many are named, and what all of them may unpack to. */
const ARCHIVE_OPEN_MAX = 300;
const ARCHIVE_NAMES_MAX = 2_000;
const ARCHIVE_TEXT_BYTES = 10_000_000;
/** The time spent on one file's parts, or on one archive's files: what is left past it goes unread, and is said. */
const READ_MS = 10_000;
/** How many files deep one path may go (a `.tgz` counts twice: the gzip and the tar in it). */
const INSIDE_LEVELS_MAX = 6;
const DOCUMENT_FILES_MAX = 100;
const SHEET_ROWS_MAX = 5000;
const SHEETS_MAX = 1_000;
/** The CSV cells written of one workbook, blanks included: one value in the last column makes every row that wide. */
const CSV_CELLS_MAX = 2_000_000;
/** The text those cells may hold in all: one long string can stand in every cell of a small file. */
const CSV_CHARS_MAX = 20_000_000;
/** Excel's last column (XFD): a cell past it is no real cell, and would make every row that wide. */
const SHEET_COLUMNS_MAX = 16_384;

export interface ModelFile {
  /** What the AI reads as text (the file's own text, or what was read out of it). */
  text?: string;
  /** Pictures and PDFs shown with the result. */
  images?: ToolImage[];
  /** One sentence on what was shown, or why it can't be and the way out. */
  note: string;
  /** A PDF shown as itself: its own text too, whole, for a reader that may take no PDFs (`openedFile` of an AI app). */
  pdfText?: string;
  /** An audio file, which may be one inside the file asked for: its words come from the speech service. */
  audio?: ReadFile;
  /** It holds files `inside` can open. */
  holdsFiles?: true;
}

/** A file to read: its bytes and what it is called. */
export interface ReadFile {
  name: string;
  contentType: string;
  bytes: Uint8Array;
}

const extensionOf = (name: string) => /\.([a-z0-9]{1,12})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
const AUDIO_EXTENSIONS = new Set(["mp3", "m4a", "ogg", "oga", "opus", "wav", "aac", "flac", "weba"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "webm", "mkv", "avi", "m4v", "wmv", "3gp"]);
const PICTURE_EXTENSIONS = new Set(["heic", "heif", "bmp", "tif", "tiff", "avif", "ico", "raw", "cr2", "nef", "psd"]);
/** Archives no reader here opens. */
const OTHER_ARCHIVES = new Set(["7z", "rar", "bz2", "tbz2", "xz", "txz", "zst", "cab"]);
/** Files read as a document by their name alone; an RTF or an old Office file is one under any name. */
const DOCUMENT_EXTENSIONS = new Set(
  "docx docm dotx pptx pptm ppsx xlsx xlsm xltx odt odp ods epub rtf eml msg doc xls ppt".split(" "),
);
const OLD_OFFICE: Record<string, string> = { doc: "docx", xls: "xlsx", ppt: "pptx" };
const WITH_COMPUTER = "With a computer, import_file copies it there to open with your own tools.";

/** A note as a connected AI app reads it: it opens files with `read_workspace` and has none of the agents' own tools. */
export const noteForApp = (note: string) =>
  note
    .replace(/ With a computer, import_file [^.]{0,300}\./g, "")
    .replace(/: review_media .{0,600}? Without a computer, tell/, " here. Tell")
    .replace("call read_artifact with this file's id", "read it again with the same id");

/** The type a file's name and declared type say (`.ts` declared `video/mp2t` is code, not video). */
export const isAudioFile = (name: string, contentType: string) =>
  contentType.startsWith("audio/") || AUDIO_EXTENSIONS.has(extensionOf(name));
const isVideoFile = (name: string, contentType: string) =>
  (contentType.startsWith("video/") && contentType !== "video/mp2t") || VIDEO_EXTENSIONS.has(extensionOf(name));
const isOtherPicture = (name: string, contentType: string) =>
  contentType.startsWith("image/") || PICTURE_EXTENSIONS.has(extensionOf(name));

/** A declared type as a note may say it: whoever sent the file chose it, so nothing but a type passes. */
const typeName = (contentType: string) =>
  /^[a-z]{1,20}\/[a-z0-9.+-]{1,80}(?=;|\s|$)/i.exec(contentType)?.[0] ?? "of no known type";

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05);
export const isPdf = (b: Uint8Array) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;

/** How the files people send begin, in hex: PDF, pictures, archives and Office, sound and video. */
const FILE_START =
  /^(25504446|89504e47|ffd8ff|47494638|52494646|504b0[35]|1f8b08|d0cf11e0|377abcaf|52617221|4f676753|494433|664c6143|1a45dfa3|.{8}66747970)/;

/** Whether bytes are a file's by themselves, whatever name they came under: a known format, or clean UTF-8 text. */
export function looksLikeFile({ name, contentType, bytes }: ReadFile): boolean {
  const start = Buffer.from(bytes.subarray(0, 8)).toString("hex");
  if (FILE_START.test(start) || isTar(bytes)) return true;
  // An MP3 or AAC with no header of its own: two bytes other things begin with too.
  if (/^fff[1-9ab]/.test(start) && isAudioFile(name, contentType)) return true;
  try {
    return !/[^\P{Cc}\t\n\f\r]/u.test(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return false;
  }
}

// Uploaded files are untrusted: every pattern here runs in linear time (no quantifier that can re-scan what another
// start already scanned), so a crafted file can't stall the server.
const PAGE_OBJECT = /\/Type\s*\/Page(?![a-zA-Z])/g;
const PAGES_TYPE = /\/Type\s*\/Pages\b/;
const COUNT = /\/Count\s+(\d+)/g;
const OBJECT_STREAM = /\/Type\s*\/ObjStm/g;
const STREAM_START = />>\s*stream\r?\n/y;
/** What one compressed object stream may inflate to: past it, its pages go uncounted. */
const OBJECT_STREAM_BYTES = 64_000_000;

/** Where each `/Type /ObjStm` dictionary's stream starts and ends (`endstream`), in one pass. */
function objectStreams(latin1: string): [number, number][] {
  const found: [number, number][] = [];
  OBJECT_STREAM.lastIndex = 0;
  for (let m = OBJECT_STREAM.exec(latin1); m; m = OBJECT_STREAM.exec(latin1)) {
    const close = latin1.indexOf(">", m.index + m[0].length);
    if (close < 0) break;
    STREAM_START.lastIndex = close;
    const head = STREAM_START.exec(latin1);
    if (!head) {
      OBJECT_STREAM.lastIndex = close;
      continue;
    }
    const start = close + head[0].length;
    const end = latin1.indexOf("endstream", start);
    if (end < 0) break;
    found.push([start, end]);
    OBJECT_STREAM.lastIndex = end;
  }
  return found;
}

/**
 * A PDF's pages (at least one): its page objects or its page tree's `/Count`, whichever says more, read in the
 * compressed object streams too (PDF 1.5+, where most generators keep them), so a long PDF never passes as short.
 */
export function pdfPages(bytes: Uint8Array): number {
  const latin1 = new TextDecoder("latin1").decode(bytes);
  const parts = [latin1];
  for (const [start, end] of objectStreams(latin1)) {
    try {
      parts.push(inflateSync(bytes.subarray(start, end), { maxOutputLength: OBJECT_STREAM_BYTES }).toString("latin1"));
    } catch {
      // Not Flate, cut, or too big: its pages go uncounted.
    }
  }
  let pages = 1;
  for (const part of parts) {
    pages = Math.max(pages, part.match(PAGE_OBJECT)?.length ?? 0);
    // A page tree's `/Count` sits in the same dictionary as its `/Type /Pages`, with no `>` between them.
    for (const dict of part.split(">")) {
      if (!PAGES_TYPE.test(dict)) continue;
      for (const m of dict.matchAll(COUNT)) pages = Math.max(pages, Number(m[1]));
    }
  }
  return pages;
}

/** What the AI is told of a file past `MODEL_FILE_READ_BYTES`, read by its name and type alone. */
export const tooBigToReadNote = (name: string, contentType: string, size: number) =>
  `It is a file of ${formatBytes(size)} (${extensionOf(name) ? `.${extensionOf(name)}, ` : ""}${typeName(contentType)}), too big to open here. Tell the person exactly that. ${WITH_COMPUTER}`;

/** One file that is no document or archive, from its bytes (an audio file's words are the caller's). */
export function readForModel(file: ReadFile): ModelFile {
  const { name, contentType, bytes } = file;
  const ext = extensionOf(name);
  const size = formatBytes(bytes.byteLength);
  const picture = sniffModelImage(bytes);
  if (picture) {
    const px = imageSize(bytes);
    const tooWide = px !== null && Math.max(px.width, px.height) > MODEL_IMAGE_SIDE;
    if (bytes.byteLength <= MODEL_IMAGE_BYTES && !tooWide) {
      return {
        images: [{ mediaType: picture, data: Buffer.from(bytes).toString("base64") }],
        note: "It is a picture: shown to you with this result.",
      };
    }
    return {
      note: `It is a picture of ${tooWide ? `${px.width} × ${px.height} pixels, past the ${MODEL_IMAGE_SIDE} a side` : `${size}, past the ${formatBytes(MODEL_IMAGE_BYTES)}`} an AI is shown at once, so it can't be shown to you here. Tell the person exactly that: a screenshot or a smaller copy of it would go through. ${WITH_COMPUTER}`,
    };
  }
  if (isPdf(bytes)) {
    const pages = pdfPages(bytes);
    if (bytes.byteLength <= MODEL_PDF_BYTES && pages <= MODEL_PDF_PAGES) {
      return {
        images: [{ mediaType: PDF_MEDIA_TYPE, data: Buffer.from(bytes).toString("base64"), pages, name }],
        note: `It is a PDF (${pages} ${pages === 1 ? "page" : "pages"}): shown to you with this result.`,
      };
    }
    return {
      note: `It is a PDF of ${size} and ${pages} pages, past the ${formatBytes(MODEL_PDF_BYTES)} and ${MODEL_PDF_PAGES} pages an AI is shown at once, so it can't be shown to you here. Tell the person exactly that: the pages that matter as a smaller PDF would go through. ${WITH_COMPUTER}`,
    };
  }
  if ((bytes.byteLength <= ANY_TEXT_BYTES || TEXT_TYPE.test(contentType)) && !isAudioFile(name, contentType)) {
    const text = textOfBytes(bytes);
    if (text !== null) return { text, note: "" };
  }
  if (isAudioFile(name, contentType)) return { audio: file, note: "" };
  if (isVideoFile(name, contentType)) {
    return {
      note: `It is a video (${size}), not shown to you as it is: review_media watches it on a computer, with frames across all of it and what is said, with times. Without a computer, tell the person exactly that: its sound as an audio file, or a few screenshots of it, would go through.`,
    };
  }
  if (OLD_OFFICE[ext]) {
    return {
      note: `It is an older Office file (.${ext}), which can't be read here. Tell the person exactly that: the same file saved as .${OLD_OFFICE[ext]} or PDF would go through. ${WITH_COMPUTER}`,
    };
  }
  if (isOtherPicture(name, contentType)) {
    return {
      note: `It is a picture in a format AIs can't open (${ext ? `.${ext}` : typeName(contentType)}). Tell the person exactly that: the same picture as PNG or JPEG (a screenshot of it works) would go through. ${WITH_COMPUTER}`,
    };
  }
  if (OTHER_ARCHIVES.has(ext)) {
    return {
      note: `It is a .${ext} archive (${size}), which can't be opened here. Tell the person exactly that: the same files as a .zip would go through. With a computer, import_file copies it there: open it with 7z, unar or tar, installing one if it is missing.`,
    };
  }
  return {
    note: `It is a binary file (${ext ? `.${ext}, ` : ""}${typeName(contentType)}, ${size}) that can't be shown to you as it is. Tell the person exactly that: what is in it as a PDF, a picture or text would go through. ${WITH_COMPUTER}`,
  };
}

let decoding: Promise<unknown> = Promise.resolve();

/** A picture's smaller copy, one at a time (each takes 4 bytes a pixel while it decodes); null when none can be made. */
function smallerPicture(bytes: Uint8Array): Promise<Uint8Array | null> {
  const made = decoding.then(() =>
    new Bun.Image(bytes, { maxPixels: DECODE_PIXELS })
      .resize(SMALLER_SIDE, SMALLER_SIDE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 85 })
      .bytes(),
  );
  decoding = made.catch(() => undefined);
  return made.then(
    (small) => (small.byteLength <= MODEL_IMAGE_BYTES ? small : null),
    () => null,
  );
}

/**
 * A tool's result with its pictures no wider nor taller than a model takes: one past `MODEL_IMAGE_SIDE` goes as a
 * smaller copy, or not at all when none can be made, and the text says which. Bytes are each tool's own limit.
 */
export async function fitModelPictures<T extends { content: string; images?: ToolImage[] }>(output: T): Promise<T> {
  if (!output.images?.length) return output;
  const images: ToolImage[] = [];
  const notes: string[] = [];
  for (const image of output.images) {
    const bytes = Buffer.from(image.data, "base64");
    const px = imageSize(bytes);
    if (!px || Math.max(px.width, px.height) <= MODEL_IMAGE_SIDE) {
      images.push(image);
      continue;
    }
    const small = await smallerPicture(bytes);
    const picture = `A picture of ${px.width} × ${px.height} pixels`;
    if (small) {
      images.push({ ...image, mediaType: "image/webp", data: Buffer.from(small).toString("base64") });
      notes.push(
        `[${picture} is shown to you as a smaller copy, at most ${SMALLER_SIDE} a side. If a detail is too small to read in it, say so.]`,
      );
    } else {
      notes.push(
        `[${picture} is not shown to you: past the ${MODEL_IMAGE_SIDE} a side an AI takes, and no smaller copy of it could be made.]`,
      );
    }
  }
  if (notes.length === 0) return output;
  return { ...output, content: [output.content, ...notes].join("\n"), images };
}

/** A PDF's text, page by page, as far as `PDF_TEXT_PAGES` and `PDF_TEXT_MS` go: "" when none can be read (a scan). */
export async function pdfText(
  bytes: Uint8Array,
): Promise<{ text: string; pages: number; read: number; locked: boolean }> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Given here, a bundled server needs no worker file beside it.
  // @ts-expect-error pdf.js ships no types for its worker module.
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker ??= await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const task = pdfjs.getDocument({ data: bytes.slice(), disableFontFace: true, verbosity: 0 });
  const out = { text: "", pages: 0, read: 0, locked: false };
  const parts: string[] = [];
  // ponytail: parsed on the server's own thread, as pdf.js does with no Worker; a Worker if big PDFs ever stall it.
  const timer = setTimeout(() => void task.destroy(), PDF_TEXT_MS);
  try {
    const doc = await task.promise;
    out.pages = doc.numPages;
    for (let n = 1; n <= Math.min(doc.numPages, PDF_TEXT_PAGES); n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      const page = content.items
        .map((i) => ("str" in i ? `${i.str}${i.hasEOL ? "\n" : ""}` : ""))
        .join("")
        .trim();
      if (page) parts.push(`## Page ${n}\n${page}`);
      out.read = n;
    }
  } catch (error) {
    // Not readable as a PDF, or past the time: what was read stays.
    out.locked = (error as Error)?.name === "PasswordException";
  } finally {
    clearTimeout(timer);
    await task.destroy().catch(() => undefined);
  }
  out.text = parts.join("\n\n");
  return out;
}

/** What one call may still unpack and write out, and until when. */
class Budget {
  private readonly until = Date.now() + READ_MS;
  /** What is left of the CSV written: an archive's workbooks share it. */
  cells = CSV_CELLS_MAX;
  chars = CSV_CHARS_MAX;
  constructor(public left: number) {}
  /** Counts bytes before they are unpacked; refused when they don't fit. */
  take(bytes: number) {
    if (bytes > this.left || this.late) throw officeTooLarge("unpacked");
    this.left -= bytes;
  }
  get late() {
    return Date.now() > this.until;
  }
}

const LOCKED = `It is locked with a password, so it can't be read here. Tell the person exactly that: a copy without the password would go through. ${WITH_COMPUTER}`;

const codeOf = (error: unknown) => (error instanceof ValidationError ? error.code : undefined);

/** Why a document or an archive couldn't be read, in our own words: an error may carry a name out of the file. */
function unreadNote(error: unknown, size: string): string {
  const code = codeOf(error);
  if (code === "office.encrypted") return LOCKED;
  const cause =
    code === "office.too_large"
      ? "it is past what is read of one file here"
      : code === "skill.too_many_files"
        ? "it holds more files than an archive read here may"
        : "it is damaged, or made in a way that can't be read here";
  return `It is a file (${size}) that couldn't be read: ${cause}. Tell the person exactly that: a new copy of it, or what matters in it as a PDF, may go through. ${WITH_COMPUTER}`;
}

/**
 * Any file as an AI reads it. `inside`: one file in it instead, by its path as the listing gives it, through as many
 * archives as the path names; or a folder in it, listed.
 */
export const openForModel = (file: ReadFile, inside?: string): Promise<ModelFile> =>
  openFile(file, inside === undefined ? undefined : tidyPath(inside), 0);

async function openFile(file: ReadFile, inside: string | undefined, level: number): Promise<ModelFile> {
  const { name, contentType, bytes } = file;
  const size = formatBytes(bytes.byteLength);
  if (level > INSIDE_LEVELS_MAX) {
    return { note: "Too many archives sit one inside another to open that one here. Tell the person exactly that." };
  }
  if (isGzip(bytes)) {
    let unpacked: Awaited<ReturnType<typeof gunzipped>>;
    try {
      unpacked = await gunzipped(file, MODEL_FILE_READ_BYTES);
    } catch (error) {
      const tooBig = (error as NodeJS.ErrnoException)?.code === "ERR_BUFFER_TOO_LARGE";
      return {
        note: `It is a gzip file (${size}) that ${tooBig ? `unpacks to more than the ${formatBytes(MODEL_FILE_READ_BYTES)} opened here` : "couldn't be unpacked: it is damaged"}. Tell the person exactly that. ${WITH_COMPUTER}`,
      };
    }
    return openFile({ ...unpacked, contentType: fileContentType(unpacked.name) }, inside, level + 1);
  }
  let held: Held | null;
  try {
    held = await filesIn(file);
  } catch (error) {
    return { note: unreadNote(error, size) };
  }
  if (inside) {
    const found = held && findInside(held.files, inside);
    if (!found) {
      return {
        note: held?.files.length
          ? "There is no such file in it: `inside` takes a path exactly as the list of its files gives it (read it without `inside` for the list), or a folder's path."
          : "It holds no files to open: read it without `inside`.",
      };
    }
    if ("folder" in found) return listingOf(found.folder, "It is a folder in it");
    const { file: one, rest } = found;
    const type = fileContentType(one.path, one.contentType);
    if (one.why === LOCKED_ENTRY) return { note: LOCKED };
    if (one.why) return { note: `That file can't be opened here: it is ${one.why}. Tell the person exactly that.` };
    if (one.cost > MODEL_FILE_READ_BYTES) return { note: tooBigToReadNote(one.path, type, one.size) };
    let data: Uint8Array;
    try {
      data = one.read();
    } catch (error) {
      return { note: unreadNote(error, formatBytes(one.size)) };
    }
    return openFile({ name: one.path.split("/").at(-1) ?? "", contentType: type, bytes: data }, rest, level + 1);
  }
  try {
    const document = documentOf(file, held, new Budget(OFFICE_LIMITS.unpackedBytes));
    if (document) return { ...withFiles(document, held), ...(held?.files.length ? { holdsFiles: true } : {}) };
  } catch (error) {
    return { note: unreadNote(error, size) };
  }
  if (held) return listingOf(held.files, `It is a ${isTar(bytes) ? "tar" : "zip"} archive`, size);

  const read = readForModel(file);
  if (isPdf(bytes)) return openPdf(file, read);
  if (!read.images && (sniffModelImage(bytes) || isOtherPicture(name, contentType))) {
    const small = await smallerPicture(bytes);
    if (!small) return read;
    return {
      images: [{ mediaType: "image/webp", data: Buffer.from(small).toString("base64") }],
      note: `It is a picture ${sniffModelImage(bytes) ? "too big to show as it is" : "in a format not shown as it is"} (${size}): a smaller copy of it, at most ${SMALLER_SIDE} pixels a side, is shown to you with this result. If the answer hangs on a detail too small to read in it, say so: a picture of that part alone would show it.`,
    };
  }
  return read;
}

/**
 * A PDF with its own text read out of it: beside the PDF shown as itself, for the connections that take no PDFs
 * (`ToolImage.text`), and in place of one too big to show, for every AI.
 */
async function openPdf(file: ReadFile, read: ModelFile): Promise<ModelFile> {
  const { text, pages, read: pagesRead, locked } = await pdfText(file.bytes);
  if (locked) return { note: LOCKED };
  if (!text) return read;
  const unread = pagesRead < pages ? ` Only its first ${pagesRead} of ${pages} pages were read.` : "";
  const pdf = read.images?.[0];
  if (pdf) {
    const body = unread ? `${text}\n[${unread.trim()}]` : text;
    return {
      ...read,
      images: [{ ...pdf, text: untrustedBlock(`file ${file.name}`, body, MODEL_PDF_TEXT_CHARS) }],
      pdfText: body,
    };
  }
  return {
    text,
    note: `It is a PDF of ${formatBytes(file.bytes.byteLength)} and ${pages} pages, past the ${formatBytes(MODEL_PDF_BYTES)} and ${MODEL_PDF_PAGES} pages an AI is shown at once, so its pages aren't shown to you: its text, read out of it, follows, without its pictures, scanned pages or layout.${unread} If the answer hangs on those, tell the person exactly that: the pages that matter as a smaller PDF would go through.`,
  };
}

/** The files a zip, a tar or an email holds; an email's own words with them. */
interface Held {
  files: InnerFile[];
  email?: EmailWords;
}

async function filesIn({ name, contentType, bytes }: ReadFile): Promise<Held | null> {
  if (isZip(bytes)) return { files: apart(zipFiles(bytes)) };
  if (isTar(bytes)) return { files: apart(tarFiles(bytes)) };
  if (isCompoundFile(bytes) && extensionOf(name) === "msg") {
    const { email, files } = msgContents(new CompoundFile(bytes));
    return { files: apart(files), email };
  }
  if (extensionOf(name) !== "eml" && !contentType.startsWith("message/rfc822")) return null;
  // One its parser refuses (too many parts, no such headers) is read as any other file.
  const mail = await readEmailFile(bytes).catch(() => null);
  if (!mail) return null;
  const people = (list: { name?: string; address: string }[]) =>
    list.map((p) => (p.name ? `${p.name} <${p.address}>` : p.address)).join(", ");
  return {
    files: apart(
      mail.attachments.map((a, i) =>
        heldFile(a.filename || `attachment-${i + 1}`, a.bytes, { contentType: a.contentType }),
      ),
    ),
    email: { ...mail, from: people(mail.from), to: people(mail.to), cc: people(mail.cc) },
  };
}

/**
 * Files under names of their own, so each can be asked for: many mail apps call every pasted picture `image001.png`,
 * and a zip's names in an old alphabet can all read as the same `????.pdf`.
 */
function apart(files: InnerFile[]): InnerFile[] {
  const seen = new Set<string>();
  return files.map((f, i) => {
    const at = f.path.lastIndexOf("/") + 1;
    const path = seen.has(f.path) ? `${f.path.slice(0, at)}${i + 1}-${f.path.slice(at)}` : f.path;
    seen.add(path);
    return { ...f, path };
  });
}

/** Said in place of a sheet, a slide or a chapter that isn't there, is damaged, or doesn't fit in what is read. */
const PART_UNREAD = "[Not read: it is damaged or missing, or past what is read of one file.]";

/** A document as an AI is shown it: its text, then the files it holds. */
const withFiles = <T extends { text: string }>(document: T, held: Held | null): T => ({
  ...document,
  text: `${document.text || "(no text in it)"}${held ? filesLine(held) : ""}`,
});

/** A document as its text ("" when it has none); null for a file that is none. */
function documentOf(
  { name, bytes }: ReadFile,
  held: Held | null,
  budget: Budget,
): { text: string; note: string } | null {
  const ext = extensionOf(name);
  const said = (text: string, note: string) => ({ text, note });
  if (held?.email) return said(emailText(held.email), "It is an email: its headers and its words follow.");
  if (isRtf(bytes)) return said(rtfText(bytes), "Its text, read out of the document, follows.");
  if (isCompoundFile(bytes)) return oldDocument(bytes, budget);
  if (!held || !isZip(bytes)) return null;

  const byPath = new Map(held.files.map((f) => [f.path, f]));
  const part = (path: string) => {
    const f = byPath.get(path);
    if (!f) return null;
    if (f.why === LOCKED_ENTRY) throw officeEncrypted();
    budget.take(f.cost);
    return decodeUtf8(f.read());
  };
  const word = part("word/document.xml");
  if (word !== null) return said(docxText(word), "Its text, read out of the Word document, follows.");
  const slides = held.files
    .map((f) => ({ path: f.path, n: Number(/^ppt\/slides\/slide(\d+)\.xml$/.exec(f.path)?.[1] ?? Number.NaN) }))
    .filter((s) => Number.isFinite(s.n))
    .sort((a, b) => a.n - b.n);
  if (slides.length > 0 || ext === "pptx") {
    const text = slides.map(({ path, n }) => {
      const xml = orNull(() => part(path));
      return `## Slide ${n}\n${xml === null ? PART_UNREAD : pptxText(xml)}`;
    });
    return said(text.join("\n\n").trim(), "Its text, slide by slide, follows.");
  }
  if (byPath.has("xl/workbook.xml")) return said(xlsxText(part, budget), "Its sheets follow, each as CSV.");
  const type = byPath.has("mimetype") ? (part("mimetype") ?? "").trim() : "";
  if (type === "application/epub+zip" || ext === "epub") {
    // Its pages are HTML, the slowest text to read here: they stop where an archive's text does.
    budget.left = Math.min(budget.left, ARCHIVE_TEXT_BYTES);
    return said(epubText(part, PART_UNREAD), "Its text, chapter by chapter, follows.");
  }
  const odf = /^application\/vnd\.oasis\.opendocument\.([a-z]+)/.exec(type)?.[1];
  if (!odf) return null;
  if (/encryption-data/.test(part("META-INF/manifest.xml") ?? "")) throw officeEncrypted();
  if (odf === "spreadsheet") {
    // Its reader unpacks it within limits of its own; counted here for the archive it may be in.
    budget.take(byPath.get("content.xml")?.cost ?? 0);
    return said(workbookText(readOds(bytes), budget), "Its sheets follow, each as CSV.");
  }
  return said(odfText(part("content.xml") ?? ""), "Its text, read out of the document, follows.");
}

/** A Word, Excel or PowerPoint file from before 2007; null when it is another kind of file, or can't be read. */
function oldDocument(bytes: Uint8Array, budget: Budget): { text: string; note: string } | null {
  try {
    const file = new CompoundFile(bytes);
    if (file.has("EncryptedPackage")) throw officeEncrypted();
    budget.take(bytes.byteLength);
    if (file.has("Workbook")) {
      return { text: workbookText(readBiff(bytes), budget), note: "Its sheets follow, each as CSV." };
    }
    const text = file.has("WordDocument") ? docText(file) : file.has("PowerPoint Document") ? pptText(file) : "";
    return text ? { text, note: "It is an older Office file: its text, without its layout, follows." } : null;
  } catch (error) {
    // Anything else gets the note that asks for it saved as today's format.
    if (codeOf(error) === "office.encrypted") throw error;
    return null;
  }
}

const orNull = <T>(read: () => T): T | null => {
  try {
    return read();
  } catch {
    return null;
  }
};

/** The files a document holds: an email's attachments, the pictures and files put in an Office document or a book. */
function filesLine({ files, email }: Held): string {
  const shown =
    email === undefined ? files.filter((f) => /\/embeddings\/|\.(?:png|jpe?g|gif|webp|bmp)$/i.test(f.path)) : files;
  if (shown.length === 0) return "";
  const names = shown
    .slice(0, DOCUMENT_FILES_MAX)
    .map((f) => `${f.path} (${formatBytes(f.size)}${f.why ? `, ${f.why}` : ""})`);
  if (shown.length > DOCUMENT_FILES_MAX) names.push(`…and ${shown.length - DOCUMENT_FILES_MAX} more`);
  return `\n\n[Files in it, not shown here:\n${names.join("\n")}]`;
}

/** What a file in an archive is, when it is no text to list with the rest; null for text and documents. */
function kindOf(name: string, start: Uint8Array): string | null {
  const ext = extensionOf(name);
  if (isPdf(start) || ext === "pdf") return "a PDF";
  if (sniffModelImage(start) || PICTURE_EXTENSIONS.has(ext)) return "a picture";
  if (OTHER_ARCHIVES.has(ext) || isZip(start) || isGzip(start) || isTar(start)) return "an archive";
  if (textOfBytes(start) !== null) return null;
  return isAudioFile(name, "") ? "a recording" : isVideoFile(name, "") ? "a video" : "not plain text";
}

const UNREADABLE = "damaged, or made in a way that can't be read here";

/** An archive's files as an AI is shown them: their names, then the text of those that hold some. */
async function listingOf(files: InnerFile[], what: string, size?: string): Promise<ModelFile> {
  const budget = new Budget(ARCHIVE_TEXT_BYTES);
  const tooMuch = `past the ${formatBytes(ARCHIVE_TEXT_BYTES)} or the time read of one archive`;
  const open = async (f: InnerFile): Promise<{ text: string } | { why: string }> => {
    if (f.why) return { why: f.why };
    try {
      // Nothing yet, but refused past the time: a file's first bytes take some too.
      budget.take(0);
      let document = DOCUMENT_EXTENSIONS.has(extensionOf(f.path));
      if (!document) {
        const start = f.start();
        document = isRtf(start) || isCompoundFile(start);
        const kind = document ? null : kindOf(f.path, start);
        if (kind) return { why: kind };
      }
      if (f.cost > ANY_TEXT_BYTES) return { why: `past the ${formatBytes(ANY_TEXT_BYTES)} read of one file` };
      budget.take(f.cost);
      const bytes = f.read();
      if (document) {
        // The server's other work goes on between two documents.
        await new Promise((next) => setImmediate(next));
        const file = { name: f.path, contentType: f.contentType ?? "", bytes };
        const inner = await filesIn(file);
        const read = documentOf(file, inner, budget);
        if (read) return withFiles(read, inner);
      }
      const text = textOfBytes(bytes);
      if (text === null) return { why: document ? UNREADABLE : "not plain text" };
      return { text };
    } catch (error) {
      const code = codeOf(error);
      if (code === "office.encrypted") return { why: LOCKED_ENTRY };
      if (code === "office.too_large") return { why: tooMuch };
      return { why: UNREADABLE };
    }
  };
  const list: string[] = [];
  const texts: string[] = [];
  for (const [i, f] of files.slice(0, ARCHIVE_NAMES_MAX).entries()) {
    const read = i < ARCHIVE_OPEN_MAX ? await open(f) : { why: `past the first ${ARCHIVE_OPEN_MAX} files` };
    list.push(`${f.path} (${formatBytes(f.size)}${"why" in read ? `, not shown: ${read.why}` : ""})`);
    if ("text" in read) texts.push(`## ${f.path}\n${read.text}`);
  }
  if (files.length > ARCHIVE_NAMES_MAX) {
    list.push(
      `…and ${files.length - ARCHIVE_NAMES_MAX} more files, not listed. All of its folders: ${foldersOf(files)}`,
    );
  }
  return {
    text: [list.join("\n"), ...texts].join("\n\n"),
    note: `${what} (${size ? `${size}, ` : ""}${files.length} ${files.length === 1 ? "file" : "files"}), listed below. The text of its documents and text files follows the list; a file left out says why beside its name.${files.some((f) => f.why === LOCKED_ENTRY) ? " What is locked with a password can't be opened here: tell the person a copy without the password would go through." : ""} With a computer, import_file copies it there to unpack it.`,
    ...(files.length > 0 ? { holdsFiles: true } : {}),
  };
}

/** Where the files are, two folders deep, with how many each holds: what `inside` can list when names don't fit. */
function foldersOf(files: InnerFile[]): string {
  const counts = new Map<string, number>();
  for (const f of files) {
    const folder = f.path.split("/").slice(0, -1).slice(0, 2).join("/");
    if (folder) counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts]
    .slice(0, ARCHIVE_OPEN_MAX)
    .map(([folder, n]) => `${folder}/ (${n})`)
    .join(", ");
}

const decodeUtf8 = (b: Uint8Array) => new TextDecoder("utf-8").decode(b);

/** The runs of text in Office XML (`<w:t>`, `<a:t>`, `<t>`), one line per paragraph. */
function runsText(xml: string, paragraph: RegExp, run: RegExp): string {
  return xml
    .split(paragraph)
    .map((p) =>
      [...p.matchAll(run)]
        .map((m) => (m[1] === undefined ? "\t" : decodeXmlEntities(m[1])))
        .join("")
        .trimEnd(),
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const docxText = (xml: string) =>
  runsText(xml, /<\/w:p>/, /<w:t(?:\s[^<>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<\/w:tc>/g);

export const pptxText = (xml: string) => runsText(xml, /<\/a:p>/, /<a:t(?:\s[^<>]*)?>([^<]*)<\/a:t>/g);

const TEXT_RUN = /<t(?:\s[^<>]*)?>([^<]*)<\/t>/g;
const runText = (xml: string) => [...xml.matchAll(TEXT_RUN)].map((t) => decodeXmlEntities(t[1] ?? "")).join("");

/** What each `<open>…</close>` holds, in order: the first `open` before each `close` (a lazy match, in one pass). */
const bodiesOf = (xml: string, open: string, close: string) =>
  xml
    .split(close)
    .slice(0, -1)
    .flatMap((chunk) => {
      const at = chunk.indexOf(open);
      return at < 0 ? [] : [chunk.slice(at + open.length)];
    });

const CELL_HEAD = /<c\b([^<>]*?)(\/?)>/g;

/** Each `<c …>` of a sheet: its attributes and what it holds (empty when it closes itself). */
function cellsOf(xml: string): { attrs: string; body: string }[] {
  const cells: { attrs: string; body: string }[] = [];
  // Once no `</c>` is left, only the cells that close themselves can still be read.
  let closes = true;
  CELL_HEAD.lastIndex = 0;
  for (let m = CELL_HEAD.exec(xml); m; m = CELL_HEAD.exec(xml)) {
    if (m[2]) {
      cells.push({ attrs: m[1] ?? "", body: "" });
      continue;
    }
    if (!closes) continue;
    const start = m.index + m[0].length;
    const end = xml.indexOf("</c>", start);
    if (end < 0) {
      closes = false;
      continue;
    }
    cells.push({ attrs: m[1] ?? "", body: xml.slice(start, end) });
    CELL_HEAD.lastIndex = end + 4;
  }
  return cells;
}

/** A column's letters as its index (`A` → 0, `AB` → 27). */
const columnIndex = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** One sheet as the AI reads it: under its name, with a word when only its first rows are there. */
const sheetText = (name: string, csv: string, rows: number, cut: boolean) =>
  `## Sheet: ${name}\n${csv}${cut ? `\n[Only the first ${rows} rows are shown.]` : ""}`;

/** Every sheet of a workbook the apps' own readers opened, as CSV under its name. */
function workbookText({ sheets }: WorkbookData, budget: Budget): string {
  return sheets
    .map((sheet) => {
      const over = sheet.cells.findIndex((c) => {
        budget.chars -= typeof c.v === "string" ? c.v.length : 0;
        return budget.chars < 0;
      });
      const width = sheet.cells.reduce((n, c) => Math.max(n, c.c + 1), 1);
      const height = sheet.cells.reduce((n, c) => Math.max(n, c.r + 1), 0);
      const whole = over < 0 ? height : (sheet.cells[over]?.r ?? 0);
      const rows = Math.min(whole, SHEET_ROWS_MAX, Math.floor(budget.cells / width));
      budget.cells -= rows * width;
      const cells = sheet.cells.filter((c, i) => c.r < rows && (over < 0 || i < over));
      const csv = writeCsv({ ...sheet, cells }).trimEnd();
      return sheetText(sheet.name, csv || (rows < height ? "" : "(empty)"), rows, rows < height);
    })
    .join("\n\n");
}

/** Every sheet of a workbook as CSV under its name (shared strings, inline strings, numbers and booleans). */
export function xlsxText(
  part: (path: string) => string | null,
  budget = new Budget(OFFICE_LIMITS.unpackedBytes),
): string {
  const strings = bodiesOf(part("xl/sharedStrings.xml") ?? "", "<si>", "</si>").map(runText);
  const rels = new Map(
    [...(part("xl/_rels/workbook.xml.rels") ?? "").matchAll(/<Relationship\b[^<>]*>/g)].flatMap((m) => {
      const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
      const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
      return id && target ? [[id, target.replace(/^\/?xl\//, "")] as const] : [];
    }),
  );
  const sheets = [...(part("xl/workbook.xml") ?? "").matchAll(/<sheet\b[^<>]*>/g)].map((m, i) => ({
    name: decodeXmlEntities(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? `Sheet${i + 1}`),
    target: rels.get(/\br:id="([^"]+)"/.exec(m[0])?.[1] ?? "") ?? `worksheets/sheet${i + 1}.xml`,
  }));
  return sheets
    .slice(0, SHEETS_MAX)
    .map(({ name, target }) => {
      const xml = orNull(() => part(`xl/${target}`));
      if (xml === null) return sheetText(name, PART_UNREAD, 0, false);
      const grid: string[][] = [];
      let cut = false;
      for (const { attrs, body } of cellsOf(xml)) {
        const ref = /\br="([A-Z]+)(\d+)"/.exec(attrs);
        if (!ref) continue;
        const row = Number(ref[2]) - 1;
        if (row >= SHEET_ROWS_MAX) {
          cut = true;
          continue;
        }
        const column = columnIndex(ref[1] ?? "A");
        if (column >= SHEET_COLUMNS_MAX) continue;
        const type = /\bt="(\w+)"/.exec(attrs)?.[1];
        const v = /<v>([^<]*)<\/v>/.exec(body)?.[1];
        const value =
          type === "s"
            ? (strings[Number(v)] ?? "")
            : type === "inlineStr"
              ? runText(body)
              : type === "b"
                ? v === "1"
                  ? "TRUE"
                  : "FALSE"
                : decodeXmlEntities(v ?? "");
        if (value.length > budget.chars) {
          grid.length = Math.min(grid.length, row);
          cut = true;
          break;
        }
        budget.chars -= value.length;
        const cells = grid[row] ?? [];
        grid[row] = cells;
        cells[column] = value;
      }
      const width = Math.max(1, ...grid.map((r) => r?.length ?? 0));
      const fit = Math.min(grid.length, Math.floor(budget.cells / width));
      budget.cells -= fit * width;
      const rows = Array.from(grid.slice(0, fit), (r) => Array.from({ length: width }, (_, i) => r?.[i] ?? ""));
      const csv = rows.length ? tableToCsv(rows[0] ?? [], rows.slice(1)) : grid.length ? "" : "(empty)";
      return sheetText(name, csv, fit, cut || fit < grid.length);
    })
    .concat(sheets.length > SHEETS_MAX ? [`[${sheets.length - SHEETS_MAX} more sheets, not shown.]`] : [])
    .join("\n\n");
}

/** A document's text without what is said to an AI, in English, of the parts left out: an ellipsis in its place. */
const withoutOurWords = (text: string) =>
  text
    .replaceAll(PART_UNREAD, "…")
    .replaceAll(REST_UNREAD, "…")
    .replace(/^\[(?:Only the first \d+ rows are shown|\d+ more sheets, not shown)\.\]$/gm, "…");

/** What a file the apps don't draw themselves holds, as a person is shown it (`readForPerson`). */
export interface PersonFile {
  /** An email: its files are the ones attached to it. */
  email?: EmailWords;
  /** A document's words, its headings and slides marked as Markdown marks headings. */
  document?: string;
  /** The text of a file that is plain text. */
  text?: string;
  /** What an archive or an email holds. */
  files?: InnerFile[];
}

/**
 * A document, an email or an archive for a person to look at: the same readers and limits an AI's reading has, with
 * none of the words said to an AI. Null for a file that is none of them. `packed`: it came out of a gzip, whose own
 * content isn't opened again (one can hold itself for ever).
 */
export async function readForPerson(file: ReadFile, packed = false): Promise<PersonFile | null> {
  if (isGzip(file.bytes) && !packed) {
    const max = OFFICE_LIMITS.unpackedBytes;
    const inner = await gunzipped(file, max).catch((error: NodeJS.ErrnoException) => {
      throw error.code === "ERR_BUFFER_TOO_LARGE" ? officeTooLarge("unpacked") : error;
    });
    const read = await readForPerson({ ...inner, contentType: fileContentType(inner.name) }, true);
    return read ?? { files: [heldFile(inner.name, inner.bytes)] };
  }
  const held = await filesIn(file);
  if (held?.email) return held;
  const document = documentOf(file, held, new Budget(OFFICE_LIMITS.unpackedBytes));
  if (document) return { document: withoutOurWords(document.text) };
  if (held) return held;
  const text = textOfBytes(file.bytes);
  return text === null ? null : { text };
}

/** Where a file version's transcript is kept, beside its bytes: made once, gone with them. */
export const transcriptKey = (blobKey: string) => `${blobKey}.transcript.txt`;
