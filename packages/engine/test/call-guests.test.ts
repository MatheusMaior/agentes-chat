import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  channelTopic,
  createFakeVoiceService,
  type FakeVoiceService,
  personTopic,
  userTopic,
  VoiceServiceError,
} from "@agenteschat/adapters";
import { and, desc, eq, schema, sql } from "@agenteschat/db";
import {
  applyVoiceEvents,
  type CallsEngine,
  type CallView,
  callActivity,
  callFor,
  callMedia,
  callMediaStep,
  callRecapOf,
  callsRinging,
  callToken,
  createCallVoiceToolSource,
  createChannel,
  createContextToolSource,
  declineCall,
  drainOutbox,
  endCall,
  forgetVoiceConfig,
  getCall,
  insertMessage,
  inviteAgent,
  invitePerson,
  JOIN_GRACE_MS,
  leaveCall,
  liveCalls,
  makeRecapTasks,
  mutePerson,
  openDm,
  postCallRecap,
  quietAgent,
  REJOIN_GRACE_MS,
  RING_MS,
  removeAgent,
  removePerson,
  ringTimedOut,
  sayRunAnswer,
  startOrJoinCall,
  startRecording,
  stopAgentScreen,
  stopRecording,
  sweepCalls,
  type ToolContext,
  type ToolDefinition,
  voiceChat,
  voiceContext,
  voiceControl,
  voiceHandoff,
  voiceReply,
} from "../src";
import { callStep } from "../src/calls/now";
import { callScreenInUse } from "../src/calls/tools";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
let voice: FakeVoiceService;
let calls: CallsEngine;
let clock: Date;
/** What each agent was told of the call, with whose it is. */
let told: { agentId: string; now: Record<string, unknown> }[];

beforeAll(async () => {
  f = await setup({
    rightHand: true,
    reply: (request) => ({
      chunks: [
        String(request.system).includes("recap of a call")
          ? JSON.stringify({ actionItems: [], decisions: [], sections: [] })
          : "On it.",
      ],
    }),
  });
});
afterAll(() => f.close());

beforeEach(async () => {
  await f.db.update(schema.calls).set({ state: "ended", endedAt: new Date() }).where(eq(schema.calls.state, "live"));
  await f.db.update(schema.agents).set({ audienceMode: "everyone" }).where(eq(schema.agents.id, f.agent.id));
  forgetVoiceConfig();
  voice = createFakeVoiceService({ ownAiOrgs: [], guests: true });
  told = [];
  const now = voice.agentNow;
  voice.agentNow = async (orgId, callId, agentId, what) => {
    told.push({ agentId, now: what as Record<string, unknown> });
    return now(orgId, callId, agentId, what);
  };
  clock = new Date();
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

async function arrive(callId: string, userId: string, joined = true) {
  const at = `${clock.toISOString().slice(0, 19)}Z`;
  await applyVoiceEvents(calls, [
    { id: crypto.randomUUID(), type: "participant", callId, identity: `u:${userId}`, joined, at },
  ]);
}

const seatOf = async (callId: string, userId: string) =>
  (
    await f.db
      .select()
      .from(schema.callParticipants)
      .where(and(eq(schema.callParticipants.callId, callId), eq(schema.callParticipants.userId, userId)))
  )[0];

const freshAt = async (callId: string) =>
  (await f.db.select({ at: schema.calls.freshAt }).from(schema.calls).where(eq(schema.calls.id, callId)))[0]?.at;

const forgotten = () => told.filter((t) => t.now.fresh).map((t) => t.agentId);

/** The owner's direct call with the agent, live with both in it, and a person of the workspace outside it. */
async function directCall(guestName: string) {
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await arrive(call.id, f.owner.id);
  for (let i = 0; i < 100 && (await getCall(calls, f.owner.id, f.org.id, call.id)).participants.length < 2; i++)
    await new Promise((r) => setTimeout(r, 10));
  const guest = await addMember(f.db, f.org.id, "member", guestName);
  return { dm, callId: call.id, guest };
}

const invite = (callId: string, personId: string, by = f.owner.id) =>
  invitePerson(calls, by, f.org.id, callId, personId);

test("anyone in the workspace can be brought into a direct call: they ring, join it and get only the call", async () => {
  const { dm, callId, guest } = await directCall("gil");
  const heard: Record<string, unknown>[] = [];
  const stop = f.pubsub.subscribe(userTopic(f.org.id, guest.id), (e) => void heard.push(e as Record<string, unknown>));
  await expect(getCall(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.not_found" });

  const view = await invite(callId, guest.id);
  expect(view.participants.find((p) => p.id === guest.id)).toMatchObject({ state: "ringing", guest: true });
  expect(view.guest).toBeUndefined();
  expect(heard.find((e) => e.type === "call.ringing")).toMatchObject({ callId, channelId: dm.id, kind: "dm" });
  // Its notice opens the call, never the conversation.
  const [notice] = await f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, guest.id), eq(schema.notifications.kind, "call_incoming")));
  expect(notice?.source).toEqual({ callId });

  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id);
  const theirs = await getCall(calls, guest.id, f.org.id, callId);
  expect(theirs).toMatchObject({ guest: true, channelId: dm.id, kind: "dm", work: null });
  expect(theirs.participants.map((p) => p.id).sort()).toEqual([f.owner.id, f.agent.id, guest.id].sort());
  // What a member may do with their own device, so may they.
  await callMedia(calls, guest.id, f.org.id, callId, { micOn: true, cameraOn: false, screenOn: false });
  await callActivity(calls, guest.id, f.org.id, callId);
  expect((await callMediaStep(calls, guest.id, f.org.id, callId, { op: "open" })).op).toBe("open");
  expect((await liveCalls(calls, guest.id, f.org.id)).map((c) => [c.id, c.guest])).toEqual([[callId, true]]);

  // The call's changes reach them on their own topic, as they may see it.
  const update = heard.filter((e) => e.type === "call.updated").at(-1) as { call: CallView };
  expect(update.call).toMatchObject({ id: callId, guest: true });

  // They leave and come back while it is live, and the call is gone for them once it ends.
  await leaveCall(calls, guest.id, f.org.id, callId);
  expect((await getCall(calls, guest.id, f.org.id, callId)).guest).toBe(true);
  await startOrJoinCall(calls, guest.id, f.org.id, dm.id);
  await endCall(calls, callId, "empty");
  expect(heard.at(-1)).toMatchObject({ type: "call.ended" });
  await expect(getCall(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.not_found" });
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.not_found" });
  expect(await liveCalls(calls, guest.id, f.org.id)).toEqual([]);
  // No live call of theirs there: they never start one in someone else's conversation.
  await expect(startOrJoinCall(calls, guest.id, f.org.id, dm.id)).rejects.toMatchObject({ name: "ForbiddenError" });
  stop();
});

test("a guest never sees who was asked and didn't come, nor who left, nor a file they can't open", async () => {
  const kim = await addMember(f.db, f.org.id, "member", "kim-absent");
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: kim.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await arrive(call.id, f.owner.id);
  const guest = await addMember(f.db, f.org.id, "member", "noa");
  await invite(call.id, guest.id);
  await declineCall(calls, kim.id, f.org.id, call.id);
  await startOrJoinCall(calls, guest.id, f.org.id, dm.id);
  const seen = async (id: string) => (await getCall(calls, id, f.org.id, call.id)).participants.map((p) => p.id).sort();
  expect(await seen(guest.id)).toEqual([f.owner.id, guest.id].sort());
  expect(await seen(f.owner.id)).toEqual([f.owner.id, kim.id, guest.id].sort());

  // Who placed it is one of those once they leave.
  const placedBy = async (id: string) => (await getCall(calls, id, f.org.id, call.id)).startedBy?.id;
  expect(await placedBy(guest.id)).toBe(f.owner.id);
  await leaveCall(calls, f.owner.id, f.org.id, call.id);
  expect(await placedBy(guest.id)).toBeUndefined();
  expect(await placedBy(f.owner.id)).toBe(f.owner.id);

  const seat = { orgId: f.org.id, callId: call.id, kind: "agent" as const, agentId: f.agent.id, state: "in" as const };
  await f.db.insert(schema.callParticipants).values(seat);
  const file = async (share: "conversation" | "everyone") => {
    const [row] = await f.db
      .insert(schema.artifacts)
      .values({
        orgId: f.org.id,
        kind: "document",
        title: `Quarter numbers, ${share}`,
        channelId: dm.id,
        share,
        createdByType: "user",
        createdById: f.owner.id,
        updatedByType: "user",
        updatedById: f.owner.id,
      })
      .returning();
    if (!row) throw new Error("no file");
    await f.db
      .update(schema.calls)
      .set({ stageAgentId: f.agent.id, stageFileId: row.id })
      .where(eq(schema.calls.id, call.id));
    return row.id;
  };
  const closed = await file("conversation");
  expect((await getCall(calls, f.owner.id, f.org.id, call.id)).work?.fileId).toBe(closed);
  expect((await getCall(calls, guest.id, f.org.id, call.id)).work).toBeNull();
  const open = await file("everyone");
  expect((await getCall(calls, guest.id, f.org.id, call.id)).work?.fileId).toBe(open);
});

test("every agent forgets before a guest's join is answered, and not again after a short drop", async () => {
  const { callId, guest } = await directCall("ravi");
  await invite(callId, guest.id);
  expect(forgotten()).toEqual([]);
  let answered = false;
  const join = callToken(calls, guest.id, f.org.id, callId).then(() => {
    answered = true;
  });
  const real = voice.agentNow;
  voice.agentNow = async (...now) => {
    await new Promise((r) => setTimeout(r, 30));
    expect(answered).toBe(false);
    return real(...now);
  };
  await join;
  voice.agentNow = real;
  expect(forgotten()).toEqual([f.agent.id]);
  expect((await freshAt(callId))?.getTime()).toBe(clock.getTime());
  await arrive(callId, guest.id);

  // Their phone takes over from their laptop, or their network drops for a moment: nothing to forget.
  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id, false);
  later(REJOIN_GRACE_MS - 5_000);
  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id);
  expect(forgotten()).toEqual([f.agent.id]);

  // Away longer, the agents heard the conversation's people alone meanwhile.
  await leaveCall(calls, guest.id, f.org.id, callId);
  later(REJOIN_GRACE_MS + 5_000);
  await callToken(calls, guest.id, f.org.id, callId);
  expect(forgotten()).toEqual([f.agent.id, f.agent.id]);
  // Nobody of the conversation makes an agent forget by coming in.
  await callToken(calls, f.owner.id, f.org.id, callId);
  expect(forgotten()).toHaveLength(2);
});

