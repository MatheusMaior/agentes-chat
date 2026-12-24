import { expect, test } from "bun:test";
import type { Approval, WaitingItem } from "../src/api/types";
import { openTarget } from "../src/lib/notifications";
import { conversationAgents, waitingAway, waitingBarOf, waitingNotification, waitingOpen } from "../src/lib/waiting";

const item = (id: string, source: WaitingItem["source"]): WaitingItem => ({
  id,
  kind: "agent_question",
  asker: { type: "agent", id: "a1" },
  source,
  question: "Qual ambiente?",
  since: "2026-01-05T10:00:00.000Z",
});

test("only this conversation's items whose card isn't loaded count; a thread's view counts its own", () => {
  const items = [
    item("old", { channelId: "c1", messageId: "m-old" }),
    item("loaded", { channelId: "c1", messageId: "m-loaded" }),
    item("thread", { channelId: "c1", messageId: "m-thread", threadId: "t1" }),
    item("other", { channelId: "c2", messageId: "m-other" }),
    item("no-card", { channelId: "c1" }),
  ];
  const loaded = new Set(["m-loaded"]);
  expect(waitingAway(items, "c1", null, loaded).map((i) => i.id)).toEqual(["old"]);
  expect(waitingAway(items, "c1", null, new Set()).map((i) => i.id)).toEqual(["old", "loaded", "thread"]);
  expect(waitingAway(items, "c1", "t1", loaded).map((i) => i.id)).toEqual(["thread"]);
  expect(waitingAway(undefined, "c1", null, loaded)).toEqual([]);
});

const now = Date.parse("2026-01-05T12:00:00Z");
const context = {
  agents: new Set(["a1"]),
  channels: new Map([
    ["c1", "eng"],
    ["my-dm", null],
  ]),
  now,
};

const approval = (id: string, fields: Partial<Approval> = {}): Approval => ({
  id,
  agentId: "a1",
  channelId: "c1",
  threadId: "t1",
  messageId: "card",
  status: "pending",
  canDecide: true,
  createdAt: new Date(now - 1000).toISOString(),
  expiresAt: new Date(now + 1000).toISOString(),
  runId: "r1",
  tool: "send",
  scope: "send",
  title: "Send the report",
  detail: "",
  params: {},
  decidedByUserId: null,
  decidedAt: null,
  reason: null,
  ...fields,
});

test("a channel includes its agents, a thread only its participants and worker, a DM its own agent", () => {
  const room = [
    { type: "agent" as const, id: "a1" },
    { type: "agent" as const, id: "a2" },
  ];
  expect([...conversationAgents(room, undefined, undefined)]).toEqual(["a1", "a2"]);
  expect([...conversationAgents(undefined, "dm-agent", undefined)]).toEqual(["dm-agent"]);
  const involved = conversationAgents(room, undefined, {
    rootAuthor: { type: "agent", id: "a1" },
    participants: [
      { type: "agent", id: "a3" },
      { type: "person", id: "u1" },
    ],
    worker: "a4",
    mission: null,
  });
  expect([...involved]).toEqual(["a1", "a3", "a4"]);
});

test("the current conversation comes first, and an agent's other requests name their source without quoting it", () => {
  const items = [
    item("away", { channelId: "c1", messageId: "here", threadId: "t1" }),
    item("private", { channelId: "somebody-elses-dm", messageId: "other" }),
    { ...item("another", { channelId: "c1", messageId: "another" }), asker: { type: "agent" as const, id: "a2" } },
    item("here", { channelId: "my-dm", messageId: "old" }),
  ];
  const waits = waitingAway(items, "my-dm", null, new Set(), context);
  expect(waits.map((i) => i.id)).toEqual(["here", "away"]);
  expect(waits[0]?.question).toBe("Qual ambiente?");
  expect(waits[1]).toMatchObject({ fromChannel: "eng", fromThread: "t1", question: "" });
  expect(waitingAway(items, "c1", "sibling", new Set(), context).map((i) => i.id)).toEqual(["away", "here"]);
  expect(waitingAway(items, "c1", "sibling", new Set(), context)[1]?.fromChannel).toBeNull();
});

