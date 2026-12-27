import {
  type AccountKind,
  isAccountKind,
  type PlanUsage,
  type PlanWindow,
  type PlanWindowKind,
} from "@agenteschat/adapters";
import { and, type Database, eq, gte, inArray, isNull, lt, or, schema, sql } from "@agenteschat/db";
import { nanoUsdToUsd, pricedModelOf, summedCostNanoUsd } from "@agenteschat/providers";
import { modelLimitOf } from "@agenteschat/providers/plans";
import { agentIdsWithDetails, canTalkTo, isPrivateAgent, speakerFor } from "./audience";
import { sha256 } from "./crypto";
import { NotFoundError } from "./errors";
import { isNamedAccount, LISTED_ACCOUNT_STATUSES, type PlanServes, servesOf, usageFor } from "./machine-accounts";
import { requirePermission } from "./organizations";
import { agentBudgetsThisMonth, budgetPercent, canViewCost, monthStartUtc } from "./usage";
import { WEB_USAGE_PROVIDER } from "./web-tools";

const { usageRecords, agents, agentRuns, agentConsultations, machines, machineAccounts, users } = schema;

/*
 * The usage views (ADR 0063): Configurações › Uso (every plan account by
 * computer, then the API per agent) and an agent's "Uso" tab (its month by
 * account and day, the account it thinks with now). The windows are what the
 * runner last said about each account (`machine_accounts.usage`, and
 * `machines.executors.ownUsage` for a computer's own sign-in); plan tokens
 * say which account they spent (`usage_records.machine_id`,
 * `brain_account_id`). Providers only give the whole account's percentage,
 * so an agent's part of a window is an estimate: that percentage × the
 * agent's share of what the account spent since the window started, weighted
 * by API prices. Everyone sees tokens and percentages; an account's email
 * only its owner; money only `view_usage`.
 */

/** Where usage went that is no plan account: the organization's API. */
const API_SOURCE = "api";
/** An account's key: `machineId:kind:accountId`, or `machineId:kind:computer` for that computer's own sign-in. */
export const sourceKeyOf = (machineId: string, kind: string, accountId: string | null) =>
  `${machineId}:${kind}:${accountId ?? "computer"}`;

/** How long a window is, to know when it started; a provider's own (`other`) has no known length. */
const WINDOW_MINUTES: Partial<Record<PlanWindowKind, number>> = {
  five_hour: 300,
  seven_day: 10_080,
  seven_day_opus: 10_080,
  seven_day_sonnet: 10_080,
  monthly: 30 * 1440,
};
/** A model's own weekly window counts only that model's use. */
const WINDOW_MODEL: Partial<Record<PlanWindowKind, string>> = { seven_day_opus: "opus", seven_day_sonnet: "sonnet" };

export interface PlanWindowParts extends PlanWindow {
  /** Each agent's estimated part of `usedPercent`, biggest first; null for a window of unknown length (no estimate). */
  agents: { agentId: string; name: string; percent: number }[] | null;
}

export interface PlanAccountInfo {
  key: string;
  machineId: string;
  machineName: string;
  kind: AccountKind;
  /** Null: the computer's own sign-in ("Conta deste computador"). */
  accountId: string | null;
  /** Null for the computer's own sign-in (the app names it). */
  label: string | null;
  /** Its owner gave it its name (`isNamedAccount`); false for the computer's own sign-in. */
  named: boolean;
  plan: string | null;
  /** A key account's coding plan (`zai`, `kimi`…). */
  provider: string | null;
  /** Whose it is: its owner, or the person who connected the computer for its own sign-in. */
  ownerName: string | null;
  /** The viewer owns it. */
  mine: boolean;
  /** Its owner's eyes only. */
  email: string | null;
  signedOut: boolean;
  /** Who it thinks for (ADR 0059 §3); null for the computer's own sign-in, which thinks for its pairer's agents. */
  serves: PlanServes | null;
  /**
   * The same seat signed in on one computer by anyone in the workspace (its maker, plan and email, opaque): logins with
   * one `seat` are one account, whoever connected them. Per computer, as "Quem usa" changes a computer's logins
   * (`sameLogins`). Null where that isn't known (a key, or no email yet).
   */
  seat: string | null;
}

/**
 * What a plan's use was for: work one agent handed another (the run a consultation started), a routine's run (in the
 * background, no long work behind it), or the rest, people's conversations (calls with no run too: the router).
 */
export type UseKind = "handoffs" | "people" | "routines";
const USE_KINDS: readonly UseKind[] = ["handoffs", "people", "routines"];
/** The share of the week (in points of its percent) handoffs must reach, leading the other kinds, to suggest asking the agent directly. */
const HANDOFF_HINT_PERCENT = 30;

