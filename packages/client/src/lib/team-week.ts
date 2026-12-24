import type { TFunction } from "i18next";
import { type Approval, type Proposal, QUALITY_MEASURES, type QualityMeasure, type WaitingItem } from "../api/types";
import { clockHour, durationText, formatInt, formatPercent, formatUsd, keepWhole } from "./format";
import { agentGrammar } from "./grammar";

/**
 * Lodi's weekly card (ADR 0137 §9, `meta.actionCard` of kind `team_week`): the week's numbers, what worked and a row
 * per fix, each applied as whoever clicks through the path its own card uses. Mirrors
 * packages/engine/src/team-week.ts.
 */

export type TeamWeekRow =
  | { id: string; kind: "approvals"; agentId: string; approvalIds: string[]; since: string }
  /** A how-to of the reader's agent reused past the bar that nobody vouched for yet (ADR 0167): "Virar skill?". */
  | { id: string; kind: "howto"; agentId: string; itemId: string; title: string; uses: number }
  | { id: string; kind: "budget"; agentId: string; proposalId: string; stops: number; from: number; to: number }
  | { id: string; kind: "channel"; agentId: string; proposalId: string; channelId: string }
  | { id: string; kind: "unanswered"; channelId: string; count: number }
  | {
      id: string;
      kind: "routine";
      agentId: string;
      channelId: string;
      dm: boolean;
      text: string;
      count: number;
      hour: number;
    }
  | {
      id: string;
      kind: "stalled";
      issueId: string;
      number: number;
      title: string;
      steps: number[];
      onNumber: number;
      hours: number;
      agentId: string | null;
    }
  /** What waits on the reader besides approvals: how many, every inbox row it counted and since when. */
  | { id: string; kind: "waiting"; count: number; ids: string[]; agentId: string | null; since: string }
  /**
   * An agent's runs in one conversation that failed, or that wait on a plan, a budget or a computer (`held`), with the
   * cause (`STUCK_CAUSES`, any other reads as `other`). `dm`: the reader's own DM with it. `issueNumber`: a task's.
   */
  | {
      id: string;
      kind: "stuck";
      agentId: string;
      channelId: string;
      dm: boolean;
      issueNumber?: number;
      code: string;
      count: number;
      held: boolean;
    }
  /** An agent idle for four weeks, with no routine and no open task: a settings proposal to archive it. */
  | { id: string; kind: "retire"; agentId: string; proposalId: string }
  /** An agent on a large model whose work is light: a settings proposal for the next model down. */
  | { id: string; kind: "model"; agentId: string; proposalId: string; from: string; to: string }
  /**
   * One measure of an agent's week far off its own usual (`now`, `usual` in the measure's unit, `qualityValue`).
   * Applied, the reader asks the right hand for a change to its instructions or its settings (`fix`).
   */
  | {
      id: string;
      kind: "quality";
      agentId: string;
      measure: QualityMeasure;
      now: number;
      usual: number;
      fix: "instructions" | "settings";
    }
  /**
   * A number the reader named as telling them their week went well, as it read at the slot (`before`: the week
   * before; `change`: percent on it, rounded). It leads the card and opens where it comes from.
   */
  | {
      id: string;
      kind: "kpi";
      kpiId: string;
      name: string;
      value: number;
      prefix?: string;
      suffix?: string;
      before: number | null;
      change: number | null;
      higherIsBetter: boolean;
      place: KpiPlace | null;
    };

/** Where a number's row opens: its widget's board, its routine's report, or the agent whose query reads it. */
export type KpiPlace =
  | { to: "board"; dashboardId: string }
  | { to: "channel"; channelId: string }
  | { to: "dm"; agentId: string; channelId: string }
  | { to: "agent"; agentId: string };

/** The causes of a stuck row this build words. */
export const STUCK_CAUSES = ["budget", "plan", "computer", "key", "ai", "other"] as const;

export type TeamWeekHighlight =
  | { kind: "runs"; agentId: string; channelId: string; count: number }
  | { kind: "tasks"; agentId: string; count: number };

