import { afterEach, describe, expect, test } from "bun:test";
import { asc, eq, schema } from "@agenteschat/db";
import {
  type ContentBlock,
  contextLimitsFor,
  contextWindowWithin,
  IMAGE_CHARS,
  isContextLimit,
  type ModelMessage,
  type ModelRequest,
  promptChars,
} from "@agenteschat/providers";
import {
  createFakeJudge,
  createJobHandlers,
  drainOutbox,
  type Judge,
  postPersonMessage,
  type ToolSource,
} from "../src";
import {
  CHARS_PER_TOKEN,
  compactToolResults,
  contextBudgetTokens,
  cutOldToolSteps,
  cutResultIds,
  dropOldImages,
  estimateRequestTokens,
  fitContextWindow,
  MAX_CONTEXT_TOKENS,
  removableToolResults,
  removedPlaceholder,
  sentToolSteps,
} from "../src/context-budget";
import { type Fixture, setup } from "./fixtures";

const system = [{ text: "You are Dev, a developer of Acme." }];
const big = (label: string, chars: number) => `${label}:${"x".repeat(chars)}`;

test("older page and task reads still show the first 10k, with expand for the rest", () => {
  const history = conversation(
    ["list_issues", "read_wiki_page", "search_wiki", ...Array(6).fill("read_file")].map((name, i) => ({
      id: String(i),
      name,
      content: `${"x".repeat(9996)}end${i}${"z".repeat(500)}`,
    })),
  );
  const visible = JSON.stringify(cutOldToolSteps(history, [{ name: "expand" }]));
  expect(visible).toContain("end0");
  expect(visible).toContain("end1");
  expect(visible).not.toContain("end2");
  expect(visible).toContain("expand 0 reopens it whole");
});

test("an id that expand cannot resolve never gets a misleading link", () => {
  const history = conversation(
    Array.from({ length: 8 }, (_, i) => ({
      id: i === 0 ? "provider/id" : String(i),
      name: "read_report",
      content: big("report", 4000),
    })),
  );
  const view = cutOldToolSteps(history, [{ name: "expand" }]);
  expect(view[2]).toEqual(history[2]);
  expect([...cutResultIds(view)]).toEqual(["1", "2", "3"]);
});

/** A run's messages: the request, then one tool call and its result per entry (the last entry is the latest turn). */
function conversation(results: { id: string; name: string; content: string }[]): ModelMessage[] {
  const messages: ModelMessage[] = [{ role: "user", content: "Summarize the three reports." }];
  for (const r of results) {
    messages.push({
      role: "assistant",
      content: [
        { type: "text", text: `Reading ${r.id}.` },
        { type: "tool_use", id: r.id, name: r.name, input: { path: `${r.id}.md` } },
      ],
    });
    messages.push({ role: "user", content: [{ type: "tool_result", toolUseId: r.id, content: r.content }] });
  }
  return messages;
}

const results = (messages: ModelMessage[]) =>
  messages.flatMap((m) =>
    typeof m.content === "string"
      ? []
      : m.content.filter((b): b is Extract<ContentBlock, { type: "tool_result" }> => b.type === "tool_result"),
  );
const removed = (messages: ModelMessage[]) =>
  results(messages)
    .filter((b) => b.content.includes("\n[Removed to save space:"))
    .map((b) => b.toolUseId);

