import { describe, expect, test } from "bun:test";
import { createDockHeight } from "../../src/features/chat/dock-height";
import {
  ARRIVING_SLACK_MS,
  appendedKeys,
  arrivesNow,
  bandAim,
  clampedOpeningEnd,
  isFling,
  lastSeenKey,
  type Place,
  placeCorrection,
  readFromTop,
  type ScrollRow,
  scrollRowReader,
  unreadOnOpening,
  unseenBelow,
} from "../../src/features/chat/scroll";
import { message } from "./fixtures";

describe("a short conversation above the composer", () => {
  // A 746-point list on a 760-point Android screen was left at zero after a row shrank.
  const clamped = { scroll: 0, distanceFromEnd: 91.875, isFollowingEnd: true };
  test("puts the last line back above the dock only if it slipped behind it", () => {
    expect(clampedOpeningEnd(clamped, 106, 0)).toBe(true);
    expect(clampedOpeningEnd({ ...clamped, distanceFromEnd: 0.5 }, 106, 0)).toBe(false);
    expect(clampedOpeningEnd({ ...clamped, scroll: 92, distanceFromEnd: 0 }, 106, 0)).toBe(false);
    expect(clampedOpeningEnd(clamped, 56, 0)).toBe(false);
  });
  test("restores a lost composer inset even when the messages alone exceed the viewport", () => {
    // On Android 15, 781.5 dp of messages in 760 dp of space briefly stopped at 21.5 instead of 127.5.
    const clipped = { scroll: 21.5, distanceFromEnd: 106, isFollowingEnd: true };
    expect(clampedOpeningEnd(clipped, 106, 0)).toBe(true);
    expect(clampedOpeningEnd({ ...clipped, distanceFromEnd: 105.75 }, 106, 0)).toBe(true);
    expect(clampedOpeningEnd({ ...clipped, distanceFromEnd: 20 }, 106, 0)).toBe(false);
    expect(clampedOpeningEnd({ ...clipped, isFollowingEnd: false }, 106, 0)).toBe(false);
    expect(clampedOpeningEnd(clipped, 106, 1)).toBe(false);
  });
  test("leaves intentional scrolls, jumps and reading positions alone", () => {
    expect(clampedOpeningEnd(clamped, 106, 1)).toBe(false);
    expect(clampedOpeningEnd({ ...clamped, isFollowingEnd: false }, 106, 0)).toBe(false);
    expect(clampedOpeningEnd({ ...clamped, scroll: 15 }, 106, 0)).toBe(false);
  });
});

test("only a glide that starts as the finger leaves is the person's scroll", () => {
  // Android tells of a glide the app starts as it tells of a fling: with no finger just gone, it is nobody's.
  expect(isFling(1000, 1000)).toBe(true);
  expect(isFling(1016, 1000)).toBe(true);
  expect(isFling(1600, 1000)).toBe(false);
  expect(isFling(1000, Number.NEGATIVE_INFINITY)).toBe(false);
});

describe("reading arrivals", () => {
  const m = message({ id: "1", body: "oi @ada" });
  const row = { key: "1", kind: "message" as const, grouped: false, message: m };

  test("keeps mention checks across grouping but invalidates edited messages and new keys", () => {
    const read = scrollRowReader("u2", "ada");
    const original = read(row);
    expect(original.mentionsMe).toBe(true);
    expect(read({ ...row, grouped: true })).toBe(original);
    expect(read({ ...row, message: { ...m, body: "oi" } }).mentionsMe).toBe(false);
    expect(read({ ...row, key: "replacement" }).key).toBe("replacement");
  });

  test("the same message can be mine, a mention, or neither for different readers", () => {
    expect(scrollRowReader("u1", "ada")(row)).toMatchObject({ mine: true, mentionsMe: false });
    expect(scrollRowReader("u2", "ada")(row)).toMatchObject({ mine: false, mentionsMe: true });
    const read = scrollRowReader("u3", "luna");
    expect(read(row)).toMatchObject({ mine: false, mentionsMe: false });
    expect(read({ ...row, message: { ...m, meta: { mediaAfter: "reply" } } }).silent).toBe(true);
    expect(read({ ...row, message: { ...m, meta: { bodyCode: "call_missed" } } }).silent).toBe(true);
    expect(read({ ...row, message: { ...m, meta: { mentionsEveryone: true } } }).mentionsMe).toBe(true);
    expect(read({ key: "divider", kind: "unseen" })).toEqual({ key: "divider", kind: "other" });
  });
});

