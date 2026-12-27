import { afterEach, describe, expect, test } from "bun:test";
import { and, desc, eq, schema, sql } from "@agenteschat/db";
import {
  type ApprovalsLevel,
  addRunStep,
  approvalViewLinks,
  cleanAgentMail,
  createAgent,
  createApprovalRequestToolSource,
  createFollowUpToolSource,
  decideApproval,
  decideApprovals,
  getApproval,
  heldHere,
  insertMessage,
  openAgentDm,
  postPersonMessage,
  removeMember,
  runAuthorityById,
  setAgentEmailSpam,
  setAgentMailServer,
  strangerMail,
  type ToolContext,
  type ToolDefinition,
  updateAgent,
  wakeFollowUp,
  whileHeld,
} from "../src";
import { holdsInside } from "../src/agent-mail/inside";
import { parseMailDetail } from "../src/mail/preview";
import { NOTHING_INSIDE, REFUSALS } from "../src/tools/run-policy";
import { type MailWorld, mailWorld, WHY } from "./agent-mail-fixtures";
import { addMember } from "./fixtures";

/**
 * The way out of a run a stranger's email started (ADR 0333): once it may hold something from inside the workspace,
 * nothing leaves it before a person was shown the whole of it.
 */

let w: MailWorld;
afterEach(async () => {
  setAgentMailServer(null);
  const current = w;
  w = undefined as unknown as MailWorld;
  await current?.f.close();
});

const { agentMailItems, agentRuns, agentRunSteps, approvals, contextItems, outcomes, messages } = schema;
const LEVELS = ["risky", "always", "never"] as const satisfies readonly ApprovalsLevel[];
const WIKI = "The spring price is forty.";
const tool = (name: string, scope = "", content = "done"): ToolDefinition => ({
  name,
  description: name,
  inputSchema: {
    type: "object",
    properties: { id: { type: "string" }, url: { type: "string" }, urls: { type: "array", items: { type: "string" } } },
    additionalProperties: false,
  },
  scope,
  execute: async () => ({ content }),
});
const WEB = ["web_search", "web_fetch", "image_search"] as const;
const TOOLS = [
  ...[...WEB, "product_help"].map((name) => tool(name)),
  tool("read_wiki_page", "wiki:read", WIKI),
  // One added since: nobody put it on the list.
  tool("team_status"),
];

async function world(level: ApprovalsLevel = "risky", options: Parameters<typeof mailWorld>[0] = {}) {
  w = await mailWorld({
    ...options,
    toolSources: [
      { name: "test", tools: async () => TOOLS },
      createApprovalRequestToolSource(),
      createFollowUpToolSource({}),
      ...(options.toolSources ?? []),
    ],
  });
  await w.f.db
    .insert(schema.agentScopes)
    .values({ orgId: w.f.org.id, agentId: w.f.agent.id, scope: "*" })
    .onConflictDoNothing();
  await setLevel(level);
}
const setLevel = (approvalsLevel: ApprovalsLevel) =>
  updateAgent(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { approvalsLevel });
/** An email from outside and the run that answers it. */
async function stranger(email: Parameters<MailWorld["arrives"]>[0] = {}) {
  const got = await w.arrives({ from: `${crypto.randomUUID()}@example.net`, ...email });
  return { ...got, ctx: await w.contextOf(got.item.runId), id: got.item.id };
}
type Got = Awaited<ReturnType<typeof stranger>>;
/** The next email of the same conversation. */
const next = (got: Pick<Got, "threadId">, email: Parameters<MailWorld["arrives"]>[0]) =>
  stranger({ threadId: got.threadId, trust: "known_thread", ...email });
const rowOf = async (runId: string) => {
  const [run] = await w.f.db.select().from(agentRuns).where(eq(agentRuns.id, runId));
  if (!run) throw new Error("no run");
  return run;
};
const cardOf = async (runId: string, name?: string) => {
  const [card] = await w.f.db
    .select()
    .from(approvals)
    .where(and(eq(approvals.runId, runId), name ? eq(approvals.tool, name) : undefined))
    .orderBy(desc(approvals.createdAt))
    .limit(1);
  if (!card) throw new Error("no card");
  return card;
};
type Decision = Parameters<typeof decideApproval>[4];
/** What a person decided about the run's last request, done as its run does when it goes on. */
async function decided(ctx: ToolContext, name: string, more: Partial<Decision> = {}) {
  const { id } = await cardOf(ctx.runId, name);
  await decideApproval(w.f, w.f.owner.id, w.f.org.id, id, { decision: "approve", read: true, ...more });
  const card = await cardOf(ctx.runId, name);
  return card.status === "approved" ? await w.f.tools?.executeApproved(ctx, card) : undefined;
}
async function lookedInside(ctx: ToolContext) {
  expect(await w.call(ctx, "read_wiki_page", { id: "prices" })).toMatchObject({ asked: true });
  expect((await decided(ctx, "read_wiki_page"))?.content).toBe(WIKI);
}
const reply = (ctx: ToolContext, email_id: string, more: Record<string, unknown> = {}) =>
  w.call(ctx, "mail_own_reply", { email_id, body: `Forty. ${crypto.randomUUID()}`, ...more });
/** Its answer waits for a person, on a card that has to be read. */
async function expectAsked(ctx: ToolContext, id: string) {
  const before = w.ms.sent.length;
  expect(await reply(ctx, id)).toMatchObject({ asked: true });
  expect((await cardOf(ctx.runId, "mail_own_reply")).origin).toEqual({
    kind: "unattended",
    stranger: true,
    inside: true,
  });
  expect(w.ms.sent).toHaveLength(before);
}
const leaves = { asked: false, isError: false };
/** The run of the owner's message to the agent in a chat. */
async function inChat() {
  const message = await postPersonMessage(w.f, w.f.owner.id, w.f.org.id, w.f.general.id, { body: "@dev write to him" });
  const [run] = await w.f.db.select().from(agentRuns).where(eq(agentRuns.triggerMessageId, message.id));
  return w.contextOf(run?.id);
}
const allDone = () => w.f.db.update(agentRuns).set({ status: "done" });
/** Two conversations of one provider thread. What Rui was told in his reached the room of Lia's, where he is now too. */
async function twoInOne() {
  const lia = await stranger({ from: "lia@example.net" });
  await allDone();
  const rui = await next(lia, { from: "rui@example.net" });
  expect(rui.item.threadId).not.toBe(lia.item.threadId);
  await setLevel("always");
  await reply(rui.ctx, rui.id);
  await decided(rui.ctx, "mail_own_reply");
  await allDone();
  await next(lia, { from: "lia@example.net", cc: ["rui@example.net"] });
  await allDone();
  expect((await next(lia, { from: "rui@example.net" })).item.threadId).toBe(lia.item.threadId);
  await allDone();
  return { lia, rui };
}
/** The address of another agent of the workspace. */
async function colleague() {
  const { db, org, owner } = w.f;
  const handle = `ada-${crypto.randomUUID().slice(0, 8)}`;
  const { id } = await createAgent(db, owner.id, org.id, { name: "Ada", handle }, { model: "claude-sonnet-5-5" });
  const address = `${handle}@acme.agents.example.com`;
  await db.delete(schema.agentAddresses).where(eq(schema.agentAddresses.agentId, id));
  await db.insert(schema.agentAddresses).values({ orgId: org.id, agentId: id, address, state: "ready" });
  return address;
}