export interface PlanAccountUsage extends PlanAccountInfo {
  /**
   * The plan's windows as last reported, each with the agents' parts, and the models at a limit of their own that
   * still hold (`models`: the quota per model, which the windows can't show); null: not known yet.
   */
  usage: (Omit<PlanUsage, "windows"> & { windows: PlanWindowParts[] }) | null;
  /** This month per agent, biggest first; `now`: the agent thinks with this account today. */
  agents: { agentId: string; name: string; tokens: number; now: boolean }[];
  monthTokens: number;
  /**
   * This month's tokens by what they were for, with each kind's estimated part of the window the agents' list splits
   * (the week, else the first with parts; null: none has parts). Kinds with neither are left out.
   */
  kinds: { kind: UseKind; tokens: number; percent: number | null }[];
  /**
   * Handoffs between agents led the week with at least 30 points: the agent that took most of that handed work,
   * for the viewer to ask directly. Null otherwise, or when the viewer may not talk to it.
   */
  hint: { kind: "handoffs"; agentId: string } | null;
}

interface Counts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}
export const tokensOf = (u: Counts) => u.input + u.output + u.cacheRead + u.cacheWrite;

/**
 * What these tokens (an hour's or a day's) would cost through the API, in nano-USD: a model newer than the catalog at
 * its family's newest row (`pricedModelOf`); null for a model of no known maker.
 */
export function apiNano(model: string | null, u: Counts): number | null {
  const id = pricedModelOf(model)?.id;
  return id
    ? summedCostNanoUsd(id, {
        inputTokens: u.input,
        outputTokens: u.output,
        cacheReadTokens: u.cacheRead,
        cacheWriteTokens: u.cacheWrite,
      })
    : null;
}

interface UsageRow extends Counts {
  agentId: string;
  /** An account's key, `plan:<kind>` (plan rows from before accounts were recorded) or `api`. */
  key: string;
  plan: boolean;
  machineId: string | null;
  kind: string;
  /** Null where the read didn't ask (`uses`). */
  use: UseKind | null;
  model: string | null;
  costNano: number;
  /** `YYYY-MM-DD`, or `YYYY-MM-DDTHH` by hour (UTC). */
  bucket: string;
}

interface ReadOptions {
  agentId?: string;
  hourly?: boolean;
  planOnly?: boolean;
  until?: Date;
  /** What each row was for (`UsageRow.use`), which looks up every row's run. */
  uses?: boolean;
}

async function readUsage(db: Database, orgId: string, since: Date, opts: ReadOptions = {}): Promise<UsageRow[]> {
  // A literal, never a parameter: Postgres must see the same expression in the select and the group by.
  const fmt = sql.raw(opts.hourly ? `'YYYY-MM-DD"T"HH24'` : `'YYYY-MM-DD'`);
  const bucket = sql<string>`to_char(${usageRecords.createdAt} at time zone 'UTC', ${fmt})`;
  // Literals inline for the same reason as `fmt`. The join is on the runs' primary key, within the org, so only its runs are read.
  const use = sql<UseKind | null>`case
    when ${usageRecords.runId} is null then 'people'
    when exists (select 1 from ${agentConsultations} where ${agentConsultations.targetRunId} = ${usageRecords.runId}) then 'handoffs'
    when ${agentRuns.background} and ${agentRuns.workId} is null then 'routines'
    else 'people' end`;
  const query = db
    .select({
      agentId: usageRecords.agentId,
      billedTo: usageRecords.billedTo,
      machineId: usageRecords.machineId,
      accountId: usageRecords.brainAccountId,
      provider: usageRecords.provider,
      model: usageRecords.model,
      bucket,
      use: opts.uses ? use : sql<null>`null`,
      input: sql<string>`sum(${usageRecords.inputTokens})`,
      output: sql<string>`sum(${usageRecords.outputTokens})`,
      cacheRead: sql<string>`sum(${usageRecords.cacheReadTokens})`,
      cacheWrite: sql<string>`sum(${usageRecords.cacheWriteTokens})`,
      cost: sql<string>`sum(${usageRecords.costNanoUsd})`,
    })
    .from(usageRecords)
    .$dynamic();
  if (opts.uses) query.leftJoin(agentRuns, and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, usageRecords.runId)));
  const rows = await query
    .where(
      and(
        eq(usageRecords.orgId, orgId),
        gte(usageRecords.createdAt, since),
        ...(opts.until ? [lt(usageRecords.createdAt, opts.until)] : []),
        sql`${usageRecords.agentId} is not null`,
        // A plan's rows, the router's too (they spend its limits), and the agent's own calls: Jev's and the router's
        // on a key are recorded with its id but are no API use of its own (`agentBudgetsThisMonth`).
        or(eq(usageRecords.billedTo, "plan"), eq(usageRecords.kind, "agent")),
        sql`${usageRecords.provider} <> ${WEB_USAGE_PROVIDER}`,
        ...(opts.agentId ? [eq(usageRecords.agentId, opts.agentId)] : []),
        ...(opts.planOnly ? [eq(usageRecords.billedTo, "plan")] : []),
      ),
    )
    .groupBy(
      usageRecords.agentId,
      usageRecords.billedTo,
      usageRecords.machineId,
      usageRecords.brainAccountId,
      usageRecords.provider,
      usageRecords.model,
      bucket,
      ...(opts.uses ? [use] : []),
    );
  return rows.map((r) => {
    const plan = r.billedTo === "plan";
    return {
      agentId: r.agentId ?? "",
      key: !plan ? API_SOURCE : r.machineId ? sourceKeyOf(r.machineId, r.provider, r.accountId) : `plan:${r.provider}`,
      plan,
      machineId: plan ? r.machineId : null,
      kind: r.provider,
      use: r.use,
      model: r.model,
      costNano: Number(r.cost),
      bucket: r.bucket,
      input: Number(r.input),
      output: Number(r.output),
      cacheRead: Number(r.cacheRead),
      cacheWrite: Number(r.cacheWrite),
    };
  });
}

