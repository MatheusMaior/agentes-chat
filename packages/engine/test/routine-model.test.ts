import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  type Brain,
  type BrainTurn,
  createAgent,
  createCredential,
  createDashboard,
  createJobHandlers,
  drainOutbox,
  ForbiddenError,
  getRoutineModel,
  getRoutineView,
  insertWidget,
  type MachineStatus,
  postPersonMessage,
  runRoutineNow,
  updateRoutine,
} from "../src";
import { brainOptions } from "../src/brain-settings";
import type { BrainKind } from "../src/brains/types";
import { lighterModels, routineModelOffers } from "../src/routine-model";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { channelRoutine, routineDeps, routineRow } from "./routine-fixtures";

/**
 * A routine's own model (ADR 0331): its runs think with it on the agent's own brain, the agent's conversations never
 * do, and it is let go where it means nothing (another agent, another brain, another maker's key).
 */

let f: Fixture;
afterEach(() => f?.close());

const executors = { claude: { version: "2.1.318", loggedIn: true }, detectedAt: new Date().toISOString() };
const statusOf = (machineId: string): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "MacBook",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors,
});

/** `@dev` on Claude Code with Opus at high effort; `turns`: what each of its turns was asked to think with. */
async function onClaudeCode() {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "MacBook",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  await f.db.update(schema.machines).set({ executors }).where(eq(schema.machines.id, paired.machineId));
  await setAgent({ machineId: paired.machineId, brain: "claude_code", brainModel: "opus", brainEffort: "high" });
  const turns: Pick<BrainTurn, "model" | "effort">[] = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run({ model, effort }) {
      turns.push({ model, effort });
      yield { type: "done", text: "Nada novo." };
    },
  };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  return { turns, work: () => drainOutbox(f.db, handlers) };
}

const setAgent = (set: Partial<typeof schema.agents.$inferInsert>) =>
  f.db.update(schema.agents).set(set).where(eq(schema.agents.id, f.agent.id));
const edit = (id: string, patch: Parameters<typeof updateRoutine>[4], by = f.owner.id) =>
  updateRoutine(routineDeps(f), by, f.org.id, id, patch);
const codeOf = (p: Promise<unknown>) => p.then(() => null).catch((e: { code?: string }) => e.code);

test("a routine's runs think with its own model; its agent's conversations keep the agent's", async () => {
  const { turns, work } = await onClaudeCode();
  const routine = await channelRoutine(f);
  const lighter = await edit(routine.id, { model: "haiku" });
  expect(lighter.model).toMatchObject({ value: "haiku", label: expect.stringContaining("Haiku") });

  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await work();
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await work();
  expect(turns).toEqual([
    { model: "haiku", effort: "high" },
    { model: "opus", effort: "high" },
  ]);

  // Back to the agent's.
  expect((await edit(routine.id, { model: null })).model).toBeNull();
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await work();
  expect(turns.at(-1)?.model).toBe("opus");
});

test("the agent moved to another brain: the routine's model means nothing there, and its runs go on", async () => {
  const { turns, work } = await onClaudeCode();
  const routine = await channelRoutine(f);
  await edit(routine.id, { model: "haiku" });
  await setAgent({ brain: "model" });

  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await work();
  expect(turns).toEqual([]);
  expect(f.provider.calls.at(-1)?.request.model).toBe(f.agent.model);
  expect((await getRoutineView(f.db, f.owner.id, f.org.id, routine.id))?.model).toBeNull();
  expect(await getRoutineModel(routineDeps(f), f.owner.id, f.org.id, routine.id)).toMatchObject({
    brain: "model",
    agentModel: f.agent.model,
    provider: "anthropic",
  });
});

test("on an API key it takes the models that key calls, and lets one go once the key can't call it", async () => {
  f = await setup({ reply: () => ({ chunks: ["Nada novo."] }) });
  const routine = await channelRoutine(f);
  expect(await codeOf(edit(routine.id, { model: "gpt-6.1-sol" }))).toBe("brain.invalid_model");
  await edit(routine.id, { model: "claude-haiku-5-5" });

  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);
  expect(f.provider.calls.at(-1)?.request.model).toBe("claude-haiku-5-5");

  const openai = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "openai",
    label: "OpenAI",
    apiKey: "sk-test-key-0123456789",
  });
  await setAgent({ model: "gpt-6.1-sol", credentialId: openai.id });
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);
  expect((await getRoutineView(f.db, f.owner.id, f.org.id, routine.id))?.model).toBeNull();
  expect(f.openaiProvider.calls.at(-1)?.request.model).toBe("gpt-6.1-sol");
});

