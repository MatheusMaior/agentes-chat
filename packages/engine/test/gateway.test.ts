import { afterEach, expect, test } from "bun:test";
import { envPlatformCredentials, noPlatformCredentials } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  clearLearnedModels,
  costNanoUsd,
  customModelId,
  enableModelFeeds,
  MODELS_DEV_URL,
  maxCostNanoUsd,
  modelInfo,
  ProviderError,
  promptChars,
  setLearnedModels,
} from "@agenteschat/providers";
import {
  agentBudgetState,
  agentSpendThisMonth,
  BudgetExceededError,
  createCredential,
  createLocalKeyWrapper,
  createModelGateway,
  createOrganization,
  drainOutbox,
  endpointPricesFromUsd,
  executeRun,
  type GatewayCall,
  LEARNED_LIMIT_TTL_MS,
  listCredentials,
  MissingCredentialError,
  orgCallSessionId,
  postPersonMessage,
  refreshLearnedModels,
  revokeCredential,
  rotateCredential,
  runErrorDetail,
  smallModelFor,
  UNREADABLE_KEY,
  updateAgent,
  usageSummary,
} from "../src";
import { turnEffort } from "../src/brains/model";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => {
  enableModelFeeds(null);
  clearLearnedModels();
  return f?.close();
});

const call = (fx: Fixture, deltas: string[] = [], maxTokens = 100, more: Partial<GatewayCall> = {}) =>
  fx.gateway.stream({
    orgId: fx.org.id,
    agentId: fx.agent.id,
    system: "sys",
    messages: [{ role: "user", content: "hello" }],
    maxTokens,
    onDelta: (d) => deltas.push(d),
    ...more,
  });

test("an agent's call with no server cap gets the model's room at its effort, within the budget reserved first", async () => {
  const ask = async (budgetNanoUsd: number | null) => {
    f = await setup({ maxOutputTokens: null, budgetNanoUsd, reply: () => ({ chunks: ["ok"] }) });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "claude-opus-5-5" });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    const request = f.provider.calls[0]?.request;
    await f.close();
    return request;
  };
  // No effort set: high, with 64K of room (thinking included) instead of 16K.
  expect(await ask(null)).toMatchObject({ model: "claude-opus-5-5", effort: "high", maxTokens: 64_000 });
  // US$ 0.50 left can't pay for 64K of Opus output: the reservation shrinks the call to what it pays for.
  const tight = await ask(500_000_000);
  expect(tight?.maxTokens).toBeGreaterThan(1000);
  expect(tight?.maxTokens).toBeLessThan(25_000);
  f = undefined as unknown as Fixture;
});

test("no effort set: high only where the model's output limit is known, else the provider's default", () => {
  expect(turnEffort("claude-opus-5-5", undefined)).toBe("high");
  expect(turnEffort("gpt-6.2-sol", undefined)).toBeUndefined();
  expect(turnEffort("gpt-6.2-sol", "low")).toBe("low");
});

test("a model whose limit no row knows: its provider's refusal names it, the call goes again within it, the key keeps it", async () => {
  const said =
    "max_tokens is too large: 64000. This model supports at most 16384 completion tokens, whereas you provided 64000.";
  f = await setup({
    reply: (request) =>
      request.maxTokens > 16_384
        ? new ProviderError(
            `provider rejected the request (400 invalid_request_error): ${said}`,
            false,
            400,
            undefined,
            said,
          )
        : { chunks: ["ok"] },
  });
  await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "openai",
    label: "OpenAI",
    apiKey: "sk-proj-test-key-12345678",
  });
  await f.db
    .update(schema.agents)
    .set({ model: "gpt-6.2-sol", credentialId: null })
    .where(eq(schema.agents.id, f.agent.id));
  const first = await call(f, [], 64_000);
  expect(first.maxTokens).toBe(16_384);
  await call(f, [], 64_000);
  expect(f.openaiProvider.calls.map((c) => c.request.maxTokens)).toEqual([64_000, 16_384, 16_384]);
  // The refused call billed nothing: one usage row per answer.
  expect(await f.db.select().from(schema.usageRecords)).toHaveLength(2);
});

test("a model whose limit no row knows: the cap its provider's list tells, asked once per key and model", async () => {
  f = await setup({ reply: () => ({ chunks: ["ok"] }) });
  await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "openai",
    label: "OpenAI",
    apiKey: "sk-proj-test-key-12345678",
  });
  await f.db
    .update(schema.agents)
    .set({ model: "gpt-6.2-sol", credentialId: null })
    .where(eq(schema.agents.id, f.agent.id));
  let asked = 0;
  const gateway = createModelGateway({
    db: f.db,
    keyWrappers: [f.keyWrapper],
    providers: {
      openai: {
        ...f.openaiProvider,
        outputLimit: async () => {
          asked++;
          return 8192;
        },
      },
    },
    platformCredentials: noPlatformCredentials,
  });
  const agentCall = () =>
    gateway.stream({
      orgId: f.org.id,
      agentId: f.agent.id,
      system: "s",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 64_000,
      onDelta: () => {},
    });
  await agentCall();
  await agentCall();
  expect(f.openaiProvider.calls.map((c) => c.request.maxTokens)).toEqual([8192, 8192]);
  expect(asked).toBe(1);
});

