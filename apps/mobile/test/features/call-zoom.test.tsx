import { afterEach, expect, mock, test } from "bun:test";
import type { DesktopStatus } from "@agenteschat/client";
import { NO_MARKS } from "@agenteschat/client/lib/call-room";
import { act, useEffect } from "react";
import { fakeBrowserOf } from "../../../web/test/fake-api";
import { ADA_ID, press, pressAction, pressable, seedState, settle, show, until, words } from "../render";

/** The stream's page, live from its first moment, and how many were opened. */
let opened = 0;
let resize: (width: number, height: number) => void = () => {};
function ScreenPage({ onEvent }: { onEvent: (event: object) => void }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once, as the page does
  useEffect(() => {
    opened += 1;
    resize = (width, height) => onEvent({ type: "size", width, height });
    onEvent({ type: "ready" });
    onEvent({ type: "view", state: "live" });
  }, []);
  return null;
}
mock.module("../../src/features/computer/ScreenPage", () => ({ ScreenPage, reportStuck: () => {} }));
// The agent's own pointer over its screen moves by another animated style.
mock.module("../../src/features/computer/AgentPointer", () => ({ DesktopAgentPointer: () => null }));

type Gesture = Record<string, (e: object) => void> & { enabled?: boolean; numberOfTaps?: number; maxPointers?: number };
let gestures: Record<"tap" | "double" | "pinch" | "pan", Gesture>;
const handler = await import("react-native-gesture-handler");
mock.module("react-native-gesture-handler", () => ({
  ...handler,
  useTapGesture: (g: Gesture) => {
    gestures = { ...gestures, [g.numberOfTaps === 2 ? "double" : "tap"]: g };
    return {};
  },
  usePinchGesture: (g: Gesture) => {
    gestures = { ...gestures, pinch: g };
    return {};
  },
  usePanGesture: (g: Gesture) => {
    if (g.maxPointers === 1) gestures = { ...gestures, pan: g };
    return {};
  },
}));
let placed: () => { transform: { translateX?: number; translateY?: number; scale?: number }[] };
const reanimated = await import("react-native-reanimated");
const { useAnimatedStyle } = reanimated;
mock.module("react-native-reanimated", () => ({
  ...reanimated,
  useAnimatedStyle: (now: typeof placed) => {
    if (JSON.stringify(now()).includes('"translateX"')) placed = now;
    return useAnimatedStyle(now as never);
  },
}));
const { tilesOf } = await import("../../src/features/calls/logic");
const { SharedScreen } = await import("../../src/features/calls/SharedScreen");
afterEach(() => mock.restore());

const at = () => {
  const now = Object.assign({}, ...placed().transform) as { translateX: number; translateY: number; scale: number };
  return { x: Math.round(now.translateX), y: Math.round(now.translateY), scale: now.scale };
};
const fire = (gesture: Gesture, on: string, e: object) => act(async () => gesture[on]?.(e));

async function shared(desktop: Partial<DesktopStatus> = {}) {
  opened = 0;
  const gone = mock(() => {});
  const watched: string[] = [];
  const member = {
    identity: `a:${ADA_ID}`,
    speaking: false,
    mic: true,
    camera: false,
    screen: true,
    attributes: {},
    marks: NO_MARKS,
  };
  const call = { participants: [{ kind: "agent", id: ADA_ID, state: "in", voice: "live", sharing: true }] };
  const tile = tilesOf(call as never, [member as never], "u-walter").find((x) => x.id === ADA_ID);
  if (!tile) throw new Error("no tile");
  const state = seedState();
  await show(
    <SharedScreen tile={tile} viewer="u:u-walter" onWatch={(id) => watched.push(id)} onLive={() => {}} onGone={gone} />,
    {
      state,
      server: (api) =>
        void fakeBrowserOf
          .get(api)
          ?.desktops.set(ADA_ID, { available: true, reason: null, running: true, canControl: true, ...desktop }),
    },
  );
  const name = "Watch Ada's screen";
  if (desktop.viaCall) await until(() => expect(words()).toContain("Ada"));
  else await until(() => expect(pressable(name)).not.toBeNull());
  return { watched, name, gone };
}

test("a double tap zooms the shared screen in where it lands and back; one tap still opens the agent's computer", async () => {
  const { watched, name } = await shared();
  expect(at()).toEqual({ x: 0, y: 0, scale: 1 });
  await fire(gestures.double, "onDeactivate", { x: 0, y: 0 });
  // Its own top left corner stays under the finger: the picture moved by half its size each way.
  expect(at().scale).toBe(2);
  expect(at().x).toBeGreaterThan(0);
  expect(at().y).toBeGreaterThan(0);
  expect(watched).toEqual([]);
  await fire(gestures.tap, "onDeactivate", { x: 10, y: 10 });
  expect(watched).toEqual([ADA_ID]);
  await fire(gestures.double, "onDeactivate", { x: 50, y: 50 });
  expect(at()).toEqual({ x: 0, y: 0, scale: 1 });
  await press(name);
  expect(watched).toEqual([ADA_ID, ADA_ID]);
});

test("a screen seen only through the call zooms too, and a tap opens no computer; hidden there, the tiles have the stage", async () => {
  const { watched, name, gone } = await shared({ canControl: false, viaCall: true });
  await until(() => expect(opened).toBe(1));
  await settle();
  expect(pressable(name)).toBeNull();
  await fire(gestures.tap, "onDeactivate", { x: 10, y: 10 });
  expect(watched).toEqual([]);
  await fire(gestures.double, "onDeactivate", { x: 0, y: 0 });
  expect(at().scale).toBe(2);
  expect(gone).not.toHaveBeenCalled();
  const hidden = await shared({ available: false, reason: "busy_elsewhere", canControl: false, viaCall: true });
  await until(() => expect(hidden.gone).toHaveBeenCalled());
});

test("a pinch goes from the whole picture to 4 times it, and one finger moves it only once zoomed", async () => {
  await shared();
  expect(gestures.pan.enabled).toBe(false);
  await fire(gestures.pinch, "onActivate", { focalX: 0, focalY: 0 });
  await fire(gestures.pinch, "onUpdate", { focalX: 0, focalY: 0, scale: 20 });
  await fire(gestures.pinch, "onDeactivate", {});
  await fire(gestures.pinch, "onFinalize", {});
  expect(at().scale).toBe(4);
  await fire(gestures.pinch, "onActivate", { focalX: 0, focalY: 0 });
  await fire(gestures.pinch, "onUpdate", { focalX: 0, focalY: 0, scale: 0.01 });
  await fire(gestures.pinch, "onDeactivate", {});
  await fire(gestures.pinch, "onFinalize", {});
  expect(at()).toEqual({ x: 0, y: 0, scale: 1 });
});

test("a screen reader zooms in, out and back; another screen shows whole, over the same stream", async () => {
  const { name } = await shared();
  await pressAction(name, "Zoom in");
  await pressAction(name, "Zoom in");
  expect(at().scale).toBe(2.25);
  await pressAction(name, "Zoom out");
  expect(at().scale).toBe(1.5);
  await pressAction(name, "Fit");
  expect(at().scale).toBe(1);
  await pressAction(name, "Zoom in");
  await act(async () => resize(900, 1600));
  await until(() => expect(at().scale).toBe(1));
  expect(opened).toBe(1);
});
