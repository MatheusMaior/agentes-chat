import {
  DATED,
  familyPriceRow,
  isNewerModel,
  isOlderModelLine,
  LONG_CACHE_WRITE,
  listedModels,
  MODEL_CATALOG,
  type ModelInfo,
  REASONING_EFFORTS,
  type TokenPrices,
} from "./catalog";
import { cappedJson } from "./custom";
import { ensureOpenRouterModels } from "./openrouter";
import { type ListedProvider, listedProviderOf } from "./provider-models";

/**
 * Public price lists read with no key, so a model released after this version runs on the platform key once its prices
 * are agreed (`agreedPrice`). Only these addresses are ever fetched, beside OpenRouter's own list (`openrouter.ts`).
 */
export const MODELS_DEV_URL = "https://models.dev/api.json";
export const LITELLM_PRICES_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

const READ_TIMEOUT_MS = 30_000;
/** Each list was about 7 MB on 2026-12-21. */
const MAX_BYTES = 20_000_000;
/** Same sanity ceiling as OpenRouter's (US$ 0.01 a token), in nano-USD. */
const MAX_NANO = 10_000_000;

/** One list's word on a model, under the provider's own id. */
export interface FeedModel {
  prices: TokenPrices;
  /** Prices that change with the prompt's length, a time or a cache length one row can't hold: never agreed. */
  tiered?: true;
  label?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  efforts?: string[];
  reasoning?: true;
  structuredOutput?: false;
}
export type Feed = Map<string, FeedModel>;

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null);
const positive = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined);

/**
 * A price in nano-USD per token from `v` in USD per `per` tokens, to the nearest nano-USD (prices are whole nano-USD
 * here, as in the catalog); undefined when the list gives none, null when what it gives is no sane price.
 */
function nanoOf(v: unknown, per: number): number | null | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  // Rounded to a thousandth of a nano-USD first, so float noise in a decimal doesn't tip a half the wrong way.
  const nano = Math.round(Math.round((v * 1e12) / per) / 1000);
  return nano <= MAX_NANO ? nano : null;
}

/**
 * Whether every catalog row of `provider` charges `price` at the input's rate: only then is a list that gives no such
 * price read as input's, the way the catalog prices it. Anthropic's cache writes, for one, never are.
 */
const atInputRate = (provider: ListedProvider, price: "cacheRead" | "cacheWrite") => {
  const rows = Object.values(MODEL_CATALOG).filter((m) => m.provider === provider);
  return rows.length > 0 && rows.every((m) => m.prices[price] === m.prices.input);
};

/**
 * Input and output must be priced (and not free). A cache price the list lacks is input's only where `atInputRate`;
 * else, or when any price it gives is no sane one, the list doesn't price the model at all.
 */
function pricesOf(
  provider: ListedProvider,
  input: number | null | undefined,
  output: number | null | undefined,
  cacheRead: number | null | undefined,
  cacheWrite: number | null | undefined,
): TokenPrices | undefined {
  if (!input || !output || cacheRead === null || cacheWrite === null) return undefined;
  const read = cacheRead ?? (atInputRate(provider, "cacheRead") ? input : undefined);
  const write = cacheWrite ?? (atInputRate(provider, "cacheWrite") ? input : undefined);
  if (read === undefined || write === undefined) return undefined;
  return { input, output, cacheRead: read, cacheWrite: write };
}

/** Whether `id` is one of `provider`'s chat models of a current line (`listedProviderOf`), not a dated copy. */
function ownId(provider: ListedProvider, id: string) {
  return listedProviderOf(id) === provider && !DATED.test(id) && !isOlderModelLine(provider, id);
}

const MODELS_DEV_PROVIDERS: Record<string, ListedProvider> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "gemini",
  deepseek: "deepseek",
  moonshotai: "moonshot",
  minimax: "minimax",
};

