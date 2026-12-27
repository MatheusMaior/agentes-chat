import { afterEach, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL, LOCKED_BRAIN_PROTOCOL, MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  addRunStep,
  answerNow,
  type Brain,
  BrainFailure,
  type BrainTurn,
  createAgentRuns,
  createClaudeCodeBrain,
  createJobHandlers,
  drainOutbox,
  getAgentBrain,
  insertMessage,
  listMessages,
  type MachineStatus,
  machineAgents,
  OpencodeBrain,
  openPersonAgentDm,
  PLAN_OPENED_JOB,
  postPersonMessage,
  queuePlanOpenedEmail,
  RIGHT_HAND,
  RIGHT_HAND_TURN,
  resolveBrain,
  rightHandNoAiReason,
  setAccountServes,
  setAgentBrain,
  UNAVAILABLE_CODES,
} from "../src";
import { agentAiState } from "../src/ai-status";
import { stoppedForTools } from "../src/runs";
import { paysExtraUsage } from "../src/usage-pause";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/*
 * ADR 0137 §1, §4 and §7, amended 2026-11-04: the team's right hand thinks with a person's Claude plan, as that plan's
 * CLI on the computer where it is signed in, locked down to its own tools; the plan's owner pays; "Atende outras
 * pessoas" decides whether other people's DMs think with it. Amended 2026-11-15: when that plan can't think, another
 * plan or the workspace's key stands in (right-hand-stand-in.test.ts); with nothing to stand in, it says why.
 */

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const ANAS = "0193dddd-0000-4000-8000-0000000000a1";
const CAIOS = "0193dddd-0000-4000-8000-0000000000c1";

const statusOf = (id: string, over: Partial<MachineStatus> = {}): MachineStatus => ({
  id,
  orgId: "org",
  name: "Mac",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: { claude: { version: "2.1.318", loggedIn: true }, detectedAt: new Date().toISOString() },
  ...over,
});

/** Lodi, Ana's computer with her Claude account and Caio's (an admin), Bia a member. */
async function world() {
  const fx = await setup({ rightHand: true });
  f = fx;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Mac",
    protocol: ACCOUNTS_PROTOCOL,
    exec: true,
  });
  await fx.db
    .update(schema.machines)
    .set({ executors: { claude: { version: "2.1.318", loggedIn: true }, detectedAt: new Date().toISOString() } })
    .where(eq(schema.machines.id, machineId));
  const bia = await addMember(fx.db, fx.org.id, "member", "bia");
  const caio = await addMember(fx.db, fx.org.id, "admin", "caio");
  const account = (id: string, createdBy: string, kind = "claude_code") =>
    fx.db
      .insert(schema.machineAccounts)
      .values({ id, orgId: fx.org.id, machineId, kind, label: id, status: "active", createdBy, shared: true });
  await account(ANAS, fx.owner.id);
  await account(CAIOS, caio.id);
  const lodi = async () => {
    const [row] = await fx.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!row) throw new Error("no right hand");
    return row;
  };
  /** Nothing can stand in for Lodi's plan (ADR 0137 §7, amended): no API key, and Caio's plan serves only him. */
  const noStandIn = async () => {
    await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    await fx.db
      .update(schema.machineAccounts)
      .set({ serves: "owner", useMode: "owner" })
      .where(eq(schema.machineAccounts.id, CAIOS));
  };
  return { fx, deps: { db: fx.db }, machineId, bia, caio, lodi, account, noStandIn };
}

const codeOf = (p: Promise<unknown>) => p.then(() => null).catch((e: { code?: string }) => e.code);

