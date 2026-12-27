import { afterEach, expect, setSystemTime, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import { ProviderError } from "@agenteschat/providers";
import {
  ACCOUNT_OPENED_JOB,
  agentStatuses,
  answerQuestion,
  type Brain,
  type BrainEvent,
  type BrainPlan,
  type BrainTurn,
  cancelUsageQueue,
  clearPlanLimits,
  createAgent,
  createAgentRuns,
  createAskUserToolSource,
  createJobHandlers,
  createRoutine,
  decideApproval,
  drainOutbox,
  enqueue,
  executeToolForRun,
  insertMessage,
  listMessages,
  listRuns,
  loadAgentStatuses,
  type MachineStatus,
  notePlanLimit,
  openPersonAgentDm,
  PLAN_ANSWER_TOOL,
  pauseContinuesPastPlan,
  postPersonMessage,
  RESUME_AFTER_MS,
  resumePlanWaits,
  runErrorDetail,
  runRoutineNow,
  STAND_IN_LINE,
  setAccountServes,
  setAgentBrain,
  setPlanKeyFallback,
  thinkingAgent,
  usageQueue,
  wakeAgentUsageWaits,
  wakeParkedWithRoom,
} from "../src";
import { runAsker } from "../src/ai-accounts/reply";
import { agentAiState, rightHandWorkAi } from "../src/ai-status";
import { deliverNotice } from "../src/delivery";
import { type AccountSwitch, movedAccountPlan, nextAccountPlan } from "../src/spill";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** ADR 0041 §6: at its plan's limit a run goes on with the next account of the workspace's order. */

let f: Fixture;
afterEach(() => {
  clearPlanLimits();
  const fx: Fixture | undefined = f;
  f = undefined as unknown as Fixture;
  return fx?.close();
});

const OWN1 = "0193eeee-0000-4000-8000-00000000a001";
const OWN2 = "0193eeee-0000-4000-8000-00000000a002";
const OWN3 = "0193eeee-0000-4000-8000-00000000a003";
const WALTER_ALL = "0193eeee-0000-4000-8000-00000000b001";
const WALTER_ONLY = "0193eeee-0000-4000-8000-00000000b002";
const WALTER_SOLO = "0193eeee-0000-4000-8000-00000000b003";

const later = (ms: number) => new Date(Date.now() + ms);
const iso = (ms: number) => later(ms).toISOString();
const reading = (used: number, resetsAt = iso(3600_000)) => ({
  windows: [{ kind: "five_hour", usedPercent: used, resetsAt }],
  source: "turn",
  at: new Date().toISOString(),
});

const statusOf = (id: string, online = true): MachineStatus => ({
  id,
  orgId: "org",
  name: "MacBook",
  online,
  execAllowed: true,
  os: "darwin",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: { claude: { version: "2.1.318", loggedIn: true }, detectedAt: new Date().toISOString() },
});

/** The agent on Claude Code with its owner's account `OWN1`, on a computer where Walter connected accounts too. */
async function world(over: Partial<typeof schema.agents.$inferInsert> = {}, options: Parameters<typeof setup>[0] = {}) {
  f = await setup(options);
  const fx = f;
  const deps = { db: fx.db, pubsub: fx.pubsub, publicUrl: "https://agentes.chat" };
  const { machineId } = await pairMachine(deps, fx.owner.id, fx.org.id, {
    name: "MacBook",
    hostname: "mac",
    os: "darwin",
    arch: "arm64",
    version: "0.8.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/Users/w/agentes",
    exec: true,
  });
  const walter = await addMember(fx.db, fx.org.id, "member", "walter");
  const account = async (
    id: string,
    createdBy: string,
    more: Partial<typeof schema.machineAccounts.$inferInsert> = {},
  ) => {
    await fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: `Conta ${id.slice(-4)}`,
      status: "active",
      createdBy,
      shared: true,
      ...more,
    });
  };
  await account(OWN1, fx.owner.id);
  await fx.db
    .update(schema.agents)
    .set({ machineId, brain: "claude_code", brainModel: "sonnet", brainAccountId: OWN1, ...over })
    .where(eq(schema.agents.id, fx.agent.id));
  const usage = (id: string, used: number, resetsAt?: string) =>
    fx.db
      .update(schema.machineAccounts)
      .set({ usage: reading(used, resetsAt) as never })
      .where(eq(schema.machineAccounts.id, id));
  return { fx, machineId, walter, account, usage };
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

const handlersWith = (fx: Fixture, brain: Brain, online = true) =>
  createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, online) },
    planLimitGraceMs: 50,
    signInLookWaitMs: 300,
  });

const ask = (fx: Fixture, body = "@dev oi") =>
  postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, { body });

const notes = async (fx: Fixture, code: string) =>
  (await listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id)).filter((m) => m.meta.bodyCode === code);

const runs = (fx: Fixture) => fx.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);

type Moved = {
  accountMove?: { from: string; to: string; lentBy?: string; tried: string[] };
  accountSwitch?: AccountSwitch;
};
const moveOf = (run: { transcript: unknown } | undefined) => (run?.transcript as Moved | undefined)?.accountMove;
const switchOf = (run: { transcript: unknown } | undefined) => (run?.transcript as Moved | undefined)?.accountSwitch;
/** A move is quiet in the chat: no line of the run ever says it. */
const movedLines = async (fx: Fixture) =>
  (await listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id)).filter((m) =>
    String(m.meta.bodyCode ?? "").startsWith("plan_account_moved"),
  );

const agentRow = async (fx: Fixture) =>
  (await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id)))[0];

const answers: BrainEvent[] = [
  { type: "usage", input: 100, output: 10, source: "plan", model: "sonnet" },
  { type: "done", text: "Feito." },
];

test("an account at its limit before the turn: the next account of its owner answers, once said, the agent's own unchanged", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));

  expect(seen.map((t) => t.account?.id)).toEqual([OWN2]);
  // A fresh session there: the one before lives in the other account's folder.
  expect(seen[0]?.session?.resume).toBe(false);
  const [run] = await runs(fx);
  expect(run?.status).toBe("done");
  expect(moveOf(run)).toEqual({ from: OWN1, to: OWN2, tried: [OWN1, OWN2] });
  expect(switchOf(run)).toEqual({
    from: { id: OWN1, name: "Conta a001" },
    to: { id: OWN2, name: "Conta a002" },
    cause: "limit",
  });
  expect(await movedLines(fx)).toHaveLength(0);
  const said = await listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id);
  // Only the reply is the run's message: the apps keep its working row until then.
  expect(said.filter((m) => m.agentRunId === run?.id).map((m) => m.body)).toEqual(["Feito."]);
  // Atividade and the run's details say it.
  const [listed] = await listRuns(fx.db, fx.owner.id, fx.org.id, { runId: run?.id ?? "" });
  expect(listed?.accountSwitch).toEqual(switchOf(run) ?? null);
  // The move belongs to the run: the agent still thinks with its own account.
  expect((await agentRow(fx))?.brainAccountId).toBe(OWN1);
  // The account that did the work is the one its usage names.
  const records = await fx.db
    .select()
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.runId, run?.id ?? ""));
  expect(records.map((r) => r.brainAccountId)).toEqual([OWN2]);

  // Its own account back with room: the next run starts there again, with no line.
  await usage(OWN1, 10);
  clearPlanLimits();
  await ask(fx, "@dev e agora?");
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2, OWN1]);
  expect(switchOf((await runs(fx))[1])).toBeUndefined();
});

test("its account thinking for all the runs it takes at once: a fresh run goes on with the next one with a free slot, else waits", async () => {
  const { fx, machineId, account } = await world();
  await account(OWN2, fx.owner.id);
  // Another agent's runs think on the accounts.
  const ops = await createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    { name: "Ops", handle: "ops", role: "Infra", instructions: "", credentialId: fx.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const working = async (key: string) => {
    const id = Bun.randomUUIDv7();
    await fx.db.insert(schema.agentRuns).values({
      id,
      orgId: fx.org.id,
      agentId: ops.id,
      channelId: fx.general.id,
      threadRootId: id,
      triggerMessageId: id,
      trigger: "mention",
      hop: 2,
      status: "running",
      heartbeatAt: new Date(),
      transcript: { roomAsk: { machineId, at: Date.now() - 60_000, signIn: key } },
    });
  };
  await working(OWN1);
  const { brain, seen } = scripted(() => answers);
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    signInConcurrency: 1,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await ask(fx);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2]);
  const first = (await runs(fx)).find((r) => r.agentId === fx.agent.id);
  expect(first?.status).toBe("done");
  expect(switchOf(first)?.cause).toBe("busy");
  expect(await movedLines(fx)).toHaveLength(0);

  // Both busy: it waits for its own, with no move.
  await working(OWN2);
  await ask(fx, "@dev de novo");
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(1);
  const waiting = (await runs(fx)).find((r) => r.agentId === fx.agent.id && r.id !== first?.id);
  expect(waiting?.status).toBe("waiting_input");
  expect(waiting?.transcript).toMatchObject({ waitingForBrain: { code: "busy" }, signInWait: { key: OWN1 } });
  expect(moveOf(waiting)).toBeUndefined();
});

test("its computer's own sign-in thinking for all the runs it takes at once: a fresh run goes on with an account with a free slot", async () => {
  const { fx, machineId } = await world({ brainAccountId: null });
  const ops = await createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    { name: "Ops", handle: "ops", role: "Infra", instructions: "", credentialId: fx.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const id = Bun.randomUUIDv7();
  await fx.db.insert(schema.agentRuns).values({
    id,
    orgId: fx.org.id,
    agentId: ops.id,
    channelId: fx.general.id,
    threadRootId: id,
    triggerMessageId: id,
    trigger: "mention",
    hop: 2,
    status: "running",
    heartbeatAt: new Date(),
    transcript: { roomAsk: { machineId, at: Date.now() - 60_000, signIn: "own" } },
  });
  const { brain, seen } = scripted(() => answers);
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    signInConcurrency: 1,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await ask(fx);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1]);
  const [run] = (await runs(fx)).filter((r) => r.agentId === fx.agent.id);
  expect(run?.status).toBe("done");
  expect(switchOf(run)).toMatchObject({ from: { id: "own" }, to: { id: OWN1 }, cause: "busy" });
});

test("its account busy, the next one at its pause line: the run waits for its own rather than move there", async () => {
  const { fx, machineId, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN2, 99);
  const ops = await createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    { name: "Ops", handle: "ops", role: "Infra", instructions: "", credentialId: fx.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const id = Bun.randomUUIDv7();
  await fx.db.insert(schema.agentRuns).values({
    id,
    orgId: fx.org.id,
    agentId: ops.id,
    channelId: fx.general.id,
    threadRootId: id,
    triggerMessageId: id,
    trigger: "mention",
    hop: 2,
    status: "running",
    heartbeatAt: new Date(),
    transcript: { roomAsk: { machineId, at: Date.now() - 60_000, signIn: OWN1 } },
  });
  const { brain, seen } = scripted(() => answers);
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    signInConcurrency: 1,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await ask(fx);
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(0);
  const waiting = (await runs(fx)).find((r) => r.agentId === fx.agent.id);
  expect(waiting?.transcript).toMatchObject({ waitingForBrain: { code: "busy" }, signInWait: { key: OWN1 } });
  expect(moveOf(waiting)).toBeUndefined();
});

test("a run for someone besides the agent's owner goes on only with an account whose Atender todos takes them", async () => {
  const { fx, machineId, walter, account, usage } = await world();
  await account(WALTER_ALL, walter.id, { useOrder: 0 });
  await account(OWN2, fx.owner.id, { useOrder: 1, replyMode: "everyone" });
  await usage(OWN1, 100);
  const agent = await agentRow(fx);
  if (!agent) throw new Error("no agent");
  const plan: BrainPlan = {
    kind: "claude_code",
    model: "sonnet",
    session: { id: "s1", resume: true, machineId, cwd: "" },
    account: { id: OWN1, label: "Conta a001", status: "active" },
  };
  const deps = { db: fx.db, machines: { status: async (id: string) => statusOf(id) } };
  // The agent's owner asks: Walter's account answers them by its place.
  expect((await nextAccountPlan(deps, agent, plan, [OWN1, OWN2])).plan?.account?.id).toBe(WALTER_ALL);
  // Walter asks someone else's agent: the owner's account that answers everyone first, then his own (it always
  // answers him), lent to the run.
  const asked = await nextAccountPlan(deps, agent, plan, [OWN1], { asker: walter.id });
  expect(asked.plan?.account?.id).toBe(OWN2);
  expect(await nextAccountPlan(deps, agent, plan, [OWN1, OWN2], { asker: walter.id })).toMatchObject({
    plan: { account: { id: WALTER_ALL } },
    lentBy: walter.id,
  });
  expect(await movedAccountPlan(deps, agent, plan, WALTER_ALL, null, walter.id)).not.toBeNull();
  expect(await movedAccountPlan(deps, agent, plan, OWN2, null, walter.id)).not.toBeNull();
  // Someone else asks: Walter's account answers only him, so it is passed over.
  const ana = await addMember(fx.db, fx.org.id, "member", "ana");
  expect(await nextAccountPlan(deps, agent, plan, [OWN1, OWN2], { asker: ana.id })).toMatchObject({ plan: null });
  expect(await movedAccountPlan(deps, agent, plan, WALTER_ALL, null, ana.id)).toBeNull();
});

test("the order: the owner's own accounts first, then others that serve everyone by their place; never an owner-only one", async () => {
  const { fx, machineId, walter, account, usage } = await world();
  await account(WALTER_ONLY, walter.id, { serves: "owner", useMode: "owner", useOrder: 0 });
  await account(WALTER_ALL, walter.id, { useOrder: 1 });
  await account(WALTER_SOLO, walter.id, { shared: false, useOrder: 0 });
  await account(OWN2, fx.owner.id, { useOrder: 7 });
  await account(OWN3, fx.owner.id, { useOrder: 3 });
  // A login for one agent that another agent thinks with is that agent's.
  await fx.db.insert(schema.agents).values({
    orgId: fx.org.id,
    name: "Atlas",
    handle: "atlas",
    model: "claude-sonnet-4-5",
    machineId,
    brain: "claude_code",
    brainAccountId: WALTER_SOLO,
  });
  await usage(OWN1, 100);
  const agent = await agentRow(fx);
  if (!agent) throw new Error("no agent");
  const plan: BrainPlan = {
    kind: "claude_code",
    model: "sonnet",
    session: { id: "s1", resume: true, machineId, cwd: "" },
    account: { id: OWN1, label: "Conta a001", status: "active" },
  };
  const deps = { db: fx.db, machines: { status: async (id: string) => statusOf(id) } };
  const order: string[] = [];
  let tried = [OWN1];
  for (;;) {
    const next = await nextAccountPlan(deps, agent, plan, tried);
    if (!next.plan?.account) {
      // The four it went through count as the chain, with its own account's reset.
      expect(next).toMatchObject({ plan: null, chain: 4, resetsAt: expect.any(String) });
      break;
    }
    order.push(next.plan.account.id);
    if (next.plan.account.id === WALTER_ALL) expect(next.lentBy).toBe(walter.id);
    else expect(next.lentBy).toBeNull();
    // A fresh session on the same computer.
    expect(next.plan.session).toMatchObject({ machineId, resume: false });
    expect(next.plan.session?.id).not.toBe("s1");
    tried = [...tried, next.plan.account.id];
  }
  expect(order).toEqual([OWN3, OWN2, WALTER_ALL]);

  // Pinned to its own account ("Só esta conta"): it never moves.
  expect(await nextAccountPlan(deps, { ...agent, brainAccountPinned: true }, plan, [OWN1])).toEqual({
    plan: null,
    chain: 0,
  });
  // Antigravity's accounts never rotate among themselves (Google forbids it): only on to another maker's. A key
  // account isn't a subscription.
  expect(await nextAccountPlan(deps, agent, { ...plan, kind: "antigravity" }, [OWN1])).toMatchObject({
    plan: { kind: "claude_code", account: { id: OWN3 } },
  });
  expect(await nextAccountPlan(deps, agent, { ...plan, kind: "grok" }, [OWN1])).toEqual({ plan: null, chain: 0 });
  expect(
    await nextAccountPlan(
      deps,
      agent,
      { ...plan, account: { id: OWN1, label: "Conta a001", status: "active", provider: "zai" } },
      [OWN1],
    ),
  ).toEqual({ plan: null, chain: 0 });
});

test("Codex accounts go on within Codex; another login of the same seat is never the next", async () => {
  const { fx, machineId, account } = await world();
  await fx.db
    .update(schema.machineAccounts)
    .set({ kind: "codex", email: "joao@example.com" })
    .where(eq(schema.machineAccounts.id, OWN1));
  await account(OWN2, fx.owner.id, { kind: "codex", email: "JOAO@example.com" });
  await account(OWN3, fx.owner.id, { kind: "codex", email: "ada@example.com" });
  await account(WALTER_ALL, fx.owner.id, { email: "walter@example.com" });
  const agent = await agentRow(fx);
  if (!agent) throw new Error("no agent");
  const plan: BrainPlan = {
    kind: "codex",
    session: { id: "s1", resume: true, machineId, cwd: "" },
    account: { id: OWN1, label: "Conta a001", status: "active" },
  };
  const status = async (id: string): Promise<MachineStatus> => ({
    ...statusOf(id),
    executors: { codex: { version: "0.200.0" }, detectedAt: new Date().toISOString() },
  });
  const next = await nextAccountPlan({ db: fx.db, machines: { status } }, agent, plan, [OWN1]);
  expect(next.plan?.account?.id).toBe(OWN3);
});

test("an account whose usage is unknown is tried; refused, the next one answers, with one line", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await account(OWN3, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = scripted((n) =>
    n === 0 ? [{ type: "error", code: "plan_limit", message: "You've hit your limit", worked: false }] : answers,
  );
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2, OWN3]);
  // Each in a session of its own.
  expect(seen[1]?.session?.id).not.toBe(seen[0]?.session?.id);
  const [run] = await runs(fx);
  expect(run?.status).toBe("done");
  expect(moveOf(run)).toEqual({ from: OWN1, to: OWN3, tried: [OWN1, OWN2, OWN3] });
  // The first account it left, the last it moved to.
  expect(switchOf(run)).toMatchObject({ from: { id: OWN1 }, to: { id: OWN3 } });
  expect(await movedLines(fx)).toHaveLength(0);
});

