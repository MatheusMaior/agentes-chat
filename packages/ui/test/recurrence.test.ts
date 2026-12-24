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
});
