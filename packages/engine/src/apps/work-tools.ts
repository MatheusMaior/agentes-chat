import { LOCATION_MAX } from "@agenteschat/ui/meeting-link";
import { z } from "zod";
import { listAudit } from "../agent-audit";
import { getOwnDomain } from "../agent-mail/domains";
import {
  type ArtifactDetailView,
  getArtifact,
  listArtifacts,
  listArtifactVersions,
  listDeletedArtifacts,
} from "../artifacts";
import {
  type CalendarDeps,
  calendarRange,
  confirmCalendarProposal,
  createCalendarEvent,
  deleteCalendarEvent,
  dismissCalendarProposal,
  respondToEvent,
  updateCalendarEvent,
} from "../calendar";
import { getCodingTask } from "../coding/tasks";
import { confidentialFiles } from "../confidential";
import { listDatabaseConnections, listDatabaseTables } from "../databases/connections";
import { listDevices } from "../devices";
import { listFolders } from "../drive-folders";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { listInviteLinks, listWaitingJoinRequests } from "../invite-requests";
import { createIssueColumn, deleteIssueColumn, listIssueColumns, updateIssueColumn } from "../issue-columns";
import { deleteIssue } from "../issue-deletion";
import { createIssueProject, deleteIssueProject, listIssueProjects, updateIssueProject } from "../issue-projects";
import {
  askAgentToImplement,
  commentIssue,
  createIssue,
  getIssueDetail,
  issueFromMessage,
  listIssueActivity,
  listIssues,
  openTaskConversation,
  setCriterion,
  setIssueAudience,
  updateIssue,
} from "../issues";
import { listMachines } from "../machines";
import { getOrgSettings, listRuns, orgOverview, orgSettingsFor, usageReport } from "../management";
import { appPageLink, fileLink } from "../message-links";
import { listNotifications, NOTIFICATION_FILTERS, notificationCounts } from "../notifications";
import { listInvitationsWithStatus, listMembers, requirePermission } from "../organizations";
import { getPersonLimits } from "../person-usage";
import { peopleUsage } from "../person-usage-report";
import { orgPlanUsage } from "../plan-usage";
import { listRoles } from "../roles";
import { cancelReminder, createReminderFromApp, listMyReminders } from "../routines";
import { getSandboxSettings } from "../sandbox";
import { describeHits, searchForUser } from "../search";
import { canViewCost, usageSummary } from "../usage";
import { openedFile, refuseConfidentialFile, SHOWN, withoutConfidential } from "./files";
import type { AppPrincipal } from "./grants";
import { type AppsToolDeps, cleanUntrusted, page, type RegisterTool } from "./tools";
import {
  appWrites,
  areaInput,
  asData,
  confirmed,
  fieldsOf,
  givenFields,
  needArgs,
  needKey,
  services,
  text,
} from "./writes";

/**
 * The workspace's reads, its search and its tasks on `/mcp` (ADR 0119 addendum on parity): each read with the same
 * check as its app route, each task change through the engine call the route makes, as the person.
 */

export const APP_WORK_TOOLS = { read_workspace: "read", search: "read", work: "write" } as const;

const READS = [
  "tasks",
  "task",
  "coding_task",
  "task_activity",
  "columns",
  "projects",
  "reminders",
  "calendar",
  "files",
  "file",
  "file_versions",
  "folders",
  "trash",
  "members",
  "roles",
  "invitations",
  "invite_links",
  "join_requests",
  "usage",
  "usage_report",
  "limits",
  "person_usage",
  "plan_usage",
  "runs",
  "audit",
  "notifications",
  "notification_counts",
  "settings",
  "overview",
  "databases",
  "database_tables",
  "computers",
  "devices",
  "sandbox",
  "email_domain",
] as const;

/**
 * Each person's use with real charges alone: where a plan was used, the amounts are what it would have cost through
 * the API, which an agent would tell as spending. Their part of everyone's use says it instead.
 */
