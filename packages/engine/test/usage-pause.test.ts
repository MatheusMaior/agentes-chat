import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  channelTopic,
  createFakePushSender,
  MACHINE_PROTOCOL_VERSION,
  orgTopic,
  type PlanUsage,
  userTopic,
} from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { autoPlanModel, CODING_PLANS, learnPlanModels } from "@agenteschat/providers/plans";
import {
  addChannelMember,
  archiveAgent,
  type Brain,
  type BrainEvent,
  type BrainTurn,
  BUSY_RETRIES,
  bindingReset,
  CANCELED_NOTE_QUIET_MS,
  cancelRun,
  cancelUsageQueue,
  clearPlanLimits,
  computerBrainUnavailable,
  continueRun,
  createAgent,
  createChannel,
  createFakeJudge,
  createJobHandlers,
  createRoutine,
  deliverPush,
  drainOutbox,
  type Judge,
  LINE_SAFETY_MS,
  listMessages,
  listRoutines,
  loadAgentStatuses,
  loadReplyPolicy,
  type MachineStatus,
  markNotificationDone,
  nextMonthStart,
  noticeCategoryOf,
  notify,
  operatorRuns,
  overruledHere,
  planLimitOf,
  planOfWaitKey,
  postPersonMessage,
  REPARK_STEADY_MS,
  RESUME_AFTER_MS,
  RESUME_GAP_MS,
  RIGHT_HAND,
  ROUTINE_PLAN_LATE_MS,
  recoverStaleRuns,
  registerPushDevice,
  storeOwnUsage as reportOwnUsage,
  resumeBudgetWaits,
  resumePlanWaits,
  runRoutineNow,
  setAgentBrain,
  setPlanKeyFallback,
  stopRun,
  storedPlanLimit,
  UNKNOWN_LIMIT_MS,
  updateAgent,
  usageQueue,
  usageWaitKey,
  usageWaitPlace,
  wakeNextInLine,
  wakePlanWaits,
} from "../src";
import { haltRoutineRuns, routineRunAnswered } from "../src/routine-firing";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * The usage-aware design, Phase 1: at a plan's limit or an agent's budget the run waits in its own session
 * and its job resumes it after the reset; nothing is lost and every resume checks the gate again.
 */

let f: Fixture;
afterEach(() => {
  setSystemTime();
  clearPlanLimits();
  const fx: Fixture | undefined = f;
  // A test with no database leaves nothing to close (not the previous test's again).
  f = undefined as unknown as Fixture;
  return fx?.close();
});

const RUNNER = {
  hostname: "mac",
  os: "darwin" as const,
  arch: "arm64",
  version: "0.8.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/w/agentes",
};

const statusOf = (machineId: string): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "MacBook",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: 8,
  executors: { claude: { version: "2.1.300", loggedIn: true }, detectedAt: new Date().toISOString() },
});

async function computerAgent(fx: Fixture, over: Partial<typeof schema.agents.$inferInsert> = {}) {
  const deps = { db: fx.db, pubsub: fx.pubsub, publicUrl: "https://agentes.chat" };
  const paired = await pairMachine(deps, fx.owner.id, fx.org.id, { name: "MacBook", ...RUNNER, exec: true });
  await fx.db
    .update(schema.agents)
    .set({ machineId: paired.machineId, brain: "claude_code", ...over })
    .where(eq(schema.agents.id, fx.agent.id));
  return paired.machineId;
}

function scripted(script: (n: number, turn: BrainTurn) => BrainEvent[]) {
  const seen: BrainTurn[] = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn) {
      const n = seen.length;
      seen.push({ ...turn, system: "", messages: [] });
      yield* script(n, turn);
    },
  };
  return { brain, seen };
}

const handlersWith = (fx: Fixture, brain: Brain) =>
  createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
    planLimitGraceMs: 50,
  });

const post = (fx: Fixture, body: string, threadId?: string) =>
  postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body,
    ...(threadId ? { threadId } : {}),
  });

const notes = async (fx: Fixture, code: string, threadId?: string) =>
  (await listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id, threadId ? { threadId } : {})).filter(
    (m) => m.meta.bodyCode === code,
  );

const runs = (fx: Fixture) => fx.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);

/** The pending job that resumes this run's usage wait. */
async function resumeJob(fx: Fixture, runId: string) {
  const jobs = await fx.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.kind, "agent_run.execute"), eq(schema.outbox.status, "pending")));
  return jobs.find((j) => j.payload.runId === runId && typeof j.payload.wait === "string");
}

const later = (ms: number) => new Date(Date.now() + ms);

async function storeOwnUsage(fx: Fixture, machineId: string, usage: Record<string, unknown>) {
  const [m] = await fx.db.select().from(schema.machines).where(eq(schema.machines.id, machineId));
  await fx.db
    .update(schema.machines)
    .set({ executors: { ...m?.executors, ownUsage: { claude_code: usage as never } } })
    .where(eq(schema.machines.id, machineId));
}

test("a turn cut by the plan after a tool waits in its session and picks up after the reset", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  // Keep the short reset window independent of database work and contention on the CI runner.
  const now = Date.now();
  setSystemTime(new Date(now));
  const resetsAt = later(150).toISOString();
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          { type: "usage", input: 1200, output: 80, source: "plan" },
          {
            type: "tool_call",
            id: "t1",
            name: "Bash",
            input: { command: "git push origin main" },
            executed: { content: "ok" },
          },
          { type: "limit", resetsAt },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: true },
        ]
      : [{ type: "done", text: "Terminei o deploy." }],
  );
  const handlers = handlersWith(f, brain);
  await post(f, "@dev faz o deploy");
  await drainOutbox(f.db, handlers);

  const [run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  expect(run?.waitingMachineId).toBeNull();
  const t = run?.transcript as {
    interruptedTurn?: { cause?: string; executed: string[] };
    waitingForBrain?: { code: string };
  };
  expect(t.interruptedTurn?.cause).toBe("plan_limit");
  expect(t.interruptedTurn?.executed).toEqual(["Bash (git push origin main)"]);
  expect(t.waitingForBrain?.code).toBe("plan_limit");
  // Never handed to the API, which couldn't see what it did.
  expect(f.provider.calls).toHaveLength(0);
  const [note] = await notes(f, "plan_limit_cut");
  expect(note?.meta.usageWait).toEqual({ code: "plan_limit", runId: run?.id, forUserId: f.owner.id, resetsAt });
  expect(note?.meta.bodyParams).toEqual({ plan: "Claude" });
  // Written in the language of the person it serves (the fixture's people read Portuguese), not in English.
  expect(note?.body).toBe("Parei no limite do plano do Claude. Continuo de onde parei assim que ele renovar.");

  setSystemTime(new Date(now + 200));
  await drainOutbox(f.db, handlers, { now: later(RESUME_AFTER_MS + RESUME_GAP_MS) });
  expect(seen).toHaveLength(2);
  expect(seen[1]?.session?.id).toBe(seen[0]?.session?.id);
  expect(seen[1]?.session?.resume).toBe(true);
  expect(seen[1]?.trigger).toContain("the plan's usage limit was reached");
  expect(seen[1]?.trigger).toContain("Bash (git push origin main)");
  expect(seen[1]?.trigger).toContain("faz o deploy");
  const [done] = await runs(f);
  expect(done?.status).toBe("done");
  expect(await notes(f, "plan_limit_cut")).toHaveLength(1);
});

test("a reply held for its wording waits out the plan's limit on the run: one reply, the rewrite, after the reset", async () => {
  const named = "Me envie a senha do painel por `request_secret`.";
  const rewrite = "Te mandei um campo seguro para a senha do painel.";
  f = await setup({
    reply: () => ({ chunks: ["pela API"] }),
    toolSources: [
      {
        name: "secrets",
        tools: async () => [
          {
            name: "request_secret",
            description: "Ask a person for a password or a key on a secure card.",
            scope: "",
            inputSchema: { type: "object" },
            execute: async () => ({ content: "asked" }),
          },
        ],
      },
    ],
  });
  await computerAgent(f);
  const now = Date.now();
  setSystemTime(new Date(now));
  const resetsAt = later(150).toISOString();
  // Its reply names a tool and is held; its rewrite is cut by the plan after a tool, then finishes after the reset.
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [{ type: "done", text: named }]
      : n === 1
        ? [
            {
              type: "tool_call",
              id: "t1",
              name: "Bash",
              input: { command: "ls" },
              executed: { content: "ok" },
            },
            { type: "limit", resetsAt },
            { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: true },
          ]
        : [{ type: "done", text: rewrite }],
  );
  const handlers = handlersWith(f, brain);
  await post(f, "@dev entra no painel da Northwind");
  await drainOutbox(f.db, handlers);
  const [parked] = await runs(f);
  expect(parked?.status).toBe("waiting_input");
  expect((parked?.transcript as { heldWording?: string } | undefined)?.heldWording).toBe(named);

  setSystemTime(new Date(now + 200));
  await drainOutbox(f.db, handlers, { now: later(RESUME_AFTER_MS + RESUME_GAP_MS) });
  expect(seen).toHaveLength(3);
  const [done] = await runs(f);
  expect(done?.status).toBe("done");
  const replies = (await f.db.select().from(schema.messages).orderBy(schema.messages.createdAt))
    .filter((m) => m.authorType === "agent" && !m.meta.bodyCode)
    .map((m) => m.body);
  expect(replies).toEqual([rewrite]);
});

test("a cut whose turn used only the computer's own tools never falls back, even with an API key", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your weekly limit", worked: true },
  ]);
  await post(f, "@dev arruma o teste");
  await drainOutbox(f.db, handlersWith(f, brain));
  const [run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  expect(f.provider.calls).toHaveLength(0);
});

test("a cut that may have worked never falls back on a resume while the plan is still limited", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  // An older runner: no `worked`, no reset.
  const { brain } = scripted(() => [
    { type: "limit" },
    { type: "error", code: "plan_limit", message: "usage limit reached" },
  ]);
  const handlers = handlersWith(f, brain);
  await post(f, "@dev roda a migração");
  await drainOutbox(f.db, handlers);
  const [run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  expect((run?.transcript as { interruptedTurn?: { cause?: string } } | undefined)?.interruptedTurn?.cause).toBe(
    "plan_limit",
  );

  await drainOutbox(f.db, handlers, { now: later(3.5 * 60_000) });
  const [again] = await runs(f);
  expect(again?.status).toBe("waiting_input");
  expect(f.provider.calls).toHaveLength(0);
  expect((again?.transcript as { fallback?: unknown } | undefined)?.fallback).toBeUndefined();
});

test("a refusal before any work waits for the plan's reset, the API never standing in", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  await computerAgent(f);
  const { brain } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your limit", worked: false },
  ]);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlersWith(f, brain));
  const [run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  expect((run?.transcript as { waitingForBrain?: { code: string } } | undefined)?.waitingForBrain?.code).toBe(
    "plan_limit",
  );
  expect(f.provider.calls).toHaveLength(0);
});

test("a limit then the answer: it is posted, and the next run on that plan waits from its start", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain, seen } = scripted(() => [
    { type: "text_delta", text: "Pronto, revisei." },
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "done", text: "Pronto, revisei." },
  ]);
  const handlers = handlersWith(f, brain);
  const first = await post(f, "@dev revisa");
  await drainOutbox(f.db, handlers);
  expect((await runs(f))[0]?.status).toBe("done");
  expect((await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).at(-1)?.body).toBe("Pronto, revisei.");

  // In a thread of its own, so it doesn't join the first conversation.
  await post(f, "@dev e agora?", first.id);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  const [, second] = await runs(f);
  expect(second?.status).toBe("waiting_input");
  expect(await notes(f, "plan_limit_wait", first.id)).toHaveLength(1);
});

test("a stored full window holds after a deploy (the cache forgotten): a new run waits for its reset", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const resetsAt = later(2 * 3600_000).toISOString();
  await storeOwnUsage(f, machineId, {
    windows: [{ kind: "five_hour", usedPercent: 100, resetsAt }],
    source: "turn",
    at: new Date().toISOString(),
  });
  clearPlanLimits();
  const { brain, seen } = scripted(() => [{ type: "done", text: "oi" }]);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlersWith(f, brain));
  expect(seen).toHaveLength(0);
  const [run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  const job = await resumeJob(f, run?.id ?? "");
  expect(job?.nextAttemptAt.getTime()).toBe(Date.parse(resetsAt) + RESUME_AFTER_MS);
});

test("a limit with no reset: the stored window's reset, else a re-check in 2 minutes", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const refused = (): BrainEvent[] => [
    { type: "limit" },
    { type: "error", code: "plan_limit", message: "usage limit reached", worked: true },
  ];
  const { brain } = scripted(refused);
  const handlers = handlersWith(f, brain);
  const windowReset = later(3 * 3600_000).toISOString();
  await storeOwnUsage(f, machineId, {
    windows: [{ kind: "five_hour", usedPercent: 97, resetsAt: windowReset }],
    source: "turn",
    at: new Date().toISOString(),
  });
  const other = await post(f, "outra conversa");
  await post(f, "@dev um");
  await drainOutbox(f.db, handlers);
  const [a] = await runs(f);
  expect((await resumeJob(f, a?.id ?? ""))?.nextAttemptAt.getTime()).toBe(Date.parse(windowReset) + RESUME_AFTER_MS);

  await storeOwnUsage(f, machineId, { windows: [], source: "turn", at: new Date(0).toISOString() });
  clearPlanLimits();
  const before = Date.now();
  await post(f, "@dev dois", other.id);
  await drainOutbox(f.db, handlers);
  const [, b] = await runs(f);
  expect(b?.status).toBe("waiting_input");
  const at = (await resumeJob(f, b?.id ?? ""))?.nextAttemptAt.getTime() ?? 0;
  // Behind the head of the same plan's line, with no reset known: only the head asks the plan again. This one sleeps
  // on the safety timer, one gap later, and goes on when the head gets through.
  expect(at).toBeGreaterThanOrEqual(before + LINE_SAFETY_MS + RESUME_AFTER_MS + RESUME_GAP_MS);
  expect(at).toBeLessThan(Date.now() + LINE_SAFETY_MS + RESUME_AFTER_MS + RESUME_GAP_MS + 1000);

  // The head alone, with no reset known: the re-checks of the ladder (2 minutes first).
  await f.db.delete(schema.agentRuns);
  const start = Date.now();
  await post(f, "@dev três");
  await drainOutbox(f.db, handlers);
  const [head] = await runs(f);
  const first = (await resumeJob(f, head?.id ?? ""))?.nextAttemptAt.getTime() ?? 0;
  expect(first).toBeGreaterThanOrEqual(start + 2 * 60_000 + RESUME_AFTER_MS);
  expect(first).toBeLessThan(Date.now() + 2 * 60_000 + RESUME_AFTER_MS + 1000);
});

test("the head refused again past its reset puts the line on the safety timer; its turn through, or its stop, still moves them", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const reset = Date.now() + 3600_000;
  await storeOwnUsage(f, machineId, {
    windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: new Date(reset).toISOString() }],
    source: "turn",
    at: new Date().toISOString(),
  });
  const { brain } = scripted(() => [
    { type: "limit" },
    { type: "error", code: "plan_limit", message: "usage limit reached", worked: true },
  ]);
  const handlers = handlersWith(f, brain);
  const root = await post(f, "duas conversas");
  await post(f, "@dev a", root.id);
  await drainOutbox(f.db, handlers);
  await post(f, "@dev b", (await post(f, "outra")).id);
  await drainOutbox(f.db, handlers);
  const [first, behind] = await runs(f);
  expect((await resumeJob(f, behind?.id ?? ""))?.nextAttemptAt.getTime()).toBe(reset + RESUME_AFTER_MS + RESUME_GAP_MS);

  // The head's resume, past the stated reset: refused again with no reset, so the run behind it sleeps a day.
  const resumed = reset + RESUME_AFTER_MS + 1000;
  setSystemTime(new Date(resumed));
  await drainOutbox(f.db, handlers, { now: new Date(resumed) });
  const job = (await resumeJob(f, behind?.id ?? ""))?.nextAttemptAt.getTime() ?? 0;
  expect(job).toBeGreaterThanOrEqual(resumed + LINE_SAFETY_MS);
  const [stored] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, behind?.id ?? ""));
  const wait = (stored?.state as { waitingForBrain?: { until?: string; model?: string | null } } | null)
    ?.waitingForBrain;
  expect(Date.parse(wait?.until ?? "")).toBe(job);
  // The reset it waited for is gone by: it waits for the head's unknown one now.
  expect(wait).not.toHaveProperty("resetsAt");

  // The plan is back after the reset: the head's turn through wakes the run behind it, not a day later.
  setSystemTime(new Date(resumed + 20 * 60_000));
  const key = usageWaitKey({ code: "plan_limit", machineId, kind: "claude_code" });
  const woken = await wakePlanWaits(f.db, f.org.id, key, wait?.model ?? null);
  expect(woken).toContain(behind?.id ?? "");

  // The head stopped instead (its question expired): the run behind it heads the line and re-checks the plan itself.
  const [head] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, first?.id ?? ""));
  await stopRun({ db: f.db, pubsub: f.pubsub }, f.org.id, head as never, "channel", {
    type: "system",
    reason: "consultation_expired",
  });
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.status, "pending"));
  expect(jobs.some((j) => j.payload.runId === behind?.id && j.dedupeKey?.includes(":head:"))).toBe(true);
});

