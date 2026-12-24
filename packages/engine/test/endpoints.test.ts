import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  agentOutputTokens,
  contextWindowOf,
  createCustomProvider,
  customModelId,
  MODEL_CATALOG,
  ProviderError,
} from "@agenteschat/providers";
import {
  agentAiState,
  allowsPrivateEndpoints,
  BudgetExceededError,
  checkCredential,
  checkEndpoint,
  createAgent,
  createCredential,
  type EndpointModel,
  enableModelListing,
  endpointAddress,
  endpointPricesFromUsd,
  invalidateDefaults,
  listCredentials,
  listEndpoint,
  modelInfoFor,
  pickerEndpoint,
  pickerModels,
  refreshListedModels,
  rotateCredential,
  updateAgent,
  updateEndpointModels,
} from "../src";
import { turnEffort } from "../src/brains/model";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => {
  enableModelListing(null);
  return f?.close();
});

/** DNS as a test sees it: `gw.example` is public, `inside.example` resolves to a private address. */
const resolveHost = async (host: string) =>
  host === "inside.example" ? ["10.0.0.7"] : host === "meta.example" ? ["169.254.169.254"] : ["93.184.216.34"];
const cloud = { allowPrivate: false, resolveHost };
const selfHost = { allowPrivate: true, resolveHost };

const addEndpoint = (
  fx: Fixture,
  models: EndpointModel[] = [{ id: "llama-4", prices: endpointPricesFromUsd({ input: 1, output: 2 }) }],
  style: "openai" | "anthropic" = "openai",
) =>
  createCredential(
    fx.db,
    fx.keyWrapper,
    fx.owner.id,
    fx.org.id,
    {
      provider: "custom",
      label: "OpenGateway",
      apiKey: "gw-key-1234567",
      endpoint:
        style === "openai"
          ? { style, baseURL: "https://gw.example/v1/chat/completions/", models }
          : { style, baseURL: "https://gw.example/anthropic", models },
    },
    { net: cloud },
  );

describe("the address", () => {
  test("the Cloud refuses http, internal names, private and metadata addresses; self-host allows them", async () => {
    for (const raw of [
      "http://gw.example/v1",
      "https://localhost:11434/v1",
      "https://inside.example/v1",
      "https://meta.example/v1",
      "https://10.1.2.3/v1",
    ]) {
      await expect(endpointAddress(raw, "openai", cloud)).rejects.toThrow();
    }
    expect(await endpointAddress("http://localhost:11434/v1/", "openai", selfHost)).toBe("http://localhost:11434/v1");
    await expect(endpointAddress("ftp://x.example", "openai", selfHost)).rejects.toThrow();
    await expect(endpointAddress("https://u:p@gw.example/v1", "openai", selfHost)).rejects.toThrow();
  });

  test("the path the SDK adds is left out", async () => {
    expect(await endpointAddress("https://gw.example/v1/chat/completions?x=1", "openai", cloud)).toBe(
      "https://gw.example/v1",
    );
    expect(await endpointAddress("https://gw.example/anthropic/v1/messages", "anthropic", cloud)).toBe(
      "https://gw.example/anthropic",
    );
  });

  test("private addresses: on by default, off on agentes.chat Cloud, the flag wins", () => {
    expect(allowsPrivateEndpoints({ PUBLIC_URL: "https://chat.example.com" })).toBe(true);
    expect(allowsPrivateEndpoints({ PUBLIC_URL: "https://app.agentes.chat" })).toBe(false);
    expect(allowsPrivateEndpoints({ PUBLIC_URL: "https://chat.example.com", ALLOW_SIGNUP: true })).toBe(false);
    expect(allowsPrivateEndpoints({ PUBLIC_URL: "https://chat.example.com", MODEL_ENDPOINTS_PRIVATE: false })).toBe(
      false,
    );
  });
});

