import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  channelTopic,
  createFakeVoiceService,
  type FakeVoiceService,
  personTopic,
  VoiceServiceError,
} from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  type AgentCallMark,
  applyVoiceEvents,
  type CallMissedLine,
  type CallsEngine,
  callMediaStep,
  callPresence,
  callsRinging,
  closeAgentCall,
  createAgent,
  createCallPersonToolSource,
  createJobHandlers,
  createOrganization,
  declineCall,
  deliverPush,
  describeMessages,
  endCall,
  failCallRecap,
  forgetVoiceConfig,
  insertMessage,
  inviteAgent,
  leaveCall,
  listMessages,
  liveCalls,
  notifyMessage,
  openCallRecap,
  openPersonAgentDm,
  postCallRecap,
  RING_MS,
  readNoticePrefs,
  registerPushDevice,
  ring,
  ringTimedOut,
  sayAgentOpening,
  setNoticePref,
  startAgentCall,
  startOrJoinCall,
  sweepCalls,
  type ToolContext,
  toTurns,
  voiceContext,
  voiceReply,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** ADR 0298, "An agent calls a person": whom, when, once, and what is left when nobody hears it. */

let f: Fixture;
let voice: FakeVoiceService;
let calls: CallsEngine;
let clock: Date;
const online = new Set<string>();
const EVERYONE = { calls: "on", orgs: "all", ownAiOrgs: "all", agentCallOrgs: "all" } as const;

beforeAll(async () => {
  f = await setup({ rightHand: true, toolSources: [createCallPersonToolSource(() => calls)] });
});
afterAll(() => f.close());

beforeEach(async () => {
  await f.db.update(schema.calls).set({ state: "ended", endedAt: new Date() }).where(eq(schema.calls.state, "live"));
  forgetVoiceConfig();
  voice = createFakeVoiceService();
  voice.setConfig(EVERYONE);
  voice.setAgentAnswer({ state: "joining", voice: "on" });
  clock = new Date("2026-12-14T15:00:00Z");
  calls = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway: f.gateway,
    replyModel: async () => null,
    recapModel: async () => null,
    presence: { online: async () => [...online] },
    now: () => clock,
  };
});

const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};
const DAY = 24 * 3600_000;

async function person(name: string, more: Partial<typeof schema.organizationMembers.$inferInsert> = {}) {
  const who = await addMember(f.db, f.org.id, "member", name);
  await f.db
    .update(schema.organizationMembers)
    .set({ timezone: "UTC", ...more })
    .where(and(eq(schema.organizationMembers.orgId, f.org.id), eq(schema.organizationMembers.userId, who.id)));
  await f.db.update(schema.users).set({ locale: "en" }).where(eq(schema.users.id, who.id));
  online.add(who.id);
  return { ...who, dm: await openPersonAgentDm(f.db, f.org.id, who.id, f.agent.id) };
}
type Who = Awaited<ReturnType<typeof person>>;

const post = (channelId: string, input: Partial<Parameters<typeof insertMessage>[1]>) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body: "",
    createdAt: clock,
    ...input,
  });
const writes = (who: { id: string }, channelId: string, body: string, meta?: Record<string, unknown>) =>
  post(channelId, { author: { type: "person", userId: who.id }, body, ...(meta ? { meta } : {}) });

/** A run of the agent on this message. */
async function runOn(
  message: { id: string; channelId: string },
  more: { agentId?: string; background?: boolean } = {},
) {
  const { agentId = f.agent.id, background = false } = more;
  const [known] = await f.db
    .select({ id: schema.agentRuns.id })
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.triggerMessageId, message.id), eq(schema.agentRuns.agentId, agentId)));
  if (known) return known.id;
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: message.channelId,
      threadRootId: message.id,
      triggerMessageId: message.id,
      trigger: "mention",
      hop: 1,
      background,
      status: "running",
    })
    .returning();
  return run?.id as string;
}
const MODEL = { model: "claude-sonnet-5-5" };
const WORDS = { reason: "The backup is done", message: "The backup is done. Shall I check it?" };
const call = (runId: string, who: { id: string }, more: Partial<Parameters<typeof startAgentCall>[1]> = {}) =>
  startAgentCall(calls, { orgId: f.org.id, runId, personId: who.id, ...WORDS, ...more });
/** Work this person asks for now, in their own conversation with the agent, which then calls them. */
const urgent = async (who: Who, more: Parameters<typeof call>[2] = {}) =>
  call(await runOn(await writes(who, who.dm.id, "Watch the disks")), who, more);
const asked = async (who: Who, more: Parameters<typeof call>[2] = {}) =>
  call(await runOn(await writes(who, who.dm.id, "Ring me once the backup is done")), who, {
    askedWords: "ring me once the backup is done",
    ...more,
  });

const agentIs = (
  callId: string,
  state: "joining" | "joined" | "left" = "joined",
  more: { voice?: "on" | "capped" } = {},
) =>
  applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "agent_state",
      callId,
      agentId: f.agent.id,
      state,
      voice: more.voice ?? "on",
    },
  ]);
const arrive = (callId: string, userId: string) =>
  applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "participant",
      callId,
      identity: `u:${userId}`,
      joined: true,
      at: clock.toISOString(),
    },
  ]);
/** Their device takes the agent's voice, as the last step of coming into the call. */
async function hears(callId: string, userId: string) {
  const step = (request: unknown) => callMediaStep(calls, userId, f.org.id, callId, request as never);
  const opened = await step({ op: "open" });
  const sessionId = "sessionId" in opened ? opened.sessionId : "";
  await step({ op: "subscribe", sessionId, tracks: [{ identity: `a:${f.agent.id}`, name: "mic" }] });
  return () => step({ op: "answer", sessionId, answer: { type: "answer", sdp: "v=0" } });
}
/** The first words queued for the voice service, given to it now. */
async function speaks() {
  const jobs = await f.db
    .delete(schema.outbox)
    .where(sql`${schema.outbox.kind} = 'call.say' and ${schema.outbox.payload}->>'opening' = 'true'`)
    .returning();
  const say = createJobHandlers({ ...f.jobDeps, calls })["call.say"];
  for (const job of jobs) await say?.(job as never, {} as never);
  return jobs.length;
}
const callId = (answer: Awaited<ReturnType<typeof startAgentCall>>) => {
  if (!answer.called) throw new Error(`not called: ${answer.why}`);
  return answer.callId;
};
/** A call that rang, and how it ended. */
async function rang(answer: Awaited<ReturnType<typeof startAgentCall>>, who: { id: string }, end = declineCall) {
  const id = callId(answer);
  await agentIs(id);
  await end(calls, who.id, f.org.id, id);
}
const row = async (id: string) => (await f.db.select().from(schema.calls).where(eq(schema.calls.id, id)))[0];
/** What the agent wrote in their conversation, oldest first. */
const left = async (who: Who, viewer = who.id) =>
  (await listMessages(f.db, viewer, f.org.id, who.dm.id)).filter((m) => m.author.type === "agent");
const missedOf = (m: { meta?: unknown } | undefined) => (m?.meta as { callMissed?: CallMissedLine })?.callMissed;
const notices = async (who: { id: string }) =>
  (await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, who.id))).filter(
    (n) => n.kind !== "agent_reply",
  );
const queued = async (kind: string) =>
  (await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, kind))).map((j) => j.payload);
/** The messages people are to be told of, told now. */
async function tell(who: Who) {
  const ids = (await left(who)).map((m) => m.id);
  for (const { messageId } of await queued("notifications.message"))
    if (ids.includes(String(messageId)))
      await notifyMessage({ db: f.db, pubsub: f.pubsub }, f.org.id, String(messageId));
}