interface Context {
  machines: Map<
    string,
    {
      name: string;
      pairer: string | null;
      pairerName: string | null;
      own: Partial<Record<AccountKind, PlanUsage>>;
      claudePlan: string | null;
      codexPlan: string | null;
      /** The CLIs its runner says are signed in on their own there (`claude auth status`, Codex's `account/read`). */
      signedIn: AccountKind[];
      /** The ones it says are signed out; in neither while it couldn't tell. */
      signedOut: AccountKind[];
    }
  >;
  accounts: Map<string, { row: typeof machineAccounts.$inferSelect; ownerName: string | null }>;
  agents: Map<
    string,
    {
      name: string;
      machineId: string | null;
      brain: string;
      accountId: string | null;
      ownerId: string | null;
      archived: boolean;
      audience: Pick<
        typeof agents.$inferSelect,
        "audienceMode" | "audienceUserIds" | "audienceRoleIds" | "ownerUserId" | "ownerRoleId" | "consultable" | "brain"
      >;
    }
  >;
}

/** The CLIs whose own sign-in on the computer its runner says is `loggedIn`. */
const ownSignInsOf = (executors: schema.MachineExecutors | null, loggedIn: boolean): AccountKind[] =>
  (["claude_code", "codex"] as const).filter(
    (k) => executors?.[k === "claude_code" ? "claude" : "codex"]?.loggedIn === loggedIn,
  );

async function loadContext(db: Database, orgId: string): Promise<Context> {
  const [machineRows, accountRows, agentRows] = await Promise.all([
    db
      .select({
        id: machines.id,
        name: machines.name,
        pairer: machines.pairedByUserId,
        pairerName: users.name,
        executors: machines.executors,
      })
      .from(machines)
      .leftJoin(users, eq(users.id, machines.pairedByUserId))
      .where(and(eq(machines.orgId, orgId), isNull(machines.deletedAt))),
    db
      .select({ row: machineAccounts, ownerName: users.name })
      .from(machineAccounts)
      .leftJoin(users, eq(users.id, machineAccounts.createdBy))
      .where(and(eq(machineAccounts.orgId, orgId), inArray(machineAccounts.status, LISTED_ACCOUNT_STATUSES))),
    db
      .select({
        id: agents.id,
        name: agents.name,
        machineId: agents.machineId,
        brain: agents.brain,
        accountId: agents.brainAccountId,
        ownerId: agents.ownerUserId,
        archivedAt: agents.archivedAt,
        audience: {
          audienceMode: agents.audienceMode,
          audienceUserIds: agents.audienceUserIds,
          audienceRoleIds: agents.audienceRoleIds,
          ownerUserId: agents.ownerUserId,
          ownerRoleId: agents.ownerRoleId,
          consultable: agents.consultable,
          brain: agents.brain,
        },
      })
      .from(agents)
      .where(eq(agents.orgId, orgId)),
  ]);
  return {
    machines: new Map(
      machineRows.map((m) => [
        m.id,
        {
          name: m.name,
          pairer: m.pairer,
          pairerName: m.pairerName,
          own: m.executors?.ownUsage ?? {},
          claudePlan: m.executors?.claude?.plan ?? null,
          codexPlan: m.executors?.codex?.plan ?? null,
          signedIn: ownSignInsOf(m.executors, true),
          signedOut: ownSignInsOf(m.executors, false),
        },
      ]),
    ),
    accounts: new Map(accountRows.map((a) => [a.row.id, a])),
    agents: new Map(
      agentRows.map((a) => [
        a.id,
        {
          name: a.name,
          machineId: a.machineId,
          brain: a.brain,
          accountId: a.accountId,
          ownerId: a.ownerId,
          archived: a.archivedAt !== null,
          audience: a.audience,
        },
      ]),
    ),
  };
}

/**
 * What thinks for one person where it differs from the agent's row: the right hand thinks with a person's own AI, or
 * a plan that serves them (`thinkingAgent`), while its row keeps the workspace's.
 */
export interface UsageThinker {
  brain: string;
  machineId: string | null;
  brainAccountId: string | null;
  ownerUserId: string | null;
}