describe("the dock's height", () => {
  test("tells who reads it when it changes, and only then", () => {
    const dock = createDockHeight();
    let told = 0;
    const stop = dock.subscribe(() => told++);
    expect(dock.get()).toBe(0);
    dock.set(96);
    dock.set(96);
    expect(dock.get()).toBe(96);
    expect(told).toBe(1);
    dock.set(130);
    expect(told).toBe(2);
    stop();
    dock.set(96);
    expect(told).toBe(2);
    expect(dock.get()).toBe(96);
  });
});

describe("appendedKeys", () => {
  test("only the new suffix counts after a reorder, replacement, or batch append", () => {
    expect(appendedKeys(["a", "b", "c"], ["c", "d", "b", "e"])).toEqual(["e"]);
    expect(appendedKeys(["a", "b", "c"], ["c", "d", "b"])).toEqual([]);
    const batch = Array.from({ length: 100 }, (_, i) => String(i));
    expect(appendedKeys(["a", "b"], ["a", ...batch])).toEqual(batch);
    expect(appendedKeys(["a", "b"], batch)).toEqual([]);
  });
  test("new rows at the bottom", () => {
    expect(appendedKeys(["a", "b"], ["a", "b", "c", "d"])).toEqual(["c", "d"]);
  });
  test("an older page prepended above is not new at the bottom", () => {
    expect(appendedKeys(["c", "d"], ["a", "b", "c", "d"])).toEqual([]);
  });
  test("prepend and append together: only the bottom ones", () => {
    expect(appendedKeys(["c"], ["a", "c", "e"])).toEqual(["e"]);
  });
  test("first load and a replaced list give nothing", () => {
    expect(appendedKeys([], ["a", "b"])).toEqual([]);
    expect(appendedKeys(["x"], ["a", "b"])).toEqual([]);
  });
  test("the last row swapped for another: the new one is new", () => {
    expect(appendedKeys(["a", "card-1"], ["a", "m2"])).toEqual(["m2"]);
  });
});

const row = (key: string, kind: ScrollRow["kind"] = "message", mine = false, who?: string): ScrollRow => ({
  key,
  kind,
  mine,
  ...(who ? { who } : {}),
});

describe("what arrived below", () => {
  test("the last message row is where the person read up to", () => {
    expect(lastSeenKey([row("day", "other"), row("a"), row("card-1", "other")])).toBe("a");
    expect(lastSeenKey([row("day", "other")])).toBeNull();
  });
  test("new messages from others after the seen one, and who wrote them", () => {
    const rows = [
      row("a"),
      row("day2", "other"),
      row("b", "message", false, "person:marina"),
      row("mine", "message", true, "person:me"),
      row("c", "message", false, "agent:ada"),
      row("d", "message", false, "person:marina"),
    ];
    expect(unseenBelow(rows, "a")).toEqual({
      messages: 3,
      firstKey: "b",
      authors: ["person:marina", "agent:ada"],
      working: [],
      mentionsMe: false,
    });
    expect(unseenBelow(rows, "c").messages).toBe(1);
    expect(unseenBelow(rows, "c").firstKey).toBe("d");
  });
  test("an agent at work has no row: nothing below counts until its reply is posted", () => {
    const u = unseenBelow([row("a"), row("card-1", "other", false, "agent:theo")], "a");
    expect(u.messages).toBe(0);
    expect(u.firstKey).toBeNull();
  });
  test("a new message that mentions me turns the round button's count red; one I already saw doesn't", () => {
    const called = { ...row("b", "message", false, "person:marina"), mentionsMe: true };
    expect(unseenBelow([row("a"), called, row("c")], "a").mentionsMe).toBe(true);
    expect(unseenBelow([row("a"), called, row("c")], "b").mentionsMe).toBe(false);
  });
  test("my own messages never count", () => {
    expect(unseenBelow([row("a"), row("mine", "message", true)], "a").firstKey).toBeNull();
  });
  test("nothing seen yet, or the seen row is gone: nothing counts", () => {
    expect(unseenBelow([row("a"), row("b")], null).messages).toBe(0);
    expect(unseenBelow([row("a"), row("b")], "zz").firstKey).toBeNull();
  });
  test("a message posted since I was at the end but placed above what I saw last is new too; the line goes before it", () => {
    // Ids sort in the order the server posted them. At the end "b" (v2) was the newest; "r" (v3) was posted later
    // with an earlier place (`PLACE_KEPT_MS`).
    const said = (key: string, id: string, who?: string) => ({ ...row(key, "message", false, who), id });
    const rows = [said("a", "v1"), said("r", "v3", "agent:ada"), said("b", "v2", "person:marina")];
    expect(unseenBelow(rows, "b", "v2")).toEqual({
      messages: 1,
      firstKey: "r",
      authors: ["agent:ada"],
      working: [],
      mentionsMe: false,
    });
    // One posted before I left the end isn't new, wherever it sits.
    const old = [said("a", "v1"), said("r", "v0", "agent:ada"), said("b", "v2", "person:marina")];
    expect(unseenBelow(old, "b", "v2").firstKey).toBeNull();
  });
});