test("every account refusing: each is tried once, then the run waits for the plan, never in a loop", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await account(OWN3, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = scripted(() => [
    { type: "error", code: "plan_limit", message: "You've hit your limit", worked: false },
  ]);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2, OWN3]);
  const [run] = await runs(fx);
  expect(run?.status).toBe("waiting_input");
  const [all] = await notes(fx, "plan_limit_all_wait");
  expect(all?.meta.bodyParams).toMatchObject({ accounts: "3", plan: "Claude" });
  // Its next claim starts on its own account again.
  expect(moveOf(run)).toBeUndefined();
});

test("asked to try now with two accounts in the order: one turn asks the first again, whichever refused each run last", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = scripted(() => [
    { type: "limit", resetsAt: iso(3600_000) },
    { type: "error", code: "plan_limit", message: "You've hit your limit", worked: false },
  ]);
  const handlers = handlersWith(fx, brain);
  // Four conversations, each refused by the second account, so they wait under its key.
  for (let i = 0; i < 4; i++) {
    const { id: threadId } = await postPersonMessage(fx, fx.owner.id, fx.org.id, fx.general.id, { body: `topic ${i}` });
    await postPersonMessage(fx, fx.owner.id, fx.org.id, fx.general.id, { body: "@dev oi", threadId });
    clearPlanLimits();
    await drainOutbox(fx.db, handlers);
  }
  const parked = await runs(fx);
  expect(parked.map((r) => [r.status, moveOf(r)])).toEqual(Array(4).fill(["waiting_input", undefined]));
  const asked = async () =>
    (await runs(fx)).filter((r) => (r.transcript as { usageWait?: { asked?: unknown } }).usageWait?.asked).length;
  const before = seen.length;

  expect(await resumePlanWaits(fx, fx.owner.id, fx.org.id, fx.agent.id, Date.now(), { limitsOnly: true })).toBe(4);
  expect(await asked()).toBe(4);
  // The first in line alone, then each of the others at its turn.
  for (let i = 0; i < 4; i++) {
    await drainOutbox(fx.db, handlers);
    await fx.db.update(schema.outbox).set({ nextAttemptAt: new Date() }).where(eq(schema.outbox.status, "pending"));
  }
  const turns = seen.slice(before).map((t) => t.account?.id);
  expect(turns.filter((id) => id === OWN1)).toHaveLength(1);
  // Refused, the run may look at the next account, once too.
  expect(turns.length).toBeLessThanOrEqual(2);
  expect(await asked()).toBe(0);
}, 60_000);

test("every account at its limit: the run waits until the first of them resets, and says how many", async () => {
  const { fx, walter, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await account(WALTER_ALL, walter.id);
  const first = iso(3600_000);
  await usage(OWN1, 100, iso(3 * 3600_000));
  await usage(OWN2, 100, iso(2 * 3600_000));
  await usage(WALTER_ALL, 100, first);
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(0);
  const [run] = await runs(fx);
  expect(run?.status).toBe("waiting_input");
  const wait = (
    run?.transcript as { waitingForBrain?: { code: string; resetsAt?: string; until?: string } } | undefined
  )?.waitingForBrain;
  expect(wait).toMatchObject({ code: "plan_limit", resetsAt: first });
  expect(Date.parse(wait?.until ?? "")).toBe(Date.parse(first) + RESUME_AFTER_MS);
  const [all, ...more] = await notes(fx, "plan_limit_all_wait");
  expect(more).toHaveLength(0);
  expect(all?.meta.bodyParams).toMatchObject({ accounts: "3", plan: "Claude" });
  expect(all?.meta.usageWait).toMatchObject({ resetsAt: first });
  expect(await movedLines(fx)).toHaveLength(0);
  // The agent's line says the whole order waits, until the first reset.
  expect(await usageQueue(fx.db, fx.owner.id, fx.org.id, fx.agent.id)).toMatchObject({
    reason: "plan",
    chain: 3,
    resetsAt: first,
  });
});

test("every account at its limit with Continuar com a chave de API on: the workspace's key answers instead of waiting", async () => {
  const { fx, walter, account, usage } = await world();
  await account(WALTER_ALL, walter.id);
  await usage(OWN1, 100);
  await usage(WALTER_ALL, 100);
  await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, true);
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(0);
  const [run] = await runs(fx);
  expect(run).toMatchObject({ status: "done", brain: "model" });
  expect(await notes(fx, "plan_limit_all_wait")).toHaveLength(0);
  // The move is the run's: the agent keeps its own account as its first choice.
  expect((await agentRow(fx))?.brainAccountId).toBe(OWN1);
});

test("every account at its limit with the key on and Automático as its API model: the key answers on the workspace's model for the tier", async () => {
  const { fx, usage } = await world({ model: "auto" });
  await fx.db
    .insert(schema.organizationSettings)
    .values({ orgId: fx.org.id, autoModels: { anthropic: { medium: "claude-haiku-5-5" } } })
    .onConflictDoUpdate({
      target: schema.organizationSettings.orgId,
      set: { autoModels: { anthropic: { medium: "claude-haiku-5-5" } } },
    });
  await usage(OWN1, 100);
  await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, true);
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(0);
  const [run] = await runs(fx);
  expect(run).toMatchObject({ status: "done", brain: "model" });
  const used = await fx.db
    .select()
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.runId, run?.id ?? ""));
  expect(used.map((u) => u.model)).toContain("claude-haiku-5-5");
  expect(await notes(fx, "plan_limit_wait")).toHaveLength(0);
});

test("every account at its limit with Continuar com a chave de API on and the key out of credit: the run waits for the plan, never failed on that key", async () => {
  const { fx, usage } = await world(
    {},
    { reply: () => new ProviderError("no prepaid credit left at the provider", false, 402) },
  );
  await usage(OWN1, 100);
  await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, true);
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(0);
  const [run] = await runs(fx);
  // As with the key off: the agent thinks with its plan, so the key's refusal is nobody's error to read.
  expect(run).toMatchObject({ status: "waiting_input", error: null, brain: "claude_code" });
  const kept = run?.transcript as { fallback?: unknown; standInRefused?: boolean; usageWait?: unknown };
  expect(kept.fallback).toBeUndefined();
  expect(kept.standInRefused).toBe(true);
  expect(kept.usageWait).toBeDefined();
  expect(await notes(fx, "plan_limit_wait")).toHaveLength(1);
});

test("an agent pinned to its account waits for it, as before", async () => {
  const { fx, account, usage } = await world({ brainAccountPinned: true });
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(0);
  expect((await runs(fx))[0]?.status).toBe("waiting_input");
  expect(await notes(fx, "plan_limit_wait")).toHaveLength(1);
  expect(await movedLines(fx)).toHaveLength(0);
});

/**
 * The computer's own Claude Code sign-in's reading, as its runner reports it (`executors.ownUsage`); `extra`: with that
 * plan's paid extra usage open.
 */
async function ownReading(fx: Fixture, machineId: string, used: number, resetsAt?: string, extra = false) {
  const [m] = await fx.db.select().from(schema.machines).where(eq(schema.machines.id, machineId));
  const read = reading(used, resetsAt);
  const usage = extra
    ? { ...read, windows: [...read.windows, { kind: "other", label: "Extra usage", usedPercent: 10 }] }
    : read;
  await fx.db
    .update(schema.machines)
    .set({ executors: { ...m?.executors, ownUsage: { claude_code: usage as never } } })
    .where(eq(schema.machines.id, machineId));
}

test("on its computer's own sign-in at its limit, the run goes on with the order's accounts; the sign-in goes by its computer", async () => {
  const { fx, machineId } = await world({ brainAccountId: null });
  await ownReading(fx, machineId, 100);
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));

  expect(seen.map((t) => t.account?.id)).toEqual([OWN1]);
  expect(seen[0]?.session?.resume).toBe(false);
  const [run] = await runs(fx);
  expect(run?.status).toBe("done");
  expect(moveOf(run)).toEqual({ from: "own", to: OWN1, tried: ["own", OWN1] });
  expect(switchOf(run)).toEqual({
    from: { id: "own", name: "MacBook" },
    to: { id: OWN1, name: "Conta a001" },
    cause: "limit",
  });
  const [listed] = await listRuns(fx.db, fx.owner.id, fx.org.id, { runId: run?.id ?? "" });
  expect(listed?.accountSwitch).toEqual(switchOf(run) ?? null);
  // The move is the run's: the agent still thinks with its computer's own sign-in.
  expect((await agentRow(fx))?.brainAccountId).toBeNull();
});

test("on its computer's own sign-in, pinned: the run waits for that sign-in, as on an account", async () => {
  const { fx, machineId } = await world({ brainAccountId: null, brainAccountPinned: true });
  await ownReading(fx, machineId, 100);
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(0);
  expect((await runs(fx))[0]?.status).toBe("waiting_input");
  expect(await notes(fx, "plan_limit_wait")).toHaveLength(1);
});

test("its computer's own sign-in and every account at their limit: the run waits for the first reset, the sign-in counted", async () => {
  const { fx, machineId, usage } = await world({ brainAccountId: null });
  const first = iso(3600_000);
  await ownReading(fx, machineId, 100, first);
  await usage(OWN1, 100, iso(2 * 3600_000));
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(0);
  const [run] = await runs(fx);
  expect(run?.status).toBe("waiting_input");
  expect((run?.transcript as { waitingForBrain?: unknown } | undefined)?.waitingForBrain).toMatchObject({
    code: "plan_limit",
    resetsAt: first,
  });
  const [all] = await notes(fx, "plan_limit_all_wait");
  expect(all?.meta.bodyParams).toMatchObject({ accounts: "2", plan: "Claude" });
});

test("signed out: the next account answers and the agent's state says with which; pinned, it fails with its card", async () => {
  const { fx, account } = await world();
  await account(OWN2, fx.owner.id);
  await fx.db.update(schema.machineAccounts).set({ status: "signed_out" }).where(eq(schema.machineAccounts.id, OWN1));
  const aiDeps = { db: fx.db, gateway: fx.gateway, machines: { status: async (id: string) => statusOf(id) } };
  const agent = await agentRow(fx);
  if (!agent) throw new Error("no agent");
  expect(await agentAiState(aiDeps, agent)).toEqual({
    state: "ready",
    signedOut: {
      accountId: OWN1,
      label: "Conta a001",
      machineId: agent.machineId ?? "",
      ownerUserId: fx.owner.id,
      via: "Conta a002",
    },
  });
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2]);
  const [moved] = await runs(fx);
  expect(moved?.status).toBe("done");
  expect(switchOf(moved)?.cause).toBe("signed_out");
  expect(await movedLines(fx)).toHaveLength(0);

  // Pinned to its account: it can't think, and says so where it was asked.
  await fx.db.update(schema.agents).set({ brainAccountPinned: true }).where(eq(schema.agents.id, fx.agent.id));
  expect(await agentAiState(aiDeps, { ...agent, brainAccountPinned: true })).toMatchObject({
    state: "no_ai",
    reason: "not_signed_in",
    signedOut: { accountId: OWN1, label: "Conta a001" },
  });
  await ask(fx, "@dev de novo");
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(1);
  const [, pinned] = await runs(fx);
  expect(pinned?.status).toBe("failed");
  expect(moveOf(pinned)).toBeUndefined();
});

test("its computer away: never a reason to move", async () => {
  const { fx, account } = await world();
  await account(OWN2, fx.owner.id);
  const { brain, seen } = scripted(() => answers);
  await ask(fx, "@dev de novo");
  await drainOutbox(fx.db, handlersWith(fx, brain, false));
  expect(seen).toHaveLength(0);
  const [offline] = await runs(fx);
  expect(offline?.status).toBe("waiting_input");
  expect(moveOf(offline)).toBeUndefined();
});

test("a provider failure on the turn never moves: the run fails on its own account", async () => {
  const { fx, account } = await world();
  await account(OWN2, fx.owner.id);
  const { brain, seen } = scripted(() => [{ type: "error", code: "cli_failed", message: "boom", retryable: false }]);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1]);
  expect(moveOf((await runs(fx))[0])).toBeUndefined();
});

for (const [cause, failure] of [
  ["an outage that may pass", { code: "claude_failed", message: "Overloaded", retryable: true }],
  [
    "a refused sign-in the runner's look keeps active",
    { code: "not_logged_in", message: "Please run /login", retryable: false },
  ],
  ["its computer dropping", { code: "machine_offline", message: "The computer is offline.", retryable: true }],
] as const) {
  test(`${cause}, found on the turn, never moves the run, though another account of its owner has room`, async () => {
    const { fx, account } = await world();
    // Both have answered before: a sign-in that never worked ends at once on its own.
    await fx.db
      .update(schema.machineAccounts)
      .set({ lastSuccessAt: new Date() })
      .where(eq(schema.machineAccounts.id, OWN1));
    await account(OWN2, fx.owner.id, { lastSuccessAt: new Date() });
    const { brain, seen } = scripted(() => [{ type: "error", ...failure }]);
    await ask(fx);
    await drainOutbox(fx.db, handlersWith(fx, brain)).catch(() => {});
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((t) => t.account?.id !== OWN1)).toEqual([]);
    const [run] = await runs(fx);
    expect(moveOf(run)).toBeUndefined();
    expect(await movedLines(fx)).toHaveLength(0);
  });
}

/** A turn that pushed, then its plan cut it at the limit. */
const pushThenCut: BrainEvent[] = [
  {
    type: "tool_call",
    id: "c1",
    name: "Bash",
    input: { command: "git push origin main" },
    executed: { content: "ok" },
  },
  { type: "limit", resetsAt: iso(3600_000) },
  { type: "error", code: "plan_limit", message: "You've hit your limit", worked: true },
];

test("a turn the plan cut after it worked goes on with the next account at once, told what it already ran", async () => {
  const { fx, account } = await world();
  await account(OWN2, fx.owner.id);
  const { brain, seen } = scripted((n) => (n === 0 ? pushThenCut : answers));
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1, OWN2]);
  expect(seen[1]?.session?.resume).toBe(false);
  expect(seen[1]?.session?.id).not.toBe(seen[0]?.session?.id);
  expect(await turnPrompt(fx)).toContain("do not repeat");
  expect(await turnPrompt(fx)).toContain("git push origin main");
  const [run] = await runs(fx);
  expect(run?.status).toBe("done");
  expect(moveOf(run)).toMatchObject({ from: OWN1, to: OWN2 });
  expect(switchOf(run)?.cause).toBe("limit");
  expect(await notes(fx, "plan_limit_cut")).toHaveLength(0);
  expect(await movedLines(fx)).toHaveLength(0);
});

test("a turn the plan cut after it worked, with no other account: it waits and the same session finishes it", async () => {
  const { fx } = await world();
  const { brain, seen } = scripted((n) => (n === 0 ? pushThenCut : answers));
  await ask(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1]);
  const [run] = await runs(fx);
  expect(run?.status).toBe("waiting_input");
  expect(moveOf(run)).toBeUndefined();
  expect(await notes(fx, "plan_limit_cut")).toHaveLength(1);

  clearPlanLimits();
  await drainOutbox(fx.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000) });
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1, OWN1]);
  expect(seen[1]?.session?.id).toBe(seen[0]?.session?.id ?? "");
});

