import { expect, test } from "bun:test";
import { createLineFace, lineLeft } from "../../src/features/chat/line-leaves";
import { passRoom } from "../../src/features/chat/scroll";

test("a reply takes its line's place: the line fades out where it stood, and no room is left behind", () => {
  // The reply's row counted before it is measured, then at its own height: the line keeps to where it was.
  const first = lineLeft(60, 147);
  expect(first).toEqual({ risen: 147, room: 0 });
  expect(lineLeft(60, 173, first)).toEqual({ risen: 173, room: 0 });
});

test("with nothing to take its place, the line's whole room stays for the list to come down over", () => {
  expect(lineLeft(60, 0)).toEqual({ risen: 0, room: 60 });
  // A row that went away with it leaves no more than the line's own room.
  expect(lineLeft(60, -26)).toEqual({ risen: -26, room: 60 });
});

test("something shorter than the line leaves the rest of its room, which only ever shrinks", () => {
  const mark = lineLeft(60, 26);
  expect(mark).toEqual({ risen: 26, room: 34 });
  // The list came down over it: a row that comes in after, however short, never brings it back.
  const gone = { ...mark, room: 0 };
  expect(lineLeft(60, 40, gone)).toEqual({ risen: 40, room: 0 });
});

test("with Reduce Motion no room is kept: nothing glides", () => {
  expect(lineLeft(60, 0, null, true)).toEqual({ risen: 0, room: 0 });
  expect(lineLeft(60, 26, null, true)).toEqual({ risen: 26, room: 0 });
});

test("a reply starts with the face its line had: the one leading it, or leading it until this step", () => {
  let now = 1000;
  const face = createLineFace(() => now);
  expect(face.has("otto")).toBe(false);
  face.shows("otto");
  expect(face.has("otto")).toBe(true);
  expect(face.has("tito")).toBe(false);
  // The run ends in the render that brings the reply, whose row is drawn right after.
  face.shows(null);
  expect(face.has("otto")).toBe(true);
  // Someone with no id is never that face.
  expect(face.has(null)).toBe(false);
  now += 900;
  expect(face.has("otto")).toBe(false);
});

test("another agent at the head of the line: the reply of the one before it still starts with its own face", () => {
  const face = createLineFace(() => 1000);
  face.shows("otto");
  face.shows("tito");
  expect(face.has("otto")).toBe(true);
  expect(face.has("tito")).toBe(true);
});

/** A list told where it is on each frame, `over` points of it above the screen, and what was asked of it. */
function pass(room: number, downs: (number | undefined)[], { stopAt = -1, over = 900 } = {}) {
  const asked: string[] = [];
  let at = 0;
  let next: (() => void) | null = null;
  const stop = passRoom(
    room,
    {
      over: () => over,
      gap: () => downs[Math.min(at, downs.length - 1)],
      go: () => asked.push(`go@${at}`),
      there: () => asked.push(`there@${at}`),
    },
    (run) => {
      next = run;
    },
  );
  while (next) {
    const run: () => void = next;
    next = null;
    if (at === stopAt) stop();
    at++;
    run();
  }
  return asked;
}

test("the list comes down over the room in one glide, and the room goes once it is past it", () => {
  expect(pass(60, [0, 0, 12, 31, 52, 59.6, 60])).toEqual(["go@0", "there@5"]);
});

test("a list already that far up, or gone, has nothing to come down over", () => {
  expect(pass(60, [60])).toEqual(["there@0"]);
  expect(pass(60, [340])).toEqual(["there@0"]);
  expect(pass(60, [undefined])).toEqual(["there@0"]);
  expect(pass(0, [0])).toEqual(["there@0"]);
});

test("a few messages, all in sight, have nowhere to come down from: the room goes at once", () => {
  expect(pass(60, [0], { over: 0 })).toEqual(["there@0"]);
  expect(pass(60, [0], { over: 40 })).toEqual(["there@0"]);
});

test("a list that never says it moved is let be, and one called off is never told", () => {
  expect(pass(60, [0])).toEqual(["go@0", "there@60"]);
  expect(pass(60, [0, 0, 20, 60], { stopAt: 1 })).toEqual(["go@0"]);
});
