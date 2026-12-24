import { afterEach, expect, test } from "bun:test";
import {
  agreedPrice,
  clearLearnedModels,
  costNanoUsd,
  disputedModels,
  enableModelFeeds,
  familyPriceRow,
  isKnownModel,
  LITELLM_PRICES_URL,
  learnedModels,
  listedModels,
  MODEL_CATALOG,
  MODELS_DEV_URL,
  type ModelInfo,
  modelInfo,
  newestClaudeModels,
  openRouterFeed,
  parseLiteLLM,
  parseModelsDev,
  readModelFeeds,
  setLearnedModels,
  type TokenPrices,
} from "../src";

afterEach(() => {
  enableModelFeeds(null);
  clearLearnedModels();
});

// Made-up models and prices: `claude-opus-9` is newer than the catalog's Opus rows, so only two lists can price it.
const OPUS_9 = { input: 3000, output: 15000, cacheRead: 300, cacheWrite: 3750 };

const modelsDev = (
  id: string,
  usdPerMillion: { input: number; output: number; cache_read: number; cache_write: number },
  extra = {},
) => ({
  anthropic: {
    models: {
      [id]: {
        id,
        name: "Claude Opus 9",
        cost: usdPerMillion,
        limit: { context: 400_000, output: 64_000 },
        reasoning: true,
        reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "xhigh", "max"] }],
        ...extra,
      },
    },
  },
});

const litellm = (key: string, usdPerToken: TokenPrices, extra = {}) => ({
  [key]: {
    litellm_provider: "anthropic",
    mode: "chat",
    input_cost_per_token: usdPerToken.input,
    output_cost_per_token: usdPerToken.output,
    cache_read_input_token_cost: usdPerToken.cacheRead,
    cache_creation_input_token_cost: usdPerToken.cacheWrite,
    max_input_tokens: 500_000,
    max_output_tokens: 32_000,
    ...extra,
  },
});

const perToken = (p: TokenPrices): TokenPrices => ({
  input: p.input / 1e9,
  output: p.output / 1e9,
  cacheRead: p.cacheRead / 1e9,
  cacheWrite: p.cacheWrite / 1e9,
});
const perMillion = (p: TokenPrices) => ({
  input: p.input / 1000,
  output: p.output / 1000,
  cache_read: p.cacheRead / 1000,
  cache_write: p.cacheWrite / 1000,
});

test("both lists parse to exact nano-USD prices under the provider's own ids", () => {
  const dev = parseModelsDev(modelsDev("claude-opus-9", perMillion(OPUS_9)));
  const lite = parseLiteLLM(litellm("claude-opus-9", perToken(OPUS_9)));
  expect(dev.get("claude-opus-9")).toEqual({
    prices: OPUS_9,
    label: "Claude Opus 9",
    contextWindow: 400_000,
    maxOutputTokens: 64_000,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    reasoning: true,
  });
  expect(lite.get("claude-opus-9")?.prices).toEqual(OPUS_9);
  // A provider prefix goes; another cloud's copy, a dated snapshot, an older line or a non-chat row doesn't count.
  const more = parseLiteLLM({
    ...litellm("anthropic/claude-opus-10", perToken(OPUS_9)),
    ...litellm("bedrock/anthropic.claude-opus-9", perToken(OPUS_9)),
    ...litellm("claude-opus-9-20270101", perToken(OPUS_9)),
    ...litellm("claude-3-haiku-20240307", perToken(OPUS_9)),
    ...litellm("claude-opus-embed", perToken(OPUS_9), { mode: "embedding" }),
  });
  expect([...more.keys()]).toEqual(["claude-opus-10"]);
});

