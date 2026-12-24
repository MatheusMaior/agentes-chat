import { and, asc, eq, inArray, isNull, or, schema } from "@agenteschat/db";
import { agentsByHandle } from "../agents";
import { deleteBrowserProfile, renameBrowserProfile, setBrowserProfileAgents } from "../browser/profiles";
import { moveConnectionToTeam, renameConnection, revokeConnection } from "../connectors/connections";
import { saveCustomTools, type ToolDecision } from "../connectors/custom";
import { removeOwnOAuthClient } from "../connectors/own-client";
import { activeService } from "../connectors/transport";
import { DB_ACTIONS, revokeDatabaseConnection, updateDatabaseConnection } from "../databases/connections";
import { NotFoundError, ValidationError } from "../errors";
import { deleteIntegrationApp, updateIntegrationApp } from "../integrations/apps";
import { MAIL_ACTIONS, revokeMailAccount, updateMailAccount } from "../mail/accounts";
import type { ToolContext } from "../tools/types";
import type { ActionDeps, WorkspaceAction } from "../workspace-actions";
import { AlreadySoError, fromTo, obj, oneNamed, pickOf, same, sameSet, serviceOf, str, words } from "./shared";

const {
  browserProfileGrants,
  browserProfiles,
  connectorConnections,
  customTools,
  dbConnections,
  integrationApps,
  mailAccounts,
  oauthClients,
} = schema;

type Ctx = Pick<ToolContext, "db" | "orgId">;
const NAME = (what: string) => ({ type: "string", minLength: 1, maxLength: 120, description: what });

/** The connections the person sees by name: the team's and their own. */
async function connectionNamed(ctx: Ctx, person: string, name: string) {
  const rows = await ctx.db
    .select({
      id: connectorConnections.id,
      name: connectorConnections.label,
      connector: connectorConnections.connector,
    })
    .from(connectorConnections)
    .where(
      and(
        activeService(ctx.orgId),
        or(isNull(connectorConnections.ownerUserId), eq(connectorConnections.ownerUserId, person)),
      ),
    );
  return oneNamed(rows, name, "connected app");
}

async function mailboxNamed(ctx: Ctx, address: string) {
  const key = address.trim().toLowerCase();
  const rows = await ctx.db
    .select()
    .from(mailAccounts)
    .where(and(eq(mailAccounts.orgId, ctx.orgId), isNull(mailAccounts.revokedAt)));
  const hit = rows.find((r) => r.address === key || r.label.toLowerCase() === key);
  return hit ?? `No mailbox ${address}. Here: ${rows.map((r) => r.address).join(", ") || "none"}.`;
}

async function databaseNamed(ctx: Ctx, name: string) {
  const rows = await ctx.db
    .select({ id: dbConnections.id, name: dbConnections.label })
    .from(dbConnections)
    .where(and(eq(dbConnections.orgId, ctx.orgId), isNull(dbConnections.revokedAt)));
  return oneNamed(rows, name, "database");
}

const connectionLabel = async (deps: ActionDeps, id: string) =>
  (
    await deps.db
      .select({ label: connectorConnections.label })
      .from(connectorConnections)
      .where(eq(connectorConnections.id, id))
  )[0]?.label ?? "";

const connectorDeps = (deps: ActionDeps) => ({ ...serviceOf(deps, "connectors"), db: deps.db, pubsub: deps.pubsub });
const mailDeps = (deps: ActionDeps) => ({ ...serviceOf(deps, "mail"), db: deps.db });
/**
 * A database's or an integration app's name and switches seal nothing (a new password or webhook secret does, which
 * no entry here sends): no key wrapper is needed.
 */
const plainDeps = (deps: ActionDeps) => ({ db: deps.db, keyWrappers: [] });

// ── Connected apps ───────────────────────────────────────────────────────────

