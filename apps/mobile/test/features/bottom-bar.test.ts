import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  BAR,
  BAR_ROUTE,
  BAR_TABS,
  barGround,
  barHref,
  barParts,
  barRoom,
  endMark,
  FOLD,
  type Fold,
  foldAfter,
  IN_PLACE,
  liftAt,
  litAt,
  nearestPlace,
  placesAcross,
  placesShow,
  placeUnder,
  stretchAt,
  TRAVEL,
} from "../../src/features/tabs/bar";
import { keepsOwnInsets } from "../../src/features/tabs/logic";

// The bar at the foot of the phone's tabs (ADR 0035, addendum of 2026-12-22): the search's field over the four places.

/** A list read in steps: where it stood after each, and what the bar did. */
function read(ys: readonly number[], end = 4000, from: Fold = IN_PLACE): Fold {
  return ys.reduce((fold, y) => foldAfter(fold, y, end), from);
}

describe("where the bar's parts stand", () => {
  test("over the iPhone's home indicator, Android's gestures, its three buttons, and with no inset at all", () => {
    expect(barParts("ios", 34)).toEqual({ places: 26, field: 74, top: 122 });
    expect(barParts("android", 24)).toEqual({ places: 28, field: 76, top: 124 });
    expect(barParts("android", 48)).toEqual({ places: 52, field: 100, top: 148 });
    for (const os of ["ios", "android"] as const) expect(barParts(os, 0)).toEqual({ places: 12, field: 60, top: 108 });
  });

  test("the lists keep room for all of it, on the iPhone over what the system already keeps", () => {
    for (const inset of [0, 21, 34]) {
      const parts = barParts("ios", inset);
      expect(inset + barRoom("ios", inset, parts)).toBe(parts.top);
    }
    const parts = barParts("android", 24);
    expect(barRoom("android", 24, parts)).toBe(parts.top);
  });

  test("only Conversas' list keeps its own room under the iPhone's top bar, so there the system adds none", () => {
    const own = (os: "ios" | "android") =>
      [...Object.values(BAR_ROUTE), "search"].filter((tab) => keepsOwnInsets(os, tab));
    expect(own("ios")).toEqual(["(chats)"]);
    // There it would take the room of Material's bar away on a wide window.
    expect(own("android")).toEqual([]);
  });

  test("the four places stand in the middle, as far from one side as from the other, on every phone's width", () => {
    for (const width of [320, 360, 375, 390, 402, 430, 440]) {
      const { first, step } = placesAcross(width);
      const last = first + step * (BAR_TABS.length - 1);
      expect(first + last).toBeCloseTo(width, 6);
      // Never past the field's ends, and never one plate on another.
      expect(first - BAR.plate.width / 2).toBeGreaterThanOrEqual(BAR.side - 1e-6);
      expect(step).toBeGreaterThanOrEqual(BAR.plate.width);
      expect(step).toBeLessThanOrEqual(BAR.step);
    }
  });

  test("a place is one of the tabs' own routes, in the app and in a measuring build's preview, and has a link", () => {
    for (const tabs of ["(app)/(main)/(tabs)", "preview/(app)/(tabs)"])
      for (const tab of BAR_TABS)
        expect(existsSync(join(import.meta.dir, "../../app", tabs, BAR_ROUTE[tab], "index.tsx"))).toBe(true);
    expect(BAR_TABS.map(barHref)).toEqual(["/", "/drive", "/agents", "/activity"]);
  });
});

describe("a finger on the places", () => {
  const at = placesAcross(402);

  test("it is on a place over its middle, between two of them between, and gives past the outer ones", () => {
    for (const i of BAR_TABS.keys()) expect(placeUnder(at.first + i * at.step, at)).toBeCloseTo(i, 6);
    expect(placeUnder(at.first + at.step * 1.5, at)).toBeCloseTo(1.5, 6);
    const [before, after] = [placeUnder(0, at), placeUnder(402, at)];
    expect(before).toBeLessThan(0);
    expect(before).toBeGreaterThan(-0.3);
    expect(after).toBeGreaterThan(3);
    expect(after).toBeLessThan(3.3);
  });

  test("it settles on the nearest, never past the ends", () => {
    expect([-0.2, 0.4, 0.6, 2.4, 3.2].map(nearestPlace)).toEqual([0, 0, 1, 2, 3]);
  });

  test("the plate lights the place it is on and the next one as it comes, two halves of one light", () => {
    expect([0, 1, 2, 3].map((i) => litAt(1, i))).toEqual([0, 1, 0, 0]);
    expect(litAt(1.25, 1) + litAt(1.25, 2)).toBeCloseTo(1, 6);
  });

  test("it stretches on its way and arrives as it left", () => {
    expect([stretchAt(0, 0, 2), stretchAt(2, 0, 2), stretchAt(1, 1, 1)]).toEqual([1, 1, 1]);
    expect(stretchAt(1, 0, 2)).toBeCloseTo(1.18, 6);
    expect(stretchAt(0.5, 2, 0)).toBeGreaterThan(1);
  });
});

