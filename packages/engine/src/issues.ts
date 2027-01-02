import { PERMISSION_TOOL, type PubSub } from "@agenteschat/adapters";
import { cutAtWord } from "@agenteschat/adapters/redact";
import {
  and,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { plainLine, plainLines } from "@agenteschat/ui/markdown";
import { getAgent } from "./agents";
import { audienceError, canTalkTo, speakerFor } from "./audience";
import { recordAudit } from "./audit";
import { runAuthorityById, runPerson, UUID } from "./authority";
import { callableAgents } from "./brakes";
import { requireChannelAccess } from "./channels";
import { traceHandOff } from "./consultations";
import { attributeSubject } from "./context/outcomes";
import { CORVUS_CONFERENCE_PROOF_SQL_RE, corvusDefaultCriteria, corvusReadyCriteria, corvusStrictTaskProofEnabled } from "./corvus";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import {
  publishChannelEvent,
  publishListChanged,
  publishMessageCreated,
  publishOrgEvent,
  publishUserEvent,
} from "./events";
import { cutText } from "./format";
import { pullRequestOf, samePullRequest } from "./git/repos";
import {
  assignedSql,
  assigneesNotIn,
  assigneesOf,
  assigneesOfIssue,
  cleanAssignees,
  dropAssignee,
  isAssigned,
  sameAssignees,
  setAssignees,
} from "./issue-assignees";
import { boardColumns, columnForMove, columnOf, topRank } from "./issue-columns";
import { type IssueProjectRef, projectForTask, projectsById } from "./issue-projects";
import type { IssueWorkMeta } from "./issue-work";
import {
  fileIdsOf,
  getMessage,
  insertMessage,
  type Message,
  type MessageView,
  messageView,
  postPersonMessage,
} from "./messages";
import { enqueueRunJob } from "./mission-runs";
import { quietNoticeSql } from "./notices";
import { notifyIssueChanged } from "./notification-producers";
import { can, getMembership, requireActiveMembership } from "./organizations";
import { enqueue } from "./outbox";
import { runReadOutsideById } from "./outside";
import { membersWhoMaySql } from "./permissions";
import { routineCreatorReader } from "./right-hand";
import { queueTaskCheck, queueTaskEnd, tellTaskEnd } from "./right-hand-follow";
import { fireRoutineEvent } from "./routines";
import { ACTIVE_RUN_STATUSES } from "./run-inbox";
import { pausedByAdminSql, pausedRowSql } from "./runs";
import { agentSearchChannels, enqueueIndex, registerDocumentBuilder } from "./search";
import {
  AUDIENCE_MAX,
  type Audience,
  admitTaskAgents,
  fileConversationReaderSql,
  taskForEveryoneSql,
  taskSeenSql,
} from "./task-access";
import {
  conversationMessageSql,
  ensureTaskConversation,
  type TaskConversationRef,
  type TaskConversationSummary,
  taskConversationSummaries,
  type WorkThreadRef,
} from "./task-conversation";
import { promptAnswer, promptPoll, toolDetail } from "./tool-detail";
import { syncWikiLinks, withWikiLinks } from "./wiki-links";
import { handOverWork, updatesThreadOf, type WorkRow, type WorkView, workThreadSql, workViews } from "./works";

const {
  issues,
  issueActivity,
  issueAssignees,
  issueCounters,
  issueProjects,
  channels,
  channelMembers,
  artifacts,
  agentConsultations,
  agentRuns,
  agentRunSteps,
  notifications,
  organizationMembers,
} = schema;

export type IssueStatus = "todo" | "in_progress" | "in_review" | "done" | "canceled";
export type IssuePriority = "low" | "normal" | "high";
export interface WorkActor {
  type: "person" | "agent";
  id: string;
}
export type IssueSource =
  | { type: "manual" }
  | { type: "message"; channelId: string; messageId: string }
  | { type: "agent"; agentId: string; workId?: string; channelId?: string; messageId?: string }
  | { type: "webhook"; provider: string };

/** An issue as the app shows it. */
export interface IssueView {
  id: string;
  number: number;
  title: string;
  description: string;
  status: IssueStatus;
  /** Its board column: always one of its stage. */
  columnId: string | null;
  /** Order inside the column, lowest first. */
  boardRank: number;
  priority: IssuePriority;
  /** Its one project (ADR 0171), or none. */
  project: IssueProjectRef | null;
  /** Who has it (ADR 0188), in order: people and agents. The first agent answers what names nobody in its conversation. */
  assignees: WorkActor[];
  labels: string[];
  dueDate: string | null;
  /** `doneBy`: who checked it (an agent shows its face next to it). */
  criteria: { id: string; text: string; done: boolean; doneBy?: WorkActor | null }[];
  createdBy: WorkActor;
  source: IssueSource;
  channelId: string | null;
  /** Who sees it besides administrators (ADR 0151). */
  audience: IssueAudience;
  /** The issue this one is a sub-issue of. */
  parentIssueId: string | null;
  /**
   * "Depois de": the task this one waits on; its agent starts on its own when that one is done. `title` only where
   * whoever sees this task sees that one too.
   */
  after: { id: string; number: number; title: string | null; status: IssueStatus } | null;
  /** `state`: how it ended on GitHub, once the server heard; none while it is open. */
  pullRequests: { number: number; url: string; openedBy: WorkActor | null; state?: "merged" | "closed" }[];
  /** The GitHub issue or pull request it is about: only a link, nothing syncs. */
  githubUrl: string | null;
  artifacts: { id: string; title: string; createdBy: WorkActor }[];
  /** Visible open work linked to this task by a handoff or a child assignment. */
  downstream?: {
    number: number;
    title: string;
    agentId: string;
    state: "running" | "waiting_approval" | "waiting_input" | "in_review";
  }[];
  /** An assigned agent's work on it, from its runs (null: only people have it, nobody, or it is closed). */
  work: IssueWork | null;
  /** Long work stopped on something (ADR 0121 §4): a badge, the card stays in its stage. */
  blocked: { reason: string; since: string; text?: string } | null;
  /** The agent's background work this card tracks (its plan, last update and line), newest. */
  backgroundWork: WorkView | null;
  /** Its conversation (ADR 0145), once someone wrote or opened it: replies, who took part, an agent at work. */
  conversation: TaskConversationSummary | null;
  /** Nobody touched it for `IDLE_AFTER_DAYS` and nothing holds it (`idleSql`): when it last changed. */
  idleSince: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Who sees a task (ADR 0151): the workspace, or some people. `channelId`: those people are whoever is in that
 * conversation now, DM or private channel, so someone who joins it sees the task and someone who leaves it doesn't.
 */
export interface IssueAudience {
  mode: "everyone" | "people";
  userIds: string[];
  channelId: string | null;
}

/**
 * What an assigned agent is doing on an issue, derived from its runs (never
 * a status the agent sets): `running` / `waiting_approval` / `waiting_input`
 * while a linked run is alive; `stalled` when the issue is in progress with
 * an agent and no run is alive (it ended, failed or was stopped). With several
 * agents on it, the one whose run is alive, else the one whose run is the latest.
 */
export interface IssueWork {
  agentId: string;
  runId: string | null;
  state: "running" | "waiting_approval" | "waiting_input" | "stalled";
  /** The live run is a routine's: stopped, it can't be continued. */
  background?: true;
  /** When the live run started, or when the work stopped (stalled). */
  since: string;
  /**
   * The run's last tool calls, oldest first (safe labels only: built-in details, no connector inputs). A permission
   * check also says when its command was refused or still waits on a person (`outcome`).
   */
  steps: { tool: string; detail?: string; at: string; outcome?: "refused" | "waiting" }[];
  /** Stalled: how the last run ended, when it did not finish on its own. */
  reason?: "failed" | "canceled" | "budget";
}

/** One issue with its sub-issues. */
export interface IssueDetailView extends IssueView {
  subIssues: { id: string; number: number; title: string; status: IssueStatus; assignees: WorkActor[] }[];
}

export interface IssueActivityView {
  id: string;
  kind: "comment" | "event";
  author: WorkActor;
  text: string;
  event?: string;
  /** An event in the app's words (`issues.event.{textCode}`), with its params; `text` is the English fallback. */
  textCode?: string;
  textParams?: Record<string, string>;
  /** An `assigned` event: who was put on the task, or taken off it (`textCode` `unassigned`). */
  assignee?: WorkActor;
  /** The system moved it on its own (status follows the agent's runs and PRs). */
  auto?: boolean;
  /** Files attached to a comment (Drive files; they are linked to the issue too). */
  attachments?: { id: string; title: string }[];
  createdAt: string;
}

export interface IssueInput {
  title: string;
  description?: string;
  criteria?: string[];
  assignees?: WorkActor[];
  priority?: IssuePriority;
  dueDate?: string | null;
  labels?: string[];
  githubUrl?: string | null;
  projectId?: string | null;
}

export type IssuePatch = Partial<{
  title: string;
  description: string;
  status: IssueStatus;
  /** A board column: the issue takes that column's stage. */
  columnId: string;
  boardRank: number;
  priority: IssuePriority;
  /** The whole list, in order: whoever is left out leaves the task. */
  assignees: WorkActor[];
  dueDate: string | null;
  labels: string[];
  /** Null takes it out of its project. */
  projectId: string | null;
  /** Null removes it. */
  githubUrl: string | null;
  /** "Depois de": the task this one waits on; null takes the order off. */
  afterIssueId: string | null;
  /**
   * The whole list of acceptance criteria, in order: an `id` keeps that criterion (and whether it is checked), one
   * without is new, and a criterion left out is removed.
   */
  criteria: { id?: string; text: string }[];
}>;

/** Who acts: a person, or an agent during a run (it sees what its channel lets it see). */
export type IssueActor = { type: "person"; userId: string } | AgentActor;
/** `runId`: the run acting (links the run to the issue it touches). */
type AgentActor = { type: "agent"; agentId: string; channelId: string; runId?: string };

type IssueRow = typeof issues.$inferSelect;
/** The columns that say who sees a task. */
type TaskScope = Pick<IssueRow, "channelId" | "restricted" | "audienceUserIds">;
/** What an agent's reach also reads of a task: with its `id`, whether the agent is assigned to it. */
type TaskRef = TaskScope & Partial<Pick<IssueRow, "id" | "conversationChannelId">>;

const WORKSPACE_SCOPE: TaskScope = { channelId: null, restricted: false, audienceUserIds: [] };

const STATUSES: readonly IssueStatus[] = ["todo", "in_progress", "in_review", "done", "canceled"];
const PRIORITIES: readonly IssuePriority[] = ["low", "normal", "high"];
const STATUS_WORDS: Record<IssueStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  canceled: "Canceled",
};

const actorOf = (a: IssueActor): WorkActor =>
  a.type === "person" ? { type: "person", id: a.userId } : { type: "agent", id: a.agentId };

function checkDate(d: string | null | undefined) {
  if (d === undefined || d === null) return d;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) {
    throw new ValidationError("dueDate must be YYYY-MM-DD");
  }
  return d;
}

function cleanLabels(labels: string[] | undefined) {
  if (!labels) return undefined;
  return [...new Set(labels.map((l) => l.trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 20);
}

const peopleOf = (list: readonly WorkActor[]) => list.filter((a) => a.type === "person").map((a) => a.id);
const agentsOf = (list: readonly WorkActor[]) => list.filter((a) => a.type === "agent").map((a) => a.id);

/** `scope`: who sees the task, which a person assigned to it must be among. */
async function checkAssignees(
  db: Database,
  orgId: string,
  list: readonly WorkActor[],
  scope: TaskScope = WORKSPACE_SCOPE,
) {
  for (const a of list) await checkAssignee(db, orgId, a, scope);
}

async function checkAssignee(db: Database, orgId: string, a: WorkActor, scope: TaskScope) {
  if (a.type === "agent") {
    const agent = await getAgent(db, orgId, a.id);
    if (!agent || agent.archivedAt) throw new ValidationError("That agent does not exist in this organization");
  } else if (!(await getMembership(db, a.id, orgId))) {
    throw new ValidationError("That person is not a member of this organization");
  } else if (!(await personSees(db, a.id, orgId, scope))) {
    throw new ValidationError(
      "That person can't see this task. Add them to who sees it first",
      "issue.assignee_outside",
    );
  }
}

/**
 * What a task made from `channelId` is limited to: the people of a DM or a private channel (`tiedTo`); from a task's
 * own conversation (`scope`), whoever sees that task; from a live file's conversation (ADR 0199), where the file lives
 * (a file of the Drive itself, its maker: ADR 0157 amendment 2026-11-17). Nothing where the whole workspace may see
 * it: a public channel, a file shared with everyone, and a room no person reads (a routine's), whose task would
 * otherwise be nobody's.
 */
async function conversationOf(
  db: Database,
  orgId: string,
  channelId: string,
  depth = 0,
): Promise<{ tiedTo: string | null; scope: TaskScope | null }> {
  const [file] = await db
    .select({
      channelId: schema.artifacts.channelId,
      share: schema.artifacts.share,
      createdByType: schema.artifacts.createdByType,
      createdById: schema.artifacts.createdById,
    })
    .from(schema.artifacts)
    .where(and(eq(schema.artifacts.orgId, orgId), eq(schema.artifacts.conversationChannelId, channelId)));
  if (file) {
    if (file.share === "everyone") return { tiedTo: null, scope: null };
    if (!file.channelId) {
      const maker = file.createdByType === "person" ? [file.createdById] : [];
      return { tiedTo: null, scope: { channelId: null, restricted: true, audienceUserIds: maker } };
    }
    // Files made in each other's conversations go a few levels at most; past them, tied to the conversation itself.
    return depth < 4 ? conversationOf(db, orgId, file.channelId, depth + 1) : { tiedTo: channelId, scope: null };
  }
  const [row] = await db
    .select({
      kind: channels.kind,
      visibility: channels.visibility,
      taskChannelId: issues.channelId,
      restricted: issues.restricted,
      audienceUserIds: issues.audienceUserIds,
      people: sql<boolean>`exists (select 1 from ${channelMembers} cm
        where cm.channel_id = ${channels.id} and cm.user_id is not null)`,
    })
    .from(channels)
    .leftJoin(issues, eq(issues.conversationChannelId, channels.id))
    .where(and(eq(channels.id, channelId), eq(channels.orgId, orgId)));
  if (row?.kind === "task")
    return {
      tiedTo: row.taskChannelId,
      scope: {
        channelId: row.taskChannelId,
        restricted: row.restricted === true,
        audienceUserIds: row.audienceUserIds ?? [],
      },
    };
  const open = !row?.people || (row.kind === "channel" && row.visibility === "public");
  return { tiedTo: open ? null : channelId, scope: null };
}

/**
 * The columns for a chosen audience. "Only me" is a list of one. Who chooses stays in it unless they're an
 * administrator, who sees it anyway, and the people assigned to the task stay too: taking it from them is a surprise.
 */
async function chosenScope(
  db: Database,
  actor: IssueActor,
  orgId: string,
  audience: Audience,
  assigned: string[],
): Promise<TaskScope> {
  if (audience.mode === "everyone") return WORKSPACE_SCOPE;
  const membership = actor.type === "person" ? await getMembership(db, actor.userId, orgId) : null;
  const self = actor.type === "person" && !(membership && can(membership, "administrator")) ? [actor.userId] : [];
  const wanted = [...new Set([...self, ...assigned, ...audience.userIds])].slice(0, AUDIENCE_MAX);
  const members = wanted.length
    ? await db
        .select({ id: organizationMembers.userId })
        .from(organizationMembers)
        .where(and(eq(organizationMembers.orgId, orgId), inArray(organizationMembers.userId, wanted)))
    : [];
  if (members.length === 0) throw new ValidationError("Choose who sees it", "issue.audience_empty");
  return { channelId: null, restricted: true, audienceUserIds: members.map((m) => m.id).sort() };
}

/**
 * Asked to implement an issue, an agent works on it in the requester's DM (`dmId`): from there it sees the
 * issue when that person can see its channel (`channelId`, an SQL expression).
 */
const seenFromDmSql = (orgId: string, dmId: string, channelId: SQL) => sql`exists (select 1
    from ${channelMembers} dm_m join ${channels} dm on dm.id = dm_m.channel_id and dm.kind = 'dm'
    where dm_m.channel_id = ${dmId}::uuid and dm_m.org_id = ${orgId}::uuid and dm_m.user_id is not null
      and exists (select 1 from ${channelMembers} cm2 where cm2.channel_id = ${channelId} and cm2.user_id = dm_m.user_id))`;

/** Whether a person is in a conversation, which for a public channel is everyone. */
async function inConversation(db: Database, userId: string, orgId: string, channelId: string) {
  const [row] = await db
    .select({ visibility: channels.visibility, kind: channels.kind, memberId: channelMembers.id })
    .from(channels)
    .leftJoin(channelMembers, and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, userId)))
    .where(and(eq(channels.id, channelId), eq(channels.orgId, orgId)));
  return !!row && (row.memberId !== null || (row.visibility === "public" && row.kind === "channel"));
}

/** Whether a person sees a task (ADR 0151). Mirrors `taskSeenSql`. */
async function personSees(db: Database, userId: string, orgId: string, t: TaskScope) {
  if (t.restricted ? t.audienceUserIds.includes(userId) : !t.channelId) return true;
  const membership = await getMembership(db, userId, orgId);
  if (membership && can(membership, "administrator")) return true;
  return !t.restricted && !!t.channelId && inConversation(db, userId, orgId, t.channelId);
}

