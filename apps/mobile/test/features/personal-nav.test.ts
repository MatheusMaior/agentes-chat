import { describe, expect, test } from "bun:test";
import { workRows } from "../../src/features/me/logic";

describe("You in a personal workspace", () => {
  test("Calendar includes routines and leads Work in a personal workspace", () => {
    expect(workRows(true)).toEqual([
      "calendar",
      "issues",
      "code",
      "threads",
      "store",
      "skills",
      "wiki",
      "dashboards",
      "memory",
      "team",
      "archived",
    ]);
  });

  test("a team's Work starts with Threads and Issues, then one Calendar entry", () => {
    expect(workRows(false)).toEqual([
      "threads",
      "issues",
      "calendar",
      "members",
      "store",
      "skills",
      "code",
      "wiki",
      "dashboards",
      "memory",
      "archived",
    ]);
  });
});
