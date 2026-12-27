import { EVERYONE_WORDS } from "@agenteschat/i18n/everyone";
import { HANDLE_END } from "@agenteschat/tokens/handle-end";

/**
 * The parsing half of a small, safe Markdown renderer for chat messages and
 * artifact documents: headings, paragraphs, lists, quotes, rules, GFM tables,
 * fenced code, inline code, bold, italic, ~~strikethrough~~, links and bare
 * URLs, and with `details`, collapsed blocks (`detailsAt`). Each platform renders the blocks with its own elements
 * (the web: `apps/web/src/lib/markdown.tsx`); other raw HTML is never interpreted. Links
 * allow http(s) and mailto (`SAFE_URL`); @mentions follow `MENTION`.
 */
export type MdBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "code"; lang: string; text: string }
  /**
   * `start`: an ordered list's first number when it isn't 1 ("3. c" goes on as 3). `nest`, only when an item is
   * indented under another: each item's depth (0 at the list's own) and whether its own marker is a number.
   */
  | { type: "list"; ordered: boolean; start?: number; items: string[]; nest?: ListNest[] }
  | { type: "quote"; text: string; lines: string[] }
  | { type: "embed"; target: string }
  | { type: "rule" }
  | { type: "table"; header: string[]; rows: string[][]; align: TableAlign[] }
  /** Collapsed until opened (`detailsAt`): `body` is Markdown of its own. */
  | { type: "details"; summary: string; body: string };

/** Where a list item sits in a nested list (`nest` on a list block). */
export type ListNest = { level: number; ordered: boolean; start?: number };

/** A line's indent in columns, a tab as four. */
export const indentOf = (line: string) => (/^[ \t]*/.exec(line)?.[0] ?? "").replace(/\t/g, "    ").length;

/**
 * A list item's depth from its indent, given the indents of the levels open above it (`open`, updated in place): two
 * columns past its parent's nest it, as "- " and "1. " are wide; less goes back to the level it reaches.
 */
export function nestLevel(indent: number, open: number[]): number {
  while (open.length > 1 && indent < (open[open.length - 1] as number)) open.pop();
  const top = open[open.length - 1];
  if (top === undefined || indent >= top + 2) open.push(indent);
  return open.length - 1;
}

/** A column's alignment: from the separator (`:---`, `:---:`, `---:`), else right when every cell is a number. */
export type TableAlign = "left" | "center" | "right";

const LIST = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
/** A table line's cells. `\|` is a pipe in a cell, not the cell's end. */
export const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replaceAll("\\|", "|"));
/** Tested on the trimmed line: a `\s*` at each end beside another reads a long blank run quadratically. */
const TABLE_RULE = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;
// "429", "-17,2%", "~6,7%", "R$ 1.200", "$3.5k": numbers as people write them in a table. The spaces before the
// currency belong to it, so a long blank run isn't read once per way to split it.
const NUMERIC = /^[~≈<>+-]?(?:\s*(R\$|US\$|\$|€))?\s*[+-]?\d[\d.,\s]*(%|k|mil|mi|x)?$/i;

/**
 * A GFM table starting at `lines[i]` (a row with pipes, then the `|---|` rule), or null. Shared by the
 * web and the phone app, so a table is a table anywhere in a message (also right under a sentence).
 */
