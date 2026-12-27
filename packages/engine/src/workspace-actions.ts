import { createMemoryPubSub, holdEvents, type PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, desc, eq, gt, inArray, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { isKnownProvider, PROVIDERS } from "@agenteschat/providers";
import {
  type ActionRecord,
  type AgentActionTarget,
  actWithUndo,
  catalogReceipt,
  publishMessageActions,
  UNDO_WINDOW_MS,
  WORKSPACE_ACTION_KIND,
} from "./agent-actions";
import type { AgentDeletionDeps } from "./agent-deletion";
import { type Agent, agentsByHandle, archiveAgent, getAgent, unarchiveAgent, updateAgent } from "./agents";
import {
  addApprovalRules,
  coveringRules,
  decidesAgentApprovals,
  type RememberedKind,
  rememberedKindOf,
  removeApprovalRule,
} from "./approval-rules";
import type { ArtifactDeps } from "./artifacts";
import { recordAudit } from "./audit";
import type { CalendarDeps } from "./calendar";
import { cancelRun } from "./cancel";
import { deleteChannel } from "./channel-deletion";
import { setChannelOverride } from "./channel-permissions";
import { placeChannel } from "./channel-sectors";
import {
  addChannelMember,
  archiveChannel,
  channelNameIs,
  removeChannelMember,
  requireChannelAccess,
  typedChannelName,
  unarchiveChannel,
} from "./channels";
import type { CustomDeps } from "./connectors/custom";
import { cardPlace, NO_PERSON_READS } from "./consultations";
import { askedActionLater, askedFor } from "./context/asked";
import { ownReadsBlockOwnWords, ownWords } from "./context/learn";
import type { ContextDeps } from "./context/summaries";
import { continueRun } from "./continue-run";
import { deleteCredential, listCredentials } from "./credentials";
import { publishDelivery } from "./delivery";
import { updateComputerDevice } from "./devices";
import { personAgentDmKey } from "./dms";
import { queueInvitationEmail } from "./email";
import { ConflictError, cardRefusal, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent, publishMessageCreated } from "./events";
import { approveJoinRequest, denyJoinRequest } from "./invite-requests";
import { stopKpiAction, trackKpiAction } from "./kpis";
import { CHANNEL_ACTIONS } from "./lodi-actions/channels";
import { CONNECTOR_ACTIONS } from "./lodi-actions/connectors";
import { EMAIL_ACTIONS } from "./lodi-actions/email";
import { KNOWLEDGE_ACTIONS } from "./lodi-actions/knowledge";
import { ROUTINE_ACTIONS } from "./lodi-actions/routines";
import {
  type ActionRow,
  AlreadySoError,
  agentRef,
  channelNamed,
  type Input,
  isEveryoneName,
  list,
  obj,
  oneNamed,
  personNamed,
  roleNamed,
  rolesNamed,
  same,
  sameSet,
  str,
} from "./lodi-actions/shared";
import { WORKSPACE_ADMIN_ACTIONS } from "./lodi-actions/workspace";
import type { MailDeps } from "./mail/accounts";
import { isEmailAddress } from "./mail/text";
import { getOrgSettings, updateChannel, updateOrgSettings } from "./management";
import { AVAILABILITIES, type Availability, setMyStatus } from "./member-status";
import { getMessage, insertMessage, messageView } from "./messages";
import { NOTICE_CATEGORIES, type NoticeCategory, noticePrefsView, setNoticePref } from "./notice-prefs";
import { notifyCardWaits } from "./notification-producers";
import { notify, resolveNotifications } from "./notifications";
import {
  announceMembers,
  can,
  getMembership,
  inviteMany,
  requirePermission,
  resendInvitation,
  revokeInvitation,
  updateInvitation,
  updateMyProfile,
} from "./organizations";
import {
  CHANNEL_KEYS,
  COMPUTER_STEPS,
  COMPUTERS_ROW,
  maySql,
  PERMISSION_ROWS,
  type Permission,
  ROLE_COLORS,
  ROLE_ICONS,
  ROLE_PERMISSIONS,
  type RolePermission,
} from "./permissions";
import { place } from "./places";
import { personBehindCall, relayedRefusal, relayedRequest } from "./requester";
import { liveLodiSwitches } from "./right-hand-lane";
import {
  createRole,
  deleteRole,
  memberRoleIds,
  ROLE_NAME_MAX,
  type RowLevels,
  reorderRoles,
  rowLevel,
  setMemberRoles,
  setRowHolders,
  updateRole,
} from "./roles";
import type { RoutineHookDeps } from "./routine-hooks";
import type { RoutineDeps } from "./routines";
import { deliverNoticeToRun } from "./run-resume";
import { bodyCode } from "./run-tools";
import { AgentHeldError, AgentsPausedError, OrgDeletingError, OrgPausedError } from "./standing";
import { CREATED_AGENT_ACTION, CREATED_TEAM_ACTION } from "./surfaces/config";
import { undoTeam } from "./team-proposals";
import { rankTools } from "./tools/directory";
import { type JsonSchema, validateJson } from "./tools/json-schema";
import { APPROVALS_LEVELS, type ApprovalsLevel, approvalsLevelOf } from "./tools/run-policy";
import type { ToolContext, ToolDefinition, ToolOutput } from "./tools/types";
import { resumePlanWaits } from "./usage-pause";
import { setWorkspaceApprovalsLevel, workspaceApprovalsLevel } from "./workspace-approvals";

const {
  agentActions,
  agentRuns,
  channelMembers,
  channelPermissionOverrides,
  channels,
  messages,
  organizationInvitations,
  organizationJoinRequests,
  organizationMembers,
  organizationMemberRoles,
  orgRoles,
  users,
} = schema;

/**
 * Anything else a person can change in the app, done by the right hand as them (ADR 0137 amendment of 2026-11-07): a
 * catalog of actions, each the engine call its screen makes with the person as the actor, so it never does more than
 * their click would. `workspace_action` finds one and does it: at once with Undo when the person who asked may decide
 * it in their own words (`ownWords`), else a card whoever may applies, as themselves (`decideWorkspaceAction`).
 */

export const WORKSPACE_ACTION_TOOL = "workspace_action";
/** Its card's `bodyCode` (`chat.body.action_workspace`). */
export const WORKSPACE_ACTION_CARD = "action_workspace";
/** At most this many changes at once in one turn: enough for a request, never a flood. */
export const MAX_ACTIONS_PER_RUN = 10;
/** Addresses one invite card holds. */
export const MAX_INVITES_PER_CARD = 20;
/** The right hand's invite card (`offer_invites` posts it too): one of the cards that wait on the person's answer. */
export const INVITE_ACTION = "invite_people";

export interface ActionDeps {
  db: Database;
  pubsub?: PubSub;
  /** The server's address and `AGENTES_SECRET`: invitations an action sends link back to it. */
  server?: ServerLinks;
  /** What the channel screen's deletion passes: its missions stop on their computers, its mail routines' triggers go. */
  hub?: AgentDeletionDeps["hub"];
  mail?: AgentDeletionDeps["mail"];
  /** The agent doing it at once at the person's word (`actNow`): a task it stops names it, not the person. */
  byAgentId?: string;
  /** The server's wiring some screens' calls need beyond the database (`serviceOf`): absent, those say so. */
  services?: ActionServices;
}

/** What the server passes so an entry calls its screen's function with the same dependencies the route does. */
export interface ActionServices {
  /** Webhook routines' addresses and signing keys (`RoutineHookDeps`). */
  hooks?: Omit<RoutineHookDeps, "db" | "pubsub">;
  /** Routines' mail, connector and webhook wiring (`RoutineDeps`). */
  routines?: Omit<RoutineDeps, "db" | "pubsub">;
  /** Connections' keys and adapters (`CustomDeps`). */
  connectors?: Omit<CustomDeps, "db" | "pubsub">;
  /** Mailboxes' keys and adapters (`MailDeps`). */
  mail?: Omit<MailDeps, "db">;
  /** Drive's file store (`ArtifactDeps`). */
  artifacts?: Omit<ArtifactDeps, "db" | "pubsub">;
  /** The computers' hub, for what reaches a computer (a pause) when the call didn't bring one (`ActionDeps.hub`). */
  hub?: ActionDeps["hub"];
  /** The server's calls, for an event held as one or in an outside meeting (`CalendarDeps`). */
  calls?: CalendarDeps["calls"];
}

export interface ServerLinks {
  publicUrl: string;
  secret?: string;
}

/** What an action did: its receipt's target and words, and what its Undo puts back. */
export interface ActionDone {
  target: AgentActionTarget;
  /** The words of its receipt (`agentActions.workspace.changed_{action}`) and card (`rightHand.action.{action}`). */
  words: Record<string, string>;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  /** Nothing undoes it: its receipt is plain history. */
  final?: boolean;
  /**
   * Words only whoever applied it reads, in the answer to their own tap: never stored on the card or its receipt,
   * which everyone in the conversation reads.
   */
  own?: Record<string, string>;
}

/**
 * What a card names moved since it was posted (a role renamed or deleted, a key renamed). The tap is refused and the
 * card, still pending, takes `input` and `words` as they are now: whoever applies it reads it again first.
 */
class CardChangedError extends ConflictError {
  constructor(
    readonly input: Input,
    readonly words: Record<string, string>,
  ) {
    super("What this card names changed since it was written. Read it again, then apply it.", "action_card.changed");
  }
}

export interface WorkspaceAction {
  id: string;
  /** What it does, for the model (English). */
  does: string;
  /** Its input, with names as the person says them. */
  input: JsonSchema;
  /**
   * `now`: at once with Undo when the person who asked may decide it, a card otherwise. `card`: always a card someone
   * confirms (it can't be undone, or it is a safety switch).
   */
  mode: "now" | "card";
  /** Its `op`s that are always a card (final ones: deleting, disconnecting), whatever `mode` says. */
  cardOps?: readonly string[];
  /** It changes how agents work for good (a safety switch, a routine): never from a relayed request (ADR 0250). */
  standing?: true;
  /** The key its screen asks for, to say who may (the engine call checks again, with all its rules): null, anyone. */
  needs: Permission | null;
  /** It changes whoever runs it (their status…): on a card, only the person it was for applies it. */
  self?: true;
  /**
   * Whether `input` makes something the rest of the request may name (a department to move into): made after the turn,
   * the agent is woken to go on (`goOnWith`), since any call that named it before was refused.
   */
  makes?(input: Input): boolean;
  /**
   * What is there already in the place of what `input` makes, for the model (English): a name only one may have, taken
   * since the agent asked. A card would only be refused, so the agent goes on with that one (`actOrOffer`).
   */
  there?(db: Database, orgId: string, input: Input): Promise<string | null>;
  /**
   * Its card names everything it does (every address and role, the key), and only an app that says so may apply it:
   * one that doesn't know the action reads "a change in the workspace", so its click is refused (`knows`).
   */
  mustBeRead?: true;
  /** Only a look: what it tells the model, as `person` sees it. Null: `input` asks for a change. */
  look?(ctx: ToolContext, person: string, input: Input): Promise<string | null>;
  /** Whether this workspace has what it changes; left out, it always does. Without it the action isn't offered. */
  here?(orgId: string): boolean;
  /** Names read as ids for `person`, or why not (English). What a card keeps and its click runs. */
  resolve(
    ctx: ToolContext,
    person: string,
    input: Input,
  ): Promise<{ input: Input; words: Record<string, string> } | string>;
  /** The engine call its screen makes, as `actorId`. */
  run(deps: ActionDeps, actorId: string, orgId: string, input: Input): Promise<ActionDone>;
  /** Undo (back to `before`) or Redo, as `actorId`; throws `changedSince()` when it moved since. The state to keep. */
  revert?(
    deps: ActionDeps,
    actorId: string,
    a: ActionRow,
    direction: "undo" | "redo",
    changedSince: () => Error,
  ): Promise<Record<string, unknown> | undefined>;
}

// ── Roles ────────────────────────────────────────────────────────────────────

/** What each key lets a role's people do, for the model choosing them. */
const KEY_WORDS =
  "post: write in channels; create_channels; record_calls: record a call (everyone in it is told); bring_agents_out: send Lodi to a Google Meet or Teams meeting; mention_everyone; manage_channels: rename, archive and arrange channels; talk_to_agents: call agents by name in channels; dm_agents: write to agents in DMs (their right hand always); assign_work: give agents long work; manage_routines: the routines of agents they talk to; approve_actions: decide agents' approvals (merges, deploys, emails); create_agents; manage_agents: change the agents they talk to (owners and administrators: every agent); pair_computers; own_browsers, own_computers: their own agents' browser or computer; control_browsers, control_computers: every agent's; manage_connectors: connect apps; manage_credentials: AI keys; edit_wiki; upload_files; review_memory: agents' memory and instructions; invite_people; view_usage; view_audit; configure: the workspace's settings; manage_members: people's roles and removing people; manage_roles; manage_billing; administrator: all of them.";

const KEYS = { type: "array", items: { enum: [...ROLE_PERMISSIONS] }, maxItems: ROLE_PERMISSIONS.length };

/** The fields a role change can touch, as Undo compares and puts them back. */
const ROLE_FIELDS = ["name", "icon", "color", "permissions", "mentionable", "hoist"] as const;
type RoleRow = typeof orgRoles.$inferSelect;
const roleSnapshot = (r: RoleRow, fields: readonly string[] = ROLE_FIELDS) =>
  Object.fromEntries(
    fields.map((f) => [f, f === "permissions" ? [...r.permissions].sort() : r[f as (typeof ROLE_FIELDS)[number]]]),
  );

async function roleRow(db: Database, orgId: string, id: string) {
  const [row] = await db
    .select()
    .from(orgRoles)
    .where(and(eq(orgRoles.orgId, orgId), eq(orgRoles.id, id)));
  return row ?? null;
}

/** Whether anyone or anything holds the role: its people, a channel's audience or exception, a pending invitation. */
const roleInUse = async (db: Database, orgId: string, roleId: string) =>
  (
    await db
      .select({
        used: sql<boolean>`exists (select 1 from ${organizationMemberRoles} where ${organizationMemberRoles.orgId} = ${orgId}
            and ${organizationMemberRoles.roleId} = ${roleId})
          or exists (select 1 from ${channelPermissionOverrides} where ${channelPermissionOverrides.orgId} = ${orgId}
            and ${channelPermissionOverrides.roleId} = ${roleId})
          or exists (select 1 from ${channels} where ${channels.orgId} = ${orgId}
            and ${roleId}::uuid = any(${channels.audienceRoleIds}))
          or exists (select 1 from ${organizationInvitations} where ${organizationInvitations.orgId} = ${orgId}
            and ${organizationInvitations.acceptedAt} is null and ${roleId}::uuid = any(${organizationInvitations.roleIds}))`,
      })
      .from(orgRoles)
      .where(and(eq(orgRoles.orgId, orgId), eq(orgRoles.id, roleId)))
  )[0]?.used === true;

/** The custom roles' ids, top first. */
const roleOrder = async (db: Database, orgId: string) =>
  (
    await db
      .select({ id: orgRoles.id })
      .from(orgRoles)
      .where(and(eq(orgRoles.orgId, orgId), eq(orgRoles.kind, "custom")))
      .orderBy(asc(orgRoles.position), asc(orgRoles.name))
  ).map((r) => r.id);

const roleTarget = (r: Pick<RoleRow, "id" | "name">): AgentActionTarget => ({ type: "role", id: r.id, title: r.name });

const createRoleAction: WorkspaceAction = {
  id: "create_role",
  does: "Create a role with what its people may do (permission keys), its color and icon.",
  input: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, maxLength: ROLE_NAME_MAX },
      permissions: { ...KEYS, description: KEY_WORDS },
      color: { enum: [...ROLE_COLORS] },
      icon: { enum: [...ROLE_ICONS] },
      mentionable: { type: "boolean", description: "Whether @role mentions its people (default true)." },
      hoist: { type: "boolean", description: "Its people listed apart in the members column." },
    },
    required: ["name"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_roles",
  makes: () => true,
  async resolve(_ctx, _person, input) {
    return { input, words: { name: str(input.name) } };
  },
  async run(deps, actorId, orgId, input) {
    const role = await createRole(
      deps.db,
      actorId,
      orgId,
      {
        name: str(input.name),
        permissions: list(input.permissions),
        ...(str(input.color) ? { color: str(input.color) } : {}),
        ...(str(input.icon) ? { icon: str(input.icon) } : {}),
        ...(typeof input.mentionable === "boolean" ? { mentionable: input.mentionable } : {}),
        ...(typeof input.hoist === "boolean" ? { hoist: input.hoist } : {}),
      },
      deps,
    );
    return { target: roleTarget(role), words: { name: role.name }, after: roleSnapshot(role) };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const after = obj(a.after);
    if (direction === "redo") {
      const role = await createRole(deps.db, actorId, a.orgId, after as Parameters<typeof createRole>[3], deps);
      return { roleId: role.id };
    }
    const id = str(obj(a.state).roleId) || a.targetId;
    const role = await roleRow(deps.db, a.orgId, id);
    if (!role) throw new NotFoundError("The role is gone", "action.target_gone");
    // Changed since, or given to someone or something since: deleting it would take that away too.
    if (!same(roleSnapshot(role), after) || (await roleInUse(deps.db, a.orgId, id))) throw changedSince();
    await deleteRole(deps.db, actorId, a.orgId, id, deps);
    return undefined;
  },
};

