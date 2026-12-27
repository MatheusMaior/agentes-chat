import { pathToFileURL } from "node:url";
import {
  type LiveActivityMessage,
  type Presence,
  PushError,
  type PushResult,
  type PushSender,
} from "@agenteschat/adapters";
import { and, asc, type Database, desc, eq, inArray, isNull, notInArray, rowsOf, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { AGENT_HEARTBEAT_FRESH_MS } from "./agent-status";
import { agentsOnlyIn, anchorsSql, outageIn } from "./agent-work";
import { runAuthority, runAuthorityById } from "./authority";
import { readableChannelIds } from "./channels";
import {
  LIVE_ACTIVITY_CHANNEL_GRACE_MS,
  openLiveActivityChannel,
  releaseLiveActivityChannels,
} from "./live-activity-channels";
import { LIVE_ACTIVITY_DELAY_MS, noteLiveActivityInUse, queueLiveActivity } from "./live-activity-queue";
import { inboxVisible, type NotificationLatest, type NotificationSource } from "./notifications";
import { listMemberships } from "./organizations";
import { type PushLocale, pushLocale, pushStrings } from "./push-messages";
import { AGENTS_PAUSED_WAIT } from "./run-state";
import { accountClosed } from "./standing";

const { agents, liveActivityDevices, notifications, organizationMembers, users } = schema;

/**
 * The agents at work for one person, in their iPhone's Dynamic Island and on its Lock Screen (ADR 0210): one Live
 * Activity per person, never one per agent. It shows the runs they are behind (`authority.ts`), in every workspace they
 * are in, and the requests waiting for them (an approval, a question, a secret: their inbox's "Esperando você", the
 * one record of what waits on a person). The server computes it and sends it to Apple (`live-activity.refresh`): a
 * push-to-start when the phone shows none, an update when what shows changed, "done" and an end once nothing is left.
 * On iOS 18 and later the activity starts on a broadcast channel of its own (`live-activity-channels.ts`), which the
 * server updates and ends with nothing back from the phone; earlier, it gets a push token of its own, which reaches
 * the server through the app.
 *
 * It starts only for long work the person isn't watching (ADR 0210, addendum of 2026-12-07): a run of theirs at work
 * for `LIVE_ACTIVITY_START_AFTER_MS`, while they have no app open. A quick answer is the push's alone, and a request
 * waiting already rang as one; once an activity is on, it shows all of it. "Done" stays `LIVE_ACTIVITY_LINGER_MS`
 * before the end, so work that comes back meanwhile updates the same activity instead of starting another.
 */

/** The activity's layout in the app (`expo-widgets`): the content state's `name`. */
export const LIVE_ACTIVITY_NAME = "AgentsActivity";
/** The app's activity attributes' type, which a push-to-start names. */
export const LIVE_ACTIVITY_ATTRIBUTES = "LiveActivityAttributes";
/** Agents shown; the rest are counted (`more`). */
export const LIVE_ACTIVITY_SHOWN = 3;
/** One phone gets at most one update this often, unless the tone changed (a request came or went, the work ended). */
export const LIVE_ACTIVITY_UPDATE_EVERY_MS = 15_000;
/**
 * An activity starts only once a run of the person's has been at work this long (ADR 0210, addendum of 2026-12-07):
 * a quick answer reaches them as its push, with no activity starting and ending around it.
 */
export const LIVE_ACTIVITY_START_AFTER_MS = 60_000;
/** While the person has an app open, no activity starts (they are watching): looked at again this often. */
export const LIVE_ACTIVITY_LOOKING_RECHECK_MS = 30_000;
/**
 * "Done" stays on the activity this long before it ends, unless the person opens an app: work that comes back
 * meanwhile updates the same activity instead of ending it and starting another, with its alert.
 */
export const LIVE_ACTIVITY_LINGER_MS = 2 * 60_000;
/** A push-to-start whose activity never sent its token back is tried again only after this. */
export const LIVE_ACTIVITY_RESTART_AFTER_MS = 10 * 60_000;
/**
 * A started activity's content is dimmed as out of date this long after, until its own token lets us update it (one
 * started on a channel can be updated at once: it takes `LIVE_ACTIVITY_STALE_MS`).
 */
export const LIVE_ACTIVITY_START_STALE_MS = 10 * 60_000;
/** An update's content is dimmed this long after, unless sent again: a server that stopped never shows old news. */
export const LIVE_ACTIVITY_STALE_MS = 30 * 60_000;
/** While nothing changes, the same content is sent again this often, so it never goes stale while it is right. */
export const LIVE_ACTIVITY_RESEND_MS = 20 * 60_000;
/** Content sent again (`LIVE_ACTIVITY_RESEND_MS`) is asked once per window this long, however many updates went. */
const RESEND_WINDOW_MS = 5 * 60_000;
/** The system ends an activity this long after it started: past it, nothing listens on its channel. */
export const LIVE_ACTIVITY_MAX_MS = 8 * 3600_000;
/** Phones kept per person: the oldest go when another registers. */
export const MAX_LIVE_ACTIVITY_DEVICES = 10;

/** The requests waiting for a person that the activity shows, by their inbox kind. */
const ASKS = { approval: "approval", agent_question: "question", secret_request: "secret" } as const;
type AskKind = (typeof ASKS)[keyof typeof ASKS];

/** The words of one agent's line, as data: the language comes in only when the props are made. */
export type LiveActivityStep =
  /** The agent's own words (`set_status`), as it wrote them. */
  | { kind: "own"; text: string }
  /** A line the server picked or a wait (`presence.agent.*`, the apps' own words), with its subject. */
  | { kind: "status"; status: string; subject: string | null }
  | { kind: "working" }
  | { kind: "queued" }
  /** A request: its words (a question's, an approval's why) and its title (an approval's, a secret's name). */
  | { kind: "ask"; text: string | null; title: string | null };

export interface LiveActivityItem {
  /**
   * `working`: a run they are behind; `paused`: one of those waiting for its plan's or its budget's limit to reset
   * (`pausedOf`); otherwise a request waiting for them.
   */
  kind: "working" | "paused" | AskKind;
  agentId: string;
  agentName: string;
  orgId: string;
  /** "#channel", or the workspace's name (a DM, a task's conversation, a place they don't read). */
  where: string;
  /** Where a tap goes; null channel: the workspace. */
  channelId: string | null;
  threadId: string | null;
  messageId: string | null;
  /** Since when, ms since the epoch: a run's start, a request's making. It orders them; a paused run has no timer. */
  since: number;
  /** A paused run's: when it runs again (its limit's reset, ms since the epoch); null when that isn't known. */
  resumesAt?: number | null;
  step: LiveActivityStep;
}

/** What a person's activity shows, in order (one item per agent): requests waiting first, then the latest work. */
export interface LiveActivityState {
  items: LiveActivityItem[];
}

export type LiveActivityTone = "working" | "waiting" | "done";

/** The content state's `props` (ADR 0210 §5), sent as a JSON string. */
export interface LiveActivityProps {
  v: 1;
  tone: LiveActivityTone;
  headline: string;
  trailing: string | null;
  /** The word before a paused agent's time ("runs at"), once for every line; only when an agent shown has a time. */
  resumeWord?: string;
  agents: {
    id: string;
    name: string;
    face: string | null;
    step: string;
    since: number;
    /** `paused`: waiting for its plan's or budget's limit to reset, with no timer. */
    state: "working" | "paused" | "waiting" | "done";
    where: string;
    /** A paused agent's: when it runs again (ms since the epoch), null when that isn't known. Only on a paused one. */
    resumesAt?: number | null;
  }[];
  more: number;
  url: string;
}

// ── What it shows ────────────────────────────────────────────────────────────

/** Statuses an agent's automatic line takes (`AgentStatusKind`), which the apps word as `presence.agent.*`. */
const LINE_KINDS = new Set([
  "task",
  "routine",
  "mission",
  "channel",
  "browsing",
  "coding",
  "files",
  "wiki",
  "planning",
  "data",
  "mail",
  "connector",
  "computer",
  "work",
]);

type RunRow = {
  run_id: string;
  agent_id: string;
  agent_name: string;
  status: string;
  trigger_message_id: string;
  background: boolean | string;
  steered_by: string | null;
  started_at: string | Date | null;
  created_at: string | Date;
  on_machine: boolean | string;
  outage: boolean | string;
  wait_code: string | null;
  /** The wait's `resetsAt` (an ISO time): when the plan's or the budget's limit resets, when known. */
  resets_at: string | null;
  line_run_id: string | null;
  line_source: string | null;
  line_kind: string | null;
  line_subject: string | null;
  line_text: string | null;
  channel_id: string;
  channel_kind: string;
  channel_name: string;
  thread_root_id: string;
  anchor_trigger_id: string;
  placed: boolean | string;
};

const truthy = (v: boolean | string | null | undefined) => v === true || v === "t";
const ms = (v: string | Date | null) => (v === null ? null : new Date(v).getTime());

/** What a run of theirs does now: what it waits on, else its agent's line when it is this run's, else at work. */
function stepOfRun(r: RunRow): LiveActivityStep {
  const status = (s: string, subject: string | null = null): LiveActivityStep => ({
    kind: "status",
    status: s,
    subject,
  });
  if (r.status === "queued") return { kind: "queued" };
  if (r.status === "waiting_approval") return status("waiting_approval");
  if (r.status === "waiting_input") {
    if (truthy(r.outage)) return status("provider_down");
    if (r.wait_code === "plan_limit") return status("waiting_plan");
    if (r.wait_code === "budget") return status("waiting_budget");
    if (r.wait_code === AGENTS_PAUSED_WAIT) return { kind: "queued" };
    if (r.wait_code === "busy" || r.wait_code === "work_queue") return status("queued_computer");
    if (truthy(r.on_machine) || r.wait_code) return status("waiting_computer");
    return status("waiting_answer");
  }
  // Asking its computer for room from the line.
  if (truthy(r.on_machine)) return status("queued_computer");
  if (r.line_run_id === r.run_id) {
    if (r.line_source === "self" && r.line_text) return { kind: "own", text: r.line_text };
    if (r.line_source === "auto" && r.line_kind && LINE_KINDS.has(r.line_kind))
      return status(r.line_kind, r.line_subject);
  }
  return { kind: "working" };
}

/**
 * Whether a run of theirs is paused: waiting for its plan's or its budget's limit to reset (the limit itself, or long
 * work paused near it, ADR 0118) or for an admin to let every agent go on, not working, so the island counts no time for it (from when the work began it read
 * as hours of work). `resumesAt`: that reset when it is known and still ahead; one gone by while the line drains says
 * no time rather than a past one. Null for any other run: a wait for its computer, an answer, an approval or its AI
 * (an outage) is no pause, as `stepOfRun` words them.
 */
function pausedOf(r: RunRow, now: Date): { resumesAt: number | null } | null {
  if (r.status !== "waiting_input" || truthy(r.outage)) return null;
  if (r.wait_code === AGENTS_PAUSED_WAIT) return { resumesAt: null };
  if (r.wait_code !== "plan_limit" && r.wait_code !== "budget") return null;
  const reset = Date.parse(r.resets_at ?? "");
  return { resumesAt: reset > now.getTime() ? reset : null };
}

/**
 * The runs still on in a workspace that `userId` is behind, at most one per agent (its latest), with where each shows:
 * up the hand-offs to the conversation the person reads (`anchorsSql`), as the agents' lists show them. A running run
 * whose worker stopped beating doesn't count. One statement, then who is behind each (`runAuthority`, whose walks the
 * server remembers).
 */
async function runsOf(db: Database, userId: string, orgId: string, orgName: string, now: Date) {
  const aliveAfter = new Date(now.getTime() - AGENT_HEARTBEAT_FRESH_MS).toISOString();
  const rows = rowsOf<RunRow>(
    await db.execute(sql`with ${anchorsSql(orgId)}
      select r.id as run_id, r.agent_id, g.name as agent_name, r.status, r.trigger_message_id, r.background,
        coalesce(r.state, r.transcript)->>'steeredBy' as steered_by, r.started_at, r.created_at,
        r.waiting_machine_id is not null as on_machine, ${outageIn("r")} as outage,
        case when coalesce(r.state, r.transcript)->'waitingForBrain'->>'code' = 'usage_pause'
          then (case when coalesce(r.state, r.transcript)->'waitingForBrain'->>'source' = 'budget' then 'budget' else 'plan_limit' end)
          else coalesce(r.state, r.transcript)->'waitingForBrain'->>'code' end as wait_code,
        coalesce(r.state, r.transcript)->'waitingForBrain'->>'resetsAt' as resets_at,
        g.status_run_id as line_run_id, g.status_source as line_source, g.status_kind as line_kind,
        g.status_subject as line_subject, g.status_text as line_text,
        c.id as channel_id, c.kind as channel_kind, c.name as channel_name, a.thread_root_id,
        a.trigger_message_id as anchor_trigger_id,
        (c.archived_at is null and not ${agentsOnlyIn("c")} and not a.background) as placed
      from anchors t
      join agent_runs r on r.id = t.run_id
      join agents g on g.id = r.agent_id
      join agent_runs a on a.id = t.anchor_id
      join channels c on c.id = a.channel_id
      where not r.background
        and not (r.status = 'running' and coalesce(r.heartbeat_at, r.started_at, r.updated_at) < ${aliveAfter}::timestamptz)`),
  );
  const mine: RunRow[] = [];
  for (const r of rows) {
    const authority = await runAuthority(db, {
      id: r.run_id,
      orgId,
      triggerMessageId: r.trigger_message_id,
      background: false,
      transcript: r.steered_by ? { steeredBy: r.steered_by } : null,
    });
    if (authority.personId === userId) mine.push(r);
  }
  const readable = await readableChannelIds(
    db,
    orgId,
    userId,
    mine.filter((r) => truthy(r.placed)).map((r) => r.channel_id),
  );
  const byAgent = new Map<string, LiveActivityItem>();
  for (const r of mine) {
    const since = ms(r.started_at) ?? (ms(r.created_at) as number);
    const placed = truthy(r.placed) && readable.has(r.channel_id);
    const paused = pausedOf(r, now);
    const item: LiveActivityItem = {
      kind: paused ? "paused" : "working",
      agentId: r.agent_id,
      agentName: r.agent_name,
      orgId,
      where: placed && r.channel_kind === "channel" ? `#${r.channel_name}` : orgName,
      channelId: placed ? r.channel_id : null,
      threadId: placed && r.thread_root_id !== r.anchor_trigger_id ? r.thread_root_id : null,
      messageId: placed ? r.anchor_trigger_id : null,
      since,
      ...(paused ? { resumesAt: paused.resumesAt } : {}),
      step: stepOfRun(r),
    };
    const best = byAgent.get(r.agent_id);
    if (!best || item.since > best.since) byAgent.set(r.agent_id, item);
  }
  return [...byAgent.values()];
}

/**
 * The requests waiting for `userId` in a workspace that the activity shows: their inbox's waiting rows of an
 * approval, a question or a secret, by the inbox's own rule (not done, not snoozed, an approval only while they may
 * decide it), asked in a conversation they still read. Their words are what the inbox keeps: never a confidential
 * thread's (ADR 0190), which the inbox keeps empty.
 */
async function asksOf(db: Database, userId: string, orgId: string, orgName: string, now: Date) {
  const rows = await db
    .select({
      kind: notifications.kind,
      actors: notifications.actors,
      source: notifications.source,
      latest: notifications.latest,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(
      and(
        inboxVisible(orgId, userId, now),
        eq(notifications.waiting, true),
        inArray(notifications.kind, Object.keys(ASKS)),
      ),
    )
    .orderBy(asc(notifications.createdAt))
    .limit(100);
  const asked = rows.flatMap((r) => (typeof r.source.channelId === "string" ? [r.source.channelId] : []));
  const readable = await readableChannelIds(db, orgId, userId, asked);
  const out: (Omit<LiveActivityItem, "agentName"> & { agentName: string | null })[] = [];
  for (const r of rows) {
    const asker = r.actors[0];
    if (asker?.type !== "agent") continue;
    const source = r.source as NotificationSource;
    const latest = r.latest as NotificationLatest;
    const channelId = typeof source.channelId === "string" ? source.channelId : null;
    if (channelId && !readable.has(channelId)) continue;
    const clean = (s: string | undefined) => s?.replace(/\s+/g, " ").trim() || null;
    out.push({
      kind: ASKS[r.kind as keyof typeof ASKS],
      agentId: asker.id,
      agentName: null,
      orgId,
      where: source.label && !source.dmId ? `#${source.label}` : orgName,
      channelId,
      threadId: typeof source.threadId === "string" ? source.threadId : null,
      messageId: typeof source.messageId === "string" ? source.messageId : null,
      since: r.createdAt.getTime(),
      step: { kind: "ask", text: clean(latest.text), title: clean(latest.title) },
    });
  }
  return out;
}

/**
 * What `userId`'s Live Activity shows now (ADR 0210 §1): in every workspace they read, the requests waiting for them
 * and the runs they are behind, one item per agent (a request over its work), requests first, then the latest first.
 * Nothing for an account that is closed.
 */
export async function liveActivityStateOf(db: Database, userId: string, now = new Date()): Promise<LiveActivityState> {
  if (await accountClosed(db, userId)) return { items: [] };
  const memberships = (await listMemberships(db, userId)).filter((m) => m.permissions.has("read"));
  const asks: Awaited<ReturnType<typeof asksOf>> = [];
  const working: LiveActivityItem[] = [];
  for (const m of memberships) {
    const [a, w] = await Promise.all([
      asksOf(db, userId, m.orgId, m.orgName, now),
      runsOf(db, userId, m.orgId, m.orgName, now),
    ]);
    asks.push(...a);
    working.push(...w);
  }
  const askerIds = [...new Set(asks.map((a) => a.agentId))];
  const names = new Map(
    askerIds.length > 0
      ? (await db.select({ id: agents.id, name: agents.name }).from(agents).where(inArray(agents.id, askerIds))).map(
          (a) => [a.id, a.name],
        )
      : [],
  );
  const newest = (a: { since: number }, b: { since: number }) => b.since - a.since;
  const items: LiveActivityItem[] = [];
  const seen = new Set<string>();
  for (const a of asks.sort(newest)) {
    const agentName = names.get(a.agentId);
    if (!agentName || seen.has(a.agentId)) continue;
    seen.add(a.agentId);
    items.push({ ...a, agentName });
  }
  for (const w of working.sort(newest)) {
    if (seen.has(w.agentId)) continue;
    seen.add(w.agentId);
    items.push(w);
  }
  return { items };
}

// ── Its words ────────────────────────────────────────────────────────────────

const clip = (s: string, max: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

/** An agent's face in the app's widgets directory (a path or a `file://` URL), as a `file://` URL. */
export function liveActivityFace(widgetsDir: string, agentId: string): string | null {
  const dir = widgetsDir.trim();
  if (!dir) return null;
  if (dir.startsWith("file://")) return new URL(`faces/${agentId}.png`, dir.endsWith("/") ? dir : `${dir}/`).href;
  if (!dir.startsWith("/")) return null;
  // The trailing slashes off by hand: a regular expression on the app's input could be made to run slow.
  let end = dir.length;
  while (end > 1 && dir.charCodeAt(end - 1) === 47) end--;
  return pathToFileURL(`${dir.slice(0, end)}/faces/${agentId}.png`).href;
}

/** Where a tap on the activity goes: the app's own link to the conversation (ADR 0210 §5). */
export function liveActivityUrl(item: Pick<LiveActivityItem, "orgId" | "channelId" | "threadId" | "messageId">) {
  const q = new URLSearchParams({ org: item.orgId });
  if (item.channelId) {
    q.set("channel", item.channelId);
    if (item.threadId) q.set("thread", item.threadId);
    if (item.messageId) q.set("message", item.messageId);
  }
  return `agenteschat://island?${q.toString()}`;
}

/** One item's line, in `locale` (the island's, and the Apple Watch's: `watch.ts`). */
export function liveActivityStepWords(locale: PushLocale, item: LiveActivityItem): string {
  const s = pushStrings(locale);
  const step = item.step;
  switch (step.kind) {
    case "own":
      return step.text;
    case "status":
      return serverText(locale, `presence.agent.${step.status}`, { subject: step.subject ?? "" });
    case "queued":
      return s.liveActivityQueuedStep;
    case "working":
      return s.liveActivityWorkingStep;
    case "ask":
      // An approval's title is the tool's, in English: only English shows it, the others its why (`renderPush`).
      if (item.kind === "approval")
        return (locale === "en" ? (step.title ?? step.text) : step.text) ?? s.liveActivityApprovalStep;
      if (item.kind === "question") return step.text ?? s.liveActivityQuestionStep;
      return step.title ?? step.text ?? s.liveActivitySecretStep;
  }
}

/**
 * The content state's props (ADR 0210 §5) for what `state` holds, in `locale`, with faces in the phone's widgets
 * directory. A request waiting leads ("Iris pede aprovação", "Aprovar?"); otherwise one agent's name, or how many work,
 * with the first agent's timer at the closed island's end (a word there stretched the island). Null when nothing is left (`liveActivityDoneProps` says "done").
 * A paused agent counts among those at work (as one waiting for its computer does) but has no timer: its line ends
 * with when it runs again, the phone drawing the time after `resumeWord` in its own zone and format.
 */
export function liveActivityProps(
  state: LiveActivityState,
  options: { locale: PushLocale; widgetsDir: string; now?: Date },
): LiveActivityProps | null {
  const first = state.items[0];
  if (!first) return null;
  const s = pushStrings(options.locale);
  const shown = state.items.slice(0, LIVE_ACTIVITY_SHOWN);
  const name = clip(first.agentName, 40);
  const asks = {
    approval: [s.liveActivityApproval(name), s.liveActivityApprovalShort],
    question: [s.liveActivityQuestion(name), s.liveActivityQuestionShort],
    secret: [s.liveActivitySecret(name), s.liveActivitySecretShort],
  } as const;
  const count = state.items.length;
  const ask = first.kind === "working" || first.kind === "paused" ? null : asks[first.kind];
  const [headline, trailing]: readonly [string, string | null] =
    ask ?? (count > 1 ? [s.liveActivityWorking(count), null] : [name, null]);
  const resumes = shown.some((item) => item.kind === "paused" && typeof item.resumesAt === "number");
  return {
    v: 1,
    tone: ask ? "waiting" : "working",
    headline: clip(headline, 60),
    trailing: trailing === null ? null : clip(trailing, 24),
    ...(resumes ? { resumeWord: clip(s.liveActivityResumesAt, 24) } : {}),
    agents: shown.map((item) => ({
      id: item.agentId,
      name: clip(item.agentName, 40),
      face: liveActivityFace(options.widgetsDir, item.agentId),
      step: clip(liveActivityStepWords(options.locale, item), 100),
      since: item.since,
      state: item.kind === "working" || item.kind === "paused" ? item.kind : "waiting",
      where: clip(item.where, 40),
      ...(item.kind === "paused" ? { resumesAt: item.resumesAt ?? null } : {}),
    })),
    more: count - shown.length,
    url: liveActivityUrl(first),
  };
}

/** The last content once nothing is left: the agents it showed, done ("Pronto"), where it pointed. */
export function liveActivityDoneProps(last: LiveActivityProps | null, locale: PushLocale): LiveActivityProps {
  const done = pushStrings(locale).liveActivityDone;
  return {
    v: 1,
    tone: "done",
    headline: done,
    trailing: done,
    agents: (last?.agents ?? []).map(({ resumesAt: _, ...a }) => ({ ...a, step: done, state: "done" })),
    more: 0,
    url: last?.url ?? "agenteschat://island",
  };
}

const parseProps = (json: string | null): LiveActivityProps | null => {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as LiveActivityProps;
    return parsed && typeof parsed === "object" && parsed.v === 1 ? parsed : null;
  } catch {
    return null;
  }
};

// ── Phones ───────────────────────────────────────────────────────────────────

/** What `POST /push/live-activity` registers: one app install's tokens, where its faces are, its app and language. */
export interface LiveActivityDeviceInput {
  installId: string;
  /** Absent: unchanged; null: none (the phone gave none). */
  pushToStartToken?: string | null;
  /** The activity running on the phone, with its own token. Absent: unchanged; null: none runs. */
  activity?: { id: string; token: string } | null;
  /** The phone takes a start on a broadcast channel (iOS 18 or later). Absent: unchanged. */
  broadcast?: boolean;
  widgetsDir: string;
  appId?: string | null;
  sandbox?: boolean;
  locale?: string;
}

/**
 * Registers (or refreshes) one of the person's phones for their Live Activity. An activity it names that the server
 * didn't know replaces the one it had (and its start is settled: its token came back), a channel's one included,
 * whose channel is closed; its content goes to it again at the next refresh, which this queues when anything changed
 * (the app registers again every few seconds while it is open). Keeps the newest `MAX_LIVE_ACTIVITY_DEVICES`, closing
 * the channels of the ones that go. False for a closed account.
 */
export async function registerLiveActivityDevice(
  db: Database,
  userId: string,
  input: LiveActivityDeviceInput,
  now = new Date(),
): Promise<boolean> {
  if (await accountClosed(db, userId)) return false;
  const [known] = await db
    .select()
    .from(liveActivityDevices)
    .where(and(eq(liveActivityDevices.userId, userId), eq(liveActivityDevices.installId, input.installId)));
  const fields = {
    widgetsDir: input.widgetsDir,
    ...(input.appId !== undefined ? { appId: input.appId } : {}),
    ...(input.sandbox !== undefined ? { apnsSandbox: input.sandbox } : {}),
    ...(input.locale ? { locale: input.locale } : {}),
    ...(input.pushToStartToken !== undefined ? { pushToStartToken: input.pushToStartToken } : {}),
    ...(input.broadcast !== undefined ? { broadcast: input.broadcast } : {}),
    updatedAt: now,
  };
  const activity = input.activity;
  // A new activity (or a new token for it): the next refresh sends it everything, whatever was sent before. It is
  // the phone's one activity now: a channel the server started one on has nothing listening any more.
  const fresh = activity && (activity.id !== known?.activityId || activity.token !== known?.activityToken);
  const activityFields =
    activity === undefined
      ? {}
      : activity === null
        ? { activityId: null, activityToken: null, channelId: null, lastSent: null, lastSentAt: null }
        : fresh
          ? {
              activityId: activity.id,
              activityToken: activity.token,
              channelId: null,
              startedAt: null,
              lastSentAt: null,
            }
          : {};
  if (known) {
    await db
      .update(liveActivityDevices)
      .set({ ...fields, ...activityFields })
      .where(eq(liveActivityDevices.id, known.id));
    if ((activity === null || fresh) && known.channelId) await releaseLiveActivityChannels(db, [known.channelId], now);
    const changed =
      known.widgetsDir !== input.widgetsDir ||
      (input.appId !== undefined && input.appId !== known.appId) ||
      (input.sandbox !== undefined && input.sandbox !== known.apnsSandbox) ||
      (Boolean(input.locale) && input.locale !== known.locale) ||
      (input.pushToStartToken !== undefined && input.pushToStartToken !== known.pushToStartToken) ||
      (input.broadcast !== undefined && input.broadcast !== known.broadcast) ||
      Boolean(fresh) ||
      (activity === null && (known.activityId !== null || known.channelId !== null));
    if (changed) await queueLiveActivity(db, userId);
    return true;
  }
  await db
    .insert(liveActivityDevices)
    .values({
      userId,
      installId: input.installId,
      locale: input.locale ?? "en",
      createdAt: now,
      ...fields,
      ...activityFields,
    })
    .onConflictDoUpdate({
      target: [liveActivityDevices.userId, liveActivityDevices.installId],
      set: { ...fields, ...activityFields },
    });
  // A new phone: the oldest beyond the newest ten go, and every process knows one shows a Live Activity now.
  const kept = await db
    .select({ id: liveActivityDevices.id })
    .from(liveActivityDevices)
    .where(eq(liveActivityDevices.userId, userId))
    .orderBy(desc(liveActivityDevices.updatedAt))
    .limit(MAX_LIVE_ACTIVITY_DEVICES);
  const dropped = await db
    .delete(liveActivityDevices)
    .where(
      and(
        eq(liveActivityDevices.userId, userId),
        notInArray(
          liveActivityDevices.id,
          kept.map((k) => k.id),
        ),
      ),
    )
    .returning({ channelId: liveActivityDevices.channelId });
  await releaseLiveActivityChannels(
    db,
    dropped.map((d) => d.channelId),
    now,
  );
  noteLiveActivityInUse();
  await queueLiveActivity(db, userId);
  return true;
}

/**
 * Forgets one of the person's phones (the switch turned off, signing out): the app ends its activities, so a channel
 * one listened on is closed now. Anyone else's are untouched.
 */
export async function unregisterLiveActivityDevice(
  db: Database,
  userId: string,
  installId: string,
  now = new Date(),
): Promise<boolean> {
  const rows = await db
    .delete(liveActivityDevices)
    .where(and(eq(liveActivityDevices.userId, userId), eq(liveActivityDevices.installId, installId)))
    .returning({ id: liveActivityDevices.id, channelId: liveActivityDevices.channelId });
  await releaseLiveActivityChannels(
    db,
    rows.map((r) => r.channelId),
    now,
  );
  return rows.length > 0;
}

// ── Sending (job `live-activity.refresh`) ─────────────────────────────────────

export interface LiveActivityDeps {
  db: Database;
  /** The phones' sender: its `sendLiveActivity` reaches Apple (straight or through the push relay). */
  push?: PushSender | null;
  /**
   * Who has an app open (a realtime connection, any device): no activity starts for them, and "done" ends at once
   * (ADR 0210, addendum of 2026-12-07). Absent: nobody counts as looking.
   */
  presence?: Pick<Presence, "online"> | null;
  now?: () => Date;
  /** Where a channel Apple wouldn't open is told, for the operator (`LIVE_ACTIVITY_CHANNEL_WARN_MS`). */
  log?: { warn(message: string, data?: Record<string, unknown>): void };
}

/**
 * Apple opening no broadcast channel (the app's Broadcast capability off, its channels all taken) is logged at most
 * this often per process: each start then gives its activity a token of its own, which works while the app runs.
 */
const LIVE_ACTIVITY_CHANNEL_WARN_MS = 3600_000;
let channelWarnedAt = Number.NEGATIVE_INFINITY;

type Device = typeof liveActivityDevices.$inferSelect;

const seconds = (t: number) => Math.floor(t / 1000);

/**
 * The row as this refresh read it: a write lands only if what decides a send (its tokens, its start, what was sent and
 * when) is still what it read, so of two refreshes at once only one sends.
 */
const unchanged = (d: Device) => {
  const t = liveActivityDevices;
  return and(
    eq(t.id, d.id),
    d.activityToken === null ? isNull(t.activityToken) : eq(t.activityToken, d.activityToken),
    d.channelId === null ? isNull(t.channelId) : eq(t.channelId, d.channelId),
    d.pushToStartToken === null ? isNull(t.pushToStartToken) : eq(t.pushToStartToken, d.pushToStartToken),
    d.startedAt === null ? isNull(t.startedAt) : eq(t.startedAt, d.startedAt),
    d.lastSent === null ? isNull(t.lastSent) : eq(t.lastSent, d.lastSent),
    d.lastSentAt === null ? isNull(t.lastSentAt) : eq(t.lastSentAt, d.lastSentAt),
  );
};

/**
 * The job: `{ userId }` refreshes that person's activity; `{ runId }` (with the job's workspace) the activity of the
 * person behind that run, if a person is.
 */
export async function runLiveActivityJob(
  deps: LiveActivityDeps,
  job: { orgId: string | null; payload: Record<string, unknown> },
) {
  const { userId, runId } = job.payload;
  if (typeof userId === "string") return refreshLiveActivity(deps, userId);
  if (typeof runId !== "string" || !job.orgId) return null;
  const authority = await runAuthorityById(deps.db, job.orgId, runId);
  return authority.kind === "person" ? refreshLiveActivity(deps, authority.personId) : null;
}

/**
 * Sends each of the person's phones what its activity should show now (ADR 0210 §3):
 * - content and an activity to reach (its broadcast channel, else its own token): an `update` when the content
 *   changed (at most one every `LIVE_ACTIVITY_UPDATE_EVERY_MS` unless the tone changed: a later refresh sends the
 *   rest), or the same again once `LIVE_ACTIVITY_RESEND_MS` old, so it never goes stale while it is right;
 * - content, none to reach, a push-to-start token and no start in `LIVE_ACTIVITY_RESTART_AFTER_MS`: a `start`, with
 *   the system's alert, on a broadcast channel opened for it when the phone takes one (iOS 18+, the addendum of
 *   2026-12-01), else asking for the activity's own token; only for long work while the person has no app open
 *   (`liveActivityStartable`, the addendum of 2026-12-07), else looked at again when it may be;
 * - nothing left and an activity to reach: an `update` saying "done"; `LIVE_ACTIVITY_LINGER_MS` later (at once if the
 *   person opened an app meanwhile), an `end` that takes it off; the activity is forgotten and its channel closed
 *   `LIVE_ACTIVITY_CHANNEL_GRACE_MS` on. Work that comes back before the end updates it.
 * A channel's activity past `LIVE_ACTIVITY_MAX_MS` has ended by itself: it is forgotten, its channel closed. A token or
 * channel Apple says is gone is cleared. Each write lands only on the row as read, so two refreshes at once send once;
 * what wasn't taken is written back (and a channel opened for it closed), and a failure that may pass is thrown for
 * the outbox to retry.
 */
export async function refreshLiveActivity(deps: LiveActivityDeps, userId: string) {
  const { db } = deps;
  const send = deps.push?.sendLiveActivity?.bind(deps.push);
  if (!send) return null;
  const devices = await db
    .select({ device: liveActivityDevices, userLocale: users.locale })
    .from(liveActivityDevices)
    .innerJoin(users, eq(users.id, liveActivityDevices.userId))
    .where(eq(liveActivityDevices.userId, userId));
  if (devices.length === 0) return null;
  const now = deps.now?.() ?? new Date();
  const state = await liveActivityStateOf(db, userId, now);
  // Read only when it decides something: a start, or the end of "done".
  const decides = devices.some(({ device }) => device.pushToStartToken || device.lastSent);
  const looking = decides ? await lookingNow(db, deps.presence, userId) : false;
  let sent = 0;
  let later: number | null = null;
  const retry: string[] = [];
  for (const { device, userLocale } of devices) {
    // The person's language (ADR 0122), else the one the phone registered.
    const locale = pushLocale(userLocale, device.locale);
    const plan = planOf(device, state, locale, now, looking);
    if (plan.kind === "later") later = Math.min(later ?? plan.at, plan.at);
    if (plan.kind === "later" || plan.kind === "none") continue;
    let { write, messages } = plan;
    // A start on a channel of its own when the phone takes one; with none opened, the activity's own token. On a
    // channel the server can update it from the first moment, so it goes stale only as an update does.
    let opened: string | null = null;
    if (plan.kind === "start" && device.broadcast) {
      const channel = await openLiveActivityChannel(
        db,
        deps.push,
        { appId: device.appId, sandbox: device.apnsSandbox },
        now,
      );
      if (!channel.ok && deps.log && Date.now() - channelWarnedAt >= LIVE_ACTIVITY_CHANNEL_WARN_MS) {
        channelWarnedAt = Date.now();
        deps.log.warn("Live Activity: Apple opened no broadcast channel, so the activity gets a token of its own", {
          error: channel.error,
          hint: "turn on Broadcast for the app (developer site › Identifiers › Push Notifications)",
        });
      }
      if (channel.ok) {
        opened = channel.channel;
        write = { ...write, channelId: opened };
        messages = messages.map(({ inputPushToken: _, ...m }) => ({
          ...m,
          inputPushChannel: channel.channel,
          staleDate: seconds(now.getTime() + LIVE_ACTIVITY_STALE_MS),
        }));
      }
    }
    const [claimed] = await db
      .update(liveActivityDevices)
      .set({ ...write, updatedAt: now })
      .where(unchanged(device))
      .returning();
    // Another refresh wrote it first: that one sends, and the channel opened here is never used.
    if (!claimed) {
      await releaseLiveActivityChannels(db, [opened], now);
      continue;
    }
    // A channel's activity that ended by itself: nothing to send, its channel closed.
    if (plan.kind === "drop" || plan.kind === "start") await releaseLiveActivityChannels(db, [plan.release], now);
    if (messages.length === 0) continue;
    let results: PushResult[];
    try {
      results = await send(messages);
    } catch (error) {
      await restore(db, claimed, device);
      await releaseLiveActivityChannels(db, [opened], now);
      throw error;
    }
    const gone = results.filter((r) => r.unregistered).map((r) => r.token);
    const failures = results.filter((r) => !r.ok && !r.unregistered);
    sent += results.filter((r) => r.ok).length;
    const last = results[results.length - 1];
    if (plan.kind === "start" && !last?.ok) {
      // Not started: as it was, and the channel opened for it closed.
      await restore(db, claimed, device);
      await releaseLiveActivityChannels(db, [opened], now);
    }
    if (gone.length > 0) {
      await forgetTokens(db, device.id, gone);
      // A channel Apple doesn't know any more: closed here too.
      await releaseLiveActivityChannels(db, gone, now);
    } else if (failures.length > 0 && plan.kind !== "start") {
      // Its last push (the end, after "done") didn't reach the phone: as it was, so the next refresh sends it again.
      if (!last?.ok) await restore(db, claimed, device);
    }
    for (const f of failures) if (f.retryable) retry.push(f.error ?? "not sent");
    // Ended: its channel stays a while for a phone that was away, then closes.
    if (plan.kind === "end" && last?.ok)
      await releaseLiveActivityChannels(db, [plan.release], new Date(now.getTime() + LIVE_ACTIVITY_CHANNEL_GRACE_MS));
    // Sent again before it goes stale, while there is something to show and an activity to show it with.
    if ((plan.kind === "update" || opened) && last?.ok)
      await queueLiveActivity(db, userId, LIVE_ACTIVITY_RESEND_MS, RESEND_WINDOW_MS);
    // "Done" shown: the end once it has stayed its while.
    if (plan.kind === "done" && last?.ok) later = Math.min(later ?? Infinity, now.getTime() + LIVE_ACTIVITY_LINGER_MS);
  }
  if (later !== null) await queueLiveActivity(db, userId, Math.max(later - now.getTime(), LIVE_ACTIVITY_DELAY_MS));
  if (retry.length > 0) throw new PushError(`Live Activity not delivered: ${retry.join("; ")}`, true);
  return { sent };
}

/** A plan that writes the row and sends; `release`: a channel nothing will listen on once it went. */
type Sending = { write: Partial<Device>; messages: LiveActivityMessage[]; release: string | null };

type Plan =
  | { kind: "none" }
  | { kind: "later"; at: number }
  | ({ kind: "start" | "update" | "done" | "end" | "drop" } & Sending);

/**
 * Whether what the person's activity would show may start one now (ADR 0210, addendum of 2026-12-07): a run of theirs
 * at work (not queued, not paused on its plan, not a request: a request rang as its own push) for
 * `LIVE_ACTIVITY_START_AFTER_MS`, while they have no app open. True; else when to look again (the first run that will
 * have worked long enough, or a moment on while they look); null when nothing there ever starts one by itself.
 */
export function liveActivityStartable(state: LiveActivityState, t: number, looking: boolean): true | number | null {
  const work = state.items.filter((i) => i.kind === "working" && i.step.kind !== "queued");
  if (work.length === 0) return null;
  const longSince = Math.min(...work.map((i) => i.since + LIVE_ACTIVITY_START_AFTER_MS));
  if (looking) return Math.max(longSince, t + LIVE_ACTIVITY_LOOKING_RECHECK_MS);
  return longSince <= t ? true : longSince;
}

/** Whether the person has an app open in any of their workspaces (a realtime connection): they are watching. */
async function lookingNow(db: Database, presence: LiveActivityDeps["presence"], userId: string): Promise<boolean> {
  if (!presence) return false;
  const orgs = await db
    .select({ orgId: organizationMembers.orgId })
    .from(organizationMembers)
    .where(eq(organizationMembers.userId, userId));
  for (const { orgId } of orgs) {
    try {
      if ((await presence.online(orgId)).includes(userId)) return true;
    } catch {
      // Presence that can't answer counts as nobody looking: the activity behaves as it did before.
    }
  }
  return false;
}

/** What one phone needs now; `looking`: the person has an app open (`lookingNow`). */
function planOf(device: Device, state: LiveActivityState, locale: PushLocale, now: Date, looking = false): Plan {
  const t = now.getTime();
  const apns = { ...(device.appId ? { topic: device.appId } : {}), ...(device.apnsSandbox ? { sandbox: true } : {}) };
  const content = (props: LiveActivityProps) => ({ name: LIVE_ACTIVITY_NAME, props: JSON.stringify(props) });
  const props = liveActivityProps(state, { locale, widgetsDir: device.widgetsDir, now });
  const last = parseProps(device.lastSent);
  // A channel's activity ends by itself 8 hours after its start: past that, nothing listens on its channel.
  const lapsed = device.channelId !== null && t - (device.startedAt?.getTime() ?? 0) >= LIVE_ACTIVITY_MAX_MS;
  const channel = lapsed ? null : device.channelId;
  // Where its activity is reached: its channel (a broadcast), else its own token.
  const via = channel
    ? { to: channel, channel: true as const }
    : device.activityToken
      ? { to: device.activityToken }
      : null;
  const forgotten = { activityId: null, activityToken: null, channelId: null, startedAt: null, lastSent: null };
  const drop: Plan = lapsed
    ? { kind: "drop", write: forgotten, messages: [], release: device.channelId }
    : { kind: "none" };
  if (!props) {
    if (!via) return drop;
    const doneProps = liveActivityDoneProps(last, locale);
    const base = { ...via, contentState: content(doneProps), timestamp: seconds(t), priority: 10 as const, apns };
    // Not "done" yet: it says so and stays a while, so work that comes back updates it (`LIVE_ACTIVITY_LINGER_MS`).
    if (last && last.tone !== "done" && !looking) {
      return {
        kind: "done",
        write: { lastSent: JSON.stringify(doneProps), lastSentAt: now },
        messages: [{ ...base, event: "update", staleDate: seconds(t + LIVE_ACTIVITY_STALE_MS) }],
        release: null,
      };
    }
    // "Done" shown long enough, or the person opened an app (they see it there): it ends and goes at once.
    const shownAt = device.lastSentAt?.getTime() ?? 0;
    if (last?.tone === "done" && !looking && t - shownAt < LIVE_ACTIVITY_LINGER_MS)
      return { kind: "later", at: shownAt + LIVE_ACTIVITY_LINGER_MS };
    return {
      kind: "end",
      write: { ...forgotten, lastSentAt: now },
      messages: [{ ...base, event: "end", dismissalDate: seconds(t) }],
      release: channel,
    };
  }
  const json = JSON.stringify(props);
  if (via) {
    const sentAt = device.lastSentAt?.getTime() ?? null;
    const due = json !== device.lastSent || sentAt === null || t - sentAt >= LIVE_ACTIVITY_RESEND_MS;
    if (!due) return { kind: "none" };
    if (sentAt !== null && last?.tone === props.tone && t - sentAt < LIVE_ACTIVITY_UPDATE_EVERY_MS)
      return { kind: "later", at: sentAt + LIVE_ACTIVITY_UPDATE_EVERY_MS };
    return {
      kind: "update",
      write: { lastSent: json, lastSentAt: now },
      messages: [
        {
          ...via,
          event: "update",
          contentState: { name: LIVE_ACTIVITY_NAME, props: json },
          timestamp: seconds(t),
          staleDate: seconds(t + LIVE_ACTIVITY_STALE_MS),
          // A request waiting for the person: now. Plain progress: when it suits the phone's battery.
          priority: props.tone === "waiting" ? 10 : 5,
          apns,
        },
      ],
      release: null,
    };
  }
  if (!device.pushToStartToken) return drop;
  // A start whose activity's token never came back: not again for a while.
  if (!lapsed && device.startedAt && t - device.startedAt.getTime() < LIVE_ACTIVITY_RESTART_AFTER_MS)
    return { kind: "none" };
  // Only long work the person isn't watching starts one; otherwise looked at again when it may.
  const may = liveActivityStartable(state, t, looking);
  if (may !== true) return may === null || lapsed ? drop : { kind: "later", at: may };
  const lead = props.agents[0];
  const body = [lead?.step, lead?.where].filter(Boolean).join(" · ");
  return {
    kind: "start",
    write: { ...forgotten, startedAt: now, lastSent: json, lastSentAt: now },
    messages: [
      {
        to: device.pushToStartToken,
        event: "start",
        contentState: { name: LIVE_ACTIVITY_NAME, props: json },
        timestamp: seconds(t),
        staleDate: seconds(t + LIVE_ACTIVITY_START_STALE_MS),
        alert: { title: clip(props.headline, 80), body: clip(body || props.headline, 180) },
        attributesType: LIVE_ACTIVITY_ATTRIBUTES,
        attributes: { url: props.url },
        inputPushToken: true,
        priority: 10,
        apns,
      },
    ],
    release: lapsed ? device.channelId : null,
  };
}

/** The row as it was before a send nobody took, if nothing else wrote it since. */
async function restore(db: Database, claimed: Device, before: Device) {
  await db
    .update(liveActivityDevices)
    .set({
      activityId: before.activityId,
      activityToken: before.activityToken,
      channelId: before.channelId,
      startedAt: before.startedAt,
      lastSent: before.lastSent,
      lastSentAt: before.lastSentAt,
      updatedAt: new Date(),
    })
    .where(unchanged(claimed));
}

/**
 * Apple says these tokens or channels reach nothing any more: the activity is gone (its token, its channel), or the
 * app can't be started with it (its push-to-start token).
 */
async function forgetTokens(db: Database, id: string, tokens: string[]) {
  // Hex tokens and base64 channel ids only (the senders answer anything else as gone before it leaves): a Postgres
  // array literal as is.
  const list = `{${tokens.filter((t) => /^[A-Za-z0-9+/=]+$/.test(t)).join(",")}}`;
  const t = liveActivityDevices;
  const lost = sql`(${t.activityToken} = any(${list}::text[]) or ${t.channelId} = any(${list}::text[]))`;
  await db
    .update(t)
    .set({
      activityId: sql`case when ${lost} then null else ${t.activityId} end`,
      lastSent: sql`case when ${lost} then null else ${t.lastSent} end`,
      activityToken: sql`case when ${lost} then null else ${t.activityToken} end`,
      startedAt: sql`case when ${t.channelId} = any(${list}::text[]) then null else ${t.startedAt} end`,
      channelId: sql`case when ${lost} then null else ${t.channelId} end`,
      pushToStartToken: sql`case when ${t.pushToStartToken} = any(${list}::text[]) then null else ${t.pushToStartToken} end`,
      updatedAt: new Date(),
    })
    .where(eq(t.id, id));
}
