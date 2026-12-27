import {
  type AccountKind,
  isAccountKind,
  type PlanUsage,
  type PlanWindow,
  type PlanWindowKind,
} from "@agenteschat/adapters";
import {
  and,
  type Database,
  eq,
  gte,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { catalogModelOf, MODEL_CATALOG, modelInfo, nanoUsdToUsd, parseCustomModel } from "@agenteschat/providers";
import { planModelById, planModelMaker } from "@agenteschat/providers/plans";
import { agentAiStates } from "./ai-status";
import { agentIdsWithDetails } from "./audience";
import type { ModelGateway } from "./gateway";
import { requirePermission } from "./organizations";
import {
  type AccountKeys,
  API_USAGE_KEY,
  apiNano,
  currentAccountKey,
  hourlyPlanRows,
  loadUsageContext,
  type PlanAccountInfo,
  type PlanAccountUsage,
  planUsageForView,
  planWindowParts,
  planWindowRows,
  planWindowStart,
  readUsageRows,
  sourceKeyOf,
  tokensOf,
  type UsageAccount,
  type UsageContext,
  type UsageRow,
  usageAccountOf,
  usageNamedOnAccounts,
} from "./plan-usage";
import { knownZoneNames } from "./right-hand-prefs";
import { agentBudgetsThisMonth, canViewCost, monthStartUtc } from "./usage";
import { WEB_USAGE_PROVIDER } from "./web-tools";

const { usageRecords } = schema;

/*
 * Configurações › IA e uso › Uso (ADR 0296). It answers one question first: will the agents' AI last until it
 * renews? For the plan accounts the agents think with now, each weekly or monthly window goes on at the pace it had
 * since it started; the one that reaches its limit first, else the one that ends fullest, is the answer, with its
 * window drawn so far (the account's use since the window started, priced as in its agents' parts, scaled to the
 * percent the provider gave). On the API alone the answer is the month's spend against the agents' budgets. Then
 * how much was used over a period: by day and model, by model, by agent, and the tokens by kind. Everyone sees
 * tokens and percentages; money only `view_usage`, and without it only the agents whose details the viewer sees.
 *
 * Every part of it (a model, an agent, an account) also says its runs, its tokens by kind and when its runs started
 * (addendum of 2026-12-23), so the app shows any of them alone without asking again.
 *
 * Every account, or one (ADR 0296, addendum of 2026-12-14): every view lists where the period's tokens went (`sources`:
 * each plan account, one seat's logins as one, and the API), with each one's day; `account` narrows the rest to one of
 * them, its own window as the answer whether agents think with it now or not.
 */

export const USAGE_OVERVIEW_PERIODS = ["month", "last7", "last30", "lastMonth"] as const;
export type UsageOverviewPeriod = (typeof USAGE_OVERVIEW_PERIODS)[number];

const DAY = 86_400_000;
const HOUR = 3_600_000;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

interface Span {
  from: number;
  until: number;
}

/**
 * A period's span (whole UTC days), the last day its chart shows (this month: its last, the days after today still
 * to come), and the span just before it to compare with (this month: the same days of the last one).
 */
export function overviewSpan(period: UsageOverviewPeriod, now: Date): { span: Span; last: string; before: Span } {
  // A span that runs to now takes in now's own millisecond (`until` is exclusive): a Date is cut to milliseconds, and
  // so is PGlite's `now()` (tests, native mode), so a row recorded in that millisecond carries now itself.
  const t = now.getTime() + 1;
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const today = Date.UTC(y, m, now.getUTCDate());
  if (period === "last7" || period === "last30") {
    const n = period === "last7" ? 7 : 30;
    const from = today - (n - 1) * DAY;
    return { span: { from, until: t }, last: dayOf(today), before: { from: from - n * DAY, until: from } };
  }
  const month = Date.UTC(y, m, 1);
  const prev = Date.UTC(y, m - 1, 1);
  if (period === "lastMonth")
    return {
      span: { from: prev, until: month },
      last: dayOf(month - DAY),
      before: { from: Date.UTC(y, m - 2, 1), until: prev },
    };
  return {
    span: { from: month, until: t },
    last: dayOf(Date.UTC(y, m + 1, 1) - DAY),
    before: { from: prev, until: Math.min(month, prev + (t - month)) },
  };
}

/**
 * What a part of the period (all of it, a model, an agent, an account) was made of, so the app can show any of them
 * alone: its runs, its tokens by kind and when its runs started.
 */
export interface UsagePart {
  /** The runs that called a model. */
  responses: number;
  kinds: UsageKinds;
  /** Those runs by when they started, on the reader's clock: 7 days of 24 hours, Sunday's midnight first. */
  hours: number[];
  /** `view_usage` only: what the cache spared of what the API keys were charged; null: none of it on a key. */
  savedUsd?: number | null;
}

export interface UsageKinds {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface UsageOverviewModel extends UsagePart {
  /** The catalog's id, or the name as the program wrote it when the catalog has no price for it. */
  key: string;
  /** The catalog's name; null for a model it doesn't know. */
  label: string | null;
  /** Its maker, or the program that ran it, for the logo. */
  provider: string;
  /** The agents that used it, biggest first: only the ones the viewer sees. */
  agents: string[];
  tokens: number;
  /** `view_usage` only: what the API keys charged for it; null: none of it on a key. */
  usd?: number | null;
  /** Always false: apps already installed write "≈" where an older server's `usd` counted a plan's use. */
  estimate?: boolean;
}

export interface UsageOverviewAgent extends UsagePart {
  agentId: string;
  name: string;
  tokens: number;
  usd?: number | null;
  estimate?: boolean;
}

/** Where the agents' AI stands: a plan's window, or the API's month against the agents' budgets. */
export interface UsageOutlook {
  kind: "plan" | "api";
  /** At this pace it reaches its limit before it renews. */
  short: boolean;
  /** The plan account; null on the API. */
  account: PlanAccountInfo | null;
  /** The plan's window; null on the API (the month). */
  window: PlanWindowKind | null;
  start: string;
  /** When it renews. */
  end: string;
  /** Percent of the limit (or of the budgets) used now. */
  used: number;
  /** So far, from the start (0) to now (`used`). */
  points: { at: string; percent: number }[];
  /** When it reaches 100% at this pace, before it renews; null when it renews first. */
  full: string | null;
  /** Where it ends at this pace when it renews (percent). */
  ends: number;
  /** The agents that think with it now. */
  agents: { agentId: string; name: string }[];
  /**
   * Who used it so far: each agent's estimated part of `used` (a plan's window as its agents' parts are, ADR 0063; the
   * API's spend against the budgets), biggest first, archived agents too.
   */
  parts: { agentId: string; name: string; percent: number }[];
  /**
   * Who used it when, for the chart's bars: by hour over a week, else by UTC day (the API's month too), each agent's
   * part of `used` in that step; an agent's steps add up to its part. Only the agents `parts` names, the rest `others`.
   */
  steps: UsageStep[];
  /** API and `view_usage` only. */
  spentUsd?: number;
  budgetUsd?: number;
}

/** A step of a window's use: when it starts, and what each agent used in it (percent of the limit). */
export interface UsageStep {
  at: string;
  agents: Record<string, number>;
  /** What agents `parts` doesn't name used in it. */
  others?: number;
}

export interface UsageOverviewAccount {
  account: PlanAccountInfo;
  /** Its windows as last reported, each with who used it so far (the agents' estimated parts, as Contas de IA has them). */
  usage: PlanAccountUsage["usage"];
  agents: { agentId: string; name: string }[];
}

/**
 * Where the workspace's tokens go, as Uso lists it and narrows to (`account`): a plan account (one seat's logins as
 * one), the API, an account that was removed, or a plan's use from before accounts were recorded.
 */
export interface UsageOverviewSource extends UsagePart {
  /** What `account` takes for its own view: the account's key (a seat's first login's), `api` or `plan:<kind>`. */
  key: string;
  type: "plan" | "api";
  /** What thinks with it; null on the API. */
  kind: AccountKind | null;
  /** Null on the API, for a removed account and for a plan's use from before accounts were recorded. */
  account: PlanAccountInfo | null;
  /** A plan account that is no longer there. */
  removed: boolean;
  /** How many logins of one seat it stands for (`PlanAccountInfo.seat`). */
  logins: number;
  /** The agents that think with it now. */
  agents: { agentId: string; name: string }[];
  /** A plan's windows as last reported (a seat's newest), each with who used it so far; null: not known, the API. */
  usage: PlanAccountUsage["usage"];
  /** The API's month against the budgets of the agents on it, as the outlook reads it; null elsewhere or with none. */
  budget: { percent: number; ends: number; full: string | null; spentUsd?: number; budgetUsd?: number } | null;
  /** The period's tokens through it. */
  tokens: number;
  /** `view_usage` only: what the API keys charged; null on a plan. */
  usd?: number | null;
  estimate?: boolean;
}

export interface UsageOverview extends UsagePart {
  period: UsageOverviewPeriod;
  /** The account this view is narrowed to (a `sources` key); null: every account. */
  account: string | null;
  /** The chart's first and last days (`YYYY-MM-DD`, UTC); this month's last is its end, the days after `today` to come. */
  from: string;
  to: string;
  /** The last day used so far: today, or `to` for a period that ended. */
  today: string;
  money: boolean;
  /**
   * Every day from `from` to today (or `to`, for a period that ended): tokens by model key, by source key (`sources`)
   * and by agent (`agents`: only the ones the viewer sees, the rest is what they leave of the day).
   */
  days: {
    date: string;
    tokens: Record<string, number>;
    sources: Record<string, number>;
    agents: Record<string, number>;
  }[];
  tokens: number;
  /** Tokens over the span just before; null when nothing was used then. */
  before: number | null;
  /** `view_usage` only: what the API keys charged; null: nothing went through one. */
  usd?: number | null;
  /** `view_usage` only: the same, 0 with nothing on a key. */
  billedUsd?: number;
  /** Biggest first. */
  models: UsageOverviewModel[];
  agents: UsageOverviewAgent[];
  outlook: UsageOutlook | null;
  /**
   * The workspace's other plan accounts: the ones agents think with now first, then the rest. Every account's view
   * only (an older app's list); one account's has none.
   */
  accounts: UsageOverviewAccount[];
  /**
   * The API's month, when agents use it and the outlook is a plan's: where it stands, where it ends at this pace
   * (`ends`, percent of the budgets) and when it passes them before the month ends (`full`). Every account's view only.
   */
  api: {
    percent: number;
    ends: number;
    full: string | null;
    spentUsd?: number;
    budgetUsd?: number;
    agents: { agentId: string; name: string }[];
    /** Who spent it so far, as the outlook's `parts`: only the agents whose spend the viewer sees. */
    parts: { agentId: string; name: string; percent: number }[];
  } | null;
  /**
   * Every account the workspace has and the API, in any view: the period's biggest first, then those it didn't use
   * (the ones agents think with now first).
   */
  sources: UsageOverviewSource[];
}

/**
 * What the cache spared at the API's price: everything the model read as if none of it had been cached, less what it
 * costs with the cache (writing to it costs more than reading, so it can spare nothing). Null: no price.
 */
function savedNano(r: UsageRow): number | null {
  const cached = apiNano(r.model, r);
  const plain = apiNano(r.model, { ...r, input: r.input + r.cacheRead + r.cacheWrite, cacheRead: 0, cacheWrite: 0 });
  return cached === null || plain === null ? null : plain - cached;
}

interface Sum {
  tokens: number;
  kinds: UsageKinds;
  nano: number | null;
  saved: number | null;
}
/** Money is what a key was charged: a plan is paid whole, so its use adds tokens and never an amount. */
function add(s: Sum, r: UsageRow) {
  s.tokens += tokensOf(r);
  s.kinds.input += r.input;
  s.kinds.output += r.output;
  s.kinds.cacheRead += r.cacheRead;
  s.kinds.cacheWrite += r.cacheWrite;
  if (r.plan) return;
  s.nano = (s.nano ?? 0) + r.costNano;
  const saved = savedNano(r);
  if (saved !== null) s.saved = (s.saved ?? 0) + saved;
}
const sumOf = (): Sum => ({
  tokens: 0,
  kinds: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  nano: null,
  saved: null,
});
const moneyOf = (s: Sum, money: boolean) =>
  money ? { usd: s.nano === null ? null : nanoUsdToUsd(s.nano), estimate: false } : {};
const savedOf = (s: Sum, money: boolean) =>
  money ? { savedUsd: s.saved === null ? null : nanoUsdToUsd(Math.max(0, s.saved)) } : {};

/** The windows a pace says something about: a week or a month. Five hours renew before anyone needs to plan for them. */
const FORECAST: readonly PlanWindowKind[] = ["seven_day", "seven_day_opus", "seven_day_sonnet", "monthly"];

interface Forecast {
  start: number;
  end: number;
  used: number;
  full: number | null;
  ends: number;
}

/** Where `used` percent goes at the pace it had since `start`: when it reaches 100 before `end`, and where it ends. */
export function forecastOf(used: number, start: number, end: number, now: number): Forecast {
  if (used >= 100) return { start, end, used, full: now, ends: used };
  // Under an hour in, a pace says nothing yet.
  const pace = now - start >= HOUR ? used / (now - start) : 0;
  const ends = used + pace * Math.max(0, end - now);
  const full = pace > 0 ? now + (100 - used) / pace : null;
  return { start, end, used, full: full !== null && full < end ? full : null, ends };
}

/**
 * The window so far: the account's use since it started, by hour and priced, scaled to the percent it reached; and
 * who used it when (`steps`), weighed the same way, so an agent's steps add up to its part.
 */
function windowUse(w: PlanWindow, key: AccountKeys, hourly: UsageRow[], f: Forecast, now: number) {
  const rows = planWindowRows(w, key, hourly, now) ?? [];
  // A model without a price weighs its tokens at the priced rows' average, as the agents' parts do.
  let pricedTokens = 0;
  let priced = 0;
  for (const r of rows) {
    const n = apiNano(r.model, r);
    if (n === null) continue;
    priced += n;
    pricedTokens += tokensOf(r);
  }
  const rate = pricedTokens > 0 ? priced / pricedTokens : 1;
  const weighed = rows.map((r) => ({ r, weight: apiNano(r.model, r) ?? tokensOf(r) * rate }));
  const byHour = new Map<string, number>();
  for (const { r, weight } of weighed) byHour.set(r.bucket, (byHour.get(r.bucket) ?? 0) + weight);
  // A week's chart puts each day's bar between local midnights: hours say where they fall. A longer window's bars
  // are weeks, which UTC days fill well enough at a twentieth of the size.
  const daily = f.end - f.start > STEP_DAYS_AFTER;
  return {
    points: cumulative(
      [...byHour].map(([hour, weight]) => ({ at: Date.parse(`${hour}:00:00Z`) + HOUR, weight })),
      f,
      now,
    ),
    steps: stepsOf(
      weighed.map(({ r, weight }) => ({
        at: Date.parse(daily ? `${r.bucket.slice(0, 10)}T00:00:00Z` : `${r.bucket}:00:00Z`),
        agentId: r.agentId,
        weight,
      })),
      f.used,
    ),
  };
}

/** Past a week and a day, a window's steps are days, not hours (`windowUse`). */
const STEP_DAYS_AFTER = 8 * DAY;

/**
 * Who used a window when: each step's weight by agent, scaled as `cumulative` scales the points (all of it is `used`),
 * in time order. An agent's part to three decimals, so a quiet hour still adds up.
 */
function stepsOf(entries: { at: number; agentId: string; weight: number }[], used: number): UsageStep[] {
  const total = entries.reduce((s, e) => s + e.weight, 0);
  if (total <= 0 || used <= 0) return [];
  const byStep = new Map<number, Map<string, number>>();
  for (const e of entries) {
    const step = byStep.get(e.at) ?? new Map<string, number>();
    step.set(e.agentId, (step.get(e.agentId) ?? 0) + e.weight);
    byStep.set(e.at, step);
  }
  return [...byStep]
    .sort(([a], [b]) => a - b)
    .flatMap(([at, agents]) => {
      const parts = [...agents].flatMap(([id, weight]) => {
        const percent = Math.round((weight / total) * used * 1000) / 1000;
        return percent > 0 ? [[id, percent] as const] : [];
      });
      return parts.length > 0 ? [{ at: new Date(at).toISOString(), agents: Object.fromEntries(parts) }] : [];
    });
}

/**
 * A step's agents as the viewer may see them, as `parts` has them: an agent `parts` doesn't name (out of sight, or too
 * small to name) joins `others`.
 */
function namedSteps(steps: UsageStep[], named: ReadonlySet<string>): UsageStep[] {
  return steps.map(({ at, agents, others: before = 0 }) => {
    const shown: Record<string, number> = {};
    let others = before;
    for (const [id, percent] of Object.entries(agents)) {
      if (named.has(id)) shown[id] = percent;
      else others += percent;
    }
    return others > 0 ? { at, agents: shown, others: Math.round(others * 1000) / 1000 } : { at, agents: shown };
  });
}

/** From the start at 0 to now at `used`, each step's weight scaled so the steps add up to it. */
function cumulative(steps: { at: number; weight: number }[], f: Forecast, now: number) {
  const total = steps.reduce((s, p) => s + p.weight, 0);
  const points = [{ at: new Date(f.start).toISOString(), percent: 0 }];
  let sum = 0;
  for (const s of [...steps].sort((a, b) => a.at - b.at)) {
    sum += s.weight;
    const at = Math.min(now, Math.max(f.start, s.at));
    if (at >= now || total <= 0) continue;
    points.push({ at: new Date(at).toISOString(), percent: round1((sum / total) * f.used) });
  }
  points.push({ at: new Date(now).toISOString(), percent: round1(f.used) });
  return points;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

const outlookOf = (
  base: Pick<UsageOutlook, "kind" | "account" | "window" | "agents" | "points" | "parts" | "steps">,
  f: Forecast,
  extra: Pick<UsageOutlook, "spentUsd" | "budgetUsd"> = {},
): UsageOutlook => ({
  ...base,
  short: f.full !== null,
  start: new Date(f.start).toISOString(),
  end: new Date(f.end).toISOString(),
  used: round1(f.used),
  full: f.full === null ? null : new Date(f.full).toISOString(),
  ends: round1(f.ends),
  ...extra,
});

/**
 * A place the tokens go, as Uso lists it (`UsageOverviewSource`): its keys (a seat's logins), the account as its first
 * login has it with the seat's newest reading, and the agents that think with it now.
 */
interface Source {
  key: string;
  keys: Set<string>;
  found: UsageAccount | null;
  kind: AccountKind | null;
  removed: boolean;
  agents: string[];
}

/**
 * Every key as a source, one seat's logins together (`PlanAccountInfo.seat`, as AI accounts lists them): in key order,
 * so a seat's own key is always its first login's.
 */
function sourcesOf(ctx: UsageContext, viewer: string, keys: Iterable<string>, using: Map<string, string[]>): Source[] {
  const out: Source[] = [];
  const bySeat = new Map<string, Source>();
  for (const key of [...new Set(keys)].sort()) {
    const agents = using.get(key) ?? [];
    const found = key === API_USAGE_KEY ? null : usageAccountOf(ctx, key, viewer);
    const seat = found?.info.seat ?? null;
    const twin = seat ? bySeat.get(seat) : undefined;
    if (twin) {
      twin.keys.add(key);
      twin.agents.push(...agents.filter((a) => !twin.agents.includes(a)));
      // One plan's windows: the newest any of its logins read.
      const newer =
        found?.usage && (!twin.found?.usage || Date.parse(found.usage.at) > Date.parse(twin.found.usage.at));
      if (twin.found && newer) twin.found = { ...twin.found, usage: found?.usage ?? null };
      continue;
    }
    const kind = key.startsWith("plan:") ? key.slice(5) : key.split(":")[1];
    const source: Source = {
      key,
      keys: new Set([key]),
      found,
      kind: found?.info.kind ?? (isAccountKind(kind) ? kind : null),
      removed: !found && key !== API_USAGE_KEY && !key.startsWith("plan:"),
      agents: [...agents],
    };
    if (seat) bySeat.set(seat, source);
    out.push(source);
  }
  return out;
}

/** What a usage row's tokens count under, as `readUsageRows` keys them: its account, `plan:<kind>` or `api`. */
const ROW_KEY = sql<string>`case when ${usageRecords.billedTo} = 'plan' then coalesce(${usageRecords.machineId}::text || ':' || ${usageRecords.provider} || ':' || coalesce(${usageRecords.brainAccountId}::text, 'computer'), 'plan:' || ${usageRecords.provider}) else 'api' end`;

/** The usage rows of these keys (a source's), for the counts read in SQL. Only keys read from the database come here. */
function keysWhere(keys: Iterable<string>): SQL | undefined {
  return or(
    ...[...keys].map((key) => {
      if (key === API_USAGE_KEY) return ne(usageRecords.billedTo, "plan");
      const plan = eq(usageRecords.billedTo, "plan");
      if (key.startsWith("plan:"))
        return and(plan, isNull(usageRecords.machineId), eq(usageRecords.provider, key.slice(5)));
      const [machineId = "", kind = "", ref = ""] = key.split(":");
      return and(
        plan,
        eq(usageRecords.machineId, machineId),
        eq(usageRecords.provider, kind),
        ref === "computer" ? isNull(usageRecords.brainAccountId) : eq(usageRecords.brainAccountId, ref),
      );
    }),
  );
}

/** A week's hours, from Sunday's midnight. */
const WEEK_HOURS = 7 * 24;
type Hours = Map<string, number[]>;

/**
 * The runs that called a model in the rows of `where`, by the weekday and hour of their first call there on `zone`'s
 * clock: all of them, and each agent's, model's and account's (`ROW_KEY`). A run counts once in
 * each; one that used two models counts in both. Model aliases merge before finding the first call.
 */
async function runHours(db: Database, where: SQL | undefined, zone: string, usage: readonly UsageRow[]) {
  const aliases = new Map<string, { provider: string; model: string; key: string }>();
  for (const row of usage) {
    const { kind: provider, model } = row;
    if (!model) continue;
    const key = modelKeyOf(row);
    if (key !== model) aliases.set(JSON.stringify([provider, model]), { provider, model, key });
  }
  const known = (await knownZoneNames(db)).includes(zone.toLowerCase()) ? zone : "UTC";
  const rows = rowsOf<{ cut: "all" | "agent" | "source" | "model"; id: string; slot: number; n: number }>(
    await db.execute(sql`
      with calls as (
        select ${usageRecords.runId} as run_id, ${usageRecords.agentId} as agent_id, ${ROW_KEY} as source,
          coalesce(alias.key, ${usageRecords.model}, ${usageRecords.provider}) as model, ${usageRecords.createdAt} as at
        from ${usageRecords}
        left join jsonb_to_recordset(${JSON.stringify([...aliases.values()])}::jsonb) as alias(provider text, model text, key text)
          on alias.provider = ${usageRecords.provider} and alias.model = ${usageRecords.model}
        where ${where} and ${usageRecords.runId} is not null
      ), runs as (
        select case when grouping(agent_id) = 0 then 'agent' when grouping(source) = 0 then 'source'
            when grouping(model) = 0 then 'model' else 'all' end as cut,
          coalesce(agent_id::text, source, model, '') as id, min(at) at time zone ${known} as at
        from calls
        group by grouping sets ((run_id), (run_id, agent_id), (run_id, source), (run_id, model))
      )
      select cut, id, (extract(dow from at) * 24 + extract(hour from at))::int as slot, count(*)::int as n
      from runs group by 1, 2, 3`),
  );
  const cuts: Record<"all" | "agent" | "source" | "model", Hours> = {
    all: new Map(),
    agent: new Map(),
    source: new Map(),
    model: new Map(),
  };
  for (const r of rows) {
    const hours = cuts[r.cut].get(r.id) ?? new Array<number>(WEEK_HOURS).fill(0);
    hours[r.slot] = (hours[r.slot] ?? 0) + r.n;
    cuts[r.cut].set(r.id, hours);
  }
  return cuts;
}
const NO_HOURS: Awaited<ReturnType<typeof runHours>> = {
  all: new Map(),
  agent: new Map(),
  source: new Map(),
  model: new Map(),
};

/** A part's runs and when they started, from its keys' hours (a seat has one per login). */
function runsOf(hours: Hours, ids: Iterable<string>) {
  const out = new Array<number>(WEEK_HOURS).fill(0);
  let responses = 0;
  for (const id of ids)
    for (const [slot, n] of (hours.get(id) ?? []).entries()) {
      out[slot] = (out[slot] ?? 0) + n;
      responses += n;
    }
  return { responses, hours: out };
}

/**
 * A plan account's window that binds first (of its week's and its month's: the one that reaches its limit first at its
 * pace so far, else the one that ends fullest), drawn so far with who used it when; null without one.
 */
function planOutlook(
  ctx: UsageContext,
  s: Source,
  hourly: UsageRow[],
  now: number,
  named: ReturnType<typeof usageNamedOnAccounts>,
): UsageOutlook | null {
  if (!s.found?.usage) return null;
  let best: { w: PlanWindow; f: Forecast } | null = null;
  for (const w of s.found.usage.windows) {
    if (!FORECAST.includes(w.kind) || !w.resetsAt) continue;
    const start = planWindowStart(w, now);
    const end = Date.parse(w.resetsAt);
    if (start === null || end <= now) continue;
    const f = forecastOf(w.usedPercent, start, end, now);
    const sooner = best && f.full !== null && (best.f.full === null || f.full < best.f.full);
    const fuller = best && best.f.full === null && f.full === null && f.ends > best.f.ends;
    if (!best || sooner || fuller) best = { w, f };
  }
  if (!best) return null;
  const { info } = s.found;
  const nameOf = (agentId: string) => ctx.agents.get(agentId)?.name ?? "";
  const names = (agentId: string) => named(agentId, info.mine);
  const use = windowUse(best.w, s.keys, hourly, best.f, now);
  const parts = (planWindowParts(best.w, s.keys, hourly, now, (r) => r.agentId) ?? [])
    .filter((p) => names(p.id))
    .map((p) => ({ agentId: p.id, name: nameOf(p.id), percent: p.percent }));
  return outlookOf(
    {
      kind: "plan",
      account: info,
      window: best.w.kind,
      agents: s.agents.filter(names).map((agentId) => ({ agentId, name: nameOf(agentId) })),
      points: use.points,
      parts,
      steps: namedSteps(use.steps, new Set(parts.map((p) => p.agentId))),
    },
    best.f,
  );
}

/** The API's month: the agents on it (`onApi`, or that spent on it this month) against the sum of their budgets. */
async function apiOutlook(
  db: Database,
  orgId: string,
  ctx: UsageContext,
  onApi: readonly string[],
  money: boolean,
  monthRows: () => Promise<UsageRow[]>,
  now: Date,
): Promise<UsageOutlook | null> {
  const budgets = await agentBudgetsThisMonth(db, orgId, now);
  const on = [...budgets].filter(([id, b]) => {
    const a = ctx.agents.get(id);
    return a && !a.archived && (onApi.includes(id) || b.spentNanoUsd > 0);
  });
  const budget = on.reduce((s, [, b]) => s + b.budgetNanoUsd, 0);
  if (on.length === 0 || budget <= 0) return null;
  const spent = on.reduce((s, [, b]) => s + b.spentNanoUsd, 0);
  const start = monthStartUtc(now).getTime();
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const f = forecastOf((spent / budget) * 100, start, end, now.getTime());
  const byDay = new Map<string, number>();
  const charged = (await monthRows()).filter((r) => !r.plan);
  for (const r of charged) byDay.set(r.bucket, (byDay.get(r.bucket) ?? 0) + r.costNano);
  const points = cumulative(
    [...byDay].map(([day, weight]) => ({ at: Date.parse(`${day}T00:00:00Z`) + DAY, weight })),
    f,
    now.getTime(),
  );
  const steps = stepsOf(
    charged.map((r) => ({ at: Date.parse(`${r.bucket}T00:00:00Z`), agentId: r.agentId, weight: r.costNano })),
    f.used,
  );
  const parts = on
    .map(([agentId, b]) => ({
      agentId,
      name: ctx.agents.get(agentId)?.name ?? "",
      percent: round1((b.spentNanoUsd / budget) * 100),
    }))
    .filter((p) => p.percent > 0)
    .sort((a, b) => b.percent - a.percent);
  return outlookOf(
    {
      kind: "api",
      account: null,
      window: null,
      agents: on.map(([agentId]) => ({ agentId, name: ctx.agents.get(agentId)?.name ?? "" })),
      points,
      parts,
      steps: namedSteps(steps, new Set(parts.map((p) => p.agentId))),
    },
    f,
    money ? { spentUsd: nanoUsdToUsd(spent), budgetUsd: nanoUsdToUsd(budget) } : {},
  );
}

/** Of the plan's and the API's outlooks, the answer: whichever reaches its limit first, else the plan's. */
function answerOf(plans: (UsageOutlook | null)[], api: UsageOutlook | null): UsageOutlook | null {
  const known = plans.filter((o): o is UsageOutlook => o !== null);
  const short = [...known, ...(api ? [api] : [])]
    .filter((o) => o.full !== null)
    .sort((a, b) => Date.parse(a.full ?? "") - Date.parse(b.full ?? ""));
  if (short[0]) return short[0];
  return known.sort((a, b) => b.ends - a.ends)[0] ?? api;
}

/** The accounts people's own AI for the team's right hand is on (`right_hand_brains`), each with the right hand. */
async function ownAiOf(db: Database, orgId: string): Promise<{ key: string; agentId: string }[]> {
  const { agents, machineAccounts, rightHandBrains } = schema;
  const rows = await db
    .select({
      agentId: agents.id,
      brain: rightHandBrains.brain,
      // An account says its own computer; without one it is the computer's own sign-in.
      machineId: sql<string>`coalesce(${machineAccounts.machineId}, ${rightHandBrains.machineId})`,
      accountId: rightHandBrains.brainAccountId,
    })
    .from(rightHandBrains)
    .innerJoin(
      agents,
      and(eq(agents.orgId, rightHandBrains.orgId), isNotNull(agents.builtin), isNull(agents.archivedAt)),
    )
    .leftJoin(
      machineAccounts,
      and(eq(machineAccounts.orgId, rightHandBrains.orgId), eq(machineAccounts.id, rightHandBrains.brainAccountId)),
    )
    .where(eq(rightHandBrains.orgId, orgId));
  return rows.map((r) => ({ key: sourceKeyOf(r.machineId, r.brain, r.accountId), agentId: r.agentId }));
}

/**
 * Who makes a model, for its logo: the catalog's provider, else the maker a plan's list names (a plan row's provider
 * is the account's kind: MiniMax M3 on OpenCode Go through Claude Code says `claude`), else that kind.
 */
const makerOf = (model: string, kind: string) => modelInfo(model)?.provider ?? planModelMaker(model) ?? kind;

/** The connection in a custom id is irrelevant for a catalog match. Keep unknown deployments scoped to their key. */
function modelKeyOf({ model, kind }: UsageRow) {
  const deployment = kind === "custom" && model ? parseCustomModel(model)?.model : undefined;
  if (!deployment) return catalogModelOf(model) ?? model ?? kind;
  const catalogId = catalogModelOf(deployment);
  return catalogId && Object.hasOwn(MODEL_CATALOG, catalogId) ? catalogId : (model ?? kind);
}

export async function orgUsageOverview(
  db: Database,
  userId: string,
  orgId: string,
  period: UsageOverviewPeriod = "month",
  now = new Date(),
  /** One source's key (`UsageOverviewSource.key`, or any login of its seat) to narrow the view to; null: every one. */
  account: string | null = null,
  /** Says which agents on the API have a key to call it with; absent: they all do. */
  gateway?: Pick<ModelGateway, "hasModelCredential">,
  /** The reader's time zone (IANA), for the hours the runs started at. */
  zone = "UTC",
): Promise<UsageOverview> {
  await requirePermission(db, userId, orgId, "read");
  const { span, last, before } = overviewSpan(period, now);
  const counted = (s: Span, only?: SQL) =>
    and(
      eq(usageRecords.orgId, orgId),
      gte(usageRecords.createdAt, new Date(s.from)),
      lt(usageRecords.createdAt, new Date(s.until)),
      sql`${usageRecords.agentId} is not null`,
      // As the usage views read them (`readUsageRows`): plans' rows and the agents' own calls.
      or(eq(usageRecords.billedTo, "plan"), eq(usageRecords.kind, "agent")),
      sql`${usageRecords.provider} <> ${WEB_USAGE_PROVIDER}`,
      ...(only ? [only] : []),
    );
  const usage = readUsageRows(db, orgId, new Date(span.from), { until: new Date(span.until) });
  const [ctx, money, rows, everyone, answered, ownAi] = await Promise.all([
    loadUsageContext(db, orgId),
    canViewCost(db, userId, orgId),
    usage,
    // Run counts use the same model aliases as the token totals. One account's counts wait for its logins below.
    account === null ? usage.then((rows) => runHours(db, counted(span), zone, rows)) : NO_HOURS,
    // Every account's runs still, in one account's view.
    account === null
      ? []
      : db
          .select({ key: ROW_KEY, n: sql<string>`count(distinct ${usageRecords.runId})` })
          .from(usageRecords)
          .where(counted(span))
          .groupBy(ROW_KEY),
    ownAiOf(db, orgId),
  ]);

  // The accounts the agents think with now, and the agents on the API. With no key to call it, an agent on the API is
  // one that waits for an AI: it uses none yet.
  const inUse = new Map<string, string[]>();
  let onApi: string[] = [];
  for (const [id, a] of ctx.agents) {
    if (a.archived) continue;
    const key = currentAccountKey(ctx, id);
    if (key) inUse.set(key, [...(inUse.get(key) ?? []), id]);
    else if (a.brain === "model") onApi.push(id);
  }
  if (gateway && onApi.length > 0) {
    const ai = await agentAiStates({ db, gateway }, orgId, onApi);
    onApi = onApi.filter((id) => ai.get(id)?.state !== "no_ai");
  }
  // Who uses each account: the team's right hand too, on the plan of each person whose own AI thinks for it (ADR 0137
  // §11), as the account's page counts it. That is one person's conversation, so it never makes the account the answer.
  const using = new Map(inUse);
  for (const { key, agentId } of ownAi) {
    const there = using.get(key) ?? [];
    if (!there.includes(agentId)) using.set(key, [...there, agentId]);
  }
  // Every account the workspace has, as Uso's list by account has them: the ones no agent thinks with now too (their
  // limits still count for whoever moves an agent onto them), and those that thought in this period.
  const idle = new Set<string>();
  for (const { row } of ctx.accounts.values()) idle.add(sourceKeyOf(row.machineId, row.kind, row.id));
  for (const r of rows) if (r.machineId && r.plan) idle.add(r.key);
  for (const key of using.keys()) idle.delete(key);
  const usages = [...using.keys(), ...idle].map((k) => usageAccountOf(ctx, k, userId)?.usage ?? null);
  const hourly = await hourlyPlanRows(db, orgId, usages, now);
  const month = overviewSpan("month", now).span;
  const spent = await apiOutlook(
    db,
    orgId,
    ctx,
    onApi,
    money,
    async () =>
      period === "month"
        ? rows
        : await readUsageRows(db, orgId, new Date(month.from), { until: new Date(month.until) }),
    now,
  );

  // Where the tokens go: every account and the API, one seat's logins as one.
  const sourceKeys = new Set([...using.keys(), ...idle, ...rows.map((r) => r.key)]);
  if (onApi.length > 0) using.set(API_USAGE_KEY, onApi);
  if (onApi.length > 0 || spent) sourceKeys.add(API_USAGE_KEY);
  const sources = sourcesOf(ctx, userId, sourceKeys, using);
  const sourceOf = new Map(sources.flatMap((s) => [...s.keys].map((k) => [k, s] as const)));
  const chosen = account === null ? null : (sourceOf.get(account) ?? null);
  // An account no longer there narrows to nothing: the app goes back to every account.
  const viewRows = account === null ? rows : chosen ? rows.filter((r) => chosen.keys.has(r.key)) : [];
  const only = chosen ? keysWhere(chosen.keys) : undefined;
  const [hours, [earlier]] =
    account !== null && !chosen
      ? [NO_HOURS, [{ n: "0" }]]
      : await Promise.all([
          account === null ? everyone : runHours(db, counted(span, only), zone, viewRows),
          db
            .select({
              n: sql<string>`coalesce(sum(${usageRecords.inputTokens}::bigint + ${usageRecords.outputTokens} + ${usageRecords.cacheReadTokens} + ${usageRecords.cacheWriteTokens}), 0)`,
            })
            .from(usageRecords)
            .where(counted(before, only)),
        ]);

  const total = sumOf();
  const models = new Map<string, Sum & { provider: string; agents: Map<string, number> }>();
  const agentSums = new Map<string, Sum>();
  const perDay = new Map<string, Omit<UsageOverview["days"][number], "date">>();
  // Without `view_usage`, only the agents whose details the viewer sees, as the API's list (`orgPlanUsage`).
  const seen = money ? null : await agentIdsWithDetails(db, userId, orgId);
  const named = usageNamedOnAccounts(ctx, seen);
  for (const r of viewRows) {
    add(total, r);
    const key = modelKeyOf(r);
    const model = models.get(key) ?? { ...sumOf(), provider: makerOf(key, r.kind), agents: new Map() };
    add(model, r);
    const visible = !seen || seen.has(r.agentId);
    if (visible) model.agents.set(r.agentId, (model.agents.get(r.agentId) ?? 0) + tokensOf(r));
    models.set(key, model);
    const agent = agentSums.get(r.agentId) ?? sumOf();
    add(agent, r);
    agentSums.set(r.agentId, agent);
    const day = perDay.get(r.bucket) ?? { tokens: {}, sources: {}, agents: {} };
    day.tokens[key] = (day.tokens[key] ?? 0) + tokensOf(r);
    const source = sourceOf.get(r.key)?.key ?? r.key;
    day.sources[source] = (day.sources[source] ?? 0) + tokensOf(r);
    if (visible) day.agents[r.agentId] = (day.agents[r.agentId] ?? 0) + tokensOf(r);
    perDay.set(r.bucket, day);
  }
  const days: UsageOverview["days"] = [];
  for (let t = span.from; t < span.until; t += DAY) {
    days.push({ date: dayOf(t), ...(perDay.get(dayOf(t)) ?? { tokens: {}, sources: {}, agents: {} }) });
  }

  const agentList = [...agentSums]
    .filter(([id]) => !seen || seen.has(id))
    .map(([agentId, s]) => ({
      agentId,
      // Archived agents too: their use still counts.
      name: ctx.agents.get(agentId)?.name ?? "",
      tokens: s.tokens,
      kinds: s.kinds,
      ...runsOf(hours.agent, [agentId]),
      ...moneyOf(s, money),
      ...savedOf(s, money),
    }))
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  const modelList = [...models]
    .map(([key, s]) => ({
      key,
      label: modelInfo(key)?.label ?? planModelById(key)?.label ?? null,
      provider: s.provider,
      agents: [...s.agents].sort(([, a], [, b]) => b - a).map(([id]) => id),
      tokens: s.tokens,
      kinds: s.kinds,
      ...runsOf(hours.model, [key]),
      ...moneyOf(s, money),
      ...savedOf(s, money),
    }))
    .sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key));

  // Each agent's spend only where the viewer sees it, as the API's list by agent (`orgPlanUsage`): the rest is "others".
  const shownParts = spent?.parts.filter((p) => !seen || seen.has(p.agentId)) ?? [];
  const api = spent && {
    ...spent,
    agents: spent.agents.filter((a) => named(a.agentId, false)),
    parts: shownParts,
    steps: namedSteps(spent.steps, new Set(shownParts.map((p) => p.agentId))),
  };
  // The answer: among the accounts agents think with now and the API; for one account, its own.
  const answer = answerOf(
    sources
      .filter((s) => [...s.keys].some((key) => inUse.has(key)))
      .map((s) => planOutlook(ctx, s, hourly, now.getTime(), named)),
    api,
  );
  const outlook =
    account === null
      ? answer
      : chosen?.key === API_USAGE_KEY
        ? api
        : chosen
          ? planOutlook(ctx, chosen, hourly, now.getTime(), named)
          : null;

  // The other accounts as an older app lists them, one row per login: every account's view only.
  const answered_ = outlook?.kind === "plan" && outlook.account ? sourceOf.get(outlook.account.key) : undefined;
  const fullest = (u: PlanUsage | null) => Math.max(0, ...(u?.windows.map((w) => w.usedPercent) ?? []));
  const parted = (key: AccountKeys, usage: PlanUsage | null, mine: boolean) =>
    usage ? planUsageForView(ctx, key, usage, hourly, now, (id) => named(id, mine)) : null;
  const nameOf = (agentId: string) => ctx.agents.get(agentId)?.name ?? "";
  const users = (ids: readonly string[], mine: boolean) =>
    ids.filter((id) => named(id, mine)).map((agentId) => ({ agentId, name: nameOf(agentId) }));
  const accounts =
    account !== null
      ? []
      : [...using.keys(), ...idle]
          .flatMap((key) => {
            const found = usageAccountOf(ctx, key, userId);
            if (!found) return [];
            return [{ account: found.info, usage: found.usage, agents: users(using.get(key) ?? [], found.info.mine) }];
          })
          .filter((a) => !answered_?.keys.has(a.account.key))
          .sort(
            (a, b) =>
              Number(b.agents.length > 0) - Number(a.agents.length > 0) ||
              fullest(b.usage) - fullest(a.usage) ||
              a.account.key.localeCompare(b.account.key),
          )
          .map((a) => ({ ...a, usage: parted(a.account.key, a.usage, a.account.mine) }));

  // Each source's period and where it stands now.
  const sums = new Map<string, Sum>();
  for (const r of rows) {
    const key = sourceOf.get(r.key)?.key ?? r.key;
    const s = sums.get(key) ?? sumOf();
    add(s, r);
    sums.set(key, s);
  }
  const responses = new Map<string, number>();
  for (const { key, n } of answered) {
    const at = sourceOf.get(key)?.key ?? key;
    responses.set(at, (responses.get(at) ?? 0) + Number(n));
  }
  const budget: UsageOverviewSource["budget"] = spent && {
    percent: spent.used,
    ends: spent.ends,
    full: spent.full,
    ...(spent.spentUsd !== undefined && spent.budgetUsd !== undefined
      ? { spentUsd: spent.spentUsd, budgetUsd: spent.budgetUsd }
      : {}),
  };
  const sourceList: UsageOverviewSource[] = sources
    .map((s) => {
      const sum = sums.get(s.key) ?? sumOf();
      const api = s.key === API_USAGE_KEY;
      return {
        key: s.key,
        type: api ? ("api" as const) : ("plan" as const),
        kind: s.kind,
        account: s.found?.info ?? null,
        removed: s.removed,
        logins: s.keys.size,
        agents: users(s.agents, s.found?.info.mine === true),
        usage: s.found ? parted(s.keys, s.found.usage, s.found.info.mine) : null,
        budget: api ? budget : null,
        tokens: sum.tokens,
        kinds: sum.kinds,
        // In one account's view the others say only how many: nothing shows them alone there.
        ...(account === null || s === chosen
          ? runsOf(hours.source, s.keys)
          : { responses: responses.get(s.key) ?? 0, hours: [] }),
        ...moneyOf(sum, money),
        ...savedOf(sum, money),
      };
    })
    .sort(
      (a, b) =>
        b.tokens - a.tokens ||
        Number(b.agents.length > 0) - Number(a.agents.length > 0) ||
        (b.budget?.percent ?? fullest(b.usage)) - (a.budget?.percent ?? fullest(a.usage)) ||
        a.key.localeCompare(b.key),
    );

  const beforeTokens = Number(earlier?.n ?? 0);
  return {
    period,
    account: chosen?.key ?? account,
    from: dayOf(span.from),
    to: last,
    today: dayOf(Math.min(now.getTime(), span.until - 1)),
    money,
    days,
    tokens: total.tokens,
    kinds: total.kinds,
    ...runsOf(hours.all, [""]),
    before: beforeTokens > 0 ? beforeTokens : null,
    ...(money
      ? { usd: total.nano === null ? null : nanoUsdToUsd(total.nano), billedUsd: nanoUsdToUsd(total.nano ?? 0) }
      : {}),
    ...savedOf(total, money),
    models: modelList,
    agents: agentList,
    outlook,
    accounts,
    api:
      account === null && api && outlook?.kind !== "api"
        ? {
            percent: api.used,
            ends: api.ends,
            full: api.full,
            agents: api.agents,
            parts: api.parts,
            ...(api.spentUsd !== undefined && api.budgetUsd !== undefined
              ? { spentUsd: api.spentUsd, budgetUsd: api.budgetUsd }
              : {}),
          }
        : null,
    sources: sourceList,
  };
}