describe("the credential", () => {
  test("admins only; the endpoint is required, its models checked, the key sealed and never shown", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member");
    const input = {
      provider: "custom" as const,
      label: "GW",
      apiKey: "gw-key-1234567",
      endpoint: { style: "openai" as const, baseURL: "https://gw.example/v1", models: [{ id: "m" }] },
    };
    await expect(createCredential(f.db, f.keyWrapper, member.id, f.org.id, input, { net: cloud })).rejects.toThrow();
    await expect(
      createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, { ...input, endpoint: undefined }, { net: cloud }),
    ).rejects.toThrow("endpoint");
    await expect(
      createCredential(
        f.db,
        f.keyWrapper,
        f.owner.id,
        f.org.id,
        { ...input, endpoint: { ...input.endpoint, models: [] } },
        { net: cloud },
      ),
    ).rejects.toThrow("at least one model");
    const saved = await addEndpoint(f);
    expect(saved.endpoint).toEqual({
      style: "openai",
      baseURL: "https://gw.example/v1",
      models: [{ id: "llama-4", prices: { input: 1000, output: 2000, cacheRead: 1000, cacheWrite: 1000 } }],
    });
    expect(JSON.stringify(await listCredentials(f.db, f.owner.id, f.org.id))).not.toContain("gw-key-1234567");
    const [row] = await f.db
      .select()
      .from(schema.providerCredentials)
      .where(eq(schema.providerCredentials.id, saved.id));
    expect(row?.secretCiphertext).not.toContain("gw-key");
  });

  test("a key-less server (a local Ollama) is saved with no key hint", async () => {
    f = await setup();
    const saved = await createCredential(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      {
        provider: "custom",
        label: "Ollama",
        apiKey: "",
        endpoint: { style: "openai", baseURL: "http://localhost:11434/v1", models: [{ id: "qwen3:8b" }] },
      },
      { net: selfHost },
    );
    expect(saved.keyHint).toBe("");
  });

  test("the list before saving: the models, or why there are none", async () => {
    f = await setup();
    const ok = (async () =>
      new Response(JSON.stringify({ data: [{ id: "a" }, { id: "b" }] }))) as unknown as typeof fetch;
    expect(
      await listEndpoint(
        f.db,
        f.owner.id,
        f.org.id,
        { style: "openai", baseURL: "https://gw.example/v1", apiKey: "k" },
        { ...cloud, fetch: ok },
      ),
    ).toEqual({ baseURL: "https://gw.example/v1", models: [{ id: "a" }, { id: "b" }] });
    const down = (async () => new Response("no", { status: 404 })) as unknown as typeof fetch;
    const r = await listEndpoint(
      f.db,
      f.owner.id,
      f.org.id,
      { style: "openai", baseURL: "https://gw.example/v1" },
      { ...cloud, fetch: down },
    );
    expect(r.models).toEqual([]);
    expect(r.error).toContain("404");
    await expect(
      listEndpoint(f.db, f.owner.id, f.org.id, { style: "openai", baseURL: "https://inside.example/v1" }, cloud),
    ).rejects.toThrow("internal network");
  });
});

