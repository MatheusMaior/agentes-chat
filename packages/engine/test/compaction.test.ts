import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { type ModelMessage, type ModelRequest, systemText } from "@agenteschat/providers";
import {
  continuedTranscript,
  createContextToolSource,
  createCredential,
  createJobHandlers,
  drainOutbox,
  grantScopes,
  insertMessage,
  markThreadConfidential,
  postPersonMessage,
  revokeCredential,
  type ToolContext,
  type ToolSource,
  type Transcript,
  updateAgent,
} from "../src";
import { RunCompaction } from "../src/context/compaction";
import { textSummaryModel } from "../src/context/summaries";
import { restoreTools, saveTools } from "../src/context/tool-history";
import {
  estimateRequestTokens,
  RUN_SUMMARY_HEADING,
  removableToolResults,
  summarizeOlderSteps,
} from "../src/context-budget";
import { type Fixture, setup } from "./fixtures";

const revision = "[New message from Ana, while you were working]: exclude orders from Friday.";
const key = "invoice total 27183";
const report = (n: number, size = 3000) =>
  `rows ${n} ${"x".repeat(Math.floor(size / 2))}${n === 0 ? key : "more"}`.padEnd(size, "y");
const expand = { name: "expand", description: "Read a saved result", inputSchema: { type: "object" as const } };

function steps(from: number, to: number, size = 3000) {
  const messages: ModelMessage[] = [];
  for (let n = from; n < to; n++)
    messages.push(
      { role: "assistant", content: [{ type: "tool_use", name: "read_report", id: `call_${n}`, input: { n } }] },
      { role: "user", content: [{ type: "tool_result", toolUseId: `call_${n}`, content: report(n, size) }] },
    );
  return messages;
}

