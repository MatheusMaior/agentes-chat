import { afterEach, expect, test } from "bun:test";
import { useToolInput } from "@agenteschat/adapters/call-time";
import { asc, eq, schema } from "@agenteschat/db";
import { COMPATIBLE_MAX_TOOLS, ProviderError, systemText } from "@agenteschat/providers";
import {
  chooseToolGroups,
  createAgent,
  createCredential,
  createFakeJudge,
  createToolGateway,
  describeCapabilities,
  drainOutbox,
  enableCaches,
  grantScopes,
  JevOffError,
  type Judge,
  JudgeGroup,
  KEEP_LOADED_MS,
  noteConfidentialRun,
  operatorRunTrace,
  PLATFORM_CAP,
  postPersonMessage,
  presentTools,
  type ToolContext,
  type ToolDefinition,
  type ToolSource,
  updateAgent,
} from "../src";
import { type Fixture, SECRET, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  enableCaches(false);
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const tool = (name: string, scope: string, extra: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name,
  description: `${name.replace(/_/g, " ")}.`,
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  scope,
  execute: async () => ({ content: `${name} ok` }),
  ...extra,
});

const SENTRY = "1f0e2d3c-4b5a-4968-8776-a5b4c3d2e1f0";
const tools = (): ToolDefinition[] => [
  tool("ask_user", ""),
  tool("remember", "memory:write"),
  tool("search_context", "context:read"),
  tool("read_wiki_page", "wiki:read"),
  tool("create_wiki_page", "wiki:write"),
  tool("create_issue", "issues:write"),
  tool("list_issues", "issues:read"),
  tool("browser_read", "browser:use"),
  tool("sentry_search_issues", "sentry:read", { connectionId: SENTRY, connectorLabel: "Sentry" }),
];

test("tools on demand: core and loaded groups as they are, the rest behind find_tools / use_tool", () => {
  expect(presentTools(tools()).map((t) => t.name)).toHaveLength(9);
  const shown = presentTools(tools(), undefined, ["issues"]);
  expect(shown.map((t) => t.name)).toEqual([
    "ask_user",
    "remember",
    "search_context",
    "read_wiki_page",
    "create_issue",
    "list_issues",
    "find_tools",
    "use_tool",
  ]);
  const find = shown.find((t) => t.name === "find_tools");
  expect(find?.description).toContain("Organization wiki (1), Browser (1), Sentry (1)");
  // Everything loaded: no directory.
  expect(
    presentTools(tools(), undefined, ["issues", "wiki", "browser", "sentry"]).some((t) => t.name === "find_tools"),
  ).toBe(false);
});

test("find_tools ranks the loaded tools too: those that match best come first, to call directly, then the rest", async () => {
  const find = presentTools(tools(), undefined, ["issues"]).find((t) => t.name === "find_tools");
  const text = (await find?.execute({ query: "list issues" }, {} as ToolContext))?.content ?? "";
  expect(text).toStartWith(
    'Already in your tool list for "list issues": call them directly (if your list doesn\'t show them yet, use_tool runs them too).\n- list_issues: list issues.\n- create_issue: create issue.',
  );
  expect(text).toContain(
    '\n\nother tools for "list issues" (run one with use_tool: {"tool": "<its name>", "arguments": {…}}):\n- sentry_search_issues',
  );
});

test("find_tools never puts a loaded tool that matches less before a better match: it keeps its rank", async () => {
  const find = presentTools(tools(), undefined, ["issues"]).find((t) => t.name === "find_tools");
  const text = (await find?.execute({ query: "create a wiki page" }, {} as ToolContext))?.content ?? "";
  expect(text).toStartWith(
    'other tools for "create a wiki page" (run one with use_tool: {"tool": "<its name>", "arguments": {…}}):\n- create_wiki_page: create',
  );
  expect(text).toContain(
    "\n- read_wiki_page (already in your tool list: call it directly): read wiki page.\n- create_issue (already in your tool list: call it directly): create issue.",
  );
});