describe("tool history within the actual request budget", () => {
  const tools = [{ name: "expand", description: "Reopen a call", inputSchema: { type: "object" } }];
  const model = "gpt-6-sol";
  const bounds = {
    system: [{ text: "s".repeat(55_000 * CHARS_PER_TOKEN) }],
    windowTokens: 1_000_000,
    maxOutputTokens: 128_000,
  };
  const reads = (steps: number, chars: number) =>
    conversation(
      Array.from({ length: steps }, (_, i) => ({ id: String(i), name: "query", content: big("rows", chars) })),
    );

  test("a series of long briefs shortens reversibly when even their 10k excerpts would overflow", async () => {
    const history = conversation(
      Array.from({ length: 6 }, (_, i) => ({
        id: String(i),
        name: i % 2 ? "list_issues" : "read_wiki_page",
        content: big("brief", 24_000),
      })),
    );
    const limitTokens = 90_000;
    const view = sentToolSteps(history, tools, model, limitTokens, bounds);
    expect([...cutResultIds(view)]).toEqual(["0", "1"]);
    expect(view.slice(-8)).toEqual(history.slice(-8));
    expect(
      await fitContextWindow(null, { orgId: "org", model, tools, ...bounds, messages: view, limitTokens }),
    ).toBeNull();
    expect(cutResultIds(history).size).toBe(0);
  });

  test("a million-token model keeps 80 ordinary CSVs at 55k fixed input, a 120k agent keeps its smaller budget", async () => {
    const history = reads(80, 12_000);
    expect(sentToolSteps(history, tools, model, null, bounds)).toEqual(history);
    const short = history.slice(0, 1 + 2 * 18);
    const view = sentToolSteps(short, tools, model, 120_000, bounds);
    expect(cutResultIds(view).size).toBe(12);
    expect(
      await fitContextWindow(null, { orgId: "org", model, tools, ...bounds, messages: view, limitTokens: 120_000 }),
    ).toBeNull();
    expect(cutResultIds(short).size).toBe(0);
  });

  test("large inputs and results move at twelve-step boundaries, while short queries and the last 24 stay intact", () => {
    const history = reads(48, 24_000);
    for (const m of history) {
      if (typeof m.content === "string") continue;
      for (const b of m.content) if (b.type === "tool_use") b.input = { query: "q".repeat(b.id === "0" ? 6000 : 9000) };
    }
    const at = (steps: number) => sentToolSteps(history.slice(0, 1 + steps * 2), tools, model, null, bounds);
    expect(cutResultIds(at(35)).size).toBe(0);
    const first = at(36);
    expect(cutResultIds(first).size).toBe(12);
    expect(first[1]).toEqual(history[1]);
    expect(JSON.stringify(first[3])).toContain("expand 1 reopens the call");
    expect(JSON.stringify(at(47).slice(0, first.length))).toBe(JSON.stringify(first));
    expect(cutResultIds(at(48)).size).toBe(24);
    expect(at(48).slice(-48)).toEqual(history.slice(-48));
    expect(cutResultIds(sentToolSteps(history, tools, model, 400_000, bounds)).size).toBe(32);
    expect(sentToolSteps(history, [], model, null, bounds)).toBe(history);
    expect(sentToolSteps(history, tools, "claude-sonnet-5-5", null, bounds)).toBe(history);
  });

  test("pressure from fixed input, tools or output switches to reversible cuts before permanent compaction", async () => {
    const history = reads(36, 60_000);
    // 24 results alone take about 480k. The fixed 55k pushes that view over Auto's 500k input budget.
    const view = sentToolSteps(history, tools, model, null, bounds);
    expect(cutResultIds(view).size).toBe(24);
    expect(await fitContextWindow(null, { orgId: "org", model, tools, ...bounds, messages: view })).toBeNull();
    expect(cutResultIds(sentToolSteps(history, tools, model, 1_000_000, bounds)).size).toBe(12);
    expect(
      cutResultIds(sentToolSteps(history, tools, model, 1_000_000, { ...bounds, maxOutputTokens: 450_000 })).size,
    ).toBe(24);
    const heavy = [{ name: "expand", inputSchema: {}, description: "s".repeat(430_000 * CHARS_PER_TOKEN) }];
    const early = reads(12, 10_000);
    expect(cutResultIds(sentToolSteps(early, heavy, model, null, bounds)).size).toBe(8);
    expect(cutResultIds(early).size).toBe(0);
  });

  test("crossing a larger anchor under pressure never reopens evidence cut at a previous turn", () => {
    const history = reads(60, 50_000);
    let before = new Set<string>();
    for (let n = 20; n <= 60; n++) {
      const view = sentToolSteps(history.slice(0, 1 + n * 2), tools, model, null, bounds);
      const cut = cutResultIds(view);
      expect([...before].every((id) => cut.has(id))).toBe(true);
      expect(estimateRequestTokens({ system: bounds.system, tools, messages: view })).toBeLessThanOrEqual(
        MAX_CONTEXT_TOKENS,
      );
      before = cut;
    }
  });

  test("a 120K cap fits between anchors with the smallest additional reversible cut", () => {
    const request = { ...bounds, system: [{ text: "s".repeat(10_000 * CHARS_PER_TOKEN) }] };
    const history = reads(15, 48_000);
    const at = (n: number) => sentToolSteps(history.slice(0, 1 + 2 * n), tools, model, 120_000, request);
    for (const n of [7, 11, 15]) {
      const view = at(n);
      expect(cutResultIds(view).size).toBe(n - 6);
      expect(estimateRequestTokens({ ...request, tools, messages: view })).toBeLessThanOrEqual(120_000);
      expect(view.slice(-12)).toEqual(history.slice(1 + 2 * (n - 6), 1 + 2 * n));
      expect(cutResultIds(at(n - 1)).size).toBe(n - 7);
    }
    expect(cutResultIds(history).size).toBe(0);
  });
});

