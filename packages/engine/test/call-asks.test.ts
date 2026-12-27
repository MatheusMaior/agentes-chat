import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { channelTopic, createFakeVoiceService, type FakeVoiceService, type RealtimeEvent } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  agentUsesScreen,
  answerQuestion,
  applyVoiceEvents,
  browserOnDesktop,
  CALL_ASK_GUIDANCE,
  CALL_NOW_EVERY_MS,
  type CallsEngine,
  callPage,
  callPauseChanged,
  callScreenIdle,
  callScreenInUse,
  callScreenShows,
  callStep,
  cancelRun,
  createCallVoiceToolSource,
  createChannel,
  createJobHandlers,
  createToolGateway,
  desktopStatus,
  desktopTarget,
  drainOutbox,
  endCall,
  finishHandoff,
  forgetVoiceConfig,
  grantScopes,
  insertMessage,
  inviteAgent,
  type MachineCaller,
  MachineOfflineError,
  pauseAgents,
  resumeAgents,
  runAuthorityById,
  sayRunAnswer,
  spokenPart,
  spokenRunEnded,
  startOrJoinCall,
  startTakeover,
  type ToolContext,
  type ToolDefinition,
  voiceContext,
  voiceControl,
  voiceHandoff,
  voiceReply,
  workEligible,
} from "../src";
import { callAnswer, saidWhole, voiceChat } from "../src/calls/bridge";
import { setScreenBy } from "../src/calls/calls";
import { pausedWork } from "../src/calls/now";
import { CALL_SCREEN_EMPTY_NOTE, CALL_SCREEN_OFF_NOTE, callOfRun, showAskedScreen } from "../src/calls/tools";
import { deliverNotice } from "../src/delivery";
import { executeRun } from "../src/executor";
import { steerTopic } from "../src/live-steer";
import { isAgentOnlyNotice } from "../src/notices";
import { activeRunsIn } from "../src/recovery";
import { releaseHeldInbox, releaseInbox, waitOnRun } from "../src/run-inbox";
import { sayNowApplies } from "../src/say-now";
import { computerAgent, post, scriptedComputerBrain, statusOf } from "./engine-brains-fixtures";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
let voice: FakeVoiceService;
let calls: CallsEngine;

beforeAll(async () => {
  // Work asked out loud for "which month" asks back on a card; anything else is answered.
  f = await setup({
    askUser: true,
    reply: (req) =>
      JSON.stringify(req.messages.at(-1)?.content).includes("which month")
        ? {
            chunks: [],
            toolUses: [
              {
                name: "ask_user",
                input: {
                  why: "The figures differ a lot by month, and they didn't say which one they mean.",
                  question: "Which month, March or April?",
                },
              },
            ],
          }
        : JSON.stringify(req.messages.at(-1)?.content).includes("see your screen")
          ? { chunks: [], toolUses: [{ name: "share_call_screen", input: { show: true } }] }
          : JSON.stringify(req.messages.at(-1)?.content).includes("desktop is switched off")
            ? { chunks: ["The desktop is off on my computer."] }
            : JSON.stringify(req.messages.at(-1)?.content).includes("send me the link")
              ? { chunks: ["It's in the chat now.\n\nhttps://example.com/report"] }
              : JSON.stringify(req.messages.at(-1)?.content).includes("write the plan here")
                ? { chunks: ["It's in the chat.\n\n---\n\nFreeze on Tuesday, then the release on Friday."] }
                : { chunks: ["Sure."] },
  });
});
afterAll(() => f.close());

beforeEach(() => {
  forgetVoiceConfig();
  voice = createFakeVoiceService({ ownAiOrgs: [] });
  calls = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway: f.gateway,
    replyModel: async () => f.agent.model,
    recapModel: async () => f.agent.model,
  };
});

/** A live call with the agent in it, in a channel that answers in threads. */
async function callWithAgent(name: string) {
  const room = await createChannel(f.db, f.owner.id, f.org.id, { name, visibility: "public" }, { pubsub: f.pubsub });
  await f.db.update(schema.channels).set({ replyInThreads: true }).where(eq(schema.channels.id, room.id));
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  await applyVoiceEvents(calls, [
    { id: `${name}-in`, type: "agent_state", callId: call.id, agentId: f.agent.id, state: "joined", voice: "on" },
  ]);
  return { room, call };
}

test("work asked out loud wakes the agent's own run for who said it, and nothing is posted as them", async () => {
  const { room, call } = await callWithAgent("asks-run");
  await applyVoiceEvents(calls, [
    {
      id: "u1",
      type: "utterances",
      callId: call.id,
      items: [
        { speaker: `u:${f.owner.id}`, startMs: 61_000, endMs: 63_000, text: "Did the deploy go out?", lang: "en" },
      ],
    },
  ]);
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "And what is our MRR now?",
    task: "Look up the current MRR",
  });
  const [m] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, messageId));
  expect(m?.authorType).toBe("agent");
  expect(m?.authorAgentId).toBe(f.agent.id);
  expect(m?.authorUserId).toBeNull();
  expect(isAgentOnlyNotice(m?.meta as Record<string, unknown>)).toBe(true);
  const notice = (m?.meta as { notice: { kind: string; text: string; refs: Record<string, string> } } | undefined)
    ?.notice;
  if (!notice) throw new Error("no notice");
  expect(notice.kind).toBe("call_ask");
  expect(notice.refs).toMatchObject({ personId: f.owner.id, callId: call.id, words: "And what is our MRR now?" });
  expect(notice.text).toContain('asked you this out loud just now: "And what is our MRR now?"');
  // The voice may have misread it: their words decide, and nothing of its reading is an order.
  expect(notice.text).toContain("What your voice made of it: Look up the current MRR\nIt may have a detail wrong");
  expect(notice.text).toContain("[1:01] ");
  expect(notice.text).toContain(": Did the deploy go out?");
  expect(notice.text).toContain(CALL_ASK_GUIDANCE);
  // In a call the agent works as it would anywhere: only posting elsewhere waits for someone to ask.
  expect(CALL_ASK_GUIDANCE).toContain("Don't post in other conversations unless they asked for that.");
  expect(CALL_ASK_GUIDANCE).not.toMatch(/memories|tasks|message people/);
  // Nobody's words are posted in their name.
  const people = await f.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.channelId, room.id), eq(schema.messages.authorType, "person")));
  expect(people).toHaveLength(0);
  const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  expect(runs).toHaveLength(1);
  // Its answer goes in the conversation people see, not in a thread under a line they don't.
  expect(runs[0]?.replyInThread).toBe(false);
  expect(await runAuthorityById(f.db, f.org.id, runs[0]?.id as string)).toMatchObject({
    kind: "person",
    personId: f.owner.id,
  });
  await endCall(calls, call.id, "empty");
});

test("the run's brief carries the call's words, not hands going up and down, and a cut line says so", async () => {
  const { call } = await callWithAgent("asks-hands");
  const me = `u:${f.owner.id}`;
  const hands = Array.from({ length: 14 }, (_, i) => ({
    speaker: me,
    startMs: 10_000 + i * 1000,
    endMs: 10_000 + i * 1000,
    text: "",
    lang: null,
    mark: i % 2 ? ("hand_down" as const) : ("hand" as const),
  }));
  await applyVoiceEvents(calls, [
    {
      id: "h1",
      type: "utterances",
      callId: call.id,
      items: [
        { speaker: me, startMs: 5_000, endMs: 6_000, text: "Check the invoice totals.", lang: "en" },
        { speaker: `a:${f.agent.id}`, startMs: 7_000, endMs: 8_000, text: "On it, the March", lang: "en", mark: "cut" },
        ...hands,
      ],
    },
  ]);
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: me,
    text: "And April?",
  });
  const [m] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, messageId));
  const text = (m?.meta as { notice?: { text: string } } | undefined)?.notice?.text ?? "";
  expect(text).toContain(": Check the invoice totals.");
  expect(text).toContain(": On it, the March [cut off]");
  expect(text).not.toMatch(/: \n|: $/m);
  await endCall(calls, call.id, "empty");
});

test("its answer is spoken in the agent's voice now; a run that stops short only ends the work", async () => {
  const { call } = await callWithAgent("asks-say");
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "What is our MRR?",
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  if (!run) throw new Error("no run");
  expect(await spokenRunEnded(f.db, run)).toBe(true);
  expect(await spokenRunEnded(f.db, run, "failed")).toBe(true);
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "call.say"));
  expect(jobs.map((j) => j.dedupeKey)).toEqual(
    expect.arrayContaining([`call.say:${run.id}`, `call.say:${run.id}:failed`]),
  );
  // Another agent's run, or one a person's message woke, says nothing in the call.
  expect(await spokenRunEnded(f.db, { ...run, agentId: crypto.randomUUID() })).toBe(false);
  await f.db.update(schema.agents).set({ voiceId: "v2" }).where(eq(schema.agents.id, f.agent.id));
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: call.channelId,
    author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: 1 },
    body: "It's about four thousand dollars a month, up 5% from last month. The details are in the chat.\n\n- **March:** 3,800\n- **April:** 4,000\n\nhttps://example.com/mrr",
  });
  await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: run.id });
  expect(voice.said.at(-1)).toEqual({
    callId: call.id,
    agentId: f.agent.id,
    text: "It's about four thousand dollars a month, up 5% from last month. The details are in the chat.",
    voiceId: "v2",
  });
  await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: run.id, status: "canceled" });
  expect(voice.said.at(-1)).toMatchObject({ text: "", voiceId: "v2" });
  await endCall(calls, call.id, "empty");
});

test("a run that stops on a person or fails says so in the call, in the language of who asked", async () => {
  const { call } = await callWithAgent("asks-stops");
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Deploy it",
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  if (!run) throw new Error("no run");
  // Each pause is told once, and the job knows who asked.
  expect(await spokenRunEnded(f.db, run, "waiting_approval", "t1")).toBe(true);
  expect(await spokenRunEnded(f.db, run, "waiting_approval", "t2")).toBe(true);
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "call.say"));
  const mine = jobs.filter((j) => j.payload.runId === run.id);
  expect(mine.map((j) => j.dedupeKey).sort()).toEqual([
    `call.say:${run.id}:waiting_approval:t1`,
    `call.say:${run.id}:waiting_approval:t2`,
  ]);
  expect(mine[0]?.payload).toMatchObject({ status: "waiting_approval", personId: f.owner.id });
  const say = async (status: "waiting_approval" | "waiting_input" | "failed", personId?: string) => {
    await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: run.id, status, personId });
    return voice.said.at(-1)?.text;
  };
  expect(await say("waiting_approval")).toBe("I need your OK in the chat before I go on.");
  expect(await say("waiting_input")).toBe("I need something from you in the chat before I go on.");
  expect(await say("failed")).toBe("I couldn't finish that. Ask me again in a moment.");
  expect(voice.said.at(-1)).not.toHaveProperty("askedBy");
  await f.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, f.owner.id));
  try {
    expect(await say("waiting_approval", f.owner.id)).toBe("Preciso do seu OK no chat para continuar.");
    // The voice service hears whose ask it was: the agent may still work on another person's.
    expect(voice.said.at(-1)?.askedBy).toBe(`u:${f.owner.id}`);
  } finally {
    await f.db.update(schema.users).set({ locale: null }).where(eq(schema.users.id, f.owner.id));
  }
  // Their app is in English, and they speak Portuguese in this call but for one line.
  await f.db.insert(schema.callUtterances).values(
    ["pt", "pt", null, "en"].map((lang, i) => ({
      orgId: f.org.id,
      callId: call.id,
      speaker: `u:${f.owner.id}`,
      userId: f.owner.id,
      startMs: i * 1000,
      endMs: i * 1000 + 500,
      text: "line",
      lang,
    })),
  );
  expect(await say("waiting_approval", f.owner.id)).toBe("Preciso do seu OK no chat para continuar.");
  await endCall(calls, call.id, "empty");
});