test("Lodi takes a Claude plan signed in as an account, never a computer's own sign-in, and stays on no computer", async () => {
  const { fx, deps, machineId, caio, lodi } = await world();
  const id = (await lodi()).id;
  expect(await codeOf(setAgentBrain(deps, fx.owner.id, fx.org.id, id, { brain: "claude_code" }))).toBe(
    "brain.right_hand_account",
  );
  // Before a plan: the computer it would sign one in on, the caller's.
  const before = await getAgentBrain(deps, fx.owner.id, fx.org.id, id);
  expect(before).toMatchObject({ brain: "model", computer: { machineId }, canUsePlans: true });
  const view = await setAgentBrain(deps, fx.owner.id, fx.org.id, id, { brain: "claude_code", account: ANAS });
  expect(view).toMatchObject({ brain: "claude_code", account: ANAS, computer: { machineId }, onlyOwner: true });
  expect(await lodi()).toMatchObject({
    brain: "claude_code",
    brainAccountId: ANAS,
    machineId: null,
    planForOthers: false,
  });
  // Its audience is its own: everyone still has their DM with it.
  expect((await lodi()).audienceMode).toBe("everyone");
  // Its user there holds the sign-in while it thinks (system mode lends the folder by the `agents` frame).
  const listed = (await machineAgents(fx.db, fx.org.id, machineId)).find((a) => a.id === id);
  expect(listed).toMatchObject({ account: ANAS });
  // It thinks on several plans, sandboxed ones too: no containers service of its own (ADR 0169).
  expect(listed?.containers).toBeUndefined();
  // An admin's view: Ana's plan, not theirs to give; "Atende outras pessoas" as for any agent on its owner's plan.
  expect(await getAgentBrain(deps, caio.id, fx.org.id, id)).toMatchObject({ canUsePlans: false, account: ANAS });
  expect(await codeOf(setAgentBrain(deps, caio.id, fx.org.id, id, { account: ANAS, onlyOwner: true }))).toBeNull();
  await setAgentBrain(deps, fx.owner.id, fx.org.id, id, { onlyOwner: false });
  expect((await lodi()).planForOthers).toBe(true);
  // Anyone who sets Lodi's AI takes it back to a key.
  await setAgentBrain(deps, caio.id, fx.org.id, id, { brain: "model" });
  expect(await lodi()).toMatchObject({ brain: "model", brainAccountId: null, machineId: null });
  // Caio gives it his own.
  await setAgentBrain(deps, caio.id, fx.org.id, id, { brain: "claude_code", account: CAIOS });
  expect(await lodi()).toMatchObject({ brainAccountId: CAIOS, planForOthers: false });
});

test("a plan given to Lodi starts with its switch off, whatever was set before it", async () => {
  const { fx, deps, caio, lodi } = await world();
  const id = (await lodi()).id;
  await setAgentBrain(deps, fx.owner.id, fx.org.id, id, { brain: "claude_code", account: ANAS });
  expect(await lodi()).toMatchObject({ brainAccountId: ANAS, planForOthers: false });
  // Ana opens hers to others; moved straight onto Caio's plan, his starts closed.
  await setAgentBrain(deps, fx.owner.id, fx.org.id, id, { onlyOwner: false });
  await setAgentBrain(deps, caio.id, fx.org.id, id, { account: CAIOS });
  expect(await lodi()).toMatchObject({ brainAccountId: CAIOS, planForOthers: false });
  // Its long work never spends a plan's paid extra usage.
  expect(paysExtraUsage(await lodi())).toBe(false);
});