/** An agent's own reach, whoever it works for: what it may list in any conversation of its own. */
async function agentReaches(db: Database, actor: AgentActor, orgId: string, t: TaskRef) {
  if (!t.restricted && !t.channelId) return true;
  if (t.conversationChannelId && actor.channelId === t.conversationChannelId) return true;
  const assigned = async () => !!t.id && (await isAssigned(db, t.id, { type: "agent", id: actor.agentId }));
  if (t.restricted) {
    if (!(await assigned())) return false;
    const [row] = rowsOf<{ yes: boolean | string }>(
      await db.execute(sql`select exists (select 1
        from ${channelMembers} dm_m join ${channels} dm on dm.id = dm_m.channel_id and dm.kind = 'dm'
        where dm_m.channel_id = ${actor.channelId}::uuid and dm_m.org_id = ${orgId}::uuid
          and dm_m.user_id = any(${`{${t.audienceUserIds.join(",")}}`}::text[])) as yes`),
    );
    return row?.yes === true || row?.yes === "t";
  }
  const channelId = t.channelId as string;
  if ((await agentSearchChannels(db, orgId, actor.agentId, actor.channelId, actor.runId)).includes(channelId))
    return true;
  // In a task's conversation, an agent of the place it's tied to reads what's tied there (a step made here). One
  // assigned from outside reaches its own task only.
  const [sibling] = await db
    .select({ id: issues.id })
    .from(issues)
    .innerJoin(channelMembers, and(eq(channelMembers.channelId, channelId), eq(channelMembers.agentId, actor.agentId)))
    .where(and(eq(issues.conversationChannelId, actor.channelId), eq(issues.channelId, channelId)));
  if (sibling) return true;
  if (!(await assigned())) return false;
  const [row] = rowsOf<{ yes: boolean | string }>(
    await db.execute(sql`select ${seenFromDmSql(orgId, actor.channelId, sql`${channelId}::uuid`)} as yes`),
  );
  return row?.yes === true || row?.yes === "t";
}

export async function rightHandPrivateBoardOwner(
  db: Database,
  orgId: string,
  agentId: string,
  channelId: string,
): Promise<string | null> {
  const [agent] = await db
    .select({ builtin: schema.agents.builtin, ownerUserId: schema.agents.ownerUserId })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)));
  const ownerId = agent?.builtin === "right_hand" ? agent.ownerUserId : null;
  if (!ownerId) return null;
  const [ch] = await db
    .select({ kind: channels.kind, visibility: channels.visibility })
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.id, channelId)));
  if (!ch || (ch.kind === "channel" && ch.visibility === "public")) return null;
  const [other] = await db
    .select({ userId: channelMembers.userId })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.orgId, orgId),
        eq(channelMembers.channelId, channelId),
        sql`${channelMembers.userId} is not null and ${channelMembers.userId} <> ${ownerId}`,
      ),
    )
    .limit(1);
  return other ? null : ownerId;
}

/**
 * The person an agent's run reads tasks for (ADR 0151): the one behind it, else the creator of a routine that reports
 * to their own DM with this agent alone (`routineCreatorReader`), while they are still a member.
 */
async function runReader(db: Database, orgId: string, actor: AgentActor) {
  const person = await runPerson(db, orgId, actor.runId);
  if (person) return person;
  const creator = await routineCreatorReader(db, orgId, actor.agentId, actor.runId);
  return creator && (await getMembership(db, creator, orgId)) ? creator : null;
}

/** By id, an agent working for a person also reaches what that person reaches (ADR 0151). */
export async function canSee(db: Database, actor: IssueActor, orgId: string, t: TaskRef) {
  if (actor.type === "person") return personSees(db, actor.userId, orgId, t);
  if (await agentReaches(db, actor, orgId, t)) return true;
  const person = await runReader(db, orgId, actor);
  if (person !== null && (await personSees(db, person, orgId, t))) return true;
  const owner = await rightHandPrivateBoardOwner(db, orgId, actor.agentId, actor.channelId);
  return owner !== null && personSees(db, owner, orgId, t);
}

/**
 * Of `ids`, the tasks an agent may list in its run's conversation for `person`: what it says reaches everyone there,
 * so everyone there must see them. Never in a public channel, read by the whole workspace.
 */
async function seenByConversation(db: Database, person: string | null, channelId: string, ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`select t.id from ${issues} t join ${channels} c on c.id = ${channelId}::uuid
      where t.id = any(${`{${ids.join(",")}}`}::uuid[]) and c.kind <> 'task'
        and not (c.kind = 'channel' and c.visibility = 'public')
        ${person ? sql`and ${taskSeenSql("t", sql`${person}::text`)}` : sql``}
        and not exists (select 1 from ${channelMembers} h where h.channel_id = c.id and h.user_id is not null
          and not ${taskSeenSql("t", sql`h.user_id`)})
        -- A live file's conversation has no people in it: whoever reads the file reads it (ADR 0199).
        and not (c.kind = 'file' and exists (select 1 from organization_members fh where fh.org_id = c.org_id
          and ${fileConversationReaderSql(sql`c.id`, sql`fh.user_id`)} and not ${taskSeenSql("t", sql`fh.user_id`)}))`),
  );
  return new Set(rows.map((r) => r.id));
}

/**
 * Whether what an agent says of a task may name it in a conversation: its own, or one where everyone sees it. A task
 * for the workspace goes anywhere.
 */
export async function nameableIn(db: Database, channelId: string, task: IssueView) {
  if (task.audience.mode === "everyone" || task.conversation?.channelId === channelId) return true;
  return (await seenByConversation(db, null, channelId, [task.id])).has(task.id);
}

async function requireOrgMember(db: Database, actor: IssueActor, orgId: string) {
  if (actor.type !== "person") return null;
  const membership = await requireActiveMembership(db, actor.userId, orgId);
  return membership;
}

const LIVE_RUN = new Set(["queued", "running", "waiting_approval", "waiting_input"]);
const OPEN_FOR_WORK = new Set<IssueStatus>(["todo", "in_progress", "in_review"]);
const STEPS_SHOWN = 8;

/**
 * The assigned agents' work on these issues: the linked run among them that is alive, else their latest, and its last
 * tool calls. One agent's finished run never hides another's that is still going.
 */
async function workOf(
  db: Database,
  rows: IssueRow[],
  assignees: Map<string, WorkActor[]>,
): Promise<Map<string, IssueWork>> {
  const out = new Map<string, IssueWork>();
  const firstAgent = (r: IssueRow) => agentsOf(assignees.get(r.id) ?? [])[0];
  const withAgent = rows.filter((r) => firstAgent(r) && OPEN_FOR_WORK.has(r.status));
  if (withAgent.length === 0) return out;
  const latest = await db
    .selectDistinctOn([agentRuns.issueId], {
      id: agentRuns.id,
      issueId: agentRuns.issueId,
      agentId: agentRuns.agentId,
      status: agentRuns.status,
      paused: pausedByAdminSql,
      background: agentRuns.background,
      error: agentRuns.error,
      createdAt: agentRuns.createdAt,
      startedAt: agentRuns.startedAt,
      finishedAt: agentRuns.finishedAt,
      updatedAt: agentRuns.updatedAt,
    })
    .from(agentRuns)
    // A run of an agent that no longer has the issue (it changed hands) is nobody's work on it.
    .innerJoin(
      issueAssignees,
      and(
        eq(issueAssignees.issueId, agentRuns.issueId),
        eq(issueAssignees.assigneeType, "agent"),
        sql`${issueAssignees.assigneeId} = ${agentRuns.agentId}::text`,
      ),
    )
    .where(
      inArray(
        agentRuns.issueId,
        withAgent.map((r) => r.id),
      ),
    )
    .orderBy(
      agentRuns.issueId,
      desc(inArray(agentRuns.status, ["queued", "running", "waiting_approval", "waiting_input"])),
      desc(agentRuns.createdAt),
    );
  const runOf = new Map(latest.map((r) => [r.issueId ?? "", r]));
  const runIds = latest.map((r) => r.id);
  const steps = runIds.length
    ? await db
        .select({
          runId: agentRunSteps.runId,
          kind: agentRunSteps.kind,
          data: agentRunSteps.data,
          createdAt: agentRunSteps.createdAt,
        })
        .from(agentRunSteps)
        .where(
          and(
            inArray(agentRunSteps.runId, runIds),
            or(
              eq(agentRunSteps.kind, "tool_call"),
              and(eq(agentRunSteps.kind, "tool_result"), sql`${agentRunSteps.data}->>'name' = ${PERMISSION_TOOL}`),
            ),
          ),
        )
        .orderBy(asc(agentRunSteps.seq))
    : [];
  // A permission check's answer, by its call: refused, or waiting on a person until the runner's asking again brings
  // the person's answer (by its request: Claude Code may ask twice while the card is open).
  const answers = new Map(
    steps.flatMap((st) =>
      st.kind === "tool_result" ? [[st.data.toolUseId, promptAnswer(String(st.data.content ?? ""))] as const] : [],
    ),
  );
  const waiting = new Map<string, IssueWork["steps"]>();
  const stepsOf = new Map<string, IssueWork["steps"]>();
  for (const st of steps) {
    const name = st.kind === "tool_call" && typeof st.data.name === "string" ? st.data.name : "";
    const input = st.data.input as Record<string, unknown> | undefined;
    // A call in a person's own connection is theirs alone, and one task view goes to every reader of the task.
    if (!name || st.data.personal === true) continue;
    const answer = name === PERMISSION_TOOL ? answers.get(st.data.toolUseId) : undefined;
    if (promptPoll(name, input)) {
      for (const asked of answer?.behavior ? (waiting.get(String(input?.request_id)) ?? []) : []) {
        if (answer?.behavior === "deny") asked.outcome = "refused";
        else delete asked.outcome;
      }
      continue;
    }
    const detail = toolDetail(name, input);
    const outcome = answer?.behavior === "deny" ? "refused" : answer?.status === "pending" ? "waiting" : null;
    const step: IssueWork["steps"][number] = {
      tool: name,
      ...(detail ? { detail } : {}),
      at: st.createdAt.toISOString(),
      ...(outcome ? { outcome } : {}),
    };
    if (outcome === "waiting" && answer?.request_id)
      waiting.set(answer.request_id, [...(waiting.get(answer.request_id) ?? []), step]);
    const list = stepsOf.get(st.runId) ?? [];
    list.push(step);
    stepsOf.set(st.runId, list);
  }
  for (const r of withAgent) {
    const mine = runOf.get(r.id);
    const agentId = mine?.agentId ?? (firstAgent(r) as string);
    const runSteps = mine ? (stepsOf.get(mine.id) ?? []).slice(-STEPS_SHOWN) : [];
    if (mine && LIVE_RUN.has(mine.status)) {
      out.set(r.id, {
        agentId,
        runId: mine.id,
        // Paused with every other agent, it waits on nobody's answer.
        state:
          mine.status === "waiting_approval" || (mine.status === "waiting_input" && !mine.paused)
            ? mine.status
            : "running",
        ...(mine.background ? { background: true as const } : {}),
        since: (mine.startedAt ?? mine.createdAt).toISOString(),
        steps: runSteps,
      });
      continue;
    }
    // Committed but not running: in progress with an agent, nothing alive.
    if (r.status !== "in_progress") continue;
    const reason =
      mine?.status === "canceled"
        ? ("canceled" as const)
        : mine?.status === "failed"
          ? mine.error === "budget_exceeded"
            ? ("budget" as const)
            : ("failed" as const)
          : undefined;
    out.set(r.id, {
      agentId,
      runId: mine?.id ?? null,
      state: "stalled",
      since: (mine ? (mine.finishedAt ?? mine.updatedAt) : r.updatedAt).toISOString(),
      steps: runSteps,
      ...(reason ? { reason } : {}),
    });
  }
  return out;
}

/** Only a visible handoff from this exact task conversation or an explicit subtask counts.
 * An open status alone is insufficient for execution. Review is a separate, non-running state. */
async function downstreamOf(db: Database, rows: IssueRow[], work: Map<string, IssueWork>, reader?: string) {
  type Item = NonNullable<IssueView["downstream"]>[number];
  const out = new Map<string, Item[]>();
  const parents = rows.filter((r) => work.get(r.id)?.state === "stalled" && !work.get(r.id)?.reason && !r.blocked);
  if (!reader || !parents.length) return out;
  const ids = parents.map((p) => p.id);
  const links = rowsOf<Item & { parent: string }>(
    await db.execute(sql`
    with parents as (
      select id, org_id, conversation_channel_id from issues where id = any(${`{${ids.join(",")}}`}::uuid[])
    ), links as (
      select p.id as parent, c.id as child from parents p join issues c on c.parent_issue_id=p.id and c.org_id=p.org_id
      union
      -- One issue_id probe for each open task ("offset 0" keeps it that way): no index leads with
      -- channel_id, and asked from there this read every workspace's finished works.
      select p.id, o.id from issues o
        cross join lateral (
          select w.org_id, w.channel_id from agent_works w
          where w.issue_id=o.id and w.how='handed' and w.status in ('live','queued','done') offset 0
        ) w
        join parents p on p.org_id=w.org_id and p.conversation_channel_id=w.channel_id
      where o.org_id=${parents[0]?.orgId}::uuid and o.status in ('todo','in_progress','in_review') and o.blocked is null
    )
    select l.parent, c.number, c.title, owner.assignee_id as "agentId",
      case when owner.status in ('waiting_input','waiting_approval') and not owner.paused then owner.status::text
        when owner.status is not null then 'running' else 'in_review' end as state
    from links l join issues c on c.id=l.child
    join lateral (
      select ia.assignee_id, r.status, coalesce(${pausedRowSql}, false) as paused from issue_assignees ia
      left join agent_runs r on r.issue_id=ia.issue_id and r.agent_id::text=ia.assignee_id
        and r.status in ('running','queued','waiting_input','waiting_approval')
      where ia.issue_id=c.id and ia.assignee_type='agent'
      order by r.created_at desc nulls last, ia.position, ia.assignee_id limit 1
    ) owner on true
    where c.org_id=${parents[0]?.orgId}::uuid and c.id<>l.parent and c.blocked is null
      and (c.status='in_review' or (c.status in ('in_progress','todo') and owner.status is not null))
      and ${taskSeenSql("c", sql`${reader}::text`)}
    order by c.number
  `),
  );
  for (const { parent, ...link } of links) {
    const items = out.get(parent) ?? [];
    items.push(link);
    out.set(parent, items);
  }
  return out;
}

/** Days without a change after which an open task counts as idle. */
export const IDLE_AFTER_DAYS = 30;

/**
 * Nobody touched the open task `alias` for `IDLE_AFTER_DAYS`: no change to it and nothing said in its conversation or
 * in the thread of its newest work, where it goes on (ADR 0334), whoever may read that thread. One that something holds
 * isn't idle: its work stopped on something, an agent of it at work or stopped halfway (its card says since when), an
 * open sub-task or the task it waits on, or the criterion or the other pull request a merge left it in review for,
 * while that is still open (`openOnTask`).
 */
function idleSql(alias: string): SQL {
  const t = sql.raw(alias);
  const cutoff = sql.raw(`now() - interval '${IDLE_AFTER_DAYS} days'`);
  return sql`(${t}.status not in ('done', 'canceled') and ${t}.updated_at < ${cutoff} and ${t}.blocked is null
    and not exists (select 1 from ${schema.messages} m where ${conversationMessageSql(t)} and m.created_at >= ${cutoff})
    and not exists (select 1 from (select * from ${schema.agentWorks} n where n.org_id = ${t}.org_id
        and n.issue_id = ${t}.id order by n.created_at desc limit 1) w
      join ${schema.messages} m on m.org_id = w.org_id and m.channel_id = w.channel_id
        and m.thread_id = ${workThreadSql(sql`w`)}
      where m.created_at >= ${cutoff} and m.deleted_at is null and not ${quietNoticeSql(sql`m.meta`)})
    and not (${t}.status = 'in_progress' and exists (select 1 from ${issueAssignees} ia
      where ia.issue_id = ${t}.id and ia.assignee_type = 'agent'))
    and not exists (select 1 from ${agentRuns} r where r.org_id = ${t}.org_id
      and r.status in ('queued', 'running', 'waiting_approval', 'waiting_input')
      and (r.issue_id = ${t}.id or r.channel_id = ${t}.conversation_channel_id))
    and not exists (select 1 from ${schema.agentWorks} w where w.org_id = ${t}.org_id and w.issue_id = ${t}.id
      and w.status in ('queued', 'live'))
    and not exists (select 1 from ${issues} o where o.org_id = ${t}.org_id and o.status not in ('done', 'canceled')
      and (o.parent_issue_id = ${t}.id or o.id = ${t}.after_issue_id))
    and not (${t}.status = 'in_review' and (${t}.criteria @> '[{"done":false}]'
      or jsonb_path_exists(${t}.pull_requests, '$[*] ? (!exists(@.state))')) and ${heldAtMergeSql(sql`${t}.id`)}))`;
}

/** Which of these tasks are idle: nothing is asked of the database when none is old enough. */
async function idleAmong(db: Database, rows: IssueRow[]): Promise<Set<string>> {
  const cutoff = Date.now() - IDLE_AFTER_DAYS * 86_400_000;
  const old = rows.filter((r) => OPEN_FOR_WORK.has(r.status) && r.updatedAt.getTime() < cutoff).map((r) => r.id);
  if (old.length === 0) return new Set();
  const idle = await db
    .select({ id: issues.id })
    .from(issues)
    .where(and(inArray(issues.id, old), idleSql("issues")));
  return new Set(idle.map((r) => r.id));
}

