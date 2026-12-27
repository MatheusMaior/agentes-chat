import { Inflate } from "pako";

/**
 * What reads the pictures of `picture-file.ts`, run in a worker (`picture.worker.ts`) that is ended when it takes too
 * long. A few bytes may still declare gigabytes or an endless loop: what can't be true is refused here, before memory
 * is taken for it and before a library that trusts it sees it.
 */

export interface Pixels {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** What is used of libheif's own decoder, which its types leave out. */
interface Heif {
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeifPicture[] };
}
interface HeifPicture {
  is_primary(): boolean;
  get_width(): number;
  get_height(): number;
  display(target: { data: Uint8ClampedArray; width: number; height: number }, done: (shown: unknown) => void): void;
  free(): void;
}

/** More than this isn't decoded: its pixels alone would take gigabytes. Over one picture, and over a TIFF's pages. */
const PICTURE_PIXELS = 100_000_000;
const PAGES_PIXELS = 500_000_000;

const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length));
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const checked = (width: number, height: number) => {
  if (!(width > 0 && height > 0 && width * height <= PICTURE_PIXELS)) throw new Error("Not a picture we draw");
};

/** A HEIC's main picture, turned as it was taken. `wasmBinary`: libheif's own code. */
export async function heicPixels(bytes: Uint8Array, wasmBinary: ArrayBuffer): Promise<Pixels> {
  const { default: load } = await import("libheif-js/libheif-wasm/libheif.js");
  const heif = load({ wasmBinary }) as unknown as Heif;
  const images = new heif.HeifDecoder().decode(bytes);
  try {
    const image = images.find((i) => i.is_primary()) ?? images[0];
    if (!image) throw new Error("No picture in this file");
    const [width, height] = [image.get_width(), image.get_height()];
    checked(width, height);
    const target = { data: new Uint8ClampedArray(width * height * 4), width, height };
    await new Promise<void>((done, fail) =>
      image.display(target, (shown) => (shown ? done() : fail(new Error("The picture couldn't be decoded")))),
    );
    return { width, height, rgba: target.data };
  } finally {
    for (const image of images) image.free();
  }
}

// ── TIFF ─────────────────────────────────────────────────────────────────────

const TIFF_REFUSED = "A TIFF we don't draw";
/** The packings of a TIFF that UTIF undoes. For any other it says nothing and leaves the picture black. */
const TIFF_PACKINGS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 32773, 32809, 32946, 34676]);
/** The bytes a value takes, by its type (1 to 13); UTIF leaves out an entry of any other. */
const TIFF_TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
/**
 * What UTIF reads to draw a page. It sees no other entry: it follows the directories some lead to (smaller copies,
 * Exif, a camera maker's notes) however many they say they are, and takes others for a camera's raw file.
 */
const TIFF_TAGS = new Set([
  ...[254, 256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 284, 292, 317, 320, 322, 323, 324, 325, 338, 339],
  ...[347, 515, 519, 520, 521, 530],
]);

/**
 * A copy of a TIFF whose directories UTIF can follow: it takes every count in one as true, and a list of pages that
 * comes back to itself as endless.
 */
function tiffCopy(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = bytes.slice();
  const view = viewOf(copy);
  const little = copy[0] === 0x49;
  const seen = new Set<number>();
  // What is read of the directories altogether: they may lie over one another, and their values too.
  let room = copy.length * 4;
  for (let at = view.getUint32(4, little); at > 0 && at + 2 <= copy.length; ) {
    if (seen.has(at)) throw new Error("A TIFF whose pages have no end");
    seen.add(at);
    const next = at + 2 + view.getUint16(at, little) * 12;
    room -= next - at;
    if (next > copy.length || room < 0) throw new Error("A TIFF that says it holds more than it does");
    for (let entry = at + 2; entry < next; entry += 12) {
      const size = (TIFF_TYPE_BYTES[view.getUint16(entry + 2, little)] ?? 0) * view.getUint32(entry + 4, little);
      if (TIFF_TAGS.has(view.getUint16(entry, little))) room -= size;
      else {
        view.setUint16(entry, 0, little);
        view.setUint16(entry + 2, 1, little);
        view.setUint32(entry + 4, 1, little);
      }
      if (size > copy.length || room < 0) throw new Error("A TIFF that says it holds more than it does");
    }
    at = next + 4 <= copy.length ? view.getUint32(next, little) : 0;
  }
  return copy;
}

