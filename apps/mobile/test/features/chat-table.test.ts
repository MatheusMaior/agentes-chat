import { describe, expect, test } from "bun:test";
import {
  blockGap,
  fitTableColumns,
  PAGE_TEXT_RHYTHM,
  TABLE_LINK_MAX,
  TABLE_LINK_MIN,
  TABLE_TEXT_MIN,
  TEXT_RHYTHM,
} from "../../src/features/chat/logic";

const sum = (widths: number[]) => widths.reduce((a, b) => a + b, 0);

describe("a table fits its box before it scrolls", () => {
  test("room to spare goes to the text columns, so the rows run the box's width", () => {
    const { widths, scrolls } = fitTableColumns([40, 180, 90], ["index", "text", "short"], 360);
    expect(scrolls).toBe(false);
    expect(widths).toEqual([40, 230, 90]);
  });

  test("with no text column, every column but the count takes the room", () => {
    const { widths } = fitTableColumns([40, 100, 100], ["index", "number", "short"], 300);
    expect(widths[0]).toBe(40);
    expect(sum(widths)).toBe(300);
  });

  test("too wide, the text columns wrap first, then the links are cut, and the table fits", () => {
    // The phone's case: a count, a long name and a site, wider than the conversation.
    const { widths, scrolls } = fitTableColumns([40, 280, 200], ["index", "text", "link"], 361);
    expect(scrolls).toBe(false);
    expect(sum(widths)).toBe(361);
    expect(widths[2]).toBeLessThanOrEqual(TABLE_LINK_MAX);
    expect(widths[1]).toBeGreaterThanOrEqual(TABLE_TEXT_MIN);
  });

  test("numbers and short words never give way; past every floor it scrolls", () => {
    const natural = [280, 150, 200, 110, 90, 120];
    const kinds = ["text", "short", "link", "number", "number", "short"] as const;
    const { widths, scrolls } = fitTableColumns(natural, kinds, 361);
    expect(scrolls).toBe(true);
    expect(widths).toEqual([TABLE_TEXT_MIN, 150, TABLE_LINK_MIN, 110, 90, 120]);
  });

  test("the floors grow with the person's text size; with no box yet the drawn widths stand", () => {
    const big = fitTableColumns([400, 400], ["text", "text"], 300, 1.5);
    expect(big.widths).toEqual([TABLE_TEXT_MIN * 1.5, TABLE_TEXT_MIN * 1.5]);
    expect(fitTableColumns([90, 300], ["short", "link"], 0).widths).toEqual([90, TABLE_LINK_MAX]);
  });
});

describe("a message's text has room by what each block follows", () => {
  test("12 between blocks, a list's items 6 apart and 8 under their sentence, a heading 20 over and 4 under", () => {
    expect(blockGap(undefined, "paragraph")).toBe(0);
    expect(blockGap("paragraph", "paragraph")).toBe(TEXT_RHYTHM.block);
    expect(blockGap("paragraph", "bullet")).toBe(TEXT_RHYTHM.intoList);
    expect(blockGap("bullet", "bullet")).toBe(TEXT_RHYTHM.item);
    expect(blockGap("bullet", "paragraph")).toBe(TEXT_RHYTHM.block);
    expect(blockGap("paragraph", "heading")).toBe(TEXT_RHYTHM.heading);
    expect(blockGap("heading", "bullet")).toBe(TEXT_RHYTHM.underHeading);
    expect(blockGap("table", "paragraph")).toBe(TEXT_RHYTHM.block);
  });

  test("a page, whose lines stand further apart, takes the same steps a little wider", () => {
    expect(blockGap(undefined, "paragraph", true)).toBe(0);
    expect(blockGap("paragraph", "bullet", true)).toBe(PAGE_TEXT_RHYTHM.intoList);
    for (const step of Object.keys(TEXT_RHYTHM) as (keyof typeof TEXT_RHYTHM)[])
      expect(PAGE_TEXT_RHYTHM[step]).toBeGreaterThan(TEXT_RHYTHM[step]);
    // Still one text: what a heading opens stays closer to it than any two blocks.
    expect(PAGE_TEXT_RHYTHM.underHeading).toBeLessThan(PAGE_TEXT_RHYTHM.item);
    expect(PAGE_TEXT_RHYTHM.item).toBeLessThan(PAGE_TEXT_RHYTHM.block);
  });
});
