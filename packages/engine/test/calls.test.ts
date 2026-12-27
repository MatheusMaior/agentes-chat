import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  channelTopic,
  createFakeVoiceService,
  type FakeVoiceService,
  personTopic,
  userTopic,
  VoiceServiceError,
} from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  AGENT_RING_MS,
  applyVoiceEvents,
  type CallAgentAi,
  type CallRecapCard,
  type CallsEngine,
  callMedia,
  callMediaStep,
  callPresence,
  callRecapOf,
  callsAvailable,
  callsRinging,
  callToken,
  callTranscript,
  claimJobs,
  createChannel,
  declineCall,
  endCall,
  endpointPricesFromUsd,
  failCallRecap,
  forgetVoiceConfig,
  getCall,
  IDLE_END_MS,
  insertMessage,
  inviteAgent,
  invitePerson,
  JOIN_GRACE_MS,
  leaveCall,
  makeRecapTasks,
  markedLine,
  markNotificationDone,
  mutePerson,
  openDm,
  postCallRecap,
  quietAgent,
  REJOIN_GRACE_MS,
  RING_MS,
  registerPushDevice,
  relayRoomEvents,
  removeAgent,
  removePerson,
  ringTimedOut,
  STALE_END_MS,
  setCallMedia,
  setNoticePref,
  spokenMessages,
  startOrJoinCall,
  sweepCalls,
  updateAgent,
  VOICE_TALK_MAX_TOKENS,
  voiceBackOn,
  voiceContext,
  voiceReply,
  voiceWho,
  WHO_SYSTEM,
  WHO_TIMEOUT_MS,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

const RECAP = {
  actionItems: [{ at: "0:00", text: "Ship the login fix", owner: "", due: "2027-01-08" }],
  decisions: [{ at: "0:00", text: "Release on Friday" }],
  sections: [{ at: "0:00", title: "The deploy", text: "What failed and why." }],
};

/** What the recap's model answers next, in order; then the whole RECAP. */
const recapReplies: { chunks: string[]; stopReason?: "max_tokens" }[] = [];
const recapAsks: number[] = [];
/** What the recap's model was asked: its instructions and the transcript it read. */
const recapRead: { system: string; content: string }[] = [];

let f: Fixture;
/** What the fake model answers the "who answers" question with (`voiceWho` on the calls' reply model). */
let whoReply: () => { chunks: string[]; hold?: Promise<unknown> } | Error = () => ({ chunks: ['{"answer": []}'] });
let voice: FakeVoiceService;
let calls: CallsEngine;
let clock = new Date("2026-12-12T15:00:00Z");

beforeAll(async () => {
  f = await setup({
    rightHand: true,
    reply: (request) => {
      if (request.system === WHO_SYSTEM) return whoReply();
      if (request.model.endsWith(":strong-model"))
        return { chunks: ["Right away."], usage: { cacheReadTokens: 700, cacheWriteTokens: 60 } };
      if (!String(request.system).includes("recap of a call")) return { chunks: ["Sure, ", "on it."] };
      recapAsks.push(request.maxTokens);
      recapRead.push({ system: String(request.system), content: String(request.messages.at(-1)?.content ?? "") });
      return recapReplies.shift() ?? { chunks: [JSON.stringify(RECAP)] };
    },
  });
});
afterAll(() => f.close());

beforeEach(async () => {
  // A call a test before this one left going on is nobody's here: people would still be in it.
  await f.db.update(schema.calls).set({ state: "ended", endedAt: new Date() }).where(eq(schema.calls.state, "live"));
  forgetVoiceConfig();
  voice = createFakeVoiceService({ ownAiOrgs: [] });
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

const until = async (done: () => boolean) => {
  for (let i = 0; !done() && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
};

async function channel(name: string, visibility: "public" | "private" = "public") {
  return createChannel(f.db, f.owner.id, f.org.id, { name, visibility }, { pubsub: f.pubsub });
}

async function participants(callId: string) {
  return f.db.select().from(schema.callParticipants).where(eq(schema.callParticipants.callId, callId));
}

/** The media server says this person's device reached the room (its stamp in whole seconds, as the service sends). */
async function arrive(callId: string, userId: string, joined = true) {
  const at = `${clock.toISOString().slice(0, 19)}Z`;
  await applyVoiceEvents(calls, [
    { id: crypto.randomUUID(), type: "participant", callId, identity: `u:${userId}`, joined, at },
  ]);
}

async function callRow(callId: string) {
  return (await f.db.select().from(schema.calls).where(eq(schema.calls.id, callId)))[0];
}

test("a call starts once per conversation: the next person joins it, and it ends with its last person", async () => {
  const room = await channel("standup-a");
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: bia.id });
  const first = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  expect(first.call.state).toBe("live");
  expect(first.join).toMatchObject({ kind: "sfu" });
  expect(voice.rooms.has(first.call.id)).toBe(true);
  await arrive(first.call.id, f.owner.id);
  const second = await startOrJoinCall(calls, bia.id, f.org.id, room.id);
  expect(second.call.id).toBe(first.call.id);
  expect(second.call.participants.map((p) => [p.id, p.state])).toEqual([
    [f.owner.id, "in"],
    [bia.id, "joining"],
  ]);
  await arrive(first.call.id, bia.id);
  await leaveCall(calls, f.owner.id, f.org.id, first.call.id);
  const [still] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, first.call.id));
  expect(still?.state).toBe("live");
  await leaveCall(calls, bia.id, f.org.id, first.call.id);
  const [ended] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, first.call.id));
  expect([ended?.state, ended?.endReason]).toEqual(["ended", "empty"]);
  expect(voice.rooms.has(first.call.id)).toBe(false);
});

test("a leave told again leaves a seat from before it, never one a device of theirs took since, nor its media", async () => {
  const room = await channel("standup-late-leave");
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  const closes: unknown[] = [];
  const media = voice.media;
  voice.media = (org, id, input) => {
    if (input.request.op === "close") closes.push(input.identity);
    return media.call(voice, org, id, input);
  };
  // They left 5 s ago and the server never heard; 2 s ago their computer joined.
  later(3_000);
  await callToken(calls, f.owner.id, f.org.id, call.id);
  later(2_000);
  await leaveCall(calls, f.owner.id, f.org.id, call.id, 5_000);
  expect((await participants(call.id)).map((p) => p.state)).toEqual(["in"]);
  expect(closes).toEqual([]);
  // Gone from the computer too, 1 s before this is heard.
  later(1_000);
  await leaveCall(calls, f.owner.id, f.org.id, call.id, 1_000);
  expect((await participants(call.id)).map((p) => p.state)).toEqual(["left"]);
  expect(closes).toEqual([`u:${f.owner.id}`]);
  expect((await callRow(call.id))?.state).toBe("ended");
  voice.media = media;
});

test("each one's microphone, camera and screen reach the call's view for the sidebar, and go when they leave", async () => {
  const room = await channel("standup-media");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const bia = await addMember(f.db, f.org.id, "member", "bia-media");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: bia.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await startOrJoinCall(calls, bia.id, f.org.id, room.id);
  voice.setAgentAnswer({ state: "joined" });
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const seen = async (id: string) =>
    (await getCall(calls, bia.id, f.org.id, call.id)).participants.find((p) => p.id === id);
  expect(await seen(f.owner.id)).toMatchObject({ micOn: null, cameraOn: null, screenOn: null });

  await callMedia(calls, f.owner.id, f.org.id, call.id, { micOn: false, cameraOn: true, screenOn: true });
  expect(await seen(f.owner.id)).toMatchObject({ micOn: false, cameraOn: true, screenOn: true });
  // The voice service says an agent's, from its seat.
  await applyVoiceEvents(calls, [
    {
      id: "m1",
      type: "media",
      callId: call.id,
      identity: `a:${f.agent.id}`,
      micOn: true,
      cameraOn: true,
      screenOn: false,
    },
  ]);
  expect(await seen(f.agent.id)).toMatchObject({ micOn: true, cameraOn: true, screenOn: false });
  // The same again changes nothing.
  expect(
    await setCallMedia(
      f.db,
      call.id,
      { kind: "person", id: f.owner.id },
      { micOn: false, cameraOn: true, screenOn: true },
    ),
  ).toBe(false);

  await leaveCall(calls, f.owner.id, f.org.id, call.id);
  expect(await seen(f.owner.id)).toMatchObject({ state: "left", micOn: null, cameraOn: null, screenOn: null });
  // Out of the call, nothing a device says sticks.
  await callMedia(calls, f.owner.id, f.org.id, call.id, { micOn: true, cameraOn: true, screenOn: true });
  expect(await seen(f.owner.id)).toMatchObject({ micOn: null });
  await endCall(calls, call.id, "empty");
});

test("why an agent's AI can't answer reaches the call's view, on agents only", async () => {
  const room = await channel("standup-ai");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const seen = async (id: string) =>
    (await getCall(calls, f.owner.id, f.org.id, call.id)).participants.find((p) => p.id === id);
  expect((await seen(f.agent.id))?.ai).toBeNull();
  expect(await seen(f.owner.id)).not.toHaveProperty("ai");

  const ai = { code: "limit", reason: "plan_limit", resetsAt: "2026-12-12T18:00:00.000Z", people: [f.owner.id] };
  await f.db.update(schema.callParticipants).set({ ai }).where(eq(schema.callParticipants.agentId, f.agent.id));
  expect((await seen(f.agent.id))?.ai).toEqual(ai as CallAgentAi);
  await endCall(calls, call.id, "empty");
});

test("a person handed a join who never reaches the room is gone after a minute, and the call ends without them", async () => {
  const room = await channel("never-arrived");
  const bia = await addMember(f.db, f.org.id, "member", "bia-ghost");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: bia.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  later(10_000);
  // Bia's app got its join, then her network went: the media server never sees her.
  await startOrJoinCall(calls, bia.id, f.org.id, room.id);
  later(5_000);
  await leaveCall(calls, f.owner.id, f.org.id, call.id);
  // On her way for a moment more: the call waits for her.
  expect((await callRow(call.id))?.state).toBe("live");
  later(JOIN_GRACE_MS);
  await sweepCalls(calls);
  expect((await participants(call.id)).find((p) => p.userId === bia.id)?.state).toBe("left");
  // Nobody left in it: it ends once the rejoin window from the last person who was in has passed.
  later(REJOIN_GRACE_MS);
  await sweepCalls(calls);
  expect([(await callRow(call.id))?.state, (await callRow(call.id))?.endReason]).toEqual(["ended", "empty"]);
});

