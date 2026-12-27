import type {
  Agent,
  AgentQuestion,
  Approval,
  LiveConsult,
  LiveRun,
  Message,
  MessageCard,
  MessageConsultation,
  MessagePin,
  ReactionCount,
  RunConsultation,
  ThreadInfo,
  TypingWho,
  WorkView,
} from "@agenteschat/client";
import { codingAcknowledged, codingTaskId, codingUpdateLabel } from "@agenteschat/client";
import { actionCardOf, agentProposalOf, costlyProposalOf } from "@agenteschat/client/lib/action-cards";
import { type ActivityEntry, barEntries, type barWords, markedPieces, markInk } from "@agenteschat/client/lib/activity";
import { splitChannelRefs } from "@agenteschat/client/lib/channel-refs";
import { type RunPosition, runPosition } from "@agenteschat/client/lib/chat";
import { CHAT_RHYTHM, type ChatStyle, type ChatTextSize, type ChatTone } from "@agenteschat/client/lib/chat-look";
import { choiceAnsweredBelow } from "@agenteschat/client/lib/choices";
import type { ConsultPairItem } from "@agenteschat/client/lib/consult-group";
import { agentsByAnyHandle } from "@agenteschat/client/lib/directory";
import { capitalize } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { loneIdRef, splitIdRefs } from "@agenteschat/client/lib/id-refs";
import { issueWorkOf } from "@agenteschat/client/lib/issues";
import { replyToWorkHere, type WorkLineView } from "@agenteschat/client/lib/long-work";
import { detailsAt, indentOf, MENTION, nestLevel, type TableAlign, tableAt } from "@agenteschat/client/lib/markdown";
import { messageMediaOf } from "@agenteschat/client/lib/media";
import {
  answeredNotices,
  isAgentOnlyNotice,
  isAnsweredNotice,
  isEventLine,
  isTalkerReply,
  type NoticeView,
  noticeOf,
  noticeView,
  settledNotices,
} from "@agenteschat/client/lib/notices";
import { splitPhones } from "@agenteschat/client/lib/phones";
import { CLOSE_QUOTE, OPEN_QUOTE, splitQuoted, wholeQuote } from "@agenteschat/client/lib/quoted-words";
import { replyOf } from "@agenteschat/client/lib/reply";
import { routineRunsOf } from "@agenteschat/client/lib/routine-run-line";
import { isRoutineCall, routineReplyOf } from "@agenteschat/client/lib/routines";
import { secretRequestOf } from "@agenteschat/client/lib/secret-requests";
import { shownReceipts } from "@agenteschat/client/lib/shown-receipts";
import type { TableColumnKind } from "@agenteschat/client/lib/table";
import type { TalkNotice } from "@agenteschat/client/lib/talk-line";
import { byTime, placedAt } from "@agenteschat/client/lib/timeline";
import { usagePauseCardOf } from "@agenteschat/client/lib/usage-pause";
import { sameByline } from "@agenteschat/client/lib/via";
import { voiceOf } from "@agenteschat/client/lib/voice";
import { type ConversationWait, waitingBarOf } from "@agenteschat/client/lib/waiting";
import { space } from "@agenteschat/tokens";
import { type AgentColorName, gradientOf, mentionTone, mixHex } from "@agenteschat/ui/agent/engine";
import { WALLPAPER_LIFT } from "@agenteschat/ui/sky/wallpaper";
import type { TFunction } from "i18next";
import { PAGE_X } from "@/ui/page";
import type { AppColors, Scheme } from "@/ui/palette";
import { CONTENT_MAX_SCALE } from "@/ui/type-scale";
import { type AppHref, chatHref } from "../links/logic";
import { agentLook, previewOf } from "../shared/logic";
import type { AskKind, AwayAsk } from "./ask-store";
import { continuesReply } from "./media";

/**
 * The conversation screen's pure rules: which messages it shows and how they
 * group, what each message carries (cards from `meta`), the working line,
 * reactions, pins, the slash commands and a small Markdown reader.
 */

// ── Layout ───────────────────────────────────────────────────────────────────

/**
 * The looks where what others say stands on the page itself (ADR 0259, addendum of 2026-12-22): no bubble behind their
 * words and no column for a face beside them, so the words have the whole width between the page's margins. Who speaks
 * is a line of its own over the words: a small face, the name and the time. `comfortable` keeps mine apart, in a quiet
 * bubble on the right; `left` is one row for everyone.
 */
export const isPage = (style: ChatStyle) => style === "comfortable" || style === "left";
/** A page's margins: the list of conversations stands on the same ones. */
export { PAGE_X };
/** The speaker's face on the line over their words, as tall as that line, and the gap to the name. */
export const PAGE_FACE = 28;
/** From the line that names the speaker to their words. */
export const PAGE_UNDER_NAME = space[2];
/**
 * How far down the face and the name's line start on that line, so they share one middle whatever the text size: the
 * smaller of the two stands in, and what wraps under the name never moves it off the face.
 */
export function pageHeadOf(nameLine: number, fontScale: number): { face: number; words: number } {
  const over = (PAGE_FACE - nameLine * Math.min(fontScale, CHAT_TEXT_MAX_SCALE)) / 2;
  return { face: Math.max(0, -over), words: Math.max(0, over) };
}
/** Where my own bubble may start on a page: it takes three quarters across, so mine never reads as a column of theirs. */
export const PAGE_MINE_LEFT = "19%";

/** A compact row's side inset, and a queue's or a skeleton's. */
export const MSG_INSET = 14;
/** A group leaves the same space beside every incoming bubble, even before its turn ends. */
export const BUBBLES_EDGE = 16;
export const BUBBLE_FACE_SIZE = 28;
export const BUBBLE_LEAD = BUBBLE_FACE_SIZE + space[2];
/** A message may draw several bubbles. Only its first and last can touch the neighbouring messages. */
export function bubbleAt(run: RunPosition, index: number, count: number): RunPosition {
  return runPosition(
    index > 0 || run === "mid" || run === "end",
    index + 1 < count || run === "start" || run === "mid",
  );
}

/**
 * Use the speaker's turn, not the joined corners: a reaction can break the join without changing speakers. Every row
 * keeps the face in its column whatever it holds (words, a picture, a file, a card), as the web's `Message`.
 */
export function bubbleFaceAt(run: RunPosition) {
  return run === "solo" || run === "end" ? "base" : "space";
}
/** A small face on a name's line: a relayed message's in a conversation with no faces. */
export const HEADING_FACE = 21;

/**
 * In Bolhas, how far past the words' edge a line with no bubble behind it starts (a stopped reply with no words, first
 * under its name): where the name does, as the web's (components.css), the bubbles' words' edge (`bubbleX`) in the
 * face's lane. `placement` null: no bubbles or no faces, the edge itself.
 */
export function bareLineInset(placement: ReturnType<typeof bubbleFaceAt> | null, bubbleX: number): number {
  return placement ? bubbleX : 0;
}

/** Reply stays with the work even when its result includes a file. The file's comments still have their own link. */
export function replyTalkFile(
  inThread: boolean,
  message: Pick<Message, "threadId" | "longWork" | "meta">,
  fileOf: () => string | null,
) {
  return inThread || replyToWorkHere(message) ? null : fileOf();
}

/** A saved launch has its own thread link. Later updates stay ordinary messages. */
export const codingLaunchOf = (m: Message) =>
  m.author?.type === "agent" && m.author.id && !m.local ? codingTaskId(m.meta) : null;

/** In display order after the words. All visible changes share one card, even when the agent made several. */
export function replyCards(m: Message, requests: number, summary = false, viewer?: string | null) {
  const agent = m.author.type === "agent";
  const receipts = agent && m.actions?.length ? shownReceipts(m, viewer) : [];
  const work = agent && m.longWork;
  const routines = agent && !m.local && m.meta?.routineRuns ? routineRunsOf(m.meta) : [];
  const workIndex = Number(receipts.length > 0);
  const routineIndex = workIndex + Number(Boolean(work));
  const summaryIndex = routineIndex + routines.length;
  const requestIndex = summaryIndex + Number(summary);
  return {
    receipts,
    work,
    routines,
    workIndex,
    routineIndex,
    summaryIndex,
    requestIndex,
    cardCount: requestIndex + requests,
  };
}

/**
 * Where someone else's bubbles stop at the right: air beside them, and room for the times a pull shows. 40, not 60: at
 * 60 a long reply read in a column of about 40 letters, its text 32 from the left edge and 76 from the right (ADR 0259).
 */
export const BUBBLES_END = 40;

/**
 * A `compact` row's face, at the rows' edge (`MSG_INSET`) beside the name on its first line, and the gap to the
 * words. No column of times: a pull to the left shows them, as in every look.
 */
export const COMPACT_FACE = 18;
export const COMPACT_GAP = 6;

/** How far a row's body stands in from the conversation's edges, at each end. */
export const ROW_BODY_INSET: Record<ChatStyle, { left: number; right: number }> = {
  left: { left: PAGE_X, right: PAGE_X },
  comfortable: { left: PAGE_X, right: PAGE_X },
  bubbles: { left: BUBBLES_EDGE + BUBBLE_LEAD, right: BUBBLES_END },
  compact: { left: MSG_INSET + COMPACT_FACE + COMPACT_GAP, right: 12 },
};

interface InsetLook {
  style: ChatStyle;
  /** `RowLook.faces`: false in a DM whose sides say who spoke. */
  faces: boolean;
}

/**
 * `ROW_BODY_INSET` in a look: a row with no face starts its body at its own padding. A page's words start at its margin
 * whether or not a face names them.
 */
export function rowBodyInset({ style, faces }: InsetLook) {
  const inset = ROW_BODY_INSET[style];
  return faces || isPage(style) ? inset : { ...inset, left: style === "bubbles" ? BUBBLES_EDGE : MSG_INSET };
}

/** Where a quiet row starts (a receipt's line, the browser's card): on the messages' words. */
export const quietInset = (look: InsetLook) => rowBodyInset(look).left;

/**
 * A conversation's vertical rhythm on the phone, from what shows to what shows. A page's is its own: with no frame
 * around what each one says, the air says where a turn ends, so a turn stands twice as far as anything inside it. The
 * other looks keep the shared one (`CHAT_RHYTHM`), the web's.
 */
export const rhythmOf = (style: ChatStyle) => (isPage(style) ? PAGE_RHYTHM : CHAT_RHYTHM[style]);
const PAGE_RHYTHM = { part: space[3], turn: space[8], card: space[4], block: space[1] };

/**
 * The gap above a message's row. On a page the same speaker going on takes a paragraph's air, and my own bubbles stand
 * close, as one thing said in parts; in the other looks a grouped row stands a part under the one above it, and a card
 * in a row of its own a card's gap.
 */
export function rowGapOf(
  style: ChatStyle,
  { grouped, card, mine }: { grouped: boolean; card: boolean; mine: boolean },
) {
  const { part, turn, card: under } = rhythmOf(style);
  if (!grouped) return turn;
  if (isPage(style)) return mine && !card ? space[2] : space[4];
  return card ? under : part;
}

/** A day's line on a page: more air above it than a turn's, and less under it than over it, so it heads what follows. */
export const PAGE_DAY = { above: 40, under: 24 } as const;

/**
 * A message's words per Tamanho do texto (`textSize`, packages/client/src/lib/chat-look.ts), in points, both systems
 * alike. The system's own text size (Dynamic Type, Android's font scale) multiplies them, up to `CHAT_TEXT_MAX_SCALE`.
 * `md`, the default, is 16 on 23: at the system's 17 a long reply in a bubble read as a block, and the name over it
 * (a point under) barely stood apart from it. The steps around it go two points each way. Lines about 1.4 times the
 * size.
 */
export const CHAT_TEXT: Record<ChatTextSize, { fontSize: number; lineHeight: number }> = {
  xs: { fontSize: 12, lineHeight: 17 },
  sm: { fontSize: 14, lineHeight: 20 },
  md: { fontSize: 16, lineHeight: 23 },
  lg: { fontSize: 18, lineHeight: 25 },
  xl: { fontSize: 20, lineHeight: 28 },
};
/**
 * The same choice on a page, whose words have the whole width: a point larger and on a line of one and a half, as a
 * page is set, the default the system's own reading size.
 */
