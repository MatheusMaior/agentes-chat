/** The fields a model list can tell us about a model. No prices or routing decisions come from an endpoint. */
export interface ModelLimits {
  contextWindow?: number;
  maxOutputTokens?: number;
  /** The selectable levels. An explicit lack of support is different from a list that says nothing. */
  efforts?: ReasoningEffort[];
  /** Chat Completions asks for this field back on later tool calls. */
  reasoningContent?: true;
  /** Whether it reads pictures, where the list says either way. */
  images?: boolean;
}

export const REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** The closest level the endpoint takes. On a tie, medium goes to high and xhigh stays below max. */
export function listedEffort(wanted: ReasoningEffort, levels: readonly string[]): ReasoningEffort | undefined {
  const at = REASONING_EFFORTS.indexOf(wanted);
  let best: ReasoningEffort | undefined;
  let distance = Infinity;
  for (const [i, level] of REASONING_EFFORTS.entries()) {
    if (!levels.includes(level)) continue;
    const d = Math.abs(at - i);
    if (d < distance || (d === distance && wanted === "medium")) {
      best = level;
      distance = d;
    }
  }
  return best;
}

type Row = Record<string, unknown>;
const object = (value: unknown): Row | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : undefined;

// No out-of-range limits from an untrusted list. The runner also accepts windows up to 10M tokens.
const tokens = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 10_000_000 ? value : undefined;

/**
 * Whether a list's row says the model reads pictures: OpenRouter's `architecture.input_modalities`, Venice's
 * `model_spec.capabilities.supportsVision`, a flat `supports_vision` or a `capabilities` list with "vision" (probed
 * 2026-12-21). Undefined when it says nothing.
 */
function readsImages(r: Row): boolean | undefined {
  const inputs = object(r.architecture)?.input_modalities;
  if (Array.isArray(inputs)) return inputs.includes("image");
  const venice = object(object(r.model_spec)?.capabilities)?.supportsVision;
  if (typeof venice === "boolean") return venice;
  if (typeof r.supports_vision === "boolean") return r.supports_vision;
  return Array.isArray(r.capabilities) && r.capabilities.includes("vision") ? true : undefined;
}

/** OpenCode Go, OpenAI-compatible routers and local servers, Anthropic, Google and Venice. Ignore unknown fields and levels. */
export function readModelLimits(row: unknown): ModelLimits {
  const r = object(row);
  if (!r) return {};
  const limit = object(r.limit);
  const spec = object(r.model_spec);
  const caps = object(spec?.capabilities);
  const contextWindow =
    tokens(limit?.context) ??
    tokens(r.context_length) ??
    tokens(r.context_window) ??
    tokens(r.max_model_len) ??
    tokens(r.max_context_length) ??
    tokens(r.max_input_tokens) ??
    tokens(r.inputTokenLimit) ??
    tokens(spec?.availableContextTokens);
  const output =
    tokens(limit?.output) ??
    tokens(r.max_output_tokens) ??
    tokens(r.max_completion_tokens) ??
    tokens(object(r.top_provider)?.max_completion_tokens) ??
    tokens(r.max_tokens) ??
    tokens(r.output_token_limit) ??
    tokens(r.outputTokenLimit) ??
    tokens(spec?.maxCompletionTokens);
  const reasoning =
    object(object(r.capabilities)?.reasoning) ??
    object(r.reasoning) ??
    (caps && typeof caps.supportsReasoning === "boolean" ? { supported: caps.supportsReasoning } : undefined);
  const levels =
    reasoning?.effort ??
    reasoning?.supported_efforts ??
    r.reasoning_efforts ??
    (caps?.supportsReasoningEffort === false ? [] : caps?.reasoningEffortOptions);
  const images = readsImages(r);
  const efforts = Array.isArray(levels) ? REASONING_EFFORTS.filter((level) => levels.includes(level)) : [];
  const api = object(object(r.api)?.["chat-completions"]);
  return {
    ...(contextWindow ? { contextWindow } : {}),
    ...(output ? { maxOutputTokens: Math.min(contextWindow ?? output, output) } : {}),
    ...(reasoning?.supported === false || (Array.isArray(levels) && !levels.length)
      ? { efforts: [] }
      : efforts.length
        ? { efforts }
        : {}),
    ...(reasoning?.supported !== false && object(api?.compatibility)?.reasoning_field === "reasoning_content"
      ? { reasoningContent: true }
      : {}),
    ...(images !== undefined ? { images } : {}),
  };
}