export function tableAt(
  lines: readonly string[],
  i: number,
): { table: Extract<MdBlock, { type: "table" }>; next: number } | null {
  const line = lines[i] ?? "";
  const rule = lines[i + 1] ?? "";
  if (!line.includes("|") || !TABLE_RULE.test(rule.trim())) return null;
  const header = splitRow(line);
  const marks = splitRow(rule);
  const rows: string[][] = [];
  let j = i + 2;
  while (j < lines.length && (lines[j] as string).includes("|") && (lines[j] as string).trim())
    rows.push(splitRow(lines[j++] as string));
  const align = header.map((_, c): TableAlign => {
    const m = marks[c] ?? "";
    if (m.startsWith(":") && m.endsWith(":")) return "center";
    if (m.endsWith(":")) return "right";
    if (m.startsWith(":")) return "left";
    const cells = rows.map((r) => (r[c] ?? "").replace(/[*_`]/g, "").trim()).filter(Boolean);
    return cells.length > 0 && cells.every((v) => NUMERIC.test(v)) ? "right" : "left";
  });
  return { table: { type: "table", header, rows, align }, next: j };
}

/**
 * `<details>`, an optional `<summary>…</summary>`, then the start of the body, all on the line that opens it. The body
 * takes whatever is left: a `.` stops at a line separator, and going back over the spaces before it takes time
 * quadratic in a long line.
 */
export const DETAILS_OPEN = /^\s*<details>\s*(?:<summary>(.*?)<\/summary>)?([\s\S]*)$/i;
const SUMMARY = /^\s*<summary>(.*?)<\/summary>(.*)/i;
/** `</details>` ends the line that closes the block, after the body's last words or on its own. */
export const DETAILS_CLOSE = /<\/details>\s*$/i;
const FENCE = /^\s*```/;

/**
 * A `#` heading line's level and title, without the `#`s and spaces that may close it (`## Title ##` → "Title"), or
 * null. Ones right after a word are its own ("C#"). Read by index past the opening `#`s: a lazy title followed by
 * `\s*#*\s*$` takes time cubic in a long line.
 */
export function headingOf(line: string): { level: number; title: string } | null {
  const level = /^#{1,6}(?=\s)/.exec(line)?.[0].length;
  if (!level) return null;
  const title = line.slice(level).trim();
  if (/[\n\r\u2028\u2029]/.test(title)) return null;
  let end = title.length;
  while (end > 0 && title[end - 1] === "#") end--;
  if (/\S/.test(title[end - 1] ?? " ")) end = title.length;
  return { level, title: title.slice(0, end).trimEnd() };
}

/**
 * A collapsed block starting at `lines[i]`, written as HTML's `<details>` (ADR 0147: agents put what only some want
 * to read there): `<details>`, a `<summary>…</summary>` (on that line or the next), the body in Markdown, and
 * `</details>` ending a line, so the whole block may sit on one line. One inside it, or in a fenced block, doesn't
 * close it; unclosed (still being written), it runs to the end. Null when the line opens none. Shared by the web and
 * the phone app.
 */
export function detailsAt(
  lines: readonly string[],
  i: number,
): { details: Extract<MdBlock, { type: "details" }>; next: number } | null {
  const open = (lines[i] ?? "").match(DETAILS_OPEN);
  if (!open) return null;
  let j = i + 1;
  let summary = open[1];
  let first = open[2] ?? "";
  const own = summary === undefined && !first.trim() ? (lines[j] ?? "").match(SUMMARY) : null;
  if (own) {
    summary = own[1];
    first = own[2] ?? "";
    j++;
  }
  const body: string[] = [];
  const done = (next: number) => ({
    details: { type: "details" as const, summary: (summary ?? "").trim(), body: body.join("\n").trim() },
    next,
  });
  const closeAt = (line: string) => line.match(DETAILS_CLOSE)?.index;
  const end = closeAt(first);
  body.push(first.slice(0, end));
  if (end !== undefined) return done(j);
  let depth = 0;
  let fence = false;
  for (; j < lines.length; j++) {
    const line = lines[j] as string;
    if (FENCE.test(line)) fence = !fence;
    else if (!fence) {
      const opens = DETAILS_OPEN.test(line);
      const close = closeAt(line);
      if (opens && close === undefined) depth++;
      else if (!opens && close !== undefined && depth-- === 0) {
        body.push(line.slice(0, close));
        return done(j + 1);
      }
    }
    body.push(line);
  }
  return done(lines.length);
}

/**
 * A block and the source lines it came from (`[first, end)`), for an editor that keeps untouched blocks as written; a
 * list's also the line each item starts on (`itemLines`).
 */
export type MdRangedBlock = MdBlock & { range: [number, number]; itemLines?: number[] };

/** `details`: `<details>` blocks become `details` (`detailsAt`) instead of text; off for editors that keep the source. */
type ParseOptions = { breaks?: boolean; details?: boolean };
export function parseMarkdown(source: string, options: ParseOptions & { ranges: true }): MdRangedBlock[];
export function parseMarkdown(source: string, options?: ParseOptions & { ranges?: false }): MdBlock[];
export function parseMarkdown(source: string, options: ParseOptions & { ranges?: boolean } = {}): MdBlock[] {
  const join = options.breaks ? "\n" : " ";
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: MdBlock[] = [];
  let i = 0;
  let start = 0;
  // Each block is pushed once its lines are read (`i` is past them).
  const push = (b: MdBlock, itemLines?: number[]) => {
    const ranged: MdRangedBlock = { ...b, range: [start, i], ...(itemLines && { itemLines }) };
    out.push(options.ranges ? ranged : b);
  };
  while (i < lines.length) {
    start = i;
    const line = lines[i] as string;
    // An info string may follow the language ("```ts title=a.ts", "```c#", "```ts:src/a.ts"), never a backtick.
    const fence = line.match(/^\s*```\s*([\w+#.-]*)[^`]*$/);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i] as string)) body.push(lines[i++] as string);
      i = Math.min(i + 1, lines.length);
      push({ type: "code", lang: fence[1] ?? "", text: body.join("\n") });
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const heading = headingOf(line);
    if (heading) {
      i++;
      push({ type: "heading", level: heading.level, text: heading.title });
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      i++;
      push({ type: "rule" });
      continue;
    }
    const table = tableAt(lines, i);
    if (table) {
      i = table.next;
      push(table.table);
      continue;
    }
    const details = options.details ? detailsAt(lines, i) : null;
    if (details) {
      i = details.next;
      push(details.details);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] as string))
        body.push((lines[i++] as string).replace(/^\s*>\s?/, ""));
      push({ type: "quote", text: body.join(join), lines: body });
      continue;
    }
    // `![[foto.png]]` alone on its line: an Obsidian embed (an attachment or another note).
    const embed = line.match(/^\s*!\[\[([^[\]\n|]+)(?:\|[^\]\n]*)?\]\]\s*$/);
    if (embed) {
      i++;
      push({ type: "embed", target: (embed[1] ?? "").trim() });
      continue;
    }
    const item = line.match(LIST);
    if (item) {
      const ordered = /\d/.test(item[1] as string);
      const items: string[] = [];
      const nest: ListNest[] = [];
      const itemLines: number[] = [];
      const open: number[] = [];
      // An item indented under another nests, whatever its marker; one at the list's own depth goes on only as its kind.
      const nests = (l: string) => open.length > 0 && indentOf(l) >= (open[0] as number) + 2;
      while (i < lines.length) {
        const l = lines[i] as string;
        const m = l.match(LIST);
        if (m && (nests(l) || /\d/.test(m[1] as string) === ordered)) {
          const level = nestLevel(indentOf(l), open);
          const numbered = /\d/.test(m[1] as string);
          const start = numbered && level > (nest.at(-1)?.level ?? 0) ? Number.parseInt(m[1] as string, 10) : 1;
          nest.push({ level, ordered: numbered, ...(start !== 1 && { start }) });
          itemLines.push(i);
          items.push(m[2] ?? "");
          i++;
        } else if (items.length && /^\s{2,}\S/.test(l)) {
          items[items.length - 1] += `${join}${(lines[i++] as string).trim()}`;
        } else if (!(lines[i] as string).trim()) {
          // A loose list: blank lines between its items (or before an item's indented detail) keep it one list,
          // so its numbers go on instead of each item starting a list of its own at 1. An indented code fence, quote or
          // table there is a block of its own: the list ends, and the next item goes on with its number (`start`).
          let next = i;
          while (next < lines.length && !(lines[next] as string).trim()) next++;
          const l = lines[next] ?? "";
          const after = l.match(LIST);
          const detail = /^\s{2,}\S/.test(l) && !/^\s*(```|>)/.test(l) && !tableAt(lines, next);
          const goesOn = after ? nests(l) || /\d/.test(after[1] as string) === ordered : detail;
          if (!goesOn) break;
          i = next;
        } else break;
      }
      const first = ordered ? Number.parseInt(item[1] as string, 10) : 1;
      push(
        {
          type: "list",
          ordered,
          ...(first !== 1 && { start: first }),
          items,
          ...(nest.some((n) => n.level > 0) && { nest }),
        },
        itemLines,
      );
      continue;
    }
    const para: string[] = [];
    while (i < lines.length) {
      const l = lines[i] as string;
      // The first line always joins: no block above took it, so it is prose even when it looks like a block's start
      // ("```foo```", "````", a heading cut by U+2028). Breaking on it would leave `i` where it is, forever.
      if (
        para.length &&
        (!l.trim() ||
          /^(#{1,6})\s|^\s*```|^\s*>/.test(l) ||
          LIST.test(l) ||
          tableAt(lines, i) ||
          (options.details && DETAILS_OPEN.test(l)))
      )
        break;
      para.push(l.trim());
      i++;
    }
    push({ type: "paragraph", text: para.join(join) });
  }
  return out;
}

