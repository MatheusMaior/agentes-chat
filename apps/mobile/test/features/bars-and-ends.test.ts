import { expect, test } from "bun:test";
import { composerLift, listKeyboardRoom } from "../../src/features/chat/dock-height";
import { afterLayout } from "../../src/features/chat/scroll";

test("a new destination or drag wins over a send or a delayed correction for the dock", () => {
  const queue: (() => void)[] = [];
  const frame = (run: () => void) => queue.push(run);
  const aimed = { current: 1 };
  const moves: string[] = [];
  afterLayout(aimed, () => moves.push("dock"), 2, frame);
  queue.shift()?.();
  expect(moves).toEqual([]);
  aimed.current++;
  queue.shift()?.();
  expect(moves).toEqual([]);
  afterLayout(aimed, () => moves.push("send"), 1, frame);
  aimed.current++;
  afterLayout(aimed, () => moves.push("pin"), 1, frame);
  while (queue.length) queue.shift()?.();
  expect(moves).toEqual(["pin"]);
  afterLayout(aimed, () => moves.push("settled"), 2, frame);
  queue.shift()?.();
  expect(moves).toEqual(["pin"]);
  queue.shift()?.();
  expect(moves).toEqual(["pin", "settled"]);
});

test("the dock's lift and the list's keyboard room agree for every reading of the same keyboard", () => {
  // A keyboard of 336 points, the composer's padding hiding 26 behind it: both 310.
  expect(composerLift(-336, 1, 26)).toBe(310);
  expect(listKeyboardRoom(336, 336, 26)).toBe(310);
  // Gone: nothing.
  expect(composerLift(0, 0, 26)).toBe(0);
  expect(listKeyboardRoom(0, 336, 26)).toBe(0);
  // No offset, or no target yet: the height as is.
  expect(listKeyboardRoom(200, 336, 0)).toBe(200);
  expect(listKeyboardRoom(200, 0, 26)).toBe(200);
  // Part way (the layout guide's reading, its progress against the open height): the same share on both sides.
  expect(composerLift(-168, 0.5, 26)).toBeCloseTo(listKeyboardRoom(168, 336, 26), 6);
  // The suggestion row leaving (360.67 → 320.67 on a 932-point iPhone): the list's end comes down with the dock.
  const gap = composerLift(-320.67, 320.67 / 360.67, 26) - listKeyboardRoom(360.67, 360.67, 26);
  expect(gap).toBeCloseTo(-37.11, 1);
});
