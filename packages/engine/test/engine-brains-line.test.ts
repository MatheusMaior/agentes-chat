import { afterEach, expect, test } from "bun:test";
import { channelTopic, MACHINE_PROTOCOL_VERSION, orgTopic, SHARED_LOGIN_OFF } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  activeRunsIn,
  addChannelMember,
  type Brain,
  type BrainEvent,
  type BrainTurn,
  brainModelForTier,
  COMPUTER_BUSY_RETRY_MS,
  COMPUTER_QUEUE_NOTE_MS,
  clearPlanLimits,
  computerQueue,
  consultationWait,
  createAgent,
  createAgentRuns,
  createChannel,
  createCredential,
  createJobHandlers,
  decideApproval,
  drainOutbox,
  executeToolForRun,
  grantScopes,
  insertMessage,
  listApprovals,
  listChannels,
  listThreads,
  listWorkingRuns,
  openDm,
  operatorRunTimings,
  outageParkedOf,
  PERSON_ROOM_RETRY_MS,
  postPersonMessage,
  queueOnRun,
  recoverStaleRuns,
  resolveBrain,
  resumeRunsWaitingForMachine,
  roomGate,
  roomHead,
  sessionLostNote,
  taskManager,
  transitionRun,
} from "../src";
import { afterSteered } from "../src/steering";
import { stepLine } from "../src/talker-snapshot";
import {
  computerAgent,
  opening,
  post,
  readsOf,
  scriptedComputerBrain,
  secondRun,
  statusOf,
  timeline,
} from "./engine-brains-fixtures";
import { type Fixture, setup } from "./fixtures";
import { ALL_GITHUB_SCOPES, fakeGithub } from "./tool-fixtures";

/**
 * ADR 0032 integration: runs in line for room on the computer, the sessions and models it refuses, and long work on it.
 */

let f: Fixture;

afterEach(() => {
  clearPlanLimits();
  return f?.close();
});

test("one 'computer away' note per outage and place: later messages there join the waiting run; another channel gets its own", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const { brain } = scriptedComputerBrain(() => [{ type: "done", text: "Voltei." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online: false }) },
  });
  // A message in the main timeline; a routine's call when `routine` (like an hourly routine).
  const call = async (channelId: string, routine = false) => {
    const m = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, channelId, {
      body: "@dev check",
    });
    if (routine)
      await f.db
        .update(schema.messages)
        .set({ meta: { routine: { id: crypto.randomUUID(), name: "Hourly" } } })
        .where(eq(schema.messages.id, m.id));
    await drainOutbox(f.db, handlers);
    return m;
  };
  const notices = async () =>
    (await f.db.select().from(schema.messages)).filter((m) => m.meta.bodyCode === "brain_unavailable");

  // A routine's run waits without a note (a computer that naps and wakes would post one every run).
  await call(f.general.id, true);
  let runs = await f.db.select().from(schema.agentRuns);
  expect(runs.map((r) => r.status)).toEqual(["waiting_input"]);
  expect(await notices()).toHaveLength(0);

  // People write there: their messages join that run (one turn when the computer is back), and they hear it once.
  await call(f.general.id);
  await call(f.general.id);
  runs = await f.db.select().from(schema.agentRuns);
  expect(runs.map((r) => r.status)).toEqual(["waiting_input"]);
  expect(runs[0]?.waitingMachineId).toBe(machineId);
  expect(await notices()).toHaveLength(1);

  // Another channel: its people didn't see the note, so it is said there once.
  const other = await createChannel(f.db, f.owner.id, f.org.id, { name: "tech" });
  await addChannelMember(f.db, f.owner.id, f.org.id, other.id, { agentId: f.agent.id });
  await call(other.id);
  // The conversation list's last line carries the note's code (the app says it in the reader's language).
  const tech = (await listChannels(f.db, f.owner.id, f.org.id)).find((c) => c.id === other.id);
  expect(tech?.lastMessage?.meta).toMatchObject({
    bodyCode: "brain_unavailable",
    bodyParams: { brain: "Claude Code" },
  });
  await call(other.id);
  const all = await notices();
  expect(all).toHaveLength(2);
  expect(all.filter((m) => m.channelId === other.id)).toHaveLength(1);

  // All of them still wait and come back together.
  runs = await f.db.select().from(schema.agentRuns);
  expect(runs.filter((r) => r.status === "waiting_input")).toHaveLength(2);
  expect((await resumeRunsWaitingForMachine(f.db, machineId)).length).toBe(2);
});

test("waiting for its computer isn't working: left out of 'working now' and a thread's working flag", async () => {
  f = await setup();
  await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => scriptedComputerBrain(() => []).brain },
    machines: { status: async (id) => statusOf(id, { online: false }) },
  });
  // Asked in a thread, so the run (and its note) live there.
  const root = await post(f, "deploy de hoje");
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev oi",
    threadId: root.id,
  });
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(await listWorkingRuns(f.db, f.owner.id, f.org.id)).toEqual([]);
  const threads = await listThreads(f.db, f.owner.id, { orgId: f.org.id });
  const thread = threads.threads.find((t) => t.id === root.id);
  expect(thread?.working).toBe(false);
  // The list's last line says it in the reader's language: the note's code comes with it.
  expect(thread?.lastMessage?.meta).toMatchObject({
    bodyCode: "brain_unavailable",
    bodyParams: { brain: "Claude Code" },
  });
});

test("no room on the computer: nothing in the chat, the person's message says it is in line, it asks again quietly without spending the job's tries, and answers once there is room", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  // No key the API could answer with: nothing can stand in.
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const busy: BrainEvent = { type: "error", code: "busy", message: "The computer is busy.", retryable: true };
  const { brain, seen } = scriptedComputerBrain((n) => (n < 2 ? [busy] : [{ type: "done", text: "Pronto." }]));
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const events: { type: string; status?: string; computer?: string }[] = [];
  f.pubsub.subscribe(channelTopic(f.general.id), (e) => events.push(e as { type: string; status?: string }));
  const asked = await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);

  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(run?.waitingMachineId).toBe(machineId);
  const notes = async () =>
    (await f.db.select().from(schema.messages)).filter((m) => m.meta.bodyCode === "brain_unavailable");
  // Waiting for room is a live state on the person's message, never a line in the chat.
  expect(await notes()).toEqual([]);
  expect(events.find((e) => e.type === "agent.run" && e.status === "waiting_input")?.computer).toBe("queued");
  expect(events.find((e) => e.type === "message.handled")?.computer).toBe("queued");
  const [listed] = (await timeline(f)).filter((m) => m.id === asked.id);
  expect(listed?.receipts?.handled).toMatchObject([
    { agentId: f.agent.id, status: "waiting_input", computer: "queued" },
  ]);
  // The run's own job ended with its first try; the next look is a job of its own, a few seconds later (a person
  // waits on it: sooner than an agent's own work would).
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  expect(jobs.find((j) => j.dedupeKey === `agent_run.execute:${run?.id}`)).toMatchObject({
    status: "done",
    attempts: 1,
  });
  const retry = jobs.find((j) => j.dedupeKey?.includes(":room:"));
  expect(retry?.status).toBe("pending");
  const wait = (retry?.nextAttemptAt.getTime() ?? 0) - Date.now();
  expect(wait).toBeGreaterThan(PERSON_ROOM_RETRY_MS - 2_000);
  expect(wait).toBeLessThanOrEqual(PERSON_ROOM_RETRY_MS);

  // Nine older claims' profiles: the run keeps its first claim's and its latest as more come.
  const [claimed] = (run?.profiles ?? []) as { stages: { stage: string; ms: number }[] }[];
  const filler = { stages: [{ stage: "filler", ms: 1, queries: 0 }], total: { ms: 1, queries: 0 } };
  await f.db
    .update(schema.agentRuns)
    .set({ profiles: [claimed, ...Array.from({ length: 9 }, () => filler)] })
    .where(eq(schema.agentRuns.id, run?.id ?? ""));

  // Still full: it waits on, saying nothing more and never flashing "thinking" in the conversation.
  events.length = 0;
  const once = { now: new Date(Date.now() + COMPUTER_BUSY_RETRY_MS + 1_000), maxBatches: 1 };
  await drainOutbox(f.db, handlers, once);
  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(seen.length).toBe(2);
  expect(await notes()).toEqual([]);
  expect(events.filter((e) => e.type === "agent.thinking" || e.status === "running")).toEqual([]);
  const steps = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run?.id ?? ""));
  // Waiting its turn is no failure: a `context` step, never an `error` one.
  const inLine = steps.filter((s) => s.data.reason === "brain_unavailable");
  expect(inLine.map((s) => s.kind)).toEqual(["context"]);
  // Nor does the fast reply hear of a problem, from this step or from the `error` one older runs kept.
  expect(["context", "error"].map((kind) => stepLine(kind, inLine[0]?.data ?? {}))).toEqual([null, null]);
  expect(stepLine("error", { reason: "brain_unavailable", code: "machine_offline" })).not.toBeNull();

  // Room: the turn runs and the answer comes.
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 2 * COMPUTER_BUSY_RETRY_MS + 2_000) });
  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.length).toBe(3);
  expect((await timeline(f)).at(-1)?.body).toBe("Pronto.");
  expect(run?.transcript).not.toHaveProperty("roomWaitSince");
  // The wait ended when the computer took the turn: a step the operator's analytics end it at.
  const after = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run?.id ?? ""));
  expect(after.filter((s) => s.data.roomFound === true)).toHaveLength(1);
  // Each claim after a refusal starts with its wait for room, from that refusal.
  const profiles = (run?.profiles ?? []) as { stages: { stage: string; ms: number }[] }[];
  expect(profiles).toHaveLength(10);
  expect(profiles[0]).toEqual(claimed);
  expect(claimed?.stages.some((s) => s.stage === "room_wait")).toBe(false);
  // Each says the computer it waited for and ran on.
  expect(claimed).toMatchObject({ machineId });
  for (const later of profiles.slice(-2)) {
    expect(later).toMatchObject({ machineId });
    expect(later.stages.map((s) => s.stage).slice(0, 2)).toEqual(["room_wait", "claim"]);
    expect(later.stages[0]?.ms).toBeGreaterThanOrEqual(0);
  }
});