test("runs waiting on one plan resume 60 s apart, people's first; a resume still limited parks again quietly", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const reset = Date.now() + 3600_000;
  await storeOwnUsage(f, machineId, {
    windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: new Date(reset).toISOString() }],
    source: "turn",
    at: new Date().toISOString(),
  });
  const { brain } = scripted(() => [{ type: "done", text: "oi" }]);
  const handlers = handlersWith(f, brain);
  const root = await post(f, "três conversas");
  const roots = [root.id, (await post(f, "outra")).id, (await post(f, "mais uma")).id];
  // The first one is a routine's (background): nobody waits on it.
  await post(f, "@dev a", roots[0]);
  await drainOutbox(f.db, handlers);
  const [bg] = await runs(f);
  await f.db
    .update(schema.agentRuns)
    .set({ background: true })
    .where(eq(schema.agentRuns.id, bg?.id ?? ""));
  await post(f, "@dev b", roots[1]);
  await drainOutbox(f.db, handlers);
  await post(f, "@dev c", roots[2]);
  await drainOutbox(f.db, handlers);
  const [a, b, c] = await runs(f);
  const at = async (id?: string) => (await resumeJob(f, id ?? ""))?.nextAttemptAt.getTime();
  expect(await at(b?.id)).toBe(reset + RESUME_AFTER_MS);
  expect(await at(c?.id)).toBe(reset + RESUME_AFTER_MS + RESUME_GAP_MS);
  expect(await at(a?.id)).toBe(reset + RESUME_AFTER_MS + 2 * RESUME_GAP_MS);

  // Its job runs while the plan is still at its limit: it parks again, with no second note.
  await drainOutbox(f.db, handlers, { now: new Date(reset + RESUME_AFTER_MS + 1000), maxBatches: 5 });
  const again = (await runs(f)).find((r) => r.id === b?.id);
  expect(again?.status).toBe("waiting_input");
  expect(await notes(f, "plan_limit_wait", roots[1])).toHaveLength(1);
});

test("a plan still silent about its reset after a day: the agent's owner hears it once", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain } = scripted(() => [
    { type: "limit" },
    { type: "error", code: "plan_limit", message: "usage limit reached", worked: true },
  ]);
  const handlers = handlersWith(f, brain);
  await post(f, "@dev um");
  await drainOutbox(f.db, handlers);
  const heard = () =>
    f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "plan_reset_unknown"));
  expect(await heard()).toHaveLength(0);
  const waitedADay = async () => {
    const [run] = await runs(f);
    const t = run?.transcript as { usageWait: { since: number } };
    t.usageWait.since = Date.now() - 25 * 3600_000;
    await f.db
      .update(schema.agentRuns)
      .set({ transcript: t as never })
      .where(eq(schema.agentRuns.id, run?.id ?? ""));
    await drainOutbox(f.db, handlers, { now: later(3 * 3600_000), maxBatches: 5 });
  };
  await waitedADay();
  const [notice] = await heard();
  expect(notice?.userId).toBe(f.owner.id);
  expect(notice?.latest).toMatchObject({ title: "Claude" });
  await waitedADay();
  expect(await heard()).toHaveLength(1);
});

test("the budget's wall: the run waits for the next month or a raise, and goes on with what it had", async () => {
  f = await setup({ budgetNanoUsd: 0, reply: () => ({ chunks: ["Feito pela API."] }) });
  await post(f, "@dev resume o relatório");
  await drainOutbox(f.db, f.handlers);
  const [run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  expect(f.provider.calls).toHaveLength(0);
  expect((run?.transcript as { waitingForBrain?: { code: string } } | undefined)?.waitingForBrain?.code).toBe("budget");
  const [note] = await notes(f, "budget_wait");
  expect(note?.meta.usageWait).toEqual({
    code: "budget",
    runId: run?.id,
    forUserId: f.owner.id,
    resetsAt: new Date(nextMonthStart(Date.now())).toISOString(),
  });
  expect((await resumeJob(f, run?.id ?? ""))?.nextAttemptAt.getTime()).toBe(
    nextMonthStart(Date.now()) + RESUME_AFTER_MS,
  );
  const messagesBefore = (run?.transcript as { messages: unknown[] } | undefined)?.messages ?? [];

  // A raise that is still too small: it looks again and parks again quietly.
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { monthlyBudgetNanoUsd: 1 });
  await drainOutbox(f.db, f.handlers);
  expect((await runs(f))[0]?.status).toBe("waiting_input");
  expect(f.provider.calls).toHaveLength(0);
  expect(await notes(f, "budget_wait")).toHaveLength(1);

  // A real raise: it goes on at once, with the same conversation it had.
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { monthlyBudgetNanoUsd: 10_000_000_000 });
  await drainOutbox(f.db, f.handlers);
  expect((await runs(f))[0]?.status).toBe("done");
  expect(f.provider.calls).toHaveLength(1);
  expect(f.provider.calls[0]?.request.messages.slice(0, messagesBefore.length)).toEqual(messagesBefore as never);
  expect((await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).at(-1)?.body).toBe("Feito pela API.");
});

test("other runs' reservations filling the budget: the run looks again in minutes, quietly", async () => {
  f = await setup({ budgetNanoUsd: 1_000_000_000, reply: () => ({ chunks: ["ok"] }) });
  const first = await post(f, "@dev um");
  await drainOutbox(f.db, f.handlers);
  await f.db.insert(schema.budgetReservations).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    periodStart: `${new Date().toISOString().slice(0, 8)}01`,
    amountNanoUsd: 999_900_000,
    expiresAt: later(60_000),
  });
  await f.db.update(schema.agentBudgetPeriods).set({ reservedNanoUsd: 999_900_000 });
  const before = Date.now();
  await post(f, "@dev dois", first.id);
  await drainOutbox(f.db, f.handlers);
  const [, run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  const at = (await resumeJob(f, run?.id ?? ""))?.nextAttemptAt.getTime() ?? 0;
  expect(at).toBeGreaterThanOrEqual(before + 2 * 60_000);
  expect(at).toBeLessThan(Date.now() + 2 * 60_000 + RESUME_AFTER_MS + 1000);
  expect(await notes(f, "budget_wait", first.id)).toHaveLength(0);
});

test("a routine waiting on the plan says so in Rotinas, not running, and its people hear it once", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const deps = { db: f.db, pubsub: f.pubsub, context: f.context };
  const routine = await createRoutine(deps, f.owner.id, f.org.id, {
    name: "Deploys",
    agentId: f.agent.id,
    prompt: "Check the deploys.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "schedule", phrase: "todo dia às 8h" },
  });
  await runRoutineNow(deps, f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, handlers);
  const [run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  expect(f.provider.calls).toHaveLength(0);
  const [view] = await listRoutines(f.db, f.owner.id, f.org.id);
  // Stopped at the plan's own limit: it waits for the Claude plan, with nothing to continue.
  expect(view?.state).toBe("usage_paused");
  expect(view?.usagePause?.limit).toBe(true);
  expect(view?.usagePause?.plan).toBe("Claude");
  expect(view?.usagePause?.resetsAt).toBeString();
  expect([view?.recentRuns[0]?.status, view?.recentRuns[0]?.code]).toEqual(["waiting", "waiting_plan"]);
  const heard = () =>
    f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "routine_waiting_plan"));
  expect((await heard()).map((n) => n.userId)).toEqual([f.owner.id]);
  // Its resume finds the plan still limited: it parks again, and nobody hears it twice.
  await drainOutbox(f.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000), maxBatches: 5 });
  expect((await runs(f))[0]?.status).toBe("waiting_input");
  expect((await heard())[0]?.count ?? 1).toBe(1);
  expect(await heard()).toHaveLength(1);
});

test("routines waiting on one plan with a known reset: one row counting them, pushed only once overdue, done when the plan answers", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  let limited = true;
  const resetsAt = later(3600_000).toISOString();
  const { brain } = scripted(() =>
    limited
      ? [
          { type: "limit", resetsAt },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
        ]
      : [{ type: "done", text: "ok" }],
  );
  const handlers = handlersWith(f, brain);
  await registerPushDevice(f.db, f.owner.id, { token: "ExponentPushToken[test-0001]", platform: "ios", locale: "en" });
  const deps = { db: f.db, pubsub: f.pubsub, context: f.context };
  for (const name of ["Deploys", "Invoices"]) {
    const routine = await createRoutine(deps, f.owner.id, f.org.id, {
      name,
      agentId: f.agent.id,
      prompt: `Check the ${name.toLowerCase()}.`,
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "schedule", phrase: "todo dia às 8h" },
    });
    await runRoutineNow(deps, f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, handlers);
  }
  expect((await runs(f)).map((r) => r.status)).toEqual(["waiting_input", "waiting_input"]);
  const heard = () =>
    f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "routine_waiting_plan"));
  const [row, ...more] = await heard();
  expect(more).toEqual([]);
  expect(row?.count).toBe(2);
  expect(row?.latest).toMatchObject({ plan: "Claude", resetsAt });
  // Its one push waits for the reset and the margin: a plan back by then closes the row first.
  const pushes = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
  expect(pushes.map((j) => j.nextAttemptAt.getTime())).toEqual([Date.parse(resetsAt) + ROUTINE_PLAN_LATE_MS]);

  limited = false;
  const back = new Date(Date.parse(resetsAt) + RESUME_AFTER_MS + 2 * RESUME_GAP_MS + 1000);
  setSystemTime(back);
  await drainOutbox(f.db, handlers, { now: back });
  expect((await heard())[0]?.doneAt).toBeInstanceOf(Date);
});

const limitedUntil = (resetsAt: string): BrainEvent[] => [
  { type: "limit", resetsAt },
  { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
];

/** A routine of the fixture's agent, fired by hand and drained: what a slot of it does. */
async function firedRoutine(name: string, handlers: ReturnType<typeof handlersWith>) {
  const deps = { db: f.db, pubsub: f.pubsub, context: f.context };
  // Half a day away: a test that moves the clock past a reset never reaches its own slot.
  const routine = await createRoutine(deps, f.owner.id, f.org.id, {
    name,
    agentId: f.agent.id,
    prompt: `Check the ${name.toLowerCase()}.`,
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "schedule", phrase: `0 ${(new Date().getUTCHours() + 12) % 24} * * *` },
  });
  const fire = async () => {
    await runRoutineNow(deps, f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, handlers);
  };
  await fire();
  return { routine, fire };
}
const planWaitRows = () =>
  f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "routine_waiting_plan"));

/** Whether each update of that row told the open apps (`alert`), from now on. */
function planWaitAlerts() {
  const alerts: unknown[] = [];
  f.pubsub.subscribe(userTopic(f.org.id, f.owner.id), (e) => {
    const event = e as { type: string; alert?: boolean; notification?: { kind: string } };
    if (event.type === "notification.upserted" && event.notification?.kind === "routine_waiting_plan")
      alerts.push(event.alert);
  });
  return alerts;
}

test("a routine whose next slots replace the parked one is one routine in the row, pushed once", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  // The plan never says when it comes back: the push goes at once.
  const { brain } = scripted(() => [
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  await registerPushDevice(f.db, f.owner.id, { token: "ExponentPushToken[test-0002]", platform: "ios", locale: "en" });
  const alerts = planWaitAlerts();
  const deploys = await firedRoutine("Deploys", handlers);
  await f.db.update(schema.notifications).set({ readAt: new Date() });
  await deploys.fire();
  await deploys.fire();
  expect((await runs(f)).map((r) => r.status)).toEqual(["canceled", "canceled", "waiting_input"]);
  expect((await planWaitRows()).map((n) => [n.count, n.doneAt])).toEqual([[1, null]]);
  expect((await planWaitRows())[0]?.readAt).toBeInstanceOf(Date);
  expect(alerts).toEqual([true]);
  await firedRoutine("Invoices", handlers);
  await deploys.fire();
  expect((await planWaitRows()).map((n) => [n.count, n.doneAt])).toEqual([[2, null]]);
  expect(await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"))).toHaveLength(1);
});

test("a routine stopped while it waits on the plan leaves the row, which speaks of the one still waiting", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain } = scripted(() => limitedUntil(later(3600_000).toISOString()));
  const handlers = handlersWith(f, brain);
  const deploys = await firedRoutine("Deploys", handlers);
  const invoices = await firedRoutine("Invoices", handlers);
  const deps = { db: f.db, pubsub: f.pubsub };
  await haltRoutineRuns(deps, f.org.id, invoices.routine.id, { code: "deleted", byUserId: f.owner.id });
  const [row] = await planWaitRows();
  expect([row?.count, row?.doneAt, row?.source]).toEqual([
    1,
    null,
    { routineId: deploys.routine.id, label: "Deploys" },
  ]);
  expect(row?.latest).toMatchObject({ title: "Deploys", routineIds: [deploys.routine.id] });
  expect(row?.actors).toEqual([{ type: "agent", id: f.agent.id }]);
  await haltRoutineRuns(deps, f.org.id, deploys.routine.id, { code: "stopped", byUserId: f.owner.id });
  expect((await planWaitRows()).map((n) => n.doneAt)).toEqual([expect.any(Date)]);
});

test("a plan that lets one routine through and refuses the next again keeps that one's row, its push held for the new reset", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const start = Date.now();
  const first = start + 3600_000;
  const second = start + 6 * 3600_000;
  // Whichever asks first after the reset gets through.
  let through: string | undefined;
  const { brain } = scripted((_, turn) => {
    if (Date.now() < first) return limitedUntil(new Date(first).toISOString());
    through ??= turn.runId;
    return turn.runId === through ? [{ type: "done", text: "ok" }] : limitedUntil(new Date(second).toISOString());
  });
  const handlers = handlersWith(f, brain);
  await registerPushDevice(f.db, f.owner.id, { token: "ExponentPushToken[test-0004]", platform: "ios", locale: "en" });
  const fired = [await firedRoutine("Deploys", handlers), await firedRoutine("Invoices", handlers)];
  const alerts = planWaitAlerts();
  const back = first + RESUME_AFTER_MS + 2 * RESUME_GAP_MS + 1000;
  for (const at of [back, back + 5 * 60_000]) {
    setSystemTime(new Date(at));
    await drainOutbox(f.db, handlers, { now: new Date(at) });
  }
  const slots = (await runs(f)).filter((run) => run.background);
  expect(slots.map((run) => run.status).sort()).toEqual(["done", "waiting_input"]);
  const left = fired[slots.findIndex((run) => run.status === "waiting_input")]?.routine;
  const [row, ...more] = await planWaitRows();
  expect(more).toEqual([]);
  expect([row?.count, row?.doneAt, row?.source.label]).toEqual([1, null, left?.name]);
  expect(row?.latest).toMatchObject({
    title: left?.name,
    routineIds: [left?.id],
    resetsAt: new Date(second).toISOString(),
  });
  // The open apps read the new count and the new reset, with nothing said.
  expect(alerts.length).toBeGreaterThan(0);
  expect(alerts.every((a) => a === false)).toBe(true);

  const push = createFakePushSender();
  const deliverAt = (at: number) => deliverPush({ db: f.db, push, now: () => new Date(at) }, row?.id ?? "");
  expect((await deliverAt(first + ROUTINE_PLAN_LATE_MS)).sent).toBe(0);
  const queued = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
  expect(queued.map((j) => j.nextAttemptAt.getTime())).toContain(second + ROUTINE_PLAN_LATE_MS);
  expect((await deliverAt(second + ROUTINE_PLAN_LATE_MS)).sent).toBe(1);
  expect(push.sent.map((p) => [p.title, p.body])).toEqual([
    ["Uma rotina está esperando o plano renovar", left?.name ?? ""],
  ]);
});

