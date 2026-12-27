import { and, type Database, eq, inArray, schema } from "@agenteschat/db";
import { ForbiddenError, NotFoundError } from "../errors";
import { type IssueColumnView, listIssueColumns } from "../issue-columns";
import {
  getIssueDetail,
  type IssueActivityView,
  type IssuePriority,
  type IssueStatus,
  type IssueWork,
  listIssueActivity,
  listIssues,
  type WorkActor,
} from "../issues";
import { listMessages } from "../messages";
import type { SurfaceViewSession } from "./views";

/**
 * What the pages opened from an outside chat show (ADR 0187 §12), each read as the linked person through the app's
 * own readers, so the app's rule of who sees what holds here too. Only what a page draws leaves: a task without its
 * audience, its source or who made it; a person or an agent as a name and a face.
 */

const { agents, users, organizationMembers } = schema;

/** How much of a task's history and conversation a page shows: the latest. */
const TASK_ACTIVITY = 20;
const TASK_MESSAGES = 10;

export interface ViewActor {
  type: "person" | "agent";
  id: string;
  name: string;
  /** An agent's look, for its face. */
  appearance: { color: string; eyes: string; accessory: string } | null;
}

export interface ViewBoardTask {
  id: string;
  number: number;
  title: string;
  status: IssueStatus;
  columnId: string | null;
  boardRank: number;
  priority: IssuePriority;
  assignees: ViewActor[];
  /** An agent works on it now. */
  working: boolean;
  blocked: boolean;
}

export interface ViewBoard {
  columns: Pick<IssueColumnView, "id" | "stage" | "name">[];
  tasks: ViewBoardTask[];
}

export interface ViewTask extends ViewBoardTask {
  description: string;
  dueDate: string | null;
  criteria: { text: string; done: boolean }[];
  work: (Pick<IssueWork, "state" | "since" | "steps" | "reason"> & { agent: ViewActor | null }) | null;
  activity: (Pick<IssueActivityView, "id" | "kind" | "text" | "textCode" | "textParams" | "auto" | "createdAt"> & {
    author: ViewActor | null;
    assignee: ViewActor | null;
  })[];
  files: { id: string; title: string }[];
  /** The latest messages of its conversation, oldest first: who wrote and the words. */
  messages: { id: string; author: ViewActor | null; body: string; createdAt: string }[];
}

const notShown = () => new ForbiddenError("This page doesn't show that", "view.not_allowed");

/** Names and faces for the people and agents a page names, of this workspace only. */
async function actorsOf(
  db: Database,
  orgId: string,
  actors: WorkActor[],
): Promise<(who: WorkActor) => ViewActor | null> {
  const ids = (type: WorkActor["type"]) => [...new Set(actors.filter((a) => a.type === type).map((a) => a.id))];
  const [agentRows, people] = await Promise.all([
    ids("agent").length
      ? db
          .select({ id: agents.id, name: agents.name, appearance: agents.appearance })
          .from(agents)
          .where(and(eq(agents.orgId, orgId), inArray(agents.id, ids("agent"))))
      : [],
    ids("person").length
      ? db
          .select({ id: users.id, name: users.name })
          .from(users)
          .innerJoin(organizationMembers, eq(organizationMembers.userId, users.id))
          .where(and(eq(organizationMembers.orgId, orgId), inArray(users.id, ids("person"))))
      : [],
  ]);
  const known = new Map<string, ViewActor>([
    ...agentRows.map((a): [string, ViewActor] => [`agent:${a.id}`, { type: "agent", ...a }]),
    ...people.map((p): [string, ViewActor] => [`person:${p.id}`, { type: "person", ...p, appearance: null }]),
  ]);
  return (who) => known.get(`${who.type}:${who.id}`) ?? null;
}

const present = <T>(v: T | null): v is T => v !== null;