test("the whole chain mid-work: each account's plan cuts the turn, then the workspace's key finishes it, told what ran", async () => {
  const { fx, walter, account } = await world();
  await account(WALTER_ALL, walter.id);
  await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, true);
  const { brain, seen } = scripted(() => pushThenCut);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1, WALTER_ALL]);
  const [run] = await runs(fx);
  expect(run).toMatchObject({ status: "done", brain: "model" });
  expect(await notes(fx, "plan_limit_cut")).toHaveLength(0);
  expect(await notes(fx, "plan_limit_all_wait")).toHaveLength(0);
  const said = JSON.stringify((run?.transcript as { messages?: unknown[] } | undefined)?.messages ?? []);
  expect(said).toContain("do not repeat");
  expect(said).toContain("git push origin main");
  expect((await agentRow(fx))?.brainAccountId).toBe(OWN1);
});

test("a turn that finds its sign-in ended goes on with the next account once the runner's look signs it out", async () => {
  const { fx, account } = await world();
  await fx.db
    .update(schema.machineAccounts)
    .set({ lastSuccessAt: new Date() })
    .where(eq(schema.machineAccounts.id, OWN1));
  await account(OWN2, fx.owner.id, { lastSuccessAt: new Date() });
  const { brain, seen } = scripted((n) => {
    if (n > 0) return answers;
    // The runner's check after the refusal finds the sign-in ended, a moment after the turn failed.
    setTimeout(() => {
      void fx.db
        .update(schema.machineAccounts)
        .set({ status: "signed_out" })
        .where(eq(schema.machineAccounts.id, OWN1))
        .then(() => {});
    }, 50);
    return [{ type: "error", code: "not_logged_in", message: "Please run /login", retryable: false }];
  });
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1, OWN2]);
  const [run] = await runs(fx);
  expect(run?.status).toBe("done");
  expect(switchOf(run)?.cause).toBe("signed_out");
  expect(await movedLines(fx)).toHaveLength(0);
});

test("a run that moved resumes on the account it moved to, in its session there", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100, iso(5 * 3600_000));
  // On the next account the plan cuts the turn after it worked: it waits there, for that account.
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          { type: "usage", input: 100, output: 10, source: "plan", model: "sonnet" },
          { type: "tool_call", id: "c1", name: "Bash", input: { command: "ls" }, executed: { content: "ok" } },
          { type: "limit", resetsAt: iso(3600_000) },
          { type: "error", code: "plan_limit", message: "You've hit your limit", worked: true },
        ]
      : answers,
  );
  await ask(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  const [parked] = await runs(fx);
  expect(parked?.status).toBe("waiting_input");
  expect(moveOf(parked)?.to).toBe(OWN2);
  // Its line names the account it waits on: the one it moved to, not the agent's own.
  expect(await usageQueue(fx.db, fx.owner.id, fx.org.id, fx.agent.id)).toMatchObject({
    reason: "plan",
    account: { id: OWN2, label: "Conta a002" },
    chain: null,
  });

  clearPlanLimits();
  await drainOutbox(fx.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000) });
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2, OWN2]);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  expect((await runs(fx))[0]?.status).toBe("done");
  expect(switchOf((await runs(fx))[0])).toMatchObject({ from: { id: OWN1 }, to: { id: OWN2 } });
  expect(await movedLines(fx)).toHaveLength(0);
  expect((await agentRow(fx))?.brainAccountId).toBe(OWN1);
});

test("the next run in a conversation back on its own account starts a fresh session: the other account's folder holds the last one", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = scripted(() => answers);
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, fx.agent.id);
  const say = (body: string) =>
    postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body });
  await say("oi");
  await drainOutbox(fx.db, handlersWith(fx, brain));
  await usage(OWN1, 10);
  clearPlanLimits();
  await say("e agora?");
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2, OWN1]);
  expect(seen[1]?.session?.resume).toBe(false);
  expect(seen[1]?.session?.id).not.toBe(seen[0]?.session?.id ?? "");
});

/** Asks in the owner's DM with the agent, one at a time: each one's turn, as the brain got it. */
async function asksInDm(fx: Fixture, brain: Brain, seen: BrainTurn[]) {
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, fx.agent.id);
  return async (body: string) => {
    const before = seen.length;
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body });
    await drainOutbox(fx.db, handlersWith(fx, brain));
    return seen.slice(before).map((t) => ({ account: t.account?.id, id: t.session?.id, resume: t.session?.resume }));
  };
}

test("asks moved to the same account go on in its session there, by the rules an ask that never moved keeps one", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = scripted(() => answers);
  const say = await asksInDm(fx, brain, seen);
  const [first] = await say("oi");
  expect(first).toMatchObject({ account: OWN2, resume: false });
  expect(await say("e agora?")).toEqual([{ account: OWN2, id: first?.id, resume: true }]);
  const [, second] = await runs(fx);
  expect(second?.brainSessionId).toBe(first?.id ?? "");
  expect(moveOf(second)).toMatchObject({ from: OWN1, to: OWN2 });

  // Edited instructions: a session keeps the ones it started with, so a new one starts.
  await fx.db
    .update(schema.agents)
    .set({ instructions: "Responda em uma linha." })
    .where(eq(schema.agents.id, fx.agent.id));
  const [edited] = await say("mais uma");
  expect(edited).toMatchObject({ account: OWN2, resume: false });
  expect(edited?.id).not.toBe(first?.id);

  // Older than an hour: a new one too.
  await fx.db
    .update(schema.agentRuns)
    .set({ finishedAt: later(-2 * 3600_000), updatedAt: later(-2 * 3600_000), createdAt: later(-2 * 3600_000) });
  await fx.db.update(schema.usageRecords).set({ createdAt: later(-2 * 3600_000) });
  expect(await say("voltei")).toMatchObject([{ account: OWN2, resume: false }]);
});

test("a moved ask never takes the session of the sign-in it left, nor one that missed what was said on another", async () => {
  const { fx, machineId, account, usage } = await world({ brainAccountId: null });
  await account(OWN2, fx.owner.id, { status: "signed_out" });
  const { brain, seen } = scripted(() => answers);
  const say = await asksInDm(fx, brain, seen);
  // On the computer's own sign-in, whose usage names no account.
  const [own] = await say("oi");
  expect(own).toMatchObject({ account: undefined, resume: false });
  await ownReading(fx, machineId, 100);
  const [moved] = await say("e agora?");
  expect(moved).toMatchObject({ account: OWN1, resume: false });
  expect(moved?.id).not.toBe(own?.id);

  // Another account answered in between: the session on the first one never read that exchange.
  await fx.db.update(schema.machineAccounts).set({ status: "active" }).where(eq(schema.machineAccounts.id, OWN2));
  await usage(OWN1, 100);
  expect(await say("e isto?")).toMatchObject([{ account: OWN2, resume: false }]);
  await usage(OWN1, 10);
  clearPlanLimits();
  const [back] = await say("e aquilo?");
  expect(back).toMatchObject({ account: OWN1, resume: false });
  expect(back?.id).not.toBe(moved?.id);
});

test("a moved ask that ended before its turn leaves no session of that account to the agent's own", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = scripted((n) =>
    n === 1 ? [{ type: "error", code: "brain_failed", message: "It could not start." }] : answers,
  );
  const say = await asksInDm(fx, brain, seen);
  const [first] = await say("oi");
  expect(await say("e agora?")).toMatchObject([{ account: OWN2, id: first?.id, resume: true }]);
  await usage(OWN1, 10);
  clearPlanLimits();
  const [back] = await say("e aquilo?");
  expect(back).toMatchObject({ account: OWN1, resume: false });
  expect(back?.id).not.toBe(first?.id);
});

test("a run that already worked moves into a fresh session, told what it ran, though the next account has a recent one here", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = scripted((n) => (n === 1 ? pushThenCut : answers));
  const say = await asksInDm(fx, brain, seen);
  const [first] = await say("oi");
  await usage(OWN1, 10);
  clearPlanLimits();
  const [cut, next] = await say("publique");
  expect(cut?.account).toBe(OWN1);
  expect(next).toMatchObject({ account: OWN2, resume: false });
  expect(next?.id).not.toBe(first?.id);
  const prompts = (await runs(fx)).map((r) => (r.transcript as { turnPrompt?: string }).turnPrompt ?? "");
  expect(prompts[1]).toContain("git push origin main");
});

/** A brain whose first turn runs `git push` and then asks the person a question: the run waits for the answer. */
function pushesThenAsks(fx: Fixture, machineId: string) {
  const seen: BrainTurn[] = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn) {
      seen.push({ ...turn, system: "", messages: [] });
      if (seen.length > 1) {
        yield* answers;
        return;
      }
      yield { type: "usage", input: 100, output: 10, source: "plan", model: "sonnet" };
      yield { type: "tool_call", id: "c1", name: "Bash", input: { command: "git push" }, executed: { content: "ok" } };
      const call = {
        id: "ask-1",
        name: "ask_user",
        input: { why: "I need a person's answer before I go on: this decides what I change next.", question: "Sigo?" },
      };
      const where = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
      yield {
        type: "tool_call",
        id: "ask-1",
        name: "ask_user",
        input: {},
        executed: await executeToolForRun(fx.jobDeps, where, call),
      };
      yield { type: "done", text: "" };
    },
  };
  return { brain, seen };
}

const answerTheQuestion = async (fx: Fixture) => {
  const [q] = await fx.db.select().from(schema.agentQuestions);
  await answerQuestion({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, q?.id ?? "", { text: "sim" });
};

const turnPrompt = async (fx: Fixture) =>
  ((await runs(fx))[0]?.transcript as { turnPrompt?: string } | undefined)?.turnPrompt ?? "";

test("a moved run that waited on a person goes back to its own account once it reset, told what it already ran", async () => {
  const { fx, machineId, account, usage } = await world({}, { askUser: true });
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = pushesThenAsks(fx, machineId);
  await ask(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  const [parked] = await runs(fx);
  expect(parked?.status).toBe("waiting_input");
  expect(moveOf(parked)?.to).toBe(OWN2);

  // Meanwhile the account it moved to is at its limit and its own reset: its own takes it, not a wait for the other.
  await usage(OWN2, 100, iso(5 * 3600_000));
  await usage(OWN1, 10);
  clearPlanLimits();
  await answerTheQuestion(fx);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2, OWN1]);
  const [done] = await runs(fx);
  expect(done?.status).toBe("done");
  expect(moveOf(done)).toBeUndefined();
  expect(await turnPrompt(fx)).toContain("Already done in this run, do not repeat: ");
  expect(await turnPrompt(fx)).toContain("git push");
});

test("a run moved off its computer's own sign-in that waited on a person goes back to that sign-in once it reset", async () => {
  const { fx, machineId, usage } = await world({ brainAccountId: null }, { askUser: true });
  await ownReading(fx, machineId, 100);
  const { brain, seen } = pushesThenAsks(fx, machineId);
  await ask(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  const [parked] = await runs(fx);
  expect(parked?.status).toBe("waiting_input");
  expect(moveOf(parked)?.to).toBe(OWN1);

  // Meanwhile the account it moved to is at its limit and the sign-in reset: the sign-in takes it, not a wait.
  await usage(OWN1, 100, iso(5 * 3600_000));
  await ownReading(fx, machineId, 10);
  clearPlanLimits();
  await answerTheQuestion(fx);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id ?? "own")).toEqual([OWN1, "own"]);
  const [done] = await runs(fx);
  expect(done?.status).toBe("done");
  expect(moveOf(done)).toBeUndefined();
  expect(await turnPrompt(fx)).toContain("Already done in this run, do not repeat: ");
  expect(await turnPrompt(fx)).toContain("git push");
});

test("every account limited after the run worked: when its own resets, the fresh session there is told what it ran", async () => {
  const { fx, machineId, account, usage } = await world({}, { askUser: true });
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = pushesThenAsks(fx, machineId);
  await ask(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  await usage(OWN2, 100, iso(3 * 3600_000));
  await usage(OWN1, 100, iso(3600_000));
  clearPlanLimits();
  await answerTheQuestion(fx);
  await drainOutbox(fx.db, handlers);
  const [parked] = await runs(fx);
  expect(parked?.status).toBe("waiting_input");
  expect(moveOf(parked)).toBeUndefined();

  await usage(OWN1, 10);
  clearPlanLimits();
  await drainOutbox(fx.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000) });
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2, OWN1]);
  expect(seen[1]?.session?.resume).toBe(false);
  expect(await turnPrompt(fx)).toContain("git push");
});

test("the teammate's account a run waits on stops serving it: the run wakes on its own account, told what it ran", async () => {
  const { fx, walter, account, usage } = await world();
  await account(WALTER_ALL, walter.id);
  await usage(OWN1, 100, iso(5 * 3600_000));
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          { type: "usage", input: 100, output: 10, source: "plan", model: "sonnet" },
          { type: "tool_call", id: "c1", name: "Bash", input: { command: "git push" }, executed: { content: "ok" } },
          { type: "limit", resetsAt: iso(5 * 24 * 3600_000) },
          { type: "error", code: "plan_limit", message: "You've hit your limit", worked: true },
        ]
      : answers,
  );
  await ask(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  expect(moveOf((await runs(fx))[0])).toMatchObject({ to: WALTER_ALL, lentBy: walter.id });
  // Two people's accounts often share a label: the details name whose it is.
  expect(switchOf((await runs(fx))[0])).toEqual({
    from: { id: OWN1, name: "Conta a001" },
    to: { id: WALTER_ALL, name: `Conta b001 (${walter.name})` },
    cause: "limit",
  });

  await usage(OWN1, 10);
  clearPlanLimits();
  await setAccountServes({ db: fx.db, pubsub: fx.pubsub }, walter.id, fx.org.id, WALTER_ALL, "owner");
  // Woken now, not at the end of that account's week.
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ALL, OWN1]);
  const [done] = await runs(fx);
  expect(done?.status).toBe("done");
  expect(moveOf(done)).toBeUndefined();
  expect(await turnPrompt(fx)).toContain("do not repeat: Bash (git push)");
});

test("its own account signed out while a moved run waits on a person: the account it moved to goes on with it", async () => {
  const { fx, machineId, account, usage } = await world({}, { askUser: true });
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const { brain, seen } = pushesThenAsks(fx, machineId);
  await ask(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  expect(moveOf((await runs(fx))[0])?.to).toBe(OWN2);
  await usage(OWN1, 10);
  clearPlanLimits();
  await fx.db.update(schema.machineAccounts).set({ status: "signed_out" }).where(eq(schema.machineAccounts.id, OWN1));
  await answerTheQuestion(fx);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2, OWN2]);
  const [done] = await runs(fx);
  expect(done?.status).toBe("done");
});

test("the account a run moved to stops serving it while it waits on a person: its own account goes on, told what it ran", async () => {
  const { fx, machineId, walter, account, usage } = await world({}, { askUser: true });
  await account(WALTER_ALL, walter.id);
  await usage(OWN1, 100);
  const { brain, seen } = pushesThenAsks(fx, machineId);
  await ask(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  expect(moveOf((await runs(fx))[0])?.to).toBe(WALTER_ALL);
  await usage(OWN1, 10);
  clearPlanLimits();
  await setAccountServes({ db: fx.db, pubsub: fx.pubsub }, walter.id, fx.org.id, WALTER_ALL, "owner");
  await answerTheQuestion(fx);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ALL, OWN1]);
  expect(seen[1]?.session?.resume).toBe(false);
  expect(await turnPrompt(fx)).toContain("Already done in this run, do not repeat: ");
});

test("only logins shared between agents take a run, never a one-agent login; its own takes it back whatever its sharing", async () => {
  const { fx, machineId, account, usage } = await world();
  await account(OWN2, fx.owner.id, { shared: false });
  await account(OWN3, fx.owner.id);
  await usage(OWN1, 100);
  await fx.db.update(schema.machineAccounts).set({ shared: false }).where(eq(schema.machineAccounts.id, OWN1));
  const agent = await agentRow(fx);
  if (!agent) throw new Error("no agent");
  const deps = { db: fx.db, machines: { status: async (id: string) => statusOf(id) } };
  const on = (id: string): BrainPlan => ({
    kind: "claude_code",
    model: "sonnet",
    session: { id: "s1", resume: true, machineId, cwd: "" },
    account: { id, label: id, status: "active" },
  });
  const next = await nextAccountPlan(deps, agent, on(OWN1), [OWN1], { own: OWN1 });
  expect(next.plan?.account?.id).toBe(OWN3);
  await usage(OWN1, 10);
  await usage(OWN3, 100);
  const back = await nextAccountPlan(deps, agent, on(OWN3), [OWN3], { own: OWN1 });
  expect(back.plan?.account?.id).toBe(OWN1);
  // On resume a one-agent login no longer takes the run either.
  expect(await movedAccountPlan(deps, agent, on(OWN1), OWN2)).toBeNull();
  // On the account it moved to too, a person may ask past a reading that says it is full.
  expect((await movedAccountPlan(deps, agent, on(OWN1), OWN3))?.unavailable?.code).toBe("plan_limit");
  expect((await movedAccountPlan(deps, agent, on(OWN1), OWN3, null, null, true))?.unavailable).toBeUndefined();
});

