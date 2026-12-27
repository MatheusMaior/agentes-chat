/**
 * Installing a plugin on one agent (ADR 0280). The person fills in what the recipe asks (`keys`, `file`, `token`);
 * the server keeps it in the Vault, shared with that agent only, then drives the rest on the agent's computer, one
 * `exec` at a time as the agent, approved by the person's click: the program (`program`), its keys (`configure`, the
 * values sealed to the computer as the Vault's keys are, ADR 0144), a sign-in a person finishes (`scan`, `signIn`,
 * `device`, `ask`) and a last look at the account (`check`).
 *
 * Nothing waits on a socket: a replica takes a lease on the install (`leaseUntil`) and drives it while it has work
 * there, and whoever looks at it next (the flow's polling, the worker's sweep) picks it up where it stopped, on any
 * replica, after any restart. A sign-in waiting for a person runs on the computer in the background and is read by
 * short checks that wait there for a change (`loginStatusScript`).
 */
import {
  type ExecVault,
  type PubSub,
  SECRET_NAME,
  sealSecret as sealForComputer,
  VAULT_PROTOCOL,
  vaultAad,
} from "@agenteschat/adapters";
import { and, type Database, eq, inArray, isNull, lt, ne, or, schema, sql } from "@agenteschat/db";
import { getAgent, requireAgentManager } from "../agents";
import { ACCESS_COLUMNS, type AgentAccessFields, listsAgentTo, managesAgent } from "../audience";
import { recordAudit } from "../audit";
import {
  type ConnectorDeps,
  createApiKeyConnection,
  revokeAtProvider,
  revokeConnection,
} from "../connectors/connections";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { publishOrgEvent, publishVaultChanged } from "../events";
import type { MachineCaller } from "../machine-hub";
import { computerTarget, MachineOfflineError, MachinePausedError } from "../machines";
import { can, type Membership, requirePermission } from "../organizations";
import { isRightHand } from "../right-hand";
import { createRoutine, deleteRoutine, type RoutineDeps } from "../routines";
import { CONNECTOR_ALL } from "../tools/scopes";
import { createVaultItem, type VaultDeps } from "../vault";
import { openItemValue } from "../vault/seal";
import {
  fileLooks,
  isPluginId,
  PLUGIN_IDS,
  type PluginField,
  type PluginId,
  type PluginRecipe,
  type PluginStep,
  pluginRecipe,
  serviceAccountEmail,
} from "./catalog";
import {
  ascCheckScript,
  gplayCheckScript,
  gplayConfigureScript,
  heygenCheckScript,
  heygenLoginScript,
  installScript,
  loginStatusOf,
  loginStatusScript,
  markerOf,
  PLUGIN_CREDENTIAL,
  pluginTokenUrl,
  removeScript,
  serverTokenConfigureScript,
  stopLoginScript,
  whatsappCheckScript,
  whatsappKeepScript,
  whatsappLoginScript,
  xCheckScript,
  xCodeScript,
  xConfigureScript,
  xLoginScript,
} from "./scripts";
import { newPluginCredential } from "./tokens";

const { agentPlugins, agents, agentScopes, vaultItems } = schema;
type Row = typeof agentPlugins.$inferSelect;

export type PluginStatus = "installing" | "waiting" | "ready" | "broken" | "failed";

export interface PluginDeps {
  db: Database;
  pubsub?: PubSub;
  /** The computers' hub: without it nothing installs (Telegram's plugin needs none). */
  machines?: MachineCaller;
  vault?: VaultDeps;
  /** Telegram's plugin is the native connector (ADR 0170). */
  connectors?: ConnectorDeps;
  /** Telegram's plugin answers through a routine of the agent's. */
  routines?: RoutineDeps;
  /** Where X sends the person's browser back to (`xCallbackUrl`). */
  publicUrl: string;
  now?: () => Date;
}

/** Where the X sign-in comes back to: the address the person registers in their X app. */
export const xCallbackUrl = (publicUrl: string) => `${publicUrl.replace(/\/$/, "")}/api/app/plugins/x-api/callback`;

/**
 * The phone app's link (its scheme in apps/mobile/app.config.ts) that X's return goes on to when the phone app opened
 * the sign-in page: its browser has no session of ours, so the app finishes with its own (`POST …/plugins/x-api/return`,
 * the state still bound to who started it), as a connector's OAuth does (`connectors/oauth-return.ts`).
 */
export const X_APP_RETURN = "agenteschat://connectors/plugin-return";

/** The phone app's link with what X sent back (`search`: the query, `?state=…&code=…` or `?error=…`). */
export function xAppReturnUrl(search: string): string {
  const query = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).toString();
  return query ? `${X_APP_RETURN}?${query}` : X_APP_RETURN;
}

/** The steps a person does, filled in before the install starts. */
const INPUT_STEPS = new Set<PluginStep>(["keys", "file", "token"]);
/** The steps the server drives, in the recipe's order. */
const driven = (recipe: PluginRecipe) => recipe.steps.filter((s) => !INPUT_STEPS.has(s));

/** A lease on an install, renewed at each step: longer than the longest step (the program's download). */
const LEASE_MS = 6 * 60_000;
/**
 * How long a code to scan, a sign-in page or a code to type on the service's page (HeyGen's lasts 10 minutes) stays
 * up before the person asks for a new one.
 */
const SCAN_FOR_MS = 5 * 60_000;
const SIGN_IN_FOR_MS = 15 * 60_000;
const DEVICE_FOR_MS = 10 * 60_000;
/** How long the flow keeps checking an invitation in Play Console itself, and how often; the sweep goes on after. */
const ASK_FOR_MS = 15 * 60_000;
const ASK_EVERY_MS = 20_000;
/** A ready plugin is looked at again this often (WhatsApp is kept linked by it). */
export const PLUGIN_CHECK_EVERY_MS = 6 * 60 * 60_000;
/** A waiting invitation is looked at by the sweep this often. */
const ASK_SWEEP_EVERY_MS = 10 * 60_000;

/** What an install's screen shows of `detail` to who goes on with it (`maySignIn`): nothing only the server uses. */
const SHOWN_DETAIL = [
  "qr",
  "code",
  "url",
  "callbackUrl",
  "linked",
  "phase",
  "email",
  "need",
  "apiLink",
  "said",
  "expired",
  "link",
  "phone",
] as const;
/** What anyone who sees the agent gets of it: how far it is, and the bot's public link. */
const STATE_DETAIL = [
  "linked",
  "phase",
  "need",
  "expired",
  "link",
] as const satisfies readonly (typeof SHOWN_DETAIL)[number][];

