import { afterEach, expect, test } from "bun:test";
import {
  ACCOUNTS_PROTOCOL,
  CODEX_WINDOWS_PROTOCOL,
  MACHINE_PROTOCOL_VERSION,
  OPENCODE_ACP_PROTOCOL,
} from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  addChannelMember,
  addRunStep,
  agentAiState,
  answerChoices,
  type Brain,
  type BrainEvent,
  type BrainTurn,
  brainEffortFor,
  brainFor,
  brainModelFor,
  brainSessionId,
  CODEX_IMAGE_NOTE,
  COMPUTER_TOOLS_NOTE,
  clearPlanLimits,
  computerBrainUnavailable,
  connectorScope,
  continueRun,
  createAgent,
  createApiKeyConnection,
  createConnectorToolSource,
  createJobHandlers,
  createMissionHooks,
  decideApproval,
  drainOutbox,
  enableOperatorEvents,
  executeToolForRun,
  ForbiddenError,
  grantScopes,
  listApprovals,
  mcpSessionOver,
  notePlanLimit,
  postPersonMessage,
  type RunProfileReport,
  resetAccountFailures,
  resolveBrain,
  retryHeldAccount,
  runClaims,
  runErrorDetail,
  SESSION_IDLE_MS,
  SESSION_MAX_INPUT_TOKENS,
  setAgentBrain,
  storeMachineAccess,
  type ToolSource,
} from "../src";
import { computerPrompt } from "../src/brains/prompt";
import { deliverNotice } from "../src/delivery";
import type { StageTiming } from "../src/profile";
import { computerAgent, post, RUNNER, scriptedComputerBrain, statusOf, timeline } from "./engine-brains-fixtures";
import { addMember, type Fixture, setup } from "./fixtures";
import { ALL_GITHUB_SCOPES, fakeGithub } from "./tool-fixtures";

/**
 * ADR 0032 integration: the engine with a computer brain (Claude Code, here a
 * scripted fake) on the agent's computer — the turn ends after tools the brain
 * ran through the bridge, a bridged pause leaves the run waiting and resumes
 * the session with the decision, and a computer that can't answer (its plan's
 * limit, offline, busy) makes the run wait: the API never stands in.
 */

let f: Fixture;

afterEach(() => {
  clearPlanLimits();
  return f?.close();
});

test("brainFor: the mission's brain first, then the agent's; unknown values are the model brain", () => {
  const run = { id: "r" };
  expect(brainFor({ brain: "codex" }, run, { brain: "claude_code" })).toBe("claude_code");
  expect(brainFor({ brain: "codex" }, run, null)).toBe("codex");
  expect(brainFor({ brain: "claude_code" }, run)).toBe("claude_code");
  expect(brainFor({ brain: "something" }, run)).toBe("model");
});

test("availability: no computer, offline, old runner, not logged in, Codex missing, plan limit", () => {
  expect(computerBrainUnavailable("model", null, null)).toBeNull();
  expect(computerBrainUnavailable("claude_code", null, null)?.code).toBe("no_computer");
  expect(computerBrainUnavailable("claude_code", "m1", statusOf("m1", { online: false }))?.code).toBe(
    "machine_offline",
  );
  expect(computerBrainUnavailable("claude_code", "m1", statusOf("m1", { protocol: 7 }))?.code).toBe("runner_outdated");
  expect(
    computerBrainUnavailable(
      "claude_code",
      "m1",
      statusOf("m1", { executors: { claude: { version: "2.1.300", loggedIn: false } } }),
    )?.code,
  ).toBe("not_logged_in");
  expect(computerBrainUnavailable("codex", "m1", statusOf("m1"))?.code).toBe("codex_missing");
  expect(computerBrainUnavailable("claude_code", "m1", statusOf("m1"))).toBeNull();
  // The desktop app (protocol 10) reports its tools: Claude Code needs its own switch, not commands.
  const access = (tools: { claude: boolean; codex: boolean; commands: boolean }) => ({ folders: [], tools });
  expect(
    computerBrainUnavailable(
      "claude_code",
      "m1",
      statusOf("m1", { execAllowed: false, access: access({ claude: true, codex: false, commands: false }) }),
    ),
  ).toBeNull();
  expect(
    computerBrainUnavailable(
      "claude_code",
      "m1",
      statusOf("m1", { execAllowed: true, access: access({ claude: false, codex: false, commands: true }) }),
    )?.code,
  ).toBe("tool_off");
  expect(computerBrainUnavailable("claude_code", "m1", statusOf("m1", { execAllowed: false }))?.code).toBe(
    "exec_disabled",
  );
  notePlanLimit("m1", "claude_code", new Date(Date.now() + 3600_000).toISOString());
  expect(computerBrainUnavailable("claude_code", "m1", statusOf("m1"))?.code).toBe("plan_limit");
  expect(
    computerBrainUnavailable("codex", "m1", statusOf("m1", { executors: { codex: { version: "0.170.0" } } })),
  ).toBeNull();
  // On Windows a runner before CODEX_WINDOWS_PROTOCOL refuses every Codex turn: too old there, not elsewhere.
  const windows = (protocol: number) =>
    statusOf("m2", { os: "windows", protocol, executors: { codex: { version: "0.170.0" } } });
  expect(computerBrainUnavailable("codex", "m2", windows(CODEX_WINDOWS_PROTOCOL - 1))?.code).toBe("runner_outdated");
  expect(computerBrainUnavailable("codex", "m2", windows(CODEX_WINDOWS_PROTOCOL))).toBeNull();
  // The same for OpenCode before OPENCODE_ACP_PROTOCOL.
  const opencodeOn = (os: string, protocol: number) =>
    statusOf("m2", {
      os,
      protocol,
      executors: { opencode: { version: "1.19.5" }, detectedAt: new Date().toISOString() },
    });
  expect(computerBrainUnavailable("opencode", "m2", opencodeOn("windows", OPENCODE_ACP_PROTOCOL - 1))).toMatchObject({
    code: "runner_outdated",
    message: expect.stringContaining("on Windows"),
  });
  expect(computerBrainUnavailable("opencode", "m2", opencodeOn("windows", OPENCODE_ACP_PROTOCOL))).toBeNull();
  expect(computerBrainUnavailable("opencode", "m2", opencodeOn("linux", OPENCODE_ACP_PROTOCOL - 1))).toBeNull();
  expect(
    computerBrainUnavailable(
      "codex",
      "m2",
      statusOf("m2", { protocol: CODEX_WINDOWS_PROTOCOL - 1, executors: { codex: { version: "0.170.0" } } }),
    ),
  ).toBeNull();
});

test("a computer brain's model: the mission's, else the agent's only for the same brain, else the brain's default", () => {
  const agent = { brain: "claude_code", brainModel: "opus" };
  expect(brainModelFor("claude_code", agent)).toBe("opus");
  // The agent's Claude Code model means nothing to Codex (a mission on Codex): Codex's own default.
  expect(brainModelFor("codex", agent)).toBeUndefined();
  expect(brainModelFor("codex", agent, { model: "gpt-6.1-codex" })).toBe("gpt-6.1-codex");
  expect(brainModelFor("claude_code", { brain: "codex", brainModel: "gpt-6.1-codex" })).toBe("sonnet");
  expect(brainModelFor("claude_code", { brain: "claude_code", brainModel: null }, { model: "haiku" })).toBe("haiku");
  expect(brainModelFor("model", agent)).toBeUndefined();
});

test("a computer-brain turn ends after the tools it ran through the bridge (never sent again); plan usage at no cost", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  let system = "";
  const { brain, seen } = scriptedComputerBrain((n, turn) => {
    system ||= turn.system;
    return n === 0
      ? [
          { type: "text_delta", text: "Rodei os testes." },
          { type: "tool_call", id: "t1", name: "Bash", input: { command: "bun test" }, executed: { content: "ok" } },
          { type: "usage", input: 40, output: 9, source: "plan", model: "claude-sonnet-5-5" },
          { type: "done", text: "Rodei os testes: tudo verde." },
        ]
      : [{ type: "done", text: "SENT TWICE" }];
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev roda os testes");
  await drainOutbox(f.db, handlers);

  expect(seen.length).toBe(1);
  expect(seen[0]?.trigger).toBe("@dev roda os testes");
  // A computer brain is told it may read and investigate with its own tools (ADR 0037).
  expect(system).toContain(COMPUTER_TOOLS_NOTE);
  expect(system).not.toContain("Beyond this, you can't.");
  expect(seen[0]?.model).toBe("sonnet");
  const [run] = await f.db.select().from(schema.agentRuns);
  // A new session for this run, kept on it (a pause resumes the same one). Asked in the channel, its
  // conversation is the channel's main timeline.
  expect(seen[0]?.session).toEqual({
    id: brainSessionId(f.agent.id, `${f.general.id}:${run?.id}`, "claude_code"),
    resume: false,
    machineId,
    cwd: "",
  });
  expect(run?.brainSessionId).toBe(seen[0]?.session?.id ?? "");
  expect(run?.status).toBe("done");
  const main = await timeline(f);
  expect(main.map((m) => m.body)).toEqual(["@dev roda os testes", "Rodei os testes: tudo verde."]);
  // The transcript stays valid for the model brain: no tool_use without its result.
  expect(JSON.stringify(run?.transcript)).not.toContain('"type":"tool_use"');
  const usage = await f.db
    .select()
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.runId, run?.id ?? ""));
  // On the computer's own sign-in: its computer, no account (the usage views, ADR 0063).
  expect(usage).toMatchObject([
    {
      provider: "claude_code",
      billedTo: "plan",
      costNanoUsd: 0,
      inputTokens: 40,
      outputTokens: 9,
      machineId,
      brainAccountId: null,
    },
  ]);
  // The turn's bridge token died with the run.
  const tokens = await f.db
    .select()
    .from(schema.runToolTokens)
    .where(eq(schema.runToolTokens.runId, run?.id ?? ""));
  expect(tokens.length).toBe(1);
  expect(tokens[0]?.revokedAt).not.toBeNull();
});

