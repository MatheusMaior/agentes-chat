import { describe, expect, test } from "bun:test";
import type { RowAction } from "../src/features/channel-sectors/menus";
import { ROW_KEYS, type RowKey, rowKeys } from "../src/features/chats/row-keys";
import { featureKeysEn } from "../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../src/features/i18n/keys.pt-BR";
import { FEATURES } from "../src/features/i18n/locales";
import {
  ACT_AT,
  fullSwipe,
  heldAt,
  holdFrom,
  KEY_W,
  keyEnd,
  keyShown,
  keysWidth,
  LEAD_END,
  leadWidth,
  PLATE,
  staysOpen,
  swipeActs,
  swipeArmed,
  swipeOffsets,
  swipeSlop,
  WORD_MAX,
} from "../src/ui/swipe";
import { closeWaitingRows, noteWaitingRow } from "../src/ui/swipe-open";

// A row of an iPhone 402 points wide, on its three keys.
const ROW = 402;
const OPEN = keysWidth(3);

/** The line of a full swipe as a finger crosses it: what is felt, going one way and the other. */
const felt = (path: readonly number[], crosses: (at: number, was: boolean) => boolean) => {
  let armed = false;
  const ticks: number[] = [];
  for (const at of path) {
    const now = crosses(at, armed);
    if (now !== armed) ticks.push(now ? at : -at);
    armed = now;
  }
  return ticks;
};

describe("where a row's swipe starts", () => {
  test("a clear move to the side, past what a scroll that drifts makes; Android asks for a little more", () => {
    expect(swipeOffsets(false, true, true, false)).toEqual([-12, 12]);
    expect(swipeOffsets(true, true, true, false)).toEqual([-16, 16]);
  });

  test("a pull toward a side with nothing on it is the screen's, however fast it goes", () => {
    const [toLeft, toRight] = swipeOffsets(false, false, true, false);
    expect(toLeft).toBe(-12);
    expect(toRight).toBeGreaterThan(4096);
    const [left, right] = swipeOffsets(true, true, false, false);
    expect(left).toBeLessThan(-4096);
    expect(right).toBe(16);
  });

  test("waiting open, a row takes the drag back over its keys before the screen's own pull does", () => {
    expect(swipeOffsets(false, false, true, true)).toEqual([-9, 9]);
    expect(swipeSlop(false, true)).toBeLessThan(swipeSlop(false, false));
  });

  test("nothing jumps as a drag starts, and one whose first event comes late is under the finger at once", () => {
    // Just past the slop: the row starts from where it is.
    expect(holdFrom(0, -12, -12, 12) - 12).toBe(0);
    // Caught on its way back at 90, it goes on from there.
    expect(holdFrom(-90, 12, 12, 12) + 12).toBe(-90);
    // The first event 100 further: those 100 are followed, not swallowed.
    expect(holdFrom(0, -112, -112, 12) - 112).toBe(-100);
  });

  test("a gesture that counts from zero once taken, as the iPhone's does, leaves nothing the finger had gone behind", () => {
    // Taken at 40 of a quick swipe, its own count at 0: the row is 28 along at once, and with the finger from there.
    expect(holdFrom(0, -40, 0, 12)).toBe(-28);
    expect(holdFrom(0, -40, 0, 12) - 100).toBe(-128);
    // As far as on a system that counts from where the finger came down.
    expect(holdFrom(0, -40, 0, 12) - 100).toBe(holdFrom(0, -40, -40, 12) - 140);
  });
});

describe("the iPhone's keys under a row", () => {
  test("each key comes in as the row uncovers it, the outermost first; all are there once the row rests open", () => {
    expect([0, 1, 2].map((place) => keyShown(40, place) > 0)).toEqual([true, false, false]);
    expect([0, 1, 2].map((place) => keyShown(KEY_W * 2, place))).toEqual([1, 1, 0]);
    expect([0, 1, 2].map((place) => keyShown(OPEN, place))).toEqual([1, 1, 1]);
  });

  test("open, the keys stand in one row at one pace, and the outermost plate ends where the rows' times do", () => {
    expect(OPEN).toBe(212);
    expect(keysWidth(0)).toBe(0);
    expect(keyEnd(2) + KEY_W).toBe(OPEN);
    expect(LEAD_END).toBe(20);
    // The others stand in the middle of their room: the air between two plates is the same all along.
    const quietEnd = keyEnd(1) + (KEY_W - PLATE.width) / 2;
    expect(quietEnd - (LEAD_END + PLATE.width)).toBe(KEY_W - PLATE.width);
  });

  test("past the keys the outermost grows a little, and takes the row's whole way once letting go does it", () => {
    expect(leadWidth(100, OPEN, 0)).toBe(PLATE.width);
    expect(leadWidth(OPEN + 20, OPEN, 0)).toBe(PLATE.width + 10);
    expect(leadWidth(OPEN + 400, OPEN, 0)).toBe(PLATE.width + 40);
    // Taken: 20 from the edge and 8 before the row.
    expect(leadWidth(300, OPEN, 1)).toBe(300 - 28);
  });

  test("a full swipe is felt as the finger crosses its line and as it goes back, never twice for a shaky hand", () => {
    const crosses = (at: number, was: boolean) => fullSwipe(at, OPEN, ROW, was);
    expect(felt([60, 212, 240, 252, 248, 255, 262, 224, 180, 260], crosses)).toEqual([252, -224, 260]);
    // Its keys always show first: on a narrow row, or on one with a single key, the line still stands past them.
    expect(fullSwipe(OPEN + 10, OPEN, 280, false)).toBe(false);
    expect(fullSwipe(keysWidth(1) + 10, keysWidth(1), ROW, false)).toBe(false);
    expect(fullSwipe(keysWidth(1) + 140, keysWidth(1), 900, false)).toBe(true);
  });

  test("let go short of it with a whole key in view, the row waits open; as much of the way back closes it", () => {
    expect(keyShown(KEY_W, 0)).toBe(1);
    expect(staysOpen(KEY_W + 1, 0, OPEN, false)).toBe(true);
    expect(staysOpen(KEY_W - 1, 0, OPEN, false)).toBe(false);
    expect(staysOpen(OPEN - KEY_W + 1, 0, OPEN, true)).toBe(true);
    expect(staysOpen(OPEN - KEY_W - 1, 0, OPEN, true)).toBe(false);
    // One key alone: half the way, either way.
    for (const was of [false, true]) expect(staysOpen(keysWidth(1) / 2 + 1, 0, keysWidth(1), was)).toBe(true);
    for (const was of [false, true]) expect(staysOpen(keysWidth(1) / 2 - 1, 0, keysWidth(1), was)).toBe(false);
  });

  test("a flick decides by itself, wherever the row is", () => {
    for (const was of [false, true]) {
      expect(staysOpen(40, 900, OPEN, was)).toBe(true);
      expect(staysOpen(OPEN, -900, OPEN, was)).toBe(false);
    }
  });

  test("a row whose keys all have to be pressed gives a little past them", () => {
    expect(heldAt(80, keysWidth(2))).toBe(80);
    expect(heldAt(keysWidth(2) + 90, keysWidth(2))).toBe(keysWidth(2) + 30);
  });
});