test("its turns think on the plan's computer and owner; another person's DM while a plan serves them", async () => {
  const { fx, deps, machineId, bia, caio, lodi } = await world();
  await setAgentBrain(deps, fx.owner.id, fx.org.id, (await lodi()).id, { brain: "claude_code", account: ANAS });
  const agent = await lodi();
  const runIn = async (userId: string) => {
    const dm = await openPersonAgentDm(fx.db, fx.org.id, userId, agent.id);
    const m = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, userId, fx.org.id, dm.id, { body: "oi" });
    const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, m.id));
    if (!run) throw new Error("no run");
    return { run, dm };
  };
  const machines = { status: async (id: string) => statusOf(id) };
  const ana = await runIn(fx.owner.id);
  const plan = await resolveBrain({ db: fx.db, machines }, agent, ana.run, ana.dm.id);
  expect(plan).toMatchObject({ kind: "claude_code", account: { id: ANAS }, session: { machineId } });
  expect(plan.unavailable).toBeUndefined();
  // Bia's DM: Ana's plan serves the whole workspace (ADR 0059 §3), so it thinks for Bia too.
  const theirs = await runIn(bia.id);
  const open = await lodi();
  expect(await resolveBrain({ db: fx.db, machines }, open, theirs.run, theirs.dm.id)).toMatchObject({
    account: { id: ANAS },
  });
  expect((await resolveBrain({ db: fx.db, machines }, open, theirs.run, theirs.dm.id)).unavailable).toBeUndefined();
  // Ana keeps hers to herself: Bia's DM thinks with Caio's, which still serves everyone.
  await setAccountServes({ db: fx.db }, fx.owner.id, fx.org.id, ANAS, "owner");
  const onCaios = await resolveBrain({ db: fx.db, machines }, open, theirs.run, theirs.dm.id);
  expect(onCaios).toMatchObject({ account: { id: CAIOS } });
  expect(onCaios.unavailable).toBeUndefined();
  // Caio too: no plan serves Bia, so the workspace's key answers her, its reply saying why (ADR 0137 §7, amended).
  await setAccountServes({ db: fx.db }, caio.id, fx.org.id, CAIOS, "owner");
  expect((await resolveBrain({ db: fx.db, machines }, open, theirs.run, theirs.dm.id)).unavailable).toMatchObject({
    code: "plan_not_shared",
  });
  expect(await agentAiState({ db: fx.db, gateway: fx.gateway, machines }, open, undefined, bia.id)).toMatchObject({
    state: "ready",
    standIn: { via: "main", code: "plan_not_shared" },
  });
  // With no key either, her line names whose the plans are, with no plan of hers to connect yet.
  await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  expect(await agentAiState({ db: fx.db, gateway: fx.gateway, machines }, open, undefined, bia.id)).toMatchObject({
    state: "no_ai",
    reason: "plans_not_yours",
    plan: "Claude",
  });
  await setAccountServes({ db: fx.db }, fx.owner.id, fx.org.id, ANAS, "everyone");
  // A runner that can't lock Claude Code down never gets its turn.
  const old = { status: async (id: string) => statusOf(id, { protocol: LOCKED_BRAIN_PROTOCOL - 1 }) };
  expect((await resolveBrain({ db: fx.db, machines: old }, open, ana.run, ana.dm.id)).unavailable).toMatchObject({
    code: "runner_outdated",
  });
  // With nothing to stand in, its state says the computer is away, not "no AI".
  const away = { status: async (id: string) => statusOf(id, { online: false }) };
  expect(await agentAiState({ db: fx.db, gateway: fx.gateway, machines: away }, open)).toEqual({ state: "waiting" });
});

test("its computer asleep and nothing to stand in: one line says why, the run fails at once, no wait", async () => {
  const { fx, deps, lodi, noStandIn } = await world();
  await noStandIn();
  await setAgentBrain(deps, fx.owner.id, fx.org.id, (await lodi()).id, { brain: "claude_code", account: ANAS });
  const agent = await lodi();
  let turns = 0;
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      turns++;
      yield { type: "done", text: "nope" };
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { online: false, lastSeenAt: new Date(0).toISOString() }) },
  });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "oi" });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run?.status).toBe("failed");
  expect(run?.brain).not.toBe("model");
  expect(turns).toBe(0);
  const cards = (await fx.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id))).filter(
    (m) => m.meta.bodyCode === "no_ai",
  );
  expect(cards).toHaveLength(1);
  expect(cards[0]?.meta.noAi).toMatchObject({ agentId: agent.id, reason: "computer_away" });
  // Nothing went to the API (no model call recorded for it).
  const usage = await fx.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.agentId, agent.id));
  expect(usage.filter((u) => u.billedTo !== "plan")).toEqual([]);
});

test("its computer away for what we do to it and nothing to stand in: the run waits for it, saying so, never 'no AI'", async () => {
  const { fx, deps, lodi, noStandIn } = await world();
  await noStandIn();
  await setAgentBrain(deps, fx.owner.id, fx.org.id, (await lodi()).id, { brain: "claude_code", account: ANAS });
  const agent = await lodi();
  let turns = 0;
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      turns++;
      yield { type: "done", text: "nope" };
    },
  };
  const maintenance = {
    kind: "host_maintenance" as const,
    since: new Date().toISOString(),
    eta: new Date(Date.now() + 20 * 60_000).toISOString(),
    detail: null,
    away: true,
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: {
      status: async (id) =>
        statusOf(id, { online: false, lastSeenAt: new Date(0).toISOString(), moving: true, maintenance }),
    },
  });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "oi" });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run?.status).toBe("waiting_input");
  expect(turns).toBe(0);
  const posted = await fx.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id));
  expect(posted.filter((m) => m.meta.bodyCode === "no_ai")).toEqual([]);
  // Its line says the server is under maintenance and when it is back, and that it answers then.
  const waiting = posted.find((m) => m.meta.bodyCode === "brain_unavailable");
  expect(waiting?.body).toContain("on a server under maintenance");
  expect(waiting?.body).toContain("I'll answer when it's back.");
});

