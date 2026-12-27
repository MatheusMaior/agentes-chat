import { afterEach, expect, test } from "bun:test";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  closeRoutineRun,
  createCredential,
  createJobHandlers,
  drainOutbox,
  executeRoutineRun,
  expireApprovals,
  getRoutineView,
  type MachineStatus,
  processOutbox,
  queueRoutineRun,
  reapRoutineRuns,
  runRoutineNow,
  setRoutineActive,
  updateRoutine,
} from "../src";
import { computerAgent, scriptedComputerBrain, statusOf } from "./engine-brains-fixtures";
import { addMember, type Fixture, setup } from "./fixtures";
import {
  agentRunRow,
  channelRoutine,
  fire,
  minutesFromNow,
  notificationsOf,
  routineDeps,
  routineRow,
  routineRunRow,
} from "./routine-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const DAY = 24 * 60;
const noAi = () => f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
const aiBack = () => f.db.update(schema.providerCredentials).set({ revokedAt: null });
const nextSlotIn = (routineId: string, days: number) =>
  f.db
    .update(schema.routines)
    .set({ nextRunAt: minutesFromNow(days * DAY) })
    .where(eq(schema.routines.id, routineId));
const runsOf = (routineId: string) =>
  f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routineId))
    .orderBy(schema.routineRuns.createdAt);
const queuedOf = async (routineId: string) => (await runsOf(routineId)).filter((r) => r.status === "queued");
const waitingOf = async (routineId: string) => {
  const [run] = await queuedOf(routineId);
  if (!run) throw new Error("nothing waits");
  return run;
};
const jobsOf = (runId: string) =>
  f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.status, "pending"), sql`${schema.outbox.payload}->>'routineRunId' = ${runId}`));

/** One slot, run to its end. */
async function slot(routineId: string, at = new Date(), trigger: "schedule" | "manual" = "schedule") {
  const run = await queueRoutineRun({ db: f.db }, await routineRow(f, routineId), at, trigger);
  await drainOutbox(f.db, f.handlers);
  return routineRunRow(f, run?.id ?? "");
}

/** The waiting run's next look comes now. */
async function look(runId: string) {
  const jobs = await jobsOf(runId);
  expect(jobs).toHaveLength(1);
  await f.db
    .update(schema.outbox)
    .set({ nextAttemptAt: new Date() })
    .where(eq(schema.outbox.id, jobs[0]?.id ?? ""));
  await drainOutbox(f.db, f.handlers);
}

/** A routine whose slot just found no AI, the next one `days` away. */
async function failedSlot(days: number) {
  f = await setup();
  const routine = await channelRoutine(f);
  await nextSlotIn(routine.id, days);
  await noAi();
  expect(await slot(routine.id)).toMatchObject({ status: "failed", code: "no_ai" });
  return routine;
}

