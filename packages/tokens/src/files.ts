const MIB = 1024 * 1024;

/** The most a file may be in one request, or whole in memory. A bigger one goes up in parts (ADR 0328). */
export const DRIVE_FILE_BYTES = 256 * MIB;
/** One part of an upload, and the largest file sent in one request by an app that knows parts. */
export const UPLOAD_PART_BYTES = 8 * MIB;
/** The most parts a bucket takes in one upload (S3 and R2). */
const UPLOAD_MAX_PARTS = 10_000;
/** The part size of a file of `size` bytes: `UPLOAD_PART_BYTES` up to 78 GB, then whole MiB so its parts fit. */
export const uploadPartBytes = (size: number) =>
  Math.max(UPLOAD_PART_BYTES, Math.ceil(size / UPLOAD_MAX_PARTS / MIB) * MIB);

/** The most files and folders, together, one zip is asked for by id: they go in its address, which servers limit. */
export const DRIVE_ZIP_IDS = 200;

/** The bundle in a workspace's exported zip, beside its `wiki/` and `drive/`: what an import of that zip reads. */
export const EXPORT_BUNDLE_FILE = "agentes-chat.json";

/** Public Drive links last one day from creation or renewal unless a different duration was requested. */
export const DRIVE_LINK_DEFAULT_MINUTES = 24 * 60;
/** Only this explicit choice removes the time limit. Missing, zero or invalid minutes never do. */
export type DriveLinkMinutes = number | "never";

/**
 * The files the server reads out as a page for the apps to show (`…/preview`), by extension, each with the type it is
 * served with: a document's or an email's words, the picture a design file carries, the list of an archive's files.
 */
export const READ_FILE_TYPES: Record<string, string> = {
  doc: "application/msword",
  dot: "application/msword",
  ppt: "application/vnd.ms-powerpoint",
  pps: "application/vnd.ms-powerpoint",
  pot: "application/vnd.ms-powerpoint",
  odt: "application/vnd.oasis.opendocument.text",
  ott: "application/vnd.oasis.opendocument.text-template",
  odp: "application/vnd.oasis.opendocument.presentation",
  otp: "application/vnd.oasis.opendocument.presentation-template",
  odg: "application/vnd.oasis.opendocument.graphics",
  rtf: "application/rtf",
  epub: "application/epub+zip",
  eml: "message/rfc822",
  msg: "application/vnd.ms-outlook",
  pages: "application/vnd.apple.pages",
  numbers: "application/vnd.apple.numbers",
  key: "application/vnd.apple.keynote",
  sketch: "application/x-sketch",
  fig: "application/x-figma",
  xd: "application/vnd.adobe.xd",
  procreate: "application/x-procreate",
  kra: "application/x-krita",
  ora: "application/x-openraster",
  "3mf": "model/3mf",
  zip: "application/zip",
  tar: "application/x-tar",
  gz: "application/gzip",
  tgz: "application/gzip",
  jar: "application/java-archive",
  apk: "application/vnd.android.package-archive",
  ipa: "application/x-ios-app",
  whl: "application/x-wheel+zip",
  xpi: "application/x-xpinstall",
};

/** Text shows whole up to this size: past it a page stalls. */
export const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;

/**
 * The text of file bytes, or null when they are binary. UTF-8 first; a UTF-16 BOM decodes as UTF-16; otherwise
 * bytes with no NUL and few control characters are Windows-1252 text (an Excel CSV export, a Latin-1 file).
 */
export function textOfBytes(bytes: Uint8Array): string | null {
  const bom =
    bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  if (bom) return new TextDecoder(bom).decode(bytes, { stream: true });
  if (bytes.includes(0)) return null;
  try {
    // `stream`: a character cut at the end (the read stopped mid-file) is no reason to call it binary.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
  } catch {
    let control = 0;
    for (const b of bytes) if ((b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) || b === 0x7f) control++;
    // ponytail: control-byte share as the binary test; magic bytes would catch a NUL-free binary that passes it.
    return control > bytes.length / 20 ? null : new TextDecoder("windows-1252").decode(bytes);
  }
}