test("an agent that can't be made to forget keeps the guest out, still ringing", async () => {
  const { callId, guest } = await directCall("ines");
  await invite(callId, guest.id);
  const rang = await seatOf(callId, guest.id);
  const real = voice.agentNow;
  voice.agentNow = async () => {
    throw new VoiceServiceError("busy", 503);
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.unavailable" });
  expect(await seatOf(callId, guest.id)).toEqual(rang);
  // A service that went back to one that can't forget: the same.
  voice.agentNow = real;
  voice.setConfig({ calls: "on", orgs: "all" });
  forgetVoiceConfig();
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.unavailable" });
  voice.setConfig({ calls: "on", orgs: "all", guests: true });
  forgetVoiceConfig();
  await callToken(calls, guest.id, f.org.id, callId);
  expect((await seatOf(callId, guest.id))?.state).toBe("joining");
});

test("a guest taken out while the agents forget gets no way in", async () => {
  const { callId, guest } = await directCall("bela");
  await invite(callId, guest.id);
  const real = voice.agentNow;
  voice.agentNow = async (...now) => {
    await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
    return real(...now);
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.not_found" });
  expect(await seatOf(callId, guest.id)).toMatchObject({ state: "left", guest: false });
  // Nor does a failure to forget ring them again.
  await invite(callId, guest.id);
  voice.agentNow = async () => {
    await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
    throw new VoiceServiceError("busy", 503);
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toBeInstanceOf(Error);
  expect(await seatOf(callId, guest.id)).toMatchObject({ state: "left", guest: false });
});

test("a guest whose device came in before the agents could be made to forget is let go", async () => {
  const { callId, guest } = await directCall("caio");
  await invite(callId, guest.id);
  voice.agentNow = async () => {
    await callMediaStep(calls, guest.id, f.org.id, callId, { op: "open" } as Parameters<typeof callMediaStep>[4]);
    throw new VoiceServiceError("busy", 503);
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.unavailable" });
  expect(voice.removed).toContainEqual({ callId, identity: `u:${guest.id}` });
  // Still called, and never in it: a direct call's clock doesn't start with them.
  expect(await seatOf(callId, guest.id)).toMatchObject({ state: "ringing", joinedAt: null });
});

test("an agent whose connection is made again as a guest comes in keeps when it first came: it never rings again", async () => {
  const { callId, guest } = await directCall("ugo");
  const says = (state: "joining" | "joined") =>
    applyVoiceEvents(calls, [
      { id: crypto.randomUUID(), type: "agent_state", callId, agentId: f.agent.id, state, voice: "on" },
    ]);
  const agent = async (who: string) =>
    (await getCall(calls, who, f.org.id, callId)).participants.find((p) => p.id === f.agent.id);
  await says("joined");
  const first = (await agent(f.owner.id))?.joinedAt;
  expect(first).toBeTruthy();
  await invite(callId, guest.id);
  later(5_000);
  voice.agentNow = async () => says("joining");
  await callToken(calls, guest.id, f.org.id, callId);
  for (const who of [f.owner.id, guest.id])
    expect(await agent(who)).toMatchObject({ state: "joining", joinedAt: first });
  later(2_000);
  await says("joined");
  expect(await agent(f.owner.id)).toMatchObject({ state: "in", joinedAt: first });
});

test("a call left with only a guest to answer ends as they don't, listing them last; taken out, it goes on", async () => {
  const kim = await addMember(f.db, f.org.id, "member", "kim-gone");
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: kim.id }, { pubsub: f.pubsub });
  const guest = await addMember(f.db, f.org.id, "member", "otto");
  const alone = async () => {
    const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
    await arrive(call.id, f.owner.id);
    await startOrJoinCall(calls, kim.id, f.org.id, dm.id);
    await arrive(call.id, kim.id);
    await invite(call.id, guest.id);
    later(5_000);
    await leaveCall(calls, kim.id, f.org.id, call.id);
    later(5_000);
    return call.id;
  };
  const seen = (callId: string) => getCall(calls, f.owner.id, f.org.id, callId);
  const no = await alone();
  await declineCall(calls, guest.id, f.org.id, no);
  const ended = await seen(no);
  expect(ended).toMatchObject({ state: "ended", endReason: "empty" });
  // The apps read who it was from the order (`whoDidNotPickUp`).
  const others = ended.participants.filter((p) => p.id !== f.owner.id);
  expect(others.at(-1)).toMatchObject({ id: guest.id, state: "declined", joinedAt: null, guest: true });

  const out = await alone();
  await removePerson(calls, f.owner.id, f.org.id, out, guest.id);
  expect((await seen(out)).state).toBe("live");
  expect((await seen(out)).participants.find((p) => p.id === guest.id)?.state).toBe("left");
});

test("a guest who left by themselves and comes back at once: the agents forget what was said meanwhile", async () => {
  const { callId, guest } = await directCall("davi");
  await invite(callId, guest.id);
  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id);
  await leaveCall(calls, guest.id, f.org.id, callId);
  later(10_000);
  await callToken(calls, guest.id, f.org.id, callId);
  expect(forgotten()).toEqual([f.agent.id, f.agent.id]);
});

test("a guest slow to connect still counts as there: nothing of the conversation in between", async () => {
  const { dm, callId, guest } = await directCall("enzo");
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId: f.owner.id },
    body: "SECRET-SLOW",
  });
  await invite(callId, guest.id);
  await callToken(calls, guest.id, f.org.id, callId);
  // Past the time a join has, before the sweep says they never came, their device may still open its session.
  later(JOIN_GRACE_MS + 5_000);
  expect(JSON.stringify(await voiceContext(calls, callId, f.agent.id))).not.toContain("SECRET-SLOW");
});