test("a key's learned output limit outlives the process: the next one sends within it at once, a month at most", async () => {
  const said = "This model supports at most 16384 completion tokens, whereas you provided 64000.";
  f = await setup({
    reply: (request) =>
      request.maxTokens > 16_384
        ? new ProviderError(`provider rejected the request (400): ${said}`, false, 400, undefined, said)
        : { chunks: ["ok"] },
  });
  await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "openai",
    label: "OpenAI",
    apiKey: "sk-proj-test-key-12345678",
  });
  await f.db
    .update(schema.agents)
    .set({ model: "gpt-6.2-sol", credentialId: null })
    .where(eq(schema.agents.id, f.agent.id));
  await call(f, [], 64_000);
  const [kept] = await f.db.select().from(schema.modelOutputLimits);
  expect(kept).toMatchObject({ orgId: f.org.id, model: "gpt-6.2-sol", maxOutputTokens: 16_384 });
  const restarted = () =>
    createModelGateway({
      db: f.db,
      keyWrappers: [f.keyWrapper],
      providers: { openai: f.openaiProvider },
      platformCredentials: noPlatformCredentials,
    });
  const sent = () => f.openaiProvider.calls.map((c) => c.request.maxTokens);
  await call({ ...f, gateway: restarted() }, [], 64_000);
  expect(sent()).toEqual([64_000, 16_384, 16_384]);
  // Learned longer ago than a month: asked again, in case the provider raised it.
  await f.db.update(schema.modelOutputLimits).set({ learnedAt: new Date(Date.now() - LEARNED_LIMIT_TTL_MS - 60_000) });
  await call({ ...f, gateway: restarted() }, [], 64_000);
  expect(sent()).toEqual([64_000, 16_384, 16_384, 64_000, 16_384]);
});

test("a limit a refusal learned below its model's row outlives the process too", async () => {
  const said = "max_tokens: 100000 > 32000, which is the maximum allowed number of output tokens";
  f = await setup({
    reply: (request) =>
      request.maxTokens > 32_000
        ? new ProviderError(`provider rejected the request (400): ${said}`, false, 400, undefined, said)
        : { chunks: ["ok"] },
  });
  await f.db.update(schema.agents).set({ model: "claude-fable-5-2" }).where(eq(schema.agents.id, f.agent.id));
  await call(f, [], 100_000);
  const restarted = createModelGateway({
    db: f.db,
    keyWrappers: [f.keyWrapper],
    providers: { anthropic: f.provider },
    platformCredentials: noPlatformCredentials,
  });
  await call({ ...f, gateway: restarted }, [], 100_000);
  expect(f.provider.calls.map((c) => c.request.maxTokens)).toEqual([100_000, 32_000, 32_000]);
});

test("decrypts the org credential, streams, and records tokens and cost with org and agent", async () => {
  f = await setup({
    reply: () => ({ chunks: ["Hi", " there"], usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 50 } }),
  });
  const deltas: string[] = [];
  const result = await call(f, deltas);
  expect(deltas).toEqual(["Hi", " there"]);
  expect(f.provider.calls[0]?.apiKey).toBe("sk-ant-test-key-1234");
  expect(f.provider.calls[0]?.request.model).toBe("claude-sonnet-5-5");
  const expected = 1000 * 2000 + 200 * 10000 + 50 * 100;
  expect(result.costNanoUsd).toBe(expected);
  const [record] = await f.db.select().from(schema.usageRecords);
  expect(record).toMatchObject({
    orgId: f.org.id,
    agentId: f.agent.id,
    credentialId: f.credential.id,
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    inputTokens: 1000,
    outputTokens: 200,
    cacheReadTokens: 50,
    costNanoUsd: expected,
  });
  expect(await agentSpendThisMonth(f.db, f.org.id, f.agent.id)).toBe(expected);
});

test("budget is checked BEFORE the call: an exhausted agent never reaches the provider", async () => {
  f = await setup({ budgetNanoUsd: 0 });
  await expect(call(f)).rejects.toBeInstanceOf(BudgetExceededError);
  expect(f.provider.calls).toHaveLength(0);
  expect(await f.db.select().from(schema.usageRecords)).toHaveLength(0);
});

test("a refused call tells the owner the budget ran out, once per agent and month", async () => {
  f = await setup({ budgetNanoUsd: 1 });
  const heard: { level: string; agentId: string }[] = [];
  const gateway = createModelGateway({
    db: f.db,
    keyWrappers: [f.keyWrapper],
    platformCredentials: noPlatformCredentials,
    providers: { anthropic: f.provider },
    onBudgetThreshold: async (e) => {
      heard.push({ level: e.level, agentId: e.agent.id });
    },
  });
  const once = () =>
    gateway.stream({
      orgId: f.org.id,
      agentId: f.agent.id,
      system: "sys",
      messages: [{ role: "user", content: "hello" }],
      maxTokens: 100,
      onDelta: () => {},
    });
  await expect(once()).rejects.toBeInstanceOf(BudgetExceededError);
  await expect(once()).rejects.toBeInstanceOf(BudgetExceededError);
  expect(heard).toEqual([{ level: "exhausted", agentId: f.agent.id }]);
});

test("a refusal made only of other calls' reservations says so and tells nobody the budget ran out", async () => {
  f = await setup({ budgetNanoUsd: 1_000_000_000 });
  const heard: string[] = [];
  const gateway = createModelGateway({
    db: f.db,
    keyWrappers: [f.keyWrapper],
    platformCredentials: noPlatformCredentials,
    providers: { anthropic: f.provider },
    onBudgetThreshold: async (e) => {
      heard.push(e.level);
    },
  });
  const once = () =>
    gateway.stream({
      orgId: f.org.id,
      agentId: f.agent.id,
      system: "sys",
      messages: [{ role: "user", content: "hello" }],
      maxTokens: 100,
      onDelta: () => {},
    });
  await once();
  // Another run's live reservation takes all the room that is left.
  await f.db.insert(schema.budgetReservations).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    periodStart: `${new Date().toISOString().slice(0, 8)}01`,
    amountNanoUsd: 999_900_000,
    expiresAt: new Date(Date.now() + 60_000),
  });
  await f.db.update(schema.agentBudgetPeriods).set({ reservedNanoUsd: 999_900_000 });
  const refused = await once().catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(BudgetExceededError);
  expect((refused as BudgetExceededError).byReservations).toBe(true);
  expect(heard).toEqual([]);
});

