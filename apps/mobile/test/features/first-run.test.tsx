import { afterEach, expect, spyOn, test } from "bun:test";
import type { ApiClient } from "@agenteschat/client";
import {
  controls,
  GENERAL_ID,
  phone,
  press,
  pressable,
  Stacked,
  seedState,
  settle,
  show,
  swipeBack,
  words,
} from "../render";

const { BackHandler, Platform } = await import("react-native");
const { router } = await import("expo-router");
const { endOnboarding, onboardingNow, openOnboarding } = await import("../../src/features/onboarding/draft");
const { default: FirstPage } = await import("../../app/onboarding/index");
const { default: StepRoute } = await import("../../app/onboarding/[step]");
const { OnboardingPage } = await import("../../src/features/onboarding/OnboardingFlow");
const { suspendedOf } = await import("../../src/lib/org-choice");
const { useOrgGate } = await import("../../src/providers/org");
const { SuspendedWorkspace } = await import("../../src/ui/auth/SuspendedWorkspace");

afterEach(() => {
  const open = onboardingNow();
  if (open) endOnboarding(open.id);
});

/** A workspace being set up, its first agent met: Continue opens it. */
function settingUp() {
  const state = seedState();
  state.me?.organizations.push({
    id: "org-new",
    name: "Bakery",
    role: "owner",
    onboarding: { step: "context", generalChannelId: GENERAL_ID },
  });
  return state;
}

/** The first run opened over the app, from Add workspace. */
async function opened(state = settingUp(), server?: (api: ApiClient) => void) {
  const left = { times: 0 };
  openOnboarding({ another: "Acme", leave: () => void left.times++ });
  await show(
    <Stacked
      first={<p>The app</p>}
      screens={{
        "/onboarding": FirstPage,
        "/onboarding/area": () => <OnboardingPage step="area" />,
        "/onboarding/agent": () => <OnboardingPage step="agent" />,
      }}
    />,
    { state, ...(server ? { server } : {}) },
  );
  router.push("/onboarding");
  await settle(10);
  return left;
}

const walked = ["/onboarding", "/onboarding/area?still=1", "/onboarding/agent?still=1"];

test("opening the workspace takes every step down, then opens it; where the first run came from is never told", async () => {
  const left = await opened();
  expect(phone.opened).toEqual(walked);
  await press("Continue");
  expect(phone.opened).toEqual([...walked, "/", `/chat/${GENERAL_ID}`]);
  expect(words()).toBe("The app");
  expect(left.times).toBe(0);
});

test("one that failed to open can be tried again", async () => {
  let down = true;
  await opened(settingUp(), (api) => {
    const save = api.orgs.saveOnboarding;
    api.orgs.saveOnboarding = async (orgId, input) => {
      if (down && "finished" in input) throw new Error("down");
      return save(orgId, input);
    };
  });
  await press("Continue");
  expect(phone.opened).toEqual(walked);
  down = false;
  await press("Try again");
  expect(phone.opened.at(-1)).toBe(`/chat/${GENERAL_ID}`);
});

test("back from the first page goes where the first run was opened from, its answers gone", async () => {
  const left = await opened();
  await swipeBack();
  await swipeBack();
  expect(left.times).toBe(0);
  await swipeBack();
  expect(left.times).toBe(1);
  expect(onboardingNow()).toBeNull();
});

test("Android's back leaves the app from its start alone", async () => {
  const pressed = { type: "hardwareBackPress", timeStamp: 0 };
  const listens = spyOn(BackHandler, "addEventListener");
  const exits = spyOn(BackHandler, "exitApp");
  const { OS } = Platform;
  Object.assign(Platform, { OS: "android" });
  try {
    openOnboarding({ another: null, leave: null });
    await show(<FirstPage />, { params: { root: "1" } });
    expect(listens.mock.calls.map(([, back]) => back(pressed))).toContain(true);
    expect(exits).toHaveBeenCalledTimes(1);
    listens.mockClear();
    await show(<FirstPage />);
    for (const [, back] of listens.mock.calls) back(pressed);
    expect(exits).toHaveBeenCalledTimes(1);
  } finally {
    Object.assign(Platform, { OS });
    listens.mockRestore();
    exits.mockRestore();
  }
});

test("a step's address with no first run under way, or that isn't a step, goes back", async () => {
  await show(<StepRoute />, { params: { step: "area" } });
  expect(phone.back).toBe(1);
  openOnboarding({ another: null, leave: null });
  await show(<StepRoute />, { params: { step: "made-up" } });
  expect(phone.back).toBe(1);
  await show(<StepRoute />, { params: { step: "area" } });
  expect(phone.back).toBe(0);
});

test("the first page shows nothing that deletes: its Sign out offers it after signing out, on the website", async () => {
  openOnboarding({ another: null, leave: null });
  await show(<FirstPage />, { params: { root: "1" } });
  expect(pressable("Delete account")).toBeNull();
  await press("Sign out");
  expect(controls()).toEqual(["Sign out", "Delete account"]);
  await press("Delete account");
  expect(phone.links).toEqual([expect.stringMatching(/\/onboarding\?account=delete$/)]);
});

/** The screen over a suspended workspace, as the app's root puts it. */
function Closed() {
  const { state } = useOrgGate();
  const suspended = state && suspendedOf(state.orgs, state.orgId);
  return state && suspended ? <SuspendedWorkspace state={state} suspended={suspended} /> : null;
}

test("a suspended workspace offers to delete the account, after Sign out, only with no other one to open", async () => {
  const state = seedState();
  const [acme] = state.me?.organizations ?? [];
  Object.assign(acme ?? {}, { standing: { state: "suspended", reason: null } });
  await show(<Closed />, { state });
  expect(controls()).toEqual(["Sign out", "Delete account"]);
  await press("Delete account");
  expect(phone.opened).toEqual(["/account-delete"]);
  state.me?.organizations.push({ id: "org-other", name: "Bakery", role: "member" });
  await show(<Closed />, { state });
  expect(controls()).toEqual(["Bakery", "Sign out"]);
});
