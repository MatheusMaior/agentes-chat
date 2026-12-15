import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { type FakeState, fakeMachinesOf, meWithRole } from "../../test/fake-api";
import { account, MAC } from "../ai-accounts/shared";
import { ATLAS_ID, ENG_ID, ORG_ID, screen } from "../app";
import { groupFaces } from "../chat/group-faces";
import { keyFocus, rightClick } from "../plays";
import { edited, openNav } from "./shell";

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

/** The workspace menu: workspaces, options. */
export const WorkspaceMenuOpen: StoryObj = screen(path, {
  play: async () => {
    await openNav();
    const [button] = await page().findAllByRole("button", { name: "Acme workspace menu" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});
WorkspaceMenuOpen.name = "Workspace menu open";

/** The workspace's header reached by Tab: its button's ring whole, never cut by the header around it. */
export const WorkspaceButtonFocused: StoryObj = screen(path, {
  play: async () => {
    await openNav();
    const [button] = await page().findAllByRole("button", { name: "Acme workspace menu" }, { timeout: 5000 });
    await keyFocus(button as HTMLElement);
  },
});
WorkspaceButtonFocused.name = "Workspace button focused";

const openAccountMenu = async () => {
  await openNav();
  const [button] = await page().findAllByRole("button", { name: /^Account: / }, { timeout: 5000 });
  await userEvent.click(button as HTMLElement);
  await expect(await page().findByRole("menuitem", { name: "Edit profile" }, { timeout: 5000 })).toBeVisible();
};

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

/** The account menu of a personal workspace, opened from the person on top. */
export const PersonalAccountMenuOpen: StoryObj = screen(path, { state: personal, play: openAccountMenu });
PersonalAccountMenuOpen.name = "Personal account menu open";

/** Set status, from the account menu (a submenu on a wide screen, inline on a phone). */
export const StatusDialogOpen: StoryObj = screen(path, {
  play: async () => {
    await openAccountMenu();
    const [sub] = page().queryAllByRole("menuitem", { name: "Set status" });
    if (sub) await userEvent.click(sub);
    await userEvent.click(await page().findByRole("menuitem", { name: "What are you up to?" }, { timeout: 5000 }));
    await expect(await page().findByRole("dialog", { name: "Set status" }, { timeout: 5000 })).toBeVisible();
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

/**
 * Customize sidebar, reached from the More popover: every tool's choices on one line, the third one's words too. Found by
 * their classes, so German pictures it as well.
 */
export const CustomizeSidebarOpen: StoryObj = {
  ...screen(path, {
    play: async () => {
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
    },
  }),
  tags: ["long-text", "narrow"],
};
CustomizeSidebarOpen.name = "Customize sidebar open";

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