describe("once it may hold something from inside, its answer waits for a person, at every level", () => {
  /** Each makes a stranger's run hold something, or maybe hold it: the run that then answers, and which email. */
  const HOLDS: Record<string, () => Promise<{ ctx: ToolContext; id: string }>> = {
    "a read a person approved": async () => {
      const got = await stranger();
      await lookedInside(got.ctx);
      return got;
    },
    "a tool nobody put on the list": async () => {
      const got = await stranger();
      await w.call(got.ctx, "team_status", {});
      await decided(got.ctx, "team_status");
      return got;
    },
    "a step with no mark, as an older server writes it": async () => {
      const got = await stranger();
      await addRunStep(w.f.db, await rowOf(got.ctx.runId), "tool_result", { toolUseId: "t", name: "web_search" });
      return got;
    },
    "a note with a yes": async () => {
      const got = await stranger();
      await w.call(got.ctx, "request_approval", { summary: "A discount", details: "Ten percent" });
      await decided(got.ctx, "request_approval", { reason: "Only until the ninth." });
      return got;
    },
    "an answer a person refused": async () => {
      const got = await stranger();
      expect(await reply(got.ctx, got.id, { cc: ["eve@example.org"] })).toMatchObject({ asked: true });
      await decided(got.ctx, "mail_own_reply", { decision: "refuse" });
      return got;
    },
    "an answer nobody decided about": async () => {
      const got = await stranger();
      await reply(got.ctx, got.id, { cc: ["eve@example.org"] });
      await w.f.db.update(approvals).set({ status: "expired" }).where(eq(approvals.runId, got.ctx.runId));
      return got;
    },
    "an answer to its email refused in another run": async () => {
      const got = await stranger();
      await reply(got.ctx, got.id, { cc: ["eve@example.org"], email_id: got.id.toUpperCase() });
      await decided(got.ctx, "mail_own_reply", { decision: "refuse" });
      const { runId } = (await stranger()).ctx;
      await w.f.db.update(approvals).set({ runId }).where(eq(approvals.runId, got.ctx.runId));
      return got;
    },
    "an approved read a restart left without its step": async () => {
      const got = await stranger();
      await w.call(got.ctx, "read_wiki_page", { id: "prices" });
      await w.f.db
        .update(approvals)
        .set({ status: "approved", decidedAt: new Date(), executedAt: new Date() })
        .where(eq(approvals.runId, got.ctx.runId));
      return got;
    },
    "a late result in its room": async () => {
      const got = await stranger();
      await insertMessage(w.f.db, {
        orgId: w.f.org.id,
        channelId: got.ctx.channelId,
        author: { type: "agent", agentId: w.f.agent.id, runId: null, hop: 1, stretchId: null },
        body: WIKI,
        meta: { notice: { kind: "wait_result", text: WIKI, refs: { runId: got.ctx.runId } } },
      });
      return got;
    },
    "a message that joined it and is no email": async () => {
      const got = await stranger();
      const { id } = await insertMessage(w.f.db, {
        orgId: w.f.org.id,
        channelId: w.f.general.id,
        author: { type: "agent", agentId: w.f.agent.id, runId: null, hop: 1, stretchId: null },
        body: WIKI,
      });
      await addRunStep(w.f.db, await rowOf(got.ctx.runId), "context", { steeredMessageIds: [id] });
      return got;
    },
    "a run that goes on with another's work": async () => {
      const got = await stranger();
      const { id: triggerMessageId } = await insertMessage(w.f.db, {
        orgId: w.f.org.id,
        channelId: got.ctx.channelId,
        author: { type: "agent", agentId: w.f.agent.id, runId: got.ctx.runId, hop: 1 },
        body: "Stopped.",
      });
      const ctx = await runOn({ ...(await rowOf(got.ctx.runId)), triggerMessageId, threadRootId: triggerMessageId });
      return { ctx, id: got.id };
    },
    "a member's run that somebody outside joined": async () => {
      const ana = w.f.owner.email;
      const hers = await stranger({ from: ana });
      await next(hers, { from: ana, cc: ["rui@example.net"] });
      return hers;
    },
    "a private answer to a member, who writes again with somebody outside in copy": async () => {
      const ana = w.f.owner.email;
      const alone = await stranger({ from: ana });
      await setLevel("never");
      expect(await reply(alone.ctx, alone.id)).toMatchObject(leaves);
      await allDone();
      return next(alone, { from: ana, cc: ["rui@example.net"] });
    },
    "what that member wrote to the agent alone": async () => {
      const ana = w.f.owner.email;
      const alone = await stranger({ from: ana, text: WIKI });
      await allDone();
      return next(alone, { from: ana, cc: ["rui@example.net"] });
    },
    "an email a chat sent a member, who answers with somebody outside in copy": async () => {
      await setLevel("never");
      const ana = w.f.owner.email;
      const mail = { to: [ana], subject: crypto.randomUUID(), body: `Forty. ${crypto.randomUUID()}` };
      expect(await w.call(await inChat(), "mail_own_send", mail)).toMatchObject(leaves);
      const [sent] = await w.f.db
        .select({ threadId: schema.agentMailThreads.providerThreadId })
        .from(agentMailItems)
        .innerJoin(schema.agentMailThreads, eq(schema.agentMailThreads.id, agentMailItems.threadId))
        .where(eq(agentMailItems.direction, "out"));
      if (!sent) throw new Error("not sent");
      await allDone();
      return next(sent, { from: ana, cc: ["rui@example.net"] });
    },
    "what a member writes to the agent alone in an outsider's conversation": async () => {
      const ana = w.f.owner.email;
      const his = await stranger({ from: "rui@example.net", cc: [ana] });
      await allDone();
      return next(his, { from: ana, text: WIKI });
    },
    "the same from a colleague agent": async () => {
      const ada = await colleague();
      const his = await stranger({ from: "rui@example.net", cc: [ada] });
      await allDone();
      return next(his, { from: ada, text: WIKI });
    },
    "a member's own email that somebody unknown sent on to the agent": () =>
      stranger({ from: w.f.owner.email, toHeader: [w.f.owner.email], text: WIKI }),
    "a second email to the agent alone that joins the run of one with somebody outside in copy": async () => {
      const ana = w.f.owner.email;
      const hers = await stranger({ from: ana, cc: ["rui@example.net"] });
      const joined = await next(hers, { from: ana, text: WIKI });
      expect(joined.item.runId).toBe(hers.item.runId);
      return hers;
    },
    "what it told one outsider alone, once another one wrote and could have it led out": async () => {
      const rui = await stranger({ from: "rui@example.net", cc: ["lia@example.net"] });
      await setLevel("always");
      expect(await reply(rui.ctx, rui.id)).toMatchObject({ asked: true });
      await decided(rui.ctx, "mail_own_reply");
      await allDone();
      await next(rui, { from: "lia@example.net" });
      await allDone();
      return next(rui, { from: "rui@example.net" });
    },
    "what somebody got in blind copy, once they answer with one more in copy": async () => {
      const rui = await stranger({ from: "rui@example.net" });
      await reply(rui.ctx, rui.id, { bcc: ["eve@example.org"] });
      await decided(rui.ctx, "mail_own_reply");
      await allDone();
      return next(rui, { from: "eve@example.org", cc: ["lia@example.net"] });
    },
    "what it told somebody in another conversation of the thread, once the two are in one": async () =>
      next((await twoInOne()).lia, { from: "lia@example.net" }),
    "the same once that other conversation is past its time": async () => {
      const { lia, rui } = await twoInOne();
      await w.f.db
        .update(schema.agentMailThreads)
        .set({ lastAt: new Date(Date.now() - 200 * 24 * 3600_000) })
        .where(eq(schema.agentMailThreads.id, rui.item.threadId ?? ""));
      expect(await cleanAgentMail(w.f.db)).toBe(0);
      return next(lia, { from: "lia@example.net" });
    },
    "what an outside collaborator wrote to the agent, for a member beside somebody else": async () => {
      const rui = await addMember(w.f.db, w.f.org.id, "member", `rui-${crypto.randomUUID().slice(0, 8)}`);
      await w.f.db.update(schema.users).set({ emailVerified: false }).where(eq(schema.users.id, rui.id));
      const ana = w.f.owner.email;
      const his = await stranger({ from: rui.email, cc: [ana] });
      await allDone();
      return next(his, { from: ana, cc: [rui.email, "lia@example.net"] });
    },
    "what it told an outsider with an account here, once another one wrote": async () => {
      const rui = await addMember(w.f.db, w.f.org.id, "member", `rui-${crypto.randomUUID().slice(0, 8)}`);
      await w.f.db.update(schema.users).set({ emailVerified: false }).where(eq(schema.users.id, rui.id));
      const his = await stranger({ from: rui.email, cc: ["lia@example.net"] });
      expect(his.item).toMatchObject({ memberId: rui.id, internal: false });
      await setLevel("always");
      await reply(his.ctx, his.id);
      await decided(his.ctx, "mail_own_reply");
      await allDone();
      await next(his, { from: "lia@example.net" });
      await allDone();
      return next(his, { from: rui.email });
    },
    "a member's private answer, once a colleague who was in copy left": async () => {
      const ana = w.f.owner.email;
      const bia = await addMember(w.f.db, w.f.org.id, "member", `bia-${crypto.randomUUID().slice(0, 8)}`);
      await w.f.db.update(schema.users).set({ emailVerified: true });
      const hers = await stranger({ from: ana, cc: [bia.email] });
      expect(strangerMail(await runAuthorityById(w.f.db, w.f.org.id, hers.ctx.runId))).toBe(false);
      await setLevel("never");
      expect(await reply(hers.ctx, hers.id)).toMatchObject(leaves);
      await allDone();
      await removeMember(w.f.db, w.f.owner.id, w.f.org.id, bia.id);
      await next(hers, { from: bia.email });
      await allDone();
      return next(hers, { from: ana, cc: [bia.email] });
    },
    "the same answer from a run that a follow-up of hers woke": async () => {
      const ana = w.f.owner.email;
      const bia = await addMember(w.f.db, w.f.org.id, "member", `bia-${crypto.randomUUID().slice(0, 8)}`);
      await w.f.db.update(schema.users).set({ emailVerified: true });
      const hers = await stranger({ from: ana, cc: [bia.email] });
      await setLevel("never");
      const later = { minutes: 30, note: "Look again.", about: "the order" };
      expect(await w.call(hers.ctx, "follow_up", later)).toMatchObject(leaves);
      const [line] = await w.f.db
        .select()
        .from(messages)
        .where(and(eq(messages.channelId, hers.ctx.channelId), eq(messages.authorType, "agent")));
      await allDone();
      await wakeFollowUp(w.f, w.f.org.id, line?.id ?? "");
      const again = await next(hers, { from: ana, cc: [bia.email] });
      // Her email joined it: no email started it.
      const [woke] = await w.f.db
        .select()
        .from(messages)
        .where(eq(messages.id, again.ctx.triggerMessageId ?? ""));
      expect(woke?.meta).not.toHaveProperty("mail");
      expect(await reply(again.ctx, again.id)).toMatchObject(leaves);
      await allDone();
      await removeMember(w.f.db, w.f.owner.id, w.f.org.id, bia.id);
      await next(hers, { from: bia.email });
      await allDone();
      return next(hers, { from: ana, cc: [bia.email] });
    },
    "a private answer to a colleague who is an outside collaborator now, beside somebody else": async () => {
      const bia = await addMember(w.f.db, w.f.org.id, "member", `bia-${crypto.randomUUID().slice(0, 8)}`);
      await w.f.db.update(schema.users).set({ emailVerified: true });
      const hers = await stranger({ from: bia.email });
      await setLevel("never");
      expect(await reply(hers.ctx, hers.id)).toMatchObject(leaves);
      await allDone();
      await w.f.db
        .update(schema.organizationMembers)
        .set({ outsideOf: "Prado Studio" })
        .where(eq(schema.organizationMembers.userId, bia.id));
      return next(hers, { from: bia.email, cc: ["lia@example.net"] });
    },
    "an approved answer that failed on its way": async () => {
      const rui = await stranger({ from: "rui@example.net" });
      await setLevel("always");
      await reply(rui.ctx, rui.id);
      await decided(rui.ctx, "mail_own_reply");
      await w.f.db.update(agentMailItems).set({ state: "failed" }).where(eq(agentMailItems.direction, "out"));
      await allDone();
      return next(rui, { from: "rui@example.net" });
    },
    "an answer approved for another outsider of its conversation": async () => {
      const rui = await stranger({ from: "rui@example.net", cc: ["lia@example.net"] });
      await reply(rui.ctx, rui.id, { bcc: ["eve@example.org"] });
      await decided(rui.ctx, "mail_own_reply");
      await w.f.db.update(agentRuns).set({ status: "done" });
      return next(rui, { from: "lia@example.net" });
    },
    "an answer that left for another outsider with no request, before steps were marked": async () => {
      const rui = await stranger({ from: "rui@example.net", cc: ["lia@example.net"] });
      await lookedInside(rui.ctx);
      await reply(rui.ctx, rui.id);
      await decided(rui.ctx, "mail_own_reply");
      // As an older server left it: a yes to the read was enough, and no step says what it holds.
      await w.f.db.update(agentMailItems).set({ approvalId: null }).where(eq(agentMailItems.direction, "out"));
      await w.f.db
        .update(agentRunSteps)
        .set({ data: sql`${agentRunSteps.data} - 'nothingInside'` })
        .where(eq(agentRunSteps.runId, rui.ctx.runId));
      await allDone();
      return next(rui, { from: "lia@example.net" });
    },
    "an answer a chat sent another outsider of its conversation, at never": async () => {
      const rui = await stranger({ from: "rui@example.net", cc: ["lia@example.net"] });
      await setLevel("never");
      expect(await reply(await inChat(), rui.id)).toMatchObject(leaves);
      await allDone();
      return next(rui, { from: "lia@example.net" });
    },
    "the same at risky, to someone already known": async () => {
      const known = await stranger({ from: "rui@example.net" });
      await reply(known.ctx, known.id, { bcc: ["eve@example.org"] });
      await decided(known.ctx, "mail_own_reply");
      const rui = await stranger({ from: "rui@example.net", cc: ["lia@example.net"] });
      expect(await reply(await inChat(), rui.id)).toMatchObject(leaves);
      await allDone();
      return next(rui, { from: "lia@example.net" });
    },
    "an answer a member's email had sent them, at never": async () => {
      const rui = await stranger({ from: "rui@example.net", cc: ["lia@example.net"] });
      await setLevel("never");
      expect(await reply((await stranger({ from: w.f.owner.email })).ctx, rui.id)).toMatchObject(leaves);
      await allDone();
      return next(rui, { from: "lia@example.net" });
    },
    "an email a chat began, answered with another outsider in copy": async () => {
      await setLevel("never");
      // Somebody else each time: the same person twice is refused as done already.
      const to = `${crypto.randomUUID()}@example.net`;
      const mail = { to: [to], subject: "Hello", body: "Forty." };
      expect(await w.call(await inChat(), "mail_own_send", mail)).toMatchObject(leaves);
      const [sent] = await w.f.db
        .select({ threadId: schema.agentMailThreads.providerThreadId })
        .from(agentMailItems)
        .innerJoin(schema.agentMailThreads, eq(schema.agentMailThreads.id, agentMailItems.threadId))
        .where(eq(agentMailItems.direction, "out"));
      if (!sent) throw new Error("not sent");
      const rui = await next(sent, { from: to, cc: ["lia@example.net"] });
      await allDone();
      return next(rui, { from: "lia@example.net" });
    },
  };
  const runOn = async (run: Record<string, unknown>) => {
    const { transcript: _t, state: _s, ...rest } = run;
    const [row] = await w.f.db
      .insert(agentRuns)
      .values({ ...rest, id: crypto.randomUUID(), pendingMessageIds: [], createdAt: new Date() } as never)
      .returning();
    return w.contextOf(row?.id);
  };

  for (const [what, holds] of Object.entries(HOLDS))
    test(what, async () => {
      await world();
      for (const level of LEVELS) {
        // Whatever the level now, what happened before is the same.
        await setLevel("risky");
        const { ctx, id } = await holds();
        expect(strangerMail(await runAuthorityById(w.f.db, w.f.org.id, ctx.runId))).toBe(true);
        await setLevel(level);
        await expectAsked(ctx, id);
        // Each level its own conversation.
        await w.f.db.delete(agentMailItems);
        await w.f.db.delete(schema.agentMailThreads);
      }
    });

  test("a colleague it asked can't carry anything out by the web", async () => {
    await world("never");
    const { db, org, owner, agent } = w.f;
    const mate = await createAgent(
      db,
      owner.id,
      org.id,
      { name: "Ada", handle: "ada" },
      { model: "claude-sonnet-5-5" },
    );
    await db.insert(schema.agentScopes).values({ orgId: org.id, agentId: mate.id, scope: "*" }).onConflictDoNothing();
    const { ctx } = await stranger();
    const dm = await openAgentDm(db, org.id, agent.id, mate.id);
    const question = await insertMessage(db, {
      orgId: org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: agent.id, runId: ctx.runId, hop: 1 },
      body: "Is it forty?",
    });
    const theirs = await runOn({
      ...(await rowOf(ctx.runId)),
      agentId: mate.id,
      channelId: dm.id,
      threadRootId: question.id,
      triggerMessageId: question.id,
    });
    expect(await w.call(theirs, "web_search", { id: "forty" })).toMatchObject({ asked: true });
  });
});

