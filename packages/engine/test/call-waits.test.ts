import { afterEach, beforeEach, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService, type RealtimeEvent, userTopic } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { LOCALES } from "@agenteschat/i18n/locale";
import {
  applyVoiceEvents,
  type BrainEvent,
  type CallsEngine,
  callScreenIdle,
  callScreenInUse,
  callWorkWaits,
  clearPlanLimits,
  createChannel,
  createJobHandlers,
  drainOutbox,
  enableCaches,
  endCall,
  forgetVoiceConfig,
  inviteAgent,
  type LongWait,
  longWaitOf,
  NO_AI,
  postPersonMessage,
  sayRunAnswer,
  startOrJoinCall,
  voiceContext,
  voiceHandoff,
  voiceReply,
  waitLine,
  waitNote,
} from "../src";
import { computerAgent, scriptedComputerBrain, statusOf } from "./engine-brains-fixtures";
import { type Fixture, setup } from "./fixtures";

/** Work asked out loud that parks: the call hears why once, and the agent doesn't show it works until it does. */

let f: Fixture;
let voice: FakeVoiceService;
let calls: CallsEngine;

beforeEach(async () => {
  f = await setup({ reply: () => ({ chunks: ["Sure."] }) });
  await f.db.update(schema.users).set({ locale: "en" }).where(eq(schema.users.id, f.owner.id));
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
afterEach(() => {
  enableCaches(false);
  return f.close();
});

async function callWithAgent(name: string) {
  const room = await createChannel(f.db, f.owner.id, f.org.id, { name, visibility: "public" }, { pubsub: f.pubsub });
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  return { room, call: await callIn(room.id) };
}

async function callIn(channelId: string) {
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, channelId);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  await applyVoiceEvents(calls, [
    { id: `${call.id}-in`, type: "agent_state", callId: call.id, agentId: f.agent.id, state: "joined", voice: "on" },
  ]);
  return call;
}

const ask = async (callId: string, text: string) =>
  (await voiceHandoff(calls, { callId, agentId: f.agent.id, speaker: `u:${f.owner.id}`, text })).messageId;

const runOf = async (messageId: string) => {
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  return run;
};

const park = (runId: string, state: Record<string, unknown>, waitingMachineId: string | null = null) =>
  f.db
    .update(schema.agentRuns)
    .set({ status: "waiting_input", waitingMachineId, transcript: sql`${JSON.stringify(state)}::jsonb` })
    .where(eq(schema.agentRuns.id, runId));

const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const planWait = (h = 2) => ({ waitingForBrain: { code: "plan_limit", waitId: "w1", resetsAt: inHours(h) } });
const handlers = () => createJobHandlers({ ...f.jobDeps, calls });
/** Only what the calls queue: the runs' own jobs stay where they are. */
const sayAll = async () => {
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  await drainOutbox(f.db, handlers());
};
const lines = () => voice.said.map((s) => s.text);

test("what a run waits on for long; a wait that ends in moments, or on a person, is none", () => {
  const now = new Date("2026-01-08T12:00:00Z");
  const iso = (s: number) => new Date(now.getTime() + s * 1000).toISOString();
  const of = (transcript: Record<string, unknown>, waitingMachineId: string | null = null, status = "waiting_input") =>
    longWaitOf({ status, waitingMachineId, transcript } as Parameters<typeof longWaitOf>[0], now);
  const brain = (w: Record<string, unknown>) => ({ waitingForBrain: w });

  expect(of(brain({ code: "plan_limit", resetsAt: iso(7200) }))).toEqual({ on: "plan", until: iso(7200) });
  expect(of(brain({ code: "plan_limit" }))).toEqual({ on: "plan" });
  expect(of(brain({ code: "budget", resetsAt: iso(7200) }))).toEqual({ on: "budget", until: iso(7200) });
  expect(of(brain({ code: "usage_pause", source: "plan", resetsAt: iso(7200) }))?.on).toBe("plan");
  expect(of(brain({ code: "usage_pause", source: "budget", resetsAt: iso(7200) }))?.on).toBe("budget");
  for (const code of ["machine_offline", "machine_paused", "no_internet"])
    expect(of(brain({ code }), "m1")).toEqual({ on: "computer" });
  // These end when a person puts them right, never by themselves.
  for (const code of ["not_logged_in", "tool_off", "plan_not_owner"])
    expect(of(brain({ code }), "m1")).toEqual({ on: "ai" });
  for (const scope of ["region", "off", "inactive"])
    expect(of(brain({ code: "plan_limit", scope }))).toEqual({ on: "ai" });
  expect(of(brain({ code: "plan_limit", scope: "model", resetsAt: iso(7200) }))?.on).toBe("plan");
  expect(of({ outage: { since: now.getTime(), at: now.getTime() + 120_000 } })).toEqual({ on: "provider" });
  // Down for an hour, tried again in a minute.
  expect(of({ outage: { since: now.getTime() - 3600_000, at: now.getTime() + 60_000 } })).toEqual({ on: "provider" });

  expect(of(brain({ code: "plan_limit", resetsAt: iso(60) }))).toBeNull();
  // Held only by calls under way: no renewal to wait for.
  expect(of(brain({ code: "budget" }))).toBeNull();
  expect(of(brain({ code: "busy" }), "m1")).toBeNull();
  expect(of(brain({ code: "machine_offline", quiet: true }), "m1")).toBeNull();
  expect(of(brain({ code: "machine_dropped" }), "m1")).toBeNull();
  expect(of(brain({ code: "work_queue" }))).toBeNull();
  expect(of({ outage: { since: now.getTime(), at: now.getTime() + 30_000 } })).toBeNull();
  expect(of({ pending: { calls: [] } })).toBeNull();
  expect(of(brain({ code: "plan_limit", resetsAt: iso(7200) }), null, "running")).toBeNull();
});

test("the line says when in the person's own zone, else how long, in every language", () => {
  const now = new Date("2026-01-08T12:00:00Z");
  const plan = (until: string): LongWait => ({ on: "plan", until });
  const spoken = (wait: LongWait, zone: string | null) => waitLine("en", wait, zone, now).replace(/\u202f/g, " ");
  expect(spoken(plan("2026-01-08T18:00:00Z"), "America/New_York")).toBe(
    "My plan is at its limit. I'll do this at 1:00 PM, when it resets.",
  );
  // Tomorrow there, still today in New York.
  expect(spoken(plan("2026-01-08T18:00:00Z"), "Asia/Tokyo")).toContain("Friday at 3:00 AM");
  expect(spoken(plan("2026-01-20T18:00:00Z"), "Asia/Tokyo")).toContain("on January 21");
  expect(spoken(plan("2026-01-08T14:10:00Z"), null)).toContain("in 2 hours");
  expect(spoken(plan("2026-01-08T12:20:00Z"), null)).toContain("in 20 minutes");
  expect(spoken({ on: "budget", until: "2026-02-01T00:00:00Z" }, "America/New_York")).toContain("on February 1");
  expect(waitLine("pt-BR", plan("2026-01-08T18:00:00Z"), "America/Sao_Paulo", now)).toBe(
    "Meu plano chegou ao limite. Faço isso às 15:00, quando ele renovar.",
  );
  // A weekday reads right in the languages that decline it.
  expect(waitLine("ru", plan("2026-01-10T18:00:00Z"), "Europe/Paris", now)).toContain("Обновление: суббота в 19:00");
  expect(waitLine("pl", plan("2026-01-10T18:00:00Z"), "Europe/Paris", now)).toContain("Odnowienie: sobota o 19:00");
  const waits: LongWait[] = [
    { on: "ai" },
    { on: "plan" },
    plan("2026-01-08T18:00:00Z"),
    { on: "budget", until: "2026-02-01T00:00:00Z" },
    { on: "computer" },
    { on: "provider" },
  ];
  for (const { code: locale } of LOCALES)
    for (const zone of ["Europe/Paris", null])
      for (const wait of waits) {
        const line = waitLine(locale, wait, zone, now);
        expect(line).not.toMatch(/call\.spoken|chat\.usageWhen|\{\{/);
        if (locale !== "en") expect(line).not.toBe(waitLine("en", wait, zone, now));
      }
});

test("a plan's limit is said once, its next asks each hear it, and the answer is spoken when it goes on", async () => {
  await f.db
    .update(schema.organizationMembers)
    .set({ timezone: "America/New_York" })
    .where(eq(schema.organizationMembers.userId, f.owner.id));
  await computerAgent(f);
  const refused = (resetsAt: string): BrainEvent[] => [
    { type: "limit", resetsAt },
    { type: "error", code: "plan_limit", message: "team@example.com hit its session limit" },
  ];
  const { brain } = scriptedComputerBrain((n) =>
    n < 2 ? refused(inHours((5 + n) / 60)) : [{ type: "done", text: "The page is open." }],
  );
  const work = createJobHandlers({
    ...f.jobDeps,
    calls,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
    planLimitGraceMs: 0,
  });
  const { call } = await callWithAgent("waits-plan");
  const shown: string[] = [];
  f.pubsub.subscribe(userTopic(f.org.id, f.owner.id), (e: RealtimeEvent) => {
    if (e.type !== "call.room") return;
    for (const r of (e as unknown as { events: { kind: string; activity?: string }[] }).events)
      if (r.kind === "activity" && r.activity) shown.push(r.activity);
  });
  const first = await ask(call.id, "Open the pricing page");
  await drainOutbox(f.db, work);
  const run = await runOf(first);
  expect(run?.status).toBe("waiting_input");
  expect(lines()).toHaveLength(1);
  expect(lines()[0]).toMatch(/^My plan is at its limit\. I'll do this (\w+day )?at \d+:\d\d\s[AP]M, when it resets\.$/);
  expect(voice.said[0]?.unposted).toBeUndefined();
  expect(voice.said[0]?.askedBy).toBe(`u:${f.owner.id}`);

  // Asked again, it joins that run: told again, and once.
  const second = await ask(call.id, "Is it open yet?");
  expect(await runOf(second)).toBeUndefined();
  await sayAll();
  expect(lines()).toHaveLength(2);
  expect(lines()[1]).toBe(lines()[0] as string);

  // Woken and refused again: nothing new to say, and its tile stops showing work again.
  const wake = async () => {
    clearPlanLimits();
    await f.db.insert(schema.outbox).values({
      orgId: f.org.id,
      kind: "agent_run.execute",
      payload: { runId: run?.id },
      dedupeKey: crypto.randomUUID(),
    });
    await drainOutbox(f.db, work);
  };
  await wake();
  expect((await runOf(first))?.status).toBe("waiting_input");
  expect(lines()).toHaveLength(2);
  await Bun.sleep(20);
  expect(shown.at(-1) ?? "listening").toBe("listening");

  shown.length = 0;
  await wake();
  await Bun.sleep(20);
  expect((await runOf(first))?.status).toBe("done");
  expect(shown).toEqual(["working", "listening"]);
  expect(lines()).toEqual([lines()[0] as string, lines()[1] as string, "The page is open."]);
  expect(await voiceContext(calls, call.id, f.agent.id).then((c) => c.agent.workWaits)).toBeUndefined();
  await endCall(calls, call.id, "empty");
});

test("each wait is said as what it is, in the language of who asked; a short one, or one that ended, isn't", async () => {
  const { call } = await callWithAgent("waits-kinds");
  const machineId = await computerAgent(f);
  const said = async (state: Record<string, unknown>, machine: string | null = null) => {
    const before = voice.said.length;
    const run = await runOf(await ask(call.id, "Check the totals"));
    if (!run) throw new Error("no run");
    await park(run.id, state, machine);
    const queued = await callWorkWaits(f.db, run.id);
    await sayAll();
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, run.id));
    expect(voice.said.length - before).toBe(queued ? 1 : 0);
    return queued ? voice.said.at(-1)?.text : null;
  };
  expect(await said(planWait())).toBe("My plan is at its limit. I'll do this in 2 hours, when it resets.");
  expect(await said({ waitingForBrain: { code: "plan_limit" } })).toBe(
    "My plan is at its limit. I'll do this as soon as it resets.",
  );
  expect(await said({ waitingForBrain: { code: "budget", resetsAt: inHours(48) } })).toMatch(
    /^My budget for the month is used up\. I'll do this on \w+ \d+, when it renews\.$/,
  );
  expect(await said({ waitingForBrain: { code: "machine_offline" } }, machineId)).toBe(
    "My computer isn't available right now. I'll do this as soon as it's back.",
  );
  expect(await said({ outage: { since: Date.now(), at: Date.now() + 120_000 } })).toBe(
    "The AI I work with isn't answering right now. I'll do this as soon as it's back.",
  );
  expect(await said({ waitingForBrain: { code: "machine_offline", quiet: true } }, machineId)).toBeNull();
  expect(await said({ waitingForBrain: { code: "busy" } }, machineId)).toBeNull();
  await f.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, f.owner.id));
  expect(await said({ waitingForBrain: { code: "plan_limit" } })).toBe(
    "Meu plano chegou ao limite. Faço isso assim que ele renovar.",
  );

  // Its computer is back and its plan is at its limit: that is news, once.
  const moved = await runOf(await ask(call.id, "Check the totals"));
  if (!moved) throw new Error("no run");
  const heard = voice.said.length;
  for (const [state, machine] of [
    [{ waitingForBrain: { code: "machine_offline" } }, machineId],
    [planWait(), null],
    [planWait(), null],
  ] as const) {
    await park(moved.id, state, machine);
    await callWorkWaits(f.db, moved.id);
    await sayAll();
  }
  expect(lines().slice(heard)).toEqual([
    "Meu computador não está disponível agora. Faço isso assim que ele voltar.",
    "Meu plano chegou ao limite. Faço isso em 2 horas, quando ele renovar.",
  ]);
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, moved.id));

  // Two asks in one run by the time it parks: one line speaks for both.
  const both = await runOf(await ask(call.id, "Check the totals"));
  if (!both) throw new Error("no run");
  await ask(call.id, "And the taxes");
  await park(both.id, planWait());
  const told = voice.said.length;
  await callWorkWaits(f.db, both.id);
  await callWorkWaits(f.db, both.id);
  await sayAll();
  expect(voice.said).toHaveLength(told + 1);
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, both.id));

  // It went on before its line was said.
  const run = await runOf(await ask(call.id, "And the invoices?"));
  if (!run) throw new Error("no run");
  await park(run.id, planWait());
  expect(await callWorkWaits(f.db, run.id)).toBe(true);
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
  const before = voice.said.length;
  const steps = voice.nows.length;
  await sayAll();
  expect(voice.said).toHaveLength(before);
  expect(voice.nows).toHaveLength(steps);
  await endCall(calls, call.id, "empty");
});

