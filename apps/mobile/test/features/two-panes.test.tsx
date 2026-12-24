import { expect, test } from "bun:test";
import { asked, field, ORG_ID, phone, press, pressable, seedState, show, type, words } from "../render";

const { MeScreen } = await import("../../src/features/me/MeScreen");
const { meSplit } = await import("../../src/features/me/split");
const { StatusScreen } = await import("../../src/features/status/StatusScreen");
const { default: SettingsRoute } = await import("../../app/(app)/(main,sheet)/settings/index");

const WIDE = 1100;

/** You on a large screen, your account open beside its list with a new @ typed. */
async function handleTyped() {
  meSplit.choose(ORG_ID, "/me/status", true);
  const { state } = await show(<MeScreen />, { width: WIDE });
  await press("Edit");
  await type("Your @", "walter-new");
  return state;
}

test("another row asks before it replaces a form with changes, and only then", async () => {
  await handleTyped();
  await press(/^Notifications, /);
  await press("Keep editing");
  expect(field("Your @").value).toBe("walter-new");
  // The row of the page already there replaces nothing.
  await press("Edit");
  expect(pressable("Discard")).toBeNull();
  await press(/^Notifications, /);
  await press("Discard");
  expect(words()).toContain("What notifies you");
  await press("Edit");
  await press("Set status");
  expect(words()).toContain("What you're doing");
});

test("a form saved stays beside the list, a new one: what is typed next asks again", async () => {
  const state = await handleTyped();
  await press("OK");
  expect(asked(state, "orgs.updateMe")).toMatchObject([[ORG_ID, { handle: "walter-new" }]]);
  expect(phone.back).toBe(0);
  await type("Your @", "walter-newer");
  await press(/^Notifications, /);
  await press("Discard");
  expect(words()).toContain("What notifies you");
});

test.each(["Save", "Clear status"])("%s: the status stays beside the list too, and a phone goes back", async (name) => {
  for (const [width, back] of [
    [WIDE, 0],
    [390, 1],
  ] as const) {
    meSplit.choose(ORG_ID, "/me/status", true);
    const state = seedState();
    const status = { emoji: null, text: "Away", until: null };
    state.statuses = new Map([["u-walter", { availability: "auto", status }]]);
    await show(width === WIDE ? <MeScreen /> : <StatusScreen />, { state, width });
    await press(name);
    expect(phone.back).toBe(back);
  }
});

test("a personal workspace's settings: your account beside its short list", async () => {
  const state = seedState();
  Object.assign(state.me?.organizations[0] ?? {}, { mode: "personal" });
  await show(<SettingsRoute />, { state, width: WIDE });
  expect(pressable("Advanced")).not.toBeNull();
  expect(field("Your @").value).toBe("walter");
});

test("the workspace's settings: the first section beside the list, then the row pressed; a phone shows the list", async () => {
  await show(<SettingsRoute />, { width: WIDE });
  const sections = ["Members, 2", "Storage"];
  expect(sections.map((name) => pressable(name) !== null)).toEqual([true, true]);
  // General, the first, and no row of it on the list alone.
  expect(pressable("Accent color")).not.toBeNull();
  await press("Audit log");
  expect(pressable("Accent color")).toBeNull();
  await press("AI and usage");
  // Its summary, not who used what.
  expect(pressable(/^The account your agents share, /)).not.toBeNull();
  expect(phone.opened).toEqual([]);
  await show(<SettingsRoute />);
  expect(pressable("Storage")).not.toBeNull();
  expect(pressable("Accent color")).toBeNull();
  await press("Audit log");
  expect(phone.opened).toEqual(["/settings/audit"]);
});
