import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The AI, right hand and usage screens on the app's standard pieces (the screens are components the tests can't
 * render: what they wire in, as text): a list's shape while it loads, the native bar's title and no second one drawn
 * under it, lists that end with their own "+" row, one pinned action under a picker, the sheets' own bar.
 */
const source = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");

describe("loading is the list's shape, a failure asks again", () => {
  test("no bare spinner stands for content", () => {
    for (const file of [
      "ai/AgentAiScreen.tsx",
      "ai/AgentAdvancedScreen.tsx",
      "ai/AgentSetupScreen.tsx",
      "ai/AccountsTab.tsx",
      "ai/AgentsAiTab.tsx",
      "ai/AiAccounts.tsx",
      "ai/ConnectAi.tsx",
      "ai/ConnectHome.tsx",
      "ai/ConnectPlan.tsx",
      "ai/WhoUses.tsx",
      "usage/UsageTab.tsx",
      "usage/AgentUsageScreen.tsx",
      "usage/people.tsx",
      "usage/UsageAccountScreen.tsx",
      "ai/AddAccount.tsx",
    ]) {
      const screen = source(file);
      expect([file, screen.includes("<ActivityIndicator")]).toEqual([file, false]);
      expect([file, screen.includes("<SkeletonList")]).toEqual([file, true]);
    }
    // A usage view that didn't load says so with the way to ask again, never a line of words alone.
    expect(source("usage/AgentUsageScreen.tsx")).toContain(
      '<LoadFailed onRetry={() => void usage.refetch()} size="page" />',
    );
    expect(source("usage/people.tsx").match(/<LoadFailed onRetry=/g)).toHaveLength(2);
  });
});