test("a routine whose turn got through leaves the row while its run goes on", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain } = scripted(() => limitedUntil(later(3600_000).toISOString()));
  await firedRoutine("Deploys", handlersWith(f, brain));
  const [run] = await f.db.update(schema.agentRuns).set({ status: "running" }).returning();
  if (!run) throw new Error("no run");
  await routineRunAnswered({ db: f.db }, run);
  expect((await planWaitRows()).map((n) => n.doneAt)).toEqual([expect.any(Date)]);
});

test("a row the person marked done stays done for the routines it listed, until they run again", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  let limited = true;
  const { brain } = scripted(() =>
    limited
      ? [{ type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false }]
      : [{ type: "done", text: "ok" }],
  );
  const handlers = handlersWith(f, brain);
  await registerPushDevice(f.db, f.owner.id, { token: "ExponentPushToken[test-0005]", platform: "ios", locale: "en" });
  const pushes = async () =>
    (await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"))).length;
  const deploys = await firedRoutine("Deploys", handlers);
  const [row] = await planWaitRows();
  await markNotificationDone({ db: f.db }, f.owner.id, f.org.id, row?.id ?? "", true);
  await deploys.fire();
  await deploys.fire();
  expect((await planWaitRows()).map((n) => n.doneAt)).toEqual([expect.any(Date)]);
  expect(await pushes()).toBe(1);
  // Another routine was never in it: it is told.
  await firedRoutine("Invoices", handlers);
  await deploys.fire();
  expect((await planWaitRows()).filter((n) => !n.doneAt).map((n) => [n.count, n.source.label])).toEqual([
    [1, "Invoices"],
  ]);

  // A refusal with no reset is remembered for a while: past it, the plan is asked again.
  setSystemTime(later(UNKNOWN_LIMIT_MS + 1000));
  limited = false;
  await deploys.fire();
  limited = true;
  setSystemTime(later(60_000));
  await deploys.fire();
  expect((await planWaitRows()).filter((n) => !n.doneAt).map((n) => [n.count, n.source.label])).toEqual([
    [1, "Deploys"],
  ]);
});

test("a row from before one spoke for a plan closes when its routine stops, or parks again and has the plan's", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain } = scripted(() => limitedUntil(later(3600_000).toISOString()));
  const handlers = handlersWith(f, brain);
  const deploys = await firedRoutine("Deploys", handlers);
  const invoices = await firedRoutine("Invoices", handlers);
  await f.db.delete(schema.notifications);
  const old = (r: { id: string; name: string }) =>
    notify(
      { db: f.db },
      {
        orgId: f.org.id,
        userIds: [f.owner.id],
        kind: "routine_waiting_plan",
        groupKey: `routine_waiting_plan:${r.id}:none`,
        source: { routineId: r.id, label: r.name },
        latest: { title: r.name },
      },
    );
  await old(deploys.routine);
  await old(invoices.routine);
  const open = async () => (await planWaitRows()).filter((n) => !n.doneAt).map((n) => [n.source.label, n.groupKey]);
  await haltRoutineRuns({ db: f.db }, f.org.id, deploys.routine.id, { code: "deleted", byUserId: f.owner.id });
  expect(await open()).toEqual([["Invoices", `routine_waiting_plan:${invoices.routine.id}:none`]]);
  await invoices.fire();
  expect(await open()).toEqual([["Invoices", expect.not.stringContaining(invoices.routine.id)]]);
});

test("while the reset is ahead no device or open app is told; overdue, only if a routine is still parked", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const resetsAt = later(3600_000).toISOString();
  const { brain } = scripted(() => [
    { type: "limit", resetsAt },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const alerts = planWaitAlerts();
  await registerPushDevice(f.db, f.owner.id, { token: "ExponentPushToken[test-0003]", platform: "ios", locale: "en" });
  await firedRoutine("Deploys", handlersWith(f, brain));
  expect(alerts).toEqual([false]);

  const [row] = await planWaitRows();
  const push = createFakePushSender();
  const overdue = () =>
    deliverPush({ db: f.db, push, now: () => new Date(Date.parse(resetsAt) + ROUTINE_PLAN_LATE_MS) }, row?.id ?? "");
  expect((await overdue()).sent).toBe(1);
  // Woken and at work on a long turn: its row is open until the turn ends, and the push looks again later.
  await f.db.update(schema.agentRuns).set({ status: "running" });
  expect((await overdue()).sent).toBe(0);
  const queued = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
  expect(queued.map((j) => j.nextAttemptAt.getTime())).toContain(Date.parse(resetsAt) + 2 * ROUTINE_PLAN_LATE_MS);
  // Another routine parked on the same plan, which this person's row doesn't list, is no reason to push them.
  await firedRoutine("Invoices", handlersWith(f, brain));
  await f.db.update(schema.notifications).set({ latest: row?.latest ?? {}, count: 1 });
  expect((await runs(f)).map((run) => run.status)).toEqual(["running", "waiting_input"]);
  expect((await overdue()).sent).toBe(0);
});

test("an overdue push that goes while the routine's next slot asks the plan looks again later, and is never lost", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const resetsAt = later(3600_000).toISOString();
  const late = Date.parse(resetsAt) + ROUTINE_PLAN_LATE_MS;
  const push = createFakePushSender();
  let asking: ReturnType<typeof deliverPush> | undefined;
  const deliverAt = async (at: number) => {
    const [row] = await planWaitRows();
    return deliverPush({ db: f.db, push, now: () => new Date(at) }, row?.id ?? "");
  };
  const refused: BrainEvent = { type: "error", code: "plan_limit", message: "You've hit your limit", worked: false };
  const { brain } = scripted(() => {
    if (Date.now() < Date.parse(resetsAt)) return [{ type: "limit", resetsAt }, refused];
    if (Date.now() < late) return [refused];
    // The slot took the parked run's place, and nothing says yet that it waits too.
    asking ??= deliverAt(late);
    return [refused];
  });
  await registerPushDevice(f.db, f.owner.id, { token: "ExponentPushToken[test-0005]", platform: "ios", locale: "en" });
  const handlers = handlersWith(f, brain);
  const { fire } = await firedRoutine("Deploys", handlers);
  // Asked again after the reset, the plan refuses without saying until when: its next look is not due at the slot.
  for (const at of [Date.parse(resetsAt) + RESUME_AFTER_MS + 1000, late - 60_000]) {
    setSystemTime(new Date(at));
    await drainOutbox(f.db, handlers);
  }
  setSystemTime(new Date(late));
  await fire();
  expect((await asking)?.sent).toBe(0);
  expect((await runs(f)).map((run) => run.status)).toEqual(["canceled", "waiting_input"]);
  expect((await planWaitRows()).map((n) => [n.count, n.doneAt, n.readAt])).toEqual([[1, null, null]]);
  const queued = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
  expect(queued.map((j) => j.nextAttemptAt.getTime())).toContain(late + ROUTINE_PLAN_LATE_MS);
  expect((await deliverAt(late + ROUTINE_PLAN_LATE_MS)).sent).toBe(1);
});

test("a parked run its routine's next firing replaces still says what it waited on, and what stopped it", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const { brain } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const deps = { db: f.db, pubsub: f.pubsub, context: f.context };
  const routine = await createRoutine(deps, f.owner.id, f.org.id, {
    name: "Deploys",
    agentId: f.agent.id,
    prompt: "Check the deploys.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "schedule", phrase: "todo dia às 8h" },
  });
  await runRoutineNow(deps, f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, handlers);
  const [parked] = await runs(f);
  expect(parked?.status).toBe("waiting_input");
  // Its next firing takes the slot: the run that waited on the plan is stopped for it.
  await runRoutineNow(deps, f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, handlers);
  const [stopped] = await runs(f);
  expect([stopped?.id, stopped?.status, stopped?.error]).toEqual([parked?.id, "canceled", "routine_waiting_plan"]);

  const told = (await operatorRuns(f.db, f.org.id, { limit: 10 }))?.runs.find((r) => r.id === parked?.id);
  expect(told).toMatchObject({
    status: "canceled",
    // What it waited on when it ended: the plan of its computer's own sign-in.
    waitCode: "plan_limit",
    waitAccountId: null,
    waitAccountMachineId: machineId,
    canceled: { by: "system", userId: null, agentId: null, reason: "routine_waiting_plan" },
    errorCode: "run.canceled",
    error: "routine_waiting_plan",
  });
  expect(told?.waitResetsAt).toBeInstanceOf(Date);
});

test("a routine slot that waited on the plan past 12 hours is missed for the plan; one cut mid-work isn't", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  await storeOwnUsage(f, machineId, {
    windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: later(3600_000).toISOString() }],
    source: "turn",
    at: new Date().toISOString(),
  });
  const { brain } = scripted(() => [{ type: "done", text: "ok" }]);
  const handlers = handlersWith(f, brain);
  const deps = { db: f.db, pubsub: f.pubsub, context: f.context };
  const routine = await createRoutine(deps, f.owner.id, f.org.id, {
    name: "Deploys",
    agentId: f.agent.id,
    prompt: "Check the deploys.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "schedule", phrase: "todo dia às 8h" },
  });
  await runRoutineNow(deps, f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, handlers);
  const [run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  await f.db.update(schema.routineRuns).set({ at: new Date(Date.now() - 13 * 3600_000) });
  const setCut = async (cut: boolean) => {
    const [r] = await runs(f);
    const t = r?.transcript as { interruptedTurn?: unknown };
    if (cut) t.interruptedTurn = { prompt: "Check the deploys.", executed: [], drops: 0, cause: "plan_limit" };
    else delete t.interruptedTurn;
    await f.db
      .update(schema.agentRuns)
      .set({ transcript: t as never })
      .where(eq(schema.agentRuns.id, r?.id ?? ""));
  };
  await setCut(true);
  await drainOutbox(f.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000), maxBatches: 5 });
  expect((await runs(f))[0]?.status).toBe("waiting_input");
  const [open] = await f.db.select().from(schema.routineRuns);
  expect(open?.status).not.toBe("missed");

  await setCut(false);
  await drainOutbox(f.db, handlers, { now: later(2 * 3600_000 + RESUME_AFTER_MS + 1000), maxBatches: 5 });
  const [missed] = await f.db.select().from(schema.routineRuns);
  expect([missed?.status, missed?.code]).toEqual(["missed", "waiting_plan_late"]);
  // Missed for its plan: said once, as a routine that didn't run, where its wait stayed in the inbox.
  const told = await f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "routine_failed"));
  expect(told.map((n) => [n.userId, (n.latest as { reason?: string }).reason])).toEqual([
    [f.owner.id, "waiting_plan_late"],
  ]);
});

test("a refusal known only from its words holds until the first window resets, never the next window's", () => {
  const at = Date.parse("2026-11-02T10:00:00Z");
  const usage: PlanUsage = {
    windows: [
      { kind: "five_hour", usedPercent: 97, resetsAt: "2026-11-02T14:00:00Z" },
      { kind: "seven_day", usedPercent: 40, resetsAt: "2026-11-07T10:00:00Z" },
    ],
    limited: true,
    source: "turn",
    at: new Date(at).toISOString(),
  };
  expect(storedPlanLimit(usage, at)).toEqual({ until: Date.parse("2026-11-02T14:00:00Z") });
  expect(storedPlanLimit(usage, Date.parse("2026-11-02T15:00:00Z"))).toBeNull();
  // No window known: it holds a while, then a turn asks the plan again.
  const bare: PlanUsage = { windows: [], limited: true, source: "turn", at: new Date(at).toISOString() };
  expect(storedPlanLimit(bare, at + 60_000)).toEqual({ until: null });
  expect(storedPlanLimit(bare, at + 3600_000)).toBeNull();
});

test("a refusal known only from its words, after a window's stored reset passed: the reset is unknown, never the week's", () => {
  const at = Date.parse("2026-11-02T18:00:00Z");
  // The 5 hours were read before their 14:00 reset; the plan refused at 18:00 with no rate_limit_event.
  const usage: PlanUsage = {
    windows: [
      { kind: "five_hour", usedPercent: 60, resetsAt: "2026-11-02T14:00:00Z", at: "2026-11-02T10:00:00Z" },
      { kind: "seven_day", usedPercent: 40, resetsAt: "2026-11-07T10:00:00Z", at: "2026-11-02T10:00:00Z" },
    ],
    limited: true,
    source: "turn",
    at: new Date(at).toISOString(),
  };
  expect(bindingReset(usage, at)).toBeNull();
  // It holds a while, then a turn asks the plan again, days before the week resets.
  expect(storedPlanLimit(usage, at + 60_000)).toEqual({ until: null });
  expect(storedPlanLimit(usage, at + UNKNOWN_LIMIT_MS)).toBeNull();
  expect(planLimitOf("m1", "claude_code", undefined, usage, at + UNKNOWN_LIMIT_MS)).toBeNull();
  // A full window still says its own reset.
  const full: PlanUsage = {
    ...usage,
    windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: "2026-11-02T20:00:00Z" }, ...usage.windows.slice(1)],
  };
  expect(bindingReset(full, at)).toBe(Date.parse("2026-11-02T20:00:00Z"));
});

test("a full month with the 5 hours and the week free holds no run until the plan refuses one", () => {
  const at = Date.parse("2026-12-11T18:00:00Z");
  const usage: PlanUsage = {
    windows: [
      { kind: "five_hour", usedPercent: 12, resetsAt: "2026-12-11T21:00:00Z" },
      { kind: "seven_day", usedPercent: 30, resetsAt: "2026-12-15T10:00:00Z" },
      { kind: "monthly", usedPercent: 100, resetsAt: "2027-01-01T00:00:00Z" },
    ],
    source: "turn",
    at: new Date(at).toISOString(),
  };
  expect(storedPlanLimit(usage, at + 60_000)).toBeNull();
  // A refusal with no reset of its own waits for the 5 hours, never the month.
  expect(bindingReset(usage, at + 60_000)).toBe(Date.parse("2026-12-11T21:00:00Z"));
  // The plan refused a turn: the month holds then, until it resets.
  expect(storedPlanLimit({ ...usage, limited: true }, at + 60_000)).toEqual({
    until: Date.parse("2027-01-01T00:00:00Z"),
  });
  // A full 5 hours still holds as before.
  const fiveFull: PlanUsage = {
    ...usage,
    windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: "2026-12-11T21:00:00Z" }, ...usage.windows.slice(1)],
  };
  expect(storedPlanLimit(fiveFull, at + 60_000)).toEqual({ until: Date.parse("2027-01-01T00:00:00Z") });
});

test("a full window read too long ago holds no run without a new refusal", () => {
  const at = Date.parse("2026-12-11T08:00:00Z");
  const usage: PlanUsage = {
    windows: [
      { kind: "five_hour", usedPercent: 20, resetsAt: "2026-12-11T12:00:00Z" },
      { kind: "seven_day", usedPercent: 100, resetsAt: "2026-12-14T10:00:00Z" },
    ],
    source: "turn",
    at: new Date(at).toISOString(),
  };
  expect(storedPlanLimit(usage, at + 3600_000)).toEqual({ until: Date.parse("2026-12-14T10:00:00Z") });
  // Seven hours on, the week may have started again early: a turn asks the plan.
  expect(storedPlanLimit(usage, at + 7 * 3600_000)).toBeNull();
  expect(bindingReset(usage, at + 7 * 3600_000)).toBeNull();
});

/** A scheduled slot of a routine of the agent's, started now. */
async function routineSlot(fx: Fixture) {
  const deps = { db: fx.db, pubsub: fx.pubsub, context: fx.context };
  const routine = await createRoutine(deps, fx.owner.id, fx.org.id, {
    name: "Resumo da manhã",
    agentId: fx.agent.id,
    prompt: "Summarize the night.",
    target: { type: "channel", channelId: fx.general.id },
    trigger: { type: "schedule", phrase: "todo dia às 8h" },
  });
  await runRoutineNow(deps, fx.owner.id, fx.org.id, routine.id);
  await fx.db.update(schema.routineRuns).set({ trigger: "schedule" });
  return routine.id;
}

test("a turn that goes through on the plan wakes the runs parked on its limit now, a routine's slot too", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  // The reading a slot parked on said the reset is hours away (stale, or an unknown reset's re-checks).
  await storeOwnUsage(f, machineId, {
    windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: later(3 * 3600_000).toISOString() }],
    source: "turn",
    at: new Date().toISOString(),
  });
  const { brain, seen } = scripted(() => [{ type: "done", text: "Resumo pronto." }]);
  const handlers = handlersWith(f, brain);
  await routineSlot(f);
  await drainOutbox(f.db, handlers);
  const [slot] = await runs(f);
  expect(slot?.status).toBe("waiting_input");

  // The plan has room again and a person's message goes through on it.
  await storeOwnUsage(f, machineId, { windows: [], source: "turn", at: new Date().toISOString() });
  clearPlanLimits();
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect((await runs(f)).map((r) => r.status)).toEqual(["done", "done"]);
});