test("the last person to leave ends the call at once when the media server has nobody else in its room", async () => {
  const room = await channel("ghost-join");
  const bia = await addMember(f.db, f.org.id, "member", "bia-dropped");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: bia.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  // Bia's app got a join 15 s ago and never reached the room.
  await startOrJoinCall(calls, bia.id, f.org.id, room.id);
  later(15_000);
  // The service can't tell: the call waits for her.
  await leaveCall(calls, f.owner.id, f.org.id, call.id);
  expect((await callRow(call.id))?.state).toBe("live");
  await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  // She is in the room, her arrival not yet told: the call stays.
  voice.peopleInRoom.set(call.id, 1);
  await leaveCall(calls, f.owner.id, f.org.id, call.id);
  expect((await callRow(call.id))?.state).toBe("live");
  await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  // Nobody in the room: the owner leaving ends it.
  voice.peopleInRoom.set(call.id, 0);
  await leaveCall(calls, f.owner.id, f.org.id, call.id);
  expect([(await callRow(call.id))?.state, (await callRow(call.id))?.endReason]).toEqual(["ended", "empty"]);
});

test("a second device takes the person's seat through the media server: nobody is let go, and the person stays in", async () => {
  const room = await channel("two-devices");
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  const seat = async () => (await participants(call.id)).find((p) => p.userId === f.owner.id)?.state;
  const step = (request: Parameters<typeof callMediaStep>[4]) =>
    callMediaStep(calls, f.owner.id, f.org.id, call.id, request);
  // The laptop's open seats the person by itself, before the media server's event comes.
  const laptop = await step({ op: "open" });
  if (laptop.op !== "open") throw new Error("expected open");
  expect(await seat()).toBe("in");
  later(60_400);
  // The phone joins the call the laptop is in: no session is let go behind the media server's back.
  await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  expect(voice.removed).toEqual([]);
  expect(await seat()).toBe("in");
  // The laptop's session leaving, stamped within the phone's join second: not the person leaving.
  await arrive(call.id, f.owner.id, false);
  expect(await seat()).toBe("in");
  // The phone takes the seat (the media server says nothing of a person already there), the laptop is told it moved.
  const phone = await step({ op: "open" });
  if (phone.op !== "open") throw new Error("expected open");
  const heartbeat = { mic: true, camera: false, screen: false };
  await expect(step({ op: "state", sessionId: laptop.sessionId, ...heartbeat })).rejects.toMatchObject({
    code: "call.media_replaced",
  });
  // Past the join grace the sweep still finds the person in, and the phone's steps go on.
  later(JOIN_GRACE_MS + 1_000);
  await sweepCalls(calls);
  expect(await seat()).toBe("in");
  expect((await step({ op: "state", sessionId: phone.sessionId, ...heartbeat })).op).toBe("state");
  // The token route (a device's rebuild) is the same seat: nobody let go.
  await callToken(calls, f.owner.id, f.org.id, call.id);
  expect(voice.removed).toEqual([]);
  expect(await seat()).toBe("in");
});

test("an open answered after the person left doesn't put them back; joining again does", async () => {
  const room = await channel("late-open");
  const ana = await addMember(f.db, f.org.id, "member", "ana-late-open");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: ana.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  await startOrJoinCall(calls, ana.id, f.org.id, room.id);
  const seat = async () => (await participants(call.id)).find((p) => p.userId === ana.id)?.state;
  const open = () => callMediaStep(calls, ana.id, f.org.id, call.id, { op: "open" });
  const real = voice.media;
  try {
    // Ana leaves while the media server is still answering her open.
    voice.media = async (...step) => {
      voice.media = real;
      await leaveCall(calls, ana.id, f.org.id, call.id);
      return real.apply(voice, step);
    };
    await open();
  } finally {
    voice.media = real;
  }
  expect(await seat()).toBe("left");
  await startOrJoinCall(calls, ana.id, f.org.id, room.id);
  expect(await seat()).toBe("joining");
  await open();
  expect(await seat()).toBe("in");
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

test("a person's media session opens with their own app's language, whoever brought the agent", async () => {
  const room = await channel("own-language");
  const maya = await addMember(f.db, f.org.id, "member", "maya");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: maya.id });
  await f.db.update(schema.users).set({ locale: "es" }).where(eq(schema.users.id, maya.id));
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await startOrJoinCall(calls, maya.id, f.org.id, room.id);
  const locales: unknown[] = [];
  const real = voice.media;
  voice.media = (...step) => {
    locales.push(step[2].locale);
    return real.apply(voice, step);
  };
  await callMediaStep(calls, f.owner.id, f.org.id, call.id, { op: "open" });
  await callMediaStep(calls, maya.id, f.org.id, call.id, { op: "open" });
  expect(locales).toEqual(["pt-BR", "es"]);
});

test("an sfu call: only a person in it takes media steps, and a session the service lost reads as media_gone", async () => {
  const room = await channel("standup-sfu");
  const gil = await addMember(f.db, f.org.id, "member", "gil");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: gil.id });
  const { call, join } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  expect(join).toMatchObject({ kind: "sfu", iceServers: [{ urls: "stun:stun.example.com:3478" }] });
  const offer = { type: "offer" as const, sdp: "v=0 device offer" };
  const opened = await callMediaStep(calls, f.owner.id, f.org.id, call.id, {
    op: "open",
    offer,
    tracks: [{ mid: "0", name: "mic" }],
  });
  if (opened.op !== "open") throw new Error("expected open");
  expect(opened.answer?.type).toBe("answer");
  expect(opened.members).toEqual([`u:${f.owner.id}`]);
  expect(opened.tracks).toMatchObject([{ identity: `u:${f.owner.id}`, name: "mic", muted: false }]);
  // Gil reads the channel but never joined: no media for him.
  await expect(callMediaStep(calls, gil.id, f.org.id, call.id, { op: "open" })).rejects.toMatchObject({
    code: "call.not_in",
  });
  const muted = await callMediaStep(calls, f.owner.id, f.org.id, call.id, {
    op: "state",
    sessionId: opened.sessionId,
    mic: false,
    camera: false,
    screen: false,
  });
  if (muted.op !== "state") throw new Error("expected state");
  expect(muted.version).toBeGreaterThan(opened.version);
  expect(muted.tracks[0]?.muted).toBe(true);
  // The service restarted, and knows nothing of the session.
  await voice.media(f.org.id, call.id, {
    identity: `u:${f.owner.id}`,
    name: "Ana",
    publish: { audio: true, video: true, screen: true },
    request: { op: "close" },
  });
  await expect(
    callMediaStep(calls, f.owner.id, f.org.id, call.id, {
      op: "state",
      sessionId: opened.sessionId,
      mic: true,
      camera: false,
      screen: false,
    }),
  ).rejects.toMatchObject({ code: "call.media_gone" });
  await leaveCall(calls, f.owner.id, f.org.id, call.id);
  expect(voice.mediaSteps.filter((s) => s.callId === call.id).map((s) => s.op)).toEqual([
    "open",
    "state",
    "close",
    "state",
    "close",
  ]);
  await expect(callMediaStep(calls, f.owner.id, f.org.id, call.id, { op: "open" })).rejects.toMatchObject({
    code: "call.ended",
  });
});

test("someone whose app died as it joined again leaves within a minute, on the media service's own list", async () => {
  const room = await channel("ghost-seat");
  const bia = await addMember(f.db, f.org.id, "member", "bia-ghost");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: bia.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  const step = (userId: string, request: Parameters<typeof callMediaStep>[4]) =>
    callMediaStep(calls, userId, f.org.id, call.id, request);
  const mine = await step(f.owner.id, { op: "open" });
  await startOrJoinCall(calls, bia.id, f.org.id, room.id);
  const hers = await step(bia.id, { op: "open" });
  if (mine.op !== "open" || hers.op !== "open") throw new Error("expected open");
  const beat = () =>
    step(f.owner.id, { op: "state", sessionId: mine.sessionId, mic: true, camera: false, screen: false });
  const seat = async () => (await participants(call.id)).find((p) => p.userId === bia.id)?.state;
  // Quiet for long, but the service still has her: she stays.
  later(300_000);
  await beat();
  expect(await seat()).toBe("in");
  // Her app joins again and dies there: the service lets her session go, and its word for it is older than that join.
  const droppedAt = clock.toISOString();
  later(1_000);
  await callToken(calls, bia.id, f.org.id, call.id);
  await voice.media(f.org.id, call.id, {
    identity: `u:${bia.id}`,
    name: "Bia",
    publish: { audio: true, video: true, screen: true },
    request: { op: "close" },
  });
  await applyVoiceEvents(calls, [
    { id: "ghost-left", type: "participant", callId: call.id, identity: `u:${bia.id}`, joined: false, at: droppedAt },
  ]);
  later(30_000);
  await beat();
  expect(await seat()).toBe("in");
  later(31_000);
  await beat();
  expect(await seat()).toBe("left");
  expect((await callRow(call.id))?.state).toBe("live");
  await endCall(calls, call.id, "empty");
});

