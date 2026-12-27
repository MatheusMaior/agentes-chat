import { and, type Database, type Executor, eq, rowsOf, schema, sql } from "@agenteschat/db";
import { agentsByHandle, requireAgentManager } from "./agents";
import { dashboardSeerSql } from "./dashboards/access";
import { clientFor, type DatabaseDeps, dbGrants, isServerDatabase, loadDbConnection } from "./databases/connections";
import { guardSql, runGuarded } from "./databases/guard";
import { agentDatabasePolicies } from "./databases/policies";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { parseNumber } from "./format";
import { can, getMembership } from "./organizations";
import { channelReaderSql } from "./task-access";
import type { WorkspaceAction } from "./workspace-actions";

/**
 * The two or three numbers that tell one person their week went well (`workspace_kpis`). Each points at a number the
 * workspace already has: a widget's, the number a routine's report gives after a word, or a read-only database query
 * under an agent's rules (ADR 0039). The right hand reads them at the slot of that person's card, compares each with
 * the week before and leads the card with them. Every number here is read from a source by rule, never by a model.
 */

const { workspaceKpis, dbQueries } = schema;

/** A person names this many at most: past that it is a dashboard, not what tells them the week went well. */
export const KPI_MAX = 3;
/** A move this large on the week before (in percent) is news on a day's card too. */
export const KPI_SHARP_PCT = 20;
/** Database readings kept per number: two weeks of daily cards and then some. */
const READINGS_KEPT = 16;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
/** The week before's number may be this much older than exactly a week: a day missed is still last week. */
const BEFORE_SLACK_MS = 3 * DAY_MS;

export type KpiSourceKind = "widget" | "routine" | "database";

/** Where a number's row opens: the widget's board, the conversation of a routine's report, or the agent that reads it. */
export type KpiPlace =
  | { to: "board"; dashboardId: string }
  | { to: "channel"; channelId: string }
  | { to: "dm"; agentId: string; channelId: string }
  | { to: "agent"; agentId: string };

export interface KpiNumber {
  value: number;
  /** A currency before it ("R$", "$"). */
  prefix?: string;
  /** After it ("%"). */
  suffix?: string;
}

/** One number as it reads at a slot, with the week before's. */
export interface KpiReading extends KpiNumber {
  kpiId: string;
  name: string;
  before: number | null;
  /** In percent on the week before, rounded; null with no week before, or when it was zero. */
  change: number | null;
  higherIsBetter: boolean;
  place: KpiPlace | null;
}

type KpiRow = typeof workspaceKpis.$inferSelect;

/** What Undo puts back: a number as the person named it, its readings left out. */
type KpiSnapshot = Pick<
  KpiRow,
  "name" | "sourceKind" | "sourceId" | "label" | "agentId" | "database" | "query" | "higherIsBetter" | "position"
>;

// --- Reading a number out of what a source shows ---------------------------------------------------------------

/** Lowercase, no accents, words split on anything else: how a label is told the same as what a source wrote. */
const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const sameLabel = (a: string, b: string) => {
  const [x, y] = [plain(a), plain(b)];
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
};