export interface PluginInstallView {
  id: string;
  plugin: PluginId;
  agentId: string;
  status: PluginStatus;
  step: PluginStep | null;
  /** The account it is signed in to, as people know it. */
  account: string | null;
  /** Why it stopped or broke (`plugin.error.<code>` in the apps). */
  error: string | null;
  version: string | null;
  machine: { id: string; name: string } | null;
  detail: Partial<Record<(typeof SHOWN_DETAIL)[number], unknown>>;
  installedByUserId: string | null;
  readyAt: string | null;
  checkedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function viewOf(row: Row, signsIn: boolean, machineName: string | null): PluginInstallView {
  const detail: PluginInstallView["detail"] = {};
  for (const key of signsIn ? SHOWN_DETAIL : STATE_DETAIL)
    if (row.detail[key] !== undefined) detail[key] = row.detail[key];
  return {
    id: row.id,
    plugin: row.plugin as PluginId,
    agentId: row.agentId,
    status: row.status as PluginStatus,
    step: (row.step as PluginStep | null) ?? null,
    account: row.account,
    error: row.error,
    version: row.version,
    machine: row.machineId ? { id: row.machineId, name: machineName ?? "" } : null,
    detail,
    installedByUserId: row.installedByUserId,
    readyAt: iso(row.readyAt),
    checkedAt: iso(row.checkedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** An install as someone sees it. `signsIn`: they go on with its sign-in (`maySignIn`), so its code and page show. */
interface Seen {
  row: Row;
  signsIn: boolean;
}

async function viewsOf(db: Database, seen: Seen[]): Promise<PluginInstallView[]> {
  const ids = [...new Set(seen.map(({ row }) => row.machineId).filter((id): id is string => Boolean(id)))];
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const found = await db
      .select({ id: schema.machines.id, name: schema.machines.name })
      .from(schema.machines)
      .where(inArray(schema.machines.id, ids));
    for (const m of found) names.set(m.id, m.name);
  }
  return seen.map(({ row, signsIn }) =>
    viewOf(row, signsIn, row.machineId ? (names.get(row.machineId) ?? null) : null),
  );
}

/** One install, for who started it. */
const ownView = async (db: Database, row: Row) => (await viewsOf(db, [{ row, signsIn: true }]))[0] as PluginInstallView;

/**
 * Who goes on with an install's sign-in, and so sees its code, its page and what its program said: who started it (the
 * account that signs in is theirs to pick, as a computer's AI accounts are), while they may still install on the agent.
 */
const maySignIn = (row: Row, agent: AgentAccessFields, actorId: string, membership: Membership) =>
  row.installedByUserId === actorId && managesAgent(agent, actorId, membership) && can(membership, "manage_connectors");

/** The installs a member sees: those of the agents their lists name (`listsAgentTo`), so not of one private to others. */
async function seenInstalls(
  db: Database,
  actorId: string,
  orgId: string,
  of: { agentId?: string; id?: string },
): Promise<Seen[]> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const rows = await db
    .select({ row: agentPlugins, agent: ACCESS_COLUMNS })
    .from(agentPlugins)
    .innerJoin(agents, eq(agents.id, agentPlugins.agentId))
    .where(
      and(
        eq(agentPlugins.orgId, orgId),
        of.agentId ? eq(agentPlugins.agentId, of.agentId) : undefined,
        of.id ? eq(agentPlugins.id, of.id) : undefined,
      ),
    )
    .orderBy(agentPlugins.createdAt);
  return rows
    .filter(({ agent }) => listsAgentTo(agent, actorId, membership))
    .map(({ row, agent }) => ({ row, signsIn: maySignIn(row, agent, actorId, membership) }));
}

async function seenInstall(db: Database, actorId: string, orgId: string, id: string): Promise<Seen> {
  const [seen] = await seenInstalls(db, actorId, orgId, { id });
  if (!seen) throw new NotFoundError("Plugin not found", "plugin.not_found");
  return seen;
}

const publishPluginsChanged = (pubsub: PubSub | undefined, orgId: string) =>
  publishOrgEvent(pubsub, { type: "org.broadcast", orgId, event: { type: "plugins.changed" } });

/** The plugins (every agent's, or one agent's) of the agents a member's lists name: a sign-in's code only to its own. */
export async function listPlugins(
  deps: Pick<PluginDeps, "db">,
  actorId: string,
  orgId: string,
  agentId?: string,
): Promise<PluginInstallView[]> {
  return viewsOf(deps.db, await seenInstalls(deps.db, actorId, orgId, { agentId }));
}

async function rowOf(db: Database, orgId: string, id: string): Promise<Row> {
  const [row] = await db
    .select()
    .from(agentPlugins)
    .where(and(eq(agentPlugins.orgId, orgId), eq(agentPlugins.id, id)));
  if (!row) throw new NotFoundError("Plugin not found", "plugin.not_found");
  return row;
}

/**
 * One install, as its flow polls it. Looking at one that is mid-way and that no replica drives (its lease ran out: a
 * restart, a deploy) picks it up again here.
 */
export async function getPlugin(deps: PluginDeps, actorId: string, orgId: string, id: string) {
  const seen = await seenInstall(deps.db, actorId, orgId, id);
  if (resumable(seen.row, nowOf(deps))) void drivePlugin(deps, seen.row.id);
  const [view] = await viewsOf(deps.db, [seen]);
  return view as PluginInstallView;
}

const nowOf = (deps: Pick<PluginDeps, "now">) => deps.now?.() ?? new Date();

/**
 * An install mid-way that no replica drives now. A sign-in past its time waits for the person to ask for a new one;
 * an invitation is looked at again at most every 20 seconds, however often its flow polls.
 */
const resumable = (row: Row, now: Date) =>
  (row.status === "installing" || row.status === "waiting") &&
  (!row.leaseUntil || row.leaseUntil < now) &&
  !row.detail.expired &&
  !(row.status === "waiting" && row.step === "ask" && now.getTime() - row.updatedAt.getTime() < ASK_EVERY_MS);

/**
 * An install in place or under way, whether a replica drives it now or not: only a failed or broken one, or one whose
 * code or sign-in page ran out, is installed again.
 */
const inPlace = (row: Row) =>
  row.status === "ready" || row.status === "installing" || (row.status === "waiting" && !row.detail.expired);

// ── Installing ───────────────────────────────────────────────────

export interface PluginInstallInput {
  plugin: string;
  agentId: string;
  /** What the recipe's `fields` ask, by id: a file's text as it is (a binary one in base64). */
  values?: Record<string, string>;
  /** WhatsApp: a code to type on the phone instead of one to scan. */
  phone?: string;
}

/** A Vault key's variable for this agent: `ASC_KEY_ID` → `ASC_KEY_ID_NICO`. */
export function pluginKeyName(base: string, handle: string): string {
  // Runs of anything else become one `_`, none at either end (a split, linear on any handle).
  const suffix = handle
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean)
    .join("_");
  const name = `${base}_${suffix || "AGENT"}`.slice(0, 60);
  return SECRET_NAME.test(name) ? name : base;
}

/** Each field's value, trimmed and checked as the recipe says, or a refusal naming the field. */
function cleanValues(recipe: PluginRecipe, values: Record<string, string> | undefined) {
  const out: { field: PluginField; value: string }[] = [];
  for (const field of recipe.fields) {
    const raw = values?.[field.id];
    const value = typeof raw === "string" ? (field.kind === "file" ? raw : raw.trim()) : "";
    if (!value.trim()) throw new ValidationError(`${field.id} is missing`, "plugin.field_missing", { field: field.id });
    if (field.kind === "file") {
      if (field.maxBytes && new TextEncoder().encode(value).byteLength > field.maxBytes) {
        throw new ValidationError(`${field.id} is too large`, "plugin.file_too_large", { field: field.id });
      }
      if (!fileLooks(recipe.id, value)) {
        throw new ValidationError(`${field.id} isn't the file asked for`, "plugin.file_wrong", { field: field.id });
      }
    } else if (field.pattern && !field.pattern.test(value)) {
      throw new ValidationError(`${field.id} doesn't look right`, "plugin.field_wrong", { field: field.id });
    }
    out.push({ field, value });
  }
  return out;
}

/** Whether a computer runs commands for its agents at all (its owner's switch, or `--no-exec`). */
const commandsOn = (status: { access?: { tools?: { commands?: boolean } } | null; execAllowed: boolean }) =>
  status.access?.tools ? status.access.tools.commands === true : status.execAllowed;

/**
 * Installs a plugin on an agent, or installs it again (a failed or broken one, or one whose sign-in expired): who
 * manages the agent and the workspace's connectors. Its values go to the Vault, then the server drives the rest; the
 * answer is the install as its flow first shows it.
 */
export async function installPlugin(
  deps: PluginDeps,
  actorId: string,
  orgId: string,
  input: PluginInstallInput,
  /** `app`: the phone app installs it, so a sign-in page it opens comes back to the app (`X_APP_RETURN`). */
  opts: { app?: boolean } = {},
): Promise<PluginInstallView> {
  const { db } = deps;
  if (!isPluginId(input.plugin)) throw new ValidationError("Unknown plugin", "plugin.unknown");
  const recipe = pluginRecipe(input.plugin);
  await requireAgentManager(db, actorId, orgId, input.agentId);
  const membership = await requirePermission(db, actorId, orgId, "manage_connectors");
  const agent = await getAgent(db, orgId, input.agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  if (isRightHand(agent)) {
    throw new ValidationError("Plugins go on the team's agents, not on someone's right hand", "plugin.right_hand");
  }
  const values = cleanValues(recipe, input.values);
  const phone = input.phone?.replace(/\D/g, "") ?? "";
  if (input.phone !== undefined && (phone.length < 8 || phone.length > 15)) {
    throw new ValidationError("That phone number doesn't look right", "plugin.phone_wrong");
  }

  const [existing] = await db
    .select()
    .from(agentPlugins)
    .where(and(eq(agentPlugins.agentId, agent.id), eq(agentPlugins.plugin, recipe.id)));
  if (existing && inPlace(existing)) {
    throw new ConflictError("This agent already has this plugin", "plugin.installed");
  }

  let machineId: string | null = null;
  if (recipe.program) {
    const hub = deps.machines;
    if (!hub) throw new ConflictError("Computers aren't available on this server", "plugin.no_computers");
    const target = await computerTarget(db, orgId, agent.id);
    if (target.kind !== "machine") throw new ConflictError("This agent has no computer", "plugin.no_computer");
    const status = await hub.status(target.machineId);
    if (!status?.online) {
      throw new ConflictError(`${target.name} is offline`, "plugin.computer_offline", { computer: target.name });
    }
    if (status.os === "win32" || status.os === "windows") {
      throw new ConflictError("Plugins run on Linux and macOS computers", "plugin.unsupported_os");
    }
    if (!commandsOn(status)) {
      throw new ConflictError(`${target.name} doesn't run commands`, "plugin.commands_off", { computer: target.name });
    }
    if (values.length > 0 && status.protocol < VAULT_PROTOCOL) {
      throw new ConflictError(`${target.name} needs an update`, "plugin.computer_update", { computer: target.name });
    }
    // Where the agents share one user (the person's own computer), they share the program's sign-in too: one each.
    if (status.mode !== "system") {
      const [taken] = await db
        .select({ name: agents.name })
        .from(agentPlugins)
        .innerJoin(agents, eq(agents.id, agentPlugins.agentId))
        .where(
          and(
            eq(agentPlugins.orgId, orgId),
            eq(agentPlugins.plugin, recipe.id),
            eq(agentPlugins.machineId, target.machineId),
            ne(agentPlugins.agentId, agent.id),
            ne(agentPlugins.status, "failed"),
          ),
        );
      if (taken) {
        throw new ConflictError(`${taken.name} already has it on ${target.name}`, "plugin.computer_taken", {
          agent: taken.name,
          computer: target.name,
        });
      }
    }
    machineId = target.machineId;
  }

  // Again from the start: what the last try kept goes first.
  if (existing) await undoInstall(deps, actorId, existing, { computer: false });

  const scope = deps.vault && can(membership, "manage_credentials") ? "team" : "personal";
  const vaultItemIds: string[] = [];
  const keyNames: Record<string, string> = {};
  if (values.length > 0) {
    const vault = deps.vault;
    if (!vault) throw new ConflictError("The Vault isn't available on this server", "plugin.no_vault");
    try {
      for (const { field, value } of values) {
        const keyName = await freeKeyName(db, orgId, scope === "team" ? null : actorId, field.key, agent.handle);
        const item = await createVaultItem(vault, actorId, orgId, {
          kind: "key",
          scope,
          title: "",
          keyName,
          secret: value,
          // A key the server signs with stays out of every agent's reach: the computer gets only tokens (ADR 0280 §4).
          access: {
            everyone: false,
            roleIds: [],
            userIds: [],
            allAgents: false,
            agentIds: recipe.serverToken ? [] : [agent.id],
          },
        });
        vaultItemIds.push(item.id);
        keyNames[field.id] = keyName;
      }
    } catch (error) {
      await dropVaultItems(deps, actorId, orgId, vaultItemIds);
      throw error;
    }
  }

  const now = nowOf(deps);
  const steps = driven(recipe);
  const values0 = {
    orgId,
    agentId: agent.id,
    plugin: recipe.id,
    machineId,
    status: "installing",
    step: steps[0] ?? "check",
    detail: {
      keys: keyNames,
      ...(phone ? { phone } : {}),
      ...(opts.app ? { app: true } : {}),
    } as Record<string, unknown>,
    account: null,
    error: null,
    connectionId: null,
    vaultItemIds,
    version: null,
    installedByUserId: actorId,
    leaseUntil: null,
    checkedAt: null,
    readyAt: null,
    updatedAt: now,
  };
  const [row] = existing
    ? await db.update(agentPlugins).set(values0).where(eq(agentPlugins.id, existing.id)).returning()
    : await db.insert(agentPlugins).values(values0).returning();
  if (!row) throw new Error("plugin insert returned nothing");
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "agent.plugin_installed",
    target: { type: "agent", id: agent.id },
    details: { plugin: recipe.id, ...(machineId ? { machineId } : {}) },
  });

