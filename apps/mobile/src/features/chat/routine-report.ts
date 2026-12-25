import { keys, type Message } from "@agenteschat/client";
import { routineReportText } from "@agenteschat/client/lib/notices";
import { routineAddsOf, routineReplyOf } from "@agenteschat/client/lib/routines";
import { type MdRangedBlock, parseMarkdown, plainInline, plainLine } from "@agenteschat/ui/markdown";
import type { QueryClient } from "@tanstack/react-query";
import { keepOpen } from "./kept-sizes";

/**
 * What a routine found, read at a glance on a page (ADR 0259, addendum of 2026-12-22 on routines' reports). A report
 * comes several times a day and is mostly skimmed: its first words are its news, set as a title, with the short lines
 * and the pairs of label and value that follow them, and the rest is two lines until someone wants it. Worked out from
 * the words as the agent wrote them, whatever way it opens them (a heading, a sentence in bold, a short line of its
 * own); nothing here changes or drops a word. Pure: tested as values.
 */
export interface Report {
  /** What it says first: one line of Markdown, with no bold of its own. */
  title: string;
  /** Short lines right under the title, said whole (Markdown). */
  lines: readonly string[];
  /** Label and value, in two columns. */
  facts: readonly ReportFact[];
  /** Everything after them, as written ("" when nothing is left). */
  rest: string;
  /** How the rest starts while it is folded; null when it is short, or holds what reads only whole (a table, a chart). */
  start: ReportStart | null;
}

export interface ReportFact {
  label: string;
  /** Markdown: a value may hold a link or code. */
  value: string;
}

/** The rest's first words: a paragraph's, plain, for its two lines, or its first items as Markdown. */
export type ReportStart = { kind: "words"; text: string } | { kind: "items"; text: string };

/** Longest a line can be and still stand as a title, or as a line of its own under one. */
export const REPORT_TITLE_MAX = 100;
export const REPORT_LINE_MAX = 64;
/** At most this many short lines under the title: past them it is prose. */
const REPORT_LINES = 2;
const FACT_LABEL_MAX = 24;
const FACT_VALUE_MAX = 48;
/** A rest of about this many lines shows whole: folding it would hide less than "See more" takes. */
const WHOLE_LINES = 4;
/** Letters on a line of a page, roughly, at the default text size. */
const LINE_CHARS = 42;
/** Items a folded list shows. */
const START_ITEMS = 3;

const LETTER = /[\p{L}\p{N}]/u;
/** A sentence in bold that opens a text, after an emoji at most, and what follows it on its line. */
const BOLD_OPENING = /^([^\p{L}\p{N}*]*)\*\*((?:`[^`]*`|(?!\*\*)[^`])+)\*\*(.*)$/u;
/** Without the marks of what is in bold, which a title is already; code keeps its own ("`2 ** 3`"). */
const unbold = (text: string) =>
  text.replace(/(`[^`]*`)|\*\*((?:`[^`]*`|(?!\*\*)[^`])+)\*\*/g, (all, code, bold) => (code ? all : bold)).trim();
/** The emoji a line ends on, and the space before it. */
const LAST_EMOJI = /\s+(?=[^\p{L}\p{N}\s]*\p{Extended_Pictographic}[^\p{L}\p{N}\s]*$)/u;
/**
 * A title ends like one: no period, whatever else its sentence ended with, and an emoji it ends on goes to the next line
 * with its last word, never by itself.
 */
const asTitle = (text: string) =>
  unbold(text)
    .replace(/(?<!\.)\.$/, "")
    .replace(LAST_EMOJI, "\u00a0");
const wordsIn = (text: string) => plainInline(text).trim().length;

/** What a first line says as a title, and what of it is left for the text after; null when it is prose. */
function titleOf(line: string, alone: boolean): { title: string; after: string } | null {
  const bold = line.match(BOLD_OPENING);
  if (bold) {
    const [, lead = "", said = "", more = ""] = bold;
    // Nothing but an emoji or a mark after it: the whole line is the title.
    if (!LETTER.test(more)) return fits(`${lead}${said}${more}`);
    // A whole sentence, then the rest of its paragraph. A label ("**Impact:** ...") or a name in bold is no title.
    if (/[.!?…]$/.test(said.trim())) return fits(`${lead}${said}`, more.trim());
    const point = more.match(/^\s*([.!?…]+)\s+/);
    if (point) return fits(`${lead}${said}${point[1]}`, more.slice(point[0].length).trim());
  }
  // A short line that something follows: agents often open a report with its news on a line, in no bold.
  return !alone && wordsIn(line) <= REPORT_LINE_MAX ? fits(line) : null;
}

function fits(title: string, after = "") {
  const said = asTitle(title);
  return LETTER.test(said) && wordsIn(said) <= REPORT_TITLE_MAX ? { title: said, after } : null;
}

/** "**Label:** value" or "Label: value", both short. */
function factOf(line: string): ReportFact | null {
  const bold = line.match(/^\*\*((?:(?!\*\*).)+?)(:?)\*\*(:?)\s*(\S.*)$/);
  const plain = bold ? null : line.match(/^([^:*[\]`]{2,}):\s+(\S.*)$/);
  if (bold ? !(bold[2] || bold[3]) : !plain) return null;
  const label = unbold(bold ? (bold[1] ?? "") : (plain?.[1] ?? ""));
  const value = unbold(bold ? (bold[4] ?? "") : (plain?.[2] ?? ""));
  const short = label.length <= FACT_LABEL_MAX && wordsIn(value) <= FACT_VALUE_MAX;
  return short && LETTER.test(label) && LETTER.test(value) ? { label, value } : null;
}

