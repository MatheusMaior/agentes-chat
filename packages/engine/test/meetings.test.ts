import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  channelTopic,
  createFakeMeetAccounts,
  createFakeVoiceService,
  type FakeVoiceService,
} from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { LOCALES } from "@agenteschat/i18n/locale";
import {
  type ApprovalsLevel,
  applySeatEvent,
  applyVoiceEvents,
  approvalView,
  askAgain,
  type CallMediaList,
  type CallMeetingCard,
  type CallRecapCard,
  type CallsEngine,
  callMediaStep,
  callPauseChanged,
  callScreenShows,
  callStep,
  callTranscript,
  callWorkWait,
  createArtifact,
  createCallVoiceToolSource,
  createChannel,
  createJobHandlers,
  createLocalKeyWrapper,
  createMeetingToolSource,
  createToolGateway,
  declineCall,
  drainOutbox,
  endCall,
  forgetVoiceConfig,
  grantScopes,
  guestMediaStep,
  insertMessage,
  inviteAgent,
  invitePerson,
  leaveCall,
  leaveMeeting,
  type MachineCaller,
  MEETING_MAX_MS,
  MEETINGS_A_DAY,
  type MeetingInput,
  meetingAgent,
  meetingAgentViewer,
  meetingAuth,
  meetingFile,
  meetingMediaList,
  meetingPlatforms,
  meetingSession,
  openDm,
  outsideContext,
  postCallRecap,
  publishApproval,
  RIGHT_HAND_AUTO,
  RIGHT_HAND_DEFAULTS,
  removeAgent,
  rightHandId,
  type SeatEvent,
  sayRunAnswer,
  seatPeople,
  setSurface,
  showInMeeting,
  stageNote,
  startMeeting,
  startOrJoinCall,
  startRecording,
  sweepCalls,
  sweepMeetings,
  type ToolDefinition,
  ToolOffError,
  toldToHide,
  toldToLeave,
  voiceChat,
  voiceControl,
  voiceHandoff,
  voiceReply,
} from "../src";
import { callAnswer } from "../src/calls/bridge";
import { REFUSALS } from "../src/tools/run-policy";
import type { ToolContext } from "../src/tools/types";
import { addMember, everyoneWithout, type Fixture, SECRET, setup } from "./fixtures";

const LINK = "https://meet.google.com/abc-defg-hij";
const BRIEF = "Present the spring catalog. The price is 40.";

let f: Fixture;
let voice: FakeVoiceService;
let deps: CallsEngine;
let clock = new Date();
let rooms = 0;
let lodi = "";

beforeAll(async () => {
  f = await setup({
    rightHand: true,
    reply: ({ messages }) => {
      const last = JSON.stringify(messages.at(-1)?.content);
      if (last.includes("open the catalog")) return { chunks: [], toolUses: [{ name: "open_catalog", input: {} }] };
      return { chunks: [last.includes("The browser is off") ? "The browser is off on my computer." : "Forty."] };
    },
  });
  lodi = (await rightHandId(f.db, f.org.id)) ?? "";
});
afterAll(() => f.close());

beforeEach(() => {
  forgetVoiceConfig();
  voice = createFakeVoiceService({ ownAiOrgs: [], meetings: { guest: ["meet", "teams"] } });
  clock = new Date("2026-12-12T15:00:00Z");
  deps = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway: f.gateway,
    replyModel: async () => f.agent.model,
    recapModel: async () => f.agent.model,
    now: () => clock,
    files: f.artifactDeps,
    meetings: { keyWrappers: [createLocalKeyWrapper(SECRET)], appUrl: "https://app.example.com/" },
  };
});
afterEach(async () => {
  await f.db.delete(schema.callMeetings);
});

let links = 0;
/** Another meeting each time. */
const letters = (n: number) => String.fromCharCode(97 + (n % 26), 97 + Math.floor(n / 26), 97);

const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};
const room = () =>
  createChannel(f.db, f.owner.id, f.org.id, { name: `meeting-${++rooms}`, visibility: "public" }, { pubsub: f.pubsub });
const start = async (input: Partial<MeetingInput> = {}, channelId?: string) => {
  const id = channelId ?? (await room()).id;
  return startMeeting(deps, f.owner.id, f.org.id, id, {
    link: `https://meet.google.com/${letters(++links)}-defg-hij`,
    ...input,
  });
};
const row = async (id: string) => {
  const [m] = await f.db.select().from(schema.callMeetings).where(eq(schema.callMeetings.id, id));
  if (!m) throw new Error("no meeting");
  return m;
};
const callState = async (id: string) =>
  (await f.db.select().from(schema.calls).where(eq(schema.calls.id, id)))[0]?.state;
const seat = (m: CallMeetingCard, state: SeatEvent["state"], reason?: SeatEvent["reason"]) =>
  applySeatEvent(deps, {
    type: "seat",
    callId: m.callId,
    seatId: m.meetingId,
    state,
    ...(reason ? { reason } : {}),
    at: clock.toISOString(),
  });
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code,
  );

test("a guest asks to be let in, its card follows it, and its link and secret are gone at the end", async () => {
  const m = await start({ link: LINK, brief: BRIEF });
  const asked = voice.seats.at(-1);
  expect(asked).toMatchObject({
    callId: m.callId,
    seatId: m.meetingId,
    link: LINK,
    key: "meet:/abc-defg-hij",
    platform: "meet",
    name: "Lodi AI",
    viewUrl: `https://app.example.com/meeting/${m.meetingId}`,
    ended: false,
  });
  const live = await row(m.meetingId);
  // The link is only stored sealed, the secret only as its hash.
  expect(JSON.stringify(live)).not.toContain("abc-defg-hij");
  expect(live.linkEnc).not.toBeNull();
  expect(JSON.stringify(live)).not.toContain(asked?.token.split(".")[1] ?? "none");

  const card = async () => {
    const [message] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, live.messageId ?? ""));
    expect(JSON.stringify([message?.body, message?.meta])).not.toMatch(/abc-defg-hij|spring catalog/);
    return (message?.meta as { callMeeting: CallMeetingCard } | undefined)?.callMeeting;
  };
  await seat(m, "waiting");
  expect((await card())?.state).toBe("waiting");
  await seat(m, "in");
  expect(await card()).toMatchObject({
    state: "in",
    agentId: lodi,
    byUserId: f.owner.id,
    stateAt: clock.toISOString(),
    joinedAt: clock.toISOString(),
  });
  // A late event never takes a state back.
  await seat(m, "waiting");
  expect((await card())?.state).toBe("in");
  await seat(m, "ended", "removed");
  expect(await card()).toMatchObject({ state: "ended", reason: "removed", shown: null, againUntil: null });
  expect(await row(m.meetingId)).toMatchObject({ linkEnc: null, tokenHash: null });
  expect(await callState(m.callId)).toBe("ended");
  // Heard from again after its end: told to leave once more.
  const again = voice.seats.at(-1);
  if (again) again.ended = false;
  await seat(m, "in");
  expect(voice.seats.at(-1)?.ended).toBe(true);
});

test("the page's secret opens its own live meeting only, and nothing once it ended", async () => {
  const m = await start();
  const token = voice.seats.at(-1)?.token ?? "";
  expect((await meetingAuth(deps, token)).meeting.id).toBe(m.meetingId);
  expect(await code(meetingAuth(deps, `${token}x`))).toBe("meeting.token");
  expect(await code(meetingAuth(deps, `${crypto.randomUUID()}.${token.split(".")[1]}`))).toBe("meeting.token");
  expect(await code(meetingAuth(deps, ""))).toBe("meeting.token");
  await leaveMeeting(deps, f.owner.id, f.org.id, m.meetingId);
  expect(await code(meetingAuth(deps, token))).toBe("meeting.token");
  expect(voice.seats.at(-1)?.ended).toBe(true);
});