/** A TIFF's pages in order, each decoded when it is asked for; the small copies some keep of a page left out. */
export async function tiffPages(file: Uint8Array): Promise<(() => Promise<Pixels>)[]> {
  const bytes = tiffCopy(file);
  const { default: UTIF } = await import("utif2");
  let left = PAGES_PIXELS;
  // Its types leave the options out.
  const decode = UTIF.decode as (buffer: ArrayBuffer, options: object) => ReturnType<typeof UTIF.decode>;
  return decode(bytes.buffer, { parseMN: false }).flatMap((page) => {
    const tag = (n: number) => Number(tagsOf(page, n)[0] ?? 0);
    const [width, height] = [tag(256), tag(257)];
    if (!width || !height || tag(254) & 1) return [];
    return async () => {
      checked(width, height);
      left -= width * height;
      if (left < 0) throw new Error("Too many pages to draw");
      UTIF.decodeImage(tiffData(bytes, page, width, height), page);
      const rgba = UTIF.toRGBA8(page);
      // Kept by the page otherwise, for as long as the others take.
      page.data = new Uint8Array();
      // A kind of color or a depth UTIF doesn't know: every pixel is left unset, its opacity too.
      if (rgba.every((v) => v === 0)) throw new Error(TIFF_REFUSED);
      return turned({ width, height, rgba: new Uint8ClampedArray(rgba.buffer as ArrayBuffer) }, tag(274));
    };
  });
}

/**
 * A deflated strip into its place, which holds no more than its rows need. As TIFF readers take it, and a browser's
 * `DecompressionStream` doesn't: with bytes after its end, a row more than it says, or its checksum wrong or left out.
 */
function unpackStrip(part: Uint8Array, place: Uint8Array) {
  const full = new Error("The strip's place is full");
  let at = 0;
  // Past zlib's two bytes: what is left has no checksum to be right.
  const strip = new Inflate({ raw: true });
  strip.onData = (chunk) => {
    const bytes = (chunk as Uint8Array).subarray(0, place.length - at);
    place.set(bytes, at);
    at += bytes.length;
    if (at === place.length) throw full;
  };
  try {
    strip.push(part.subarray(2), true);
  } catch (error) {
    if (error !== full) throw error;
  }
  if (at === 0 || (at < place.length && strip.err)) throw new Error(TIFF_REFUSED);
}

type TiffPage = ReturnType<typeof import("utif2").decode>[number];
const tagsOf = (page: TiffPage, n: number) => (page[`t${n}`] as ArrayLike<number> | undefined) ?? [];

/**
 * The file UTIF is to read a page's pixels from, once its strips or tiles are known to be as many and as large as the
 * page's sides ask for; one deflated is unpacked here, since UTIF would take any size it comes to.
 */
function tiffData(bytes: Uint8Array<ArrayBuffer>, page: TiffPage, width: number, height: number) {
  const tag = (n: number) => Number(tagsOf(page, n)[0] ?? 0);
  const packing = tag(259) || 1;
  const tiled = tagsOf(page, 322).length > 0;
  const [w, h] = tiled ? [tag(322), tag(323)] : [width, Math.min(tag(278) || height, height)];
  const [across, down] = [Math.ceil(width / w), Math.ceil(height / h)];
  checked(across * w, down * h);
  const held = Math.ceil((w * (tag(258) || 1) * (tag(277) || 1)) / 8) * h;
  const count = across * down;
  const byPlane = tag(284) === 2 && tag(277) > 1;
  if (held * count > PICTURE_PIXELS * 4 || byPlane || !TIFF_PACKINGS.has(packing)) throw new Error(TIFF_REFUSED);

  const strips = !tiled && tagsOf(page, 273).length > 0;
  const starts = Array.from(tagsOf(page, strips ? 273 : 324)).slice(0, count);
  const sizes = tagsOf(page, strips && tagsOf(page, 279).length > 0 ? 279 : 325);
  // The size of a plain page's only strip is its picture's, and often left out.
  const alone = packing === 1 && strips && starts.length === 1;
  const lengths = starts.map((at, i) => Math.min(alone ? held : (sizes[i] ?? Number.NaN), bytes.length - at));
  const whole = starts.length > 0 && starts.every((at) => at < bytes.length);
  if (!whole || !(lengths.reduce((all, n) => all + n, 0) <= bytes.length)) throw new Error(TIFF_REFUSED);
  const use = (from: number[], long: number[]) =>
    Object.assign(page, { t273: from, t324: from, t279: long, t325: long }, page.t278 ? { t278: [h] } : {});
  use(starts, lengths);

  const parts = starts.map((at, i) => bytes.subarray(at, at + (lengths[i] ?? 0)));
  if (packing === 6 || packing === 7) {
    const most = Math.max(width * height, w * h);
    const tables = jpegHead(Uint8Array.from(tagsOf(page, 347)), 0);
    if (tables.area > most) throw new Error(TIFF_REFUSED);
    for (const part of parts) {
      // The older kind may keep the bare picture, its sides then the page's own.
      if (packing === 6 && !(part[0] === 0xff && part[1] === 0xd8)) continue;
      const { area, colors, picture } = jpegHead(part, 0);
      if (!(picture && area > 0 && area <= most && colors <= 4)) throw new Error(TIFF_REFUSED);
    }
  }
  if (packing !== 8 && packing !== 32946) return bytes.buffer;
  const plain = new Uint8Array(2 + held * count);
  // The order of its bytes, which UTIF reads off the start of the file.
  plain.set(bytes.subarray(0, 2));
  for (const [i, part] of parts.entries()) unpackStrip(part, plain.subarray(2 + i * held, 2 + (i + 1) * held));
  page.t259 = [1];
  use(
    parts.map((_, i) => 2 + i * held),
    parts.map(() => held),
  );
  return plain.buffer;
}