function history(): Transcript {
  return {
    system: [],
    messages: [{ role: "user", content: "Check every report" }, ...steps(0, 12)],
    notesAt: 0,
    postedUpTo: 1,
    postedCount: 0,
  };
}
const request = {
  model: "claude-sonnet-5-5",
  windowTokens: 40_000,
  limitTokens: 17_000,
  maxOutputTokens: 1000,
  tools: [expand],
  task: "Check every report",
  confidential: false,
};
let f: Fixture;
let compaction: RunCompaction | undefined;
afterEach(async () => {
  compaction?.close();
  compaction = undefined;
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

async function prepare(reply = `All paid. ${key}`) {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let signal: AbortSignal | undefined;
  f = await setup({
    reply: (req) => {
      signal = req.signal;
      started.resolve();
      return { chunks: [reply], hold: release.promise };
    },
  });
  const root = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: request.task,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: root.id,
      triggerMessageId: root.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw Error("missing run");
  const context = {
    ...f.context,
    gateway: {
      ...f.gateway,
      complete: async (call: Parameters<typeof f.gateway.complete>[0]) => {
        try {
          return await f.gateway.complete(call);
        } finally {
          setImmediate(finished.resolve);
        }
      },
    },
  };
  const worker = new RunCompaction(context, run, new AbortController().signal);
  compaction = worker;
  const t = history();
  const fit = (input = request) => worker.fit(t, input);
  const finish = async () => {
    release.resolve();
    await finished.promise;
  };
  const ctx: ToolContext = {
    db: f.db,
    orgId: run.orgId,
    agentId: run.agentId,
    runId: run.id,
    threadRootId: root.id,
    triggerMessageId: root.id,
    channelId: run.channelId,
  };
  return { t, fit, finish, started: started.promise, signal: () => signal, ctx, run };
}

describe("background run compaction", () => {
  test("prepares once at 65%, never waits, reads the middle, keeps later instructions and lets expand recover a result after resume", async () => {
    const { t, fit, finish, started, ctx, run } = await prepare();
    const tokens = estimateRequestTokens({ ...t, tools: request.tools });
    const almost = Math.floor(tokens / 0.65);
    expect(await fit({ ...request, limitTokens: almost + 1 })).toBeNull();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.provider.calls).toHaveLength(0);
    expect(await fit({ ...request, limitTokens: almost })).toBeNull();
    await started;
    const summary = f.provider.calls[0]?.request;
    expect(JSON.stringify(summary?.messages)).toContain(key);
    expect(JSON.stringify(summary?.messages)).not.toContain("rows 6 ");
    t.messages.push(...steps(12, 15), { role: "user", content: revision });
    expect(await fit()).toBeNull();
    await finish();
    expect(await fit()).toBeNull();
    expect(JSON.stringify(t.messages)).not.toContain(RUN_SUMMARY_HEADING);
    t.messages.push(...steps(15, 17));
    const live = t.messages.slice(13);
    const result = await fit();
    expect(result).toMatchObject({ source: "summary", fits: true, removed: 0 });
    expect(result?.afterTokens).toBe(estimateRequestTokens({ ...t, tools: request.tools }));
    expect(t.messages.slice(1)).toEqual(live);
    expect(JSON.stringify(t.messages)).toContain(revision);
    expect(JSON.stringify(t.messages[0])).toContain("call_0");
    expect(f.provider.calls).toHaveLength(1);
    const resumed = continuedTranscript(t, "Go on");
    await f.db
      .update(schema.agentRuns)
      .set({ transcript: { ...resumed } })
      .where(eq(schema.agentRuns.id, run.id));
    const tool = (await createContextToolSource(f.context).tools(ctx)).find((t) => t.name === "expand");
    expect((await tool?.execute({ item_id: "call_0" }, ctx))?.content).toContain(report(0));
    expect((await tool?.execute({ item_id: "call_0" }, { ...ctx, runId: crypto.randomUUID() }))?.content).not.toContain(
      key,
    );
  });

  test("when already full, a slow summary can finish after a provisional cut without losing new messages", async () => {
    const { t, fit, finish, started } = await prepare();
    await fit();
    await started;
    t.messages.push(...steps(12, 17));
    const provisional = await fit();
    expect(provisional?.removed).toBeGreaterThan(0);
    expect(JSON.stringify(t.messages)).toContain("Try expand call_0");
    expect(JSON.stringify(restoreTools(t.messages, t.savedTools ?? []))).toContain(key);
    await finish();
    t.messages.push({ role: "user", content: revision }, ...steps(17, 18));
    expect((await fit())?.source).toBe("summary");
    expect(JSON.stringify(t.messages)).toContain(revision);
    expect(JSON.stringify(t.messages)).toContain(key);
    expect(f.provider.calls).toHaveLength(1);
  });

  test("a large helper still respects the running agent's input budget", async () => {
    const { t, fit, started, finish } = await prepare();
    t.messages = [{ role: "user", content: request.task }, ...steps(0, 12, 9000)];
    await fit();
    await started;
    const req = f.provider.calls[0]?.request;
    if (!req) throw Error("missing summary call");
    const input = estimateRequestTokens({ system: [{ text: systemText(req.system) }], messages: req.messages });
    expect(input).toBeLessThanOrEqual(request.limitTokens * 0.6);
    expect(JSON.stringify(req.messages)).toContain("rows 0 ");
    expect(JSON.stringify(req.messages)).toContain("rows 5 ");
    await finish();
  });

  test("applying a summary to a full archive keeps the newer results and leaves evicted entries out", async () => {
    const { t, fit, finish } = await prepare();
    t.savedTools = saveTools([], steps(1000, 1256, 100));
    await fit();
    await finish();
    t.messages.push(...steps(12, 17));
    expect((await fit())?.source).toBe("summary");
    expect(t.savedTools).toHaveLength(256);
    expect(t.savedTools[0]?.id).toBe("call_1006");
    expect(t.savedTools.at(-1)?.id).toBe("call_5");
    expect(t.savedTools.find((tool) => tool.id === "call_0")?.content).toContain(key);
  });

  test("an overlong summary leaves the smaller alternative and posting indexes intact", async () => {
    const { t, fit, finish } = await prepare("z".repeat(21_000));
    await fit();
    await finish();
    t.messages.push(...steps(12, 17));
    t.postedUpTo = 20;
    const report = await fit();
    expect(report?.summary).toEqual({ error: "summary would not save enough space" });
    expect(report?.afterTokens).toBeLessThanOrEqual(request.limitTokens);
    expect(t.postedUpTo).toBe(20);
    expect(JSON.stringify(t.messages)).not.toContain(RUN_SUMMARY_HEADING);
  });

  test("a change inside the source invalidates a prepared summary", async () => {
    const { t, fit, finish, started } = await prepare();
    await fit();
    await started;
    t.messages[0] = { role: "user", content: "Replacement instructions" };
    await finish();
    t.messages.push(...steps(12, 17));
    const report = await fit();
    expect(report?.summary).toEqual({ error: "summary superseded" });
    expect(t.messages[0]?.content).toBe("Replacement instructions");
  });

  test("a run that turns confidential during a summary cannot adopt it", async () => {
    const { t, fit, finish, started, ctx } = await prepare();
    await fit();
    await started;
    await f.db.transaction((tx) =>
      markThreadConfidential(tx, { orgId: ctx.orgId, rootId: ctx.threadRootId, channelId: ctx.channelId }),
    );
    await finish();
    t.messages.push(...steps(12, 17));
    await fit();
    expect(JSON.stringify(t.messages)).not.toContain(RUN_SUMMARY_HEADING);
  });

  test("a brain switch aborts the unfinished call", async () => {
    const { fit, finish, started, signal } = await prepare();
    await fit();
    await started;
    await fit({ ...request, model: "gpt-6-sol", limitTokens: 100_000 });
    expect(signal()?.aborted).toBe(true);
    await finish();
  });
});

test("complete pairs, exact corrections and decisions, and a bounded archive without images or opaque content", async () => {
  const t = history();
  t.messages[0] = { role: "user", content: `${RUN_SUMMARY_HEADING}\nAn example in the original request` };
  const correction = `${revision}${"a".repeat(5000)} last rule`;
  const answer = `Decided\n${"b".repeat(2500)}except file.csv`;
  const call = t.messages[3]?.content,
    result = t.messages[4]?.content;
  if (!Array.isArray(call) || !Array.isArray(result)) throw Error("missing step");
  call.push(
    { type: "tool_use", id: "question", name: "ask_user", input: {} },
    { type: "opaque", provider: "test", data: { private: "opaque-token" } },
  );
  const input = { messages: t.messages, notesAt: 0, task: "reports", summaryWindowTokens: 60_000, savedTools: [] };
  expect(
    await summarizeOlderSteps(async () => {
      throw Error("incomplete pair");
    }, input),
  ).toBeNull();
  result.push(
    {
      type: "tool_result",
      toolUseId: "question",
      content: answer,
      images: [{ mediaType: "image/png", data: "image-token" }],
    },
    { type: "text", text: correction },
  );
  expect(removableToolResults(t.messages).some((r) => r.toolUseId === "question")).toBe(false);
  const out = await summarizeOlderSteps(async (_system, prompt) => {
    expect(prompt).not.toContain("opaque-token");
    expect(prompt).not.toContain("image-token");
    return "Findings";
  }, input);
  const block = out?.messages[0]?.content;
  if (!Array.isArray(block)) throw Error("missing summary");
  const text = block.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  expect(text).toContain("An example in the original request");
  expect(text).toContain(answer);
  expect(text).toContain(correction);
  expect(JSON.stringify(out?.savedTools)).not.toMatch(/opaque-token|image-token/);
  const many = saveTools([], steps(0, 110, 48_000));
  expect(Buffer.byteLength(JSON.stringify(many))).toBeLessThanOrEqual(4 * 1024 * 1024);
  expect(many.at(-1)?.id).toBe("call_109");
  expect(many.some((t) => t.id === "call_0")).toBe(false);
  const small = saveTools([], steps(0, 300, 120));
  expect(small).toHaveLength(256);
  expect(small[0]?.id).toBe("call_44");
});

test("a refused action keeps the entire reason across a continuation and two summaries", async () => {
  const t = history();
  const reason = `A person refused this action. Do not retry it. Reason: ${"a".repeat(1800)} the account is closed.`;
  t.refusedToolIds = ["denied"];
  t.messages[1] = { role: "assistant", content: [{ type: "tool_use", name: "send_email", id: "denied", input: {} }] };
  t.messages[2] = {
    role: "user",
    content: [{ type: "tool_result", toolUseId: "denied", isError: true, content: reason }],
  };
  const resumed = continuedTranscript(t, "Continue");
  expect(removableToolResults(resumed.messages, resumed.refusedToolIds).some((r) => r.toolUseId === "denied")).toBe(
    false,
  );
  const input = {
    messages: resumed.messages,
    notesAt: resumed.notesAt,
    refusedToolIds: resumed.refusedToolIds,
    task: request.task,
    summaryWindowTokens: 60_000,
  };
  const first = await summarizeOlderSteps(async () => "Checked reports.", input);
  if (!first) throw Error("missing first summary");
  expect(JSON.stringify(first.messages)).toContain(reason);
  const next = await summarizeOlderSteps(async () => "Read more.", {
    ...input,
    messages: [...first.messages, ...steps(12, 19)],
  });
  expect(JSON.stringify(next?.messages)).toContain(reason);
});

const reader = (size: number): ToolSource => ({
  name: "reader",
  tools: async () => [
    {
      name: "read_report",
      description: "Read a report",
      scope: "",
      inputSchema: { type: "object", properties: { n: { type: "integer" } }, additionalProperties: false },
      async execute(input) {
        return { content: report(Number(input.n), size) };
      },
    },
  ],
});

async function endpoint() {
  const credential = await createCredential(
    f.db,
    f.keyWrapper,
    f.owner.id,
    f.org.id,
    {
      provider: "custom",
      label: "Reports",
      apiKey: "example-test-key-321",
      endpoint: { style: "openai", baseURL: "https://gateway.example.com/v1", models: [{ id: "report-flash" }] },
    },
    { net: { allowPrivate: false, resolveHost: async () => ["93.184.216.34"] } },
  );
  const agent = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
    model: "auto",
    credentialId: credential.id,
  });
  expect(await textSummaryModel(f.context, f.org.id, agent.model)).toBe(f.context.summaryModel);
  await revokeCredential(f.db, f.owner.id, f.org.id, f.credential.id);
  expect(await textSummaryModel(f.context, f.org.id, agent.model)).toBe(agent.model);
  return agent;
}

