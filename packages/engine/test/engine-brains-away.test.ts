import { afterEach, expect, test } from "bun:test";
import {
  ACCOUNTS_PROTOCOL,
  channelTopic,
  HELD_TURN_PROTOCOL,
  machineRpcTopic,
  SHARED_LOGIN_OFF,
  SHARED_LOGIN_STARTING,
} from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  addRunStep,
  answerQuestion,
  type Brain,
  type BrainEvent,
  type ChannelEvent,
  COMPUTER_MEDIA_NOTE,
  COMPUTER_REACT_NOTE,
  cancelRun,
  clearPlanLimits,
  computerWaitOf,
  computerWaitSql,
  createAgent,
  createJobHandlers,
  createMissionEngine,
  createOutboxPump,
  createRoutine,
  decideApproval,
  drainJobs,
  drainLocalRuns,
  drainOutbox,
  enqueue,
  executeToolForRun,
  grantScopes,
  insertMessage,
  insertMessageWithRuns,
  invokeToolForRun,
  issueRunToolToken,
  listApprovals,
  listMachineOutages,
  MAX_COMPUTER_DROPS,
  MAX_EARLY_COMPUTER_DROPS,
  type MachineStatus,
  OUTAGE_PARK,
  openAgentDm,
  postPersonMessage,
  RUN_STALE_MS,
  recoverStaleRuns,
  resumeRunsWaitingForMachine,
  runErrorDetail,
  runRoutineNow,
  runWhere,
  type ToolSource,
  taskManager,
  verifyRunToolToken,
} from "../src";
import { computerPrompt } from "../src/brains/prompt";
import { SYSTEM_REFUSED } from "../src/brains/types";
import type { StageTiming } from "../src/profile";
import {
  computerAgent,
  post,
  readsOf,
  scriptedComputerBrain,
  secondRun,
  statusOf,
  timeline,
} from "./engine-brains-fixtures";
import { type Fixture, setup } from "./fixtures";
import { until } from "./stream-fixtures";
import { ALL_GITHUB_SCOPES, fakeGithub } from "./tool-fixtures";

/**
 * ADR 0032 integration: a turn whose computer is away, drops, restarts or refuses it, and what the calls the brain ran
 * through the bridge leave behind then.
 */

let f: Fixture;

afterEach(() => {
  clearPlanLimits();
  return f?.close();
});

/** The run knows its brain (`resolveBrain` looked at its computer once): a look now is it waiting there. */
const waitingLook = async (fx: Fixture) =>
  Boolean((await fx.db.select({ brain: schema.agentRuns.brain }).from(schema.agentRuns))[0]?.brain);

/** Its computer went a few seconds ago (a runner dialing again), the row as the hub leaves it. */
async function justGone(fx: Fixture, machineId: string) {
  const lastSeenAt = new Date(Date.now() - 5_000);
  await fx.db.update(schema.machines).set({ online: false, lastSeenAt }).where(eq(schema.machines.id, machineId));
  return lastSeenAt.toISOString();
}

test("its computer moving to another server: the run's wait says so, for the apps to say moving and not offline", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online: false, moving: true }) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(seen).toHaveLength(0);
  expect(run?.transcript).toMatchObject({ waitingForBrain: { code: "machine_offline", moving: true } });
  // The Task Manager says moving only while the computer still is: a move called off leaves it plainly offline.
  const waitOfTask = async () => (await taskManager(f.db, f.owner.id, f.org.id)).tasks[0]?.wait;
  await f.db.update(schema.machines).set({ movingAt: new Date() }).where(eq(schema.machines.id, machineId));
  expect((await waitOfTask())?.moving).toBe(true);
  // What is done to it, with when it should be back (ADR 0257).
  const eta = new Date(Date.now() + 2 * 60_000).toISOString();
  const since = new Date().toISOString();
  await f.db
    .update(schema.machines)
    .set({ maintenance: { kind: "restarting", since, eta, detail: "unresponsive" } })
    .where(eq(schema.machines.id, machineId));
  expect((await waitOfTask())?.maintenance).toEqual({
    kind: "restarting",
    since,
    eta,
    detail: "unresponsive",
    away: true,
  });
  await f.db.update(schema.machines).set({ movingAt: null }).where(eq(schema.machines.id, machineId));
  expect((await waitOfTask())?.moving).toBeUndefined();
});

test("an offline computer, though the workspace has a key: the agent says so once and the run waits until it is back", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  const machineId = await computerAgent(f);
  let online = false;
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Voltei e respondo." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online }) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);

  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(run?.brain).toBe("claude_code");
  expect(seen.length).toBe(0);
  // The API never stands in: no model call, no stand-in step, no reply noted as one.
  expect(f.provider.calls).toHaveLength(0);
  const steps = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run?.id ?? ""));
  expect(steps.some((s) => JSON.stringify(s.data).includes("brainFallback"))).toBe(false);
  expect(steps.some((s) => s.kind === "error" && s.data.reason === "brain_unavailable")).toBe(true);
  let main = await timeline(f);
  expect(main.at(-1)?.meta).toMatchObject({
    bodyCode: "brain_unavailable",
    brainUnavailable: { brain: "claude_code", code: "machine_offline" },
  });
  expect(main.some((m) => m.meta.brainFallback)).toBe(false);

  // The computer it waits for is on the row (indexed), not only in the transcript.
  expect(run?.waitingMachineId).toBe(machineId);
  online = true;
  expect(await resumeRunsWaitingForMachine(f.db, machineId)).toEqual([run?.id ?? ""]);
  // Reconnecting again before the job ran: still one job for this wait.
  expect(await resumeRunsWaitingForMachine(f.db, machineId)).toEqual([run?.id ?? ""]);
  const back = (await f.db.select().from(schema.outbox)).filter((j) => j.dedupeKey?.includes(":brain_back:"));
  expect(back.length).toBe(1);
  await drainOutbox(f.db, handlers);
  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(run?.waitingMachineId).toBeNull();
  // Nothing waits for that computer anymore.
  expect(await resumeRunsWaitingForMachine(f.db, machineId)).toEqual([]);
  expect(seen.length).toBe(1);
  main = await timeline(f);
  expect(main.at(-1)?.body).toBe("Voltei e respondo.");
});

for (const { how, status, update } of [
  { how: "run by the app", status: { os: "windows", protocol: 125, executors: { app: true } }, update: "app" },
  { how: "connected without the app", status: { os: "windows", protocol: 125 }, update: "command" },
  { how: "the workspace's own", status: { os: "linux", protocol: 125, kind: "managed" }, update: null },
] as { how: string; status: Partial<MachineStatus>; update: string | null }[])
  test(`a computer whose program is too old (${how}): the note says how to update it, and the run goes on once it is back`, async () => {
    f = await setup();
    const machineId = await computerAgent(f);
    const { brain, seen } = scriptedComputerBrain((n) =>
      n === 0
        ? [{ type: "error", code: "runner_outdated", message: "Too old.", retryable: true }]
        : [{ type: "done", text: "Atualizado, respondo." }],
    );
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id, status) },
    });
    await post(f, "@dev oi");
    await drainOutbox(f.db, handlers);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run).toMatchObject({ status: "waiting_input", waitingMachineId: machineId });
    const note = (await timeline(f)).at(-1)?.meta;
    expect(note?.bodyCode).toBe("brain_unavailable");
    expect(note?.brainUnavailable).toEqual({
      brain: "claude_code",
      code: "runner_outdated",
      machineId,
      agentId: f.agent.id,
      ...(update ? { update: { way: update, computer: "MacBook" } } : {}),
    });

    expect(await resumeRunsWaitingForMachine(f.db, machineId)).toEqual([run?.id ?? ""]);
    await drainOutbox(f.db, handlers);
    expect(seen).toHaveLength(2);
    expect((await timeline(f)).at(-1)?.body).toBe("Atualizado, respondo.");
  });

test("a run the API stood in for, parked before the update: the decision resumes it on its computer brain", async () => {
  const gh = fakeGithub();
  let calls = 0;
  const merge = {
    id: "call-1",
    name: "github_merge_pr",
    input: { repo: "acme/app", pr: 42, why: "CI passed on the PR and it was reviewed: merging ships the fix." },
  };
  f = await setup({
    toolSources: [gh.source],
    reply: () => (calls++ === 0 ? { chunks: [], toolUses: [merge] } : { chunks: ["Pela API."] }),
  });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  // What an older server left: the model brain stood in for the computer, and its turn asked for an approval.
  await post(f, "@dev faz o merge do PR 42");
  await drainOutbox(f.db, createJobHandlers(f.jobDeps));
  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_approval");
  await f.db
    .update(schema.agentRuns)
    .set({
      brain: "model",
      transcript: {
        ...(run?.transcript as object),
        fallback: { from: "claude_code", code: "machine_offline", message: "The computer is offline." },
      },
    })
    .where(eq(schema.agentRuns.id, run?.id ?? ""));
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Merge feito." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });

  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, handlers);

  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(run?.brain).toBe("claude_code");
  expect(gh.executed).toEqual([{ tool: "github_merge_pr", input: { repo: "acme/app", pr: 42 } }]);
  // Its computer brain picks it up in a fresh session, told who decided; the API is not called again.
  expect(seen).toHaveLength(1);
  expect(seen[0]?.session?.resume).toBe(false);
  expect(seen[0]?.trigger).toContain("Decided by");
  expect(f.provider.calls).toHaveLength(1);
  const main = await timeline(f);
  expect(main.at(-1)?.body).toBe("Merge feito.");
  expect(main.some((m) => m.meta.brainFallback)).toBe(false);
});

test("a computer gone a few seconds ago: the run waits for it as one still working, and answers once it is back", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const lastSeenAt = await justGone(f, machineId);
  let looks = 0;
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    computerBlipWaitMs: 10_000,
    brains: { claude_code: () => brain },
    machines: {
      status: async (id) => {
        if (await waitingLook(f)) looks++;
        // Back at its second look while the run waits.
        return statusOf(id, { online: looks >= 2, lastSeenAt });
      },
    },
  });
  const events: { type: string; status?: string }[] = [];
  f.pubsub.subscribe(channelTopic(f.general.id), (e) => events.push(e as { type: string; status?: string }));
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);

  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  expect(looks).toBeGreaterThanOrEqual(2);
  expect(run.status).toBe("done");
  expect(seen.length).toBe(1);
  // No note, no wait stored, never parked: only its answer.
  expect((await timeline(f)).map((m) => m.body)).toEqual(["@dev oi", "Pronto."]);
  expect((run.transcript as { waitingForBrain?: unknown }).waitingForBrain).toBeUndefined();
  expect(events.some((e) => e.type === "run.finished" && e.status === "waiting_input")).toBe(false);
  const steps = await f.db
    .select({ data: schema.agentRunSteps.data })
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run.id));
  expect(steps.some((s) => s.data.reason === "brain_unavailable")).toBe(false);
});

test("a computer still gone after that moment: it waits without a word until the outage grace is over, then says so once", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  let lastSeenAt = await justGone(f, machineId);
  const outages = async () =>
    (await listMachineOutages({ db: f.db }, f.owner.id, f.org.id)).outages.map((o) => o.machineId);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Voltei." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    computerBlipWaitMs: 300,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online: false, lastSeenAt }) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);

  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(run?.waitingMachineId).toBe(machineId);
  expect(seen.length).toBe(0);
  const notes = async () => (await timeline(f)).filter((m) => m.meta.bodyCode === "brain_unavailable");
  expect(await notes()).toEqual([]);
  const waits = async () =>
    (
      await f.db
        .select()
        .from(schema.agentRunSteps)
        .where(eq(schema.agentRunSteps.runId, run?.id ?? ""))
        .orderBy(schema.agentRunSteps.seq)
    ).filter((s) => s.data.reason === "brain_unavailable");
  // Nor a failure on the run's trail, until the outage is real.
  expect((await waits()).map((s) => [s.kind, s.data.code])).toEqual([["context", "machine_offline"]]);
  // A blip (a deploy, a runner dialing again) is no outage yet: no card, no note.
  expect(await outages()).toEqual([]);
  const look = (await f.db.select().from(schema.outbox)).find((j) => j.dedupeKey?.includes(":offline_note:"));
  expect(look?.nextAttemptAt.getTime()).toBe(Date.parse(lastSeenAt) + 2 * 60_000);

  // Still gone past the grace: the note, once, and the outage shows.
  lastSeenAt = new Date(Date.now() - 3 * 60_000).toISOString();
  await f.db
    .update(schema.machines)
    .set({ lastSeenAt: new Date(lastSeenAt) })
    .where(eq(schema.machines.id, machineId));
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 3 * 60_000) });
  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect((await notes()).map((m) => m.meta.brainUnavailable)).toMatchObject([{ code: "machine_offline", machineId }]);
  expect((await waits()).map((s) => s.kind)).toEqual(["context", "error"]);
  expect(await outages()).toEqual([machineId]);

  // Another run of the agent waiting there for the same computer adds nothing.
  const again = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "e aí?",
  });
  await secondRun(f, again.id);
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 3 * 60_000) });
  expect((await f.db.select().from(schema.agentRuns)).map((r) => r.status)).toEqual(["waiting_input", "waiting_input"]);
  expect(await notes()).toHaveLength(1);
});

