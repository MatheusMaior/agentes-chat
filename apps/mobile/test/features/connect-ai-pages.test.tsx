import { expect, test } from "bun:test";
import type { AgentBrain, MachineAccount } from "@agenteschat/client";
import { fakeAgentBrain, fakeMachinesOf } from "../../../web/test/fake-api";
import { ATLAS_ID, asked, controls, meWithRole, ORG_ID, phone, press, seedState, show, words } from "../render";

const { ConnectAiPushed, ConnectAiStart } = await import("../../src/features/ai/ConnectAi");
const { connectAiNow, startConnectAi } = await import("../../src/features/ai/connect-flow");

const account = (id: string, over: Partial<MachineAccount> = {}): MachineAccount => ({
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
  shared: true,
  ...over,
});

/** Atlas, mine, thinking with nothing, with `mine` accounts of mine there, one of João's and a workspace key. */
async function page(
  ui: React.ReactElement,
  { mine = 2, admin = true, params = {}, brain = {} as Partial<AgentBrain> } = {},
) {
  const state = seedState();
  for (const a of state.agents) a.ownerUserId = "u-walter";
  if (!admin) meWithRole(state, []);
  state.aiStatus = { any: false, agents: [{ agentId: ATLAS_ID, state: "no_ai" }] };
  state.credentials = [
    {
      id: "k1",
      provider: "anthropic",
      label: "Team key",
      keyHint: "7f2a",
      createdAt: "2026-10-01T00:00:00Z",
      revokedAt: null,
    },
  ];
  await show(ui, {
    state,
    params: { agentId: ATLAS_ID, ...params },
    server: (api) => {
      fakeMachinesOf.get(api)?.pair({ id: "machine_1", name: "MacBook" });
      api.agents.brain = async () =>
        fakeAgentBrain(ATLAS_ID, {
          accounts: [
            ...Array.from({ length: mine }, (_, i) => account(`mine${i + 1}`)),
            account("joao", { ownerId: "u-joao", ownerName: "João Silva", mine: false }),
          ],
          ...brain,
        });
    },
  });
  return state;
}
const pushed = (name: "have" | "key") => {
  const id = startConnectAi({ agentId: ATLAS_ID });
  return { id, ui: <ConnectAiPushed page={name} />, params: { s: id, d: "2" } };
};

const KEY_ROW = "Team key, Claude · ends in 7f2a, Paid per use. It counts against Atlas's budget.";
const PLANS = ["Claude", "ChatGPT", "Another plan"];

test("for an agent with no AI, what the person already has comes first, then a new one", async () => {
  await page(<ConnectAiStart />);
  expect(controls()).toEqual([
    "mine1@example.com, Max",
    "mine2@example.com, Max",
    KEY_ROW,
    ...PLANS,
    "API key",
    "Start free with OpenCode",
  ]);
  // Someone else's is counted, never offered.
  expect(words()).toContain("1 more of João's accounts only João can give.");
  // The other plans open in their row's place.
  await press("Another plan");
  await press("Gemini");
  await press("API key");
  expect(phone.opened.map((href) => String(href).replace(/s=[^&]+&/, ""))).toEqual([
    "/connect-ai/plan?d=2&choice=gemini",
    "/connect-ai/key?d=2",
  ]);
});

test("the workspace's keys are there only for who may add them", async () => {
  await page(<ConnectAiStart />, { admin: false });
  expect(controls()).toEqual([
    "mine1@example.com, Max",
    "mine2@example.com, Max",
    ...PLANS,
    "Start free with OpenCode",
  ]);
});

test("many are the three with most room and one row that opens them all", async () => {
  await page(<ConnectAiStart />, { mine: 5 });
  expect(controls().slice(0, 4)).toEqual([
    "mine1@example.com, Max",
    "mine2@example.com, Max",
    "mine3@example.com, Max",
    "See all 6 accounts",
  ]);
  await press("See all 6 accounts");
  expect(phone.opened.map((href) => String(href).split("?")[0])).toEqual(["/connect-ai/have"]);
});

test("every account is by whose it is; the one picked is used at once, and the flow ends there on its agent", async () => {
  const { ui, params } = pushed("have");
  const state = await page(ui, { mine: 5, params });
  const rows = [...Array.from({ length: 5 }, (_, i) => `mine${i + 1}@example.com, Max`), KEY_ROW];
  expect(controls()).toEqual(rows);
  expect(words()).toMatch(/Yours.*mine5@.*Workspace key.*Team key.*1 more of João's accounts/);
  await press(KEY_ROW);
  expect(asked(state, "agents.update")).toEqual([[ORG_ID, ATLAS_ID, { credentialId: "k1" }]]);
  // What it thinks with now stands in the list's place, with the way on to the other agents.
  expect(words()).toStartWith("Atlas now thinks with Team key");
  expect(controls()).toEqual(["Use on more agents", "Done"]);
  await press("Use on more agents");
  expect(phone.opened).toEqual(["/who-uses?key=k1"]);
});

test("two people with one first name are two groups, each with its own line of what it can't give", async () => {
  const { ui, params } = pushed("have");
  const theirs = (id: string, ownerId: string, over: Partial<MachineAccount> = {}) =>
    account(id, { ownerId, ownerName: `João ${ownerId}`, mine: false, ...over });
  await page(ui, {
    params,
    brain: {
      canUseOthersPlans: true,
      accounts: [
        theirs("a1", "Silva"),
        theirs("a2", "Silva", { usedBy: ["Ada"], shared: false }),
        theirs("b1", "Souza"),
      ],
    },
  });
  const group = "João'sClaude · MaxJoão's";
  expect(words()).toEndWith(`${group}1 more of João's accounts only João can give.${group}`);
});

test("the key's maker is picked over the key's page, which goes on for that maker", async () => {
  const { id, ui, params } = pushed("key");
  await page(ui, { params });
  await press("Claude");
  await press("OpenAI");
  expect(phone.opened).toEqual([]);
  expect(connectAiNow(id)?.key.provider).toBe("openai");
  expect(controls()).toContain("Open platform.openai.com");
});

test("asked for a key, the flow opens on its field only for who may add one to the workspace", async () => {
  for (const admin of [true, false]) {
    await page(<ConnectAiStart />, { admin, params: { intent: "api_key" } });
    expect(document.querySelectorAll("input")).toHaveLength(admin ? 1 : 0);
    expect(words()).toContain(admin ? "Paste" : "Claude");
  }
});
