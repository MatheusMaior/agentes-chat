import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  BROWSER_GUIDANCE,
  createAgent,
  createSetupToolSource,
  createToolGateway,
  decideProposal,
  getAgent,
  listProposals,
  NEW_AGENT_DEFAULTS,
  PROPOSE_REMOVE_AGENTS_TOOL,
  postPersonMessage,
  RIGHT_HAND,
  rankTools,
  rightHandPrompt,
  type ToolContext,
  undoAgentAction,
} from "../src";
import { addMember, type Fixture, queuedReviews, settleQueued, setup, withReview } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

/** A run of @dev on what `userId` wrote in #general: its tools act for that person. */
async function devRun(fx: Fixture, userId: string, body: string): Promise<ToolContext> {
  const trigger = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, userId, fx.org.id, fx.general.id, {
    body,
  });
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, trigger.id));
  if (!run) throw new Error("no run");
  return {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: run.id,
    channelId: fx.general.id,
    threadRootId: run.threadRootId,
    triggerMessageId: trigger.id,
  };
}

const gatewayOf = (fx: Fixture) => createToolGateway({ sources: [createSetupToolSource({ pubsub: fx.pubsub })] });
async function call(fx: Fixture, ctx: ToolContext, input: Record<string, unknown>) {
  const res = await gatewayOf(fx).invoke(ctx, {
    toolUseId: `tu_${crypto.randomUUID()}`,
    name: PROPOSE_REMOVE_AGENTS_TOOL,
    input,
  });
  if (res.type !== "result") throw new Error(`not a result: ${res.type}`);
  return res.output;
}

/** The newest change's rows, as `viewer` sees them. */
async function changeRows(fx: Fixture, viewer: string) {
  const made = await fx.db.select().from(schema.contextProposals).orderBy(schema.contextProposals.createdAt);
  const last = made.at(-1)?.createdAt.getTime();
  const ids = made.filter((p) => p.createdAt.getTime() === last).map((p) => p.id);
  return listProposals(fx.db, viewer, fx.org.id, { ids });
}
const receipts = (fx: Fixture) =>
  fx.db.select().from(schema.agentActions).where(eq(schema.agentActions.kind, "agent.settings_changed"));

async function team(fx: Fixture) {
  const make = (name: string, handle: string) =>
    createAgent(fx.db, fx.owner.id, fx.org.id, { name, handle, audienceMode: "everyone" }, NEW_AGENT_DEFAULTS);
  return [await make("Ana", "ana"), await make("Bruno", "bruno"), await make("Caio", "caio")];
}