test("a computer gone for minutes is an outage: the agent says so at once, without waiting", async () => {
  f = await setup();
  await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const lastSeenAt = new Date(Date.now() - 10 * 60_000).toISOString();
  let looks = 0;
  const { brain } = scriptedComputerBrain(() => [{ type: "done", text: "Voltei." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    computerBlipWaitMs: 10_000,
    brains: { claude_code: () => brain },
    machines: {
      status: async (id) => {
        if (await waitingLook(f)) looks++;
        return statusOf(id, { online: false, lastSeenAt });
      },
    },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  // One look to wait for it, one to tell an outage from a blip: never a wait.
  expect(looks).toBe(2);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_input");
  expect((await timeline(f)).at(-1)?.meta).toMatchObject({ bodyCode: "brain_unavailable" });
});

/** The workspace's computer asleep in standby for hours (ADR 0161), as the hub says it; `wakes`: back once asked to. */
function sleepingComputer(wakes: boolean) {
  const slept = new Date(Date.now() - 6 * 3600_000).toISOString();
  const woke: string[] = [];
  const machines = {
    status: async (id: string) =>
      statusOf(
        id,
        wakes && woke.length > 0
          ? { online: true }
          : { online: false, standby: true, kind: "managed", lastSeenAt: slept },
      ),
    wake: async (id: string, why: string) => {
      woke.push(`${id}:${why}`);
    },
  };
  return { machines, woke };
}

test("a computer in standby: the run asks it to wake and waits quietly however long it slept, then answers", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const sleeping = sleepingComputer(true);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    computerBlipWaitMs: 10,
    computerWakeWaitMs: 10_000,
    brains: { claude_code: () => brain },
    machines: sleeping.machines,
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);

  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.length).toBe(1);
  expect(new Set(sleeping.woke)).toEqual(new Set([`${machineId}:run`]));
  // No note, no wait stored: only its answer.
  expect((await timeline(f)).map((m) => m.body)).toEqual(["@dev oi", "Pronto."]);
  expect((run?.transcript as { waitingForBrain?: unknown } | undefined)?.waitingForBrain).toBeUndefined();
});

test("still asleep after the wake's wait: quiet for the outage grace, then the note, as for any computer away", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const sleeping = sleepingComputer(false);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    computerBlipWaitMs: 10,
    computerWakeWaitMs: 300,
    brains: { claude_code: () => brain },
    machines: sleeping.machines,
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(run?.waitingMachineId).toBe(machineId);
  expect(seen.length).toBe(0);
  expect(sleeping.woke).toEqual([`${machineId}:run`]);
  // Waking may take a moment: nothing said yet.
  expect((await timeline(f)).map((m) => m.body)).toEqual(["@dev oi"]);

  // Still asleep past the grace since its first wait: it is down, and says so.
  const since = (run?.transcript as { standbyWaitSince?: number } | undefined)?.standbyWaitSince ?? 0;
  expect(since).toBeGreaterThan(0);
  await f.db
    .update(schema.agentRuns)
    .set({ transcript: { ...(run?.transcript as object), standbyWaitSince: since - 3 * 60_000 } })
    .where(eq(schema.agentRuns.id, run?.id ?? ""));
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 3 * 60_000) });
  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect((await timeline(f)).at(-1)?.meta).toMatchObject({
    bodyCode: "brain_unavailable",
    brainUnavailable: { code: "machine_offline", machineId },
  });

  // It wakes after all: the run answers, and a later sleep's quiet wait starts its own clock.
  const awake = createJobHandlers({
    ...f.jobDeps,
    computerBlipWaitMs: 10,
    computerWakeWaitMs: 10_000,
    brains: { claude_code: () => brain },
    machines: sleepingComputer(true).machines,
  });
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, awake);
  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect((run?.transcript as { standbyWaitSince?: number } | undefined)?.standbyWaitSince).toBeUndefined();
});

test("a run back from another wait finds its computer fallen asleep: it asks it to wake and waits again", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  // Away for minutes, not asleep: the run says so and waits for it.
  const lastSeenAt = new Date(Date.now() - 10 * 60_000).toISOString();
  let asleep = false;
  const woke: string[] = [];
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Voltei." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    computerBlipWaitMs: 10,
    computerWakeWaitMs: 10_000,
    brains: { claude_code: () => brain },
    machines: {
      status: async (id) =>
        !asleep
          ? statusOf(id, { online: false, lastSeenAt })
          : woke.length > 0
            ? statusOf(id, { online: true })
            : statusOf(id, { online: false, standby: true, kind: "managed", lastSeenAt }),
      wake: async (id, why) => {
        woke.push(`${id}:${why}`);
      },
    },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_input");
  expect(woke).toEqual([]);

  // The operator put it in standby since; the run is asked to go on (a message, its computer's signal).
  asleep = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
  expect(seen.length).toBe(1);
  expect(woke[0]).toBe(`${machineId}:run`);
  expect((await timeline(f)).at(-1)?.body).toBe("Voltei.");
});

test("a cancel while the run waits for its computer ends it at once", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const lastSeenAt = await justGone(f, machineId);
  let canceled = false;
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    computerBlipWaitMs: 20_000,
    brains: { claude_code: () => brain },
    machines: {
      status: async (id) => {
        if (!canceled && (await waitingLook(f))) {
          canceled = true;
          const [run] = await f.db.select().from(schema.agentRuns);
          void cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, run?.id ?? "");
        }
        return statusOf(id, { online: false, lastSeenAt });
      },
    },
  });
  await post(f, "@dev oi");
  const started = Date.now();
  await drainOutbox(f.db, handlers);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("canceled");
  expect(seen.length).toBe(0);
  // The agent's own "stopped" line ends what people read (the notice after it is the agent's, ADR 0128).
  const main = (await timeline(f)).filter((m) => !m.meta.notice);
  expect(main.at(-1)?.body).toBe("_Interrompido por ana._");
  expect(main.some((m) => m.meta.bodyCode === "brain_unavailable")).toBe(false);
});

test("the computer drops mid-turn after a tool ran: the run stops working, resumes there when it is back, nothing runs twice", async () => {
  let checks = 0;
  const env: ToolSource = {
    name: "env",
    tools: async () => [
      {
        name: "check_env",
        description: "Check the environment",
        scope: "",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: async () => {
          checks++;
          return { content: "go 1.23" };
        },
      },
    ],
  };
  f = await setup({ toolSources: [env], reply: () => ({ chunks: ["Respondi pela API."] }) });
  const machineId = await computerAgent(f);
  let online = true;
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 0) {
      online = false;
      const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
      const result = await executeToolForRun(f.jobDeps, id, { id: "c-1", name: "check_env", input: {} });
      yield { type: "text_delta", text: "Verificando..." };
      yield { type: "tool_call", id: "c-1", name: "check_env", input: {}, executed: result };
      // The runner was killed (the desktop app reinstalled): the hub fails the request as offline.
      yield { type: "error", code: "machine_offline", message: "The computer MacBook is offline.", retryable: true };
      return;
    }
    yield { type: "done", text: "Tem Go 1.23." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online }) },
  });
  const events: string[] = [];
  f.pubsub.subscribe(channelTopic(f.general.id), (e) => events.push(String(e.type)));
  await post(f, "@dev tem Go aí?");
  await drainOutbox(f.db, handlers);

  // Not working anymore: waiting for that computer, quietly (no note yet), nothing redone by the API.
  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(run?.waitingMachineId).toBe(machineId);
  expect(seen.length).toBe(1);
  let main = await timeline(f);
  expect(main.length).toBe(1);
  // The "working" indicator cleared.
  expect(events).toContain("agent.idle");

  // Back: the turn goes to the same computer again, told what already ran.
  online = true;
  expect(await resumeRunsWaitingForMachine(f.db, machineId)).toEqual([run?.id ?? ""]);
  await drainOutbox(f.db, handlers);
  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.length).toBe(2);
  expect(seen[1]?.trigger).toContain("cut off because the computer disconnected");
  expect(seen[1]?.trigger).toContain("do not repeat: check_env");
  expect(seen[1]?.trigger).toContain("tem Go aí?");
  expect(seen[1]?.session?.machineId).toBe(machineId);
  expect(checks).toBe(1);
  main = await timeline(f);
  expect(main.at(-1)?.body).toBe("Tem Go 1.23.");
  const usage = await f.db
    .select()
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.runId, run?.id ?? ""));
  expect(usage.some((u) => u.provider === "anthropic")).toBe(false);

  // The grace job of that wait finds nothing to do (the run is not run twice).
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 10 * 60_000) });
  expect(seen.length).toBe(2);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
});

test("the computer drops mid-turn and is already back: the turn is sent again right away", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain((n) =>
    n === 0
      ? [{ type: "error", code: "machine_offline", message: "The computer MacBook is offline.", retryable: true }]
      : [{ type: "done", text: "Pronto." }],
  );
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.length).toBe(2);
  // No fallback to the API and no "unavailable" note.
  const main = await timeline(f);
  expect(main.map((m) => m.body)).toEqual(["@dev oi", "Pronto."]);
});

test("the computer drops mid-turn and stays away: after the grace the agent says so once, and answers when it is back", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  let online = true;
  const { brain, seen } = scriptedComputerBrain((n) => {
    if (n > 0) return [{ type: "done", text: "Voltei." }];
    online = false;
    return [{ type: "error", code: "machine_offline", message: "The computer MacBook is offline.", retryable: true }];
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online }) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_input");

  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 3 * 60_000) });
  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(run?.waitingMachineId).toBe(machineId);
  let main = await timeline(f);
  expect(main.at(-1)?.meta).toMatchObject({ brainUnavailable: { brain: "claude_code", code: "machine_offline" } });
  expect(seen.length).toBe(1);

  online = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers);
  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.length).toBe(2);
  expect(seen[1]?.trigger).toContain("cut off because the computer disconnected");
  main = await timeline(f);
  expect(main.at(-1)?.body).toBe("Voltei.");
});

test("a computer turn whose server died mid-turn is sent again as cut off, with what ran, never as the request again", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Tem Go 1.23." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev tem Go aí?");
  // Its server died in the middle of the turn, after `check_env` ran through the bridge; the dead worker still
  // holds the job.
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const long = new Date(Date.now() - 10 * 60_000);
  await f.db
    .update(schema.agentRuns)
    .set({
      status: "running",
      brain: "claude_code",
      startedAt: long,
      heartbeatAt: long,
      transcript: { system: [], messages: [], postedUpTo: 0, postedCount: 0, deltaSeq: 0 },
    })
    .where(eq(schema.agentRuns.id, run.id));
  await addRunStep(f.db, run, "tool_call", { toolUseId: "c-1", name: "check_env", input: {} });
  await addRunStep(f.db, run, "tool_result", { toolUseId: "c-1", name: "check_env", isError: false, content: "go" });
  await f.db
    .update(schema.outbox)
    .set({ status: "processing", lockedUntil: new Date(Date.now() + 600_000), lockedBy: "dead" })
    .where(eq(schema.outbox.kind, "agent_run.execute"));

  expect((await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).resumed).toEqual([run.id]);
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBe(1);
  expect(seen[0]?.trigger).toContain("cut off because the server restarted");
  expect(seen[0]?.trigger).toContain("do not repeat: check_env");
  expect(seen[0]?.trigger).toContain("tem Go aí?");
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
  expect((await timeline(f)).at(-1)?.body).toBe("Tem Go 1.23.");
});

/**
 * A computer brain's run whose worker was replaced mid-turn while the turn runs on there: its beat minutes old, the
 * dead worker still holding the job, and the token the live turn calls our tools with. `calls`: minutes ago each began
 * and, answered, ended.
 */
async function liveTurnWithNoWorker(
  fx: Fixture,
  machineId: string,
  calls: { id: string; began: number; ended?: number }[],
  machine: Partial<typeof schema.machines.$inferInsert> = {},
) {
  const [run] = await fx.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  await fx.db
    .update(schema.machines)
    .set({ online: true, lastSeenAt: new Date(), protocol: HELD_TURN_PROTOCOL, ...machine })
    .where(eq(schema.machines.id, machineId));
  await fx.db
    .update(schema.agentRuns)
    .set({
      status: "running",
      brain: "claude_code",
      brainSessionId: Bun.randomUUIDv7(),
      startedAt: ago(12),
      heartbeatAt: ago(10),
      transcript: { system: [], messages: [], postedUpTo: 0, postedCount: 0, deltaSeq: 0, turnPrompt: "the request" },
    })
    .where(eq(schema.agentRuns.id, run.id));
  const token = await issueRunToolToken(fx.db, {
    orgId: run.orgId,
    agentId: run.agentId,
    machineId,
    runId: run.id,
  });
  for (const c of calls) {
    await addRunStep(fx.db, run, "tool_call", { toolUseId: c.id, name: "run_code", input: {} });
    if (c.ended !== undefined)
      await addRunStep(fx.db, run, "tool_result", { toolUseId: c.id, name: "run_code", isError: false, content: "ok" });
    const at = async (kind: "tool_call" | "tool_result", minutes: number) =>
      fx.db
        .update(schema.agentRunSteps)
        .set({ createdAt: ago(minutes) })
        .where(
          and(
            eq(schema.agentRunSteps.runId, run.id),
            eq(schema.agentRunSteps.kind, kind),
            sql`${schema.agentRunSteps.data}->>'toolUseId' = ${c.id}`,
          ),
        );
    await at("tool_call", c.began);
    if (c.ended !== undefined) await at("tool_result", c.ended);
  }
  await fx.db
    .update(schema.outbox)
    .set({ status: "processing", lockedUntil: new Date(Date.now() + 600_000), lockedBy: "dead" })
    .where(eq(schema.outbox.kind, "agent_run.execute"));
  return { run, token };
}