test("who can't be brought in: a service that can't forget, a person who can't be in calls, a stranger", async () => {
  const { callId, guest } = await directCall("lena");
  voice.setConfig({ calls: "on", orgs: "all" });
  forgetVoiceConfig();
  await expect(invite(callId, guest.id)).rejects.toMatchObject({ code: "call.person_not_here" });
  voice.setConfig({ calls: "on", orgs: "all", guests: true });
  forgetVoiceConfig();
  await f.db
    .update(schema.users)
    .set({ blockedAt: new Date() } as Partial<typeof schema.users.$inferInsert>)
    .where(eq(schema.users.id, guest.id));
  await expect(invite(callId, guest.id)).rejects.toMatchObject({
    code: "call.person_may_not",
    params: { name: "lena" },
  });
  await expect(invite(callId, "nobody-here")).rejects.toMatchObject({ code: "call.person_may_not" });
  expect(await seatOf(callId, guest.id)).toBeUndefined();
});

test("only the conversation's own people bring others, change its agents and record", async () => {
  const { callId, guest } = await directCall("otis");
  const other = await addMember(f.db, f.org.id, "member", "priya");
  await invite(callId, guest.id);
  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id);
  const me = [calls, guest.id, f.org.id, callId] as const;
  await expect(invitePerson(...me, other.id)).rejects.toMatchObject({ code: "call.guest_invite" });
  await expect(inviteAgent(...me, f.agent.id)).rejects.toMatchObject({ code: "call.guest_invite" });
  await expect(removeAgent(...me, f.agent.id)).rejects.toMatchObject({ code: "call.guest_invite" });
  await expect(startRecording(...me, { captions: true, theme: "light" })).rejects.toMatchObject({
    code: "recording.guest",
  });
  await expect(stopRecording(...me, crypto.randomUUID())).rejects.toMatchObject({ code: "recording.guest" });
  await expect(removePerson(...me, f.owner.id)).rejects.toMatchObject({ code: "call.remove_forbidden" });
  await expect(mutePerson(...me, f.owner.id)).rejects.toMatchObject({ code: "call.mute_forbidden" });
  await expect(callFor(...me)).rejects.toMatchObject({ code: "call.not_found" });

  // What anyone who may talk to the agent does to it in a call, they may too, and only then.
  expect((await quietAgent(...me, f.agent.id, true)).guest).toBe(true);
  expect((await stopAgentScreen(...me, f.agent.id)).guest).toBe(true);
  await f.db
    .update(schema.agents)
    .set({ audienceMode: "owner", ownerUserId: f.owner.id })
    .where(eq(schema.agents.id, f.agent.id));
  await expect(quietAgent(...me, f.agent.id, false)).rejects.toMatchObject({ name: "ForbiddenError" });
});

test("anyone of the conversation takes a guest out, who can't come back unasked", async () => {
  const kim = await addMember(f.db, f.org.id, "member", "kim-host");
  const ana = await addMember(f.db, f.org.id, "member", "ana-host");
  const dm = await openDm(f.db, kim.id, f.org.id, { userId: ana.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, kim.id, f.org.id, dm.id);
  await arrive(call.id, kim.id);
  await startOrJoinCall(calls, ana.id, f.org.id, dm.id);
  await arrive(call.id, ana.id);
  const guest = await addMember(f.db, f.org.id, "member", "teo");
  await invite(call.id, guest.id, kim.id);
  await callToken(calls, guest.id, f.org.id, call.id);
  await arrive(call.id, guest.id);
  // Neither runs the workspace: over each other they have no say, over the guest they do.
  await expect(removePerson(calls, kim.id, f.org.id, call.id, ana.id)).rejects.toMatchObject({
    code: "call.remove_forbidden",
  });
  await removePerson(calls, ana.id, f.org.id, call.id, guest.id);
  expect(voice.removed).toContainEqual({ callId: call.id, identity: `u:${guest.id}` });
  expect(await seatOf(call.id, guest.id)).toMatchObject({ state: "left", guest: false });
  await expect(callToken(calls, guest.id, f.org.id, call.id)).rejects.toMatchObject({ code: "call.not_found" });
  await expect(getCall(calls, guest.id, f.org.id, call.id)).rejects.toMatchObject({ code: "call.not_found" });

  // Asked again, then taken out while it still rings: the ring stops, and nothing says they missed a call.
  await invite(call.id, guest.id, kim.id);
  expect(await seatOf(call.id, guest.id)).toMatchObject({ state: "ringing", guest: true, invitedByUserId: kim.id });
  await removePerson(calls, kim.id, f.org.id, call.id, guest.id);
  expect(await seatOf(call.id, guest.id)).toMatchObject({ state: "left", guest: false });
  await endCall(calls, call.id, "empty");
  const missed = await f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, guest.id), eq(schema.notifications.kind, "call_missed")));
  expect(missed).toEqual([]);
});

/** A guest in the owner's direct call, whose agent has a private line in the chat it must not be given. */
async function guestInCall(name: string) {
  const at = await directCall(name);
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: at.dm.id,
    author: { type: "person", userId: f.owner.id },
    body: "SECRET-KEPT",
  });
  await invite(at.callId, at.guest.id);
  await callToken(calls, at.guest.id, f.org.id, at.callId);
  await arrive(at.callId, at.guest.id);
  const given = async () => JSON.stringify(await voiceContext(calls, at.callId, f.agent.id));
  return { ...at, given };
}

const down = () => new VoiceServiceError("busy", 503);

