import { and, type Database, desc, type Executor, eq, gte, inArray, isNotNull, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { clockHour, formatDate } from "@agenteschat/i18n/format";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { zonedParts } from "../cron";
import { callAskOf } from "../notices";
import { enqueue } from "../outbox";
import { runState } from "../run-state";
import { type AgentRun, type LongWait, longWaitOf } from "../runs";
import { renewalWhen } from "../usage-pause";
import { callAskBehind } from "./asked";
import { CALL_WAIT_JOB } from "./calls";
import { workChannels } from "./seats";
import { callScreenOffJob } from "./tools";

const { agentRuns, agentRunSteps, messages, organizationMembers } = schema;

/** What `longWaitOf` reads of a run, without opening its transcript. */
const parked = {
  status: agentRuns.status,
  waitingMachineId: agentRuns.waitingMachineId,
  transcript: sql<AgentRun["transcript"]>`${runState}`,
};

const isAskOf = (agentId: string) =>
  and(eq(messages.authorAgentId, agentId), sql`${messages.meta}->'notice'->>'kind' = 'call_ask'`);

/**
 * A run just parked, or work asked out loud just joined one that is: when it waits for long (`longWaitOf`), the call its
 * newest ask came from hears why (`call.wait`), once for each thing it waits on, and a screen its work opened there leaves the tile. True when
 * something was queued.
 */
export async function callWorkWaits(db: Database, runId: string, now = new Date()) {
  const [run] = await db
    .select({
      ...parked,
      orgId: agentRuns.orgId,
      agentId: agentRuns.agentId,
      triggerMessageId: agentRuns.triggerMessageId,
      pending: agentRuns.pendingMessageIds,
      waitId: sql<string | null>`coalesce(${runState}->'waitingForBrain'->>'waitId', ${runState}->'outage'->>'waitId')`,
    })
    .from(agentRuns)
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.background, false)));
  const wait = run && longWaitOf(run, now);
  if (!wait) return false;
  const read = await db
    .select({ ids: sql<string[]>`${agentRunSteps.data}->'steeredMessageIds'` })
    .from(agentRunSteps)
    .where(
      and(eq(agentRunSteps.runId, runId), sql`jsonb_typeof(${agentRunSteps.data}->'steeredMessageIds') = 'array'`),
    );
  const [newest] = await db
    .select({ id: messages.id, meta: messages.meta })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, run.orgId),
        inArray(messages.id, [run.triggerMessageId, ...run.pending, ...read.flatMap((r) => r.ids)]),
        isAskOf(run.agentId),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  const ask = callAskOf(newest?.meta) ?? (await callAskBehind(db, run));
  if (!ask) return false;
  const at = { orgId: run.orgId, callId: ask.callId, agentId: run.agentId, runId };
  await enqueue(db, {
    orgId: run.orgId,
    kind: CALL_WAIT_JOB,
    payload: { callId: ask.callId, agentId: run.agentId, runId, ...(ask.personId ? { personId: ask.personId } : {}) },
    dedupeKey: `${CALL_WAIT_JOB}:${newest?.id ?? run.triggerMessageId}:${wait.on}`,
    maxAttempts: 3,
  });
  await enqueue(db, callScreenOffJob({ ...at, wait: run.waitId ?? "wait" }, now));
  return true;
}

/** What the run's work waits on now, for `call.wait`: null once it went on. */
export async function runWaitNow(db: Executor, runId: string, now = new Date()) {
  const [run] = await db.select(parked).from(agentRuns).where(eq(agentRuns.id, runId));
  return run ? longWaitOf(run, now) : null;
}

