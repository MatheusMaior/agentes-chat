import {
  type BrowserHandoff,
  browserCardAt,
  browserShownAt,
  type LiveRun,
  type Message,
  type SessionApp,
  type TalkKind,
} from "@agenteschat/client";
import { firstUnreadId } from "@agenteschat/client/lib/chat-look";
import type { ConversationWait } from "@agenteschat/client/lib/computer-queue";
import { issueTakenOf } from "@agenteschat/client/lib/issues";
import { messageMediaOf } from "@agenteschat/client/lib/media";
import { isEventLine } from "@agenteschat/client/lib/notices";
import { routineReplyOf } from "@agenteschat/client/lib/routines";
import { voiceOf } from "@agenteschat/client/lib/voice";
import type { PendingAsk } from "../ask-store";
import {
  CHAT_TEXT,
  CHAT_TEXT_MAX_SCALE,
  type ChatRow,
  type ChatText,
  isPage,
  isPauseRow,
  PAGE_FACE,
  REPORT_LINE_H,
  rhythmOf,
  rowGapOf,
} from "../logic";
import type { RowLook } from "../look";
import { isOnlyWords, reportedAt, reportPartsOf, sameRoutine } from "../routine-report";
import type { ListBox } from "./reach";

export type Row =
  | (ChatRow & {
      /** A quiet line right under another: they stack as one group. */
      afterLine?: boolean;
    })
  | { kind: "marker"; key: string; text: string }
  /** A file's conversation (ADR 0199, 0208): where the file was made or sent from, at its top. */
  | { kind: "origin"; key: string; artifactId: string; fileKind: TalkKind }
  /** A code session's conversation (ADR 0215 §11): where a suggestion opened it from, at its top. */
  | { kind: "codeOrigin"; key: string; sessionId: string }
  /** The original request, read-only because the person sent it in the parent conversation. */
  | { kind: "codingRequest"; key: string; message: Message }
  | { kind: "codingProgress"; key: string; app: SessionApp; text: string }
  /** A run in line for its computer (`conversationWaits`): no live row of its own, this one for all its messages. */
  | { kind: "wait"; key: string; wait: ConversationWait }
  /** An agent's browser card: its live run in the browser, or (no run row) a take over or a verification held here. */
  | { kind: "browser"; key: string; run: LiveRun; handoff?: undefined; captcha?: undefined }
  | { kind: "browser"; key: string; run: null; handoff: BrowserHandoff; captcha?: undefined }
  | { kind: "browser"; key: string; run: null; handoff?: undefined; captcha: { runId: string; agentId: string } }
  /** Where the picture an agent is making will show (`makingImage`), until its reply takes its place. */
  | { kind: "image"; key: string; run: LiveRun }
  | { kind: "unseen"; key: string };

export const rowKey = (r: Row) => r.key;

/**
 * A live event may have seeded the thread with just its root. Opening at a specific reply (for
 * example a moved question) must wait for that read even when the cached count still says zero.
 * An empty thread opened at its root can show it at once. Never keep skeletons after a failed read.
 */
export function threadPageLoading(
  read: {
    data: readonly Pick<Message, "id">[] | undefined;
    isLoading: boolean;
    isPlaceholderData: boolean;
    isFetching: boolean;
  },
  replyCount: number | undefined,
  focusId: string | null,
) {
  if (read.isLoading || (read.isPlaceholderData && (replyCount ?? 1) > 0)) return true;
  return read.isFetching && !!focusId && read.data?.length === 1 && read.data[0]?.id !== focusId;
}

/** Rows that say what goes on under the last message: it is still the last thing said. */
const GOING_ON = new Set<Row["kind"]>(["wait", "image", "browser", "codingProgress"]);

/**
 * The conversation's last message, whatever goes on under it (its answer on the way, a browser at work): on a page
 * mine says there when it was sent and who saw it, the one time and the one mark the page keeps.
 */
export function tailKeyOf(rows: readonly Row[]): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (!row || GOING_ON.has(row.kind)) continue;
    return row.kind === "message" ? row.key : null;
  }
  return null;
}

/** Use the same message for a page on the phone and one that arrives after the list mounts. */
export function unreadKey(
  rows: readonly Row[],
  list: readonly Message[],
  openFrom: { at: string | null | undefined },
  meId: string | null,
): string | null {
  const id = firstUnreadId(list, openFrom.at, meId);
  return id ? (rows.find((r) => r.kind === "message" && r.message.id === id)?.key ?? null) : null;
}