test("a guest the voice service couldn't let go is still there for everyone, and can be taken out again", async () => {
  const { dm, callId, guest, given } = await guestInCall("nara");
  const before = await seatOf(callId, guest.id);
  later(1_000);
  const seen: CallView[] = [];
  const stop = f.pubsub.subscribe(
    channelTopic(dm.id),
    (e) => void seen.push((e as unknown as { call: CallView }).call),
  );
  const real = voice.removePerson;
  voice.removePerson = async () => {
    // Left already, so their app reads why it is let go, and the agents still guarded.
    expect(await seatOf(callId, guest.id)).toMatchObject({ state: "left", guest: true });
    expect(await given()).not.toContain("SECRET-KEPT");
    throw down();
  };
  await expect(removePerson(calls, f.owner.id, f.org.id, callId, guest.id)).rejects.toMatchObject({ status: 503 });
  expect(await seatOf(callId, guest.id)).toEqual(before);
  expect(seen.at(-1)?.participants.find((p) => p.id === guest.id)).toMatchObject({ state: "in", guest: true });
  later(REJOIN_GRACE_MS + 5_000);
  expect(await given()).not.toContain("SECRET-KEPT");

  voice.removePerson = real;
  await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
  stop();
  expect(await seatOf(callId, guest.id)).toMatchObject({ state: "left", guest: false });
  expect(await given()).toContain("SECRET-KEPT");
});

test("a member the voice service couldn't let go is still there for everyone", async () => {
  const admin = await addMember(f.db, f.org.id, "admin", "iris-admin");
  const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "open-room" }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  await startOrJoinCall(calls, admin.id, f.org.id, call.channelId);
  await arrive(call.id, admin.id);
  const before = await seatOf(call.id, f.owner.id);
  later(1_000);
  voice.removePerson = async () => {
    throw down();
  };
  await expect(removePerson(calls, admin.id, f.org.id, call.id, f.owner.id)).rejects.toMatchObject({ status: 503 });
  expect(await seatOf(call.id, f.owner.id)).toEqual(before);
});

test("a guest who only rings is taken out even with the voice service away", async () => {
  const { callId, guest } = await directCall("malu");
  await invite(callId, guest.id);
  voice.removePerson = async () => {
    throw down();
  };
  await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
  expect(await seatOf(callId, guest.id)).toMatchObject({ state: "left", guest: false });
});

test("a guest who takes a seat again while they are taken out is let go of that one too", async () => {
  const { callId, guest } = await guestInCall("ciro");
  const real = voice.removePerson;
  let times = 0;
  voice.removePerson = async (...who) => {
    await real(...who);
    if (++times === 1) await callToken(calls, guest.id, f.org.id, callId);
  };
  await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
  expect(times).toBe(2);
  expect(await seatOf(callId, guest.id)).toMatchObject({ state: "left", guest: false });
});

test("someone taken out gets no seat from what the media server says late, and their session is let go", async () => {
  const { callId, guest } = await guestInCall("dora");
  await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
  const out = { callId, identity: `u:${guest.id}` };
  voice.removed.length = 0;
  later(2_000);
  await arrive(callId, guest.id);
  expect(await seatOf(callId, guest.id)).toMatchObject({ state: "left", guest: false });
  expect(voice.removed).toEqual([out]);

  // Nor from a session that was opening meanwhile.
  await invite(callId, guest.id);
  await callToken(calls, guest.id, f.org.id, callId);
  const open = voice.media;
  voice.media = async (...step) => {
    const answer = await open(...step);
    await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
    voice.removed.length = 0;
    return answer;
  };
  await expect(callMediaStep(calls, guest.id, f.org.id, callId, { op: "open" })).rejects.toMatchObject({
    code: "call.not_in",
  });
  voice.media = open;
  expect(voice.removed).toEqual([out]);
  expect(await seatOf(callId, guest.id)).toMatchObject({ state: "left", guest: false });

  // Nor from a join that was on its way.
  await invite(callId, guest.id);
  const config = voice.config;
  forgetVoiceConfig();
  voice.config = async () => {
    await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
    return config();
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.not_found" });
  expect(await seatOf(callId, guest.id)).toMatchObject({ state: "left", guest: false });
});

test("a guest who pressed Leave, or still rings, gets no seat from what the media server says late", async () => {
  const { callId, guest } = await guestInCall("saul");
  // Only dropped, their session may be back as it was.
  await arrive(callId, guest.id, false);
  later(2_000);
  await arrive(callId, guest.id);
  expect((await seatOf(callId, guest.id))?.state).toBe("in");

  await leaveCall(calls, guest.id, f.org.id, callId);
  later(2_000);
  await arrive(callId, guest.id);
  expect((await seatOf(callId, guest.id))?.state).toBe("left");
  await invite(callId, guest.id);
  later(2_000);
  await arrive(callId, guest.id);
  expect((await seatOf(callId, guest.id))?.state).toBe("ringing");
  expect(voice.removed).toHaveLength(2);
});

for (const [how, go] of Object.entries({
  "the media server let go while core waited": (callId: string, userId: string) => arrive(callId, userId, false),
  "who pressed Leave": (callId: string, userId: string) => leaveCall(calls, userId, f.org.id, callId),
}))
  test(`a guest ${how} isn't put back by a removal that fails`, async () => {
    const { callId, guest } = await guestInCall("joel");
    voice.removePerson = async () => {
      later(4_000);
      await go(callId, guest.id);
      throw down();
    };
    await expect(removePerson(calls, f.owner.id, f.org.id, callId, guest.id)).rejects.toMatchObject({ status: 503 });
    expect((await seatOf(callId, guest.id))?.state).toBe("left");
  });

test("a guest put back who had really gone, with no word of it, goes with the next heartbeat of who is there", async () => {
  const { callId, guest } = await guestInCall("alma");
  const { sessionId } = (await callMediaStep(calls, f.owner.id, f.org.id, callId, { op: "open" })) as {
    sessionId: string;
  };
  voice.removePerson = async () => {
    throw down();
  };
  await expect(removePerson(calls, f.owner.id, f.org.id, callId, guest.id)).rejects.toMatchObject({ status: 503 });
  expect((await seatOf(callId, guest.id))?.state).toBe("in");
  later(JOIN_GRACE_MS + 1_000);
  await callMediaStep(calls, f.owner.id, f.org.id, callId, {
    op: "state",
    sessionId,
    mic: true,
    camera: false,
    screen: false,
  });
  expect((await seatOf(callId, guest.id))?.state).toBe("left");
});

test("whoever is taken out hears it on their own events, a guest while the call still knows them; an end isn't told so", async () => {
  const { callId, guest } = await guestInCall("raul");
  const heard: { reason: string }[] = [];
  let seat: ReturnType<typeof seatOf> | undefined;
  const listen = (userId: string) =>
    f.pubsub.subscribe(userTopic(f.org.id, userId), (e) => {
      const { type, reason } = e as unknown as { type: string; reason: string };
      if (type !== "call.ring_ended") return;
      heard.push({ reason });
      if (reason === "removed") seat ??= seatOf(callId, userId);
    });
  const stop = listen(guest.id);
  const real = voice.removePerson;
  voice.removePerson = async () => {
    throw down();
  };
  await expect(removePerson(calls, f.owner.id, f.org.id, callId, guest.id)).rejects.toMatchObject({ status: 503 });
  expect(heard).toEqual([]);
  voice.removePerson = real;
  await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
  expect(heard).toEqual([{ reason: "removed" }]);
  // Told first: once the seat goes, the call answers their app that there is none, as after its end.
  expect(await seat).toMatchObject({ state: "left", guest: true });
  // Dropped and on their way back, their app is still in the call.
  heard.length = 0;
  await invite(callId, guest.id);
  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id);
  await arrive(callId, guest.id, false);
  heard.length = 0;
  await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
  expect(heard).toEqual([{ reason: "removed" }]);
  await invite(callId, guest.id);
  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id);
  heard.length = 0;
  await endCall(calls, callId, "empty");
  expect(heard).toEqual([]);
  stop();

  const member = await addMember(f.db, f.org.id, "member", "rute");
  const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "told-room" }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  await invite(call.id, member.id);
  const stopMember = listen(member.id);
  await callToken(calls, member.id, f.org.id, call.id);
  await arrive(call.id, member.id);
  heard.length = 0;
  await removePerson(calls, f.owner.id, f.org.id, call.id, member.id);
  stopMember();
  expect(heard).toEqual([{ reason: "removed" }]);
});

