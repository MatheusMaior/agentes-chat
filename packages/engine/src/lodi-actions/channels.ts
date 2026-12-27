import { and, eq, schema } from "@agenteschat/db";
import {
  type AgentGroupPatch,
  createAgentGroup,
  deleteAgentGroup,
  mergeAgentGroups,
  updateAgentGroup,
} from "../agent-groups";
import { duplicateChannel } from "../channel-duplicate";
import { archiveChannel, joinChannel, removeChannelMember, unarchiveChannel } from "../channels";
import { setChannelMuted } from "../dms";
import { ConflictError, NotFoundError } from "../errors";
import { ROLE_COLORS, ROLE_ICONS } from "../permissions";
import { pinMessage, unpinMessage } from "../pins";
import { place } from "../places";
import { setThreadFollow } from "../threads";
import type { ToolContext } from "../tools/types";
import type { ActionDeps, WorkspaceAction } from "../workspace-actions";
import {
  AlreadySoError,
  channelNamed,
  fromTo,
  idRef,
  obj,
  oneNamed,
  personNamed,
  pickOf,
  same,
  str,
  words,
} from "./shared";

const { agentGroups, agents, channelMembers, channelReads, channels, messagePins, threadFollows } = schema;

// ── Departments (Setores) ────────────────────────────────────────────────────

const groupsOf = (db: ToolContext["db"], orgId: string) =>
  db.select().from(agentGroups).where(eq(agentGroups.orgId, orgId));
type GroupRow = typeof agentGroups.$inferSelect;
const groupLook = (g: GroupRow) => ({
  name: g.name,
  color: g.color,
  icon: g.icon,
  leadUserId: g.leadUserId,
  backupUserId: g.backupUserId,
});

/** The department of this name: a name is one department's alone from the moment it is made (`createAgentGroup`). */
const groupNamed = async (db: ToolContext["db"], orgId: string, name: string) =>
  (await groupsOf(db, orgId)).find((g) => g.name.trim().toLowerCase() === name.trim().toLowerCase());

/** The person a department names as its lead or backup (`id` null: none), or why not. */
async function leadOf(ctx: Pick<ToolContext, "db" | "orgId">, who: unknown) {
  if (typeof who !== "string") return undefined;
  if (!who.trim()) return { id: null, name: "" };
  const person = await personNamed(ctx, who);
  return typeof person === "string" ? person : { id: person.userId, name: person.name };
}

/** What a department is made with, and what a change to one may set. */
const DEPARTMENT_FIELDS = {
  name: { type: "string", minLength: 1, maxLength: 80, description: "The new or created name." },
  color: { enum: [...ROLE_COLORS] },
  icon: { enum: [...ROLE_ICONS] },
  lead: { type: "string", maxLength: 200, description: 'The person who leads it ("" for none).' },
  backup: { type: "string", maxLength: 200, description: 'Who covers for the lead ("" for none).' },
};