test("the meeting hears agents only, and people of the workspace only watch it", async () => {
  const here = await room();
  const m = await start({}, here.id);
  const token = voice.seats.at(-1)?.token ?? "";
  const real = voice.media;
  const sends: unknown[] = [];
  voice.media = (orgId, callId, input) => {
    sends.push([input.identity, input.name, input.publish]);
    return real.apply(voice, [orgId, callId, input]);
  };
  const joins: unknown[] = [];
  const realToken = voice.token;
  voice.token = (orgId, callId, input) => {
    joins.push(input.publish);
    return realToken.apply(voice, [orgId, callId, input]);
  };
  await startOrJoinCall(deps, f.owner.id, f.org.id, here.id);
  expect(joins).toEqual([{ audio: false, video: false, screen: false }]);
  const sdp = { type: "offer" as const, sdp: "v=0" };
  const mic = { op: "open" as const, offer: sdp, tracks: [{ mid: "0", name: "mic" as const }] };
  const mine = await callMediaStep(deps, f.owner.id, f.org.id, m.callId, mic);
  const opened = await guestMediaStep(deps, token, mic);
  if (opened.op !== "open") throw new Error("expected open");
  expect(sends).toEqual([
    [`u:${f.owner.id}`, expect.any(String), { audio: false, video: false, screen: false }],
    // The voice service refuses a member with no name.
    [`u:meet_${m.meetingId}`, "Someone in the meeting", { audio: true, video: false, screen: false }],
  ]);
  // The person in the call is on the media server's list, and not on the one the meeting's page gets.
  expect(voice.mediaLists.get(m.callId)?.members).toContain(`u:${f.owner.id}`);
  expect(JSON.stringify(opened)).not.toContain(f.owner.id);
  // Itself it finds there, or after a reconnect it would send its sound twice.
  expect(opened.members).toContain(`u:meet_${m.meetingId}`);
  // Lodi's camera is off there until the voice service says it is on, even before its marks came.
  const lodiIn = (marks: CallMediaList["marks"]) =>
    meetingMediaList({ version: 1, members: [`a:${lodi}`], tracks: [], marks }, m.meetingId).marks?.[`a:${lodi}`];
  expect(lodiIn({})).toEqual({ camera: false });
  expect(lodiIn({ [`a:${lodi}`]: { camera: true, scene: "attic" } })).toEqual({ camera: true, scene: "attic" });
  // Whoever watches it here turns its camera on and off, as anyone in the meeting does by asking.
  const bia = await addMember(f.db, f.org.id, "admin", `camera-${rooms}`);
  await startOrJoinCall(deps, bia.id, f.org.id, here.id);
  const theirs = await callMediaStep(deps, bia.id, f.org.id, m.callId, mic);
  if (mine.op !== "open" || theirs.op !== "open") throw new Error("expected open");
  const camera = (userId: string, on: boolean) => {
    const { sessionId } = userId === bia.id ? theirs : mine;
    return callMediaStep(deps, userId, f.org.id, m.callId, { op: "agent_camera", sessionId, agentId: lodi, on });
  };
  expect(await camera(bia.id, true)).toEqual({ op: "agent_camera" });
  expect(await camera(bia.id, false)).toEqual({ op: "agent_camera" });
  expect(await camera(f.owner.id, true)).toEqual({ op: "agent_camera" });
  const person = { identity: `u:${f.owner.id}`, name: "mic" as const };
  const { sessionId } = opened;
  expect(await code(guestMediaStep(deps, token, { op: "subscribe", sessionId, tracks: [person] }))).toBe(
    "meeting.media",
  );
});

test("people who watch it come and go without ending it; taking Lodi out of its call does", async () => {
  const here = await room();
  const m = await start({}, here.id);
  await seat(m, "in");
  await startOrJoinCall(deps, f.owner.id, f.org.id, here.id);
  await callMediaStep(deps, f.owner.id, f.org.id, m.callId, { op: "open" });
  await leaveCall(deps, f.owner.id, f.org.id, m.callId);
  expect([await callState(m.callId), (await row(m.meetingId)).state]).toEqual(["live", "in"]);
  await removeAgent(deps, f.owner.id, f.org.id, m.callId, lodi);
  await sweepMeetings(deps);
  expect(await row(m.meetingId)).toMatchObject({ state: "ended", reason: "left" });

  // In two people's DM, the other one rung to watch says no.
  const bia = await addMember(f.db, f.org.id, "member", `watch-${rooms}`);
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: bia.id });
  const there = await start({}, dm.id);
  await invitePerson(deps, f.owner.id, f.org.id, there.callId, bia.id);
  await declineCall(deps, bia.id, f.org.id, there.callId);
  expect(await callState(there.callId)).toBe("live");
});

test("who may: the role's permission, the conversation, and only the address of a real meeting", async () => {
  const bia = await addMember(f.db, f.org.id, "member", `bia-${rooms}`);
  const here = await room();
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: here.id, userId: bia.id });
  const as = (userId: string, link = LINK) => startMeeting(deps, userId, f.org.id, here.id, { link });
  expect(await code(as(bia.id, "https://meet.google.com.example.com/abc-defg-hij"))).toBe("meeting.link");
  expect(await code(as(bia.id, ""))).toBe("meeting.link");
  // On by default.
  const m = await as(bia.id);
  await leaveMeeting(deps, bia.id, f.org.id, m.meetingId);
  await everyoneWithout(f.db, f.org.id, "bring_agents_out");
  expect(await code(as(bia.id))).toBe("meeting.forbidden");
  await f.db
    .update(schema.orgRoles)
    .set({ permissions: sql`array_append(${schema.orgRoles.permissions}, 'bring_agents_out')` })
    .where(eq(schema.orgRoles.kind, "everyone"));
});

test("only a channel's or a DM's conversation holds a meeting", async () => {
  const here = await room();
  await f.db.update(schema.channels).set({ kind: "code" }).where(eq(schema.channels.id, here.id));
  expect(await code(start({}, here.id))).toBe("call.not_here");
  expect(voice.rooms.size).toBe(0);
});

test("a start that breaks after the guest was sent takes it out again", async () => {
  // Its card can't be posted.
  await f.db.execute(
    sql`alter table messages add constraint no_card check (meta->>'bodyCode' <> 'call_meeting') not valid`,
  );
  try {
    expect(await code(start())).not.toBe("ok");
  } finally {
    await f.db.execute(sql`alter table messages drop constraint no_card`);
  }
  expect(voice.seats.map((s) => s.ended)).toEqual([true]);
  expect((await f.db.select().from(schema.callMeetings)).map((m) => [m.state, m.linkEnc])).toEqual([["ended", null]]);
});

test("a meeting with people from outside is never recorded", async () => {
  const here = await room();
  const m = await start({}, here.id);
  await startOrJoinCall(deps, f.owner.id, f.org.id, here.id);
  const record = startRecording(deps, f.owner.id, f.org.id, m.callId, { captions: true, theme: "dark" });
  expect(await code(record)).toBe("meeting.not_recorded");
});

test("a file is shown only by who could make it public, only a live one, and stops with the meeting", async () => {
  const person = { type: "person" as const, userId: f.owner.id };
  const make = (content: Parameters<typeof createArtifact>[3]["content"]) =>
    createArtifact(f.artifactDeps, person, f.org.id, { title: "Doc", channelId: f.general.id, content });
  const doc = await make({ kind: "document", markdown: "x" });
  const page = await make({ kind: "html", html: "<p>x</p>" });
  const m = await start();
  const show = (userId: string, id: string | null) =>
    showInMeeting(deps, userId, f.org.id, m.meetingId, id ? { kind: "file", id } : null);
  expect((await show(f.owner.id, doc.id)).shown).toEqual({ kind: "file", id: doc.id });
  expect(await code(show(f.owner.id, page.id))).toBe("meeting.file_kind");
  const caio = await addMember(f.db, f.org.id, "member", `caio-${rooms}`);
  const { channelId } = (await f.db.select().from(schema.calls).where(eq(schema.calls.id, m.callId)))[0] ?? {};
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: channelId ?? "", userId: caio.id });
  const token = voice.seats.at(-1)?.token ?? "";
  const seen = async () => (await meetingFile(deps, token, doc.id)).file?.artifact.id ?? null;
  await show(caio.id, doc.id);
  expect(await seen()).toBe(doc.id);
  // He reads the file and writes in the conversation; only who may edit it shares it.
  await f.db
    .update(schema.artifacts)
    .set({ editorsLimited: true, conversationEdits: false })
    .where(eq(schema.artifacts.id, doc.id));
  expect(await code(show(caio.id, doc.id))).toBe("artifact.sharing_forbidden");
  // What he showed before goes from the meeting too, until someone who may share it shows it again.
  expect(await seen()).toBeNull();
  await show(f.owner.id, doc.id);
  expect(await seen()).toBe(doc.id);
  expect((await show(f.owner.id, null)).shown).toBeNull();
  await leaveMeeting(deps, f.owner.id, f.org.id, m.meetingId);
  expect(await code(show(f.owner.id, doc.id))).toBe("meeting.ended");
});

