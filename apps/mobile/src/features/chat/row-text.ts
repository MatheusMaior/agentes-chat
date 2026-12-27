import type { Message } from "@agenteschat/client";
import { foldTalk, TALK_LINE_CHARS, talksToAgent } from "@agenteschat/client/lib/agent-talk";
import { callRecapOf } from "@agenteschat/client/lib/call-card";
import { mentionsReader } from "@agenteschat/client/lib/everyone";
import { forwardedOf } from "@agenteschat/client/lib/forward";
import { workAnchorBody } from "@agenteschat/client/lib/long-work";
import { hasWideBlock } from "@agenteschat/client/lib/markdown";
import { serverBody } from "@agenteschat/client/lib/message-body";
import { isStandInLine } from "@agenteschat/client/lib/no-ai";
import { reminderBody } from "@agenteschat/client/lib/routines";
import { ownText } from "@agenteschat/client/lib/voice";
import { splitCanceled } from "@agenteschat/client/lib/work";
import type { TFunction } from "i18next";
import { agentsByHandleIn, BLOCKS_KEPT_CHARS, blocksOf, hidesBody } from "./logic";
import type { Row } from "./screen/rows";

/**
 * A message's words as its row shows them, worked out once per message and kept with it (by the message itself: a
 * message changed is another object, worked out again) for as long as what they depend on stays the same: the reader's
 * words and language, whether the workspace names its computers, the directory, my handle. The list mounts a row each
 * time it scrolls into view, and each mount worked them all out again: the server's words in the reader's language,
 * whether a table or code needs the conversation's width (a parse of the whole text), the fold of a long message
 * between agents, whether it mentions me. The rows of a page are worked out ahead, while the conversation is idle
 * (`prepareRows`), so a row reached by a scroll finds them ready, its text's blocks too (`blocksOf`).
 */
interface RowWords {
  /** What the server wrote, said in the reader's language, a stopped reply's note dropped. */
  said: string;
  /**
   * The words the row shows (`said`): none for the right hand's stand-in line or a call's recap (its card is titled
   * with the call), a long work's anchor once it is over.
   */
  body: string;
}

/** What a row's words were worked out with: when one changes, they are worked out again. */
interface WordsKept {
  t: TFunction;
  language: string;
  names: boolean;
  words: RowWords;
  /** A table or code in its words (`hasWideBlock`), once asked. */
  wide?: boolean;
  /** Its fold as a long message to another agent, with the directory it was worked out with. */
  talk?: { agentById: object; value: ReturnType<typeof foldTalk> | null };
  /** Whether it mentions me, with the handle it was worked out with. */
  mentions?: { handle: string | null; value: boolean };
}

const kept = new WeakMap<Message, WordsKept>();

function keptFor(m: Message, t: TFunction, language: string, names: boolean): WordsKept {
  const found = kept.get(m);
  if (found && found.t === t && found.language === language && found.names === names) return found;
  const meta = m.meta;
  // What the server wrote itself is said in the person's language; a stopped reply drops the server's note. Where a
  // task ran is said only where the workspace has more than one computer.
  const said = hidesBody(m)
    ? ""
    : reminderBody(splitCanceled(serverBody(t, ownText(m.body, meta), meta, language, names), meta).body, meta);
  // A long work's anchor once it's over: no promise left, and dimmed (its line says how it ended). The right hand's
  // stand-in line is its pill's sentence (`NoAiCard`): no text above it too.
  const body = callRecapOf(meta) || isStandInLine(meta) ? "" : m.longWork ? workAnchorBody(said, m.longWork) : said;
  const made: WordsKept = { t, language, names, words: { said, body } };
  kept.set(m, made);
  return made;
}

/** The words a message's row shows (`RowWords`), kept with the message. */
export function rowWordsOf(m: Message, t: TFunction, language: string, names: boolean): RowWords {
  return keptFor(m, t, language, names).words;
}

/** Whether a row's words hold a table or code (`hasWideBlock`), worked out once for them. */
export function rowWideOf(m: Message, t: TFunction, language: string, names: boolean): boolean {
  const entry = keptFor(m, t, language, names);
  entry.wide ??= [entry.words.body, forwardedOf(m.meta)?.body].some(
    (text) => Boolean(text) && hasWideBlock(text ?? ""),
  );
  return entry.wide;
}

/**
 * A long message from one agent to another (ADR 0034) folded to its first paragraph (`foldTalk`), or null: worked out
 * once per directory. `folds`: whether this row folds at all (an agent's message, not on its thread's screen, not read
 * only, not on its way).
 */
