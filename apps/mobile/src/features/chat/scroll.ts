import type { Message } from "@agenteschat/client";
import { mentionsReader } from "@agenteschat/client/lib/everyone";
import { isMediaAfterReply } from "@agenteschat/client/lib/media";
import { isMissedCall } from "@agenteschat/client/lib/notices";
import type { Row } from "./screen/rows";

/**
 * The conversation list's scroll rules, kept pure so they can be tested: when the list follows new
 * content, which rows just arrived at the bottom (they animate in), what sits below the person while
 * they read older ones (the round button's count and the "Novas" line), and where the person was while
 * something covered the list.
 */

/**
 * The list follows new content only while the person is this close to the end, as a fraction of the
 * visible height (Legend List's `maintainScrollAtEndThreshold`, measured from the physical end since 3.7:
 * about 100 points, a short message's height). Farther up, they are reading: nothing moves and the round button counts what arrived.
 */
export const STICK_TO_END_THRESHOLD = 0.15;

const GLIDE = { animated: true } as const;
const INSTANT = { animated: false } as const;

/** Stable options for the list and for explicit jumps. Reduced motion still follows a conversation at its end. */
export const scrollMotion = (reduced: boolean) => (reduced ? INSTANT : GLIDE);

/** How long the words take to come in, most of it in their first half (`withTiming`'s ease out). */
export const LIST_REVEAL_MS = 160;
/** Placed this soon after the screen was committed (ms), the words are there before the page moves. */
const AT_ONCE_MS = 50;

/**
 * How long the words take to come in, placed `after` ms from the screen's commit: at once before the page moves, else
 * softly, also while it still slides. All at once in the middle of the slide, they read as the screen blinking.
 */
export const listRevealMs = (motion: ReturnType<typeof scrollMotion>, after: number) =>
  motion.animated && after > AT_ONCE_MS ? LIST_REVEAL_MS : 0;

/** While the first rows are being measured, an estimated height changing above the viewport
 * is a layout correction. Animating it can pull the entire conversation down and then back up. */
export function followAtEnd(
  motion: ReturnType<typeof scrollMotion>,
  reading: boolean,
  gap: boolean,
  placingEnd = false,
) {
  if (reading || gap) return false;
  return placingEnd ? INSTANT : motion;
}

/**
 * Android can clamp a list to the end of the messages without the floating composer's inset.
 * A short list returns to zero. A longer one loses exactly one composer height, allowing for rounding.
 * Only restore the initial end position, before a drag, a jump or a hold on the reader's place.
 */
export function clampedOpeningEnd(
  list: { scroll: number; distanceFromEnd: number; isFollowingEnd: boolean },
  dockHeight: number,
  aimed: number,
) {
  return (
    aimed === 0 &&
    list.isFollowingEnd &&
    (list.scroll === 0 || (list.scroll > 0 && Math.abs(list.distanceFromEnd - dockHeight) < 1)) &&
    list.distanceFromEnd >= 1 &&
    list.distanceFromEnd <= dockHeight + 1
  );
}

/** A layout correction queued before a drag or a new destination must never take the list back from the reader. */
export function afterLayout(
  aimed: { current: number },
  move: () => void,
  frames = 1,
  frame: (run: () => void) => void = requestAnimationFrame,
) {
  const target = aimed.current;
  const next = () => {
    if (target !== aimed.current) return;
    if (--frames > 0) frame(next);
    else move();
  };
  frame(next);
}

/** How many frames a list opening at its end is waited for, and every how many it is taken there again. */
const END_FRAMES = 12;
const END_AGAIN = 3;

/**
 * Takes a list that opens at its latest message to its end, and says once it rests there: at once when it already does,
 * else as soon as the system says so. What it is told can be a frame or two early: the list says it is placed before
 * iOS's last adjustment (Legend List #600), and Android stops it short of a room under the last message that hasn't
 * reached it yet. So it is taken there again every few frames, and let be where it is after `END_FRAMES`.
 */