const updateConnectionAction: WorkspaceAction = {
  id: "update_connection",
  does: "Rename a connected app (how people and agents tell two accounts apart), or move a person's own connection to the team (its grants stay; it can't move back).",
  input: {
    type: "object",
    properties: {
      connection: NAME("Its name, as Conectores shows it."),
      op: { enum: ["rename", "to_team"] },
      name: NAME("The new name (rename)."),
    },
    required: ["connection", "op"],
    additionalProperties: false,
  },
  mode: "now",
  cardOps: ["to_team"],
  needs: "manage_connectors",
  async resolve(ctx, person, input) {
    const c = await connectionNamed(ctx, person, str(input.connection));
    if (typeof c === "string") return c;
    const op = input.op === "to_team" ? "to_team" : "rename";
    if (op === "rename" && !str(input.name)) return "Say its new name.";
    return {
      input: { connectionId: c.id, op, ...(op === "rename" ? { name: str(input.name) } : {}) },
      words: { name: c.name, ...(op === "rename" ? { to: str(input.name) } : { variant: "team" }) },
    };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.connectionId);
    const before = await connectionLabel(deps, id);
    if (input.op === "to_team") {
      await moveConnectionToTeam(deps.db, actorId, orgId, id);
      return {
        target: { type: "workspace", id, title: before },
        words: words({ name: before, variant: "team" }),
        final: true,
      };
    }
    const row = await renameConnection(deps.db, actorId, orgId, id, str(input.name));
    if (row.label === before) throw new AlreadySoError(`It already is called ${before}`);
    return {
      target: { type: "workspace", id, title: row.label },
      words: words({ name: before, to: row.label }),
      before: { label: before },
      after: { label: row.label },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    if ((await connectionLabel(deps, a.targetId)) !== from.label) throw changedSince();
    await renameConnection(deps.db, actorId, a.orgId, a.targetId, str(to.label));
    return undefined;
  },
};

type DisconnectKind = "connection" | "mailbox" | "database";

const disconnectAction: WorkspaceAction = {
  id: "disconnect",
  does: "Disconnect a connected app, a mailbox or a database: agents lose it, and connecting it again needs its sign-in or key in the app.",
  input: {
    type: "object",
    properties: {
      name: NAME("The app's name, the mailbox's address or the database's name."),
      kind: { enum: ["connection", "mailbox", "database"] },
    },
    required: ["name", "kind"],
    additionalProperties: false,
  },
  mode: "card",
  needs: "manage_connectors",
  async resolve(ctx, person, input) {
    const kind = str(input.kind) as DisconnectKind;
    const hit =
      kind === "mailbox"
        ? await mailboxNamed(ctx, str(input.name))
        : kind === "database"
          ? await databaseNamed(ctx, str(input.name))
          : await connectionNamed(ctx, person, str(input.name));
    if (typeof hit === "string") return hit;
    const name = "address" in hit ? hit.address : hit.name;
    return { input: { id: hit.id, kind, name }, words: words({ name, variant: kind }) };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.id);
    const kind = str(input.kind) as DisconnectKind;
    if (kind === "mailbox") await revokeMailAccount(mailDeps(deps), actorId, orgId, id);
    else if (kind === "database") await revokeDatabaseConnection(plainDeps(deps), actorId, orgId, id);
    else await revokeConnection(deps.db, actorId, orgId, id, deps.services?.connectors?.composio);
    return {
      target: { type: "workspace", id, title: str(input.name) },
      words: words({ name: str(input.name), variant: kind }),
      final: true,
    };
  },
};

const TOOL_CLASSES = ["read", "write", "approval", "off"] as const;

