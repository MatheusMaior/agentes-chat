import type { PosterAgent, PosterData, PosterId } from "@agenteschat/ui/usage/poster-data";
import type { TFunction } from "i18next";
import type { AgentGroup, AgentLookInput, UsageOverview, UsagePart } from "../api/types";
import { agentSections, NO_GROUP } from "./agent-groups";
import { hourLabel } from "./calendar";
import {
  dateFormat,
  formatInt,
  formatMonth,
  formatPercent,
  formatShortDate,
  formatTokensShort,
  joinNames,
} from "./format";
import { norm } from "./tool-review";
import {
  cacheShare,
  dayWord,
  limitSegments,
  limitState,
  modelName,
  niceStep,
  OTHER_MODELS,
  type OverviewSource,
  outlookWords,
  sourcePickLine,
  sourceState,
  usdText,
} from "./usage-overview";

/*
 * Configurações › IA e uso › Consumo as one page (ADR 0296, addendum of 2026-12-23), shared by the web and the phone:
 * the period by agent, by department, by model or by account, what the page says of one of them alone, its hours, and
 * the numbers and words of the pictures people share. The server sends numbers; every word is here.
 */

export type UsageBy = "agents" | "models" | "accounts";
/** Every way to look at the period: `UsageBy`'s, and by department where an app draws them. */
export type UsageWay = UsageBy | "departments";

/** One agent, department, model or account's part of the period: everything the page can say of it alone. */
export interface UsageCut {
  key: string;
  name: string;
  /** Under its name: an agent's answers, who uses a model, an account's plan. */
  sub: string | null;
  tokens: number;
  /** Its part of the period's tokens, 0 to 1. */
  share: number;
  /** Its tokens by day of the period so far. */
  days: number[];
  responses?: number;
  hours: number[];
  kinds?: UsageOverview["kinds"];
  usd?: number | null;
  estimate?: boolean;
  savedUsd?: number | null;
  /** The logo beside it: a model's maker. */
  provider?: string;
  /** A department's mark, and its tone. */
  mark?: { color: string; icon: string };
  source?: OverviewSource;
}

export interface UsageCuts<By extends UsageWay = UsageBy> {
  by: By;
  /** The biggest ones, a row and a tone each. */
  shown: UsageCut[];
  /** What the others used, and the agents the viewer doesn't see: one gray part. Null when it is next to nothing. */
  rest: UsageCut | null;
  /** Every one of them, for the full list. */
  all: UsageCut[];
}

/** As many rows as the list has beside the chart; one more than fits folds with the rest. */
const ROWS = 5;
/** Under half a percent, the rest is rounding, not a part. */
const LEAST_REST = 0.005;
/** A model names who uses it up to here, then counts them. */
const NAMED = 2;

const sum = (list: readonly number[]) => list.reduce((s, n) => s + n, 0);
const responsesText = (t: TFunction, locale: string, n: number) =>
  t("usageOverview.responses", { count: Math.round(n), n: formatInt(locale, n) });

/** Two parts' numbers together; one the server left out of either is left out of both. */
const both = (a: readonly number[] = [], b: readonly number[] = []) =>
  a.length === b.length ? a.map((n, i) => n + (b[i] ?? 0)) : [];

/**
 * The period by department, the biggest first and the agents in none last, each the sum of its agents: tokens and
 * shares, never an amount.
 */