const paidOnly = ({ totalUsd, people, ...rest }: Awaited<ReturnType<typeof peopleUsage>>) => ({
  ...rest,
  people: people.map(({ costUsd, monthUsd, ...person }) =>
    person.estimated
      ? { ...person, percentOfTotal: totalUsd > 0 ? Math.round((costUsd / totalUsd) * 1000) / 10 : 0 }
      : { ...person, costUsd, monthUsd },
  ),
});

const WORK = [
  "create",
  "update",
  "delete",
  "comment",
  "open_conversation",
  "ask_agent",
  "check_criterion",
  "share",
  "audience",
  "from_message",
  "column_create",
  "column_update",
  "column_delete",
  "project_create",
  "project_update",
  "project_delete",
  "remind",
  "cancel_reminder",
  "event_create",
  "event_update",
  "event_delete",
  "event_respond",
  "event_confirm",
  "event_dismiss",
] as const;

const STATUS = ["todo", "in_progress", "in_review", "done", "canceled"] as const;
const ID = z.string().min(1).max(64);
const IDS = z.array(ID).max(200);

const ASSIGNEE = z.object({ type: z.enum(["person", "agent"]), id: ID }).strict();
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const AT = z.iso.datetime({ offset: true });
const DAY_MS = 86_400_000;

const FILE_CHARS = 40_000;

/** A file as `asData` gives it, its text whole from `cursor` (a character's place) in parts of `FILE_CHARS`. */
function fileOut(file: ArtifactDetailView, cursor = "0") {
  const at = Number(cursor);
  if (!Number.isSafeInteger(at) || at < 0) throw new ValidationError("Unknown cursor");
  const out = asData(file) as { content: Record<string, unknown> };
  let left = 0;
  for (const key of ["markdown", "html", "mermaid", "text"]) {
    const value = (file.content as unknown as Record<string, unknown>)[key];
    if (typeof value !== "string") continue;
    const text = cleanUntrusted(value, Number.POSITIVE_INFINITY).text;
    left = Math.max(0, text.length - at - FILE_CHARS);
    out.content[key] = { untrusted_text: text.slice(at, at + FILE_CHARS), ...(left ? { truncated: true } : {}) };
  }
  return { file: out, ...(left ? { characters_left: left, next_cursor: String(at + FILE_CHARS) } : {}) };
}

/** The session link carries its remote id, so stays in the app. This read reaches no external service. */
async function codingCard(deps: AppsToolDeps, p: AppPrincipal, id: string) {
  const hidden = () => new NotFoundError("No coding task with this id");
  const task = await getCodingTask({ db: deps.db }, p.userId, p.orgId, id).catch((error) => {
    if (error instanceof ForbiddenError || error instanceof NotFoundError) throw hidden();
    throw error;
  });
  const outside = (value: string, max: number) => {
    const { text, truncated } = cleanUntrusted(value, max);
    return { untrusted_text: text, truncated };
  };
  // No credentials, query strings or private fragments from the remote.
  const pr = task.prUrl && URL.canParse(task.prUrl) ? new URL(task.prUrl) : null;
  return {
    coding_task: {
      id,
      thread_id: task.threadId,
      provider: task.provider,
      state: task.state,
      title: outside(task.title, 300),
      project: outside(task.project, 300),
      text: task.text ? outside(task.text, 8_000) : null,
      pr_url: pr && pr.protocol === "https:" && !pr.username && !pr.password ? pr.origin + pr.pathname : null,
      pr_state: task.prState,
      ci: task.ci,
      updated_at: task.updatedAt,
    },
  };
}