test("a call that ended hears nothing of the wait, and the answer is posted as before", async () => {
  const { room, call } = await callWithAgent("waits-over");
  const run = await runOf(await ask(call.id, "Check the totals"));
  if (!run) throw new Error("no run");
  await park(run.id, planWait());
  expect(await callWorkWaits(f.db, run.id)).toBe(true);
  await endCall(calls, call.id, "empty");
  await sayAll();
  expect(voice.said).toEqual([]);
  await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: run.id, text: "They match." });
  const posted = await f.db
    .select({ body: schema.messages.body })
    .from(schema.messages)
    .where(and(eq(schema.messages.channelId, room.id), eq(schema.messages.agentRunId, run.id)));
  expect(posted).toEqual([{ body: "They match." }]);
});

test("an ask never waits inside a run parked for the chat or another call: its own run is answered in this one", async () => {
  const { room, call: earlier } = await callWithAgent("waits-elsewhere");
  const typed = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, room.id, {
    body: "@dev any news?",
  });
  await drainOutbox(f.db, { "message.posted": handlers()["message.posted"] as never });
  const chat = await runOf(typed.id);
  if (!chat) throw new Error("no run");
  await park(chat.id, planWait());
  const heard = await ask(earlier.id, "Check the totals");
  const own = await runOf(heard);
  if (!own) throw new Error("it joined the chat's run");
  await park(own.id, planWait());
  await endCall(calls, earlier.id, "empty");

  const call = await callIn(room.id);
  const later = await runOf(await ask(call.id, "Check the totals"));
  expect(later).toBeDefined();
  await endCall(calls, call.id, "empty");
});