/** Freeze the index only once the list mounts. A page may have changed while the screen was being laid out. */
export function openingDivider(rows: readonly Row[], key: string | null, viewOffset: number) {
  if (!key) return null;
  const index = rows.findIndex((row) => row.key === DIVIDER_KEY);
  if (index < 0 || rows[index + 1]?.key !== key) return null;
  return { index, viewPosition: 0, viewOffset };
}

/** The list finished its initial placement. If the page or the bar moved meanwhile, aim again by key. */
export function dividerInPlace(
  target: NonNullable<ReturnType<typeof openingDivider>>,
  key: string,
  viewOffset: number,
  state: { start: number; end: number; indexByKey: (key: string) => number | undefined },
): boolean {
  const { index } = target;
  return (
    viewOffset === target.viewOffset &&
    state.indexByKey(DIVIDER_KEY) === index &&
    state.indexByKey(key) === index + 1 &&
    state.start <= index &&
    state.end >= index
  );
}

/** The usual height of a short message including its share of the space between turns. */
const SHORT_ROW = 72;

/**
 * Legend List divides the viewport by a single estimate before it has measured a row. With long replies
 * that first pass could build several screens of bubbles, including their menus, before showing one.
 * Sample the part that opens first, once. Count wraps and explicit breaks in a bounded prefix, without
 * parsing markdown. A single huge code block or URL mustn't crowd all the other rows out of the sample.
 * This is only the initial allocation. Measurements and the list's per-type averages still take over.
 */
export function openingRowSize(
  rows: readonly Row[],
  box: ListBox | null,
  fontScale: number,
  { style, text }: { style: RowLook["style"]; text: ChatText | null },
  from = rows.length,
) {
  if (!box || !(box.width > 0 && box.height > 0) || rows.length * SHORT_ROW <= box.height) return SHORT_ROW;
  const { fontSize, lineHeight } = text ?? CHAT_TEXT.md;
  const scale = Math.min(CHAT_TEXT_MAX_SCALE, Math.max(1, fontScale));
  // A bubble has about three quarters of the screen for words, a page nearly nine tenths. An average letter is half
  // an em.
  const wide = isPage(style) ? 0.9 : 0.75;
  const columns = Math.max(1, Math.floor((box.width * wide * 2) / (fontSize * scale)));
  let sum = 0;
  let count = 0;
  // At "Novas" fill down from the line, then up if all the unread rows fit. At the end fill up as usual.
  const below = rows.length - from;
  while (count < Math.min(16, rows.length) && sum < box.height) {
    const i = count < below ? from + count : rows.length - count - 1;
    const row = rows[i];
    let size = SHORT_ROW;
    if (row?.kind === "message" && (row.stack === "first" || row.stack === "line"))
      size = REPORT_LINE_H * scale + (row.stack === "first" ? PAGE_FACE + rhythmOf(style).turn : 0);
    else if (row?.kind === "message" && !row.standIn && !row.talk) {
      const body = row.message.body;
      let lines = 1;
      let used = 0;
      for (let j = 0; j < body.length && lines < 10; j++) {
        if (body[j] === "\n") {
          lines++;
          used = 0;
        } else if (++used > columns) {
          lines++;
          used = 1;
        }
      }
      size = Math.max(SHORT_ROW, Math.min(240, 24 + lines * lineHeight * scale));
    }
    sum += size;
    count++;
  }
  return Math.round(sum / count);
}

/** An average letter at its narrowest, in ems: a line of a message never holds more letters than this lets in. */
const NARROW = 0.42;
/** How much of a long message counts for the least it takes: past it the row may show only its start. */
const LEAST_LINES = 8;

/** The least a row takes. One whose height hangs on more than a message's words counts as nothing. */
function leastRow(row: Row, columns: number, lineHeight: number, meId: string | null, look: RowLook): number {
  if (row.kind !== "message" || row.stack || row.standIn || row.talk || isEventLine(row.message.meta)) return 0;
  const { author, body } = row.message;
  const mine = author.type === "person" && author.id === meId;
  // What a link or a mention points at isn't drawn.
  const words = body.replace(/\]\([^)]*\)|<[@#][^>]*>/g, "").split("\n");
  const lines = words.reduce((n, line) => n + Math.ceil(line.trim().length / columns), 0);
  const named = look.names && isPage(look.style) && !row.grouped && !mine;
  const gap = rowGapOf(look.style, { grouped: row.grouped, card: false, mine });
  return gap + (named ? PAGE_FACE : 0) + Math.min(lines, LEAST_LINES) * lineHeight;
}