test("a live turn with a tool open longer than the sweep waits is taken over by the next worker, never ended", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  let tokenHeld: boolean | undefined;
  let live = "";
  const { brain, seen } = scriptedComputerBrain(async function* () {
    // The turn that never stopped goes on calling our tools with the token it began with.
    tokenHeld = (await verifyRunToolToken(f.db, machineId, live)).ok;
    yield { type: "done", text: "Build pronto." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev roda o build");
  const { run, token } = await liveTurnWithNoWorker(f, machineId, [{ id: "c-1", began: RUN_STALE_MS / 60_000 + 3 }]);
  live = token;

  const swept = await recoverStaleRuns({ db: f.db, pubsub: f.pubsub });
  expect(swept).toMatchObject({ resumed: [run.id], failed: [] });
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.reattach).toBe(true);
  expect(tokenHeld).toBe(true);
  const [row] = await f.db.select().from(schema.agentRuns);
  expect(row?.status).toBe("done");
  expect(row?.transcript).not.toHaveProperty("reattach");
  expect(row?.transcript).not.toHaveProperty("interruptedTurn");
  expect((await timeline(f)).at(-1)?.body).toBe("Build pronto.");
});

test("a live turn is taken over between its calls and with one just begun, its tokens kept", async () => {
  for (const calls of [
    [{ id: "c-1", began: 5, ended: 3 }],
    // Always a call open at the sweep: it never waited for a gap.
    [
      { id: "c-1", began: 5, ended: 1 },
      { id: "c-2", began: 0.5 },
    ],
  ]) {
    f = await setup();
    const machineId = await computerAgent(f);
    const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });
    await post(f, "@dev roda os testes");
    const { run, token } = await liveTurnWithNoWorker(f, machineId, calls);
    expect((await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).resumed).toEqual([run.id]);
    expect((await verifyRunToolToken(f.db, machineId, token)).ok).toBe(true);
    await drainOutbox(f.db, handlers);
    expect(seen.map((t) => t.reattach)).toEqual([true]);
    expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
    await f.close();
  }
  f = await setup();
});

test("a worker replaced again and again takes the same live turn over each time, past what a cut turn may resume", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await post(f, "@dev roda o build");
  const { run, token } = await liveTurnWithNoWorker(f, machineId, [{ id: "c-1", began: 9 }]);
  for (let n = 0; n < 4; n++) {
    expect(await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).toMatchObject({ resumed: [run.id], failed: [] });
    // That worker died too, before the turn ended.
    await f.db
      .update(schema.agentRuns)
      .set({ heartbeatAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(schema.agentRuns.id, run.id));
    await f.db
      .update(schema.outbox)
      .set({ status: "processing", lockedUntil: new Date(Date.now() + 600_000), lockedBy: "dead" })
      .where(and(eq(schema.outbox.kind, "agent_run.execute"), eq(schema.outbox.status, "pending")));
  }
  expect((await verifyRunToolToken(f.db, machineId, token)).ok).toBe(true);
});

test("a turn its computer no longer runs goes by the rules of a cut one on the next sweep, and isn't asked again", async () => {
  for (const [calls, ends] of [
    [[{ id: "c-1", began: 5, ended: 4 }], "done"],
    [[{ id: "c-1", began: 5 }], "failed"],
  ] as const) {
    f = await setup();
    const machineId = await computerAgent(f);
    const { brain, seen } = scriptedComputerBrain((_, turn) =>
      turn.reattach
        ? [{ type: "error", code: "turn_gone", message: "The turn stopped on the computer.", retryable: false }]
        : [{ type: "done", text: "Refeito." }],
    );
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });
    await post(f, "@dev roda o build");
    const { run, token } = await liveTurnWithNoWorker(f, machineId, [...calls]);
    expect((await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).resumed).toEqual([run.id]);
    await drainOutbox(f.db, handlers);
    let [row] = await f.db.select().from(schema.agentRuns);
    expect(row?.status).toBe("running");
    expect(row?.transcript).not.toHaveProperty("reattach");

    const swept = await recoverStaleRuns({ db: f.db, pubsub: f.pubsub });
    expect(swept).toMatchObject(
      ends === "done" ? { resumed: [run.id], failed: [] } : { resumed: [], failed: [run.id] },
    );
    expect((await verifyRunToolToken(f.db, machineId, token)).ok).toBe(false);
    await drainOutbox(f.db, handlers);
    [row] = await f.db.select().from(schema.agentRuns);
    expect(row?.status).toBe(ends);
    if (ends === "done") {
      expect(seen[1]?.reattach).toBeUndefined();
      expect(seen[1]?.trigger).toContain("cut off because the server restarted");
      expect(seen[1]?.trigger).toContain("the request");
    } else expect(seen).toHaveLength(1);
    await f.close();
  }
  f = await setup();
});

/**
 * A computer brain's turn with a tool open when its server stops politely (a release): the brain leaves it running
 * there (`turn_left`). `then`: what the next worker's ask for it gets. Returns after that stop, the job handed back.
 */
async function leftByAStoppingServer(fx: Fixture, then: BrainEvent[], after: BrainEvent[] = []) {
  const machineId = await computerAgent(fx);
  await fx.db
    .update(schema.machines)
    .set({ online: true, lastSeenAt: new Date(), protocol: HELD_TURN_PROTOCOL, connectedReplica: "web" })
    .where(eq(schema.machines.id, machineId));
  let token = "";
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n > 0) return yield* n === 1 ? then : after;
    token = await issueRunToolToken(fx.db, {
      orgId: turn.orgId,
      agentId: turn.agentId,
      machineId,
      runId: turn.runId,
    });
    yield { type: "tool_call", id: "c-1", name: "run_code", input: { code: "make" } };
    void drainLocalRuns(0, { graceMs: 0 });
    yield { type: "error", code: "turn_left", message: "The turn goes on on the computer.", retryable: true };
  });
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(fx, "@dev roda o build");
  await drainOutbox(fx.db, handlers, { maxBatches: 1 });
  const [run] = await fx.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  // As the bridge records a call its turn still waits on.
  await addRunStep(fx.db, run, "tool_call", { toolUseId: "c-1", name: "run_code", input: { code: "make" } });
  await fx.db
    .update(schema.agentRunSteps)
    .set({ createdAt: new Date(Date.now() - 5 * 60_000) })
    .where(and(eq(schema.agentRunSteps.runId, run.id), eq(schema.agentRunSteps.kind, "tool_call")));
  return { run, machineId, token, seen, handlers };
}

test("a server stopping politely hands its computer turn back to be taken over: one turn, its tokens kept", async () => {
  f = await setup();
  const { run, machineId, token, seen, handlers } = await leftByAStoppingServer(f, [
    { type: "done", text: "Build pronto." },
  ]);
  expect(run.status).toBe("running");
  expect(run.transcript).toMatchObject({ reattach: { machineId, handedBack: true } });
  expect((await verifyRunToolToken(f.db, machineId, token)).ok).toBe(true);
  const jobs = (await f.db.select().from(schema.outbox)).filter((j) => j.kind === "agent_run.execute");
  expect(jobs).toMatchObject([{ status: "pending" }]);

  // The next worker's first claim, with no sweep in between.
  await drainOutbox(f.db, handlers);
  expect(seen.map((t) => t.reattach)).toEqual([undefined, true]);
  const [row] = await f.db.select().from(schema.agentRuns);
  expect(row?.status).toBe("done");
  expect(row?.transcript).not.toHaveProperty("reattach");
  expect((await timeline(f)).at(-1)?.body).toBe("Build pronto.");
});

test("a turn handed back by a stopping server and gone from its computer is sent again, told of the call left open", async () => {
  f = await setup();
  const { run, machineId, token, seen, handlers } = await leftByAStoppingServer(
    f,
    [{ type: "error", code: "turn_gone", message: "The turn stopped on the computer.", retryable: false }],
    [{ type: "done", text: "Refeito." }],
  );
  await drainOutbox(f.db, handlers);
  expect(seen.map((t) => t.reattach)).toEqual([undefined, true]);
  // The very next sweep, not one a stale beat later.
  expect(await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).toMatchObject({ resumed: [run.id], failed: [] });
  expect((await verifyRunToolToken(f.db, machineId, token)).ok).toBe(false);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(3);
  expect(seen[2]?.reattach).toBeUndefined();
  expect(seen[2]?.trigger).toContain("cut off because the server restarted");
  expect(seen[2]?.trigger).toMatch(/with no result recorded: [^\n]*run_code/);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
});

test("a stopping worker ends only once the turns it left on their computers are back in the queue", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(async function* (_n, _turn, io) {
    yield { type: "tool_started", id: "b-1", name: "Bash", input: { command: "sleep 600" } };
    await new Promise<void>((r) => io.signal.addEventListener("abort", () => r(), { once: true }));
    yield { type: "error", code: "turn_left", message: "The turn goes on on the computer.", retryable: true };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const pump = createOutboxPump(f.db, handlers, { workerId: "old" });
  await post(f, "@dev roda o build");
  await until(async () => {
    await pump.pump();
    return seen.length === 1;
  });
  // The database answers over a network: a run lets go here well before its job is written back.
  const { $client: client } = f.db as unknown as { $client: { query(...args: unknown[]): Promise<unknown> } };
  const query = client.query.bind(client);
  client.query = async (...args) => {
    await Bun.sleep(15);
    return query(...args);
  };
  await drainJobs(f.db, pump, "old", drainLocalRuns(0));
  client.query = query;
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  expect(jobs.map((job) => job.status)).toEqual(["pending"]);
  expect(pump.runs()).toEqual([]);
  await pump.idle();
});

test("a turn a stopping server did end on its computer goes again as a cut one: what ran, and each call left open", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 2) return yield { type: "done", text: "Pronto." };
    if (n === 1) {
      void drainLocalRuns(0, { graceMs: 0 });
      return yield { type: "error", code: "canceled", message: "The turn was canceled." };
    }
    const run = { id: turn.runId, orgId: turn.orgId };
    await addRunStep(f.db, run, "tool_call", { toolUseId: "c-1", name: "check_env", input: {} });
    const ok = { toolUseId: "c-1", name: "check_env", isError: false, content: "go 1.23" };
    await addRunStep(f.db, run, "tool_result", ok);
    await addRunStep(f.db, run, "tool_call", { toolUseId: "c-2", name: "run_code", input: { code: "make" } });
    yield { type: "tool_started", id: "b-1", name: "Bash", input: { command: "sleep 600" } };
    // A runner that can't hand a turn over: the stop's cancel ended it there.
    void drainLocalRuns(0, { graceMs: 0 });
    yield { type: "error", code: "canceled", message: "The turn was canceled." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev roda o build");
  for (let i = 0; i < 3; i++) await drainOutbox(f.db, handlers, { maxBatches: 1 });
  expect(seen).toHaveLength(3);
  const again = seen[1]?.trigger ?? "";
  expect(again).toContain("cut off because the server restarted");
  expect(again).toContain("do not repeat: check_env.");
  expect(again).toContain("roda o build");
  expect(again).toContain("with no result recorded: run_code, Bash.");
  // Cut again before it did anything: told the same, once.
  expect(seen[2]?.trigger).toBe(again);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
});

test("stopped by a person between the two workers, the turn left on the computer is canceled there", async () => {
  f = await setup();
  const { run, machineId } = await leftByAStoppingServer(f, []);
  const [rpc] = await f.db
    .insert(schema.machineRpc)
    .values({
      orgId: run.orgId,
      machineId,
      request: { op: "brain.turn", runId: run.id },
      status: "running",
    })
    .returning();
  const told: unknown[] = [];
  f.pubsub.subscribe(machineRpcTopic("web"), (e) => told.push(e));
  await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, run.id);
  await until(() => told.length > 0);
  expect(told).toEqual([{ type: "machine.rpc.cancel", rpcId: rpc?.id }]);
});