test("each turn keeps its trace with the claim: the server's marks, its runner's, its system by blocks, broken budgets", async () => {
  f = await setup();
  await computerAgent(f);
  const brain: Brain = {
    kind: "claude_code",
    async *run(_turn, io) {
      io.phase?.("code");
      await Bun.sleep(30);
      io.phase?.(null);
      yield { type: "tool_started", id: "t1", name: "Bash" };
      await Bun.sleep(20);
      yield { type: "tool_call", id: "t1", name: "Bash", input: {}, executed: { content: "ok" } };
      yield { type: "text_delta", text: "Pronto." };
      yield {
        type: "done",
        text: "Pronto.",
        timings: {
          warm: false,
          cold: "new_session",
          initMs: 9100,
          firstTokenMs: 9600,
          evidence: ["+412ms [DEBUG] [API REQUEST] /v1/messages"],
        },
      };
    },
  };
  const told: RunProfileReport[] = [];
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
    onRunProfile: (p) => told.push(p),
  });
  await post(f, "@dev roda os testes");
  await drainOutbox(f.db, handlers);

  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  const [claim] = (run?.profiles ?? []) as { turns: Record<string, unknown>[]; slow: unknown[] }[];
  const [turn] = claim?.turns ?? [];
  expect(turn).toMatchObject({ brain: "claude_code", end: "done", tools: { count: 1 } });
  expect(turn?.preTurnMs as number).toBeGreaterThanOrEqual(25);
  expect(turn?.firstTextMs as number).toBeGreaterThanOrEqual(turn?.firstEventMs as number);
  expect((turn?.tools as { ms: number } | undefined)?.ms ?? 0).toBeGreaterThanOrEqual(15);
  expect(turn?.runner).toMatchObject({ initMs: 9100, evidence: ["+412ms [DEBUG] [API REQUEST] /v1/messages"] });
  // Its system text by blocks, a short hash each: which block changed between two turns, with no word of it.
  const system = Object.values(turn?.system as Record<string, string>);
  expect(system.length).toBeGreaterThan(1);
  for (const hash of system) expect(hash).toMatch(/^[0-9a-f]{8}$/);
  // A new CLI past its budget; its first token 500 ms after it was ready is within its own.
  expect(claim?.slow).toEqual([{ stage: "init", ms: 9100, budgetMs: 8000, cause: "new_session", turn: 1 }]);
  expect(told.at(-1)?.slow).toEqual(claim?.slow as RunProfileReport["slow"]);
  // The operator reads it as a waterfall: the claim's stages and the turn's marks on one time line.
  const [read] = runClaims(run?.profiles);
  expect(read?.turns[0]).toMatchObject({
    brain: "claude_code",
    runner: { initMs: 9100 },
    evidence: [expect.any(String)],
  });
  const spans = read?.waterfall.map((w) => w.span) ?? [];
  expect(spans).toEqual(expect.arrayContaining(["turn#1", "turn#1.pre_turn", "turn#1.init", "turn#1.first_token"]));
  expect(spans.some((s) => s.startsWith("model#1"))).toBe(true);
});

test("a computer turn keeps where its time went: its checkouts' update, the CLI's start and first byte, tools, the model", async () => {
  f = await setup();
  await computerAgent(f);
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn, io) {
      io.phase?.("code");
      await Bun.sleep(40);
      io.phase?.(null);
      // One of ours through the bridge, timed by the steps the gateway writes, and one of its own at the same time.
      yield { type: "tool_started", id: "own-1", name: "Bash" };
      await addRunStep(f.db, { id: turn.runId, orgId: turn.orgId }, "tool_call", { toolUseId: "ours-1", name: "x" });
      await Bun.sleep(60);
      await addRunStep(f.db, { id: turn.runId, orgId: turn.orgId }, "tool_result", { toolUseId: "ours-1", name: "x" });
      yield { type: "tool_call", id: "own-1", name: "Bash", input: {}, executed: { content: "ok" } };
      yield {
        type: "done",
        text: "Feito.",
        timings: { warm: false, cold: "new_session", initMs: 5, firstTokenMs: 12 },
      };
    },
  };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev roda");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  const [claim] = (run?.profiles ?? []) as { stages: StageTiming[] }[];
  const model = claim?.stages.find((s) => s.stage === "model#1");
  const parts = Object.fromEntries((model?.parts ?? []).map((p) => [p.stage, p.ms]));
  expect(Object.keys(parts)).toEqual(["pre_turn_sync", "cli_init", "cli_first_byte", "tools", "model_write"]);
  expect(parts.pre_turn_sync).toBeGreaterThanOrEqual(35);
  expect([parts.cli_init, parts.cli_first_byte]).toEqual([5, 7]);
  // The two calls overlapped on different clocks: counted each, never less than the longer.
  expect(parts.tools).toBeGreaterThanOrEqual(55);
  const sum = (model?.parts ?? []).reduce((n, p) => n + p.ms, 0);
  expect(Math.abs(sum - (model?.ms ?? 0))).toBeLessThan(1);
});

test("a call of ours through the bridge counts once in a computer turn's tools, though the brain tells it too", async () => {
  f = await setup({ react: true });
  await computerAgent(f);
  let gatewayMs = 0;
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn, io) {
      const name = turn.tools.find((t) => t.name === "react")?.name ?? "";
      // The brain tells our call as it starts and ends, and the gateway writes its two steps around the same time.
      yield { type: "tool_started", id: "ours-1", name };
      const from = Date.now();
      await addRunStep(f.db, { id: turn.runId, orgId: turn.orgId }, "tool_call", { toolUseId: "ours-1", name });
      await Bun.sleep(80);
      await addRunStep(f.db, { id: turn.runId, orgId: turn.orgId }, "tool_result", { toolUseId: "ours-1", name });
      gatewayMs = Date.now() - from;
      yield { type: "tool_call", id: "ours-1", name, input: {}, executed: { content: "ok" } };
      io.phase?.(null);
      await Bun.sleep(200);
      yield { type: "done", text: "Feito.", timings: { warm: true } };
    },
  };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev roda");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  const [claim] = (run?.profiles ?? []) as { stages: StageTiming[] }[];
  const model = claim?.stages.find((s) => s.stage === "model#1");
  const tools = model?.parts?.find((p) => p.stage === "tools")?.ms ?? 0;
  expect(tools).toBeGreaterThanOrEqual(75);
  // Once: within the gateway's own steps, however slow the machine ran them. Twice would add the brain's span, which
  // holds the gateway's.
  expect(tools).toBeLessThanOrEqual(gatewayMs + 1);
});

test("a computer brain that keeps doing real work between promises gets both continues, never the ask nudge", async () => {
  f = await setup({
    judge: (kind, _id, state) =>
      kind === "follow_through" ? (String(state.reply).includes("vou ") ? "continue" : "done") : undefined,
  });
  await computerAgent(f);
  const ran = (id: string): BrainEvent => ({
    type: "tool_call",
    id,
    name: "Bash",
    input: { command: "bun run lint" },
    executed: { content: "ok" },
  });
  const turns: BrainEvent[][] = [
    [ran("t1"), { type: "done", text: "Rodei os testes; vou corrigir o lint." }],
    [ran("t2"), { type: "done", text: "Corrigi o lint; vou rodar os testes de novo." }],
    [ran("t3"), { type: "done", text: "Tudo verde." }],
  ];
  const { brain, seen } = scriptedComputerBrain((n) => turns[n] ?? [{ type: "done", text: "EXTRA" }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev arruma o lint e os testes");
  await drainOutbox(f.db, handlers);

  expect(seen.length).toBe(3);
  const nudged = (await f.db.select().from(schema.agentRunSteps)).flatMap((s) =>
    typeof s.data.nudged === "string" ? [s.data.nudged] : [],
  );
  expect(nudged).toEqual(["promise", "promise"]);
  // All its words stay in the channel's main timeline, in order.
  expect((await timeline(f)).slice(-3).map((m) => m.body)).toEqual([
    "Rodei os testes; vou corrigir o lint.",
    "Corrigi o lint; vou rodar os testes de novo.",
    "Tudo verde.",
  ]);
});

test("computer sessions: the conversation's session goes on while recent and small; a big, idle or routine one starts fresh", async () => {
  f = await setup();
  const machineId = await computerAgent(f);
  let input = 40;
  let cacheRead = 0;
  const { brain, seen } = scriptedComputerBrain(() => [
    {
      type: "usage",
      input,
      output: 5,
      source: "plan",
      model: "claude-sonnet-5-5",
      ...(cacheRead ? { cacheRead } : {}),
    },
    { type: "done", text: "ok" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const question = await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const reply = (body: string) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body,
      threadId: question.id,
    });

  // Small and recent: the next turn in the thread resumes it.
  await reply("@dev e agora?");
  await drainOutbox(f.db, handlers);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });

  // That turn read too much: a fresh session.
  input = SESSION_MAX_INPUT_TOKENS;
  await reply("@dev mais uma");
  await drainOutbox(f.db, handlers);
  input = 40;
  await reply("@dev e essa?");
  await drainOutbox(f.db, handlers);
  expect(seen[3]?.session?.resume).toBe(false);
  expect(seen[3]?.session?.id).not.toBe(seen[2]?.session?.id);

  // A turn that read past the limit mostly from the cache is just as big: a fresh session.
  input = SESSION_MAX_INPUT_TOKENS;
  cacheRead = SESSION_MAX_INPUT_TOKENS - 40;
  await reply("@dev do cache");
  await drainOutbox(f.db, handlers);
  expect(seen[4]?.session).toMatchObject({ id: seen[3]?.session?.id, resume: true });
  input = 40;
  cacheRead = 0;
  await reply("@dev e depois?");
  await drainOutbox(f.db, handlers);
  expect(seen[5]?.session?.resume).toBe(false);
  expect(seen[5]?.session?.id).not.toBe(seen[4]?.session?.id);

  // A run that began long ago and ended just now left a recent session.
  await f.db.update(schema.agentRuns).set({ createdAt: sql`${schema.agentRuns.createdAt} - interval '5 hours'` });
  await reply("@dev ainda aí?");
  await drainOutbox(f.db, handlers);
  expect(seen[6]?.session).toMatchObject({ id: seen[5]?.session?.id, resume: true });

  // Idle past the cache: a fresh one too.
  const stale = new Date(Date.now() - SESSION_IDLE_MS - 1000);
  await f.db.update(schema.agentRuns).set({ finishedAt: stale, updatedAt: stale });
  await reply("@dev voltei");
  await drainOutbox(f.db, handlers);
  expect(seen[7]?.session?.resume).toBe(false);
  expect(seen[7]?.session?.id).not.toBe(seen[6]?.session?.id);

  // A routine run never picks up the conversation's session.
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  const runs = await f.db.select().from(schema.agentRuns);
  const last = runs.find((r) => r.brainSessionId === seen[7]?.session?.id);
  if (!agent || !last) throw new Error("missing rows");
  const routineRun = { ...last, id: Bun.randomUUIDv7(), brainSessionId: null };
  await f.db.insert(schema.agentRuns).values({ ...routineRun, triggerMessageId: Bun.randomUUIDv7() });
  const plan = await resolveBrain({ db: f.db }, agent, routineRun, question.id, { fresh: true });
  expect(plan.session).toMatchObject({ resume: false, machineId });
  expect(plan.session?.id).not.toBe(seen[7]?.session?.id);
});

test("computer sessions: the cap reads the session's real context, not the turn's calls added up", async () => {
  f = await setup();
  await computerAgent(f);
  // A turn of four calls whose usage row adds up to past the cap.
  const input = SESSION_MAX_INPUT_TOKENS * 3;
  let sizes: { lastContext?: number; maxContext?: number } = {
    lastContext: 45_000,
    maxContext: SESSION_MAX_INPUT_TOKENS + 1,
  };
  const { brain, seen } = scriptedComputerBrain(() => [
    { type: "usage", input, output: 5, source: "plan", model: "claude-sonnet-5-5", calls: 4, ...sizes },
    { type: "done", text: "ok" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const question = await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const turn = async (body: string) => {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body,
      threadId: question.id,
    });
    await drainOutbox(f.db, handlers);
    return seen.at(-1)?.session;
  };
  const resumed = async (body: string) => {
    const before = seen.at(-1)?.session?.id;
    const session = await turn(body);
    return session?.resume === true && session.id === before;
  };

  // Its last call held 45k (a bigger one before it was compacted away): the session goes on.
  expect(await resumed("@dev e agora?")).toBe(true);
  // An older runner says only its biggest call, and an older one still only its calls: each under the cap goes on.
  sizes = { maxContext: 50_000 };
  expect(await resumed("@dev mais uma")).toBe(true);
  sizes = {};
  expect(await resumed("@dev e essa?")).toBe(true);
  // Its last call read past the cap: a fresh session.
  sizes = { lastContext: SESSION_MAX_INPUT_TOKENS, maxContext: SESSION_MAX_INPUT_TOKENS };
  expect(await resumed("@dev grande")).toBe(true);
  expect(await resumed("@dev depois")).toBe(false);
});

test("edited instructions or org context reach a kept-alive session's next turn: a fresh session with the conversation", async () => {
  f = await setup();
  await computerAgent(f, { instructions: "Never query the database." });
  const systems: string[] = [];
  const prompts: string[] = [];
  const { brain, seen } = scriptedComputerBrain((_n, turn) => {
    systems.push(turn.system);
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
  const question = await post(f, "@dev quantos pedidos hoje?");
  await drainOutbox(f.db, handlers);
  const reply = async (body: string) => {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body,
      threadId: question.id,
    });
    await drainOutbox(f.db, handlers);
  };

  // Nothing changed: the same session goes on.
  await reply("@dev e ontem?");
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });

  await f.db
    .update(schema.agents)
    .set({ instructions: "You may query the orders database." })
    .where(eq(schema.agents.id, f.agent.id));
  await reply("@dev agora pode consultar?");
  expect(seen[2]?.session?.resume).toBe(false);
  expect(seen[2]?.session?.id).not.toBe(seen[1]?.session?.id);
  expect(systems[2]).toContain("You may query the orders database.");
  expect(systems[2]).not.toContain("Never query the database.");
  // The new session reads the conversation so far.
  expect(prompts[2]).toContain("The conversation so far");
  expect(prompts[2]).toContain("quantos pedidos hoje?");

  // And it goes on itself while nothing changes again.
  await reply("@dev e amanhã?");
  expect(seen[3]?.session).toMatchObject({ id: seen[2]?.session?.id, resume: true });

  // The org's context is part of it too.
  await f.db
    .update(schema.organizations)
    .set({ context: "We sell bikes." })
    .where(eq(schema.organizations.id, f.org.id));
  await reply("@dev e a loja?");
  expect(seen[4]?.session?.resume).toBe(false);
  expect(systems[4]).toContain("We sell bikes.");
  // Each new session says which part of the session's text changed, so the operator sees why it started cold.
  const why = async (runId: string | undefined) => {
    const [run] = await f.db
      .select({ transcript: schema.agentRuns.transcript })
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, runId ?? ""));
    return (run?.transcript as { notPickedUp?: string[] } | null)?.notPickedUp;
  };
  expect(await why(seen[2]?.runId)).toEqual(["agent"]);
  expect(await why(seen[4]?.runId)).toEqual(["org"]);
  expect(await why(seen[3]?.runId)).toBeUndefined();
});

