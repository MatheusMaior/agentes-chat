import { afterEach, beforeAll, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { watchSight } from "@agenteschat/ui";
import {
  createVersionWatch,
  MOVE_SPREAD_MS,
  reloadWhenSafe,
  resetVersionReload,
  URGENT_BEHIND,
  URGENT_MOVE_SPREAD_MS,
  type VersionWatch,
} from "../src/lib/app-version";
import { STORAGE_KEYS } from "../src/lib/storage";

/*
 * What a release does to the tabs open at that moment: they all learn of it together, and each loads the new app at a
 * moment of its own. One page plays every tab here: they share who is looking, and each has its own watch and wait.
 */

const MINUTE = 60_000;
const page = (n: number) => `<script type="module" src="/assets/index-${n}.js"></script>`;

let hidden = false;
let focused = true;
let served = 0;
let down = false;
/** Another page answers in the app's place. */
let portal = false;
/** How often a tab asked the server which version it serves. */
let asks = 0;
/** What happens while a tab waits for that answer. */
let meanwhile = () => {};
/** When each tab loaded the new app. */
let moves: number[] = [];
let asking: { stop?: () => void } = {};
let stops: (() => void)[] = [];

beforeAll(() => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  spyOn(document, "hasFocus").mockImplementation(() => focused);
});

beforeEach(() => {
  jest.useFakeTimers();
  hidden = false;
  focused = true;
  served = 0;
  down = false;
  portal = false;
  asks = 0;
  meanwhile = () => {};
  moves = [];
  stops = [watchSight()];
  const reload = spyOn(window.location, "reload").mockImplementation(() => {
    moves.push(Date.now());
    asking.stop?.();
    // The next tab's storage and state are its own.
    sessionStorage.removeItem(STORAGE_KEYS.versionReload);
  });
  stops.push(() => reload.mockRestore());
});

afterEach(() => {
  for (const stop of stops) stop();
  resetVersionReload();
  sessionStorage.clear();
  jest.useRealTimers();
});

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const look = (next: { hidden?: boolean; focused?: boolean }) => {
  hidden = next.hidden ?? hidden;
  focused = next.focused ?? focused;
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event(focused ? "focus" : "blur"));
};
const pass = async (ms: number) => {
  for (let left = ms; left > 0; left -= 1000) {
    jest.advanceTimersByTime(Math.min(1000, left));
    await settle();
  }
};
/** `count` tabs of the app, their waits spread evenly over the whole range. */
const open = (count: number): VersionWatch[] =>
  Array.from({ length: count }, (_, i) => {
    const tab: { stop?: () => void } = {};
    const watch = createVersionWatch({
      loaded: "/assets/index-0.js",
      fetchHtml: async () => {
        asks++;
        meanwhile();
        if (down) throw new Error("502");
        return portal ? "<h1>Sign in to this network</h1>" : page(served);
      },
      onStale: () => {
        tab.stop = reloadWhenSafe(
          watch,
          () => {
            asking = tab;
            return Date.now();
          },
          () => (i + 0.5) / count,
        );
        stops.push(tab.stop);
      },
    });
    return watch;
  });
/** A release: every tab hears of it at once. */
const release = async (tabs: VersionWatch[]) => {
  served++;
  await Promise.all(tabs.map((t) => t.check()));
  await settle();
};
const busiest = (windowMs: number) =>
  Math.max(0, ...moves.map((at) => moves.filter((m) => m >= at && m < at + windowMs).length));

for (const [where, state] of [
  ["out of sight", { hidden: true }],
  ["behind another window", { focused: false }],
] as const)
  test(`tabs ${where} that learn of a release together move over the whole spread`, async () => {
    look(state);
    const tabs = open(120);
    await release(tabs);
    expect(moves).toHaveLength(0);
    await pass(MOVE_SPREAD_MS / 2);
    expect(moves.length).toBeGreaterThan(50);
    expect(moves.length).toBeLessThan(70);
    await pass(MOVE_SPREAD_MS / 2 + 6000);
    expect(moves).toHaveLength(120);
    // 120 tabs over the spread, seen every 5 s.
    expect(busiest(5000)).toBeLessThanOrEqual(2);
  });

test("tabs left idle in sight move one by one too", async () => {
  await pass(3 * MINUTE);
  await release(open(60));
  expect(moves).toHaveLength(0);
  await pass(MOVE_SPREAD_MS + 6000);
  expect(moves).toHaveLength(60);
  expect(busiest(5000)).toBeLessThanOrEqual(1);
});

