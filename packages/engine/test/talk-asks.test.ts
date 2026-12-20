import { afterEach, describe, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL, userTopic } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  askToTalk,
  decideTalkAsk,
  listNotifications,
  postPersonMessage,
  setAgentAudience,
  setChannelOverride,
  talkAsksIn,
} from "../src/index";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** ana owns @dev, which answers only her; bia and caio are members in #general. */
async function world() {
  f = await setup({ reply: () => ({ chunks: ["ok"] }) });
  await f.db.update(schema.agents).set({ ownerUserId: f.owner.id }).where(eq(schema.agents.id, f.agent.id));
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const caio = await addMember(f.db, f.org.id, "member", "caio");
  for (const p of [bia, caio]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: p.id });
  await setAgentAudience(f.db, f.owner.id, f.org.id, f.agent.id, { mode: "owner", userIds: [] });
  const sent = await postPersonMessage(deps(), bia.id, f.org.id, f.general.id, {
    body: "@dev resume a reunião de ontem",
  });
  return { bia, caio, sent };
}

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const runsOf = async (messageId: string) =>
  (await f.db.select().from(schema.agentRuns)).filter((r) => r.triggerMessageId === messageId);
const ask = (userId: string, messageId: string) =>
  askToTalk(deps(), userId, f.org.id, { messageId, agentId: f.agent.id });