/** Two or more facts in a row, every one of them one; null otherwise (a list that is only partly facts stays a list). */
function factsOf(lines: readonly string[]): ReportFact[] | null {
  const facts = lines.map(factOf);
  return facts.length >= 2 && facts.every((f) => f !== null) ? (facts as ReportFact[]) : null;
}

const blocksIn = (text: string): MdRangedBlock[] => parseMarkdown(text, { breaks: true, details: true, ranges: true });

const linesOf = (chars: number) => Math.max(1, Math.ceil(chars / LINE_CHARS));

/** About how many lines a block takes on a page. */
function sizeOf(block: MdRangedBlock): number {
  if (block.type === "paragraph")
    return block.text.split("\n").reduce((sum, line) => sum + linesOf(wordsIn(line)), 0) + 0.5;
  if (block.type === "list") return block.items.reduce((sum, item) => sum + linesOf(wordsIn(item)), 0) + 0.5;
  if (block.type === "quote") return block.lines.reduce((sum, line) => sum + linesOf(wordsIn(line)), 0) + 0.5;
  return block.type === "heading" ? 2 : 0;
}

function startOf(rest: string): ReportStart | null {
  const blocks = blocksIn(rest);
  // A chart, a table, code: the report's point as often as not, and nothing of it reads in two lines.
  if (blocks.some((b) => b.type === "code" || b.type === "table" || b.type === "embed")) return null;
  if (blocks.reduce((sum, b) => sum + sizeOf(b), 0) <= WHOLE_LINES) return null;
  const first = blocks[0];
  if (first?.type === "paragraph") return { kind: "words", text: plainLine(first.text) };
  const list = first?.type === "heading" ? blocks[1] : first;
  if (!first || list?.type !== "list") return null;
  const items = list.itemLines ?? [];
  const end = items.length > START_ITEMS ? (items[START_ITEMS] ?? list.range[1]) : list.range[1];
  // The list is all there is, and all of it would show: nothing to fold.
  if (end === list.range[1] && list === blocks.at(-1)) return null;
  return { kind: "items", text: rest.split("\n").slice(first.range[0], end).join("\n").trim() };
}

/** `body` as a report, or null when nothing in it stands as a title: it is drawn as any message's words. */
export function readReport(body: string): Report | null {
  const text = body.replace(/\r\n?/g, "\n").trim();
  const [first, ...others] = blocksIn(text);
  if (!first) return null;
  const source = text.split("\n");
  const from = (line: number) => source.slice(line).join("\n").trim();
  let title: string;
  let tail: string;
  let carried = false;
  if (first.type === "heading") {
    const said = fits(first.text);
    if (!said) return null;
    title = said.title;
    tail = from(first.range[1]);
  } else if (first.type === "paragraph") {
    const [line = "", ...more] = first.text.split("\n");
    const said = titleOf(line, more.length === 0 && others.length === 0);
    if (!said) return null;
    title = said.title;
    carried = said.after !== "";
    tail = [said.after, from(first.range[0] + 1)].filter(Boolean).join("\n\n");
    // What the paragraph went on to say on its next line stays right under it.
    if (carried && more.length > 0) tail = [said.after, from(first.range[0] + 1)].join("\n");
  } else return null;
  // Its short lines, then its facts, each only right under what came before it. After a sentence that went on in its
  // paragraph comes prose.
  const lines: string[] = [];
  let facts: readonly ReportFact[] = [];
  while (!carried && tail) {
    const [block] = blocksIn(tail);
    if (!block) break;
    const rows = tail.split("\n");
    if (block.type === "list" && !block.ordered && !block.nest) {
      const found = factsOf(block.items);
      if (found) {
        facts = found;
        tail = rows.slice(block.range[1]).join("\n").trim();
      }
      break;
    }
    if (block.type !== "paragraph") break;
    const said = block.text.split("\n");
    const found = factsOf(said);
    if (found) {
      facts = found;
      tail = rows.slice(block.range[1]).join("\n").trim();
      break;
    }
    const line = said[0] ?? "";
    // A line that opens a list ("Two things:") stays with it.
    if (lines.length === REPORT_LINES || wordsIn(line) > REPORT_LINE_MAX || /[:：]$/.test(plainInline(line).trim()))
      break;
    lines.push(line);
    tail = rows
      .slice(block.range[0] + 1)
      .join("\n")
      .trim();
  }
  return { title, lines, facts, rest: tail, start: tail ? startOf(tail) : null };
}

