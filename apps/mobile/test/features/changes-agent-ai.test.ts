import { describe, expect, test } from "bun:test";
import { changesAgentAi } from "../../src/features/shared/owner";

const members = new Map([
  ["u1", { roleIds: [] }],
  ["u2", { roleIds: ["r-sales"] }],
]);

describe("who may change an agent's AI", () => {
  test("its owner by name or by role and who manages it; nobody else", () => {
    expect(changesAgentAi(members, "u1", { ownerUserId: "u1" })).toBe(true);
    expect(changesAgentAi(members, "u1", { ownerUserId: "u9", owns: true })).toBe(true);
    // A role that answers for it, read from the person's roles when the server doesn't say.
    expect(changesAgentAi(members, "u2", { ownerRoleId: "r-sales" })).toBe(true);
    expect(changesAgentAi(members, "u1", { ownerRoleId: "r-sales" })).toBe(false);
    // Who manages it (the server's `canManage`), owner or not.
    expect(changesAgentAi(members, "u1", { ownerUserId: "u9", canManage: true })).toBe(true);
    expect(changesAgentAi(members, "u1", { ownerUserId: "u9" })).toBe(false);
    expect(changesAgentAi(members, "u1", undefined)).toBe(false);
    expect(changesAgentAi(members, null, { ownerUserId: "u1" })).toBe(false);
  });
});