export interface TeamWeekCard {
  kind: "team_week";
  forUserId: string;
  /** "Resumo do dia" (`day`) or the week's (absent on older cards). */
  period?: "day" | "week";
  from: string;
  to: string;
  timezone: string;
  stats: { done: number; stuck: number; waiting: number; spentNanoUsd: number; budgetNanoUsd: number };
  worked: TeamWeekHighlight[];
  rows: TeamWeekRow[];
  proposalIds: string[];
  /** Rows applied on the card, by row id. */
  done: Record<string, { byUserId: string; at: string; routineId?: string }>;
  /** Rows put away alone, by row id. Apart from `done`, which builds from before it read as applied. */
  skipped?: Record<string, { byUserId: string; at: string }>;
  /** Rows whose kind the reader said "Less of this" to (each is in `skipped` too). */
  less?: Record<string, { byUserId: string; at: string }>;
  /** The week's card: a few sentences on top, from the server's facts alone. */
  lead?: string;
  dismissedAt: string | null;
}

/**
 * "Agora não" for the card, a row applied, one suggestion put away alone (`skip`, "Dispensar"), or that kind of row
 * stopped for the reader (`less`, "Menos disso").
 */
export type TeamWeekAct = { dismiss: true } | { rowId: string; text?: string; skip?: true; less?: true };

/** The row kinds this build words and applies. A newer server's other kinds are left off the card. */
const ROW_KINDS: readonly TeamWeekRow["kind"][] = [
  "approvals",
  "howto",
  "budget",
  "channel",
  "unanswered",
  "routine",
  "stalled",
  "waiting",
  "stuck",
  "retire",
  "model",
  "quality",
  "kpi",
];

/** The reader's own numbers, then what waits on them and what is stuck, lead the card, whichever list they came in. */
const LEADS: readonly TeamWeekRow["kind"][] = ["kpi", "approvals", "waiting", "stuck"];
const rank = (r: TeamWeekRow) => (LEADS.includes(r.kind) ? LEADS.indexOf(r.kind) : LEADS.length);

const knownRows = (rows: unknown): TeamWeekRow[] =>
  (Array.isArray(rows) ? rows : []).filter(
    (r: { kind?: unknown; measure?: unknown } | null) =>
      (ROW_KINDS as readonly unknown[]).includes(r?.kind) &&
      // A measure a newer server added has no words here.
      (r?.kind !== "quality" || (QUALITY_MEASURES as readonly unknown[]).includes(r.measure)),
  );

/**
 * The card as this build draws it. Its rows are `rows` then `moreRows`: kinds added after the first builds travel in
 * `moreRows`, which those builds never read, since a kind they do not know would break their card.
 */
export function teamWeekCardOf(meta: Record<string, unknown> | null | undefined): TeamWeekCard | null {
  const c = meta?.actionCard as (Partial<TeamWeekCard> & { moreRows?: unknown }) | undefined;
  if (c?.kind !== "team_week" || typeof c.forUserId !== "string" || !Array.isArray(c.rows) || !c.stats) return null;
  const { moreRows, ...card } = c;
  return {
    ...(card as TeamWeekCard),
    rows: [...knownRows(c.rows), ...knownRows(moreRows)].sort((a, b) => rank(a) - rank(b)),
    worked: Array.isArray(c.worked) ? c.worked : [],
    proposalIds: Array.isArray(c.proposalIds) ? c.proposalIds : [],
    done: c.done && typeof c.done === "object" ? c.done : {},
    dismissedAt: typeof c.dismissedAt === "string" ? c.dismissedAt : null,
  };
}

/**
 * Where a row stands, from the card and live data: open, applied (Undo where it has one), put away by its reader, or
 * nothing left to do.
 */
export type TeamWeekRowState = "open" | "done" | "skipped" | "gone";

export function teamWeekRowState(
  card: TeamWeekCard,
  row: TeamWeekRow,
  live: {
    proposals: Proposal[];
    approvals: Approval[] | undefined;
    /** The inbox rows that wait on the reader now (absent: not read yet). */
    waiting?: string[];
  },
): TeamWeekRowState {
  if (card.skipped?.[row.id]) return "skipped";
  if (card.done[row.id]) return "done";
  if (row.kind === "waiting")
    return !live.waiting || row.ids.some((id) => live.waiting?.includes(id)) ? "open" : "done";
  if (row.kind === "approvals") {
    if (!live.approvals) return "open";
    return row.approvalIds.some((id) => live.approvals?.find((a) => a.id === id)?.status === "pending")
      ? "open"
      : "done";
  }
  if ("proposalId" in row) {
    const p = live.proposals.find((x) => x.id === row.proposalId);
    if (!p || p.status === "pending") return p?.stale ? "gone" : "open";
    return p.status === "accepted" ? "done" : "gone";
  }
  return "open";
}