/** A list item that is a task: its box (" " open, "x" done) and its words. */
export const TASK_ITEM = /^\[( |x|X)\]\s+([\s\S]*)$/;

/**
 * The source line of each task box ("- [ ] …") the text draws, in the order it draws them: the ones in its lists, not
 * those inside a `<details>` (drawn by a text of their own). The line is what ticks it (`toggleTask` in the wiki's lib).
 */
export function taskLines(source: string): number[] {
  const out: number[] = [];
  for (const b of parseMarkdown(source, { ranges: true, details: true })) {
    if (b.type !== "list") continue;
    for (const [j, item] of b.items.entries()) if (TASK_ITEM.test(item)) out.push(b.itemLines?.[j] ?? -1);
  }
  return out;
}

// Code, bold, italic (not inside words, so `snake_case` and URLs stay as typed), links, bare URLs,
// wiki links, ~~strikethrough~~. A link's words and address are bounded so that a run of "[" nothing closes doesn't
// read the rest of the text from each one; an embedded picture's address has none, since nothing in it starts another.
export const INLINE =
  /(`[^`]+`)|(\*\*[^*]+?\*\*|__[^_]+?__)|((?<![\w*])\*[^*\s][^*]*?\*(?![\w*])|(?<![\w_])_[^_\s][^_]*?_(?![\w_]))|(\[[^\]]{1,1000}\]\([^)\s]{1,4000}\)|\[[^[\]]{1,1000}\]\(data:image\/[\w.+-]{1,40};base64,[\w+/=]+\))|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])|(\[\[[^[\]\n]+\]\])|(~~[^~\s](?:[^~]*?[^~\s])?~~)/;
export const SAFE_URL = /^(https?:|mailto:)/i;

/**
 * A short line's `code` and **bold** spans in order, the rest as typed (a task's title, an option's label): only the
 * marks such a line carries, never a link or a mention that would take the press of what it sits in. Code inside bold
 * is code. Each of `plain` (a name someone typed, put in the line) stays as typed: its backticks and asterisks neither
 * mark it nor pair with the line's own.
 */
export function codeAndBoldParts(
  text: string,
  plain: readonly (string | null | undefined)[] = [],
): { text: string; mark?: "code" | "bold" }[] {
  const names = plain.filter((n): n is string => !!n);
  const hits = names.map((n) => ({ n, at: text.indexOf(n) })).filter((h) => h.at >= 0);
  if (hits.length) {
    const first = hits.reduce((a, b) => (b.at < a.at || (b.at === a.at && b.n.length > a.n.length) ? b : a));
    return [
      ...codeAndBoldParts(text.slice(0, first.at)),
      { text: first.n },
      ...codeAndBoldParts(text.slice(first.at + first.n.length), names),
    ];
  }
  return text
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)
    .filter(Boolean)
    .flatMap(
      (part): ReturnType<typeof codeAndBoldParts> =>
        part.length > 2 && part.startsWith("`") && part.endsWith("`")
          ? [{ text: part.slice(1, -1), mark: "code" }]
          : part.length > 4 && part.startsWith("**") && part.endsWith("**")
            ? codeAndBoldParts(part.slice(2, -2)).map((p) => ({ mark: "bold", ...p }))
            : [{ text: part }],
    );
}

/** The words for everyone outside the handles' letters (`@全員`, `@все`); the others are handles to `MENTION` already. */
const OTHER_SCRIPT_EVERYONE = EVERYONE_WORDS.filter((w) => !/^[a-z0-9_-]+$/.test(w));
/**
 * Same rule as the backend (`parseMentionHandles`): emails are not mentions. Also the mention of everyone in any
 * script (`@全員`), as the backend reads it (`mentionsEveryone`).
 */
export const MENTION = new RegExp(
  `(^|[^\\w@.])@([a-zA-Z0-9][a-zA-Z0-9_-]{1,31}${HANDLE_END}|(?:${OTHER_SCRIPT_EVERYONE.join("|")})(?![\\p{L}\\p{N}_@-]))`,
  "giu",
);

/** The first of `agents` a text @mentions, ignoring case as the backend does; undefined when it names none of them. */
export function firstMentioned<A extends { handle: string }>(text: string, agents: readonly A[]): A | undefined {
  for (const m of text.matchAll(MENTION)) {
    const handle = m[2]?.toLowerCase();
    const agent = agents.find((a) => a.handle.toLowerCase() === handle);
    if (agent) return agent;
  }
  return undefined;
}

/**
 * A text's mentions as a message shows them, by the name each handle stands for ("@ada" → "@Ada"), for a line of
 * plain words (a thread's title). A handle `nameOf` doesn't know stays as typed.
 */
export function namedMentions(text: string, nameOf: (handle: string) => string | null | undefined): string {
  return text.replace(MENTION, (all, before: string, handle: string) => {
    const name = nameOf(handle);
    return name ? `${before}@${name}` : all;
  });
}

/** Whether a text @mentions `handle`, ignoring case as the backend does. */
export function mentionsHandle(text: string, handle: string): boolean {
  const wanted = handle.toLowerCase();
  for (const m of text.matchAll(MENTION)) if (m[2]?.toLowerCase() === wanted) return true;
  return false;
}

/** `[[Processos/Onboarding|o onboarding]]` → { title: "Processos/Onboarding", label: "o onboarding" }. */
export function parseWikiToken(token: string) {
  const inner = token.slice(2, -2);
  const bar = inner.indexOf("|");
  const title = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
  const label = (bar >= 0 ? inner.slice(bar + 1) : inner).trim() || title;
  return { title, label };
}

/**
 * Whether a `[[link]]` to no page reads as a page's name. A sentence in brackets (ends like one, or runs long) is an
 * agent's styling, so it shows as plain text instead of an offer to create a page of that name.
 */
export const readsAsPageTitle = (title: string) => title.length <= 80 && !/[.!?…:;]$/.test(title.trim());

/** Every `[[link]]` title in a text, in order, without repeats. */
export function wikiLinksIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<!!)\[\[([^[\]\n]+)\]\]/g)) {
    const { title } = parseWikiToken(m[0]);
    if (title && !out.includes(title)) out.push(title);
  }
  return out;
}

/**
 * An internal id in a text, after the word naming its kind when one does ("artifact 0193…", "id=0193…"). The spaces
 * around the `:` are one alternation, not `\s*[:=]?\s*`: two optional runs side by side read a long blank run
 * quadratically.
 */
const INTERNAL_ID =
  /(\b(?:artifact|artefato|id)[ _]?(?:id)?(?:\s*[:=]\s*|\s*))?\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi;

export interface InternalId {
  at: number;
  /** The id with the word naming its kind, as written. */
  text: string;
  /** Lower case. */
  id: string;
  /** Written as ours, as agents copy it from what they read ("artifact 0193…", "id=0193…"), not a bare one. */
  marked: boolean;
}

/**
 * The internal ids in a text, in order: the apps show what each names in its place (`splitIdRefs`), text with no pill
 * drops the marked ones (`plainInline`). Never one inside an address (`exemplo.com/x/0193…`, `?id=0193…`).
 */
export function internalIds(text: string): InternalId[] {
  const out: InternalId[] = [];
  for (const m of text.matchAll(INTERNAL_ID)) {
    const at = m.index ?? 0;
    if (/[/?&=#%.+@~-]/.test(text[at - 1] ?? "")) continue;
    out.push({ at, text: m[0], id: (m[2] ?? "").toLowerCase(), marked: /artifact|artefato|=/i.test(m[1] ?? "") });
  }
  return out;
}

/**
 * A text without its marked ids, nor the commas and brackets they leave ("(print, artifact 0193…)" → "(print)"). A
 * bare one stays: it may be the person's own (an order's).
 */
function withoutMarkedIds(text: string): string {
  const marked = internalIds(text).filter((m) => m.marked);
  if (marked.length === 0) return text;
  let out = "";
  let last = 0;
  for (const m of marked) {
    out += text.slice(last, m.at);
    last = m.at + m.text.length;
  }
  return `${out}${text.slice(last)}`
    .replace(/\(\s*[,;:]?\s*\)/g, "")
    .replace(/\s*[,;:]\s*(?=\))/g, "")
    .replace(/\(\s*[,;:]\s*/g, "(")
    .replace(/[ \t]+(?=[,.;:!?)])/g, "")
    .replace(/[ \t]{2,}/g, " ");
}

const INLINE_ALL = new RegExp(INLINE.source, "g");

/**
 * A line's words without its inline marks: links and wiki links as their labels, an image as its alt text. Nor an id
 * of ours an agent wrote, which no person reads (`withoutMarkedIds`).
 */
export const plainInline = (text: string): string =>
  withoutMarkedIds(
    text
      .replace(/!(?=\[)/g, "")
      .replace(INLINE_ALL, (tok, code, bold, em, link, _url, wiki, strike) =>
        code
          ? tok.slice(1, -1)
          : bold || strike
            ? plainInline(tok.slice(2, -2))
            : em
              ? plainInline(tok.slice(1, -1))
              : link
                ? plainInline(tok.slice(1, tok.indexOf("](")))
                : wiki
                  ? parseWikiToken(tok).label
                  : tok,
      ),
  );

/**
 * A Markdown text's prose as plain lines, the way a person reads it: each line of its paragraphs, list items
 * and quotes, without their marks. Headings, rules, code, tables and embeds are left out: they frame what it
 * says rather than say it.
 */
export function plainLines(source: string): string[] {
  return parseMarkdown(source, { breaks: true })
    .flatMap((b) =>
      b.type === "paragraph" ? [b.text] : b.type === "list" ? b.items : b.type === "quote" ? b.lines : [],
    )
    .flatMap((text) => text.split("\n"))
    .map((line) => looseMarks(plainInline(line)).replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** A table row that lost its table (a cut text): its cells, without the separator's. */
const rowCells = (line: string) => splitRow(line).filter((cell) => cell && !/^:?-+:?$/.test(cell));

/**
 * Marks left unpaired where a text was cut, the tags of a collapsed block, and the envelope outside content reaches an
 * agent in (`untrustedBlock` in the engine), cut or whole. `**` between spaces is a word ("2 ** 3").
 */
const looseMarks = (text: string) =>
  text.replace(/(?<=\S)(?:\*\*|~~)|(?:\*\*|~~)(?=\S)|`|<\/?(?:details|summary)>|<\/?external_data\b[^>]*>?/gi, "");

