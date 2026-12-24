import { afterEach, expect, mock, test } from "bun:test";
import type { DesktopStatus } from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { useEffect } from "react";
import { fakeBrowserOf } from "../../../web/test/fake-api";
import { ADA_ID, asked, press, pressable, seedState, show, until, words } from "../render";

/** The stream's page, live from its first moment. */
function ScreenPage({ onEvent }: { onEvent: (event: object) => void }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once, as the page does
  useEffect(() => {
    onEvent({ type: "ready" });
    onEvent({ type: "view", state: "live" });
  }, []);
  return null;
}
mock.module("../../src/features/computer/ScreenPage", () => ({ ScreenPage, reportStuck: () => {} }));
const { ComputerScreen } = await import("../../src/features/computer/ComputerScreen");

const LIVE: Partial<DesktopStatus> = { available: true, reason: null, running: true, canControl: true };
const SHARED = "You're in control. Everyone in the call sees this screen.";

async function computer(callId?: string, refuse?: ApiError) {
  const state = seedState();
  await show(<ComputerScreen agentId={ADA_ID} callId={callId} />, {
    state,
    server: (api) => {
      fakeBrowserOf.get(api)?.desktops.set(ADA_ID, LIVE);
      if (refuse) api.browser.takeover = () => Promise.reject(refuse);
    },
  });
  await until(() => expect(pressable("Take control")).not.toBeNull());
  await press("Take control");
  return state;
}
afterEach(() => mock.restore());

test("opened from a call, control is taken for that call, and the screen says everyone in it sees", async () => {
  const state = await computer("call-1");
  expect(asked(state, "browser.takeover").map((args) => args.slice(1))).toEqual([[ADA_ID, "desktop", "call-1"]]);
  await until(() => expect(words()).toContain(SHARED));
});

test("opened from anywhere else, it stays private and says nothing of a call", async () => {
  const state = await computer();
  expect(asked(state, "browser.takeover").map((args) => args.slice(1))).toEqual([[ADA_ID, "desktop"]]);
  await until(() => expect(pressable("Take control")).toBeNull());
  expect(words()).not.toContain(SHARED);
});

test("a call that is over says why control wasn't taken", async () => {
  await computer("call-1", new ApiError(409, "call.ended", "This call has ended"));
  await until(() => expect(words()).toContain("This call ended. Start a new one to talk again."));
  expect(words()).not.toContain("Someone else is already helping.");
  expect(pressable("Take control")).not.toBeNull();
});