test("a turn cut at the plan's limit with its reset 90 minutes away goes on once another run's turn gets through on that sign-in", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const resetsAt = later(90 * 60_000).toISOString();
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          {
            type: "tool_call",
            id: "t1",
            name: "Bash",
            input: { command: "bun run migrate" },
            executed: { content: "ok" },
          },
          { type: "limit", resetsAt },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: true },
        ]
      : [{ type: "done", text: "Feito." }],
  );
  const handlers = handlersWith(f, brain);
  await post(f, "@dev roda a migração");
  await drainOutbox(f.db, handlers);
  const [cut] = await runs(f);
  expect(cut?.status).toBe("waiting_input");
  expect((await resumeJob(f, cut?.id ?? ""))?.nextAttemptAt.getTime()).toBe(Date.parse(resetsAt) + RESUME_AFTER_MS);

  // The sign-in has room again long before that reset: another conversation's turn goes through on it.
  clearPlanLimits();
  await post(f, "@dev e o resumo de ontem?", (await post(f, "outra conversa")).id);
  await drainOutbox(f.db, handlers);
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  expect(jobs.some((j) => j.payload.runId === cut?.id && j.dedupeKey?.includes(":plan_back:"))).toBe(true);
  expect(seen).toHaveLength(3);
  expect((await runs(f)).map((r) => r.status)).toEqual(["done", "done"]);
});

test("a wait on the plan whose wake job was lost is woken by the sweep once its time passed, again if that fails", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          { type: "limit", resetsAt: later(150).toISOString() },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
        ]
      : [{ type: "done", text: "Resumo pronto." }],
  );
  const handlers = handlersWith(f, brain);
  await routineSlot(f);
  await drainOutbox(f.db, handlers);
  const [slot] = await runs(f);
  expect(slot?.status).toBe("waiting_input");
  const job = await resumeJob(f, slot?.id ?? "");
  // Its job died (it failed its attempts, or was lost): nothing else would ever wake it.
  await f.db
    .update(schema.outbox)
    .set({ status: "failed" })
    .where(eq(schema.outbox.id, job?.id ?? ""));
  await Bun.sleep(200);
  const swept = await recoverStaleRuns({ db: f.db, pubsub: f.pubsub }, { now: later(RESUME_AFTER_MS + 3 * 60_000) });
  expect(swept.requeued).toEqual([slot?.id ?? ""]);
  // The sweep's own job fails too (the database away at the reset): a later sweep tries again.
  await f.db
    .update(schema.outbox)
    .set({ status: "failed" })
    .where(and(eq(schema.outbox.status, "pending"), eq(schema.outbox.kind, "agent_run.execute")));
  const again = await recoverStaleRuns({ db: f.db, pubsub: f.pubsub }, { now: later(RESUME_AFTER_MS + 4 * 60_000) });
  expect(again.requeued).toEqual([slot?.id ?? ""]);
  await drainOutbox(f.db, handlers, { now: later(RESUME_AFTER_MS + 4 * 60_000) });
  expect(seen).toHaveLength(2);
  expect((await runs(f))[0]?.status).toBe("done");
});

test("back from a wait on the plan, the agent's status moves at once: the apps don't keep saying it waits", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const statusEvents: unknown[] = [];
  f.pubsub.subscribe(orgTopic(f.org.id), (e) => {
    if ((e as { event?: { type?: string } }).event?.type === "agent.status") statusEvents.push(e);
  });
  let atResume = -1;
  const { brain } = scripted((n) => {
    if (n === 1) atResume = statusEvents.length;
    return n === 0
      ? [
          { type: "limit", resetsAt: later(150).toISOString() },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
        ]
      : [{ type: "done", text: "oi" }];
  });
  const handlers = handlersWith(f, brain);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  // Waiting on its plan with nothing to fall back on: out of office, with how many conversations wait (ADR 0084 §12).
  const [status] = await loadAgentStatuses(f.db, f.org.id);
  expect(status).toMatchObject({ presence: "out", status: { kind: "out_of_plan", count: 1 } });
  const parked = statusEvents.length;
  await Bun.sleep(200);
  await drainOutbox(f.db, handlers, { now: later(RESUME_AFTER_MS + RESUME_GAP_MS) });
  // Told before its first turn back, not only when it ends.
  expect(atResume).toBeGreaterThan(parked);
});

for (const signIn of ["account", "own"] as const)
  test(`a Gemini turn refused at its limit waits for the reset; only an account's plan, whose usage is read, promises to notice it freed sooner (${signIn})`, async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    const machineId = await computerAgent(f, { brain: "antigravity" });
    if (signIn === "account") {
      const accountId = crypto.randomUUID();
      await f.db.insert(schema.machineAccounts).values({
        id: accountId,
        orgId: f.org.id,
        machineId,
        kind: "antigravity",
        label: "Gemini",
        status: "active",
        createdBy: f.owner.id,
      });
      await f.db.update(schema.agents).set({ brainAccountId: accountId }).where(eq(schema.agents.id, f.agent.id));
    }
    const brain: Brain = {
      kind: "antigravity",
      async *run() {
        yield { type: "limit", resetsAt: later(3600_000).toISOString() };
        yield { type: "error", code: "plan_limit", message: "Individual quota reached", worked: false };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { antigravity: () => brain },
      machines: {
        status: async (id) => ({
          ...statusOf(id),
          protocol: MACHINE_PROTOCOL_VERSION,
          executors: { antigravity: { version: "agy 1.4.12" }, detectedAt: new Date().toISOString() },
        }),
      },
      planLimitGraceMs: 50,
    });
    await post(f, "@dev oi");
    await drainOutbox(f.db, handlers);
    const [note, ...rest] = [...(await notes(f, "plan_limit_wait")), ...(await notes(f, "plan_limit_wait_reset"))];
    expect(rest).toEqual([]);
    // The apps say "If it's freed sooner…" by the code alone: the stored body has no reset time to say.
    expect(note?.meta.bodyCode).toBe(signIn === "account" ? "plan_limit_wait" : "plan_limit_wait_reset");
    expect(note?.body).toBe("O plano do Gemini chegou ao limite. Respondo assim que ele renovar.");
    expect(note?.meta.usageWait).toMatchObject({ code: "plan_limit" });
  });

test("Don't run it: who asked cancels a reply waiting on the plan; its note says so and nothing runs at the reset", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain, seen } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await runs(f);
  const [note] = await notes(f, "plan_limit_wait");
  expect(note?.meta.usageWait).toMatchObject({ code: "plan_limit", runId: run?.id, forUserId: f.owner.id });

  await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, run?.id ?? "");
  expect((await runs(f))[0]?.status).toBe("canceled");
  const [after] = await notes(f, "plan_limit_wait");
  expect((after?.meta.usageWait as { canceled?: boolean } | undefined)?.canceled).toBe(true);
  expect(await resumeJob(f, run?.id ?? "")).toBeUndefined();
  // Still out of office (the plan is still at its limit), with nothing waiting anymore.
  const [status] = await loadAgentStatuses(f.db, f.org.id);
  expect(status?.status).toMatchObject({ kind: "out_of_plan" });
  expect(status?.status?.count).toBeUndefined();
  await drainOutbox(f.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + RESUME_GAP_MS) });
  expect(seen).toHaveLength(1);
});

test("one catch-up per conversation: a later ask joins the waiting run, its Não rodar stops both, and a new ask right after a cancel stays quiet", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const resetsAt = later(3600_000).toISOString();
  const { brain } = scripted(() => [
    { type: "limit", resetsAt },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const first = await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  // The channel's main timeline: a second ask joins the waiting run (no second run, no second note, no early look).
  const second = await post(f, "@dev e aí?");
  await drainOutbox(f.db, handlers);
  const [a, ...more] = await runs(f);
  expect(more).toHaveLength(0);
  expect(a?.status).toBe("waiting_input");
  expect(a?.pendingMessageIds).toEqual([second.id]);
  const looks = (await f.db.select().from(schema.outbox)).filter(
    (j) => j.kind === "agent_run.execute" && j.payload.runId === a?.id && j.status === "pending",
  );
  expect(looks.map((j) => j.dedupeKey)).toEqual([expect.stringContaining(":usage:")]);
  const [note, ...others] = await notes(f, "plan_limit_wait");
  expect(others).toHaveLength(0);
  expect(note?.meta.usageWait).toMatchObject({ runId: a?.id });
  // Each ask's receipt says it waits on the plan, not that the agent waits for an answer.
  const receiptOf = async (id: string) =>
    (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).find((m) => m.id === id)?.receipts?.handled[0];
  expect(await receiptOf(second.id)).toMatchObject({ status: "waiting_input", usage: "plan" });

  // Não rodar: the catch-up goes with what joined it, nothing is handed on to a run of its own.
  await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, a?.id ?? "");
  expect((await runs(f)).map((r) => r.status)).toEqual(["canceled"]);
  expect(await receiptOf(first.id)).toMatchObject({ status: "canceled" });
  expect(await receiptOf(second.id)).toMatchObject({ status: "canceled" });
  expect((await notes(f, "plan_limit_wait"))[0]?.meta.usageWait).toMatchObject({ canceled: true });

  // Asked again right after: the receipt says it waits, the note isn't repeated.
  await post(f, "@dev e agora?");
  await drainOutbox(f.db, handlers);
  expect((await runs(f))[1]?.status).toBe("waiting_input");
  expect(await notes(f, "plan_limit_wait")).toHaveLength(1);

  // A while after the cancel, a new ask is told again.
  await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, (await runs(f))[1]?.id ?? "");
  await f.db
    .update(schema.messages)
    .set({
      meta: {
        ...note?.meta,
        usageWait: {
          ...(note?.meta.usageWait as object),
          canceled: true,
          canceledAt: later(-CANCELED_NOTE_QUIET_MS - 1000).toISOString(),
        },
      },
    })
    .where(eq(schema.messages.id, note?.id ?? ""));
  await post(f, "@dev oi de novo");
  await drainOutbox(f.db, handlers);
  expect(await notes(f, "plan_limit_wait")).toHaveLength(2);
});

test("two people asking in a channel each get a catch-up and a note of their own: neither stops the other's", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const resetsAt = later(3600_000).toISOString();
  const { brain } = scripted(() => [
    { type: "limit", resetsAt },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, f.general.id, {
    body: "@dev e eu?",
  });
  await drainOutbox(f.db, handlers);
  // Her ask never joins the owner's run: the agent waits on the plan for each of them apart.
  const [a, b, ...more] = await runs(f);
  expect(more).toHaveLength(0);
  expect(a?.pendingMessageIds).toEqual([]);
  expect(b).toMatchObject({ triggerMessageId: asked.id, status: "waiting_input" });
  expect(await notes(f, "plan_limit_wait")).toHaveLength(2);
  await expect(cancelRun({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, a?.id ?? "")).rejects.toThrow();
  expect((await runs(f))[0]?.status).toBe("waiting_input");
});

test("another reset is another note, and so is another conversation", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  let resetsAt = later(3600_000).toISOString();
  const { brain } = scripted(() => [
    { type: "limit", resetsAt },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const other = await post(f, "outra conversa");
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  await post(f, "@dev e no fio?", other.id);
  await drainOutbox(f.db, handlers);
  expect(await notes(f, "plan_limit_wait")).toHaveLength(1);
  expect(await notes(f, "plan_limit_wait", other.id)).toHaveLength(1);
  // More in the thread goes into its waiting turn: the message's receipt says it waits on the plan, live too.
  const steered: { usage?: string }[] = [];
  f.pubsub.subscribe(channelTopic(f.general.id), (e) => {
    const event = e as { type?: string; usage?: string };
    if (event.type === "agent.run.steered") steered.push(event);
  });
  await post(f, "@dev mais uma", other.id);
  await drainOutbox(f.db, handlers);
  expect(steered).toEqual([expect.objectContaining({ usage: "plan" })]);
  expect(await notes(f, "plan_limit_wait", other.id)).toHaveLength(1);

  // A conversation's run gone, its next limit with another reset: a note of its own.
  await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, (await runs(f))[0]?.id ?? "");
  clearPlanLimits();
  resetsAt = later(5 * 3600_000).toISOString();
  await post(f, "@dev e agora?");
  await drainOutbox(f.db, handlers);
  expect(await notes(f, "plan_limit_wait")).toHaveLength(2);
});

test("Don't run it goes away once the run is back at work, and comes back if it parks on the limit again", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const limit = (ms: number): BrainEvent[] => [
    { type: "limit", resetsAt: later(ms).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ];
  const { brain } = scripted((n) => (n < 2 ? limit(n === 0 ? 150 : 3600_000) : [{ type: "done", text: "oi" }]));
  const handlers = handlersWith(f, brain);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const ended = async () =>
    ((await notes(f, "plan_limit_wait"))[0]?.meta.usageWait as { ended?: boolean } | undefined)?.ended;
  expect(await ended()).toBeUndefined();

  // Back at the reset and still limited: parked again on the same note, which offers it again.
  await Bun.sleep(200);
  await drainOutbox(f.db, handlers, { now: later(RESUME_AFTER_MS + RESUME_GAP_MS) });
  expect((await runs(f))[0]?.status).toBe("waiting_input");
  expect(await notes(f, "plan_limit_wait")).toHaveLength(1);
  expect(await ended()).toBeUndefined();

  // Back again and the turn goes through: the note no longer offers to cancel.
  clearPlanLimits();
  await drainOutbox(f.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + RESUME_GAP_MS) });
  expect((await runs(f))[0]?.status).toBe("done");
  expect(await ended()).toBe(true);
});

test("a turn through on another model doesn't wake a wait parked on its own model's limit", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const { brain } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your weekly limit", worked: false },
  ]);
  await routineSlot(f);
  await drainOutbox(f.db, handlersWith(f, brain));
  const [slot] = await runs(f);
  expect(slot?.status).toBe("waiting_input");
  const parkedOn = (slot?.transcript as { waitingForBrain?: { model?: string | null } } | undefined)?.waitingForBrain
    ?.model;
  const key = usageWaitKey({ code: "plan_limit", machineId, kind: "claude_code" });
  expect(await wakePlanWaits(f.db, f.org.id, key, "another-model")).toEqual([]);
  expect(await wakePlanWaits(f.db, f.org.id, key, parkedOn ?? null)).toEqual([slot?.id ?? ""]);
});

test("a reading wakes its plan's limit waits even behind more than a hundred older pauses it leaves paused", async () => {
  f = await setup();
  const key = usageWaitKey({ code: "plan_limit", machineId: crypto.randomUUID(), kind: "claude_code" });
  const now = Date.now();
  const parked = (code: string, createdAt: Date, trigger = crypto.randomUUID()) => ({
    orgId: f.org.id,
    agentId: f.agent.id,
    channelId: f.general.id,
    threadRootId: trigger,
    triggerMessageId: trigger,
    trigger: "mention" as const,
    hop: 1,
    status: "waiting_input" as const,
    createdAt,
    transcript: {
      waitingForBrain: {
        kind: "claude_code",
        machineId: "",
        code,
        waitId: crypto.randomUUID(),
        waitKey: key,
        until: new Date(now + 3600_000).toISOString(),
        model: null,
        ...(code === "usage_pause" ? { source: "plan" } : {}),
      },
      usageWait: { since: now - 3600_000, step: 0, parkedAt: now - 60_000 },
    } as never,
  });
  await f.db
    .insert(schema.agentRuns)
    .values(Array.from({ length: 101 }, (_, i) => parked("usage_pause", new Date(now - 7200_000 + i))));
  const [limited] = await f.db
    .insert(schema.agentRuns)
    .values(parked("plan_limit", new Date(now - 60_000)))
    .returning();
  // The 5-hour window reset, the week is still past the pause line: the pauses stay, the limit wait goes on.
  const usage: PlanUsage = {
    windows: [
      { kind: "five_hour", usedPercent: 3, resetsAt: new Date(now + 5 * 3600_000).toISOString() },
      { kind: "seven_day", usedPercent: 99, resetsAt: new Date(now + 3 * 86_400_000).toISOString() },
    ],
    source: "turn",
    at: new Date(now).toISOString(),
  };
  expect(await wakePlanWaits(f.db, f.org.id, key, null, now, { at: now, usage })).toEqual([limited?.id ?? ""]);
});

