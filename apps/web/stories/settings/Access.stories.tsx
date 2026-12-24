import type { AccessInput, ApiClient } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, ORG_ID } from "../app";
import { dialogOpen } from "../plays";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Access",
  parameters: {
    covers: { route: "/org/$orgId/settings/$section", files: ["components/AgentsAccess.tsx"] },
  },
} satisfies Meta;
export default meta;

const page = `/org/${ORG_ID}/settings/access`;
const opened = (agentId: string) => `${page}?agent=${agentId}`;
const agentNo = (i: number) => `00000000-0000-4000-8000-00000000c${String(i).padStart(3, "0")}`;

/** Agents past the two the workspace starts with, in this order. */
const withAgents = (more: { name: string; role: string }[]) => (state: FakeState) => {
  for (const [i, { name, role }] of more.entries()) {
    state.agents.push({
      id: agentNo(i),
      name,
      handle: `agent-${i}`,
      role,
      instructions: `${name} helps the team.`,
      model: "claude-sonnet-5-5",
      ownerUserId: "u-walter",
      hasCredential: true,
      monthlyBudgetUsd: 20,
      createdAt: "2026-10-01T10:00:00.000Z",
    });
  }
  return state;
};
const team = withAgents([
  { name: "Bea", role: "Customer support" },
  { name: "Caio", role: "Sales" },
  { name: "Dara", role: "Finance" },
  { name: "Eli", role: "Research" },
]);

/** The services with a mark of their own are known by their address; the others are the workspace's own servers. */
const SERVERS: [label: string, address: string][] = [
  ["Linear", "https://mcp.linear.app/mcp"],
  ["Notion", "https://mcp.notion.com/mcp"],
  ["Stripe", "https://mcp.stripe.com"],
  ["Canva", "https://mcp.canva.com/mcp"],
  ["Shared Drive", "https://files.example.com/mcp"],
  ["Support desk", "https://desk.example.com/mcp"],
  ["Data warehouse", "https://warehouse.example.com/mcp"],
];

/** Connects the servers (given to no agent yet) and gives each agent its first `n` apps, GitHub the first of them. */
async function connect(
  api: ApiClient,
  servers: [string, string][],
  given: Record<string, number>,
  { personal }: { personal?: string } = {},
) {
  const ids = ["conn-gh"];
  for (const [label, serverUrl] of [...servers, ...(personal ? [[personal, "https://journal.example.com/mcp"]] : [])]) {
    const made = await api.customConnectors.connect(ORG_ID, {
      serverUrl: serverUrl as string,
      label: label as string,
      apiKey: "key",
      returnTo: page,
      personal: label === personal,
      initialAgentIds: [],
    });
    if (made.status === "connected") ids.push(made.server.id);
  }
  for (const [agentId, n] of Object.entries(given)) {
    await api.access.set(ORG_ID, agentId, {
      all: false,
      connectors: Object.fromEntries(ids.slice(0, n).map((id) => [id, true as const])),
      scopes: [
        { connectionId: null, scope: "context:read" },
        { connectionId: null, scope: "memory:write" },
        { connectionId: null, scope: "drive:write" },
      ],
      tools: { allow: [], deny: [] },
    } satisfies AccessInput);
  }
  return ids;
}
const eightApps = (api: ApiClient) =>
  connect(api, SERVERS, {
    [ADA_ID]: 3,
    [ATLAS_ID]: 6,
    [agentNo(0)]: 1,
    [agentNo(1)]: 0,
    [agentNo(2)]: 4,
    [agentNo(3)]: 8,
  });

/** Every agent with the apps it uses: by name, those past the third counted, all of them, or none yet. */
export const List: StoryObj = settingsScreen(page, { state: team, prepare: eightApps });

/** A click on an agent: each app at its level, what asks for approval under it, the built-in tools folded. */
export const AgentOpen: StoryObj = {
  ...settingsScreen(opened(ATLAS_ID), {
    state: team,
    prepare: eightApps,
    play: async () => {
      await dialogOpen("Atlas");
    },
  }),
  tags: ["narrow"],
};