  if (recipe.id === "telegram") {
    try {
      const ready = await connectTelegram(deps, actorId, row, values[0]?.value ?? "");
      await publishPluginsChanged(deps.pubsub, orgId);
      return ownView(db, ready);
    } catch (error) {
      // Nothing of a refused bot stays: its key and the install go.
      await dropVaultItems(deps, actorId, orgId, row.vaultItemIds);
      await db.delete(agentPlugins).where(eq(agentPlugins.id, row.id));
      throw error;
    }
  }
  await publishPluginsChanged(deps.pubsub, orgId);
  void drivePlugin(deps, row.id);
  return ownView(db, row);
}

/** A variable name free in that scope of the Vault: the plain one, else with a number. */
async function freeKeyName(db: Database, orgId: string, ownerUserId: string | null, base: string, handle: string) {
  const plain = pluginKeyName(base, handle);
  for (let n = 1; n < 50; n++) {
    const name = n === 1 ? plain : `${plain.slice(0, 57)}_${n}`;
    const [taken] = await db
      .select({ id: vaultItems.id })
      .from(vaultItems)
      .where(
        and(
          eq(vaultItems.orgId, orgId),
          isNull(vaultItems.connectionId),
          ownerUserId ? eq(vaultItems.ownerUserId, ownerUserId) : isNull(vaultItems.ownerUserId),
          eq(vaultItems.keyName, name),
        ),
      )
      .limit(1);
    if (!taken) return name;
  }
  throw new ConflictError("No free key name", "plugin.no_key_name");
}

/**
 * Removes the Vault keys an install saved (they were saved for it alone), with the audit line the Vault's own delete
 * writes (ADR 0144): a key leaving the Vault is always on record, whoever took it out.
 */
