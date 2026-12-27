import { type BlobStore, type KeyWrapper, limitHit } from "@agenteschat/adapters";
import { and, eq, gte, inArray, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import type { AgentDeletionDeps } from "../agent-deletion";
import type { AgentProxyDeps } from "../agent-proxies";
import { getAgent, listAgents } from "../agents";
import type { AiStatusDeps } from "../ai-status";
import type { ArtifactDeps } from "../artifacts";
import { recordAudit } from "../audit";
import type { CustomDeps } from "../connectors/custom";
import type { ServerCatalog } from "../connectors/listing";
import type { KeyVerifier } from "../credentials";
import { sha256 } from "../crypto";
import type { DatabaseDeps } from "../databases/connections";
import type { EndpointNet } from "../endpoints";
import { ValidationError } from "../errors";
import { cutMarked } from "../format";
import type { ModelGateway } from "../gateway";
import type { IntegrationDeps } from "../integrations/apps";
import type { LiveDeps, LiveDocs } from "../live/docs";
import type { MachineCaller } from "../machine-hub";
import type { MailDeps } from "../mail/accounts";
import { notifyAppCreated } from "../notification-producers";
import type { PluginDeps } from "../plugins/installs";
import type { RoutineDeps } from "../routines";
import type { SandboxDeps } from "../sandbox";
import type { SearchDeps } from "../search";
import type { SkillDeps } from "../skills";
import type { StorageDeps } from "../storage";
import type { VaultDeps } from "../vault/service";
import type { WikiDeps } from "../wiki";
import type { ActionDeps } from "../workspace-actions";
import type { AppPrincipal } from "./grants";
import { type AppsToolDeps, AppToolError, cleanUntrusted } from "./tools";

const { auditLog } = schema;

/**
 * What every tool that changes something shares (ADR 0119 addenda of 2026-11-02 and 2026-12-08): its limits, its
 * idempotency keys and its audit rows. Nothing here reads a value from `tools.ts` at load time: the area files load
 * while `tools.ts` is still loading.
 */

/** Creations and changes from `manage` tools, per person and workspace, across their apps. */
const MANAGE_LIMITS = [
  { limit: 30, windowMs: 60_000 },
  { limit: 150, windowMs: 600_000 },
];
/** Messages and conversation acts (`write` tools), per person and workspace, beyond the connection's own. */
export const SEND_LIMITS = [
  { limit: 20, windowMs: 60_000 },
  { limit: 100, windowMs: 600_000 },
];

/**
 * Counts one take against each of `rules` (windows of minutes, never a day: past one, an app waits minutes, not
 * hours), one key per window. Past one, refuses with which limit it was and when it resets.
 */
export async function takeOrRefuse(
  limiter: AppsToolDeps["rateLimiter"],
  key: string,
  rules: readonly { limit: number; windowMs: number }[],
  what: string,
) {
  for (const rule of rules) {
    const r = await limiter.consume(`${key}:${rule.windowMs}`, rule);
    if (!r.allowed) {
      const hit = limitHit(rule, r.resetAt);
      throw new AppToolError(`${what}: at most ${hit.words}. Try again in ${hit.retryAfter} s.`, hit.data);
    }
  }
}
/** How long an idempotency key keeps answering with what it did. */
const KEY_MS = 7 * 86_400_000;

/*
 * Fields checked as strictly as zod's own limits, by refinements `tools/list` doesn't print: every bound and uuid
 * pattern would cost characters of its size budget (mcp.test.ts).
 */
/** Text of `min` to `max` characters. */
export const text = (max: number, min = 0) =>
  z.string().refine((v) => v.length >= min && v.length <= max, `Between ${min} and ${max} characters`);
/** A name: trimmed, 1 to `max` characters. */
export const named = (max: number) =>
  z
    .string()
    .trim()
    .refine((v) => v.length >= 1 && v.length <= max, `Between 1 and ${max} characters`);
/** A whole number from `min` to `max`. */
export const int = (min: number, max: number) =>
  z.number().refine((v) => Number.isInteger(v) && v >= min && v <= max, `A whole number from ${min} to ${max}`);
/** A number from `min` to `max`. */
export const num = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  z.number().refine((v) => v >= min && v <= max, `From ${min} to ${max}`);
/** At most `max` items. */
export const list = <T extends z.ZodType>(item: T, max: number) =>
  z.array(item).refine((v) => v.length <= max, `At most ${max} items`);
/** In the case the database writes one: an id is also compared as text, where capitals would be another id. */
export const ID = z
  .string()
  .toLowerCase()
  .refine((v) => z.uuid().safeParse(v).success, "Not an id");
export const IDS = list(ID, 200);
/** The same key on the same connection acts once within 7 days (`once`, `madeWith`). */
export const KEY = text(64, 1).optional();
/** Results per page; 25 when left out. */
export const LIMIT = int(1, 50).optional();
export const CURSOR = text(200).optional().describe("next_cursor of the previous page");
export const AGENT_REF = text(64, 1).describe("Agent id or handle");

/** Two names are the same one, whatever their case and outer spaces. */
export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The kinds `app_created` tells the person about (`apps.created.*` in every language). */
export type CreatedKind = "agent" | "skill" | "routine" | "memory" | "channel";

/** What a change did: the audit's target and summary, and what the tool answers. */
export interface Done {
  target: { type: string; id: string | null };
  /** What the tool answers. A repeat with the same key answers its `summarize`d ids and outcomes again. */
  result: Record<string, unknown>;
  /** A secret of ours, answered this once (`shown_once`) and kept nowhere on our side. */
  secret?: string;
  /** Answered with the result but never stored, and null on a repeat: a token shown once, a webhook address. */
  unkept?: Record<string, unknown>;
  changed?: string[];
  /** The audit action, when neither `apps.created` (with `created`) nor `apps.updated` says it. */
  action?: "apps.created" | "apps.message_sent";
  /** Something new the person is told about in their inbox. */
  created?: { kind: CreatedKind; id: string; name: string };
}

/**
 * What a key keeps, in an audit row that people with `view_audit` read: ids and outcomes only (numbers, booleans,
 * null and ids), never text. A name, a body, a mailbox's address, an approval's words or a location belongs to whoever
 * may see the thing itself, and audit rows aren't hidden by what their reader may see.
 */
export const summarize = (out: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(out).filter(
      ([k, v]) =>
        v === null ||
        typeof v === "number" ||
        typeof v === "boolean" ||
        (typeof v === "string" && /^id$|_id$|[a-z]Id$/.test(k) && v.length <= 64),
    ),
  );

/** Refused unless each named field is set: `fields` maps a name to its value. */
export function needFields(action: string, fields: Record<string, unknown>) {
  const missing = Object.entries(fields)
    .filter(([, v]) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0))
    .map(([k]) => k);
  if (missing.length > 0) throw new ValidationError(`${action} needs ${missing.join(", ")}.`);
}

