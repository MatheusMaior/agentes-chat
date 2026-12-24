import type { PeopleUsage, PersonUsage, UsageOutlook, UsageOverview } from "@agenteschat/client";
import { keys } from "@agenteschat/client";
import {
  capitalize,
  formatMonth,
  formatPercent,
  formatShortDate,
  formatTime,
  formatUsd,
} from "@agenteschat/client/lib/format";
import { personAmount } from "@agenteschat/client/lib/person-usage";
import { burnValue } from "@agenteschat/client/lib/usage-overview";
import { colorTones } from "@agenteschat/ui/sky/chart";
import { type DayPlan, dayAt as dayOf, WEEK_ROWS } from "@agenteschat/ui/usage/days";
import type { TFunction } from "i18next";
import { type AgentColor, isSafeId } from "../shared/logic";

/** IA e uso's tabs, as the web's: the AIs there are, what each agent thinks with, how much was used, and by whom. */
export type AiUsageTab = "accounts" | "agents" | "usage" | "people";

/** The tab `/usage` opens on by its `view`: how much was used, unless it names the agents or the people. */
export const usageTabOf = (view: string | undefined): AiUsageTab =>
  view === "agents" || view === "people" ? view : "usage";

/** What a pull on a tab reads again: its queries' keys, each with every query under it. */
export function tabKeys(tab: AiUsageTab, orgId: string, meId: string) {
  switch (tab) {
    case "accounts":
      return [
        keys.aiAccounts(orgId),
        keys.credentials(orgId),
        keys.planUsage(orgId),
        keys.agents(orgId),
        keys.settings(orgId),
      ];
    case "agents":
      return [keys.agents(orgId), keys.aiAccounts(orgId), keys.credentials(orgId)];
    case "usage":
      return [keys.planUsage(orgId), keys.composioUsage(orgId), keys.usageReport(orgId)];
    case "people":
      return [keys.peopleUsage(orgId), keys.personUsage(orgId, meId)];
  }
}

/** Give figures their own line when the chart's period picker also needs a line of its own. */
export const compactUsage = (width: number, fontScale: number) => width < 360 * fontScale;

/**
 * The account the numbers on screen are for (the last view's while the next loads); null: every account, also for one
 * the server no longer lists, until the screen picks every account again.
 */
export const shownAccount = <S extends { key: string }>(view: Pick<UsageOverview, "account">, sources: readonly S[]) =>
  (view.account && sources.find((s) => s.key === view.account)) || null;

/** The dot face's letters are all as wide as this, of the size. */
const DOT_ADVANCE = 0.6;
const DOT_MOST = 56;
/**
 * How large the page's number is: as wide as its box at most, a little larger for who reads large. Before the box has a
 * width, its largest: Android refuses to lay out a text of size 0.
 */
export function dotSize(words: string, width: number, fontScale: number) {
  const most = DOT_MOST * Math.min(Math.max(fontScale, 1), 1.3);
  return Math.floor(width > 0 ? Math.min(most, width / (words.length * DOT_ADVANCE || 1)) : most);
}

/** A number in the dot face, its full stops apart: each is drawn as a point on the line (`DOT_DROP`). */
export const dotPieces = (words: string) =>
  words
    .split(/(\.)/)
    .filter(Boolean)
    .map((text) => ({ text, point: text === "." }));

/** The day under the finger: past the last one, that one; never a day still to come. */
export function dayUnder(plan: DayPlan, x: number, actual: number) {
  if (plan.unit <= 0 || actual <= 0) return null;
  const i = dayOf(plan, Math.min(Math.max(0, x), plan.right - 1));
  return i === null ? null : Math.min(i, actual - 1);
}

/** The hour under the finger in the week's squares, as the hours' own index; null off them. */
export function hourUnder(x: number, y: number, cell: { width: number; height: number }) {
  const hour = Math.floor(x / cell.width);
  const row = WEEK_ROWS[Math.floor(y / cell.height)];
  return row === undefined || hour < 0 || hour > 23 ? null : row + hour;
}

/** `columns` of squares shared out by size, any use at all with one of its own. */
export function shareColumns(values: readonly number[], columns: number) {
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0) return values.map(() => 0);
  const out = values.map((v) => (v > 0 ? Math.max(1, Math.floor((v / total) * columns)) : 0));
  // What rounding left goes to the biggest one, and what the small ones took comes from it.
  const most = values.indexOf(Math.max(...values));
  out[most] = Math.max(1, (out[most] ?? 0) + columns - out.reduce((a, b) => a + b, 0));
  return out;
}

/** "Todas as contas" in the account picker: a key no source has (the web's select says it with "" too). */
export const ALL_ACCOUNTS = "";

/**
 * Where a pushed page rests at its top, so a pick down the page brings the account's view from its start: iOS insets
 * the page by its bar (it rests at minus the bar's height); Android, and a pane's own bar (ADR 0212), lay it out below.
 */
export const restOffset = (ios: boolean, pane: boolean, bar: number) => (ios && !pane ? -bar : 0);