test("the prompt names the loaded tools only by name and the on-demand groups in one line", () => {
  const text = describeCapabilities(presentTools(tools(), undefined, []));
  expect(text).toContain("- On demand: Organization wiki (1), Issues (2), Browser (1), Sentry (1).");
  expect(text).toContain("Find the one you need with `find_tools` and run it with `use_tool`");
  expect(text).not.toContain("`create_issue`");
  expect(text).not.toContain("`find_tools` (");
  // The browser's guidance is there: the run can reach it on demand.
  expect(text).toContain("Your browser (`browser_*`)");
});

test("the prompt tells the agent to guide a person to connect an app it lacks, never to say it doesn't exist", () => {
  expect(describeCapabilities(presentTools(tools(), undefined, []))).toContain(
    "Search before saying you can't do something. For an app you have no tools for (Google Drive, Gmail…), `find_tools` also says how to get it: guide the person to connect it instead of saying it doesn't exist; when none can be connected and it has a web version, use that in your browser.",
  );
});

async function ctxOf(fx: Fixture, loadedGroups: string[]): Promise<ToolContext> {
  const msg = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body: "hi",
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
  return {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: run?.id ?? "",
    channelId: fx.general.id,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
    loadedGroups,
  };
}

test("find_tools finds a tool not loaded; use_tool and its real name run it, as itself", async () => {
  f = await setup();
  const ran: string[] = [];
  const gateway = createToolGateway({
    sources: [
      {
        name: "fake",
        tools: async () =>
          tools().map((t) => ({
            ...t,
            execute: async () => {
              ran.push(t.name);
              return { content: `${t.name} ok` };
            },
          })),
      },
    ],
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [
    { connectionId: null, scope: "issues:read" },
    { connectionId: null, scope: "issues:write" },
  ]);
  const ctx = await ctxOf(f, []);
  expect((await gateway.list(ctx)).map((t) => t.name)).toContain("find_tools");
  const call = (name: string, input: Record<string, unknown>) =>
    gateway.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name, input });

  const found = await call("find_tools", { query: "create an issue" });
  const text = found.type === "result" ? found.output.content : "";
  expect(text).toContain("- create_issue");
  expect(text).toContain("run one with use_tool");
  expect(await call("use_tool", { tool: "create_issue", arguments: {} })).toMatchObject({
    output: { content: "create_issue ok" },
  });
  // A tool on demand called by its own name still runs (the gateway knows every granted tool).
  expect(await call("list_issues", {})).toMatchObject({ output: { content: "list_issues ok" } });
  expect(await call("use_tool", { tool: "nope", arguments: {} })).toMatchObject({
    output: { isError: true, content: expect.stringContaining('No other tool named "nope"') },
  });
  expect(ran).toEqual(["create_issue", "list_issues"]);
  const steps = await f.db.select().from(schema.agentRunSteps).orderBy(asc(schema.agentRunSteps.seq));
  expect(steps.filter((s) => s.kind === "tool_call").map((s) => s.data.name)).toEqual([
    "find_tools",
    "create_issue",
    "list_issues",
    "use_tool",
  ]);
});

test("use_tool reads the other spellings of its keys, and arguments given as a JSON string", async () => {
  f = await setup();
  const ran: { name: string; input: Record<string, unknown> }[] = [];
  const gateway = createToolGateway({
    sources: [
      {
        name: "fake",
        tools: async () =>
          tools().map((t) => ({
            ...t,
            inputSchema: { type: "object", properties: { title: { type: "string" } }, additionalProperties: false },
            execute: async (input: Record<string, unknown>) => {
              ran.push({ name: t.name, input });
              return { content: `${t.name} ok` };
            },
          })),
      },
    ],
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [
    { connectionId: null, scope: "issues:read" },
    { connectionId: null, scope: "issues:write" },
  ]);
  const ctx = await ctxOf(f, []);
  const call = (input: Record<string, unknown>) =>
    gateway.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name: "use_tool", input });
  const spellings: Record<string, unknown>[] = [
    { ToolName: "create_issue", Arguments: { title: "a" } },
    { toolName: "create_issue", args: { title: "b" } },
    { tool_name: "create_issue", input: { title: "c" } },
    { name: "create_issue", parameters: { title: "d" } },
    { tool: "create_issue", arguments: '{"title": "e"}' },
  ];
  for (const input of spellings) expect(await call(input)).toMatchObject({ output: { content: "create_issue ok" } });
  expect(ran).toEqual(["a", "b", "c", "d", "e"].map((title) => ({ name: "create_issue", input: { title } })));
  // A name nowhere still says so, and no name by any spelling says how to give one, never a tool named "".
  expect(await call({ ToolName: "nope", Arguments: {} })).toMatchObject({
    output: { isError: true, content: expect.stringContaining('No other tool named "nope"') },
  });
  expect(await call({ function: "create_issue", Arguments: { title: "f" } })).toMatchObject({
    output: {
      isError: true,
      content: expect.stringContaining('Name the tool in "tool" and give its input in "arguments"'),
    },
  });
  expect(ran).toHaveLength(5);
});