function departmentCuts(t: TFunction, locale: string, agents: readonly UsageCut[], groups: readonly AgentGroup[]) {
  const { ungrouped, groups: sections } = agentSections(agents, groups, (c) => c.key);
  const cut = (key: string, name: string, mark: NonNullable<UsageCut["mark"]>, own: readonly UsageCut[]) => {
    const responses = own.every((c) => c.responses !== undefined) ? sum(own.map((c) => c.responses ?? 0)) : undefined;
    const kinds = own.every((c) => c.kinds)
      ? own.reduce(
          (all, { kinds: k }) => ({
            input: all.input + (k?.input ?? 0),
            output: all.output + (k?.output ?? 0),
            cacheRead: all.cacheRead + (k?.cacheRead ?? 0),
            cacheWrite: all.cacheWrite + (k?.cacheWrite ?? 0),
          }),
          { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        )
      : undefined;
    return {
      key,
      name,
      mark,
      sub: responses === undefined ? null : responsesText(t, locale, responses),
      tokens: sum(own.map((c) => c.tokens)),
      share: sum(own.map((c) => c.share)),
      days: own.map((c) => c.days).reduce(both),
      responses,
      hours: own.map((c) => c.hours).reduce(both),
      kinds,
    } satisfies UsageCut;
  };
  return [
    ...sections
      .filter((s) => s.items.length > 0)
      .map(({ group: g, items }) =>
        cut(g.id, g.name, { color: g.color ?? "graphite", icon: g.icon ?? "person" }, items),
      )
      .sort((a, b) => b.tokens - a.tokens),
    ...(ungrouped.length > 0
      ? [cut(NO_GROUP, t("agentGroups.none"), { color: "graphite", icon: "person" }, ungrouped)]
      : []),
  ];
}

/** The period by agent, by department (of `groups`), by model or by account. */
export function usageCuts<By extends UsageWay>(
  t: TFunction,
  locale: string,
  view: UsageOverview,
  sources: readonly OverviewSource[],
  by: By,
  groups: readonly AgentGroup[] = [],
): UsageCuts<By> {
  const total = Math.max(1, view.tokens);
  const part = (p: { tokens: number; usd?: number | null; estimate?: boolean } & UsagePart) => ({
    tokens: p.tokens,
    share: p.tokens / total,
    responses: p.responses,
    hours: p.hours ?? [],
    kinds: p.kinds,
    usd: p.usd,
    estimate: p.estimate,
    savedUsd: p.savedUsd,
  });
  const answers = (n: number | undefined) => (n === undefined ? null : responsesText(t, locale, n));
  const daysOf = (kind: "tokens" | "agents" | "sources", key: string) => view.days.map((d) => d[kind]?.[key] ?? 0);
  const agents = () =>
    view.agents.map((a) => ({
      ...part(a),
      key: a.agentId,
      name: a.name || t("channel.unknownAgent"),
      sub: answers(a.responses),
      days: daysOf("agents", a.agentId),
    }));
  const all: UsageCut[] =
    by === "agents"
      ? agents()
      : by === "departments"
        ? departmentCuts(t, locale, agents(), groups)
        : by === "models"
          ? view.models.map((m) => ({
              ...part(m),
              key: m.key,
              name: modelName(m),
              sub: usersOf(t, view, m.agents) ?? answers(m.responses),
              days: daysOf("tokens", m.key),
              provider: m.provider,
            }))
          : sources
              .filter((s) => s.tokens > 0)
              .map((s) => ({
                ...part(s),
                key: s.key,
                name: s.name,
                sub: sourcePickLine(s) ?? answers(s.responses),
                days: daysOf("sources", s.key),
                source: s,
              }));
  // The agents in no department keep their row: folded with some departments they would read as one.
  const last = all.at(-1)?.key === NO_GROUP ? 1 : 0;
  const shown = all.length > ROWS ? [...all.slice(0, ROWS - 1 - last), ...all.slice(all.length - last)] : all;
  const folded = all.length - shown.length;
  const tokens = view.tokens - sum(shown.map((c) => c.tokens));
  if (tokens / total < LEAST_REST && folded === 0) return { by, shown, rest: null, all };
  const known = shown.every((c) => c.responses !== undefined);
  const rest: UsageCut = {
    key: OTHER_MODELS,
    name: restName(t, by, folded),
    sub: null,
    tokens: Math.max(0, tokens),
    share: Math.max(0, tokens) / total,
    days: view.days.map((d, i) => Math.max(0, sum(Object.values(d.tokens)) - sum(shown.map((c) => c.days[i] ?? 0)))),
    responses: known ? Math.max(0, view.responses - sum(shown.map((c) => c.responses ?? 0))) : undefined,
    hours: [],
  };
  return { by, shown, rest, all };
}

function restName(t: TFunction, by: UsageWay, folded: number) {
  if (by === "models") return t("usageOverview.otherModels", { count: folded });
  if (by === "accounts") return t("usageOverview.otherAccounts", { count: folded });
  if (folded === 0) return t("usageOverview.otherAgents");
  return by === "departments"
    ? `+${t("team.sectorsCount", { count: folded })}`
    : t("usageViews.moreAgents", { count: folded });
}

/** From as many as this, the full list has a search. */
const SEARCHABLE = 7;
/** The full list's rows for a search: every word somewhere in the name, a model's id and maker too. */
export function matchCuts(cuts: UsageCuts<UsageWay>, query: string) {
  const searchable = cuts.all.length >= SEARCHABLE;
  const words = searchable ? norm(query.trim()).split(/\s+/).filter(Boolean) : [];
  const named = cuts.by === "agents" || cuts.by === "departments";
  const text = (c: UsageCut) => norm(named ? c.name : `${c.name} ${c.key} ${c.provider ?? ""}`);
  return { searchable, rows: cuts.all.filter((c) => words.every((word) => text(c).includes(word))) };
}

/** Who uses a model, under its name: "Ada e Bento", "3 agentes"; null when none of them is in the viewer's sight. */
function usersOf(t: TFunction, view: UsageOverview, ids: readonly string[] | undefined) {
  const names = (ids ?? []).map((id) => view.agents.find((a) => a.agentId === id)?.name).filter((n) => n !== undefined);
  if (names.length === 0) return null;
  return names.length <= NAMED ? joinNames(names, t) : t("team.agents", { count: names.length });
}

/** An older server doesn't say who used each day: the columns show the period's total alone. */
export const splitsDays = (cuts: UsageCuts<UsageWay>) => cuts.shown.some((c) => c.days.some((n) => n > 0));

/** The first day of use: one column and nothing to compare it with. */
export const firstDay = (view: Pick<UsageOverview, "period" | "days" | "before">) =>
  view.period === "month" &&
  !view.before &&
  view.days.filter((d) => Object.values(d.tokens).some((n) => n > 0)).length === 1 &&
  sum(Object.values(view.days.at(-1)?.tokens ?? {})) > 0;

const capital = (words: string, locale: string) => words.charAt(0).toLocaleUpperCase(locale) + words.slice(1);
const noon = (date: string) => new Date(`${date}T12:00:00Z`);

/** Over the period's number: "Dezembro até agora", "Últimos 7 dias". */
export function periodTitle(t: TFunction, locale: string, view: Pick<UsageOverview, "period" | "from">) {
  const month = capital(formatMonth(locale, noon(view.from)), locale);
  if (view.period === "month") return t("usageOverview.soFar", { month });
  return view.period === "lastMonth" ? month : t(`peopleUsage.period.${view.period}`);
}

/** Under it: "tokens em 4.812 respostas", or "tokens" where nobody counted the answers. */
export const tokensIn = (t: TFunction, locale: string, responses: number | undefined) =>
  responses === undefined
    ? t("usageOverview.tokensOnly")
    : t("usageOverview.tokensIn", { responses: responsesText(t, locale, responses) });

/** How the period compares with the one before it, or how much of it one part is. */
export function compareLine(t: TFunction, locale: string, view: UsageOverview, cut: UsageCut | null) {
  if (cut)
    return t(view.account ? "usageOverview.shareOfAccount" : "usageOverview.shareOf", {
      percent: formatPercent(locale, cut.share * 100),
    });
  if (!view.before || view.before <= 0) return null;
  const change = ((view.tokens - view.before) / view.before) * 100;
  if (Math.abs(change) < 1) return capital(t("usageOverview.change.same"), locale);
  const from = noon(view.from);
  const month = formatMonth(locale, new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - 1, 15)));
  return t(change > 0 ? "usageOverview.change.more" : "usageOverview.change.less", {
    percent: formatPercent(locale, Math.abs(change)),
    than: t(`usageOverview.than.${view.period}`, { month }),
  });
}

