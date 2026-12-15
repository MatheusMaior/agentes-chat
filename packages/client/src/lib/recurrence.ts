import type { RecurrenceRule, Weekday } from "@agenteschat/ui/recurrence";
import type { ApiRule } from "../api/types";
import { dateFormat } from "./format";

const POSITIONED = /^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/;

/** The rule the API sends (positions like "2TU" in `byWeekday`) as the form's. */
export function fromApiRule(r: ApiRule, fallbackStart: string): RecurrenceRule {
  let bySetPos = r.bySetPos ?? undefined;
  const byWeekday = (r.byWeekday ?? []).flatMap((w) => {
    const m = POSITIONED.exec(w);
    if (!m) return [];
    if (m[1]) bySetPos = Number(m[1]);
    return [m[2] as Weekday];
  });
  return {
    freq: r.freq,
    interval: Math.max(1, r.interval ?? 1),
    ...(byWeekday.length ? { byWeekday } : {}),
    ...(r.byMonthDay?.length && !(r.freq === "yearly") ? { byMonthDay: r.byMonthDay } : {}),
    ...(bySetPos ? { bySetPos } : {}),
    times: r.times?.length ? r.times : ["09:00"],
    timezone: r.timezone,
    start: r.start ?? fallbackStart,
    until: r.until ?? null,
    count: r.count ?? null,
  };
}

/** The form's rule as the API takes it (what is sent, never a phrase). */
export function toApiRule(rule: RecurrenceRule): ApiRule {
  const base: ApiRule = {
    freq: rule.freq,
    interval: rule.interval,
    times: rule.times,
    timezone: rule.timezone,
    start: rule.start,
    until: rule.until ?? null,
    count: rule.count ?? null,
  };
  if (rule.freq === "monthly" && rule.bySetPos && rule.byWeekday?.length === 1)
    return { ...base, byWeekday: [`${rule.bySetPos}${rule.byWeekday[0]}`] };
  if (rule.freq === "yearly") {
    const [, m, d] = rule.start.split("-").map(Number);
    return { ...base, byMonth: [m ?? 1], byMonthDay: [d ?? 1] };
  }
  return {
    ...base,
    ...(rule.byWeekday?.length ? { byWeekday: rule.byWeekday } : {}),
    ...(rule.byMonthDay?.length ? { byMonthDay: rule.byMonthDay } : {}),
    ...(rule.bySetPos ? { bySetPos: rule.bySetPos } : {}),
  };
}

/** A one-off's moment as a rule ("Uma vez", that day and time in its zone). */
export function onceRule(at: string, timezone: string): RecurrenceRule {
  const parts = dateFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return {
    freq: "once",
    interval: 1,
    times: [`${get("hour")}:${get("minute")}`],
    timezone,
    start: `${get("year")}-${get("month")}-${get("day")}`,
  };
}
