import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, desc, eq, inArray, isNull, ne, notInArray, schema, sql } from "@agenteschat/db";
import { canTalkTo, managesRoutinesOf, speakerOf } from "./audience";
import { ValidationError } from "./errors";
import type { Membership } from "./organizations";
import { isRightHand } from "./right-hand";

const {
  agents,
  agentPlugins,
  approvals,
  auditLog,
  channelMembers,
  channels,
  dashboardWidgets,
  dashboards,
  issueAssignees,
  issues,
  routines,
} = schema;

/**
 * Who takes over what an agent leaves as it is archived (the archive dialog, ADR 0082's archive): another agent of the
 * team for each group, or null to leave it as archiving always did (routines paused, tasks unassigned, channels with
 * no one new).
 */
export interface ArchiveChoices {
  routines?: string | null;
  tasks?: string | null;
  channels?: string | null;
}

/** What an archive's handover did: how many of each group went to the chosen agent, and how many routines stayed. */
export interface ArchiveHandover {
  routines: number;
  routinesKept: number;
  tasks: number;
  channels: number;
}

/** Names a group lists, at most: the dialog says "and N more" for the rest. */
const NAMES = 3;
const CLOSED: ("done" | "canceled")[] = ["done", "canceled"];
/** The plugins that answer people outside the workspace, which stop with their agent. */
const SURFACES = ["telegram", "whatsapp"];

/**
 * The agents `actorId` may hand an agent's work to: in the team, not the right hand, ones whose routines they manage and
 * that they talk to. The best guess first (`suggested`): the same department, else the same role, else the same owner.
 */
async function successorsOf(db: Database, actorId: string, membership: Membership, from: typeof agents.$inferSelect) {
  const team = await db
    .select()
    .from(agents)
    .where(
      and(eq(agents.orgId, from.orgId), ne(agents.id, from.id), isNull(agents.archivedAt), isNull(agents.deletedAt)),
    )
    .orderBy(asc(agents.createdAt), asc(agents.name));
  const speaker = speakerOf(membership);
  const allowed = team.filter(
    (a) => !isRightHand(a) && managesRoutinesOf(a, actorId, membership) && canTalkTo(a, actorId, speaker),
  );
  const role = from.role.trim().toLowerCase();
  const rank = (a: (typeof allowed)[number]) =>
    from.groupId && a.groupId === from.groupId
      ? 0
      : role && a.role.trim().toLowerCase() === role
        ? 1
        : from.ownerUserId && a.ownerUserId === from.ownerUserId
          ? 2
          : 3;
  const sorted = [...allowed].sort((a, b) => rank(a) - rank(b));
  const best = sorted[0];
  return { ids: sorted.map((a) => a.id), suggested: best && rank(best) < 3 ? best.id : null };
}

/**
 * What depends on an agent, for the archive dialog: each group's count and a few names (only what anyone in the
 * workspace may read: public channels' names, tasks not limited to a conversation), and who may take over.
 */
