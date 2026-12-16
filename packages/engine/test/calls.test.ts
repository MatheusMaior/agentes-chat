import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService, userTopic } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  applyVoiceEvents,
  type CallRecapCard,
  type CallsEngine,
  callPresence,
  callRecapOf,
  callsAvailable,
  callToken,
  claimJobs,
  createChannel,
  declineCall,
  endCall,
  endpointPricesFromUsd,
  failCallRecap,
  forgetVoiceConfig,
  IDLE_END_MS,
  insertMessage,
  inviteAgent,
  leaveCall,
  makeRecapTasks,
  openDm,
  postCallRecap,
  REJOIN_GRACE_MS,
  RING_MS,
  ringTimedOut,
  STALE_END_MS,
  spokenRunEnded,
  startOrJoinCall,
  sweepCalls,
  updateAgent,
  voiceBackOn,
  voiceContext,
  voiceReply,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

const RECAP = {
  actionItems: [{ text: "Ship the login fix", owner: "", due: "2027-01-08" }],
  decisions: ["Release on Friday"],
  sections: [{ title: "The deploy", text: "What failed and why.", atMs: 0 }],
};

let f: Fixture;
let voice: FakeVoiceService;
let calls: CallsEngine;
let clock = new Date("2026-12-12T15:00:00Z");

beforeAll(async () => {
  f = await setup({
    rightHand: true,
    reply: (request) =>
      String(request.system).includes("recap of a call")
        ? { chunks: [JSON.stringify(RECAP)] }
        : { chunks: ["Sure, ", "on it."] },
  });
});
afterAll(() => f.close());

beforeEach(() => {
  forgetVoiceConfig();
  voice = createFakeVoiceService();
  clock = new Date("2026-12-12T15:00:00Z");
  calls = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway: f.gateway,
    replyModel: async () => f.agent.model,
    recapModel: async () => f.agent.model,
    now: () => clock,
  };
});

const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

async function channel(name: string, visibility: "public" | "private" = "public") {
  return createChannel(f.db, f.owner.id, f.org.id, { name, visibility }, { pubsub: f.pubsub });
}

async function participants(callId: string) {
  return f.db.select().from(schema.callParticipants).where(eq(schema.callParticipants.callId, callId));
}

test("a call starts once per conversation: the next person joins it, and it ends with its last person", async () => {
  const room = await channel("standup-a");
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: bia.id });
  const first = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  expect(first.call.state).toBe("live");
  expect(first.join.token).toContain(first.call.id);
  expect(voice.rooms.has(first.call.id)).toBe(true);
  const second = await startOrJoinCall(calls, bia.id, f.org.id, room.id);
  expect(second.call.id).toBe(first.call.id);
  expect(second.call.participants.filter((p) => p.state === "in").map((p) => p.id)).toEqual([f.owner.id, bia.id]);
  await leaveCall(calls, f.owner.id, f.org.id, first.call.id);
  const [still] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, first.call.id));
  expect(still?.state).toBe("live");
  await leaveCall(calls, bia.id, f.org.id, first.call.id);
  const [ended] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, first.call.id));
  expect([ended?.state, ended?.endReason]).toEqual(["ended", "empty"]);
  expect(voice.rooms.has(first.call.id)).toBe(false);
});

test("no calls where the voice service doesn't serve the workspace, or the workspace is held", async () => {
  const room = await channel("standup-b");
  voice.setConfig({ calls: "on", orgs: ["00000000-0000-4000-8000-000000000000"] });
  expect(await callsAvailable(calls, f.org.id)).toBe(false);
  await expect(startOrJoinCall(calls, f.owner.id, f.org.id, room.id)).rejects.toMatchObject({
    code: "call.unavailable",
  });
  forgetVoiceConfig();
  voice.setConfig({ calls: "on", orgs: "all" });
  await f.db.update(schema.organizations).set({ standing: "hold" }).where(eq(schema.organizations.id, f.org.id));
  try {
    expect(await callsAvailable(calls, f.org.id)).toBe(false);
  } finally {
    await f.db.update(schema.organizations).set({ standing: "active" }).where(eq(schema.organizations.id, f.org.id));
  }
  expect(await callsAvailable(calls, f.org.id)).toBe(true);
});