test("no room for over 30 minutes: the run never fails, it keeps its place and asks again (long work wakes through turns)", async () => {
  f = await setup();
  await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const { brain, seen } = scriptedComputerBrain(() => [
    { type: "error", code: "busy", message: "The computer is busy.", retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");

  const t = run?.transcript as { roomWaitSince?: number };
  const since = Date.now() - 31 * 60_000;
  await f.db
    .update(schema.agentRuns)
    .set({ transcript: { ...t, roomWaitSince: since } })
    .where(eq(schema.agentRuns.id, run?.id ?? ""));
  // Exactly when its look is due: the look it queues next is due 15 s after it ran, later than this.
  const due = (await f.db.select().from(schema.outbox))
    .filter((j) => j.kind === "agent_run.execute" && j.status === "pending")
    .reduce((max, j) => Math.max(max, j.nextAttemptAt.getTime()), 0);
  await drainOutbox(f.db, handlers, { now: new Date(due) });

  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(run?.error).toBeNull();
  expect((run?.transcript as { roomWaitSince?: number } | undefined)?.roomWaitSince).toBe(since);
  expect(seen.length).toBe(2);
  const pending = (await f.db.select().from(schema.outbox)).filter(
    (j) => j.kind === "agent_run.execute" && j.status === "pending",
  );
  expect(pending.length).toBe(1);
});

test("no room on the computer and a model key: the run waits for room, the API never standing in", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  await computerAgent(f);
  const { brain } = scriptedComputerBrain(() => [
    { type: "error", code: "busy", message: "The computer is busy.", retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(run?.brain).toBe("claude_code");
  expect(f.provider.calls).toHaveLength(0);
});

/** Sets when a run started waiting for room (ms). */
async function roomSince(fx: Fixture, runId: string, since: number) {
  const [row] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
  await fx.db
    .update(schema.agentRuns)
    .set({ transcript: { ...row?.transcript, roomWaitSince: since } })
    .where(eq(schema.agentRuns.id, runId));
}

/**
 * The runs refused for room ask again. A few batches: each refusal sets the next try from the real clock, already due
 * at this later `now`, so a drain with no end would ask a hundred times.
 */
const askAgain = (fx: Fixture, handlers: ReturnType<typeof createJobHandlers>) =>
  drainOutbox(fx.db, handlers, { now: new Date(Date.now() + COMPUTER_BUSY_RETRY_MS + 1_000), maxBatches: 3 });

/** Another agent's turn went to this computer a moment ago (still running). */
async function askedJustNow(fx: Fixture, machineId: string) {
  const id = Bun.randomUUIDv7();
  await fx.db.insert(schema.agentRuns).values({
    orgId: fx.org.id,
    agentId: fx.agent.id,
    channelId: fx.general.id,
    threadRootId: id,
    triggerMessageId: id,
    trigger: "mention",
    hop: 2,
    status: "running",
    heartbeatAt: new Date(),
    transcript: { roomAsk: { machineId, at: Date.now() } },
  });
}

const personMessage = (fx: Fixture, body: string, threadId?: string) =>
  insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    ...(threadId ? { threadId } : {}),
    author: { type: "person", userId: fx.owner.id },
    body,
  });

const runById = async (fx: Fixture, id: string) =>
  (await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, id)))[0];

/** Each `computer.queue` broadcast, with the line as an app that refetched on it read it. */
function queueReads(fx: Fixture) {
  const reads: Promise<Awaited<ReturnType<typeof computerQueue>>>[] = [];
  fx.pubsub.subscribe(orgTopic(fx.org.id), (e) => {
    const event = (e as { event?: { type?: string; machineId?: string } }).event;
    if (event?.type === "computer.queue" && event.machineId)
      reads.push(computerQueue(fx.db, fx.owner.id, fx.org.id, event.machineId));
  });
  return reads;
}

test("the line is told only when it changes: admitted once its ask is saved, a refused re-ask says nothing", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  let room = false;
  const reads = queueReads(f);
  // Each turn waits for the reads its events started: what an app refetching at once would see.
  const { brain } = scriptedComputerBrain(async function* (): AsyncGenerator<BrainEvent> {
    await Promise.all(reads);
    if (!room) {
      yield { type: "error", code: "busy", message: "The computer is busy.", retryable: true };
      return;
    }
    yield { type: "text_delta", text: "Pronto." };
    await Bun.sleep(0);
    await Promise.all(reads);
    yield { type: "done", text: "Pronto." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  const id = run?.id ?? "";
  // Admitted, then refused: it joined the line (one event, read after its ask was saved: working).
  expect((await Promise.all(reads)).map((q) => [q.working.map((w) => w.runId), q.waiting.map((w) => w.runId)])).toEqual(
    [
      [[id], []],
      [[], [id]],
    ],
  );

  // The head asks again and is refused again: nothing changed, nothing is sent.
  await askAgain(f, handlers);
  expect(reads).toHaveLength(2);

  // Room at last: told when its turn is taken, and again when the run is done.
  room = true;
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 2 * COMPUTER_BUSY_RETRY_MS + 2_000) });
  const all = await Promise.all(reads);
  expect(all[2]?.working.map((w) => w.runId)).toEqual([id]);
  expect(all.at(-1)).toMatchObject({ machineId, working: [], waiting: [] });
});

test("a run asking again from the line stays in it for everyone reading, until the computer takes its turn", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  let room = false;
  const reads: { waiting: string[]; working: string[]; handled: unknown; active: string[] }[] = [];
  let asked = "";
  const look = async () => {
    const line = await computerQueue(f.db, f.owner.id, f.org.id, machineId);
    const listed = (await timeline(f)).find((m) => m.id === asked);
    reads.push({
      waiting: line.waiting.map((w) => w.runId),
      working: line.working.map((w) => w.runId),
      handled: listed?.receipts?.handled.map((h) => [h.status, h.computer]),
      active: (await activeRunsIn(f.db, f.org.id, f.general.id)).map((r) => r.status),
    });
  };
  const { brain } = scriptedComputerBrain(async function* (n): AsyncGenerator<BrainEvent> {
    if (n > 0) await look();
    if (!room) {
      yield { type: "error", code: "busy", message: "The computer is busy.", retryable: true };
      return;
    }
    yield { type: "text_delta", text: "Pronto." };
    await Bun.sleep(0);
    await Bun.sleep(0);
    await look();
    yield { type: "done", text: "Pronto." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const events: { type: string; status?: string }[] = [];
  f.pubsub.subscribe(channelTopic(f.general.id), (e) => events.push(e as { type: string; status?: string }));
  asked = (await post(f, "@dev oi")).id;
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  const id = run?.id ?? "";

  // The head asks again: every read made during the ask finds it where it was, waiting in line.
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + COMPUTER_BUSY_RETRY_MS + 1_000), maxBatches: 1 });
  expect(reads).toEqual([
    { waiting: [id], working: [], handled: [["waiting_input", "queued"]], active: ["waiting_input"] },
  ]);
  const [after] = await f.db.select().from(schema.agentRuns);
  expect(after?.waitingMachineId).toBe(machineId);

  // The computer takes the turn: it left the line, and the conversation hears it works before any word of it.
  room = true;
  reads.length = 0;
  events.length = 0;
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 2 * COMPUTER_BUSY_RETRY_MS + 2_000) });
  // The ask itself, then the read inside the turn.
  expect(reads).toEqual([
    { waiting: [id], working: [], handled: [["waiting_input", "queued"]], active: ["waiting_input"] },
    { waiting: [], working: [id], handled: [["running", undefined]], active: ["running"] },
  ]);
  const seenTypes = events.map((e) => e.type);
  expect(seenTypes.indexOf("agent.thinking")).toBeGreaterThanOrEqual(0);
  expect(seenTypes.indexOf("agent.thinking")).toBeLessThan(seenTypes.indexOf("agent.typing"));
  expect(seenTypes).toContain("message.claimed");
});

