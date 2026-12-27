import { afterEach, describe, expect, test } from "bun:test";
import {
  agentOutputTokens,
  boundedFetch,
  costNanoUsd,
  createCustomProvider,
  createModelProviders,
  customModelId,
  customModelOf,
  endpointModelId,
  endpointOutputLimit,
  estimateTokens,
  isOpenRouterModel,
  listEndpointModels,
  maxCostNanoUsd,
  modelInfo,
  modelProvider,
  outputTokensWithin,
  ProviderError,
  parseCustomModel,
  parseEndpointModels,
  providerCause,
  setCustomModels,
} from "../src";
import { scripted, sse } from "./scripted";

const CRED = "0b9c8a52-4c1f-4f7e-9a11-7d0f2b6c3e10";
const ORG = "org-a";
const id = customModelId(CRED, "meta-llama/llama-4:70b");

afterEach(() => setCustomModels(ORG, {}));

const unpriced = {
  provider: "custom" as const,
  label: "llama",
  prices: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  serverSideFallback: false,
  unpriced: true as const,
};

describe("ids and the registry", () => {
  test("the endpoint model picked when none is named: the best last test, the admin's order among equals", () => {
    const pick = (models: { id: string; check?: "ok" | "no_tools" | "failed" }[]) => endpointModelId(CRED, models);
    expect(pick([])).toBeNull();
    expect(pick([{ id: "a" }, { id: "b" }])).toBe(customModelId(CRED, "a"));
    expect(
      pick([
        { id: "a", check: "no_tools" },
        { id: "b", check: "ok" },
        { id: "c", check: "ok" },
      ]),
    ).toBe(customModelId(CRED, "b"));
    expect(pick([{ id: "a", check: "failed" }, { id: "b" }])).toBe(customModelId(CRED, "b"));
    expect(
      pick([
        { id: "a", check: "failed" },
        { id: "b", check: "no_tools" },
      ]),
    ).toBe(customModelId(CRED, "b"));
    expect(pick([{ id: "a", check: "failed" }])).toBe(customModelId(CRED, "a"));
  });

  test("a custom id keeps its credential and the endpoint's own id, slashes and colons included", () => {
    expect(parseCustomModel(id)).toEqual({ credentialId: CRED, model: "meta-llama/llama-4:70b" });
    expect(parseCustomModel("claude-sonnet-5-5")).toBeNull();
    expect(modelProvider(id)).toBe("custom");
    expect(isOpenRouterModel(id)).toBe(false);
    expect(isOpenRouterModel("~z-ai/glm-latest")).toBe(true);
  });

  test("an organization's models are its own; an unpriced one costs 0 and never limits the output by money", () => {
    setCustomModels(ORG, { [id]: unpriced });
    expect(customModelOf(ORG, id)?.label).toBe("llama");
    expect(customModelOf("org-b", id)).toBeUndefined();
    expect(modelInfo(id)?.unpriced).toBe(true);
    const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(costNanoUsd(id, usage)).toBe(0);
    expect(maxCostNanoUsd(id, 1000, 4000)).toBe(0);
    expect(outputTokensWithin(id, 1000, 1)).toBe(Number.POSITIVE_INFINITY);
    expect(outputTokensWithin(id, 1000, 0)).toBe(0);
    setCustomModels(ORG, {});
    expect(customModelOf(ORG, id)).toBeUndefined();
    // A call that started before the model was removed still settles its cost.
    expect(costNanoUsd(id, usage)).toBe(0);
  });

  test("the server registers one custom adapter", () => {
    expect(createModelProviders().custom?.id).toBe("custom");
  });
});