test("someone whose app takes their seat again a minute after it asked is never taken for gone", async () => {
  const room = await channel("slow-rejoin");
  const bia = await addMember(f.db, f.org.id, "member", "bia-slow");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: bia.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  const step = (userId: string, request: Parameters<typeof callMediaStep>[4]) =>
    callMediaStep(calls, userId, f.org.id, call.id, request);
  const mine = await step(f.owner.id, { op: "open" });
  await startOrJoinCall(calls, bia.id, f.org.id, room.id);
  await step(bia.id, { op: "open" });
  if (mine.op !== "open") throw new Error("expected open");
  later(300_000);
  await callToken(calls, bia.id, f.org.id, call.id);
  later(61_000);
  // The list the other device's heartbeat gets is from just before she is seated, and reaches core after it.
  const media = voice.media;
  voice.media = async (...args) => {
    voice.media = media;
    const answer = await media(...args);
    await step(bia.id, { op: "open" });
    later(2_000);
    return answer.op === "state" ? { ...answer, members: answer.members.filter((m) => m !== `u:${bia.id}`) } : answer;
  };
  await step(f.owner.id, { op: "state", sessionId: mine.sessionId, mic: true, camera: false, screen: false });
  expect((await participants(call.id)).find((p) => p.userId === bia.id)?.state).toBe("in");
  await endCall(calls, call.id, "empty");
});

test("an sfu call: a person's newer device takes the seat, and the older one is told so instead of taking it back", async () => {
  const room = await channel("standup-devices");
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  const step = (request: Parameters<typeof callMediaStep>[4]) =>
    callMediaStep(calls, f.owner.id, f.org.id, call.id, request);
  const web = await step({ op: "open" });
  const phone = await step({ op: "open" });
  if (web.op !== "open" || phone.op !== "open") throw new Error("expected open");
  const heartbeat = { mic: true, camera: false, screen: false };
  await expect(step({ op: "state", sessionId: web.sessionId, ...heartbeat })).rejects.toMatchObject({
    code: "call.media_replaced",
  });
  await expect(step({ op: "open", sessionId: web.sessionId })).rejects.toMatchObject({ code: "call.media_replaced" });
  // The phone rebuilding its own session keeps it.
  const rebuilt = await step({ op: "open", sessionId: phone.sessionId });
  if (rebuilt.op !== "open") throw new Error("expected open");
  expect((await step({ op: "state", sessionId: rebuilt.sessionId, ...heartbeat })).op).toBe("state");
});

/**
 * In a call with bia on her laptop, which then goes silent: the media server let it go (`unheard`) and said so. Her
 * phone, the laptop's next step, and what core answers it.
 */
async function sleeping(name: string) {
  const room = await channel(name);
  const bia = await addMember(f.db, f.org.id, "member", `bia-${name}`);
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: bia.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  const step = (userId: string, request: Parameters<typeof callMediaStep>[4]) =>
    callMediaStep(calls, userId, f.org.id, call.id, request);
  await step(f.owner.id, { op: "open" });
  const join = async (sessionId?: string) => {
    await callToken(calls, bia.id, f.org.id, call.id);
    const opened = await step(bia.id, { op: "open", ...(sessionId ? { sessionId } : {}) });
    if (opened.op !== "open") throw new Error("expected open");
    return opened.sessionId;
  };
  const beat = (sessionId: string) =>
    step(bia.id, { op: "state", sessionId, mic: true, camera: false, screen: false }).then(
      () => "in",
      (error) => error.code,
    );
  const unheard = async () => {
    later(31_000);
    const identity = `u:${bia.id}`;
    await voice.media(f.org.id, call.id, {
      identity,
      name: "Bia",
      publish: { audio: true, video: true, screen: true },
      request: { op: "close" },
    });
    const gone = { type: "participant" as const, callId: call.id, identity, joined: false, at: clock.toISOString() };
    await applyVoiceEvents(calls, [{ id: `${name}-gone`, ...gone }]);
  };
  const seat = async () => (await participants(call.id)).find((p) => p.userId === bia.id)?.state;
  return { bia, call, step, join, beat, unheard, seat, laptop: await join() };
}

test("a device let go for its silence is told to join anew, and its own seat takes it back", async () => {
  const at = await sleeping("sleep-back");
  await at.unheard();
  expect(await at.seat()).toBe("left");
  expect(await at.beat(at.laptop)).toBe("call.media_gone");
  const back = await at.join(at.laptop);
  expect(await at.beat(back)).toBe("in");
  // An answer that never arrived: the device still names the session before it.
  const next = await at.step(at.bia.id, { op: "open", sessionId: at.laptop });
  expect(next.op === "open" && (await at.beat(next.sessionId))).toBe("in");
  await endCall(calls, at.call.id, "empty");
});

test("a device silent for longer than a reconnect goes on for is out, so an older app never joins anew by itself", async () => {
  const at = await sleeping("sleep-long");
  await at.unheard();
  later(REJOIN_GRACE_MS + 1_000);
  const heartbeat = { mic: true, camera: false, screen: false };
  await expect(at.step(at.bia.id, { op: "state", sessionId: at.laptop, ...heartbeat })).rejects.toMatchObject({
    code: "call.not_in",
    params: { dropped: true },
  });
  // The person's own choice, from there.
  expect(await at.beat(await at.join(at.laptop))).toBe("in");
  await endCall(calls, at.call.id, "empty");
});

test("rung again long after the drop, a silent device still doesn't join by itself", async () => {
  const at = await sleeping("sleep-rung");
  await at.unheard();
  later(REJOIN_GRACE_MS + 1_000);
  await invitePerson(calls, f.owner.id, f.org.id, at.call.id, at.bia.id);
  expect(await at.beat(at.laptop)).toBe("call.not_in");
  await endCall(calls, at.call.id, "empty");
});

test("taken out while their device was silent: it is out, whatever the media server says of it after", async () => {
  const at = await sleeping("sleep-removed");
  later(20_000);
  await removePerson(calls, f.owner.id, f.org.id, at.call.id, at.bia.id);
  await at.unheard();
  expect(await at.beat(at.laptop)).toBe("call.not_in");
  // Let go for its silence first, taken out after.
  const back = await at.join();
  await at.unheard();
  await removePerson(calls, f.owner.id, f.org.id, at.call.id, at.bia.id);
  expect(await at.beat(back)).toBe("call.not_in");
  await expect(at.step(at.bia.id, { op: "open", sessionId: back })).rejects.toMatchObject({ code: "call.not_in" });
  await endCall(calls, at.call.id, "empty");
});

test("a silent device whose person joined on another one never takes the call from it, nor brings back who then left", async () => {
  const at = await sleeping("sleep-moved");
  await at.unheard();
  const phone = await at.join();
  const reopen = () => at.step(at.bia.id, { op: "open", sessionId: at.laptop }).catch((error) => error.code);
  expect(await at.beat(at.laptop)).toBe("call.media_replaced");
  expect(await reopen()).toBe("call.media_replaced");
  expect(await at.beat(phone)).toBe("in");
  await leaveCall(calls, at.bia.id, f.org.id, at.call.id);
  expect(await at.beat(at.laptop)).toBe("call.media_replaced");
  expect(await reopen()).toBe("call.media_replaced");
  expect(await at.beat(phone)).toBe("call.not_in");
  expect(await at.seat()).toBe("left");
  await endCall(calls, at.call.id, "empty");
});

test("an sfu call: a full call and a failing media server have their own codes; a leave never waits on the service", async () => {
  const room = await channel("standup-codes");
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  const real = voice.media;
  try {
    voice.media = async () => {
      throw new VoiceServiceError("full", 409, "call_full");
    };
    await expect(callMediaStep(calls, f.owner.id, f.org.id, call.id, { op: "open" })).rejects.toMatchObject({
      code: "call.media_full",
    });
    voice.media = async () => {
      throw new VoiceServiceError("down", 502, "media_server");
    };
    // Not a refusal: the HTTP layer answers 503 `call.service_down` and the device rebuilds.
    await expect(callMediaStep(calls, f.owner.id, f.org.id, call.id, { op: "open" })).rejects.toBeInstanceOf(
      VoiceServiceError,
    );
    voice.media = () => new Promise(() => {});
    await leaveCall(calls, f.owner.id, f.org.id, call.id);
  } finally {
    voice.media = real;
  }
  const [row] = await f.db.select({ state: schema.calls.state }).from(schema.calls).where(eq(schema.calls.id, call.id));
  expect(row?.state).toBe("ended");
});

test("media lists and the agents' live events reach only the people in the call", async () => {
  const room = await channel("standup-room");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const hal = await addMember(f.db, f.org.id, "member", "hal");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: hal.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const mine: { type: string; events?: unknown[]; list?: unknown }[] = [];
  const hals: { type: string }[] = [];
  f.pubsub.subscribe(userTopic(f.org.id, f.owner.id), (e) => mine.push(e as (typeof mine)[number]));
  f.pubsub.subscribe(userTopic(f.org.id, hal.id), (e) => hals.push(e as { type: string }));
  const list = { version: 3, members: [`u:${f.owner.id}`], tracks: [] };
  await applyVoiceEvents(calls, [{ id: "m1", type: "media", callId: call.id, list }]);
  const face = { from: `a:${f.agent.id}`, kind: "face" as const, face: { k: "nod" as const, amp: 0.2 } };
  const stranger = { from: `a:${crypto.randomUUID()}`, kind: "activity" as const, activity: "speaking" as const };
  await relayRoomEvents(calls, call.id, [face, stranger]);
  expect(mine.find((e) => e.type === "call.media")?.list).toEqual(list);
  expect(mine.find((e) => e.type === "call.room")?.events).toEqual([face]);
  expect(hals.filter((e) => e.type === "call.media" || e.type === "call.room")).toEqual([]);
  await endCall(calls, call.id, "empty");
  const before = mine.length;
  await relayRoomEvents(calls, call.id, [face]);
  expect(mine.length).toBe(before);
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
    .where(eq(schema.outbox.dedupeKey, `call.ring_timeout:${call.id}:${edu.id}:${clock.getTime()}`));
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

test("Invite rings a person into a channel's call on every device; answering puts them in", async () => {
  const room = await channel("invite-ring");
  const hana = await addMember(f.db, f.org.id, "member", "hana");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: hana.id });
  const rings: { type: string; kind?: string }[] = [];
  f.pubsub.subscribe(userTopic(f.org.id, hana.id), (e) => rings.push(e as { type: string; kind?: string }));
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  expect(call.participants.some((p) => p.id === hana.id)).toBe(false);
  const view = await invitePerson(calls, f.owner.id, f.org.id, call.id, hana.id);
  expect(view.participants.find((p) => p.id === hana.id)?.state).toBe("ringing");
  expect(rings.find((e) => e.type === "call.ringing")).toMatchObject({ kind: "channel", channelId: room.id });
  const incoming = await f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, hana.id), eq(schema.notifications.kind, "call_incoming")));
  expect(incoming).toHaveLength(1);
  // Invited twice while it rings: one ring.
  await invitePerson(calls, f.owner.id, f.org.id, call.id, hana.id);
  expect(rings.filter((e) => e.type === "call.ringing")).toHaveLength(1);
  const answered = await startOrJoinCall(calls, hana.id, f.org.id, room.id);
  // Handed the join: on the way in until the voice service reports them there.
  expect(answered.call.participants.find((p) => p.id === hana.id)?.state).toBe("joining");
  expect(rings.map((e) => e.type)).toContain("call.ring_ended");
  // Invited again while on the way in: no second ring.
  await invitePerson(calls, f.owner.id, f.org.id, call.id, hana.id);
  expect(rings.filter((e) => e.type === "call.ringing")).toHaveLength(1);
  await expect(invitePerson(calls, f.owner.id, f.org.id, call.id, f.owner.id)).rejects.toMatchObject({
    code: "call.person_self",
  });
});