test("the Task Manager and a consultation read an ask from the line as the wait it is", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const reads: unknown[] = [];
  const { brain } = scriptedComputerBrain(async function* (n): AsyncGenerator<BrainEvent> {
    if (n > 0) {
      const view = await taskManager(f.db, f.owner.id, f.org.id);
      const [run] = await f.db.select().from(schema.agentRuns);
      const consult = run && consultationWait(run);
      reads.push({ task: view.tasks.map((t) => [t.status, t.held]), computers: view.computers, consult });
    }
    yield { type: "error", code: "busy", message: "The computer is busy.", retryable: true };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + COMPUTER_BUSY_RETRY_MS + 1_000), maxBatches: 1 });
  expect(reads).toEqual([
    {
      task: [["waiting_input", "computer_busy"]],
      computers: [{ id: machineId, name: "MacBook", working: 0, inLine: 1 }],
      consult: "computer",
    },
  ]);
});

test("an ask cut off by a restart: its new job asks again, and a turn taken shows it working to everyone", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const reads: { waiting: string[]; working: string[]; handled: unknown; active: string[]; machine: unknown }[] = [];
  let asked = "";
  const { brain } = scriptedComputerBrain(async function* (n): AsyncGenerator<BrainEvent> {
    if (n === 0) {
      yield { type: "error", code: "busy", message: "The computer is busy.", retryable: true };
      return;
    }
    yield { type: "text_delta", text: "Pronto." };
    await Bun.sleep(0);
    await Bun.sleep(0);
    const line = await computerQueue(f.db, f.owner.id, f.org.id, machineId);
    const [row] = await f.db.select().from(schema.agentRuns);
    reads.push({
      waiting: line.waiting.map((w) => w.runId),
      working: line.working.map((w) => w.runId),
      handled: (await timeline(f)).find((m) => m.id === asked)?.receipts?.handled.map((h) => h.status),
      active: (await activeRunsIn(f.db, f.org.id, f.general.id)).map((r) => r.status),
      machine: row?.waitingMachineId,
    });
    yield { type: "done", text: "Pronto." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  asked = (await post(f, "@dev oi")).id;
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  const id = run?.id ?? "";

  // The worker died asking: `running`, its machine kept, its beat old, and its wait's job gone with it.
  const long = new Date(Date.now() - 3_600_000);
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  await f.db.update(schema.agentRuns).set({ status: "running", heartbeatAt: long }).where(eq(schema.agentRuns.id, id));
  expect((await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).resumed).toEqual([id]);
  await drainOutbox(f.db, handlers);
  expect(reads).toEqual([{ waiting: [], working: [id], handled: ["running"], active: ["running"], machine: null }]);
});

test("a run that waited in line counts its work from the turn it got, not from the wait", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  let room = false;
  const notes: unknown[] = [];
  const heard: string[] = [];
  const { brain } = scriptedComputerBrain(async function* (): AsyncGenerator<BrainEvent> {
    if (!room) {
      yield { type: "error", code: "busy", message: "The computer is busy.", retryable: true };
      return;
    }
    yield { type: "text_delta", text: "Pronto." };
    await Bun.sleep(0);
    await Bun.sleep(0);
    notes.push(
      Date.now() - Date.parse((await activeRunsIn(f.db, f.org.id, f.general.id))[0]?.startedAt ?? "") < 60_000,
    );
    notes.push(heard.filter((type) => type === "agent.status").length);
    yield { type: "done", text: "Pronto." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  await f.db.update(schema.agentRuns).set({ startedAt: new Date(Date.now() - 11 * 60_000) });
  expect((await computerQueue(f.db, f.owner.id, f.org.id, machineId)).waiting).toHaveLength(1);
  room = true;
  f.pubsub.subscribe(orgTopic(f.org.id), (e) => {
    const event = (e as { event?: { type?: string } }).event;
    if (event?.type) heard.push(event.type);
  });
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + COMPUTER_BUSY_RETRY_MS + 1_000) });
  // Once as the ask starts, once as the computer takes the turn.
  expect(notes).toEqual([true, 2]);
});

test("a person's message during the ask joins the wait: its receipt says the line, as a reload would", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const busy: BrainEvent = { type: "error", code: "busy", message: "The computer is busy.", retryable: true };
  const events: { type: string; computer?: string; messageId?: string }[] = [];
  f.pubsub.subscribe(channelTopic(f.general.id), (e) => events.push(e as (typeof events)[number]));
  let second = "";
  const { brain } = scriptedComputerBrain(async function* (n): AsyncGenerator<BrainEvent> {
    if (n === 1) {
      const [run] = await f.db.select().from(schema.agentRuns);
      const message = await personMessage(f, "?");
      second = message.id;
      await queueOnRun(f.db, run?.id ?? "", message.id);
      await afterSteered(
        { db: f.db, pubsub: f.pubsub },
        {
          orgId: f.org.id,
          userId: f.owner.id,
          channelId: f.general.id,
          message,
          runIds: [run?.id ?? ""],
          now: false,
        },
      );
    }
    yield busy;
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + COMPUTER_BUSY_RETRY_MS + 1_000), maxBatches: 1 });
  expect(second).not.toBe("");
  expect(events.find((e) => e.type === "agent.run.steered" && e.messageId === second)?.computer).toBe("queued");
  const [after] = await f.db.select().from(schema.agentRuns);
  expect(after?.waitingMachineId).toBe(machineId);
});

test("still in line after ten minutes: one note in the agent's words, and no other from it there", async () => {
  f = await setup();
  await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const { brain } = scriptedComputerBrain(() => [
    { type: "error", code: "busy", message: "The computer is busy.", retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [first] = await f.db.select().from(schema.agentRuns);
  if (!first) throw new Error("no run");
  const longAgo = Date.now() - COMPUTER_QUEUE_NOTE_MS - 1_000;
  await roomSince(f, first.id, longAgo);
  await askAgain(f, handlers);
  const notes = async () =>
    (await f.db.select().from(schema.messages)).filter((m) => m.meta.bodyCode === "brain_unavailable");
  expect((await notes()).map((m) => [m.body, m.meta.brainUnavailable])).toMatchObject([
    ["Still in line. I'll answer as soon as my turn comes.", { code: "busy", long: true }],
  ]);

  // A second run of the agent there, first in line by now: it asks, finds no room, and says nothing more.
  const second = await secondRun(f, (await personMessage(f, "e aí?")).id);
  await drainOutbox(f.db, handlers);
  await roomSince(f, second.id, longAgo - 1_000);
  await askAgain(f, handlers);
  expect((await runById(f, second.id))?.status).toBe("waiting_input");
  expect(await notes()).toHaveLength(1);
});

test("a deploy drops the computer for seconds: runs in line keep their place, and nobody hears about it", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  let online = true;
  let lastSeenAt: string | null = null;
  const { brain } = scriptedComputerBrain(() => [
    { type: "error", code: "busy", message: "The computer is busy.", retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online, lastSeenAt }) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const since = (run.transcript as { roomWaitSince?: number }).roomWaitSince;
  expect(typeof since).toBe("number");

  online = false;
  lastSeenAt = new Date(Date.now() - 5_000).toISOString();
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + COMPUTER_BUSY_RETRY_MS + 1_000) });
  let t = (await runById(f, run.id))?.transcript as {
    roomWaitSince?: number;
    waitingForBrain?: { code: string; quiet?: boolean };
  };
  expect(t.waitingForBrain).toMatchObject({ code: "machine_offline", quiet: true });
  expect(t.roomWaitSince).toBe(since);

  online = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers);
  t = (await runById(f, run.id))?.transcript as typeof t;
  expect(t.waitingForBrain?.code).toBe("busy");
  expect(t.roomWaitSince).toBe(since);
  expect((await timeline(f)).filter((m) => m.meta.bodyCode === "brain_unavailable")).toEqual([]);
});

