import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import type { NotificationActor, NotificationKind, NotificationLatest } from "./notifications";
import { requirePermission } from "./organizations";

const { organizationMembers, pushDevices } = schema;

/**
 * What reaches a person's devices as a notification (ADR 0071 §8): the phone's and the browser's pushes and the
 * desktop app's banners. Kinds come in categories the person reads, each on or off per person in each workspace
 * (`organization_members.notice_prefs`). The inbox keeps everything either way. The defaults are what pushed
 * before anyone could choose. `waitingEmail` is no device's: it is the email about approvals still waiting
 * (`queueApprovalDigests`). `agentCalls` is no notification's: whether an agent may ring them, in a call, for something
 * urgent they didn't ask to be called about (`startAgentCall`).
 */
export const NOTICE_CATEGORIES = [
  "waiting",
  "waitingEmail",
  "replies",
  "mentions",
  "agentMentions",
  "agentCalls",
  "threads",
  "tasks",
  "routines",
  "computers",
  "reactions",
] as const;
export type NoticeCategory = (typeof NOTICE_CATEGORIES)[number];

/**
 * The kinds of each category. Anything waiting on the person is `waiting`, whatever its kind, and a mention or DM an
 * agent wrote is `agentMentions`, unless a person sent it through the agent (`noticeCategoryOf`).
 */
export const NOTICE_KINDS: Record<NoticeCategory, readonly NotificationKind[]> = {
  waiting: ["approval", "agent_question", "browser_handoff", "secret_request", "join_request"],
  waitingEmail: [],
  replies: ["agent_reply", "run_failed"],
  mentions: ["mention", "dm", "call_incoming", "call_missed"],
  agentMentions: [],
  agentCalls: [],
  threads: ["thread_reply"],
  tasks: ["issue_assigned", "issue_comment", "issue_status"],
  routines: [
    "mission_stopped",
    "routine_failed",
    "routine_paused",
    "routine_stalled",
    "agent_unreached",
    "routine_waiting_plan",
    "widget_alert",
  ],
  computers: [
    "machine_connected",
    "computer_ready",
    "plan_reset_unknown",
    "device.in_use",
    "device.waiting",
    "agents_no_internet",
    "computer_disk_full",
  ],
  reactions: ["reaction"],
};

export const NOTICE_DEFAULTS: Record<NoticeCategory, boolean> = {
  waiting: true,
  waitingEmail: true,
  replies: true,
  mentions: true,
  agentMentions: true,
  agentCalls: true,
  threads: false,
  tasks: false,
  routines: true,
  computers: true,
  reactions: false,
};

export type NoticePrefs = Partial<Record<NoticeCategory, boolean>>;

const isCategory = (value: unknown): value is NoticeCategory =>
  typeof value === "string" && (NOTICE_CATEGORIES as readonly string[]).includes(value);

/** The category a notification falls in; null for kinds that never notify a device (the inbox shows them). */
export function noticeCategoryOf(
  kind: string,
  waiting: boolean,
  actors: readonly NotificationActor[] = [],
  latest?: Pick<NotificationLatest, "onBehalfOf">,
): NoticeCategory | null {
  if (waiting) return "waiting";
  if ((kind === "mention" || kind === "dm") && actors[0]?.type === "agent" && !latest?.onBehalfOf)
    return "agentMentions";
  return NOTICE_CATEGORIES.find((c) => (NOTICE_KINDS[c] as readonly string[]).includes(kind)) ?? null;
}

/** The person's choice for a category. Who turned mentions off when they held the agents' too hears neither. */
export const noticeCategoryOn = (prefs: NoticePrefs, category: NoticeCategory): boolean =>
  prefs[category] ?? (category === "agentMentions" ? prefs.mentions : undefined) ?? NOTICE_DEFAULTS[category];

/** Whether this notification reaches the person's devices, given their choices. */
export function noticeOn(
  prefs: NoticePrefs,
  row: {
    kind: string;
    waiting: boolean;
    actors?: readonly NotificationActor[];
    latest?: Pick<NotificationLatest, "onBehalfOf">;
  },
): boolean {
  const category = noticeCategoryOf(row.kind, row.waiting, row.actors, row.latest);
  return category !== null && noticeCategoryOn(prefs, category);
}

/** Only known categories with a boolean: what a row holds is never trusted as is. */
export function noticePrefsOf(raw: unknown): NoticePrefs {
  if (!raw || typeof raw !== "object") return {};
  const out: NoticePrefs = {};
  for (const [key, value] of Object.entries(raw)) if (isCategory(key) && typeof value === "boolean") out[key] = value;
  return out;
}

export async function readNoticePrefs(db: Database, orgId: string, userId: string): Promise<NoticePrefs> {
  const [row] = await db
    .select({ prefs: organizationMembers.noticePrefs })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
  return noticePrefsOf(row?.prefs);
}

export interface NoticePrefsView {
  categories: { id: NoticeCategory; on: boolean }[];
  /** The person's phones that get pushes (the phone app, any workspace): the settings say where they arrive. */
  phones: number;
}

/** The person's choices in this workspace, every category in order, and how many phones they have. */
export async function noticePrefsView(db: Database, orgId: string, userId: string): Promise<NoticePrefsView> {
  await requirePermission(db, userId, orgId, "read");
  const prefs = await readNoticePrefs(db, orgId, userId);
  const [phones] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(pushDevices)
    .where(and(eq(pushDevices.userId, userId), sql`${pushDevices.platform} <> 'web'`));
  return {
    categories: NOTICE_CATEGORIES.map((id) => ({ id, on: noticeCategoryOn(prefs, id) })),
    phones: phones?.n ?? 0,
  };
}

/** Turns one category on or off for the person in this workspace. */
export async function setNoticePref(
  db: Database,
  orgId: string,
  userId: string,
  category: NoticeCategory,
  on: boolean,
): Promise<NoticePrefsView> {
  await requirePermission(db, userId, orgId, "read");
  // People's mentions change alone: the agents' choice, never made, stays what it was.
  const kept: NoticePrefs =
    category === "mentions"
      ? { agentMentions: noticeCategoryOn(await readNoticePrefs(db, orgId, userId), "agentMentions") }
      : {};
  await db
    .update(organizationMembers)
    .set({
      noticePrefs: sql`${organizationMembers.noticePrefs} || ${JSON.stringify({ ...kept, [category]: on })}::jsonb`,
    })
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
  return noticePrefsView(db, orgId, userId);
}
