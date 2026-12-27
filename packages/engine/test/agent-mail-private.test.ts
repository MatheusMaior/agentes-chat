import { afterEach, describe, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL, type FakeDelivery } from "@agenteschat/adapters";
import { and, asc, eq, schema } from "@agenteschat/db";
import { issuedBy } from "@agenteschat/db/testing";
import type { ModelRequest } from "@agenteschat/providers";
import {
  createAgent,
  createAgentMailCatchUp,
  createRole,
  decideApproval,
  listAgentEmail,
  mailFed,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  receiveMail,
  releaseHeldEmail,
  removeMember,
  runAuthorityById,
  setAccountServes,
  setAgentEmailSpam,
  setAgentMailServer,
  setMemberRoles,
  strangerMail,
  updateAgent,
  updateAgentEmail,
} from "../src";
import { MAIL_LIMITS } from "../src/agent-mail/limits";
import { type MailWorld, mailWorld, RUI, sentBefore, WHY } from "./agent-mail-fixtures";
import { addMember } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * An agent that answers only some people, by email (ADR 0333): of whoever is outside it answers who it wrote to first,
 * in that conversation, and nobody else.
 */

let w: MailWorld;
afterEach(async () => {
  setAgentMailServer(null);
  const current = w;
  w = undefined as unknown as MailWorld;
  await current?.f.close();
});

const { agentMailItems, agentMailThreads, agentRuns, agents, approvals, machineAccounts, messages, users } = schema;
const RUI_AT = "rui@example.net";
const BIA = "Bia Reis <bia@example.org>";
const BIA_AT = "bia@example.org";
const HOUR = 3600_000;

type Agent = { id: string };
type Address = MailWorld["address"];
type Email = Partial<FakeDelivery>;

const audience = (values: Partial<typeof agents.$inferInsert>, agent: Agent = w.f.agent) =>
  w.f.db.update(agents).set(values).where(eq(agents.id, agent.id));
/** An agent that answers only its owner, and asks nobody before it writes for them. */
async function world(options: Parameters<typeof mailWorld>[0] = {}) {
  w = await mailWorld(options);
  await updateAgent(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { approvalsLevel: "never" });
  await audience({ audienceMode: "owner" });
}
/** A run of a person's own message to the agent. */
async function chat(userId = w.f.owner.id, agent: Agent = w.f.agent) {
  const dm = await openPersonAgentDm(w.f.db, w.f.org.id, userId, agent.id);
  const message = await postPersonMessage(w.f, userId, w.f.org.id, dm.id, { body: "Write to them, please." });
  const [run] = await w.f.db.select().from(agentRuns).where(eq(agentRuns.triggerMessageId, message.id));
  return w.contextOf(run?.id);
}
type To = { to?: string[]; cc?: string[]; bcc?: string[] };
/** The agent writes first, for `userId`: the conversation that began, by its row and at the provider. */
async function writes(to: To = {}, userId = w.f.owner.id, agent: Agent = w.f.agent) {
  const ctx = await chat(userId, agent);
  const input = { to: [RUI_AT], subject: "Forty chairs", body: "Can you deliver on Monday?", ...to };
  expect(await w.call(ctx, "mail_own_send", input)).toMatchObject({ asked: false, isError: false });
  // Over, so what comes next in this chat has a run of its own.
  await w.f.db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, ctx.runId));
  const [item] = await w.f.db
    .select({ id: agentMailItems.id, threadId: agentMailItems.threadId, there: agentMailThreads.providerThreadId })
    .from(agentMailItems)
    .innerJoin(agentMailThreads, eq(agentMailThreads.id, agentMailItems.threadId))
    .where(eq(agentMailItems.runId, ctx.runId));
  if (!item) throw new Error("nothing left");
  return { ...item, runId: ctx.runId };
}
/** What became of an email: `answered` by a run with a stranger's limits, or why not. */
async function got(email: Email, to?: Address) {
  const { item } = await w.arrives({ subject: "Re: Forty chairs", ...email }, to);
  return outcome(item);
}
async function outcome(item: typeof agentMailItems.$inferSelect | undefined) {
  if (!item?.runId) return item?.reason ?? null;
  const authority = await runAuthorityById(w.f.db, w.f.org.id, item.runId);
  if (!mailFed(authority) || !strangerMail(authority)) throw new Error("not a stranger's run");
  return "answered";
}
/** A Claude plan of the owner's, on a computer of theirs. */
async function planOf(values: Partial<typeof machineAccounts.$inferInsert> = {}) {
  const { machineId } = await pairMachine({ db: w.f.db, pubsub: w.f.pubsub }, w.f.owner.id, w.f.org.id, {
    name: "Mac",
    protocol: ACCOUNTS_PROTOCOL,
    exec: true,
  });
  const id = crypto.randomUUID();
  await w.f.db.insert(machineAccounts).values({
    id,
    orgId: w.f.org.id,
    machineId,
    kind: "claude_code",
    label: "Plan",
    status: "active",
    createdBy: w.f.owner.id,
    ...values,
  });
  return id;
}
const itemOf = async (id: string) => (await w.items()).find((i) => i.id === id);
const runs = () => w.f.db.select().from(agentRuns);