export const PAGE_TEXT: typeof CHAT_TEXT = {
  xs: { fontSize: 13, lineHeight: 19 },
  sm: { fontSize: 15, lineHeight: 22 },
  md: { fontSize: 17, lineHeight: 26 },
  lg: { fontSize: 19, lineHeight: 29 },
  xl: { fontSize: 21, lineHeight: 32 },
};
export const textOf = (style: ChatStyle, size: ChatTextSize) => (isPage(style) ? PAGE_TEXT : CHAT_TEXT)[size];
/** How far the system's text size may grow a message's words, the name over them and all that stands among them. */
export const CHAT_TEXT_MAX_SCALE = CONTENT_MAX_SCALE;
export type ChatText = (typeof CHAT_TEXT)[ChatTextSize];
/** Over a bubble the name stands alone (13 on 16). Beside the clock it heads a longer line (14 on 20). */
export const chatNameOf = (text: ChatText, bubbled = false) =>
  bubbled
    ? { fontSize: Math.max(12, text.fontSize - 3), lineHeight: Math.max(16, text.lineHeight - 7) }
    : { fontSize: Math.max(12, text.fontSize - 2), lineHeight: text.lineHeight - 3 };
/** The speaker's line on a page: the name two points under the words, the time two more, both on the name's line. */
export const pageNameOf = (text: ChatText) => {
  const fontSize = Math.max(12, text.fontSize - 2);
  return { fontSize, lineHeight: Math.round((fontSize * 4) / 3) };
};
export const pageTimeOf = (text: ChatText) => ({
  fontSize: Math.max(11, text.fontSize - 4),
  lineHeight: pageNameOf(text).lineHeight,
});
/**
 * What stands under a routine's report's title on a page (`Report`), a point under the words: its pairs of label and
 * value on a list's line (16 on 22 at the default), what follows them on a page's (16 on 24). An earlier report is a
 * line a finger can press (`REPORT_LINE_H`).
 */
export const REPORT_LINE_H = 44;
export const reportFactOf = (text: ChatText) => ({ fontSize: text.fontSize - 1, lineHeight: text.lineHeight - 4 });
export const reportRestOf = (text: ChatText) => ({ fontSize: text.fontSize - 1, lineHeight: text.lineHeight - 2 });
/**
 * A message that may be showing only its start: a routine's report, or words past the few lines nothing ever cuts
 * (`LONG_MESSAGE`, at the largest text on the narrowest phone). Gone to from a search, a pin or a quote, it opens whole.
 */
export const mayBeCut = (m: Pick<Message, "author" | "body" | "meta">) =>
  routineReplyOf(m) !== null || m.body.length > NEVER_CUT.words || m.body.split("\n").length > NEVER_CUT.lines;
const NEVER_CUT = { words: 240, lines: 12 } as const;
/**
 * What a message's row is drawn under. Another one draws it anew, at its whole height from its first frame: opened by
 * "See more", and each time its menu asks for its routine's own report (`asked`), after it was closed there too.
 */
export const bodyKeyOf = (opened: boolean, report: boolean, asked: number) =>
  !opened ? "row" : report ? `report-${asked}` : "opened";
/**
 * The time beside the name, on its line: three points under the words (13 at the default, the size of the tags beside
 * it), never under 11, so always under the name.
 */
export const chatTimeOf = (text: ChatText) => ({
  fontSize: Math.max(11, text.fontSize - 3),
  lineHeight: text.lineHeight - 3,
});
/**
 * A request's title in a conversation, its one strong type: the words' size on a tighter line (16 on 21 at the default,
 * on a page 17 on 23: its words breathe more, a title doesn't need to).
 */
export const chatTitleOf = (text: ChatText, page = false) => ({
  fontSize: text.fontSize,
  lineHeight: text.lineHeight - (page ? 3 : 2),
});
/** Keep the Stop target inside the card and centre it on the first line, even when the title wraps. */
export function workCardTop(lineHeight: number, pad: number, target: number) {
  const middle = Math.max(target / 2, pad + lineHeight / 2);
  return { title: middle - lineHeight / 2, stop: middle - target / 2 };
}

/** A pending card here already asks the question. A hand-off has its own state and facts. */
export function workBubbleText(
  t: TFunction,
  work: Pick<WorkView, "threadId" | "homeThreadId" | "title">,
  view: Pick<WorkLineView, "question" | "update">,
  { handedTo, pendingHere }: { handedTo: string | null; pendingHere: boolean },
) {
  if (handedTo !== null) return { title: t("mobile.chat.handedTo", agentGrammar(handedTo)), detail: null };
  const title = (work.threadId === work.homeThreadId && work.title) || t("mobile.chat.inBackground");
  const text = pendingHere ? null : (view.question?.text ?? view.update);
  return { title, detail: text ? { text, asks: Boolean(view.question) } : null };
}

/** A heading in a message: two points over its words, on their line and one point more; on a page three, as a title. */
export const chatHeadingOf = (text: ChatText, page = false) => ({
  fontSize: text.fontSize + (page ? 3 : 2),
  lineHeight: text.lineHeight + 1,
});
/** What a request says quietly under its title (where it acts, the agent's why): 15 on 20 at the default, on a page 15 on 21. */
export const chatQuietOf = (text: ChatText, page = false) => ({
  fontSize: text.fontSize - (page ? 2 : 1),
  lineHeight: text.lineHeight - (page ? 5 : 3),
});
/** Code, inline or in its card: the mono face runs wide, so two points under the words (14 on 22 at the default). */
export const chatCodeOf = (text: ChatText) => ({
  fontSize: text.fontSize - 2,
  lineHeight: text.lineHeight - 1,
});
/**
 * A table's cell: its own variant's size moved by as many points as the step moves the words, so the default table
 * keeps its size and a larger step grows it with the words around it.
 */
export const chatCellOf = (cell: { fontSize?: number; lineHeight?: number }, text: ChatText) => {
  const by = text.fontSize - CHAT_TEXT.md.fontSize;
  return {
    fontSize: (cell.fontSize ?? text.fontSize) + by,
    lineHeight: (cell.lineHeight ?? text.lineHeight) + Math.round(by * 1.4),
  };
};

/**
 * Whether a message that mentions me is tinted in the amber: not a reminder, whose head ("For you") or tag already says
 * it, nor on a page, where nothing said stands on a plate and my own name in the words says it.
 */
export const tintsMention = (reminder: boolean, page: boolean) => !reminder && !page;

/** How far a mention's plate stands in from the screen's edges (`mentionPlateFrame`). */
export const MENTION_INSET = 6;

/**
 * Where a mention of me that no bubble says is painted, around its row: a plate `MENTION_INSET` in from the screen's
 * edges and half the `gap` around it over and under the row's words, which stay where they are (it reaches past the
 * row's own `block`). The gap is a turn's, or a part's when the row is grouped or a grouped row follows it, so the
 * plate never reaches into a neighbour. On a quote (or the line about a file's part) it starts at the row's top,
 * never over what is above it.
 */
export const mentionPlateFrame = (block: number, gap: number, onQuote: boolean) => {
  const past = block - gap / 2;
  return { left: MENTION_INSET, right: MENTION_INSET, top: onQuote ? 0 : past, bottom: past };
};

/**
 * A row in the list, `gap` under what shows above it. Its plate (a mention, a press) reaches past its content, and it
 * gives that room back, so the next row counts from what shows too.
 */
export const rowFrame = (block: number, gap: number) => ({
  paddingVertical: block,
  marginTop: gap - block,
  marginBottom: -block,
});

/** A standalone event shares the date divider's centre, with no column reserved for a speaker's avatar. */
export const eventRowFrame = (gap: number, kind: EventLineView["kind"] = "notice") => ({
  paddingHorizontal: space[4],
  // Two outlined cards need more separation than joined bubbles or unframed text.
  marginTop: kind === "notice" ? gap : Math.max(space[2], gap),
});

// ── Timeline ─────────────────────────────────────────────────────────────────

/** Top-level messages plus loaded thread replies (agents answer inside the thread of the message that called them). */
/**
 * The messages of older pages with their pin as the pins list says (`pins`, once loaded). Those pages live in the
 * screen's own state, which no cache update reaches: pinned from its menu, an older message kept "Fixar" there and no
 * mark. Rows whose pin is right stay the same objects, and so does the list when none changes.
 */
export function pinnedAsListed(older: Message[], pins: readonly { messageId: string }[] | undefined): Message[] {
  if (!pins) return older;
  const ids = new Set(pins.map((p) => p.messageId));
  let changed = false;
  const next = older.map((m) => {
    if (ids.has(m.id) === Boolean(m.pinned)) return m;
    changed = true;
    return { ...m, pinned: ids.has(m.id) };
  });
  return changed ? next : older;
}

/**
 * Messages oldest first (`byTime`, mine on their way last): the same array when they already are, as a conversation's
 * list always is (`mergeTimeline`), else a sorted copy. ISO times order as plain strings, so `<` sorts them, never the
 * locale's collation over every pair of a whole conversation at each message.
 */
export function inTimeOrder<T extends Pick<Message, "createdAt" | "id" | "local">>(list: T[]): T[] {
  for (let i = 1; i < list.length; i++) {
    if (byTime(list[i - 1] as T, list[i] as T) > 0) return [...list].sort(byTime);
  }
  return list;
}

/** What a map of the agents replying under messages says (`replyingUnder`), as one key: the same say, the same key. */
export const replyingKeyOf = (map: ReadonlyMap<string, readonly string[]>) =>
  [...map].map(([id, agents]) => `${id}:${agents.join(",")}`).join(" ");

export function mergeTimeline(topLevel: Message[], threads: (Message[] | undefined)[]): Message[] {
  const seen = new Map<string, Message>();
  for (const m of topLevel) seen.set(m.id, m);
  for (const list of threads) for (const m of list ?? []) seen.set(m.id, m);
  return inTimeOrder([...seen.values()]);
}

// ── Older pages ──────────────────────────────────────────────────────────────

/**
 * What a conversation holds besides its latest page: older pages read as the person scrolls up, or the page around a
 * message gone to, with the pages read above and under it.
 */
export interface Older {
  /** Oldest first, with nothing missing between the first and `to`. */
  rows: Message[];
  /** How far `rows` reach: the latest page joins them while it starts at or before this (`olderView`). */
  to?: string;
  /** The conversation's first message is among them, or is the latest page's: nothing above to read. */
  done: boolean;
  /** Counts the times `rows` were set anew: a page asked for before that is dropped when it lands. */
  epoch: number;
}

export const NO_OLDER: Older = { rows: [], done: false, epoch: 0 };

/** A read of older or newer rows, as it was asked: under which rows (`epoch`) and which latest page. */
export interface PageAsk {
  epoch: number;
  latest: readonly Message[] | undefined;
}

const later = (a: string | undefined, b: string | undefined) => (a === undefined || (b !== undefined && b > a) ? b : a);

/** Where a latest page starts: its first message the server wrote (not my copies on their way). */
export const latestStartOf = (latest: readonly Message[] | undefined) => latest?.find((m) => !m.local)?.createdAt;

/**
 * The rows as the list shows them with the latest page, decided against that page as it is now (a saved copy gives
 * way to the server's page; a page read whole, back after a while, starts later): up to its first message, joined to
 * it, while it starts within them; alone (`gap`) while it starts after them, newer pages coming as the person scrolls
 * down.
 */
export function olderView(older: Older, latestStart: string | undefined): { gap: boolean; above: Message[] } {
  const gap = older.to !== undefined && latestStart !== undefined && older.to < latestStart;
  if (gap || latestStart === undefined) return { gap, above: older.rows };
  return { gap, above: older.rows.filter((m) => m.createdAt < latestStart) };
}

/**
 * The latest page's messages kept with the rows it joins: they stay on screen when that page is replaced by one that
 * starts after them (a copy read again, a page read whole). Rows apart from it are left as they are, whether it starts
 * after them or ends before them (an old copy under the page around one of the newest messages): joined, the messages
 * between would be missing with nothing to say so.
 */
export function latestKept(older: Older, latest: readonly Message[] | undefined): Older {
  const kept = latest?.filter((m) => !m.local) ?? [];
  const start = kept[0]?.createdAt;
  const end = kept.at(-1)?.createdAt;
  const first = older.rows[0]?.createdAt;
  if (start === undefined || end === undefined) return older;
  if ((older.to !== undefined && older.to < start) || (first !== undefined && first > end)) return older;
  return { ...older, rows: mergeTimeline([...older.rows, ...kept], []), to: later(older.to, end) };
}

