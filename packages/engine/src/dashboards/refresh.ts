import { and, type Database, type Executor, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { type CustomWidgetSpec, withKeptData } from "@agenteschat/ui/widgets/custom";
import { validateWidgetLook, widgetLookOf } from "@agenteschat/ui/widgets/look";
import {
  isWidgetSchedule,
  noteLimitFor,
  validateWidgetSpec,
  WIDGET_SCHEDULE_CRON,
  type WidgetSchedule,
  type WidgetSpec,
  widgetSpecOf,
} from "@agenteschat/ui/widgets/spec";
import { getAgent } from "../agents";
import { canTalkTo, speakerOf } from "../audience";
import { nextCronTime } from "../cron";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { publishRoutineRuns } from "../events";
import { notifyWidgetAlert, resolveRoutinePaused, resolveWidgetFailed } from "../notification-producers";
import { can, getMembership, type Membership } from "../organizations";
import { routineBriefOf } from "../routine-brief";
import { type EventMerge, queueEventRun, routineInFlight } from "../routine-events";
import { haltRoutineRuns } from "../routine-firing";
import { commitScriptReport, lockScriptDelivery } from "../routine-scripts/guards";
import { retireScript, widgetChanged } from "../routine-scripts/store";
import { ROUTINE_FATIGUE_LIMIT } from "../routine-state";
import { queueRoutineRun } from "../routines";
import type { ToolContext } from "../tools/types";
import { assertMayContinuePause, overrideUsagePause } from "../usage-pause";
import { dashboardRights, requireWidget, viewerOf } from "./access";
import { publishWidgetChanged, widgetEvent } from "./events";
import { saveWidgetReading } from "./recipe-store";
import {
  mayContinueWidgetWait,
  rightHandWidgetsReady,
  WIDGET_CHANGE_EVENT,
  type WidgetRunWait,
  widgetAi,
  widgetRunWaits,
} from "./refresh-fire";
import {
  failWidget,
  foldedBy,
  holdWidgetForAi,
  trimWidgetHistory,
  widgetChangeOf,
  widgetNeedsAi,
  widgetNoticesDone,
} from "./refresh-ledger";
import { widgetView } from "./service";
import {
  DASHBOARD_ERRORS,
  type DashboardDeps,
  type DashboardRow,
  WIDGET_AGENT_TITLE_MAX,
  WIDGET_CHANGE_MAX,
  WIDGET_FAILURES,
  WIDGET_PROMPT_MAX,
  type WidgetRow,
  type WidgetStatus,
  type WidgetUpdateInput,
  type WidgetView,
} from "./types";

export { widgetRoutineEnded } from "./refresh-ledger";

/** A stored spec when it is a custom widget's (the data people left on it), else null. */
const customOf = (raw: unknown): CustomWidgetSpec | null => {
  const spec: WidgetSpec | null = raw ? widgetSpecOf(raw) : null;
  return spec?.kind === "custom" ? spec : null;
};

const {
  dashboards,
  dashboardWidgets,
  dashboardWidgetUpdates,
  routines,
  routineRuns,
  agentRuns,
  messages,
  agents,
  organizationMembers,
  organizationSettings,
} = schema;

/**
 * How a widget is redone (ADR 0135 §4–§6): a routine of its own (`routines.target` `{ type: "widget", widgetId,
 * dashboardId }`) whose background run reads, then hands its data to `update_widget`, posting nothing in chat.
 */

/** The tool a widget's refresh run reports through (the only way it speaks). */
export const UPDATE_WIDGET_TOOL = "update_widget";

/** A widget routine's target. */
export interface WidgetRoutineTarget {
  type: "widget";
  widgetId: string;
  dashboardId: string;
}

export { rightHandWidgetsReady, WIDGET_CHANGE_EVENT };

/** Most sources a widget names (what its agent read), and how long each. */
const SOURCES_MAX = 12;
const SOURCE_MAX = 80;
/** A history line and an alert, at most (`update_widget`'s own limits; a routine's script cuts its summary to it). */
export const WIDGET_SUMMARY_MAX = 280;
const ALERT_MAX = 280;

/** English words of each schedule, for the routine's description (the apps say it in the person's words). */
const SCHEDULE_WORDS: Record<WidgetSchedule, string> = {
  half: "Every 30 minutes",
  hour: "Every hour",
  day: "Every day at 08:00",
  week: "Every Monday at 08:00",
  manual: "Only when asked",
};

const nowOf = (deps: DashboardDeps) => deps.now?.() ?? new Date();

/** A routine run that is still open (it may still update its widget). */
const OPEN_RUN = ["queued", "starting", "started"];

const widgetNotFound = () => new NotFoundError("Widget not found", DASHBOARD_ERRORS.widgetNotFound);

/** A widget and its board (not deleted), with no person's check. */
async function loadWidget(db: Database, orgId: string, widgetId: string) {
  const [row] = await db
    .select({ widget: dashboardWidgets, board: dashboards })
    .from(dashboardWidgets)
    .innerJoin(dashboards, eq(dashboards.id, dashboardWidgets.dashboardId))
    .where(and(eq(dashboardWidgets.orgId, orgId), eq(dashboardWidgets.id, widgetId), isNull(dashboards.deletedAt)));
  if (!row) throw widgetNotFound();
  return row;
}

/** Holds the widget's row until `tx` ends: before its routine's, in every write that takes both. */
const lockWidget = (tx: Executor, orgId: string, widgetId: string) =>
  tx
    .select({ id: dashboardWidgets.id })
    .from(dashboardWidgets)
    .where(and(eq(dashboardWidgets.orgId, orgId), eq(dashboardWidgets.id, widgetId)))
    .for("update");

async function widgetRow(db: Database, widgetId: string): Promise<WidgetRow> {
  const [row] = await db.select().from(dashboardWidgets).where(eq(dashboardWidgets.id, widgetId));
  if (!row) throw widgetNotFound();
  return row;
}

/** The zone a widget's schedule is read in (ADR 0135 §7): its routine creator's, else the workspace's, else UTC. */
async function zoneOf(db: Database, orgId: string, userId: string | null): Promise<string> {
  const [member] = userId
    ? await db
        .select({ timezone: organizationMembers.timezone })
        .from(organizationMembers)
        .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)))
    : [];
  if (member?.timezone) return member.timezone;
  const [settings] = await db
    .select({ timezone: organizationSettings.timezone })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  return settings?.timezone || "UTC";
}