describe("who it wrote to first", () => {
  test("is answered there, as anybody outside: by itself, and a card for whatever else its run would do", async () => {
    await world();
    const { there, threadId } = await writes();
    await updateAgent(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { approvalsLevel: "risky" });
    const { item } = await w.arrives({ from: RUI, threadId: there, text: "Monday works." });
    expect(item).toMatchObject({ threadId, reason: null });
    expect(await outcome(item)).toBe("answered");
    const [said] = await w.f.db
      .select()
      .from(messages)
      .where(and(eq(messages.orgId, w.f.org.id), eq(messages.authorType, "app")));
    // It knows what it asked them.
    expect(said?.body).toContain("Can you deliver on Monday?");
    const ctx = await w.contextOf(item.runId);
    expect(await w.call(ctx, "mail_own_send", { to: [BIA_AT], subject: "Hi", body: "Hi." })).toMatchObject({
      asked: true,
    });
    expect(await w.call(ctx, "mail_own_reply", { email_id: item.id, body: "Thank you." })).toMatchObject({
      asked: false,
      isError: false,
    });
    expect(w.ms.sent).toHaveLength(2);
    // And so is what they write after that.
    expect(await got({ from: RUI, threadId: there })).toBe("answered");
  });

  test("its run goes all the way: the answer leaves without a card", async () => {
    const reply = (request: ModelRequest) => {
      const text = JSON.stringify(request.messages);
      const [, id] = /Email id: ([0-9a-f-]{36})/.exec(text) ?? [];
      if (!id || text.includes('"name":"mail_own_reply"')) return { chunks: ["ok"] };
      return {
        chunks: [],
        toolUses: [{ id: "tu_1", name: "mail_own_reply", input: { email_id: id, body: "Then Monday it is." } }],
      };
    };
    await world({ reply });
    const { there } = await writes();
    const { item } = await w.arrives({ from: RUI, threadId: there, text: "Monday works." });
    await w.drain();
    expect(w.ms.sent.at(-1)).toMatchObject({ to: [RUI_AT], text: expect.stringContaining("Then Monday it is.") });
    expect((await runs()).find((r) => r.id === item.runId)?.status).toBe("done");
    expect(await w.f.db.select().from(approvals)).toEqual([]);
  });

  test("in Cc as in To, but not one in Bcc, whose answer tells of nobody else", async () => {
    await world();
    const { there } = await writes({ cc: [BIA_AT], bcc: ["eve@example.com"] });
    expect(await got({ from: BIA, threadId: there })).toBe("answered");
    expect(await got({ from: "eve@example.com", threadId: there })).toBe("audience");
  });

  test("spends the day's places of who writes from outside, and stops where sending is paused", async () => {
    await world();
    const { there } = await writes();
    for (let n = 0; n < MAIL_LIMITS.runsByOutsider; n++)
      expect(await got({ from: RUI, threadId: there })).toBe("answered");
    expect(await got({ from: RUI, threadId: there })).toBe("limit");
    await sentBefore(w, 100);
    await sentBefore(w, 12, { state: "bounced" });
    expect(await got({ from: RUI, threadId: there })).toBe("sending_paused");
  });
});

