import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";
import { onPage, openMenuInView, press } from "../plays";
import {
  account,
  aiTeam,
  CHATGPT,
  KEY,
  noOwnSignIn,
  noPlans,
  openDialog,
  saveClaudeKey,
  TEAM_ACCOUNTS,
  thinking,
  WORK,
  withAccounts,
  withTeamAccounts,
} from "./shared";

const meta = {
  title: "Web/AI accounts/AI accounts",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: [
        "components/ai/AiHub.tsx",
        "components/ai/AiAccounts.tsx",
        "components/ai/AccountOrder.tsx",
        "components/ai/AddAccountFlow.tsx",
        "components/ai/AddAccountDialog.tsx",
        "components/ai/AgentsAiTab.tsx",
        "components/ai/SignInAgain.tsx",
        "components/ai/UseOnAgents.tsx",
        "components/ai/WhoUses.tsx",
        "components/PeopleUsage.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const PATH = `/org/${ORG_ID}/settings/usage?tab=accounts`;
const accounts = [WORK, CHATGPT, KEY];

const list = (over: Parameters<typeof screen>[1] = {}): StoryObj =>
  screen(PATH, { state: thinking, prepare: withAccounts(accounts), ...over });

/** The workspace's AI accounts as an owner sees them: plans with their usage meters, and an API key. */
export const Accounts: StoryObj = list();

const team = (over: Parameters<typeof screen>[1] = {}, path = PATH): StoryObj =>
  screen(path, {
    state: aiTeam,
    prepare: async (api) => {
      await withTeamAccounts(api);
      noOwnSignIn(api);
    },
    ...over,
  });

/** A team of twelve: the plan six agents use at its limit, with one press to move them to one that has room. */
export const Team: StoryObj = team();

/** Every kind of row at once: five agents, one, none, no limit to show, signed out. Each column keeps one edge. */
export const EveryRow: StoryObj = team({
  prepare: async (api) => {
    await withTeamAccounts(api);
    withAccounts([
      ...TEAM_ACCOUNTS,
      account("one", {
        label: "Research",
        email: null,
        usedBy: ["Lodi"],
        usage: {
          ...(WORK.usage as NonNullable<typeof WORK.usage>),
          windows: [{ kind: "seven_day", usedPercent: 4, resetsAt: "2026-10-18T14:00:00.000Z" }],
        },
      }),
      account("grok", { kind: "grok", label: "Grok", email: null, plan: null }),
      account("ana", {
        label: "Claude",
        email: "ana@example.com",
        mine: false,
        ownerId: "u-ana",
        ownerName: "Ana",
        status: "signed_out",
        signedOut: { at: "2026-10-14T09:12:00.000Z", httpStatus: 401, said: null },
      }),
    ])(api);
  },
});

const whoUses = async () => {
  // The free account's "Use", at its row's end.
  const row = (await onPage(".ai-rows")).querySelectorAll<HTMLElement>("button.ai-uses")[1];
  await userEvent.click(row as HTMLElement);
  await onPage("#who-all");
};

/** "Who uses?" on an account nobody uses yet: every agent with a check, and what it thinks with now. */
export const WhoUses: StoryObj = team({ play: whoUses });

/** Select all: every agent goes to the same account at once, the button says how many. */
export const WhoUsesAll: StoryObj = team({
  play: async () => {
    await whoUses();
    await userEvent.click(await onPage("#who-all"));
  },
});

const onAgents = (over: Parameters<typeof screen>[1] = {}): StoryObj =>
  team(over, `/org/${ORG_ID}/settings/usage?tab=agents`);

/** The Agents tab: each agent's AI on a button that changes it. */
export const Agents: StoryObj = onAgents();

/** Select all on the Agents tab: the bar that changes every one's AI. */
export const AgentsPicked: StoryObj = onAgents({
  play: async () => {
    await userEvent.click(await onPage("#aa-all"));
    await onPage(".ac-bulkbar");
  },
});

/** Change AI, from that bar: one AI for all of them, and whom they answer on it. */
export const AgentsChangeAll: StoryObj = onAgents({
  play: async () => {
    await userEvent.click(await onPage("#aa-all"));
    await userEvent.click(await onPage(".ac-bulkbar .ac-btn--primary"));
    await within(document.body).findByRole("dialog", {}, { timeout: 5000 });
  },
});

/** One agent's AI changed from its row. */
export const AgentsChange: StoryObj = onAgents({
  play: async () => {
    await userEvent.click(await onPage(".ai-rows button.ai-uses"));
    await within(document.body).findByRole("dialog", {}, { timeout: 5000 });
  },
});

const noKeys = (s: FakeState) => {
  s.credentials = [];
  s.defaultCredentialId = null;
  return s;
};

/** Nothing connected yet: the first-connect moment. */
export const Empty: StoryObj = screen(PATH, {
  state: noKeys,
  prepare: (api) => {
    withAccounts([])(api);
    noPlans(api);
  },
});

/** A member who is not an admin: their own accounts, never the workspace's keys. */
export const Member: StoryObj = screen(PATH, {
  state: (s) => {
    thinking(s);
    if (s.me?.organizations[0]) s.me.organizations[0].role = "member";
    return s;
  },
  prepare: withAccounts(accounts),
});

/** Another person's account that serves the whole workspace, beside the viewer's own. */
export const SomeoneElses: StoryObj = list({
  prepare: withAccounts([
    WORK,
    account("joao", {
      label: "João's Claude",
      email: null,
      mine: false,
      ownerId: "u-joao",
      ownerName: "João",
      usedBy: ["Atlas"],
    }),
  ]),
});

const signedOut = withAccounts([
  { ...WORK, status: "signed_out", signedOut: { at: "2026-10-14T09:12:00.000Z", httpStatus: 401, said: null } },
  CHATGPT,
]);

/** An account whose sign-in ended, with agents on it: the way back in on top. */
export const SignedOut: StoryObj = list({ prepare: signedOut });

/** Sign in again, from that note. */
export const SignInAgain: StoryObj = list({
  prepare: signedOut,
  play: async () => {
    await openDialog("Sign in again");
  },
});

/** Names and emails that do not fit a line, and a limit that is almost reached. */
export const LongNames: StoryObj = {
  ...list({
    prepare: withAccounts([
      account("long-1", {
        label: "Quarterly planning and finance review account for the whole operations department",
        email: "operations.finance.review.team-with-a-very-long-address@subsidiary.example.com",
        plan: "team",
        usedBy: ["Ada", "Atlas", "Lodi"],
        usage: {
          ...(WORK.usage as NonNullable<typeof WORK.usage>),
          windows: [{ kind: "five_hour", usedPercent: 99, resetsAt: "2026-10-14T14:00:00.000Z" }],
        },
      }),
      account("long-2", { label: "Unbreakable".repeat(10), email: null, provider: "zai", keyHint: "Ab12", plan: null }),
    ]),
  }),
  tags: ["long-text"],
};

/** Many accounts of one maker. */
export const ManyAccounts: StoryObj = list({
  prepare: withAccounts(
    Array.from({ length: 12 }, (_, n) =>
      account(`many-${n + 1}`, {
        label: `Claude ${n + 1}`,
        email: `walter${n + 1}@example.com`,
        usedBy: n < 3 ? ["Ada"] : [],
      }),
    ),
  ),
});

const openAccount = async () => {
  const page = within(document.body);
  await userEvent.click(await onPage(".ai-rows button.ai-row__open"));
  const dialogs = await page.findAllByRole("dialog", {}, { timeout: 5000 });
  return dialogs.at(-1) as HTMLElement;
};

/** An account's own dialog: owner, plan, usage windows, who thinks with it, who may use it. */
export const AccountDialog: StoryObj = list({
  play: async () => {
    const dialog = await openAccount();
    await expect(dialog).toBeVisible();
  },
});

/** Its agents, from that dialog: the same list as "Who uses?". */
export const AccountAgents: StoryObj = team({
  play: async () => {
    const dialog = await openAccount();
    await userEvent.click(within(dialog).getByRole("button", { name: /^Agents/ }));
    await onPage("#who-all");
  },
});

/** The account dialog's menu: rename, sign in again, disconnect. */
export const AccountMenu: StoryObj = list({
  play: async () => {
    const dialog = await openAccount();
    const more = dialog.querySelector('button[aria-haspopup="menu"]') as HTMLElement;
    await userEvent.click(more);
    await within(document.body).findByRole("menu", {}, { timeout: 5000 });
  },
});

const fromMenu =
  (item: string | RegExp): StoryObj["play"] =>
  async () => {
    const dialog = await openAccount();
    await userEvent.click(dialog.querySelector('button[aria-haspopup="menu"]') as HTMLElement);
    const menu = await within(document.body).findByRole("menu", {}, { timeout: 5000 });
    await userEvent.click(within(menu).getByRole("menuitem", { name: item }));
    await within(document.body).findAllByRole("dialog", {}, { timeout: 5000 });
  };

/** Rename an account. */
export const Rename: StoryObj = list({ play: fromMenu("Rename") });

/** Disconnecting an account asks first and says which agents stop thinking with it. */
export const Disconnect: StoryObj = list({ play: fromMenu("Disconnect") });

/** Which account agents use first, whatever its provider, from the row about what happens at a limit. */
export const OrderOfUse: StoryObj = list({
  prepare: withAccounts([
    { ...WORK, shared: true, useOrder: 0 },
    { ...CHATGPT, shared: true, useOrder: 1 },
    account("personal", { label: "Personal", shared: true, useOrder: 2 }),
    account("solo", { label: "Side project" }),
    KEY,
  ]),
  play: async () => {
    await openDialog(/^Order of use/);
  },
});

/** The first step of Connect an AI: one line per maker, and an API key. */
export const AddAccount: StoryObj = list({
  play: async () => {
    await openDialog("Connect an AI");
  },
});

/** Connect an AI on a workspace with nothing connected, by an owner with no agent of their own (Ada and Atlas are João's). */
export const AddFirstAccount: StoryObj = screen(PATH, {
  state: noKeys,
  prepare: (api) => {
    withAccounts([])(api);
    noPlans(api);
  },
  play: async () => {
    await openDialog("Connect an AI");
  },
});

/** Connect an AI, then Claude: its sign-in step. */
export const AddClaude: StoryObj = list({
  play: async () => {
    const dialog = await openDialog("Connect an AI");
    await userEvent.click(await within(dialog).findByRole("button", { name: /^Claude/ }, { timeout: 5000 }));
    await within(document.body).findAllByText(/^Sign in with Claude/, {}, { timeout: 5000 });
  },
});

/** Connect an AI, then an API key. */
export const AddApiKey: StoryObj = list({
  play: async () => {
    const dialog = await openDialog("Connect an AI");
    await userEvent.click(await within(dialog).findByRole("button", { name: /^API key/ }, { timeout: 5000 }));
    await within(document.body).findAllByText(/^Paste it here$/, {}, { timeout: 5000 });
  },
});

/** Connect an AI, then an API key with its options open: its name, and the Claude Console workspace. */
export const AddApiKeyOptions: StoryObj = list({
  play: async () => {
    const dialog = await openDialog("Connect an AI");
    await userEvent.click(await within(dialog).findByRole("button", { name: /^API key/ }, { timeout: 5000 }));
    await userEvent.click(await onPage(".ai-panel summary"));
    await within(document.body).findByRole("textbox", { name: "Key name" }, { timeout: 5000 });
  },
});

/** The last step of Connect an AI: who uses the key just saved, the agents with no AI checked. */
export const AddedWho: StoryObj = team({
  play: async () => {
    const dialog = await openDialog("Connect an AI");
    await userEvent.click(await within(dialog).findByRole("button", { name: /^API key/ }, { timeout: 5000 }));
    await saveClaudeKey();
    await onPage("#who-all");
  },
});

const openKeyMenu = () => openMenuInView("Actions for Acme's Claude key");

const keys = {
  layout: "fullscreen",
  covers: { route: "/org/$orgId/settings/$section", files: ["pages/SettingsPage.tsx"] },
};

/** An API key's ⋯: replace it, delete it. */
export const KeyMenu: StoryObj = {
  ...list({ play: () => openKeyMenu().then(() => undefined) }),
  parameters: keys,
};

/** Disconnect, from the key's ⋯: what stops working without it. */
export const KeyDelete: StoryObj = {
  ...list({
    play: async () => {
      await openKeyMenu();
      await press("Disconnect", "menuitem");
      await within(document.body).findByRole("dialog", { name: /^Disconnect/ }, { timeout: 5000 });
    },
  }),
  parameters: keys,
};