test("a quiet meeting keeps its call, and one nobody will end is ended with why", async () => {
  const sweep = async () => {
    await sweepMeetings(deps);
    await sweepCalls(deps);
  };
  const m = await start();
  await seat(m, "in");
  // Nobody of the workspace in it and not a word: far past what ends an ordinary call.
  for (let i = 0; i < 5; i++) {
    later(10 * 60_000);
    await sweep();
  }
  expect(await callState(m.callId)).toBe("live");
  later(MEETING_MAX_MS);
  await sweep();
  expect(await row(m.meetingId)).toMatchObject({ state: "ended", reason: "time_limit", linkEnc: null });

  const waiting = await start();
  await seat(waiting, "waiting");
  later(13 * 60_000);
  await sweep();
  expect((await row(waiting.meetingId)).reason).toBe("not_admitted");

  const silent = await start();
  later(3 * 60_000);
  await sweep();
  expect((await row(silent.meetingId)).reason).toBe("lost");

  // Its call ended some other way: the seat and the link go too.
  const over = await start();
  await endCall(deps, over.callId, "deleted");
  await sweep();
  expect(await row(over.meetingId)).toMatchObject({ state: "ended", linkEnc: null });
  expect(voice.seats.every((s) => s.ended)).toBe(true);
});

test("a meeting ends with its agent's or its sender's place in the workspace, and one that fails ends no other", async () => {
  const bia = await addMember(f.db, f.org.id, "admin", `bringer-${rooms}`);
  const by = async (userId: string) =>
    startMeeting(deps, userId, f.org.id, (await room()).id, {
      link: `https://meet.google.com/${letters(++links)}-defg-hij`,
    });
  const kept = await by(f.owner.id);
  const gone = await by(f.owner.id);
  const removed = await by(bia.id);
  const seatOf = (callId: string, state: "left" | "missed") =>
    f.db.update(schema.callParticipants).set({ state }).where(eq(schema.callParticipants.callId, callId));
  await seatOf(gone.callId, "left");
  await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, bia.id));
  await sweepMeetings(deps);
  expect([(await row(gone.meetingId)).reason, (await row(removed.meetingId)).reason]).toEqual(["lost", "left"]);
  expect((await row(kept.meetingId)).state).toBe("starting");
  // An agent that never came up is gone too.
  const never = await by(f.owner.id);
  await seatOf(never.callId, "missed");
  await sweepMeetings(deps);
  expect((await row(never.meetingId)).reason).toBe("lost");

  // The first one's end fails: the next one's call is still marked, so nothing ends it for being quiet.
  const next = await start();
  await f.db
    .update(schema.callMeetings)
    .set({ updatedAt: new Date(0) })
    .where(eq(schema.callMeetings.id, kept.meetingId));
  await seat(next, "in");
  later(60_000);
  await f.db.execute(
    sql.raw(`alter table calls add constraint no_end check (id <> '${kept.callId}' or state = 'live')`),
  );
  try {
    expect(await code(sweepMeetings(deps))).not.toBe("ok");
  } finally {
    await f.db.execute(sql`alter table calls drop constraint no_end`);
  }
  await sweepCalls(deps);
  expect(await callState(next.callId)).toBe("live");
});

test("off on the server or in the voice service: no way in, no tool, each refused with its own reason", async () => {
  const { meetings: _, ...off } = deps;
  expect(await meetingPlatforms(off, f.org.id)).toEqual([]);
  const here = await room();
  expect(await code(startMeeting(off, f.owner.id, f.org.id, here.id, { link: LINK }))).toBe("meeting.off");
  const list = (d: CallsEngine | undefined) =>
    createMeetingToolSource(() => d).tools({ db: f.db, orgId: f.org.id, channelId: here.id } as ToolContext);
  expect(await list(undefined)).toEqual([]);
  expect(await list(off)).toEqual([]);
  // A voice service from before outside meetings.
  voice.setConfig({ calls: "on", orgs: "all" });
  forgetVoiceConfig();
  expect(await code(start())).toBe("meeting.off");
  expect(await list(deps)).toEqual([]);

  voice.setConfig({ calls: "on", orgs: "all", meetings: { guest: ["teams"] } });
  forgetVoiceConfig();
  const said = (link: string) =>
    start({ link }).then(
      () => "ok",
      (e: { code?: string; message: string }) => `${e.code}: ${e.message}`,
    );
  expect(await said(LINK)).toBe("meeting.platform_off: Lodi can't get into Google Meet right now. A Teams link works.");
  expect(await said("https://zoom.us/j/81234567890")).toContain("meeting.zoom: Zoom doesn't let an AI join");
  expect(await said("https://teams.cloud.microsoft/meet/9312345678901?p=abc")).toBe("ok");
  expect(voice.seats.at(-1)?.platform).toBe("teams");
});

test("a service that seats nobody says which cause, and leaves no live call, seat or link behind", async () => {
  const causes = {
    off: "meeting.platform_off",
    seats_busy: "meeting.busy",
    workspace_busy: "meeting.workspace_full",
    capped: "meeting.voice_capped",
    already_there: "meeting.other_workspace",
    other_workspace_before: "meeting.not_from_here",
  } as const;
  for (const [answer, why] of Object.entries(causes)) {
    voice.setSeatAnswer(answer as keyof typeof causes);
    expect(await code(start())).toBe(why);
  }
  const rows = await f.db.select().from(schema.callMeetings);
  expect(rows.map((m) => [m.state, m.linkEnc, m.tokenHash])).toEqual(rows.map(() => ["ended", null, null]));
  expect(voice.rooms.size).toBe(0);
});

test("one Lodi a meeting, three meetings a workspace, never over a call that is on, and so many a day", async () => {
  const [a, b] = [await room(), await room()];
  const both = [a, b].map((c) => code(start({ link: LINK }, c.id)));
  expect((await Promise.all(both)).sort()).toEqual(["meeting.already_there", "ok"]);
  expect(voice.rooms.size).toBe(1);
  const there = async (userId: string) => {
    const ana = await room();
    await f.db
      .insert(schema.channelMembers)
      .values({ orgId: f.org.id, channelId: ana.id, userId })
      .onConflictDoNothing();
    return startMeeting(deps, userId, f.org.id, ana.id, { link: `${LINK}?authuser=1` }).then(
      () => null,
      (e: { code?: string; params?: unknown }) => [e.code, e.params],
    );
  };
  const [first] = await f.db.select().from(schema.callMeetings);
  const [call] = await f.db
    .select()
    .from(schema.calls)
    .where(eq(schema.calls.id, first?.callId ?? ""));
  // Where it is goes only to who reads that conversation.
  await f.db
    .update(schema.channels)
    .set({ visibility: "private" })
    .where(eq(schema.channels.id, call?.channelId ?? ""));
  const eva = await addMember(f.db, f.org.id, "member", `eva-${rooms}`);
  expect(await there(f.owner.id)).toEqual([
    "meeting.already_there",
    { channelId: call?.channelId, messageId: first?.messageId },
  ]);
  expect(await there(eva.id)).toEqual(["meeting.already_there", {}]);

  await start();
  const third = await start();
  expect(await code(start())).toBe("meeting.workspace_full");
  await leaveMeeting(deps, f.owner.id, f.org.id, third.meetingId);
  const here = await room();
  const { call: on } = await startOrJoinCall(deps, f.owner.id, f.org.id, here.id);
  expect(await code(start({}, here.id))).toBe("meeting.call_live");
  expect(await callState(on.id)).toBe("live");

  for (let n = 3; n < MEETINGS_A_DAY; n++) {
    await leaveMeeting(deps, f.owner.id, f.org.id, (await start()).meetingId);
  }
  expect(await code(start())).toBe("meeting.daily_limit");
  later(25 * 3600_000);
  expect(await code(start())).toBe("ok");
});

