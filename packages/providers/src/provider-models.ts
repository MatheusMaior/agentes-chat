import { DATED, isOlderModelLine, MODEL_CATALOG, REASONING_EFFORTS } from "./catalog";
import { readModelList } from "./custom";

/**
 * Providers whose models a workspace's own key lists live (`listProviderModels`): a model they add shows the same day,
 * priced by estimate until its catalog row lands (`estimatedModelInfo`).
 */
export const LISTED_PROVIDERS = ["anthropic", "openai", "gemini", "deepseek", "moonshot", "minimax", "zai"] as const;
export type ListedProvider = (typeof LISTED_PROVIDERS)[number];
export const isListedProvider = (p: string): p is ListedProvider => LISTED_PROVIDERS.includes(p as ListedProvider);

export interface ListedModel {
  id: string;
  label?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  /** Anthropic's `capabilities`: the efforts it takes, whether thinking turns off, whether it follows a schema. */
  efforts?: string[];
  leastThinking?: "off";
  structuredOutput?: false;
  /** Anthropic's model line (`opus`), which its estimate is priced by rather than words in its id. */
  line?: string;
}

/** What a key is sent with besides itself (`provider_credentials.workspace_id` and `options`). */
export interface ListKey {
  apiKey: string;
  workspaceId?: string;
  organization?: string;
  project?: string;
}

const MAX_LISTED = 200;
const MODEL_ID = /^[\w.:/@+-]{1,200}$/;

/**
 * Chat models the adapters can run, less the catalog's older lines (`isOlderModelLine`). OpenAI's list also has audio,
 * speech, image, embedding and moderation models, and `-pro` ones priced far above any catalog row; Gemini's has its
 * image models, some named "nano-banana" with no "image" in the id.
 */
const CHAT: Record<ListedProvider, (id: string) => boolean> = {
  openai: (id) =>
    /^(gpt-|o\d)/.test(id) &&
    !/(audio|realtime|tts|transcribe|image|search|embedding|moderation|deep-research|-pro\b)/.test(id),
  anthropic: (id) => id.startsWith("claude-"),
  gemini: (id) => id.startsWith("gemini-") && !/(embedding|image|banana|tts|audio|live)/.test(id),
  deepseek: (id) => id.startsWith("deepseek-"),
  moonshot: (id) => id.startsWith("kimi-") && !id.includes("vision"),
  // Its list also has other makers' models it serves (`DeepSeek-Flash`), priced by none of its rows.
  minimax: (id) => /^MiniMax-M\d/.test(id),
  // Its vision lines end in `v` (`glm-5v`); OCR, image, speech and video models share the `glm-` prefix.
  zai: (id) => /^glm-\d/.test(id) && !/(\dv\b|ocr|image|asr|tts|audio|video|embedding|realtime)/.test(id),
};

/** The listing provider whose ids look like `id`; undefined for none. */
export const listedProviderOf = (id: string) => LISTED_PROVIDERS.find((p) => CHAT[p](id));

const LIST: Record<ListedProvider, (key: ListKey) => { url: string; headers: Record<string, string> }> = {
  openai: (k) => ({
    url: "https://api.openai.com/v1/models",
    headers: {
      authorization: `Bearer ${k.apiKey}`,
      ...(k.organization ? { "openai-organization": k.organization } : {}),
      ...(k.project ? { "openai-project": k.project } : {}),
    },
  }),
  anthropic: (k) => ({
    url: "https://api.anthropic.com/v1/models?limit=1000",
    headers: {
      "x-api-key": k.apiKey,
      "anthropic-version": "2023-06-01",
      ...(k.workspaceId ? { "anthropic-workspace-id": k.workspaceId } : {}),
    },
  }),
  gemini: (k) => ({
    url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    headers: { "x-goog-api-key": k.apiKey },
  }),
  deepseek: (k) => ({ url: "https://api.deepseek.com/models", headers: { authorization: `Bearer ${k.apiKey}` } }),
  moonshot: (k) => ({ url: "https://api.moonshot.ai/v1/models", headers: { authorization: `Bearer ${k.apiKey}` } }),
  minimax: (k) => ({ url: "https://api.minimax.io/v1/models", headers: { authorization: `Bearer ${k.apiKey}` } }),
  // Not in Z.ai's API reference, but other clients read it (OpenAI-shaped). A 404 only keeps the catalog's rows.
  zai: (k) => ({ url: "https://api.z.ai/api/paas/v4/models", headers: { authorization: `Bearer ${k.apiKey}` } }),
};

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null);
const positive = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined);
const text = (v: unknown) => (typeof v === "string" && v.trim() && v.length <= 120 ? v.trim() : undefined);
const supported = (v: unknown) => obj(v)?.supported === true;

