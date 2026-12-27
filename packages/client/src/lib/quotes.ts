import type { Message, ReplyRef } from "../api/types";
import { forwardedOf } from "./forward";
import { plainLine } from "./markdown";
import { listedText } from "./voice";

/**
 * "Citar": a passage selected in a message or a document goes into the draft as Markdown quote lines at the caret,
 * with the caret on the line under it for the comment, and several accumulate in one draft. Where each passage came
 * from waits beside the draft (`rememberQuote`, per draft key, while the app runs) and goes with the message as
 * `meta.quotes` while its lines are still in the words (`draftQuotes`), so the agent reads each with its source.
 */

/** The most quotes one message carries (the server's limit too). */
export const MAX_QUOTES = 20;
/** The most characters of one quoted passage (the server's limit too). */
export const QUOTE_CHARS = 1000;

export type QuoteSource = { kind: "message"; messageId: string } | { kind: "file"; artifactId: string };

export interface DraftQuote {
  text: string;
  source: QuoteSource;
}

/** The passage as quoted: trimmed, one blank line at most between its lines, cut at `QUOTE_CHARS`. */
export function quotePassage(raw: string): string {
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS - 1).trimEnd()}…` : text;
}

/** Markdown quote lines: each line after "> ", a blank one as ">". */
export const quoteLines = (passage: string) =>
  passage
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");

/**
 * The draft with the passage quoted at `caret`, on lines of its own (a blank line before it after other words), and
 * the caret at the start of the line under it.
 */
export function insertQuote(draft: string, caret: number, raw: string): { text: string; caret: number } {
  const passage = quotePassage(raw);
  if (!passage) return { text: draft, caret };
  const at = Math.max(0, Math.min(caret, draft.length));
  const before = draft.slice(0, at);
  const after = draft.slice(at);
  const lead = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const head = `${before}${lead}${quoteLines(passage)}\n`;
  // Words right after the caret start the line under the quote; a line break there would leave an empty one.
  return { text: `${head}${after.startsWith("\n") && after.length > 1 ? after.slice(1) : after}`, caret: head.length };
}

/** The remembered quotes whose lines are still in `body`, in the order they appear, at most `MAX_QUOTES`. */
export function quotesIn(body: string, remembered: readonly DraftQuote[]): DraftQuote[] {
  const found = new Map<number, DraftQuote>();
  for (const q of remembered) {
    const at = body.indexOf(quoteLines(q.text));
    if (at >= 0 && !found.has(at)) found.set(at, q);
  }
  return [...found.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(0, MAX_QUOTES)
    .map(([, q]) => q);
}

const remembered = new Map<string, DraftQuote[]>();

/** Keeps where a passage quoted into the draft `key` came from. */
export function rememberQuote(key: string, text: string, source: QuoteSource) {
  const passage = quotePassage(text);
  if (!passage) return;
  const list = remembered.get(key) ?? [];
  // ponytail: kept for the app's life per draft; a draft quoted and erased hundreds of times keeps only its last 100.
  remembered.set(key, [...list.filter((q) => q.text !== passage), { text: passage, source }].slice(-100));
}

/** The quotes the draft `key`'s words still hold, with their sources. */
export const draftQuotes = (key: string, body: string) => quotesIn(body, remembered.get(key) ?? []);

/** The draft was sent or dropped. */
export const forgetQuotes = (key: string) => void remembered.delete(key);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `meta.quotes` of a message being sent, as `chat.post` takes it: the passage and its source's id. */
export function postedQuotes(
  meta: Record<string, unknown> | undefined,
): { text: string; messageId?: string; artifactId?: string }[] {
  const list = meta?.quotes;
  if (!Array.isArray(list)) return [];
  return list.flatMap((q: Partial<DraftQuote>) => {
    if (!q || typeof q.text !== "string" || !q.source) return [];
    const id = q.source.kind === "message" ? q.source.messageId : q.source.artifactId;
    // A message still on its way has no id the server knows.
    if (typeof id !== "string" || !UUID.test(id)) return [];
    return [q.source.kind === "message" ? { text: q.text, messageId: id } : { text: q.text, artifactId: id }];
  });
}

/** A passage of `meta.quotes`, as the server wrote it, and the message it is from. */
export interface QuotedPassage {
  text: string;
  messageId: string;
  threadId: string | null;
  author: ReplyRef["author"];
  authorName: string;
  /** Its writer changed it since, and it no longer says the passage (ADR 0336). */
  edited: boolean;
  deleted: boolean;
}

/**
 * The passage these quote lines of a message are (`words`, without their "> "), when it came from another message.
 * Null for lines the person typed or changed, and for a file's words.
 */
export function passageOf(meta: Record<string, unknown> | undefined, words: string): QuotedPassage | null {
  const list = Array.isArray(meta?.quotes) ? meta.quotes : [];
  if (list.length === 0) return null;
  const passage = quotePassage(words);
  for (const q of list) {
    const from = q?.source;
    if (typeof q?.text !== "string" || from?.kind !== "message" || !from.author) continue;
    if (typeof from.messageId !== "string" || quotePassage(q.text) !== passage) continue;
    return {
      text: passage,
      messageId: from.messageId,
      threadId: typeof from.threadId === "string" ? from.threadId : null,
      author: from.author,
      authorName: typeof from.authorName === "string" ? from.authorName : "",
      edited: from.editedSince === true,
      deleted: from.deleted === true,
    };
  }
  return null;
}

/** Words alone: their marks, spaces and case don't count, as for the server (`holdsPassage` in the engine's messages.ts). */
const bareWords = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * `m` with what its quotes say of the message `sourceId`, now `source` (null: deleted), as the server writes it in the
 * row (`copiesOf`): no event brings a message that only quotes a changed one. The same message when it quotes none of it.
 */
export function withQuotesOf(m: Message, sourceId: string, source: Pick<Message, "body" | "meta"> | null): Message {
  const quotes = m.meta?.quotes;
  if (!Array.isArray(quotes) || !quotes.some((q) => q?.source?.messageId === sourceId)) return m;
  const words = source ? [listedText(source.body, source.meta), forwardedOf(source.meta)?.body ?? ""].join("\n") : "";
  const said = [plainLine(words), words].map(bareWords);
  const now = quotes.map((q) => {
    if (q?.source?.messageId !== sourceId) return q;
    const { editedSince: _, deleted: __, ...from } = q.source;
    const holds = said.some((w) => w.includes(bareWords(String(q.text))));
    return { ...q, source: { ...from, ...(!source ? { deleted: true } : holds ? {} : { editedSince: true }) } };
  });
  return { ...m, meta: { ...m.meta, quotes: now } };
}
