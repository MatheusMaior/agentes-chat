import { describe, expect, test } from "bun:test";
import { targetKind, teamChecksOf } from "../src/lib/team-checks";

describe("team checks (ADR 0064)", () => {
  test("a message carries them in meta.teamChecks, or none", () => {
    const check = { id: "c1", tool: "open_pull_request", targets: ["acme/app@fix/login"], matches: [] };
    expect(teamChecksOf({ teamChecks: [check] })).toEqual([check]);
    expect(teamChecksOf({ teamChecks: "x" })).toEqual([]);
    expect(teamChecksOf(undefined)).toEqual([]);
  });

  test("one where the agent only found its own earlier action is not shown to people", () => {
    const at = "2026-12-01T10:00:00.000Z";
    const match = (agentId: string | null) => ({
      agentId,
      agentName: null,
      channelId: null,
      channelName: null,
      summary: null,
      at,
    });
    const own = { id: "c1", tool: "open_pull_request", targets: ["acme/app@fix/a"], matches: [match("ada")] };
    const theirs = { id: "c2", tool: "open_pull_request", targets: ["acme/app@fix/b"], matches: [match("theo")] };
    const someone = { id: "c3", tool: "open_pull_request", targets: ["acme/app@fix/c"], matches: [match(null)] };
    expect(teamChecksOf({ teamChecks: [own, theirs, someone] }, "ada")).toEqual([theirs, someone]);
    expect(teamChecksOf({ teamChecks: [own] })).toEqual([own]);
  });

  test("what a target is, for its icon", () => {
    expect(targetKind("ana@acme.com")).toBe("email");
    expect(targetKind("+551140028922")).toBe("phone");
    expect(targetKind("acme/app#212")).toBe("code");
    expect(targetKind("acme/app@fix/login")).toBe("code");
    expect(targetKind("hooks.acme.com/deal")).toBe("url");
    expect(targetKind("fix/login")).toBe("other");
  });
});