test("a price between two nano-USD is rounded to the nearer, in both lists alike, never read as missing", () => {
  // US$ 0.0375 a million tokens is 37.5 nano-USD a token.
  const read = { ...OPUS_9, cacheRead: 37.5 };
  const feeds = [
    parseModelsDev(modelsDev("claude-opus-9", perMillion(read))),
    parseLiteLLM(litellm("claude-opus-9", perToken(read))),
  ];
  expect(feeds.map((f) => f.get("claude-opus-9")?.prices.cacheRead)).toEqual([38, 38]);
  expect(agreedPrice("claude-opus-9", feeds)).toEqual({ ...OPUS_9, cacheRead: 38 });
  // A price given but not a sane number leaves the model unpriced by that list.
  expect(parseModelsDev(modelsDev("claude-opus-9", { ...perMillion(OPUS_9), cache_write: "1.25" as never })).size).toBe(
    0,
  );
});

test("a cache write no list gives is never input's where the maker charges writes apart: the model stays unpriced", () => {
  const { cache_write: _, ...noWrite } = perMillion(OPUS_9);
  const lite = litellm("claude-opus-9", perToken(OPUS_9));
  delete (lite["claude-opus-9"] as Record<string, unknown>).cache_creation_input_token_cost;
  const feeds = [parseModelsDev(modelsDev("claude-opus-9", noWrite as never)), parseLiteLLM(lite)];
  expect(feeds.map((f) => f.size)).toEqual([0, 0]);
  expect(learnedModels(feeds)).toEqual({});
  // OpenRouter's parse reads a missing write as input's: that counts as none for such a maker.
  const openrouter = openRouterFeed([
    [
      "anthropic/claude-opus-9",
      {
        provider: "openrouter",
        label: "Claude Opus 9",
        prices: { ...OPUS_9, cacheWrite: OPUS_9.input },
        serverSideFallback: false,
      },
    ],
  ]);
  expect(openrouter.size).toBe(0);
  // A maker whose catalog rows all charge writes at input's rate: a missing write is input's, as there.
  const gemini = parseLiteLLM({
    "gemini-zephyr-9-pro": {
      litellm_provider: "gemini",
      mode: "chat",
      input_cost_per_token: 2e-6,
      output_cost_per_token: 1.2e-5,
      cache_read_input_token_cost: 2e-7,
    },
  });
  expect(gemini.get("gemini-zephyr-9-pro")?.prices).toEqual({
    input: 2000,
    output: 12000,
    cacheRead: 200,
    cacheWrite: 2000,
  });
});

test("two lists that give the same four prices agree; the learned row runs on the platform key at them", () => {
  const feeds = [
    parseModelsDev(modelsDev("claude-opus-9", perMillion(OPUS_9))),
    parseLiteLLM(litellm("claude-opus-9", perToken(OPUS_9))),
  ];
  expect(agreedPrice("claude-opus-9", feeds)).toEqual(OPUS_9);
  const learned = learnedModels(feeds)["claude-opus-9"];
  expect(learned).toMatchObject({
    provider: "anthropic",
    label: "Claude Opus 9",
    prices: OPUS_9,
    contextWindow: 400_000,
    maxOutputTokens: 32_000,
    learned: true,
  });

  expect(isKnownModel("claude-opus-9")).toBe(false);
  setLearnedModels(learnedModels(feeds));
  expect(isKnownModel("claude-opus-9")).toBe(true);
  expect(modelInfo("claude-opus-9")?.estimated).toBeUndefined();
  expect(listedModels().some(([id]) => id === "claude-opus-9")).toBe(true);
  const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 10, cacheWriteTokens: 20 };
  expect(costNanoUsd("claude-opus-9", usage)).toBe(1000 * 3000 + 100 * 15000 + 10 * 300 + 20 * 3750);
});

test("lists that differ in any one price don't agree", () => {
  const feeds = [
    parseModelsDev(modelsDev("claude-opus-9", perMillion(OPUS_9))),
    parseLiteLLM(litellm("claude-opus-9", perToken({ ...OPUS_9, cacheRead: 250 }))),
  ];
  expect(agreedPrice("claude-opus-9", feeds)).toBeNull();
  expect(learnedModels(feeds)).toEqual({});
});