describe("on a plan that answers only some people", () => {
  test("nobody outside is answered: their run would only fail, and spend a place of the day", async () => {
    await world();
    const { there } = await writes();
    const brainAccountId = await planOf({ replyMode: "owner" });
    await audience({ brain: "claude_code", brainAccountId });
    const before = (await runs()).length;
    expect(await got({ from: RUI, threadId: there })).toBe("plan");
    expect(await runs()).toHaveLength(before);
    await w.f.db.update(machineAccounts).set({ replyMode: "everyone" }).where(eq(machineAccounts.id, brainAccountId));
    expect(await got({ from: RUI, threadId: there })).toBe("answered");
  });

  test("nor by a right hand whose plan serves only its owner", async () => {
    await world({ rightHand: true });
    const [lodi] = await w.f.db
      .select()
      .from(agents)
      .where(and(eq(agents.orgId, w.f.org.id), eq(agents.builtin, RIGHT_HAND)));
    if (!lodi) throw new Error("no right hand");
    await audience({ audienceMode: "people", audienceUserIds: [w.f.owner.id], approvalsLevel: "never" }, lodi);
    const address = await w.addressOf(lodi);
    const { there } = await writes({}, w.f.owner.id, lodi);
    const brainAccountId = await planOf({ shared: true, serves: "owner", useMode: "owner" });
    await audience({ brain: "claude_code", brainAccountId }, lodi);
    // A key would answer in place of the plan.
    await w.f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    expect(await got({ from: RUI, threadId: there }, address)).toBe("plan");
    await setAccountServes({ db: w.f.db }, w.f.owner.id, w.f.org.id, brainAccountId, "everyone");
    expect(await got({ from: RUI, threadId: there }, address)).toBe("answered");
  });
});

