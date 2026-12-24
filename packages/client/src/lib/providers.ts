import { customModelId, endpointModelId, parseCustomModel } from "@agenteschat/providers/catalog";
import type { TFunction } from "i18next";
import type { AiStatus, Credential, Model } from "../api/types";
import { CUSTOM_PROVIDER } from "./endpoints";
import { keepWhole } from "./format";
import { serverHost } from "./server";

interface ProviderEntry {
  id: string;
  label: string;
  /** How its keys start, as the key field's example; none where the provider publishes no prefix. */
  placeholder?: string;
  /** What its keys look like: only to catch paste mistakes (loose where the provider publishes no format). */
  pattern: RegExp;
  /** Where the provider hands out keys. */
  site: string;
  /** Where credit is added at the provider, where it has a page of its own for that. */
  credit?: string;
  /** It also sells coding plans, whose keys only work in coding tools. */
  plans?: boolean;
  /** Its name is masculine in Portuguese ("do Claude", "do Gemini"); the others are feminine ("da OpenAI"). */
  masculine?: boolean;
  /** Its free tier lets the provider use what is sent: billing should be on. */
  billing?: boolean;
  /** It passes what is sent on to the company that makes or hosts the model, under its own privacy terms. */
  privacy?: boolean;
}

/**
 * Model providers the workspace can bring a key for, the most used first, the same ids as the backend catalog
 * (`packages/providers/src/catalog.ts`). The server validates keys for real.
 */
export const PROVIDERS = [
  {
    id: "anthropic",
    label: "Claude",
    placeholder: "sk-ant-…",
    pattern: /^sk-ant-[A-Za-z0-9_-]{16,}$/,
    site: "platform.claude.com/settings/keys",
    credit: "platform.claude.com/settings/billing",
    masculine: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    placeholder: "sk-…",
    pattern: /^sk-(?!ant-|or-)[A-Za-z0-9_-]{16,}$/,
    site: "platform.openai.com/api-keys",
    credit: "platform.openai.com/settings/organization/billing/overview",
  },
  {
    id: "gemini",
    label: "Gemini",
    placeholder: "AQ.…",
    // AI Studio's keys: "AQ." since 2026-05-28 (bound to a service account), "AIza" before.
    pattern: /^(?:AQ\.[A-Za-z0-9._-]{20,}|AIza[A-Za-z0-9_-]{30,})$/,
    site: "aistudio.google.com/api-keys",
    masculine: true,
    billing: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    placeholder: "sk-or-v1-…",
    pattern: /^sk-or-v\d+-[A-Za-z0-9]{32,}$/,
    site: "openrouter.ai/keys",
    credit: "openrouter.ai/settings/credits",
    privacy: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    placeholder: "sk-…",
    pattern: /^sk-[A-Za-z0-9]{16,}$/,
    site: "platform.deepseek.com/api_keys",
    credit: "platform.deepseek.com/top_up",
  },
  {
    id: "moonshot",
    label: "Kimi",
    placeholder: "sk-…",
    pattern: /^sk-[A-Za-z0-9]{16,}$/,
    site: "platform.kimi.ai/console/api-keys",
    plans: true,
  },
  {
    id: "zai",
    label: "Z.ai",
    pattern: /^(?!sk-|AQ\.|AIza)[A-Za-z0-9._-]{16,}$/,
    site: "z.ai/manage-apikey/apikey-list",
    plans: true,
  },
  {
    id: "minimax",
    label: "MiniMax",
    // `sk-cp-` keys are its coding plan's.
    pattern: /^(?!sk-ant-|sk-cp-|sk-or-|AQ\.|AIza)[A-Za-z0-9._-]{16,}$/,
    site: "platform.minimax.io/user-center/basic-information/interface-key",
    plans: true,
  },
  {
    id: "commandcode",
    label: "Command Code",
    placeholder: "user_…",
    pattern: /^user_[A-Za-z0-9_-]{16,}$/,
    site: "commandcode.ai/settings/keys",
    privacy: true,
  },
] as const satisfies readonly ProviderEntry[];