describe("saved endpoint lists", () => {
  const flash = "deepseek-v4.1-flash";
  const remote = {
    id: flash,
    limit: { context: 1_000_000, output: 384_000 },
    capabilities: { reasoning: { effort: ["low", "high", "max"] } },
  };
  const listing = (http: (url: string, init?: RequestInit) => Promise<Response>) =>
    enableModelListing({
      keyWrappers: () => [f.keyWrapper],
      fetch: (async () => {
        throw Error("unguarded fetch");
      }) as unknown as typeof fetch,
      endpointFetch: http as unknown as typeof fetch,
    });

  test("an existing key learns limits once on first use, scoped to its selection, without changing agent settings or prices", async () => {
    f = await setup();
    const key = await addEndpoint(f, [
      { id: flash, label: "My Flash", prices: endpointPricesFromUsd({ input: 2, output: 3 }) },
    ]);
    const model = customModelId(key.id, flash);
    const other = customModelId(key.id, "unselected");
    const agent = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Listing test", handle: "listing-test", model, credentialId: key.id },
      { model: "auto" },
    );
    await f.db.update(schema.agents).set({ contextTokens: 120_000 }).where(eq(schema.agents.id, agent.id));
    const seen: [string, string | null][] = [];
    listing(async (url, init) => {
      seen.push([url, new Headers(init?.headers).get("authorization")]);
      return Response.json({ data: [{ ...remote, name: "Other", prices: { input: 0 } }, { id: "unselected" }] });
    });
    expect(await modelInfoFor(f.db, other, f.org.id)).toBeUndefined();
    expect(await modelInfoFor(f.db, model, crypto.randomUUID())).toBeUndefined();
    expect(seen).toEqual([]);
    const [info, second] = await Promise.all([
      modelInfoFor(f.db, model, f.org.id),
      modelInfoFor(f.db, model, f.org.id),
    ]);
    expect(second).toEqual(info);
    if (!info) throw new Error("Missing endpoint model");
    expect(info).toMatchObject({
      contextWindow: 1_000_000,
      maxOutputTokens: 384_000,
      label: "My Flash",
      prices: { input: 2000 },
      efforts: ["low", "high", "max"],
    });
    expect(contextWindowOf(model)).toBe(1_000_000);
    expect(agentOutputTokens(model, "max")).toBe(128_000);
    expect(turnEffort(model, undefined)).toBeUndefined();
    expect(turnEffort(model, "low")).toBe("low");
    invalidateDefaults(f.org.id);
    const picked = (await pickerModels(f.db, [f.org.id])).filter(([id]) => id.startsWith("custom:"));
    expect(picked).toEqual([[model, info]]);
    expect(pickerEndpoint(model, info)).toMatchObject({ efforts: ["low", "high", "max"] });
    expect(seen).toEqual([["https://gw.example/v1/models", "Bearer gw-key-1234567"]]);
    const [saved] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, agent.id));
    expect(saved?.contextTokens).toBe(120_000);
  });

  test("Reads images: as the admin set it, else as the endpoint's list says, and the form shows which", async () => {
    f = await setup();
    const key = await addEndpoint(f, [{ id: "eyes" }, { id: "blind", images: false }, { id: "quiet" }]);
    const vision = { model_spec: { capabilities: { supportsVision: true } } };
    listing(async () =>
      Response.json({ data: [{ id: "eyes", ...vision }, { id: "blind", ...vision }, { id: "quiet" }] }),
    );
    const images = async (id: string) => (await modelInfoFor(f.db, customModelId(key.id, id), f.org.id))?.images;
    expect(await images("eyes")).toBe(true);
    expect(await images("blind")).toBe(false);
    expect(await images("quiet")).toBeUndefined();
    const [shown] = (await listCredentials(f.db, f.owner.id, f.org.id, [f.keyWrapper])).filter((c) => c.id === key.id);
    expect(shown?.endpoint?.models.map((m) => [m.id, m.images])).toEqual([
      ["eyes", true],
      ["blind", false],
      ["quiet", undefined],
    ]);
  });

  test("Reads images on an Anthropic-compatible endpoint: Claude's are on in the form and get pictures, unless the admin turned them off", async () => {
    f = await setup();
    const sonnet = "global.anthropic.claude-sonnet-5-5";
    const key = await addEndpoint(
      f,
      [{ id: sonnet }, { id: "claude-haiku-5-5", images: false }, { id: "moonshotai.kimi-k2.5" }],
      "anthropic",
    );
    // A row saved before the form had the switch: shown on, so saving it again keeps pictures on.
    const [shown] = (await listCredentials(f.db, f.owner.id, f.org.id, [f.keyWrapper])).filter((c) => c.id === key.id);
    expect(shown?.endpoint?.models.map((m) => [m.id, m.images])).toEqual([
      [sonnet, true],
      ["claude-haiku-5-5", false],
      ["moonshotai.kimi-k2.5", undefined],
    ]);
    const end = [
      {
        type: "message_start",
        message: {
          id: "m",
          type: "message",
          role: "assistant",
          model: "x",
          content: [],
          usage: { input_tokens: 5, output_tokens: 1 },
        },
      },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ];
    const sent = async (model: string) => {
      const id = customModelId(key.id, model);
      await modelInfoFor(f.db, id, f.org.id);
      let body = "";
      const http = (async (_url: string, init?: RequestInit) => {
        body = String(init?.body);
        return new Response(end.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
          headers: { "content-type": "text/event-stream" },
        });
      }) as unknown as typeof fetch;
      await createCustomProvider({ fetch: http, maxRetries: 0 }).stream(
        {
          model: id,
          system: "s",
          maxTokens: 100,
          messages: [
            { role: "user", content: "what is in the file?" },
            { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "read_file", input: {} }] },
            {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  toolUseId: "t1",
                  content: "shot.png",
                  images: [{ mediaType: "image/png", data: "UE5H" }],
                },
              ],
            },
          ],
        },
        {
          apiKey: "gw-key-1234567",
          endpoint: { style: "anthropic", baseURL: "https://gw.example/anthropic" },
          onDelta() {},
        },
      );
      return body.includes('"type":"image"');
    };
    expect(await sent(sonnet)).toBe(true);
    expect(await sent("claude-haiku-5-5")).toBe(false);
    expect(await sent("moonshotai.kimi-k2.5")).toBe(false);
  });

  test("a failed read is throttled, a changed selection refreshes, and checking the key preserves the list", async () => {
    f = await setup({ reply: () => ({ chunks: [], toolUses: [{ name: "report_status", input: { ok: true } }] }) });
    const key = await addEndpoint(f, [{ id: flash }]);
    const model = customModelId(key.id, flash);
    let count = 0;
    listing(async () =>
      ++count === 1
        ? new Response("", { status: 503 })
        : Response.json({ data: [remote, { id: "local", max_model_len: 8192 }] }),
    );
    await modelInfoFor(f.db, model, f.org.id);
    await pickerModels(f.db, [f.org.id]);
    expect(contextWindowOf(model)).toBe(200_000);
    expect(count).toBe(1);
    await updateEndpointModels(f.db, f.owner.id, f.org.id, key.id, [{ id: flash }, { id: "local" }]);
    await checkEndpoint(f.db, f.gateway, f.owner.id, f.org.id, key.id);
    expect((await modelInfoFor(f.db, model, f.org.id))?.contextWindow).toBe(1_000_000);
    expect((await modelInfoFor(f.db, customModelId(key.id, "local"), f.org.id))?.contextWindow).toBe(8192);
    expect(count).toBe(2);
    await updateEndpointModels(f.db, f.owner.id, f.org.id, key.id, [{ id: flash, label: "Updated" }]);
    expect(await modelInfoFor(f.db, model, f.org.id)).toMatchObject({ label: "Updated", contextWindow: 1_000_000 });
    expect(count).toBe(2);
  });

  test("a partial or failed refresh keeps the last good limits, and a smaller window takes effect on recovery", async () => {
    f = await setup();
    const key = await addEndpoint(f, [{ id: flash }]);
    const model = customModelId(key.id, flash);
    let reads = 0;
    listing(async () => {
      reads++;
      if (reads === 1) return Response.json({ data: [remote] });
      if (reads === 2) return Response.json({ data: [{ id: flash, context_length: -1 }] });
      if (reads === 3) throw new Error("offline");
      return Response.json({ data: [{ id: flash, context_window: 64_000, max_output_tokens: 8192 }] });
    });
    const read = () => modelInfoFor(f.db, model, f.org.id);
    await f.db.transaction(async (tx) => {
      expect((await modelInfoFor(tx, model, f.org.id))?.contextWindow).toBeUndefined();
      expect(reads).toBe(0);
    });
    expect((await read())?.contextWindow).toBe(1_000_000);
    for (const n of [2, 3]) {
      await refreshListedModels(f.db, f.org.id, true);
      expect(await read()).toMatchObject({ contextWindow: 1_000_000, maxOutputTokens: 384_000 });
      expect(reads).toBe(n);
    }
    await refreshListedModels(f.db, f.org.id, true);
    expect(await read()).toMatchObject({ contextWindow: 64_000, maxOutputTokens: 8192 });
    expect(agentOutputTokens(model)).toBe(8192);
    expect(reads).toBe(4);
  });

  test("a rotation while the old key is listing cannot put the previous key's limits back", async () => {
    f = await setup();
    const key = await addEndpoint(f, [{ id: flash }]);
    const model = customModelId(key.id, flash);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    listing(async (_url, init) => {
      if (new Headers(init?.headers).get("authorization") === "Bearer gw-key-1234567") {
        started.resolve();
        await release.promise;
        return Response.json({ data: [remote] });
      }
      return Response.json({ data: [{ id: flash, context_length: 64_000 }] });
    });
    const pending = modelInfoFor(f.db, model, f.org.id);
    await started.promise;
    await rotateCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, key.id, { apiKey: "gw-key-7654321" });
    release.resolve();
    expect((await pending)?.contextWindow).toBeUndefined();
    expect((await modelInfoFor(f.db, model, f.org.id))?.contextWindow).toBe(64_000);
  });
});

