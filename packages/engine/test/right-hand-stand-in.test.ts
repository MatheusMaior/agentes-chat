import { afterEach, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL, MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  type Brain,
  createJobHandlers,
  drainOutbox,
  getAgentBrain,
  type MachineStatus,
  openPersonAgentDm,
  postPersonMessage,
  postStandInLine,
  RIGHT_HAND,
  resumeRunsWaitingForMachine,
  rightHandStandIn,
  STAND_IN_LINE,
  servingPlanFor,
  servingPlans,
  setAccountServes,
  setAgentBrain,
  setPlanKeyFallback,
  standInWhy,
} from "../src";
import { agentAiState, backgroundAiState } from "../src/ai-status";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/*
 * ADR 0137 §7, amended 2026-11-15: the right hand always has a runnable AI when the workspace has one. A plan signed in
 * on the workspace's own computer wins without anyone choosing it; while its plan can't think, another plan on an
 * online computer or the workspace's key answers, with one line under the reply. With nothing at all, its no-AI card.
 */

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const WALTERS = "0193eeee-0000-4000-8000-0000000000a1";
const HOMES = "0193eeee-0000-4000-8000-0000000000b1";

const statusOf = (id: string, over: Partial<MachineStatus> = {}): MachineStatus => ({
  id,
  orgId: "org",
  name: "MacBook",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: { claude: { version: "2.1.318", loggedIn: true }, detectedAt: new Date().toISOString() },
  ...over,
});

/** Acme with Lodi, Walter's MacBook (he is the owner), João a member, and the fixture's API key ("main"). */
async function world() {
  const fx = await setup({ rightHand: true });
  f = fx;
  const pair = async (name: string) =>
    (await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, { name, protocol: ACCOUNTS_PROTOCOL }))
      .machineId;
  const laptop = await pair("MacBook");
  const joao = await addMember(fx.db, fx.org.id, "member", "joao");
  const account = (id: string, machineId: string, label: string) =>
    fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label,
      // Older automatic names said their plan ("Claude Max"): people read them as "Claude · Max".
      plan: label.split(" ")[1]?.toLowerCase() ?? null,
      status: "active",
      createdBy: fx.owner.id,
      shared: true,
    });
  const lodi = async () => {
    const [row] = await fx.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!row) throw new Error("no right hand");
    return row;
  };
  const lines = async (channelId: string) =>
    (await fx.db.select().from(schema.messages).where(eq(schema.messages.channelId, channelId))).filter(
      (m) => m.meta.bodyCode === STAND_IN_LINE,
    );
  const cards = async (channelId: string) =>
    (await fx.db.select().from(schema.messages).where(eq(schema.messages.channelId, channelId))).filter(
      (m) => m.meta.bodyCode === "no_ai",
    );
  return { fx, pair, laptop, joao, account, lodi, lines, cards };
}

test("a computer's own sign-in only, plus a key: Lodi answers on the key, shows ready, and says why once in 6h", async () => {
  const { fx, lodi, lines, cards } = await world();
  // Its brain left on a plan with no account behind it: that names no computer, so it can't think there.
  await fx.db
    .update(schema.agents)
    .set({ brain: "claude_code", brainAccountId: null })
    .where(eq(schema.agents.id, (await lodi()).id));
  const agent = await lodi();
  const machines = { status: async (id: string) => statusOf(id) };
  expect(await agentAiState({ db: fx.db, gateway: fx.gateway, machines }, agent, undefined, fx.owner.id)).toMatchObject(
    { state: "ready", standIn: { via: "main", plan: "Claude", code: "no_computer" } },
  );
  let turns = 0;
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      turns++;
      yield { type: "done", text: "from the plan" };
    },
  };
  const handlers = createJobHandlers({ ...fx.jobDeps, brains: { claude_code: () => brain }, machines });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "done", brain: "model" });
  expect(turns).toBe(0);
  expect(await cards(dm.id)).toEqual([]);
  const said = await lines(dm.id);
  expect(said.map((m) => m.body)).toEqual([
    "The Claude account needs a computer, so I answered with the workspace's API key (billed by use).",
  ]);
  expect(said[0]?.meta.noAi).toMatchObject({
    agentId: agent.id,
    standIn: { via: "main", plan: "Claude", why: "needsComputer", viaKind: "key" },
  });
  // The reply itself carries no fallback note: the line says it.
  const reply = (await fx.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id))).find(
    (m) => m.authorAgentId === agent.id && !m.meta.bodyCode,
  );
  expect(reply?.meta.brainFallback).toBeUndefined();
  // A second message in the same 6 hours: answered again, no second line.
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "And now?" });
  await drainOutbox(fx.db, handlers);
  expect(await lines(dm.id)).toHaveLength(1);
});