test("useToolInput: the name and the input by any of their spellings", () => {
  expect(useToolInput({ ToolName: " read_conversation ", Arguments: { id: 1 } })).toEqual({
    named: "read_conversation",
    args: { id: 1 },
  });
  expect(useToolInput({ tool: "x", ToolName: "y", arguments: "[1]", args: { a: 1 } })).toEqual({
    named: "x",
    args: { a: 1 },
  });
  expect(useToolInput({ tool: "x", arguments: "not json {" })).toEqual({ named: "x", args: {} });
  expect(useToolInput({})).toEqual({ named: "", args: {} });
});

test("chooseToolGroups for a routine: the judge's pick for the same prompt and groups stands, a failure is never kept", async () => {
  enableCaches(true);
  const judge = createFakeJudge((kind, _id, _state, q) =>
    kind === "tool_groups" && JSON.stringify(q.instructions).includes("Sentry") ? 0.8 : 0.1,
  );
  const input = {
    orgId: "o",
    agent: { name: "Ada", role: "Dev", instructions: "" },
    message: "Resumo diário dos erros do Sentry.",
    recent: ["agent: ontem: 3 erros novos"],
    tools: tools(),
    cacheKey: "o:a:routine-1:hash",
  };
  expect(await chooseToolGroups(judge, input)).toMatchObject({ groups: ["sentry"], source: "judge" });
  // The next firing: its conversation moved, the pick stands, and the run's start group no longer waits for it.
  const group = new JudgeGroup(["tool_groups"], 10_000);
  const again = await chooseToolGroups(judge, { ...input, recent: ["agent: hoje: nada novo"], group });
  expect(again).toMatchObject({ groups: ["sentry"], source: "judge", kept: [] });
  expect(judge.calls).toHaveLength(1);
  // Groups kept from the previous run change which are judged: asked again, the kept ones first.
  expect((await chooseToolGroups(judge, { ...input, keep: ["browser"] })).groups).toEqual(["browser", "sentry"]);
  expect(judge.calls).toHaveLength(2);
  const broken: Judge = {
    name: "broken",
    ask: async () => {
      throw new Error("down");
    },
  };
  const other = { ...input, cacheKey: "o:a:routine-2:hash" };
  expect(await chooseToolGroups(broken, other)).toMatchObject({ source: "error" });
  expect(await chooseToolGroups(judge, other)).toMatchObject({ groups: ["sentry"], source: "judge" });
  expect(judge.calls).toHaveLength(3);
});