describe("asking to talk to an agent that doesn't answer you", () => {
  test("the ask reaches its owner's inbox; only the asker and its owner see it", async () => {
    const { bia, caio, sent } = await world();
    const heard: unknown[] = [];
    f.pubsub.subscribe(userTopic(f.org.id, f.owner.id), (e) => heard.push(e));
    const asked = await ask(bia.id, sent.id);
    expect(asked).toMatchObject({ status: "pending", sentTo: [f.owner.id], requesterUserId: bia.id });
    expect((await ask(bia.id, sent.id)).id).toBe(asked.id);
    const inbox = await listNotifications(deps(), f.owner.id, f.org.id);
    expect(inbox.items.filter((n) => n.kind === "talk_request")).toEqual([
      expect.objectContaining({
        waiting: true,
        source: expect.objectContaining({ requestId: asked.id, messageId: sent.id, agentId: f.agent.id }),
      }),
    ]);
    await Bun.sleep(5);
    expect(heard).toContainEqual({ type: "talk_ask.changed", channelId: f.general.id });
    expect(await talkAsksIn(deps(), f.owner.id, f.org.id, f.general.id)).toEqual([
      expect.objectContaining({ id: asked.id, canDecide: true }),
    ]);
    expect(await talkAsksIn(deps(), bia.id, f.org.id, f.general.id)).toEqual([
      expect.objectContaining({ id: asked.id, canDecide: false, sentTo: [f.owner.id] }),
    ]);
    expect(await talkAsksIn(deps(), caio.id, f.org.id, f.general.id)).toEqual([]);
  });

  test("only the message's author asks, and only for an agent that keeps them out", async () => {
    const { caio, sent } = await world();
    await expect(ask(caio.id, sent.id)).rejects.toMatchObject({ code: "talk_ask.not_yours" });
    const own = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await expect(ask(f.owner.id, own.id)).rejects.toMatchObject({ code: "talk_ask.talks" });
  });

  test("refused when this channel's exceptions keep them from calling agents: its owner can't change that", async () => {
    const { caio } = await world();
    await setChannelOverride(
      f.db,
      f.owner.id,
      f.org.id,
      f.general.id,
      { target: { type: "person", id: caio.id }, allow: [], deny: ["talk_to_agents"] },
      { pubsub: f.pubsub },
    );
    const sent = await postPersonMessage(deps(), caio.id, f.org.id, f.general.id, { body: "@dev revisa o texto" });
    await expect(ask(caio.id, sent.id)).rejects.toMatchObject({ code: "talk_ask.not_audience" });
  });

  test("Responder esta vez runs the agent on that message alone; the inbox row closes; nobody else decides", async () => {
    const { bia, caio, sent } = await world();
    const asked = await ask(bia.id, sent.id);
    await expect(decideTalkAsk(deps(), caio.id, f.org.id, asked.id, "once")).rejects.toMatchObject({
      code: "talk_ask.not_decider",
    });
    expect(await decideTalkAsk(deps(), f.owner.id, f.org.id, asked.id, "once")).toMatchObject({ status: "once" });
    expect(await runsOf(sent.id)).toHaveLength(1);
    const inbox = await listNotifications(deps(), f.owner.id, f.org.id);
    expect(inbox.items.filter((n) => n.kind === "talk_request")).toEqual([]);
    await expect(decideTalkAsk(deps(), f.owner.id, f.org.id, asked.id, "denied")).rejects.toMatchObject({
      code: "talk_ask.decided",
    });
    // Still outside its audience: the next message starts nothing.
    const next = await postPersonMessage(deps(), bia.id, f.org.id, f.general.id, { body: "@dev e agora?" });
    expect(await runsOf(next.id)).toEqual([]);
  });

  test("Deixar sempre needs them added first, then runs it; Agora não runs nothing", async () => {
    const { bia, sent } = await world();
    const asked = await ask(bia.id, sent.id);
    await expect(decideTalkAsk(deps(), f.owner.id, f.org.id, asked.id, "always")).rejects.toMatchObject({
      code: "talk_ask.not_added",
    });
    await setAgentAudience(f.db, f.owner.id, f.org.id, f.agent.id, { mode: "people", userIds: [bia.id] });
    expect(await decideTalkAsk(deps(), f.owner.id, f.org.id, asked.id, "always")).toMatchObject({ status: "always" });
    expect(await runsOf(sent.id)).toHaveLength(1);

    await setAgentAudience(f.db, f.owner.id, f.org.id, f.agent.id, { mode: "owner", userIds: [] });
    const other = await postPersonMessage(deps(), bia.id, f.org.id, f.general.id, { body: "@dev mais uma" });
    const second = await ask(bia.id, other.id);
    expect(await decideTalkAsk(deps(), f.owner.id, f.org.id, second.id, "denied")).toMatchObject({ status: "denied" });
    expect(await runsOf(other.id)).toEqual([]);
  });

  test("an exception added after the ask still wins: neither Responder esta vez nor Deixar sempre runs it", async () => {
    const { bia, sent } = await world();
    const asked = await ask(bia.id, sent.id);
    await setChannelOverride(
      f.db,
      f.owner.id,
      f.org.id,
      f.general.id,
      { target: { type: "person", id: bia.id }, allow: [], deny: ["talk_to_agents"] },
      { pubsub: f.pubsub },
    );
    await expect(decideTalkAsk(deps(), f.owner.id, f.org.id, asked.id, "once")).rejects.toMatchObject({
      code: "talk_ask.kept_out",
    });
    await setAgentAudience(f.db, f.owner.id, f.org.id, f.agent.id, { mode: "people", userIds: [bia.id] });
    await expect(decideTalkAsk(deps(), f.owner.id, f.org.id, asked.id, "always")).rejects.toMatchObject({
      code: "talk_ask.kept_out",
    });
    expect(await runsOf(sent.id)).toEqual([]);
    expect(await decideTalkAsk(deps(), f.owner.id, f.org.id, asked.id, "denied")).toMatchObject({ status: "denied" });
  });

  test("a plan that answers only its owner never refuses Responder esta vez: the run asks the plan's owner", async () => {
    const { bia, sent } = await world();
    const asked = await ask(bia.id, sent.id);
    const { machineId } = await pairMachine(deps(), f.owner.id, f.org.id, { protocol: ACCOUNTS_PROTOCOL });
    const plan = "0193abab-0000-4000-8000-0000000000c1";
    await f.db.insert(schema.machineAccounts).values({
      id: plan,
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "Conta",
      status: "active",
      createdBy: f.owner.id,
      shared: true,
    });
    await f.db
      .update(schema.agents)
      .set({ brain: "claude_code", brainAccountId: plan })
      .where(eq(schema.agents.id, f.agent.id));
    expect(await decideTalkAsk(deps(), f.owner.id, f.org.id, asked.id, "once")).toMatchObject({ status: "once" });
    expect(await runsOf(sent.id)).toHaveLength(1);
  });
});