describe("the places step aside for a list being read", () => {
  test("after a little way down, and come back after less of a way up", () => {
    expect(read([40, 50]).aside).toBe(false);
    expect(read([40, 40 + FOLD.down]).aside).toBe(true);
    expect(read([40, 400, 400 - FOLD.up + 1]).aside).toBe(true);
    expect(read([40, 400, 400 - FOLD.up]).aside).toBe(false);
  });

  test("slowly counts as much as at once, and a finger going back and forth in place moves nothing", () => {
    expect(read(Array.from({ length: 30 }, (_, i) => 20 + i)).aside).toBe(true);
    expect(read([40, 50, 42, 52, 44, 54, 46]).aside).toBe(false);
  });

  test("at the list's top they are there, whatever was read", () => {
    expect(read([40, 900, 895, 0]).aside).toBe(false);
    // A pull past the top is the top.
    expect(read([40, 900, -60]).aside).toBe(false);
  });

  test("a list that runs to its end and bounces there leaves them aside, until the person goes back up", () => {
    const bounced = [40, 900, 3990, 4072, 4031, 4000];
    expect(read(bounced).aside).toBe(true);
    expect(read([...bounced, 4000 - FOLD.up]).aside).toBe(false);
  });

  test("they stay with little left to read, and in a list that hardly moves", () => {
    expect(read([3800, 3890]).aside).toBe(false);
    expect(read([10, 60, 100, 140], FOLD.least - 1).aside).toBe(false);
  });

  test("wherever a list stood when it came to the front is where it starts from", () => {
    expect(read([1500]).aside).toBe(false);
    expect(read([1500, 1510]).aside).toBe(false);
    expect(read([1500, 1500 + FOLD.down]).aside).toBe(true);
  });
});

describe("the field on its way", () => {
  const { field } = barParts("ios", 34);

  test("in its place, it comes down onto the places' own once they are aside", () => {
    expect(liftAt(0, 0, 0, field)).toBe(0);
    expect(liftAt(1, 0, 0, field)).toBe(-TRAVEL);
  });

  test("over the keyboard it stands the same gap away, wherever it started", () => {
    for (const fold of [0, 0.4, 1]) expect(field + liftAt(fold, 336, 1, field)).toBe(336 + BAR.gap);
  });

  test("the places are gone before the field is over them, folding or opening the search", () => {
    expect(placesShow(0, 0)).toBe(1);
    expect(placesShow(0.6, 0)).toBe(0);
    expect(placesShow(0, 1)).toBe(0);
    expect(placesShow(1, 0)).toBe(0);
  });
});

describe("what it stands on", () => {
  test("nothing over it, the page's own color under the places, rising all the way, glass or not", () => {
    for (const [os, inset] of [
      ["ios", 34],
      ["ios", 0],
      ["android", 24],
      ["android", 48],
    ] as const) {
      const parts = barParts(os, inset);
      for (const glass of [true, false]) {
        const ground = barGround(parts, glass);
        expect(ground.alphas).toHaveLength(ground.locations.length);
        expect([ground.alphas[0], ground.alphas.at(-1)]).toEqual([0, 1]);
        expect([ground.locations[0], ground.locations.at(-1)]).toEqual([0, 1]);
        for (let i = 1; i < ground.alphas.length; i++) {
          expect(ground.alphas[i]).toBeGreaterThanOrEqual(ground.alphas[i - 1] as number);
          expect(ground.locations[i]).toBeGreaterThan(ground.locations[i - 1] as number);
        }
        // Whole from the glass's foot down, so no row is cut in half under it. Under a fill, from right under its top.
        const whole = ground.height * (1 - (ground.locations[ground.alphas.indexOf(1)] as number));
        expect(whole).toBeCloseTo(glass ? parts.field : parts.top - 6, 6);
      }
    }
  });

  test("the rows pass under the glass's upper edge and leave the line of its words to them; a fill has none", () => {
    const parts = barParts("ios", 34);
    const shade = (glass: boolean, over: number) => {
      const { height, alphas, locations } = barGround(parts, glass);
      const at = (height - (parts.field + over)) / height;
      const i = locations.findIndex((l) => l >= at);
      const [a, b] = [locations[i - 1] as number, locations[i] as number];
      const [from, to] = [alphas[i - 1] as number, alphas[i] as number];
      return from + ((at - a) / (b - a)) * (to - from);
    };
    expect(shade(true, BAR.field - 4)).toBeLessThan(0.2);
    // The corner of a face behind the fill's round end hardly shows.
    expect(shade(false, BAR.field)).toBeGreaterThan(0.9);
    for (const glass of [true, false]) expect(shade(glass, BAR.field / 2)).toBeGreaterThan(0.75);
  });
});

describe("the mark at the field's end", () => {
  test("makes something new over the places, whatever was left written", () => {
    expect(endMark(false, false, "")).toBe("new");
    expect(endMark(false, true, "nota")).toBe("new");
  });

  test("in the search it empties the words being typed first, then closes", () => {
    expect(endMark(true, true, "nota")).toBe("clear");
    expect(endMark(true, true, "")).toBe("close");
  });

  test("with the keyboard put away to read what was found, it closes at once", () => {
    expect(endMark(true, false, "nota")).toBe("close");
    expect(endMark(true, false, "")).toBe("close");
  });
});