/**
 * Who a widget's routine runs for when nobody says (ADR 0053 §1): its creator, the board's owner, the agent's owner.
 */
async function defaultCreator(db: Database, widget: WidgetRow, board: DashboardRow): Promise<string | null> {
  const person = widget.createdByUserId ?? board.ownerUserId ?? widget.alertUserId;
  if (person) return person;
  // A routine runs for one person: a role answering for the agent names nobody (ADR 0085, addendum of 2026-11-21).
  const [a] = await db.select({ owner: agents.ownerUserId }).from(agents).where(eq(agents.id, widget.agentId));
  return a?.owner ?? null;
}

/**
 * Makes the widget's routine match its row (at most one per widget: name = its title, prompt = its instructions,
 * created by `options.creatorUserId` ?? the widget's creator, access `act`, report `when_new`, trigger `schedule`). A
 * schedule other than `manual` sets `cron` = `WIDGET_SCHEDULE_CRON[schedule]` in its creator's time zone and its next
 * run (every schedule is 30 minutes apart at the least: the floor, ADR 0135 §7; anything else stored reads as
 * `manual`). A `manual` widget keeps an existing routine with no next run (`cron` and `rule` null), and gets none
 * until a run is asked (`options.ensure`, as `refreshWidgetNow` does). Returns the routine's id (written to
 * `dashboard_widgets.routine_id`), or null when it has none. Widget routines don't count in `MAX_ACTIVE_ROUTINES`
 * (the workspace's `WIDGET_SCHEDULED_MAX` holds them).
 */
export async function syncWidgetRoutine(
  deps: DashboardDeps,
  orgId: string,
  widgetId: string,
  options?: { creatorUserId?: string; ensure?: boolean },
): Promise<string | null> {
  // Its row is held from the read to the write, as an edit holds it: an older read never undoes newer words or who they
  // run as (`handOverWidgetRoutine`), and two asks at once make one routine.
  const routineId = await deps.db.transaction(async (raw) => {
    const db = raw as unknown as Database;
    await lockWidget(db, orgId, widgetId);
    const { widget, board } = await loadWidget(db, orgId, widgetId);
    // A draft's routine runs only its test build: never on a schedule (ADR 0135 §16).
    const schedule: WidgetSchedule = !widget.draft && isWidgetSchedule(widget.schedule) ? widget.schedule : "manual";
    const [existing] = widget.routineId
      ? await db
          .select()
          .from(routines)
          .where(and(eq(routines.id, widget.routineId), eq(routines.orgId, orgId), isNull(routines.deletedAt)))
      : [];
    if (!existing && schedule === "manual" && !options?.ensure) {
      if (widget.routineId) {
        await db.update(dashboardWidgets).set({ routineId: null }).where(eq(dashboardWidgets.id, widget.id));
      }
      return null;
    }
    // An existing routine keeps its creator, even one who left (it pauses until an editor presses Resolve, ADR 0135 §6).
    const creator =
      options?.creatorUserId ?? (existing ? existing.createdByUserId : await defaultCreator(db, widget, board));
    const zone =
      existing?.timezone && existing.createdByUserId === creator ? existing.timezone : await zoneOf(db, orgId, creator);
    const cron = schedule === "manual" ? null : WIDGET_SCHEDULE_CRON[schedule];
    const now = nowOf(deps);
    const target: WidgetRoutineTarget = { type: "widget", widgetId: widget.id, dashboardId: widget.dashboardId };
    const fields = {
      agentId: widget.agentId,
      name: (widget.title.trim() || "Widget").slice(0, 120),
      prompt: widget.prompt.trim() || "Keep this widget up to date.",
      target: target as unknown as Record<string, unknown>,
      triggerType: "schedule",
      phrase: null,
      cron,
      rule: null,
      timezone: zone,
      description: SCHEDULE_WORDS[schedule],
      event: null,
      access: "act",
      report: "when_new",
      ownActions: [] as string[],
    };
    let routineId: string;
    if (existing) {
      const moved = existing.cron !== cron || existing.timezone !== zone;
      const nextRunAt =
        !cron || !existing.active
          ? null
          : moved || !existing.nextRunAt
            ? nextCronTime(cron, zone, now)
            : existing.nextRunAt;
      await db
        .update(routines)
        .set({
          ...fields,
          ...(options?.creatorUserId ? { createdByUserId: creator } : {}),
          nextRunAt,
          updatedAt: now,
        })
        .where(eq(routines.id, existing.id));
      routineId = existing.id;
      // A script proved on what the widget was goes now (ADR 0317 §6); each firing checks the same before one runs.
      await widgetChanged(db, existing, { prompt: fields.prompt, widget }, now);
    } else {
      const [made] = await db
        .insert(routines)
        .values({
          orgId,
          ...fields,
          createdByUserId: creator,
          active: true,
          nextRunAt: cron ? nextCronTime(cron, zone, now) : null,
        })
        .returning({ id: routines.id });
      if (!made) throw new Error("widget routine insert returned nothing");
      routineId = made.id;
    }
    if (widget.routineId !== routineId) {
      await db.update(dashboardWidgets).set({ routineId }).where(eq(dashboardWidgets.id, widget.id));
    }
    return routineId;
  });
  if (routineId) await publishRoutineRuns(deps.pubsub, orgId, routineId).catch(() => {});
  return routineId;
}