test("concurrent calls reserve the worst case atomically and can't overshoot the budget", async () => {
  // Each call may cost at most this (prompt at the cache-write rate, 300 output tokens).
  const prompt = Math.ceil(promptChars({ system: "sys", messages: [{ role: "user", content: "hello" }] }) / 3);
  const worst = maxCostNanoUsd("claude-sonnet-5-5", prompt, 300);
  f = await setup({
    budgetNanoUsd: worst * 2,
    reply: () => ({ chunks: ["x"], usage: { inputTokens: 2, outputTokens: 1 } }),
  });
  // Hold every model call open until all five tried to reserve: reservations overlap for real.
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const held = createModelGateway({
    db: f.db,
    keyWrappers: [f.keyWrapper],
    platformCredentials: noPlatformCredentials,
    providers: {
      anthropic: {
        id: "anthropic",
        stream: async (req, opts) => {
          await gate;
          return f.provider.stream(req, opts);
        },
      },
    },
  });
  const attempts = [1, 2, 3, 4, 5].map(() =>
    held.stream({
      orgId: f.org.id,
      agentId: f.agent.id,
      system: "sys",
      messages: [{ role: "user", content: "hello" }],
      maxTokens: 300,
      onDelta: () => {},
    }),
  );
  const settled = Promise.allSettled(attempts);
  await Bun.sleep(100);
  release();
  const calls = await settled;
  expect(calls.filter((c) => c.status === "fulfilled")).toHaveLength(2);
  for (const c of calls.filter((c) => c.status === "rejected")) {
    expect((c as PromiseRejectedResult).reason).toBeInstanceOf(BudgetExceededError);
  }
  // Settled to the actual cost: the reservation is gone, spend is what the provider reported.
  const state = await agentBudgetState(f.db, f.org.id, f.agent.id);
  const actual = costNanoUsd("claude-sonnet-5-5", {
    inputTokens: 2,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
  expect(state).toEqual({ spentNanoUsd: actual * 2, reservedNanoUsd: 0 });
  expect(await f.db.select().from(schema.budgetReservations)).toHaveLength(0);
  // With the reservations released, the next call fits again.
  await call(f, [], 300);
});

test("the output cap shrinks to fit the remaining budget", async () => {
  const prompt = Math.ceil(promptChars({ system: "sys", messages: [{ role: "user", content: "hello" }] }) / 3);
  f = await setup({ budgetNanoUsd: maxCostNanoUsd("claude-sonnet-5-5", prompt, 400) });
  const result = await call(f, [], 10_000);
  expect(result.maxTokens).toBe(400);
  expect(f.provider.calls[0]?.request.maxTokens).toBe(400);
});

test("an abandoned reservation (crashed worker) stops counting once it expires", async () => {
  f = await setup({ budgetNanoUsd: 1_000_000_000 });
  await call(f);
  await f.db.insert(schema.budgetReservations).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    periodStart: `${new Date().toISOString().slice(0, 8)}01`,
    amountNanoUsd: 999_000_000,
    expiresAt: new Date(Date.now() - 1000),
  });
  await f.db.update(schema.agentBudgetPeriods).set({ reservedNanoUsd: 999_000_000 });
  await call(f, [], 100);
  expect(await f.db.select().from(schema.budgetReservations)).toHaveLength(0);
  expect((await agentBudgetState(f.db, f.org.id, f.agent.id)).reservedNanoUsd).toBe(0);
});

test("budget resets with the calendar month", async () => {
  f = await setup({ budgetNanoUsd: 50_000_000 });
  await call(f);
  await f.db.update(schema.agentBudgetPeriods).set({ spentNanoUsd: 50_000_000 });
  await expect(call(f)).rejects.toBeInstanceOf(BudgetExceededError);
  const nextMonth = new Date();
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 2);
  const later = createModelGateway({
    db: f.db,
    keyWrappers: [f.keyWrapper],
    providers: { anthropic: f.provider },
    platformCredentials: noPlatformCredentials,
    now: () => nextMonth,
  });
  await later.stream({
    orgId: f.org.id,
    agentId: f.agent.id,
    system: "s",
    messages: [{ role: "user", content: "hi" }],
    maxTokens: 100,
    onDelta: () => {},
  });
  expect(f.provider.calls).toHaveLength(2);
});

test("a call is priced as of its day: Gemini 4 Argon at half until December 2026, agent and org calls alike", async () => {
  f = await setup({ reply: () => ({ chunks: ["x"], usage: { inputTokens: 1000, outputTokens: 100 } }) });
  await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "gemini",
    label: "Gemini",
    apiKey: "AQ.gemini-test-key-0000",
  });
  await f.db
    .update(schema.agents)
    .set({ model: "gemini-4-argon", credentialId: null })
    .where(eq(schema.agents.id, f.agent.id));
  const on = (iso: string) =>
    createModelGateway({
      db: f.db,
      keyWrappers: [f.keyWrapper],
      providers: { gemini: f.provider },
      platformCredentials: noPlatformCredentials,
      now: () => new Date(iso),
    });
  const messages = [{ role: "user" as const, content: "hi" }];
  const agentCall = (iso: string) =>
    on(iso).stream({ orgId: f.org.id, agentId: f.agent.id, system: "s", messages, maxTokens: 100, onDelta: () => {} });
  const orgCall = (iso: string) =>
    on(iso).complete({
      orgId: f.org.id,
      kind: "summary",
      model: "gemini-4-argon",
      system: "s",
      messages,
      maxTokens: 100,
    });
  const half = 1000 * 2000 + 100 * 10000;
  expect((await agentCall("2026-11-30T23:59:59Z")).costNanoUsd).toBe(half);
  expect((await agentCall("2026-12-01T00:00:00Z")).costNanoUsd).toBe(2 * half);
  expect((await orgCall("2026-11-30T23:59:59Z")).costNanoUsd).toBe(half);
  expect((await orgCall("2026-12-01T00:00:00Z")).costNanoUsd).toBe(2 * half);
  expect(f.provider.calls.every((c) => c.apiKey === "AQ.gemini-test-key-0000")).toBe(true);
  const records = await f.db.select().from(schema.usageRecords);
  expect(records.map((r) => `${r.kind} ${r.provider} ${r.costNanoUsd}`).sort()).toEqual([
    `agent gemini ${half}`,
    `agent gemini ${2 * half}`,
    `summary gemini ${half}`,
    `summary gemini ${2 * half}`,
  ]);
});