/** A number token: thousands grouped by ".", ",", or a space, then maybe decimals; or plain digits with decimals. */
const NUMBER_TOKEN = /\d{1,3}(?:[.,   ]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?/u;

const CURRENCY = "R\\$|US\\$|\\$|€|£|¥|₹";
const CURRENCY_BEFORE = new RegExp(`(${CURRENCY})\\s?[-−]?$`, "u");
/** A minus touching the number or its currency ("-300", "-R$ 300", "R$ -300"), not a dash between words ("Vendas - 300"). */
const MINUS_BEFORE = new RegExp(`(?:^|[\\s:(])[-−](?:(?:${CURRENCY})\\s?)?$|(?:${CURRENCY})\\s?[-−]$`, "u");
/** Past this a line is no report's "label: number": reading it char by char would stall the card. */
const LINE_MAX = 2_000;

/**
 * The first number after `label` on the same line of `text` (a report's "Vendas: R$ 18.400" for "vendas"), with the
 * currency right before it or the "%" right after. Null when the label isn't there or no number follows it.
 */
export function numberAfter(text: string, label: string): KpiNumber | null {
  const want = plain(label);
  if (!want) return null;
  for (const whole of text.split("\n")) {
    if (!plain(whole).includes(want)) continue;
    const line = whole.slice(0, LINE_MAX);
    // Where the label ends on this line, in the line's own characters: each one read plain, in order.
    let seen = "";
    let end = -1;
    for (let i = 0; i < line.length && end < 0; i++) {
      seen = plain(line.slice(0, i + 1));
      if (
        (seen === want || seen.endsWith(` ${want}`)) &&
        (i + 1 === line.length || !/[\p{L}\p{N}]/u.test(line[i + 1] ?? ""))
      )
        end = i + 1;
    }
    if (end < 0) continue;
    const rest = line.slice(end);
    const m = NUMBER_TOKEN.exec(rest);
    if (!m || m.index > 60) continue;
    const parsed = parseNumber(m[0]);
    if (parsed === null) continue;
    const lead = rest.slice(Math.max(0, m.index - 6), m.index);
    const before = lead.match(CURRENCY_BEFORE)?.[1];
    const value = MINUS_BEFORE.test(lead) ? -parsed : parsed;
    const after = /^\s?%/.test(rest.slice(m.index + m[0].length));
    return { value, ...(before ? { prefix: before } : {}), ...(after ? { suffix: "%" } : {}) };
  }
  return null;
}

type Spec = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown) => (typeof v === "string" ? v : "");
const affixes = (o: Spec) => ({
  ...(text(o.prefix) ? { prefix: text(o.prefix) } : {}),
  ...(text(o.suffix) ? { suffix: text(o.suffix) } : {}),
});

/**
 * The one number a widget shows (`@agenteschat/ui/widgets/spec`): a KPI's value, a goal's percent, a trend's latest
 * value, or the item, row or bar named `label`. Null for a widget of words, or when nothing goes by that name.
 */
export function widgetNumber(spec: Spec | null | undefined, label: string): KpiNumber | null {
  if (!spec) return null;
  const named = (list: unknown, key: "label" | "text" = "label") =>
    (Array.isArray(list) ? (list as Spec[]) : []).find((r) => sameLabel(text(r?.[key]), label));
  switch (spec.kind) {
    case "kpi": {
      const value = num(spec.value);
      return value === null ? null : { value, ...affixes(spec) };
    }
    case "goal": {
      const value = num(spec.pct);
      return value === null ? null : { value, suffix: "%" };
    }
    case "stats": {
      const items = Array.isArray(spec.items) ? (spec.items as Spec[]) : [];
      const item = named(items) ?? (items.length === 1 ? items[0] : undefined);
      const value = num(item?.value);
      return item && value !== null ? { value, ...affixes(item) } : null;
    }
    case "rank":
    case "funnel":
    case "share": {
      const list = spec.kind === "rank" ? spec.rows : spec.kind === "funnel" ? spec.steps : spec.parts;
      const value = num(named(list)?.value);
      return value === null ? null : { value };
    }
    case "bars": {
      const labels = Array.isArray(spec.labels) ? spec.labels : [];
      const i = labels.findIndex((l) => sameLabel(text(l), label));
      const value = i >= 0 && Array.isArray(spec.values) ? num(spec.values[i]) : null;
      return value === null ? null : { value };
    }
    case "line":
    case "days": {
      const values = Array.isArray(spec.values) ? spec.values : [];
      const value = num(values.at(-1));
      return value === null ? null : { value };
    }
    default:
      return null;
  }
}

// --- Reading each source at a moment ----------------------------------------------------------------------------

export interface KpiReader {
  orgId: string;
  userId: string;
  /** Whether the person administers the workspace: a board shared with roles shows to every administrator. */
  admin: boolean;
}