test("the screen its work opened leaves while it waits, and comes back when it goes on", async () => {
  const { room, call } = await callWithAgent("waits-screen");
  const messageId = await ask(call.id, "Open the dashboard");
  const run = await runOf(messageId);
  if (!run) throw new Error("no run");
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: room.id };
  const click = () => callScreenInUse(voice, { ...ctx, runId: run.id, triggerMessageId: messageId }, "desktop_click");
  const screen = (id: string, screenOn: boolean) =>
    applyVoiceEvents(calls, [
      { id, type: "media", callId: call.id, identity: `a:${f.agent.id}`, micOn: true, cameraOn: true, screenOn },
    ]);
  // As the server runs: a run whose screen is on is known without a read.
  enableCaches();
  await click();
  await screen("on", true);
  await park(run.id, planWait());
  await callWorkWaits(f.db, run.id);
  const off = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "call.screen_off"));
  expect(off.map((j) => j.dedupeKey)).toEqual([`call.screen_off:${run.id}:w1`]);
  const idle = { orgId: f.org.id, callId: call.id, agentId: f.agent.id, runId: run.id };
  // Back at work before the minute is over: it stays.
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
  await callScreenIdle(calls, idle);
  expect(voice.shared.map((s) => s.on)).toEqual([true]);
  await park(run.id, planWait());
  await callScreenIdle(calls, idle);
  await screen("off", false);
  await click();
  expect(voice.shared.map((s) => s.on)).toEqual([true, false, true]);

  // Other work of its kept the screen on past this wait and took it off when it ended: this one still shows it again.
  await screen("on-2", true);
  await park(run.id, planWait());
  const [other] = await f.db
    .insert(schema.agentRuns)
    .values({ ...run, id: crypto.randomUUID(), triggerMessageId: crypto.randomUUID(), status: "running" })
    .returning();
  if (!other) throw new Error("no run");
  await callScreenIdle(calls, idle);
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, other.id));
  await callScreenIdle(calls, { ...idle, runId: other.id });
  await screen("off-2", false);
  await click();
  expect(voice.shared.map((s) => s.on)).toEqual([true, false, true, false, true]);
  await endCall(calls, call.id, "empty");
});