/**
 * The account an agent thinks with today; null on the API, or on a computer's own sign-in that isn't its owner's or is
 * out: an agent taken off its last account is left there (`releaseAgents`), where often nobody ever signed in, and has
 * no AI.
 */
function currentKey(ctx: Context, agentId: string, thinker?: UsageThinker): string | null {
  const stored = ctx.agents.get(agentId);
  const a =
    stored && thinker
      ? {
          ...stored,
          brain: thinker.brain,
          machineId: thinker.machineId,
          accountId: thinker.brainAccountId,
          ownerId: thinker.ownerUserId,
        }
      : stored;
  if (!a || a.archived || !a.machineId || !isAccountKind(a.brain)) return null;
  // A computer's own sign-in thinks only for the agents of the person who connected it (ADR 0059 §3).
  const machine = ctx.machines.get(a.machineId);
  if (!a.accountId && (!machine?.pairer || machine.pairer !== a.ownerId || machine.signedOut.includes(a.brain)))
    return null;
  return sourceKeyOf(a.machineId, a.brain, a.accountId);
}

interface FoundAccount {
  info: PlanAccountInfo;
  usage: PlanUsage | null;
}

/** An account by its key, as the viewer (null: nobody) may see it, with its last windows; null once it is gone. */
function accountOf(ctx: Context, key: string, viewerId: string | null): FoundAccount | null {
  const [machineId = "", kind, ref] = key.split(":");
  const machine = ctx.machines.get(machineId);
  if (!machine || !isAccountKind(kind)) return null;
  if (ref === "computer") {
    return {
      info: {
        key,
        machineId,
        machineName: machine.name,
        kind,
        accountId: null,
        label: null,
        named: false,
        plan: kind === "claude_code" ? machine.claudePlan : kind === "codex" ? machine.codexPlan : null,
        provider: null,
        ownerName: machine.pairerName,
        mine: viewerId !== null && machine.pairer === viewerId,
        email: null,
        signedOut: machine.signedOut.includes(kind),
        serves: null,
        seat: null,
      },
      usage: usageFor(machine.own[kind] ?? null, viewerId !== null && machine.pairer === viewerId),
    };
  }
  const found = ref ? ctx.accounts.get(ref) : undefined;
  if (!found || found.row.machineId !== machineId || found.row.kind !== kind) return null;
  const { row, ownerName } = found;
  const mine = viewerId !== null && row.createdBy === viewerId;
  return {
    info: {
      key,
      machineId,
      machineName: machine.name,
      kind,
      accountId: row.id,
      label: row.label,
      named: isNamedAccount(row),
      plan: row.plan,
      provider: row.provider,
      ownerName,
      mine,
      email: mine ? row.email : null,
      signedOut: row.status === "signed_out",
      serves: servesOf(row.serves),
      seat:
        row.email && !row.provider
          ? sha256(
              `${row.orgId}:${row.machineId}:${row.kind}:${row.email.toLowerCase()}:${row.providerOrgId ?? ""}`,
            ).slice(0, 24)
          : null,
    },
    usage: usageFor(row.usage ?? null, mine),
  };
}

/** When a window started: `minutes` before it resets (unknown reset: the last `minutes`); null for an unknown length. */
function windowStart(w: PlanWindow, now: number): number | null {
  const minutes = WINDOW_MINUTES[w.kind];
  if (!minutes) return null;
  return (w.resetsAt ? Date.parse(w.resetsAt) : now) - minutes * 60_000;
}

/**
 * An account's key, or one seat's logins' keys: a plan's windows are the seat's, so they count what every login of it
 * spent (`PlanAccountInfo.seat`).
 */
export type AccountKeys = string | ReadonlySet<string>;
const hasKey = (keys: AccountKeys, key: string) => (typeof keys === "string" ? keys === key : keys.has(key));

/** The account's rows by hour since a window started (`only` its model's); null for a window of unknown length. */
function windowRows(w: PlanWindow, key: AccountKeys, hourly: UsageRow[], now: number): UsageRow[] | null {
  const start = windowStart(w, now);
  if (start === null) return null;
  const from = new Date(start).toISOString().slice(0, 13);
  const only = WINDOW_MODEL[w.kind];
  return hourly.filter((r) => hasKey(key, r.key) && r.bucket >= from && (!only || r.model?.includes(only)));
}

/**
 * Each part of a window, by `by` (an agent, a kind of use): its percent × that part's API-priced share of the
 * account's use since it started, biggest first; null for a window of unknown length.
 */