/** The day that used the most, by its place; -1 with no use. */
export const recordDay = (days: readonly number[]) =>
  days.reduce((best, n, i) => (n > 0 && n > (days[best] ?? 0) ? i : best), -1);

/** The record day of the period, or of one part alone, and who used it the most: an agent's face, a department's mark. */
export function recordUse(cuts: UsageCuts<UsageWay>, totals: readonly number[], cut: UsageCut | null) {
  const own = cut && splitsDays(cuts) ? cut.days : totals;
  const at = recordDay(own);
  if (at < 0) return null;
  const best =
    (cuts.by !== "agents" && cuts.by !== "departments") || !splitsDays(cuts)
      ? null
      : (cut ?? cuts.shown.reduce<UsageCut | null>((a, c) => ((c.days[at] ?? 0) > (a?.days[at] ?? 0) ? c : a), null));
  return { at, tokens: own[at] ?? 0, best };
}

/** The round numbers the chart is read by, up to the tallest day. */
export function dayMarks(max: number) {
  const step = niceStep(max, 3);
  return [1, 2, 3, 4].map((k) => k * step).filter((n) => n <= max);
}

/** "qua., 10 de dez.": a day as a reading of the chart names it. */
export const dayName = (locale: string, date: string) =>
  dateFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(noon(date));