test("a stream that fails midway records partial usage (provider's input count) and releases the reservation", async () => {
  f = await setup({
    budgetNanoUsd: 1_000_000_000,
    reply: () => ({ chunks: ["Half an ans", "wer"], failMidStream: { inputTokens: 500 } }),
  });
  await expect(call(f)).rejects.toBeInstanceOf(ProviderError);
  const [record] = await f.db.select().from(schema.usageRecords);
  expect(record).toMatchObject({
    partial: true,
    inputTokens: 500,
    outputTokens: 4,
    kind: "agent",
    agentId: f.agent.id,
  });
  expect(record?.costNanoUsd).toBe(500 * 2000 + 4 * 10000);
  expect(await agentBudgetState(f.db, f.org.id, f.agent.id)).toEqual({
    spentNanoUsd: record?.costNanoUsd ?? -1,
    reservedNanoUsd: 0,
  });
  expect(f.provider.countCalls).toHaveLength(0);
});

test("a call a person asked for that fails midway counts what it spent toward their month", async () => {
  f = await setup({ reply: () => ({ chunks: ["Half"], failMidStream: { inputTokens: 500 } }) });
  const failed = f.gateway.complete({
    orgId: f.org.id,
    personId: f.owner.id,
    kind: "summary",
    model: f.agent.model,
    system: "",
    maxTokens: 100,
    messages: [{ role: "user", content: "oi" }],
  });
  await expect(failed).rejects.toBeInstanceOf(ProviderError);
  const [record] = await f.db.select().from(schema.usageRecords);
  expect(record).toMatchObject({ partial: true, personId: f.owner.id });
  expect(await f.db.select().from(schema.personUsageMonths)).toMatchObject([
    { personId: f.owner.id, spentNanoUsd: record?.costNanoUsd },
  ]);
});

test("partial usage without the provider's input count uses the count-tokens API", async () => {
  f = await setup({ reply: () => ({ chunks: ["abc"], failMidStream: { inputTokens: null } }) });
  await expect(call(f)).rejects.toBeInstanceOf(ProviderError);
  expect(f.provider.countCalls).toHaveLength(1);
  const [record] = await f.db.select().from(schema.usageRecords);
  expect(record?.partial).toBe(true);
  expect(record?.inputTokens).toBeGreaterThan(0);
  expect(record?.outputTokens).toBe(1);
});

test("org calls (router) use the org's credential, have no agent and record their kind", async () => {
  f = await setup({ reply: () => ({ chunks: ['{"ok":true}'], usage: { inputTokens: 40, outputTokens: 5 } }) });
  const result = await f.gateway.complete({
    orgId: f.org.id,
    kind: "router",
    model: "claude-haiku-5-5",
    system: "route",
    messages: [{ role: "user", content: "hi" }],
    maxTokens: 100,
    outputSchema: { type: "object" },
  });
  expect(result.text).toBe('{"ok":true}');
  expect(f.provider.calls[0]?.request).toMatchObject({ model: "claude-haiku-5-5", outputSchema: { type: "object" } });
  expect(f.provider.calls[0]?.apiKey).toBe("sk-ant-test-key-1234");
  const [record] = await f.db.select().from(schema.usageRecords);
  expect(record).toMatchObject({ kind: "router", agentId: null, orgId: f.org.id, credentialId: f.credential.id });
  expect(record?.costNanoUsd).toBe(40 * 100 + 5 * 500);
});

test("summaries go without prompt-cache breakpoints; router and agent calls keep them", async () => {
  f = await setup();
  const side = (kind: "router" | "summary") =>
    f.gateway.complete({
      orgId: f.org.id,
      kind,
      model: "claude-haiku-5-5",
      system: "s",
      messages: [{ role: "user", content: "x" }],
      maxTokens: 10,
    });
  await side("summary");
  await side("router");
  await call(f);
  expect(f.provider.calls.map((c) => c.request.promptCache)).toEqual([false, undefined, undefined]);
});

test("org calls prefer the org's default credential", async () => {
  f = await setup();
  const second = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "anthropic",
    label: "router",
    apiKey: "sk-ant-router-key-5555",
  });
  const org = {
    orgId: f.org.id,
    kind: "router" as const,
    model: "claude-haiku-5-5",
    system: "s",
    messages: [{ role: "user" as const, content: "x" }],
    maxTokens: 10,
  };
  await f.gateway.complete(org);
  expect(f.provider.calls[0]?.apiKey).toBe("sk-ant-router-key-5555"); // newest
  await f.db
    .update(schema.organizationSettings)
    .set({ defaultCredentialId: f.credential.id })
    .where(eq(schema.organizationSettings.orgId, f.org.id));
  await f.gateway.complete(org);
  expect(f.provider.calls[1]?.apiKey).toBe("sk-ant-test-key-1234");
  expect(second.id).not.toBe(f.credential.id);
});