function partsOf(
  w: PlanWindow,
  key: AccountKeys,
  hourly: UsageRow[],
  now: number,
  by: (r: UsageRow) => string,
): { id: string; percent: number }[] | null {
  const inWindow = windowRows(w, key, hourly, now);
  if (inWindow === null) return null;
  // A window that already reset is empty again: its parts are the next window's to tell.
  if (w.usedPercent <= 0 || (w.resetsAt && Date.parse(w.resetsAt) <= now)) return [];
  const rows = inWindow.map((r) => ({ id: by(r), tokens: tokensOf(r), nano: apiNano(r.model, r) }));
  // A model without a price (Codex with no model chosen is stored as `codex`) weighs its tokens at the window's
  // average priced rate: a price is thousands of nano-USD per token, so a bare token count would weigh nothing.
  let pricedNano = 0;
  let pricedTokens = 0;
  for (const r of rows) {
    if (r.nano === null) continue;
    pricedNano += r.nano;
    pricedTokens += r.tokens;
  }
  const rate = pricedTokens > 0 ? pricedNano / pricedTokens : 1;
  const weights = new Map<string, number>();
  let total = 0;
  for (const r of rows) {
    const weight = r.nano ?? r.tokens * rate;
    weights.set(r.id, (weights.get(r.id) ?? 0) + weight);
    total += weight;
  }
  return [...weights]
    .map(([id, weight]) => ({ id, percent: Math.round(((w.usedPercent * weight) / total) * 10) / 10 }))
    .filter((p) => p.percent > 0)
    .sort((a, b) => b.percent - a.percent);
}

/** When the earliest of these windows started (at most a month back); null without windows. */
function earliestStart(usages: (PlanUsage | null)[], now: Date): number | null {
  const starts = usages.flatMap((u) => u?.windows.map((w) => windowStart(w, now.getTime()) ?? Infinity) ?? []);
  const earliest = Math.max(Math.min(...starts), now.getTime() - 32 * 86_400_000);
  return Number.isFinite(earliest) ? earliest : null;
}

/** Plan rows by hour since the earliest of these windows started; none without windows. */
async function hourlySince(db: Database, orgId: string, usages: (PlanUsage | null)[], now: Date) {
  const earliest = earliestStart(usages, now);
  return earliest === null ? [] : readUsage(db, orgId, new Date(earliest), { hourly: true, planOnly: true });
}

/**
 * The month's rows by day, and the plan rows by hour since the earliest of these windows started: one pass over the
 * table, as the two are mostly the same rows.
 */
async function monthAndHourly(
  db: Database,
  orgId: string,
  usages: (PlanUsage | null)[],
  now: Date,
  planOnly = false,
): Promise<{ month: UsageRow[]; hourly: UsageRow[] }> {
  const since = monthStartUtc(now);
  const windows = earliestStart(usages, now) ?? Infinity;
  const rows = await readUsage(db, orgId, new Date(Math.min(since.getTime(), windows)), {
    hourly: true,
    planOnly,
    uses: true,
  });
  const day = since.toISOString().slice(0, 10);
  const hour = windows === Infinity ? null : new Date(windows).toISOString().slice(0, 13);
  return {
    month: rows.flatMap((r) => (r.bucket >= day ? [{ ...r, bucket: r.bucket.slice(0, 10) }] : [])),
    hourly: hour === null ? [] : rows.filter((r) => r.plan && r.bucket >= hour),
  };
}

/**
 * A plan's reading as the usage views show it: its windows with each agent's estimated part, and the models at a
 * limit of their own that still hold (`modelLimitOf`). The rest of the engine's bookkeeping stays where it is: this
 * is a reading for the person, never the switch ("Automático" and its turns decide by themselves).
 */
function usageForView(
  ctx: Context,
  key: AccountKeys,
  usage: PlanUsage,
  hourly: UsageRow[],
  now: Date,
  names: (agentId: string) => boolean,
): NonNullable<PlanAccountUsage["usage"]> {
  const { models = {}, ...rest } = usage;
  const held = Object.entries(models).filter(([id]) => modelLimitOf(models, id, now.getTime()));
  return {
    ...rest,
    windows: usage.windows.map((w) => ({
      ...w,
      agents:
        partsOf(w, key, hourly, now.getTime(), (r) => r.agentId)
          ?.filter((p) => names(p.id))
          .map((p) => ({
            agentId: p.id,
            // Archived agents too: their use still counts, and the app no longer lists them.
            name: ctx.agents.get(p.id)?.name ?? "",
            percent: p.percent,
          })) ?? null,
    })),
    ...(held.length > 0 ? { models: Object.fromEntries(held) } : {}),
  };
}

/**
 * The kinds of use of an account, and the hint. The window is the one the agents' list splits (`accountShares` in
 * the client): the week while it has parts, else the first window with parts.
 */
