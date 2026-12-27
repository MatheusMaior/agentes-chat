import { parseMarkdown, plainInline } from "@agenteschat/ui/markdown";
import { type Block, blockGap, blocksOf, type Inline, LIST_DEPTH_INDENT, PAGE_TEXT_RHYTHM, TEXT_RHYTHM } from "./logic";

/**
 * "Select text" in a message's menu (ADR 0310, addendum of 2026-12-16): the message alone in a sheet, its words drawn
 * by the system's own text view (`modules/selectable-words`), so the system selects them and its menu quotes the
 * passage. What that view draws is worked out here, from the blocks a conversation draws (`blocksOf`, `blockGap`): the
 * words as one text, the runs that mark them (bold, italic, code, links, a quote's quieter words) and each paragraph's
 * room above it and indent.
 */

/** A tone of the theme's words (`useColors`): the words are `ink2`, as a conversation's. */
export type WordsTone = "ink" | "ink2" | "muted" | "faint";

/** A stretch of the text marked one way. Later runs over the same words add to earlier ones. */
export interface WordsRun {
  start: number;
  end: number;
  bold?: true;
  italic?: true;
  /** Code: the theme's mono face, at code's size. */
  mono?: true;
  /** A link, a phone number, a channel: underlined as the conversation draws them. Nothing opens here. */
  link?: true;
  /** Code in a sentence: on the plate. */
  plate?: true;
  tone?: WordsTone;
  /** A heading's size or code's; the words' own when left out. */
  size?: "heading" | "code";
}

/** One line of the text between two line breaks, as the system lays out a paragraph. */
export interface WordsParagraph {
  start: number;
  /** Where its words end, the line break after it left out. */
  end: number;
  /** Room above it, in points (`blockGap`). */
  gap: number;
  /** Where its lines start, in points: a list item's words, a quote's. */
  indent: number;
  /**
   * The widest mark of its list ("10."): the indent grows to hold it and a little room, so a list's words start in
   * one column at any text size. Only on a list item's lines.
   */
  marker?: string;
  /** The room before a nested list item's mark, as in the conversation. */
  markerIndent?: number;
  /** The mark hangs before the words' indent, and a tab takes its words to that indent. */
  hang?: true;
  /** Its line's height: the words', a heading's or code's. */
  line: "body" | "heading" | "code";
}

export interface SelectWords {
  text: string;
  runs: WordsRun[];
  paragraphs: WordsParagraph[];
}

/** A list's words start 22 in, as a conversation draws them (`MessageText`); a quote's 12 in, its plate's room. */
export const WORDS_LIST_INDENT = 22;
export const WORDS_QUOTE_INDENT = 12;
/** A table's cells on one line, apart. */
export const WORDS_CELL_GAP = " · ";

type Mark = Omit<WordsRun, "start" | "end">;
type Shape = Omit<WordsParagraph, "start" | "end" | "gap">;

const BODY: Shape = { indent: 0, line: "body" };

/**
 * A message's words as the sheet's text view draws them: one text, its runs and its paragraphs, with a page's room
 * between them when the conversation is one (`isPage`).
 */
export function selectWordsOf(body: string, page = false): SelectWords {
  const out: SelectWords = { text: "", runs: [], paragraphs: [] };
  addBlocks(out, blocksOf(body), 0, page);
  return out;
}

/** `blocks` one after the other, the first `first` points under what came before (nothing above the text's first). */
function addBlocks(out: SelectWords, blocks: Block[], first: number, page: boolean) {
  const rhythm = page ? PAGE_TEXT_RHYTHM : TEXT_RHYTHM;
  blocks.forEach((b, i) => {
    const before = blocks[i - 1];
    const gap = before ? blockGap(before.kind, b.kind, page) : first;
    switch (b.kind) {
      case "paragraph":
        write(out, gap, BODY, () => spans(out, b.inline, {}));
        return;
      case "heading":
        write(out, gap, { ...BODY, line: "heading" }, () =>
          spans(out, b.inline, { bold: true, size: "heading", tone: "ink" }),
        );
        return;
      case "bullet": {
        const depth = b.depth ?? 0;
        const marker = widestMark(blocks, i, depth);
        const markerIndent = depth * LIST_DEPTH_INDENT;
        const shape = {
          indent: markerIndent + WORDS_LIST_INDENT,
          marker,
          ...(markerIndent > 0 && { markerIndent }),
          hang: true,
          line: "body",
        } as const;
        write(out, gap, shape, () => {
          mark(out, b.ordinal !== null ? `${b.ordinal}.` : "•", { tone: "faint" });
          out.text += "\t";
          spans(out, b.inline, {});
        });
        return;
      }
      case "quote":
        write(out, gap, { ...BODY, indent: WORDS_QUOTE_INDENT }, () => spans(out, b.inline, { tone: "muted" }));
        return;
      case "code":
        write(out, gap, { ...BODY, line: "code" }, () => mark(out, b.text, { mono: true, size: "code" }));
        return;
      case "table":
        [b.header, ...b.rows].forEach((row, r) => {
          write(out, r === 0 ? gap : rhythm.item, BODY, () =>
            row.forEach((cell, c) => {
              if (c > 0) mark(out, WORDS_CELL_GAP, { tone: "faint" });
              spans(out, cell, r === 0 ? { bold: true } : {});
            }),
          );
        });
        return;
      case "details":
        write(out, gap, BODY, () => spans(out, b.summary, { bold: true }));
        // Open here: its words under its summary, as the conversation shows them once tapped.
        addBlocks(out, blocksOf(b.body), rhythm.intoList, page);
        return;
    }
  });
}