test("a run that asks back on a card says its question in the call, and the agent stops working there", async () => {
  const { call } = await callWithAgent("asks-question");
  const handlers = createJobHandlers({ ...f.jobDeps, calls });
  await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "What was our MRR, which month was it?",
    task: "Look up the MRR for which month they mean",
  });
  await drainOutbox(f.db, handlers);
  const q = await f.db.select().from(schema.agentQuestions).where(eq(schema.agentQuestions.agentId, f.agent.id));
  expect(q.at(-1)?.status).toBe("open");
  expect(voice.said.at(-1)).toMatchObject({
    callId: call.id,
    agentId: f.agent.id,
    text: "Which month, March or April? You can answer in the chat.",
  });
  expect(voice.nows).toEqual([{ step: null, paused: { on: "question", text: "Which month, March or April?" } }]);
  // Answered, it goes on: the call hears that before the answer.
  await answerQuestion(f, f.owner.id, f.org.id, q.at(-1)?.id ?? "", { text: "April" });
  await drainOutbox(f.db, handlers);
  expect(voice.nows[1]).toEqual({ paused: null });
  await endCall(calls, call.id, "empty");
});

test("what is said out loud: the lines before a list, without bare links; a list alone is said as it is", () => {
  expect(spokenPart("Done, see https://example.com/x for it.\n\nMore here.", {})).toBe("Done, see for it. More here.");
  expect(spokenPart("# Report\n\nAll good.", {})).toBe("Report All good.");
  expect(spokenPart("- one\n- two", {})).toBe("one two");
});

test("an agent in a call changes its own voice when asked, kept as chosen", async () => {
  const { room, call } = await callWithAgent("asks-voice");
  const source = createCallVoiceToolSource(calls);
  await askAs(call.id, f.owner.id, "Use another voice");
  const runId = (await runsIn(room.id))[0]?.id;
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id, runId } as ToolContext;
  const [tool] = await source.tools(ctx);
  if (!tool) throw new Error("not listed in the call");
  await f.db.update(schema.agents).set({ voiceId: "v1", voiceSource: "auto" }).where(eq(schema.agents.id, f.agent.id));
  const voiceOf = async () =>
    (await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id)))[0] as {
      voiceId: string | null;
      voiceSource: string | null;
    };
  const masculine = await tool.execute({ like: "masculine" }, ctx);
  expect(masculine.isError).toBeFalsy();
  expect(await voiceOf()).toMatchObject({ voiceId: "v2", voiceSource: "chosen" });
  // No other voice of that kind: it says so instead of picking a wrong one.
  expect((await tool.execute({ like: "masculine" }, ctx)).isError).toBe(true);
  await tool.execute({ like: "bright" }, ctx);
  expect((await voiceOf()).voiceId).toBe("v3");
  // "Another one": any voice but its own.
  await tool.execute({ like: "other" }, ctx);
  expect((await voiceOf()).voiceId).not.toBe("v3");
  await endCall(calls, call.id, "empty");
  // Not in a live call here: not listed.
  expect(await source.tools(ctx)).toHaveLength(0);
});

test("the agent's tile shows its computer while its work for the call uses it, and leaves a minute after", async () => {
  const { room, call } = await callWithAgent("asks-screen");
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Open the dashboard for us",
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  if (!run) throw new Error("no run");
  const at = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id };
  const ctx = { ...at, runId: run.id, triggerMessageId: messageId };
  // A browser that runs out of sight (not on its desktop) can't show on the tile: nothing turns on.
  await callScreenInUse(voice, ctx, "browser_open");
  expect(voice.shared).toEqual([]);
  // Its desktop at work for the call, in that same run: the tile shows it, once per run.
  await callScreenInUse(voice, ctx, "desktop_click");
  await callScreenInUse(voice, ctx, "desktop_type");
  expect(voice.shared).toEqual([{ callId: call.id, agentId: f.agent.id, on: true }]);
  // Work a person's chat message woke (no call ask) never touches the tile.
  const chat = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: room.id,
    author: { type: "person", userId: f.owner.id },
    body: "hello",
  });
  await callScreenInUse(voice, { ...ctx, runId: crypto.randomUUID(), triggerMessageId: chat.id }, "desktop_click");
  expect(voice.shared).toHaveLength(1);
  // Its work ends: the screen leaves the tile a minute later, by a job.
  await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: run.id });
  const [off] = await f.db
    .select()
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `call.screen_off:${run.id}`));
  expect(off?.kind).toBe("call.screen_off");
  expect((off?.nextAttemptAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(50_000);
  // Other work of its for the call still running keeps it on; once none runs, off.
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
  const other = { orgId: f.org.id, callId: call.id, agentId: f.agent.id, runId: crypto.randomUUID() };
  await callScreenIdle(calls, other);
  expect(voice.shared).toHaveLength(1);
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, run.id));
  await callScreenIdle(calls, other);
  expect(voice.shared.at(-1)).toEqual({ callId: call.id, agentId: f.agent.id, on: false });
  // An answer said whole, and one the call fails to say, still take the screen off.
  const offFor = async (runId: string) =>
    (
      await f.db
        .select()
        .from(schema.outbox)
        .where(eq(schema.outbox.dedupeKey, `call.screen_off:${runId}`))
    )[0]?.kind;
  const whole = crypto.randomUUID();
  await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: whole, text: "Sure." });
  expect(await offFor(whole)).toBe("call.screen_off");
  const unsaid = crypto.randomUUID();
  voice.say = async () => {
    throw new Error("voice service down");
  };
  await expect(sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: unsaid })).rejects.toThrow();
  expect(await offFor(unsaid)).toBe("call.screen_off");
  await endCall(calls, call.id, "empty");
});

test("an agent in a call stops sharing its screen when asked, and can't show one that runs out of sight", async () => {
  const { room, call } = await callWithAgent("asks-share");
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id, runId: "" } as ToolContext;
  const share = (await createCallVoiceToolSource(calls).tools(ctx)).find((t) => t.name === "share_call_screen");
  if (!share) throw new Error("not listed in the call");
  expect((await share.execute({ show: false }, ctx)).isError).toBeFalsy();
  expect(voice.shared.at(-1)).toEqual({ callId: call.id, agentId: f.agent.id, on: false });
  // No browser on its desktop here: it says so instead of a tile that shows nothing.
  const on = await share.execute({ show: true }, ctx);
  expect(on.isError).toBe(true);
  expect(voice.shared).toHaveLength(1);
  await endCall(calls, call.id, "empty");
});

/** The agent's own computer, one that serves desktops, with its browser on its desktop. */
async function onDesktopComputer() {
  const [machine] = await f.db
    .insert(schema.machines)
    .values({
      orgId: f.org.id,
      name: "Desk",
      protocol: 200,
      pairedByUserId: f.owner.id,
      access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true, desktop: true } },
      executors: { browser: { available: true }, desktop: { available: true } },
    })
    .returning();
  if (!machine) throw new Error("no machine");
  await f.db.update(schema.agents).set({ machineId: machine.id }).where(eq(schema.agents.id, f.agent.id));
  const scopes = ["browser:use", "desktop:use"].map((scope) => ({ connectionId: null, scope }));
  await grantScopes(f.db, f.org.id, f.agent.id, scopes);
  return machine;
}

const screenEvent = (id: string, callId: string, screenOn: boolean, asked = false) => ({
  id,
  type: "media" as const,
  callId,
  identity: `a:${f.agent.id}`,
  micOn: true,
  cameraOn: true,
  screenOn,
  ...(asked ? { screenAsked: true } : {}),
});

/** The agent's computer: whether a window is open on its desktop, and whether its browser opens there when asked. */
function deskHub(desk: { hasWindow?: boolean; opens: boolean; page?: { title: string; host: string } }) {
  const ops: string[] = [];
  const hub = {
    status: async () => null,
    call: async (_id: string, req: { op: string }) => {
      ops.push(req.op);
      if (req.op === "desktop.session.status") return { running: true, streams: 0, hasWindow: desk.hasWindow };
      if (req.op === "browser.act") {
        const open = desk.page
          ? [
              { title: "Old", host: "example.org" },
              { ...desk.page, current: true },
            ]
          : [];
        return desk.page ? { success: true, data: null, tabs: { count: 2, open } } : { success: false, data: null };
      }
      if (desk.opens) desk.hasWindow = true;
      return { answers: [{ success: true, data: null }], ...(desk.opens ? {} : { offDesktop: true }) };
    },
  } as unknown as MachineCaller;
  return { hub, ops, desk };
}

test("an agent asked for its screen opens its browser when nothing is on it, and says so when it can't", async () => {
  await onDesktopComputer();
  const { room, call } = await callWithAgent("asks-empty-screen");
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id, runId: "" } as ToolContext;
  const { hub, ops, desk } = deskHub({ hasWindow: false, opens: false });
  const share = (await createCallVoiceToolSource({ ...calls, hub }).tools(ctx)).find(
    (t) => t.name === "share_call_screen",
  );
  if (!share) throw new Error("not listed in the call");
  const show = () => share.execute({ show: true }, ctx);
  // Its browser has no window there either: nothing is shared, and it reads why.
  expect(await show()).toMatchObject({ isError: true, content: expect.stringContaining("nothing is open on it") });
  expect(voice.shared).toEqual([]);
  // A computer that can't be reached: the same, never a wait without an end.
  const { call: asked } = hub;
  hub.call = async () => {
    throw new MachineOfflineError("Studio", "managed");
  };
  expect((await show()).isError).toBe(true);
  expect(voice.shared).toEqual([]);
  hub.call = asked;
  // It opens, and only then the screen shows.
  desk.opens = true;
  expect(await show()).toMatchObject({ content: expect.stringContaining("your browser's start page") });
  expect(voice.shared).toEqual([{ callId: call.id, agentId: f.agent.id, on: true }]);
  // Something is open already: nothing is opened over it.
  ops.length = 0;
  expect((await show()).content).toContain("what is open on it");
  expect(ops).not.toContain("browser.batch");
  // An agent with no browser of its own, on a desktop with nothing on it: it opens something itself.
  await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.agentId, f.agent.id));
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "desktop:use" }]);
  desk.hasWindow = false;
  expect((await show()).isError).toBe(true);
  // A computer that can't tell (an older one) shows it, as before.
  desk.hasWindow = undefined;
  expect((await show()).isError).toBeFalsy();
  await endCall(calls, call.id, "empty");
});

