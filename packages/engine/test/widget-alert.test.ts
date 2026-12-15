import { expect, test } from "bun:test";
import { comparableSlots, numericCondition, unusual } from "../src/dashboards/recipe-alert";

test("only complete, unambiguous numeric rules skip the judge", () => {
  expect(numericCondition("< 5", 5)).toBe(false);
  expect(numericCondition("<= 5", 5)).toBe(true);
  expect(numericCondition("≥ -2,50", -2.5)).toBe(true);
  expect(numericCondition("=0", 0)).toBe(true);
  expect(numericCondition("> 99.9%", 100, "%")).toBe(true);
  for (const words of ["> 10%", "> 1,000", "down > 20%", "< 70 for two hours", "= 0 or out of stock", ""]) {
    expect(numericCondition(words, 101)).toBeNull();
  }
});

test("check the same local clock across DST, leaving nonexistent times unknown", () => {
  const [yesterday, week] = comparableSlots(new Date("2026-03-09T13:22:00Z"), "America/New_York");
  expect(yesterday?.toISOString()).toBe("2026-03-08T13:00:00.000Z");
  expect(week?.toISOString()).toBe("2026-03-02T14:00:00.000Z");
  expect(comparableSlots(new Date("2026-03-09T06:07:00Z"), "America/New_York")[0]).toBeNull();
});

test("screen ordinary variation and notice both abrupt and gradual changes", () => {
  expect(unusual(98, 100, [], [])).toBe(false);
  expect(unusual(65, 100, [], [])).toBe(true);
  expect(unusual(1, 0, [], [])).toBe(true);
  expect(unusual(0, 0, [], [])).toBe(false);
  expect(unusual(60, 61, [100, 101, null, 100, 900], [60, 60, 60])).toBe(true);
  expect(unusual(60, 61, [60, 60, 61], [100, 100, 102])).toBe(false);
  expect(unusual(60, 61, [null, null], [99, 101, 100])).toBe(true);
  expect(unusual(80, 81, [50, 100, 150], [])).toBe(false);
});
