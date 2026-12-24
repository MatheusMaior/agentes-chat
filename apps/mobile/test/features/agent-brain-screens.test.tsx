import { describe, expect, test } from "bun:test";
import type { AgentBrain, AgentBrainInput, AiAccounts, ApiClient, PlanUsage } from "@agenteschat/client";
import type { AiChoice } from "@agenteschat/client/lib/ai-choice";
import type { ReactElement } from "react";
import { type FakeState, fakeAgentBrain, fakeMachinesOf, LODI_ID, withRightHand } from "../../../web/test/fake-api";
import {
  ADA_ID,
  ATLAS_ID,
  asked,
  controls,
  phone,
  press,
  pressable,
  seedState,
  settle,
  show,
  until,
  words,
} from "../render";

const { AgentAiScreen, AgentModelScreen } = await import("../../src/features/ai/AgentAiScreen");
const { AgentAdvancedScreen } = await import("../../src/features/ai/AgentAdvancedScreen");
const { default: AgentSetupRoute } = await import("../../app/(app)/(main,sheet)/agent-setup/[id]");
const { AiChoiceFields } = await import("../../src/features/ai/AiChoice");
const { EffortRow } = await import("../../src/features/ai/EffortRow");

const account = (id: string, over: Partial<AiAccounts["accounts"][number]> = {}): AiAccounts["accounts"][number] => ({
  id,
  kind: "claude_code",
  label: "Claude",
  email: `${id}@example.com`,
  plan: "max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  machineId: "machine_1",
  computer: "MacBook",
  ...over,
});
const FULL: PlanUsage = {
  windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
  source: "probe",
  at: new Date().toISOString(),
};

/** Atlas's own login, Ada's (made for her alone), one at its limit, and João's plan. */
const ACCOUNTS = [
  account("atlas", { usedBy: ["Atlas"], usedByIds: [ATLAS_ID] }),
  account("ada", { usedBy: ["Ada"], usedByIds: [ADA_ID] }),
  account("full", { usage: FULL }),
  account("joao", { ownerId: "u-joao", ownerName: "João Silva", mine: false, shared: true }),
  account("lent", {
    ownerId: "u-joao",
    ownerName: "João Silva",
    mine: false,
    label: "Lent",
    usedBy: ["Ada"],
    usedByIds: [ADA_ID],
  }),
];

/**
 * `ui` with Atlas and Ada mine, each on its login on my computer; `atlas`: over what
 * Atlas thinks with. `reading`: what a read of their AI waits for. `refuses`: the agent whose change isn't saved.
 * `results`: what the setup does to each agent. `params`: the screen's. `also`: what
 * else the server answers.
 */
async function draw(
  ui: ReactElement,
  atlas: Partial<AgentBrain> = {},
  {
    also,
    reading,
    refuses,
    results,
    params,
  }: {
    also?: (api: ApiClient) => void;
    reading?: () => Promise<void>;
    refuses?: string;
    results?: FakeState["setupResults"];
    params?: Record<string, string>;
  } = {},
) {
  const state = withRightHand(seedState(), {});
  for (const a of state.agents) if (a.id === ATLAS_ID || a.id === ADA_ID) a.ownerUserId = "u-walter";
  if (results) state.setupResults = results;
  await show(ui, {
    state,
    params,
    server: (api) => {
      const fake = fakeMachinesOf.get(api);
      fake?.pair({ id: "machine_1", name: "MacBook" });
      fake?.setAiAccounts({
        accounts: ACCOUNTS,
        computers: [
          {
            machineId: "machine_1",
            name: "MacBook",
            online: true,
            mine: true,
            canAdd: true,
            keys: true,
            brains: { claude_code: true, codex: true },
          },
        ],
      });
      const views = new Map<string, AgentBrain>();
      const view = (id: string) =>
        views.get(id) ??
        fakeAgentBrain(id, {
          brain: "claude_code",
          model: "opus",
          effectiveModel: "opus",
          account: id === ADA_ID ? "ada" : "atlas",
          accounts: ACCOUNTS,
          canUseOthersPlans: true,
          ...(id === ATLAS_ID ? atlas : {}),
        });
      also?.(api);
      const { brain, setBrain } = api.agents;
      api.agents.brain = async (orgId, id, ...rest) => {
        if (id === LODI_ID) return brain(orgId, id, ...rest);
        await reading?.();
        return view(id);
      };
      api.agents.setBrain = async (orgId, id, input) => {
        const saved = await setBrain(orgId, id, input);
        if (id === refuses) throw new Error("refused");
        if (id === LODI_ID) return saved;
        const { moveAccount: _, scope: _s, ...kept } = input;
        const next = { ...view(id), ...kept } as AgentBrain;
        views.set(id, next);
        return next;
      };
    },
  });
  /** What was saved, whose and in which order. */
  const saves = () =>
    asked(state, "agents.setBrain").map(([, id, input]) => {
      const { brain: _, model: _m, effort: _e, ...rest } = input as AgentBrainInput;
      return [id === ADA_ID ? "Ada" : id === ATLAS_ID ? "Atlas" : "Lodi", rest];
    });
  return { state, saves };
}

