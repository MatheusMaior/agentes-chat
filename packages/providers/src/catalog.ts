import { listedEffort, type ReasoningEffort } from "./model-limits";
import type { ModelRequest, ModelUsage } from "./types";

export { listedEffort, REASONING_EFFORTS } from "./model-limits";

/**
 * Prices in nano-USD per token (1e-9 USD), i.e. USD per million tokens × 1000,
 * so every cost is an exact integer. First-party Anthropic API list prices,
 * checked on Anthropic's pricing page (2026-10-20, Fable 5.1 2026-11-09); cache
 * reads are listed per model (Fable 5.1: $0.25/MTok, Opus 5.5: $0.20/MTok,
 * Sonnet 5.5: $0.10/MTok), cache writes use the 5-minute rate (1.25 × input);
 * 1-hour writes cost `LONG_CACHE_WRITE` × input.
 * Update this table when prices change: usage records store the computed cost,
 * so history is never repriced.
 * New models: a workspace's own key lists its provider's models live
 * (`LISTED_PROVIDERS`), priced by estimate until a row lands here. The
 * `model-catalog` workflow reads OpenRouter's public list weekly and keeps one
 * issue, "Catalog: new models", naming the rows missing; `bun
 * scripts/model-catalog.ts` adds them with the list's prices and window and no
 * tier or `recommended`. A person checks each row on the provider's own pages
 * before merging; a model not to carry goes in the script's `IGNORED`.
 */
