import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFrameClock } from "../src/agent/clock";

function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const intervals = new Map<number, { fn: () => void; ms: number }>();
  return {
    timers: {
      now: () => now,
      setInterval: (fn: () => void, ms: number) => {
        const id = nextId++;
        intervals.set(id, { fn, ms });
        return id;
      },
      clearInterval: (id: unknown) => {
        intervals.delete(id as number);
      },
    },
    advance(ms: number) {
      now += ms;
      for (const i of [...intervals.values()]) i.fn();
    },
    get count() {
      return intervals.size;
    },
    get ms() {
      return [...intervals.values()][0]?.ms;
    },
  };
}

test("the clock runs only while someone listens and the app is active", () => {
  const f = fakeTimers();
  const clock = createFrameClock(25, f.timers);
  expect(clock.running).toBe(false);
  const seen: number[] = [];
  const off = clock.subscribe((t) => seen.push(t));
  expect(clock.running).toBe(true);
  expect(f.ms).toBe(40);
  f.advance(1000);
  expect(seen).toEqual([1]);
  clock.setPaused(true);
  expect(f.count).toBe(0);
  clock.setPaused(false);
  expect(f.count).toBe(1);
  off();
  expect(clock.running).toBe(false);
  expect(f.count).toBe(0);
});

test("one timer for many listeners", () => {
  const f = fakeTimers();
  const clock = createFrameClock(25, f.timers);
  const a = clock.subscribe(() => {});
  const b = clock.subscribe(() => {});
  expect(f.count).toBe(1);
  a();
  expect(f.count).toBe(1);
  b();
  expect(f.count).toBe(0);
});

test("a hold stops the clock until every hold is released (a screen sliding in)", () => {
  const f = fakeTimers();
  const clock = createFrameClock(25, f.timers);
  clock.subscribe(() => {});
  clock.subscribe(() => {}, true);
  const sliding = clock.hold();
  const again = clock.hold();
  expect(f.count).toBe(0);
  sliding();
  // Released twice counts once: the other slide still holds it.
  sliding();
  expect(f.count).toBe(0);
  again();
  expect(f.count).toBe(1);
  // The app's own pause still wins over no holds.
  clock.setPaused(true);
  expect(f.count).toBe(0);
});

test("a list moving holds the idle faces, never an agent at work", () => {
  const f = fakeTimers();
  const clock = createFrameClock(25, f.timers);
  const idle: number[] = [];
  const working: number[] = [];
  clock.subscribe((t) => idle.push(t));
  const stopWork = clock.subscribe((t) => working.push(t), true);
  const scrolling = clock.holdIdle();
  f.advance(1000);
  expect(idle).toEqual([]);
  expect(working).toEqual([1]);
  scrolling();
  // Released twice counts once.
  scrolling();
  f.advance(1000);
  expect(idle).toEqual([2]);
  expect(working).toEqual([1, 2]);
  // Only idle faces listening: a list moving stops the timer itself.
  stopWork();
  clock.holdIdle();
  expect(f.count).toBe(0);
  // A screen sliding in holds the ones at work too.
  clock.subscribe((t) => working.push(t), true);
  expect(f.count).toBe(1);
  const sliding = clock.hold();
  expect(f.count).toBe(0);
  sliding();
  expect(f.count).toBe(1);
  // The faces at work subscribe as such, and both lists hold only the idle ones.
  const avatar = readFileSync(join(import.meta.dir, "../src/agent/AgentAvatar.tsx"), "utf8");
  expect(avatar).toContain('const atWork = mode === "run" || mode === "think";');
  expect(avatar).toContain("return frameClock.subscribe(show, atWork);");
  const live = readFileSync(join(import.meta.dir, "../src/agent/live.tsx"), "utf8");
  expect(live).toContain("if (!release.current) release.current = frameClock.holdIdle();");
  expect(live).toContain("if (!slideRelease) slideRelease = frameClock.hold();");
});

test("whether an agent at work holds still is told at once and on each change, listened to or not", () => {
  const f = fakeTimers();
  const clock = createFrameClock(25, f.timers);
  const seen: boolean[] = [];
  const off = clock.watchStill((still) => seen.push(still));
  expect(seen).toEqual([false]);
  // A list moving never holds it.
  const scrolling = clock.holdIdle();
  expect(seen).toEqual([false]);
  scrolling();
  const sliding = clock.hold();
  const again = clock.hold();
  sliding();
  again();
  clock.setPaused(true);
  clock.setPaused(true);
  clock.setPaused(false);
  expect(seen).toEqual([false, true, false, true, false]);
  // No frame listener: the frames never ran, and holding still was told all the same.
  expect(f.count).toBe(0);
  off();
  clock.hold();
  expect(seen).toHaveLength(5);
  // The UI thread's mirror of it, read by the aura's clock on each frame.
  const live = readFileSync(join(import.meta.dir, "../src/agent/live.tsx"), "utf8");
  expect(live).toContain("export const workStill = makeMutable(false);");
  expect(live).toContain("workStill.value = still;");
  expect(live).not.toContain("workStill.value !==");
});

test("what only decorates is told to rest while a list moves too, once however many hold it", () => {
  const clock = createFrameClock(25, fakeTimers().timers);
  const seen: boolean[] = [];
  const off = clock.watchIdle((held) => seen.push(held));
  const scrolling = clock.holdIdle();
  const sliding = clock.hold();
  scrolling();
  expect(seen).toEqual([false, true]);
  sliding();
  clock.setPaused(true);
  expect(seen).toEqual([false, true, false, true]);
  off();
  clock.setPaused(false);
  expect(seen).toHaveLength(4);
});

test("a face mounting during a push can use its still frame until all holds end", () => {
  const f = fakeTimers();
  const clock = createFrameClock(25, f.timers);
  expect(clock.still).toBe(false);
  const idle = clock.holdIdle();
  expect(clock.still).toBe(false);
  expect(clock.idleHeld).toBe(true);
  const push = clock.hold();
  const frames: number[] = [];
  const stop = clock.subscribe((t) => frames.push(t), true);
  expect(clock.still).toBe(true);
  expect(f.count).toBe(0);
  clock.setPaused(true);
  push();
  expect(clock.still).toBe(true);
  clock.setPaused(false);
  expect(clock.still).toBe(false);
  expect(f.count).toBe(1);
  idle();
  expect(clock.idleHeld).toBe(false);
  stop();
  expect(f.count).toBe(0);
});
