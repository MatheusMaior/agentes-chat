/**
 * Elements, each counted wherever it is drawn: about a second of the page's time. A drawing that holds more itself, such
 * as a map, may come to twice what it holds.
 */
const DRAWN_MOST = 100_000;
/** Steps to read the references of one drawing, and rounds to follow them: far more than an ordinary one takes. */
const READ_MOST = 10_000_000;
const ROUNDS_MOST = 1_000;
/** Attributes that are an address, or what an animation gives one: a `#` anywhere in them may name a part. */
const ADDRESS = /^(?:href|values|from|to|by)$/;
/** In any other, only inside `url(…)`: elsewhere a `#` starts a color. */
const IN_URL = /url\(\s*(?:["']\s*)?#/gi;

/** What may stand after a name: an id that only begins a longer one isn't the one named. */
const NAME_ENDS = /^[\s"');]?$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
/** What a hexadecimal digit's code is worth, and -1 for any other. */
const digit = (code = 0) => {
  if (code >= 48 && code <= 57) return code - 48;
  const letter = code | 32;
  return letter >= 97 && letter <= 102 ? letter - 87 : -1;
};
/**
 * A stray "%" is no escape, and keeps none from being read. Where the escapes aren't UTF-8 the standard reads U+FFFD, and
 * Chrome the whole name as one character for each byte.
 */
const percentDecoded = (text: string) => {
  const bytes = encoder.encode(text);
  let size = 0;
  for (let i = 0; i < bytes.length; i++) {
    const high = bytes[i] === 37 ? digit(bytes[i + 1]) : -1;
    const low = high < 0 ? -1 : digit(bytes[i + 2]);
    bytes[size++] = low < 0 ? (bytes[i] ?? 0) : high * 16 + low;
    if (low >= 0) i += 2;
  }
  const decoded = bytes.subarray(0, size);
  const read = decoder.decode(decoded);
  if (!read.includes("\ufffd")) return [read];
  let each = "";
  for (const byte of decoded) each += String.fromCharCode(byte);
  return [read, each];
};
/** A backslash that ends the text is nothing inside quotes, and U+FFFD outside. */
const cssDecoded = (text: string) => {
  let open = false;
  const read = text.replace(
    /\\(?:([0-9a-f]{1,6})[ \t\n\r]?|([\s\S]?))/gi,
    (_, code: string | undefined, char: string) => {
      if (!code) {
        open = !char;
        return char;
      }
      const point = Number.parseInt(code, 16);
      // What CSS reads for a code that is no character.
      const none = point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff);
      return none ? "\ufffd" : String.fromCodePoint(point);
    },
  );
  return open ? [read, `${read}\ufffd`] : [read];
};

/**
 * Whether an SVG may come to more than a page can draw: a part used ten times by one that is itself used ten times, and
 * so on, is a few hundred bytes and billions of shapes, which the browser draws on the page's own thread.
 *
 * However a reference is written, it counts no less than a browser draws: every part a `#` may name counts, and one that
 * leads back to itself counts again at each round, though the browser leaves that use out.
 */
export function drawsTooMuch(svg: string): boolean {
  // ponytail: a reference made in the drawing's own style sheet or passed down from a group isn't followed, and a marker
  // counts once, not at each point of its line; a page of its own would hold any.
  if (!/href|url\(|[\\&]/i.test(svg)) return false;
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const all = [root, ...root.querySelectorAll("*")];
  const place = new Map(all.map((el, i) => [el, i]));
  // The first element of an id written twice is the one drawn.
  const named = new Map<string, number>();
  for (const [i, el] of all.entries()) if (el.id && !named.has(el.id)) named.set(el.id, i);
  if (named.size === 0) return false;
  const lengths = [...new Set(Array.from(named.keys(), (id) => id.length))];
  /** Where each element's own part of the document ends. */
  const ends = new Int32Array(all.length);
  for (let i = all.length - 1; i >= 0; i--) {
    const last = all[i]?.lastElementChild;
    ends[i] = last ? (ends[place.get(last) ?? i] ?? i) : i;
  }

  /** The parts used, in the document's order, and how many come before each element. */
  const uses: number[] = [];
  const before = new Int32Array(all.length + 1);
  let left = READ_MOST;
  for (const [i, el] of all.entries()) {
    before[i] = uses.length;
    for (const { localName, value } of el.attributes) {
      if (!/#|%23|\\/.test(value)) continue;
      // In a browser's order: a style's escapes, then an address loses the line breaks and tabs in it, then its own escapes.
      const plain = [value, ...cssDecoded(value)].flatMap((text) => [text, text.replace(/[\t\n\r]/g, "")]);
      const read = [...new Set(plain)].flatMap((text) => [text, ...percentDecoded(text)]);
      for (const text of new Set(read))
        for (const { index, 0: opening } of text.matchAll(ADDRESS.test(localName) ? /#/g : IN_URL)) {
          left -= lengths.length;
          if (left < 0) return true;
          const from = index + opening.length;
          for (const length of lengths) {
            const end = from + length;
            if (end > text.length || !NAME_ENDS.test(text.charAt(end))) continue;
            // A long name takes longer to look up.
            left -= length >> 4;
            if (left < 0) return true;
            const part = named.get(text.slice(from, end));
            if (part !== undefined) uses.push(part);
          }
        }
    }
  }
  before[all.length] = uses.length;
  if (uses.length === 0) return false;

  // What each part comes to when followed one level deep, then two: no drawing nests more levels than it has parts.
  const parts = [...new Set(uses)];
  const most = Math.max(DRAWN_MOST, 2 * all.length);
  let sizes = new Map<number, number>();
  for (let round = 0; round <= parts.length; round++) {
    const sums = new Float64Array(uses.length + 1);
    for (const [i, part] of uses.entries()) sums[i + 1] = (sums[i] ?? 0) + (sizes.get(part) ?? 0);
    if (all.length + (sums[uses.length] ?? 0) > most || round === ROUNDS_MOST) return true;
    const next = new Map(
      parts.map((part) => {
        const end = ends[part] ?? part;
        return [part, end - part + 1 + (sums[before[end + 1] ?? 0] ?? 0) - (sums[before[part] ?? 0] ?? 0)];
      }),
    );
    if (parts.every((part) => next.get(part) === sizes.get(part))) return false;
    sizes = next;
  }
  return false;
}