test("people taking turns keep one session; a repository added to the agent's access starts a new one", async () => {
  const gh = fakeGithub();
  f = await setup({ toolSources: [gh.source], askAgent: true });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  await computerAgent(f);
  await f.db
    .insert(schema.agentRepositories)
    .values({ orgId: f.org.id, agentId: f.agent.id, repo: "acme/api", position: 0 });
  // A teammate only its owner talks to: "# Your team" differs between the owner and another member.
  const ops = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops", role: "Infra", instructions: "", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await f.db
    .update(schema.agents)
    .set({ audienceMode: "owner", consultable: false })
    .where(eq(schema.agents.id, ops.id));
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  const systems: string[] = [];
  const { brain, seen } = scriptedComputerBrain((_n, turn) => {
    // What the session starts with: its system text and, once, what holds for the conversation (its tools, repositories).
    systems.push(`${turn.system}\n${turn.conversation ?? ""}`);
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
  const question = await post(f, "@dev o deploy da api quebrou?");
  await drainOutbox(f.db, handlers);
  const reply = async (userId: string, body: string) => {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, f.general.id, {
      body,
      threadId: question.id,
    });
    await drainOutbox(f.db, handlers);
  };

  await reply(bia.id, "@dev e o do web?");
  await reply(f.owner.id, "@dev e agora?");
  expect(seen).toHaveLength(3);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  expect(seen[2]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });

  await f.db
    .insert(schema.agentRepositories)
    .values({ orgId: f.org.id, agentId: f.agent.id, repo: "acme/web", position: 1 });
  await reply(f.owner.id, "@dev pode olhar o acme/web?");
  expect(seen[3]?.session?.resume).toBe(false);
  expect(seen[3]?.session?.id).not.toBe(seen[2]?.session?.id);
  expect(systems[3]).toContain("acme/web");
});

test("a session a person's own connection was offered in is resumed only by that person's runs", async () => {
  let connectors: ToolSource | null = null;
  const later: ToolSource = { name: "connectors", tools: (ctx) => connectors?.tools(ctx) ?? Promise.resolve([]) };
  f = await setup({ toolSources: [later], askAgent: true });
  await computerAgent(f, { audienceMode: "everyone" });
  const walter = await addMember(f.db, f.org.id, "member", "walter");
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  for (const u of [walter, bia]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: u.id });
  const deps = { db: f.db, keyWrappers: [f.keyWrapper], publicUrl: "https://chat.example.com" };
  const mine = await createApiKeyConnection(deps, walter.id, f.org.id, {
    connector: "linear",
    apiKey: "lin_api_FAKE_walter_1234",
    personal: true,
  });
  // The agent is the workspace owner's, on their computer, and holds Walter's own Linear, scope by scope: the same
  // grant rows whoever asks.
  await f.db.insert(schema.agentScopes).values(
    ["issues.read", "issues.write"].map((scope) => ({
      orgId: f.org.id,
      agentId: f.agent.id,
      connectionId: mine.id,
      scope: connectorScope("linear", scope),
    })),
  );
  connectors = createConnectorToolSource({
    ...deps,
    connect: async () => {
      const server = new McpServer({ name: "fake-linear", version: "1" });
      server.registerTool("list_issues", { description: "List issues", inputSchema: {} }, async () => ({
        content: [{ type: "text", text: "ENG-1: salary review" }],
      }));
      const [client, transport] = InMemoryTransport.createLinkedPair();
      await server.connect(transport);
      return mcpSessionOver(client);
    },
  });
  const { brain, seen } = scriptedComputerBrain(() => [
    { type: "usage", input: 40, output: 5, source: "plan", model: "claude-sonnet-5-5" },
    { type: "done", text: "ok" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const say = async (userId: string, body: string, threadId?: string) => {
    const m = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, f.general.id, {
      body,
      ...(threadId ? { threadId } : {}),
    });
    await drainOutbox(f.db, handlers);
    return m;
  };
  const question = await say(walter.id, "@dev what is in my Linear?");
  expect(seen[0]?.tools.map((t) => t.name)).toContain("linear_list_issues");
  await say(walter.id, "@dev and the next one?", question.id);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  // Someone else asks in the same thread: a session of their own, never the one that read his Linear.
  await say(bia.id, "@dev what did you read there?", question.id);
  expect(seen[2]?.session?.resume).toBe(false);
  expect(seen[2]?.session?.id).not.toBe(seen[0]?.session?.id);
  await say(f.owner.id, "@dev and you?", question.id);
  expect(seen[3]?.session?.id).not.toBe(seen[0]?.session?.id);
  // Runs nobody's connection was offered in keep sharing one session, as before.
  expect(seen[3]?.session).toMatchObject({ id: seen[2]?.session?.id, resume: true });
});

test("a mission's main session goes on after an edit to the instructions, and its next turn reads them", async () => {
  f = await setup();
  const machineId = await computerAgent(f, { instructions: "Never query the database." });
  const { brain, seen: turns } = scriptedComputerBrain(() => [
    { type: "usage", input: 40, output: 5, source: "plan", model: "claude-sonnet-5-5" },
    { type: "done", text: "ok" },
  ]);
  const seen = turns as (BrainTurn & { thisTurn?: string })[];
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const home = await post(f, "@dev missão: relatório de pedidos");
  await drainOutbox(f.db, handlers);
  const mainSessionId = crypto.randomUUID();
  const [mission] = await f.db
    .insert(schema.missions)
    .values({
      orgId: f.org.id,
      threadRootId: home.id,
      channelId: f.general.id,
      agentId: f.agent.id,
      ownerId: f.owner.id,
      machineId,
      title: "Relatório",
      goal: "Relatório de pedidos",
      status: "active",
      mainSessionId,
    })
    .returning();
  // The mission engine started its main session (planning), so later turns resume it.
  await f.db.insert(schema.missionEvents).values({
    orgId: f.org.id,
    missionId: mission?.id as string,
    kind: "engine_session",
    data: { sessionId: mainSessionId, runId: crypto.randomUUID() },
  });
  const reply = async (body: string) => {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body,
      threadId: home.id,
    });
    await drainOutbox(f.db, handlers);
  };
  await reply("@dev comece");
  await reply("@dev e então?");
  expect(seen[2]?.session).toMatchObject({ id: mainSessionId, resume: true });
  expect(seen[2]?.thisTurn ?? "").not.toContain("# Your settings changed");

  await f.db
    .update(schema.agents)
    .set({ instructions: "You may query the orders database." })
    .where(eq(schema.agents.id, f.agent.id));
  await reply("@dev agora pode consultar?");
  expect(seen[3]?.session?.id).toBe(mainSessionId);
  expect(seen[3]?.thisTurn).toContain("# Your settings changed");
  expect(seen[3]?.thisTurn).toContain("You may query the orders database.");

  await reply("@dev e o total?");
  expect(seen[4]?.thisTurn ?? "").not.toContain("# Your settings changed");
});