/**
 * The latest page replaced by one that starts later (read whole after a long message, a thread move or a while away):
 * rows joined to it keep what it showed, so the newest messages the person saw stay, joined to the new page. Only
 * messages never shown can leave the rows apart. With no rows there is nothing to join.
 */
export function latestReplaced(
  older: Older,
  was: readonly Message[] | undefined,
  now: readonly Message[] | undefined,
): Older {
  const from = latestStartOf(now);
  const wasFrom = latestStartOf(was);
  if (older.rows.length === 0 || from === undefined || wasFrom === undefined || from <= wasFrom) return older;
  return latestKept(older, was);
}

/**
 * Where scrolling up reads from: before the first row shown. Nothing while the conversation's start shows: reached, or
 * a latest page shorter than a page (`page`) alone, which is all there is or a saved copy's newest messages. The
 * server's full page reads on once it is in, so a copy's short page is never taken for the start.
 */
export function olderBefore(
  older: Older,
  above: readonly Message[],
  latest: readonly Message[] | undefined,
  page: number,
): string | undefined {
  if (older.done || (above.length === 0 && (latest?.length ?? 0) < page)) return undefined;
  return (above[0] ?? latest?.[0])?.createdAt;
}

/** The page around a message: whole, in place of the rows there were. */
export const aroundLanded = (older: Older, page: Message[], latest: readonly Message[] | undefined): Older =>
  latestKept({ rows: page, to: page.at(-1)?.createdAt, done: false, epoch: older.epoch + 1 }, latest);

/** An older page landed; `done`: it was the conversation's first. */
export function olderLanded(older: Older, page: Message[], ask: PageAsk, done: boolean): Older {
  if (ask.epoch !== older.epoch) return older;
  // Asked with nothing above the latest page, it reaches that page's first message.
  const to = older.to ?? latestStartOf(ask.latest);
  return latestKept({ ...older, rows: mergeTimeline([...page, ...older.rows], []), to, done }, ask.latest);
}

/** A newer page landed under rows apart from the latest page. */
export function newerLanded(older: Older, page: Message[], ask: PageAsk): Older {
  if (ask.epoch !== older.epoch) return older;
  const rows = mergeTimeline([...older.rows, ...page], []);
  return latestKept({ ...older, rows, to: later(older.to, page.at(-1)?.createdAt) }, ask.latest);
}

/** Back to the latest page alone (the round button while apart). */
export const latestOnly = (older: Older): Older => ({ ...NO_OLDER, epoch: older.epoch + 1 });

export const GROUP_WINDOW_MS = 5 * 60_000;

/** Same author again within 5 minutes, nothing special in between: the row drops its name and avatar. */
export function groupsWith(prev: Pick<Message, "author" | "createdAt" | "meta"> | null | undefined, m: Message) {
  if (!prev) return false;
  return groupsAcross(prev, m, Date.parse(m.createdAt) - Date.parse(prev.createdAt));
}

/** The same speaker can keep the byline while the app or person behind the message stays the same. */
function groupsAcross(prev: Pick<Message, "author" | "meta">, m: Message, gap: number) {
  return (
    prev.author.type === m.author.type &&
    prev.author.id === m.author.id &&
    gap >= 0 &&
    gap < GROUP_WINDOW_MS &&
    sameByline(prev.meta, m.meta)
  );
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/**
 * Where the messages hold no time (`pausesSaid`), how long a pause is before the next one gets a line saying when
 * ("Today 15:35"): long enough that an agent's usual task doesn't split a question from its answer.
 */
export const PAUSE_MS = 15 * 60_000;

export type ChatRow =
  /** A day's line; `at`: with the time too (each day's first message and each after a pause, in bubbles). */
  | { kind: "day"; key: string; iso: string; at?: true }
  | {
      kind: "message";
      key: string;
      message: Message;
      /** When it stands in the conversation (`placedAt`), where that isn't its own time. */
      placed?: string;
      grouped: boolean;
      /** The next row groups under this one (with `grouped`, its place in the run: `runPosition`). */
      continued?: boolean;
      /** The message it groups under (what hangs under that one ends the run: `runAround`). */
      above?: Message;
      /** A consulted agent's words no message of its asker quotes: its question's pair row in their place. */
      standIn?: RunConsultation;
      /** The works its run handed over whose cards it draws (`placeConsults`). */
      works?: readonly WorkView[];
      /** Its run's questions drawn elsewhere here, space-joined: its pair row leaves them out. */
      elsewhere?: string;
      /** Its tasks (`meta.tasks`) a hand-off card here follows, space-joined: no chip says them again. */
      linedTasks?: string;
      answeredChoiceId?: string;
      /** The exchanges right above that its first hand-off card stands for (`ConsultPlaces.earlier`). */
      before?: readonly ConsultPairItem[];
      /** Talk rows right before it folded into its one line ("Theo and Iris ⇄ Atlas"): every one it stands for. */
      talk?: TalkNotice[];
      /**
       * On a page, its place among one routine's reports of the day (`stackReports`): the earlier ones are a line each
       * under the first one's head, the latest is whole under them.
       */
      stack?: "first" | "line" | "last";
      /** On the first of them: when the latest was said (ISO). */
      headTime?: string;
    };

/** The line that says a conversation picked up after a pause, never the one that opens a day (`buildRows`). */
export const isPauseRow = (r: { kind: string; key: string }) => r.kind === "day" && r.key.startsWith(PAUSE_KEY);
const PAUSE_KEY = "at-";

/** A row's key: an optimistic message keeps it when the server copy (same `clientId`) replaces it. */
export const messageKey = (m: Pick<Message, "id" | "clientId">) => (m.clientId ? `c:${m.clientId}` : m.id);

/**
 * Where the conversation says when it picks up after a pause ("Today 15:35"), as each of its days does: the looks whose
 * messages hold no time of their own (bubbles, compact, and a page with nobody to name, a DM's). A page that names its
 * speakers says each turn's time beside the name. In every look a pull to the left shows each message's own.
 */
export const pausesSaid = (look: { style: ChatStyle; names: boolean }) => !isPage(look.style) || !look.names;

/** A request is its speaker's message, under the same name. Compact gives each request a header of its own. */
export function standsAlone(m: Message, style: ChatStyle = "left") {
  const meta = m.meta ?? {};
  return Boolean(
    (style === "compact" && (meta.approvalId || questionOf(meta) || secretRequestOf(meta))) ||
      meta.missionPlan ||
      meta.missionReview ||
      meta.missionDecision ||
      meta.missionSetup ||
      meta.missionStart ||
      meta.missionLink ||
      (meta.codingUpdate && codingUpdateLabel(m) !== null) ||
      meta.threadStart ||
      meta.issueWork ||
      meta.issueTaken ||
      consultationsOf(meta).length > 0 ||
      routineReplyOf(m) ||
      isEventLine(meta),
  );
}

/**
 * Day dividers and messages, oldest first (the list draws them newest at the bottom). What a routine
 * found, told by its agent, stands alone with its own header; the report it answers folds into it, and a
 * routine's call written as its creator is left out, like the web's `buildTimeline`. The sticker or GIF an agent
 * adds right after its own reply (ADR 0091) always groups under that reply, whatever the reply carries.
 * Where the messages hold no time (`times`, `pausesSaid`), each day's line says the time too, and a message after a
 * pause (`PAUSE_MS`) gets a line of its own ("Today 15:35").
 */
export function buildRows(
  messages: Message[],
  hidden: (m: Message) => boolean = () => false,
  style: ChatStyle = "left",
  times = !isPage(style),
): ChatRow[] {
  const rows: ChatRow[] = [];
  let lastDay = "";
  let lastAt = "";
  let lastAlone = false;
  let prev: Message | null = null;
  const answered = answeredNotices(messages);
  // A return's line (the dock holds it), a mention its message's own line explains.
  const settled = settledNotices(messages);
  for (const m of inTimeOrder(messages)) {
    if (
      hidden(m) ||
      settled.has(m.id) ||
      isRoutineCall(m) ||
      isAnsweredNotice(m, answered) ||
      isAgentOnlyNotice(m.meta)
    )
      continue;
    const at = placedAt(m, lastAt);
    const day = dayKey(new Date(at));
    const gap = Date.parse(at) - Date.parse(lastAt);
    if (day !== lastDay) {
      rows.push({ kind: "day", key: `day-${day}`, iso: at, ...(times && { at: true as const }) });
      lastDay = day;
      prev = null;
    } else if (times && gap >= PAUSE_MS) {
      rows.push({ kind: "day", key: `${PAUSE_KEY}${messageKey(m)}`, iso: at, at: true });
      prev = null;
    }
    // A fast reply while its task works keeps its header ("enquanto trabalha"), and a reply to a message starts its
    // own block under its quote, as on the web.
    const alone = standsAlone(m, style);
    const grouped =
      !replyOf(m.meta) &&
      (continuesReply(prev, m) ||
        (prev !== null && !alone && !lastAlone && !isTalkerReply(m.meta) && groupsAcross(prev, m, gap)));
    const last = rows.at(-1);
    if (m.meta?.choiceReply && last?.kind === "message") {
      const id = choiceAnsweredBelow(last.message, m);
      if (id) last.answeredChoiceId = id;
    }
    const above = grouped && last?.kind === "message" ? last : undefined;
    if (above) above.continued = true;
    rows.push({
      kind: "message",
      key: messageKey(m),
      message: m,
      grouped,
      ...(at !== m.createdAt && { placed: at }),
      ...(above && { above: above.message }),
    });
    lastAt = at;
    lastAlone = alone;
    prev = m;
  }
  return rows;
}

/** The same fields holding the same values (each by reference). */
function shallowSame(a: object, b: object): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) {
    const value = (a as Record<string, unknown>)[k];
    if (value !== (b as Record<string, unknown>)[k] || (value === undefined && !Object.hasOwn(b, k))) return false;
  }
  return true;
}

/**
 * `next` with each row that holds the same as the row under its key in `prev` swapped for that very row, and `prev`
 * itself when every row is: a list that compares its items by reference (Legend List) redraws only the rows that
 * changed, not every row each time the conversation's rows are rebuilt (a message arriving, an agent's run event).
 */
export function keepSameRows<T extends { key: string }>(prev: readonly T[], next: readonly T[]): readonly T[] {
  if (prev.length === 0 || prev === next) return next;
  // A live update or an append leaves the common prefix in place. Only a moved row needs an index by key.
  let byKey: Map<string, T> | undefined;
  let changed = prev.length !== next.length;
  const out = next.map((r, i) => {
    const here = prev[i];
    if (here && here.key !== r.key && !byKey) {
      byKey = new Map();
      for (const row of prev) byKey.set(row.key, row);
    }
    const was = here?.key === r.key ? here : byKey?.get(r.key);
    const kept = was !== undefined && shallowSame(was, r) ? was : r;
    if (kept !== prev[i]) changed = true;
    return kept;
  });
  return changed ? out : prev;
}

/** `prev` when `next` holds the same items in the same order (each by reference), else `next`: memos over it keep. */
export function sameItems<T>(prev: readonly T[], next: readonly T[]): readonly T[] {
  return prev.length === next.length && next.every((x, i) => x === prev[i]) ? prev : next;
}

// ── Automatic lines ──────────────────────────────────────────────────────────

/**
 * One quiet line instead of a voice (the web's `ChatNotices`): what reached an agent's conversation, as the shared
 * `noticeView` words it ("Rotina «X» entregou um relatório" while nobody answered it yet, "Infra respondeu"), with
 * what "Show" opens. A talker reply is never one: it shows as the agent's message (`noticeOf` leaves it out).
 */
export interface EventLineView extends NoticeView {
  /** A lone GitHub disclosure sits beside its summary. A reply request has a row of buttons. */
  kind: "notice" | "summary" | "card";
  icon: "clock" | "agent" | "chat" | "check" | "bell" | "info" | "github";
}

const NOTICE_ICON: Record<string, EventLineView["icon"]> = {
  github_event: "github",
  github_check: "github",
  routine_handoff: "clock",
  consult_reply: "agent",
  agent_note: "chat",
  wait_result: "check",
  wake_skipped: "info",
};

