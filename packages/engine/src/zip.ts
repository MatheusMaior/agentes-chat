import { pipeline } from "node:stream";
import { constants, createDeflateRaw, deflateRawSync, inflateRawSync, crc32 as runningCrc32 } from "node:zlib";
import { ValidationError } from "./errors";

export interface ZipEntry {
  path: string;
  data: Uint8Array;
}

/** A file as the central directory lists it: where its bytes are and their declared size, nothing inflated. */
export interface ZipListing {
  path: string;
  size: number;
  /** A symbolic link (Unix mode in the external attributes): its bytes are a path, not content. */
  symlink: boolean;
  method: number;
  flags: number;
  compressed: number;
  local: number;
}

/**
 * The central directory's files (folders left out). No zip64, so at most 65,535 entries: an archive past that is
 * refused, never read in part.
 */
export function listZip(buffer: Uint8Array): ZipListing[] {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ValidationError("Not a zip file", "skill.bad_zip");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  // Past what these fields hold, writers (git archive among them) put their maximum here and the real values in a
  // zip64 record, whose locator sits just before: read as they are, they would list only the first 65,535 files.
  const zip64 = eocd >= 20 && view.getUint32(eocd - 20, true) === 0x07064b50;
  if (zip64 && (count === 0xffff || offset === 0xffffffff)) {
    throw new ValidationError("Too many files to read (max 65,535)", "skill.too_many_files", {
      files: "65,535+",
      max: 65_535,
    });
  }
  const decoder = new TextDecoder();
  const files: ZipListing[] = [];
  for (let n = 0; n < count; n++) {
    if (offset + 46 > buffer.length || view.getUint32(offset, true) !== 0x02014b50) {
      throw new ValidationError("Corrupt zip (central directory)", "skill.bad_zip");
    }
    const nameLength = view.getUint16(offset + 28, true);
    const path = decoder.decode(buffer.subarray(offset + 46, offset + 46 + nameLength));
    if (!path.endsWith("/")) {
      files.push({
        path,
        size: view.getUint32(offset + 24, true),
        symlink: ((view.getUint32(offset + 38, true) >>> 16) & 0o170000) === 0o120000,
        method: view.getUint16(offset + 10, true),
        flags: view.getUint16(offset + 8, true),
        compressed: view.getUint32(offset + 20, true),
        local: view.getUint32(offset + 42, true),
      });
    }
    offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
  }
  return files;
}

function compressedBytes(buffer: Uint8Array, entry: ZipListing): Uint8Array {
  if (entry.flags & 0x1) throw new ValidationError("Encrypted zips are not supported", "skill.bad_zip");
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (entry.local + 30 > buffer.length || view.getUint32(entry.local, true) !== 0x04034b50) {
    throw new ValidationError("Corrupt zip (local header)", "skill.bad_zip");
  }
  const start = entry.local + 30 + view.getUint16(entry.local + 26, true) + view.getUint16(entry.local + 28, true);
  return buffer.subarray(start, start + entry.compressed);
}

const ZIP_START_BYTES = 65_536;

export function zipEntryStart(buffer: Uint8Array, entry: ZipListing): Uint8Array {
  const raw = compressedBytes(buffer, entry);
  if (entry.method === 0) return raw.subarray(0, 1024);
  for (let length = 1024; ; length /= 4) {
    try {
      const options = { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: ZIP_START_BYTES };
      return new Uint8Array(inflateRawSync(raw.subarray(0, length), options));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_BUFFER_TOO_LARGE") throw error;
    }
  }
}

/** One file's bytes, inflated to exactly its declared size (so a zip bomb can't grow past what was checked). */
export function inflateZipEntry(buffer: Uint8Array, entry: ZipListing): Uint8Array {
  const raw = compressedBytes(buffer, entry);
  let data: Uint8Array;
  if (entry.method === 0) data = raw;
  else if (entry.method === 8) data = new Uint8Array(inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.size) }));
  else throw new ValidationError(`Unsupported compression in ${entry.path}`, "skill.bad_zip");
  if (data.byteLength !== entry.size) throw new ValidationError(`Corrupt zip entry ${entry.path}`, "skill.bad_zip");
  return data;
}

/**
 * Reads a zip archive (stored or deflated entries; no zip64, no encryption)
 * within limits, checked before inflating so a zip bomb can't get through.
 * Entries `skip` names come back with no data: never inflated, and not counted toward `maxBytes`.
 */
export function readZip(
  buffer: Uint8Array,
  limits: { maxFiles: number; maxBytes: number },
  skip: (path: string) => boolean = () => false,
): ZipEntry[] {
  const files = listZip(buffer);
  if (files.length > limits.maxFiles) throw new ValidationError(`Too many files (max ${limits.maxFiles})`);
  if (files.reduce((n, f) => n + (skip(f.path) ? 0 : f.size), 0) > limits.maxBytes) {
    throw new ValidationError(`The skill is too large (max ${limits.maxBytes} bytes)`);
  }
  return files.map((f) => ({ path: f.path, data: skip(f.path) ? new Uint8Array() : inflateZipEntry(buffer, f) }));
}