/**
 * Who used the day in place `i`, the biggest first and the folded ones last, as many as `most`; none where the server
 * doesn't split its days.
 */
export function dayParts(cuts: UsageCuts<UsageWay>, i: number, most: number) {
  if (!splitsDays(cuts)) return [];
  const at = (c: UsageCut) => ({ key: c.key, name: c.name, tokens: c.days[i] ?? 0 });
  const shown = cuts.shown.map(at).sort((a, b) => b.tokens - a.tokens);
  return [...shown, ...(cuts.rest ? [at(cuts.rest)] : [])].filter((c) => c.tokens > 0).slice(0, most);
}

/** The answers given from midnight to 7. */
const NIGHT_HOURS = 7;
/** The answers at each hour from midnight to 6, every day of the week together. */
export const nightAnswers = (hours: readonly number[]) =>
  Array.from({ length: NIGHT_HOURS }, (_, h) => sum(Array.from({ length: 7 }, (_, day) => hours[day * 24 + h] ?? 0)));

export interface UsageFact {
  key: "record" | "night" | "each" | "cost";
  label: string;
  value: string;
  /** A smaller line under it. */
  more?: string;
}

/** The row of numbers under the chart, of everything or of one part: only what the server said. */
export function usageFacts(t: TFunction, locale: string, view: UsageOverview, cut: UsageCut | null): UsageFact[] {
  const facts: UsageFact[] = [];
  const days = cut ? cut.days : view.days.map((d) => sum(Object.values(d.tokens)));
  const best = view.days[recordDay(days)];
  if (best)
    facts.push({
      key: "record",
      label: t("usageOverview.facts.record"),
      value: dateFormat(locale, { day: "numeric", month: "long", timeZone: "UTC" }).format(noon(best.date)),
    });
  const hours = cut ? cut.hours : (view.hours ?? []);
  if (hours.length > 0)
    facts.push({
      key: "night",
      label: t("usageOverview.facts.night"),
      value: responsesText(t, locale, sum(nightAnswers(hours))),
    });
  const { tokens, responses } = cut ?? view;
  if (responses)
    facts.push({
      key: "each",
      label: t("usageOverview.facts.each"),
      value: t("usageOverview.facts.tokens", { n: formatTokensShort(t, locale, tokens / responses) }),
    });
  // What the keys charged alone: an older server's estimate of a plan's use is an amount nobody paid.
  const billed = cut ? (cut.estimate ? 0 : (cut.usd ?? 0)) : (view.billedUsd ?? 0);
  if (billed > 0) facts.push({ key: "cost", label: t("usageOverview.facts.billed"), value: usdText(locale, billed) });
  return facts;
}

/** The hours people usually work: from Monday to Friday, 9 to 18. */
const officeHour = (day: number, hour: number) => day >= 1 && day <= 5 && hour >= 9 && hour < 18;

/** "terça-feira, 15:00": a place in the week's hours (Sunday's midnight is 0). */
export function hourName(locale: string, at: number, weekday: "long" | "short" = "long") {
  // 1 March 2026 was a Sunday.
  const day = new Date(Date.UTC(2026, 2, 1 + Math.floor(at / 24), 12));
  const name = dateFormat(locale, { weekday, timeZone: "UTC" }).format(day).replace(/\.$/, "");
  return `${name}, ${hourLabel(locale, at % 24)}`;
}
/** The week's days as the chart's rows name them, for the hours' own first index of each. */
export const weekdayName = (locale: string, at: number) => hourName(locale, at, "short").split(",")[0] ?? "";

