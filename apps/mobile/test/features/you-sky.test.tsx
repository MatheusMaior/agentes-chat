import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { act, type ReactNode, useEffect, useImperativeHandle, useState } from "react";
import { COVER_MAX_MS, PUSH_FADE_MS, PUSH_GRACE_MS, START, YOU_SKY_PARAM } from "../../src/features/you-sky/logic";
import { motion } from "../native";
import { settle, show } from "../render";

// biome-ignore lint/suspicious/noExplicitAny: whatever the app hands the native parts
type Any = any;

/** The pull over Chats, the row's own swipe, the app's comings and goings and the screen's, as the phone sends them. */
let pan: Any;
let row: Any;
const rowClosed = jest.fn();
const appStates = new Set<(state: string) => void>();
const fronts = new Set<(front: boolean) => void>();
/** The lift's animation never reaches its end (the phone cut it short). */
let cut = false;

// A mocked module answers for itself from then on: what it had is kept aside first.
const native = { ...(await import("react-native")) };
mock.module("react-native", () => ({
  ...native,
  AppState: {
    currentState: "active",
    addEventListener: (_: string, listener: (state: string) => void) => {
      appStates.add(listener);
      return { remove: () => appStates.delete(listener) };
    },
  },
  // A view that is told its place, the whole window.
  View: (p: Any) => {
    useEffect(() => {
      if (!p.onLayout) return;
      p.ref.current.measureInWindow = (tell: (...box: number[]) => void) => tell(0, 0, 390, 844);
      p.onLayout({});
    }, [p.onLayout, p.ref]);
    return <native.View {...p} />;
  },
}));
const gestures = await import("react-native-gesture-handler");
mock.module("react-native-gesture-handler", () => ({
  ...gestures,
  usePanGesture: (config: Any) => {
    if (config.activeOffsetX?.[1] === START) pan = config;
    return config;
  },
}));
const swipeable = await import("react-native-gesture-handler/ReanimatedSwipeable");
mock.module("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  ...swipeable,
  default: ({ ref, ...p }: Any) => {
    row = p;
    useImperativeHandle(ref, () => ({
      close: () => {
        rowClosed();
        p.onSwipeableClose();
      },
    }));
    return p.children;
  },
}));
const reanimated = { ...(await import("react-native-reanimated")) };
mock.module("react-native-reanimated", () => ({
  ...reanimated,
  withTiming: (to: Any, how?: Any, done?: Any) => (cut ? to : reanimated.withTiming(to, how, done)),
}));
const router = await import("expo-router");
mock.module("expo-router", () => ({
  ...router,
  useIsFocused: () => {
    const [front, setFront] = useState(true);
    useEffect(() => {
      fronts.add(setFront);
      return () => void fronts.delete(setFront);
    }, []);
    return front;
  },
}));

const navigation = { ...(await import("../../src/ui/navigation")) };
const pushed = jest.fn();
mock.module("../../src/ui/navigation", () => ({ ...navigation, router: { push: pushed } }));

const { useSwipeToYouFrame } = await import("../../src/features/you-sky/SwipeToYou");
const { YouSkyCover } = await import("../../src/features/you-sky/YouSkyCover");
const { SwipeRow } = await import("../../src/ui/SwipeRow");

beforeEach(() => {
  pushed.mockClear();
  rowClosed.mockClear();
});
afterEach(() => {
  motion.less = true;
  cut = false;
});

const app = (state: string) => act(async () => appStates.forEach((tell) => void tell(state)));
const front = (is: boolean) => act(async () => fronts.forEach((tell) => void tell(is)));
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
/** A finger pulls this far to the right and lets go. */
const pull = (far: number) =>
  act(async () => {
    const at = (translationX: number) => ({ translationX, velocityX: 0, y: 300, canceled: false });
    pan.onBegin(at(0));
    pan.onActivate(at(1));
    pan.onUpdate(at(far));
    pan.onDeactivate(at(far));
  });
const Chats = ({ children }: { children?: ReactNode }) => useSwipeToYouFrame()?.(children) ?? null;
/** The sky over a screen: nothing a finger or either system's screen reader can land on. */
const sky = () => document.querySelector("[data-untouchable][data-unread]");

test("a swipe that asked for You and didn't get there leaves Chats as it was: the next one works", async () => {
  await show(<Chats />);
  await pull(200);
  expect(pushed).toHaveBeenCalledTimes(1);
  expect(sky()).not.toBeNull();
  // On its way, a second swipe asks for nothing.
  await pull(200);
  expect(pushed).toHaveBeenCalledTimes(1);
  await wait(PUSH_GRACE_MS + 50);
  await pull(200);
  expect(pushed).toHaveBeenCalledTimes(2);
  await app("background");
  await pull(200);
  expect(pushed).toHaveBeenCalledTimes(3);
  await front(false);
  await front(true);
  await pull(200);
  expect(pushed).toHaveBeenCalledTimes(4);
});

test("the sky You opens under goes by itself, and at once when the person leaves, whatever became of its lift", async () => {
  motion.less = false;
  cut = true;
  const open = async () => {
    await show(<YouSkyCover band={120} room={20} />, { params: { [YOU_SKY_PARAM]: "1" } });
    expect(sky()).not.toBeNull();
  };
  await open();
  await app("background");
  expect(sky()).toBeNull();
  await open();
  await front(false);
  expect(sky()).toBeNull();
  await open();
  await wait(COVER_MAX_MS - 500);
  expect(sky()).not.toBeNull();
  await wait(550);
  expect(sky()).toBeNull();
  // Its lift done, there is nothing left of it.
  cut = false;
  await show(<YouSkyCover band={120} room={20} />, { params: { [YOU_SKY_PARAM]: "1" } });
  await wait(PUSH_FADE_MS + 100);
  expect(sky()).toBeNull();
});

test("a right swipe with a row open on its buttons closes the row and goes nowhere; the next one goes to You", async () => {
  const archive = { label: "Archive", icon: "check", color: "#111", ink: "#fff", onAction: () => {} } as const;
  let leave = () => {};
  const List = () => {
    const [there, setThere] = useState(true);
    leave = () => setThere(false);
    return there ? <SwipeRow right={archive}>row</SwipeRow> : null;
  };
  const openRow = () => act(async () => row.onSwipeableWillOpen("left"));
  await show(
    <Chats>
      <List />
    </Chats>,
  );
  await openRow();
  await pull(200);
  expect(rowClosed).toHaveBeenCalledTimes(1);
  // Nothing was pulled on the way: a short swipe after it is a short swipe.
  await pull(20);
  expect(pushed).not.toHaveBeenCalled();
  await pull(200);
  expect(pushed).toHaveBeenCalledTimes(1);
  await app("background");
  // A row that left while open holds nothing back.
  await openRow();
  await act(async () => leave());
  await pull(200);
  expect(pushed).toHaveBeenCalledTimes(2);
  await settle();
});
