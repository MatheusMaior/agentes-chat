import { expect, test } from "bun:test";
import type { Mission } from "../src/api/types";
import { workingNow } from "../src/lib/working";

const mission = (id: string, extra: Partial<Mission>) =>
  ({
    id,
    agentId: id,
    threadId: id,
    channelId: "c",
    title: id,
    status: "active",
    plan: { done: 0, total: 2 },
    createdAt: "2026-01-01T00:00:00Z",
    ...extra,
  }) as Mission;

test("a mission an admin's pause of all agents holds is nobody's work now", () => {
  const missions = [mission("held", { agentsPaused: true }), mission("going", {})];
  expect(workingNow([], missions).map((w) => w.agentId)).toEqual(["going"]);
});
