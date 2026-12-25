import { expect, test } from "bun:test";
import { screenPath } from "../src/lib/screen-path";

test("a screen is its route's template: groups left out, ids never", () => {
  expect(screenPath(["(app)", "(main)", "c", "[channelId]"], { channelId: "ch_123" })).toBe("/c/[channelId]");
  expect(screenPath(["(app)", "(main)", "me", "account"], {})).toBe("/me/account");
  expect(screenPath(["(app)"], {})).toBe("/");
  expect(screenPath([], {})).toBe("/");
});

test("the first run's step keeps its plain name; anything else stays the template", () => {
  expect(screenPath(["onboarding", "[step]"], { step: "name" })).toBe("/onboarding/name");
  expect(screenPath(["onboarding", "[step]"], { step: "Someone's Name" })).toBe("/onboarding/[step]");
  expect(screenPath(["onboarding", "[step]"], { step: ["name", "plan"] })).toBe("/onboarding/[step]");
  expect(screenPath(["agent", "[agentId]"], { agentId: "plan" })).toBe("/agent/[agentId]");
});

test("a catch-all and odd characters stay inside the path the server takes", () => {
  expect(screenPath(["files", "[...path]"], { path: ["a", "b"] })).toBe("/files/[...path]");
  expect(screenPath(["a b", "c?d"], {})).toBe("/ab/cd");
  const deep = Array.from({ length: 60 }, () => "segment");
  expect(screenPath(deep, {})).toHaveLength(200);
});