test("a private channel's call is for its members only", async () => {
  const room = await channel("secret-room", "private");
  const outsider = await addMember(f.db, f.org.id, "member", "caio");
  await expect(startOrJoinCall(calls, outsider.id, f.org.id, room.id)).rejects.toMatchObject({
    name: "ForbiddenError",
  });
});

test("who is in a call: a channel named only to who may see it, a DM never", async () => {
  const secret = await channel("presence-secret", "private");
  const open = await channel("presence-open");
  const dani = await addMember(f.db, f.org.id, "member", "dani-p");
  const frank = await addMember(f.db, f.org.id, "member", "frank-p");
  const gina = await addMember(f.db, f.org.id, "member", "gina-p");
  const eve = await addMember(f.db, f.org.id, "member", "eve-p");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: open.id, userId: dani.id });
  await startOrJoinCall(calls, f.owner.id, f.org.id, secret.id);
  await startOrJoinCall(calls, dani.id, f.org.id, open.id);
  const dm = await openDm(f.db, frank.id, f.org.id, { userId: gina.id }, { pubsub: f.pubsub });
  await startOrJoinCall(calls, frank.id, f.org.id, dm.id);
  const seen = async (viewer: string) => {
    const all = await callPresence(calls, viewer, f.org.id);
    return Object.fromEntries(
      all.filter((p) => [f.owner.id, dani.id, frank.id, gina.id].includes(p.id)).map((p) => [p.id, p.channelId]),
    );
  };
  // Gina's DM still rings her: ringing isn't in the call.
  expect(await seen(eve.id)).toEqual({ [f.owner.id]: null, [dani.id]: open.id, [frank.id]: null });
  expect((await seen(f.owner.id))[f.owner.id]).toBe(secret.id);
  expect((await seen(gina.id))[frank.id]).toBeNull();
});

test("a DM call rings the other person; declining it ends a call between two people", async () => {
  const dani = await addMember(f.db, f.org.id, "member", "dani");
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: dani.id }, { pubsub: f.pubsub });
  const rings: { type: string }[] = [];
  f.pubsub.subscribe(userTopic(f.org.id, dani.id), (e) => rings.push(e as { type: string }));
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  expect(call.kind).toBe("dm");
  expect(call.participants.find((p) => p.id === dani.id)?.state).toBe("ringing");
  expect(rings.map((e) => e.type)).toContain("call.ringing");
  const [incoming] = await f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, dani.id), eq(schema.notifications.kind, "call_incoming")));
  expect(incoming).toBeDefined();
  await declineCall(calls, dani.id, f.org.id, call.id);
  const [ended] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, call.id));
  expect(ended?.state).toBe("ended");
  expect(rings.map((e) => e.type)).toContain("call.ring_ended");
});

test("a ring nobody answers becomes a missed call", async () => {
  const edu = await addMember(f.db, f.org.id, "member", "edu");
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: edu.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  const [job] = await f.db
    .select()
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `call.ring_timeout:${call.id}:${edu.id}`));
  expect(job?.nextAttemptAt.getTime()).toBe(clock.getTime() + RING_MS);
  await ringTimedOut(calls, call.id, edu.id);
  expect((await participants(call.id)).find((p) => p.userId === edu.id)?.state).toBe("missed");
  const missed = await f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, edu.id), eq(schema.notifications.kind, "call_missed")));
  expect(missed).toHaveLength(1);
  // Twice is once.
  await ringTimedOut(calls, call.id, edu.id);
  expect(
    await f.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, edu.id), eq(schema.notifications.kind, "call_missed"))),
  ).toHaveLength(1);
});

