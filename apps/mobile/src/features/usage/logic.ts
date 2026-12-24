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
import { burnValue, type OverviewDay } from "@agenteschat/client/lib/usage-overview";
import { colorTones } from "@agenteschat/ui/sky/chart";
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
 * What Uso shows (ADR 0296, addendum of 2026-12-14): every account, one account's own view (the one the numbers on
 * screen are for, the last view's while the next loads), or, from a server that lists no sources yet, the overview as
 * it was: the answer's chart, the other accounts, the use by model.
 */
export function overviewShown<S extends { key: string }>(
  view: Pick<UsageOverview, "account" | "sources">,
  sources: readonly S[],
): { mode: "legacy" } | { mode: "all" } | { mode: "account"; source: S } {
  if (view.sources === undefined) return { mode: "legacy" };
  const source = view.account ? sources.find((s) => s.key === view.account) : undefined;
  return source ? { mode: "account", source } : { mode: "all" };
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

export type UsageDay = Pick<OverviewDay, "date" | "total" | "parts" | "ahead" | "today">;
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