describe("calls", () => {
  test("an endpoint key alone repairs an Automatic agent; explicit models are preserved", async () => {
    f = await setup();
    const cred = await addEndpoint(f, [{ id: "first" }, { id: "chosen" }]);
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "auto" });
    const connected = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { credentialId: cred.id });
    expect(connected.model).toBe(customModelId(cred.id, "first"));
    const explicit = customModelId(cred.id, "chosen");
    const selected = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: explicit });
    expect(selected.model).toBe(explicit);
    const reconnected = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { credentialId: cred.id });
    expect(reconnected.model).toBe(explicit);
    const automatic = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "auto" });
    expect(automatic.model).toBe(customModelId(cred.id, "first"));
  });

  test("an endpoint key on Automatic pins the model whose test called a tool, not the first one listed", async () => {
    f = await setup({
      reply: (request) =>
        request.model.endsWith(":tools")
          ? { chunks: [], toolUses: [{ name: "report_status", input: { ok: true } }] }
          : { chunks: ["I can't call tools."] },
    });
    const cred = await addEndpoint(f, [{ id: "chat" }, { id: "tools" }]);
    await checkEndpoint(f.db, f.gateway, f.owner.id, f.org.id, cred.id);
    const agent = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "auto", credentialId: cred.id });
    expect(agent.model).toBe(customModelId(cred.id, "tools"));
  });

  test("new agents with an endpoint key use its model, while catalog keys keep Automatic", async () => {
    f = await setup();
    const cred = await addEndpoint(f);
    const agent = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Endpoint", handle: "endpoint-agent", credentialId: cred.id },
      { model: "auto" },
    );
    expect(agent.model).toBe(customModelId(cred.id, "llama-4"));
    const catalog = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "auto" });
    expect(catalog.model).toBe("auto");
  });

  test("connecting an endpoint on Automatic selects its own model and can answer", async () => {
    f = await setup();
    const cred = await addEndpoint(f);
    const agent = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
      model: "auto",
      credentialId: cred.id,
    });
    expect(agent.model).toBe(customModelId(cred.id, "llama-4"));
    expect(await agentAiState({ db: f.db, gateway: f.gateway }, agent)).toMatchObject({ state: "ready" });
    await f.gateway.stream({
      orgId: f.org.id,
      agentId: agent.id,
      system: "s",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 100,
      onDelta() {},
    });
    expect(f.provider.calls.at(-1)?.request.model).toBe(agent.model);
    expect(f.provider.calls.at(-1)?.endpoint).toEqual({ style: "openai", baseURL: "https://gw.example/v1" });
  });

  test("an agent on an endpoint model: its key and address, the admin's prices, tokens and cost recorded", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"], usage: { inputTokens: 1000, outputTokens: 100 } }) });
    const cred = await addEndpoint(f);
    const model = customModelId(cred.id, "llama-4");
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model, credentialId: cred.id });
    const result = await f.gateway.stream({
      orgId: f.org.id,
      agentId: f.agent.id,
      system: "s",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 100,
      onDelta() {},
    });
    const sent = f.provider.calls.at(-1);
    expect(sent?.apiKey).toBe("gw-key-1234567");
    expect(sent?.endpoint).toEqual({ style: "openai", baseURL: "https://gw.example/v1" });
    expect(result.costNanoUsd).toBe(1000 * 1000 + 100 * 2000);
    const [record] = await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.agentId, f.agent.id));
    expect(record).toMatchObject({ provider: "custom", model, credentialId: cred.id, orgId: f.org.id });
  });

  test("an unpriced model: cost 0 with its tokens, so a budget never stops it; a priced one is stopped", async () => {
    f = await setup({
      budgetNanoUsd: 1,
      reply: () => ({ chunks: ["ok"], usage: { inputTokens: 500, outputTokens: 50 } }),
    });
    const cred = await addEndpoint(f, [
      { id: "free-model" },
      { id: "paid", prices: endpointPricesFromUsd({ input: 5, output: 5 }) },
    ]);
    const run = (model: string) =>
      updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model, credentialId: cred.id }).then(() =>
        f.gateway.stream({
          orgId: f.org.id,
          agentId: f.agent.id,
          system: "s",
          messages: [{ role: "user", content: "hi" }],
          maxTokens: 100,
          onDelta() {},
        }),
      );
    const free = await run(customModelId(cred.id, "free-model"));
    expect(free.costNanoUsd).toBe(0);
    const [record] = await f.db.select().from(schema.usageRecords);
    expect(record).toMatchObject({ inputTokens: 500, outputTokens: 50, costNanoUsd: 0 });
    await expect(run(customModelId(cred.id, "paid"))).rejects.toBeInstanceOf(BudgetExceededError);
  });

  test("a model named as the endpoint lists it gets its full id; one it doesn't list says which it has", async () => {
    f = await setup();
    const cred = await addEndpoint(f, [{ id: "vendor/model-a" }, { id: "model-b" }]);
    const both = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
      model: "vendor/model-a",
      credentialId: cred.id,
    });
    expect(both.model).toBe(customModelId(cred.id, "vendor/model-a"));
    // The model alone, on the agent's endpoint key.
    const alone = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "model-b" });
    expect(alone.model).toBe(customModelId(cred.id, "model-b"));
    expect(alone.credentialId).toBe(cred.id);
    await expect(
      updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "not-listed", credentialId: cred.id }),
    ).rejects.toThrow("Its models: vendor/model-a, model-b");
  });

  test("a known model picked alone leaves the endpoint key, even when the endpoint lists the same id", async () => {
    f = await setup();
    const openai = Object.entries(MODEL_CATALOG).find(([, m]) => m.provider === "openai")?.[0];
    if (!openai) throw new Error("no OpenAI model in the catalog");
    const cred = await addEndpoint(f, [{ id: openai }]);
    const onEndpoint = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
      model: openai,
      credentialId: cred.id,
    });
    expect(onEndpoint.model).toBe(customModelId(cred.id, openai));
    const moved = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: openai });
    expect([moved.model, moved.credentialId]).toEqual([openai, null]);
  });

  test("another workspace's endpoint model is unknown here", async () => {
    f = await setup();
    const cred = await addEndpoint(f);
    const model = customModelId(cred.id, "llama-4");
    expect((await modelInfoFor(f.db, model, f.org.id))?.endpoint).toBe("OpenGateway");
    expect(await modelInfoFor(f.db, model, crypto.randomUUID())).toBeUndefined();
    expect(await modelInfoFor(f.db, model)).toBeUndefined();
    expect((await pickerModels(f.db, [f.org.id])).some(([id]) => id === model)).toBe(true);
    expect((await pickerModels(f.db)).some(([id]) => id === model)).toBe(false);
    // Its model only runs on its own endpoint.
    await expect(
      updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model, credentialId: f.credential.id }),
    ).rejects.toThrow("its own endpoint");
  });
});