test("a Claude plan sign-in at its cap: the next run waits in line like any other, then answers once the other ends", async () => {
  f = await setup({ reply: () => ({ chunks: ["Pela API."] }) });
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    signInConcurrency: 1,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  // The computer's own Claude sign-in works on another agent's run now.
  const ops = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops", role: "Infra", instructions: "", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const holder = Bun.randomUUIDv7();
  await f.db.insert(schema.agentRuns).values({
    id: holder,
    orgId: f.org.id,
    agentId: ops.id,
    channelId: f.general.id,
    threadRootId: holder,
    triggerMessageId: holder,
    trigger: "mention",
    hop: 2,
    status: "running",
    heartbeatAt: new Date(),
    transcript: { roomAsk: { machineId, at: Date.now() - 60_000, signIn: "own" } },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const run = (await f.db.select().from(schema.agentRuns)).find((r) => r.id !== holder);
  expect(run?.status).toBe("waiting_input");
  expect(run?.transcript).toMatchObject({ waitingForBrain: { code: "busy" }, signInWait: { key: "own" } });
  expect(seen).toHaveLength(0);
  // The run timings tell this wait from the computer's own refusal and the line's spacing.
  const timings = await operatorRunTimings(f.db, {
    from: new Date(Date.now() - 3_600_000).toISOString(),
    to: new Date(Date.now() + 60_000).toISOString(),
    orgId: f.org.id,
  });
  expect(timings.waits.map((w) => w.cause)).toEqual(["brain_unavailable:busy:sign_in"]);
  const line = await computerQueue(f.db, f.owner.id, f.org.id, machineId);
  // In line like any turn waiting for room: the same status, no reason for the apps to tell apart.
  expect(line.waiting.map((w) => w.runId)).toEqual([run?.id ?? ""]);
  expect(line.waiting[0]).not.toHaveProperty("signIn");

  // The other run ends: its slot wakes this one at once, which answers on the computer, never the API.
  await transitionRun(f.db, holder, "running", "done");
  await drainOutbox(f.db, handlers);
  expect((await runById(f, run?.id ?? ""))?.status).toBe("done");
  expect(seen).toHaveLength(1);
  expect((await timeline(f)).some((m) => m.body === "Pronto.")).toBe(true);
});

test("no cap on a Claude plan sign-in unless the server sets one: past 12 runs on it, the next starts at once", async () => {
  f = await setup({ reply: () => ({ chunks: ["Pela API."] }) });
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const ops = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops", role: "Infra", instructions: "", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  // The computer's own Claude sign-in already works on 13 other runs.
  await f.db.insert(schema.agentRuns).values(
    Array.from({ length: 13 }, () => {
      const id = Bun.randomUUIDv7();
      return {
        id,
        orgId: f.org.id,
        agentId: ops.id,
        channelId: f.general.id,
        threadRootId: id,
        triggerMessageId: id,
        trigger: "mention" as const,
        hop: 2,
        status: "running" as const,
        heartbeatAt: new Date(),
        transcript: { roomAsk: { machineId, at: Date.now() - 60_000, signIn: "own" } },
      };
    }),
  );
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const run = (await f.db.select().from(schema.agentRuns)).find((r) => r.agentId !== ops.id);
  expect(run?.status).toBe("done");
  expect(seen).toHaveLength(1);
});

test("a run held in line behind its own sign-in's wait holds back only that sign-in's runs, never another's", async () => {
  f = await setup({ reply: () => ({ chunks: ["Pela API."] }) });
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    signInConcurrency: 1,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const ops = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops", role: "Infra", instructions: "", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const insert = async (values: Partial<typeof schema.agentRuns.$inferInsert>) => {
    const id = Bun.randomUUIDv7();
    await f.db.insert(schema.agentRuns).values({
      id,
      orgId: f.org.id,
      agentId: ops.id,
      channelId: f.general.id,
      threadRootId: id,
      triggerMessageId: id,
      trigger: "mention",
      hop: 2,
      ...values,
    });
    return id;
  };
  // The computer's own sign-in thinks for another run, and a person's run waits for it, ahead in line.
  await insert({
    status: "running",
    heartbeatAt: new Date(),
    transcript: { roomAsk: { machineId, at: Date.now() - 60_000, signIn: "own" } },
  });
  await insert({
    status: "waiting_input",
    waitingMachineId: machineId,
    transcript: {
      waitingForBrain: { kind: "claude_code", machineId, code: "busy", waitId: Bun.randomUUIDv7() },
      roomWaitSince: Date.now() - 60_000,
      roomPeople: true,
      signInWait: { key: "own" },
    },
  });
  const message = await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const run = (await f.db.select().from(schema.agentRuns)).find((r) => r.triggerMessageId === message.id);
  expect(run?.status).toBe("waiting_input");
  // Held by the line, not its cap: it still waits for that sign-in alone.
  expect(run?.transcript).toMatchObject({ waitingForBrain: { code: "busy" }, signInWait: { key: "own" } });
  expect(seen).toHaveLength(0);
  // A turn on another sign-in with a free slot goes on at once.
  const other = { key: "0193f1c2-0000-7000-8000-00000000a002", cap: 6 };
  expect(
    await roomGate(f.db, { id: Bun.randomUUIDv7(), orgId: f.org.id }, machineId, { rank: 2, since: Date.now() }, other),
  ).toBeNull();
});

test("agents' turns on one computer start apart, parked in line (never handed to the API); a person's goes at once", async () => {
  f = await setup({ reply: () => ({ chunks: ["Pela API."] }) });
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await askedJustNow(f, machineId);
  const fromAgents = await secondRun(f, (await personMessage(f, "@dev revisa")).id, 2);
  await drainOutbox(f.db, handlers);
  const parked = await runById(f, fromAgents.id);
  expect(parked?.status).toBe("waiting_input");
  expect(parked?.transcript).toMatchObject({ waitingForBrain: { code: "busy" } });
  expect(parked?.transcript).not.toHaveProperty("fallback");
  expect(seen).toHaveLength(0);
  expect((await timeline(f)).filter((m) => m.meta.bodyCode === "brain_unavailable")).toEqual([]);

  // A person asks in a thread: no spacing for them, and when that turn ends the next in line is asked.
  const root = await personMessage(f, "sobre o deploy");
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev responde",
    threadId: root.id,
  });
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  expect((await runById(f, fromAgents.id))?.status).toBe("waiting_input");
  const kick = (await f.db.select().from(schema.outbox)).find(
    (j) => j.dedupeKey?.startsWith(`agent_run.execute:${fromAgents.id}:room-kick:`) && j.status === "pending",
  );
  expect(kick).toBeDefined();
});

test("an agent's turn on a CLI its computer already holds open isn't spaced: it starts no process", async () => {
  f = await setup({ reply: () => ({ chunks: ["Pela API."] }) });
  const machineId = await computerAgent(f);
  const { brain: scripted, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const brain: Brain = { ...scripted, warm: async () => true };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await askedJustNow(f, machineId);
  const fromAgents = await secondRun(f, (await personMessage(f, "@dev revisa")).id, 2);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  expect((await runById(f, fromAgents.id))?.status).toBe("done");
});

test("only the head of the computer's line asks it: an agent's run waits behind a person's", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const { brain, seen } = scriptedComputerBrain(() => [
    { type: "error", code: "busy", message: "The computer is busy.", retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await askedJustNow(f, machineId);
  const fromAgents = await secondRun(f, (await personMessage(f, "@dev revisa")).id, 3);
  await drainOutbox(f.db, handlers);
  const root = await personMessage(f, "sobre o deploy");
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev responde",
    threadId: root.id,
  });
  await drainOutbox(f.db, handlers);
  const personRun = (await f.db.select().from(schema.agentRuns)).find((r) => r.threadRootId === root.id);
  expect(personRun?.status).toBe("waiting_input");
  expect(personRun?.transcript).toMatchObject({ roomPeople: true });
  expect((await roomHead(f.db, machineId))?.id).toBe(personRun?.id ?? "");
  const asked = seen.length;

  // The agent's run looks again first: it isn't the head, so it doesn't ask.
  const waitOf = async () =>
    ((await runById(f, fromAgents.id))?.transcript as { waitingForBrain?: { waitId?: string } } | null)?.waitingForBrain
      ?.waitId;
  const waitId = await waitOf();
  // The person's run asks again on its own sooner (`PERSON_ROOM_RETRY_MS`): held off here, only the agent's look runs.
  for (const j of await f.db.select().from(schema.outbox)) {
    if (j.status === "pending" && j.dedupeKey?.startsWith(`agent_run.execute:${personRun?.id}:`))
      await f.db
        .update(schema.outbox)
        .set({ nextAttemptAt: new Date(Date.now() + 60_000) })
        .where(eq(schema.outbox.id, j.id));
  }
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 11_000) });
  expect(seen.length).toBe(asked);
  expect((await runById(f, fromAgents.id))?.status).toBe("waiting_input");
  expect(await waitOf()).toBe(waitId);
  const next = (await f.db.select().from(schema.outbox)).filter(
    (j) => j.dedupeKey?.startsWith(`agent_run.execute:${fromAgents.id}:room:`) && j.status === "pending",
  );
  expect(next).toHaveLength(1);
});

