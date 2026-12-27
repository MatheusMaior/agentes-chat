import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { channels } from "./chat";
import { organizations } from "./tenancy";

export const issueStatusEnum = pgEnum("issue_status", ["todo", "in_progress", "in_review", "done", "canceled"]);
export const issuePriorityEnum = pgEnum("issue_priority", ["low", "normal", "high"]);

/** Next issue number per organization (#1, #2…), taken atomically. */
export const issueCounters = pgTable("issue_counters", {
  orgId: uuid()
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  last: integer().notNull().default(0),
});

/**
 * The board's columns. Each one sits in a fixed stage (the issue
 * status), so the status still moves on its own; an issue moved by the
 * system lands in the first column of its stage. `name` null: the stage's
 * own name, in the reader's language. Created on first use with one column
 * per stage.
 */
export const issueColumns = pgTable(
  "issue_columns",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    stage: issueStatusEnum().notNull(),
    name: text(),
    /** Order inside its stage. */
    position: doublePrecision().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.stage, t.position)],
);

/**
 * A task's project (ADR 0171): a name and a colour. A task has at most one, and a project's board is the org's board
 * showing only its tasks. Archived: offered nowhere new, its tasks keep it.
 */
export const issueProjects = pgTable(
  "issue_projects",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** One of the roles' colors (`ROLE_COLORS`). */
    color: text().notNull().default("graphite"),
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  // Agents name a project by its name, so two can't differ only by case.
  (t) => [uniqueIndex("issue_projects_org_name").on(t.orgId, sql`lower(${t.name})`)],
);

/**
 * Native issues. Visible to the whole org, or like the conversation they came from (`channel_id`: a DM or a private
 * channel, set by "Transformar em issue" and by an agent's `create_issue` there). Acceptance criteria are a checklist;
 * who has it is in `issue_assignees`.
 */
export const issues = pgTable(
  "issues",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    number: integer().notNull(),
    title: text().notNull(),
    description: text().notNull().default(""),
    status: issueStatusEnum().notNull().default("todo"),
    /** Its board column; null: the first column of its stage. Cleared when the status changes. */
    columnId: uuid().references(() => issueColumns.id, { onDelete: "set null" }),
    /** Order inside its column, lowest first; a move by the system puts it on top (minus the time). */
    boardRank: doublePrecision().notNull().default(0),
    priority: issuePriorityEnum().notNull().default("normal"),
    /** Its project; deleting the project clears it, the task stays. */
    projectId: uuid().references(() => issueProjects.id, { onDelete: "set null" }),
    labels: text().array().notNull().default(sql`'{}'::text[]`),
    dueDate: date({ mode: "string" }),
    /** `[{ id, text, done }]`. */
    /** `doneBy`: who checked it (`{ type, id }`), when done. */
    criteria: jsonb()
      .$type<{ id: string; text: string; done: boolean; doneBy?: { type: "person" | "agent"; id: string } | null }[]>()
      .notNull()
      .default([]),
    /** `{ type: "manual" | "message" | "agent" | "webhook", … }`. */
    source: jsonb().$type<Record<string, unknown>>().notNull().default({ type: "manual" }),
    channelId: uuid(),
    /**
     * Limited to `audienceUserIds` (ADR 0151), with no `channelId`: who sees it is that list, and administrators always.
     * Not limited: the workspace, or the people of the conversation in `channelId`.
     */
    restricted: boolean().notNull().default(false),
    audienceUserIds: text().array().notNull().default(sql`'{}'::text[]`),
    /** A sub-issue of this one (a step of a plan). */
    parentIssueId: uuid().references((): AnyPgColumn => issues.id, { onDelete: "set null" }),
    /**
     * "Depois de": this task waits on that one. When it is done, or its PR merges, this task's first agent starts on
     * it, asked in the name of `afterBy` (the person who set the order or last changed what it asks, or the one an agent
     * did it for; null: it doesn't start by itself).
     */
    afterIssueId: uuid().references((): AnyPgColumn => issues.id, { onDelete: "set null" }),
    afterBy: text(),
    /** `[{ number, url, openedBy, state?, at? }]`; `state`: `merged` or `closed` on GitHub; `at`: its last close or reopening. */
    pullRequests: jsonb().$type<Record<string, unknown>[]>().notNull().default([]),
    /** The GitHub issue or pull request this task is about: a link and nothing more, no sync. */
    githubUrl: text(),
    artifactIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** Long work stopped on something (ADR 0121 §4): a badge on the card, the card stays in its stage. */
    blocked: jsonb().$type<{ reason: string; since: string; text?: string }>(),
    /**
     * Its conversation (ADR 0145): a channel of kind `task` and the thread root in it, made on first use. No
     * foreign key to the root (`messages` is partitioned).
     */
    conversationChannelId: uuid().references((): AnyPgColumn => channels.id, { onDelete: "set null" }),
    conversationRootId: uuid(),
    createdByType: text().notNull(),
    createdById: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.orgId, t.number),
    index().on(t.orgId, t.status),
    index().on(t.orgId, t.dueDate),
    index().on(t.orgId, t.projectId),
    index().on(t.parentIssueId),
    index().on(t.afterIssueId),
    uniqueIndex().on(t.conversationChannelId),
  ],
);