test("long work past the line on its owner's plan goes on with a free account before paying for extra usage", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN2, 10);
  const extraOpen = {
    ...reading(99),
    windows: [...reading(99).windows, { kind: "other", label: "Extra usage", usedPercent: 10 }],
  };
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: extraOpen as never })
    .where(eq(schema.machineAccounts.id, OWN1));
  const { brain, seen } = scripted(() => answers);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2]);
  expect(moveOf((await runs(fx))[0])).toMatchObject({ from: OWN1, to: OWN2 });
});

/** A scheduled slot of a routine: long work by kind. */
async function scheduledSlot(fx: Fixture) {
  const deps = { db: fx.db, pubsub: fx.pubsub, context: fx.context };
  const routine = await createRoutine(deps, fx.owner.id, fx.org.id, {
    name: "Deploys",
    agentId: fx.agent.id,
    prompt: "Check the deploys.",
    target: { type: "channel", channelId: fx.general.id },
    trigger: { type: "schedule", phrase: "todo dia às 8h" },
  });
  await runRoutineNow(deps, fx.owner.id, fx.org.id, routine.id);
  await fx.db
    .update(schema.routineRuns)
    .set({ trigger: "schedule" })
    .where(eq(schema.routineRuns.routineId, routine.id));
}

test("long work at the pause line goes on with the next account under it, quietly, and pauses on the last", async () => {
  const { fx, walter, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await account(WALTER_ALL, walter.id);
  await usage(OWN1, 99);
  await usage(OWN2, 99);
  await usage(WALTER_ALL, 40);
  const { brain, seen } = scripted(() => answers);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ALL]);
  const [run] = await runs(fx);
  expect(run?.status).toBe("done");
  // Someone else's plan is lent to the run: its long work never spends that plan's paid extra usage.
  expect(moveOf(run)).toMatchObject({ to: WALTER_ALL, lentBy: walter.id });
  // A routine's run says nothing in the conversation.
  expect(await movedLines(fx)).toHaveLength(0);

  // Every account over the line: it pauses on its own.
  await usage(WALTER_ALL, 99);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(1);
  const [, paused] = await runs(fx);
  expect((paused?.transcript as { waitingForBrain?: { code: string } } | undefined)?.waitingForBrain?.code).toBe(
    "usage_pause",
  );
  expect(moveOf(paused)).toBeUndefined();
});

test("a paused run on a teammate's account it moved to never goes on into that plan's paid extra usage", async () => {
  const { fx, walter, account, usage } = await world();
  await account(WALTER_ALL, walter.id);
  await usage(OWN1, 99);
  await usage(WALTER_ALL, 99);
  const { brain } = scripted(() => answers);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  const [run] = await runs(fx);
  if (!run) throw new Error("no run");
  // The plan's window used up, its extra usage still open: the agent's owner's own plan may go on into it.
  const full = {
    ...reading(100),
    windows: [...reading(100).windows, { kind: "other", label: "Extra usage", usedPercent: 10 }],
  };
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: full as never })
    .where(eq(schema.machineAccounts.id, OWN1));
  expect(await pauseContinuesPastPlan(fx.db, fx.org.id, run.id)).toBeNull();
  // The same wait on the account it moved to, Walter's: lent, so it may not.
  const t = run.transcript as Record<string, unknown>;
  await fx.db
    .update(schema.agentRuns)
    .set({
      transcript: { ...t, accountMove: { from: OWN1, to: WALTER_ALL, lentBy: walter.id, tried: [OWN1, WALTER_ALL] } },
    })
    .where(eq(schema.agentRuns.id, run.id));
  expect(await pauseContinuesPastPlan(fx.db, fx.org.id, run.id)).toBe("extra_off");
});

test("long work at its own account's limit never moves onto an account past the pause line: it waits for its own", async () => {
  const { fx, walter, account, usage } = await world();
  await account(WALTER_ALL, walter.id);
  await usage(OWN1, 100, iso(5 * 3600_000));
  const pastLine = {
    ...reading(99),
    windows: [...reading(99).windows, { kind: "other", label: "Extra usage", usedPercent: 10 }],
  };
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: pastLine as never })
    .where(eq(schema.machineAccounts.id, WALTER_ALL));
  const { brain, seen } = scripted(() => answers);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(0);
  const [run] = await runs(fx);
  const waiting = (run?.transcript as { waitingForBrain?: { code: string; waitKey?: string } } | undefined)
    ?.waitingForBrain;
  expect(waiting?.code).toBe("plan_limit");
  expect(waiting?.waitKey).toContain(OWN1);
  expect(moveOf(run)).toBeUndefined();
});

/** A follow-through judge that sends a turn ending in "vou seguir" on to the next turn. */
const goesOn = {
  judge: (kind: string, _id: string, state: Record<string, unknown>) =>
    kind === "follow_through" ? (String(state.reply).includes("vou seguir") ? "continue" : "done") : undefined,
};

/**
 * Each of its first `turns` turns runs a step, puts the account it ran on at 99% of its week (`extra`: with that plan's
 * paid extra usage open), then says it goes on.
 */
function fillsTheWeek(fx: Fixture, turns = 1, extra = false) {
  const seen: BrainTurn[] = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn) {
      seen.push({ ...turn, system: "", messages: [] });
      if (seen.length > turns) {
        yield* answers;
        return;
      }
      await fx.db
        .update(schema.machineAccounts)
        .set({
          usage: {
            windows: [
              { kind: "seven_day", usedPercent: 99, resetsAt: iso(5 * 24 * 3600_000) },
              ...(extra ? [{ kind: "other", label: "Extra usage", usedPercent: 10 }] : []),
            ],
            source: "turn",
            at: new Date().toISOString(),
          } as never,
        })
        .where(eq(schema.machineAccounts.id, turn.account?.id ?? ""));
      const step = `step ${seen.length}`;
      yield { type: "usage", input: 100, output: 10, source: "plan", model: "sonnet" };
      yield { type: "tool_call", id: step, name: "Bash", input: { command: step }, executed: { content: "ok" } };
      yield { type: "done", text: `Fiz o ${step}, vou seguir.` };
    },
  };
  return { brain, seen };
}

test("long work moved onto a teammate's account that reaches the line there goes back into its own plan's extra usage", async () => {
  const { fx, walter, account, usage } = await world({}, goesOn);
  await account(WALTER_ALL, walter.id);
  await usage(WALTER_ALL, 40);
  const extraOpen = {
    ...reading(99, iso(3 * 3600_000)),
    windows: [...reading(99, iso(3 * 3600_000)).windows, { kind: "other", label: "Extra usage", usedPercent: 10 }],
  };
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: extraOpen as never })
    .where(eq(schema.machineAccounts.id, OWN1));
  const { brain, seen } = fillsTheWeek(fx);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  // A free account first, then its owner's paid extra usage, never a wait on the teammate's week.
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ALL, OWN1]);
  const [run] = await runs(fx);
  expect(run?.status).toBe("done");
  expect(moveOf(run)).toBeUndefined();
});

test("long work on its computer's own sign-in goes on with a free account first, then back into the sign-in's paid extra usage", async () => {
  const { fx, machineId, usage } = await world({ brainAccountId: null }, goesOn);
  await usage(OWN1, 40);
  await ownReading(fx, machineId, 99, iso(3 * 3600_000), true);
  const { brain, seen } = fillsTheWeek(fx);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  // Never a wait on the account's week while the sign-in's paid extra usage is open.
  expect(seen.map((t) => t.account?.id ?? "own")).toEqual([OWN1, "own"]);
  const [run] = await runs(fx);
  expect(run?.status).toBe("done");
  expect(moveOf(run)).toBeUndefined();
});

test("long work moved onto a teammate's account that reaches the line there waits for its own account's earlier reset", async () => {
  const { fx, walter, account, usage } = await world({}, goesOn);
  await account(WALTER_ALL, walter.id);
  await usage(WALTER_ALL, 40);
  await usage(OWN1, 99, iso(3 * 3600_000));
  const { brain, seen } = fillsTheWeek(fx);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ALL]);
  const [run] = await runs(fx);
  const waiting = (run?.transcript as { waitingForBrain?: { code: string; until?: string } } | undefined)
    ?.waitingForBrain;
  expect(waiting?.code).toBe("usage_pause");
  // Its next claim starts on its own account, at its own reset, not at the end of the teammate's week.
  expect(moveOf(run)).toBeUndefined();
  expect(Date.parse(waiting?.until ?? "")).toBeLessThan(Date.now() + 4 * 3600_000);
});

test("long work on a teammate's account it moved to stops at that plan's line, though its paid extra usage is open", async () => {
  const { fx, walter, account, usage } = await world({}, goesOn);
  await account(WALTER_ALL, walter.id);
  await usage(WALTER_ALL, 40);
  await usage(OWN1, 99, iso(3 * 3600_000));
  const { brain, seen } = fillsTheWeek(fx, 1, true);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  // One turn on Walter's account, then a wait: never a second turn there on Walter's paid extra usage.
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ALL]);
  const [run] = await runs(fx);
  expect((run?.transcript as { waitingForBrain?: { code: string } } | undefined)?.waitingForBrain?.code).toBe(
    "usage_pause",
  );
});

test("a run that moves twice in one claim: each fresh session is told what the run already ran", async () => {
  const { fx, account } = await world({}, goesOn);
  await account(OWN2, fx.owner.id);
  await account(OWN3, fx.owner.id);
  const refused: BrainEvent[] = [
    { type: "error", code: "plan_limit", message: "You've hit your limit", worked: false },
  ];
  const works = (command: string): BrainEvent[] => [
    { type: "usage", input: 100, output: 10, source: "plan", model: "sonnet" },
    { type: "tool_call", id: command, name: "Bash", input: { command }, executed: { content: "ok" } },
    { type: "done", text: `Rodei ${command}, vou seguir.` },
  ];
  const turns = [works("git push"), refused, works("git tag"), refused];
  const { brain, seen } = scripted((n) => turns[n] ?? answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1, OWN1, OWN2, OWN2, OWN3]);
  expect((await runs(fx))[0]?.status).toBe("done");
  const last = await turnPrompt(fx);
  expect(last).toContain("Already done in this run, do not repeat: ");
  expect(last).toContain("Bash(git tag)");
  // Told once, not once per move.
  expect(last.split("Already done in this run").length).toBe(2);
});

test("the first turn on the account a run moved to refused for room: the next claim's fresh session is still told what ran", async () => {
  const { fx, account } = await world({}, goesOn);
  await account(OWN2, fx.owner.id);
  const turns: BrainEvent[][] = [
    [
      { type: "usage", input: 100, output: 10, source: "plan", model: "sonnet" },
      { type: "tool_call", id: "c1", name: "Bash", input: { command: "git push" }, executed: { content: "ok" } },
      { type: "done", text: "Rodei git push, vou seguir." },
    ],
    [{ type: "error", code: "plan_limit", message: "You've hit your limit", worked: false }],
    [{ type: "error", code: "busy", message: "No room for another turn", retryable: true }],
  ];
  const { brain, seen } = scripted((n) => turns[n] ?? answers);
  await ask(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1, OWN1, OWN2]);
  await drainOutbox(fx.db, handlers, { now: later(60_000) });
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1, OWN1, OWN2, OWN2]);
  expect(seen[3]?.session?.resume).toBe(false);
  expect(await turnPrompt(fx)).toContain("Already done in this run, do not repeat: Bash(git push)");
});

test("the switch keeps the first account the run left, also when it moves again after every account was limited", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100, iso(3600_000));
  await usage(OWN2, 10);
  const refused: BrainEvent[] = [
    { type: "error", code: "plan_limit", message: "You've hit your limit", worked: false },
  ];
  const { brain, seen } = scripted((n) => (n === 0 ? refused : answers));
  await ask(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  const [parked] = await runs(fx);
  expect(moveOf(parked)).toBeUndefined();
  expect(switchOf(parked)).toMatchObject({ from: { id: OWN1 }, to: { id: OWN2 } });

  // Its own account still at its limit when it wakes: it moves again, without a second line.
  await usage(OWN1, 100, iso(5 * 3600_000));
  clearPlanLimits();
  await drainOutbox(fx.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000) });
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2, OWN2]);
  expect((await runs(fx))[0]?.status).toBe("done");
  expect(switchOf((await runs(fx))[0])).toMatchObject({ from: { id: OWN1 }, to: { id: OWN2 } });
  expect(await movedLines(fx)).toHaveLength(0);
});

test("long work at the pause line of a teammate's account records the switch, naming whose account it leaves and whose it takes", async () => {
  const { fx, walter, account, usage } = await world({}, goesOn);
  await account(WALTER_ALL, walter.id);
  await fx.db
    .update(schema.agents)
    .set({ brainAccountId: WALTER_ALL, brainAccountLentBy: walter.id })
    .where(eq(schema.agents.id, fx.agent.id));
  await usage(WALTER_ALL, 40);
  await usage(OWN1, 40);
  const { brain, seen } = fillsTheWeek(fx);
  // Ten minutes and more of work by its first turn's end: a conversation's run is long work from there.
  const long: Brain = {
    kind: "claude_code",
    async *run(turn, io) {
      yield* brain.run(turn, io);
      if (seen.length === 1) setSystemTime(later(11 * 60_000));
    },
  };
  try {
    await ask(fx);
    await drainOutbox(fx.db, handlersWith(fx, long));
  } finally {
    setSystemTime();
  }
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ALL, OWN1]);
  expect(switchOf((await runs(fx))[0])).toEqual({
    from: { id: WALTER_ALL, name: `Conta b001 (${walter.name})` },
    to: { id: OWN1, name: "Conta a001" },
    cause: "line",
  });
  expect(await movedLines(fx)).toHaveLength(0);
});

test("long work on a plan lent to its agent never goes back into that plan's paid extra usage from the account it moved to", async () => {
  const { fx, walter, account, usage } = await world({}, goesOn);
  await account(WALTER_ALL, walter.id);
  await fx.db
    .update(schema.agents)
    .set({ brainAccountId: WALTER_ALL, brainAccountLentBy: walter.id })
    .where(eq(schema.agents.id, fx.agent.id));
  const extraOpen = {
    ...reading(99, iso(3 * 3600_000)),
    windows: [...reading(99, iso(3 * 3600_000)).windows, { kind: "other", label: "Extra usage", usedPercent: 10 }],
  };
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: extraOpen as never })
    .where(eq(schema.machineAccounts.id, WALTER_ALL));
  await usage(OWN1, 40);
  const { brain, seen } = fillsTheWeek(fx);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1]);
  const [run] = await runs(fx);
  const waiting = (
    run?.transcript as { waitingForBrain?: { code: string; until?: string; waitKey?: string } } | undefined
  )?.waitingForBrain;
  expect(waiting?.code).toBe("usage_pause");
  // Never taken back to the lent plan for its extra usage: it pauses where it ran, until that plan's earlier reset.
  expect(waiting?.waitKey).toContain(OWN1);
  expect(moveOf(run)).toBeUndefined();
  expect(Date.parse(waiting?.until ?? "")).toBeLessThan(Date.now() + 4 * 3600_000);
});

test("long work whose turn the plan cut on the account it moved to stays there at the pause line: only that session may finish it", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100, iso(5 * 3600_000));
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          { type: "usage", input: 100, output: 10, source: "plan", model: "sonnet" },
          { type: "tool_call", id: "c1", name: "Bash", input: { command: "ls" }, executed: { content: "ok" } },
          { type: "limit", resetsAt: iso(3600_000) },
          { type: "error", code: "plan_limit", message: "You've hit your limit", worked: true },
        ]
      : answers,
  );
  await scheduledSlot(fx);
  const handlers = handlersWith(fx, brain);
  await drainOutbox(fx.db, handlers);
  expect(moveOf((await runs(fx))[0])?.to).toBe(OWN2);

  // Its five hours reset, its week past the pause line: it waits there, in its session there.
  await fx.db
    .update(schema.machineAccounts)
    .set({
      usage: {
        windows: [{ kind: "seven_day", usedPercent: 99, resetsAt: iso(5 * 24 * 3600_000) }],
        source: "turn",
        at: new Date().toISOString(),
      } as never,
    })
    .where(eq(schema.machineAccounts.id, OWN2));
  clearPlanLimits();
  await drainOutbox(fx.db, handlers, { now: later(3600_000 + RESUME_AFTER_MS + 1000) });
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2]);
  const [run] = await runs(fx);
  expect((run?.transcript as { waitingForBrain?: { code: string } } | undefined)?.waitingForBrain?.code).toBe(
    "usage_pause",
  );
  expect(moveOf(run)?.to).toBe(OWN2);
  expect(run?.brainSessionId).toBe(seen[0]?.session?.id ?? "");
});

