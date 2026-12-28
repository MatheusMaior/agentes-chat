import { type Database, rowsOf, schema, sql } from "@agenteschat/db";
import { ownsAgentSql } from "./audience";
import { personAgentDmKey } from "./dms";
import { maySql } from "./permissions";
import { openOrg } from "./standing";
import { TEAM_WEEK_CARD } from "./team-week";

/**
 * How each agent's work went (P4 of the right hand's proposals): once a week, with no model call, its numbers against
 * its own four weeks before. A measure far off that usual becomes one row on its owner's next card from the right hand,
 * whose button asks the right hand for a change to its instructions or settings. Its page shows the same numbers.
 */

const { agentQualityWeeks, outbox } = schema;

export const AGENT_QUALITY_JOB = "agent_quality.week";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
/** The weeks before the measured one that make its usual. */
const USUAL_WEEKS = 4;
/** A usual needs this many of those weeks with work: a newer agent has none yet, and nothing is flagged. */
const USUAL_MIN_WEEKS = 2;
/** Flags one card shows at most. */
const ROWS_SHOWN = 3;
const ENQUEUE_BATCH = 1000;
/** Delay between consecutive agents queued in the weekly pass so they don't stampede the database together. */
export const AGENT_QUALITY_STAGGER_MS = 5_000;

export interface QualityNumbers {
  /** Runs done and failed. A run a person stopped, or a restart cut, is neither. */
  runs: number;
  failed: number;
  /** The median time from a run's start to its end, of the ones done. Null: none done. */
  replySeconds: number | null;
  approvalsAsked: number;
  approvalsRefused: number;
  /** Bad outcomes besides refused approvals (`context/outcomes.ts`): a task reopened, a merge reverted, CI failed. */
  setbacks: number;
  /** People asking it to redo its work, in the conversation it answered in (`REDO`). */
  redoAsks: number;
  costNanoUsd: number;
  /** Tasks it moved to done. */
  tasksClosed: number;
}

export const QUALITY_MEASURES = ["redo", "failed", "slow", "refused", "setbacks", "cost"] as const;
export type QualityMeasure = (typeof QUALITY_MEASURES)[number];

/** A measure far off the agent's usual, and what the right hand is asked to change for it. */
export interface QualityFlag {
  measure: QualityMeasure;
  /** In the measure's unit: a count a week (redo, setbacks), a percent (failed, refused), seconds, nano-dollars. */
  now: number;
  usual: number;
  fix: "instructions" | "settings";
}

const pct = (part: number, whole: number) => (whole > 0 ? (100 * part) / whole : null);

/** A measure's value in a week, or null where the week has nothing to measure it by. */
export function measureOf(n: QualityNumbers, m: QualityMeasure): number | null {
  const worked = n.runs + n.failed > 0;
  switch (m) {
    case "redo":
      return worked ? n.redoAsks : null;
    case "setbacks":
      return worked ? n.setbacks : null;
    case "failed":
      return pct(n.failed, n.runs + n.failed);
    case "refused":
      return pct(n.approvalsRefused, n.approvalsAsked);
    case "slow":
      return n.replySeconds;
    case "cost":
      return n.tasksClosed > 0 ? n.costNanoUsd / n.tasksClosed : null;
  }
}

/**
 * When a week's value is an outlier: at least `min`, at least twice the usual and at least `gap` above it, and the week
 * has `enough` of what it is measured over. Each in the measure's unit.
 */
const RULES: Record<
  QualityMeasure,
  { min: number; gap: number; enough: (n: QualityNumbers) => boolean; fix: QualityFlag["fix"] }
