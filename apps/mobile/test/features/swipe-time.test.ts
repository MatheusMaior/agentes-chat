import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { giveWay, pullOf, rubberband, TIME_REVEAL, timeShown } from "../../src/features/chat/pull";
import { chatScreenSource } from "./chat-screen-source";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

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
    const row = src("features/chat/MessageRow.tsx");
    expect(row).toContain("spare={ROW_BODY_INSET.bubbles.right - BUBBLES_EDGE}");
    // A card fills its row even when its opening words are short, including before the first measurement.
    expect(giveWay(TIME_REVEAL, 298, 100, 24)).toBe(0);
    expect(giveWay(TIME_REVEAL, 298, null, 24)).toBe(40);
    expect(giveWay(TIME_REVEAL, 0, null, 24)).toBe(40);
    expect(giveWay(20, 298, null, 24)).toBe(0);
    expect(row).toContain('me: { paddingLeft: 64, paddingRight: BUBBLES_EDGE, alignItems: "flex-end" },');
  });

  test("bubbles hold no time and no mark: the pull shows them, beside every bubble", () => {
    const row = src("features/chat/MessageRow.tsx");
    expect(row).not.toContain("styles.stamp");
    expect(row).not.toContain("bubbleLine");
    // Mine slides over with the pull; its time and what became of it come in at the edge.
    expect(row).toContain("<SwipeSlide on={bubbled} style={styles.meSlide}>");
    expect(row).toContain("<ReceiptMark message={m} mine receipt={receipt} seenBy={seenBy} />\n        </SwipeTime>");
    // Someone else's has its time there too, and gives way, face and body together, only when too wide.
    expect(row).toMatch(/\{hasBubble \|\| compact \? \(\s+<SwipeTime>/);
    expect(row).toContain("<View onLayout={inBubble ? lane.onArea : undefined}>");
    expect(row).toContain("lane.onBubble?.(e);");
    // Face and body move as one (`RowLanes`): giving way in bubbles while the row is a bubble, sliding in compact, and
    // no style on the UI thread in the looks that hold their time.
    expect(row).toContain('move={bubbled ? "giveWay" : compact ? "slide" : null}');
    expect(row).toContain("bodyStyle={[styles.body, { gap: rhythm.part }]}");
    const lanes = src("features/chat/swipe-time.tsx");
    expect(lanes).toContain("const moved = bubble ? giveWay.style : undefined;");
    expect(lanes).toContain('children(bubble === "text" ? giveWay : STILL_LANE)');
    expect(lanes).toContain("<Animated.View style={[bodyStyle, slide]}>{children(STILL_LANE)}</Animated.View>");
    expect(lanes).toContain("<View style={bodyStyle}>{children(STILL_LANE)}</View>");
    // A row that isn't a bubble or compact, or one of mine, mounts none of the pull's styles.
    expect(row).not.toContain("useGiveWay(");
    expect(row).not.toContain("useSwipeSlide(");
    expect(lanes).toContain("return on && slide ? (");
    expect(lanes).toContain("const motion = usePullStyles(pull);");
    expect(lanes).toContain("const shown = useContext(PullStyles)?.shown;");
  });

  test("the pull takes only a leftward drag, and lets go with a spring at the finger's speed", () => {
    const swipe = src("features/chat/swipe-time.tsx");
    expect(swipe).toContain("activeOffsetX: [-20, 1e6],");
    // Right (a reply's swipe) or up and down (the scroll) first: it steps aside.
    expect(swipe).toContain("failOffsetX: [-1e6, 8],");
    expect(swipe).toContain("failOffsetY: [-8, 8],");
    // Reduce Motion: a short ease, no spring.
    expect(swipe).toContain("withTiming(0, { duration: 150, easing: EASE_OUT })");
    // The times take no touch.
    expect(swipe).toContain('<Animated.View pointerEvents="none" style={[styles.time, shown]}>');
    // On where messages hold no time (bubbles, compact), over the whole list.
    const chat = chatScreenSource();
    expect(chat).toContain("const timePan = useSwipeTimePan(timePull, timesOnPull(rowLook.style), stillRows);");
    expect(chat).toContain("<SwipeTimeFrame pull={timePull} gesture={timePan}>");
  });
});
