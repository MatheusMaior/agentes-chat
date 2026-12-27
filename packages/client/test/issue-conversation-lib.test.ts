import { expect, test } from "bun:test";
import type { Issue } from "../src/api/types";
import { conversationIsWork } from "../src/lib/issues";

type Shown = Pick<Issue, "conversation" | "backgroundWork">;
const task = (conversation: string | null, work: string | null) =>
  ({
    conversation: conversation && { channelId: conversation, rootId: "root", count: 2, participants: [] },
    backgroundWork: work && { channelId: work },
  }) as unknown as Shown;

/** Wrong, a task would open on its details while its agent talks out of sight, or promise work in an empty chat. */
test("a task's conversation is its work's only when the work goes on right there", () => {
  expect(conversationIsWork(task("eng", "eng"))).toBe(true);
  expect(conversationIsWork(task("the-tasks-own", "eng"))).toBe(false);
  expect(conversationIsWork(task(null, "eng"))).toBe(false);
  expect(conversationIsWork(task("the-tasks-own", null))).toBe(false);
});
