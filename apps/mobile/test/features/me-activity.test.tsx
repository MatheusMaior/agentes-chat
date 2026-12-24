import { expect, test } from "bun:test";
import { asked, ORG_ID, phone, press, seedState, show } from "../render";

const { MeScreen } = await import("../../src/features/me/MeScreen");
const { default: ActivityRoute } = await import("../../app/(app)/(main,sheet)/me/activity");

test("what agents did under each reply is a row of my page; its switch is there", async () => {
  const state = seedState();
  await show(<MeScreen />, { state });
  await press("Agents' replies, On");
  expect(phone.opened).toEqual(["/me/activity"]);
  await show(<ActivityRoute />, { state });
  await press(/^Show what agents did under each reply/);
  expect(asked(state, "orgs.setShowActivity")).toEqual([[ORG_ID, false]]);
});