describe("which account an agent thinks with", () => {
  test("a login taken from another agent goes back to that agent with Undo, once this one let go of it", async () => {
    const { saves } = await draw(<AgentAiScreen agentId={ATLAS_ID} />);
    await press(/^atlas@/);
    // At its limit, an account says so before any tap.
    expect(controls().find((c) => c.startsWith("full@"))).toContain("At the limit until");
    await press(/^Lent/);
    await press("Save");
    expect(saves()).toEqual([["Atlas", { account: "lent", moveAccount: true }]]);
    await press("Undo");
    expect(saves().slice(1)).toEqual([
      ["Atlas", { account: "atlas" }],
      ["Ada", { account: "ada" }],
    ]);
    await until(() => expect(words()).toContain("Back to how it was."));
  });

  test("Undo that can't give the login back to the other agent never says it did", async () => {
    const { saves } = await draw(<AgentAiScreen agentId={ATLAS_ID} />, {}, { refuses: ADA_ID });
    await press(/^atlas@/);
    await press(/^Lent/);
    await press("Save");
    await press("Undo");
    expect(saves()).toHaveLength(3);
    await until(() => expect(words()).toContain("Couldn't save"));
    expect(words()).not.toContain("Back to how it was.");
  });

  const lodi = <AiChoiceFields target={{ kind: "lodi", agentId: LODI_ID, scope: "workspace" }} />;

  test("Lodi's AI: a login of another agent asks before it is taken, once, and Undo gives it back", async () => {
    const read = Promise.withResolvers<void>();
    const { saves } = await draw(lodi, {}, { reading: () => read.promise });
    await press(/^Account/);
    await press(/^ada@/);
    expect(words()).toContain("Ada stops using it.");
    expect(saves()).toEqual([]);
    await press(/^Switch to ada@/);
    // While the agent losing it is read, nothing is left to press twice.
    expect(controls().filter((c) => c.startsWith("Switch to"))).toEqual([]);
    read.resolve();
    await settle();
    expect(saves()).toEqual([["Lodi", expect.objectContaining({ account: "ada", moveAccount: true })]]);
    await press("Undo");
    const back = saves().slice(1);
    expect(back.map(([who]) => who)).toEqual(["Lodi", "Ada"]);
    expect(back[0]?.[1]).not.toHaveProperty("account", "ada");
    expect(back[1]?.[1]).toEqual({ account: "ada" });
    await until(() => expect(words()).toContain("Back to how it was."));
  });

  test("Lodi's AI: someone else's plan asks first, naming whose; my own free one saves at once, with Undo", async () => {
    const asks = await draw(lodi);
    await press(/^Account/);
    await press(/^Claude, Max · João's/);
    expect(asks.saves()).toEqual([]);
    expect(words()).toContain("João");
    await press(/^Switch to/);
    expect(asks.saves()).toEqual([["Lodi", expect.objectContaining({ account: "joao" })]]);

    const mine = await draw(lodi);
    await press(/^Account/);
    await press(/^full@/);
    expect(mine.saves()).toEqual([["Lodi", expect.objectContaining({ account: "full" })]]);
    await press("Undo");
    expect(mine.saves()).toHaveLength(2);
    expect(mine.saves()[1]?.[1]).not.toHaveProperty("account", "full");
  });

  test("a choice kept by the screen it is on goes back to that screen, with nothing asked or saved here", async () => {
    const picked: AiChoice[] = [];
    const { saves } = await draw(
      <AiChoiceFields
        target={{ kind: "agents", agentIds: [ADA_ID] }}
        value={{ brain: "model", model: "auto" }}
        onChange={(c) => void picked.push(c)}
      />,
    );
    await press(/^Account/);
    await press(/^Claude, Max · João's/);
    expect(picked).toEqual([expect.objectContaining({ account: "joao" })]);
    expect(saves()).toEqual([]);
    expect(controls().filter((c) => c.startsWith("Switch to"))).toEqual([]);
  });
});

describe("Effort", () => {
  /** On one of the workspace's keys, on the model of its own. */
  const KEYED = { brain: "model", account: null, model: null, effectiveModel: null } as const;

  test("Automatic leads on a plan; a level above the model's reads as its highest, and only another pick saves", async () => {
    const saved: unknown[] = [];
    await show(
      <EffortRow
        value="max"
        levels={["low", "medium", "high"]}
        kind="claude_code"
        onChange={(effort) => void saved.push(effort)}
      />,
    );
    expect(controls()[0]).toEndWith(", High");
    await press(/^Effort/);
    const choices = controls();
    expect(choices).toEqual(["Automatic", "Low", "Medium", "High"]);
    await press("High");
    expect(saved).toEqual([]);
    await press(/^Effort/);
    await press("Automatic");
    expect(saved).toEqual(["auto"]);
  });

  test("a key's model starts on its own default, saved as Automatic", async () => {
    const saved: unknown[] = [];
    await show(<EffortRow value="high" levels={["low", "high"]} kind="model" onChange={(e) => void saved.push(e)} />);
    await press(/^Effort/);
    await press("Model default");
    expect(saved).toEqual(["auto"]);
  });

  test("it stays under Model whatever the model takes: its levels, or off with none", async () => {
    const effort = <AiChoiceFields target={{ kind: "agent", agentId: ATLAS_ID }} parts={["model", "effort"]} />;
    await draw(effort);
    await press(/^Effort/);
    expect(controls()).toContain("High");

    const { state } = await draw(effort, KEYED, {
      also: (api) => {
        const { models } = api.agents;
        api.agents.models = async () => {
          const all = await models();
          return { ...all, models: all.models.map((m) => ({ ...m, efforts: [] })) };
        };
      },
    });
    expect(state.agents.find((a) => a.id === ATLAS_ID)?.model).not.toBe("auto");
    expect(controls().map((c) => c.split(",")[0])).toEqual(["Model", "Effort", "About Effort"]);
    expect(controls()[1]).toEndWith("(off)");
  });

  test("a mission has none: the agent's own is used", async () => {
    const { options } = fakeAgentBrain(ATLAS_ID);
    await draw(
      <AiChoiceFields target={{ kind: "mission", missionId: "m1" }} />,
      {},
      {
        also: (api) => {
          api.missions.brain = async () => ({
            missionId: "m1",
            brain: null,
            model: null,
            effectiveBrain: "claude_code",
            effectiveModel: "opus",
            options,
            canSetBrain: true,
            canSetModel: true,
          });
        },
      },
    );
    expect(controls().map((c) => c.split(",")[0])).toEqual(["Account", "Model"]);
  });

  test("every screen of an agent's AI has it, off for who may not change the agent", async () => {
    for (const screen of [
      <AgentAiScreen key="ai" agentId={ATLAS_ID} />,
      <AgentModelScreen key="model" agentId={ATLAS_ID} />,
      <AgentAdvancedScreen key="more" agentId={ATLAS_ID} />,
    ]) {
      const { state } = await draw(screen);
      const row = () => controls().find((c) => c.startsWith("Effort,"));
      expect(row()).toEndWith("Model default");
      await press(/^Effort,/);
      await press("High");
      expect(asked(state, "agents.setBrain").map((args) => args[2])).toEqual([
        expect.objectContaining({ effort: "high" }),
      ]);
      await draw(screen, { canEdit: false });
      expect(row()).toEndWith("(off)");
    }
  });
});

describe("More options", () => {
  const CODEX = { brain: "codex", account: null, model: null, effectiveModel: null } as const;
  const speeds = () => controls().filter((c) => /^(Standard|Fast)/.test(c));

  test("Speed is there where the model has one: saved at once by who may edit, read-only for anyone else", async () => {
    const { state } = await draw(<AgentAdvancedScreen agentId={ATLAS_ID} />, CODEX);
    expect(speeds()).toEqual(["Standard", "Fast"]);
    await press("Fast");
    expect(asked(state, "agents.setBrain").map((args) => args[2])).toEqual([{ speed: "fast" }]);

    // Fast spends the plan faster: said by the setting itself.
    await press("About Speed");
    expect(words()).toContain("uses the plan 2.5× as fast");

    const fast = await draw(<AgentAdvancedScreen agentId={ATLAS_ID} />, { ...CODEX, speed: "fast" });
    await press("Fast");
    expect(fast.saves()).toEqual([]);

    await draw(<AgentAdvancedScreen agentId={ATLAS_ID} />, { ...CODEX, canEdit: false });
    expect(speeds()).toEqual(["Standard (off)", "Fast (off)"]);
    await draw(<AgentAdvancedScreen agentId={ATLAS_ID} />);
    expect(speeds()).toEqual([]);
  });

  test("the same AI goes to other agents from here, and the accounts are in the bar's menu", async () => {
    await draw(<AgentAdvancedScreen agentId={ATLAS_ID} />);
    await press(/^Use on other agents/);
    await press("More options");
    await press("Manage accounts");
    expect(phone.opened).toEqual([`/agent-setup/${ATLAS_ID}`, "/ai-accounts"]);
  });
});

describe("Use on other agents", () => {
  const open = (results?: FakeState["setupResults"]) =>
    draw(<AgentSetupRoute />, { autonomy: "never" }, { params: { id: ATLAS_ID }, results });

  test("the autonomy goes along only while its switch is on, which says whose it is", async () => {
    for (const along of [true, false]) {
      const { state } = await open();
      expect(words()).toContain("Doesn't ask, as on this agent. Off: each keeps its own.");
      const toggle = () => pressable(/^Include the autonomy/)?.getAttribute("aria-checked");
      expect(toggle()).toBe("true");
      if (!along) {
        await press(/^Include the autonomy/);
        expect(toggle()).toBe("false");
      }
      await press(/^Select all/);
      await press(/^Use on/);
      const sent = asked(state, "agents.applySetup").map(([, input]) => input as { preview?: boolean; setup: object });
      const applied = sent.filter((s) => !s.preview);
      expect(applied).toHaveLength(1);
      expect("autonomy" in (applied[0]?.setup ?? {})).toBe(along);
    }
  });

  test("an agent it wouldn't change can't be picked", async () => {
    await open({ [ADA_ID]: { status: "same" } });
    expect(controls().find((c) => c.startsWith("Ada"))).toEndWith("(off)");
  });

  test("an agent that takes only the autonomy is said to have changed only that", async () => {
    await open({ [ADA_ID]: { status: "skipped", autonomy: { from: "always", to: "never" } } });
    await press(/^Ada/);
    await press(/^Use on/);
    expect(words()).toContain("1 agent changed only its autonomy.");
  });
});