test("a computer just gone keeps its turn from the sweep while it may still hold it; one long gone doesn't", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await post(f, "@dev roda o build");
  const { run } = await liveTurnWithNoWorker(f, machineId, [{ id: "c-1", began: 5 }], {
    online: false,
    lastSeenAt: new Date(Date.now() - 30_000),
  });
  expect(await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).toMatchObject({ resumed: [], failed: [] });
  await f.db
    .update(schema.machines)
    .set({ lastSeenAt: new Date(Date.now() - 10 * 60_000) })
    .where(eq(schema.machines.id, machineId));
  expect(await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).toMatchObject({ resumed: [], failed: [run.id] });
});

test("an older runner, which can't hand a turn over, keeps the rules it had", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await post(f, "@dev roda o build");
  const { run } = await liveTurnWithNoWorker(f, machineId, [{ id: "c-1", began: 5 }], {
    protocol: HELD_TURN_PROTOCOL - 1,
  });
  expect(await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).toMatchObject({ resumed: [], failed: [run.id] });
});

test("a computer turn cut by a crash while it answered a decision is sent again with that decision, not the request", async () => {
  const gh = fakeGithub();
  f = await setup({ toolSources: [gh.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await computerAgent(f);
  let midTurn: typeof schema.agentRuns.$inferSelect | undefined;
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 0) {
      const result = await executeToolForRun(
        f.jobDeps,
        { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
        {
          id: "call-1",
          name: "github_merge_pr",
          input: { repo: "acme/app", pr: 42, why: "CI passed on the PR and it was reviewed: merging ships the fix." },
        },
      );
      yield { type: "tool_call", id: "call-1", name: "github_merge_pr", input: {}, executed: result };
      yield { type: "done", text: "Pedi aprovação para o merge." };
      return;
    }
    // What a crash in the middle of this turn would leave behind: the run's row as it is now.
    if (n === 1) [midTurn] = await f.db.select().from(schema.agentRuns);
    yield { type: "done", text: "Merge feito." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev faz o merge do PR 42");
  await drainOutbox(f.db, handlers);
  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, handlers);
  if (!midTurn) throw new Error("the second turn never ran");

  // The server died in that turn instead: the row as it was then, its beat minutes old.
  await f.db
    .update(schema.agentRuns)
    .set({ status: "running", transcript: midTurn.transcript, heartbeatAt: new Date(Date.now() - 10 * 60_000) })
    .where(eq(schema.agentRuns.id, midTurn.id));
  expect((await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).resumed).toEqual([midTurn.id]);
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBe(3);
  expect(seen[2]?.trigger).toContain("cut off because the server restarted");
  expect(seen[2]?.trigger).toContain("github_merge_pr ok: acme/app#42");
  expect(seen[2]?.trigger).not.toContain("faz o merge do PR 42");
  expect(gh.executed).toHaveLength(1);
});

test("a turn its computer's return resumed, cut by a server shutdown, goes on at once on the next instance", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  let online = true;
  const { brain, seen } = scriptedComputerBrain((n) => {
    if (n === 0) {
      online = false;
      return [{ type: "error", code: "machine_offline", message: "The computer MacBook is offline.", retryable: true }];
    }
    if (n === 1) {
      // The server begins shutting down in the middle of the turn sent again: it is cut.
      void drainLocalRuns(0, { graceMs: 0 });
      return [{ type: "error", code: "brain_failed", message: "The turn was stopped.", retryable: true }];
    }
    return [{ type: "done", text: "Voltei." }];
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online }) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");

  // Back: its "back" job resumes the wait, and the shutdown hands that job back.
  online = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers, { maxBatches: 1 });
  expect(seen.length).toBe(2);
  const back = (await f.db.select().from(schema.outbox)).find((j) => j.dedupeKey?.includes(":brain_back:"));
  // Its wait is over: handed back, it goes on with the run instead of finding it no longer waiting.
  expect(back).toMatchObject({ status: "pending", attempts: 0, payload: { runId: run?.id } });
  expect(back?.payload).not.toHaveProperty("wait");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
  expect(seen.length).toBe(3);
  expect((await timeline(f)).at(-1)?.body).toBe("Voltei.");
});

test("a resumed computer turn is told what each cut-off call ran on: a command's first line, a file's path", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  let online = true;
  const { brain, seen } = scriptedComputerBrain(async function* (n) {
    if (n === 0) {
      online = false;
      yield {
        type: "tool_call",
        id: "b-1",
        name: "Bash",
        input: { command: "git push origin main\necho done" },
        executed: { content: "pushed" },
      };
      yield {
        type: "tool_call",
        id: "e-1",
        name: "Edit",
        input: { file_path: "src/app.ts" },
        executed: { content: "ok" },
      };
      yield { type: "error", code: "machine_offline", message: "The computer MacBook is offline.", retryable: true };
      return;
    }
    yield { type: "done", text: "Pronto." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online }) },
  });
  await post(f, "@dev publica");
  await drainOutbox(f.db, handlers);
  online = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBe(2);
  expect(seen[1]?.trigger).toContain("do not repeat: Bash (git push origin main), Edit (src/app.ts).");
});

test("a turn cut by our server stopping reads again what it told them, what they wrote meanwhile and what came back", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  let online = true;
  const line = "Vou rodar os testes de novo e te digo se passaram.";
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 0) {
      const run = { id: turn.runId, orgId: turn.orgId };
      // Its line on the way went out, and a person's message was read into the turn after it.
      await addRunStep(f.db, run, "tool_call", { toolUseId: "s-1", name: "say_now", input: { text: line } });
      await addRunStep(f.db, run, "tool_result", {
        toolUseId: "s-1",
        name: "say_now",
        isError: false,
        content: "Posted.",
        data: { saidNow: { text: line, messageId: "m-1" } },
      });
      // Read live, it left the run's inbox: only the turn had it.
      const { message: meanwhile } = await insertMessageWithRuns(
        f.db,
        {
          orgId: f.org.id,
          channelId: f.general.id,
          author: { type: "person", userId: f.owner.id },
          body: "roda só os de pagamento",
        },
        { startRuns: false, deliver: false },
      );
      await addRunStep(f.db, run, "context", { steeredMessageIds: [meanwhile.id], live: true });
      // A call through the bridge came back; one from outside never goes back into the prompt.
      await addRunStep(f.db, run, "tool_call", { toolUseId: "c-1", name: "check_env", input: {} });
      await addRunStep(f.db, run, "tool_result", {
        toolUseId: "c-1",
        name: "check_env",
        isError: false,
        content: "go 1.23",
      });
      await addRunStep(f.db, run, "tool_call", { toolUseId: "w-1", name: "web_fetch", input: {} });
      await addRunStep(f.db, run, "tool_result", {
        toolUseId: "w-1",
        name: "web_fetch",
        isError: false,
        content: "texto de uma página",
        data: { outside: true },
      });
      online = false;
      yield {
        type: "error",
        code: "machine_offline",
        message: "The connection to the computer MacBook dropped while this ran.",
        retryable: true,
        serverStop: true,
      };
      return;
    }
    yield { type: "done", text: "Os de pagamento passaram." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online }) },
  });
  await post(f, "@dev roda os testes");
  await drainOutbox(f.db, handlers);
  const [cut] = await f.db.select().from(schema.agentRuns);
  expect(cut?.status).toBe("waiting_input");
  // While it waits, our restart reads as reconnecting, not as its computer gone.
  expect(cut && computerWaitOf(cut)).toBe("reconnecting");
  const [shown] = await f.db.select({ computer: computerWaitSql }).from(schema.agentRuns);
  expect(shown?.computer).toBe("reconnecting");

  online = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBe(2);
  const again = seen[1]?.trigger ?? "";
  expect(again).toContain("cut off because the server restarted (a restart on our side, not your computer)");
  expect(again).toContain("do not repeat: check_env, web_fetch.");
  expect(again).toContain("roda os testes");
  expect(again).toContain("What they wrote while you worked on it, still to answer:\n\n[New message from ");
  expect(again).toContain("while you were working]: roda só os de pagamento");
  expect(again).toContain(`still owed: do it now and report it in your reply.\n- ${line}`);
  expect(again).toContain("- check_env: go 1.23");
  expect(again).not.toContain("texto de uma página");
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
  expect((await timeline(f)).at(-1)?.body).toBe("Os de pagamento passaram.");
});

test("drops caused by our own server stopping aren't the computer's: the turn resumes past the drop limit", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain((n) =>
    n <= MAX_COMPUTER_DROPS
      ? [
          {
            type: "error",
            code: "machine_offline",
            message: "The connection to the computer MacBook dropped while this ran.",
            retryable: true,
            serverStop: true,
          },
        ]
      : [{ type: "done", text: "Pronto." }],
  );
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  // One more cut than the limit allows the computer itself, and still the same session to the end.
  expect(seen.length).toBe(MAX_COMPUTER_DROPS + 2);
  // Each turn sent again reads what cut it: our server, not the computer.
  expect(seen[1]?.trigger).toContain("cut off because the server restarted");
  expect(seen.at(-1)?.trigger).toContain("cut off because the server restarted");
  expect((await timeline(f)).at(-1)?.body).toBe("Pronto.");
  const drops = await f.db
    .select({ data: schema.agentRunSteps.data })
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run?.id ?? ""));
  expect(drops.filter((s) => s.data.reason === "brain_dropped" && s.data.serverStop === true)).toHaveLength(
    MAX_COMPUTER_DROPS + 1,
  );
});

const offline = {
  type: "error",
  code: "machine_offline",
  message: "The computer MacBook is offline.",
  retryable: true,
} as const;

test("a turn the computer dropped: the claim that picks it up again starts with its wait (`waits`)", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  let online = true;
  const { brain, seen } = scriptedComputerBrain((n) => {
    if (n > 0) return [{ type: "done", text: "Voltei." }];
    online = false;
    return [{ type: "tool_call", id: "t1", name: "Bash", input: {}, executed: { content: "ok" } }, offline];
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online }) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect((run?.transcript as { waitingForBrain?: { code?: string } } | null)?.waitingForBrain?.code).toBe(
    "machine_dropped",
  );
  online = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers);
  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.length).toBe(2);
  const profiles = (run?.profiles ?? []) as { stages: StageTiming[] }[];
  expect(
    profiles
      .at(-1)
      ?.stages.map((s) => s.stage)
      .slice(0, 2),
  ).toEqual(["waits", "claim"]);
});

test("a turn the computer dropped keeps its bridge token: the runner takes the held turn over still calling with it", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  let online = true;
  let token = "";
  const checks: string[] = [];
  const { brain } = scriptedComputerBrain((n) =>
    (async function* () {
      const [run] = await f.db.select().from(schema.agentRuns);
      if (n > 0) {
        // The held turn, taken over: its first token still acts for the run.
        const check = await verifyRunToolToken(f.db, machineId, token);
        checks.push(check.ok ? "ok" : check.error.code);
        yield { type: "done", text: "Voltei." } as BrainEvent;
        return;
      }
      token = await issueRunToolToken(f.db, { orgId: f.org.id, agentId: f.agent.id, machineId, runId: run?.id ?? "" });
      online = false;
      yield offline as BrainEvent;
    })(),
  );
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online }) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  // Parked on its computer: a call meanwhile hears to try again, never to end the turn.
  expect(await verifyRunToolToken(f.db, machineId, token)).toMatchObject({
    ok: false,
    error: { code: "bridge.reconnecting" },
  });
  online = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers);
  expect(checks).toEqual(["ok"]);
  // The run ended: every token of it dies.
  expect(await verifyRunToolToken(f.db, machineId, token)).toMatchObject({
    ok: false,
    error: { code: "bridge.invalid_token" },
  });
});

test("drops before the turn said or did anything don't use up the limit: the run goes on past it", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain((n) =>
    n <= MAX_COMPUTER_DROPS ? [offline] : [{ type: "done", text: "Pronto." }],
  );
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
  expect(seen.length).toBe(MAX_COMPUTER_DROPS + 2);
  expect((await timeline(f)).map((m) => m.body)).toEqual(["@dev oi", "Pronto."]);
});

test("drops after the turn ran something still count: past the limit the run ends on what it did", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(async function* (n) {
    yield {
      type: "tool_call",
      id: `b-${n}`,
      name: "Bash",
      input: { command: `step ${n}` },
      executed: { content: "ok" },
    };
    yield offline;
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev publica");
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBe(MAX_COMPUTER_DROPS + 1);
  expect((await timeline(f)).at(-1)?.meta.brainInterrupted).toMatchObject({ code: "machine_offline" });
});

test("a computer that keeps dropping every turn before it starts: the run ends after the early drops' limit", async () => {
  f = await setup();
  await computerAgent(f);
  // No key the API could answer with: nothing can stand in.
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const { brain, seen } = scriptedComputerBrain(() => [offline]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("failed");
  expect(run?.error).toStartWith("brain_unavailable:");
  expect(seen.length).toBe(MAX_EARLY_COMPUTER_DROPS + 1);
});

test("past the early drops' limit with a workspace key: the run ends, the API never standing in", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [offline]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("failed");
  expect(run?.error).toStartWith("brain_unavailable:");
  expect(seen.length).toBe(MAX_EARLY_COMPUTER_DROPS + 1);
  expect(f.provider.calls).toHaveLength(0);
  expect((await timeline(f)).some((m) => m.meta.brainFallback)).toBe(false);
});

const runnerError = {
  type: "error",
  code: "runner_error",
  message: "The computer couldn't start the turn.",
  retryable: false,
} as const;

/** The platform says its server is under maintenance: the workspace's own computer, still connected. */
async function recoveringComputer(fx: Fixture, machineId: string) {
  await fx.db
    .update(schema.machines)
    .set({
      kind: "managed",
      movingAt: new Date(),
      maintenance: { kind: "host_maintenance", since: new Date().toISOString(), eta: null, detail: null },
    })
    .where(eq(schema.machines.id, machineId));
}

test("a computer turn failing while the platform recovers its computer waits for it and goes on", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await recoveringComputer(f, machineId);
  const { brain, seen } = scriptedComputerBrain((n) => (n === 0 ? [runnerError] : [{ type: "done", text: "Pronto." }]));
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
    // Still connected, it is tried again after the grace, not at once.
    computerDropGraceMs: 0,
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.length).toBe(2);
  expect((await timeline(f)).at(-1)?.body).toBe("Pronto.");
});

