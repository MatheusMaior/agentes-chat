import { describe, expect, test } from "bun:test";
import type { Approval, Message } from "@agenteschat/client";
import { buildTimeline, mergeTimeline, upsertMessage } from "@agenteschat/client/lib/timeline";
import { tokenizeBody } from "@/chat/body";
import { firstTimelineRow } from "@/chat/reading";

const msg = (id: string, minute: number, author: Message["author"], threadId: string | null = null): Message => ({
  id,
  channelId: "c",
  threadId,
  author,
  body: id,
  mentionedAgentIds: [],
  agentRunId: null,
  createdAt: new Date(Date.UTC(2026, 9, 14, 10, minute)).toISOString(),
});
const joao = { type: "person" as const, id: "joao" };
const ada = { type: "agent" as const, id: "ada" };

test("opening at the end prioritizes the newest screen, with room for folded answers and day markers", () => {
  const items = buildTimeline(
    Array.from({ length: 40 }, (_, i) => msg(String(i), i, joao)),
    [],
    [],
  );
  expect(firstTimelineRow(items)).toBe(items.length - 20);
  const multi = (lines: number) => ({ ...msg("reply", 41, ada), body: "a\n".repeat(lines) });
  const reply = buildTimeline([multi(9)], [], []);
  expect(firstTimelineRow([...items, ...reply])).toBe(items.length + reply.length - 17);
  const long = buildTimeline([multi(10_000)], [], []);
  expect(firstTimelineRow([...items, ...long])).toBe(items.length + long.length - 12);
  expect(firstTimelineRow([...long, ...items])).toBe(items.length + long.length - 20);
  expect(firstTimelineRow(long)).toBe(0);
});

describe("message body", () => {
  test("mentions, inline code and code blocks; emails are not mentions", () => {
    expect(tokenizeBody("@Ada olha `expires_at` e fala com joao@acme.com")).toEqual([
      { type: "mention", handle: "Ada" },
      { type: "text", text: " olha " },
      { type: "code", text: "expires_at" },
      { type: "text", text: " e fala com joao@acme.com" },
    ]);
    expect(tokenizeBody("antes\n```ts\nconst a = 1;\n```\ndepois")).toEqual([
      { type: "text", text: "antes\n" },
      { type: "codeblock", text: "const a = 1;" },
      { type: "text", text: "\ndepois" },
    ]);
    expect(tokenizeBody("@João viu")).toEqual([{ type: "text", text: "@João viu" }]);
    expect(tokenizeBody("<b>não é html</b>")).toEqual([{ type: "text", text: "<b>não é html</b>" }]);
  });
});

describe("timeline", () => {
  test("a reply that lands after other messages quotes the message it answers", () => {
    const atlas = { type: "agent" as const, id: "atlas" };
    const ask = msg("ask", 1, joao); // "@Ada pergunta pro Atlas…" (Ada takes 15 min)
    const room = msg("room", 10, joao);
    const items = buildTimeline(
      [ask, room, msg("r1", 11, ada, "room"), msg("r2", 11, atlas, "room"), msg("late", 16, ada, "ask")],
      [],
      [],
    ).flatMap((i) => (i.kind === "message" ? [i] : []));
    const byId = new Map(items.map((i) => [i.message.id, i]));
    expect(byId.get("r1")?.context).toBeUndefined(); // right under its question
    expect(byId.get("r2")?.context).toBeUndefined(); // same conversation as the reply above
    expect(byId.get("late")?.context).toMatchObject({ messageId: "ask", author: joao, excerpt: "ask" });
    expect(byId.get("late")?.grouped).toBe(false);
  });

  test("upsert keeps order and replaces duplicates (HTTP response + WebSocket event)", () => {
    const a = msg("a", 1, joao);
    const b = msg("b", 2, joao);
    let list = upsertMessage(undefined, b);
    list = upsertMessage(list, a);
    list = upsertMessage(list, { ...b, body: "edited" });
    expect(list.map((m) => [m.id, m.body])).toEqual([
      ["a", "a"],
      ["b", "edited"],
    ]);
  });

  test("a thread's replies merge with the messages around them in time order", () => {
    const root = msg("root", 1, joao);
    const reply = msg("reply", 2, ada, "root");
    const later = msg("later", 3, joao);
    expect(mergeTimeline([root, later], [[root, reply], undefined]).map((m) => m.id)).toEqual([
      "root",
      "reply",
      "later",
    ]);
  });

  test("days, grouping by author within 5 minutes, approvals and live runs", () => {
    const yesterday = { ...msg("y", 0, joao), createdAt: "2026-10-13T10:00:00.000Z" };
    const m1 = msg("m1", 1, joao);
    const m2 = msg("m2", 2, joao);
    const m3 = msg("m3", 3, ada);
    const approval = { id: "ap", createdAt: msg("", 4, ada).createdAt } as Approval;
    const items = buildTimeline(
      [yesterday, m1, m2, m3],
      [approval],
      [{ runId: "r", agentId: "atlas", channelId: "c", threadId: "m1", status: "running" }],
    );
    expect(items.map((i) => (i.kind === "message" ? `${i.key}${i.grouped ? "+" : ""}` : i.kind))).toEqual([
      "day",
      "y",
      "day",
      "m1",
      "m2+",
      "m3",
      "approval",
      "run",
    ]);
  });

  test("mine still on its way stands in the day and the group of what is above it, whatever its clock says", () => {
    const kinds = (list: Message[]) =>
      buildTimeline(list, [], []).map((i) => (i.kind === "message" ? `${i.key}${i.grouped ? "+" : ""}` : i.key));
    const today = msg("today", 10, joao);
    const old = { ...msg("old", 0, joao), createdAt: "2026-10-12T10:00:00.000Z" };
    const waiting = { ...msg("w", 0, ada), createdAt: "2026-10-12T22:00:00.000Z", local: "pending" as const };
    const days = kinds([old, today, waiting]);
    expect(days.filter((key) => key.startsWith("day-"))).toHaveLength(2);
    expect(days.slice(-2)).toEqual(["today", "w"]);
    // Two that waited: the second stands under the first, not back in the day it was said.
    const two = kinds([old, today, waiting, { ...waiting, id: "w2", createdAt: "2026-10-12T22:01:00.000Z" }]);
    expect(two.slice(-3)).toEqual(["today", "w", "w2+"]);
    // Under yesterday's last one, what is sent today opens today at once.
    const next = kinds([old, { ...waiting, createdAt: today.createdAt }]);
    expect(next.map((key) => key.replace(/^day-.*/, "day"))).toEqual(["day", "old", "day", "w"]);
    // The server's clock is ahead: the first of two landed later than the second says it was written.
    const second = { ...msg("second", 9, joao), local: "pending" as const };
    expect(kinds([today, second]).slice(-2)).toEqual(["today", "second+"]);
  });
});