test("chooseToolGroups: one calibrated question per group, the threshold, and the core tools when the judge fails", async () => {
  const judge = createFakeJudge((kind, _id, _state, q) =>
    kind === "tool_groups" && JSON.stringify(q.instructions).includes("Sentry") ? 0.8 : 0.1,
  );
  const input = {
    orgId: "o",
    agent: { name: "Ada", role: "Dev", instructions: "" },
    message: "olha os erros do sentry",
    recent: [],
    tools: tools(),
  };
  const chosen = await chooseToolGroups(judge, input);
  expect(chosen).toMatchObject({ groups: ["sentry"], source: "judge" });
  expect(Object.keys(chosen.scores).sort()).toEqual(["browser", "issues", "sentry", "wiki"]);
  expect(judge.calls[0]).toMatchObject({ kind: "tool_groups", calibrated: true });

  const slow: Judge = { name: "slow", ask: () => new Promise(() => {}) };
  // No answer in time: never the core tools alone, or the agent says it can't do what it can. The groups the
  // previous run here listed, else every group.
  const late = await chooseToolGroups(slow, { ...input, timeoutMs: 5 });
  expect(late).toMatchObject({ scores: {}, source: "timeout", kept: [] });
  expect([...late.groups].sort()).toEqual(["browser", "issues", "sentry", "wiki"]);
  expect(await chooseToolGroups(slow, { ...input, previous: ["issues", "gone"], timeoutMs: 5 })).toMatchObject({
    groups: ["issues"],
    source: "timeout",
  });
  expect((await chooseToolGroups(slow, { ...input, previous: ["*"], timeoutMs: 5 })).groups).toHaveLength(4);
  // Past 1 s the run doesn't wait for it.
  const later: Judge = { name: "later", ask: () => Bun.sleep(1100).then(() => ({})) };
  expect(await chooseToolGroups(later, input)).toMatchObject({ source: "timeout" });
  // In a thread the list only grows: the previous run's groups stay without asking, even when the judge fails.
  expect(
    await chooseToolGroups(slow, { ...input, keep: ["browser", "gone"], previous: ["browser"], timeoutMs: 5 }),
  ).toMatchObject({
    groups: ["browser"],
    kept: ["browser"],
  });
  const kept = await chooseToolGroups(judge, { ...input, keep: ["browser"] });
  expect(kept.groups).toEqual(["browser", "sentry"]);
  expect(Object.keys(kept.scores)).not.toContain("browser");
  const broken: Judge = {
    name: "broken",
    ask: async () => {
      throw new Error("down");
    },
  };
  // Refused or down (a workspace past its platform AI for the month): every group the agent is granted, and why.
  const all = await chooseToolGroups(broken, { ...input, keep: ["wiki"] });
  expect(all).toMatchObject({ source: "error", kept: ["wiki"], reason: "down", scores: {} });
  expect(all.groups[0]).toBe("wiki");
  expect([...all.groups].sort()).toEqual(["browser", "issues", "sentry", "wiki"]);
  // A run another agent started keeps to the kept groups: every group would be most of each note's prompt.
  expect(await chooseToolGroups(broken, { ...input, keep: ["wiki"], lean: true })).toEqual({
    groups: ["wiki"],
    scores: {},
    source: "error",
    kept: ["wiki"],
    reason: "down",
  });
  const capped: Judge = { name: "jev", ask: () => Promise.reject(new Error(PLATFORM_CAP)) };
  expect(await chooseToolGroups(capped, input)).toMatchObject({ source: "error", reason: PLATFORM_CAP });
  // A server with no Jev key never judges a run: the kept groups and find_tools, as without an answer.
  const jevOff: Judge = { name: "jev", ask: () => Promise.reject(new JevOffError()) };
  expect(await chooseToolGroups(jevOff, { ...input, keep: ["wiki"] })).toEqual({
    groups: ["wiki"],
    scores: {},
    source: "error",
    kept: ["wiki"],
  });
  // Nor is a confidential thread's run: the judge's refusal there keeps the kept groups too.
  noteConfidentialRun("run-sealed");
  expect(await chooseToolGroups(broken, { ...input, runId: "run-sealed", keep: ["wiki"] })).toEqual({
    groups: ["wiki"],
    scores: {},
    source: "error",
    kept: ["wiki"],
  });
});