test("its plan's CLI failing and nothing to stand in: its line says what the CLI said", async () => {
  const { fx, deps, lodi, noStandIn } = await world();
  await noStandIn();
  await setAgentBrain(deps, fx.owner.id, fx.org.id, (await lodi()).id, { brain: "claude_code", account: ANAS });
  const agent = await lodi();
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield {
        type: "error",
        code: "claude_failed",
        message: "Claude Code ended without an answer (exit 1): Error: Invalid settings file: hooks must be an object",
        retryable: true,
      };
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "oi" });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run?.status).toBe("failed");
  const cards = (await fx.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id))).filter(
    (m) => m.meta.bodyCode === "no_ai",
  );
  expect(cards.map((m) => m.meta.noAi)).toMatchObject([
    { reason: "cli_failed", why: "Invalid settings file: hooks must be an object" },
  ]);
  expect(cards[0]?.body).toBe(
    "I can't answer now: my plan's AI stopped with an error (Invalid settings file: hooks must be an object).",
  );
});

test("a request no person made, on a plan that answers only its owner: its line never says to connect a plan", async () => {
  const { fx, deps, lodi: helper, noStandIn } = await world();
  await noStandIn();
  await setAgentBrain(deps, fx.owner.id, fx.org.id, (await helper()).id, { brain: "claude_code", account: ANAS });
  const agent = await helper();
  let turns = 0;
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      turns++;
      yield { type: "done", text: "ok" };
    },
  };
  const machines = { status: async (id: string) => statusOf(id) };
  const handlers = createJobHandlers({ ...fx.jobDeps, brains: { claude_code: () => brain }, machines });
  // Another agent asks it on its own, in a channel: nobody is behind that.
  const asked = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "agent", agentId: fx.agent.id, runId: null, hop: 1, stretchId: null },
    body: `@${agent.handle} cria o canal de vendas`,
  });
  const [run] = await createAgentRuns(fx.db, asked, [agent.id], "mention");
  if (!run) throw new Error("no run");
  // A plan that serves only its owner.
  await setAccountServes({ db: fx.db }, fx.owner.id, fx.org.id, ANAS, "owner");
  expect((await resolveBrain({ db: fx.db, machines }, agent, run, fx.general.id)).unavailable).toMatchObject({
    code: "plan_unattended",
  });
  await drainOutbox(fx.db, handlers);
  const [ended] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(ended?.status).toBe("failed");
  expect(turns).toBe(0);
  const cards = (await fx.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, agent.id))).filter(
    (m) => m.meta.bodyCode === "no_ai",
  );
  expect(cards.map((m) => (m.meta.noAi as { reason?: string }).reason)).toEqual(["plan_unattended"]);
  expect(cards[0]?.body).toBe(
    "I didn't answer: the request didn't come from a person, and the workspace's plan serves only its owner.",
  );
});

