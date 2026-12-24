import { describe, expect, test } from "bun:test";
import { AGENTS_TAB, agentHref, agentSplit, pushedAgentOf } from "../../src/features/agents/split";

describe("Agentes in two panes (ADR 0212)", () => {
  test("the agent beside the list, per workspace: the first agent offered, only a choice pushed when it closes", () => {
    agentSplit.offer("org-agents-a", "a1");
    expect(agentSplit.shown("org-agents-a")).toBe("a1");
    expect(agentSplit.chosen("org-agents-a")).toBeNull();
    agentSplit.choose("org-agents-a", "a2");
    expect(agentSplit.shown("org-agents-a")).toBe("a2");
    expect(agentSplit.chosen("org-agents-a")).toBe("a2");
    expect(agentSplit.shown("org-agents-b")).toBeNull();
    expect(agentHref("a2")).toBe("/agent/a2");
    expect(AGENTS_TAB).toBe("agents");
  });

  test("an agent's page pushed over the tabs is the main stack's agent route on top, and nothing else", () => {
    const agent = ["(app)", "(main)", "agent", "[id]"];
    expect(pushedAgentOf(agent, { id: "a1" })).toBe("a1");
    expect(pushedAgentOf(agent, { id: "../x" })).toBeNull();
    expect(pushedAgentOf(["(app)", "(main)", "chat", "[channelId]"], { channelId: "c1" })).toBeNull();
    expect(pushedAgentOf(["(app)", "(main)", "(tabs)", "agents"], { id: "a1" })).toBeNull();
    expect(pushedAgentOf(["(app)", "(main)", "agent-more", "[id]"], { id: "a1" })).toBeNull();
  });
});