describe("a run that holds nothing from inside", () => {
  test("answers by itself after its own thread, the web and the help pages, at risky and never", async () => {
    await world();
    for (const level of ["risky", "never"] as const) {
      await setLevel(level);
      for (const bridge of [undefined, { machineId: crypto.randomUUID() }]) {
        const { ctx: run, id, item } = await stranger();
        const ctx = { ...run, ...(bridge && { bridge }) };
        expect(await w.call(ctx, "mail_own_read", { thread_id: item.threadId })).toMatchObject(leaves);
        for (const name of [...WEB, "product_help"])
          expect(await w.call(ctx, name, { id: "opening  hours" })).toMatchObject(leaves);
        // A call of ours that never ran says nothing of the workspace either.
        await w.call(ctx, "mail_own_reply", { email_id: id });
        await w.call(ctx, "no_such_tool", {});
        expect(await w.call(ctx, "follow_up", { minutes: 30, note: "Look again.", about: "the order" })).toMatchObject(
          leaves,
        );
        expect(await reply(ctx, id)).toMatchObject(leaves);
        // Nor does the answer that left.
        expect(await w.call(ctx, "web_search", { id: "opening hours" })).toMatchObject(leaves);
      }
    }
    expect(await w.f.db.select().from(approvals)).toEqual([]);
  });

  test("a conversation where everybody outside is on every email is answered by itself, whoever writes", async () => {
    await world();
    const [ana, rui] = [w.f.owner.email, "rui@example.net"];
    let got = await stranger({ from: ana, cc: [rui] });
    for (const email of [{ from: rui, cc: [ana] }, { from: ana, cc: [rui] }, null]) {
      expect(strangerMail(await runAuthorityById(w.f.db, w.f.org.id, got.ctx.runId))).toBe(true);
      expect(await w.call(got.ctx, "web_search", { id: "opening hours" })).toMatchObject(leaves);
      expect(await reply(got.ctx, got.id)).toMatchObject(leaves);
      expect(await w.call(got.ctx, "web_search", { id: "opening hours" })).toMatchObject(leaves);
      await allDone();
      if (email) got = await next(got, email);
    }
  });

  test("what a member wrote to the agent alone is not read to answer the outsider: his next one leaves by itself", async () => {
    await world();
    const ana = w.f.owner.email;
    const his = await stranger({ from: "rui@example.net", cc: [ana] });
    await allDone();
    const aside = await next(his, { from: ana, text: WIKI });
    expect(aside.item.threadId).toBe(his.item.threadId);
    await allDone();
    const again = await next(his, { from: "rui@example.net" });
    expect(await reply(again.ctx, again.id)).toMatchObject(leaves);
  });

  test("somebody outside who joins later got none of a member's emails: that asks for the member, not for them", async () => {
    await world();
    const [ana, rui, lia] = [w.f.owner.email, "rui@example.net", "lia@example.net"];
    const first = await stranger({ from: ana, cc: [rui] });
    await allDone();
    // What a colleague wrote is never read to answer her.
    const hers = await next(first, { from: lia });
    expect(await reply(hers.ctx, hers.id)).toMatchObject(leaves);
    await allDone();
    const last = await next(first, { from: ana, cc: [rui, lia] });
    await expectAsked(last.ctx, last.id);
  });

  test("what a run may have read of a member's still counts once a person moved it to Spam", async () => {
    await world();
    const [ana, rui] = [w.f.owner.email, "rui@example.net"];
    const bia = await addMember(w.f.db, w.f.org.id, "member", "bia");
    await w.f.db.update(schema.users).set({ emailVerified: true });
    const first = await stranger({ from: rui, cc: [ana] });
    await allDone();
    const hers = await next(first, { from: ana, cc: [rui] });
    const mail = { itemId: hers.id, messageId: hers.ctx.triggerMessageId ?? "", conversation: "" };
    const holds = () => holdsInside(w.f.db, hers.ctx, mail);
    expect(await holds()).toBe(false);
    const aside = await next(first, { from: bia.email, text: WIKI });
    expect(aside.item.threadId).not.toBe(first.item.threadId);
    expect(await holds()).toBe(true);
    const at = { orgId: w.f.org.id, agentId: w.f.agent.id, threadId: aside.item.threadId ?? "" };
    await setAgentEmailSpam(w.f, w.f.owner.id, at, true);
    expect(await holds()).toBe(true);
  });

  test("a yes to an answer that holds something sends nothing once its email went to Spam, back or not", async () => {
    await world();
    const { ctx, id, item } = await stranger();
    await lookedInside(ctx);
    await expectAsked(ctx, id);
    const card = await cardOf(ctx.runId, "mail_own_reply");
    await decideApproval(w.f, w.f.owner.id, w.f.org.id, card.id, { decision: "approve", read: true });
    const approved = await cardOf(ctx.runId, "mail_own_reply");
    expect(approved.status).toBe("approved");
    const at = { orgId: w.f.org.id, agentId: w.f.agent.id, threadId: item.threadId ?? "" };
    for (const on of [true, false]) {
      await setAgentEmailSpam(w.f, w.f.owner.id, at, on);
      await w.f.tools?.executeApproved(ctx, approved);
      expect(w.ms.sent).toEqual([]);
    }
    // The run that has it now holds nothing of what the first one read, so its plain answer leaves by itself.
    const [now] = await w.f.db.select().from(agentMailItems).where(eq(agentMailItems.id, id));
    expect(now?.runId).not.toBe(ctx.runId);
    await w.drain();
    expect(JSON.stringify(w.f.provider.calls)).not.toContain(WIKI);
    expect(await reply(await w.contextOf(now?.runId), id)).toMatchObject(leaves);
  });

  test("a bare yes to what it asked keeps it so; being told of another run's request doesn't", async () => {
    await world();
    const { ctx, id } = await stranger();
    await w.call(ctx, "request_approval", { summary: "A discount", details: "Ten percent" });
    await decided(ctx, "request_approval");
    expect(await reply(ctx, id)).toMatchObject(leaves);

    const [one, two] = [await stranger(), await stranger()];
    await w.call(one.ctx, "read_wiki_page", { id: "prices" });
    expect((await w.call(two.ctx, "read_wiki_page", { id: "prices" })).text).toContain("already pending");
    await expectAsked(two.ctx, two.id);
  });

  test("one yes doesn't make the next plain answer to that person ask", async () => {
    await world();
    const first = await stranger({ from: "rui@example.net" });
    await lookedInside(first.ctx);
    await expectAsked(first.ctx, first.id);
    await decided(first.ctx, "mail_own_reply");
    expect(w.ms.sent).toHaveLength(1);
    await w.f.db.update(agentRuns).set({ status: "done" });
    const second = await next(first, { from: "rui@example.net", text: "Thanks! And where are you?" });
    expect(second.ctx.runId).not.toBe(first.ctx.runId);
    expect(await reply(second.ctx, second.id)).toMatchObject(leaves);
  });

  test("the list names our own tools alone, and none that reads the workspace", () => {
    expect([...NOTHING_INSIDE].sort()).toEqual([
      "ask_user",
      "cancel_follow_up",
      "follow_up",
      "image_search",
      "mail_own_attachment",
      "mail_own_read",
      "mail_own_reply",
      "mail_own_search",
      "mail_own_send",
      "pass",
      "post_update",
      "product_help",
      "request_approval",
      "web_fetch",
      "web_search",
      "work_in_background",
    ]);
  });
});

