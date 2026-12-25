import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import { formatShortDate, formatTime, listTime } from "../src/lib/format";

const t = ((key: string) => (key === "common.yesterday" ? "Ontem" : key)) as unknown as TFunction;
/** A Wednesday afternoon, local time. */
const now = new Date(2026, 10, 25, 15, 0);
const at = (days: number, hour = 10) => new Date(2026, 10, 25 - days, hour, 5).toISOString();

test("a list's time: the clock today, Ontem, the short weekday this week, then the date", () => {
  expect(listTime(t, "pt-BR", at(0), now)).toBe(formatTime("pt-BR", at(0)));
  expect(listTime(t, "pt-BR", at(1), now)).toBe("Ontem");
  expect(listTime(t, "pt-BR", at(2), now)).toBe("seg");
  expect(listTime(t, "en", at(2), now)).toBe("Mon");
  expect(listTime(t, "pt-BR", at(9), now)).toBe(formatShortDate("pt-BR", at(9)));
  // Another year says it.
  const old = new Date(2025, 10, 3, 9, 0).toISOString();
  expect(listTime(t, "pt-BR", old, now)).toBe(formatShortDate("pt-BR", old, true));
});

test('a short date has no full stop of its own and no "de", even where the parts of a date come cut at every space', () => {
  const { formatToParts } = Intl.DateTimeFormat.prototype;
  // Hermes on iOS.
  Intl.DateTimeFormat.prototype.formatToParts = function (at) {
    return this.format(at)
      .split(/( )/)
      .map((value) => ({ type: "literal", value }));
  };
  try {
    expect(formatShortDate("pt-BR", "2026-12-31T12:00:00Z", false, "UTC")).toBe("31 dez");
    expect(formatShortDate("pt-BR", "2026-12-31T12:00:00Z", true, "UTC")).toBe("31 dez 2026");
    expect(formatShortDate("de", "2026-12-31T12:00:00Z", false, "UTC")).toBe("31. Dez");
    expect(formatShortDate("ru", "2026-05-07T12:00:00Z", true, "UTC")).toBe("7 мая 2026 г.");
  } finally {
    Intl.DateTimeFormat.prototype.formatToParts = formatToParts;
  }
});
