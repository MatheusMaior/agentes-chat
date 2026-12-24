import type { AgentSignedOut } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { type FakeState, LODI_ID, seedDm, withRightHand } from "../../test/fake-api";
import { ADA_ID, ORG_ID, screen } from "../app";
import { onPage } from "../plays";

const meta = {
  title: "Web/Agents/Agent page",
  parameters: {
    covers: {
      route: "/org/$orgId/agents/$agentId/",
      files: [
        "pages/AgentPage.tsx",
        "pages/agent/Hero.tsx",
        "pages/agent/OverviewTab.tsx",
        "pages/agent/InstructionsTab.tsx",
        "pages/agent/AccessTab.tsx",
        "pages/agent/SkillsTab.tsx",
        "pages/agent/MemoryTab.tsx",
        "pages/agent/FilesTab.tsx",
        "pages/agent/UsageTab.tsx",
        "pages/agent/ActivityTab.tsx",
        "pages/agent/SettingsTab.tsx",
        "pages/agent/CodingSettings.tsx",
        "pages/agent/AdvancedTab.tsx",
        "pages/agent/PublicCard.tsx",
        "pages/agent/brain/BrainDialog.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const page = (query = "", id = ADA_ID) => `/org/${ORG_ID}/agents/${id}${query}`;
const body = () => within(document.body);

/** Walter as a plain member: the agent is João's, so the page is read-only for him. */
const asMember = (state: FakeState) => {
  const org = state.me?.organizations[0];
  if (org) org.role = "member";
  const walter = state.members.find((m) => m.userId === "u-walter");
  if (walter) walter.role = "member";
  return state;
};

/** A personal workspace: the shorter tab bar with Advanced. */
const personal = (state: FakeState) => {
  const org = state.me?.organizations[0];
  if (org) org.mode = "personal";
  return state;
};

const WORDS = "Reviews pull requests, answers questions about the checkout code and keeps the changelog current. ";

/** The page's button with this name: the last one, as the sidebar before it may have one named alike. */
const click = async (name: string | RegExp) => {
  const buttons = await body().findAllByRole("button", { name }, { timeout: 5000 });
  await userEvent.click(buttons.at(-1) as HTMLElement);
};

export const Overview: StoryObj = screen(page(), {
  play: async () => {
    await expect((await body().findAllByRole("tab", { name: /Overview/ }))[0]).toBeVisible();
  },
});

export const Instructions: StoryObj = screen(page("?tab=instructions"));
export const ToolsAndAccess: StoryObj = screen(page("?tab=access"));
/** Drive at Read and write: its ⓘ says what that gives her, deleting files included. */
export const ToolsAndAccessDrive: StoryObj = screen(page("?tab=access"), {
  prepare: (api) =>
    api.access.set(ORG_ID, ADA_ID, {
      all: false,
      connectors: {},
      scopes: ["context:read", "memory:write", "skills:read", "drive:write"].map((scope) => ({
        connectionId: null,
        scope,
      })),
      tools: { allow: [], deny: [] },
    }),
  play: async () => {
    await click("About Drive");
    await expect(await body().findByRole("tooltip", undefined, { timeout: 5000 })).toHaveTextContent(
      "Reads, creates, edits, organizes and deletes Drive files.",
    );
  },
});
export const Skills: StoryObj = screen(page("?tab=skills"));
export const Memory: StoryObj = screen(page("?tab=memory"));
export const Activity: StoryObj = screen(page("?tab=activity"));
export const Files: StoryObj = screen(page("?tab=files"));
export const Usage: StoryObj = screen(page("?tab=usage"));
/**
 * The chosen tab from More, at the bar's end: whole on the narrowest phone and in German, the tabs that don't fit in
 * More. The sections' strip under it fades where it goes on.
 */
export const Settings: StoryObj = { ...screen(page("?tab=settings")), tags: ["long-text", "narrow"] };
/** In a headset, on a light color: its look tile is its own gradient in either theme, the band reads on it. */
export const SettingsHeadset: StoryObj = screen(page("?tab=settings"), {
  state: (state) => {
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.appearance = { color: "violet", eyes: "round", accessory: "headset" };
    return state;
  },
});

export const CodingConnect: StoryObj = screen(page("?tab=settings&sec=computer"), {
  state: (state) => {
    seedDm(state, { type: "agent", id: ADA_ID }, { ago: 15, body: "Which change should I work on?" });
    state.approvals = state.approvals.filter((a) => a.agentId !== ADA_ID);
    return state;
  },
  prepare: async (api) => {
    const settings = await api.code.agentCoding(ORG_ID, ADA_ID);
    api.code.agentCoding = async (orgId) => ({
      ...settings,
      connections: (await api.customConnectors.list(orgId)).map(({ id, label }) => ({ id, label, providers: ["t3"] })),
    });
    api.code.projects = async () => [{ id: "shop", name: "Storefront" }];
    api.code.setAgentCoding = async (orgId, agentId, input) => ({
      ...(await api.code.agentCoding(orgId, agentId)),
      ...input,
    });
  },
});

export const CodingApp: StoryObj = screen(page("?tab=settings&sec=computer"), {
  prepare: (api) => {
    api.code.agentCoding = async () => ({
      provider: "t3",
      connectionId: "team",
      projectId: null,
      connections: [{ id: "team", label: "Engineering" }],
      computers: [{ id: "dev", label: "Dev workstation" }],
      defaultComputerId: "dev",
      hasComputer: true,
    });
    api.code.projects = async () => [{ id: "shop", name: "Storefront" }];
    api.code.setAgentCoding = async (orgId, agentId, input) => ({
      ...(await api.code.agentCoding(orgId, agentId)),
      ...input,
    });
  },
  play: async () => {
    const settings = await onPage("#agp-sec-computer");
    await userEvent.click(await within(settings).findByRole("button", { name: /T3 Code/ }, { timeout: 5000 }));
    await body().findByRole("dialog", {}, { timeout: 5000 });
  },
});

export const SettingsBudget: StoryObj = screen(page("?tab=settings&sec=budget"));
export const SettingsOwner: StoryObj = screen(page("?tab=settings&sec=owner"));
export const SettingsAudience: StoryObj = screen(page("?tab=settings&sec=audience"));
export const SettingsEditors: StoryObj = screen(page("?tab=settings&sec=editors"));
/** A section far along the strip: the page opens at its card, the tab bar held on top. */
export const SettingsChannels: StoryObj = {
  ...screen(page("?tab=settings&sec=channels")),
  tags: ["long-text", "narrow"],
};

/** The workspace's own right hand has its own, shorter set of tabs. */
export const RightHand: StoryObj = screen(page("", LODI_ID), { state: (state) => withRightHand(state) });
/** Its last tab chosen: on a narrow phone the tabs that don't fit go into More, the chosen one stays whole. */
export const RightHandMemory: StoryObj = {
  ...screen(page("?tab=memory", LODI_ID), { state: (state) => withRightHand(state) }),
  tags: ["narrow"],
};
export const RightHandInstructions: StoryObj = screen(page("?tab=instructions", LODI_ID), {
  state: (state) => withRightHand(state),
});

/** A personal workspace's page: Skills and Memory in the bar, the hard parts in Advanced. */
export const PersonalWorkspace: StoryObj = screen(page(), { state: personal });
export const PersonalAdvanced: StoryObj = screen(page("?tab=advanced"), { state: personal });
export const PersonalCanUse: StoryObj = screen(page("?tab=access"), { state: personal });

/** Someone who neither owns nor manages the agent: the public card, with its ask for access. */
export const AsMember: StoryObj = screen(page(), { state: asMember });
export const AsMemberInstructions: StoryObj = screen(page("?tab=instructions"), { state: asMember });
export const AsMemberActivity: StoryObj = screen(page("?tab=activity"), { state: asMember });

/** The account Ada thinks with, signed out or put on hold by its provider: Walter's unless said. */
const account = (over: Partial<AgentSignedOut>) => (state: FakeState) => {
  const signedOut = {
    accountId: "acc-work",
    label: "walter@example.com",
    machineId: "m-mac",
    ownerUserId: "u-walter",
    ...over,
  };
  state.aiStatus = {
    any: true,
    agents: state.agents.map((a) =>
      a.id === ADA_ID
        ? {
            agentId: a.id,
            state: "no_ai" as const,
            reason: over.hold ? ("account_on_hold" as const) : ("not_signed_in" as const),
            signedOut,
          }
        : { agentId: a.id, state: "ready" as const },
    ),
  };
  return state;
};
const lineShown = async () => {
  await expect(await onPage(".noai-banner")).toBeVisible();
};

/** Walter's account signed out: the line over her page, Sign in again under its words on a phone. */
export const AccountSignedOut: StoryObj = screen(page(), { state: account({}), play: lineShown });

/** Walter's account on hold: Appeal and Choose another account, together under the words once they don't fit. */
export const AccountOnHold: StoryObj = screen(page(), {
  state: account({ hold: { appealUrl: "https://example.com/appeal" } }),
  play: lineShown,
});

/** João's account on hold: Walter's one way out, Choose another account, as wide as the line on a phone. */
export const AccountOnHoldNotYours: StoryObj = screen(page(), {
  state: account({ ownerUserId: "u-joao", label: "joao@example.com", hold: {} }),
  play: lineShown,
});

export const NotFound: StoryObj = screen(page("", "00000000-0000-4000-8000-0000000000ff"), {
  play: async () => {
    await expect(
      await body().findByText("This agent doesn't exist or was archived.", {}, { timeout: 5000 }),
    ).toBeVisible();
  },
});

/** A name that does not break and a long role and instructions: nothing may push the page wider. */
export const LongNames: StoryObj = {
  ...screen(page("?tab=instructions"), {
    state: (state) => {
      const ada = state.agents.find((a) => a.id === ADA_ID);
      if (ada) {
        ada.name = "Adalberto-Maximiliano-Konstantinopolitano";
        ada.role = `Senior release engineer for the payments and checkout platform, ${WORDS}`.repeat(2);
        ada.instructions = WORDS.repeat(12);
      }
      return state;
    },
  }),
  tags: ["long-text"],
};

export const LongNamesOverview: StoryObj = {
  ...screen(page(), {
    state: (state) => {
      const ada = state.agents.find((a) => a.id === ADA_ID);
      if (ada) {
        ada.name = "Adalberto-Maximiliano-Konstantinopolitano";
        ada.role = `Senior release engineer for the payments and checkout platform, ${WORDS}`.repeat(2);
      }
      return state;
    },
  }),
  tags: ["long-text"],
};

/** No role and no instructions yet; with no budget of its own, the workspace's applies. */
export const NothingSetUp: StoryObj = screen(page(), {
  state: (state) => {
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) {
      ada.instructions = "";
      ada.monthlyBudgetUsd = null;
      ada.role = "";
    }
    return state;
  },
});

/** The bar's More menu, with the tabs that do not fit the bar; on a phone the bar slides until More shows. */
export const MoreTabsMenu: StoryObj = screen(page(), {
  play: async () => {
    const more = (await body().findAllByRole("button", { name: "More" }, { timeout: 5000 })).at(-1) as HTMLElement;
    more.scrollIntoView({ block: "nearest", inline: "nearest" });
    await userEvent.click(more);
    await body().findByRole("menu", {}, { timeout: 5000 });
  },
});

/** The agent's own More actions menu, in the corner of its cover. */
export const HeroMenu: StoryObj = screen(page(), {
  play: async () => {
    await click("More actions");
    await body().findByRole("menu", {}, { timeout: 5000 });
  },
});

export const ArchiveDialog: StoryObj = screen(page(), {
  play: async () => {
    await click("More actions");
    const [archive] = await body().findAllByRole("menuitem", { name: /^Archive/ }, { timeout: 5000 });
    await userEvent.click(archive as HTMLElement);
    const dialog = await body().findByRole("dialog", {}, { timeout: 5000 });
    await expect(dialog).toHaveAccessibleName("Archive Ada?");
  },
});

/** The Overview's rows that open their own dialog: who she works with, and where she works. */
const dialog = (name: RegExp) =>
  screen(page(), {
    play: async () => {
      await click(name);
      await body().findByRole("dialog", {}, { timeout: 5000 });
    },
  });

export const OwnerDialog: StoryObj = dialog(/^Owner/);
export const WhoCanTalkDialog: StoryObj = dialog(/^Who can talk/);
export const WhoCanEditDialog: StoryObj = dialog(/^Who can edit/);
export const ChannelsDialog: StoryObj = dialog(/^Channels/);
export const RoutinesDialog: StoryObj = dialog(/^Routines/);
export const ChangeWhereItWorks: StoryObj = dialog(/^Works on/);