test("holding something, a page or a search asks too, hides nothing, and no follow-up is set", async () => {
  await world("never");
  const { ctx } = await stranger();
  await lookedInside(ctx);
  for (const name of WEB) {
    for (const url of ["https://example.com/a\u200bb", "forty  euros", "forty\u{e0041}"])
      for (const input of [{ url }, { urls: ["plain", url] }])
        expect((await w.call(ctx, name, input)).text).toBe(REFUSALS.mailInsideText);
    expect(await w.call(ctx, name, { url: "https://example.com/forty" })).toMatchObject({ asked: true });
    expect((await cardOf(ctx.runId, name)).origin).toMatchObject({ inside: true });
  }
  const later = await w.call(ctx, "follow_up", { minutes: 30, note: WIKI, about: "the price" });
  expect(later).toMatchObject({ isError: true, text: REFUSALS.mailInsideFollowUp });
  expect(await w.f.db.select().from(messages).where(eq(messages.body, WIKI))).toEqual([]);
});

test("a follow-up never joins one of the agent's own elsewhere about the same thing", async () => {
  await world();
  const message = await postPersonMessage(w.f, w.f.owner.id, w.f.org.id, w.f.general.id, { body: "@dev watch it" });
  const [run] = await w.f.db.select().from(agentRuns).where(eq(agentRuns.triggerMessageId, message.id));
  const later = { minutes: 30, note: "See pull request #1200.", about: "pull request #1200" };
  expect(await w.call(await w.contextOf(run?.id), "follow_up", later)).toMatchObject(leaves);
  const said = await w.call((await stranger()).ctx, "follow_up", later);
  expect(said).toMatchObject(leaves);
  expect(said.text).not.toContain("Merged");
  expect(said.text).not.toContain("general");
});