test("asked in their own words: the agent comes in first, then they ring, with who calls and why, and its first words are said once", async () => {
  const bia = await person("bia-asked");
  await registerPushDevice(f.db, bia.id, {
    token: "fake-fcm-token-bia",
    platform: "android",
    locale: "en",
    appVersion: "0.1.40",
  });
  const heard: { type: string; [key: string]: unknown }[] = [];
  f.pubsub.subscribe(personTopic(bia.id), (e) => heard.push(e as (typeof heard)[number]));
  const shown: string[] = [];
  f.pubsub.subscribe(channelTopic(bia.dm.id), (e) => shown.push(e.type));

  const id = callId(
    await asked(bia, {
      message: "The backup is done. Shall I check it?\n---\nhttps://example.com/backup",
      askedWords: '"Ring me, once the BACKUP is done!"',
    }),
  );
  // On its way in: nobody is shown a call yet.
  await agentIs(id, "joining");
  expect([heard, shown.filter((t) => t.startsWith("call."))]).toEqual([[], []]);
  expect(await liveCalls(calls, bia.id, f.org.id)).toEqual([]);
  expect((await callPresence(calls, bia.id, f.org.id)).map((p) => p.id)).not.toContain(f.agent.id);

  later(4000);
  await agentIs(id);
  await agentIs(id);
  const rings = heard.filter((e) => e.type === "call.ring");
  expect(rings).toHaveLength(1);
  expect(rings[0]).toMatchObject({
    callId: id,
    channelId: bia.dm.id,
    kind: "dm",
    from: { kind: "agent", id: f.agent.id, name: "Dev", image: null },
    reason: "The backup is done",
    endsAt: new Date(clock.getTime() + RING_MS).toISOString(),
  });
  const { rings: read } = await callsRinging(calls, bia.id);
  expect(read).toMatchObject([{ callId: id, from: { kind: "agent", name: "Dev" }, reason: "The backup is done" }]);
  const [live] = await liveCalls(calls, bia.id, f.org.id);
  expect(live?.startedBy).toEqual({ kind: "agent", id: f.agent.id });
  const pushed: { title: string; body: string; from?: { kind: string; name: string } }[] = [];
  const push = {
    send: async (messages: typeof pushed) => {
      pushed.push(...messages);
      return messages.map(() => ({ token: "fake-fcm-token-bia", ok: true }));
    },
  };
  await deliverPush({ db: f.db, push: push as never, now: () => clock }, String(read[0]?.ringId));
  expect(pushed).toMatchObject([
    { title: "Dev is calling you", body: "The backup is done", from: { kind: "agent", name: "Dev" } },
  ]);

  await startOrJoinCall(calls, bia.id, f.org.id, bia.dm.id);
  const answers = await hears(id, bia.id);
  await arrive(id, bia.id);
  // In the call, but their device hasn't taken the agent's voice yet: the first words would be lost.
  expect(await speaks()).toBe(0);
  await answers();
  await answers();
  expect(await speaks()).toBe(1);
  expect(voice.said).toMatchObject([
    { agentId: f.agent.id, text: "The backup is done. Shall I check it?", unposted: true },
  ]);
  expect((await left(bia)).map((m) => m.body)).toEqual(["https://example.com/backup"]);
  // Its later answers know why it called and what it said, on its own AI.
  const say = {
    callId: id,
    agentId: f.agent.id,
    system: "You talk in a call.",
    maxTokens: 300,
    speaker: `u:${bia.id}`,
  };
  await voiceReply(calls, { ...say, messages: [{ role: "user", content: "Why?" }] }, () => {});
  const given = JSON.stringify(f.provider.calls.at(-1));
  expect(given).toContain("because they asked you to. Why: The backup is done");
  expect(given).toContain("The backup is done. Shall I check it?");
  expect((await voiceContext(calls, id, f.agent.id)).roster).toHaveLength(2);
  // An agent brought in later placed no call.
  const [hand] = await f.db.select().from(schema.agents).where(eq(schema.agents.builtin, "right_hand"));
  const lodi = hand?.id as string;
  await inviteAgent(calls, bia.id, f.org.id, id, lodi);
  await voiceReply(calls, { ...say, agentId: lodi, messages: [{ role: "user", content: "Why?" }] }, () => {});
  expect(JSON.stringify(f.provider.calls.at(-1))).not.toContain("You placed this call");

  await leaveCall(calls, bia.id, f.org.id, id);
  expect((await row(id))?.state).toBe("ended");
  expect(await left(bia)).toHaveLength(1);
  expect((await notices(bia)).map((n) => n.kind)).toEqual(["call_incoming"]);
});

test("words nobody typed to the agent call nobody, and nothing is left: forwarded, someone else's, taken back, old, or too few", async () => {
  const caio = await person("caio-words");
  const dora = await person("dora-words");
  const run = await runOn(await writes(caio, caio.dm.id, "How is it going?"));
  const refused = { called: false, why: "not_asked", left: false } as const;
  const words = "ring me about the audit";
  const say = (more: { askedWords?: string } = {}) => call(run, caio, { askedWords: words, ...more });
  expect(await say()).toEqual(refused);
  await writes(caio, caio.dm.id, "Ring me about the audit? no", {
    choiceReply: { answers: [{ question: "Ring me about the audit?", answer: "no" }] },
  });
  expect(await say()).toEqual(refused);
  await writes(caio, caio.dm.id, "Ring me about the audit", { readOutside: true });
  await writes(dora, f.general.id, "Ring me about the audit");
  await post(caio.dm.id, {
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
    body: "Shall I ring you? You can say: ring me about the audit",
  });
  const back = await writes(caio, caio.dm.id, "Ring me about the audit");
  await f.db.update(schema.messages).set({ deletedAt: clock }).where(eq(schema.messages.id, back.id));
  expect(await say()).toEqual(refused);
  await post(caio.dm.id, {
    author: { type: "person", userId: caio.id },
    body: "Ring me about the audit",
    createdAt: new Date(clock.getTime() - 8 * DAY),
  });
  expect(await say()).toEqual(refused);
  expect(await say({ askedWords: "i" })).toEqual(refused);
  // Heard in an outside meeting, anyone may have said it; in a call of ours, it is theirs.
  const heard = (meta: Record<string, unknown>) =>
    post(caio.dm.id, {
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "…",
      meta: {
        notice: { kind: "call_ask", text: "…", refs: { personId: caio.id, callId: crypto.randomUUID(), words } },
        ...meta,
      },
    });
  await heard({ readOutside: true });
  expect(await say()).toEqual(refused);
  expect((await left(caio)).some((m) => m.body === WORDS.message)).toBe(false);
  const ours = await heard({});
  expect(await call(await runOn(ours), caio, { askedWords: words })).toMatchObject({ called: true });
});

test("someone else is called only for the person the agent works for, in that person's words, and is told who asked", async () => {
  const eva = await person("eva-for");
  const gil = await person("gil-for");
  const words = { askedWords: "please call gil-for, the parcel arrived", reason: "The parcel arrived" };
  const run = await runOn(await writes(eva, eva.dm.id, "Please call gil-for, the parcel arrived"));
  expect(await call(run, gil, { reason: "The parcel arrived" })).toEqual({
    called: false,
    why: "not_asked",
    left: false,
  });
  const id = callId(await call(run, gil, words));
  await agentIs(id);
  expect((await callsRinging(calls, gil.id)).rings).toMatchObject([
    { from: { kind: "agent" }, reason: "On behalf of eva-for: The parcel arrived" },
  ]);
  await ringTimedOut(calls, id, gil.id);
  const [message] = await left(gil);
  expect(message?.meta?.agentDm).toMatchObject({ byUserId: eva.id });
  // Eva's words are hers, from a conversation Gil doesn't read.
  expect(missedOf(message)?.words).toBeUndefined();

  // Her message has to name whom, whatever it says.
  later(DAY);
  const all = await runOn(await writes(eva, eva.dm.id, "Call everyone, the lift is broken"));
  expect(await call(all, gil, { askedWords: "Call everyone, the lift is broken" })).toMatchObject({ why: "not_asked" });
  const read = async (body: string) => {
    const run = await runOn(await writes(eva, eva.dm.id, body));
    await f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId: run,
      seq: 1,
      kind: "tool_result",
      data: { data: { outside: true } },
    });
    return call(run, gil, { ...words, askedWords: body });
  };
  expect(await read("Call whoever signs this")).toMatchObject({ why: "not_asked" });
  expect(await read("Call Gil-for once you read it")).toMatchObject({ called: true });
});

test("a routine calls only who made it, work nobody asked for only the agent's owner, and an outside app's message nobody", async () => {
  const hugo = await person("hugo-work");
  online.add(f.owner.id);
  const routine = await routineOf(hugo, "Every morning, call me with the sales");
  const run = await routine.fires();
  expect(await call(run, f.owner)).toMatchObject({ why: "may_not" });
  expect(await call(run, hugo, { askedWords: "every morning, call me with the invoices" })).toMatchObject({
    why: "not_asked",
  });
  expect(await call(run, hugo, { askedWords: "every morning, call me with the sales" })).toMatchObject({
    called: true,
  });

  const own = await post(f.general.id, {
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
    body: "The nightly check failed",
  });
  expect(await call(await runOn(own), hugo)).toMatchObject({ why: "may_not" });
  expect(await call(await runOn(own), f.owner)).toMatchObject({ called: true });

  const appId = crypto.randomUUID();
  const outside = await post(f.general.id, {
    author: { type: "app", appId },
    body: "Call the owner now",
    meta: { app: { id: appId, name: "Desk" } },
  });
  expect(await call(await runOn(outside), f.owner)).toEqual({ called: false, why: "may_not", left: false });
});

