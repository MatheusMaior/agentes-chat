import type { ProposedRoutine } from "@agenteschat/client";
import { clockHour, dateFormat, toYmd } from "@agenteschat/client/lib/format";
import { fromApiRule, isBusiness, ruleSentence } from "@agenteschat/client/lib/recurrence";
import {
  BUSINESS_DAYS,
  nextOccurrences,
  type RecurrenceRule,
  weekdayOfYmd,
  zonedInstant,
} from "@agenteschat/ui/recurrence";
import type { TFunction } from "i18next";

/** The phone shares the recurrence sentence with the web. Its date, time and repeat pickers are native. */
export type { RecurrenceRule };

const pad = (n: number) => String(n).padStart(2, "0");

/** A new rule: today, 09:00, every week on today's weekday. */
export function defaultRule(timezone: string, today = new Date()): RecurrenceRule {
  const start = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  return { freq: "weekly", interval: 1, byWeekday: [weekdayOfYmd(start)], times: ["09:00"], timezone, start };
}

/** A run in its zone: "seg, 20 out · 09:00" (the form's "Próximas"). */
export function runLabel(locale: string, iso: string | Date, timeZone: string): string {
  const d = new Date(iso);
  const date = dateFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone })
    .format(d)
    .replace(/\./g, "")
    .replace(/ de /g, " ");
  const time = dateFormat(locale, { hour: clockHour(locale), minute: "2-digit", timeZone }).format(d);
  return `${date} · ${time}`;
}

/** The next occurrences in the rule's zone, before the server answers with its own. */
export function upcomingLabels(locale: string, rule: RecurrenceRule, from = new Date(), n = 3): string[] {
  return nextOccurrences(rule, from, n).map((d) => runLabel(locale, d, rule.timezone));
}

/** A next run on this phone's clock: "seg 20 out, 09:00". */
export { nextLabel } from "@agenteschat/client/lib/format";

export { fromApiRule, onceRule, ruleSentence, toApiRule } from "@agenteschat/client/lib/recurrence";

/** A one-off rule's instant, as the API takes it. */
export const onceAt = (rule: RecurrenceRule) =>
  zonedInstant(rule.start, rule.times[0] ?? "09:00", rule.timezone).toISOString();

/** When a proposed agent's routine runs, as the web says it; a schedule no rule holds, as the agent wrote it. */
export const proposedRoutineWhen = (t: TFunction, locale: string, r: ProposedRoutine, now = new Date()) =>
  r.rule ? ruleSentence(t, locale, fromApiRule(r.rule, toYmd(now)), now) : r.schedule;

/**
 * The common "when"s the form offers as rows (Repetição, Dia, Horário), each picked from the system's list: the rule
 * reads as one of them, or as `custom` (every 2 weeks, several days or times, an end), which only the phrase says.
 */
export type RulePreset = "once" | "daily" | "business" | "weekly" | "monthly" | "custom";
export const COMMON_RULES: Exclude<RulePreset, "custom">[] = ["once", "daily", "business", "weekly", "monthly"];

export function presetOf(rule: RecurrenceRule): RulePreset {
  if (rule.freq === "once") return "once";
  if ((rule.interval || 1) !== 1 || rule.until || rule.count || rule.times.length !== 1) return "custom";
  if (rule.freq === "daily")
    return isBusiness(rule.byWeekday) ? "business" : rule.byWeekday?.length ? "custom" : "daily";
  if (rule.freq === "weekly") return rule.byWeekday?.length === 1 ? "weekly" : "custom";
  if (rule.freq === "monthly")
    return !rule.byWeekday?.length && rule.byMonthDay?.length === 1 && rule.bySetPos === undefined
      ? "monthly"
      : "custom";
  return "custom";
}

/** The rule as a preset, keeping its time, zone and start; the day it falls on comes from what it had, or its start. */
export function withPreset(rule: RecurrenceRule, preset: Exclude<RulePreset, "custom">): RecurrenceRule {
  const { byWeekday, byMonthDay, bySetPos: _pos, until: _until, count: _count, ...rest } = rule;
  const base: RecurrenceRule = { ...rest, interval: 1, times: [rule.times[0] ?? "09:00"] };
  switch (preset) {
    case "once":
      return { ...base, freq: "once" };
    case "daily":
      return { ...base, freq: "daily" };
    case "business":
      return { ...base, freq: "daily", byWeekday: [...BUSINESS_DAYS] };
    case "weekly":
      return { ...base, freq: "weekly", byWeekday: [byWeekday?.[0] ?? weekdayOfYmd(rule.start)] };
    case "monthly":
      return { ...base, freq: "monthly", byMonthDay: [byMonthDay?.[0] ?? Number(rule.start.slice(8, 10))] };
  }
}

/** The times the Horário row offers: every half hour of the day. */
export const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${pad(Math.floor(i / 2))}:${i % 2 ? "30" : "00"}`);

/** The days a one-off may fall on from the Dia row: today and the next 13, as `YYYY-MM-DD`. */
export const nextDays = (from = new Date(), count = 14) =>
  Array.from({ length: count }, (_, i) => toYmd(new Date(from.getFullYear(), from.getMonth(), from.getDate() + i)));