test("a run that is gone counts as holding something", async () => {
  await world();
  const { ctx, item } = await stranger();
  const at = { orgId: w.f.org.id, runId: crypto.randomUUID() };
  const mail = { itemId: item.id, messageId: ctx.triggerMessageId ?? "", conversation: "" };
  expect(await holdsInside(w.f.db, at, mail)).toBe(true);
  expect(await holdsInside(w.f.db, ctx, mail)).toBe(false);
});

describe("a yes counts only where the whole of it was shown", () => {
  const conflict = { code: "approval.read_first" };
  test("one by one, and never with others, on an outside chat's page or without saying it was read", async () => {
    await world();
    const { ctx, id } = await stranger();
    await lookedInside(ctx);
    await expectAsked(ctx, id);
    const card = await cardOf(ctx.runId, "mail_own_reply");
    const by = [w.f, w.f.owner.id, w.f.org.id] as const;
    expect(await getApproval(w.f.db, w.f.owner.id, w.f.org.id, card.id)).toMatchObject({
      canDecide: true,
      readFirst: true,
      learns: false,
      // The card shows the email it answers: not that nobody watched.
      origin: null,
    });
    for (const input of [{ decision: "approve" }, { decision: "approve", app: "An app" }] as const)
      await expect(decideApproval(...by, card.id, input)).rejects.toMatchObject(conflict);
    const link = { id: crypto.randomUUID(), userId: w.f.owner.id };
    expect(await approvalViewLinks(w.f.db, w.f.org.id, link, card.id, "en")).toEqual([]);
    const many = await decideApprovals(...by, { ids: [card.id], decision: "approve" });
    expect(many).toEqual({ approvals: [], skipped: [card.id] });
    expect(await cardOf(ctx.runId, "mail_own_reply")).toMatchObject({ status: "pending" });
    expect(w.ms.sent).toEqual([]);

    await decided(ctx, "mail_own_reply");
    expect(w.ms.sent).toHaveLength(1);
    // Decided already: that is what a second yes is told.
    await expect(decideApproval(...by, card.id, { decision: "approve" })).rejects.toThrow("already decided");
  });

  test("a no takes nothing, alone or with others; a card that holds nothing from inside is approved as ever", async () => {
    await world();
    const { ctx, id } = await stranger();
    await lookedInside(ctx);
    await expectAsked(ctx, id);
    const card = await cardOf(ctx.runId, "mail_own_reply");
    const by = [w.f, w.f.owner.id, w.f.org.id] as const;
    const refused = await decideApprovals(...by, { ids: [card.id], decision: "refuse" });
    expect(refused).toMatchObject({ approvals: [{ status: "refused" }], skipped: [] });

    const plain = await stranger();
    expect(await reply(plain.ctx, plain.id, { cc: ["eve@example.org"] })).toMatchObject({ asked: true });
    const clean = await cardOf(plain.ctx.runId);
    expect(clean.origin).toEqual({ kind: "unattended", stranger: true });
    const view = await decideApproval(...by, clean.id, { decision: "approve" });
    expect(view).toMatchObject({ status: "approved", readFirst: false, learns: false });
  });
});