/** Three 30k-char results (~10k tokens each) and a window where only about two fit. */
const three = () =>
  conversation([
    { id: "a", name: "read_file", content: big("a", 30_000) },
    { id: "b", name: "read_file", content: big("b", 30_000) },
    { id: "c", name: "read_file", content: big("c", 30_000) },
  ]);
const input = (messages: ModelMessage[], windowTokens = 28_000) => ({
  orgId: "org",
  model: "claude-sonnet-5-5",
  windowTokens,
  maxOutputTokens: 1000,
  system,
  messages,
});

describe("estimate", () => {
  test("grows with every part of the request, at about CHARS_PER_TOKEN", () => {
    const base = { system, messages: conversation([]) };
    const t0 = estimateRequestTokens(base);
    const longer = estimateRequestTokens({ ...base, system: [...system, { text: "y".repeat(3000) }] });
    expect(longer - t0).toBe(Math.ceil(3000 / CHARS_PER_TOKEN));
    const withResult = estimateRequestTokens({
      ...base,
      messages: conversation([{ id: "a", name: "read_file", content: "z".repeat(900) }]),
    });
    expect(withResult).toBeGreaterThan(t0 + 300);
    const tool = { name: "read_file", description: "Read a file.", inputSchema: { type: "object" } };
    expect(estimateRequestTokens({ ...base, tools: [tool] })).toBeGreaterThan(t0);
  });

  test("past the images a request carries, the oldest results' images go first, a note in their place", () => {
    const result = (id: string, data: string): ModelMessage => ({
      role: "user",
      content: [{ type: "tool_result", toolUseId: id, content: id, images: [{ mediaType: "image/png", data }] }],
    });
    const messages = [result("old", "x".repeat(6)), result("new", "y".repeat(6))];
    expect(dropOldImages(messages, 12)).toBe(messages);
    const [old, recent] = dropOldImages(messages, 10);
    expect(old?.content).toEqual([
      {
        type: "tool_result",
        toolUseId: "old",
        content: "old\n[Image removed to save space. Read the file again if you need it.]",
      },
    ]);
    expect(recent).toBe(messages[1]);
    // Past the images a request may carry, by count, whatever their size.
    const [byCount, kept] = dropOldImages(messages, 100, 1);
    expect(byCount).not.toBe(messages[0]);
    expect(kept).toBe(messages[1]);
  });

  test("an image counts as about a large image's tokens, never its base64; removing its result drops it", () => {
    const messages = conversation([{ id: "a", name: "read_skill_file", content: "diagram.png" }]);
    const image = { mediaType: "image/png", data: "x".repeat(1_000_000) };
    const shown: ModelMessage[] = [
      ...messages.slice(0, -1),
      { role: "user", content: [{ type: "tool_result", toolUseId: "a", content: "diagram.png", images: [image] }] },
    ];
    const extra = estimateRequestTokens({ system, messages: shown }) - estimateRequestTokens({ system, messages });
    expect(Math.abs(extra - IMAGE_CHARS / CHARS_PER_TOKEN)).toBeLessThanOrEqual(1);
    expect(promptChars({ system, messages: shown }) - promptChars({ system, messages })).toBeLessThan(IMAGE_CHARS + 20);
    const compacted = compactToolResults(shown, new Set(["a"]));
    expect(results(compacted)[0]).toEqual({
      type: "tool_result",
      toolUseId: "a",
      content: removedPlaceholder("diagram.png", "read_skill_file"),
    });
  });

  test("budget is the window minus the output and the margin, capped for cost", () => {
    expect(contextBudgetTokens(200_000, 16_000)).toBe(174_000);
    expect(contextBudgetTokens(1_000_000, 16_000)).toBe(MAX_CONTEXT_TOKENS);
    expect(contextBudgetTokens(1000, 5000)).toBe(0);
    // An agent that chose 1M chose to pay for it: no cap.
    expect(contextBudgetTokens(1_000_000, 16_000, Number.POSITIVE_INFINITY)).toBe(934_000);
  });

  test("the limits an agent may choose: those under the model's window; the smaller one wins", () => {
    expect(contextLimitsFor(1_048_576)).toEqual([200_000, 400_000, 1_000_000]);
    expect(contextLimitsFor(400_000)).toEqual([200_000, 400_000]);
    expect(contextLimitsFor(128_000)).toEqual([]);
    expect([isContextLimit(400_000), isContextLimit(300_000), isContextLimit("400000")]).toEqual([true, false, false]);
    expect([contextWindowWithin(1_000_000, 400_000), contextWindowWithin(200_000, 400_000)]).toEqual([
      400_000, 200_000,
    ]);
    expect(contextWindowWithin(200_000, null)).toBe(200_000);
  });
});