test("a run lists what the judge expects it to need, keeps it for the whole run, and reaches the rest on demand", async () => {
  let step = 0;
  f = await setup({
    toolsOnDemand: true,
    issueTools: true,
    contextTools: true,
    reply: () => {
      step++;
      if (step === 1)
        return { chunks: [], toolUses: [{ name: "use_tool", input: { tool: "list_issues", arguments: {} } }] };
      return { chunks: ["Nenhuma issue aberta."] };
    },
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "issues:read" }]);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev quais issues estão abertas?",
  });
  await drainOutbox(f.db, f.handlers);

  const [first, second] = f.provider.calls.map((c) => c.request);
  const names = (first?.tools ?? []).map((t) => t.name);
  expect(names).toContain("search_context");
  expect(names).toContain("find_tools");
  expect(names).not.toContain("list_issues");
  expect(systemText(first?.system ?? "")).toContain("- On demand: Issues");
  // The same list on every turn of the run (the prompt cache stays valid).
  expect((second?.tools ?? []).map((t) => t.name)).toEqual(names);
  expect(JSON.stringify(second?.messages.at(-1)?.content)).not.toContain("Unknown tool");

  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
  expect((run?.transcript as { toolGroups?: string[] } | null)?.toolGroups).toEqual([]);
  const [context] = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.kind, "context"));
  expect(context?.data.toolGroups).toMatchObject({ groups: [], source: "judge", scores: { issues: 0 } });
  const trace = await operatorRunTrace(f.db, run?.id ?? "", { limit: 200, secret: SECRET });
  expect(trace?.steps.flatMap((s) => (s.toolGroupsSource ? [s.toolGroupsSource] : []))).toEqual(["judge"]);

  // Used by the previous run here: the next run lists it as it is, without asking.
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev e as fechadas?",
  });
  await drainOutbox(f.db, f.handlers);
  const next = (f.provider.calls.at(-1)?.request.tools ?? []).map((t) => t.name);
  expect(next).toContain("list_issues");
  const contexts = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.kind, "context"))
    .orderBy(asc(schema.agentRunSteps.createdAt));
  // The last run's opening context (a later `context` step records how its turn ended, ADR 0097).
  expect(contexts.filter((c) => c.data.toolGroups).at(-1)?.data.toolGroups).toMatchObject({
    groups: ["issues"],
    kept: ["issues"],
  });

  // That run used no issue tool, but listed them a moment ago: the next one lists them too, so the tools, the system
  // prompt and the history before it read from the prompt cache instead of being written again.
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev valeu" });
  await drainOutbox(f.db, f.handlers);
  const thanks = f.provider.calls.at(-1)?.request.tools ?? [];
  expect(thanks.map((t) => t.name)).toContain("list_issues");
  expect(JSON.stringify(thanks)).toBe(JSON.stringify(f.provider.calls.at(-2)?.request.tools));

  // An hour later the cache is cold: a run that only listed them doesn't pass them on (a greeting doesn't carry
  // what was used before).
  const hourAgo = new Date(Date.now() - KEEP_LOADED_MS - 60_000);
  await f.db
    .update(schema.agentRuns)
    .set({ finishedAt: hourAgo, updatedAt: hourAgo })
    .where(eq(schema.agentRuns.agentId, f.agent.id));
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev bom dia" });
  await drainOutbox(f.db, f.handlers);
  expect((f.provider.calls.at(-1)?.request.tools ?? []).map((t) => t.name)).not.toContain("list_issues");
});

test("a judge that doesn't answer in time: the run lists what the previous run here did, and its profile says so", async () => {
  f = await setup({
    toolsOnDemand: true,
    issueTools: true,
    contextTools: true,
    judge: (kind, _id, _state, q) =>
      kind === "tool_groups" && JSON.stringify(q.instructions).includes("issues") ? 0.9 : undefined,
    reply: () => ({ chunks: ["Ok."] }),
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "issues:read" }]);
  const ask = async (body: string) => {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
    await drainOutbox(f.db, f.handlers);
    return (f.provider.calls.at(-1)?.request.tools ?? []).map((t) => t.name);
  };
  expect(await ask("@dev quais issues estão abertas?")).toContain("list_issues");
  const judge = f.context.judge as Judge;
  const real = judge.ask.bind(judge);
  judge.ask = (request) => (request.kind === "tool_groups" ? new Promise(() => {}) : real(request));
  // It called no issue tool, so nothing is kept without asking: the groups it listed come back on the timeout.
  expect(await ask("@dev e as fechadas?")).toContain("list_issues");
  const runs = await f.db.select().from(schema.agentRuns).orderBy(asc(schema.agentRuns.createdAt));
  expect((runs.at(-1)?.transcript as { toolGroups?: string[] } | null)?.toolGroups).toEqual(["issues"]);
  expect(JSON.stringify(runs.at(-1)?.profiles)).toContain("judging_timeout");
}, 15_000);