/**
 * Rows "Aplicar as N" runs: open ones that apply in one click. Approvals are read and decided one by one, what waits
 * or is stuck is opened where it is, and archiving an agent is its own tap.
 */
export const appliesInBulk = (row: TeamWeekRow) => !LEADS.includes(row.kind) && row.kind !== "retire";

/** What an ended row says: put away by "Menos disso", put away alone, or nothing left to do. */
export const teamWeekEndedKey = (card: Pick<TeamWeekCard, "less">, row: TeamWeekRow, state: TeamWeekRowState) =>
  state === "gone"
    ? "teamWeek.gone"
    : row.kind === "kpi"
      ? "teamWeek.kpi.stopped"
      : card.less?.[row.id]
        ? "teamWeek.lessDone"
        : "teamWeek.skipped";

/**
 * The one way out at the end of a row that opens a place: "Less of this" stops its kind, and a number the reader named
 * is stopped alone ("Stop tracking").
 */
export const teamWeekLessOf = (
  row: TeamWeekRow,
): { key: "teamWeek.kpi.stop" | "teamWeek.less"; act: { skip: true } | { less: true } } =>
  row.kind === "kpi"
    ? { key: "teamWeek.kpi.stop", act: { skip: true } }
    : { key: "teamWeek.less", act: { less: true } };

/** Rows with "Dispensar": a suggestion its reader can put away for good, alone. */
export const skipsAlone = (row: TeamWeekRow) =>
  row.kind === "retire" || row.kind === "model" || row.kind === "unanswered" || row.kind === "quality";

/**
 * Rows that open where they are instead of applying (approvals to decide, what waits on the reader, an agent that
 * stopped): a row with a chevron, never marked.
 */
export const opensPlace = (row: TeamWeekRow) => LEADS.includes(row.kind);

/**
 * Marked as the card shows: what its one button applies unless the reader unmarks it. Archiving an agent starts
 * unmarked, as it never applied with the rest.
 */
export const markedAtFirst = appliesInBulk;

/** Rows the card marks, about one agent (null: about none, a channel's questions or a task with no agent). */
export interface TeamWeekGroup {
  agentId: string | null;
  rows: TeamWeekRow[];
}

/**
 * The rows to mark, grouped under their agent's face in the order each agent first shows; a row about no agent is
 * its own group.
 */
export function teamWeekGroups(rows: readonly TeamWeekRow[]): TeamWeekGroup[] {
  const groups: TeamWeekGroup[] = [];
  for (const row of rows) {
    if (opensPlace(row)) continue;
    const agentId = "agentId" in row ? row.agentId : null;
    const same = agentId ? groups.find((g) => g.agentId === agentId) : undefined;
    if (same) same.rows.push(row);
    else groups.push({ agentId, rows: [row] });
  }
  return groups;
}

/** Where a row's button goes when it opens a screen in place of applying a fix. Null: it applies. */
export type TeamWeekPlace = { to: "waiting" } | { to: "task"; number: number } | KpiPlace;

export function teamWeekRowPlace(row: TeamWeekRow): TeamWeekPlace | null {
  if (row.kind === "waiting") return { to: "waiting" };
  if (row.kind === "kpi") return row.place;
  if (row.kind !== "stuck") return null;
  if (row.issueNumber != null) return { to: "task", number: row.issueNumber };
  return row.dm
    ? { to: "dm", agentId: row.agentId, channelId: row.channelId }
    : { to: "channel", channelId: row.channelId };
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "28 out." — a card's day, in the reader's language; the date is the workspace's, never shifted by the device. */
export function weekDay(locale: string, ymd: string) {
  const m = DATE.exec(ymd);
  if (!m) return ymd;
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }).format(at);
}

/** "17:00" / "5:00 PM": an hour of the day in the reader's language. */
export const hourText = (locale: string, hour: number) =>
  new Intl.DateTimeFormat(locale, { hour: clockHour(locale), minute: "2-digit", timeZone: "UTC" }).format(
    new Date(Date.UTC(2026, 10, 1, hour)),
  );