test("background work in the computer's line ranks as asked work: a person's reply turn goes ahead of it", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const { brain } = scriptedComputerBrain(() => [
    { type: "error", code: "busy", message: "The computer is busy.", retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  // Its first turn, before it moved, waited in line as a person's.
  const workRun = await secondRun(f, (await personMessage(f, "@dev faz o QA do site")).id);
  await drainOutbox(f.db, handlers);
  expect((await runById(f, workRun.id))?.transcript).toMatchObject({ roomPeople: true });
  const [work] = await f.db
    .insert(schema.agentWorks)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      anchorMessageId: Bun.randomUUIDv7(),
      ownThread: true,
      title: "QA do site",
      status: "live",
      how: "agent",
      lastUpdateAt: new Date(),
    })
    .returning();
  await f.db.update(schema.agentRuns).set({ workId: work?.id }).where(eq(schema.agentRuns.id, workRun.id));
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + COMPUTER_BUSY_RETRY_MS + 1_000), maxBatches: 1 });
  const parked = await runById(f, workRun.id);
  expect(parked?.transcript).toMatchObject({ waitingForBrain: { code: "busy" }, roomAsked: true });
  expect(parked?.transcript).not.toHaveProperty("roomPeople");

  const reply = await secondRun(f, (await personMessage(f, "@dev aqui só a LP tá sendo testada?")).id);
  await drainOutbox(f.db, handlers);
  expect((await runById(f, reply.id))?.transcript).toMatchObject({ roomPeople: true });
  expect((await roomHead(f.db, machineId))?.id).toBe(reply.id);
});

test("the right hand never waits behind the line: its turn goes to the computer past a person's run in it", async () => {
  f = await setup();
  const machineId = await computerAgent(f, { builtin: "right_hand" });
  // It thinks on the computer of the plan it was given.
  const [plan] = await f.db
    .insert(schema.machineAccounts)
    .values({
      id: Bun.randomUUIDv7(),
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "plan",
      status: "active",
      createdBy: f.owner.id,
      shared: true,
    })
    .returning();
  await f.db.update(schema.agents).set({ brainAccountId: plan?.id }).where(eq(schema.agents.id, f.agent.id));
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pronto." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { protocol: MACHINE_PROTOCOL_VERSION }) },
  });
  const other = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Rio", handle: "rio", role: "Dev", instructions: "You build.", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const ahead = await personAhead(f, machineId, other.id);
  await post(f, "@dev o que está rodando?");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  const own = (await f.db.select().from(schema.agentRuns)).find((r) => r.id !== ahead.id);
  expect(own?.status).toBe("done");
  expect(own?.transcript).not.toHaveProperty("waitingForBrain");
});

test("the right hand refused for room goes first in the line, past the people already in it", async () => {
  f = await setup();
  const machineId = await computerAgent(f, { builtin: "right_hand" });
  const [plan] = await f.db
    .insert(schema.machineAccounts)
    .values({
      id: Bun.randomUUIDv7(),
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "plan",
      status: "active",
      createdBy: f.owner.id,
      shared: true,
    })
    .returning();
  await f.db.update(schema.agents).set({ brainAccountId: plan?.id }).where(eq(schema.agents.id, f.agent.id));
  const { brain } = scriptedComputerBrain(() => [
    { type: "error", code: "busy", message: "The computer is busy.", retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { protocol: MACHINE_PROTOCOL_VERSION }) },
  });
  const other = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Rio", handle: "rio", role: "Dev", instructions: "You build.", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const ahead = await personAhead(f, machineId, other.id);
  await post(f, "@dev o que está rodando?");
  await drainOutbox(f.db, handlers);
  const own = (await f.db.select().from(schema.agentRuns)).find((r) => r.id !== ahead.id);
  expect(own?.transcript).toMatchObject({ waitingForBrain: { code: "busy" } });
  expect((await roomHead(f.db, machineId))?.id).toBe(own?.id);
});

/** A person's run already waiting for room on this computer, ahead of anything that comes now. */
async function personAhead(fx: Fixture, machineId: string, agentId = fx.agent.id) {
  const id = Bun.randomUUIDv7();
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId,
      channelId: fx.general.id,
      threadRootId: id,
      triggerMessageId: id,
      trigger: "mention",
      hop: 1,
      status: "waiting_input",
      waitingMachineId: machineId,
      transcript: {
        waitingForBrain: { kind: "claude_code", machineId, code: "busy", waitId: Bun.randomUUIDv7() },
        roomPeople: true,
        roomWaitSince: Date.now() - 60_000,
      },
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

test("held in line as it resumes after a decision: the turn that runs later reads what the person decided", async () => {
  const gh = fakeGithub();
  f = await setup({ toolSources: [gh.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await computerAgent(f);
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
    yield { type: "done", text: "Merge feito." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev faz o merge do PR 42");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  expect(run.status).toBe("waiting_approval");

  const ahead = await personAhead(f, machineId);
  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, handlers);
  expect((await runById(f, run.id))?.transcript).toMatchObject({ waitingForBrain: { code: "busy" } });
  expect(seen).toHaveLength(1);
  expect(gh.executed).toHaveLength(1);

  // The run ahead is done: this one's turn goes, with the decision (not the first message again).
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, ahead.id));
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 11_000) });
  expect((await runById(f, run.id))?.status).toBe("done");
  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("github_merge_pr ok: acme/app#42");
  expect(gh.executed).toHaveLength(1);
});

test("a real outage starts the wait for room over: a run in line isn't failed as busy for the time its computer was gone", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  let online = true;
  let lastSeenAt: string | null = null;
  const { brain } = scriptedComputerBrain(() => [
    { type: "error", code: "busy", message: "The computer is busy.", retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    computerBlipWaitMs: 50,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online, lastSeenAt }) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const longAgo = Date.now() - 20 * 60_000;
  await roomSince(f, run.id, longAgo);

  // Gone past the outage grace: no blip, its wait for room is over.
  online = false;
  lastSeenAt = new Date(Date.now() - 3 * 60_000).toISOString();
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + COMPUTER_BUSY_RETRY_MS + 1_000), maxBatches: 1 });
  let t = (await runById(f, run.id))?.transcript as { roomWaitSince?: number; waitingForBrain?: { code: string } };
  expect(t.waitingForBrain?.code).toBe("machine_offline");
  expect(t.roomWaitSince).toBeUndefined();

  // Back, and still full: in line again from now, not failed.
  online = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers, { maxBatches: 1 });
  const back = await runById(f, run.id);
  t = back?.transcript as typeof t;
  expect(back?.status).toBe("waiting_input");
  expect(t.waitingForBrain?.code).toBe("busy");
  expect(t.roomWaitSince).toBeGreaterThan(longAgo);
});

test("the computer drops as the turn of a run in line goes out: it keeps its place", async () => {
  f = await setup();
  await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const { brain, seen } = scriptedComputerBrain((n) => [
    n === 1
      ? { type: "error", code: "machine_offline", message: "The computer MacBook is offline.", retryable: true }
      : { type: "error", code: "busy", message: "The computer is busy.", retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const since = (run.transcript as { roomWaitSince?: number }).roomWaitSince;
  expect(typeof since).toBe("number");

  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + COMPUTER_BUSY_RETRY_MS + 1_000), maxBatches: 3 });
  expect(seen.length).toBeGreaterThanOrEqual(2);
  expect((await runById(f, run.id))?.transcript).toMatchObject({ roomWaitSince: since });
});

