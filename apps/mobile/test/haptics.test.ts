import { expect, mock, test } from "bun:test";
import type * as Module from "../src/ui/haptics";

const felt: string[] = [];
const feels = (name: string) => async (what?: string) => void felt.push([name, what].filter(Boolean).join(" "));
mock.module("expo-haptics", () => ({
  performAndroidHapticsAsync: feels("system"),
  impactAsync: feels("motor"),
  selectionAsync: feels("motor"),
  notificationAsync: feels("motor"),
  ImpactFeedbackStyle: {},
  NotificationFeedbackType: {},
}));

/** What each touch plays on an Android of this API level. */
async function android(level: number) {
  mock.module("react-native", () => ({ Platform: { OS: "android", Version: level } }));
  const played: Record<string, string> = {};
  const feel = async (kind: string, act: (haptics: typeof Module.haptics) => void) => {
    // A module of its own each time: two touches close together count as one.
    const { haptics } = (await import(`../src/ui/haptics?${level}-${kind}`)) as typeof Module;
    felt.length = 0;
    act(haptics);
    played[kind] = felt.join();
  };
  for (const kind of ["light", "firm", "medium", "selection", "success", "warning", "error"] as const)
    await feel(kind, (haptics) => haptics[kind]());
  await feel("on", (haptics) => haptics.toggle(true));
  await feel("off", (haptics) => haptics.toggle(false));
  return played;
}

test("Android's touch feedback is the system's own, never the motor's buzz; a plain tap, and what the phone is too old for, play nothing", async () => {
  const everywhere = { light: "", firm: "system virtual-key", medium: "system long-press" };
  const outcomes = { success: "system confirm", warning: "system reject", error: "system reject" };
  const none = { success: "", warning: "", error: "", selection: "", on: "", off: "" };
  expect(await android(29)).toEqual({ ...everywhere, ...none });
  expect(await android(33)).toEqual({ ...everywhere, ...none, ...outcomes });
  expect(await android(34)).toEqual({
    ...everywhere,
    ...outcomes,
    selection: "system segment-tick",
    on: "system toggle-on",
    off: "system toggle-off",
  });
});