/** Before the first request, keep a month's live work, spend or configured limits visible. */
export const hasPeopleUsage = (
  rows: readonly Pick<PeopleUsage["people"][number], "runs" | "monthUsd" | "limitUsd" | "now">[],
) => rows.some((p) => p.runs > 0 || p.monthUsd > 0 || p.limitUsd !== null || p.now !== null);

/**
 * Uso por pessoa's month, as the web's line under its title: on plans only every amount is what the same use would
 * cost at the API's list price, said once on this line ("≈ US$ 12,51 pelo preço da API", why behind its ⓘ), so a
 * person's row reads "≈ US$ 3,10".
 */
export function peopleMonthLine(
  t: TFunction,
  locale: string,
  data: Pick<PeopleUsage, "month" | "totalUsd" | "plansOnly"> & { people: readonly unknown[] },
) {
  const month = capitalize(formatMonth(locale, new Date(`${data.month}-15T12:00:00`)), locale);
  const total = formatUsd(locale, data.totalUsd);
  return data.plansOnly
    ? t("peopleUsage.subPlans", {
        month,
        count: data.people.length,
        amount: t("peopleUsage.meter.estimate", { amount: total }),
      })
    : t("peopleUsage.sub", { month, count: data.people.length, amount: total });
}

/** A member can open their own chart. Only a usage viewer may request someone else's. */
export const visiblePerson = (id: string, me: string | null, money: boolean) =>
  isSafeId(id) && (money || id === me) ? id : null;

/** A day of a person's or an agent's month, by who (or which account) used it. */
export interface UsageDay {
  date: string;
  parts: Record<string, number>;
  total: number;
  ahead: boolean;
  today: boolean;
}
export type UsageSeries = { key: string; name: string; color: string };

/** Agents often share the default blue. Use separate chart shades within each agent color (the kit's `colorTones`). */
export const agentTones = (colors: AgentColor[], dark: boolean) => colorTones(colors, dark);

/** A person's report is sparse. Keep unused days in place and only dot the days still to come, in UTC. */
export function monthDays(month: string, through: string, amounts: Map<string, Record<string, number>>): UsageDay[] {
  const count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => {
    const date = `${month}-${String(i + 1).padStart(2, "0")}`;
    const ahead = date > through;
    const parts = ahead ? {} : (amounts.get(date) ?? {});
    return { date, parts, total: Object.values(parts).reduce((a, b) => a + b, 0), ahead, today: date === through };
  });
}

/** The server sends either dollars or percentages (of the person's own month when there is no limit). */
export function personValue(
  t: TFunction,
  locale: string,
  data: Pick<PersonUsage, "money" | "estimated">,
  amount: number,
) {
  return data.money ? personAmount(t, locale, data.estimated, amount) : formatPercent(locale, amount);
}

/** The plot and its touch targets use the same step. Half a gap on either side belongs to the nearer day. */
export const DAY_GAP = 3;
export function dayAt(x: number, width: number, count: number, actual: number) {
  if (count === 0 || width <= 0 || x < 0 || x > width) return null;
  const i = Math.floor(((x + DAY_GAP / 2) * count) / (width + DAY_GAP));
  return i >= 0 && i < actual ? i : null;
}

/** The entire day and its three biggest contributors, like the web's tip. Never present a projection as usage. */
export function dayReading(
  t: TFunction,
  locale: string,
  day: UsageDay,
  series: readonly UsageSeries[],
  amount: (n: number) => string,
) {
  if (day.ahead) return null;
  const date = formatShortDate(locale, day.date, false, "UTC");
  const when = day.today ? `${date} · ${t("usageOverview.days.soFar")}` : date;
  const title = `${when}: ${amount(day.total)}`;
  const parts = series
    .map((s) => ({ ...s, value: day.parts[s.key] ?? 0 }))
    .filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 3)
    .map((s) => ({ ...s, text: `${s.name} · ${amount(s.value)}` }));
  return { title, parts, spoken: [title, ...parts.map((s) => s.text)].join(", ") };
}

/** The API chart's dates, like its monthly budget and axis, are UTC. Plan windows use the device's clock. */
export function outlookReading(
  locale: string,
  outlook: Pick<UsageOutlook, "kind" | "budgetUsd">,
  point: UsageOutlook["points"][number],
) {
  const zone = outlook.kind === "api" ? "UTC" : undefined;
  return `${formatShortDate(locale, point.at, false, zone)} ${formatTime(locale, point.at, zone)} · ${burnValue(locale, outlook, point.percent)}`;
}

/** VoiceOver and TalkBack start at the latest actual value, and step only through recorded values. */
export function stepReading(i: number | null, count: number, by: number) {
  return count ? Math.max(0, Math.min(count - 1, (i ?? count - 1) + by)) : null;
}

/** A picture as large as fits `width` by `height`, whole points. */
export function fitPoster({ w, h }: { w: number; h: number }, width: number, height: number) {
  const k = Math.min(width / w, height / h);
  return { width: Math.round(w * k), height: Math.round(h * k) };
}
