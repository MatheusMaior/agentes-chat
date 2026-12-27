import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, userEvent, within } from "storybook/test";
import { PHONE_QUERY } from "@/components/NavDrawer";
import { type FakeState, seedDm } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen, storyI18n } from "../app";
import { cardMenuItem, onPage, plateGone } from "../plays";
import { workConversation, workInThread } from "./background-work";
import { openLine } from "./open-line";
import { said } from "./said";
import { listStill } from "./still";

const meta = {
  title: "Web/Chat/Threads",
  parameters: {
    covers: {
      route: "/org/$orgId/threads/",
      files: [
        "pages/ThreadsPage.tsx",
        "pages/ThreadPage.tsx",
        "components/ChannelSideSections.tsx",
        "components/threads/ThreadView.tsx",
        "components/threads/ThreadBits.tsx",
        "components/threads/ThreadLines.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const page = () => within(document.body);

/** João's first message in #eng, with two replies under it. */
const replied = (s: FakeState) => {
  s.messages.push(
    said("t-1", { type: "agent", id: ADA_ID }, "The token expires in 15 minutes.", 30, { threadId: "m-1" }),
    said("t-2", { type: "person", id: "u-joao" }, "And the refresh?", 29, { threadId: "m-1" }),
  );
  return s;
};

/** The threads page of a workspace with none. */
export const ListEmpty: StoryObj = screen(`/org/${ORG_ID}/threads`);

/** Ada works in #eng, outside the three threads she started. Atlas will return here, so its DM keeps its last message. */
export const WorkingInChannel: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: (s) => {
      const ada = { type: "agent", id: ADA_ID } as const;
      s.messages = [
        said("rollout", ada, "The rollout is complete.", 90),
        said("login", ada, "The refresh token now expires after fifteen minutes on all devices.", 60),
        said("reports", ada, "The weekly reports are ready.", 30),
        said("request", { type: "person", id: "u-joao" }, "@ada Can you check the latest sign-in logs?", 1, {
          mentionedAgentIds: [ADA_ID],
        }),
      ];
      seedDm(s, { type: "agent", id: ATLAS_ID }, { ago: 12, body: "The backup is complete." });
      const at = new Date(NOW.getTime() + 24 * 60 * 60_000).toISOString();
      s.agentStatuses = [
        {
          agentId: ATLAS_ID,
          presence: "online",
          status: null,
          activeAt: null,
          work: {
            state: "later",
            at,
            since: at,
            ask: null,
            runId: "follow-up",
            channelId: ENG_ID,
            channelKind: "channel",
            channelName: "eng",
            threadId: null,
            messageId: null,
            forAgentId: null,
            routine: false,
            count: 0,
          },
        },
      ];
      s.activeRuns = {
        [ENG_ID]: [
          {
            runId: "logs",
            agentId: ADA_ID,
            channelId: ENG_ID,
            status: "running",
            threadId: "request",
            triggerMessageId: "request",
            replyInThread: false,
          },
        ],
      };
      return s;
    },
    prepare: async (api) => {
      for (const threadId of ["rollout", "login", "reports"]) {
        await api.chat.post(ORG_ID, ENG_ID, { threadId, body: "Thanks!", openThread: true });
      }
    },
    play: listStill,
  }),
  tags: ["narrow"],
};

/** João's first message with its replies, in the panel beside #eng. */
export const ThreadPanel: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, {
  state: replied,
  play: async () => {
    await expect(
      await within(document.body).findByRole("complementary", { name: "Thread" }, { timeout: 5000 }),
    ).toBeVisible();
  },
});

/** Replies in the thread that are for me: its line under the message wears the red count. */
export const ThreadUnread: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    prepare: async (api) => {
      await api.chat.post(ORG_ID, ENG_ID, { threadId: "m-1", body: "Checking now.", openThread: true });
      const inChannel = api.threads.inChannel.bind(api.threads);
      api.threads.inChannel = async (...args) => {
        const page = await inChannel(...args);
        return { ...page, threads: page.threads.map((t) => ({ ...t, unread: 2 })) };
      };
    },
    play: async () => {
      await expect(await page().findByRole("img", { name: "2 for you" }, { timeout: 5000 })).toBeVisible();
    },
  }),
  tags: ["narrow"],
};

const threadLink = {
  layout: "fullscreen",
  covers: { route: "/org/$orgId/threads/$threadId" },
};

/** A channel thread's own link opens it in the panel beside #eng, at its first message. */
export const ThreadLink: StoryObj = {
  ...screen(`/org/${ORG_ID}/threads/m-1`, {
    state: replied,
    play: async () => {
      await expect(
        await within(document.body).findByRole("complementary", { name: "Thread" }, { timeout: 5000 }),
      ).toBeVisible();
      await plateGone();
    },
  }),
  parameters: threadLink,
};

/** One actionable question in the selected thread. Whoever asked can have the job post in the chat again. */
export const WorkInThread: StoryObj = {
  ...screen(`/org/${ORG_ID}/threads/schedule`, {
    state: workInThread,
    play: async (context) => {
      const { t } = storyI18n(context);
      await openLine('aside [data-message-id="schedule"]');
      const panel = (await onPage("aside .task-line")).closest("aside") as HTMLElement;
      await expect(await within(panel).findByText("Who should get the announcement?")).toBeVisible();
      await expect(document.querySelectorAll('[data-message-id="recipients"]')).toHaveLength(1);
      await plateGone();
      const item = await cardMenuItem(t("work.postInMain"), "aside");
      await expect(item).toBeVisible();
      await expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + 1);
    },
  }),
  parameters: threadLink,
  tags: ["long-text", "phone-widths", "mid-width"],
};