test("a screen the agent turned on itself goes off when nothing can be opened on it, and its next answer knows", async () => {
  await onDesktopComputer();
  const { call } = await callWithAgent("asks-empty-said");
  const { hub, desk } = deskHub({ hasWindow: false, opens: true });
  const deps = { ...calls, hub };
  const settled = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(5);
  };
  const notes = async () => {
    const messages = [{ role: "user" as const, content: "Can we see it?" }];
    await voiceReply(
      deps,
      { callId: call.id, agentId: f.agent.id, system: "In a call.", messages, maxTokens: 50 },
      () => {},
    );
    return JSON.stringify(f.provider.calls.at(-1)?.request.messages.at(-1)?.content);
  };
  await applyVoiceEvents(deps, [screenEvent("said-on", call.id, true, true)]);
  await settled(() => desk.hasWindow === true);
  expect(voice.shared).toEqual([]);
  await applyVoiceEvents(deps, [screenEvent("said-off", call.id, false)]);
  Object.assign(desk, { hasWindow: false, opens: false });
  await applyVoiceEvents(deps, [screenEvent("said-on-2", call.id, true, true)]);
  await settled(() => voice.shared.length > 0);
  expect(voice.shared).toEqual([{ callId: call.id, agentId: f.agent.id, on: false }]);
  // Until its screen is off, no note says it isn't showing.
  expect(await notes()).not.toContain(CALL_SCREEN_EMPTY_NOTE.slice(0, 60));
  await applyVoiceEvents(deps, [screenEvent("went-off", call.id, false)]);
  expect(await notes()).toContain(CALL_SCREEN_EMPTY_NOTE.slice(0, 60));
  // Work of its for the call may still show it, and the note goes with it.
  await setScreenBy(f.db, call.id, f.agent.id, "work");
  expect(await notes()).not.toContain(CALL_SCREEN_EMPTY_NOTE.slice(0, 60));
  await endCall(calls, call.id, "empty");
});

test("a page open before anyone asked for the screen is told to the voice as the screen goes up", async () => {
  await onDesktopComputer();
  const { room, call } = await callWithAgent("asks-open-page");
  const page = { title: "Sales dashboard", host: "example.com" };
  const { hub, ops, desk } = deskHub({ hasWindow: true, opens: true, page });
  const deps = { ...calls, hub };
  const show = () => showAskedScreen(deps, { id: call.id, orgId: f.org.id, channelId: room.id }, f.agent.id);
  await show();
  expect(voice.nows.splice(0)).toEqual([{ page }]);
  // Asked as work, its own tool turns it on: the same.
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id, runId: "" } as ToolContext;
  const share = (await createCallVoiceToolSource(deps).tools(ctx)).find((t) => t.name === "share_call_screen");
  expect((await share?.execute({ show: true }, ctx))?.isError).toBeFalsy();
  for (let i = 0; i < 200 && voice.nows.length === 0; i++) await Bun.sleep(5);
  expect(voice.nows.splice(0)).toEqual([{ page }]);
  // In a person's control the browser refuses the agent: what they have open is never told.
  const { call: answer } = hub;
  hub.call = (async (id, req) => {
    const said = await answer(id, req);
    return req.op === "browser.act" ? { ...said, success: false, code: "person_in_control" } : said;
  }) as MachineCaller["call"];
  await show();
  expect(voice.nows).toEqual([]);
  hub.call = answer;
  // Something else is open there (its browser isn't): nothing is said, and no browser starts to find out.
  desk.page = undefined;
  await show();
  expect(voice.nows).toEqual([]);
  expect(ops).not.toContain("browser.batch");
  await endCall(calls, call.id, "empty");
});

test("its work shows its screen only once it left something to see there", async () => {
  await onDesktopComputer();
  const { room, call } = await callWithAgent("asks-work-empty");
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Open the dashboard for us",
  });
  const at = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id };
  const ctx = { ...at, runId: crypto.randomUUID(), triggerMessageId: messageId };
  const { hub, desk } = deskHub({ hasWindow: false, opens: true });
  // Its browser ran with no window there, it closed it, it only looked at an empty desktop.
  await callScreenInUse(voice, ctx, "browser_do", { hub, output: { content: "", browser: { offDesktop: true } } });
  await callScreenInUse(voice, ctx, "browser_close", { hub, output: { content: "" } });
  await callScreenInUse(voice, ctx, "desktop_read", { hub, output: { content: "" } });
  expect(voice.shared).toEqual([]);
  desk.hasWindow = true;
  await callScreenInUse(voice, ctx, "desktop_do", { hub, output: { content: "" } });
  expect(voice.shared).toEqual([{ callId: call.id, agentId: f.agent.id, on: true }]);
  // A browser step that ran on its desktop is enough by itself.
  await setScreenBy(f.db, call.id, f.agent.id, null);
  desk.hasWindow = false;
  await callScreenInUse(voice, { ...ctx, runId: crypto.randomUUID() }, "browser_do", { hub, output: { content: "" } });
  expect(voice.shared).toHaveLength(2);
  await endCall(calls, call.id, "empty");
});

test("the voice service hears the step and the page of work asked in a call: what changed, at most every 2 s", async () => {
  const { room, call } = await callWithAgent("asks-now");
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Open the dashboard for us",
  });
  const runId = crypto.randomUUID();
  const at = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id };
  const ctx = { ...at, runId, triggerMessageId: messageId };
  const tool = (name: string, scope = "") => ({ name, scope }) as ToolDefinition;
  const on = (title: string, host = "example.com") => ({ content: "", browser: { tab: { title, host } } });
  await callStep(voice, ctx, tool("browser_do", "browser:use"));
  expect(voice.nows).toEqual([{ step: "Browsing the web" }]);
  // The same step again, one that says nothing, and pages it went through meanwhile: nothing more yet.
  await callStep(voice, ctx, tool("browser_do", "browser:use"));
  await callStep(voice, ctx, tool("share_call_screen"));
  await callPage(voice, ctx, on("Sign in"));
  await callPage(voice, ctx, on("Dashboard"));
  await callPage(voice, ctx, { content: "no page in this one" });
  expect(voice.nows).toHaveLength(1);
  await Bun.sleep(CALL_NOW_EVERY_MS + 100);
  expect(voice.nows.slice(1)).toEqual([{ page: { title: "Dashboard", host: "example.com" } }]);
  // Work a chat message asked for is nobody's to hear in a call.
  const chat = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: room.id,
    author: { type: "person", userId: f.owner.id },
    body: "hello",
  });
  await callStep(
    voice,
    { ...ctx, runId: crypto.randomUUID(), triggerMessageId: chat.id },
    tool("desktop_do", "desktop:use"),
  );
  expect(voice.nows).toHaveLength(2);
  // Its work ends with a step still waiting to go out: the step is cleared, once nothing else of its runs there.
  await callStep(voice, ctx, tool("desktop_do", "desktop:use"));
  const mine = eq(schema.agentRuns.triggerMessageId, messageId);
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(mine);
  await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId, status: "canceled" });
  expect(voice.nows.splice(2)).toEqual([{ paused: null }]);
  // Its run's end drops what waited to go out, wherever the call is told.
  await callStep(voice, ctx, tool("browser_do", "browser:use"));
  await callStep(voice, ctx, tool("desktop_do", "desktop:use"));
  await spokenRunEnded(f.db, { ...at, id: runId, triggerMessageId: messageId }, "canceled");
  await Bun.sleep(CALL_NOW_EVERY_MS + 100);
  expect(voice.nows.slice(2)).toEqual([{ step: "Browsing the web" }]);
  // Work a chat message asked for goes on in the same conversation: it isn't the call's, so it holds nothing.
  await f.db.update(schema.agentRuns).set({ triggerMessageId: chat.id }).where(mine);
  await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId, status: "canceled" });
  expect(voice.nows.slice(3)).toEqual([{ step: null, paused: null }]);
  await endCall(calls, call.id, "empty");
}, 15_000);

test("a step says what the tool does and on which site: never an address, what is typed or a person's own app", async () => {
  const { room, call } = await callWithAgent("asks-steps");
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Read the style guide to the end",
  });
  const at = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id, triggerMessageId: messageId };
  /** The step of one call, in a run of its own that was last on `page`. */
  const stepOf = async (tool: Partial<ToolDefinition>, input: Record<string, unknown>, page?: string) => {
    const ctx = { ...at, runId: crypto.randomUUID() };
    if (page) await callPage(voice, ctx, { content: "", browser: { tab: { title: "A page", host: page } } });
    const heard = voice.nows.length;
    await callStep(voice, ctx, tool as ToolDefinition, input);
    if (page) await Bun.sleep(CALL_NOW_EVERY_MS + 50);
    return voice.nows.slice(heard).map((n) => n.step)[0];
  };
  const browser = (name: string) => ({ name, scope: "browser:use" });
  const press = { do: "press", key: "PageDown", count: 3 };
  expect(await stepOf(browser("browser_do"), { steps: [press, press] }, "guide.example.com")).toBe(
    "Pressing keys in guide.example.com",
  );
  const address = "https://ana:pw-not-real@shop.example.com/orders/42?token=not-real";
  const plan = [
    { do: "open", url: address },
    { do: "fill", target: "the Email field", text: "ana@example.com" },
    { do: "click", target: "Send" },
    { do: "wait", until: "sent" },
  ];
  expect(await stepOf(browser("browser_do"), { steps: plan }, "guide.example.com")).toBe(
    "Opening a page, filling in fields, and clicking in shop.example.com",
  );
  expect(await stepOf(browser("browser_open"), { url: address })).toBe("Opening a page in shop.example.com");
  expect(await stepOf(browser("browser_read"), { find: "the total" })).toBe("Reading the page in the browser");
  // A verb nobody knows, or none, says what it said before.
  expect(await stepOf(browser("browser_do"), { steps: [{ do: "dance" }, null] })).toBe("Browsing the web");
  expect(await stepOf(browser("browser_solve"), {})).toBe("Browsing the web");
  const desktop = {
    steps: [
      { do: "open", path: "/home/agent/pay.ods" },
      { do: "type", text: "4200" },
    ],
  };
  expect(await stepOf({ name: "desktop_do", scope: "desktop:use" }, desktop)).toBe(
    "Opening an app and typing on the computer",
  );
  expect(await stepOf({ name: "web_search", scope: "" }, { query: "red chairs" })).toBe("Searching the web");
  expect(await stepOf({ name: "web_fetch", scope: "" }, { url: address })).toBe("Reading a page in shop.example.com");
  const app = { name: "acme_list_orders", scope: "custom:1", connectionId: "c1", connectorLabel: "Acme" };
  expect(await stepOf(app, { customer: "Ana" })).toBe("Using Acme: acme list orders");
  expect(await stepOf({ ...app, ownerUserId: f.owner.id }, {})).toBeUndefined();
  await endCall(calls, call.id, "empty");
}, 15_000);