/** Her built-in tools, one level each: running code says what it leaves an agent that thinks with a coding program. */
export const BuiltInOpen: StoryObj = settingsScreen(opened(ADA_ID), {
  state: (state) => {
    const next = team(state);
    const ada = next.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.brain = { kind: "claude_code", model: "Sonnet" };
    return next;
  },
  prepare: async (api) => {
    await connect(api, SERVERS.slice(0, 2), { [ADA_ID]: 2 });
    const get = api.access.get;
    api.access.get = async (...args) => {
      const tree = await get(...args);
      const tool = { name: "run_code", label: "Run code", description: "", connectionId: null };
      const tools = [{ ...tool, scope: "sandbox:run", state: "off" as const }];
      const area = { scope: "sandbox:run", label: "Run code", state: "off" as const, tools };
      return { ...tree, builtins: [...tree.builtins, area] } as typeof tree;
    };
  },
  play: async () => {
    const dialog = await dialogOpen("Ada");
    await userEvent.click(await within(dialog).findByText("Built into agentes", {}, { timeout: 5000 }));
    await expect(await within(dialog).findByRole("list", { name: "Built-in" })).toBeVisible();
  },
});

/** A level picked, saved at once: the toast says it, with Undo. */
export const LevelChanged: StoryObj = settingsScreen(opened(ADA_ID), {
  state: team,
  prepare: eightApps,
  play: async () => {
    const dialog = await dialogOpen("Ada");
    const stripe = await within(dialog).findByRole("radiogroup", { name: "Level in Stripe" }, { timeout: 5000 });
    await userEvent.click(within(stripe).getByRole("radio", { name: "Read" }));
    await expect(
      await within(document.body).findByText("Ada now only reads Stripe.", {}, { timeout: 5000 }),
    ).toBeVisible();
  },
});

/** Walter's own app after the team's, and one held tool by tool. */
export const PersonalAndCustom: StoryObj = settingsScreen(opened(ADA_ID), {
  state: team,
  prepare: async (api) => {
    const [, , , mine] = await connect(api, SERVERS.slice(0, 2), {}, { personal: "Walter's journal" });
    await api.access.set(ORG_ID, ADA_ID, {
      all: false,
      connectors: mine ? { [mine]: true } : {},
      scopes: [],
      tools: { allow: [{ connectionId: "conn-gh", name: "github_create_pull_request" }], deny: [] },
    });
  },
  play: async () => {
    await dialogOpen("Ada");
  },
});

/** The worst case: a dozen agents, names and roles as long as people write them, servers named in full. */
const longest = (state: FakeState) => {
  const next = withAgents([
    { name: "Bea", role: "" },
    { name: "Caio Augusto de Albuquerque Figueiredo Nogueira", role: "Sales" },
    { name: "Dara", role: "Finance, invoices, refunds and the month's closing with the outside accountants" },
    ...["Eli", "Fabi", "Gus", "Hana", "Ivo", "Jade", "Kai"].map((name) => ({ name, role: "Research" })),
  ])(state);
  const ada = next.agents.find((a) => a.id === ADA_ID);
  if (ada) {
    ada.name = "Adalberto-Maximiliano-Konstantinopolitano";
    ada.role = "Senior release engineer for the payments and checkout platform and its mobile clients";
  }
  return next;
};
const longServers = (api: ApiClient) =>
  connect(
    api,
    [
      ["Customer Success Knowledge Base for Enterprise Accounts", "https://success.example.com/mcp"],
      ["Internal operations handbooks and on-call runbooks", "https://runbooks.example.com/mcp"],
      ...SERVERS,
    ],
    { [ADA_ID]: 5, [ATLAS_ID]: 3, [agentNo(1)]: 6, [agentNo(2)]: 10, [agentNo(3)]: 4 },
  );
export const LongNames: StoryObj = {
  ...settingsScreen(page, { state: longest, prepare: longServers }),
  tags: ["narrow", "long-text"],
};
export const LongNamesOpen: StoryObj = {
  ...settingsScreen(opened(ADA_ID), {
    state: longest,
    prepare: longServers,
    play: async () => {
      await dialogOpen(/^Adalberto/);
    },
  }),
  tags: ["narrow"],
};

const withoutApps = (state: FakeState) => {
  state.connections = [];
  return state;
};

/** No app in the workspace yet: the agent opens on the way to one, with its built-in tools at hand. */
export const NoApps: StoryObj = settingsScreen(opened(ADA_ID), {
  state: withoutApps,
  play: async () => {
    await dialogOpen("Ada");
  },
});

/** No agent yet: the way to the first. */
export const NoAgents: StoryObj = settingsScreen(page, {
  state: (s) => {
    s.agents = [];
    return s;
  },
});
