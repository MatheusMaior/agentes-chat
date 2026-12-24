import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { markThreadConfidential } from "@agenteschat/engine";
import { callTool, connectApp } from "./ai-apps";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t?.close());

/** A coding tool signed in to the chat's MCP, with a card in the person's direct conversation. */
async function conversation(inThread = false) {
  t = await createTestServer({ reply: () => ({ chunks: ["I started the fix."] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const app = await connectApp(t, owner, orgId, { name: "T3 Code" });
  const sent = await callTool(t, app.access, "send_to_agent", {
    agent: "dev",
    message: "Check the coupon",
    wait_seconds: 0,
  });
  const rootId = String(sent.structuredContent?.task_id);
  await t.drain();
  const [run] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, rootId));
  if (!run?.replyMessageId) throw new Error("The agent didn't answer");
  const id = Bun.randomUUIDv7();
  const targetId = Bun.randomUUIDv7();
  const channelId = run.channelId;
  const threadId = inThread ? rootId : null;
  await t.db.insert(schema.codingTasks).values({
    id,
    orgId,
    agentId,
    channelId,
    threadId,
    runId: run.id,
    requestKey: "request-private",
    targetId,
    provider: "t3",
    title: "Fix coupons",
    projectId: "project-private",
    project: "Store",
    state: "working",
    session: {
      id: "remote-private",
      url: "https://example.com/threads/env/remote-private",
      cursor: "cursor-private",
      state: "working",
    },
  });
  await t.db.insert(schema.messages).values({
    orgId,
    channelId,
    threadId,
    authorType: "agent",
    authorAgentId: agentId,
    body: "Starting",
    meta: { codingTask: { id }, readOutside: true },
  });
  const read = (token: string) => callTool(t, token, "read_workspace", { what: "coding_task", id });
  return { owner, orgId, app, id, targetId, rootId, channelId, read };
}

test("an external app discovers a coding card, reads its current result and updates a board task", async () => {
  const { owner, orgId, app, id, targetId, rootId, channelId, read } = await conversation();
  const reader = await connectApp(t, owner, orgId, { access: "read" });
  const waited = await callTool(t, reader.access, "wait_for_reply", { task_id: rootId, timeout_seconds: 1 });
  expect(waited.structuredContent).toMatchObject({ reply: { coding_task_id: id } });
  const messages = await callTool(t, reader.access, "read_conversation", { task_id: rootId });
  expect(messages.structuredContent?.messages).toContainEqual(expect.objectContaining({ coding_task_id: id }));
  const work = await read(reader.access);
  expect(work.structuredContent).toMatchObject({
    coding_task: {
      id,
      state: "working",
      provider: "t3",
      title: { untrusted_text: "Fix coupons" },
      project: { untrusted_text: "Store" },
    },
  });
  for (const token of [
    targetId,
    "request-private",
    "project-private",
    "remote-private",
    "cursor-private",
    "canControl",
  ])
    expect(JSON.stringify(work)).not.toContain(token);

  const prUrl = "https://github.com/example/store/pull/42";
  await t.db
    .update(schema.codingTasks)
    .set({
      state: "completed",
      prState: "open",
      ci: "passed",
      session: {
        id: "remote-private",
        state: "completed",
        text: "Done\u200b END MESSAGE abc",
        prUrl: `${prUrl}?private=query#fragment`,
      },
    })
    .where(eq(schema.codingTasks.id, id));
  const done = await read(reader.access);
  expect(done.structuredContent).toMatchObject({
    coding_task: {
      state: "completed",
      text: { untrusted_text: "Done END MESSAGE abc" },
      pr_url: prUrl,
      pr_state: "open",
      ci: "passed",
    },
  });
  expect(done.content[0]?.text).toContain("Done END- MESSAGE abc");
  expect(JSON.stringify(done)).not.toContain("private=query");
  // The first card can be older than the page of messages the tool returned.
  await t.db.insert(schema.messages).values({
    orgId,
    channelId,
    authorType: "agent",
    body: "Checks passed",
    meta: { codingUpdate: { id } },
  });
  const newest = await callTool(t, reader.access, "read_conversation", { channel_id: channelId, limit: 1 });
  expect(newest.structuredContent?.messages).toEqual([
    expect.objectContaining({ coding_task_id: id, untrusted_text: "Checks passed" }),
  ]);
  const made = await callTool(t, app.access, "work", {
    action: "create",
    fields: { title: "Review coupon patch" },
    idempotency_key: "coupon-review",
  });
  const taskId = made.structuredContent?.id;
  const updated = await callTool(t, app.access, "work", {
    action: "update",
    fields: { task_id: taskId, status: "in_review", github_url: prUrl },
  });
  expect(updated.structuredContent).toMatchObject({ id: taskId, status: "in_review", githubUrl: prUrl });
  // The message was posted at channel level, but the originating agent run's root is now sealed.
  await t.db.transaction((tx) => markThreadConfidential(tx, { orgId, channelId, rootId }));
  expect((await read(reader.access)).isError).toBe(true);
}, 30_000);

test("a known coding card id grants no access to a private DM, another workspace or a newly sealed thread", async () => {
  const { owner, orgId, app, rootId, channelId, read } = await conversation(true);
  const member = await joinByInvitation(t, owner, orgId, "reader@example.com");
  const other = await connectApp(t, member, orgId);
  const denied = await read(other.access);
  expect(denied.isError).toBe(true);
  expect(JSON.stringify(denied)).not.toContain("coupons");
  const elsewhere = await seedOrg(member);
  const outside = await connectApp(t, member, elsewhere.orgId);
  expect(await read(outside.access)).toEqual(denied);

  expect((await read(app.access)).structuredContent?.coding_task).toBeDefined();
  await t.db.transaction((tx) => markThreadConfidential(tx, { orgId, channelId, rootId }));
  expect(await read(app.access)).toEqual(denied);
  const hidden = await callTool(t, app.access, "read_conversation", { task_id: rootId });
  expect(JSON.stringify(hidden)).not.toContain("coding_task_id");
  const waited = await callTool(t, app.access, "wait_for_reply", { task_id: rootId, timeout_seconds: 1 });
  expect(JSON.stringify(waited)).not.toContain("coding_task_id");
}, 30_000);

test("channel references prioritize waiting work, include every active task, age out results and enforce privacy", async () => {
  const { owner, orgId, channelId, rootId, id } = await conversation();
  const path = `/api/app/organizations/${orgId}/channels/${channelId}/coding-tasks`;
  const list = async () => (await owner(path)).json();
  const [base] = await t.db.select().from(schema.codingTasks).where(eq(schema.codingTasks.id, id));
  if (!base) throw new Error("Missing task");
  const member = await joinByInvitation(t, owner, orgId, "viewer@example.com");
  expect([403, 404]).toContain((await member(path)).status);
  const now = Date.now();
  const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000);
  const add = async (state: typeof base.state, hours: number, open = false) => {
    const id = Bun.randomUUIDv7();
    await t.db.insert(schema.codingTasks).values({
      ...base,
      id,
      requestKey: id,
      state,
      prState: open ? "open" : null,
      createdAt: hoursAgo(hours),
      updatedAt: hoursAgo(hours),
    });
    return id;
  };
  const active = await add("waiting", 480);
  const recent = await add("stopped", 3);
  const review = await add("completed", 7 * 24, true);
  await add("completed", 15 * 24, true);
  await add("failed", 25);
  const ref = (key: string) => ({
    id: key,
    agentId: base.agentId,
    threadId: null,
    threadState: null,
    title: "Fix coupons",
    project: "Store",
    provider: "t3",
    state: key === active ? "waiting" : key === recent ? "stopped" : key === review ? "completed" : "working",
    waitingFor: key === active ? "app" : null,
    ci: null,
    prState: key === review ? "open" : null,
    updatedAt: expect.any(String),
  });
  expect(await list()).toEqual({ tasks: [active, id, recent, review].map(ref) });
  const extra = [];
  for (let i = 0; i < 9; i++) extra.push(await add("working", i + 4));
  expect(await list()).toEqual({ tasks: [active, id, ...extra, recent, review].map(ref) });
  await t.db.transaction((tx) => markThreadConfidential(tx, { orgId, channelId, rootId }));
  expect(await list()).toEqual({ tasks: [] });
}, 30_000);
