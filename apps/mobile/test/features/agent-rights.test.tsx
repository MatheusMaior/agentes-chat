import { describe, expect, test } from "bun:test";
import { ApiError, type ApprovalRule, type MachineAccount } from "@agenteschat/client";
import { fakeAgentBrain, fakeMachinesOf } from "../../../web/test/fake-api";
import {
  ADA_ID,
  ATLAS_ID,
  agentFor,
  asked,
  controls,
  type FakeState,
  meAsAdmin,
  meWithRole,
  phone,
  press,
  pressable,
  seedState,
  show,
  words,
} from "../render";

const { AgentProfileScreen } = await import("../../src/features/agents/AgentProfileScreen");
const { AgentEditScreen } = await import("../../src/features/agents/AgentEditScreen");
const { AgentAiScreen } = await import("../../src/features/ai/AgentAiScreen");
const { AgentToolServersScreen } = await import("../../src/features/agents/AgentToolServersScreen");
const { AgentEditorsScreen } = await import("../../src/features/agents/AgentEditorsScreen");
const { EditorsSection } = await import("../../src/features/agents/EditorsSection");
const { GeneralScreen } = await import("../../src/features/settings/GeneralScreen");

/** The workspace as someone else than its owner sees it: with these permissions and no others. */
const as = (...permissions: string[]) => {
  const state = seedState();
  meWithRole(state, permissions);
  return state;
};
const published: ApprovalRule = {
  id: "rule-1",
  connectionId: null,
  server: "Pages",
  tool: "publish_site",
  toolLabel: "Publish site",
  action: "",
  createdByUserId: null,
  createdAt: "2026-01-05T12:00:00.000Z",
};
const ada = (state: FakeState) => state.agents.find((a) => a.id === ADA_ID) as (typeof state.agents)[number];

describe("who edits an agent", () => {
  const row = async (state: FakeState) => show(<EditorsSection agent={await agentFor(state, ADA_ID)} />, { state });

  test("its row opens the choice for its owner and who manages it, and only says who it is to anyone else", async () => {
    await row(seedState());
    await press("Who can edit");
    expect(phone.opened).toEqual([{ pathname: "/agent-editors/[id]", params: { id: ADA_ID } }]);
    await row(as("manage_agents"));
    expect(pressable("Who can edit")).not.toBeNull();
    await row(as());
    expect(controls().filter((name) => name.startsWith("Who can edit"))).toEqual([expect.stringMatching(/\(off\)$/)]);
  });

  test("nobody who isn't shown how it works gets the row: it would name nobody", async () => {
    const state = as();
    await show(<EditorsSection agent={{ ...(await agentFor(state, ADA_ID)), seesDetails: false }} />, { state });
    expect(words()).not.toContain("Who can edit");
  });

  test("the picks are the workspace's roles and people: never its owner, who always edits, nor every member", async () => {
    const state = seedState();
    expect(ada(state).ownerUserId).toBe("u-joao");
    await show(<AgentEditorsScreen agentId={ADA_ID} />, { state });
    await press(/Also some people or roles/);
    expect(controls().slice(-2)).toEqual(["Admin", "Walter"]);
  });

  test("the screen itself, opened by its address, is only read by who may not change it", async () => {
    await show(<AgentEditorsScreen agentId={ADA_ID} />, { state: as() });
    expect(controls().filter((name) => !name.endsWith("(off)"))).toEqual([]);
  });

  test("whoever holds the role that answers for it changes it too, and that role is never a pick", async () => {
    const state = as();
    const [role] = state.members.find((m) => m.userId === state.me?.user.id)?.roleIds ?? [];
    Object.assign(ada(state), { ownerUserId: null, ownerRoleId: role });
    await row(state);
    expect(pressable("Who can edit")).not.toBeNull();
    await show(<AgentEditorsScreen agentId={ADA_ID} />, { state });
    await press(/Also some people or roles/);
    expect(controls().slice(-3)).toEqual(["Admin", "Walter", "João"]);
  });

  test("nobody edits how the right hand works: no row, and its address goes back", async () => {
    const state = seedState();
    ada(state).builtin = "right_hand";
    await row(state);
    expect(words()).not.toContain("Who can edit");
    await show(<AgentEditorsScreen agentId={ADA_ID} />, { state });
    expect([phone.back, controls()]).toEqual([1, []]);
  });
});