const connectorToolsAction: WorkspaceAction = {
  id: "set_connector_tools",
  does: "Classify the tools of a custom MCP server the workspace connected: read (agents use it freely), write (changes things), approval (a person approves each call) or off (never offered). Sensitive tools can only be approval or off.",
  input: {
    type: "object",
    properties: {
      connection: NAME("The server's name, as Conectores shows it."),
      tools: {
        type: "array",
        minItems: 1,
        maxItems: 100,
        items: {
          type: "object",
          properties: { name: { type: "string", minLength: 1, maxLength: 200 }, class: { enum: [...TOOL_CLASSES] } },
          required: ["name", "class"],
          additionalProperties: false,
        },
      },
      use_instructions: { type: "boolean", description: "Whether agents get the server's own instructions." },
    },
    required: ["connection", "tools"],
    additionalProperties: false,
  },
  mode: "now",
  standing: true,
  needs: "manage_connectors",
  async resolve(ctx, person, input) {
    const c = await connectionNamed(ctx, person, str(input.connection));
    if (typeof c === "string") return c;
    const tools = (Array.isArray(input.tools) ? input.tools : []).map((t) => ({
      name: str(obj(t).name),
      access: str(obj(t).class),
    }));
    return {
      input: {
        connectionId: c.id,
        tools,
        ...(typeof input.use_instructions === "boolean" ? { useInstructions: input.use_instructions } : {}),
      },
      words: { name: c.name, tools: tools.map((t) => `${t.name}: ${t.access}`).join(", ") },
    };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.connectionId);
    const given = (Array.isArray(input.tools) ? input.tools : []) as { name: string; access: ToolDecision }[];
    const rows = await toolsOf(
      deps,
      id,
      given.map((t) => t.name),
    );
    const before = Object.fromEntries(rows.map((r) => [r.name, r.access]));
    const label = await connectionLabel(deps, id);
    await saveCustomTools(connectorDeps(deps), actorId, orgId, id, {
      label,
      tools: given.map((t) => ({
        name: t.name,
        access: t.access,
        label: rows.find((r) => r.name === t.name)?.label ?? "",
      })),
      ...(typeof input.useInstructions === "boolean" ? { useInstructions: input.useInstructions } : {}),
    });
    const after = Object.fromEntries(given.map((t) => [t.name, t.access]));
    if (same(before, after)) throw new AlreadySoError(`${label}'s tools already are like that`);
    return {
      target: { type: "workspace", id, title: label },
      words: { name: label, tools: given.map((t) => `${t.name}: ${t.access}`).join(", ") },
      before: { tools: before },
      after: { tools: after },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const want = obj(to.tools) as Record<string, ToolDecision | null>;
    const rows = await toolsOf(deps, a.targetId, Object.keys(want));
    if (!same(Object.fromEntries(rows.map((r) => [r.name, r.access])), from.tools)) throw changedSince();
    // A tool never classified before goes back to off: nothing puts one back to "not reviewed".
    await saveCustomTools(connectorDeps(deps), actorId, a.orgId, a.targetId, {
      label: await connectionLabel(deps, a.targetId),
      tools: rows.map((r) => ({ name: r.name, access: want[r.name] ?? "off", label: r.label, confirmed: false })),
    });
    return undefined;
  },
};

const toolsOf = (deps: ActionDeps, connectionId: string, names: string[]) =>
  names.length === 0
    ? Promise.resolve([])
    : deps.db
        .select({ name: customTools.name, access: customTools.access, label: customTools.label })
        .from(customTools)
        .where(
          and(
            eq(customTools.connectionId, connectionId),
            inArray(customTools.name, names),
            isNull(customTools.removedAt),
          ),
        );

// ── Mailboxes ────────────────────────────────────────────────────────────────

const MAILBOX_FIELDS = ["label", "offActions", "askActions", "defaultFrom"] as const;
const mailboxSnapshot = (r: typeof mailAccounts.$inferSelect) => ({
  label: r.label,
  offActions: [...r.offActions].sort(),
  askActions: [...r.askActions].sort(),
  defaultFrom: r.defaultFrom,
});