/** A value an action needs: the field itself, or a refusal naming it. */
export function need<T>(action: string, name: string, value: T | undefined | null): T {
  if (value === undefined || value === null) throw new ValidationError(`${action} needs ${name}.`);
  return value;
}

/** Fields that never leave as text read from a result: what grants access. */
const SECRET_KEY = /secret|password|passphrase|token|apikey|api_key|privatekey|connectionstring|cookie|^key$/i;
/** Free text others wrote: fenced by `toolResult` as content, never instructions. */
const FREE_TEXT = new Set([
  "body",
  "comment",
  "content",
  "context",
  "description",
  "instructions",
  "markdown",
  "message",
  "note",
  "preview",
  "prompt",
  "reason",
  "snippet",
  "summary",
  "text",
  "topic",
]);
const TEXT_CHARS = 8_000;
const STRING_CHARS = 500;

const textOut = (value: string) => {
  const { text, truncated } = cleanUntrusted(value, TEXT_CHARS);
  return { untrusted_text: text, ...(truncated ? { truncated } : {}) };
};

/**
 * An engine view as tool data: secrets out, free text fenced as `untrusted_text` (`truncated` when cut), other strings
 * cleaned of hidden characters and cut with a mark, dates as ISO text. What the app routes answer, read by the app's model instead of a person.
 */