describe("nobody else", () => {
  test("a cold email, whatever it calls itself", async () => {
    await world();
    await writes();
    expect(await got({ from: BIA })).toBe("audience");
    // The one it wrote to, elsewhere.
    expect(await got({ from: RUI, subject: "Something else" })).toBe("audience");
    // Once a person has it answer there, the conversation is still one somebody outside began.
    const cold = await w.arrives({ from: BIA });
    const ctx = await chat();
    const answer = { email_id: cold.item.id, body: "Yes." };
    expect(await w.call(ctx, "mail_own_reply", answer)).toMatchObject({ isError: false, asked: false });
    expect(await got({ from: BIA, threadId: cold.threadId })).toBe("audience");
  });

  test("a stranger who quotes the conversation, and an email that only says it is from who is in it", async () => {
    await world();
    const { there, threadId } = await writes();
    const quoted = await w.arrives({ from: BIA, threadId: there });
    expect(await outcome(quoted.item)).toBe("audience");
    expect(quoted.item.threadId).not.toBe(threadId);
    const forged = { dkim: "fail", dmarc: "fail", spf: "fail" } as const;
    for (const trust of ["known_thread", "external", "failed", "unauthenticated"] as const) {
      const { item } = await w.arrives({ from: RUI, threadId: there, trust, authentication: forged });
      expect([trust, item.runId, item.threadId === threadId]).toEqual([trust, null, false]);
    }
    // A signed email of theirs to somebody else, sent on to this inbox with the conversation's headers put on it.
    expect(await got({ from: RUI, threadId: there, toHeader: [BIA_AT] })).toBe("audience");
  });

  test("whom a participant brings in or forwards it to, until the agent itself writes to them", async () => {
    await world();
    const { there } = await writes();
    const { item } = await w.arrives({ from: RUI, threadId: there, cc: [BIA_AT] });
    expect(await outcome(item)).toBe("answered");
    // In the conversation by now, and never written to.
    const [thread] = await w.f.db.select().from(agentMailThreads);
    expect(thread?.participants).toContain(BIA_AT);
    expect(await got({ from: BIA, threadId: there })).toBe("audience");
    expect(await got({ from: "eve@example.com", threadId: there })).toBe("audience");
    const all = { email_id: item.id, body: "Monday, both of you.", cc: [BIA_AT] };
    expect(await w.call(await chat(), "mail_own_reply", all)).toMatchObject({ asked: false, isError: false });
    expect(await got({ from: BIA, threadId: there })).toBe("answered");
    expect(await got({ from: "eve@example.com", threadId: there })).toBe("audience");
  });

  test("an email that never left brings nobody in", async () => {
    await world();
    const { there, id } = await writes();
    const now = (values: Partial<typeof agentMailItems.$inferInsert>) =>
      w.f.db.update(agentMailItems).set(values).where(eq(agentMailItems.id, id));
    await now({ state: "failed" });
    expect(await got({ from: RUI, threadId: there })).toBe("audience");
    await now({ state: "sent" });
    expect(await got({ from: RUI, threadId: there })).toBe("answered");
    // Nor one from before it was kept who of its recipients was from outside.
    await now({ flags: [] });
    expect(await got({ from: RUI, threadId: there })).toBe("audience");
  });

  test("a colleague, an outside collaborator and a colleague agent whom its audience leaves out, copied there or not", async () => {
    await world();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    const guest = await addMember(w.f.db, w.f.org.id, "member", "guest");
    await w.f.db.update(schema.users).set({ emailVerified: true });
    await w.f.db
      .update(schema.organizationMembers)
      .set({ outsideOf: "Northwind" })
      .where(eq(schema.organizationMembers.userId, guest.id));
    const other = await createAgent(
      w.f.db,
      w.f.owner.id,
      w.f.org.id,
      { name: "Atlas", handle: "atlas" },
      { model: "claude-sonnet-5-5" },
    );
    const atlas = await w.addressOf(other);
    const inside = [lin.email, guest.email, atlas.address];
    const { there } = await writes({ cc: inside });
    for (const from of inside) {
      expect([from, await got({ from, threadId: there })]).toEqual([from, "audience"]);
      expect([from, await got({ from })]).toEqual([from, "audience"]);
    }
    expect(await got({ from: RUI, threadId: there })).toBe("answered");
  });

  test("not whom it answers here, beside somebody outside: with a stranger's limits, whoever began", async () => {
    await world();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    await w.f.db.update(schema.users).set({ emailVerified: true });
    const mine = w.f.owner.email;
    const { there } = await writes({ cc: [mine] });
    expect(await got({ from: mine, cc: [RUI_AT], threadId: there })).toBe("answered");
    // One somebody outside began: its own stays unanswered, and so does a colleague the audience leaves out.
    const cold = await w.arrives({ from: BIA, cc: [mine, lin.email], subject: "A visit" });
    expect(await outcome(cold.item)).toBe("audience");
    const beside = { cc: [BIA_AT], subject: "Re: A visit", threadId: cold.threadId };
    expect(await got({ from: lin.email, ...beside })).toBe("audience");
    expect(await got({ from: mine, ...beside })).toBe("answered");
    expect(await got({ from: `Ana <${mine}>`, trust: "failed", ...beside })).not.toBe("answered");
  });

  test("a colleague's own email to somebody else, which whoever got it sends on unchanged", async () => {
    await world();
    const mine = w.f.owner.email;
    const before = (await runs()).length;
    const sent = { from: mine, toHeader: [RUI_AT] };
    expect(await got({ ...sent, subject: "The old offer" })).toBe("audience");
    const { there } = await writes({ cc: [mine] });
    expect(await got({ ...sent, threadId: there })).toBe("audience");
    expect(await runs()).toHaveLength(before + 1);
  });

  test("a colleague copied there, once they have left or their account has another address", async () => {
    await world();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    const nia = await addMember(w.f.db, w.f.org.id, "member", "nia");
    await w.f.db.update(users).set({ emailVerified: true });
    const alone = await writes({ to: [lin.email] });
    const { there } = await writes({ cc: [lin.email, nia.email] });
    await removeMember(w.f.db, w.f.owner.id, w.f.org.id, lin.id);
    await w.f.db.update(users).set({ email: "nia.new@example.com" }).where(eq(users.id, nia.id));
    expect(await got({ from: lin.email, threadId: alone.there })).toBe("audience");
    expect(await got({ from: lin.email, threadId: there })).toBe("audience");
    expect(await got({ from: nia.email, threadId: there })).toBe("audience");
    const { item } = await w.arrives({ from: RUI, threadId: there });
    expect(await outcome(item)).toBe("answered");
    // Written to since they left, they are somebody outside like any other.
    const both = { email_id: item.id, body: "Monday, both of you.", cc: [lin.email], why: WHY };
    const ctx = await chat();
    // Asked once whether it means to write to them again so soon.
    expect((await w.call(ctx, "mail_own_reply", both)).isError).toBe(true);
    expect(await w.call(ctx, "mail_own_reply", both)).toMatchObject({ asked: false, isError: false });
    expect(await got({ from: lin.email, threadId: there })).toBe("answered");
    expect(await got({ from: nia.email, threadId: there })).toBe("audience");
  });

  test("but whoever it brings in from outside as it answers a colleague there", async () => {
    await world();
    const { there } = await writes({ cc: [w.f.owner.email] });
    const { item } = await w.arrives({ from: w.f.owner.email, threadId: there, cc: [RUI_AT] });
    const both = { email_id: item.id, body: "Bia joins us.", cc: [BIA_AT] };
    expect(await w.call(await chat(), "mail_own_reply", both)).toMatchObject({ asked: false, isError: false });
    expect(await got({ from: BIA, threadId: there })).toBe("answered");
  });

  test("where several agents are in the thread, each answers whom it wrote to itself", async () => {
    await world();
    const other = await createAgent(
      w.f.db,
      w.f.owner.id,
      w.f.org.id,
      { name: "Atlas", handle: "atlas" },
      { model: "claude-sonnet-5-5" },
    );
    await audience({ audienceMode: "owner" }, other);
    const atlas = await w.addressOf(other);
    const { there } = await writes({ cc: [atlas.address] });
    const first = await w.arrives(
      { from: `Dev <${w.address.address}>`, toHeader: [RUI_AT], cc: [atlas.address] },
      atlas,
    );
    expect(await outcome(first.item)).toBe("audience");
    expect(await got({ from: RUI, threadId: there })).toBe("answered");
    expect(await got({ from: RUI, threadId: first.threadId }, atlas)).toBe("audience");
  });
});