test("prices by the model that answered after a server-side fallback", async () => {
  f = await setup({
    reply: () => ({ chunks: ["x"], model: "claude-opus-5-5", usage: { inputTokens: 100, outputTokens: 10 } }),
  });
  const result = await call(f);
  expect(result.costNanoUsd).toBe(
    costNanoUsd("claude-opus-5-5", { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }),
  );
  const [record] = await f.db.select().from(schema.usageRecords);
  expect([record?.model, record?.requestedModel]).toEqual(["claude-opus-5-5", "claude-sonnet-5-5"]);
});

test("no credential: core has no platform key; a module can provide one", async () => {
  f = await setup();
  await revokeCredential(f.db, f.owner.id, f.org.id, f.credential.id);
  await expect(call(f)).rejects.toBeInstanceOf(MissingCredentialError);
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { credentialId: null });
  // `runErrorDetail` reads this text, and the app finds the provider by its label.
  await expect(call(f)).rejects.toThrow("Add an API key for Claude in the workspace settings");
  await f.close();

  // Resolution order: agent key → org key for the provider → platform key.
  f = await setup({ platform: { resolve: async () => ({ apiKey: "platform-key" }) } });
  await f.db.update(schema.agents).set({ credentialId: null }).where(eq(schema.agents.id, f.agent.id));
  await call(f);
  expect(f.provider.calls[0]?.apiKey).toBe("sk-ant-test-key-1234"); // the org's key comes first
  await revokeCredential(f.db, f.owner.id, f.org.id, f.credential.id);
  await call(f);
  expect(f.provider.calls[1]?.apiKey).toBe("platform-key");
  expect((await f.db.select().from(schema.usageRecords))[1]?.credentialId).toBeNull();
});

test("a call for the workspace's own keys only never falls back to the platform's, and counts on the agent's budget", async () => {
  f = await setup({ platform: { resolve: async () => ({ apiKey: "platform-key" }) } });
  await f.db.update(schema.agents).set({ credentialId: null }).where(eq(schema.agents.id, f.agent.id));
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  if (!agent) throw new Error("no agent");
  const own = { kind: "voice", ownKeyOnly: true, personId: f.owner.id } as const;
  const said = await call(f, [], 100, own);
  expect(f.provider.calls[0]?.apiKey).toBe("sk-ant-test-key-1234");
  expect((await f.db.select().from(schema.usageRecords)).map((r) => r.kind)).toEqual(["voice"]);
  // Answers and glances on the calls' model, on the same key, are the workspace's.
  await f.gateway.complete({
    orgId: f.org.id,
    agentId: f.agent.id,
    kind: "voice",
    model: f.agent.model,
    system: "You talk in a call.",
    messages: [{ role: "user", content: "hello" }],
    maxTokens: 100,
  });
  // Counted as it is spent, and the same when the counter is read again from the rows.
  expect(said.costNanoUsd).toBeGreaterThan(0);
  expect(await agentSpendThisMonth(f.db, f.org.id, f.agent.id)).toBe(said.costNanoUsd);
  expect(await f.gateway.hasModelCredential(agent, true)).toBe(true);
  await revokeCredential(f.db, f.owner.id, f.org.id, f.credential.id);
  await expect(call(f, [], 100, own)).rejects.toBeInstanceOf(MissingCredentialError);
  expect(f.provider.calls).toHaveLength(2);
  expect(await f.gateway.hasModelCredential(agent, true)).toBe(false);
  expect(await f.gateway.hasModelCredential(agent)).toBe(true);
});

test("a new budget keeps what a call's answers for nobody spent, and leaves the calls' own model out", async () => {
  f = await setup();
  const counted = async () => (await f.db.select().from(schema.agentBudgetPeriods)).map((r) => r.spentNanoUsd);
  // The right hand's: on the workspace's key, on no person's month.
  const said = await call(f, [], 100, { kind: "voice", ownKeyOnly: true, personId: null });
  await f.gateway.complete({
    orgId: f.org.id,
    agentId: f.agent.id,
    kind: "voice",
    model: f.agent.model,
    system: "You talk in a call.",
    messages: [{ role: "user", content: "hello" }],
    maxTokens: 100,
  });
  expect(said.costNanoUsd).toBeGreaterThan(0);
  expect(await counted()).toEqual([said.costNanoUsd]);
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { monthlyBudgetNanoUsd: 20_000_000_000 });
  expect(await counted()).toEqual([said.costNanoUsd]);
});

test("a key saved under another AGENTES_SECRET fails the run at once, saying to paste it again", async () => {
  f = await setup();
  await rotateCredential(f.db, createLocalKeyWrapper("another-install-secret"), f.owner.id, f.org.id, f.credential.id, {
    apiKey: "sk-ant-test-key-1234",
  });
  await expect(call(f)).rejects.toThrow(new MissingCredentialError(UNREADABLE_KEY));
  // The workspace's default key, when the agent has none of its own: the same words, not a crash.
  await f.db
    .update(schema.organizationSettings)
    .set({ defaultCredentialId: f.credential.id })
    .where(eq(schema.organizationSettings.orgId, f.org.id));
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { credentialId: null });
  await expect(call(f)).rejects.toThrow(new MissingCredentialError(UNREADABLE_KEY));

  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { credentialId: f.credential.id });
  const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev oi",
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, asked.id));
  // Not the last attempt: a retryable error would throw for the outbox to try again.
  await executeRun(f.jobDeps, run?.id as string, { finalAttempt: false });
  const [after] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, run?.id as string));
  expect(after).toMatchObject({ status: "failed", error: UNREADABLE_KEY });
  expect(runErrorDetail(after?.error)).toEqual({ errorCode: "run.credential_unreadable" });
});

test("provider errors propagate and record no usage", async () => {
  f = await setup({ reply: () => new ProviderError("overloaded", true, 529) });
  await expect(call(f)).rejects.toBeInstanceOf(ProviderError);
  expect(await f.db.select().from(schema.usageRecords)).toHaveLength(0);
});

