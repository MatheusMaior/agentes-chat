import { afterEach, expect, mock, test } from "bun:test";
import type { DesktopStatus } from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { act, useEffect } from "react";
import { fakeBrowserOf, fakeMachinesOf } from "../../../web/test/fake-api";
import { goTo } from "../native";
import { ADA_ID, asked, ORG_ID, press, pressable, seedState, settle, show, until, words } from "../render";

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
/** Whether somebody looks at it full size, as a call's sound is told. */
let looked = 0;
const session = await import("../../src/features/calls/session");
mock.module("../../src/features/calls/session", () => ({
  ...session,
  holdFullSize: () => {
    looked++;
    return () => void looked--;
  },
}));
const { ComputerScreen } = await import("../../src/features/computer/ComputerScreen");
const { MachineScreen } = await import("../../src/features/settings/MachineScreen");
/** A computer's page, its id known once the server is made. */
const Page = ({ id }: { id: () => string }) => <MachineScreen machineId={id()} />;

const LIVE: Partial<DesktopStatus> = { available: true, reason: null, running: true, canControl: true };
const SHARED = "You're in control. Everyone in the call sees this screen.";

async function computer(callId?: string, refuse?: ApiError, desktop = LIVE) {
  const state = seedState();
  await show(<ComputerScreen agentId={ADA_ID} callId={callId} />, {
    state,
    server: (api) => {
      fakeBrowserOf.get(api)?.desktops.set(ADA_ID, desktop);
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

/** João has control of it: from the call this person is in too, or from elsewhere. */
const held = (shared: boolean): Partial<DesktopStatus> => ({
  ...LIVE,
  controllerUserId: "u-joao",
  controlShared: shared,
});

test("in someone else's hands from the same call, whoever may control it takes it over from them", async () => {
  const state = await computer("call-1", undefined, held(true));
  expect(asked(state, "browser.takeover").map((args) => args.slice(1))).toEqual([
    [ADA_ID, "desktop", "call-1", "from u-joao"],
  ]);
});

test("no taking over for who may not control it, nor of a control taken outside the call, nor from outside it", async () => {
  for (const [callId, desktop] of [
    ["call-1", { ...held(true), canControl: false }],
    ["call-1", held(false)],
    [undefined, held(true)],
  ] as const) {
    await show(<ComputerScreen agentId={ADA_ID} {...(callId ? { callId } : {})} />, {
      server: (api) => void fakeBrowserOf.get(api)?.desktops.set(ADA_ID, desktop),
    });
    await until(() => expect(words()).toMatch(callId && !desktop.controlShared ? /João is in control/ : /Live/));
    expect(pressable("Take control")).toBeNull();
  }
});

test("a computer seen only through a call has no page of its own: nothing to watch or take there", async () => {
  await show(<ComputerScreen agentId={ADA_ID} callId="call-1" />, {
    server: (api) => void fakeBrowserOf.get(api)?.desktops.set(ADA_ID, { ...LIVE, canControl: false, viaCall: true }),
  });
  await until(() => expect(words()).toContain("You can't see this computer."));
  expect(pressable("Take control")).toBeNull();
});

test("who has the agent's browser alone keeps its page while the call shows them its screen", async () => {
  const browser = { reason: "browser_only", canControl: false, controlRefusal: "role" as const, handoff: null };
  for (const inCall of [false, true]) {
    await show(<ComputerScreen agentId={ADA_ID} />, {
      server: (api) => {
        const id = fakeMachinesOf.get(api)?.pair({ name: "Studio" }).id ?? "";
        void api.sandbox.setTarget(ORG_ID, ADA_ID, id);
        api.browser.settings = async () => ({ available: true, reason: null }) as never;
        fakeBrowserOf.get(api)?.desktops.set(ADA_ID, { ...browser, available: inCall, running: inCall });
      },
    });
    await until(() => expect(words()).toContain("You're in the browser, not the whole computer"));
  }
});

test("a computer's page offers no screen of an agent seen only through a call", async () => {
  for (const viaCall of [undefined, true] as const) {
    let id = "";
    const state = seedState();
    await show(<Page id={() => id} />, {
      state,
      server: (api) => {
        id = fakeMachinesOf.get(api)?.pair({ name: "Studio" }).id ?? "";
        void api.sandbox.setTarget(ORG_ID, ADA_ID, id);
        fakeBrowserOf.get(api)?.desktops.set(ADA_ID, { ...LIVE, ...(viaCall ? { viaCall } : {}) });
      },
    });
    await until(() => expect(words()).toContain("@ada"));
    await settle(6);
    expect(words().includes("View screen")).toBe(!viaCall);
  }
});

test("a call answered over the computer's page has nobody looking at it: the phone may be at the ear", async () => {
  await computer();
  expect(looked).toBe(1);
  await act(async () => goTo({ focused: false }));
  await settle();
  expect(looked).toBe(0);
  await act(async () => goTo({ focused: true }));
  await settle();
  expect(looked).toBe(1);
});