const mailboxAction: WorkspaceAction = {
  id: "mailbox",
  does: `Change a connected mailbox: its name, which of its actions agents may not use (off) or must ask before (ask: draft, organize), and the address new mail goes out from. Actions: ${MAIL_ACTIONS.join(", ")}. Disconnecting it is disconnect.`,
  input: {
    type: "object",
    properties: {
      mailbox: NAME("Its address."),
      name: { type: "string", maxLength: 80 },
      off_actions: { type: "array", items: { enum: [...MAIL_ACTIONS] }, maxItems: MAIL_ACTIONS.length },
      ask_actions: { type: "array", items: { enum: ["draft", "organize"] }, maxItems: 2 },
      send_from: { type: "string", maxLength: 254, description: 'One of its addresses ("" for its own).' },
    },
    required: ["mailbox"],
    additionalProperties: false,
  },
  mode: "now",
  // Its screen is the mailbox owner's, or of who manages connectors (`requireMailboxManager`).
  needs: "manage_connectors",
  async resolve(ctx, _person, input) {
    const box = await mailboxNamed(ctx, str(input.mailbox));
    if (typeof box === "string") return box;
    const patch = {
      ...(typeof input.name === "string" ? { label: input.name } : {}),
      ...(Array.isArray(input.off_actions) ? { offActions: input.off_actions } : {}),
      ...(Array.isArray(input.ask_actions) ? { askActions: input.ask_actions } : {}),
      ...(typeof input.send_from === "string" ? { defaultFrom: str(input.send_from) || null } : {}),
    };
    if (Object.keys(patch).length === 0) return "Say what changes.";
    return { input: { accountId: box.id, ...patch }, words: words({ name: box.address }) };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.accountId);
    const [row] = await deps.db.select().from(mailAccounts).where(eq(mailAccounts.id, id));
    if (!row) throw new NotFoundError("The mailbox is gone", "action.target_gone");
    const { accountId: _, ...patch } = input;
    const done = await updateMailAccount(mailDeps(deps), actorId, orgId, id, patch);
    if (!done.ok) throw new ValidationError("The mailbox refused the change");
    const [now] = await deps.db.select().from(mailAccounts).where(eq(mailAccounts.id, id));
    const before = pickOf(mailboxSnapshot(row), patch);
    const after = now ? pickOf(mailboxSnapshot(now), patch) : patch;
    if (same(before, after)) throw new AlreadySoError(`${row.address} already is like that`);
    return {
      target: { type: "workspace", id, title: row.address },
      words: words({ name: row.address }),
      before,
      after,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const [row] = await deps.db.select().from(mailAccounts).where(eq(mailAccounts.id, a.targetId));
    if (!row || row.revokedAt) throw new NotFoundError("The mailbox is gone", "action.target_gone");
    if (!same(pickOf(mailboxSnapshot(row), from), from)) throw changedSince();
    const patch = Object.fromEntries(MAILBOX_FIELDS.filter((k) => k in to).map((k) => [k, to[k]]));
    await updateMailAccount(mailDeps(deps), actorId, a.orgId, a.targetId, patch);
    return undefined;
  },
};

// ── Browser profiles ─────────────────────────────────────────────────────────

const profileAgents = async (deps: Pick<ActionDeps, "db">, profileId: string) =>
  (
    await deps.db
      .select({ agentId: browserProfileGrants.agentId })
      .from(browserProfileGrants)
      .where(eq(browserProfileGrants.profileId, profileId))
      .orderBy(asc(browserProfileGrants.createdAt))
  ).map((r) => r.agentId);