export interface UsageHours {
  title: string;
  line: string;
  /** The busiest hour's answers, to shade the others by. */
  max: number;
}

/** When the agents (or one part) answer: the week's peak and how much of it falls out of office hours. */
export function usageHours(t: TFunction, locale: string, view: UsageOverview, cut: UsageCut | null): UsageHours | null {
  const hours = cut ? cut.hours : (view.hours ?? []);
  const all = sum(hours);
  if (all <= 0) return null;
  const max = Math.max(...hours);
  const off = sum(hours.filter((_, i) => !officeHour(Math.floor(i / 24), i % 24)));
  return {
    title: cut ? t("usageOverview.when.titleOf", { name: cut.name }) : t("usageOverview.when.title"),
    line: t("usageOverview.when.line", {
      peak: hourName(locale, hours.indexOf(max)),
      percent: formatPercent(locale, Math.round((off / all) * 100)),
    }),
    max,
  };
}

/** What a square of the week's hours says: "ter., 15:00: 74 respostas". */
export const hourTip = (t: TFunction, locale: string, at: number, count: number) =>
  `${hourName(locale, at)}: ${responsesText(t, locale, count)}`;

export interface UsageKind {
  key: "cacheRead" | "input" | "cacheWrite" | "output";
  label: string;
  tokens: number;
}

/** What the tokens were, and what the cache spared: in money for who sees it, else its part of what was read. */
export function usageKinds(t: TFunction, locale: string, view: UsageOverview, cut: UsageCut | null) {
  const kinds = cut ? cut.kinds : view.kinds;
  if (!kinds) return null;
  const order = ["cacheRead", "input", "cacheWrite", "output"] as const;
  const list = order.map((key): UsageKind => ({ key, label: t(`usageOverview.kinds.${key}`), tokens: kinds[key] }));
  if (sum(list.map((k) => k.tokens)) <= 0) return null;
  const saved = (cut ?? view).savedUsd;
  const cache = cacheShare(kinds);
  const line =
    saved !== undefined && saved !== null && saved >= 0.01
      ? t("usageOverview.inside.saved", { usd: usdText(locale, saved) })
      : cache !== null && cache > 0
        ? t("usageOverview.inside.cached", { percent: formatPercent(locale, cache) })
        : null;
  return { list, line };
}

/** Whether the AI lasts, in one line: the state, the answer and, when it falls short, how long before it renews. */
export function statusLine(
  t: TFunction,
  locale: string,
  outlook: NonNullable<UsageOverview["outlook"]>,
  plans: number,
  now = new Date(),
) {
  const words = outlookWords(t, locale, outlook, plans, now);
  const short = words.short && !words.at && outlook.kind === "plan";
  return {
    ...words,
    line: short
      ? `${words.verdict} ${t("usageOverview.renewsOnly", { day: dayWord(t, locale, outlook.end, now) })}`
      : words.verdict,
  };
}

/** An account's tightest limit now, for its row: how much is left, where the time left stands, and what to say of it. */
export function accountLimit(t: TFunction, locale: string, source: OverviewSource, now = new Date()) {
  const bars = limitSegments(t, locale, source, now).filter((s) => s.left !== null);
  const tight = bars.reduce<(typeof bars)[number] | null>(
    (a, b) => (!a || (b.left ?? 0) < (a.left ?? 0) ? b : a),
    null,
  );
  const state = tight ? limitState(t, locale, source, now) : sourceState(t, locale, source, now);
  if (!tight) return state ? { left: null, pace: null, level: state.level, text: state.text } : null;
  const alert = state && state.level !== "ok" ? state.text : null;
  return { left: tight.left, pace: tight.pace, level: tight.level, text: alert ?? tight.label };
}

// ── The pictures ─────────────────────────────────────────────────────────────

/** As many agents as a picture has room for. */
const POSTER_AGENTS = 5;