test("a weekly slot that found no AI fails as before, and one run waits and runs once when the AI is back", async () => {
  const routine = await failedSlot(7);
  expect(await notificationsOf(f, "routine_failed")).toHaveLength(1);
  const waiting = await waitingOf(routine.id);
  const slotAt = (await runsOf(routine.id))[0]?.at.toISOString();
  const [job] = await jobsOf(waiting.id);
  expect((job?.nextAttemptAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(55 * 60_000);

  // In line, not at work: the routine shows its failure, with nothing to stop.
  const view = await getRoutineView(f.db, f.owner.id, f.org.id, routine.id);
  expect(view.state).toBe("failing");
  expect(view.recentRuns[0]).toMatchObject({ id: waiting.id, status: "queued", code: "waiting_ai_back" });

  // Still none: it stays, with no run started and no failure counted, and the reaper doesn't take it for lost.
  const agentRuns = (await f.db.select().from(schema.agentRuns)).length;
  await look(waiting.id);
  await look(waiting.id);
  expect(await reapRoutineRuns({ db: f.db, pubsub: f.pubsub }, minutesFromNow(30))).toBe(0);
  expect(await routineRunRow(f, waiting.id)).toMatchObject({ status: "queued", at: waiting.at, event: waiting.event });
  expect(await f.db.select().from(schema.agentRuns)).toHaveLength(agentRuns);
  expect(await routineRow(f, routine.id)).toMatchObject({ failuresInRow: 1, active: true });

  await aiBack();
  await look(waiting.id);
  const ran = await routineRunRow(f, waiting.id);
  expect(["silent", "reported"]).toContain(ran.status);
  expect(ran.event).toEqual({ waitedSince: slotAt });
  expect(ran.at.getTime()).toBeGreaterThan(waiting.at.getTime());
  expect(await runsOf(routine.id)).toHaveLength(2);
  expect((await notificationsOf(f, "routine_failed"))[0]?.doneAt).not.toBeNull();
});

test("a daily or weekday slot, a run by hand and any other failure leave nothing waiting", async () => {
  // Friday to Monday is the longest gap of a weekday schedule.
  for (const days of [1, 3, 5.9]) {
    const routine = await failedSlot(days);
    expect([days, await queuedOf(routine.id)]).toEqual([days, []]);
    await f.close();
  }
  f = await setup();
  const routine = await channelRoutine(f);
  await nextSlotIn(routine.id, 30);
  const refused = await fire(f, routine.id, minutesFromNow(-5), "schedule");
  const run = await agentRunRow(f, refused.agentRunId);
  await f.db.update(schema.agentRuns).set({ status: "failed" }).where(eq(schema.agentRuns.id, run.id));
  await closeRoutineRun({ db: f.db, pubsub: f.pubsub }, run, { status: "failed", code: "budget_exceeded" });
  expect(await queuedOf(routine.id)).toEqual([]);
  await noAi();
  expect(await slot(routine.id, new Date(), "manual")).toMatchObject({ status: "failed", code: "no_ai" });
  expect(await queuedOf(routine.id)).toEqual([]);
});

test("it waits until the day before the next slot, at most 14 days, then ends as missed without a second notice", async () => {
  const weekly = await failedSlot(7);
  const next = (await routineRow(f, weekly.id)).nextRunAt;
  const until = new Date((next?.getTime() ?? 0) - DAY * 60_000).toISOString();
  expect((await waitingOf(weekly.id)).event).toMatchObject({ waitingAi: until });
  await f.close();

  const monthly = await failedSlot(30);
  const waiting = await waitingOf(monthly.id);
  const days = (new Date(String(waiting.event?.waitingAi)).getTime() - Date.now()) / (DAY * 60_000);
  expect(days).toBeGreaterThan(13.9);
  expect(days).toBeLessThanOrEqual(14);

  // The AI is back only after its wait ended.
  await f.db
    .update(schema.routineRuns)
    .set({ event: { waitingAi: minutesFromNow(-1).toISOString() } })
    .where(eq(schema.routineRuns.id, waiting.id));
  await aiBack();
  await look(waiting.id);
  expect(await routineRunRow(f, waiting.id)).toMatchObject({ status: "missed", code: "ai_late", agentRunId: null });
  expect(await jobsOf(waiting.id)).toEqual([]);
  expect(await notificationsOf(f, "routine_failed")).toHaveLength(1);
  expect(await routineRow(f, monthly.id)).toMatchObject({ failuresInRow: 1 });
});

test("never two: the next slot or Run now takes the waiting run's place", async () => {
  const routine = await failedSlot(7);
  const first = await waitingOf(routine.id);
  // The next slot finds none either: it fails, and only its own run waits.
  await nextSlotIn(routine.id, 14);
  await slot(routine.id, minutesFromNow(1));
  expect(await routineRunRow(f, first.id)).toMatchObject({ status: "superseded", code: "superseded" });
  const second = await waitingOf(routine.id);
  expect(await queuedOf(routine.id)).toHaveLength(1);

  await aiBack();
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);
  expect(await routineRunRow(f, second.id)).toMatchObject({ status: "superseded", agentRunId: null });
  // Its look, already queued, finds nothing to run.
  const before = (await runsOf(routine.id)).length;
  await look(second.id);
  expect(await routineRunRow(f, second.id)).toMatchObject({ status: "superseded", agentRunId: null });
  expect(await runsOf(routine.id)).toHaveLength(before);
});

test("a run that waited and loses its AI again doesn't wait a second time for the same slot", async () => {
  const routine = await failedSlot(7);
  const waiting = await waitingOf(routine.id);
  await aiBack();
  // Its look finds an AI, gone by the time its agent run starts.
  await executeRoutineRun({ ...routineDeps(f), ai: { gateway: f.gateway } }, waiting.id);
  expect((await routineRunRow(f, waiting.id)).status).toBe("started");
  await noAi();
  await drainOutbox(f.db, f.handlers);
  expect(await routineRunRow(f, waiting.id)).toMatchObject({ status: "failed", code: "no_ai" });
  expect(await queuedOf(routine.id)).toEqual([]);
});

test("the look asks for the AI the run would think with: the model picked for the routine", async () => {
  const routine = await failedSlot(7);
  const waiting = await waitingOf(routine.id);
  // Another maker's key: the agent's own model still has none, a routine on Automático has.
  await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "openai",
    label: "fake",
    apiKey: "sk-proj-fake-key-for-tests",
  });
  await f.db.update(schema.agents).set({ credentialId: null }).where(eq(schema.agents.id, f.agent.id));
  await look(waiting.id);
  expect((await routineRunRow(f, waiting.id)).status).toBe("queued");
  await f.db
    .update(schema.routines)
    .set({ model: { brain: "model", model: "auto" } })
    .where(eq(schema.routines.id, routine.id));
  await look(waiting.id);
  expect((await routineRunRow(f, waiting.id)).agentRunId).not.toBeNull();
});

