import { expect, test } from "bun:test";
import { monthPart, type PersonRow, personShare, sortPeople } from "../src/lib/person-usage";

const limit = (limitUsd: number | null) => ({
  percent: null,
  state: "none" as const,
  requested: false,
  reachedAt: null,
  limitUsd,
});

test("who used a plan reads as part of their limit, else of everyone's use", () => {
  expect(personShare({ percent: 80, costUsd: 8 }, 40)).toEqual({ of: "limit", percent: 80 });
  expect(personShare({ percent: null, costUsd: 8 }, 40)).toEqual({ of: "total", percent: 20 });
  // Nobody used anything.
  expect(personShare({ percent: null, costUsd: 0 }, 0)).toEqual({ of: "total", percent: 0 });
});

test("a month's amounts: dollars when the keys paid it all, a part of the limit or of the month once a plan did", () => {
  const month = { money: true, estimated: false, limit: limit(50), total: 20 };
  expect(monthPart("en", month, 5)).toBe("$5.00");
  expect(monthPart("en", { ...month, estimated: true }, 5)).toBe("10%");
  expect(monthPart("en", { ...month, estimated: true, limit: limit(null) }, 5)).toBe("25%");
  expect(monthPart("en", { ...month, estimated: true, limit: limit(null), total: 0 }, 0)).toBe("0%");
  // Without money the server already sends the percent.
  expect(monthPart("en", { ...month, money: false, estimated: true }, 5)).toBe("5%");
});

test("by use, the order is the one the rows show: shares once a plan was used, amounts on API keys alone", () => {
  const row = (name: string, costUsd: number, percent: number | null, estimated = true) =>
    ({ name, costUsd, percent, estimated }) as PersonRow;
  const names = (rows: PersonRow[], desc = true) => sortPeople(rows, "usage", desc, 80).map((p) => p.name);
  // 10% of a limit of $500, 25% of the total, 100% of a limit of $10.
  const plans = [row("Ana", 50, 10), row("Bia", 20, null), row("Caio", 10, 100)];
  expect(names(plans)).toEqual(["Caio", "Bia", "Ana"]);
  expect(names(plans, false)).toEqual(["Ana", "Bia", "Caio"]);
  // A key's own amount among them stands by its share too.
  expect(names([...plans, row("Davi", 15, 50, false)])).toEqual(["Caio", "Davi", "Bia", "Ana"]);
  expect(names(plans.map((p) => ({ ...p, estimated: false })))).toEqual(["Ana", "Bia", "Caio"]);
});