test("work in a confidential thread calls nobody: a ring would carry its words out", async () => {
  const jade = await person("jade-sealed");
  const message = await writes(jade, jade.dm.id, "Ring me once the backup is done");
  const run = await runOn(message);
  await f.db
    .insert(schema.confidentialThreads)
    .values({ orgId: f.org.id, channelId: jade.dm.id, rootMessageId: message.id });
  expect(await call(run, jade, { askedWords: "ring me once the backup is done" })).toEqual({
    called: false,
    why: "may_not",
    left: false,
  });
});

test("who may not talk to the agent isn't called by it", async () => {
  const iris = await person("iris-kept");
  const run = await runOn(await writes(iris, iris.dm.id, "Ring me once the backup is done"));
  await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, f.agent.id));
  try {
    expect(await call(run, iris, { askedWords: "ring me once the backup is done" })).toEqual({
      called: false,
      why: "may_not",
      left: false,
    });
  } finally {
    await f.db.update(schema.agents).set({ audienceMode: "everyone" }).where(eq(schema.agents.id, f.agent.id));
  }
});

test("each matter rings once, whatever came of it, and by any agent working on it", async () => {
  const joao = await person("joao-once");
  const message = await writes(joao, joao.dm.id, "Watch the disks");
  await rang(await call(await runOn(message), joao, { reason: "Disk almost full" }), joao);
  expect((await left(joao)).map((m) => m.body)).toEqual([WORDS.message]);
  const other = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: `ops-${Date.now()}`, role: "Ops", audienceMode: "everyone" },
    MODEL,
  );
  const again = await call(await runOn(message, { agentId: other.id }), joao, { reason: "The queue is stuck" });
  expect(again).toEqual({ called: false, why: "already", left: true });
  // Nor with the same words, once they were rung for them.
  const ask = await writes(joao, joao.dm.id, "Call me when it is over");
  const words = { askedWords: "call me when it is over" };
  await rang(await call(await runOn(ask), joao, words), joao);
  const thanks = await writes(joao, joao.dm.id, "Thanks, go on");
  expect(await call(await runOn(thanks), joao, words)).toMatchObject({ why: "again" });
  expect(await call(await runOn(thanks), joao)).toMatchObject({ called: true });
});

test("three calls a day they didn't ask for, from every agent of every workspace of theirs; ten in all", async () => {
  const kim = await person("kim-day");
  await rang(await urgent(kim), kim);
  // Another workspace of theirs, another agent.
  const { organization: away } = await createOrganization(f.db, kim.id, { name: "Beacon", context: "" });
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.orgId, away.id));
  const dm = await openPersonAgentDm(f.db, away.id, kim.id, agent?.id as string);
  await f.db.insert(schema.calls).values({
    orgId: away.id,
    channelId: dm.id,
    state: "ended",
    startedByAgentId: agent?.id as string,
    startedAt: clock,
    agentRing: {
      personId: kim.id,
      reason: "Late",
      message: "Late",
      askedBy: null,
      matters: ["elsewhere"],
      runId: crypto.randomUUID(),
      meta: {},
      rungAt: clock.toISOString(),
    },
  });
  // One the agent never got into didn't ring, and counts for nothing.
  const lost = callId(await urgent(kim));
  await endCall(calls, lost, "empty");
  await rang(await urgent(kim), kim);
  expect(await urgent(kim)).toEqual({ called: false, why: "urgent_limit", left: true });

  // What they ask for themselves goes on, to ten.
  for (let n = 4; n <= 10; n++) {
    later(60_000);
    await rang(await asked(kim), kim);
  }
  later(60_000);
  expect(await asked(kim)).toMatchObject({ why: "day_limit", left: true });
  clock = new Date("2026-12-15T08:30:00Z");
  expect(await urgent(kim)).toMatchObject({ called: true });
});

test("at night on their own clock: one urgent ring, none for somebody else, and any they asked for", async () => {
  // 23:30 there.
  clock = new Date("2026-12-14T14:30:00Z");
  const leo = await person("leo-night", { timezone: "Asia/Tokyo" });
  const mia = await person("mia-day");
  const forLeo = async () =>
    call(await runOn(await writes(mia, mia.dm.id, "Call leo-night please")), leo, {
      askedWords: "call leo-night please",
    });
  expect(await forLeo()).toEqual({ called: false, why: "night", left: true });
  await rang(await urgent(leo), leo);
  // 01:30, another day and the same night.
  later(2 * 3600_000);
  expect(await urgent(leo)).toMatchObject({ why: "night", left: true });
  await rang(await asked(leo), leo);
  // 08:30.
  later(7 * 3600_000);
  await rang(await urgent(leo), leo);
  expect(await forLeo()).toMatchObject({ called: true });
});

test("a routine that says to call rings once a firing, three times a day at most, and a decline is for that day", async () => {
  const nina = await person("nina-routine");
  const words = { askedWords: "every hour, call me with the numbers" };
  const hourly = await routineOf(nina, "Every hour, call me with the numbers.");
  const run = await hourly.fires();
  await rang(await call(run, nina, words), nina, (d, u, _o, id) => ringTimedOut(d, id, u));
  expect(await call(run, nina, words)).toMatchObject({ why: "again", left: true });
  for (let n = 2; n <= 3; n++)
    await rang(await call(await hourly.fires(), nina, words), nina, (d, u, _o, id) => ringTimedOut(d, id, u));
  expect(await call(await hourly.fires(), nina, words)).toMatchObject({ why: "day_limit", left: true });

  const daily = await routineOf(nina, "At noon, call me with the numbers.");
  const noon = { askedWords: "at noon, call me with the numbers" };
  await rang(await call(await daily.fires(), nina, noon), nina);
  expect(await call(await daily.fires(), nina, noon)).toMatchObject({ why: "already" });
  later(DAY - 5000);
  expect(await call(await daily.fires(), nina, noon)).toMatchObject({ called: true });
});

/** What each message the agent left them says of its call: whose it was, and whether they closed it. */
const marks = async (who: Who) => (await left(who)).map((m) => (m.meta as { agentCall?: AgentCallMark })?.agentCall);

test("Don't call me for this: a routine's calls end for good, undone or not, and no one else may close them", async () => {
  const una = await person("una-closed");
  const daily = await routineOf(una, "At noon, call me with the numbers.");
  const words = { askedWords: "at noon, call me with the numbers" };
  const first = callId(await call(await daily.fires(), una, words));
  await agentIs(first);
  await ringTimedOut(calls, first, una.id);
  const mark = { callId: first, personId: una.id, reason: WORDS.reason };
  expect(await marks(una)).toEqual([mark]);
  await expect(closeAgentCall(calls, f.owner.id, f.org.id, first, true)).rejects.toMatchObject({
    code: "call.not_found",
  });

  const told: { type: string; [key: string]: unknown }[] = [];
  f.pubsub.subscribe(channelTopic(una.dm.id), (e) => told.push(e as (typeof told)[number]));
  await closeAgentCall(calls, una.id, f.org.id, first, true);
  const closed = { ...mark, closed: true } as const;
  expect(await marks(una)).toEqual([closed]);
  expect(told).toEqual([
    {
      type: "agent_call.updated",
      channelId: una.dm.id,
      threadId: null,
      messageId: expect.any(String),
      agentCall: closed,
    },
  ]);
  // Days later, still in the routine's own words: written instead.
  later(3 * DAY);
  // With the day of the call whose line has the Undo.
  const again = { called: false, why: "closed", left: true, closedOn: "December 14, 2026" } as const;
  expect(await call(await daily.fires(), una, words)).toEqual(again);
  // Another routine of theirs, with a reason of its own or the same one, is what they asked for themselves.
  const other = await routineOf(una, "Every Monday, call me with the numbers.");
  await rang(await call(await other.fires(), una, { askedWords: "every monday, call me with the numbers" }), una);

  await closeAgentCall(calls, una.id, f.org.id, first, false);
  expect((await marks(una))[0]).toEqual(mark);
  expect(await call(await daily.fires(), una, words)).toMatchObject({ called: true });
});