const updateRoleAction: WorkspaceAction = {
  id: "update_role",
  does: "Change a role: its name, color or icon, the permission keys it gives or takes, its switches.",
  input: {
    type: "object",
    properties: {
      role: { type: "string", minLength: 1, maxLength: 80, description: "Its name (everyone: the base role)." },
      name: { type: "string", minLength: 1, maxLength: ROLE_NAME_MAX },
      color: { enum: [...ROLE_COLORS] },
      icon: { enum: [...ROLE_ICONS] },
      add_permissions: { ...KEYS, description: KEY_WORDS },
      remove_permissions: KEYS,
      mentionable: { type: "boolean" },
      hoist: { type: "boolean" },
    },
    required: ["role"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_roles",
  async resolve(ctx, _person, input) {
    const role = await roleNamed(ctx, str(input.role));
    if (typeof role === "string") return role;
    const { role: _, ...rest } = input;
    return { input: { ...rest, roleId: role.id }, words: { name: role.name } };
  },
  async run(deps, actorId, orgId, input) {
    const role = await roleRow(deps.db, orgId, str(input.roleId));
    if (!role) throw new NotFoundError("Role not found");
    const add = list(input.add_permissions);
    const take = list(input.remove_permissions);
    const patch: Record<string, unknown> = {};
    for (const f of ["name", "color", "icon"] as const) if (str(input[f])) patch[f] = str(input[f]);
    for (const f of ["mentionable", "hoist"] as const) if (typeof input[f] === "boolean") patch[f] = input[f];
    if (add.length || take.length)
      patch.permissions = [...new Set([...role.permissions, ...add])].filter((k) => !take.includes(k));
    const fields = Object.keys(patch);
    if (fields.length === 0) throw new ValidationError("Say what changes on the role");
    const updated = await updateRole(deps.db, actorId, orgId, role.id, patch, deps);
    const before = roleSnapshot(role, fields);
    const after = roleSnapshot(updated, fields);
    if (same(before, after)) throw new AlreadySoError(`${role.name} already is like that`);
    return { target: roleTarget(updated), words: { name: updated.name }, before, after };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    const role = await roleRow(deps.db, a.orgId, a.targetId);
    if (!role) throw new NotFoundError("The role is gone", "action.target_gone");
    if (!same(roleSnapshot(role, Object.keys(from)), from)) throw changedSince();
    await updateRole(deps.db, actorId, a.orgId, role.id, to, deps);
    return undefined;
  },
};

const deleteRoleAction: WorkspaceAction = {
  id: "delete_role",
  does: "Delete a role for good: whoever held it keeps their other roles.",
  input: {
    type: "object",
    properties: { role: { type: "string", minLength: 1, maxLength: 80 } },
    required: ["role"],
    additionalProperties: false,
  },
  mode: "card",
  needs: "manage_roles",
  async resolve(ctx, _person, input) {
    const role = await roleNamed(ctx, str(input.role));
    if (typeof role === "string") return role;
    if (role.kind === "everyone") return "The base role (everyone) can't be deleted.";
    return { input: { roleId: role.id }, words: { name: role.name } };
  },
  async run(deps, actorId, orgId, input) {
    const role = await roleRow(deps.db, orgId, str(input.roleId));
    if (!role) throw new NotFoundError("Role not found");
    await deleteRole(deps.db, actorId, orgId, role.id, deps);
    return { target: roleTarget(role), words: { name: role.name }, final: true };
  },
};

const moveRoleAction: WorkspaceAction = {
  id: "move_role",
  does: "Move a role above or below another (order is rank: people only manage roles below their own).",
  input: {
    type: "object",
    properties: {
      role: { type: "string", minLength: 1, maxLength: 80 },
      above: { type: "string", minLength: 1, maxLength: 80, description: "Right above this role." },
      below: { type: "string", minLength: 1, maxLength: 80, description: "Right below this role." },
    },
    required: ["role"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_roles",
  async resolve(ctx, _person, input) {
    const role = await roleNamed(ctx, str(input.role));
    if (typeof role === "string") return role;
    const anchorName = str(input.above) || str(input.below);
    if (!anchorName) return "Say which role it goes above or below.";
    const anchor = await roleNamed(ctx, anchorName);
    if (typeof anchor === "string") return anchor;
    if (role.kind === "everyone" || anchor.kind === "everyone") return "The base role (everyone) is always last.";
    if (anchor.id === role.id) return "A role can't move next to itself.";
    return {
      input: { roleId: role.id, anchorId: anchor.id, above: Boolean(str(input.above)) },
      words: { name: role.name, other: anchor.name },
    };
  },
  async run(deps, actorId, orgId, input) {
    const role = await roleRow(deps.db, orgId, str(input.roleId));
    if (!role) throw new NotFoundError("Role not found");
    const before = await roleOrder(deps.db, orgId);
    const rest = before.filter((id) => id !== role.id);
    const at = rest.indexOf(str(input.anchorId));
    if (at < 0) throw new NotFoundError("Role not found");
    const after = [...rest.slice(0, input.above ? at : at + 1), role.id, ...rest.slice(input.above ? at : at + 1)];
    if (same(before, after)) throw new AlreadySoError(`${role.name} is already there`);
    await reorderRoles(deps.db, actorId, orgId, after, deps);
    return { target: roleTarget(role), words: { name: role.name }, before: { order: before }, after: { order: after } };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    if (!same(await roleOrder(deps.db, a.orgId), from.order)) throw changedSince();
    await reorderRoles(deps.db, actorId, a.orgId, to.order as string[], deps);
    return undefined;
  },
};

/** A row's levels on `everyone` and every custom role now, as Undo compares and puts them back (`setRowHolders`). */
async function rowNow(db: Database, orgId: string, row: string): Promise<RowLevels> {
  const rows = await db
    .select({ id: orgRoles.id, kind: orgRoles.kind, permissions: orgRoles.permissions })
    .from(orgRoles)
    .where(eq(orgRoles.orgId, orgId));
  const out: RowLevels = { everyone: 0, roles: {} };
  for (const r of rows) {
    if (r.kind === "everyone") out.everyone = rowLevel(r.permissions, row);
    else out.roles[r.id] = rowLevel(r.permissions, row);
  }
  return out;
}

/** The roles a "who may" card names, with their levels, as its input keeps them. */
const levelsOf = (v: unknown) =>
  (Array.isArray(v) ? v : []).map(obj).map((r) => ({
    id: str(r.id),
    name: str(r.name),
    level: Number(r.level),
    ...(r.admin === true ? { admin: true } : {}),
  }));

/** The words of a "who may" card and its receipt: the row, and the computers' own sentence (`_computers`). */
const rowWords = (row: string) => ({ permission: row, ...(row === COMPUTERS_ROW ? { variant: "computers" } : {}) });

const STEPS =
  "computers is a ladder: 0 none, 1 their own agents' browser, 2 their own agents' whole computer, 3 any agent's browser, 4 any agent's whole computer";

const permissionHoldersAction: WorkspaceAction = {
  id: "set_permission_holders",
  does: "Change who may do one thing, everyone and the roles at once: whether everyone (Todos) may, and which roles may; every other role loses it. To take something from everyone but some roles, or to give it to everyone.",
  input: {
    type: "object",
    properties: {
      permission: {
        enum: [...PERMISSION_ROWS],
        description: `The permission. ${KEY_WORDS} computers: the agents' computers, one choice.`,
      },
      everyone: {
        type: "integer",
        minimum: 0,
        maximum: COMPUTER_STEPS.length,
        description: `Whether everyone may: 1 yes, 0 no; ${STEPS}.`,
      },
      roles: {
        type: "array",
        maxItems: 100,
        items: {
          type: "object",
          properties: {
            role: { type: "string", minLength: 1, maxLength: 80 },
            level: { type: "integer", minimum: 0, maximum: COMPUTER_STEPS.length },
          },
          required: ["role", "level"],
          additionalProperties: false,
        },
        description:
          "The roles that may (level 1, or their step of computers). Every other role loses it, except one above the person or with administrator.",
      },
    },
    required: ["permission", "everyone"],
    additionalProperties: false,
  },
  // It changes what everyone may at once: always a card someone who manages roles reads and applies.
  mode: "card",
  needs: "manage_roles",
  mustBeRead: true,
  async resolve(ctx, _person, input) {
    const row = str(input.permission);
    const roles: { id: string; name: string; level: number }[] = [];
    for (const r of (Array.isArray(input.roles) ? input.roles : []).map(obj)) {
      const role = await roleNamed(ctx, str(r.role));
      if (typeof role === "string") return role;
      if (role.kind === "everyone") return "Everyone's level goes in `everyone`, not among the roles.";
      roles.push({ id: role.id, name: role.name, level: Number(r.level) });
    }
    if (row !== COMPUTERS_ROW && [Number(input.everyone), ...roles.map((r) => r.level)].some((l) => l > 1))
      return "Only computers has steps: any other permission is 1 (may) or 0.";
    // Roles with administrator keep it whatever the card says (`setRowHolders`): the card names them among who may,
    // at the top step, so it never reads "only owners" while an Admin role still can.
    const top = row === COMPUTERS_ROW ? COMPUTER_STEPS.length : 1;
    const admins = await ctx.db
      .select({ id: orgRoles.id, name: orgRoles.name })
      .from(orgRoles)
      .where(
        and(
          eq(orgRoles.orgId, ctx.orgId),
          eq(orgRoles.kind, "custom"),
          sql`'administrator' = any(${orgRoles.permissions})`,
        ),
      )
      .orderBy(asc(orgRoles.position));
    const kept = Number(input.everyone) < top ? admins.map((a) => ({ ...a, level: top, admin: true })) : [];
    const others = roles.filter((r) => !admins.some((a) => a.id === r.id));
    return { input: { row, everyone: Number(input.everyone), roles: [...kept, ...others] }, words: rowWords(row) };
  },
  async run(deps, actorId, orgId, input) {
    const row = str(input.row);
    const roles = levelsOf(input.roles);
    // The card is what was read: a role renamed or deleted since is not the role it names.
    const names = await roleNames(
      deps.db,
      orgId,
      roles.map((r) => r.id),
    );
    if (roles.some((r) => names.get(r.id) !== r.name)) {
      const now = roles.filter((r) => names.has(r.id)).map((r) => ({ ...r, name: names.get(r.id) ?? r.name }));
      throw new CardChangedError({ ...input, roles: now }, rowWords(row));
    }
    // A role it names for holding administrator that no longer does would get the row from this click: read again.
    const lapsed = roles.filter((r) => "admin" in r);
    if (lapsed.length > 0) {
      const still = new Set(
        (
          await deps.db
            .select({ id: orgRoles.id })
            .from(orgRoles)
            .where(and(eq(orgRoles.orgId, orgId), sql`'administrator' = any(${orgRoles.permissions})`))
        ).map((r) => r.id),
      );
      if (lapsed.some((r) => !still.has(r.id)))
        throw new CardChangedError(
          { ...input, roles: roles.filter((r) => !("admin" in r) || still.has(r.id)) },
          rowWords(row),
        );
    }
    const { before, after } = await setRowHolders(
      deps.db,
      actorId,
      orgId,
      row,
      { everyone: Number(input.everyone), roles: roles.map(({ id, level }) => ({ id, level })) },
      deps,
    );
    if (same(before, after)) throw new AlreadySoError("It already is like that");
    return {
      target: { type: "workspace", id: orgId },
      words: rowWords(row),
      before: { row, ...before },
      after: { row, ...after },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    const row = str(from.row);
    if (!same(await rowNow(deps.db, a.orgId, row), { everyone: from.everyone, roles: from.roles }))
      throw changedSince();
    const roles = Object.entries(obj(to.roles)).map(([id, level]) => ({ id, level: Number(level) }));
    await setRowHolders(deps.db, actorId, a.orgId, row, { everyone: Number(to.everyone), roles }, deps);
    return undefined;
  },
};

const setMemberRolesAction: WorkspaceAction = {
  id: "set_member_roles",
  does: "Give a person roles or take roles from them.",
  input: {
    type: "object",
    properties: {
      person: { type: "string", minLength: 1, maxLength: 200, description: "@handle, email or name." },
      add_roles: { type: "array", items: { type: "string", minLength: 1, maxLength: 80 }, maxItems: 20 },
      remove_roles: { type: "array", items: { type: "string", minLength: 1, maxLength: 80 }, maxItems: 20 },
    },
    required: ["person"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_members",
  async resolve(ctx, _person, input) {
    const who = await personNamed(ctx, str(input.person));
    if (typeof who === "string") return who;
    const roles = await givenRoles(ctx, input);
    if (typeof roles === "string") return roles;
    const { add, take } = roles;
    return {
      input: { userId: who.userId, name: who.name, add: add.map((r) => r.id), remove: take.map((r) => r.id) },
      words: { name: who.name, change: roleChange(add, take) },
    };
  },
  async run(deps, actorId, orgId, input) {
    const userId = str(input.userId);
    const add = list(input.add);
    const take = list(input.remove);
    const before = await memberRoleIds(deps.db, orgId, userId);
    const next = [...new Set([...before, ...add])].filter((id) => !take.includes(id));
    if (sameSet(before, next)) throw new AlreadySoError(`${str(input.name)} already has those roles`);
    await setMemberRoles(deps.db, actorId, orgId, userId, next, deps);
    const names = await roleNames(deps.db, orgId, [...add, ...take]);
    const pick = (ids: string[]) => ids.map((id) => ({ name: names.get(id) ?? "" }));
    return {
      target: { type: "person", id: userId, title: str(input.name) },
      words: { name: str(input.name), change: roleChange(pick(add), pick(take)) },
      before: { roleIds: before },
      after: { roleIds: next },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    if (!sameSet(await memberRoleIds(deps.db, a.orgId, a.targetId), list(from.roleIds))) throw changedSince();
    await setMemberRoles(deps.db, actorId, a.orgId, a.targetId, list(to.roleIds), deps);
    return undefined;
  },
};

/** The custom roles an entry gives (`add_roles`) and takes (`remove_roles`), by name, or why not. */
async function givenRoles(ctx: Pick<ToolContext, "db" | "orgId">, input: Input) {
  const pick = async (names: string[]) => {
    const out: { id: string; name: string }[] = [];
    for (const n of names) {
      const role = await roleNamed(ctx, n);
      if (typeof role === "string") return role;
      if (role.kind === "everyone") return "Everyone holds the base role (everyone): it isn't given or taken.";
      out.push(role);
    }
    return out;
  };
  const add = await pick(list(input.add_roles));
  if (typeof add === "string") return add;
  const take = await pick(list(input.remove_roles));
  if (typeof take === "string") return take;
  if (add.length + take.length === 0) return "Say which roles are given or taken.";
  return { add, take };
}

/** "+ Marketing, − Vendas": the same in every language. */
const roleChange = (add: { name: string }[], take: { name: string }[]) =>
  [...add.map((r) => `+ ${r.name}`), ...take.map((r) => `− ${r.name}`)].join(", ");

async function roleNames(db: Database, orgId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ id: orgRoles.id, name: orgRoles.name })
    .from(orgRoles)
    .where(and(eq(orgRoles.orgId, orgId), inArray(orgRoles.id, ids)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

const CHANNEL_KEY_LIST = { type: "array", items: { enum: [...CHANNEL_KEYS] }, maxItems: CHANNEL_KEYS.length };

/** A channel exception's keys now (null: none). */
async function overrideNow(db: Database, channelId: string, target: { type: "role" | "person"; id: string }) {
  const [row] = await db
    .select({ allow: channelPermissionOverrides.allow, deny: channelPermissionOverrides.deny })
    .from(channelPermissionOverrides)
    .where(
      and(
        eq(channelPermissionOverrides.channelId, channelId),
        target.type === "role"
          ? eq(channelPermissionOverrides.roleId, target.id)
          : eq(channelPermissionOverrides.userId, target.id),
      ),
    );
  return row ? { allow: [...row.allow].sort(), deny: [...row.deny].sort() } : { allow: [], deny: [] };
}

const channelPermissionsAction: WorkspaceAction = {
  id: "set_channel_permissions",
  does: "In one channel, allow or deny a role or a person to post, to talk to agents or to manage the channel, against what their roles say; clear: back to their roles.",
  input: {
    type: "object",
    properties: {
      channel: { type: "string", minLength: 1, maxLength: 81 },
      role: { type: "string", minLength: 1, maxLength: 80, description: "A role, or everyone." },
      person: { type: "string", minLength: 1, maxLength: 200 },
      allow: CHANNEL_KEY_LIST,
      deny: CHANNEL_KEY_LIST,
      clear: { type: "boolean", description: "True: remove this role's or person's exception." },
    },
    required: ["channel"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_channels",
  async resolve(ctx, person, input) {
    const channel = await channelNamed(ctx, person, str(input.channel));
    if (typeof channel === "string") return channel;
    let target: { type: "role" | "person"; id: string; name: string };
    if (str(input.role)) {
      const role = await roleNamed(ctx, str(input.role));
      if (typeof role === "string") return role;
      target = { type: "role", id: role.id, name: role.name };
    } else if (str(input.person)) {
      const who = await personNamed(ctx, str(input.person));
      if (typeof who === "string") return who;
      target = { type: "person", id: who.userId, name: who.name };
    } else return "Say for which role or person.";
    const allow = input.clear === true ? [] : list(input.allow);
    const deny = input.clear === true ? [] : list(input.deny);
    if (input.clear !== true && allow.length + deny.length === 0) return "Say what to allow or deny, or clear.";
    if (allow.some((k) => deny.includes(k))) return "A permission is either allowed or denied, never both.";
    const now = await overrideNow(ctx.db, channel.id, target);
    if (same(now, { allow: [...allow].sort(), deny: [...deny].sort() }))
      return `#${channel.name} already has that exception: nothing to change.`;
    return {
      input: { channelId: channel.id, channel: channel.name, target, allow, deny },
      words: { channel: channel.name, who: target.name },
    };
  },
  async run(deps, actorId, orgId, input) {
    const channelId = str(input.channelId);
    const target = obj(input.target) as { type: "role" | "person"; id: string; name: string };
    const before = await overrideNow(deps.db, channelId, target);
    const after = { allow: list(input.allow).sort(), deny: list(input.deny).sort() };
    if (same(before, after)) throw new AlreadySoError("That channel already has that exception");
    await setChannelOverride(deps.db, actorId, orgId, channelId, { target, ...after }, deps);
    return {
      target: { type: "channel", id: channelId, title: str(input.channel) },
      words: { channel: str(input.channel), who: target.name },
      before: { target, ...before },
      after: { target, ...after },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    const target = obj(from.target) as { type: "role" | "person"; id: string };
    if (!same(await overrideNow(deps.db, a.targetId, target), { allow: from.allow, deny: from.deny }))
      throw changedSince();
    await setChannelOverride(
      deps.db,
      actorId,
      a.orgId,
      a.targetId,
      { target, allow: list(to.allow), deny: list(to.deny) },
      deps,
    );
    return undefined;
  },
};

// ── Their own status ─────────────────────────────────────────────────────────

/** A person's status in this workspace, as Undo compares and puts it back. */
async function statusNow(db: Database, orgId: string, userId: string) {
  const [row] = await db
    .select({
      availability: organizationMembers.availability,
      text: organizationMembers.statusText,
      emoji: organizationMembers.statusEmoji,
      until: organizationMembers.statusUntil,
    })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
  return {
    availability: row?.availability ?? "auto",
    status: row?.text ? { text: row.text, emoji: row.emoji, until: row.until?.toISOString() ?? null } : null,
  };
}

const setStatusAction: WorkspaceAction = {
  id: "set_my_status",
  does: "Set their own status: away, busy, out of office or back (auto), and what they are doing until when.",
  input: {
    type: "object",
    properties: {
      availability: { enum: [...AVAILABILITIES], description: "auto: back, as their activity says." },
      text: { type: "string", maxLength: 100, description: "What they are doing (empty clears it)." },
      emoji: { type: "string", maxLength: 16 },
      until: { type: "string", maxLength: 40, description: "When it ends, ISO 8601 with its offset." },
    },
    additionalProperties: false,
  },
  mode: "now",
  needs: null,
  self: true,
  async resolve(_ctx, _person, input) {
    if (input.availability === undefined && input.text === undefined) return "Say their availability or status.";
    return { input, words: { what: str(input.text), availability: str(input.availability) } };
  },
  async run(deps, actorId, orgId, input) {
    const before = await statusNow(deps.db, orgId, actorId);
    await setMyStatus(deps, actorId, orgId, {
      ...(input.availability !== undefined ? { availability: input.availability as Availability } : {}),
      ...(input.text !== undefined
        ? {
            status: str(input.text)
              ? { text: str(input.text), emoji: str(input.emoji) || null, until: str(input.until) || null }
              : null,
          }
        : {}),
    });
    const after = await statusNow(deps.db, orgId, actorId);
    return {
      target: { type: "person", id: actorId },
      words: { what: after.status?.text ?? "", availability: after.availability },
      before,
      after,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    if (actorId !== a.targetId) throw new ForbiddenError("Only they change their own status", "action.not_allowed");
    if (!same(await statusNow(deps.db, a.orgId, actorId), from)) throw changedSince();
    // A line whose time ran out meanwhile comes back as no line: the screen takes no `until` in the past either.
    const until = str(obj(to.status).until);
    const status = until && Date.parse(until) <= Date.now() ? null : to.status;
    await setMyStatus(deps, actorId, a.orgId, { ...to, status } as Parameters<typeof setMyStatus>[3]);
    return undefined;
  },
};

const notificationsAction: WorkspaceAction = {
  id: "set_notifications",
  does: "Turn one kind of their notifications in this workspace on or off (the inbox keeps everything).",
  input: {
    type: "object",
    properties: {
      category: {
        enum: [...NOTICE_CATEGORIES],
        description:
          "waiting: approvals and questions for them; waitingEmail: the email about approvals still waiting; replies: agents' answers; mentions: people's mentions and DMs; agentMentions: agents' mentions and DMs; agentCalls: whether agents may ring them, in a call, when something is urgent; threads: threads they follow; tasks; routines: routines and missions; computers; reactions.",
      },
      on: { type: "boolean" },
    },
    required: ["category", "on"],
    additionalProperties: false,
  },
  mode: "now",
  needs: null,
  self: true,
  async resolve(_ctx, _person, input) {
    return { input, words: { category: str(input.category), variant: input.on === true ? "on" : "off" } };
  },
  async run(deps, actorId, orgId, input) {
    const category = str(input.category) as NoticeCategory;
    const on = input.on === true;
    const before = (await noticePrefsView(deps.db, orgId, actorId)).categories.find((c) => c.id === category)?.on;
    if (before === on) throw new AlreadySoError("Their notifications are already like that");
    await setNoticePref(deps.db, orgId, actorId, category, on);
    return {
      target: { type: "person", id: actorId },
      words: { category, variant: on ? "on" : "off" },
      before: { category, on: !on },
      after: { category, on },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    if (actorId !== a.targetId) throw new ForbiddenError("Only they change their notifications", "action.not_allowed");
    const category = str(from.category) as NoticeCategory;
    const now = (await noticePrefsView(deps.db, a.orgId, actorId)).categories.find((c) => c.id === category)?.on;
    if (now !== from.on) throw changedSince();
    await setNoticePref(deps.db, a.orgId, actorId, category, to.on === true);
    return undefined;
  },
};

/** Their own time zone here (null: the workspace's). */
const timezoneNow = async (db: Database, orgId: string, userId: string) =>
  (
    await db
      .select({ timezone: organizationMembers.timezone })
      .from(organizationMembers)
      .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)))
  )[0]?.timezone ?? null;

const timezoneWords = (timezone: string | null): Record<string, string> =>
  timezone ? { timezone } : { timezone: "", variant: "workspace" };

const timezoneAction: WorkspaceAction = {
  id: "set_my_timezone",
  does: "Set their own time zone in this workspace, or follow the workspace's again.",
  input: {
    type: "object",
    properties: {
      timezone: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description: 'IANA, e.g. Europe/Lisbon, or "workspace" to follow the workspace\'s.',
      },
    },
    required: ["timezone"],
    additionalProperties: false,
  },
  mode: "now",
  needs: null,
  self: true,
  async resolve(_ctx, _person, input) {
    const timezone = str(input.timezone);
    return { input: { timezone }, words: timezoneWords(timezone === "workspace" ? null : timezone) };
  },
  async run(deps, actorId, orgId, input) {
    const wanted = str(input.timezone) === "workspace" ? null : str(input.timezone);
    const before = await timezoneNow(deps.db, orgId, actorId);
    if (before === wanted) throw new AlreadySoError("Their time zone already is that");
    await updateMyProfile(deps.db, actorId, orgId, { timezone: wanted });
    await announceMembers(deps.pubsub, orgId);
    return {
      target: { type: "person", id: actorId },
      words: timezoneWords(wanted),
      before: { timezone: before },
      after: { timezone: wanted },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    if (actorId !== a.targetId) throw new ForbiddenError("Only they change their time zone", "action.not_allowed");
    if ((await timezoneNow(deps.db, a.orgId, actorId)) !== (from.timezone ?? null)) throw changedSince();
    await updateMyProfile(deps.db, actorId, a.orgId, { timezone: (to.timezone as string | null) ?? null });
    await announceMembers(deps.pubsub, a.orgId);
    return undefined;
  },
};

// ── Channels ─────────────────────────────────────────────────────────────────

type ChannelRow = typeof channels.$inferSelect;

async function channelRow(db: Database, orgId: string, id: string) {
  const [row] = await db
    .select()
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.id, id)));
  return row ?? null;
}

const CHANNEL_REF = { type: "string", minLength: 1, maxLength: 81, description: "Its name, with or without #." };
const channelTarget = (c: Pick<ChannelRow, "id" | "name">): AgentActionTarget => ({
  type: "channel",
  id: c.id,
  title: c.name,
});
/**
 * With its roles' audience (made public, a private channel forgets them, and Undo gives them back), its responsible
 * agent (ADR 0095) and whether its agents answer in threads (ADR 0214).
 */
const channelSnapshot = (c: ChannelRow) => ({
  name: c.name,
  topic: c.topic,
  visibility: c.visibility,
  audienceRoleIds: [...c.audienceRoleIds],
  leadAgentId: c.leadAgentId,
  replyInThreads: c.replyInThreads,
});

const updateChannelAction: WorkspaceAction = {
  id: "update_channel",
  does: "Rename a channel, change its topic, make it private (invite only) or public, limit a private one to roles, put it in a department (sector), choose the agent responsible for it, or have agents answer there in threads or in the channel.",
  input: {
    type: "object",
    properties: {
      channel: CHANNEL_REF,
      name: { type: "string", minLength: 1, maxLength: 80, description: "Lower-case letters, digits, - or _." },
      topic: { type: "string", maxLength: 500 },
      private: { type: "boolean" },
      responsible: {
        type: "string",
        maxLength: 64,
        description:
          'The @handle of an agent in the channel to make responsible for it: it answers what people say to the room for the team and takes the next step of work that ends there. One per channel. "" for none.',
      },
      reply_in_threads: {
        type: "boolean",
        description:
          "true: agents called in its main timeline answer in the thread under that message; false: in the channel itself. Work already going stays where it is.",
      },
      audience_roles: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 80 },
        maxItems: 20,
        description: "A private channel's roles: their people see it and join it. [] for none.",
      },
      sector: { type: "string", maxLength: 80, description: 'The department it is listed under; "" for none.' },
    },
    required: ["channel"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_channels",
  async resolve(ctx, person, input) {
    const channel = await channelNamed(ctx, person, str(input.channel));
    if (typeof channel === "string") return channel;
    if (
      input.name === undefined &&
      input.topic === undefined &&
      input.private === undefined &&
      input.responsible === undefined &&
      input.reply_in_threads === undefined &&
      input.audience_roles === undefined &&
      input.sector === undefined
    )
      return "Say what changes: its name, topic, whether it is private, its roles, its department, the agent responsible for it or whether agents answer in threads.";
    const { channel: _, responsible, audience_roles, sector, ...rest } = input;
    let more: Input = {};
    if (Array.isArray(audience_roles)) {
      const names = list(audience_roles);
      if (names.some(isEveryoneName))
        return "A private channel is limited to custom roles, never everyone: to open it to everyone, make it public (private: false).";
      const roles = await rolesNamed(ctx, names);
      if (typeof roles === "string") return roles;
      more = { audienceRoleIds: roles.map((r) => r.id) };
      // Limiting it to roles makes it private: the screen does the same.
      if (roles.length > 0 && input.private === false)
        return "Only a private channel is limited to roles: leave private out, or set it true.";
      if (roles.length > 0 && channel.visibility === "public") rest.private = true;
    }
    if (typeof sector === "string") {
      const groups = await ctx.db
        .select({ id: schema.agentGroups.id, name: schema.agentGroups.name })
        .from(schema.agentGroups)
        .where(eq(schema.agentGroups.orgId, ctx.orgId));
      const group = sector.trim() ? oneNamed(groups, sector, "department") : null;
      if (typeof group === "string") return group;
      more = { ...more, groupId: group?.id ?? null };
    }
    let lead: { leadAgentId?: string | null } = {};
    if (typeof responsible === "string") {
      const handle = responsible.trim();
      const agent = handle ? (await agentsByHandle(ctx.db, ctx.orgId, [handle])).rows[0] : null;
      if (handle && !agent) return `No agent ${handle.startsWith("@") ? handle : `@${handle}`} here.`;
      lead = { leadAgentId: agent?.id ?? null };
    }
    return { input: { ...rest, ...lead, ...more, channelId: channel.id }, words: { channel: channel.name } };
  },
  async run(deps, actorId, orgId, input) {
    const row = await channelRow(deps.db, orgId, str(input.channelId));
    if (!row) throw new NotFoundError("Channel not found");
    const sector = input.groupId !== undefined ? { groupId: (input.groupId as string | null) ?? null } : null;
    const before = { ...channelSnapshot(row), ...(sector ? { groupId: row.groupId } : {}) };
    const updated = await updateChannel(
      deps.db,
      actorId,
      orgId,
      row.id,
      {
        ...(str(input.name) ? { name: str(input.name).replace(/^#/, "") } : {}),
        ...(typeof input.topic === "string" ? { topic: input.topic } : {}),
        ...(typeof input.private === "boolean" ? { visibility: input.private ? "private" : "public" } : {}),
        ...(input.leadAgentId !== undefined
          ? { leadAgentId: typeof input.leadAgentId === "string" ? input.leadAgentId : null }
          : {}),
        ...(typeof input.reply_in_threads === "boolean" ? { replyInThreads: input.reply_in_threads } : {}),
        ...(Array.isArray(input.audienceRoleIds) ? { audienceRoleIds: list(input.audienceRoleIds) } : {}),
      },
      deps,
    );
    if (sector && sector.groupId !== row.groupId) await placeChannel(deps.db, actorId, orgId, row.id, sector, deps);
    const after = { ...channelSnapshot(updated), ...(sector ?? {}) };
    if (same(before, after)) throw new AlreadySoError(`#${row.name} already is like that`);
    return { target: channelTarget(updated), words: { channel: updated.name }, before, after };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    const row = await channelRow(deps.db, a.orgId, a.targetId);
    if (!row || row.archivedAt) throw new NotFoundError("The channel is gone", "action.target_gone");
    // Its department only when the change moved it (`groupId` on the receipt).
    const moved = "groupId" in from;
    if (!same({ ...channelSnapshot(row), ...(moved ? { groupId: row.groupId } : {}) }, from)) throw changedSince();
    const access = same([from.visibility, from.audienceRoleIds], [to.visibility, to.audienceRoleIds])
      ? {}
      : { visibility: to.visibility as "public" | "private", audienceRoleIds: list(to.audienceRoleIds) };
    // Only when it changed: saving a lead checks it is still in the channel, and an archived one is kept, not saved.
    const lead = same(from.leadAgentId, to.leadAgentId) ? {} : { leadAgentId: str(to.leadAgentId) || null };
    const threads = from.replyInThreads === to.replyInThreads ? {} : { replyInThreads: to.replyInThreads === true };
    await updateChannel(
      deps.db,
      actorId,
      a.orgId,
      row.id,
      { name: str(to.name), topic: String(to.topic ?? ""), ...access, ...lead, ...threads },
      deps,
    );
    if (moved && from.groupId !== to.groupId)
      await placeChannel(deps.db, actorId, a.orgId, row.id, { groupId: (to.groupId as string | null) ?? null }, deps);
    return undefined;
  },
};

/** Whether `person` sees this channel as `listChannels` would: public, theirs, through a role of theirs, or an admin. */
async function seesChannel(
  db: Database,
  orgId: string,
  person: string,
  c: { id: string; visibility: string; audienceRoleIds: string[] },
) {
  if (c.visibility === "public" || can(await getMembership(db, person, orgId), "administrator")) return true;
  const roles = await memberRoleIds(db, orgId, person);
  if (c.audienceRoleIds.some((id) => roles.includes(id))) return true;
  const [seat] = await db
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .where(and(eq(channelMembers.channelId, c.id), eq(channelMembers.userId, person)))
    .limit(1);
  return Boolean(seat);
}

/** Archives or brings back, the other one undoing it. */
async function setArchived(deps: ActionDeps, actorId: string, orgId: string, id: string, archived: boolean) {
  if (archived) await archiveChannel(deps.db, actorId, orgId, id, deps);
  else await unarchiveChannel(deps.db, actorId, orgId, id, deps);
}

const archiveChannelAction: WorkspaceAction = {
  id: "archive_channel",
  does: "Archive a channel (it leaves everyone's list; its messages stay) or bring an archived one back.",
  input: {
    type: "object",
    properties: { channel: CHANNEL_REF, back: { type: "boolean", description: "True: bring it back." } },
    required: ["channel"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_channels",
  async resolve(ctx, person, input) {
    const name = typedChannelName(str(input.channel));
    if (input.back === true) {
      const [row] = await ctx.db
        .select({
          id: channels.id,
          name: channels.name,
          visibility: channels.visibility,
          audienceRoleIds: channels.audienceRoleIds,
        })
        .from(channels)
        .where(
          and(
            eq(channels.orgId, ctx.orgId),
            eq(channels.kind, "channel"),
            channelNameIs(name),
            isNotNull(channels.archivedAt),
            isNull(channels.deletedAt),
          ),
        );
      // Only one they could see in the list (`listChannels`' rule): a private one they're not in stays unnamed.
      if (!row || !(await seesChannel(ctx.db, ctx.orgId, person, row))) return `No archived channel #${name}.`;
      return { input: { channelId: row.id, back: true }, words: { channel: row.name, variant: "back" } };
    }
    const channel = await channelNamed(ctx, person, name);
    if (typeof channel === "string") return channel;
    const words: Record<string, string> = { channel: channel.name };
    return { input: { channelId: channel.id, back: false }, words };
  },
  async run(deps, actorId, orgId, input) {
    const row = await channelRow(deps.db, orgId, str(input.channelId));
    if (!row) throw new NotFoundError("Channel not found");
    const archive = input.back !== true;
    await setArchived(deps, actorId, orgId, row.id, archive);
    return {
      target: channelTarget(row),
      words: { channel: row.name, ...(archive ? {} : { variant: "back" }) },
      after: { archived: archive },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const archived = obj(a.after).archived === true;
    const row = await channelRow(deps.db, a.orgId, a.targetId);
    if (!row || row.deletedAt) throw new NotFoundError("The channel is gone", "action.target_gone");
    const wanted = direction === "undo" ? !archived : archived;
    if (Boolean(row.archivedAt) === wanted) throw changedSince();
    await setArchived(deps, actorId, a.orgId, row.id, wanted);
    return undefined;
  },
};

const channelPeopleAction: WorkspaceAction = {
  id: "channel_people",
  does: "Add people to a channel, or take someone out of it.",
  input: {
    type: "object",
    properties: {
      channel: CHANNEL_REF,
      add: { type: "array", items: { type: "string", minLength: 1, maxLength: 200 }, maxItems: 20 },
      remove: { type: "array", items: { type: "string", minLength: 1, maxLength: 200 }, maxItems: 20 },
    },
    required: ["channel"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_channels",
  async resolve(ctx, person, input) {
    const channel = await channelNamed(ctx, person, str(input.channel));
    if (typeof channel === "string") return channel;
    const pick = async (names: string[]) => {
      const out: { userId: string; name: string }[] = [];
      for (const n of names) {
        const who = await personNamed(ctx, n);
        if (typeof who === "string") return who;
        out.push({ userId: who.userId, name: who.name });
      }
      return out;
    };
    const add = await pick(list(input.add));
    if (typeof add === "string") return add;
    const take = await pick(list(input.remove));
    if (typeof take === "string") return take;
    if (add.length + take.length === 0) return "Say who joins or leaves it.";
    return {
      input: { channelId: channel.id, channel: channel.name, add, remove: take },
      words: { channel: channel.name, change: peopleChange(add, take) },
    };
  },
  async run(deps, actorId, orgId, input) {
    const channelId = str(input.channelId);
    const seated = new Set(
      (
        await deps.db
          .select({ userId: channelMembers.userId })
          .from(channelMembers)
          .where(and(eq(channelMembers.channelId, channelId), isNotNull(channelMembers.userId)))
      ).map((r) => r.userId),
    );
    const people = (v: unknown) => (Array.isArray(v) ? (v as { userId: string; name: string }[]) : []);
    const add = people(input.add).filter((p) => !seated.has(p.userId));
    const take = people(input.remove).filter((p) => seated.has(p.userId));
    if (add.length + take.length === 0) throw new AlreadySoError(`#${str(input.channel)} already has them like that`);
    for (const p of add) await addChannelMember(deps.db, actorId, orgId, channelId, { userId: p.userId }, deps);
    for (const p of take) await removeChannelMember(deps.db, actorId, orgId, channelId, { userId: p.userId }, deps);
    return {
      target: { type: "channel", id: channelId, title: str(input.channel) },
      words: { channel: str(input.channel), change: peopleChange(add, take) },
      after: { added: add.map((p) => p.userId), removed: take.map((p) => p.userId) },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const { added, removed } = obj(a.after) as { added?: string[]; removed?: string[] };
    const [put, out] = direction === "undo" ? [removed ?? [], added ?? []] : [added ?? [], removed ?? []];
    const seated = new Set(
      (
        await deps.db
          .select({ userId: channelMembers.userId })
          .from(channelMembers)
          .where(and(eq(channelMembers.channelId, a.targetId), isNotNull(channelMembers.userId)))
      ).map((r) => r.userId),
    );
    if (put.some((id) => seated.has(id)) || out.some((id) => !seated.has(id))) throw changedSince();
    for (const userId of out) await removeChannelMember(deps.db, actorId, a.orgId, a.targetId, { userId }, deps);
    for (const userId of put) await addChannelMember(deps.db, actorId, a.orgId, a.targetId, { userId }, deps);
    return undefined;
  },
};

/** "+ Nina, − Caio": the same in every language. */
const peopleChange = (add: { name: string }[], take: { name: string }[]) =>
  [...add.map((p) => `+ ${p.name}`), ...take.map((p) => `− ${p.name}`)].join(", ");

const deleteChannelAction: WorkspaceAction = {
  id: "delete_channel",
  does: "Delete a channel for good, its messages and files with it (archive_channel keeps them).",
  input: { type: "object", properties: { channel: CHANNEL_REF }, required: ["channel"], additionalProperties: false },
  mode: "card",
  needs: "manage_channels",
  async resolve(ctx, person, input) {
    const channel = await channelNamed(ctx, person, str(input.channel));
    if (typeof channel === "string") return channel;
    return { input: { channelId: channel.id }, words: { channel: channel.name } };
  },
  async run(deps, actorId, orgId, input) {
    const row = await channelRow(deps.db, orgId, str(input.channelId));
    if (!row) throw new NotFoundError("Channel not found");
    if (!deps.pubsub) throw new Error("Deleting a channel needs the server's events");
    // Its card is the confirmation the screen asks for by the typed name.
    await deleteChannel(
      { db: deps.db, pubsub: deps.pubsub, hub: deps.hub ?? null, mail: deps.mail ?? null },
      actorId,
      orgId,
      row.id,
      row.name,
    );
    return { target: channelTarget(row), words: { channel: row.name }, final: true };
  },
};

// ── People ───────────────────────────────────────────────────────────────────

/** A pending invitation to `email` (any case), or 404. */
async function pendingInvitation(db: Database, orgId: string, email: string) {
  const [row] = await db
    .select({ id: organizationInvitations.id, email: organizationInvitations.email })
    .from(organizationInvitations)
    .where(
      and(
        eq(organizationInvitations.orgId, orgId),
        sql`lower(${organizationInvitations.email}) = ${email.toLowerCase()}`,
        isNull(organizationInvitations.acceptedAt),
      ),
    );
  if (!row) throw new NotFoundError(`No pending invitation for ${email}`);
  return row;
}

const revokeInvitationAction: WorkspaceAction = {
  id: "revoke_invitation",
  does: "Cancel a pending invitation to the workspace: its link stops working.",
  input: {
    type: "object",
    properties: { email: { type: "string", minLength: 3, maxLength: 254 } },
    required: ["email"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "invite_people",
  // Looked up when it runs, as whoever may invite: someone who can't learns nothing of who was invited.
  async resolve(_ctx, _person, input) {
    const email = str(input.email).toLowerCase();
    return { input: { email }, words: { email } };
  },
  async run(deps, actorId, orgId, input) {
    await requirePermission(deps.db, actorId, orgId, "invite_people");
    const row = await pendingInvitation(deps.db, orgId, str(input.email));
    await revokeInvitation(deps.db, actorId, orgId, row.id);
    return { target: { type: "person", id: row.id, title: row.email }, words: { email: row.email }, final: true };
  },
};

/** The roles a pending invitation gives (ids), as Undo compares and puts them back. */
const invitationRoles = async (db: Database, id: string) =>
  (
    await db
      .select({ roleIds: organizationInvitations.roleIds })
      .from(organizationInvitations)
      .where(eq(organizationInvitations.id, id))
  )[0]?.roleIds ?? [];

const invitationRolesAction: WorkspaceAction = {
  id: "set_invitation_roles",
  does: "Change the roles a pending invitation gives: the same link, nothing is sent.",
  input: {
    type: "object",
    properties: {
      email: { type: "string", minLength: 3, maxLength: 254 },
      add_roles: { type: "array", items: { type: "string", minLength: 1, maxLength: 80 }, maxItems: 20 },
      remove_roles: { type: "array", items: { type: "string", minLength: 1, maxLength: 80 }, maxItems: 20 },
    },
    required: ["email"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "invite_people",
  async resolve(ctx, _person, input) {
    const roles = await givenRoles(ctx, input);
    if (typeof roles === "string") return roles;
    const email = str(input.email).toLowerCase();
    return {
      input: { email, add: roles.add.map((r) => r.id), remove: roles.take.map((r) => r.id) },
      words: { email, change: roleChange(roles.add, roles.take) },
    };
  },
  async run(deps, actorId, orgId, input) {
    await requirePermission(deps.db, actorId, orgId, "invite_people");
    const row = await pendingInvitation(deps.db, orgId, str(input.email));
    const add = list(input.add);
    const take = list(input.remove);
    const before = await invitationRoles(deps.db, row.id);
    const next = [...new Set([...before, ...add])].filter((id) => !take.includes(id));
    if (sameSet(before, next)) throw new AlreadySoError(`The invitation of ${row.email} already gives those roles`);
    await updateInvitation(deps.db, actorId, orgId, row.id, { roleIds: next });
    const names = await roleNames(deps.db, orgId, [...add, ...take]);
    const pick = (ids: string[]) => ids.map((id) => ({ name: names.get(id) ?? "" }));
    return {
      target: { type: "person", id: row.id, title: row.email },
      words: { email: row.email, change: roleChange(pick(add), pick(take)) },
      before: { roleIds: before },
      after: { roleIds: next },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    if (!sameSet(await invitationRoles(deps.db, a.targetId), list(from.roleIds))) throw changedSince();
    await updateInvitation(deps.db, actorId, a.orgId, a.targetId, { roleIds: list(to.roleIds) });
    return undefined;
  },
};

const resendInvitationAction: WorkspaceAction = {
  id: "resend_invitation",
  does: "Send a pending invitation again, with 7 more days to accept it.",
  input: revokeInvitationAction.input,
  mode: "now",
  needs: "invite_people",
  resolve: revokeInvitationAction.resolve,
  async run(deps, actorId, orgId, input) {
    if (!deps.server) throw new Error("Sending an invitation needs the server's address");
    await requirePermission(deps.db, actorId, orgId, "invite_people");
    const row = await pendingInvitation(deps.db, orgId, str(input.email));
    const { invitation, token, unsuppress } = await resendInvitation(
      deps.db,
      actorId,
      orgId,
      row.id,
      new Date(),
      deps.server.secret,
    );
    await queueInvitationEmail(deps.db, {
      orgId,
      invitationId: invitation.id,
      email: invitation.email,
      role: invitation.role,
      url: `${deps.server.publicUrl.replace(/\/$/, "")}/invite/${token}`,
      inviterId: actorId,
      ...(deps.server.secret ? { secret: deps.server.secret } : {}),
      unsuppress,
    });
    return {
      target: { type: "person", id: invitation.id, title: invitation.email },
      words: { email: invitation.email },
      final: true,
    };
  },
};

const joinRequestAction: WorkspaceAction = {
  id: "decide_join_request",
  does: "Let in someone who asked to join the workspace (with roles), or turn them down with a reason they read.",
  input: {
    type: "object",
    properties: {
      email: { type: "string", minLength: 3, maxLength: 254 },
      approve: { type: "boolean" },
      roles: { type: "array", items: { type: "string", minLength: 1, maxLength: 80 }, maxItems: 20 },
      reason: { type: "string", maxLength: 500, description: "When turning down: what they read in the email." },
    },
    required: ["email", "approve"],
    additionalProperties: false,
  },
  // Someone gets in, or is told no by email: a card the person confirms.
  mode: "card",
  needs: "invite_people",
  async resolve(ctx, _person, input) {
    const email = str(input.email).toLowerCase();
    const roles: { id: string; name: string }[] = [];
    for (const n of list(input.roles)) {
      const role = await roleNamed(ctx, n);
      if (typeof role === "string") return role;
      roles.push(role);
    }
    const approve = input.approve === true;
    return {
      input: {
        email,
        approve,
        roleIds: roles.map((r) => r.id),
        roleNames: roles.map((r) => r.name),
        reason: str(input.reason),
      },
      words: { email, variant: approve ? "approve" : "deny" },
    };
  },
  async run(deps, actorId, orgId, input) {
    // Looked up when it runs, as whoever may invite: someone who can't learns nothing of who asked.
    await requirePermission(deps.db, actorId, orgId, "invite_people");
    const [row] = await deps.db
      .select({ id: organizationJoinRequests.id })
      .from(organizationJoinRequests)
      .where(
        and(
          eq(organizationJoinRequests.orgId, orgId),
          sql`lower(${organizationJoinRequests.email}) = ${str(input.email)}`,
          eq(organizationJoinRequests.status, "pending"),
        ),
      );
    if (!row) throw new NotFoundError(`No request to join from ${str(input.email)}`);
    const id = row.id;
    if (input.approve === true) {
      if (!deps.server) throw new Error("Letting someone in needs the server's address");
      await approveJoinRequest(
        { db: deps.db, pubsub: deps.pubsub, ...(deps.server.secret ? { secret: deps.server.secret } : {}) },
        deps.server.publicUrl,
        actorId,
        orgId,
        id,
        list(input.roleIds),
      );
    } else await denyJoinRequest({ db: deps.db, pubsub: deps.pubsub }, actorId, orgId, id, str(input.reason) || null);
    return {
      target: { type: "person", id, title: str(input.email) },
      words: { email: str(input.email), variant: input.approve === true ? "approve" : "deny" },
      final: true,
    };
  },
};

/** Which of `emails` (lowercase) already belong to a member, and which hold an invitation still open. */
async function knownAddresses(db: Database, orgId: string, emails: string[]) {
  const [members, invited] = await Promise.all([
    db
      .select({ email: sql<string>`lower(${users.email})` })
      .from(organizationMembers)
      .innerJoin(users, eq(users.id, organizationMembers.userId))
      .where(and(eq(organizationMembers.orgId, orgId), inArray(sql`lower(${users.email})`, emails))),
    db
      .select({ email: sql<string>`lower(${organizationInvitations.email})` })
      .from(organizationInvitations)
      .where(
        and(
          eq(organizationInvitations.orgId, orgId),
          inArray(sql`lower(${organizationInvitations.email})`, emails),
          isNull(organizationInvitations.acceptedAt),
          gt(organizationInvitations.expiresAt, new Date()),
        ),
      ),
  ]);
  return { members: members.map((r) => r.email), invited: invited.map((r) => r.email) };
}

const invitePeopleAction: WorkspaceAction = {
  id: INVITE_ACTION,
  does: "Invite people to the workspace by email, each with the roles named (none: plain members). Always a card that lists every address and role: nobody is invited until someone who may invite sends it from there. On an outside chat, where no card shows, offer_invites sends them at once when the person asked in their own words.",
  input: {
    type: "object",
    properties: {
      emails: {
        type: "array",
        items: { type: "string", minLength: 3, maxLength: 254 },
        minItems: 1,
        maxItems: MAX_INVITES_PER_CARD,
      },
      roles: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 80 },
        maxItems: 20,
        description: "Role names every address gets, only when the person named them.",
      },
    },
    required: ["emails"],
    additionalProperties: false,
  },
  // Invitations go out by email and people get in: always a card someone reads and sends. An outside chat's turn,
  // where no card shows, sends them at once on the person's own words instead (`offer_invites`, with Undo).
  mode: "card",
  needs: "invite_people",
  mustBeRead: true,
  async resolve(ctx, person, input) {
    const emails = [...new Set(list(input.emails).map((e) => e.toLowerCase()))];
    // Brackets too: `inviteMany` refuses them, and an address it would leave out never reaches a card.
    const bad = emails.filter((e) => !isEmailAddress(e) || /[[\]]/.test(e));
    if (bad.length > 0) return `Not an email address: ${bad.join(", ")}.`;
    const roles = new Map<string, string>();
    for (const n of list(input.roles)) {
      const role = await roleNamed(ctx, n);
      if (typeof role === "string") return role;
      // Everyone gets the base role anyway.
      if (role.kind === "custom") roles.set(role.id, role.name);
    }
    // Told only to who may invite: anyone else learns nothing of who is here or was invited.
    if (can(await getMembership(ctx.db, person, ctx.orgId), "invite_people")) {
      const known = await knownAddresses(ctx.db, ctx.orgId, emails);
      const said = [
        known.members.length ? `already in the workspace: ${known.members.join(", ")}` : "",
        known.invited.length ? `already invited (resend_invitation sends it again): ${known.invited.join(", ")}` : "",
      ].filter(Boolean);
      if (said.length > 0) return `Nothing was posted. ${said.join("; ")}. Leave them out and tell the person.`;
    }
    return {
      input: { emails, roleIds: [...roles.keys()], roleNames: [...roles.values()] },
      words: { emails: emails.join(", "), roles: [...roles.values()].join(", ") },
    };
  },
  async run(deps, actorId, orgId, input) {
    if (!deps.server) throw new Error("Sending an invitation needs the server's address");
    const { publicUrl, secret } = deps.server;
    // The card is what was read: a role renamed or deleted since is not the role it names.
    const roleIds = list(input.roleIds);
    const names = await roleNames(deps.db, orgId, roleIds);
    const kept = roleIds.filter((id) => names.has(id));
    const now = kept.map((id) => names.get(id) ?? "");
    if (now.join("\n") !== list(input.roleNames).join("\n"))
      throw new CardChangedError({ ...input, roleIds: kept, roleNames: now }, { roles: now.join(", ") });
    const results = await inviteMany(deps.db, actorId, orgId, {
      emails: list(input.emails),
      roleIds,
      ...(secret ? { secret } : {}),
    });
    const left = (status: (typeof results)[number]["status"]) =>
      results
        .filter((r) => r.status === status)
        .map((r) => r.email)
        .join(", ");
    const invited = results.flatMap((r) => (r.status === "invited" ? [r] : []));
    const [first] = invited;
    if (!first && left("invalid_email"))
      throw new ValidationError(
        `Not an email address: ${left("invalid_email")}. Dismiss this card and ask again with the right one.`,
        "invalid_email",
      );
    if (!first)
      throw new ConflictError(
        "Everyone on this card is already in the workspace or already invited. Dismiss it, or resend an invitation in People.",
        "action_card.nobody_new",
      );
    for (const r of invited) {
      await queueInvitationEmail(deps.db, {
        orgId,
        invitationId: r.invitationId,
        email: r.email,
        role: "member",
        url: `${publicUrl.replace(/\/$/, "")}/invite/${r.token}`,
        inviterId: actorId,
        ...(secret ? { secret } : {}),
      });
    }
    return {
      target: { type: "person", id: first.invitationId, title: first.email },
      // Each address's outcome: who was invited, and who was left out and why.
      words: {
        invited: left("invited"),
        already_member: left("already_member"),
        invalid_email: left("invalid_email"),
      },
      // Open invitations are for who may invite: the conversation's other readers never learn an address holds one.
      own: { already_invited: left("already_invited") },
      after: { invitationIds: invited.map((r) => r.invitationId) },
      // Sent from its card, it stays sent. Made at once on an outside chat (`actNow` with `undo`), Undo cancels them.
      final: true,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    // The emails went out: Undo cancels the links, and inviting again is a new invitation, never a Redo.
    if (direction === "redo") throw new ConflictError("Invite them again instead", "action.not_undoable");
    const ids = list(obj(a.after).invitationIds);
    const open = ids.length
      ? await deps.db
          .select({ id: organizationInvitations.id })
          .from(organizationInvitations)
          .where(
            and(
              eq(organizationInvitations.orgId, a.orgId),
              inArray(organizationInvitations.id, ids),
              isNull(organizationInvitations.acceptedAt),
            ),
          )
      : [];
    if (open.length === 0) throw changedSince();
    for (const row of open) await revokeInvitation(deps.db, actorId, a.orgId, row.id);
    return undefined;
  },
};

// ── AI keys ──────────────────────────────────────────────────────────────────

const providerName = (provider: string) => (isKnownProvider(provider) ? PROVIDERS[provider].label : provider);

const removeAiKeyAction: WorkspaceAction = {
  id: "remove_ai_key",
  does: "Remove one of the workspace's API keys for good, when no agent thinks with it. A plan's sign-in (Claude, ChatGPT) is not an API key: offer_open_page ai_accounts.",
  input: {
    type: "object",
    properties: {
      key: {
        type: "string",
        minLength: 1,
        maxLength: 120,
        description: "Its label, or its provider when the workspace has one key of it.",
      },
    },
    required: ["key"],
    additionalProperties: false,
  },
  // The sealed key is gone for good: always a card someone reads and confirms.
  mode: "card",
  needs: "manage_credentials",
  mustBeRead: true,
  async resolve(ctx, person, input) {
    // A key's name is for who manages keys: nobody else gets a card that names one.
    if (!can(await getMembership(ctx.db, person, ctx.orgId), "manage_credentials"))
      return `Nothing was posted: their roles don't let them manage AI keys. Tell them someone who may removes it in ${place("ai")}.`;
    const [here] = await ctx.db
      .select({ dmKey: channels.dmKey })
      .from(channels)
      .where(and(eq(channels.orgId, ctx.orgId), eq(channels.id, ctx.channelId)));
    if (here?.dmKey !== personAgentDmKey(person, ctx.agentId))
      return "Nothing was posted: a key's name stays out of conversations others read. Ask them to write to you directly, and offer it there.";
    const keys = await listCredentials(ctx.db, person, ctx.orgId);
    const say = (k: (typeof keys)[number]) => `${k.label} (${providerName(k.provider)})`;
    const wanted = str(input.key).toLowerCase();
    const named = keys.filter((k) => k.label.toLowerCase() === wanted);
    const hits = named.length
      ? named
      : keys.filter((k) => k.provider === wanted || providerName(k.provider).toLowerCase() === wanted);
    const [key] = hits;
    if (!key)
      return `No API key "${str(input.key)}". ${
        keys.length ? `Keys here: ${keys.map(say).join(", ")}.` : "The workspace has no API key."
      } A plan's sign-in is not an API key: offer_open_page ai_accounts.`;
    if (hits.length > 1) return `Several keys match "${str(input.key)}": ${hits.map(say).join(", ")}. Ask which one.`;
    if (key.usedBy?.length)
      return `Nothing was posted: ${key.usedBy.map((a) => a.name).join(", ")} still think${key.usedBy.length > 1 ? "" : "s"} with ${say(key)}. They move to another key or AI first (propose_settings_change), then it can be removed.`;
    if (key.isDefault)
      return `Nothing was posted: ${say(key)} is the workspace's default key. They make another key the default first (offer_open_page ai_accounts).`;
    return {
      input: { credentialId: key.id, name: key.label },
      words: { name: key.label, provider: providerName(key.provider) },
    };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.credentialId);
    const key = (await listCredentials(deps.db, actorId, orgId)).find((k) => k.id === id);
    if (!key) throw new NotFoundError("That key is gone already", "action.target_gone");
    // The card is what was read: a key replaced and renamed since is not the key it names.
    if (key.label !== str(input.name)) throw new CardChangedError({ ...input, name: key.label }, { name: key.label });
    // Agents that came to think with it since the card was posted: the same refusal as its screen's.
    if (key.usedBy?.length)
      throw new ConflictError(
        `In use by ${key.usedBy.map((a) => a.name).join(", ")}. Point them at another key first.`,
        "credential.in_use",
        { agents: key.usedBy.map((a) => a.name).join(", ") },
      );
    await deleteCredential(deps.db, actorId, orgId, id);
    return {
      target: { type: "workspace", id: orgId, title: key.label },
      words: { name: key.label, provider: providerName(key.provider) },
      final: true,
    };
  },
};

// ── Work ─────────────────────────────────────────────────────────────────────

const LIVE = ["queued", "running", "waiting_approval", "waiting_input"] as const;

/** An agent by handle, never the right hand itself (stopping it would stop this very turn). */
async function workerNamed(ctx: ToolContext, handle: string) {
  const found = await agentsByHandle(ctx.db, ctx.orgId, [handle]);
  const agent = found.rows[0];
  if (!agent) return `No agent ${handle.startsWith("@") ? handle : `@${handle}`} here.`;
  if (agent.id === ctx.agentId) return "That is you: say so, and stop nothing.";
  return agent;
}

const stopWorkAction: WorkspaceAction = {
  id: "stop_work",
  does: "Stop what an agent is doing now (its runs going, waiting or queued), and say why so it learns.",
  input: {
    type: "object",
    properties: { agent: agentRef, reason: { type: "string", maxLength: 500 } },
    required: ["agent"],
    additionalProperties: false,
  },
  mode: "now",
  needs: null,
  async resolve(ctx, _person, input) {
    const agent = await workerNamed(ctx, str(input.agent));
    if (typeof agent === "string") return agent;
    return {
      input: { agentId: agent.id, name: agent.name, reason: str(input.reason) },
      words: { agent: agent.name },
    };
  },
  async run(deps, actorId, orgId, input) {
    const runs = await deps.db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, orgId),
          eq(agentRuns.agentId, str(input.agentId)),
          inArray(agentRuns.status, [...LIVE]),
        ),
      );
    if (runs.length === 0) throw new ConflictError(`${str(input.name)} isn't doing anything now`);
    let stopped = 0;
    let refused: unknown = null;
    for (const r of runs) {
      try {
        await cancelRun(deps, actorId, orgId, r.id, {
          ...(str(input.reason) ? { reason: str(input.reason) } : {}),
          ...(deps.byAgentId ? { byAgentId: deps.byAgentId } : {}),
        });
        stopped++;
      } catch (error) {
        if (!(error instanceof ForbiddenError)) throw error;
        refused = error;
      }
    }
    if (stopped === 0) throw refused;
    return {
      target: { type: "agent", id: str(input.agentId), title: str(input.name) },
      words: { agent: str(input.name) },
      final: true,
    };
  },
};

const continueWorkAction: WorkspaceAction = {
  id: "continue_work",
  does: "Let an agent go on with work it stopped: stopped by a person, cut off by its AI, or waiting for its plan's limit (it asks the plan again now).",
  input: { type: "object", properties: { agent: agentRef }, required: ["agent"], additionalProperties: false },
  mode: "now",
  needs: null,
  async resolve(ctx, _person, input) {
    const agent = await workerNamed(ctx, str(input.agent));
    if (typeof agent === "string") return agent;
    return { input: { agentId: agent.id, name: agent.name }, words: { agent: agent.name } };
  },
  async run(deps, actorId, orgId, input) {
    const resumed = {
      target: { type: "agent", id: str(input.agentId), title: str(input.name) },
      words: { agent: str(input.name) },
      final: true,
    } as const;
    let refused: unknown = null;
    try {
      if ((await resumePlanWaits(deps, actorId, orgId, str(input.agentId))) > 0) return resumed;
    } catch (error) {
      if (!(error instanceof ForbiddenError)) throw error;
      refused = error;
    }
    // Its newest stopped run in a conversation the person reads: an ordinary answer since is no reason to give up.
    const ended = await deps.db
      .select({ id: agentRuns.id, channelId: agentRuns.channelId })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, orgId),
          eq(agentRuns.agentId, str(input.agentId)),
          inArray(agentRuns.status, ["canceled", "done", "failed"]),
        ),
      )
      .orderBy(desc(agentRuns.updatedAt))
      .limit(20);
    for (const r of ended) {
      // Someone else's conversation isn't theirs to wake, nor to learn of.
      if (!(await requireChannelAccess(deps.db, actorId, orgId, r.channelId).catch(() => null))) continue;
      try {
        await continueRun(deps, actorId, orgId, r.id);
        return resumed;
      } catch (error) {
        if (error instanceof ForbiddenError) refused ??= error;
        else if (!(error instanceof ConflictError && error.code === "run.not_continuable")) throw error;
      }
    }
    throw refused ?? new ConflictError(`${str(input.name)} has nothing stopped to go on with`);
  },
};

// ── The workspace ────────────────────────────────────────────────────────────

const WORKSPACE_FIELDS = ["name", "timezone", "defaultAgentBudgetNanoUsd", "teamWatch", "welcomePeople"] as const;

/** The right hand's workspace switches as `update_workspace` takes them, each offered once its feature is built. */
const WORKSPACE_SWITCHES = {
  teamWatch: { input: "team_watch", does: "whether Lodi watches for what stops the team and tells who can fix it" },
  welcomePeople: { input: "welcome_people", does: "whether Lodi greets each person who joins" },
} as const;
const workspaceSwitches = () =>
  liveLodiSwitches().flatMap((s) => (s in WORKSPACE_SWITCHES ? [s as keyof typeof WORKSPACE_SWITCHES] : []));
const NANO_PER_USD = 1_000_000_000;

const updateWorkspaceAction: WorkspaceAction = {
  id: "update_workspace",
  get does() {
    const switches = workspaceSwitches().map((s) => `, ${WORKSPACE_SWITCHES[s].does}`);
    return `Change the workspace's name, time zone or the monthly budget of agents without their own${switches.join("")}.`;
  },
  get input(): JsonSchema {
    return {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1, maxLength: 80 },
        timezone: { type: "string", minLength: 1, maxLength: 64, description: "IANA, e.g. America/Sao_Paulo." },
        default_budget_usd: { type: "number", minimum: 0.01, maximum: 100_000 },
        ...Object.fromEntries(workspaceSwitches().map((s) => [WORKSPACE_SWITCHES[s].input, { type: "boolean" }])),
      },
      additionalProperties: false,
    };
  },
  mode: "now",
  needs: "configure",
  async resolve(ctx, _person, input) {
    if (Object.keys(input).length === 0) return "Say what changes.";
    const [org] = await ctx.db
      .select({ name: schema.organizations.name })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, ctx.orgId));
    return { input, words: { name: org?.name ?? "" } };
  },
  async run(deps, actorId, orgId, input) {
    const now = await getOrgSettings(deps.db, actorId, orgId);
    const patch: Record<string, unknown> = {
      ...(str(input.name) ? { name: str(input.name) } : {}),
      ...(str(input.timezone) ? { timezone: str(input.timezone) } : {}),
      ...(typeof input.default_budget_usd === "number"
        ? { defaultAgentBudgetNanoUsd: Math.round(input.default_budget_usd * NANO_PER_USD) }
        : {}),
      ...Object.fromEntries(
        workspaceSwitches().flatMap((s) => {
          const on = input[WORKSPACE_SWITCHES[s].input];
          return typeof on === "boolean" ? [[s, on]] : [];
        }),
      ),
    };
    const fields = WORKSPACE_FIELDS.filter((f) => f in patch);
    const updated = await updateOrgSettings(deps.db, actorId, orgId, patch);
    const pick = (o: Record<string, unknown>) => Object.fromEntries(fields.map((f) => [f, o[f]]));
    const before = pick(now as unknown as Record<string, unknown>);
    const after = pick(updated as unknown as Record<string, unknown>);
    if (same(before, after)) throw new AlreadySoError("The workspace already is like that");
    return {
      target: { type: "workspace", id: orgId, title: updated.name },
      words: { name: updated.name },
      before,
      after,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    const now = (await getOrgSettings(deps.db, actorId, a.orgId)) as unknown as Record<string, unknown>;
    if (!same(Object.fromEntries(Object.keys(from).map((f) => [f, now[f]])), from)) throw changedSince();
    await updateOrgSettings(deps.db, actorId, a.orgId, to);
    return undefined;
  },
};

const actionCheckAction: WorkspaceAction = {
  id: "set_action_check",
  does: "Turn the action check on or off: agents look at what the team already did before an outside action.",
  input: { type: "object", properties: { on: { type: "boolean" } }, required: ["on"], additionalProperties: false },
  mode: "now",
  standing: true,
  needs: "configure",
  async resolve(_ctx, _person, input) {
    return { input, words: { variant: input.on === true ? "on" : "off" } };
  },
  async run(deps, actorId, orgId, input) {
    const now = await getOrgSettings(deps.db, actorId, orgId);
    if (now.actionCheck === (input.on === true)) throw new AlreadySoError("It already is like that");
    await updateOrgSettings(deps.db, actorId, orgId, { actionCheck: input.on === true });
    return {
      target: { type: "workspace", id: orgId, title: now.name },
      words: { variant: input.on === true ? "on" : "off" },
      before: { actionCheck: now.actionCheck },
      after: { actionCheck: input.on === true },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    if ((await getOrgSettings(deps.db, actorId, a.orgId)).actionCheck !== from.actionCheck) throw changedSince();
    await updateOrgSettings(deps.db, actorId, a.orgId, { actionCheck: to.actionCheck === true });
    return undefined;
  },
};

// ── Computers ────────────────────────────────────────────────────────────────

type HelpUse = "first" | "help" | "off";
const HELP_USES: readonly HelpUse[] = ["first", "help", "off"];
const helpUseOf = (m: { spillOwn: boolean; spillFirst: boolean }): HelpUse =>
  m.spillFirst ? "first" : m.spillOwn ? "help" : "off";
const helpSpill = (use: HelpUse) => ({ own: use !== "off", first: use === "first" });
/** Its sentence: `set_computer_help` (help), `_first` or `_off`. */
const helpWords = (computer: string, use: HelpUse): Record<string, string> =>
  use === "help" ? { computer } : { computer, variant: use };

/** The computers this person connected that can help their agents: never the workspace's own, nor a server install. */
async function ownHelpComputers(db: Database, orgId: string, person: string) {
  const rows = await db
    .select({
      id: schema.machines.id,
      name: schema.machines.name,
      spillOwn: schema.machines.spillOwn,
      spillFirst: schema.machines.spillFirst,
      mode: sql<string | null>`${schema.machines.executors}->>'mode'`,
    })
    .from(schema.machines)
    .where(
      and(
        eq(schema.machines.orgId, orgId),
        eq(schema.machines.pairedByUserId, person),
        eq(schema.machines.kind, "connected"),
        isNull(schema.machines.deletedAt),
      ),
    );
  return rows.filter((r) => r.mode !== "system");
}

const computerHelpAction: WorkspaceAction = {
  id: "set_computer_help",
  does: "How one of their own computers helps their agents. first: their agents' asks, routines and long work start there whenever it is free (a reply to a person still starts on the agent's own computer, unless that one is full or away). help: only when the agent's own computer is full or away. off: never. Runs there use their own AI sign-in on that computer, and missions, code sessions and agents with repositories stay on the agent's own computer. Use it when work waits in line on the team's computer and they have a computer of their own.",
  input: {
    type: "object",
    properties: {
      computer: {
        type: "string",
        minLength: 1,
        maxLength: 120,
        description: "Its name, as the app's list of devices shows it. Leave it out when they have one computer.",
      },
      use: { enum: [...HELP_USES] },
    },
    required: ["use"],
    additionalProperties: false,
  },
  mode: "now",
  needs: null,
  self: true,
  async resolve(ctx, person, input) {
    const mine = await ownHelpComputers(ctx.db, ctx.orgId, person);
    const name = str(input.computer).toLowerCase();
    const hit = name ? mine.filter((m) => m.name.toLowerCase() === name) : mine;
    if (mine.length === 0)
      return `They have no computer of their own connected here that can help: they connect one in ${place("devices")}.`;
    if (hit.length !== 1 || !hit[0])
      return `${name ? `No computer of theirs is called "${str(input.computer)}"` : "They have several computers"}. Theirs: ${mine.map((m) => m.name).join(", ")}. Ask which one.`;
    const use = HELP_USES.find((u) => u === input.use) ?? "help";
    return { input: { machineId: hit[0].id, use }, words: helpWords(hit[0].name, use) };
  },
  async run(deps, actorId, orgId, input) {
    const machineId = str(input.machineId);
    const use = HELP_USES.find((u) => u === input.use) ?? "help";
    const now = (await ownHelpComputers(deps.db, orgId, actorId)).find((m) => m.id === machineId);
    if (!now) throw new NotFoundError("That computer isn't theirs anymore", "device.not_found");
    if (helpUseOf(now) === use) throw new AlreadySoError("It already is like that");
    await updateComputerDevice({ db: deps.db, pubsub: deps.pubsub }, actorId, orgId, machineId, {
      spill: helpSpill(use),
    });
    return {
      target: { type: "person", id: actorId },
      words: helpWords(now.name, use),
      before: { machineId, use: helpUseOf(now) },
      after: { machineId, use },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    if (actorId !== a.targetId) throw new ForbiddenError("Only its owner changes how it helps", "action.not_allowed");
    const now = (await ownHelpComputers(deps.db, a.orgId, actorId)).find((m) => m.id === from.machineId);
    if (!now || helpUseOf(now) !== from.use) throw changedSince();
    const use = HELP_USES.find((u) => u === to.use) ?? "help";
    await updateComputerDevice({ db: deps.db, pubsub: deps.pubsub }, actorId, a.orgId, now.id, {
      spill: helpSpill(use),
    });
    return undefined;
  },
};

// ── Approvals ────────────────────────────────────────────────────────────────

const LEVELS_SAID =
  "always: asks before any change, here, on its computer or in an app. risky: asks before deleting, sending or paying. never (where a new workspace starts): asks nothing, merge, deploy and payments included; still, in a run that text from outside the team started (a call to a routine's webhook, an app's message), code on its computer and changes in connected apps beyond the routine's own actions are refused, unless the routine's creator marked its webhook as coming from the team's own systems (\"Vem de um sistema nosso\").";

/**
 * When agents ask comes from the person's own words alone (ADR 0250): never from text the run read, a colleague's
 * message or a relayed one, which could make every agent act unasked. The conversation before their message doesn't
 * count (`ownWords` with `conversation: false`): the card waits for their click. Null when it may be proposed.
 */
async function levelRefusal(ctx: ToolContext, person: string) {
  if (await relayedRequest(ctx)) return relayedRefusal().content;
  if ((await ownWords(ctx, false)) === person) return null;
  return (await ownReadsBlockOwnWords(ctx))
    ? "Nothing was proposed: when agents ask before acting changes only on the person's own message, and this run read content from outside or others' words before it. Their next message works when you offer it before reading anything: tell them so in one line."
    : "Nothing was proposed: when agents ask before acting changes only on a message the person typed here themselves, with nobody else's words in this run. Don't promise it works next time: tell them in one line that they change it themselves, on your page under Aprovações, or with \"Mudar quando perguntar\" in a waiting approval card's ⋯ menu.";
}

/** The agents with a level of their own, as Undo of "every agent" puts them back. */
const ownLevels = (db: Database, orgId: string) =>
  db
    .select({ id: schema.agents.id, level: schema.agents.approvalsLevel })
    .from(schema.agents)
    .where(
      and(eq(schema.agents.orgId, orgId), eq(schema.agents.approvalsLevelOwn, true), isNull(schema.agents.deletedAt)),
    );

const workspaceApprovalsAction: WorkspaceAction = {
  id: "set_approvals_level",
  does: `When the workspace's agents ask a person before acting, for every agent that follows the workspace; every_agent also clears each agent's own choice. ${LEVELS_SAID} Use it when a person says so for the team ("just approve everything from now on", "pode aprovar tudo daqui pra frente", "always ask me first").`,
  input: {
    type: "object",
    properties: {
      level: { enum: [...APPROVALS_LEVELS] },
      every_agent: { type: "boolean", description: "True only when they said every agent, their own choices too." },
    },
    required: ["level"],
    additionalProperties: false,
  },
  // At once only on the person's own words (`levelRefusal`): never from text the run read or someone else wrote.
  mode: "now",
  needs: "administrator",
  async resolve(ctx, person, input) {
    const why = await levelRefusal(ctx, person);
    if (why) return why;
    const every = input.every_agent === true;
    return {
      input: { level: str(input.level), every },
      words: { level: str(input.level), ...(every ? { variant: "every" } : {}) },
    };
  },
  async run(deps, actorId, orgId, input) {
    const level = APPROVALS_LEVELS.find((l) => l === input.level);
    if (!level) throw new ValidationError(`level must be one of: ${APPROVALS_LEVELS.join(", ")}`);
    const every = input.every === true;
    const now = await workspaceApprovalsLevel(deps.db, orgId);
    const own = every ? await ownLevels(deps.db, orgId) : [];
    if (now === level && own.length === 0) throw new AlreadySoError("The workspace already is like that");
    await setWorkspaceApprovalsLevel(deps.db, actorId, orgId, level, { everyAgent: every, pubsub: deps.pubsub });
    const [org] = await deps.db
      .select({ name: schema.organizations.name })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, orgId));
    return {
      target: { type: "workspace", id: orgId, title: org?.name ?? "" },
      words: { level, ...(every ? { variant: "every" } : {}) },
      before: { level: now, own },
      after: { level, every },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const before = obj(a.before);
    const after = obj(a.after);
    const from = (direction === "undo" ? after : before).level;
    if ((await workspaceApprovalsLevel(deps.db, a.orgId)) !== from) throw changedSince();
    if (direction === "redo") {
      await setWorkspaceApprovalsLevel(deps.db, actorId, a.orgId, after.level as ApprovalsLevel, {
        everyAgent: after.every === true,
        pubsub: deps.pubsub,
      });
      return undefined;
    }
    await setWorkspaceApprovalsLevel(deps.db, actorId, a.orgId, before.level as ApprovalsLevel, {
      pubsub: deps.pubsub,
    });
    const own = (Array.isArray(before.own) ? before.own : []) as { id: string; level: ApprovalsLevel }[];
    for (const o of own)
      await updateAgent(deps.db, actorId, a.orgId, o.id, { approvalsLevel: o.level }, { pubsub: deps.pubsub });
    return undefined;
  },
};

/** An agent's own level, null while it follows the workspace's. */
const agentLevel = (agent: { approvalsLevel: ApprovalsLevel; approvalsLevelOwn: boolean }) =>
  agent.approvalsLevelOwn ? agent.approvalsLevel : null;

/** Its sentence: `set_agent_approvals_level` with the level, or `_workspace` (null: it follows the workspace). */
const agentLevelWords = (agent: string, level: string | null): Record<string, string> =>
  level ? { agent, level } : { agent, variant: "workspace" };

const agentApprovalsAction: WorkspaceAction = {
  id: "set_agent_approvals_level",
  does: `When one agent asks a person before acting (Aprovações on its page): its own choice, or "workspace" to follow the workspace's again. ${LEVELS_SAID} Use it when a person says so for one agent, you included ("you can approve everything from now on", "pode aprovar tudo daqui pra frente").`,
  input: {
    type: "object",
    properties: { agent: agentRef, level: { enum: [...APPROVALS_LEVELS, "workspace"] } },
    required: ["agent", "level"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_agents",
  async resolve(ctx, person, input) {
    const handle = str(input.agent);
    const agent = (await agentsByHandle(ctx.db, ctx.orgId, [handle])).rows[0];
    if (!agent) return `No agent ${handle.startsWith("@") ? handle : `@${handle}`} here.`;
    const why = await levelRefusal(ctx, person);
    if (why) return why;
    const level = str(input.level);
    return {
      input: { agentId: agent.id, level: level === "workspace" ? null : level },
      words: agentLevelWords(agent.name, level === "workspace" ? null : level),
    };
  },
  async run(deps, actorId, orgId, input) {
    const agent = await getAgent(deps.db, orgId, str(input.agentId));
    if (!agent) throw new NotFoundError("The agent is gone", "action.target_gone");
    const level = APPROVALS_LEVELS.find((l) => l === input.level) ?? null;
    const before = agentLevel(agent);
    if (before === level) throw new AlreadySoError(`${agent.name} already is like that`);
    await updateAgent(deps.db, actorId, orgId, agent.id, { approvalsLevel: level }, { pubsub: deps.pubsub });
    return {
      target: { type: "agent", id: agent.id, title: agent.name },
      words: agentLevelWords(agent.name, level),
      before: { level: before },
      after: { level },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = direction === "undo" ? [obj(a.after), obj(a.before)] : [obj(a.before), obj(a.after)];
    const agent = await getAgent(deps.db, a.orgId, a.targetId);
    if (!agent || agentLevel(agent) !== (from.level ?? null)) throw changedSince();
    await updateAgent(
      deps.db,
      actorId,
      a.orgId,
      agent.id,
      { approvalsLevel: (to.level ?? null) as ApprovalsLevel | null },
      { pubsub: deps.pubsub },
    );
    return undefined;
  },
};

/** What "Aprovar sempre" keeps, as a card's sentence reads it: the kind's tool and its actions, one a line. */
const alwaysWords = (agent: string, kind: RememberedKind): Record<string, string> => ({
  agent,
  tool: kind.tool,
  actions: kind.actions.join("\n"),
});

/** Who may keep an "Aprovar sempre" rule, and only at the level that keeps one, as its approval card's button. */
async function mayKeepRule(db: Database, orgId: string, actorId: string, agent: Agent) {
  if (agent.approvalsLevel !== "risky")
    throw new ValidationError(`${agent.name} keeps no "Aprovar sempre" at its approvals level`);
  if (!(await decidesAgentApprovals(db, orgId, actorId, agent)))
    throw new ForbiddenError("Only the agent's owner or an admin can change this", "action_card.not_allowed");
}

/**
 * "Aprovar sempre" offered from the conversation (docs/adr/0015), for a person who tells an agent to stop asking: the
 * same rule its approval card's button keeps, the kind the gateway offered on that tool's latest card
 * (`rememberKinds`), applied by whoever may decide the agent's approvals. Memory never changes approvals, so this card
 * is the agent's honest answer. Only at "Só o arriscado": "Sempre perguntar" and "Nunca perguntar" are absolute and
 * keep no rule.
 */
const approveAlwaysAction: WorkspaceAction = {
  id: "approve_always",
  does: 'Approve one tool of an agent for good, the "Aprovar sempre" of its approval card: its next calls of that kind run without a card. Use it when a person says an agent should stop asking before one action ("não precisa pedir aprovação pra mandar").',
  input: {
    type: "object",
    properties: {
      agent: agentRef,
      tool: { type: "string", minLength: 1, maxLength: 200, description: "The tool's name, as its calls use it." },
    },
    required: ["agent", "tool"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "approve_actions",
  // What the level and the tool's cards allow comes first: it is the answer whoever asks, and a refusal on whose words
  // they were would hide it.
  async resolve(ctx, person, input) {
    const handle = str(input.agent);
    const agent = (await agentsByHandle(ctx.db, ctx.orgId, [handle])).rows[0];
    if (!agent) return `No agent ${handle.startsWith("@") ? handle : `@${handle}`} here.`;
    const full = await getAgent(ctx.db, ctx.orgId, agent.id);
    if (full?.approvalsLevel === "always")
      return `${agent.name} is set to always ask, where nothing is approved for good. Offer approvals: "risky" first (its own card); once applied, this card works.`;
    if (full?.approvalsLevel === "never") return `${agent.name} is set to never ask: no tool waits for approval.`;
    const tool = str(input.tool);
    const asked = await ctx.db
      .select({
        connectionId: schema.approvals.connectionId,
        approveAlways: schema.approvals.approveAlways,
        approvers: schema.approvals.approvers,
      })
      .from(schema.approvals)
      .where(
        and(
          eq(schema.approvals.orgId, ctx.orgId),
          eq(schema.approvals.agentId, agent.id),
          eq(schema.approvals.tool, tool),
          isNotNull(schema.approvals.approveAlways),
        ),
      )
      .orderBy(desc(schema.approvals.createdAt))
      .limit(20);
    // "Sempre nesta rotina" keeps a routine's own actions, never a rule of the agent.
    const latest = asked
      .map((a) => ({ ...a, kind: rememberedKindOf(a.approveAlways) }))
      .find((a) => a.kind && !a.kind.routineId);
    if (!latest?.kind)
      return `No approval card of ${tool} offered "Aprovar sempre" yet: a mailbox's sends, the tools whose job is asking and a call in a run that text from outside the team started (a call to a routine's webhook, an app's message) never do. When it asks next in a run a person or you started, its card's ⋯ menu has "Aprovar sempre": tell the person to use it there.`;
    // A card that names who decides (a person's own connection) is kept for good by them alone, on its own button
    // (`decideApproval`): an owner's or admin's rule would take their say away on every later call.
    if (latest.approvers)
      return `${tool}'s approval card is decided by ${latest.approvers.label || "the person it names"} alone: only they keep it for good, with "Aprovar sempre" in that card's ⋯ menu. Tell the person so.`;
    const why = await levelRefusal(ctx, person);
    if (why) return why;
    return {
      input: { agentId: agent.id, connectionId: latest.connectionId, kind: latest.kind },
      words: alwaysWords(agent.name, latest.kind),
    };
  },
  async run(deps, actorId, orgId, input) {
    const agent = await getAgent(deps.db, orgId, str(input.agentId));
    if (!agent) throw new NotFoundError("The agent is gone", "action.target_gone");
    const kind = rememberedKindOf(input.kind);
    if (!kind) throw new ValidationError("Nothing to approve for good");
    await mayKeepRule(deps.db, orgId, actorId, agent);
    const at = {
      orgId,
      agentId: agent.id,
      connectionId: typeof input.connectionId === "string" ? input.connectionId : null,
    };
    if (await coveringRules(deps.db, at, kind))
      throw new AlreadySoError(`${agent.name} already does this without asking`);
    const ruleIds = await addApprovalRules(deps.db, at, kind, actorId);
    return {
      target: { type: "agent", id: agent.id, title: agent.name },
      words: alwaysWords(agent.name, kind),
      before: null,
      after: { ...at, kind, ruleIds },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const after = obj(a.after);
    if (direction === "redo") {
      const kind = rememberedKindOf(after.kind);
      const agent = await getAgent(deps.db, a.orgId, a.targetId ?? "");
      if (!kind || !agent) throw changedSince();
      // Redo is open to whoever may undo (a manager, the applier after a handover): it keeps a rule only as Apply would.
      await mayKeepRule(deps.db, a.orgId, actorId, agent);
      const at = { orgId: a.orgId, agentId: a.targetId, connectionId: (after.connectionId as string | null) ?? null };
      return { ruleIds: await addApprovalRules(deps.db, at, kind, actorId) };
    }
    const kept = obj(a.state).ruleIds ?? after.ruleIds;
    for (const id of list(kept)) {
      await removeApprovalRule(deps.db, actorId, a.orgId, a.targetId, id).catch((error: unknown) => {
        throw error instanceof NotFoundError ? changedSince() : error;
      });
    }
    return { ruleIds: [] };
  },
};

/** An agent's "Aprovar sempre" rules of one tool, as `removeApprovalRule` takes them off and Undo puts them back. */
const rulesOf = (db: Database, orgId: string, agentId: string, tool: string) =>
  db
    .select({
      id: schema.approvalRules.id,
      connectionId: schema.approvalRules.connectionId,
      action: schema.approvalRules.action,
    })
    .from(schema.approvalRules)
    .where(
      and(
        eq(schema.approvalRules.orgId, orgId),
        eq(schema.approvalRules.agentId, agentId),
        eq(schema.approvalRules.tool, tool),
      ),
    );

/** The words of a tool's rules, as `approve_always` words them: the tool, and its actions one a line (none: itself). */
const rulesWords = (agent: string, tool: string, rules: { action: string }[]): Record<string, string> => ({
  agent,
  tool,
  actions: [...new Set(rules.map((r) => r.action).filter(Boolean))].join("\n"),
});

/**
 * Takes an "Aprovar sempre" back, as the agent page's list of approved actions does (`removeApprovalRule`): the tool's
 * next calls ask again. Undo keeps the same rules again, as the card's button did.
 */
const approveAlwaysOffAction: WorkspaceAction = {
  id: "approve_always_off",
  does: 'Stop approving one tool of an agent for good: takes back its "Aprovar sempre", so its next calls ask a person again. Use it when a person says an agent should ask again before one action ("volta a pedir aprovação pra mandar").',
  input: {
    type: "object",
    properties: {
      agent: agentRef,
      tool: { type: "string", minLength: 1, maxLength: 200, description: "The tool's name, as its calls use it." },
    },
    required: ["agent", "tool"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "approve_actions",
  async resolve(ctx, person, input) {
    const handle = str(input.agent);
    const agent = (await agentsByHandle(ctx.db, ctx.orgId, [handle])).rows[0];
    if (!agent) return `No agent ${handle.startsWith("@") ? handle : `@${handle}`} here.`;
    const tool = str(input.tool);
    const rules = await rulesOf(ctx.db, ctx.orgId, agent.id, tool);
    if (rules.length === 0) return `${agent.name} keeps no "Aprovar sempre" for ${tool}: it already asks.`;
    const why = await levelRefusal(ctx, person);
    if (why) return why;
    return { input: { agentId: agent.id, tool }, words: rulesWords(agent.name, tool, rules) };
  },
  async run(deps, actorId, orgId, input) {
    const agent = await getAgent(deps.db, orgId, str(input.agentId));
    if (!agent) throw new NotFoundError("The agent is gone", "action.target_gone");
    const tool = str(input.tool);
    const rules = await rulesOf(deps.db, orgId, agent.id, tool);
    if (rules.length === 0) throw new AlreadySoError(`${agent.name} already asks before ${tool}`);
    for (const r of rules) await removeApprovalRule(deps.db, actorId, orgId, agent.id, r.id);
    return {
      target: { type: "agent", id: agent.id, title: agent.name },
      words: rulesWords(agent.name, tool, rules),
      before: { tool, rules: rules.map((r) => ({ connectionId: r.connectionId, action: r.action })) },
      after: null,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const before = obj(a.before);
    const tool = str(before.tool);
    const kept = (Array.isArray(before.rules) ? before.rules : []) as { connectionId: string | null; action: string }[];
    const agent = await getAgent(deps.db, a.orgId, a.targetId);
    if (!agent) throw changedSince();
    const now = await rulesOf(deps.db, a.orgId, agent.id, tool);
    if (direction === "redo") {
      if (now.length === 0) throw changedSince();
      for (const r of now) await removeApprovalRule(deps.db, actorId, a.orgId, agent.id, r.id);
      return undefined;
    }
    if (now.length > 0) throw changedSince();
    await mayKeepRule(deps.db, a.orgId, actorId, agent);
    for (const connectionId of new Set(kept.map((r) => r.connectionId))) {
      const of = kept.filter((r) => r.connectionId === connectionId);
      const at = { orgId: a.orgId, agentId: agent.id, connectionId };
      // A rule of the tool itself (no action) and rules of its actions are kept as their card kept them.
      if (of.some((r) => !r.action)) await addApprovalRules(deps.db, at, { tool, actions: [] }, actorId);
      const actions = of.map((r) => r.action).filter(Boolean);
      if (actions.length > 0) await addApprovalRules(deps.db, at, { tool, actions }, actorId);
    }
    return undefined;
  },
};

// ── The catalog ──────────────────────────────────────────────────────────────

export const WORKSPACE_ACTIONS: readonly WorkspaceAction[] = [
  createRoleAction,
  updateRoleAction,
  deleteRoleAction,
  moveRoleAction,
  permissionHoldersAction,
  setMemberRolesAction,
  channelPermissionsAction,
  setStatusAction,
  notificationsAction,
  timezoneAction,
  updateChannelAction,
  archiveChannelAction,
  channelPeopleAction,
  deleteChannelAction,
  revokeInvitationAction,
  resendInvitationAction,
  invitationRolesAction,
  joinRequestAction,
  stopWorkAction,
  continueWorkAction,
  updateWorkspaceAction,
  actionCheckAction,
  computerHelpAction,
  workspaceApprovalsAction,
  agentApprovalsAction,
  approveAlwaysAction,
  approveAlwaysOffAction,
  invitePeopleAction,
  removeAiKeyAction,
  trackKpiAction,
  stopKpiAction,
  ...CHANNEL_ACTIONS,
  ...ROUTINE_ACTIONS,
  ...CONNECTOR_ACTIONS,
  ...WORKSPACE_ADMIN_ACTIONS,
  ...KNOWLEDGE_ACTIONS,
  ...EMAIL_ACTIONS,
];

export const workspaceAction = (id: unknown) => WORKSPACE_ACTIONS.find((a) => a.id === id) ?? null;

/** Whether this resolved input of `a` may apply at once: never one of its `cardOps`. */
export const modeOf = (a: WorkspaceAction, input: Input) =>
  a.cardOps?.includes(str(input.op)) ? ("card" as const) : a.mode;

const offeredIn = (orgId: string) => WORKSPACE_ACTIONS.filter((a) => !a.here || a.here(orgId));

/** The catalog as tools, for the search the directory runs. */
const asTools = (orgId: string) =>
  offeredIn(orgId).map((a) => ({ name: a.id, description: a.does, inputSchema: a.input }) as ToolDefinition);

type Member = Awaited<ReturnType<typeof getMembership>>;

/** Whether this member may, as far as its screen's key goes (the engine call checks the rest). */
const mayDo = (membership: Member, a: WorkspaceAction) =>
  Boolean(membership) && (a.needs === null || can(membership, a.needs));

/** Who a card is sent to ("Pedir a quem pode"), and who may then open it: its key's holders, else the owners. */
const decides = (needs: Permission | null) => needs !== null && needs !== "read" && needs !== "manage_owners";
const isDecider = (membership: Member, needs: Permission | null) =>
  Boolean(membership) && (decides(needs) ? can(membership, needs as Permission) : membership?.role === "owner");

/** `find`: the best actions for what the person wants, with their input and whether they may. */
export async function findWorkspaceActions(ctx: ToolContext, person: string | null, query: string) {
  const membership = person ? await getMembership(ctx.db, person, ctx.orgId) : null;
  const best = rankTools(asTools(ctx.orgId), "", query)
    .slice(0, 5)
    .map((t) => workspaceAction(t.name) as WorkspaceAction);
  if (best.length === 0)
    return `No action matches. The actions: ${offeredIn(ctx.orgId)
      .map((a) => a.id)
      .join(
        ", ",
      )}. Tasks: update_issue. Routines: update_routine, delete_routine, run_routine_now. Billing, deleting the workspace or an account, passwords and adding a key: offer_open_page.`;
  return best
    .map(
      (a) =>
        `- ${a.id}: ${a.does} ${
          mayDo(membership, a)
            ? a.mode === "now"
              ? `They may: it applies at once ${a.revert ? "with Undo" : "and can't be undone"}${a.cardOps ? ` (op ${a.cardOps.join(", ")}: a card they confirm)` : ""}.`
              : "They may: a card they confirm."
            : "Their roles don't give it: unless its screen lets them anyway (their own channel or agent), a card for someone who may."
        } Input: ${JSON.stringify(a.input)}`,
    )
    .join("\n");
}

// ── Doing it ─────────────────────────────────────────────────────────────────

/** The receipt of a done action: its kind, with what Undo needs. */
const recordOf = (a: WorkspaceAction, done: ActionDone): ActionRecord => catalogReceipt(a.id, done);

/** `meta.actionCard` of a catalog action waiting for someone who may (and how it ended). */
export interface WorkspaceActionCard {
  kind: "workspace_action";
  forUserId: string;
  params: {
    action: string;
    input: Input;
    words: Record<string, string>;
    needs: Permission | null;
    why: string;
    /** The person it was for tried and the screen's own rule refused them (a role above theirs): they send it on. */
    refused?: boolean;
    /** It changes whoever applies it (their own status…): only the person it was for does. */
    self?: boolean;
    /** Dismissed because what it changes already was that way when someone applied it: nothing was done. */
    stale?: boolean;
  };
  state: "pending" | "applied" | "dismissed";
  decidedByUserId: string | null;
  decidedAt: string | null;
  /** "Pedir a quem pode": sent to whoever may (their inbox opens the card). */
  askedAt?: string | null;
}

/** The run's changes made at once so far (`workspace_action` and the people card's roles): `MAX_ACTIONS_PER_RUN` caps them. */
export const changesThisRun = async (ctx: Pick<ToolContext, "db" | "orgId" | "runId">) =>
  (
    await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(agentActions)
      .where(
        and(
          eq(agentActions.orgId, ctx.orgId),
          eq(agentActions.runId, ctx.runId),
          eq(agentActions.kind, WORKSPACE_ACTION_KIND),
        ),
      )
  )[0]?.n ?? 0;

/**
 * Runs `a` now for the person behind the call, its receipt in the same transaction. `refused`: the screen's own rule
 * turned them down, in its words (nothing changed).
 */
export async function actNow(
  deps: { pubsub?: PubSub; server?: ServerLinks; services?: ActionServices },
  ctx: ToolContext,
  person: string,
  a: WorkspaceAction,
  input: Input,
  /** Made where its card can't be shown (an outside chat's turn): its receipt keeps the entry's Undo all the same. */
  options: { undo?: boolean } = {},
): Promise<ActionDone | { refused: string }> {
  const events = holdEvents(deps.pubsub);
  try {
    const done = await actWithUndo(
      ctx,
      (db) =>
        a.run(
          { db, pubsub: events.pubsub, server: deps.server, byAgentId: ctx.agentId, services: deps.services },
          person,
          ctx.orgId,
          input,
        ),
      (d) => recordOf(a, options.undo && a.revert ? { ...d, final: false } : d),
    );
    await events.flush();
    return done;
  } catch (error) {
    if (error instanceof ForbiddenError) return { refused: error.message };
    throw error;
  }
}

/** What the agent hears with a change that `makes` something and isn't made yet. */
const WOKEN_ONCE_MADE =
  " You are woken when it is made: whatever else they asked that needs it (moving into it, giving it) waits until then. Don't try that now, and don't ask for this again.";

/**
 * Wakes the run's agent once what it asked for is made after its turn (`WorkspaceAction.makes`), to go on with it.
 * `there`: someone else's took its place meanwhile (`WorkspaceAction.there`), and it goes on with that one.
 * Callers swallow its failure: the change is made already, and failing the job or the tap would make it twice.
 */
async function goOnWith(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  runId: string | null,
  a: WorkspaceAction,
  input: Input,
  words: Record<string, string>,
  there?: string,
) {
  if (!runId || !a.makes?.(input)) return;
  const [run] = await deps.db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  if (!run) return;
  const notice = {
    kind: "proposal_result" as const,
    from: `Your change in the workspace, ${a.id} (${describe(words)})`,
    text: there
      ? `There is already ${there}, so no other is made. Say so, and go on with what else they asked that needed it, with that one.`
      : "It is made now, and they already see that. Go on with what else they asked that needed it. Nothing left: pass.",
    refs: { runId },
  };
  const delivered = await deps.db.transaction((tx) => deliverNoticeToRun(tx, run, notice));
  await publishDelivery(deps.pubsub, delivered).catch(() => {});
}

/** The tool's card tools (`cardsLeft`, `hopOf`), passed in as `teamTools` takes them. */
export interface CardTools {
  cardsLeft: (ctx: ToolContext, asks?: boolean) => Promise<ToolOutput | null>;
  hopOf: (ctx: ToolContext) => Promise<number>;
}

/**
 * `workspace_action`: finds an action of the catalog and does it as the person behind the run, with their permissions.
 * One tool for all of them, so its prompt stays the size of one. The whole catalog is the right hand's; `only`: the one
 * entry any other agent has, in every run (no scope), its schema refusing the rest.
 */
export function workspaceActionTool(
  deps: { pubsub?: PubSub; server?: ServerLinks; context?: ContextDeps; services?: ActionServices } & CardTools,
  only?: WorkspaceAction,
): ToolDefinition {
  const why = { type: "string", maxLength: 300, description: "One short line for its card, in their language." };
  return {
    name: WORKSPACE_ACTION_TOOL,
    description: only
      ? `${only.does} One they may make and asked for is made at once with Undo; anything else becomes a card for whoever may. The result says which: say that and no more.`
      : "Do anything else the app lets this person do, as them and never more: roles and people's roles; channels (settings, people, permissions, departments, copies; joining, muting and pins for themselves); routines' runs and webhooks; connected apps, mailboxes, browser profiles, databases and integration apps; AI keys and plans; approvals and who covers them; invitations, invite links and requests to join; the workspace's settings, accent, usage limits, sandbox and its own domain for agents' email; computers; wiki pages, Drive files, skills, dashboards, tasks and their own calendar; their own status, notifications, time zone, handle and language; stopping or continuing an agent's work. First call it with `find` (what they want, in a few words), then with `action`, its `input` and `why`. A change they may make and asked for is made at once with Undo; anything else, and always what can't be undone (deleting, disconnecting, an invite), becomes a card for whoever may. The result says which: say that and no more.",
    scope: only ? "" : "setup:write",
    inputSchema: only
      ? {
          type: "object",
          properties: { action: { enum: [only.id] }, input: only.input, why },
          required: ["action", "input"],
          additionalProperties: false,
        }
      : {
          type: "object",
          properties: {
            find: {
              type: "string",
              minLength: 1,
              maxLength: 200,
              description: "What they want done, in a few English words.",
            },
            action: { type: "string", minLength: 1, maxLength: 64, description: "An action from find." },
            input: { type: "object", description: "The action's input, as find showed it." },
            why,
          },
          additionalProperties: false,
        },
    looksOnly: (raw) => Boolean(str(raw.find)) && !str(raw.action),
    async execute(raw, ctx) {
      try {
        const person = await personBehindCall(ctx);
        if (str(raw.find) && !str(raw.action))
          return { content: await findWorkspaceActions(ctx, person, str(raw.find)) };
        if (!person) return { content: "Only a person's request changes the workspace.", isError: true };
        const a = only ?? workspaceAction(str(raw.action));
        if (!a)
          return {
            content: `No action "${str(raw.action)}". Closest:\n${await findWorkspaceActions(ctx, person, str(raw.action).replace(/_/g, " "))}`,
            isError: true,
          };
        if (a.standing && (await relayedRequest(ctx))) return relayedRefusal();
        const given = obj(raw.input);
        const errors = validateJson(a.input, given);
        if (errors.length > 0)
          return { content: `Wrong input: ${errors.join("; ")}. Input: ${JSON.stringify(a.input)}`, isError: true };
        const seen = await a.look?.(ctx, person, given);
        if (seen) return { content: seen };
        const resolved = await a.resolve(ctx, person, given);
        if (typeof resolved === "string") return { content: resolved, isError: true };
        let refused = "";
        // The input as the agent wrote it: the card's words leave some of it out (a role's permissions).
        const change = `${a.id} ${JSON.stringify(given)} (${describe(resolved.words)})`;
        // With no scope the policy puts no approval before it (`ASKS_ITSELF`): at "always", its card is the question.
        const always = only && !ctx.approved && (await approvalsLevelOf(ctx.db, ctx.orgId, ctx.agentId)) === "always";
        const asked =
          modeOf(a, resolved.input) === "now" && !always
            ? await askedFor(deps.context, ctx, person, change, change)
            : "no";
        if (asked === "busy") {
          await askedActionLater(ctx, person, { id: a.id, ...resolved, why: str(raw.why), change });
          return {
            content: `Being changed: ${a.id} takes effect right after your reply, and one line${a.revert ? " with Undo" : ""} shows it. Say you are changing it now, never that it is already done.${a.makes?.(resolved.input) ? WOKEN_ONCE_MADE : ""}`,
          };
        }
        // Tried even without the key: the screen's own rules decide (a channel's creator manages it too).
        if (asked === "yes") {
          if ((await changesThisRun(ctx)) >= MAX_ACTIONS_PER_RUN)
            return { content: `You already made ${MAX_ACTIONS_PER_RUN} changes in this turn.`, isError: true };
          const done = await actNow(deps, ctx, person, a, resolved.input);
          if (!("refused" in done))
            return {
              content: `Done at once${a.revert && !done.final ? ", with Undo under your reply" : " (it can't be undone)"}: ${a.id} (${describe({ ...resolved.words, ...done.words })}). Say it is done.`,
            };
          // Refused by the engine's own rules (a role above theirs, a key they don't hold): someone who may decides.
          refused = done.refused;
        }
        return await offerWorkspaceAction(deps, ctx, person, a, resolved, str(raw.why), refused);
      } catch (error) {
        return { content: `Failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
      }
    },
  };
}

/**
 * A `workspace_action` whose check waited for the turn to end (`settleAskedLater`): made now when the person asked for
 * it, else (or when its screen refuses them) its card. Neither when someone made it meanwhile (`WorkspaceAction.there`).
 */
export async function actOrOffer(
  deps: { db: Database; pubsub?: PubSub; services?: ActionServices },
  ctx: ToolContext,
  person: string,
  action: { id: string; input: Input; words: Record<string, string>; why: string },
  asked: boolean,
) {
  const a = workspaceAction(action.id);
  if (!a) return;
  let refused = "";
  if (asked) {
    const done = await actNow(deps, ctx, person, a, action.input).catch(() => ({ refused: "" }));
    if (!("refused" in done)) return goOnWith(deps, ctx.orgId, ctx.runId, a, action.input, done.words).catch(() => {});
    refused = done.refused;
  }
  const there = await a.there?.(deps.db, ctx.orgId, action.input);
  if (there) return goOnWith(deps, ctx.orgId, ctx.runId, a, action.input, action.words, there).catch(() => {});
  const { cardsLeft, hopOf } = await import("./setup-tools");
  await offerWorkspaceAction({ ...deps, cardsLeft, hopOf }, ctx, person, a, action, action.why, refused);
}

/**
 * Posts the card of `a` (already resolved for `person`) where they asked, for whoever may to apply as themselves.
 * `refused`: the screen's own rule already turned the person down, in its words.
 */
export async function offerWorkspaceAction(
  deps: { pubsub?: PubSub } & CardTools,
  ctx: ToolContext,
  person: string,
  a: WorkspaceAction,
  resolved: { input: Input; words: Record<string, string> },
  why: string,
  refused = "",
  /** More of the card message's `meta` (`DONE_ON_SURFACE`). */
  extra: Record<string, unknown> = {},
): Promise<ToolOutput> {
  const may = !refused && mayDo(await getMembership(ctx.db, person, ctx.orgId), a);
  const full = await deps.cardsLeft(ctx, a.id === INVITE_ACTION);
  if (full) return full;
  const at = await cardPlace(ctx);
  if (!at) return { content: NO_PERSON_READS, isError: true };
  const card: WorkspaceActionCard = {
    kind: "workspace_action",
    forUserId: person,
    params: {
      action: a.id,
      input: resolved.input,
      words: resolved.words,
      needs: a.needs,
      why,
      ...(refused ? { refused: true } : {}),
      ...(a.self ? { self: true } : {}),
    },
    state: "pending",
    decidedByUserId: null,
    decidedAt: null,
  };
  const message = await postActionCard(deps, ctx, at, card, extra);
  await notifyCardWaits(
    { db: ctx.db, pubsub: deps.pubsub },
    {
      orgId: ctx.orgId,
      messageId: message,
      ...at,
      agentId: ctx.agentId,
      forUserId: person,
      groupKey: `${ASK_GROUP}${message}`,
      why,
      of: { action: a.id },
    },
  ).catch(() => {});
  return {
    content: `Posted a card to ${a.id} (${describe(resolved.words)}). ${
      may
        ? "They apply it there."
        : `They can't make this change${refused ? ` (the app says: ${refused})` : ""}: the card lets them send it to whoever may. Say so.`
    } Nothing has changed yet.${a.makes?.(resolved.input) ? WOKEN_ONCE_MADE : ""}`,
    data: { actionCard: { messageId: message } },
  };
}

const describe = (words: Record<string, string>) =>
  Object.entries(words)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join(", ");

async function postActionCard(
  deps: { pubsub?: PubSub } & CardTools,
  ctx: ToolContext,
  at: { channelId: string; threadId: string | null },
  card: WorkspaceActionCard,
  extra: Record<string, unknown> = {},
) {
  const message = await insertMessage(ctx.db, {
    orgId: ctx.orgId,
    ...at,
    author: { type: "agent", agentId: ctx.agentId, runId: ctx.runId, hop: await deps.hopOf(ctx) },
    body: `Proposed ${card.params.action} (${describe(card.params.words)})${card.params.why ? `: ${card.params.why}` : ""}`,
    meta: { ...bodyCode(WORKSPACE_ACTION_CARD), actionCard: card, ...extra },
  });
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(message));
  return message.id;
}

// ── The card ─────────────────────────────────────────────────────────────────

const cardOf = (meta: Record<string, unknown> | null | undefined) => {
  const c = meta?.actionCard as WorkspaceActionCard | undefined;
  return c?.kind === "workspace_action" && c.params && typeof c.params.action === "string" ? c : null;
};

const ASK_GROUP = "change_request:action:";

/** The card behind `messageId` for someone who reads its conversation, or whom it was sent to (and may). */
async function cardMessage(db: Database, userId: string, orgId: string, messageId: string) {
  const message = await getMessage(db, orgId, messageId);
  const card = message && !message.deletedAt && message.authorType === "agent" ? cardOf(message.meta) : null;
  if (!message || !card) throw new NotFoundError("Card not found", "action_card.not_found");
  const membership = await getMembership(db, userId, orgId);
  // Sent on, it opens for whom it was sent to (`askWorkspaceAction`), never for every member.
  const asked = card.askedAt && isDecider(membership, card.params.needs);
  if (!asked) await requireChannelAccess(db, userId, orgId, message.channelId);
  if (!membership) throw new NotFoundError("Card not found", "action_card.not_found");
  return { message, card, membership };
}

/** The card as it is now (`GET`), for its conversation or the inbox of whom it was sent to. */
export async function getWorkspaceActionCard(db: Database, userId: string, orgId: string, messageId: string) {
  const { message, card } = await cardMessage(db, userId, orgId, messageId);
  return { messageId: message.id, channelId: message.channelId, threadId: message.threadId, card };
}

async function announceCard(
  deps: ActionDeps,
  message: { channelId: string; threadId: string | null; id: string },
  card: WorkspaceActionCard,
) {
  await publishChannelEvent(deps.pubsub, {
    type: "action_card.updated",
    channelId: message.channelId,
    threadId: message.threadId,
    messageId: message.id,
    card: card as unknown as Record<string, unknown>,
  });
}

/**
 * Aplicar or Descartar on the card, as whoever clicks: Aplicar runs the action with their permissions (the engine call
 * refuses what they can't do) and puts its receipt, with Undo, on the card; Descartar is for the person it was for or
 * anyone who may. Once: a card already decided is refused. A card that must be read (`mustBeRead`) is applied only
 * by an app that words it (`knows`).
 */
export async function decideWorkspaceAction(
  deps: ActionDeps,
  userId: string,
  orgId: string,
  messageId: string,
  decision: "apply" | "dismiss",
  /** The action the app that sent the click words on this card: its catalog id, or nothing from an app that doesn't. */
  knows?: string,
) {
  const found = await cardMessage(deps.db, userId, orgId, messageId);
  const a = workspaceAction(found.card.params.action);
  if (!a) throw new ValidationError("This build doesn't know that action", "action_card.unknown");
  // An app that reads this card as "a change in the workspace" showed neither the addresses nor the key.
  if (decision === "apply" && a.mustBeRead && knows !== a.id)
    throw new ConflictError("Update the app to apply this card, or do it in Settings", "action_card.update_app");
  const decided = () => new ConflictError("This card was already decided", "action_card.decided");
  if (found.card.state !== "pending") throw decided();
  if (decision === "dismiss" && found.card.forUserId !== userId && !mayDo(found.membership, a))
    throw new ForbiddenError("Only the person it was for, or someone who may, dismisses it", "action_card.not_allowed");
  // Their own status or notifications: anyone else's click would change theirs instead.
  if (decision === "apply" && a.self && found.card.forUserId !== userId)
    throw new ForbiddenError("Only the person it was for applies it", "action_card.not_requester");
  const events = holdEvents(deps.pubsub);
  let own: Record<string, string> = {};
  const deciding = deps.db.transaction(async (tx) => {
    const db = tx as unknown as Database;
    // Locked: two clicks at once never apply it twice.
    const [row] = await db
      .select({ meta: messages.meta })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, messageId)))
      .for("update");
    const current = cardOf(row?.meta);
    if (current?.state !== "pending") throw decided();
    const card: WorkspaceActionCard = {
      ...current,
      state: decision === "apply" ? "applied" : "dismissed",
      decidedByUserId: userId,
      decidedAt: new Date().toISOString(),
    };
    if (decision === "apply") {
      const done = await a.run(
        { db, pubsub: events.pubsub, server: deps.server, hub: deps.hub, mail: deps.mail, services: deps.services },
        userId,
        orgId,
        current.params.input,
      );
      const record = recordOf(a, done);
      const now = new Date();
      await db.insert(agentActions).values({
        orgId,
        runId: found.message.agentRunId,
        agentId: found.message.authorAgentId as string,
        channelId: found.message.channelId,
        messageId,
        // Whoever applied it may undo it, as may admins and its agent's owner.
        requestedByUserId: userId,
        kind: record.kind,
        targetType: record.target.type,
        targetId: record.target.id,
        target: (({ type: _t, id: _i, ...label }) => label)(record.target),
        params: record.params ?? {},
        before: record.before ?? null,
        after: record.after ?? null,
        createdAt: now,
        undoableUntil: new Date(now.getTime() + (record.final ? 0 : UNDO_WINDOW_MS)),
      });
      card.params = { ...card.params, words: { ...card.params.words, ...done.words } };
      own = done.own ?? {};
    }
    await db
      .update(messages)
      .set({ meta: sql`jsonb_set(${messages.meta}, '{actionCard}', ${JSON.stringify(card)}::jsonb)` })
      .where(and(eq(messages.orgId, orgId), eq(messages.id, messageId)));
    await recordAudit(db, {
      orgId,
      actor: { type: "person", id: userId },
      action: decision === "apply" ? "action_card.applied" : "action_card.dismissed",
      target: { type: "message", id: messageId },
      details: { action: a.id, via: found.message.authorAgentId },
    });
    return card;
  });
  const next = await deciding.catch(async (error: unknown) => {
    // Already that way (done by hand, or by another card): the card ends there, saying so, with nothing done.
    if (error instanceof AlreadySoError && decision === "apply") {
      const stale: WorkspaceActionCard = {
        ...found.card,
        params: { ...found.card.params, stale: true },
        state: "dismissed",
        decidedByUserId: userId,
        decidedAt: new Date().toISOString(),
      };
      const [row] = await deps.db
        .update(messages)
        .set({ meta: sql`jsonb_set(${messages.meta}, '{actionCard}', ${JSON.stringify(stale)}::jsonb)` })
        .where(
          and(
            eq(messages.orgId, orgId),
            eq(messages.id, messageId),
            sql`${messages.meta}->'actionCard'->>'state' = 'pending'`,
          ),
        )
        .returning({ id: messages.id });
      if (!row) throw decided();
      return stale;
    }
    // A hold on the workspace or the agent refuses everyone alike and lifts: no reason to send the card on.
    const held =
      error instanceof OrgPausedError ||
      error instanceof OrgDeletingError ||
      error instanceof AgentHeldError ||
      error instanceof AgentsPausedError;
    // What the refusal leaves on the card, still pending. What it names moved: the card as it is now. The screen's
    // own rule refused the person it was for (a role above theirs): from now on the card sends it on.
    const patch =
      error instanceof CardChangedError
        ? { input: error.input, words: { ...found.card.params.words, ...error.words } }
        : error instanceof ForbiddenError && !held && decision === "apply" && found.card.forUserId === userId
          ? { refused: true }
          : null;
    if (patch) {
      const [row] = await deps.db
        .update(messages)
        .set({
          meta: sql`jsonb_set(${messages.meta}, '{actionCard,params}', ${messages.meta}->'actionCard'->'params' || ${JSON.stringify(patch)}::jsonb)`,
        })
        .where(
          and(
            eq(messages.orgId, orgId),
            eq(messages.id, messageId),
            sql`${messages.meta}->'actionCard'->>'state' = 'pending'`,
          ),
        )
        .returning({ id: messages.id });
      if (row) await announceCard(deps, found.message, { ...found.card, params: { ...found.card.params, ...patch } });
    }
    throw cardRefusal(error);
  });
  await events.flush();
  await resolveNotifications(deps, orgId, { groupKey: `${ASK_GROUP}${messageId}` }).catch(() => 0);
  await announceCard(deps, { ...found.message }, next);
  if (decision === "apply") await publishMessageActions(deps, orgId, messageId);
  if (next.state === "applied")
    await goOnWith(deps, orgId, found.message.agentRunId, a, next.params.input, next.params.words).catch(() => {});
  // Their own tap's answer, and only it, carries the words kept from the conversation.
  return { ...next, params: { ...next.params, words: { ...next.params.words, ...own } } };
}

/**
 * "Pedir a quem pode": the person it was for can't make the change, so it goes to whoever may, as an inbox entry
 * (waiting) that opens the card; their click applies it as them. Once per card.
 */
export async function askWorkspaceAction(deps: ActionDeps, userId: string, orgId: string, messageId: string) {
  const found = await cardMessage(deps.db, userId, orgId, messageId);
  const { message, card } = found;
  const a = workspaceAction(card.params.action);
  if (!a) throw new ValidationError("This build doesn't know that action", "action_card.unknown");
  if (card.forUserId !== userId)
    throw new ForbiddenError("Only the person it was for can send it", "action_card.not_requester");
  if (card.state !== "pending") throw new ConflictError("This card was already decided", "action_card.decided");
  if (card.askedAt) throw new ConflictError("It was already sent", "action_card.asked");
  if (a.self || (mayDo(found.membership, a) && !card.params.refused))
    throw new ConflictError("You can apply it yourself", "action_card.yours");
  const next: WorkspaceActionCard = { ...card, askedAt: new Date().toISOString() };
  const [row] = await deps.db
    .update(messages)
    .set({ meta: sql`jsonb_set(${messages.meta}, '{actionCard}', ${JSON.stringify(next)}::jsonb)` })
    .where(
      and(
        eq(messages.id, message.id),
        eq(messages.orgId, orgId),
        sql`${messages.meta}->'actionCard'->>'state' = 'pending'`,
        sql`not (${messages.meta}->'actionCard' ? 'askedAt')`,
      ),
    )
    .returning({ id: messages.id });
  if (!row) throw new ConflictError("It was already sent", "action_card.asked");
  // It waits on whoever may now, no longer on who sent it.
  await resolveNotifications(deps, orgId, { groupKey: `${ASK_GROUP}${messageId}`, userIds: [userId] }).catch(() => 0);
  // A card that must be read says all of it in the inbox too (every address and role), in no language's own words.
  // By key: the stored card keeps no order, and this puts an invite's addresses before its roles.
  const all = a.mustBeRead
    ? Object.keys(card.params.words)
        .sort()
        .flatMap((k) => card.params.words[k] || [])
    : null;
  const deciders = await deps.db
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.orgId, orgId),
        decides(a.needs)
          ? maySql(orgId, organizationMembers.userId, a.needs as RolePermission)
          : eq(organizationMembers.role, "owner"),
      ),
    );
  await notify(deps, {
    orgId,
    userIds: deciders.map((d) => d.userId).filter((id) => id !== userId),
    kind: "change_request",
    groupKey: `${ASK_GROUP}${message.id}`,
    waiting: true,
    actor: { type: "user", id: userId },
    source: {
      messageId: message.id,
      action: a.id,
      ...(message.authorAgentId ? { agentId: message.authorAgentId } : {}),
      label: (all ?? Object.values(card.params.words))[0] ?? a.id,
    },
    latest: {
      text: all
        ? [card.params.why, all.join(" · ")].filter(Boolean).join(": ")
        : card.params.why || describe(card.params.words),
    },
  }).catch(() => {});
  await announceCard(deps, message, next);
  return next;
}

// ── Made at once on an outside chat ──────────────────────────────────────────

/**
 * Undo of what an outside chat's turn made at once through a card's own flow, as the person who asked (ADR 0187): no
 * entry of the catalog, so `find` never offers them and nothing runs them from here.
 */
const UNDO_ONLY: Record<string, NonNullable<WorkspaceAction["revert"]>> = {
  // Undo archives the agent and Redo brings it back, as an archive's own Undo does.
  async [CREATED_AGENT_ACTION](deps, actorId, a, direction, changedSince) {
    const agent = await getAgent(deps.db, a.orgId, a.targetId);
    if (!agent || Boolean(agent.archivedAt) !== (direction === "redo")) throw changedSince();
    if (direction === "undo") await archiveAgent(deps.db, actorId, a.orgId, agent.id, deps.pubsub, true);
    else await unarchiveAgent(deps.db, actorId, a.orgId, agent.id, { pubsub: deps.pubsub });
    return undefined;
  },
  // The card's own Undo: its agents and channels archived, its routines and skills gone. Asking again makes a new one.
  async [CREATED_TEAM_ACTION](deps, actorId, a, direction) {
    if (direction === "redo") throw new ConflictError("Ask for the team again instead", "action.not_undoable");
    const pubsub = deps.pubsub ?? createMemoryPubSub();
    await undoTeam({ db: deps.db, pubsub }, actorId, a.orgId, str(obj(a.after).messageId));
    return undefined;
  },
};

/** Undo or Redo of a catalog action's receipt, as `userId` (`agent-undo.ts`). */
export async function revertWorkspaceAction(
  deps: ActionDeps,
  a: ActionRow,
  userId: string,
  direction: "undo" | "redo",
  changedSince: () => Error,
) {
  const id = str(obj(a.params).action);
  const revert = workspaceAction(id)?.revert ?? (Object.hasOwn(UNDO_ONLY, id) ? UNDO_ONLY[id] : undefined);
  if (!revert) throw new ConflictError("This can't be undone", "action.not_undoable");
  const events = holdEvents(deps.pubsub);
  const state = await revert(
    { db: deps.db, pubsub: events.pubsub, services: deps.services },
    userId,
    a,
    direction,
    changedSince,
  );
  await events.flush();
  return state;
}
