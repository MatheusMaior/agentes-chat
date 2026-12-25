import { describe, expect, test } from "bun:test";
import { giveWay, pullOf, rubberband, TIME_REVEAL, timeShown } from "../../src/features/chat/pull";

describe("a pull to the left shows the times", () => {
  test("the conversation follows the finger one to one up to the times' column, then resists", () => {
    expect(pullOf(-30)).toBe(0);
    expect(pullOf(0)).toBe(0);
    expect(pullOf(40)).toBe(40);
    expect(pullOf(TIME_REVEAL)).toBe(TIME_REVEAL);
    const past = pullOf(TIME_REVEAL + 100);
    expect(past).toBeGreaterThan(TIME_REVEAL);
    expect(past).toBeLessThan(TIME_REVEAL + 100);
    expect(past).toBe(TIME_REVEAL + rubberband(100, TIME_REVEAL));
    // Further keeps going further, ever slower.
    expect(pullOf(TIME_REVEAL + 200)).toBeGreaterThan(past);
    expect(pullOf(TIME_REVEAL + 200) - past).toBeLessThan(past - TIME_REVEAL);
  });

  test("a time comes in from the edge with the pull and is all there at the column's width", () => {
    expect(timeShown(0)).toEqual({ opacity: 0, shift: TIME_REVEAL });
    expect(timeShown(TIME_REVEAL / 2)).toEqual({ opacity: 0.5, shift: TIME_REVEAL / 2 });
    expect(timeShown(TIME_REVEAL)).toEqual({ opacity: 1, shift: 0 });
    // Past it (the rubber band), it stays put; a spring's overshoot under 0 never shows it.
    expect(timeShown(TIME_REVEAL + 30)).toEqual({ opacity: 1, shift: 0 });
    expect(timeShown(-5)).toEqual({ opacity: 0, shift: TIME_REVEAL });
  });

  test("someone else's bubble stays put while the room at its right holds the pull; a wide one gives way for the rest", () => {
    // A short bubble: 200 of 320 taken, the times fit in the room left.
    expect(giveWay(TIME_REVEAL, 320, 200)).toBe(0);
    // As wide as it may be: it goes with the pull, point for point.
    expect(giveWay(TIME_REVEAL, 320, 320)).toBe(TIME_REVEAL);
    // In between: only what the room lacks.
    expect(giveWay(TIME_REVEAL, 320, 300)).toBe(TIME_REVEAL - 20);
    expect(giveWay(10, 320, 300)).toBe(0);
    // Not measured yet (or measured wrong): never less room than none.
    expect(giveWay(TIME_REVEAL, 0, 0)).toBe(TIME_REVEAL);
    expect(giveWay(TIME_REVEAL, 280, 300)).toBe(TIME_REVEAL);
    // Its bubbles end 44 sooner than mine (60 from the edge, mine 16): as wide as it may be, it moves only the rest,
    // to where mine stand.
    expect(giveWay(TIME_REVEAL, 320, 320, 44)).toBe(TIME_REVEAL - 44);
    expect(giveWay(40, 320, 320, 44)).toBe(0);
    // A card fills its row even when its opening words are short, including before the first measurement.
    expect(giveWay(TIME_REVEAL, 298, 100, 24)).toBe(0);
    expect(giveWay(TIME_REVEAL, 298, null, 24)).toBe(40);
    expect(giveWay(TIME_REVEAL, 0, null, 24)).toBe(40);
    expect(giveWay(20, 298, null, 24)).toBe(0);
  });
});

describe("a bubble's time after its words", () => {
  test("it stands on the last line only when the words end in a line of words", async () => {
    const { endsInWords } = await import("../../src/features/chat/logic");
    expect(endsInWords("Ok")).toBe(true);
    expect(endsInWords("Two things:\n- the first\n- the second")).toBe(true);
    expect(endsInWords("The log:\n```\nerror at line 42\n```")).toBe(false);
    expect(endsInWords("| a | b |\n|---|---|\n| 1 | 2 |")).toBe(false);
    expect(endsInWords("> a quote")).toBe(false);
  });

  test("a receipt's mark keeps its room after the time in spaces Android counts at a line's end", async () => {
    const { stampRoom } = await import("../../src/features/chat/logic");
    // The spaces Android's line breaker leaves out of a line's width when they end it (`isLineEndSpace`).
    const dropped = /[ \t\u1680\u2000-\u2006\u2008-\u200a\u205f\u3000]$/;
    const plain = stampRoom({ time: "9:41", marks: false });
    const marked = stampRoom({ time: "9:41", marks: true });
    expect(plain.trim()).toBe("9:41");
    expect(marked.startsWith(plain)).toBe(true);
    expect(marked.length).toBeGreaterThan(plain.length);
    expect(plain).not.toMatch(dropped);
    expect(marked).not.toMatch(dropped);
  });
});
