import { afterEach, expect, mock, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { ownLetters } from "../src/lib/font-letters";
import { heicPixels, psdPixels, rawJpeg, tiffOrientation, tiffPages, turned } from "../src/lib/picture-decode";

/** The worker itself, on a thread of its own as in the app; counted. */
let workers = 0;
let ended = 0;
mock.module("../src/lib/picture.worker?worker", () => ({
  default: class extends Worker {
    constructor() {
      super(new URL("../src/lib/picture.worker.ts", import.meta.url));
      workers++;
    }
    override terminate() {
      ended++;
      return super.terminate();
    }
  },
}));
mock.module("libheif-js/libheif-wasm/libheif.wasm?url", () => ({
  default: import.meta.resolve("libheif-js/libheif-wasm/libheif.wasm"),
}));
const { drawablePictures } = await import("../src/lib/picture-file");

const fixture = async (name: string) =>
  new Uint8Array(await Bun.file(new URL(`fixtures/pictures/${name}`, import.meta.url)).arrayBuffer());
type Picture = ReturnType<typeof psdPixels>;
const colorAt = ({ rgba, width }: Picture, x: number, y: number) => [
  ...rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 3),
];
/** The fixtures are 64 × 48, a color a quarter. */
const quarters = (p: Picture) => [colorAt(p, 5, 5), colorAt(p, 58, 5), colorAt(p, 5, 42), colorAt(p, 58, 42)];
const COLORS = [
  [220, 200, 90],
  [20, 200, 90],
  [220, 30, 90],
  [20, 30, 90],
];

test("an iPhone's HEIC decodes to its colors", async () => {
  const wasm = await Bun.file(new URL(import.meta.resolve("libheif-js/libheif-wasm/libheif.wasm"))).arrayBuffer();
  const picture = await heicPixels(await fixture("four-colors.heic"), wasm);
  expect([picture.width, picture.height]).toEqual([64, 48]);
  for (const [i, color] of quarters(picture).entries())
    for (const [n, v] of color.entries()) expect(Math.abs(v - (COLORS[i]?.[n] ?? 0))).toBeLessThan(4);
  await expect(heicPixels(new Uint8Array(64), wasm)).rejects.toThrow("No picture in this file");
});

test("a TIFF gives its pages; one that says it is huge is refused", async () => {
  const pages = await tiffPages(await fixture("four-colors.tiff"));
  expect(pages).toHaveLength(1);
  expect(quarters((await pages[0]?.()) as Picture)).toEqual(COLORS);
  const huge = new Uint8Array(await fixture("four-colors.tiff"));
  const view = new DataView(huge.buffer);
  const little = huge[0] === 0x49;
  const first = view.getUint32(4, little);
  // Its first two tags are its sides: a width past what is decoded is refused before any memory is taken.
  for (let at = first + 2; at < first + 2 + 12 * view.getUint16(first, little); at += 12)
    if ([256, 257].includes(view.getUint16(at, little))) {
      view.setUint16(at + 2, 4, little);
      view.setUint32(at + 8, 60_000, little);
    }
  const [page] = await tiffPages(huge);
  await expect(page?.()).rejects.toThrow("Not a picture we draw");
});

const PLAIN = { 256: 2, 257: 1, 258: 8, 259: 1, 262: 2, 273: 0, 277: 3, 279: 6, 284: 1 };
/**
 * A TIFF of 2 × 1 pixels a page, each page its own tags over an ordinary RGB one's: a number, numbers or bytes.
 * `packed`: a page's strips (its tiles, when it has their sides), in place of its plain one. `loop`: the last page
 * leads back to the first.
 */