export interface TokenPrices {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ProviderInfo {
  label: string;
  /** The API it speaks, which picks its adapter (`createModelProviders`). */
  protocol: "anthropic" | "openai" | "gemini" | "openrouter" | "commandcode" | "custom";
  /** Replaces the SDK's default host. */
  baseURL?: string;
  /**
   * Another company's Anthropic-compatible endpoint, sent only what it takes
   * (`createAnthropicProvider`). `toolChoiceAny`: it honors `tool_choice: any`
   * with thinking off, so structured output can force its tool.
   */
  compat?: { toolChoiceAny: boolean };
}

/**
 * Model providers agentes.chat can talk to. Adding one is an entry here,
 * catalog rows with its prices, and an adapter for its protocol; the database
 * stores the provider id as text, so no migration is needed.
 */
export const PROVIDERS = {
  anthropic: { label: "Claude", protocol: "anthropic" },
  openai: { label: "OpenAI", protocol: "openai" },
  gemini: { label: "Gemini", protocol: "gemini" },
  deepseek: {
    label: "DeepSeek",
    protocol: "anthropic",
    baseURL: "https://api.deepseek.com/anthropic",
    compat: { toolChoiceAny: true },
  },
  moonshot: {
    label: "Kimi",
    protocol: "anthropic",
    baseURL: "https://api.moonshot.ai/anthropic",
    compat: { toolChoiceAny: true },
  },
  // Z.ai documents only `tool_choice: auto`. MiniMax documents `any` too, untried here, so its tool isn't forced yet.
  zai: {
    label: "Z.ai",
    protocol: "anthropic",
    baseURL: "https://api.z.ai/api/anthropic",
    compat: { toolChoiceAny: false },
  },
  minimax: {
    label: "MiniMax",
    protocol: "anthropic",
    baseURL: "https://api.minimax.io/anthropic",
    compat: { toolChoiceAny: false },
  },
  // Its models come from its public list at run time (`openrouter.ts`), never from this catalog.
  openrouter: { label: "OpenRouter", protocol: "openrouter" },
  // Claude over Anthropic Messages, the rest over Chat Completions (`commandcode.ts`).
  commandcode: { label: "Command Code", protocol: "commandcode" },
  // A workspace's own endpoint (ADR 0146): its address, API style and models live on its credential (`custom.ts`).
  custom: { label: "Other provider", protocol: "custom" },
} as const satisfies Record<string, ProviderInfo>;

export type ProviderId = keyof typeof PROVIDERS;
export const PROVIDER_IDS = Object.keys(PROVIDERS) as [ProviderId, ...ProviderId[]];

export const isKnownProvider = (id: string): id is ProviderId => Object.hasOwn(PROVIDERS, id);

export interface ModelInfo {
  provider: ProviderId;
  label: string;
  prices: TokenPrices;
  /** Lower prices the provider charges until a day (UTC, exclusive): `prices` apply from then on. */
  intro?: { until: string; prices: TokenPrices };
  /**
   * Lower prices outside the provider's peak hours (UTC, `[from, to)`, Monday to Friday; weekends are off-peak all
   * day): `prices` are the peak ones.
   */
  offPeak?: { prices: TokenPrices; peakHoursUtc: readonly (readonly [number, number])[] };
  /** Prices for the whole request when its prompt exceeds `aboveInputTokens`. */
  longContext?: { aboveInputTokens: number; prices: TokenPrices };
  /**
   * OpenRouter's list: other prices at some hours, days or another condition than the prompt's length, folded into
   * `prices` at their highest. Never one flat price, so no list agreement counts it (`model-feeds.ts`).
   */
  variablePrices?: true;
  /** Ask the API to retry a refused request on a fallback model (Anthropic `fallbacks: "default"`). */
  serverSideFallback: boolean;
  /** Takes a reasoning `effort` (OpenAI reasoning models). */
  reasoning?: boolean;
  /** The provider's small, cheap model (summaries, reflection). */
  cheap?: boolean;
  /**
   * The provider's pick for routing and the judge (`routerModelOf`): its fastest model with the least thinking,
   * at about US$ 0.0006 a call or less. Not always its `cheap` one: one that always thinks is slower for the same cost.
   */
  router?: boolean;
  /**
   * The least thinking the model allows, which `effort: "none"` asks for: `off` turns it off, `minimal` keeps
   * a little (it can't be turned off). Absent: `none` goes as `low`.
   */
  leastThinking?: "off" | "minimal";
  /**
   * Returns the notes it writes between tool calls as progress-update thinking blocks, empty unless asked for with
   * `thinking.display: "updates"` (Anthropic beta `thinking-display-updates-2026-08-18`).
   */
  thinkingUpdates?: true;
  /** Suggested for new agents of that provider. */
  recommended?: boolean;
  /** Its size in the provider's line, for "Automático": each run picks a tier, mapped back to a model. */
  tier?: ModelTier;
  /** Context window in tokens (prompt + output); absent = `DEFAULT_CONTEXT_WINDOW`. */
  contextWindow?: number;
  /** The most output tokens one call may ask for; the gateway caps each call at it. */
  maxOutputTokens?: number;
  /**
   * The reasoning efforts it takes. A request's effort goes as the nearest. Absent: any up to `high`
   * (`effortWithin`); on OpenRouter's list, any.
   */
  efforts?: readonly string[];
  /** The endpoint requires Chat Completions' reasoning_content back during tool use. */
  reasoningContent?: true;
  /** The key's cached model list already supplied any output limit it knows. */
  endpointListed?: true;
  /** It can't follow an `outputSchema`: never a pick for routing, the judge or summaries. */
  structuredOutput?: false;
  /**
   * Reads tool results' pictures (no PDFs) through an API that otherwise gets them left out: its provider's
   * Anthropic-compatible endpoint (`ProviderInfo.compat`), OpenRouter's Chat Completions, a workspace endpoint (where
   * `false` is its admin saying it doesn't).
   */
  images?: boolean;
  /**
   * `false`: the pickers offer it only to a workspace with its provider's key (OpenRouter's long list, Command Code's).
   * `true`: a long list's good pick, shown first, greyed without a key. Absent: a catalog model.
   */
  pick?: boolean;
  /** No prices known (a workspace's own endpoint, ADR 0146): its calls cost 0 and count tokens only. */
  unpriced?: true;
  /** A workspace endpoint's name (ADR 0146), which the pickers group its models under. */
  endpoint?: string;
  /**
   * Listed by a workspace's own key but not in the catalog yet (`estimatedModelInfo`): priced at its family's dearest
   * known rates (else its tier's, else its provider's), never a pick for Automático, routing, the judge or summaries,
   * never run on the platform key.
   */
  estimated?: true;
  /**
   * Not in the catalog, priced as two public price lists agree (`model-feeds.ts`): exact prices, so it runs on the
   * platform key too. Never a tier, a recommendation, a pick for routing, the judge or summaries, nor a server-side
   * fallback.
   */
  learned?: true;
  /** An estimated model's keys that list it (credential ids): a picker offers it where one of them is. */
  listedBy?: string[];
}

/** The sizes "Automático" chooses between: a fast cheap model, the everyday one, the strongest. */
export type ModelTier = "small" | "medium" | "large";
export const MODEL_TIERS: readonly ModelTier[] = ["small", "medium", "large"];

/**
 * An agent's model setting that is no model: each run picks the tier and the
 * effort (`packages/engine/src/auto-model.ts`). Never sent to a provider.
 */
export const AUTO_MODEL = "auto";
export const isAutoModel = (model: string | null | undefined) => model === AUTO_MODEL;

type Effort = NonNullable<ModelRequest["effort"]>;

/** An endpoint's nearest listed level. Otherwise `xhigh` and `max` go as `high` unless the catalog lists them. */
export function effortWithin<E extends Effort>(effort: E | undefined): Exclude<E, "xhigh" | "max"> | "high" | undefined;
export function effortWithin<E extends Effort>(
  effort: E | undefined,
  info: ModelInfo | undefined,
): E | ReasoningEffort | undefined;
export function effortWithin(effort: Effort | undefined, info?: ModelInfo): Effort | undefined {
  if (effort && effort !== "none" && info?.provider === "custom" && info.efforts)
    return listedEffort(effort, info.efforts);
  return (effort === "xhigh" || effort === "max") && !info?.efforts?.includes(effort) ? "high" : effort;
}

/**
 * An agent call's output cap when the server sets none (`AGENT_MAX_OUTPUT_TOKENS`). Thinking counts against it, so
 * 16K cut long answers and big tool inputs at high effort: 64K (128K at `max`), within the most the model's row says
 * it may write. A model whose limit no row knows is asked the same: the gateway learns its limit from its provider's
 * list or from the refusal, and sends the call again within it. At most a quarter of the window (16K at least): the
 * cap is held back from the input budget, and a listed row's limit is often its window. A small workspace
 * endpoint may have less than 16K in all, so it always gets the quarter-window ceiling.
 */
export function agentOutputTokens(model: string, effort?: ModelRequest["effort"]): number {
  const info = modelInfo(model);
  const target = effortWithin(effort, info) === "max" ? 128_000 : 64_000;
  const floor = info?.provider === "custom" ? 1 : 16_000;
  return Math.min(info?.maxOutputTokens ?? target, target, Math.max(floor, Math.floor(contextWindowOf(model) / 4)));
}

/** Context window assumed for a model without one in the catalog: the smallest current one, so runs stay inside it. */
export const DEFAULT_CONTEXT_WINDOW = 200_000;

// DeepSeek's peak hours through Command Code, at full price; the other 17 hours of a weekday and all weekend cost half.
const DEEPSEEK_PEAK = [
  [1, 4],
  [6, 10],
] as const;

// Claude 5.x on its own API: every effort, and up to 128K output tokens (platform.claude.com, 2026-11-21).
const CLAUDE_EFFORTS = ["max", "xhigh", "high", "medium", "low"] as const;

export const MODEL_CATALOG: Record<string, ModelInfo> = {
  // Claude Fable 5.2, Fable 5.1's successor at a lower price: $8 / $0.20 / $10 / $40 across its whole 1M-token
  // window (2026-11-17). Like 5.1, no tier and no pick for routing or system tasks: people choose it.
  "claude-fable-5-2": {
    provider: "anthropic",
    label: "Claude Fable 5.2",
    prices: { input: 8000, output: 40000, cacheRead: 200, cacheWrite: 10000 },
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    efforts: CLAUDE_EFFORTS,
    serverSideFallback: true,
    thinkingUpdates: true,
  },
  // Its 1M-token window from platform.claude.com/docs/en/about-claude/models/overview, all of it at these prices
  // (2026-11-09). No tier and no pick for routing or system tasks: "Automático" never chooses it, people do.
  "claude-fable-5-1": {
    provider: "anthropic",
    label: "Claude Fable 5.1",
    prices: { input: 10000, output: 50000, cacheRead: 250, cacheWrite: 12500 },
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    efforts: CLAUDE_EFFORTS,
    serverSideFallback: true,
    thinkingUpdates: true,
  },
  // Claude Opus 5.6 at Opus 5.5's prices and limits (platform.claude.com/docs/en/models/opus-5-6/overview,
  // 2026-12-21). No tier yet: it refuses calls from an organization without 30-day data retention, which a workspace's
  // own key may not have, so "Automático" keeps Opus 5.5 and people choose 5.6.
  "claude-opus-5-6": {
    provider: "anthropic",
    label: "Claude Opus 5.6",
    prices: { input: 4000, output: 20000, cacheRead: 200, cacheWrite: 5000 },
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    efforts: CLAUDE_EFFORTS,
    serverSideFallback: true,
    thinkingUpdates: true,
  },
  "claude-opus-5-5": {
    provider: "anthropic",
    label: "Claude Opus 5.5",
    prices: { input: 4000, output: 20000, cacheRead: 200, cacheWrite: 5000 },
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    efforts: CLAUDE_EFFORTS,
    serverSideFallback: true,
    thinkingUpdates: true,
    tier: "large",
  },
  // Claude Sonnet 5.6 at Sonnet 5.5's prices and limits (platform.claude.com/docs/en/models/sonnet-5-6/overview,
  // 2026-12-21). No tier yet, as Opus 5.6: "Automático" keeps Sonnet 5.5 and people choose 5.6. Its thinking can't be
  // turned off, which no request here asks of a model without `leastThinking`.
  "claude-sonnet-5-6": {
    provider: "anthropic",
    label: "Claude Sonnet 5.6",
    prices: { input: 2000, output: 10000, cacheRead: 100, cacheWrite: 2500 },
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    efforts: CLAUDE_EFFORTS,
    serverSideFallback: true,
    thinkingUpdates: true,
  },
  "claude-sonnet-5-5": {
    provider: "anthropic",
    label: "Claude Sonnet 5.5",
    prices: { input: 2000, output: 10000, cacheRead: 100, cacheWrite: 2500 },
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    efforts: CLAUDE_EFFORTS,
    serverSideFallback: true,
    thinkingUpdates: true,
    recommended: true,
    tier: "medium",
  },
  "claude-haiku-5-5": {
    provider: "anthropic",
    label: "Claude Haiku 5.5",
    prices: { input: 100, output: 500, cacheRead: 10, cacheWrite: 125 },
    longContext: { aboveInputTokens: 100_000, prices: { input: 500, output: 2500, cacheRead: 50, cacheWrite: 625 } },
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    efforts: CLAUDE_EFFORTS,
    serverSideFallback: false,
    cheap: true,
    router: true,
    leastThinking: "off",
    tier: "small",
  },
  // OpenAI, Standard tier, checked on developers.openai.com/api/docs/pricing (2026-10-20, GPT-6.1 Terra
  // 2026-10-31, GPT-6 Astra 2026-11-09, GPT-6.2 Sol and Astra 2026-11-17, GPT-6.3 Astra 2026-12-11); cache writes at
  // the 30-minute rate. Above 272K prompt tokens, input, cached input and cache writes cost 2×, output 1.5×. Context
  // windows from each model's page (2026-10-26, Terra's 2026-10-31, Astra's 2026-11-09, 6.2's 2026-11-17, 6.3 Astra's
  // 2026-12-11).
  // GPT-6.3 Astra, OpenAI's flagship, at GPT-6.2 Astra's prices (4× GPT-6.2 Sol's): like the earlier Astras, no tier
  // and no pick for routing or system tasks, so Automatic never chooses it, people do.
  "gpt-6.3-astra": {
    provider: "openai",
    label: "GPT-6.3 Astra",
    prices: { input: 8000, output: 40000, cacheRead: 400, cacheWrite: 10000 },
    longContext: {
      aboveInputTokens: 272_000,
      prices: { input: 16000, output: 60000, cacheRead: 800, cacheWrite: 20000 },
    },
    contextWindow: 1_050_000,
    serverSideFallback: false,
    reasoning: true,
  },
  // OpenAI's previous flagship, priced like GPT-6.3 Astra.
  "gpt-6.2-astra": {
    provider: "openai",
    label: "GPT-6.2 Astra",
    prices: { input: 8000, output: 40000, cacheRead: 400, cacheWrite: 10000 },
    longContext: {
      aboveInputTokens: 272_000,
      prices: { input: 16000, output: 60000, cacheRead: 800, cacheWrite: 20000 },
    },
    contextWindow: 1_050_000,
    serverSideFallback: false,
    reasoning: true,
  },
  // GPT-6.2 Sol, OpenAI's everyday model at GPT-6.1 Sol's prices, takes its tier and its place as the suggested
  // model (and Codex's default). It refuses reasoning effort `none`, which goes as `low` (no `leastThinking`).
  "gpt-6.2-sol": {
    provider: "openai",
    label: "GPT-6.2 Sol",
    prices: { input: 2000, output: 10000, cacheRead: 100, cacheWrite: 2500 },
    longContext: {
      aboveInputTokens: 272_000,
      prices: { input: 4000, output: 15000, cacheRead: 200, cacheWrite: 5000 },
    },
    contextWindow: 1_050_000,
    serverSideFallback: false,
    reasoning: true,
    recommended: true,
    tier: "medium",
  },
  // OpenAI's previous flagship, 5× GPT-6.1 Sol's prices: no tier and no pick for routing or system tasks, so
  // Automatic never chooses it, people do.
  "gpt-6-astra": {
    provider: "openai",
    label: "GPT-6 Astra",
    prices: { input: 10000, output: 50000, cacheRead: 1000, cacheWrite: 12500 },
    longContext: {
      aboveInputTokens: 272_000,
      prices: { input: 20000, output: 75000, cacheRead: 2000, cacheWrite: 25000 },
    },
    contextWindow: 1_050_000,
    serverSideFallback: false,
    reasoning: true,
  },
  "gpt-6.1-sol": {
    provider: "openai",
    label: "GPT-6.1 Sol",
    prices: { input: 2000, output: 10000, cacheRead: 100, cacheWrite: 2500 },
    longContext: {
      aboveInputTokens: 272_000,
      prices: { input: 4000, output: 15000, cacheRead: 200, cacheWrite: 5000 },
    },
    contextWindow: 1_050_000,
    serverSideFallback: false,
    reasoning: true,
  },
  // No tier and no pick for routing or system tasks: "Automático" never chooses it, people do.
  "gpt-6.1-terra": {
    provider: "openai",
    label: "GPT-6.1 Terra",
    prices: { input: 1000, output: 5000, cacheRead: 50, cacheWrite: 1250 },
    longContext: {
      aboveInputTokens: 272_000,
      prices: { input: 2000, output: 7500, cacheRead: 100, cacheWrite: 2500 },
    },
    contextWindow: 1_050_000,
    serverSideFallback: false,
    reasoning: true,
  },
  "gpt-6-sol": {
    provider: "openai",
    label: "GPT-6 Sol",
    prices: { input: 2000, output: 10000, cacheRead: 200, cacheWrite: 2500 },
    longContext: {
      aboveInputTokens: 272_000,
      prices: { input: 4000, output: 15000, cacheRead: 400, cacheWrite: 5000 },
    },
    contextWindow: 1_050_000,
    serverSideFallback: false,
    reasoning: true,
  },
  "gpt-6-luna": {
    provider: "openai",
    label: "GPT-6 Luna",
    prices: { input: 100, output: 500, cacheRead: 10, cacheWrite: 125 },
    longContext: { aboveInputTokens: 272_000, prices: { input: 200, output: 750, cacheRead: 20, cacheWrite: 250 } },
    contextWindow: 1_050_000,
    serverSideFallback: false,
    reasoning: true,
    cheap: true,
    router: true,
    leastThinking: "off",
    tier: "small",
  },
  // Gemini (Interactions API), Standard tier, from ai.google.dev/gemini-api/docs/pricing (2026-10-27; Gemini 4 Carbon
  // and Hydrogen 2026-11-17; Neon 2026-11-20, where the page now lives at aistudio.google.com/docs/pricing). Thinking
  // is billed as output. Caching is implicit, with no write charge, so a cache write costs the input rate (none is
  // ever reported). Carbon, Argon and 3.8 Flash cost half until the day in `intro`.
  // Gemini 4 Carbon, Google's strongest reasoning model, thinks more per turn than Argon at Argon's prices: no tier
  // and no pick for routing or system tasks, so Automatic never chooses it (Argon stays the large one), people do.
  "gemini-4-carbon": {
    provider: "gemini",
    label: "Gemini 4 Carbon",
    prices: { input: 4000, output: 20000, cacheRead: 200, cacheWrite: 4000 },
    intro: { until: "2026-12-01", prices: { input: 2000, output: 10000, cacheRead: 100, cacheWrite: 2000 } },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
  // Gemini 4 Neon (2026-11-18), Google's fast reasoning model, close to Carbon for less, one price across its whole
  // window: like Carbon, no tier and no pick for system tasks, so Automatic never chooses it, people do.
  "gemini-4-neon": {
    provider: "gemini",
    label: "Gemini 4 Neon",
    prices: { input: 3000, output: 15000, cacheRead: 150, cacheWrite: 3000 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
  "gemini-4-argon": {
    provider: "gemini",
    label: "Gemini 4 Argon",
    prices: { input: 4000, output: 20000, cacheRead: 200, cacheWrite: 4000 },
    intro: { until: "2026-12-01", prices: { input: 2000, output: 10000, cacheRead: 100, cacheWrite: 2000 } },
    contextWindow: 1_048_576,
    serverSideFallback: false,
    tier: "large",
  },
  // Gemini 4 Hydrogen, Google's "recommended upgrade from Gemini 3.8 Flash", one price across its whole window: it
  // takes 3.8 Flash's tier and its place as the suggested model.
  "gemini-4-hydrogen": {
    provider: "gemini",
    label: "Gemini 4 Hydrogen",
    prices: { input: 1500, output: 7500, cacheRead: 75, cacheWrite: 1500 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
    recommended: true,
    tier: "medium",
  },
  "gemini-3.8-flash": {
    provider: "gemini",
    label: "Gemini 3.8 Flash",
    prices: { input: 1500, output: 7500, cacheRead: 150, cacheWrite: 1500 },
    intro: { until: "2027-01-01", prices: { input: 750, output: 3750, cacheRead: 75, cacheWrite: 750 } },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
  // It can't stop thinking: `minimal` is the least.
  "gemini-3.5-flash-lite": {
    provider: "gemini",
    label: "Gemini 3.5 Flash-Lite",
    prices: { input: 300, output: 2500, cacheRead: 30, cacheWrite: 300 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
    cheap: true,
    router: true,
    leastThinking: "minimal",
    tier: "small",
  },
  // Anthropic-compatible providers, from each one's pricing page (2026-10-24). A cache write costs the
  // input rate. DeepSeek stores its peak rates (off-peak is half), so budgets err high. `deepseek-flash` is
  // served by DeepSeek-V4.1-Flash-1017.
  "deepseek-flash": {
    provider: "deepseek",
    label: "DeepSeek Flash",
    prices: { input: 300, output: 1200, cacheRead: 6, cacheWrite: 300 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    cheap: true,
    router: true,
    leastThinking: "off",
    recommended: true,
    tier: "small",
    // DeepSeek's Anthropic API guide (api-docs.deepseek.com/guides/anthropic_api, read 2026-11-25): "deepseek-flash
    // supports images in user messages and tool_result content" (base64 PNG, JPEG, GIF, WebP); a document goes only by
    // `file` or `text` source, so a PDF stays out. `deepseek-v4-pro` swaps a picture for "[Unsupported Image]".
    images: true,
  },
  "deepseek-v4-pro": {
    provider: "deepseek",
    label: "DeepSeek V4 Pro",
    prices: { input: 1320, output: 3960, cacheRead: 44, cacheWrite: 1320 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    tier: "large",
  },
  // K3.1 Pro is Kimi's strongest and cheapest; K3 (previous flagship) stays choosable, never picked by "Automático".
  "kimi-k3.1-pro": {
    provider: "moonshot",
    label: "Kimi K3.1 Pro",
    prices: { input: 2000, output: 10000, cacheRead: 200, cacheWrite: 2000 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
    recommended: true,
    tier: "medium",
  },
  "kimi-k3": {
    provider: "moonshot",
    label: "Kimi K3",
    prices: { input: 3000, output: 15000, cacheRead: 300, cacheWrite: 3000 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
  "glm-5.3": {
    provider: "zai",
    label: "GLM-5.3",
    prices: { input: 1400, output: 4400, cacheRead: 260, cacheWrite: 1400 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    recommended: true,
    tier: "medium",
  },
  // Always thinks (Z.ai: it "cannot be disabled"), still the line's fastest for routing.
  "glm-5.3-flash": {
    provider: "zai",
    label: "GLM-5.3 Flash",
    prices: { input: 150, output: 500, cacheRead: 30, cacheWrite: 150 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    cheap: true,
    router: true,
    tier: "small",
  },
  // Routes for MiniMax: thinking off by default, while M3.1 Flash always thinks (at `max` unless told) for the
  // same cost a call.
  "MiniMax-M3": {
    provider: "minimax",
    label: "MiniMax M3",
    prices: { input: 300, output: 1200, cacheRead: 60, cacheWrite: 300 },
    longContext: { aboveInputTokens: 512_000, prices: { input: 600, output: 2400, cacheRead: 120, cacheWrite: 600 } },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    router: true,
    leastThinking: "off",
    recommended: true,
    tier: "medium",
  },
  // MiniMax's flagship and its faster serving (platform.minimax.io/docs/guides/pricing-paygo, read 2026-12-16): no
  // cache-write or long-context price listed, so the input's and none. Choosable; Automático's tiers stay as they are.
  "MiniMax-M4": {
    provider: "minimax",
    label: "MiniMax M4",
    prices: { input: 800, output: 3100, cacheRead: 50, cacheWrite: 800 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
  },
  "MiniMax-M4-Highspeed": {
    provider: "minimax",
    label: "MiniMax M4 Highspeed",
    prices: { input: 1600, output: 6200, cacheRead: 100, cacheWrite: 1600 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
  },
  "MiniMax-M3.1-Flash": {
    provider: "minimax",
    label: "MiniMax M3.1 Flash",
    prices: { input: 150, output: 600, cacheRead: 15, cacheWrite: 150 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    cheap: true,
    tier: "small",
  },
  // Command Code at its published rates (commandcode.ai/docs/resources/pricing-limits); its model list has no prices.
  // Claude's and GPT's rows keep their makers' long-context prices.
  "commandcode:claude-opus-5-5": {
    provider: "commandcode",
    pick: false,
    label: "Claude Opus 5.5",
    prices: { input: 4000, output: 20000, cacheRead: 200, cacheWrite: 5000 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
  },
  "commandcode:claude-sonnet-5-5": {
    provider: "commandcode",
    pick: false,
    label: "Claude Sonnet 5.5",
    prices: { input: 2000, output: 10000, cacheRead: 100, cacheWrite: 2500 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    tier: "large",
  },
  "commandcode:claude-haiku-5-5": {
    provider: "commandcode",
    pick: false,
    label: "Claude Haiku 5.5",
    prices: { input: 100, output: 500, cacheRead: 10, cacheWrite: 125 },
    longContext: { aboveInputTokens: 100_000, prices: { input: 500, output: 2500, cacheRead: 50, cacheWrite: 625 } },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    router: true,
    leastThinking: "off",
  },
  "commandcode:gpt-6.1-sol": {
    provider: "commandcode",
    pick: false,
    label: "GPT-6.1 Sol",
    prices: { input: 2000, output: 10000, cacheRead: 100, cacheWrite: 2500 },
    longContext: {
      aboveInputTokens: 272_000,
      prices: { input: 4000, output: 15000, cacheRead: 200, cacheWrite: 5000 },
    },
    contextWindow: 1_050_000,
    serverSideFallback: false,
  },
  "commandcode:gpt-6-luna": {
    provider: "commandcode",
    pick: false,
    label: "GPT-6 Luna",
    prices: { input: 100, output: 500, cacheRead: 10, cacheWrite: 125 },
    longContext: { aboveInputTokens: 272_000, prices: { input: 200, output: 750, cacheRead: 20, cacheWrite: 250 } },
    contextWindow: 1_050_000,
    serverSideFallback: false,
  },
  "commandcode:zai-org/GLM-5.3": {
    provider: "commandcode",
    pick: false,
    label: "GLM-5.3",
    prices: { input: 1400, output: 4400, cacheRead: 260, cacheWrite: 1400 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    recommended: true,
    tier: "medium",
  },
  "commandcode:moonshotai/Kimi-K3.1-Pro": {
    provider: "commandcode",
    pick: false,
    label: "Kimi K3.1 Pro",
    prices: { input: 2000, output: 10000, cacheRead: 200, cacheWrite: 2000 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
  "commandcode:deepseek/deepseek-v4-pro": {
    provider: "commandcode",
    pick: false,
    label: "DeepSeek V4 Pro",
    prices: { input: 1320, output: 3960, cacheRead: 44, cacheWrite: 1320 },
    offPeak: {
      prices: { input: 660, output: 1980, cacheRead: 22, cacheWrite: 660 },
      peakHoursUtc: DEEPSEEK_PEAK,
    },
    contextWindow: 1_000_000,
    serverSideFallback: false,
  },
  "commandcode:deepseek/deepseek-v4.1-flash": {
    provider: "commandcode",
    pick: false,
    label: "DeepSeek V4.1 Flash",
    prices: { input: 300, output: 1200, cacheRead: 6, cacheWrite: 300 },
    offPeak: {
      prices: { input: 150, output: 600, cacheRead: 3, cacheWrite: 150 },
      peakHoursUtc: DEEPSEEK_PEAK,
    },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    cheap: true,
    tier: "small",
  },
  "commandcode:google/gemini-3.8-flash": {
    provider: "commandcode",
    pick: false,
    label: "Gemini 3.8 Flash",
    prices: { input: 1500, output: 7500, cacheRead: 150, cacheWrite: 1500 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
  },
  "commandcode:deepseek/deepseek-v4.1-flash-fast": {
    provider: "commandcode",
    pick: false,
    label: "DeepSeek V4.1 Flash Fast",
    prices: { input: 320, output: 1160, cacheRead: 32, cacheWrite: 320 },
    offPeak: {
      prices: { input: 160, output: 580, cacheRead: 16, cacheWrite: 160 },
      peakHoursUtc: DEEPSEEK_PEAK,
    },
    contextWindow: 1_000_000,
    serverSideFallback: false,
  },
  "commandcode:deepseek/deepseek-v4.1-flash-ultrafast": {
    provider: "commandcode",
    pick: false,
    label: "DeepSeek V4.1 Flash Ultrafast",
    prices: { input: 2400, output: 9600, cacheRead: 48, cacheWrite: 2400 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
  "commandcode:z-ai/glm-5.3-flash": {
    provider: "commandcode",
    pick: false,
    label: "GLM-5.3 Flash",
    prices: { input: 150, output: 500, cacheRead: 30, cacheWrite: 150 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
  "commandcode:z-ai/glm-5.3-flashx": {
    provider: "commandcode",
    pick: false,
    label: "GLM-5.3 FlashX",
    prices: { input: 370, output: 1250, cacheRead: 75, cacheWrite: 370 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    structuredOutput: false,
  },
  "commandcode:moonshotai/Kimi-K2.7-Code": {
    provider: "commandcode",
    pick: false,
    label: "Kimi K2.7 Code",
    prices: { input: 950, output: 4000, cacheRead: 190, cacheWrite: 950 },
    contextWindow: 256_000,
    serverSideFallback: false,
  },
  "commandcode:moonshotai/Kimi-K2.7-Code-Highspeed": {
    provider: "commandcode",
    pick: false,
    label: "Kimi K2.7 Code HighSpeed",
    prices: { input: 1900, output: 8000, cacheRead: 380, cacheWrite: 1900 },
    contextWindow: 262_000,
    serverSideFallback: false,
  },
  "commandcode:minimax/minimax-m3.1-flash": {
    provider: "commandcode",
    pick: false,
    label: "MiniMax M3.1 Flash",
    prices: { input: 150, output: 600, cacheRead: 15, cacheWrite: 150 },
    contextWindow: 1_000_000,
    serverSideFallback: false,
    structuredOutput: false,
  },
  "commandcode:xiaomi/mimo-v2.6-pro": {
    provider: "commandcode",
    pick: false,
    label: "MiMo V2.6 Pro",
    prices: { input: 435, output: 870, cacheRead: 4, cacheWrite: 435 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
    structuredOutput: false,
  },
  "commandcode:xiaomi/mimo-v2.6-pro-ultraspeed": {
    provider: "commandcode",
    pick: false,
    label: "MiMo V2.6 Pro UltraSpeed",
    prices: { input: 4350, output: 8700, cacheRead: 36, cacheWrite: 4350 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
    structuredOutput: false,
  },
  "commandcode:xiaomi/mimo-v2.6-flash": {
    provider: "commandcode",
    pick: false,
    label: "MiMo V2.6 Flash",
    prices: { input: 140, output: 280, cacheRead: 3, cacheWrite: 140 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
    structuredOutput: false,
  },
  "commandcode:meta/muse-spark-1.3": {
    provider: "commandcode",
    pick: false,
    label: "Muse Spark 1.3",
    prices: { input: 1250, output: 4250, cacheRead: 150, cacheWrite: 1250 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
  "commandcode:meta/muse-spark-1.3-contributor": {
    provider: "commandcode",
    pick: false,
    label: "Muse Spark 1.3 Contributor",
    prices: { input: 100, output: 200, cacheRead: 2, cacheWrite: 100 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
  "commandcode:meta/muse-spark-open": {
    provider: "commandcode",
    pick: false,
    label: "Muse Spark Open",
    prices: { input: 1250, output: 4250, cacheRead: 150, cacheWrite: 1250 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
  "commandcode:meta/muse-ember": {
    provider: "commandcode",
    pick: false,
    label: "Muse Ember",
    prices: { input: 100, output: 500, cacheRead: 4, cacheWrite: 100 },
    contextWindow: 1_048_576,
    serverSideFallback: false,
  },
};

/** Models a provider lists at run time (OpenRouter's, `openrouter.ts`), beside the fixed catalog. */
let listed = new Map<string, ModelInfo>();
/** Bumped whenever `listedModels()` may change, so what is worked out from it (`newestClaudeModels`) is worked out again. */
let listedGeneration = 0;

/** Replaces the models listed at run time. A catalog id is never shadowed. */
export function setListedModels(models: Record<string, ModelInfo>) {
  listed = new Map(Object.entries(models).filter(([id]) => !Object.hasOwn(MODEL_CATALOG, id)));
  listedGeneration++;
}

/**
 * Models newer than the catalog whose prices two public lists agree on, as the server keeps them (`learned_models`,
 * loaded by the engine's `loadLearnedModels`), so every process prices them alike. A call is priced when its usage is
 * recorded, at the row in memory then; a newer agreement replaces a row.
 */
const learned = new Map<string, ModelInfo>();
/**
 * Learned rows the lists stopped agreeing on, at their last agreed price, marked estimated: they price only a call
 * that started before (`modelInfo`); no new call takes one on the platform key.
 */
const withdrawn = new Map<string, ModelInfo>();

/**
 * Replaces the learned models with what the lists agree on now. A catalog id is never shadowed, and a learned row never
 * picks itself for anything. A row left out is withdrawn.
 */
export function setLearnedModels(models: Record<string, ModelInfo>) {
  const next = new Map<string, ModelInfo>();
  for (const [id, info] of Object.entries(models)) {
    if (Object.hasOwn(MODEL_CATALOG, id)) continue;
    const { tier: _t, recommended: _r, router: _o, cheap: _c, estimated: _e, ...rest } = info;
    next.set(id, { ...rest, serverSideFallback: false, learned: true });
  }
  let changed = false;
  for (const [id, row] of learned) {
    if (next.has(id)) continue;
    const { learned: _l, ...rest } = row;
    withdrawn.set(id, { ...rest, estimated: true });
    learned.delete(id);
    changed = true;
  }
  for (const [id, row] of next) {
    withdrawn.delete(id);
    if (JSON.stringify(learned.get(id)) !== JSON.stringify(row)) changed = true;
    learned.set(id, row);
  }
  if (changed) listedGeneration++;
}

/** Forgets every learned model (tests). */
export function clearLearnedModels() {
  learned.clear();
  withdrawn.clear();
  listedGeneration++;
}

/**
 * A workspace's own endpoint's models (ADR 0146), by organization, under ids `custom:<credentialId>:<model>`: the
 * credential in the id keeps two workspaces' models (and the catalog's ids) apart. Never in `listedModels`.
 */
const custom = new Map<string, Map<string, ModelInfo>>();
/**
 * Every endpoint model this process has loaded, kept after it is removed or its key revoked: a call already running
 * still settles its cost by it. Only `modelInfo` reads it; who may call a model is `customModelOf`.
 */
const lastKnown = new Map<string, ModelInfo>();
const CUSTOM_ID = /^custom:([0-9a-f-]{36}):(.+)$/;

export const customModelId = (credentialId: string, model: string) => `custom:${credentialId}:${model}`;

/** The credential and the endpoint's own model id of a `custom:` id; null for any other id. */
export function parseCustomModel(id: string): { credentialId: string; model: string } | null {
  const m = CUSTOM_ID.exec(id);
  return m?.[1] && m[2] ? { credentialId: m[1], model: m[2] } : null;
}

export const isCustomModel = (id: string) => CUSTOM_ID.test(id);

/**
 * Whether an endpoint's model reads images when neither the admin nor its list says: Claude does wherever it is served
 * (Amazon Bedrock's runtime and Mantle, a gateway) on an Anthropic-compatible endpoint, and its ids all name it
 * (`global.anthropic.claude-sonnet-5-5`). Another company's model isn't trusted to (`ModelInfo.images`).
 */
export const endpointReadsImages = (style: "openai" | "anthropic", model: string) =>
  style === "anthropic" && /claude/i.test(model);

/** Agents work by tool calls: a model that made one first, then an untested one, then one that only talked, then failed. */
const CHECK_RANK = { ok: 0, unchecked: 1, no_tools: 2, failed: 3 } as const;

/**
 * The one endpoint model an agent runs when nothing names one (Automático on an endpoint key, or a key just connected),
 * as its `custom:` id: the best last test (`CHECK_RANK`), the admin's order among equals. Null when it offers none.
 */
export function endpointModelId(
  credentialId: string,
  models: readonly { id: string; check?: "ok" | "no_tools" | "failed" | null }[],
): string | null {
  let best: (typeof models)[number] | undefined;
  for (const m of models) {
    if (!best || CHECK_RANK[m.check ?? "unchecked"] < CHECK_RANK[best.check ?? "unchecked"]) best = m;
  }
  return best ? customModelId(credentialId, best.id) : null;
}

/**
 * Replaces an organization's endpoint models (full ids); an empty record forgets them. Called before every model call,
 * so in place, and nothing at all for the many organizations with no endpoint.
 */
export function setCustomModels(orgId: string, models: Record<string, ModelInfo>) {
  const entries = Object.entries(models);
  if (entries.length === 0) {
    custom.delete(orgId);
    return;
  }
  for (const [id, info] of entries) lastKnown.set(id, info);
  custom.set(orgId, new Map(entries));
}

/** An organization's endpoint models, in the order they were set. */
export const customModelsOf = (orgId: string): [string, ModelInfo][] => [...(custom.get(orgId) ?? [])];

/** One endpoint model of this organization; undefined for another workspace's. */
export const customModelOf = (orgId: string, id: string) => custom.get(orgId)?.get(id);

/**
 * Models a workspace's own provider key lists that the catalog doesn't have yet, by organization, under the provider's
 * own ids: the day a catalog row lands, the catalog wins. Never in `listedModels`, so no tier, router or cheap pick.
 */
const estimated = new Map<string, Map<string, ModelInfo>>();
/** Every estimated model this process has loaded, for `modelInfo` (pricing); who may call one is `estimatedModelOf`. */
const lastEstimated = new Map<string, ModelInfo>();

/** Replaces an organization's estimated models; catalog ids are dropped, an empty record forgets them. */
export function setEstimatedModels(orgId: string, models: Record<string, ModelInfo>) {
  const entries = Object.entries(models).filter(([id]) => !Object.hasOwn(MODEL_CATALOG, id) && !learned.has(id));
  if (entries.length === 0) {
    estimated.delete(orgId);
    return;
  }
  for (const [id, info] of entries) lastEstimated.set(id, info);
  estimated.set(orgId, new Map(entries));
}

export const estimatedModelsOf = (orgId: string): [string, ModelInfo][] => [...(estimated.get(orgId) ?? [])];

/** One estimated model of this organization; undefined for a catalog model or another workspace's. */
export const estimatedModelOf = (orgId: string, id: string) => estimated.get(orgId)?.get(id);

/**
 * Lines older than the catalog's rows that providers still list, as id prefixes (up to a `-` or `.`). A key's list
 * leaves them out (`parseProviderModels`): an estimate follows its family's catalog rows (`estimatedModelInfo`), and
 * an older line can cost more than its family's newest, as Claude Opus 4 and 4.1 do at $15 / $75 against Opus 5.5's
 * $4 / $20.
 */
export const OLDER_MODEL_LINES: Partial<Record<ProviderId, readonly string[]>> = {
  anthropic: [
    "claude-instant",
    "claude-1",
    "claude-2",
    "claude-3",
    "claude-opus-4",
    "claude-sonnet-4",
    "claude-haiku-4",
  ],
  openai: ["gpt-3", "gpt-4", "gpt-4o", "gpt-5", "o1", "o3", "o4"],
  gemini: ["gemini-1", "gemini-2"],
  moonshot: ["kimi-k1", "kimi-k2"],
  minimax: ["MiniMax-M1", "MiniMax-M2", "MiniMax-Text"],
  zai: ["glm-3", "glm-4"],
};

export const isOlderModelLine = (provider: ProviderId, id: string) =>
  (OLDER_MODEL_LINES[provider] ?? []).some(
    (line) => id === line || id.startsWith(`${line}-`) || id.startsWith(`${line}.`),
  );

/**
 * A listed model without a catalog row, priced so budgets err high: each rate is the highest of its family's catalog
 * rows (`estimatedPriceRows`; the family its list's `line` names, else its id's words), so never below the family's
 * newest, else of its tier's, else of all its provider's rows; long-context prices kept from the dearest above the
 * lowest threshold. Null when the provider has no catalog row: nothing to price it by. Efforts and thinking that turns
 * off only as its list says (Anthropic's `capabilities`), no reasoning flag: the adapters otherwise send it plain. Its
 * window is what the list said, else `DEFAULT_CONTEXT_WINDOW`.
 */
export function estimatedModelInfo(
  provider: ProviderId,
  model: {
    id: string;
    label?: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    efforts?: readonly string[];
    leastThinking?: "off";
    line?: string;
  },
): ModelInfo | null {
  const rows = estimatedPriceRows(model.line ?? model.id, provider).rows.flatMap((id) => MODEL_CATALOG[id] ?? []);
  if (rows.length === 0) return null;
  const top = (all: TokenPrices[]): TokenPrices => ({
    input: Math.max(...all.map((p) => p.input)),
    output: Math.max(...all.map((p) => p.output)),
    cacheRead: Math.max(...all.map((p) => p.cacheRead)),
    cacheWrite: Math.max(...all.map((p) => p.cacheWrite)),
  });
  const base = rows.map((m) => m.prices);
  const long = rows.flatMap((m) => (m.longContext ? [m.longContext] : []));
  return {
    provider,
    label: model.label ?? model.id,
    prices: top(base),
    ...(long.length > 0
      ? {
          longContext: {
            aboveInputTokens: Math.min(...long.map((l) => l.aboveInputTokens)),
            prices: top([...base, ...long.map((l) => l.prices)]),
          },
        }
      : {}),
    contextWindow: model.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    ...(model.maxOutputTokens ? { maxOutputTokens: model.maxOutputTokens } : {}),
    ...(model.efforts?.length ? { efforts: model.efforts } : {}),
    ...(model.leastThinking ? { leastThinking: model.leastThinking } : {}),
    serverSideFallback: false,
    structuredOutput: false,
    estimated: true,
  };
}

/**
 * A model of the catalog, of a list read at run time, of an endpoint or a key's list loaded in this process (also one
 * removed or withdrawn since, for the cost of a call still running); undefined for any other id.
 */
export function modelInfo(model: string): ModelInfo | undefined {
  if (Object.hasOwn(MODEL_CATALOG, model)) return MODEL_CATALOG[model];
  if (isCustomModel(model)) return lastKnown.get(model);
  return learned.get(model) ?? listed.get(model) ?? lastEstimated.get(model) ?? withdrawn.get(model);
}

/** Every model: the catalog's, the learned ones, then the listed ones in their list's order. */
export const listedModels = (): [string, ModelInfo][] => [...Object.entries(MODEL_CATALOG), ...learned, ...listed];

/**
 * The model a provider's system tasks use (summaries, reflection): its cheap
 * one, else its recommended one (a line with no small model, like Kimi's).
 */
export function cheapModelOf(provider: string): string | null {
  const own = listedModels().filter(([, m]) => m.provider === provider);
  return (own.find(([, m]) => m.cheap) ?? own.find(([, m]) => m.recommended))?.[0] ?? null;
}

/** The provider's model for routing and the judge, never a large one: null for a line with none (Kimi). */
export function routerModelOf(provider: string): string | null {
  return listedModels().find(([, m]) => m.provider === provider && m.router)?.[0] ?? null;
}

/**
 * Of one provider's models, the one for a tier: that tier, else the nearest
 * smaller one (a line without a large model answers with its medium one), else
 * the nearest larger. The apps label Automático's defaults with it too.
 */
export function nearestTier<T>(
  models: readonly T[],
  tier: ModelTier,
  tierOf: (model: T) => ModelTier | undefined,
): T | undefined {
  const at = MODEL_TIERS.indexOf(tier);
  for (const t of [...MODEL_TIERS.slice(0, at + 1).reverse(), ...MODEL_TIERS.slice(at + 1)]) {
    const hit = models.find((m) => tierOf(m) === t);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** A provider's model for a tier (`nearestTier`); null when the provider has no tiered model. */
export function modelForTier(provider: string, tier: ModelTier): string | null {
  const own = listedModels().filter(([, m]) => m.provider === provider);
  return nearestTier(own, tier, ([, m]) => m.tier)?.[0] ?? null;
}

/** The model's context window in tokens (`DEFAULT_CONTEXT_WINDOW` when the catalog doesn't say). */
export const contextWindowOf = (model: string) => modelInfo(model)?.contextWindow ?? DEFAULT_CONTEXT_WINDOW;

/** A model with real prices: the catalog's, a list's, a learned one or an endpoint's, never an estimated one. */
export const isKnownModel = (model: string) => {
  const info = modelInfo(model);
  return info !== undefined && !info.estimated;
};

/**
 * `name` without a closing `[…]` (`claude-opus-5-5[1m]` → `claude-opus-5-5`), as `/\[[^\]]*\]$/` would cut it: from
 * the first `[` after the last `]` before the final one. By index, since the name may come from a computer and that
 * pattern backtracks on a long run of `[`.
 */
function withoutBracketSuffix(name: string): string {
  if (!name.endsWith("]")) return name;
  const end = name.length - 1;
  const lastClose = end > 0 ? name.lastIndexOf("]", end - 1) : -1;
  const open = name.indexOf("[", lastClose + 1);
  return open >= 0 && open < end ? name.slice(0, open) : name;
}

/** The catalog id of a model a CLI named (`claude-opus-5-5[1m]`, a dated `…-20261001`); null when it has no price. */
export function catalogModelOf(model: string | null | undefined): string | null {
  const base = model ? withoutBracketSuffix(model).replace(/-\d{8}$/, "") : model;
  return base && isKnownModel(base) ? base : null;
}

/**
 * A model's name without the maker ("Opus 5.6"): its row's label (catalog, a list, a key's list), else for a Claude id
 * one read off the id (`claude-opus-5-6` → "Opus 5.6", a variant or a date cut), else `said` (what a CLI called it),
 * else the id. Read off the id before `said`, since Claude Code names a model by its family alone ("Opus").
 */
export function modelLabelOf(id: string, said?: string): string {
  const base = withoutBracketSuffix(id).replace(/-\d{8}$/, "");
  const row = modelInfo(base)?.label;
  if (row && row !== base) return row.replace(/^Claude /, "");
  if (/^claude-[a-z0-9-]+$/.test(base)) {
    const words = base.slice("claude-".length).split("-");
    const out: string[] = [];
    for (const w of words) {
      if (/^\d+$/.test(w) && /\d$/.test(out.at(-1) ?? "")) out[out.length - 1] += `.${w}`;
      else out.push(w.charAt(0).toUpperCase() + w.slice(1));
    }
    return out.join(" ");
  }
  return said || id;
}

const MAKER_NAMES: readonly (readonly [RegExp, string])[] = [
  [/^(claude-|(fable|opus|sonnet|haiku)$)/i, "anthropic"],
  [/^(gpt-|o\d)/i, "openai"],
  [/^gemini-/i, "gemini"],
  [/^grok-/i, "xai"],
];

/** Whose model a name is, by its family or the catalog; null for a name neither knows. */
export const makerOfModel = (v: string): string | null =>
  MAKER_NAMES.find(([names]) => names.test(v))?.[1] ?? MODEL_CATALOG[catalogModelOf(v) ?? ""]?.provider ?? null;

/**
 * Each maker's family words, in the order a name is matched (`flash-lite` is a `lite` before a `flash`), with the
 * tier a family priced by none of its own rows takes (`mini` at the small model's price).
 */
const FAMILIES: Record<string, readonly (readonly [string, ModelTier?])[]> = {
  anthropic: [["haiku", "small"], ["sonnet", "medium"], ["opus", "large"], ["fable"]],
  openai: [["luna", "small"], ["terra", "medium"], ["sol", "medium"], ["astra"], ["mini", "small"], ["nano", "small"]],
  gemini: [
    ["lite", "small"],
    ["flash", "small"],
    ["pro", "large"],
  ],
};

const nameWords = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/);
/** A provider's dated copy of a model (`claude-opus-5-20270101`, `gpt-4o-2024-08-06`). */
export const DATED = /-(\d{8}|\d{4}-\d{2}-\d{2})$/;
/**
 * A model id's version, by its numbers in order (`gpt-6.2-sol` → 6, 2; `claude-fable-5-2` → 5, 2). A date or a variant
 * (`[1m]`) is no version: `claude-opus-5-20270101` is 5.
 */
const versionOf = (id: string) => (withoutBracketSuffix(id).replace(DATED, "").match(/\d+/g) ?? []).map(Number);
/** `a`'s version is above `b`'s, by their numbers in order (`claude-opus-5-6` over `claude-opus-5-5`). */
export function isNewerModel(a: string, b: string) {
  const [x, y] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
/** The newest of some model ids by their version numbers (`claude-opus-5-6` over `claude-opus-5-5`). */
export const newestModel = (ids: string[]) =>
  ids.reduce<string | undefined>((best, id) => (!best || isNewerModel(id, best) ? id : best), undefined);

/** A Claude id's family (`claude-opus-5-6` → "opus"); undefined for any other id. */
export const claudeFamilyOf = (id: string) => id.match(/^claude-([a-z]+)-\d/)?.[1];

let newestClaude: { of: number; families: Map<string, string> } | undefined;
/**
 * Each Claude family's newest model a person may pick, the catalog's or a listed one ("opus" → `claude-opus-5-6`).
 * Kept until the listed models change: the catalog is fixed at run time.
 */
export function newestClaudeModels(): ReadonlyMap<string, string> {
  if (newestClaude?.of === listedGeneration) return newestClaude.families;
  const families = new Map<string, string>();
  for (const [id, m] of listedModels()) {
    const family = claudeFamilyOf(id);
    if (!family || m.provider !== "anthropic" || m.pick === false) continue;
    const best = families.get(family);
    if (!best || isNewerModel(id, best)) families.set(family, id);
  }
  newestClaude = { of: listedGeneration, families };
  return families;
}

/**
 * The catalog rows a model the catalog lacks is priced by: its family's (a new `claude-haiku-6` by Haiku's), else that
 * family's tier's, else all its maker's (`kin` false); none for a maker with no rows.
 */
function estimatedPriceRows(model: string, maker: string | null): { rows: string[]; kin: boolean } {
  const own = Object.keys(MODEL_CATALOG).filter((id) => MODEL_CATALOG[id]?.provider === maker);
  const words = nameWords(model);
  const families = FAMILIES[maker ?? ""] ?? [];
  const at = families.findIndex(([w]) => words.includes(w));
  const family = families[at];
  // A row of an earlier word is that family's (`gemini-3-flash-lite` is no `flash`). So a `*-sol-mini` row never
  // prices a new `mini` model, which takes the small tier's row instead.
  const earlier = families.slice(0, at).map(([w]) => w);
  const ofFamily = (id: string) => {
    const w = nameWords(id);
    return w.includes(family?.[0] ?? "") && !earlier.some((e) => w.includes(e));
  };
  const byFamily = family ? own.filter(ofFamily) : [];
  if (byFamily.length > 0) return { rows: byFamily, kin: true };
  const tier = family?.[1];
  const byTier = tier ? own.filter((id) => MODEL_CATALOG[id]?.tier === tier) : [];
  return byTier.length > 0 ? { rows: byTier, kin: true } : { rows: own, kin: false };
}

/**
 * The catalog row a model the catalog lacks is priced at until its row lands: the newest of `estimatedPriceRows`, or
 * its maker's dearest by output when nothing closer is known, so a budget errs high then. Null for a maker with no
 * rows.
 */
export function estimatedPriceRow(model: string, maker: string | null = makerOfModel(model)): string | null {
  const { rows, kin } = estimatedPriceRows(model, maker);
  if (rows.length === 0) return null;
  if (kin) return newestModel(rows) ?? null;
  const output = (id: string) => MODEL_CATALOG[id]?.prices.output ?? 0;
  return rows.reduce((top, id) => (output(id) > output(top) ? id : top));
}

/** The newest catalog row of a model's family (or that family's tier); null when only its maker is known. */
export function familyPriceRow(model: string, maker: string | null = makerOfModel(model)): string | null {
  const { rows, kin } = estimatedPriceRows(model, maker);
  return kin ? (newestModel(rows) ?? null) : null;
}

/**
 * The catalog row a model's tokens are priced at: its own, else (a model newer than the catalog) `estimatedPriceRow`,
 * `estimated`, so a person's AI limit still counts it; null for a name of no known maker.
 */
export function pricedModelOf(model: string | null | undefined): { id: string; estimated: boolean } | null {
  const id = catalogModelOf(model);
  if (id) return { id, estimated: false };
  const row = model ? estimatedPriceRow(model) : null;
  return row ? { id: row, estimated: true } : null;
}

/** A model's prices, or a throw: we never make a call we can't price. */
function infoOf(model: string): ModelInfo {
  const info = modelInfo(model);
  if (!info) throw new Error(`unknown model ${model}`);
  return info;
}

/** What a 1-hour cache write costs, in times the input price (Anthropic's extended TTL; only Claude is asked for one). */
export const LONG_CACHE_WRITE = 2;

/** Cost in nano-USD of `u` at prices `p`, with no catalog row (`costNanoUsd` for a model's). */
export const tokensCost = (p: TokenPrices, u: ModelUsage) =>
  u.inputTokens * p.input +
  u.outputTokens * p.output +
  u.cacheReadTokens * p.cacheRead +
  u.cacheWriteTokens * p.cacheWrite +
  (u.cacheWriteLongTokens ?? 0) * (LONG_CACHE_WRITE * p.input - p.cacheWrite);

/**
 * What a call made at `at` pays per token: the introductory prices before their day, the off-peak ones outside
 * the peak hours. Budget reservations
 * (`maxCostNanoUsd`, `outputTokensWithin`) keep the list prices on purpose, so they err high while a lower price
 * lasts; give them `at` too if that ever stops agents early.
 */
export const pricesAt = (info: ModelInfo, at = new Date()) => {
  if (info.intro && at.getTime() < Date.parse(info.intro.until)) return info.intro.prices;
  return info.offPeak && !atPeak(info.offPeak.peakHoursUtc, at) ? info.offPeak.prices : info.prices;
};

const atPeak = (hours: readonly (readonly [number, number])[], at: Date) => {
  const day = at.getUTCDay();
  const hour = at.getUTCHours();
  return day !== 0 && day !== 6 && hours.some(([from, to]) => hour >= from && hour < to);
};

/**
 * Cost in nano-USD of one call made at `at`. Throws for models outside the catalog (we never make a call we
 * can't price).
 */
export function costNanoUsd(model: string, usage: ModelUsage, at = new Date()): number {
  const info = infoOf(model);
  const prompt = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return tokensCost(
    info.longContext && prompt > info.longContext.aboveInputTokens ? info.longContext.prices : pricesAt(info, at),
    usage,
  );
}

/**
 * Many calls' tokens added up, at the base prices: a sum's prompt says nothing about any one call's, so it
 * never crosses a long-context threshold. Throws for models outside the catalog.
 */
export function summedCostNanoUsd(model: string, usage: ModelUsage): number {
  return tokensCost(infoOf(model).prices, usage);
}

/**
 * Upper bound of a call's cost, for budget reservations: every prompt token at
 * the most expensive input rate (a cache write, a 1-hour one with `longCache`), every allowed output token
 * at the output rate, long-context prices when the prompt may cross the threshold.
 */
export function maxCostNanoUsd(
  model: string,
  promptTokens: number,
  maxOutputTokens: number,
  longCache = false,
): number {
  const info = infoOf(model);
  const p =
    info.longContext && promptTokens > info.longContext.aboveInputTokens ? info.longContext.prices : info.prices;
  const write = longCache ? Math.max(p.cacheWrite, LONG_CACHE_WRITE * p.input) : p.cacheWrite;
  return promptTokens * Math.max(p.input, write) + maxOutputTokens * p.output;
}

/** Output tokens that fit in `nanoUsd` after paying for the prompt (worst case), or 0. */
export function outputTokensWithin(model: string, promptTokens: number, nanoUsd: number, longCache = false): number {
  const info = infoOf(model);
  const p =
    info.longContext && promptTokens > info.longContext.aboveInputTokens ? info.longContext.prices : info.prices;
  const write = longCache ? Math.max(p.cacheWrite, LONG_CACHE_WRITE * p.input) : p.cacheWrite;
  const left = nanoUsd - promptTokens * Math.max(p.input, write);
  return left <= 0 ? 0 : Math.floor(left / p.output);
}

export const nanoUsdToUsd = (nano: number) => nano / 1e9;
export const usdToNanoUsd = (usd: number) => Math.round(usd * 1e9);