/** Each action's fields, checked when it runs: `describe_actions` lists them, `tools/list` doesn't. */
export const WORK_FIELDS = z
  .object({
    task_id: ID.optional(),
    id: ID.optional(),
    title: z.string().min(1).max(300).optional(),
    text: z.string().min(1).max(20_000).optional().describe("A comment, a reminder's words or an event's description."),
    criteria: z.array(z.string().max(500)).max(50).optional(),
    assignees: z.array(ASSIGNEE).max(20).optional(),
    priority: z.enum(["low", "normal", "high"]).optional(),
    due: DAY.optional(),
    labels: z.array(z.string().max(40)).max(20).optional(),
    project_id: ID.optional(),
    column_id: ID.optional(),
    rank: z.number().optional(),
    status: z.enum(STATUS).optional(),
    github_url: z.string().max(500).optional(),
    parent_id: ID.optional(),
    after_id: ID.optional(),
    criterion_id: ID.optional(),
    done: z.boolean().optional(),
    everyone: z.boolean().optional(),
    user_ids: IDS.optional(),
    message_id: ID.optional(),
    agent: ID.optional(),
    channel_id: ID.optional(),
    at: AT.optional(),
    name: z.string().min(1).max(80).optional(),
    color: z.string().max(20).optional(),
    archived: z.boolean().optional(),
    index: z.number().int().min(0).optional(),
    move_to: ID.optional(),
    event_id: ID.optional(),
    start: AT.optional(),
    end: AT.optional(),
    start_date: DAY.optional().describe("An event of whole days: its first, with no start or end."),
    end_date: DAY.optional(),
    timezone: z.string().max(64).optional(),
    location: z.string().max(LOCATION_MAX).nullable().optional().describe("A place, or an outside meeting's link."),
    call: z
      .boolean()
      .optional()
      .describe("Hold the event as a call in channel_id: the agents invited join once a person is in it."),
    participants: z
      .array(ASSIGNEE)
      .max(100)
      .optional()
      .describe("Everyone invited. Lodi, invited to an event with a Google Meet or Teams link, joins that meeting."),
    repeat: z
      .object({
        freq: z.enum(["daily", "weekly", "monthly", "yearly"]),
        interval: z.number().int().min(1).max(1000).optional(),
        byWeekday: z
          .array(z.string().regex(/^([+-]?[1-5])?(MO|TU|WE|TH|FR|SA|SU)$/))
          .max(14)
          .optional(),
        until: DAY.optional(),
        count: z.number().int().min(1).max(10_000).optional(),
      })
      .strict()
      .nullable()
      .optional()
      .describe("Null: it no longer repeats."),
    scope: z.enum(["this", "following", "all"]).optional().describe("Which dates of a repeating event."),
    occurrence_start: AT.optional().describe("The date meant by scope this or following: its occurrenceStart."),
    answer: z.enum(["accepted", "declined"]).optional(),
  })
  .strict();