test("Invite asks the channel's rules: who isn't in it is added only by whoever may add them", async () => {
  const room = await channel("invite-private", "private");
  const ivo = await addMember(f.db, f.org.id, "member", "ivo");
  const jade = await addMember(f.db, f.org.id, "member", "jade");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: ivo.id });
  const { call } = await startOrJoinCall(calls, ivo.id, f.org.id, room.id);
  // Ivo is in the channel but didn't make it: he can't add Jade, so she never rings.
  await expect(invitePerson(calls, ivo.id, f.org.id, call.id, jade.id)).rejects.toMatchObject({
    code: "call.person_not_member",
  });
  expect((await participants(call.id)).some((p) => p.userId === jade.id)).toBe(false);
  // Its creator may: Jade joins the channel and rings.
  await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await invitePerson(calls, f.owner.id, f.org.id, call.id, jade.id);
  expect((await participants(call.id)).find((p) => p.userId === jade.id)?.state).toBe("ringing");
  const [member] = await f.db
    .select()
    .from(schema.channelMembers)
    .where(and(eq(schema.channelMembers.channelId, room.id), eq(schema.channelMembers.userId, jade.id)));
  expect(member).toBeDefined();
});

test("a DM's call rings only its own people; one who declined rings again, on a timer of its own", async () => {
  const kai = await addMember(f.db, f.org.id, "member", "kai");
  const lu = await addMember(f.db, f.org.id, "member", "lu");
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: kai.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await expect(invitePerson(calls, f.owner.id, f.org.id, call.id, lu.id)).rejects.toMatchObject({
    code: "call.person_not_here",
  });
  const room = await channel("invite-again");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: lu.id });
  const live = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  const firstRing = new Date(clock);
  await invitePerson(calls, f.owner.id, f.org.id, live.call.id, lu.id);
  await declineCall(calls, lu.id, f.org.id, live.call.id);
  later(10_000);
  await invitePerson(calls, f.owner.id, f.org.id, live.call.id, lu.id);
  const state = async () => (await participants(live.call.id)).find((p) => p.userId === lu.id)?.state;
  expect(await state()).toBe("ringing");
  const rings = async () =>
    (
      await f.db
        .select()
        .from(schema.notifications)
        .where(and(eq(schema.notifications.userId, lu.id), eq(schema.notifications.kind, "call_incoming")))
    ).map((n) => n.doneAt === null);
  // The second ring notifies (and so pushes) again; the declined one stays done.
  expect((await rings()).sort()).toEqual([false, true]);
  // The first ring's timer finds the newer ring and leaves it be; the second's makes it missed.
  later(RING_MS - 10_000);
  await ringTimedOut(calls, live.call.id, lu.id, firstRing);
  expect(await state()).toBe("ringing");
  later(10_000);
  await ringTimedOut(calls, live.call.id, lu.id, new Date(clock.getTime() - RING_MS));
  expect(await state()).toBe("missed");
  expect(await rings()).toEqual([false, false]);
});

type RingHeard = { type: string; ringId: string; callId: string; reason?: string; [key: string]: unknown };

/** A person of the workspace, their DM with the owner, and the rings said to them in every workspace they have open. */
async function rungPerson(name: string) {
  const who = await addMember(f.db, f.org.id, "member", name);
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: who.id }, { pubsub: f.pubsub });
  const heard: RingHeard[] = [];
  f.pubsub.subscribe(personTopic(who.id), (e) => heard.push(e as unknown as RingHeard));
  const rows = () =>
    f.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, who.id), eq(schema.notifications.kind, "call_incoming")))
      .orderBy(schema.notifications.createdAt);
  const call = async () => (await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id)).call;
  return { who, dm, heard, rows, call, overs: () => heard.filter((e) => e.type === "call.ring_over") };
}

test("a ring is said in every workspace the person has open, by one id, with all it takes to draw it", async () => {
  const { who, dm, heard, rows, call } = await rungPerson("mel");
  const { id } = await call();
  const [row] = await rows();
  const ring = {
    ringId: row?.id as string,
    callId: id,
    orgId: f.org.id,
    orgName: f.org.name,
    channelId: dm.id,
    kind: "dm" as const,
    from: { kind: "person" as const, id: f.owner.id, name: f.owner.name, image: null },
    endsAt: new Date(clock.getTime() + RING_MS).toISOString(),
  };
  expect(heard).toEqual([{ type: "call.ring", ...ring, alert: true }]);
  expect(await callsRinging(calls, who.id)).toEqual({ rings: [ring], over: null });
  expect(await callsRinging(calls, who.id, ring.ringId)).toEqual({ rings: [ring], over: null });
  // Read in Activity it still rings; nobody else reads it, nor how it goes.
  await f.db.update(schema.notifications).set({ readAt: clock }).where(eq(schema.notifications.id, ring.ringId));
  expect((await callsRinging(calls, who.id)).rings).toEqual([ring]);
  expect(await callsRinging(calls, f.owner.id, ring.ringId)).toEqual({ rings: [], over: "ended" });
  // Its time is up, and the timer that marks it missed hasn't run yet.
  later(RING_MS);
  expect(await callsRinging(calls, who.id, ring.ringId)).toEqual({ rings: [], over: "missed" });
  // Out of the workspace, its calls are nothing to them.
  clock = new Date(clock.getTime() - RING_MS);
  await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, who.id));
  expect(await callsRinging(calls, who.id, ring.ringId)).toEqual({ rings: [], over: "ended" });
});

test("a ring says whether the person takes such notifications in its workspace: off, the app alone rings", async () => {
  const { who, heard, call } = await rungPerson("iris");
  await setNoticePref(f.db, f.org.id, who.id, "waiting", false);
  await call();
  expect(heard).toMatchObject([{ type: "call.ring", alert: false }]);
});

test("a ring's end is said once, with how: answered, declined, missed or the caller gone; each ring by its own id", async () => {
  const { who, heard, overs, call } = await rungPerson("nina");
  const ended = async (callId: string, reason: string) => {
    const ring = heard.filter((e) => e.type === "call.ring").at(-1) as RingHeard;
    expect(ring.callId).toBe(callId);
    expect(overs().filter((e) => e.ringId === ring.ringId)).toEqual([
      { type: "call.ring_over", ringId: ring.ringId, callId, orgId: f.org.id, reason },
    ]);
    expect(await callsRinging(calls, who.id, ring.ringId)).toEqual({ rings: [], over: reason as never });
    later(1000);
    return ring.ringId;
  };
  // The caller's own join and rejoin end no ring of anyone's.
  const callers: { type: string }[] = [];
  f.pubsub.subscribe(personTopic(f.owner.id), (e) => callers.push(e as { type: string }));

  const answered = await call();
  await callToken(calls, f.owner.id, f.org.id, answered.id);
  expect(overs()).toEqual([]);
  await callToken(calls, who.id, f.org.id, answered.id);
  await ended(answered.id, "answered");
  // A rejoin, and the call's end, say nothing more of a ring that is over.
  await callToken(calls, who.id, f.org.id, answered.id);
  await endCall(calls, answered.id, "empty");
  expect(overs()).toHaveLength(1);

  const declined = await call();
  await declineCall(calls, who.id, f.org.id, declined.id);
  await ended(declined.id, "declined");

  const missed = await call();
  later(RING_MS);
  await ringTimedOut(calls, missed.id, who.id);
  await ended(missed.id, "missed");

  const hungUp = await call();
  await leaveCall(calls, f.owner.id, f.org.id, hungUp.id);
  await ended(hungUp.id, "ended");

  // Rung again in the same call: another ring, and the first one's end stays its own.
  const room = await channel("ring-ids");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: who.id });
  const { call: open } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await invitePerson(calls, f.owner.id, f.org.id, open.id, who.id);
  await declineCall(calls, who.id, f.org.id, open.id);
  const first = await ended(open.id, "declined");
  await invitePerson(calls, f.owner.id, f.org.id, open.id, who.id);
  const again = heard.at(-1) as RingHeard;
  expect(again).toMatchObject({ type: "call.ring", kind: "channel", channelId: room.id });
  expect(again.ringId).not.toBe(first);
  const now = await callsRinging(calls, who.id, first);
  expect(now.rings.map((r) => r.ringId)).toEqual([again.ringId]);
  expect(now.over).toBe("declined");
  await endCall(calls, open.id, "empty");
  await ended(open.id, "ended");
  expect(callers).toEqual([]);
});