/** `reader`: who reads them, for what only they may get (`backgroundWorksOf`). */
async function views(db: Database, rows: IssueRow[], reader?: string): Promise<IssueView[]> {
  const assignees = await assigneesOf(
    db,
    rows.map((r) => r.id),
  );
  const [work, { works, conversations }, idle] = await Promise.all([
    workOf(db, rows, assignees),
    backgroundWorksOf(db, rows, reader).then(async ({ works, threads }) => ({
      works,
      conversations: await taskConversationSummaries(db, rows, threads),
    })),
    idleAmong(db, rows),
  ]);
  const ids = [...new Set(rows.flatMap((r) => r.artifactIds))];
  const files = ids.length
    ? await db
        .select({ id: artifacts.id, title: artifacts.title, type: artifacts.createdByType, by: artifacts.createdById })
        .from(artifacts)
        .where(and(inArray(artifacts.id, ids), isNull(artifacts.deletedAt)))
    : [];
  const byId = new Map(files.map((f) => [f.id, f]));
  const orgId = rows[0]?.orgId;
  const afterIds = [...new Set(rows.flatMap((r) => (r.afterIssueId ? [r.afterIssueId] : [])))];
  const [columns, tied, projects, waitedOn, downstream] = await Promise.all([
    orgId ? boardColumns(db, orgId) : [],
    tiedPeople(db, rows),
    projectsById(
      db,
      rows.map((r) => r.projectId),
    ),
    afterIds.length ? db.select().from(issues).where(inArray(issues.id, afterIds)) : [],
    downstreamOf(db, rows, work, reader),
  ]);
  const afterById = new Map(waitedOn.map((a) => [a.id, a]));
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    title: r.title,
    description: r.description,
    status: r.status,
    columnId: columnOf(columns, r)?.id ?? null,
    boardRank: r.boardRank,
    priority: r.priority,
    project: (r.projectId && projects.get(r.projectId)) || null,
    assignees: assignees.get(r.id) ?? [],
    labels: r.labels,
    dueDate: r.dueDate,
    criteria: r.criteria,
    createdBy: { type: r.createdByType as WorkActor["type"], id: r.createdById },
    source: r.source as unknown as IssueSource,
    channelId: r.channelId,
    audience: taskAudienceOf(r, tied),
    parentIssueId: r.parentIssueId,
    after: afterOf(r, afterById.get(r.afterIssueId ?? "")),
    pullRequests: pullsOf(r).map(({ at: _, ...p }) => p),
    githubUrl: r.githubUrl,
    artifacts: r.artifactIds.flatMap((id) => {
      const f = byId.get(id);
      return f ? [{ id: f.id, title: f.title, createdBy: { type: f.type as WorkActor["type"], id: f.by } }] : [];
    }),
    work: downstream.has(r.id) ? null : (work.get(r.id) ?? null),
    ...(downstream.has(r.id) ? { downstream: downstream.get(r.id) } : {}),
    blocked: r.blocked ?? null,
    backgroundWork: works.get(r.id) ?? null,
    conversation: conversations.get(r.id) ?? null,
    idleSince: idle.has(r.id)
      ? ([r.updatedAt.toISOString(), conversations.get(r.id)?.lastAt ?? ""].sort().at(-1) ?? null)
      : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

/**
 * The task `r` waits on, as `r`'s readers see it: its title only when it reaches at least as far (the workspace's, or the
 * same conversation's), so a private task's title never shows on a wider one.
 */
function afterOf(r: IssueRow, a: IssueRow | undefined): IssueView["after"] {
  if (!a) return null;
  const reaches = !a.restricted && (a.channelId === null || (!r.restricted && a.channelId === r.channelId));
  return { id: a.id, number: a.number, title: reaches ? a.title : null, status: a.status };
}

/** The people of the private conversations these tasks are tied to, by channel. */
export async function tiedPeople(db: Database, rows: IssueRow[]) {
  const ids = [...new Set(rows.flatMap((r) => (r.channelId ? [r.channelId] : [])))];
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const found = await db
    .select({ id: channels.id, userId: channelMembers.userId })
    .from(channels)
    .leftJoin(channelMembers, eq(channelMembers.channelId, channels.id))
    .where(
      and(inArray(channels.id, ids), sql`not (${channels.kind} = 'channel' and ${channels.visibility} = 'public')`),
    );
  for (const f of found) {
    const people = out.get(f.id) ?? [];
    if (f.userId) people.push(f.userId);
    out.set(f.id, people);
  }
  return out;
}

export function taskAudienceOf(r: IssueRow, tied: Map<string, string[]>): IssueAudience {
  if (r.restricted) return { mode: "people", userIds: r.audienceUserIds, channelId: null };
  const people = r.channelId ? tied.get(r.channelId) : undefined;
  return people
    ? { mode: "people", userIds: people, channelId: r.channelId }
    : { mode: "everyone", userIds: [], channelId: null };
}

/**
 * The newest background work each card tracks (ADR 0121 §4), and the thread it goes on in for the tasks whose
 * conversation that is (ADR 0334). `here`: the channel an agent asks from, which it reads.
 */
async function backgroundWorksOf(
  db: Database,
  rows: IssueRow[],
  reader?: string,
  here?: string,
): Promise<{ works: Map<string, WorkView>; threads: Map<string, WorkThreadRef> }> {
  const ids = rows.map((r) => r.id);
  const works = new Map<string, WorkView>();
  const threads = new Map<string, WorkThreadRef>();
  const orgId = rows[0]?.orgId;
  if (!orgId) return { works, threads };
  const w = schema.agentWorks;
  const latest = await db
    .selectDistinctOn([w.issueId], {
      id: w.id,
      issueId: w.issueId,
      how: w.how,
      ownThread: w.ownThread,
      anchorMessageId: w.anchorMessageId,
      homeThreadId: w.homeThreadId,
      handedThreadId: w.handedThreadId,
      everyone: sql<boolean>`(${channels.kind} = 'channel' and ${channels.visibility} = 'public')`,
      archived: sql<boolean>`${channels.archivedAt} is not null`,
    })
    .from(w)
    .innerJoin(channels, eq(channels.id, w.channelId))
    .where(inArray(w.issueId, ids))
    .orderBy(w.issueId, desc(w.createdAt));
  if (latest.length === 0) return { works, threads };
  const views = await workViews(
    db,
    orgId,
    latest.map((l) => l.id),
  );
  const taskOf = new Map(rows.map((r) => [r.id, r]));
  const closed = await dmsClosedTo(
    db,
    reader,
    [...views.values()].map((v) => v.channelId).filter((id) => id !== here),
  );
  for (const l of latest) {
    const v = views.get(l.id);
    const task = l.issueId ? taskOf.get(l.issueId) : undefined;
    if (!v || !task) continue;
    // A card shown to everyone reaches past its work's conversation: what the work asks in there stays in there. So
    // does a DM's or a code session's for an administrator, who sees the task and never the conversation.
    const asks = task.channelId === v.channelId && !closed.has(v.channelId);
    works.set(task.id, asks ? v : { ...v, question: null, approval: null, threadId: v.homeThreadId });
    // A task limited to some people keeps its own conversation (the channel has others), as one whose channel was
    // archived does (nobody writes there anymore), and one tied to another conversation, whose readers aren't the
    // work's. One that goes on in the main timeline is read at its progress card.
    const rootId = updatesThreadOf(l) ?? (l.how === "handed" ? null : l.anchorMessageId);
    if (rootId && !l.archived && !task.restricted && (asks || (l.everyone && task.channelId === null)))
      threads.set(task.id, { channelId: v.channelId, rootId, working: v.state === "working" });
  }
  return { works, threads };
}

/** Where the task's conversation goes on for `actor`: the thread its work is in, or its own, made on first use. */
async function conversationFor(db: Database, actor: IssueActor, issue: IssueRow): Promise<TaskConversationRef> {
  const { threads } = await backgroundWorksOf(
    db,
    [issue],
    readerOf(actor),
    actor.type === "agent" ? actor.channelId : undefined,
  );
  const at = (await taskConversationSummaries(db, [issue], threads)).get(issue.id);
  return at ? { channelId: at.channelId, rootId: at.rootId } : ensureTaskConversation(db, issue.id);
}

/** Of `channelIds`, the DMs and code sessions `reader` isn't in (only members read them); with no reader, all of them. */
async function dmsClosedTo(db: Database, reader: string | undefined, channelIds: string[]) {
  if (channelIds.length === 0) return new Set<string>();
  const found = await db
    .select({ id: channels.id })
    .from(channels)
    .leftJoin(channelMembers, and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, reader ?? "")))
    .where(and(inArray(channels.id, channelIds), inArray(channels.kind, ["dm", "code"]), isNull(channelMembers.id)));
  return new Set(found.map((c) => c.id));
}

async function one(db: Database, row: IssueRow, reader?: string) {
  const [v] = await views(db, [row], reader);
  if (!v) throw new Error("issue view missing");
  return v;
}

async function addActivity(
  tx: Executor,
  issue: Pick<IssueRow, "id" | "orgId">,
  entry: { kind: "comment" | "event"; author: WorkActor; text: string; event?: string; data?: Record<string, unknown> },
) {
  const [row] = await tx
    .insert(issueActivity)
    .values({
      orgId: issue.orgId,
      issueId: issue.id,
      kind: entry.kind,
      authorType: entry.author.type,
      authorId: entry.author.id,
      text: entry.text,
      event: entry.event ?? null,
      data: entry.data ?? {},
    })
    .returning();
  if (!row) throw new Error("activity insert returned nothing");
  return row;
}

const activityView = (a: typeof issueActivity.$inferSelect): IssueActivityView => ({
  id: a.id,
  kind: a.kind as IssueActivityView["kind"],
  author: { type: a.authorType as WorkActor["type"], id: a.authorId },
  text: a.text,
  ...(a.event ? { event: a.event } : {}),
  ...(a.kind === "event" ? eventDetail(a.event, a.data as Record<string, unknown>) : {}),
  ...(a.event === "assigned" && assignedIn(a.data) ? { assignee: assignedIn(a.data) as WorkActor } : {}),
  ...((a.data as Record<string, unknown>).auto === true ? { auto: true } : {}),
  ...(Array.isArray((a.data as Record<string, unknown>).attachments)
    ? { attachments: (a.data as { attachments: { id: string; title: string }[] }).attachments }
    : {}),
  createdAt: a.createdAt.toISOString(),
});

/** Who an `assigned` event is about. */
function assignedIn(data: unknown): WorkActor | null {
  const a = (data as { assignee?: { type?: unknown; id?: unknown } | null }).assignee;
  return a && (a.type === "person" || a.type === "agent") && typeof a.id === "string"
    ? { type: a.type, id: a.id }
    : null;
}

/** The code and params of an activity event, from its `event` and `data` (older rows lacking a param keep `text`). */
function eventDetail(event: string | null, data: Record<string, unknown>) {
  const s = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : null);
  // `login`: the GitHub account that did it, for one that is nobody's here. Shown instead of the event's author.
  const login = s(data.login);
  const out = (textCode: string, textParams: Record<string, string> = {}) => ({
    textCode,
    textParams: login ? { ...textParams, login } : textParams,
  });
  const titles = (list: unknown) =>
    (Array.isArray(list) ? (list as { title?: unknown }[]) : [])
      .flatMap((f) => (typeof f?.title === "string" ? [f.title] : []))
      .join(", ");
  switch (event) {
    case "created":
    case "renamed":
    case "description_changed":
    case "criteria_changed":
      return out(event);
    // By name; an older row says "attached a file".
    case "artifact_linked":
      return titles(data.attachments) ? out("files_attached", { names: titles(data.attachments) }) : out(event);
    case "artifact_unlinked":
      return titles(data.files) ? out("files_removed", { names: titles(data.files) }) : {};
    case "status_changed":
      return s(data.to) ? out(event, { status: s(data.to) as string }) : {};
    case "priority_changed":
      return s(data.to) ? out(event, { priority: s(data.to) as string }) : {};
    case "assigned":
      return "assignee" in data ? out(data.assignee && data.removed !== true ? "assigned" : "unassigned") : {};
    case "due_date":
      if (!("dueDate" in data)) return {};
      return s(data.dueDate) ? out("due_date_set", { date: s(data.dueDate) as string }) : out("due_date_removed");
    case "pr_linked":
      return s(data.number) ? out(event, { number: s(data.number) as string }) : {};
    case "pr_merged":
      return s(data.number) ? out(event, { number: s(data.number) as string }) : {};
    case "pr_merged_open":
    case "pr_merged_open_criteria":
    case "pr_merged_open_steps":
      return s(data.number)
        ? out(event, {
            number: s(data.number) as string,
            status: "in_review",
            ...(s(data.count) ? { count: s(data.count) as string } : {}),
          })
        : {};
    case "github_link":
      return out(s(data.url) ? "github_linked" : "github_unlinked");
    case "after_set":
      return s(data.number) ? out(event, { number: s(data.number) as string }) : {};
    case "after_cleared":
      return out(event);
    case "project_changed":
      return s(data.project) ? out("project_set", { project: s(data.project) as string }) : out("project_removed");
    case "criterion_checked":
      return s(data.text)
        ? out(data.done ? "criterion_checked" : "criterion_unchecked", { text: s(data.text) as string })
        : {};
    case "agent_asked":
      // `threadId`: the requester's DM thread where the work lives (only they can open it).
      return s(data.agentName)
        ? out(event, {
            name: s(data.agentName) as string,
            ...(s(data.threadId) ? { threadId: s(data.threadId) as string } : {}),
          })
        : {};
    case "work_update":
      return s(data.text) ? out(event, { text: s(data.text) as string }) : {};
    case "work_stopped":
      return out(event, s(data.byUserId) ? { byUserId: s(data.byUserId) as string } : {});
    case "shared_everyone":
      return out(event, {});
    case "audience_changed":
      return out(data.mode === "everyone" ? "audience_everyone" : "audience_people");
    default:
      return {};
  }
}

export interface IssueDeps {
  db: Database;
  pubsub?: PubSub;
}

/** Tells whoever can see the task: the whole org, or its conversation, the people it names and administrators. */
export async function publishToTaskReaders(
  deps: IssueDeps,
  orgId: string,
  task: { channelId: string | null; audience: Pick<IssueAudience, "mode" | "userIds"> },
  event:
    | { type: "issue.created" | "issue.updated"; issue: IssueView }
    | { type: "issue.deleted"; issueId: string; number: number },
) {
  if (task.audience.mode === "everyone") {
    await publishOrgEvent(deps.pubsub, { type: "org.broadcast", orgId, event });
    return;
  }
  if (!deps.pubsub) return;
  if (task.channelId) await publishChannelEvent(deps.pubsub, { ...event, channelId: task.channelId });
  const admins = rowsOf<{ user_id: string }>(
    await deps.db.execute(membersWhoMaySql(sql`${orgId}::uuid`, "administrator")),
  ).map((r) => r.user_id);
  // The board hears no conversation: a task tied to a DM or a private channel reaches its people on their own topics.
  const named = task.audience.userIds;
  for (const userId of new Set([...admins, ...named])) await publishUserEvent(deps.pubsub, orgId, userId, event);
}

const announce = (deps: IssueDeps, orgId: string, issue: IssueView, type: "issue.created" | "issue.updated") =>
  publishToTaskReaders(deps, orgId, issue, { type, issue });

/** Creates an issue with the next number of the org. */
export async function createIssue(
  deps: IssueDeps,
  actor: IssueActor,
  orgId: string,
  input: IssueInput & {
    /** Start directly in this workspace's column, with its stage. */
    columnId?: string;
    source?: IssueSource;
    channelId?: string | null;
    parentIssueId?: string | null;
    /** Drive files uploaded from the new-issue box: linked to the issue and kept on its "created" event. */
    attachmentIds?: string[];
    /**
     * Files the caller checked and placed where whoever sees the task reads them: an agent's, brought by its tool
     * (`bringFiles` in `issue-tools.ts`), or the message's own turned into the task. Linked and kept on its "created"
     * event like a box's, but never moved: one in the shared Drive stays everyone's.
     */
    linkFileIds?: string[];
    /** Who sees it (ADR 0151); left out, where it's made decides. A step always follows its parent. */
    audience?: Audience;
    /** "Depois de": the task it waits on (`waitedOn`). */
    afterIssueId?: string | null;
  },
): Promise<IssueView> {
  const { db } = deps;
  const membership = await requireOrgMember(db, actor, orgId);
  if (membership && !can(membership, "post")) throw new ForbiddenError();
  const title = input.title.trim().slice(0, 300);
  if (!title) throw new ValidationError("title is required");
  const column = input.columnId ? await columnForMove(db, orgId, input.columnId) : null;
  const uploaded = await ownFiles(db, actor, orgId, input.attachmentIds);
  const files = await withLinked(db, orgId, uploaded, input.linkFileIds);
  if (input.priority && !PRIORITIES.includes(input.priority)) throw new ValidationError("invalid priority");
  const criteria = (input.criteria ?? [])
    .map((text) => text.trim().slice(0, 500))
    .filter(Boolean)
    .slice(0, 50)
    .map((text) => ({ id: Bun.randomUUIDv7(), text, done: false }));
  if (corvusStrictTaskProofEnabled() && actor.type === "agent" && !criteria.length) {
    criteria.push(...corvusDefaultCriteria(title).map((text) => ({ id: Bun.randomUUIDv7(), text, done: false })));
  }
  const [parent] = input.parentIssueId
    ? await db
        .select({ channelId: issues.channelId, restricted: issues.restricted, audienceUserIds: issues.audienceUserIds })
        .from(issues)
        .where(and(eq(issues.id, input.parentIssueId), eq(issues.orgId, orgId)))
    : [];
  if (input.parentIssueId && (!parent || !(await canSee(db, actor, orgId, parent)))) {
    throw new ValidationError("The parent issue does not exist");
  }
  const after = input.afterIssueId ? await waitedOn(db, actor, orgId, null, input.afterIssueId) : null;
  // A task never reaches further than where it was made, unless someone chose: an agent's, its run's conversation. A
  // step, its parent's.
  const madeIn = input.channelId ?? (actor.type === "agent" ? actor.channelId : null);
  const made = madeIn ? await conversationOf(db, orgId, madeIn) : null;
  const assignees = cleanAssignees(input.assignees ?? []);
  const scope: TaskScope = parent?.restricted
    ? parent
    : parent?.channelId
      ? { ...WORKSPACE_SCOPE, channelId: parent.channelId }
      : input.audience
        ? await chosenScope(db, actor, orgId, input.audience, peopleOf(assignees))
        : (made?.scope ?? { ...WORKSPACE_SCOPE, channelId: made?.tiedTo ?? input.channelId ?? null });
  await checkAssignees(db, orgId, assignees, scope);
  const project = input.projectId ? await projectForTask(db, orgId, input.projectId) : null;
  const author = actorOf(actor);
  const source: IssueSource =
    input.source ?? (actor.type === "agent" ? { type: "agent", agentId: actor.agentId } : { type: "manual" });
  // Before the transaction: on PGlite's one connection a query on `db` inside it would wait on it forever.
  const afterBy = after ? await orderedFor(db, actor, orgId) : null;
  const row = await db.transaction(async (tx) => {
    const [counter] = await tx
      .insert(issueCounters)
      .values({ orgId, last: 1 })
      .onConflictDoUpdate({ target: issueCounters.orgId, set: { last: sql`${issueCounters.last} + 1` } })
      .returning();
    const [issue] = await tx
      .insert(issues)
      .values({
        orgId,
        number: counter?.last ?? 1,
        title,
        description: (input.description ?? "").slice(0, 50_000),
        priority: input.priority ?? "normal",
        ...(column ? { columnId: column.id, status: column.stage } : {}),
        boardRank: topRank(),
        projectId: project?.id ?? null,
        labels: cleanLabels(input.labels) ?? [],
        dueDate: checkDate(input.dueDate) ?? null,
        githubUrl: checkGithubUrl(input.githubUrl),
        criteria,
        source: source as unknown as Record<string, unknown>,
        channelId: scope.channelId,
        restricted: scope.restricted,
        audienceUserIds: scope.audienceUserIds,
        parentIssueId: input.parentIssueId ?? null,
        ...(after ? { afterIssueId: after.id, afterBy } : {}),
        ...(files.length ? { artifactIds: files.map((f) => f.id) } : {}),
        createdByType: author.type,
        createdById: author.id,
      })
      .returning();
    if (!issue) throw new Error("issue insert returned nothing");
    await setAssignees(tx, issue, assignees);
    await addActivity(tx, issue, {
      kind: "event",
      author,
      text: "created the issue",
      event: "created",
      ...(files.length ? { data: { attachments: files } } : {}),
    });
    await enqueueIndex(tx, { orgId, kind: "issue", sourceId: issue.id });
    if (issue.description.includes("[[")) {
      await syncWikiLinks(tx, orgId, { type: "issue", id: issue.id, channelId: issue.channelId }, issue.description);
    }
    if (after?.status === "done") await queueAfterDone(tx, after);
    return issue;
  });
  await keepFilesWithTask(
    deps,
    actor,
    row,
    uploaded.map((f) => f.id),
  );
  const view = await one(db, (await reload(db, row)) ?? row);
  await announce(deps, orgId, view, "issue.created");
  if (peopleOf(assignees).length > 0) {
    await notifyIssueChanged(deps, author, null, row, { added: assignees, removed: [] }).catch(() => {});
  }
  // Routines on `issue.created` (ADR 0053 §6.5): never for an issue a routine or an unattended run created
  // (a routine would trigger itself), only for routines whose creator can see the issue, and with its id,
  // not its title (the run reads it with its own tools).
  const origin = (await changeOrigin(db, orgId, actor)).kind;
  if (origin === "person") {
    await fireRoutineEvent(
      deps,
      orgId,
      "issue.created",
      { summary: `New issue #${view.number} (id ${view.id})`, issueId: view.id, number: view.number, origin },
      {
        dedupeKey: `issue:${view.id}`,
        visibleTo: (userId) => personSees(db, userId, orgId, row),
      },
    ).catch(() => 0);
  }
  return view;
}