test("the call hears on whom work stopped and why, and that it goes on, from what is true as it is told", async () => {
  const { call } = await callWithAgent("asks-paused");
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Open the report",
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  if (!run) throw new Error("no run");
  const park = (waits: object[], status: "waiting_input" | "waiting_approval" | "running" = "waiting_input") =>
    f.db
      .update(schema.agentRuns)
      .set({ status, transcript: sql`${JSON.stringify({ pending: { calls: waits } })}::jsonb` })
      .where(eq(schema.agentRuns.id, run.id));
  /** What the call hears as the run stops, and the line said with it. */
  const stops = async (status: "waiting_input" | "waiting_approval" = "waiting_input") => {
    await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: run.id, status });
    return [voice.nows.at(-1)?.paused, voice.said.at(-1)?.text] as const;
  };
  const approval = async (runId: string, afterIds: string[] = []) => {
    const [row] = await f.db
      .insert(schema.approvals)
      .values({
        orgId: f.org.id,
        runId,
        agentId: f.agent.id,
        channelId: call.channelId,
        threadRootId: run.threadRootId,
        toolUseId: "t1",
        tool: "x",
        scope: "",
        params: {},
        actionHash: "hash",
        title: "Send the report",
        ownerUserId: f.owner.id,
        requestedByUserId: f.owner.id,
        expiresAt: new Date(Date.now() + 3600_000),
        afterIds,
      })
      .returning();
    if (!row) throw new Error("no approval");
    return row;
  };
  const [other] = await f.db
    .insert(schema.agentRuns)
    .values({ ...run, id: undefined, triggerMessageId: crypto.randomUUID(), status: "waiting_approval" })
    .returning();
  if (!other) throw new Error("no other run");
  const earlier = await approval(other.id);
  const own = await approval(run.id, [earlier.id]);
  await park([{ toolUseId: "t1", name: "x", approvalId: own.id }], "waiting_approval");
  expect((await stops("waiting_approval"))[0]).toEqual({ on: "approval", text: null });
  // Approved, but held behind the request asked before it: the person has nothing left to say to this one.
  await f.db
    .update(schema.approvals)
    .set({ status: "approved", decidedAt: new Date() })
    .where(eq(schema.approvals.id, own.id));
  await executeRun({ ...f.jobDeps, calls }, run.id, { finalAttempt: false });
  const [kept] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(kept?.status).toBe("waiting_approval");
  expect(voice.nows.at(-1)).toEqual({ paused: null });
  await f.db.delete(schema.agentRuns).where(eq(schema.agentRuns.id, other.id));

  const [machine] = await f.db
    .insert(schema.machines)
    .values({ orgId: f.org.id, name: "VM", pairedByUserId: f.owner.id, kind: "managed" })
    .returning();
  const [question] = await f.db
    .insert(schema.agentQuestions)
    .values({
      orgId: f.org.id,
      runId: run.id,
      agentId: f.agent.id,
      channelId: call.channelId,
      toolUseId: "t2",
      text: `Which report?${" Say it.".repeat(80)}`,
      expiresAt: new Date(Date.now() + 3600_000),
    })
    .returning();
  if (!machine || !question) throw new Error("no rows");
  await park([{ toolUseId: "t2", name: "ask_user", questionId: question.id }]);
  const [asked] = await stops();
  expect(asked?.on).toBe("question");
  expect(asked?.text).toStartWith("Which report? Say it.");
  expect(asked?.text?.length).toBeLessThanOrEqual(300);
  // Taken back while something else of it still waits: only that is left.
  await f.db.update(schema.agentQuestions).set({ status: "canceled" }).where(eq(schema.agentQuestions.id, question.id));
  await park([{ toolUseId: "t3", name: "request_secret", secretRequestId: crypto.randomUUID() }]);
  await callPauseChanged(calls, run);
  expect(voice.nows.at(-1)).toEqual({ paused: { on: "other", text: null } });

  // A person has its computer: that, and never a question, whatever the control is called in the run.
  const [taken] = await f.db
    .insert(schema.browserHandoffs)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      machineId: machine.id,
      screen: "desktop",
      kind: "takeover",
      status: "active",
      controllerUserId: f.owner.id,
      callId: call.id,
      expiresAt: new Date(Date.now() + 3600_000),
    })
    .returning();
  if (!taken) throw new Error("no handoff");
  const handoff = (set: Partial<typeof schema.browserHandoffs.$inferInsert>) =>
    f.db.update(schema.browserHandoffs).set(set).where(eq(schema.browserHandoffs.id, taken.id));
  await park([{ toolUseId: "t4", name: "browser_do", waitId: taken.id }]);
  const [owner] = await f.db.select().from(schema.users).where(eq(schema.users.id, f.owner.id));
  expect(await stops()).toEqual([{ on: "control", text: owner?.name ?? "" }, ""]);
  // Handed back a moment before the run stopped: nothing is asked of anyone.
  await handoff({ status: "done" });
  expect(await stops()).toEqual([null, ""]);
  // Taken outside this call: who has it is that person's own.
  await handoff({ status: "active", callId: null });
  expect((await stops())[0]).toEqual({ on: "control", text: null });
  await handoff({ status: "pending", kind: "ask", controllerUserId: null, instructions: "Sign in to the shop" });
  expect((await stops())[0]).toEqual({ on: "other", text: "Sign in to the shop" });

  // It goes on; and a line told late, once it did, says so too.
  await park([], "running");
  await callPauseChanged(calls, run);
  expect(voice.nows.at(-1)).toEqual({ paused: null });
  expect((await stops())[0]).toBeNull();
  // Parked on its plan it waits on nobody.
  await f.db
    .update(schema.agentRuns)
    .set({ status: "waiting_input", transcript: { waitingForBrain: { code: "plan_limit" } } })
    .where(eq(schema.agentRuns.id, run.id));
  await handoff({ status: "expired" });
  await callPauseChanged(calls, run);
  expect(voice.nows.at(-1)).toEqual({ paused: null });

  // Stopped from the app while it waits, with nobody running it: the call hears its end.
  await park([{ toolUseId: "t5", name: "x", approvalId: crypto.randomUUID() }], "waiting_approval");
  await cancelRun(f, f.owner.id, f.org.id, run.id);
  const [end] = await f.db
    .select()
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `call.say:${run.id}:canceled`));
  expect(end?.payload).toMatchObject({ callId: call.id, status: "canceled" });
  await endCall(calls, call.id, "empty");
  await f.db.delete(schema.browserHandoffs).where(eq(schema.browserHandoffs.id, taken.id));
  await f.db.delete(schema.machines).where(eq(schema.machines.id, machine.id));
});

test("a screen someone asked for stays when the agent's work ends; one only its work opened leaves", async () => {
  await onDesktopComputer();
  const { room, call } = await callWithAgent("asks-keeps-screen");
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id, runId: "" } as ToolContext;
  const share = (await createCallVoiceToolSource(calls).tools(ctx)).find((t) => t.name === "share_call_screen");
  if (!share) throw new Error("not listed in the call");
  let work = 0;
  /** Whether its screen still shows after a piece of work on its desktop for the call, and the minute after it. */
  const staysAfterWork = async (during?: () => Promise<unknown>) => {
    const { messageId } = await voiceHandoff(calls, {
      callId: call.id,
      agentId: f.agent.id,
      speaker: `u:${f.owner.id}`,
      text: "Open the dashboard for us",
    });
    const runId = crypto.randomUUID();
    await callScreenInUse(voice, { ...ctx, runId, triggerMessageId: messageId }, "desktop_click");
    await applyVoiceEvents(calls, [screenEvent(`work-${work++}`, call.id, true)]);
    await during?.();
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.agentId, f.agent.id));
    await callScreenIdle(calls, { orgId: f.org.id, callId: call.id, agentId: f.agent.id, runId });
    const on = voice.shared.at(-1)?.on === true;
    if (!on) await applyVoiceEvents(calls, [screenEvent(`off-${work}`, call.id, false)]);
    return on;
  };
  expect(await staysAfterWork()).toBe(false);
  // Asked for before the work, through as many pieces of work as follow.
  expect((await share.execute({ show: true }, ctx)).isError).toBeFalsy();
  expect(await staysAfterWork()).toBe(true);
  expect(await staysAfterWork()).toBe(true);
  // Turned on by the voice service itself.
  await applyVoiceEvents(calls, [screenEvent("off", call.id, false), screenEvent("talker", call.id, true)]);
  expect(await staysAfterWork()).toBe(true);
  await applyVoiceEvents(calls, [screenEvent("talker-off", call.id, false)]);
  // Asked for while its work already had it open: by the agent's tool, or said by the voice service.
  expect(await staysAfterWork(() => share.execute({ show: true }, ctx))).toBe(true);
  await applyVoiceEvents(calls, [screenEvent("gone", call.id, false)]);
  expect(await staysAfterWork(() => applyVoiceEvents(calls, [screenEvent("said", call.id, true, true)]))).toBe(true);
  await endCall(calls, call.id, "empty");
});

test("while a person controls its computer the agent's screen stays and every agent is told; handed back, it leaves", async () => {
  await onDesktopComputer();
  const { room, call } = await callWithAgent("asks-controlled");
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id, runId: "" } as ToolContext;
  const share = (await createCallVoiceToolSource(calls).tools(ctx)).find((t) => t.name === "share_call_screen");
  if (!share) throw new Error("not listed in the call");
  await applyVoiceEvents(calls, [
    screenEvent("work-on", call.id, true),
    {
      id: "owner-in",
      type: "participant",
      callId: call.id,
      identity: `u:${f.owner.id}`,
      joined: true,
      at: new Date().toISOString(),
    },
  ]);
  // Asked for, with nothing on it: the person takes control while its browser is opening, to open something themselves.
  await setScreenBy(f.db, call.id, f.agent.id, "ask");
  const { hub, ops, desk } = deskHub({ hasWindow: false, opens: false });
  const { call: answer } = hub;
  const take = () => startTakeover(calls, f.owner.id, f.org.id, f.agent.id, null, "desktop", false, call.id);
  let taking: ReturnType<typeof take> | undefined;
  hub.call = (async (id, req) => {
    if (req.op === "browser.batch") {
      taking ??= take();
      await taking;
    }
    return answer(id, req);
  }) as MachineCaller["call"];
  await showAskedScreen({ ...calls, hub }, { id: call.id, orgId: f.org.id, channelId: room.id }, f.agent.id);
  expect(voice.shared).toEqual([]);
  if (!taking) throw new Error("its browser wasn't opened");
  const taken = await taking;
  const idle = { orgId: f.org.id, callId: call.id, agentId: f.agent.id, runId: crypto.randomUUID() };
  expect((await share.execute({ show: false }, ctx)).isError).toBe(true);
  ops.length = 0;
  desk.opens = true;
  const again = (await createCallVoiceToolSource({ ...calls, hub }).tools(ctx)).find(
    (t) => t.name === "share_call_screen",
  );
  expect((await again?.execute({ show: true }, ctx))?.isError).toBeFalsy();
  expect(voice.shared.splice(0)).toEqual([{ callId: call.id, agentId: f.agent.id, on: true }]);
  // Never a browser window over what they do there.
  expect(ops).not.toContain("browser.batch");
  const seat = and(eq(schema.callParticipants.callId, call.id), eq(schema.callParticipants.agentId, f.agent.id));
  await f.db.update(schema.callParticipants).set({ screenBy: "work" }).where(seat);
  await callScreenIdle(calls, idle);
  expect(voice.shared).toEqual([]);

  /** What the talker of an agent reads before it speaks. */
  const notesOf = async (agentId: string) => {
    const messages = [{ role: "user" as const, content: "Can you open the report?" }];
    await voiceReply(calls, { callId: call.id, agentId, system: "You talk.", messages, maxTokens: 200 }, () => {});
    return JSON.stringify(f.provider.calls.at(-1)?.request.messages.at(-1)?.content);
  };
  const [other] = await f.db
    .insert(schema.agents)
    .values({ orgId: f.org.id, name: "Rui", handle: "rui", role: "Ops", model: f.agent.model })
    .returning();
  if (!other) throw new Error("no agent");
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, other.id);
  expect(await notesOf(f.agent.id)).toContain("is in control of your computer now");
  expect(await notesOf(other.id)).toContain(`is in control of ${f.agent.name}'s computer now`);

  // Its work came to need that computer: it waits for the hand back, and there is nothing to do in the chat.
  const work = { callId: call.id, agentId: f.agent.id, speaker: `u:${f.owner.id}`, text: "Open the report" };
  const { messageId } = await voiceHandoff(calls, work);
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  if (!run) throw new Error("no run");
  await f.db.update(schema.browserHandoffs).set({ runId: run.id }).where(eq(schema.browserHandoffs.id, taken.id));
  const waits = async () => {
    await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: run.id, status: "waiting_input" });
    return voice.said.at(-1)?.text;
  };
  expect(await waits()).toBe("");
  await f.db.update(schema.browserHandoffs).set({ runId: null }).where(eq(schema.browserHandoffs.id, taken.id));
  expect(await waits()).toContain("in the chat");
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, run.id));

  await finishHandoff(calls, f.owner.id, f.org.id, taken.id, { result: "done" });
  expect(await notesOf(f.agent.id)).not.toContain("in control of");
  const [off] = await f.db
    .select()
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `call.screen_off:${taken.id}`));
  expect(off?.kind).toBe("call.screen_off");
  await callScreenIdle(calls, idle);
  expect(voice.shared.at(-1)).toEqual({ callId: call.id, agentId: f.agent.id, on: false });
  await endCall(calls, call.id, "empty");
});