const browserProfileAction: WorkspaceAction = {
  id: "browser_profile",
  does: "Rename a browser profile (a computer's own signed-in browser), choose exactly which agents may use it, or delete it. Making one, taking it over and opening it stay in the app: they need the computer's screen.",
  input: {
    type: "object",
    properties: {
      profile: NAME("Its name."),
      op: { enum: ["rename", "agents", "delete"] },
      name: NAME("The new name (rename)."),
      agents: {
        type: "array",
        items: { type: "string", maxLength: 64 },
        maxItems: 50,
        description: "@handles (agents).",
      },
    },
    required: ["profile", "op"],
    additionalProperties: false,
  },
  mode: "now",
  cardOps: ["delete"],
  needs: "manage_connectors",
  async resolve(ctx, _person, input) {
    const rows = await ctx.db
      .select({ id: browserProfiles.id, name: browserProfiles.name })
      .from(browserProfiles)
      .where(and(eq(browserProfiles.orgId, ctx.orgId), isNull(browserProfiles.deletedAt)));
    const p = oneNamed(rows, str(input.profile), "browser profile");
    if (typeof p === "string") return p;
    const op = str(input.op);
    if (op === "rename" && !str(input.name)) return "Say its new name.";
    let agentIds: string[] = [];
    if (op === "agents") {
      const handles = (Array.isArray(input.agents) ? input.agents : []).map(str);
      const found = (await agentsByHandle(ctx.db, ctx.orgId, handles)).rows;
      if (found.length !== handles.length) return `Some of ${handles.join(", ")} aren't agents here.`;
      agentIds = found.map((a) => a.id);
    }
    return {
      input: {
        profileId: p.id,
        op,
        ...(op === "rename" ? { name: str(input.name) } : {}),
        ...(op === "agents" ? { agentIds } : {}),
      },
      words: words({ name: p.name, variant: op }),
    };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.profileId);
    const [row] = await deps.db.select().from(browserProfiles).where(eq(browserProfiles.id, id));
    if (!row || row.deletedAt) throw new NotFoundError("The profile is gone", "action.target_gone");
    const target = { type: "workspace" as const, id, title: row.name };
    const op = str(input.op);
    if (op === "delete") {
      await deleteBrowserProfile({ db: deps.db, hub: deps.hub ?? undefined }, actorId, orgId, id);
      return { target, words: words({ name: row.name, variant: op }), final: true };
    }
    if (op === "rename") {
      if (str(input.name) === row.name) throw new AlreadySoError(`It already is called ${row.name}`);
      await renameBrowserProfile(deps.db, actorId, orgId, id, str(input.name));
      return {
        target,
        words: words({ name: row.name, variant: op }),
        before: { name: row.name },
        after: { name: str(input.name) },
      };
    }
    const had = await profileAgents(deps, id);
    const want = (Array.isArray(input.agentIds) ? input.agentIds : []).map(str);
    if (sameSet(had, want)) throw new AlreadySoError(`${row.name} already has those agents`);
    await setBrowserProfileAgents(deps.db, actorId, orgId, id, want);
    return {
      target,
      words: words({ name: row.name, variant: op }),
      before: { agentIds: had },
      after: { agentIds: want },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const [row] = await deps.db.select().from(browserProfiles).where(eq(browserProfiles.id, a.targetId));
    if (!row || row.deletedAt) throw new NotFoundError("The profile is gone", "action.target_gone");
    if ("name" in from) {
      if (row.name !== from.name) throw changedSince();
      await renameBrowserProfile(deps.db, actorId, a.orgId, row.id, str(to.name));
      return undefined;
    }
    const now = await profileAgents(deps, row.id);
    if (!sameSet(now, (from.agentIds as string[]) ?? [])) throw changedSince();
    await setBrowserProfileAgents(deps.db, actorId, a.orgId, row.id, (to.agentIds as string[]) ?? []);
    return undefined;
  },
};

// ── Databases ────────────────────────────────────────────────────────────────

