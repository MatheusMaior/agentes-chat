import { afterAll, beforeEach, expect, test } from "bun:test";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { given, motion, styleOf } from "../native";
import { on, press, pressable, show, words } from "../render";

const { LaunchSplash } = await import("../../src/features/launch/LaunchSplash");
const { foldClock, useTellsDrawn } = await import("../../src/features/launch/fold");
const { FOLDED, LAUNCH } = await import("../../src/features/launch/logic");
const { noteLaunched } = await import("../../src/lib/after-launch");
const { Button } = await import("../../src/ui");

const { less } = motion;
beforeEach(() => {
  motion.less = false;
  foldClock.set(-1);
});
afterAll(() => {
  motion.less = less;
});

const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
/** Its first frame is up by then, and it stayed as long as it does at least. */
const STAYED = 300 + LAUNCH.least + 150;
/** It folded by then. */
const GONE = FOLDED + 500;

function Home() {
  useTellsDrawn();
  return null;
}

/** How far from where it started the agent that opens the app is: the one thing in there that changes size. */
const agentGone = () =>
  [...document.querySelectorAll("div")]
    .map((el) => Object.assign({}, ...([styleOf(el).transform ?? []].flat() as object[])))
    .find((moves) => "scaleX" in moves)?.translateY;

/** Tells how much of what is under it the splash covers as it first draws. */
function FirstFrame({ tells }: { tells: (covers: number) => void }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the first frame alone
  useLayoutEffect(() => tells(styleOf(on().getByLabelText("agentes.chat")).opacity), []);
  return null;
}

interface Opening {
  ready: boolean;
  back?: boolean;
  /** Conversas is what is under it, and that is drawn. */
  home?: boolean;
  drawn?: boolean;
  waiting?: ReactNode;
}

/** The app opening, laid out: what the splash told it, and what changes meanwhile. */
async function opening(first: Opening) {
  const told = { shown: 0, done: 0, covered: Number.NaN };
  let change: (next: Partial<Opening>) => void = () => {};
  function App() {
    const [{ ready, back = false, home = false, drawn = false, waiting = null }, set] = useState(first);
    change = (next) => set((was) => ({ ...was, ...next }));
    return (
      <>
        {drawn ? <Home /> : null}
        <LaunchSplash
          ready={ready}
          home={home}
          back={back}
          waiting={waiting}
          onShown={() => {
            told.shown++;
          }}
          onDone={() => {
            told.done++;
          }}
        />
        <FirstFrame
          tells={(covers) => {
            told.covered = covers;
          }}
        />
      </>
    );
  }
  await show(<App />);
  const splash = on().getByLabelText("agentes.chat");
  await act(async () => given.get(splash)?.onLayout());
  return { told, splash, now: (next: Partial<Opening>) => act(async () => change(next)) };
}

test("over Conversas it stays until that is drawn under it, then folds into it", async () => {
  const { told, now } = await opening({ ready: true, home: true });
  await wait(STAYED);
  expect([told.shown, told.done, foldClock.get()]).toEqual([1, 0, -1]);
  await now({ drawn: true });
  await wait(GONE);
  expect([told.shown, told.done, foldClock.get()]).toEqual([1, 1, FOLDED]);
});

test("a home that is never drawn doesn't hold it", async () => {
  const { told } = await opening({ ready: true, home: true });
  await wait(STAYED);
  await wait(LAUNCH.drawn + 50);
  await wait(GONE);
  expect(told.done).toBe(1);
});

test("late it says why, waiting on the person they can answer, and once ready it goes", async () => {
  let tried = 0;
  const again = () => {
    tried++;
  };
  const { told, now } = await opening({ ready: false });
  await wait(STAYED);
  expect(words()).not.toContain("Connecting");
  await wait(LAUNCH.lineAfter - LAUNCH.least);
  expect(words()).toContain("Connecting");
  await now({ waiting: <Button variant="primary" label="Try again" onPress={again} /> });
  await press("Try again");
  expect([tried, told.done]).toEqual([1, 0]);
  await now({ waiting: null, ready: true });
  await wait(GONE);
  expect([told.shown, told.done]).toEqual([1, 1]);
});

test("the sky that went up to leave room leaves from there: it never comes back down, nor says it's connecting", async () => {
  const panel = <Button variant="primary" label="Try again" onPress={() => {}} />;
  const { now } = await opening({ ready: false, home: true, waiting: panel });
  await wait(STAYED + LAUNCH.lineAfter);
  const up = agentGone();
  expect(up).toBeLessThan(-50);
  await now({ waiting: null, ready: true });
  expect([agentGone(), pressable("Try again")]).toEqual([up, null]);
  expect(words()).not.toContain("Connecting");
});

test("with less motion it fades off without folding or waiting for the home", async () => {
  motion.less = true;
  const { told } = await opening({ ready: true, home: true });
  await wait(STAYED - LAUNCH.least);
  expect([told.shown, told.done, foldClock.get()]).toEqual([1, 1, -1]);
});

test("the app that opens again on another account is covered from the first frame", async () => {
  noteLaunched();
  const { told } = await opening({ ready: false });
  expect(told.covered).toBe(1);
});

test("back over an open app, for a server that stopped answering, it comes in with what the person can do", async () => {
  noteLaunched();
  const panel = <Button variant="primary" label="Try again" onPress={() => {}} />;
  const { told, splash } = await opening({ ready: false, back: true, waiting: panel });
  await wait(50);
  expect(told.covered).toBe(0);
  expect(styleOf(splash).opacity).toBe(1);
  expect(pressable("Try again")).not.toBeNull();
});