/**
 * Who has a task (ADR 0188): any number of people and agents, in the order they were put (`position`, lowest first).
 * The first agent in that order answers what names nobody in the task's conversation.
 */
export const issueAssignees = pgTable(
  "issue_assignees",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    /** `person` or `agent`. */
    assigneeType: text().notNull(),
    assigneeId: text().notNull(),
    position: integer().notNull().default(0),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.issueId, t.assigneeType, t.assigneeId),
    // Every run reads its agent's open tasks (`openTasksBrief`).
    index().on(t.orgId, t.assigneeType, t.assigneeId),
  ],
);

/** Comments (people and agents) and events ("asked Ada to implement") of an issue. */
export const issueActivity = pgTable(
  "issue_activity",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid().notNull(),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    /** `comment` or `event`. */
    kind: text().notNull(),
    authorType: text().notNull(),
    authorId: text().notNull(),
    text: text().notNull(),
    /** Machine form of an event: `status_changed`, `assigned`, `agent_asked`… */
    event: text(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.issueId, t.createdAt)],
);

/**
 * Routines: an agent runs `prompt` on a schedule (cron in the org's
 * time zone, from a phrase) or when an event happens (webhooks, new issue),
 * and delivers to a channel, a DM with the creator, or a Drive file.
 */
export const routines = pgTable(
  "routines",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    name: text().notNull(),
    prompt: text().notNull(),
    /** `{ type: "channel", channelId }`, `{ type: "dm" }` or `{ type: "artifact" }`. */
    target: jsonb().$type<Record<string, unknown>>().notNull(),
    /** `schedule` or `event`. */
    triggerType: text().notNull(),
    phrase: text(),
    cron: text(),
    timezone: text(),
    description: text(),
    event: text(),
    /** A GitHub pull request event's filters (`GitHubRoutineFilter`); null: the defaults. */
    eventFilter: jsonb().$type<Record<string, unknown>>(),
    /** A structured schedule (`ScheduleRule`): wins over `cron`, which is kept when it can express it. */
    rule: jsonb().$type<Record<string, unknown>>(),
    active: boolean().notNull().default(true),
    /**
     * What it may do while nobody watches (ADR 0053): `read` (the default) looks and reports through
     * `hand_off`; `act` may also change things inside agentes.chat and on the agent's own branches,
     * and asks before any change in a connected app.
     */
    access: text().notNull().default("read"),
    /**
     * Connected-app actions its job needs (tool names, or a Composio action's slug), allowed by its creator when they
     * set it up: its runs do them without a card while the creator may still decide the agent's approvals. Any other
     * write to a connected app asks; merge, deploy, rollback and the like always ask (`aheadRefusal`).
     */
    ownActions: jsonb().$type<string[]>().notNull().default([]),
    /** When it speaks: `when_new` (only when there is news) or `always` (a report every time). */
    report: text().notNull().default("when_new"),
    /** Why it paused itself (a coded reason the app translates); cleared when a person resumes it. */
    pausedReason: text(),
    /** Failed runs in a row since its last good one: after a few it pauses itself. */
    failuresInRow: integer().notNull().default(0),
    /** When its agent was last asked to write its script (ADR 0317): not again for a while; an edit of its work clears it. */
    scriptAskedAt: timestamp({ withTimezone: true }),
    /**
     * Whether it may become a habit, a script its agent wrote for its scheduled work (ADR 0317 §5): off by
     * default while habits are tried out, a person turns it on; off, it has none.
     */
    scriptsAllowed: boolean().notNull().default(false),
    /**
     * The model its runs think with, on the brain it was picked for (ADR 0331); null: its agent's. While the agent
     * thinks with another brain it means nothing, and the agent's is used.
     */
    model: jsonb().$type<{ brain: string; model: string }>(),
    nextRunAt: timestamp({ withTimezone: true }),
    lastRunAt: timestamp({ withTimezone: true }),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Deleted: never fires again; its run history stays. */
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.orgId), index().on(t.active, t.nextRunAt)],
);