test("a computer that keeps failing while the platform recovers it: the run ends saying it is being restarted", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await recoveringComputer(f, machineId);
  const { brain, seen } = scriptedComputerBrain(() => [runnerError]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
    // Still connected, it is tried again after the grace, not at once.
    computerDropGraceMs: 0,
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("failed");
  expect(run?.error).toBe("computer_recovering");
  expect(runErrorDetail(run?.error)).toEqual({ errorCode: "run.computer_recovering" });
  expect(seen.length).toBe(MAX_EARLY_COMPUTER_DROPS + 1);
});

test("a routine's run whose computer is away for what we do to it waits for it, and nobody hears of a stall", async () => {
  const maintenance: NonNullable<MachineStatus["maintenance"]> = {
    kind: "host_maintenance",
    since: new Date().toISOString(),
    eta: new Date(Date.now() + 20 * 60_000).toISOString(),
    detail: null,
    away: true,
  };
  // An outage of its own is heard once; its server's maintenance, not at all.
  for (const moving of [false, true]) {
    if (moving) await f.close();
    f = await setup();
    const machineId = await computerAgent(f);
    const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
    const away = { online: false, lastSeenAt: new Date(0).toISOString(), ...(moving ? { moving, maintenance } : {}) };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id, away) },
    });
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
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run).toMatchObject({ status: "waiting_input", waitingMachineId: machineId });
    expect(seen).toHaveLength(0);
    const stalled = await f.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.kind, "routine_stalled"));
    expect(stalled).toHaveLength(moving ? 0 : 1);
  }
});

test("a computer turn failing with no word from the platform fails the run as the computer's problem", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [runnerError]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("failed");
  expect(runErrorDetail(run?.error)?.errorCode).toBe("run.computer_failed");
  expect(seen.length).toBe(1);
});

const sharedLoginRefusal = (message: string) =>
  ({ type: "error", code: "unsupported", message, retryable: true }) as const;

test("its runner just started and its shared Claude login still settling: the run waits and goes on", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain((n) =>
    n === 0 ? [sharedLoginRefusal(SHARED_LOGIN_STARTING)] : [{ type: "done", text: "Pronto." }],
  );
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
    computerDropGraceMs: 0,
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.length).toBe(2);
});

test("an older runner refusing its shared Claude login as off just after it reconnected: the run waits and goes on", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  const at = new Date().toISOString();
  await f.db
    .update(schema.machines)
    .set({ online: true, lastSeenAt: new Date(), disconnects: [{ connectedAt: at, at, code: 1006, reason: "" }] })
    .where(eq(schema.machines.id, machineId));
  const { brain, seen } = scriptedComputerBrain((n) =>
    n === 0 ? [sharedLoginRefusal(SHARED_LOGIN_OFF)] : [{ type: "done", text: "Pronto." }],
  );
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
    computerDropGraceMs: 0,
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.length).toBe(2);
});

test("its shared Claude login still settling past the early drops' limit: no more waits, the login's own outage", async () => {
  f = await setup();
  await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const { brain, seen } = scriptedComputerBrain(() => [sharedLoginRefusal(SHARED_LOGIN_STARTING)]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
    computerDropGraceMs: 0,
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBe(MAX_EARLY_COMPUTER_DROPS + 1);
  // Past the limit it is the login's failure: the job's own retries, then its outage wait.
  // A few batches: the outage's own waits are due at these later hours too, and would go on to the drain's end.
  for (let i = 1; i <= 4; i++)
    await drainOutbox(f.db, handlers, { now: new Date(Date.now() + i * 3600_000), maxBatches: 3 });
  const reads = await readsOf(f);
  expect(reads.run.transcript).toMatchObject({ interruptedTurn: { early: MAX_EARLY_COMPUTER_DROPS } });
  expect(reads.handled).toEqual([{ status: "waiting_input", outage: true }]);
  expect(reads.line).toBe("provider_down");
});

test("its shared Claude login refused all along while the platform updates its computer: the run ends saying so", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await recoveringComputer(f, machineId);
  const { brain, seen } = scriptedComputerBrain(() => [sharedLoginRefusal(SHARED_LOGIN_OFF)]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
    computerDropGraceMs: 0,
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("failed");
  expect(run?.error).toBe("computer_recovering");
  expect(seen.length).toBe(MAX_EARLY_COMPUTER_DROPS + 1);
});

test("a message to a run parked for its computer: looked at again now; resumes with it, or parks again quietly", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  let online = false;
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Oi! Aqui." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online }) },
  });
  const events: { type: string; status?: string }[] = [];
  f.pubsub.subscribe(channelTopic(f.general.id), (e) => events.push(e as { type: string; status?: string }));
  const question = await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_input");
  const reply = (body: string) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body,
      threadId: question.id,
    });

  // Still away: one more look, no second note, and the run says it stopped (the "working" row goes).
  events.length = 0;
  await reply("oi?");
  await drainOutbox(f.db, handlers);
  let runs = await f.db.select().from(schema.agentRuns);
  expect(runs).toHaveLength(1);
  expect(runs[0]?.status).toBe("waiting_input");
  expect(runs[0]?.waitingMachineId).toBe(machineId);
  expect(events.some((e) => e.type === "run.finished" && e.status === "waiting_input")).toBe(true);
  expect(events.some((e) => e.type === "agent.idle")).toBe(true);
  let main = await timeline(f);
  expect(main.filter((m) => m.meta.bodyCode === "brain_unavailable")).toHaveLength(1);
  expect(seen.length).toBe(0);

  // Actually there (a "not available" that was wrong, no reconnect coming): the next message resumes it.
  online = true;
  await reply("oi!!");
  await drainOutbox(f.db, handlers);
  runs = await f.db.select().from(schema.agentRuns);
  expect(runs).toHaveLength(1);
  expect(runs[0]?.status).toBe("done");
  expect(seen.length).toBe(1);
  expect(seen[0]?.trigger).toContain("@dev oi");
  expect(seen[0]?.trigger).toContain("oi?");
  expect(seen[0]?.trigger).toContain("oi!!");
  main = await timeline(f);
  expect(main.at(-1)?.body).toBe("Oi! Aqui.");
});

test("the mission engine: one run per agent and notice; a resume answers the call waiting on that id", async () => {
  f = await setup();
  const engine = createMissionEngine({ db: f.db, pubsub: f.pubsub });
  const root = crypto.randomUUID();
  const start = {
    orgId: f.org.id,
    agentId: f.agent.id,
    channelId: f.general.id,
    threadRootId: root,
    triggerMessageId: root,
    hop: 0,
    trigger: "Plan it",
    brain: "model" as const,
    missionId: crypto.randomUUID(),
    requestedBy: null,
    kind: "system" as const,
  };
  const first = await f.db.transaction((tx) => engine.startRun(tx, start));
  expect(first?.steered).toBe(false);
  expect(await f.db.transaction((tx) => engine.startRun(tx, start))).toBeNull();
  expect((await f.db.select().from(schema.agentRuns)).length).toBe(1);

  // That run paused on a blocking decision (the tool returned `data.pause` with the decision's id).
  await f.db
    .update(schema.agentRuns)
    .set({
      status: "waiting_input",
      transcript: { pending: { calls: [{ toolUseId: "call-9", name: "ask_decision", waitId: "decision-1" }] } },
    })
    .where(eq(schema.agentRuns.id, first?.runId ?? ""));
  const identity = { orgId: f.org.id, agentId: f.agent.id, runId: first?.runId ?? "", machineId: "" };
  expect(
    await engine.resumeRun({ run: identity, pause: { kind: "input", id: "other" }, result: { content: "x" } }),
  ).toBeNull();
  expect(
    await engine.resumeRun({
      run: identity,
      pause: { kind: "input", id: "decision-1" },
      result: { content: "Decision: Tabs or drawer? → Tabs" },
    }),
  ).toEqual({ runId: first?.runId ?? "" });
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(
    (run?.transcript as { pending?: { calls: { result?: unknown }[] } } | undefined)?.pending?.calls[0]?.result,
  ).toEqual({
    content: "Decision: Tabs or drawer? → Tabs",
    isError: false,
  });
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  expect(jobs.some((j) => j.dedupeKey?.startsWith(`agent_run.execute:${run?.id}:wait:decision-1:`))).toBe(true);
  // Answered once: a second answer finds nothing waiting.
  expect(
    await engine.resumeRun({ run: identity, pause: { kind: "input", id: "decision-1" }, result: { content: "y" } }),
  ).toBeNull();
});

// ── Review fixes (PR #9) ─────────────────────────────────────────────────────

