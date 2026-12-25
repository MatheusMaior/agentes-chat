import { describe, expect, test } from "bun:test";
import "../app-state";
import type { DockMove } from "../../src/features/chat/dock-motion";

// After the mock of React Native, which the kit's measures read the system from.
const { dockArmed, dockFolds, dockGrip, dockMove, dockPull, dockRoom } = await import(
  "../../src/features/chat/dock-motion"
);
const { TOUCH } = await import("../../src/ui/rhythm");

/** The request over the field: how a finger folds it into its pill, how it comes and goes, how tall it gets. */

describe("pulling the card down", () => {
  test("it goes almost with the finger down and barely gives up", () => {
    expect(dockPull(100)).toBe(90);
    expect(dockPull(-100)).toBe(-15);
    expect(dockPull(0)).toBe(0);
  });

  test("past the line it folds when let go, and a finger going back over it keeps the card", () => {
    expect(dockArmed(50, false)).toBe(false);
    expect(dockArmed(51, false)).toBe(true);
    // Trembling on the line never flips it back and forth, nor buzzes twice.
    expect(dockArmed(45, true)).toBe(true);
    expect(dockArmed(40, true)).toBe(false);
  });

  test("a flick down folds it from anywhere, a flick up keeps it", () => {
    expect(dockFolds(false, 501)).toBe(true);
    expect(dockFolds(false, 300)).toBe(false);
    expect(dockFolds(true, 0)).toBe(true);
    expect(dockFolds(true, -600)).toBe(false);
  });

  test("the words take the pull while they fit; once they scroll, only the card's top does", () => {
    expect(dockGrip({ shown: 140, full: 140 })).toBe(140);
    expect(dockGrip({ shown: 260, full: 700 })).toBe(TOUCH);
    // Before it is laid out, and on a card of a line: never less than a finger.
    expect(dockGrip({ shown: 0, full: 0 })).toBe(TOUCH);
  });
});

test("nothing pops in or out: what comes starts out of place, what goes ends there, and it is quicker to go", () => {
  const comes: DockMove[] = ["arrive", "next", "unfold", "pill"];
  const goes: DockMove[] = ["leave", "pass", "fold", "unpill"];
  for (const move of [...comes, ...goes]) {
    const { y, opacity, after = 0, duration, fade } = dockMove(move);
    expect([move, y === 0, opacity, after + duration <= 420, fade <= duration]).toEqual([move, false, 0, true, true]);
    expect([move, dockMove(move).comes]).toEqual([move, comes.includes(move)]);
  }
  const slowest = Math.max(...goes.map((m) => dockMove(m).duration));
  for (const move of comes) expect([move, dockMove(move).duration > slowest]).toEqual([move, true]);
  // From behind the one that left, not from under the field.
  expect(dockMove("next").y).toBeLessThan(0);
  expect(dockMove("arrive").y).toBeGreaterThan(0);
});

test("where one thing is said in another's place, the first falls silent before the second speaks", () => {
  // Answered, the next request's words come on the surface the answered one's left.
  const pass = dockMove("pass").words;
  const next = dockMove("next").words;
  expect(pass && next && pass.after + pass.takes <= next.after).toBe(true);
  // The next one's surface is there by then, so what shows under the one that leaves is never the conversation.
  expect(dockMove("next").fade).toBeLessThanOrEqual(dockMove("pass").duration / 2);
  // Folding, the card's words and then the pill; unfolding, the pill and then the card's words.
  const fold = dockMove("fold").words;
  const pill = dockMove("pill");
  expect(fold && fold.after + fold.takes <= (pill.after ?? 0)).toBe(true);
  const unfold = dockMove("unfold").words;
  expect(unfold && dockMove("unpill").duration <= unfold.after).toBe(true);
  // Alone, a card comes and goes with its words.
  expect([dockMove("arrive").words, dockMove("leave").words]).toEqual([undefined, undefined]);
});

test("the card takes at most 45% of what the keyboard leaves, and never less than its title and its keys need", () => {
  expect(dockRoom(874, 0)).toBeCloseTo(393.3);
  expect(dockRoom(874, 336)).toBeCloseTo(242.1);
  expect(dockRoom(667, 300)).toBe(200);
});