async function dropVaultItems(
  deps: Pick<PluginDeps, "db" | "pubsub">,
  actorId: string,
  orgId: string,
  ids: readonly string[],
) {
  if (ids.length === 0) return;
  const gone = await deps.db.transaction(async (tx) => {
    const rows = await tx
      .delete(vaultItems)
      .where(and(eq(vaultItems.orgId, orgId), inArray(vaultItems.id, [...ids])))
      .returning({ id: vaultItems.id });
    if (rows.length > 0)
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: actorId },
        action: "vault.items_deleted",
        target: { type: "vault", id: null },
        details: { count: rows.length, ids: rows.slice(0, 20).map((r) => r.id) },
      });
    return rows.length;
  });
  if (gone > 0) await publishVaultChanged(deps.pubsub, orgId);
}

// ── Telegram: the native connector, for one agent ────────────────

const TELEGRAM_ROUTINE_PROMPT = [
  "Someone wrote to your Telegram bot. Read the conversation (the Telegram tools' read_messages, the chat in the event) and answer them there as the bot, in their language, with send_message.",
  "Answer what you can from what you know and can look up. If they ask for something only a person on the team can decide, say you'll pass it on and hand it off to the team.",
].join(" ");

/**
 * Telegram's plugin: the workspace's bot connected by its token (ADR 0170), its tools for this agent alone, and a
 * routine of the agent's that answers what people write to it. One bot per workspace: a new token takes its place.
 */
async function connectTelegram(deps: PluginDeps, actorId: string, row: Row, token: string): Promise<Row> {
  const { db } = deps;
  const connectors = deps.connectors;
  if (!connectors) throw new ConflictError("Connectors aren't available on this server", "plugin.no_connectors");
  let connection: Awaited<ReturnType<typeof createApiKeyConnection>>;
  try {
    connection = await createApiKeyConnection(connectors, actorId, row.orgId, {
      connector: "telegram",
      apiKey: token,
      initialAgentIds: [row.agentId],
    });
  } catch (error) {
    if (error instanceof ConflictError)
      throw new ConflictError("Telegram is already connected", "plugin.telegram_taken");
    if (error instanceof ValidationError && error.code === "connector.key_refused") {
      throw new ValidationError("Telegram refused that token", "plugin.token_refused");
    }
    throw error;
  }
  // In place of a bot connected before, it took over that one's grants: this agent alone keeps them.
  await db
    .delete(agentScopes)
    .where(and(eq(agentScopes.connectionId, connection.id), ne(agentScopes.agentId, row.agentId)));
  const [granted] = await db
    .select({ id: agentScopes.id })
    .from(agentScopes)
    .where(and(eq(agentScopes.connectionId, connection.id), eq(agentScopes.agentId, row.agentId)));
  if (!granted) {
    await db.insert(agentScopes).values({
      orgId: row.orgId,
      agentId: row.agentId,
      connectionId: connection.id,
      scope: CONNECTOR_ALL,
      grantedByUserId: actorId,
    });
  }
  let routineId: string | null = null;
  if (deps.routines) {
    const base = {
      agentId: row.agentId,
      name: "Telegram",
      prompt: TELEGRAM_ROUTINE_PROMPT,
      target: { type: "dm" as const },
      trigger: { type: "event" as const, event: "telegram.message" as const },
      access: "act" as const,
      report: "when_new" as const,
    };
    const sends = [`${connection.toolPrefix}_send_message`, `${connection.toolPrefix}_send_file`];
    // Its answers go out on their own when the person decides the agent's approvals; else each one asks them.
    const routine = await createRoutine(deps.routines, actorId, row.orgId, { ...base, ownActions: sends })
      .catch(() => createRoutine(deps.routines as RoutineDeps, actorId, row.orgId, base))
      .catch(() => null);
    routineId = routine?.id ?? null;
  }
  const username = connection.accountLabel?.replace(/^@/, "") ?? null;
  const now = nowOf(deps);
  const [ready] = await db
    .update(agentPlugins)
    .set({
      status: "ready",
      step: null,
      account: connection.accountLabel ?? null,
      connectionId: connection.id,
      detail: {
        ...row.detail,
        ...(routineId ? { routineId } : {}),
        ...(username ? { link: `https://t.me/${username}` } : {}),
      },
      readyAt: now,
      checkedAt: now,
      updatedAt: now,
    })
    .where(eq(agentPlugins.id, row.id))
    .returning();
  return ready ?? row;
}

// ── Driving an install on the computer ───────────────────────────