test("a session whose folder is gone from the computer goes on fresh in the agent's own folder, told so", async () => {
  f = await setup();
  await computerAgent(f);
  // A Claude Code runner answers a missing folder as `bad_request`; nothing ran.
  const { brain, seen } = scriptedComputerBrain((n) =>
    n === 0
      ? [{ type: "error", code: "bad_request", message: "The folder repos/acme/app doesn't exist", retryable: false }]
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
  expect(seen).toHaveLength(2);
  const [lost, fresh] = seen as [BrainTurn, BrainTurn];
  expect(lost.session?.ownFolder).toBeUndefined();
  expect(fresh.session).toMatchObject({ resume: false, cwd: "", ownFolder: true });
  expect(fresh.session?.id).not.toBe(lost.session?.id);
  // Later turns and resumes of the run continue that one.
  expect(run?.brainSessionId).toBe(fresh.session?.id ?? "");
  expect((fresh as BrainTurn & { thisTurn?: string }).thisTurn).toContain(
    "Your previous session on the computer was lost: the folder it worked in (repos/acme/app) isn't there anymore.",
  );
  expect((await timeline(f)).map((m) => m.body)).toEqual(["@dev oi", "Pronto."]);
});

test("a computer whose disk is full ends the run on that, whatever code its failure came with", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain } = scriptedComputerBrain((n) => [
    n === 0
      ? { type: "error", code: "runner_error", message: "ENOSPC: no space left on device, write", retryable: false }
      : {
          type: "error",
          code: "machine_offline",
          message: "The agent's worker on this computer stopped because the disk is full (no space left on device).",
          retryable: true,
        },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  // A dropped worker's turn doesn't wait for a computer that is there: the next turn would drop the same way.
  await post(f, "@dev de novo");
  await drainOutbox(f.db, handlers);
  const runs = await f.db.select().from(schema.agentRuns);
  expect(runs.map((r) => [r.status, r.error])).toEqual([
    ["failed", "disk_full"],
    ["failed", "disk_full"],
  ]);
});

test("a Codex session whose folder is gone: a fresh session, once per run", async () => {
  f = await setup();
  await computerAgent(f);
  // A Codex runner throws the same refusal, which the brain says is retryable.
  const gone = {
    type: "error",
    code: "runner_failed",
    message: "The folder repos/acme/app doesn't exist",
    retryable: true,
  };
  const { brain, seen } = scriptedComputerBrain(() => [gone as BrainEvent]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  // Gone again in the fresh session: no third session, the run goes on as any failed turn would, never on the API.
  expect(seen).toHaveLength(2);
  expect(seen[1]?.session).toMatchObject({ resume: false, ownFolder: true });
  expect(f.provider.calls).toHaveLength(0);
});

const THRASHING = "Autocompact is thrashing: a file is too large.";

test("a session too full for its work: the run goes on once in a fresh one, told what it did, and no turn returns to a full one", async () => {
  f = await setup();
  await computerAgent(f);
  let fits = true;
  const { brain, seen } = scriptedComputerBrain((n) =>
    n === 1 && fits
      ? [{ type: "done", text: "Pronto." }]
      : [
          {
            type: "tool_call",
            id: `read-${n}`,
            name: "Bash",
            input: { command: "cat dump.sql" },
            executed: { content: "…" },
          },
          { type: "error", code: "claude_failed", message: THRASHING, retryable: false },
        ],
  );
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev resume o dump");
  await drainOutbox(f.db, handlers);
  const [full, fresh] = seen as [BrainTurn, BrainTurn & { thisTurn?: string }];
  expect(fresh.session?.id).not.toBe(full.session?.id);
  expect(fresh.session?.resume).toBe(false);
  expect(fresh.thisTurn).toContain("Your previous session filled up");
  expect(fresh.thisTurn).toContain("cat dump.sql");
  expect((await timeline(f)).map((m) => m.body)).toEqual(["@dev resume o dump", "Pronto."]);

  // Full again in the fresh one: the run ends there, in plain words, and the next message starts another session.
  fits = false;
  await post(f, "@dev e agora o outro dump");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(4);
  const last = (await timeline(f)).at(-1);
  expect(last?.meta.brainInterrupted).toBeTruthy();
  expect(last?.body).not.toContain("/clear");
  await post(f, "@dev tenta de novo");
  await drainOutbox(f.db, handlers);
  expect(seen.slice(0, 4).map((t) => t.session?.id)).not.toContain(seen[4]?.session?.id);
});

test("a model Codex's sign-in refuses: the turn goes again with no model in a fresh session, which later runs keep", async () => {
  f = await setup({});
  await computerAgent(f, { brain: "codex", brainModel: "gpt-6.1-sol" });
  const refusal = "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.";
  const { brain, seen } = scriptedComputerBrain((_n, turn) =>
    turn.model
      ? [{ type: "error", code: "codex_failed", message: refusal, retryable: true }]
      : [{ type: "done", text: "Feito." }],
  );
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { codex: () => ({ ...brain, kind: "codex" }) },
    machines: {
      status: async (id) =>
        statusOf(id, {
          protocol: MACHINE_PROTOCOL_VERSION,
          executors: { codex: { version: "codex-cli 0.166.0" }, detectedAt: new Date().toISOString() },
        }),
    },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.model).toBeUndefined();
  // A Codex thread keeps the model it opened with: never the refused turn's session again.
  expect(seen[1]?.session?.id).not.toBe(seen[0]?.session?.id);
  expect(seen[1]?.session?.resume).toBe(false);
  expect((await timeline(f)).at(-1)?.body).toBe("Feito.");
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.brainSessionId).toBe(seen[1]?.session?.id ?? "");
});

test("any CLI that refuses the agent's model: one more try on its default in a fresh session", async () => {
  f = await setup({});
  await computerAgent(f);
  // Claude Code's own words; the runner calls it `model_unavailable` (an older one says nothing: the words decide).
  const refusal =
    "There's an issue with the selected model (claude-x). It may not exist or you may not have access to it.";
  const { brain, seen } = scriptedComputerBrain((_n, turn) =>
    turn.model
      ? [{ type: "error", code: "claude_failed", message: refusal, retryable: false }]
      : [{ type: "done", text: "Feito." }],
  );
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[0]?.model).toBe("sonnet");
  expect(seen[1]?.model).toBeUndefined();
  expect(seen[1]?.session?.id).not.toBe(seen[0]?.session?.id);
  expect(seen[1]?.session?.resume).toBe(false);
  expect((await timeline(f)).at(-1)?.body).toBe("Feito.");
});

test("a model refused on the CLI's default too: the run ends saying that model isn't available there", async () => {
  f = await setup({});
  await computerAgent(f);
  const refusal = 'API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-x"}}';
  const { brain, seen } = scriptedComputerBrain(() => [
    { type: "error", code: "claude_failed", message: refusal, retryable: false, cause: "model_unavailable" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  // Once on the agent's model, once on the default: never a third time, never on the API.
  expect(seen).toHaveLength(2);
  expect(f.provider.calls).toHaveLength(0);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("failed");
  expect(run?.error).toStartWith("provider_error: model_unavailable@");
});

test("a CLI below its floor: the turn isn't sent, the run waits for an update there", async () => {
  f = await setup({});
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "SENT" }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: {
      status: async (id) =>
        statusOf(id, {
          protocol: MACHINE_PROTOCOL_VERSION,
          executors: { claude: { version: "2.1.100 (Claude Code)", loggedIn: true }, detectedAt: "x" },
        }),
    },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(0);
  expect(f.provider.calls).toHaveLength(0);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  // Worded in the apps as "the program on my computer needs an update".
  expect((await timeline(f)).at(-1)?.meta).toMatchObject({
    bodyCode: "brain_unavailable",
    brainUnavailable: { code: "cli_outdated" },
  });
});

test("in a busy channel, its teammates now and why its session was lost reach the computer brain whole", async () => {
  f = await setup();
  await computerAgent(f);
  for (const [name, handle, role] of [
    ["Caio", "caio", "Desenvolvedor"],
    ["Lia", "lia", "Revisora de código"],
    ["Rui", "rui", "Backend"],
  ] as const) {
    const a = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name, handle, role, instructions: "", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: a.id });
  }
  await f.db
    .update(schema.channels)
    .set({
      topic:
        "Canal do time de produto: aqui combinamos o que entra no app, quem revisa cada PR e quando cada entrega vai para produção. Use threads.",
    })
    .where(eq(schema.channels.id, f.general.id));
  const { brain, seen } = scriptedComputerBrain((n) =>
    n === 0
      ? [{ type: "error", code: "bad_request", message: "The folder repos/acme/app doesn't exist", retryable: false }]
      : [{ type: "done", text: "Pronto." }],
  );
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  // Nobody named it: the router brought it in, so "# This turn" also says why it was called.
  const message = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "alguém revisa o PR do app hoje?",
  });
  await f.db.transaction((tx) => createAgentRuns(tx, message, [f.agent.id], "router"));
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  const thisTurn = (seen[1] as BrainTurn & { thisTurn?: string }).thisTurn ?? "";
  expect(thisTurn).toContain("## Why you were called");
  expect(thisTurn).toContain(
    "## Your teammates now\n- @caio: has an AI, answers when called\n- @lia: has an AI, answers when called\n- @rui: has an AI, answers when called\nThis is how they are now: it outweighs what older messages here say about them",
  );
  expect(thisTurn).toContain(sessionLostNote("repos/acme/app").replace(/^# /, "## "));
});

test("a run that waited for its computer reads its teammates as they are when it goes on, not as they were", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  const rui = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Rui", handle: "rui", role: "Backend", instructions: "", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: rui.id });
  // No key anywhere: Rui has no AI, and @dev has nothing to fall back on while its computer is off.
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  let online = false;
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Já tem." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online }) },
  });
  await post(f, "@dev o Rui já tem IA?");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_input");

  // Meanwhile Rui gets a key of his own, and the computer comes back.
  const key = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "anthropic",
    label: "rui",
    apiKey: "sk-ant-test-key-1234",
  });
  await f.db.update(schema.agents).set({ credentialId: key.id }).where(eq(schema.agents.id, rui.id));
  online = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  const thisTurn = (seen[0] as BrainTurn & { thisTurn?: string }).thisTurn ?? "";
  expect(thisTurn).toContain("## Your teammates now\n- @rui: has an AI, answers when called\n");
  expect(thisTurn).not.toContain("no AI connected yet");
});

