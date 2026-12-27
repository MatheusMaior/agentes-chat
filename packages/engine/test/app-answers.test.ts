import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  activityLine,
  addChannelMember,
  addRunStep,
  answerQuestion,
  BROWSER_SCOPE,
  countUnreadThreads,
  createBrowserHandoffToolSource,
  drainOutbox,
  enableCaches,
  grantScopes,
  insertMessage,
  listChannels,
  listDms,
  listMembers,
  listNotifications,
  listRecents,
  type MachineCaller,
  type MachineStatus,
  markChannelRead,
  markChannelUnread,
  markThreadRead,
  messageView,
  openDm,
  postPersonMessage,
  setThreadFollow,
  type ToolSource,
} from "../src";
import { releaseInbox } from "../src/run-inbox";
import { addMember, type Fixture, setup } from "./fixtures";
import { connectedComputer } from "./machine-fixtures";

/** What an agent answers a person's own AI app is no news for that person; everything else still is. */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  enableCaches(false);
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const APP = { via: { kind: "app", grantId: "g1", name: "Code helper" }, ownWords: true };
const WHATSAPP = { via: { kind: "surface", surface: "whatsapp" }, ownWords: true };

/** A message in the owner's name; its agents answer before this returns, unless `hold`. */
async function say(
  channelId: string,
  body: string,
  how: { app?: boolean; surface?: boolean; threadId?: string; hold?: boolean; userId?: string } = {},
) {
  const m = await postPersonMessage(deps(), how.userId ?? f.owner.id, f.org.id, channelId, {
    body,
    threadId: how.threadId ?? null,
    ...(how.app
      ? { origin: "mcp" as const, meta: APP }
      : how.surface
        ? { origin: "surface" as const, meta: WHATSAPP }
        : {}),
  });
  if (!how.hold) await drainOutbox(f.db, f.handlers);
  return m;
}
const kinds = async (userId = f.owner.id) =>
  (await listNotifications(deps(), userId, f.org.id, {})).items.map((n) => n.kind).sort();
const dmRow = async (id: string) => (await listDms(f.db, f.owner.id, f.org.id)).find((d) => d.channelId === id);
const channelRow = async (userId = f.owner.id) =>
  (await listChannels(f.db, userId, f.org.id)).find((c) => c.id === f.general.id);
const runOf = async (triggerMessageId: string) => {
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.triggerMessageId, triggerMessageId));
  if (!run) throw new Error("no run");
  return run;
};
/** Something more the run of `triggerMessageId` posts, and what it brings. */
async function runPosts(triggerMessageId: string, body: string, meta: Record<string, unknown> = {}, threadId?: string) {
  const run = await runOf(triggerMessageId);
  const m = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: run.channelId,
    threadId: threadId ?? null,
    author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
    body,
    meta,
  });
  await drainOutbox(f.db, f.handlers);
  return m;
}
/** A run that `from` woke, as another agent's or the same one's later turn is. */
async function wokenBy(from: { id: string; channelId: string }, hop = 2) {
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: from.channelId,
      threadRootId: from.id,
      triggerMessageId: from.id,
      trigger: "mention",
      hop,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}
async function withBia() {
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await listMembers(f.db, f.org.id); // assigns handles
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await Bun.sleep(2);
  return bia;
}

test("in a DM, the answer to my app pings nobody and isn't unread, and stays the row's last line", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await markChannelRead(f.db, f.owner.id, f.org.id, dm.id);
  await Bun.sleep(2);
  await say(dm.id, "Summarise the release notes", { app: true });

  expect(await kinds()).toEqual([]);
  const row = await dmRow(dm.id);
  expect(row?.unread).toBe(0);
  expect(row?.lastMessage?.authorType).toBe("agent");
  const recent = (await listRecents(f.db, f.owner.id, f.org.id)).find((p) => p.channelId === dm.id);
  expect(recent).toMatchObject({ unread: false, lastMessage: { author: { type: "agent" }, mine: false } });
  // Marked unread, it has nothing of the app's to go back to.
  expect(await markChannelUnread(f.db, f.owner.id, f.org.id, dm.id, f.pubsub)).toBe(false);

  // The same words typed by me: as ever.
  await say(dm.id, "Summarise the release notes");
  expect(await kinds()).toEqual(["agent_reply"]);
  expect((await dmRow(dm.id))?.unread).toBe(1);
});