test("a plan kept to its owner: another person's 'Your AI' names the key that answers them, not nobody", async () => {
  const { fx, laptop, joao, account, lodi } = await world();
  await account(WALTERS, laptop, "Claude Max");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, {
    brain: "claude_code",
    account: WALTERS,
  });
  await setAccountServes({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, WALTERS, "owner");
  const agentId = (await lodi()).id;
  expect(await getAgentBrain({ db: fx.db }, joao.id, fx.org.id, agentId, "mine")).toMatchObject({
    workspaceAi: { brain: "model", servesYou: true, key: { label: "main" } },
  });
  expect(await getAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, agentId, "mine")).toMatchObject({
    workspaceAi: { brain: "claude_code", ownerId: fx.owner.id, servesYou: true },
  });
});

test("a run that ended with no reply gets no stand-in line", async () => {
  const { fx, lodi, lines } = await world();
  await fx.db
    .update(schema.agents)
    .set({ brain: "claude_code", brainAccountId: null })
    .where(eq(schema.agents.id, (await lodi()).id));
  const agent = await lodi();
  const machines = { status: async (id: string) => statusOf(id) };
  const handlers = createJobHandlers({ ...fx.jobDeps, machines });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  if (!run) throw new Error("no run");
  // The reply and its line gone: the same run, as if it had said nothing, posts no line.
  await fx.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.agentRunId, run.id));
  const standIn = { via: "main", plan: "Claude", code: "no_computer", viaKind: "key" as const, sameMaker: false };
  expect(await postStandInLine({ db: fx.db, pubsub: fx.pubsub }, run, standIn)).toBeNull();
  // With its reply back, the line comes.
  await fx.db
    .update(schema.messages)
    .set({ deletedAt: null })
    .where(and(eq(schema.messages.agentRunId, run.id), sql`${schema.messages.meta}->>'bodyCode' is null`));
  // Another plan of the same maker answering is the usual failover: still no line.
  const failover = { ...standIn, via: "Claude · Team", viaKind: "plan" as const, sameMaker: true };
  expect(await postStandInLine({ db: fx.db, pubsub: fx.pubsub }, run, failover)).toBeNull();
  expect(await postStandInLine({ db: fx.db, pubsub: fx.pubsub }, run, standIn)).not.toBeNull();
  expect((await lines(dm.id)).filter((m) => !m.deletedAt)).toHaveLength(1);
});

test("the stand-in follows the one order of use: the person's own first, then by place, oldest first", async () => {
  const { fx, laptop, joao, account } = await world();
  // The always-on computer: a managed one that connected (`workspaceHomeId`). Being it, or online, is no reason to go first.
  const [home] = await fx.db
    .insert(schema.machines)
    .values({ orgId: fx.org.id, name: "Acme computer", kind: "managed", tokenHash: "fake-token-hash-home" })
    .returning({ id: schema.machines.id });
  if (!home) throw new Error("no home");
  await account(WALTERS, laptop, "Claude Max");
  await account(HOMES, home.id, "Claude Team");
  const order = async (person: string | null) => (await servingPlans(fx.db, fx.org.id, person)).map((p) => p.id);
  expect(await order(fx.owner.id)).toEqual([WALTERS, HOMES]);
  expect(await order(null)).toEqual([WALTERS, HOMES]);
  // A place in the order of use comes before the unplaced.
  await fx.db.update(schema.machineAccounts).set({ useOrder: 0 }).where(eq(schema.machineAccounts.id, HOMES));
  expect(await order(fx.owner.id)).toEqual([HOMES, WALTERS]);
  // Online is a filter, never a re-sort.
  await fx.db
    .update(schema.machines)
    .set({ online: true, lastSeenAt: new Date() })
    .where(eq(schema.machines.id, laptop));
  expect(await order(fx.owner.id)).toEqual([HOMES, WALTERS]);
  expect((await servingPlans(fx.db, fx.org.id, fx.owner.id, { online: true })).map((p) => p.id)).toEqual([WALTERS]);
  // A key-less workspace AI: João's DM thinks with the first of them without anyone choosing it.
  await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  expect(await servingPlanFor(fx.db, { orgId: fx.org.id, brain: "model", credentialId: null }, joao.id)).toMatchObject({
    brainAccountId: HOMES,
  });
});