/**
 * What a widget asks is `userId`'s from now on, so its routine runs as them (ADR 0135 §4): in the transaction that
 * writes the words, since a routine reaches what its creator reaches. `syncWidgetRoutine` then reads its schedule in
 * their time zone. The script it had read as someone else, so it goes (as `takeOverRoutine`). `widget`: its row as that
 * transaction holds it, since a routine may have been made for it meanwhile.
 */
export async function handOverWidgetRoutine(tx: Executor, widget: WidgetRow, userId: string): Promise<void> {
  if (!widget.routineId) return;
  const [handed] = await tx
    .update(routines)
    .set({ createdByUserId: userId, timezone: null, scriptAskedAt: null })
    .where(
      and(
        eq(routines.orgId, widget.orgId),
        eq(routines.id, widget.routineId),
        sql`${routines.createdByUserId} is distinct from ${userId}`,
      ),
    )
    .returning({ id: routines.id });
  if (handed) await retireScript(tx, { orgId: widget.orgId, routineId: handed.id, reason: "edited", byUserId: userId });
}

/**
 * After `userId` changed what a widget asks, or who sees it: a run of anyone else's under way works on the old words, so
 * it stops, and the update or the change it owed is made again. One still queued reads the new words when it fires.
 */
export async function restartOthersUpdate(deps: DashboardDeps, orgId: string, widget: WidgetRow, userId: string) {
  const { routineId } = widget;
  if (!routineId) return;
  const open = await deps.db
    .select({ id: routineRuns.id, event: routineRuns.event, meta: messages.meta })
    .from(routineRuns)
    .leftJoin(agentRuns, eq(agentRuns.id, routineRuns.agentRunId))
    .leftJoin(messages, and(eq(messages.orgId, orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .where(
      and(
        eq(routineRuns.orgId, orgId),
        eq(routineRuns.routineId, routineId),
        inArray(routineRuns.status, ["starting", "started"]),
        isNull(routineRuns.finishedAt),
      ),
    );
  const others = open.filter((r) => routineBriefOf(r.meta)?.creatorUserId !== userId);
  if (others.length === 0) return;
  await haltRoutineRuns(deps, orgId, routineId, { code: "superseded", only: others.map((r) => r.id) });
  const asks = others.map((r) => widgetChangeOf(r.event));
  for (const ask of asks) if (ask?.byUserId) await queueChange(deps, { id: routineId, orgId }, ask.byUserId, ask.text);
  if (asks.some((ask) => !ask)) await refreshWidgetNow(deps, null, orgId, widget.id);
}

/** Deletes the widget's routine (the widget is removed, or its board deleted); stops a run in progress quietly. */
export async function dropWidgetRoutine(deps: DashboardDeps, orgId: string, widgetId: string): Promise<void> {
  const { db } = deps;
  const now = nowOf(deps);
  // Deleted first: the ledger then leaves the widget alone as its runs stop (`widgetRoutineEnded`).
  const gone = await db
    .update(routines)
    .set({ active: false, nextRunAt: null, deletedAt: now, updatedAt: now })
    .where(
      and(
        eq(routines.orgId, orgId),
        isNull(routines.deletedAt),
        sql`${routines.target}->>'type' = 'widget'`,
        sql`${routines.target}->>'widgetId' = ${widgetId}`,
      ),
    )
    .returning({ id: routines.id });
  for (const r of gone) await haltRoutineRuns(deps, orgId, r.id, { code: "deleted" });
  await db
    .update(dashboardWidgets)
    .set({ routineId: null })
    .where(and(eq(dashboardWidgets.orgId, orgId), eq(dashboardWidgets.id, widgetId)));
  await widgetNoticesDone(deps, orgId, widgetId);
}

/**
 * Why the routine's creator can no longer run it, null while they can (a member who may post, talks to the agent and
 * sees the board): the reasons its firing pauses it with (ADR 0053 §6.2).
 */
async function creatorMisfit(
  db: Database,
  orgId: string,
  creatorId: string | null,
  agent: Parameters<typeof canTalkTo>[0],
  board: DashboardRow,
): Promise<"creator_left" | "creator_no_access" | "audience" | null> {
  const membership = creatorId ? await getMembership(db, creatorId, orgId) : null;
  if (!creatorId || !membership) return "creator_left";
  if (!can(membership, "post")) return "creator_no_access";
  if (!canTalkTo(agent, creatorId, speakerOf(membership))) return "audience";
  return dashboardRights(board, viewerOf(membership, creatorId)).see ? null : "creator_no_access";
}

/**
 * The widget's routine, made when missing, ready for a run a person asks for (ADR 0135 §6, "Resolve"): one whose
 * creator left or can no longer talk to the agent or see the board is taken over by `actorId`, and one that paused
 * itself (`paused_reason`: failures, its creator gone) is resumed. One a person paused on purpose (in Routines:
 * inactive with no reason) stays paused: this run goes ahead once, the schedule waits for Resume in Routines. With
 * no `actorId` (a first build the server queues) nothing changes hands.
 */
async function readyRoutine(
  deps: DashboardDeps,
  orgId: string,
  widget: WidgetRow,
  board: DashboardRow,
  actorId: string | null,
) {
  const { db } = deps;
  const routineId = await syncWidgetRoutine(deps, orgId, widget.id, { ensure: true });
  const load = async () => {
    const [row] = await db
      .select()
      .from(routines)
      .where(eq(routines.id, routineId ?? ""));
    if (!row) throw widgetNotFound();
    return row;
  };
  const routine = await load();
  if (!actorId) return routine;
  const agent = await getAgent(db, orgId, widget.agentId);
  if (!agent || agent.archivedAt) {
    throw new ValidationError(`${agent?.name ?? "The agent"} is archived`, DASHBOARD_ERRORS.agentArchived, {
      agentName: agent?.name ?? "",
    });
  }
  const set: Partial<typeof routines.$inferInsert> = {};
  if (await creatorMisfit(db, orgId, routine.createdByUserId, agent, board)) {
    const membership = await getMembership(db, actorId, orgId);
    if (!membership || !canTalkTo(agent, actorId, speakerOf(membership))) {
      throw new ForbiddenError(`You can't talk to ${agent.name}`, DASHBOARD_ERRORS.agentUnreachable, {
        agentName: agent.name,
      });
    }
    set.createdByUserId = actorId;
  }
  if (routine.pausedReason) {
    set.active = true;
    set.pausedReason = null;
    set.failuresInRow = 0;
    set.nextRunAt = routine.cron ? nextCronTime(routine.cron, routine.timezone ?? "UTC", nowOf(deps)) : null;
  } else if (routine.failuresInRow >= ROUTINE_FATIGUE_LIMIT) {
    // On its one automatic try (`retryStoppedWidgets`): a person asking starts the count over, as Resolve does.
    set.failuresInRow = 0;
  }
  if (Object.keys(set).length === 0) return routine;
  await db
    .update(routines)
    .set({ ...set, updatedAt: nowOf(deps) })
    .where(eq(routines.id, routine.id));
  await resolveRoutinePaused(deps, orgId, routine.id).catch(() => {});
  return load();
}

/** The widget shows a refresh is under way: `updating` (its last data stays), or `building` while it has none. */
async function markBusy(deps: DashboardDeps, widget: WidgetRow, board: DashboardRow): Promise<WidgetRow> {
  const status: WidgetStatus = widget.spec ? "updating" : "building";
  const [row] = await deps.db
    .update(dashboardWidgets)
    .set({ status, updatedAt: nowOf(deps) })
    .where(eq(dashboardWidgets.id, widget.id))
    .returning();
  await publishWidgetChanged(deps.pubsub, board, widgetEvent(widget, status)).catch(() => {});
  return row ?? widget;
}

/**
 * Its agent has no AI, so no run starts (it would only fail, ADR 0135 §20): the widget says it waits for one, and why
 * (`holdWidgetForAi`), and a person who asked hears it (`widget.needs_ai`, 409). Nothing when the agent can think.
 */
async function holdUnlessAi(
  deps: DashboardDeps,
  actorId: string | null,
  widget: WidgetRow,
  board: DashboardRow,
  who: Parameters<typeof widgetAi>[3],
) {
  const ai = await widgetAi(deps, widget, board, who);
  if (!ai?.noAi) return false;
  await holdWidgetForAi(deps, widget, board, ai.noAi.reason);
  if (actorId) {
    const { name } = ai.agent;
    throw new ConflictError(`${name} has no AI connected`, DASHBOARD_ERRORS.needsAi, { agentName: name });
  }
  return true;
}

/**
 * What keeps a build nobody pressed for (`auto`) from starting: it never takes the routine over or resumes it, so one
 * that paused itself (its reason), one a person paused (`stopped`) or one whose creator no longer fits
 * (`creatorMisfit`) waits for a person's Resolve, the widget saying what holds it. Null: it starts.
 */
async function autoBuildBlocker(
  db: Database,
  orgId: string,
  widget: WidgetRow,
  board: DashboardRow,
  routine: typeof routines.$inferSelect,
) {
  if (routine.pausedReason) return routine.pausedReason;
  const agent = await getAgent(db, orgId, widget.agentId);
  if (!agent || agent.archivedAt) return "agent_archived";
  return (await creatorMisfit(db, orgId, routine.createdByUserId, agent, board)) ?? (routine.active ? null : "stopped");
}

/**
 * "Update now" and "Resolve": queues a manual run of the widget's routine (made first when missing; one whose creator
 * left or can no longer talk to the agent is taken over by `actorId`, a routine that paused itself is resumed, and one
 * a person paused on purpose runs once and stays paused).
 * The widget turns `updating` (`building` while it has no data) and its event goes out. A run already queued or
 * working answers with the widget as it is; one that waits goes on now or says why it can't (`goOnNow`). `actorId`
 * null: a first build queued by the server (no checks). An agent with no AI gets no run, before any wait: the widget
 * waits for one (`holdUnlessAi`, once its routine is ready). `auto`: the build the apps start by themselves once the agent of a widget waiting
 * for an AI has one (`useBuildOnceAi`), which only queues (`autoBuildBlocker`), never letting a waiting run go on.
 */
export async function refreshWidgetNow(
  deps: DashboardDeps,
  actorId: string | null,
  orgId: string,
  widgetId: string,
  options: { auto?: boolean } = {},
): Promise<WidgetView> {
  const access = actorId ? await requireWidget(deps.db, actorId, orgId, widgetId, "edit") : null;
  const { widget, board } = access ?? (await loadWidget(deps.db, orgId, widgetId));
  const viewer = access?.viewer ?? null;
  const asIs = async () => widgetView(deps.db, await widgetRow(deps.db, widget.id), viewer);
  if (options.auto && !widgetNeedsAi(widget)) return asIs();
  // The routine first: its creator after a takeover is one of the people whose AI its build may think with.
  const routine = await readyRoutine(deps, orgId, widget, board, options.auto ? null : actorId);
  if (await holdUnlessAi(deps, actorId, widget, board, { routineCreator: routine.createdByUserId })) return asIs();
  const blocker = options.auto ? await autoBuildBlocker(deps.db, orgId, widget, board, routine) : null;
  if (blocker) {
    await failWidget(deps, widget, board, { code: blocker });
    return asIs();
  }
  if (await routineInFlight(deps.db, routine.id)) {
    const wait = access && !options.auto ? (await widgetRunWaits(deps.db, [routine.id])).get(routine.id) : undefined;
    if (actorId && access && wait) await goOnNow(deps, actorId, access.membership, routine.id, widget.agentId, wait);
    const view = await asIs();
    return wait ? { ...view, wait: null } : view;
  }
  await queueRoutineRun({ db: deps.db }, routine, nowOf(deps), "manual");
  const row = await markBusy(deps, await widgetRow(deps.db, widget.id), board);
  await publishRoutineRuns(deps.pubsub, orgId, routine.id).catch(() => {});
  return widgetView(deps.db, row, viewer);
}

/**
 * "Update now" and "Resolve" while the widget's run waits (ADR 0118, ADR 0135 §6): one paused near its plan's or
 * budget's limit goes on now, for Continuar agora's people (`mayContinueWidgetWait`) and by its rule
 * (`assertMayContinuePause`: never past the plan with extra usage off); one at the limit, or waiting for its computer
 * or its AI provider, can't, and the person hears why and when it picks up (`widget.waiting`). One whose reset (an
 * outage's next try) passed is about to go on by itself.
 */
async function goOnNow(
  deps: DashboardDeps,
  actorId: string,
  membership: Membership,
  routineId: string,
  agentId: string,
  wait: WidgetRunWait,
) {
  if (wait.resetsAt && Date.parse(wait.resetsAt) <= nowOf(deps).getTime()) return;
  const { orgId, runId, waitId } = wait;
  if (wait.code === "usage_pause" && waitId) {
    if (!(await mayContinueWidgetWait(deps.db, actorId, membership, wait)))
      throw new ForbiddenError(
        "Only who asked, the agent's owner or an admin can continue it",
        "run.continue_forbidden",
      );
    await assertMayContinuePause(deps.db, orgId, runId, "routine");
    await deps.db.transaction((tx) =>
      overrideUsagePause(tx, {
        orgId,
        runId,
        waitId,
        until: wait.resetsAt,
        userId: actorId,
        details: { routineId, source: wait.source ?? "plan" },
      }),
    );
    return;
  }
  const agent = await getAgent(deps.db, orgId, agentId);
  throw new ConflictError(
    "Its run waits for its plan, budget, computer or AI provider: it can't update sooner",
    DASHBOARD_ERRORS.waiting,
    {
      code: wait.code,
      source: wait.source,
      resetsAt: wait.resetsAt,
      scope: wait.scope,
      model: wait.model,
      agentName: agent?.name ?? "",
    },
  );
}

/** A person's change requests asked while theirs waits join it, in the order they came. */
const mergeChanges: EventMerge = (current, incoming) => {
  const text = [current.text, incoming.text]
    .filter((t): t is string => typeof t === "string" && t.trim() !== "")
    .join("\n")
    .slice(-WIDGET_CHANGE_MAX * 2);
  return { type: WIDGET_CHANGE_EVENT, text, summary: text, byUserId: incoming.byUserId ?? null };
};

/** `byUserId`'s change request, in the widget's line: with theirs that still waits, else in a run of its own. */
const queueChange = (deps: DashboardDeps, routine: { id: string; orgId: string }, byUserId: string, text: string) =>
  queueEventRun({ db: deps.db }, routine, {
    event: { type: WIDGET_CHANGE_EVENT, summary: text, text, byUserId },
    merge: mergeChanges,
    full: (waiting) => {
      const by = widgetChangeOf(waiting)?.byUserId;
      return by !== undefined && by !== byUserId;
    },
  });

/**
 * "Ask for a change": queues a manual run carrying the person's words (`routine_runs.event` `{ type:
 * "widget.change", text, byUserId }`); that run may change the widget's title, kind (when the format is `auto` or the
 * change asks for another one) and instructions through `update_widget`. Editors only. Asked while a refresh works,
 * it waits for that one to end and runs next (one run at a time, ADR 0053 §6.3). It runs as who asked, so two people's
 * asks never share a run, and with nobody's own things where the widget's instructions are someone else's (`mixedWords`).
 */
export async function askWidgetChange(
  deps: DashboardDeps,
  actorId: string,
  orgId: string,
  widgetId: string,
  text: string,
): Promise<WidgetView> {
  const { widget, board, viewer } = await requireWidget(deps.db, actorId, orgId, widgetId, "edit");
  const words = text.trim().slice(0, WIDGET_CHANGE_MAX);
  if (!words) throw new ValidationError("Say what to change", DASHBOARD_ERRORS.promptRequired);
  await requireTalksTo(deps.db, orgId, actorId, widget.agentId);
  const routine = await readyRoutine(deps, orgId, widget, board, actorId);
  await holdUnlessAi(deps, actorId, widget, board, { asker: actorId, routineCreator: routine.createdByUserId });
  await queueChange(deps, routine, actorId, words);
  const row = await markBusy(deps, await widgetRow(deps.db, widget.id), board);
  await publishRoutineRuns(deps.pubsub, orgId, routine.id).catch(() => {});
  return widgetView(deps.db, row, viewer);
}

/** Who hears a widget's alert (ADR 0135 §6): whoever set it (else its creator), while they still see its board. */
async function alertRecipients(db: Database, orgId: string, widget: WidgetRow, board: DashboardRow) {
  const userId = widget.alertUserId ?? widget.createdByUserId;
  if (!userId) return [];
  const membership = await getMembership(db, userId, orgId);
  return membership && dashboardRights(board, viewerOf(membership, userId)).see ? [userId] : [];
}

/** A change request is the person talking to the agent: only someone it may talk to asks one (ADR 0085). */
async function requireTalksTo(db: Database, orgId: string, actorId: string, agentId: string) {
  const [agent, membership] = await Promise.all([getAgent(db, orgId, agentId), getMembership(db, actorId, orgId)]);
  if (!agent || agent.archivedAt) {
    throw new ValidationError(`${agent?.name ?? "The agent"} is archived`, DASHBOARD_ERRORS.agentArchived, {
      agentName: agent?.name ?? "",
    });
  }
  if (!membership || !canTalkTo(agent, actorId, speakerOf(membership))) {
    throw new ForbiddenError(`You can't talk to ${agent.name}`, DASHBOARD_ERRORS.agentUnreachable, {
      agentName: agent.name,
    });
  }
}

/** The names of what the agent read, cleaned (at most `SOURCES_MAX`); none given: the ones it had. */
function sourcesOf(raw: readonly string[] | undefined, current: readonly string[]): string[] {
  if (!raw) return [...current];
  const out = raw.map((s) => s.replace(/\s+/g, " ").trim().slice(0, SOURCE_MAX)).filter(Boolean);
  return [...new Set(out)].slice(0, SOURCES_MAX);
}

/** Marks an open routine run whose data didn't pass the check: if it ends that way, it fails as `invalid_data`. */
async function markInvalid(db: Database, routineRunId: string) {
  await db
    .update(routineRuns)
    .set({ code: "invalid_data" })
    .where(and(eq(routineRuns.id, routineRunId), inArray(routineRuns.status, OPEN_RUN)));
}

/** Refuses data (or a title, `widget.invalid_title`) the agent must fix, and remembers it on the run. */
async function refuseData(
  db: Database,
  routineRunId: string,
  message: string,
  code: "widget.invalid_data" | "widget.invalid_title" = "widget.invalid_data",
): Promise<never> {
  await markInvalid(db, routineRunId);
  throw new ValidationError(message, code);
}

/**
 * `update_widget` from a widget's refresh run: checks the spec (`validateWidgetSpec`; the kind may change only on a
 * first build with `auto` or a change request), writes the widget (`ok`, `refreshed_at`, sources, title and
 * instructions when allowed) and a `dashboard_widget_updates` row (keeping `WIDGET_HISTORY_KEPT`), closes the routine
 * run as `reported` with the summary, raises an alert (`widget_alert` to `alert_user_id`) when one is given and the
 * widget's alert is on, resolves an open `widget_failed`, and publishes. With `failed`, the widget fails with
 * `agent_reported` and those words. Invalid data throws a `ValidationError` whose message tells the agent what to fix;
 * a second update in one run is a `ConflictError`.
 */
export async function applyWidgetUpdate(
  deps: DashboardDeps,
  input: {
    orgId: string;
    widgetId: string;
    routineRunId: string;
    agentRunId: string;
    update: WidgetUpdateInput;
    replay?: ToolContext["widgetReplay"];
    script?: ToolContext["scriptDelivery"];
    /** Its run worked for nobody (`RoutineBrief.widget.mixed`). */
    mixed?: boolean;
  },
): Promise<WidgetView> {
  const { db } = deps;
  const { orgId, update } = input;
  const { widget, board } = await loadWidget(db, orgId, input.widgetId);
  const [rr] = await db
    .select()
    .from(routineRuns)
    .where(and(eq(routineRuns.id, input.routineRunId), eq(routineRuns.orgId, orgId)));
  if (!rr || !widget.routineId || rr.routineId !== widget.routineId) {
    throw new ValidationError("This run doesn't update this widget", "widget.not_this_run");
  }
  const [done] = await db
    .select({ id: dashboardWidgetUpdates.id })
    .from(dashboardWidgetUpdates)
    .where(and(eq(dashboardWidgetUpdates.orgId, orgId), eq(dashboardWidgetUpdates.routineRunId, rr.id)))
    .limit(1);
  if (done || rr.finishedAt || !OPEN_RUN.includes(rr.status)) {
    throw new ConflictError("This run already updated its widget", "widget.already_updated");
  }
  const { replay, script } = input;
  if (
    (script || replay) &&
    (rr.trigger !== "schedule" ||
      rr.event ||
      rr.agentRunId !== input.agentRunId ||
      widget.updatedAt.getTime() !== (script?.widgetUpdatedAt ?? replay?.updatedAt)?.getTime())
  ) {
    throw new ConflictError("The widget changed while reading", "widget.read_changed");
  }
  const asked = widgetChangeOf(rr.event);
  const change = asked?.text ?? null;

  if (update.failed !== undefined) {
    const why = update.failed.trim().slice(0, 500);
    if (!why) throw new ValidationError("Say why you couldn't update it, in the person's words", "widget.failed_why");
    await failWidget(deps, widget, board, {
      code: WIDGET_FAILURES.agentReported,
      detail: why,
      routineRunId: rr.id,
      agentRunId: input.agentRunId,
      change,
    });
    // The ledger counts it as a failure when the run ends (`widgetRoutineEnded`).
    await db
      .update(routineRuns)
      .set({ code: WIDGET_FAILURES.agentReported, summary: why })
      .where(and(eq(routineRuns.id, rr.id), inArray(routineRuns.status, OPEN_RUN)));
    return widgetView(db, await widgetRow(db, widget.id));
  }

  // A note is one line of the card's foot: shorter on a card a quarter of the board wide (`noteLimitFor`). A custom
  // widget's data goes over what people left first: a value the agent leaves out keeps their presses (ADR 0324 §5).
  const noteMax = noteLimitFor(widget.w);
  const check = validateWidgetSpec(withKeptData(update.spec, customOf(widget.spec)), { noteMax });
  if (!check.ok) return refuseData(db, rr.id, check.error);
  let spec = check.spec;
  const firstBuild = widget.spec === null || widget.kind === null;
  // Its look, from its agent only on a first build or a change request, never over a person's (ADR 0324 §2).
  const styling = (firstBuild || change !== null) && !widget.lookSetByUser && update.look !== undefined;
  const lookCheck = styling ? validateWidgetLook(update.look) : null;
  if (lookCheck && !lookCheck.ok) return refuseData(db, rr.id, lookCheck.error);
  const look = lookCheck?.ok ? lookCheck.look : widgetLookOf(widget.look);
  // The agent names it on its first build (a draft's test too) and on a change request, never over a person's title
  // and never on a plain refresh (ADR 0135 §17). Too long is refused, never cut mid-word.
  const naming = (firstBuild || change !== null) && !widget.titleSetByUser;
  const named = (update.title ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?<!\.)\.$/, "")
    .trim();
  if (naming && named.length > WIDGET_AGENT_TITLE_MAX) {
    return refuseData(
      db,
      rr.id,
      `The \`title\` is at most ${WIDGET_AGENT_TITLE_MAX} characters: write a shorter one (a few words, like "Site visits").`,
      "widget.invalid_title",
    );
  }
  if (naming && firstBuild && !named) {
    return refuseData(
      db,
      rr.id,
      `Give the widget a short \`title\` (at most ${WIDGET_AGENT_TITLE_MAX} characters, sentence case, in the person's language, no period at the end), like "Site visits": its first build names it.`,
      "widget.invalid_title",
    );
  }
  if (!change && widget.format !== "auto" && spec.kind !== widget.format) {
    return refuseData(db, rr.id, `This widget shows a ${widget.format}: send data of kind "${widget.format}".`);
  }
  if (!change && !firstBuild && widget.kind && spec.kind !== widget.kind) {
    return refuseData(
      db,
      rr.id,
      `This widget shows a ${widget.kind}: keep that kind (only a person's change request moves it to another).`,
    );
  }
  const title = naming && named ? named : widget.title;
  const prompt = change && update.prompt?.trim() ? update.prompt.trim().slice(0, WIDGET_PROMPT_MAX) : widget.prompt;
  // A change that asked for another kind moves a fixed format with it.
  const format = change && widget.format !== "auto" && spec.kind !== widget.format ? spec.kind : widget.format;
  // A draft raises no alert: nobody is watching it yet (ADR 0135 §16).
  const alert =
    widget.alertEnabled && !widget.draft && update.alert?.trim() ? update.alert.trim().slice(0, ALERT_MAX) : null;
  const summary = (update.summary ?? "").replace(/\s+/g, " ").trim().slice(0, WIDGET_SUMMARY_MAX);
  const request = rr.agentRunId === input.agentRunId ? update.recipe : undefined;
  const now = nowOf(deps);

  const rewritten = prompt !== widget.prompt;
  const row = await db.transaction(async (tx) => {
    await lockWidget(tx, orgId, widget.id);
    if (script && !(await lockScriptDelivery(tx, orgId, rr.routineId, script)))
      throw new ConflictError("The widget's script changed while reading", "widget.read_changed");
    if (script || replay) {
      // A cancellation or replacement during a slow read wins. Do not apply an obsolete value or send an alert.
      const [live] = await tx
        .select({ id: routineRuns.id })
        .from(routineRuns)
        .where(
          and(
            eq(routineRuns.orgId, orgId),
            eq(routineRuns.id, rr.id),
            eq(routineRuns.status, "started"),
            eq(routineRuns.agentRunId, input.agentRunId),
          ),
        )
        .for("update");
      if (!live) throw new ConflictError("The widget run ended", "widget.already_updated");
    }
    if (spec.kind === "custom") {
      // Presses wait on the row's lock (`pressWidget`): one that landed since the check is kept too.
      const [now] = await tx
        .select({ spec: dashboardWidgets.spec })
        .from(dashboardWidgets)
        .where(and(eq(dashboardWidgets.orgId, orgId), eq(dashboardWidgets.id, widget.id)));
      const again = validateWidgetSpec(withKeptData(update.spec, customOf(now?.spec ?? null)), { noteMax });
      if (again.ok) spec = again.spec;
    }
    const [updated] = await tx
      .update(dashboardWidgets)
      .set({
        spec: spec as unknown as Record<string, unknown>,
        kind: spec.kind,
        format,
        title,
        look: look as Record<string, unknown> | null,
        ...(rewritten ? { prompt } : {}),
        // Instructions a change request rewrote are its asker's from now on (its builds think with their AI), and still
        // the words of whoever wrote what the change was folded into.
        ...(rewritten && asked?.byUserId
          ? {
              createdByUserId: asked.byUserId,
              // The alert as it fired: turned off since, its words were still read.
              promptBy: foldedBy(widget, asked.byUserId, input.mixed ? widget.alertBy : null),
            }
          : {}),
        sources: sourcesOf(update.sources, widget.sources),
        status: "ok",
        failureCode: null,
        failureDetail: null,
        refreshedAt: now,
        ...(alert ? { lastAlertAt: now } : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(dashboardWidgets.orgId, orgId),
          eq(dashboardWidgets.id, widget.id),
          script || replay || request ? eq(dashboardWidgets.updatedAt, widget.updatedAt) : undefined,
        ),
      )
      .returning();
    if (!updated) throw new ConflictError("The widget changed while reading", "widget.read_changed");
    if (rewritten && asked?.byUserId) await handOverWidgetRoutine(tx, updated, asked.byUserId);
    await saveWidgetReading(tx, { ...widget, prompt }, spec, input.agentRunId, now, Boolean(alert), request, replay);
    await tx.insert(dashboardWidgetUpdates).values({
      orgId,
      widgetId: widget.id,
      routineRunId: rr.id,
      agentRunId: input.agentRunId,
      status: "ok",
      summary,
      spec: spec as unknown as Record<string, unknown>,
      alert,
      change,
      createdAt: now,
    });
    await trimWidgetHistory(tx, orgId, widget.id);
    // Its run reported: what it found reached people, in place (ADR 0135 §5).
    await tx
      .update(routineRuns)
      .set({ status: "reported", code: null, summary })
      .where(and(eq(routineRuns.id, rr.id), inArray(routineRuns.status, OPEN_RUN)));
    if (script) await commitScriptReport(tx, orgId, script);
    return updated ?? widget;
  });

  if (widget.failureCode) await resolveWidgetFailed(deps, orgId, widget.id).catch(() => {});
  if (alert) {
    await notifyWidgetAlert(deps, {
      orgId,
      userIds: await alertRecipients(db, orgId, row, board),
      widgetId: widget.id,
      dashboardId: board.id,
      agentId: widget.agentId,
      title: row.title,
      text: alert,
    }).catch(() => {});
  }
  // Its routine follows a new title or instructions.
  if (title !== widget.title || rewritten) await syncWidgetRoutine(deps, orgId, widget.id);
  await publishWidgetChanged(deps.pubsub, board, widgetEvent(row, "ok")).catch(() => {});
  return widgetView(db, row);
}