export function eventLineOf(
  m: Pick<Message, "body" | "meta">,
  names: Parameters<typeof noticeView>[1],
): EventLineView | null {
  const view = noticeView(m, names);
  if (!view) return null;
  const icon = NOTICE_ICON[noticeOf(m.meta)?.kind ?? ""] ?? "bell";
  const kind = icon !== "github" ? "notice" : view.answer ? "card" : view.detail ? "summary" : "notice";
  return { ...view, kind, icon };
}

// ── What a message carries ───────────────────────────────────────────────────

const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown) => (typeof v === "string" ? v : "");

export const approvalIdOf = (meta: Message["meta"]) => str(meta?.approvalId) || null;

const STATUSES = new Set(["answered", "expired", "failed"]);

/** `meta.consulted`: the agents it asked before answering (bad entries left out). */
export function consultationsOf(meta: Message["meta"]): MessageConsultation[] {
  const list = meta?.consulted;
  if (!Array.isArray(list)) return [];
  return list.flatMap((v): MessageConsultation[] => {
    const o = obj(v);
    if (!o || !str(o.agentId)) return [];
    const raw = str(o.status);
    const status = (STATUSES.has(raw) ? raw : "failed") as MessageConsultation["status"];
    const answer = status === "answered" && str(o.answer).trim() ? str(o.answer) : null;
    return [
      {
        agentId: str(o.agentId),
        consultationId: str(o.consultationId) || `${str(o.agentId)}:${status}`,
        status: status === "answered" && !answer ? "failed" : status,
        question: str(o.question),
        answer,
      },
    ];
  });
}

/** `meta.missionReview` / `missionDecision` / `missionDelivery`: the card's id and mission. */
export function missionCardRef(
  meta: Message["meta"],
  key: "missionDecision" | "missionReview" | "missionDelivery",
): { id: string; missionId: string } | null {
  const p = obj(meta?.[key]);
  return p && str(p.id) && str(p.missionId) ? { id: str(p.id), missionId: str(p.missionId) } : null;
}

/** `meta.missionPlan`: the plan card (Começar / Mudar algo). */
export function missionPlanOf(meta: Message["meta"]): { missionId: string; title: string; goal: string } | null {
  const p = obj(meta?.missionPlan);
  return p && str(p.missionId) ? { missionId: str(p.missionId), title: str(p.title), goal: str(p.goal) } : null;
}

/** `meta.missionLink`: the mission an agent's reply proposed, whose thread lives elsewhere. */
export function missionLinkOf(meta: Message["meta"]): { missionId: string; threadId: string } | null {
  const p = obj(meta?.missionLink);
  return p && str(p.missionId) && str(p.threadId) ? { missionId: str(p.missionId), threadId: str(p.threadId) } : null;
}

/** `meta.work`: how many tools the run used (its saved tool block shows only when it used some). */
export function workStepsOf(meta: Message["meta"]): number | null {
  const w = obj(meta?.work);
  return w && typeof w.steps === "number" && w.steps > 0 ? w.steps : null;
}

/** `meta.artifacts`: the files on a message. */
export function artifactsOf(meta: Message["meta"]): {
  id: string;
  title: string;
  deleted: boolean;
  name?: string;
  contentType?: string;
  size?: number;
  width?: number;
  height?: number;
}[] {
  const list = meta?.artifacts;
  if (!Array.isArray(list)) return [];
  return list.flatMap((r) => {
    const o = obj(r);
    if (!o || !str(o.id)) return [];
    return [
      {
        // No version: a file in a message is the file as it is now (older ones open from Versões).
        id: str(o.id),
        title: str(o.title) || str(o.name),
        deleted: o.deleted === true,
        ...(str(o.name) ? { name: str(o.name) } : {}),
        ...(str(o.contentType) ? { contentType: str(o.contentType) } : {}),
        ...(typeof o.size === "number" ? { size: o.size } : {}),
        // A picture's size (when the server read it): its box has its shape before it loads.
        ...(typeof o.width === "number" && typeof o.height === "number" ? { width: o.width, height: o.height } : {}),
      },
    ];
  });
}

/** `meta.question`: an agent's question (`ask_user`), with its choices and, once answered, the answer. */
export function questionOf(meta: Message["meta"]): AgentQuestion | null {
  const q = obj(meta?.question);
  if (!q || !str(q.id) || !str(q.text) || !str(q.agentId)) return null;
  const choices = Array.isArray(q.choices) ? q.choices.filter((c): c is string => typeof c === "string" && !!c) : [];
  const shared = obj(q.sharedLocation);
  return {
    id: str(q.id),
    agentId: str(q.agentId),
    channelId: str(q.channelId),
    threadId: str(q.threadId) || null,
    messageId: str(q.messageId) || null,
    text: str(q.text),
    choices: choices.length > 0 ? choices : null,
    status: q.status === "answered" ? "answered" : "open",
    answer: str(q.answer) || null,
    answeredByUserId: str(q.answeredByUserId) || null,
    answeredAt: str(q.answeredAt) || null,
    ...(str(q.requestedForUserId) ? { requestedForUserId: str(q.requestedForUserId) } : {}),
    ...(q.withdrawn === true ? { withdrawn: true as const } : {}),
    ...(q.dismissed === true ? { dismissed: true as const } : {}),
    // A request for the person's location (`ask_location`): Share and Decline on its card, never choices.
    ...(q.kind === "location" ? { kind: "location" as const } : {}),
    ...(shared
      ? { sharedLocation: { address: str(shared.address) || null, approximate: shared.approximate === true } }
      : {}),
  };
}

/**
 * An Open card or a rule card says it all itself, as on the web (an Open card with no line of its own leads with its
 * message's words): its message's text is the fallback for pushes.
 */
function cardSaysItAll(meta: Message["meta"]): boolean {
  const card = actionCardOf(meta);
  return card?.kind === "agent_package" || card?.kind === "open_page" || card?.kind === "rule_choice";
}

/** A card posted while the agent works never keeps the run's tools. It stands alone only without words or media. */
export function postedCardLayout(
  cards: Partial<Record<"actionCard" | "approvalId" | "question" | "secret" | "handoff" | "coding", unknown>>,
  body: string,
  hasMedia: boolean,
) {
  const posted = Boolean(
    cards.actionCard || cards.approvalId || cards.question || cards.secret || cards.handoff || cards.coding,
  );
  return { keepTurn: !posted, cardRow: posted && !body && !hasMedia };
}

/** A message the person never needs to read as text (the card says it all; a question's card repeats it). */
export const hidesBody = (m: Message) =>
  Boolean(
    approvalIdOf(m.meta) ||
      (codingLaunchOf(m) && !codingAcknowledged(m)) ||
      cardSaysItAll(m.meta) ||
      secretRequestOf(m.meta) ||
      agentProposalOf(m.meta) ||
      costlyProposalOf(m.meta) ||
      usagePauseCardOf(m.meta) ||
      m.meta?.missionStart ||
      m.meta?.threadStart ||
      m.meta?.issueWork ||
      m.meta?.browserHandoff ||
      m.meta?.missionSetup ||
      // A voice message shows only what was typed beside it as text; its words are the player's.
      (voiceOf(m.meta) && !voiceOf(m.meta)?.text) ||
      questionOf(m.meta)?.text.trim() === m.body.trim(),
  );

// ── Live work ────────────────────────────────────────────────────────────────

/**
 * Who shows in the working line, as on the web's bar (`barEntries`): agents
 * asking another agent, then agents at work, one entry per agent even when it
 * has two runs (a provisional "thinking" row and the real run, or two tasks at
 * once), then the people typing or recording a voice message.
 */
export function workingEntries(
  runs: LiveRun[],
  consults: LiveConsult[],
  agentName: (id: string) => string,
  typing: TypingWho[] = [],
  personName: (id: string) => string | undefined = () => undefined,
): ActivityEntry[] {
  return barEntries(runs, typing, agentName, personName, consults);
}

/**
 * Still working (thinking, queued, running a tool or writing): what "Parar" stops, right away, also while
 * the words arrive. A guessed "pensando…" has no run to stop yet.
 */
export const stoppableInLine = (runs: LiveRun[]) =>
  runs.filter((r) => !r.provisional && (r.status === "thinking" || r.status === "queued" || r.status === "running"));

/**
 * What the line above the composer stops with its own "Parar" (the working line, or the requests' line while it
 * takes its place): the runs I may stop of the one agent at work here. With several, the line can't say whose (the
 * box's own stop stops them all).
 */
export function lineStops(entries: ActivityEntry[], runs: LiveRun[], canStop: (run: LiveRun) => boolean): LiveRun[] {
  const agents = entries.filter((e) => e.type === "agent");
  const solo = agents.length === 1 ? agents[0] : undefined;
  return solo ? stoppableInLine(runs).filter((r) => r.agentId === solo.id && canStop(r)) : [];
}

/**
 * The one agent the working line speaks for: its run, for its step, its time and its stop. None with several agents
 * (a question it asks keeps its phrase in the line).
 */
export function awayRun(entries: ActivityEntry[], runs: LiveRun[]): LiveRun | undefined {
  const agents = entries.filter((e) => e.type === "agent");
  const solo = agents.length === 1 ? agents[0] : undefined;
  return solo ? runs.find((r) => r.agentId === solo.id) : undefined;
}

/**
 * Who may press "Parar" (the web's `useStopRun`): admins, the agent's owner (or one who holds the role that answers
 * for it: `owns`, ADR 0085, addendum of 2026-11-21), or the person whose message started the run. The server checks it
 * again.
 */
export function mayStopRun(
  run: Pick<LiveRun, "agentId" | "threadId" | "triggerMessageId">,
  who: {
    meId: string | null;
    manageAgents: boolean;
    agentOwnerId: string | null | undefined;
    owns?: boolean;
    messages: Message[];
  },
): boolean {
  if (who.manageAgents) return true;
  if (!who.meId) return false;
  if (who.owns || who.agentOwnerId === who.meId) return true;
  const rootId = run.triggerMessageId ?? run.threadId;
  const root = who.messages.find((m) => m.id === rootId);
  return root?.author.type === "person" && root.author.id === who.meId;
}

/** A continuation on any device retires the recovery row. Without permission to continue, help for a failure stays. */
export function recoveryActions(stop: {
  limit?: "failed";
  by: string | null;
  may: boolean;
  continued: string | null;
  busy: boolean;
  movedOn: boolean;
}) {
  if (stop.continued) return null;
  // A system stop cannot resume. Keep the spinner while a request is in flight.
  return { showContinue: stop.busy || (Boolean(stop.limit || stop.by) && stop.may && !stop.movedOn) };
}

/** Names in a sentence: in ink, or with the agent's face (shared with the web's `WorkingLine`). */
export const markName = markInk;

/**
 * Whether a return's words fit whole beside its sentence on the dock's line (widths in points, as laid out): they show
 * whole or not at all, never cut.
 */
export const aboutFits = (room: number, sentence: number, about: number) =>
  room > 0 && sentence > 0 && about > 0 && sentence + about <= room + 0.5;

/** A marked sentence split into plain and bold (name) pieces; a faced name carries its agent's id. */
export const markedParts = markedPieces;

/** How wide the working line's pieces that can end in "…" drew their text (`onTextLayout`). */
export interface LineDrawn {
  agents?: number;
  typers?: number;
  recorders?: number;
}

/** A piece only narrows: kept to what it drew, it can't draw wider, and a narrower room cuts it again. */
export const narrowDrawn = (drawn: LineDrawn, part: keyof LineDrawn, width: number): LineDrawn =>
  (drawn[part] ?? Number.POSITIVE_INFINITY) <= width ? drawn : { ...drawn, [part]: width };

/** Narrower than this, the agents' words cut short are a sliver ("A", "Th…"). */
export const AGENT_WORDS_MIN = 40;

/**
 * The widths the working line's pieces keep (whole points) while someone types or records: iOS keeps a cut text's
 * whole box, a gap before what follows, so each keeps to what it drew and the next piece comes right after its "…".
 * `agents: null` drops the agents' words, their " · " with them, when they'd be a sliver: who types keeps the room,
 * as on the web. Alone, the agents' words keep the line as it is (nothing follows them).
 */