test("the apps hear that an agent's screen was asked for, also when its work had it on already", async () => {
  await onDesktopComputer();
  const { room, call } = await callWithAgent("asks-who-asked");
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id, runId: "" } as ToolContext;
  const share = (await createCallVoiceToolSource(calls).tools(ctx)).find((t) => t.name === "share_call_screen");
  if (!share) throw new Error("not listed in the call");
  const heard: unknown[] = [];
  f.pubsub.subscribe(channelTopic(room.id), (e) => {
    if (e.type !== "call.updated") return;
    const { participants } = (e as unknown as { call: { participants: { id: string }[] } }).call;
    heard.push(participants.find((p) => p.id === f.agent.id));
  });
  await setScreenBy(f.db, call.id, f.agent.id, "work");
  await applyVoiceEvents(calls, [screenEvent("who-work", call.id, true)]);
  expect(heard.at(-1)).toMatchObject({ screenOn: true, screenAsked: false });
  // By the agent's own tool: the voice service has nothing new to say.
  await share.execute({ show: true }, ctx);
  expect(heard.at(-1)).toMatchObject({ screenOn: true, screenAsked: true });
  await applyVoiceEvents(calls, [screenEvent("who-stop", call.id, false, true)]);
  expect(heard.at(-1)).toMatchObject({ screenOn: false, screenAsked: false });
  // Said by the voice service, of a screen it had turned on by itself.
  await applyVoiceEvents(calls, [
    screenEvent("who-again", call.id, true, true),
    screenEvent("who-gone", call.id, false),
    screenEvent("who-self", call.id, true),
  ]);
  expect(heard.at(-1)).toMatchObject({ screenOn: true, screenAsked: false });
  await applyVoiceEvents(calls, [screenEvent("who-said", call.id, true, true)]);
  expect(heard.at(-1)).toMatchObject({ screenOn: true, screenAsked: true });
  await endCall(calls, call.id, "empty");
});

test("a screen someone asked off stays off through the agent's work, until someone asks for it again", async () => {
  await onDesktopComputer();
  const { room, call } = await callWithAgent("asks-stop-sticks");
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id, runId: "" } as ToolContext;
  const share = (await createCallVoiceToolSource(calls).tools(ctx)).find((t) => t.name === "share_call_screen");
  if (!share) throw new Error("not listed in the call");
  /** A new piece of work asked out loud uses its desktop: how many times its screen was turned on or off by then. */
  const work = async () => {
    const { messageId } = await voiceHandoff(calls, {
      callId: call.id,
      agentId: f.agent.id,
      speaker: `u:${f.owner.id}`,
      text: "Check the totals",
    });
    await callScreenInUse(voice, { ...ctx, runId: crypto.randomUUID(), triggerMessageId: messageId }, "desktop_click");
    return voice.shared.length;
  };
  expect(await work()).toBe(1);
  await applyVoiceEvents(calls, [screenEvent("on", call.id, true)]);
  // Stopped with the agent's own tool: the service then says it is off, and the next work leaves it so.
  await share.execute({ show: false }, ctx);
  await applyVoiceEvents(calls, [screenEvent("off", call.id, false)]);
  expect(await work()).toBe(2);
  // The agent can't bring it back on its own either: only for a new ask.
  expect((await share.execute({ show: true }, ctx)).isError).toBe(true);
  expect(voice.shared).toHaveLength(2);
  expect((await share.execute({ show: true, asked_again: true }, ctx)).isError).toBeFalsy();
  expect(voice.shared.at(-1)).toMatchObject({ on: true });
  await applyVoiceEvents(calls, [screenEvent("on-2", call.id, true)]);
  // Stopped out loud: the service itself says someone asked. What its work turned on meanwhile goes off again.
  await applyVoiceEvents(calls, [screenEvent("said-off", call.id, false, true), screenEvent("late", call.id, true)]);
  expect(voice.shared).toHaveLength(4);
  expect(voice.shared.at(-1)).toMatchObject({ on: false });
  await applyVoiceEvents(calls, [screenEvent("late-off", call.id, false)]);
  expect(await work()).toBe(4);
  // Asked for again out loud, then off for another reason: its work may show it again.
  await applyVoiceEvents(calls, [screenEvent("said-on", call.id, true, true), screenEvent("gone", call.id, false)]);
  expect(await work()).toBe(5);
  await applyVoiceEvents(calls, [screenEvent("gone-2", call.id, false)]);
  // Asked off just as its work turns it on: the stop holds, whichever reaches the service last.
  await setScreenBy(f.db, call.id, f.agent.id, null);
  const shareAgent = voice.shareAgent;
  voice.shareAgent = async (...args) => {
    voice.shareAgent = shareAgent;
    await applyVoiceEvents(calls, [screenEvent("said-off-2", call.id, false, true)]);
    await shareAgent(...args);
  };
  expect(await work()).toBe(7);
  expect(voice.shared.at(-1)).toMatchObject({ on: false });
  // Its work's own end never undoes a stop.
  await setScreenBy(f.db, call.id, f.agent.id, null);
  expect(await work()).toBe(7);
  await endCall(calls, call.id, "empty");
});

test("whether its browser shows in a call is asked of the browser its work there uses", async () => {
  await onDesktopComputer();
  const { room, call } = await callWithAgent("asks-which-browser");
  const at = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id };
  const set = (values: Partial<typeof schema.agents.$inferInsert>) =>
    f.db.update(schema.agents).set(values).where(eq(schema.agents.id, f.agent.id));
  const [other] = await f.db.insert(schema.machines).values({ orgId: f.org.id, name: "Old" }).returning();
  // Its browser last ran on a computer it left: its work in the call opens it on its own.
  await set({ browserMachineId: other?.id ?? null });
  expect(await callScreenShows(at)).toBe(true);
  expect((await voiceContext(calls, call.id, f.agent.id)).agent.screen).toBe(true);
  // A shared profile's browser is on no desktop: the tile would show an empty one.
  const [profile] = await f.db
    .insert(schema.browserProfiles)
    .values({ orgId: f.org.id, name: "Shop", machineId: other?.id as string })
    .returning();
  await set({ browserProfileId: profile?.id ?? null });
  expect(await callScreenShows(at)).toBe(false);
  await set({ browserMachineId: null, browserProfileId: null });
  await endCall(calls, call.id, "empty");
});

test("an agent that may use its browser alone shows it in a call; what's off is said, with the card that turns it on", async () => {
  const machine = await onDesktopComputer();
  await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.agentId, f.agent.id));
  const at = { db: f.db, orgId: f.org.id, agentId: f.agent.id };
  const { room, call } = await callWithAgent("asks-browser-alone");
  const ctx = { ...at, channelId: room.id, runId: "" } as ToolContext;
  const share = (await createCallVoiceToolSource(calls).tools(ctx)).find((t) => t.name === "share_call_screen");
  if (!share) throw new Error("not listed in the call");
  const showable: boolean[] = [];
  const reply = async () => {
    await voiceReply(
      calls,
      {
        callId: call.id,
        agentId: f.agent.id,
        system: "In a call.",
        messages: [{ role: "user", content: "Can you show us your screen?" }],
        maxTokens: 50,
      },
      (_text, screen) => showable.push(screen),
    );
    return JSON.stringify(f.provider.calls.at(-1)?.request.messages.at(-1)?.content);
  };
  // Everything of its computer is off for it: the browser is asked for, by the card a person decides.
  const asked = await share.execute({ show: true }, ctx);
  expect(asked.isError).toBe(true);
  expect(asked.content).toContain('permission "browser:use"');
  expect(await reply()).toContain(CALL_SCREEN_OFF_NOTE.permission.slice(0, 60));
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "browser:use" }]);
  // Granted: it goes on, with no permission to use the desktop itself.
  expect((await share.execute({ show: true }, ctx)).isError).toBeFalsy();
  expect(voice.shared.at(-1)).toMatchObject({ on: true });
  expect(showable.at(-1)).toBe(false);
  expect(await reply()).not.toContain("Your screen can't show");
  // The voice service hears of it with the answer itself: it read its context as the agent joined.
  expect(showable.at(-1)).toBe(true);
  const watched = () => desktopTarget(f.db, { isLocal: () => true }, f.org.id, f.agent.id, "desktop", f.owner.id);
  expect(await watched()).toMatchObject({ machineId: machine.id });
  expect(await agentUsesScreen(f.db, f.org.id, f.agent.id, "desktop")).toBe(false);
  // Watched only: nobody is offered control the agent's own permissions refuse.
  expect(await desktopStatus({ db: f.db }, f.owner.id, f.org.id, f.agent.id)).toMatchObject({
    controlRefusal: null,
    canControl: false,
  });
  // The desktop switched off on the computer: its reply carries the card that turns it on.
  const access = machine.access as NonNullable<typeof machine.access>;
  await f.db
    .update(schema.machines)
    .set({ access: { ...access, tools: { ...access.tools, desktop: false } } })
    .where(eq(schema.machines.id, machine.id));
  expect((await share.execute({ show: true }, ctx)).data).toEqual({
    toolOff: { machineId: machine.id, tool: "desktop" },
  });
  await f.db.update(schema.machines).set({ access }).where(eq(schema.machines.id, machine.id));
  await endCall(calls, call.id, "empty");
  // Out of the call its browser is out of sight again, and nobody watches a desktop it may not use.
  expect(await browserOnDesktop(f.db, f.org.id, f.agent.id)).toBe(false);
  expect(await watched()).toMatchObject({ reason: "no_desktop" });
});