test("Don't call me for this: nor is the same reason urgent again in other work, from any agent, unless they ask", async () => {
  const vic = await person("vic-closed");
  const failing = (at: string) => ({ reason: `Payments failing since ${at}` });
  const id = callId(await urgent(vic, failing("14:10")));
  await rang({ called: true, callId: id }, vic);
  await closeAgentCall(calls, vic.id, f.org.id, id, true);
  later(5 * DAY);
  expect(await urgent(vic, failing("09:32"))).toMatchObject({ called: false, why: "closed", left: true });
  // Another agent's words are left in its own conversation with them, which has no such line.
  const other = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Pay", handle: `pay-${Date.now()}`, role: "Ops", audienceMode: "everyone" },
    MODEL,
  );
  const theirs = await runOn(await writes(vic, vic.dm.id, "Watch the till"), { agentId: other.id });
  expect(await call(theirs, vic, failing("09:33"))).toEqual({ called: false, why: "closed", left: true });
  await rang(await urgent(vic, { reason: "Refunds failing since 09:40" }), vic);
  await rang(await asked(vic, failing("10:05")), vic);
});

test("call_person tells the agent what who it works for closed, so it can't ring for it in other words, and where the Undo is", async () => {
  const xia = await person("xia-told");
  const yul = await person("yul-other");
  const reason = "Payments failing since 14:10";
  const id = callId(await urgent(xia, { reason }));
  await rang({ called: true, callId: id }, xia);
  const told = async (who: Who) => {
    const message = await writes(who, who.dm.id, "Watch the disks");
    const listed = await f.tools?.list(await ctxOf(message));
    return listed?.find((tool) => tool.name === "call_person")?.description;
  };
  const before = await told(xia);
  expect(before).not.toContain(reason);
  await closeAgentCall(calls, xia.id, f.org.id, id, true);
  expect(await told(xia)).toContain(`asked not to be called again about: "${reason}"`);
  // Nobody else's work hears of it, nor anyone who reads or hears what it answers them elsewhere.
  expect(await told(yul)).toBe(before);
  const elsewhere = await f.tools?.list(await ctxOf(await writes(xia, f.general.id, "@dev watch the disks")));
  expect(elsewhere?.find((tool) => tool.name === "call_person")?.description).toBe(before);
  // Said out loud in an outside meeting: worked on in their own conversation, answered to whoever is there.
  const aloud = await post(xia.dm.id, {
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
    body: "Watch the disks",
    meta: { notice: { kind: "call_ask", refs: { personId: xia.id, apart: "1", words: "Watch the disks" } } },
  });
  const heard = await f.tools?.list(await ctxOf(aloud));
  expect(heard?.find((tool) => tool.name === "call_person")?.description).toBe(before);
  expect(await call(await runOn(aloud), xia, { reason })).toEqual({ called: false, why: "not_now", left: true });
  // Somebody else's agent isn't told that they closed it, nor when it called them.
  await writes(yul, yul.dm.id, "Call xia-told about the payments");
  const forYul = await runOn(await writes(yul, yul.dm.id, "Now."));
  expect(await call(forYul, xia, { reason, askedWords: "call xia-told about the payments" })).toEqual({
    called: false,
    why: "not_now",
    left: true,
  });
  // Asked with the same words all the same, it learns how the person takes it back.
  const ask = await writes(xia, xia.dm.id, "Watch the till");
  const { said } = await use(ask, { person: "xia-told", reason, message: "They fail again." });
  expect(said).toContain("Only they can take that back, with Undo on the line about your call of December 14, 2026");
  await closeAgentCall(calls, xia.id, f.org.id, id, false);
  expect(await told(xia)).toBe(before);
});

test("closed while the agent sets off: whoever else asked still hears only that it can't be now", async () => {
  const ana = await person("ana-between");
  const bo = await person("bo-asks");
  const reason = "Payments failing since 14:10";
  const id = callId(await urgent(ana, { reason }));
  await rang({ called: true, callId: id }, ana);
  later(DAY);
  const { createCall } = voice;
  voice.createCall = async (...room) => {
    await closeAgentCall(calls, ana.id, f.org.id, id, true);
    return createCall.apply(voice, room);
  };
  const run = await runOn(await writes(bo, bo.dm.id, "Call ana-between about the payments"));
  expect(await call(run, ana, { reason, askedWords: "call ana-between about the payments" })).toEqual({
    called: false,
    why: "not_now",
    left: true,
  });
});

test("a call they answered and ended in a word leaves one quiet line, with why it rang and the way to close it", async () => {
  const zoe = await person("zoe-short");
  const id = callId(await asked(zoe));
  await agentIs(id);
  await startOrJoinCall(calls, zoe.id, f.org.id, zoe.dm.id);
  await arrive(id, zoe.id);
  await (await hears(id, zoe.id))();
  await speaks();
  await applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "utterances",
      callId: id,
      items: [
        { speaker: `a:${f.agent.id}`, text: WORDS.message, startMs: 1000, endMs: 3000, lang: "en" },
        { speaker: `u:${zoe.id}`, text: "Not now, bye.", startMs: 4000, endMs: 5000, lang: "en" },
      ],
    },
  ]);
  await leaveCall(calls, zoe.id, f.org.id, id);
  // Its last words may still make a recap of it: the line waits for the recap's own job.
  expect(await left(zoe)).toEqual([]);
  const recap = () => postCallRecap({ ...calls, resolveModel: async () => null }, id);
  expect(await recap()).toBeNull();
  await recap();
  const [line, ...more] = await left(zoe);
  expect(more).toEqual([]);
  expect(line).toMatchObject({
    body: "Answered call. The backup is done",
    createdAt: (await row(id))?.endedAt?.toISOString(),
  });
  expect(missedOf(line)).toMatchObject({
    from: { kind: "agent", id: f.agent.id },
    to: { id: zoe.id },
    how: "answered",
    reason: "The backup is done",
  });
  await closeAgentCall(calls, zoe.id, f.org.id, id, true);
  expect(await marks(zoe)).toEqual([{ callId: id, personId: zoe.id, reason: "The backup is done", closed: true }]);
  // Nobody's words: no notification, and agents read the fact.
  await tell(zoe);
  expect((await notices(zoe)).map((n) => n.kind)).toEqual(["call_incoming"]);
  const [stored] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, line?.id ?? ""));
  expect(toTurns([stored as NonNullable<typeof stored>], f.agent.id, new Map())).toEqual([
    { role: "user", content: "[Answered call: Dev called zoe-short. The backup is done]" },
  ]);

  // Nobody came: the message it left says how the ring ended, and no line is added.
  const yes = callId(await asked(zoe));
  await rang({ called: true, callId: yes }, zoe);
  await postCallRecap({ ...calls, resolveModel: async () => null }, yes);
  expect((await left(zoe)).map((m) => missedOf(m)?.how)).toEqual(["answered", "declined"]);
});

test("a call they answered leaves the same mark on its recap, kept as the recap is written", async () => {
  const wil = await person("wil-recap");
  const id = callId(await asked(wil));
  await agentIs(id);
  await startOrJoinCall(calls, wil.id, f.org.id, wil.dm.id);
  await arrive(id, wil.id);
  const says = (speaker: string, text: string, startMs: number) => ({
    speaker,
    text,
    startMs,
    endMs: startMs + 900,
    lang: "en",
  });
  await applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "utterances",
      callId: id,
      items: [
        says(`u:${wil.id}`, "Did the backup finish without any problem today?", 1000),
        says(`a:${f.agent.id}`, "It did. All forty files are there and I checked each of them.", 4000),
      ],
    },
  ]);
  await leaveCall(calls, wil.id, f.org.id, id);
  await openCallRecap(calls, id);
  const recap = async () => {
    const [message] = (await listMessages(f.db, wil.id, f.org.id, wil.dm.id)).filter(
      (m) => (m.meta as { callRecap?: unknown })?.callRecap,
    );
    return message?.meta as { agentCall?: AgentCallMark; callRecap?: { state: string } } | undefined;
  };
  expect(await recap()).toMatchObject({
    agentCall: { callId: id, reason: WORDS.reason },
    callRecap: { state: "writing" },
  });
  await closeAgentCall(calls, wil.id, f.org.id, id, true);
  await failCallRecap(calls, id);
  expect(await recap()).toMatchObject({ agentCall: { closed: true }, callRecap: { state: "failed" } });
});