export type ProviderId = (typeof PROVIDERS)[number]["id"];

/**
 * A provider's entry by its id, or by its label (run errors name the provider by label); undefined for one
 * this client doesn't know (it then shows what it was given).
 */
export const providerOf = (id: string): ProviderEntry | undefined =>
  PROVIDERS.find((p) => p.id === id || p.label === id);
export const providerLabel = (id: string) => providerOf(id)?.label ?? id;

/** The maker of what an agent thinks with, by name; null with none to say: a workspace's own endpoint has no maker. */
export const makerName = (maker: string | null | undefined) =>
  maker && maker !== CUSTOM_PROVIDER ? providerLabel(maker) : null;

type NamedKey = Pick<Credential, "label" | "provider"> & Partial<Pick<Credential, "endpoint">>;

/** A saved key in a sentence: a workspace endpoint by its own name ("Gateway Sul"), any other by its provider's. */
export const keyName = (key: NamedKey) => (key.provider === CUSTOM_PROVIDER ? key.label : providerLabel(key.provider));

/** Where a saved key's calls go, in its line: an endpoint's host ("api.example.com"), else its provider's name. */
export const keySource = (key: NamedKey) =>
  key.endpoint ? serverHost(key.endpoint.baseURL) : providerLabel(key.provider);

/**
 * A saved key's line under its name: "Claude · termina em 1a2b", "api.example.com · termina em 1a2b" for an endpoint,
 * or only "termina em 1a2b" when its name is already the provider's (a key named after nothing else, as most are),
 * never "Claude" over "Claude · …". A key-less endpoint (a local server) says only where it is.
 */
export const keyLine = (t: TFunction, key: NamedKey & Pick<Credential, "keyHint" | "copies">) =>
  [
    !key.keyHint && key.endpoint
      ? keySource(key)
      : keyNamedAfterProvider(key)
        ? t("vault.item.endsIn", { hint: key.keyHint })
        : t("newAgent.otherKeyDesc", { provider: keySource(key), hint: key.keyHint }),
    keyCopiesLine(t, key),
  ]
    .filter(Boolean)
    .join(" · ");

/** "4 cópias iguais" on the row that stands for a key saved more than once (`copies` others), else nothing. */
const keyCopiesLine = (t: TFunction, key: Pick<Credential, "copies">) =>
  key.copies ? t("settings.keyCopies", { count: key.copies + 1 }) : "";

type FactsKey = NamedKey & Pick<Credential, "keyHint"> & Partial<Pick<Credential, "copies">>;

/** What tells one key from another: whether agents start on it, where an endpoint's calls go or how it ends, its copies. */
export const keyDetails = (t: TFunction, key: FactsKey, isDefault: boolean) =>
  [
    isDefault ? t("settings.default") : "",
    key.endpoint ? keySource(key) : t("settings.keyEndsIn", { hint: key.keyHint }),
    keyCopiesLine(t, key),
  ]
    .filter(Boolean)
    .map(keepWhole)
    .join(" · ");

/** A key's facts under its name in the one list of AIs (IA e uso › Contas): what it is, then `keyDetails`. */
export const keyFacts = (t: TFunction, key: FactsKey, isDefault: boolean) =>
  `${t("aiHub.apiKey")} · ${keyDetails(t, key, isDefault)}`;

/** The keys a list shows: live ones, a key saved more than once as its one row (`copyOf` rows left out). */
export const shownKeys = <K extends Pick<Credential, "revokedAt" | "copyOf">>(keys: readonly K[]) =>
  keys.filter((k) => !k.revokedAt && !k.copyOf);

/**
 * A saved key can think: a provider's once saved (the save tried it), an endpoint's once one of its models answered a
 * test, with tools or without (ADR 0146).
 */
export const keyThinks = (key: Pick<Credential, "provider"> & Partial<Pick<Credential, "endpoint">>) =>
  key.provider !== CUSTOM_PROVIDER ||
  (key.endpoint?.models ?? []).some((m) => m.check === "ok" || m.check === "no_tools");