test("agents come in by the rules of talking to them, and get a voice of their own", async () => {
  const room = await channel("standup-c");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const fe = await addMember(f.db, f.org.id, "member", "fe");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: fe.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await f.db
    .update(schema.agents)
    .set({ audienceMode: "owner", ownerUserId: f.owner.id })
    .where(eq(schema.agents.id, f.agent.id));
  try {
    await expect(inviteAgent(calls, fe.id, f.org.id, call.id, f.agent.id)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
  } finally {
    await f.db.update(schema.agents).set({ audienceMode: "everyone" }).where(eq(schema.agents.id, f.agent.id));
  }
  voice.setAgentAnswer({ state: "joining" });
  const view = await inviteAgent(calls, fe.id, f.org.id, call.id, f.agent.id);
  expect(view.participants.find((p) => p.id === f.agent.id)).toMatchObject({ state: "joining", voice: "on" });
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  expect(agent?.voiceId).toBe("v1");
  const [row] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, call.id));
  expect(row?.hadAgent).toBe(true);
  // The service says it joined once a slot freed.
  await applyVoiceEvents(calls, [
    { id: "e1", type: "agent_state", callId: call.id, agentId: f.agent.id, state: "joined", voice: "on" },
  ]);
  expect((await participants(call.id)).find((p) => p.agentId === f.agent.id)?.state).toBe("in");
  await endCall(calls, call.id, "empty");
});

test("a call whose last person dropped stays live for their rejoin, and ends once the rejoin window passes", async () => {
  const room = await channel("dropped-a");
  const state = async (id: string) =>
    (await f.db.select().from(schema.calls).where(eq(schema.calls.id, id)))[0]?.endReason ?? "live";
  const dropped = (id: string) =>
    applyVoiceEvents(calls, [
      {
        id: `left-${clock.getTime()}`,
        type: "participant",
        callId: id,
        identity: `u:${f.owner.id}`,
        joined: false,
        at: clock.toISOString(),
      },
    ]);
  const call = (await startOrJoinCall(calls, f.owner.id, f.org.id, room.id)).call;
  later(1000);
  await dropped(call.id);
  expect(await state(call.id)).toBe("live");
  later(REJOIN_GRACE_MS - 1000);
  await sweepCalls(calls);
  expect(await state(call.id)).toBe("live");
  const back = await callToken(calls, f.owner.id, f.org.id, call.id);
  expect(back.token).toContain(call.id);
  expect((await participants(call.id)).find((p) => p.userId === f.owner.id)?.state).toBe("in");
  later(1000);
  await dropped(call.id);
  later(REJOIN_GRACE_MS + 1000);
  await sweepCalls(calls);
  expect(await state(call.id)).toBe("empty");
});

test("the sweep ends empty calls, a lone silent person's at five minutes, and stale ones the service lost", async () => {
  const [a, b, c] = [await channel("sweep-a"), await channel("sweep-b"), await channel("sweep-c")];
  const bia = await addMember(f.db, f.org.id, "member", "gil");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: b.id, userId: bia.id });
  const alone = (await startOrJoinCall(calls, f.owner.id, f.org.id, a.id)).call;
  const pair = (await startOrJoinCall(calls, f.owner.id, f.org.id, b.id)).call;
  await startOrJoinCall(calls, bia.id, f.org.id, b.id);
  const lost = (await startOrJoinCall(calls, f.owner.id, f.org.id, c.id)).call;
  await f.db.update(schema.callParticipants).set({ state: "left" }).where(eq(schema.callParticipants.callId, lost.id));
  later(IDLE_END_MS - 1000);
  await sweepCalls(calls);
  const state = async (id: string) =>
    (await f.db.select().from(schema.calls).where(eq(schema.calls.id, id)))[0]?.endReason ?? "live";
  expect([await state(alone.id), await state(pair.id), await state(lost.id)]).toEqual(["live", "live", "empty"]);
  later(2000);
  await sweepCalls(calls);
  expect([await state(alone.id), await state(pair.id)]).toEqual(["idle", "live"]);
  later(STALE_END_MS);
  await sweepCalls(calls);
  expect(await state(pair.id)).toBe("live");
  voice.rooms.delete(pair.id);
  await sweepCalls(calls);
  expect(await state(pair.id)).toBe("stale");
});