function kindsOf(
  usage: PlanUsage | null,
  key: string,
  rows: UsageRow[],
  hourly: UsageRow[],
  now: number,
  mayTalk: (agentId: string) => boolean,
): Pick<PlanAccountUsage, "kinds" | "hint"> {
  const parted = (usage?.windows ?? []).flatMap((w) => {
    const parts = partsOf(w, key, hourly, now, (r) => r.use ?? "people");
    return parts && parts.length > 0 ? [{ w, parts }] : [];
  });
  const shown = parted.find((p) => p.w.kind === "seven_day") ?? parted[0] ?? null;
  const percentOf = (kind: UseKind) => (shown ? (shown.parts.find((p) => p.id === kind)?.percent ?? 0) : null);
  const kinds = USE_KINDS.map((kind) => ({
    kind,
    tokens: rows.filter((r) => r.use === kind).reduce((s, r) => s + tokensOf(r), 0),
    percent: percentOf(kind),
  })).filter((k) => k.tokens > 0 || (k.percent ?? 0) > 0);
  const handoffs = percentOf("handoffs") ?? 0;
  // The hint's words say "this week": another window's lead says nothing about the week.
  const leads =
    shown?.w.kind === "seven_day" &&
    handoffs >= HANDOFF_HINT_PERCENT &&
    handoffs >= (percentOf("people") ?? 0) &&
    handoffs >= (percentOf("routines") ?? 0);
  if (!leads) return { kinds, hint: null };
  const handed = new Map<string, number>();
  for (const r of windowRows(shown.w, key, hourly, now) ?? [])
    if (r.use === "handoffs") handed.set(r.agentId, (handed.get(r.agentId) ?? 0) + tokensOf(r));
  const top = [...handed].sort((a, b) => b[1] - a[1])[0]?.[0];
  return { kinds, hint: top && mayTalk(top) ? { kind: "handoffs", agentId: top } : null };
}

/**
 * Which agents a plan account's use names for a viewer: all but a teammate's private one (`isPrivateAgent`) whose
 * details they don't see (`seen`; null: they see every agent's use). An account of theirs (`mine`) names who uses it
 * whoever that is. What isn't named still counts in the account's totals.
 */
const namedOnAccounts = (ctx: Context, seen: ReadonlySet<string> | null) => (agentId: string, mine: boolean) => {
  const a = ctx.agents.get(agentId);
  return !seen || mine || !a || seen.has(agentId) || !isPrivateAgent(a.audience);
};

/** Who the viewer may message among the workspace's agents (null viewer: nobody). */
async function talkableBy(db: Database, orgId: string, ctx: Context, viewer: string | null) {
  if (!viewer) return () => false;
  const speaker = await speakerFor(db, orgId, viewer);
  return (agentId: string) => {
    const a = ctx.agents.get(agentId);
    return !!a && !a.archived && canTalkTo(a.audience, viewer, speaker);
  };
}

function accountUsage(
  ctx: Context,
  { info, usage }: FoundAccount,
  month: UsageRow[],
  hourly: UsageRow[],
  now: Date,
  mayTalk: (agentId: string) => boolean,
  named: ReturnType<typeof namedOnAccounts>,
): PlanAccountUsage {
  const names = (agentId: string) => named(agentId, info.mine);
  const rows = month.filter((r) => r.key === info.key);
  const tokens = new Map<string, number>();
  for (const r of rows) tokens.set(r.agentId, (tokens.get(r.agentId) ?? 0) + tokensOf(r));
  const usingNow = [...ctx.agents.keys()].filter((id) => currentKey(ctx, id) === info.key);
  for (const id of usingNow) if (!tokens.has(id)) tokens.set(id, 0);
  const list = [...tokens]
    .map(([agentId, n]) => ({
      agentId,
      name: ctx.agents.get(agentId)?.name ?? "",
      tokens: n,
      now: usingNow.includes(agentId),
    }))
    .sort((a, b) => b.tokens - a.tokens || Number(b.now) - Number(a.now) || a.name.localeCompare(b.name));
  const shown = usage ? usageForView(ctx, info.key, usage, hourly, now, names) : null;
  return {
    ...info,
    usage: shown,
    agents: list.filter((a) => names(a.agentId)),
    monthTokens: list.reduce((s, a) => s + a.tokens, 0),
    ...kindsOf(usage, info.key, rows, hourly, now.getTime(), mayTalk),
  };
}

export type { Context as UsageContext, FoundAccount as UsageAccount, UsageRow };
/** What the usage overview (`usage-overview.ts`, ADR 0296) reads the same way as these views. */
export {
  API_SOURCE as API_USAGE_KEY,
  accountOf as usageAccountOf,
  currentKey as currentAccountKey,
  hourlySince as hourlyPlanRows,
  loadContext as loadUsageContext,
  namedOnAccounts as usageNamedOnAccounts,
  partsOf as planWindowParts,
  readUsage as readUsageRows,
  usageForView as planUsageForView,
  windowRows as planWindowRows,
  windowStart as planWindowStart,
};

// ── Configurações › Uso ──────────────────────────────────────────────────────

export interface ApiAgentUsage {
  agentId: string;
  name: string;
  /** API tokens this month. */
  tokens: number;
  /** This month's spend over its budget. */
  budgetPercent: number;
  /** `view_usage` only. */
  costUsd?: number;
  budgetUsd?: number;
  budgetIsDefault?: boolean;
}

