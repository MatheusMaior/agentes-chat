import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  addChannelMember,
  createAgent,
  createChannel,
  drainOutbox,
  insertMessage,
  MAX_OPEN_APPROVALS,
  NEW_AGENT_DEFAULTS,
  openApprovalsOf,
  openPersonAgentDm,
  openRequestsBlock,
  postPersonMessage,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const HOUR = 3_600_000;

/** A card of `agentId` in `channelId` on a message there, asked `hoursAgo`. */
async function card(
  channelId: string,
  title: string,
  options: {
    threadId?: string;
    agentId?: string;
    status?: "pending" | "approved";
    hoursAgo?: number;
    expiresIn?: number;
  } = {},
) {
  const agentId = options.agentId ?? f.agent.id;
  const message = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body: title,
    threadId: options.threadId,
  });
  const [row] = await f.db
    .insert(schema.approvals)
    .values({
      orgId: f.org.id,
      agentId,
      channelId,
      threadRootId: options.threadId ?? message.id,
      messageId: message.id,
      toolUseId: crypto.randomUUID(),
      tool: "github_merge_pull_request",
      scope: "github:write",
      params: {},
      actionHash: crypto.randomUUID(),
      title,
      status: options.status ?? "pending",
      createdAt: new Date(Date.now() - (options.hoursAgo ?? 1) * HOUR),
      expiresAt: new Date(Date.now() + (options.expiresIn ?? 24) * HOUR),
    })
    .returning();
  return { id: row?.id as string, messageId: message.id };
}

test("the agent reads its own pending cards workspace-wide, newest first; others' and private ones stay out", async () => {
  f = await setup();
  const bea = await addMember(f.db, f.org.id, "member", "Bea");
  const here = await createChannel(f.db, f.owner.id, f.org.id, {
    name: "launch",
    visibility: "private",
    members: [{ userId: bea.id }, { agentId: f.agent.id }],
  });
  const closed = await createChannel(f.db, f.owner.id, f.org.id, { name: "finance", visibility: "private" });
  const ops = await createAgent(f.db, f.owner.id, f.org.id, { name: "Ops", handle: "ops" }, NEW_AGENT_DEFAULTS);

  const inHere = await card(here.id, "Merge PR #42 into main", { hoursAgo: 1 });
  await card(f.general.id, "Deploy the docs site", { hoursAgo: 2 });
  // Bea reads this conversation but not that one: what and where stay there.
  await card(closed.id, "Pay the example.com invoice", { hoursAgo: 3 });
  const sealed = await card(here.id, "Send the sealed report", { hoursAgo: 4 });
  await f.db
    .insert(schema.confidentialThreads)
    .values({ orgId: f.org.id, channelId: here.id, rootMessageId: sealed.messageId });
  await card(here.id, "Another agent's card", { agentId: ops.id });
  await card(here.id, "Already approved", { status: "approved" });
  await card(here.id, "Expired", { expiresIn: -1 });

  const cards = await openApprovalsOf(f.db, f.org.id, f.agent.id, here.id);
  expect(cards.map((c) => [c.title, c.shown])).toEqual([
    ["Merge PR #42 into main", true],
    ["Deploy the docs site", true],
    ["Pay the example.com invoice", false],
    ["Send the sealed report", false],
  ]);
  expect(cards[0]?.link).toContain(`/org/${f.org.id}/c/${here.id}?m=${inHere.messageId}`);

  const block = openRequestsBlock([], cards) ?? "";
  expect(block).toContain("# Your open requests");
  expect(block).toContain('- "Merge PR #42 into main" (`github_merge_pull_request`), in #launch (');
  expect(block).toContain('- "Deploy the docs site" (`github_merge_pull_request`), in #general (');
  expect(block).toContain("asked 1 h ago, expires in 24 h");
  expect(block).not.toContain("invoice");
  expect(block).not.toContain("finance");
  expect(block).not.toContain("sealed");
  expect(block.match(/- a card in a private conversation, /g)).toHaveLength(2);
  // Read from another conversation, none can be taken back: no id, no word of it.
  expect(block).not.toContain("withdraw_request");

  // From #finance, whose only reader (the owner) also reads #launch, the card in #launch is described.
  const fromFinance = await openApprovalsOf(f.db, f.org.id, f.agent.id, closed.id);
  expect(fromFinance.find((c) => c.title === "Merge PR #42 into main")?.shown).toBe(true);

  // Where no person reads, a private conversation's card stays undescribed.
  const [agentsDm] = await f.db
    .insert(schema.channels)
    .values({ orgId: f.org.id, name: "agents", kind: "dm", visibility: "private", createdByUserId: f.owner.id })
    .returning();
  if (!agentsDm) throw new Error("no channel");
  await f.db.insert(schema.channelMembers).values([
    { orgId: f.org.id, channelId: agentsDm.id, agentId: f.agent.id },
    { orgId: f.org.id, channelId: agentsDm.id, agentId: ops.id },
  ]);
  const fromAgents = await openApprovalsOf(f.db, f.org.id, f.agent.id, agentsDm.id);
  expect(fromAgents.map((c) => [c.title, c.shown])).toEqual([
    ["Merge PR #42 into main", false],
    ["Deploy the docs site", true],
    ["Pay the example.com invoice", false],
    ["Send the sealed report", false],
  ]);
});

