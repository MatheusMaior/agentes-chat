import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { clockInSight, onBeat } from "../../src/features/shared/beats";

const MINUTE = 60_000;

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

/** A clock that keeps the time it last read, as `useNow` does. */
function clock(every = MINUTE) {
  let kept = Date.now();
  const reads: number[] = [];
  const start = Date.now();
  const inSight = clockInSight(
    every,
    () => kept,
    () => {
      kept = Date.now();
      reads.push(kept - start);
    },
  );
  return { reads, inSight };
}

describe("the clocks of a screen", () => {
  test("those of one pace read on one beat, so a screen with several is drawn once", () => {
    const at: string[] = [];
    const offRows = onBeat(MINUTE, () => at.push(`rows ${Date.now()}`));
    jest.advanceTimersByTime(20_000);
    // A widget arrives 20 s later: it joins the beat, never one of its own.
    const offWidget = onBeat(MINUTE, () => at.push(`widget ${Date.now()}`));
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(MINUTE * 2 - 20_000);
    expect(at).toHaveLength(4);
    expect(new Set(at.slice(0, 2).map((x) => x.split(" ")[1])).size).toBe(1);
    expect(new Set(at.slice(2).map((x) => x.split(" ")[1])).size).toBe(1);
    offRows();
    expect(jest.getTimerCount()).toBe(1);
    offWidget();
    // Nobody on it: no timer is left behind.
    expect(jest.getTimerCount()).toBe(0);
  });

  test("each pace has its own beat", () => {
    const seen = { second: 0, minute: 0 };
    const off = [onBeat(1000, () => seen.second++), onBeat(MINUTE, () => seen.minute++)];
    jest.advanceTimersByTime(MINUTE);
    expect(seen).toEqual({ second: 60, minute: 1 });
    for (const stop of off) stop();
    expect(jest.getTimerCount()).toBe(0);
  });

  test("one that leaves in the middle of a beat is not told, and the others are", () => {
    const told: string[] = [];
    let offSecond = () => {};
    const offFirst = onBeat(1000, () => told.push("first"));
    offSecond = onBeat(1000, () => told.push("second"));
    offFirst();
    jest.advanceTimersByTime(1000);
    offSecond();
    expect(told).toEqual(["second"]);
  });

  test("a glance at another tab and back reads nothing, and the time it keeps never grows older than its pace", () => {
    const c = clock();
    c.inSight(true);
    jest.advanceTimersByTime(20_000);
    c.inSight(false);
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(5000);
    c.inSight(true);
    expect(c.reads).toEqual([]);
    // Read at 0: the next read is due at one minute, 35 s after coming back.
    jest.advanceTimersByTime(35_000);
    expect(c.reads).toEqual([MINUTE]);
    jest.advanceTimersByTime(MINUTE);
    expect(c.reads).toEqual([MINUTE, 2 * MINUTE]);
    c.inSight(false);
  });

  test("away for longer than its pace, it reads as it comes back", () => {
    const c = clock();
    c.inSight(true);
    c.inSight(false);
    jest.advanceTimersByTime(10 * MINUTE);
    expect(c.reads).toEqual([]);
    c.inSight(true);
    expect(c.reads).toEqual([10 * MINUTE]);
    jest.advanceTimersByTime(MINUTE);
    expect(c.reads).toEqual([10 * MINUTE, 11 * MINUTE]);
    // Told twice that it is in sight, it keeps the one beat.
    c.inSight(true);
    jest.advanceTimersByTime(MINUTE);
    expect(c.reads).toHaveLength(3);
    c.inSight(false);
    expect(jest.getTimerCount()).toBe(0);
  });
});