function tiff(
  pages: Record<number, number | number[] | Uint8Array>[],
  { loop = false, big = false, packed = [] as Uint8Array[][] } = {},
) {
  const blocks: Uint8Array[] = [];
  const full = pages.map((own, i) => {
    const [starts, sizes] = own[322] ? [324, 325] : [273, 279];
    return { ...PLAIN, ...(packed[i] && { [starts]: [0], [sizes]: packed[i].map((p) => p.length) }), ...own, starts };
  });
  const head = full.reduce((all, own) => all + 2 + 12 * (Object.keys(own).length - 1) + 4 + 6, 8);
  const later = (block: Uint8Array) => head + Buffer.concat(blocks).length + 0 * blocks.push(block);
  const longs = (list: number[]) => {
    const view = new DataView(new ArrayBuffer(list.length * 4));
    for (const [i, n] of list.entries()) view.setUint32(i * 4, n, !big);
    return new Uint8Array(view.buffer);
  };
  const view = new DataView(new ArrayBuffer(head));
  const bytes = new Uint8Array(view.buffer);
  bytes.set(big ? [0x4d, 0x4d, 0, 42, 0, 0, 0, 8] : [0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  let at = 8;
  for (const [i, { starts, ...own }] of full.entries()) {
    const tags = Object.entries(own);
    const pixels = at + 2 + tags.length * 12 + 4;
    view.setUint16(at, tags.length, !big);
    for (const [n, [tag, said]] of tags.entries()) {
      const own = packed[i] && Number(tag) === starts ? packed[i].map(later) : said;
      const value = typeof own === "number" ? [own] : own;
      const entry = at + 2 + n * 12;
      view.setUint16(entry, Number(tag), !big);
      view.setUint16(entry + 2, value instanceof Uint8Array ? 7 : 4, !big);
      view.setUint32(entry + 4, value.length, !big);
      const inside = value.length === 1 ? value[0] : later(value instanceof Uint8Array ? value : longs(value));
      view.setUint32(entry + 8, (tag === "273" && inside) || (tag === "273" ? pixels : (inside ?? 0)), !big);
    }
    bytes.set([10 + i, 20, 30, 40, 50, 60], pixels);
    at = pixels + 6;
    view.setUint32(pixels - 4, i + 1 < pages.length ? at : loop ? 8 : 0, !big);
  }
  return new Uint8Array(Buffer.concat([bytes, ...blocks]));
}
const firstPage = async (bytes: Uint8Array) => {
  const [page] = await tiffPages(bytes);
  if (!page) throw new Error("No page");
  return page();
};

test("a TIFF UTIF would leave black, empty or in the wrong colors is refused, and one with no end", async () => {
  const first = (tags: Record<number, number>) => firstPage(tiff([tags]));
  expect(colorAt(await first({}), 1, 0)).toEqual([40, 50, 60]);
  // JPEG 2000, Zstd, WebP, LERC and JBIG; a Lab picture; one stored a plane at a time; one whose pixels aren't there.
  for (const packing of [34712, 50000, 50001, 34887, 34661])
    await expect(first({ 259: packing })).rejects.toThrow("don't draw");
  for (const colors of [8, 9, 10]) await expect(first({ 262: colors })).rejects.toThrow("don't draw");
  await expect(first({ 284: 2 })).rejects.toThrow("don't draw");
  await expect(first({ 273: 1_000_000 })).rejects.toThrow("don't draw");
  await expect(tiffPages(tiff([{}, {}], { loop: true }))).rejects.toThrow("no end");
});

test("a deflated TIFF draws, in strips, in tiles and in either order of bytes; no more of a strip is unpacked than it needs", async () => {
  // Three rows in strips of two, each value the difference from the one before it.
  const rows = [
    [1, 2, 3, 1, 1, 1],
    [4, 5, 6, 2, 2, 2],
    [7, 8, 9, 3, 3, 3],
  ];
  const strips = [rows.slice(0, 2), rows.slice(2)].map((r) => deflateSync(Uint8Array.from(r.flat())));
  const striped = await firstPage(tiff([{ 257: 3, 259: 8, 278: 2, 317: 2 }], { packed: [strips] }));
  expect([colorAt(striped, 1, 0), colorAt(striped, 1, 1), colorAt(striped, 1, 2)]).toEqual([
    [2, 3, 4],
    [6, 7, 8],
    [10, 11, 12],
  ]);
  const tile = new Uint8Array(16 * 16 * 3);
  tile.set([1, 2, 3, 4, 5, 6]);
  const inTiles = tiff([{ 259: 32946, 322: 16, 323: 16 }], { packed: [[deflateSync(tile)]] });
  expect(colorAt(await firstPage(inTiles), 1, 0)).toEqual([4, 5, 6]);
  // 16 bits a color, the high byte first.
  const deep = deflateSync(Uint8Array.from([1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0]));
  const motorola = tiff([{ 258: 16, 259: 8 }], { big: true, packed: [[deep]] });
  expect(colorAt(await firstPage(motorola), 1, 0)).toEqual([4, 5, 6]);

  // 300 MB of one value: the page's few pixels are all that comes out.
  const bomb = deflateSync(Buffer.alloc(300_000_000, 7));
  const start = performance.now();
  expect(colorAt(await firstPage(tiff([{ 259: 8 }], { packed: [[bomb]] })), 1, 0)).toEqual([7, 7, 7]);
  expect(performance.now() - start).toBeLessThan(1_000);
});

test("a deflated strip draws as TIFF readers take it: bytes after its end, a row too many, its checksum wrong or left out", async () => {
  const exact = deflateSync(Uint8Array.from([1, 2, 3, 4, 5, 6]));
  const strips = {
    padded: [...exact, 0],
    "a wrong checksum": [...exact.subarray(0, -1), (exact.at(-1) ?? 0) ^ 1],
    "no checksum": [...exact.subarray(0, -4)],
    "a byte too many": deflateSync(Uint8Array.from([1, 2, 3, 4, 5, 6, 7])),
  };
  for (const [what, strip] of Object.entries(strips)) {
    const drawn = await firstPage(tiff([{ 259: 8 }], { packed: [[Uint8Array.from(strip)]] }));
    expect([what, colorAt(drawn, 0, 0), colorAt(drawn, 1, 0)]).toEqual([what, [1, 2, 3], [4, 5, 6]]);
  }
  const damaged = Uint8Array.from([0x78, 0x9c, 0xff, 0xff, 0xff, 0xff]);
  await expect(firstPage(tiff([{ 259: 8 }], { packed: [[damaged]] }))).rejects.toThrow("don't draw");
});

test("a TIFF of JPEG strips draws; one whose JPEG says it is larger than the page is refused", async () => {
  const jpeg = await fixture("four-colors.jpg");
  const sides = { 256: 64, 257: 48, 259: 7, 262: 6 };
  const drawn = await firstPage(tiff([sides], { packed: [[jpeg]] }));
  for (const [i, color] of quarters(drawn).entries())
    for (const [n, v] of color.entries()) expect(Math.abs(v - (COLORS[i]?.[n] ?? 0))).toBeLessThan(6);
  const huge = Uint8Array.from(jpeg);
  const frame = Buffer.from(huge).indexOf(Uint8Array.from([0xff, 0xc0]));
  huge.set([0xff, 0xff, 0xff, 0xff], frame + 5);
  for (const packing of [6, 7])
    await expect(firstPage(tiff([{ ...sides, 259: packing }], { packed: [[huge]] }))).rejects.toThrow("don't draw");
  // The same in the tables its strips share, which are read before them.
  const tables = huge.slice(0, frame + 19);
  await expect(firstPage(tiff([{ ...sides, 347: tables }], { packed: [[jpeg]] }))).rejects.toThrow("don't draw");
});

const real = { Image: globalThis.Image, ImageData: globalThis.ImageData, document: globalThis.document };
afterEach(() => {
  Object.assign(globalThis, real);
});
/** A browser that draws a TIFF's first page itself, as Safari does (`draws`), with a canvas that counts its pictures. */
function browser(draws: boolean, onPage: (page: number) => void = () => {}) {
  let made = 0;
  class Picture {
    naturalWidth = 2;
    naturalHeight = 1;
    decode = async () => {
      if (!draws) throw new Error("no");
    };
  }
  const canvas = () => ({
    getContext: () => ({ putImageData() {} }),
    toBlob: (done: (b: Blob) => void) => {
      onPage(++made);
      done(new Blob(["page"]));
    },
  });
  Object.assign(globalThis, { Image: Picture, ImageData: class {}, document: { createElement: canvas } });
}

test("every page of a scan shows, even where the browser would draw the first alone", async () => {
  browser(true);
  const three = new Blob([tiff([{}, {}, {}])]);
  expect(await drawablePictures(three, "scan.tif")).toMatchObject({ pictures: [{}, {}, {}], left: 0 });
  // One page goes to the browser first, which knows more kinds of them.
  const one = new Blob([tiff([{ 259: 50000 }])]);
  expect((await drawablePictures(one, "scan.tif")).pictures[0]?.blob).toBe(one);
});

test("a scan keeps the pages already drawn when one can't be, and stops once nobody looks", async () => {
  browser(false);
  const pages = await drawablePictures(new Blob([tiff([{}, {}, { 259: 50000 }, {}])]), "scan.tif");
  expect([pages.pictures.length, pages.left]).toEqual([2, 2]);
  await expect(drawablePictures(new Blob([tiff([{ 259: 50000 }, {}])]), "scan.tif")).rejects.toThrow("don't draw");
  const closed = new AbortController();
  browser(false, (page) => page === 2 && closed.abort());
  const { pictures } = await drawablePictures(new Blob([tiff([{}, {}, {}, {}])]), "scan.tif", closed.signal);
  expect(pictures).toHaveLength(2);
});

/** A TIFF of one directory as its entries are given: tag, type, count, value. */
function entries(list: number[][]) {
  const view = new DataView(new ArrayBuffer(8 + 2 + list.length * 12 + 4));
  view.setUint32(0, 0x49492a00);
  view.setUint32(4, 8, true);
  view.setUint16(8, list.length, true);
  for (const [i, [tag = 0, type = 0, count = 0, value = 0]] of list.entries()) {
    view.setUint16(10 + i * 12, tag, true);
    view.setUint16(12 + i * 12, type, true);
    view.setUint32(14 + i * 12, count, true);
    view.setUint32(18 + i * 12, value, true);
  }
  return new Uint8Array(view.buffer);
}

// Each of these kept a thread busy for ever, or for far longer than a test may take, once a library read it.
test("a TIFF whose counts can't be true is refused at once", async () => {
  browser(false);
  const crafted = [
    entries([
      [256, 4, 0xffffffff, 0],
      [257, 4, 1, 1],
    ]),
    entries([
      [256, 4, 1, 1],
      [257, 4, 1, 1],
      [700, 1, 300_000_000, 0],
    ]),
    // Each count fits in the file, all of them together thousands of times over.
    entries([[256, 4, 1, 1], [257, 4, 1, 1], ...Array.from({ length: 65_000 }, () => [273, 4, 190_000, 8])]),
  ];
  expect(crafted.slice(0, 2).map((c) => c.length)).toEqual([38, 50]);
  for (const bytes of crafted) {
    // In the worker first: with no check it is ended there, where this thread would never be.
    const start = performance.now();
    await expect(drawablePictures(new Blob([bytes]), "scan.tif")).rejects.toThrow("No picture in this .tif file");
    expect(performance.now() - start).toBeLessThan(5_000);
    await expect(tiffPages(bytes)).rejects.toThrow("holds more than it does");
  }
});

test("the directories inside a TIFF's page are never followed: the page still draws", async () => {
  const LEVELS = 40;
  const base = tiff([{ 330: [0, 0] }]).length;
  // Each directory leads twice to the next one, so each level doubles the work.
  const tree = Array.from({ length: LEVELS }, (_, i) => {
    const at = base + i * 26;
    const view = new DataView(new ArrayBuffer(26));
    view.setUint16(0, i + 1 < LEVELS ? 1 : 0, true);
    view.setUint16(2, 330, true);
    view.setUint16(4, 4, true);
    view.setUint32(6, 2, true);
    view.setUint32(10, at + 18, true);
    view.setUint32(18, at + 26, true);
    view.setUint32(22, at + 26, true);
    return new Uint8Array(view.buffer);
  });
  const bytes = new Uint8Array(Buffer.concat([tiff([{ 330: [base, base] }]), ...tree]));
  browser(false);
  expect((await drawablePictures(new Blob([bytes]), "scan.tif")).pictures).toHaveLength(1);
  expect(colorAt(await firstPage(bytes), 1, 0)).toEqual([40, 50, 60]);
});

test("a TIFF is read in as many strips as its sides ask for, each no longer than the file", async () => {
  // 20,000 empty strips after the real one, each of which would go over the whole page again.
  const starts = [8, ...Array.from({ length: 20_000 }, () => 8)];
  const page = { 256: 6_000, 257: 4_000, 258: 1, 259: 32773, 262: 1, 277: 1, 317: 2 };
  const many = tiff([{ ...page, 273: starts, 279: starts.map((_, i) => (i ? 0 : 8)) }]);
  browser(false);
  expect((await drawablePictures(new Blob([many]), "scan.tif")).pictures).toHaveLength(1);
  // Two strips of 4 GB each, plain.
  const long = tiff([{ 257: 2, 278: 1, 273: [8, 14], 279: [0xffffffff, 0xffffffff] }]);
  await expect(firstPage(long)).rejects.toThrow("don't draw");
  await expect(firstPage(tiff([{ 322: 0, 323: 0, 324: 8, 325: 6 }]))).rejects.toThrow("Not a picture we draw");
  // Tiles of 60,000 a side for a picture of 2 × 1.
  await expect(firstPage(tiff([{ 322: 60_000, 323: 60_000, 324: 8, 325: 6 }]))).rejects.toThrow(
    "Not a picture we draw",
  );
});

test("what no check foresees ends with the worker: the pages already drawn stay", async () => {
  browser(false);
  const real = globalThis.setTimeout;
  // The seconds a picture has, none of which this file needs to wait for.
  globalThis.setTimeout = ((run: () => void, ms: number) => real(run, ms > 10_000 ? 300 : ms)) as typeof setTimeout;
  try {
    // A fax of nothing but zeros, a code UTIF goes on reading, from its start again at each bit.
    const fax = { 258: 1, 259: 4, 262: 0, 277: 1 };
    const zeros = new Uint8Array(200_000);
    const before = [workers, ended];
    await expect(drawablePictures(new Blob([tiff([fax], { packed: [[zeros]] })]), "fax.tif")).rejects.toThrow(
      "takes too long",
    );
    expect([workers, ended]).toEqual([(before[0] ?? 0) + 1, workers]);
    const scan = new Blob([tiff([{}, fax, {}], { packed: [[Uint8Array.of(1, 2, 3, 4, 5, 6)], [zeros]] })]);
    const { pictures, left } = await drawablePictures(scan, "fax.tif");
    expect([pictures.length, left]).toEqual([1, 2]);
  } finally {
    globalThis.setTimeout = real;
  }
});

test("a scan shows a thousand pages at most, and how many are left", async () => {
  browser(false);
  const scan = new Blob([tiff(Array.from({ length: 1_200 }, () => ({})))]);
  const { pictures, left } = await drawablePictures(scan, "scan.tif");
  expect([pictures.length, left]).toEqual([1_000, 200]);
});

test("each kind of file is decoded by the worker, a CMYK scan and an iPhone's photo too", async () => {
  browser(false);
  const cmyk = tiff([{ 262: 5, 277: 4 }], { packed: [[Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 255)]] });
  for (const [name, bytes] of [
    ["print.tif", cmyk],
    ["IMG_1.HEIC", await fixture("four-colors.heic")],
    ["poster.psd", psd(3, 3, [0, 0, 10, 20, 30, 40, 50, 60])],
  ] as const) {
    const { pictures } = await drawablePictures(new Blob([bytes as Uint8Array<ArrayBuffer>]), name);
    expect(pictures).toHaveLength(1);
  }
  browser(true);
  // What the browser draws itself never starts one.
  const before = workers;
  await drawablePictures(new Blob([await fixture("four-colors.heic")]), "IMG_1.HEIC");
  expect(workers).toBe(before);
});

test("a font's own characters are told from the ones the browser fills in", () => {
  const has = "AB1";
  let font = "";
  const pen = {
    set font(value: string) {
      font = value;
    },
    measureText: (letter: string) => ({ width: has.includes(letter) ? 50 : font.endsWith("serif") ? 72 : 60 }),
  };
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => pen }) } });
  expect(ownLetters("x", "ABC 123")).toBe("AB 1");
  expect(ownLetters("x", "abc")).toBe("");
});

