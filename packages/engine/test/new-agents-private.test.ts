import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  type Agent,
  addChannelMember,
  agentsLike,
  audienceOf,
  canTalkTo,
  createAgent,
  createRole,
  findsAgent,
  getMembership,
  getTeam,
  hidesAgentPage,
  insertMessage,
  listsAgentTo,
  openDm,
  ownsOrManagesAgent,
  postPersonMessage,
  setAgentAudience,
  setMemberRoles,
  speakerFor,
  type ToolContext,
  viaAgent,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * A new agent starts private and is shared on purpose (ADR 0085 addendum): what someone outside it meets, by hand and
 * through another agent, until it is shared, once it is, and after it is taken back.
 */

setDefaultTimeout(60_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const make = (input: Partial<Parameters<typeof createAgent>[3]> = {}, actor = f.owner.id) =>
  createAgent(
    f.db,
    actor,
    f.org.id,
    { name: "Nino", handle: "nino", credentialId: f.credential.id, ...input },
    { model: "claude-sonnet-5-5" },
  );
const deps = () => ({ db: f.db, pubsub: f.pubsub });
const runsOf = async (messageId: string) =>
  f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));

/** Lia, a member with no say over agents, in #general, where @nino is too. */
async function world() {
  f = await setup({ askAgent: true, reply: () => ({ chunks: ["ok"] }) });
  const lia = await addMember(f.db, f.org.id, "member", "lia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: lia.id });
  const nino = await make();
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: nino.id });
  return { lia, nino };
}

/** What `userId` may do with the agent now, by hand and through @dev, who answers everyone. */
async function reach(userId: string, agentId: string) {
  const [agent] = (await f.db.select().from(schema.agents).where(eq(schema.agents.id, agentId))) as [Agent];
  const membership = await getMembership(f.db, userId, f.org.id);
  const speaker = await speakerFor(f.db, f.org.id, userId);
  const sent = await postPersonMessage(deps(), userId, f.org.id, f.general.id, { body: "@nino oi" });
  const dm = await openDm(f.db, userId, f.org.id, { agentId }).then(
    () => true,
    () => false,
  );
  return {
    listed: listsAgentTo(agent, userId, membership),
    team: (await getTeam(f.db, userId, f.org.id)).agents.some((a) => a.id === agentId),
    page: !hidesAgentPage(agent, userId, membership),
    dm,
    mention: (await runsOf(sent.id)).some((r) => r.agentId === agentId),
    found: findsAgent(agent, userId, viaAgent(speaker)),
    consulted: await consults(userId),
  };
}

/** Whether a run of @dev for this person gets @nino to work on what it asks. */
async function consults(userId: string) {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId },
    body: "@dev pergunta pro nino",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run?.id ?? "",
    channelId: f.general.id,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
  };
  const out = await f.tools?.invoke(ctx, {
    toolUseId: `tu_${crypto.randomUUID()}`,
    name: "ask_agent",
    input: { agent: "@nino", question: "A fatura foi paga?" },
  });
  return out?.type === "result" && !out.output.isError;
}

const ALL = { listed: true, team: true, page: true, dm: true, mention: true, found: true, consulted: true };
const NONE = { listed: false, team: false, page: false, dm: false, mention: false, found: false, consulted: false };

test("private, then shared, then taken back: a colleague reaches it by no way, by every way at once, and by none again", async () => {
  const { lia, nino } = await world();
  expect(audienceOf(nino)).toEqual({ mode: "owner", userIds: [], roleIds: [], consultable: false });
  expect(await reach(f.owner.id, nino.id)).toEqual(ALL);
  expect(await reach(lia.id, nino.id)).toEqual(NONE);

  await setAgentAudience(f.db, f.owner.id, f.org.id, nino.id, { mode: "everyone", userIds: [] });
  expect(await reach(lia.id, nino.id)).toEqual(ALL);

  await setAgentAudience(f.db, f.owner.id, f.org.id, nino.id, { mode: "owner", userIds: [] });
  // The DM opened while it was shared stays theirs to read; a message in it starts nothing.
  expect(await reach(lia.id, nino.id)).toEqual({ ...NONE, dm: true });
  const dm = await openDm(f.db, lia.id, f.org.id, { agentId: nino.id });
  const sent = await postPersonMessage(deps(), lia.id, f.org.id, dm.id, { body: "oi" });
  expect(await runsOf(sent.id)).toEqual([]);
  expect(sent.notices?.[0]).toMatchObject({ agentId: nino.id, code: "audience.only" });
});

test("a colleague it doesn't answer hears whom it answers, by name, to ask them", async () => {
  const { lia, nino } = await world();
  const sent = await postPersonMessage(deps(), lia.id, f.org.id, f.general.id, { body: "@nino oi" });
  expect(sent.notices).toEqual([
    expect.objectContaining({
      agentId: nino.id,
      code: "audience.only",
      params: expect.objectContaining({ userIds: [f.owner.id], names: ["ana"] }),
    }),
  ]);
});

