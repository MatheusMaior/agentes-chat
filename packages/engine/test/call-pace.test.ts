import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  applyVoiceEvents,
  type CallsEngine,
  createCallVoiceToolSource,
  createChannel,
  forgetVoiceConfig,
  inviteAgent,
  invitePerson,
  openDm,
  startOrJoinCall,
  type ToolContext,
  voiceHandoff,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** `set_call_voice`: how fast an agent speaks, asked of it in a run. */

let f: Fixture;
let voice: FakeVoiceService;
let calls: CallsEngine;
let callId: string;
let dmId: string;

beforeAll(async () => {
  f = await setup();
});
afterAll(() => f.close());

beforeEach(async () => {
  await f.db.update(schema.calls).set({ state: "ended", endedAt: new Date() });
  await f.db.update(schema.agents).set({ callPace: "normal", voiceId: "v1", voiceSource: "chosen" });
  forgetVoiceConfig();
  voice = createFakeVoiceService({ ownAiOrgs: [], guests: true });
  calls = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway: f.gateway,
    replyModel: async () => f.agent.model,
    recapModel: async () => f.agent.model,
  };
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  dmId = dm.id;
  callId = (await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id)).call.id;
  await inviteAgent(calls, f.owner.id, f.org.id, callId, f.agent.id);
  await arrive(f.owner.id);
});

const arrive = (userId: string) =>
  applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "participant",
      callId,
      identity: `u:${userId}`,
      joined: true,
      at: `${new Date().toISOString().slice(0, 19)}Z`,
    },
  ]);

/** What the tool answers in the run that `userId`'s ask aloud started, and what the agent is after it. */
async function asked(userId: string, input: Record<string, unknown>) {
  await f.db.update(schema.agentRuns).set({ status: "done" });
  const { messageId } = await voiceHandoff(calls, {
    callId,
    agentId: f.agent.id,
    speaker: `u:${userId}`,
    text: "Speak differently",
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  if (!run) throw new Error("no run");
  const ctx = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: run.channelId,
    triggerMessageId: messageId,
  } as unknown as ToolContext;
  voice.nows.length = 0;
  const tool = (await createCallVoiceToolSource(calls).tools(ctx)).find((x) => x.name === "set_call_voice");
  if (!tool) throw new Error("not listed");
  const out = await tool.execute(input, ctx);
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  return { out, channelId: run.channelId, pace: agent?.callPace, voiceId: agent?.voiceId };
}

async function guestOf(name: string) {
  const guest = await addMember(f.db, f.org.id, "member", name);
  await invitePerson(calls, f.owner.id, f.org.id, callId, guest.id);
  await startOrJoinCall(calls, guest.id, f.org.id, dmId);
  await arrive(guest.id);
  return guest;
}

test("asked to slow down by who may change it, it is kept, and the live call hears it", async () => {
  const slower = await asked(f.owner.id, { pace: "slower" });
  expect(slower).toMatchObject({ channelId: dmId, pace: "slower", voiceId: "v1" });
  expect(slower.out).toEqual({ content: "Your pace in calls is now slower." });
  expect(voice.nows).toEqual([{ pace: "slower" }]);
  // With another voice in the same step.
  const both = await asked(f.owner.id, { pace: "faster", like: "other" });
  expect(both.pace).toBe("faster");
  expect(both.voiceId).not.toBe("v1");
  expect((await asked(f.owner.id, {})).out.isError).toBe(true);
  expect((await asked(f.owner.id, { pace: "hurried" })).out.isError).toBe(true);
});

test("asked by someone who can't change it, the pace holds for this call alone, and a guest's ask changes no voice", async () => {
  const guest = await guestOf("mia");
  const faster = await asked(guest.id, { pace: "faster" });
  expect(faster.channelId).not.toBe(dmId);
  expect(faster.pace).toBe("normal");
  expect(faster.out.content).toContain("in this call only");
  expect(voice.nows).toEqual([{ pace: "faster" }]);
  const other = await asked(guest.id, { like: "other" });
  expect(other.out.isError).toBe(true);
  expect(other.voiceId).toBe("v1");
});

test("a member of the call's own conversation who can't change the agent changes no voice; who may, does", async () => {
  const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "voices", visibility: "public" }, calls);
  const kim = await addMember(f.db, f.org.id, "member", "kim");
  await f.db.insert(schema.channelMembers).values([
    { orgId: f.org.id, channelId: room.id, agentId: f.agent.id },
    { orgId: f.org.id, channelId: room.id, userId: kim.id },
  ]);
  callId = (await startOrJoinCall(calls, kim.id, f.org.id, room.id)).call.id;
  await inviteAgent(calls, kim.id, f.org.id, callId, f.agent.id);
  await arrive(kim.id);
  const hers = await asked(kim.id, { like: "other" });
  expect(hers).toMatchObject({ channelId: room.id, voiceId: "v1", out: { isError: true } });
  expect(hers.out.content).toContain("who asked can't change your settings");
  await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(f.owner.id);
  expect((await asked(f.owner.id, { like: "other" })).voiceId).not.toBe("v1");
});