/** Who is behind a change to a task, for the routines it may start, and the routine whose work made it, if any. */
async function changeOrigin(db: Database, orgId: string, actor: IssueActor) {
  if (actor.type === "person") return { kind: "person", routineId: null };
  const authority = actor.runId ? await runAuthorityById(db, orgId, actor.runId).catch(() => null) : null;
  const brief = authority && authority.kind !== "person" ? authority.brief : null;
  return { kind: authority?.kind ?? "unattended", routineId: brief?.routineId ?? null };
}

/** Runs a day a routine may get from other routines' changes to tasks: two that change each other's can't loop for good. */
const CHAINED_RUNS_PER_DAY = 20;

export async function findVisible(
  db: Database,
  actor: IssueActor,
  orgId: string,
  where: { id?: string; number?: number },
) {
  await requireOrgMember(db, actor, orgId);
  const [row] = await db
    .select()
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        where.id ? eq(issues.id, where.id) : undefined,
        where.number !== undefined ? eq(issues.number, where.number) : undefined,
      ),
    );
  if (!row || !(await canSee(db, actor, orgId, row))) throw new NotFoundError("Issue not found");
  return row;
}

const readerOf = (actor: IssueActor) => (actor.type === "person" ? actor.userId : undefined);

export async function getIssue(db: Database, actor: IssueActor, orgId: string, ref: { id?: string; number?: number }) {
  return one(db, await findVisible(db, actor, orgId, ref), readerOf(actor));
}

/** An issue with its sub-issues (the ones the actor can see). */
export async function getIssueDetail(
  db: Database,
  actor: IssueActor,
  orgId: string,
  ref: { id?: string; number?: number },
): Promise<IssueDetailView> {
  const row = await findVisible(db, actor, orgId, ref);
  const [view, children] = await Promise.all([
    one(db, row, readerOf(actor)),
    db
      .select()
      .from(issues)
      .where(and(eq(issues.orgId, orgId), eq(issues.parentIssueId, row.id)))
      .orderBy(asc(issues.number)),
  ]);
  const subIssues: IssueDetailView["subIssues"] = [];
  const assignees = await assigneesOf(
    db,
    children.map((c) => c.id),
  );
  for (const c of children) {
    if (!(await canSee(db, actor, orgId, c))) continue;
    subIssues.push({
      id: c.id,
      number: c.number,
      title: c.title,
      status: c.status,
      assignees: assignees.get(c.id) ?? [],
    });
  }
  return { ...view, subIssues };
}

export interface IssueFilters {
  q?: string;
  /** Only the open tasks with this title, whatever its case, accents and punctuation. */
  openTitle?: string;
  status?: IssueStatus;
  columnId?: string;
  /** Only the tasks this person or agent is on, alone or with others. */
  assignee?: WorkActor;
  parentIssueId?: string;
  /** Only that project's tasks; `none`: the ones with no project. */
  projectId?: string;
  /** Only the tasks every member of the workspace sees. */
  everyMember?: boolean;
  /** Only the idle ones (`idleSql`). */
  idle?: boolean;
  limit?: number;
}

/** Of `ids`, the tasks every member of the workspace sees (`taskForEveryoneSql`). */
export async function tasksForEveryone(db: Database, orgId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.orgId, orgId), inArray(issues.id, ids), taskForEveryoneSql("issues")));
  return new Set(rows.map((r) => r.id));
}

const foldedTitle = (title: SQL) =>
  sql`btrim(regexp_replace(lower(search_fold(${title})), '[[:punct:][:space:]]+', ' ', 'g'))`;

/** The most tasks one list reads. */
const MAX_LISTED = 500;

const inProject = (projectId: string | undefined) =>
  projectId === "none" ? isNull(issues.projectId) : projectId ? eq(issues.projectId, projectId) : undefined;

/** How many idle tasks this person sees: counted here, since a capped list leaves out the oldest first. */
export async function countIdleIssues(db: Database, userId: string, orgId: string, projectId?: string) {
  await requireActiveMembership(db, userId, orgId);
  return db.$count(
    issues,
    and(eq(issues.orgId, orgId), taskSeenSql("issues", sql`${userId}::text`), inProject(projectId), idleSql("issues")),
  );
}

/** Issues the actor can see, open first then by most recent update; the idle ones by the longest untouched. */
export async function listIssues(db: Database, actor: IssueActor, orgId: string, filters: IssueFilters = {}) {
  return views(db, (await visibleIssues(db, actor, orgId, filters)).rows, readerOf(actor));
}

/** `size` of those from `offset`, with how many there are in all (`more`: past what one list reads). */
export async function pageOfIssues(
  db: Database,
  actor: IssueActor,
  orgId: string,
  filters: IssueFilters,
  { offset, size }: { offset: number; size: number },
) {
  const { rows, more } = await visibleIssues(db, actor, orgId, { ...filters, limit: MAX_LISTED });
  return { list: await views(db, rows.slice(offset, offset + size), readerOf(actor)), total: rows.length, more };
}

async function visibleIssues(
  db: Database,
  actor: IssueActor,
  orgId: string,
  filters: IssueFilters,
): Promise<{ rows: IssueRow[]; more: boolean }> {
  await requireOrgMember(db, actor, orgId);
  const q = filters.q?.trim();
  const limit = Math.min(MAX_LISTED, filters.limit ?? (filters.idle ? MAX_LISTED : 200));
  const columns = filters.columnId ? await boardColumns(db, orgId) : [];
  const column = columns.find((c) => c.id === filters.columnId);
  if (filters.columnId && !column) throw new ValidationError("That column does not exist");
  // Filter before limiting a board. A task without an explicit column sits in its stage's first one.
  const first = column && columns.find((c) => c.stage === column.stage)?.id === column.id;
  const rows = await db
    .select()
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        actor.type === "person" ? taskSeenSql("issues", sql`${actor.userId}::text`) : undefined,
        filters.everyMember ? taskForEveryoneSql("issues") : undefined,
        filters.status ? eq(issues.status, filters.status) : undefined,
        column
          ? and(
              eq(issues.status, column.stage),
              or(eq(issues.columnId, column.id), first ? isNull(issues.columnId) : undefined),
            )
          : undefined,
        filters.parentIssueId ? eq(issues.parentIssueId, filters.parentIssueId) : undefined,
        inProject(filters.projectId),
        filters.idle ? idleSql("issues") : undefined,
        filters.assignee ? assignedSql("issues", filters.assignee.type, sql`${filters.assignee.id}`) : undefined,
        q
          ? or(
              sql`${issues.title} ilike ${`%${q}%`}`,
              sql`${issues.description} ilike ${`%${q}%`}`,
              /^#?\d+$/.test(q) ? eq(issues.number, Number(q.replace("#", ""))) : undefined,
            )
          : undefined,
        filters.openTitle
          ? and(
              notInArray(issues.status, ["done", "canceled"]),
              sql`${foldedTitle(sql`${issues.title}`)} = ${foldedTitle(sql`${filters.openTitle}::text`)}`,
            )
          : undefined,
      ),
    )
    .orderBy(
      sql`${issues.status} in ('done', 'canceled')`,
      filters.idle ? asc(issues.updatedAt) : desc(issues.updatedAt),
      desc(issues.number),
    )
    .limit(limit);
  const more = rows.length === limit;
  if (actor.type === "person") return { rows, more };
  const person = await runReader(db, orgId, actor);
  const shared = person
    ? await seenByConversation(
        db,
        person,
        actor.channelId,
        rows.map((r) => r.id),
      )
    : new Set<string>();
  const visible: IssueRow[] = [];
  for (const r of rows) if (shared.has(r.id) || (await agentReaches(db, actor, orgId, r))) visible.push(r);
  return { rows: visible, more };
}