/**
 * Whom a key just saved for every agent reaches. Agents without an AI of their own think with the workspace's default
 * key, or with the newest key while there is none. `all`: this one is that key now. `make`: the default can't think and
 * this one can, so it should become the default. `other`: they still think with the default, named.
 */
export function savedKeyReach(
  saved: Credential,
  keys: readonly Credential[],
  defaultId: string | null | undefined,
): { kind: "all" } | { kind: "make"; other: string } | { kind: "other"; other: string } {
  const current = keys.find((k) => k.id === defaultId && !k.revokedAt);
  if (!current || current.id === saved.id) return { kind: "all" };
  if (!keyThinks(current) && keyThinks(saved)) return { kind: "make", other: current.label };
  return { kind: "other", other: current.label };
}
/** A key whose name is only its provider's ("Claude"): a line under it needn't say the provider again. */
const keyNamedAfterProvider = (key: Pick<Credential, "label" | "provider">) =>
  key.label.trim().toLocaleLowerCase() === providerLabel(key.provider).toLocaleLowerCase();
export const isProviderId = (id: string): id is ProviderId => PROVIDERS.some((p) => p.id === id);
export const keyLooksValid = (provider: ProviderId, key: string) =>
  (providerOf(provider)?.pattern ?? /.{8,}/).test(key.trim());

/**
 * The providers whose keys look like this one. Often several (any `sk-` key could be OpenAI's, DeepSeek's,
 * Kimi's or MiniMax's), so the person says which instead of the app guessing.
 */
export const providersForKey = (key: string) => PROVIDERS.filter((p) => p.pattern.test(key.trim()));

/** Whose a pasted key is: the one provider whose keys look like it, else the one asked for, else the first that fits. */
export function providerGuess(key: string | undefined, asked?: string): ProviderId {
  const fits = key ? providersForKey(key) : [];
  const guess = (fits.length === 1 ? fits[0]?.id : undefined) ?? asked ?? fits[0]?.id;
  return guess && isProviderId(guess) ? guess : "anthropic";
}

/**
 * The ⓘ on the key panel's first step, web and phone: for a maker that also sells coding plans, where a plan's key
 * goes; for one whose free tier may use what is sent, to turn on billing; for one that passes calls on, who it
 * passes them to (that text takes `{ provider: label }`).
 */
export const keyStepHint = (p: ProviderEntry) =>
  p.plans
    ? "connectAi.key.notPlan"
    : p.billing
      ? "connectAi.key.billing"
      : p.privacy
        ? "connectAi.key.privacy"
        : undefined;

/** Live keys per provider. */
/** A workspace key as far as which models it makes usable goes (`AgentBrain.keys` has no `revokedAt`: live ones only). */
type KeyLike = Pick<Credential, "id" | "provider"> & { revokedAt?: string | null };

export function providersWithKeys(credentials: readonly KeyLike[]) {
  return new Set(credentials.filter((c) => !c.revokedAt).map((c) => c.provider as string));
}

export interface ModelChoice {
  model: Model;
  available: boolean;
}

/**
 * Models grouped by provider, each marked usable or not. Uses `model.available`
 * when the server sends it (expected on `GET …/models`); until then a model is
 * usable when the workspace has a key for its provider, or, for Claude, when the
 * platform key is on (the only one a server offers). A long list's models the
 * workspace can't use are left out: only its good picks show, to say a key opens them.
 */
export function modelChoices(models: Model[], credentials: readonly KeyLike[], platform: boolean) {
  const withKey = providersWithKeys(credentials);
  const live = new Set(credentials.filter((c) => !c.revokedAt).map((c) => c.id));
  const groups = new Map<string, ModelChoice[]>();
  for (const model of models) {
    // A workspace endpoint's models (ADR 0146), under its name: only this workspace's, only while its key lives.
    const group = model.endpoint?.name ?? model.provider;
    const available =
      model.available ??
      (model.endpoint
        ? live.has(model.endpoint.credentialId)
        : model.listedBy
          ? model.listedBy.some((id) => live.has(id))
          : withKey.has(model.provider) || (platform && model.provider === "anthropic"));
    if ((model.pick === false || model.endpoint || model.listedBy) && !available) continue;
    groups.set(group, [...(groups.get(group) ?? []), { model, available }]);
  }
  return [...groups.entries()];
}

