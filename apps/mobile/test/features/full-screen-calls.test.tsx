import { expect, mock, test } from "bun:test";
import { controls, press, show } from "../render";

let held = true;
let opened = 0;
mock.module("../../src/features/calls/system-ring", () => ({
  ringIsHere: () => undefined,
  ringIsOver: () => undefined,
  onRingOver: () => () => undefined,
  fullScreenHeld: () => held,
  openFullScreenSettings: () => void opened++,
}));
const { NotificationsPage } = await import("../../src/features/me/PreferencePages");

test("Notifications says so only where the phone withholds full-screen calls, and opens its own switch", async () => {
  await show(<NotificationsPage />);
  await press("Full-screen calls");
  expect(opened).toBe(1);
  held = false;
  await show(<NotificationsPage />);
  expect(controls()).not.toContain("Full-screen calls");
});
