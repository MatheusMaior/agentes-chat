import type { ProposedRoutine } from "@agenteschat/client";
import { clockHour, numberFormat, ordinalText, toYmd } from "@agenteschat/client/lib/format";
import { dayMonth, fromApiRule, ruleSentence } from "@agenteschat/client/lib/recurrence";
import type { RecurrenceLabels } from "@agenteschat/ui";
import { nextOccurrences, type RecurrenceRule, WEEKDAYS, weekdayOfYmd } from "@agenteschat/ui/recurrence";
import type { TFunction } from "i18next";

const pad = (n: number) => String(n).padStart(2, "0");

/** A new rule: today, 09:00, every week on today's weekday. */
export function defaultRule(timezone: string, today = new Date()): RecurrenceRule {
  const start = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  return { freq: "weekly", interval: 1, byWeekday: [weekdayOfYmd(start)], times: ["09:00"], timezone, start };
}

/** Labels of the picker, in the UI language. */
export function recurrenceLabels(t: TFunction, locale: string, rule: RecurrenceRule): RecurrenceLabels {
  const weekdays = Object.fromEntries(
    WEEKDAYS.map((wd) => [wd, { short: t(`recurrence.wd.${wd}.short`), long: t(`recurrence.wd.${wd}.long`) }]),
  ) as RecurrenceLabels["weekdays"];
  return {
    frequency: t("recurrence.frequency"),
    modes: {
      once: t("recurrence.mode.once"),
      daily: t("recurrence.mode.daily"),
      weekly: t("recurrence.mode.weekly"),
      monthly: t("recurrence.mode.monthly"),
      yearly: t("recurrence.mode.yearly"),
      custom: t("recurrence.mode.custom"),
    },
    every: t("recurrence.every"),
    units: {
      hourly: t("recurrence.unit.hourly"),
      daily: t("recurrence.unit.daily"),
      weekly: t("recurrence.unit.weekly"),
      monthly: t("recurrence.unit.monthly"),
      yearly: t("recurrence.unit.yearly"),
    },
    intervalUnit: (unit, count) => {
      const name = { hourly: "hour", daily: "day", weekly: "week", monthly: "month", yearly: "year" }[unit];
      return (
        numberFormat(locale, { style: "unit", unit: name, unitDisplay: "long" })
          .formatToParts(count)
          .find((p) => p.type === "unit")?.value ?? t(`recurrence.unit.${unit}`)
      );
    },
    interval: t("recurrence.interval"),
    unit: t("recurrence.unitLabel"),
    businessDays: t("recurrence.businessDays"),
    weekdaysLabel: t("recurrence.weekdays"),
    weekdays,
    onDay: t("recurrence.onDay"),
    onThe: t("recurrence.onThe"),
    nth: (n) => (n === -1 ? t("recurrence.last") : ordinalText(t, locale, "recurrence.nth", n)),
    lastBusinessDay: t("recurrence.lastBusinessDay"),
    yearlyOn: t("recurrence.yearlyOn", { date: dayMonth(locale, rule.start) }),
    times: t("recurrence.times"),
    addTime: t("recurrence.addTime"),
    removeTime: t("recurrence.removeTime"),
    from: t("recurrence.from"),
    period: t("recurrence.period"),
    starts: t("recurrence.starts"),
    ends: t("recurrence.ends"),
    endsNever: t("recurrence.endsNever"),
    endsOn: t("recurrence.endsOn"),
    endsAfter: t("recurrence.endsAfter"),
    occurrences: t("recurrence.occurrences"),
    timezone: t("recurrence.timezone"),
    upcoming: t("recurrence.upcoming"),
    date: {
      previousMonth: t("common.previousMonth"),
      nextMonth: t("common.nextMonth"),
      choose: t("common.chooseDate"),
    },
  };
}

/** The next occurrences, formatted ("seg, 20 out · 09:00"), in the rule's zone. */
export function upcomingLabels(locale: string, rule: RecurrenceRule, from = new Date(), n = 3, dateOnly = false) {
  return nextOccurrences(rule, from, n).map((d) => {
    const date = new Intl.DateTimeFormat(locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: rule.freq === "yearly" ? "numeric" : undefined,
      timeZone: rule.timezone,
    })
      .format(d)
      .replace(/\./g, "")
      .replace(/ de /g, " ");
    if (dateOnly) return date;
    const time = new Intl.DateTimeFormat(locale, {
      hour: clockHour(locale),
      minute: "2-digit",
      timeZone: rule.timezone,
    }).format(d);
    return `${date} · ${time}`;
  });
}

export { fromApiRule, ruleSentence, toApiRule } from "@agenteschat/client/lib/recurrence";

/** When a proposed agent's routine runs, in the reader's words; a schedule no rule holds, as the agent wrote it. */
export const proposedRoutineWhen = (t: TFunction, locale: string, r: ProposedRoutine, now = new Date()) =>
  r.rule ? ruleSentence(t, locale, fromApiRule(r.rule, toYmd(now)), now) : r.schedule;