describe("whom it wrote for", () => {
  test("still has to be one it answers: narrowed since, or gone, nobody outside is answered", async () => {
    await world();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    const nia = await addMember(w.f.db, w.f.org.id, "member", "nia");
    await audience({ audienceMode: "people", audienceUserIds: [lin.id, nia.id] });
    const forLin = await writes({}, lin.id);
    const forNia = await writes({ to: [BIA_AT] }, nia.id);
    expect(await got({ from: RUI, threadId: forLin.there })).toBe("answered");
    expect(await got({ from: BIA, threadId: forNia.there })).toBe("answered");
    await audience({ audienceUserIds: [nia.id] });
    expect(await got({ from: RUI, threadId: forLin.there })).toBe("audience");
    expect(await got({ from: BIA, threadId: forNia.there })).toBe("answered");
    await removeMember(w.f.db, w.f.owner.id, w.f.org.id, nia.id);
    expect(await got({ from: BIA, threadId: forNia.there })).toBe("audience");
    // Opened to everyone, it answers as any other does.
    await audience({ audienceMode: "everyone" });
    expect(await got({ from: RUI, threadId: forLin.there })).toBe("answered");
  });

  test("a member who asked by email is behind what it wrote for them", async () => {
    await world();
    const asked = await w.arrives({ from: w.f.owner.email, text: "Ask Rui for the chairs." });
    const { item } = asked;
    const ctx = await w.contextOf(item.runId);
    const input = { to: [RUI_AT], subject: "Forty chairs", body: "Can you deliver on Monday?" };
    expect(await w.call(ctx, "mail_own_send", input)).toMatchObject({ asked: false, isError: false });
    const there = w.ms.sent.at(-1)?.threadId;
    expect(await got({ from: RUI, threadId: there })).toBe("answered");
    // Somebody outside takes part by now where the member asked, which is another conversation.
    await w.arrives({ from: w.f.owner.email, threadId: asked.threadId, cc: [BIA_AT] });
    expect(await got({ from: RUI, threadId: there })).toBe("answered");
    await audience({ audienceMode: "people", ownerUserId: null });
    expect(await got({ from: RUI, threadId: there })).toBe("audience");
  });

  test("a routine writes for who made it", async () => {
    await world();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    const { there, runId } = await writes();
    const [run] = await w.f.db.update(agentRuns).set({ background: true }).where(eq(agentRuns.id, runId)).returning();
    const madeBy = async (creatorUserId: string) => {
      const routineBrief = {
        routineId: crypto.randomUUID(),
        routineRunId: crypto.randomUUID(),
        creatorUserId,
        deliverTo: { channelId: w.f.general.id },
      };
      await w.f.db
        .update(messages)
        .set({ meta: { routineBrief } })
        .where(eq(messages.id, run?.triggerMessageId ?? ""));
      return got({ from: RUI, threadId: there });
    };
    expect(await madeBy(w.f.owner.id)).toBe("answered");
    expect(await madeBy(lin.id)).toBe("audience");
  });

  test("with nobody behind the run, who approved the email; with nobody at all, no one", async () => {
    await world();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    const first = await writes();
    const { item } = await w.arrives({ from: RUI, threadId: first.there });
    const ctx = await w.contextOf(item.runId);
    const asks = { to: [BIA_AT], subject: "Forty chairs", body: "Can you take them?" };
    expect(await w.call(ctx, "mail_own_send", asks)).toMatchObject({ asked: true });
    const [card] = await w.f.db.select().from(approvals);
    await decideApproval(w.f, w.f.owner.id, w.f.org.id, card?.id ?? "", { decision: "approve" });
    const [approved] = await w.f.db.select().from(approvals);
    if (!approved || !w.f.tools) throw new Error("no card");
    expect((await w.f.tools.executeApproved(ctx, approved)).content).toStartWith("Sent");
    const thread = (await w.f.db.select().from(agentMailThreads).orderBy(asc(agentMailThreads.id))).at(-1);
    const there = thread?.providerThreadId;
    expect(await got({ from: BIA, threadId: there })).toBe("answered");
    await w.f.db.update(approvals).set({ decidedByUserId: lin.id }).where(eq(approvals.id, approved.id));
    expect(await got({ from: BIA, threadId: there })).toBe("audience");
    await w.f.db.update(agentMailItems).set({ runId: crypto.randomUUID() }).where(eq(agentMailItems.id, first.id));
    expect(await got({ from: RUI, threadId: first.there })).toBe("audience");
  });

  test("an agent a role answers for, and one nobody does", async () => {
    await world();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    const role = await createRole(w.f.db, w.f.owner.id, w.f.org.id, {
      name: "Support",
      permissions: ["talk_to_agents", "dm_agents"],
    });
    await setMemberRoles(w.f.db, w.f.owner.id, w.f.org.id, lin.id, [role.id]);
    await audience({ ownerUserId: null, ownerRoleId: role.id });
    const { there } = await writes({}, lin.id);
    expect(await got({ from: RUI, threadId: there })).toBe("answered");
    await setMemberRoles(w.f.db, w.f.owner.id, w.f.org.id, lin.id, []);
    expect(await got({ from: RUI, threadId: there })).toBe("audience");
    await setMemberRoles(w.f.db, w.f.owner.id, w.f.org.id, lin.id, [role.id]);
    // It answers nobody at all by now.
    await audience({ ownerRoleId: null });
    expect(await got({ from: RUI, threadId: there })).toBe("audience");
    await audience({ audienceMode: "people", audienceUserIds: [lin.id] });
    expect(await got({ from: RUI, threadId: there })).toBe("answered");
  });

  test("the right hand by the same rule", async () => {
    await world({ rightHand: true });
    const [lodi] = await w.f.db
      .select()
      .from(agents)
      .where(and(eq(agents.orgId, w.f.org.id), eq(agents.builtin, RIGHT_HAND)));
    if (!lodi) throw new Error("no right hand");
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    await audience({ audienceMode: "people", audienceUserIds: [lin.id], approvalsLevel: "never" }, lodi);
    const address = await w.addressOf(lodi);
    const { there } = await writes({}, lin.id, lodi);
    expect(await got({ from: RUI, threadId: there }, address)).toBe("answered");
    expect(await got({ from: BIA }, address)).toBe("audience");
    await audience({ audienceUserIds: [] }, lodi);
    expect(await got({ from: RUI, threadId: there }, address)).toBe("audience");
  });
});

