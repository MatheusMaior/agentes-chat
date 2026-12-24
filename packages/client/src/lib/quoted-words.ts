/**
 * Words in quotation marks in a message. Agents quote often (a message they sent, a page's title, a caption), and
 * straight marks in the run of a sentence read as part of it: a quote alone in its paragraph reads as a quote (the
 * plate of a `> quote`, without its marks), and a quote inside a sentence keeps the surrounding style between typographic marks.
 */

/** The typographic marks a quote shows between. */
export const OPEN_QUOTE = "“";
export const CLOSE_QUOTE = "”";

/** A quote's words: no mark of their own, not starting or ending with a space. */
const WORDS = String.raw`[^"“”\s](?:[^"“”]*[^"“”\s])?`;
const WHOLE = new RegExp(String.raw`^\s*(?:"(${WORDS})"|“(${WORDS})”)([.!?…]?)\s*$`);

/**
 * The words of a paragraph that is one quotation and nothing else (`"…"` or `“…”`, maybe with the sentence's last
 * mark after it), without its marks; null for anything else, a paragraph with two quotes in it among them.
 */
export function wholeQuote(text: string): string | null {
  const m = WHOLE.exec(text);
  if (!m) return null;
  return `${m[1] ?? m[2] ?? ""}${m[3] ?? ""}`;
}

export interface QuotedPart {
  text: string;
  /** Words that were between quotation marks, without them. */
  quoted?: true;
}

/**
 * A quote opens at the start of the words or after a space or an opening bracket, and closes before a space, the
 * sentence's marks or the end; between them, words with no mark of their own on one line. An inch mark (`27"`) or a
 * lone mark stays as written.
 */
const INLINE = new RegExp(String.raw`(^|[\s([{])(?:"(${WORDS})"|“(${WORDS})”)(?=$|[\s)\]}.,;:!?…])`, "g");

/** The words of `text` with its quotes apart (`quoted`), their marks left out. */
export function splitQuoted(text: string): QuotedPart[] {
  if (!/["“]/.test(text)) return [{ text }];
  const out: QuotedPart[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const words = m[2] ?? m[3] ?? "";
    // One line only: a mark left open on one line never quotes the next ones.
    if (words.includes("\n")) continue;
    const at = (m.index ?? 0) + (m[1]?.length ?? 0);
    if (at > last) out.push({ text: text.slice(last, at) });
    out.push({ text: words, quoted: true });
    last = at + words.length + 2;
  }
  if (last === 0) return [{ text }];
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}
