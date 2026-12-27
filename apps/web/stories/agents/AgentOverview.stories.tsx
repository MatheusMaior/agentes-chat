import type { ApiClient } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ADA_ID, ORG_ID, screen } from "../app";
import { openMenu, pressRow } from "../plays";

const meta = {
  title: "Web/Agents/Agent overview",
  parameters: {
    covers: {
      route: "/org/$orgId/agents/$agentId/",
      files: [
        "pages/agent/OverviewTab.tsx",
        "pages/agent/AppsCard.tsx",
        "pages/agent/HowItWorks.tsx",
        "pages/agent/WithWho.tsx",
        "pages/agent/EditDialog.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const page = `/org/${ORG_ID}/agents/${ADA_ID}`;
const body = () => within(document.body);
const region = (name: string) => body().findByRole("region", { name }, { timeout: 5000 });

/** A server connected by its address, given to no agent yet: the team's, or with `personal` Walter's own. */
const server = async (api: ApiClient, label: string, personal: boolean) => {
  const made = await api.customConnectors.connect(ORG_ID, {
    serverUrl: `https://mcp.${label.toLowerCase().replace(/\W+/g, "-")}.example.com/mcp`,
    label,
    apiKey: "key",
    returnTo: page,
    personal,
    initialAgentIds: [],
  });
  return made.status === "connected" ? made.server.id : null;
};

/**
 * Ada at Read and write in GitHub, on two of its repositories, with the team's Acme Notes left for "Add an app"; with
 * `personal`, Walter's own journal given to her too.
 */
const withApps = (personal: boolean) => async (api: ApiClient) => {
  await server(api, "Acme Notes", false);
  const mine = personal ? await server(api, "Walter's journal", true) : null;
  await api.access.set(ORG_ID, ADA_ID, {
    all: false,
    connectors: { "conn-gh": true, ...(mine ? { [mine]: true } : {}) },
    scopes: [{ connectionId: null, scope: "memory:write" }],
    tools: { allow: [], deny: [] },
  });
};
const repos = (state: FakeState) => {
  state.agentRepos = { [ADA_ID]: ["acme/web", "acme/api"] };
  return state;
};

/** Walter as a plain member: the agent is João's, so he reads every row and changes none. */
const asMember = (state: FakeState) => {
  const org = state.me?.organizations[0];
  if (org) org.role = "member";
  const walter = state.members.find((m) => m.userId === "u-walter");
  if (walter) walter.role = "member";
  return repos(state);
};

/** Her apps, each at its level with what asks for approval, then her built-in tools. */
export const WithApps: StoryObj = { ...screen(page, { state: repos, prepare: withApps(false) }), tags: ["narrow"] };

/** A personal app (Walter's journal) after the team's, marked as his. */
export const PersonalApp: StoryObj = screen(page, { state: repos, prepare: withApps(true) });

/** "Add an app": the workspace's apps she doesn't use yet, then the store. */
export const AddAppMenu: StoryObj = screen(page, {
  state: repos,
  prepare: withApps(false),
  play: async () => {
    await openMenu("Add an app");
  },
});

/** GitHub down to Read in its dialog: the row says what it was, the save bar holds it. */
export const LevelChanged: StoryObj = screen(page, {
  state: repos,
  prepare: withApps(false),
  play: async () => {
    await pressRow("GitHub");
    const github = within(await body().findByRole("dialog", { name: "GitHub" }, { timeout: 5000 }));
    await userEvent.click(github.getByRole("radio", { name: "Read" }));
    await userEvent.click(github.getByRole("button", { name: "Done" }));
    await expect(await body().findByRole("region", { name: "Unsaved changes" }, { timeout: 5000 })).toBeVisible();
  },
});

/** Her built-in tools, one level each, saved together. */
export const BuiltInTools: StoryObj = screen(page, {
  play: async () => {
    await pressRow("Built-in tools");
    await body().findByRole("dialog", { name: "Built-in tools" }, { timeout: 5000 });
  },
});

/** The workspace has apps and she uses none: one line says it, over her built-in tools. */
export const NoAppYet: StoryObj = { ...screen(page), tags: ["narrow"] };

/** What she does, edited right there, with the way to the whole tab. */
export const EditWhatSheDoes: StoryObj = screen(page, {
  play: async () => {
    const does = await region("What Ada does");
    await userEvent.click(await within(does).findByRole("button", { name: "Edit" }, { timeout: 5000 }));
    await within(does).findByRole("textbox", { name: "Instructions" }, { timeout: 5000 });
  },
});

/** "Never" chosen: its first sentence under the row, the exception behind its ⓘ. */
export const NeverAsks: StoryObj = screen(page, {
  play: async () => {
    const asks = await body().findByRole("radiogroup", { name: "Ask before acting" }, { timeout: 5000 });
    await userEvent.click(within(asks).getByRole("radio", { name: "Never" }));
    await userEvent.click(await body().findByRole("button", { name: "About Ask before acting" }, { timeout: 5000 }));
    await body().findByRole("tooltip", undefined, { timeout: 5000 });
  },
});

/** Her budget's row opens it in place. */
export const BudgetDialog: StoryObj = screen(page, {
  play: async () => {
    await pressRow("Budget");
    await body().findByRole("dialog", { name: "Budget" }, { timeout: 5000 });
  },
});

/** Who neither owns nor manages her reads every level and choice, with nothing to change. */
export const ReadOnly: StoryObj = screen(page, { state: asMember, prepare: withApps(false) });

/** The worst case: long names for her, her role, who answers for her and her apps, and four apps (one Walter's own). */
const longest = (state: FakeState) => {
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) {
    ada.name = "Ada Beatriz Albuquerque Nogueira";
    ada.role = "Platform, reliability and information security engineer";
    ada.instructions =
      "Reviews every pull request the platform team opens, runs the checks again when they fail for no reason, writes down in #eng what is blocked and why, and asks the person who answers for the service before any deploy outside office hours.";
  }
  const joao = state.members.find((m) => m.userId === "u-joao");
  if (joao) joao.name = "João Pedro de Alcântara Figueiredo";
  return repos(state);
};
const manyApps = async (api: ApiClient) => {
  const base = await server(api, "Customer Success Knowledge Base for Enterprise Accounts", false);
  const runbooks = await server(api, "Internal operations handbooks and on-call runbooks", false);
  await server(api, "Payments", false);
  const journal = await server(api, "Walter's long-running personal research journal", true);
  const given = [base, runbooks, journal].filter((id): id is string => id !== null);
  await api.access.set(ORG_ID, ADA_ID, {
    all: false,
    connectors: { "conn-gh": true, ...Object.fromEntries(given.map((id) => [id, true])) },
    scopes: [{ connectionId: null, scope: "memory:write" }],
    tools: { allow: [], deny: [] },
  });
};
export const LongNames: StoryObj = { ...screen(page, { state: longest, prepare: manyApps }), tags: ["narrow"] };