describe("model lists", () => {
  test("Go's nested limits belong to its id, with only recognized efforts and the advertised replay field", () => {
    const raw = {
      id: "deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash 1214",
      limit: { context: 1_000_000, output: 384_000 },
      capabilities: { reasoning: { supported: true, effort: ["max", "unknown", "low", "high", "high"] } },
      api: { "chat-completions": { compatibility: { reasoning_field: "reasoning_content" } } },
      prices: { input: 1 },
    };
    const body = { data: [raw] };
    expect(parseEndpointModels(body)).toEqual([
      {
        id: raw.id,
        label: raw.name,
        contextWindow: 1_000_000,
        maxOutputTokens: 384_000,
        efforts: ["low", "high", "max"],
        reasoningContent: true,
      },
    ]);
    expect(endpointOutputLimit(body, raw.id)).toBe(384_000);
  });

  test("unsafe or unknown metadata is ignored and a tiny local model has room left for input", () => {
    const models = parseEndpointModels({
      data: [
        { id: "bad", limit: { context: 20_000_000, output: -1 }, context_length: 1.5, reasoning_efforts: ["invented"] },
        {
          id: "local",
          max_model_len: 8192,
          max_output_tokens: 32_000,
          capabilities: { reasoning: { supported: false } },
        },
        { id: "messages", max_input_tokens: 128_000, max_tokens: 4096, reasoning: { supported_efforts: ["high"] } },
        { id: "fixed", capabilities: { reasoning: { supported: true, effort: [] } } },
      ],
    });
    expect(models).toEqual([
      { id: "bad" },
      { id: "local", contextWindow: 8192, maxOutputTokens: 8192, efforts: [] },
      { id: "messages", contextWindow: 128_000, maxOutputTokens: 4096, efforts: ["high"] },
      { id: "fixed", efforts: [] },
    ]);
    const local = customModelId(CRED, "local");
    setCustomModels(ORG, { [local]: { ...unpriced, ...models[1] } });
    expect(agentOutputTokens(local)).toBe(2048);
  });

  test("OpenAI's and Anthropic's shape, Ollama's own, junk and repeats dropped", () => {
    expect(
      parseEndpointModels({
        data: [{ id: "gpt-x" }, { id: "claude-y", display_name: "Claude Y" }, { id: "bad id" }, { id: "gpt-x" }, 3],
      }),
    ).toEqual([{ id: "gpt-x" }, { id: "claude-y", label: "Claude Y" }]);
    expect(parseEndpointModels({ models: [{ name: "llama3:8b" }, { model: "qwen3" }] })).toEqual([
      { id: "llama3:8b" },
      { id: "qwen3" },
    ]);
    expect(parseEndpointModels("nope")).toEqual([]);
  });

  test("a model's output limit as its list tells it: its own field, else a quarter of its window, else none", async () => {
    const body = {
      data: [
        { id: "router/m", top_provider: { max_completion_tokens: 32_768 }, context_length: 131_072 },
        { id: "groq-m", max_completion_tokens: 8192, context_window: 131_072 },
        { id: "claude-y", max_tokens: 64_000, max_input_tokens: 200_000 },
        { id: "vllm-m", max_model_len: 32_768 },
        { id: "bare" },
      ],
    };
    expect(endpointOutputLimit(body, "router/m")).toBe(32_768);
    expect(endpointOutputLimit(body, "groq-m")).toBe(8192);
    expect(endpointOutputLimit(body, "claude-y")).toBe(64_000);
    expect(endpointOutputLimit(body, "vllm-m")).toBe(8192);
    expect(endpointOutputLimit(body, "bare")).toBeNull();
    expect(endpointOutputLimit(body, "absent")).toBeNull();
    expect(endpointOutputLimit({ models: [{ name: "qwen3", max_output_tokens: 4096 }] }, "qwen3")).toBe(4096);

    const fetcher = (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
    const provider = createCustomProvider({ fetch: fetcher });
    const endpoint = { style: "openai" as const, baseURL: "https://gw.example/v1" };
    expect(await provider.outputLimit?.(customModelId(CRED, "groq-m"), { apiKey: "k-123456789", endpoint })).toBe(8192);
  });

  test("the list's address and key by style; a refusal and an oversized list fail with words", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const answer = (body: string, status = 200) =>
      (async (url: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: String(url), headers: new Headers(init?.headers) });
        return new Response(body, { status });
      }) as unknown as typeof fetch;
    const ok = answer(JSON.stringify({ data: [{ id: "m1" }] }));
    expect(await listEndpointModels({ style: "openai", baseURL: "https://gw.example/v1" }, "k-123456789", ok)).toEqual([
      { id: "m1" },
    ]);
    await listEndpointModels({ style: "anthropic", baseURL: "https://gw.example/anthropic" }, "k-123456789", ok);
    expect(seen[0]?.url).toBe("https://gw.example/v1/models");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer k-123456789");
    expect(seen[1]?.url).toBe("https://gw.example/anthropic/v1/models");
    expect(seen[1]?.headers.get("x-api-key")).toBe("k-123456789");
    const refused = listEndpointModels({ style: "openai", baseURL: "https://gw.example/v1" }, "k", answer("", 401));
    await expect(refused).rejects.toThrow("the provider answered 401");
    const huge = answer(JSON.stringify({ data: [{ id: "x".repeat(2_100_000) }] }));
    await expect(listEndpointModels({ style: "openai", baseURL: "https://gw.example/v1" }, "k", huge)).rejects.toThrow(
      "too large",
    );
  });
});