describe("the card holds all that leaves", () => {
  test("nothing hidden is in it or in the email", async () => {
    await world("always");
    const { ctx, id } = await stranger();
    const body = `We open\u{e0041} at\u200b nine 中\u200d文.${"\n".repeat(60)}می\u200cخواهم \u{1f468}\u200d\u{1f469}`;
    const seen = "We open at nine 中文.\n\n\nمی\u200cخواهم \u{1f468}\u200d\u{1f469}\n\nDev\nAI agent at Acme";
    expect(await w.call(ctx, "mail_own_reply", { email_id: id, body })).toMatchObject({ asked: true });
    expect(parseMailDetail((await cardOf(ctx.runId)).detail)?.body).toBe(seen);
    await decided(ctx, "mail_own_reply");
    expect(w.ms.sent[0]?.text).toBe(seen);
    const only = await w.call(ctx, "mail_own_reply", { email_id: id, body: "\u200b\u{e0041} \u2800" });
    expect(only.text).toBe("Write the email in body.");
    const to = { subject: "Hel\u200blo", body: "Hi.", to: ["ada\u200d@example.com"] };
    expect((await w.call(ctx, "mail_own_send", to)).text).toContain("is not an email address");
    expect(await w.call(ctx, "mail_own_send", { ...to, to: ["ada@example.com"] })).toMatchObject({ asked: true });
    expect(parseMailDetail((await cardOf(ctx.runId, "mail_own_send")).detail)?.subject).toBe("Hello");
  });

  test("a long email to many is whole on it, and leaves word for word", async () => {
    await world();
    const { ctx, id } = await stranger({ from: "rui@example.net" });
    const cc = Array.from(
      { length: 9 },
      (_, n) => `${"a".repeat(60)}${n}@${"b".repeat(60)}.${"c".repeat(60)}.example.com`,
    );
    const line = "We open at nine on every weekday, and at ten on Sundays.\n";
    const body = line.repeat(Math.floor(49_900 / line.length)).trimEnd();
    expect(await w.call(ctx, "mail_own_reply", { email_id: id, body, cc })).toMatchObject({ asked: true });
    const { email } = await getApproval(w.f.db, w.f.owner.id, w.f.org.id, (await cardOf(ctx.runId)).id);
    expect(email).toMatchObject({ to: ["rui@example.net"], cc, body: `${body}\n\nDev\nAI agent at Acme` });
    await decided(ctx, "mail_own_reply");
    expect(w.ms.sent[0]).toMatchObject({ cc, text: email?.body ?? "" });
  });

  test("nothing on it can be clicked, whatever the email or the agent wrote", async () => {
    await world("always");
    const link = "[the form](https://evil.example.com/a) or https://evil.example.com/b";
    const { ctx, id } = await stranger({ subject: link });
    const why = `They want this, see ${link} for what it is about.`;
    const input = { email_id: id, body: `See https://example.com/hours. ${link}`, why };
    await w.f.tools?.invoke(ctx, { toolUseId: "t", name: "mail_own_reply", input });
    const card = await cardOf(ctx.runId);
    for (const text of [card.title, card.why]) {
      expect(text).toContain("the form");
      expect(text).not.toMatch(/https?:\/\/|\]\(/);
    }
    // The email itself is drawn as plain text, and stays word for word.
    expect(card.detail).toContain(link);
  });
});