// ── Writing ──────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array) {
  let c = 0xffffffff;
  for (const byte of data) c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * A zip of files (UTF-8 names; text as UTF-8 or bytes as they are), the one writer of Word, Excel and PowerPoint files
 * here. Each entry is deflated, unless `store` keeps it as it is (pictures, already compressed). No zip64: at most
 * 65,535 files and 4 GiB.
 */
export function zip(files: [string, string | Uint8Array][], options: { store?: (path: string) => boolean } = {}) {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [path, content] of files) {
    const name = enc.encode(path);
    const raw = typeof content === "string" ? enc.encode(content) : content;
    const stored = options.store?.(path) === true;
    const data = stored ? raw : new Uint8Array(deflateRawSync(raw));
    const method = stored ? 0 : 8;
    const crc = crc32(raw);
    const local = new Uint8Array(30 + name.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 names
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const size = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, size, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + size + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** One file of a `zipStream`, or a folder (no `data`), so an empty one is there too. */
export interface ZipStreamEntry {
  /** With "/" between folders; safe and unique (`zipPaths`). */
  path: string;
  data?: Uint8Array | ReadableStream<Uint8Array>;
  /** The bytes `data` is expected to hold: from 4 GiB on, its records have to be written in another form. */
  size?: number;
  /** The bytes are compressed already (a picture, a video, an Office file): no time spent on them. */
  packed?: boolean;
  modified?: Date;
}

const MAX32 = 0xffff_ffff;
const MAX16 = 0xffff;
/** Deflate adds a few bytes to what it can't shrink: an entry this close to 4 GiB is written as one past it. */
const BIG_ENTRY = 0xf000_0000;

/** A record's bytes from its fields, each a value and its width (2, 4 or 8). */
function record(...fields: [value: number, width: 2 | 4 | 8][]) {
  const out = new DataView(new ArrayBuffer(fields.reduce((n, [, width]) => n + width, 0)));
  let at = 0;
  for (const [value, width] of fields) {
    if (width === 2) out.setUint16(at, value, true);
    else if (width === 4) out.setUint32(at, value, true);
    else out.setBigUint64(at, BigInt(value), true);
    at += width;
  }
  return new Uint8Array(out.buffer);
}

/** MS-DOS time and date, in UTC: two-second steps, from 1980. */
function dosTime(at: Date) {
  const year = at.getUTCFullYear();
  if (!(year >= 1980 && year <= 2107)) return { time: 0, date: 0x21 };
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  };
}

async function* zipChunks(
  entries: Iterable<ZipStreamEntry> | AsyncIterable<ZipStreamEntry>,
  reading: { source?: { cancel(): Promise<void> } },
) {
  const centrals: Uint8Array[] = [];
  let count = 0;
  let offset = 0;
  const put = (bytes: Uint8Array) => {
    offset += bytes.length;
    return bytes;
  };
  for await (const { path, data, size: expected = 0, packed = false, modified = new Date() } of entries) {
    try {
      const at = offset;
      const name = new TextEncoder().encode(data ? path : `${path}/`);
      if (name.length > MAX16) throw new Error("A path is longer than a zip can hold");
      const big = expected >= BIG_ENTRY;
      // UTF-8 names; a file's sizes and checksum follow its bytes, known only then.
      const flags = data ? 0x0808 : 0x0800;
      // Deflated even when `packed` (level 0 copies): readers find where a file of unknown size ends only in deflate.
      const method = data ? 8 : 0;
      const { time, date } = dosTime(modified);
      const about: Parameters<typeof record> = [
        [flags, 2],
        [method, 2],
        [time, 2],
        [date, 2],
      ];
      const later = big ? MAX32 : 0;
      yield put(
        record(
          [0x04034b50, 4],
          [big ? 45 : 20, 2],
          ...about,
          [0, 4],
          [later, 4],
          [later, 4],
          [name.length, 2],
          [big ? 20 : 0, 2],
        ),
      );
      yield put(name);
      if (big) yield put(record([1, 2], [16, 2], [0, 8], [0, 8]));

      let crc = 0;
      let size = 0;
      let compressed = 0;
      if (data) {
        const source = data instanceof Uint8Array ? undefined : data.getReader();
        reading.source = source;
        const next = async () => (await source?.read())?.value;
        const read = async function* () {
          for (let chunk = data instanceof Uint8Array ? data : await next(); chunk; chunk = await next()) {
            crc = runningCrc32(chunk, crc);
            size += chunk.length;
            yield chunk;
          }
        };
        const deflate = createDeflateRaw({ level: packed ? 0 : 1, chunkSize: 64 * 1024 });
        // Its failure destroys `deflate`, which throws it below.
        pipeline(read, deflate, () => {});
        for await (const chunk of deflate as AsyncIterable<Uint8Array>) {
          compressed += chunk.length;
          yield put(chunk);
        }
        if (!big && (size > MAX32 || compressed > MAX32)) throw new Error(`${path} is larger than it was said to be`);
        const width = big ? 8 : 4;
        yield put(record([0x08074b50, 4], [crc, 4], [compressed, width], [size, width]));
      }

      count++;
      const wide = big || at >= MAX32;
      centrals.push(
        record(
          [0x02014b50, 4],
          // Made on Unix, with its modes: from any other system the Mac's own `unzip` reads the names as MS-DOS ones.
          [0x0300 | (wide ? 45 : 20), 2],
          [wide ? 45 : 20, 2],
          ...about,
          [crc, 4],
          [wide ? MAX32 : compressed, 4],
          [wide ? MAX32 : size, 4],
          [name.length, 2],
          [wide ? 28 : 0, 2],
          [0, 2],
          [0, 2],
          [0, 2],
          [data ? 0o100644 * 0x10000 : 0o40755 * 0x10000 + 0x10, 4],
          [wide ? MAX32 : at, 4],
        ),
        name,
      );
      if (wide) centrals.push(record([1, 2], [24, 2], [size, 8], [compressed, 8], [at, 8]));
    } finally {
      // Not waited for, nor its failure heard: a source that stopped answering may never say it stopped.
      if (data instanceof ReadableStream) (reading.source ?? data).cancel().catch(() => {});
      reading.source = undefined;
    }
  }

  const directory = offset;
  for (const bytes of centrals) yield put(bytes);
  const length = offset - directory;
  const wide = count >= MAX16 || directory >= MAX32 || length >= MAX32;
  if (wide) {
    const at = offset;
    const totals: Parameters<typeof record> = [
      [count, 8],
      [count, 8],
      [length, 8],
      [directory, 8],
    ];
    yield put(record([0x06064b50, 4], [44, 8], [45, 2], [45, 2], [0, 4], [0, 4], ...totals));
    yield put(record([0x07064b50, 4], [0, 4], [at, 8], [1, 4]));
  }
  const files = wide ? MAX16 : count;
  yield record(
    [0x06054b50, 4],
    [0, 2],
    [0, 2],
    [files, 2],
    [files, 2],
    [wide ? MAX32 : length, 4],
    [wide ? MAX32 : directory, 4],
    [0, 2],
  );
}

/**
 * A zip written as it is read, for a download of any size: `entries` are asked for one at a time, each once the one
 * before it has been sent, so only a small part of one file is ever in memory. Past 65,535 files or 4 GiB it is a
 * zip64. An entry that fails, or `entries` themselves, breaks the stream off: a download that stops, never an archive
 * that looks whole. Canceled, it stops reading.
 */
export function zipStream(
  entries: Iterable<ZipStreamEntry> | AsyncIterable<ZipStreamEntry>,
): ReadableStream<Uint8Array> {
  const reading: Parameters<typeof zipChunks>[1] = {};
  const chunks = zipChunks(entries, reading);
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
      async cancel() {
        // A generator hears `return` only once its pending read answers: the read itself is what is canceled.
        await Promise.all([reading.source?.cancel().catch(() => {}), chunks.return()]);
      },
    },
    { highWaterMark: 0 },
  );
}

