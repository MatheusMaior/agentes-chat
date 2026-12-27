import {
  isPushPhotoAddress,
  type Presence,
  PUSH_FROM_LIMITS,
  PUSH_WORKSPACE_MAX,
  type PubSub,
  PushError,
  type PushFrom,
  type PushMessage,
  type PushSender,
  pushFromOf,
  type WebPushKeys,
  type WebPushResult,
  type WebPushSender,
} from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  like,
  lte,
  ne,
  notInArray,
  or,
  schema,
  sql,
} from "@agenteschat/db";
import { approvalTitleIn, approvalWordingOn } from "./approval-wording";
import { PHONE_CALLS_SINCE, phoneJoinsCalls, phoneRingsAlone, RING_MS } from "./calls/types";
import { errorNumber } from "./errors";
import { type NoticeElsewhereEvent, publishPersonEvent } from "./events";
import { machineNameIn } from "./machine-names";
import { mediaOf } from "./media";
import { voiceOf } from "./message-preview";
import { type NoticeCategory, type NoticePrefs, noticeCategoryOf, noticeOn, readNoticePrefs } from "./notice-prefs";
import type { NotificationActor, NotificationLatest, NotificationSource } from "./notifications";
import { enqueue } from "./outbox";
import { type PushLocale, type PushTextInput, pushLocale, renderPush } from "./push-messages";
import { routinePlanWaits, routineRunsOpen } from "./routine-plan-waits";
import { accountClosed, accountInUse, readRefusal, STANDING_COLUMNS } from "./standing";
import { isPersonalWorkspace } from "./workspace-mode";

const {
  pushDevices,
  notifications,
  agents,
  users,
  approvals,
  sessions,
  connectorConnections,
  machines,
  organizationMembers,
  organizations,
} = schema;

/**
 * Push to the phone app (ADR 0035, ADR 0152, ADR 0178) and to browsers (Web Push, ADR 0071). A
 * notification that should reach the person's devices enqueues one
 * `push.send` job; the job renders the text per device language and sends
 * through the `PushSender` adapter (phones: Android straight to Firebase,
 * iPhones straight to Apple, or both through the push relay) and the
 * `WebPushSender` (browsers).
 *
 * What pushes: what the person chose in this workspace (`noticeOn`, ADR 0071 §8; by default everything in
 * "Esperando você", mentions, DMs from a person, an agent's answer to them, and missions or routines that
 * stopped or failed). Not what is read, done or snoozed by the time the job runs. Grouped notifications push
 * once per group while unread (only the event that opened the row pushes). Something not waiting on the
 * person waits `PUSH_ACTIVE_DELAY_MS` while they have the app open (ADR 0071 §5): read meanwhile, it never
 * pushes. A missed call never waits: it takes its ring's place on their devices (ADR 0298).
 */

/** Devices kept per person, phones and browsers together (the oldest are dropped when a new one registers). */
export const MAX_PUSH_DEVICES = 10;

/** How long a push that isn't waiting on the person holds while they have the app open (ADR 0071 §7). */
export const PUSH_ACTIVE_DELAY_MS = 45_000;

/**
 * A computer that goes away parks every routine run on it within moments: their `routine_stalled` pushes wait this
 * long, so the first one says how many wait (`deliverPush`) and the others stay quiet.
 */
export const ROUTINE_STALLED_GATHER_MS = 60_000;

/**
 * Routines waiting on a plan whose reset is known stay in the inbox: the push waits for the reset and this margin, and
 * goes only when the wait outlived it (a plan that answers again closes the row first).
 */
export const ROUTINE_PLAN_LATE_MS = 30 * 60_000;

type Waiting = Pick<NotificationRow, "kind" | "latest">;
const planResetOf = (row: Waiting) =>
  row.kind === "routine_waiting_plan" ? Date.parse((row.latest as NotificationLatest).resetsAt ?? "") : Number.NaN;

/** When that reset is overdue (NaN: the plan never said). */
const planLateAt = (row: Waiting) => planResetOf(row) + ROUTINE_PLAN_LATE_MS;

/** Routines wait on a plan that said when it comes back, still ahead: the inbox alone says so, on no device yet. */
export const planResetAhead = (row: Waiting, now: Date) => planResetOf(row) > now.getTime();

/** When a row's push may go: a stalled computer's after its gather window, a known plan reset's once it is overdue. */
function pushRunAt(row: NotificationRow, now: Date): Date | undefined {
  if (row.kind === "routine_stalled") return new Date(now.getTime() + ROUTINE_STALLED_GATHER_MS);
  return planLateAt(row) > now.getTime() ? new Date(planLateAt(row)) : undefined;
}

/**
 * Whether the push of routines waiting on a plan goes now. Not while its reset isn't overdue (the row may name a later
 * one since the push was queued) nor while the ones it lists are asking the plan again, or their next slot is about to:
 * it is queued once more, and their row's end drops it. With no run of theirs open it never goes.
 */
async function planPushDue(db: Database, row: NotificationRow, now: Date): Promise<boolean> {
  const listed = (row.latest as NotificationLatest).routineIds ?? [];
  const waits = (await routinePlanWaits(db, row.orgId)).filter(
    (w) => listed.includes(w.routineId) && (w.group === null || w.group === row.groupKey),
  );
  if (waits.length === 0 && !(await routineRunsOpen(db, row.orgId, listed))) return false;
  const notYet = planLateAt(row) > now.getTime();
  if (!notYet && waits.some((w) => w.group !== null)) return true;
  const at = notYet ? planLateAt(row) : now.getTime() + ROUTINE_PLAN_LATE_MS;
  await enqueue(db, {
    orgId: row.orgId,
    kind: "push.send",
    payload: { notificationId: row.id },
    dedupeKey: `push.send:${row.id}:late:${at}`,
    runAt: new Date(at),
    maxAttempts: 4,
  });
  return false;
}

/** How long a browser's push service keeps a push while the browser is away. */
export const WEB_PUSH_TTL_SECONDS = 86_400;
/**
 * A call that rings is pushed to phones again this often until it is answered or over: one push rings only once. Not to
 * one that keeps ringing by itself (`phoneRingsAlone`).
 */
export const RING_AGAIN_MS = 5000;

/**
 * Phone platforms: Android with its FCM token, iOS with its APNs device token. Browsers register as `web` with
 * their subscription instead.
 */
export const PUSH_PLATFORMS = ["ios", "android"] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

/**
 * A device as `POST /push/devices` registers it: a phone's token, or a browser's Web Push subscription
 * with the session that turned it on (`sessionId`: it hears pushes only while that session lasts).
 */