/** models.dev's cost keys that are one flat price each; `reasoning` is one only at output's (we bill it as output). */
const MODELS_DEV_FLAT = new Set(["input", "output", "cache_read", "cache_write", "input_audio", "output_audio"]);
/** Whether a models.dev `cost` is one flat number per price: tiers, a long-context price or any other key isn't. */
const flatCost = (cost: Raw) =>
  Object.entries(cost).every(
    ([k, v]) => typeof v === "number" && (MODELS_DEV_FLAT.has(k) || (k === "reasoning" && v === cost.output)),
  );

/** models.dev's `api.json`: `{ [provider]: { models: { [id]: { name, cost (USD per million), limit, … } } } }`. */
export function parseModelsDev(body: unknown): Feed {
  const out: Feed = new Map();
  for (const [key, provider] of Object.entries(MODELS_DEV_PROVIDERS)) {
    for (const [id, value] of Object.entries(obj(obj(obj(body)?.[key])?.models) ?? {})) {
      const m = obj(value);
      const cost = obj(m?.cost);
      if (!m || !cost || !ownId(provider, id)) continue;
      const prices = pricesOf(
        provider,
        nanoOf(cost.input, 1e6),
        nanoOf(cost.output, 1e6),
        nanoOf(cost.cache_read, 1e6),
        nanoOf(cost.cache_write, 1e6),
      );
      if (!prices) continue;
      const limit = obj(m.limit);
      const efforts = (Array.isArray(m.reasoning_options) ? m.reasoning_options : [])
        .map(obj)
        .find((o) => o?.type === "effort")?.values;
      const listed = Array.isArray(efforts) ? REASONING_EFFORTS.filter((e) => efforts.includes(e)) : [];
      out.set(id, {
        prices,
        ...(flatCost(cost) ? {} : { tiered: true as const }),
        ...(typeof m.name === "string" && m.name.trim() && m.name.length <= 120 ? { label: m.name.trim() } : {}),
        ...(positive(limit?.context) ? { contextWindow: positive(limit?.context) } : {}),
        ...(positive(limit?.output) ? { maxOutputTokens: positive(limit?.output) } : {}),
        ...(listed.length > 0 ? { efforts: listed } : {}),
        ...(m.reasoning === true && listed.length > 0 ? { reasoning: true as const } : {}),
        ...(m.structured_output === false ? { structuredOutput: false as const } : {}),
      });
    }
  }
  return out;
}

const LITELLM_PROVIDERS = new Set<string>(["anthropic", "openai", "gemini", "deepseek", "moonshot", "minimax"]);
/**
 * A price for long prompts (`…_above_200k_tokens`) or a long cache (`…_above_12hr`) one row can't hold. A key ending
 * in `_pricing` (`scheduled_pricing`, a price from a date on; `off_peak_pricing`, hours at another price) is never one
 * flat price either.
 */
const LITELLM_TIER = /_above_(\d+k_tokens|\d+hr)/;
const HOUR_WRITE = "cache_creation_input_token_cost_above_1hr";

/** LiteLLM's `model_prices_and_context_window.json`: `{ [id or provider/id]: { litellm_provider, mode, …_cost_per_token } }`. */
export function parseLiteLLM(body: unknown): Feed {
  const out: Feed = new Map();
  for (const [key, value] of Object.entries(obj(body) ?? {})) {
    const m = obj(value);
    const provider = m?.litellm_provider;
    if (!m || typeof provider !== "string" || !LITELLM_PROVIDERS.has(provider) || m.mode !== "chat") continue;
    const id = key.startsWith(`${provider}/`) ? key.slice(provider.length + 1) : key;
    if (!ownId(provider as ListedProvider, id) || out.has(id)) continue;
    const prices = pricesOf(
      provider as ListedProvider,
      nanoOf(m.input_cost_per_token, 1),
      nanoOf(m.output_cost_per_token, 1),
      nanoOf(m.cache_read_input_token_cost, 1),
      nanoOf(m.cache_creation_input_token_cost, 1),
    );
    if (!prices) continue;
    // A 1-hour cache write is charged at `LONG_CACHE_WRITE` × input here (`tokensCost`); any other rate can't be held.
    const hour = m[HOUR_WRITE];
    const tiered =
      Object.keys(m).some(
        (k) => (k !== HOUR_WRITE && k.includes("cost") && LITELLM_TIER.test(k)) || k.endsWith("_pricing"),
      ) ||
      (hour !== undefined && nanoOf(hour, 1) !== LONG_CACHE_WRITE * prices.input);
    out.set(id, {
      prices,
      ...(tiered ? { tiered: true as const } : {}),
      ...(positive(m.max_input_tokens) ? { contextWindow: positive(m.max_input_tokens) } : {}),
      ...(positive(m.max_output_tokens) ? { maxOutputTokens: positive(m.max_output_tokens) } : {}),
    });
  }
  return out;
}