test("the recap: the right hand posts the card once, and Make tasks makes them once, in the call's channel", async () => {
  const room = await channel("recap-room");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const words = "we looked at the deploy that failed last night and agreed what to do next about it";
  await applyVoiceEvents(calls, [
    {
      id: "u1",
      type: "utterances",
      callId: call.id,
      items: [
        { speaker: `u:${f.owner.id}`, startMs: 0, endMs: 4000, text: words, lang: "en" },
        { speaker: `a:${f.agent.id}`, startMs: 5000, endMs: 9000, text: words, lang: "en" },
        { speaker: `u:${f.owner.id}`, startMs: 10_000, endMs: 14_000, text: words, lang: "en" },
        // Nobody in the call: never kept.
        { speaker: "u:someone-else", startMs: 15_000, endMs: 16_000, text: words, lang: "en" },
      ],
    },
  ]);
  // Sent twice: kept once.
  await applyVoiceEvents(calls, [
    {
      id: "u1",
      type: "utterances",
      callId: call.id,
      items: [{ speaker: `u:${f.owner.id}`, startMs: 0, endMs: 4000, text: words, lang: "en" }],
    },
  ]);
  expect(await f.db.select().from(schema.callUtterances).where(eq(schema.callUtterances.callId, call.id))).toHaveLength(
    3,
  );
  const events = f.listen(room.id);
  await endCall(calls, call.id, "empty");
  const [job] = await f.db
    .select()
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `call.recap:${call.id}`));
  expect(job).toBeDefined();
  // Quick work, so a workspace's busy agents never hold it back: claimed with no room for long jobs at all.
  expect(
    (await claimJobs(f.db, { workerId: "recap", maxLong: 0, now: job?.nextAttemptAt })).map((j) => j.id),
  ).toContain(job?.id as string);
  // The card is in the conversation the moment the call ends, writing.
  const recapMessages = () =>
    f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, room.id), sql`${schema.messages.meta} ? 'callRecap'`));
  const [writing] = await recapMessages();
  expect(callRecapOf(writing?.meta as Record<string, unknown>)).toMatchObject({
    callId: call.id,
    state: "writing",
    actionItems: [],
    words: 51,
  });
  RECAP.actionItems[0] = { text: "Ship the login fix", owner: `u:${f.owner.id}`, due: "2027-01-08" };
  const messageId = await postCallRecap({ ...calls, resolveModel: calls.recapModel }, call.id);
  // Filled in where it stands, never a second message.
  expect(messageId).toBe(writing?.id as string);
  expect(await recapMessages()).toHaveLength(1);
  const updates = events.filter((e) => e.type === "call_recap.updated") as unknown as { recap: CallRecapCard }[];
  expect(updates.map((e) => e.recap.state)).toEqual(["posted"]);
  expect(await postCallRecap({ ...calls, resolveModel: calls.recapModel }, call.id)).toBeNull();
  const [posted] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, messageId as string));
  const [lodi] = await f.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, "right_hand")));
  expect(posted?.authorAgentId).toBe(lodi?.id as string);
  expect(posted?.channelId).toBe(room.id);
  const card = callRecapOf(posted?.meta as Record<string, unknown>);
  expect(card).toMatchObject({
    v: 1,
    callId: call.id,
    state: "posted",
    decisions: ["Release on Friday"],
    actionItems: [{ text: "Ship the login fix", owner: { kind: "person", id: f.owner.id }, due: "2027-01-08" }],
  });
  expect(card?.participants.map((p) => p.kind).sort()).toEqual(["agent", "person"]);
  const [usage] = await f.db
    .select()
    .from(schema.usageRecords)
    .where(and(eq(schema.usageRecords.orgId, f.org.id), eq(schema.usageRecords.kind, "summary")))
    .orderBy(schema.usageRecords.createdAt);
  expect(usage).toBeDefined();
  const made = await makeRecapTasks(calls, f.owner.id, f.org.id, call.id);
  expect(made.state).toBe("tasks_made");
  expect(made.actionItems[0]?.taskNumber).toBeGreaterThan(0);
  const again = await makeRecapTasks(calls, f.owner.id, f.org.id, call.id);
  expect(again.actionItems[0]?.taskNumber).toBe(made.actionItems[0]?.taskNumber as number);
  const tasks = await f.db
    .select()
    .from(schema.issues)
    .where(and(eq(schema.issues.orgId, f.org.id), eq(schema.issues.channelId, room.id)));
  expect(tasks).toHaveLength(1);
});