test("its CLI killed at a tool of its own after a bridge call: nothing of the turn is posted, only its line", async () => {
  const { fx, deps, lodi } = await world();
  await setAgentBrain(deps, fx.owner.id, fx.org.id, (await lodi()).id, { brain: "claude_code", account: ANAS });
  const agent = await lodi();
  const message = "Codex used a tool of its own (tool_call: view_image), so the turn stopped.";
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield { type: "text_delta", text: "Looking it up for you " };
      yield { type: "tool_call", id: "c1", name: "search", input: {}, executed: { content: "ok" } };
      yield { type: "error", code: "tools_not_locked", message, retryable: false };
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "oi" });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run?.status).toBe("failed");
  const said = (await fx.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id))).filter(
    (m) => m.authorAgentId === agent.id,
  );
  expect(said.map((m) => m.meta.bodyCode)).toEqual(["no_ai"]);
  // The line names the tool, so nobody has to open the run to know which it was.
  expect(said[0]?.meta.noAi).toMatchObject({ reason: "plan_tools", why: "view_image" });
  expect(said[0]?.body).toBe("I stopped: my plan's AI tried to use a tool outside agentes.chat (view_image).");
  expect(said.some((m) => m.body.includes("Looking it up"))).toBe(false);
  const steps = await fx.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run?.id ?? ""));
  // What the CLI reached for stays in the run, for whoever looks into the stop.
  expect(steps.map((s) => s.data)).toContainEqual({
    reason: "brain_unavailable",
    code: "tools_not_locked",
    message,
  });
  // Whom it worked for and whose plan it took, for another agent's conversation.
  expect(steps.map((s) => s.data.thoughtWith).find(Boolean)).toEqual({
    person: fx.owner.id,
    brain: "claude_code",
    account: ANAS,
  });
  // The turn was thrown away whole: "Tentar de novo" starts it over though it had looked things up.
  const card = said[0];
  if (!card || !run) throw new Error("no card");
  const answer = () =>
    answerNow(
      { db: fx.db, pubsub: fx.pubsub, gateway: fx.gateway, machines: { status: async (id) => statusOf(id) } },
      fx.owner.id,
      fx.org.id,
      card.id,
    );
  await addRunStep(fx.db, run, "tool_call", { toolUseId: "l1", name: "web_fetch", input: {}, builtIn: true });
  await addRunStep(fx.db, run, "tool_call", { toolUseId: "l2", name: "find_tools", input: {}, builtIn: true });
  // What may have changed something would happen twice.
  const wrote: [Parameters<typeof addRunStep>[2], Record<string, unknown>][] = [
    ["message", { messageId: "m1" }],
    ["approval", { approvalId: "a1" }],
    ["tool_call", { toolUseId: "w1", name: "create_issue", input: {}, builtIn: true }],
    ["tool_call", { toolUseId: "w2", name: "list_issues", input: {}, connector: "Linear" }],
  ];
  for (const [kind, data] of wrote) {
    await addRunStep(fx.db, run, kind, data);
    expect(await answer().catch((e) => e)).toMatchObject({ code: "run.not_restartable" });
    await fx.db
      .delete(schema.agentRunSteps)
      .where(and(eq(schema.agentRunSteps.runId, run.id), eq(schema.agentRunSteps.kind, kind)));
    if (kind === "tool_call")
      await addRunStep(fx.db, run, "tool_call", { toolUseId: "l1", name: "web_fetch", input: {}, builtIn: true });
  }
  expect((await answer()).runs).toHaveLength(1);
});

test("its locked turn is never told of a computer's own tools: it has only ours, and no computer", async () => {
  const { fx, deps, lodi } = await world();
  await setAgentBrain(deps, fx.owner.id, fx.org.id, (await lodi()).id, { brain: "claude_code", account: ANAS });
  const agent = await lodi();
  const systems: string[] = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn) {
      systems.push(turn.system);
      yield { type: "done", text: "Oi!" };
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "oi" });
  await drainOutbox(fx.db, handlers);
  expect(systems).toHaveLength(1);
  expect(systems[0]).toContain("You have no computer here");
  expect(systems[0]).not.toContain("# Your computer's tools");
  expect(systems[0]).not.toContain("your computer's own tools");
  // What changes per turn still reaches it in its messages, as for any computer brain.
  expect(systems[0]).toContain('"# This turn" and "# This conversation" in your messages');
});

test("its plan's CLI failing: its line says so, and what the CLI said stays in the run's steps and is reported", async () => {
  const { fx, deps, lodi, noStandIn } = await world();
  await noStandIn();
  await setAgentBrain(deps, fx.owner.id, fx.org.id, (await lodi()).id, { brain: "claude_code", account: ANAS });
  const agent = await lodi();
  // A CLI that refuses to start on that computer fails every turn the same way, in a few seconds.
  const words = "Claude Code ended without an answer (exit 1): error: the sandbox could not start here";
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield { type: "error", code: "claude_failed", message: words, retryable: true };
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  const asked = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, {
    body: "oi",
  });
  const events = fx.listen(dm.id);
  const reported: { code: string; message: string }[] = [];
  await drainOutbox(fx.db, handlers, {
    onError: (_job, error, outcome) => {
      if (outcome === "failed" && error instanceof BrainFailure)
        reported.push({ code: error.code, message: error.message });
    },
  });
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "failed", error: "no_ai" });
  const cards = (await fx.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id))).filter(
    (m) => m.meta.bodyCode === "no_ai",
  );
  expect(cards.map((m) => (m.meta.noAi as { reason?: string }).reason)).toEqual(["cli_failed"]);
  const steps = await fx.db
    .select({ data: schema.agentRunSteps.data })
    .from(schema.agentRunSteps)
    .where(and(eq(schema.agentRunSteps.runId, run?.id ?? ""), eq(schema.agentRunSteps.kind, "error")));
  expect(steps.map((s) => s.data)).toContainEqual({
    reason: "brain_unavailable",
    code: "claude_failed",
    message: words,
  });
  expect(reported).toEqual([{ code: "claude_failed", message: words }]);
  // The receipt under the person's message says the same, live and on a reload, never only "no AI": another account
  // of that plan wouldn't make the CLI start there.
  const handled = {
    agentId: agent.id,
    runId: run?.id ?? "",
    status: "failed",
    reason: "no_ai",
    errorCode: "cli_failed",
  } as const;
  expect(events).toContainEqual(expect.objectContaining({ type: "message.handled", messageId: asked.id, ...handled }));
  const listed = (await listMessages(fx.db, fx.owner.id, fx.org.id, dm.id)).find((m) => m.id === asked.id);
  expect(listed?.receipts?.handled).toEqual([handled]);
});