export function whenAtEnd(
  { gap, go, there }: { gap: () => number | undefined; go: () => void; there: () => void },
  frame: (run: () => void) => void = requestAnimationFrame,
) {
  let looks = 0;
  const look = () => {
    const at = gap();
    if (at === undefined || Math.abs(at) < 1 || looks === END_FRAMES) {
      there();
      return;
    }
    if (looks % END_AGAIN === 0) go();
    looks++;
    frame(look);
  };
  look();
}

/** How many frames a list is waited for as it comes down over a room at its end (`passRoom`): longer than its glide. */
const PASS_FRAMES = 60;

/**
 * Takes a list that rests at its end down over `room` points there which are about to go, and says when they may: at
 * once when its end is that far down already. Taken away under it, the system stops the list short, and the whole
 * conversation dropped by as much in one frame. `over`: how much of the list is above the screen. With less than the
 * room there (a few messages, all in sight) it has nothing to come down by, and was waited for a second with the room
 * open under it. Returns what calls it off.
 */
export function passRoom(
  room: number,
  {
    over,
    gap,
    go,
    there,
  }: { over: () => number | undefined; gap: () => number | undefined; go: () => void; there: () => void },
  frame: (run: () => void) => void = requestAnimationFrame,
): () => void {
  if ((over() ?? 0) < room) {
    there();
    return () => {};
  }
  let on = true;
  let looks = 0;
  const look = () => {
    if (!on) return;
    const down = gap();
    if (down === undefined || room - down < 1 || looks === PASS_FRAMES) {
      there();
      return;
    }
    if (looks === 0) go();
    looks++;
    frame(look);
  };
  look();
  return () => {
    on = false;
  };
}

/** How long after the finger let the list go a glide that begins is still that finger's (ms): both are told at once. */
const FLING_BEGINS_MS = 100;

/**
 * Whether a glide that begins is the person's own fling. Android tells the same of every glide the app starts (a
 * message sent or arriving takes the list to its end), and that one is nobody's scroll: the day showed over each
 * message sent, and what came meanwhile was treated as if a finger held the list.
 */
export const isFling = (now: number, letGoAt: number) => now - letGoAt <= FLING_BEGINS_MS;

/** How far before the screen opened a message may be dated and still be one arriving now (the clocks differ). */
export const ARRIVING_SLACK_MS = 2000;

/**
 * Whether a row that came in at the bottom is one arriving now (it rises in), or one that was already there before
 * the screen opened: what the server sends right after a launch, the messages written while the app was closed, came
 * in all at once and every one rose in, a flicker through the conversation (seen on a phone). Rows other than
 * messages (who is working, a day's line) keep rising in.
 */
export function arrivesNow(createdAt: string | undefined, openedAt: number): boolean {
  if (!createdAt) return true;
  const at = Date.parse(createdAt);
  return !Number.isFinite(at) || at >= openedAt - ARRIVING_SLACK_MS;
}

/**
 * What is unread as a conversation opens, as far as where it opens goes: nothing in a thread (it opens at its end), at
 * a message asked for (a pin, `?m=`) or when asked for its end (`?end=1`, a tapped push). Otherwise the "Novas" line or
 * an unread thread's root may take it up from its end.
 */
export const unreadOnOpening = (o: { thread: boolean; focus: boolean; end: boolean; unread: number }): number =>
  o.thread || o.focus || o.end ? 0 : o.unread;

/**
 * Keys added at the bottom since the previous rows: after the last row both lists share, and new.
 * An older page prepended above, the first load (no previous rows) and a replaced list give none.
 */
export function appendedKeys(prev: readonly string[], next: readonly string[]): string[] {
  if (!prev.length || !next.length || prev.at(-1) === next.at(-1)) return [];
  // Usually a single arrival. Scan backwards for the last common key and only build a set for a larger batch.
  let before: Set<string> | undefined;
  for (let i = next.length - 1; i >= 0; i--) {
    const key = next[i] as string;
    if (i === next.length - 3) before = new Set(prev);
    if (before ? before.has(key) : prev.lastIndexOf(key) >= 0) return next.slice(i + 1);
  }
  return [];
}