/**
 * `sharedWith`: the other accounts signed in on the same device, by id (ADR 0183): their registrations of this token
 * stay beside this one. Anyone else's goes (the device changed hands).
 *
 * `elsewhere`: a phone also signed in to another server (ADR 0154), which this one can't know by itself.
 */
export type PushDeviceInput =
  | {
      token: string;
      platform: PushPlatform;
      locale: string;
      /** An iPhone's app (its bundle id, the APNs topic, ADR 0178). Absent: pushed as the sender's first app. */
      appId?: string | null;
      /** An iPhone development build: its token is the APNs sandbox's. */
      sandbox?: boolean;
      /** The app's version, from its `X-Agentes-App-Version` header. */
      appVersion?: string | null;
      sharedWith?: readonly string[];
      elsewhere?: boolean;
    }
  | {
      platform: "web";
      endpoint: string;
      keys: WebPushKeys;
      locale: string;
      sessionId: string;
      sharedWith?: readonly string[];
    };

/**
 * An FCM registration token as the Android app gets it (ADR 0152) and an APNs device token as the iPhone app
 * does (ADR 0178), with an iPhone app's id and a notification category's: the shapes the push relay also checks.
 */
export {
  APNS_APP_ID_MAX,
  APNS_CATEGORY,
  APNS_PUSH_TOKEN,
  apnsAppIdValid,
  FCM_PUSH_TOKEN,
} from "@agenteschat/adapters";

type NotificationRow = typeof notifications.$inferSelect;

/** Whether a notification should be on the person's devices (now), given their choices in its workspace. */
export function pushWorthy(
  row: Pick<NotificationRow, "kind" | "waiting" | "actors" | "latest" | "readAt" | "doneAt" | "snoozedUntil">,
  now: Date,
  prefs: NoticePrefs = {},
): boolean {
  if (!noticeOn(prefs, row)) return false;
  if (row.readAt || row.doneAt) return false;
  return !(row.snoozedUntil && row.snoozedUntil.getTime() > now.getTime());
}

/**
 * A row the person wants on their devices now (their choices, read by the caller when it has them) enqueues
 * `push.send` once per `dedupeKey`, when they have a phone or a browser registered or are in another workspace too:
 * `notify` for a group's first event, and a reminder or a snooze's wake under keys of their own.
 */
export async function enqueuePush(
  db: Database,
  row: NotificationRow,
  now = new Date(),
  prefs?: NoticePrefs,
  dedupeKey = `push.send:${row.id}`,
): Promise<boolean> {
  if (!pushWorthy(row, now, prefs ?? (await readNoticePrefs(db, row.orgId, row.userId)))) return false;
  const [device] = await db
    .select({ id: pushDevices.id })
    .from(pushDevices)
    .where(eq(pushDevices.userId, row.userId))
    .limit(1);
  // With no device, the apps they have open in another workspace still tell it (`deliverPush`), a ring by its own event.
  if (!device && (row.kind === "call_incoming" || !(await inAnotherWorkspace(db, row.orgId, row.userId)))) return false;
  const ring = row.kind === "call_missed" ? await ringMissed(db, row) : undefined;
  await enqueue(db, {
    orgId: row.orgId,
    kind: "push.send",
    payload: { notificationId: row.id, line: ring?.id, at: row.updatedAt.toISOString() },
    dedupeKey,
    runAt: pushRunAt(row, now),
    maxAttempts: 4,
  });
  return true;
}

/** The ring this missed call was written for: the person's latest of that call. */
async function ringMissed(db: Database, row: NotificationRow) {
  const [ring] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.orgId, row.orgId),
        eq(notifications.userId, row.userId),
        eq(notifications.kind, "call_incoming"),
        like(notifications.groupKey, `call:${(row.source as NotificationSource).callId}:%`),
        lte(notifications.createdAt, row.updatedAt),
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(1);
  return ring;
}

/** The phones that ring by themselves hear that this ring (`call_incoming`'s id) is over. False: the person has none. */
export async function enqueueRingOver(db: Database, orgId: string, userId: string, ringId: string): Promise<boolean> {
  if (!(await listPushDevices(db, userId)).some(phoneRingsAlone)) return false;
  await enqueue(db, {
    orgId,
    kind: "push.send",
    payload: { notificationId: ringId, over: true },
    dedupeKey: `push.send:${ringId}:over`,
    maxAttempts: 4,
  });
  return true;
}

// ── Devices ───────────────────────────────────────────────────────────────────

/** A subscription's keys without the base64 padding some browsers add (2 at most: a bound keeps the match linear). */
const unpadded = (keys: WebPushKeys): WebPushKeys => ({
  p256dh: keys.p256dh.replace(/={1,2}$/, ""),
  auth: keys.auth.replace(/={1,2}$/, ""),
});

/** Accounts that may share one device's token (a browser keeps five signed in, a phone a few per server). */
const MAX_SHARED_ACCOUNTS = 8;

/**
 * Registers (or refreshes) a phone or a browser for a person. A token (a
 * browser's endpoint) already registered by someone else moves to this person
 * (the device changed hands), unless they are signed in on the same device too
 * (`sharedWith`, ADR 0183): then each account hears its own pushes there.
 * Keeps the newest `MAX_PUSH_DEVICES` per person.
 *
 * A browser belongs to the session that turned it on (ADR 0071): signing out,
 * signing out everywhere, or the session running out stops its pushes, which
 * matters on a computer people share. False when that session is no longer
 * the person's (ended meanwhile): nothing is registered.
 */