test("its turn goes to the runner as the locked-down chat profile, with no checkout and none of the owner's servers", async () => {
  const sent: Record<string, unknown>[] = [];
  const hub = {
    status: async (id: string) => statusOf(id),
    call: async (_machineId: string, request: Record<string, unknown>) => {
      sent.push(request);
      return { runId: "r", final: { type: "done", text: "ok" } };
    },
  };
  let prepared = 0;
  const brain = createClaudeCodeBrain({
    hub: hub as never,
    pubsub: { publish: async () => {}, subscribe: () => () => {} } as never,
    agentScope: async () => ({ id: "a", handle: "lodi" }),
    permissions: () => RIGHT_HAND_TURN,
    // What `agentOwnMcp` gives the right hand (sandbox.test.ts): its chat turn asks, like any chat turn.
    ownMcp: async () => ({}),
    prepare: async () => {
      prepared++;
      return { cwd: "repos/acme/app", prompt: "# Your code", start: "" } as never;
    },
    finalGraceMs: 0,
  });
  const turn = {
    runId: "0193bbbb-0000-7000-8000-000000000001",
    orgId: "o",
    agentId: "a",
    channelId: "c",
    threadRootId: null,
    system: "You are Lodi.",
    messages: [{ role: "user", content: "oi" }],
    tools: [],
    trigger: "oi",
    session: { id: "0193aaaa-0000-7000-8000-000000000001", resume: false, machineId: "m", cwd: "" },
  } satisfies BrainTurn;
  const events = [];
  for await (const e of brain.run(turn, {
    signal: new AbortController().signal,
    executeTool: async () => ({ content: "" }),
  }))
    events.push(e);
  expect(events.at(-1)).toMatchObject({ type: "done" });
  expect(prepared).toBe(0);
  expect(sent[0]).toMatchObject({ op: "brain.turn", permissions: { mode: "chat" }, personalMcp: false, cwd: "" });
  expect(sent[0]).not.toHaveProperty("personWaiting");
  expect(sent[0]).not.toHaveProperty("inCall");
  sent.length = 0;
  for await (const _ of brain.run(
    { ...turn, personWaiting: true, inCall: true },
    { signal: new AbortController().signal, executeTool: async () => ({ content: "" }) },
  ));
  expect(sent[0]).toMatchObject({ personWaiting: true, inCall: true });
  // An older runner reads any mode but `plan` as `work`: nothing is sent to it.
  sent.length = 0;
  hub.status = async (id: string) => statusOf(id, { protocol: LOCKED_BRAIN_PROTOCOL - 1 });
  const refused = [];
  for await (const e of brain.run(turn, {
    signal: new AbortController().signal,
    executeTool: async () => ({ content: "" }),
  }))
    refused.push(e);
  expect(refused).toEqual([expect.objectContaining({ type: "error", code: "runner_outdated" })]);
  expect(sent).toEqual([]);
});

const planOpenedJobs = (fx: Fixture) =>
  fx.db.select().from(schema.outbox).where(eq(schema.outbox.kind, PLAN_OPENED_JOB));