test("a plan on a laptop that is away: the chat and its routines answer on the key, the chat says why", async () => {
  const { fx, laptop, account, lodi, lines } = await world();
  await account(WALTERS, laptop, "Claude Max");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, {
    brain: "claude_code",
    account: WALTERS,
  });
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, { onlyOwner: false });
  const agent = await lodi();
  const machines = {
    status: async (id: string) => statusOf(id, { online: false, lastSeenAt: new Date(0).toISOString() }),
  };
  const deps = { db: fx.db, gateway: fx.gateway, machines };
  expect(await agentAiState(deps, agent, undefined, fx.owner.id)).toMatchObject({
    state: "ready",
    standIn: { via: "main", plan: "Claude · Max", code: "machine_offline" },
  });
  expect(await backgroundAiState(deps, agent)).toMatchObject({ state: "ready", standIn: { via: "main" } });
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield { type: "done", text: "from the plan" };
    },
  };
  const handlers = createJobHandlers({ ...fx.jobDeps, brains: { claude_code: () => brain }, machines });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "done", brain: "model" });
  expect((await lines(dm.id)).map((m) => m.body)).toEqual([
    "The computer the Claude · Max account is on is away, so I answered with the workspace's API key (billed by use).",
  ]);
});

test("its computer away for our own work, with a key: the key still stands in first, in its status and its run", async () => {
  const { fx, laptop, account, lodi } = await world();
  await account(WALTERS, laptop, "Claude Max");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, {
    brain: "claude_code",
    account: WALTERS,
  });
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, { onlyOwner: false });
  const agent = await lodi();
  const gone = { online: false, lastSeenAt: new Date(0).toISOString() };
  // The workspace's own computer away past every grace, and any computer we say is away for our work (`moving`).
  for (const over of [
    { ...gone, kind: "managed" as const },
    { ...gone, moving: true },
  ]) {
    const machines = { status: async (id: string) => statusOf(id, over) };
    const deps = { db: fx.db, gateway: fx.gateway, machines };
    expect(await agentAiState(deps, agent, undefined, fx.owner.id)).toMatchObject({
      state: "ready",
      standIn: { via: "main", code: "machine_offline" },
    });
    expect(await backgroundAiState(deps, agent)).toMatchObject({ state: "ready", standIn: { via: "main" } });
  }
  const machines = { status: async (id: string) => statusOf(id, { ...gone, kind: "managed" }) };
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield { type: "done", text: "from the plan" };
    },
  };
  const handlers = createJobHandlers({ ...fx.jobDeps, brains: { claude_code: () => brain }, machines });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "done", brain: "model" });
});

test("a computer gone a moment ago (a restart) is waited for: its own plan answers, nothing stands in", async () => {
  const { fx, laptop, account, lodi, lines } = await world();
  await account(WALTERS, laptop, "Claude Max");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, {
    brain: "claude_code",
    account: WALTERS,
  });
  const agent = await lodi();
  // Away for the run's first look (a server restart), back a moment later.
  let backAt = 0;
  const machines = {
    status: async (id: string) => {
      if (!backAt) backAt = Date.now() + 600;
      return Date.now() < backAt
        ? statusOf(id, { online: false, lastSeenAt: new Date(Date.now() - 5_000).toISOString() })
        : statusOf(id);
    },
  };
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield { type: "done", text: "from the plan" };
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines,
    computerBlipWaitMs: 2_000,
  });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "done", brain: "claude_code" });
  expect(await lines(dm.id)).toEqual([]);
});

test("no key, its computer waking from standby past the run's wait: it waits without a word, then answers", async () => {
  const { fx, laptop, account, lodi, lines, cards } = await world();
  await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  await account(WALTERS, laptop, "Claude Max");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, {
    brain: "claude_code",
    account: WALTERS,
  });
  const agent = await lodi();
  // A cold start: still waking when the run's own wait for it ends.
  let awake = false;
  const woke: string[] = [];
  const machines = {
    status: async (id: string) =>
      statusOf(
        id,
        awake ? {} : { online: false, standby: true, kind: "managed", lastSeenAt: new Date(0).toISOString() },
      ),
    wake: async (id: string) => {
      woke.push(id);
    },
  };
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield { type: "done", text: "from the plan" };
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines,
    computerBlipWaitMs: 10,
    computerWakeWaitMs: 200,
  });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  let [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "waiting_input", waitingMachineId: laptop });
  expect(woke).toEqual([laptop]);
  expect(await cards(dm.id)).toEqual([]);

  awake = true;
  await resumeRunsWaitingForMachine(fx.db, laptop);
  await drainOutbox(fx.db, handlers);
  [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "done", brain: "claude_code" });
  expect(await cards(dm.id)).toEqual([]);
  expect(await lines(dm.id)).toEqual([]);
});