export async function registerPushDevice(
  db: Database,
  userId: string,
  input: PushDeviceInput,
  now = new Date(),
): Promise<boolean> {
  if (await accountClosed(db, userId)) return false;
  if (input.platform === "web") {
    const [live] = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.id, input.sessionId), eq(sessions.userId, userId), gt(sessions.expiresAt, now)));
    if (!live) return false;
  }
  const device =
    input.platform === "web"
      ? {
          token: input.endpoint,
          platform: "web" as const,
          webKeys: unpadded(input.keys),
          sessionId: input.sessionId,
          locale: input.locale,
          appId: null,
          apnsSandbox: false,
          appVersion: null,
        }
      : {
          token: input.token,
          platform: input.platform,
          webKeys: null,
          sessionId: null,
          locale: input.locale,
          appId: input.platform === "ios" ? (input.appId ?? null) : null,
          apnsSandbox: input.platform === "ios" && input.sandbox === true,
          appVersion: input.appVersion ?? null,
        };
  const shared = (input.sharedWith ?? []).filter((id) => id !== userId).slice(0, MAX_SHARED_ACCOUNTS);
  const stays = [userId, ...shared];
  const elsewhere = shared.length > 0 || (input.platform !== "web" && input.elsewhere === true);
  const seen = {
    platform: device.platform,
    webKeys: device.webKeys,
    sessionId: device.sessionId,
    locale: device.locale,
    appId: device.appId,
    apnsSandbox: device.apnsSandbox,
    appVersion: device.appVersion,
    elsewhere,
    lastSeenAt: now,
  };
  await db.transaction(async (tx) => {
    // The device changed hands: whoever isn't signed in on it any more stops hearing it.
    await tx.delete(pushDevices).where(and(eq(pushDevices.token, device.token), notInArray(pushDevices.userId, stays)));
    const mine = await tx
      .update(pushDevices)
      .set(seen)
      .where(and(eq(pushDevices.userId, userId), eq(pushDevices.token, device.token)))
      .returning({ id: pushDevices.id });
    if (mine.length > 0) return;
    const made = await tx
      .insert(pushDevices)
      .values({ userId, ...device, elsewhere, lastSeenAt: now })
      .onConflictDoNothing()
      .returning({ id: pushDevices.id });
    if (made.length > 0) return;
    // A database where a token is still one person's (its own unique constraint, until the migration that makes
    // it one row per account): the token moves to whoever registered last, as it always did.
    await tx.delete(pushDevices).where(eq(pushDevices.token, device.token));
    await tx.insert(pushDevices).values({ userId, ...device, elsewhere, lastSeenAt: now });
  });
  const devices = await db
    .select({ id: pushDevices.id })
    .from(pushDevices)
    .where(eq(pushDevices.userId, userId))
    .orderBy(asc(pushDevices.lastSeenAt));
  const extra = devices.slice(0, Math.max(0, devices.length - MAX_PUSH_DEVICES)).map((d) => d.id);
  if (extra.length > 0) await db.delete(pushDevices).where(inArray(pushDevices.id, extra));
  return true;
}

/** Forgets one of the person's devices (sign-out, notifications turned off). Other people's tokens are untouched. */
export async function unregisterPushDevice(db: Database, userId: string, token: string): Promise<boolean> {
  const rows = await db
    .delete(pushDevices)
    .where(and(eq(pushDevices.userId, userId), eq(pushDevices.token, token)))
    .returning({ id: pushDevices.id });
  return rows.length > 0;
}

/**
 * A phone app that joins calls asked something: the person's phones still registered as too old to join count as the
 * first version that does, so their calls ring there. The app registers again at most once a day, so its row may still
 * name the build it was updated from. Which phone asked isn't known, so none takes the asking app's own version: another
 * phone of theirs would be sent what only that version understands (`phoneRingsAlone`). One that really is too old rings
 * too until it registers again.
 */
export async function notePhoneJoinsCalls(db: Database, userId: string) {
  const phones = await db
    .select({ id: pushDevices.id, appVersion: pushDevices.appVersion })
    .from(pushDevices)
    .where(and(eq(pushDevices.userId, userId), ne(pushDevices.platform, "web")));
  const behind = phones.filter((d) => !phoneJoinsCalls(d.appVersion)).map((d) => d.id);
  if (behind.length > 0)
    await db.update(pushDevices).set({ appVersion: PHONE_CALLS_SINCE }).where(inArray(pushDevices.id, behind));
}

export async function listPushDevices(db: Database, userId: string) {
  return db.select().from(pushDevices).where(eq(pushDevices.userId, userId)).orderBy(asc(pushDevices.createdAt));
}

/**
 * Where a person's pushes go: every phone, and each browser whose session is still on. `ended`: browsers
 * whose session is over (signed out elsewhere, run out), to forget; a sign-in again subscribes them anew.
 */
export async function pushTargets(db: Database, userId: string, now: Date) {
  const rows = await db
    .select({ device: pushDevices, sessionEndsAt: sessions.expiresAt, userLocale: users.locale })
    .from(pushDevices)
    .leftJoin(sessions, eq(sessions.id, pushDevices.sessionId))
    .innerJoin(users, eq(users.id, pushDevices.userId))
    .where(eq(pushDevices.userId, userId))
    .orderBy(asc(pushDevices.createdAt));
  // The person's language (ADR 0122), else the one the device registered: a change in the app reaches every push.
  const phones = rows
    .filter((r) => r.device.platform !== "web")
    .map((r) => ({ ...r.device, locale: r.userLocale ?? r.device.locale }));
  const web = rows.filter((r) => r.device.platform === "web");
  const on = (r: (typeof web)[number]) => r.sessionEndsAt !== null && r.sessionEndsAt.getTime() > now.getTime();
  return {
    phones,
    browsers: web
      .filter((r) => on(r) && r.device.webKeys)
      .map((r) => ({ ...r.device, locale: r.userLocale ?? r.device.locale })),
    ended: web.filter((r) => !on(r)).map((r) => r.device.token),
  };
}

// ── Delivery (job `push.send`) ────────────────────────────────────────────────

export interface PushDeps {
  db: Database;
  /** Phones (Android through FCM, iPhones through APNs: `createPhonePushSender`); absent = no phone push. */
  push?: PushSender | null;
  /** Browsers (Web Push, ADR 0071); absent = no browser push. */
  webPush?: WebPushSender | null;
  /** Tells the person's open apps too, whichever workspace they show (`notice.elsewhere`); absent = devices only. */
  pubsub?: PubSub;
  /** Who has the app open: a push not waiting on them holds `PUSH_ACTIVE_DELAY_MS` (ADR 0071 §7). */
  presence?: Pick<Presence, "online"> | null;
  /**
   * This server's address (the origin of `PUBLIC_URL`), sent with every phone push as `server`: a phone signed in to
   * several servers opens the workspace on the one the push came from (ADR 0154).
   */
  server?: string | null;
  now?: () => Date;
}

export interface PushDelivery {
  /** Devices that took it. */
  sent: number;
  /** Devices deleted because their push service said they are gone. */
  removed: number;
  /** Devices that didn't take it, for another reason. */
  failed: number;
  /** Held because the person has the app open: a later `push.send` decides. */
  held?: boolean;
}

/** Categories whose pushes come quietly (`pushIsQuiet`). */
const QUIET_CATEGORIES: ReadonlySet<NoticeCategory> = new Set(["routines", "tasks", "reactions"]);
/** Kinds of a loud category that come quietly too: a plan whose reset isn't known asks nothing of the person. */
const QUIET_KINDS: ReadonlySet<string> = new Set(["plan_reset_unknown"]);

