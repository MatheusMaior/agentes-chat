import { describe, expect, test } from "bun:test";
import { queueWhereText } from "@agenteschat/client/lib/computer-queue";
import { devicePlanName } from "@agenteschat/client/lib/no-ai";
import { machineOfAgents, queuePlace } from "../../src/features/queue/logic";
import { translator } from "./fixtures";

describe("a shared computer's line on the phone", () => {
  test("the computer the conversation's agents share: the first one that has one", () => {
    const agent = (id: string) => ({ id, name: id, handle: id });
    const machines = [
      { id: "m1", agents: [agent("nova"), agent("rio")] },
      { id: "m2", agents: [agent("ada")] },
    ];
    expect(machineOfAgents(machines, ["kai", "ada", "nova"])).toBe("m2");
    expect(machineOfAgents(machines, ["kai"])).toBeNull();
    expect(machineOfAgents(undefined, ["nova"])).toBeNull();
  });

  test("where a turn answers: my DM, a channel or its thread, else a private conversation", async () => {
    const channels = [
      { id: "dev", name: "dev", visibility: "public" as const, isMember: true },
      { id: "secret", name: "secret", visibility: "private" as const, isMember: false },
    ];
    const dms = [{ channelId: "dm1" }];
    const en = await translator("en");
    const say = (channelId: string, threadId: string | null = null) =>
      queueWhereText(en, queuePlace({ channelId, threadId }, channels, dms));
    expect(say("dm1")).toBe("your DM");
    expect(say("dev")).toBe("#dev");
    expect(say("dev", "t1")).toBe("a thread in #dev");
    expect(say("secret")).toBe("a private conversation");
    expect(say("someone-elses-dm")).toBe("a private conversation");
    expect(queueWhereText(en, queuePlace({ channelId: "x", threadId: null, agents: true }, channels, dms))).toBe(
      "a conversation between agents",
    );
  });

  test("a computer's plan in the line's spill-over list: its own sign-in, else an account of mine there", async () => {
    const pt = await translator("pt-BR");
    const computer = { machineId: "m2", name: "MacBook", online: true, mine: true, canAdd: true, keys: true };
    const brains = { claude_code: true, codex: true };
    expect(
      devicePlanName(
        pt,
        { accounts: [], computers: [{ ...computer, brains, own: { claude_code: { plan: "max" } } }] },
        "m2",
      ),
    ).toBe("Claude Max");
    expect(devicePlanName(pt, { accounts: [], computers: [{ ...computer, brains }] }, "m2")).toBeNull();
    expect(devicePlanName(pt, undefined, "m2")).toBeNull();
  });
});