test("pixels turn upright", () => {
  const [a, b] = [new Uint8ClampedArray([1, 1, 1, 255]), new Uint8ClampedArray([2, 2, 2, 255])];
  const picture = { width: 2, height: 1, rgba: new Uint8ClampedArray([...a, ...b]) };
  expect(turned(picture, 1)).toBe(picture);
  expect(turned(picture, 3)).toEqual({ width: 2, height: 1, rgba: new Uint8ClampedArray([...b, ...a]) });
  expect(turned(picture, 6)).toEqual({ width: 1, height: 2, rgba: new Uint8ClampedArray([...a, ...b]) });
  expect(turned(picture, 8)).toEqual({ width: 1, height: 2, rgba: new Uint8ClampedArray([...b, ...a]) });
});

/** A Photoshop file of 2 × 1 pixels: `body` is its flat picture, with how it is packed first. */
function psd(mode: number, channels: number, body: number[], flat = 1) {
  const u16 = (n: number) => [n >> 8, n & 255];
  const u32 = (n: number) => [0, 0, ...u16(n)];
  const info = [...u32(1057).slice(2), 0, 0, ...u32(5), 0, 0, 0, 1, flat, 0];
  const resource = [0x38, 0x42, 0x49, 0x4d, ...info];
  return new Uint8Array([
    ...[0x38, 0x42, 0x50, 0x53, ...u16(1), 0, 0, 0, 0, 0, 0, ...u16(channels), ...u32(1), ...u32(2), ...u16(8)],
    ...[...u16(mode), ...u32(0), ...u32(resource.length), ...resource, ...u32(0), ...body],
  ]);
}