/** Mirrors `GITHUB_LINK`, packages/client/src/lib/github-link.ts. */
const GITHUB_LINK = /^https:\/\/(?:www\.)?github\.com\/[^/\s]+\/[^/\s]+\/(?:issues|pull)\/\d+(?:[/?#]\S*)?$/;

/** A task's GitHub link as stored: people open it from the task, so nothing but that address goes in. */
function checkGithubUrl(value: string | null | undefined) {
  const url = value?.trim();
  if (!url) return null;
  if (url.length > 500 || !GITHUB_LINK.test(url))
    throw new ValidationError("That isn't the link of a GitHub issue or pull request");
  return url;
}

const isHttpsUrl = (value: string) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

/** Changes fields; each change is an event in the activity ("changed the status to In review"). */
export async function updateIssue(
  deps: IssueDeps,
  actor: IssueActor,
  orgId: string,
  issueId: string,
  patch: IssuePatch & {
    addPullRequest?: { number: number; url: string };
    /** Files to link, checked by the caller like `createIssue`'s `linkFileIds` (an agent's; Refazer). */
    addFiles?: string[];
    /** Files to unlink: Desfazer on an agent's attach. */
    removeFiles?: string[];
  },
): Promise<IssueView> {
  const { db } = deps;
  const current = await findVisible(db, actor, orgId, { id: issueId });
  if (patch.status && !STATUSES.includes(patch.status)) throw new ValidationError("invalid status");
  if (patch.priority && !PRIORITIES.includes(patch.priority)) throw new ValidationError("invalid priority");
  const had = patch.assignees !== undefined ? await assigneesOfIssue(db, current.id) : [];
  const assignees = patch.assignees !== undefined ? cleanAssignees(patch.assignees) : null;
  const joined = assignees ? assigneesNotIn(assignees, had) : [];
  const left = assignees ? assigneesNotIn(had, assignees) : [];
  // Whoever is on it already stays as they are: only someone new is checked.
  await checkAssignees(db, orgId, joined, current);
  const author = actorOf(actor);
  const set: Partial<typeof issues.$inferInsert> = { updatedAt: new Date() };
  const events: { text: string; event: string; data?: Record<string, unknown> }[] = [];
  if (patch.title?.trim() && patch.title.trim() !== current.title) {
    set.title = patch.title.trim().slice(0, 300);
    events.push({ text: "renamed the issue", event: "renamed" });
  }
  if (patch.description !== undefined && patch.description !== current.description) {
    set.description = patch.description.slice(0, 50_000);
    events.push({ text: "edited the description", event: "description_changed" });
  }
  // A board column carries its stage; a bare status lands on top of the stage's first column.
  const column = patch.columnId ? await columnForMove(db, orgId, patch.columnId) : null;
  if (
    corvusStrictTaskProofEnabled() &&
    actor.type === "agent" &&
    (column?.stage ?? patch.status) === "done" &&
    current.status !== "done"
  ) {
    if (patch.criteria !== undefined || !corvusReadyCriteria(current.criteria)) {
      throw new ValidationError(
        "Registre a prova no item e marque os critérios conferidos antes de encerrar. Sem critérios, mantenha em revisão para aceite da pessoa.",
      );
    }
    const proofRefs: Array<{ channelId: string; rootId: string }> = [];
    const addProofRef = (channelId: string | null | undefined, rootId: string | null | undefined) => {
      if (!channelId || !rootId) return;
      if (!proofRefs.some((r) => r.channelId === channelId && r.rootId === rootId)) {
        proofRefs.push({ channelId, rootId });
      }
    };
    addProofRef(current.conversationChannelId, current.conversationRootId);
    const linkedWorks = await db
      .select({
        channelId: schema.agentWorks.channelId,
        how: schema.agentWorks.how,
        ownThread: schema.agentWorks.ownThread,
        anchorMessageId: schema.agentWorks.anchorMessageId,
        anchorChannelId: schema.messages.channelId,
        homeThreadId: schema.agentWorks.homeThreadId,
        handedThreadId: schema.agentWorks.handedThreadId,
        resultMessageId: schema.agentWorks.resultMessageId,
      })
      .from(schema.agentWorks)
      .leftJoin(
        schema.messages,
        and(eq(schema.messages.orgId, orgId), eq(schema.messages.id, schema.agentWorks.anchorMessageId)),
      )
      .where(and(eq(schema.agentWorks.orgId, orgId), eq(schema.agentWorks.issueId, current.id)));
    for (const w of linkedWorks) {
      const anchorChannel = w.anchorChannelId ?? w.channelId;
      addProofRef(w.channelId, updatesThreadOf(w));
      addProofRef(w.channelId, w.handedThreadId);
      addProofRef(w.channelId, w.resultMessageId);
      addProofRef(anchorChannel, w.anchorMessageId);
      addProofRef(w.how === "handed" ? anchorChannel : w.channelId, w.homeThreadId);
    }
    const [proof] =
      proofRefs.length > 0
        ? await db
            .select({ id: schema.messages.id })
            .from(schema.messages)
            .where(
              and(
                eq(schema.messages.orgId, orgId),
                or(
                  ...proofRefs.map((ref) =>
                    and(
                      eq(schema.messages.channelId, ref.channelId),
                      or(eq(schema.messages.threadId, ref.rootId), eq(schema.messages.id, ref.rootId)),
                    ),
                  ),
                ),
                isNotNull(schema.messages.authorAgentId),
                isNull(schema.messages.deletedAt),
                sql`char_length(btrim(${schema.messages.body})) >= 32 and ${schema.messages.body} ~* ${CORVUS_CONFERENCE_PROOF_SQL_RE}`,
              ),
            )
            .limit(1)
        : [];
    if (!proof) {
      throw new ValidationError(
        "Use comment_issue neste item. Inicie com [Conferência] e registre o resultado, referência verificável e o retorno ao solicitante antes de encerrar.",
      );
    }
  }
  const status = column?.stage ?? patch.status;
  if (column) set.columnId = column.id;
  if (status && status !== current.status) {
    set.status = status;
    if (!column) set.columnId = null;
    events.push({
      text: `changed the status to ${STATUS_WORDS[status]}`,
      event: "status_changed",
      data: { from: current.status, to: status },
    });
  }
  if (patch.boardRank !== undefined && Number.isFinite(patch.boardRank)) set.boardRank = patch.boardRank;
  else if (set.columnId !== undefined) set.boardRank = topRank();
  if (patch.priority && patch.priority !== current.priority) {
    set.priority = patch.priority;
    events.push({ text: "changed the priority", event: "priority_changed", data: { to: patch.priority } });
  }
  // One event for each person or agent put on the task or taken off it; a new order alone is no event.
  for (const assignee of joined) events.push({ text: "assigned the issue", event: "assigned", data: { assignee } });
  for (const assignee of left) {
    events.push({ text: "removed an assignee", event: "assigned", data: { assignee, removed: true } });
  }
  if (patch.dueDate !== undefined) {
    set.dueDate = checkDate(patch.dueDate) ?? null;
    events.push({
      text: patch.dueDate ? `set the due date to ${patch.dueDate}` : "removed the due date",
      event: "due_date",
      data: { dueDate: patch.dueDate || null },
    });
  }
  if (patch.labels !== undefined) set.labels = cleanLabels(patch.labels) ?? [];
  if (patch.projectId !== undefined && patch.projectId !== current.projectId) {
    const project = patch.projectId ? await projectForTask(db, orgId, patch.projectId) : null;
    set.projectId = project?.id ?? null;
    events.push({
      text: project ? `moved it to the project ${project.name}` : "took it out of its project",
      event: "project_changed",
      data: { project: project?.name ?? null },
    });
  }
  if (patch.githubUrl !== undefined) {
    const url = checkGithubUrl(patch.githubUrl);
    if (url !== current.githubUrl) {
      set.githubUrl = url;
      events.push({
        text: url ? "linked it to GitHub" : "removed the GitHub link",
        event: "github_link",
        data: { url },
      });
    }
  }
  let linkedAfter: IssueRow | null = null;
  if (patch.afterIssueId !== undefined && patch.afterIssueId !== current.afterIssueId) {
    const after = patch.afterIssueId ? await waitedOn(db, actor, orgId, current.id, patch.afterIssueId) : null;
    linkedAfter = after;
    set.afterIssueId = after?.id ?? null;
    set.afterBy = after ? await orderedFor(db, actor, orgId) : null;
    events.push(
      after
        ? { text: `set it to start after #${after.number}`, event: "after_set", data: { number: after.number } }
        : { text: "took off the order", event: "after_cleared" },
    );
  }
  if (patch.criteria !== undefined) {
    const criteria = editedCriteria(current.criteria, patch.criteria);
    const same =
      criteria.length === current.criteria.length &&
      criteria.every((c, k) => c.id === current.criteria[k]?.id && c.text === current.criteria[k]?.text);
    if (!same) {
      set.criteria = criteria;
      events.push({ text: "edited the acceptance criteria", event: "criteria_changed" });
    }
  }
  if (patch.addPullRequest) {
    // People open this link from the issue page: only an https address, never javascript:, data: or the like.
    if (!isHttpsUrl(patch.addPullRequest.url))
      throw new ValidationError("The pull request URL must be an https:// address");
    const { number, url } = pullRequestOf(patch.addPullRequest.url) ?? patch.addPullRequest;
    const linked = pullsOf(current);
    const prs = linked.filter((p) => !samePullRequest(p.url, url));
    const { state, at } = linked.find((p) => samePullRequest(p.url, url)) ?? {};
    const pr = {
      number,
      url,
      openedBy: author,
      ...(state ? { state } : {}),
      ...(at ? { at } : {}),
    };
    set.pullRequests = [...prs, pr] as unknown as Record<string, unknown>[];
    events.push({ text: `linked PR #${pr.number}`, event: "pr_linked", data: { url: pr.url, number: pr.number } });
  }
  // A linked PR moves open work to review on its own (unless the status is being set now).
  if (
    patch.addPullRequest &&
    !patch.status &&
    !patch.columnId &&
    (current.status === "todo" || current.status === "in_progress")
  ) {
    set.status = "in_review";
    set.columnId = null;
    set.boardRank = topRank();
    events.push({
      text: `changed the status to ${STATUS_WORDS.in_review} (automatic: a PR was linked)`,
      event: "status_changed",
      data: { from: current.status, to: "in_review", auto: true },
    });
  }
  const added = await liveFiles(
    db,
    orgId,
    [...new Set(patch.addFiles ?? [])].filter((id) => !current.artifactIds.includes(id)),
  );
  const removed = (patch.removeFiles ?? []).filter((id) => current.artifactIds.includes(id));
  if (added.length || removed.length) {
    set.artifactIds = [...current.artifactIds.filter((id) => !removed.includes(id)), ...added.map((f) => f.id)];
    // Kept apart from `attachments`, which the task's Anexos list.
    const files = removed.length ? await liveFiles(db, orgId, removed) : [];
    if (added.length)
      events.push({
        text: added.length === 1 ? "attached a file" : `attached ${added.length} files`,
        event: "artifact_linked",
        data: { attachments: added },
      });
    if (removed.length)
      events.push({
        text: removed.length === 1 ? "removed a file" : `removed ${removed.length} files`,
        event: "artifact_unlinked",
        data: { artifactIds: removed, files },
      });
  }
  const agentsNow = assignees && agentsOf(assignees).join() !== agentsOf(had).join();
  const asksElse =
    set.title !== undefined || set.description !== undefined || set.criteria !== undefined || added.length > 0;
  // It starts by itself as a person's own request, so only on words and an agent that person chose.
  if (current.afterIssueId && set.afterIssueId === undefined && (asksElse || agentsNow))
    set.afterBy = await orderedFor(db, actor, orgId);
  const { row, ended } = await db.transaction(async (tx) => {
    const [updated] = await tx.update(issues).set(set).where(eq(issues.id, current.id)).returning();
    if (!updated) throw new NotFoundError("Issue not found");
    if (assignees && !sameAssignees(assignees, had)) await setAssignees(tx, updated, assignees);
    for (const e of events) await addActivity(tx, updated, { kind: "event", author, ...e });
    await enqueueIndex(tx, { orgId, kind: "issue", sourceId: updated.id });
    if (set.description !== undefined && (set.description.includes("[[") || current.description.includes("[["))) {
      await syncWikiLinks(tx, orgId, { type: "issue", id: updated.id, channelId: updated.channelId }, set.description);
    }
    // A task the right hand handed over that ends here: it tells the person it was for (`right-hand-follow.ts`).
    const ended =
      updated.status !== current.status
        ? await queueTaskEnd(tx, updated, { ...author, ...(actor.type === "agent" ? { runId: actor.runId } : {}) })
        : null;
    if (updated.status !== current.status) await queueAfterDone(tx, updated);
    if (linkedAfter?.status === "done") await queueAfterDone(tx, linkedAfter);
    return { row: updated, ended };
  });
  // A status or column set here is the agent's own word: starting work must not undo it (todo back to in progress).
  await linkRun(deps, actor, row, { start: !patch.status && !patch.columnId });
  // A new agent assignee joins the task's conversation (ADR 0145): a mention there reaches it.
  if (agentsOf(joined).length > 0 && row.conversationChannelId) {
    await admitTaskAgents(db, orgId, row.conversationChannelId, { ids: agentsOf(joined) });
  }
  const view = await one(db, (await reload(db, row)) ?? row);
  await announce(deps, orgId, view, "issue.updated");
  // The inbox: a new assignee, a status change for whoever follows it.
  if (joined.length > 0 || left.length > 0 || row.status !== current.status) {
    await notifyIssueChanged(deps, author, current, row, { added: joined, removed: left }).catch(() => {});
  }
  // After the inbox, so the row of this change is there to be done for them. Its job tells it if this fails.
  if (ended) await tellTaskEnd(deps, orgId, ended).catch(() => {});
  // Routines on `issue.updated`, with the id and what changed, never the text: a person's change, or a routine's work
  // (one routine starts the next when it saves a task), which never starts that same routine and starts another at
  // most `CHAINED_RUNS_PER_DAY` times a day.
  const by = events.length > 0 ? await changeOrigin(db, orgId, actor) : null;
  if (by && (by.kind === "person" || by.routineId)) {
    const changes = [...new Set(events.map((e) => e.event))];
    await fireRoutineEvent(
      deps,
      orgId,
      "issue.updated",
      {
        summary: `Task #${view.number} (id ${view.id}) changed: ${changes.join(", ")}`,
        issueId: view.id,
        number: view.number,
        changes,
        origin: by.kind,
      },
      {
        dedupeKey: `issue-updated:${row.id}:${row.updatedAt.getTime()}`,
        visibleTo: (userId) => personSees(db, userId, orgId, row),
        ...(by.routineId ? { exceptRoutineId: by.routineId, dailyCap: CHAINED_RUNS_PER_DAY } : {}),
      },
    ).catch(() => 0);
  }
  if (patch.addPullRequest && (await settleMergedBefore(deps, orgId, patch.addPullRequest.url)))
    return one(db, (await reload(db, row)) ?? row);
  return view;
}

const reload = async (db: Database, row: IssueRow) => (await db.select().from(issues).where(eq(issues.id, row.id)))[0];

/**
 * The criteria a person edited in place: a kept one keeps its id and its check (and who checked it), a new one
 * starts unchecked; the same limits as at creation (500 characters each, 50 in all, empty lines dropped).
 */
function editedCriteria(current: IssueRow["criteria"], next: { id?: string; text: string }[]): IssueRow["criteria"] {
  const byId = new Map(current.map((c) => [c.id, c]));
  const seen = new Set<string>();
  return next
    .map((c) => ({ id: c.id, text: c.text.trim().slice(0, 500) }))
    .filter((c) => c.text)
    .slice(0, 50)
    .map((c) => {
      const kept = c.id && !seen.has(c.id) ? byId.get(c.id) : undefined;
      if (kept) {
        seen.add(kept.id);
        return { ...kept, text: c.text };
      }
      return { id: Bun.randomUUIDv7(), text: c.text, done: false };
    });
}

/**
 * An agent's run touched this issue (an issue tool, or "implement" asked):
 * the run is linked to it, and an issue the agent has that is still "to do"
 * moves to "in progress" on its own.
 */
async function linkRun(deps: IssueDeps, actor: IssueActor, issue: IssueRow, opts?: { start: boolean }) {
  if (actor.type !== "agent" || !actor.runId) return;
  await startedWork(deps, issue, actor.agentId, [actor.runId], opts);
}

async function startedWork(
  deps: IssueDeps,
  issue: IssueRow,
  agentId: string,
  runIds: string[],
  { start = true }: { start?: boolean } = {},
) {
  if (runIds.length === 0) return;
  await deps.db
    .update(agentRuns)
    .set({ issueId: issue.id })
    .where(and(inArray(agentRuns.id, runIds), isNull(agentRuns.issueId), eq(agentRuns.orgId, issue.orgId)));
  if (!start) return;
  const [current] = await deps.db.select().from(issues).where(eq(issues.id, issue.id));
  const isMineToStart =
    current?.status === "todo" && (await isAssigned(deps.db, current.id, { type: "agent", id: agentId }));
  if (!current || !isMineToStart) return;
  await deps.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(issues)
      .set({ status: "in_progress", columnId: null, boardRank: topRank(), updatedAt: new Date() })
      .where(and(eq(issues.id, current.id), eq(issues.status, "todo")))
      .returning();
    if (!updated) return;
    await addActivity(tx, updated, {
      kind: "event",
      author: { type: "agent", id: agentId },
      text: `changed the status to ${STATUS_WORDS.in_progress} (automatic: the agent started)`,
      event: "status_changed",
      data: { from: "todo", to: "in_progress", auto: true },
    });
  });
}

/** Checks or unchecks one acceptance criterion. */
export async function setCriterion(
  deps: IssueDeps,
  actor: IssueActor,
  orgId: string,
  issueId: string,
  criterionId: string,
  done: boolean,
): Promise<IssueView> {
  const current = await findVisible(deps.db, actor, orgId, { id: issueId });
  const criterion = current.criteria.find((c) => c.id === criterionId);
  if (!criterion) throw new NotFoundError("Criterion not found");
  const criteria = current.criteria.map((c) =>
    c.id === criterionId ? { ...c, done, doneBy: done ? actorOf(actor) : null } : c,
  );
  const row = await deps.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(issues)
      .set({ criteria, updatedAt: new Date() })
      .where(and(eq(issues.id, current.id), eq(issues.status, current.status)))
      .returning();
    if (!updated) throw new NotFoundError("Issue not found");
    await addActivity(tx, updated, {
      kind: "event",
      author: actorOf(actor),
      text: `${done ? "checked" : "unchecked"} the criterion "${cutText(criterion.text, 80)}"`,
      event: "criterion_checked",
      data: { criterionId, done, text: cutText(criterion.text, 80) },
    });
    return updated;
  });
  await linkRun(deps, actor, row);
  const view = await one(deps.db, (await reload(deps.db, row)) ?? row);
  await announce(deps, orgId, view, "issue.updated");
  return view;
}

export async function listIssueActivity(db: Database, actor: IssueActor, orgId: string, issueId: string) {
  const issue = await findVisible(db, actor, orgId, { id: issueId });
  const rows = await db
    .select()
    .from(issueActivity)
    .where(eq(issueActivity.issueId, issue.id))
    .orderBy(issueActivity.createdAt, issueActivity.id);
  return rows.map(activityView);
}

/**
 * Files attached from a box (new issue, comment): at most 10, in the org, not in the trash and uploaded by
 * this author, so an id alone can't pull someone else's file into an issue.
 */
async function ownFiles(db: Database, actor: IssueActor, orgId: string, attachmentIds: string[] | undefined) {
  const ids = [...new Set(attachmentIds ?? [])].slice(0, 10);
  const files = await liveFiles(db, orgId, ids, actorOf(actor));
  if (files.length !== ids.length) throw new ValidationError("An attached file does not exist");
  return files;
}

/** `files` and, after them, the live ones of `linkFileIds` (checked by the caller), each once. */
async function withLinked(db: Executor, orgId: string, files: { id: string; title: string }[], linkFileIds?: string[]) {
  const ids = [...new Set(linkFileIds ?? [])].filter((id) => !files.some((f) => f.id === id));
  return [...files, ...(await liveFiles(db, orgId, ids))];
}

/** These files of the org not in the trash, in the order given; `by`: only the ones it uploaded. */
async function liveFiles(db: Executor, orgId: string, ids: string[], by: WorkActor | null = null) {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: artifacts.id, title: artifacts.title })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.orgId, orgId),
        inArray(artifacts.id, ids),
        isNull(artifacts.deletedAt),
        ...(by ? [eq(artifacts.createdByType, by.type), eq(artifacts.createdById, by.id)] : []),
      ),
    );
  return ids.flatMap((id) => rows.filter((f) => f.id === id));
}

/**
 * A limited task's files stay with it: a file its author brings that isn't in any conversation would be the whole
 * workspace's in the Drive, so it moves to the task's conversation, read by who sees the task (ADR 0151). One shared
 * with everyone there is then its conversation's alone; a list it was shared with stays (ADR 0157, amendment
 * 2026-11-17).
 */
async function keepFilesWithTask(
  deps: IssueDeps,
  actor: IssueActor,
  task: Pick<IssueRow, "id" | "orgId" | "restricted">,
  fileIds: string[],
) {
  if (!task.restricted || fileIds.length === 0) return;
  const { db } = deps;
  const { channelId } = await ensureTaskConversation(db, task.id);
  const by = actorOf(actor);
  const moved = await db
    .update(artifacts)
    .set({
      channelId,
      share: sql`(case when ${artifacts.share} = 'everyone' then 'conversation' else ${artifacts.share} end)`,
    })
    .where(
      and(
        eq(artifacts.orgId, task.orgId),
        inArray(artifacts.id, fileIds),
        isNull(artifacts.channelId),
        eq(artifacts.createdByType, by.type),
        eq(artifacts.createdById, by.id),
      ),
    )
    .returning({ id: artifacts.id });
  for (const f of moved) await enqueueIndex(db, { orgId: task.orgId, kind: "file", sourceId: f.id });
  if (moved.length > 0) await publishListChanged(deps.pubsub, task.orgId, "artifacts");
}

/**
 * A comment: a reply in the task's conversation (ADR 0145), on the chat's own path. A person's goes like any
 * message there (a mention wakes the agent, receipts, the working line); an agent's (`comment_issue`, a reply
 * mirrored from elsewhere) is its own message there. Drive files uploaded for it show on it and are linked to
 * the issue. Notifications come from the message (`notifications.message`).
 */
export async function commentIssue(
  deps: IssueDeps,
  actor: IssueActor,
  orgId: string,
  issueId: string,
  text: string,
  /** `linkFileIds`: as `createIssue`'s. */
  /** `untyped`: not the person's own words (`wordsOf`): a card's, or an AI app's that only sends tasks. */
  options: { attachmentIds?: string[]; linkFileIds?: string[]; untyped?: boolean } = {},
): Promise<IssueActivityView> {
  const body = text.trim().slice(0, 20_000);
  if (!body && (options.attachmentIds ?? []).length + (options.linkFileIds ?? []).length === 0)
    throw new ValidationError("Comment is empty");
  const issue = await findVisible(deps.db, actor, orgId, { id: issueId });
  const uploaded = await ownFiles(deps.db, actor, orgId, options.attachmentIds);
  const files = await withLinked(deps.db, orgId, uploaded, options.linkFileIds);
  const conversation = await conversationFor(deps.db, actor, issue);
  const message = await postInConversation(
    deps,
    actor,
    orgId,
    conversation,
    body,
    files.map((f) => f.id),
    options.untyped,
  );
  await keepFilesWithTask(
    deps,
    actor,
    issue,
    uploaded.map((f) => f.id),
  );
  const linked = [...issue.artifactIds, ...files.map((f) => f.id).filter((id) => !issue.artifactIds.includes(id))];
  const adds = linked.length > issue.artifactIds.length;
  await deps.db
    .update(issues)
    .set({
      updatedAt: new Date(),
      ...(files.length ? { artifactIds: linked } : {}),
      ...(adds && issue.afterIssueId ? { afterBy: await orderedFor(deps.db, actor, orgId) } : {}),
    })
    .where(eq(issues.id, issue.id));
  await linkRun(deps, actor, issue);
  return {
    id: message.id,
    kind: "comment",
    author: actorOf(actor),
    text: message.body,
    ...(files.length ? { attachments: files } : {}),
    createdAt: message.createdAt,
  };
}