export interface ScrollRow {
  key: string;
  /** A message (day dividers, markers and cards of what works never count). */
  kind: "message" | "other";
  /** A message row's message id, in the order the server posted them. */
  id?: string;
  /** Written by the person reading (never counts as new for them). */
  mine?: boolean;
  /** Who wrote it or is working ("agent:<id>", "person:<id>"): the pill's faces and names. */
  who?: string;
  /** The sticker or GIF an agent adds after its reply (ADR 0091): never news of its own (no count, no "Novas"). */
  silent?: boolean;
  /** Someone else's message that @mentions the person reading: the round button's count turns red. */
  mentionsMe?: boolean;
  /** A message row's time (its `createdAt`): one written before the screen opened was there when it opened. */
  at?: string;
}

type MessageScrollRow = ScrollRow & { kind: "message"; id: string; mine: boolean };

/**
 * Which messages count as new, and which mention this reader. Messages are immutable even when their grouping or
 * the surrounding rows change. Keep the result with each message so an arrival doesn't scan every body again.
 */
export function scrollRowReader(meId: string | null, myHandle: string | null) {
  const kept = new WeakMap<Message, MessageScrollRow>();
  return (row: Row): MessageScrollRow | (ScrollRow & { kind: "other" }) => {
    if (row.kind !== "message") return { key: row.key, kind: "other" };
    const m = row.message;
    const hit = kept.get(m);
    if (hit?.key === row.key) return hit;
    const value: MessageScrollRow = {
      key: row.key,
      kind: "message",
      id: m.id,
      mine: m.author.type === "person" && m.author.id === meId,
      silent: isMediaAfterReply(m.meta) || isMissedCall(m.meta),
      mentionsMe: m.author.id !== meId && mentionsReader(m, myHandle),
      who: m.author.id ? `${m.author.type}:${m.author.id}` : undefined,
      at: m.createdAt,
    };
    kept.set(m, value);
    return value;
  };
}

/**
 * Among rows that came in at the bottom (`appendedKeys`), the message to read from its top (a reply taller than the
 * room lands with its first line under the bar, ChatList's "Reading from the top"): the last one, unless I wrote it,
 * it already landed once, or it was written before the screen opened (`arrivesNow`). Those were there when the
 * conversation opened, only the server's fresh answer brought them (a page kept from an earlier visit), and the
 * conversation opens at its end: taken to the top of the agent's reply that came while the person was away, it opened
 * above its last message. Null: nothing waits now; undefined: no message came in, what waits stays.
 */
export function readFromTop(
  appended: readonly ScrollRow[],
  landed: ReadonlySet<string>,
  openedAt: number,
): string | null | undefined {
  let next: string | null | undefined;
  for (const r of appended) {
    if (r.kind === "other") continue;
    next = r.mine || landed.has(r.key) || !arrivesNow(r.at, openedAt) ? null : r.key;
  }
  return next;
}

/** The last message row: where the person has read up to when they are at the end. */
export function lastSeenKey(rows: readonly ScrollRow[]): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i] as ScrollRow;
    if (r.kind === "message") return r.key;
  }
  return null;
}

export interface Unseen {
  /** New messages below (an agent still at work isn't one yet). */
  messages: number;
  /** Where the "Novas" line goes: the first new message. */
  firstKey: string | null;
  /** Who wrote the new messages, in order, once each. */
  authors: string[];
  /** Who writes now ("Theo escrevendo"), once each: its reply comes below, whole once posted (the screen's runs). */
  working: string[];
  /** One of the new messages @mentions the person reading. */
  mentionsMe: boolean;
}