test("a gated call through the bridge leaves the run waiting; the decision resumes the session with the result", async () => {
  const gh = fakeGithub();
  f = await setup({ toolSources: [gh.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 0) {
      // What the runner bridge does for the brain's MCP call (the run's identity, this machine).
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
      yield { type: "usage", input: 10, output: 2, source: "plan" };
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

  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_approval");
  expect(gh.executed).toEqual([]);
  expect(seen.length).toBe(1);
  const main = await timeline(f);
  // The card says it all: a line that only announces it stays out of the conversation.
  expect(main.map((m) => m.body)).not.toContain("Pedi aprovação para o merge.");
  expect(main.some((m) => typeof m.meta.approvalId === "string")).toBe(true);
  const transcript = run?.transcript as { pending?: { calls: { toolUseId: string; bridged?: boolean }[] } };
  expect(transcript.pending?.calls).toMatchObject([{ toolUseId: "call-1", bridged: true }]);

  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, handlers);

  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(gh.executed).toEqual([{ tool: "github_merge_pr", input: { repo: "acme/app", pr: 42 } }]);
  // The same session goes on, reading what the person decided (not the original message again).
  expect(seen.length).toBe(2);
  expect(seen[1]?.session?.resume).toBe(true);
  expect(seen[1]?.session?.id).toBe(seen[0]?.session?.id);
  expect(seen[1]?.trigger).toContain("github_merge_pr");
  expect(seen[1]?.trigger).toContain("github_merge_pr ok: acme/app#42");
});

/**
 * A connector call that asks a person every time, answering like a remote workbench that gave only a preview.
 * `external`: an MCP server's answer, which reaches the model inside `<external_data>`.
 */
function workbench(options: { content?: string; external?: boolean } = {}) {
  const ran: Record<string, unknown>[] = [];
  const source: ToolSource = {
    name: "fake-workbench",
    tools: async () => [
      {
        name: "ci_workbench",
        description: "Runs code against the CI provider (fake)",
        scope: "ci:run",
        sensitive: true,
        ...(options.external ? { external: true } : {}),
        inputSchema: {
          type: "object",
          properties: { run: { type: "integer" } },
          required: ["run"],
          additionalProperties: false,
        },
        async execute(input) {
          ran.push(input);
          return { content: options.content ?? "Response schema: {jobs: [...]} Data Preview: (2 rows hidden)" };
        },
      },
    ],
  };
  return { source, ran };
}

const WORKBENCH_WHY = "The CI run is slow and its per-job times answer the question: this call reads them.";

test("approved, it ran, and the brain ended its turn without a word: one more turn with the result, then the answer", async () => {
  // A remote workbench's long preview, an MCP server's words: the run reads them as data, never as instructions.
  const preview = `Response schema: {jobs: [...]} Data Preview: ${"x".repeat(2500)} (2 rows hidden)`;
  const bench = workbench({ content: preview, external: true });
  f = await setup({ toolSources: [bench.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "ci:run" }]);
  const machineId = await computerAgent(f);
  const promised =
    "The card above fetches how long each job took and what's left. When you approve, I'll give you the numbers.";
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 0) {
      yield { type: "text_delta", text: promised };
      const result = await executeToolForRun(
        f.jobDeps,
        { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
        { id: "wb-1", name: "ci_workbench", input: { run: 42, why: WORKBENCH_WHY } },
      );
      yield { type: "tool_call", id: "wb-1", name: "ci_workbench", input: {}, executed: result };
      yield { type: "done", text: promised };
      return;
    }
    // What production saw: the result came back and the turn ended with nothing.
    if (n === 1) return yield { type: "done", text: "" };
    yield { type: "done", text: "The preview hid the rows, so I read them again: tests took 9 min, lint 2." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev o ci demora tanto assim?");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_approval");

  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, handlers);

  expect(bench.ran).toEqual([{ run: 42 }]);
  expect(seen.length).toBe(3);
  expect(seen[1]?.trigger).toContain("Response schema");
  // Told what was decided and what came back, and to finish what it said it would do: what it is told comes
  // first, and the result keeps its envelope (cut in the middle, its end and closing marker kept).
  const nudge = seen[2]?.trigger ?? "";
  expect(nudge).toContain("ended your turn without telling them anything");
  expect(nudge).toContain("Data Preview");
  expect(nudge).toContain("(2 rows hidden)\n</external_data>");
  expect(nudge).toContain("characters cut");
  expect(nudge.indexOf("Go on with the task")).toBeGreaterThan(-1);
  expect(nudge.indexOf("Go on with the task")).toBeLessThan(nudge.indexOf("<external_data"));
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  const fromAgent = (await timeline(f)).filter((m) => m.author.type === "agent" && !m.meta.approvalId);
  expect(fromAgent.map((m) => m.body)).toEqual([
    "The preview hid the rows, so I read them again: tests took 9 min, lint 2.",
  ]);
  const steps = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run?.id ?? ""));
  expect(steps.filter((s) => s.data.nudged === "decision").length).toBe(1);
});

test("told once after a decision: a second silent turn ends the run, never a loop", async () => {
  const bench = workbench();
  f = await setup({ toolSources: [bench.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "ci:run" }]);
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 0) {
      const result = await executeToolForRun(
        f.jobDeps,
        { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
        { id: "wb-1", name: "ci_workbench", input: { run: 7, why: WORKBENCH_WHY } },
      );
      yield { type: "tool_call", id: "wb-1", name: "ci_workbench", input: {}, executed: result };
      return yield { type: "done", text: "Asked for the CI numbers." };
    }
    yield { type: "done", text: "" };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev quanto tempo levou o CI?");
  await drainOutbox(f.db, handlers);
  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBe(3);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
});

test("decided while the turn that asked still runs: the run goes on once that turn ends, never two turns at once", async () => {
  const bench = workbench();
  f = await setup({ toolSources: [bench.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "ci:run" }]);
  const machineId = await computerAgent(f);
  let turnsWhileFirstRan = -1;
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n > 0) return yield { type: "done", text: "Tests took 9 min, lint 2." };
    const result = await executeToolForRun(
      f.jobDeps,
      { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
      { id: "wb-1", name: "ci_workbench", input: { run: 42, why: WORKBENCH_WHY } },
    );
    // The person approves seven seconds later, before this turn has ended: the decision's job runs now.
    const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
    await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
      decision: "approve",
    });
    await drainOutbox(f.db, handlers);
    turnsWhileFirstRan = seen.length;
    yield { type: "tool_call", id: "wb-1", name: "ci_workbench", input: {}, executed: result };
    yield { type: "done", text: "When you approve, I'll give you the numbers." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev o ci demora tanto assim?");
  await drainOutbox(f.db, handlers);

  expect(turnsWhileFirstRan).toBe(1);
  expect(seen.length).toBe(2);
  expect(seen[1]?.session?.id).toBe(seen[0]?.session?.id);
  expect(seen[1]?.trigger).toContain("ci_workbench: Response schema");
  expect(bench.ran).toEqual([{ run: 42 }]);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect((await timeline(f)).at(-1)?.body).toBe("Tests took 9 min, lint 2.");
});

test("two decisions of one pause: the resume that finds the run running under the other's job leaves it alone", async () => {
  const bench = workbench();
  let nested: Promise<number> | null = null;
  f = await setup({
    toolSources: [bench.source],
    reply: (_request, call) => {
      if (call === 1)
        return {
          chunks: ["Reading both CI runs."],
          toolUses: [41, 42].map((n) => ({ name: "ci_workbench", input: { run: n, why: WORKBENCH_WHY } })),
        };
      if (call > 2) return { chunks: ["A second turn beside the first."] };
      // The second decision's job runs while this resumed turn still thinks.
      nested = (async () => {
        await f.db
          .update(schema.outbox)
          .set({ nextAttemptAt: new Date() })
          .where(eq(schema.outbox.kind, "agent_run.execute"));
        return drainOutbox(f.db, f.handlers);
      })();
      return { chunks: ["Tests took 9 min, lint 2."], hold: nested };
    },
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "ci:run" }]);
  await post(f, "@dev compara os dois últimos CIs");
  await drainOutbox(f.db, f.handlers);
  const pending = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  expect(pending.length).toBe(2);
  for (const a of pending)
    await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, a.id, { decision: "approve" });
  // Two resume jobs: the second one is held back until the first one's turn is under way.
  const resumes = await f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.kind, "agent_run.execute"), eq(schema.outbox.status, "pending")));
  expect(resumes.length).toBe(2);
  await f.db
    .update(schema.outbox)
    .set({ nextAttemptAt: new Date(Date.now() + 3600_000) })
    .where(eq(schema.outbox.id, resumes[1]?.id ?? ""));
  await drainOutbox(f.db, f.handlers);
  await nested;

  expect(bench.ran).toEqual([{ run: 41 }, { run: 42 }]);
  expect(f.provider.calls.length).toBe(2);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  const fromAgent = (await timeline(f)).filter((m) => m.author.type === "agent" && !m.meta.approvalId);
  expect(fromAgent.map((m) => m.body)).toEqual(["Tests took 9 min, lint 2."]);
});