describe("placeCorrection", () => {
  const list = (scroll: number, distanceFromEnd = 500, positions: Record<string, number> = {}) => ({
    scroll,
    distanceFromEnd,
    positionOf: (key: string) => positions[key],
  });
  const reading: Place = { end: false, scroll: 1200, key: "m7", position: 1100 };

  test("a place still on screen needs nothing, a drift under the slack included", () => {
    expect(placeCorrection(reading, list(1200, 500, { m7: 1100 }))).toBeNull();
    expect(placeCorrection(reading, list(1230, 500, { m7: 1100 }))).toBeNull();
  });
  test("a jump toward older messages or toward the end is put back", () => {
    expect(placeCorrection(reading, list(0, 2000, { m7: 1100 }))).toBe(1200);
    expect(placeCorrection(reading, list(2400, 0, { m7: 1100 }))).toBe(1200);
  });
  test("rows above that grew move the place with its row", () => {
    // An older page loaded above: the row is 600 lower, and the list moved with it.
    expect(placeCorrection(reading, list(1800, 500, { m7: 1700 }))).toBeNull();
    // It didn't: the row is put back where it was on screen.
    expect(placeCorrection(reading, list(1200, 500, { m7: 1700 }))).toBe(1800);
  });
  test("without its row, the scroll it had", () => {
    expect(placeCorrection(reading, list(300))).toBe(1200);
    expect(placeCorrection({ end: false, scroll: 800, key: null, position: null }, list(300))).toBe(800);
  });
  test("at the end, it goes back to the end only when the list left it", () => {
    expect(placeCorrection({ end: true }, list(900, 0))).toBeNull();
    expect(placeCorrection({ end: true }, list(900, 30))).toBeNull();
    expect(placeCorrection({ end: true }, list(0, 900))).toBe("end");
  });
});

describe("bandAim", () => {
  // A list 800 tall whose top 110 runs under the floating bar, with 100 of dock (and keyboard) at its foot: the room
  // rows show in is 590 tall, from 110 to 700.
  const LIST = 800;
  const DOCK = 100;
  const room = { band: LIST - 110 - DOCK, top: 110 };
  // Where Legend List puts a row's top in its frame for `scrollToIndex` (`calculateOffsetWithOffsetPosition`): the
  // offset, then the share of what is left beside the row over the dock.
  const rowTop = (aim: { viewPosition: number; viewOffset: number }, size: number) =>
    aim.viewOffset + aim.viewPosition * (LIST - DOCK - size);

  test("a row sent to the top lands under the bar, not behind it", () => {
    const aim = bandAim({ ...room, viewPosition: 0, size: 60, tall: "start" });
    expect(aim).toEqual({ viewPosition: 0, viewOffset: 110 });
    expect(rowTop(aim, 60)).toBe(110);
  });
  test("centred in the room, not in the list's whole height", () => {
    const aim = bandAim({ ...room, viewPosition: 0.5, size: 60, tall: "end" });
    expect(rowTop(aim, 60) + 30).toBe(110 + room.band / 2);
  });
  test("its end on the dock takes no offset", () => {
    const aim = bandAim({ ...room, viewPosition: 1, size: 60, tall: "end" });
    expect(aim).toEqual({ viewPosition: 1, viewOffset: 0 });
    expect(rowTop(aim, 60) + 60).toBe(LIST - DOCK);
  });
  test("a row taller than the room shows its start under the bar, or its end on the dock", () => {
    const start = bandAim({ ...room, viewPosition: 0.5, size: 650, tall: "start" });
    expect(rowTop(start, 650)).toBe(110);
    const end = bandAim({ ...room, viewPosition: 0.5, size: 650, tall: "end" });
    expect(rowTop(end, 650) + 650).toBe(LIST - DOCK);
  });
  test("a row not measured yet gets the list's fallback: a tall one shows its start under the bar or its end on the dock", () => {
    const start = bandAim({ ...room, viewPosition: 0.4, size: undefined, tall: "start" });
    expect(start).toEqual({ viewPosition: 0.4, viewOffset: 110, viewPositionFallback: "start" });
    // Short, it lands in the room; taller than the list, the fallback puts its start under the bar (the offset).
    expect(rowTop(start, 60)).toBeGreaterThanOrEqual(110);
    expect(rowTop({ viewPosition: 0, viewOffset: start.viewOffset }, 900)).toBe(110);
    // "Ver" on the requests: no offset, so the fallback's end lands on the dock, never under it.
    const end = bandAim({ ...room, viewPosition: 0.5, size: undefined, tall: "end" });
    expect(end).toEqual({ viewPosition: 0.5, viewOffset: 0, viewPositionFallback: "end" });
    expect(rowTop({ viewPosition: 1, viewOffset: end.viewOffset }, 900) + 900).toBe(LIST - DOCK);
    // Short, its end (the request's card) stays over the dock.
    expect(rowTop(end, 400) + 400).toBeLessThanOrEqual(LIST - DOCK);
  });
  test("under a pinned card the list starts below the bar: no offset", () => {
    expect(bandAim({ band: 500, top: 0, viewPosition: 0, size: 60, tall: "start" })).toEqual({
      viewPosition: 0,
      viewOffset: 0,
    });
  });
});

