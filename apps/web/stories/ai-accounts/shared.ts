import type {
  AgentBrainLine,
  AgentLookInput,
  AiAccounts,
  AiComputer,
  ApiClient,
  MachineAccount,
} from "@agenteschat/client";
import { expect, userEvent, within } from "storybook/test";
import {
  type FakeState,
  fakeAgentBrain,
  fakeMachinesOf,
  LODI_ID,
  NOW,
  ORG_ID,
  withRightHand,
} from "../../test/fake-api";

export const MAC: AiComputer = {
  machineId: "machine_1",
  name: "MacBook",
  online: true,
  mine: true,
  canAdd: true,
  keys: true,
  brains: { claude_code: true, codex: true },
  shares: { claude_code: true, codex: true, key: true },
};

export const account = (id: string, over: Partial<MachineAccount> = {}): AiAccounts["accounts"][number] => ({
  id,
  kind: "claude_code",
  label: `Claude ${id}`,
  named: true,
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
  machineId: MAC.machineId,
  computer: MAC.name,
  ...over,
});

const USAGE: NonNullable<MachineAccount["usage"]> = {
  windows: [
    { kind: "five_hour", usedPercent: 84, resetsAt: "2026-10-14T15:40:00.000Z" },
    { kind: "seven_day", usedPercent: 31, resetsAt: "2026-10-18T09:00:00.000Z" },
  ],
  source: "probe",
  at: "2026-10-14T13:40:00.000Z",
};

export const WORK = account("work", {
  label: "Work",
  email: "walter@example.com",
  plan: "team",
  usedBy: ["Ada"],
  usage: USAGE,
});
export const CHATGPT = account("chatgpt", {
  kind: "codex",
  label: "ChatGPT",
  email: "walter@example.com",
  plan: "pro",
  usedBy: ["Atlas"],
});
export const KEY = account("minimax", {
  label: "MiniMax",
  email: null,
  plan: null,
  provider: "minimax",
  keyHint: "MnOp",
});

/** Sets the accounts the fake computers report. */
export const withAccounts =
  (accounts: AiAccounts["accounts"], computers: AiComputer[] = [MAC]) =>
  (api: ApiClient) =>
    fakeMachinesOf.get(api)?.setAiAccounts({ accounts, computers });

/** Every agent is Walter's and thinks, so the accounts card shows its list and not the first-connect moment. */
export function thinking(state: FakeState): FakeState {
  for (const agent of state.agents) agent.ownerUserId = "u-walter";
  state.aiStatus = { any: true, agents: state.agents.map((a) => ({ agentId: a.id, state: "ready" as const })) };
  for (const key of state.credentials) key.label = "Acme's Claude key";
  return state;
}

/** No plan anywhere: not even the computer's own sign-in, which the usage view adds on its own. */
export function noPlans(api: ApiClient) {
  const usage = api.orgs.planUsage;
  api.orgs.planUsage = async (...args) => ({ ...(await usage(...args)), accounts: [] });
}

/** The accounts alone, without the computer's own sign-in the usage view adds on its own. */
export function noOwnSignIn(api: ApiClient) {
  const usage = api.orgs.planUsage;
  api.orgs.planUsage = async (...args) => {
    const view = await usage(...args);
    return { ...view, accounts: view.accounts.filter((a) => a.accountId !== null) };
  };
}

