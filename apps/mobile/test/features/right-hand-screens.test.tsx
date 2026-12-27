import { describe, expect, test } from "bun:test";
import { ApiError, type Memory, type Message } from "@agenteschat/client";
import { fakeAgentBrain, fakeMachinesOf, LODI_ID, withRightHand } from "../../../web/test/fake-api";
import {
  ADA_ID,
  asked,
  controls,
  type FakeState,
  field,
  GENERAL_ID,
  meWithRole,
  ORG_ID,
  on,
  phone,
  press,
  pressable,
  seedState,
  settle,
  show,
  words,
} from "../render";

const { NoAiCard } = await import("../../src/features/ai/NoAiCard");
const { AgentEditScreen } = await import("../../src/features/agents/AgentEditScreen");
const { AgentProfileScreen } = await import("../../src/features/agents/AgentProfileScreen");
const { MemoryScreen } = await import("../../src/features/memory/MemoryScreen");
const { AGAIN_MS } = await import("../../src/lib/nav");
const { RightHandSettingsScreen } = await import("../../src/features/right-hand/SettingsScreen");

/** The workspace with its right hand; `permissions`: seen by a member with these and no others. */
const team = (permissions?: string[], over: Parameters<typeof withRightHand>[1] = {}) => {
  const state = withRightHand(seedState(), { ownerUserId: "u-joao", ...over });
  if (permissions) meWithRole(state, permissions);
  return state;
};
const offered = (name: string) => pressable(name) !== null;
const switchOf = (name: string) =>
  on()
    .getAllByRole("switch")
    .find((el) => el.getAttribute("aria-label")?.startsWith(`${name}, `));
const isOn = (name: string) => switchOf(name)?.getAttribute("aria-checked") === "true";

/** What a call sent, and its answer when the test gives it: `answer()`, or a refusal with an error. */
interface Sent<Args extends unknown[] = unknown[]> {
  args: Args;
  answer: (refusal?: Error) => Promise<void>;
}
function held<Args extends unknown[], T>(call: (...args: Args) => Promise<T>) {
  const sent: Sent<Args>[] = [];
  const holding = (...args: Args) =>
    new Promise<T>((resolve, reject) => {
      const answer = async (refusal?: Error) => {
        if (refusal) reject(refusal);
        else resolve(await call(...args));
        await settle();
      };
      sent.push({ args, answer });
    });
  return { sent, holding };
}

describe("the right hand's settings", () => {
  const screen = <RightHandSettingsScreen />;
  const ownRows = ["Summarize approvals waiting", "Remember what we agreed on"];
  const everyones = ["Look after the team", "Welcome people who join"];
  const switches = ["digest", "reminders", "teamWatch", "welcomePeople"] as const;
  const withSwitches = (state: FakeState, ...ids: (typeof switches)[number][]) =>
    Object.assign(state, { teamWeek: { switches: ids } });

  test("the workspace's group is only for who manages it; everyone has their own", async () => {
    await show(screen, { state: team() });
    const titles = ["Just for you", "What Lodi does by itself", "For the whole workspace · admins only"];
    const at = titles.map((title) => words().indexOf(title));
    expect(at).not.toContain(-1);
    expect(at).toEqual(at.toSorted((a, b) => a - b));
    const managed = ["Account", "Everyone in the workspace", "See what Lodi did", "Lodi"];
    expect(managed.filter(offered)).toEqual(managed);
    await show(screen, { state: team([]) });
    expect(words()).toContain("Just for you");
    expect(offered("Lodi creates and adjusts agents for you")).toBe(true);
    expect(words()).not.toContain("admins only");
    expect(managed.filter(offered)).toEqual([]);
  });

  test("a switch shows only for what the server has, and the workspace's only to who configures it", async () => {
    const seen = async (state: FakeState) => {
      await show(screen, { state });
      return [...ownRows, ...everyones].filter(offered);
    };
    expect(await seen(withSwitches(team(), "digest"))).toEqual(["Summarize approvals waiting"]);
    expect(await seen(withSwitches(team(), "teamWatch"))).toEqual(["Look after the team"]);
    expect(await seen(withSwitches(team(["configure"]), ...switches))).toEqual([...ownRows, ...everyones]);
    expect(await seen(withSwitches(team(["manage_agents"]), ...switches))).toEqual(ownRows);
  });

  test("the person's switches flip on the tap and save one after the other; a refused one goes back", async () => {
    const state = withSwitches(team([]), "digest", "reminders");
    let prefs: { sent: Sent[] } | undefined;
    let offline = false;
    await show(screen, {
      state,
      server: (api) => {
        const { teamWeek, setTeamWeek } = api.orgs;
        const saves = held(setTeamWeek);
        prefs = saves;
        api.orgs.setTeamWeek = saves.holding;
        api.orgs.teamWeek = (org) => (offline ? Promise.reject(new Error("offline")) : teamWeek(org));
      },
    });
    const sent = () => prefs?.sent.map((call) => call.args[1]);
    const [digest, reminders] = ownRows as [string, string];
    await press(digest);
    expect(isOn(digest)).toBe(false);
    // Tapped again while its save is on its way: it waits for it. Another row doesn't.
    await press(digest);
    await press(reminders);
    expect([isOn(digest), isOn(reminders)]).toEqual([false, false]);
    expect(sent()).toEqual([{ digestOff: true }]);
    await prefs?.sent[0]?.answer();
    expect(sent()).toEqual([{ digestOff: true }, { remindOff: true }]);
    // The first answer knows nothing of the second choice, still on its way.
    expect([isOn(digest), isOn(reminders)]).toEqual([false, false]);
    offline = true;
    await prefs?.sent[1]?.answer(new ApiError(403, "forbidden", "Refused"));
    expect([isOn(digest), isOn(reminders)]).toEqual([false, true]);
    expect(sent()).toHaveLength(2);
  });

  test("the workspace's switch says it is for everyone, saves as the workspace's and goes back when refused", async () => {
    let settings: { sent: Sent[] } | undefined;
    await show(screen, {
      state: withSwitches(team(["configure"]), "teamWatch", "welcomePeople"),
      server: (api) => {
        const saves = held(api.orgs.updateSettings);
        settings = saves;
        api.orgs.updateSettings = saves.holding;
      },
    });
    const [watch, welcome] = everyones as [string, string];
    expect(offered(`${watch}, For the whole workspace`)).toBe(true);
    await press(watch);
    expect(isOn(watch)).toBe(false);
    await press(watch);
    await press(welcome);
    expect([isOn(watch), isOn(welcome)]).toEqual([false, false]);
    expect(settings?.sent.map((call) => call.args[1])).toEqual([{ teamWatch: false }, { welcomePeople: false }]);
    await settings?.sent[1]?.answer();
    await settings?.sent[0]?.answer(new ApiError(403, "forbidden", "Refused"));
    expect([isOn(watch), isOn(welcome)]).toEqual([true, false]);
  });
});