test("the line keeps its order on a second hit: the head parks again in its place and the rest wait behind it, 60 s apart", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const first = Date.now() + 3600_000;
  let resetsAt = new Date(first).toISOString();
  const { brain } = scripted(() => [
    { type: "limit", resetsAt },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const roots = [(await post(f, "um")).id, (await post(f, "dois")).id, (await post(f, "três")).id];
  for (const root of roots) {
    await post(f, "@dev oi", root);
    await drainOutbox(f.db, handlers);
  }
  const [a, b, c] = await runs(f);
  const at = async (id?: string) => (await resumeJob(f, id ?? ""))?.nextAttemptAt.getTime();
  expect([await at(a?.id), await at(b?.id), await at(c?.id)]).toEqual([
    first + RESUME_AFTER_MS,
    first + RESUME_AFTER_MS + RESUME_GAP_MS,
    first + RESUME_AFTER_MS + 2 * RESUME_GAP_MS,
  ]);

  // At the reset the head finds the plan full again, with a later reset: it keeps its place, the others move with it.
  clearPlanLimits();
  const second = first + 2 * 3600_000;
  resetsAt = new Date(second).toISOString();
  await drainOutbox(f.db, handlers, { now: new Date(first + RESUME_AFTER_MS + 1000) });
  expect((await runs(f)).map((r) => r.status)).toEqual(["waiting_input", "waiting_input", "waiting_input"]);
  expect([await at(a?.id), await at(b?.id), await at(c?.id)]).toEqual([
    second + RESUME_AFTER_MS,
    second + RESUME_AFTER_MS + RESUME_GAP_MS,
    second + RESUME_AFTER_MS + 2 * RESUME_GAP_MS,
  ]);
  // Its note tells the new time.
  expect((await notes(f, "plan_limit_wait", roots[0]))[0]?.meta.usageWait).toMatchObject({ resetsAt });
});

test("a raised budget wakes the waiting conversations in line order, 60 s apart", async () => {
  f = await setup({ budgetNanoUsd: 0, reply: () => ({ chunks: ["Feito pela API."] }) });
  const roots = [(await post(f, "um")).id, (await post(f, "dois")).id];
  for (const root of roots) {
    await post(f, "@dev oi", root);
    await drainOutbox(f.db, f.handlers);
  }
  const [a, b] = await runs(f);
  const now = Date.now();
  await resumeBudgetWaits(f.db, f.org.id, f.agent.id, now);
  const jobs = (await f.db.select().from(schema.outbox)).filter(
    (j) => j.status === "pending" && String(j.dedupeKey).includes(":budget_raised:"),
  );
  const timeOf = (id?: string) => jobs.find((j) => j.payload.runId === id)?.nextAttemptAt.getTime();
  expect([timeOf(a?.id), timeOf(b?.id)]).toEqual([now, now + RESUME_GAP_MS]);
});

test("a stopped turn's note speaks on for the turns it took in, and the archive ends the line with a reason", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [a] = await runs(f);
  // A second turn on the same note (a run that didn't join, as one from before catch-ups did).
  const [note] = await notes(f, "plan_limit_wait");
  const extra = await post(f, "@dev e aí?");
  await drainOutbox(f.db, handlers);
  await f.db
    .update(schema.agentRuns)
    .set({ pendingMessageIds: [] })
    .where(eq(schema.agentRuns.id, a?.id ?? ""));
  const [b] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: extra.id,
      triggerMessageId: extra.id,
      trigger: "mention",
      hop: 1,
      status: "waiting_input",
      transcript: { waitingForBrain: { code: "plan_limit", machineId: "", kind: "claude_code" } } as never,
    })
    .returning();
  await f.db
    .update(schema.messages)
    .set({ meta: { ...note?.meta, usageWait: { ...(note?.meta.usageWait as object), runIds: [b?.id] } } })
    .where(eq(schema.messages.id, note?.id ?? ""));

  // The system stops the first turn: the note isn't canceled, the joined turn holds it now.
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, a?.id ?? ""));
  await stopRun({ db: f.db, pubsub: f.pubsub }, f.org.id, run as never, "channel", {
    type: "system",
    reason: "consultation_expired",
  });
  expect((await notes(f, "plan_limit_wait"))[0]?.meta.usageWait).toMatchObject({ runId: b?.id, runIds: [] });

  // Archived: the line won't run, and the note says why.
  await archiveAgent(f.db, f.owner.id, f.org.id, f.agent.id, f.pubsub);
  expect((await runs(f)).map((r) => r.status)).toEqual(["canceled", "canceled"]);
  expect((await notes(f, "plan_limit_wait"))[0]?.meta.usageWait).toMatchObject({ canceled: true, reason: "archived" });
});

test("the right hand's Don't run it at a person's word: the turns the note took in are its stop too", async () => {
  f = await setup({ rightHand: true, reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlersWith(f, brain));
  const [a] = await runs(f);
  const [note] = await notes(f, "plan_limit_wait");
  const extra = await post(f, "@dev e aí?");
  await f.db
    .update(schema.agentRuns)
    .set({ pendingMessageIds: [] })
    .where(eq(schema.agentRuns.id, a?.id ?? ""));
  const [b] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: extra.id,
      triggerMessageId: extra.id,
      trigger: "mention",
      hop: 1,
      status: "waiting_input",
      transcript: { waitingForBrain: { code: "plan_limit", machineId: "", kind: "claude_code" } } as never,
    })
    .returning();
  await f.db
    .update(schema.messages)
    .set({ meta: { ...note?.meta, usageWait: { ...(note?.meta.usageWait as object), runIds: [b?.id] } } })
    .where(eq(schema.messages.id, note?.id ?? ""));
  const [lodi] = await f.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));

  await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, a?.id ?? "", { byAgentId: lodi?.id ?? "" });
  expect((await runs(f)).map((r) => [r.status, r.error])).toEqual([
    ["canceled", `canceled_by:${f.owner.id}|agent:${lodi?.id}`],
    ["canceled", `canceled_by:${f.owner.id}|agent:${lodi?.id}`],
  ]);
});

test("back after a long wait, a conversation catches up: how long, what was posted since, and it may pass", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          { type: "limit", resetsAt: later(3600_000).toISOString() },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
        ]
      : [{ type: "done", text: "Respondido." }],
  );
  const handlers = handlersWith(f, brain);
  const nina = await addMember(f.db, f.org.id, "member", "nina");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: nina.id });
  await post(f, "@dev qual o status do deploy?");
  await drainOutbox(f.db, handlers);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, nina.id, f.org.id, f.general.id, {
    body: "O deploy terminou às 14h.",
  });
  await drainOutbox(f.db, handlers);
  // Paused two days ago.
  const [run] = await runs(f);
  const t = run?.transcript as { usageWait: { since: number } };
  t.usageWait.since = Date.now() - 2 * 24 * 3600_000;
  await f.db
    .update(schema.agentRuns)
    .set({ transcript: t as never })
    .where(eq(schema.agentRuns.id, run?.id ?? ""));
  clearPlanLimits();
  await drainOutbox(f.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000) });
  expect(seen).toHaveLength(2);
  const prompt = String(seen[1]?.trigger ?? "");
  expect(prompt).toContain("# Catching up");
  expect(prompt).toContain("You were paused 2 days ago because the Claude plan hit its limit");
  expect(prompt).toContain("O deploy terminou às 14h.");
  expect(prompt).toContain("call `pass`");
  expect(prompt).toContain("ask whether it is still needed before starting long work");
  expect(await loadReplyPolicy(f.db, f.org.id, run?.id ?? "")).toMatchObject({ mayPass: true, listsPass: true });
});

test("long work waiting in the agent's line of work reads as in line, not as waiting for your answer", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const asked = await post(f, "@dev um trabalho longo");
  await drainOutbox(f.db, f.handlers);
  const [run] = await runs(f);
  await f.db
    .update(schema.agentRuns)
    .set({
      status: "waiting_input",
      transcript: { waitingForBrain: { code: "work_queue", machineId: "", kind: "model" } } as never,
    })
    .where(eq(schema.agentRuns.id, run?.id ?? ""));
  const shown = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).find((m) => m.id === asked.id);
  expect(shown?.receipts?.handled[0]).toMatchObject({ status: "waiting_input", computer: "line" });
});

test("the usage queue: rows in line order with what happened since, hidden rows counted, Don't run any for the owner", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const { brain } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const nina = await addMember(f.db, f.org.id, "member", "nina");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: nina.id });
  const root = await post(f, "um assunto");
  await post(f, "@dev oi", root.id);
  await drainOutbox(f.db, handlers);
  await post(f, "@dev e aí?");
  await drainOutbox(f.db, handlers);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, nina.id, f.org.id, f.general.id, {
    body: "Já respondi isso",
    threadId: root.id,
  });
  const [a, b] = await runs(f);
  // When its plan was last read or asked about again (the computer's own sign-in here): the note says it.
  const checkedAt = new Date(Date.now() - 4 * 60_000).toISOString();
  const [m] = await f.db.select().from(schema.machines).where(eq(schema.machines.id, machineId));
  const ownUsage = {
    claude_code: { windows: [], source: "turn", at: new Date(Date.now() - 3600_000).toISOString(), checkedAt },
  };
  await f.db
    .update(schema.machines)
    .set({ executors: { ...m?.executors, ownUsage } as typeof schema.machines.$inferInsert.executors })
    .where(eq(schema.machines.id, machineId));
  const q = await usageQueue(f.db, f.owner.id, f.org.id, f.agent.id);
  expect(q).toMatchObject({ reason: "plan", plan: "Claude", hidden: 0, mayStopAll: true, checkedAt });
  expect(q.rows.map((r) => r.runId)).toEqual([a?.id ?? "", b?.id ?? ""]);
  expect(q.rows[0]).toMatchObject({
    kind: "conversation",
    threadId: root.id,
    // "Ver conversa" opens the ask itself.
    messageId: a?.triggerMessageId,
    // A reply in the thread from someone else never joins it: only who asked waits on it.
    askers: [f.owner.id],
    state: "queued",
    mayStop: true,
    after: { count: 1, names: ["nina"] },
  });
  expect(q.rows[1]).toMatchObject({ threadId: null, after: { count: 0, names: [] } });

  // Nina started neither: she sees the rows, can't stop them, nor all of them.
  const theirs = await usageQueue(f.db, nina.id, f.org.id, f.agent.id);
  expect(theirs.rows.map((r) => r.mayStop)).toEqual([false, false]);
  expect(theirs.mayStopAll).toBe(false);
  await expect(cancelUsageQueue({ db: f.db, pubsub: f.pubsub }, nina.id, f.org.id, f.agent.id)).rejects.toThrow();

  // Someone outside the channel sees none of it, only how many.
  const bob = await addMember(f.db, f.org.id, "member", "bob");
  expect(await usageQueue(f.db, bob.id, f.org.id, f.agent.id)).toMatchObject({ rows: [], hidden: 2 });

  expect(await cancelUsageQueue({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.agent.id)).toEqual({
    canceled: 2,
    skipped: 0,
  });
  expect((await runs(f)).map((r) => r.status)).toEqual(["canceled", "canceled"]);
});

test("who asked stops only their own ask: someone else's, in a catch-up of its own, still gets its answer", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const deps = { db: f.db, pubsub: f.pubsub };
  const ana = await addMember(f.db, f.org.id, "member", "ana");
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  for (const u of [ana, bia]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: u.id });
  await postPersonMessage(deps, ana.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, handlers);
  const mine = await postPersonMessage(deps, ana.id, f.org.id, f.general.id, { body: "@dev e aí?" });
  const theirs = await postPersonMessage(deps, bia.id, f.org.id, f.general.id, { body: "@dev e eu?" });
  await drainOutbox(f.db, handlers);
  const [a] = await runs(f);
  expect(a?.pendingMessageIds).toEqual([mine.id]);

  await cancelRun(deps, ana.id, f.org.id, a?.id ?? "");
  await drainOutbox(f.db, handlers);
  const [, b, ...more] = await runs(f);
  expect(more).toHaveLength(0);
  // Bia's ask waits in a run of its own; Ana's went with her stop.
  expect(b).toMatchObject({ status: "waiting_input", triggerMessageId: theirs.id });
  expect(b?.pendingMessageIds).not.toContain(mine.id);
});

test("a line holds one head per reset: a wait on another model's own limit keeps its own timers", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const key = "plan:m:claude_code:own";
  const wait = (model: string | null, since: number) =>
    ({ waitingForBrain: { code: "plan_limit", waitKey: key, model, since } }) as never;
  const park = async (model: string | null, since: number) => {
    // Each in a thread of its own: in the main timeline the next ask would join the waiting one.
    const m = await post(f, "@dev oi", (await post(f, "assunto")).id);
    const [r] = await f.db
      .update(schema.agentRuns)
      .set({ status: "waiting_input", transcript: wait(model, since) })
      .where(eq(schema.agentRuns.triggerMessageId, m.id))
      .returning();
    return r as typeof schema.agentRuns.$inferSelect;
  };
  const opus = await park("opus", 1);
  const sonnet = await park("", 2);
  const late = await park("", 3);
  // The default model's first wait heads its own reset, behind the Opus one in line; only its own kind is behind it.
  expect(await usageWaitPlace(f.db, sonnet, key, 2, "")).toEqual({ place: 1, head: true, behind: [late.id] });
  expect(await usageWaitPlace(f.db, late, key, 3, "")).toEqual({ place: 2, head: false, behind: [] });
  expect(await usageWaitPlace(f.db, opus, key, 1, "opus")).toEqual({ place: 0, head: true, behind: [] });
});

test("a catch-up cut mid-work reads what it missed but owes what it started: no pass", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          { type: "limit", resetsAt: later(3600_000).toISOString() },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
        ]
      : [{ type: "done", text: "Feito." }],
  );
  const handlers = handlersWith(f, brain);
  await post(f, "@dev roda o deploy");
  await drainOutbox(f.db, handlers);
  const [run] = await runs(f);
  const t = run?.transcript as { usageWait: { since: number }; executedCalls?: number };
  t.usageWait.since = Date.now() - 3600_000;
  t.executedCalls = 2;
  await f.db
    .update(schema.agentRuns)
    .set({ transcript: t as never })
    .where(eq(schema.agentRuns.id, run?.id ?? ""));
  clearPlanLimits();
  await drainOutbox(f.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000) });
  const prompt = String(seen[1]?.trigger ?? "");
  expect(prompt).toContain("# Catching up");
  expect(prompt).not.toContain("call `pass`");
  expect(await loadReplyPolicy(f.db, f.org.id, run?.id ?? "")).toMatchObject({ mayPass: false });
});

// ── The check before a catch-up (ADR 0136) ─────────────────────────────────────────────────────────────────────

type JudgeFn = NonNullable<Parameters<typeof setup>[0]>["judge"];

/** A check that answers every asker the same: `status` sure at `p`, and `who` the participant named so. */
const checks =
  (status: "solved" | "not_needed" | "needs_agent", who: string | null, p = 0.95): JudgeFn =>
  (kind, id, state) => {
    if (kind !== "catch_up_triage") return undefined;
    if (id.startsWith("status_")) {
      const rest = (1 - p) / 2;
      const probabilities = { needs_agent: rest, solved: rest, not_needed: rest, [status]: p };
      return { choice: status, probabilities };
    }
    const people = state.participants as Record<string, { name: string }>;
    const key = Object.entries(people).find(([, x]) => x.name === who)?.[0] ?? "nobody";
    return { choice: key, probabilities: { [key]: 0.95 } };
  };

const triageCalls = (fx: Fixture) =>
  (fx.jobDeps.context.judge as unknown as { calls: { kind: string }[] }).calls.filter(
    (c) => c.kind === "catch_up_triage",
  );

/**
 * Bia asks @dev in #general and the plan is out; Nina answers meanwhile (`answered`); the pause started two days ago.
 * `resume` drains past the reset.
 */
async function pausedAsk(judge: JudgeFn, o: { answered?: boolean; judgeOverride?: Judge } = {}) {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }), judge });
  await computerAgent(f);
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          { type: "limit", resetsAt: later(3600_000).toISOString() },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
        ]
      : [{ type: "done", text: "Respondido." }],
  );
  const handlers = o.judgeOverride
    ? createJobHandlers({
        ...f.jobDeps,
        context: { ...f.jobDeps.context, judge: o.judgeOverride },
        brains: { claude_code: () => brain },
        machines: { status: async (id) => statusOf(id) },
        planLimitGraceMs: 50,
      })
    : handlersWith(f, brain);
  const deps = { db: f.db, pubsub: f.pubsub };
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const nina = await addMember(f.db, f.org.id, "member", "nina");
  for (const u of [bia, nina]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: u.id });
  const asked = await postPersonMessage(deps, bia.id, f.org.id, f.general.id, { body: "@dev o deploy saiu?" });
  await drainOutbox(f.db, handlers);
  if (o.answered !== false)
    await postPersonMessage(deps, nina.id, f.org.id, f.general.id, { body: "Saiu às 14h, está em produção." });
  await drainOutbox(f.db, handlers);
  await pausedLongAgo(f);
  clearPlanLimits();
  const resume = () => drainOutbox(f.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000) });
  return { handlers, seen, bia, nina, asked, deps, resume };
}