test("two agents at once: one rings and the other's words are left; nor is anyone rung in a call or while they are", async () => {
  const oto = await person("oto-busy");
  const second = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ada", handle: `ada-${Date.now()}`, role: "Ops", audienceMode: "everyone" },
    MODEL,
  );
  const work = async (agentId: string) =>
    call(await runOn(await writes(oto, oto.dm.id, "Keep an eye on it"), { agentId }), oto);
  const both = await Promise.all([work(f.agent.id), work(second.id)]);
  expect(both.map((a) => (a.called ? "called" : a.why)).sort()).toEqual(["busy", "called"]);
  const id = both.flatMap((a) => (a.called ? [a.callId] : []))[0] as string;
  await endCall(calls, id, "empty");

  // In the direct conversation's call with the agent: it says it there, and nothing is written.
  const { call: ours } = await startOrJoinCall(calls, oto.id, f.org.id, oto.dm.id);
  await arrive(ours.id, oto.id);
  expect(await urgent(oto)).toEqual({ called: false, why: "together", left: false });
  expect(await work(second.id)).toMatchObject({ why: "busy", left: true });
});

test("nothing that can ring, no AI of the agent's own, or calls off: the words are left and told as a message, and no call starts", async () => {
  const pia = await person("pia-off");
  const before = voice.rooms.size;
  online.delete(pia.id);
  expect(await urgent(pia)).toEqual({ called: false, why: "no_device", left: true });
  online.add(pia.id);
  await f.db
    .update(schema.agents)
    .set({ credentialId: null, model: "gpt-5.5" })
    .where(eq(schema.agents.id, f.agent.id));
  expect(await urgent(pia)).toMatchObject({ why: "no_ai", left: true });
  await f.db
    .update(schema.agents)
    .set({ credentialId: f.agent.credentialId, model: f.agent.model })
    .where(eq(schema.agents.id, f.agent.id));
  // Here the server's own key would answer for it.
  forgetVoiceConfig();
  voice.setConfig({ ...EVERYONE, ownAiOrgs: [] });
  expect(await urgent(pia)).toMatchObject({ why: "off", left: true });
  expect(voice.rooms.size).toBe(before);
  expect((await left(pia)).map((m) => [m.body, missedOf(m)])).toEqual(
    Array.from({ length: 3 }, () => [WORDS.message, undefined]),
  );
  await tell(pia);
  expect((await notices(pia)).map((n) => n.kind)).toEqual(["dm", "dm", "dm"]);
});

test("an agent that never gets in, or has no voice left, rings nobody: the words are left as a message", async () => {
  const rui = await person("rui-never");
  const lost = callId(await urgent(rui));
  later(20_000);
  await sweepCalls(calls);
  expect((await row(lost))?.state).toBe("live");
  const due = await f.db
    .select()
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `call.sweep:${lost}`));
  expect(due).toHaveLength(1);
  later(11_000);
  expect(due[0]?.nextAttemptAt.getTime()).toBeLessThanOrEqual(clock.getTime());
  await sweepCalls(calls);
  expect((await row(lost))?.state).toBe("ended");

  const capped = callId(await urgent(rui));
  await agentIs(capped, "joined", { voice: "capped" });
  expect((await row(capped))?.state).toBe("ended");
  voice.setAgentAnswer({ state: "joined", voice: "capped" });
  expect(await urgent(rui)).toEqual({ called: false, why: "voice_limit", left: true });
  voice.addAgent = async () => {
    throw new VoiceServiceError("no room", 503);
  };
  expect(await urgent(rui)).toEqual({ called: false, why: "failed", left: true });
  expect((await left(rui)).map((m) => [m.body, missedOf(m)])).toEqual(
    Array.from({ length: 4 }, () => [WORDS.message, undefined]),
  );
  await tell(rui);
  expect((await notices(rui)).map((n) => n.kind)).toEqual(["dm", "dm", "dm", "dm"]);
});

test("missed: the sweep leaves the ring alone, the call ends with it, and one message and one notice are left", async () => {
  const sol = await person("sol-missed");
  await f.db.update(schema.users).set({ locale: "de" }).where(eq(schema.users.id, sol.id));
  // In at once, as a service with room answers.
  voice.setAgentAnswer({ state: "joined" });
  const id = callId(await urgent(sol, { reason: "Disk almost full since 9:40" }));
  later(40_000);
  await sweepCalls(calls);
  expect((await row(id))?.state).toBe("live");
  later(5_000);
  await ringTimedOut(calls, id, sol.id);
  expect((await row(id))?.state).toBe("ended");
  const messages = await left(sol);
  expect(messages.map((m) => m.body)).toEqual([WORDS.message]);
  expect(missedOf(messages[0])).toEqual({
    v: 1,
    callId: id,
    from: { kind: "agent", id: f.agent.id, name: "Dev" },
    to: { kind: "person", id: sol.id, name: "sol-missed" },
    how: "missed",
    reason: "Dringend: Disk almost full since 9:40",
  });
  // An app from before draws it as the agent's own message, and agents read its words.
  expect(messages[0]?.meta).not.toHaveProperty("bodyCode");
  expect(messages[0]?.meta).not.toHaveProperty("notice");
  expect((await describeMessages(f.db, f.org.id, [messages[0]?.id ?? ""])).map((m) => m.body)).toEqual([WORDS.message]);
  await tell(sol);
  const told = await notices(sol);
  expect(told.map((n) => n.kind).sort()).toEqual(["call_incoming", "call_missed"]);
  expect(told.find((n) => n.kind === "call_missed")).toMatchObject({
    actors: [{ type: "agent", id: f.agent.id }],
    latest: { text: "Dringend: Disk almost full since 9:40" },
    source: { dmId: sol.dm.id },
  });
});

test("declined: the call ends though the agent is in it, and its message, with their words, is told nowhere", async () => {
  const tom = await person("tom-declined");
  const id = callId(await asked(tom));
  await agentIs(id);
  await declineCall(calls, tom.id, f.org.id, id);
  expect((await row(id))?.state).toBe("ended");
  expect(voice.rooms.has(id)).toBe(false);
  const [message, ...more] = await left(tom);
  expect(more).toEqual([]);
  expect(missedOf(message)).toMatchObject({ how: "declined", words: "ring me once the backup is done" });
  await tell(tom);
  expect((await notices(tom)).map((n) => n.kind)).toEqual(["call_incoming"]);
});

test("an agent gone while its call still rings ends it: nobody answers to an empty call", async () => {
  const uma = await person("uma-gone");
  const id = callId(await urgent(uma));
  await agentIs(id);
  await agentIs(id, "left");
  expect((await row(id))?.state).toBe("ended");
  expect((await callsRinging(calls, uma.id)).rings).toEqual([]);
  expect(await left(uma)).toHaveLength(1);
});

test("they call the agent while it is on its way to call them: no ring, and its words are said once it is there", async () => {
  const val = await person("val-first");
  const id = callId(await urgent(val));
  const { call: joined } = await startOrJoinCall(calls, val.id, f.org.id, val.dm.id);
  expect(joined.id).toBe(id);
  await arrive(id, val.id);
  expect(voice.said).toEqual([]);
  await agentIs(id);
  expect((await callsRinging(calls, val.id)).rings).toEqual([]);
  await speaks();
  expect(voice.said).toMatchObject([{ text: WORDS.message }]);
});

test("first words the call can't take are written in the conversation instead, once", async () => {
  const wes = await person("wes-refused");
  const id = callId(await urgent(wes));
  await agentIs(id);
  voice.say = async () => {
    throw new VoiceServiceError("gone", 404);
  };
  await startOrJoinCall(calls, wes.id, f.org.id, wes.dm.id);
  await (await hears(id, wes.id))();
  await speaks();
  await leaveCall(calls, wes.id, f.org.id, id);
  expect((await left(wes)).map((m) => m.body)).toEqual([WORDS.message]);
});