test("while its work waits the talker knows why and until when, and is told not to promise", async () => {
  const { call } = await callWithAgent("waits-talker");
  const run = await runOf(await ask(call.id, "Open the dashboard"));
  if (!run) throw new Error("no run");
  const notes = async () => {
    await voiceReply(
      calls,
      {
        callId: call.id,
        agentId: f.agent.id,
        system: "You are in a call.",
        messages: [{ role: "user", content: "Is it open?" }],
        maxTokens: 100,
        speaker: `u:${f.owner.id}`,
      },
      () => {},
    );
    return JSON.stringify(f.provider.calls.at(-1)?.request.messages);
  };
  expect(await notes()).not.toContain("can't go on now");
  const state = planWait();
  await park(run.id, state);
  expect((await voiceContext(calls, call.id, f.agent.id)).agent.workWaits).toEqual({
    on: "plan",
    until: state.waitingForBrain.resetsAt,
  });
  expect(await notes()).toContain("can't go on now: your plan is at its limit. It goes on by itself in 2 hours");
  // A clock time only in the person's own zone, as the line says it: never the workspace's.
  await f.db
    .update(schema.organizationMembers)
    .set({ timezone: "Asia/Tokyo" })
    .where(eq(schema.organizationMembers.userId, f.owner.id));
  expect(await notes()).toMatch(/It goes on by itself (\w+day )?at \d+:\d\d\s[AP]M/);
  expect(waitNote({ on: "computer" }, null)).toContain("It goes on by itself once that changes");
  expect(waitNote({ on: "ai" }, null)).not.toContain("by itself");
  await endCall(calls, call.id, "empty");
});

test("an agent with no AI to work with says so, never to ask again in a moment", async () => {
  const { call } = await callWithAgent("waits-no-ai");
  const run = await runOf(await ask(call.id, "Open the dashboard"));
  if (!run) throw new Error("no run");
  const failed = async (error: string) => {
    await f.db.update(schema.agentRuns).set({ status: "failed", error }).where(eq(schema.agentRuns.id, run.id));
    await sayRunAnswer(calls, { callId: call.id, agentId: f.agent.id, runId: run.id, status: "failed" });
    return voice.said.at(-1)?.text;
  };
  expect(await failed(NO_AI)).toBe(serverText("en", "call.spoken.noAi"));
  expect(await failed("provider_error")).toBe(serverText("en", "call.spoken.failed"));
  await endCall(calls, call.id, "empty");
});