export function lineFit(
  drawn: LineDrawn,
  someoneTypes: boolean,
): { agents?: number | null; typers?: number; recorders?: number } {
  if (!someoneTypes) return {};
  const whole = (width?: number) => (width === undefined ? undefined : Math.ceil(width));
  const sliver = drawn.agents !== undefined && drawn.agents < AGENT_WORDS_MIN;
  return {
    agents: sliver ? null : whole(drawn.agents),
    typers: whole(drawn.typers),
    recorders: whole(drawn.recorders),
  };
}

/** The working line's words in the pieces that give way in turn (`barWords`). */
export type LineWords = ReturnType<typeof barWords>;

/** How long the working line's phrase takes to turn (the web's `.ac-turn`). */
export const PHRASE_FADE_MS = 420;

/**
 * The working line's phrase as it turns, as on the web (TurnText): the one shown and the one leaving, the only two
 * drawn. `n` counts the turns: the phrase shown is the `n`th, the one leaving the one before it.
 */
export interface PhraseTurn {
  now: LineWords;
  was: LineWords | null;
  n: number;
  /** When the phrase shown came. */
  since: number;
}

/**
 * The phrase once the line's words are `words`, at `at`: new words turn it, the phrase shown leaving as they come in.
 * A phrase stays a whole crossfade first, so it has come all the way in before it leaves (it never flashes back to
 * full on its way out) and the one before it has gone; until then `wait` says how long, and the newest words come
 * when it ends (any in between never show).
 */
export function turnPhrase(shown: PhraseTurn, words: LineWords, at: number): { shown: PhraseTurn; wait: number } {
  if (words.join("") === shown.now.join("")) return { shown, wait: 0 };
  const wait = shown.since + PHRASE_FADE_MS - at;
  if (wait > 0) return { shown, wait };
  return { shown: { now: words, was: shown.now, n: shown.n + 1, since: at }, wait: 0 };
}

/**
 * The phrase still leaving at `at`: none under Reduce Motion, and none once its crossfade is over. A phrase that left
 * while Reduce Motion was on, or long ago, must not mount again when Reduce Motion is turned off: it would start whole,
 * over the phrase shown.
 */
export const leavingWords = (shown: PhraseTurn, reduced: boolean, at: number): LineWords | null =>
  !reduced && shown.was && at - shown.since < PHRASE_FADE_MS ? shown.was : null;

// ── Reactions ────────────────────────────────────────────────────────────────

/** The quick row in the long-press sheet. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "🙌", "👀"] as const;

/** `+1` / `-1` are stored by name (feedback to the agent); the pills show the emoji. */
const NAMED: Record<string, string> = { "+1": "👍", "-1": "👎" };
export const reactionEmoji = (reaction: string) => NAMED[reaction] ?? reaction;

/** What to send for an emoji: 👍 and 👎 go by name. */
export const reactionName = (emoji: string) => Object.entries(NAMED).find(([, e]) => e === emoji)?.[0] ?? emoji;

export interface ReactionPill {
  reaction: string;
  emoji: string;
  /** People who reacted (the count on the pill). */
  people: number;
  /** Agents who reacted (their faces on the pill). */
  agentIds: string[];
  mine: boolean;
}

/** People's pills show a count (mine outlined); an agent's reaction shows its face. */
export function reactionPills(reactions: ReactionCount[] | undefined, meId: string | null): ReactionPill[] {
  return (reactions ?? [])
    .map((r) => ({
      reaction: r.reaction,
      emoji: reactionEmoji(r.reaction),
      people: r.userIds.length,
      agentIds: r.agentIds ?? [],
      mine: meId ? r.userIds.includes(meId) : false,
    }))
    .filter((p) => p.people > 0 || p.agentIds.length > 0);
}

/** The theme's ink by default. The two color choices follow the DM's agent or the workspace's sky. */
export function bubbleFill(
  color: AgentColorName,
  tone: ChatTone,
  colors: Pick<AppColors, "action" | "bg">,
  dark: boolean,
) {
  if (tone === "ink") return colors.action;
  const deep = gradientOf(color)[1];
  return tone === "strong" ? mixHex(deep, "#000000", 0.18) : mixHex(colors.bg, deep, dark ? 0.3 : 0.2);
}

/** A neutral bubble flips with the theme. A deep color always needs light words. */
export const bubbleInk = (tone: ChatTone, colors: Pick<AppColors, "onAction">) =>
  tone === "ink" ? colors.onAction : tone === "strong" ? "#ffffff" : undefined;

/**
 * An address's pill in a message's words (a known service's, any other site's: `LinkPillText`). Off a bubble, on the
 * sunken plate. On a bubble no plate, where its gray made a third gray on the bubble's (ADR 0259): its words take a
 * link's underline in its place, so it still reads as a link. Over a solid bubble of mine (`ink`, the bubble's words'
 * color) its words and icons take that color, as a mention's and code's do, and its underline that color at half, as
 * the web's: the page's ink vanished there.
 */
export function pillLook(
  bubbles: boolean,
  colors: Pick<AppColors, "ink" | "muted" | "faint" | "sunken">,
  ink?: string,
) {
  const line = ink ? `${ink}80` : colors.faint;
  return {
    pill: { backgroundColor: bubbles ? "transparent" : colors.sunken, color: ink ?? colors.ink },
    words: bubbles ? { textDecorationLine: "underline" as const, textDecorationColor: line } : null,
    icon: ink ?? colors.muted,
  };
}

/**
 * A message's, a file's or an id's pill in a message's words: the page's ink on the sunken plate, and over a solid
 * bubble of mine (`ink`) the bubble's words' color on a plate of it, as a mention's (the web's `.channel-ref` there).
 */
export const refLook = (colors: Pick<AppColors, "ink" | "sunken">, ink?: string) =>
  ink ? { backgroundColor: `${ink}26`, color: ink } : { backgroundColor: colors.sunken, color: colors.ink };

/** A DM names the person or agent in the header. A second agent helping there needs its own byline. */
export const showBubbleAuthor = (names: boolean, helping: boolean) => names || helping;

/** A flat, opaque surface, including over wallpaper and behind clipped words. */
export const incomingFill = (colors: Pick<AppColors, "raised2" | "sunken">, scheme: Scheme, wallpaper?: boolean) =>
  wallpaper ? WALLPAPER_LIFT[scheme] : scheme === "dark" ? colors.raised2 : colors.sunken;

/**
 * Where a card stands, for its material (`cardMaterial`): in a message of a conversation of bubbles, in a message of
 * the looks without bubbles (a page, Compact), or away from a message (a mission's screen, the inbox).
 */
export type CardPlace = "bubbles" | "lines" | "away";

/**
 * The material of a card (ADR 0259, addenda of 2026-12-14 and 2026-12-22). In a conversation of bubbles, the bubbles'
 * own: someone else's bubble's gray with no line, so the words, a file, a request and the work of one turn read as one
 * stack of the same frames, what sits inside it (a detail, an option, a field, a file's tile) a well of the page's
 * color. On a page the card is the one frame there is: a quiet tone a step off the page, no line around it, what it
 * holds a step further (the page's white in light, a lighter plate in dark). Away from a message (a mission's screen,
 * the inbox) the app's raised card with its line, its wells the sunken gray.
 */
export function cardMaterial(
  place: CardPlace,
  colors: Pick<AppColors, "bg" | "raised" | "raised2" | "sunken" | "plate">,
  scheme: Scheme,
  wallpaper?: boolean,
): { fill: string; well: string; line: boolean } {
  if (place === "bubbles") return { fill: incomingFill(colors, scheme, wallpaper), well: colors.bg, line: false };
  if (place === "lines")
    return scheme === "dark"
      ? { fill: colors.raised, well: colors.plate, line: false }
      : { fill: colors.sunken, well: colors.bg, line: false };
  return { fill: colors.raised, well: colors.sunken, line: true };
}

/**
 * What a request's second button, its options and its field stand on (ADR 0273, addendum of 2026-12-14, the second
 * round): in a message, whose card is a quiet gray, a key, white and lifted a step off it in light (a lighter plate in
 * dark, where no shadow reads), the web's `--msg-key`; away from a message, on a white card, the plate's gray, flat.
 * Android's lift keeps its shadow and drops the ring, as its elevations do.
 */
export function askKey(
  place: CardPlace,
  colors: Pick<AppColors, "msgKey" | "plate">,
  scheme: Scheme,
  os: "ios" | "android" = "ios",
): { fill: string; lift: string | null } {
  if (place === "away") return { fill: colors.plate, lift: null };
  if (scheme === "dark") return { fill: colors.msgKey, lift: null };
  return { fill: colors.msgKey, lift: os === "android" ? KEY_SHADOW : `${KEY_SHADOW}, ${KEY_RING}` };
}

/** A key's lift on the bubble's gray in light: a soft shadow under it and, on iOS, the hairline ring of its edge. */
const KEY_SHADOW = "0px 1px 2px 0px rgba(0, 0, 0, 0.08)";
const KEY_RING = "0px 0px 0px 0.5px rgba(60, 60, 67, 0.12)";

/**
 * The kinds where an agent asks a person for something: with no heading of its own (a question, the browser it needs
 * you in), its words are what it asks, the card's title. The others (a proposal, a new agent, a team, a first task)
 * offer a change: their kind is the title and the agent's words are said under it.
 */
const ASKING: ReadonlySet<AskKind> = new Set<AskKind>([
  "approval",
  "secret",
  "question",
  "location",
  "browser",
  "desktop",
  "code",
]);

/**
 * What titles a request's card in a conversation (ADR 0273, addendum of 2026-12-14, the second round), its one strong
 * line with no mark before it: what it asks for (`heading`: an action, a secret's label), else the agent's own words
 * when they are what it asks (a question), else the kind's words ("Change proposal"), nothing for a card whose words
 * already say what happened (`headless`).
 */
export function askTitleOf(card: {
  kind: AskKind;
  heading: boolean;
  lead: string;
  headless: boolean;
}): "heading" | "lead" | "kind" | null {
  if (card.heading) return "heading";
  if (ASKING.has(card.kind) && card.lead) return "lead";
  return card.headless ? null : "kind";
}

/** Answered in a conversation, a card with a receipt shows only it until opened; in the dock or a sheet it stays whole. */
export function foldsToReceipt(receipt: unknown, answer: unknown, inRow: boolean) {
  return Boolean(receipt && answer && inRow);
}

/** Keep the complete reason with an approval's decision, even when its sheet can show more. */
export function askReasonLines(kind: AskKind, ended: boolean, inRow: boolean, hasDetails: boolean) {
  if (kind === "approval" && !ended) return undefined;
  if (!inRow) return 1;
  return hasDetails ? 3 : undefined;
}

/** A shared card can offer the decision without saying the agent asked me personally. */
export function approvalAsksMe(approval: Pick<Approval, "canDecide">, neutral = false) {
  return approval.canDecide && !neutral;
}

/** Other approvers belong on their own line. A decision or my own actions already say whose turn it is. */
export function askWaitingLine(waitsFor: string | null, ended: boolean) {
  return !ended && waitsFor && waitsFor !== "you" ? capitalize(waitsFor) : null;
}

/** An offscreen card here scrolls into view. Its spoken action matches the one on the button. */
export function awayAskNotice(t: TFunction, { ask, more, workTitle }: AwayAsk, name: string) {
  const title = ask.kind === "question" && workTitle;
  const parts = title
    ? [
        { bold: true, text: name },
        { bold: false, text: ` · ${title}` },
      ]
    : markedParts(
        t(`ask.bar.${ask.kind}`, {
          name: markName(name),
          what: ask.what.replace(/\s+/g, " ").trim(),
          interpolation: { escapeValue: false },
        }).replace(/<\/?b>/g, ""),
      );
  const action = title ? t("work.viewQuestion") : t("ask.bar.see");
  const words = parts.map((part) => part.text).join("");
  return { parts, action, label: `${more > 0 ? `${words}, ${t("ask.bar.more", { count: more })}` : words}. ${action}` };
}

/**
 * A request in another conversation is a shortcut below the working line. Its destination is known before its
 * title loads. Show the origin beside the short title and keep the full question in the accessible name.
 */