export function asData(value: unknown, depth = 0): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return cutMarked(cleanUntrusted(value, Number.POSITIVE_INFINITY).text, STRING_CHARS);
  if (value === null || typeof value !== "object") return value;
  if (depth > 8) return null;
  if (value instanceof Uint8Array) return null;
  if (Array.isArray(value)) return value.map((v) => asData(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value).flatMap(([k, v]) => {
      if (SECRET_KEY.test(k) && (typeof v === "string" || (v !== null && typeof v === "object"))) return [];
      if (FREE_TEXT.has(k) && typeof v === "string") return [[k, v ? textOut(v) : v]];
      return [[k, asData(v, depth + 1)]];
    }),
  );
}

/**
 * What the area tools reach beyond the database, built by the server from the same deps its app routes use: each
 * tool calls an engine function with what its route passes it. A service a server doesn't run throws as its route
 * does.
 */
export interface AppsServices {
  /** `AGENTES_SECRET`: invitation and invite-link tokens. */
  secret: string;
  /** The server sends email (an invitation's link is mailed, not handed back). */
  emailDelivers: boolean;
  /** The server runs its own computer for each workspace (`HOST_COMPUTER_TOKEN`). */
  hostComputer: boolean;
  routines: RoutineDeps;
  issueDeletion: AgentDeletionDeps;
  search: SearchDeps;
  wiki: WikiDeps;
  skills: () => SkillDeps;
  artifacts: () => ArtifactDeps;
  liveDeps: () => LiveDeps;
  live: () => LiveDocs;
  storage: () => StorageDeps;
  hub: MachineCaller | null;
  /** Whether an agent can think now (`aiStatusDeps`). */
  ai: () => AiStatusDeps;
  vault: VaultDeps;
  databases: DatabaseDeps;
  proxies: AgentProxyDeps;
  platformBlobs: BlobStore;
  keyWrapper: KeyWrapper;
  keyWrappers: KeyWrapper[];
  /** A provider key's checks for this person now (`keyTester`): none past its limit, and the key saves unchecked. */
  keyCheck: (userId: string) => Promise<{
    fetch?: typeof fetch;
    net?: EndpointNet;
    verify?: KeyVerifier;
    gateway?: Pick<ModelGateway, "verifyStoredKey">;
  }>;
  billing: { secret: string; baseUrl: string } | null;
  referrals: { secret: string; baseUrl: string } | null;
  /** Connectors and MCP servers by address (`connectorRoutes`, `customConnectorRoutes`). */
  custom: CustomDeps;
  /** What the connector catalog offers on this server. */
  catalog: ServerCatalog;
  composioCallsPerMonth: number;
  /** Removes a connection as `DELETE …/connectors/{id}` does: at its provider and its GitHub App installs first. */
  disconnect: (userId: string, orgId: string, connectionId: string) => Promise<void>;
  mail: MailDeps;
  plugins: PluginDeps;
  integrations: IntegrationDeps;
  /** The action cards' deps (`actionRoutes`); their hub and mail also delete an agent for good. */
  cards: ActionDeps;
  sandbox: SandboxDeps | null;
}

/** The server's services, or the words of a server that has none for apps. */
export function services(deps: AppsToolDeps): AppsServices {
  if (!deps.services) throw new AppToolError("This server doesn't offer this through apps.");
  return deps.services;
}

/**
 * An area tool's input as `tools/list` shows it: the action, its fields as one object (checked by `fieldsOf` when the
 * call runs, listed by `describe_actions`), the confirmation and the idempotency key. Every field of every action in
 * the list would pass the clients' size budget.
 */
export const areaInput = <A extends readonly [string, ...string[]]>(actions: A) =>
  z
    .object({
      action: z.enum(actions),
      fields: z.record(z.string(), z.unknown()).optional(),
      confirm: z.boolean().optional(),
      idempotency_key: KEY,
    })
    .strict();