test("Atende outras pessoas: the plan's owner chooses, an admin may override, and the plan's owner gets the email", async () => {
  const { fx, deps, caio, lodi } = await world();
  const id = (await lodi()).id;
  await setAgentBrain(deps, fx.owner.id, fx.org.id, id, { brain: "claude_code", account: ANAS });
  // Ana opens her own plan: nobody to tell.
  await setAgentBrain(deps, fx.owner.id, fx.org.id, id, { onlyOwner: false });
  expect(await planOpenedJobs(fx)).toHaveLength(0);
  await setAgentBrain(deps, fx.owner.id, fx.org.id, id, { onlyOwner: true });
  // Caio, an admin, overrides: it answers others, and Ana hears it.
  const view = await setAgentBrain(deps, caio.id, fx.org.id, id, { onlyOwner: false });
  expect(view.onlyOwner).toBe(false);
  expect((await lodi()).planForOthers).toBe(true);
  const [job] = await planOpenedJobs(fx);
  expect(job?.payload).toMatchObject({ agentId: id, actorId: caio.id, from: { mode: "owner" } });
  await queuePlanOpenedEmail(fx.db, "https://app.test", fx.org.id, String(job?.id), job?.payload ?? {});
  const [mail] = await fx.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "email.send"));
  expect(JSON.stringify(mail?.payload)).toContain(fx.owner.email);
  expect(JSON.stringify(mail?.payload)).not.toContain(caio.email);
});

test("every plan qualifies: OpenCode's, Codex's and Cursor's like Claude's, each signed in as an account", async () => {
  const { fx, deps, machineId, lodi, account } = await world();
  const id = (await lodi()).id;
  const plans = {
    opencode: "0193dddd-0000-4000-8000-0000000000a3",
    codex: "0193dddd-0000-4000-8000-0000000000a2",
    cursor: "0193dddd-0000-4000-8000-0000000000a4",
  } as const;
  for (const [kind, accountId] of Object.entries(plans)) await account(accountId, fx.owner.id, kind);
  // Hers, of every kind (an owner sees Caio's there too: owners may use other people's plans).
  const kinds = (await getAgentBrain(deps, fx.owner.id, fx.org.id, id)).accounts
    .filter((a) => a.mine)
    .map((a) => a.kind)
    .sort();
  expect(kinds).toEqual(["claude_code", "codex", "cursor", "opencode"]);
  await fx.db
    .update(schema.machines)
    .set({
      protocol: MACHINE_PROTOCOL_VERSION,
      executors: {
        codex: { version: "codex-cli 0.165.0" },
        cursor: { version: "2026.10.28-1a2b3c4" },
        opencode: { version: "1.19.5" },
        detectedAt: new Date().toISOString(),
      },
    })
    .where(eq(schema.machines.id, machineId));
  // Never a computer's own sign-in.
  expect(await codeOf(setAgentBrain(deps, fx.owner.id, fx.org.id, id, { brain: "codex" }))).toBe(
    "brain.right_hand_account",
  );
  for (const [kind, accountId] of Object.entries(plans)) {
    const view = await setAgentBrain(deps, fx.owner.id, fx.org.id, id, { brain: kind, account: accountId });
    expect(view).toMatchObject({ brain: kind, account: accountId, computer: { machineId } });
    expect(await lodi()).toMatchObject({ brain: kind, brainAccountId: accountId, machineId: null });
  }
});

test("its DM's line: a runner to update and a CLI with tools of its own each say so, never that it has no AI", () => {
  expect(rightHandNoAiReason("runner_outdated")).toBe("runner_outdated");
  expect(rightHandNoAiReason("tools_not_locked")).toBe("plan_tools");
  expect(UNAVAILABLE_CODES.has("tools_not_locked")).toBe(true);
});

test("a guard's stop names the tool from any runner's words, only as a name, and none when they name none", () => {
  for (const [message, tools] of [
    ["Codex used a tool of its own (tool_call: view_image), so the turn stopped.", "view_image"],
    ["Codex used a tool of its own (command_execution), so the turn stopped.", "command_execution"],
    ["The Devin CLI used a tool of its own (exec), so the turn stopped.", "exec"],
    ["OpenCode called a tool of its own (bash), so the turn stopped.", "bash"],
    ["Cursor used a tool (shell), so the turn stopped.", "shell"],
    ["Grok used a tool of its own (web_search)", "web_search"],
    [
      "Claude Code 2.1.0 offers tools of its own here (Bash, MCP notes, Read, Write), so the turn stopped before it could use them.",
      "Bash, notes, Read",
    ],
    // The model writes the name: nothing but a name's own characters, cut.
    ["Codex used a tool of its own (tool_call: a) b\n<b>*c*</b>), so the turn stopped.", "abbc/b"],
    [`Codex used a tool of its own (tool_call: ${"x".repeat(90)}), so the turn stopped.`, "x".repeat(64)],
    // No name: a runner from before it said one, and the lines that never do.
    ["Codex used a tool of its own (tool_call), so the turn stopped.", ""],
    ["Codex used a tool of its own (unknown), so the turn stopped.", ""],
    ["The Devin CLI used a tool of its own, so the turn stopped.", ""],
    ["Grok Build didn't list its tools, so the turn stopped before it began.", ""],
  ] as const)
    expect(stoppedForTools(message)).toBe(tools);
});

