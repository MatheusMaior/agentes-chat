import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { workAuraWidth } from "@agenteschat/ui/agent/aura";
import { keepSameRows, sameItems } from "../../src/features/chat/logic";
import { replyArmed, replyOnRelease, returnVelocity } from "../../src/features/chat/pull";
import { swipeInsets } from "../../src/ui/swipe";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");
/** The text from `from` up to `to` (or the end). */
const between = (text: string, from: string, to?: string) => {
  const at = text.indexOf(from);
  expect(at).toBeGreaterThanOrEqual(0);
  return text.slice(at, to ? text.indexOf(to, at + from.length) : undefined);
};

describe("swiping a message to answer it", () => {
  test("crossing once arms once, even if the finger trembles near the threshold", () => {
    let armed = false;
    const states = [20, 51, 52, 49, 53, 40, 39, 49, 52].map((x) => {
      armed = replyArmed(x, armed);
      return armed;
    });
    expect(states).toEqual([false, false, true, true, true, true, false, false, true]);
  });

  test("only a committed release or a forward flick answers, including the final sample", () => {
    expect(replyOnRelease(45, 0, true, false)).toBe(true);
    expect(replyOnRelease(39, -400, true, false)).toBe(false);
    expect(replyOnRelease(21, 400, false, false)).toBe(true);
    expect(replyOnRelease(21, 300, false, false)).toBe(false);
    expect(replyOnRelease(21, -900, false, false)).toBe(false);
    expect(replyOnRelease(-1, 900, false, false)).toBe(false);
    expect(replyOnRelease(80, 900, true, true)).toBe(false);
    expect(replyOnRelease(21, 900, false, true)).toBe(false);
  });

  test("sideways pulls leave room for system gestures and release toward rest", () => {
    expect(swipeInsets(false)).toEqual({ left: -24 });
    expect(swipeInsets(true)).toEqual({ left: -32, right: -32 });
    expect(returnVelocity(2000)).toBe(0);
    expect(returnVelocity(-400)).toBe(-400);
    expect(returnVelocity(-5000)).toBe(-1200);
  });
});

describe("the conversation's rows", () => {
  test("a row holding the same as before is the same object, and an unchanged list is the same array", () => {
    type Row = { key: string } & Record<string, unknown>;
    const m1 = { id: "1" };
    const m2 = { id: "2" };
    const first: Row = { key: "a", kind: "message", message: m1, grouped: false };
    const second: Row = { key: "b", kind: "message", message: m2, grouped: true };
    const prev: Row[] = [first, second];
    // Rebuilt with nothing changed: the very same array.
    expect(keepSameRows(prev, [{ ...first }, { ...second }])).toBe(prev);
    // One row changed, one added: the others stay the objects they were.
    const edited: Row = { ...second, message: { id: "2", body: "edited" } };
    const added: Row = { key: "c", kind: "wait", wait: {} };
    const kept = keepSameRows(prev, [{ ...first }, edited, added]);
    expect(kept[0]).toBe(first);
    expect(kept[1]).toBe(edited);
    expect(kept[2]).toBe(added);
    // A field gained is a change.
    expect(keepSameRows(prev, [{ ...first, newTurn: true }, second])[0]).not.toBe(first);
    const fresh = [edited];
    expect(keepSameRows([], fresh)).toBe(fresh);
  });

  test("the same items in the same order keep the earlier array", () => {
    const a = { runId: "a" };
    const b = { runId: "b" };
    const prev = [a, b];
    expect(sameItems(prev, [a, b])).toBe(prev);
    const moved = [b, a];
    expect(sameItems(prev, moved)).toBe(moved);
    const fresh = [a, { runId: "b" }];
    expect(sameItems(prev, fresh)).toBe(fresh);
  });
});

describe("the working line", () => {
  const lines = src("features/chat/LiveRows.tsx");

  test("the aura is never clipped or into a name: the line and the pinned strip have room", () => {
    // The working line clips nothing (its 24-point face in a 28-point line).
    const pill = between(lines, "  pill: {", "},");
    expect(pill).not.toContain("overflow");
    // The pinned strip scrolls (it clips at its top) and its names sit under the faces.
    const strip = src("features/chats/PinnedStrip.tsx");
    const num = (re: RegExp) => Number(strip.match(re)?.[1]);
    // How far past the face its aura reaches: its line's width.
    const width = workAuraWidth(num(/const FACE = (\d+);/));
    const above = num(/strip: \{[^}]*paddingTop: (\d+)/) + num(/itemIn: \{[^}]*paddingVertical: (\d+)/);
    expect(above).toBeGreaterThanOrEqual(width);
    // Under the face: the gap and the footnote's room over its capitals (18-point line, 13-point text) clear it.
    expect(num(/itemIn: \{[^}]*gap: (\d+)/) + 4).toBeGreaterThanOrEqual(width);
  });
});