test("a pending approval names the thread and links to the card, with neither detail in a wider conversation", async () => {
  f = await setup();
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  const agentId = f.agent.id;
  const root = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId: f.owner.id },
    body: "A entrega",
  });
  const nested = await card(dm.id, "Publish the update", { threadId: root.id });
  const main = await card(dm.id, "Check the draft");
  const here = openRequestsBlock([], await openApprovalsOf(f.db, f.org.id, agentId, dm.id));
  expect(here).toContain("in a DM thread");
  expect(here).toContain(`/threads/${root.id}?m=${nested.messageId}`);
  expect(here).toContain("in a DM (");
  expect(here).toContain(`/c/${dm.id}?m=${main.messageId}`);
  const other = await addMember(f.db, f.org.id, "member", "Ana");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: other.id });
  const post = await card(f.general.id, "Review the theme");
  const reply = await card(f.general.id, "Publish the theme", { threadId: post.messageId });
  const outside = openRequestsBlock([], await openApprovalsOf(f.db, f.org.id, agentId, f.general.id));
  expect(outside).toContain("in a thread in #general");
  expect(outside).toContain(`/threads/${post.messageId}?m=${reply.messageId}`);
  expect(outside).toContain("a card in a private conversation");
  expect(outside).not.toContain(root.id);
  expect(outside).not.toContain(nested.messageId);
  expect(outside).not.toContain("DM thread");
  expect(outside).not.toContain("Publish the update");
});

test("past the cap the block says older cards wait too", async () => {
  f = await setup();
  for (let i = 0; i < MAX_OPEN_APPROVALS + 2; i++) await card(f.general.id, `Card ${i}`, { hoursAgo: i + 1 });
  const cards = await openApprovalsOf(f.db, f.org.id, f.agent.id, f.general.id);
  expect(cards).toHaveLength(MAX_OPEN_APPROVALS + 1);
  const block = openRequestsBlock([], cards) ?? "";
  expect(block).toContain('"Card 0"');
  expect(block).not.toContain(`"Card ${MAX_OPEN_APPROVALS}"`);
  expect(block).toContain("- and older ones");
  expect(openRequestsBlock([], [])).toBeNull();
});

test("a run with tools reads its pending cards in its prompt", async () => {
  f = await setup({ askUser: true, reply: () => ({ chunks: ["Ok."] }) });
  const elsewhere = await createChannel(f.db, f.owner.id, f.org.id, { name: "deploys" });
  await addChannelMember(f.db, f.owner.id, f.org.id, elsewhere.id, { agentId: f.agent.id });
  await card(elsewhere.id, "Roll back the API to v2");
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev hi" });
  await drainOutbox(f.db, f.handlers);
  const call = f.provider.calls.find((c) => JSON.stringify(c.request.messages).includes("@dev hi"));
  const system = systemText(call?.request.system ?? "");
  expect(system).toContain("# Your open requests");
  expect(system).toContain('- "Roll back the API to v2" (`github_merge_pull_request`), in #deploys (');
});
