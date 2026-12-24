import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pushedByDefault } from "../main-stack";

// A personal workspace's onboarding drawings and agent screens on the phone (ADR 0159 §2, §3): the web's, the same data.
const ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("a personal workspace's agent", () => {
  test("Advanced is a screen of its own, with the brakes, who it reports to, its rules, repositories and deleting it", () => {
    expect(pushedByDefault("agent-more/[id]")).toBe(true);
    const more = read("src/features/agents/AgentMoreScreen.tsx");
    for (const piece of [
      "<BrakesSection",
      "<ReportsToSection",
      "<AlwaysApproved",
      "<MergeReposSection",
      "openAgentDelete",
    ])
      expect(more).toContain(piece);
  });
});