/** A reply in the task's conversation by a person (the chat's send) or an agent (its own message). */
async function postInConversation(
  deps: IssueDeps,
  actor: IssueActor | { type: "agent"; agentId: string; runId?: string },
  orgId: string,
  at: TaskConversationRef,
  body: string,
  fileIds: string[] = [],
  untyped = false,
): Promise<MessageView> {
  if (!deps.pubsub) throw new Error("posting in a task's conversation needs pub/sub");
  if (actor.type === "person") {
    return postPersonMessage({ db: deps.db, pubsub: deps.pubsub }, actor.userId, orgId, at.channelId, {
      body,
      threadId: at.rootId,
      ...(fileIds.length ? { attachments: fileIds } : {}),
      ...(untyped ? { meta: { untyped } } : {}),
    });
  }
  const refs = fileIds.length
    ? await deps.db
        .select({ id: artifacts.id, version: artifacts.currentVersion, title: artifacts.title })
        .from(artifacts)
        .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, fileIds)))
    : [];
  // It saw the task (the caller's check): later mentions of it there reach it.
  await admitTaskAgents(deps.db, orgId, at.channelId, { ids: [actor.agentId] });
  const message = await insertMessage(deps.db, {
    orgId,
    channelId: at.channelId,
    threadId: at.rootId,
    author: actor.runId
      ? { type: "agent", agentId: actor.agentId, runId: actor.runId, hop: 1 }
      : { type: "agent", agentId: actor.agentId, runId: null, hop: 1, stretchId: null },
    body,
    ...(refs.length ? { meta: { artifacts: fileIds.flatMap((id) => refs.filter((r) => r.id === id)) } } : {}),
  });
  const [view] = (await withWikiLinks(deps.db, orgId, [messageView(message)])) as [MessageView];
  await publishMessageCreated(deps.pubsub, view);
  return view;
}

/**
 * After a reply in a task's conversation (ADR 0145): its files are linked to the task (its Anexos), and whoever sees
 * the task gets its card with the new count.
 */
export async function announceTaskConversation(deps: IssueDeps, orgId: string, messageId: string) {
  const message = await getMessage(deps.db, orgId, messageId);
  if (!message?.threadId) return;
  const [issue] = await deps.db
    .select()
    .from(issues)
    .where(and(eq(issues.orgId, orgId), eq(issues.conversationChannelId, message.channelId)));
  if (!issue) return;
  const files = fileIdsOf(message.meta).filter((id) => !issue.artifactIds.includes(id));
  const by: IssueActor | null =
    message.authorType === "person" && message.authorUserId
      ? { type: "person", userId: message.authorUserId }
      : message.authorAgentId
        ? {
            type: "agent",
            agentId: message.authorAgentId,
            channelId: message.channelId,
            runId: message.agentRunId ?? undefined,
          }
        : null;
  const row = files.length
    ? ((
        await deps.db
          .update(issues)
          // Appended in SQL: another write to the list meanwhile keeps its own.
          .set({
            artifactIds: sql`${issues.artifactIds} || array(select x from unnest(${`{${files.join(",")}}`}::uuid[]) x
              where not x = any(${issues.artifactIds}))`,
            // The files are part of what it asks (`updateIssue`).
            ...(issue.afterIssueId ? { afterBy: by && (await orderedFor(deps.db, by, orgId)) } : {}),
          })
          .where(eq(issues.id, issue.id))
          .returning()
      )[0] ?? issue)
    : issue;
  await announce(deps, orgId, await one(deps.db, row), "issue.updated");
}

/** The task's conversation for whoever sees the task, made on first use (opening it, ADR 0145). */
export async function openTaskConversation(
  db: Database,
  actor: IssueActor,
  orgId: string,
  issueId: string,
): Promise<TaskConversationRef> {
  return conversationFor(db, actor, await findVisible(db, actor, orgId, { id: issueId }));
}

/**
 * "Turn into issue": a message becomes an issue that keeps its channel's visibility, with the message's files (they
 * live where it was said, which the task's readers read).
 */
export async function issueFromMessage(
  deps: IssueDeps,
  userId: string,
  orgId: string,
  messageId: string,
  input: { title?: string } = {},
) {
  const message = await getMessage(deps.db, orgId, messageId);
  if (!message || message.deletedAt) throw new NotFoundError("Message not found");
  const actor: IssueActor = { type: "person", userId };
  const made = await conversationOf(deps.db, orgId, message.channelId);
  // Reading the message, not the task: an administrator reads a private channel, never someone's DM.
  if (!(await inConversation(deps.db, userId, orgId, message.channelId)))
    await requireChannelAccess(deps.db, userId, orgId, message.channelId).catch(() => {
      throw new NotFoundError("Message not found");
    });
  const firstLine = plainLines(message.body)[0] ?? plainLine(message.body);
  return createIssue(deps, actor, orgId, {
    title: input.title?.trim() || cutAtWord(firstLine, 120) || "New issue",
    description: message.body,
    source: { type: "message", channelId: message.channelId, messageId: message.id },
    channelId: made.tiedTo,
    ...(made.scope?.restricted ? { audience: { mode: "people", userIds: made.scope.audienceUserIds } } : {}),
    linkFileIds: fileIdsOf(message.meta),
  });
}

/**
 * "Ask Ada to implement": puts the agent first among the task's assignees and starts its work in the task's own conversation (ADR 0145), where
 * everyone who sees the task follows it and talks to it, on a short line from the person ("Please implement issue
 * #N", `meta.issueWorkStart`). The instructions never show in the chat: the run's context builds them from the
 * issue (`issueWorkBrief`). Criteria, PR and status stay on the issue. An issue made from a channel message gets one
 * discreet line there (`meta.issueTaken`); nothing else is posted in channels.
 */
/**
 * The task `issueId` (null: one being made) may wait on: one the actor sees, never itself nor one that waits on it,
 * however far back (a chain of waits always ends).
 */
async function waitedOn(db: Database, actor: IssueActor, orgId: string, issueId: string | null, afterId: string) {
  const after = UUID.test(afterId) ? await findVisible(db, actor, orgId, { id: afterId }).catch(() => null) : null;
  if (!after) throw new ValidationError("The task to wait on does not exist");
  for (let id: string | null = after.id, hop = 0; id && hop < 200; hop++) {
    if (id === issueId) throw new ValidationError("A task can't wait on itself or on a task that waits on it");
    const [next] = await db
      .select({ after: issues.afterIssueId })
      .from(issues)
      .where(and(eq(issues.orgId, orgId), eq(issues.id, id)));
    id = next?.after ?? null;
  }
  return after;
}

/**
 * Whose name a waiting task's start goes in: the person who set the order or changed what it asks, or the person behind
 * the agent's run. Null, nobody's: it doesn't start by itself.
 */
async function orderedFor(db: Database, actor: IssueActor, orgId: string) {
  if (actor.type === "person") return actor.userId;
  return actor.runId ? ((await runAuthorityById(db, orgId, actor.runId).catch(() => null))?.personId ?? null) : null;
}

/** The job that starts the tasks waiting on one that is done or whose pull request merged. */
export const TASK_AFTER_JOB = "issue.after_done";

/** A task just done: the ones waiting on it start, from a job (its own transaction, retried). */
export async function queueAfterDone(tx: Executor, issue: Pick<IssueRow, "id" | "orgId" | "status">) {
  if (issue.status !== "done") return;
  await enqueue(tx, {
    orgId: issue.orgId,
    kind: TASK_AFTER_JOB,
    payload: { issueId: issue.id },
    dedupeKey: `${TASK_AFTER_JOB}:${issue.id}:${Date.now()}`,
  });
}

/** A pull request as its task keeps it. `at`: when GitHub closed it or opened it again, the last heard. */
type LinkedPull = IssueView["pullRequests"][number] & { at?: string };
const pullsOf = (issue: Pick<IssueRow, "pullRequests">) => issue.pullRequests as unknown as LinkedPull[];

/** The tasks a pull request is linked to, whichever of its addresses each link has. */
async function tasksOfPull(db: Executor, orgId: string, url: string) {
  const number = pullRequestOf(url)?.number;
  const linked = (link: object) => sql`${issues.pullRequests} @> ${JSON.stringify([link])}::jsonb`;
  const rows = await db
    .select({ id: issues.id, pullRequests: issues.pullRequests })
    .from(issues)
    .where(and(eq(issues.orgId, orgId), or(linked({ url }), number ? linked({ number }) : undefined)));
  return rows.filter((r) => pullsOf(r).some((p) => samePullRequest(p.url, url)));
}

/**
 * What still holds a task open once a pull request of it merged, as its history says it; null when nothing does.
 * `going`: only the work still going on it, whose end closes the task by itself (`closeHeldTask`).
 */
export async function openOnTask(
  db: Executor,
  task: Pick<IssueRow, "id" | "orgId" | "criteria" | "blocked" | "pullRequests" | "conversationChannelId">,
): Promise<{ event: string; count: number; what: string; going?: true } | null> {
  const criteria = task.criteria.filter((c) => !c.done).length;
  if (criteria)
    return { event: "pr_merged_open_criteria", count: criteria, what: "acceptance criteria are not checked" };
  const steps = await db.$count(
    issues,
    and(
      eq(issues.orgId, task.orgId),
      eq(issues.parentIssueId, task.id),
      notInArray(issues.status, ["done", "canceled"]),
    ),
  );
  if (steps) return { event: "pr_merged_open_steps", count: steps, what: "sub-tasks are not finished" };
  const unfinished = { event: "pr_merged_open", count: 0, what: "the work isn't finished" };
  if (pullsOf(task).some((p) => !p.state)) return unfinished;
  // Work that failed stays marked on the task, though a later run on it finished the job.
  if (
    task.blocked &&
    !(
      task.blocked.reason === "failed" &&
      (await db.$count(
        agentRuns,
        and(
          eq(agentRuns.orgId, task.orgId),
          eq(agentRuns.issueId, task.id),
          eq(agentRuns.status, "done"),
          gt(agentRuns.finishedAt, new Date(task.blocked.since)),
        ),
      ))
    )
  )
    return unfinished;
  const { agentWorks } = schema;
  const going =
    (await db.$count(
      agentWorks,
      and(
        eq(agentWorks.orgId, task.orgId),
        eq(agentWorks.issueId, task.id),
        inArray(agentWorks.status, ["queued", "live"]),
      ),
    )) ||
    // An assignee's run asked in the task's conversation is linked to it only once it starts (`linkRunToIssue`).
    (await db.$count(
      agentRuns,
      and(
        eq(agentRuns.orgId, task.orgId),
        inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
        or(
          eq(agentRuns.issueId, task.id),
          task.conversationChannelId
            ? and(
                eq(agentRuns.channelId, task.conversationChannelId),
                inArray(
                  sql`${agentRuns.agentId}::text`,
                  db
                    .select({ id: issueAssignees.assigneeId })
                    .from(issueAssignees)
                    .where(and(eq(issueAssignees.issueId, task.id), eq(issueAssignees.assigneeType, "agent"))),
                ),
              )
            : undefined,
        ),
      ),
    ));
  return going ? { ...unfinished, going: true } : null;
}

/** A merge left the task `issueId` in review for what was open on it, and nobody moved it since. */
const heldAtMergeSql = (issueId: SQL) => sql<boolean>`coalesce((
  select a.event like 'pr\\_merged\\_open%' from ${issueActivity} a
  where a.issue_id = ${issueId} and (a.event = 'status_changed' or a.event like 'pr\\_merged%')
  order by a.created_at desc, a.id desc limit 1), false)`;

export const heldAtMerge = async (db: Executor, issueId: string) =>
  (await db.$count(issues, and(eq(issues.id, issueId), heldAtMergeSql(sql`${issueId}::uuid`)))) > 0;

/**
 * Work on a task ended (a background work, or a run): a task a merge had left in review closes when nothing else is
 * open on it. Under the task's lock, so of two that end together one closes it.
 */
export async function closeHeldTask(
  deps: IssueDeps,
  orgId: string,
  issueId: string,
  by: { type: "agent"; id: string; runId?: string },
) {
  const row = await deps.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(issues)
      .where(and(eq(issues.id, issueId), eq(issues.orgId, orgId)))
      .for("update");
    if (current?.status !== "in_review" || !(await heldAtMerge(tx, issueId)) || (await openOnTask(tx, current)))
      return null;
    const [updated] = await tx
      .update(issues)
      .set({ status: "done", blocked: null, columnId: null, boardRank: topRank(), updatedAt: new Date() })
      .where(eq(issues.id, issueId))
      .returning();
    if (!updated) return null;
    await addActivity(tx, updated, {
      kind: "event",
      author: { type: by.type, id: by.id },
      text: `changed the status to ${STATUS_WORDS.done} (automatic: its PR was merged and the work on it ended)`,
      event: "status_changed",
      data: { from: current.status, to: "done", auto: true },
    });
    await queueTaskEnd(tx, updated, by);
    await queueAfterDone(tx, updated);
    return updated;
  });
  if (row) await announce(deps, orgId, await one(deps.db, row), "issue.updated");
}

/**
 * A pull request was merged, closed or opened again on GitHub: each task it is linked to keeps that on the link, and a
 * merge moves a task in review to done, or says in its history what is still open there and leaves it in review. Each
 * end counts once per link, so a repeated event never closes a task someone reopened since, and a merge is final:
 * GitHub opens no merged pull request again, so anything after it came late. So did a close or a reopening older than
 * the last one heard (`at`). The tasks waiting on it are `queueAfterMerged`'s alone: a second job for the same merge
 * could start one twice.
 */
export async function settleLinkedPull(
  deps: IssueDeps,
  orgId: string,
  /** `at`: when GitHub closed it or opened it again. Always UTC to the second, so its text sorts as the time does. */
  pull: { url: string; state: "merged" | "closed" | "open"; at?: string },
  /** Who merged it: a member or an agent, else (`actor` null) only the name of the GitHub account. */
  by: { actor: WorkActor | null; login: string } = { actor: null, login: "" },
) {
  if (!pull.url) return;
  for (const { id } of await tasksOfPull(deps.db, orgId, pull.url)) {
    const row = await deps.db.transaction(async (tx) => {
      const [current] = await tx.select().from(issues).where(eq(issues.id, id)).for("update");
      if (!current) return null;
      const state = pull.state === "open" ? undefined : pull.state;
      const news = (p: LinkedPull) =>
        state === "merged" || !p.at || !pull.at || (p.state === state ? pull.at > p.at : pull.at >= p.at);
      const isIt = (p: LinkedPull) => samePullRequest(p.url, pull.url) && p.state !== "merged" && news(p);
      const link = pullsOf(current).find(isIt);
      if (!link) return null;
      const pullRequests = pullsOf(current).map((p) =>
        isIt(p) ? { ...p, state, at: pull.at || p.at } : p,
      ) as unknown as Record<string, unknown>[];
      const set: Partial<typeof issues.$inferInsert> = {
        pullRequests,
        ...(OPEN_FOR_WORK.has(current.status) ? { updatedAt: new Date() } : {}),
      };
      if (state !== "merged" || !OPEN_FOR_WORK.has(current.status)) {
        await tx.update(issues).set(set).where(eq(issues.id, id));
        return null;
      }
      const author = by.actor ??
        link.openedBy ?? { type: current.createdByType as WorkActor["type"], id: current.createdById };
      const outside = by.actor ? {} : { login: by.login };
      const whose = `merged PR #${link.number}${by.actor ? "" : ` (${by.login} on GitHub)`}`;
      // Taken out of review, someone still wants work on it: only its history says so.
      if (current.status !== "in_review") {
        const [kept] = await tx.update(issues).set(set).where(eq(issues.id, id)).returning();
        const data = { number: link.number, url: link.url, ...outside };
        if (kept) await addActivity(tx, kept, { kind: "event", author, text: whose, event: "pr_merged", data });
        return kept ?? null;
      }
      const open = await openOnTask(tx, { ...current, pullRequests });
      const [updated] = await tx
        .update(issues)
        .set({
          ...set,
          ...(open ? {} : { status: "done" as const, blocked: null, columnId: null, boardRank: topRank() }),
        })
        .where(eq(issues.id, id))
        .returning();
      if (!updated) return null;
      await addActivity(tx, updated, {
        kind: "event",
        author,
        text: `${whose}${open ? `, the task stays ${STATUS_WORDS.in_review}: ${open.what}` : ""}`,
        event: open?.event ?? "pr_merged",
        data: { number: link.number, url: link.url, ...(open?.count ? { count: open.count } : {}), ...outside },
      });
      if (open) return updated;
      await addActivity(tx, updated, {
        kind: "event",
        author,
        text: `changed the status to ${STATUS_WORDS.done} (automatic: its PR was merged)`,
        event: "status_changed",
        data: { from: current.status, to: "done", auto: true, ...outside },
      });
      await queueTaskEnd(tx, updated, { ...author, ...outside });
      return updated;
    });
    if (row) await announce(deps, orgId, await one(deps.db, row), "issue.updated");
  }
}

/**
 * A pull request linked after it merged: no event of it is coming, so the merge on record (`pr_merged`) settles it, as
 * the event does for one linked before. False when none is on record.
 */
async function settleMergedBefore(deps: IssueDeps, orgId: string, url: string) {
  const pull = pullRequestOf(url);
  const merge = pull && (await attributeSubject(deps.db, orgId, `${pull.repo}#${pull.number}`, "pr_merged"));
  if (!merge) return false;
  const { login, userId } = merge.details as { login?: string; userId?: string };
  const actor: WorkActor | null = merge.agentId
    ? { type: "agent", id: merge.agentId }
    : userId
      ? { type: "person", id: userId }
      : null;
  await settleLinkedPull(deps, orgId, { url, state: "merged" }, { actor, login: login ?? "" });
  await queueAfterMerged(deps.db, orgId, url);
  return true;
}

/** A pull request merged: the tasks it is linked to count as done for the ones waiting on them. */
export async function queueAfterMerged(tx: Executor, orgId: string, url: string) {
  if (!url) return;
  for (const l of await tasksOfPull(tx, orgId, url)) {
    await enqueue(tx, {
      orgId,
      kind: TASK_AFTER_JOB,
      payload: { issueId: l.id },
      dedupeKey: `${TASK_AFTER_JOB}:${l.id}:${url}`,
    });
  }
}

/**
 * The tasks waiting on `doneId` that nobody started yet ("Depois de"): each one's first agent starts on it in its own
 * conversation, as "Pedir à Ada" does, asked in the name of whoever set the order or last changed what it asks since
 * (`updateIssue`, files added in its conversation too). A task created by an agent without a person behind its run
 * (`afterBy` null, `createdByType === "agent"`) starts unattended as an agent message so it never borrows a person's
 * authority; a person-created task whose `afterBy` was cleared by an unattended edit still stays paused. One with no
 * agent, or an agent that person may no longer talk to, stays as it is: its card still offers Começar agora.
 */