/** A widget's number as it last showed at or before `at`, on a board the person sees, with its board. */
async function widgetAt(db: Executor, r: KpiReader, kpi: Pick<KpiRow, "sourceId" | "label" | "name">, at: Date) {
  const rows = rowsOf<{ spec: Spec | null; dashboard_id: string }>(
    await db.execute(sql`select s.spec, w.dashboard_id from dashboard_widgets w
      join dashboards d on d.id = w.dashboard_id
      cross join lateral (
        select u.spec, u.created_at as at from dashboard_widget_updates u
          where u.org_id = w.org_id and u.widget_id = w.id and u.status = 'ok' and u.spec is not null
        union all
        select w.spec, coalesce(w.refreshed_at, w.created_at) where w.spec is not null
      ) s
      where w.org_id = ${r.orgId} and w.id = ${kpi.sourceId}
        and (not w.draft or w.created_by_user_id = ${r.userId})
        and ${dashboardSeerSql("d", r.userId, r.admin)}
        and s.at <= ${at.toISOString()}::timestamptz
      order by s.at desc limit 1`),
  );
  const [row] = rows;
  const n = row ? widgetNumber(row.spec, kpi.label || kpi.name) : null;
  return n && row ? { ...n, place: { to: "board" as const, dashboardId: row.dashboard_id } } : null;
}

/**
 * The number after the label in a routine's latest report at or before `at` that says it, where the person reads, and
 * where that report is.
 */
async function routineAt(db: Executor, r: KpiReader, kpi: Pick<KpiRow, "sourceId" | "label" | "name">, at: Date) {
  const reports = rowsOf<{ body: string; channel_id: string; kind: string; agent_id: string }>(
    await db.execute(sql`select m.body, m.channel_id, c.kind, rt.agent_id from routine_runs rr
      join routines rt on rt.id = rr.routine_id and rt.deleted_at is null
      join messages m on m.org_id = rr.org_id and m.id = rr.message_id and m.deleted_at is null
      join channels c on c.id = m.channel_id
      where rr.org_id = ${r.orgId} and rr.routine_id = ${kpi.sourceId} and rr.status = 'reported'
        and m.created_at <= ${at.toISOString()}::timestamptz
        and ((c.kind = 'channel' and c.visibility = 'public') or ${channelReaderSql(sql`c.id`, sql`${r.userId}::text`)})
      order by m.created_at desc limit 5`),
  );
  for (const report of reports) {
    const n = numberAfter(report.body, kpi.label || kpi.name);
    if (!n) continue;
    const place: KpiPlace =
      report.kind === "dm"
        ? { to: "dm", agentId: report.agent_id, channelId: report.channel_id }
        : { to: "channel", channelId: report.channel_id };
    return { ...n, place };
  }
  return null;
}

/** Whether the agent still reads that database: the connection is on and the agent was granted it. */
async function databaseOf(db: Database, orgId: string, kpi: Pick<KpiRow, "sourceId" | "agentId">) {
  if (!kpi.agentId) return null;
  const connection = await loadDbConnection(db, orgId, kpi.sourceId).catch(() => null);
  if (connection?.status !== "active") return null;
  if (!(await dbGrants(db, orgId, [connection.id])).get(connection.id)?.has(kpi.agentId)) return null;
  const policy = (await agentDatabasePolicies(db, orgId, kpi.agentId, [connection])).get(connection.id);
  return policy ? { connection, policy } : null;
}

/**
 * The query's first cell now, read-only under the agent's rules there (tables, hidden columns, its time limit and
 * queries a day, the query tool still on, a whole server's databases), logged as the agent's query, while the person
 * still manages that agent. Null on any failure: a number missing this week is no reason to fail the card.
 */