test("a caller who hangs up stops the ring at once, whatever the voice service takes to answer", async () => {
  const { who, overs, rows, call } = await rungPerson("olga");
  const { id } = await call();
  let release = () => {};
  let asked = false;
  voice.endCall = () => {
    asked = true;
    return new Promise((resolve) => {
      release = () => resolve("gone");
    });
  };
  const leaving = leaveCall(calls, f.owner.id, f.org.id, id);
  await until(() => asked);
  expect(overs()).toMatchObject([{ callId: id, reason: "ended" }]);
  expect((await rows()).map((r) => r.doneAt !== null)).toEqual([true]);
  const missed = and(eq(schema.notifications.userId, who.id), eq(schema.notifications.kind, "call_missed"));
  expect(await f.db.select().from(schema.notifications).where(missed)).toHaveLength(1);
  release();
  await leaving;
});

test("the workers wake once the ring's push is queued, not before", async () => {
  const { who, rows, call } = await rungPerson("pia");
  await registerPushDevice(f.db, who.id, {
    token: "fake-fcm-token-pia",
    platform: "android",
    locale: "en",
    appVersion: "0.1.40",
  });
  const queued: Promise<string[]>[] = [];
  calls.wake = () => {
    queued.push(
      f.db
        .select({ key: schema.outbox.dedupeKey })
        .from(schema.outbox)
        .where(eq(schema.outbox.kind, "push.send"))
        .then((jobs) => jobs.flatMap((j) => (j.key ? [j.key] : []))),
    );
  };
  await call();
  const [row] = await rows();
  expect(queued.length).toBeGreaterThan(0);
  expect(await queued[0]).toContain(`push.send:${row?.id}`);
});

test("a ring put away in Activity still says when it ends; one whose call ended as it began never rings", async () => {
  const { who, heard, overs, rows, call } = await rungPerson("rita");
  const { id } = await call();
  const [row] = await rows();
  await markNotificationDone(calls, who.id, f.org.id, row?.id as string, true);
  expect(await callsRinging(calls, who.id, row?.id)).toEqual({ rings: [], over: null });
  await leaveCall(calls, f.owner.id, f.org.id, id);
  expect(overs()).toMatchObject([{ ringId: row?.id, reason: "ended" }]);

  later(1000);
  heard.length = 0;
  const said: { type: string }[] = [];
  let gone: Promise<unknown> | undefined;
  const stop = f.pubsub.subscribe(userTopic(f.org.id, who.id), (e) => {
    said.push(e as { type: string });
    if ((e as { type: string }).type !== "notification.upserted") return;
    gone ??= f.db
      .update(schema.callParticipants)
      .set({ state: "missed" })
      .where(and(eq(schema.callParticipants.userId, who.id), eq(schema.callParticipants.state, "ringing")))
      .execute();
  });
  await call();
  await gone;
  stop();
  expect(heard.map((e) => e.type)).toEqual(["call.ring_over"]);
  expect(said.map((e) => e.type)).not.toContain("call.ringing");
  expect((await rows()).at(-1)?.doneAt).not.toBeNull();
});

test("a caller who hangs up while their invite is still going out rings nobody", async () => {
  const { who, heard } = await rungPerson("tess");
  const room = await channel("ring-late");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: who.id });
  const { call: open } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  const said: string[] = [];
  const stop = f.pubsub.subscribe(userTopic(f.org.id, who.id), (e) => said.push((e as { type: string }).type));
  forgetVoiceConfig();
  const config = voice.config;
  voice.config = async () => {
    voice.config = config;
    await leaveCall(calls, f.owner.id, f.org.id, open.id);
    return config();
  };
  await invitePerson(calls, f.owner.id, f.org.id, open.id, who.id);
  stop();
  expect((await getCall(calls, f.owner.id, f.org.id, open.id)).state).toBe("ended");
  expect(heard).toMatchObject([{ type: "call.ring_over", callId: open.id, reason: "ended" }]);
  expect(said).not.toContain("call.ringing");
  expect((await callsRinging(calls, who.id)).rings).toEqual([]);
});

test("two invites of one person at the same moment make one ring", async () => {
  const { who, heard, rows } = await rungPerson("uma");
  const room = await channel("ring-twice");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: who.id });
  const { call: open } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  // Each invite a moment later than the last, as two real ones are: at one instant they would share a row's key.
  calls.now = () => {
    later(1);
    return clock;
  };
  const invite = () => invitePerson(calls, f.owner.id, f.org.id, open.id, who.id);
  await Promise.all([invite(), invite()]);
  expect(heard.map((e) => e.type)).toEqual(["call.ring"]);
  expect(await rows()).toHaveLength(1);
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
  await arrive(call.id, f.owner.id);
  later(1000);
  await dropped(call.id);
  expect(await state(call.id)).toBe("live");
  later(REJOIN_GRACE_MS - 1000);
  await sweepCalls(calls);
  expect(await state(call.id)).toBe("live");
  const back = await callToken(calls, f.owner.id, f.org.id, call.id);
  expect(back).toMatchObject({ kind: "sfu" });
  // On the way back: in once the voice service sees them arrive.
  expect((await participants(call.id)).find((p) => p.userId === f.owner.id)?.state).toBe("joining");
  later(1000);
  await dropped(call.id);
  later(REJOIN_GRACE_MS + 1000);
  await sweepCalls(calls);
  expect(await state(call.id)).toBe("empty");
});

test("quiet an agent by who may talk to it; only owners and admins take a person out, never themselves", async () => {
  const room = await channel("standup-q");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const ana = await addMember(f.db, f.org.id, "member", "ana-q");
  const adm = await addMember(f.db, f.org.id, "admin", "adm-q");
  for (const u of [ana, adm])
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: u.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await startOrJoinCall(calls, ana.id, f.org.id, room.id);
  await startOrJoinCall(calls, adm.id, f.org.id, room.id);
  // Not in the call yet: nothing to quiet.
  await expect(quietAgent(calls, ana.id, f.org.id, call.id, f.agent.id, true)).rejects.toMatchObject({
    code: "call.agent_not_in_call",
  });
  await inviteAgent(calls, ana.id, f.org.id, call.id, f.agent.id);
  await quietAgent(calls, ana.id, f.org.id, call.id, f.agent.id, true);
  expect(voice.quiet.has(`${call.id}:${f.agent.id}`)).toBe(true);
  await quietAgent(calls, ana.id, f.org.id, call.id, f.agent.id, false);
  expect(voice.quiet.size).toBe(0);
  // Someone the agent doesn't answer can't quiet it either.
  await f.db
    .update(schema.agents)
    .set({ audienceMode: "owner", ownerUserId: f.owner.id })
    .where(eq(schema.agents.id, f.agent.id));
  try {
    await expect(quietAgent(calls, ana.id, f.org.id, call.id, f.agent.id, true)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
  } finally {
    await f.db.update(schema.agents).set({ audienceMode: "everyone" }).where(eq(schema.agents.id, f.agent.id));
  }

  await expect(removePerson(calls, ana.id, f.org.id, call.id, adm.id)).rejects.toMatchObject({
    code: "call.remove_forbidden",
  });
  await expect(removePerson(calls, adm.id, f.org.id, call.id, adm.id)).rejects.toMatchObject({
    code: "call.remove_self",
  });
  await expect(mutePerson(calls, ana.id, f.org.id, call.id, adm.id)).rejects.toMatchObject({
    code: "call.mute_forbidden",
  });
  await mutePerson(calls, adm.id, f.org.id, call.id, ana.id);
  expect(voice.muted).toEqual([{ callId: call.id, identity: `u:${ana.id}` }]);

  // The app that is let go reads why from the call: its seat is already left when the media server drops it.
  const seat = async () =>
    (
      await f.db
        .select({ state: schema.callParticipants.state })
        .from(schema.callParticipants)
        .where(and(eq(schema.callParticipants.callId, call.id), eq(schema.callParticipants.userId, ana.id)))
    )[0]?.state;
  const letGo = voice.removePerson;
  let seatWhenLetGo: string | undefined;
  voice.removePerson = async (...args) => {
    seatWhenLetGo = await seat();
    return letGo(...args);
  };
  const view = await removePerson(calls, adm.id, f.org.id, call.id, ana.id);
  voice.removePerson = letGo;
  expect(seatWhenLetGo).toBe("left");
  expect(voice.removed).toEqual([{ callId: call.id, identity: `u:${ana.id}` }]);
  expect(view.participants.find((p) => p.id === ana.id)?.state).toBe("left");
  await endCall(calls, call.id, "empty");
});

test("the sweep ends empty calls, a lone silent person's at five minutes, and stale ones the service lost", async () => {
  const [a, b, c] = [await channel("sweep-a"), await channel("sweep-b"), await channel("sweep-c")];
  const bia = await addMember(f.db, f.org.id, "member", "gil");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: b.id, userId: bia.id });
  const alone = (await startOrJoinCall(calls, f.owner.id, f.org.id, a.id)).call;
  const pair = (await startOrJoinCall(calls, f.owner.id, f.org.id, b.id)).call;
  await startOrJoinCall(calls, bia.id, f.org.id, b.id);
  for (const [callId, userId] of [
    [alone.id, f.owner.id],
    [pair.id, f.owner.id],
    [pair.id, bia.id],
  ] as const)
    await arrive(callId, userId);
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

test("a line cut short and a raised hand stay marked in the transcript, and read so in a model's transcript", async () => {
  const room = await channel("marks-room");
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const agent = `a:${f.agent.id}`;
  await applyVoiceEvents(calls, [
    {
      id: "k1",
      type: "utterances",
      callId: call.id,
      items: [
        { speaker: agent, startMs: 1000, endMs: 1000, text: "", lang: null, mark: "hand" },
        { speaker: agent, startMs: 2000, endMs: 3500, text: "The deploy failed because", lang: "en", mark: "cut" },
        { speaker: `u:${f.owner.id}`, startMs: 3600, endMs: 4000, text: "Wait.", lang: "en" },
      ],
    },
  ]);
  const lines = await callTranscript(f.db, f.org.id, call.id);
  expect(lines.map((l) => [l.text, l.mark])).toEqual([
    ["", "hand"],
    ["The deploy failed because", "cut"],
    ["Wait.", null],
  ]);
  expect(lines.map(markedLine)).toEqual(["[raised a hand]", "The deploy failed because [cut off]", "Wait."]);
});

test("the recap: the right hand posts the card once, and Make tasks makes them once, in the call's channel", async () => {
  const room = await channel("recap-room");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  later(1); // the recap names its speakers in the order they came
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
  RECAP.actionItems[0] = { at: "0:00", text: "Ship the login fix", owner: "u1", due: "2027-01-08" };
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

test("a call the voice service closed gets its recap; a cut-off answer is asked again, never posted empty", async () => {
  const room = await channel("service-ended");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const words = "we went through the store release and the support queue and who takes each of the open items";
  await applyVoiceEvents(calls, [
    {
      id: "svc1",
      type: "utterances",
      callId: call.id,
      items: [0, 1, 2].map((n) => ({
        speaker: `u:${f.owner.id}`,
        startMs: n * 5000,
        endMs: n * 5000 + 4000,
        text: words,
        lang: "en",
      })),
    },
    { id: "svc2", type: "room_finished", callId: call.id },
  ]);
  expect((await callRow(call.id))?.endReason).toBe("service");
  const [job] = await f.db
    .select()
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `call.recap:${call.id}`));
  expect(job).toBeDefined();
  const recap = { ...calls, resolveModel: calls.recapModel };
  const cut = JSON.stringify(RECAP).slice(0, 40);
  recapAsks.length = 0;
  recapReplies.push({ chunks: [cut], stopReason: "max_tokens" }, { chunks: [cut], stopReason: "max_tokens" });
  // Both tries cut off: the card stays writing, never empty, and the job tries again later.
  await expect(postCallRecap(recap, call.id)).rejects.toThrow();
  const [waiting] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, (await callRow(call.id))?.recapMessageId ?? ""));
  expect(callRecapOf(waiting?.meta as Record<string, unknown>)?.state).toBe("writing");
  expect(recapAsks).toEqual([8000, 16_000]);
  recapReplies.push({ chunks: [cut], stopReason: "max_tokens" });
  const messageId = await postCallRecap(recap, call.id);
  const [posted] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, messageId as string));
  expect(callRecapOf(posted?.meta as Record<string, unknown>)?.decisions).toEqual(["Release on Friday"]);
});