test("one list at its family's newest catalog row's prices is no agreement: the row never counts", () => {
  const family = familyPriceRow("claude-opus-9-1");
  const prices = MODEL_CATALOG[family ?? ""]?.prices as TokenPrices;
  expect(family).not.toBeNull();
  // A list that copied the previous model's price, as a new model's first entry often is.
  const copied = [parseLiteLLM(litellm("claude-opus-9-1", perToken(prices)))];
  expect(agreedPrice("claude-opus-9-1", copied)).toBeNull();
  expect(learnedModels(copied)).toEqual({});
  const both = [...copied, parseModelsDev(modelsDev("claude-opus-9-1", perMillion(prices)))];
  expect(agreedPrice("claude-opus-9-1", both)).toEqual(prices);
});

test("OpenRouter's dotted Claude ids count as the same model", () => {
  const openrouter: [string, ModelInfo][] = [
    [
      "anthropic/claude-opus-9.1",
      { provider: "openrouter", label: "Claude Opus 9.1", prices: OPUS_9, serverSideFallback: false },
    ],
    [
      "~anthropic/claude-opus-latest",
      { provider: "openrouter", label: "Latest", prices: OPUS_9, serverSideFallback: false },
    ],
  ];
  const feed = openRouterFeed(openrouter);
  expect([...feed.keys()]).toEqual(["claude-opus-9-1"]);
  expect(
    agreedPrice("claude-opus-9-1", [feed, parseModelsDev(modelsDev("claude-opus-9-1", perMillion(OPUS_9)))]),
  ).toEqual(OPUS_9);
});

test("a list that prices by prompt length or another cache rate never agrees", () => {
  const long = [
    parseModelsDev(modelsDev("claude-opus-9", perMillion(OPUS_9))),
    parseLiteLLM(litellm("claude-opus-9", perToken(OPUS_9), { input_cost_per_token_above_200k_tokens: 6e-6 })),
  ];
  expect(agreedPrice("claude-opus-9", long)).toBeNull();
  const hour = [
    parseModelsDev(modelsDev("claude-opus-9", perMillion(OPUS_9))),
    parseLiteLLM(litellm("claude-opus-9", perToken(OPUS_9), { cache_creation_input_token_cost_above_1hr: 5e-6 })),
  ];
  expect(agreedPrice("claude-opus-9", hour)).toBeNull();
  // At 2× input, a 1-hour write is what `tokensCost` charges: still agreed.
  const twice = [
    parseModelsDev(modelsDev("claude-opus-9", perMillion(OPUS_9))),
    parseLiteLLM(litellm("claude-opus-9", perToken(OPUS_9), { cache_creation_input_token_cost_above_1hr: 6e-6 })),
  ];
  expect(agreedPrice("claude-opus-9", twice)).toEqual(OPUS_9);
  const tiers = parseModelsDev(
    modelsDev("claude-opus-9", { ...perMillion(OPUS_9), context_over_200k: { input: 6 } } as never),
  );
  expect(agreedPrice("claude-opus-9", [tiers, parseLiteLLM(litellm("claude-opus-9", perToken(OPUS_9)))])).toBeNull();
});

test("a learned row never picks itself and never shadows the catalog", () => {
  const catalogId = Object.keys(MODEL_CATALOG)[0] as string;
  const before = MODEL_CATALOG[catalogId];
  setLearnedModels({
    "claude-opus-9": {
      provider: "anthropic",
      label: "Claude Opus 9",
      prices: OPUS_9,
      tier: "large",
      recommended: true,
      router: true,
      cheap: true,
      serverSideFallback: true,
    },
    [catalogId]: { provider: "anthropic", label: "Wrong", prices: OPUS_9, serverSideFallback: false },
  });
  const info = modelInfo("claude-opus-9");
  expect(info).toMatchObject({ learned: true, serverSideFallback: false });
  for (const k of ["tier", "recommended", "router", "cheap"] as const) expect(info?.[k]).toBeUndefined();
  expect(modelInfo(catalogId)).toBe(before);
});