test("a run refused by the account it just moved to moves again with one note, never two stacked", async () => {
  const { fx, account } = await world({}, goesOn);
  await account(OWN2, fx.owner.id);
  await account(OWN3, fx.owner.id);
  const refused: BrainEvent[] = [
    { type: "error", code: "plan_limit", message: "You've hit your limit", worked: false },
  ];
  const turns: BrainEvent[][] = [
    [
      { type: "usage", input: 100, output: 10, source: "plan", model: "sonnet" },
      { type: "tool_call", id: "c1", name: "Bash", input: { command: "git push" }, executed: { content: "ok" } },
      { type: "done", text: "Rodei git push, vou seguir." },
    ],
    refused,
    refused,
  ];
  const { brain, seen } = scripted((n) => turns[n] ?? answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1, OWN1, OWN2, OWN3]);
  const last = await turnPrompt(fx);
  expect(last).toContain("Already done in this run, do not repeat: Bash(git push)");
  expect(last.split("Already done in this run").length).toBe(2);
});

test("long work that would go into its owner's paid extra usage records the switch when it goes on with a free account", async () => {
  const { fx, account, usage } = await world({}, goesOn);
  await account(OWN2, fx.owner.id);
  await usage(OWN2, 40);
  const extraOpen = {
    ...reading(99),
    windows: [...reading(99).windows, { kind: "other", label: "Extra usage", usedPercent: 10 }],
  };
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: extraOpen as never })
    .where(eq(schema.machineAccounts.id, OWN1));
  const { brain, seen } = scripted((n) =>
    n === 0
      ? [
          { type: "usage", input: 100, output: 10, source: "plan", model: "sonnet" },
          { type: "tool_call", id: "c1", name: "Bash", input: { command: "make" }, executed: { content: "ok" } },
          { type: "done", text: "Rodei make, vou seguir." },
        ]
      : answers,
  );
  // Ten minutes and more of work by its first turn's end: a conversation's run is long work from there.
  const long: Brain = {
    kind: "claude_code",
    async *run(turn, io) {
      yield* brain.run(turn, io);
      if (seen.length === 1) setSystemTime(later(11 * 60_000));
    },
  };
  try {
    await ask(fx);
    await drainOutbox(fx.db, handlersWith(fx, long));
  } finally {
    setSystemTime();
  }
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1, OWN2]);
  expect(switchOf((await runs(fx))[0])).toEqual({
    from: { id: OWN1, name: "Conta a001" },
    to: { id: OWN2, name: "Conta a002" },
    cause: "extra",
  });
  expect(await movedLines(fx)).toHaveLength(0);
});

test("a budget wait never moves an account", async () => {
  f = await setup({ budgetNanoUsd: 0, reply: () => ({ chunks: ["pela API"] }) });
  await ask(f);
  await drainOutbox(f.db, f.handlers);
  const [run] = await runs(f);
  expect((run?.transcript as { waitingForBrain?: { code: string } } | undefined)?.waitingForBrain?.code).toBe("budget");
  expect(moveOf(run)).toBeUndefined();
  expect(await movedLines(f)).toHaveLength(0);
});

test("work another agent handed it at its plan's limit goes on with the next account; its report still goes home", async () => {
  const { fx, account, usage } = await world({}, { askAgent: true });
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  const atlas = await createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    { name: "Atlas", handle: "atlas", role: "Operations", credentialId: fx.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await fx.db.insert(schema.channelMembers).values({ orgId: fx.org.id, channelId: fx.general.id, agentId: atlas.id });
  const trigger = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId: fx.owner.id },
    body: "@atlas get the October report ready",
  });
  const [asker] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: atlas.id,
      channelId: fx.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      stretchId: trigger.id,
      status: "done",
    })
    .returning();
  if (!asker || !fx.tools) throw new Error("no run");
  await fx.tools.invoke(
    {
      db: fx.db,
      orgId: fx.org.id,
      agentId: atlas.id,
      runId: asker.id,
      channelId: fx.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
    },
    { toolUseId: "tu_handed", name: "tell_agent", input: { agent: "@dev", message: "Build the October report." } },
  );
  const { brain, seen } = scripted(() => answers);
  await drainOutbox(fx.db, handlersWith(fx, brain));

  expect(seen.map((t) => t.account?.id)).toEqual([OWN2]);
  const run = (await runs(fx)).find((r) => r.agentId === fx.agent.id);
  expect(run?.status).toBe("done");
  expect(moveOf(run)).toMatchObject({ from: OWN1, to: OWN2 });
  const [work] = await fx.db.select().from(schema.agentWorks);
  expect(work).toMatchObject({ how: "handed", status: "done" });
  const [home] = await fx.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, work?.resultMessageId ?? ""));
  expect(home).toMatchObject({ channelId: fx.general.id, body: "Feito.", agentRunId: run?.id });
});

test("Lodi goes on only with the person's own accounts that may answer them", async () => {
  f = await setup({ rightHand: true });
  const fx = f;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Mac",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  const ada = await addMember(fx.db, fx.org.id, "member", "ada");
  const add = (id: string, createdBy: string, serves = "everyone") =>
    fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: id.slice(-4),
      status: "active",
      createdBy,
      shared: true,
      serves,
    });
  await add(OWN1, ada.id);
  await add(OWN2, ada.id, "owner");
  await add(WALTER_ALL, fx.owner.id);
  await fx.db.insert(schema.rightHandBrains).values({
    orgId: fx.org.id,
    userId: ada.id,
    brain: "claude_code",
    brainModel: null,
    brainAccountId: OWN1,
  });
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, "right_hand")));
  if (!lodi) throw new Error("no right hand");
  const plan: BrainPlan = {
    kind: "claude_code",
    session: { id: "s1", resume: true, machineId, cwd: "" },
    account: { id: OWN1, label: "a001", status: "active" },
  };
  const deps = { db: fx.db, machines: { status: async (id: string) => statusOf(id) } };
  // In Ada's own DM: her other account, even one that serves only her, never the owner's that serves everyone.
  const forAda = await thinkingAgent(fx.db, lodi, ada.id);
  const next = await nextAccountPlan(deps, forAda, plan, [OWN1], { forPerson: ada.id });
  expect(next.plan?.account?.id).toBe(OWN2);
  expect(await nextAccountPlan(deps, forAda, plan, [OWN1, OWN2], { forPerson: ada.id })).toMatchObject({
    plan: null,
  });
  // Ada's plan answering someone else: never one that serves only her.
  expect(await nextAccountPlan(deps, forAda, plan, [OWN1], { forPerson: fx.owner.id })).toMatchObject({ plan: null });
  // Nor on resume, after a move made in her DM.
  expect((await movedAccountPlan(deps, forAda, plan, OWN2, ada.id))?.account?.id).toBe(OWN2);
  expect(await movedAccountPlan(deps, forAda, plan, OWN2, fx.owner.id)).toBeNull();

  // On the workspace's plan, which isn't hers, it waits: never on to that plan owner's other accounts.
  await add(OWN3, fx.owner.id);
  const onTeamPlan = { ...lodi, ownerUserId: fx.owner.id };
  const teamPlan: BrainPlan = { ...plan, account: { id: WALTER_ALL, label: "b001", status: "active" } };
  expect(await nextAccountPlan(deps, onTeamPlan, teamPlan, [WALTER_ALL], { forPerson: ada.id })).toMatchObject({
    plan: null,
  });
  expect(await movedAccountPlan(deps, onTeamPlan, teamPlan, OWN3, ada.id)).toBeNull();
  // Its plan's owner answered: those are their own accounts.
  expect(
    (await nextAccountPlan(deps, onTeamPlan, teamPlan, [WALTER_ALL], { forPerson: fx.owner.id })).plan?.account?.id,
  ).toBe(OWN3);
});

test("Lodi on its person's plan at the limit goes on with their next account instead of its no-AI line", async () => {
  f = await setup({ rightHand: true });
  const fx = f;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Mac",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  for (const id of [OWN1, OWN2])
    await fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: id.slice(-4),
      status: "active",
      createdBy: fx.owner.id,
      shared: true,
      ...(id === OWN1 ? { usage: reading(100) as never } : {}),
    });
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, "right_hand")));
  if (!lodi) throw new Error("no right hand");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, lodi.id, { brain: "claude_code", account: OWN1 });
  const { brain, seen } = scripted(() => answers);
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, lodi.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "oi" });
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2]);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, lodi.id));
  expect(run?.status).toBe("done");
  expect(moveOf(run)).toMatchObject({ from: OWN1, to: OWN2 });
  // The move went first: nothing stood in for its plan.
  const said = await listMessages(fx.db, fx.owner.id, fx.org.id, dm.id);
  expect(said.filter((m) => m.meta.bodyCode === STAND_IN_LINE)).toEqual([]);
});

test("Lodi at its person's limit with no other account of theirs: a plan that serves everyone stands in, with no line", async () => {
  // ADR 0137 §7 (amended 2026-11-15) over ADR 0041 §6 for the right hand: it moves only onto the person's accounts, and
  // with none it is answered by what can think for them rather than failing on its no-AI line.
  f = await setup({ rightHand: true });
  const fx = f;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Mac",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  const ada = await addMember(fx.db, fx.org.id, "member", "ada");
  const add = (id: string, createdBy: string, more: Partial<typeof schema.machineAccounts.$inferInsert> = {}) =>
    fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: id.slice(-4),
      status: "active",
      createdBy,
      shared: true,
      ...more,
    });
  await add(OWN1, ada.id, { usage: reading(100) as never });
  await add(WALTER_ALL, fx.owner.id);
  await fx.db.insert(schema.rightHandBrains).values({
    orgId: fx.org.id,
    userId: ada.id,
    brain: "claude_code",
    brainModel: null,
    brainAccountId: OWN1,
  });
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, "right_hand")));
  if (!lodi) throw new Error("no right hand");
  const { brain, seen } = scripted(() => answers);
  const dm = await openPersonAgentDm(fx.db, fx.org.id, ada.id, lodi.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, ada.id, fx.org.id, dm.id, { body: "oi" });
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ALL]);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, lodi.id));
  expect(run?.status).toBe("done");
  // Not a move: the run never went on along the order, so nothing of it counts as lent to it.
  expect(moveOf(run)).toBeUndefined();
  const said = await listMessages(fx.db, ada.id, fx.org.id, dm.id);
  expect(said.filter((m) => m.meta.bodyCode === "plan_account_moved")).toEqual([]);
  // Another Claude plan answering is the usual failover, at no extra cost: nothing to say under the reply.
  expect(said.filter((m) => m.meta.bodyCode === STAND_IN_LINE)).toEqual([]);
});

/** Lodi on its owner's one account (`used` percent of it), asked in their DM, with the workspace's API key there. */
async function lodiWorld(
  used: number,
  options: Parameters<typeof setup>[0] = {},
  own: Partial<typeof schema.machineAccounts.$inferInsert> = {},
) {
  f = await setup({ rightHand: true, ...options });
  const fx = f;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Mac",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  await fx.db.update(schema.machines).set({ online: true, lastSeenAt: new Date() });
  const account = (
    id: string,
    createdBy: string,
    usedPercent = 0,
    more: Partial<typeof schema.machineAccounts.$inferInsert> = {},
  ) =>
    fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: id.slice(-4),
      status: "active",
      createdBy,
      shared: true,
      ...(usedPercent ? { usage: reading(usedPercent, iso(3 * 24 * 3600_000)) as never } : {}),
      ...more,
    });
  await account(OWN1, fx.owner.id, used, own);
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, "right_hand")));
  if (!lodi) throw new Error("no right hand");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, lodi.id, { brain: "claude_code", account: OWN1 });
  const agent = async () => (await fx.db.select().from(schema.agents).where(eq(schema.agents.id, lodi.id)))[0] ?? lodi;
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, lodi.id);
  const say = (body = "oi") =>
    postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body });
  const run = async () => (await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, lodi.id)))[0];
  const codes = async () =>
    (await listMessages(fx.db, fx.owner.id, fx.org.id, dm.id)).flatMap((m) =>
      m.meta.bodyCode ? [String(m.meta.bodyCode)] : [],
    );
  return { fx, agent, account, say, run, codes };
}

test("Lodi at its plan's limit with a key and the switch off waits for the plan, as any agent, then answers", async () => {
  const { fx, agent, say, run, codes } = await lodiWorld(100);
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  await say();
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(0);
  expect(await run()).toMatchObject({ status: "waiting_input", error: null, brain: "claude_code" });
  expect(await codes()).toEqual(["plan_limit_wait"]);
  // The plan is back: the same message is answered, with nothing sent again.
  await fx.db.update(schema.machineAccounts).set({ usage: reading(5) as never });
  await wakeAgentUsageWaits(fx.db, fx.org.id, (await agent()).id);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1]);
  expect((await run())?.status).toBe("done");
});

test("Lodi at its plan's limit with the switch on answers on the workspace's key, saying so", async () => {
  const { fx, say, run, codes } = await lodiWorld(100);
  await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, true);
  const { brain, seen } = scripted(() => answers);
  await say();
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(0);
  expect(await run()).toMatchObject({ status: "done", brain: "model" });
  expect(await codes()).toEqual([STAND_IN_LINE]);
});

test("Lodi's turn refused at the plan's limit goes by the switch too, and its background work isn't out of AI", async () => {
  const refuses: BrainEvent[] = [
    { type: "limit", resetsAt: iso(3600_000) },
    { type: "error", code: "plan_limit", message: "limit", retryable: true },
  ];
  for (const on of [false, true]) {
    const { fx, agent, say, run, codes } = await lodiWorld(0);
    if (on) await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, true);
    const { brain, seen } = scripted(() => refuses);
    await say();
    await drainOutbox(fx.db, handlersWith(fx, brain));
    expect(seen).toHaveLength(1);
    expect(await run()).toMatchObject(on ? { status: "done", brain: "model" } : { status: "waiting_input" });
    expect(await codes()).not.toContain("no_ai");
    const deps = { db: fx.db, gateway: fx.gateway, machines: { status: async (id: string) => statusOf(id) } };
    const ai = await agentAiState(deps, await agent(), undefined, fx.owner.id, true);
    expect(ai.state).toBe(on ? "ready" : "waiting");
    if (!on) await fx.close();
    clearPlanLimits();
  }
});

const noCredit = () => new ProviderError("no prepaid credit left at the provider", false, 402);

test("Lodi at a known limit with the switch on and the key out of credit waits for its plan, as any agent, then answers", async () => {
  const { fx, agent, say, run, codes } = await lodiWorld(100, { reply: noCredit });
  await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, true);
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  await say();
  await drainOutbox(fx.db, handlers);
  const parked = await run();
  expect(parked).toMatchObject({ status: "waiting_input", error: null, brain: "claude_code" });
  expect(parked?.transcript).toMatchObject({
    standInRefused: true,
    waitingForBrain: { code: "plan_limit", waitKey: expect.stringContaining(OWN1), resetsAt: expect.any(String) },
  });
  expect(parked?.transcript).not.toHaveProperty("fallback");
  expect(await codes()).toEqual(["plan_limit_wait"]);
  const asked = fx.provider.calls.length;
  // Woken with the plan still at its limit: the refused key isn't asked again.
  await wakeAgentUsageWaits(fx.db, fx.org.id, (await agent()).id);
  await drainOutbox(fx.db, handlers);
  expect((await run())?.status).toBe("waiting_input");
  expect(fx.provider.calls).toHaveLength(asked);
  await fx.db.update(schema.machineAccounts).set({ usage: reading(5) as never });
  await wakeAgentUsageWaits(fx.db, fx.org.id, (await agent()).id);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1]);
  expect(seen[0]?.trigger).toContain("oi");
  expect((await run())?.status).toBe("done");
});

test("Lodi's computer away from the start and the key out of credit: it says its computer is away, never the key's error", async () => {
  const { fx, say, run, codes } = await lodiWorld(0, { reply: noCredit });
  await fx.db.update(schema.machines).set({ online: false, lastSeenAt: later(-3600_000) });
  const { brain, seen } = scripted(() => answers);
  await say();
  await drainOutbox(fx.db, handlersWith(fx, brain, false));
  expect(seen).toHaveLength(0);
  expect((await run())?.status).toBe("failed");
  expect((await run())?.error).not.toContain("provider_error");
  expect(await codes()).toEqual(["no_ai"]);
});