describe("the test call", () => {
  test("one per model with a tool: ok, no tools, or failed in the server's words; each kept and recorded", async () => {
    f = await setup({
      reply: (request) =>
        request.model.endsWith(":tools")
          ? { chunks: [], toolUses: [{ name: "report_status", input: { ok: true } }] }
          : request.model.endsWith(":broken")
            ? new ProviderError("provider rejected the request (404): model broken not found", false, 404)
            : { chunks: ["I can't call tools."] },
    });
    const cred = await addEndpoint(f, [{ id: "tools" }, { id: "chat" }, { id: "broken" }]);
    // A key of an endpoint has no cheap catalog model to test it with: its own models' checks are the answer, so it is
    // `unchecked` only while none of them has been tested (a connect flow toasts that, never a tested key).
    expect(await f.gateway.verifyStoredKey(f.org.id, cred.id)).toMatchObject({
      provider: "custom",
      result: { state: "unchecked" },
    });
    const checks = await checkEndpoint(f.db, f.gateway, f.owner.id, f.org.id, cred.id);
    expect(checks).toEqual([
      { model: "tools", check: "ok" },
      { model: "chat", check: "no_tools" },
      { model: "broken", check: "failed", error: "provider rejected the request (404): model broken not found" },
    ]);
    expect(f.provider.calls.find((c) => c.request.model.endsWith(":tools"))?.request.tools?.[0]?.name).toBe(
      "report_status",
    );
    const [saved] = (await listCredentials(f.db, f.owner.id, f.org.id)).filter((c) => c.id === cred.id);
    expect(saved?.endpoint?.models.map((m) => m.check)).toEqual(["ok", "no_tools", "failed"]);
    // Tested: the key answers, so nothing says it couldn't be checked.
    expect(await f.gateway.verifyStoredKey(f.org.id, cred.id)).toMatchObject({ result: { state: "ok" } });
    // The connect flows try a key this way before an agent is pointed at it.
    expect(await checkCredential(f.db, f.gateway, f.owner.id, f.org.id, cred.id)).toBe("ok");
    const rows = await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.credentialId, cred.id));
    expect(rows.map((r) => r.kind)).toEqual(["summary", "summary"]);
    // Prices change, the checks stay with their models.
    const next = await updateEndpointModels(f.db, f.owner.id, f.org.id, cred.id, [
      { id: "tools", prices: endpointPricesFromUsd({ input: 1, output: 1 }) },
    ]);
    expect(next.models).toEqual([
      { id: "tools", prices: { input: 1000, output: 1000, cacheRead: 1000, cacheWrite: 1000 }, check: "ok" },
    ]);
    const member = await addMember(f.db, f.org.id, "member");
    await expect(checkEndpoint(f.db, f.gateway, member.id, f.org.id, cred.id)).rejects.toThrow();
  });

  test("a new key for an endpoint clears its models' tests: the old key's answers don't vouch for it", async () => {
    f = await setup({ reply: () => ({ chunks: [], toolUses: [{ name: "report_status", input: { ok: true } }] }) });
    const cred = await addEndpoint(f, [{ id: "tools" }]);
    await checkEndpoint(f.db, f.gateway, f.owner.id, f.org.id, cred.id);
    expect(await checkCredential(f.db, f.gateway, f.owner.id, f.org.id, cred.id)).toBe("ok");
    await rotateCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, cred.id, { apiKey: "gw-key-7654321" });
    const [saved] = (await listCredentials(f.db, f.owner.id, f.org.id)).filter((c) => c.id === cred.id);
    expect(saved?.endpoint).toMatchObject({ baseURL: "https://gw.example/v1", models: [{ id: "tools" }] });
    expect(saved?.endpoint?.models[0]?.check).toBeUndefined();
    expect(await checkCredential(f.db, f.gateway, f.owner.id, f.org.id, cred.id)).toBe("unchecked");
  });
});