export async function archiveImpact(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  membership: Membership,
) {
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)));
  if (!agent) throw new ValidationError("That agent does not exist in this organization");
  const open = and(eq(routines.orgId, orgId), eq(routines.agentId, agentId), eq(routines.active, true));
  const [routineRows, widgetRows, taskRows, channelRows, waiting, surfaces, successors] = await Promise.all([
    db
      .select({ name: routines.name })
      .from(routines)
      .where(and(open, isNull(routines.deletedAt)))
      .orderBy(asc(routines.nextRunAt), asc(routines.name)),
    db
      .select({
        board: sql<
          string | null
        >`case when ${dashboards.audience} = 'workspace' and ${dashboards.title} <> '' then ${dashboards.title} end`,
      })
      .from(dashboardWidgets)
      .innerJoin(dashboards, eq(dashboards.id, dashboardWidgets.dashboardId))
      .where(
        and(
          eq(dashboardWidgets.orgId, orgId),
          eq(dashboardWidgets.agentId, agentId),
          eq(dashboardWidgets.draft, false),
          isNull(dashboards.deletedAt),
        ),
      ),
    db
      .select({
        number: issues.number,
        title: issues.title,
        shared: sql<boolean>`${issues.channelId} is null and not ${issues.restricted}`,
      })
      .from(issueAssignees)
      .innerJoin(issues, eq(issues.id, issueAssignees.issueId))
      .where(
        and(
          eq(issueAssignees.orgId, orgId),
          eq(issueAssignees.assigneeType, "agent"),
          eq(issueAssignees.assigneeId, agentId),
          notInArray(issues.status, CLOSED),
        ),
      )
      .orderBy(asc(issues.number)),
    leftChannels(db, orgId, agentId),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(approvals)
      .where(and(eq(approvals.orgId, orgId), eq(approvals.agentId, agentId), eq(approvals.status, "pending"))),
    db
      .select({ plugin: agentPlugins.plugin, account: agentPlugins.account })
      .from(agentPlugins)
      .where(
        and(
          eq(agentPlugins.agentId, agentId),
          inArray(agentPlugins.plugin, SURFACES),
          inArray(agentPlugins.status, ["ready", "broken"]),
        ),
      ),
    successorsOf(db, actorId, membership, agent),
  ]);
  const publicName = (c: (typeof channelRows)[number]) => (c.visibility === "public" ? [c.name] : []);
  return {
    routines: { count: routineRows.length, names: routineRows.slice(0, NAMES).map((r) => r.name) },
    widgets: {
      count: widgetRows.length,
      boards: [...new Set(widgetRows.flatMap((w) => (w.board ? [w.board] : [])))].slice(0, NAMES),
    },
    tasks: {
      count: taskRows.length,
      items: taskRows
        .filter((t) => t.shared)
        .slice(0, NAMES)
        .map((t) => ({ number: t.number, title: t.title })),
    },
    channels: {
      count: channelRows.length,
      leads: channelRows
        .filter((c) => c.leads)
        .flatMap(publicName)
        .slice(0, NAMES),
      answers: channelRows
        .filter((c) => !c.leads)
        .flatMap(publicName)
        .slice(0, NAMES),
    },
    approvals: { count: Number(waiting[0]?.n ?? 0) },
    surfaces: surfaces.map((s) => ({ plugin: s.plugin, account: s.account })),
    successors: successors.ids,
    suggested: successors.suggested,
  };
}

/** The channels an agent leads or answers in without a mention: the ones its archive leaves without it. */
function leftChannels(db: Database, orgId: string, agentId: string) {
  return db
    .select({
      id: channels.id,
      name: channels.name,
      visibility: channels.visibility,
      leads: sql<boolean>`${channels.leadAgentId} is not distinct from ${agentId}::uuid`,
    })
    .from(channels)
    .leftJoin(channelMembers, and(eq(channelMembers.channelId, channels.id), eq(channelMembers.agentId, agentId)))
    .where(
      and(
        eq(channels.orgId, orgId),
        eq(channels.kind, "channel"),
        isNull(channels.archivedAt),
        isNull(channels.deletedAt),
        sql`(${channels.leadAgentId} = ${agentId}::uuid or ${channelMembers.autoReply} is true)`,
      ),
    )
    .orderBy(asc(channels.name));
}

/** Refuses an agent `actorId` may not hand `fromId`'s work to (`successorsOf`). */
export async function requireSuccessors(
  db: Database,
  actorId: string,
  membership: Membership,
  from: typeof agents.$inferSelect,
  choices: ArchiveChoices,
) {
  const asked = [choices.routines, choices.tasks, choices.channels].filter((id): id is string => Boolean(id));
  if (asked.length === 0) return;
  const { ids } = await successorsOf(db, actorId, membership, from);
  if (asked.some((id) => !ids.includes(id)))
    throw new ValidationError("Choose an agent of the team you can hand this to", "agent.archive_successor");
}

/**
 * Its open tasks handed to `toId`, in the same place on each (`toId` already on one: the archived agent just leaves
 * it). In the archive's transaction. Returns the tasks touched.
 */