/**
 * The waiting requests sure to be out of view once a conversation opens at its end, before its list has measured a
 * row: what came after each one's message fills the `room` by itself, every row taken at the least it can be. One
 * nearer the end is left to the look at the placed list (`useAskWatch`).
 */
export function asksOverEnd(
  asks: readonly Pick<PendingAsk, "id" | "messageId">[],
  rows: readonly Row[],
  at: { room: number; width: number; fontScale: number; meId: string | null; look: RowLook },
): string[] {
  const { fontSize, lineHeight } = at.look.text ?? CHAT_TEXT.md;
  const scale = Math.min(CHAT_TEXT_MAX_SCALE, Math.max(1, at.fontScale));
  const columns = Math.max(1, Math.floor(at.width / (fontSize * scale * NARROW)));
  const left = new Set(asks.map((a) => a.messageId));
  const over = new Set<string>();
  let under = 0;
  for (let i = rows.length - 1; i >= 0 && left.size > 0; i--) {
    const row = rows[i];
    if (!row) continue;
    if (row.kind === "message" && left.delete(row.message.id) && under > at.room) over.add(row.message.id);
    under += leastRow(row, columns, lineHeight * scale, at.meId, at.look);
  }
  return asks.flatMap((a) => (over.has(a.messageId) ? [a.id] : []));
}

/**
 * The messages' rows, then the live ones, except an agent's browser card: it stays where it showed (`browserCardAt`),
 * so what people send while the agent browses reads under it.
 */
export function withLiveRows(messageRows: Row[], liveRows: Row[]): Row[] {
  if (liveRows.length === 0) return messageRows;
  const messageOf = (r: Row) => (r.kind === "message" ? r.message : null);
  const out = [...messageRows];
  const end: Row[] = [];
  const placed: { at: number; i: number; row: Row }[] = [];
  for (const [i, row] of liveRows.entries()) {
    const at =
      row.kind === "browser" && row.run
        ? browserCardAt(
            messageRows,
            { shownAt: browserShownAt(row.run.work), triggerMessageId: row.run.triggerMessageId },
            messageOf,
          )
        : messageRows.length;
    if (at < messageRows.length) placed.push({ at, i, row });
    else end.push(row);
  }
  // From the last place up, so the places above stay where they were.
  for (const { at, row } of placed.sort((a, b) => b.at - a.at || b.i - a.i)) out.splice(at, 0, row);
  if (placed.length === 0) return [...out, ...end];
  // A card between two rows of one author's run ends it: the row under it shows its face and name again.
  const split = out.map((r, i): Row => {
    if (r.kind !== "message") return r;
    if (r.grouped && out[i - 1]?.kind === "browser") return { ...r, grouped: false, above: undefined };
    if (r.continued && out[i + 1]?.kind === "browser") return { ...r, continued: false };
    return r;
  });
  return [...split, ...end];
}
export const isQuietLine = (r: Row | undefined) =>
  r?.kind === "message" &&
  (r.standIn !== undefined || isEventLine(r.message.meta) || issueTakenOf(r.message.meta) !== null);

/** Group only neighbours that survived in the list. A divider or a notice breaks both sides of a run. */
export function visibleTurn(row: Row, index: number, rows: readonly Row[]): Row {
  if (row.kind !== "message") return row;
  const above = rows[index - 1];
  if (isQuietLine(row)) return isQuietLine(above) ? { ...row, afterLine: true } : row;
  const below = rows[index + 1];
  const starts = row.grouped && (above?.kind !== "message" || isQuietLine(above));
  const ends = row.continued && (below?.kind !== "message" || !below.grouped || isQuietLine(below));
  if (!starts && !ends) return row;
  return { ...row, ...(starts && { grouped: false, above: undefined }), ...(ends && { continued: false }) };
}

/**
 * One routine's reports of a day read as one: each one before its latest is a line, its time and its news, under the
 * name that heads them all, and the latest is whole under those lines (ADR 0259, addendum of 2026-12-22 on routines'
 * reports). Every message keeps its row and its key, so a search, a link or a notification still lands on it. Only
 * reports right after one another in a day: whatever is said between them, a new day or the "Novas" line starts them
 * over. In a DM, whose times stand on lines of their own, those between two of them go: each says its own.
 * One that carries more than its words (`isOnlyWords`) or grew without saying where (`reportPartsOf`) closes the
 * reports before it and shows as it is, and so does a `whole` one: it started a thread, mentions the reader, or is in
 * front of them already.
 */