describe("fitContextWindow", () => {
  test("under budget: nothing changes and the judge isn't asked", async () => {
    const judge = createFakeJudge(() => 0.5);
    expect(await fitContextWindow(judge, input(three(), 200_000))).toBeNull();
    expect(judge.calls).toHaveLength(0);
  });

  test("the agent's limit is the window when smaller", async () => {
    expect(await fitContextWindow(null, input(three(), 200_000))).toBeNull();
    const limited = await fitContextWindow(null, { ...input(three(), 200_000), limitTokens: 28_000 });
    expect(limited?.report).toMatchObject({ windowTokens: 28_000, removed: 1, fits: true });
    // A limit past the window changes nothing.
    expect(await fitContextWindow(null, { ...input(three(), 200_000), limitTokens: 1_000_000 })).toBeNull();
    // The output is held back from the model's window, not from the limit.
    const roomy = { ...input(three(), 200_000), maxOutputTokens: 64_000, limitTokens: 40_000 };
    expect(await fitContextWindow(null, roomy)).toBeNull();
  });

  test("accounts for the whole removal notice even on a near fit", async () => {
    const messages = three();
    const request = input(messages, 200_000);
    const afterOne = estimateRequestTokens({ ...request, messages: compactToolResults(messages, new Set(["a"])) });
    const fitted = await fitContextWindow(null, { ...request, limitTokens: afterOne - 1 });
    expect(fitted?.report).toMatchObject({ fits: true, removed: 2 });
  });

  test("over budget without a judge: the oldest results go first, the latest turn's never", async () => {
    const messages = three();
    const fitted = await fitContextWindow(null, input(messages));
    expect(fitted).not.toBeNull();
    expect(removed(fitted?.messages ?? [])).toEqual(["a"]);
    expect(fitted?.report).toMatchObject({ removed: 1, removedChars: 30_002, source: "none", fits: true });
    const placeholder = results(fitted?.messages ?? []).find((b) => b.toolUseId === "a")?.content;
    expect(placeholder).toBe(removedPlaceholder(big("a", 30_000), "read_file"));
    // Its start and end, the call's name, and that only a new call brings the middle back.
    expect(placeholder).toStartWith(`a:${"x".repeat(498)}\n[…]\n`);
    expect(placeholder).toEndWith(
      "[Removed to save space: 29402 of this read_file result's 30002 characters, in the middle. They can't be reopened: call the tool again only if you need them.]",
    );
    expect(placeholder?.length).toBeLessThan(1000);
    // The input is untouched; texts and tool calls are the same objects.
    expect(removed(messages)).toEqual([]);
    expect(fitted?.messages[1]).toBe(messages[1] as ModelMessage);
    // Already removed results aren't candidates again.
    expect(removableToolResults(fitted?.messages ?? []).map((c) => c.toolUseId)).toEqual(["b"]);
  });

  test("with the judge: the result it least expects the agent to need goes first", async () => {
    const judge = createFakeJudge((kind, _id, _state, q) => {
      if (kind !== "context_budget" || typeof q.instructions !== "string") return 0;
      return q.instructions.includes("a.md") ? 0.9 : 0.2;
    });
    const fitted = await fitContextWindow(judge, { ...input(three()), task: "Summarize the three reports." });
    expect(removed(fitted?.messages ?? [])).toEqual(["b"]);
    expect(fitted?.report).toMatchObject({ source: "judge", scores: { b: 0.2 } });
    expect(judge.calls).toHaveLength(1);
    expect(judge.calls[0]).toMatchObject({
      kind: "context_budget",
      calibrated: true,
      state: { task: "Summarize the three reports.", now: "Reading c." },
    });
    // One question per old result: the latest turn's isn't asked about.
    expect(Object.keys(judge.calls[0]?.questions ?? {})).toHaveLength(2);
  });

  test("the judge too slow or failing: oldest first", async () => {
    const slow: Judge = { name: "slow", ask: () => new Promise(() => {}) };
    const late = await fitContextWindow(slow, { ...input(three()), timeoutMs: 5 });
    expect(late?.report.source).toBe("timeout");
    expect(removed(late?.messages ?? [])).toEqual(["a"]);
    const broken: Judge = { name: "broken", ask: async () => Promise.reject(new Error("down")) };
    expect((await fitContextWindow(broken, input(three())))?.report.source).toBe("error");
  });

  test("never the latest turn's results: still over budget, the call goes as it is", async () => {
    const judge = createFakeJudge(() => 0);
    const fitted = await fitContextWindow(judge, input(three(), 10_000));
    expect(removed(fitted?.messages ?? [])).toEqual(["a", "b"]);
    expect(fitted?.report).toMatchObject({ source: "all", fits: false });
    // Every old result had to go: no point asking.
    expect(judge.calls).toHaveLength(0);
    expect(results(fitted?.messages ?? []).at(-1)?.content).toBe(big("c", 30_000));
    // Only the latest turn's result is big: nothing to remove.
    const one = conversation([{ id: "a", name: "read_file", content: big("a", 60_000) }]);
    const none = await fitContextWindow(judge, input(one, 10_000));
    expect(none?.report).toMatchObject({ removed: 0, fits: false });
    expect(none?.messages).toBe(one);
  });
});