describe("the AI that answers me", () => {
  test("with nobody to answer them, any member is asked to connect their own plan, there and on its page", async () => {
    await show(<RightHandSettingsScreen />, { state: team([]) });
    expect(offered("Connect an AI")).toBe(true);
    await show(<AgentProfileScreen id={LODI_ID} />, { state: team([]) });
    // Why it is theirs alone is behind its ⓘ.
    expect(controls().find((name) => name.startsWith("Connect an AI"))).toContain("only yours does");
    await press("Connect an AI, Nobody answers you here yet");
    expect(phone.opened).toEqual([expect.stringContaining(`agentId=${LODI_ID}`)]);
  });

  test("the installation's own key answers them too: nobody is asked for a plan it doesn't need", async () => {
    await show(<RightHandSettingsScreen />, {
      state: Object.assign(team([]), { platformKey: true }),
      server: (api) => {
        const workspaceAi = { brain: "model", ownerId: null, servesYou: true, key: null } as const;
        api.agents.brain = async (_org, id) => fakeAgentBrain(id, { scope: "mine", workspaceAi });
      },
    });
    expect([offered("Account"), offered("Connect an AI")]).toEqual([true, false]);
  });

  test("with a plan of mine, it is one choice: the workspace's first, connecting another last, saved for me alone", async () => {
    const mine = {
      id: "acct_1",
      kind: "claude_code",
      label: "Team plan",
      named: true,
      ownerId: "u-walter",
      mine: true,
    };
    const plan = { ...mine, status: "active", shared: true, usedBy: [], usage: null, provider: null, email: null };
    const workspaceAi = { brain: "model", ownerId: null, servesYou: true, key: { provider: "openai", label: "Acme" } };
    const { state } = await show(<RightHandSettingsScreen />, {
      state: team([]),
      server: (api) => {
        const accounts = [{ ...plan, machineId: "machine_1", computer: "MacBook" }] as never;
        fakeMachinesOf.get(api)?.setAiAccounts({ accounts, computers: [] });
        const brain = { brain: "claude_code", account: "acct_1", accounts: [plan], workspaceAi } as never;
        api.agents.brain = async (_org, id, scope) =>
          fakeAgentBrain(id, { scope: scope ?? "mine", ...(brain as object) });
      },
    });
    await press("Account");
    const choices = controls();
    expect(choices[0]).toStartWith("The workspace's");
    expect(choices.at(-1)).toBe("Connect an AI");
    // The same screen opened twice in a moment is one double tap (`pushOnce`): the test before this one opened it.
    await Bun.sleep(AGAIN_MS);
    await press("Connect an AI");
    expect(phone.opened).toEqual([expect.stringContaining(`agentId=${LODI_ID}`)]);
    await press("Account");
    await press("The workspace's");
    expect(asked(state, "agents.setBrain").map((args) => args.slice(1))).toEqual([
      [LODI_ID, expect.objectContaining({ scope: "mine", brain: "model" })],
    ]);
  });
});