test("with a server's caches on: my app's answer is no news, my own next one is", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  enableCaches();
  await say(dm.id, "Summarise the release notes", { app: true });
  expect(await kinds()).toEqual([]);
  await say(dm.id, "Summarise the release notes");
  expect(await kinds()).toEqual(["agent_reply"]);
});

test("an app's answer landing after real news leaves the place unread", async () => {
  f = await setup();
  const bia = await withBia();
  await markChannelRead(f.db, f.owner.id, f.org.id, f.general.id);
  await Bun.sleep(2);
  await say(f.general.id, `@${f.agent.handle} check the build`, { app: true, hold: true });
  const [asked] = await f.db.select().from(schema.agentRuns);
  await Bun.sleep(2);
  await say(f.general.id, "Lunch is here", { userId: bia.id, hold: true });
  await Bun.sleep(2);
  await runPosts(asked?.triggerMessageId ?? "", "The build is green");
  const place = async () =>
    (await listRecents(f.db, f.owner.id, f.org.id)).find((p) => p.channelId === f.general.id && !p.threadId);
  // My own message counts as the visit: only what landed after it is news.
  expect(await place()).toMatchObject({ unread: true, lastMessage: { author: { type: "agent" } } });
  expect((await channelRow())?.unreadCount).toBe(1);
  await markChannelRead(f.db, f.owner.id, f.org.id, f.general.id);
  expect((await place())?.unread).toBe(false);
});

test("in a thread, it is quiet for me alone: who follows it still hears and counts it", async () => {
  f = await setup();
  const bia = await withBia();
  const root = await say(f.general.id, "Release checklist", { app: true });
  await setThreadFollow(deps(), bia.id, f.org.id, root.id, true);
  await markThreadRead(deps(), bia.id, f.org.id, root.id);
  await Bun.sleep(2);
  await say(f.general.id, `@${f.agent.handle} is the build green?`, { app: true, threadId: root.id });

  expect(await kinds()).toEqual([]);
  expect(await countUnreadThreads(f.db, f.owner.id, f.org.id)).toBe(0);
  expect((await channelRow())?.unreadCount).toBe(0);
  expect(await kinds(bia.id)).toEqual(["thread_reply"]);
  expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(1);
});

test("the live line says for whom it doesn't count, and counts for the rest", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const asked = await say(dm.id, "Any errors overnight?", { app: true });
  const quiet = messageView(await runPosts(asked.id, "None"));
  expect(activityLine(quiet)).toMatchObject({ counts: true, quietFor: f.owner.id, last: { preview: "None" } });
  const typed = await say(dm.id, "And now?");
  expect(activityLine(messageView(await runPosts(typed.id, "Still none")))).not.toHaveProperty("quietFor");
});

test("naming me in the answer notifies and counts", async () => {
  f = await setup();
  await listMembers(f.db, f.org.id);
  const [me] = await f.db
    .select({ handle: schema.organizationMembers.handle })
    .from(schema.organizationMembers)
    .where(eq(schema.organizationMembers.userId, f.owner.id));
  const asked = await say(f.general.id, `@${f.agent.handle} check the build`, { app: true });
  expect(await kinds()).toEqual([]);
  await runPosts(asked.id, `@${me?.handle} the build needs you`);
  expect(await kinds()).toEqual(["mention"]);
  expect(await channelRow()).toMatchObject({ unreadCount: 1, mentionCount: 1 });
});