test("an urgent version spreads over a shorter time, from when it became urgent, for tabs in use too", async () => {
  const tabs = open(60);
  for (let n = 1; n < URGENT_BEHIND; n++) await release(tabs);
  // In use all along: the first wait is over, and nothing moved in front of anyone.
  for (let n = 0; n < 12; n++) {
    await pass(MINUTE);
    window.dispatchEvent(new Event("keydown"));
  }
  expect(moves).toHaveLength(0);
  await release(tabs);
  await pass(20_000);
  expect(moves.length).toBeLessThan(10);
  await pass(URGENT_MOVE_SPREAD_MS);
  expect(moves).toHaveLength(60);
  expect(busiest(5000)).toBeLessThanOrEqual(3);
});

for (const [when, after, within] of [
  ["early in its wait moves within the shorter one", MINUTE, URGENT_MOVE_SPREAD_MS],
  ["near the end of its wait still moves by then", MOVE_SPREAD_MS - MINUTE, MINUTE],
] as const)
  test(`a tab that turns urgent ${when}`, async () => {
    look({ hidden: true });
    const tabs = open(60);
    await release(tabs);
    await pass(after);
    const moved = moves.length;
    expect(moved).toBeLessThan(60);
    while (served < URGENT_BEHIND) await release(tabs);
    expect(moves).toHaveLength(moved);
    await pass(within + 6000);
    expect(moves).toHaveLength(60);
  });

test("a person who came back meanwhile keeps the page, and it moves as soon as they leave it", async () => {
  look({ hidden: true });
  await release(open(1));
  // Longer than the wait for idle, so only the switch to the tab says somebody is there: they read, hands off.
  await pass(4 * MINUTE);
  look({ hidden: false });
  await pass(1.8 * MINUTE);
  expect(moves).toHaveLength(0);
  for (let n = 0; n < 10; n++) {
    window.dispatchEvent(new Event("keydown"));
    await pass(MINUTE);
  }
  expect(moves).toHaveLength(0);
  // Nor does a tab in use ask the server over and over once its wait is through.
  expect(asks).toBe(1);
  look({ hidden: true });
  await settle();
  expect(moves).toHaveLength(1);
});

test("a newer version learned meanwhile doesn't start the wait over", async () => {
  look({ hidden: true });
  const start = Date.now();
  const tabs = open(1);
  await release(tabs);
  await pass(MOVE_SPREAD_MS / 2 - 10_000);
  await release(tabs);
  expect(moves).toHaveLength(0);
  await pass(16_000);
  expect(moves).toHaveLength(1);
  expect((moves[0] as number) - start).toBeLessThanOrEqual(MOVE_SPREAD_MS / 2 + 6000);
});

test("one person's tabs whose waits ended while the computer slept don't move together as it wakes", async () => {
  look({ hidden: true });
  await release(open(10));
  await pass(5000);
  jest.setSystemTime(Date.now() + 8 * 60 * MINUTE);
  await pass(5000);
  expect(moves).toHaveLength(0);
  await pass(MOVE_SPREAD_MS + 6000);
  expect(moves).toHaveLength(10);
  expect(busiest(5000)).toBe(1);
});

for (const [how, asleep, awake] of [
  ["runs only every few minutes", 195_000, 5000],
  ["wakes only for seconds at a time", 15 * MINUTE, 10_000],
] as const)
  test(`a hidden tab the browser ${how} still moves`, async () => {
    look({ hidden: true });
    await release(open(10));
    const start = Date.now();
    while (Date.now() - start < 60 * MINUTE) {
      jest.setSystemTime(Date.now() + asleep);
      await pass(awake);
    }
    expect(moves).toHaveLength(10);
  });

test("a tab whose moment comes while another page answers in the app's place stays as it is", async () => {
  look({ hidden: true });
  await release(open(1));
  portal = true;
  await pass(MOVE_SPREAD_MS);
  expect(moves).toHaveLength(0);
  portal = false;
  await pass(6000);
  expect(moves).toHaveLength(1);
});

test("a tab whose moment comes while the server is restarting waits for it to answer", async () => {
  look({ hidden: true });
  await release(open(1));
  down = true;
  await pass(MOVE_SPREAD_MS);
  expect(moves).toHaveLength(0);
  down = false;
  await pass(6000);
  expect(moves).toHaveLength(1);
});

test("a person who comes back while the tab asks the server keeps the page", async () => {
  look({ hidden: true });
  await release(open(1));
  meanwhile = () => look({ hidden: false });
  await pass(MOVE_SPREAD_MS / 2 + 6000);
  expect(asks).toBe(2);
  expect(moves).toHaveLength(0);
});