test("a provider that echoes the call's key doesn't pass it on, whatever its shape", async () => {
  f = await setup({
    reply: () =>
      new ProviderError(`provider rejected the request (400): bad ${f.provider.calls.at(-1)?.apiKey}`, false, 400),
  });
  const error = await call(f).catch((e: Error) => e);
  expect((error as Error).message).toBe("provider rejected the request (400): bad ••••");
});

test("a provider's failure leaves with who answered and with the key it ran on masked, whatever its shape", async () => {
  const plain = "sk-ant-test-key-1234";
  f = await setup({ reply: () => new ProviderError(`no ${plain}`, false, 400, undefined, `the key ${plain} is odd`) });
  const error = (await call(f).catch((e) => e)) as ProviderError;
  expect(error).toMatchObject({ provider: "Claude", platformKey: false, said: "the key •••• is odd" });
  expect(error.message).toBe("no ••••");
});

test("a thinking refusal that echoes the call's key doesn't pass it on, whatever its shape", async () => {
  f = await setup({
    reply: () => ({ chunks: ["ok"], thinking: { refused: "bad platform-key" } }),
    platform: { resolve: async () => ({ apiKey: "platform-key" }) },
  });
  await f.db.update(schema.agents).set({ credentialId: null }).where(eq(schema.agents.id, f.agent.id));
  await revokeCredential(f.db, f.owner.id, f.org.id, f.credential.id);
  const result = await call(f);
  expect(result.thinking?.refused).toBe("bad ••••");
});

test("a refusal on the server's own key is reported, as nobody else will tell us; one on a person's isn't", async () => {
  const seen = async (platform: boolean) => {
    f = await setup({
      platform: { resolve: async () => ({ apiKey: "platform-key" }) },
      reply: () => new ProviderError("no prepaid credit left at the provider", false, 402),
    });
    if (platform) {
      await revokeCredential(f.db, f.owner.id, f.org.id, f.credential.id);
      await f.db.update(schema.agents).set({ credentialId: null }).where(eq(schema.agents.id, f.agent.id));
    }
    const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi",
    });
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, asked.id));
    const reported: unknown[] = [];
    await executeRun(f.jobDeps, run?.id as string, { finalAttempt: true, failed: (e) => reported.push(e) });
    await f.close();
    return reported.length;
  };
  expect(await seen(true)).toBe(1);
  expect(await seen(false)).toBe(0);
  f = await setup();
});

test("usage summary needs view_usage", async () => {
  f = await setup();
  await call(f);
  const member = await addMember(f.db, f.org.id, "member");
  await expect(usageSummary(f.db, member.id, f.org.id)).rejects.toThrow();
  const [row] = await usageSummary(f.db, f.owner.id, f.org.id);
  expect(row?.handle).toBe("dev");
  expect(row?.calls).toBe(1);
});

test("workspace-scoped keys: the credential's workspace id (and the platform's) reaches the provider", async () => {
  f = await setup({
    platform: envPlatformCredentials({ anthropic: { apiKey: "sk-platform-key", workspaceId: "wrkspc_platform" } }),
  });
  await rotateCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, f.credential.id, {
    apiKey: "sk-ant-test-key-1234",
    workspaceId: "wrkspc_01abc",
  });
  await call(f);
  expect(f.provider.calls[0]).toMatchObject({ apiKey: "sk-ant-test-key-1234", workspaceId: "wrkspc_01abc" });
  const [listed] = await listCredentials(f.db, f.owner.id, f.org.id);
  expect(listed?.workspaceIdHint).toBe("_01abc");
  expect(JSON.stringify(listed)).not.toContain("sk-ant");
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { credentialId: null });
  await revokeCredential(f.db, f.owner.id, f.org.id, f.credential.id); // no org key left → platform
  await call(f);
  expect(f.provider.calls[1]).toMatchObject({ apiKey: "sk-platform-key", workspaceId: "wrkspc_platform" });
  expect((await f.db.select().from(schema.usageRecords)).map((u) => u.orgId)).toEqual([f.org.id, f.org.id]);
  await expect(
    rotateCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, f.credential.id, {
      apiKey: "sk-ant-x-12345678",
      workspaceId: "bad id!",
    }),
  ).rejects.toThrow("workspaceId");
});