/** What a routine's script did in one firing (ADR 0317 §2), on `routine_runs.script`. */
export interface RoutineRunScript {
  scriptId: string;
  /** `shadow` (beside the agent, its message held back), `recheck` (the same, once in a while) or `active`. */
  mode: "shadow" | "recheck" | "active";
  /** How it ended: `report`, `silent`, `escalate` (the agent took the firing) or `error` (it failed). */
  outcome: "report" | "silent" | "escalate" | "error";
  /** Why it failed, a code the app translates (`script.threw`, `script.limit`…): only with `error`. */
  code?: string;
  /** Calls to the judge made by the script itself (ai.choose). Omitted when zero. */
  choices?: number;
  /** Its tool calls, and how long it took (ms). */
  calls: number;
  ms: number;
  /**
   * A shadow or recheck firing, once its routine run ended: whether the script's ending matched the agent's (silence
   * against silence, a report against a report that says the same; a widget's data against the agent's update; an
   * escalation against a firing that needed the agent, ADR 0330). Unset for an escalation nothing shows was needed, a
   * failure, an agent that didn't finish or used its computer in ways nobody can follow, or two reports nobody could
   * tell apart or alike.
   */
  verdict?: "agreed" | "disagreed";
  /** What disagreed, without a field path, a value, the report or any other content. Absent on older runs. */
  mismatch?:
    | "widget_note"
    | "widget_number"
    | "widget_text"
    | "widget_structure"
    | "agent_action"
    | "delivery"
    | "report";
  /** The one scheduled agent run offered an early repair of this failed shadow proof. */
  repairRunId?: string;
  /** Until the firing closes, its proposed cursor and the cursor it was computed from. Never sent to clients. */
  pending?: { previous: string | null; readAt: string; state: Record<string, unknown> };
  /** An inconclusive proof is settled once too. */
  settled?: true;
  /**
   * A widget's script in shadow or at a recheck (its `report` is an update): the data it would have shown, checked,
   * kept only until the routine run is settled against the agent's own update, then dropped.
   */
  data?: Record<string, unknown>;
  /**
   * Any other script's report in shadow or at a recheck: the message it would have posted, kept only until the routine
   * run is settled against what its agent posted, then dropped.
   */
  message?: string;
}

/** One firing of a routine; `(routine_id, at)` is unique, so a slot never fires twice. */
export const routineRuns = pgTable(
  "routine_runs",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid().notNull(),
    routineId: uuid()
      .notNull()
      .references(() => routines.id, { onDelete: "cascade" }),
    /** The scheduled slot (or the moment of a manual or event run). */
    at: timestamp({ withTimezone: true }).notNull(),
    /** `schedule`, `manual` or `event`. */
    trigger: text().notNull(),
    agentRunId: uuid(),
    /**
     * The routine run's own ledger (ADR 0053): `queued` → `starting` → `started`, then exactly one end:
     * `reported` (it handed off) or `silent` (nothing new; its record in `summary`), `failed`,
     * `canceled` (a person stopped it), `superseded` (the next slot replaced it while it waited),
     * `missed` (it could not run in time). `skipped`: the slot never started a run.
     */
    status: text().notNull().default("queued"),
    summary: text().notNull().default(""),
    /** The coded reason of a skip, miss, failure or stop (the app translates it). */
    code: text(),
    /** The brain that ran it (`model`, `claude_code` or `codex`). */
    brain: text(),
    event: jsonb().$type<Record<string, unknown>>(),
    /** An event's identity (a delivery or issue id): the same event never fires the routine twice. */
    dedupeKey: text(),
    /** Where people saw its result: the agent's message in the routine's conversation. */
    messageId: uuid(),
    /** The script's attempt and, until settlement, its pending cursor and any result awaiting comparison (ADR 0317). */
    script: jsonb().$type<RoutineRunScript>(),
    finishedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.routineId, t.at),
    unique().on(t.routineId, t.dedupeKey),
    index().on(t.routineId, t.createdAt),
    // A run's routine, joined per run by the task list.
    index().on(t.agentRunId),
    // The open runs (few of all ever made), read by the reaper and the stall sweep every tick (`reapRoutineRuns`).
    index("routine_runs_open_idx").on(t.status, t.createdAt).where(sql`${t.finishedAt} is null`),
  ],
);

/**
 * A routine's script (ADR 0317): JavaScript its agent wrote that does one scheduled firing's work before any model
 * runs, ending in a report, silence or the agent (a widget's routine: its widget's update or the agent). At most one
 * live (`shadow` or `active`) per routine; a retired one stays as the record of why it went.
 */