test("a person one owner took out stays out when another's try fails behind it", async () => {
  const admin = await addMember(f.db, f.org.id, "admin", "vito-admin");
  const person = await addMember(f.db, f.org.id, "member", "olga");
  const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "two-hosts" }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await arrive(call.id, f.owner.id);
  await invite(call.id, person.id);
  await callToken(calls, person.id, f.org.id, call.id);
  await arrive(call.id, person.id);
  const real = voice.removePerson;
  voice.removePerson = async () => {
    voice.removePerson = real;
    later(1_000);
    await removePerson(calls, admin.id, f.org.id, call.id, person.id);
    throw down();
  };
  await expect(removePerson(calls, f.owner.id, f.org.id, call.id, person.id)).rejects.toMatchObject({ status: 503 });
  expect((await seatOf(call.id, person.id))?.state).toBe("left");
});

test("a guest's ring names the call and never the conversation; taken out, it stops before the voice service answers", async () => {
  const { dm, callId, guest } = await directCall("iris");
  const heard: Record<string, unknown>[] = [];
  const stop = f.pubsub.subscribe(personTopic(guest.id), (e) => void heard.push(e as Record<string, unknown>));
  await invite(callId, guest.id);
  expect(heard).toMatchObject([{ type: "call.ring", callId, kind: "dm", from: { id: f.owner.id } }]);
  expect(JSON.stringify(heard)).not.toContain(dm.id);
  let told: unknown[] = [];
  voice.removePerson = async () => {
    told = heard.slice(1);
    throw down();
  };
  await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
  stop();
  const over = { type: "call.ring_over", ringId: heard[0]?.ringId, callId, orgId: f.org.id, reason: "removed" };
  expect(told).toEqual([over]);
  expect(heard.slice(1)).toEqual([over]);
});

/** A guest rung into a direct call who pressed Answer, while the voice service has yet to answer for the agent there. */
async function answering(name: string) {
  const { callId, guest } = await directCall(name);
  const heard: Record<string, unknown>[] = [];
  f.pubsub.subscribe(personTopic(guest.id), (e) => void heard.push(e as Record<string, unknown>));
  await invite(callId, guest.id);
  const ringId = heard[0]?.ringId as string;
  const now = voice.agentNow;
  const hold = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  voice.agentNow = async (...args) => {
    if (!(args[3] as { fresh?: boolean }).fresh) return now(...args);
    asked.resolve();
    await hold.promise;
    return now(...args);
  };
  const joining = callToken(calls, guest.id, f.org.id, callId);
  joining.catch(() => {});
  await asked.promise;
  return { callId, guest, ringId, joining, hold, overs: () => heard.slice(1) };
}

test("answered on one device and declined on another at once, the ring ends as answered", async () => {
  const { callId, guest, ringId, joining, hold, overs } = await answering("vito");
  await declineCall(calls, guest.id, f.org.id, callId);
  expect(overs()).toEqual([]);
  hold.resolve();
  await joining;
  expect(overs()).toMatchObject([{ type: "call.ring_over", ringId, reason: "answered" }]);
  expect((await callsRinging(calls, guest.id, ringId)).over).toBe("answered");
});

test("a caller who hangs up while a guest is answering ends the guest's ring, though they never got in", async () => {
  const { callId, guest, ringId, joining, hold, overs } = await answering("wanda");
  await endCall(calls, callId, "empty");
  expect(overs()).toMatchObject([{ type: "call.ring_over", ringId, reason: "ended" }]);
  later(1000);
  hold.reject(down());
  await expect(joining).rejects.toThrow();
  const [row] = await f.db.select().from(schema.notifications).where(eq(schema.notifications.id, ringId));
  expect(row?.doneAt).not.toBeNull();
  expect(overs()).toHaveLength(1);
  expect((await callsRinging(calls, guest.id, ringId)).over).toBe("ended");
});

test("a call that ended while a guest was being taken out isn't told as live again", async () => {
  const { dm, callId, guest } = await guestInCall("nuno");
  const seen: { type: string; call: CallView }[] = [];
  const stop = f.pubsub.subscribe(channelTopic(dm.id), (e) => void seen.push(e as unknown as (typeof seen)[number]));
  voice.removePerson = async () => {
    await endCall(calls, callId, "empty");
    throw down();
  };
  await expect(removePerson(calls, f.owner.id, f.org.id, callId, guest.id)).rejects.toMatchObject({ status: 503 });
  stop();
  expect(seen.filter((e) => e.call).at(-1)).toMatchObject({ type: "call.ended", call: { state: "ended" } });
});

test("a guest rung again while the media server still lets them go: nothing of the conversation meanwhile", async () => {
  const { callId, guest, given } = await guestInCall("tais");
  voice.removePerson = async () => {
    await invite(callId, guest.id);
    expect((await seatOf(callId, guest.id))?.state).toBe("ringing");
    expect(await given()).not.toContain("SECRET-KEPT");
    throw down();
  };
  await expect(removePerson(calls, f.owner.id, f.org.id, callId, guest.id)).rejects.toMatchObject({ status: 503 });
  expect(await given()).not.toContain("SECRET-KEPT");
});

test("a guest rung again after pressing Leave: nothing of the conversation while their last session may go on", async () => {
  const { callId, guest, given } = await guestInCall("gael");
  const media = voice.media;
  voice.media = async () => {
    throw down();
  };
  await leaveCall(calls, guest.id, f.org.id, callId);
  voice.media = media;
  later(2_000);
  await invite(callId, guest.id);
  expect((await seatOf(callId, guest.id))?.state).toBe("ringing");
  expect(await given()).not.toContain("SECRET-KEPT");
  await declineCall(calls, guest.id, f.org.id, callId);
  expect(await given()).not.toContain("SECRET-KEPT");
  await invite(callId, guest.id);
  later(RING_MS);
  await ringTimedOut(calls, callId, guest.id);
  expect((await seatOf(callId, guest.id))?.state).toBe("missed");
  expect(await given()).not.toContain("SECRET-KEPT");
  // No longer than after a drop, however often they are rung.
  await invite(callId, guest.id);
  later(REJOIN_GRACE_MS - RING_MS);
  expect(await given()).toContain("SECRET-KEPT");
});

test("a guest rung for the first time doesn't silence the agents", async () => {
  const { callId, guest, given } = await guestInCall("bruna");
  await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
  const first = await addMember(f.db, f.org.id, "member", "breno");
  await invite(callId, first.id);
  expect(await given()).toContain("SECRET-KEPT");
  await declineCall(calls, first.id, f.org.id, callId);
  expect(await given()).toContain("SECRET-KEPT");
});