test("a reply counts its tools without the lookups: lookups alone leave no tools under it", async () => {
  let step = 0;
  f = await setup({
    toolsOnDemand: true,
    issueTools: true,
    contextTools: true,
    reply: () => {
      step++;
      // The first run looks a tool up, misnames one, then lists the issues; the second only looks.
      if (step === 1 || step === 4)
        return { chunks: [], toolUses: [{ name: "find_tools", input: { query: "issues" } }] };
      if (step === 2) return { chunks: [], toolUses: [{ name: "use_tool", input: { tool: "nope", arguments: {} } }] };
      if (step === 3)
        return { chunks: [], toolUses: [{ name: "use_tool", input: { tool: "list_issues", arguments: {} } }] };
      return { chunks: ["Nenhuma issue aberta."] };
    },
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "issues:read" }]);
  for (const body of ["@dev quais issues estão abertas?", "@dev e agora?"]) {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
    await drainOutbox(f.db, f.handlers);
  }
  const replies = (await f.db.select().from(schema.messages))
    .filter((m) => m.authorType === "agent")
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const work = replies.map((m) => (m.meta as { work?: { steps: number; calls: { name: string; n?: number }[] } }).work);
  expect(work.map((w) => w?.steps)).toEqual([1, 0]);
  expect(work[0]?.calls).toEqual([{ name: "list_issues", n: 1 }]);
  expect(work[1]?.calls).toEqual([]);
});

test("a group the judge expects goes in as it is, with no directory when nothing is left", async () => {
  f = await setup({
    toolsOnDemand: true,
    issueTools: true,
    contextTools: true,
    // Every group it could load (Issues, and the rarely used memory tools, token-trim B3).
    judge: (kind) => (kind === "tool_groups" ? 0.9 : 0),
    reply: () => ({ chunks: ["ok"] }),
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "issues:read" }]);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev quais issues estão abertas?",
  });
  await drainOutbox(f.db, f.handlers);
  const names = (f.provider.calls[0]?.request.tools ?? []).map((t) => t.name);
  expect(names).toContain("list_issues");
  expect(names).toContain("propose_instruction_change");
  expect(names).not.toContain("find_tools");
});

test("a run another agent's note started: none of the tools only people use, and a failed judge lists no group", async () => {
  f = await setup({
    toolsOnDemand: true,
    issueTools: true,
    askAgent: true,
    sayNow: true,
    blockTools: true,
    judge: (kind) => {
      if (kind === "tool_groups") throw new Error("down");
      return undefined;
    },
    reply: (_r, n) =>
      n === 1
        ? {
            chunks: [],
            toolUses: [{ name: "tell_agent", input: { agent: "@infra", message: "Close the stale issues." } }],
          }
        : { chunks: ["ok"] },
  });
  const infra = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Infra", handle: "infra", role: "Infrastructure", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  for (const agentId of [f.agent.id, infra.id])
    await grantScopes(f.db, f.org.id, agentId, [{ connectionId: null, scope: "issues:read" }]);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev pede pro infra fechar as issues paradas",
  });
  await drainOutbox(f.db, f.handlers);
  const listed = (who: string) =>
    f.provider.calls
      .find((c) => systemText(c.request.system).includes(`You are ${who}`))
      ?.request.tools?.map((t) => t.name);
  // A person's run gets every group when the judge is down; the note's run, what was kept, the rest a search away.
  expect(listed("Dev")).toContain("list_issues");
  expect(listed("Infra")).not.toContain("list_issues");
  expect(listed("Infra")).toContain("find_tools");
  // Nobody reads a conversation between agents: no line before slow work, no live block, no poll.
  for (const name of ["say_now", "show_block", "start_poll"]) {
    expect(listed("Dev")).toContain(name);
    expect(listed("Infra")).not.toContain(name);
  }
});