/** Pixels turned upright from an orientation tag (3, 6 and 8: what scanners and cameras write). */
export function turned(picture: Pixels, orientation: number): Pixels {
  if (![3, 6, 8].includes(orientation)) return picture;
  const { width: w, height: h, rgba } = picture;
  const from = new Uint32Array(rgba.buffer, rgba.byteOffset, w * h);
  const to = new Uint32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const at =
        orientation === 3
          ? (h - 1 - y) * w + (w - 1 - x)
          : orientation === 6
            ? x * h + (h - 1 - y)
            : (w - 1 - x) * h + y;
      to[at] = from[y * w + x] as number;
    }
  const upright = orientation === 3 ? { width: w, height: h } : { width: h, height: w };
  return { ...upright, rgba: new Uint8ClampedArray(to.buffer) };
}

// ── Photoshop ────────────────────────────────────────────────────────────────

const PSD_MODE = { gray: 1, indexed: 2, rgb: 3, cmyk: 4 } as const;
/** The image resource that says whether the file keeps a flat picture at all. */
const PSD_VERSION_INFO = 1057;

/** The flat picture a Photoshop file (`.psd`, `.psb`) keeps beside its layers, at 8 or 16 bits a channel. */
export function psdPixels(bytes: Uint8Array): Pixels {
  const view = viewOf(bytes);
  const big = view.getUint16(4) === 2;
  const channels = view.getUint16(12);
  const height = view.getUint32(14);
  const width = view.getUint32(18);
  const depth = view.getUint16(22);
  const mode = view.getUint16(24);
  const colors = mode === PSD_MODE.rgb ? 3 : mode === PSD_MODE.cmyk ? 4 : 1;
  checked(width, height);
  const known = Object.values(PSD_MODE).some((m) => m === mode);
  if (!known || channels < colors || (depth !== 8 && depth !== 16)) throw new Error("A Photoshop file we don't draw");

  const palette = bytes.subarray(30, 30 + view.getUint32(26));
  let at = 30 + view.getUint32(26);
  const resources = at + 4 + view.getUint32(at);
  for (at += 4; at + 12 <= resources && ascii(bytes, at, 4) === "8BIM"; ) {
    const id = view.getUint16(at + 4);
    const data = at + 6 + (((bytes[at + 6] ?? 0) + 2) & ~1);
    if (id === PSD_VERSION_INFO && bytes[data + 8] === 0) throw new Error("Saved without its flat picture");
    // Kept out of the bit operators, whose 32 signed bits make a huge size a step back.
    const size = view.getUint32(data);
    at = data + 4 + size + (size % 2);
  }
  at = resources;
  at += big ? 8 + Number(view.getBigUint64(at)) : 4 + view.getUint32(at);

  const packed = view.getUint16(at);
  if (packed > 1) throw new Error("A Photoshop file we don't draw");
  at += 2;
  const step = depth / 8;
  const row = width * step;
  let lengths = at;
  at += channels * height * (packed ? (big ? 4 : 2) : row);
  // Before any memory is taken: a few bytes may say they are a huge picture.
  if (at > bytes.length) throw new Error("A Photoshop file cut short");
  if (!packed) at = lengths;
  const planes = Array.from({ length: colors }, () => new Uint8Array(width * height));
  const line = new Uint8Array(row);
  for (const plane of planes)
    for (let y = 0; y < height; y++) {
      let from: Uint8Array = line;
      if (packed) {
        const length = big ? view.getUint32(lengths) : view.getUint16(lengths);
        lengths += big ? 4 : 2;
        if (unpackBits(bytes.subarray(at, at + length), line) < row) throw new Error("A Photoshop file cut short");
        at += length;
      } else {
        from = bytes.subarray(at, at + row);
        at += row;
      }
      for (let x = 0; x < width; x++) plane[y * width + x] = from[x * step] ?? 0;
    }

  const rgba = new Uint8ClampedArray(width * height * 4);
  const [a, b, c, k] = planes as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  for (let i = 0, o = 0; i < width * height; i++, o += 4) {
    const v = a[i] ?? 0;
    if (mode === PSD_MODE.indexed) {
      for (let n = 0; n < 3; n++) rgba[o + n] = palette[v + n * 256] ?? 0;
    } else if (mode === PSD_MODE.gray) {
      rgba.fill(v, o, o + 3);
    } else {
      // CMYK is kept as how much of each ink is missing.
      const ink = mode === PSD_MODE.cmyk ? (k[i] ?? 0) / 255 : 1;
      rgba[o] = v * ink;
      rgba[o + 1] = (b[i] ?? 0) * ink;
      rgba[o + 2] = (c[i] ?? 0) * ink;
    }
    rgba[o + 3] = 255;
  }
  return { width, height, rgba };
}