test("pausing the routine, or taking it off its schedule, ends the wait", async () => {
  const paused = await failedSlot(7);
  const first = await waitingOf(paused.id);
  await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, paused.id, false);
  expect(await routineRunRow(f, first.id)).toMatchObject({ status: "canceled", code: "paused" });
  await f.close();

  const moved = await failedSlot(7);
  const second = await waitingOf(moved.id);
  await updateRoutine(routineDeps(f), f.owner.id, f.org.id, moved.id, {
    trigger: { type: "event", event: "issue.created" },
  });
  expect(await routineRunRow(f, second.id)).toMatchObject({ status: "superseded" });
});

/** Every look and every start still queued comes now. */
const allDue = () =>
  f.db.update(schema.outbox).set({ nextAttemptAt: new Date() }).where(eq(schema.outbox.status, "pending"));

test("a run that did something before it lost its AI leaves nothing waiting: starting over would do it twice", async () => {
  const work: ((runId: string) => Promise<unknown>)[] = [
    (runId) =>
      f.db
        .insert(schema.agentRunSteps)
        .values({ orgId: f.org.id, runId, seq: 900, kind: "tool_call", data: { name: "send_email" } }),
    // A computer brain's own commands leave no step.
    (runId) =>
      f.db
        .update(schema.agentRuns)
        .set({ transcript: { executedCalls: 1 } })
        .where(eq(schema.agentRuns.id, runId)),
    // Its context alone is no work.
    (runId) =>
      f.db.insert(schema.agentRunSteps).values({ orgId: f.org.id, runId, seq: 900, kind: "context", data: {} }),
  ];
  const waits: number[] = [];
  for (const did of work) {
    f = await setup();
    const routine = await channelRoutine(f);
    await nextSlotIn(routine.id, 7);
    const run = await agentRunRow(f, (await fire(f, routine.id, new Date(), "schedule")).agentRunId);
    await did(run.id);
    await f.db.update(schema.agentRuns).set({ status: "failed" }).where(eq(schema.agentRuns.id, run.id));
    await closeRoutineRun({ db: f.db, pubsub: f.pubsub }, run, { status: "failed", code: "no_ai" });
    waits.push((await queuedOf(routine.id)).length);
    await f.close();
  }
  f = undefined as unknown as Fixture;
  expect(waits).toEqual([0, 0, 1]);
});

test("many waiting routines of one agent run one after the other when the AI is back, however long each takes", async () => {
  f = await setup();
  await noAi();
  for (let i = 0; i < 4; i++) {
    const routine = await channelRoutine(f, { name: `Semanal ${i}` });
    await nextSlotIn(routine.id, 7);
    await slot(routine.id);
  }
  await aiBack();
  const late = async () => (await f.db.select().from(schema.routineRuns)).filter((r) => r.code !== "no_ai");
  // The runs start and don't end by themselves.
  const handlers = { ...f.handlers, "agent_run.execute": async () => {} };
  for (let ended = 0; ended < 4; ended++) {
    await allDue();
    await processOutbox(f.db, handlers, { workerId: "w" });
    const working = (await late()).filter((r) => r.status === "started");
    expect(working).toHaveLength(1);
    // Parked on its plan or its computer, it is still the one at work.
    if (ended === 1)
      await f.db
        .update(schema.agentRuns)
        .set({ status: "waiting_input" })
        .where(eq(schema.agentRuns.id, working[0]?.agentRunId ?? ""));
    // Past the 30 minutes a slot waits behind another routine, the others still wait.
    await f.db
      .update(schema.routineRuns)
      .set({ at: minutesFromNow(-31) })
      .where(eq(schema.routineRuns.id, working[0]?.id ?? ""));
    await allDue();
    await processOutbox(f.db, handlers, { workerId: "w" });
    expect((await late()).filter((r) => r.status === "started")).toHaveLength(1);
    const run = await agentRunRow(f, working[0]?.agentRunId ?? null);
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, run.id));
    await closeRoutineRun({ db: f.db, pubsub: f.pubsub }, run, { status: "done", text: "Nada novo." });
  }
  expect((await late()).map((r) => r.status)).toEqual(["silent", "silent", "silent", "silent"]);
});