test("what waits on me still counts as unread: a question, an approval, a key, a screen, a card", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const asked = await say(dm.id, "Deploy the staging site", { app: true });
  expect((await dmRow(dm.id))?.unread).toBe(0);
  const id = "00000000-0000-4000-8000-000000000001";
  const cards: Record<string, unknown>[] = [
    { questionId: id },
    { approvalId: id },
    { secretRequestId: id },
    { bodyCode: "browser_handoff" },
    { actionCard: { kind: "connect_app" } },
    { toolOff: { machineId: id, tool: "commands" } },
  ];
  for (const [i, meta] of cards.entries()) {
    await runPosts(asked.id, "Needs a person", meta);
    expect((await dmRow(dm.id))?.unread).toBe(i + 1);
  }
});

/** The computer's browser, ready, as the browser tools see it. */
const readyBrowser: MachineCaller = {
  status: async (id) =>
    ({
      id,
      orgId: f.org.id,
      name: "Laptop",
      online: true,
      execAllowed: true,
      os: "darwin",
      protocol: 12,
      executors: { browser: { available: true, version: "0.39.1" } },
      paused: null,
      access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
    }) as MachineStatus,
  call: async () => {
    throw new Error("no runner in this test");
  },
};
const publish: ToolSource = {
  name: "ops",
  tools: async () => [
    {
      name: "publish_site",
      description: "Publishes the site",
      scope: "",
      sensitive: true,
      inputSchema: { type: "object", properties: {} },
      execute: async () => ({ content: "done" }),
    },
  ],
};
const WHY = "The person asked for the site to go out today.";
const asks = [
  ["agent_question", "ask_user", { why: WHY, question: "Which site?", choices: ["blog", "docs"] }],
  ["approval", "publish_site", { why: WHY }],
  ["secret_request", "request_secret", { name: "NPM_TOKEN", purpose: "Publish the package", target: "env" }],
  ["browser_handoff", "browser_ask_person", { instructions: "Sign in to example.com" }],
] as const;

test.each(asks)("what my app's request needs from me notifies me: %s", async (kind, name, input) => {
  f = await setup({
    askUser: true,
    machines: true,
    toolSources: [publish, createBrowserHandoffToolSource({ machines: { hub: readyBrowser } })],
    reply: (_req, call) => (call === 1 ? { chunks: [], toolUses: [{ name, input }] } : { chunks: ["Done."] }),
  });
  await connectedComputer(f);
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: BROWSER_SCOPE }]);
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await say(dm.id, "Publish the site", { app: true });
  expect(await kinds()).toContain(kind);
  expect((await dmRow(dm.id))?.unread).toBe(1);
});

const pick = (go_on: boolean) => ({
  title: "The launch post",
  questions: [
    {
      question: "Which picture goes first?",
      options: [{ label: "The lake", recommended: true }, { label: "The pier" }],
    },
  ],
  go_on,
});

test.each([
  ["waits for my pick on its card of options", "ask_choices", pick(false), ["agent_reply"], 1],
  ["opened a vote", "start_poll", { question: "Which day?", options: ["Tuesday", "Friday"] }, ["agent_reply"], 1],
  ["went on with its own pick", "ask_choices", pick(true), [], 0],
] as const)("an answer to my app that %s", async (_what, name, input, heard, unread) => {
  f = await setup({
    blockTools: true,
    reply: (_req, call) => (call === 1 ? { chunks: [], toolUses: [{ name, input }] } : { chunks: ["Pick one."] }),
  });
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await say(dm.id, "Write the launch post", { app: true });
  expect(await f.db.select().from(schema.artifacts)).toHaveLength(1);
  expect(await kinds()).toEqual([...heard]);
  expect((await dmRow(dm.id))?.unread).toBe(unread);
});

test("once I answer its question on the card, what it says next is mine to hear", async () => {
  f = await setup({
    askUser: true,
    reply: (_req, call) =>
      call === 1 ? { chunks: [], toolUses: [{ name: "ask_user", input: asks[0][2] }] } : { chunks: ["Published."] },
  });
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await say(dm.id, "Publish the site", { app: true });
  expect(await kinds()).toEqual(["agent_question"]);
  const [q] = await f.db.select().from(schema.agentQuestions);
  await answerQuestion(deps(), f.owner.id, f.org.id, q?.id ?? "", { text: "The help pages" });
  await drainOutbox(f.db, f.handlers);
  expect(await kinds()).toContain("agent_reply");
  expect((await dmRow(dm.id))?.unread).toBe(2);
});