test("Lodi's run parked on the key goes back to its plan once the switch is off, told what it already ran", async () => {
  for (const off of [false, true]) {
    let calls = 0;
    let read = "";
    const { fx, agent, say, run } = await lodiWorld(100, {
      toolSources: [createAskUserToolSource()],
      reply: () =>
        calls++ === 0
          ? {
              chunks: [],
              toolUses: [
                {
                  id: "q1",
                  name: "ask_user",
                  input: {
                    question: "Qual cliente?",
                    why: "Two clients match, and this decides which report I write.",
                  },
                },
              ],
            }
          : { chunks: ["Feito."] },
    });
    const now = async () => {
      const r = await run();
      const wait = (r?.transcript as { waitingForBrain?: { code: string } } | undefined)?.waitingForBrain;
      return [r?.status, r?.brain, wait?.code];
    };
    await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, true);
    const { brain, seen } = scripted((_, turn) => {
      read = JSON.stringify(turn.messages);
      return answers;
    });
    const handlers = handlersWith(fx, brain);
    await say();
    await drainOutbox(fx.db, handlers);
    expect(await now()).toEqual(["waiting_input", "model", undefined]);
    if (off) await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, false);
    const [question] = await fx.db.select().from(schema.agentQuestions);
    await answerQuestion({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, question?.id ?? "", {
      text: "Acme",
    });
    await drainOutbox(fx.db, handlers);
    if (!off) {
      expect(await now()).toEqual(["done", "model", undefined]);
      expect(calls).toBe(2);
      await fx.close();
      continue;
    }
    expect(calls).toBe(1);
    expect(await now()).toEqual(["waiting_input", "claude_code", "plan_limit"]);
    await fx.db.update(schema.machineAccounts).set({ usage: reading(5) as never });
    await wakeAgentUsageWaits(fx.db, fx.org.id, (await agent()).id);
    await drainOutbox(fx.db, handlers);
    expect(calls).toBe(1);
    expect(seen[0]?.session?.resume).toBe(false);
    expect(seen[0]?.trigger).toContain("do not repeat: ask_user");
    expect(read).toContain("The person answered: Acme");
    expect((await run())?.status).toBe("done");
  }
});

test("Lodi at one model's own limit waits for that model with the switch on: the key never pays for it", async () => {
  const GO = "deepseek-v4.1-flash";
  const reset = iso(3 * 24 * 3600_000);
  const windows = [{ kind: "seven_day", usedPercent: 72, resetsAt: reset }];
  const refused: BrainEvent[] = [
    { type: "limit" },
    {
      type: "error",
      code: "plan_limit",
      message: 'API Error: 429 {"error":{"type":"GoUsageLimitError","message":"Weekly usage limit reached"}}',
      worked: false,
    },
  ];
  // Known before the turn, then found by it.
  for (const known of [true, false]) {
    const at = new Date().toISOString();
    const usage = { windows, source: "probe", at, ...(known ? { models: { [GO]: { at, until: reset } } } : {}) };
    const { fx, agent, say, run } = await lodiWorld(0, {}, { provider: "opencode", usage: usage as never });
    await fx.db
      .update(schema.agents)
      .set({ brainModel: GO })
      .where(eq(schema.agents.id, (await agent()).id));
    await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, true);
    const { brain, seen } = scripted(() => refused);
    await say();
    await drainOutbox(fx.db, handlersWith(fx, brain));
    expect(seen).toHaveLength(known ? 0 : 1);
    expect(await run()).toMatchObject({
      status: "waiting_input",
      brain: "claude_code",
      transcript: { waitingForBrain: { code: "plan_limit", scope: "model" } },
    });
    expect(fx.provider.calls).toHaveLength(0);
    if (known) await fx.close();
    clearPlanLimits();
  }
});

test("one person's own plan at its limit is theirs alone: Lodi is in for everyone else, who read nothing of it", async () => {
  // The workspace's Lodi thinks on the key; Ada's own plan for it answers only her.
  f = await setup({ rightHand: true });
  const fx = f;
  const deps = { db: fx.db, pubsub: fx.pubsub };
  const { machineId } = await pairMachine(deps, fx.owner.id, fx.org.id, {
    name: "Mac",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  const ada = await addMember(fx.db, fx.org.id, "member", "ada");
  const walter = await addMember(fx.db, fx.org.id, "member", "walter");
  const own = async (id: string, userId: string, usage: ReturnType<typeof reading>) => {
    await fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: id.slice(-4),
      status: "active",
      createdBy: userId,
      shared: true,
      serves: "owner",
      useMode: "owner",
      usage: usage as never,
    });
    await fx.db.insert(schema.rightHandBrains).values({
      orgId: fx.org.id,
      userId,
      brain: "claude_code",
      brainModel: null,
      brainAccountId: id,
    });
  };
  await own(OWN1, ada.id, reading(100));
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, "right_hand")));
  if (!lodi) throw new Error("no right hand");
  const { brain, seen } = scripted(() => [
    { type: "limit" },
    { type: "error", code: "plan_limit", message: "limit", retryable: true },
  ]);
  const handlers = handlersWith(fx, brain);
  const say = async (userId: string) => {
    const dm = await openPersonAgentDm(fx.db, fx.org.id, userId, lodi.id);
    await postPersonMessage(deps, userId, fx.org.id, dm.id, { body: "oi" });
    await drainOutbox(fx.db, handlers);
  };
  await say(ada.id);
  const [waiting] = await fx.db.select().from(schema.agentRuns);
  expect(waiting?.status).toBe("waiting_input");
  const [status] = await loadAgentStatuses(fx.db, fx.org.id, new Date(), [lodi.id]);
  expect(status).toMatchObject({ presence: "online", status: null });
  const seenBy = async (id: string) => (await agentStatuses(fx.db, id, fx.org.id)).find((s) => s.agentId === lodi.id);
  expect(await seenBy(walter.id)).toMatchObject({ presence: "online", status: null });
  expect(await usageQueue(fx.db, ada.id, fx.org.id, lodi.id)).toMatchObject({
    reason: "plan",
    account: { id: OWN1 },
    rows: [{ runId: waiting?.id }],
  });
  // The owner too: an admin stops what waits for them, never someone else's message.
  for (const other of [walter.id, fx.owner.id])
    expect(await usageQueue(fx.db, other, fx.org.id, lodi.id)).toMatchObject({
      reason: null,
      account: null,
      resetsAt: null,
      rows: [],
      hidden: 0,
    });
  expect(await cancelUsageQueue(deps, fx.owner.id, fx.org.id, lodi.id)).toEqual({ canceled: 0, skipped: 0 });
  expect((await fx.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_input");
  // An agent in that plan's line isn't told whose Lodi waits there too.
  await fx.db.insert(schema.agentRuns).values({
    orgId: fx.org.id,
    agentId: fx.agent.id,
    channelId: fx.general.id,
    threadRootId: waiting?.threadRootId ?? "",
    triggerMessageId: waiting?.triggerMessageId ?? "",
    trigger: "mention",
    hop: 1,
    status: "waiting_input",
    transcript: waiting?.transcript,
  } as never);
  expect((await usageQueue(fx.db, walter.id, fx.org.id, fx.agent.id)).sharedWith).toEqual([]);
  // Silent about its reset for a day: the person who waits hears it.
  await fx.db.update(schema.machineAccounts).set({ usage: null });
  await fx.db.update(schema.agentRuns).set({
    transcript: sql`jsonb_set(${schema.agentRuns.transcript}, '{usageWait,since}', to_jsonb(${Date.now() - 25 * 3600_000}::bigint))`,
  });
  clearPlanLimits();
  await wakeAgentUsageWaits(fx.db, fx.org.id, lodi.id);
  await drainOutbox(fx.db, handlers);
  const heard = await fx.db
    .select()
    .from(schema.notifications)
    .where(eq(schema.notifications.kind, "plan_reset_unknown"));
  expect(seen.length).toBeGreaterThan(0);
  expect(heard.map((n) => n.userId)).toEqual([ada.id]);
});

test("Lodi's work for several people thinks for the first who can now, and waits only when none can", async () => {
  const { fx, agent, account } = await lodiWorld(0);
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await agent()).id, { brain: "model" });
  await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const ada = await addMember(fx.db, fx.org.id, "member", "ada");
  const walter = await addMember(fx.db, fx.org.id, "member", "walter");
  await fx.db.delete(schema.machineAccounts);
  for (const [id, userId, used] of [
    [OWN2, ada.id, 100],
    [WALTER_ONLY, walter.id, 0],
  ] as const) {
    await account(id, userId, used, { serves: "owner", useMode: "owner" });
    await fx.db
      .insert(schema.rightHandBrains)
      .values({ orgId: fx.org.id, userId, brain: "claude_code", brainModel: null, brainAccountId: id });
  }
  const [mac] = await fx.db.select().from(schema.machines);
  notePlanLimit(mac?.id ?? "", "claude_code", iso(3600_000), Date.now(), OWN2);
  const deps = { db: fx.db, gateway: fx.gateway, machines: { status: async (id: string) => statusOf(id) } };
  const pick = async (...people: string[]) => {
    const { person, ai } = await rightHandWorkAi(deps, await agent(), people);
    return [person, ai.state];
  };
  expect(await pick(ada.id, walter.id)).toEqual([walter.id, "ready"]);
  expect(await pick(ada.id)).toEqual([ada.id, "waiting"]);
  // With the workspace's key back: at a plan's limit it is no way around the switch.
  await fx.db.update(schema.providerCredentials).set({ revokedAt: null });
  expect(await pick(ada.id)).toEqual([ada.id, "waiting"]);
  expect(await pick()).toEqual([null, "ready"]);
});

test("Lodi parked at its plan's limit goes on with another plan that serves its person once one has room", async () => {
  const { fx, account, say, run } = await lodiWorld(100);
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  await say();
  await drainOutbox(fx.db, handlers);
  expect(await wakeParkedWithRoom(fx.db)).toEqual([]);
  const walter = await addMember(fx.db, fx.org.id, "member", "walter");
  await account(WALTER_ONLY, walter.id);
  await setAccountServes({ db: fx.db }, walter.id, fx.org.id, WALTER_ONLY, "owner");
  expect(await wakeParkedWithRoom(fx.db)).toEqual([]);
  await account(WALTER_ALL, walter.id);
  // A turn its plan cut stays with its own session.
  const { transcript } = schema.agentRuns;
  await fx.db.update(schema.agentRuns).set({ transcript: sql`${transcript} || '{"interruptedTurn": {}}'::jsonb` });
  expect(await wakeParkedWithRoom(fx.db)).toEqual([]);
  await fx.db.update(schema.agentRuns).set({ transcript: sql`${transcript} - 'interruptedTurn'` });
  expect(await wakeParkedWithRoom(fx.db)).toEqual([(await run())?.id ?? ""]);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ALL]);
  expect((await run())?.status).toBe("done");
});

test("Lodi's long work on its person's other account it moved to stops at that plan's line, though its paid extra usage is open", async () => {
  f = await setup({ rightHand: true, ...goesOn });
  const fx = f;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Mac",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  for (const id of [OWN1, OWN2])
    await fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: id.slice(-4),
      status: "active",
      createdBy: fx.owner.id,
      shared: true,
      usage: reading(id === OWN1 ? 99 : 40, iso(3 * 3600_000)) as never,
    });
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, "right_hand")));
  if (!lodi) throw new Error("no right hand");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, lodi.id, { brain: "claude_code", account: OWN1 });
  await fx.db.insert(schema.channelMembers).values({ orgId: fx.org.id, channelId: fx.general.id, agentId: lodi.id });
  const { brain, seen } = fillsTheWeek(fx, 1, true);
  const deps = { db: fx.db, pubsub: fx.pubsub, context: fx.context };
  const routine = await createRoutine(deps, fx.owner.id, fx.org.id, {
    name: "Deploys",
    agentId: lodi.id,
    prompt: "Check the deploys.",
    target: { type: "channel", channelId: fx.general.id },
    trigger: { type: "schedule", phrase: "todo dia às 8h" },
  });
  await runRoutineNow(deps, fx.owner.id, fx.org.id, routine.id);
  await fx.db
    .update(schema.routineRuns)
    .set({ trigger: "schedule" })
    .where(eq(schema.routineRuns.routineId, routine.id));
  await drainOutbox(fx.db, handlersWith(fx, brain));
  // Its person's own account, yet the right hand's long work never spends paid extra usage: one turn, then a wait.
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2]);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, lodi.id));
  expect((run?.transcript as { waitingForBrain?: { code: string } } | undefined)?.waitingForBrain?.code).toBe(
    "usage_pause",
  );
});

test("the next account never answered a turn and its CLI fails there: the run ends at once on the CLI's words", async () => {
  const { fx, account, usage } = await world();
  await fx.db
    .update(schema.machineAccounts)
    .set({ lastSuccessAt: new Date() })
    .where(eq(schema.machineAccounts.id, OWN1));
  await usage(OWN1, 100);
  await account(OWN2, fx.owner.id);
  const { brain, seen } = scripted(() => [
    {
      type: "error",
      code: "claude_failed",
      message: "Claude Code exited with code 1: error: unexpected response from the model endpoint",
      retryable: true,
    },
  ]);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain)).catch(() => {});
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2]);
  const [run] = await runs(fx);
  expect(run?.status).toBe("failed");
  expect(run?.error ?? "").toStartWith("cli_failed:");
  expect(moveOf(run)).toMatchObject({ from: OWN1, to: OWN2 });
  // Nothing answered for its plan, and it never waits for its own account's reset.
  expect(fx.provider.calls).toHaveLength(0);
  expect((run?.transcript as { waitingForBrain?: unknown } | undefined)?.waitingForBrain).toBeUndefined();
});

/** Walter's message to the agent (its owner's), and the run it starts, outside the router. */
async function walterAsks(fx: Fixture, walterId: string) {
  const msg = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId: walterId },
    body: "@dev os números de ontem?",
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("no run");
  await enqueue(fx.db, {
    orgId: fx.org.id,
    kind: "agent_run.execute",
    payload: { runId: run.id },
    dedupeKey: `agent_run.execute:${run.id}`,
  });
  return run.id;
}

const runById = async (fx: Fixture, id: string) =>
  (await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, id)))[0];

/** The agent switched to an account of its owner's that answers only them (`OWN3`), and its usage waits woken. */
async function switchToOwnerOnly(fx: Fixture, account: (id: string, by: string) => Promise<void>) {
  await account(OWN3, fx.owner.id);
  await fx.db.update(schema.agents).set({ brainAccountId: OWN3 }).where(eq(schema.agents.id, fx.agent.id));
  return wakeAgentUsageWaits(fx.db, fx.org.id, fx.agent.id);
}

/** The plan asks of a run (`insertPlanAsk`). */
const planAsks = (fx: Fixture, runId: string) =>
  fx.db
    .select()
    .from(schema.approvals)
    .where(and(eq(schema.approvals.runId, runId), eq(schema.approvals.tool, PLAN_ANSWER_TOOL)));

test("a run for someone its account doesn't answer asks the plan's owner where they asked; approved once, it answers them there", async () => {
  const { fx, walter } = await world();
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const id = await walterAsks(fx, walter.id);
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(0);
  expect((await runById(fx, id))?.status).toBe("waiting_approval");
  const [ask] = await planAsks(fx, id);
  expect(ask).toMatchObject({
    status: "pending",
    channelId: fx.general.id,
    requestedByUserId: walter.id,
    approvers: { userIds: [fx.owner.id], requestedBy: walter.id },
    params: { accountId: OWN1, personId: walter.id, personName: "walter" },
    approveAlways: { tool: PLAN_ANSWER_TOOL },
  });
  // Its card is in the conversation where Walter asked.
  const [card] = (await listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id)).filter(
    (m) => m.meta.approvalId === ask?.id,
  );
  expect(card?.id).toBe(ask?.messageId ?? "");
  // Walter can't approve his own ask.
  await expect(
    decideApproval({ db: fx.db, pubsub: fx.pubsub }, walter.id, fx.org.id, ask?.id ?? "", { decision: "approve" }),
  ).rejects.toMatchObject({ name: "ForbiddenError" });

  const decided = await decideApproval({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ask?.id ?? "", {
    decision: "approve",
  });
  expect(decided.status).toBe("approved");
  expect(decided.executedAt).not.toBeNull();
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(1);
  expect((await runById(fx, id))?.status).toBe("done");
  // Once: the plan still answers only its owner, so Walter's next ask asks again.
  const [row] = await fx.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, OWN1));
  expect(row?.replyMode).toBe("owner");
});