async function databaseNow(deps: { db: Database; databases?: Omit<DatabaseDeps, "db"> }, r: KpiReader, kpi: KpiRow) {
  const orgId = r.orgId;
  if (!deps.databases?.databases || !kpi.agentId || !kpi.query) return null;
  const agentId = kpi.agentId;
  if (
    !(await requireAgentManager(deps.db, r.userId, orgId, agentId).then(
      () => true,
      () => false,
    ))
  )
    return null;
  const found = await databaseOf(deps.db, orgId, kpi);
  if (!found) return null;
  const { connection, policy } = found;
  if (connection.offActions.includes("query")) return null;
  const database = connection.wholeServer ? (kpi.database ?? "") : connection.database;
  if (!database || (policy.databases?.length && !policy.databases.includes(database))) return null;
  if (
    connection.wholeServer &&
    !(await isServerDatabase({ ...deps.databases, db: deps.db }, connection, database).catch(() => false))
  )
    return null;
  const g = await guardSql(kpi.query, policy, { wholeServer: connection.wholeServer });
  if (!g.ok || g.kind !== "select") return null;
  if (policy.dailyQueryCap !== null) {
    const [used] = rowsOf<{ n: number }>(
      await deps.db.execute(sql`select count(*)::int as n from db_queries where agent_id = ${kpi.agentId}
        and connection_id = ${connection.id} and ran_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'`),
    );
    if ((used?.n ?? 0) >= policy.dailyQueryCap) return null;
  }
  const started = Date.now();
  let error: string | null = null;
  let cell: unknown = null;
  try {
    const client = await clientFor({ ...deps.databases, db: deps.db }, connection, database);
    const result = await client.readOnly(
      { statementTimeoutMs: policy.timeoutSeconds * 1000, searchPath: "public" },
      (run) => runGuarded(run, g, policy, `select * from (\n${g.body}\n) as agentes_q limit 1`),
    );
    cell = (result.rows[0] as unknown[] | undefined)?.[0] ?? null;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await deps.db
    .insert(dbQueries)
    .values({
      orgId,
      agentId: kpi.agentId,
      connectionId: connection.id,
      runId: null,
      kind: "query",
      database: connection.wholeServer ? database : null,
      statement: g.body.slice(0, 20_000),
      rowCount: error ? null : 1,
      durationMs: Date.now() - started,
      error: error?.slice(0, 500) ?? null,
    })
    .catch(() => {});
  const value = typeof cell === "number" ? cell : typeof cell === "string" ? parseNumber(cell) : null;
  return value !== null && Number.isFinite(value) ? value : null;
}

/**
 * The latest database reading at or before `at`, no older than the slack allows. A weekly card's slot is local time,
 * so across a clock change last week's reading sits an hour past exactly a week back: that hour counts as before.
 */
const readingAt = (readings: KpiRow["readings"], at: Date) =>
  [...readings]
    .reverse()
    .find((x) => Date.parse(x.at) <= at.getTime() + HOUR_MS && Date.parse(x.at) >= at.getTime() - BEFORE_SLACK_MS)
    ?.value ?? null;

const changeOf = (value: number, before: number | null) =>
  before === null || before === 0 ? null : Math.round(((value - before) / Math.abs(before)) * 100);

/** Whether the move is the good way, by the number's own direction. Null when it didn't move or nothing to compare. */
export const kpiBetter = (r: Pick<KpiReading, "value" | "before" | "higherIsBetter">) =>
  r.before === null || r.value === r.before ? null : r.value > r.before === r.higherIsBetter;

/** Whether a reading moved enough on the week before to be a day's news. */
export const sharpKpi = (r: Pick<KpiReading, "change">) => r.change !== null && Math.abs(r.change) >= KPI_SHARP_PCT;

/**
 * Every number this person named, as it reads at `end` and a week before. One that can't be read now (its widget
 * gone or no longer theirs to see, no report with the label, the database refused) is left out. A database's reading
 * is kept for next week's comparison.
 */
export async function readKpis(
  deps: { db: Database; databases?: Omit<DatabaseDeps, "db"> },
  r: KpiReader,
  end: Date,
): Promise<KpiReading[]> {
  const { db } = deps;
  const kpis = await db
    .select()
    .from(workspaceKpis)
    .where(and(eq(workspaceKpis.orgId, r.orgId), eq(workspaceKpis.userId, r.userId)))
    .orderBy(workspaceKpis.position, workspaceKpis.createdAt);
  const weekAgo = new Date(end.getTime() - WEEK_MS);
  const out: KpiReading[] = [];
  for (const kpi of kpis) {
    let now: (KpiNumber & { place: KpiPlace }) | null = null;
    let before: number | null = null;
    if (kpi.sourceKind === "widget" || kpi.sourceKind === "routine") {
      const at = kpi.sourceKind === "widget" ? widgetAt : routineAt;
      now = await at(db, r, kpi, end);
      const then = now ? await at(db, r, kpi, weekAgo) : null;
      before = then ? then.value : null;
    } else if (kpi.sourceKind === "database") {
      const value = await databaseNow(deps, r, kpi);
      if (value !== null && kpi.agentId) {
        now = { value, place: { to: "agent", agentId: kpi.agentId } };
        before = readingAt(kpi.readings, weekAgo);
        if (!kpi.readings.some((x) => x.at === end.toISOString()))
          await db
            .update(workspaceKpis)
            .set({ readings: [...kpi.readings, { at: end.toISOString(), value }].slice(-READINGS_KEPT) })
            .where(eq(workspaceKpis.id, kpi.id));
      }
    }
    if (!now) continue;
    const { place, ...n } = now;
    out.push({
      kpiId: kpi.id,
      name: kpi.name,
      ...n,
      before,
      change: changeOf(n.value, before),
      higherIsBetter: kpi.higherIsBetter,
      place,
    });
  }
  return out;
}

/** Whether this person named any number. */
export async function hasKpis(db: Executor, orgId: string, userId: string) {
  const [row] = await db
    .select({ id: workspaceKpis.id })
    .from(workspaceKpis)
    .where(and(eq(workspaceKpis.orgId, orgId), eq(workspaceKpis.userId, userId)))
    .limit(1);
  return !!row;
}

/**
 * Whether the workspace has anything a number could come from for this person: a widget on a board they see, a
 * routine's report, or a database. Before that, asking which numbers matter leads nowhere.
 */
export async function kpiSourcesExist(db: Executor, r: KpiReader) {
  const [row] = rowsOf<{ yes: boolean }>(
    await db.execute(sql`select (exists (select 1 from dashboard_widgets w join dashboards d on d.id = w.dashboard_id
        where w.org_id = ${r.orgId} and not w.draft and w.spec is not null
          and ${dashboardSeerSql("d", r.userId, r.admin)})
      or exists (select 1 from routine_runs rr where rr.org_id = ${r.orgId} and rr.status = 'reported'
          and rr.created_at > now() - interval '14 days')
      or exists (select 1 from db_connections dc where dc.org_id = ${r.orgId} and dc.revoked_at is null
          and dc.status = 'active')) as yes`),
  );
  return row?.yes === true;
}

/** Stops one number of this person's ("Stop tracking" on a card). False when it was gone already. */
export async function stopKpi(db: Executor, orgId: string, userId: string, kpiId: string) {
  const rows = await db
    .delete(workspaceKpis)
    .where(and(eq(workspaceKpis.orgId, orgId), eq(workspaceKpis.userId, userId), eq(workspaceKpis.id, kpiId)))
    .returning({ id: workspaceKpis.id });
  return rows.length > 0;
}

// --- Naming them: the right hand's card (`track_kpi`) and Undo ------------------------------------------------------

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

const snapshotOf = (k: KpiSnapshot): KpiSnapshot => ({
  name: k.name,
  sourceKind: k.sourceKind,
  sourceId: k.sourceId,
  label: k.label,
  agentId: k.agentId ?? null,
  database: k.database ?? null,
  query: k.query ?? null,
  higherIsBetter: k.higherIsBetter,
  position: k.position,
});

async function listOf(db: Executor, orgId: string, userId: string): Promise<KpiSnapshot[]> {
  const rows = await db
    .select()
    .from(workspaceKpis)
    .where(and(eq(workspaceKpis.orgId, orgId), eq(workspaceKpis.userId, userId)))
    .orderBy(workspaceKpis.position, workspaceKpis.createdAt);
  return rows.map(snapshotOf);
}

/** What reads the same number: a list named again keeps its database readings, or next week has nothing to compare. */
const sourceKey = (k: KpiSnapshot) =>
  JSON.stringify([k.sourceKind, k.sourceId, k.label, k.agentId, k.database, k.query]);

async function replaceList(db: Executor, orgId: string, userId: string, list: KpiSnapshot[]) {
  const mine = and(eq(workspaceKpis.orgId, orgId), eq(workspaceKpis.userId, userId));
  const old = await db.delete(workspaceKpis).where(mine).returning();
  const readings = new Map(old.map((k) => [sourceKey(snapshotOf(k)), k.readings]));
  if (list.length)
    await db
      .insert(workspaceKpis)
      .values(list.map((k) => ({ ...k, orgId, userId, readings: readings.get(sourceKey(k)) ?? [] })));
}

const sameList = (a: KpiSnapshot[], b: KpiSnapshot[]) =>
  JSON.stringify(a.map(snapshotOf)) === JSON.stringify(b.map(snapshotOf));

const snapshots = (v: unknown): KpiSnapshot[] => (Array.isArray(v) ? (v as KpiSnapshot[]).map(snapshotOf) : []);

/** A number as the card keeps it: the snapshot, and the source's name for its line. */
type Named = KpiSnapshot & { sourceName: string };

/** A widget by its title, on a board the person sees, that shows a number by that label now. */
async function widgetNamed(db: Executor, r: KpiReader, title: string, label: string): Promise<Named | string> {
  const found = rowsOf<{ id: string; title: string; spec: Spec | null }>(
    await db.execute(sql`select w.id, w.title, w.spec from dashboard_widgets w join dashboards d on d.id = w.dashboard_id
      where w.org_id = ${r.orgId} and not w.draft and ${dashboardSeerSql("d", r.userId, r.admin)}
        and lower(w.title) = lower(${title})
      order by w.updated_at desc limit 5`),
  );
  if (found.length === 0) return `They see no widget titled "${title}".`;
  const hit = found.find((w) => widgetNumber(w.spec, label));
  if (!hit)
    return `The widget "${title}" shows no number for "${label}" now: name the item it shows (its label), or pick a widget with one number.`;
  return { ...blank(), sourceKind: "widget", sourceId: hit.id, label, sourceName: hit.title };
}

/** A routine by its name whose latest reports, where the person reads, give a number after the label. */
async function routineNamed(db: Executor, r: KpiReader, name: string, label: string): Promise<Named | string> {
  const found = rowsOf<{ id: string; name: string }>(
    await db.execute(sql`select id, name from routines where org_id = ${r.orgId} and deleted_at is null
      and lower(name) = lower(${name}) order by updated_at desc limit 5`),
  );
  if (found.length === 0) return `No routine named "${name}".`;
  for (const routine of found) {
    const n = await routineAt(db, r, { sourceId: routine.id, label, name: label }, new Date());
    if (n) return { ...blank(), sourceKind: "routine", sourceId: routine.id, label, sourceName: routine.name };
  }
  return `None of the last reports of "${name}" they can read says a number after "${label}". Use the word its report writes right before the number.`;
}

/** A database query under an agent's rules there: the agent reads that database, the person manages the agent. */
async function queryNamed(
  db: Database,
  r: KpiReader,
  input: { database: string; agent: string; query: string; databaseName: string },
): Promise<Named | string> {
  if (!input.agent || !input.query) return "A database number needs `agent` (whose rules read it) and `query`.";
  const agent = (await agentsByHandle(db, r.orgId, [input.agent])).rows[0];
  if (!agent) return `No agent ${input.agent} here.`;
  try {
    await requireAgentManager(db, r.userId, r.orgId, agent.id);
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError)
      return `They don't manage ${agent.name}, whose database rules would read it.`;
    throw error;
  }
  const [connection] = rowsOf<{ id: string; label: string }>(
    await db.execute(sql`select id, label from db_connections where org_id = ${r.orgId} and revoked_at is null
      and lower(label) = lower(${input.database}) limit 1`),
  );
  if (!connection) return `No database named "${input.database}".`;
  const found = await databaseOf(db, r.orgId, { sourceId: connection.id, agentId: agent.id });
  if (!found) return `${agent.name} doesn't read ${connection.label}: grant it first, on the agent's page.`;
  if (found.connection.wholeServer && !input.databaseName)
    return `${connection.label} is a whole server: name the one database (\`database_name\`).`;
  const g = await guardSql(input.query, found.policy, { wholeServer: found.connection.wholeServer });
  if (!g.ok) return `Not allowed: ${g.reason}`;
  if (g.kind !== "select") return "Write one SELECT whose first column is the number.";
  return {
    ...blank(),
    sourceKind: "database",
    sourceId: connection.id,
    agentId: agent.id,
    database: found.connection.wholeServer ? input.databaseName : null,
    query: g.body,
    sourceName: connection.label,
  };
}