> = {
  redo: { min: 3, gap: 2, enough: () => true, fix: "instructions" },
  setbacks: { min: 3, gap: 2, enough: () => true, fix: "instructions" },
  refused: { min: 25, gap: 20, enough: (n) => n.approvalsRefused >= 2, fix: "instructions" },
  failed: { min: 20, gap: 15, enough: (n) => n.failed >= 3, fix: "settings" },
  slow: { min: 120, gap: 120, enough: (n) => n.runs >= 5, fix: "settings" },
  // Nano-dollars: under $0.50 a task, or up by less than $0.25, is not worth a line.
  cost: { min: 500_000_000, gap: 250_000_000, enough: (n) => n.tasksClosed >= 2, fix: "settings" },
};

/** The measure's usual over the weeks before (newest first), or null with too few weeks to tell. */
export function usualOf(before: QualityNumbers[], m: QualityMeasure): number | null {
  const values = before.flatMap((n) => {
    const v = measureOf(n, m);
    return v == null ? [] : [v];
  });
  return values.length >= USUAL_MIN_WEEKS ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/** The measure furthest off its usual this week, past its rule; null when the agent worked as it usually does. */
export function qualityFlag(now: QualityNumbers, before: QualityNumbers[]): QualityFlag | null {
  let best: { flag: QualityFlag; score: number } | null = null;
  for (const measure of QUALITY_MEASURES) {
    const rule = RULES[measure];
    const value = measureOf(now, measure);
    const usual = usualOf(before, measure);
    if (value == null || usual == null || !rule.enough(now)) continue;
    if (value < rule.min || value < 2 * usual || value - usual < rule.gap || value <= usual) continue;
    const score = value / Math.max(usual, rule.gap / 2, 1e-9);
    if (!best || score > best.score)
      best = { flag: { measure, now: Math.round(value), usual: Math.round(usual), fix: rule.fix }, score };
  }
  return best?.flag ?? null;
}

/**
 * "Redo" in the languages the app speaks: a cheap rule on a person's message right after the agent's in the same
 * conversation. Postgres ARE, matched case-insensitively.
 * ponytail: a word list, so "de novo" in passing counts too; compared with the agent's own usual, that noise cancels.
 * The memory's correction judge is the upgrade if it misfires.
 */
const REDO = [
  "\\mredo\\M|\\mdo it (again|over)\\M|\\mtry again\\M|\\mstart over\\M",
  "\\mrefa(z|ça|zer|zendo|ca)\\M|\\mde novo\\M|\\moutra vez\\M|\\mnovamente\\M",
  "\\mreh(az|acer|azlo)\\M|\\motra vez\\M|\\mde nuevo\\M",
  "\\mrefai(s|re|tes)\\M|\\mrecommence|\\mencore une fois\\M",
  "\\mnochmal\\M|\\mnoch einmal\\M|\\mneu machen\\M",
  "\\mrifa(i|re|llo)\\M|\\mdi nuovo\\M|\\mriprova",
  "\\mopnieuw\\M|\\mnog een keer\\M",
  "\\mjeszcze raz\\M|\\mod nowa\\M|\\mpopraw(|ić|cie)\\M",
  "переделай|переделать|ещё раз|еще раз|заново",
  "tekrar yap|yeniden yap|baştan",
  "\\mulangi\\M|\\mbuat ulang\\M|\\mcoba lagi\\M",
  "やり直|もう一度|作り直|重做|再做一次|重新做|다시 해|다시 만들|다시 작성",
].join("|");

const num = (v: unknown) => (v == null ? 0 : Number(v));

/** Its numbers in each of `weeks` weeks of seven days ending at `end`, the latest first. */
export async function qualityWeeks(
  db: Database,
  orgId: string,
  agentId: string,
  end: Date,
  weeks = USUAL_WEEKS + 1,
): Promise<QualityNumbers[]> {
  const to = sql`${end.toISOString()}::timestamptz`;
  const from = sql`${new Date(end.getTime() - weeks * WEEK_MS).toISOString()}::timestamptz`;
  const week = (at: unknown) => sql`floor(extract(epoch from (${to} - ${at})) / ${WEEK_MS / 1000})::int`;
  const [runs, approvals, setbacks, cost, closed, redo] = await Promise.all([
    db.execute(sql`select ${week(sql`r.created_at`)} as w,
        count(*) filter (where r.status = 'done') as runs,
        count(*) filter (where r.status = 'failed' and coalesce(r.error, '') !~ '(interrupted|canceled)') as failed,
        percentile_cont(0.5) within group (order by extract(epoch from (r.finished_at - r.created_at)))
          filter (where r.status = 'done' and r.finished_at is not null) as reply
      from agent_runs r
      where r.org_id = ${orgId} and r.agent_id = ${agentId} and r.created_at >= ${from} and r.created_at < ${to}
      group by 1`),
    db.execute(sql`select ${week(sql`created_at`)} as w, count(*) as asked,
        count(*) filter (where status = 'refused') as refused
      from approvals where org_id = ${orgId} and agent_id = ${agentId} and created_at >= ${from} and created_at < ${to}
      group by 1`),
    db.execute(sql`select ${week(sql`created_at`)} as w, count(*) as n from outcomes
      where org_id = ${orgId} and agent_id = ${agentId} and polarity = 'negative' and kind <> 'approval_refused'
        and created_at >= ${from} and created_at < ${to}
      group by 1`),
    db.execute(sql`select ${week(sql`created_at`)} as w, coalesce(sum(cost_nano_usd), 0) as n from usage_records
      where org_id = ${orgId} and agent_id = ${agentId} and created_at >= ${from} and created_at < ${to}
      group by 1`),
    db.execute(sql`select ${week(sql`e.at`)} as w, count(*) as n from issues i
      join issue_assignees ia on ia.issue_id = i.id and ia.assignee_type = 'agent' and ia.assignee_id = ${agentId}
      cross join lateral (select e.created_at as at from issue_activity e
        where e.issue_id = i.id and e.event = 'status_changed' and e.author_type = 'agent'
          and e.data->>'to' = 'done' and e.created_at >= ${from} and e.created_at < ${to}
        order by e.created_at desc limit 1) e
      where i.org_id = ${orgId} and i.status = 'done' and i.updated_at >= ${from}
      group by 1`),
    // A person's message whose message before it, in the same conversation and thread, is this agent's.
    // Materialize the agent's channels and person messages first so Postgres filters out agent replies
    // before evaluating the 12-language REDO regex.
    db.execute(sql`with agent_channels as materialized (
        select distinct r.channel_id from agent_runs r
        where r.org_id = ${orgId} and r.agent_id = ${agentId}
          and r.created_at >= ${from} and r.created_at < ${to}
      ),
      person_messages as materialized (
        select m.org_id, m.channel_id, m.thread_id, m.created_at, m.body
        from messages m
        join agent_channels c on c.channel_id = m.channel_id
        where m.org_id = ${orgId} and m.author_type = 'person' and m.deleted_at is null
          and m.created_at >= ${from} and m.created_at < ${to}
      )
      select ${week(sql`m.created_at`)} as w, count(*) as n
      from person_messages m
      cross join lateral (select p.author_agent_id from messages p
        where p.org_id = m.org_id and p.channel_id = m.channel_id and p.thread_id is not distinct from m.thread_id
          and p.deleted_at is null and p.created_at < m.created_at and p.created_at >= ${from}
        order by p.created_at desc limit 1) prev
      where m.body ~* ${REDO} and prev.author_agent_id = ${agentId}
      group by 1`),
  ]);
  const out: QualityNumbers[] = Array.from({ length: weeks }, () => ({
    runs: 0,
    failed: 0,
    replySeconds: null,
    approvalsAsked: 0,
    approvalsRefused: 0,
    setbacks: 0,
    redoAsks: 0,
    costNanoUsd: 0,
    tasksClosed: 0,
  }));
  const each = <T extends { w: number | string }>(rows: unknown, put: (n: QualityNumbers, r: T) => void) => {
    for (const r of rowsOf<T>(rows as never)) {
      const n = out[Number(r.w)];
      if (n) put(n, r);
    }
  };
  each<{ w: number; runs: unknown; failed: unknown; reply: unknown }>(runs, (n, r) => {
    n.runs = num(r.runs);
    n.failed = num(r.failed);
    n.replySeconds = r.reply == null ? null : Math.round(Number(r.reply));
  });
  each<{ w: number; asked: unknown; refused: unknown }>(approvals, (n, r) => {
    n.approvalsAsked = num(r.asked);
    n.approvalsRefused = num(r.refused);
  });
  each<{ w: number; n: unknown }>(setbacks, (n, r) => {
    n.setbacks = num(r.n);
  });
  each<{ w: number; n: unknown }>(cost, (n, r) => {
    n.costNanoUsd = num(r.n);
  });
  each<{ w: number; n: unknown }>(closed, (n, r) => {
    n.tasksClosed = num(r.n);
  });
  each<{ w: number; n: unknown }>(redo, (n, r) => {
    n.redoAsks = num(r.n);
  });
  return out;
}

/**
 * What the agent's page shows: its numbers of the last seven days, each measure's value in them (`now`) and its usual
 * over the four weeks before, rounded as the card words them.
 */
export async function agentPerformance(db: Database, orgId: string, agentId: string, end = new Date()) {
  const [first, ...before] = await qualityWeeks(db, orgId, agentId, end);
  const week = first as QualityNumbers;
  const each = (value: (m: QualityMeasure) => number | null) =>
    Object.fromEntries(
      QUALITY_MEASURES.map((m) => {
        const v = value(m);
        return [m, v == null ? null : Math.round(v)];
      }),
    ) as Record<QualityMeasure, number | null>;
  return {
    week,
    now: each((m) => measureOf(week, m)),
    usual: each((m) => usualOf(before, m)),
    flag: qualityFlag(week, before),
  };
}

// --- The weekly pass -----------------------------------------------------------------------------------------

/** The UTC Monday at or before `at`, as `YYYY-MM-DD`: the end of the week the pass measures. */
export function qualityWeekOf(at: Date) {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

const jobKey = (agentId: string, week: string) => `${AGENT_QUALITY_JOB}:${agentId}:${week}`;

/**
 * Queues one job per agent that worked in the week that ended last Monday and has no measure of it yet, in open
 * workspaces. Runs on the right hand's tick: an agent comes back only until its job is queued or its week is kept.
 */
export async function enqueueAgentQuality(db: Database, now = new Date(), staggerMs = AGENT_QUALITY_STAGGER_MS) {
  const week = qualityWeekOf(now);
  const end = new Date(`${week}T00:00:00Z`);
  const due = rowsOf<{ org_id: string; id: string }>(
    await db.execute(sql`select a.org_id, a.id from agents a
      join organizations on organizations.id = a.org_id and ${openOrg}
      where a.builtin is null and a.archived_at is null and a.deleted_at is null
        and exists (select 1 from agent_runs r where r.org_id = a.org_id and r.agent_id = a.id
          and r.created_at >= ${new Date(end.getTime() - WEEK_MS).toISOString()}::timestamptz
          and r.created_at < ${end.toISOString()}::timestamptz)
        and not exists (select 1 from agent_quality_weeks q where q.agent_id = a.id and q.week = ${week}::date)
        and not exists (select 1 from outbox o where o.dedupe_key = ${`${AGENT_QUALITY_JOB}:`} || a.id::text || ${`:${week}`})
      order by a.org_id, a.id`),
  );
  let queued = 0;
  for (let i = 0; i < due.length; i += ENQUEUE_BATCH) {
    const rows = await db
      .insert(outbox)
      .values(
        due.slice(i, i + ENQUEUE_BATCH).map((a, offset) => ({
          orgId: a.org_id,
          kind: AGENT_QUALITY_JOB,
          payload: { agentId: a.id, week },
          dedupeKey: jobKey(a.id, week),
          nextAttemptAt: new Date(now.getTime() + (i + offset) * staggerMs),
          maxAttempts: 3,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: outbox.id });
    queued += rows.length;
  }
  return queued;
}

/** The job: measures one agent's week and keeps it, with its flag when one measure is far off its usual. */
export async function measureAgentQuality(db: Database, orgId: string, payload: { agentId?: unknown; week?: unknown }) {
  const agentId = typeof payload.agentId === "string" ? payload.agentId : null;
  const week = typeof payload.week === "string" && /^\d{4}-\d{2}-\d{2}$/.test(payload.week) ? payload.week : null;
  if (!agentId || !week) return null;
  const [now, ...before] = await qualityWeeks(db, orgId, agentId, new Date(`${week}T00:00:00Z`));
  if (!now) return null;
  const flag = qualityFlag(now, before);
  await db
    .insert(agentQualityWeeks)
    .values({ orgId, agentId, week, numbers: { ...now }, flag: flag ? { ...flag } : null })
    .onConflictDoNothing();
  return flag;
}

// --- On the card ---------------------------------------------------------------------------------------------

/** A flag as a row of the right hand's card, about one agent its reader answers for. */
export type QualityRow = { id: string; kind: "quality"; agentId: string } & QualityFlag;

const isFlag = (f: unknown): f is QualityFlag =>
  !!f &&
  typeof f === "object" &&
  (QUALITY_MEASURES as readonly unknown[]).includes((f as QualityFlag).measure) &&
  typeof (f as QualityFlag).now === "number" &&
  typeof (f as QualityFlag).usual === "number";

/**
 * The flags of the last week about agents this person owns (an agent with no owner: its administrators'), each once:
 * one already on a card of theirs is not shown again. Cost only to who may see usage.
 */
export async function qualityRows(
  db: Database,
  w: { orgId: string; userId: string; rightHandId: string; end: Date },
): Promise<QualityRow[]> {
  const user = sql`${w.userId}::text`;
  const rows = rowsOf<{ agent_id: string; week: string; flag: unknown }>(
    await db.execute(sql`select q.agent_id, q.week::text as week, q.flag from agent_quality_weeks q
      join agents a on a.id = q.agent_id and a.archived_at is null and a.deleted_at is null
      where q.org_id = ${w.orgId} and q.flag is not null
        and q.created_at >= ${new Date(w.end.getTime() - WEEK_MS - DAY_MS).toISOString()}::timestamptz
        and q.created_at < ${w.end.toISOString()}::timestamptz
        and (${ownsAgentSql("a", user)} or (a.owner_user_id is null and a.owner_role_id is null
          and ${maySql(w.orgId, user, "administrator")}))
        and (q.flag->>'measure' <> 'cost' or ${maySql(w.orgId, user, "view_usage")})
        and not exists (select 1 from messages m where m.org_id = q.org_id and m.author_agent_id = ${w.rightHandId}
          and m.channel_id = (select id from channels where org_id = ${w.orgId}
            and dm_key = ${personAgentDmKey(w.userId, w.rightHandId)})
          and m.created_at >= q.created_at and m.meta->'actionCard'->>'kind' = ${TEAM_WEEK_CARD}
          and m.meta->'actionCard'->'moreRows' @> jsonb_build_array(jsonb_build_object('id',
            'quality:' || q.agent_id::text || ':' || q.week::text)))
      order by q.created_at limit ${ROWS_SHOWN}`),
  );
  return rows.flatMap((r) =>
    isFlag(r.flag)
      ? [
          {
            id: `quality:${r.agent_id}:${r.week}`,
            kind: "quality" as const,
            agentId: r.agent_id,
            measure: r.flag.measure,
            now: r.flag.now,
            usual: r.flag.usual,
            fix: r.flag.fix === "settings" ? ("settings" as const) : ("instructions" as const),
          },
        ]
      : [],
  );
}
