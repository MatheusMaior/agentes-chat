import { describe, expect, test } from "bun:test";
import type { AiSource } from "@agenteschat/client/lib/who-uses";
import { sceneCast } from "../../src/features/ai/logic";
import { keySaid, whoAddedOf, whoSourceOf, whoStartOf, whoUsesHref } from "../../src/features/ai/who-uses";

const agent = (id: string, builtin: "right_hand" | null = null) => ({ id, builtin });

describe("who stands on the sky over an AI's step", () => {
  test("an agent alone is drawn big; a team is as many as fit beside the mark, then how many more", () => {
    expect(sceneCast([], false)).toEqual({ shown: [], big: undefined, more: 0 });
    expect(sceneCast([agent("ada")], false)).toEqual({ shown: [agent("ada")], big: "ada", more: 0 });
    const team = ["ada", "cadu", "bia", "davi", "rita", "leo"].map((id) => agent(id));
    expect(sceneCast(team.slice(0, 4), false)).toEqual({ shown: team.slice(0, 4), big: undefined, more: 0 });
    // The count takes a face's room.
    expect(sceneCast(team, false)).toEqual({ shown: team.slice(0, 3), big: undefined, more: 3 });
  });

  test("the right hand is the big one, second in line", () => {
    const team = [agent("ada"), agent("cadu"), agent("lodi", "right_hand")];
    expect(sceneCast(team, false).shown.map((a) => a.id)).toEqual(["ada", "lodi", "cadu"]);
    expect(sceneCast(team, false).big).toBe("lodi");
  });

  test("with the account's computer between them and the mark: two at most, and no count", () => {
    const team = ["ada", "cadu", "bia"].map((id) => agent(id));
    expect(sceneCast(team, true)).toEqual({ shown: team.slice(0, 2), big: undefined, more: 0 });
  });
});

describe("the address of Quem usa", () => {
  test("names an account, a key or a computer's own sign-in, and the agents it is for", () => {
    const sources: AiSource[] = [
      { account: "acc 1" },
      { key: "k1" },
      { own: { machineId: "m1", kind: "claude_code" } },
    ];
    for (const source of sources) {
      const url = new URL(whoUsesHref(source, ["a1", "a2"]), "http://localhost");
      expect(url.pathname).toBe("/who-uses");
      expect(whoSourceOf(Object.fromEntries(url.searchParams))).toEqual(source);
      expect(url.searchParams.get("ids")).toBe("a1,a2");
    }
    expect(whoUsesHref({ account: "a1" })).toBe("/who-uses?account=a1");
  });

  test("who starts checked: the agents named, the ones with no AI, or nobody new", () => {
    const of = (href: string) => Object.fromEntries(new URL(href, "http://localhost").searchParams);
    for (const start of [["a1", "a2"], "idle", "none"] as const)
      expect(whoStartOf(of(whoUsesHref({ account: "c1" }, start)))).toEqual(start as never);
  });

  test("as the end of adding an AI it answers the message it was for, and says what saving its key left to say", () => {
    const of = (href: string) => Object.fromEntries(new URL(href, "http://localhost").searchParams);
    // Over an AI already there it ends nothing.
    expect(whoAddedOf(of(whoUsesHref({ account: "c1" }, ["a1"])))).toBeNull();
    expect(whoAddedOf(of(whoUsesHref({ account: "c1" }, "idle", { from: "m1" })))).toEqual({ from: "m1", said: [] });
    const said = keySaid({ reused: true, check: "unchecked" }, { kind: "all" });
    expect(said).toEqual(["reused", "unchecked", "all"]);
    expect(whoAddedOf(of(whoUsesHref({ key: "k1" }, "none", { said })))).toEqual({ said });
    // Another key still answers for the agents, or moving them failed.
    expect(keySaid({ check: "ok" }, { kind: "other", other: "OpenAI" })).toEqual([]);
    expect(keySaid({}, null)).toEqual([]);
  });

  test("an address that names no AI, or a sign-in of a kind there isn't, opens none", () => {
    expect(whoSourceOf({})).toBeNull();
    expect(whoSourceOf({ machineId: "m1" })).toBeNull();
    expect(whoSourceOf({ machineId: "m1", kind: "other" })).toBeNull();
  });
});