/** Every waiting run paused two days ago. */
async function pausedLongAgo(fx: Fixture) {
  for (const run of await runs(fx)) {
    if (run.status !== "waiting_input") continue;
    const t = run.transcript as { usageWait: { since: number } };
    t.usageWait.since = Date.now() - 2 * 24 * 3600_000;
    await fx.db
      .update(schema.agentRuns)
      .set({ transcript: t as never })
      .where(eq(schema.agentRuns.id, run.id));
  }
}

const triageSteps = async (fx: Fixture, runId: string) =>
  (await fx.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, runId)))
    .map((s) => (s.data as { catchUpTriage?: { outcome: string } }).catchUpTriage)
    .filter(Boolean);

const noticesOf = (fx: Fixture, kind: string) =>
  fx.db.select().from(schema.notifications).where(eq(schema.notifications.kind, kind));

test("a catch-up someone else already answered ends quietly: no turn, the note says who, who asked and the owner hear it", async () => {
  const { seen, bia, resume } = await pausedAsk(checks("solved", "nina"));
  const [run] = await runs(f);
  await resume();
  // Zero turns at the resume: the only one is the turn that hit the limit.
  expect(seen).toHaveLength(1);
  expect(triageCalls(f)).toHaveLength(1);
  const [done] = await runs(f);
  expect(done?.status).toBe("done");
  expect(done?.pendingMessageIds).toEqual([]);
  const [note] = await notes(f, "plan_limit_wait");
  expect(note?.meta.usageWait).toMatchObject({
    ended: true,
    closed: { reason: "solved", who: { name: "nina" }, askers: [bia.id] },
  });
  expect(await triageSteps(f, run?.id ?? "")).toEqual([expect.objectContaining({ outcome: "closed", calls: 1 })]);
  // Who asked hears someone else was credited; the owner hears the line skipped one. Neither pushes.
  const [asker] = await noticesOf(f, "catch_up_closed_asker");
  expect(asker).toMatchObject({ userId: bia.id, latest: { title: "nina", reason: "solved" } });
  expect((await noticesOf(f, "catch_up_closed")).map((n) => [n.userId, n.count])).toEqual([[f.owner.id, 1]]);
  expect(noticeCategoryOf("catch_up_closed", false)).toBeNull();
  expect(noticeCategoryOf("catch_up_closed_asker", false)).toBeNull();
  // The queue keeps it for a day, with "Responder mesmo assim" for who asked.
  const queue = await usageQueue(f.db, bia.id, f.org.id, f.agent.id);
  expect(queue.closed).toEqual([
    expect.objectContaining({ runId: run?.id, messageId: note?.id, mayAnswer: true, continuedRunId: null }),
  ]);
});

test("Responder mesmo assim: one run that reads the catch-up and can't pass; who asked may press it, once, and the conversation isn't skipped again", async () => {
  const { seen, bia, nina, deps, resume, handlers } = await pausedAsk(checks("solved", "nina"));
  await resume();
  const [closed] = await runs(f);
  // Nina neither asked nor owns the agent.
  await expect(continueRun(deps, nina.id, f.org.id, closed?.id ?? "")).rejects.toThrow();
  const { runId } = await continueRun(deps, bia.id, f.org.id, closed?.id ?? "");
  await expect(continueRun(deps, f.owner.id, f.org.id, closed?.id ?? "")).rejects.toThrow();
  expect(await loadReplyPolicy(f.db, f.org.id, runId)).toMatchObject({ mayPass: false });
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  const prompt = JSON.stringify(seen[1]);
  expect(prompt).toContain("bia asked you to answer this anyway. A quick check had judged it already handled by nina.");
  expect(prompt).toContain("# Catching up");
  expect(prompt).toContain("Saiu às 14h");
  expect(prompt).not.toContain("call `pass`");
  const [note] = await notes(f, "plan_limit_wait");
  expect(note?.meta.usageWait).toMatchObject({ continuedRunId: runId, continuedByUserId: bia.id });
  // Overruled: for a week no check skips this agent's catch-ups in this conversation.
  const [old] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, closed?.id ?? ""));
  expect((old?.transcript as { catchUpTriage?: { overruledBy: string } } | undefined)?.catchUpTriage?.overruledBy).toBe(
    bia.id,
  );
  const another = {
    ...(old as NonNullable<typeof old>),
    id: Bun.randomUUIDv7(),
    threadRootId: "x",
    triggerMessageId: "x",
  };
  another.threadRootId = another.triggerMessageId = Bun.randomUUIDv7();
  expect(await overruledHere(f.db, another)).toBe(true);
  expect((await usageQueue(f.db, bia.id, f.org.id, f.agent.id)).closed[0]).toMatchObject({
    mayAnswer: false,
    continuedRunId: runId,
  });
  // Closed six days before it was overruled: the week still counts from the overrule.
  const day = 24 * 3600_000;
  await f.db
    .update(schema.agentRuns)
    .set({ finishedAt: new Date(Date.now() - 6 * day) })
    .where(eq(schema.agentRuns.id, closed?.id ?? ""));
  expect(await overruledHere(f.db, another, Date.now() + 6 * day)).toBe(true);
  expect(await overruledHere(f.db, another, Date.now() + 8 * day)).toBe(false);
});

test("still open: the agent runs, told whose ask the check judged open", async () => {
  const { seen, resume } = await pausedAsk(checks("needs_agent", null));
  await resume();
  expect(seen).toHaveLength(2);
  expect(String(seen[1]?.trigger)).toContain(
    "A quick check judged bia's ask still open. It can be wrong, so read below.",
  );
  const [run] = await runs(f);
  expect(await triageSteps(f, run?.id ?? "")).toEqual([expect.objectContaining({ outcome: "run" })]);
});

test("a third party saying it's solved, with no source code can check, never closes: it runs", async () => {
  // The judge is fooled and sure, but credits Carla, who never posted, reacted or moved the task.
  const { seen, resume } = await pausedAsk(checks("solved", "carla"));
  await addMember(f.db, f.org.id, "member", "carla");
  await resume();
  expect(seen).toHaveLength(2);
  expect(String(seen[1]?.trigger)).toContain("A quick check couldn't tell whether this is still open.");
});

test("the check failing runs the catch-up as before, with no verdict", async () => {
  const throwing: Judge = {
    name: "jev",
    ask: async (r) => {
      if (r.kind === "catch_up_triage") throw new Error("TypeSafe didn't answer");
      return createFakeJudge().ask(r);
    },
  };
  const { seen, resume } = await pausedAsk(undefined, { judgeOverride: throwing });
  await resume();
  expect(seen).toHaveLength(2);
  expect(String(seen[1]?.trigger)).not.toContain("A quick check");
  const [run] = await runs(f);
  expect(await triageSteps(f, run?.id ?? "")).toEqual([expect.objectContaining({ outcome: "judge_error" })]);
});

test("nothing posted since the pause: no call, the agent just answers", async () => {
  const { seen, resume } = await pausedAsk(checks("solved", "nina"), { answered: false });
  await resume();
  expect(triageCalls(f)).toHaveLength(0);
  expect(seen).toHaveLength(2);
  const [run] = await runs(f);
  expect(await triageSteps(f, run?.id ?? "")).toEqual([expect.objectContaining({ outcome: "skipped_quiet" })]);
});

test("a message joining while the check answers makes it run", async () => {
  let posted = false;
  const fake = createFakeJudge(checks("solved", "nina"));
  const joining: Judge = {
    name: "jev",
    ask: async (r) => {
      if (r.kind === "catch_up_triage" && !posted) {
        posted = true;
        const [u] = await f.db.select().from(schema.users).where(eq(schema.users.name, "bia"));
        await postPersonMessage({ db: f.db, pubsub: f.pubsub }, u?.id ?? "", f.org.id, f.general.id, {
          body: "@dev ah, e o rollback?",
        });
      }
      return fake.ask(r);
    },
  };
  const { seen, resume } = await pausedAsk(undefined, { judgeOverride: joining });
  await resume();
  expect(posted).toBe(true);
  expect(seen).toHaveLength(2);
  const [run] = await runs(f);
  expect(run?.status).toBe("done");
  expect((await triageSteps(f, run?.id ?? "")).at(-1)).toMatchObject({ outcome: "unsure" });
});

test("another agent still answering in the conversation: the check waits 60 s with no call, then checks after 5 tries", async () => {
  const { handlers } = await pausedAsk(checks("solved", "nina"));
  const ada = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ada", handle: "ada" },
    { model: "claude-sonnet-5-5" },
  );
  const said = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "pergunta para a Ada",
  });
  await f.db.insert(schema.agentRuns).values({
    orgId: f.org.id,
    agentId: ada.id,
    channelId: f.general.id,
    threadRootId: said.id,
    triggerMessageId: said.id,
    trigger: "mention",
    hop: 1,
    stretchId: said.id,
    status: "running",
    heartbeatAt: later(3600_000 * 10),
  });
  const [waiting] = (await runs(f)).filter((r) => r.agentId === f.agent.id);
  const at = later(3600_000 + RESUME_AFTER_MS + 1000);
  setSystemTime(at);
  await drainOutbox(f.db, handlers);
  expect(triageCalls(f)).toHaveLength(0);
  expect((await resumeJob(f, waiting?.id ?? ""))?.nextAttemptAt.getTime()).toBe(at.getTime() + 60_000);
  const [still] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, waiting?.id ?? ""));
  expect(still?.status).toBe("waiting_input");
  expect(
    (still?.transcript as { catchUpTriage?: { busyRetries: number } } | undefined)?.catchUpTriage?.busyRetries,
  ).toBe(1);
  // Ada is still at it after every try: the check goes ahead and reads what is there.
  await f.db
    .update(schema.agentRuns)
    .set({ transcript: { ...(still?.transcript as object), catchUpTriage: { calls: 0, busyRetries: BUSY_RETRIES } } })
    .where(eq(schema.agentRuns.id, waiting?.id ?? ""));
  setSystemTime(new Date(at.getTime() + 2 * 60_000));
  await drainOutbox(f.db, handlers);
  expect(triageCalls(f)).toHaveLength(1);
});

test("a skip wakes the next in line only while the line drains; a line paused on another reset keeps its slots", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const resetsAt = later(3600_000);
  const { brain } = scripted(() => [
    { type: "limit", resetsAt: resetsAt.toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  await post(f, "@dev um");
  await drainOutbox(f.db, handlers);
  const other = await createChannel(f.db, f.owner.id, f.org.id, { name: "outro" });
  await addChannelMember(f.db, f.owner.id, f.org.id, other.id, { agentId: f.agent.id });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, other.id, { body: "@dev dois" });
  await drainOutbox(f.db, handlers);
  const [a, b] = await runs(f);
  const key = usageWaitKey({ code: "plan_limit", machineId, kind: "claude_code" });
  // The line waits for a reset an hour away: nothing moves.
  expect(await wakeNextInLine(f.db, f.org.id, key, "sonnet")).toBeNull();
  // At the reset the first is done (skipped): the second goes now instead of a minute later.
  await f.db
    .update(schema.agentRuns)
    .set({ status: "done" })
    .where(eq(schema.agentRuns.id, a?.id ?? ""));
  const at = resetsAt.getTime() + RESUME_AFTER_MS + 1000;
  expect(await wakeNextInLine(f.db, f.org.id, key, "sonnet", at)).toBe(b?.id ?? "");
  expect((await resumeJob(f, b?.id ?? ""))?.nextAttemptAt.getTime()).toBe(at);
});

test("two skips on one line make one owner notice counting both; one in a conversation the owner can't read isn't counted", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }), judge: checks("solved", "nina") });
  await computerAgent(f);
  const { brain, seen } = scripted((n) =>
    n < 3
      ? [
          { type: "limit", resetsAt: later(3600_000).toISOString() },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
        ]
      : [{ type: "done", text: "Respondido." }],
  );
  const handlers = handlersWith(f, brain);
  const deps = { db: f.db, pubsub: f.pubsub };
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const nina = await addMember(f.db, f.org.id, "member", "nina");
  const dono = await addMember(f.db, f.org.id, "member", "dono");
  for (const u of [bia, nina, dono]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: u.id });
  const ops = await createChannel(f.db, f.owner.id, f.org.id, { name: "ops" });
  for (const u of [bia, nina, dono]) await addChannelMember(f.db, f.owner.id, f.org.id, ops.id, { userId: u.id });
  await addChannelMember(f.db, f.owner.id, f.org.id, ops.id, { agentId: f.agent.id });
  const theirs = await createChannel(f.db, bia.id, f.org.id, { name: "bia-nina", visibility: "private" });
  await addChannelMember(f.db, bia.id, f.org.id, theirs.id, { userId: nina.id });
  await addChannelMember(f.db, f.owner.id, f.org.id, theirs.id, { agentId: f.agent.id });
  await postPersonMessage(deps, bia.id, f.org.id, f.general.id, { body: "@dev o deploy saiu?" });
  await drainOutbox(f.db, handlers);
  await postPersonMessage(deps, bia.id, f.org.id, ops.id, { body: "@dev e o relatório?" });
  await drainOutbox(f.db, handlers);
  await postPersonMessage(deps, bia.id, f.org.id, theirs.id, { body: "@dev e a fatura?" });
  await drainOutbox(f.db, handlers);
  await postPersonMessage(deps, nina.id, f.org.id, f.general.id, { body: "Saiu às 14h." });
  await postPersonMessage(deps, nina.id, f.org.id, ops.id, { body: "Relatório no Drive." });
  await postPersonMessage(deps, nina.id, f.org.id, theirs.id, { body: "Fatura paga." });
  await drainOutbox(f.db, handlers);
  // A plain member owns it by the time it counts: an administrator reads every channel (ADR 0151).
  await f.db.update(schema.agents).set({ ownerUserId: dono.id }).where(eq(schema.agents.id, f.agent.id));
  await pausedLongAgo(f);
  clearPlanLimits();
  await drainOutbox(f.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 5 * RESUME_GAP_MS) });
  // One turn hit the limit; the other two parked on the stored limit, and none ran at the resume.
  expect(seen).toHaveLength(1);
  expect((await runs(f)).map((r) => r.status)).toEqual(["done", "done", "done"]);
  const owner = await noticesOf(f, "catch_up_closed");
  expect(owner.map((n) => [n.userId, n.count])).toEqual([[dono.id, 2]]);
  expect(await noticesOf(f, "catch_up_closed_asker")).toHaveLength(3);
});

test("the owner who asked hears it once, as who asked, not again in the owner's count", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }), judge: checks("solved", "nina") });
  await computerAgent(f);
  const { brain, seen } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const deps = { db: f.db, pubsub: f.pubsub };
  const nina = await addMember(f.db, f.org.id, "member", "nina");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: nina.id });
  await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body: "@dev o deploy saiu?" });
  await drainOutbox(f.db, handlers);
  await postPersonMessage(deps, nina.id, f.org.id, f.general.id, { body: "Saiu às 14h." });
  await drainOutbox(f.db, handlers);
  await pausedLongAgo(f);
  clearPlanLimits();
  await drainOutbox(f.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000) });
  expect(seen).toHaveLength(1);
  expect((await noticesOf(f, "catch_up_closed_asker")).map((n) => n.userId)).toEqual([f.owner.id]);
  expect(await noticesOf(f, "catch_up_closed")).toHaveLength(0);
});

test("who asked withdrawing it closes it with no notice to them", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }), judge: checks("not_needed", "bia") });
  await computerAgent(f);
  const { brain, seen } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const deps = { db: f.db, pubsub: f.pubsub };
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await postPersonMessage(deps, bia.id, f.org.id, f.general.id, { body: "@dev o deploy saiu?" });
  await drainOutbox(f.db, handlers);
  await postPersonMessage(deps, bia.id, f.org.id, f.general.id, { body: "deixa, já vi aqui" });
  await drainOutbox(f.db, handlers);
  await pausedLongAgo(f);
  clearPlanLimits();
  await drainOutbox(f.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000) });
  expect(seen).toHaveLength(1);
  const [note] = await notes(f, "plan_limit_wait");
  expect(note?.meta.usageWait).toMatchObject({ closed: { reason: "withdrawn", who: { name: "bia", userId: bia.id } } });
  expect(await noticesOf(f, "catch_up_closed_asker")).toHaveLength(0);
});