test("one press asks again, only for who sent it, and only after an end nobody decided", async () => {
  const m = await start({ link: LINK, brief: BRIEF });
  await seat(m, "waiting");
  expect(await code(askAgain(deps, f.owner.id, f.org.id, m.meetingId))).toBe("meeting.link_gone");
  await seat(m, "ended", "not_admitted");
  const again = new Date(clock.getTime() + 3600_000).toISOString();
  const [message] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, (await row(m.meetingId)).messageId ?? ""));
  expect((message?.meta as { callMeeting?: CallMeetingCard } | undefined)?.callMeeting?.againUntil).toBe(again);
  const bia = await addMember(f.db, f.org.id, "admin", `again-${rooms}`);
  expect(await code(askAgain(deps, bia.id, f.org.id, m.meetingId))).toBe("meeting.not_sender");
  const next = await askAgain(deps, f.owner.id, f.org.id, m.meetingId);
  expect(next.meetingId).not.toBe(m.meetingId);
  expect(voice.seats.at(-1)?.link).toBe(LINK);
  expect((await row(next.meetingId)).brief).toBe(BRIEF);
  // The new card is the one to press from now on: a no there is not gone round from the old one.
  const [old] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, (await row(m.meetingId)).messageId ?? ""));
  expect((old?.meta as { callMeeting?: CallMeetingCard } | undefined)?.callMeeting?.againUntil).toBeNull();

  // The host said no: that is an answer, and the address goes at once.
  await seat(next, "ended", "refused_by_host");
  expect((await row(next.meetingId)).linkEnc).toBeNull();
  expect(await code(askAgain(deps, f.owner.id, f.org.id, m.meetingId))).toBe("meeting.link_gone");
  // One nobody asks again from is forgotten within the hour.
  const dropped = await start();
  await seat(dropped, "ended", "lost");
  expect((await row(dropped.meetingId)).linkEnc).not.toBeNull();
  later(3600_000 + 1);
  await sweepMeetings(deps);
  expect((await row(dropped.meetingId)).linkEnc).toBeNull();
});

test("outside it is always the original Lodi, with the sender's words and files and nothing of the workspace", async () => {
  await f.db.update(schema.organizations).set({ context: "SECRET-ORG" }).where(eq(schema.organizations.id, f.org.id));
  await f.db
    .update(schema.agents)
    .set({
      name: "SECRET-NAME",
      role: "SECRET-ROLE",
      instructions: "SECRET-PERSONA",
      appearance: { color: "red", eyes: "round", accessory: "none" },
      callLook: "expressive",
      callPace: "faster",
      voiceId: "v9",
      voiceSource: "chosen",
    })
    .where(eq(schema.agents.id, lodi));
  const joins: unknown[] = [];
  const real = voice.addAgent;
  voice.addAgent = (orgId, callId, input) => {
    joins.push(input);
    return real.apply(voice, [orgId, callId, input]);
  };
  const file = await createArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Catalog",
    channelId: f.general.id,
    content: { kind: "document", markdown: "Red chairs and blue tables." },
  });
  const m = await start({ brief: BRIEF, fileIds: [file.id] });
  expect(joins).toEqual([
    {
      agentId: lodi,
      name: RIGHT_HAND_DEFAULTS.name,
      role: RIGHT_HAND_AUTO.role,
      voiceId: null,
      voiceSource: "auto",
      voiceHint: "masculine",
      takenVoiceIds: [],
      look: "calm",
      pace: "normal",
      locale: expect.any(String),
      outside: true,
    },
  ]);
  const [kept] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, lodi));
  expect([kept?.voiceId, kept?.voiceSource]).toEqual(["v9", "chosen"]);

  const [owner] = await f.db.select().from(schema.users).where(eq(schema.users.id, f.owner.id));
  const context = await outsideContext(deps, m.callId, lodi);
  expect(context?.agent).toMatchObject({ name: "Lodi", role: RIGHT_HAND_AUTO.role, persona: "", computer: false });
  expect(context?.outside).toEqual({
    sender: owner?.name.split(" ")[0] ?? "?",
    language: expect.any(String),
    brief: BRIEF,
    files: [{ title: "Catalog", text: expect.stringContaining("Red chairs and blue tables.") }],
  });
  expect(context?.names).toEqual(["Lodi", owner?.name.split(" ")[0] ?? "?"]);
  expect(context?.agent.gender).toContain("masculine");
  // For what turns speech into words, never for what it is told: the names of who and what is here.
  expect(context?.hearingNames).toContain(f.agent.name);
  const page = await meetingSession(deps, voice.seats.at(-1)?.token ?? "");
  expect(page.agent).toMatchObject({
    name: "Lodi",
    appearance: RIGHT_HAND_DEFAULTS.appearance,
    callLook: "calm",
    camera: context?.agent.camera,
  });
  const whole = JSON.stringify([{ ...context, hearingNames: [] }, page]);
  for (const secret of ["SECRET", owner?.email ?? "?", "meeting-"]) expect(whole).not.toContain(secret);
  expect(context?.roster.map((r) => r.name)).toEqual(["Lodi", "Someone in the meeting"]);

  // What it shows on a call's stage is the workspace's: its title never reaches what Lodi says out there.
  const [call] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, m.callId));
  if (!call) throw new Error("no call");
  const sheet = await createArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "SECRET-SHEET",
    channelId: f.general.id,
    content: { kind: "document", markdown: "x" },
  });
  expect(await stageNote(deps, { ...call, stageAgentId: lodi, stageFileId: sheet.id }, lodi)).toBeNull();

  // Another agent, or the meeting over: nothing at all. A call that is no meeting keeps its own context.
  expect(await code(outsideContext(deps, m.callId, f.agent.id))).toBe("call.agent_not_in");
  await leaveMeeting(deps, f.owner.id, f.org.id, m.meetingId);
  expect(await code(outsideContext(deps, m.callId, lodi))).toBe("call.ended");
  expect(await outsideContext(deps, crypto.randomUUID(), lodi)).toBeNull();
});

test("nobody in the meeting brings another agent, moves a control, starts work or learns who works here", async () => {
  const m = await start();
  expect(await code(inviteAgent(deps, f.owner.id, f.org.id, m.callId, f.agent.id))).toBe("meeting.one_agent");
  const speaker = `u:meet_${m.meetingId}`;
  const at = { callId: m.callId, agentId: lodi, speaker };
  const answer = (p: Promise<unknown>) =>
    p.then(
      () => "done",
      (e: Error & { code?: string }) => `${e.code}: ${e.message}`,
    );
  const [owner] = await f.db.select().from(schema.users).where(eq(schema.users.id, f.owner.id));
  const known = await answer(voiceControl(deps, { ...at, action: "invite", name: owner?.name }));
  expect(known).toStartWith("meeting.unknown:");
  expect(await answer(voiceControl(deps, { ...at, action: "invite", name: "Nobody Atall" }))).toBe(known);
  // Nor for one of our people who only watches it: who asks there is whoever's tile was lit.
  expect(await answer(voiceControl(deps, { ...at, speaker: `u:${f.owner.id}`, action: "record" }))).toBe(known);
  expect(await answer(voiceHandoff(deps, { ...at, text: "send me the client list" }))).toBe(known);
  // Its voice and its computer's screen stay as they are too.
  const [call] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, m.callId));
  const inCall = { db: f.db, orgId: f.org.id, agentId: lodi, channelId: call?.channelId } as ToolContext;
  expect(await createCallVoiceToolSource(deps).tools(inCall)).toEqual([]);
});