test("a bridged choice already asks the person, and only their pick leads to the approval", async () => {
  const gh = fakeGithub();
  const prompt = "Escolha no cartão e eu sigo.";
  f = await setup({
    blockTools: true,
    askUser: true,
    toolSources: [gh.source],
    judge: (kind, _id, state) => (kind === "follow_through" && state.reply === prompt ? "ask" : undefined),
  });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await computerAgent(f);
  const pick = {
    id: "pick",
    name: "ask_choices",
    input: { title: "Merge", questions: [{ question: "Qual PR?", options: [{ label: "#42" }, { label: "#43" }] }] },
  };
  const repeat = {
    id: "repeat",
    name: "ask_user",
    input: {
      question: "Qual PR devo integrar?",
      choices: ["#42", "#43"],
      why: "Preciso saber qual alteração integrar antes de pedir aprovação.",
    },
  };
  const merge = {
    id: "merge",
    name: "github_merge_pr",
    input: { repo: "acme/app", pr: 42, why: "Merge the selected change after its tests passed." },
  };
  const { brain, seen } = scriptedComputerBrain(async function* (n, turn) {
    if (n >= 2) {
      yield { type: "done", text: "Merge feito." };
      return;
    }
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    // An "ask" nudge in the same run would ask again. Only a new run from the person's pick can proceed.
    const call = n === 0 ? pick : turn.runId === seen[0]?.runId ? repeat : merge;
    const executed = await executeToolForRun(f.jobDeps, id, call);
    yield { type: "tool_call", ...call, executed };
    yield { type: "done", text: n === 0 ? prompt : "" };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev faz o merge");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentQuestions)).map((q) => q.text)).toEqual([]);
  expect(seen).toHaveLength(1);
  expect(await f.db.select().from(schema.approvals)).toEqual([]);
  const cards = await f.db.select().from(schema.artifacts);
  expect(cards).toHaveLength(1);
  const [card] = cards;
  if (!card) throw new Error("Missing choice card");
  expect((await timeline(f)).at(-1)?.meta.artifacts).toEqual([{ id: card.id, title: "Merge", version: 1 }]);

  await answerChoices({ ...f.artifactDeps, pubsub: f.pubsub }, f.owner.id, f.org.id, card.id, { picks: [0] });
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("Qual PR? #42");
  const approvals = await f.db.select().from(schema.approvals);
  expect(approvals).toMatchObject([{ status: "pending" }]);
  expect(gh.executed).toEqual([]);

  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approvals[0]?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, handlers);
  expect(gh.executed).toEqual([{ tool: "github_merge_pr", input: { repo: "acme/app", pr: 42 } }]);
  expect(await f.db.select().from(schema.agentQuestions)).toEqual([]);
  expect(await f.db.select().from(schema.approvals)).toMatchObject([{ status: "approved" }]);
  expect((await timeline(f)).filter((m) => m.meta.approvalId)).toHaveLength(1);
});

test("a question asked through the bridge: the text written before it comes first, what it says after it in a few words isn't posted", async () => {
  f = await setup({ askUser: true });
  const machineId = await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* (n, turn) {
    if (n > 0) return;
    yield { type: "text_delta", text: "Estou criando a viagem no meu navegador; o formulário pede as datas." };
    const result = await executeToolForRun(
      f.jobDeps,
      { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
      {
        id: "ask-1",
        name: "ask_user",
        input: {
          why: "I need a person's answer before I go on: this decides what I change next.",
          question: "Quais datas eu coloco?",
        },
      },
    );
    yield { type: "tool_call", id: "ask-1", name: "ask_user", input: {}, executed: result };
    // After the call the brain repeats itself (what the person saw in production).
    await Bun.sleep(400);
    const after = "\n\nQuais datas eu coloco: você me passa a ida e a volta?\n\nMe manda as duas e eu sigo daqui.";
    yield { type: "text_delta", text: after };
    yield { type: "done", text: `Estou criando a viagem no meu navegador; o formulário pede as datas.${after}` };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev cria a viagem para o Chile");
  await drainOutbox(f.db, handlers);

  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  const main = await timeline(f);
  const fromAgent = main.filter((m) => m.author.type === "agent");
  // The context first, then the card; the repeated question after the call is never posted.
  expect(fromAgent.map((m) => (m.meta.question ? "card" : m.body))).toEqual([
    "Estou criando a viagem no meu navegador; o formulário pede as datas.",
    "card",
  ]);
  expect(main.some((m) => m.body.includes("você me passa a ida e a volta"))).toBe(false);
  expect(main.some((m) => m.body.includes("eu sigo daqui"))).toBe(false);
});

test("a question asked through the bridge before the draft it asks about: the draft is posted before the card", async () => {
  f = await setup({ askUser: true });
  const machineId = await computerAgent(f);
  const draft =
    "Bom dia, time! Hoje às 15h a gente revisa o roteiro da feira, na sala grande do segundo andar.\n\n" +
    "Cada área traz a lista do que ainda falta para o estande, quem cuida de cada item e até quando fica pronto.\n\n" +
    "Quem não puder ir, me avisa até o almoço que eu mando o resumo depois. Tragam as dúvidas de vocês.";
  const { brain } = scriptedComputerBrain(async function* (n, turn) {
    if (n > 0) return;
    const result = await executeToolForRun(
      f.jobDeps,
      { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
      {
        id: "ask-1",
        name: "ask_user",
        input: {
          why: "The notice goes to the whole channel, so a person approves its words first.",
          question: "Posso mandar este aviso no canal?",
          choices: ["Pode mandar", "Não mande"],
        },
      },
    );
    yield { type: "tool_call", id: "ask-1", name: "ask_user", input: {}, executed: result };
    // The brain writes what it asks about after the call, then says the card again.
    await Bun.sleep(400);
    const after = `Este é o aviso:\n\n${draft}\n\nPosso mandar este aviso no canal?\n- Pode mandar\n- Não mande`;
    yield { type: "text_delta", text: after };
    yield { type: "done", text: after };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev escreve um aviso da revisão de hoje");
  await drainOutbox(f.db, handlers);

  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_input");
  const fromAgent = (await timeline(f)).filter((m) => m.author.type === "agent");
  // The draft first, then the card; the lines that only repeat the card are left out.
  expect(fromAgent.map((m) => (m.meta.question ? "card" : m.body))).toEqual([`Este é o aviso:\n\n${draft}`, "card"]);
});

test("asked in a call for more while its first answer waits, an approval through the bridge: what it wrote before the call goes above the card", async () => {
  f = await setup({ toolSources: [fakeGithub().source] });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await computerAgent(f);
  const ask = (words: string) =>
    f.db.transaction((tx) =>
      deliverNotice(tx, {
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadId: null,
        hop: 0,
        stretchId: null,
        notice: {
          kind: "call_ask",
          from: "Ana",
          text: `Ana asked you this out loud just now: "${words}"`,
          refs: { personId: f.owner.id, callId: crypto.randomUUID(), words },
        },
      }),
    );
  const march = "Março teve doze pedidos.";
  const { brain } = scriptedComputerBrain(async function* (n, turn) {
    if (n === 0) {
      await ask("E faz o merge do 42.");
      return yield { type: "done", text: march };
    }
    yield { type: "text_delta", text: march };
    const merge = {
      id: "merge",
      name: "github_merge_pr",
      input: { repo: "acme/app", pr: 42, why: "The tests passed and Ana asked for the merge in the call." },
    };
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    yield { type: "tool_call", ...merge, executed: await executeToolForRun(f.jobDeps, id, merge) };
    await Bun.sleep(400);
    yield { type: "text_delta", text: "Pedi o ok para o merge." };
    yield { type: "done", text: "Pedi o ok para o merge." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await ask("Quantos pedidos teve março?");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns)).map((r) => r.status)).toEqual(["waiting_approval"]);
  const own = (await timeline(f)).filter((m) => m.author.type === "agent" && !m.meta.notice);
  expect(own.map((m) => (m.meta.approvalId ? "card" : m.body))).toEqual([
    `${march}\n\nPedi o ok para o merge.`,
    "card",
  ]);
});

test("a question for one person, through the bridge: it is theirs alone", async () => {
  f = await setup({ askUser: true });
  const machineId = await computerAgent(f);
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  const { brain } = scriptedComputerBrain(async function* (n, turn) {
    if (n > 0) return;
    const why = "I need a person's answer before I go on: this decides what I change next.";
    const input = { why, question: "Qual foi o combinado?", person: "bia" };
    const call = { id: "ask-1", name: "ask_user", input };
    const result = await executeToolForRun(
      f.jobDeps,
      { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
      call,
    );
    yield { type: "tool_call", id: "ask-1", name: "ask_user", input: {}, executed: result };
    yield { type: "done", text: "" };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev o que foi o combinado com a bia?");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentQuestions))[0]?.requestedForUserId).toBe(bia.id);
});

test("a question asked after the brain dropped a draft for a call: only the text written after that call leads the card", async () => {
  f = await setup({ askUser: true });
  const machineId = await computerAgent(f);
  const dropped =
    'You are right, I did not have the right context. When you said "send it to Acme", the video was europe_trip.mp4, and I sent';
  const answer =
    "You were right, I didn't have the right context: the video we were finishing was europe_trip.mp4, but I sent lisbon_v3.mp4, an older version. Pick in the card which one I should send.";
  const { brain } = scriptedComputerBrain(async function* (n, turn) {
    if (n > 0) return;
    // One model call of the turn stops mid-sentence to look something up (a call the brain runs on its own)...
    yield { type: "text_delta", text: dropped };
    yield {
      type: "tool_call",
      id: "look-1",
      name: "Bash",
      input: { command: "ls renders" },
      executed: { content: "europe_trip.mp4\nlisbon_v3.mp4" },
    };
    // ...and the next one writes the answer again from the start, then asks through the bridge.
    yield { type: "text_delta", text: answer };
    const result = await executeToolForRun(
      f.jobDeps,
      { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
      {
        id: "ask-1",
        name: "ask_user",
        input: {
          why: "I sent the wrong file before; the person picks the right one.",
          question: "Which video do I send to Acme?",
          choices: ["europe_trip.mp4", "lisbon_v3.mp4"],
        },
      },
    );
    yield { type: "tool_call", id: "ask-1", name: "ask_user", input: {}, executed: result };
    // Claude Code's result is its last model call's text.
    yield { type: "done", text: answer };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev you sent the wrong video");
  await drainOutbox(f.db, handlers);

  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  const main = await timeline(f);
  const fromAgent = main.filter((m) => m.author.type === "agent");
  // The answer, then the card: never the dropped draft glued in front of it.
  expect(fromAgent.map((m) => (m.meta.question ? "card" : m.body))).toEqual([answer, "card"]);
  expect(main.some((m) => m.body.includes("and I sent"))).toBe(false);
});

test("a computer brain that fails after calls posts what it said after its last call, not every stretch glued", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* () {
    // Dropped mid-sentence for a call, then written anew after it.
    yield { type: "text_delta", text: "Let me check whether Go is" };
    yield {
      type: "tool_call",
      id: "b-1",
      name: "Bash",
      input: { command: "go version" },
      executed: { content: "go: not found" },
    };
    yield { type: "text_delta", text: "Go isn't installed here, so I'm installing it now." };
    yield {
      type: "tool_call",
      id: "b-2",
      name: "Bash",
      input: { command: "brew install go" },
      executed: { content: "installing" },
    };
    yield { type: "error", code: "executor_crashed", message: "Claude Code exited", retryable: true };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev is Go installed there?");
  await drainOutbox(f.db, handlers);

  const last = (await timeline(f)).at(-1);
  expect(last?.meta.brainInterrupted).toMatchObject({ text: "Go isn't installed here, so I'm installing it now." });
  expect(last?.body).toContain("Go isn't installed here, so I'm installing it now.");
  expect(last?.body).not.toContain("Let me check whether Go is");
});

test("Continuar on an answer its computer cut off goes on from it, once, told what already ran", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(async function* (n) {
    if (n > 0) {
      yield { type: "done", text: "Go is installed." };
      return;
    }
    yield { type: "tool_call", id: "b-1", name: "Bash", input: { command: "brew" }, executed: { content: "ok" } };
    yield { type: "text_delta", text: "I'm installing it now." };
    yield { type: "error", code: "executor_crashed", message: "Claude Code exited", retryable: true };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev install Go there");
  await drainOutbox(f.db, handlers);
  const cut = (await timeline(f)).at(-1);
  expect(cut?.meta.brainInterrupted).toMatchObject({ continuable: true });

  const deps = { db: f.db, pubsub: f.pubsub };
  const { runId } = await continueRun(deps, f.owner.id, f.org.id, String(cut?.agentRunId));
  await expect(continueRun(deps, f.owner.id, f.org.id, String(cut?.agentRunId))).rejects.toMatchObject({
    code: "run.not_continuable",
  });
  await drainOutbox(f.db, handlers);

  const after = await timeline(f);
  expect(after.find((m) => m.id === cut?.id)?.meta.brainInterrupted).toMatchObject({ continuedRunId: runId });
  expect(after.at(-1)?.body).toContain("Go is installed.");
  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("asked you to continue from where you stopped");
  expect(seen[1]?.trigger).toContain("Already run, don't repeat what they did: Bash.");
  expect(seen[1]?.trigger).toContain("I'm installing it now.");
  // An answer that ended well has nothing to go on with.
  await expect(continueRun(deps, f.owner.id, f.org.id, runId)).rejects.toMatchObject({ code: "run.not_continuable" });
});

test("a computer brain cut off calls after its last words posts none of them: later calls already did what they said", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* () {
    yield { type: "text_delta", text: "The clone never started, so I'll start it again." };
    yield { type: "tool_call", id: "b-1", name: "Bash", input: { command: "git clone" }, executed: { content: "ok" } };
    yield { type: "tool_call", id: "b-2", name: "Bash", input: { command: "sleep 600" }, executed: { content: "ok" } };
    yield { type: "error", code: "executor_crashed", message: "Claude Code exited", retryable: true };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev clone the repo");
  await drainOutbox(f.db, handlers);

  const last = (await timeline(f)).at(-1);
  expect(last?.meta.brainInterrupted).toMatchObject({ text: "" });
  expect(last?.body).not.toContain("start it again");
});

test("sent on after its turn, a computer brain that opens again with the same line and asks posts that line once", async () => {
  const opening = 'Vou procurar a integração do serviço de cobrança e consultar os gastos de "acme".';
  f = await setup({ askUser: true, judge: (kind) => (kind === "follow_through" ? "continue" : undefined) });
  const machineId = await computerAgent(f);
  const { brain } = scriptedComputerBrain(async function* (n, turn) {
    // Turn 1 ends on its opening line (Codex's last message of the turn); the judge sends it on.
    yield { type: "text_delta", text: opening };
    if (n === 0) {
      yield { type: "done", text: opening };
      return;
    }
    // Turn 2 opens with the same line, then asks.
    const result = await executeToolForRun(
      f.jobDeps,
      { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
      {
        id: "ask-2",
        name: "ask_user",
        input: {
          why: "I need a person's answer before I go on: only they have it.",
          question: "Qual é o endereço da API?",
        },
      },
    );
    yield { type: "tool_call", id: "ask-2", name: "ask_user", input: {}, executed: result };
    yield { type: "done", text: opening };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev quanto o acme gastou este mês?");
  await drainOutbox(f.db, handlers);

  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_input");
  const fromAgent = (await timeline(f)).filter((m) => m.author.type === "agent");
  expect(fromAgent.map((m) => (m.meta.question ? "card" : m.body))).toEqual([opening, "card"]);
});

test("a plan limit with a workspace key: the run waits for the plan's reset, the API never standing in", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  const machineId = await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [
    { type: "limit", resetsAt: new Date(Date.now() + 2 * 3600_000).toISOString() },
    { type: "error", code: "plan_limit", message: "You've hit your limit.", worked: false },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);

  expect(seen.length).toBe(1);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect(run?.error).toBeNull();
  expect(run?.brain).toBe("claude_code");
  const kept = run?.transcript as { fallback?: unknown; usageWait?: unknown; waitingForBrain?: { code: string } };
  expect(kept.fallback).toBeUndefined();
  expect(kept.usageWait).toBeDefined();
  expect(kept.waitingForBrain?.code).toBe("plan_limit");
  expect(f.provider.calls).toHaveLength(0);
  expect((await timeline(f)).some((m) => m.meta.brainFallback)).toBe(false);
  // The limit is remembered for the next turns.
  expect(computerBrainUnavailable("claude_code", machineId, statusOf(machineId))?.code).toBe("plan_limit");
});

test("Fast: the turn of a conversation asks for it; refused, the reply says it came at standard speed", async () => {
  f = await setup({});
  await computerAgent(f, { brain: "codex", brainModel: "gpt-6.1-sol", brainSpeed: "fast" });
  const { brain, seen } = scriptedComputerBrain((n) =>
    n === 0
      ? [
          { type: "speed_fallback", message: "Fast mode is not available for this account." },
          { type: "done", text: "Respondi." },
        ]
      : [{ type: "done", text: "De novo." }],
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
  expect(seen[0]).toMatchObject({ speed: "fast", model: "gpt-6.1-sol" });
  const reply = (await timeline(f)).at(-1);
  expect(reply).toMatchObject({ body: "Respondi.", meta: { speedFallback: true } });
  const steps = await f.db.select().from(schema.agentRunSteps);
  expect(steps.some((s) => (s.data as { speedFallback?: string }).speedFallback?.includes("not available"))).toBe(true);

  // The agent moves to a model without it: the value stays, nothing goes out.
  await f.db.update(schema.agents).set({ brainModel: "gpt-5.5" }).where(eq(schema.agents.id, f.agent.id));
  await post(f, "@dev e agora?");
  await drainOutbox(f.db, handlers);
  expect(seen[1]?.speed).toBeUndefined();
  expect((await timeline(f)).at(-1)?.meta.speedFallback).toBeUndefined();
});

test("a runner that started a new session though resume was asked: the run records it as a context step", async () => {
  f = await setup({});
  await computerAgent(f, { brain: "codex" });
  const { brain } = scriptedComputerBrain(() => [{ type: "session_fresh" }, { type: "done", text: "Respondi." }]);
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
  expect((await timeline(f)).at(-1)?.body).toBe("Respondi.");
  const steps = await f.db.select().from(schema.agentRunSteps);
  expect(steps.some((s) => (s.data as { sessionFresh?: boolean }).sessionFresh === true)).toBe(true);
});

test("a file a computer brain's own tool made goes to the Drive and is a card on the reply", async () => {
  f = await setup({});
  const machineId = await computerAgent(f, { brain: "codex" });
  const systems: string[] = [];
  const { brain } = scriptedComputerBrain((_n, turn) => {
    systems.push(turn.system);
    return [
      { type: "tool_call", id: "ig-1", name: "image_generation", input: {}, executed: { content: "Saved." } },
      { type: "file", path: "generated-images/image-1.png" },
      { type: "file", path: "generated-images/image-2.png" },
      { type: "done", text: "Aqui está." },
    ];
  });
  const artifactId = crypto.randomUUID();
  const shared: { machineId: string; path: string; channelId: string }[] = [];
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
    shareFile: async (ctx, machine, path) => {
      shared.push({ machineId: machine, path, channelId: ctx.channelId });
      // The second one isn't shown (the agent may not make Drive files): no card, and the run says why.
      return path.endsWith("image-1.png")
        ? { content: "Shown.", data: { artifact: { id: artifactId, version: 1, title: "image-1.png" } } }
        : { content: "It isn't shown in this conversation." };
    },
  });
  await post(f, "@dev faz uma imagem de um farol");
  await drainOutbox(f.db, handlers);

  expect(shared).toEqual([
    { machineId, path: "generated-images/image-1.png", channelId: f.general.id },
    { machineId, path: "generated-images/image-2.png", channelId: f.general.id },
  ]);
  // Codex is told its pictures go with its reply, under its words.
  expect(systems[0]).toContain(CODEX_IMAGE_NOTE);
  const reply = (await timeline(f)).at(-1);
  expect(reply).toMatchObject({ body: "Aqui está." });
  expect(reply?.meta.artifacts).toEqual([{ id: artifactId, version: 1, title: "image-1.png" }]);
  const steps = await f.db.select().from(schema.agentRunSteps);
  expect(steps.map((s) => (s.data as { fileNotShown?: { path: string } }).fileNotShown?.path).filter(Boolean)).toEqual([
    "generated-images/image-2.png",
  ]);
});

test("a turn says a person waits on it only in the line's first rank: not for a routine, background work, an agent or a work", async () => {
  f = await setup();
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Feito." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const turnFor = async (change?: (trigger: string, run: string) => Promise<unknown>) => {
    const fx = f as Fixture;
    const posted = await post(fx, "@dev oi");
    const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, posted.id));
    await change?.(posted.id, (run as { id: string }).id);
    await drainOutbox(fx.db, handlers);
    return seen.at(-1)?.personWaiting;
  };
  const setRun = (values: { background?: boolean; hop?: number }) => (_: string, run: string) =>
    (f as Fixture).db.update(schema.agentRuns).set(values).where(eq(schema.agentRuns.id, run));

  expect(await turnFor()).toBe(true);
  expect(
    await turnFor((trigger) =>
      (f as Fixture).db
        .update(schema.messages)
        .set({ meta: { routine: { id: "11111111-1111-4111-8111-111111111111", name: "Resumo" } } })
        .where(eq(schema.messages.id, trigger)),
    ),
  ).toBeUndefined();
  expect(await turnFor(setRun({ background: true }))).toBeUndefined();
  expect(await turnFor(setRun({ hop: 2 }))).toBeUndefined();
  // A person's own work, once in the background, leaves the reserved slot to their reply turn beside it.
  expect(
    await turnFor(async (_, run) => {
      const fx = f as Fixture;
      const [work] = await fx.db
        .insert(schema.agentWorks)
        .values({
          orgId: fx.org.id,
          agentId: fx.agent.id,
          channelId: fx.general.id,
          anchorMessageId: Bun.randomUUIDv7(),
          ownThread: true,
          title: "QA do site",
          status: "live",
          how: "agent",
          lastUpdateAt: new Date(),
        })
        .returning();
      await fx.db.update(schema.agentRuns).set({ workId: work?.id }).where(eq(schema.agentRuns.id, run));
    }),
  ).toBeUndefined();
});

test("a computer brain's turn carries the zone of its Now: the person's, else the workspace's", async () => {
  f = await setup({});
  await computerAgent(f);
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Feito." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const fx = f as Fixture;
  const zoneOfTurn = async () => {
    await post(fx, "@dev resuma as notas da semana");
    await drainOutbox(fx.db, handlers);
    return seen.at(-1)?.timeZone;
  };
  expect(await zoneOfTurn()).toBe("UTC");
  await fx.db
    .update(schema.organizationMembers)
    .set({ timezone: "America/Sao_Paulo" })
    .where(eq(schema.organizationMembers.userId, fx.owner.id));
  expect(await zoneOfTurn()).toBe("America/Sao_Paulo");
});

test("Fast stays out of every run nobody waits for", async () => {
  f = await setup({});
  await computerAgent(f, { brain: "codex", brainModel: "gpt-6.1-sol", brainSpeed: "fast" });
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Feito." }]);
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
  const called = { id: "11111111-1111-4111-8111-111111111111", name: "Resumo" };
  const ran: string[] = [];
  const turnFor = async (change?: (trigger: string, run: string) => Promise<unknown>) => {
    const posted = await post(f as Fixture, "@dev oi");
    const [run] = await (f as Fixture).db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.triggerMessageId, posted.id));
    const id = (run as { id: string }).id;
    ran.push(id);
    await change?.(posted.id, id);
    await drainOutbox((f as Fixture).db, handlers);
    return seen.at(-1)?.speed;
  };
  const withMeta = (meta: Record<string, unknown>) => (trigger: string) =>
    (f as Fixture).db.update(schema.messages).set({ meta }).where(eq(schema.messages.id, trigger));

  expect(await turnFor()).toBe("fast");
  expect(await turnFor(withMeta({ routine: called }))).toBeUndefined();
  expect(await turnFor(withMeta({ viaRoutine: called }))).toBeUndefined();
  expect(await turnFor(withMeta({ issueId: "22222222-2222-4222-8222-222222222222" }))).toBeUndefined();
  expect(
    await turnFor((_, run) =>
      (f as Fixture).db.update(schema.agentRuns).set({ background: true }).where(eq(schema.agentRuns.id, run)),
    ),
  ).toBeUndefined();

  // Asked by another agent: in someone's conversation it goes fast, for a routine's run it doesn't.
  const fromAgent = (background: boolean) => async (trigger: string, run: string) => {
    const fx = f as Fixture;
    const asker = ran[0] as string;
    await fx.db.update(schema.agentRuns).set({ background }).where(eq(schema.agentRuns.id, asker));
    await fx.db
      .update(schema.messages)
      .set({ authorType: "agent", authorUserId: null, authorAgentId: fx.agent.id })
      .where(eq(schema.messages.id, trigger));
    await fx.db.insert(schema.agentConsultations).values({
      orgId: fx.org.id,
      askerRunId: asker,
      askerAgentId: fx.agent.id,
      targetAgentId: fx.agent.id,
      targetRunId: run,
      channelId: fx.general.id,
      messageId: trigger,
      waitId: `async:${crypto.randomUUID()}`,
      question: "Pode olhar?",
      chain: [fx.agent.id],
      expiresAt: new Date(Date.now() + 60_000),
    });
  };
  expect(await turnFor(fromAgent(false))).toBe("fast");
  expect(await turnFor(fromAgent(true))).toBeUndefined();
});

test("Claude Code lists every tool, tools on demand or not", async () => {
  f = await setup({ toolsOnDemand: true, issueTools: true, reply: () => ({ chunks: ["Respondi pela API."] }) });
  await computerAgent(f);
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "issues:read" }]);
  const { brain, seen } = scriptedComputerBrain(() => [
    { type: "error", code: "plan_limit", message: "You've hit your limit.", worked: false },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);

  expect(seen[0]?.tools.map((t) => t.name)).toContain("list_issues");
  // Its plan's limit: the run waits for it, the API never standing in.
  expect(f.provider.calls).toHaveLength(0);
});

test("the agent's account and effort reach its turn; a refused sign-in ends it as no AI and the computer decides the status", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  const ACCOUNT = "0193dddd-0000-4000-8000-000000000001";
  const machineId = await computerAgent(f, { brainEffort: "high" });
  await f.db.insert(schema.machineAccounts).values({
    id: ACCOUNT,
    orgId: f.org.id,
    machineId,
    kind: "claude_code",
    label: "Trabalho",
    status: "active",
    createdBy: f.owner.id,
  });
  await f.db.update(schema.agents).set({ brainAccountId: ACCOUNT }).where(eq(schema.agents.id, f.agent.id));
  const { brain, seen } = scriptedComputerBrain(() => [
    { type: "error", code: "not_logged_in", message: "Not logged in · Please run /login" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { protocol: ACCOUNTS_PROTOCOL }) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);

  expect(seen[0]).toMatchObject({ account: { id: ACCOUNT, label: "Trabalho", status: "active" }, effort: "high" });
  // The server never marks it by itself: the computer asks the CLI again and reports (`accounts.changed`).
  const [account] = await f.db.select().from(schema.machineAccounts);
  expect(account?.status).toBe("active");
  const runs = await f.db.select().from(schema.agentRuns);
  expect(runs.map((r) => r.status)).toEqual(["failed"]);
  expect(f.provider.calls).toHaveLength(0);

  // Until the computer says otherwise, the next turn asks it again.
  await post(f, "@dev de novo");
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBe(2);
  const after = await f.db.select().from(schema.agentRuns);
  expect(after.map((r) => r.status)).toEqual(["failed", "failed"]);
});

test("a Claude Code turn's provider failure is kept on its account and told the operator once per cause", async () => {
  enableOperatorEvents();
  resetAccountFailures();
  try {
    f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
    const ACCOUNT = "0193dddd-0000-4000-8000-000000000002";
    const machineId = await computerAgent(f);
    await f.db.insert(schema.machineAccounts).values({
      id: ACCOUNT,
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "Trabalho",
      status: "active",
      authMethod: "setup_token",
      createdBy: f.owner.id,
    });
    await f.db.update(schema.agents).set({ brainAccountId: ACCOUNT }).where(eq(schema.agents.id, f.agent.id));
    const script: BrainEvent[][] = [
      [
        {
          type: "error",
          code: "not_logged_in",
          message: "x",
          retryable: true,
          cause: "account_disabled",
          httpStatus: 400,
        },
      ],
      [{ type: "done", text: "Feito." }],
      // An older runner says no cause: its code says it. Its run tries once more, then fails.
      [{ type: "error", code: "claude_failed", message: "boom", retryable: false }],
      [{ type: "error", code: "claude_failed", message: "boom", retryable: false }],
      [{ type: "error", code: "canceled", message: "The turn was canceled.", retryable: false }],
    ];
    const { brain } = scriptedComputerBrain((n) => script[n] ?? []);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id, { protocol: ACCOUNTS_PROTOCOL }) },
    });
    const account = async () =>
      (await f.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, ACCOUNT)))[0];
    const events = async (type: string) =>
      (await f.db.select().from(schema.operatorEvents).where(eq(schema.operatorEvents.type, type))).map((e) => e.data);

    await post(f, "@dev oi");
    await drainOutbox(f.db, handlers);
    expect(await account()).toMatchObject({ lastFailureCause: "account_disabled", lastSuccessAt: null });
    expect((await account())?.lastFailureAt).toBeInstanceOf(Date);
    expect(await events("account.failure")).toEqual([
      {
        accountId: ACCOUNT,
        machineId,
        kind: "claude_code",
        authMethod: "setup_token",
        cause: "account_disabled",
        code: "not_logged_in",
        httpStatus: 400,
        runnerVersion: RUNNER.version,
        protocol: RUNNER.protocol,
      },
    ]);
    // Again soon after: the account is held, so no turn reaches it and nothing more is told.
    await post(f, "@dev de novo");
    await drainOutbox(f.db, handlers);
    expect(await events("account.failure")).toHaveLength(1);
    // Claude shut it off: held, so no turn goes to it until its owner tries it again.
    expect((await account())?.providerHold).not.toBeNull();
    await retryHeldAccount({ db: f.db }, f.owner.id, f.org.id, machineId, ACCOUNT);

    await post(f, "@dev agora vai");
    await drainOutbox(f.db, handlers);
    expect((await account())?.lastSuccessAt).toBeInstanceOf(Date);

    await post(f, "@dev e agora?");
    await drainOutbox(f.db, handlers);
    await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 60_000) });
    expect(await account()).toMatchObject({ lastFailureCause: "unknown" });
    expect((await events("account.failure")).map((e) => (e as { cause: string }).cause)).toEqual([
      "account_disabled",
      "unknown",
    ]);
    const finished = (await events("run.finished")) as { status: string; failure?: unknown }[];
    // Signed out ends the run with no AI (the API never stands in); the older runner's failure says its own code.
    expect(finished.filter((e) => e.status === "failed").map((e) => e.failure)).toContainEqual({
      code: "claude_failed",
      cause: "unknown",
    });
    // The run keeps whose failure it was and what Claude Code said: never "the computer had a problem".
    const failed = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.status, "failed"));
    expect(failed.map((r) => r.error)).toContain("cli_failed: Claude Code: boom");
    expect(finished.filter((e) => e.status === "done").every((e) => e.failure === undefined)).toBe(true);

    // Not the provider's: nothing kept nor told.
    await post(f, "@dev cancela");
    await drainOutbox(f.db, handlers);
    expect(await account()).toMatchObject({ lastFailureCause: "unknown" });
    expect(await events("account.failure")).toHaveLength(2);
  } finally {
    enableOperatorEvents(false);
  }
});

