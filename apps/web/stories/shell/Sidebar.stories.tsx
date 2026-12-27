import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { type FakeState, fakeMachinesOf, meWithRole } from "../../test/fake-api";
import { account, MAC } from "../ai-accounts/shared";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen, storyI18n } from "../app";
import { groupFaces } from "../chat/group-faces";
import { keyFocus, rightClick } from "../plays";
import { edited, openAccountMenu, openNav, openWorkspaceMenu, showMenuButtons } from "./shell";

const meta = {
  title: "Web/Shell/Sidebar",
  parameters: {
    covers: {
      route: "/org/$orgId",
      files: [
        "components/GroupFace.tsx",
        "components/Sidebar.tsx",
        "components/SidebarSetup.tsx",
        "components/StatusDialog.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

// On the home, which no other story pictures: beside a channel the wide pictures were the channel's own.
const path = `/org/${ORG_ID}/home`;
const page = () => within(document.body);

/** The sidebar of a team workspace: tools column, channels, agents, people. */
export const Team: StoryObj = screen(path, { play: openNav });

const personal = edited((s: FakeState) => {
  const org = s.me?.organizations[0];
  if (org) org.mode = "personal";
});

/** A workspace that is one person's own: the person on top, the agents with no header. */
export const Personal: StoryObj = screen(path, { state: personal, play: openNav });

/** A pinned agent and a pinned group conversation on top of their lists: one gap down each list, pinned or not. */
export const PersonalPinned: StoryObj = screen(path, {
  state: edited((s) => {
    groupFaces(s, true);
    s.sidebarView = { agentSort: "workspace", pins: { agents: [ATLAS_ID], channels: [ENG_ID], people: [] } };
  }),
  play: openNav,
});
PersonalPinned.name = "Personal with pinned rows";

/** Two agents together, three and four in a mosaic, and the fifth counted on the picture. */
export const GroupPortraits: StoryObj = screen(path, {
  state: (state) => groupFaces(state, true),
  play: openNav,
});

/** A plain member with no extra permissions: no invite, no new agent. */
export const Member: StoryObj = screen(path, {
  state: edited((s) => meWithRole(s, [])),
  play: openNav,
});

/** Tasks whose conversation has something unread, `mentions` of me in each. */
const unreadTasks = (count: number, mentions: number) =>
  Array.from({ length: count }, (_, i) => ({ issueId: `task-unread-${i}`, unread: 1, mentions }));

/** The tool column's counts, each on its icon's corner: Tarefas' ink count, Threads' red one for what waits on me. */
export const ToolCounts: StoryObj = screen(path, {
  state: edited((s) => {
    s.unreadTasks = unreadTasks(7, 0);
    s.waitingThreads = 2;
  }),
  play: openNav,
});
ToolCounts.name = "Tool counts";

/** Threads' dot for followed threads with an unread reply, and a count past 99 on Tarefas growing away from its icon. */
export const ToolDotAndLongCount: StoryObj = screen(path, {
  state: edited((s) => {
    s.unreadTasks = unreadTasks(120, 1);
    s.unreadThreads = 3;
  }),
  play: openNav,
});
ToolDotAndLongCount.name = "Tool dot and a long count";

const crowded = edited((s) => {
  const long = "A channel whose name goes on and on past the width of the sidebar column";
  for (let i = 0; i < 24; i++) {
    const id = `ch-many-${i}`;
    s.channels.push({
      id,
      name: i === 0 ? long : `project-${i}`,
      topic: "",
      visibility: "public",
      isMember: true,
      createdAt: "2026-09-01T10:00:00Z",
    });
    s.channelMembers[id] = [{ type: "person", id: "u-walter" }];
  }
});

/** Many channels and a very long channel name. */
export const ManyChannels: StoryObj = { ...screen(path, { state: crowded, play: openNav }), tags: ["long-text"] };
ManyChannels.name = "Many channels";

/** With just one workspace, the header names it once and the options end with Add workspace. */
export const WorkspaceMenuOpen: StoryObj = screen(path, { play: openWorkspaceMenu });
WorkspaceMenuOpen.name = "Workspace menu open";

const manyWorkspaces = edited((s: FakeState) => {
  const me = s.me;
  if (!me) return;
  const day = 86_400_000;
  me.organizations.push(
    { id: "org-mine", name: "Walter", role: "owner", mode: "personal" },
    {
      id: "org-long",
      name: "The Acme Corporation Customer Success and Support Workspace for Every Region",
      role: "member",
      accent: "#f97316",
    },
    {
      id: "org-closing",
      name: "Old Projects",
      role: "owner",
      deletion: {
        dueAt: new Date(NOW.getTime() + 5 * day).toISOString(),
        requestedAt: NOW.toISOString(),
        requestedBy: null,
      },
    },
    { id: "org-north", name: "North Studio", role: "member", accent: "#22c55e" },
  );
  // The browser's one account, as the server lists it (ADR 0183): its workspaces' counts come with it.
  s.deviceAccounts = [
    {
      current: true,
      user: { id: me.user.id, name: me.user.name, email: me.user.email, image: null },
      organizations: me.organizations,
      unread: [
        { orgId: "org-long", unread: 12, waiting: 0 },
        { orgId: "org-north", unread: 1280, waiting: 0 },
      ],
    },
  ];
});

/**
 * Many workspaces: your own one (your face), a name too long for one line, one being deleted with its date under it,
 * and the counts of others at their ends.
 */
export const WorkspaceMenuManyWorkspaces: StoryObj = {
  ...screen(path, { state: manyWorkspaces, play: openWorkspaceMenu }),
  tags: ["long-text"],
};
WorkspaceMenuManyWorkspaces.name = "Workspace menu with many workspaces";

const LONG_NAME = "The Northwind Customer Success and Support Workspace";
const longNamed = edited((s: FakeState) => {
  const org = s.me?.organizations[0];
  if (org) org.name = LONG_NAME;
});

/** The menu of a workspace whose name fills its head: the workspace's sky over the menu keeps clear of the words. */
export const WorkspaceMenuLongName: StoryObj = {
  ...screen(path, {
    state: longNamed,
    play: (context) => openWorkspaceMenu(context, LONG_NAME),
  }),
  tags: ["long-text"],
};
WorkspaceMenuLongName.name = "Workspace menu of a long-named workspace";

const openAddWorkspace = async (context: { loaded: Record<string, unknown> }) => {
  await openWorkspaceMenu(context);
  const { t } = storyI18n(context);
  const add = await page().findByRole("menuitem", { name: t("shell.addWorkspace") }, { timeout: 5000 });
  add.scrollIntoView({ block: "nearest" });
  await userEvent.click(add);
  await waitFor(() => expect(page().getByRole("menuitem", { name: t("shell.addAccount") })).toBeVisible());
};

/** Add workspace's ways, in a menu beside it (under it on a phone): create one here, another account. */
export const WorkspaceMenuAddWays: StoryObj = screen(path, { play: openAddWorkspace });
WorkspaceMenuAddWays.name = "Workspace menu, Add workspace open";

/** In a short drawer, both ways into another workspace come into view while the header stays put. */
export const WorkspaceMenuAddAfterList: StoryObj = {
  ...screen(path, { state: manyWorkspaces, play: openAddWorkspace }),
  tags: ["long-text", "narrow"],
};
WorkspaceMenuAddAfterList.name = "Add workspace after a long list";

/** The workspace's header reached by Tab: its button's ring whole, never cut by the header around it. */
export const WorkspaceButtonFocused: StoryObj = screen(path, {
  play: async (context) => {
    await showMenuButtons();
    const name = storyI18n(context).t("shell.workspaceMenuOf", { name: "Acme" });
    const [button] = await page().findAllByRole("button", { name }, { timeout: 5000 });
    await keyFocus(button as HTMLElement);
  },
});
WorkspaceButtonFocused.name = "Workspace button focused";

/**
 * The account menu at the foot of the sidebar, one line a row. An AI account at its limit is Settings › Usage's, never
 * a row here.
 */
export const AccountMenuOpen: StoryObj = {
  ...screen(path, {
    prepare: (api) =>
      fakeMachinesOf.get(api)?.setAiAccounts({
        accounts: [
          account("team", {
            label: "Team plan",
            usedBy: ["Ada", "Atlas"],
            usage: {
              windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: "2026-10-14T15:40:00.000Z" }],
              limited: true,
              source: "turn",
              at: "2026-10-14T13:40:00.000Z",
            },
          }),
        ],
        computers: [MAC],
      }),
    play: openAccountMenu,
  }),
  tags: ["narrow"],
};
AccountMenuOpen.name = "Account menu open";

/** A long name is shortened on the account card but readable when it opens. */
export const AccountMenuLongName: StoryObj = {
  ...screen(path, {
    state: edited((s) => {
      if (s.me) s.me.user.name = "Maria Eduarda Albuquerque de Vasconcelos Figueiredo";
    }),
    play: openAccountMenu,
  }),
  tags: ["long-text", "narrow"],
};
AccountMenuLongName.name = "Account menu with a long name";

/** The account menu of a personal workspace, opened from the person on top. */
export const PersonalAccountMenuOpen: StoryObj = screen(path, { state: personal, play: openAccountMenu });
PersonalAccountMenuOpen.name = "Personal account menu open";

/** In someone else's personal workspace, the account row names the person and the workspace row names the place. */
export const SharedPersonalAccountMenu: StoryObj = screen(path, {
  state: edited((s) => {
    const org = personal(s).me?.organizations[0];
    if (org) org.role = "member";
  }),
  play: openAccountMenu,
});
SharedPersonalAccountMenu.name = "Account in a shared personal workspace";

const openStatusChoices = async (context: { loaded: Record<string, unknown> }) => {
  await openAccountMenu(context);
  const { t } = storyI18n(context);
  await userEvent.click(page().getByRole("menuitem", { name: t("presence.setStatus") }));
  await waitFor(() => expect(page().getByRole("menuitem", { name: t("presence.placeholder") })).toBeVisible());
};

/** Set status opens beside the account menu on a wide screen and under its label on a phone. */
export const AccountMenuStatusOpen: StoryObj = {
  ...screen(path, { play: openStatusChoices }),
  tags: ["narrow", "long-text"],
};
AccountMenuStatusOpen.name = "Account menu, Set status open";

export const StatusDialogOpen: StoryObj = screen(path, {
  play: async (context) => {
    await openStatusChoices(context);
    const { t } = storyI18n(context);
    await userEvent.click(page().getByRole("menuitem", { name: t("presence.placeholder") }));
    await waitFor(() => expect(page().getByRole("dialog", { name: t("presence.setStatus") })).toBeVisible());
  },
});
StatusDialogOpen.name = "Status dialog open";

const openMore = async () => {
  await openNav();
  const [button] = await page().findAllByRole("button", { name: "More" }, { timeout: 5000 });
  await userEvent.click(button as HTMLElement);
};

/** The More tools popover. */
export const MoreToolsOpen: StoryObj = {
  ...screen(path, {
    play: async () => {
      await openMore();
      await expect(await page().findByRole("dialog", { name: "More" }, { timeout: 5000 })).toBeVisible();
    },
  }),
  tags: ["narrow"],
};
MoreToolsOpen.name = "More tools open";

const openCustomize = async () => {
  await openNav();
  const more = await waitFor(
    () => {
      const button = [...document.querySelectorAll<HTMLElement>("button.sidebar__more")].find((b) =>
        b.checkVisibility(),
      );
      if (!button) throw new Error("No More button in sight");
      return button;
    },
    { timeout: 5000 },
  );
  await userEvent.click(more);
  const items = await waitFor(
    () => {
      const found = document.querySelectorAll<HTMLElement>(".sidebar__more-menu button.sidebar__more-item");
      if (found.length === 0) throw new Error("More did not open");
      return found;
    },
    { timeout: 5000 },
  );
  await userEvent.click(items[items.length - 1] as HTMLElement);
  await waitFor(() => expect(document.querySelector(".sidebar-setup")).not.toBeNull(), { timeout: 5000 });
};

/**
 * Customize sidebar, reached from the More popover: every tool's choices on one line, the third one's words too. Found by
 * their classes, so German pictures it as well.
 */
export const CustomizeSidebarOpen: StoryObj = {
  ...screen(path, { play: openCustomize }),
  tags: ["long-text", "narrow"],
};
CustomizeSidebarOpen.name = "Customize sidebar open";

/** The agents taken off the list, at the dialog's end, one with a long name: Show brings each back. */
export const CustomizeSidebarHiddenAgents: StoryObj = {
  ...screen(path, {
    state: edited((s) => {
      const ada = s.agents.find((a) => a.id === ADA_ID);
      if (ada) ada.name = "International Customer Service Assistant";
      s.sidebarView = { agentSort: "workspace", pins: null, hiddenAgents: [ADA_ID, ATLAS_ID] };
    }),
    play: async () => {
      await openCustomize();
      const rows = document.querySelectorAll("section > .sidebar-setup .sidebar-setup__row");
      expect(rows).toHaveLength(2);
      rows[1]?.scrollIntoView({ block: "nearest" });
    },
  }),
  tags: ["long-text", "narrow"],
};
CustomizeSidebarHiddenAgents.name = "Customize sidebar with hidden agents";

/** A section of one's own holding a channel and an agent, and that agent's right click: hide, move to a section. */
export const AgentInOwnSection: StoryObj = screen(path, {
  state: edited((s) => {
    s.sidebarView = {
      agentSort: "workspace",
      pins: null,
      favorites: [],
      sections: [{ id: "s-launch", name: "Launch", channelIds: [ENG_ID, `agent:${ADA_ID}`] }],
    };
  }),
  play: async () => {
    await showMenuButtons();
    const row = await waitFor(
      () => {
        const found = [
          ...document.querySelectorAll<HTMLElement>(`.sidebar__section--category [data-agent-row="${ADA_ID}"] a`),
        ].find((a) => a.checkVisibility());
        if (!found) throw new Error("No agent in the section");
        return found;
      },
      { timeout: 5000 },
    );
    await rightClick(row);
    await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
  },
});
AgentInOwnSection.name = "Agent in a section of one's own";

/**
 * A channel's right click, read, its newest message someone else's: Mark as unread, and the whole menu, with no
 * scrollbar where the window holds it.
 */
export const ChannelMenu: StoryObj = {
  ...screen(path, {
    state: edited((s) => {
      const eng = s.channels.find((c) => c.id === ENG_ID);
      if (!eng) return;
      // A long name (a channel takes up to 80 characters): its menu's header says it whole.
      eng.name = "platform-reliability-incident-response-and-on-call-handbook-review-2026";
      eng.unreadCount = 0;
      eng.lastMessage = {
        id: "m-last-eng",
        authorType: "agent",
        authorId: ATLAS_ID,
        authorName: "Atlas",
        preview: "The deploy finished.",
        createdAt: "2026-10-14T13:30:00.000Z",
      };
    }),
    play: async () => {
      await openNav();
      const label = await page().findAllByText(
        /^platform-reliability/,
        { selector: "#app-nav .sidebar__item-label" },
        {
          timeout: 5000,
        },
      );
      const row = label.map((n) => n.closest("a")).find((a) => a?.checkVisibility());
      if (row) await rightClick(row);
      await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
    },
  }),
  tags: ["long-text"],
};
ChannelMenu.name = "Channel menu (right click)";