test("reads go only to the two lists; one down leaves its models unagreed", async () => {
  const asked: string[] = [];
  enableModelFeeds((async (input: string) => {
    asked.push(input);
    if (input === MODELS_DEV_URL) throw new Error("down");
    return Response.json(litellm("claude-opus-9", perToken(OPUS_9)));
  }) as unknown as typeof fetch);
  expect(await readModelFeeds()).toEqual({});
  expect(asked.sort()).toEqual([LITELLM_PRICES_URL, MODELS_DEV_URL].sort());
});

test("both lists agree through a read; both down: nothing throws and nothing is read", async () => {
  enableModelFeeds((async (input: string) =>
    Response.json(
      input === MODELS_DEV_URL
        ? modelsDev("claude-opus-9", perMillion(OPUS_9))
        : litellm("claude-opus-9", perToken(OPUS_9)),
    )) as unknown as typeof fetch);
  expect((await readModelFeeds())?.["claude-opus-9"]?.prices).toEqual(OPUS_9);
  enableModelFeeds((async () => new Response("nope", { status: 503 })) as unknown as typeof fetch);
  expect(await readModelFeeds()).toBeNull();
});

test("MODEL_FEEDS=off: no read", async () => {
  let asked = 0;
  enableModelFeeds((async () => {
    asked++;
    return new Response("{}");
  }) as unknown as typeof fetch);
  enableModelFeeds(null);
  expect(await readModelFeeds()).toBeNull();
  expect(asked).toBe(0);
});

test("an older line than its family's newest row and a moving -latest alias are never learned", () => {
  const family = familyPriceRow("claude-opus-1-1") ?? "";
  const prices = MODEL_CATALOG[family]?.prices as TokenPrices;
  const ids = ["claude-opus-1-1", "claude-opus-latest", "claude-opus-99"];
  const feeds = [
    parseLiteLLM(Object.assign({}, ...ids.map((id) => litellm(id, perToken(prices))))),
    parseModelsDev({
      anthropic: { models: Object.fromEntries(ids.map((id) => [id, { id, cost: perMillion(prices) }])) },
    }),
  ];
  expect(Object.keys(learnedModels(feeds))).toEqual(["claude-opus-99"]);
});

test("a learned Claude model is each family's newest at once, for Claude Code's choices", () => {
  const before = newestClaudeModels().get("opus");
  setLearnedModels({
    "claude-opus-9": { provider: "anthropic", label: "Claude Opus 9", prices: OPUS_9, serverSideFallback: false },
  });
  expect(before).not.toBe("claude-opus-9");
  expect(newestClaudeModels().get("opus")).toBe("claude-opus-9");
  clearLearnedModels();
  expect(newestClaudeModels().get("opus")).toBe(before);
});

test("a kept price is disputed once a list gives another and no two agree; a list down or silent disputes nothing", () => {
  const corrected = { ...OPUS_9, input: 5000 };
  const dev = parseModelsDev(modelsDev("claude-opus-9", perMillion(OPUS_9)));
  const kept = { "claude-opus-9": OPUS_9 };
  expect(disputedModels([dev, parseLiteLLM(litellm("claude-opus-9", perToken(OPUS_9)))], kept)).toEqual([]);
  expect(disputedModels([dev, parseLiteLLM(litellm("claude-opus-9", perToken(corrected)))], kept)).toEqual([
    "claude-opus-9",
  ]);
  expect(disputedModels([dev, parseLiteLLM(null)], kept)).toEqual([]);
  // Both moved to a new price: replaced by the agreement, and disputed until then.
  const both = [
    parseModelsDev(modelsDev("claude-opus-9", perMillion(corrected))),
    parseLiteLLM(litellm("claude-opus-9", perToken(corrected))),
  ];
  expect(disputedModels(both, kept)).toEqual(["claude-opus-9"]);
  expect(learnedModels(both)["claude-opus-9"]?.prices).toEqual(corrected);
});