/** An agent's API month as Uso shows it: tokens and budget use for everyone, money only with `view_usage`. */
const apiUsageOf = (
  agentId: string,
  name: string,
  tokens: number,
  b: { spentNanoUsd: number; budgetNanoUsd: number; isDefault: boolean },
  money: boolean,
): ApiAgentUsage => ({
  agentId,
  name,
  tokens,
  budgetPercent: budgetPercent(b.spentNanoUsd, b.budgetNanoUsd),
  ...(money
    ? { costUsd: nanoUsdToUsd(b.spentNanoUsd), budgetUsd: nanoUsdToUsd(b.budgetNanoUsd), budgetIsDefault: b.isDefault }
    : {}),
});

export interface OrgPlanUsageView {
  /** `YYYY-MM` (UTC). */
  month: string;
  /** The viewer sees money (`view_usage`). */
  money: boolean;
  /**
   * Every plan account worth showing, by computer: the accounts added there, and a computer's own sign-in that agents
   * used this month or think with now, or (to the person who connected that computer) that its runner says is signed in.
   */
  accounts: PlanAccountUsage[];
  /** The agents that spent through the API this month. */
  api: ApiAgentUsage[];
}

export async function orgPlanUsage(
  db: Database,
  userId: string,
  orgId: string,
  now = new Date(),
): Promise<OrgPlanUsageView> {
  await requirePermission(db, userId, orgId, "read");
  const since = monthStartUtc(now);
  const context = loadContext(db, orgId);
  const [ctx, money, { month, hourly }, budgets] = await Promise.all([
    context,
    canViewCost(db, userId, orgId),
    context.then(({ accounts, machines }) =>
      monthAndHourly(
        db,
        orgId,
        [
          ...[...accounts.values()].map((a) => a.row.usage ?? null),
          ...[...machines.values()].flatMap((m) => Object.values(m.own)),
        ],
        now,
      ),
    ),
    agentBudgetsThisMonth(db, orgId, now),
  ]);
  const keys = new Set<string>();
  for (const { row } of ctx.accounts.values()) keys.add(sourceKeyOf(row.machineId, row.kind, row.id));
  for (const r of month) if (r.machineId) keys.add(r.key);
  // A computer's own sign-in is an account from when its runner says it's signed in, before any agent used it. Only to
  // the person who connected that computer: whether a CLI is signed in there is theirs alone (`AiComputer.own`).
  for (const [machineId, m] of ctx.machines)
    if (m.pairer === userId) for (const kind of m.signedIn) keys.add(sourceKeyOf(machineId, kind, null));
  for (const id of ctx.agents.keys()) {
    const key = currentKey(ctx, id);
    if (key) keys.add(key);
  }
  const found = [...keys].flatMap((k) => accountOf(ctx, k, userId) ?? []);
  const mayTalk = await talkableBy(db, orgId, ctx, userId);
  // Without `view_usage`, only the agents whose details the viewer sees (`seesAgentDetails`).
  const seen = money ? null : await agentIdsWithDetails(db, userId, orgId);
  const accounts = found
    .map((a) => accountUsage(ctx, a, month, hourly, now, mayTalk, namedOnAccounts(ctx, seen)))
    .sort(
      (a, b) =>
        a.machineName.localeCompare(b.machineName) ||
        a.machineId.localeCompare(b.machineId) ||
        b.monthTokens - a.monthTokens ||
        a.key.localeCompare(b.key),
    );

  const apiTokens = new Map<string, number>();
  for (const r of month) if (!r.plan) apiTokens.set(r.agentId, (apiTokens.get(r.agentId) ?? 0) + tokensOf(r));
  const api = [...budgets]
    .filter(([id, b]) => (b.spentNanoUsd > 0 || (apiTokens.get(id) ?? 0) > 0) && (!seen || seen.has(id)))
    .map(([agentId, b]) =>
      apiUsageOf(agentId, ctx.agents.get(agentId)?.name ?? "", apiTokens.get(agentId) ?? 0, b, money),
    )
    .sort((a, b) => b.budgetPercent - a.budgetPercent || b.tokens - a.tokens || a.name.localeCompare(b.name));
  return { month: since.toISOString().slice(0, 7), money, accounts, api };
}

// ── The agent's "Uso" tab ────────────────────────────────────────────────────

export interface AgentUsageSource {
  /** An account's key, `plan:<kind>` (plan rows from before accounts were recorded) or `api`. */
  key: string;
  type: "plan" | "api";
  kind: AccountKind | null;
  /** Null: the API, an account no longer there (`removed`), or plan usage from before accounts were recorded. */
  account: PlanAccountInfo | null;
  /** A plan account that was removed (or its computer). */
  removed: boolean;
  tokens: number;
  /** Share of the agent's month, 0–100. */
  share: number;
  /** The last day it was used this month (`YYYY-MM-DD`). */
  lastDay: string | null;
  /** The account it thinks with now. */
  now: boolean;
  /** API and `view_usage` only: what it cost. A plan is paid whole, whatever is used of it. */
  costUsd?: number;
  /** API: this month's spend over the agent's budget. */
  budgetPercent?: number;
}