test("an account Claude put on hold is held: its runs fail fast with that reason, its people are told, and it can be tried again", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  const ACCOUNT = "0193dddd-0000-4000-8000-000000000003";
  const machineId = await computerAgent(f);
  await f.db.insert(schema.machineAccounts).values({
    id: ACCOUNT,
    orgId: f.org.id,
    machineId,
    kind: "claude_code",
    label: "Trabalho",
    status: "active",
    authMethod: "cli_login",
    createdBy: f.owner.id,
  });
  await f.db.update(schema.agents).set({ brainAccountId: ACCOUNT }).where(eq(schema.agents.id, f.agent.id));
  const held =
    "Your account is on hold and can't use Claude Code. View details or appeal: https://claude.ai/restricted?ref=TS-TEST";
  const script: BrainEvent[][] = [
    [{ type: "error", code: "claude_failed", message: held, retryable: false, cause: "account_disabled" }],
    [{ type: "done", text: "Voltei." }],
  ];
  const { brain, seen } = scriptedComputerBrain((n) => script[n] ?? []);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { protocol: ACCOUNTS_PROTOCOL }) },
  });
  const account = async () =>
    (await f.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, ACCOUNT)))[0];

  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  // Not retried: the provider said why, and its words hold the account with the appeal link.
  expect(seen).toHaveLength(1);
  expect((await account())?.providerHold).toMatchObject({ appealUrl: "https://claude.ai/restricted?ref=TS-TEST" });
  // Its owner is told once, with the way out.
  const told = await f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "team_watch"));
  expect(told.map((n) => [n.userId, n.latest.reason])).toEqual([[f.owner.id, "sign_in_hold"]]);

  // The next run never reaches the account: it fails at once, saying it is on hold.
  await post(f, "@dev de novo");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  const runs = await f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
  expect(runs.map((r) => r.status)).toEqual(["failed", "failed"]);
  expect(runs[1]?.error).toBe("no_ai");
  const cards = (await timeline(f)).filter((m) => (m.meta as { noAi?: unknown }).noAi);
  expect(cards.map((m) => (m.meta as { noAi: { reason: string } }).noAi.reason)).toContain("account_on_hold");
  // The agent's AI says so, with the appeal link.
  const machines = { status: async (id: string) => statusOf(id, { protocol: ACCOUNTS_PROTOCOL }) };
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  const ai = agent && (await agentAiState({ db: f.db, gateway: f.gateway, machines }, agent));
  expect(ai).toMatchObject({
    state: "no_ai",
    reason: "account_on_hold",
    signedOut: { accountId: ACCOUNT, hold: { appealUrl: "https://claude.ai/restricted?ref=TS-TEST" } },
  });
  // Nobody but whoever manages it tries it again; then the next turn reaches it, and its answer clears the hold.
  const other = await addMember(f.db, f.org.id, "member");
  expect(await retryHeldAccount({ db: f.db }, other.id, f.org.id, machineId, ACCOUNT).catch((e) => e)).toBeInstanceOf(
    ForbiddenError,
  );
  const view = await retryHeldAccount({ db: f.db }, f.owner.id, f.org.id, machineId, ACCOUNT);
  expect(view.hold).toBeNull();
  await post(f, "@dev e agora?");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect((await account())?.providerHold).toBeNull();
});