test("no key, the workspace's own computer down past every grace (its host rebooting): it waits, then answers", async () => {
  const { fx, laptop, account, lodi, lines, cards } = await world();
  await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  await account(WALTERS, laptop, "Claude Max");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, {
    brain: "claude_code",
    account: WALTERS,
  });
  const agent = await lodi();
  let back = false;
  const machines = {
    status: async (id: string) =>
      statusOf(
        id,
        back ? { kind: "managed" } : { online: false, kind: "managed", lastSeenAt: new Date(0).toISOString() },
      ),
  };
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield { type: "done", text: "from the plan" };
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines,
    computerBlipWaitMs: 10,
    computerWakeWaitMs: 10,
  });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  let [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "waiting_input", waitingMachineId: laptop });
  expect(await cards(dm.id)).toEqual([]);

  back = true;
  await resumeRunsWaitingForMachine(fx.db, laptop);
  await drainOutbox(fx.db, handlers);
  [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "done", brain: "claude_code" });
  expect(await cards(dm.id)).toEqual([]);
  expect(await lines(dm.id)).toEqual([]);
});

test("another plan online stands in before the key, and thinks on its own computer", async () => {
  const { fx, pair, laptop, account, lodi, lines } = await world();
  const office = await pair("Office");
  await account(WALTERS, laptop, "Claude Max");
  await account(HOMES, office, "Claude Team");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, {
    brain: "claude_code",
    account: WALTERS,
  });
  const agent = await lodi();
  await fx.db
    .update(schema.machines)
    .set({ online: true, lastSeenAt: new Date() })
    .where(eq(schema.machines.id, office));
  const machines = {
    status: async (id: string) =>
      statusOf(id, id === office ? {} : { online: false, lastSeenAt: new Date(0).toISOString() }),
  };
  const thought: string[] = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn) {
      thought.push(turn.session?.machineId ?? "");
      yield { type: "done", text: "from the team plan" };
    },
  };
  const handlers = createJobHandlers({ ...fx.jobDeps, brains: { claude_code: () => brain }, machines });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  expect(thought).toEqual([office]);
  // Another Claude plan of the workspace answered: the usual failover, at no extra cost, so no line under the reply.
  expect(await lines(dm.id)).toEqual([]);
});

test("its plan's CLI failing mid-turn: the key takes the turn over, with its line", async () => {
  const { fx, laptop, account, lodi, lines, cards } = await world();
  await account(WALTERS, laptop, "Claude Max");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, {
    brain: "claude_code",
    account: WALTERS,
  });
  const agent = await lodi();
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield {
        type: "error",
        code: "claude_failed",
        message: "Claude Code ended without an answer (exit 1)",
        retryable: true,
      };
    },
  };
  const machines = { status: async (id: string) => statusOf(id) };
  const handlers = createJobHandlers({ ...fx.jobDeps, brains: { claude_code: () => brain }, machines });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "done", brain: "model" });
  expect(await cards(dm.id)).toEqual([]);
  expect((await lines(dm.id)).map((m) => m.meta.noAi)).toMatchObject([{ standIn: { why: "cant" } }]);
});

test("no computer and no key: the no-AI card stays, and nothing stands in", async () => {
  const { fx, lodi, cards, lines } = await world();
  await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  const agent = await lodi();
  const machines = { status: async (id: string) => statusOf(id) };
  expect(await agentAiState({ db: fx.db, gateway: fx.gateway, machines }, agent, undefined, fx.owner.id)).toMatchObject(
    { state: "no_ai", reason: "no_key" },
  );
  const handlers = createJobHandlers({ ...fx.jobDeps, machines });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  expect(await cards(dm.id)).toHaveLength(1);
  expect(await lines(dm.id)).toEqual([]);
});

test("the key takes over at the plan's limit only with the switch on, never for one model's limit; for the rest, always", async () => {
  const { fx, laptop, account, lodi } = await world();
  await account(WALTERS, laptop, "Claude Max");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, {
    brain: "claude_code",
    account: WALTERS,
  });
  const agent = await lodi();
  const via = async (code: string, scope?: "model") =>
    (await rightHandStandIn({ db: fx.db, gateway: fx.gateway }, agent, fx.owner.id, code, { scope }))?.viaKind;
  expect(await via("plan_limit")).toBeUndefined();
  expect(await via("machine_offline")).toBe("key");
  await setPlanKeyFallback(fx.db, fx.owner.id, fx.org.id, true);
  expect(await via("plan_limit")).toBe("key");
  expect(await via("plan_limit", "model")).toBeUndefined();
});

test("the line's reason follows the plan's code", () => {
  expect(standInWhy("no_computer")).toBe("needsComputer");
  expect(standInWhy("not_logged_in")).toBe("needsComputer");
  expect(standInWhy("machine_offline")).toBe("away");
  expect(standInWhy("plan_limit")).toBe("limit");
  expect(standInWhy("plan_unattended")).toBe("notShared");
  expect(standInWhy("runner_outdated")).toBe("cant");
});