// ── A model's own limit, the region it needs, a reading with room, a wake into the same limit ──────────────────

/** An OpenCode Go key account on a runner that knows accounts, its agent on `model`, the account read as `usage`. */
async function goAgent(fx: Fixture, model: string, usage: PlanUsage) {
  const machineId = await computerAgent(fx, { brainModel: model });
  const accountId = crypto.randomUUID();
  await fx.db.insert(schema.machineAccounts).values({
    id: accountId,
    orgId: fx.org.id,
    machineId,
    kind: "claude_code",
    provider: "opencode",
    label: "Plano Go",
    status: "active",
    createdBy: fx.owner.id,
    usage,
  });
  await fx.db.update(schema.agents).set({ brainAccountId: accountId }).where(eq(schema.agents.id, fx.agent.id));
  return { machineId, accountId };
}

const accountHandlers = (fx: Fixture, brain: Brain) =>
  createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => ({ ...statusOf(id), protocol: MACHINE_PROTOCOL_VERSION }) },
    planLimitGraceMs: 50,
  });

const waitOf = (run: { transcript: unknown } | undefined) =>
  (run?.transcript as { waitingForBrain?: Record<string, unknown> } | undefined)?.waitingForBrain;

const accountUsage = async (fx: Fixture, id: string) =>
  (await fx.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, id)))[0]?.usage;

test("a model's own limit on OpenCode Go waits for that model only, says so, and the account reads as having room", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const week = later(3 * 86_400_000).toISOString();
  const reading: PlanUsage = {
    windows: [
      { kind: "five_hour", usedPercent: 0, resetsAt: later(5 * 3600_000).toISOString() },
      { kind: "seven_day", usedPercent: 72, resetsAt: week },
      { kind: "monthly", usedPercent: 67, resetsAt: later(20 * 86_400_000).toISOString() },
    ],
    source: "probe",
    at: new Date().toISOString(),
  };
  const { machineId, accountId } = await goAgent(f, "deepseek-v4.1-flash", reading);
  const { brain, seen } = scripted(() => [
    { type: "limit" },
    {
      type: "error",
      code: "plan_limit",
      message: 'API Error: 429 {"error":{"type":"GoUsageLimitError","message":"Weekly usage limit reached"}}',
      worked: false,
    },
  ]);
  await post(f, "@dev oi");
  await drainOutbox(f.db, accountHandlers(f, brain));
  expect(seen).toHaveLength(1);
  const [run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  expect(waitOf(run)).toMatchObject({ scope: "model", model: "deepseek-v4.1-flash", resetsAt: week });
  const [note] = await notes(f, "plan_model_limit_wait");
  expect(note?.meta.bodyParams).toEqual({ plan: "OpenCode Go", model: "DeepSeek V4.1 Flash", agent: f.agent.name });
  expect(note?.meta.usageWait).toMatchObject({ resetsAt: week });
  // The model's limit is kept on its account, the account itself isn't at its limit.
  const usage = await accountUsage(f, accountId);
  expect(usage?.models?.["deepseek-v4.1-flash"]).toMatchObject({ until: week });
  expect(usage?.limited).toBeUndefined();
  const account = { id: accountId, label: "Plano Go", status: "active" as const, provider: "opencode" };
  const status = { ...statusOf(machineId), protocol: MACHINE_PROTOCOL_VERSION };
  expect(
    computerBrainUnavailable("claude_code", machineId, status, Date.now(), account, true, usage, "glm-5.3"),
  ).toBeNull();
  expect(
    computerBrainUnavailable("claude_code", machineId, status, Date.now(), account, true, usage, "deepseek-v4.1-flash"),
  ).toMatchObject({ code: "plan_limit", scope: "model", resetsAt: week });
  // Another model's turn and a reading with room leave it waiting for its own reset.
  const key = usageWaitKey({ code: "plan_limit", machineId, kind: "claude_code", accountId });
  expect(await wakePlanWaits(f.db, f.org.id, key, "glm-5.3")).toEqual([]);
  await reportOwnUsage({ db: f.db, pubsub: f.pubsub }, f.org.id, machineId, {});
  expect(await wakePlanWaits(f.db, f.org.id, key, null, Date.now(), { at: Date.now() + 60_000 })).toEqual([]);
});

test("a model that needs the Global region waits with no reset time and says what to turn on", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const reading: PlanUsage = {
    windows: [{ kind: "five_hour", usedPercent: 0, resetsAt: later(5 * 3600_000).toISOString() }],
    source: "probe",
    at: new Date().toISOString(),
  };
  const { accountId } = await goAgent(f, "deepseek-v4.1-flash", reading);
  const { brain } = scripted(() => [
    {
      type: "error",
      code: "plan_limit",
      message: "API Error: 429 Model deepseek-v4.1-flash is not allowed in this workspace's region",
      worked: false,
    },
  ]);
  await post(f, "@dev oi");
  await drainOutbox(f.db, accountHandlers(f, brain));
  const [run] = await runs(f);
  expect(waitOf(run)).toMatchObject({ scope: "region", model: "deepseek-v4.1-flash" });
  expect(waitOf(run)?.resetsAt).toBeUndefined();
  const [note] = await notes(f, "plan_model_region_wait");
  expect(note?.meta.bodyParams).toMatchObject({ model: "DeepSeek V4.1 Flash" });
  expect((note?.meta.usageWait as { resetsAt?: string } | undefined)?.resetsAt).toBeUndefined();
  expect(note?.meta.usageWait).toBeDefined();
  expect((await accountUsage(f, accountId))?.models?.["deepseek-v4.1-flash"]).toMatchObject({ region: true });
});

describe("a refusal the CLI didn't call a limit", () => {
  const reading = (): PlanUsage => ({
    windows: [{ kind: "five_hour", usedPercent: 0, resetsAt: later(5 * 3600_000).toISOString() }],
    source: "probe",
    at: new Date().toISOString(),
  });
  const REFUSED = "API Error: 403 Model not allowed in this workspace's region";

  test("on a model that needs the Global region, it says what to turn on", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    const { accountId } = await goAgent(f, "deepseek-v4-pro", reading());
    const { brain } = scripted(() => [{ type: "error", code: "claude_failed", message: REFUSED }]);
    await post(f, "@dev oi");
    await drainOutbox(f.db, accountHandlers(f, brain));
    const [run] = await runs(f);
    expect(waitOf(run)).toMatchObject({ scope: "region", model: "deepseek-v4-pro" });
    const [note] = await notes(f, "plan_model_region_wait");
    expect(note?.meta.bodyParams).toMatchObject({ model: "DeepSeek V4 Pro" });
    expect((await accountUsage(f, accountId))?.models?.["deepseek-v4-pro"]).toMatchObject({ region: true });
  });

  test("on a model the setting can't open (Beam: some countries only), it stays the failure it was", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    const { accountId } = await goAgent(f, "beam-free", reading());
    const { brain } = scripted(() => [{ type: "error", code: "claude_failed", message: REFUSED }]);
    await post(f, "@dev oi");
    await drainOutbox(f.db, accountHandlers(f, brain));
    expect(waitOf((await runs(f))[0])).toBeUndefined();
    expect(await notes(f, "plan_model_region_wait")).toEqual([]);
    expect((await accountUsage(f, accountId))?.models).toBeUndefined();
  });

  test("after the turn worked, the word in a command's error parks nothing", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    const { accountId } = await goAgent(f, "deepseek-v4-pro", reading());
    const { brain } = scripted(() => [
      {
        type: "tool_call",
        id: "t1",
        name: "Bash",
        input: { command: "aws s3 ls" },
        executed: { content: "ok" },
      },
      { type: "error", code: "claude_failed", message: "Claude Code ended without an answer (exit 1): bad region" },
    ]);
    await post(f, "@dev oi");
    await drainOutbox(f.db, accountHandlers(f, brain));
    expect(waitOf((await runs(f))[0])).toBeUndefined();
    expect((await accountUsage(f, accountId))?.models).toBeUndefined();
  });
});

describe("a model OpenCode refuses for the key (a 403: the model or the account switched off there)", () => {
  const reading = (answered?: string): PlanUsage => ({
    windows: [{ kind: "five_hour", usedPercent: 0, resetsAt: later(5 * 3600_000).toISOString() }],
    source: "probe",
    at: new Date().toISOString(),
    ...(answered ? { answered } : {}),
  });
  const FORBIDDEN =
    'API Error: 403 {"type":"error","error":{"type":"permission_error","message":"Model access is disabled"}}';
  // OpenCode Go's words when the key's account has no active Go subscription (public reports, 2026-09).
  const INACTIVE =
    'API Error: 403 {"type":"error","error":{"type":"Account.Disabled","message":"An active OpenCode Go subscription is required to use Go models."}}';

  test("a model chosen for the agent: that model waits, says which and what to do, and the key stays signed in", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    const { machineId, accountId } = await goAgent(f, "glm-5.3", reading());
    const { brain } = scripted(() => [{ type: "error", code: "claude_failed", message: FORBIDDEN }]);
    await post(f, "@dev oi");
    await drainOutbox(f.db, accountHandlers(f, brain));
    const [run] = await runs(f);
    expect(waitOf(run)).toMatchObject({ scope: "off", model: "glm-5.3" });
    expect(waitOf(run)?.resetsAt).toBeUndefined();
    const [note] = await notes(f, "plan_model_off_wait");
    expect(note?.meta.bodyParams).toMatchObject({ model: "GLM-5.3", agent: f.agent.name });
    const usage = await accountUsage(f, accountId);
    expect(usage?.models?.["glm-5.3"]).toMatchObject({ off: true });
    const [row] = await f.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, accountId));
    expect(row?.status).toBe("active");
    const account = { id: accountId, label: "Plano Go", status: "active" as const, provider: "opencode" };
    const status = { ...statusOf(machineId), protocol: MACHINE_PROTOCOL_VERSION };
    expect(
      computerBrainUnavailable("claude_code", machineId, status, Date.now(), account, true, usage, "glm-5.3"),
    ).toMatchObject({ code: "plan_limit", scope: "off" });
    expect(
      computerBrainUnavailable(
        "claude_code",
        machineId,
        status,
        Date.now(),
        account,
        true,
        usage,
        "deepseek-v4.1-flash",
      ),
    ).toBeNull();
  });

  test("Automático: the turn goes again at once on the model that last answered with the key, and later runs start there", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    const { accountId } = await goAgent(f, "auto", reading("deepseek-v4.1-flash"));
    const { brain, seen } = scripted((n) =>
      n === 0 ? [{ type: "error", code: "claude_failed", message: FORBIDDEN }] : [{ type: "done", text: "feito" }],
    );
    await post(f, "@dev oi");
    await drainOutbox(f.db, accountHandlers(f, brain));
    expect(seen.map((t) => t.model)).toEqual(["sonnet", "deepseek-v4.1-flash"]);
    const [run] = await runs(f);
    expect(run?.status).toBe("done");
    expect(await notes(f, "plan_model_off_wait")).toEqual([]);
    const usage = await accountUsage(f, accountId);
    expect(usage?.models?.["minimax-m3"]).toMatchObject({ off: true });
    expect(usage?.answered).toBe("deepseek-v4.1-flash");
    // While MiniMax M3 is held, the next run starts on the model that answers.
    await post(f, "@dev e agora?");
    await drainOutbox(f.db, accountHandlers(f, brain));
    expect(seen.at(-1)?.model).toBe("deepseek-v4.1-flash");
  });

  test("Automático with no model known to answer: one go on a tagged model of the plan, then it waits naming that one", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    await goAgent(f, "auto", reading());
    const { brain, seen } = scripted(() => [{ type: "error", code: "claude_failed", message: FORBIDDEN }]);
    await post(f, "@dev oi");
    await drainOutbox(f.db, accountHandlers(f, brain));
    expect(seen.map((t) => t.model)).toEqual(["sonnet", "glm-5.3"]);
    expect(waitOf((await runs(f))[0])).toMatchObject({ scope: "off" });
    const [note] = await notes(f, "plan_model_off_wait");
    expect(note?.meta.bodyParams).toMatchObject({ model: "GLM-5.3" });
  });

  test("Automático's stand-in says so under the reply, once, and the refusal stays until someone picks the model again", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    const { accountId } = await goAgent(f, "auto", reading());
    const { brain, seen } = scripted((n) =>
      n === 0 ? [{ type: "error", code: "claude_failed", message: FORBIDDEN }] : [{ type: "done", text: "feito" }],
    );
    await post(f, "@dev oi");
    await drainOutbox(f.db, accountHandlers(f, brain));
    expect(seen.map((t) => t.model)).toEqual(["sonnet", "glm-5.3"]);
    const replies = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id, {})).filter(
      (m) => m.author.type === "agent" && m.body === "feito",
    );
    expect(replies[0]?.meta.modelStandIn).toMatchObject({
      plan: "OpenCode Go",
      from: "MiniMax M3",
      to: "GLM-5.3",
      model: "glm-5.3",
      account: accountId,
    });
    // A day later MiniMax M3 is still held: the next run starts on the model that answers, and says nothing.
    setSystemTime(new Date(Date.now() + 86_400_000));
    try {
      await post(f, "@dev e agora?");
      await drainOutbox(f.db, accountHandlers(f, brain));
      expect(seen.at(-1)?.model).toBe("glm-5.3");
      const last = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id, {})).filter(
        (m) => m.author.type === "agent" && m.body === "feito",
      );
      expect(last.at(-1)?.meta.modelStandIn).toBeUndefined();
    } finally {
      setSystemTime();
    }
    expect((await accountUsage(f, accountId))?.models?.["minimax-m3"]).toMatchObject({ off: true });
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, { model: "minimax-m3" });
    expect((await accountUsage(f, accountId))?.models?.["minimax-m3"]).toBeUndefined();
  });

  test("no active Go subscription: the account's words, no stand-in that would be refused too, the key signed in", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    const { accountId } = await goAgent(f, "auto", reading("deepseek-v4.1-flash"));
    const { brain, seen } = scripted(() => [{ type: "error", code: "claude_failed", message: INACTIVE }]);
    await post(f, "@dev oi");
    await drainOutbox(f.db, accountHandlers(f, brain));
    expect(seen).toHaveLength(1);
    const [run] = await runs(f);
    expect(waitOf(run)).toMatchObject({ scope: "inactive" });
    expect(waitOf(run)?.resetsAt).toBeUndefined();
    expect(await notes(f, "plan_model_off_wait")).toEqual([]);
    expect(await notes(f, "plan_inactive_wait")).toHaveLength(1);
    const usage = await accountUsage(f, accountId);
    expect(usage?.models?.["minimax-m3"]).toMatchObject({ inactive: true });
    expect(autoPlanModel("opencode", "sonnet", usage)).toBe("sonnet");
    const [row] = await f.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, accountId));
    expect(row?.status).toBe("active");
  });

  test("a turn that goes through keeps its model as the one that answers with the key", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    const { accountId } = await goAgent(f, "deepseek-v4.1-flash", reading());
    const { brain } = scripted(() => [{ type: "done", text: "feito" }]);
    await post(f, "@dev oi");
    await drainOutbox(f.db, accountHandlers(f, brain));
    expect((await accountUsage(f, accountId))?.answered).toBe("deepseek-v4.1-flash");
  });
});

test("a full window of the OpenCode Go account is still the account's limit", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const reset = later(2 * 3600_000).toISOString();
  const reading: PlanUsage = {
    windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: reset }],
    source: "probe",
    at: new Date().toISOString(),
  };
  await goAgent(f, "glm-5.3", reading);
  const { brain, seen } = scripted(() => [{ type: "done", text: "nunca" }]);
  await post(f, "@dev oi");
  await drainOutbox(f.db, accountHandlers(f, brain));
  expect(seen).toHaveLength(0);
  const [run] = await runs(f);
  expect(waitOf(run)?.scope).toBeUndefined();
  expect(waitOf(run)?.resetsAt).toBe(reset);
  expect(await notes(f, "plan_limit_wait")).toHaveLength(1);
});