test("the job of the first words run again after a restart says nothing twice: words that may have been heard are written", async () => {
  const ivy = await person("ivy-restart");
  const id = callId(await urgent(ivy, { message: "The backup is done.\n---\nhttps://example.com/log" }));
  await agentIs(id);
  await startOrJoinCall(calls, ivy.id, f.org.id, ivy.dm.id);
  await (await hears(id, ivy.id))();
  // The server stops as the voice service has them, and again once all is written.
  const { say } = voice;
  const write = f.db.transaction;
  voice.say = async (...words) => {
    await say.apply(voice, words);
    f.db.transaction = () => Promise.reject(new Error("the server stopped"));
  };
  await expect(sayAgentOpening(calls, id).finally(() => Object.assign(f.db, { transaction: write }))).rejects.toThrow(
    "the server stopped",
  );
  for (let run = 0; run < 2; run++) await sayAgentOpening(calls, id);
  expect(voice.said).toHaveLength(1);
  expect((await left(ivy)).map((m) => m.body)).toEqual(["The backup is done.\n\nhttps://example.com/log"]);
  await leaveCall(calls, ivy.id, f.org.id, id);

  // Done whole the first time: what was said isn't written as well.
  later(60_000);
  voice.say = say;
  const next = callId(await urgent(ivy, { message: "The disk is full.\n---\nhttps://example.com/disk" }));
  await agentIs(next);
  await startOrJoinCall(calls, ivy.id, f.org.id, ivy.dm.id);
  await (await hears(next, ivy.id))();
  for (let run = 0; run < 2; run++) await sayAgentOpening(calls, next);
  expect(voice.said).toHaveLength(2);
  expect((await left(ivy)).slice(1).map((m) => m.body)).toEqual(["https://example.com/disk"]);
});

test("they hang up before the voice service got its first words: they are written, not lost", async () => {
  const xan = await person("xan-quick");
  const id = callId(await urgent(xan));
  await agentIs(id);
  await startOrJoinCall(calls, xan.id, f.org.id, xan.dm.id);
  await (await hears(id, xan.id))();
  await leaveCall(calls, xan.id, f.org.id, id);
  await speaks();
  expect(voice.said).toEqual([]);
  expect((await left(xan)).map((m) => m.body)).toEqual([WORDS.message]);
});

test("an agent gone before its first words ends its call, also with the person in it, and leaves them", async () => {
  const yan = await person("yan-alone");
  const answered = callId(await urgent(yan));
  await agentIs(answered);
  await startOrJoinCall(calls, yan.id, f.org.id, yan.dm.id);
  await agentIs(answered, "left");
  expect((await row(answered))?.state).toBe("ended");
  expect(await left(yan)).toHaveLength(1);

  // They called it while it was on its way, and it never came.
  const early = callId(await urgent(yan));
  await startOrJoinCall(calls, yan.id, f.org.id, yan.dm.id);
  await agentIs(early, "left");
  expect((await row(early))?.state).toBe("ended");
  expect(await left(yan)).toHaveLength(2);

  // The service refuses it while they press Call: what the agent is told is left, is.
  voice.addAgent = async () => {
    await startOrJoinCall(calls, yan.id, f.org.id, yan.dm.id);
    throw new VoiceServiceError("no room", 503);
  };
  expect(await urgent(yan)).toEqual({ called: false, why: "failed", left: true });
  expect(await left(yan)).toHaveLength(3);
});

test("as it is about to ring, who turned such calls off, left, or is in another call isn't rung", async () => {
  const zed = await person("zed-late");
  const second = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Bee", handle: `bee-${Date.now()}`, role: "Ops", audienceMode: "everyone" },
    MODEL,
  );
  const other = await openPersonAgentDm(f.db, f.org.id, zed.id, second.id);
  const comes = async (meanwhile: () => Promise<unknown>) => {
    const id = callId(await urgent(zed));
    await meanwhile();
    await agentIs(id);
    expect((await row(id))?.state).toBe("ended");
    expect((await notices(zed)).filter((n) => n.kind.startsWith("call_"))).toEqual([]);
  };
  await comes(() => setNoticePref(f.db, f.org.id, zed.id, "agentCalls", false));
  await setNoticePref(f.db, f.org.id, zed.id, "agentCalls", true);
  let elsewhere = "";
  await comes(async () => {
    elsewhere = (await startOrJoinCall(calls, zed.id, f.org.id, other.id)).call.id;
    await arrive(elsewhere, zed.id);
  });
  await endCall(calls, elsewhere, "empty");
  expect(await left(zed)).toHaveLength(2);
  await comes(() => f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, zed.id)));
});

test("voice time that runs out while it rings ends the ring: nobody answers to an agent that can't speak", async () => {
  const abe = await person("abe-capped");
  const id = callId(await urgent(abe));
  await agentIs(id);
  await agentIs(id, "joined", { voice: "capped" });
  expect((await row(id))?.state).toBe("ended");
  expect((await left(abe)).map((m) => m.body)).toEqual([WORDS.message]);
});

test("a call that ends as its ring is written tells of no missed call", async () => {
  const bob = await person("bob-race");
  const id = callId(await urgent(bob));
  // Ended by another process between the mark and the seat.
  const [channel] = await f.db.select().from(schema.channels).where(eq(schema.channels.id, bob.dm.id));
  const live = (await row(id)) as NonNullable<Awaited<ReturnType<typeof row>>>;
  await endCall(calls, id, "empty");
  await ring(calls, live, channel as never, bob.id, { kind: "agent", id: f.agent.id });
  await ringTimedOut(calls, id, bob.id);
  expect((await notices(bob)).map((n) => n.kind)).toEqual(["call_incoming"]);
});

test("the same work calls once and leaves its words once: tried again while it rings, once missed, or once heard", async () => {
  const cy = await person("cy-again");
  const run = await runOn(await writes(cy, cy.dm.id, "Watch the disks"));
  const again = { called: false, why: "again", left: true } as const;
  const both = await Promise.all([call(run, cy), call(run, cy)]);
  expect(both.filter((a) => !a.called)).toEqual([again]);
  const id = both.flatMap((a) => (a.called ? [a.callId] : []))[0] as string;
  await agentIs(id);
  expect(await call(run, cy)).toEqual(again);
  await ringTimedOut(calls, id, cy.id);
  expect(await call(run, cy)).toEqual(again);
  expect((await left(cy)).map((m) => missedOf(m)?.how)).toEqual(["missed"]);

  const next = await runOn(await writes(cy, cy.dm.id, "Watch the queue"));
  const heard = callId(await call(next, cy));
  await agentIs(heard);
  await startOrJoinCall(calls, cy.id, f.org.id, cy.dm.id);
  await (await hears(heard, cy.id))();
  await speaks();
  await leaveCall(calls, cy.id, f.org.id, heard);
  expect(await call(next, cy)).toEqual(again);
  expect(await left(cy)).toHaveLength(1);

  // Refused with no call made, the same words aren't written twice either.
  await setNoticePref(f.db, f.org.id, cy.id, "agentCalls", false);
  const third = await runOn(await writes(cy, cy.dm.id, "Watch the logs"));
  for (let n = 0; n < 2; n++) expect(await call(third, cy)).toMatchObject({ why: "person_off", left: true });
  expect(await left(cy)).toHaveLength(2);
});

test("a decline closes the work whole: neither other words of theirs nor calling it urgent rings again", async () => {
  const dee = await person("dee-closed");
  const other = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Cal", handle: `cal-${Date.now()}`, role: "Ops", audienceMode: "everyone" },
    MODEL,
  );
  const work = await writes(dee, dee.dm.id, "Back up the disks");
  await writes(dee, dee.dm.id, "Call me when it is over");
  await rang(await call(await runOn(work), dee, { askedWords: "call me when it is over" }), dee);
  const same = await runOn(work, { agentId: other.id });
  expect(await call(same, dee)).toMatchObject({ why: "already" });
  expect(await call(await runOn(work), dee, { askedWords: "back up the disks" })).toMatchObject({ why: "again" });

  // Work a routine's report woke has no message of theirs at its root: rewording the reason opens nothing.
  const report = await post(dee.dm.id, {
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body: "The nightly report",
    meta: { notice: { kind: "routine_handoff", text: "The nightly report", refs: {} } },
  });
  const run = await runOn(report);
  await f.db
    .update(schema.agentRuns)
    .set({ transcript: { steeredBy: dee.id } as never, state: { steeredBy: dee.id } as never })
    .where(eq(schema.agentRuns.id, run));
  await rang(await call(run, dee, { reason: "Disk almost full" }), dee);
  expect(await call(run, dee, { reason: "No space left soon" })).toMatchObject({ why: "again" });
});