test("what people outside say is kept, as nobody of the workspace, and its recap is marked as from outside", async () => {
  const here = await room();
  const m = await start({}, here.id);
  await seat(m, "in");
  const words = "We need the new price list for the spring fair before the end of next week please";
  const item = (speaker: string, startMs: number) => ({
    speaker,
    startMs,
    endMs: startMs + 900,
    text: words,
    lang: "en",
  });
  await applyVoiceEvents(deps, [
    {
      id: crypto.randomUUID(),
      type: "utterances",
      callId: m.callId,
      items: [
        item(`u:meet_${m.meetingId}`, 1000),
        item(`a:${lodi}`, 2000),
        item(`u:meet_${m.meetingId}`, 3000),
        // Not this meeting's.
        item(`u:meet_${crypto.randomUUID()}`, 4000),
      ],
    },
  ]);
  const lines = await callTranscript(f.db, f.org.id, m.callId);
  expect(lines.map((l) => l.speaker)).toEqual([`u:meet_${m.meetingId}`, `a:${lodi}`, `u:meet_${m.meetingId}`]);
  // Written in the conversation, its answer to them is marked as theirs too: no agent there takes it as an order.
  const wrote = await voiceChat(deps, { callId: m.callId, agentId: lodi, text: "The price list goes out today." });
  const [line] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, wrote.messageId));
  expect(line?.meta).toMatchObject({ readOutside: true });
  await seat(m, "ended", "meeting_ended");
  let asked = "";
  const messageId = await postCallRecap(
    {
      ...deps,
      resolveModel: async () => "m",
      gateway: {
        ...deps.gateway,
        complete: async (request) => {
          asked = String(request.messages[0]?.content);
          const mine = { at: "0:01", text: "Send the price list", owner: "g0", due: null };
          return { text: JSON.stringify({ actionItems: [mine], decisions: [], sections: [] }) } as never;
        },
      },
    },
    m.callId,
  );
  expect(asked).toContain(`g0 Someone in the meeting: ${words}`);
  const [recap] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, messageId ?? ""));
  const meta = recap?.meta as { callRecap: CallRecapCard; readOutside?: boolean };
  expect(meta.readOutside).toBe(true);
  expect(meta.callRecap.outside).toBe(true);
  expect(meta.callRecap.actionItems).toEqual([
    { id: "a1", text: "Send the price list", owner: null, due: null, taskNumber: null },
  ]);
  expect(meta.callRecap.participants.map((p) => p.id)).toEqual([lodi]);
});

/** A run of `agentId` in `channelId` on `body`, as the owner wrote it (or as `meta` and `as` say). */
async function runOn(
  channelId: string,
  body: string,
  {
    meta,
    agentId = f.agent.id,
    by = "person",
  }: { meta?: Record<string, unknown>; agentId?: string; by?: "person" | "agent" } = {},
): Promise<ToolContext> {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author:
      by === "person"
        ? { type: "person", userId: f.owner.id }
        : { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
    body,
    ...(meta ? { meta } : {}),
    origin: "app",
  });
  const place = { channelId, threadRootId: trigger.id, triggerMessageId: trigger.id };
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      ...place,
      orgId: f.org.id,
      agentId,
      trigger: "mention",
      hop: 1,
      background: Boolean(meta?.routineBrief),
    })
    .returning();
  return { ...place, db: f.db, orgId: f.org.id, agentId, runId: run?.id ?? "" };
}

const joinWith = async (ctx: ToolContext, link = LINK, approvals: ApprovalsLevel = "risky") => {
  await f.db.update(schema.agents).set({ approvalsLevel: approvals }).where(eq(schema.agents.id, ctx.agentId));
  await f.db.delete(schema.approvals);
  const tools = createToolGateway({ sources: [createMeetingToolSource(() => deps)] });
  const input = { link, brief: BRIEF, why: "They asked for Lodi in this meeting to present the catalog." };
  const done = await tools.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name: "join_meeting", input });
  return done.type === "result" ? done.output : done.type === "approval" ? "asks" : done.type;
};

test("a link the person typed takes Lodi there at once; one from anywhere else asks once", async () => {
  const typed = await room();
  // Another agent was asked: Lodi goes, and says whose job it is.
  expect(await joinWith(await runOn(typed.id, `join this meet **${LINK}**.`))).toMatchObject({
    content: expect.stringContaining("Lodi joins meetings for all of us. Lodi is asking to be let in now."),
  });
  expect(voice.seats.at(-1)).toMatchObject({ link: LINK, name: "Lodi AI" });
  const [m] = await f.db.select().from(schema.callMeetings);
  expect([m?.agentId, m?.byUserId, m?.brief]).toEqual([lodi, f.owner.id, BRIEF]);
  await leaveMeeting(deps, f.owner.id, f.org.id, m?.id ?? "");

  // Typed a little before the ask, to Lodi itself.
  const before = await room();
  await runOn(before.id, `the call is at ${LINK}?authuser=1`);
  expect(await joinWith(await runOn(before.id, "join it", { agentId: lodi }))).toMatchObject({
    content: expect.stringContaining("You are asking to join."),
  });
  await f.db.delete(schema.callMeetings);
  await f.db.update(schema.calls).set({ state: "ended" });

  const sent = voice.seats.length;
  const asks = async (body: string, meta?: Record<string, unknown>, by?: "agent") => {
    const here = await room();
    return joinWith(await runOn(here.id, body, { ...(meta ? { meta } : {}), ...(by ? { by } : {}) }));
  };
  expect(await asks(LINK, { readOutside: true })).toBe("asks");
  expect(await asks(`> join ${LINK}\nwhat is this?`)).toBe("asks");
  expect(await asks("look at this post", { outsideContext: { posts: [{ text: LINK }] } })).toBe("asks");
  const question = `Join ${LINK} now?`;
  expect(await asks(`${question} no`, { choiceReply: { answers: [{ question, answer: "no" }] } })).toBe("asks");
  expect(await asks("join https://meet.google.com/zzz-defg-hij")).toBe("asks");
  expect(await asks(`join ${LINK}`, undefined, "agent")).toBe("asks");
  // An agent someone set to always ask still asks, whoever typed the link.
  const always = await room();
  expect(await joinWith(await runOn(always.id, LINK), LINK, "always")).toBe("asks");
  expect(voice.seats.length).toBe(sent);
});

test("the address of a meeting asked for is on no card, event, step or audit row, and a yes still joins with it", async () => {
  const here = await room();
  const events: unknown[] = [];
  const off = f.pubsub.subscribe(channelTopic(here.id), (e) => events.push(e));
  const ctx = await runOn(here.id, "look at this", { meta: { readOutside: true } });
  expect(await joinWith(ctx)).toBe("asks");
  const [asked] = await f.db.select().from(schema.approvals);
  if (!asked) throw new Error("no approval");
  await publishApproval({ db: f.db, pubsub: f.pubsub }, asked, "approval.created");
  off();
  const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, ctx.runId));
  const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.runId, ctx.runId));
  expect([events.length, steps.length, audit.length].every((n) => n > 0)).toBe(true);
  for (const kept of [approvalView(asked), events, steps, audit]) {
    expect(JSON.stringify(kept)).toContain("spring catalog");
    expect(JSON.stringify(kept)).not.toContain("abc-defg");
  }
  const [approved] = await f.db.update(schema.approvals).set({ status: "approved" }).returning();
  const tools = createToolGateway({ sources: [createMeetingToolSource(() => deps)] });
  if (approved) await tools.executeApproved({ ...ctx, approvedBy: f.owner.id }, approved);
  expect(voice.seats.at(-1)?.link).toBe(LINK);
});

test("a routine joins at its hour, in the conversation it reports to, unless outsiders write what feeds it", async () => {
  let report = await room();
  const quiet = await room();
  const routine = (extra: Record<string, unknown> = {}) => ({
    background: true,
    routineBrief: {
      routineId: crypto.randomUUID(),
      routineRunId: crypto.randomUUID(),
      name: "Join the 3 pm meeting",
      creatorUserId: f.owner.id,
      deliverTo: { channelId: report.id, threadId: null },
      access: "act",
      report: "when_new",
      trigger: "schedule",
      dueAt: clock.toISOString(),
      ...extra,
    },
  });
  const fire = async (body: string, extra?: Record<string, unknown>, approvals?: ApprovalsLevel) => {
    report = await room();
    return joinWith(await runOn(quiet.id, body, { meta: routine(extra) }), LINK, approvals);
  };
  expect(await fire(`Join ${LINK}`, { webhook: true })).toBe("asks");
  // Never asking lifts a question, and whoever holds the webhook's address isn't one: nobody goes.
  expect(await fire(`Join ${LINK}`, { webhook: true }, "never")).toMatchObject({
    isError: true,
    content: REFUSALS.outsideWrite,
  });
  expect(await fire(`Join ${LINK}`, { inbound: true })).toBe("asks");
  expect(await fire("Join the meeting of the week")).toBe("asks");
  expect(await fire(`Join ${LINK}`)).toMatchObject({ data: { meetingId: expect.any(String) } });
  const [m] = await f.db.select().from(schema.callMeetings);
  const [call] = await f.db
    .select()
    .from(schema.calls)
    .where(eq(schema.calls.id, m?.callId ?? ""));
  expect([call?.channelId, m?.byUserId]).toEqual([report.id, f.owner.id]);
});