const databaseAction: WorkspaceAction = {
  id: "database",
  does: `Rename a connected database or choose which of its tools agents may not use (${DB_ACTIONS.join(", ")}). Its address and password stay in the app; disconnecting it is disconnect.`,
  input: {
    type: "object",
    properties: {
      database: NAME("Its name."),
      name: { type: "string", minLength: 1, maxLength: 80 },
      off_actions: { type: "array", items: { enum: [...DB_ACTIONS] }, maxItems: DB_ACTIONS.length },
    },
    required: ["database"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_connectors",
  async resolve(ctx, _person, input) {
    const db = await databaseNamed(ctx, str(input.database));
    if (typeof db === "string") return db;
    const patch = {
      ...(str(input.name) ? { label: str(input.name) } : {}),
      ...(Array.isArray(input.off_actions) ? { offActions: [...input.off_actions].sort() } : {}),
    };
    if (Object.keys(patch).length === 0) return "Say what changes.";
    return { input: { connectionId: db.id, ...patch }, words: words({ name: db.name }) };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.connectionId);
    const [row] = await deps.db.select().from(dbConnections).where(eq(dbConnections.id, id));
    if (!row) throw new NotFoundError("The database is gone", "action.target_gone");
    const { connectionId: _, ...patch } = input;
    const snap = { label: row.label, offActions: [...row.offActions].sort() };
    const before = pickOf(snap, patch);
    if (same(before, patch)) throw new AlreadySoError(`${row.label} already is like that`);
    await updateDatabaseConnection(plainDeps(deps), actorId, orgId, id, patch);
    return {
      target: { type: "workspace", id, title: row.label },
      words: words({ name: row.label }),
      before,
      after: patch,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const [row] = await deps.db.select().from(dbConnections).where(eq(dbConnections.id, a.targetId));
    if (!row || row.revokedAt) throw new NotFoundError("The database is gone", "action.target_gone");
    if (!same(pickOf({ label: row.label, offActions: [...row.offActions].sort() }, from), from)) throw changedSince();
    await updateDatabaseConnection(plainDeps(deps), actorId, a.orgId, row.id, to);
    return undefined;
  },
};

// ── Integration apps, own OAuth clients ──────────────────────────────────────

const integrationAppAction: WorkspaceAction = {
  id: "integration_app",
  does: "Rename an integration app (a program that posts into channels with its own token) or delete it (its messages stay). Creating one, its token and its webhook stay in Settings: their secrets are shown once there.",
  input: {
    type: "object",
    properties: { app: NAME("Its name."), op: { enum: ["rename", "delete"] }, name: NAME("The new name (rename).") },
    required: ["app", "op"],
    additionalProperties: false,
  },
  mode: "now",
  cardOps: ["delete"],
  needs: "manage_connectors",
  async resolve(ctx, _person, input) {
    const rows = await ctx.db
      .select({ id: integrationApps.id, name: integrationApps.name })
      .from(integrationApps)
      .where(eq(integrationApps.orgId, ctx.orgId));
    const app = oneNamed(rows, str(input.app), "integration app");
    if (typeof app === "string") return app;
    const op = input.op === "delete" ? "delete" : "rename";
    if (op === "rename" && !str(input.name)) return "Say its new name.";
    return { input: { appId: app.id, op, name: str(input.name) }, words: words({ name: app.name, variant: op }) };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.appId);
    const [row] = await deps.db
      .select({ name: integrationApps.name })
      .from(integrationApps)
      .where(eq(integrationApps.id, id));
    if (!row) throw new NotFoundError("The app is gone", "action.target_gone");
    const target = { type: "workspace" as const, id, title: row.name };
    if (input.op === "delete") {
      await deleteIntegrationApp(plainDeps(deps), actorId, orgId, id);
      return { target, words: words({ name: row.name, variant: "delete" }), final: true };
    }
    await updateIntegrationApp(plainDeps(deps), actorId, orgId, id, { name: str(input.name) });
    return {
      target,
      words: words({ name: row.name, variant: "rename" }),
      before: { name: row.name },
      after: { name: str(input.name) },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const [row] = await deps.db
      .select({ name: integrationApps.name })
      .from(integrationApps)
      .where(eq(integrationApps.id, a.targetId));
    if (!row) throw new NotFoundError("The app is gone", "action.target_gone");
    if (row.name !== from.name) throw changedSince();
    await updateIntegrationApp(plainDeps(deps), actorId, a.orgId, a.targetId, { name: str(to.name) });
    return undefined;
  },
};

const removeOAuthClientAction: WorkspaceAction = {
  id: "remove_oauth_client",
  does: "Remove the workspace's own OAuth client for an MCP server's sign-in (once no account signs in with it). Adding one stays in Settings: its secret is typed there.",
  input: {
    type: "object",
    properties: { server: NAME("The sign-in's address or host, e.g. mcp.example.com.") },
    required: ["server"],
    additionalProperties: false,
  },
  mode: "card",
  needs: "manage_connectors",
  async resolve(ctx, _person, input) {
    const rows = await ctx.db
      .select({ issuer: oauthClients.issuer })
      .from(oauthClients)
      .where(and(eq(oauthClients.orgId, ctx.orgId), eq(oauthClients.providedByPerson, true)));
    const key = str(input.server).toLowerCase();
    const hits = rows.filter((r) => r.issuer.toLowerCase().includes(key));
    if (hits.length !== 1 || !hits[0])
      return `${hits.length ? "Several" : "No"} own clients match "${str(input.server)}". Theirs: ${rows.map((r) => r.issuer).join(", ") || "none"}.`;
    return { input: { issuer: hits[0].issuer }, words: words({ name: hits[0].issuer }) };
  },
  async run(deps, actorId, orgId, input) {
    await removeOwnOAuthClient(connectorDeps(deps), actorId, orgId, str(input.issuer));
    return {
      target: { type: "workspace", id: orgId, title: str(input.issuer) },
      words: words({ name: str(input.issuer) }),
      final: true,
    };
  },
};

export const CONNECTOR_ACTIONS: readonly WorkspaceAction[] = [
  updateConnectionAction,
  disconnectAction,
  connectorToolsAction,
  mailboxAction,
  browserProfileAction,
  databaseAction,
  integrationAppAction,
  removeOAuthClientAction,
];