describe("an email taken back out of Spam", () => {
  const spam = (threadId: string | null, on: boolean) =>
    setAgentEmailSpam(w.f, w.f.owner.id, { orgId: w.f.org.id, agentId: w.f.agent.id, threadId: threadId ?? "" }, on);

  test("is answered again by the rule as it stands then", async () => {
    await world();
    const { there } = await writes();
    const { item } = await w.arrives({ from: RUI, threadId: there });
    await spam(item.threadId, true);
    await spam(item.threadId, false);
    const again = await itemOf(item.id);
    expect(await outcome(again)).toBe("answered");
    expect(again?.runId).not.toBe(item.runId);
    await spam(item.threadId, true);
    await audience({ audienceMode: "people", ownerUserId: null });
    await spam(item.threadId, false);
    expect(await outcome(await itemOf(item.id))).toBe("audience");
  });

  test("a cold one stays unanswered, and one held as it came in is answered only as a reply", async () => {
    await world();
    const cold = await w.arrives({ from: BIA });
    await spam(cold.item.threadId, true);
    await spam(cold.item.threadId, false);
    expect(await outcome(await itemOf(cold.item.id))).toBe("audience");
    const { there } = await writes();
    const release = async (email: Email) => {
      const { item } = await w.arrives({ ...email, verdict: "quarantined", heldReason: "phishing" });
      const at = { orgId: w.f.org.id, agentId: w.f.agent.id, threadId: item.threadId ?? "", itemId: item.id };
      await releaseHeldEmail(w.f, w.f.owner.id, at);
      return outcome(await itemOf(item.id));
    };
    expect(await release({ from: RUI, threadId: there })).toBe("answered");
    expect(await release({ from: "eve@example.com", threadId: there })).toBe("audience");
  });
});