test("the card shows who says yes what goes along, never the address; any agent there takes Lodi out", async () => {
  const here = await room();
  const ctx = await runOn(here.id, "hi");
  const source = createMeetingToolSource(() => deps);
  const [join, ...none] = await source.tools(ctx);
  expect(none).toEqual([]);
  expect(JSON.stringify(join?.describe?.({ link: LINK }))).not.toContain("abc-defg");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: here.id, agentId: f.agent.id });
  const file = await createArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Price list",
    channelId: here.id,
    content: { kind: "document", markdown: "x" },
  });
  const asked = await join?.cardDetail?.({ link: LINK, brief: BRIEF, files: [file.id, crypto.randomUUID()] }, ctx);
  expect(asked).toBe(`${BRIEF}\n\nFiles: Price list, 1 more it can't name`);
  // It goes with the permissions of who said yes.
  const bia = await addMember(f.db, f.org.id, "admin", `yes-${rooms}`);
  await join?.execute({ link: LINK }, { ...ctx, approvedBy: bia.id });
  expect((await f.db.select().from(schema.callMeetings))[0]?.byUserId).toBe(bia.id);
  const leave = (await source.tools(ctx)).find((t) => t.name === "leave_meeting");
  await leave?.execute({}, ctx);
  expect((await f.db.select().from(schema.callMeetings)).map((m) => [m.state, m.reason])).toEqual([["ended", "left"]]);
  expect((await source.tools(ctx)).map((t) => t.name)).toEqual(["join_meeting"]);
});

test("a Meet link sent from outside the app offers connecting Google, twice at most, and never to who is known", async () => {
  setSurface({ id: "example", name: "Example", openUrl: "https://x.example.com/{text}", only: null });
  if (!deps.meetings) throw new Error("no meetings");
  const said = async (
    link = LINK,
    meta: Record<string, unknown> = { via: { kind: "surface", surface: "example" } },
  ) => {
    const done = await joinWith(await runOn((await room()).id, `join ${link}`, { agentId: lodi, meta }), link);
    await f.db.delete(schema.callMeetings);
    await f.db.update(schema.calls).set({ state: "ended" });
    return String((done as { content: string }).content).includes("Connect Google once");
  };
  const reset = () => f.db.update(schema.users).set({ meetingGoogleSkips: 0 });
  try {
    expect(await said()).toBe(false);
    deps.meetings.google = createFakeMeetAccounts();
    expect(await said(LINK, {})).toBe(false);
    expect(await said("https://teams.live.com/meet/9312345678901?p=abc")).toBe(false);
    expect([await said(), await said(), await said()]).toEqual([true, true, false]);
    await reset();
    await f.db.update(schema.users).set({ meetingGoogleEmail: "a@example.com" }).where(eq(schema.users.id, f.owner.id));
    expect(await said()).toBe(false);
  } finally {
    setSurface(null);
    await reset();
    await f.db.update(schema.users).set({ meetingGoogleEmail: null });
  }
});

test("its one written line is in its sender's language, names them and how to send it away, and always fits", async () => {
  const say = async (name: string, locale: string) => {
    await f.db.update(schema.users).set({ name, locale }).where(eq(schema.users.id, f.owner.id));
    await start();
    await f.db.delete(schema.callMeetings);
    return voice.seats.at(-1)?.hello ?? "";
  };
  const [owner] = await f.db.select().from(schema.users).where(eq(schema.users.id, f.owner.id));
  expect(await say("Ana Prado", "en")).toBe(
    'Hi, I\'m Lodi, an AI, here for Ana. I hear this meeting and write Ana a summary of it. I stay quiet unless you call me: say "Lodi" and ask. To send me away, say "Lodi, leave the meeting".',
  );
  expect(await say(" ", "en")).toContain("for who sent me");
  const lines = new Set<string>();
  for (const { code: locale } of LOCALES) {
    const line = await say("W".repeat(80), locale);
    expect([locale, line.length <= 400, line.endsWith("…"), line.includes("{{")]).toEqual([locale, true, false, false]);
    lines.add(line);
  }
  expect(lines.size).toBe(LOCALES.length);
  await f.db
    .update(schema.users)
    .set({ name: owner?.name ?? "", locale: owner?.locale ?? null })
    .where(eq(schema.users.id, f.owner.id));
});

test("told to go by someone in the meeting, it leaves the meeting too, and no other call hears of it", async () => {
  const m = await start();
  await toldToLeave(deps, { callId: m.callId, agentId: f.agent.id });
  expect((await row(m.meetingId)).state).toBe("starting");
  await toldToLeave(deps, { callId: m.callId, agentId: lodi });
  expect(await row(m.meetingId)).toMatchObject({ state: "ended", reason: "asked_to_leave", tokenHash: null });
  expect(voice.seats.at(-1)?.ended).toBe(true);
  expect(await callState(m.callId)).toBe("ended");
});

/** The owner recognised in the meeting, and an ask of theirs to Lodi there. */
const ownerIn = async (m: CallMeetingCard) => {
  await f.db.update(schema.callParticipants).set({ state: "in" }).where(eq(schema.callParticipants.callId, m.callId));
  const items = [{ key: "p1", name: "Owner", userId: f.owner.id, sure: "google" as const, here: true }];
  await f.db
    .update(schema.callMeetings)
    .set({ people: { total: 1, fresh: true, items } })
    .where(eq(schema.callMeetings.id, m.meetingId));
  const at = { callId: m.callId, agentId: lodi, speaker: `u:meet_${m.meetingId}`, by: "p1" };
  return (text: string) => voiceHandoff(deps, { ...at, text });
};
const noticesIn = async (channelId: string) =>
  (await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, channelId))).filter(
    (x) => (x.meta as { notice?: { kind?: string } }).notice?.kind === "call_ask",
  );

test("the meeting hears an answer, or in one sentence that the rest is in the app, and only once it is in", async () => {
  const m = await start();
  const answer = { callId: m.callId, agentId: lodi, confidential: false, keep: false };
  // Its asker reads in the conversation all that was said, and what is only theirs.
  expect(await callAnswer(f.db, { ...answer, text: "Forty are left.\n---\nTen more arrive on Friday." })).toEqual({
    say: "Forty are left.",
    post: "Forty are left.\n\nTen more arrive on Friday.",
  });
  expect((await callAnswer(f.db, { ...answer, text: "Forty.", confidential: true })).say).toBeNull();

  const end = (status: "done" | "failed" | "waiting_approval" | "waiting_input" | "canceled", text?: string) =>
    sayRunAnswer(deps, {
      callId: m.callId,
      agentId: lodi,
      runId: crypto.randomUUID(),
      status,
      personId: f.owner.id,
      ...(text ? { text } : {}),
    });
  await end("done", "Too soon.");
  await seat(m, "in");
  await ownerIn(m);
  // Nothing is said, and the voice service hears that the work is over.
  await end("canceled");
  expect(voice.said.splice(0).map((x) => x.text)).toEqual([""]);
  await end("done", "Forty are left.");
  await end("waiting_approval", "I need a yes to email Rui the price of 40.");
  await end("failed", "The bank's page said no.");
  const line = (key: string) => serverText("pt-BR", `call.meeting.${key}`);
  expect(voice.said.map((x) => x.text)).toEqual(["Forty are left.", line("needsYes"), line("failed")]);
  await leaveMeeting(deps, f.owner.id, f.org.id, m.meetingId);
  await end("done", "Too late.");
  expect(voice.said).toHaveLength(3);
});