test("a second device opening as a refused join is let go hears nothing", async () => {
  const { callId, guest } = await directCall("zeca");
  await invite(callId, guest.id);
  voice.agentNow = async () => {
    throw down();
  };
  const real = voice.removePerson;
  let late: unknown;
  voice.removePerson = async (...who) => {
    await real(...who);
    late ??= await callMediaStep(calls, guest.id, f.org.id, callId, { op: "open" }).catch((e) => e);
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.unavailable" });
  expect(late).toMatchObject({ code: "call.not_in" });
  expect((await seatOf(callId, guest.id))?.state).toBe("ringing");
});

test("a second device joining as a refused join is let go: the agents forget for it too", async () => {
  const { callId, guest } = await guestInCall("zeno");
  await leaveCall(calls, guest.id, f.org.id, callId);
  // Long enough that the agents were given the conversation again.
  later(REJOIN_GRACE_MS + 5_000);
  const forget = voice.agentNow;
  voice.agentNow = async () => {
    throw down();
  };
  const real = voice.removePerson;
  voice.removePerson = async (...who) => {
    voice.agentNow = forget;
    voice.removePerson = real;
    told = [];
    await callToken(calls, guest.id, f.org.id, callId);
    await real(...who);
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.unavailable" });
  expect(forgotten()).toEqual([f.agent.id]);
  expect((await seatOf(callId, guest.id))?.state).toBe("joining");
});

test("the first guest's device comes in as the service turns out unable to forget: still guarded", async () => {
  const { dm, callId, guest } = await directCall("nilo");
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId: f.owner.id },
    body: "SECRET-KEPT",
  });
  await invite(callId, guest.id);
  // The service's switch is read again between the seat and the agents' forgetting.
  calls.now = () => {
    later(31_000);
    return clock;
  };
  voice.config = async () => {
    if ((await seatOf(callId, guest.id))?.state !== "joining") return { calls: "on", orgs: "all", guests: true };
    calls.now = () => clock;
    await callMediaStep(calls, guest.id, f.org.id, callId, { op: "open" });
    return { calls: "on", orgs: "all" };
  };
  voice.removePerson = async () => {
    throw down();
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.unavailable" });
  expect(JSON.stringify(await voiceContext(calls, callId, f.agent.id))).not.toContain("SECRET-KEPT");
});

test("a guest whose device came in, with neither the agents nor the media server answering: still guarded", async () => {
  const { dm, callId, guest } = await directCall("lara");
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId: f.owner.id },
    body: "SECRET-KEPT",
  });
  await invite(callId, guest.id);
  voice.agentNow = async () => {
    await callMediaStep(calls, guest.id, f.org.id, callId, { op: "open" });
    throw down();
  };
  voice.removePerson = async () => {
    throw down();
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.unavailable" });
  expect(JSON.stringify(await voiceContext(calls, callId, f.agent.id))).not.toContain("SECRET-KEPT");
  expect((await seatOf(callId, guest.id))?.state).toBe("ringing");
});

test("a guest on their way back after Leave, reported gone meanwhile: the agents forget at the next try", async () => {
  const { callId, guest } = await guestInCall("hugo");
  await leaveCall(calls, guest.id, f.org.id, callId);
  later(5_000);
  const real = voice.agentNow;
  voice.agentNow = async () => {
    // The media server's word of their Leave.
    later(1_000);
    await arrive(callId, guest.id, false);
    throw down();
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.unavailable" });
  voice.agentNow = real;
  told = [];
  await callToken(calls, guest.id, f.org.id, callId);
  expect(forgotten()).toEqual([f.agent.id]);
});

test("a guest who came back after Leave and never arrived: the agents forget at the next try", async () => {
  const { callId, guest } = await guestInCall("ivo");
  await leaveCall(calls, guest.id, f.org.id, callId);
  later(5_000);
  await callToken(calls, guest.id, f.org.id, callId);
  later(JOIN_GRACE_MS + 1_000);
  await sweepCalls(calls);
  expect((await seatOf(callId, guest.id))?.state).toBe("left");
  told = [];
  await callToken(calls, guest.id, f.org.id, callId);
  expect(forgotten()).toEqual([f.agent.id]);
});

test("a guest who presses Leave after their connection dropped: the agents forget when they come back", async () => {
  const { callId, guest } = await guestInCall("rosa");
  await arrive(callId, guest.id, false);
  later(5_000);
  await leaveCall(calls, guest.id, f.org.id, callId);
  // The media server's word of it, late, makes it no drop.
  later(2_000);
  await arrive(callId, guest.id, false);
  told = [];
  await callToken(calls, guest.id, f.org.id, callId);
  expect(forgotten()).toEqual([f.agent.id]);
});

test("a guest taken out between the check of a late arrival and its seat gets none", async () => {
  const { callId, guest } = await guestInCall("yuri");
  await arrive(callId, guest.id, false);
  const at = new Date(clock.getTime() + 2_000).toISOString();
  // The seat's own write comes once the removal is through.
  type Set = Partial<typeof schema.callParticipants.$inferInsert>;
  const db = new Proxy(f.db, {
    get(target, key) {
      if (key !== "update") return Reflect.get(target, key);
      return (table: typeof schema.callParticipants) => ({
        set: (values: Set) => ({
          where: (where: ReturnType<typeof eq>) => ({
            returning: async (fields: { id: typeof schema.callParticipants.id }) => {
              later(3_000);
              await removePerson(calls, f.owner.id, f.org.id, callId, guest.id);
              return target.update(table).set(values).where(where).returning(fields);
            },
          }),
        }),
      });
    },
  });
  await applyVoiceEvents({ ...calls, db }, [
    { id: crypto.randomUUID(), type: "participant", callId, identity: `u:${guest.id}`, joined: true, at },
  ]);
  expect(await seatOf(callId, guest.id)).toMatchObject({ state: "left", guest: false });
});

test("a guest who pressed Leave is in the recap with their name, and one who never came in isn't", async () => {
  const { callId, guest } = await guestInCall("clea");
  const absent = await addMember(f.db, f.org.id, "member", "rui-absent");
  await invite(callId, absent.id);
  await callToken(calls, absent.id, f.org.id, callId);
  await spoke(callId, guest.id, "I will send the launch plan on Friday", 4_000);
  await applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "utterances",
      callId,
      items: [
        { speaker: `a:${f.agent.id}`, startMs: 6_000, endMs: 7_000, text: "Friday it is, thank you.", lang: "en" },
      ],
    },
  ]);
  await leaveCall(calls, guest.id, f.org.id, callId);
  await leaveCall(calls, absent.id, f.org.id, callId);
  await endCall(calls, callId, "empty");
  await postCallRecap({ ...calls, resolveModel: calls.recapModel }, callId);
  expect(JSON.stringify(f.provider.calls.at(-1)?.request)).toMatch(/u\d clea: I will send the launch plan/);
  const [row] = await f.db
    .select({ meta: schema.messages.meta })
    .from(schema.calls)
    .innerJoin(schema.messages, eq(schema.messages.id, schema.calls.recapMessageId))
    .where(eq(schema.calls.id, callId));
  const people = callRecapOf(row?.meta as Record<string, unknown>)?.participants;
  expect(people).toContainEqual({ kind: "person", id: guest.id, name: "clea" });
  expect(people?.map((p) => p.id)).not.toContain(absent.id);
});

test("a call a guest missed points at their own conversation with who called, or at none", async () => {
  const { callId, guest, dm } = await directCall("sol");
  const missed = async (id: string) =>
    (
      await f.db
        .select({ source: schema.notifications.source })
        .from(schema.notifications)
        .where(and(eq(schema.notifications.userId, id), eq(schema.notifications.kind, "call_missed")))
    ).map((n) => n.source);
  await invite(callId, guest.id);
  await ringTimedOut(calls, callId, guest.id);
  expect(await missed(guest.id)).toEqual([{ callId }]);

  const friend = await addMember(f.db, f.org.id, "member", "uma");
  const own = await openDm(f.db, friend.id, f.org.id, { userId: f.owner.id }, { pubsub: f.pubsub });
  await invite(callId, friend.id);
  await endCall(calls, callId, "empty");
  expect(await missed(friend.id)).toEqual([{ callId, channelId: own.id, dmId: own.id }]);
  expect(own.id).not.toBe(dm.id);
});