/** Reading the earlier discussion is on the card. Having the job post there is in the card's menu. */
export const WorkWithHistory: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: workConversation,
    prepare: async (api) => {
      await api.chat.post(ORG_ID, ENG_ID, { threadId: "schedule", body: "Send it tomorrow.", openThread: true });
    },
    play: async (context) => {
      const { t } = storyI18n(context);
      await openLine('[data-message-id="schedule"]');
      await expect(await page().findByText("Who should get the announcement?", {}, { timeout: 5000 })).toBeVisible();
      await plateGone();
      const item = await cardMenuItem(t("work.postInThread"));
      await expect(item).toBeVisible();
      await expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + 1);
    },
  }),
  tags: ["long-text", "phone-widths", "mid-width"],
};

/** A mission's thread keeps its own page, with the mission on top. */
export const MissionThread: StoryObj = {
  ...screen(`/org/${ORG_ID}/threads/m-1`, {
    prepare: async (api) => {
      await api.missions.create(ORG_ID, {
        agentId: ADA_ID,
        threadId: "m-1",
        title: "Fix the login refresh",
        goal: "Find why login answers 401 after the deploy and fix the token refresh.",
      });
    },
  }),
  parameters: threadLink,
};

/** The ended missions couldn't be read: the active one stays, what happened and Try again under it. */
export const MissionsEndedFailed: StoryObj = screen(`/org/${ORG_ID}/threads?tab=missions`, {
  prepare: async (api) => {
    await api.missions.create(ORG_ID, {
      agentId: ADA_ID,
      title: "Fix the login refresh",
      goal: "Find why login answers 401 after the deploy and fix the token refresh.",
      channelId: ENG_ID,
    });
    const list = api.missions.list;
    api.missions.list = async (orgId, query) => {
      if (query?.status === "closed") throw new Error("offline");
      return list(orgId, query);
    };
  },
});

/** A link to a thread that is gone, or not this person's to read. */
export const ThreadGone: StoryObj = {
  ...screen(`/org/${ORG_ID}/threads/thread-gone`, {
    play: async () => {
      await within(document.body).findByText("Thread not found", {}, { timeout: 5000 });
    },
  }),
  parameters: threadLink,
};

/** The thread's own page, its ⋯ open: see it in the channel, copy its link, close or archive it. */
export const ThreadMenu: StoryObj = screen(`/org/${ORG_ID}/threads/m-1`, {
  state: replied,
  play: async () => {
    await plateGone();
    await userEvent.click(await page().findByRole("button", { name: "More thread actions" }, { timeout: 5000 }));
    await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Closing a thread an agent still works in asks what happens to the work first. */
export const CloseWhileAgentWorks: StoryObj = screen(`/org/${ORG_ID}/threads/m-1`, {
  state: replied,
  prepare: (api) => {
    const get = api.threads.get;
    api.threads.get = async (orgId, threadId) => ({ ...(await get(orgId, threadId)), working: true });
  },
  play: async () => {
    await plateGone();
    await userEvent.click(await page().findByRole("button", { name: "More thread actions" }, { timeout: 5000 }));
    await userEvent.click(await page().findByRole("menuitem", { name: /^Close/ }, { timeout: 5000 }));
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** #eng's header button with its threads in a popover: open, closed, and one long title. */
export const ChannelThreadsPopover: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  prepare: async (api) => {
    const make = (id: string, title: string) =>
      api.threads.create(ORG_ID, {
        id,
        channelId: ENG_ID,
        firstMessageId: "m-1",
        lastMessageId: "m-1",
        title,
      } as Parameters<typeof api.threads.create>[1]);
    await make("th-login", "Login answers 401 after the deploy");
    await make("th-peak", "Booking times out at peak hours, and the retry queue grows until the next morning");
    await make("th-copy", "Onboarding copy");
    await api.threads.act(ORG_ID, "th-copy", "close");
  },
  play: async () => {
    // A desktop lists them in the right column's Threads section; a phone has the button in the members sheet's head,
    // which the header's Details opens.
    if (!window.matchMedia(PHONE_QUERY).matches) {
      await expect(await page().findByRole("region", { name: "Threads" }, { timeout: 5000 })).toBeVisible();
      return;
    }
    await userEvent.click(await page().findByRole("button", { name: "Details" }, { timeout: 5000 }));
    const [threads] = await page().findAllByRole(
      "button",
      { name: /^Threads: \d+ in this channel/ },
      { timeout: 5000 },
    );
    await userEvent.click(threads as HTMLElement);
    await expect(await page().findByRole("dialog", { name: "Threads in #eng" }, { timeout: 5000 })).toBeVisible();
  },
});

export const SideThreadMenu: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  prepare: async (api) => {
    await api.chat.post(ORG_ID, ENG_ID, { threadId: "m-1", body: "Checking now.", openThread: true });
    await api.threads.update(ORG_ID, "m-1", { title: "Login after deployment" });
  },
  play: async () => {
    if (window.matchMedia(PHONE_QUERY).matches) return;
    const section = await page().findByRole("region", { name: "Threads" }, { timeout: 5000 });
    const row = await within(section).findByRole("button", { name: /Login after deployment/ });
    const bounds = row.getBoundingClientRect();
    fireEvent.contextMenu(row, { clientX: bounds.left + 60, clientY: bounds.bottom });
    await expect(await page().findByRole("menuitem", { name: "Close" })).toBeVisible();
  },
});
