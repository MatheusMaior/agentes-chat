import { OutboundAddressError } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import {
  customModelId,
  ENDPOINT_STYLES,
  type EndpointStyle,
  LISTED_PROVIDERS,
  listEndpointModels,
  type ModelInfo,
  parseCustomModel,
  REASONING_EFFORTS,
  setCustomModels,
  type ToolSpec,
} from "@agenteschat/providers";
import { planOf } from "@agenteschat/providers/plans";
import { recordAudit } from "./audit";
import { caches } from "./cache";
import { NotFoundError, ValidationError } from "./errors";
import type { ModelGateway } from "./gateway";
import { assertPublicHttpsUrl, internalAddress, publicHttpsFetch, type ResolveHost } from "./net-guard";
import { requirePermission } from "./organizations";
import { isAgentesCloud } from "./telemetry";
import { redactCredentials } from "./tool-detail";

/**
 * A workspace's own model endpoint (ADR 0146): an OpenAI- or Anthropic-compatible server (a gateway, Ollama, vLLM,
 * LM Studio, LiteLLM), kept as a `custom` credential whose options hold its address, API style and the models an
 * admin chose, each with optional prices. Its models are `custom:<credentialId>:<model>`, offered only to its
 * workspace.
 */
export type StoredEndpoint = schema.StoredEndpoint;
export type EndpointModel = StoredEndpoint["models"][number];
export type EndpointCheck = { model: string; check: NonNullable<EndpointModel["check"]>; error?: string };

/** How this server reaches endpoints people type. */
export interface EndpointNet {
  /** Addresses on this server's network and http allowed (`MODEL_ENDPOINTS_PRIVATE`). */
  allowPrivate: boolean;
  /** Outbound HTTP (tests: a fake); absent: plain `fetch` when private addresses are allowed, else the guarded one. */
  fetch?: typeof fetch;
  resolveHost?: ResolveHost;
}

export const MAX_ENDPOINT_MODELS = 100;
const MODEL_ID = /^[\w.:/@+-]{1,200}$/;
/** What a key-less server (a local Ollama) is sent: the SDKs need some key. */
export const ENDPOINT_NO_KEY = "none";

/**
 * Whether this server lets endpoints be private or http: `MODEL_ENDPOINTS_PRIVATE`, else everywhere but the Cloud and
 * a server open to anyone's sign-up (`ALLOW_SIGNUP`), where a stranger's workspace would reach this server's network.
 */
export const allowsPrivateEndpoints = (config: {
  MODEL_ENDPOINTS_PRIVATE?: boolean;
  PUBLIC_URL: string;
  ALLOW_SIGNUP?: boolean;
}) => config.MODEL_ENDPOINTS_PRIVATE ?? (!isAgentesCloud(config.PUBLIC_URL) && !config.ALLOW_SIGNUP);

/** The fetch endpoint calls go through: private addresses allowed or not, every request checked at connect time. */
export const endpointFetch = (net: EndpointNet): typeof fetch =>
  net.fetch ?? (net.allowPrivate ? fetch : publicHttpsFetch());

/**
 * An endpoint's address as its API's SDK takes it: no query, no trailing slash, and the path the SDK adds left out
 * (`/chat/completions`; `/v1` or `/v1/messages` for Anthropic's). Without `allowPrivate`, https only and every
 * address the host resolves to public (`assertPublicHttpsUrl`; each call is checked again when it connects).
 */