// ── What an agent may say while a guest hears it ─────────────────────────────

/** A direct call where the owner wrote and said something private, then a guest came in and spoke. */
async function guestedCall(name: string) {
  const at = await directCall(name);
  const { dm, callId, guest } = at;
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId: f.owner.id },
    body: "SECRET-CHAT: the offer is 40 thousand",
  });
  // Found by search from here on.
  await f.db.update(schema.agentRuns).set({ status: "done" });
  await drainOutbox(f.db, f.handlers);
  await spoke(callId, f.owner.id, "SECRET-SAID keep the offer between us", 1_000);
  const before = await handoff(callId, f.owner.id, "Compare the two offers");
  later(60_000);
  await invite(callId, guest.id);
  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id);
  later(5_000);
  const ms = clock.getTime() - (await startedAt(callId));
  await spoke(callId, guest.id, "Hello, may I ask about the launch", ms);
  return { ...at, before };
}

const startedAt = async (callId: string) =>
  (
    await f.db.select({ at: schema.calls.startedAt }).from(schema.calls).where(eq(schema.calls.id, callId))
  )[0]?.at.getTime() as number;

const spoke = (callId: string, userId: string, text: string, startMs: number) =>
  applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "utterances",
      callId,
      items: [{ speaker: `u:${userId}`, startMs, endMs: startMs + 900, text, lang: "en" }],
    },
  ]);

/** Work asked aloud once the agent's other work ended: its notice, dated by the test's clock, and its run. */
async function handoff(callId: string, userId: string, text: string) {
  await f.db.update(schema.agentRuns).set({ status: "done" });
  const { messageId } = await voiceHandoff(calls, { callId, agentId: f.agent.id, speaker: `u:${userId}`, text });
  await f.db.update(schema.messages).set({ createdAt: clock }).where(eq(schema.messages.id, messageId));
  const [notice] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, messageId));
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  if (!run || !notice) throw new Error("no run");
  return { run, brief: (notice.meta as { notice: { text: string } }).notice.text, channelId: notice.channelId };
}

/** What the agent's next spoken answer was given to read. */
async function answerTo(callId: string, userId: string) {
  await voiceReply(
    calls,
    {
      callId,
      agentId: f.agent.id,
      system: "You are in a call.",
      messages: [{ role: "user", content: "What is the plan?" }],
      maxTokens: 100,
      speaker: `u:${userId}`,
    },
    () => {},
  );
  return JSON.stringify(f.provider.calls.at(-1)?.request);
}

const messagesIn = (channelId: string) =>
  f.db
    .select({ body: schema.messages.body })
    .from(schema.messages)
    .where(eq(schema.messages.channelId, channelId))
    .orderBy(desc(schema.messages.createdAt));

const theirDm = (userId: string) => openDm(f.db, userId, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });

const park = (runId: string, state: Record<string, unknown>) =>
  f.db
    .update(schema.agentRuns)
    .set({ status: "waiting_input", transcript: sql`${JSON.stringify(state)}::jsonb` })
    .where(eq(schema.agentRuns.id, runId));

test("while a guest is there the agent is given nothing of the conversation, and is told who can't see it", async () => {
  const { callId, guest, before, dm } = await guestedCall("eva");
  await park(before.run.id, { waitingForBrain: { code: "plan_limit", waitId: "w", resetsAt: "2099-01-01T00:00:00Z" } });
  const context = await voiceContext(calls, callId, f.agent.id);
  expect(context.call.title).toBe("");
  expect(context.recentChat).toEqual([]);
  expect(context.agent.workWaits).toBeUndefined();
  expect(context.roster.map((p) => p.identity)).toContain(`u:${guest.id}`);
  for (const speaker of [guest.id, f.owner.id]) {
    const read = await answerTo(callId, speaker);
    expect(read).not.toContain("SECRET-CHAT");
    expect(read).not.toContain("can't go on now");
    expect(read).toContain("Someone here (eva) is not in this direct conversation and can't see its chat.");
  }

  // Once they are gone it is as before.
  await arrive(callId, guest.id, false);
  later(REJOIN_GRACE_MS + 1_000);
  const read = await answerTo(callId, f.owner.id);
  expect(read).toContain("SECRET-CHAT");
  expect(read).not.toContain("is not in this direct conversation");
  expect((await voiceContext(calls, callId, f.agent.id)).call.title).not.toBe("");
  expect((await messagesIn(dm.id)).length).toBeGreaterThan(0);
});

test("a file on the stage is named to the agent without its title while a guest is there", async () => {
  const { callId, dm } = await guestedCall("eli");
  const [file] = await f.db
    .insert(schema.artifacts)
    .values({
      orgId: f.org.id,
      kind: "document",
      title: "SECRET-TITLE",
      channelId: dm.id,
      share: "conversation",
      createdByType: "user",
      createdById: f.owner.id,
      updatedByType: "user",
      updatedById: f.owner.id,
    })
    .returning();
  await f.db
    .update(schema.calls)
    .set({ stageAgentId: f.agent.id, stageFileId: file?.id as string })
    .where(eq(schema.calls.id, callId));
  expect(await answerTo(callId, f.owner.id)).not.toContain("SECRET-TITLE");
});

test("a guest the agent may not talk to is told so, and asks it for nothing", async () => {
  const { callId, guest } = await guestedCall("leo");
  await f.db
    .update(schema.agents)
    .set({ audienceMode: "owner", ownerUserId: f.owner.id })
    .where(eq(schema.agents.id, f.agent.id));
  await expect(answerTo(callId, guest.id)).rejects.toMatchObject({
    code: "call.ai",
    params: { ai: "not_yours", forYou: true, say: expect.stringMatching(/\w/) },
  });
  await expect(handoff(callId, guest.id, "Send me the offers")).rejects.toMatchObject({ name: "ForbiddenError" });
  expect(await answerTo(callId, f.owner.id)).toContain("What is the plan?");
});

test("what a guest asks runs in their own conversation with the agent, which can't read the call's", async () => {
  const { callId, guest, dm, before } = await guestedCall("nina");
  const asked = await handoff(callId, guest.id, "What is the launch date?");
  const own = await theirDm(guest.id);
  expect(asked.channelId).toBe(own.id);
  expect(asked.run.channelId).toBe(own.id);
  expect(asked.brief).toContain("Hello, may I ask about the launch");
  expect(asked.brief).not.toContain("SECRET-SAID");

  /** What a run finds with the agent's own tools for reading back: the transcript, the chat and a search. */
  const reads = async (run: typeof asked.run) => {
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: run.channelId,
      threadRootId: null,
      triggerMessageId: run.triggerMessageId,
    } as unknown as ToolContext;
    const tools = await createContextToolSource(f.context).tools(ctx);
    const use = async (name: string, input: Record<string, unknown>) =>
      JSON.stringify(await tools.find((t) => t.name === name)?.execute(input, ctx));
    return [
      await use("read_call_transcript", { call_id: callId }),
      await use("read_conversation", { channel_id: dm.id }),
      await use("search_context", { query: "offer thousand" }),
    ];
  };
  for (const found of await reads(asked.run)) expect(found).not.toContain("SECRET");
  for (const found of await reads(before.run)) expect(found).toContain("SECRET");

  // Its answer is said in the call, and what it writes for them goes to them.
  await sayRunAnswer(calls, { callId, agentId: f.agent.id, runId: asked.run.id, text: "It launches on Friday." });
  expect(voice.said.at(-1)?.text).toBe("It launches on Friday.");
  await voiceChat(calls, { callId, agentId: f.agent.id, text: "Launch: Friday", speaker: `u:${guest.id}` });
  expect((await messagesIn(own.id)).map((m) => m.body)).toContain("Launch: Friday");
  expect((await messagesIn(dm.id)).map((m) => m.body)).not.toContain("Launch: Friday");
  await voiceChat(calls, { callId, agentId: f.agent.id, text: "For the owner", speaker: `u:${f.owner.id}` });
  await voiceChat(calls, { callId, agentId: f.agent.id, text: "For nobody in particular" });
  expect((await messagesIn(dm.id)).map((m) => m.body)).toEqual(
    expect.arrayContaining(["For the owner", "For nobody in particular"]),
  );
});