test("a Photoshop file shows the flat picture it keeps, plain or packed, and says when it keeps none", () => {
  const rgb = psdPixels(psd(3, 3, [0, 0, 10, 20, 30, 40, 50, 60]));
  expect([colorAt(rgb, 0, 0), colorAt(rgb, 1, 0)]).toEqual([
    [10, 30, 50],
    [20, 40, 60],
  ]);
  // One run of two, two as they are, one run of two.
  const packed = psdPixels(psd(3, 3, [0, 1, 0, 2, 0, 3, 0, 2, 255, 7, 1, 8, 9, 255, 5]));
  expect([colorAt(packed, 0, 0), colorAt(packed, 1, 0)]).toEqual([
    [7, 8, 5],
    [7, 9, 5],
  ]);
  const inks = psdPixels(psd(4, 4, [0, 0, 255, 0, 255, 0, 255, 0, 255, 0]));
  expect([colorAt(inks, 0, 0), colorAt(inks, 1, 0)]).toEqual([
    [255, 255, 255],
    [0, 0, 0],
  ]);
  expect(() => psdPixels(psd(3, 3, [0, 0, 1, 1, 1, 1, 1, 1], 0))).toThrow("Saved without its flat picture");
  expect(() => psdPixels(psd(9, 3, [0, 0]))).toThrow("don't draw");
  // Its rows aren't all there, plain or packed: a black picture otherwise.
  expect(() => psdPixels(psd(3, 3, [0, 0, 10, 20, 30, 40, 50]))).toThrow("cut short");
  expect(() => psdPixels(psd(3, 3, [0, 1]))).toThrow("cut short");
  expect(() => psdPixels(psd(3, 3, [0, 1, 0, 0, 0, 0, 0, 0]))).toThrow("cut short");
});