export function rowTalkOf<A extends { id: string; handle: string; previousHandles?: string[] }>(
  m: Message,
  t: TFunction,
  language: string,
  names: boolean,
  agentById: ReadonlyMap<string, A>,
): ReturnType<typeof foldTalk> | null {
  const entry = keptFor(m, t, language, names);
  if (entry.talk?.agentById === agentById) return entry.talk.value;
  const byHandle = agentsByHandleIn(agentById);
  const value = talksToAgent(m, (handle) => byHandle.get(handle)?.id)
    ? foldTalk(entry.words.body, TALK_LINE_CHARS.phone)
    : null;
  entry.talk = { agentById, value };
  return value;
}

/** Whether someone else's message mentions me (`mentionsReader`), worked out once per handle. */
export function rowMentionsMe(m: Message, t: TFunction, language: string, names: boolean, myHandle: string | null) {
  const entry = keptFor(m, t, language, names);
  if (entry.mentions?.handle === myHandle) return entry.mentions.value;
  const value = mentionsReader({ body: entry.words.body, meta: m.meta }, myHandle);
  entry.mentions = { handle: myHandle, value };
  return value;
}

/** What `prepareRows` works out a row with: the same as the row itself reads. */
export interface RowReads {
  t: TFunction;
  language: string;
  names: boolean;
  myHandle: string | null;
}

/** How long one idle slice of `prepareRows` works before it gives the thread back (ms). */
const SLICE_MS = 3;
/** A few screens in either direction. Warming the whole history evicts the very blocks a scroll reaches first. */
const REACH = 36;

/**
 * Start at the first visible row, alternating above and below it. At either end use the rest of the budget on the
 * other side. Read the position only once the list is idle, after it has placed any newly loaded history.
 */
export function prepareRows(
  rows: readonly Row[],
  reads: RowReads,
  whenIdle: (run: () => void) => () => void,
  firstVisible: () => number | undefined = () => undefined,
): () => void {
  return prepareMessages(
    rows.length,
    (i) => {
      const row = rows[i];
      return row?.kind === "message" ? row.message : undefined;
    },
    reads,
    whenIdle,
    firstVisible,
  );
}

/** A short tail from each recent conversation already on the phone. Never load a page to prepare it.
 * Each page is in reading order. The newest visible words take priority over older thread replies. */
export function prepareOpenings(
  pages: readonly (readonly Message[])[],
  reads: RowReads,
  whenIdle: (run: () => void) => () => void,
): () => void {
  const latest: Message[] = [];
  for (const page of pages) {
    for (let i = page.length - 1, left = 12; i >= 0 && left > 0; i--, left--) {
      const message = page[i];
      if (message && !message.threadId) latest.push(message);
    }
    if (latest.length >= REACH * 2) break;
  }
  return prepareMessages(
    latest.length,
    (i) => latest[latest.length - i - 1],
    reads,
    whenIdle,
    () => undefined,
  );
}

function prepareMessages(
  count: number,
  messageAt: (i: number) => Message | undefined,
  reads: RowReads,
  whenIdle: (run: () => void) => () => void,
  firstVisible: () => number | undefined,
): () => void {
  const now = () => (globalThis.performance as unknown as { now(): number }).now();
  let above: number | undefined;
  let below = count;
  let left = Math.min(count, REACH * 2);
  let cancel: (() => void) | null = null;
  const slice = () => {
    if (above === undefined) {
      above = Math.max(0, Math.min(firstVisible() ?? count - 1, count - 1));
      below = above + 1;
    }
    const until = now() + SLICE_MS;
    while (left > 0 && now() < until) {
      const up = below >= count || (above >= 0 && left % 2 === 0);
      const m = messageAt(up ? above-- : below++);
      left--;
      if (!m || m.body.length > BLOCKS_KEPT_CHARS) continue;
      try {
        const { body } = rowWordsOf(m, reads.t, reads.language, reads.names);
        rowWideOf(m, reads.t, reads.language, reads.names);
        rowMentionsMe(m, reads.t, reads.language, reads.names, reads.myHandle);
        if (body && body.length <= BLOCKS_KEPT_CHARS) blocksOf(body);
      } catch {
        // Ahead of time only: the row works it out itself when it draws.
      }
    }
    cancel = left > 0 ? whenIdle(slice) : null;
  };
  if (left > 0) cancel = whenIdle(slice);
  return () => cancel?.();
}