const departmentAction: WorkspaceAction = {
  id: "department",
  does: `Create a department (Setor) of agents, rename it, change its color or icon, set who leads it and who covers for them, merge it into another (its agents and channels move there), or delete it (its agents and channels go back to none). Names are unique: reuse one that exists. People manage them in ${place("sectors")}. Moving an agent into one is propose_settings_change group.`,
  input: {
    type: "object",
    properties: {
      op: { enum: ["create", "update", "merge", "delete"] },
      department: { type: "string", maxLength: 80, description: "Its name (update, merge, delete)." },
      into: { type: "string", maxLength: 80, description: "The department it merges into (merge)." },
      ...DEPARTMENT_FIELDS,
    },
    required: ["op"],
    additionalProperties: false,
  },
  mode: "now",
  cardOps: ["merge", "delete"],
  needs: "manage_agents",
  makes: (input) => input.op === "create",
  async there(db, orgId, input) {
    const group = input.op === "create" ? await groupNamed(db, orgId, str(input.name)) : undefined;
    return group ? `a department called ${group.name}` : null;
  },
  async resolve(ctx, _person, input) {
    const op = str(input.op);
    const lead = await leadOf(ctx, input.lead);
    const backup = await leadOf(ctx, input.backup);
    if (typeof lead === "string") return lead;
    if (typeof backup === "string") return backup;
    const look = {
      ...(str(input.name) ? { name: str(input.name) } : {}),
      ...(str(input.color) ? { color: str(input.color) } : {}),
      ...(str(input.icon) ? { icon: str(input.icon) } : {}),
      ...(lead ? { leadUserId: lead.id } : {}),
      ...(backup ? { backupUserId: backup.id } : {}),
    };
    // The rest of what its card shows: who leads and covers, and the mark it ends with.
    const more = (now = { color: "graphite", icon: "person" }) => ({
      ...(lead ? { lead: lead.name } : {}),
      ...(backup ? { backup: backup.name } : {}),
      ...(look.color || look.icon ? { color: look.color ?? now.color, icon: look.icon ?? now.icon } : {}),
    });
    const groups = await groupsOf(ctx.db, ctx.orgId);
    const taken = (name: string | undefined, self?: string) =>
      groups.find((g) => g.id !== self && g.name.trim().toLowerCase() === name?.trim().toLowerCase());
    if (op === "create") {
      if (!look.name) return "Say its name.";
      const same = taken(look.name);
      if (same) return `There is already a department called ${same.name}: use it.`;
      return { input: { op, ...look }, words: words({ name: look.name, variant: "create", ...more() }) };
    }
    const named = (name: string) => groups.filter((g) => g.name.trim().toLowerCase() === name.trim().toLowerCase());
    const twins = named(str(input.department));
    // Two of one name (made before names were unique), merged by naming it twice: the later goes into the first.
    if (
      op === "merge" &&
      twins.length === 2 &&
      named(str(input.into)).length === 2 &&
      twins[0] === named(str(input.into))[0]
    ) {
      const [into, from] = twins.sort((a, b) => a.position - b.position || +a.createdAt - +b.createdAt);
      if (into && from)
        return {
          input: { op, groupId: from.id, intoId: into.id },
          words: words({ name: from.name, into: into.name, variant: "merge" }),
        };
    }
    const group = oneNamed(groups, str(input.department), "department");
    if (typeof group === "string") return group;
    if (op === "merge") {
      const into = oneNamed(groups, str(input.into), "department");
      if (typeof into === "string") return into;
      if (into.id === group.id) return "Say another department to merge it into.";
      return {
        input: { op, groupId: group.id, intoId: into.id },
        words: words({ name: group.name, into: into.name, variant: "merge" }),
      };
    }
    if (look.name && taken(look.name, group.id))
      return `There is already a department called ${look.name}: merge into it instead.`;
    if (op === "delete")
      return { input: { op, groupId: group.id }, words: words({ name: group.name, variant: "delete" }) };
    if (Object.keys(look).length === 0) return "Say what changes: its name, color, icon, lead or backup.";
    return { input: { op, groupId: group.id, ...look }, words: words({ name: group.name, ...more(group) }) };
  },
  async run(deps, actorId, orgId, input) {
    const op = str(input.op);
    const { op: _, groupId: __, ...look } = input;
    if (op === "create") {
      const { name = "", color, icon, ...people } = look as Record<string, string>;
      await createAgentGroup(deps, actorId, orgId, { name, color, icon });
      const made = await groupNamed(deps.db, orgId, name);
      if (!made) throw new Error("department insert returned nothing");
      if (Object.keys(people).length) await updateAgentGroup(deps, actorId, orgId, made.id, people);
      return {
        target: { type: "workspace", id: made.id, title: made.name },
        words: words({ name: made.name, variant: "create" }),
        after: look,
      };
    }
    const group = (await groupsOf(deps.db, orgId)).find((g) => g.id === str(input.groupId));
    if (!group) throw new NotFoundError("The department is gone", "action.target_gone");
    if (op === "merge") {
      const into = (await groupsOf(deps.db, orgId)).find((g) => g.id === str(input.intoId));
      if (!into) throw new NotFoundError("The department is gone", "action.target_gone");
      await mergeAgentGroups(deps, actorId, orgId, group.id, into.id);
      return {
        target: { type: "workspace", id: into.id, title: into.name },
        words: words({ name: group.name, into: into.name, variant: "merge" }),
        final: true,
      };
    }
    if (op === "delete") {
      await deleteAgentGroup(deps, actorId, orgId, group.id);
      return {
        target: { type: "workspace", id: group.id, title: group.name },
        words: words({ name: group.name, variant: "delete" }),
        final: true,
      };
    }
    const before = pickOf(groupLook(group), look);
    if (same(before, look)) throw new AlreadySoError(`${group.name} already is like that`);
    await updateAgentGroup(deps, actorId, orgId, group.id, look as AgentGroupPatch);
    return {
      target: { type: "workspace", id: group.id, title: group.name },
      words: words({ name: group.name }),
      before,
      after: look,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const groups = await groupsOf(deps.db, a.orgId);
    const group = groups.find((g) => g.id === (str(obj(a.state).groupId) || a.targetId));
    if (obj(a.params).variant === "create") {
      if (direction === "redo") {
        const { name = "", color, icon, ...people } = obj(a.after) as Record<string, string>;
        await createAgentGroup(deps, actorId, a.orgId, { name, color, icon });
        const made = await groupNamed(deps.db, a.orgId, name);
        if (made && Object.keys(people).length) await updateAgentGroup(deps, actorId, a.orgId, made.id, people);
        return { groupId: made?.id };
      }
      if (!group) throw new NotFoundError("The department is gone", "action.target_gone");
      // Agents or channels moved into it since: deleting it would take them out.
      const [inIt] = await deps.db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.orgId, a.orgId), eq(agents.groupId, group.id)))
        .limit(1);
      const [channel] = await deps.db
        .select({ id: channels.id })
        .from(channels)
        .where(and(eq(channels.orgId, a.orgId), eq(channels.groupId, group.id)))
        .limit(1);
      if (inIt || channel) throw changedSince();
      await deleteAgentGroup(deps, actorId, a.orgId, group.id);
      return undefined;
    }
    const [from, to] = fromTo(a, direction);
    if (!group) throw new NotFoundError("The department is gone", "action.target_gone");
    if (!same(pickOf(groupLook(group), from), from)) throw changedSince();
    await updateAgentGroup(deps, actorId, a.orgId, group.id, to as AgentGroupPatch);
    return undefined;
  },
};