/** "Monday": a day of the week (0 = Sunday) in the reader's language. */
export const dayText = (locale: string, day: number) =>
  new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2026, 10, 1 + day, 12)),
  );

type Say = (key: string, options?: Record<string, unknown>) => string;

/** "R$ 18.400", "$3,600", "12%": a number the reader named, in their language, with its currency or unit. */
export function kpiValueText(locale: string, row: { value: number; prefix?: string; suffix?: string }) {
  const n = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(row.value);
  const prefix = row.prefix ? `${row.prefix}${row.prefix.length > 1 ? "\u00a0" : ""}` : "";
  const suffix = row.suffix ? `${row.suffix === "%" ? "" : "\u00a0"}${row.suffix}` : "";
  return `${prefix}${n}${suffix}`;
}

/** How a number moved on last week, in plain words. */
function kpiMoveText(say: Say, locale: string, row: Extract<TeamWeekRow, { kind: "kpi" }>) {
  if (row.before === null) return say("teamWeek.kpi.first");
  if (row.value === row.before) return say("teamWeek.kpi.same");
  if (row.change === null || row.change === 0)
    return say("teamWeek.kpi.from", { before: kpiValueText(locale, { ...row, value: row.before }) });
  return say(row.change > 0 ? "teamWeek.kpi.up" : "teamWeek.kpi.down", { change: Math.abs(row.change) });
}

/** The card's title key: "Resumo do dia" or "Semana da equipe". */
export const teamWeekTitleKey = (card: Pick<TeamWeekCard, "period">) =>
  card.period === "day" ? ("teamWeek.dayTitle" as const) : ("teamWeek.title" as const);

/** A single item in the daily summary needs no second heading. */
export function teamWeekSectionKey(card: Pick<TeamWeekCard, "period" | "rows">) {
  if (card.period !== "day") return "teamWeek.improve";
  return card.rows.length > 1 ? "teamWeek.needsYou" : null;
}

/** Names the rows need, from the reader's directory. */
export interface TeamWeekNames {
  agent: (id: string | null) => string;
  /** The agent's @handle, null when there is none. */
  handle: (id: string | null) => string | null;
  channel: (id: string) => string;
  usd: (nanoUsd: number) => string;
  join: (names: string[]) => string;
  /** "seg., 9:41": when an approval started waiting. */
  since: (iso: string) => string;
  /** A model's name from its id. Absent: the id as it is. */
  model?: (id: string) => string;
}

/**
 * A measure's value as the reader reads it: a count, a percent, a time or dollars. Shared by the card's rows and the
 * agent's "Desempenho".
 */
export function qualityValue(t: TFunction, locale: string, measure: QualityMeasure, value: number) {
  if (measure === "failed" || measure === "refused") return formatPercent(locale, value);
  if (measure === "slow") return durationText(t, value * 1000);
  if (measure === "cost") return formatUsd(locale, value / 1_000_000_000);
  return formatInt(locale, value);
}

/** A quality row's measure this week and its usual, each a sentence. */
function qualityWords(t: TFunction, locale: string, row: Extract<TeamWeekRow, { kind: "quality" }>) {
  const say = t as unknown as Say;
  const perWeek = row.measure === "redo" || row.measure === "setbacks";
  return {
    what: say(`teamWeek.quality.${row.measure}`, {
      count: row.now,
      now: qualityValue(t, locale, row.measure, row.now),
    }),
    usual: say(perWeek ? "teamWeek.quality.usualWeek" : "teamWeek.quality.usual", {
      usual: qualityValue(t, locale, row.measure, row.usual),
    }),
  };
}

/** The inbox can identify a single open request without repeating its private text in Lodi's DM. */
type WaitingRequest = Pick<WaitingItem, "id" | "kind" | "source">;

function waitingTitle(
  say: Say,
  row: Extract<TeamWeekRow, { kind: "waiting" }>,
  names: TeamWeekNames,
  waiting?: readonly WaitingRequest[],
) {
  if (row.count === 1 && row.agentId) {
    const item = waiting?.find((i) => i.id === row.ids[0]);
    const name = names.agent(row.agentId);
    const ask = (kind: "question" | "secret" | "browser" | "desktop") =>
      say(`ask.bar.${kind}`, { name }).replace(/<\/?b>/g, "");
    if (item?.kind === "agent_question") return ask("question");
    if (item?.kind === "secret_request") return ask("secret");
    if (item?.kind === "browser_handoff") return ask(item.source.screen === "desktop" ? "desktop" : "browser");
  }
  return say("teamWeek.waiting.title", { count: row.count });
}

