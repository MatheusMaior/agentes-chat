import type { ManagedTask } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { ADA_ID, ATLAS_ID, ENG_ID, GENERAL_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen } from "../plays";
import { edited, openNav } from "./shell";

const meta = {
  title: "Web/Shell/Sidebar overlays",
  parameters: {
    covers: {
      route: "/org/$orgId/home",
      files: [
        "components/AccountSettings.tsx",
        "components/Agora.tsx",
        "components/ArchivedChannelsDialog.tsx",
        "components/AvatarBuilder.tsx",
        "components/Sidebar.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const HOME = `/org/${ORG_ID}/home`;
const page = () => within(document.body);
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** The first visible button with this name: a narrow window keeps the rail's copy out of sight. */
const visible = async (name: string | RegExp) => {
  const all = await page().findAllByRole("button", { name }, { timeout: 5000 });
  return all.find((b) => b.checkVisibility()) ?? (all[0] as HTMLElement);
};

const task = (over: Partial<ManagedTask> & Pick<ManagedTask, "runId" | "agentId">): ManagedTask => ({
  channelId: ENG_ID,
  channelKind: "channel",
  channelName: "eng",
  threadId: null,
  status: "running",
  startedAt: ago(22),
  createdAt: ago(22),
  label: null,
  background: false,
  routine: null,
  plan: null,
  requester: { userId: "u-walter", name: "Walter" },
  brain: "model",
  machine: null,
  now: null,
  steps: 1,
  pendingMessageIds: [],
  canStop: true,
  work: { state: "working", since: ago(22), card: null },
  ...over,
});

/** Ada waits on my approval of a pull request; Atlas works on the weekly report in #general. */
const busy = edited((s) => {
  s.taskManager = {
    tasks: [
      task({
        runId: "r-pr",
        agentId: ADA_ID,
        status: "waiting_approval",
        label: "Review PR #231",
        startedAt: ago(30),
        work: { state: "you", since: ago(3), card: "m-card" },
      }),
      task({
        runId: "r-report",
        agentId: ATLAS_ID,
        channelId: GENERAL_ID,
        channelName: "general",
        label: "Weekly report",
        startedAt: ago(12),
        work: { state: "working", since: ago(12), card: null },
      }),
    ],
    ended: [],
    activity: {},
  };
});

const openNow = async () => {
  await openNav();
  await userEvent.click(await visible("Now"));
  return dialogOpen("Now");
};

/** "Now" beside the sidebar's tools: what waits on me and who works, one line a row. */
export const NowOpen: StoryObj = {
  ...screen(HOME, {
    state: busy,
    play: async () => {
      await openNow();
    },
  }),
  tags: ["narrow"],
};

/** Nothing running: the list says so. */
export const NowQuiet: StoryObj = screen(HOME, {
  state: edited((s) => {
    s.taskManager = { tasks: [], ended: [], activity: {} };
  }),
  play: async () => {
    await openNow();
  },
});

/** A row's ⋯ in "Now". */
export const NowRowMenu: StoryObj = screen(HOME, {
  state: busy,
  play: async () => {
    const list = await openNow();
    const [more] = await within(list).findAllByRole("button", { name: /^More actions: / }, { timeout: 5000 });
    await userEvent.click(more as HTMLElement);
    await page().findByRole("menu", {}, { timeout: 5000 });
  },
});

/** Channels' + menu, then Archived channels: what can be brought back, one of them with the longest name a channel takes. */
export const ArchivedChannels: StoryObj = {
  ...screen(HOME, {
    state: edited((s) => {
      s.archivedChannels = [
        {
          id: "ch-arch-1",
          name: "launch-2025",
          topic: "The spring launch",
          visibility: "public",
          archivedAt: ago(60 * 24 * 9),
        },
        { id: "ch-arch-2", name: "hiring", topic: "", visibility: "private", archivedAt: ago(60 * 24 * 40) },
        // The worst case a row lays out: a name as long as a channel's may be (80), with no hyphen to break at.
        {
          id: "ch-arch-3",
          name: "customersupportoperationsforenterpriseaccountsacrosslatinamericaeuropeasia2026q4",
          topic: "",
          visibility: "public",
          archivedAt: ago(60 * 24 * 70),
        },
      ];
    }),
    play: async () => {
      await openNav();
      const adds = await page().findAllByRole("button", { name: "New channel" }, { timeout: 5000 });
      const add = adds.find((b) => b.classList.contains("sidebar__section-add")) ?? (adds[0] as HTMLElement);
      await userEvent.click(add);
      await userEvent.click(await page().findByRole("menuitem", { name: "Archived channels" }, { timeout: 5000 }));
      await dialogOpen("Archived channels");
    },
  }),
  tags: ["narrow"],
};

/** Your profile, from your name on top of the account menu, then Change photo there: the face to build or a picture. */
export const ChangePhoto: StoryObj = screen(HOME, {
  play: async () => {
    await openNav();
    await userEvent.click(await visible(/^Account: /));
    await userEvent.click(await page().findByRole("menuitem", { name: /Walter/ }, { timeout: 5000 }));
    const profile = await dialogOpen("Your profile in this workspace");
    await userEvent.click(within(profile).getByRole("button", { name: "Change photo" }));
    await dialogOpen("How do you want to appear?");
  },
});

/**
 * Direct messages' ⋯: who the part shows, and where the agents are listed, with the people or apart by department,
 * and the way to everything unread.
 */
export const DirectMessagesOptions: StoryObj = screen(HOME, {
  play: async () => {
    await openNav();
    await userEvent.click(await visible("Direct messages options"));
    await page().findByRole("menuitemradio", { name: "Apart" }, { timeout: 5000 });
  },
});