test("the recap reads every line, cut ones too, with the workspace's names and products, and keeps every item raised", async () => {
  const room = await channel("recap-everything");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const words = "the export button on the settings page does nothing and the report comes out empty";
  await applyVoiceEvents(calls, [
    {
      id: "e1",
      type: "utterances",
      callId: call.id,
      items: [
        { speaker: `u:${f.owner.id}`, startMs: 0, endMs: 6000, text: words, lang: "en" },
        {
          speaker: `a:${f.agent.id}`,
          startMs: 7000,
          endMs: 9500,
          text: "I looked at the build logs and the slowest step—",
          lang: "en",
        },
        { speaker: `u:${f.owner.id}`, startMs: 10_000, endMs: 14_000, text: words, lang: "en" },
      ],
    },
  ]);
  await endCall(calls, call.id, "empty");
  recapRead.length = 0;
  const many = Array.from({ length: 30 }, (_, i) => ({
    at: "0:00",
    text: `Problem ${i + 1}`,
    owner: null,
    due: null,
  }));
  recapReplies.push({ chunks: [JSON.stringify({ ...RECAP, actionItems: many })] });
  const messageId = await postCallRecap({ ...calls, resolveModel: calls.recapModel }, call.id);
  const [read] = recapRead;
  expect(read?.system).toContain("every distinct problem");
  expect(read?.system).toContain("Something praised, or said to work, is no problem and no item.");
  // Taken back or said in fun, it is no next step.
  expect(read?.system).toContain(
    'Something said and then taken back ("actually, leave it", "não, esquece"), and something said as a joke, is no item and no decision',
  );
  expect(read?.content).toContain("I looked at the build logs and the slowest step—");
  const [names] = read?.content.split("\n") ?? [];
  expect(names).toStartWith("Names and products: ");
  for (const word of [f.owner.name, f.agent.name, f.org.name, "Claude Code", "Haiku", "Opus"])
    expect(names).toContain(word);
  const [posted] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, messageId as string));
  const card = callRecapOf(posted?.meta as Record<string, unknown>);
  expect(card?.actionItems).toHaveLength(30);
  expect(card?.actionItems.every((i) => i.owner === null)).toBe(true);
});

test("each thing in the recap names the line it comes from: its time is that line's, and one no line backs is dropped", async () => {
  const room = await channel("recap-times");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const words = "the export button on the settings page does nothing and the report comes out empty";
  await applyVoiceEvents(calls, [
    {
      id: "times1",
      type: "utterances",
      callId: call.id,
      items: [2_300, 245_300, 3_723_900].map((startMs) => ({
        speaker: `u:${f.owner.id}`,
        startMs,
        endMs: startMs + 4000,
        text: words,
        lang: "en",
      })),
    },
  ]);
  await endCall(calls, call.id, "empty");
  recapRead.length = 0;
  const section = (at: string, title: string) => ({ at, title, text: "What was said." });
  recapReplies.push({
    chunks: [
      JSON.stringify({
        actionItems: [
          { at: "4:05-4:09", text: "Fix the export button", owner: null, due: null },
          { at: "9:59", text: "Look into the slow sign-in", owner: null, due: null },
          { at: "", text: "Check the import", owner: null, due: null },
        ],
        decisions: [
          { at: "1:02:03", text: "Release on Friday" },
          { at: "7:77", text: "Drop the old report" },
        ],
        sections: [
          section("0:02", "Opening"),
          section("[4:05]", "Export"),
          section("1:02:03", "Release"),
          section("245300", "?"),
        ],
      }),
    ],
  });
  const messageId = await postCallRecap({ ...calls, resolveModel: calls.recapModel }, call.id);
  for (const time of ["[0:02]", "[4:05]", "[1:02:03]"]) expect(recapRead[0]?.content).toContain(time);
  const [posted] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, messageId as string));
  const card = callRecapOf(posted?.meta as Record<string, unknown>);
  expect(card?.sections.map((s) => s.atMs)).toEqual([2_300, 245_300, 3_723_900, null]);
  expect(card?.actionItems.map((i) => i.text)).toEqual(["Fix the export button"]);
  expect(card?.decisions).toEqual(["Release on Friday"]);
});

test("the recap reads a two-hour call to its last line, with the call's date and a short id for who speaks", async () => {
  const room = await channel("recap-long");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  await f.db.insert(schema.callUtterances).values(
    Array.from({ length: 1500 }, (_, i) => ({
      orgId: f.org.id,
      callId: call.id,
      speaker: `u:${f.owner.id}`,
      userId: f.owner.id,
      startMs: i * 5000,
      endMs: i * 5000 + 4000,
      text: `Line ${i + 1}: the export button does nothing and the report is empty.`,
      lang: "en",
    })),
  );
  await endCall(calls, call.id, "empty");
  recapRead.length = 0;
  await postCallRecap({ ...calls, resolveModel: calls.recapModel }, call.id);
  const content = recapRead[0]?.content ?? "";
  expect(content).toContain(`[2:04:55] u1 ${f.owner.name}: Line 1500: `);
  expect(content).not.toContain(f.owner.id);
  expect(content).toMatch(/\nThe call's date: \w+day, \w+ \d+, \d{4}\n/);
});

test("a short call gets no recap, a greeting an agent answered included", async () => {
  const room = await channel("short-call");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  await applyVoiceEvents(calls, [
    {
      id: "s1",
      type: "utterances",
      callId: call.id,
      items: [
        { speaker: `u:${f.owner.id}`, startMs: 0, endMs: 900, text: "hi there", lang: "en" },
        { speaker: `a:${f.agent.id}`, startMs: 1500, endMs: 1500, text: "Hi!", lang: "en" },
      ],
    },
  ]);
  expect(await f.db.select().from(schema.callUtterances).where(eq(schema.callUtterances.callId, call.id))).toHaveLength(
    2,
  );
  await endCall(calls, call.id, "empty");
  expect(await postCallRecap({ ...calls, resolveModel: calls.recapModel }, call.id)).toBeNull();
  const [ended] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, call.id));
  expect(ended?.recapMessageId).toBeNull();
});

test("a short call where an agent answered out loud gets its recap", async () => {
  const room = await channel("quick-answers");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  await applyVoiceEvents(calls, [
    {
      id: "q1",
      type: "utterances",
      callId: call.id,
      items: [
        { speaker: `u:${f.owner.id}`, startMs: 0, endMs: 2000, text: "How many planets are there?", lang: "en" },
        { speaker: `a:${f.agent.id}`, startMs: 3000, endMs: 3000, text: "There are eight planets.", lang: "en" },
      ],
    },
  ]);
  // Taken out, then called again without picking up: it was in the call all the same.
  await removeAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  voice.setAgentAnswer({ state: "joining" });
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  await endCall(calls, call.id, "empty");
  const [ended] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, call.id));
  // Its card shows at once, writing, and the job fills it in.
  expect(ended?.recapMessageId).not.toBeNull();
  const [card] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, ended?.recapMessageId ?? ""));
  expect(callRecapOf(card?.meta as Record<string, unknown>)?.participants.map((p) => p.id)).toContain(f.agent.id);
  expect(await postCallRecap({ ...calls, resolveModel: calls.recapModel }, call.id)).toBe(
    ended?.recapMessageId as string,
  );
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