/** What the pictures say: the numbers of every account's view, in the person's language. Null with nothing to show. */
export function posterData(
  t: TFunction,
  locale: string,
  view: UsageOverview,
  workspace: string,
  lookOf: (agentId: string) => AgentLookInput | null | undefined,
): PosterData | null {
  const days = view.days.map((d) => sum(Object.values(d.tokens)));
  const record = recordDay(days);
  const best = view.days[record];
  if (!best) return null;
  const agents = view.agents.slice(0, POSTER_AGENTS).map((a): PosterAgent => {
    const look = lookOf(a.agentId);
    return {
      id: a.agentId,
      name: a.name || t("channel.unknownAgent"),
      color: (look?.color ?? "sky") as PosterAgent["color"],
      eyes: look?.eyes as PosterAgent["eyes"],
      accessory: look?.accessory as PosterAgent["accessory"],
      share: a.tokens / Math.max(1, view.tokens),
      tokens: a.tokens,
      responses: a.responses,
      days: view.days.map((d) => d.agents?.[a.agentId] ?? 0),
      night: nightAnswers(a.hours ?? []),
    };
  });
  const tokens = view.tokens - sum(agents.map((a) => a.tokens));
  const responses = Math.max(0, view.responses - sum(agents.map((a) => a.responses ?? 0)));
  const lead = agents[0];
  const answers = responsesText(t, locale, view.responses);
  const billed = view.billedUsd ?? 0;
  const whole = view.period === "month" || view.period === "lastMonth";
  return {
    agents,
    rest: tokens > 0 ? { tokens, responses } : null,
    tokens: view.tokens,
    responses: view.responses,
    days,
    record,
    night: nightAnswers(view.hours ?? []),
    words: {
      workspace,
      period: whole
        ? dateFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(noon(view.from))
        : t(`peopleUsage.period.${view.period}`),
      number: (n) => formatInt(locale, n),
      tokens: (n) => formatTokensShort(t, locale, n),
      percent: (share) => formatPercent(locale, share * 100),
      unit: t("usagePoster.unit"),
      line: t("usagePoster.line", { count: view.days.length, responses: answers }),
      cost: billed > 0 ? usdText(locale, billed) : null,
      record: t("usageOverview.facts.record"),
      recordDay: formatShortDate(locale, best.date, false, "UTC"),
      recordTokens: formatTokensShort(t, locale, days[record] ?? 0),
      lead: lead ? t("usagePoster.lead", { name: lead.name }) : "",
      leadAnonymous: t("usagePoster.leadAnonymous"),
      leadLine:
        lead?.responses === undefined
          ? null
          : t("usagePoster.leadLine", {
              n: formatInt(locale, lead.responses),
              total: formatInt(locale, view.responses),
            }),
      agent: (n) => t("usagePoster.agent", { n }),
      others: t("usagePoster.others"),
      night: t("usagePoster.night", { count: sum(nightAnswers(view.hours ?? [])) }),
      hours: Array.from({ length: NIGHT_HOURS }, (_, h) => hourLabel(locale, h)),
      receipt: {
        title: t("usagePoster.receipt.title"),
        bill: t("usagePoster.receipt.bill"),
        agent: t("usagePoster.receipt.agent"),
        responses: t("usagePoster.receipt.responses"),
        tokens: t("usagePoster.receipt.tokens"),
        night: t("usagePoster.receipt.night"),
        cost: t("usageOverview.facts.billed"),
        sleep: t("usagePoster.receipt.sleep"),
        total: t("usagePoster.receipt.total"),
        thanks: t("usagePoster.receipt.thanks"),
      },
    },
  };
}

/** A picture in words, for who can't see it: what it says in large letters, no agent's name where it shows none. */
export function posterAlt(t: TFunction, { words, tokens, night }: PosterData, id: PosterId, names = true) {
  const total = `${words.tokens(tokens)} ${words.unit}`;
  const said = {
    city: total,
    team: (names && words.lead) || words.leadAnonymous,
    night: `${words.number(sum(night))} ${words.night}`,
    receipt: `${words.receipt.bill} ${total}`,
  }[id];
  return `${t(`usageShare.pictures.${id}`)}: ${said}`;
}

/** The picture's file: the period and which one it is, in no language ("agentes-chat-2026-12-city.png"). */
export const posterFile = (view: Pick<UsageOverview, "period" | "from" | "today">, id: string) =>
  `agentes-chat-${view.period === "month" || view.period === "lastMonth" ? view.from.slice(0, 7) : view.today}-${id}.png`;
