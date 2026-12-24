import { describe, expect, test } from "bun:test";
import {
  armedAfter,
  keyboardAtRest,
  nextPull,
  PEEK_AT,
  PEEK_REARM,
  PEEK_RISE,
  PEEK_SIZE,
  pastEnd,
  peekAgentOf,
  peekPose,
} from "../../src/features/chat/peek";

describe("how far the conversation is pulled past its end", () => {
  // A conversation taller than the list: 2000 of content in an 800 list over a 120 dock, so it ends at 1320.
  test("0 anywhere above the end, and at the end itself", () => {
    expect(pastEnd(0, 2000, 800, 0, 120)).toBe(0);
    expect(pastEnd(1000, 2000, 800, 0, 120)).toBe(0);
    expect(pastEnd(1320, 2000, 800, 0, 120)).toBe(0);
  });

  test("the keyboard's room is part of the end: the same offset with the keyboard up is not past it", () => {
    // 336 of keyboard over the dock: the end moves down by as much.
    expect(pastEnd(1376, 2000, 800, 0, 120 + 336)).toBe(0);
    expect(pastEnd(1656 + 20, 2000, 800, 0, 120 + 336)).toBe(20);
  });

  test("a conversation shorter than the list ends at its top: any pull up is past it", () => {
    expect(pastEnd(0, 300, 800, 0, 120)).toBe(0);
    expect(pastEnd(30, 300, 800, 0, 120)).toBe(30);
  });
});

describe("what the face follows", () => {
  test("the pull itself while the finger is on the list", () => {
    expect(nextPull(0, 30, true, true)).toBe(30);
    expect(nextPull(30, 70, true, true)).toBe(70);
    expect(nextPull(70, 20, true, true)).toBe(20);
  });

  test("let go, only less of it: the bounce takes it down, a fling bouncing at the end never raises it", () => {
    expect(nextPull(70, 50, false, true)).toBe(50);
    expect(nextPull(50, 0, false, true)).toBe(0);
    expect(nextPull(0, 40, false, true)).toBe(0);
  });

  test("nothing while the keyboard moves with the finger", () => {
    expect(nextPull(30, 60, true, false)).toBe(0);
    expect(keyboardAtRest(0)).toBe(true);
    expect(keyboardAtRest(1)).toBe(true);
    expect(keyboardAtRest(0.5)).toBe(false);
    expect(keyboardAtRest(0.97)).toBe(false);
  });
});

describe("the tap", () => {
  test("once as the pull reaches the line, ready again only back under the lower mark", () => {
    expect(PEEK_AT).toBe(56);
    expect(PEEK_REARM).toBeLessThan(PEEK_AT);
    let armed = false;
    let taps = 0;
    for (const pull of [0, 20, 55, 56, 70, 50, 57, 41, 40, 39, 60, 0]) {
      const next = armedAfter(armed, pull);
      if (next && !armed) taps++;
      armed = next;
    }
    // 56 taps; the wobble down to 40 and up to 70 doesn't; 39 makes it ready again and 60 taps once more.
    expect(taps).toBe(2);
  });
});

describe("where the face stands", () => {
  test("out of sight under the dock's edge at rest, all the way up as the tap comes, and no further", () => {
    expect(peekPose(0, false)).toEqual({ y: PEEK_SIZE, opacity: 0 });
    expect(peekPose(PEEK_AT / 2, false)).toEqual({ y: PEEK_SIZE - PEEK_RISE / 2, opacity: 1 });
    expect(peekPose(PEEK_AT, false)).toEqual({ y: PEEK_SIZE - PEEK_RISE, opacity: 1 });
    expect(peekPose(PEEK_AT * 3, false)).toEqual({ y: PEEK_SIZE - PEEK_RISE, opacity: 1 });
    expect(PEEK_RISE).toBeLessThan(PEEK_SIZE);
  });

  test("it rises slower than the room the pull opens under the last message: it never reaches a message", () => {
    for (const pull of [1, 10, 30, 56, 120]) expect(PEEK_SIZE - peekPose(pull, false).y).toBeLessThanOrEqual(pull);
  });

  test("a slow bounce stays on physical pixels without jumping backwards", () => {
    for (const scale of [2, 3]) {
      let before = PEEK_SIZE;
      for (let pull = 0; pull < PEEK_AT + 2; pull += 0.17) {
        const { y } = peekPose(pull, false, scale);
        expect(Math.abs(y * scale - Math.round(y * scale))).toBeLessThan(0.0001);
        expect(y).toBeLessThanOrEqual(before);
        before = y;
      }
    }
  });

  test("reduced motion: it waits for room, then fades in without moving over the last message", () => {
    expect(peekPose(0, true)).toEqual({ y: PEEK_SIZE - PEEK_RISE, opacity: 0 });
    expect(peekPose(PEEK_RISE, true).opacity).toBe(0);
    expect(peekPose((PEEK_RISE + PEEK_AT) / 2, true)).toEqual({ y: PEEK_SIZE - PEEK_RISE, opacity: 0.5 });
    expect(peekPose(PEEK_AT * 2, true)).toEqual({ y: PEEK_SIZE - PEEK_RISE, opacity: 1 });
  });
});

describe("who peeks", () => {
  const said = (type: string, id: string | null) => ({ author: { type, id } });
  test("a DM's agent, even before it said anything", () => {
    expect(peekAgentOf("a1", [])).toBe("a1");
    expect(peekAgentOf("a1", [said("agent", "a2")])).toBe("a1");
  });
  test("elsewhere the agent who spoke last; nobody where only people talk", () => {
    expect(peekAgentOf(null, [said("agent", "a1"), said("agent", "a2"), said("person", "p1")])).toBe("a2");
    expect(peekAgentOf(null, [said("person", "p1"), said("person", "p2")])).toBeNull();
    expect(peekAgentOf(null, [])).toBeNull();
  });
});