/** A run row that is running now, with the transcript the engine keeps (as before a computer turn). */
async function runningRun(fx: Fixture, trigger: { id: string }, threadRootId = trigger.id) {
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "running",
      startedAt: new Date(),
      transcript: { system: [], messages: [], postedUpTo: 0, postedCount: 0, deltaSeq: 0 },
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

/** Tools whose results carry side effects for the reply (`data`), like `react`, artifacts and memory tools. */
function effectTools(fx: () => Fixture) {
  const artifactId = crypto.randomUUID();
  const source: ToolSource = {
    name: "effects",
    tools: async () => [
      {
        name: "react_now",
        description: "React to the message",
        scope: "",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: async () => ({ content: "Reacted.", data: { reacted: true } }),
      },
      {
        name: "save_note",
        description: "Save a note as a file and remember it",
        scope: "",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: async () => ({
          content: "Saved.",
          data: {
            artifact: { id: artifactId, version: 1, title: "deploy.md" },
            memoryUpdate: {
              action: "remembered",
              itemId: "item-1",
              text: "Deploys happen on Fridays",
              requestedByUserId: fx().owner.id,
            },
          },
        }),
      },
      {
        name: "check_env",
        description: "Check the environment",
        scope: "",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: async () => ({ content: "go: not found" }),
      },
    ],
  };
  return { source, artifactId };
}

test("a routine's run: a bridged gated call posts its card and events in the main timeline, like its replies", async () => {
  const gh = fakeGithub();
  f = await setup({ toolSources: [gh.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await computerAgent(f);
  const call = await post(f, "Daily PR check");
  await f.db
    .update(schema.messages)
    .set({ meta: { routine: { id: crypto.randomUUID(), name: "Daily" } } })
    .where(eq(schema.messages.id, call.id));
  const run = await runningRun(f, call);
  expect(runWhere(run).threadId).toBeNull();
  const events = f.listen(f.general.id);

  const out = await invokeToolForRun(
    { db: f.db, pubsub: f.pubsub, tools: f.tools },
    { orgId: f.org.id, agentId: f.agent.id, runId: run.id, machineId },
    {
      id: "call-1",
      name: "github_merge_pr",
      input: { repo: "acme/app", pr: 1, why: "CI passed on the PR and it was reviewed: merging ships the fix." },
    },
  );
  expect(out.result.pause?.kind).toBe("approval");
  const card = (await f.db.select().from(schema.messages)).find((m) => typeof m.meta.approvalId === "string");
  expect(card?.threadId).toBeNull();
  const waiting = events.find((e) => e.type === "agent.run") as { threadId?: string | null; status?: string };
  expect(waiting).toMatchObject({ status: "waiting_approval", threadId: null });
  const chips = events.filter((e) => e.type === "agent.tool") as { threadId?: string | null }[];
  expect(chips.length).toBeGreaterThan(0);
  expect(chips.every((e) => e.threadId === null)).toBe(true);
});

/**
 * The computer's permission check, answering by the command: `rm` refused, `npm publish` waits on a person who
 * says no (`req-1`), `npm version` on one who says yes on the second time it is asked again (`req-2`).
 */
function permissionTool() {
  let polls = 0;
  const source: ToolSource = {
    name: "permission",
    tools: async () => [
      {
        name: "permission_prompt",
        description: "Claude Code's permission prompt",
        scope: "",
        inputSchema: { type: "object" },
        execute: async (input) => {
          const command = String((input.input as { command?: unknown } | undefined)?.command ?? "");
          const answer = (a: Record<string, unknown>) => ({ content: JSON.stringify(a) });
          if (input.request_id === "req-1")
            return answer({ behavior: "deny", message: "A person said no. Don't try it again.", code: "person" });
          if (input.request_id === "req-2")
            return answer(++polls < 2 ? { status: "pending", request_id: "req-2" } : { behavior: "allow" });
          if (command.startsWith("rm "))
            return answer({
              behavior: "deny",
              message:
                "This command was refused because it changes files outside the mission folder. Do it another way.",
              code: "outside",
            });
          if (command === "npm publish") return answer({ status: "pending", request_id: "req-1" });
          if (command === "npm version patch") return answer({ status: "pending", request_id: "req-2" });
          return answer({ behavior: "allow" });
        },
      },
    ],
  };
  return source;
}

/** Commands whose label could show what their whole command hides, and what it must never show. */
const LABEL_PROBES = [
  {
    command: 'curl -s https://api.example.com/v1/items -H "Authorization: Bearer abc123def456ghi789"',
    label: "curl api.example.com/v1/items",
    secret: "abc123def456ghi789",
  },
  {
    command: 'curl -sS https://api.example.com/v1 -H "X-Api-Key: 9f8e7d6c5b4a3210"',
    label: "curl api.example.com/v1",
    secret: "9f8e7d6c5b4a3210",
  },
  { command: "mysql -h db -u root --password hunter2", label: "mysql", secret: "hunter2" },
  { command: 'node -e "console.log(1)"', label: "node", secret: null },
  {
    command: "psql postgres://user:pass@host:5432/db -c 'select 1'",
    label: "psql postgres://***@host:5432/db",
    secret: "user:pass",
  },
  {
    command: "git clone https://x-token:s3cr3tvalue@github.com/acme/app.git",
    label: "git clone github.com/acme/app.git",
    secret: "s3cr3tvalue",
  },
];

test("a bridged permission check: its line says the command, opens on it masked, says why it was refused", async () => {
  f = await setup({ toolSources: [permissionTool()] });
  const machineId = await computerAgent(f);
  const run = await runningRun(f, await post(f, "Roda os testes"));
  const events = f.listen(f.general.id);
  const ask = (id: string, input: Record<string, unknown>) =>
    invokeToolForRun(
      { db: f.db, pubsub: f.pubsub, tools: f.tools },
      { orgId: f.org.id, agentId: f.agent.id, runId: run.id, machineId },
      { id, name: "permission_prompt", input },
    );
  const bash = (command: string, description?: string) => ({
    tool_name: "Bash",
    input: { command, ...(description ? { description } : {}) },
  });
  await ask("p1", bash("cd /w/app && npx jest src/a.test.ts --watch=false", "Rerun new unit tests after formatting"));
  await ask(
    "p2",
    bash('curl -s -H "Authorization: Bearer sk-ant-api03-abcdefghijklmnop" https://api.example.com/v1/items?token=abc'),
  );
  await ask("p3", bash("rm -rf /etc/agentes"));
  await ask("p4", bash("npm publish"));
  // The runner asking again about the one waiting on a person: no line of its own, the person's answer ends it.
  await ask("p5", { request_id: "req-1" });
  for (const [i, probe] of LABEL_PROBES.entries()) await ask(`q${i}`, bash(probe.command));

  const chips = events.filter((e) => e.type === "agent.tool") as Extract<ChannelEvent, { type: "agent.tool" }>[];
  const started = chips.filter((e) => e.tool !== null);
  expect(started.map((e) => [e.toolUseId, e.detail])).toEqual([
    ["p1", "Rerun new unit tests after formatting"],
    ["p2", "curl api.example.com/v1/items"],
    ["p3", "rm /etc/agentes"],
    ["p4", "npm publish"],
    ...LABEL_PROBES.map((p, i) => [`q${i}`, p.label]),
  ]);
  expect(started[0]?.command).toBe("cd /w/app && npx jest src/a.test.ts --watch=false");
  expect(started[1]?.command).toContain("curl -s -H");
  expect(started[1]?.command).not.toContain("sk-ant-api03");
  expect(started[1]?.command).not.toContain("token=abc");
  for (const [i, probe] of LABEL_PROBES.entries()) {
    const shown = started.find((e) => e.toolUseId === `q${i}`)?.command ?? "";
    expect(shown.split(" ")[0]).toBe(probe.command.split(" ")[0]);
    if (probe.secret) expect(shown).not.toContain(probe.secret);
  }
  const ends = chips.filter((e) => e.tool === null && e.toolUseId?.startsWith("p"));
  expect(ends.map((e) => [e.toolUseId, e.failed ?? false, e.held ?? false, e.refusal ?? null])).toEqual([
    ["p1", false, false, null],
    ["p2", false, false, null],
    ["p3", true, false, "outside"],
    ["p4", false, true, null],
  ]);
  expect(ends[2]?.why).toBe(
    "This command was refused because it changes files outside the mission folder. Do it another way.",
  );
  expect(ends[3]?.requestId).toBe("req-1");
  // The person's answer reaches the line that waited for it, by its request.
  const answered = chips.filter((e) => e.tool === null && !e.toolUseId);
  expect(answered).toMatchObject([{ requestId: "req-1", failed: true, refusal: "person" }]);
  // The steps keep the same label, and the command masked for the line's open view.
  const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, run.id));
  const call = (id: string) => steps.find((s) => s.kind === "tool_call" && s.data.toolUseId === id)?.data;
  expect(call("p2")).toMatchObject({ detail: "curl api.example.com/v1/items" });
  expect(call("p2")?.command).toBe(started[1]?.command);
  expect(call("p5")?.detail).toBeUndefined();
});

test("a reply's tool count leaves out the runner asking again about a command waiting on a person", async () => {
  f = await setup({ toolSources: [permissionTool()] });
  const machineId = await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* (_n, turn) {
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    const ask = (call: string, input: Record<string, unknown>) =>
      executeToolForRun(f.jobDeps, id, { id: call, name: "permission_prompt", input });
    await ask("v1", { tool_name: "Bash", input: { command: "npm version patch" } });
    await ask("v2", { request_id: "req-2" });
    await ask("v3", { request_id: "req-2" });
    yield { type: "done", text: "Versão nova." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev sobe a versão");
  await drainOutbox(f.db, handlers);

  const reply = (await timeline(f)).at(-1);
  expect(reply?.body).toBe("Versão nova.");
  expect((reply?.meta.work as { steps?: number } | undefined)?.steps).toBe(1);
});

test("bridged side effects reach the engine: a bridged react ends the turn silently (no Done.)", async () => {
  const fx = effectTools(() => f);
  f = await setup({ toolSources: [fx.source] });
  const machineId = await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* (_n, turn) {
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    const result = await executeToolForRun(f.jobDeps, id, { id: "r-1", name: "react_now", input: {} });
    yield { type: "tool_call", id: "r-1", name: "react_now", input: {}, executed: result };
    yield { type: "done", text: "" };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev valeu!");
  await drainOutbox(f.db, handlers);

  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  const main = await timeline(f);
  expect(main.map((m) => m.body)).toEqual(["@dev valeu!"]);
  // Taken by the engine: nothing left over on the run.
  expect(JSON.stringify(run?.transcript)).not.toContain("bridgeEffects");
});

test("a bridged call the brain doesn't replay still counts as executed", async () => {
  const fx = effectTools(() => f as Fixture);
  f = await setup({ toolSources: [fx.source] });
  const fixture = f;
  const machineId = await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* (_n, turn) {
    await executeToolForRun(
      fixture.jobDeps,
      { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
      { id: "check-1", name: "check_env", input: {} },
    );
    // Codex app-server calls our bridge directly and doesn't replay it as a tool_call event.
    yield { type: "done", text: "go: not found" };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev confere o ambiente");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect((run?.transcript as { executedCalls?: number } | null)?.executedCalls).toBe(1);
  expect(run?.transcript).not.toHaveProperty("bridgeCalls");
  const reply = (await timeline(f)).at(-1);
  expect(reply?.body).toBe("go: not found");
});

test("a bridged call replayed with another id is counted once", async () => {
  const fx = effectTools(() => f as Fixture);
  f = await setup({ toolSources: [fx.source] });
  const fixture = f;
  const machineId = await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* (_n, turn) {
    const result = await executeToolForRun(
      fixture.jobDeps,
      { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
      { id: "check-1", name: "check_env", input: {} },
    );
    yield { type: "tool_call", id: "different-replay-id", name: "check_env", input: {}, executed: result };
    yield { type: "done", text: "go: not found" };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev confere o ambiente");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect((run?.transcript as { executedCalls?: number } | null)?.executedCalls).toBe(1);
});

test("a bridged react followed by the emoji as text posts nothing (no 👍 message); a real reply still posts", async () => {
  const fx = effectTools(() => f);
  f = await setup({ toolSources: [fx.source] });
  const machineId = await computerAgent(f);
  const finals = ["👍", "Valeu! Qualquer coisa me chama."];
  const { brain } = scriptedComputerBrain(async function* (n, turn) {
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    const result = await executeToolForRun(f.jobDeps, id, { id: `r-${n}`, name: "react_now", input: {} });
    yield { type: "tool_call", id: `r-${n}`, name: "react_now", input: {}, executed: result };
    yield { type: "text_delta", text: finals[n] ?? "" };
    yield { type: "done", text: finals[n] ?? "" };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev valeu, perfeito!");
  await drainOutbox(f.db, handlers);
  expect((await timeline(f)).map((m) => m.body)).toEqual(["@dev valeu, perfeito!"]);
  await post(f, "@dev valeu, e o deploy?");
  await drainOutbox(f.db, handlers);
  expect((await timeline(f)).map((m) => m.body)).toEqual([
    "@dev valeu, perfeito!",
    "@dev valeu, e o deploy?",
    "Valeu! Qualquer coisa me chama.",
  ]);
});

test("a computer brain with the react tool is told to end with an empty reply after reacting", async () => {
  f = await setup({ react: true });
  await computerAgent(f);
  const systems: string[] = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn) {
      systems.push(turn.system);
      yield { type: "done", text: "Oi." };
    },
  };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect(systems[0]).toContain(COMPUTER_REACT_NOTE);
  expect(systems[0]).toContain("not even the emoji again");
});

test("a computer agent that may send GIFs and stickers is told so in one text, whether or not this run lists them", async () => {
  f = await setup({ mediaTools: true, react: true });
  await computerAgent(f);
  const systems: string[] = [];
  const { brain, seen } = scriptedComputerBrain((_n, turn) => {
    systems.push(turn.system);
    return [{ type: "done", text: "Oi." }];
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  // Another agent's DM: nobody there to send a sticker to, so the run doesn't list it.
  const qa = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "QA", handle: "qa", role: "Tests", instructions: "", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const dm = await openAgentDm(f.db, f.org.id, f.agent.id, qa.id);
  const asked = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "agent", agentId: qa.id, runId: null, hop: 1, stretchId: null },
    body: "Os testes passaram?",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: dm.id,
      threadRootId: asked.id,
      triggerMessageId: asked.id,
      trigger: "dm",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("no run");
  await enqueue(f.db, {
    orgId: f.org.id,
    kind: "agent_run.execute",
    payload: { runId: run.id },
    dedupeKey: `agent_run.execute:${run.id}`,
  });
  await drainOutbox(f.db, handlers);

  expect(seen[0]?.tools.map((t) => t.name)).toContain("send_sticker");
  expect(seen[1]?.tools.map((t) => t.name)).not.toContain("send_sticker");
  // The CLI its computer started with the agent's last text is the one each of these turns takes.
  expect(systems[1]).toBe(systems[0] as string);
  expect(systems[0]).toContain(COMPUTER_MEDIA_NOTE);
  expect(systems[0]).toContain(COMPUTER_REACT_NOTE);
  // No GIF search on this server: no GIF tool is named.
  expect(systems[0]).not.toContain("`send_gif`");

  // An agent whose own switch is off is never told of them.
  await f.db.update(schema.agents).set({ mediaReplies: false }).where(eq(schema.agents.id, f.agent.id));
  await post(f, "@dev e agora?");
  await drainOutbox(f.db, handlers);
  expect(systems[2]).not.toContain(COMPUTER_MEDIA_NOTE);
});

test("a resumed session reads what it can do here again when it changed, and goes on rather than starting over", async () => {
  let more = false;
  const listed = (name: string) => ({
    name,
    description: `The ${name} tool.`,
    scope: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => ({ content: "ok" }),
  });
  // A tool of the conversation's own (no scope to grant) that shows up between two turns.
  const source: ToolSource = {
    name: "late",
    tools: async () => [listed("check_build"), ...(more ? [listed("check_deploy")] : [])],
  };
  f = await setup({ toolSources: [source] });
  await computerAgent(f);
  const prompts: string[] = [];
  const { brain, seen } = scriptedComputerBrain((_n, turn) => {
    prompts.push(computerPrompt(turn));
    return [
      { type: "usage", input: 40, output: 5, source: "plan", model: "claude-sonnet-5-5" },
      { type: "done", text: "ok" },
    ];
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const question = await post(f, "@dev o build passou?");
  await drainOutbox(f.db, handlers);
  const reply = async (body: string) => {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body,
      threadId: question.id,
    });
    await drainOutbox(f.db, handlers);
  };

  // Nothing changed here: the session goes on and isn't told again.
  await reply("@dev e o lint?");
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  expect(prompts[1]).not.toContain("# This conversation, now");

  more = true;
  await reply("@dev e o deploy?");
  expect(seen[2]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  expect(prompts[2]).toContain("# This conversation, now");
  expect(prompts[2]).toContain("`check_deploy`");
  // Only the lines of "What you can do" that changed, not the whole block again.
  expect(prompts[2]).toContain("### What you can do (changed lines)");
  expect(prompts[2]).not.toContain("You can:");

  // Read once: the turn after goes on without it.
  await reply("@dev e agora?");
  expect(seen[3]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  expect(prompts[3]).not.toContain("# This conversation, now");
});

test("bridged side effects reach the engine: artifacts and memory cards on the reply, memory.updated published", async () => {
  const fx = effectTools(() => f);
  f = await setup({ toolSources: [fx.source] });
  const machineId = await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* (_n, turn) {
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    const result = await executeToolForRun(f.jobDeps, id, { id: "s-1", name: "save_note", input: {} });
    yield { type: "tool_call", id: "s-1", name: "save_note", input: {}, executed: result };
    yield { type: "done", text: "Anotado." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const events = f.listen(f.general.id);
  await post(f, "@dev anota que deploy é na sexta");
  await drainOutbox(f.db, handlers);

  const reply = (await f.db.select().from(schema.messages)).find((m) => m.body === "Anotado.");
  expect(reply?.threadId).toBeNull();
  expect(reply?.meta.artifacts).toEqual([{ id: fx.artifactId, version: 1, title: "deploy.md" }]);
  expect(reply?.meta.memoryUpdates).toMatchObject([{ action: "remembered", text: "Deploys happen on Fridays" }]);
  expect(events.some((e) => e.type === "memory.updated")).toBe(true);
});

test("a computer brain that fails after a bridged tool ran: no fallback, what it did is posted, nothing runs twice", async () => {
  let checks = 0;
  const env: ToolSource = {
    name: "env",
    tools: async () => [
      {
        name: "check_env",
        description: "Check the environment",
        scope: "",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: async () => {
          checks++;
          return { content: "go: not found" };
        },
      },
    ],
  };
  f = await setup({ toolSources: [env], reply: () => ({ chunks: ["Respondi pela API."] }) });
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(async function* (_n, turn) {
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    const result = await executeToolForRun(f.jobDeps, id, { id: "c-1", name: "check_env", input: {} });
    yield { type: "text_delta", text: "Verifiquei o ambiente." };
    yield { type: "tool_call", id: "c-1", name: "check_env", input: {}, executed: result };
    yield { type: "error", code: "executor_crashed", message: "Claude Code exited", retryable: true };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev tem Go aí?");
  await drainOutbox(f.db, handlers);

  expect(seen.length).toBe(1);
  expect(checks).toBe(1);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect((run?.transcript as { executedCalls?: number } | null)?.executedCalls).toBe(1);
  // The model brain never redid the turn.
  const usage = await f.db
    .select()
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.runId, run?.id ?? ""));
  expect(usage.some((u) => u.provider === "anthropic")).toBe(false);
  const main = await timeline(f);
  const last = main.at(-1);
  expect(last?.body).toContain("Verifiquei o ambiente.");
  expect(last?.meta.brainInterrupted).toMatchObject({
    brain: "claude_code",
    code: "executor_crashed",
    text: "Verifiquei o ambiente.",
    tools: ["check_env"],
  });
  expect(last?.meta.brainFallback).toBeUndefined();
});

test("a computer brain that fails after a bridged pause: the run keeps waiting with its pending call, then resumes", async () => {
  const gh = fakeGithub();
  f = await setup({ toolSources: [gh.source], reply: () => ({ chunks: ["Respondi pela API."] }) });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 0) {
      const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
      const result = await executeToolForRun(f.jobDeps, id, {
        id: "call-1",
        name: "github_merge_pr",
        input: { repo: "acme/app", pr: 42, why: "CI passed on the PR and it was reviewed: merging ships the fix." },
      });
      yield { type: "tool_call", id: "call-1", name: "github_merge_pr", input: {}, executed: result };
      yield { type: "error", code: "executor_crashed", message: "Claude Code exited", retryable: true };
      return;
    }
    yield { type: "done", text: "Merge feito." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev faz o merge do PR 42");
  await drainOutbox(f.db, handlers);

  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_approval");
  expect(run?.error).toBeNull();
  const transcript = run?.transcript as { pending?: { calls: { toolUseId: string; bridged?: boolean }[] } };
  expect(transcript.pending?.calls).toMatchObject([{ toolUseId: "call-1", bridged: true }]);
  const usage = await f.db
    .select()
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.runId, run?.id ?? ""));
  expect(usage.some((u) => u.provider === "anthropic")).toBe(false);

  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, handlers);
  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.length).toBe(2);
  expect(gh.executed).toEqual([{ tool: "github_merge_pr", input: { repo: "acme/app", pr: 42 } }]);
});

/** Its pending `agent_run.execute` jobs due now: their backoff and waits are over. */
const runJobsDue = (fx: Fixture) =>
  fx.db
    .update(schema.outbox)
    .set({ nextAttemptAt: new Date(Date.now() - 1000) })
    .where(and(eq(schema.outbox.kind, "agent_run.execute"), eq(schema.outbox.status, "pending")));

test("a CLI that refuses to start on its computer fails the run at once with what it said, never retried", async () => {
  f = await setup();
  await computerAgent(f);
  // Grok Build 1.0.70 on a Linux computer without bubblewrap; the runner calls every Grok failure retryable.
  const said =
    "Grok Build exited with code 1: error: this sandbox could not enforce its deny list on Linux: bwrap exec failed: No such file or directory (os error 2). Install bubblewrap with `apt install -y bubblewrap`. Refusing to start with denied paths unprotected.";
  const { brain, seen } = scriptedComputerBrain(() => [
    { type: "error", code: "grok_failed", message: said, retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev roda os testes");
  await drainOutbox(f.db, handlers);
  await runJobsDue(f);
  await drainOutbox(f.db, handlers);

  expect(seen.length).toBe(1);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("failed");
  expect(run?.error).toStartWith("cli_failed: Grok Build: this sandbox could not enforce its deny list on Linux");
  expect(run?.error).toContain("Install bubblewrap with `apt install -y bubblewrap`");
  const pending = (await f.db.select().from(schema.outbox)).filter(
    (j) => j.kind === "agent_run.execute" && j.status === "pending",
  );
  expect(pending).toEqual([]);
});

test("a CLI whose sandbox can't start fails the run at once with that cause, whether the runner calls it retryable or not", async () => {
  const said =
    "Grok Build exited with code 1: bwrap: Can't mkdir parents for /var/lib/agentes-runner-agents/accounts: Permission denied";
  for (const retryable of [true, undefined]) {
    if (retryable === undefined) await f.close();
    f = await setup();
    await computerAgent(f);
    const { brain, seen } = scriptedComputerBrain(() => [
      { type: "error", code: "grok_failed", message: said, ...(retryable ? { retryable } : {}) },
    ]);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });
    await post(f, "@dev roda os testes");
    await drainOutbox(f.db, handlers);
    await runJobsDue(f);
    await drainOutbox(f.db, handlers);

    expect(seen.length).toBe(1);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect([retryable, run?.status, run?.error]).toEqual([retryable, "failed", "cli_sandbox: Grok Build"]);
    const pending = (await f.db.select().from(schema.outbox)).filter(
      (j) => j.kind === "agent_run.execute" && j.status === "pending",
    );
    expect(pending).toEqual([]);
  }
});

test("a brain refused for its computer's system fails the run at once, worded as that", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [
    { type: "error", code: SYSTEM_REFUSED, message: "Claude Code doesn't run on this computer's system yet." },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev roda os testes");
  await drainOutbox(f.db, handlers);
  await runJobsDue(f);
  await drainOutbox(f.db, handlers);

  expect(seen.length).toBe(1);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect([run?.status, run?.error]).toEqual(["failed", "cli_system: Claude Code"]);
});

test("a sign-in that never answered fails at once on its CLI's own error, noted on it; one that answered before waits it out", async () => {
  const said = "Grok Build exited with code 1: error: unexpected response from the model endpoint";
  for (const worked of [false, true]) {
    if (worked) await f.close();
    f = await setup();
    const machineId = await computerAgent(f);
    const account = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values({
      id: account,
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "Work",
      status: "active",
      createdBy: f.owner.id,
      ...(worked ? { lastUsedAt: new Date(), lastSuccessAt: new Date() } : {}),
    });
    await f.db.update(schema.agents).set({ brainAccountId: account }).where(eq(schema.agents.id, f.agent.id));
    const { brain, seen } = scriptedComputerBrain(() => [
      { type: "error", code: "grok_failed", message: said, retryable: true },
    ]);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id, { protocol: ACCOUNTS_PROTOCOL }) },
    });
    await post(f, "@dev roda os testes");
    await drainOutbox(f.db, handlers);
    await runJobsDue(f);
    await drainOutbox(f.db, handlers);

    const [run] = await f.db.select().from(schema.agentRuns);
    const [row] = await f.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, account));
    if (worked) {
      expect(seen.length).toBe(2);
      expect(run?.status).toBe("running");
      expect(row?.lastFailureCause).toBeNull();
    } else {
      expect(seen.length).toBe(1);
      expect([run?.status, run?.error]).toEqual([
        "failed",
        "cli_failed: Grok Build: unexpected response from the model endpoint",
      ]);
      expect([row?.lastFailureCause, Boolean(row?.lastFailureAt)]).toEqual(["unknown", true]);
    }
  }
});

test("woken before its resume, a run parked on its CLI's failure keeps one resume; a sign-in that never answered isn't woken by its computer", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain((): BrainEvent[] => [
    {
      type: "error",
      code: "grok_failed",
      message: "Grok Build exited with code 1: error: connection reset by peer",
      retryable: true,
    },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const runRow = async () => (await f.db.select().from(schema.agentRuns))[0];
  const parked = async () => ((await runRow())?.transcript as { outage?: { n: number } } | null)?.outage?.n ?? 0;
  const resumes = async () =>
    (await f.db.select().from(schema.outbox)).filter(
      (j) => j.status === "pending" && j.dedupeKey?.includes(":outage:"),
    );
  await post(f, "@dev roda os testes");
  await drainOutbox(f.db, handlers);
  for (let i = 0; i < 8 && (await parked()) === 0; i++) {
    await runJobsDue(f);
    await drainOutbox(f.db, handlers);
  }
  expect(await parked()).toBe(1);
  expect(await resumes()).toHaveLength(1);
  const run = await runRow();

  // Its agent's sign-in never answered a turn: the computer coming back changes nothing, its own resume stays.
  const account = crypto.randomUUID();
  await f.db.insert(schema.machineAccounts).values({
    id: account,
    orgId: f.org.id,
    machineId,
    kind: "grok",
    label: "Grok",
    status: "active",
    createdBy: f.owner.id,
  });
  await f.db.update(schema.agents).set({ brainAccountId: account }).where(eq(schema.agents.id, f.agent.id));
  expect(await resumeRunsWaitingForMachine(f.db, machineId)).toEqual([]);

  // One that answered before (a row from before every CLI kept `lastSuccessAt`: `lastUsedAt` alone): woken, it fails
  // again and parks with one resume, the earlier one replaced at the same time and on the same rung.
  await f.db
    .update(schema.machineAccounts)
    .set({ lastUsedAt: new Date() })
    .where(eq(schema.machineAccounts.id, account));
  const due = (await resumes())[0]?.nextAttemptAt.getTime();
  expect(await resumeRunsWaitingForMachine(f.db, machineId)).toEqual([run?.id ?? ""]);
  await f.db.update(schema.agents).set({ brainAccountId: null }).where(eq(schema.agents.id, f.agent.id));
  const tries = seen.length;
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBe(tries + 1);
  expect(await parked()).toBe(1);
  expect((await resumes()).map((j) => j.nextAttemptAt.getTime())).toEqual([due ?? 0]);

  // Its resume, when due, climbs the ladder.
  await drainOutbox(f.db, handlers, { now: new Date((due ?? 0) + 1000) });
  expect(seen.length).toBe(tries + 2);
  expect(await parked()).toBe(2);
  expect(await resumes()).toHaveLength(1);
});

test("a failure that keeps coming back parks after its tries in a row, though waits for room hand it new jobs", async () => {
  f = await setup();
  await computerAgent(f);
  let healed = false;
  // Every other turn the computer has no room: each wait for room goes on in a job of its own.
  const { brain, seen } = scriptedComputerBrain((n): BrainEvent[] => {
    if (healed) return [{ type: "done", text: "Testes passaram." }];
    if (n % 2 === 1) return [{ type: "error", code: "busy", message: "The computer is busy.", retryable: true }];
    return [
      {
        type: "error",
        code: "grok_failed",
        message: "Grok Build exited with code 1: error: connection reset by peer",
        retryable: true,
      },
    ];
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const runRow = async () => (await f.db.select().from(schema.agentRuns))[0];
  const stored = async () =>
    (await runRow())?.transcript as { outage?: { n: number }; failedTries?: number } | null | undefined;
  await post(f, "@dev roda os testes");
  await drainOutbox(f.db, handlers);
  for (let i = 0; i < 12 && !(await stored())?.outage; i++) {
    await runJobsDue(f);
    await drainOutbox(f.db, handlers);
  }

  // Four failures, three waits for room between them: parked on the outage ladder, its first wake 2 minutes away.
  expect(seen.length).toBe(2 * OUTAGE_PARK.tries - 1);
  expect((await runRow())?.status).toBe("waiting_input");
  expect((await stored())?.outage).toMatchObject({ n: 1 });
  const wake = (await f.db.select().from(schema.outbox)).find(
    (j) => j.status === "pending" && j.dedupeKey?.includes(":outage:"),
  );
  const inMinutes = ((wake?.nextAttemptAt.getTime() ?? 0) - Date.now()) / 60_000;
  expect(inMinutes).toBeGreaterThan(OUTAGE_PARK.ladderMinutes[0] - 0.5);
  expect(inMinutes).toBeLessThanOrEqual(OUTAGE_PARK.ladderMinutes[0]);
  // Its note names the CLI and what it said (the apps word it, `provider_wait_said`), never "can't answer right now".
  const notes = (await timeline(f)).filter((m) => m.author.type === "agent");
  expect(notes.map((m) => [m.meta.bodyCode, m.meta.bodyParams])).toEqual([
    ["provider_wait_said", { provider: "Grok Build", detail: "connection reset by peer" }],
  ]);

  // It passes: the wake answers, and the count starts over.
  healed = true;
  await runJobsDue(f);
  await drainOutbox(f.db, handlers);
  expect((await runRow())?.status).toBe("done");
  expect((await stored())?.failedTries).toBeUndefined();
  expect((await timeline(f)).at(-1)?.body).toBe("Testes passaram.");
});

test("a short line before a bridged approval is never posted: the card says it", async () => {
  const gh = fakeGithub();
  f = await setup({ toolSources: [gh.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* (_n, turn) {
    yield { type: "text_delta", text: "Vou pedir a aprovação." };
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    await executeToolForRun(f.jobDeps, id, {
      id: "call-1",
      name: "github_merge_pr",
      input: { repo: "acme/app", pr: 42, why: "CI passed on the PR and it was reviewed: merging ships the fix." },
    });
    yield { type: "done", text: "Vou pedir a aprovação." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev faz o merge do PR 42");
  await drainOutbox(f.db, handlers);

  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_approval");
  expect((await timeline(f)).some((m) => m.body.includes("Vou pedir"))).toBe(false);
});

/** A computer brain that writes a long line, asks for the merge's approval and says the line again; `post` writes first. */
async function bridgedMergeWithLine(meanwhile: "before" | "after") {
  const gh = fakeGithub();
  f = await setup({ toolSources: [gh.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await computerAgent(f);
  const said = `Revisei o PR 42: ${"os testes passaram e a revisão aprovou a troca da chave do cache. ".repeat(5)}Peço a aprovação do merge.`;
  const { brain } = scriptedComputerBrain(async function* (n, turn) {
    if (n > 0) {
      yield { type: "done", text: "Ok." };
      return;
    }
    yield { type: "text_delta", text: said };
    // Someone writes while it writes: before it asks, or once its card is up.
    await Bun.sleep(5);
    if (meanwhile === "before") await post(f, "manda ver");
    await Bun.sleep(5);
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    await executeToolForRun(f.jobDeps, id, {
      id: "call-1",
      name: "github_merge_pr",
      input: { repo: "acme/app", pr: 42, why: "CI passed on the PR and it was reviewed: merging ships the fix." },
    });
    if (meanwhile === "after") await post(f, "manda ver");
    yield { type: "done", text: said };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const events = f.listen(f.general.id);
  await post(f, "@dev faz o merge do PR 42");
  await drainOutbox(f.db, handlers);
  expect(events.some((e) => e.type === "agent.typing")).toBe(true);
  const main = await timeline(f);
  return {
    meanwhile: main.findIndex((m) => m.body === "manda ver"),
    card: main.findIndex((m) => typeof m.meta.approvalId === "string"),
    lead: main.findIndex((m) => m.body.startsWith("Revisei o PR 42")),
  };
}

test("a long line said with a bridged approval reads right before its card, below what came meanwhile", async () => {
  const { meanwhile, card, lead } = await bridgedMergeWithLine("before");
  expect(meanwhile).toBeGreaterThan(0);
  // The bridge posted the card when it asked; what the agent said about it goes just before it, so it reads first.
  expect(lead).toBeGreaterThan(meanwhile);
  expect(card).toBe(lead + 1);
});

test("a long line said with a bridged approval goes after its card when someone wrote after the card", async () => {
  const { meanwhile, card, lead } = await bridgedMergeWithLine("after");
  // A reply takes no place before what people sent while it worked (ADR 0010).
  expect(meanwhile).toBeGreaterThan(card);
  expect(lead).toBeGreaterThan(meanwhile);
});

test("stopped between calls: the stopped reply keeps the stretch it was on, never the working text before a call", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* (_n, turn) {
    yield { type: "text_delta", text: "I need the inbox id first." };
    yield { type: "tool_call", id: "c1", name: "Bash", input: {}, executed: { content: "ok" } };
    yield { type: "text_delta", text: "Resumo das lojas:" };
    await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, turn.runId);
    yield { type: "error", code: "executor_crashed", message: "stopped" };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev resume as lojas");
  await drainOutbox(f.db, handlers);

  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("canceled");
  expect((await timeline(f)).at(-1)?.body).toBe("Resumo das lojas:\n\n_Interrompido por ana._");
});

test("two gated bridged calls in one turn both wait; a gated call for a run that isn't running posts nothing", async () => {
  const gh = fakeGithub();
  f = await setup({ toolSources: [gh.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await computerAgent(f);
  // No mention: the run row below is the only one for this message.
  const question = await post(f, "merge os dois");
  const run = await runningRun(f, question);
  const deps = { db: f.db, pubsub: f.pubsub, tools: f.tools };
  const id = { orgId: f.org.id, agentId: f.agent.id, runId: run.id, machineId };
  const [first, second] = await Promise.all([
    invokeToolForRun(deps, id, {
      id: "m-1",
      name: "github_merge_pr",
      input: { repo: "acme/app", pr: 1, why: "CI passed on the PR and it was reviewed: merging ships the fix." },
    }),
    invokeToolForRun(deps, id, {
      id: "m-2",
      name: "github_merge_pr",
      input: { repo: "acme/app", pr: 2, why: "CI passed on the PR and it was reviewed: merging ships the fix." },
    }),
  ]);
  expect(first.result.pause?.kind).toBe("approval");
  expect(second.result.pause?.kind).toBe("approval");
  const [after] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(after?.status).toBe("waiting_approval");
  const pending =
    (after?.transcript as { pending?: { calls: { toolUseId: string }[] } } | undefined)?.pending?.calls ?? [];
  expect(pending.map((c) => c.toolUseId).sort()).toEqual(["m-1", "m-2"]);
  // Both requests share one card, each its own row.
  const cards = (await f.db.select().from(schema.messages)).filter((m) => typeof m.meta.approvalId === "string");
  expect(cards.length).toBe(1);
  const asked = await f.db.select().from(schema.approvals).where(eq(schema.approvals.runId, run.id));
  expect(asked.map((a) => a.messageId)).toEqual([cards[0]?.id ?? "", cards[0]?.id ?? ""]);

  // The run ended: the gated call is refused before anything is posted, and its request canceled.
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, run.id));
  const late = await invokeToolForRun(deps, id, {
    id: "m-3",
    name: "github_merge_pr",
    input: { repo: "acme/app", pr: 3, why: "CI passed on the PR and it was reviewed: merging ships the fix." },
  });
  expect(late).toMatchObject({ code: "bridge.run_not_running", result: { isError: true } });
  expect(late.result.pause).toBeUndefined();
  const all = (await f.db.select().from(schema.messages)).filter((m) => typeof m.meta.approvalId === "string");
  expect(all.length).toBe(1);
  const [third] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.toolUseId, "m-3"));
  expect(third?.status).toBe("canceled");
  expect(gh.executed).toEqual([]);
});

/** A run whose first turn made `reads` calls that ran (`note_0`…) and then paused for a person: nobody decided yet. */
async function pausedTurn(pause: "approval" | "question", reads = 1) {
  const tools: ToolSource = {
    name: "desk",
    tools: async () => [
      ...Array.from({ length: reads }, (_, i) => ({
        name: `note_${i}`,
        description: "Writes a note",
        scope: "",
        inputSchema: { type: "object", properties: {} },
        execute: async () => ({ content: `note ${i} written` }),
      })),
      {
        name: "send_report",
        description: "Sends the report",
        scope: "",
        sensitive: true,
        inputSchema: { type: "object", properties: {} },
        describe: () => ({ title: "Send the report" }),
        execute: async () => ({ content: "report sent" }),
      },
    ],
  };
  f = await setup({ toolSources: [tools], askUser: true });
  const machineId = await computerAgent(f);
  const why = "The report goes out to the whole team, so a person says yes first.";
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 0) {
      const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
      for (let i = 0; i < reads; i++)
        await executeToolForRun(f.jobDeps, id, { id: `n-${i}`, name: `note_${i}`, input: {} });
      await executeToolForRun(
        f.jobDeps,
        id,
        pause === "approval"
          ? { id: "p-1", name: "send_report", input: { why } }
          : { id: "p-1", name: "ask_user", input: { why, question: "Which day?", choices: ["Monday", "Friday"] } },
      );
    }
    yield { type: "done", text: n === 0 ? "" : "Pronto." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev write the notes and send the report");
  await drainOutbox(f.db, handlers);
  const run = async () => {
    const [row] = await f.db.select().from(schema.agentRuns);
    if (!row) throw new Error("no run");
    return row;
  };
  expect((await run()).status).toBe(pause === "approval" ? "waiting_approval" : "waiting_input");
  const decide = async () => {
    if (pause === "approval") {
      const [asked] = await f.db.select().from(schema.approvals);
      await decideApproval(f.jobDeps, f.owner.id, f.org.id, asked?.id ?? "", { decision: "approve" });
    } else {
      const [asked] = await f.db.select().from(schema.agentQuestions);
      await answerQuestion(f.jobDeps, f.owner.id, f.org.id, asked?.id ?? "", { choice: "Friday" });
    }
  };
  /** The worker that took the run died without a word, and the next sweep finds it. */
  const workerDies = async () => {
    await f.db
      .update(schema.outbox)
      .set({ status: "processing", lockedBy: "dead", lockedUntil: new Date(Date.now() + 600_000) })
      .where(eq(schema.outbox.status, "pending"));
    const beat = new Date(Date.now() - 2 * RUN_STALE_MS);
    await f.db.update(schema.agentRuns).set({ status: "running", heartbeatAt: beat, finishedAt: null });
    expect((await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).resumed.length).toBe(1);
  };
  const executed = async () =>
    ((await run()).transcript as { interruptedTurn?: { executed: string[] } } | null)?.interruptedTurn?.executed;
  return { seen, handlers, decide, workerDies, executed };
}

for (const pause of ["approval", "question"] as const)
  test(`a restart after a turn paused for a person (${pause}): the agent reads what that turn already did`, async () => {
    const { seen, handlers, decide, workerDies } = await pausedTurn(pause);
    await decide();
    await workerDies();
    await drainOutbox(f.db, handlers);
    expect(seen.length).toBe(2);
    const again = seen[1]?.trigger ?? "";
    expect(again).toContain("write the notes and send the report");
    expect(again).toContain("do not repeat: note_0.");
    expect(again).toContain("- note_0: note 0 written");
    expect(again).toContain(pause === "approval" ? "report sent" : "Friday");
  });

test("a restart after the turn that followed the pause ended: neither turn's work counts as the cut one's", async () => {
  const { seen, handlers, decide, workerDies, executed } = await pausedTurn("approval");
  await decide();
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBe(2);
  await workerDies();
  expect(await executed()).toEqual([]);
});

test("a long turn before the pause: the resumed one reads its latest results, and the name of every call", async () => {
  const { seen, handlers, decide, workerDies } = await pausedTurn("question", 10);
  await decide();
  await workerDies();
  await drainOutbox(f.db, handlers);
  const again = seen[1]?.trigger ?? "";
  expect(again).toContain("note_0, note_1,");
  expect(again).toContain("- note_9: note 9 written");
  expect(again).not.toContain("- note_0: note 0 written");
});