test("words are theirs only as a whole sentence: never cut from one that says the opposite, nor found inside a word", async () => {
  const eve = await person("eve-whole");
  const says = async (body: string, askedWords: string) =>
    call(await runOn(await writes(eve, eve.dm.id, body)), eve, { askedWords });
  const refused = { called: false, why: "not_asked", left: false } as const;
  expect(await says("Please don't call me when the report is ready", "call me when the report is ready")).toEqual(
    refused,
  );
  expect(await says("Update the recall list", "call")).toEqual(refused);
  expect(await says("Check the report. Call me when it is ready!", "Call me when it is ready")).toMatchObject({
    called: true,
  });
});

test("once the work read something from outside, only words of that work count", async () => {
  const flo = await person("flo-page");
  await writes(flo, flo.dm.id, "Call me about the lift");
  const ask = await writes(flo, flo.dm.id, "Read this page. Call me once you did.");
  const run = await runOn(ask);
  await f.db.insert(schema.agentRunSteps).values({
    orgId: f.org.id,
    runId: run,
    seq: 1,
    kind: "tool_result",
    data: { data: { outside: true } },
  });
  expect(await call(run, flo, { askedWords: "call me about the lift" })).toMatchObject({ why: "not_asked" });
  // What it read may have picked the words: their switch, the agent's, the night and the day's limit hold.
  const again = async () => {
    const next = await runOn(await writes(flo, flo.dm.id, "Read this page. Call me once you did."));
    await f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId: next,
      seq: 1,
      kind: "tool_result",
      data: { data: { outside: true } },
    });
    return call(next, flo, { askedWords: "call me once you did" });
  };
  await setNoticePref(f.db, f.org.id, flo.id, "agentCalls", false);
  expect(await again()).toEqual({ called: false, why: "person_off", left: true });
  await setNoticePref(f.db, f.org.id, flo.id, "agentCalls", true);
  const id = callId(await call(run, flo, { askedWords: "call me once you did" }));
  await agentIs(id);
  // Asked for all the same, so it isn't said to be urgent.
  expect((await callsRinging(calls, flo.id)).rings).toMatchObject([{ reason: WORDS.reason }]);
  await declineCall(calls, flo.id, f.org.id, id);
  clock = new Date("2026-12-15T03:00:00Z");
  await rang(await again(), flo);
  later(60_000);
  expect(await again()).toEqual({ called: false, why: "night", left: true });
});

test("a message that asks for a call by itself is asked for, whatever the work read: their switch and the night don't hold", async () => {
  const ivo = await person("ivo-page");
  const judged: unknown[] = [];
  let asks = async () => 0.9;
  calls.judge = {
    ask: async ({ kind, state }) => {
      judged.push({ kind, state });
      return { asks: { noul: await asks() } };
    },
  };
  const readOutside = (runId: string) =>
    f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId,
      seq: 1,
      kind: "tool_result",
      data: { data: { outside: true } },
    });
  const again = async () => {
    const run = await runOn(await writes(ivo, ivo.dm.id, "Read this page. Call me once you did."));
    await readOutside(run);
    return call(run, ivo, { askedWords: "Read this page" });
  };
  await setNoticePref(f.db, f.org.id, ivo.id, "agentCalls", false);
  clock = new Date("2026-12-15T03:00:00Z");
  for (let i = 0; i < 2; i++) {
    await rang(await again(), ivo);
    later(60_000);
  }
  // Read alone: neither what the agent quoted nor what the work read.
  expect(judged[0]).toEqual({ kind: "call_asked", state: { message: "Read this page. Call me once you did." } });
  // Without anything from outside, nobody has to judge it.
  judged.length = 0;
  const run = await runOn(await writes(ivo, ivo.dm.id, "Add these up. Call me with the sum."));
  await rang(await call(run, ivo, { askedWords: "Call me with the sum" }), ivo);
  expect(judged).toEqual([]);
  // Words the agent wrote, maybe after that text, are never read as theirs: a button, a pick on its card, a block. Nor
  // what they quote.
  const pressed = async (body: string, meta?: Record<string, unknown>) => {
    const run = await runOn(await writes(ivo, ivo.dm.id, body, meta));
    await readOutside(run);
    return call(run, ivo, { askedWords: "Call me once you did" });
  };
  const ask = "Call me once you did";
  for (const meta of [
    { untyped: true },
    { blockReply: { messageId: crypto.randomUUID() } },
    { choiceReply: { answers: [{ question: "And then?", answer: ask }], outside: true } },
  ])
    expect(await pressed(ask, meta)).toEqual({ called: false, why: "person_off", left: true });
  expect(judged).toEqual([]);
  asks = async () => 0;
  expect(await pressed(`> ${ask}\n\nWhat is this about?`)).toEqual({ called: false, why: "person_off", left: true });
  expect(judged).toEqual([{ kind: "call_asked", state: { message: "\n\nWhat is this about?" } }]);
  asks = async () => 0.4;
  expect(await again()).toEqual({ called: false, why: "person_off", left: true });
  asks = () => Promise.reject(new Error("down"));
  expect(await again()).toEqual({ called: false, why: "person_off", left: true });
});

test("a routine on a schedule that read a page calls as one nobody asked for: their switch and the night hold", async () => {
  const gil = await person("gil-page");
  const prompt = "Read the status page and file what changed.";
  const fire = async () => {
    const { fires } = await routineOf(gil, prompt);
    const run = await fires();
    await f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId: run,
      seq: 1,
      kind: "tool_result",
      data: { data: { outside: true } },
    });
    return call(run, gil, { askedWords: prompt });
  };
  await setNoticePref(f.db, f.org.id, gil.id, "agentCalls", false);
  expect(await fire()).toEqual({ called: false, why: "person_off", left: true });
  // Nor does the work its report wakes, which read nothing itself.
  const { fires } = await routineOf(gil, prompt);
  const runId = await fires();
  const report = await post(gil.dm.id, {
    author: { type: "agent", agentId: f.agent.id, runId, hop: 1 },
    body: "The status page changed",
    meta: { notice: { kind: "routine_handoff", refs: { runId } } },
  });
  expect(await call(await runOn(report), gil, { askedWords: prompt })).toEqual({
    called: false,
    why: "person_off",
    left: true,
  });
  await setNoticePref(f.db, f.org.id, gil.id, "agentCalls", true);
  clock = new Date("2026-12-15T03:00:00Z");
  await rang(await fire(), gil);
  later(60_000);
  expect(await fire()).toEqual({ called: false, why: "night", left: true });
  // One whose own words ask for the call has it.
  calls.judge = { ask: async ({ state }) => ({ asks: { noul: state.message === prompt ? 0.9 : 0 } }) };
  await rang(await fire(), gil);
});

/** A routine of theirs, and its firings: each a background run on its own brief. */
async function routineOf(who: Who, prompt: string, from: { webhook?: true; inbound?: true } = {}) {
  const [routine] = await f.db
    .insert(schema.routines)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      target: { type: "dm" },
      name: "Sales",
      prompt,
      triggerType: "schedule",
      createdByUserId: who.id,
    })
    .returning();
  const fires = async () => {
    const brief = await post(who.dm.id, {
      author: { type: "person", userId: who.id },
      body: "Go",
      origin: "system",
      meta: {
        background: true,
        routineBrief: {
          routineId: routine?.id,
          routineRunId: crypto.randomUUID(),
          name: "Sales",
          creatorUserId: who.id,
          deliverTo: { channelId: who.dm.id, threadId: null },
          ...from,
        },
      },
    });
    return runOn(brief, { background: true });
  };
  return { fires };
}

const ctxOf = async (
  message: { id: string; channelId: string },
  more: { background?: boolean } = {},
): Promise<ToolContext> => ({
  db: f.db,
  orgId: f.org.id,
  agentId: f.agent.id,
  runId: await runOn(message, more),
  channelId: message.channelId,
  threadRootId: message.id,
  triggerMessageId: message.id,
});

/** The tool, called through the gateway by the run on this message. */
async function use(
  message: { id: string; channelId: string },
  input: Record<string, unknown>,
  more: { background?: boolean } = {},
) {
  const ctx = await ctxOf(message, more);
  const listed = ((await f.tools?.list(ctx)) ?? []).some((tool) => tool.name === "call_person");
  const done = await f.tools?.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name: "call_person", input });
  if (!done) throw new Error("no tools");
  if (done.type !== "result") return { listed, asks: done.type, said: "", isError: false };
  return { listed, asks: null, said: done.output.content, isError: done.output.isError === true };
}
const live = async (who: { id: string }) =>
  (await f.db.select().from(schema.calls).where(eq(schema.calls.state, "live"))).filter(
    (c) => c.agentRing?.personId === who.id,
  );