test("its DM's line names the real cause: a model's own limit or region, commands off, a CLI missing, another's plan", () => {
  expect(rightHandNoAiReason("plan_limit")).toBe("plan_limit");
  expect(rightHandNoAiReason("plan_limit", "model")).toBe("model_limit");
  expect(rightHandNoAiReason("plan_limit", "region")).toBe("model_region");
  expect(rightHandNoAiReason("plan_limit", "off")).toBe("model_off");
  expect(rightHandNoAiReason("plan_limit", "inactive")).toBe("plan_inactive");
  expect(rightHandNoAiReason("codex_too_old")).toBe("runner_outdated");
  expect(rightHandNoAiReason("exec_disabled")).toBe("commands_off");
  expect(rightHandNoAiReason("tool_off")).toBe("commands_off");
  expect(rightHandNoAiReason("plan_not_owner")).toBe("plan_not_shared");
  expect(rightHandNoAiReason("plan_unattended")).toBe("plan_unattended");
  for (const code of ["cli_missing", "codex_missing", "opencode_missing", "antigravity_missing"])
    expect(rightHandNoAiReason(code)).toBe("cli_missing");
  // A failure that may pass is a problem on the computer: never "no AI connected", nor that it's away.
  expect(rightHandNoAiReason("runner_error")).toBe("computer_failed");
  // The plan's CLI failing (a provider error through it, its own crash) is the plan's AI's, not its computer's.
  for (const code of ["claude_failed", "codex_failed", "cursor_failed", "grok_failed"])
    expect(rightHandNoAiReason(code)).toBe("cli_failed");
});

test("an OpenCode turn of it goes out as the chat profile with no checkout; an older runner gets nothing", async () => {
  const sent: Record<string, unknown>[] = [];
  let protocol = MACHINE_PROTOCOL_VERSION;
  let prepared = 0;
  const brain = new OpencodeBrain({
    link: {
      status: async (id: string) => ({
        ...statusOf(id, { protocol }),
        executors: { opencode: { version: "1.19.5" }, detectedAt: new Date().toISOString() },
      }),
      turn: async (_m: string, request: Record<string, unknown>, o: { onEvent: (e: unknown) => void }) => {
        sent.push(request);
        o.onEvent({ type: "done", text: "ok" });
        return { type: "done", text: "ok" };
      },
    } as never,
    mcp: async () => ({ token: "t" }),
    permissions: async () => RIGHT_HAND_TURN,
    prepare: async () => {
      prepared++;
      return { cwd: "repos/acme/app", prompt: "# Your code", start: "" } as never;
    },
  } as never);
  const turn = {
    runId: "0193bbbb-0000-7000-8000-000000000002",
    orgId: "o",
    agentId: "a",
    channelId: "c",
    threadRootId: null,
    system: "You are Lodi.",
    messages: [{ role: "user", content: "oi" }],
    tools: [],
    trigger: "oi",
    session: { id: "0193aaaa-0000-7000-8000-000000000002", resume: false, machineId: "m", cwd: "" },
  } as unknown as BrainTurn;
  const run = async () => {
    const out = [];
    for await (const e of brain.run(turn, {
      signal: new AbortController().signal,
      executeTool: async () => ({ content: "" }),
    }))
      out.push(e);
    return out;
  };
  expect((await run()).at(-1)).toMatchObject({ type: "done" });
  expect(prepared).toBe(0);
  expect(sent[0]).toMatchObject({ kind: "opencode", permissions: { mode: "chat" }, cwd: "" });
  sent.length = 0;
  protocol = LOCKED_BRAIN_PROTOCOL - 1;
  expect(await run()).toEqual([expect.objectContaining({ type: "error", code: "runner_outdated" })]);
  expect(sent).toEqual([]);
});
