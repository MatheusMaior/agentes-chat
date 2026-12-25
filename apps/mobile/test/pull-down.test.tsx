import { describe, expect, spyOn, test } from "bun:test";
import { useEffect, useState } from "react";
import type Animated from "react-native-reanimated";
import { act } from "../../../packages/ui/node_modules/@testing-library/react";
import { pans, scroll, scrolled } from "./native";
import { on, show } from "./render";

const { useBouncePull, usePulledPage, PullDown } = await import("../src/ui/PullDown");
const { PULL_ARMS, PULL_HOLDS, rubber, unrubber } = await import("../src/ui/pull-down");
const { usePullStage } = await import("../src/ui/pull-stage");
const { heldTouch } = await import("../src/ui/held-touch");
const { useAnimatedRef, useSharedValue } = await import("react-native-reanimated");
const { Text } = await import("../src/ui/Text");

const SCREEN = 844;
/** The finger's way that has the page this far down. */
const wayTo = (down: number) => unrubber(down, SCREEN);

describe("the page under a finger that pulls it", () => {
  test("goes down less and less, and one caught on its way back goes on from where it is", () => {
    const at = [0, 40, 80, 160, 320, 640].map((way) => rubber(way, SCREEN));
    expect(at[0]).toBe(0);
    at.slice(1).reduce((before, now, i) => {
      const share = (now - before) / (i === 0 ? 40 : 40 * 2 ** (i - 1));
      expect(share).toBeGreaterThan(0);
      expect(share).toBeLessThan(0.6);
      return now;
    }, 0);
    for (const down of [1, 30, PULL_HOLDS, 300]) expect(rubber(wayTo(down), SCREEN)).toBeCloseTo(down, 5);
  });
});

/** The list on screen, and what is asked of it: it loads from then on, or has the news at once (`atOnce`). */
async function pulled({ loading = false, atOnce = false } = {}) {
  const got = { asked: 0, down: () => 0, held: () => false, armed: () => false };
  let load: (now: boolean) => void = () => {};
  function List() {
    const [busy, set] = useState(loading);
    load = set;
    const page = usePulledPage();
    const list = useAnimatedRef<Animated.ScrollView>();
    const y = useSharedValue(0);
    got.down = () => page.down.get();
    got.held = () => page.held.get();
    got.armed = () => page.armed.get();
    return (
      <PullDown
        page={page}
        list={list}
        y={y}
        loading={busy}
        onRefresh={() => {
          got.asked++;
          if (!atOnce) set(true);
        }}
        onBegan={() => {}}
        onEnded={() => {}}
      >
        <Text>The list</Text>
      </PullDown>
    );
  }
  await show(<List />);
  const pan = pans.get(on().getByText("The list").closest("[data-gesture]") as Element)?.[0];
  const event = (translationY: number, more = {}) => ({ translationY, absoluteX: 200, velocityY: 0, ...more });
  const finger = {
    down: () => act(async () => pan?.onBegin(event(0))),
    from: (at = 7) => act(async () => pan?.onActivate(event(at))),
    to: (at: number) => act(async () => pan?.onUpdate(event(at))),
    up: (at: number, more = {}) => act(async () => pan?.onDeactivate(event(at, more))),
  };
  return { got, finger, loaded: () => act(async () => load(false)) };
}