test("internal gateway.complete calls on custom endpoints get a stable prefix-scoped session, while tool checks, voice, server and catalog calls stay unscoped", async () => {
  f = await setup({ reply: () => ({ chunks: ["ok"] }) });
  const endpointKey = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "custom",
    label: "OpenCode Go",
    apiKey: "oc_sk_test-key-12345678",
    endpoint: {
      style: "openai",
      baseURL: "https://opencode.ai/zen/go/v1",
      models: [{ id: "deepseek-v4.1-flash", prices: endpointPricesFromUsd({ input: 0.2, output: 0.5 }) }],
    },
  });
  const model = customModelId(endpointKey.id, "deepseek-v4.1-flash");

  await f.gateway.complete({
    orgId: f.org.id,
    kind: "router",
    model,
    system: "You route messages to the right agent.",
    messages: [{ role: "user", content: "msg 1" }],
    maxTokens: 256,
  });
  await f.gateway.complete({
    orgId: f.org.id,
    kind: "router",
    model,
    system: "You route messages to the right agent.",
    messages: [{ role: "user", content: "msg 2" }],
    maxTokens: 256,
  });
  // Distinct prompt shapes under `kind: "summary"` (e.g. learning vs reflection) do not share a prefix session.
  await f.gateway.complete({
    orgId: f.org.id,
    kind: "summary",
    model,
    system: [{ text: "Extract durable team facts." }, { text: "Output JSON." }],
    messages: [{ role: "user", content: "turn A" }],
    maxTokens: 512,
  });
  await f.gateway.complete({
    orgId: f.org.id,
    kind: "summary",
    model,
    system: "Reflect on recent decisions.",
    messages: [{ role: "user", content: "turn B" }],
    maxTokens: 512,
  });

  // Another workspace with the same prompt gets its own session.
  const { organization: otherOrg } = await createOrganization(f.db, f.owner.id, { name: "Beta", context: "" });
  const otherKey = await createCredential(f.db, f.keyWrapper, f.owner.id, otherOrg.id, {
    provider: "custom",
    label: "OpenCode Go Beta",
    apiKey: "oc_sk_beta-key-12345678",
    endpoint: {
      style: "openai",
      baseURL: "https://opencode.ai/zen/go/v1",
      models: [{ id: "deepseek-v4.1-flash", prices: endpointPricesFromUsd({ input: 0.2, output: 0.5 }) }],
    },
  });
  await f.gateway.complete({
    orgId: otherOrg.id,
    kind: "router",
    model: customModelId(otherKey.id, "deepseek-v4.1-flash"),
    system: "You route messages to the right agent.",
    messages: [{ role: "user", content: "msg 1" }],
    maxTokens: 256,
  });

  // Endpoint connection checks (`tools`), voice replies (`kind: "voice"`), `server` endpoints, and catalog models keep `session` undefined unless explicitly supplied.
  await f.gateway.complete({
    orgId: f.org.id,
    kind: "summary",
    model,
    system: "You are checking that a connection works.",
    messages: [{ role: "user", content: "ping" }],
    tools: [{ name: "report_status", description: "ok", inputSchema: { type: "object", properties: {} } }],
    maxTokens: 128,
  });
  await f.gateway.complete({
    orgId: f.org.id,
    kind: "voice",
    model,
    system: "Speak concisely.",
    messages: [{ role: "user", content: "hello" }],
    maxTokens: 128,
  });
  await f.gateway.complete({
    orgId: f.org.id,
    kind: "router",
    model: "voice-fast",
    server: {
      endpoint: { style: "openai", baseURL: "https://voice.example/v1" },
      apiKey: "srv-key-12345678",
      model: "voice-fast",
      prices: endpointPricesFromUsd({ input: 0.1, output: 0.2 }),
    },
    system: "Who speaks next?",
    messages: [{ role: "user", content: "turn" }],
    maxTokens: 128,
  });
  await f.gateway.complete({
    orgId: f.org.id,
    kind: "router",
    model: "claude-sonnet-5-5",
    system: "You route messages to the right agent.",
    messages: [{ role: "user", content: "catalog call" }],
    maxTokens: 256,
  });
  await f.gateway.complete({
    orgId: f.org.id,
    kind: "router",
    model,
    system: "You route messages to the right agent.",
    messages: [{ role: "user", content: "explicit override" }],
    session: "explicit-session-id",
    maxTokens: 256,
  });

  const sessions = f.provider.calls.map((c) => c.session);
  const expectedRouter = orgCallSessionId(f.org.id, "router", "You route messages to the right agent.");
  const expectedLearn = orgCallSessionId(f.org.id, "summary", [
    { text: "Extract durable team facts." },
    { text: "Output JSON." },
  ]);
  const expectedReflect = orgCallSessionId(f.org.id, "summary", "Reflect on recent decisions.");
  const expectedOtherOrg = orgCallSessionId(otherOrg.id, "router", "You route messages to the right agent.");

  expect(expectedRouter).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(new Set([expectedRouter, expectedLearn, expectedReflect, expectedOtherOrg]).size).toBe(4);
  expect(sessions).toEqual([
    expectedRouter,
    expectedRouter,
    expectedLearn,
    expectedReflect,
    expectedOtherOrg,
    undefined,
    undefined,
    undefined,
    undefined,
    "explicit-session-id",
  ]);
});

// A made-up model the catalog lacks, at made-up prices the public lists agreed on (`model-feeds.ts`).
const OPUS_9 = { input: 3000, output: 15000, cacheRead: 300, cacheWrite: 3750 };
const learnOpus9 = () =>
  setLearnedModels({
    "claude-opus-9": { provider: "anthropic", label: "Claude Opus 9", prices: OPUS_9, serverSideFallback: false },
  });

/** A workspace with no key of its own, on the platform's, its agent on `model`. */
async function onPlatformKey(model: string, during = () => {}) {
  f = await setup({
    platform: { resolve: async () => ({ apiKey: "platform-key" }) },
    reply: () => {
      during();
      return { chunks: ["ok"], usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 10 } };
    },
  });
  await revokeCredential(f.db, f.owner.id, f.org.id, f.credential.id);
  await f.db.update(schema.agents).set({ credentialId: null, model }).where(eq(schema.agents.id, f.agent.id));
  return { orgId: f.org.id, model, credentialId: null };
}

test("a learned model runs on the platform key and records its exact cost with org and agent", async () => {
  learnOpus9();
  const agent = await onPlatformKey("claude-opus-9");
  expect(await f.gateway.hasModelCredential(agent)).toBe(true);
  const result = await call(f);
  expect(f.provider.calls[0]).toMatchObject({ apiKey: "platform-key", request: { model: "claude-opus-9" } });
  const expected = 1000 * OPUS_9.input + 100 * OPUS_9.output + 10 * OPUS_9.cacheRead;
  expect(result.costNanoUsd).toBe(expected);
  const [record] = await f.db.select().from(schema.usageRecords);
  expect(record).toMatchObject({
    orgId: f.org.id,
    agentId: f.agent.id,
    credentialId: null,
    model: "claude-opus-9",
    costNanoUsd: expected,
    costEstimated: false,
  });
});