export function waitingNotice(
  t: TFunction,
  item: ConversationWait,
  count: number,
  origin: string,
  nameOf: (id: string) => string | undefined,
) {
  const bar = waitingBarOf(item);
  const agent = bar && nameOf(bar.agentId);
  const name = agent ?? t("channel.unknownAgent");
  const elsewhere = Boolean(item.fromThread) || item.fromChannel !== undefined;
  const title = !bar
    ? t("ask.bar.here", { count })
    : elsewhere && bar.kind === "question"
      ? t("question.group", { agent: name })
      : t(`ask.bar.${bar.kind}`, { name, interpolation: { escapeValue: false } }).replace(/<\/?b>/g, "");
  const words = [title, bar?.what].filter(Boolean).join(" · ");
  const action = item.fromThread ? t("threads.open") : t("ask.bar.see");
  const label = [words, origin, action].filter(Boolean).join(" · ");
  if (elsewhere) return { kind: "link", icon: item.fromThread ? "reply" : "chat", title, label } as const;
  return { kind: "local", avatar: agent ? bar.agentId : null, title: words, label } as const;
}

/**
 * Where a done reply's work says itself in its row (ADR 0273, addendum of 2026-12-14, the second round), as the web's
 * `WorkPlace`: on the name's line, right after the name in Bolhas (`"name"`, where the time shows only on a pull) and
 * after the time on a page (`"time"`); a line of its own where that line would be, before the words, in a row with
 * none (`"line"`: a grouped row, a DM); after the words and their cards in Compact, whose name's line holds the words
 * (`"after"`). Opened, its lines are a card under that line: before the words, after them in Compact.
 */
export function workPlaceOf(style: ChatStyle, nameLine: boolean): "name" | "time" | "line" | "after" {
  if (style === "compact") return "after";
  if (!nameLine) return "line";
  return style === "bubbles" ? "name" : "time";
}

const NAME_INK_CACHE = new Map<string, string>();

/**
 * A name's color in the bubbles: the deep end on a light page, the bright end on a dark one, each a step toward the
 * ink because amber, teal and an agent's own lighter colors are under AA on the bubble.
 */
export const nameInk = (color: AgentColorName, dark: boolean) => {
  const key = `${color}|${dark ? 1 : 0}`;
  const hit = NAME_INK_CACHE.get(key);
  if (hit !== undefined) return hit;
  const [top, deep] = gradientOf(color);
  const value = dark ? mixHex(top, "#ffffff", 0.15) : mixHex(deep, "#000000", 0.35);
  NAME_INK_CACHE.set(key, value);
  return value;
};

/** What my row shows under its bubble (`MessageRow`'s foot, files and cards): it ends a run's look (`runAround`). */
export const hangsUnder = (
  m: Message,
  thread: boolean,
  reactions: ReactionCount[] | undefined,
  meId: string | null,
): boolean =>
  Boolean(m.local) ||
  thread ||
  Boolean(codingLaunchOf(m)) ||
  Boolean(m.meta?.missionStart) ||
  reactionPills(reactions ?? m.reactions, meId).length > 0 ||
  artifactsOf(m.meta).length > 0 ||
  Boolean(messageMediaOf(m.meta)) ||
  Boolean(issueWorkOf(m.meta));

/**
 * VoiceOver reads a plain row in one stop. Grouping a row with buttons hides every one of them, including the
 * thread link and approval decisions. Treat attachments as interactive so new card types stay reachable too.
 */
export function readMessageAsOne(m: Message, hasFooter: boolean, hasWork: boolean): boolean {
  return !(
    hasFooter ||
    hasWork ||
    m.longWork ||
    m.actions?.length ||
    m.mentionedAgentIds.length ||
    m.liveRef ||
    (m.meta && Object.keys(m.meta).length) ||
    /https?:\/\//i.test(m.body)
  );
}

// ── Pins ─────────────────────────────────────────────────────────────────────

/** "Fixadas": one entry per message, the latest pin first (the server's order, kept even if events raced). */
export function orderPins(pins: MessagePin[]): MessagePin[] {
  const latest = new Map<string, MessagePin>();
  for (const p of pins) {
    const had = latest.get(p.messageId);
    if (!had || had.pinnedAt < p.pinnedAt) latest.set(p.messageId, p);
  }
  return [...latest.values()].sort((a, b) =>
    a.pinnedAt === b.pinnedAt
      ? b.message.createdAt.localeCompare(a.message.createdAt)
      : b.pinnedAt.localeCompare(a.pinnedAt),
  );
}

/**
 * Tapping a pin: go to it here when it lives in this timeline (this thread, or the main one), else open where it
 * lives (its thread, or the conversation's main timeline from a thread) at it.
 */
export function pinTarget(
  pin: Pick<MessagePin, "messageId" | "threadId">,
  threadId: string | null,
): { kind: "here"; messageId: string } | { kind: "open"; threadId: string | null; messageId: string } {
  const here = threadId ? pin.threadId === threadId || pin.messageId === threadId : !pin.threadId;
  return here
    ? { kind: "here", messageId: pin.messageId }
    : { kind: "open", threadId: pin.threadId, messageId: pin.messageId };
}

// ── Composer ─────────────────────────────────────────────────────────────────

/** Slash commands (English identifiers in every language). */
export const SLASH_COMMANDS = ["mission", "summary", "remind", "plan", "pause", "resume", "stop"] as const;
export type SlashCommand = (typeof SLASH_COMMANDS)[number];