const chat = (chunks: Record<string, unknown>[]) =>
  `${chunks.map((c) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, ...c })}\n\n`).join("")}data: [DONE]\n\n`;

describe("calls", () => {
  test("listed levels reach Chat Completions and reasoning_content stays private to a model and key during tool use", async () => {
    const flash = customModelId(CRED, "flash");
    const pro = customModelId(CRED, "pro");
    const other = customModelId("0b9c8a52-4c1f-4f7e-9a11-7d0f2b6c3e11", "flash");
    const info = { ...unpriced, efforts: ["low", "high", "max"], reasoningContent: true as const };
    setCustomModels(ORG, { [flash]: info, [pro]: { ...info, efforts: [] }, [other]: info });
    const { fetcher, requests } = scripted(
      chat([
        { choices: [{ delta: { reasoning_content: "first " } }] },
        {
          choices: [
            {
              delta: {
                reasoning_content: "second",
                tool_calls: [{ index: 0, id: "c", function: { name: "read", arguments: "{}" } }],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      ]),
    );
    const provider = createCustomProvider({ fetch: fetcher, maxRetries: 0 });
    const text: string[] = [];
    const opts = {
      apiKey: "test",
      endpoint: { style: "openai" as const, baseURL: "https://gw.example/v1" },
      onDelta: (s: string) => text.push(s),
    };
    const first = { role: "user" as const, content: "read" };
    const request = {
      model: flash,
      system: "s",
      messages: [first],
      maxTokens: 4000,
      effort: "max" as const,
      tools: [{ name: "read", description: "read", inputSchema: { type: "object" } }],
    };
    const reply = await provider.stream(request, opts);
    expect(text).toEqual([]);
    expect(reply.text).toBe("");
    expect(requests[0]?.body.reasoning_effort).toBe("max");
    expect(reply.content[0]).toEqual({ type: "opaque", provider: flash, data: { reasoning_content: "first second" } });
    const messages = [
      first,
      { role: "assistant" as const, content: reply.content },
      { role: "user" as const, content: [{ type: "tool_result" as const, toolUseId: "c", content: "ok" }] },
    ];
    await provider.stream({ ...request, messages, effort: "medium" }, opts);
    expect(requests[1]?.body.reasoning_effort).toBe("high");
    expect(requests[1]?.body.messages).toContainEqual(
      expect.objectContaining({ role: "assistant", reasoning_content: "first second" }),
    );
    await provider.stream({ ...request, messages, model: pro }, opts);
    await provider.stream({ ...request, messages, model: other, effort: "low" }, opts);
    await provider.stream({ ...request, messages, tools: [], effort: "xhigh" }, opts);
    expect(requests.slice(2).map((r) => r.body.reasoning_effort)).toEqual([undefined, "low", "high"]);
    for (const r of requests.slice(2)) expect(JSON.stringify(r.body)).not.toContain("first second");
  });

  test("streams emitting reasoning_content replay it during tool use even without model-list compatibility metadata", async () => {
    const deepseek = customModelId(CRED, "deepseek-reasoner");
    setCustomModels(ORG, { [deepseek]: unpriced });
    const { fetcher, requests } = scripted(
      chat([
        { choices: [{ delta: { reasoning_content: "step one " } }] },
        {
          choices: [
            {
              delta: {
                reasoning_content: "step two",
                tool_calls: [{ index: 0, id: "c1", function: { name: "read", arguments: "{}" } }],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
      ]),
    );
    const provider = createCustomProvider({ fetch: fetcher, maxRetries: 0 });
    const opts = {
      apiKey: "k-123456789",
      endpoint: { style: "openai" as const, baseURL: "https://api.deepseek.example/v1" },
      onDelta: () => {},
    };
    const first = { role: "user" as const, content: "check" };
    const req = {
      model: deepseek,
      system: "s",
      messages: [first],
      tools: [{ name: "read", description: "read", inputSchema: { type: "object" } }],
      maxTokens: 100,
    };
    const reply = await provider.stream(req, opts);
    expect(reply.content[0]).toEqual({
      type: "opaque",
      provider: deepseek,
      data: { reasoning_content: "step one step two" },
    });
    await provider.stream(
      {
        ...req,
        messages: [
          first,
          { role: "assistant", content: reply.content },
          { role: "user", content: [{ type: "tool_result", toolUseId: "c1", content: "ok" }] },
        ],
      },
      opts,
    );
    expect(requests[1]?.body.messages).toContainEqual(
      expect.objectContaining({ role: "assistant", reasoning_content: "step one step two" }),
    );
  });

  test("Chat Completions: the endpoint's address and model id, no OpenRouter extras, usage asked, its cost ignored", async () => {
    const { fetcher, requests } = scripted(
      chat([
        { model: "claude-sonnet-5-5", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, cost: 9 } },
      ]),
    );
    const result = await createCustomProvider({ fetch: fetcher, maxRetries: 0 }).stream(
      { model: id, system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 100, effort: "high" },
      { apiKey: "k-123456789", endpoint: { style: "openai", baseURL: "https://gw.example/v1" }, onDelta: () => {} },
    );
    const req = requests[0];
    expect(req?.url).toBe("https://gw.example/v1/chat/completions");
    expect(req?.headers.get("http-referer")).toBeNull();
    expect(req?.body).toMatchObject({ model: "meta-llama/llama-4:70b", stream_options: { include_usage: true } });
    expect(req?.body.reasoning).toBeUndefined();
    // The agent's effort goes as Chat Completions' own field (#432).
    expect(req?.body.reasoning_effort).toBe("high");
    expect(req?.body.provider).toBeUndefined();
    // The endpoint said a catalog id answered: the full id comes back, so the catalog's prices never apply.
    expect(result.model).toBe(id);
    expect(result.costNanoUsd).toBeUndefined();
    expect(result.usage.inputTokens).toBe(10);
    // Any other endpoint: no session of ours, the SDK's own User-Agent.
    expect(req?.headers.get("x-opencode-session")).toBeNull();
    expect(req?.headers.get("user-agent")).not.toStartWith("agentes.chat/");
  });

  test("Chat Completions: an effort the endpoint refuses goes again with the nearest it takes, then stays mapped", async () => {
    // Mistral's own words for a model without `medium` (deepseek-v4-1-flash-1017, seen 2026-11-19).
    const refusal = JSON.stringify({
      object: "error",
      message:
        "reasoning_effort 'medium' is not supported for this model; supported values: ['none', 'low', 'high', 'xhigh', 'max']",
      type: "invalid_request_invalid_args",
      code: "3051",
    });
    const stream = chat([
      { choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } },
    ]);
    const seen: { body: Record<string, unknown>; status: number }[] = [];
    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      // The model takes no `medium`: only that request is refused, so the second attempt answers.
      const refused = body.reasoning_effort === "medium";
      seen.push({ body, status: refused ? 400 : 200 });
      return refused
        ? new Response(refusal, { status: 400, headers: { "content-type": "application/json" } })
        : new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const provider = createCustomProvider({ fetch: fetcher, maxRetries: 0 });
    const call = () =>
      provider.stream(
        {
          model: customModelId(CRED, "deepseek-v4.1-flash"),
          system: "s",
          messages: [{ role: "user", content: "hi" }],
          maxTokens: 100,
          effort: "medium",
        },
        { apiKey: "k-123456789", endpoint: { style: "openai", baseURL: "https://gw.example/v1" }, onDelta: () => {} },
      );
    const result = await call();
    expect(result.text).toBe("ok");
    // `medium` sits between `low` and `high`: the tie goes to the stronger one, never to less thinking.
    expect(seen.map((r) => [r.body.reasoning_effort, r.status])).toEqual([
      ["medium", 400],
      ["high", 200],
    ]);
    // The endpoint's list is remembered: the next turn asks for `high` once, with no wasted call.
    seen.length = 0;
    await call();
    expect(seen.map((r) => [r.body.reasoning_effort, r.status])).toEqual([["high", 200]]);
  });

  test("Chat Completions: a 400 that isn't about the effort is the turn's own failure", async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify({ object: "error", message: "Model not found" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const refused = createCustomProvider({ fetch: fetcher, maxRetries: 0 }).stream(
      { model: id, system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 100, effort: "medium" },
      { apiKey: "k-123456789", endpoint: { style: "openai", baseURL: "https://gw.example/v1" }, onDelta: () => {} },
    );
    await expect(refused).rejects.toThrow("Model not found");
  });

  test("Chat Completions: no effort, or none, sends no reasoning_effort", async () => {
    for (const effort of [undefined, "none"] as const) {
      const { fetcher, requests } = scripted(
        chat([
          { choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] },
          { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
        ]),
      );
      await createCustomProvider({ fetch: fetcher, maxRetries: 0 }).stream(
        {
          model: id,
          system: "s",
          messages: [{ role: "user", content: "hi" }],
          maxTokens: 100,
          ...(effort ? { effort } : {}),
        },
        { apiKey: "k-123456789", endpoint: { style: "openai", baseURL: "https://gw.example/v1" }, onDelta: () => {} },
      );
      expect(requests[0]?.body.reasoning_effort).toBeUndefined();
    }
  });

  test("OpenCode (its Go plan): our User-Agent and the conversation's session on every call, both APIs", async () => {
    const done = chat([
      { choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
    ]);
    const go = scripted(done);
    const provider = createCustomProvider({ fetch: go.fetcher, maxRetries: 0, version: "2026.11.07.9" });
    const call = (session?: string) =>
      provider.stream(
        {
          model: customModelId(CRED, "deepseek-v4.1-flash"),
          system: "s",
          messages: [{ role: "user", content: "hi" }],
          maxTokens: 100,
        },
        {
          apiKey: "oc_sk_test-key",
          endpoint: { style: "openai", baseURL: "https://opencode.ai/zen/go/v1" },
          ...(session ? { session } : {}),
          onDelta: () => {},
        },
      );
    await call("5f0c2c1e-0000-5000-8000-000000000001");
    await call();
    const [first, second] = go.requests;
    expect(first?.url).toBe("https://opencode.ai/zen/go/v1/chat/completions");
    expect(first?.headers.get("x-opencode-session")).toBe("5f0c2c1e-0000-5000-8000-000000000001");
    expect(first?.headers.get("user-agent")).toBe("agentes.chat/2026.11.07.9");
    // A call of no conversation (the connect dialog's test of each model) is a session of its own.
    expect(second?.headers.get("x-opencode-session")).toMatch(/^[0-9a-f-]{36}$/);
    expect(second?.headers.get("user-agent")).toBe("agentes.chat/2026.11.07.9");
    const messages = scripted(
      sse([
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            model: "x",
            content: [],
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ]),
    );
    await createCustomProvider({ fetch: messages.fetcher, maxRetries: 0 }).stream(
      {
        model: customModelId(CRED, "minimax-m3"),
        system: "s",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 100,
      },
      {
        apiKey: "oc_sk_test-key",
        endpoint: { style: "anthropic", baseURL: "https://opencode.ai/inference/go/anthropic" },
        session: "conversation-1",
        onDelta() {},
      },
    );
    expect(messages.requests[0]?.headers.get("x-opencode-session")).toBe("conversation-1");
    expect(messages.requests[0]?.headers.get("user-agent")).toBe("agentes.chat/dev");
  });

  test("Anthropic Messages in its compatible mode; a refusal keeps the server's words", async () => {
    const { fetcher, requests } = scripted(
      sse([
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            model: "x",
            content: [],
            stop_reason: null,
            usage: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 900, cache_creation_input_tokens: 40 },
          },
        },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ]),
    );
    const result = await createCustomProvider({ fetch: fetcher, maxRetries: 0 }).stream(
      {
        model: id,
        system: "s",
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "hello" },
          {
            role: "user",
            content: [
              { type: "text", text: "and now?", cache: true },
              { type: "text", text: "a note for this turn" },
            ],
          },
        ],
        maxTokens: 100,
      },
      {
        apiKey: "k-123456789",
        endpoint: { style: "anthropic", baseURL: "https://gw.example/anthropic" },
        onDelta() {},
      },
    );
    expect(requests[0]?.url).toStartWith("https://gw.example/anthropic/v1/messages");
    expect(requests[0]?.body.model).toBe("meta-llama/llama-4:70b");
    expect(requests[0]?.body.cache_control).toBeUndefined();
    // Explicit cache points: after the system and after the conversation's end, none on what follows it.
    expect(requests[0]?.body.system).toEqual([{ type: "text", text: "s", cache_control: { type: "ephemeral" } }]);
    expect((requests[0]?.body.messages as { content: unknown }[] | undefined)?.at(-1)?.content).toEqual([
      { type: "text", text: "and now?", cache_control: { type: "ephemeral" } },
      { type: "text", text: "a note for this turn" },
    ]);
    expect(result.usage).toMatchObject({ inputTokens: 5, cacheReadTokens: 900, cacheWriteTokens: 40 });

    const refused = scripted(JSON.stringify({ error: { message: "model llama-9 not found" } }), 404);
    const error = await createCustomProvider({ fetch: refused.fetcher, maxRetries: 0 })
      .stream(
        { model: id, system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 100 },
        { apiKey: "k-123456789", endpoint: { style: "openai", baseURL: "https://gw.example/v1" }, onDelta() {} },
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).message).toContain("model llama-9 not found");
  });

  // An endpoint that is OpenAI, or a gateway passing its answer on: its codes, not a rate limit to wait out.
  for (const code of ["insufficient_quota", "credit_balance_exhausted"]) {
    test(`Chat Completions: an account with no credit is never waited out, on a 429 or in the stream (${code})`, async () => {
      const body = { error: { code, message: "Add credit." } };
      for (const answer of [scripted(JSON.stringify(body), 429), scripted(sse([body]))]) {
        const error = await createCustomProvider({ fetch: answer.fetcher, maxRetries: 0 })
          .stream(
            { model: id, system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 100 },
            { apiKey: "k-123456789", endpoint: { style: "openai", baseURL: "https://gw.example/v1" }, onDelta() {} },
          )
          .catch((e: unknown) => e);
        expect(error).toMatchObject({ retryable: false, status: 429, said: "Add credit." });
        expect(providerCause(error as ProviderError)).toBe("no_credit");
      }
    });
  }

  test("a tool result's image goes to Claude on an Anthropic-compatible endpoint, never to another company's model", async () => {
    const reply = sse([
      {
        type: "message_start",
        message: {
          id: "m",
          type: "message",
          role: "assistant",
          model: "x",
          content: [],
          stop_reason: null,
          usage: { input_tokens: 5, output_tokens: 1 },
        },
      },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]);
    const messages = [
      { role: "user" as const, content: "what is in the file?" },
      { role: "assistant" as const, content: [{ type: "tool_use" as const, id: "t1", name: "read_file", input: {} }] },
      {
        role: "user" as const,
        content: [
          {
            type: "tool_result" as const,
            toolUseId: "t1",
            content: "shot.png",
            images: [{ mediaType: "image/png", data: "UE5H" }],
          },
        ],
      },
    ];
    const send = async (model: string) => {
      const { fetcher, requests } = scripted(reply);
      const result = await createCustomProvider({ fetch: fetcher, maxRetries: 0 }).stream(
        { model: customModelId(CRED, model), system: "s", messages, maxTokens: 100 },
        {
          apiKey: "k-123456789",
          endpoint: { style: "anthropic", baseURL: "https://bedrock-runtime.us-east-1.amazonaws.com/anthropic" },
          onDelta() {},
        },
      );
      return { body: JSON.stringify(requests[0]?.body.messages), leftOut: result.imagesLeftOut };
    };
    const claude = await send("global.anthropic.claude-sonnet-5-5");
    expect(claude.body).toContain('"type":"image"');
    expect(claude.leftOut).toBeUndefined();
    const other = await send("moonshotai.kimi-k2.5");
    expect(other.leftOut).toBe(true);
    expect(other.body).not.toContain('"type":"image"');
    expect(other.body).toContain(
      "The picture is not shown to you: this agent's AI (moonshotai.kimi-k2.5) reads text only",
    );
  });

  test("content streamed as a list of parts: its text is the reply, its thinking is not (Mistral)", async () => {
    const thinking = (value: string) => ({ type: "thinking", thinking: [{ type: "text", text: value }] });
    const { fetcher } = scripted(
      chat([
        { choices: [{ index: 0, delta: { role: "assistant", content: "" } }] },
        { choices: [{ index: 0, delta: { content: [thinking("Let me see.")] } }] },
        // The end of the thinking and the start of the answer share a chunk; the rest comes as plain strings.
        { choices: [{ index: 0, delta: { content: [thinking(" Done."), { type: "text", text: "Here's the" }] } }] },
        { choices: [{ index: 0, delta: { content: " draft" } }] },
        { choices: [{ index: 0, delta: { content: [{ type: "text", text: "." }] }, finish_reason: "stop" }] },
      ]),
    );
    const deltas: string[] = [];
    const result = await createCustomProvider({ fetch: fetcher, maxRetries: 0 }).stream(
      { model: id, system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 100 },
      {
        apiKey: "k-123456789",
        endpoint: { style: "openai", baseURL: "https://gw.example/v1" },
        onDelta: (delta) => deltas.push(delta),
      },
    );
    expect(result.text).toBe("Here's the draft.");
    expect(result.content).toEqual([{ type: "text", text: "Here's the draft." }]);
    expect(deltas).toEqual(["Here's the", " draft", "."]);
    // No usage came, so the output is estimated: the thinking counts too.
    expect(result.usage.outputTokens).toBe(estimateTokens("Let me see. Done.Here's the draft.".length));
  });

  test("tool calls without an index, or with object arguments, stay apart and readable", async () => {
    const { fetcher } = scripted(
      chat([
        {
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  { id: "a", function: { name: "one", arguments: { x: 1 } } },
                  { id: "b", function: { name: "two", arguments: '{"y":' } },
                ],
              },
            },
          ],
        },
        {
          choices: [
            { index: 0, delta: { tool_calls: [{ function: { arguments: "2}" } }] }, finish_reason: "tool_calls" },
          ],
        },
      ]),
    );
    const result = await createCustomProvider({ fetch: fetcher, maxRetries: 0 }).stream(
      { model: id, system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 100 },
      { apiKey: "k-123456789", endpoint: { style: "openai", baseURL: "https://gw.example/v1" }, onDelta: () => {} },
    );
    expect(result.content.filter((b) => b.type === "tool_use")).toEqual([
      { type: "tool_use", id: "a", name: "one", input: { x: 1 } },
      { type: "tool_use", id: "b", name: "two", input: { y: 2 } },
    ]);
  });

  test("an endpoint's reply is cut past its size and its time", async () => {
    const endless = (async (_url: string | URL | Request, init?: RequestInit) =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (init?.signal?.aborted) controller.error(init.signal.reason);
            else controller.enqueue(new Uint8Array(1000));
          },
        }),
      )) as unknown as typeof fetch;
    const big = await boundedFetch(endless, { maxBytes: 5000, timeoutMs: 60_000 })("https://gw.example/v1");
    await expect(big.text()).rejects.toThrow("too large");
    const silent = (async (_url: string | URL | Request, init?: RequestInit) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        }),
      )) as unknown as typeof fetch;
    const slow = await boundedFetch(silent, { maxBytes: 5000, timeoutMs: 20 })("https://gw.example/v1");
    await expect(slow.text()).rejects.toThrow();
  });

  test("a call without an endpoint fails", async () => {
    const call = createCustomProvider().stream(
      { model: id, system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 1 },
      { apiKey: "k", onDelta() {} },
    );
    await expect(call).rejects.toThrow("no endpoint");
  });
});