describe("Android's list pulled down with the finger", () => {
  test("let go past the mark, it asks for the news once, waits down for them and goes back", async () => {
    const { got, finger, loaded } = await pulled();
    await finger.down();
    await finger.from();
    await finger.to(7 + wayTo(PULL_ARMS - 10));
    expect(got.armed()).toBe(false);
    await finger.to(7 + wayTo(PULL_ARMS + 10));
    expect([got.armed(), got.held(), got.asked]).toEqual([true, true, 0]);
    await finger.up(7 + wayTo(PULL_ARMS + 10));
    expect([got.asked, got.down(), got.held()]).toEqual([1, PULL_HOLDS, false]);
    await loaded();
    expect([got.asked, got.down(), got.armed()]).toEqual([1, 0, false]);
  });

  test("news that are there at once never leave the page down", async () => {
    const { got, finger } = await pulled({ atOnce: true });
    await finger.down();
    await finger.from();
    await finger.to(7 + wayTo(PULL_ARMS + 10));
    await finger.up(7 + wayTo(PULL_ARMS + 10));
    expect([got.asked, got.down(), got.armed()]).toEqual([1, 0, false]);
  });

  test("let go before it, or back over it, nothing is asked and the page goes back", async () => {
    const { got, finger } = await pulled();
    await finger.down();
    await finger.from();
    await finger.to(7 + wayTo(PULL_ARMS + 30));
    await finger.to(7 + wayTo(PULL_ARMS - 20));
    await finger.up(7 + wayTo(PULL_ARMS - 20));
    expect([got.asked, got.down(), got.armed()]).toEqual([0, 0, false]);
  });

  test("a call taken by the system in the middle of it asks for nothing", async () => {
    const { got, finger } = await pulled();
    await finger.down();
    await finger.from();
    await finger.to(7 + wayTo(PULL_ARMS + 30));
    await finger.up(7 + wayTo(PULL_ARMS + 30), { canceled: true });
    expect([got.asked, got.down()]).toEqual([0, 0]);
  });

  test("a finger that goes back past where it began scrolls the list", async () => {
    const { got, finger } = await pulled();
    await finger.down();
    await finger.from();
    await finger.to(60);
    expect(got.down()).toBeGreaterThan(0);
    await finger.to(-43);
    expect(got.down()).toBe(0);
    expect(scrolled.at(-1)?.y).toBe(50);
  });

  test("pulled again while it loads, it asks for nothing more and goes back to where it waits", async () => {
    const { got, finger } = await pulled({ loading: true });
    await finger.down();
    await finger.from();
    await finger.to(7 + wayTo(PULL_ARMS + 60));
    await finger.up(7 + wayTo(PULL_ARMS + 60));
    expect([got.asked, got.down()]).toEqual([0, PULL_HOLDS]);
  });

  test("a finger that held a row, whose menu is over the screen, pulls nothing", async () => {
    const { got, finger } = await pulled();
    await finger.down();
    heldTouch.set(true);
    await finger.from();
    await finger.to(300);
    await finger.up(300);
    expect([got.asked, got.down(), got.held()]).toEqual([0, 0, false]);
  });
});

/** How far under its top the iPhone's list rests. */
const REST = 116;

/** The iPhone's list, under a finger that pulls it `down` from where it rests: what it asks for comes as above. */
async function bounced({ atOnce = false } = {}) {
  const got = { asked: 0, armed: () => false };
  let y: { set: (to: number) => void } = { set: () => {} };
  let load: (now: boolean) => void = () => {};
  function List() {
    const [loading, set] = useState(false);
    load = set;
    const page = usePulledPage();
    const list = useAnimatedRef<Animated.ScrollView>();
    const gone = useSharedValue(0);
    y = gone;
    got.armed = () => page.armed.get();
    useBouncePull({
      page,
      list,
      y: gone,
      rest: REST,
      holds: PULL_HOLDS,
      loading,
      on: true,
      onRefresh: () => {
        got.asked++;
        if (!atOnce) set(true);
      },
    });
    return null;
  }
  await show(<List />);
  /** The list's own event, then the frame after it. */
  const tells = (eventName: string, down: number, more = {}) =>
    act(async () => {
      y.set(-down);
      scroll({ eventName, contentOffset: { x: 0, y: -REST - down }, ...more });
      await new Promise((r) => setTimeout(r, 40));
    });
  const finger = {
    takes: (down = 0) => tells("onScrollBeginDrag", down),
    to: (down: number) => tells("onScroll", down),
    /** `lands`: where the list would come to rest by itself. */
    lets: (down: number, lands = 0) =>
      tells("onScrollEndDrag", down, { targetContentOffset: { x: 0, y: lands - REST } }),
  };
  /** Where the list was sent, counted from its rest. */
  const sent = () => scrolled.map((to) => to.y + REST);
  return { got, finger, loaded: () => act(async () => load(false)), sent };
}

