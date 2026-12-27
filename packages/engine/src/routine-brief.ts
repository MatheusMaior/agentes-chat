/**
 * A routine's background run and what it carries (ADR 0053).
 *
 * A routine fires a background run of its agent (`agent_runs.background`) in the routine's own room:
 * a private, agent-only conversation (`routineRoomKey`) that no person reads. The run's trigger there
 * is the routine's brief: its instructions, written by its creator, with `meta.routineBrief` set by the
 * server. Nothing of it reaches the routine's conversation; only `hand_off` does (by default the agent's
 * own message in `deliverTo`, tagged with the routine; with `wake_me`, a `routine_handoff` notice there that
 * wakes the agent to act on it), and the approval cards it asks for go there too.
 *
 * Nobody is behind a routine's run (`authority.ts`): the creator set it up and stays accountable
 * (notifications, approvals), but the run never acts as them.
 */

/**
 * What a routine may do while nobody watches: always `act`, the agent's own permissions (ADR 0109). `read`
 * (look and report) is only an old stored value, read as `act`; the column stays for now.
 */
export type RoutineAccess = "read" | "act";
/** When a routine speaks: `when_new` (its agent judges what is news) or `always` (a report every run). */
export type RoutineReport = "always" | "when_new";

export const ROUTINE_ACCESS: readonly RoutineAccess[] = ["read", "act"];
export const ROUTINE_REPORT: readonly RoutineReport[] = ["always", "when_new"];

/** A stored or sent access level: every routine acts (ADR 0109), whatever was stored or sent. */
export const routineAccessOf = (_value?: unknown): RoutineAccess => "act";
/** A stored or sent report policy, read safely: anything but `always` is `when_new`. */
export const routineReportOf = (value: unknown): RoutineReport => (value === "always" ? "always" : "when_new");

/** A model picked for a routine (`routines.model`, ADR 0331) and the brain it was picked for: another one ignores it. */
export interface RoutineModel {
  brain: string;
  model: string;
}

/** A stored or sent routine's model, when well formed. */
export function routineModelOf(value: unknown): RoutineModel | null {
  const m = value as Partial<RoutineModel> | null | undefined;
  if (!m || typeof m !== "object" || typeof m.brain !== "string" || typeof m.model !== "string") return null;
  return m.brain && m.model ? { brain: m.brain, model: m.model } : null;
}

/**
 * The agent with the routine's model in place of its own while it thinks with the brain that model was picked for.
 * Automático picks the effort too, as in the agent's settings; a fixed model keeps the agent's.
 */
export function withRoutineModel<
  A extends { brain?: string | null; brainModel?: string | null; model: string; brainEffort?: string | null },
>(agent: A, own: RoutineModel | null | undefined): A {
  if (!own || (agent.brain || "model") !== own.brain) return agent;
  const auto = own.model === "auto" ? { brainEffort: "auto" } : {};
  return own.brain === "model" ? { ...agent, ...auto, model: own.model } : { ...agent, ...auto, brainModel: own.model };
}

/** What a routine's background run carries on its brief (`meta.routineBrief`), set by the server when it fires. */
export interface RoutineBrief {
  routineId: string;
  /** The `routine_runs` row of this firing. */
  routineRunId: string;
  name: string;
  /** Who set it up (accountable for it, never "behind" its run). Null when they were deleted. */
  creatorUserId: string | null;
  /** The routine's conversation: where `hand_off` posts (or wakes the agent) and where its approval cards go. */
  deliverTo: { channelId: string; threadId: string | null };
  /** "Um documento no Drive" (target `artifact`): its files go to the shared Drive, whatever `deliverTo` is. */
  toDrive?: boolean;
  access: RoutineAccess;
  /** As it fired: `always` on a run a person started by hand (they wait for its answer), whatever the routine's own is. */
  report: RoutineReport;
  /** How it fired: `schedule`, `manual` or `event`. */
  trigger: string;
  /**
   * Fed by calls to its own address (ADR 0106 addendum), not a connector's event: anyone holding the address writes
   * what it reads, so its run acts for nobody (`fedByWebhook`).
   */
  webhook?: true;
  /**
   * Fed by text from outside the team that isn't a plain webhook's: an email, a message to the Telegram bot, a
   * connector's event, a pull request or an error anyone could have written (`ROUTINE_EVENT_TEXT`). Its reads of other
   * people's records and the claims a server is sent see it as outside text (`fedByInbound`); its writes keep a
   * routine's bounds as before.
   */
  inbound?: true;
  /** The slot it was due at (ISO); for a manual or event run, when it was asked. */
  dueAt: string;
  /**
   * A widget's refresh (ADR 0135 §4–§5): the routine redoes this widget in place and speaks only through
   * `update_widget`, never in a conversation. `mixed`: someone else than who it runs as wrote part of what it asks, so
   * it acts for nobody (`mixedWidget`). `prompt` and `alert` (null: off): its words as it fired, which it keeps
   * following when someone else's come in meanwhile.
   */
  widget?: { widgetId: string; dashboardId: string; mixed?: true; prompt?: string; alert?: string | null };
  /**
   * The right hand's only (ADR 0137 §11): whose AI this firing thinks with, picked as it fired of the people who set
   * the work up (`rightHandWorkAi`); null: the workspace's, for nobody. Absent: nothing picked.
   */
  aiUserId?: string | null;
  /** The model its people picked for it (`routines.model`, ADR 0331), as it fired; absent: its agent's. */
  model?: RoutineModel;
  /**
   * Its people allow it a script (`routines.scripts_allowed`, ADR 0317) and it is of a kind that takes one, as it
   * fired. Absent, nothing of scripts runs in this firing, nor reads the database: the switch is read with the routine
   * that fires, never again by its run.
   */
  scripts?: true;
  /** Fingerprint of the assignment when scripts were enabled, checked again before committing their work. */
  scriptWork?: string;
}