test("work a guest asked is found by the call: it can share its screen there and is stopped there", async () => {
  const { callId, guest } = await guestedCall("ravi");
  const asked = await handoff(callId, guest.id, "Open the public site");
  const ctx = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: asked.run.id,
    channelId: asked.channelId,
    triggerMessageId: asked.run.triggerMessageId,
  } as unknown as ToolContext;
  const share = (await createCallVoiceToolSource(calls).tools(ctx)).find((t) => t.name === "share_call_screen");
  expect((await share?.execute({ show: false }, ctx))?.isError).toBeFalsy();
  expect(voice.shared.at(-1)).toMatchObject({ callId, on: false });
  await voiceControl(calls, { callId, agentId: f.agent.id, speaker: `u:${guest.id}`, action: "stop_work" });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, asked.run.id));
  expect(run?.status).toBe("canceled");
});

test("a member's work asked while a guest hears it is told so; asked with nobody there, it isn't", async () => {
  const { callId, before, dm } = await guestedCall("ines");
  expect(before.brief).not.toContain("Someone outside this conversation");
  const asked = await handoff(callId, f.owner.id, "And the launch?");
  expect(asked.channelId).toBe(dm.id);
  expect(asked.brief).toContain(
    "Someone outside this conversation hears the answer. Answer only what was asked, with nothing else from the conversation.",
  );
});

test("work asked before the guest came: its answer is in the chat, and its question too, neither said", async () => {
  const { callId, before, dm } = await guestedCall("otto");
  const say = async (more: Partial<Parameters<typeof sayRunAnswer>[1]>) => {
    const n = voice.said.length;
    await sayRunAnswer(calls, { callId, agentId: f.agent.id, runId: before.run.id, ...more });
    return voice.said.slice(n).map((s) => s.text);
  };
  expect(await say({ text: "SECRET-ANSWER: take the second offer." })).toEqual(["The answer is in the chat."]);
  expect(await say({ status: "waiting_input", text: "SECRET-ANSWER so far" })).toEqual([
    "I left a question in the chat.",
  ]);
  expect(await say({ status: "waiting_approval" })).toEqual(["I left a question in the chat."]);
  // Nothing to end the work with is said, but the voice service hears it ended.
  expect(await say({ status: "canceled" })).toEqual([""]);
  expect(dm.id).toBe(before.channelId);

  // Asked with the guest there, it is said as ever.
  const asked = await handoff(callId, f.owner.id, "And the launch?");
  await sayRunAnswer(calls, { callId, agentId: f.agent.id, runId: asked.run.id, text: "On Friday." });
  expect(voice.said.at(-1)?.text).toBe("On Friday.");
});

test("older work doesn't put the agent's screen up in front of a guest; work asked with them there does", async () => {
  const { callId, before } = await guestedCall("bento");
  const use = (run: { id: string; channelId: string; triggerMessageId: string }) =>
    callScreenInUse(
      voice,
      {
        db: f.db,
        orgId: f.org.id,
        agentId: f.agent.id,
        runId: run.id,
        channelId: run.channelId,
        triggerMessageId: run.triggerMessageId,
      },
      "desktop_click",
    );
  await use(before.run);
  expect(voice.shared).toEqual([]);
  const asked = await handoff(callId, f.owner.id, "And the launch?");
  await use(asked.run);
  expect(voice.shared).toEqual([{ callId, agentId: f.agent.id, on: true }]);
});

test("no step of older work reaches the call while a guest is there, nor the words of anything it waits for", async () => {
  const { callId, before } = await guestedCall("yuri");
  const ctxOf = (run: { id: string; channelId: string; triggerMessageId: string }) =>
    ({
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: run.channelId,
      triggerMessageId: run.triggerMessageId,
    }) as unknown as ToolContext;
  const step = async (run: Parameters<typeof ctxOf>[0]) => {
    told = [];
    await callStep(voice, ctxOf(run), { name: "web_search", scope: "" } as ToolDefinition);
    return told.map((t) => t.now);
  };
  expect(await step(before.run)).toEqual([]);
  const asked = await handoff(callId, f.owner.id, "And the launch?");
  expect((await step(asked.run)).length).toBe(1);

  await f.db.insert(schema.agentQuestions).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: asked.run.id,
    channelId: asked.channelId,
    toolUseId: "ask",
    text: "SECRET-QUESTION?",
    expiresAt: new Date("2099-01-01T00:00:00Z"),
  });
  await f.db.update(schema.agentRuns).set({ status: "waiting_input" }).where(eq(schema.agentRuns.id, asked.run.id));
  told = [];
  await sayRunAnswer(calls, { callId, agentId: f.agent.id, runId: asked.run.id, status: "waiting_input" });
  expect(told.some((t) => (t.now.paused as { text: unknown } | null)?.text === null)).toBe(true);
  expect(JSON.stringify(told)).not.toContain("SECRET-QUESTION");
});

test("the recap's tasks for a guest are made with nobody on them: what was agreed there isn't handed to them", async () => {
  const { callId, guest, dm } = await directCall("ugo");
  await endCall(calls, callId, "empty");
  const task = (text: string, id: string) => ({ text, owner: { kind: "person", id, name: "Someone" }, due: null });
  const recap = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "agent", agentId: f.agent.id, runId: crypto.randomUUID(), hop: 0 },
    body: "Recap",
    meta: {
      callRecap: {
        v: 1,
        callId,
        state: "posted",
        decisions: [],
        participants: [],
        actionItems: [task("Send the offer", guest.id), task("Sign it", f.owner.id)],
      },
    },
  });
  await f.db.update(schema.calls).set({ recapMessageId: recap.id }).where(eq(schema.calls.id, callId));
  const made = await makeRecapTasks(calls, f.owner.id, f.org.id, callId);
  expect(made.actionItems.map((t) => typeof t.taskNumber)).toEqual(["number", "number"]);
  const tasks = await f.db
    .select({ title: schema.issues.title, userId: schema.issueAssignees.assigneeId })
    .from(schema.issues)
    .leftJoin(schema.issueAssignees, eq(schema.issueAssignees.issueId, schema.issues.id))
    .where(eq(schema.issues.channelId, dm.id))
    .orderBy(schema.issues.title);
  expect(tasks).toEqual([
    { title: "Send the offer", userId: null },
    { title: "Sign it", userId: f.owner.id },
  ]);
  // Nor are they told of it.
  const notices = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, guest.id));
  expect(notices).toEqual([]);
});