test("a Photoshop file whose resource says a size past 2 GB is never read backwards", async () => {
  browser(false);
  const crafted = psd(3, 3, [0, 0, 10, 20, 30, 40, 50, 60]);
  // As 32 signed bits, a step back to the start of the resource itself.
  new DataView(crafted.buffer).setUint32(Buffer.from(crafted).indexOf("8BIM") + 8, 0xfffffff4);
  expect((await drawablePictures(new Blob([crafted]), "poster.psd")).pictures).toHaveLength(1);
});

test("a raw file's largest ordinary JPEG is found, never the sensor's own data", async () => {
  const jpeg = await fixture("four-colors.jpg");
  const lossless = new Uint8Array(jpeg);
  for (let at = 0; at < lossless.length - 1; at++)
    if (lossless[at] === 0xff && lossless[at + 1] === 0xc0) lossless[at + 1] = 0xc3;
  const head = new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0]);
  const raw = new Uint8Array([...head, 0xff, 0xd8, 0xff, 1, ...lossless, 0, 0, ...jpeg, 9, 9]);
  expect(rawJpeg(raw)?.jpeg).toEqual(jpeg);
  expect(tiffOrientation(raw)).toBe(6);
  expect(rawJpeg(new Uint8Array([...head, ...lossless]))).toBeNull();
  expect(tiffOrientation(jpeg)).toBe(0);
});

test("a raw file made to be walked again from every byte is given up on at once", () => {
  const crafted = new Uint8Array(32_000_000);
  for (let i = 0; i < crafted.length; i += 2) crafted.set([0xff, 0xd8], i);
  const start = performance.now();
  expect(rawJpeg(crafted)).toBeNull();
  // Three times that without the limit, and four times more for each doubling.
  expect(performance.now() - start).toBeLessThan(10_000);
});