/** Takes the lease on an install that needs driving, or null when another replica holds it or nothing is left. */
async function claim(deps: PluginDeps, id: string): Promise<Row | null> {
  const now = nowOf(deps);
  const [row] = await deps.db
    .update(agentPlugins)
    .set({ leaseUntil: new Date(now.getTime() + LEASE_MS) })
    .where(
      and(
        eq(agentPlugins.id, id),
        inArray(agentPlugins.status, ["installing", "waiting"]),
        or(isNull(agentPlugins.leaseUntil), lt(agentPlugins.leaseUntil, now)),
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * Changes an install still under way (and renews its lease, so a long wait keeps it), telling the apps. One that
 * someone ended meanwhile (a sign-in refused on the service's page, Remove) stays as they left it: the install as it is
 * now comes back, so whoever drives it stops there.
 */
async function save(deps: PluginDeps, row: Row, patch: Partial<typeof agentPlugins.$inferInsert>): Promise<Row> {
  const now = nowOf(deps);
  const [next] = await deps.db
    .update(agentPlugins)
    .set({ ...patch, updatedAt: now, leaseUntil: new Date(now.getTime() + LEASE_MS) })
    .where(and(eq(agentPlugins.id, row.id), inArray(agentPlugins.status, ["installing", "waiting"])))
    .returning();
  if (!next) {
    const [current] = await deps.db.select().from(agentPlugins).where(eq(agentPlugins.id, row.id));
    return current ?? { ...row, status: "failed" };
  }
  await publishPluginsChanged(deps.pubsub, row.orgId);
  return next;
}

async function fail(deps: PluginDeps, row: Row, error: string, said?: string): Promise<Row> {
  return save(deps, row, {
    status: "failed",
    error,
    detail: { ...row.detail, ...(said ? { said: said.slice(-600) } : {}) },
    leaseUntil: null,
  });
}

/** What a step did: go on to the next one now, or stop driving (a person's turn, or the end). */
type Next = "go" | "stop";

/**
 * Drives an install while there is work on the computer: each step in turn, each a short command, until it waits for
 * a person with nothing to look at, ends or fails. Safe to call anywhere, any number of times: only the lease holder
 * drives.
 */
export async function drivePlugin(deps: PluginDeps, id: string): Promise<void> {
  let row = await claim(deps, id).catch(() => null);
  if (!row) return;
  try {
    for (let turns = 0; turns < 200; turns++) {
      const recipe = pluginRecipe(row.plugin as PluginId);
      const step = (row.step as PluginStep | null) ?? "check";
      const { next, row: after } = await runStep(deps, recipe, row, step);
      row = after;
      if (next === "stop" || (row.status !== "installing" && row.status !== "waiting")) break;
    }
  } catch (error) {
    const said = error instanceof Error ? error.message : undefined;
    row = await fail(deps, row, machineErrorCode(error), said).catch(() => row);
  } finally {
    await deps.db
      .update(agentPlugins)
      .set({ leaseUntil: null })
      .where(eq(agentPlugins.id, id))
      .catch(() => undefined);
  }
}

function machineErrorCode(error: unknown) {
  if (error instanceof MachineOfflineError) return "computer_offline";
  if (error instanceof MachinePausedError) return "computer_paused";
  const code = (error as { code?: unknown })?.code;
  if (code === "not_allowed") return "commands_off";
  if (code === "timeout") return "computer_slow";
  return "failed";
}

/** The step after `step` in the recipe, or null at the end. */
function stepAfter(recipe: PluginRecipe, step: PluginStep): PluginStep | null {
  const steps = driven(recipe);
  const at = steps.indexOf(step);
  return at === -1 ? null : (steps[at + 1] ?? null);
}

const goOn = async (deps: PluginDeps, recipe: PluginRecipe, row: Row, step: PluginStep, patch: Partial<Row> = {}) => {
  const next = stepAfter(recipe, step);
  return {
    next: "go" as Next,
    row: await save(deps, row, { ...patch, status: "installing", step: next ?? "check" }),
  };
};

async function runStep(
  deps: PluginDeps,
  recipe: PluginRecipe,
  row: Row,
  step: PluginStep,
): Promise<{ next: Next; row: Row }> {
  switch (step) {
    case "program": {
      if (!recipe.program) return goOn(deps, recipe, row, step);
      const script = installScript(recipe.id, recipe.program, recipe.launcher);
      const r = await exec(deps, row, script, { label: "install", seconds: 300 });
      const mark = markerOf(r.stdout);
      if (mark?.word === "installed" || mark?.word === "have") {
        return goOn(deps, recipe, row, step, { version: recipe.program.version });
      }
      return { next: "stop", row: await fail(deps, row, `program_${mark?.word ?? "failed"}`, tail(r)) };
    }
    case "configure": {
      if (recipe.serverToken) {
        // The key stays in the Vault: the computer gets a credential of this install's to ask for tokens with.
        const credential = newPluginCredential(row.id);
        const held = await save(deps, row, { tokenHash: credential.hash });
        const vault = await sealedFor(deps, held, [{ name: PLUGIN_CREDENTIAL, value: credential.value }]);
        const script = serverTokenConfigureScript(recipe, pluginTokenUrl(deps.publicUrl));
        const r = await exec(deps, held, script, { label: "configure", seconds: 120, vault });
        if (markerOf(r.stdout)?.word === "configured") return goOn(deps, recipe, held, step);
        return { next: "stop", row: await fail(deps, held, "configure_refused", tail(r)) };
      }
      const script = recipe.id === "x-api" ? xConfigureScript(xCallbackUrl(deps.publicUrl)) : gplayConfigureScript();
      const vault = await sealedKeys(deps, row, recipe);
      const r = await exec(deps, row, script, { label: "configure", seconds: 120, vault });
      if (markerOf(r.stdout)?.word === "configured") return goOn(deps, recipe, row, step);
      return { next: "stop", row: await fail(deps, row, "configure_refused", tail(r)) };
    }
    case "scan":
    case "signIn":
    case "device":
      return signInStep(deps, recipe, row, step);
    case "ask":
      return askStep(deps, recipe, row);
    case "check": {
      const checked = await checkAccount(deps, row);
      if (checked.ok) {
        const now = nowOf(deps);
        return {
          next: "stop",
          row: await save(deps, row, {
            status: "ready",
            step: null,
            error: null,
            account: checked.account,
            detail: keepDetail(row.detail),
            readyAt: now,
            checkedAt: now,
            leaseUntil: null,
          }),
        };
      }
      return { next: "stop", row: await fail(deps, row, "check_failed", checked.said) };
    }
    default:
      return goOn(deps, recipe, row, step);
  }
}

/** What a ready install keeps of its flow's detail: only what the server needs later. */
const keepDetail = (detail: Record<string, unknown>) => ({
  ...(detail.keys ? { keys: detail.keys } : {}),
  ...(detail.routineId ? { routineId: detail.routineId } : {}),
  ...(detail.link ? { link: detail.link } : {}),
});

/**
 * A sign-in a person finishes: started in the background on the computer once, then read until it ends. WhatsApp's
 * codes to scan change every few seconds; X's page and HeyGen's code show once. Past its time it stops, and the person
 * starts a new one.
 */
async function signInStep(
  deps: PluginDeps,
  recipe: PluginRecipe,
  row: Row,
  step: "scan" | "signIn" | "device",
): Promise<{ next: Next; row: Row }> {
  const now = nowOf(deps);
  const startedAt = typeof row.detail.loginStartedAt === "string" ? Date.parse(row.detail.loginStartedAt) : null;
  if (startedAt === null) {
    const phone = typeof row.detail.phone === "string" ? row.detail.phone : null;
    // HeyGen's is the one device sign-in.
    const script =
      step === "scan"
        ? whatsappLoginScript(phone)
        : step === "device"
          ? heygenLoginScript()
          : xLoginScript(xCallbackUrl(deps.publicUrl));
    const r = await exec(deps, row, script, { label: "sign in", seconds: 30 });
    if (markerOf(r.stdout)?.word !== "started") {
      return { next: "stop", row: await fail(deps, row, "signin_failed", tail(r)) };
    }
    const detail = {
      ...stripLogin(row.detail),
      loginStartedAt: now.toISOString(),
      seen: 0,
      ...(step === "signIn" ? { callbackUrl: xCallbackUrl(deps.publicUrl) } : {}),
    };
    return { next: "go", row: await save(deps, row, { status: "waiting", step, detail }) };
  }
  const limit = step === "scan" ? SCAN_FOR_MS : step === "device" ? DEVICE_FOR_MS : SIGN_IN_FOR_MS;
  if (now.getTime() - startedAt > limit && !row.detail.linked) {
    await exec(deps, row, stopLoginScript(recipe.id), { label: "sign in", seconds: 30 }).catch(() => undefined);
    const detail = { ...stripLogin(row.detail), expired: true };
    return { next: "stop", row: await save(deps, row, { status: "waiting", step, detail, leaseUntil: null }) };
  }
  const seen = typeof row.detail.seen === "number" ? row.detail.seen : 0;
  const r = await exec(deps, row, loginStatusScript(recipe.id, seen, 20), { label: "sign in", seconds: 45 });
  const status = loginStatusOf(r.stdout);
  if (status.none) return { next: "stop", row: await fail(deps, row, "signin_failed") };
  const detail: Record<string, unknown> = { ...row.detail, seen: status.size };
  if (step === "scan") Object.assign(detail, whatsappEvents(status.out));
  else if (step === "device") Object.assign(detail, heygenDevicePrompt(status.out));
  else Object.assign(detail, xSignInPage(status.out));
  if (status.exit !== null && step === "device") {
    // Its terminal's exit code says nothing (util-linux's `script` ends 0 either way): what the program printed does.
    const end = heygenDeviceEnd(status.out);
    if (end === "signed") return goOn(deps, recipe, row, step, { detail: stripLogin(detail) });
    if (end === "expired") {
      const expired = { ...stripLogin(detail), expired: true };
      return {
        next: "stop",
        row: await save(deps, row, { status: "waiting", step, detail: expired, leaseUntil: null }),
      };
    }
    const said = status.out.replaceAll("\r", "").slice(-600);
    return { next: "stop", row: await fail(deps, row, end === "refused" ? "signin_refused" : "signin_failed", said) };
  }
  if (status.exit !== null) {
    if (status.exit === 0 || detail.linked === true)
      return goOn(deps, recipe, row, step, { detail: stripLogin(detail) });
    const why = step === "scan" ? whatsappSignInError(status.out) : "signin_failed";
    return { next: "stop", row: await fail(deps, row, why, status.out.slice(-600)) };
  }
  return { next: "go", row: await save(deps, row, { status: detail.linked ? "installing" : "waiting", detail }) };
}

/** A detail without what a sign-in in the background kept. */
const stripLogin = (detail: Record<string, unknown>) => {
  const { loginStartedAt, seen, qr, code, url, state, linked, phase, expired, ...rest } = detail;
  return rest;
};

/** What wacli's events (one JSON object a line) say now: the newest code, and whether the phone linked it. */
export function whatsappEvents(out: string): Record<string, unknown> {
  const found: Record<string, unknown> = {};
  for (const line of out.split("\n")) {
    const text = line.trim();
    if (!text.startsWith("{")) continue;
    let event: { event?: unknown; data?: Record<string, unknown> };
    try {
      event = JSON.parse(text);
    } catch {
      continue;
    }
    const data = event.data ?? {};
    if (event.event === "qr_code" && typeof data.code === "string") found.qr = data.code;
    else if (event.event === "pair_code" && typeof data.code === "string") found.code = data.code;
    else if (event.event === "connected") {
      found.linked = true;
      found.phase = "linked";
    } else if ((event.event === "history_sync" || event.event === "progress") && found.linked) found.phase = "syncing";
  }
  if (found.linked) {
    found.qr = undefined;
    found.code = undefined;
  }
  return found;
}

/**
 * Why wacli's sign-in ended, when its output says the computer never reached WhatsApp Web: through the proxy its agents
 * go out by (a proxy's own answer to the dial, such as `Gateway Timeout` from the runner's loopback proxy when the
 * computer lending its internet couldn't open the site), or on its own connection.
 */
export function whatsappSignInError(out: string): "whatsapp_proxy" | "whatsapp_unreachable" | "signin_failed" {
  if (!/failed to dial whatsapp web/i.test(out)) return "signin_failed";
  return /Gateway Timeout|Bad Gateway|Forbidden|Proxy Authentication Required|proxyconnect/i.test(out)
    ? "whatsapp_proxy"
    : "whatsapp_unreachable";
}

/** The page xurl prints to sign in with X, and the `state` our callback finds the install by. */
export function xSignInPage(out: string): Record<string, unknown> {
  const url = /https:\/\/(?:x|twitter)\.com\/i\/oauth2\/authorize\?\S+/.exec(out)?.[0];
  if (!url) return {};
  const state = new URL(url).searchParams.get("state");
  return { url, ...(state ? { state } : {}) };
}

/** HeyGen's own pages: the only address its device sign-in may send a person to. */
const HEYGEN_PAGE = /^https:\/\/(?:[a-z0-9-]+\.)*heygen\.com(?:\/\S*)?$/i;

/**
 * What heygen's device sign-in printed on its terminal (`Open <page>`, `Enter code: <code>`): the page, when it is
 * HeyGen's, and the code to type there.
 */
export function heygenDevicePrompt(out: string): Record<string, unknown> {
  const text = out.replaceAll("\r", "");
  const url = /^Open (\S+)$/m.exec(text)?.[1];
  const code = /^Enter code: ([A-Za-z0-9-]{4,24})$/m.exec(text)?.[1];
  return { ...(url && HEYGEN_PAGE.test(url) ? { url } : {}), ...(code ? { code: code.toUpperCase() } : {}) };
}

/**
 * How heygen's device sign-in ended, by what it printed: signed in (its session saved), the code ran out, the person
 * refused it on HeyGen's page, or anything else.
 */
export function heygenDeviceEnd(out: string): "signed" | "expired" | "refused" | "failed" {
  if (/Signed in via device authorization/.test(out)) return "signed";
  if (/device authorization failed: expired_token/.test(out)) return "expired";
  if (/device authorization failed: access_denied/.test(out)) return "refused";
  return "failed";
}

/**
 * Google Play's invitation: the service account reaches no app until a person adds it in Play Console (Users and
 * permissions). Checked here while the flow is open, then by the sweep.
 */
async function askStep(deps: PluginDeps, recipe: PluginRecipe, row: Row): Promise<{ next: Next; row: Row }> {
  const checked = await checkAccount(deps, row);
  if (checked.ok) return goOn(deps, recipe, row, "ask", { account: checked.account, detail: keepDetail(row.detail) });
  const now = nowOf(deps);
  const askedAt = typeof row.detail.askedAt === "string" ? Date.parse(row.detail.askedAt) : now.getTime();
  const detail = {
    ...row.detail,
    askedAt: new Date(askedAt).toISOString(),
    email: row.detail.email ?? (await serviceAccountOf(deps, row)),
    need: checked.need ?? "invite",
    ...(checked.apiLink ? { apiLink: checked.apiLink } : {}),
  };
  const saved = await save(deps, row, { status: "waiting", step: "ask", detail });
  if (now.getTime() - askedAt > ASK_FOR_MS) return { next: "stop", row: saved };
  await Bun.sleep(ASK_EVERY_MS);
  return { next: "go", row: saved };
}

/** The service account's address, from the key the person gave (kept in the Vault). */
async function serviceAccountOf(deps: PluginDeps, row: Row): Promise<string | null> {
  const values = await vaultValues(deps, row);
  const json = values.get("serviceAccount");
  return json ? serviceAccountEmail(json) : null;
}

type Checked =
  | { ok: true; account: string | null }
  | { ok: false; said?: string; need?: "invite" | "api"; apiLink?: string };

/** The account the program is signed in to now, as people know it, or why not. */
async function checkAccount(deps: PluginDeps, row: Row): Promise<Checked> {
  const plugin = row.plugin as PluginId;
  if (plugin === "telegram") return { ok: true, account: row.account };
  if (plugin === "heygen") {
    const r = await exec(deps, row, heygenCheckScript(), { label: "check", seconds: 60 });
    const me = firstJson<{ data?: { email?: string; username?: string; first_name?: string; last_name?: string } }>(
      r.stdout,
    );
    const data = me?.data;
    if (markerOf(r.stdout)?.rest !== "0" || !data) return { ok: false, said: tail(r) };
    const name = [data.first_name, data.last_name].filter(Boolean).join(" ");
    return { ok: true, account: data.email || data.username || name || null };
  }
  if (plugin === "whatsapp") {
    const r = await exec(deps, row, whatsappCheckScript(), { label: "check", seconds: 60 });
    const status = firstJson<{ authenticated?: boolean; phone?: string; linked_jid?: string }>(r.stdout);
    const data = (status as { data?: typeof status })?.data ?? status;
    if (!data?.authenticated) return { ok: false, said: tail(r) };
    const phone = data.phone ?? data.linked_jid?.split(/[@:.]/)[0] ?? null;
    return { ok: true, account: phone ? `+${phone.replace(/^\+/, "")}` : null };
  }
  if (plugin === "x-api") {
    const r = await exec(deps, row, xCheckScript(), { label: "check", seconds: 60 });
    const me = firstJson<{ data?: { username?: string } }>(r.stdout);
    const username = me?.data?.username;
    return username ? { ok: true, account: `@${username}` } : { ok: false, said: tail(r) };
  }
  if (plugin === "app-store-connect") {
    const r = await exec(deps, row, ascCheckScript(), { label: "check", seconds: 90 });
    const apps = firstJson<{ data?: { attributes?: { name?: string } }[] }>(r.stdout);
    if (r.exitCode !== 0 || !apps || !Array.isArray(apps.data)) return { ok: false, said: tail(r) };
    return { ok: true, account: appNames(apps.data.map((a) => a.attributes?.name)) };
  }
  const r = await exec(deps, row, gplayCheckScript(), { label: "check", seconds: 90 });
  const exit = Number(markerOf(r.stdout)?.rest ?? "1");
  const out = r.stdout;
  if (/playdeveloperreporting/i.test(out) && /(has not been used|disabled|not enabled|SERVICE_DISABLED)/i.test(out)) {
    const project = /project[= /]+(\d{6,}|[a-z][a-z0-9-]{4,})/i.exec(out)?.[1];
    return {
      ok: false,
      need: "api",
      apiLink: `https://console.cloud.google.com/apis/library/playdeveloperreporting.googleapis.com${project ? `?project=${encodeURIComponent(project)}` : ""}`,
    };
  }
  const names = [...out.matchAll(/"(?:displayName|packageName)"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
  if (exit === 0 && names.length > 0) return { ok: true, account: appNames(names) };
  return { ok: false, need: "invite", said: tail(r) };
}

/** A few apps' names for the account line: `Acme, Acme Pro, Acme Lite…`. */
function appNames(names: (string | undefined)[]): string | null {
  const unique = [...new Set(names.filter((n): n is string => Boolean(n)))];
  if (unique.length === 0) return null;
  return unique.length > 3 ? `${unique.slice(0, 3).join(", ")}…` : unique.join(", ");
}

/** The first JSON object a program printed. */
function firstJson<T>(text: string): T | null {
  const at = text.indexOf("{");
  if (at === -1) return null;
  for (let end = text.lastIndexOf("}"); end > at; end = text.lastIndexOf("}", end - 1)) {
    try {
      return JSON.parse(text.slice(at, end + 1)) as T;
    } catch {
      // A shorter span: the program printed more after it.
    }
  }
  return null;
}

const tail = (r: { stdout: string; stderr: string }) =>
  `${r.stderr}\n${r.stdout}`
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("AGENTES_PLUGIN"))
    .slice(-6)
    .join("\n")
    .slice(-600);

/** One script on the install's computer, as its agent, approved by the person who installed it. */
async function exec(
  deps: PluginDeps,
  row: Row,
  command: string,
  opts: { label: string; seconds: number; vault?: ExecVault },
) {
  const hub = deps.machines;
  if (!hub || !row.machineId) throw new MachineOfflineError("computer", null);
  const agent = await getAgent(deps.db, row.orgId, row.agentId);
  if (!agent) throw new NotFoundError("Agent not found");
  const name = pluginRecipe(row.plugin as PluginId).program?.name ?? row.plugin;
  return hub.call(
    row.machineId,
    {
      agent: { id: agent.id, handle: agent.handle, ...(agent.name ? { name: agent.name } : {}) },
      op: "exec",
      command,
      timeoutSeconds: opts.seconds,
      stream: false,
      approved: true,
      label: `Plugin ${name}: ${opts.label}`,
      ...(opts.vault ? { vault: opts.vault } : {}),
    },
    { timeoutMs: (opts.seconds + 30) * 1000 },
  );
}

/** The install's Vault values by field id, opened here only to be sealed for the computer. */
async function vaultValues(deps: PluginDeps, row: Row): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const vault = deps.vault;
  if (!vault || row.vaultItemIds.length === 0) return out;
  const keys = (row.detail.keys ?? {}) as Record<string, string>;
  const items = await deps.db
    .select()
    .from(vaultItems)
    .where(and(eq(vaultItems.orgId, row.orgId), inArray(vaultItems.id, row.vaultItemIds)));
  for (const [fieldId, keyName] of Object.entries(keys)) {
    const item = items.find((i) => i.keyName === keyName);
    const value = item ? await openItemValue(vault, item) : null;
    if (value) out.set(fieldId, value);
  }
  return out;
}

/** The recipe's values from the Vault, sealed for the computer, each bound to its variable. */
async function sealedKeys(deps: PluginDeps, row: Row, recipe: PluginRecipe): Promise<ExecVault> {
  const values = await vaultValues(deps, row);
  return sealedFor(
    deps,
    row,
    recipe.fields.map((field) => {
      const value = values.get(field.id);
      if (!value) throw new ConflictError(`${field.id} is gone from the Vault`, "plugin.keys_gone");
      return { name: field.key, value };
    }),
  );
}

/** Values sealed to a one-use key the computer just made, each bound to its variable (ADR 0144). */
async function sealedFor(
  deps: PluginDeps,
  row: Row,
  values: ReadonlyArray<{ name: string; value: string }>,
): Promise<ExecVault> {
  const hub = deps.machines;
  if (!hub || !row.machineId) throw new MachineOfflineError("computer", null);
  const agent = await getAgent(deps.db, row.orgId, row.agentId);
  if (!agent) throw new NotFoundError("Agent not found");
  const reply = await hub.call(
    row.machineId,
    { agent: { id: agent.id, handle: agent.handle }, op: "vault.key" },
    { timeoutMs: 30_000 },
  );
  const key = reply?.vaultKey;
  if (!key?.keyId || !key.publicKey) throw new ConflictError("The computer made no key", "plugin.configure_refused");
  const keys = await Promise.all(
    values.map(async ({ name, value }) => ({
      name,
      box: await sealForComputer(
        key.publicKey,
        value,
        vaultAad({ keyId: key.keyId, agentId: agent.id, use: { kind: "env", name } }),
      ),
    })),
  );
  return { keyId: key.keyId, keys };
}

// ── What a person does mid-way ───────────────────────────────────

/**
 * A new code to scan (or, with `phone`, a code to type on the phone), or a new sign-in page: the one before stops.
 * Only who goes on with it (`maySignIn`), while it waits on that step.
 */
export async function restartPluginSignIn(
  deps: PluginDeps,
  actorId: string,
  orgId: string,
  id: string,
  input: { phone?: string } = {},
  /** `app`: asked from the phone app, so the new sign-in page comes back to the app (`X_APP_RETURN`). */
  opts: { app?: boolean } = {},
): Promise<PluginInstallView> {
  const { row, signsIn } = await seenInstall(deps.db, actorId, orgId, id);
  if (!signsIn) throw new NotFoundError("Plugin not found", "plugin.not_found");
  const step = row.step;
  if (row.status !== "waiting" || (step !== "scan" && step !== "signIn" && step !== "device" && step !== "ask")) {
    throw new ConflictError("It isn't waiting for a sign-in", "plugin.not_waiting");
  }
  const phone = input.phone?.replace(/\D/g, "") ?? "";
  if (input.phone !== undefined && phone && (phone.length < 8 || phone.length > 15)) {
    throw new ValidationError("That phone number doesn't look right", "plugin.phone_wrong");
  }
  const { phone: _old, askedAt: _asked, app: _app, ...rest } = stripLogin(row.detail);
  const detail = { ...rest, ...(phone ? { phone } : {}), ...(opts.app ? { app: true } : {}) };
  const [next] = await deps.db
    .update(agentPlugins)
    .set({ detail, updatedAt: nowOf(deps), leaseUntil: null })
    .where(eq(agentPlugins.id, row.id))
    .returning();
  await publishPluginsChanged(deps.pubsub, orgId);
  void drivePlugin(deps, row.id);
  return ownView(deps.db, next ?? row);
}

/** The X sign-in waiting on this `state`, when it waits on that step. */
async function waitingXSignIn(db: Database, state: string | undefined): Promise<Row | null> {
  if (!state || state.length > 500) return null;
  const [row] = await db
    .select()
    .from(agentPlugins)
    .where(
      and(
        eq(agentPlugins.plugin, "x-api"),
        eq(agentPlugins.status, "waiting"),
        eq(agentPlugins.step, "signIn"),
        sql`${agentPlugins.detail}->>'state' = ${state}`,
      ),
    );
  return row ?? null;
}

/**
 * Whether the phone app opened the X sign-in page waiting on this `state` (installed or restarted from it): X's return
 * then goes on to the app's link, whose own session finishes it (`finishXSignIn`). Says nothing else of the install.
 */
export async function xSignInFromApp(deps: Pick<PluginDeps, "db">, state: string | undefined): Promise<boolean> {
  const row = await waitingXSignIn(deps.db, state);
  return row?.detail.app === true;
}

/**
 * X sends the person's browser back here after they allowed the app (`xCallbackUrl`): the install is found by the
 * sign-in's `state`, only for who goes on with it (`maySignIn`), and the computer gets the address so xurl finishes
 * the sign-in. Null: none waits for it (an old tab, another person's link).
 */
export async function finishXSignIn(
  deps: PluginDeps,
  actorId: string,
  query: { state?: string; code?: string; error?: string; search: string },
): Promise<{ orgId: string; agentId: string; id: string } | null> {
  const row = await waitingXSignIn(deps.db, query.state);
  if (!row || row.installedByUserId !== actorId) return null;
  if (!(await seenInstall(deps.db, actorId, row.orgId, row.id)).signsIn) return null;
  const at = { orgId: row.orgId, agentId: row.agentId, id: row.id };
  if (query.error || !query.code) {
    await save(deps, row, {
      status: "failed",
      error: "signin_refused",
      detail: stripLogin(row.detail),
      leaseUntil: null,
    });
    return at;
  }
  const redirect = `${xCallbackUrl(deps.publicUrl)}${query.search.startsWith("?") ? query.search : `?${query.search}`}`;
  await exec(deps, row, xCodeScript(redirect), { label: "sign in", seconds: 30 });
  // The lease stays as it is: the replica driving the sign-in (or the next one to look) sees xurl finish.
  await deps.db
    .update(agentPlugins)
    .set({ status: "installing", detail: { ...row.detail, linked: true, phase: "linked" }, updatedAt: nowOf(deps) })
    .where(eq(agentPlugins.id, row.id));
  await publishPluginsChanged(deps.pubsub, row.orgId);
  void drivePlugin(deps, row.id);
  return at;
}

// ── Removing ─────────────────────────────────────────────────────

/**
 * Removes a plugin from its agent: who manages the agent and the connectors. Its program signs out and leaves the
 * computer (best effort: an offline computer keeps the files, secret to the agent), its keys leave the Vault, and
 * Telegram's bot is disconnected with its routine.
 */
export async function removePlugin(deps: PluginDeps, actorId: string, orgId: string, id: string): Promise<void> {
  const row = await rowOf(deps.db, orgId, id);
  await requireAgentManager(deps.db, actorId, orgId, row.agentId);
  await requirePermission(deps.db, actorId, orgId, "manage_connectors");
  await undoInstall(deps, actorId, row, { computer: true });
  await deps.db.delete(agentPlugins).where(eq(agentPlugins.id, row.id));
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "agent.plugin_removed",
    target: { type: "agent", id: row.agentId },
    details: { plugin: row.plugin },
  });
  await publishPluginsChanged(deps.pubsub, orgId);
}

/**
 * An agent being deleted (ADR 0082, ADR 0280 §9): each of its plugins goes as Remove takes it, before its tombstone
 * (the computer runs the removal as the agent, by its handle). A computer that doesn't answer keeps the program; its
 * keys, connection and row go anyway.
 */
export async function removeAgentPlugins(deps: PluginDeps, actorId: string, orgId: string, agentId: string) {
  const rows = await deps.db
    .select()
    .from(agentPlugins)
    .where(and(eq(agentPlugins.orgId, orgId), eq(agentPlugins.agentId, agentId)));
  for (const row of rows) {
    await undoInstall(deps, actorId, row, { computer: true }).catch(() => undefined);
    await deps.db.delete(agentPlugins).where(eq(agentPlugins.id, row.id));
  }
  if (rows.length > 0) await publishPluginsChanged(deps.pubsub, orgId);
}

/** Takes back what an install made: its keys, Telegram's connection and routine, and (`computer`) its files. */
async function undoInstall(deps: PluginDeps, actorId: string, row: Row, opts: { computer: boolean }) {
  const recipe = isPluginId(row.plugin) ? pluginRecipe(row.plugin) : null;
  if (opts.computer && recipe?.program && row.machineId) {
    await exec(deps, row, removeScript(recipe.id, recipe.program), { label: "remove", seconds: 60 }).catch(
      () => undefined,
    );
  }
  await dropVaultItems(deps, actorId, row.orgId, row.vaultItemIds);
  if (row.connectionId) {
    const connectionId = row.connectionId;
    // The bot's webhook goes only where the connectors are wired; the connection goes either way.
    if (deps.connectors) await revokeAtProvider(deps.connectors, row.orgId, connectionId).catch(() => undefined);
    await revokeConnection(deps.db, actorId, row.orgId, connectionId).catch(() => undefined);
  }
  const routineId = typeof row.detail.routineId === "string" ? row.detail.routineId : null;
  if (routineId && deps.routines)
    await deleteRoutine(deps.routines, actorId, row.orgId, routineId).catch(() => undefined);
}

// ── The sweep ────────────────────────────────────────────────────

/**
 * The worker's look at every plugin (each minute): installs left mid-way that nobody drives, Play Console invitations
 * still waiting (every 10 minutes), and ready plugins every 6 hours (WhatsApp stays linked by it). One that no longer
 * answers for its account is `broken`; one that answers again is `ready`.
 */
export async function sweepPlugins(deps: PluginDeps): Promise<number> {
  const now = nowOf(deps);
  const rows = await deps.db
    .select()
    .from(agentPlugins)
    .where(
      and(
        inArray(
          agentPlugins.plugin,
          PLUGIN_IDS.filter((p) => p !== "telegram"),
        ),
        or(isNull(agentPlugins.leaseUntil), lt(agentPlugins.leaseUntil, now)),
        or(
          and(eq(agentPlugins.status, "installing"), lt(agentPlugins.updatedAt, new Date(now.getTime() - 60_000))),
          and(
            eq(agentPlugins.status, "waiting"),
            eq(agentPlugins.step, "ask"),
            lt(agentPlugins.updatedAt, new Date(now.getTime() - ASK_SWEEP_EVERY_MS)),
          ),
          and(
            inArray(agentPlugins.status, ["ready", "broken"]),
            or(
              isNull(agentPlugins.checkedAt),
              lt(agentPlugins.checkedAt, new Date(now.getTime() - PLUGIN_CHECK_EVERY_MS)),
            ),
          ),
        ),
      ),
    )
    .limit(50);
  let done = 0;
  for (const row of rows) {
    // An invitation past the flow's own minutes of looking is looked at once here (`askStep`).
    if (row.status === "installing" || row.status === "waiting") await drivePlugin(deps, row.id);
    else {
      await recheckPlugin(deps, row);
    }
    done++;
  }
  return done;
}

/** A ready (or broken) plugin looked at again: WhatsApp also syncs, which keeps its link alive. */
async function recheckPlugin(deps: PluginDeps, row: Row) {
  const now = nowOf(deps);
  const status = row.machineId ? await deps.machines?.status(row.machineId) : null;
  // An offline computer says nothing about the account: looked at again next time.
  if (!status?.online) {
    await deps.db.update(agentPlugins).set({ checkedAt: now }).where(eq(agentPlugins.id, row.id));
    return;
  }
  try {
    if (row.plugin === "whatsapp") {
      await exec(deps, row, whatsappKeepScript(), { label: "keep", seconds: 120 });
    }
    const checked = await checkAccount(deps, row);
    const next = checked.ok
      ? { status: "ready", error: null, account: checked.account ?? row.account }
      : { status: "broken", error: "signed_out" };
    const changed = next.status !== row.status;
    await deps.db
      .update(agentPlugins)
      .set({ ...next, checkedAt: now, ...(changed ? { updatedAt: now } : {}) })
      .where(eq(agentPlugins.id, row.id));
    if (changed) await publishPluginsChanged(deps.pubsub, row.orgId);
  } catch {
    await deps.db.update(agentPlugins).set({ checkedAt: now }).where(eq(agentPlugins.id, row.id));
  }
}