export function registerWorkTools(deps: AppsToolDeps, p: AppPrincipal, tool: RegisterTool) {
  const person = { type: "person" as const, userId: p.userId };
  const issues = { db: deps.db, pubsub: deps.pubsub };
  const { act } = appWrites(deps, p);
  const calendar = (): CalendarDeps => ({
    ...issues,
    publicUrl: deps.publicUrl,
    calls: services(deps).cards.services?.calls,
  });
  const listed = (items: unknown[], args: { cursor?: string; limit?: number }, key: string) => {
    const { slice, next_cursor } = page(items, args.cursor, args.limit, key);
    return { items: asData(slice), next_cursor };
  };

  tool(
    "read_workspace",
    {
      scope: "read",
      title: "Read the workspace",
      description: `Reads what ${p.personName} sees. Lists take limit and cursor, long files cursor. task, task_activity, file, file_versions and database_tables take id. file opens any file; inside: a path in an archive, email or document. coding_task takes read_conversation's coding_task_id as id, and gives its progress, result, PR, checks and thread_id. calendar takes from and to (else the next 7 days).`,
      input: z
        .object({
          what: z.enum(READS),
          id: ID.optional(),
          query: z.string().max(200).optional(),
          status: z.enum(STATUS).optional(),
          from: z.string().max(40).optional(),
          to: z.string().max(40).optional(),
          limit: z.number().int().min(1).max(100).optional(),
          cursor: z.string().max(200).optional(),
          inside: text(1000).optional(),
        })
        .strict(),
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      const key = `${args.what}:${args.id ?? ""}:${args.query ?? ""}:${args.status ?? ""}`;
      const one = (value: unknown) => ({ [args.what]: asData(value) });
      const svc = () => services(deps);
      switch (args.what) {
        case "tasks":
          return listed(await listIssues(deps.db, person, p.orgId, { q: args.query, status: args.status }), args, key);
        case "task":
          return one(await getIssueDetail(deps.db, person, p.orgId, { id: needArgs(args, "task", "id").id }));
        case "coding_task":
          return codingCard(deps, p, needArgs(args, "coding_task", "id").id);
        case "task_activity":
          return listed(
            await listIssueActivity(deps.db, person, p.orgId, needArgs(args, "task_activity", "id").id),
            args,
            key,
          );
        case "columns":
          return one(await listIssueColumns(deps.db, p.userId, p.orgId));
        case "projects":
          return one(await listIssueProjects(deps.db, p.userId, p.orgId));
        case "reminders":
          return one(await listMyReminders(deps.db, p.userId, p.orgId));
        case "calendar": {
          const from = args.from ?? new Date().toISOString();
          const to = args.to ?? new Date(Date.parse(from) + 7 * DAY_MS || 0).toISOString();
          return one(await calendarRange(calendar(), p.userId, p.orgId, from, to));
        }
        case "files": {
          const files = await listArtifacts(deps.db, person, p.orgId, { q: args.query, limit: 500 });
          return listed(await withoutConfidential(deps, p, files), args, key);
        }
        case "file": {
          const file = await getArtifact(svc().artifacts(), person, p.orgId, needArgs(args, "file", "id").id);
          const opened = await openedFile(deps, p, file, args.inside, args.cursor);
          return {
            ...fileOut(opened.file, args.cursor),
            ...(opened.note ? { note: opened.note } : {}),
            url: fileLink(p.orgId, file.id),
            // Shown once, with the first part of its text.
            ...(Number(args.cursor ?? 0) === 0 ? { [SHOWN]: opened.shown } : {}),
          };
        }
        case "file_versions": {
          const { id } = needArgs(args, "file_versions", "id");
          await refuseConfidentialFile(deps, p, id);
          return one(await listArtifactVersions(svc().artifacts(), person, p.orgId, id));
        }
        case "folders":
          return one(await listFolders(deps.db, person, p.orgId));
        case "trash":
          return one(await withoutConfidential(deps, p, await listDeletedArtifacts(deps.db, p.userId, p.orgId)));
        case "members": {
          await requirePermission(deps.db, p.userId, p.orgId, "read");
          // Status and availability go out only where a hidden person reads as offline, as in the app's list.
          const members = (await listMembers(deps.db, p.orgId)).map(
            ({ availability: _a, statusText: _t, statusEmoji: _e, statusUntil: _u, ...m }) => m,
          );
          return listed(
            members.filter(
              (m) => !args.query || `${m.name} ${m.email}`.toLowerCase().includes(args.query.toLowerCase()),
            ),
            args,
            key,
          );
        }
        case "roles":
          return one(await listRoles(deps.db, p.userId, p.orgId));
        case "invitations":
          // The links stay out: each one lets its address in.
          return listed(
            (await listInvitationsWithStatus(deps.db, p.userId, p.orgId, new Date(), svc().secret)).map(
              ({ token: _t, ...i }) => i,
            ),
            args,
            key,
          );
        case "invite_links":
          return one((await listInviteLinks(deps.db, svc().secret, p.userId, p.orgId)).map(({ token: _t, ...l }) => l));
        case "join_requests":
          return one(await listWaitingJoinRequests(deps.db, p.userId, p.orgId));
        case "usage":
          return one(await usageSummary(deps.db, p.userId, p.orgId));
        case "usage_report":
          return one(await usageReport(deps.db, p.userId, p.orgId));
        case "limits":
          return one(await getPersonLimits(deps.db, p.userId, p.orgId));
        case "person_usage":
          return one(paidOnly(await peopleUsage(deps.db, p.userId, p.orgId)));
        case "plan_usage":
          return one(await orgPlanUsage(deps.db, p.userId, p.orgId));
        case "runs":
          return one(await listRuns(deps.db, p.userId, p.orgId, { runId: args.id, limit: args.limit ?? 25 }));
        case "audit":
          return one(await listAudit(deps.db, p.userId, p.orgId, { limit: args.limit ?? 50 }));
        case "notifications":
          return one(
            await listNotifications(deps, p.userId, p.orgId, {
              filter: NOTIFICATION_FILTERS.find((f) => f === args.query),
              cursor: args.cursor,
              limit: args.limit,
            }),
          );
        case "notification_counts":
          return one(await notificationCounts(deps, p.userId, p.orgId));
        case "settings": {
          const settings = await getOrgSettings(deps.db, p.userId, p.orgId);
          const configures = await requirePermission(deps.db, p.userId, p.orgId, "configure").then(
            () => true,
            () => false,
          );
          return one(orgSettingsFor(settings, await canViewCost(deps.db, p.userId, p.orgId), configures));
        }
        case "overview":
          return one(await orgOverview(deps.db, p.userId, p.orgId));
        case "databases":
          return one(await listDatabaseConnections(deps.db, p.userId, p.orgId));
        case "database_tables":
          return one(
            await listDatabaseTables(svc().databases, p.userId, p.orgId, needArgs(args, "database_tables", "id").id),
          );
        case "computers":
          return one(await listMachines(deps.db, p.userId, p.orgId));
        case "devices":
          return one(await listDevices(deps.db, p.orgId, p.userId));
        case "sandbox":
          await requirePermission(deps.db, p.userId, p.orgId, "read");
          return one(await getSandboxSettings(deps.db, p.orgId));
        case "email_domain":
          return one(await getOwnDomain(deps.db, p.userId, p.orgId));
      }
    },
  );

  tool(
    "search",
    {
      scope: "read",
      title: "Search the workspace",
      description: `Searches messages, memories, tasks, files, wiki pages and agent actions that ${p.personName} can read, best first, with a snippet and a link to each.`,
      input: z
        .object({
          query: z.string().min(1).max(500),
          kinds: z
            .array(z.enum(["message", "context_item", "issue", "file", "wiki", "action"]))
            .max(6)
            .optional(),
          limit: z.number().int().min(1).max(50).optional(),
        })
        .strict(),
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      const found = await searchForUser(services(deps).search, p.userId, p.orgId, {
        text: args.query,
        kinds: args.kinds,
        limit: args.limit ?? 20,
      });
      // Asked now, not when a file is indexed: its thread may have become confidential since.
      const sealed = await confidentialFiles(
        deps.db,
        p.orgId,
        found.filter((h) => h.kind === "file").map((h) => h.sourceId),
      );
      const hits = found.filter((h) => !(h.kind === "file" && sealed.has(h.sourceId)));
      return { hits: asData(await describeHits(deps.db, p.orgId, hits)) };
    },
  );

  tool(
    "work",
    {
      scope: "write",
      title: "Change tasks, reminders and events",
      description: `Tasks on the board, reminders and calendar events, as ${p.personName}. task_id for every task action but create and from_message (message_id). create: title. comment: text. ask_agent: agent. check_criterion: criterion_id, done. audience: user_ids, or everyone. column_*: column_id, name, status (its stage), move_to on delete. project_*: project_id, name. remind: channel_id, at, text. cancel_reminder: id. event_create: title, start, end. event_*: event_id. event_confirm, event_dismiss: a proposal's id. delete needs confirm. Each action's fields go in fields, listed by describe_actions.`,
      input: areaInput(WORK),
      readOnly: false,
      destructive: true,
      idempotent: false,
      openWorld: false,
    },
    async (raw) => {
      const args = {
        ...fieldsOf(WORK_FIELDS, raw.fields),
        action: raw.action,
        confirm: raw.confirm,
        idempotency_key: raw.idempotency_key,
      };
      const a = args.action;
      const creates = [
        "create",
        "comment",
        "ask_agent",
        "from_message",
        "column_create",
        "project_create",
        "remind",
        "event_create",
      ].includes(a);
      if (creates) needKey(args, a);
      const task = () => needArgs(args, a, "task_id").task_id;
      const event = () => needArgs(args, a, "event_id").event_id;
      const eventFields = {
        description: args.text,
        start: args.start,
        end: args.end,
        ...(args.start_date ? { allDay: true, startDate: args.start_date, endDate: args.end_date } : {}),
        ...(args.start ? { allDay: false } : {}),
        timezone: args.timezone,
        location: args.location,
        channelId: args.channel_id,
        call: args.call,
        rule: args.repeat,
      };
      const audience = () =>
        args.everyone
          ? { mode: "everyone" as const }
          : { mode: "people" as const, userIds: needArgs(args, a, "user_ids").user_ids };
      const out = (value: unknown, extra: Record<string, unknown> = {}) => {
        const data = asData(value) as Record<string, unknown> | null;
        return { ...(data && typeof data === "object" && !Array.isArray(data) ? data : { result: data }), ...extra };
      };
      return act(
        {
          scope: "write",
          kind: a.startsWith("event_") ? "calendar" : "task",
          action: a,
          creates,
          fields: givenFields(args),
          key: args.idempotency_key,
        },
        async () => {
          switch (a) {
            case "create": {
              const made = await createIssue(issues, person, p.orgId, {
                title: needArgs(args, a, "title").title,
                criteria: args.criteria,
                assignees: args.assignees,
                priority: args.priority,
                dueDate: args.due,
                labels: args.labels,
                projectId: args.project_id,
                githubUrl: args.github_url,
                parentIssueId: args.parent_id,
                ...(args.user_ids || args.everyone ? { audience: audience() } : {}),
              });
              return out(made, { url: appPageLink(p.orgId, `/issues/${made.number}`) });
            }
            case "update":
              return out(
                await updateIssue(issues, person, p.orgId, task(), {
                  title: args.title,
                  status: args.status,
                  columnId: args.column_id,
                  boardRank: args.rank,
                  priority: args.priority,
                  assignees: args.assignees,
                  dueDate: args.due,
                  labels: args.labels,
                  projectId: args.project_id,
                  githubUrl: args.github_url,
                  afterIssueId: args.after_id,
                  criteria: args.criteria?.map((text) => ({ text })),
                }),
              );
            case "delete": {
              const detail = await getIssueDetail(deps.db, person, p.orgId, { id: task() });
              confirmed(
                args,
                `Deleting task #${detail.number} also deletes its steps and its conversation, and stops what an agent is doing on it.`,
              );
              await deleteIssue(services(deps).issueDeletion, p.userId, p.orgId, task());
              return { id: task(), deleted: true };
            }
            case "comment":
              return out(
                await commentIssue(issues, person, p.orgId, task(), needArgs(args, a, "text").text, {
                  untyped: !p.scopes.includes("manage"),
                }),
              );
            case "open_conversation":
              return out(await openTaskConversation(deps.db, person, p.orgId, task()));
            case "ask_agent": {
              const issue = await askAgentToImplement(
                issues,
                p.userId,
                p.orgId,
                task(),
                needArgs(args, a, "agent").agent,
              );
              deps.wakeWorkers?.();
              return out(issue);
            }
            case "check_criterion": {
              const n = needArgs(args, a, "criterion_id", "done");
              return out(await setCriterion(issues, person, p.orgId, task(), n.criterion_id, n.done));
            }
            case "share":
              return out(await setIssueAudience(issues, person, p.orgId, task(), { mode: "everyone" }));
            case "audience":
              return out(await setIssueAudience(issues, person, p.orgId, task(), audience()));
            case "from_message":
              return out(
                await issueFromMessage(issues, p.userId, p.orgId, needArgs(args, a, "message_id").message_id, {
                  title: args.title,
                }),
              );
            case "column_create": {
              const n = needArgs(args, a, "name", "status");
              return {
                columns: asData(
                  await createIssueColumn(issues, p.userId, p.orgId, {
                    name: n.name,
                    stage: n.status,
                    afterId: args.after_id,
                  }),
                ),
              };
            }
            case "column_update":
              return {
                columns: asData(
                  await updateIssueColumn(issues, p.userId, p.orgId, needArgs(args, a, "column_id").column_id, {
                    name: args.name,
                    index: args.index,
                  }),
                ),
              };
            case "column_delete": {
              const n = needArgs(args, a, "column_id", "move_to");
              confirmed(args, "Deleting a column moves its tasks to move_to.");
              return { columns: asData(await deleteIssueColumn(issues, p.userId, p.orgId, n.column_id, n.move_to)) };
            }
            case "project_create":
              return out(
                await createIssueProject(issues, p.userId, p.orgId, {
                  name: needArgs(args, a, "name").name,
                  color: args.color,
                }),
              );
            case "project_update":
              return out(
                await updateIssueProject(issues, p.userId, p.orgId, needArgs(args, a, "project_id").project_id, {
                  name: args.name,
                  color: args.color,
                  archived: args.archived,
                }),
              );
            case "project_delete": {
              const id = needArgs(args, a, "project_id").project_id;
              confirmed(args, "Deleting a project takes its tasks out of it; the tasks stay.");
              await deleteIssueProject(issues, p.userId, p.orgId, id);
              return { id, deleted: true };
            }
            case "remind": {
              const n = needArgs(args, a, "channel_id", "at");
              return out(
                await createReminderFromApp(services(deps).routines, p.userId, p.orgId, {
                  channelId: n.channel_id,
                  agentId: args.agent ?? null,
                  at: new Date(n.at),
                  text: args.text ?? null,
                }),
              );
            }
            case "cancel_reminder":
              return out(await cancelReminder(deps, p.userId, p.orgId, needArgs(args, a, "id").id));
            case "event_create":
              return out(
                await createCalendarEvent(calendar(), p.userId, p.orgId, {
                  ...eventFields,
                  title: needArgs(args, a, "title").title,
                  participants: args.participants ?? [],
                }),
              );
            case "event_update":
              return out(
                await updateCalendarEvent(calendar(), p.userId, p.orgId, event(), {
                  ...eventFields,
                  title: args.title,
                  participants: args.participants,
                  scope: args.scope,
                  occurrenceStart: args.occurrence_start,
                }),
              );
            case "event_delete":
              confirmed(args, "Deleting an event takes it off the calendar of everyone invited.");
              await deleteCalendarEvent(calendar(), p.userId, p.orgId, event(), {
                scope: args.scope,
                occurrenceStart: args.occurrence_start,
              });
              return { id: event(), deleted: true };
            case "event_respond":
              return out(
                await respondToEvent(calendar(), p.userId, p.orgId, event(), needArgs(args, a, "answer").answer),
              );
            case "event_confirm":
              return out(await confirmCalendarProposal(calendar(), p.userId, p.orgId, needArgs(args, a, "id").id));
            case "event_dismiss": {
              const { id } = needArgs(args, a, "id");
              await dismissCalendarProposal(calendar(), p.userId, p.orgId, id);
              return { id, dismissed: true };
            }
          }
        },
      );
    },
  );
}