const plainProse = (text: string) =>
  looseMarks(
    plainInline(
      text
        .split("\n")
        .map((line) => (/^\s*\|/.test(line) ? rowCells(line).join(" · ") : line))
        .join("\n"),
    ),
  );

/**
 * A Markdown text on one line, as whatever shows it outside the message reads it: previews, quotes, the inbox, push,
 * search. Every word stays, those of code blocks and tables too (it may be what was searched for), and no mark does.
 * `shown`: the most that will show, so a list of previews on the server's hot path never parses whole 40,000-character
 * bodies (marks and addresses take room, hence the margin).
 */
export function plainLine(source: string, shown = Number.POSITIVE_INFINITY): string {
  return parseMarkdown(source.slice(0, shown * 8), { breaks: true })
    .flatMap((b) => {
      if (b.type === "code") return [b.text];
      if (b.type === "paragraph" || b.type === "heading") return [plainProse(b.text)];
      if (b.type === "list") return b.items.map((item) => plainProse(item.replace(/^\[[ xX]\]\s+/, "")));
      if (b.type === "quote") return b.lines.map(plainProse);
      if (b.type === "table") return [...b.header, ...b.rows.flat()].map(plainProse);
      return b.type === "embed" ? [b.target] : [];
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A text with a code block or a table: it needs the conversation's whole width, never a bubble's. */
export const hasWideBlock = (source: string) =>
  /```|\|/.test(source) && parseMarkdown(source).some((b) => b.type === "code" || b.type === "table");

/** Heading anchor ids for the outline: "Como pedimos acesso" → "como-pedimos-acesso". */
export const headingId = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