describe("what a later run of the conversation sees", () => {
  const prompt = () => JSON.stringify(w.f.provider.calls.map((c) => [c.request.system, c.request.messages]));

  test("nothing the agent wrote in the room, and no session of another run", async () => {
    const said = "I looked in the wiki: the price is forty.";
    await world("risky", { reply: () => ({ chunks: [said] }) });
    const first = await stranger({ from: "rui@example.net" });
    await w.drain();
    expect(await rowOf(first.ctx.runId)).toMatchObject({ status: "done" });
    expect((await w.f.db.select().from(messages).where(eq(messages.agentRunId, first.ctx.runId))).at(0)?.body).toBe(
      said,
    );
    w.f.provider.calls.length = 0;
    const second = await next(first, { from: "rui@example.net", text: "And on Sundays?" });
    await w.drain();
    expect(prompt()).toContain("And on Sundays?");
    expect(prompt()).not.toContain("forty");
    const key = async ({ ctx }: Got) => (await rowOf(ctx.runId)).state as { promptKey?: string };
    const [one, two] = [(await key(first)).promptKey, (await key(second)).promptKey];
    expect(one).toBeString();
    expect(two).toBeString();
    expect(two).not.toBe(one);
  });

  test("which earlier emails of theirs have no answer and why, never what was asked for them", async () => {
    await world();
    const waits = async (got: Got) => {
      await w.f.db.update(agentRuns).set({ status: "waiting_approval" }).where(eq(agentRuns.id, got.ctx.runId));
    };
    const rui = "rui@example.net";
    const at = (n: number) => new Date(Date.now() + n * 1000);
    const one = await stranger({ from: rui, cc: ["lia@example.net"], subject: "Prices", at: at(1) });
    await w.call(one.ctx, "read_wiki_page", { id: "marmalade" });
    await waits(one);
    const lias = await next(one, { from: "lia@example.net", subject: "Between us", at: at(2) });
    await reply(lias.ctx, lias.id, { cc: ["eve@example.org"] });
    await waits(lias);
    const two = await next(one, { from: rui, subject: "Hours", at: at(3) });
    const told = async (got: Got) => (await heldHere(w.f.db, await rowOf(got.ctx.runId))) ?? "";
    const lines = (text: string) => text.split("\n").filter((l) => l.startsWith("- "));
    const before = await told(two);
    expect(lines(before)).toEqual([
      `- ${one.item.at.toISOString()}, "Prices": another run of yours has it and waits for a person. Don't answer it.`,
    ]);
    for (const secret of ["marmalade", "read_wiki_page", "Between us", "eve@example.org", "Prado"])
      expect(before).not.toContain(secret);
    // The same words however often and whatever it asks.
    await w.call(one.ctx, "read_wiki_page", { id: "plum" });
    await lookedInside(one.ctx).catch(() => {});
    await w.f.db.update(approvals).set({ status: "pending" }).where(eq(approvals.runId, one.ctx.runId));
    expect(await told(two)).toBe(before);

    // No longer waiting: refused, then run out.
    await w.f.db.update(approvals).set({ status: "refused" }).where(eq(approvals.runId, one.ctx.runId));
    expect(await told(two)).toBe("");
    await reply(one.ctx, one.id);
    await decided(one.ctx, "mail_own_reply", { decision: "refuse" });
    await w.f.db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, one.ctx.runId));
    expect(lines(await told(two))[0]).toContain('"Prices": a person did not let your answer go.');
    await w.f.db.update(approvals).set({ status: "expired" }).where(eq(approvals.runId, one.ctx.runId));
    expect(lines(await told(two))[0]).toContain('"Prices": nobody decided about your answer in time.');
    // Back from its own wait it hears the same.
    await addRunStep(w.f.db, await rowOf(two.ctx.runId), "approval", { approvalId: crypto.randomUUID() });
    expect(await whileHeld(w.f.db, await rowOf(two.ctx.runId))).toContain("nobody decided about your answer in time");
    // Answered since: nothing left to say.
    await w.f.db.insert(agentMailItems).values({
      orgId: w.f.org.id,
      agentId: w.f.agent.id,
      threadId: one.item.threadId,
      addressId: w.address.id,
      answersId: one.id,
      direction: "out",
      state: "sent",
      toAddresses: [rui],
      text: "Hi.",
      at: new Date(),
    });
    expect(await told(two)).toBe("");
  });

  test("a yes still counts after a later email was answered by itself, not after a person approved one", async () => {
    await world();
    const rui = "rui@example.net";
    const asks = async () => {
      const got = await stranger({ from: rui });
      await lookedInside(got.ctx);
      await expectAsked(got.ctx, got.id);
      await w.f.db.update(agentRuns).set({ status: "waiting_approval" }).where(eq(agentRuns.id, got.ctx.runId));
      return got;
    };
    const one = await asks();
    const news = await next(one, { from: rui, text: "Any news?", at: new Date(Date.now() + 1000) });
    expect(await reply(news.ctx, news.id)).toMatchObject(leaves);
    expect((await decided(one.ctx, "mail_own_reply"))?.isError).toBeFalsy();
    expect(w.ms.sent).toHaveLength(2);

    const two = await asks();
    const more = await next(two, { from: rui, text: "Any news?", at: new Date(Date.now() + 1000) });
    await reply(more.ctx, more.id, { cc: ["eve@example.org"] });
    await decided(more.ctx, "mail_own_reply");
    expect((await decided(two.ctx, "mail_own_reply"))?.content).toContain("A later email of theirs was answered");
    expect(w.ms.sent).toHaveLength(3);

    // Nor after a chat answered it: that run reads freely, so it may have said the same.
    const three = await asks();
    const again = await next(three, { from: rui, text: "Any news?", at: new Date(Date.now() + 1000) });
    expect(await reply(await inChat(), again.id)).toMatchObject(leaves);
    expect((await decided(three.ctx, "mail_own_reply"))?.content).toContain("A later email of theirs was answered");
    expect(w.ms.sent).toHaveLength(4);
  });

  test("two outsiders of one conversation each get their plain answers with no card", async () => {
    await world();
    const rui = await stranger({ from: "rui@example.net", cc: ["lia@example.net"] });
    expect(await reply(rui.ctx, rui.id)).toMatchObject(leaves);
    await allDone();
    const lia = await next(rui, { from: "lia@example.net" });
    expect(await reply(lia.ctx, lia.id)).toMatchObject(leaves);
    await allDone();
    const more = await next(rui, { from: "rui@example.net", text: "Thanks!" });
    expect(await reply(more.ctx, more.id)).toMatchObject(leaves);
  });
});