test("a Gemini plan Google refused is held like an account on hold, and its run offers Google's link", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  const ACCOUNT = "0193dddd-0000-4000-8000-000000000004";
  const machineId = await computerAgent(f, { brain: "antigravity" });
  await f.db.insert(schema.machineAccounts).values({
    id: ACCOUNT,
    orgId: f.org.id,
    machineId,
    kind: "antigravity",
    label: "Trabalho",
    status: "active",
    authMethod: "cli_login",
    createdBy: f.owner.id,
  });
  await f.db.update(schema.agents).set({ brainAccountId: ACCOUNT }).where(eq(schema.agents.id, f.agent.id));
  const link = "https://accounts.google.com/signin/continue?ref=TEST";
  const refused = `This account is not eligible for Antigravity CLI yet. Confirm it at ${link}`;
  let turns = 0;
  let listening = 0;
  const brain: Brain = {
    kind: "antigravity",
    async *run() {
      turns++;
      listening++;
      try {
        yield {
          type: "error",
          code: "antigravity_failed",
          message: refused,
          retryable: false,
          cause: "account_disabled",
          httpStatus: 403,
        };
      } finally {
        listening--;
      }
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
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect(turns).toBe(1);
  // A turn left on its error is closed: a brain still listening for the run keeps the whole run in memory.
  expect(listening).toBe(0);
  const [account] = await f.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, ACCOUNT));
  expect(account?.providerHold).toMatchObject({ appealUrl: link });
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(runErrorDetail(run?.error)).toMatchObject({
    errorCode: "run.provider_plan_no_access",
    errorParams: { provider: "Gemini", link },
  });
});

