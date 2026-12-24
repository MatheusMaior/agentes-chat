/**
 * A file's name as a card shows it in a few lines: whole when it fits, else cut in the middle, its start and its end
 * kept with the extension ("Proposta comer…2027.pdf"), the way a file manager cuts one. Pure: `FileName` measures which
 * shape fits its lines.
 */

/** At most this many letters after the last dot make an extension: a longer tail is words ("v1.final draft"). */
const EXT_MAX = 8;
/** Of the letters a cut name keeps, the share taken from its start: the start says what it is, the end which one. */
const HEAD_SHARE = 0.62;

/** A name in its two parts: what comes before the extension, and the extension with its dot ("" without one). */
export function splitName(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf(".");
  // A leading dot names a hidden file (".env"), not its type.
  if (dot <= 0) return { base: name, ext: "" };
  const ext = name.slice(dot);
  if (ext.length - 1 > EXT_MAX || /[\s/\\]/.test(ext)) return { base: name, ext: "" };
  return { base: name.slice(0, dot), ext };
}

/** The type a name says, in capitals ("PDF", "XLSX"): its extension's letters, "" when it has none or a long one. */
export function fileType(name: string): string {
  const { ext } = splitName(name);
  const letters = ext.slice(1);
  return /^[\p{L}\p{N}]{1,5}$/u.test(letters) ? letters.toLocaleUpperCase() : "";
}

/**
 * A name as it is drawn: `head` may wrap (after a space, a "-", and after a "_" or a "." too, which a name without
 * spaces parts its words with), `tail` never parts, so the last word keeps its extension ("leve.mp4") and a cut name
 * its end ("…final-v12.pdf"). `cut`: the name isn't whole.
 */
export interface NameShape {
  head: string;
  tail: string;
  cut: boolean;
}

/** The whole name: its last word and the extension stay together. */
export function nameShape(name: string): NameShape {
  const { base, ext } = splitName(name);
  const at = Math.max(base.lastIndexOf(" "), base.lastIndexOf("_"), base.lastIndexOf("-"));
  return { head: base.slice(0, at + 1), tail: base.slice(at + 1) + ext, cut: false };
}

/**
 * The name cut to `keep` of the letters before its extension: about three fifths from its start, the rest from its
 * end, "…" between them, and the extension whole. Letters, never halves of one (an emoji in a name stays whole).
 */
export function cutShape(name: string, keep: number): NameShape {
  const { base, ext } = splitName(name);
  const letters = Array.from(base);
  const k = Math.max(0, Math.min(Math.floor(keep), letters.length - 1));
  const headN = Math.ceil(k * HEAD_SHARE);
  const head = letters
    .slice(0, headN)
    .join("")
    .replace(/[\s_.-]+$/u, "");
  const end = letters
    .slice(letters.length - (k - headN))
    .join("")
    .replace(/^[\s_.-]+/u, "");
  return { head, tail: `…${end}${ext}`, cut: true };
}

/**
 * What a file is, in one line ("MP4 · 11 MB · 1:24"): the facts it has, each in one piece, the line free to break only
 * before a "·".
 */
export const factsLine = (facts: readonly (string | null | undefined)[]) =>
  facts
    .filter((fact): fact is string => Boolean(fact))
    .map((fact) => fact.replace(/ /g, "\u00a0"))
    .join(" ·\u00a0");

/** How many letters before the extension a cut can keep at most: one fewer than the name has. */
export const cutRoom = (name: string) => Math.max(0, Array.from(splitName(name).base).length - 1);

/**
 * The parts `head` is drawn in: its text, with a break allowed after each "_" and "." (`null`, a `<wbr>`), and one at
 * its end, before the tail ("…" can't start a line by itself).
 */
export function headParts(head: string): (string | null)[] {
  const parts: (string | null)[] = [];
  for (const piece of head.split(/(?<=[_.])/u)) {
    if (!piece) continue;
    parts.push(piece);
    if (/[_.]$/u.test(piece)) parts.push(null);
  }
  if (head && parts.at(-1) !== null) parts.push(null);
  return parts;
}

/** At most this many letters stay after the cut of an address: the account's domain or the host's last two labels. */
const ADDRESS_TAIL_MAX = 14;
/** Letters kept from an address's end when its last part is longer than that. */
const ADDRESS_TAIL_LETTERS = 8;

/**
 * An address (a host, an email) in the two parts a one-line label draws it in, so that a cut falls in its middle
 * ("build-box.tail0…ts.net"): `head` gives way with an ellipsis, `tail` never does. The tail is the email's "@domain" or
 * the host's last two labels, else its last letters. Words with spaces end-cut as usual: all head, no tail.
 */
export function addressParts(text: string): { head: string; tail: string } {
  if (/\s/u.test(text)) return { head: text, tail: "" };
  const at = text.lastIndexOf("@");
  const lastDot = text.lastIndexOf(".");
  const dot = lastDot > 0 ? text.lastIndexOf(".", lastDot - 1) : -1;
  const from = at > 0 ? at : dot > 0 ? dot + 1 : -1;
  const cut = from > 0 && text.length - from <= ADDRESS_TAIL_MAX ? from : text.length - ADDRESS_TAIL_LETTERS;
  if (cut <= 0) return { head: text, tail: "" };
  return { head: text.slice(0, cut), tail: text.slice(cut) };
}