const REPORTS_KEPT = 200;
const reportsKept = new Map<string, Report | null>();

/** `readReport`, kept for the texts read lately: a row scrolled back into view doesn't read its report again. */
export function reportOf(body: string): Report | null {
  if (reportsKept.has(body)) {
    const hit = reportsKept.get(body) ?? null;
    reportsKept.delete(body);
    reportsKept.set(body, hit);
    return hit;
  }
  const read = readReport(body);
  reportsKept.set(body, read);
  if (reportsKept.size > REPORTS_KEPT) {
    const oldest = reportsKept.keys().next();
    if (!oldest.done) reportsKept.delete(oldest.value);
  }
  return read;
}

/** What a report says on one line: its title's words, or its first ones. */
export const reportLine = (body: string): string => {
  const report = reportOf(body);
  return report ? plainInline(report.title) : plainLine(body, 120);
};

/** One thing a routine said in its message, and when (`reportPartsOf`). */
export interface ReportPart {
  /** ISO. */
  at: string;
  body: string;
}

interface Said {
  id: string;
  author: { type: string; id: string | null };
  createdAt: string;
  editedAt?: string | null;
  body: string;
  meta?: Record<string, unknown>;
}

/**
 * A routine's message as the reports in it, oldest first: what it says again the same day is added to its first post
 * (`hand_off`), each at the time it came (`routineAddsOf`). One part for a message nothing was added to; null for one
 * that grew without saying where, or that doesn't say whether it did (an older server): its first report's title would
 * head words that came after it.
 */
export function reportPartsOf(m: Said, body = m.body): ReportPart[] | null {
  const adds = routineAddsOf(m.meta, body);
  if (adds.length === 0) return m.editedAt === null ? [{ at: m.createdAt, body }] : null;
  const starts = [0, ...adds.map((a) => a.from)];
  return starts.map((from, i) => ({
    at: i === 0 ? m.createdAt : (adds[i - 1]?.at ?? m.createdAt),
    body: body.slice(from, starts[i + 1]).trim(),
  }));
}

/** When a routine's message last said something: what was added to it the same day is newer than the message. */
export const reportedAt = (m: Said): string => reportPartsOf(m)?.at(-1)?.at ?? m.editedAt ?? m.createdAt;

/** What an earlier report's line is kept open by: its message, and its place in it. */
export const reportLineKey = (messageId: string, place: number) => `report-line:${messageId}:${place}`;

/**
 * The reports that became lines while their message was on screen (`before` of them were lines, `now` of them are):
 * each was the latest, open, until the routine said more under it. They stay open, so nobody loses the words they are
 * reading.
 */
export function keepReading(messageId: string, before: number, now: number) {
  for (let place = before; place < now; place++) keepOpen(reportLineKey(messageId, place), true);
}

/**
 * What a routine's message may carry and still be its words alone: the routine and what was added to it, who woke the
 * agent, how much work it took and what the agent alone is told. None of it is drawn beside the words.
 */
const QUIET_META: ReadonlySet<string> = new Set([
  "routine",
  "routineAdds",
  "work",
  "viaRoutine",
  "joined",
  "readOutside",
  "unreachedAgents",
  "unreachedPeople",
]);

/**
 * A report one line can stand for: its words alone, with nothing in it that waits on a person, was brought (a file, a
 * chart's card) or was answered. Anything this doesn't know keeps it whole, so a card never hides behind a line.
 */
export const isOnlyWords = (
  m: Pick<
    Message,
    "local" | "pinned" | "reactions" | "actions" | "longWork" | "handedWorks" | "liveRef" | "mentionedAgentIds" | "meta"
  >,
): boolean =>
  !m.local &&
  !m.pinned &&
  !m.reactions?.length &&
  !m.actions?.length &&
  !m.longWork &&
  !m.handedWorks?.length &&
  !m.liveRef &&
  m.mentionedAgentIds.length === 0 &&
  Object.keys(m.meta ?? {}).every((key) => QUIET_META.has(key));

/** The routine's own report a message answers, as its run handed it over, when that notice is loaded here. */
export function answeredReport(qc: Pick<QueryClient, "getQueryData">, orgId: string, m: Message): string | null {
  const noticeId = routineReplyOf(m)?.noticeId;
  if (!noticeId) return null;
  const listed = qc.getQueryData<Message[]>(keys.messages(orgId, m.channelId));
  const threaded = m.threadId ? qc.getQueryData<Message[]>(keys.thread(orgId, m.channelId, m.threadId)) : undefined;
  return routineReportText(listed ?? [], noticeId) ?? routineReportText(threaded ?? [], noticeId);
}

/** The same routine speaking again right after itself. */
export function sameRoutine(prev: Said | null | undefined, m: Said): boolean {
  if (prev?.author.type !== "agent" || prev.author.id !== m.author.id) return false;
  const routine = routineReplyOf(m);
  return routine !== null && routineReplyOf(prev)?.id === routine.id;
}