test("a run whose judge lists the browser starts the agent's browser while it thinks; any other run, never", async () => {
  const warmed: unknown[] = [];
  let browser = true;
  f = await setup({
    toolsOnDemand: true,
    issueTools: true,
    toolSources: [{ name: "browser", tools: async () => [tool("browser_read", "browser:use")] }],
    judge: (kind, _id, _state, q) =>
      kind === "tool_groups" && JSON.stringify(q.instructions).includes("Browser:") && browser ? 0.9 : 0,
    reply: () => ({ chunks: ["ok"] }),
    warmBrowser: (at) => warmed.push(at),
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [
    { connectionId: null, scope: "issues:read" },
    { connectionId: null, scope: "browser:use" },
  ]);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev abre o site da loja",
  });
  await drainOutbox(f.db, f.handlers);
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
  expect(warmed).toEqual([{ orgId: f.org.id, agentId: f.agent.id, threadRootId: run?.threadRootId }]);

  browser = false;
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev quais issues estão abertas?",
  });
  await drainOutbox(f.db, f.handlers);
  expect(f.provider.calls).toHaveLength(2);
  expect(warmed).toHaveLength(1);
});

test("beforeTool hears each call as it starts, afterTool each that worked with its answer, never one that failed", async () => {
  f = await setup();
  const heard: string[] = [];
  const started: string[] = [];
  const gateway = createToolGateway({
    beforeTool: (t) => started.push(t.name),
    afterTool: (t, _ctx, output) => heard.push(`${t.name}: ${output.content}`),
    sources: [
      {
        name: "fake",
        tools: async () => [
          tool("list_issues", "", { execute: async () => ({ content: "two" }) }),
          tool("create_issue", "", { execute: async () => ({ content: "no", isError: true }) }),
        ],
      },
    ],
  });
  const ctx = await ctxOf(f, []);
  for (const name of ["list_issues", "create_issue"]) await gateway.invoke(ctx, { toolUseId: name, name, input: {} });
  expect(heard).toEqual(["list_issues: two"]);
  expect(started).toEqual(["list_issues", "create_issue"]);
});

/** 200 tools in 20 groups of 10, with their scopes: more than an endpoint that takes 150 per request lists. */
const manyTools = (): ToolSource => ({
  name: "many",
  tools: async () =>
    Array.from({ length: 200 }, (_, i) =>
      tool(`area${Math.floor(i / 10)}_action_${i % 10}`, `area${Math.floor(i / 10)}:read`),
    ),
});

/** The agent thinks with a workspace endpoint's model that speaks Chat Completions, every area granted. */
async function onEndpoint() {
  const credential = await createCredential(
    f.db,
    f.keyWrapper,
    f.owner.id,
    f.org.id,
    {
      provider: "custom",
      label: "Gateway",
      apiKey: "example-test-key-399",
      endpoint: { style: "openai", baseURL: "https://gateway.example.com/v1", models: [{ id: "small-tools" }] },
    },
    { net: { allowPrivate: false, resolveHost: async () => ["93.184.216.34"] } },
  );
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
    model: `custom:${credential.id}:small-tools`,
    credentialId: credential.id,
  });
  await grantScopes(
    f.db,
    f.org.id,
    f.agent.id,
    Array.from({ length: 20 }, (_, i) => ({ connectionId: null, scope: `area${i}:read` })),
  );
}