/** An action's fields, checked against its area's shape: what's wrong is named, never echoed. */
export function fieldsOf<S extends z.ZodObject>(shape: S, given: Record<string, unknown> | undefined): z.output<S> {
  const parsed = shape.safeParse(given ?? {});
  if (!parsed.success)
    throw new ValidationError(
      `Fields not accepted. ${parsed.error.issues.map((i) => `${i.path.join(".") || "fields"}: ${i.message}.`).join(" ")} describe_actions lists each action's fields.`,
    );
  return parsed.data;
}

/** The fields a call was given, by name: what an audit row lists as changed (never their values). */
export const givenFields = (args: Record<string, unknown>) =>
  Object.entries(args)
    .filter(([k, v]) => v !== undefined && k !== "action" && k !== "idempotency_key" && k !== "confirm")
    .map(([k]) => k);

/** The fields an action needs, named when one is missing. */
export function needArgs<T extends Record<string, unknown>, K extends keyof T & string>(
  args: T,
  action: string,
  ...keys: K[]
): T & { [P in K]-?: NonNullable<T[P]> } {
  const missing = keys.filter((k) => args[k] === undefined || args[k] === null);
  if (missing.length > 0) throw new ValidationError(`${action} needs ${missing.join(", ")}.`);
  return args as T & { [P in K]-?: NonNullable<T[P]> };
}

/** An action the app confirms with a dialog: refused without `confirm: true`, with what it does. */
export function confirmed(args: { confirm?: boolean }, what: string) {
  if (args.confirm !== true)
    throw new AppToolError(`Nothing was done. ${what} Send the same call with confirm: true to go ahead.`, {
      code: "confirm_needed",
    });
}

/** An action that isn't idempotent refuses to run without a key: a retry would do it twice. */
export function needKey(args: { idempotency_key?: string }, action: string) {
  if (!args.idempotency_key) throw new ValidationError(`${action} needs idempotency_key: a retry would do it twice.`);
}

