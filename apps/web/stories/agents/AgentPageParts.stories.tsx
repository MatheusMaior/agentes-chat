import type { AiAccounts, ApiClient, GitHubRepositories, Run } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { type FakeState, fakeMachinesOf, meWithRole } from "../../test/fake-api";
import { ADA_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";

const meta = {
  title: "Web/Agents/Agent page parts",
  parameters: {
    covers: {
      route: "/org/$orgId/agents/$agentId/",
      files: ["components/AgentSecrets.tsx", "pages/agent/Repos.tsx", "pages/agent/SaveBar.tsx", "chat/AccountRef.tsx"],
    },
  },
} satisfies Meta;
export default meta;

/** Ada holds Acme's GitHub connection whole: merging, a sensitive action, asks for approval. */
const withGitHub = (api: ApiClient) =>
  api.access.set(ORG_ID, ADA_ID, {
    all: false,
    connectors: { "conn-gh": true },
    scopes: [
      { connectionId: null, scope: "context:read" },
      { connectionId: null, scope: "memory:write" },
      { connectionId: null, scope: "skills:read" },
    ],
    tools: { allow: [], deny: [] },
  });

const page = (query = "") => `/org/${ORG_ID}/agents/${ADA_ID}${query}`;
const body = () => within(document.body);

/** The page's button with this name: the last one, as the sidebar before it may have one named alike. */
const click = async (name: string | RegExp) => {
  const buttons = await body().findAllByRole("button", { name }, { timeout: 5000 });
  await userEvent.click(buttons.at(-1) as HTMLElement);
};
const dialog = (name: string | RegExp) => body().findByRole("dialog", { name }, { timeout: 5000 });

const repo = (fullName: string, priv = true) => {
  const [owner = "", name = ""] = fullName.split("/");
  return { fullName, owner, name, private: priv, updatedAt: "2026-10-10T12:00:00.000Z" };
};
const LISTING: GitHubRepositories = {
  connected: true,
  truncated: false,
  accounts: [
    {
      login: "acme",
      type: "Organization",
      repositories: [repo("acme/checkout"), repo("acme/web"), repo("acme/infra", false)],
    },
    { login: "walter", type: "User", repositories: [repo("walter/notes")] },
  ],
};

/** Ada works in two of Acme's repositories, the first where she starts, and merges in one without asking. */
const withRepos = (state: FakeState) => {
  state.githubRepos = structuredClone(LISTING);
  state.agentRepos = { [ADA_ID]: ["acme/checkout", "acme/web", "acme/legacy"] };
  state.agentMergeRepos = { [ADA_ID]: ["acme/checkout"] };
  return state;
};

/** In GitHub's dialog on Apps: a row for each list, its own "Change". The merge list loads on its own. */
const repoBlock = async (n: 0 | 1) => {
  if (!body().queryByRole("dialog")) await click(/^GitHub/);
  const [label] = await body().findAllByText(
    n ? "Can merge without asking" : "Which repositories",
    {},
    { timeout: 5000 },
  );
  return within(label?.closest<HTMLElement>(".agp-repos") as HTMLElement);
};

/** The repositories she may use, a gone one among them, and where she merges without asking. */
export const Repositories: StoryObj = screen(page("?tab=access"), {
  state: withRepos,
  prepare: withGitHub,
  play: async () => {
    // Scroll only once both lists have loaded: the gone mark lengthens its chip and the merge list adds a line, and
    // either landing after the scroll would move the whole pane.
    const block = await repoBlock(0);
    await repoBlock(1);
    const gone = await block.findByRole("button", { name: /acme\/legacy no longer exists/ }, { timeout: 5000 });
    gone.scrollIntoView({ block: "center" });
  },
});

/** A repository's chip: start here, or take it off the list. */
export const RepositoryMenu: StoryObj = screen(page("?tab=access"), {
  state: withRepos,
  prepare: withGitHub,
  play: async () => {
    const block = await repoBlock(0);
    await userEvent.click(block.getByRole("button", { name: /^acme\/web/ }));
    await body().findByRole("menu", {}, { timeout: 5000 });
  },
});

export const RepositoriesDialog: StoryObj = screen(page("?tab=access"), {
  state: withRepos,
  prepare: withGitHub,
  play: async () => {
    const block = await repoBlock(0);
    await userEvent.click(block.getByRole("button", { name: "Change" }));
    await dialog("Ada's repositories");
  },
});

/** GitHub through the app alone: under the list, why others are missing and the way to an account that has them. */
export const RepositoriesThroughTheApp: StoryObj = screen(page("?tab=access"), {
  state: (s) => {
    const state = withRepos(s);
    const github = state.connections.find((c) => c.connector === "github");
    if (github) github.authType = "github_app";
    return state;
  },
  prepare: withGitHub,
  play: async () => {
    const block = await repoBlock(0);
    await userEvent.click(block.getByRole("button", { name: "Change" }));
    await dialog("Ada's repositories");
    const connect = await body().findByRole("button", { name: "Connect a GitHub account" }, { timeout: 5000 });
    connect.scrollIntoView({ block: "end" });
  },
});

/** The same for someone who doesn't manage apps: whom to ask, with no button. */
export const RepositoriesThroughTheAppMember: StoryObj = screen(page("?tab=access"), {
  state: (s) => {
    const state = withRepos(s);
    const github = state.connections.find((c) => c.connector === "github");
    if (github) github.authType = "github_app";
    meWithRole(state, ["manage_agents"]);
    return state;
  },
  prepare: withGitHub,
  play: async () => {
    const block = await repoBlock(0);
    await userEvent.click(block.getByRole("button", { name: "Change" }));
    await dialog("Ada's repositories");
    const ask = await body().findByText(/ask whoever manages apps/, {}, { timeout: 5000 });
    ask.scrollIntoView({ block: "end" });
  },
});

export const MergeWithoutAskingDialog: StoryObj = screen(page("?tab=access"), {
  state: withRepos,
  prepare: withGitHub,
  play: async () => {
    const block = await repoBlock(1);
    await userEvent.click(block.getByRole("button", { name: "Change" }));
    await dialog("Where Ada merges without asking");
  },
});

const editInstructions = async () => {
  const area = await body().findByRole("textbox", { name: "Instructions" }, { timeout: 5000 });
  await userEvent.type(area, " Answer in English.");
  return body().findByRole("region", { name: "Unsaved changes" }, { timeout: 5000 });
};

/** An edit not saved yet: the bar at the foot of the page. */
export const UnsavedChanges: StoryObj = screen(page("?tab=instructions"), {
  play: async () => {
    await editInstructions();
  },
});

/** An edit waiting in a section that isn't on the screen: the list marks it and the bar names it. */
export const UnsavedInAnotherSection: StoryObj = screen(page("?tab=settings&sec=budget"), {
  play: async () => {
    const limit = await body().findByRole("textbox", { name: /^Monthly budget/ }, { timeout: 5000 });
    await userEvent.clear(limit);
    await userEvent.type(limit, "55");
    await click("Channels");
    await body().findByRole("region", { name: "Unsaved changes" }, { timeout: 5000 });
  },
});

/** The bar's See: what changed since the last save, each with its Undo. */
export const UnsavedChangesList: StoryObj = screen(page("?tab=instructions"), {
  play: async () => {
    const bar = await editInstructions();
    await userEvent.click(within(bar).getByRole("button", { name: "See" }));
    await body().findByRole("dialog", { name: "What changed" }, { timeout: 5000 });
  },
});

const account = (over: Partial<AiAccounts["accounts"][number]>): AiAccounts["accounts"][number] => ({
  id: "acct_x",
  kind: "claude_code",
  label: "Claude",
  named: true,
  email: null,
  plan: "max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: false,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  machineId: "machine_1",
  computer: "MacBook",
  ...over,
});

const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const switched: Run = {
  id: "run-switch",
  agentId: ADA_ID,
  channelId: ENG_ID,
  threadId: "m-1",
  trigger: "mention",
  status: "done",
  error: null,
  what: "Summarize the channel",
  turns: 2,
  inputTokens: 100,
  outputTokens: 10,
  createdAt: at(5),
  finishedAt: at(4),
  accountSwitch: {
    from: { id: "acct_joao", name: "Claude" },
    to: { id: "acct_walter", name: "Claude (Walter)" },
    cause: "limit",
  },
};

/** Taking a secret off the agent's computer asks first. */
export const RemoveSecret: StoryObj = screen(page("?tab=settings&sec=computer"), {
  state: (s) => {
    s.agentSecrets = {
      [ADA_ID]: [
        {
          name: "STAGING_KEY",
          label: "Staging key",
          target: { kind: "env" },
          machineId: "machine_1",
          deliveredByUserId: "u-walter",
          deliveredAt: at(60),
        },
      ],
    };
    return s;
  },
  play: async () => {
    await press("Remove Staging key");
    await dialogOpen("Remove Staging key?");
  },
});

/** A run that left its computer's own sign-in at its limit: that sign-in reads as the computer's account. */
export const AccountSwitchFromOwnSignIn: StoryObj = screen(page("?tab=activity"), {
  state: (s) => {
    s.runs.push({
      ...switched,
      accountSwitch: { ...switched.accountSwitch, from: { id: "own", name: "MacBook" } },
    } as Run);
    return s;
  },
});

/** A run that went on with another account at a limit: the account's pill, pressed, says whose it is and its use. */
export const AccountCard: StoryObj = screen(page("?tab=activity"), {
  state: (s) => {
    s.runs.push(switched);
    return s;
  },
  prepare: (api) =>
    fakeMachinesOf.get(api)?.setAiAccounts({
      accounts: [
        account({ id: "acct_joao", ownerId: "u-joao", ownerName: "João", mine: true }),
        account({
          id: "acct_walter",
          usage: {
            windows: [{ kind: "five_hour", usedPercent: 30, resetsAt: "2026-10-14T15:40:00.000Z" }],
            source: "turn",
            at: at(2),
          },
        }),
      ],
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
    }),
  play: async () => {
    await click("Claude (Walter) account");
    await expect(await dialog("About the Claude (Walter) account")).toBeVisible();
  },
});
