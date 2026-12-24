import { afterEach, describe, expect, test } from "bun:test";
import {
  forgetKeptSizes,
  keepColumns,
  keepSize,
  keptColumns,
  keptSize,
  MAX_KEPT,
} from "../../src/features/chat/kept-sizes";
import { type Inline, tableKey } from "../../src/features/chat/logic";
import { OPEN_DRAW_DISTANCE, REACH_LAST, reachOf } from "../../src/features/chat/screen/reach";

afterEach(forgetKeptSizes);

describe("sizes kept across the list's unmounts", () => {
  test("a size and a table's columns come back as kept, each only as its own kind", () => {
    keepSize("words:m1:390", 812);
    keepColumns("table:t1:390", { 0: 120, 1: 64 });
    expect(keptSize("words:m1:390")).toBe(812);
    expect(keptColumns("table:t1:390")).toEqual({ 0: 120, 1: 64 });
    expect(keptColumns("words:m1:390")).toBeUndefined();
    expect(keptSize("table:t1:390")).toBeUndefined();
    expect(keptSize("words:m2:390")).toBeUndefined();
  });

  test("a table's columns are copied: the row's own state changing later never changes what was kept", () => {
    const drawn: Record<number, number> = { 0: 90 };
    keepColumns("table:t2:390", drawn);
    drawn[0] = 200;
    expect(keptColumns("table:t2:390")).toEqual({ 0: 90 });
  });

  test("bounded: past the cap the size kept longest ago goes, and keeping one again makes it the newest", () => {
    for (let i = 0; i < MAX_KEPT; i++) keepSize(`k${i}`, i + 1);
    // Measured again (its row came back): it is now the newest.
    keepSize("k0", 7);
    keepSize("one-more", 1);
    expect(keptSize("k0")).toBe(7);
    expect(keptSize("k1")).toBeUndefined();
    expect(keptSize("k2")).toBe(3);
    expect(keptSize("one-more")).toBe(1);
  });
});

describe("a table's key", () => {
  const cell = (text: string, kind: "text" | "bold" | "code" = "text"): Inline[] => [{ kind, text }];

  test("the same cells give the same key; other words, another kind or other cell edges give another", () => {
    const header = [cell("Plano"), cell("Preço")];
    const rows = [[cell("Pro"), cell("R$ 20")]];
    const key = tableKey(header, rows);
    expect(tableKey([cell("Plano"), cell("Preço")], [[cell("Pro"), cell("R$ 20")]])).toBe(key);
    expect(tableKey(header, [[cell("Pro"), cell("R$ 30")]])).not.toBe(key);
    expect(tableKey(header, [[cell("Pro", "bold"), cell("R$ 20")]])).not.toBe(key);
    expect(tableKey([cell("Pla"), cell("noPreço")], rows)).not.toBe(key);
    expect(key.startsWith("2x1:")).toBe(true);
  });
});

describe("rows that measure themselves come back at their size", () => {
  test("the list's reach grows from the opening one to a screen's height, ending where it always did", () => {
    expect(reachOf(0, 844)).toBe(OPEN_DRAW_DISTANCE);
    expect(reachOf(1, 844)).toBe(422);
    expect(reachOf(REACH_LAST, 844)).toBe(844);
    expect(reachOf(REACH_LAST, 812.6)).toBe(Math.round(812.6));
    // Half a short window is never less than the opening reach.
    expect(reachOf(1, 150)).toBe(OPEN_DRAW_DISTANCE);
  });
});