/**
 * Whether a push comes quietly (ADR 0071, addendum of 2026-12-07): news of background work and of the team that asks
 * nothing of the person (routines and missions, tasks, reactions, a plan whose reset isn't known) goes to the phone's
 * notification list with no sound or banner and the screen left dark. What waits on them, what was said to them, the
 * answer or failure of what they asked, a computer joining the workspace and a device in use still ring.
 */
export function pushIsQuiet(kind: string, waiting: boolean): boolean {
  if (waiting) return false;
  if (QUIET_KINDS.has(kind)) return true;
  const category = noticeCategoryOf(kind, waiting);
  return category !== null && QUIET_CATEGORIES.has(category);
}

/**
 * How a push groups on an iPhone (ADR 0071, addendum of 2026-12-07): `thread`, its conversation (a thread, else a
 * channel or DM, else its kind), so one conversation's pushes stack together; `collapseId`, what a later push replaces.
 * An agent's answers replace each other per conversation, so the list holds its latest answer there, not each one, and
 * a missed call its ring (`line`, that ring's id); any other notification replaces only its own earlier push (a
 * reminder, a snooze's wake). Never one key for a whole call: released apps open each key once while they run, so
 * Answer on a second ring of the call would do nothing.
 */
export function pushGrouping(
  row: Pick<NotificationRow, "id" | "kind">,
  source: Pick<NotificationSource, "channelId" | "threadId">,
  line?: string,
): { thread: string; collapseId: string } {
  const conversation = source.threadId ?? source.channelId;
  const place = source.threadId ? `t:${source.threadId}` : source.channelId ? `c:${source.channelId}` : null;
  const reply = row.kind === "agent_reply" && conversation ? `reply:${conversation}` : null;
  return { thread: place ?? `k:${row.kind}`, collapseId: line ?? reply ?? row.id };
}

/**
 * Same rule as the web's approval card: production, irreversible or external actions are high risk. Read in the
 * tool's own name, without its connection's `prefix`: MillionSend's `create_broadcast` sends nothing.
 */
export function approvalIsHighRisk(approval: { tool: string; scope: string; prefix?: string | null }): boolean {
  const { prefix } = approval;
  const own = prefix && approval.tool.startsWith(`${prefix}_`) ? approval.tool.slice(prefix.length + 1) : approval.tool;
  const text = `${own} ${approval.scope}`.toLowerCase();
  if (text.includes("merge")) return false;
  if (text.includes("rollback")) return true;
  if (text.includes("deploy") || text.includes("workflow") || text.includes("actions.run")) return true;
  if (/delete|remove|destroy|drop|purge/.test(text)) return true;
  // Nor the app's own message to a person of the workspace: it leaves nothing.
  return /send|email|mail\b|sms/.test(text) && !text.includes("post_message") && !text.startsWith("send_dm ");
}

/** Who did it: their name, and a person's photo as it is stored (an app path, or a sign-in provider's address). */
async function actorOf(
  db: Database,
  orgId: string,
  actor: NotificationActor | undefined,
): Promise<{ name: string | null; image: string | null }> {
  if (!actor) return { name: null, image: null };
  if (actor.type === "agent") {
    const [a] = await db
      .select({ name: agents.name })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.id, actor.id)));
    return { name: a?.name ?? null, image: null };
  }
  const [u] = await db.select({ name: users.name, image: users.image }).from(users).where(eq(users.id, actor.id));
  return { name: u?.name ?? null, image: u?.image ?? null };
}

/** Chat notifications, whose text is what the message said. */
const SAID_KINDS = new Set(["dm", "mention", "agent_reply", "thread_reply"]);

/**
 * Chat notifications whose title only says who spoke ("Ana", "Ana replied"): their message, with their face and name,
 * says it all. A mention keeps "Mentioned you" over its message, as its title did.
 */
const SPOKEN_KINDS = new Set(["dm", "agent_reply", "thread_reply"]);

/** A name no title carries, to find where a title puts the actor's (`pushFrom`). */
const NAME_MARK = "";

/**
 * Who a phone's push is from (ADR 0071, addendum of 2026-12-10): the agent or person its title names, so the phone
 * shows their face in place of the app's icon and their name as its title. Null when the title names nobody (a
 * routine, a computer, a summary of what waits), or without a name.
 *
 * `line` keeps what the title said besides the name, which the phone shows over the text: the rest of the title when
 * it starts with the name ("Ana precisa da sua aprovação" → "Precisa da sua aprovação"), else the whole title (a
 * language that puts the name elsewhere). None for a message or a reply (it speaks for itself) or a title that is only
 * the name. `photo`: a person's photo at an outside address, for a phone that saved no face for them.
 */
export function pushFrom(
  locale: PushLocale,
  text: PushTextInput,
  actor: NotificationActor | undefined,
  image: string | null = null,
): PushFrom | null {
  const name = text.actorName?.trim();
  if (!actor || !name || (text.still ?? 0) >= 1) return null;
  const marked = renderPush(locale, { ...text, actorName: NAME_MARK }).title;
  if (!marked.includes(NAME_MARK)) return null;
  const line = SPOKEN_KINDS.has(text.kind) || marked === NAME_MARK ? null : lineOf(locale, marked, text);
  const photo = actor.type === "user" ? outsidePhoto(image) : null;
  // As the senders and the relay check it: what they would refuse never leaves.
  return pushFromOf({
    id: actor.id,
    kind: actor.type === "agent" ? "agent" : "person",
    name: cut(name, PUSH_FROM_LIMITS.name),
    ...(line ? { line: cut(line, PUSH_FROM_LIMITS.line) } : {}),
    ...(photo ? { photo } : {}),
  });
}

const withFrom = (from: PushFrom | null) => (from ? { from } : {});

/** Whether the person is in a workspace of this server besides this one. */
async function inAnotherWorkspace(db: Database, orgId: string, userId: string): Promise<boolean> {
  const [other] = await db
    .select({ orgId: organizationMembers.orgId })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.userId, userId), ne(organizationMembers.orgId, orgId)))
    .limit(1);
  return other !== undefined;
}

/**
 * The workspace a push names (ADR 0071, addendum of 2026-12-23) and whether the person is in another one on this
 * server: with only one, its name would say nothing on each notification, unless the device is signed in to another
 * account or server too (`push_devices.elsewhere`). Null when the person can't read it now: they are no longer in it, it
 * is suspended, or their account is blocked or closed.
 */
