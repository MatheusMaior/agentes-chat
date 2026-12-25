import { afterAll, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import "./app-state";
import { warmTargetOf } from "../src/features/links/warm-target";

/** What the phone was asked to play, in order. */
const played: string[] = [];
mock.module("expo-haptics", () => ({
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Rigid: "rigid" },
  NotificationFeedbackType: { Success: "success", Warning: "warning", Error: "error" },
  AndroidHaptics: {},
  impactAsync: async (style: string) => void played.push(style),
  selectionAsync: async () => void played.push("selection"),
  notificationAsync: async (type: string) => void played.push(type),
  performAndroidHapticsAsync: async (type: string) => void played.push(type),
}));
const { haptics } = await import("../src/ui/haptics");

describe("a haptic is felt once", () => {
  let now = Date.parse("2026-11-28T12:00:00.000Z");
  const at = (ms: number) => {
    now += ms;
    setSystemTime(new Date(now));
  };
  beforeEach(() => {
    // Far from whatever the test before played.
    at(10_000);
    played.length = 0;
  });
  afterAll(() => setSystemTime());

  test("a toast's success right after the screen's own is one outcome; a tap after a failure goes with it", () => {
    haptics.success();
    at(16);
    haptics.success();
    expect(played).toEqual(["success"]);
    at(1000);
    haptics.error();
    at(20);
    // A toast with no icon reads as done: after a failure it is the same outcome.
    haptics.success();
    haptics.light();
    expect(played).toEqual(["success", "error"]);
  });

  test("a press's tap and its handler's own in the same moment are one touch; a stronger one still plays", () => {
    haptics.light();
    haptics.light();
    haptics.selection();
    expect(played).toEqual(["light"]);
    // The press's tap, then the firm tap of the stop it does.
    haptics.firm();
    expect(played).toEqual(["light", "rigid"]);
    // A hold's own tap after the kit's (`RowPressable`, `PressScale`): one.
    at(1000);
    haptics.medium();
    haptics.light();
    expect(played).toEqual(["light", "rigid", "medium"]);
  });

  test("a tap never hides the outcome that follows it, and taps apart in time all play", () => {
    haptics.light();
    haptics.success();
    expect(played).toEqual(["light", "success"]);
    played.length = 0;
    at(1000);
    // The hold button's ticks, the closest 70 ms apart.
    for (const gap of [0, 190, 150, 120, 90, 70]) {
      at(gap);
      haptics.light();
    }
    expect(played).toHaveLength(6);
  });

  test("a switch is felt as iOS's selection tick, once with a choice told in the same moment", () => {
    haptics.toggle(true);
    haptics.toggle(false);
    haptics.selection();
    expect(played).toEqual(["selection"]);
    at(1000);
    haptics.toggle(false);
    expect(played).toEqual(["selection", "selection"]);
  });
});

describe("the finger landing asks for what a row opens", () => {
  test("the app's hrefs name what their screens read first", () => {
    expect(warmTargetOf("/chat/c1")).toEqual({ kind: "chat", channelId: "c1", threadId: null });
    expect(warmTargetOf("/chat/c1?thread=t1&m=m1")).toEqual({ kind: "chat", channelId: "c1", threadId: "t1" });
    expect(warmTargetOf("/chat/c1?m=m1")).toEqual({ kind: "chat", channelId: "c1", threadId: null });
    expect(warmTargetOf("/chat/c1?thread=c1")).toEqual({ kind: "chat", channelId: "c1", threadId: null });
    expect(warmTargetOf("/agent/a1")).toEqual({ kind: "agent", agentId: "a1" });
    expect(warmTargetOf("/approval/p1")).toEqual({ kind: "approval", approvalId: "p1" });
    expect(warmTargetOf("/issues/42?m=m1")).toEqual({ kind: "issue", number: 42 });
    for (const other of [null, "", "/issues", "/issues/x", "/routines/r1", "/connectors", "/chat/"])
      expect(warmTargetOf(other)).toBeNull();
  });
});