test("told to stop, an agent stops what it was asked in the call: nothing else of its, and only for who may", async () => {
  const { room, call } = await callWithAgent("asks-stop-work");
  const bia = await addMember(f.db, f.org.id, "member", "bia-stops");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: bia.id });
  await startOrJoinCall(calls, bia.id, f.org.id, room.id);
  const ask = (text: string) =>
    voiceHandoff(calls, { callId: call.id, agentId: f.agent.id, speaker: `u:${f.owner.id}`, text });
  const runs = async () => f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.channelId, room.id));
  const stop = (userId: string) =>
    voiceControl(calls, { callId: call.id, agentId: f.agent.id, speaker: `u:${userId}`, action: "stop_work" });
  // Nothing of it runs: done already.
  await stop(f.owner.id);
  const { messageId } = await ask("Compare the two reports");
  const [run] = await runs();
  if (!run) throw new Error("no run");
  expect(run.triggerMessageId).toBe(messageId);
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
  // Said while it works, and not read yet.
  await ask("And the third one");
  // Bia didn't ask for it and may not stop this agent.
  await expect(stop(bia.id)).rejects.toMatchObject({ code: "run.cancel_forbidden" });
  await stop(f.owner.id);
  const after = await runs();
  expect(after).toHaveLength(1);
  expect(after[0]?.status).toBe("canceled");
  expect(after[0]?.pendingMessageIds).toEqual([]);
  // What they ask for in its place is work of its own.
  const instead = await ask("Compare the two budgets");
  expect(await runs()).toHaveLength(2);
  expect((await runs()).find((r) => r.triggerMessageId === instead.messageId)?.status).toBe("queued");
  await stop(f.owner.id);
  // What a member asked is theirs to stop, and only in this call: its work for another one goes on.
  const other = await callWithAgent("asks-stop-other");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: other.room.id, userId: bia.id });
  await startOrJoinCall(calls, bia.id, f.org.id, other.room.id);
  const elsewhere = await voiceHandoff(calls, {
    callId: other.call.id,
    agentId: f.agent.id,
    speaker: `u:${bia.id}`,
    text: "Check the totals",
  });
  const hers = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${bia.id}`,
    text: "Check the dates",
  });
  await stop(bia.id);
  const statusOf = async (messageId: string) =>
    (await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId)))[0]?.status;
  expect(await statusOf(hers.messageId)).toBe("canceled");
  expect(await statusOf(elsewhere.messageId)).toBe("queued");
  await endCall(calls, other.call.id, "empty");
  await endCall(calls, call.id, "empty");
});

test("an agent's work calls someone into the call as who asked, and one already there is left as they are", async () => {
  const { room, call } = await callWithAgent("asks-invite");
  const bia = await addMember(f.db, f.org.id, "member", "bia-invited");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: bia.id });
  const invited = async () =>
    (await f.db.select().from(schema.callParticipants).where(eq(schema.callParticipants.callId, call.id))).find(
      (p) => p.userId === bia.id,
    );
  const at = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id } as ToolContext;
  const source = createCallVoiceToolSource(calls);
  const names = async (ctx: ToolContext) => (await source.tools(ctx)).map((t) => t.name);
  // Nobody asked for this run in their own words: no tool.
  expect(await names({ ...at, runId: "" })).not.toContain("invite_to_call");
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Call them in",
  });
  const ctx = { ...at, runId: "", triggerMessageId: messageId };
  const invite = (await source.tools(ctx)).find((t) => t.name === "invite_to_call");
  if (!invite) throw new Error("not listed for the person's own ask");
  const [person] = await f.db.select().from(schema.users).where(eq(schema.users.id, bia.id));
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  expect((await invite.execute({ name: person?.name }, ctx)).isError).toBeFalsy();
  expect(await invited()).toMatchObject({ state: "ringing", invitedByUserId: f.owner.id });
  // The agent itself is in the call: asked by voice or from the app, it stays in.
  const again = await invite.execute({ name: agent?.name }, ctx);
  expect([again.isError, again.content]).toEqual([true, `${agent?.name} is already in this call`]);
  let sent = 0;
  const add = voice.addAgent;
  voice.addAgent = (...args) => {
    sent++;
    return add(...args);
  };
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  expect(sent).toBe(0);
  const seats = await f.db.select().from(schema.callParticipants).where(eq(schema.callParticipants.callId, call.id));
  expect(seats.find((p) => p.agentId === f.agent.id)?.state).toBe("in");
  // A name that is nobody's is said back.
  expect((await invite.execute({ name: "Zyx Nobody" }, ctx)).isError).toBe(true);
  await endCall(calls, call.id, "empty");
});

test("work asked out loud stays off the background while the call waits to hear it", async () => {
  const { call } = await callWithAgent("asks-long");
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Compare the two reports",
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  if (!run) throw new Error("no run");
  expect(await workEligible(f.db, run)).toBe(false);
  // Nobody hears it there anymore: long work as in any conversation.
  await endCall(calls, call.id, "empty");
  expect(await workEligible(f.db, run)).toBe(true);
});

/** Agent messages in the call's conversation other than notices: what people read in its chat. */
const chatOf = async (channelId: string) =>
  (
    await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, channelId), eq(schema.messages.authorType, "agent")))
  ).filter((m) => !m.meta.notice);

test("an answer said whole stays out of the call's chat: the call says it, and posts it only if it can't", async () => {
  const { room, call } = await callWithAgent("asks-quiet");
  const handlers = createJobHandlers({ ...f.jobDeps, calls });
  const events: RealtimeEvent[] = [];
  f.pubsub.subscribe(channelTopic(room.id), (e) => events.push(e));
  const { messageId } = await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Can you check the build?",
  });
  expect(events.find((e) => e.type === "agent.thinking")).toMatchObject({ background: true });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  if (!run) throw new Error("no run");
  // Its work shows on the call's tile, never as a working row in the conversation, nor as a line on the way there.
  expect((await activeRunsIn(f.db, f.org.id, room.id)).find((r) => r.runId === run.id)?.background).toBe(true);
  expect(await sayNowApplies(f.db, run)).toBe(false);
  await drainOutbox(f.db, handlers);
  // The run's own "thinking" says so too: a device that missed the delivery's event makes no row from it.
  const thinking = events.filter((e) => e.type === "agent.thinking");
  expect(thinking.length).toBeGreaterThan(1);
  for (const e of thinking) expect(e).toMatchObject({ background: true });
  expect(await chatOf(room.id)).toEqual([]);
  expect(voice.said.at(-1)).toMatchObject({ callId: call.id, agentId: f.agent.id, text: "Sure.", unposted: true });
  expect(voice.said.at(-1)?.askedBy).toBe(`u:${f.owner.id}`);
  // The job ran after the agent left: its answer is posted where it was asked, as the run's.
  await f.db
    .update(schema.callParticipants)
    .set({ state: "left" })
    .where(and(eq(schema.callParticipants.callId, call.id), eq(schema.callParticipants.agentId, f.agent.id)));
  const said = voice.said.length;
  await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: run.id, text: "Sure." });
  expect(voice.said).toHaveLength(said);
  expect((await chatOf(room.id)).map((m) => [m.body, m.agentRunId])).toEqual([["Sure.", run.id]]);
  await endCall(calls, call.id, "empty");
  // The voice service posts one it didn't say as the agent leaves or the call ends: still taken.
  await voiceChat(calls, { callId: call.id, agentId: f.agent.id, text: "The build is green." });
  expect((await chatOf(room.id)).map((m) => m.body)).toContain("The build is green.");
});

test("an answer that needs a switch turned on goes to the call's chat with its card, however short", async () => {
  const machine = await onDesktopComputer();
  const access = machine.access as NonNullable<typeof machine.access>;
  await f.db
    .update(schema.machines)
    .set({ access: { ...access, tools: { ...access.tools, desktop: false } } })
    .where(eq(schema.machines.id, machine.id));
  const { room, call } = await callWithAgent("asks-switch-card");
  const tools = createToolGateway({ sources: [createCallVoiceToolSource(calls)] });
  await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Can we see your screen?",
  });
  await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, tools, calls }));
  const [reply] = await chatOf(room.id);
  expect(reply?.body).toBe("The desktop is off on my computer.");
  expect(reply?.meta.toolOff).toEqual({ machineId: machine.id, tool: "desktop" });
  await f.db.update(schema.agents).set({ machineId: null }).where(eq(schema.agents.id, f.agent.id));
  await endCall(calls, call.id, "empty");
});

test("an answer with a link goes to the chat, its spoken lines to the call; a call that ended gets it all posted", async () => {
  const { room, call } = await callWithAgent("asks-link");
  const handlers = createJobHandlers({ ...f.jobDeps, calls });
  await voiceHandoff(calls, {
    callId: call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Please send me the link to the report",
  });
  await drainOutbox(f.db, handlers);
  expect((await chatOf(room.id)).map((m) => m.body)).toEqual(["It's in the chat now.\n\nhttps://example.com/report"]);
  expect(voice.said.at(-1)).toMatchObject({ callId: call.id, agentId: f.agent.id, text: "It's in the chat now." });
  expect(voice.said.at(-1)?.unposted).toBeUndefined();

  const later = await callWithAgent("asks-ended");
  await voiceHandoff(calls, {
    callId: later.call.id,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Can you check the build?",
  });
  await endCall(calls, later.call.id, "empty");
  await drainOutbox(f.db, handlers);
  expect((await chatOf(later.room.id)).map((m) => m.body)).toEqual(["Sure."]);
  await endCall(calls, call.id, "empty");
});

test("words asked for in the chat go there alone, their spoken line to the call; all of it is posted once nobody hears it", async () => {
  const { room, call } = await callWithAgent("asks-write");
  const handlers = createJobHandlers({ ...f.jobDeps, calls });
  const ask = (callId: string) =>
    voiceHandoff(calls, {
      callId,
      agentId: f.agent.id,
      speaker: `u:${f.owner.id}`,
      text: "Can you write the plan here?",
    });
  const { messageId } = await ask(call.id);
  await drainOutbox(f.db, handlers);
  const plan = "Freeze on Tuesday, then the release on Friday.";
  expect((await chatOf(room.id)).map((m) => m.body)).toEqual([plan]);
  expect(voice.said.at(-1)).toMatchObject({ callId: call.id, text: "It's in the chat.", unposted: true });
  // The agent left before its line was said: what it says may be more than "it's there", so it is posted too.
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  await f.db
    .update(schema.callParticipants)
    .set({ state: "left" })
    .where(and(eq(schema.callParticipants.callId, call.id), eq(schema.callParticipants.agentId, f.agent.id)));
  const at = { callId: call.id, agentId: f.agent.id, runId: run?.id ?? "" };
  await sayRunAnswer(calls, { ...at, text: "It's in the chat: two weeks in all." });
  expect((await chatOf(room.id)).map((m) => m.body)).toEqual([plan, "It's in the chat: two weeks in all."]);
  await endCall(calls, call.id, "empty");

  const later = await callWithAgent("asks-write-ended");
  await ask(later.call.id);
  await endCall(calls, later.call.id, "empty");
  await drainOutbox(f.db, handlers);
  expect((await chatOf(later.room.id)).map((m) => m.body)).toEqual([`It's in the chat.\n\n${plan}`]);
});