describe("when an agent asks before acting", () => {
  test("on its page, only who manages it changes it, for that agent alone", async () => {
    const page = <AgentProfileScreen id={ADA_ID} view="access" />;
    const { state } = await show(page, { state: as("manage_agents") });
    await press("Approvals");
    expect(words()).toContain("Never asks, merge, deploy and payments included.");
    await press("Never ask");
    expect(asked(state, "agents.update").map((args) => args.slice(1))).toEqual([[ADA_ID, { approvalsLevel: "never" }]]);
    await show(page, { state: as("approve_actions") });
    expect(controls()).toContain("Approvals, Only what is risky (off)");
    // "Edit agents" doesn't reach every agent: the server says which ones.
    const outOfReach = as("manage_agents");
    ada(outOfReach).canManage = false;
    await show(page, { state: outOfReach });
    expect(controls()).toContain("Approvals, Only what is risky (off)");
  });

  test("for the whole workspace, only who administers it: it reaches private agents too", async () => {
    const admin = seedState();
    meAsAdmin(admin);
    await show(<GeneralScreen />, { state: admin });
    expect(pressable("Approvals")).not.toBeNull();
    await show(<GeneralScreen />, { state: as("configure", "manage_agents") });
    expect(words()).toContain("Edit workspace");
    expect(words()).not.toContain("Approvals");
  });

  test("what it does without asking is listed; its owner and who decides approvals take one back", async () => {
    const access = <AgentProfileScreen id={ADA_ID} view="access" />;
    const ruled = (state: FakeState) =>
      Object.assign(state, { approvalRules: { [ADA_ID]: [published], ...state.approvalRules } });
    const { state } = await show(access, { state: ruled(as("approve_actions")) });
    await press("Ask again: Publish site");
    expect(asked(state, "approvals.removeRule").map((args) => args.slice(1))).toEqual([[ADA_ID, published.id]]);
    const mine = ruled(as());
    ada(mine).ownerUserId = mine.me?.user.id ?? null;
    await show(access, { state: mine });
    expect(pressable("Ask again: Publish site")).not.toBeNull();
    await show(access, { state: ruled(as()) });
    expect(words()).toContain("Publish site");
    expect(controls().join()).not.toContain("Ask again");
  });
});

describe("its computer on its page", () => {
  const watching = async (status: () => Promise<never>) => {
    await show(<AgentProfileScreen id={ADA_ID} />, {
      server: (api) => {
        api.desktop = { ...api.desktop, status };
      },
    });
    expect(words()).toContain("Who can talk");
    return controls().some((name) => name.startsWith("Computer"));
  };

  test("nobody who may not watch it gets the card", async () => {
    await show(<AgentProfileScreen id={ADA_ID} />);
    await press("Computer");
    expect(phone.opened).toEqual([`/computer/${ADA_ID}`]);
    expect(await watching(() => Promise.reject(new ApiError(403, "forbidden", "Not yours to watch")))).toBe(false);
  });

  test("a failure to read its screen takes no card away: only a refusal does", async () => {
    expect(await watching(() => Promise.reject(new ApiError(500, "internal", "Down")))).toBe(true);
  });
});

describe("what it thinks and works with", () => {
  test("a login another agent thinks with is taken from it only as a move, once confirmed", async () => {
    const login: MachineAccount = {
      id: "acct_1",
      kind: "claude_code",
      label: "Team plan",
      email: null,
      plan: "Team",
      status: "active",
      ownerId: "u-joao",
      ownerName: "João",
      mine: false,
      usedBy: ["Atlas"],
      usedByIds: [ATLAS_ID],
      usage: null,
      provider: null,
      keyHint: null,
    };
    const { state } = await show(<AgentAiScreen agentId={ADA_ID} />, {
      server: (api) => {
        const own = { machineId: "machine_1", computer: "MacBook" };
        fakeMachinesOf.get(api)?.setAiAccounts({ accounts: [{ ...login, ...own }], computers: [] });
        const brain = fakeAgentBrain(ADA_ID, { brain: "codex", canUsePlans: false, accounts: [login] });
        api.agents.brain = async () => brain;
      },
    });
    await press("MacBook's account");
    await press("Team plan");
    expect(asked(state, "agents.setBrain")).toEqual([]);
    await press("Save");
    expect(asked(state, "agents.setBrain").map((args) => args.slice(1))).toEqual([
      [ADA_ID, expect.objectContaining({ brain: "claude_code", account: "acct_1", moveAccount: true })],
    ]);
  });

  test("its computer's tool servers wait for the sign-in they need; on already, they still go off", async () => {
    const servers = (on: boolean) =>
      show(<AgentToolServersScreen agentId={ADA_ID} />, {
        server: (api) => {
          const target = { kind: "machine" as const, machineId: "m1", name: "Studio", online: true };
          api.sandbox.computer = async () => ({ target, ownMcp: { on, blocked: "sign_in" } });
        },
      });
    await servers(false);
    expect(controls()).toContainEqual(expect.stringMatching(/^Use your MCP servers.*\(off\)$/s));
    const { state } = await servers(true);
    await press("Use your MCP servers");
    expect(asked(state, "sandbox.setOwnMcp").map((args) => args.slice(1))).toEqual([[ADA_ID, false]]);
  });
});

test("what an agent may spend is set only by who manages it, not by who else edits it", async () => {
  const budget = async (canManage: boolean) => {
    const state = as();
    Object.assign(ada(state), { canEdit: true, canManage });
    await show(<AgentEditScreen id={ADA_ID} />, { state });
    expect(words()).toContain("Instructions");
    return words().includes("Monthly budget");
  };
  expect(await budget(true)).toBe(true);
  expect(await budget(false)).toBe(false);
});