test("a loaded question never competes with another conversation's question above the input", () => {
  const main = item("main", { dmId: "my-dm", messageId: "q1" });
  const thread = item("cut", { channelId: "my-dm", threadId: "cut", messageId: "q2" });
  const other = item("ad", { channelId: "my-dm", threadId: "ad", messageId: "q3" });
  const all = [thread, other, main];
  expect(waitingAway(all, "my-dm", null, new Set(["q1"]), context)).toEqual([]);
  expect(waitingAway(all, "my-dm", "cut", new Set(["q2"]), context)).toEqual([]);
  // A request in this exact place always comes first, even when its card is on an older page.
  expect(waitingAway(all, "my-dm", null, new Set(), context).map((w) => w.id)).toEqual(["main", "cut", "ad"]);
  const review = approval("approve", { channelId: "my-dm", threadId: "ad" });
  expect(waitingAway(all, "my-dm", "cut", new Set(["q2"]), { ...context, approvals: [review] })).toMatchObject([
    { fromThread: "ad", review: { id: review.id } },
  ]);
});

test("after the local question is resolved a link names the other place without repeating its question", () => {
  const root = item("root", { channelId: "my-dm", messageId: "rq" });
  const other = item("other", { channelId: "my-dm", messageId: "tq", threadId: "cut" });
  const [dm] = waitingAway([root], "my-dm", "cut", new Set(), context);
  expect(dm).toMatchObject({ fromChannel: null, question: "", source: { messageId: "rq" } });
  const [thread] = waitingAway([other], "my-dm", null, new Set(), context);
  expect(thread).toMatchObject({ fromThread: "cut", question: "", source: { messageId: "tq" } });
  expect(waitingAway([other], "my-dm", "cut", new Set(), context)[0]?.question).toBe(other.question);
  const channel = item("channel", { channelId: "c1", messageId: "q" });
  expect(waitingAway([channel], "c1", "cut", new Set(), context)).toMatchObject([{ fromChannel: "eng", question: "" }]);
});

test("a shared approval card gets one link, personal when asked and neutral when only allowed to decide", () => {
  const first = approval("a");
  const second = approval("b", { createdAt: new Date(now).toISOString() });
  const mine: WaitingItem = {
    ...item("inbox", { channelId: "c1", messageId: "card", threadId: "t1", approvalId: first.id }),
    kind: "approval",
  };
  const waits = (items: WaitingItem[], approvals: Approval[]) =>
    waitingAway(items, "my-dm", null, new Set(), { ...context, approvals });
  const personal = waits([mine], [second, first]);
  expect(personal).toHaveLength(1);
  expect(personal[0]?.id).toBe("inbox");
  expect(personal[0]?.neutral).toBeUndefined();
  expect(personal[0]?.review?.id).toBe("a");
  expect(waits([mine], [approval("a", { canDecide: false })])[0]?.review).toBeUndefined();
  // A notification can arrive first or outlive the approvals list. Its thread link still works.
  const notificationOnly = waits([mine], []);
  expect(notificationOnly[0]?.review).toBeUndefined();
  expect(notificationOnly[0]?.source).toEqual(personal[0]?.source);
  const neutral = waits([], [second, first]);
  expect(neutral).toHaveLength(1);
  expect(neutral[0]).toMatchObject({ neutral: true, fromThread: "t1", review: { id: first.id } });
  const decided = approval("a", { status: "approved" });
  expect(waits([mine], [decided, second]).map((i) => i.id)).toEqual(["b"]);
  expect(waits([mine], [decided])).toEqual([]);
  expect(waits([mine], [approval("a", { expiresAt: new Date(now).toISOString() })])).toEqual([]);
});

test("when a card moves into a thread or back out, its personal link follows the message", () => {
  const mine: WaitingItem = {
    ...item("inbox", { channelId: "c1", messageId: "card", approvalId: "a" }),
    kind: "approval",
  };
  const link = (threadId: string | null) =>
    waitingAway([mine], "my-dm", null, new Set(), { ...context, approvals: [approval("a", { threadId })] });
  expect(link("t1")).toMatchObject([{ id: "inbox", fromThread: "t1", source: { threadId: "t1" } }]);
  mine.source.threadId = "t1";
  expect(link(null)[0]?.source.threadId).toBeUndefined();
  expect(link(null)[0]?.fromThread).toBeUndefined();
  expect(link(null)[0]).toMatchObject({ fromChannel: "eng", review: { id: "a" } });
});