const blank = (): KpiSnapshot => ({
  name: "",
  sourceKind: "",
  sourceId: "",
  label: "",
  agentId: null,
  database: null,
  query: null,
  higherIsBetter: true,
  position: 0,
});

const KPI_ITEM = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1, maxLength: 60, description: "What they call it, in their words." },
    widget: { type: "string", minLength: 1, maxLength: 200, description: "A widget's title: its number." },
    routine: { type: "string", minLength: 1, maxLength: 200, description: "A routine's name: its latest reports." },
    database: { type: "string", minLength: 1, maxLength: 200, description: "A database connection's name." },
    database_name: { type: "string", minLength: 1, maxLength: 63, description: "On a whole server: which database." },
    agent: { type: "string", minLength: 1, maxLength: 80, description: "Database: the @agent whose rules read it." },
    query: {
      type: "string",
      minLength: 1,
      maxLength: 4000,
      description: "Database: one read-only SELECT whose first column of the first row is the number.",
    },
    label: {
      type: "string",
      minLength: 1,
      maxLength: 60,
      description: "The word the widget's item or the routine's report writes right before the number (default: name).",
    },
    lower_is_better: { type: "boolean", description: "True for costs, refunds, churn: less is good." },
  },
  required: ["name"],
  additionalProperties: false,
};