test("a judge that fails on an endpoint that takes 150 tools: the run lists the groups that fit, the rest on demand", async () => {
  f = await setup({
    toolsOnDemand: true,
    contextTools: true,
    toolSources: [manyTools()],
    judge: (kind) => {
      if (kind === "tool_groups") throw new Error("down");
      return undefined;
    },
    reply: (_r, n) =>
      n === 1
        ? { chunks: [], toolUses: [{ name: "use_tool", input: { tool: "area9_action_3", arguments: {} } }] }
        : { chunks: ["Feito."] },
  });
  await onEndpoint();
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev roda a ação 3 da área 9",
  });
  await drainOutbox(f.db, f.handlers);

  const [first, second] = f.provider.calls.map((c) => c.request);
  const names = (first?.tools ?? []).map((t) => t.name);
  expect(names.length).toBeLessThanOrEqual(COMPATIBLE_MAX_TOOLS);
  // The first groups as they are (by name), the last behind find_tools, which still runs them.
  expect(names).toContain("area0_action_0");
  expect(names).not.toContain("area9_action_3");
  expect(names).toEqual(expect.arrayContaining(["find_tools", "use_tool"]));
  expect((second?.tools ?? []).map((t) => t.name)).toEqual(names);
  expect(JSON.stringify(second?.messages.at(-1)?.content)).toContain("area9_action_3 ok");

  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
  expect(run?.status).toBe("done");
  const groups = (run?.transcript as { toolGroups?: string[] } | null)?.toolGroups ?? [];
  expect(groups).toContain("area0");
  expect(groups).not.toContain("area9");
  const [context] = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.kind, "context"));
  expect(context?.data.toolGroups).toMatchObject({ source: "error" });
  expect(context?.data.toolsCapped).toMatchObject({ max: COMPATIBLE_MAX_TOOLS, groups });
  // The run's details say how many it would have listed.
  expect((context?.data.toolsCapped as { total?: number } | undefined)?.total).toBeGreaterThan(COMPATIBLE_MAX_TOOLS);
});

test("an endpoint that refuses a request for its number of tools: the turn goes again once with that many", async () => {
  const refusal = "Too many tools: at most 40 per request";
  f = await setup({
    toolsOnDemand: true,
    contextTools: true,
    toolSources: [manyTools()],
    judge: (kind) => {
      if (kind === "tool_groups") throw new Error("down");
      return undefined;
    },
    reply: (r, n) => {
      if ((r.tools?.length ?? 0) > 40)
        return new ProviderError(`provider rejected the request (400): ${refusal}`, false, 400, undefined, refusal);
      return n === 2
        ? { chunks: [], toolUses: [{ name: "use_tool", input: { tool: "area19_action_3", arguments: {} } }] }
        : { chunks: ["Feito."] };
    },
  });
  await onEndpoint();
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev roda a ação 3 da área 19",
  });
  await drainOutbox(f.db, f.handlers);

  const sent = f.provider.calls.map((c) => c.request.tools?.length ?? 0);
  // Refused at 150 once, then every turn within the limit it named.
  expect(sent[0]).toBeGreaterThan(40);
  expect(sent.slice(1).every((n) => n > 0 && n <= 40)).toBe(true);
  expect(sent).toHaveLength(3);
  const names = (f.provider.calls[1]?.request.tools ?? []).map((t) => t.name);
  expect(names).toEqual(expect.arrayContaining(["find_tools", "use_tool"]));
  expect(JSON.stringify(f.provider.calls[2]?.request.messages.at(-1)?.content)).toContain("area19_action_3 ok");
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
  expect(run?.status).toBe("done");
  // The run's details say the refused cap and how many tools it would have listed.
  const contexts = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.kind, "context"));
  const refused = contexts.map(
    (s) => s.data.toolsCapped as { max?: number; total?: number; refused?: boolean } | undefined,
  );
  expect(refused).toContainEqual(expect.objectContaining({ max: 40, refused: true }));
  expect(refused.find((c) => c?.refused)?.total).toBeGreaterThan(COMPATIBLE_MAX_TOOLS);

  // The next run on that key and model lists within it from its first turn: no refusal to pay for again.
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev roda de novo",
  });
  await drainOutbox(f.db, f.handlers);
  const again = f.provider.calls.slice(3).map((c) => c.request.tools?.length ?? 0);
  expect(again.length).toBeGreaterThan(0);
  expect(again.every((n) => n > 0 && n <= 40)).toBe(true);
});