/** What work asked of the agent out loud in this call waits on now; null when none of it is parked for long. */
export async function callWorkWait(
  db: Executor,
  call: { id: string; orgId: string; startedAt: Date },
  agentId: string,
  now = new Date(),
): Promise<LongWait | null> {
  const runs = await db
    .select(parked)
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, call.orgId),
        inArray(agentRuns.channelId, await workChannels(db, call.id, agentId)),
        eq(agentRuns.agentId, agentId),
        eq(agentRuns.status, "waiting_input"),
        eq(agentRuns.background, false),
        sql`exists (select 1 from ${messages} where ${and(
          eq(messages.orgId, call.orgId),
          gte(messages.createdAt, call.startedAt),
          sql`(${messages.id} = ${agentRuns.triggerMessageId} or ${messages.id} = any(${agentRuns.pendingMessageIds}))`,
          isAskOf(agentId),
          sql`${messages.meta}->'notice'->'refs'->>'callId' = ${call.id}`,
        )})`,
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(5);
  for (const run of runs) {
    const wait = longWaitOf(run, now);
    if (wait) return wait;
  }
  return null;
}

/** The person's own time zone in the workspace, never its default: null when nobody knows it. */
export async function ownZone(db: Executor, orgId: string, userId: string | null) {
  if (!userId) return null;
  const [row] = await db
    .select({ zone: organizationMembers.timezone })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.orgId, orgId),
        eq(organizationMembers.userId, userId),
        isNotNull(organizationMembers.timezone),
      ),
    );
  return row?.zone ?? null;
}

/**
 * When a wait ends, as someone says it: "at 3:00 PM" today, "Friday at 3:00 PM" this week, else the date, in `zone`;
 * "in 2 hours" when no zone is known. A budget renews on a day, whatever the zone. "" when nobody knows.
 */
export function waitWhen(locale: AppLocale, wait: LongWait, zone: string | null, now = new Date()) {
  if (!wait.until) return "";
  if (wait.on === "budget") return renewalWhen(locale, wait.until);
  const at = new Date(wait.until);
  if (!zone) {
    const minutes = Math.round((at.getTime() - now.getTime()) / 60_000);
    const [n, unit] =
      minutes < 60
        ? ([minutes, "minute"] as const)
        : minutes < 36 * 60
          ? ([Math.round(minutes / 60), "hour"] as const)
          : ([Math.round(minutes / 1440), "day"] as const);
    return new Intl.RelativeTimeFormat(locale, { numeric: "always" }).format(n, unit);
  }
  const dayOf = (d: Date) => {
    const p = zonedParts(d, zone);
    return Date.UTC(p.year, p.month - 1, p.day) / 86_400_000;
  };
  const ahead = dayOf(at) - dayOf(now);
  const time = formatDate(locale, at, { hour: clockHour(locale), minute: "2-digit", timeZone: zone });
  if (ahead <= 0) return serverText(locale, "chat.usageWhen.at", { time });
  if (ahead < 7)
    return serverText(locale, "chat.usageWhen.on", {
      day: formatDate(locale, at, { weekday: "long", timeZone: zone }),
      time,
    });
  return serverText(locale, "chat.usageWhen.date", {
    date: formatDate(locale, at, { day: "numeric", month: "long", timeZone: zone }),
  });
}

/** The one line the agent says in the call: what its work waits on, and when it goes on. */
export function waitLine(locale: AppLocale, wait: LongWait, zone: string | null, now = new Date()) {
  if (wait.on === "ai") return serverText(locale, "call.spoken.noAi");
  const when = waitWhen(locale, wait, zone, now);
  return serverText(locale, `call.spoken.wait.${wait.on}${when ? "At" : ""}`, when ? { when } : {});
}

const WHY = {
  plan: "your plan is at its limit",
  budget: "your budget for the month is used up",
  computer: "your computer isn't available",
  provider: "the AI you work with isn't answering",
  ai: "you have no AI to work with",
};

/** What the talker reads while work asked in the call waits: the truth to tell, so it never promises it is on it. */
export function waitNote(wait: LongWait, zone: string | null, now = new Date()) {
  const ends =
    wait.on === "ai"
      ? "The chat shows what's missing: it goes on once someone puts that right"
      : `It goes on by itself ${waitWhen("en", wait, zone, now) || "once that changes"}`;
  return `What they asked you to do in this call can't go on now: ${WHY[wait.on]}. ${ends}, and you tell them when it is done. Asked about it, or for it again, say that in a few words: never say you are on it, never promise it sooner, and don't hand it over again.`;
}
