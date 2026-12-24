import { expect, test } from "bun:test";
import {
  estimatedModelInfo,
  isKnownModel,
  listProviderModels,
  MODEL_CATALOG,
  modelInfo,
  parseProviderModels,
  setEstimatedModels,
} from "../src";

test("OpenAI's list keeps its chat models: no audio, image, embedding, old or pro lines, a dated copy of a listed id goes", () => {
  const ids = parseProviderModels("openai", {
    data: [
      { id: "gpt-7-nova" },
      { id: "gpt-7-nova-2027-01-05" },
      { id: "gpt-7-nova-pro" },
      { id: "gpt-7-nova-realtime" },
      { id: "gpt-image-3" },
      { id: "text-embedding-3-large" },
      { id: "gpt-4.1" },
      { id: "gpt-4o-mini" },
      { id: "gpt-5.1-codex" },
      { id: "o3" },
      { id: "o4-mini" },
      { id: "o5-mini" },
      { id: "gpt-7-nova" },
    ],
  }).map((m) => m.id);
  expect(ids).toEqual(["gpt-7-nova", "o5-mini"]);
});

test("Anthropic's and Gemini's lists give names and limits; non-chat models, the catalog's older lines and dated catalog rows go", () => {
  expect(
    parseProviderModels("anthropic", {
      data: [
        { id: "claude-zephyr-6", display_name: "Claude Zephyr 6", max_input_tokens: 500_000, max_tokens: 64_000 },
        { id: "claude-3-haiku-20240307" },
        { id: "claude-opus-4-20250514" },
        { id: "claude-opus-4-1-20250805" },
        { id: "claude-sonnet-4-5-20250929" },
        { id: "claude-haiku-4-5-20251001" },
        { id: "claude-opus-5-5-20261101" },
      ],
    }),
  ).toEqual([{ id: "claude-zephyr-6", label: "Claude Zephyr 6", contextWindow: 500_000, maxOutputTokens: 64_000 }]);
  expect(
    parseProviderModels("gemini", {
      models: [
        {
          name: "models/gemini-5-krypton",
          displayName: "Gemini 5 Krypton",
          inputTokenLimit: 1_048_576,
          outputTokenLimit: 65_536,
          supportedGenerationMethods: ["generateContent", "countTokens"],
        },
        { name: "models/gemini-embedding-2", supportedGenerationMethods: ["embedContent"] },
        { name: "models/gemini-5-xenon-tts", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-1.5-pro", supportedGenerationMethods: ["generateContent"] },
      ],
    }),
  ).toEqual([{ id: "gemini-5-krypton", label: "Gemini 5 Krypton", contextWindow: 1_048_576, maxOutputTokens: 65_536 }]);
});

test("Z.ai's list keeps its GLM chat models: no vision, OCR, image, speech or older lines", async () => {
  const asked: string[] = [];
  const http = (async (url: string) => {
    asked.push(url);
    return Response.json({
      data: [
        { id: "glm-5.4" },
        { id: "glm-5.3" },
        { id: "glm-5.3-flashx" },
        { id: "glm-5v" },
        { id: "glm-4.5v" },
        { id: "glm-ocr" },
        { id: "glm-image" },
        { id: "glm-asr-2512" },
        { id: "glm-4.6" },
        { id: "cogvideox-3" },
      ],
    });
  }) as unknown as typeof fetch;
  expect((await listProviderModels("zai", { apiKey: "fake-zai-key-0000" }, http)).map((m) => m.id)).toEqual([
    "glm-5.4",
    "glm-5.3",
    "glm-5.3-flashx",
  ]);
  expect(asked).toEqual(["https://api.z.ai/api/paas/v4/models"]);
});

test("MiniMax's list keeps its own M models: no older line and no other maker's model it serves", () => {
  expect(
    parseProviderModels("minimax", {
      object: "list",
      data: [
        { id: "MiniMax-M9", object: "model", created: 1_800_000_000, owned_by: "minimax" },
        { id: "MiniMax-M3", object: "model", owned_by: "minimax" },
        { id: "MiniMax-M2.5", object: "model", owned_by: "minimax" },
        { id: "DeepSeek-Flash", object: "model", owned_by: "minimax" },
        { id: "speech-9-hd", object: "model", owned_by: "minimax" },
      ],
    }).map((m) => m.id),
  ).toEqual(["MiniMax-M9", "MiniMax-M3"]);
  // A new MiniMax model is priced at the line's dearest catalog rates until its row lands.
  const dearest = Math.max(
    ...Object.values(MODEL_CATALOG)
      .filter((m) => m.provider === "minimax")
      .map((m) => m.prices.output),
  );
  expect(estimatedModelInfo("minimax", { id: "MiniMax-M9" })).toMatchObject({
    provider: "minimax",
    estimated: true,
    contextWindow: 200_000,
  });
  expect(estimatedModelInfo("minimax", { id: "MiniMax-M9" })?.prices.output).toBe(dearest);
});

test("a key's list is asked with that key, as its provider wants it sent", async () => {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const http = (async (url: string, init: RequestInit) => {
    asked.push({ url, headers: init.headers as Record<string, string> });
    return Response.json({ data: [{ id: "claude-zephyr-6" }] });
  }) as unknown as typeof fetch;
  expect(
    await listProviderModels("anthropic", { apiKey: "sk-ant-fake-key", workspaceId: "wrkspc_fake" }, http),
  ).toEqual([{ id: "claude-zephyr-6" }]);
  expect(asked[0]?.url).toStartWith("https://api.anthropic.com/v1/models");
  expect(asked[0]?.headers).toMatchObject({ "x-api-key": "sk-ant-fake-key", "anthropic-workspace-id": "wrkspc_fake" });
  await listProviderModels("minimax", { apiKey: "sk-fake-minimax-key" }, http);
  expect(asked[1]).toEqual({
    url: "https://api.minimax.io/v1/models",
    headers: { authorization: "Bearer sk-fake-minimax-key", accept: "application/json" },
  });
  const failing = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
  await expect(listProviderModels("openai", { apiKey: "sk-fake-key" }, failing)).rejects.toThrow("401");
});

test("an estimated model costs its family's dearest catalog rates, else its provider's, and is never a known model", () => {
  const prices = (id: string) => MODEL_CATALOG[id]?.prices;
  // A newer model of a family, dated or not, is never priced below the family's newest row.
  expect(estimatedModelInfo("anthropic", { id: "claude-opus-6" })?.prices).toEqual(prices("claude-opus-5-5"));
  expect(estimatedModelInfo("anthropic", { id: "claude-sonnet-6-20270105" })?.prices).toEqual(
    prices("claude-sonnet-5-5"),
  );
  expect(estimatedModelInfo("anthropic", { id: "claude-fable-6" })?.prices).toEqual(prices("claude-fable-5-1"));
  expect(estimatedModelInfo("anthropic", { id: "claude-haiku-6" })).toMatchObject({
    prices: prices("claude-haiku-5-5"),
    longContext: MODEL_CATALOG["claude-haiku-5-5"]?.longContext,
  });
  expect(estimatedModelInfo("openai", { id: "gpt-7-sol" })).toMatchObject({
    prices: { input: 2000, output: 10000, cacheRead: 200, cacheWrite: 2500 },
    longContext: {
      aboveInputTokens: 272_000,
      prices: { input: 4000, output: 15000, cacheRead: 400, cacheWrite: 5000 },
    },
  });
  // A family priced by its tier: the tier's dearest rates.
  const small = Object.values(MODEL_CATALOG).filter((m) => m.provider === "openai" && m.tier === "small");
  expect(estimatedModelInfo("openai", { id: "gpt-7-mini" })?.prices.output).toBe(
    Math.max(...small.map((m) => m.prices.output)),
  );
  // A family the catalog doesn't know: the provider's dearest rates.
  const openai = Object.values(MODEL_CATALOG).filter((m) => m.provider === "openai");
  const info = estimatedModelInfo("openai", { id: "gpt-7-nova" });
  expect(info).toMatchObject({ provider: "openai", label: "gpt-7-nova", estimated: true, structuredOutput: false });
  expect(info?.prices.output).toBe(Math.max(...openai.map((m) => m.prices.output)));
  expect(info?.longContext?.prices.output).toBe(Math.max(...openai.map((m) => m.longContext?.prices.output ?? 0)));
  expect(info?.contextWindow).toBe(200_000);
  expect(estimatedModelInfo("anthropic", { id: "claude-zephyr-6" })?.prices).toEqual(prices("claude-fable-5-1"));
  // Nothing to price by: no estimate, never a free model.
  expect(estimatedModelInfo("custom", { id: "anything" })).toBeNull();

  if (!info) throw new Error("estimated");
  setEstimatedModels("org-estimated", { "gpt-7-nova": info, "gpt-6.2-sol": info });
  // Priced through `modelInfo`, but no catalog id is ever shadowed and no estimated one counts as known.
  expect(modelInfo("gpt-7-nova")?.estimated).toBe(true);
  expect(modelInfo("gpt-6.2-sol")?.estimated).toBeUndefined();
  expect(isKnownModel("gpt-7-nova")).toBe(false);
  setEstimatedModels("org-estimated", {});
});

test("Anthropic's capabilities give an estimate its efforts, thinking that turns off and its line's prices", () => {
  const [listed] = parseProviderModels("anthropic", {
    data: [
      {
        id: "claude-zephyr-9",
        display_name: "Claude Zephyr 9",
        line: "opus",
        capabilities: {
          effort: {
            supported: true,
            low: { supported: true },
            medium: { supported: true },
            high: { supported: true },
            xhigh: null,
            max: { supported: true },
          },
          thinking: { supported: true, types: { disabled: { supported: true }, adaptive: { supported: true } } },
          structured_outputs: { supported: false },
        },
      },
    ],
  });
  expect(listed).toEqual({
    id: "claude-zephyr-9",
    label: "Claude Zephyr 9",
    efforts: ["low", "medium", "high", "max"],
    leastThinking: "off",
    structuredOutput: false,
    line: "opus",
  });
  const info = estimatedModelInfo("anthropic", listed as NonNullable<typeof listed>);
  expect(info).toMatchObject({ efforts: ["low", "medium", "high", "max"], leastThinking: "off", estimated: true });
  // Priced by its line (Opus), not by the words of an id no family has.
  expect(info?.prices).toEqual(estimatedModelInfo("anthropic", { id: "claude-opus-99" })?.prices as never);
});

test("a list without capabilities (another provider, an older answer) assumes nothing", () => {
  expect(
    parseProviderModels("anthropic", {
      data: [{ id: "claude-zephyr-9", capabilities: { effort: { supported: false, high: { supported: true } } } }],
    }),
  ).toEqual([{ id: "claude-zephyr-9" }]);
  expect(estimatedModelInfo("anthropic", { id: "claude-zephyr-9" })?.efforts).toBeUndefined();
});