export function stackReports(rows: readonly Row[], whole: (m: Message) => boolean): readonly Row[] {
  const out: Row[] = [];
  let stacked = false;
  for (let i = 0; i < rows.length; i++) {
    const first = rows[i];
    if (!first) continue;
    const run = isReport(first) ? [first] : [];
    let end = i;
    while (run.length > 0) {
      const last = run[run.length - 1];
      const next = end + (isPauseRow(rows[end + 1] ?? NO_ROW) ? 2 : 1);
      const row = rows[next];
      if (!last || !row || !isReport(row) || !sameRoutine(last.message, row.message)) break;
      if (!isOnlyWords(last.message) || !onlyItself(last) || !reportPartsOf(last.message) || whole(last.message)) break;
      run.push(row);
      end = next;
    }
    const latest = run[run.length - 1];
    if (run.length < 2 || !latest) {
      out.push(first);
      continue;
    }
    stacked = true;
    for (const [n, row] of run.entries()) {
      const above = run[n - 1];
      if (n === 0) out.push({ ...row, stack: "first", headTime: reportedAt(latest.message) });
      else if (row !== latest) out.push({ ...row, stack: "line" });
      else out.push({ ...row, stack: "last", grouped: true, ...(above && { above: above.message }) });
    }
    i = end;
  }
  return stacked ? out : rows;
}

const NO_ROW = { kind: "", key: "" };
type MessageRowOf = Extract<Row, { kind: "message" }>;
/** A routine's report as its agent tells it, not a line about one. */
const isReport = (r: Row): r is MessageRowOf =>
  r.kind === "message" && !r.standIn && routineReplyOf(r.message) !== null && !isEventLine(r.message.meta);
/** Nothing drawn from outside its message: a hand-off's card, its run's questions. */
const onlyItself = (r: MessageRowOf) =>
  !r.works?.length && !r.before?.length && !r.elsewhere && !r.linedTasks && !r.answeredChoiceId && !r.talk?.length;

/** The reports a page shows whole now: they stay whole while the reader is here, whatever the routine says next. */
export const wholeReports = (rows: readonly Row[]): string[] =>
  rows.flatMap((r) => (isReport(r) && r.stack !== "first" && r.stack !== "line" ? [r.message.id] : []));

/**
 * A row's type for the list, which keeps sizes per type: messages by how long they are and whether they carry a card,
 * so a row not measured yet is guessed close to its size and older pages land without a jump. Worked out once per
 * message (`messageType`): the list asks again for every row whose size it hasn't measured, on each of its passes.
 */
export const rowType = (r: Row) => {
  if (r.kind !== "message") return r.kind;
  if (r.standIn) return "consult-line";
  if (r.stack === "first" || r.stack === "line") return `report-${r.stack}`;
  const kept = typesKept.get(r.message);
  if (kept !== undefined) return kept;
  const type = messageType(r.message);
  typesKept.set(r.message, type);
  return type;
};

/** Each message's type (`rowType`), kept with the message itself: a message changed is another object. */
const typesKept = new WeakMap<Message, string>();

function messageType(m: Message): string {
  // A GIF or a sticker alone (ADR 0091) is about its picture's size, not a text's.
  if (voiceOf(m.meta)) return "message-voice";
  // Words that are only blank are none (as a trimmed copy would say, without making one).
  const media = /\S/.test(m.body) ? null : messageMediaOf(m.meta);
  if (media) return `message-${media.kind}`;
  const n = m.body.length;
  const size = n < 80 ? "s" : n < 320 ? "m" : n < 1200 ? "l" : "xl";
  return m.meta && Object.keys(m.meta).length > 0 ? `message-${size}-card` : `message-${size}`;
}
/** A sticker's row counts as in view from here: one barely in at the edge doesn't take a place among those playing. */
export const STICKER_VIEW = { id: "stickers", itemVisiblePercentThreshold: 30 };
export const DIVIDER_KEY = "unseen-divider";

/** A message's row in the conversation's list. */
export type MessageItem = Extract<Row, { kind: "message" }>;