describe("the right hand's page", () => {
  const page = <AgentProfileScreen id={LODI_ID} />;

  test("its instructions open to who may change them, and nobody else is shown the row", async () => {
    await show(page, { state: team([]) });
    expect(words()).toContain("How it works");
    expect(words()).not.toContain("What Lodi does");
    await show(page, { state: team([], { canEdit: true }) });
    await press("What Lodi does");
    expect(phone.opened).toEqual([{ pathname: "/agent-edit", params: { id: LODI_ID } }]);
    await show(<AgentEditScreen id={LODI_ID} />, { state: team([], { canEdit: true }) });
    expect(field("Instructions").disabled).toBe(false);
  });

  test("its settings open from there for everyone", async () => {
    await show(page, { state: team([]) });
    await press("Configure");
    expect(phone.opened).toEqual(["/settings/right-hand"]);
  });
});

describe("the right hand's memory", () => {
  const memory = <MemoryScreen agent={LODI_ID} />;

  test("Forget all asks before it forgets anything", async () => {
    const { state } = await show(memory, { state: team([]) });
    await press("Forget all");
    expect(on().getByRole("alertdialog", { name: "Forget what it learned from you?" }).textContent).toContain(
      "What you asked it to remember stays",
    );
    await press("Cancel");
    expect(asked(state, "memory.forgetRightHandLearned")).toEqual([]);
    await press("Forget all");
    await press("Forget all");
    expect(asked(state, "memory.forgetRightHandLearned")).toEqual([[ORG_ID]]);
  });

  test("each person turns off learning from them; for the whole workspace, only who configures it", async () => {
    const [mine, workspace] = ["Learns from your conversations", "Learns in this workspace"] as const;
    const { state } = await show(memory, { state: team([]) });
    expect([isOn(mine), offered(workspace)]).toEqual([true, false]);
    await press(mine);
    expect(isOn(mine)).toBe(false);
    expect(asked(state, "orgs.setTeamWeek")).toEqual([[ORG_ID, { learnOff: true }]]);
    const admin = await show(memory, { state: team(["configure"]) });
    await press(workspace);
    expect(asked(admin.state, "orgs.updateSettings")).toEqual([[ORG_ID, { rightHandLearns: false }]]);
  });

  test("no other agent's memories have its switches", async () => {
    await show(<MemoryScreen agent={ADA_ID} />, { state: team() });
    expect(words()).toContain("Memory");
    expect(on().queryAllByRole("switch").length).toBe(0);
    expect(offered("Forget all")).toBe(false);
  });

  test("what only I can read is told from what a channel reads", async () => {
    const state = team([]);
    const [any] = state.memories as [Memory];
    const learned = { ...any, agentId: LODI_ID, summary: null, archived: false };
    const origin = { ...any.origin, channel: "general" } as Memory["origin"];
    state.memories = [
      { ...learned, id: "l1", text: "Ships on Mondays", onlyYou: false, channelId: GENERAL_ID, origin },
      { ...learned, id: "l2", text: "Prefers short answers", onlyYou: true },
    ];
    await show(memory, { state });
    const said = words();
    const at = ["Only you", "Prefers short answers", "#general", "Ships on Mondays"].map((w) => said.indexOf(w));
    expect(at).not.toContain(-1);
    expect(at).toEqual(at.toSorted((a, b) => a - b));
  });
});

describe("a guard stopped its plan's turn", () => {
  const stopped = (forUserId: string): Message => ({
    id: "m-line",
    channelId: GENERAL_ID,
    threadId: null,
    author: { type: "agent", id: LODI_ID },
    body: "I stopped.",
    mentionedAgentIds: [],
    agentRunId: "r-line",
    meta: {
      bodyCode: "no_ai",
      noAi: { agentId: LODI_ID, forUserId, reason: "plan_tools", why: "view_image", intent: "task" },
    },
    createdAt: new Date().toISOString(),
  });
  const waiting = (state: FakeState) =>
    Object.assign(state, { aiStatus: { any: true, agents: [{ agentId: LODI_ID, state: "waiting" }] } });

  test("who asked starts the turn over; anyone else reads why it stopped, with nothing to press", async () => {
    const { state } = await show(<NoAiCard message={stopped("u-walter")} />, { state: waiting(team([])) });
    await press("Try again");
    expect(asked(state, "chat.answerNow")).toEqual([[ORG_ID, "m-line"]]);
    await show(<NoAiCard message={stopped("u-joao")} />, { state: waiting(team([])) });
    expect(words()).toContain("Lodi stopped");
    expect(words()).toContain("(view_image)");
    // Its plan is there: nobody is asked for one.
    expect(words()).not.toContain("connect");
    expect(controls()).toEqual([]);
    await show(<NoAiCard message={stopped("u-joao")} />, { state: waiting(team(["manage_agents"])) });
    expect(offered("Try again")).toBe(true);
  });
});