/**
 * A computer brain whose first turn goes to the background through the bridge (`work_in_background`), then holds
 * until `finish`. `live`: it takes messages mid-turn (Claude Code, Codex app-server); without it, like Cursor or
 * `codex exec`, it reads them at its turn's end.
 */
function backgroundBrain(live: boolean) {
  const seen: BrainTurn[] = [];
  const handed: string[] = [];
  const moved = opening();
  const finish = opening();
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn, io) {
      const n = seen.length;
      seen.push({ ...turn, system: "", messages: [] });
      if (n > 0) {
        yield { type: "done", text: "Migração pronta: 3 tabelas conferidas." };
        return;
      }
      if (live)
        io.steerable?.(async (messages) => {
          handed.push(...messages.map((m) => m.text));
          return { status: "accepted", accepted: messages.map((m) => m.uuid) };
        });
      try {
        const result = await io.executeTool?.({
          id: "w1",
          name: "work_in_background",
          input: { title: "Migrar a cobrança", say: "Vou cuidar disso em segundo plano." },
        });
        yield {
          type: "tool_call",
          id: "w1",
          name: "mcp__agentes__work_in_background",
          input: {},
          executed: { content: result?.content ?? "" },
        };
        moved.open();
        await finish.promise;
        yield { type: "done", text: "Migração pronta: 3 tabelas conferidas." };
      } finally {
        if (live) io.steerable?.(null);
      }
    },
  };
  return { brain, seen, handed, moved, finish };
}

test("long work on a steerable computer brain: the check-in reaches the turn live, the same session goes on, the conversation gets a new one", async () => {
  f = await setup({ workTools: true });
  const fx = f;
  await computerAgent(fx);
  const { brain, seen, handed, moved, finish } = backgroundBrain(true);
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(fx, "@dev migra a cobrança");
  const drained = drainOutbox(fx.db, handlers);
  await moved.promise;
  const [work] = await fx.db.select().from(schema.agentWorks);
  if (!work?.nextUpdateAt) throw new Error("no work");
  const { checkInWork } = await import("../src/works");
  const due = new Date(work.nextUpdateAt.getTime() + 1000);
  expect(
    await checkInWork({ db: fx.db, pubsub: fx.pubsub }, fx.org.id, { workId: work.id, seq: 0, phase: "nudge" }, due),
  ).toBe("nudged");
  // Handed to the turn in flight, like a person's message (ADR 0112).
  expect(handed.some((h) => h.includes("You promised an update"))).toBe(true);
  // Meanwhile the conversation is free: a new message starts a run of its own.
  await post(fx, "@dev quanto é 2+2?");
  finish.open();
  await drained;
  await drainOutbox(fx.db, handlers);
  const runs = await fx.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
  expect(runs).toHaveLength(2);
  expect(runs[0]?.workId).toBe(work.id);
  expect(runs[1]?.workId).toBeNull();
  // The work kept its session; the conversation's run never takes it.
  expect(seen[0]?.session?.id).toBe(runs[0]?.brainSessionId ?? "");
  expect(runs[1]?.brainSessionId).not.toBe(runs[0]?.brainSessionId);
  const report = (await timeline(fx)).find((m) => (m.meta?.workEnd as { id?: string } | undefined)?.id === work.id);
  expect(report?.body).toBe("Migração pronta: 3 tabelas conferidas.");
});

test("long work on a brain that reads at its turn's end (Cursor, codex exec): the server's line covers the silence, and the unread nudge doesn't turn the report into a thread line", async () => {
  f = await setup({ workTools: true });
  const fx = f;
  await computerAgent(fx);
  const { brain, seen, moved, finish } = backgroundBrain(false);
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(fx, "@dev migra a cobrança");
  const drained = drainOutbox(fx.db, handlers);
  await moved.promise;
  const [work] = await fx.db.select().from(schema.agentWorks);
  if (!work?.nextUpdateAt) throw new Error("no work");
  const { checkInWork, WORK_LIMITS } = await import("../src/works");
  const deps = { db: fx.db, pubsub: fx.pubsub };
  const due = new Date(work.nextUpdateAt.getTime() + 1000);
  expect(await checkInWork(deps, fx.org.id, { workId: work.id, seq: 0, phase: "nudge" }, due)).toBe("nudged");
  const later = new Date(due.getTime() + WORK_LIMITS.graceMs);
  expect(await checkInWork(deps, fx.org.id, { workId: work.id, seq: 0, phase: "fallback" }, later)).toBe("posted");
  finish.open();
  await drained;
  await drainOutbox(fx.db, handlers);
  // The nudge it never read is stale once the turn ends: its text is the report, home, in one turn.
  expect(seen).toHaveLength(1);
  const all = await fx.db.select().from(schema.messages);
  expect(all.filter((m) => m.meta.workUpdate)).toHaveLength(0);
  const report = all.filter((m) => m.body === "Migração pronta: 3 tabelas conferidas.");
  expect(report).toHaveLength(1);
  expect(report[0]?.meta.workEnd).toEqual({ id: work.id, status: "done" });
  expect(report[0]?.threadId).toBeNull();
  const [done] = await fx.db.select().from(schema.agentWorks);
  expect(done).toMatchObject({
    status: "done",
    resultMessageId: report[0]?.id,
    updateSeq: 1,
    lastUpdateText: expect.any(String),
  });
});

test("a computer brain's work that waits in line parks at its turn's end instead of ending, and goes on when its turn comes", async () => {
  f = await setup({ workTools: true });
  const fx = f;
  const machineId = await computerAgent(fx);
  // Three works of this agent already live: the next one waits in line.
  const busy = [1, 2, 3].map((n) => ({
    orgId: fx.org.id,
    agentId: fx.agent.id,
    channelId: fx.general.id,
    anchorMessageId: Bun.randomUUIDv7(),
    ownThread: true,
    title: `Tarefa ${n}`,
    status: "live",
    how: "agent",
    lastUpdateAt: new Date(),
  }));
  const live = await fx.db.insert(schema.agentWorks).values(busy).returning();
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 0) {
      const result = await executeToolForRun(
        fx.jobDeps,
        { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
        { id: "w1", name: "work_in_background", input: { title: "Migrar a cobrança", say: "Vou cuidar disso." } },
      );
      yield { type: "tool_call", id: "w1", name: "mcp__agentes__work_in_background", input: {}, executed: result };
      yield { type: "done", text: "Ok, fico na fila." };
      return;
    }
    yield { type: "done", text: "Migração pronta." };
  });
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(fx, "@dev migra a cobrança");
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns);
  const work = (await fx.db.select().from(schema.agentWorks)).find((w) => w.title === "Migrar a cobrança");
  expect(run?.status).toBe("waiting_input");
  expect(work).toMatchObject({ status: "queued", finishedAt: null });
  expect((await fx.db.select().from(schema.messages)).some((m) => m.meta.workEnd)).toBe(false);

  // One of the others ends: it starts, reads that its turn came, and reports home.
  await fx.db
    .update(schema.agentWorks)
    .set({ status: "done", finishedAt: new Date() })
    .where(eq(schema.agentWorks.id, live[0]?.id ?? ""));
  const { releaseQueuedWorks } = await import("../src/works");
  await fx.db.transaction((tx) => releaseQueuedWorks(tx, fx.org.id));
  await drainOutbox(fx.db, handlers);
  expect(seen[1]?.trigger).toContain("Your background work's turn came");
  const report = (await fx.db.select().from(schema.messages)).find((m) => m.meta.workEnd);
  expect(report).toMatchObject({ body: "Migração pronta.", threadId: null });
  const [after] = await fx.db
    .select()
    .from(schema.agentWorks)
    .where(eq(schema.agentWorks.id, work?.id ?? ""));
  expect(after?.status).toBe("done");
});