/** How many bytes came out, `to` at most. */
function unpackBits(from: Uint8Array, to: Uint8Array): number {
  let out = 0;
  for (let at = 0; at < from.length && out < to.length; ) {
    const n = from[at++] as number;
    if (n < 128) {
      const run = from.subarray(at, at + Math.min(n + 1, to.length - out));
      to.set(run, out);
      at += n + 1;
      out += n + 1;
    } else if (n > 128) {
      to.fill(from[at++] ?? 0, out, out + 257 - n);
      out += 257 - n;
    }
  }
  return out;
}

// ── Raw files ────────────────────────────────────────────────────────────────

/** Segments looked at in one raw file: far more than its pictures have, few enough that a crafted file ends soon. */
const RAW_SEGMENTS = 1_000_000;

/**
 * What a JPEG's segments say from `at` up to its picture: its area and colors, where its Exif is (0: none), and
 * whether there is a picture. Each is skipped by its length: a thumbnail inside one is no picture of its own.
 */
function jpegHead(bytes: Uint8Array, at: number, budget = { segments: bytes.length }) {
  const view = viewOf(bytes);
  const head = { area: 0, colors: 0, exif: 0 };
  if (bytes[at] === 0xff && bytes[at + 1] === 0xd8) at += 2;
  while (budget.segments-- > 0 && at + 9 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] as number;
    if (marker === 0xda) break;
    // Baseline and progressive alone: the sensor's own data may be a lossless JPEG (0xc3) no browser draws.
    if (marker >= 0xc0 && marker <= 0xc2) {
      head.area = Math.max(head.area, view.getUint16(at + 5) * view.getUint16(at + 7));
      head.colors = Math.max(head.colors, bytes[at + 9] as number);
    }
    if (marker === 0xe1 && ascii(bytes, at + 4, 4) === "Exif") head.exif = at + 10;
    at += 2 + view.getUint16(at + 2);
  }
  return { ...head, picture: bytes[at] === 0xff && bytes[at + 1] === 0xda ? at : 0 };
}

/** The largest ordinary JPEG inside a camera's raw file, and whether it says itself which way is up. */
export function rawJpeg(bytes: Uint8Array): { jpeg: Uint8Array; oriented: boolean } | null {
  let best: { jpeg: Uint8Array; exif: number; area: number } | null = null;
  const budget = { segments: RAW_SEGMENTS };
  for (
    let start = bytes.indexOf(0xff);
    start >= 0 && start + 4 < bytes.length;
    start = bytes.indexOf(0xff, start + 1)
  ) {
    if (bytes[start + 1] !== 0xd8 || bytes[start + 2] !== 0xff) continue;
    const { area, exif, picture } = jpegHead(bytes, start, budget);
    if (!picture) continue;
    let end = bytes.indexOf(0xff, picture + 2);
    while (end >= 0 && bytes[end + 1] !== 0xd9) end = bytes.indexOf(0xff, end + 1);
    // No picture ends after here, so none that starts later does either.
    if (end < 0) break;
    if (area > (best?.area ?? 0) && area <= PICTURE_PIXELS) best = { jpeg: bytes.subarray(start, end + 2), exif, area };
    start = end;
  }
  return best && { jpeg: best.jpeg, oriented: best.exif > 0 && tiffOrientation(bytes.subarray(best.exif)) > 0 };
}

/** The orientation a TIFF's first directory gives (most raw files are one, and a JPEG's Exif too); 0 when it gives none. */
export function tiffOrientation(bytes: Uint8Array): number {
  const view = viewOf(bytes);
  const little = ascii(bytes, 0, 2) === "II";
  if (bytes.length < 8 || (!little && ascii(bytes, 0, 2) !== "MM")) return 0;
  const first = view.getUint32(4, little);
  if (first + 2 > bytes.length) return 0;
  const count = view.getUint16(first, little);
  for (let i = 0, at = first + 2; i < count && at + 12 <= bytes.length; i++, at += 12)
    if (view.getUint16(at, little) === 274) return view.getUint16(at + 8, little);
  return 0;
}