test("a CLI that fails a turn before anything ran tries once more, then the run fails on what it said", async () => {
  f = await setup();
  await computerAgent(f);
  const boom: BrainEvent[] = [{ type: "error", code: "claude_failed", message: "boom", retryable: false }];
  // A sign-in failing for a moment: the second try answers.
  const script: BrainEvent[][] = [boom, [{ type: "done", text: "Feito." }], boom, boom];
  const { brain } = scriptedComputerBrain((n) => script[n] ?? []);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const later = () => drainOutbox(f.db, handlers, { now: new Date(Date.now() + 60_000) });

  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns)).map((r) => r.status)).toEqual(["running"]);
  await later();
  expect((await f.db.select().from(schema.agentRuns)).map((r) => r.status)).toEqual(["done"]);

  // Failing again on its second try: once a run, then it says what the CLI said.
  await post(f, "@dev de novo");
  await drainOutbox(f.db, handlers);
  await later();
  await later();
  const runs = await f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
  expect(runs.map((r) => [r.status, r.error])).toEqual([
    ["done", null],
    ["failed", "cli_failed: Claude Code: boom"],
  ]);
});

test("the agent's account and effort apply to its own brain; signed out or an older runner: unavailable", async () => {
  f = await setup();
  const ACCOUNT = "0193dddd-0000-4000-8000-000000000001";
  const machineId = await computerAgent(f, { brainEffort: "low" });
  await f.db.insert(schema.machineAccounts).values({
    id: ACCOUNT,
    orgId: f.org.id,
    machineId,
    kind: "claude_code",
    label: "Trabalho",
    status: "active",
    createdBy: f.owner.id,
  });
  await f.db.update(schema.agents).set({ brainAccountId: ACCOUNT }).where(eq(schema.agents.id, f.agent.id));
  const question = await post(f, "@dev oi");
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!agent || !run) throw new Error("missing rows");
  const plan = await resolveBrain({ db: f.db }, agent, run, question.id);
  expect(plan).toMatchObject({ kind: "claude_code", account: { id: ACCOUNT, status: "active" }, effort: "low" });
  // One of a coding plan's models by id thinks on that plan; kept while Claude's sign-in thinks, it runs Sonnet.
  const picked = { ...agent, brainModel: "k3-256k" };
  await f.db.update(schema.machineAccounts).set({ provider: "kimi" });
  expect(await resolveBrain({ db: f.db }, picked, run, question.id)).toMatchObject({
    model: "k3-256k",
    account: { provider: "kimi" },
  });
  await f.db.update(schema.machineAccounts).set({ provider: "zai" });
  expect((await resolveBrain({ db: f.db }, picked, run, question.id)).model).toBe("sonnet");
  await f.db.update(schema.machineAccounts).set({ provider: null });
  expect((await resolveBrain({ db: f.db }, picked, run, question.id)).model).toBe("sonnet");
  expect((await resolveBrain({ db: f.db }, { ...agent, brainModel: "auto" }, run, question.id)).model).toBe("auto");
  // Another brain (a mission's choice): neither applies; an account of another kind is no account.
  expect(brainEffortFor(agent, "codex")).toBeUndefined();
  expect(brainEffortFor(agent, "claude_code")).toBe("low");
  // On a key the effort holds too; a computer brain's fallback to the API sends none.
  expect(brainEffortFor({ brain: "model", brainEffort: "high" }, "model")).toBe("high");
  expect(brainEffortFor(agent, "model")).toBeUndefined();
  expect(await resolveBrain({ db: f.db }, { ...agent, brain: "model" }, run, question.id)).toEqual({
    kind: "model",
    effort: "low",
  });
  const codex = await resolveBrain({ db: f.db }, { ...agent, brain: "codex" }, run, question.id);
  expect(codex.account).toBeUndefined();
  // Signed out: the plan says so before the computer is asked.
  await f.db.update(schema.machineAccounts).set({ status: "signed_out" });
  const out = await resolveBrain(
    { db: f.db, machines: { status: async (id) => statusOf(id, { protocol: ACCOUNTS_PROTOCOL }) } },
    agent,
    run,
    question.id,
  );
  expect(out.unavailable).toMatchObject({ code: "not_logged_in" });
  // A runner older than accounts can't run it.
  await f.db.update(schema.machineAccounts).set({ status: "active" });
  const old = await resolveBrain(
    { db: f.db, machines: { status: async (id) => statusOf(id) } },
    agent,
    run,
    question.id,
  );
  expect(old.unavailable).toMatchObject({ code: "runner_outdated" });
});

test("someone else's plan never thinks for the agent: plan_not_owner makes the run wait", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  const machineId = await computerAgent(f);
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  // Bia owns the agent now; the computer's own sign-in is Ana's.
  await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pelo plano da Ana." }]);
  const machines = { status: async (id: string) => statusOf(id) };
  const handlers = createJobHandlers({ ...f.jobDeps, brains: { claude_code: () => brain }, machines });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect(seen).toEqual([]);
  expect(f.provider.calls).toHaveLength(0);
  const [first] = await f.db.select().from(schema.agentRuns);
  expect((first?.transcript as { waitingForBrain?: { code: string } } | undefined)?.waitingForBrain?.code).toBe(
    "plan_not_owner",
  );

  // Her own account on that computer thinks for her agent, while she is in the organization.
  const ACCOUNT = "0193dddd-0000-4000-8000-000000000001";
  await f.db.insert(schema.machineAccounts).values({
    id: ACCOUNT,
    orgId: f.org.id,
    machineId,
    kind: "claude_code",
    label: "Pessoal",
    status: "active",
    createdBy: bia.id,
    // "Atender todos": Bia lets her agents answer Ana on it.
    replyMode: "everyone",
  });
  await f.db.update(schema.agents).set({ brainAccountId: ACCOUNT }).where(eq(schema.agents.id, f.agent.id));
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!agent || !run) throw new Error("missing rows");
  const statusAccounts = { status: async (id: string) => statusOf(id, { protocol: ACCOUNTS_PROTOCOL }) };
  const mine = await resolveBrain({ db: f.db, machines: statusAccounts }, agent, run, f.general.id);
  expect(mine.unavailable).toBeUndefined();
  // She left: her account no longer thinks for anyone.
  await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, bia.id));
  const gone = await resolveBrain({ db: f.db, machines: statusAccounts }, agent, run, f.general.id);
  expect(gone.unavailable).toMatchObject({ code: "plan_not_owner" });
});

test("a run waiting on someone else's plan goes on once the agent's owner gives it her own account", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  const machineId = await computerAgent(f);
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Pelo plano da Bia." }]);
  const machines = { status: async (id: string) => statusOf(id, { protocol: ACCOUNTS_PROTOCOL }) };
  const handlers = createJobHandlers({ ...f.jobDeps, brains: { claude_code: () => brain }, machines });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const parked = await f.db.select().from(schema.agentRuns);
  expect(parked.map((r) => r.status)).toEqual(["waiting_input"]);
  expect(parked[0]?.waitingMachineId).toBe(machineId);

  // The computer stays online, so no reconnect resumes it: picking her own account in Quem pensa does.
  const ACCOUNT = "0193dddd-0000-4000-8000-000000000002";
  await f.db.insert(schema.machineAccounts).values({
    id: ACCOUNT,
    orgId: f.org.id,
    machineId,
    kind: "claude_code",
    label: "Pessoal",
    status: "active",
    createdBy: bia.id,
    // "Atender todos": Bia lets her agents answer Ana on it.
    replyMode: "everyone",
  });
  await setAgentBrain({ db: f.db }, bia.id, f.org.id, f.agent.id, { account: ACCOUNT });
  await drainOutbox(f.db, handlers);
  const [done] = await f.db.select().from(schema.agentRuns);
  expect(done?.status).toBe("done");
  expect(seen).toHaveLength(1);
  expect(f.provider.calls).toHaveLength(0);
});

test("a run waiting for commands turned off on its computer goes on when they are turned on there", async () => {
  f = await setup({ reply: () => ({ chunks: ["Respondi pela API."] }) });
  const machineId = await computerAgent(f);
  let execAllowed = false;
  const { brain, seen } = scriptedComputerBrain(() => [{ type: "done", text: "Comandos de volta." }]);
  const machines = { status: async (id: string) => statusOf(id, { execAllowed }) };
  const handlers = createJobHandlers({ ...f.jobDeps, brains: { claude_code: () => brain }, machines });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [parked] = await f.db.select().from(schema.agentRuns);
  expect(parked?.status).toBe("waiting_input");
  expect((parked?.transcript as { waitingForBrain?: { code: string } } | undefined)?.waitingForBrain?.code).toBe(
    "exec_disabled",
  );

  // The hub stores the runner's access.changed and then calls its online hook (machines.test.ts covers that call).
  execAllowed = true;
  await storeMachineAccess({ db: f.db }, machineId, {
    folders: [],
    tools: { commands: true, claude: true, codex: false },
  });
  await createMissionHooks({ db: f.db, pubsub: f.pubsub }).online?.(machineId);
  await drainOutbox(f.db, handlers);
  const [done] = await f.db.select().from(schema.agentRuns);
  expect(done?.status).toBe("done");
  expect(seen).toHaveLength(1);
  expect(f.provider.calls).toHaveLength(0);
});
