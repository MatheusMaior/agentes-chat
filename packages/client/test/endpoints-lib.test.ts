import { describe, expect, test } from "bun:test";
import type { Credential, Model } from "../src/api/types";
import {
  checksInOrder,
  draftOfEndpoint,
  emptyEndpointDraft,
  endpointAddressLooksValid,
  endpointModelsOf,
  endpointReady,
  modelsShown,
  modelUnpriced,
  parsePrice,
  pricesProblem,
  withChecks,
  withListedModels,
  withoutModel,
  withTypedModel,
} from "../src/lib/endpoints";
import { keyRuns, modelChoices, modelOnKey } from "../src/lib/providers";

describe("the endpoint form", () => {
  test("a search shows the models ticked when it began first, whatever is typed, then the others that match", () => {
    const models = ["qwen-8b", "deepseek-v4", "qwen-32b", "kimi-k2"].map((id) => ({ id }));
    const pinned = new Set(["deepseek-v4"]);
    expect(modelsShown(models, " QWEN ", pinned).map((m) => m.id)).toEqual(["deepseek-v4", "qwen-8b", "qwen-32b"]);
    expect(modelsShown(models, "", pinned).map((m) => m.id)).toEqual(["deepseek-v4", "qwen-8b", "qwen-32b", "kimi-k2"]);
    expect(modelsShown(models, "zzz", new Set())).toEqual([]);
  });

  test("a save's tests go into the key's models, as the server keeps them", () => {
    const key: Pick<Credential, "id" | "endpoint"> = {
      id: "k",
      endpoint: { style: "openai", baseURL: "https://api.example.com/v1", models: [{ id: "a" }, { id: "b" }] },
    };
    const bare: Pick<Credential, "id" | "endpoint"> = { id: "k" };
    expect(withChecks(key, [{ model: "b", check: "ok" }]).endpoint?.models).toEqual([
      { id: "a" },
      { id: "b", check: "ok" },
    ]);
    expect(withChecks(bare, [{ model: "b", check: "ok" }])).toEqual({ id: "k" });
  });

  test("a model taken off leaves the others as they were", () => {
    const d = withListedModels(emptyEndpointDraft(), [{ id: "a" }, { id: "b" }]);
    expect(withoutModel(d, "a").models.map((m) => m.id)).toEqual(["b"]);
    expect(d.models).toHaveLength(2);
  });

  test("listed models start off, typed ones on; a typed id that isn't one is refused", () => {
    let d = withListedModels({ ...emptyEndpointDraft(), name: "GW", baseURL: "https://gw.example/v1" }, [
      { id: "a" },
      { id: "b" },
    ]);
    expect(d.models.map((m) => [m.id, m.on])).toEqual([
      ["a", false],
      ["b", false],
    ]);
    expect(endpointReady(d)).toBe(false);
    expect(withTypedModel(d, "bad id")).toBeNull();
    d = withTypedModel(d, " b ") ?? d;
    d = withTypedModel(d, "c:7b") ?? d;
    expect(d.models.filter((m) => m.on).map((m) => m.id)).toEqual(["b", "c:7b"]);
    // Listing again keeps what was chosen.
    d = withListedModels(d, [{ id: "b" }, { id: "d" }]);
    expect(d.models.map((m) => m.id)).toEqual(["a", "b", "c:7b", "d"]);
    expect(endpointReady(d)).toBe(true);
  });

  test("Reads images starts as the list says, and a model already there keeps its own", () => {
    let d = withListedModels(emptyEndpointDraft(), [
      { id: "eyes", images: true },
      { id: "text", images: false },
      { id: "quiet" },
    ]);
    expect(d.models.map((m) => [m.id, m.images])).toEqual([
      ["eyes", true],
      ["text", false],
      ["quiet", false],
    ]);
    d = { ...d, models: d.models.map((m) => (m.id === "eyes" ? { ...m, images: false } : m)) };
    d = withListedModels(d, [{ id: "eyes", images: true }]);
    expect(d.models.find((m) => m.id === "eyes")?.images).toBe(false);
  });

  test("on an Anthropic-compatible endpoint a Claude model the list says nothing of starts reading images, and stays so when saved", () => {
    const anthropic = { ...emptyEndpointDraft(), style: "anthropic" as const };
    const typed = withTypedModel(anthropic, "global.anthropic.claude-opus-5-5");
    const d =
      typed &&
      withListedModels(typed, [
        { id: "claude-haiku-5-5" },
        { id: "claude-sonnet-5-5", images: false },
        { id: "kimi-k2.5" },
      ]);
    expect(d?.models.map((m) => [m.id, m.images])).toEqual([
      ["global.anthropic.claude-opus-5-5", true],
      ["claude-haiku-5-5", true],
      ["claude-sonnet-5-5", false],
      ["kimi-k2.5", false],
    ]);
    // An OpenAI-compatible one is never assumed to.
    expect(withTypedModel(emptyEndpointDraft(), "claude-opus-5-5")?.models[0]?.images).toBe(false);
    // A row saved before the switch existed, edited for its price: still on. The admin's off stays off.
    const saved = draftOfEndpoint("Bedrock", {
      style: "anthropic",
      baseURL: "https://gw.example/anthropic",
      models: [{ id: "global.anthropic.claude-sonnet-5-5" }, { id: "claude-haiku-5-5", images: false }],
    });
    expect(endpointModelsOf(saved)?.map((m) => [m.id, m.images])).toEqual([
      ["global.anthropic.claude-sonnet-5-5", true],
      ["claude-haiku-5-5", false],
    ]);
  });

  test("prices: both or neither, a comma reads as a point, junk is refused", () => {
    expect(parsePrice("")).toBeUndefined();
    expect(parsePrice("0,5")).toBe(0.5);
    expect(parsePrice("1.25")).toBe(1.25);
    expect(parsePrice("-1")).toBeNull();
    expect(parsePrice("abc")).toBeNull();
    expect(pricesProblem({ input: "1", output: "" })).toBe("both");
    expect(pricesProblem({ input: "x", output: "1" })).toBe("invalid");
    const d = {
      models: [
        { id: "a", on: true, input: "1", output: "2", images: true },
        { id: "b", on: true, input: "", output: "", images: false },
        { id: "c", on: false, input: "x", output: "", images: false },
      ],
    };
    expect(endpointModelsOf(d)).toEqual([
      { id: "a", prices: { input: 1, output: 2 }, images: true },
      { id: "b", images: false },
    ]);
    expect(endpointModelsOf({ models: [{ id: "a", on: true, input: "1", output: "", images: false }] })).toBeNull();
    expect(endpointModelsOf({ models: [] })).toBeNull();
  });

  test("an address worth sending; a saved endpoint back in the form; results in the form's order", () => {
    expect(endpointAddressLooksValid("http://localhost:11434/v1")).toBe(true);
    expect(endpointAddressLooksValid("gw.example")).toBe(false);
    const d = draftOfEndpoint("GW", {
      style: "anthropic",
      baseURL: "https://gw.example/anthropic",
      models: [{ id: "x", prices: { input: 1, output: 3 }, images: true }, { id: "y" }],
    });
    expect(d.models).toEqual([
      { id: "x", on: true, input: "1", output: "3", images: true },
      { id: "y", on: true, input: "", output: "", images: false },
    ]);
    expect(
      checksInOrder(d, [
        { model: "y", check: "failed", error: "nope" },
        { model: "x", check: "ok" },
      ]).map((c) => c.model),
    ).toEqual(["x", "y"]);
  });
});

