import { afterAll, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { controls, ORG_ID, phone, press, settle, show, until } from "../render";

/** The screen in front, as the router tells it. */
let front = "chat";
const fronts = new Set<() => void>();
const goes = (key: string) =>
  act(async () => {
    front = key;
    for (const told of fronts) told();
  });
type Said = { data?: { closing: boolean } };
let listeners: (screen: object) => Record<"transitionStart" | "gestureCancel", (e: Said) => void>;
const router = await import("expo-router");
mock.module("expo-router", () => ({
  ...router,
  useRootNavigationState: () => {
    const key = useSyncExternalStore(
      (told) => {
        fronts.add(told);
        return () => void fronts.delete(told);
      },
      () => front,
    );
    return { routes: [{ key }] };
  },
  Stack: Object.assign((props: { screenListeners: typeof listeners }) => {
    listeners = props.screenListeners;
    return null;
  }, router.Stack),
}));
mock.module("expo-status-bar", () => ({ StatusBar: () => null }));
mock.module("react-native-pager-view", () => ({ default: ({ children }: { children: ReactNode }) => children }));

const native = await import("react-native");
const AccessibilityInfo = { ...native.AccessibilityInfo, isReduceMotionEnabled: async () => false };
mock.module("react-native", () => ({ ...native, AccessibilityInfo }));

/** The UI thread: what it draws each frame, the picture's tile, and whether its views are still there. */
const reactions = new Set<() => void>();
let gone = false;
let tileShown = true;
let measured = 0;
const touched = () => {
  if (gone) throw new Error("the view went away");
};
const frame = () =>
  act(async () => {
    for (const run of reactions) run();
  });
const reanimated = await import("react-native-reanimated");
mock.module("react-native-reanimated", () => ({
  ...reanimated,
  useReducedMotion: () => false,
  useAnimatedRef: () => useState(() => Object.assign(() => {}, { value: 1 }))[0],
  measure: () => {
    measured++;
    touched();
    return { pageX: 0, pageY: 0, width: 100, height: 100 };
  },
  setNativeProps: (_ref: unknown, { opacity }: { opacity: number }) => {
    touched();
    tileShown = opacity === 1;
  },
  useAnimatedReaction: (read: () => unknown, react: (now: unknown, before: unknown) => void) => {
    const latest = useRef({ read, react, before: null as unknown });
    Object.assign(latest.current, { read, react });
    useEffect(() => {
      const run = () => {
        const { current: it } = latest;
        const now = it.read();
        it.react(now, it.before);
        it.before = now;
      };
      reactions.add(run);
      return () => void reactions.delete(run);
    }, []);
  },
}));
type Touch = { x: number; y: number; width: number; height: number };
let touch: { onTap: (at: Touch) => void; onLongPress: (at: Touch) => void } | undefined;
mock.module("../../src/features/files/ZoomPicture", () => ({
  PageWait: () => null,
  ZoomPicture: (props: typeof touch) => {
    touch = props;
    return null;
  },
}));
const hooks = await import("../../src/features/live-files/talk/hooks");
const pin = { messageId: "comment", author: { type: "user", id: "u1" }, n: 1, resolved: null, old: false };
const pins = [{ ...pin, selection: { label: "1", mark: { x: 0.5, y: 0.5 } } }];
mock.module("../../src/features/live-files/talk/hooks", () => ({ ...hooks, useMediaPins: () => pins }));

/** Whether it stepped aside, each time it said. */
const asides: boolean[] = [];
const store = await import("../../src/features/lightbox/store");
const { setLightboxAside } = store;
mock.module("../../src/features/lightbox/store", () => ({
  ...store,
  setLightboxAside: (id: number, aside: boolean) => {
    asides.push(aside);
    setLightboxAside(id, aside);
  },
}));

const { MessageFiles } = await import("../../src/features/files/MessageFiles");
const { Lightbox } = await import("../../src/features/lightbox/Lightbox");
const { LEAVE_WAIT_MS } = await import("../../src/features/lightbox/screen");
const { default: MainStack } = await import("../../app/(app)/(main,sheet)/_layout");

/** The phone's clock, which stands still but for `waits`; a minute passes between tests. */
const waits = (ms: number) => setSystemTime(Date.now() + ms);
beforeEach(() => {
  front = "chat";
  gone = false;
  tileShown = true;
  asides.length = measured = 0;
  waits(60_000);
});
afterAll(() => void setSystemTime());

/** A message's picture, opened large. */
async function openPicture(conversation?: () => Promise<unknown>) {
  await show(
    <>
      <MessageFiles files={[{ id: "f1", title: "photo.png", deleted: false }]} />
      <Lightbox />
      <MainStack />
    </>,
    {
      server: ({ artifacts }) => {
        const { get, upload } = artifacts;
        const up = upload(ORG_ID, new File(["x"], "photo.png", { type: "image/png" }));
        artifacts.get = async (orgId) => ({ ...(await get(orgId, (await up).id)), id: "f1" });
        artifacts.download = async () => ({ url: "https://files.example.com/photo.png" }) as never;
        artifacts.conversation = (conversation ?? (async () => ({ channelId: "talk", rootId: "root" }))) as never;
      },
    },
  );
  await settle(8);
  await press(document.querySelector('[aria-label="photo.png"]') as HTMLElement);
  await settle(8);
  await frame();
}
const inSight = () => controls(document.body).includes("Close");
const middle = { x: 0.5, y: 0.5, width: 390, height: 390 };
const corner = { x: 0.1, y: 0.9, width: 390, height: 390 };

test.each([
  ["its conversation's line", () => press(/^Image conversation/)],
  ["a comment's pin", () => act(async () => touch?.onTap(middle))],
  ["a touch held on a spot", () => act(async () => touch?.onLongPress(corner))],
  [
    "the Drive",
    async () => {
      await press("More options");
      await press("View in Drive");
    },
  ],
])("%s opens once per tap, and the picture steps aside only once that screen is in front", async (_what, tap) => {
  await openPicture();
  await tap();
  await until(() => expect(phone.opened).toHaveLength(1));
  // Past what drops a quick double tap on any link.
  waits(LEAVE_WAIT_MS / 2);
  await tap();
  await settle(20);
  expect(phone.opened).toHaveLength(1);
  // Not even for a moment: it would blink, and the screen open under it.
  expect([inSight(), tileShown, asides.includes(true)]).toEqual([true, false, false]);
  await goes("over it");
  await frame();
  expect([inSight(), tileShown]).toEqual([false, true]);
});

test("the picture comes back as its own screen starts to slide in, and goes again if the swipe is let go of", async () => {
  await openPicture();
  await press(/^Image conversation/);
  await until(() => expect(phone.opened).toHaveLength(1));
  await goes("talk");
  const slides = (key: string, move: "transitionStart" | "gestureCancel", closing = false) =>
    act(async () => listeners({ navigation: {}, route: { key } })[move]({ data: { closing } }));
  await slides("talk", "transitionStart", true);
  expect(inSight()).toBe(false);
  await slides("chat", "transitionStart");
  expect(inSight()).toBe(true);
  await slides("chat", "transitionStart", true);
  expect(inSight()).toBe(false);
  await slides("chat", "transitionStart");
  await slides("talk", "gestureCancel");
  expect(inSight()).toBe(false);
  await goes("chat");
  expect(inSight()).toBe(true);
  // Opened again from there, it goes as the first time.
  waits(LEAVE_WAIT_MS / 2);
  await press(/^Image conversation/);
  await until(() => expect(phone.opened).toHaveLength(2));
});

test("a screen the picture didn't ask for, or that comes too late, leaves it in sight", async () => {
  await openPicture();
  await goes("a sheet over it");
  expect(inSight()).toBe(true);
  await goes("chat");
  await press(/^Image conversation/);
  waits(LEAVE_WAIT_MS);
  await goes("something else");
  expect(inSight()).toBe(true);
});

test("a conversation slow to open is asked for once, and can be asked for again once it failed", async () => {
  const answer = Promise.withResolvers<unknown>();
  let asked = 0;
  await openPicture(() => {
    asked++;
    return answer.promise;
  });
  await press(/^Image conversation/);
  waits(LEAVE_WAIT_MS);
  await press(/^Image conversation/);
  expect(asked).toBe(1);
  await act(async () => answer.reject(new Error("no")));
  await settle();
  waits(LEAVE_WAIT_MS);
  await press(/^Image conversation/);
  expect(asked).toBe(2);
});

test("a tile that went away meanwhile breaks nothing: the picture opens and closes where it is", async () => {
  gone = true;
  await openPicture();
  expect([inSight(), measured]).toEqual([true, 1]);
  await press("Close");
  await frame();
  expect([inSight(), measured]).toEqual([false, 2]);
});

test("closed before it had started to grow, it stays closed", async () => {
  const { requestAnimationFrame } = globalThis;
  const waiting: (() => void)[] = [];
  globalThis.requestAnimationFrame = ((go: () => void) => waiting.push(go)) as never;
  await openPicture();
  globalThis.requestAnimationFrame = requestAnimationFrame;
  await press("Close");
  await act(async () => {
    for (const go of waiting) go();
  });
  await frame();
  expect(inSight()).toBe(false);
});