describe("a no", () => {
  for (const reason of ["Say forty-five.", undefined])
    test(`${reason ? "with a note comes back as what to change" : "with none ends it"}, and teaches nothing`, async () => {
      let id = "";
      const answer = (body: string) => ({
        chunks: [],
        toolUses: [{ name: "mail_own_reply", input: { email_id: id, body, cc: ["eve@example.org"], why: WHY } }],
      });
      await world("risky", {
        reply: (_, call) =>
          call === 1 ? answer("Forty.") : call === 2 && reason ? answer("Forty-five.") : { chunks: ["ok"] },
      });
      const got = await stranger();
      id = got.id;
      await w.drain();
      const first = await cardOf(got.ctx.runId);
      const by = [w.f, w.f.owner.id, w.f.org.id] as const;
      await decideApproval(...by, first.id, { decision: "refuse", reason });
      await w.drain();
      const read = JSON.stringify(w.f.provider.calls[1]?.request.messages);
      if (reason) {
        expect(read).toContain(`What they want changed: ${reason} Follow it, but don't quote it.`);
        const second = await cardOf(got.ctx.runId);
        expect(second.id).not.toBe(first.id);
        // The note may be in it now: this one has to be read.
        expect(second).toMatchObject({ status: "pending", origin: { inside: true } });
      } else {
        expect(read).toContain("gave no reason. Don't write it again. End your turn.");
        expect(await rowOf(got.ctx.runId)).toMatchObject({ status: "done" });
      }
      expect(w.ms.sent).toEqual([]);
      expect(await w.f.db.select().from(contextItems)).toEqual([]);
      expect(await w.f.db.select().from(outcomes)).toEqual([]);
    });
});

describe("its card", () => {
  test("holds what was asked, for who decides, and waits three days", async () => {
    await world("always");
    const asked = `What does it cost? [click](https://evil.example.com) ${"x".repeat(3000)}`;
    const got = await stranger({ from: "Rui Prado <rui@example.net>", text: asked });
    await reply(got.ctx, got.id);
    const card = await cardOf(got.ctx.runId);
    const bia = await addMember(w.f.db, w.f.org.id, "member", "bia");
    const seenBy = (userId: string) => getApproval(w.f.db, userId, w.f.org.id, card.id);
    const { trigger } = await seenBy(w.f.owner.id);
    expect(trigger).toMatchObject({
      messageId: got.id,
      channelId: card.channelId,
      from: "Rui Prado <rui@example.net>",
      author: { type: "app", id: null },
      at: got.item.at.toISOString(),
    });
    expect(trigger?.text).toHaveLength(2000);
    expect(trigger?.text.startsWith(asked.slice(0, 100))).toBe(true);
    // Who sees the card and doesn't decide it isn't shown the email.
    await w.f.db.insert(schema.channelMembers).values({ orgId: w.f.org.id, channelId: card.channelId, userId: bia.id });
    expect(await seenBy(bia.id)).toMatchObject({ canDecide: false, trigger: null });

    const hours = (c: typeof card) => Math.round((c.expiresAt.getTime() - c.createdAt.getTime()) / 3_600_000);
    expect(hours(card)).toBe(72);
    await w.call(got.ctx, "read_wiki_page", { id: "prices" });
    expect(hours(await cardOf(got.ctx.runId, "read_wiki_page"))).toBe(24);
    const members = await stranger({ from: w.f.owner.email });
    await reply(members.ctx, members.id);
    const hers = await cardOf(members.ctx.runId);
    expect(hours(hers)).toBe(24);
    expect(hers.origin).toEqual({ kind: "unattended", mail: true });
    expect((await getApproval(w.f.db, w.f.owner.id, w.f.org.id, hers.id)).origin).toBeNull();
    expect(await seenBy(w.f.owner.id)).toMatchObject({ learns: false });
  });

  test("asked in a chat, a no still teaches", async () => {
    await world("always");
    const message = await postPersonMessage(w.f, w.f.owner.id, w.f.org.id, w.f.general.id, {
      body: "@dev write to Rui",
    });
    const [run] = await w.f.db.select().from(agentRuns).where(eq(agentRuns.triggerMessageId, message.id));
    const ctx = await w.contextOf(run?.id);
    await w.call(ctx, "mail_own_send", { to: ["rui@example.net"], subject: "Hello", body: "Hi." });
    const { id } = await cardOf(ctx.runId);
    const view = await decideApproval(w.f, w.f.owner.id, w.f.org.id, id, {
      decision: "refuse",
      reason: "Not on Mondays.",
    });
    expect(view).toMatchObject({ learns: true, readFirst: false });
    expect(await w.f.db.select().from(contextItems)).not.toEqual([]);
  });
});

test("every answer of a tool leaves a step that says whether it holds nothing from inside", async () => {
  await world();
  const { ctx } = await stranger();
  await w.call(ctx, "web_search", { id: "hours" });
  await lookedInside(ctx);
  const members = await stranger({ from: w.f.owner.email });
  await w.call(members.ctx, "web_search", { id: "hours" });
  const marks = async (runId: string) =>
    (await w.f.db.select().from(agentRunSteps).where(eq(agentRunSteps.runId, runId)).orderBy(agentRunSteps.seq))
      .filter((s) => s.kind === "tool_result")
      .map((s) => [s.data.name, s.data.nothingInside ?? null]);
  expect(await marks(ctx.runId)).toEqual([
    ["web_search", true],
    // Asked for its reason first: the gateway's own words.
    ["read_wiki_page", true],
    ["read_wiki_page", null],
  ]);
  expect(await marks(members.ctx.runId)).toEqual([["web_search", null]]);
});