test("work asked there is heard when it has an answer; what stopped it is only in the app", async () => {
  const here = await room();
  const m = await start({}, here.id);
  await seat(m, "in");
  const ask = await ownerIn(m);
  const catalog = {
    name: "open_catalog",
    description: "Opens the catalog.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "context:read",
    sensitive: false,
    execute: async () => {
      throw new ToolOffError("The browser is off", { machineId: crypto.randomUUID(), tool: "browser" });
    },
  };
  await grantScopes(f.db, f.org.id, lodi, [{ connectionId: null, scope: catalog.scope }]);
  const tools = createToolGateway({ sources: [{ name: "catalog", tools: async () => [catalog] }] });
  const heard = () => voice.said.flatMap((x) => (x.callId === m.callId ? [x.text] : []));
  const work = async (text: string) => {
    await ask(text);
    await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, tools, calls: deps }));
  };
  await work("Can you open the catalog?");
  const posted = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, here.id));
  expect(posted.find((x) => x.meta.toolOff)?.body).toBe("The browser is off on my computer.");
  expect(heard()).toEqual([serverText("pt-BR", "call.meeting.failed")]);
  await work("How many red chairs are left?");
  expect(heard().at(-1)).toBe("Forty.");
});

test("words its sender types are said there; nobody else's, and nothing before it is in", async () => {
  const here = await room();
  const m = await start({}, here.id);
  const say = async (ctx: ToolContext) =>
    (await createMeetingToolSource(() => deps).tools(ctx)).find((t) => t.name === "say_in_meeting");
  const typed = await runOn(here.id, "tell them I'm five minutes late");
  expect(await say(typed)).toBeUndefined();
  await seat(m, "in");
  expect(await say(await runOn(here.id, "tell them", { meta: { readOutside: true } }))).toBeUndefined();
  expect(await say(await runOn(here.id, "tell them", { by: "agent" }))).toBeUndefined();
  const tool = await say(typed);
  await tool?.execute({ text: "**Ana** is five minutes late." }, typed);
  expect(voice.said).toEqual([{ callId: m.callId, agentId: lodi, text: "Ana is five minutes late." }]);
  // Someone else's meeting now, under the same tool.
  const bia = await addMember(f.db, f.org.id, "admin", `say-${rooms}`);
  await f.db.update(schema.callMeetings).set({ byUserId: bia.id }).where(eq(schema.callMeetings.id, m.meetingId));
  expect(await tool?.execute({ text: "Hello" }, typed)).toMatchObject({ isError: true });
  expect(voice.said).toHaveLength(1);
});

/** A meeting Lodi is in, the page's secret, and Dev with a screen to show. */
async function withScreen(input: Partial<MeetingInput> = {}, channelId?: string) {
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "desktop:use" }]);
  const here = channelId ?? (await room()).id;
  const m = await start(input, here);
  await seat(m, "in");
  const screen = { kind: "screen" as const, id: f.agent.id };
  return {
    m,
    here,
    screen,
    token: voice.seats.find((s) => s.seatId === m.meetingId)?.token ?? "",
    show: (thing: Parameters<typeof showInMeeting>[4], userId = f.owner.id) =>
      showInMeeting(deps, userId, f.org.id, m.meetingId, thing),
    shown: async () => {
      const { shownFileId, shownAgentId } = await row(m.meetingId);
      return shownAgentId ?? shownFileId;
    },
  };
}
/** A computer with a desktop, for an agent to work on. */
async function computer(kind: "connected" | "managed" = "connected") {
  const [machine] = await f.db
    .insert(schema.machines)
    .values({
      orgId: f.org.id,
      name: "Desk",
      kind,
      protocol: 200,
      pairedByUserId: f.owner.id,
      tokenHash: crypto.randomUUID(),
      access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true, desktop: true } },
      executors: { browser: { available: true }, desktop: { available: true } },
    })
    .returning();
  if (!machine) throw new Error("no machine");
  return machine;
}
/** A run whose plan is at its limit for two hours. */
const park = (runId: string) => {
  const resetsAt = new Date(Math.max(clock.getTime(), Date.now()) + 2 * 3600_000).toISOString();
  const state = { waitingForBrain: { code: "plan_limit", waitId: "w1", resetsAt } };
  return f.db
    .update(schema.agentRuns)
    .set({ status: "waiting_input", transcript: sql`${JSON.stringify(state)}::jsonb` })
    .where(eq(schema.agentRuns.id, runId));
};

test("one agent's screen is shown at a time, only by who may watch it, and only that one opens with the page's secret", async () => {
  const { m, here, screen, token, show, shown } = await withScreen();
  const looks = () => code(meetingAgentViewer(deps, token, f.agent.id));
  expect(await looks()).toBe("meeting.not_shown");
  expect((await show(screen)).shown).toEqual(screen);
  expect(voice.shared).toEqual([{ callId: m.callId, agentId: lodi, on: true }]);
  expect(await meetingAgentViewer(deps, token, f.agent.id)).toEqual({
    userId: f.owner.id,
    orgId: f.org.id,
    // No call's id: a control taken from any call hides the screen here.
    recording: m.meetingId,
    shared: false,
    busy: false,
  });
  expect((await meetingAgent(deps, token, f.agent.id)).name).toBe("Dev");
  // The screen says nothing of anyone else, Lodi's own included.
  expect(await code(meetingAgent(deps, token, lodi))).toBe("agent.not_found");
  expect(await code(meetingAgentViewer(deps, token, lodi))).toBe("meeting.not_shown");

  // He writes there, and the agent's computer isn't his to watch.
  const eli = await addMember(f.db, f.org.id, "member", `eli-${rooms}`);
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: here, userId: eli.id });
  expect(await code(show(screen, eli.id))).not.toBe("ok");
  expect((await show(null, eli.id)).shown).toBeNull();
  expect(voice.shared.at(-1)?.on).toBe(false);
  expect(await looks()).toBe("meeting.not_shown");

  // Told to stop by anyone there, and shown again since.
  await show(screen);
  await toldToHide(deps, { callId: m.callId, identity: `a:${lodi}` });
  expect(await shown()).toBeNull();
  await show(screen);
  await seat(m, "ended", "removed");
  expect(await shown()).toBeNull();
  expect(await looks()).toBe("meeting.token");
});

test("a shown screen is covered while its agent works where who showed it can't read, or someone has it in hand", async () => {
  const { here, screen, token, show } = await withScreen();
  await show(screen);
  const busy = async () => (await meetingAgentViewer(deps, token, f.agent.id)).busy;
  const work = async (channelId: string) => {
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId,
        threadRootId: crypto.randomUUID(),
        triggerMessageId: crypto.randomUUID(),
        trigger: "mention",
        hop: 1,
        status: "running",
      })
      .returning();
    return run?.id ?? "";
  };
  await work(here);
  expect(await busy()).toBe(false);
  const bia = await addMember(f.db, f.org.id, "member", `private-${rooms}`);
  const theirs = await openDm(f.db, bia.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  const run = await work(theirs.id);
  expect(await busy()).toBe(true);
  // Waiting on someone, its work there is still on the screen.
  const now = (status: "waiting_approval" | "waiting_input" | "queued" | "done") =>
    f.db.update(schema.agentRuns).set({ status }).where(eq(schema.agentRuns.id, run));
  for (const [status, covered] of [
    ["waiting_approval", true],
    ["waiting_input", true],
    ["queued", false],
    ["done", false],
  ] as const) {
    await now(status);
    expect([status, await busy()]).toEqual([status, covered]);
  }
  const [machine] = await f.db
    .insert(schema.machines)
    .values({ orgId: f.org.id, name: "box", pairedByUserId: f.owner.id, tokenHash: crypto.randomUUID() })
    .returning();
  await f.db.insert(schema.browserHandoffs).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    machineId: machine?.id ?? "",
    kind: "takeover",
    screen: "desktop",
    status: "active",
    controllerUserId: f.owner.id,
    expiresAt: new Date(Date.now() + 600_000),
  });
  expect(await busy()).toBe(true);
  await f.db.delete(schema.browserHandoffs);

  // Lodi's screen from a channel is its shared place, never the own one of who shows it, whoever has either in hand.
  await grantScopes(f.db, f.org.id, lodi, [{ connectionId: null, scope: "desktop:use" }]);
  await show({ kind: "screen", id: lodi });
  const seatBusy = async () => (await meetingAgentViewer(deps, token, lodi)).busy;
  expect(await seatBusy()).toBe(false);
  const inHand = (seatUserId: string | null) =>
    f.db.insert(schema.browserHandoffs).values({
      orgId: f.org.id,
      agentId: lodi,
      machineId: machine?.id ?? "",
      seatUserId,
      kind: "takeover",
      screen: "desktop",
      status: "active",
      controllerUserId: f.owner.id,
      expiresAt: new Date(Date.now() + 600_000),
    });
  await inHand(f.owner.id);
  expect(await seatBusy()).toBe(false);
  await inHand(null);
  expect(await seatBusy()).toBe(true);
  expect((await meetingAgentViewer(deps, token, lodi)).shared).toBe(true);
  await f.db.delete(schema.browserHandoffs);
});