test("a refused plan ask ends the run on that cause, never asking again", async () => {
  const { fx, walter } = await world();
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const id = await walterAsks(fx, walter.id);
  await drainOutbox(fx.db, handlers);
  const [ask] = await planAsks(fx, id);
  await decideApproval({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ask?.id ?? "", {
    decision: "refuse",
  });
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(0);
  const run = await runById(fx, id);
  expect(run).toMatchObject({ status: "failed", error: "plan_not_shared" });
  expect(runErrorDetail(run?.error)).toEqual({ errorCode: "run.plan_not_shared" });
  expect(await planAsks(fx, id)).toHaveLength(1);
});

test("Always for the person widens the plan to them and approves their other asks; Everyone opens it to all", async () => {
  const { fx, walter } = await world();
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const first = await walterAsks(fx, walter.id);
  const second = await walterAsks(fx, walter.id);
  await drainOutbox(fx.db, handlers);
  const [ask] = await planAsks(fx, first);
  const [other] = await planAsks(fx, second);
  expect(other?.messageId).not.toBe(ask?.messageId);
  await decideApproval({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ask?.id ?? "", {
    decision: "approve",
    always: true,
  });
  const plan = async () =>
    (await fx.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, OWN1)))[0];
  expect(await plan()).toMatchObject({ replyMode: "people", replyUserIds: [walter.id] });
  expect((await planAsks(fx, second))[0]?.status).toBe("approved");
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(2);

  // Someone else's ask: an admin overrides with Everyone, and the plan's owner hears it was opened.
  const ana = await addMember(fx.db, fx.org.id, "member", "ana");
  const carla = await addMember(fx.db, fx.org.id, "admin", "carla");
  const third = await walterAsks(fx, ana.id);
  await drainOutbox(fx.db, handlers);
  const [anas] = await planAsks(fx, third);
  await decideApproval({ db: fx.db, pubsub: fx.pubsub }, carla.id, fx.org.id, anas?.id ?? "", {
    decision: "approve",
    everyone: true,
  });
  expect((await plan())?.replyMode).toBe("everyone");
  const opened = await fx.db.select().from(schema.outbox).where(eq(schema.outbox.kind, ACCOUNT_OPENED_JOB));
  expect(opened).toHaveLength(1);
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(3);
});

test("the asker's own plan on that computer answers them, lent to the run: nobody is asked", async () => {
  const { fx, walter, account } = await world();
  await account(WALTER_ONLY, walter.id);
  const { brain, seen } = scripted(() => answers);
  const id = await walterAsks(fx, walter.id);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect(seen).toHaveLength(1);
  const done = await runById(fx, id);
  expect(done?.status).toBe("done");
  expect(moveOf(done)).toMatchObject({ to: WALTER_ONLY, lentBy: walter.id });
  expect(switchOf(done)?.cause).toBe("not_shared");
  expect(await planAsks(fx, id)).toEqual([]);
});

test("woken from its plan's limit onto an account that doesn't answer the asker: it waits again, then goes on with one that does", async () => {
  const { fx, walter, account, usage } = await world();
  await fx.db.update(schema.machineAccounts).set({ replyMode: "everyone" }).where(eq(schema.machineAccounts.id, OWN1));
  await account(OWN2, fx.owner.id, { replyMode: "everyone" });
  const first = iso(2 * 3600_000);
  await usage(OWN1, 100, iso(3 * 3600_000));
  await usage(OWN2, 100, first);
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const id = await walterAsks(fx, walter.id);
  await drainOutbox(fx.db, handlers);
  expect((await runById(fx, id))?.status).toBe("waiting_input");

  expect(await switchToOwnerOnly(fx, account)).toEqual([id]);
  await drainOutbox(fx.db, handlers);
  const parked = await runById(fx, id);
  expect(parked?.status).toBe("waiting_input");
  expect(parked?.transcript).toMatchObject({ waitingForBrain: { code: "plan_limit", resetsAt: first } });
  expect(seen).toHaveLength(0);
  const [note] = await notes(fx, "plan_limit_all_wait");
  expect(note?.meta.usageWait).not.toHaveProperty("canceled");

  await usage(OWN2, 10);
  expect(await wakeAgentUsageWaits(fx.db, fx.org.id, fx.agent.id)).toEqual([id]);
  await drainOutbox(fx.db, handlers);
  const done = await runById(fx, id);
  expect(done?.status).toBe("done");
  expect(seen).toHaveLength(1);
  expect(moveOf(done)?.to).toBe(OWN2);
  expect(switchOf(done)?.cause).toBe("not_shared");
});

test("a waiting run that fails ends its note's promise and drops the wake its plan's reset would have sent", async () => {
  const { fx, walter, account, usage } = await world();
  await fx.db.update(schema.machineAccounts).set({ replyMode: "everyone" }).where(eq(schema.machineAccounts.id, OWN1));
  await usage(OWN1, 100, iso(3 * 3600_000));
  const { brain } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const id = await walterAsks(fx, walter.id);
  await drainOutbox(fx.db, handlers);
  expect((await runById(fx, id))?.status).toBe("waiting_input");
  const pending = () =>
    fx.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.status, "pending"), eq(schema.outbox.kind, "agent_run.execute")));
  expect(await pending()).toHaveLength(1);

  // Nothing of the order answers Walter anymore: the plan's owner is asked, and says no.
  await fx.db.update(schema.machineAccounts).set({ replyMode: "owner" }).where(eq(schema.machineAccounts.id, OWN1));
  await switchToOwnerOnly(fx, account);
  await drainOutbox(fx.db, handlers);
  expect((await runById(fx, id))?.status).toBe("waiting_approval");
  const [ask] = await planAsks(fx, id);
  await decideApproval({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ask?.id ?? "", {
    decision: "refuse",
  });
  await drainOutbox(fx.db, handlers);
  expect(await runById(fx, id)).toMatchObject({ status: "failed", error: "plan_not_shared" });
  // Its wait on the plan ended when it went on to wait for the plan's owner.
  const [note] = await notes(fx, "plan_limit_wait");
  expect(note?.meta.usageWait).toMatchObject({ ended: true });
  expect(await pending()).toEqual([]);
});

/** A routine `by` set up on the agent, fired by hand and counted as its schedule's slot (`scheduledSlot`). */
async function routineOf(fx: Fixture, by: string, target: { type: "dm" } | { type: "channel"; channelId: string }) {
  const deps = { db: fx.db, pubsub: fx.pubsub, context: fx.context };
  // Who edits the agent sets up its routines (`managesRoutinesOf`), without owning it.
  await fx.db
    .update(schema.agents)
    .set({ editorUserIds: [by] })
    .where(eq(schema.agents.id, fx.agent.id));
  const routine = await createRoutine(deps, by, fx.org.id, {
    name: "Morning numbers",
    agentId: fx.agent.id,
    prompt: "Sum up yesterday's numbers.",
    target,
    trigger: { type: "schedule", phrase: "todo dia às 8h" },
  });
  const fire = async () => {
    await runRoutineNow(deps, by, fx.org.id, routine.id);
    await fx.db
      .update(schema.routineRuns)
      .set({ trigger: "schedule" })
      .where(eq(schema.routineRuns.routineId, routine.id));
  };
  return { routine, fire };
}

const agentRunsOf = (fx: Fixture) =>
  fx.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.agentId, fx.agent.id))
    .orderBy(schema.agentRuns.createdAt);

test("a member's routine on a plan that doesn't answer them asks its owner where it reports; once runs that firing, Always the next ones", async () => {
  const { fx, walter } = await world();
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const { routine, fire } = await routineOf(fx, walter.id, { type: "dm" });
  await fire();
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(0);
  const [first] = await agentRunsOf(fx);
  expect(first?.status).toBe("waiting_approval");
  const [ask] = await planAsks(fx, first?.id ?? "");
  const dm = await openPersonAgentDm(fx.db, fx.org.id, walter.id, fx.agent.id);
  expect(ask).toMatchObject({
    status: "pending",
    channelId: dm.id,
    requestedByUserId: walter.id,
    approvers: { userIds: [fx.owner.id] },
    params: { accountId: OWN1, personId: walter.id },
    origin: { kind: "routine", routineId: routine.id, routineName: "Morning numbers" },
  });
  expect(ask?.title).toContain("Morning numbers");

  await decideApproval({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ask?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1]);
  expect((await runById(fx, first?.id ?? ""))?.status).toBe("done");

  // Once: its next firing asks again, and Always lets it and every later one through.
  await fire();
  await drainOutbox(fx.db, handlers);
  const [, second] = await agentRunsOf(fx);
  expect(second?.status).toBe("waiting_approval");
  const [again] = await planAsks(fx, second?.id ?? "");
  await decideApproval({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, again?.id ?? "", {
    decision: "approve",
    always: true,
  });
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(2);
  await fire();
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(3);
  const [, , third] = await agentRunsOf(fx);
  expect(third?.status).toBe("done");
  expect(await planAsks(fx, third?.id ?? "")).toEqual([]);
});

test("a member's routine reporting to a channel asks too, never pausing; No ends only that firing", async () => {
  const { fx, walter } = await world();
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  await fx.db.insert(schema.channelMembers).values({ orgId: fx.org.id, channelId: fx.general.id, userId: walter.id });
  const { routine, fire } = await routineOf(fx, walter.id, { type: "channel", channelId: fx.general.id });
  await fire();
  await drainOutbox(fx.db, handlers);
  const [run] = await agentRunsOf(fx);
  const [ask] = await planAsks(fx, run?.id ?? "");
  expect(ask).toMatchObject({ status: "pending", channelId: fx.general.id, origin: { routineId: routine.id } });
  const [row] = await fx.db.select().from(schema.routines).where(eq(schema.routines.id, routine.id));
  expect(row?.active).toBe(true);
  await decideApproval({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ask?.id ?? "", {
    decision: "refuse",
  });
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(0);
  // Stopped by the plan's owner, not failed: no failure counts and the routine keeps its schedule.
  expect(await runById(fx, run?.id ?? "")).toMatchObject({ status: "canceled", error: `canceled_by:${fx.owner.id}` });
  const [slot] = await fx.db
    .select({ status: schema.routineRuns.status, code: schema.routineRuns.code })
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routine.id));
  expect(slot).toEqual({ status: "canceled", code: "declined" });
  const [after] = await fx.db.select().from(schema.routines).where(eq(schema.routines.id, routine.id));
  expect(after).toMatchObject({ active: true, failuresInRow: 0, nextRunAt: row?.nextRunAt });
  // One line under the card says so, and when it runs next.
  const lines = (await listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id)).filter(
    (m) => m.meta.bodyCode === "routine_declined",
  );
  expect(lines.map((m) => m.meta.bodyParams)).toEqual([{ at: row?.nextRunAt?.toISOString() }]);
  const failed = await fx.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "routine_failed"));
  expect(failed).toEqual([]);

  // Its next firing asks again.
  await fire();
  await drainOutbox(fx.db, handlers);
  const [, next] = await agentRunsOf(fx);
  expect(next?.status).toBe("waiting_approval");
  expect(await planAsks(fx, next?.id ?? "")).toMatchObject([{ status: "pending" }]);
});

test("a member's routine thinks on their own plan there with nobody asked, and as before where the plan answers them", async () => {
  const { fx, walter, account } = await world();
  await account(WALTER_ONLY, walter.id);
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const { fire } = await routineOf(fx, walter.id, { type: "dm" });
  await fire();
  await drainOutbox(fx.db, handlers);
  const [lent] = await agentRunsOf(fx);
  expect(lent?.status).toBe("done");
  expect(moveOf(lent)).toMatchObject({ to: WALTER_ONLY, lentBy: walter.id });
  expect(await planAsks(fx, lent?.id ?? "")).toEqual([]);

  // The agent's plan answers Walter: it thinks there, as it always did.
  await fx.db
    .update(schema.machineAccounts)
    .set({ replyMode: "people", replyUserIds: [walter.id] })
    .where(eq(schema.machineAccounts.id, OWN1));
  await fire();
  await drainOutbox(fx.db, handlers);
  const [, own] = await agentRunsOf(fx);
  expect(own?.status).toBe("done");
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ONLY, OWN1]);
  expect(await planAsks(fx, own?.id ?? "")).toEqual([]);
});

test("a frequent routine waiting on its plan's owner keeps its one card: the next slots skip instead of asking again", async () => {
  const { fx, walter } = await world();
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const { routine, fire } = await routineOf(fx, walter.id, { type: "dm" });
  // Without the hold, the third slot would replace the first run (waiting since before the second) and post a new card.
  for (let slot = 0; slot < 3; slot++) {
    await fire();
    await drainOutbox(fx.db, handlers);
  }
  const runs = await agentRunsOf(fx);
  expect(runs.map((r) => r.status)).toEqual(["waiting_approval"]);
  const asks = await fx.db
    .select()
    .from(schema.approvals)
    .where(and(eq(schema.approvals.orgId, fx.org.id), eq(schema.approvals.tool, PLAN_ANSWER_TOOL)));
  expect(asks.map((a) => a.status)).toEqual(["pending"]);
  const slots = await fx.db
    .select({ status: schema.routineRuns.status, code: schema.routineRuns.code })
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routine.id))
    .orderBy(schema.routineRuns.createdAt);
  expect(slots.slice(1)).toEqual([
    { status: "skipped", code: "previous_waiting" },
    { status: "skipped", code: "previous_waiting" },
  ]);
  expect(seen).toHaveLength(0);
});

test("a run a routine's work woke answers the routine's creator too", async () => {
  const { fx, walter } = await world();
  const { brain } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const { fire } = await routineOf(fx, walter.id, { type: "dm" });
  await fire();
  await drainOutbox(fx.db, handlers);
  const [fired] = await agentRunsOf(fx);
  expect(fired?.background).toBe(true);
  // What the routine's run wrote wakes a run (a task's end, an agent it asked): nobody is behind it but the routine.
  const note = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "agent", agentId: fx.agent.id, runId: fired?.id ?? "", hop: 1 },
    body: "Done.",
  });
  const [woken] = await fx.db.transaction((tx) => createAgentRuns(tx, note as never, [fx.agent.id], "mention", {}));
  expect(await runAsker(fx.db, fx.agent, woken ?? { orgId: fx.org.id, id: "" })).toBe(walter.id);
});

test("Answer once covers the firing and the run its report wakes; a woken run on another plan asks, naming the routine", async () => {
  const { fx, walter, account } = await world();
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const { routine, fire } = await routineOf(fx, walter.id, { type: "dm" });
  await fire();
  await drainOutbox(fx.db, handlers);
  const [fired] = await agentRunsOf(fx);
  const [ask] = await planAsks(fx, fired?.id ?? "");
  await decideApproval({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ask?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(fx.db, handlers);
  expect((await runById(fx, fired?.id ?? ""))?.status).toBe("done");
  const [routineRun] = await fx.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routine.id));
  const dm = await openPersonAgentDm(fx.db, fx.org.id, walter.id, fx.agent.id);
  const report = () =>
    fx.db.transaction((tx) =>
      deliverNotice(tx, {
        orgId: fx.org.id,
        agentId: fx.agent.id,
        channelId: dm.id,
        threadId: null,
        hop: 0,
        stretchId: null,
        notice: {
          kind: "routine_handoff",
          text: "Numbers are up.",
          from: `Routine «${routine.name}»`,
          refs: {
            runId: fired?.id ?? "",
            routineId: routine.id,
            routineRunId: routineRun?.id ?? "",
            routineName: routine.name,
            report: "always",
          },
        },
      }),
    );
  await report();
  await drainOutbox(fx.db, handlers);
  const [, woken] = await agentRunsOf(fx);
  expect(woken?.status).toBe("done");
  expect(await planAsks(fx, woken?.id ?? "")).toEqual([]);
  expect(seen).toHaveLength(2);

  // The grant was for that plan: on another plan of its owner's, the woken run asks, as the routine's.
  await account(OWN2, fx.owner.id);
  await fx.db.update(schema.agents).set({ brainAccountId: OWN2 }).where(eq(schema.agents.id, fx.agent.id));
  await report();
  await drainOutbox(fx.db, handlers);
  const [, , other] = await agentRunsOf(fx);
  expect(other?.status).toBe("waiting_approval");
  const [again] = await planAsks(fx, other?.id ?? "");
  expect(again).toMatchObject({
    params: { accountId: OWN2, personId: walter.id },
    origin: { kind: "routine", routineId: routine.id, routineName: "Morning numbers" },
  });
  expect(again?.title).toContain("Morning numbers");
});

/** Every CLI of the order there: Claude Code, Codex and Antigravity. */
const everyCli = async (id: string): Promise<MachineStatus> => ({
  ...statusOf(id),
  executors: {
    claude: { version: "2.1.318", loggedIn: true },
    codex: { version: "0.200.0" },
    antigravity: { version: "1.0.0" },
    detectedAt: new Date().toISOString(),
  },
});

test("at the last Claude account's limit the run goes on with a ChatGPT account, quietly named under the reply", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id, { kind: "codex", email: "ada@example.com" });
  await usage(OWN1, 100);
  const claude = scripted(() => answers);
  const codex: BrainTurn[] = [];
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: {
      claude_code: () => claude.brain,
      codex: () => ({
        kind: "codex",
        async *run(turn) {
          codex.push({ ...turn, system: "", messages: [] });
          yield { type: "usage", input: 100, output: 10, source: "plan", model: "gpt-5.5" };
          yield { type: "done", text: "Feito." };
        },
      }),
    },
    machines: { status: everyCli },
    planLimitGraceMs: 50,
  });
  await ask(fx);
  await drainOutbox(fx.db, handlers);

  expect(claude.seen).toHaveLength(0);
  expect(codex.map((t) => t.account?.id)).toEqual([OWN2]);
  // Its Claude model means nothing to Codex: Codex's own default thinks.
  expect(codex[0]?.model).toBeUndefined();
  const [run] = await runs(fx);
  expect(run).toMatchObject({ status: "done", brain: "codex" });
  expect(moveOf(run)).toEqual({ from: OWN1, to: OWN2, tried: [OWN1, OWN2] });
  const said = await listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id);
  const reply = said.find((m) => m.agentRunId === run?.id);
  expect(reply?.meta.wentOn).toEqual({ id: OWN2, name: switchOf(run)?.to.name });
  expect(await movedLines(fx)).toHaveLength(0);
  // The agent keeps its own Claude account.
  expect((await agentRow(fx))?.brainAccountId).toBe(OWN1);
});