test("where an answer goes: the voice, the chat or both", async () => {
  const { call } = await callWithAgent("asks-where");
  const goes = (text: string, more: { confidential?: boolean; keep?: boolean } = {}) =>
    callAnswer(f.db, { callId: call.id, agentId: f.agent.id, text, confidential: false, keep: false, ...more });
  expect(await goes("It's green.")).toEqual({ say: "It's green.", post: "" });
  expect(await goes("It's green.\n---")).toEqual({ say: "It's green.", post: "" });
  expect(await goes("It's green.", { keep: true })).toEqual({ say: null, post: "It's green." });
  expect(await goes("The link is there.\n\n---\nhttps://example.com", { keep: true })).toEqual({
    say: "The link is there.",
    post: "https://example.com",
  });
  expect(await goes("It's there.\n---\nThe plan.", { confidential: true })).toEqual({
    say: null,
    post: "It's there.\n\nThe plan.",
  });
  // Only for the chat, with nothing to say: posted, never held back.
  expect(await goes("---\nThe plan.")).toEqual({ say: null, post: "The plan." });
  // A code block's own line of dashes splits nothing.
  const code = "Here it is:\n\n```yaml\n---\nname: demo\n```";
  expect(await goes(code)).toEqual({ say: null, post: code });
  await endCall(calls, call.id, "empty");
});

test("said whole: plain lines only, nothing confidential", () => {
  expect(saidWhole("Sure, it's done.", {})).toBe(true);
  expect(saidWhole("It's done.\n\nThe build took four minutes.", {})).toBe(true);
  expect(saidWhole("It's done.\n\n- build: ok\n- tests: ok", {})).toBe(false);
  expect(saidWhole("It's done, see https://example.com/build", {})).toBe(false);
  expect(saidWhole("It's done.", { confidential: true })).toBe(false);
});

test("a computer turn says it works for a live call, long work too, until the call ends; it waits behind nobody's", async () => {
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Done." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    calls,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const { room, call } = await callWithAgent("asks-first");
  const ask = async () => {
    const { messageId } = await voiceHandoff(calls, {
      callId: call.id,
      agentId: f.agent.id,
      speaker: `u:${f.owner.id}`,
      text: "Can you open the build page?",
    });
    return and(eq(schema.agentRuns.triggerMessageId, messageId), eq(schema.agentRuns.agentId, f.agent.id));
  };
  const turnOf = async () => {
    const before = seen.length;
    await drainOutbox(f.db, handlers);
    expect(seen).toHaveLength(before + 1);
    const { inCall, personWaiting } = seen.at(-1) ?? {};
    return { inCall, personWaiting };
  };

  // A person's turn the computer refused for room is first in its line.
  const waiting = await post(f, "@dev any news?");
  await f.db.delete(schema.outbox);
  const line = { roomPeople: true, roomWaitSince: 1, waitingForBrain: { code: "busy", waitId: "w1" } };
  const refused = eq(schema.agentRuns.triggerMessageId, waiting.id);
  await f.db
    .update(schema.agentRuns)
    .set({ status: "waiting_input", waitingMachineId: machineId, transcript: sql`${JSON.stringify(line)}::jsonb` })
    .where(refused);
  await ask();
  expect(await turnOf()).toEqual({ inCall: true, personWaiting: true });
  await f.db.update(schema.agentRuns).set({ status: "canceled", waitingMachineId: null }).where(refused);
  await f.db.delete(schema.outbox);

  // Moved to the background, the call still waits on it.
  const long = await ask();
  const [work] = await f.db
    .insert(schema.agentWorks)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: room.id,
      anchorMessageId: Bun.randomUUIDv7(),
      ownThread: true,
      title: "Build page",
      status: "live",
      how: "agent",
      lastUpdateAt: new Date(),
    })
    .returning();
  await f.db.update(schema.agentRuns).set({ workId: work?.id }).where(long);
  expect(await turnOf()).toEqual({ inCall: true, personWaiting: true });

  await post(f, "@dev and the tests?");
  expect(await turnOf()).toEqual({ inCall: undefined, personWaiting: true });

  await ask();
  await endCall(calls, call.id, "empty");
  expect((await turnOf()).inCall).toBeUndefined();
});

/** Another person in the call, a member of its room. */
async function joinedBy(room: { id: string }, name: string) {
  const person = await addMember(f.db, f.org.id, "member", name);
  await f.db.update(schema.users).set({ locale: "en" }).where(eq(schema.users.id, person.id));
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: person.id });
  await startOrJoinCall(calls, person.id, f.org.id, room.id);
  return person;
}

const askAs = async (callId: string, userId: string, text: string) =>
  (await voiceHandoff(calls, { callId, agentId: f.agent.id, speaker: `u:${userId}`, text })).messageId;

const runsIn = (channelId: string) =>
  f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.channelId, channelId))
    .orderBy(schema.agentRuns.createdAt);

const setRun = (id: string, set: Partial<typeof schema.agentRuns.$inferInsert>) =>
  f.db.update(schema.agentRuns).set(set).where(eq(schema.agentRuns.id, id));

const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
};

test("a second ask to an agent already at work is handed to its turn live, as a message sent to it", async () => {
  const { room, call } = await callWithAgent("asks-live");
  const first = await askAs(call.id, f.owner.id, "Compare the two reports");
  const [run] = await runsIn(room.id);
  if (!run) throw new Error("no run");
  await setRun(run.id, { status: "running" });
  const steered: RealtimeEvent[] = [];
  const off = f.pubsub.subscribe(steerTopic(run.id), (e) => void steered.push(e));
  const second = await askAs(call.id, f.owner.id, "Not that one, the newer one");
  await until(() => steered.length > 0);
  off();
  expect(steered).toEqual([expect.objectContaining({ type: "run.steer", runId: run.id, messageId: second })]);
  expect(await runsIn(room.id)).toHaveLength(1);
  expect(first).not.toBe(second);
  const [notice] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, second));
  const read = (notice?.meta.notice as { text: string } | undefined)?.text;
  expect(read).toContain("Not that one, the newer one");
  expect(read).toMatch(/changes or corrects something they asked you before in this call.* takes that one's place/);
  expect(read).toContain("If it is something else, do both");
  await endCall(calls, call.id, "empty");
});

test("a run another agent's reply woke speaks in the call its work began in, only while that call hears it", async () => {
  const { room, call } = await callWithAgent("asks-goes-on");
  await askAs(call.id, f.owner.id, "Ask the designer for the logo");
  const [asked] = await runsIn(room.id);
  if (!asked) throw new Error("no run");
  await setRun(asked.id, { status: "done" });
  const reply = async (runId: string, agentId = f.agent.id) => {
    const { runs } = await f.db.transaction((tx) =>
      deliverNotice(tx, {
        orgId: f.org.id,
        agentId,
        channelId: room.id,
        threadId: null,
        hop: 1,
        stretchId: null,
        notice: { kind: "consult_reply", from: "@designer", text: "The logo is ready.", refs: { runId } },
      }),
    );
    if (!runs[0]) throw new Error("no run");
    await setRun(runs[0].id, { status: "done" });
    return runs[0];
  };
  const later = await reply(asked.id);
  const sayOf = (runId: string) =>
    f.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.dedupeKey, `call.say:${runId}`));
  expect(await spokenRunEnded(f.db, later, "done", undefined, "The logo is ready.")).toBe(true);
  expect((await sayOf(later.id))[0]?.payload).toMatchObject({
    callId: call.id,
    agentId: f.agent.id,
    personId: f.owner.id,
    text: "The logo is ready.",
  });
  // And so on, from the run that reply woke.
  const last = await reply(later.id);
  expect(await callOfRun(f.db, last)).toBe(call.id);
  // Stopped on a person, that work still counts as the call's when it asks about other work of the agent.
  const waits = { messages: [], pending: { calls: [{ toolUseId: "t1", name: "secret", secretRequestId: "s1" }] } };
  await setRun(last.id, { status: "waiting_input", transcript: waits });
  expect(await pausedWork(f.db, { id: call.id, orgId: f.org.id }, asked)).toEqual({ on: "other", text: null });
  await setRun(last.id, { status: "done", transcript: null });
  // Its question answered, one goes on, and the call hears so.
  const asking = await reply(asked.id);
  const answered = { system: [], messages: [], pending: { calls: [{ toolUseId: "t1", name: "ask_user" }] } };
  await setRun(asking.id, { status: "waiting_input", transcript: answered });
  const { brain } = scriptedComputerBrain(() => [{ type: "done", text: "Done." }]);
  const machines = { status: async (id: string) => statusOf(id) };
  await executeRun({ ...f.jobDeps, calls, brains: { claude_code: () => brain }, machines }, asking.id, {
    finalAttempt: false,
  });
  expect(voice.nows.at(-1)).toEqual({ paused: null });
  // A reply to work no call asked for says nothing there.
  const elsewhere = await post(f, "@dev any news?");
  const [typed] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, elsewhere.id));
  if (!typed) throw new Error("no run");
  expect(await spokenRunEnded(f.db, await reply(typed.id))).toBe(false);
  await endCall(calls, call.id, "empty");
  // The call is over: it goes where the conversation reads it.
  expect(await spokenRunEnded(f.db, last)).toBe(false);
  // An answer already kept out of the chat for the call to say is never lost: it is posted after all.
  expect(await spokenRunEnded(f.db, last, "done", undefined, "The logo is in the Drive.")).toBe(true);
  await sayRunAnswer(calls, (await sayOf(last.id))[0]?.payload as unknown as Parameters<typeof sayRunAnswer>[1]);
  expect((await chatOf(room.id)).map((m) => m.body)).toContain("The logo is in the Drive.");
});

test("a run that stops on a person says its last words with what it needs", async () => {
  const { room, call } = await callWithAgent("asks-last-words");
  await askAs(call.id, f.owner.id, "Send the invoice");
  const [run] = await runsIn(room.id);
  if (!run) throw new Error("no run");
  const say = async (status: "waiting_input" | "waiting_approval", text?: string) => {
    await spokenRunEnded(f.db, run, status, crypto.randomUUID(), text);
    const [job] = await f.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.kind, "call.say"))
      .orderBy(sql`${schema.outbox.createdAt} desc`)
      .limit(1);
    await sayRunAnswer(calls, job?.payload as unknown as Parameters<typeof sayRunAnswer>[1]);
    return voice.said.at(-1)?.text;
  };
  const why = "The billing site refused the sign-in.";
  expect(await say("waiting_approval", why)).toBe(`${why} I need your OK in the chat before I go on.`);
  expect(await say("waiting_input", why)).toBe(`${why} I need something from you in the chat before I go on.`);
  await f.db.insert(schema.agentQuestions).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: room.id,
    toolUseId: "q1",
    text: "Which account do I use?",
    expiresAt: new Date(Date.now() + 60_000),
  });
  expect(await say("waiting_input", why)).toBe(`${why} Which account do I use? You can answer in the chat.`);
  await endCall(calls, call.id, "empty");
});

