import { expect, test } from "bun:test";
import type { Issue } from "@agenteschat/client";
import { on, pressable, show } from "../render";

const { IssuesScreen } = await import("../../src/features/issues/IssuesScreen");

const open = async (over: Partial<Issue>) => {
  await show(<IssuesScreen />, {
    server: (api) => {
      const { list } = api.issues;
      api.issues.list = async (...args) =>
        (await list(...args)).map((i) => (i.number === 129 ? { ...i, title: "Fix the `login` **now**", ...over } : i));
    },
  });
  const row = pressable(/^Fix the login now/) as HTMLElement;
  return { name: row.getAttribute("aria-label"), text: row.textContent, on: on(row) };
};
const dueDate = "2099-05-04";
const since = "2026-01-01T00:00:00Z";

test("a task's row says its one state in words, else when it is due, under its title with no marks in it", async () => {
  const running = await open({ dueDate, blocked: null, work: { state: "running", since } as Issue["work"] });
  expect(running.name).toBe("Fix the login now, Ada, Working");
  running.on.getByText("Fix the login now");
  running.on.getByText("Working");
  expect(running.text).not.toContain("May 4");
  const waiting = await open({ dueDate, work: { state: "waiting_approval", since } as Issue["work"] });
  expect(waiting.on.getAllByText(/approval/i)).toHaveLength(1);
  expect(waiting.text).not.toContain("May 4");
  const idle = await open({ dueDate, work: null, blocked: null });
  expect(idle.name).toMatch(/^Fix the login now, Ada, .*May 4/);
  idle.on.getByText(/Ada · .*May 4/);
});