test("computer sessions: a conversation run never takes a session an active run or background work shares, even through an earlier finished run", async () => {
  f = await setup();
  const fx = f;
  await computerAgent(fx);
  const { brain } = scriptedComputerBrain(() => [{ type: "done", text: "ok" }]);
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const dm = await openDm(fx.db, fx.owner.id, fx.org.id, { agentId: fx.agent.id });
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "oi" });
  await drainOutbox(fx.db, handlers);
  const [first] = await fx.db.select().from(schema.agentRuns);
  const [agent] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
  if (!first?.brainSessionId || !agent) throw new Error("no session");
  // A later run picked that session up and is still at it (a flat DM's long job).
  const holder = { ...first, id: Bun.randomUUIDv7(), status: "running" as const, triggerMessageId: Bun.randomUUIDv7() };
  await fx.db.insert(schema.agentRuns).values(holder);
  const next = { ...first, id: Bun.randomUUIDv7(), brainSessionId: null, triggerMessageId: Bun.randomUUIDv7() };
  await fx.db.insert(schema.agentRuns).values(next);
  const plan = await resolveBrain({ db: fx.db }, agent, next, dm.id, {});
  expect(plan.session?.id).not.toBe(first.brainSessionId);

  // It moved to the background and its turn ended: its session is still the work's.
  const [work] = await fx.db
    .insert(schema.agentWorks)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: dm.id,
      anchorMessageId: Bun.randomUUIDv7(),
      ownThread: true,
      title: "Relatório",
      status: "live",
      how: "agent",
      lastUpdateAt: new Date(),
    })
    .returning();
  await fx.db
    .update(schema.agentRuns)
    .set({ status: "done", workId: work?.id })
    .where(eq(schema.agentRuns.id, holder.id));
  const again = { ...next, id: Bun.randomUUIDv7(), triggerMessageId: Bun.randomUUIDv7() };
  await fx.db.insert(schema.agentRuns).values(again);
  expect((await resolveBrain({ db: fx.db }, agent, again, dm.id, {})).session?.id).not.toBe(first.brainSessionId);
});

/** The run's job may try once: its next failure is its last attempt (`finalAttempt`), where a wait parks it. */
const lastAttempt = (fx: Fixture) =>
  fx.db.update(schema.outbox).set({ maxAttempts: 1 }).where(eq(schema.outbox.kind, "agent_run.execute"));

test("back from a provider outage and in line for its computer, it reads as in line, never as the provider being down", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const { brain } = scriptedComputerBrain((n) => [
    n === 0
      ? {
          type: "error",
          code: "claude_failed",
          message: "API Error: 529 Overloaded",
          retryable: true,
          cause: "provider_transient",
          httpStatus: 529,
        }
      : { type: "error", code: "busy", message: "The computer is busy with other requests.", retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await lastAttempt(f);
  await drainOutbox(f.db, handlers);
  expect((await readsOf(f)).handled).toEqual([{ status: "waiting_input", outage: true }]);

  // The provider's wait is over and the computer has no room: the run waits in its line, the outage marker kept.
  await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 3 * 60_000), maxBatches: 1 });
  const reads = await readsOf(f);
  expect(reads.run.transcript).toMatchObject({ outage: { n: 1 }, waitingForBrain: { code: "busy" } });
  expect(reads.run.waitingMachineId).toBe(machineId);
  expect(reads.handled).toEqual([{ status: "waiting_input", computer: "queued" }]);
  expect(reads.line).toBe("queued_computer");
});

test("its online computer refusing its shared Claude login: the AI isn't answering, never a wait for the computer; resumed when it reconnects", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  let ready = false;
  const { brain, seen } = scriptedComputerBrain(() => [
    ready
      ? { type: "done", text: "Pronto." }
      : { type: "error", code: "unsupported", message: SHARED_LOGIN_OFF, retryable: true },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await lastAttempt(f);
  await drainOutbox(f.db, handlers);
  const reads = await readsOf(f);
  expect(reads.run.status).toBe("waiting_input");
  expect(reads.run.waitingMachineId).toBeNull();
  expect(reads.run.transcript).toMatchObject({ outage: { n: 1, machineId } });
  expect(reads.handled).toEqual([{ status: "waiting_input", outage: true }]);
  expect(reads.line).toBe("provider_down");
  expect(consultationWait({ ...reads.run, outage: outageParkedOf(reads.run) })).toBe("outage");
  // A plain note naming what can't run and the way out: no computer in it, so no app shows a card that waits for one.
  const notes = (await timeline(f)).filter((m) => m.author.type === "agent");
  expect(notes.map((m) => [m.body, m.meta.bodyCode, m.meta.bodyParams, m.meta.brainUnavailable])).toEqual([
    [
      "My computer can't run Claude's sign-in for all agents right now. I'll answer once it can. If it keeps failing, connect Claude again in AI accounts.",
      "brain_unavailable",
      { brain: "Claude Code" },
      { brain: "claude_code", code: "shared_login_off" },
    ],
  ]);

  // A person's message tries it again now; refused again, it keeps its resume's time and its rung on the ladder.
  const resumeAt = async () =>
    (await f.db.select().from(schema.outbox))
      .find((j) => j.status === "pending" && j.dedupeKey?.includes(":outage:"))
      ?.nextAttemptAt.getTime();
  const due = await resumeAt();
  const tries = seen.length;
  for (const body of ["e aí?", "alguém?"]) {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body,
      threadId: reads.run.triggerMessageId,
    });
    await drainOutbox(f.db, handlers);
  }
  expect(seen.length).toBe(tries + 2);
  expect((await runById(f, reads.run.id))?.transcript).toMatchObject({ outage: { n: 1 } });
  expect(await resumeAt()).toBe(due);
  expect((await readsOf(f)).handled).toEqual([{ status: "waiting_input", outage: true }]);

  // Its runner reconnects with the sign-in ready: the run goes on there.
  ready = true;
  await resumeRunsWaitingForMachine(f.db, machineId);
  await drainOutbox(f.db, handlers);
  const after = await runById(f, reads.run.id);
  expect(after?.status).toBe("done");
  expect(after?.waitingMachineId).toBeNull();
});

test("a conversation's run warms its Claude Code at claim with the session and model its turn gets", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  const { brain: scripted, seen } = scriptedComputerBrain(() => [
    { type: "usage", input: 40, output: 5, source: "plan", model: "claude-sonnet-5-5" },
    { type: "done", text: "ok" },
  ]);
  const warmed: BrainTurn[] = [];
  const brain: Brain = { ...scripted, warm: async (turn) => void warmed.push(turn) };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const question = await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev e agora?",
    threadId: question.id,
  });
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(warmed.map((t) => [t.session, t.model])).toEqual(seen.map((t) => [t.session, t.model]));
  expect(warmed[1]?.session).toMatchObject({ machineId, resume: true });
  expect(warmed.every((t) => t.system === "" && t.messages.length === 0)).toBe(true);
});

test("Automático: the run warms on a guess, then again with the model and effort the judge chose for its turn", async () => {
  f = await setup({ judge: (kind, id) => (kind === "auto_model" ? (id === "tier" ? "large" : "high") : undefined) });
  await computerAgent(f, { brainModel: "auto", brainEffort: "auto" });
  const { brain: scripted, seen } = scriptedComputerBrain(() => [{ type: "done", text: "ok" }]);
  const warmed: BrainTurn[] = [];
  const brain: Brain = { ...scripted, warm: async (turn) => void warmed.push(turn) };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev refatora o módulo de cobrança inteiro");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  // The guess with nothing kept here: the medium tier, medium effort.
  expect(warmed.map((t) => [t.model, t.effort])).toEqual([
    [brainModelForTier("claude_code", "medium"), "medium"],
    [seen[0]?.model, "high"],
  ]);
  expect(seen[0]).toMatchObject({ model: brainModelForTier("claude_code", "large"), effort: "high" });
  expect(warmed[1]?.session).toEqual(seen[0]?.session);
});

test("a computer turn whose CLI never got the tools of agentes.chat goes once more with a fresh token, then says why", async () => {
  const lost =
    "Claude Code ended without an answer (exit 1): Error: MCP tool mcp__agentes__permission_prompt (passed via --permission-prompt-tool) not found. Available MCP tools: none";
  const ask = async (replies: (n: number) => BrainEvent[]) => {
    f = await setup();
    await computerAgent(f);
    const { brain, seen } = scriptedComputerBrain(replies);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi",
    });
    await drainOutbox(f.db, handlers);
    const [run] = await f.db.select().from(schema.agentRuns);
    return { run, seen };
  };
  const once = await ask((n) =>
    n === 0
      ? [{ type: "error", code: "claude_failed", message: lost, retryable: false }]
      : [{ type: "done", text: "Oi!" }],
  );
  expect(once.seen).toHaveLength(2);
  // Each try had its own tool token.
  const tokens = await f.db
    .select()
    .from(schema.runToolTokens)
    .where(eq(schema.runToolTokens.runId, once.run?.id ?? ""));
  expect(tokens).toHaveLength(2);
  expect(once.run?.status).toBe("done");
  await f.close();
  const twice = await ask(() => [{ type: "error", code: "claude_failed", message: lost, retryable: false }]);
  expect(twice.seen).toHaveLength(2);
  expect(twice.run).toMatchObject({ status: "failed", error: "computer_tools" });
});