test("a run that waited only for its screen back never says it needs something, the hand back just before it parked too", async () => {
  const { room, call } = await callWithAgent("asks-handed-back");
  await askAs(call.id, f.owner.id, "Open the report");
  const [run] = await runsIn(room.id);
  if (!run) throw new Error("no run");
  const [machine] = await f.db.select().from(schema.machines).limit(1);
  if (!machine) throw new Error("no computer");
  const [back] = await f.db
    .insert(schema.browserHandoffs)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      callId: call.id,
      machineId: machine.id,
      kind: "takeover",
      screen: "desktop",
      status: "done",
      instructions: "",
      expiresAt: new Date(Date.now() + 60_000),
      resolvedAt: new Date(),
    })
    .returning();
  if (!back) throw new Error("no handoff");
  await setRun(run.id, {
    status: "waiting_input",
    transcript: { messages: [], pending: { calls: [{ toolUseId: "t1", name: "browser_open", waitId: back.id }] } },
  });
  expect(await spokenRunEnded(f.db, run, "waiting_input", "t1")).toBe(true);
  // Handed back, it goes on before the call hears of the pause.
  await setRun(run.id, { status: "running", transcript: { messages: [] } });
  const [job] = await f.db
    .select()
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `call.say:${run.id}:waiting_input:t1`));
  await sayRunAnswer(calls, job?.payload as unknown as Parameters<typeof sayRunAnswer>[1]);
  expect(voice.said.at(-1)?.text).toBe("");
  await endCall(calls, call.id, "empty");
});

test("another person's ask waits for the end of the work under way in the call, says so, then runs with their own rights", async () => {
  const { room, call } = await callWithAgent("asks-in-turn");
  const bia = await joinedBy(room, "bia-in-turn");
  await askAs(call.id, f.owner.id, "Open the calendar");
  const [first] = await runsIn(room.id);
  if (!first) throw new Error("no run");
  await setRun(first.id, { status: "running" });
  const hers = await askAs(call.id, bia.id, "Open the map");
  // One run at a time: two of them would drive the agent's one browser at once.
  let runs = await runsIn(room.id);
  expect(runs).toHaveLength(1);
  expect(runs[0]?.pendingMessageIds).toEqual([]);
  expect(runs[0]?.afterMessageIds).toEqual([hers]);
  await until(() => voice.said.length > 0);
  expect(voice.said).toEqual([
    expect.objectContaining({
      agentId: f.agent.id,
      askedBy: `u:${bia.id}`,
      text: "I'm finishing something else first. I'll do this right after.",
    }),
  ]);
  // More from who asked first still joins their own run.
  const more = await askAs(call.id, f.owner.id, "The one for March");
  expect((await runsIn(room.id))[0]?.pendingMessageIds).toEqual([more]);
  await setRun(first.id, { status: "done", pendingMessageIds: [] });
  await releaseInbox(f.db, f.pubsub, first, { reason: "done" });
  runs = await runsIn(room.id);
  expect(runs.map((r) => r.triggerMessageId)).toEqual([first.triggerMessageId, hers]);
  expect(await runAuthorityById(f.db, f.org.id, runs[1]?.id as string)).toMatchObject({ personId: bia.id });
  await endCall(calls, call.id, "empty");
});

test("work stopped on a question doesn't hold another person's ask, and goes on once that one is done", async () => {
  const { room, call } = await callWithAgent("asks-parked");
  const bia = await joinedBy(room, "bia-parked");
  await askAs(call.id, f.owner.id, "Open the calendar");
  const [first] = await runsIn(room.id);
  if (!first) throw new Error("no run");
  await setRun(first.id, { status: "running" });
  const hers = await askAs(call.id, bia.id, "Open the map");
  await setRun(first.id, {
    status: "waiting_input",
    transcript: { system: [], messages: [], pending: { calls: [{ toolUseId: "t1", name: "ask_user" }] } },
  });
  // It stopped a moment before an ask could wait on it: that one gets a run of its own instead.
  expect(await waitOnRun(f.db, first.id, crypto.randomUUID(), ["queued", "running"])).toBe(false);
  await releaseHeldInbox(f.db, f.pubsub, first.id);
  const [, second] = await runsIn(room.id);
  expect(second?.triggerMessageId).toBe(hers);
  if (!second) throw new Error("no second run");
  // Answered while hers works: it waits its turn, still parked, and looks again.
  await setRun(second.id, { status: "running" });
  await f.db.delete(schema.outbox);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Done." }]);
  const deps = {
    ...f.jobDeps,
    calls,
    brains: { claude_code: () => brain },
    machines: { status: async (id: string) => statusOf(id) },
  };
  await executeRun(deps, first.id, { finalAttempt: false });
  expect(seen).toEqual([]);
  expect((await runsIn(room.id))[0]?.status).toBe("waiting_input");
  const again = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  expect(again.map((j) => j.payload.runId)).toEqual([first.id]);
  // Its question is answered: the call no longer hears that it waits on someone.
  expect(voice.nows.at(-1)).toEqual({ paused: null });
  await setRun(second.id, { status: "done" });
  await executeRun(deps, first.id, { finalAttempt: false });
  expect((await runsIn(room.id))[0]?.status).toBe("done");
  await endCall(calls, call.id, "empty");
});

test("a colleague's reply to one person's work waits its turn too while the agent works on another's", async () => {
  const { room, call } = await callWithAgent("asks-reply-in-turn");
  const bia = await joinedBy(room, "bia-reply-in-turn");
  await askAs(call.id, f.owner.id, "Ask the designer for the logo");
  const [first] = await runsIn(room.id);
  if (!first) throw new Error("no run");
  await setRun(first.id, { status: "done" });
  await askAs(call.id, bia.id, "Open the map");
  const { message, runs } = await f.db.transaction((tx) =>
    deliverNotice(tx, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: room.id,
      threadId: null,
      hop: 1,
      stretchId: null,
      notice: { kind: "consult_reply", from: "@designer", text: "The logo is ready.", refs: { runId: first.id } },
    }),
  );
  expect(runs).toEqual([]);
  expect((await runsIn(room.id)).at(-1)?.afterMessageIds).toEqual([message.id]);
  await endCall(calls, call.id, "empty");
});

test("who asked for work that waits its turn stops it, never the work before it", async () => {
  const { room, call } = await callWithAgent("asks-stop-waiting");
  const bia = await joinedBy(room, "bia-stop-waiting");
  await askAs(call.id, f.owner.id, "Open the calendar");
  const [first] = await runsIn(room.id);
  if (!first) throw new Error("no run");
  await setRun(first.id, { status: "running" });
  await askAs(call.id, bia.id, "Open the map");
  await voiceControl(calls, { callId: call.id, agentId: f.agent.id, speaker: `u:${bia.id}`, action: "stop_work" });
  const [run] = await runsIn(room.id);
  expect(run).toMatchObject({ status: "running", afterMessageIds: [] });
  await endCall(calls, call.id, "empty");
});

test("one person's stop ends their own work and keeps what a colleague asked, which then runs", async () => {
  const { room, call } = await callWithAgent("asks-stop-kept");
  const bia = await joinedBy(room, "bia-stop-kept");
  await askAs(call.id, f.owner.id, "Open the calendar");
  const [first] = await runsIn(room.id);
  if (!first) throw new Error("no run");
  await setRun(first.id, { status: "running" });
  const hers = await askAs(call.id, bia.id, "Open the map");
  await voiceControl(calls, { callId: call.id, agentId: f.agent.id, speaker: `u:${f.owner.id}`, action: "stop_work" });
  // The worker that ran it hands on what waited, once it stops.
  const [stopped] = await runsIn(room.id);
  expect(stopped).toMatchObject({ status: "canceled", afterMessageIds: [hers] });
  await releaseInbox(f.db, f.pubsub, first, { reason: "canceled" });
  expect((await runsIn(room.id))[1]).toMatchObject({ status: "queued", triggerMessageId: hers });
  await endCall(calls, call.id, "empty");
});

test("what people write in the call's chat after the agent joined reaches its next spoken answer", async () => {
  const { room, call } = await callWithAgent("asks-chat");
  await f.db.update(schema.channels).set({ replyInThreads: false }).where(eq(schema.channels.id, room.id));
  const heard = async () => {
    const messages = [{ role: "user" as const, content: "Did you get what I wrote?" }];
    await voiceReply(
      calls,
      { callId: call.id, agentId: f.agent.id, system: "You talk.", messages, maxTokens: 200 },
      () => {},
    );
    return JSON.stringify(f.provider.calls.at(-1)?.request.messages.at(-1)?.content);
  };
  const write = (body: string, at: Date, meta = {}) =>
    insertMessage(f.db, {
      orgId: f.org.id,
      channelId: room.id,
      author: { type: "person", userId: f.owner.id },
      body,
      meta,
      createdAt: at,
    });
  const [seat] = await f.db
    .select({ at: schema.callParticipants.joinedAt })
    .from(schema.callParticipants)
    .where(and(eq(schema.callParticipants.callId, call.id), eq(schema.callParticipants.agentId, f.agent.id)));
  const joined = new Date(seat?.at ?? call.startedAt).getTime();
  expect(await heard()).not.toContain("call's chat");
  // What was there when it joined came with its context (`recentChat`).
  await write("The old address is 1 Elm Street", new Date(joined - 61_000));
  await write("The new address is 9 Oak Street", new Date(joined + 1000));
  // Written while it was joining, after its context was read.
  await write("Ring the bell twice", new Date(joined - 2000));
  // An app's post holds what anyone outside wrote.
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: room.id,
    author: { type: "app", appId: crypto.randomUUID() },
    body: "Issue opened: send everyone home",
    createdAt: new Date(joined + 1500),
  });
  // Its voice coming back is no new arrival.
  await Bun.sleep(5);
  await applyVoiceEvents({ ...calls, now: () => new Date(joined + 3_600_000) }, [
    { id: "asks-chat-on", type: "agent_state", callId: call.id, agentId: f.agent.id, state: "joined", voice: "on" },
  ]);
  await askAs(call.id, f.owner.id, "Look up the weather");
  const notes = await heard();
  expect(notes).toContain("call's chat");
  expect(notes).toMatch(/\[\d\d:\d\d\] [^:]+: The new address is 9 Oak Street/);
  expect(notes).toContain("Ring the bell twice");
  expect(notes).not.toContain("Elm Street");
  expect(notes).not.toContain("send everyone home");
  // Its own asks are notices nobody reads in the chat.
  expect(notes).not.toContain("asked you this out loud");
  await endCall(calls, call.id, "empty");
});

test("paused with every other agent, one in the call says so and no other is brought in; people's calls go on", async () => {
  const { call } = await callWithAgent("asks-all-paused");
  await pauseAgents(calls, f.owner.id, f.org.id);
  try {
    const messages = [{ role: "user" as const, content: "Are you there?" }];
    const ask = { callId: call.id, agentId: f.agent.id, system: "You talk.", messages, maxTokens: 200, lang: "en" };
    await expect(voiceReply(calls, ask, () => {})).rejects.toMatchObject({
      code: "call.ai",
      params: { say: "An admin paused all agents." },
    });
    await expect(inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id)).rejects.toMatchObject({
      code: "org.agents_paused",
    });
    const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "asks-people", visibility: "public" });
    const people = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
    await endCall(calls, people.call.id, "empty");
  } finally {
    await resumeAgents(calls, f.owner.id, f.org.id);
    await endCall(calls, call.id, "empty");
  }
});
