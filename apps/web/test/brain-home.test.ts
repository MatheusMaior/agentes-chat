import { expect, test } from "bun:test";
import { type BrainMachine, homeFor } from "@/pages/agent/brain/work";

const machine = (machineId: string, online = true): BrainMachine => ({
  machineId,
  name: machineId,
  online,
  options: [{ kind: "claude_code", available: true, models: [], defaultModel: null }],
});

test("homeFor: Claude stays where it thinks for the agent, else moves to the owner's computer signed in on its own", () => {
  const machines = [machine("host"), machine("mac"), machine("old", false)];
  const signedIn =
    (...ids: string[]) =>
    (id: string) =>
      ids.includes(id);
  // The server's own computer has Claude Code but nobody's sign-in for this agent: the owner's MacBook thinks.
  expect(homeFor("claude_code", "host", machines, signedIn("mac"))?.machineId).toBe("mac");
  // Usable where it is: it stays.
  expect(homeFor("claude_code", "host", machines, signedIn("host", "mac"))?.machineId).toBe("host");
  // A signed-in computer that is away is no way out now: it stays where the CLI is.
  expect(homeFor("claude_code", "host", machines, signedIn("old"))?.machineId).toBe("host");
  // Nothing signed in anywhere: as before.
  expect(homeFor("claude_code", "host", machines)?.machineId).toBe("host");
  expect(homeFor("claude_code", "none", [machine("old", false), machine("mac")])?.machineId).toBe("mac");
  expect(homeFor("codex", "host", machines)).toBeNull();
});