async function workspaceOf(db: Database, orgId: string, userId: string) {
  const [org] = await db
    .select({ name: organizations.name, standing: STANDING_COLUMNS, locale: users.locale })
    .from(organizationMembers)
    .innerJoin(organizations, eq(organizations.id, organizationMembers.orgId))
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId), accountInUse));
  if (!org || readRefusal(org.standing)) return null;
  const name = org.name.replace(/\s+/g, " ").trim();
  return {
    name: name ? cut(name, PUSH_WORKSPACE_MAX) : null,
    several: await inAnotherWorkspace(db, orgId, userId),
    locale: org.locale,
  };
}

/**
 * Languages whose title goes on from the name with a particle bound to it (Japanese "が…", Korean "님이…"): what
 * follows the name can't stand alone, so the line is the whole title.
 */
const BOUND_NAME_LOCALES: ReadonlySet<PushLocale> = new Set<PushLocale>(["ja", "ko"]);

/** What a title said besides the actor's name (`marked` has `NAME_MARK` in its place). */
function lineOf(locale: PushLocale, marked: string, text: PushTextInput): string | null {
  const lead = `${NAME_MARK} `;
  if (!marked.startsWith(lead) || BOUND_NAME_LOCALES.has(locale)) return renderPush(locale, text).title || null;
  const [first = "", ...rest] = Array.from(marked.slice(lead.length).trim());
  return first ? `${first.toLocaleUpperCase(locale)}${rest.join("")}` : null;
}

/** A person's photo a phone can fetch with no session: a sign-in provider's https address (an upload is an app path). */
function outsidePhoto(image: string | null): string | null {
  const value = image?.trim();
  if (!value || !isPushPhotoAddress(value)) return null;
  return value;
}

/** `s` within `max` UTF-16 units (as the limits count), never cutting a character in half, an ellipsis at the cut. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = "";
  for (const char of s) {
    if (out.length + char.length > max - 1) break;
    out += char;
  }
  return `${out.trimEnd()}…`;
}

/**
 * A chat message that was only a GIF or a sticker (ADR 0091): which, so the push says so instead of an empty line.
 * `latest.media` when the notification carries it, else the message's own.
 */
async function sentMediaOf(
  db: Database,
  orgId: string,
  kind: string,
  source: NotificationSource,
  latest: NotificationLatest,
): Promise<"gif" | "sticker" | "voice" | null> {
  if (!SAID_KINDS.has(kind) || latest.text?.trim()) return null;
  const carried = "media" in latest ? latest.media : undefined;
  if (carried === "gif" || carried === "sticker" || carried === "voice") return carried;
  if (!source.messageId) return null;
  const [message] = await db
    .select({ meta: schema.messages.meta })
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, orgId), eq(schema.messages.id, source.messageId)));
  return voiceOf(message?.meta) ? "voice" : (mediaOf(message?.meta)?.kind ?? null);
}

/**
 * The ids a push carries so a tap opens the exact place without asking the server (ADR 0035 §4): the phone maps
 * them to its screen (`apps/mobile/src/lib/push-payload.ts`), the web to its page (`apps/web/src/lib/push-open.ts`).
 * Ids only, as strings: never a label or a snippet, which the visible text already carries.
 */
export const PUSH_PLACE_KEYS = [
  "channelId",
  "threadId",
  "messageId",
  "dmId",
  "approvalId",
  "missionId",
  "handoffId",
  "routineId",
  "agentId",
  "machineId",
  "topicId",
  "issueNumber",
  // A widget or a board (ADR 0135): the apps open the widget, else the board.
  "dashboardId",
  "widgetId",
  // A device and a request about it (bring your own devices): the apps open its page or the request.
  "phoneId",
  "requestId",
  // A call (ADR 0298): the phone opens its conversation and its ring.
  "callId",
] as const;

/** The in-app page a browser notification opens: the inbox, which opens the notification itself. */
export function pushPagePath(orgId: string): string {
  return `/org/${orgId}/notifications`;
}

/** Whether the person has the app open in the notification's organization (a realtime connection). */
async function isLooking(presence: PushDeps["presence"], orgId: string, userId: string): Promise<boolean> {
  if (!presence) return false;
  try {
    return (await presence.online(orgId)).includes(userId);
  } catch {
    return false;
  }
}

/**
 * What a push quotes of the latest message: never a body the server wrote (English: only the apps word it, by its code,
 * so the push says to open it), and of a reply a restart or its computer cut, only what the agent itself wrote.
 */
export function pushQuote(latest: Pick<NotificationLatest, "text" | "meta">): string | null {
  if (latest.meta?.bodyCode) return null;
  const cut = latest.meta?.brainInterrupted ?? latest.meta?.interrupted;
  return cut ? cut.text || null : (latest.text ?? null);
}

/**
 * The push's own words for a message with none of the agent's to quote (`pushQuote` null): a reply its computer or a
 * restart cut before it wrote anything, or a long work moved to the background on its own.
 */
export function pushStandIn(latest: Pick<NotificationLatest, "text" | "meta">): PushTextInput["standIn"] {
  if (latest.meta?.bodyCode === "work_auto_moved") return "moved";
  const cut = latest.meta?.brainInterrupted ?? latest.meta?.interrupted;
  return cut && !cut.text ? "cut" : null;
}

/**
 * The person's routines waiting for one computer, open now: one push speaks for them all, the oldest's (`quiet` for
 * the others), with how many and the computer as `machineNameIn` reads it. Only notices that went up within a gather
 * window of this one count: a notice stays open until its routine's next good run, so an older one (a run that
 * failed, a weekly routine) must not silence a later outage.
 */
async function stalledRoutines(db: Database, row: NotificationRow) {
  const machineId = (row.source as NotificationSource).machineId;
  if (!machineId) return null;
  const open = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.orgId, row.orgId),
        eq(notifications.userId, row.userId),
        eq(notifications.kind, "routine_stalled"),
        isNull(notifications.doneAt),
        gte(notifications.createdAt, new Date(row.createdAt.getTime() - ROUTINE_STALLED_GATHER_MS)),
        sql`${notifications.source}->>'machineId' = ${machineId}`,
        // Away and unable to run an AI are two pushes: each says its own cause.
        sql`coalesce(${notifications.latest}->>'reason', '') = ${(row.latest as NotificationLatest).reason ?? ""}`,
      ),
    )
    .orderBy(asc(notifications.createdAt), asc(notifications.id));
  const [machine] = await db
    .select({ kind: machines.kind, name: machines.name, orgName: organizations.name })
    .from(machines)
    .innerJoin(organizations, eq(organizations.id, machines.orgId))
    .where(and(eq(machines.id, machineId), eq(machines.orgId, row.orgId)));
  return {
    quiet: open.length > 0 && open[0]?.id !== row.id,
    count: open.length,
    machine: machine ?? null,
  };
}