test("an endpoint-only workspace summarizes original results on the agent's model and accounts for the call", async () => {
  let n = 0;
  const summary = (req: ModelRequest) => systemText(req.system).includes("You compress the earlier steps");
  f = await setup({
    toolSources: [reader(6000)],
    reply: (req) => {
      if (summary(req))
        return {
          chunks: [
            [key, "Known total 27183"].some((had) => JSON.stringify(req.messages).includes(had))
              ? "Known total 27183"
              : "Total missing",
          ],
        };
      const i = n++;
      return i < 16 ? { chunks: [], toolUses: [{ name: "read_report", input: { n: i } }] } : { chunks: ["Done."] };
    },
  });
  const agent = await endpoint();
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev read every report",
  });
  await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, contextWindowTokens: 40_000, maxOutputTokens: 1000 }));
  const calls = f.provider.calls.filter((c) => summary(c.request));
  // How many there are moves with the prompt's size.
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call.request.model).toBe(agent.model);
    expect(call.request.tools).toBeUndefined();
    expect(call.endpoint?.baseURL).toBe("https://gateway.example.com/v1");
  }
  expect(JSON.stringify(f.provider.calls.filter((c) => !summary(c.request)).at(-1)?.request.messages)).toContain(
    "Known total 27183",
  );
  const [row] = await f.db.select().from(schema.agentRuns);
  expect(row?.status).toBe("done");
  const usage = await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.kind, "summary"));
  expect(usage).toContainEqual(
    expect.objectContaining({ orgId: f.org.id, agentId: agent.id, runId: row?.id, credentialId: agent.credentialId }),
  );
});

