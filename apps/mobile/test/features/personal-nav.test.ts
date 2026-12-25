import { describe, expect, test } from "bun:test";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";
import { workRows } from "../../src/features/me/logic";
import { menuPlaces } from "../../src/features/menu/logic";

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

  test("the menu under Conversas lists the same places in both, but for its people: a team's members, your agents' team", () => {
    const places = (personal: boolean) => {
      const { first, more } = menuPlaces({ personal, gone: new Set() });
      return [...first, ...more];
    };
    const but = (people: string, all: string[]) => all.filter((place) => place !== people).sort();
    const [team, own] = [places(false), places(true)];
    expect(own).not.toContain("members");
    expect(own).toContain("team");
    expect(but("team", own)).toEqual(but("members", team));
  });

  test("a personal workspace in the lists says whose it is, in place of a role", () => {
    // Whose name and face it has there: `workspaceLabel`, `isMine` and `meIn` (`test/workspaces.test.ts`).
    for (const tree of [featureKeysEn, featureKeysPtBR]) {
      expect(typeof tree.me.role.ownerPersonal).toBe("string");
      expect(typeof tree.me.role.memberPersonal).toBe("string");
    }
  });
});
