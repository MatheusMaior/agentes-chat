import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { createFrameClock } from "../../src/agent/clock";
import { holdWhileOpening } from "../../src/features/chat/opening-hold";

/** Whether the conversation shows, as `listPlaced` tells it. */
function shownStore(shows: boolean) {
  const heard = new Set<() => void>();
  return {
    get: () => shows,
    show() {
      shows = true;
      for (const listener of heard) listener();
    },
    subscribe(listener: () => void) {
      heard.add(listener);
      return () => void heard.delete(listener);
    },
  };
}

describe("what fills idle moments waits for a conversation to show", () => {
  beforeEach(() => void jest.useFakeTimers());
  afterEach(() => void jest.useRealTimers());

  const open = () => {
    const clock = createFrameClock(25);
    const shown = shownStore(false);
    return { clock, shown, leave: holdWhileOpening(shown, clock.holdIdle) };
  };

  test("held from its opening until its rows have settled on screen", () => {
    const { clock, shown } = open();
    expect(clock.idleHeld).toBe(true);
    jest.advanceTimersByTime(1500);
    expect(clock.idleHeld).toBe(true);
    shown.show();
    jest.advanceTimersByTime(399);
    expect(clock.idleHeld).toBe(true);
    jest.advanceTimersByTime(1);
    expect(clock.idleHeld).toBe(false);
  });

  test("one that never shows (no network) lets go by itself, and leaving it lets go at once", () => {
    const waiting = open();
    jest.advanceTimersByTime(4000);
    expect(waiting.clock.idleHeld).toBe(false);
    const left = open();
    left.leave();
    expect(left.clock.idleHeld).toBe(false);
    // Shown after that, it holds nothing again.
    left.shown.show();
    expect(left.clock.idleHeld).toBe(false);
  });

  test("agents at work keep moving meanwhile, and one already on screen holds nothing", () => {
    const { clock } = open();
    expect(clock.still).toBe(false);
    const other = createFrameClock(25);
    holdWhileOpening(shownStore(true), other.holdIdle);
    expect(other.idleHeld).toBe(false);
  });
});