export async function startWaitingTasks(deps: IssueDeps, orgId: string, doneId: string) {
  const waiting = await deps.db
    .select()
    .from(issues)
    .where(and(eq(issues.orgId, orgId), eq(issues.afterIssueId, doneId), eq(issues.status, "todo")));
  const assigneesByIssue = await assigneesOf(
    deps.db,
    waiting.map((w) => w.id),
  );
  let started = 0;
  for (const w of waiting) {
    const agent = (assigneesByIssue.get(w.id) ?? []).find((a) => a.type === "agent");
    if (!agent || (await wasAsked(deps.db, w.id))) continue;
    const by = w.afterBy;
    if (by) {
      const ok = await startWaitingTaskForPerson(deps, by, orgId, w.id, agent.id, doneId).catch((error) => {
        if (error instanceof NotFoundError || error instanceof ForbiddenError || error instanceof ValidationError) {
          return false;
        }
        throw error;
      });
      if (ok) started++;
      continue;
    }
    if (w.createdByType === "agent") {
      const ok = await startWaitingTaskAsAgent(deps, orgId, w, agent.id, doneId);
      if (ok) started++;
    }
  }
  return started;
}

/** Someone already asked an agent to do this task (Pedir, Começar agora, a hand-over). */
async function wasAsked(db: Executor, issueId: string) {
  const [asked] = await db
    .select({ id: issueActivity.id })
    .from(issueActivity)
    .where(and(eq(issueActivity.issueId, issueId), eq(issueActivity.event, "agent_asked")))
    .limit(1);
  return Boolean(asked);
}

/** Records why an automatic "Depois de" wake-up was refused under the row lock, without starting or escalating. */
async function recordAfterStartSkipped(
  tx: Executor,
  orgId: string,
  issueId: string,
  reason:
    | "creator_missing"
    | "creator_archived"
    | "executor_unavailable"
    | "executor_not_callable"
    | "requester_unauthorized",
  details: Record<string, unknown>,
) {
  await recordAudit(tx, {
    orgId,
    actor: { type: "system", id: null },
    action: "issue.after_start_skipped",
    target: { type: "issue", id: issueId },
    details: { reason, ...details },
    outcome: "refused",
  });
}

/**
 * Starts a waiting task in the name of `userId` (`afterBy`): locks the row and revalidates dependency link, `afterBy`,
 * current assignee, visibility, and audience before creating/admitting the task conversation or starting a run.
 */
async function startWaitingTaskForPerson(
  deps: IssueDeps,
  userId: string,
  orgId: string,
  issueId: string,
  agentId: string,
  afterIssueId: string,
): Promise<boolean> {
  const { db } = deps;
  if (!deps.pubsub) throw new Error("askAgentToImplement needs pub/sub");
  const pubsub = deps.pubsub;
  const actor: IssueActor = { type: "person", userId };
  const author: WorkActor = { type: "person", id: userId };
  const outcome = await db.transaction(async (tx) => {
    const txDb = tx as unknown as Database;
    const [locked] = await tx
      .select()
      .from(issues)
      .where(and(eq(issues.id, issueId), eq(issues.orgId, orgId)))
      .for("update");
    if (!locked) return null;
    if (
      locked.status !== "todo" ||
      locked.afterIssueId !== afterIssueId ||
      locked.afterBy !== userId ||
      (await wasAsked(tx, locked.id))
    ) {
      return null;
    }
    const had = await assigneesOfIssue(txDb, locked.id);
    const currentAgent = had.find((a) => a.type === "agent");
    if (currentAgent?.id !== agentId) return null;
    const visible = await findVisible(txDb, actor, orgId, { id: locked.id }).catch((error) => {
      if (error instanceof NotFoundError || error instanceof ForbiddenError) return null;
      throw error;
    });
    if (!visible) {
      await recordAfterStartSkipped(tx, orgId, locked.id, "requester_unauthorized", {
        agentId,
        userId,
        afterIssueId,
      });
      return null;
    }
    const agent = await getAgent(tx, orgId, agentId);
    if (!agent || agent.archivedAt) {
      await recordAfterStartSkipped(tx, orgId, locked.id, "executor_unavailable", {
        agentId,
        userId,
        afterIssueId,
      });
      return null;
    }
    if (!canTalkTo(agent, userId, await speakerFor(txDb, orgId, userId))) {
      await recordAfterStartSkipped(tx, orgId, locked.id, "requester_unauthorized", {
        agentId,
        userId,
        afterIssueId,
      });
      return null;
    }
    const asked: WorkActor = { type: "agent", id: agentId };
    const first = [asked, ...assigneesNotIn(had, [asked])];
    if (!sameAssignees(had, first)) await setAssignees(tx, locked, first);
    const conversation = await ensureTaskConversation(txDb, locked.id);
    await admitTaskAgents(tx, orgId, conversation.channelId, { ids: [agentId] });
    const start = await insertMessage(tx, {
      orgId,
      channelId: conversation.channelId,
      threadId: conversation.rootId,
      author: { type: "person", userId },
      body: `Please implement issue #${locked.number}.`,
      origin: "system",
      meta: {
        issueId: locked.id,
        issueWorkStart: true,
        bodyCode: "issue_work_start",
        bodyParams: { number: locked.number },
      },
    });
    const { run } = await enqueueRunJob(tx, start, agentId);
    await addActivity(tx, locked, {
      kind: "event",
      author,
      text: `asked ${agent.name} to implement`,
      event: "agent_asked",
      data: {
        agentId,
        agentName: agent.name,
        channelId: conversation.channelId,
        messageId: start.id,
        threadId: conversation.rootId,
        inConversation: true,
        auto: true,
      },
    });
    await recordAudit(tx, {
      orgId,
      actor: author,
      action: "issue.agent_asked",
      target: { type: "issue", id: locked.id },
      details: { agentId },
    });
    return { locked, conversation, start, runId: run?.id ?? null };
  });
  if (!outcome) return false;
  const { locked, conversation, start, runId } = outcome;
  const card: IssueWorkMeta = { issueId: locked.id, number: locked.number, title: locked.title, agentId };
  await publishMessageCreated(pubsub, messageView(start));
  if (runId) {
    await publishChannelEvent(pubsub, {
      type: "agent.thinking",
      channelId: conversation.channelId,
      threadId: conversation.rootId,
      agentId,
      runId,
    });
  }
  await announceTaken(deps, locked, card);
  await startedWork(deps, locked, agentId, runId ? [runId] : []);
  const fresh = await reload(db, locked);
  if (fresh) await announce(deps, orgId, await one(db, fresh), "issue.updated");
  return true;
}

/**
 * Starts a waiting task created by an agent without a person behind its run (`afterBy` null): posts the start line as
 * an agent message (`origin: "agent"`) so the triggered run stays unattended and never escalates to person authority.
 * Revalidates dependency link, current assignee, active creator identity, and executor authority under the row lock
 * before admitting or starting; never falls back to the executor's identity when the creator is missing or archived.
 */
async function startWaitingTaskAsAgent(
  deps: IssueDeps,
  orgId: string,
  issue: IssueRow,
  agentId: string,
  afterIssueId: string,
): Promise<boolean> {
  const { db } = deps;
  if (!deps.pubsub) throw new Error("startWaitingTaskAsAgent needs pub/sub");
  const pubsub = deps.pubsub;
  const outcome = await db.transaction(async (tx) => {
    const txDb = tx as unknown as Database;
    const [locked] = await tx
      .select()
      .from(issues)
      .where(and(eq(issues.id, issue.id), eq(issues.orgId, orgId)))
      .for("update");
    if (!locked) return null;
    if (
      locked.status !== "todo" ||
      locked.afterIssueId !== afterIssueId ||
      locked.afterBy !== null ||
      locked.createdByType !== "agent" ||
      (await wasAsked(tx, locked.id))
    ) {
      return null;
    }
    const had = await assigneesOfIssue(txDb, locked.id);
    const currentAgent = had.find((a) => a.type === "agent");
    if (currentAgent?.id !== agentId) return null;
    const agent = await getAgent(tx, orgId, agentId);
    if (!agent || agent.archivedAt) {
      await recordAfterStartSkipped(tx, orgId, locked.id, "executor_unavailable", {
        agentId,
        creatorId: locked.createdById || null,
        afterIssueId,
      });
      return null;
    }
    const creator =
      locked.createdById && UUID.test(locked.createdById)
        ? locked.createdById === agent.id
          ? agent
          : await getAgent(tx, orgId, locked.createdById)
        : null;
    if (!creator) {
      await recordAfterStartSkipped(tx, orgId, locked.id, "creator_missing", {
        agentId,
        creatorId: locked.createdById || null,
        afterIssueId,
      });
      return null;
    }
    if (creator.archivedAt) {
      await recordAfterStartSkipped(tx, orgId, locked.id, "creator_archived", {
        agentId,
        creatorId: creator.id,
        afterIssueId,
      });
      return null;
    }
    if (creator.id !== agent.id && !(await callableAgents(tx, orgId, creator.id, [agent.id])).has(agent.id)) {
      await recordAfterStartSkipped(tx, orgId, locked.id, "executor_not_callable", {
        agentId,
        creatorId: creator.id,
        afterIssueId,
      });
      return null;
    }
    const starterAgentId = creator.id;
    const asked: WorkActor = { type: "agent", id: agentId };
    const first = [asked, ...assigneesNotIn(had, [asked])];
    if (!sameAssignees(had, first)) await setAssignees(tx, locked, first);
    const conversation = await ensureTaskConversation(txDb, locked.id);
    await admitTaskAgents(tx, orgId, conversation.channelId, { ids: [agentId] });
    const author: WorkActor = { type: "agent", id: starterAgentId };
    const start = await insertMessage(tx, {
      orgId,
      channelId: conversation.channelId,
      threadId: conversation.rootId,
      author: { type: "agent", agentId: starterAgentId, runId: null, hop: 0, stretchId: null },
      body: `Please implement issue #${locked.number}.`,
      origin: "agent",
      meta: {
        issueId: locked.id,
        issueWorkStart: true,
        bodyCode: "issue_work_start",
        bodyParams: { number: locked.number },
      },
    });
    const { run } = await enqueueRunJob(tx, start, agentId);
    await addActivity(tx, locked, {
      kind: "event",
      author,
      text: `asked ${agent.name} to implement`,
      event: "agent_asked",
      data: {
        agentId,
        agentName: agent.name,
        channelId: conversation.channelId,
        messageId: start.id,
        threadId: conversation.rootId,
        inConversation: true,
        auto: true,
      },
    });
    await recordAudit(tx, {
      orgId,
      actor: author,
      action: "issue.agent_asked",
      target: { type: "issue", id: locked.id },
      details: { agentId },
    });
    return { locked, conversation, start, runId: run?.id ?? null };
  });
  if (!outcome) return false;
  const { locked, conversation, start, runId } = outcome;
  const card: IssueWorkMeta = { issueId: locked.id, number: locked.number, title: locked.title, agentId };
  await publishMessageCreated(pubsub, messageView(start));
  if (runId) {
    await publishChannelEvent(pubsub, {
      type: "agent.thinking",
      channelId: conversation.channelId,
      threadId: conversation.rootId,
      agentId,
      runId,
    });
  }
  await announceTaken(deps, locked, card);
  await startedWork(deps, locked, agentId, runId ? [runId] : []);
  const fresh = await reload(db, locked);
  if (fresh) await announce(deps, orgId, await one(db, fresh), "issue.updated");
  return true;
}