/**
 * This ring was missed while its push was on its way to `phones`: it may land after the missed call and take its place,
 * so they get that one again, behind it.
 */
async function missedBehind(db: Database, ring: NotificationRow, phones: { id: string }[], nth: number) {
  const [missed] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.orgId, ring.orgId),
        eq(notifications.userId, ring.userId),
        eq(notifications.groupKey, `call_missed:${(ring.source as NotificationSource).callId}`),
        gte(notifications.updatedAt, ring.createdAt),
      ),
    )
    .limit(1);
  if (!missed) return;
  await enqueue(db, {
    orgId: ring.orgId,
    kind: "push.send",
    payload: { notificationId: missed.id, line: ring.id, only: phones.map((d) => d.id) },
    dedupeKey: `push.send:${missed.id}:behind:${ring.id}:${nth}`,
    maxAttempts: 4,
  });
}

/** What a push says, the same for every device: `renderPush` puts it in each one's language. */
async function pushWords(db: Database, row: NotificationRow, stalled: Awaited<ReturnType<typeof stalledRoutines>>) {
  const source = row.source as NotificationSource;
  const latest = row.latest as NotificationLatest;
  const actor = row.actors[0];
  const { name, image } = await actorOf(db, row.orgId, actor);
  let highRisk = false;
  if (row.kind === "approval" && source.approvalId) {
    const [approval] = await db
      .select({
        tool: approvals.tool,
        scope: approvals.scope,
        toolPrefix: connectorConnections.toolPrefix,
        connector: connectorConnections.connector,
      })
      .from(approvals)
      .leftJoin(connectorConnections, eq(connectorConnections.id, approvals.connectionId))
      .where(and(eq(approvals.orgId, row.orgId), eq(approvals.id, source.approvalId)));
    // A server connected by address with no stored prefix keeps its whole name: it errs towards high risk.
    const prefix = approval?.toolPrefix ?? (approval?.connector?.startsWith("custom") ? null : approval?.connector);
    highRisk = approval ? approvalIsHighRisk({ ...approval, prefix }) : true;
  }
  // What is asked, in each device's language. Not for a title the notification keeps none of (a confidential thread).
  // `approvals.ts` imports this file's callers: imported here at load, modules on that loop run before their imports.
  const asked =
    row.kind === "approval" && source.approvalId && latest.title && approvalWordingOn()
      ? await (await import("./approvals")).getApproval(db, row.userId, row.orgId, source.approvalId).catch(() => null)
      : null;
  const personal = await isPersonalWorkspace(db, row.orgId);
  const computer = stalled?.machine;
  const text: PushTextInput = {
    kind: row.kind,
    waiting: row.waiting,
    actorName: name,
    actorType: actor?.type ?? null,
    label: source.label,
    title: latest.title,
    text: pushQuote(latest),
    onBehalfOf: latest.onBehalfOf ?? null,
    standIn: pushStandIn(latest),
    // The English of a body the server wrote: an English device reads it as the apps would.
    serverText: latest.meta?.bodyCode ? (latest.text ?? null) : null,
    media: await sentMediaOf(db, row.orgId, row.kind, source, latest),
    suggestedBy: latest.suggestedBy ?? null,
    highRisk,
    titleIn: asked ? (locale) => approvalTitleIn(locale, asked) : null,
    routine: latest.origin?.kind === "routine" ? latest.origin.routineName : null,
    screen: source.screen ?? null,
    reminder: latest.reminder === true,
    still: latest.still ?? null,
    status: latest.statusTo ?? null,
    percent: latest.percent ?? null,
    reason: typeof latest.reason === "string" ? latest.reason : null,
    // Read once for every device: only the words change (ADR 0159), never who is told or when.
    personal,
    routines: stalled?.count ?? (row.kind === "routine_waiting_plan" ? row.count : null),
    overdue: Boolean(latest.resetsAt),
    computerIn: computer ? (locale) => machineNameIn(computer, computer.orgName, locale, personal) : null,
  };
  return { text, actor, image };
}

/**
 * Sends the push of one notification to every device of its person, unless
 * it was read, done or snoozed meanwhile: phones through `push` (one call),
 * browsers whose session is still on through `webPush` (one per subscription).
 * Devices their push service reports as gone are deleted, and so are browsers
 * whose session ended.
 *
 * Not waiting on the person and they have the app open: the first run holds
 * it, enqueueing itself once more `PUSH_ACTIVE_DELAY_MS` later (`held`).
 *
 * Throws (so the outbox tries again) only when no device took it and every
 * failure can be retried, so a retry never pushes a device twice; a failed
 * phone request that can't be retried, with nothing sent, also throws (the
 * job fails, as before browsers).
 *
 * Someone in more than one workspace also hears it in the apps they have open, once (`notice.elsewhere`): the one that
 * shows another workspace says it. Nothing goes anywhere once the person can't read the workspace (`workspaceOf`).
 *
 * A call that rings goes to the phones again every `RING_AGAIN_MS` (`ring`: which time this is), each push replacing
 * the last one there, until its row is done (answered, declined, missed or ended anywhere) or the ring is over. A
 * browser hears it once: its own ring goes on by itself. A repeat never throws, since the next one is its retry.
 * A phone that rings by itself (`phoneRingsAlone`) gets one push, with the ring's `endsAt` in its data, and
 * `deliverRingOver` when it stops: with no repeat to make up for it, one its sender may take later is tried again alone
 * (`only`, devices' ids).
 *
 * A missed call takes the place of the ring it was written for (`line`, that ring's id), never of a newer one.
 *
 * `at`: the row's time when this was queued, which names the notice: a reply merged in before a retry changes the row's.
 */