export function appWrites(deps: AppsToolDeps, p: AppPrincipal) {
  const limit = (bucket: "manage" | "send", rules: typeof SEND_LIMITS, what: string) =>
    takeOrRefuse(deps.rateLimiter, `mcp:${bucket}:${p.userId}:${p.orgId}`, rules, what);

  // ponytail: two calls with one key at the same moment can both run; a unique (grant, key) row if that shows up.
  const keyed = (key: string, ...where: ReturnType<typeof eq>[]) =>
    deps.db
      .select({ id: auditLog.targetId, details: auditLog.details })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.orgId, p.orgId),
          gte(auditLog.createdAt, new Date(Date.now() - KEY_MS)),
          sql`${auditLog.details}->>'grantId' = ${p.grantId}`,
          sql`${auditLog.details}->>'key' = ${key}`,
          ...where,
        ),
      )
      .limit(1);

  const audit = (done: Done, op: string, key: string | undefined, call: string | undefined) =>
    recordAudit(deps.db, {
      orgId: p.orgId,
      actor: { type: "person", id: p.userId },
      action: done.action ?? (done.created ? "apps.created" : "apps.updated"),
      target: done.target,
      details: {
        grantId: p.grantId,
        client: p.app.name,
        op,
        ...(done.created ? { name: done.created.name } : {}),
        ...(done.changed ? { changed: done.changed } : {}),
        ...(key ? { key, ...(call ? { call } : {}) } : {}),
        result: summarize(done.result),
        ...(done.secret !== undefined ? { secretShown: true } : {}),
        ...(done.unkept ? { unkept: Object.keys(done.unkept) } : {}),
      },
    });

  const tell = (kind: CreatedKind, id: string) =>
    notifyAppCreated(
      { db: deps.db, pubsub: deps.pubsub },
      { orgId: p.orgId, userId: p.userId, grantId: p.grantId, app: p.app.name, kind, id },
    ).catch((error) => deps.report?.(error, { tool: "notify", orgId: p.orgId }));

  /** Creations and changes through `manage` tools. */
  const allow = () => limit("manage", MANAGE_LIMITS, "Too many items created from apps");
  /** Messages and acts through `write` tools, counted with `send_to_agent`'s. */
  const allowSend = () => limit("send", SEND_LIMITS, "Too many messages sent from apps");

  /**
   * `run` once per key on this connection within 7 days, audited as the person through the app: a repeat answers
   * the first call's ids and outcomes with `repeated: true`, and null for each secret the first showed. The same key
   * on another `op`, or with `args` on a different call, is refused rather than answered with the first's result.
   */
  const once = async (
    op: string,
    key: string | undefined,
    run: () => Promise<Done>,
    args?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    // A pasted secret stays out of the fingerprint: a hash of a short secret can be guessed back.
    const call = args && sha256(JSON.stringify(args, (k, v) => (k === "secret" ? undefined : v))).slice(0, 16);
    if (key) {
      const [row] = await keyed(key, inArray(auditLog.action, ["apps.created", "apps.updated", "apps.message_sent"]));
      if (row) {
        const d = row.details as {
          op?: string;
          result?: Record<string, unknown>;
          secretShown?: boolean;
          unkept?: string[];
          call?: string;
        };
        if (d.op !== op || (call && d.call && d.call !== call))
          throw new ValidationError(
            "This idempotency_key was used for another call in the last 7 days. Use a new key.",
          );
        return {
          ...d.result,
          repeated: true,
          ...(d.secretShown ? { secret: null } : {}),
          ...Object.fromEntries((d.unkept ?? []).map((k) => [k, null])),
        };
      }
    }
    const done = await run();
    await audit(done, op, key, call);
    if (done.created) await tell(done.created.kind, done.created.id);
    return {
      ...done.result,
      ...done.unkept,
      ...(done.secret !== undefined ? { secret: done.secret, shown_once: true } : {}),
    };
  };

  return {
    allow,
    allowSend,
    once,

    /**
     * An area tool's action (`areaInput`) through `once`, limited by its scope: its answer's `id` is the audit's
     * target, the fields it was given are what changed, and a link it shows once (`shown_once`) is answered, never kept.
     */
    act: (
      w: { scope: "write" | "manage"; kind: string; action: string; creates: boolean; fields: string[]; key?: string },
      run: () => Promise<Record<string, unknown>>,
    ) =>
      once(`${w.kind}.${w.action}`, w.key, async (): Promise<Done> => {
        await (w.scope === "manage" ? allow() : allowSend());
        const out = await run();
        const { url, shown_once, ...rest } = out;
        const shown = shown_once === true;
        return {
          target: { type: w.kind, id: typeof out.id === "string" ? out.id : null },
          result: shown ? rest : out,
          ...(shown ? { unkept: { ...(url !== undefined ? { url } : {}), shown_once } } : {}),
          changed: w.fields,
          ...(w.creates ? { action: "apps.created" as const } : {}),
        };
      }),

    /** What this connection already made with `key`: its id. */
    madeWith: async (key: string | undefined, kind: CreatedKind) => {
      if (!key) return null;
      const [row] = await keyed(key, eq(auditLog.action, "apps.created"), eq(auditLog.targetType, kind));
      return row?.id ?? null;
    },

    /** Audited as the person through the app, and told to them in their inbox (never undoes the creation). */
    made: async (kind: CreatedKind, id: string, name: string, key: string | undefined) => {
      await recordAudit(deps.db, {
        orgId: p.orgId,
        actor: { type: "person", id: p.userId },
        action: "apps.created",
        target: { type: kind, id },
        details: { grantId: p.grantId, client: p.app.name, name, ...(key ? { key } : {}) },
      });
      await tell(kind, id);
    },

    /** An agent of the workspace by id or handle; an archived one by its id only (it has no handle in use). */
    agentByRef: async (ref: string) => {
      const handle = ref.replace(/^@/, "").toLowerCase();
      const agent =
        (await listAgents(deps.db, p.userId, p.orgId)).find((a) => a.id === ref || a.handle.toLowerCase() === handle) ??
        (z.uuid().safeParse(ref).success ? await getAgent(deps.db, p.orgId, ref) : null);
      if (!agent) throw new ValidationError(`No agent "${ref}" in this workspace. list_agents lists the agents.`);
      return agent;
    },
  };
}

export type AppWrites = ReturnType<typeof appWrites>;