/** A row's title, its line and its button, in the reader's language. */
export function teamWeekRowText(
  t: TFunction,
  locale: string,
  row: TeamWeekRow,
  n: TeamWeekNames,
  waiting?: readonly WaitingRequest[],
) {
  const say = t as unknown as Say;
  const named = (id: string | null) => agentGrammar(n.agent(id));
  switch (row.kind) {
    case "kpi":
      return {
        title: say("teamWeek.kpi.title", { name: row.name, value: kpiValueText(locale, row) }),
        line: kpiMoveText(say, locale, row),
        action: say("teamWeek.kpi.action"),
      };
    case "approvals":
      return {
        title: say("teamWeek.approvals.title", { name: n.agent(row.agentId), count: row.approvalIds.length }),
        line: say("teamWeek.approvals.line", { since: n.since(row.since) }),
        action: say("teamWeek.approvals.action"),
      };
    case "budget":
      return {
        title: say("teamWeek.budget.title", { ...named(row.agentId), from: n.usd(row.from), to: n.usd(row.to) }),
        line: say("teamWeek.budget.line", { count: row.stops }),
        action: say("rightHand.card.apply"),
      };
    case "channel":
      return {
        title: say("teamWeek.channel.title", { ...named(row.agentId), channel: n.channel(row.channelId) }),
        line: say("teamWeek.channel.line", named(row.agentId)),
        action: say("rightHand.card.apply"),
      };
    case "unanswered":
      return {
        title: say("teamWeek.unanswered.title", { channel: n.channel(row.channelId) }),
        line: say("teamWeek.unanswered.line", { count: row.count, channel: n.channel(row.channelId) }),
        action: say("teamWeek.unanswered.action"),
      };
    case "routine":
      return {
        title: say("teamWeek.routine.title", { ...named(row.agentId), time: hourText(locale, row.hour) }),
        line: say("teamWeek.routine.line", { count: row.count, text: row.text }),
        action: say("teamWeek.routine.action"),
      };
    case "howto":
      return {
        title: say("teamWeek.howto.title", { ...named(row.agentId), what: row.title }),
        line: say("teamWeek.howto.line", { uses: row.uses }),
        action: say("teamWeek.howto.action"),
      };
    case "stalled": {
      const steps = n.join(row.steps.map((s) => `#${s}`));
      return {
        title: say("teamWeek.stalled.title", { number: row.number, title: row.title }),
        line: say("teamWeek.stalled.line", { count: row.steps.length, steps, hours: row.hours, on: row.onNumber }),
        action: say("teamWeek.stalled.action"),
      };
    }
    case "retire":
      return {
        title: say("teamWeek.retire.title", named(row.agentId)),
        line: say("teamWeek.retire.line"),
        action: say("teamWeek.retire.action"),
      };
    case "model":
      return {
        // A model's name and its number stay on one line ("Claude Sonnet 5.5").
        title: say("teamWeek.model.title", { name: n.agent(row.agentId), to: keepWhole(n.model?.(row.to) ?? row.to) }),
        line: say("teamWeek.model.line", { from: keepWhole(n.model?.(row.from) ?? row.from) }),
        action: say("rightHand.card.apply"),
      };
    case "waiting":
      return {
        title: waitingTitle(say, row, n, waiting),
        line: say("teamWeek.waiting.line", { count: row.count, since: n.since(row.since) }),
        action: say("teamWeek.waiting.action"),
      };
    case "quality": {
      const words = qualityWords(t, locale, row);
      return {
        title: words.what,
        line: `${words.usual} ${say(`teamWeek.quality.fix.${row.fix}`)}`,
        action: say("teamWeek.quality.action"),
      };
    }
    case "stuck": {
      const cause = (STUCK_CAUSES as readonly string[]).includes(row.code) ? row.code : "other";
      return {
        title: row.held
          ? say("teamWeek.stuck.heldTitle", { name: n.agent(row.agentId) })
          : say("teamWeek.stuck.title", { name: n.agent(row.agentId), count: row.count }),
        line: say(`teamWeek.stuck.why.${cause}`),
        action: say("teamWeek.stuck.action"),
      };
    }
  }
}