test("a pending request made directly in a DM or a channel has the same card until its message is loaded", () => {
  const approvals = [
    approval("room", { threadId: null, messageId: "room-card" }),
    approval("dm", { threadId: null, channelId: "my-dm", messageId: "dm-card" }),
  ];
  const waits = (channel: string, loaded: string[]) =>
    waitingAway([], channel, null, new Set(loaded), { ...context, approvals });
  expect(waits("c1", ["room-card"])).toMatchObject([{ fromChannel: null, review: { id: "dm" } }]);
  expect(waits("my-dm", ["dm-card"])).toMatchObject([{ fromChannel: "eng", review: { id: "room" } }]);
  expect(waits("my-dm", []).map((w) => w.review?.id)).toEqual(["dm", "room"]);
  expect(waitingAway([], "c1", null, new Set(["room-card"]), { ...context, approvals, channels: new Map() })).toEqual(
    [],
  );
});

test("a notification with only a DM id can name and open its thread from another channel", () => {
  const dm = item("dm", { dmId: "my-dm", messageId: "reply", threadId: "t2" });
  expect(waitingAway([dm], "c1", null, new Set(), context)).toMatchObject([
    { fromChannel: null, fromThread: "t2", source: { channelId: "my-dm", messageId: "reply" } },
  ]);
});

test("an approval needs a pending, actionable card in a thread the viewer can open", () => {
  const approvals = [
    approval("hidden", { channelId: "private" }),
    approval("elsewhere", { agentId: "a2" }),
    approval("cannot", { canDecide: false }),
    approval("no-card", { messageId: null }),
    approval("refused", { status: "refused" }),
    approval("already-loaded", { messageId: "seen" }),
  ];
  expect(waitingAway([], "my-dm", null, new Set(["seen"]), { ...context, approvals })).toEqual([]);
});

test("an item opens as its inbox row: same id, kind, asker and source", () => {
  const n = waitingNotification(item("q", { channelId: "c1", messageId: "m1", questionId: "q1" }));
  expect(n).toMatchObject({
    id: "q",
    kind: "agent_question",
    waiting: true,
    actors: [{ type: "agent", id: "a1" }],
    source: { channelId: "c1", messageId: "m1", questionId: "q1" },
  });
});

test("the bar says who asks what for an agent's approval, question or secret; anything else is only counted", () => {
  const approval: WaitingItem = {
    ...item("a", { channelId: "c1", messageId: "m1", threadId: "t1" }),
    kind: "approval",
    question: "Postar  o Reel\n no Instagram",
  };
  expect(waitingBarOf(approval)).toEqual({ kind: "approval", agentId: "a1", what: "Postar o Reel no Instagram" });
  expect(waitingBarOf(item("q", { channelId: "c1", messageId: "m2" }))?.kind).toBe("question");
  expect(waitingBarOf({ ...approval, asker: null })).toBeNull();
  expect(waitingBarOf({ ...approval, kind: "mention" })).toBeNull();
});

test("See opens a request's own message, in its thread, never the Approvals page", () => {
  const approval: WaitingItem = {
    ...item("a", { channelId: "c1", messageId: "m1", threadId: "t1", approvalId: "ap1" }),
    kind: "approval",
  };
  expect(openTarget(waitingOpen(approval))).toMatchObject({
    to: "/org/$orgId/threads/$threadId",
    params: { threadId: "t1" },
    search: { m: "m1" },
  });
  // A change to apply has no page of its own: its card in the conversation is where it goes.
  expect(openTarget(waitingOpen({ ...approval, kind: "change_request" }))).toMatchObject({ search: { m: "m1" } });
  // Without its message, as its inbox row.
  const bare: WaitingItem = { ...approval, source: { approvalId: "ap1" } };
  expect(waitingOpen(bare).kind).toBe("approval");
});