export interface AgentPlanUsageView {
  month: string;
  money: boolean;
  tokens: number;
  /** Now first, then the biggest. */
  sources: AgentUsageSource[];
  /** Every day of the month so far (UTC): tokens per source key. */
  days: { date: string; tokens: Record<string, number> }[];
  /** The account it thinks with now, with its windows and every agent's part; null on the API. */
  current: PlanAccountUsage | null;
}

export async function agentPlanUsage(
  db: Database,
  userId: string,
  orgId: string,
  agentId: string,
  now = new Date(),
): Promise<AgentPlanUsageView> {
  await requirePermission(db, userId, orgId, "read");
  return (await agentUsageFor(db, userId, orgId, agentId, now)).view;
}

/**
 * The agent's "Uso" tab as `viewer` sees it (null: nobody, so no money), with the brain it thinks with and its API
 * month against its budget (null: an archived agent has none). The caller checks the viewer may read. `thinker`: what
 * thinks for the person a run answers, when it isn't the agent's row (`UsageThinker`).
 */
export async function agentUsageFor(
  db: Database,
  viewer: string | null,
  orgId: string,
  agentId: string,
  now = new Date(),
  thinker?: UsageThinker,
): Promise<{ view: AgentPlanUsageView; brain: string; api: ApiAgentUsage | null }> {
  const since = monthStartUtc(now);
  const [ctx, money, rows, budgets] = await Promise.all([
    loadContext(db, orgId),
    viewer ? canViewCost(db, viewer, orgId) : false,
    readUsage(db, orgId, since, { agentId }),
    agentBudgetsThisMonth(db, orgId, now),
  ]);
  if (!ctx.agents.has(agentId)) throw new NotFoundError("Agent not found");

  const total = rows.reduce((s, r) => s + tokensOf(r), 0);
  const curKey = currentKey(ctx, agentId, thinker);
  const groups = new Map<string, UsageRow[]>();
  for (const r of rows) groups.set(r.key, [...(groups.get(r.key) ?? []), r]);
  if (curKey && !groups.has(curKey)) groups.set(curKey, []);
  const budget = budgets.get(agentId);
  const sources: AgentUsageSource[] = [...groups].map(([key, list]) => {
    const tokens = list.reduce((s, r) => s + tokensOf(r), 0);
    const base = {
      key,
      tokens,
      share: total > 0 ? Math.round((tokens / total) * 1000) / 10 : 0,
      lastDay:
        list
          .map((r) => r.bucket)
          .sort()
          .at(-1) ?? null,
      now: key === curKey,
    };
    if (key === API_SOURCE) {
      const cost = list.reduce((n, r) => n + r.costNano, 0);
      return {
        ...base,
        type: "api" as const,
        kind: null,
        account: null,
        removed: false,
        ...(budget ? { budgetPercent: budgetPercent(budget.spentNanoUsd, budget.budgetNanoUsd) } : {}),
        ...(money ? { costUsd: nanoUsdToUsd(cost) } : {}),
      };
    }
    const account = accountOf(ctx, key, viewer)?.info ?? null;
    return {
      ...base,
      type: "plan" as const,
      kind: account?.kind ?? list.map((r) => r.kind).find(isAccountKind) ?? null,
      account,
      removed: !account && list.some((r) => r.machineId !== null),
    };
  });
  // Now first, then the biggest; a plan before the API on a tie.
  sources.sort(
    (a, b) =>
      Number(b.now) - Number(a.now) ||
      b.tokens - a.tokens ||
      Number(a.type === "api") - Number(b.type === "api") ||
      a.key.localeCompare(b.key),
  );

  const perDay = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const day = perDay.get(r.bucket) ?? {};
    day[r.key] = (day[r.key] ?? 0) + tokensOf(r);
    perDay.set(r.bucket, day);
  }
  const days: AgentPlanUsageView["days"] = [];
  for (let t = since.getTime(); t <= now.getTime(); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    days.push({ date, tokens: perDay.get(date) ?? {} });
  }

  // The account it thinks with now: every agent's use of it, for its windows and who shares it.
  const found = curKey ? accountOf(ctx, curKey, viewer) : null;
  let current: PlanAccountUsage | null = null;
  if (found) {
    const [{ month, hourly }, mayTalk, seen] = await Promise.all([
      monthAndHourly(db, orgId, [found.usage], now, true),
      talkableBy(db, orgId, ctx, viewer),
      money || !viewer ? null : agentIdsWithDetails(db, viewer, orgId),
    ]);
    current = accountUsage(ctx, found, month, hourly, now, mayTalk, namedOnAccounts(ctx, seen));
  }
  const view: AgentPlanUsageView = {
    month: since.toISOString().slice(0, 7),
    money,
    tokens: total,
    sources,
    days,
    current,
  };
  const agent = ctx.agents.get(agentId);
  const apiTokens = sources.find((s) => s.type === "api")?.tokens ?? 0;
  return {
    view,
    brain: thinker?.brain ?? agent?.brain ?? "model",
    api: budget ? apiUsageOf(agentId, agent?.name ?? "", apiTokens, budget, money) : null,
  };
}