/** The ids of the models `modelChoices` marks usable. */
export const usableModels = (choices: ReturnType<typeof modelChoices>) =>
  new Set(choices.flatMap(([, list]) => list.filter((c) => c.available).map((c) => c.model.id)));

/**
 * "Automático": the value an agent's model, a computer brain's model or
 * its effort holds when each run picks them (the server's `auto-model.ts`).
 */
export const AUTO = "auto";
export const isAuto = (value: string | null | undefined) => value === AUTO;

/** A workspace key runs this agent model: Automático (it follows the key), or one of the key's provider's. */
export const keyRuns = (
  key: Pick<Credential, "id" | "provider">,
  model: string | undefined,
  models: readonly Model[],
) =>
  (isAuto(model) ? key.provider !== "custom" : false) ||
  models.some(
    (m) => m.id === model && m.provider === key.provider && (!m.endpoint || m.endpoint.credentialId === key.id),
  );

/** A key as the connect flows hold it: its endpoint's models, each with the last test of it (`custom` only). */
type KeyWithEndpoint = Pick<Credential, "id" | "provider"> & Partial<Pick<Credential, "endpoint">>;

/**
 * What a connect flow saves as the agent's model with this key: nothing while the key runs the model it had, Automático
 * for a catalog key, and for a workspace endpoint one of its own models — an endpoint has no tiers (ADR 0146), and
 * Automático on its key fails every run as no AI. A pinned model stays when the endpoint being connected offers it too,
 * so switching between endpoints doesn't lose it; otherwise the server's own pick (`endpointModelId`).
 */
export function modelOnKey(key: KeyWithEndpoint, model: string | undefined, models: readonly Model[]) {
  if (keyRuns(key, model, models)) return {};
  if (key.provider !== "custom") return { model: AUTO };
  const own =
    key.endpoint?.models ??
    models
      .filter((m) => m.endpoint?.credentialId === key.id)
      .flatMap((m) => {
        const id = parseCustomModel(m.id)?.model;
        return id ? [{ id }] : [];
      });
  const pinned = model ? parseCustomModel(model)?.model : undefined;
  if (pinned && own.some((m) => m.id === pinned)) return { model: customModelId(key.id, pinned) };
  // Nothing known of the endpoint's models: Automático, which the server pins to one of them on save.
  return { model: endpointModelId(key.id, own) ?? AUTO };
}

/**
 * Whose API an agent's model runs on: the model's provider; for Automático, the one provider the workspace can use
 * (undefined when it can use several, or the model is unknown).
 */
export function apiProviderOf(model: string | null | undefined, models: readonly Model[]): string | undefined {
  if (!isAuto(model)) return models.find((m) => m.id === model)?.provider;
  const usable = new Set(models.filter((m) => m.available).map((m) => m.provider));
  return usable.size === 1 ? [...usable][0] : undefined;
}

/** The maker of the key an agent on Automático thinks with, as the AI status says (none while it can't think). */
export const autoMakerOf = (
  status: { agents: readonly Pick<AiStatus["agents"][number], "agentId" | "provider">[] } | undefined,
  agentId: string,
) => status?.agents.find((a) => a.agentId === agentId)?.provider;

/**
 * What an agent on an API key thinks with, by name: its model ("Sonnet 5.5"), or on Automático the maker of the key it
 * runs on (`autoMakerOf`: "Claude"), the way the right hand's panel names its key. "Automático" only while no key is
 * known, or on a workspace's own endpoint. `label`: the model's label in the catalog.
 */
export const apiModelName = (t: TFunction, model: string, label: string | undefined, maker: string | undefined) =>
  isAuto(model) ? (makerName(maker) ?? t("brain.auto.label")) : (label ?? model);

/** Automático's sizes and the server's own tier rule (`modelForTier`): a tier's default reads as the one that runs. */
export { MODEL_TIERS, nearestTier } from "@agenteschat/providers/catalog";