/** Anthropic's `capabilities` and `line` (absent from other lists, and from an older answer: nothing is assumed). */
function capabilitiesOf(r: Raw): Pick<ListedModel, "efforts" | "leastThinking" | "structuredOutput" | "line"> {
  const caps = obj(r.capabilities);
  const effort = obj(caps?.effort);
  const efforts = effort?.supported === true ? REASONING_EFFORTS.filter((e) => supported(effort[e])) : [];
  const structured = obj(caps?.structured_outputs)?.supported;
  return {
    ...(efforts.length > 0 ? { efforts } : {}),
    ...(supported(obj(obj(caps?.thinking)?.types)?.disabled) ? { leastThinking: "off" as const } : {}),
    ...(structured === false ? { structuredOutput: false as const } : {}),
    ...(typeof r.line === "string" && /^[a-z]{1,20}$/.test(r.line) ? { line: r.line } : {}),
  };
}

/**
 * A provider's model list as chat models: `{ data: [{ id, display_name?, max_input_tokens?, max_tokens? }] }`
 * (OpenAI-shaped and Anthropic's) or Gemini's `{ models: [{ name: "models/…", displayName, inputTokenLimit,
 * outputTokenLimit, supportedGenerationMethods }] }`. A dated snapshot goes when its undated id is listed too or is a
 * catalog row.
 */
export function parseProviderModels(provider: ListedProvider, body: unknown): ListedModel[] {
  const root = obj(body);
  const rows = (Array.isArray(root?.data) ? root.data : Array.isArray(root?.models) ? root.models : []).map(obj);
  const out = new Map<string, ListedModel>();
  for (const r of rows) {
    if (!r) continue;
    const raw = typeof r.id === "string" ? r.id : typeof r.name === "string" ? r.name.replace(/^models\//, "") : "";
    if (!MODEL_ID.test(raw) || !CHAT[provider](raw) || isOlderModelLine(provider, raw) || out.has(raw)) continue;
    const methods = r.supportedGenerationMethods;
    if (Array.isArray(methods) && !methods.includes("generateContent")) continue;
    const label = text(r.display_name) ?? text(r.displayName);
    const window = positive(r.max_input_tokens) ?? positive(r.inputTokenLimit) ?? positive(r.context_length);
    const output = positive(r.max_tokens) ?? positive(r.outputTokenLimit);
    out.set(raw, {
      id: raw,
      ...(label ? { label } : {}),
      ...(window ? { contextWindow: window } : {}),
      ...(output ? { maxOutputTokens: output } : {}),
      ...capabilitiesOf(r),
    });
  }
  const undatedKnown = (id: string) => out.has(id) || Object.hasOwn(MODEL_CATALOG, id);
  return [...out.values()]
    .filter((m) => !(DATED.test(m.id) && undatedKnown(m.id.replace(DATED, ""))))
    .slice(0, MAX_LISTED);
}

/** The chat models a provider lists for this key (`parseProviderModels`); throws a `ProviderError` when it can't. */
export async function listProviderModels(provider: ListedProvider, key: ListKey, http: typeof fetch) {
  const { url, headers } = LIST[provider](key);
  return parseProviderModels(provider, await readModelList(url, { ...headers, accept: "application/json" }, http));
}