export async function deliverPush(
  deps: PushDeps,
  notificationId: string,
  options: { held?: boolean; ring?: number; only?: string[]; line?: string; at?: string } = {},
): Promise<PushDelivery> {
  const none: PushDelivery = { sent: 0, removed: 0, failed: 0 };
  if (!deps.push && !deps.webPush && !deps.pubsub) return none;
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const [row] = await db.select().from(notifications).where(eq(notifications.id, notificationId));
  if (!row || !pushWorthy(row, now, await readNoticePrefs(db, row.orgId, row.userId))) return none;
  const ringEnds = row.kind === "call_incoming" ? row.createdAt.getTime() + RING_MS : null;
  if (ringEnds !== null && now.getTime() >= ringEnds) return none;
  // A device that was away through the ring never hears of it as one: the missed call has a notice of its own.
  const ringLeft = ringEnds === null ? null : Math.ceil((ringEnds - now.getTime()) / 1000);
  const stalled = row.kind === "routine_stalled" ? await stalledRoutines(db, row) : null;
  if (stalled?.quiet) return none;
  if (row.kind === "routine_waiting_plan" && !(await planPushDue(db, row, now))) return none;
  const workspace = await workspaceOf(db, row.orgId, row.userId);
  if (!workspace) return none;
  const targets = await pushTargets(db, row.userId, now);
  // A browser whose session is over hears nothing more (ADR 0071); signing in there again subscribes it anew.
  if (targets.ended.length > 0) {
    await db
      .delete(pushDevices)
      .where(and(eq(pushDevices.userId, row.userId), inArray(pushDevices.token, targets.ended)));
  }
  // Before the devices: held for them, it is news now to an app with another workspace open. A ring has `call.ring`.
  const first = !options.held && !options.ring && !options.only && ringEnds === null;
  const words = first && deps.pubsub && workspace.several ? await pushWords(db, row, stalled) : null;
  if (words) {
    const devices = [...targets.phones, ...targets.browsers].map((d) => d.locale);
    const { phoneId } = row.source as NotificationSource;
    await publishPersonEvent(deps.pubsub, row.userId, {
      type: "notice.elsewhere",
      orgId: row.orgId,
      orgName: workspace.name ?? "",
      notificationId: row.id,
      at: options.at ?? row.updatedAt.toISOString(),
      kind: row.kind,
      waiting: row.waiting,
      ...renderPush(pushLocale(workspace.locale, ...devices), words.text),
      ...(phoneId ? { phoneId } : {}),
    } satisfies NoticeElsewhereEvent);
  }

  // A ring on a phone too old to join the call would open a call it can't answer: its other devices ring instead.
  const phones = deps.push
    ? targets.phones.filter((d) => {
        if (options.only) return options.only.includes(d.id);
        return ringEnds === null || (phoneJoinsCalls(d.appVersion) && !(options.ring && phoneRingsAlone(d)));
      })
    : [];
  const browsers = deps.webPush && !options.ring && !options.only ? targets.browsers : [];
  if (phones.length === 0 && browsers.length === 0) return none;

  // A missed call is as urgent as what waits on them: until it comes, their devices say someone is calling.
  const urgent = row.waiting || row.kind === "call_missed";
  if (!options.held && !urgent && (await isLooking(deps.presence, row.orgId, row.userId))) {
    await enqueue(db, {
      orgId: row.orgId,
      kind: "push.send",
      payload: { notificationId: row.id, held: true },
      dedupeKey: `push.send:${row.id}:held`,
      runAt: new Date(now.getTime() + PUSH_ACTIVE_DELAY_MS),
      maxAttempts: 4,
    });
    return { ...none, held: true };
  }

  // Before this one is sent: a push that fails doesn't end the ringing.
  const againInTime = ringEnds !== null && now.getTime() + RING_AGAIN_MS < ringEnds;
  if (againInTime && phones.some((d) => !phoneRingsAlone(d))) {
    const next = (options.ring ?? 0) + 1;
    await enqueue(db, {
      orgId: row.orgId,
      kind: "push.send",
      payload: { notificationId: row.id, ring: next },
      dedupeKey: `push.send:${row.id}:ring:${next}`,
      runAt: new Date(now.getTime() + RING_AGAIN_MS),
      maxAttempts: 1,
    });
  }

  const source = row.source as NotificationSource;
  const { text, actor, image } = words ?? (await pushWords(db, row, stalled));
  const data: Record<string, unknown> = { orgId: row.orgId, kind: row.kind, notificationId: row.id };
  if (deps.server) data.server = deps.server;
  // Whose it is: a phone or browser signed in to this server with several accounts opens it as theirs (ADR 0183).
  data.user = row.userId;
  for (const key of PUSH_PLACE_KEYS) {
    if (source[key] != null && source[key] !== "") data[key] = String(source[key]);
  }
  const workspaceOn = (d: { elsewhere: boolean }) =>
    workspace.name && (workspace.several || d.elsewhere) ? { workspace: workspace.name } : {};

  let sent = 0;
  const gone: string[] = [];
  const failures: { retryable: boolean; error: string; status?: number | null }[] = [];
  // The phone request failed, or a phone refused its push for good (FCM's 400 for a malformed message): with
  // nothing delivered, the job fails, so it is listed.
  let phoneFailed = false;
  /** The phones' tokens whose sender may take the push later. */
  const later = new Set<string>();

  if (deps.push && phones.length > 0) {
    // How it presents and groups on an iPhone; Android takes neither.
    const quiet = pushIsQuiet(row.kind, row.waiting);
    const grouping = pushGrouping(row, source, options.line);
    const messages: PushMessage[] = phones.map((d) => ({
      to: d.token,
      platform: d.platform === "ios" ? "ios" : "android",
      // An iPhone's app and environment, as it registered them (ADR 0178).
      ...(d.platform === "ios"
        ? { apns: { ...(d.appId ? { topic: d.appId } : {}), ...(d.apnsSandbox ? { sandbox: true } : {}) } }
        : {}),
      ...renderPush(pushLocale(d.locale), text),
      // Their face in place of the app's icon (ADR 0071, addendum of 2026-12-10).
      ...withFrom(pushFrom(pushLocale(d.locale), text, actor, image)),
      ...workspaceOn(d),
      data: {
        ...data,
        ...(options.line && d.platform !== "ios" ? { line: options.line } : {}),
        ...(ringEnds !== null && phoneRingsAlone(d) ? { endsAt: new Date(ringEnds).toISOString() } : {}),
      },
      priority: urgent ? "high" : "default",
      // A device's notice has buttons on the lock screen (Stop; Allow once, Always, No), by its kind; a call that
      // rings, Decline and Answer, and Android's calls channel (ADR 0298).
      ...(row.kind.startsWith("device.") || row.kind === "call_incoming" ? { category: row.kind } : {}),
      ...(row.kind === "call_incoming" && d.platform !== "ios" ? { ring: true } : {}),
      ...(ringLeft === null ? {} : { ttlSeconds: ringLeft }),
      ...(d.platform === "ios" ? { ...grouping, ...(quiet ? { quiet: true } : {}) } : {}),
    }));
    try {
      const results = await deps.push.send(messages);
      sent += results.filter((r) => r.ok).length;
      gone.push(...results.filter((r) => r.unregistered).map((r) => r.token));
      // Phones answer one by one (FCM, APNs): one that may take it later (429, 5xx) lets the outbox try again. A
      // platform this server sends nothing to (`skipped`) is no failure: it would keep the others from a retry.
      for (const r of results) {
        if (r.ok || r.unregistered || r.skipped) continue;
        if (r.retryable !== true) phoneFailed = true;
        else later.add(r.token);
        failures.push({ retryable: r.retryable === true, error: r.error ?? "not sent", status: r.status });
      }
    } catch (error) {
      const retryable = (error as { retryable?: unknown } | null)?.retryable;
      phoneFailed = true;
      if (retryable !== false) for (const d of phones) later.add(d.token);
      failures.push({
        retryable: retryable !== false,
        error: String(error),
        status: errorNumber(error, "status", 100, 599),
      });
    }
  }

  if (deps.webPush && browsers.length > 0) {
    const web = deps.webPush;
    const results = await Promise.all(
      browsers.map(async (d): Promise<[string, WebPushResult]> => {
        const { title, body } = renderPush(pushLocale(d.locale), text);
        // A browser's notification has a title and a text, nothing between them: the workspace ends the title.
        const { workspace } = workspaceOn(d);
        const result = await web
          .send({
            endpoint: d.token,
            keys: d.webKeys as WebPushKeys,
            payload: {
              title: workspace ? `${title} · ${workspace}` : title,
              body,
              tag: row.id,
              url: pushPagePath(row.orgId),
              data,
            },
            ttlSeconds: ringLeft ?? WEB_PUSH_TTL_SECONDS,
            urgency: urgent ? "high" : "normal",
            topic: row.id.replace(/-/g, ""),
          })
          .catch((error: unknown) => ({ ok: false, gone: false, retryable: true, error: String(error) }));
        return [d.token, result];
      }),
    );
    // A refused signature (`unauthorized`) isn't `gone`: kept, since it is as often our own key or contact.
    for (const [token, result] of results) {
      if (result.ok) sent++;
      else if (result.gone) gone.push(token);
      else failures.push({ retryable: result.retryable, error: result.error ?? "not sent" });
    }
  }

  if (gone.length > 0) {
    await db.delete(pushDevices).where(and(eq(pushDevices.userId, row.userId), inArray(pushDevices.token, gone)));
  }
  if (ringEnds !== null && phones.length > 0) await missedBehind(db, row, phones, options.ring ?? 0);
  const unrung = phones.filter((d) => phoneRingsAlone(d) && later.has(d.token)).map((d) => d.id);
  // The outbox tries this one again for all of them: a ring heard twice changes nothing on a phone that has it.
  if (againInTime && options.only && unrung.length > 0) throw new PushError("a phone wasn't told of its ring", true);
  // Nothing sent at all is the outbox's retry, below.
  if (againInTime && sent > 0 && unrung.length > 0) {
    await enqueue(db, {
      orgId: row.orgId,
      kind: "push.send",
      payload: { notificationId: row.id, only: unrung },
      dedupeKey: `push.send:${row.id}:only`,
      runAt: new Date(now.getTime() + RING_AGAIN_MS),
      maxAttempts: 4,
    });
  }
  if (sent === 0 && failures.length > 0 && !options.ring) {
    const retryable = failures.every((f) => f.retryable);
    if (retryable || phoneFailed) {
      // The status a sender answered, when it is the only failure: several failures have no one status.
      const status = failures.length === 1 ? (failures[0]?.status ?? undefined) : undefined;
      throw new PushError(`push not delivered: ${failures.map((f) => f.error).join("; ")}`, retryable, status);
    }
  }
  return { sent, removed: gone.length, failed: failures.length };
}