test("a learned row left out is withdrawn: off every list and the platform key, yet it prices a call already running", () => {
  const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const opus9 = {
    provider: "anthropic" as const,
    label: "Claude Opus 9",
    prices: OPUS_9,
    serverSideFallback: false,
  };
  setLearnedModels({ "claude-opus-9": opus9 });
  expect(isKnownModel("claude-opus-9")).toBe(true);
  setLearnedModels({});
  expect(isKnownModel("claude-opus-9")).toBe(false);
  expect(modelInfo("claude-opus-9")).toMatchObject({ estimated: true, prices: OPUS_9 });
  expect(modelInfo("claude-opus-9")?.learned).toBeUndefined();
  expect(listedModels().some(([id]) => id === "claude-opus-9")).toBe(false);
  expect(costNanoUsd("claude-opus-9", usage)).toBe(1000 * OPUS_9.input + 100 * OPUS_9.output);
  setLearnedModels({ "claude-opus-9": opus9 });
  expect(modelInfo("claude-opus-9")).toMatchObject({ learned: true });
});

test("a model only verified organizations may call, or a Claude family with no catalog row, is never learned", () => {
  const ids = ["claude-mythos-9", "claude-zephyr-9", "claude-opus-9-restricted", "claude-opus-9"];
  const feeds = [
    parseLiteLLM(Object.assign({}, ...ids.map((id) => litellm(id, perToken(OPUS_9))))),
    parseModelsDev({
      anthropic: { models: Object.fromEntries(ids.map((id) => [id, { id, cost: perMillion(OPUS_9) }])) },
    }),
  ];
  expect(Object.keys(learnedModels(feeds))).toEqual(["claude-opus-9"]);
  // One learned before is withdrawn at the next read, whatever the lists say.
  expect(disputedModels(feeds, { "claude-mythos-9": OPUS_9, "claude-opus-9": OPUS_9 })).toEqual(["claude-mythos-9"]);
});

test("a price that changes with a date, the hour or anything but one flat number never agrees", () => {
  const dev = parseModelsDev(modelsDev("claude-opus-9", perMillion(OPUS_9)));
  const timed = (extra: Record<string, unknown>) => [
    dev,
    parseLiteLLM(litellm("claude-opus-9", perToken(OPUS_9), extra)),
  ];
  const later = { effective_at: "2027-01-01T00:00:00Z", input_cost_per_token: 6e-6 };
  expect(agreedPrice("claude-opus-9", timed({ scheduled_pricing: [later] }))).toBeNull();
  const night = { hours_utc: "16:00-00:00", input_cost_per_token: 1.5e-6 };
  expect(agreedPrice("claude-opus-9", timed({ off_peak_pricing: night }))).toBeNull();
  expect(agreedPrice("claude-opus-9", timed({}))).toEqual(OPUS_9);
  // models.dev: a cost key we can't hold as one row's price (an unknown one, a reasoning price above output's).
  const lite = parseLiteLLM(litellm("claude-opus-9", perToken(OPUS_9)));
  for (const extra of [{ off_peak: { input: 1.5 } }, { reasoning: 30 }]) {
    const odd = parseModelsDev(modelsDev("claude-opus-9", { ...perMillion(OPUS_9), ...extra } as never));
    expect(agreedPrice("claude-opus-9", [odd, lite])).toBeNull();
  }
  const sameReasoning = { ...perMillion(OPUS_9), reasoning: OPUS_9.output / 1000 };
  expect(
    agreedPrice("claude-opus-9", [parseModelsDev(modelsDev("claude-opus-9", sameReasoning as never)), lite]),
  ).toEqual(OPUS_9);
  // OpenRouter: a row whose parse folded hours or days in (`variablePrices`).
  const openrouter = (variable: boolean) =>
    openRouterFeed([
      [
        "anthropic/claude-opus-9",
        {
          provider: "openrouter",
          label: "Claude Opus 9",
          prices: OPUS_9,
          serverSideFallback: false,
          ...(variable ? { variablePrices: true as const } : {}),
        },
      ],
    ]);
  expect(agreedPrice("claude-opus-9", [openrouter(true), lite])).toBeNull();
  expect(agreedPrice("claude-opus-9", [openrouter(false), lite])).toEqual(OPUS_9);
});