export async function askAgentToImplement(
  deps: IssueDeps,
  userId: string,
  orgId: string,
  issueId: string,
  agentId: string,
  /**
   * The right hand handing it on for `userId` from its run (ADR 0137 §13): the start is written as it, never in the
   * person's name, and is a `note` row of that run, so what comes of it goes back to their DM (`reportHandOffs`).
   */
  by?: { agentId: string; runId: string; hop: number },
  /** Started on its own: the task it waited on is done ("Depois de"); its history marks it automatic. */
  auto = false,
): Promise<IssueView> {
  const { db } = deps;
  if (!deps.pubsub) throw new Error("askAgentToImplement needs pub/sub");
  const pubsub = deps.pubsub;
  const actor: IssueActor = { type: "person", userId };
  const issue = await findVisible(db, actor, orgId, { id: issueId });
  const agent = await getAgent(db, orgId, agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  if (!canTalkTo(agent, userId, await speakerFor(db, orgId, userId))) throw await audienceError(db, agent, userId);
  // It goes first among whoever has the task, everyone else staying: the first agent is the one the task's
  // conversation answers with (ADR 0188).
  const had = await assigneesOfIssue(db, issue.id);
  const asked: WorkActor = { type: "agent", id: agentId };
  const first = [asked, ...assigneesNotIn(had, [asked])];
  const updated = sameAssignees(had, first)
    ? await one(db, issue, userId)
    : await updateIssue(deps, actor, orgId, issue.id, { assignees: first });
  const conversation = await ensureTaskConversation(db, issue.id);
  await admitTaskAgents(db, orgId, conversation.channelId, { ids: [agentId] });
  const card: IssueWorkMeta = { issueId: issue.id, number: issue.number, title: issue.title, agentId };
  const author: WorkActor = by ? { type: "agent", id: by.agentId } : { type: "person", id: userId };
  const outcome = await db.transaction(async (tx) => {
    if (auto) {
      const [locked] = await tx
        .select({ status: issues.status })
        .from(issues)
        .where(and(eq(issues.id, issue.id), eq(issues.orgId, orgId)))
        .for("update");
      if (locked?.status !== "todo" || (await wasAsked(tx, issue.id))) return null;
    }
    const consultationId = Bun.randomUUIDv7();
    // What starts the run, in the conversation: short and human (shown in the person's language).
    const start = await insertMessage(tx, {
      orgId,
      channelId: conversation.channelId,
      threadId: conversation.rootId,
      author: by ? { type: "agent", agentId: by.agentId, runId: by.runId, hop: by.hop } : { type: "person", userId },
      body: `Please implement issue #${issue.number}.`,
      origin: by ? "agent" : "system",
      meta: {
        issueId: issue.id,
        issueWorkStart: true,
        bodyCode: "issue_work_start",
        bodyParams: { number: issue.number },
        ...(by ? { agentNote: { runId: by.runId }, consultation: { id: consultationId } } : {}),
      },
    });
    const { run, steered } = await enqueueRunJob(tx, start, agentId);
    const targetRunId = run?.id ?? steered;
    let trace: Message | null = null;
    if (by) {
      const [row] = await tx
        .insert(agentConsultations)
        .values({
          id: consultationId,
          orgId,
          kind: "note",
          askerRunId: by.runId,
          askerAgentId: by.agentId,
          targetAgentId: agentId,
          channelId: conversation.channelId,
          messageId: start.id,
          targetRunId,
          waitId: `async:${Bun.randomUUIDv7()}`,
          question: `Work on task #${issue.number}: ${issue.title}`.slice(0, 2_000),
          chain: [by.agentId],
          expiresAt: new Date(Date.now() + TASK_HAND_OFF_TTL_MS),
          forUserId: (await runAuthorityById(tx, orgId, by.runId)).personId,
          askerReadOutside: await runReadOutsideById(tx, orgId, by.runId),
        })
        .returning();
      // The person's DM with the agent shows the hand-off, as any other agent's request (`traceHandOff`).
      trace = row ? await traceHandOff(tx, row) : null;
      // The right hand looks at it again a day later, for the person it handed it over for.
      await queueTaskCheck(tx, orgId, consultationId);
    }
    await addActivity(tx, issue, {
      kind: "event",
      author,
      text: `asked ${agent.name} to implement`,
      event: "agent_asked",
      data: {
        agentId,
        agentName: agent.name,
        channelId: conversation.channelId,
        messageId: start.id,
        threadId: conversation.rootId,
        inConversation: true,
        ...(auto ? { auto: true } : {}),
      },
    });
    await recordAudit(tx, {
      orgId,
      actor: author,
      action: "issue.agent_asked",
      target: { type: "issue", id: issue.id },
      details: { agentId },
      ...(by ? { runId: by.runId, onBehalfOfUserId: userId } : {}),
    });
    return { start, runId: run?.id ?? null, consultationId: by ? consultationId : null, trace };
  });
  if (!outcome) return updated;
  const { start, runId, consultationId, trace } = outcome;
  await publishMessageCreated(pubsub, messageView(start));
  if (trace) await publishMessageCreated(pubsub, messageView(trace)).catch(() => {});
  if (runId) {
    await publishChannelEvent(pubsub, {
      type: "agent.thinking",
      channelId: conversation.channelId,
      threadId: conversation.rootId,
      agentId,
      runId,
    });
  }
  await announceTaken(deps, issue, card);
  await startedWork(deps, issue, agentId, runId ? [runId] : []);
  // Handed by the right hand: the work reports in the person's DM, and this card follows it by itself.
  if (consultationId) await handOverWork(deps, consultationId).catch(() => null);
  const fresh = await reload(db, issue);
  if (!fresh) return updated;
  const view = await one(db, fresh);
  await announce(deps, orgId, view, "issue.updated");
  return view;
}

/** How long a hand-off of a task waits before it counts as hung while its agent hasn't started (the work extends it). */
const TASK_HAND_OFF_TTL_MS = 15 * 60_000;

/** An issue made from a channel message: one discreet line there ("Ada took issue #24"), never a thread. */
async function announceTaken(deps: IssueDeps, issue: IssueRow, card: IssueWorkMeta) {
  const source = issue.source as IssueSource;
  // Limited since it was made: the people of the message's channel may not see it.
  if (source.type !== "message" || !deps.pubsub || issue.restricted) return;
  const origin = await getMessage(deps.db, issue.orgId, source.messageId);
  if (!origin || origin.channelId !== source.channelId) return;
  const [channel] = await deps.db
    .select({ kind: channels.kind, archivedAt: channels.archivedAt })
    .from(channels)
    .where(eq(channels.id, origin.channelId));
  if (!channel || channel.archivedAt) return;
  const line = await insertMessage(deps.db, {
    orgId: issue.orgId,
    channelId: origin.channelId,
    threadId: origin.threadId,
    author: { type: "agent", agentId: card.agentId, runId: null, hop: 0, stretchId: null },
    body: `Took issue #${card.number}: ${card.title}`.slice(0, 2_000),
    meta: { issueTaken: card, bodyCode: "issue_taken", bodyParams: { number: card.number } },
  });
  await publishMessageCreated(deps.pubsub, messageView(line));
}

/**
 * An agent's reply to a task it was asked to implement (trigger `meta.issueId`) goes to the task's conversation,
 * unless it was written there already (ADR 0145: where "Pedir ao" works now; older work threads lived in a DM), or
 * in the channel whose thread is the task's conversation (ADR 0334).
 */
export async function mirrorReplyToIssue(
  deps: IssueDeps,
  run: { orgId: string; agentId: string; channelId: string },
  issueId: string,
  text: string,
) {
  const [issue] = await deps.db
    .select()
    .from(issues)
    .where(and(eq(issues.id, issueId), eq(issues.orgId, run.orgId)));
  if (!issue || issue.conversationChannelId === run.channelId) return;
  const actor: IssueActor = { type: "agent", agentId: run.agentId, channelId: run.channelId };
  if ((await conversationFor(deps.db, actor, issue)).channelId === run.channelId) return;
  await commentIssue(deps, actor, run.orgId, issueId, text);
}

/**
 * A run started in an issue's work thread (or on its start message) works on that issue, as if it had
 * touched it with a tool: the issue shows it working instead of stalled. Only while the issue is open and
 * still this agent's.
 */
export async function linkRunToIssue(
  deps: IssueDeps,
  run: { id: string; orgId: string; agentId: string },
  issueId: string,
) {
  const [issue] = await deps.db
    .select()
    .from(issues)
    .where(and(eq(issues.id, issueId), eq(issues.orgId, run.orgId)));
  // The issue's work is its latest linked run: a run in the thread of an agent it was taken from would hide
  // its assignees'.
  if (!issue || !OPEN_FOR_WORK.has(issue.status)) return;
  if (!(await isAssigned(deps.db, issue.id, { type: "agent", id: run.agentId }))) return;
  await startedWork(deps, issue, run.agentId, [run.id]);
}

const OPEN_TASKS_SHOWN = 5;

/**
 * A run's reminder of the agent's open tasks: issues assigned to it, not done or canceled, that it can see
 * from the run's channel, newest activity first. `updates`: it has the tools to keep them updated. Null when
 * there are none.
 */
export async function openTasksBrief(
  db: Database,
  orgId: string,
  agentId: string,
  channelId: string,
  updates: boolean,
  /** A personal workspace (ADR 0159): the person, not a team, sees the work. */
  personal = false,
) {
  const visible = await agentSearchChannels(db, orgId, agentId, channelId);
  const rows = await db
    .select({
      number: issues.number,
      title: issues.title,
      status: issues.status,
      criteria: issues.criteria,
      project: issueProjects.name,
    })
    .from(issues)
    .leftJoin(issueProjects, eq(issueProjects.id, issues.projectId))
    .where(
      and(
        eq(issues.orgId, orgId),
        assignedSql("issues", "agent", sql`${agentId}`),
        inArray(issues.status, [...OPEN_FOR_WORK]),
        // What `canSee` lets it read from here: an issue of a private channel or DM would leak its title.
        or(
          and(eq(issues.restricted, false), isNull(issues.channelId)),
          inArray(issues.channelId, visible),
          seenFromDmSql(orgId, channelId, sql`${issues.channelId}`),
          // From a task's own conversation: that task (ADR 0145), and what's tied to the same place.
          eq(issues.conversationChannelId, channelId),
          sql`${issues.channelId} = (select t.channel_id from ${issues} t where t.conversation_channel_id = ${channelId}::uuid)`,
          // Limited to people: in a DM of someone it names.
          sql`${issues.restricted} and exists (select 1
            from ${channelMembers} dm_m join ${channels} dm on dm.id = dm_m.channel_id and dm.kind = 'dm'
            where dm_m.channel_id = ${channelId}::uuid and dm_m.user_id = any(${issues.audienceUserIds}))`,
        ),
      ),
    )
    .orderBy(desc(issues.updatedAt))
    .limit(OPEN_TASKS_SHOWN);
  if (rows.length === 0) return null;
  return [
    "# Your open tasks",
    "Issues assigned to you, latest activity first:",
    ...rows.map((r) => {
      const done = r.criteria.filter((c) => c.done).length;
      const facts = [
        r.status,
        ...(r.project ? [`project ${r.project}`] : []),
        ...(r.criteria.length ? [`criteria ${done}/${r.criteria.length}`] : []),
      ];
      return `- #${r.number} ${r.title} (${facts.join(", ")})`;
    }),
    ...(updates
      ? [
          `When what you're doing belongs to one of them, keep that task updated as you go: a short progress comment (\`comment_issue\`) and each criterion as you meet it (\`update_issue\`); its status moves on its own. That also ties your run to it, so ${personal ? "the person" : "the team"} sees you working on it.`,
        ]
      : []),
  ].join("\n");
}

registerDocumentBuilder("issue", async (db, orgId, id) => {
  const [i] = await db
    .select()
    .from(issues)
    .where(and(eq(issues.id, id), eq(issues.orgId, orgId)));
  if (!i) return null;
  return {
    orgId,
    kind: "issue",
    sourceId: i.id,
    // A limited task is its own scope: only who sees it searches it (`searchForUser`).
    channelIds: i.restricted ? [i.id] : i.channelId ? [i.channelId] : [],
    title: `#${i.number} ${i.title}`,
    body: [i.description, ...i.criteria.map((c) => c.text)].join("\n").slice(0, 20_000),
    createdAt: i.createdAt,
  };
});

/**
 * Links a background work to its card (ADR 0121 §4): issue `number` when the agent named one it can see, else the issue
 * the run already works on, else a new card assigned to the agent in the conversation's channel (who reads the
 * conversation sees it). An existing card's criteria are never touched. Returns the issue's id.
 */
export async function linkIssueToWork(
  deps: IssueDeps,
  work: WorkRow,
  run: { id: string; orgId: string; agentId: string; channelId: string; issueId: string | null },
  input: { number?: number; description: string },
): Promise<string | null> {
  let actor: IssueActor = { type: "agent", agentId: run.agentId, channelId: run.channelId, runId: run.id };
  let source: IssueSource = {
    type: "agent",
    agentId: run.agentId,
    workId: work.id,
    channelId: work.channelId,
    messageId: work.anchorMessageId,
  };
  // Handed work: the card is the hand-off's, made by the agent that handed it, from where the person asked it.
  const [handOff] = work.consultationId
    ? await deps.db
        .select({ agentId: agentConsultations.askerAgentId, runId: agentRuns.id, ask: agentRuns.triggerMessageId })
        .from(agentConsultations)
        .innerJoin(agentRuns, eq(agentRuns.id, agentConsultations.askerRunId))
        .where(eq(agentConsultations.id, work.consultationId))
    : [];
  if (handOff) {
    actor = { type: "agent", agentId: handOff.agentId, channelId: work.channelId, runId: handOff.runId };
    source = {
      type: "agent",
      agentId: handOff.agentId,
      workId: work.id,
      channelId: work.channelId,
      messageId: handOff.ask,
    };
  }
  let issueId: string | null = null;
  if (input.number !== undefined) {
    // Only a card the person behind the work can read, in this conversation or workspace-wide: its updates must not
    // carry the conversation to readers it doesn't have.
    const found = work.requestedByUserId
      ? await findVisible(deps.db, { type: "person", userId: work.requestedByUserId }, run.orgId, {
          number: input.number,
        }).catch(() => null)
      : null;
    issueId =
      found && !found.restricted && (found.channelId === null || found.channelId === work.channelId) ? found.id : null;
  }
  issueId ??= run.issueId;
  if (!issueId) {
    const created = await createIssue(deps, actor, run.orgId, {
      title: work.title,
      description: input.description,
      assignees: [{ type: "agent", id: run.agentId }],
      source,
      channelId: work.channelId,
    });
    issueId = created.id;
  }
  await deps.db.update(schema.agentWorks).set({ issueId }).where(eq(schema.agentWorks.id, work.id));
  await deps.db
    .update(agentRuns)
    .set({ issueId })
    .where(and(eq(agentRuns.workId, work.id), isNull(agentRuns.issueId)));
  await setWorkIssueState(deps, { ...work, issueId }, {});
  return issueId;
}

/**
 * A card follows its work (ADR 0121 §4): queued → A fazer, working → Em andamento, waiting on a person, paused or
 * failed → the blocked badge in its stage, done → Feito (in review when the agent moved it there or a criterion is
 * still open; a merge that only this work held closes it then), stopped → back to A fazer. An update is an activity
 * event on it.
 */
export async function setWorkIssueState(
  deps: IssueDeps,
  work: Pick<WorkRow, "id" | "orgId" | "agentId" | "issueId">,
  input: { update?: string; plan?: boolean; ended?: "done" | "failed" | "canceled" },
) {
  if (!work.issueId) return;
  const view = (await workViews(deps.db, work.orgId, [work.id])).get(work.id);
  const [current] = await deps.db.select().from(issues).where(eq(issues.id, work.issueId));
  if (!view || !current) return;
  // Its work doesn't open a canceled task again, but its line in the chats follows the work (ADR 0335).
  if (current.status === "canceled") return announce(deps, work.orgId, await one(deps.db, current), "issue.updated");
  const now = new Date();
  let status: IssueStatus = current.status;
  let blocked: IssueRow["blocked"] = null;
  const ended = input.ended ?? (view.status === "live" || view.status === "queued" ? null : view.status);
  // A run ending "done" only means its turn ended: with criteria still open the work isn't finished, a person reviews it.
  if (ended === "done")
    status = corvusStrictTaskProofEnabled()
      ? current.status === "done"
        ? "done"
        : "in_review"
      : current.status === "in_review" || current.status === "done"
        ? current.status
        : current.criteria.some((c) => !c.done)
          ? "in_review"
          : "done";
  else if (ended === "canceled") status = "todo";
  else if (ended === "failed") blocked = { reason: "failed", since: now.toISOString(), text: view.errorCode ?? "" };
  else if (view.state === "queued") status = current.status === "done" ? current.status : "todo";
  else {
    if (current.status === "todo" || current.status === "done") status = "in_progress";
    // Paused with every other agent, it stopped on nothing of its own: its card stays as it was at work.
    if (view.state && view.state !== "working" && view.state !== "agents_paused")
      blocked = { reason: view.state, since: current.blocked?.since ?? now.toISOString() };
  }
  const author: WorkActor = { type: "agent", id: work.agentId };
  const row = await deps.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(issues)
      .set({
        blocked,
        updatedAt: now,
        ...(status !== current.status ? { status, columnId: null, boardRank: topRank() } : {}),
      })
      .where(and(eq(issues.id, current.id), eq(issues.status, current.status)))
      .returning();
    if (!updated) return null;
    if (status !== current.status) {
      await addActivity(tx, updated, {
        kind: "event",
        author,
        text: `changed the status to ${STATUS_WORDS[status]} (automatic: background work)`,
        event: "status_changed",
        data: { from: current.status, to: status, auto: true },
      });
      await queueTaskEnd(tx, updated, author);
      await queueAfterDone(tx, updated);
    }
    if (input.update) {
      await addActivity(tx, updated, {
        kind: "event",
        author,
        text: input.update,
        event: "work_update",
        data: { text: input.update, workId: work.id, auto: true },
      });
    }
    if (ended === "canceled" && view.canceledByUserId) {
      await addActivity(tx, updated, {
        kind: "event",
        author,
        text: "stopped",
        event: "work_stopped",
        data: { byUserId: view.canceledByUserId, workId: work.id, auto: true },
      });
    }
    return updated;
  });
  if (!row) return;
  await announce(deps, work.orgId, await one(deps.db, row), "issue.updated");
  if (ended === "done") await closeHeldTask(deps, work.orgId, row.id, { type: "agent", id: work.agentId });
}

/** A task's steps at every depth (`union`: a loop ends). */
async function stepsOf(db: Database, task: Pick<IssueRow, "id" | "orgId">) {
  const tree = rowsOf<{ id: string }>(
    await db.execute(sql`with recursive tree as (
        select s.id from ${issues} s where s.parent_issue_id = ${task.id}::uuid and s.org_id = ${task.orgId}::uuid
        union
        select s.id from ${issues} s join tree on s.parent_issue_id = tree.id
      ) select id from tree`),
  );
  if (tree.length === 0) return [];
  return db
    .select()
    .from(issues)
    .where(
      inArray(
        issues.id,
        tree.map((t) => t.id),
      ),
    );
}

const sameList = (a: readonly string[], b: readonly string[]) => [...a].sort().join() === [...b].sort().join();

/** Who reads each of these tasks' conversations now, as `channelId userId`. */
async function conversationReaders(db: Database, orgId: string, ids: string[]) {
  const rows = rowsOf<{ channel_id: string; user_id: string }>(
    await db.execute(sql`select t.conversation_channel_id as channel_id, om.user_id
      from ${issues} t join ${organizationMembers} om on om.org_id = t.org_id
      where t.org_id = ${orgId}::uuid and t.id = any(${`{${ids.join(",")}}`}::uuid[])
        and t.conversation_channel_id is not null and ${taskSeenSql("t", sql`om.user_id`)}`),
  );
  return new Set(rows.map((r) => `${r.channel_id} ${r.user_id}`));
}

/**
 * Changes who sees a task (ADR 0151), by anyone who can edit it. Limited, its steps go with it at every depth: a step
 * left open would show what the task keeps. A step with a list of its own keeps it, so nobody new reads it, and a
 * person assigned to a step stays on it. To everyone, steps stay as they are, so a step someone kept back isn't shown.
 * Who loses it loses its notifications and, at once, the conversation they have open; everyone's boards read again from
 * an event that says nothing about it.
 */
export async function setIssueAudience(
  deps: IssueDeps,
  actor: IssueActor,
  orgId: string,
  issueId: string,
  audience: Audience,
) {
  const { db } = deps;
  const current = await findVisible(db, actor, orgId, { id: issueId });
  const scope = await chosenScope(db, actor, orgId, audience, peopleOf(await assigneesOfIssue(db, current.id)));
  const tied = (await tiedPeople(db, [current])).has(current.channelId ?? "");
  const unchanged = current.restricted
    ? scope.restricted && sameList(scope.audienceUserIds, current.audienceUserIds)
    : !scope.restricted && !tied;
  if (unchanged) return one(db, current, readerOf(actor));
  const steps = scope.restricted
    ? (await stepsOf(db, current)).filter(
        (s) => !s.restricted || (current.restricted && sameList(s.audienceUserIds, current.audienceUserIds)),
      )
    : [];
  const changed = [current.id, ...steps.map((s) => s.id)];
  const stepAssignees = await assigneesOf(
    db,
    steps.map((s) => s.id),
  );
  const readers = await conversationReaders(db, orgId, changed);
  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(issues)
      .set({ ...scope, updatedAt: new Date() })
      .where(and(eq(issues.id, current.id), eq(issues.status, current.status)))
      .returning();
    if (!updated) throw new NotFoundError("Issue not found");
    for (const s of steps) {
      const assigned = peopleOf(stepAssignees.get(s.id) ?? []);
      await tx
        .update(issues)
        .set({ ...scope, audienceUserIds: [...new Set([...scope.audienceUserIds, ...assigned])].sort() })
        .where(eq(issues.id, s.id));
    }
    await addActivity(tx, updated, {
      kind: "event",
      author: actorOf(actor),
      text: audience.mode === "everyone" ? "showed the task to everyone" : "changed who sees the task",
      event: "audience_changed",
      data: { mode: audience.mode, from: current.channelId },
    });
    await recordAudit(tx, {
      orgId,
      actor: actor.type === "person" ? { type: "person", id: actor.userId } : { type: "agent", id: actor.agentId },
      action: "issue.audience_changed",
      target: { type: "issue", id: current.id },
      details: { mode: audience.mode, userIds: scope.audienceUserIds },
    });
    for (const id of changed) await enqueueIndex(tx, { orgId, kind: "issue", sourceId: id });
    await tx.execute(sql`delete from ${notifications} n using ${issues} t
      where n.org_id = ${orgId}::uuid and t.id = any(${`{${changed.join(",")}}`}::uuid[])
        and n.source->>'issueId' = t.id::text and not ${taskSeenSql("t", sql`n.user_id`)}`);
    return updated;
  });
  await keepFilesWithTask(deps, actor, row, row.artifactIds);
  const still = await conversationReaders(db, orgId, changed);
  for (const reader of readers) {
    if (still.has(reader)) continue;
    const [channelId, userId] = reader.split(" ") as [string, string];
    await publishOrgEvent(deps.pubsub, { type: "membership.revoked", orgId, userId, channelId });
  }
  await publishOrgEvent(deps.pubsub, {
    type: "org.broadcast",
    orgId,
    event: { type: "issue.audience", issueId: current.id },
  });
  return one(db, (await reload(db, row)) ?? row, readerOf(actor));
}

/**
 * Someone is gone from the workspace, a person who left it or an agent archived or deleted: they leave every task they
 * were on (ADR 0188), and whoever sees those tasks hears it. `taken`: the tasks, when the caller took them off already
 * (`dropAssignee`, inside its own transaction).
 */
export async function unassignGone(deps: IssueDeps, orgId: string, who: WorkActor, taken?: string[]) {
  await announceTasks(deps, orgId, taken ?? (await dropAssignee(deps.db, orgId, who)));
}

/** Whoever sees these tasks hears who has them now (an archive handed them over, an unarchive gave them back). */
export async function announceTasks(deps: IssueDeps, orgId: string, ids: readonly string[]) {
  if (ids.length === 0) return;
  const rows = await deps.db
    .select()
    .from(issues)
    .where(inArray(issues.id, [...ids]));
  for (const view of await views(deps.db, rows)) await announce(deps, orgId, view, "issue.updated").catch(() => {});
}