test("a confidential thread's run stays with its maker: it waits rather than go on with a ChatGPT account", async () => {
  const { fx, machineId, account, usage } = await world();
  await account(OWN2, fx.owner.id, { kind: "codex", email: "ada@example.com" });
  await usage(OWN1, 100);
  const agent = await agentRow(fx);
  if (!agent) throw new Error("no agent");
  const plan: BrainPlan = {
    kind: "claude_code",
    model: "sonnet",
    session: { id: "s1", resume: true, machineId, cwd: "" },
    account: { id: OWN1, label: "Conta a001", status: "active" },
  };
  const deps = { db: fx.db, machines: { status: everyCli } };
  expect((await nextAccountPlan(deps, agent, plan, [OWN1])).plan).toMatchObject({
    kind: "codex",
    account: { id: OWN2 },
  });
  expect((await nextAccountPlan(deps, agent, plan, [OWN1], { sameKind: true })).plan).toBeNull();
});

test("the order's places count across makers, and a run comes back to the agent's own Claude account", async () => {
  const { fx, machineId, account } = await world();
  await account(OWN2, fx.owner.id, { email: "bia@example.com", useOrder: 2 });
  await account(OWN3, fx.owner.id, { kind: "codex", email: "ada@example.com", useOrder: 1 });
  await fx.db.update(schema.machineAccounts).set({ useOrder: 0 }).where(eq(schema.machineAccounts.id, OWN1));
  const agent = await agentRow(fx);
  if (!agent) throw new Error("no agent");
  const deps = { db: fx.db, machines: { status: everyCli } };
  const plan: BrainPlan = {
    kind: "claude_code",
    model: "sonnet",
    session: { id: "s1", resume: true, machineId, cwd: "" },
    account: { id: OWN1, label: "Conta a001", status: "active" },
  };
  const first = await nextAccountPlan(deps, agent, plan, [OWN1]);
  expect(first.plan).toMatchObject({ kind: "codex", account: { id: OWN3 } });
  expect(first.plan?.model).toBeUndefined();
  // On ChatGPT now, the next of the order is Claude again, with the agent's own model.
  const second = await nextAccountPlan(deps, agent, first.plan as BrainPlan, [OWN1, OWN3], { own: OWN1 });
  expect(second.plan).toMatchObject({ kind: "claude_code", model: "sonnet", account: { id: OWN2 } });
  // Its own account back with room takes the run back, from ChatGPT too.
  const back = await nextAccountPlan(deps, agent, first.plan as BrainPlan, [OWN3], { own: OWN1 });
  expect(back.plan).toMatchObject({ kind: "claude_code", model: "sonnet", account: { id: OWN1 } });
  // With the model it started with (a routine's own, say), not its agent's.
  const home = { own: OWN1, home: { kind: "claude_code", model: "haiku" } } as const;
  expect((await nextAccountPlan(deps, agent, first.plan as BrainPlan, [OWN3], home)).plan?.model).toBe("haiku");
});

test("Gemini follows another provider's account once, never another Gemini account", async () => {
  const { fx, machineId, account } = await world();
  const G1 = "0193eeee-0000-4000-8000-00000000c001";
  const G2 = "0193eeee-0000-4000-8000-00000000c002";
  await account(G1, fx.owner.id, { kind: "antigravity", email: "ana@example.com", useOrder: 1 });
  await account(G2, fx.owner.id, { kind: "antigravity", email: "bia@example.com", useOrder: 2 });
  await account(OWN2, fx.owner.id, { kind: "codex", email: "ada@example.com", useOrder: 3 });
  await fx.db.update(schema.machineAccounts).set({ useOrder: 0 }).where(eq(schema.machineAccounts.id, OWN1));
  const agent = await agentRow(fx);
  if (!agent) throw new Error("no agent");
  const deps = { db: fx.db, machines: { status: everyCli } };
  const plan: BrainPlan = {
    kind: "claude_code",
    model: "sonnet",
    session: { id: "s1", resume: true, machineId, cwd: "" },
    account: { id: OWN1, label: "Conta a001", status: "active" },
  };
  const gemini = await nextAccountPlan(deps, agent, plan, [OWN1]);
  expect(gemini.plan).toMatchObject({ kind: "antigravity", account: { id: G1 } });
  // At G1's limit: never G2, the next maker's account.
  const after = await nextAccountPlan(deps, agent, gemini.plan as BrainPlan, [OWN1, G1], { own: OWN1 });
  expect(after.plan).toMatchObject({ kind: "codex", account: { id: OWN2 } });
  // Off Gemini onto ChatGPT, the run still never takes the second Gemini account.
  const third = await nextAccountPlan(deps, agent, after.plan as BrainPlan, [OWN1, G1, OWN2], { own: OWN1 });
  expect(third.plan).toBeNull();
});

const presenceOf = async (fx: Fixture) => (await loadAgentStatuses(fx.db, fx.org.id, new Date(), [fx.agent.id]))[0];

test("a conversation parked on its account's limit goes on with an account that has room now, not at the reset", async () => {
  const { fx, account, usage } = await world();
  await usage(OWN1, 100, iso(3 * 24 * 3600_000));
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  await ask(fx);
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(0);
  expect((await runs(fx))[0]?.status).toBe("waiting_input");
  expect((await presenceOf(fx))?.presence).toBe("out");

  // Another account of its owner's joins the order: the agent can think again, so the parked run isn't what it is.
  await account(OWN2, fx.owner.id);
  expect((await presenceOf(fx))?.presence).not.toBe("out");
  expect((await presenceOf(fx))?.status?.kind).not.toBe("waiting_plan");

  // The minute's look wakes it there, three days before the old account resets.
  const [run] = await runs(fx);
  expect(await wakeParkedWithRoom(fx.db)).toEqual([run?.id ?? ""]);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2]);
  expect((await runs(fx))[0]?.status).toBe("done");
  expect(moveOf((await runs(fx))[0])).toMatchObject({ from: OWN1, to: OWN2 });
});

test("with no account that has room, the parked run stays parked and the agent reads as out", async () => {
  const { fx, account, usage } = await world();
  await account(OWN2, fx.owner.id);
  await usage(OWN1, 100);
  await usage(OWN2, 100);
  const { brain, seen } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  expect((await runs(fx))[0]?.status).toBe("waiting_input");
  expect(await wakeParkedWithRoom(fx.db)).toEqual([]);
  expect(seen).toHaveLength(0);
  expect((await presenceOf(fx))?.presence).toBe("out");
});

test("a pinned agent's parked run waits for its own account, whatever room another has", async () => {
  const { fx, account, usage } = await world({ brainAccountPinned: true });
  await usage(OWN1, 100);
  const { brain } = scripted(() => answers);
  await ask(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  await account(OWN2, fx.owner.id);
  expect(await wakeParkedWithRoom(fx.db)).toEqual([]);
  expect((await runs(fx))[0]?.status).toBe("waiting_input");
});

test("a turn of the agent going through on another account wakes its runs parked on the old one's limit", async () => {
  const { fx, account, usage } = await world();
  await usage(OWN1, 100, iso(3 * 24 * 3600_000));
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  await ask(fx);
  await drainOutbox(fx.db, handlers);
  expect((await runs(fx))[0]?.status).toBe("waiting_input");

  // Its next conversation moves to the new account at once; that turn going through wakes the parked one.
  await account(OWN2, fx.owner.id);
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, fx.agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "oi" });
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN2, OWN2]);
  expect((await runs(fx)).map((r) => r.status)).toEqual(["done", "done"]);
});

test("a turn the plan cut, parked on its account's limit, goes on with an account that has room, told what it ran", async () => {
  const { fx, account } = await world();
  const { brain, seen } = scripted((n) => (n === 0 ? pushThenCut : answers));
  const handlers = handlersWith(fx, brain);
  await ask(fx);
  await drainOutbox(fx.db, handlers);
  expect((await runs(fx))[0]?.status).toBe("waiting_input");
  expect(await notes(fx, "plan_limit_cut")).toHaveLength(1);

  await account(OWN2, fx.owner.id);
  await wakeParkedWithRoom(fx.db);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([OWN1, OWN2]);
  expect(seen[1]?.session?.resume).toBe(false);
  expect(await turnPrompt(fx)).toContain("do not repeat");
  expect(await turnPrompt(fx)).toContain("git push origin main");
  const [run] = await runs(fx);
  expect(run?.status).toBe("done");
  expect(moveOf(run)).toMatchObject({ from: OWN1, to: OWN2 });
});

/** The owner's rows about routines waiting on a plan. */
const planWaitRows = (fx: Fixture) =>
  fx.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "routine_waiting_plan"));

/** A turn of the agent on a new account of the owner's goes through, which moves its parked routine there. */
async function moveToOwn2(
  fx: Fixture,
  account: (id: string, by: string) => Promise<void>,
  handlers: ReturnType<typeof handlersWith>,
) {
  await account(OWN2, fx.owner.id);
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, fx.agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "oi" });
  await drainOutbox(fx.db, handlers);
  await drainOutbox(fx.db, handlers, { now: later(120_000) });
}

test("a parked routine that ends on another account closes the row of the plan it waited for", async () => {
  const { fx, account, usage } = await world();
  await usage(OWN1, 100, iso(3600_000));
  const { brain } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlers);
  expect((await runs(fx)).map((r) => r.status)).toEqual(["waiting_input"]);
  expect((await planWaitRows(fx)).map((r) => r.doneAt)).toEqual([null]);

  await moveToOwn2(fx, account, handlers);
  expect((await runs(fx)).map((r) => r.status)).toEqual(["done", "done"]);
  expect((await planWaitRows(fx)).map((r) => r.doneAt)).toEqual([expect.any(Date)]);
});

test("a parked routine refused again on another account leaves the first plan's row for that one's", async () => {
  const { fx, account, usage } = await world();
  await usage(OWN1, 100, iso(3600_000));
  const { brain } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlers);
  await account(OWN2, fx.owner.id);
  await usage(OWN2, 100, iso(4 * 3600_000));
  await fx.db.update(schema.agents).set({ brainAccountId: OWN2 }).where(eq(schema.agents.id, fx.agent.id));
  await drainOutbox(fx.db, handlers, { now: later(3600_000 + 120_000), maxBatches: 5 });
  expect((await runs(fx)).map((r) => r.status)).toEqual(["waiting_input"]);
  const rows = await planWaitRows(fx);
  expect(rows.map((r) => [r.groupKey.includes(OWN1), r.groupKey.includes(OWN2), r.doneAt !== null]).sort()).toEqual([
    [false, true, false],
    [true, false, true],
  ]);
});

test("a parked routine that then waits for its computer leaves the plan's row", async () => {
  const { fx, usage } = await world();
  await usage(OWN1, 100, iso(3600_000));
  const { brain } = scripted(() => answers);
  await scheduledSlot(fx);
  await drainOutbox(fx.db, handlersWith(fx, brain));
  await usage(OWN1, 10);
  await drainOutbox(fx.db, handlersWith(fx, brain, false), { now: later(3600_000 + 120_000), maxBatches: 5 });
  const [run] = await runs(fx);
  expect([run?.status, run?.waitingMachineId !== null]).toEqual(["waiting_input", true]);
  expect((await planWaitRows(fx)).map((r) => r.doneAt)).toEqual([expect.any(Date)]);
});

test("a routine that ends on another account leaves the row open while another agent's still waits for that plan", async () => {
  const { fx, machineId, account, usage } = await world();
  await usage(OWN1, 100, iso(3600_000));
  const { brain } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  await scheduledSlot(fx);
  const pinned = await createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    { name: "Ops", handle: "ops", role: "Infra", instructions: "", credentialId: fx.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await fx.db
    .update(schema.agents)
    .set({
      machineId,
      brain: "claude_code",
      brainModel: "sonnet",
      brainAccountId: OWN1,
      brainAccountPinned: true,
    })
    .where(eq(schema.agents.id, pinned.id));
  await fx.db
    .insert(schema.channelMembers)
    .values({ orgId: fx.org.id, channelId: fx.general.id, agentId: pinned.id })
    .onConflictDoNothing();
  const deps = { db: fx.db, pubsub: fx.pubsub, context: fx.context };
  const invoices = await createRoutine(deps, fx.owner.id, fx.org.id, {
    name: "Invoices",
    agentId: pinned.id,
    prompt: "Check the invoices.",
    target: { type: "channel", channelId: fx.general.id },
    trigger: { type: "schedule", phrase: "todo dia às 8h" },
  });
  await runRoutineNow(deps, fx.owner.id, fx.org.id, invoices.id);
  await drainOutbox(fx.db, handlers);
  expect((await planWaitRows(fx)).map((r) => [r.count, r.doneAt])).toEqual([[2, null]]);

  await moveToOwn2(fx, account, handlers);
  expect((await runs(fx)).map((r) => [r.agentId === pinned.id, r.status]).sort()).toEqual([
    [false, "done"],
    [false, "done"],
    [true, "waiting_input"],
  ]);
  expect((await planWaitRows(fx)).map((r) => r.doneAt)).toEqual([null]);
});

test("a member's routine parked on its plan's limit goes on with an account that answers them once it has room", async () => {
  const { fx, walter, account, usage } = await world();
  // The agent thinks on Walter's plan, which answers him; his other plan is full too when the routine fires.
  await account(WALTER_ALL, walter.id);
  await account(WALTER_ONLY, walter.id);
  await fx.db.update(schema.agents).set({ brainAccountId: WALTER_ALL }).where(eq(schema.agents.id, fx.agent.id));
  await usage(WALTER_ALL, 100, iso(3 * 24 * 3600_000));
  await usage(WALTER_ONLY, 100);
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const { fire } = await routineOf(fx, walter.id, { type: "dm" });
  await fire();
  await drainOutbox(fx.db, handlers);
  const [run] = await agentRunsOf(fx);
  expect(run?.status).toBe("waiting_input");
  expect(seen).toHaveLength(0);

  // His other plan's window resets: the minute's look wakes the routine's run there, days before the first resets.
  await usage(WALTER_ONLY, 10);
  expect(await wakeParkedWithRoom(fx.db)).toEqual([run?.id ?? ""]);
  await drainOutbox(fx.db, handlers);
  expect(seen.map((t) => t.account?.id)).toEqual([WALTER_ONLY]);
  expect((await runById(fx, run?.id ?? ""))?.status).toBe("done");
  // Walter's row and the agent's owner's: nothing waits on that plan any more.
  expect((await planWaitRows(fx)).map((r) => r.doneAt)).toEqual([expect.any(Date), expect.any(Date)]);
});

test("a member's routine parked with no account that answers them with room: woken once, it parks again and stays quiet", async () => {
  const { fx, walter, account, usage } = await world();
  // Only the owner's own plan has room, and it doesn't answer Walter: his routine's run waits for his plan.
  await account(WALTER_ALL, walter.id);
  await fx.db.update(schema.agents).set({ brainAccountId: WALTER_ALL }).where(eq(schema.agents.id, fx.agent.id));
  await usage(WALTER_ALL, 100, iso(3 * 24 * 3600_000));
  const { brain, seen } = scripted(() => answers);
  const handlers = handlersWith(fx, brain);
  const { fire } = await routineOf(fx, walter.id, { type: "dm" });
  await fire();
  await drainOutbox(fx.db, handlers);
  const [run] = await agentRunsOf(fx);
  expect(run?.status).toBe("waiting_input");

  expect(await wakeParkedWithRoom(fx.db)).toEqual([run?.id ?? ""]);
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(0);
  expect((await runById(fx, run?.id ?? ""))?.status).toBe("waiting_input");
  expect(await wakeParkedWithRoom(fx.db)).toEqual([]);
  // Walter's row and the agent's owner's: the run still waits on that plan.
  expect((await planWaitRows(fx)).map((r) => r.doneAt)).toEqual([null, null]);

  // Each time the 10 minutes are over it is woken once more, never again a minute later.
  const start = Date.now();
  try {
    for (const minutes of [11, 22, 33]) {
      setSystemTime(new Date(start + minutes * 60_000));
      expect(await wakeParkedWithRoom(fx.db)).toEqual([run?.id ?? ""]);
      await drainOutbox(fx.db, handlers);
      setSystemTime(new Date(start + (minutes + 1) * 60_000));
      expect(await wakeParkedWithRoom(fx.db)).toEqual([]);
    }
  } finally {
    setSystemTime();
  }
  expect(seen).toHaveLength(0);
});