test("a model the lists don't agree on is still refused on the platform key, and isn't retried", async () => {
  const agent = await onPlatformKey("claude-opus-10");
  expect(await f.gateway.hasModelCredential(agent)).toBe(false);
  const error = await call(f).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ProviderError);
  expect((error as ProviderError).retryable).toBe(false);
  expect(f.provider.calls).toHaveLength(0);
  expect(await f.db.select().from(schema.usageRecords)).toHaveLength(0);
});

/** The public lists as a fake fetch: both giving OPUS_9's prices (LiteLLM's `lite` where given), or neither answering. */
const lists = (up: boolean, lite = OPUS_9) =>
  (async (url: string) => {
    if (!up) throw new Error("unreachable");
    const usd = (nano: number) => nano / 1e9;
    return Response.json(
      url === MODELS_DEV_URL
        ? {
            anthropic: {
              models: {
                "claude-opus-9": {
                  name: "Claude Opus 9",
                  cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
                },
              },
            },
          }
        : {
            "claude-opus-9": {
              litellm_provider: "anthropic",
              mode: "chat",
              input_cost_per_token: usd(lite.input),
              output_cost_per_token: usd(lite.output),
              cache_read_input_token_cost: usd(lite.cacheRead),
              cache_creation_input_token_cost: usd(lite.cacheWrite),
            },
          },
    );
  }) as unknown as typeof fetch;

test("what two lists agree on is kept for every process: another one, or a restart, runs it at once at that price", async () => {
  const agent = await onPlatformKey("claude-opus-9");
  enableModelFeeds(lists(true));
  await refreshLearnedModels(f.db);
  expect((await f.db.select().from(schema.learnedModels)).map((r) => r.model)).toEqual(["claude-opus-9"]);
  // Another process: nothing in its memory, and no read of its own.
  clearLearnedModels();
  enableModelFeeds(lists(false));
  expect(await f.gateway.hasModelCredential(agent)).toBe(true);
  const result = await call(f);
  expect(f.provider.calls[0]?.apiKey).toBe("platform-key");
  expect(result.costNanoUsd).toBe(1000 * OPUS_9.input + 100 * OPUS_9.output + 10 * OPUS_9.cacheRead);
  expect((await f.db.select().from(schema.usageRecords))[0]?.costEstimated).toBe(false);
});

test("lists unreachable (an air-gapped server): a model no two lists priced is refused on the platform key at once", async () => {
  const agent = await onPlatformKey("claude-opus-9");
  enableModelFeeds(lists(false));
  await refreshLearnedModels(f.db);
  expect(await f.gateway.hasModelCredential(agent)).toBe(false);
  const error = await call(f).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ProviderError);
  expect((error as ProviderError).retryable).toBe(false);
  expect(f.provider.calls).toHaveLength(0);
});

test("a learned price a list later disputes is withdrawn: no new call takes it, a running one is priced at it", async () => {
  const expected = 1000 * OPUS_9.input + 100 * OPUS_9.output + 10 * OPUS_9.cacheRead;
  const agent = await onPlatformKey("claude-opus-9", () => setLearnedModels({}));
  enableModelFeeds(lists(true));
  await refreshLearnedModels(f.db);
  // Withdrawn while this call runs: its usage is still priced at the last agreed price, marked as no longer agreed.
  const running = await call(f);
  expect(running.costNanoUsd).toBe(expected);
  expect((await f.db.select().from(schema.usageRecords))[0]).toMatchObject({
    costNanoUsd: expected,
    costEstimated: true,
  });

  await refreshLearnedModels(f.db);
  expect(await f.gateway.hasModelCredential(agent)).toBe(true);
  // One list corrects the price; the other still gives the old one, so no two agree.
  const corrected = { ...OPUS_9, input: 5000 };
  enableModelFeeds(lists(true, corrected));
  await refreshLearnedModels(f.db);
  expect(await f.db.select().from(schema.learnedModels)).toEqual([]);
  expect(await f.gateway.hasModelCredential(agent)).toBe(false);
  const error = await call(f).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ProviderError);
  expect(f.provider.calls).toHaveLength(1);

  // A list that is down disputes nothing: the row agreed before stays.
  enableModelFeeds(lists(true));
  await refreshLearnedModels(f.db);
  enableModelFeeds((async (url: string) =>
    url === MODELS_DEV_URL ? new Response("down", { status: 503 }) : lists(true)(url)) as unknown as typeof fetch);
  await refreshLearnedModels(f.db);
  expect((await f.db.select().from(schema.learnedModels)).map((r) => r.model)).toEqual(["claude-opus-9"]);
  expect(await f.gateway.hasModelCredential(agent)).toBe(true);
});

test("a price another process withdrew is refused here at once, though this one still holds it in memory", async () => {
  const agent = await onPlatformKey("claude-opus-9");
  enableModelFeeds(lists(true));
  await refreshLearnedModels(f.db);
  expect(await f.gateway.hasModelCredential(agent)).toBe(true);
  // Another replica withdrew it: the row is gone (its cache entry cleared everywhere), this process never read since.
  await f.db.delete(schema.learnedModels);
  expect(modelInfo("claude-opus-9")?.learned).toBe(true);
  expect(await f.gateway.hasModelCredential(agent)).toBe(false);
  const error = await call(f).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ProviderError);
  expect(f.provider.calls).toHaveLength(0);
  expect(await f.db.select().from(schema.usageRecords)).toHaveLength(0);
});

test("a workspace's router model that another process learned is its router here before this one loaded anything", async () => {
  await onPlatformKey("claude-opus-9");
  enableModelFeeds(lists(true));
  await refreshLearnedModels(f.db);
  clearLearnedModels();
  enableModelFeeds(lists(false));
  await f.db
    .update(schema.organizationSettings)
    .set({ routerModel: "claude-opus-9" })
    .where(eq(schema.organizationSettings.orgId, f.org.id));
  expect(await smallModelFor(f, f.org.id)).toBe("claude-opus-9");
});