export async function handTasksTo(tx: Database, orgId: string, fromId: string, toId: string): Promise<string[]> {
  const mine = and(
    eq(issueAssignees.orgId, orgId),
    eq(issueAssignees.assigneeType, "agent"),
    eq(issueAssignees.assigneeId, fromId),
    sql`exists (select 1 from ${issues} i where i.id = ${issueAssignees.issueId} and i.status not in ('done', 'canceled'))`,
  );
  const both = await tx
    .delete(issueAssignees)
    .where(
      and(
        mine,
        sql`exists (select 1 from ${issueAssignees} o where o.issue_id = ${issueAssignees.issueId}
          and o.assignee_type = 'agent' and o.assignee_id = ${toId})`,
      ),
    )
    .returning({ issueId: issueAssignees.issueId });
  const moved = await tx
    .update(issueAssignees)
    .set({ assigneeId: toId })
    .where(mine)
    .returning({ issueId: issueAssignees.issueId });
  return [...both, ...moved].map((r) => r.issueId);
}

/** A task an archive took the agent off, and its place among who has it: what bringing it back puts back. */
export interface DroppedTask {
  id: string;
  position: number;
}

/** Takes the archived agent off every task left (ADR 0188), keeping where it was for its unarchive. */
export async function dropFromTasks(tx: Database, orgId: string, agentId: string): Promise<DroppedTask[]> {
  const rows = await tx
    .delete(issueAssignees)
    .where(
      and(
        eq(issueAssignees.orgId, orgId),
        eq(issueAssignees.assigneeType, "agent"),
        eq(issueAssignees.assigneeId, agentId),
      ),
    )
    .returning({ id: issueAssignees.issueId, position: issueAssignees.position });
  return rows;
}

/**
 * Unarchived: back on the tasks its last archive took it off (its audit row keeps them), where it was on each. Tasks
 * handed to another agent then are not in that list. Returns the tasks touched.
 */
export async function restoreTasks(tx: Database, orgId: string, agentId: string): Promise<string[]> {
  const [last] = await tx
    .select({ details: auditLog.details })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, orgId),
        eq(auditLog.action, "agent.archived"),
        eq(auditLog.targetType, "agent"),
        eq(auditLog.targetId, agentId),
      ),
    )
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  const dropped = ((last?.details as { tasks?: DroppedTask[] } | undefined)?.tasks ?? []).filter(
    (t) => typeof t?.id === "string",
  );
  if (dropped.length === 0) return [];
  const still = await tx
    .select({ id: issues.id })
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        inArray(
          issues.id,
          dropped.map((t) => t.id),
        ),
      ),
    );
  const ids = new Set(still.map((r) => r.id));
  const back = dropped.filter((t) => ids.has(t.id));
  if (back.length === 0) return [];
  const rows = await tx
    .insert(issueAssignees)
    .values(
      back.map((t) => ({
        orgId,
        issueId: t.id,
        assigneeType: "agent",
        assigneeId: agentId,
        position: Number(t.position) || 0,
      })),
    )
    .onConflictDoNothing()
    .returning({ issueId: issueAssignees.issueId });
  return rows.map((r) => r.issueId);
}

/**
 * The channels it leads or answers in without a mention, handed to `toId`: it joins each, answering without a mention,
 * and leads the ones the archived agent led. Each step only where `actorId` may do it (`addChannelMember`,
 * `updateChannel`), in its own savepoint. Returns the channels `toId` took.
 */
export async function handChannelsTo(
  deps: { db: Database; pubsub?: PubSub },
  actorId: string,
  orgId: string,
  fromId: string,
  toId: string,
): Promise<number> {
  const { addChannelMember } = await import("./channels");
  const { updateChannel } = await import("./management");
  const options = deps.pubsub ? { pubsub: deps.pubsub } : {};
  let took = 0;
  for (const c of await leftChannels(deps.db, orgId, fromId)) {
    const joined = await deps.db
      .transaction(async (tx) => {
        await addChannelMember(
          tx as unknown as Database,
          actorId,
          orgId,
          c.id,
          { agentId: toId, autoReply: true },
          options,
        );
        return true;
      })
      .catch(() => false);
    if (!joined) continue;
    took++;
    if (c.leads)
      await deps.db
        .transaction((tx) =>
          updateChannel(tx as unknown as Database, actorId, orgId, c.id, { leadAgentId: toId }, options),
        )
        .catch(() => null);
  }
  return took;
}