export async function endpointAddress(raw: string, style: EndpointStyle, net: EndpointNet): Promise<string> {
  if (!ENDPOINT_STYLES.includes(style)) throw new ValidationError("Pick the API the server speaks", "endpoint.style");
  let url: URL;
  if (net.allowPrivate) {
    try {
      url = new URL(raw.trim());
    } catch {
      throw new ValidationError("Invalid address", "url.invalid");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new ValidationError("Use an https:// or http:// address", "url.invalid");
    if (url.username || url.password)
      throw new ValidationError("The address can't have a user or password", "url.credentials");
  } else url = await assertPublicHttpsUrl(raw.trim(), net.resolveHost);
  const path = url.pathname.replace(/\/+$/, "");
  const base =
    style === "anthropic" ? path.replace(/\/v1(\/messages)?$/, "") : path.replace(/\/chat\/completions$/, "");
  return `${url.origin}${base}`;
}

/** The models an admin chose, checked: ids that look like one, names and prices that make sense, at most 100. */
export function cleanEndpointModels(models: EndpointModel[], previous: EndpointModel[] = []): EndpointModel[] {
  if (models.length === 0) throw new ValidationError("Choose at least one model", "endpoint.no_models");
  if (models.length > MAX_ENDPOINT_MODELS)
    throw new ValidationError(`At most ${MAX_ENDPOINT_MODELS} models`, "endpoint.too_many_models");
  const seen = new Set<string>();
  return models.map((m) => {
    const id = m.id.trim();
    if (!MODEL_ID.test(id)) throw new ValidationError(`"${id}" doesn't look like a model id`, "endpoint.model_id");
    if (seen.has(id)) throw new ValidationError(`${id} is listed twice`, "endpoint.model_id");
    seen.add(id);
    const label = m.label?.trim().slice(0, 120);
    const p = m.prices;
    if (p && Object.values(p).some((v) => !Number.isSafeInteger(v) || v < 0))
      throw new ValidationError("Prices can't be negative", "endpoint.prices");
    const check = previous.find((o) => o.id === id)?.check;
    return {
      id,
      ...(label ? { label } : {}),
      ...(p ? { prices: p } : {}),
      ...(check ? { check } : {}),
      ...(typeof m.images === "boolean" ? { images: m.images } : {}),
    };
  });
}

type EndpointRow = Pick<typeof schema.providerCredentials.$inferSelect, "id" | "label" | "options">;

/** Keep limits across price and label edits. A different API or new selection needs a fresh reading. */
export function withEndpoint(options: EndpointRow["options"], endpoint: StoredEndpoint) {
  const before = options.endpoint;
  const same =
    before &&
    before.style === endpoint.style &&
    before.baseURL === endpoint.baseURL &&
    endpoint.models.every((m) => before.models.some((old) => old.id === m.id));
  return { ...options, endpoint, listed: same ? options.listed : undefined };
}

/** Live endpoints, cached like credentials. Neither the secret nor an unselected model is needed to load the catalog. */
export const endpointRows = (db: Executor, orgId: string) =>
  caches.credentials.getOrLoad(`${orgId}:endpoints`, () =>
    db
      .select({
        id: schema.providerCredentials.id,
        label: schema.providerCredentials.label,
        options: schema.providerCredentials.options,
      })
      .from(schema.providerCredentials)
      .where(
        and(
          eq(schema.providerCredentials.orgId, orgId),
          eq(schema.providerCredentials.provider, "custom"),
          isNull(schema.providerCredentials.revokedAt),
        ),
      ),
  ) as Promise<EndpointRow[]>;

type OpenCodeModelMeta = {
  contextWindow?: number;
  maxOutputTokens?: number;
  efforts?: readonly string[];
};

const OPENCODE_EFFORTS_VALID = new Set(["none", "low", "medium", "high", "xhigh", "max"]);
const OPENCODE_FALLBACK: Record<string, OpenCodeModelMeta> = {
  "deepseek-v4.1-flash": { contextWindow: 1_000_000, maxOutputTokens: 384_000, efforts: ["low", "high", "max"] },
  "deepseek-v4-pro": { contextWindow: 1_000_000, maxOutputTokens: 384_000, efforts: ["high", "max"] },
  "glm-5.3": { contextWindow: 1_000_000, maxOutputTokens: 131_072, efforts: ["low", "high", "max"] },
  "glm-5.3-flash": { contextWindow: 1_000_000, maxOutputTokens: 131_072, efforts: ["low", "high", "max"] },
  "glm-5.4": { contextWindow: 1_000_000, maxOutputTokens: 131_072, efforts: ["low", "high", "max"] },
  "grok-4.7": { contextWindow: 500_000, maxOutputTokens: 500_000, efforts: ["low", "medium", "high", "xhigh"] },
  "gpt-5.6-luna": {
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    efforts: ["none", "low", "medium", "high", "xhigh", "max"],
  },
  "gpt-6-luna": {
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    efforts: ["none", "low", "medium", "high", "xhigh", "max"],
  },
  "kimi-k3.1-pro": { contextWindow: 1_048_576, maxOutputTokens: 1_048_576, efforts: ["low", "high", "max"] },
  "kimi-k3": { contextWindow: 1_048_576, maxOutputTokens: 1_048_576, efforts: ["max"] },
  "minimax-m3.1-flash": {
    contextWindow: 1_000_000,
    maxOutputTokens: 524_288,
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  "minimax-m4": {
    contextWindow: 1_000_000,
    maxOutputTokens: 262_144,
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  "qwen4-max": { contextWindow: 1_000_000, maxOutputTokens: 262_144, efforts: ["low", "high", "xhigh"] },
};
const opencodeMetaCache = new Map<string, { at: number; models: Record<string, OpenCodeModelMeta> }>();
const opencodeMetaInflight = new Map<string, Promise<Record<string, OpenCodeModelMeta>>>();
const OPENCODE_META_TTL_MS = 15 * 60_000;

export function _resetOpenCodeMetaCacheForTest() {
  opencodeMetaCache.clear();
  opencodeMetaInflight.clear();
}

function isOpenCodeBase(baseURL?: string): boolean {
  if (!baseURL) return false;
  try {
    const host = new URL(baseURL).hostname.toLowerCase();
    return host === "opencode.ai" || host.endsWith(".opencode.ai");
  } catch {
    return false;
  }
}

async function fetchOpenCodeMeta(baseURL: string): Promise<Record<string, OpenCodeModelMeta>> {
  const cached = opencodeMetaCache.get(baseURL);
  if (cached && Date.now() - cached.at < OPENCODE_META_TTL_MS) return cached.models;
  const pending = opencodeMetaInflight.get(baseURL);
  if (pending) return pending;
  const task = (async () => {
    try {
      const res = await fetch(`${baseURL}/models`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(4_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { data?: unknown[] };
      const parsed: Record<string, OpenCodeModelMeta> = { ...OPENCODE_FALLBACK };
      if (Array.isArray(body?.data)) {
        for (const raw of body.data) {
          if (!raw || typeof raw !== "object") continue;
          const row = raw as Record<string, unknown>;
          const id = typeof row.id === "string" ? row.id : "";
          if (!id) continue;
          const lim = row.limit && typeof row.limit === "object" ? (row.limit as Record<string, unknown>) : null;
          const cap =
            row.capabilities && typeof row.capabilities === "object"
              ? (row.capabilities as Record<string, unknown>)
              : null;
          const reas =
            cap?.reasoning && typeof cap.reasoning === "object" ? (cap.reasoning as Record<string, unknown>) : null;
          const rawEfforts = Array.isArray(reas?.effort) ? reas.effort : null;
          const efforts = rawEfforts
            ? rawEfforts.filter((e): e is string => typeof e === "string" && OPENCODE_EFFORTS_VALID.has(e))
            : undefined;
          const ctx =
            typeof lim?.context === "number" && Number.isSafeInteger(lim.context) && lim.context > 0
              ? lim.context
              : undefined;
          const out =
            typeof lim?.output === "number" && Number.isSafeInteger(lim.output) && lim.output > 0
              ? lim.output
              : undefined;
          parsed[id] = {
            ...(ctx ? { contextWindow: ctx } : {}),
            ...(out ? { maxOutputTokens: out } : {}),
            ...(efforts && efforts.length > 0 ? { efforts } : {}),
          };
        }
      }
      opencodeMetaCache.set(baseURL, { at: Date.now(), models: parsed });
      return parsed;
    } catch {
      const fallback = cached?.models ?? OPENCODE_FALLBACK;
      opencodeMetaCache.set(baseURL, { at: Date.now() - OPENCODE_META_TTL_MS + 60_000, models: fallback });
      return fallback;
    } finally {
      opencodeMetaInflight.delete(baseURL);
    }
  })();
  opencodeMetaInflight.set(baseURL, task);
  return task;
}

/** Only the admin picks the models, names and prices. Listings may supply limits for those exact ids. */
function infoOf(row: EndpointRow, m: EndpointModel, meta?: OpenCodeModelMeta): ModelInfo {
  const { listed, endpoint } = row.options;
  const own = listed?.models.find((entry) => entry.id === m.id);
  // Go's Anthropic list gives ids only. Its public plan list describes the same models on this exact address.
  const go = planOf("opencode")?.claudeCode;
  const plan =
    endpoint?.style === "anthropic" && endpoint.baseURL === go?.baseUrl
      ? go.models.find((entry) => entry.id === m.id)
      : undefined;
  const contextWindow = own?.contextWindow ?? plan?.contextWindow ?? meta?.contextWindow;
  const maxOutputTokens = own?.maxOutputTokens ?? plan?.maxOutputTokens ?? meta?.maxOutputTokens;
  const efforts = own?.efforts ?? plan?.efforts ?? meta?.efforts;
  // The admin's word, else the list's (ADR 0146): tools' pictures go to a model that reads them.
  const images = m.images ?? own?.images;
  return {
    provider: "custom",
    label: m.label ?? m.id,
    endpoint: row.label,
    prices: m.prices ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...(m.prices ? {} : { unpriced: true as const }),
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    ...(efforts ? { efforts } : {}),
    ...(own?.reasoningContent ? { reasoningContent: true } : {}),
    ...(images !== undefined ? { images } : {}),
    ...(listed ? { endpointListed: true } : {}),
    serverSideFallback: false,
    ...(m.id === "deepseek-v4.1-flash" ? {} : { structuredOutput: false as const }),
  };
}

/** Puts an organization's selected endpoint models in memory, including the last known limits. */
export async function loadEndpointModels(db: Executor, orgId: string) {
  const rows = await endpointRows(db, orgId);
  const metaByBase = new Map<string, Record<string, OpenCodeModelMeta>>();
  await Promise.all(
    [...new Set(rows.map((r) => r.options.endpoint?.baseURL).filter((u): u is string => isOpenCodeBase(u)))].map(
      async (baseURL) => {
        metaByBase.set(baseURL, await fetchOpenCodeMeta(baseURL));
      },
    ),
  );
  setCustomModels(
    orgId,
    Object.fromEntries(
      rows.flatMap((r) => {
        const baseURL = r.options.endpoint?.baseURL;
        const catalog = baseURL ? metaByBase.get(baseURL) : undefined;
        return (r.options.endpoint?.models ?? []).map((m) => {
          const meta =
            catalog?.[m.id] ?? (m.id === "deepseek-v4.1-flash" ? OPENCODE_FALLBACK["deepseek-v4.1-flash"] : undefined);
          return [customModelId(r.id, m.id), infoOf(r, m, meta)] as const;
        });
      }),
    ),
  );
}

/**
 * What an endpoint lists, before anything is stored (admins): its cleaned address and model ids, or the reason it
 * listed none (the admin then types ids by hand). An address this server won't reach is refused.
 */
export async function listEndpoint(
  db: Database,
  actorId: string,
  orgId: string,
  input: { style: EndpointStyle; baseURL: string; apiKey?: string },
  net: EndpointNet,
): Promise<{ baseURL: string; models: { id: string; label?: string; images?: boolean }[]; error?: string }> {
  await requirePermission(db, actorId, orgId, "manage_credentials");
  const baseURL = await endpointAddress(input.baseURL, input.style, net);
  try {
    const models = await listEndpointModels(
      { style: input.style, baseURL },
      input.apiKey?.trim() || ENDPOINT_NO_KEY,
      endpointFetch(net),
    );
    return {
      baseURL,
      models: models.map(({ id, label, images }) => ({
        id,
        ...(label ? { label } : {}),
        ...(images !== undefined ? { images } : {}),
      })),
    };
  } catch (error) {
    if (error instanceof OutboundAddressError) throw internalAddress(new URL(baseURL).hostname);
    return { baseURL, models: [], error: redactCredentials(error instanceof Error ? error.message : String(error)) };
  }
}

/** The tool the test call asks for: agents work through tools, so a model that never calls one can't do their work. */
const CHECK_TOOL: ToolSpec = {
  name: "report_status",
  description: "Report that the connection works.",
  inputSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
};
const CHECK_TIMEOUT_MS = 60_000;

/**
 * One small call per model of an endpoint (admins), through the Model Gateway (recorded as a `summary` call with its
 * tokens and cost): `ok` when it called the tool it was asked to, `no_tools` when it answered without, `failed` with
 * the server's words. Each model keeps its last result.
 */
export async function checkEndpoint(
  db: Database,
  gateway: Pick<ModelGateway, "complete">,
  actorId: string,
  orgId: string,
  credentialId: string,
): Promise<EndpointCheck[]> {
  await requirePermission(db, actorId, orgId, "manage_credentials");
  const where = and(
    eq(schema.providerCredentials.id, credentialId),
    eq(schema.providerCredentials.orgId, orgId),
    eq(schema.providerCredentials.provider, "custom"),
    isNull(schema.providerCredentials.revokedAt),
  );
  const [row] = await db.select().from(schema.providerCredentials).where(where);
  const endpoint = row?.options.endpoint;
  if (!row || !endpoint) throw new NotFoundError("Credential not found");
  const results = await Promise.all(
    endpoint.models.map(async (m): Promise<EndpointCheck> => {
      try {
        const r = await gateway.complete({
          orgId,
          kind: "summary",
          model: customModelId(credentialId, m.id),
          system: "You are checking that a connection works.",
          messages: [{ role: "user", content: "Call the report_status tool with ok set to true." }],
          maxTokens: 1024,
          tools: [CHECK_TOOL],
          signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
        });
        return { model: m.id, check: r.content.some((b) => b.type === "tool_use") ? "ok" : "no_tools" };
      } catch (error) {
        return { model: m.id, check: "failed", error: error instanceof Error ? error.message : String(error) };
      }
    }),
  );
  const models = endpoint.models.map((m) => ({ ...m, check: results.find((r) => r.model === m.id)?.check ?? m.check }));
  await db
    .update(schema.providerCredentials)
    .set({
      options: sql`${schema.providerCredentials.options} || ${JSON.stringify({ endpoint: { ...endpoint, models } })}::jsonb`,
    })
    .where(
      and(
        where,
        eq(schema.providerCredentials.secretCiphertext, row.secretCiphertext),
        sql`${schema.providerCredentials.options}->'endpoint' = ${JSON.stringify(endpoint)}::jsonb`,
      ),
    );
  caches.credentials.delete(`${orgId}:${credentialId}`);
  caches.credentials.delete(`${orgId}:endpoints`);
  return results;
}

/** Changes which models an endpoint offers and their prices (admins); checks are run again by the caller. */
export async function updateEndpointModels(
  db: Database,
  actorId: string,
  orgId: string,
  credentialId: string,
  models: EndpointModel[],
) {
  await requirePermission(db, actorId, orgId, "manage_credentials");
  const where = and(
    eq(schema.providerCredentials.id, credentialId),
    eq(schema.providerCredentials.orgId, orgId),
    eq(schema.providerCredentials.provider, "custom"),
    isNull(schema.providerCredentials.revokedAt),
  );
  const [row] = await db.select().from(schema.providerCredentials).where(where);
  const endpoint = row?.options.endpoint;
  if (!row || !endpoint) throw new NotFoundError("Credential not found");
  const next = { ...endpoint, models: cleanEndpointModels(models, endpoint.models) };
  await db
    .update(schema.providerCredentials)
    .set({ options: withEndpoint(row.options, next) })
    .where(where);
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "credential.models_changed",
    target: { type: "credential", id: credentialId },
    details: { provider: "custom", label: row.label, models: next.models.map((m) => m.id) },
  });
  caches.credentials.delete(`${orgId}:${credentialId}`);
  caches.credentials.delete(`${orgId}:endpoints`);
  return next;
}

/** The organizations of `userId` with a live key that brings its own models (an endpoint or a `LISTED_PROVIDERS` key): whose models `GET /models` adds for them. */
export async function modelListOrgsOf(db: Executor, userId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ orgId: schema.providerCredentials.orgId })
    .from(schema.providerCredentials)
    .innerJoin(
      schema.organizationMembers,
      and(
        eq(schema.organizationMembers.orgId, schema.providerCredentials.orgId),
        eq(schema.organizationMembers.userId, userId),
      ),
    )
    .where(
      and(
        inArray(schema.providerCredentials.provider, ["custom", ...LISTED_PROVIDERS]),
        isNull(schema.providerCredentials.revokedAt),
      ),
    );
  return rows.map((r) => r.orgId);
}

/** Prices as people type them (US dollars per million tokens) in nano-USD per token; a cache price absent is the input's. */
export function endpointPricesFromUsd(p: { input: number; output: number; cacheRead?: number; cacheWrite?: number }) {
  const nano = (usd: number) => Math.round(usd * 1000);
  return {
    input: nano(p.input),
    output: nano(p.output),
    cacheRead: nano(p.cacheRead ?? p.input),
    cacheWrite: nano(p.cacheWrite ?? p.input),
  };
}

/** Nano-USD per token back in US dollars per million tokens. */
export const endpointPricesToUsd = (p: NonNullable<EndpointModel["prices"]>) => ({
  input: p.input / 1000,
  output: p.output / 1000,
  cacheRead: p.cacheRead / 1000,
  cacheWrite: p.cacheWrite / 1000,
});

/**
 * What the pickers add for a model: the reasoning levels it takes where its row or list names them (the picker offers
 * only those), and for an endpoint's model (ADR 0146) whose credential, its name, and whether it has prices.
 */
export function pickerEndpoint(id: string, info: ModelInfo) {
  const efforts = info.efforts ? { efforts: REASONING_EFFORTS.filter((e) => info.efforts?.includes(e)) } : {};
  const credentialId = parseCustomModel(id)?.credentialId;
  if (!credentialId) return efforts;
  return {
    endpoint: { credentialId, name: info.endpoint ?? "" },
    ...efforts,
    ...(info.unpriced ? { unpriced: true } : {}),
  };
}