export const trackKpiAction: WorkspaceAction = {
  id: "track_kpi",
  does: `Name the two or three numbers that tell this person their week went well (sales, sign-ups, revenue), each from what the workspace already has: a widget's number, a routine's reports (the number after a word) or a read-only database query under an agent's rules. Your weekly card then leads with them compared with the week before, and the daily one when one moves sharply. Replaces their list (at most ${KPI_MAX}).`,
  input: {
    type: "object",
    properties: { kpis: { type: "array", minItems: 1, maxItems: KPI_MAX, items: KPI_ITEM } },
    required: ["kpis"],
    additionalProperties: false,
  },
  mode: "card",
  needs: null,
  self: true,
  async resolve(ctx, person, input) {
    const membership = await getMembership(ctx.db, person, ctx.orgId);
    if (!membership) return "Only a member names their numbers.";
    const r: KpiReader = { orgId: ctx.orgId, userId: person, admin: can(membership, "administrator") };
    const items = Array.isArray(input.kpis) ? input.kpis.map(obj) : [];
    const list: Named[] = [];
    for (const [i, item] of items.entries()) {
      const name = str(item.name);
      const label = str(item.label) || name;
      const from = [str(item.widget), str(item.routine), str(item.database)].filter(Boolean);
      if (from.length !== 1) return `"${name}": give exactly one of widget, routine or database.`;
      const named = str(item.widget)
        ? await widgetNamed(ctx.db, r, str(item.widget), label)
        : str(item.routine)
          ? await routineNamed(ctx.db, r, str(item.routine), label)
          : await queryNamed(ctx.db, r, {
              database: str(item.database),
              agent: str(item.agent),
              query: str(item.query),
              databaseName: str(item.database_name),
            });
      if (typeof named === "string") return `"${name}": ${named}`;
      list.push({ ...named, name, higherIsBetter: item.lower_is_better !== true, position: i });
    }
    if (new Set(list.map((k) => plain(k.name))).size !== list.length) return "Give each number its own name.";
    return { input: { kpis: list }, words: { names: list.map((k) => k.name).join(", ") } };
  },
  async run(deps, actorId, orgId, input) {
    const list = snapshots(input.kpis);
    if (list.length === 0 || list.length > KPI_MAX) throw new ValidationError(`Name 1 to ${KPI_MAX} numbers`);
    const before = await listOf(deps.db, orgId, actorId);
    if (sameList(before, list)) throw new ValidationError("Those are already their numbers");
    await replaceList(deps.db, orgId, actorId, list);
    return {
      target: { type: "person", id: actorId },
      words: { names: list.map((k) => k.name).join(", ") },
      before: { kpis: before },
      after: { kpis: list },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    if (actorId !== a.targetId) throw new ForbiddenError("Only they change their numbers", "action.not_allowed");
    const [from, to] =
      direction === "undo" ? [obj(a.after).kpis, obj(a.before).kpis] : [obj(a.before).kpis, obj(a.after).kpis];
    if (!sameList(await listOf(deps.db, a.orgId, actorId), snapshots(from))) throw changedSince();
    await replaceList(deps.db, a.orgId, actorId, snapshots(to));
    return undefined;
  },
};

export const stopKpiAction: WorkspaceAction = {
  id: "stop_kpi",
  does: "Stop one of the numbers that lead this person's weekly card (`track_kpi`), by its name.",
  input: {
    type: "object",
    properties: { name: { type: "string", minLength: 1, maxLength: 60 } },
    required: ["name"],
    additionalProperties: false,
  },
  mode: "now",
  needs: null,
  self: true,
  async resolve(ctx, person, input) {
    const list = await listOf(ctx.db, ctx.orgId, person);
    const hit = list.find((k) => sameLabel(k.name, str(input.name)));
    if (!hit)
      return list.length
        ? `Their numbers: ${list.map((k) => k.name).join(", ")}. None is "${str(input.name)}".`
        : "They named no numbers yet.";
    return { input: { name: hit.name }, words: { name: hit.name } };
  },
  async run(deps, actorId, orgId, input) {
    const [row] = await deps.db
      .select()
      .from(workspaceKpis)
      .where(
        and(
          eq(workspaceKpis.orgId, orgId),
          eq(workspaceKpis.userId, actorId),
          sql`lower(${workspaceKpis.name}) = lower(${str(input.name)})`,
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundError("They no longer track that number");
    await stopKpi(deps.db, orgId, actorId, row.id);
    return {
      target: { type: "person", id: actorId },
      words: { name: row.name },
      before: { kpi: snapshotOf(row) },
      after: null,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    if (actorId !== a.targetId) throw new ForbiddenError("Only they change their numbers", "action.not_allowed");
    const kpi = snapshotOf(obj(a.before).kpi as KpiSnapshot);
    const list = await listOf(deps.db, a.orgId, actorId);
    const there = list.some((k) => plain(k.name) === plain(kpi.name));
    if (direction === "undo") {
      if (there || list.length >= KPI_MAX) throw changedSince();
      await deps.db.insert(workspaceKpis).values({ ...kpi, orgId: a.orgId, userId: actorId });
    } else {
      if (!there) throw changedSince();
      await deps.db
        .delete(workspaceKpis)
        .where(
          and(
            eq(workspaceKpis.orgId, a.orgId),
            eq(workspaceKpis.userId, actorId),
            sql`lower(${workspaceKpis.name}) = lower(${kpi.name})`,
          ),
        );
    }
    return undefined;
  },
};