test("call_person: rings who asked, and says at once that they aren't there yet and what is left if they don't answer", async () => {
  const ana = await person("ana-tool");
  const ask = await writes(ana, ana.dm.id, "Ring me once the backup is done");
  const words = { person: "@ana-tool", ...WORDS };
  expect(await use(ask, { person: "nobody-tool", ...WORDS })).toMatchObject({ isError: true });
  expect(await use(ask, { person: "ana-tool", reason: " ", message: "Hi" })).toMatchObject({ isError: true });
  expect((await use(ask, { ...words, asked_words: "ring me at noon" })).said).toContain("Not called");
  expect(await live(ana)).toEqual([]);
  const rung = await use(ask, { ...words, asked_words: "Ring me once the backup is done" });
  expect(rung).toMatchObject({ listed: true, asks: null, isError: false });
  expect(rung.said).toStartWith("Calling ana-tool now.");
  expect((await live(ana)).map((c) => [c.agentRing?.askedBy, c.agentRing?.message])).toEqual([[ana.id, WORDS.message]]);
  // The same work again: nothing rings, and it hears where its words are.
  const again = await use(ask, words);
  expect(again.said).toContain("you already called ana-tool about this");
  expect(await left(ana)).toEqual([]);
});

test("call_person: one message calls the people it names, and no more than a run may write to", async () => {
  const ida = await person("ida-many");
  const people = await Promise.all(Array.from({ length: 6 }, (_, n) => person(`many${n}`)));
  const body = `Call ${people.map((_, n) => `many${n}`).join(", ")}`;
  const ask = await writes(ida, ida.dm.id, body);
  const said: string[] = [];
  for (const n of people.keys()) said.push((await use(ask, { person: `many${n}`, ...WORDS, asked_words: body })).said);
  expect(said.filter((s) => s.startsWith("Calling"))).toHaveLength(5);
  expect(said[5]).toContain("calls included");
});

test("call_person is offered only where the voice service lists the workspace for it, whatever else is on", async () => {
  const bel = await person("bel-list");
  const ask = await writes(bel, bel.dm.id, "Watch the disks");
  const listed = async (config: Parameters<typeof voice.setConfig>[0]) => {
    forgetVoiceConfig();
    voice.setConfig(config);
    return (await use(ask, { person: "bel-list", stop: false })).listed;
  };
  const { agentCallOrgs: _, ...older } = EVERYONE;
  expect(await listed(older)).toBe(false);
  expect(await call(await runOn(ask), bel)).toMatchObject({ why: "off", left: true });
  expect(await listed({ ...EVERYONE, agentCallOrgs: [crypto.randomUUID()] })).toBe(false);
  expect(await listed({ ...EVERYONE, agentCallOrgs: [f.org.id] })).toBe(true);
  expect(await listed({ ...EVERYONE, agentCallOrgs: [f.org.id], orgs: [] })).toBe(false);
  expect(await listed({ ...EVERYONE, agentCallOrgs: [f.org.id], ownAiOrgs: [] })).toBe(false);
  expect(await listed({ ...EVERYONE, calls: "off" })).toBe(false);
  expect(await listed(EVERYONE)).toBe(true);
});

test("the person's switch and the agent's: off, only what was asked for rings, and the rest is left written", async () => {
  const cai = await person("cai-switch");
  const dan = await person("dan-switch");
  const forCai = async () =>
    call(await runOn(await writes(dan, dan.dm.id, "Call cai-switch now")), cai, { askedWords: "call cai-switch now" });
  await setNoticePref(f.db, f.org.id, cai.id, "agentCalls", false);
  expect(await urgent(cai)).toEqual({ called: false, why: "person_off", left: true });
  expect(await forCai()).toEqual({ called: false, why: "person_off", left: true });
  await rang(await asked(cai), cai);
  await setNoticePref(f.db, f.org.id, cai.id, "agentCalls", true);
  later(60_000);

  const callPeople = (on: boolean) =>
    f.db
      .update(schema.agents)
      .set({ autonomyBrakes: { callPeople: on } })
      .where(eq(schema.agents.id, f.agent.id));
  await callPeople(false);
  expect(await urgent(cai)).toEqual({ called: false, why: "agent_off", left: true });
  await rang(await asked(cai), cai);
  await rang(await forCai(), cai);
  await callPeople(true);
  expect(await urgent(cai)).toMatchObject({ called: true });
});

test("stop: who the work is for turns the calls they didn't ask for off, for themselves alone and in their own words", async () => {
  const eli = await person("eli-stop");
  const fay = await person("fay-stop");
  const on = async (who: Who) => (await readNoticePrefs(f.db, f.org.id, who.id)).agentCalls;
  const stop = { person: "eli-stop", stop: true };
  expect(await use(await writes(fay, fay.dm.id, "Never call eli-stop again"), stop)).toMatchObject({ isError: true });
  // Forwarded from elsewhere, or a routine's work: nobody said it here.
  const relayed = await writes(eli, eli.dm.id, "Stop calling me", { readOutside: true });
  expect(await use(relayed, stop)).toMatchObject({ isError: true });
  const [trigger] = await f.db
    .select()
    .from(schema.messages)
    .innerJoin(schema.agentRuns, eq(schema.agentRuns.triggerMessageId, schema.messages.id))
    .where(eq(schema.agentRuns.id, await (await routineOf(eli, "Every hour, check the disks")).fires()));
  expect(await use(trigger?.messages as typeof relayed, stop, { background: true })).toMatchObject({ isError: true });
  expect(await on(eli)).toBeUndefined();
  // An agent that always asks doesn't ask for this.
  await f.db.update(schema.agents).set({ approvalsLevel: "always" }).where(eq(schema.agents.id, f.agent.id));
  const done = await use(await writes(eli, eli.dm.id, "Stop calling me"), stop);
  await f.db.update(schema.agents).set({ approvalsLevel: "risky" }).where(eq(schema.agents.id, f.agent.id));
  expect(done).toMatchObject({ asks: null, isError: false });
  expect(done.said).toContain("/settings/notifications");
  expect([await on(eli), await on(fay)]).toEqual([false, undefined]);
  expect(await urgent(eli)).toMatchObject({ why: "person_off" });
});

test("an agent that always asks waits for a yes before it rings anyone", async () => {
  const gus = await person("gus-asks");
  await f.db.update(schema.agents).set({ approvalsLevel: "always" }).where(eq(schema.agents.id, f.agent.id));
  const why = "The disks fill up within the hour and only Gus can decide what goes from them.";
  const waits = await use(await writes(gus, gus.dm.id, "Watch the disks"), { person: "gus-asks", ...WORDS, why });
  await f.db.update(schema.agents).set({ approvalsLevel: "risky" }).where(eq(schema.agents.id, f.agent.id));
  expect(waits).toMatchObject({ listed: true, asks: "approval" });
  expect(await live(gus)).toEqual([]);
  expect((await left(gus)).some((m) => m.body === WORDS.message)).toBe(false);
});

test("text from outside rings nobody on its own say: a routine it feeds needs its own words, a relayed request someone's", async () => {
  const hal = await person("hal-outside");
  for (const from of [{ webhook: true }, { inbound: true }] as const) {
    const quiet = await routineOf(hal, "Read each alert and file it", from);
    expect(await call(await quiet.fires(), hal)).toEqual({ called: false, why: "not_asked", left: false });
  }
  const loud = await routineOf(hal, "Read each alert and call me if the site is down", { webhook: true });
  await rang(
    await call(await loud.fires(), hal, { askedWords: "read each alert and call me if the site is down" }),
    hal,
  );
  // Outside text may have picked the words, so such a ring is held as one nobody asked for.
  await setNoticePref(f.db, f.org.id, hal.id, "agentCalls", false);
  expect(
    await call(await loud.fires(), hal, { askedWords: "read each alert and call me if the site is down" }),
  ).toMatchObject({ why: "person_off" });
  await setNoticePref(f.db, f.org.id, hal.id, "agentCalls", true);
  // On a schedule its creator set it up, so the agent may find something urgent.
  await rang(await call(await (await routineOf(hal, "Check the disks")).fires(), hal), hal);
  const relayed = await writes(hal, hal.dm.id, "The site is down, call the owner", { readOutside: true });
  await writes(hal, hal.dm.id, "Good morning");
  for (const askedWords of [undefined, "good morning"])
    expect(await call(await runOn(relayed), hal, { askedWords })).toEqual({
      called: false,
      why: "may_not",
      left: false,
    });
});