describe("propose_remove_agents", () => {
  test("any agent with the setup tools archives them at once for who may, never itself or the right hand; Undo brings one back", async () => {
    f = await setup({ rightHand: true });
    const [ana, bruno, caio] = await team(f);
    const ctx = await devRun(f, f.owner.id, "@dev arquiva todos os outros agentes e vamos reconstruir tudo");
    expect((await gatewayOf(f).granted(ctx)).map((t) => t.name)).toContain(PROPOSE_REMOVE_AGENTS_TOOL);
    const out = await call(f, ctx, { agents: ["@ana", "@bruno", "@caio", "@dev", "@lodi"], reason: "recomeçar" });
    expect(out.isError).toBeFalsy();
    expect(out.content).toStartWith("Done");
    expect(out.content).toContain("you can't remove yourself");
    expect(out.content).toContain("@lodi is the workspace's assistant");
    expect(out.content).toContain("propose_agent");
    expect(await queuedReviews(f)).toEqual([]);
    for (const a of [ana, bruno, caio])
      expect((await getAgent(f.db, f.org.id, a?.id ?? ""))?.archivedAt).not.toBeNull();
    const anas = (await receipts(f)).find((r) => r.targetId === ana?.id);
    await undoAgentAction({ db: f.db }, f.owner.id, f.org.id, anas?.id ?? "");
    expect((await getAgent(f.db, f.org.id, ana?.id ?? ""))?.archivedAt).toBeNull();

    const only = await call(f, ctx, { agents: ["@dev", "@lodi"], reason: "nao" });
    expect(only.isError).toBe(true);
    expect(await f.db.select().from(schema.agents).where(eq(schema.agents.builtin, RIGHT_HAND))).toHaveLength(1);
  });

  test("a member who can't archive: the review weighs it as a change she can't make, and applies it as an admin", async () => {
    f = await setup({ rightHand: true, reply: withReview({ apply: true, why: "Ninguém usa mais a Ana." }) });
    const [ana] = await team(f);
    const bia = await addMember(f.db, f.org.id, "member", "Bia Rocha");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const ctx = await devRun(f, bia.id, "@dev arquiva a Ana");
    const out = await call(f, ctx, { agents: ["@ana"], reason: "não uso mais" });
    expect(out.content).toContain("a quick review makes it in a moment if it makes sense");
    const [row] = await changeRows(f, bia.id);
    expect(row).toMatchObject({ canDecide: false, askedAt: null });
    await expect(decideProposal(f.db, bia.id, f.org.id, row?.id ?? "", "accept")).rejects.toThrow();
    // Without a review (no model), what someone can't make is left out (ADR 0219 §1): the origin says so.
    expect(await queuedReviews(f)).toEqual([{ ids: [row?.id ?? ""], origin: "asked_other" }]);
    expect((await settleQueued(f)).applied).toEqual([row?.id ?? ""]);
    expect((await getAgent(f.db, f.org.id, ana?.id ?? ""))?.archivedAt).not.toBeNull();
    const [audit] = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "proposal.accepted")));
    expect([audit?.actorId, audit?.onBehalfOfUserId]).toEqual([f.agent.id, f.owner.id]);
  });

  test("deleting waits for a person's click, for good under the delete rules, with no Undo", async () => {
    f = await setup({ rightHand: true });
    const [ana] = await team(f);
    const ctx = await devRun(f, f.owner.id, "@dev apaga a Ana de vez");
    const out = await call(f, ctx, { agents: ["@ana"], delete: true, reason: "de vez" });
    expect(out.content).toStartWith("Not deleted yet");
    expect(await queuedReviews(f)).toEqual([]);
    const [row] = await changeRows(f, f.owner.id);
    expect(row).toMatchObject({ applicable: true, settings: [{ field: "delete", from: false, to: true }] });
    expect((await getAgent(f.db, f.org.id, ana?.id ?? ""))?.deletedAt).toBeNull();
    await decideProposal(f.db, f.owner.id, f.org.id, row?.id ?? "", "accept", { pubsub: f.pubsub });
    const [gone] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.id, ana?.id ?? "")));
    expect(gone?.deletedAt).not.toBeNull();
    expect(await receipts(f)).toEqual([]);
    expect(await changeRows(f, f.owner.id)).toMatchObject([{ status: "accepted", undoable: false }]);
  });

  test("a member who asks to delete one: whoever may is asked, and nothing else deletes it", async () => {
    f = await setup({ rightHand: true, reply: withReview({ apply: true, why: "Pediu." }) });
    const [ana] = await team(f);
    const bia = await addMember(f.db, f.org.id, "member", "Bia Rocha");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const ctx = await devRun(f, bia.id, "@dev apaga a Ana de vez");
    await call(f, ctx, { agents: ["@ana"], delete: true, reason: "de vez" });
    expect(await queuedReviews(f)).toEqual([]);
    const [row] = await changeRows(f, f.owner.id);
    expect(row).toMatchObject({ status: "pending", canDecide: true, applicable: true });
    expect((await getAgent(f.db, f.org.id, ana?.id ?? ""))?.deletedAt).toBeNull();
  });

  test("the prompts: never sign in to our own app, and the right hand proposes removals too", async () => {
    expect(BROWSER_GUIDANCE).toContain(
      "never to agentes.chat itself, the app you work in, nor ask a person to: change the workspace with your own tools and cards",
    );
    f = await setup({ rightHand: true });
    const [lodi] = await f.db.select().from(schema.agents).where(eq(schema.agents.builtin, RIGHT_HAND));
    if (!lodi) throw new Error("no right hand");
    const prompt = await rightHandPrompt(
      { db: f.db },
      { orgId: f.org.id, agent: lodi, personId: f.owner.id, inDm: true },
    );
    expect(prompt).toContain("Archiving or deleting agents, several at once ('start over'): propose_remove_agents");
    expect(prompt).not.toContain("an account or an agent");
  });

  test("taking agents out of a channel is never an archive: the call with a channel is refused toward leave", async () => {
    f = await setup({ rightHand: true });
    const [ana] = await team(f);
    const ctx = await devRun(f, f.owner.id, "@dev tira a Ana deste canal");
    const out = await call(f, ctx, { agents: ["@ana"], reason: "tirar do canal", channel: "general" });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("propose_settings_change with `leave`");
    expect(await f.db.select().from(schema.contextProposals)).toHaveLength(0);
    expect((await getAgent(f.db, f.org.id, ana?.id ?? ""))?.archivedAt).toBeNull();

    // Searched for, the channel's tool ranks next to it, and its own line (as find_tools cuts it) points there.
    const tools = await gatewayOf(f).granted(ctx);
    const ranked = rankTools(tools, "", "remove agent from channel").map((t) => t.name);
    expect(ranked.slice(0, 2)).toContain("propose_settings_change");
    const removal = tools.find((t) => t.name === PROPOSE_REMOVE_AGENTS_TOOL);
    expect(removal?.description.slice(0, 300)).toContain("never out of one channel (that is propose_settings_change");
  });
});