export const routineScripts = pgTable(
  "routine_scripts",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    routineId: uuid()
      .notNull()
      .references(() => routines.id, { onDelete: "cascade" }),
    /** The agent that wrote it: it runs only while that agent is still the routine's. */
    agentId: uuid().notNull(),
    /** A JavaScript module whose default export does one firing (ADR 0317 §1). */
    code: text().notNull(),
    /** What it does, in its agent's words, for the people who read the routine. */
    summary: text().notNull(),
    /** The reads its code names, by name: the only tools it may call, and what its page says it reads. */
    tools: jsonb().$type<string[]>().notNull().default([]),
    /**
     * A widget's script: what its widget was when the script was proved (agent, instructions, format and kind, alert,
     * board, draft, the width its note's length depends on), hashed. A widget no longer so retires the script at its
     * next firing. Null for a routine of a conversation.
     */
    widgetFingerprint: text(),
    /** `shadow` (proving itself beside the agent), `active` (runs instead of the agent) or `retired`. */
    status: text().notNull().default("shadow"),
    /** Confirmed agreements with the agent while in shadow. */
    agreements: integer().notNull().default(0),
    /** Consecutive failures or inconclusive comparisons, including failed reads in shadow. */
    failuresInRow: integer().notNull().default(0),
    /** While active: firings it finished alone, and firings it handed to the agent. */
    finished: integer().notNull().default(0),
    escalated: integer().notNull().default(0),
    /** Its own memory between firings, saved only when a firing ends well. */
    state: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** The agent run that wrote it. */
    sourceRunId: uuid(),
    /** When the agent last confirmed it: proved in shadow, or a recheck agreed. */
    reviewedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    promotedAt: timestamp({ withTimezone: true }),
    /** Why it was retired, a code the app translates (`failing`, `disagreed`, `edited`, `replaced`, `undone`…). */
    retiredReason: text(),
    retiredAt: timestamp({ withTimezone: true }),
    retiredByUserId: text().references(() => users.id, { onDelete: "set null" }),
    lastRunAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.orgId),
    index().on(t.routineId, t.createdAt),
    // One live script per routine: a new proposal retires the one before it in the same transaction.
    uniqueIndex("routine_scripts_live_idx").on(t.routineId).where(sql`${t.status} <> 'retired'`),
  ],
);

/**
 * A routine started by a webhook (ADR 0106): its own address, `<PUBLIC_URL>/api/hooks/<token>`. The token is an
 * HMAC of `key_id` under a key derived from AGENTES_SECRET, so the address can be shown again while only its hash is
 * stored; a new `key_id` (a new address) makes the old one unknown at once. The optional signing secret is sealed.
 */
export const routineHooks = pgTable("routine_hooks", {
  routineId: uuid()
    .primaryKey()
    .references(() => routines.id, { onDelete: "cascade" }),
  orgId: uuid().notNull(),
  keyId: text().notNull(),
  tokenHash: text().notNull().unique(),
  secretCiphertext: text(),
  secretWrappedKey: text(),
  secretKekId: text(),
  /**
   * A connector's event behind the address (ADR 0130): the connection, the event, its filter and the webhook the
   * provider keeps for it (`ConnectorTriggerSource`). Null: a plain webhook routine.
   */
  source: jsonb(),
  /** The HTTP methods the address answers (GET passes its query string as the call's data). */
  methods: text().array().notNull().default(sql`'{POST}'::text[]`),
  /**
   * "Group calls by": a dot path into a call's data (`conversation.id`). Calls with the same value there run one
   * after another, in order; different values run side by side. Null: one line for every call.
   */
  groupBy: text(),
  /**
   * The workspace's own systems call this address (ADR 0106 addendum): its runs are not fed by a webhook
   * (`RoutineBrief.webhook` unset), so they act as any routine's run. Only its creator turns it on.
   */
  trusted: boolean().notNull().default(false),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * The calls a routine's address answered (the latest show on its page), with their idempotency keys: a call repeated
 * within 24 hours answers with the first one's run and starts nothing.
 */
export const routineHookCalls = pgTable(
  "routine_hook_calls",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid().notNull(),
    routineId: uuid()
      .notNull()
      .references(() => routines.id, { onDelete: "cascade" }),
    /** `accepted`, `duplicate`, `bad_signature`, `too_large` or `rate_limited`. */
    outcome: text().notNull(),
    /** The HTTP status it got. */
    status: integer().notNull(),
    bytes: integer().notNull().default(0),
    routineRunId: uuid(),
    idempotencyKey: text(),
    /** Sent from the routine's page ("Testar"). */
    test: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.routineId, t.createdAt), index().on(t.routineId, t.idempotencyKey)],
);