test("get_summary uses the run's selected endpoint when it is the workspace's only credential", async () => {
  const summary = (req: ModelRequest) => systemText(req.system).includes("You write short summaries");
  let asked = false;
  f = await setup({
    contextTools: true,
    reply: (req) => {
      if (summary(req)) return { chunks: ["Check deliveries for order 7204."] };
      if (asked) return { chunks: ["Confirmed."] };
      asked = true;
      return { chunks: [], toolUses: [{ name: "get_summary", input: {} }] };
    },
  });
  const agent = await endpoint();
  await grantScopes(f.db, f.org.id, agent.id, [{ connectionId: null, scope: "context:read" }]);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev summarize our discussion of order 7204",
  });
  await drainOutbox(f.db, f.handlers);
  const calls = f.provider.calls.filter((c) => summary(c.request));
  expect(calls).toHaveLength(1);
  expect(calls[0]?.request.model).toBe(agent.model);
  expect(calls[0]?.endpoint?.baseURL).toBe("https://gateway.example.com/v1");
  expect(calls[0]?.request.tools).toBeUndefined();
  expect(JSON.stringify(f.provider.calls.at(-1)?.request.messages)).toContain("Check deliveries for order 7204.");
});

test("15 large reports and a 120K agent on a 1M endpoint keep the first report recoverable", async () => {
  let n = 0;
  const summary = (req: ModelRequest) => systemText(req.system).includes("You compress the earlier steps");
  f = await setup({
    toolSources: [reader(48000)],
    contextTools: true,
    reply: (req) => {
      if (summary(req)) return { chunks: ["Reports read."] };
      const i = n++;
      if (i < 15) return { chunks: [], toolUses: [{ name: "read_report", id: `read_${i}`, input: { n: i } }] };
      if (i === 15) return { chunks: [], toolUses: [{ name: "expand", input: { item_id: "read_0" } }] };
      return { chunks: ["Done."] };
    },
  });
  const agent = await endpoint();
  await f.db.update(schema.agents).set({ contextTokens: 120_000 }).where(eq(schema.agents.id, agent.id));
  await grantScopes(f.db, f.org.id, agent.id, [{ connectionId: null, scope: "context:read" }]);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev read every report",
  });
  await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, contextWindowTokens: 1_000_000, maxOutputTokens: 1000 }));
  const requests = f.provider.calls.map((c) => c.request).filter((req) => !summary(req));
  expect(requests).toHaveLength(17);
  expect(JSON.stringify(requests.at(-2)?.messages)).toContain("expand read_0 reopens it whole");
  expect(JSON.stringify(requests.at(-1)?.messages.at(-1))).toContain(key);
  for (const req of requests) {
    expect(
      estimateRequestTokens({ ...req, system: typeof req.system === "string" ? [{ text: req.system }] : req.system }),
    ).toBeLessThanOrEqual(120_000);
  }
  const [row] = await f.db.select().from(schema.agentRuns);
  const stored = row?.transcript as unknown as Transcript;
  expect(JSON.stringify(stored.messages)).not.toContain("Removed to save space");
  // Whole results compared, not searched for: a search over long runs of one letter took most of this test's 30 s in CI.
  const results = stored.messages.flatMap((m) =>
    typeof m.content === "string" ? [] : m.content.flatMap((b) => (b.type === "tool_result" ? [b.content] : [])),
  );
  for (let i = 0; i < 15; i++) expect(results.includes(report(i, 48000))).toBe(true);
});