export function parseSlash(text: string): { command: SlashCommand; arg: string } | null {
  const m = /^\/([a-z]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  const command = m[1] as SlashCommand;
  if (!SLASH_COMMANDS.includes(command)) return null;
  return { command, arg: (m[2] ?? "").trim() };
}

/** The title of a new thread from the message it starts at: its first words. */
export function threadTitleFrom(body: string, words = 6) {
  const text = previewOf(body);
  const cut = text.split(" ").slice(0, words).join(" ");
  return cut.replace(/[.,:;!?]+$/, "");
}

/** Only a named channel has a public #name to show in the thread menu. */
export function threadMenuSubtitle(
  t: TFunction,
  thread: Pick<ThreadInfo, "channelKind" | "channelName">,
  mission: boolean,
) {
  const channel = thread.channelName.trim();
  if (thread.channelKind !== "channel" || !channel) return undefined;
  return t(mission ? "mobile.thread.missionIn" : "mobile.thread.threadIn", { channel });
}

/** Faces of a thread link: distinct people and agents who wrote, up to `max`. */
export function threadFaces<T extends { type: string; id: string | null }>(participants: T[], max = 2): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const p of participants) {
    if (!p.id) continue;
    const k = `${p.type}:${p.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
    if (out.length === max) break;
  }
  return out;
}

// ── Markdown (what agents write) ─────────────────────────────────────────────

export type Emphasis = "bold" | "italic" | "boldItalic";
type WordsKind = "text" | Emphasis;
export type Inline =
  | { kind: WordsKind | "mention"; text: string }
  /** `mark`: the emphasis it stands in. */
  | { kind: "code"; text: string; mark?: Emphasis }
  /** `words`: its text with its marks (words and code only), when it has any. */
  | { kind: "link"; text: string; href: string; words?: Inline[] }
  /** A phone number in the words (`splitPhones`): a tap calls it. */
  | { kind: "phone"; text: string; tel: string }
  /** An internal id (`splitIdRefs`, `code` when alone in a code span): the pill of what it names, or its text as written. */
  | { kind: "id"; text: string; id: string; code?: true }
  /** `#name` (`name` lower case): a channel link when it means a channel the viewer sees, else its text. */
  | { kind: "channel"; text: string; name: string };
export type Block =
  | { kind: "paragraph"; inline: Inline[] }
  | { kind: "heading"; inline: Inline[] }
  | { kind: "bullet"; inline: Inline[]; ordinal: string | null; depth?: number }
  | { kind: "quote"; inline: Inline[] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "table"; header: Inline[][]; rows: Inline[][][]; align: TableAlign[] }
  /** Closed until tapped (the shared `detailsAt`, ADR 0147): `body` is Markdown of its own. */
  | { kind: "details"; summary: Inline[]; body: string };

/**
 * The room above a message's block by what it follows, the web's `.md--message` rhythm: 12 between blocks, a list's
 * items 6 apart and 8 under the sentence that opens them, a heading 20 under what it ends and 4 over what it opens.
 */
export const TEXT_RHYTHM = { block: 12, item: 6, intoList: 8, heading: 20, underHeading: 4 } as const;
/** The indent of each nested list level, in the conversation and the text selection sheet. */
export const LIST_DEPTH_INDENT = space[3];

/** `TEXT_RHYTHM` on a page, whose lines stand further apart: the same steps, each a little wider. */
export const PAGE_TEXT_RHYTHM = { block: 14, item: 8, intoList: 10, heading: 24, underHeading: 6 } as const;

/**
 * `TEXT_RHYTHM` (`PAGE_TEXT_RHYTHM` on a `page`) above a block of `kind` coming after one of `prev` (none: the text's
 * first, nothing above it).
 */
export function blockGap(prev: Block["kind"] | undefined, kind: Block["kind"], page = false): number {
  const rhythm = page ? PAGE_TEXT_RHYTHM : TEXT_RHYTHM;
  if (prev === undefined) return 0;
  if (kind === "heading") return rhythm.heading;
  if (prev === "heading") return rhythm.underHeading;
  if (kind === "bullet") return prev === "bullet" ? rhythm.item : rhythm.intoList;
  return rhythm.block;
}

/** Widest a table's column gets at the default text size: a longer cell wraps inside it, at its words. */
export const TABLE_COL_MAX = 280;
/** Narrowest a column gets: a column that only counts the rows ("#") is about this wide. */
export const TABLE_COL_MIN = 32;
/** Points per letter of a column's first guess, until its cells have been measured as drawn. */
const TABLE_GUESS_PER_CHAR = 8.6;
/** A cell's horizontal padding (both sides), in the guess. */
const TABLE_CELL_PAD = 24;

const cellChars = (cell: Inline[]) => cell.reduce((n, s) => n + s.text.length, 0);

/**
 * Each column's width in a chat table: as wide as its widest cell as drawn (`drawn`, measured on a copy that never
 * wraps), a guess by letters until then, between the min and the max. The max grows with the person's text size
 * (up to twice), so a larger text still fits a few words per line. A point more than measured: rounding never wraps
 * a short cell that fits.
 */
export function tableColumnWidths(
  header: Inline[][],
  rows: Inline[][][],
  drawn: Readonly<Record<number, number>>,
  fontScale = 1,
): number[] {
  const scale = Math.min(2, Math.max(1, fontScale));
  const max = TABLE_COL_MAX * scale;
  return header.map((h, col) => {
    const guess =
      Math.max(cellChars(h), ...rows.map((r) => cellChars(r[col] ?? []))) * TABLE_GUESS_PER_CHAR * scale +
      TABLE_CELL_PAD;
    const natural = drawn[col] ?? guess;
    return Math.min(max, Math.max(TABLE_COL_MIN, Math.ceil(natural) + 1));
  });
}

/** A text column's narrowest, at the default text size, before a table too wide for its box scrolls. */
export const TABLE_TEXT_MIN = 120;
/** A link column's widest at the default text size (its site's name cut at its end past it), and its narrowest. */
export const TABLE_LINK_MAX = 176;
export const TABLE_LINK_MIN = 112;

/** `extra` points shared among `columns` in proportion to their widths, whole points, the last one taking what's left. */
function spread(widths: number[], columns: readonly number[], extra: number) {
  const base = columns.reduce((sum, i) => sum + (widths[i] ?? 0), 0);
  let left = extra;
  columns.forEach((i, at) => {
    const share = at === columns.length - 1 ? left : Math.floor((extra * (widths[i] ?? 0)) / Math.max(1, base));
    widths[i] = (widths[i] ?? 0) + share;
    left -= share;
  });
}

/**
 * A table's columns fitted to its box (`frame`): each column starts as wide as it was drawn (`natural`, from
 * `tableColumnWidths`), a link column at most `TABLE_LINK_MAX`. With room to spare, the text columns take it (every
 * column but a count when none holds text), so the rows run the box's whole width. Too wide, the text columns give
 * way first, their words wrapping down to `TABLE_TEXT_MIN`, then the links, cut at their end down to `TABLE_LINK_MIN`;
 * numbers, counts and short words never wrap. Only a table that still can't fit `scrolls`. The floors grow with the
 * person's text size, as the columns' widest does. No box yet (0): the drawn widths.
 */
export function fitTableColumns(
  natural: readonly number[],
  kinds: readonly TableColumnKind[],
  frame: number,
  fontScale = 1,
): { widths: number[]; scrolls: boolean } {
  const scale = Math.min(2, Math.max(1, fontScale));
  const widths = natural.map((w, i) => (kinds[i] === "link" ? Math.min(w, Math.round(TABLE_LINK_MAX * scale)) : w));
  if (frame <= 0) return { widths, scrolls: false };
  const all = widths.map((_, i) => i);
  const total = widths.reduce((sum, w) => sum + w, 0);
  if (total <= frame) {
    const text = all.filter((i) => kinds[i] === "text");
    spread(widths, text.length > 0 ? text : all.filter((i) => kinds[i] !== "index"), Math.floor(frame - total));
    return { widths, scrolls: false };
  }
  let over = Math.ceil(total - frame);
  for (const [kind, least] of [
    ["text", TABLE_TEXT_MIN],
    ["link", TABLE_LINK_MIN],
  ] as const) {
    const floor = Math.round(least * scale);
    const columns = all.filter((i) => kinds[i] === kind && (widths[i] ?? 0) > floor);
    const room = columns.reduce((sum, i) => sum + (widths[i] ?? 0) - floor, 0);
    if (room <= 0) continue;
    const take = Math.min(over, room);
    let taken = 0;
    columns.forEach((i, at) => {
      const own = (widths[i] ?? 0) - floor;
      const cut = at === columns.length - 1 ? Math.min(own, take - taken) : Math.floor((take * own) / room);
      widths[i] = (widths[i] ?? 0) - cut;
      taken += cut;
    });
    over -= taken;
    if (over <= 0) return { widths, scrolls: false };
  }
  return { widths, scrolls: true };
}

/**
 * A table's key for its measured columns (`kept-sizes.ts`): what its cells say and how (FNV-1a over each span's kind
 * and words, a mark between cells), so the same table finds its columns again when its row comes back.
 */
export function tableKey(header: Inline[][], rows: Inline[][][]): string {
  let hash = 0x811c9dc5;
  const mix = (code: number) => {
    hash = Math.imul(hash ^ code, 0x01000193);
  };
  const cell = (spans: Inline[]) => {
    for (const span of spans) {
      for (const ch of `${span.kind}:${span.text}`) mix(ch.codePointAt(0) ?? 0);
      mix(0x1e);
    }
    mix(0x1f);
  };
  for (const h of header) cell(h);
  for (const r of rows) for (const c of r) cell(c);
  return `${header.length}x${rows.length}:${(hash >>> 0).toString(36)}`;
}

/**
 * Whether a table's cells hold spans drawn wider once something loads after they mount: a file, message or id pill (an
 * icon until its query answers, then its title), a channel's name, a mention. Measured once at the icon, their column
 * stayed narrow and the title wrapped in it for the rest of the session; such a table keeps measuring.
 */
export function tableResolvesLate(header: Inline[][], rows: Inline[][][]): boolean {
  return [header, ...rows].some((r) =>
    r.some((cell) =>
      cell.some((s) => s.kind === "link" || s.kind === "id" || s.kind === "channel" || s.kind === "mention"),
    ),
  );
}

/**
 * Whether a run is in the conversation a message is sent to (`threadId`: the thread, null for the timeline), as the
 * server steers a message into a run under way: a thread's reply into that thread's runs (or the one answering its root
 * in the timeline, whose own thread is its root), a message in the timeline into the timeline's. A run in another
 * thread of the same DM (a mission's) never takes it, so it doesn't stand for the reply that will come.
 */
export function runInConversation(
  run: Pick<LiveRun, "threadId" | "triggerMessageId">,
  threadId: string | null,
): boolean {
  // Typed as always a thread, but null for a run in the timeline.
  const own = (run.threadId as string | null) ?? null;
  return threadId ? own === threadId || (own === null && run.triggerMessageId === threadId) : own === null;
}

/** Which sides of a table scrolled sideways hide columns (`x`: the scroll, `frame`: the box, `total`: the table). */
export function tableHidden(x: number, frame: number, total: number): { left: boolean; right: boolean } {
  return { left: x > 1, right: frame > 0 && x + frame < total - 1 };
}

/** An agent as a mention reads it: any handle it had, and its look. */
type MentionAgent = { handle: string; previousHandles?: string[]; appearance?: unknown };

/** A mentioned agent's chip in its own tone (`mentionTone`); none for a person or an unknown handle. */
export function mentionTint(handle: string, agents: readonly MentionAgent[], scheme: "light" | "dark") {
  return mentionTintIn(handle, agentsByAnyHandle(agents), scheme);
}

/** `mentionTint` with every agent already found by its handles (`agentsByHandleIn`). */
export function mentionTintIn(handle: string, byHandle: ReadonlyMap<string, MentionAgent>, scheme: "light" | "dark") {
  const agent = byHandle.get(handle.toLowerCase());
  if (!agent) return undefined;
  const tone = mentionTone(agentLook(agent).color, scheme === "dark");
  return { color: tone.ink, backgroundColor: tone.background };
}

/** The agents by every handle they had (`agentsByAnyHandle`), built once per directory's map of agents. */
const byHandleKept = new WeakMap<object, ReadonlyMap<string, unknown>>();

/**
 * Every agent of a directory (`agentById`: unlisted ones too, which still name it and hold its @) by any handle it had
 * (`agentsByAnyHandle`), built once for that directory: every mention of every row looked them up, and each built the
 * map again.
 */
export function agentsByHandleIn<A extends MentionAgent>(agentById: ReadonlyMap<string, A>): ReadonlyMap<string, A> {
  const kept = byHandleKept.get(agentById) as ReadonlyMap<string, A> | undefined;
  if (kept) return kept;
  const made = agentsByAnyHandle([...agentById.values()]);
  byHandleKept.set(agentById, made);
  return made;
}

/** Fast pre-check regexes hoisted out of hot markdown loops. */
const HAS_QUOTE = /["“]/;
const HAS_DIGIT = /\d/;
const TRIM_URL_PUNCT = /[.,;:!?'"]/;
// `*` and `_` open italic where they do on the web (`INLINE` in @agenteschat/ui/markdown): `2*3*4` stays as typed.
// A link's words are bounded so that a run of "[" nothing closes doesn't read the rest of the text from each one.
const INLINE_RE =
  /(`[^`\n]+`)|(!?\[([^\]]{0,1000})\]\(([^)\s]*)\))|(\bhttps?:\/\/[^\s<>`]+)|(\*\*[^*\n]+\*\*)|((?<![\w*])\*(?!\s)[^*\n]+\*(?![\w*]))|(\b_(?!\s)[^_\n]+_\b)/g;
/** A link's words that carry a mark of their own. */
const LABEL_TRIGGER = /[`*_]/;
const INLINE_TRIGGER = /[`[*_]|https?:\/\//;
const LINE_FENCE_RE = /^\s*```/;
const FENCE_SPLIT_RE = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
const OPEN_FENCE_RE = /```([a-zA-Z0-9_+-]*)\n([\s\S]*)$/;
const OPENING_FENCE_RE = /```[a-zA-Z0-9_+-]*$/;
const HEADING_RE = /^#{1,6}\s+(.*)$/;
const BULLET_RE = /^\s*(?:[-*+•]|(\d+)[.)])\s+(.*)$/;
const QUOTE_RE = /^>\s?(.*)$/;

/**
 * Quotes keep the surrounding emphasis. Read internal ids, `#channel` references and
 * @mentions in the words between them.
 */
function mentions(text: string, out: Inline[], kind: WordsKind) {
  if (!HAS_QUOTE.test(text)) {
    refs(text, out, kind);
    return;
  }
  for (const part of splitQuoted(text)) {
    if (part.quoted) out.push({ kind, text: OPEN_QUOTE });
    refs(part.text, out, kind);
    if (part.quoted) out.push({ kind, text: CLOSE_QUOTE });
  }
}

/** Internal ids, then `#channel` references, then @mentions in the words between them. */
function refs(text: string, out: Inline[], kind: WordsKind) {
  // Internal UUIDs are always 36+ chars with hyphens; skip scanning short/hyphenless spans.
  if (text.length < 36 || !text.includes("-")) {
    channelRefs(text, out, kind);
    return;
  }
  for (const piece of splitIdRefs(text)) {
    if (piece.id !== undefined) {
      out.push({ kind: "id", text: piece.text, id: piece.id });
      continue;
    }
    channelRefs(piece.text, out, kind);
  }
}

function channelRefs(text: string, out: Inline[], kind: WordsKind) {
  if (!text.includes("#")) {
    atMentions(text, out, kind);
    return;
  }
  for (const part of splitChannelRefs(text)) {
    if (part.name === undefined) atMentions(part.text, out, kind);
    else out.push({ kind: "channel", text: part.text, name: part.name });
  }
}

function atMentions(text: string, out: Inline[], kind: WordsKind) {
  if (!text.includes("@")) {
    phones(text, out, kind);
    return;
  }
  let last = 0;
  for (const match of text.matchAll(MENTION)) {
    const prefix = match[1] ?? "";
    const start = (match.index ?? 0) + prefix.length;
    if (start > last) phones(text.slice(last, start), out, kind);
    out.push({ kind: "mention", text: `@${match[2] ?? ""}` });
    last = start + 1 + (match[2]?.length ?? 0);
  }
  if (last < text.length) phones(text.slice(last), out, kind);
}

/** Plain words, their phone numbers apart (`splitPhones`). */
function phones(text: string, out: Inline[], kind: WordsKind) {
  if (text.length < 8 || !HAS_DIGIT.test(text)) {
    if (text) out.push({ kind, text });
    return;
  }
  for (const part of splitPhones(text))
    out.push(part.tel ? { kind: "phone", text: part.text, tel: part.tel } : { kind, text: part.text });
}

/** Only these open from a message; anything else stays plain text. */
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
/** A bare address ends before trailing punctuation, and before a ")" it did not open. */
function trimUrl(url: string) {
  let end = url.length;
  const count = (ch: string) => url.slice(0, end).split(ch).length - 1;
  while (end > 0) {
    const ch = url[end - 1] ?? "";
    if (TRIM_URL_PUNCT.test(ch) || (ch === ")" && count("(") < count(")"))) end--;
    else break;
  }
  return url.slice(0, end);
}

/** Words of kind `kind` under one more mark. */
const under = (kind: WordsKind, mark: "bold" | "italic"): Emphasis =>
  kind === "text" || kind === mark ? mark : "boldItalic";

/** `text`'s marks inside words of kind `kind`. `label`: a link's own words, where nothing else opens. */
function marks(text: string, out: Inline[], kind: WordsKind, label = false) {
  const words = (piece: string) => {
    if (label) out.push({ kind, text: piece });
    else mentions(piece, out, kind);
  };
  if (!INLINE_TRIGGER.test(text)) {
    words(text);
    return;
  }
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const at = m.index ?? 0;
    let tok = m[0];
    if (m[5]) tok = trimUrl(tok);
    if (at > last) words(text.slice(last, at));
    if (m[1]) {
      const inner = tok.slice(1, -1);
      const id = !label && inner.length >= 36 && inner.includes("-") ? loneIdRef(inner) : null;
      if (id) out.push({ kind: "id", text: inner, id, code: true });
      else out.push(kind === "text" ? { kind: "code", text: inner } : { kind: "code", text: inner, mark: kind });
    } else if (m[2]) {
      // An image shows its words; a link to anything but the web or e-mail is just its words.
      const own = m[3] ?? "";
      const href = m[4] ?? "";
      if (!tok.startsWith("!") && SAFE_HREF.test(href)) out.push(linkOf(own || href, href, kind));
      else words(own);
    } else if (m[5]) {
      if (label) words(tok);
      else out.push({ kind: "link", text: tok, href: tok });
    } else if (m[6]) marks(tok.slice(2, -2), out, under(kind, "bold"), label);
    else marks(tok.slice(1, -1), out, under(kind, "italic"), label);
    last = at + tok.length;
  }
  if (last < text.length) words(text.slice(last));
}

/** A link written with its own words, which keep their marks and the emphasis the link stands in. */
function linkOf(label: string, href: string, kind: WordsKind): Inline {
  // An address as its own words is a pill, with no marks to read in it.
  if (label === href || (kind === "text" && !LABEL_TRIGGER.test(label))) return { kind: "link", text: label, href };
  const read: Inline[] = [];
  marks(label, read, kind, true);
  const words = joined(read);
  const text = words.map((w) => w.text).join("");
  return words.every((w) => w.kind === "text") ? { kind: "link", text, href } : { kind: "link", text, href, words };
}

/** Neighboring words of one kind as one span, empty ones left out. */
function joined(spans: Inline[]): Inline[] {
  if (spans.length <= 1) return spans[0]?.text ? spans : [];
  const acc: Inline[] = [];
  for (const span of spans) {
    const prev = acc[acc.length - 1];
    if (
      prev &&
      prev.kind === span.kind &&
      (span.kind === "text" || span.kind === "bold" || span.kind === "italic" || span.kind === "boldItalic")
    )
      prev.text += span.text;
    else if (span.text) acc.push(span);
  }
  return acc;
}

/**
 * Inline marks: `code`, [links](https://…) and bare https:// addresses, **bold**, *italic* / _italic_, @mentions. Bold,
 * italic and a link's own words hold marks too, as on the web.
 */
export function parseInline(text: string): Inline[] {
  if (!text) return [];
  const out: Inline[] = [];
  marks(text, out, "text");
  return joined(out);
}

/**
 * Blocks: collapsed `<details>` (outside fenced code), then in the text around them fenced code (with its language),
 * tables (the web's rule: `tableAt` from the shared parser, so a table right under a sentence is still a table),
 * headings, lists, quotes and paragraphs (lines of a paragraph keep their breaks).
 */
export function parseBlocks(body: string): Block[] {
  // Fast path: 99% of messages have no `<details>` block — skip the full line split and fence scan.
  if (!body.includes("<details") && !body.includes("<DETAILS")) return plainBlocks(body);
  const lines = body.split("\n");
  const out: Block[] = [];
  let from = 0;
  let fence = false;
  for (let n = 0; n < lines.length; n++) {
    if (LINE_FENCE_RE.test(lines[n] ?? "")) fence = !fence;
    const found = fence ? null : detailsAt(lines, n);
    if (!found) continue;
    out.push(...plainBlocks(lines.slice(from, n).join("\n")));
    out.push({ kind: "details", summary: parseInline(found.details.summary), body: found.details.body });
    from = found.next;
    n = found.next - 1;
  }
  if (from === 0) return plainBlocks(body);
  out.push(...plainBlocks(lines.slice(from).join("\n")));
  return out;
}

/** Texts whose blocks are kept, and the longest one kept (a longer one is parsed each time, never held). */
export const BLOCKS_KEPT = 400;
export const BLOCKS_KEPT_CHARS = 20_000;
const blocksKept = new Map<string, Block[]>();

/**
 * `parseBlocks`, kept for the texts read lately (read only: nothing changes them). The conversation's list mounts a row
 * again each time it comes back into view, and each mount parsed its text again. Bounded: past `BLOCKS_KEPT` the text
 * read longest ago goes first.
 */
export function blocksOf(body: string): Block[] {
  const hit = blocksKept.get(body);
  if (hit) {
    blocksKept.delete(body);
    blocksKept.set(body, hit);
    return hit;
  }
  const blocks = parseBlocks(body);
  if (body.length > BLOCKS_KEPT_CHARS) return blocks;
  blocksKept.set(body, blocks);
  if (blocksKept.size > BLOCKS_KEPT) {
    const oldest = blocksKept.keys().next();
    if (!oldest.done) blocksKept.delete(oldest.value);
  }
  return blocks;
}

/**
 * Whether a message's words end in a line of words (a paragraph or a list item), where a bubble's time can stand on
 * its last line (`MessageText`'s `stamp`). Code, a table, a quote or a closed block end it otherwise.
 */
export const endsInWords = (body: string) => {
  const last = blocksOf(body).at(-1)?.kind;
  return last === "paragraph" || last === "bullet";
};

/**
 * The unseen words that keep a bubble's time its room on the last line: a gap, the time and, after it, a receipt's
 * mark. The mark's room is in figure spaces (a digit wide each): a line's end drops every other wide space from its
 * width on Android, and the time then stood over the last word.
 */
export const stampRoom = (stamp: { time: string; marks: boolean }) =>
  `\u2002${stamp.time}${stamp.marks ? "\u2007\u2007\u2007" : ""}`;

function plainBlocks(body: string): Block[] {
  const out: Block[] = [];
  if (!body.includes("```")) {
    textBlocks(body, out);
    return out;
  }
  FENCE_SPLIT_RE.lastIndex = 0;
  const parts = body.split(FENCE_SPLIT_RE);
  for (let i = 0; i < parts.length; i += 3) {
    const text = parts[i] ?? "";
    // The last part may hold a block without its closing fence: it runs to the end of the text, as code.
    const last = i + 3 >= parts.length;
    const open = last ? OPEN_FENCE_RE.exec(text) : null;
    if (open) {
      textBlocks(text.slice(0, open.index), out);
      const code = (open[2] ?? "").replace(/`{1,2}$/, "").replace(/\n$/, "");
      out.push({ kind: "code", lang: open[1] ?? "", text: code });
    } else textBlocks(last ? text.replace(OPENING_FENCE_RE, "") : text, out); // a fence still opening
    if (i + 2 < parts.length)
      out.push({ kind: "code", lang: parts[i + 1] ?? "", text: (parts[i + 2] ?? "").replace(/\n$/, "") });
  }
  return out;
}

function textBlocks(chunk: string, out: Block[]) {
  if (!chunk) return;
  let para: string[] = [];
  // Consecutive "> " lines are one quote, as Markdown reads them: a bare ">" is a paragraph break inside it.
  let quote: string[] = [];
  const flush = () => {
    if (quote.length) {
      const quoteText = quote.join("\n").trim();
      if (quoteText) out.push({ kind: "quote", inline: parseInline(quoteText) });
      quote = [];
    }
    if (para.length) {
      const text = para.join("\n");
      // A paragraph that is one quotation (a message the agent sent, a caption) reads as a quote, its marks left out.
      const quoted = HAS_QUOTE.test(text) ? wholeQuote(text) : null;
      if (quoted) out.push({ kind: "quote", inline: parseInline(quoted) });
      else out.push({ kind: "paragraph", inline: parseInline(text) });
      para = [];
    }
  };
  const open: number[] = [];
  const hasPipe = chunk.includes("|");
  const lines = chunk.split("\n");
  for (let n = 0; n < lines.length; n++) {
    const rawLine = lines[n] ?? "";
    const bullet = BULLET_RE.exec(rawLine.trimEnd());
    if (!bullet && rawLine.trim()) open.length = 0;
    if (hasPipe && rawLine.includes("|")) {
      const table = tableAt(lines, n);
      if (table) {
        open.length = 0;
        flush();
        const cells = (row: string[]) => row.map((c) => parseInline(c));
        out.push({
          kind: "table",
          header: cells(table.table.header),
          rows: table.table.rows.map(cells),
          align: table.table.align,
        });
        n = table.next - 1;
        continue;
      }
    }
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      flush();
      continue;
    }
    const quoted = line.startsWith(">") ? QUOTE_RE.exec(line) : null;
    if (quoted) {
      if (para.length) flush();
      quote.push(quoted[1] ?? "");
      continue;
    }
    if (quote.length) flush();
    const heading = line.startsWith("#") ? HEADING_RE.exec(line) : null;
    if (heading) {
      flush();
      out.push({ kind: "heading", inline: parseInline(heading[1] ?? "") });
    } else {
      if (bullet) {
        flush();
        const depth = Math.min(nestLevel(indentOf(line), open), 6);
        out.push({
          kind: "bullet",
          inline: parseInline(bullet[2] ?? ""),
          ordinal: bullet[1] ?? null,
          ...(depth > 0 && { depth }),
        });
      } else para.push(line);
    }
  }
  flush();
}

/**
 * The day of the topmost row in view that has one (a day line, a message), for the floating date while the list
 * scrolls; null with none, and while the list's first row is in view: above it is the conversation's start (its
 * greeting, the setup card, the pins), which has no day for a date to float over. `prev` comes back unchanged while
 * the day is the same, so the screen's state only changes when the day does (a new timestamp per row reaching the top
 * would re-render the whole chat during a fling).
 */
export function dayInView(
  rows: readonly {
    index: number;
    item: { kind: string; iso?: string; placed?: string; message?: Pick<Message, "createdAt"> };
  }[],
  prev: string | null = null,
): string | null {
  let first = Infinity;
  let next: string | null = null;
  for (const { index, item } of rows) {
    if (index === 0) return null;
    if (index >= first) continue;
    const iso =
      item.kind === "day" ? item.iso : item.kind === "message" ? (item.placed ?? item.message?.createdAt) : undefined;
    if (!iso) continue;
    first = index;
    next = iso;
  }
  if (prev === next) return prev;
  return prev && next && dayKey(new Date(prev)) === dayKey(new Date(next)) ? prev : next;
}

/**
 * What seeing the end of a conversation marks read. A thread view marks only its thread: the channel's own timeline
 * isn't on screen, and reading the channel would clear its unread and mentions unseen.
 */
export const readMark = (channelId: string, threadId: string | null | undefined) =>
  threadId ? ({ kind: "thread", id: threadId } as const) : ({ kind: "channel", id: channelId } as const);

/**
 * A message link's pill before its message icon (the web's `MessageRef`): "#general ›", "@Ana ›" in a DM,
 * "#general › Thread ›" for a thread's reply, "Plano.pdf ›" in a file's or a task's conversation.
 */
export const messageRefWords = (t: TFunction, card: MessageCard) =>
  card.kind === "file" || card.kind === "task"
    ? `${card.name} › `
    : `${card.kind === "dm" ? `@${card.name}` : `#${card.name}`}${card.threadId ? ` › ${t("messageRefs.thread")}` : ""} › `;

/** Two taps this close on a message are its double tap (the thumbs up), on its words or on a receipt under them. */
export const DOUBLE_TAP_MS = 300;

/** The arrival card's faces: a few agents first, then a few people. */
const ARRIVAL_AGENTS = 3;
const ARRIVAL_PEOPLE = 2;

/**
 * A newcomer's first #general (ADR 0090, 0184): the agents they talk to first, the ones pinned for them first (an
 * invitation's agents, in its order), then a few people; the agent "Conversar com" opens, the first of those; and the
 * channels they're in besides #general ("Você também está em #suporte").
 */
export function arrivalOf(args: {
  agents: readonly Pick<Agent, "id" | "canTalk">[];
  pinned: readonly string[];
  people: readonly { userId: string }[];
  meId: string;
  channels: readonly { name: string; isMember: boolean }[];
}) {
  const talks = args.agents.filter((a) => a.canTalk !== false);
  const first = args.pinned.flatMap((id) => talks.filter((a) => a.id === id));
  const order = [...first, ...talks.filter((a) => !args.pinned.includes(a.id))];
  return {
    agents: order.slice(0, ARRIVAL_AGENTS).map((a) => a.id),
    people: args.people
      .filter((p) => p.userId !== args.meId)
      .slice(0, ARRIVAL_PEOPLE)
      .map((p) => p.userId),
    host: order[0]?.id ?? null,
    alsoIn: args.channels.filter((c) => c.isMember && c.name !== "general").map((c) => `#${c.name}`),
  };
}

/** Each exchange as the line that last opened its screen had it: the screen offers it while the list lacks it. */
// ponytail: kept for the app's life, one small entry per exchange opened; drop when a line's items travel with its route.
const lineOwn = new Map<string, ConsultPairItem>();
export const lineOwnItem = (id: string) => lineOwn.get(id);
export function keepLineItems(items: readonly ConsultPairItem[]) {
  for (const x of items) lineOwn.set(x.id, x);
}

/** Where a talk row's tap goes when it is an agent's @mention in a channel: the mention, where it was written. */
export const talkMentionHref = (notice: TalkNotice): AppHref | null =>
  notice.mention ? chatHref(notice.mention.channelId, notice.mention.threadId, notice.mention.messageId) : null;