test("a fresh reading with room wakes the waits on the plan's limit, in line, before their reset", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const reset = later(4 * 3600_000).toISOString();
  await storeOwnUsage(f, machineId, {
    windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: reset }],
    source: "turn",
    at: new Date().toISOString(),
  });
  const { brain, seen } = scripted(() => [{ type: "done", text: "Respondi." }]);
  const handlers = handlersWith(f, brain);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await runs(f);
  expect(run?.status).toBe("waiting_input");
  expect(waitOf(run)?.resetsAt).toBe(reset);
  // A stale reading (taken before it parked) wakes nothing; a newer one with room does.
  const deps = { db: f.db, pubsub: f.pubsub };
  const usage = (used: number, at: Date) => ({
    windows: [{ kind: "five_hour" as const, usedPercent: used, resetsAt: reset }],
    source: "probe" as const,
    at: at.toISOString(),
  });
  await reportOwnUsage(deps, f.org.id, machineId, { claude_code: usage(100, later(60_000)) });
  expect((await resumeJob(f, run?.id ?? ""))?.dedupeKey).not.toContain("room_back");
  await reportOwnUsage(deps, f.org.id, machineId, { claude_code: usage(2, later(-3600_000)) });
  expect((await resumeJob(f, run?.id ?? ""))?.dedupeKey).not.toContain("room_back");
  await reportOwnUsage(deps, f.org.id, machineId, { claude_code: usage(3, later(60_000)) });
  const jobs = await f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.kind, "agent_run.execute"), eq(schema.outbox.status, "pending")));
  const back = jobs.find((j) => j.dedupeKey?.includes("room_back"));
  expect(back?.payload.runId).toBe(run?.id);
  expect(back?.nextAttemptAt.getTime()).toBeLessThan(Date.now() + 1000);
  await drainOutbox(f.db, handlers, { now: later(1000) });
  expect(seen).toHaveLength(1);
  expect((await runs(f))[0]?.status).toBe("done");
});

test("a wait woken into the same limit backs off to its own reset, with no new note and no more wakes", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const reset = later(3600_000).toISOString();
  const { brain, seen } = scripted(() => [
    { type: "limit", resetsAt: reset },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [first] = await runs(f);
  expect(waitOf(first)?.steady).toBeUndefined();
  const key = usageWaitKey({ code: "plan_limit", machineId, kind: "claude_code" });
  const model = (waitOf(first)?.model as string | null | undefined) ?? null;
  expect(await wakePlanWaits(f.db, f.org.id, key, model)).toEqual([first?.id ?? ""]);
  await drainOutbox(f.db, handlers);
  // Its plan is still limited here: parked again at once, quietly, on its own timer.
  expect(seen).toHaveLength(1);
  const [again] = await runs(f);
  expect(again?.status).toBe("waiting_input");
  expect(waitOf(again)).toMatchObject({ steady: true, resetsAt: reset });
  expect(await notes(f, "plan_limit_wait")).toHaveLength(1);
  expect(await wakePlanWaits(f.db, f.org.id, key, model)).toEqual([]);
  expect(Date.parse(String(waitOf(again)?.until))).toBeGreaterThanOrEqual(Date.parse(reset));
  // Only for a while: a wait behind an unknown reset's head sleeps a day, so a later turn through still wakes it.
  expect(await wakePlanWaits(f.db, f.org.id, key, model, Date.now() + REPARK_STEADY_MS + 1000)).toEqual([
    first?.id ?? "",
  ]);
});

test("asked to go on, a run parked on its plan's limit asks the plan again: refused, it waits as before, quietly", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const reset = later(3600_000).toISOString();
  const { brain, seen } = scripted((n) =>
    n < 2
      ? [
          { type: "limit", resetsAt: reset },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
        ]
      : [{ type: "done", text: "Voltei." }],
  );
  const handlers = handlersWith(f, brain);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const goOn = (userId: string) => resumePlanWaits({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, f.agent.id);

  // Someone who may not press Continue now may not do it by asking either.
  const other = await addMember(f.db, f.org.id, "member", "caio");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: other.id });
  await expect(goOn(other.id)).rejects.toMatchObject({ code: "run.answer_forbidden" });
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);

  expect(await goOn(f.owner.id)).toBe(1);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  const [again] = await runs(f);
  expect(again?.status).toBe("waiting_input");
  expect(waitOf(again)).toMatchObject({ code: "plan_limit", resetsAt: reset });
  expect(await notes(f, "plan_limit_wait")).toHaveLength(1);

  expect(await goOn(f.owner.id)).toBe(1);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(3);
  expect((await runs(f))[0]?.status).toBe("done");
  expect(await goOn(f.owner.id)).toBe(0);
});

const fullFor = (ms: number, over: Partial<PlanUsage> = {}): PlanUsage => ({
  windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: later(ms).toISOString() }],
  source: "turn",
  at: new Date().toISOString(),
  ...over,
});
const tryNow = (fx: Fixture) =>
  resumePlanWaits({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.agent.id, Date.now(), {
    limitsOnly: true,
  });

test("asked to try now, only the first in line goes past the reading that says the plan is full; refused, its note stays", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const full = fullFor(3 * 3600_000);
  await storeOwnUsage(f, machineId, { ...full });
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          { type: "limit", resetsAt: full.windows[0]?.resetsAt as string },
          { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
        ]
      : [{ type: "done", text: "Voltei." }],
  );
  const handlers = handlersWith(f, brain);
  const other = await post(f, "outra conversa");
  await post(f, "@dev um");
  await post(f, "@dev dois", other.id);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(0);

  expect(await tryNow(f)).toBe(2);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  const [first, second] = await runs(f);
  expect([waitOf(first)?.code, waitOf(second)?.code]).toEqual(["plan_limit", "plan_limit"]);
  const [note, ...more] = await notes(f, "plan_limit_wait");
  expect(more).toHaveLength(0);
  expect(note?.meta.usageWait).toMatchObject({ resetsAt: full.windows[0]?.resetsAt });
  expect(note?.meta.usageWait).not.toHaveProperty("ended");
  // The one behind it was put off to the reset with it, and no longer asks by itself.
  expect(second?.transcript).not.toHaveProperty("usageWait.asked");
  expect((await resumeJob(f, second?.id ?? ""))?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 3600_000);

  // The first gone, the next press is the other's: it asks, and the plan has room.
  await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, first?.id ?? "");
  expect(await tryNow(f)).toBe(1);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect((await runs(f))[1]?.status).toBe("done");
});

test("asked to try now, long work past a full reading gets its turn, not a pause near the limit", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  await storeOwnUsage(f, machineId, { ...fullFor(3 * 3600_000) });
  const { brain, seen } = scripted(() => [{ type: "done", text: "Pronto." }]);
  const handlers = handlersWith(f, brain);
  await post(f, "@dev um trabalho longo");
  await drainOutbox(f.db, handlers);
  expect(waitOf((await runs(f))[0])?.code).toBe("plan_limit");
  await f.db.update(schema.agentRuns).set({ background: true });
  expect(await tryNow(f)).toBe(1);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  expect((await runs(f))[0]?.status).toBe("done");
});

test("try now leaves long work paused near the limit as it is", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await post(f, "@dev um trabalho longo");
  await drainOutbox(f.db, f.handlers);
  const [run] = await runs(f);
  await f.db
    .update(schema.agentRuns)
    .set({
      status: "waiting_input",
      transcript: {
        waitingForBrain: { code: "usage_pause", kind: "claude_code", source: "plan", waitId: "w1" },
      } as never,
    })
    .where(eq(schema.agentRuns.id, run?.id ?? ""));
  expect(await tryNow(f)).toBe(0);
  expect((await runs(f))[0]?.transcript).not.toHaveProperty("usagePause");
  expect(await resumePlanWaits({ db: f.db }, f.owner.id, f.org.id, f.agent.id)).toBe(1);
});

test("asked past a full reading, a plan whose owner the turn may charge is never asked, whatever little the reading says", () => {
  const asked = (kind: "claude_code" | "codex", usage: PlanUsage, mayPay = false) =>
    computerBrainUnavailable(kind, "m1", statusOf("m1"), Date.now(), undefined, true, usage, undefined, mayPay, true)
      ?.code;
  const extra = { kind: "other" as const, label: "Extra usage" };
  const full = fullFor(3600_000);
  const withExtra = (usedPercent: number, resetsAt?: string) => ({
    ...full,
    windows: [...full.windows, { ...extra, usedPercent, ...(resetsAt ? { resetsAt } : {}) }],
  });
  // A plan lent to the agent: nothing in a Claude reading says there is no extra usage to charge.
  for (const usage of [full, withExtra(10), withExtra(100), withExtra(100, later(-1000).toISOString())])
    expect(asked("claude_code", usage)).toBe("plan_limit");
  // Its owner's own plan, which it may spend anyway.
  expect(asked("claude_code", full, true)).not.toBe("plan_limit");
  // OpenAI spends credits with nothing to turn on: their switch off here, or a reading that says nothing, holds it.
  for (const mayPay of [false, true]) {
    expect(asked("codex", full, mayPay)).toBe("plan_limit");
    expect(asked("codex", { ...full, credits: { left: true } }, mayPay)).toBe("plan_limit");
    expect(asked("codex", { ...full, credits: { left: false } }, mayPay)).not.toBe("plan_limit");
  }
  expect(asked("codex", { ...full, creditsOn: true })).toBe("plan_limit");
});

test("try now on a lent plan that may charge its owner is refused with the reason, and nothing moves", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  await storeOwnUsage(f, machineId, { ...fullFor(3 * 3600_000) });
  const { brain, seen } = scripted(() => [{ type: "done", text: "Voltei." }]);
  const handlers = handlersWith(f, brain);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const lender = await addMember(f.db, f.org.id, "member", "bia");
  await f.db.update(schema.agents).set({ brainAccountLentBy: lender.id }).where(eq(schema.agents.id, f.agent.id));
  const waitId = waitOf((await runs(f))[0])?.waitId;
  await expect(tryNow(f)).rejects.toMatchObject({ code: "run.retry_may_charge" });
  await drainOutbox(f.db, handlers);
  expect(waitOf((await runs(f))[0])?.waitId).toBe(waitId as string);
  // Asked in the chat it looks again, and the reading still holds it.
  expect(await resumePlanWaits({ db: f.db }, f.owner.id, f.org.id, f.agent.id)).toBe(1);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(0);
  expect(waitOf((await runs(f))[0])?.code).toBe("plan_limit");
});

test("try now with the workspace's key switched on since they parked: one asks the plan, and refused they go on with the key", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  const full = fullFor(3 * 3600_000);
  await storeOwnUsage(f, machineId, { ...full });
  const { brain, seen } = scripted(() => limitedUntil(full.windows[0]?.resetsAt as string));
  const handlers = handlersWith(f, brain);
  const other = await post(f, "outra conversa");
  await post(f, "@dev um");
  await post(f, "@dev dois", other.id);
  await drainOutbox(f.db, handlers);
  await setPlanKeyFallback(f.db, f.owner.id, f.org.id, true);
  expect(await tryNow(f)).toBe(2);
  await drainOutbox(f.db, handlers);
  await drainOutbox(f.db, handlers, { now: later(61_000) });
  expect(seen).toHaveLength(1);
  expect((await runs(f)).map((r) => [r.status, r.brain])).toEqual([
    ["done", "model"],
    ["done", "model"],
  ]);
});

test("asked to try now, a run its computer has no room for still asks the plan once it has", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const machineId = await computerAgent(f);
  await storeOwnUsage(f, machineId, { ...fullFor(3 * 3600_000) });
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [{ type: "error", code: "busy", message: "No room", worked: false, retryable: true }]
      : [{ type: "done", text: "Voltei." }],
  );
  const handlers = handlersWith(f, brain);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect(await tryNow(f)).toBe(1);
  await drainOutbox(f.db, handlers);
  expect(waitOf((await runs(f))[0])?.code).toBe("busy");
  await drainOutbox(f.db, handlers, { now: later(10 * 60_000) });
  expect(seen).toHaveLength(2);
  expect((await runs(f))[0]?.status).toBe("done");
});

test("asked to try now, the first in line closed by the catch-up check leaves the next one to ask the plan", async () => {
  const { handlers, seen } = await pausedAsk(checks("solved", "nina"));
  const [machine] = await f.db.select().from(schema.machines);
  await storeOwnUsage(f, machine?.id ?? "", { ...fullFor(3 * 3600_000) });
  const other = await post(f, "outra conversa");
  await post(f, "@dev dois", other.id);
  await drainOutbox(f.db, handlers);
  clearPlanLimits();
  expect((await runs(f)).map((r) => waitOf(r)?.code)).toEqual(["plan_limit", "plan_limit"]);
  const before = seen.length;
  expect(await tryNow(f)).toBe(2);
  await drainOutbox(f.db, handlers);
  await drainOutbox(f.db, handlers, { now: later(61_000) });
  expect((await runs(f)).map((r) => r.status)).toEqual(["done", "done"]);
  expect((await notes(f, "plan_limit_wait"))[0]?.meta.usageWait).toMatchObject({ closed: { reason: "solved" } });
  expect(seen).toHaveLength(before + 1);
});

test("asked to go on in a conversation the person can't read, nothing is woken nor told", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  await computerAgent(f);
  const { brain, seen } = scripted(() => [
    { type: "limit", resetsAt: later(3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your session limit", worked: false },
  ]);
  const handlers = handlersWith(f, brain);
  const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "reservado", visibility: "private" });
  await f.db
    .insert(schema.channelMembers)
    .values({ orgId: f.org.id, channelId: secret.id, agentId: f.agent.id })
    .onConflictDoNothing();
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, secret.id, { body: "@dev oi" });
  await drainOutbox(f.db, handlers);
  expect((await runs(f)).map((r) => r.status)).toEqual(["waiting_input"]);
  const other = await addMember(f.db, f.org.id, "member", "caio");
  expect(await resumePlanWaits({ db: f.db }, other.id, f.org.id, f.agent.id)).toBe(0);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
});

describe("a model its plan's live list dropped", () => {
  const table = CODING_PLANS.opencode.claudeCode.models;
  afterEach(() => learnPlanModels({ opencode: table }));
  const reading = (): PlanUsage => ({
    windows: [{ kind: "five_hour", usedPercent: 0, resetsAt: later(5 * 3600_000).toISOString() }],
    source: "probe",
    at: new Date().toISOString(),
  });
  const dropped = (fx: Fixture) =>
    fx.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "plan_model_dropped"));

  test("its owner hears it once, with the model and what runs now, until another model is chosen", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    await goAgent(f, "hy3", reading());
    await f.db.update(schema.agents).set({ ownerUserId: f.owner.id }).where(eq(schema.agents.id, f.agent.id));
    learnPlanModels({ opencode: table.filter((m) => m.id !== "hy3") });
    const { brain, seen } = scripted(() => [{ type: "done", text: "oi" }]);
    for (const body of ["@dev oi", "@dev de novo"]) {
      await post(f, body);
      await drainOutbox(f.db, accountHandlers(f, brain));
    }
    expect(seen.map((turn) => turn.model)).toEqual(["sonnet", "sonnet"]);
    const rows = await dropped(f);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: f.owner.id,
      doneAt: null,
      waiting: false,
      actors: [{ type: "agent", id: f.agent.id }],
      source: { agentId: f.agent.id, label: f.agent.name },
      latest: { title: "Hy3", plan: "OpenCode Go", nowModel: "MiniMax M3" },
    });
    expect(noticeCategoryOf("plan_model_dropped", false)).toBeNull();

    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, { model: "sonnet" });
    expect((await dropped(f))[0]?.doneAt).not.toBeNull();
  });

  test("a model still on the list, or an alias, says nothing", async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    await goAgent(f, "hy3", reading());
    await f.db.update(schema.agents).set({ ownerUserId: f.owner.id }).where(eq(schema.agents.id, f.agent.id));
    const { brain, seen } = scripted(() => [{ type: "done", text: "oi" }]);
    await post(f, "@dev oi");
    await drainOutbox(f.db, accountHandlers(f, brain));
    expect(seen.map((turn) => turn.model)).toEqual(["hy3"]);
    expect(await dropped(f)).toEqual([]);
  });
});

test("a plan's wait key reads back as its computer and its account; a budget's, or anything else, as nothing", () => {
  const machineId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const plan = (account?: string) =>
    planOfWaitKey(usageWaitKey({ code: "plan_limit", machineId, kind: "claude_code", accountId: account }));
  expect(plan(accountId)).toEqual({ machineId, accountId });
  // The computer's own sign-in: no account.
  expect(plan()).toEqual({ machineId, accountId: null });
  expect(planOfWaitKey(usageWaitKey({ code: "budget", agentId: crypto.randomUUID() }))).toBeNull();
  for (const other of [null, undefined, 7, "", "plan", `plan:${machineId}:codex`, `plan:${machineId}:codex:own:more`]) {
    expect(planOfWaitKey(other)).toBeNull();
  }
  // Only ids come out of it.
  expect(planOfWaitKey("plan:some words:codex:more words")).toEqual({ machineId: null, accountId: null });
});