describe("endpoint models in the pickers", () => {
  const cred = (id: string, provider = "custom"): Credential => ({
    id,
    provider,
    label: "GW",
    keyHint: "",
    createdAt: "2026-11-04T00:00:00Z",
    revokedAt: null,
  });
  const models: Model[] = [
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      provider: "anthropic",
      inputUsdPerMTok: 2,
      outputUsdPerMTok: 10,
    },
    {
      id: "custom:c1:llama",
      label: "llama",
      provider: "custom",
      inputUsdPerMTok: 0,
      outputUsdPerMTok: 0,
      endpoint: { credentialId: "c1", name: "OpenGateway" },
      unpriced: true,
    },
    {
      id: "custom:c2:other",
      label: "other",
      provider: "custom",
      inputUsdPerMTok: 0,
      outputUsdPerMTok: 0,
      endpoint: { credentialId: "c2", name: "Elsewhere" },
    },
  ];

  test("under the endpoint's name, only this workspace's live endpoints", () => {
    const groups = modelChoices(models, [cred("c1"), cred("k", "anthropic")], false);
    expect(groups.map(([g]) => g)).toEqual(["anthropic", "OpenGateway"]);
    expect(groups[1]?.[1][0]?.available).toBe(true);
    expect(modelChoices(models, [{ ...cred("c1"), revokedAt: "2026-11-04T00:00:00Z" }], false).map(([g]) => g)).toEqual(
      ["anthropic"],
    );
  });

  test("a model a key lists before the catalog has it shows only in a workspace with that key", () => {
    const listed = {
      id: "claude-zephyr-6",
      label: "claude-zephyr-6",
      provider: "anthropic",
      inputUsdPerMTok: 10,
      outputUsdPerMTok: 50,
      estimated: true,
      listedBy: ["k"],
    };
    const ids = (keys: Parameters<typeof modelChoices>[1]) =>
      modelChoices([listed], keys, true).flatMap(([, list]) => list.map((c) => c.model.id));
    expect(ids([cred("k", "anthropic")])).toEqual(["claude-zephyr-6"]);
    expect(ids([cred("other", "anthropic")])).toEqual([]);
  });

  test("an endpoint's model runs on its own key only; the budget's note for an unpriced one", () => {
    expect(keyRuns(cred("c1"), "custom:c1:llama", models)).toBe(true);
    expect(keyRuns(cred("c1"), "auto", models)).toBe(false);
    expect(keyRuns(cred("k", "anthropic"), "auto", models)).toBe(true);
    expect(keyRuns(cred("c2"), "custom:c1:llama", models)).toBe(false);
    expect(modelUnpriced(models, "custom:c1:llama")).toBe(true);
    expect(modelUnpriced(models, "custom:c2:other")).toBe(false);
    expect(modelUnpriced(undefined, "custom:c1:llama")).toBe(false);
  });

  test("the model a key saves with: an endpoint's own, never Automático, keeping a pinned one it offers", () => {
    // Real credential ids: only these parse as `custom:<credential>:<model>`.
    const a = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const b = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
    const endpointKey = (id: string, own: { id: string; check?: "ok" | "no_tools" | "failed" }[]): Credential => ({
      ...cred(id),
      endpoint: { style: "openai", baseURL: "https://gw.example/v1", models: own },
    });
    const listed: Model[] = [
      ...models,
      { ...models[1], id: `custom:${a}:llama`, endpoint: { credentialId: a, name: "OpenGateway" } } as Model,
      { ...models[1], id: `custom:${b}:first`, endpoint: { credentialId: b, name: "Elsewhere" } } as Model,
      { ...models[1], id: `custom:${b}:llama`, endpoint: { credentialId: b, name: "Elsewhere" } } as Model,
    ];
    // A model that already runs on the key is left alone.
    expect(modelOnKey(cred(a), `custom:${a}:llama`, listed)).toEqual({});
    expect(modelOnKey(cred("k", "anthropic"), "auto", listed)).toEqual({});
    // Another line's model: Automático on a catalog key (it follows the key), the endpoint's own on an endpoint key.
    expect(modelOnKey(cred("k", "anthropic"), `custom:${a}:llama`, listed)).toEqual({ model: "auto" });
    expect(modelOnKey(endpointKey(b, [{ id: "other" }]), `custom:${a}:llama`, listed)).toEqual({
      model: `custom:${b}:other`,
    });
    // A pinned model this endpoint offers too stays, even when it isn't the one it would pick.
    expect(
      modelOnKey(endpointKey(b, [{ id: "first", check: "ok" }, { id: "llama" }]), `custom:${a}:llama`, listed),
    ).toEqual({ model: `custom:${b}:llama` });
    // The key without its endpoint: the models listed for it, the pinned one kept there too.
    expect(modelOnKey(cred(b), `custom:${a}:llama`, listed)).toEqual({ model: `custom:${b}:llama` });
    expect(modelOnKey(cred(b), "claude-sonnet-5-5", listed)).toEqual({ model: `custom:${b}:first` });
    // Nothing known of its models: Automático, which the server pins to one of the endpoint's.
    expect(modelOnKey(cred(b), "claude-sonnet-5-5", models)).toEqual({ model: "auto" });
    // Best last test first: ok, then never tested, then no tools, then failed.
    const pick = (own: { id: string; check?: "ok" | "no_tools" | "failed" }[]) =>
      modelOnKey(endpointKey(b, own), "auto", listed);
    expect(
      pick([
        { id: "slow", check: "failed" },
        { id: "good", check: "ok" },
      ]),
    ).toEqual({ model: `custom:${b}:good` });
    expect(pick([{ id: "slow", check: "failed" }, { id: "new" }])).toEqual({ model: `custom:${b}:new` });
    expect(
      pick([
        { id: "slow", check: "failed" },
        { id: "chat", check: "no_tools" },
      ]),
    ).toEqual({ model: `custom:${b}:chat` });
  });
});