/**
 * What arrived below the last row the person saw, theirs left out ("↓ 2 novas · Marina e Ada · Atlas escrevendo"), and
 * the messages posted after `seenPostedId` (the one posted last when they were at the end, `lastPostedId`) in a place
 * above that row (`PLACE_KEPT_MS`): they land there and are still new.
 */
export function unseenBelow(rows: readonly ScrollRow[], seenKey: string | null, seenPostedId?: string): Unseen {
  const none: Unseen = { messages: 0, firstKey: null, authors: [], working: [], mentionsMe: false };
  if (!seenKey) return none;
  const at = rows.findIndex((r) => r.key === seenKey);
  if (at < 0) return none;
  const out: Unseen = { ...none, authors: [], working: [] };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] as ScrollRow;
    const postedSince = seenPostedId !== undefined && r.id !== undefined && r.id > seenPostedId;
    if (i <= at && !(r.kind === "message" && postedSince)) continue;
    if (r.kind !== "message" || r.mine || r.silent) continue;
    out.firstKey ??= r.key;
    out.messages++;
    if (r.mentionsMe) out.mentionsMe = true;
    if (r.who && !out.authors.includes(r.who)) out.authors.push(r.who);
  }
  return out;
}

/**
 * Where a row goes so it shows in the band between the floating bar and the dock, as `scrollToIndex` takes it. The list
 * places a row in its whole height, whose top runs under the bar, so a row sent to the top (`viewPosition` 0) landed
 * hidden under it: the band's top (`top`, points under the bar) is given as an offset, in the share that keeps the row
 * at the same place in the band (`viewPosition` 0.5: centred in the band, 1: its end on the dock). A row taller than
 * the band (`band`, points) shows its start or its end (`tall`).
 *
 * A row the list never measured (far from where it drew) is only an estimate here: the list measures it during the
 * glide and keeps it where the estimate put it, so a tall one landed with its middle in view, its start above the bar
 * or its end (a request's card) under the dock. It gets the list's own fallback instead, which re-aims it once measured
 * when it doesn't fit: its start under the bar (`top`), or its end on the dock (no offset: the list takes it off even
 * when the fallback fires, and the end would sink under the dock).
 */
export function bandAim(aim: {
  viewPosition: number;
  /** The row's measured height, if the list has it. */
  size: number | undefined;
  band: number;
  top: number;
  tall: "start" | "end";
}): { viewPosition: number; viewOffset: number; viewPositionFallback?: "start" | "end" } {
  const { viewPosition, size, band, top, tall } = aim;
  if (size === undefined) return { viewPosition, viewOffset: tall === "start" ? top : 0, viewPositionFallback: tall };
  if (size > band) return tall === "start" ? { viewPosition: 0, viewOffset: top } : { viewPosition: 1, viewOffset: 0 };
  return { viewPosition, viewOffset: Math.round(top * (1 - viewPosition)) };
}

/**
 * Where the person is in the conversation, kept while something covers it (a sheet, the agent's computer): at the
 * end, or reading, with the scroll, a row on screen and where that row was (rows above can change size meanwhile).
 */
export type Place = { end: true } | { end: false; scroll: number; key: string | null; position: number | null };

/** How far the list may drift from a kept place before it is put back (points). */
export const PLACE_SLACK = 40;

/**
 * What puts a kept place back on screen, or null when it is still there: the end (`"end"`), or the scroll that
 * shows the row where it was, either way the list moved (toward older messages or toward the end).
 */
export function placeCorrection(
  place: Place,
  now: { scroll: number; distanceFromEnd: number; positionOf: (key: string) => number | undefined },
): "end" | number | null {
  if (place.end) return now.distanceFromEnd > PLACE_SLACK ? "end" : null;
  const at = place.key !== null ? now.positionOf(place.key) : undefined;
  const moved = at !== undefined && place.position !== null ? at - place.position : 0;
  const target = place.scroll + moved;
  return Math.abs(now.scroll - target) > PLACE_SLACK ? target : null;
}
