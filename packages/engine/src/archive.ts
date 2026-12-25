import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { cleanOutside } from "@agenteschat/adapters";
import { officeUnreadable } from "./office/limits";
import { inflateZipEntry, listZip, zipEntryStart } from "./zip";

/**
 * The files inside another file (a zip, a tar, an email), as an AI is shown them. Everything here is untrusted:
 * a name is only ever compared and shown, never a path on a disk, and nothing is unpacked until it is read.
 */
export interface InnerFile {
  path: string;
  size: number;
  /** What reading it takes: its bytes packed or unpacked, whichever are more. */
  cost: number;
  contentType?: string;
  /** Why it can't be read (locked, a link): set, it never is. */
  why?: string;
  /** Its first bytes, enough to tell what it is. */
  start(): Uint8Array;
  read(): Uint8Array;
}

/** `why` of a file locked with a password. */
export const LOCKED_ENTRY = "password-protected";
const START_BYTES = 1024;

/**
 * The name shown and asked for: no leading `./` or `/`, no spaces around it, nothing that hides or reorders text, and
 * accents in one form (macOS splits each off its letter, an AI writes them whole).
 */
export const tidyPath = (path: string) =>
  cleanOutside(path)
    .normalize()
    .trim()
    .replace(/^(?:\.?\/)+/, "");

/** What macOS adds beside each real file when it packs a folder (its own metadata). */
const MAC_METADATA = /(?:^|\/)(?:__MACOSX\/|\._[^/]*$)/;
const real = (files: InnerFile[]) => files.filter((f) => f.path && !MAC_METADATA.test(f.path));

/** A file already whole in memory, as one inside another. */
export const heldFile = (path: string, bytes: Uint8Array, more: Partial<InnerFile> = {}): InnerFile => ({
  path: tidyPath(path),
  size: bytes.byteLength,
  cost: bytes.byteLength,
  start: () => bytes.subarray(0, START_BYTES),
  read: () => bytes,
  ...more,
});

export function zipFiles(zip: Uint8Array): InnerFile[] {
  return real(
    listZip(zip).map((e) => ({
      path: tidyPath(e.path),
      size: e.size,
      cost: Math.max(e.size, e.compressed),
      ...(e.flags & 0x1 ? { why: LOCKED_ENTRY } : e.symlink ? { why: "a link to another file" } : {}),
      start: () => zipEntryStart(zip, e),
      read: () => inflateZipEntry(zip, e),
    })),
  );
}

const BLOCK = 512;
const text = (b: Uint8Array) => new TextDecoder().decode(b);
/** A header field's characters, up to its first NUL. */
const field = (b: Uint8Array) => {
  const end = b.indexOf(0);
  return text(end < 0 ? b : b.subarray(0, end));
};
const octal = (b: Uint8Array) => {
  const digits = field(b).trim();
  return digits === "" ? 0 : /^[0-7]+$/.test(digits) ? Number.parseInt(digits, 8) : Number.NaN;
};

export const isTar = (b: Uint8Array) => b.byteLength >= BLOCK && text(b.subarray(257, 262)) === "ustar";

/** A pax header's records ("<length> <key>=<value>\n"). */
function paxRecords(data: Uint8Array): Map<string, string> {
  const out = new Map<string, string>();
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(0x20, at);
    if (space < 0) break;
    const length = Number(text(data.subarray(at, Math.min(space, at + 10))));
    if (!Number.isInteger(length) || length <= space - at || at + length > data.length) break;
    const record = text(data.subarray(space + 1, at + length - 1));
    const equals = record.indexOf("=");
    if (equals > 0) out.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return out;
}

/**
 * A tar's files, each a view of the tar's own bytes: nothing is expanded, so a sparse file's declared size (gigabytes
 * out of a few bytes) is never allocated. `Bun.Archive` does allocate it, which is why it isn't used here.
 */
export function tarFiles(tar: Uint8Array): InnerFile[] {
  const files: InnerFile[] = [];
  let longName: string | undefined;
  let pax = new Map<string, string>();
  for (let at = 0; at + BLOCK <= tar.length; ) {
    const head = tar.subarray(at, at + BLOCK);
    if (head[0] === 0 && head.every((b) => b === 0)) break;
    // The sum of the header's bytes, its own field counted as spaces.
    const sum = head.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 0x20 : b), 0);
    if (sum !== octal(head.subarray(148, 156))) throw officeUnreadable("it is damaged");
    const type = String.fromCharCode(head[156] ?? 0);
    const paxSize = pax.get("size");
    const size = paxSize === undefined ? octal(head.subarray(124, 136)) : Number(paxSize);
    let start = at + BLOCK;
    if (type === "S") for (let more = head[482]; more; start += BLOCK) more = tar[start + 504];
    if (!Number.isSafeInteger(size) || size < 0 || start + size > tar.length) throw officeUnreadable("it is damaged");
    const data = tar.subarray(start, start + size);
    at = start + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "L") {
      longName = field(data);
      continue;
    }
    if (type === "x") {
      pax = paxRecords(data);
      continue;
    }
    if (type === "g" || type === "K") continue;
    const prefix = head[262] === 0 && head[345] ? `${field(head.subarray(345, 500))}/` : "";
    const name =
      pax.get("GNU.sparse.name") ?? pax.get("path") ?? longName ?? `${prefix}${field(head.subarray(0, 100))}`;
    const sparse = type === "S" || [...pax.keys()].some((k) => k.startsWith("GNU.sparse."));
    pax = new Map();
    longName = undefined;
    if (type === "5" || name.endsWith("/")) continue;
    const why =
      type === "1" || type === "2"
        ? "a link to another file"
        : sparse
          ? "stored with its empty stretches left out"
          : type === "0" || type === "\0" || type === "7"
            ? undefined
            : "not a regular file";
    files.push(heldFile(name, data, why ? { why } : {}));
  }
  return real(files);
}

export const isGzip = (b: Uint8Array) => b[0] === 0x1f && b[1] === 0x8b;

const gunzipAsync = promisify(gunzip) as (data: Uint8Array, options: { maxOutputLength: number }) => Promise<Buffer>;

/** What a `.gz` holds, under its name without the `.gz`; refused past `max` bytes, however small it is packed. */
export async function gunzipped(file: { name: string; bytes: Uint8Array }, max: number) {
  const out = await gunzipAsync(file.bytes, { maxOutputLength: max });
  return {
    name: file.name.replace(/\.tgz$/i, ".tar").replace(/\.gz$/i, ""),
    // Not a Buffer: pdf.js refuses one.
    bytes: new Uint8Array(out.buffer as ArrayBuffer, out.byteOffset, out.byteLength),
  };
}

/**
 * The file a path names among these, and what is left of the path past it (a file inside that one); the files of a
 * folder when it names one; null when it names nothing here.
 */
export function findInside(
  files: InnerFile[],
  path: string,
): { file: InnerFile; rest?: string } | { folder: InnerFile[] } | null {
  const wanted = tidyPath(path).replace(/\/+$/, "");
  const exact = files.find((f) => f.path === wanted);
  if (exact) return { file: exact };
  const holder = files
    .filter((f) => wanted.startsWith(`${f.path}/`))
    .reduce<InnerFile | null>((best, f) => (best && best.path.length >= f.path.length ? best : f), null);
  if (holder) return { file: holder, rest: wanted.slice(holder.path.length + 1) };
  const folder = files.filter((f) => f.path.startsWith(`${wanted}/`));
  return folder.length > 0 ? { folder } : null;
}