test("a call in a DM with an agent brings the agent in, and the person's join never waits for it", async () => {
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  const { addAgent } = voice;
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  voice.addAgent = async (...args) => {
    await held;
    return addAgent(...args);
  };
  const heard: string[] = [];
  const off = f.pubsub.subscribe(channelTopic(dm.id), (event) => void heard.push((event as { type: string }).type));
  const seat = async (callId: string) => (await participants(callId)).find((p) => p.agentId === f.agent.id)?.state;
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  expect(call.participants.find((p) => p.kind === "agent")).toMatchObject({ id: f.agent.id, state: "joining" });
  expect(voice.agentsIn.get(call.id)?.has(f.agent.id)).toBe(false);
  const before = heard.length;
  answer();
  await until(() => heard.length > before);
  expect(heard.at(-1)).toBe("call.updated");
  expect(await seat(call.id)).toBe("in");
  expect(voice.agentsIn.get(call.id)?.has(f.agent.id)).toBe(true);
  await endCall(calls, call.id, "empty");

  // Left before the service answered: its late answer never brings the ended call back.
  const again = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let answered = false;
  voice.addAgent = async () => {
    await again;
    answered = true;
    return { state: "joined", voice: "on", voiceId: "v1" };
  };
  const next = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await endCall(calls, next.call.id, "empty");
  heard.length = 0;
  answer();
  await until(() => answered);
  await new Promise((r) => setTimeout(r, 50));
  expect(heard).toEqual([]);
  expect(await seat(next.call.id)).toBe("left");

  // One the service can't take never picked up: the call ends for its caller, as with a person who doesn't answer.
  voice.addAgent = async () => {
    throw new Error("voice service down");
  };
  const alone = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  expect(alone.call.state).toBe("live");
  await until(() => heard.includes("call.ended"));
  expect(heard.filter((type) => type !== "call.updated")).toEqual(["call.started", "call.ended"]);
  expect(await seat(alone.call.id)).toBe("missed");

  // The same when it gives up later, and not once it was in: that one left, and the person stays in the call.
  voice.addAgent = async () => ({ state: "joining", voice: "on", voiceId: "v1" });
  const says = (callId: string, state: "joined" | "left") =>
    applyVoiceEvents(calls, [
      { id: `dm-${callId}-${state}`, type: "agent_state", callId, agentId: f.agent.id, state, voice: "on" },
    ]);
  const ended = async (callId: string) => (await getCall(calls, f.owner.id, f.org.id, callId)).state === "ended";
  const late = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await says(late.call.id, "left");
  expect(await seat(late.call.id)).toBe("missed");
  expect(await ended(late.call.id)).toBe(true);
  const met = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await says(met.call.id, "joined");
  await says(met.call.id, "left");
  expect(await seat(met.call.id)).toBe("left");
  expect(await ended(met.call.id)).toBe(false);
  await endCall(calls, met.call.id, "empty");
  off();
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
  expect((await participants(call.id)).find((p) => p.agentId === f.agent.id)?.state).toBe("missed");
  await endCall(calls, call.id, "empty");
});

test("an agent's seat says when it first came in, kept as it comes back, and a late answer never takes it out", async () => {
  const room = await channel("standup-pickup");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  const seat = async () =>
    (await getCall(calls, f.owner.id, f.org.id, call.id)).participants.find((p) => p.id === f.agent.id);
  let n = 0;
  const says = (state: "joining" | "joined" | "left") =>
    applyVoiceEvents(calls, [
      { id: `pick-${n++}`, type: "agent_state", callId: call.id, agentId: f.agent.id, state, voice: "on" },
    ]);
  // Its `joined` comes before the service's own answer to the invitation, which still says joining.
  voice.addAgent = async () => {
    later(4000);
    await says("joined");
    later(1000);
    return { state: "joining", voice: "on", voiceId: "v1" };
  };
  expect(call.startedBy).toEqual({ kind: "person", id: f.owner.id });
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const first = "2026-12-12T15:00:04.000Z";
  expect(await seat()).toMatchObject({ state: "in", joinedAt: first });
  // Its voice restarted: it comes back to the seat it had.
  later(60_000);
  await says("joining");
  expect(await seat()).toMatchObject({ state: "joining", joinedAt: first });
  expect((await callPresence(calls, f.owner.id, f.org.id)).some((p) => p.id === f.agent.id)).toBe(true);
  later(3000);
  await says("joined");
  expect(await seat()).toMatchObject({ state: "in", joinedAt: first });
  await says("left");
  expect(await seat()).toMatchObject({ state: "left", joinedAt: first });
  // Called again, it hasn't picked up: nobody is told it is in a call.
  voice.addAgent = async () => ({ state: "joining", voice: "on", voiceId: "v1" });
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  expect(await seat()).toMatchObject({ state: "joining", joinedAt: null });
  expect((await callPresence(calls, f.owner.id, f.org.id)).some((p) => p.id === f.agent.id)).toBe(false);
  await says("left");
  expect((await seat())?.state).toBe("missed");
  await endCall(calls, call.id, "empty");
});

test("an agent nothing is heard of stops ringing: a direct call ends, a channel's goes on without it", async () => {
  voice.setAgentAnswer({ state: "joining" });
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  const room = await channel("standup-silent");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const seat = async (callId: string) => (await participants(callId)).find((p) => p.agentId === f.agent.id)?.state;
  const removed: string[] = [];
  voice.removeAgent = async (_orgId, callId) => {
    removed.push(callId);
    throw new Error("voice service down");
  };
  for (const [channelId, state] of [
    [dm.id, "ended"],
    [room.id, "live"],
  ] as const) {
    const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, channelId);
    if (state === "live") await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
    else await until(() => voice.agentsIn.get(call.id)?.has(f.agent.id) === true);
    await arrive(call.id, f.owner.id);
    later(AGENT_RING_MS - 1000);
    await sweepCalls(calls);
    expect(await seat(call.id)).toBe("joining");
    later(2000);
    await sweepCalls(calls);
    expect(await seat(call.id)).toBe("missed");
    expect((await getCall(calls, f.owner.id, f.org.id, call.id)).state).toBe(state);
    expect(removed).toContain(call.id);
    await endCall(calls, call.id, "empty");
  }
  // One that was in and is coming back never rings, however long it takes.
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  await arrive(call.id, f.owner.id);
  for (const state of ["joined", "joining"] as const)
    await applyVoiceEvents(calls, [
      { id: `silent-${state}`, type: "agent_state", callId: call.id, agentId: f.agent.id, state, voice: "on" },
    ]);
  later(AGENT_RING_MS + 1000);
  await sweepCalls(calls);
  expect(await seat(call.id)).toBe("joining");
  await endCall(calls, call.id, "empty");
});

test("a person who comes back keeps when they first came in", async () => {
  const room = await channel("standup-came-back");
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  const joinedAt = async () =>
    (await getCall(calls, f.owner.id, f.org.id, call.id)).participants.find((p) => p.id === f.owner.id)?.joinedAt;
  expect(await joinedAt()).toBeNull();
  await arrive(call.id, f.owner.id);
  const first = await joinedAt();
  expect(first).toBeTruthy();
  later(5000);
  await applyVoiceEvents(calls, [
    {
      id: "came-back-left",
      type: "participant",
      callId: call.id,
      identity: `u:${f.owner.id}`,
      joined: false,
      at: clock.toISOString(),
    },
  ]);
  await callToken(calls, f.owner.id, f.org.id, call.id);
  later(1000);
  await arrive(call.id, f.owner.id);
  expect(await joinedAt()).toBe(first);
  await endCall(calls, call.id, "empty");
});