const OPENROUTER_VENDORS: Record<string, ListedProvider> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "gemini",
  deepseek: "deepseek",
  moonshotai: "moonshot",
  minimax: "minimax",
};

/**
 * OpenRouter's list as this process last read it (`parseOpenRouterModels`), under the providers' own ids: its Claude
 * ids are dotted (`anthropic/claude-opus-9.1` is `claude-opus-9-1`). Its parse folds timed prices into the highest
 * (`variablePrices`) and keeps long-prompt ones apart (`longContext`): a model with either is counted as tiered. Its parse also reads a missing cache price as
 * input's, so a cache price at input's rate where the provider never charges one so (`atInputRate`) counts as none.
 */
export function openRouterFeed(models: readonly [string, ModelInfo][] = listedModels()): Feed {
  const out: Feed = new Map();
  for (const [id, info] of models) {
    if (info.provider !== "openrouter") continue;
    const [vendor, name] = id.split("/");
    const provider = OPENROUTER_VENDORS[vendor ?? ""];
    if (!provider || !name) continue;
    const own = provider === "anthropic" ? name.replaceAll(".", "-") : name;
    if (!ownId(provider, own)) continue;
    const p = info.prices;
    const unpriced = (price: "cacheRead" | "cacheWrite") => p[price] === p.input && !atInputRate(provider, price);
    if (unpriced("cacheRead") || unpriced("cacheWrite")) continue;
    out.set(own, { prices: p, ...(info.longContext || info.variablePrices ? { tiered: true as const } : {}) });
  }
  return out;
}

const samePrices = (a: TokenPrices, b: TokenPrices) =>
  a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite;

/**
 * The prices of a model the catalog lacks, when two of the lists give exactly the same four (input, output, cache
 * read, cache write). The family's catalog row never counts as a source: a list that copied the previous model's
 * price is the commonest error, and that row would agree with it. Null when no two agree, or when any list prices it
 * by tiers one row can't hold.
 */
export function agreedPrice(id: string, feeds: readonly Feed[]): TokenPrices | null {
  const said = feeds.flatMap((f) => f.get(id) ?? []);
  if (said.some((m) => m.tiered)) return null;
  const sources = said.map((m) => m.prices);
  for (let i = 0; i < sources.length; i++)
    for (let j = i + 1; j < sources.length; j++) {
      const [a, b] = [sources[i], sources[j]];
      if (a && b && samePrices(a, b)) return a;
    }
  return null;
}

/**
 * Of the learned rows kept (`kept`, id to price), those no two lists back any more while a list read now gives another
 * price: a list corrected a price they had agreed on. A list that is down, or no longer names the model, disputes
 * nothing. A limited-access one (`isLimitedAccessModel`) is always withdrawn.
 */
export function disputedModels(feeds: readonly Feed[], kept: Record<string, TokenPrices>): string[] {
  return Object.entries(kept)
    .filter(([id, prices]) => {
      if (isLimitedAccessModel(id)) return true;
      const agreed = agreedPrice(id, feeds);
      if (agreed && samePrices(agreed, prices)) return false;
      return feeds.some((f) => {
        const said = f.get(id);
        return !!said && (said.tiered || !samePrices(said.prices, prices));
      });
    })
    .map(([id]) => id);
}