/** The catalog's department entry narrowed to making one: what every agent but the right hand has of the catalog. */
export const createDepartmentAction: WorkspaceAction = {
  ...departmentAction,
  does: `Create a department (Setor) of agents when a person asks for one, as them and never more. Names are unique: reuse one that exists. Changing, merging or deleting one is theirs to do in ${place("sectors")}. To move into it yourself: request_settings_change group.`,
  input: {
    type: "object",
    properties: { op: { enum: ["create"] }, ...DEPARTMENT_FIELDS },
    required: ["op", "name"],
    additionalProperties: false,
  },
};

// ── Channels ─────────────────────────────────────────────────────────────────

const CHANNEL = { type: "string", minLength: 1, maxLength: 81, description: "Its name, with or without #." };

const duplicateChannelAction: WorkspaceAction = {
  id: "duplicate_channel",
  does: "Duplicate a channel: a new one with its topic, privacy, roles' audience, sector, people and agents, without its messages.",
  input: {
    type: "object",
    properties: { channel: CHANNEL, name: { type: "string", minLength: 1, maxLength: 80 } },
    required: ["channel"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_channels",
  makes: () => true,
  async resolve(ctx, person, input) {
    const channel = await channelNamed(ctx, person, str(input.channel));
    if (typeof channel === "string") return channel;
    return {
      input: { channelId: channel.id, ...(str(input.name) ? { name: str(input.name).replace(/^#/, "") } : {}) },
      words: words({ channel: channel.name }),
    };
  },
  async run(deps, actorId, orgId, input) {
    const { channel } = await duplicateChannel(
      deps.db,
      actorId,
      orgId,
      str(input.channelId),
      str(input.name) ? { name: str(input.name) } : {},
      deps,
    );
    return {
      target: { type: "channel", id: channel.id, title: channel.name },
      words: words({ channel: channel.name }),
      after: { channelId: channel.id },
    };
  },
  // Undo archives the copy (its messages, if any, stay), Redo brings it back.
  async revert(deps, actorId, a, direction, changedSince) {
    const [row] = await deps.db
      .select({ archivedAt: channels.archivedAt, deletedAt: channels.deletedAt })
      .from(channels)
      .where(and(eq(channels.orgId, a.orgId), eq(channels.id, a.targetId)));
    if (!row || row.deletedAt) throw new NotFoundError("The channel is gone", "action.target_gone");
    if (Boolean(row.archivedAt) === (direction === "undo")) throw changedSince();
    if (direction === "undo") await archiveChannel(deps.db, actorId, a.orgId, a.targetId, deps);
    else await unarchiveChannel(deps.db, actorId, a.orgId, a.targetId, deps);
    return undefined;
  },
};

type MyOp = "join" | "leave" | "mute" | "unmute" | "pin" | "unpin";
const MY_OPS: readonly MyOp[] = ["join", "leave", "mute", "unmute", "pin", "unpin"];
const INVERSE: Record<MyOp, MyOp> = {
  join: "leave",
  leave: "join",
  mute: "unmute",
  unmute: "mute",
  pin: "unpin",
  unpin: "pin",
};

/** Whether `op` is already how things are for the person: nothing to do, and Undo's check. */
async function myOpDone(
  db: ActionDeps["db"],
  orgId: string,
  userId: string,
  channelId: string,
  op: MyOp,
  message: string,
) {
  if (op === "join" || op === "leave") {
    const [seat] = await db
      .select({ id: channelMembers.id })
      .from(channelMembers)
      .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.userId, userId)));
    return Boolean(seat) === (op === "join");
  }
  if (op === "mute" || op === "unmute") {
    const [read] = await db
      .select({ muted: channelReads.muted })
      .from(channelReads)
      .where(and(eq(channelReads.channelId, channelId), eq(channelReads.userId, userId)));
    return (read?.muted === true) === (op === "mute");
  }
  const [pin] = await db
    .select({ id: messagePins.messageId })
    .from(messagePins)
    .where(and(eq(messagePins.orgId, orgId), eq(messagePins.channelId, channelId), eq(messagePins.messageId, message)));
  return Boolean(pin) === (op === "pin");
}

async function doMyOp(deps: ActionDeps, userId: string, orgId: string, channelId: string, op: MyOp, message: string) {
  if (op === "join") return joinChannel(deps.db, userId, orgId, channelId, deps).then(() => undefined);
  if (op === "leave") return removeChannelMember(deps.db, userId, orgId, channelId, { userId }, deps);
  if (op === "mute" || op === "unmute")
    return setChannelMuted(deps.db, userId, orgId, channelId, op === "mute", deps.pubsub);
  if (op === "pin") return pinMessage(deps, userId, orgId, channelId, message).then(() => undefined);
  return unpinMessage(deps, userId, orgId, channelId, message);
}

/** The op a resolved input carries: leaving a private channel is `leave_private` (its card, as the app asks first). */
const myOpOf = (input: Record<string, unknown>): MyOp =>
  input.op === "leave_private" ? "leave" : (MY_OPS.find((o) => o === input.op) ?? "join");

const myChannelAction: WorkspaceAction = {
  id: "my_channel",
  does: "For the person themselves: join or leave a channel, mute or unmute it, or pin or unpin a message there (pinning shows it to everyone in the channel). Leaving a private one is a card: only someone in it can add them back.",
  input: {
    type: "object",
    properties: {
      channel: CHANNEL,
      op: { enum: [...MY_OPS] },
      message: idRef("The message's id (pin, unpin)."),
    },
    required: ["channel", "op"],
    additionalProperties: false,
  },
  mode: "now",
  cardOps: ["leave_private"],
  needs: null,
  self: true,
  async resolve(ctx, person, input) {
    const channel = await channelNamed(ctx, person, str(input.channel));
    if (typeof channel === "string") return channel;
    const op = MY_OPS.find((o) => o === input.op) ?? "join";
    if ((op === "pin" || op === "unpin") && !str(input.message)) return "Say which message (its id).";
    return {
      input: {
        channelId: channel.id,
        op: op === "leave" && channel.visibility !== "public" ? "leave_private" : op,
        ...(str(input.message) ? { message: str(input.message) } : {}),
      },
      words: words({ channel: channel.name, variant: op }),
    };
  },
  async run(deps, actorId, orgId, input) {
    const channelId = str(input.channelId);
    const op = myOpOf(input);
    const message = str(input.message);
    if (await myOpDone(deps.db, orgId, actorId, channelId, op, message))
      throw new AlreadySoError("It already is like that");
    const [row] = await deps.db.select({ name: channels.name }).from(channels).where(eq(channels.id, channelId));
    await doMyOp(deps, actorId, orgId, channelId, op, message);
    return {
      target: { type: "person", id: actorId },
      words: words({ channel: row?.name ?? "", variant: op }),
      after: { channelId, op, message },
      // Joining it again may be refused: nothing to put back.
      ...(input.op === "leave_private" ? { final: true } : {}),
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    if (actorId !== a.targetId) throw new ConflictError("Only who it was for undoes it", "action.not_undoable");
    const after = obj(a.after);
    const done = MY_OPS.find((o) => o === after.op) ?? "join";
    const op = direction === "undo" ? INVERSE[done] : done;
    const channelId = str(after.channelId);
    const message = str(after.message);
    if (await myOpDone(deps.db, a.orgId, actorId, channelId, op, message)) throw changedSince();
    await doMyOp(deps, actorId, a.orgId, channelId, op, message);
    return undefined;
  },
};

const followThreadAction: WorkspaceAction = {
  id: "follow_thread",
  does: "For the person themselves: follow a thread (its replies notify them) or stop following it.",
  input: {
    type: "object",
    properties: { thread: idRef("The id of the thread's first message."), on: { type: "boolean" } },
    required: ["thread", "on"],
    additionalProperties: false,
  },
  mode: "now",
  needs: null,
  self: true,
  async resolve(_ctx, _person, input) {
    return {
      input: { thread: str(input.thread), on: input.on === true },
      words: words({ variant: input.on === true ? "on" : "off" }),
    };
  },
  async run(deps, actorId, orgId, input) {
    const rootId = str(input.thread);
    const on = input.on === true;
    const [now] = await deps.db
      .select({ following: threadFollows.following })
      .from(threadFollows)
      .where(and(eq(threadFollows.rootMessageId, rootId), eq(threadFollows.userId, actorId)));
    if (now && now.following === on) throw new AlreadySoError("It already is like that");
    await setThreadFollow(deps, actorId, orgId, rootId, on);
    return {
      target: { type: "person", id: actorId },
      words: words({ variant: on ? "on" : "off" }),
      before: { following: now?.following ?? null },
      after: { thread: rootId, following: on },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    if (actorId !== a.targetId) throw new ConflictError("Only who it was for undoes it", "action.not_undoable");
    const rootId = str(obj(a.after).thread);
    const on = obj(a.after).following === true;
    const want = direction === "undo" ? !on : on;
    const [now] = await deps.db
      .select({ following: threadFollows.following })
      .from(threadFollows)
      .where(and(eq(threadFollows.rootMessageId, rootId), eq(threadFollows.userId, actorId)));
    if ((now?.following ?? false) === want) throw changedSince();
    await setThreadFollow(deps, actorId, a.orgId, rootId, want);
    return undefined;
  },
};

export const CHANNEL_ACTIONS: readonly WorkspaceAction[] = [
  departmentAction,
  duplicateChannelAction,
  myChannelAction,
  followThreadAction,
];