test("a recap its job gives up on says so on its card, once", async () => {
  const room = await channel("recap-failed");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const words = "we looked at the deploy that failed last night and agreed what to do next about it";
  await applyVoiceEvents(calls, [
    {
      id: "fail1",
      type: "utterances",
      callId: call.id,
      items: [
        { speaker: `u:${f.owner.id}`, startMs: 0, endMs: 4000, text: words, lang: "en" },
        { speaker: `u:${f.owner.id}`, startMs: 5000, endMs: 9000, text: words, lang: "en" },
        { speaker: `u:${f.owner.id}`, startMs: 10_000, endMs: 14_000, text: words, lang: "en" },
      ],
    },
  ]);
  await endCall(calls, call.id, "empty");
  await expect(postCallRecap({ ...calls, resolveModel: async () => null }, call.id)).rejects.toThrow();
  await failCallRecap(calls, call.id);
  const [ended] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, call.id));
  const [message] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, ended?.recapMessageId as string));
  expect(callRecapOf(message?.meta as Record<string, unknown>)?.state).toBe("failed");
  // A late success never overwrites what people were told.
  expect(await postCallRecap({ ...calls, resolveModel: calls.recapModel }, call.id)).toBeNull();
});

test("a short call gets no recap", async () => {
  const room = await channel("short-call");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  await applyVoiceEvents(calls, [
    {
      id: "s1",
      type: "utterances",
      callId: call.id,
      items: [{ speaker: `u:${f.owner.id}`, startMs: 0, endMs: 900, text: "hi there", lang: "en" }],
    },
  ]);
  await endCall(calls, call.id, "empty");
  expect(await postCallRecap({ ...calls, resolveModel: calls.recapModel }, call.id)).toBeNull();
  const [ended] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, call.id));
  expect(ended?.recapMessageId).toBeNull();
});

test("the first agent out of voice time gets one line from the right hand, never two", async () => {
  const room = await channel("capped-room");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const capped = {
    id: "c1",
    type: "agent_state" as const,
    callId: call.id,
    agentId: f.agent.id,
    state: "joined" as const,
    voice: "capped" as const,
  };
  await applyVoiceEvents(calls, [capped, { ...capped, id: "c2" }]);
  const lines = await f.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.channelId, room.id), eq(schema.messages.authorType, "agent")));
  const cappedLines = lines.filter((m) => (m.meta as Record<string, unknown>)?.bodyCode === "call_voice_capped");
  expect(cappedLines).toHaveLength(1);
  expect((cappedLines[0]?.meta as { bodyParams?: { date: string } } | undefined)?.bodyParams?.date).toBe(
    voiceBackOn(clock),
  );
  expect(voiceBackOn(new Date("2026-12-31T23:00:00Z"))).toBe("2027-01-01");
  await endCall(calls, call.id, "empty");
});

test("a run for work asked out loud speaks its answer when it ends", async () => {
  const room = await channel("spoken-room");
  const [m] = await f.db
    .insert(schema.messages)
    .values({
      orgId: f.org.id,
      channelId: room.id,
      authorType: "person",
      authorUserId: f.owner.id,
      body: "@dev check the deploy",
      meta: { spoken: { callId: crypto.randomUUID(), agentId: f.agent.id } },
    })
    .returning();
  const run = { id: crypto.randomUUID(), orgId: f.org.id, agentId: f.agent.id, triggerMessageId: m?.id as string };
  expect(await spokenRunEnded(f.db, run)).toBe(true);
  const [job] = await f.db
    .select()
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `call.say:${run.id}`));
  expect(job?.kind).toBe("call.say");
  expect(await spokenRunEnded(f.db, { ...run, agentId: crypto.randomUUID() })).toBe(false);
});

test("a call in a DM with an agent brings the agent in", async () => {
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  expect(call.participants.find((p) => p.kind === "agent")).toMatchObject({ id: f.agent.id, state: "in" });
  expect(voice.agentsIn.get(call.id)?.has(f.agent.id)).toBe(true);
  await endCall(calls, call.id, "empty");
});