describe("the iPhone's list pulled down with the finger", () => {
  test("it asks for the news under the finger, once, waits down for them and goes back", async () => {
    const { got, finger, loaded, sent } = await bounced();
    await finger.takes();
    await finger.to(PULL_ARMS - 1);
    expect([got.asked, got.armed()]).toEqual([0, false]);
    await finger.to(PULL_ARMS);
    expect([got.asked, got.armed()]).toEqual([1, true]);
    await finger.to(20);
    await finger.to(PULL_ARMS + 60);
    expect([got.asked, sent()]).toEqual([1, []]);
    await finger.lets(PULL_ARMS + 60);
    expect(sent()).toEqual([-PULL_HOLDS]);
    await loaded();
    expect([sent().at(-1), got.armed(), got.asked]).toEqual([0, false, 1]);
  });

  test("a list that only bounces, or is let go short of it, asks for nothing and goes back by itself", async () => {
    const { got, finger, sent } = await bounced();
    await finger.to(PULL_ARMS + 20);
    await finger.takes();
    await finger.to(PULL_ARMS - 20);
    await finger.lets(PULL_ARMS - 20);
    await finger.to(PULL_ARMS + 5);
    expect([got.asked, sent()]).toEqual([0, []]);
  });

  test("flung up once it asked, the list scrolls on", async () => {
    const { got, finger, sent } = await bounced();
    await finger.takes();
    await finger.to(PULL_ARMS + 10);
    await finger.lets(30, 400);
    expect([got.asked, sent()]).toEqual([1, []]);
  });

  test("news that come with the finger still on it, at once or later, never take the page from it", async () => {
    for (const atOnce of [true, false]) {
      const { got, finger, loaded, sent } = await bounced({ atOnce });
      await finger.takes();
      await finger.to(PULL_ARMS + 10);
      if (!atOnce) await loaded();
      await finger.to(PULL_ARMS + 30);
      await finger.lets(PULL_ARMS + 30);
      expect([got.asked, sent()]).toEqual([1, []]);
    }
  });

  test("pulled again while it loads, it asks for nothing more and goes back to where it waits", async () => {
    const { got, finger, sent } = await bounced();
    await finger.takes();
    await finger.to(PULL_ARMS);
    await finger.lets(PULL_ARMS);
    await finger.takes(PULL_HOLDS);
    await finger.to(PULL_HOLDS + 60);
    await finger.lets(PULL_HOLDS + 60);
    expect([got.asked, sent()]).toEqual([1, [-PULL_HOLDS, -PULL_HOLDS]]);
  });

  test("news that come as the finger lets go take the page back, and nothing brings it down again", async () => {
    const { finger, loaded, sent } = await bounced();
    await finger.takes();
    await finger.to(PULL_ARMS + 10);
    let next: FrameRequestCallback = () => {};
    const frames = spyOn(globalThis, "requestAnimationFrame").mockImplementation((run) => {
      next = run;
      return 0;
    });
    await finger.lets(PULL_ARMS + 10);
    await loaded();
    frames.mockRestore();
    await act(async () => next(0));
    expect(sent().at(-1)).toBe(0);
  });

  test("a finger on the page that waits asks for nothing more once the news come under it", async () => {
    const { got, finger, loaded } = await bounced();
    await finger.takes();
    await finger.to(PULL_ARMS);
    await finger.lets(PULL_ARMS);
    await finger.takes(PULL_HOLDS);
    await loaded();
    await finger.to(PULL_HOLDS);
    expect(got.asked).toBe(1);
  });
});

test("news that come at once still have the art away for a while, then back, and only then at rest", async () => {
  const seen: string[] = [];
  let reload: (now: boolean) => void = () => {};
  function Art() {
    const [refreshing, set] = useState(false);
    reload = set;
    const stage = usePullStage(refreshing, true);
    useEffect(() => void seen.push(stage), [stage]);
    return null;
  }
  await show(<Art />);
  const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
  await act(async () => reload(true));
  await act(async () => reload(false));
  await wait(300);
  expect(seen).toEqual(["rest", "away"]);
  await wait(600);
  expect(seen).toEqual(["rest", "away", "back"]);
  await wait(600);
  expect(seen).toEqual(["rest", "away", "back", "rest"]);
});