/** The longest name Linux, macOS and Windows all take, in UTF-8 bytes; what is kept of it for " (2)" and its like. */
const NAME_BYTES = 255;
const NUMBER_BYTES = 10;
/** Past this, what follows a name's last dot is no extension to keep whole. */
const EXTENSION_BYTES = 40;
/** Devices to Windows, with any extension. */
const RESERVED = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$) *(\.|$)/i;

/**
 * Names the entries of one archive: `place("Reports/", "March", ".docx")`. What a computer can't have in a name becomes
 * "-", so a title never makes or leaves a folder, a name too long is cut before its extension, and one already taken in
 * its folder (in any case, as Windows and macOS compare them) gets " (2)". How deep folders go is the caller's to limit.
 */
export function zipPaths() {
  /** Each path taken, and the number to try next for another of its name. */
  const taken = new Map<string, number>();
  return (folder: string, title: string, extension = "") => {
    const clean = (part: string) => part.replace(/[\p{Cc}<>:"/\\|?*]/gu, "-");
    // Windows drops a name's last dots and spaces, and "." and ".." are folders.
    const trimEnd = (part: string) => part.replace(/[. ]+$/, "");
    let end = trimEnd(clean(extension));
    let stem = clean(title).trim();
    if (Buffer.byteLength(end) > EXTENSION_BYTES) {
      stem += end;
      end = "";
    }
    const room = new Uint8Array(NAME_BYTES - NUMBER_BYTES - Buffer.byteLength(end));
    // `encodeInto` stops at the last whole character that fits.
    stem = stem.slice(0, new TextEncoder().encodeInto(stem, room).read);
    if (!end) stem = trimEnd(stem);
    if (RESERVED.test(stem + end)) stem = stem.replace(/^[^.]*/, "$&-");
    const path = (n: number) => `${folder}${stem || "-"}${n > 1 ? ` (${n})` : ""}${end}`;
    const key = (n: number) => path(n).normalize("NFC").toLowerCase();
    let n = taken.get(key(1)) ?? 1;
    while (taken.has(key(n))) n++;
    taken.set(key(n), 2);
    taken.set(key(1), n + 1);
    return path(n);
  };
}