/**
 * Incoming webhooks of an organization (GitHub, Sentry). The signing secret
 * is sealed; each request's signature is checked before anything runs. GitHub's
 * secret is ours (people paste it there); Sentry's is its integration's Client
 * Secret, pasted here (`secret_set_at`).
 */
export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    provider: text().notNull(),
    secretCiphertext: text().notNull(),
    wrappedDataKey: text().notNull(),
    kekId: text().notNull(),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp({ withTimezone: true }),
    /** The last call that carried a valid signature (any event, GitHub's ping too): the webhook works. */
    lastDeliveryAt: timestamp({ withTimezone: true }),
    /** The last call whose signature didn't match: set up with another secret. */
    lastRefusedAt: timestamp({ withTimezone: true }),
    /** When a person pasted the provider's own secret (Sentry's Client Secret). */
    secretSetAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.orgId)],
);

/**
 * Native calendar: events people create (agents only propose), with
 * attendees (people and agents) and their RSVP, a linked channel or issue,
 * and a simple recurrence.
 */
export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    title: text().notNull(),
    description: text().notNull().default(""),
    startAt: timestamp({ withTimezone: true }).notNull(),
    endAt: timestamp({ withTimezone: true }).notNull(),
    allDay: boolean().notNull().default(false),
    location: text(),
    timezone: text().notNull().default("UTC"),
    /** `none`, `weekdays`, `weekly` or `monthly` (stored as an RRULE in `rrule`). */
    recurrence: text().notNull().default("none"),
    rrule: text(),
    /** The series rule (`ScheduleRule`, no times: the event's own); null = the legacy `recurrence`. */
    rule: jsonb().$type<Record<string, unknown>>(),
    /** Original starts (ISO) of occurrences removed from the series ("only this one"). */
    exdates: jsonb().$type<string[]>().notNull().default([]),
    /** An edited occurrence ("only this one"): the series it belongs to, and that occurrence's original start. */
    overrideOf: uuid(),
    originalStart: timestamp({ withTimezone: true }),
    channelId: uuid(),
    /** Held as a call in `channelId`: a linked channel alone is only what the event is about. */
    call: boolean().notNull().default(false),
    issueId: uuid(),
    createdByType: text().notNull(),
    createdById: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.orgId, t.startAt),
    index("calendar_events_calls_index").on(t.channelId).where(sql`${t.call} and ${t.deletedAt} is null`),
  ],
);

export const calendarAttendees = pgTable(
  "calendar_attendees",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid().notNull(),
    eventId: uuid()
      .notNull()
      .references(() => calendarEvents.id, { onDelete: "cascade" }),
    /** `person` or `agent`. */
    attendeeType: text().notNull(),
    attendeeId: text().notNull(),
    /** `needs_action`, `accepted` or `declined`. */
    status: text().notNull().default("needs_action"),
    respondedAt: timestamp({ withTimezone: true }),
    /**
     * Whose rights an agent joins the event's call or meeting with: who invited it, or last changed where the event is
     * held. Null: whoever created the event.
     */
    addedById: text(),
    /** When the right hand was last sent to the event's outside meeting: set before it goes, so it goes once a date. */
    joinedAt: timestamp({ withTimezone: true }),
    /** That meeting (`call_meetings`); null with no `join_error`: whoever was sending it may have died. */
    meetingId: uuid(),
    /** Why it couldn't go: an error's code. */
    joinError: text(),
  },
  (t) => [unique().on(t.eventId, t.attendeeType, t.attendeeId), index().on(t.orgId, t.attendeeId)],
);

/** A slot an agent suggested; nothing is created until the person who asked confirms it. */
export const calendarProposals = pgTable(
  "calendar_proposals",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    runId: uuid(),
    requesterUserId: text().notNull(),
    channelId: uuid().notNull(),
    messageId: uuid(),
    title: text().notNull(),
    description: text().notNull().default(""),
    startAt: timestamp({ withTimezone: true }).notNull(),
    endAt: timestamp({ withTimezone: true }).notNull(),
    participants: jsonb().$type<{ type: string; id: string }[]>().notNull().default([]),
    /** A repeating proposal (`ScheduleRule`). */
    rule: jsonb().$type<Record<string, unknown>>(),
    location: text(),
    /** Where the event would be held as a call. */
    callChannelId: uuid(),
    note: text(),
    /** `pending`, `confirmed` or `dismissed`. */
    status: text().notNull().default("pending"),
    eventId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.requesterUserId, t.status)],
);
