import { describe, expect, test } from "bun:test";
import { nextOccurrences, type RecurrenceRule } from "../src/recurrence";

const SP = "America/Sao_Paulo";
/** São Paulo local times of occurrences ("2026-10-31 09:00"). */
const local = (rule: RecurrenceRule, from: string, n: number) =>
  nextOccurrences(rule, new Date(from), n).map((d) =>
    new Intl.DateTimeFormat("sv-SE", {
      timeZone: SP,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(d),
  );

describe("next occurrences", () => {
  test("a monthly rule on day 31 skips months without a 31st, as the server does", () => {
    const rule: RecurrenceRule = {
      freq: "monthly",
      interval: 1,
      byMonthDay: [31],
      times: ["09:00"],
      timezone: SP,
      start: "2026-10-01",
    };
    expect(local(rule, "2026-10-01T00:00:00-03:00", 3)).toEqual([
      "2026-10-31 09:00",
      "2026-12-31 09:00",
      "2027-01-31 09:00",
    ]);
  });

  test("a negative day (-1) still lands on the last day of every month", () => {
    const rule: RecurrenceRule = {
      freq: "monthly",
      interval: 1,
      byMonthDay: [-1],
      times: ["09:00"],
      timezone: SP,
      start: "2026-01-15",
    };
    expect(local(rule, "2026-01-01T00:00:00-03:00", 3)).toEqual([
      "2026-01-31 09:00",
      "2026-02-28 09:00",
      "2026-03-31 09:00",
    ]);
  });

  const yearly: RecurrenceRule = { freq: "yearly", interval: 1, times: ["09:00"], timezone: SP, start: "2026-01-01" };

  test("a yearly rule on February 29 runs only in the years that have it, as the server does", () => {
    expect(local({ ...yearly, start: "2028-02-29" }, "2028-01-01T00:00:00-03:00", 3)).toEqual([
      "2028-02-29 09:00",
      "2032-02-29 09:00",
      "2036-02-29 09:00",
    ]);
  });

  test("a yearly rule on a day of the week runs on that day, only in its months", () => {
    const from = "2026-01-01T00:00:00-03:00";
    expect(local({ ...yearly, byMonth: [5], byWeekday: ["TU"], bySetPos: 2 }, from, 3)).toEqual([
      "2026-05-12 09:00",
      "2027-05-11 09:00",
      "2028-05-09 09:00",
    ]);
    expect(local({ ...yearly, byMonth: [1, 7], byWeekday: ["FR"], bySetPos: -1 }, from, 3)).toEqual([
      "2026-01-30 09:00",
      "2026-07-31 09:00",
      "2027-01-29 09:00",
    ]);
    // Every Tuesday of May; then only a Friday the 13th.
    expect(local({ ...yearly, byMonth: [5], byWeekday: ["TU"] }, from, 5)).toEqual([
      "2026-05-05 09:00",
      "2026-05-12 09:00",
      "2026-05-19 09:00",
      "2026-05-26 09:00",
      "2027-05-04 09:00",
    ]);
    expect(local({ ...yearly, byMonth: [2, 3], byWeekday: ["FR"], byMonthDay: [13] }, from, 2)).toEqual([
      "2026-02-13 09:00",
      "2026-03-13 09:00",
    ]);
  });

  test("a monthly rule on two of its weekdays: the 1st and the 3rd Tuesday", () => {
    const rule: RecurrenceRule = { ...yearly, freq: "monthly", byWeekday: ["TU"], bySetPos: [1, 3] };
    expect(local(rule, "2026-01-01T00:00:00-03:00", 3)).toEqual([
      "2026-01-06 09:00",
      "2026-01-20 09:00",
      "2026-02-03 09:00",
    ]);
  });
});