/** The brief of a message's meta (`meta.routineBrief`), when well formed; null for any other message. */
export function routineBriefOf(meta: Record<string, unknown> | null | undefined): RoutineBrief | null {
  const b = meta?.routineBrief as Partial<RoutineBrief> | undefined;
  if (!b || typeof b !== "object") return null;
  const to = b.deliverTo as Partial<RoutineBrief["deliverTo"]> | undefined;
  if (typeof b.routineId !== "string" || typeof b.routineRunId !== "string") return null;
  if (!to || typeof to.channelId !== "string") return null;
  const model = routineModelOf(b.model);
  return {
    routineId: b.routineId,
    routineRunId: b.routineRunId,
    name: typeof b.name === "string" ? b.name : "",
    creatorUserId: typeof b.creatorUserId === "string" ? b.creatorUserId : null,
    deliverTo: { channelId: to.channelId, threadId: typeof to.threadId === "string" ? to.threadId : null },
    ...(b.toDrive === true ? { toDrive: true } : {}),
    access: routineAccessOf(b.access),
    report: routineReportOf(b.report),
    trigger: typeof b.trigger === "string" ? b.trigger : "schedule",
    ...(b.webhook === true ? { webhook: true } : {}),
    ...(b.inbound === true ? { inbound: true } : {}),
    dueAt: typeof b.dueAt === "string" ? b.dueAt : "",
    ...widgetOf(b.widget),
    ...(typeof b.aiUserId === "string" || b.aiUserId === null ? { aiUserId: b.aiUserId } : {}),
    ...(model ? { model } : {}),
    ...(b.scripts === true && typeof b.scriptWork === "string" ? { scripts: true, scriptWork: b.scriptWork } : {}),
  };
}

/** A brief's widget (ADR 0135 §4), when well formed. */
function widgetOf(raw: unknown): Pick<RoutineBrief, "widget"> {
  const w = raw as Partial<NonNullable<RoutineBrief["widget"]>> | undefined;
  if (!w || typeof w !== "object" || typeof w.widgetId !== "string" || typeof w.dashboardId !== "string") return {};
  return {
    widget: {
      widgetId: w.widgetId,
      dashboardId: w.dashboardId,
      ...(w.mixed === true ? { mixed: true as const } : {}),
      ...(typeof w.prompt === "string" ? { prompt: w.prompt } : {}),
      ...(typeof w.alert === "string" || w.alert === null ? { alert: w.alert } : {}),
    },
  };
}

export const ROUTINE_ROOM_PREFIX = "routine|";

/**
 * The routine room's key (`channels.dm_key`): an agent-only conversation of one, one per routine, never
 * a person's. A run reads only its own routine's room, never another routine's briefs or events.
 */
export const routineRoomKey = (agentId: string, routineId: string) =>
  `${ROUTINE_ROOM_PREFIX}a:${agentId}|r:${routineId}`;

/** Whether a channel's `dm_key` is a routine room (hidden from people and from agents' channel lists). */
export const isRoutineRoomKey = (dmKey: string | null | undefined) => Boolean(dmKey?.startsWith(ROUTINE_ROOM_PREFIX));

export const MAIL_ROOM_PREFIX = "mail|";

/**
 * The key of the room where an agent works on one email thread of its own address: the agent alone, like a routine's.
 */
export const mailRoomKey = (agentId: string, threadId: string) => `${MAIL_ROOM_PREFIX}a:${agentId}|t:${threadId}`;

export const isMailRoomKey = (dmKey: string | null | undefined) => Boolean(dmKey?.startsWith(MAIL_ROOM_PREFIX));

/**
 * A room only its agent's own runs work in, a routine's or an email thread's: no person opens it, no other run reads
 * it.
 */
export const isHiddenRoomKey = (dmKey: string | null | undefined) => isRoutineRoomKey(dmKey) || isMailRoomKey(dmKey);