test("an agent taken out while it is still being called didn't miss the call, whatever the service says after", async () => {
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  voice.setAgentAnswer({ state: "joining" });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await until(() => voice.agentsIn.get(call.id)?.has(f.agent.id) === true);
  voice.removeAgent = async () => {
    await applyVoiceEvents(calls, [
      { id: "out-1", type: "agent_state", callId: call.id, agentId: f.agent.id, state: "left", voice: "on" },
    ]);
  };
  const view = await removeAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  expect(view.participants.find((p) => p.id === f.agent.id)?.state).toBe("left");
  expect(view.state).toBe("live");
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

test("a call's context says what links the agent to a shared office, and which rooms are offices", async () => {
  const room = await channel("office-links-room");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const context = await voiceContext(calls, call.id, f.agent.id);
  expect(context.agent.officeWith).toEqual(f.agent.groupId ? ["channel", `team:${f.agent.groupId}`] : ["channel"]);
  expect(context.cameraRooms.find((r) => r.id === "open")?.office).toBe(true);
  expect(context.cameraRooms.some((r) => !r.office)).toBe(true);
  await f.db.update(schema.agents).set({ shareOffice: false }).where(eq(schema.agents.id, f.agent.id));
  expect((await voiceContext(calls, call.id, f.agent.id)).agent.officeWith).toEqual([]);
  await f.db.update(schema.agents).set({ shareOffice: true }).where(eq(schema.agents.id, f.agent.id));
  await endCall(calls, call.id, "empty");
});

test("a call's hearing knows the workspace's names, the ones in the call first, archived agents left out", async () => {
  const room = await channel("names-room");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const away = await addMember(f.db, f.org.id, "member", "Hana Example");
  const [gone] = await f.db
    .insert(schema.agents)
    .values({
      orgId: f.org.id,
      name: "Retired Bot",
      handle: "retired-bot",
      model: "small-model",
      archivedAt: new Date(),
    })
    .returning();
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  const { names } = await voiceContext(calls, call.id, f.agent.id);
  expect(names.slice(0, 2).sort()).toEqual([f.agent.name, f.owner.name].sort());
  expect(names).toContain(away.name);
  expect(names).not.toContain(gone?.name);
  expect(new Set(names).size).toBe(names.length);
  // Beyond names: the workspace's own and the products people name at work, which hearing writes as common words.
  expect(names).toContain(f.org.name);
  expect(names).toContain("Claude Code");
  await endCall(calls, call.id, "empty");
});

test("a call's conversation for its spoken answers: Claude gets a block per line, so each turn opens with the last one's blocks; the words are the same", () => {
  type Said = Parameters<typeof spokenMessages>[0];
  const before: Said = [
    { role: "user", content: "Ada: Hi there." },
    { role: "assistant", content: "Hello.\n\n  How can I help?\n" },
    { role: "user", content: "Ada: What went out today?" },
  ];
  const more = Array.from({ length: 24 }, (_, i) => `\nBob: Line ${i}.`).join("");
  const after = before.map((m, i) => (i === 2 ? { ...m, content: m.content + more } : m));
  const blocks = (messages: Said, lines: boolean) => spokenMessages(messages, lines).flatMap((m) => m.content);
  const texts = (messages: Said) => blocks(messages, true).map((b) => b.text);
  const marks = (messages: Said, lines: boolean) =>
    blocks(messages, lines).flatMap((b, i, all) => (b.cache ? [i - all.length] : []));

  expect(texts(after).slice(0, texts(before).length)).toEqual(texts(before));
  expect(texts(after).every((t) => t.trim())).toBe(true);
  // A cache point looks 20 blocks back: the second one starts where the first one's look ends.
  expect(marks(before, true)).toEqual([-1]);
  expect(marks(after, true)).toEqual([-21, -1]);
  // Another provider's model gets each message whole.
  expect(marks(after, false)).toEqual([-1]);
  expect(blocks(after, false).map((b) => b.text)).toEqual(after.map((m) => m.content));
  for (const lines of [true, false])
    expect(spokenMessages(after, lines).map((m) => m.content.map((b) => b.text).join(""))).toEqual(
      after.map((m) => m.content),
    );
  expect(blocks([{ role: "user", content: "" }], true)).toEqual([{ type: "text", text: "", cache: true }]);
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
  const usageRow = async (id: string | null) => {
    const [row] = await f.db
      .select()
      .from(schema.usageRecords)
      .where(eq(schema.usageRecords.id, id as string));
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
        { role: "user", content: "Ada: And the rollback plan?\nBob: It is in the wiki." },
      ],
      notes: "Ada just asked you this out loud.",
    },
    () => {},
  );
  expect(f.provider.calls.at(-1)?.request).toMatchObject({
    system: ask.system,
    messages: [
      { role: "user", content: [{ type: "text", text: "Ada: How did the deploy go?" }] },
      { role: "assistant", content: [{ type: "text", text: "It went out at noon." }] },
      {
        role: "user",
        content: [
          { type: "text", text: "Ada: And the rollback plan?" },
          { type: "text", text: "\nBob: It is in the wiki.", cache: true },
          { type: "text", text: expect.stringMatching(/^Ada just asked you this out loud\.\n\n# Now\n/) },
        ],
      },
    ],
  });
  // Every turn knows the weekday, date and time: in the zone of the person it answers, else the workspace's.
  const notesSent = () => {
    const last = f.provider.calls.at(-1)?.request.messages.at(-1)?.content;
    return Array.isArray(last) ? (last.at(-1) as { text: string }).text : "";
  };
  await f.db
    .update(schema.organizationMembers)
    .set({ timezone: "Asia/Tokyo" })
    .where(and(eq(schema.organizationMembers.orgId, f.org.id), eq(schema.organizationMembers.userId, f.owner.id)));
  await voiceReply(calls, { ...ask, speaker: `u:${f.owner.id}` }, () => {});
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", weekday: "short" }).format(new Date());
  expect(notesSent()).toMatch(new RegExp(`^# Now\\n${weekday}, .* \\(Asia/Tokyo\\)\\.$`));
  await voiceReply(calls, ask, () => {});
  expect(notesSent()).toMatch(/\(UTC\)\.$/);
  const voiceRow = await usageRow(reply.usageRecordId);
  expect(voiceRow).toMatchObject({ agentId: f.agent.id, provider: "custom", credentialId: null, model: sentId });
  expect(voiceRow?.costNanoUsd).toBe((voiceRow?.inputTokens ?? 0) * 100 + (voiceRow?.outputTokens ?? 0) * 400);
  expect(voiceRow?.costNanoUsd).toBeGreaterThan(0);
  expect(reply.costNanoUsd).toBe(voiceRow?.costNanoUsd as number);

  // A talker model of its own: the spoken answers alone, with room to think, every kind of token at its prices.
  const talkModel = {
    ...serverModel,
    model: "strong-model",
    prices: endpointPricesFromUsd({ input: 2, output: 8, cacheRead: 0.2, cacheWrite: 2.5 }),
  };
  const withTalker = { ...withServer, talkModel };
  const strong = await voiceReply(withTalker, ask, () => {});
  const talked = f.provider.calls.at(-1);
  expect([talked?.request.model, talked?.request.maxTokens, talked?.apiKey, talked?.endpoint]).toEqual([
    "custom:00000000-0000-0000-0000-000000000000:strong-model",
    VOICE_TALK_MAX_TOKENS,
    serverModel.apiKey,
    serverModel.endpoint,
  ]);
  expect(sent?.request.maxTokens).toBe(ask.maxTokens);
  const strongRow = await usageRow(strong.usageRecordId);
  expect(strongRow).toMatchObject({ kind: "voice", agentId: f.agent.id });
  expect(strongRow?.costNanoUsd).toBe(
    (strongRow?.inputTokens ?? 0) * 2000 + (strongRow?.outputTokens ?? 0) * 8000 + 700 * 200 + 60 * 2500,
  );
  expect(strong.costNanoUsd).toBe(strongRow?.costNanoUsd as number);
  await voiceWho(withTalker, await whoInput(call.id)).catch(() => {});
  expect(f.provider.calls.at(-1)?.request.model).toBe(sentId);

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
  expect(f.provider.calls.filter((c) => c.apiKey === serverModel.apiKey)).toHaveLength(5);
});

test("who answers a turn on the calls' reply model by default: a short JSON list, recorded as router usage; slow, failing or hung up is a conflict", async () => {
  // The workspace's small model here; the server's own (`VOICE_REPLY_*`) goes the same way, as spoken answers do. No
  // `whoModel`: the reply model, so a server with no calibrated router still has its agents answer.
  const deps = { ...calls, whoModel: undefined };
  const room = await channel("who-room");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(deps, f.owner.id, f.org.id, room.id);
  await inviteAgent(deps, f.owner.id, f.org.id, call.id, f.agent.id);
  const max = crypto.randomUUID();
  const ask = (turn: string, more: Partial<Parameters<typeof voiceWho>[1]> = {}) =>
    voiceWho(deps, {
      callId: call.id,
      agentId: f.agent.id,
      speaker: "Walter Demo",
      turn,
      recent: [{ from: "Walter Demo", text: "bom dia" }],
      agents: [
        { agentId: f.agent.id, name: "Ada", role: "finance" },
        { agentId: max, name: "Max", role: "infra" },
      ],
      people: ["Walter Demo"],
      ...more,
    });

  // "A, ask B": both answer, A first; an unknown id or a stray sentence around the JSON is ignored.
  whoReply = () => ({ chunks: ['Here: {"answer": ', '["a1", "a2", "a7"]}'] });
  expect((await ask("ada pergunta pro max se o backup rodou")).answer).toEqual([f.agent.id, max]);
  const sent = f.provider.calls.at(-1);
  expect(sent?.request.model).toBe(f.agent.model);
  // The least thinking, no structured output; the call's agents and people cached, the turn after them. A model that
  // can't turn thinking off, as this one, gets room to think before the JSON.
  expect(sent?.request).toMatchObject({ system: WHO_SYSTEM, effort: "none", maxTokens: 2048 });
  expect(sent?.request.outputSchema).toBeUndefined();
  const content = sent?.request.messages[0]?.content as { text: string; cache?: boolean }[];
  expect(content[0]).toMatchObject({ cache: true });
  expect(content[0]?.text).toContain("- id: a2 | name: Max | role: infra");
  expect(content[0]?.text).not.toContain("backup");
  expect(content[1]?.cache).toBeUndefined();
  expect(content[1]?.text).toContain('New line from Walter Demo: "ada pergunta pro max se o backup rodou"');

  const rows = await f.db
    .select()
    .from(schema.usageRecords)
    .where(and(eq(schema.usageRecords.orgId, f.org.id), eq(schema.usageRecords.kind, "router")));
  expect(rows.at(-1)).toMatchObject({ agentId: f.agent.id, model: f.agent.model });
  expect(rows.at(-1)?.costNanoUsd).toBeGreaterThan(0);

  whoReply = () => ({ chunks: ['{"answer": []}'] });
  expect((await ask("kkk")).answer).toEqual([]);

  // A failing or slow model: a conflict, and the service has nobody answer.
  whoReply = () => new Error("provider down");
  await expect(ask("max o site caiu")).rejects.toMatchObject({ code: "call.who_failed" });
  whoReply = () => ({ chunks: ['{"answer": ', '["a2"]}'], hold: Bun.sleep(WHO_TIMEOUT_MS + 300) });
  await expect(ask("max o site caiu")).rejects.toMatchObject({ code: "call.who_failed" });
  // The service hung up: the model call is aborted with it, though its answer would have come in time.
  whoReply = () => ({ chunks: ['{"answer": ', '["a2"]}'], hold: Bun.sleep(200) });
  expect((await ask("max o site caiu")).answer).toEqual([max]);
  const hangUp = new AbortController();
  const gone = ask("max o site caiu", { signal: hangUp.signal });
  setTimeout(() => hangUp.abort(), 20);
  await expect(gone).rejects.toMatchObject({ code: "call.who_failed" });

  // One that turns thinking off answers in a dozen tokens: a small cap.
  whoReply = () => ({ chunks: ['{"answer": ["a1"]}'] });
  const quick = { ...deps, replyModel: async () => "claude-haiku-5-5" };
  expect((await voiceWho(quick, await whoInput(call.id))).answer).toEqual([f.agent.id]);
  expect(f.provider.calls.at(-1)?.request).toMatchObject({ model: "claude-haiku-5-5", maxTokens: 150 });

  // No model to decide with: off. The router's judge instead, when so configured: none here, so off too.
  await expect(voiceWho({ ...deps, replyModel: async () => null }, await whoInput(call.id))).rejects.toMatchObject({
    code: "call.who_off",
  });
  await expect(voiceWho({ ...deps, whoModel: "router" }, { ...(await whoInput(call.id)) })).rejects.toMatchObject({
    code: "call.who_off",
  });
  await endCall(deps, call.id, "empty");
});

async function whoInput(callId: string) {
  return {
    callId,
    agentId: f.agent.id,
    speaker: "Walter Demo",
    turn: "ada?",
    recent: [],
    agents: [{ agentId: f.agent.id, name: "Ada", role: "" }],
    people: ["Walter Demo"],
  };
}