/**
 * A group's line by its agent's face: what the agent learned when every row is a how-to, else its name. Null for a row
 * about no agent, which shows its own title.
 */
export function teamWeekGroupTitle(t: TFunction, group: TeamWeekGroup, n: TeamWeekNames): string | null {
  if (!group.agentId) return null;
  const say = t as unknown as Say;
  const name = n.agent(group.agentId);
  return group.rows.every((r) => r.kind === "howto")
    ? say("teamWeek.howto.group", { name, count: group.rows.length })
    : name;
}

/** A row's words under its agent's face: its title without the agent's name, then its line. */
export function teamWeekItemText(t: TFunction, locale: string, row: TeamWeekRow, n: TeamWeekNames) {
  const say = t as unknown as Say;
  switch (row.kind) {
    case "howto":
      return { title: row.title, line: say("teamWeek.howto.uses", { uses: row.uses }) };
    case "budget":
      return {
        title: say("teamWeek.budget.item", { from: n.usd(row.from), to: n.usd(row.to) }),
        line: say("teamWeek.budget.line", { count: row.stops }),
      };
    case "channel":
      return {
        title: say("teamWeek.channel.item", { channel: n.channel(row.channelId) }),
        line: say("teamWeek.channel.line", agentGrammar(n.agent(row.agentId))),
      };
    case "routine":
      return {
        title: say("teamWeek.routine.item", { time: hourText(locale, row.hour) }),
        line: say("teamWeek.routine.line", { count: row.count, text: row.text }),
      };
    case "retire":
      return { title: say("teamWeek.retire.item"), line: say("teamWeek.retire.line") };
    case "model":
      return {
        title: say("teamWeek.model.item", { to: keepWhole(n.model?.(row.to) ?? row.to) }),
        line: say("teamWeek.model.line", { from: keepWhole(n.model?.(row.from) ?? row.from) }),
      };
    default: {
      const text = teamWeekRowText(t, locale, row, n);
      return { title: text.title, line: text.line };
    }
  }
}

/** The card's one button for the marked rows: what it does when they are all how-tos, else how many it applies. */
export function teamWeekApplyLabel(t: TFunction, marked: readonly TeamWeekRow[]): string {
  const say = t as unknown as Say;
  return marked.length > 0 && marked.every((r) => r.kind === "howto")
    ? say("teamWeek.howto.applyAll", { count: marked.length })
    : say("teamWeek.applyAll", { count: marked.length });
}

/**
 * What a row sends as the person (`unanswered` and `quality`: to the right hand; `stalled`: in the task's
 * conversation).
 */
export function teamWeekRowMessage(
  t: TFunction,
  row: TeamWeekRow,
  n: TeamWeekNames,
  locale: string,
): string | undefined {
  const say = t as unknown as Say;
  if (row.kind === "unanswered") return say("teamWeek.unanswered.message", { channel: n.channel(row.channelId) });
  if (row.kind === "quality") {
    const words = qualityWords(t, locale, row);
    return say(`teamWeek.quality.message.${row.fix}`, { name: n.agent(row.agentId), ...words });
  }
  if (row.kind !== "stalled") return undefined;
  const handle = n.handle(row.agentId);
  const steps = n.join(row.steps.map((s) => `#${s}`));
  return handle
    ? say("teamWeek.stalled.message", { handle, steps, on: row.onNumber })
    : say("teamWeek.stalled.messageNoAgent", { steps, on: row.onNumber });
}

/** The line a row applied here shows (a settings row shows its receipt instead). */
export function teamWeekDoneText(t: TFunction, row: TeamWeekRow, rightHandName: string) {
  const say = t as unknown as Say;
  if (row.kind === "routine") return say("teamWeek.routine.done");
  if (row.kind === "unanswered" || row.kind === "quality")
    return say("teamWeek.unanswered.done", agentGrammar(rightHandName));
  if (row.kind === "stalled") return say("teamWeek.stalled.done");
  if (row.kind === "howto") return say("teamWeek.howto.done");
  if (row.kind === "waiting") return say("teamWeek.waiting.done");
  return say("teamWeek.applied");
}