/**
 * Words of a model id a provider offers only to organizations it verified (Claude Mythos). No list marks such a model
 * in a field (OpenRouter says so only in its prose), so they are told by name, erring wide: the platform key may not
 * reach one, and a workspace's own key lists it where it may.
 */
const LIMITED_ACCESS = new Set(["mythos", "restricted", "limited", "verified", "trusted", "private", "internal"]);
const isLimitedAccessModel = (id: string) =>
  id
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((w) => LIMITED_ACCESS.has(w));

const smallest = (values: (number | undefined)[]) => {
  const known = values.filter((v): v is number => v !== undefined);
  return known.length > 0 ? Math.min(...known) : undefined;
};

/**
 * The models the lists agree on, as catalog rows (`setLearnedModels` strips any pick). Catalog ids are left out, and so
 * are a moving `-latest` alias, a model no newer than its family's newest row (an older line the catalog left out), a
 * limited-access one (`isLimitedAccessModel`) and a Claude model of a family with no row yet: Anthropic has opened a
 * new line to verified organizations only, so a new family waits for its catalog row.
 */
export function learnedModels(feeds: readonly Feed[]): Record<string, ModelInfo> {
  const out: Record<string, ModelInfo> = {};
  for (const id of new Set(feeds.flatMap((f) => [...f.keys()]))) {
    const provider = listedProviderOf(id);
    if (!provider || Object.hasOwn(MODEL_CATALOG, id) || id.endsWith("-latest") || isLimitedAccessModel(id)) continue;
    const family = familyPriceRow(id);
    if (family ? !isNewerModel(id, family) : provider === "anthropic") continue;
    const prices = agreedPrice(id, feeds);
    if (!prices) continue;
    const said = feeds.flatMap((f) => f.get(id) ?? []);
    const first = <K extends keyof FeedModel>(k: K) => said.find((m) => m[k] !== undefined)?.[k];
    const window = smallest(said.map((m) => m.contextWindow));
    const output = smallest(said.map((m) => m.maxOutputTokens));
    const efforts = first("efforts");
    out[id] = {
      provider,
      label: first("label") ?? id,
      prices,
      ...(window ? { contextWindow: window } : {}),
      ...(output ? { maxOutputTokens: output } : {}),
      ...(efforts ? { efforts } : {}),
      ...(provider === "openai" && first("reasoning") ? { reasoning: true } : {}),
      ...(first("structuredOutput") === false ? { structuredOutput: false as const } : {}),
      serverSideFallback: false,
      learned: true,
    };
  }
  return out;
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** Null until the server turns reading on (`MODEL_FEEDS=on`): tests set models themselves. */
let http: typeof fetch | null = null;

/** Lets this process read the lists (the server, at boot); null turns reading off. */
export function enableModelFeeds(f: typeof fetch | null) {
  http = f;
}

/** Whether learned models are read and used at all (`MODEL_FEEDS=on`). */
export const modelFeedsOn = () => http !== null;

async function readFeed(url: string, f: typeof fetch): Promise<unknown> {
  try {
    const res = await f(url, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return await cappedJson(res, MAX_BYTES);
  } catch {
    return null;
  }
}

/**
 * Reads the lists and gives what they agree on (`learnedModels`); null when reading is off or neither list could be
 * read. A list that is down, slow, too big or unreadable only leaves its models unagreed; nothing ever throws.
 */
export async function readModelFeeds(): Promise<Record<string, ModelInfo> | null> {
  const feeds = await readFeeds();
  return feeds && learnedModels(feeds);
}

/** The lists as read now (`readModelFeeds`); null when reading is off or neither list could be read. */
export async function readFeeds(): Promise<Feed[] | null> {
  const f = http;
  if (!f) return null;
  const [dev, lite] = await Promise.all([
    readFeed(MODELS_DEV_URL, f),
    readFeed(LITELLM_PRICES_URL, f),
    ensureOpenRouterModels().catch(() => {}),
  ]);
  if (dev === null && lite === null) return null;
  return [parseModelsDev(dev), parseLiteLLM(lite), openRouterFeed()];
}