test("a plan that isn't the agent's owner's is still no AI for the look, as for the run", async () => {
  f = await setup();
  await computerAgent(f);
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const machines = { status: async (id: string) => statusOf(id) };
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Nada novo." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines,
  } as unknown as typeof f.jobDeps);
  const routine = await channelRoutine(f);
  await nextSlotIn(routine.id, 7);
  const owned = (userId: string) =>
    f.db.update(schema.agents).set({ ownerUserId: userId }).where(eq(schema.agents.id, f.agent.id));
  await owned(bia.id);
  await queueRoutineRun({ db: f.db }, await routineRow(f, routine.id), new Date(), "schedule");
  await drainOutbox(f.db, handlers);
  const waiting = await waitingOf(routine.id);
  await allDue();
  await drainOutbox(f.db, handlers);
  expect((await routineRunRow(f, waiting.id)).status).toBe("queued");
  expect((await routineRow(f, routine.id)).failuresInRow).toBe(1);
  await owned(f.owner.id);
  await allDue();
  await drainOutbox(f.db, handlers);
  expect((await routineRunRow(f, waiting.id)).status).toBe("silent");
  expect(seen).toHaveLength(1);
});

test("the late run works for its slot: it reads how late it is and the action prepared for that time", async () => {
  f = await setup();
  const routine = await channelRoutine(f);
  await nextSlotIn(routine.id, 5);
  const at = minutesFromNow(-2 * DAY);
  await noAi();
  await f.db.insert(schema.approvals).values({
    orgId: f.org.id,
    threadRootId: crypto.randomUUID(),
    agentId: f.agent.id,
    channelId: f.general.id,
    toolUseId: "ahead",
    tool: "social_post",
    scope: "social:post",
    params: {},
    actionHash: "hash",
    title: "Publicar o resumo da semana",
    status: "approved",
    routineId: routine.id,
    runAt: at,
    expiresAt: minutesFromNow(600),
  });
  await slot(routine.id, at);
  await expireApprovals({ db: f.db, pubsub: f.pubsub });
  await aiBack();
  await look((await waitingOf(routine.id)).id);
  const prompt = JSON.stringify(f.provider.calls);
  expect(prompt).toContain("2 days late");
  expect(prompt).toContain("Publicar o resumo da semana");
  // Its wait is no event that fired it.
  expect(prompt).not.toContain("waitedSince");
});

test("Run now with still no AI leaves the same wait behind, one at a time", async () => {
  const routine = await failedSlot(7);
  const first = await waitingOf(routine.id);
  for (let i = 0; i < 2; i++) {
    await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, f.handlers);
  }
  expect((await routineRunRow(f, first.id)).status).toBe("superseded");
  const [waiting, ...others] = await queuedOf(routine.id);
  expect(others).toEqual([]);
  expect(waiting?.event).toEqual(first.event);
  await aiBack();
  await look(waiting?.id ?? "");
  expect(["silent", "reported"]).toContain((await routineRunRow(f, waiting?.id ?? "")).status);
});

test("a look while the computer is away doesn't take a signed-out plan for one that is back", async () => {
  f = await setup();
  await computerAgent(f);
  let away: Partial<MachineStatus> = {};
  let loggedIn = false;
  const machines = {
    status: async (id: string) =>
      statusOf(id, {
        executors: { claude: { version: "2.1.300", loggedIn }, detectedAt: new Date().toISOString() },
        ...away,
      }),
  };
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Nada novo." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines,
  } as unknown as typeof f.jobDeps);
  const routine = await channelRoutine(f);
  await nextSlotIn(routine.id, 7);
  await queueRoutineRun({ db: f.db }, await routineRow(f, routine.id), new Date(), "schedule");
  await drainOutbox(f.db, handlers);
  const waiting = await waitingOf(routine.id);
  for (const how of [{ online: false }, { paused: { until: null } }, {}] as Partial<MachineStatus>[]) {
    away = how;
    await allDue();
    await drainOutbox(f.db, handlers);
    expect([how, (await routineRunRow(f, waiting.id)).status]).toEqual([how, "queued"]);
  }
  expect((await routineRow(f, routine.id)).failuresInRow).toBe(1);
  loggedIn = true;
  await allDue();
  await drainOutbox(f.db, handlers);
  expect((await routineRunRow(f, waiting.id)).status).toBe("silent");
  expect(seen).toHaveLength(1);
});

test("a next slot moved nearer ends the wait: only the slot runs", async () => {
  const routine = await failedSlot(7);
  const waiting = await waitingOf(routine.id);
  await f.db
    .update(schema.routines)
    .set({ nextRunAt: minutesFromNow(3) })
    .where(eq(schema.routines.id, routine.id));
  await aiBack();
  await look(waiting.id);
  expect(await routineRunRow(f, waiting.id)).toMatchObject({ status: "missed", code: "ai_late", agentRunId: null });
  expect(await jobsOf(waiting.id)).toEqual([]);
});