/**
 * One block's words (`fill`), a line break before them unless they open the text. Each line of them is a paragraph
 * of its own for the system (a soft break in a paragraph, a line of code): only the first gets the room above and the
 * list's mark; the rest keep its indent.
 */
function write(out: SelectWords, gap: number, shape: Shape, fill: () => void) {
  if (out.paragraphs.length > 0) out.text += "\n";
  const start = out.text.length;
  fill();
  let from = start;
  for (let at = start; at <= out.text.length; at++) {
    if (at < out.text.length && out.text[at] !== "\n") continue;
    const opening = from === start;
    const { hang, ...rest } = shape;
    out.paragraphs.push({
      start: from,
      end: at,
      gap: opening ? gap : 0,
      ...rest,
      ...(hang && opening ? { hang } : {}),
    });
    from = at + 1;
  }
}

/** Words added with one mark (none: no run). */
function mark(out: SelectWords, text: string, how: Mark) {
  const start = out.text.length;
  out.text += text;
  if (text && Object.keys(how).length > 0) out.runs.push({ start, end: out.text.length, ...how });
}

/** A text's inline spans, each with its own mark over the block's (`base`). */
function spans(out: SelectWords, inline: Inline[], base: Mark) {
  for (const s of inline) {
    const how = { ...base, ...markOf(s) };
    if (s.kind === "link" && s.words) spans(out, s.words, how);
    else mark(out, s.text, how);
  }
}

function markOf(s: Inline): Mark {
  switch (s.kind) {
    case "bold":
    case "mention":
      return { bold: true };
    case "italic":
      return { italic: true };
    case "boldItalic":
      return { bold: true, italic: true };
    case "code":
      return { ...(s.mark && markOf({ kind: s.mark, text: s.text })), mono: true, plate: true, size: "code" };
    case "id":
      return s.code ? { mono: true, plate: true, size: "code" } : {};
    case "link":
    case "phone":
    case "channel":
      return { link: true };
    default:
      return {};
  }
}

/** The longest mark among siblings, skipping any of their nested items. */
function widestMark(blocks: Block[], at: number, depth: number): string {
  let from = at;
  while (from > 0) {
    const before = blocks[from - 1];
    if (before?.kind !== "bullet" || (before.depth ?? 0) < depth) break;
    from--;
  }
  let widest = "•";
  for (let i = from; i < blocks.length; i++) {
    const b = blocks[i];
    if (b?.kind !== "bullet" || (b.depth ?? 0) < depth) break;
    if ((b.depth ?? 0) !== depth) continue;
    const m = b.ordinal !== null ? `${b.ordinal}.` : "•";
    if (m.length > widest.length) widest = m;
  }
  return widest;
}

/**
 * A passage quoted from the sheet, as the field takes it: the tab after a list's mark read as a space, the passage
 * trimmed.
 */
export const quotedPassage = (text: string) => text.replace(/\t/g, " ").trim();

const plain = (text: string) =>
  plainInline(text)
    .replace(/[ \t]+/g, " ")
    .trim();

/**
 * A message's words as plain text, for a build without the text view (`selectable-words`): each block its own
 * paragraph (a blank line between), a list's items with their marks, a quote's lines, code as written; the marks of
 * bold, links and mentions gone (`plainInline`).
 */
export function selectableText(body: string): string {
  const parts = parseMarkdown(body, { breaks: true }).flatMap((b): string[] => {
    switch (b.type) {
      case "paragraph":
      case "heading":
        return [plain(b.text)];
      case "list": {
        const next: number[] = [];
        return [
          b.items
            .map((text, i) => {
              const item = b.nest?.[i];
              const level = item?.level ?? 0;
              next.length = level + 1;
              const ordinal = next[level] ?? (level === 0 ? b.start : item?.start) ?? 1;
              next[level] = ordinal + 1;
              const marker = (item?.ordered ?? b.ordered) ? `${ordinal}.` : "•";
              return `${"  ".repeat(level)}${marker} ${plain(text)}`;
            })
            .join("\n"),
        ];
      }
      case "quote":
        return [b.lines.map(plain).join("\n")];
      case "code":
        return [b.text];
      case "table":
        return [[b.header, ...b.rows].map((row) => row.map(plain).join(WORDS_CELL_GAP)).join("\n")];
      case "details":
        return [plain(b.summary), selectableText(b.body)];
      default:
        return [];
    }
  });
  return parts.filter(Boolean).join("\n\n") || body.trim();
}