describe("what rises in at the bottom", () => {
  const opened = Date.parse("2026-11-21T15:00:00.000Z");
  test("a message written while the screen is open arrives now; one written before it opened was already there", () => {
    expect(arrivesNow("2026-11-21T15:00:05.000Z", opened)).toBe(true);
    // The server's answer right after a launch: written while the app was closed, it doesn't rise in.
    expect(arrivesNow("2026-11-21T14:40:00.000Z", opened)).toBe(false);
    // The clocks differ a little: a moment before the screen opened still counts.
    expect(arrivesNow(new Date(opened - ARRIVING_SLACK_MS + 500).toISOString(), opened)).toBe(true);
  });
  test("a row with no date (who is working) or one that doesn't read keeps rising in", () => {
    expect(arrivesNow(undefined, opened)).toBe(true);
    expect(arrivesNow("not a date", opened)).toBe(true);
  });
});

describe("which message is read from its top", () => {
  const opened = Date.parse("2026-12-05T15:00:00.000Z");
  const reply = (key: string, at: string, more: Partial<ScrollRow> = {}): ScrollRow => ({
    key,
    kind: "message",
    id: key,
    at,
    ...more,
  });
  const now = "2026-12-05T15:00:30.000Z";
  test("someone else's reply arriving while the screen is open waits to be read from its top", () => {
    expect(readFromTop([reply("m1", now)], new Set(), opened)).toBe("m1");
  });
  test("a reply written while the person was away, brought in by the fresh answer on opening, never moves it", () => {
    // A page kept from an earlier visit, then the server's: the conversation opens at its end, not at that reply's top.
    expect(readFromTop([reply("m1", "2026-12-05T14:20:00.000Z")], new Set(), opened)).toBeNull();
    // An earlier one waiting gives way to it too: what came last decides.
    expect(readFromTop([reply("m1", now), reply("m2", "2026-12-05T14:59:00.000Z")], new Set(), opened)).toBeNull();
  });
  test("my own message, one already landed, and rows that aren't messages", () => {
    expect(readFromTop([reply("m1", now), reply("m2", now, { mine: true })], new Set(), opened)).toBeNull();
    expect(readFromTop([reply("m1", now)], new Set(["m1"]), opened)).toBeNull();
    // Only the working line came in: what waits stays as it was.
    expect(readFromTop([{ key: "work", kind: "other" }], new Set(), opened)).toBeUndefined();
    expect(readFromTop([reply("m1", now), { key: "work", kind: "other" }], new Set(), opened)).toBe("m1");
  });
});

describe("what is unread as a conversation opens", () => {
  const opening = { thread: false, focus: false, end: false, unread: 5 };
  test('a channel or a DM: all of it, for the "Novas" line and an unread thread\'s root', () => {
    expect(unreadOnOpening(opening)).toBe(5);
  });
  test("none in a thread, at a message asked for, or when a tapped push asks for its end", () => {
    expect(unreadOnOpening({ ...opening, thread: true })).toBe(0);
    expect(unreadOnOpening({ ...opening, focus: true })).toBe(0);
    expect(unreadOnOpening({ ...opening, end: true })).toBe(0);
  });
});