/** The board of the workspace's tasks, as the person sees it in the app. */
export async function viewBoard(db: Database, session: SurfaceViewSession): Promise<ViewBoard> {
  if (session.kind !== "board") throw notShown();
  const person = { type: "person" as const, userId: session.userId };
  const [columns, issues] = await Promise.all([
    listIssueColumns(db, session.userId, session.orgId),
    listIssues(db, person, session.orgId),
  ]);
  const who = await actorsOf(
    db,
    session.orgId,
    issues.flatMap((i) => i.assignees),
  );
  return {
    columns: columns.map(({ id, stage, name }) => ({ id, stage, name })),
    tasks: issues.map((i) => ({
      id: i.id,
      number: i.number,
      title: i.title,
      status: i.status,
      columnId: i.columnId,
      boardRank: i.boardRank,
      priority: i.priority,
      assignees: i.assignees.map(who).filter(present),
      working: i.work !== null && i.work.state !== "stalled",
      blocked: i.blocked !== null,
    })),
  };
}

/**
 * One task: the page's own on a task's link, or any the person sees on a board's (a tap on its card). Its state,
 * what was done on it, its files and the end of its conversation.
 */
export async function viewTask(db: Database, session: SurfaceViewSession, taskId: string): Promise<ViewTask> {
  if (session.kind === "screen" || (session.kind === "task" && session.targetId !== taskId)) throw notShown();
  const person = { type: "person" as const, userId: session.userId };
  const [task, activity] = await Promise.all([
    getIssueDetail(db, person, session.orgId, { id: taskId }),
    listIssueActivity(db, person, session.orgId, taskId),
  ]);
  const talk = task.conversation;
  // Its conversation reads by the chat's own rule: someone who sees the task but not the conversation reads none.
  const messages = talk
    ? await listMessages(db, session.userId, session.orgId, talk.channelId, {
        threadId: talk.rootId,
        limit: TASK_MESSAGES,
      }).catch((error: unknown) => {
        if (error instanceof NotFoundError || error instanceof ForbiddenError) return [];
        throw error;
      })
    : [];
  const shown = activity.slice(-TASK_ACTIVITY);
  const said = messages.filter((m) => m.body.trim() !== "" && m.author.type !== "app");
  const who = await actorsOf(db, session.orgId, [
    ...task.assignees,
    ...(task.work ? [{ type: "agent" as const, id: task.work.agentId }] : []),
    ...shown.flatMap((a) => [a.author, ...(a.assignee ? [a.assignee] : [])]),
    ...said.flatMap((m) => (m.author.id ? [{ type: m.author.type as WorkActor["type"], id: m.author.id }] : [])),
  ]);
  return {
    id: task.id,
    number: task.number,
    title: task.title,
    status: task.status,
    columnId: task.columnId,
    boardRank: task.boardRank,
    priority: task.priority,
    assignees: task.assignees.map(who).filter(present),
    working: task.work !== null && task.work.state !== "stalled",
    blocked: task.blocked !== null,
    description: task.description,
    dueDate: task.dueDate,
    criteria: task.criteria.map((c) => ({ text: c.text, done: c.done })),
    work: task.work
      ? {
          agent: who({ type: "agent", id: task.work.agentId }),
          state: task.work.state,
          since: task.work.since,
          steps: task.work.steps,
          ...(task.work.reason ? { reason: task.work.reason } : {}),
        }
      : null,
    activity: shown.map((a) => ({
      id: a.id,
      kind: a.kind,
      text: a.text,
      ...(a.textCode ? { textCode: a.textCode } : {}),
      ...(a.textParams ? { textParams: a.textParams } : {}),
      ...(a.auto ? { auto: a.auto } : {}),
      createdAt: a.createdAt,
      author: a.textParams?.login
        ? { type: "person" as const, id: a.textParams.login, name: a.textParams.login, appearance: null }
        : who(a.author),
      assignee: a.assignee ? who(a.assignee) : null,
    })),
    files: task.artifacts.map((f) => ({ id: f.id, title: f.title })),
    messages: said.map((m) => ({
      id: m.id,
      author: m.author.id ? who({ type: m.author.type as WorkActor["type"], id: m.author.id }) : null,
      body: m.body,
      createdAt: m.createdAt,
    })),
  };
}