test("the voice service hears how the name reads, and may pick an automatic voice again but never a chosen one", async () => {
  const room = await channel("standup-voices");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const sent: Parameters<FakeVoiceService["addAgent"]>[2][] = [];
  let answerVoice = "v5";
  voice.addAgent = async (_orgId, callId, input) => {
    sent.push(input);
    voice.agentsIn.get(callId)?.add(input.agentId);
    return { state: "joined", voice: "on", voiceId: answerVoice };
  };
  const stored = async () => {
    const [row] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    return [row?.voiceId, row?.voiceSource];
  };
  const join = async () => {
    const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
    await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
    await endCall(calls, call.id, "empty");
  };
  try {
    // An older automatic pick (no source) that doesn't match a feminine name is picked again.
    await f.db
      .update(schema.agents)
      .set({ name: "Nina", voiceId: "v4", voiceSource: null })
      .where(eq(schema.agents.id, f.agent.id));
    await join();
    expect(sent.at(-1)).toMatchObject({ voiceId: "v4", voiceSource: "auto", voiceHint: "feminine" });
    expect(await stored()).toEqual(["v5", "auto"]);

    await f.db.update(schema.agents).set({ name: "Theo Lima" }).where(eq(schema.agents.id, f.agent.id));
    answerVoice = "v6";
    await join();
    expect(sent.at(-1)).toMatchObject({ voiceId: "v5", voiceSource: "auto", voiceHint: "masculine" });
    expect(await stored()).toEqual(["v6", "auto"]);

    // A person's pick is told as chosen and stays, even when the service answers another.
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { voiceId: "v7" });
    expect(await stored()).toEqual(["v7", "chosen"]);
    answerVoice = "v8";
    await join();
    expect(sent.at(-1)).toMatchObject({ voiceId: "v7", voiceSource: "chosen", voiceHint: "masculine" });
    expect(await stored()).toEqual(["v7", "chosen"]);

    // Cleared, the next voice is the service's pick again.
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { voiceId: null });
    await join();
    expect(await stored()).toEqual(["v8", "auto"]);
  } finally {
    await f.db
      .update(schema.agents)
      .set({ name: f.agent.name, voiceId: null, voiceSource: null })
      .where(eq(schema.agents.id, f.agent.id));
  }
});

test("an agent the voice service fails to take is never left joining", async () => {
  const room = await channel("standup-fail");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  voice.addAgent = async () => {
    throw new Error("voice service down");
  };
  await expect(inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id)).rejects.toThrow("voice service down");
  expect((await participants(call.id)).find((p) => p.agentId === f.agent.id)?.state).toBe("left");
  await endCall(calls, call.id, "empty");
});

test("a call hears a confidential message only as its stub", async () => {
  const room = await channel("standup-sealed");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: room.id,
    author: { type: "person", userId: f.owner.id },
    body: "the launch code is 0000",
    meta: { confidential: true },
  });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const context = await voiceContext(calls, call.id, f.agent.id);
  expect(JSON.stringify(context.recentChat)).not.toContain("launch code");
  await endCall(calls, call.id, "empty");
});