test("a question I typed that waited with my app's message is answered to me too", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const busy = await say(dm.id, "Look into the slow page", { app: true, hold: true });
  const first = await runOf(busy.id);
  await Bun.sleep(2);
  const typed = await say(dm.id, "When is the launch?", { hold: true });
  await Bun.sleep(2);
  const fromApp = await say(dm.id, "And list the open bugs", { app: true, hold: true });
  expect((await runOf(busy.id)).pendingMessageIds).toEqual([typed.id, fromApp.id]);
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, first.id));
  const next = await releaseInbox(f.db, f.pubsub, first, { reason: "done" });
  expect(next?.runId).toBe((await runOf(fromApp.id)).id);
  await runPosts(fromApp.id, "Friday, and there are two bugs");
  expect(await kinds()).toContain("agent_reply");
});

test("typed into the app's run, I hear its answer where it moved to and in a later run too", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const asked = await say(f.general.id, `@${f.agent.handle} check the build`, { app: true, hold: true });
  const run = await runOf(asked.id);
  await Bun.sleep(2);
  await say(f.general.id, `@${f.agent.handle} and the tests`, { hold: true });
  const from = (runId: string) =>
    insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId, hop: 1 },
      body: "Both are green",
    });
  await f.db.update(schema.agentRuns).set({ channelId: dm.id }).where(eq(schema.agentRuns.id, run.id));
  const moved = await from(run.id);
  expect(moved.meta).not.toHaveProperty("answersAppOf");
  const [later] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: dm.id,
      threadRootId: moved.id,
      triggerMessageId: moved.id,
      trigger: "mention",
      hop: 2,
    })
    .returning();
  expect((await from(later?.id ?? "")).meta).not.toHaveProperty("answersAppOf");
});

test("a DM the agent sends for someone and a routine's result notify as ever", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const asked = await say(dm.id, "Tell Ana the site is up", { app: true });
  await runPosts(asked.id, "The site is up", { agentDm: { fromMessageId: asked.id } });
  expect(await kinds()).toEqual(["dm"]);
  await runPosts(asked.id, "Daily numbers", { viaRoutine: { id: "r1", name: "Daily numbers" } });
  expect(await kinds()).toEqual(["dm", "dm"]);
  expect((await dmRow(dm.id))?.unread).toBe(2);
});

test("once I write there myself while it works, the answer is mine to hear", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await say(dm.id, "Look into the slow page", { app: true, hold: true });
  await Bun.sleep(2);
  await say(dm.id, "Check the images first");
  expect(await kinds()).toContain("agent_reply");
  expect((await dmRow(dm.id))?.unread).toBeGreaterThan(0);
});

test("an answer to a message from an outside chat notifies as ever", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await say(dm.id, "What's on today?", { surface: true });
  expect(await kinds()).toEqual(["agent_reply"]);
  expect((await dmRow(dm.id))?.unread).toBe(1);
});

test("the app's request passed on to another agent stays quiet all the way", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const asked = await say(dm.id, "Ask around about the outage", { app: true });
  const run = await runOf(asked.id);
  const passedOn = await runPosts(asked.id, "Anyone seen the outage?");
  const [second] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: dm.id,
      threadRootId: passedOn.id,
      triggerMessageId: passedOn.id,
      trigger: "mention",
      hop: 2,
      status: "done",
    })
    .returning();
  await runPosts(second?.triggerMessageId ?? "", "It was the cache");
  // The answer it brings back to the first agent, which the server writes for no run.
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 2, stretchId: null },
    body: "It was the cache",
    meta: { notice: { kind: "consult_reply", text: "It was the cache", refs: { runId: run.id } } },
  });
  await drainOutbox(f.db, f.handlers);
  expect(await kinds()).toEqual([]);
  expect((await dmRow(dm.id))?.unread).toBe(0);
});