test("someone who asks for an agent like a colleague's private one is never told it exists", async () => {
  const { lia } = await world();
  const like = (userId: string) => agentsLike(f.db, f.org.id, [{ name: "Nino", role: "Faturamento" }], userId);
  expect(await like(lia.id)).toEqual([]);
  expect(await like(f.owner.id)).toEqual([{ draft: "Nino", name: "Nino", handle: "nino", role: "" }]);
});

test("whoever holds the role that answers for it uses it; with nobody answering for it, everyone does", async () => {
  f = await setup();
  const lia = await addMember(f.db, f.org.id, "member", "lia");
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const finance = await createRole(f.db, f.owner.id, f.org.id, { name: "Financeiro" });
  await setMemberRoles(f.db, f.owner.id, f.org.id, lia.id, [finance.id]);
  const talks = async (a: Agent, userId: string) => canTalkTo(a, userId, await speakerFor(f.db, f.org.id, userId));
  const team = await make({ handle: "caixa", ownerRoleId: finance.id });
  expect(team).toMatchObject({ audienceMode: "owner", ownerUserId: null, ownerRoleId: finance.id });
  expect([await talks(team, lia.id), await talks(team, rui.id)]).toEqual([true, false]);
  const nobodys = await make({ handle: "geral", ownerUserId: null });
  expect(nobodys.audienceMode).toBe("everyone");
  expect(await talks(nobodys, rui.id)).toBe(true);
});

test("who may talk to it given as it is made holds, and other agents still consult it for nobody else unless told", async () => {
  f = await setup();
  const lia = await addMember(f.db, f.org.id, "member", "lia");
  const everyone = await make({ handle: "um", audience: { mode: "everyone", userIds: [] } });
  expect(audienceOf(everyone)).toMatchObject({ mode: "everyone", consultable: false });
  const some = await make({ handle: "dois", audience: { mode: "people", userIds: [lia.id] } });
  expect(audienceOf(some)).toEqual({ mode: "people", userIds: [lia.id], roleIds: [], consultable: false });
  const consulted = await make({ handle: "tres", audience: { mode: "owner", userIds: [], consultable: true } });
  expect(audienceOf(consulted)).toMatchObject({ mode: "owner", consultable: true });
  // With nobody answering for it, "only its owner" is nobody.
  await expect(make({ handle: "quatro", ownerUserId: null, audience: { mode: "owner", userIds: [] } })).rejects.toThrow(
    "Only an agent with an owner",
  );
});

test("an agent already there, and the workspace's right hand, keep answering everyone", async () => {
  f = await setup({ rightHand: true });
  const lia = await addMember(f.db, f.org.id, "member", "lia");
  await f.db
    .insert(schema.agents)
    .values({ orgId: f.org.id, name: "Antiga", handle: "antiga", model: "auto", ownerUserId: f.owner.id });
  await make();
  const speaker = await speakerFor(f.db, f.org.id, lia.id);
  const rows = await f.db.select().from(schema.agents).where(eq(schema.agents.orgId, f.org.id));
  const others = rows.filter((a) => a.handle !== "nino");
  expect(others.map((a) => a.builtin)).toContain("right_hand");
  for (const a of others) expect(canTalkTo(a, lia.id, speaker)).toBe(true);
  expect(rows.find((a) => a.handle === "antiga")).toMatchObject({ audienceMode: "everyone", consultable: true });
});

test("a workspace's administrator lists, opens and manages a member's private agent; who merely edits agents doesn't", async () => {
  f = await setup();
  const lia = await addMember(f.db, f.org.id, "member", "lia");
  const gil = await addMember(f.db, f.org.id, "member", "gil");
  const keys = await createRole(f.db, f.owner.id, f.org.id, { name: "Chaves", permissions: ["manage_agents"] });
  await setMemberRoles(f.db, f.owner.id, f.org.id, gil.id, [keys.id]);
  const hers = await make({ credentialId: null }, lia.id);
  const rights = async (userId: string) => {
    const membership = await getMembership(f.db, userId, f.org.id);
    return {
      listed: listsAgentTo(hers, userId, membership),
      page: !hidesAgentPage(hers, userId, membership),
      manages: ownsOrManagesAgent(hers, userId, membership),
      talks: canTalkTo(hers, userId, await speakerFor(f.db, f.org.id, userId)),
    };
  };
  expect(await rights(f.owner.id)).toEqual({ listed: true, page: true, manages: true, talks: false });
  // Its facts alone: who made it, when and what it spent, nothing to change.
  expect(await rights(gil.id)).toEqual({ listed: false, page: true, manages: false, talks: false });
});