test("moved to another agent, a routine thinks with that agent's model", async () => {
  await onClaudeCode();
  const routine = await channelRoutine(f);
  await edit(routine.id, { model: "haiku" });
  const ops = await createAgent(f.db, f.owner.id, f.org.id, { name: "Ops", handle: "ops" }, { model: f.agent.model });
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ops.id });

  expect((await edit(routine.id, { agentId: ops.id })).model).toBeNull();
  expect((await routineRow(f, routine.id)).model).toBeNull();
});

test("only who may change the routine sees its models or picks one; a widget's routine takes one too", async () => {
  await onClaudeCode();
  const routine = await channelRoutine(f);
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await expect(getRoutineModel(routineDeps(f), bia.id, f.org.id, routine.id)).rejects.toBeInstanceOf(ForbiddenError);
  await expect(edit(routine.id, { model: "haiku" }, bia.id)).rejects.toBeInstanceOf(ForbiddenError);

  const deps = { db: f.db, pubsub: f.pubsub, context: f.context };
  const board = await createDashboard(deps, f.owner.id, f.org.id, {
    title: "Loja",
    audience: "private",
    editPolicy: "owner",
  });
  const widget = await insertWidget(deps, {
    orgId: f.org.id,
    dashboardId: board.id,
    agentId: f.agent.id,
    title: "Vendas",
    prompt: "Vendas de hoje.",
    format: "kpi",
    schedule: "hour",
    spec: { kind: "kpi", value: 1 },
    createdByUserId: f.owner.id,
  });
  expect((await edit(widget.routineId ?? "", { model: "sonnet" })).model?.value).toBe("sonnet");
});

test("with the agent's model at its weekly limit, a routine on a lighter one still runs", async () => {
  const { turns, work } = await onClaudeCode();
  const day = 86_400_000;
  const windows = [
    { kind: "seven_day" as const, usedPercent: 40, resetsAt: new Date(Date.now() + day).toISOString() },
    { kind: "seven_day_opus" as const, usedPercent: 99, resetsAt: new Date(Date.now() + day).toISOString() },
  ];
  const ownUsage = { claude_code: { windows, source: "turn" as const, at: new Date().toISOString() } };
  await f.db.update(schema.machines).set({ executors: { ...executors, ownUsage } });
  const lighter = await channelRoutine(f);
  await edit(lighter.id, { model: "haiku" });
  const heavy = await channelRoutine(f, { prompt: "Veja o Sentry." });
  for (const r of [heavy, lighter]) await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, r.id);
  // As their schedule's: run by hand, a routine goes past the pause line.
  await f.db.update(schema.routineRuns).set({ trigger: "schedule" });
  await work();
  // The one on the agent's Opus waits for the week to turn.
  expect(turns.map((t) => t.model)).toEqual(["haiku"]);
});

test("the lighter models are read against the one an agent really runs, a coding plan's alias too", async () => {
  f = await setup();
  const offers = (brain: string, agentModel: string | null, provider: string | null) =>
    routineModelOffers(f.db, f.org.id, {
      brain: brain as BrainKind,
      agentModel,
      provider,
      endpointKey: null,
      options: brainOptions({ ...statusOf("m"), lastSeenAt: null, deletedAt: null }).filter(
        (o) => o.kind === brain && brain !== "model",
      ),
    });
  const names = async (...of: Parameters<typeof offers>) => lighterModels(await offers(...of)).map((m) => m.label);
  // GLM Coding runs GLM-5.3 for `opus`: itself is no lighter model.
  expect(await names("claude_code", "opus", "zai")).toEqual(["GLM-5.3 Flash"]);
  expect(await names("model", "gpt-6.2-sol", "openai")).toEqual(["GPT-6.1 Terra", "GPT-6 Luna"]);
  // Nothing to compare: Automático picks per run, and a CLI's own default isn't known here.
  expect(await offers("model", "auto", "openai")).toMatchObject({ agents: null, auto: true });
  expect(await names("model", "auto", "openai")).toEqual([]);
  expect(await offers("grok", null, null)).toMatchObject({ agents: null, auto: false });
});