/**
 * A ring that is over, told to the phones that keep ringing by themselves (ADR 0298): a push that shows nothing (no title
 * nor text) and names its ring (`ringId`, the ring push's `notificationId`), so the phone takes down only that one,
 * never a later ring of the same call nor its missed call. Not once the ring's time is up: the phone stopped by itself.
 * Never an iPhone. Throws when a phone may take it later: hearing it twice changes nothing.
 */
export async function deliverRingOver(deps: PushDeps, ringId: string): Promise<void> {
  if (!deps.push) return;
  const [row] = await deps.db.select().from(notifications).where(eq(notifications.id, ringId));
  const now = deps.now?.() ?? new Date();
  const ringLeft = row ? Math.ceil((row.createdAt.getTime() + RING_MS - now.getTime()) / 1000) : 0;
  // Nor to who has calls off: no phone of theirs was told of it.
  if (!row || ringLeft <= 0 || !noticeOn(await readNoticePrefs(deps.db, row.orgId, row.userId), row)) return;
  const phones = (await listPushDevices(deps.db, row.userId)).filter(phoneRingsAlone);
  if (phones.length === 0) return;
  const data = {
    orgId: row.orgId,
    kind: "call_ring_over",
    ringId,
    callId: (row.source as NotificationSource).callId,
    reason: (row.latest as NotificationLatest).reason,
    ...(deps.server ? { server: deps.server } : {}),
    user: row.userId,
  };
  const results = await deps.push.send(
    phones.map((d) => ({
      to: d.token,
      platform: "android",
      title: "",
      body: "",
      data,
      priority: "high",
      ttlSeconds: ringLeft,
    })),
  );
  const failed = results.find((r) => r.retryable);
  if (failed) throw new PushError(`ring over not delivered: ${failed.error}`, true, failed.status);
}

/** Ids `POST /push/stale` takes at once. */
export const PUSH_STALE_MAX = 100;

/**
 * Which of these notification ids a browser should take down (ADR 0071): every one that isn't an open,
 * unread, unsnoozed notification of this person (read, done, snoozed, gone, or someone else's). Pages
 * ask when they come back to the foreground.
 */
export async function stalePushNotifications(
  db: Database,
  userId: string,
  ids: string[],
  now = new Date(),
): Promise<string[]> {
  const wanted = [...new Set(ids)].slice(0, PUSH_STALE_MAX);
  if (wanted.length === 0) return [];
  const open = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        inArray(notifications.id, wanted),
        eq(notifications.userId, userId),
        isNull(notifications.readAt),
        isNull(notifications.doneAt),
        or(isNull(notifications.snoozedUntil), lte(notifications.snoozedUntil, now)),
      ),
    );
  const still = new Set(open.map((r) => r.id));
  return wanted.filter((id) => !still.has(id));
}
