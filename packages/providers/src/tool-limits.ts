import { isCustomModel, PROVIDERS, type ProviderInfo } from "./catalog";
import { modelProvider } from "./openrouter";
import { type ProviderError, TOO_MANY_TOOLS } from "./types";

/**
 * The most tools one request lists on an API that speaks Chat Completions for servers we don't know (a workspace's own
 * endpoint, OpenRouter's upstreams): some refuse more ("Too many tools: at most 150 per request"), and a list that
 * long is one no model reads well anyway.
 */
export const COMPATIBLE_MAX_TOOLS = 150;

/** How long a cap a provider refused a request over is kept: it may raise it, and a run then lists more again. */
export const REFUSED_TOOL_CAP_MS = 6 * 3600_000;

// ponytail: per process, so each replica learns a refusal once; a table of its own if that ever costs real turns.
const refusedCaps = new Map<string, { max: number; until: number }>();

/**
 * Whose cap a refusal sets: a workspace endpoint's model names its key, any other model the agent's key, else its
 * workspace's (its default key or the platform's).
 */
export const toolCapKey = (agent: { orgId: string; credentialId: string | null; model: string }) =>
  `${isCustomModel(agent.model) ? "" : (agent.credentialId ?? `org:${agent.orgId}`)}|${agent.model}`;

/** Keeps a cap a provider refused a request over (`toolCountRefusal`) for `REFUSED_TOOL_CAP_MS`. */
export function rememberToolCap(key: string, max: number, now = Date.now()) {
  refusedCaps.set(key, { max, until: now + REFUSED_TOOL_CAP_MS });
}

/**
 * The most tools one request of `model` may list: its API's cap, lowered by one its provider refused a request over
 * lately (`key`, `toolCapKey`); null when none is known.
 */
export function toolLimitOf(model: string, key?: string, now = Date.now()): number | null {
  const provider = modelProvider(model);
  const protocol = provider ? (PROVIDERS as Record<string, ProviderInfo>)[provider]?.protocol : undefined;
  const api = protocol === "custom" || protocol === "openrouter" ? COMPATIBLE_MAX_TOOLS : null;
  const refused = key ? refusedCaps.get(key) : undefined;
  if (!refused) return api;
  if (refused.until <= now) {
    refusedCaps.delete(key as string);
    return api;
  }
  return Math.min(api ?? refused.max, refused.max);
}
// A number standing alone: not a piece of a model id, a version or a request id.
const LONE_NUMBER = /(?<![\w.-])\d{1,6}(?![\w-])/g;

/**
 * A provider refusing a request for the number of tools it listed (`sent`), before anything streamed: the most it
 * takes when its words name it ("at most 150 per request", "maximum length 128, but got 200"), else null. Null as a
 * whole when the refusal is about something else.
 */
export function toolCountRefusal(
  error: Pick<ProviderError, "status" | "message" | "said" | "partial">,
  sent: number,
): { max: number | null } | null {
  if (error.partial || ![400, 413, 422].includes(error.status ?? 0)) return null;
  // Bounded: a provider's words are no input to scan in quadratic time.
  const words = `${error.said ?? ""} ${error.message}`.slice(0, 2000);
  if (!TOO_MANY_TOOLS.test(words)) return null;
  const numbers = [...words.matchAll(LONE_NUMBER)]
    .map((m) => Number(m[0]))
    .filter((n) => n > 0 && n < sent && n !== error.status);
  return { max: numbers.length > 0 ? Math.max(...numbers) : null };
}