test("what I type loose in the channel while my app's work goes on leaves its answers quiet, and its own is mine", async () => {
  f = await setup();
  const asked = await say(f.general.id, `@${f.agent.handle} fix the slow page`, { app: true });
  await markChannelRead(f.db, f.owner.id, f.org.id, f.general.id);
  await Bun.sleep(2);
  const typed = await say(f.general.id, `@${f.agent.handle} good morning`, { hold: true });
  await f.db.delete(schema.outbox);

  // The end of its work, the agent it passes it to, and its own later turn, hours after.
  await runPosts(asked.id, "The page is fast again");
  const passedOn = await runPosts(asked.id, "Can you check it?");
  await wokenBy(passedOn);
  await runPosts(passedOn.id, "Checked, it holds");
  const wake = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
    body: "Look at the page again",
    meta: { notice: { kind: "follow_up", text: "Look again", refs: { runId: (await runOf(asked.id)).id, wake: "1" } } },
  });
  await wokenBy(wake);
  await runPosts(wake.id, "Still fast this morning");
  expect(await kinds()).toEqual([]);
  expect((await channelRow())?.unreadCount).toBe(0);

  // What needs me still counts, and so does the answer to what I typed.
  await runPosts(passedOn.id, "Which one goes live?", { questionId: "00000000-0000-4000-8000-000000000001" });
  expect((await channelRow())?.unreadCount).toBe(1);
  await runPosts(typed.id, "Good morning!");
  expect(await kinds()).toEqual(["agent_reply"]);
  expect((await channelRow())?.unreadCount).toBe(2);
});

test("in a DM too: what I type while my app's work goes on in the background has its own answer", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const asked = await say(dm.id, "Fix the slow page", { app: true });
  await Bun.sleep(2);
  await say(dm.id, "What's for lunch?");
  await markChannelRead(f.db, f.owner.id, f.org.id, dm.id);
  await Bun.sleep(2);
  await runPosts(asked.id, "The page is fast again");
  expect((await dmRow(dm.id))?.unread).toBe(0);
});

test("what I type into a run of my app's request, of any agent in it, makes the answers after it mine too", async () => {
  f = await setup();
  const asked = await say(f.general.id, `@${f.agent.handle} fix the slow page`, { app: true });
  const passedOn = await runPosts(asked.id, "Can you check it?");
  const second = await wokenBy(passedOn);
  const third = await wokenBy(await runPosts(passedOn.id, "Checking with the others"), 3);
  await runPosts(third.triggerMessageId, "It holds");
  expect(await kinds()).toEqual([]);

  // Posted loose, then read by the second run: only its step says so (the router's pick, a mention's job).
  await Bun.sleep(2);
  const typed = await say(f.general.id, "Look at the images too", { hold: true });
  await f.db.delete(schema.outbox);
  expect(typed.meta).not.toHaveProperty("steeredRunIds");
  await runPosts(third.triggerMessageId, "Nothing else");
  expect(await kinds()).toEqual([]);
  await addRunStep(f.db, second, "context", { steeredMessageIds: [typed.id] });
  await runPosts(third.triggerMessageId, "The images are fine too");
  expect(await kinds()).toEqual(["agent_reply"]);
});

test("what I type in the thread the app's answer goes to makes it mine, never what I type outside it", async () => {
  f = await setup();
  const root = await say(f.general.id, "Release checklist", { app: true, hold: true });
  const asked = await say(f.general.id, `@${f.agent.handle} is the build green?`, { app: true, threadId: root.id });
  await Bun.sleep(2);
  await say(f.general.id, "Lunch is here", { hold: true });
  await f.db.delete(schema.outbox);
  expect((await runPosts(asked.id, "It is green", {}, root.id)).meta).toHaveProperty("answersAppOf", f.owner.id);
  await Bun.sleep(2);
  await say(f.general.id, "I'm following this one", { threadId: root.id, hold: true });
  await f.db.delete(schema.outbox);
  expect((await runPosts(asked.id, "And the tests passed", {}, root.id)).meta).not.toHaveProperty("answersAppOf");
});