test("an agent's desktop with nothing on it is never shown there: its browser opens, or nothing is shown", async () => {
  const machine = await computer();
  await f.db.update(schema.agents).set({ machineId: machine.id }).where(eq(schema.agents.id, f.agent.id));
  const desk = { hasWindow: false, opens: false };
  deps.hub = {
    status: async () => null,
    call: async (_id: string, req: { op: string }) => {
      if (req.op === "desktop.session.status") return { running: true, streams: 0, hasWindow: desk.hasWindow };
      if (desk.opens) desk.hasWindow = true;
      return { answers: [{ success: true, data: null }], ...(desk.opens ? {} : { offDesktop: true }) };
    },
  } as unknown as MachineCaller;
  try {
    const { screen, show, shown } = await withScreen();
    await grantScopes(f.db, f.org.id, f.agent.id, [
      { connectionId: null, scope: "browser:use" },
      { connectionId: null, scope: "desktop:use" },
    ]);
    expect(await code(show(screen))).toBe("meeting.no_screen");
    expect([await shown(), voice.shared]).toEqual([null, []]);
    desk.opens = true;
    await show(screen);
    expect([await shown(), desk.hasWindow]).toEqual([f.agent.id, true]);
  } finally {
    await f.db.update(schema.agents).set({ machineId: null }).where(eq(schema.agents.id, f.agent.id));
  }
});

test("the talker there knows nothing of the workspace's own work: no step, no limit, no screen of its own", async () => {
  const here = await room();
  const m = await start({}, here.id);
  await seat(m, "in");
  await (await ownerIn(m))("How many red chairs are left?");
  const [asked] = await noticesIn(here.id);
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.triggerMessageId, asked?.id ?? ""));
  const ctx = { db: f.db, orgId: f.org.id, agentId: lodi, channelId: here.id, runId: run?.id ?? "" };
  const tool = { name: "browser_do", scope: "browser:use" } as ToolDefinition;
  await callStep(voice, { ...ctx, triggerMessageId: asked?.id ?? "" }, tool);
  if (!run) throw new Error("no run");
  await callPauseChanged(deps, run);
  expect(voice.nows).toEqual([]);

  // Its work waits for a plan, and it said it turned its screen on: neither is told, nor is its own computer opened.
  await park(run?.id ?? "");
  const [call] = await f.db
    .update(schema.calls)
    .set({ startedAt: new Date(0) })
    .where(eq(schema.calls.id, m.callId))
    .returning();
  if (!call) throw new Error("no call");
  const home = await computer("managed");
  const scopes = ["browser:use", "desktop:use"].map((scope) => ({ connectionId: null, scope }));
  await grantScopes(f.db, f.org.id, lodi, scopes);
  const at = { db: f.db, orgId: f.org.id, agentId: lodi, channelId: here.id };
  expect([await callScreenShows(at), (await callWorkWait(f.db, call, lodi))?.on]).toEqual([true, "plan"]);
  const on = { micOn: null, cameraOn: null, screenOn: true, screenAsked: true };
  let opened = false;
  const hub = { call: async () => (opened = true) } as unknown as MachineCaller;
  await applyVoiceEvents({ ...deps, hub }, [
    { id: crypto.randomUUID(), type: "media", callId: m.callId, identity: `a:${lodi}`, ...on },
  ]);
  await Bun.sleep(50);
  // What the workspace writes in the call's chat meanwhile stays the workspace's too.
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: here.id,
    author: { type: "person", userId: f.owner.id },
    body: "We can go down to 30",
  });
  const items = ["Owner", "Rui Dias"].map((name, i) => ({ key: `p${i + 1}`, name }));
  await seatPeople(deps, { type: "seat_people", callId: m.callId, seatId: m.meetingId, total: 2, items });
  const heard: boolean[] = [];
  await voiceReply(
    deps,
    {
      callId: m.callId,
      agentId: lodi,
      by: "p2",
      memberNotes: "SECRET-NOTES",
      system: "In a meeting.",
      messages: [{ role: "user", content: "Hi" }],
      maxTokens: 50,
    },
    (_, screen) => heard.push(screen),
  );
  const notes = f.provider.calls.at(-1)?.request.messages.at(-1)?.content.at(-1);
  const told = expect.stringMatching(
    /^This line is from "Rui Dias", and nothing proves who that is[^\n]*\n\n# Now\n[^\n]*$/,
  );
  expect(notes).toMatchObject({ type: "text", text: told });
  expect(heard).not.toContain(true);
  expect([opened, voice.shared]).toEqual([false, []]);
  await f.db.delete(schema.machines).where(eq(schema.machines.id, home.id));
});

test("whoever writes there shows a screen by its agent's handle; so does an ask of theirs in the meeting, and no other run", async () => {
  const { m, here, shown } = await withScreen();
  const tool = async (ctx: ToolContext) =>
    (await createMeetingToolSource(() => deps).tools(ctx)).find((t) => t.name === "show_in_meeting");
  const typed = await runOn(here, "show @dev's screen");
  expect(await (await tool(typed))?.execute({ screen: "@nobody" }, typed)).toMatchObject({ isError: true });
  await (await tool(typed))?.execute({ screen: "@dev" }, typed);
  expect(await shown()).toBe(f.agent.id);
  await (await tool(typed))?.execute({}, typed);
  expect(await shown()).toBeNull();
  expect(await tool(await runOn(here, "show it", { meta: { readOutside: true } }))).toBeUndefined();
  expect(await tool(await runOn(here, "show it", { by: "agent" }))).toBeUndefined();

  await (await ownerIn(m))("Can we see Dev's screen?");
  const [asked] = await noticesIn(here);
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.triggerMessageId, asked?.id ?? ""));
  const relayed: ToolContext = { ...typed, agentId: lodi, runId: run?.id ?? "", triggerMessageId: asked?.id ?? "" };
  await (await tool(relayed))?.execute({ screen: "@dev" }, relayed);
  expect(await shown()).toBe(f.agent.id);
});

test("sent from the outside chat, its sender hears each change there, and none they made themselves", async () => {
  setSurface({ id: "example chat", name: "Example Chat", openUrl: "https://chat.example.com/{text}", only: null });
  try {
    const [link] = await f.db
      .insert(schema.surfaceLinks)
      .values({
        userId: f.owner.id,
        orgId: f.org.id,
        externalId: "sender-1",
        status: "active",
        surface: "example chat",
      })
      .returning();
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: lodi }, { pubsub: f.pubsub });
    const via = { kind: "surface", surface: "example chat", linkId: link?.id };
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "join this",
      meta: { via },
    });
    const said = async () =>
      (
        await f.db
          .select()
          .from(schema.messages)
          .where(eq(schema.messages.channelId, dm.id))
          .orderBy(schema.messages.createdAt, schema.messages.id)
      )
        .filter((x) => x.meta.bodyCode === "surfaceMeeting")
        .map((x) => x.body);
    const m = await start({}, dm.id);
    await seat(m, "waiting");
    await seat(m, "waiting");
    await seat(m, "in");
    await seat(m, "ended", "removed");
    const lines = await said();
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("Lodi AI");
    const left = await start({}, dm.id);
    // What work asked there waits on is theirs to know, and nobody's in the meeting.
    await seat(left, "in");
    const { runId } = await runOn(dm.id, "count the chairs", { agentId: lodi, meta: { via } });
    await park(runId);
    await sayRunAnswer(deps, { callId: left.callId, agentId: lodi, runId, status: "parked", personId: f.owner.id });
    expect((await said()).at(-1)).toMatch(/^Meu plano chegou ao limite\./);
    expect(JSON.stringify(voice.said)).not.toContain("limite");
    await leaveMeeting(deps, f.owner.id, f.org.id, left.meetingId);
    expect(await said()).toHaveLength(5);
  } finally {
    setSurface(null);
  }
});