test("the calls' own model: spoken answers and the recap go to the server's endpoint at its prices, nothing else can", async () => {
  const serverModel = {
    endpoint: { style: "anthropic" as const, baseURL: "https://api.example.com" },
    apiKey: "test-reply-key-not-real",
    model: "small-model",
    prices: endpointPricesFromUsd({ input: 0.1, output: 0.4 }),
  };
  const sentId = "custom:00000000-0000-0000-0000-000000000000:small-model";
  // The workspace has no small or summary model of its own.
  const withServer = { ...calls, serverModel, replyModel: async () => null, recapModel: async () => null };
  const room = await channel("server-model-room");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(withServer, f.owner.id, f.org.id, room.id);
  await inviteAgent(withServer, f.owner.id, f.org.id, call.id, f.agent.id);
  const ask = {
    callId: call.id,
    agentId: f.agent.id,
    system: "You are in a call.",
    messages: [{ role: "user" as const, content: "How did the deploy go?" }],
    maxTokens: 300,
  };
  const usageRow = async (id: string) => {
    const [row] = await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.id, id));
    return row;
  };
  const summaryIds = async () =>
    (
      await f.db
        .select({ id: schema.usageRecords.id })
        .from(schema.usageRecords)
        .where(and(eq(schema.usageRecords.orgId, f.org.id), eq(schema.usageRecords.kind, "summary")))
    ).map((r) => r.id);

  const said: string[] = [];
  const reply = await voiceReply(withServer, ask, (d) => said.push(d));
  expect(said.join("")).toBe("Sure, on it.");
  const sent = f.provider.calls.at(-1);
  expect([sent?.request.model, sent?.apiKey, sent?.endpoint]).toEqual([
    sentId,
    serverModel.apiKey,
    serverModel.endpoint,
  ]);
  // A spoken answer asks for the least thinking the model allows.
  expect(sent?.request.effort).toBe("none");
  // The conversation ends on a cache point, and the turn's notes come after it, out of the cached prefix.
  await voiceReply(
    withServer,
    {
      ...ask,
      messages: [
        { role: "user", content: "Ada: How did the deploy go?" },
        { role: "assistant", content: "It went out at noon." },
        { role: "user", content: "Ada: And the rollback plan?" },
      ],
      notes: "Ada just asked you this out loud.",
    },
    () => {},
  );
  expect(f.provider.calls.at(-1)?.request).toMatchObject({
    system: ask.system,
    messages: [
      { role: "user", content: "Ada: How did the deploy go?" },
      { role: "assistant", content: "It went out at noon." },
      {
        role: "user",
        content: [
          { type: "text", text: "Ada: And the rollback plan?", cache: true },
          { type: "text", text: "Ada just asked you this out loud." },
        ],
      },
    ],
  });
  const voiceRow = await usageRow(reply.usageRecordId);
  expect(voiceRow).toMatchObject({ agentId: f.agent.id, provider: "custom", credentialId: null, model: sentId });
  expect(voiceRow?.costNanoUsd).toBe((voiceRow?.inputTokens ?? 0) * 100 + (voiceRow?.outputTokens ?? 0) * 400);
  expect(voiceRow?.costNanoUsd).toBeGreaterThan(0);
  expect(reply.costNanoUsd).toBe(voiceRow?.costNanoUsd as number);

  // Unset: the workspace's own small model, as before, and none at all is refused.
  const ownReply = await voiceReply(calls, ask, () => {});
  expect(f.provider.calls.at(-1)?.request).toMatchObject({ model: f.agent.model, effort: "none" });
  expect((await usageRow(ownReply.usageRecordId))?.credentialId).not.toBeNull();
  await expect(voiceReply({ ...calls, replyModel: async () => null }, ask, () => {})).rejects.toMatchObject({
    code: "call.no_model",
  });

  // The recap too.
  const words = "we looked at the deploy that failed last night and agreed what to do next about it";
  await applyVoiceEvents(withServer, [
    {
      id: "sm1",
      type: "utterances",
      callId: call.id,
      items: [
        { speaker: `u:${f.owner.id}`, startMs: 0, endMs: 4000, text: words, lang: "en" },
        { speaker: `a:${f.agent.id}`, startMs: 5000, endMs: 9000, text: words, lang: "en" },
        { speaker: `u:${f.owner.id}`, startMs: 10_000, endMs: 14_000, text: words, lang: "en" },
      ],
    },
  ]);
  await endCall(withServer, call.id, "empty");
  const before = await summaryIds();
  expect(await postCallRecap({ ...withServer, resolveModel: withServer.recapModel }, call.id)).not.toBeNull();
  expect(f.provider.calls.at(-1)?.request.model).toBe(sentId);
  expect(f.provider.calls.at(-1)?.request.effort).toBeUndefined();
  const recapIds = (await summaryIds()).filter((id) => !before.includes(id));
  expect(recapIds).toHaveLength(1);
  expect(await usageRow(recapIds[0] as string)).toMatchObject({
    provider: "custom",
    credentialId: null,
    model: sentId,
  });

  // Its id alone reaches nothing: the router, summaries and agents' runs never hold the endpoint or its key.
  await expect(
    f.gateway.complete({
      orgId: f.org.id,
      kind: "router",
      model: sentId,
      system: "Route.",
      messages: ask.messages,
      maxTokens: 50,
    }),
  ).rejects.toThrow();
  expect(f.provider.calls.at(-1)?.request.model).toBe(sentId);
  expect(f.provider.calls.filter((c) => c.apiKey === serverModel.apiKey)).toHaveLength(3);
});