describe("in a run", () => {
  let f: Fixture;
  afterEach(async () => {
    const current = f;
    f = undefined as unknown as Fixture;
    await current?.close();
  });

  const reader: ToolSource = {
    name: "reader",
    tools: async () => [
      {
        name: "read_report",
        description: "Read a report",
        scope: "",
        inputSchema: { type: "object", properties: { name: { type: "string" } }, additionalProperties: false },
        async execute(input) {
          return { content: big(String(input.name), 45_000) };
        },
      },
    ],
  };

  test("old tool results give way when the window fills: saved on the transcript, with a context step", async () => {
    f = await setup({
      toolSources: [reader],
      reply: (_req: ModelRequest, call: number) =>
        call <= 3
          ? { chunks: [`Reading r${call}.`], toolUses: [{ name: "read_report", input: { name: `r${call}` } }] }
          : { chunks: ["All three read."] },
    });
    // ~15k tokens per result; fewer than two fit.
    const handlers = createJobHandlers({ ...f.jobDeps, contextWindowTokens: 30_000 });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev read the three reports",
    });
    await drainOutbox(f.db, handlers);

    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("done");
    const sent = f.provider.calls
      .filter((c) => c.request.tools?.some((t) => t.name === "read_report"))
      .map((c) => results(c.request.messages));
    expect(sent).toHaveLength(4);
    const isRemoved = (b: { content: string }) => b.content.includes("\n[Removed to save space:");
    // Third call: the first result gave way, the latest is whole.
    expect(sent[2]?.map(isRemoved)).toEqual([true, false]);
    // Fourth: the first two, the latest whole.
    expect(sent[3]?.map(isRemoved)).toEqual([true, true, false]);
    expect(sent[3]?.at(-1)?.content.length).toBeGreaterThanOrEqual(45_000);
    // The transcript keeps the compaction (a resume sends the same history).
    const stored = run?.transcript as unknown as { messages: ModelMessage[] };
    expect(removed(stored.messages)).toHaveLength(2);
    const steps = await f.db
      .select()
      .from(schema.agentRunSteps)
      .where(eq(schema.agentRunSteps.runId, run?.id ?? ""))
      .orderBy(asc(schema.agentRunSteps.seq));
    const budget = steps.filter((s) => s.kind === "context" && "contextBudget" in s.data);
    expect(budget).toHaveLength(2);
    expect(budget[0]?.data.contextBudget).toMatchObject({ removed: 1, windowTokens: 30_000 });
  });
});