test("an email left unanswered before stays so: no look, webhook or later reply starts a run for it", async () => {
  await world();
  await w.f.db.update(schema.agentAddresses).set({ receivesFrom: new Date(Date.now() - 48 * HOUR) });
  const { there } = await writes();
  const old = await w.arrives({ from: RUI, threadId: there });
  await w.f.db
    .update(agentMailItems)
    .set({ runId: null, reason: "audience" })
    .where(eq(agentMailItems.id, old.item.id));
  await w.f.db.delete(agentRuns).where(eq(agentRuns.id, old.item.runId ?? ""));
  const before = (await runs()).length;
  await receiveMail(w.f.db, { inboxId: w.address.inboxId, emailId: old.emailId });
  await createAgentMailCatchUp(w.f.db, "https://app.example.com/hook")(new Date(Date.now() + HOUR));
  await w.drain();
  expect(await itemOf(old.item.id)).toMatchObject({ runId: null, reason: "audience" });
  expect(await runs()).toHaveLength(before);
  expect(await got({ from: RUI, threadId: there })).toBe("answered");
  expect(await itemOf(old.item.id)).toMatchObject({ runId: null, reason: "audience" });
});

test("the mailbox counts both as unread, says why one has no answer and nothing of the other", async () => {
  await world();
  const { there } = await writes();
  await w.arrives({ from: RUI, threadId: there, subject: "Re: Forty chairs" });
  await w.arrives({ from: BIA, subject: "A lamp" });
  const page = () => listAgentEmail(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { filter: "inbox" });
  const { counts, threads, notice } = await page();
  expect(counts).toMatchObject({ unread: 2, all: 2 });
  expect(threads.map((t) => [t.address, t.unread, t.state, t.reason])).toEqual([
    [BIA_AT, true, "not_answered", "audience"],
    [RUI_AT, true, null, null],
  ]);
  expect(notice).toBe("audience");
  await updateAgentEmail(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { writers: "team" });
  expect((await page()).notice).toBeNull();
  // Who may write comes first: the rest of the rule is never asked.
  expect(await got({ from: RUI, threadId: there })).toBe("not_allowed");
});

test("an agent that answers everyone is asked nothing of it", async () => {
  await world();
  const { there } = await writes();
  /** How often it is read who the agent answers, and whether the conversation's first email is. */
  const asked = async (email: Email) => {
    const { emailId } = w.ms.deliver({ to: w.address.address, from: RUI, ...email });
    const issued = await issuedBy(() => receiveMail(w.f.db, { inboxId: w.address.inboxId, emailId }));
    return [
      issued.filter((q) => q.includes("agents.audience_mode")).length,
      issued.filter((q) => q.includes("any(o.flags)")).length,
    ];
  };
  expect(await asked({ threadId: there })).toEqual([2, 1]);
  await audience({ audienceMode: "everyone" });
  expect(await asked({ threadId: there })).toEqual([1, 0]);
  expect(await asked({ from: BIA })).toEqual([1, 0]);
});