describe("Android's swipe to act (Material 3's SwipeToDismissBox)", () => {
  test("it acts past 56, or on a fling that would cross it, and ticks once as the finger does", () => {
    expect(ACT_AT).toBe(56);
    const crosses = (at: number, was: boolean) => swipeArmed(at, ACT_AT, was);
    expect(felt([30, 55, 56, 54, 60, 48, 56, 40, 58, 0], crosses)).toEqual([56, -40, 58, -0]);
    expect(swipeActs(56, 0, false)).toBe(true);
    expect(swipeActs(50, 0, false)).toBe(false);
    expect(swipeActs(30, 800, false)).toBe(true);
    // Flung back home from past the line: nothing is done.
    expect(swipeActs(60, -800, true)).toBe(false);
  });
});

describe("the rows waiting open", () => {
  test("the next touch closes every one, or all but the row it is on, and says whether there was any", () => {
    const closed: string[] = [];
    const row = (name: string) => {
      const close = () => {
        closed.push(name);
        noteWaitingRow(close, false);
      };
      return close;
    };
    const [a, b] = [row("a"), row("b")];
    expect(closeWaitingRows()).toBe(false);
    noteWaitingRow(a, true);
    expect(closeWaitingRows(a)).toBe(false);
    noteWaitingRow(b, true);
    expect(closeWaitingRows(b)).toBe(true);
    expect(closed).toEqual(["a"]);
    expect(closeWaitingRows()).toBe(true);
    expect(closed).toEqual(["a", "b"]);
    expect(closeWaitingRows()).toBe(false);
  });
});

describe("what a conversation's swipe offers", () => {
  const channel = { kind: "channel" as const, muted: false };
  const dm = { kind: "dm" as const };

  test("on the iPhone a channel's silence, the favorite, and at the edge what a full swipe does: read or unread", () => {
    expect(rowKeys(channel, false, "read", false)).toEqual(["mute", "favorite", "read"]);
    expect(rowKeys({ ...channel, muted: true }, true, "read", false)).toEqual(["unmute", "unfavorite", "read"]);
    expect(rowKeys(dm, false, "unread", false)).toEqual(["favorite", "unread"]);
  });

  test("a row with nothing to mark keeps its other keys, and one that can't be a favorite has none", () => {
    expect(rowKeys(channel, false, null, false)).toEqual(["mute", "favorite"]);
    expect(rowKeys(dm, null, "read", false)).toEqual([]);
    expect(rowKeys(dm, null, "read", true)).toEqual([]);
  });

  test("on Android the one action is the same on every row: the favorite", () => {
    expect(rowKeys(channel, false, "read", true)).toEqual(["favorite"]);
    expect(rowKeys(dm, true, null, true)).toEqual(["unfavorite"]);
  });

  test("every key's word stands under its plate whole, at its one size, in every language", () => {
    const long: string[] = [];
    for (const [code, words] of Object.entries({ ...FEATURES, en: featureKeysEn, "pt-BR": featureKeysPtBR })) {
      const said = words as typeof featureKeysEn;
      const { forget, ruleRemove } = said.intentAgents.knows;
      for (const word of [...Object.values(said.chats.swipe), said.activity.done, forget, ruleRemove])
        if ([...word].length > WORD_MAX) long.push(`${code}: ${word}`);
    }
    expect(long).toEqual([]);
  });

  test("each key does an action of the long press's menu", () => {
    const does = Object.fromEntries(Object.entries(ROW_KEYS).map(([key, k]) => [key, k.does]));
    expect(does).toEqual({
      mute: "mute",
      unmute: "mute",
      favorite: "pin",
      unfavorite: "pin",
      read: "read",
      unread: "read",
    } satisfies Record<RowKey, RowAction["key"]>);
  });
});