/** Opens what a button named `name` opens, and waits for the dialog. */
export async function openDialog(name: string | RegExp, within_: HTMLElement = document.body) {
  const page = within(within_);
  const [button] = await page.findAllByRole("button", { name }, { timeout: 5000 });
  await userEvent.click(button as HTMLElement);
  const dialogs = await within(document.body).findAllByRole("dialog", {}, { timeout: 5000 });
  const dialog = dialogs.at(-1) as HTMLElement;
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Walter's agents have no AI: what opens the team's Connect an AI. */
export function noAi(state: FakeState): FakeState {
  for (const agent of state.agents) agent.ownerUserId = "u-walter";
  state.aiStatus = {
    any: false,
    agents: state.agents.map((a) => ({ agentId: a.id, state: "no_ai" as const, reason: "no_key" as const })),
  };
  state.credentials = [];
  state.defaultCredentialId = null;
  return state;
}

/** A paired computer of Walter's with these accounts, so a sign-in has somewhere to happen. */
export const withComputer =
  (accounts: AiAccounts["accounts"] = [], computers: AiComputer[] = [MAC]) =>
  (api: ApiClient) => {
    const machines = fakeMachinesOf.get(api);
    machines?.pair({ id: MAC.machineId, name: MAC.name, agents: [] });
    machines?.setAiAccounts({ accounts, computers });
  };

/** Clicks a button of the open dialog by name and waits for the dialog to be there. */
export async function step(name: string | RegExp) {
  const dialogs = await within(document.body).findAllByRole("dialog", {}, { timeout: 5000 });
  const dialog = dialogs.at(-1) as HTMLElement;
  await userEvent.click(await within(dialog).findByRole("button", { name }, { timeout: 5000 }));
  return (await within(document.body).findAllByRole("dialog", {}, { timeout: 5000 })).at(-1) as HTMLElement;
}

/** Types a Claude key on the API key's step, open already, and saves it. */
export async function saveClaudeKey() {
  const page = within(document.body);
  const field = await page.findByPlaceholderText(/^sk-ant-/, {}, { timeout: 5000 });
  await userEvent.type(field, `sk-ant-api03-${"x".repeat(40)}`);
  await userEvent.click(page.getByRole("button", { name: "Save key" }));
}

const window = (kind: "five_hour" | "seven_day", usedPercent: number, hours: number) => ({
  kind,
  usedPercent,
  resetsAt: new Date(NOW.getTime() + hours * 3_600_000).toISOString(),
});
const read = (...windows: ReturnType<typeof window>[]): NonNullable<MachineAccount["usage"]> => ({
  windows,
  source: "probe",
  at: NOW.toISOString(),
});

/** Who thinks with what in `aiTeam`: a plan at its limit, another with room, the API key, and two with no AI yet. */
const TEAM: readonly {
  name: string;
  role: string;
  on: "work" | "chatgpt" | "key" | null;
  appearance: AgentLookInput;
}[] = [
  { name: "Nina", role: "Support", on: "work", appearance: { color: "rose", eyes: "happy", accessory: "flower" } },
  { name: "Bento", role: "Sales", on: "work", appearance: { color: "amber", eyes: "round", accessory: "cap" } },
  { name: "Iris", role: "Research", on: "work", appearance: { color: "violet", eyes: "wide" } },
  { name: "Otto", role: "Finance", on: "work", appearance: { color: "indigo", eyes: "dots", accessory: "bow" } },
  { name: "Lia", role: "Design", on: "chatgpt", appearance: { color: "teal", eyes: "happy", accessory: "beanie" } },
  { name: "Theo", role: "QA", on: "chatgpt", appearance: { color: "sky", eyes: "round", accessory: "headphones" } },
  { name: "Marta", role: "Marketing", on: "key", appearance: { color: "green", eyes: "happy" } },
  { name: "Caio", role: "Data", on: null, appearance: { color: "graphite", eyes: "wide", accessory: "antenna" } },
  { name: "Dara", role: "People", on: null, appearance: { color: "amber", eyes: "dots" } },
];
const named = (on: "work" | "chatgpt" | "key") => TEAM.filter((a) => a.on === on).map((a) => a.name);

const LINES: Record<"work" | "chatgpt" | "key", AgentBrainLine> = {
  work: { kind: "claude_code", model: "Opus 5.5", computer: MAC.name, account: "Work" },
  chatgpt: { kind: "codex", model: "GPT-6 Sol", computer: MAC.name, account: "ChatGPT" },
  key: { kind: "model", model: null },
};

/** Walter's team of twelve, each agent with the AI `withTeamAccounts` lists it on, and the right hand. */
export function aiTeam(state: FakeState): FakeState {
  thinking(state);
  const looks: AgentLookInput[] = [
    { color: "violet", eyes: "round", accessory: "headset" },
    { color: "green", eyes: "wide", accessory: "headphones" },
  ];
  for (const [i, agent] of state.agents.entries()) {
    agent.brain = LINES.work;
    agent.appearance = looks[i % looks.length];
  }
  for (const [i, a] of TEAM.entries())
    state.agents.push({
      id: `00000000-0000-4000-8000-00000000d${String(i).padStart(3, "0")}`,
      name: a.name,
      handle: a.name.toLowerCase(),
      role: a.role,
      instructions: `${a.name} helps the team.`,
      model: "auto",
      ownerUserId: "u-walter",
      hasCredential: a.on === "key",
      monthlyBudgetUsd: null,
      createdAt: "2026-10-01T10:00:00.000Z",
      appearance: a.appearance,
      ...(a.on ? { brain: LINES[a.on] } : {}),
    });
  withRightHand(state);
  const idle = new Set(TEAM.filter((a) => a.on === null).map((a) => a.name));
  state.aiStatus = {
    any: true,
    agents: state.agents.map((a) =>
      idle.has(a.name)
        ? { agentId: a.id, state: "no_ai" as const, reason: "no_key" as const }
        : { agentId: a.id, state: "ready" as const },
    ),
  };
  for (const key of state.credentials)
    key.usedBy = state.agents.filter((a) => named("key").includes(a.name)).map(({ id, name }) => ({ id, name }));
  // What each is on already, and what the plan's one that nobody lent can't take, as the server's preview says.
  state.setupResults = { [LODI_ID]: { status: "skipped", reason: "failed" } };
  state.brainMachines = fakeAgentBrain("").machines;
  return state;
}

/** Its accounts: Work at its limit, a second Claude with room, ChatGPT halfway. */
export const TEAM_ACCOUNTS: AiAccounts["accounts"] = [
  account("work", {
    label: "Work",
    email: "walter@example.com",
    plan: "team",
    shared: true,
    usedBy: ["Ada", "Atlas", ...named("work")],
    usage: read(window("five_hour", 100, 1.5), window("seven_day", 72, 60)),
  }),
  account("personal", {
    label: "Personal",
    email: "walter.home@example.com",
    shared: true,
    usage: read(window("five_hour", 12, 3), window("seven_day", 8, 90)),
  }),
  account("chatgpt", {
    kind: "codex",
    label: "ChatGPT",
    email: "walter@example.com",
    plan: "pro",
    shared: true,
    usedBy: named("chatgpt"),
    usage: read(window("five_hour", 46, 2), window("seven_day", 38, 70)),
  }),
];

/** The team's accounts, each agent's own dialog open on the one its row names. */
export async function withTeamAccounts(api: ApiClient) {
  withAccounts(TEAM_ACCOUNTS)(api);
  const { hub } = await api.machines.aiAccounts(ORG_ID);
  for (const a of hub?.accounts ?? [])
    for (const id of a.usedByIds ?? [])
      await api.agents.setBrain(ORG_ID, id, { brain: a.kind, account: a.id, onlyOwner: false });
}
