import { afterEach, expect, jest, test } from "bun:test";
import { welcomeClock } from "@agenteschat/client/lib/welcome";

afterEach(() => jest.useRealTimers());

test("its clock: nothing before a touch, 8 s after one, held by a finger, gone 2 s after the finger lifts", () => {
  jest.useFakeTimers();
  let finger = false;
  let closed = 0;
  const clock = welcomeClock(
    () => closed++,
    () => finger,
  );
  jest.advanceTimersByTime(60_000);
  expect([closed, clock.running()]).toEqual([0, false]);
  clock.used();
  // A finger on the card when the 8 s come: it stays while the finger does.
  jest.advanceTimersByTime(7_000);
  finger = true;
  jest.advanceTimersByTime(5_000);
  expect(closed).toBe(0);
  // Lifted, it waits 2 s; the finger back within them holds it again.
  finger = false;
  clock.left();
  jest.advanceTimersByTime(1_900);
  finger = true;
  jest.advanceTimersByTime(5_000);
  expect(closed).toBe(0);
  finger = false;
  clock.left();
  jest.advanceTimersByTime(1_900);
  expect(closed).toBe(0);
  jest.advanceTimersByTime(100);
  expect([closed, clock.running()]).toEqual([1, false]);
  // Once, whatever comes after.
  clock.used();
  clock.left();
  jest.advanceTimersByTime(60_000);
  expect(closed).toBe(1);
});

test("a finger lifted before the 8 s: it goes at 8 s, or 2 s after the lift when that comes later", () => {
  jest.useFakeTimers();
  for (const [liftAt, closesAt] of [
    [3_000, 8_000],
    [7_000, 9_000],
  ] as const) {
    let closed = 0;
    let finger = true;
    const clock = welcomeClock(
      () => closed++,
      () => finger,
    );
    clock.used();
    jest.advanceTimersByTime(liftAt);
    finger = false;
    clock.left();
    jest.advanceTimersByTime(closesAt - liftAt - 1);
    expect([liftAt, closed]).toEqual([liftAt, 0]);
    jest.advanceTimersByTime(1);
    expect([liftAt, closed]).toEqual([liftAt, 1]);
  }
});
