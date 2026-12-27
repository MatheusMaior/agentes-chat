import type { Message } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ADA_ID, ATLAS_ID, ENG_ID, GENERAL_ID, ORG_ID, screen } from "../app";
import { onPage } from "../plays";
import { said } from "./said";
import { listStill } from "./still";
import { stoppedReplies } from "./stopped";

const meta = {
  title: "Web/Chat/Channel states",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: [
        "pages/ChannelPage.tsx",
        "components/ChannelHeader.tsx",
        "components/ChatCards.tsx",
        "components/MessageMore.tsx",
        "components/ConversationMenu.tsx",
        "components/TalkAsks.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const ENG = `/org/${ORG_ID}/c/${ENG_ID}`;
const page = () => within(document.body);
/** The channel's name in the header, which opens its menu: a narrow window can hold a second header's copy out of sight. */
const headerMenu = async () => {
  const all = await page().findAllByRole("button", { name: "eng" }, { timeout: 5000 });
  return all.find((b) => b.closest(".channel__header") && b.checkVisibility()) ?? (all[0] as HTMLElement);
};
const UNBROKEN =
  "https://example.com/reports/2026/quarterly/very-long-path-without-any-break-opportunity-at-all/final.pdf";

const question = (over: Record<string, unknown>) => ({
  id: "q-1",
  agentId: ADA_ID,
  channelId: ENG_ID,
  threadId: null,
  messageId: "msg-q",
  text: "Should I revert the 9 o'clock deploy?",
  choices: ["Yes", "No"],
  status: "open",
  answer: null,
  answeredByUserId: null,
  ...over,
});

const questionCard = (over: Record<string, unknown>): Message =>
  said("msg-q", { type: "agent", id: ADA_ID }, "", 3, {
    agentRunId: "r-ada",
    meta: { question: question(over) },
  } as never);

/** A channel nobody has written in. */
export const Empty: StoryObj = screen(`/org/${ORG_ID}/c/${GENERAL_ID}`);

/** A channel id the workspace does not have. */
export const NotFound: StoryObj = screen(`/org/${ORG_ID}/c/00000000-0000-4000-8000-0000000000ff`);

export const OpenQuestion: StoryObj = screen(ENG, {
  state: (s) => {
    s.messages.push(questionCard({}));
    return s;
  },
  play: async () => {
    await expect(await page().findByRole("group", { name: "Question from Ada" }, { timeout: 5000 })).toBeVisible();
  },
});

export const AnsweredQuestionWithLongAnswer: StoryObj = {
  ...screen(ENG, {
    state: (s) => {
      s.messages.push(
        questionCard({
          status: "answered",
          answer: `Send it to ${UNBROKEN}, with a copy to everyone.`,
          answeredByUserId: "u-joao",
        }),
      );
      return s;
    },
  }),
  tags: ["long-text"],
};

/** Many messages: the timeline opens at the newest. */
export const ManyMessages: StoryObj = {
  ...screen(ENG, {
    state: (s) => {
      for (let i = 0; i < 60; i++) {
        const who =
          i % 3 === 0
            ? { type: "agent" as const, id: ADA_ID }
            : { type: "person" as const, id: i % 2 ? "u-joao" : "u-walter" };
        s.messages.push(
          said(
            `bulk-${i}`,
            who,
            `Update ${i + 1}: the staging build ${i % 2 ? "passed" : "is still running"}.`,
            600 - i * 9,
          ),
        );
      }
      return s;
    },
    play: listStill,
  }),
};

export const MessageKinds: StoryObj = {
  ...screen(ENG, {
    state: (s) => {
      s.messages.push(
        said(
          "k-md",
          { type: "agent", id: ADA_ID },
          "**Plan**\n\n- Fix the refresh\n- Add a test\n\n```ts\nconst ok = expiresAt * 1000 > Date.now();\n```\n\n> Quoted note\n\nSee " +
            UNBROKEN,
          20,
          { agentRunId: "r-1" },
        ),
        said("k-react", { type: "person", id: "u-joao" }, "Shipping this tonight.", 10, {
          reactions: [
            { reaction: "🚀", count: 2, userIds: ["u-joao"], agentIds: [ADA_ID] },
            { reaction: "👍", count: 1, userIds: ["u-walter"] },
          ],
        } as never),
        said("k-mention", { type: "person", id: "u-walter" }, "@ada @atlas thanks, both of you.", 5, {
          mentionedAgentIds: [ADA_ID],
        }),
      );
      return s;
    },
    play: listStill,
  }),
  tags: ["long-text"],
};

export const LongChannelName: StoryObj = {
  ...screen(ENG, {
    state: (s) => {
      for (const c of s.channels)
        if (c.id === ENG_ID) {
          c.name = "engineering-platform-reliability-and-incident-review-board-weekly";
          c.topic = `Everything about deploys, incidents and the roadmap for the quarter. ${UNBROKEN}`;
        }
      return s;
    },
  }),
  tags: ["long-text"],
};

export const MentionPicker: StoryObj = screen(ENG, {
  play: async () => {
    const box = await page().findByRole("combobox", { name: "Message #eng" }, { timeout: 5000 });
    await userEvent.type(box, "@a");
    await expect(await page().findByRole("option", { name: /Ada/ }, { timeout: 5000 })).toBeVisible();
  },
});

export const MessageMenuOpen: StoryObj = screen(ENG, {
  play: async () => {
    const [question] = await page().findAllByText(/login has been answering/, {}, { timeout: 5000 });
    await userEvent.hover(question as HTMLElement);
    const [more] = await page().findAllByRole("button", { name: "More message actions" }, { timeout: 5000 });
    // The row's actions show on hover only; a touch screen has no hover to reveal them.
    await userEvent.click(more as HTMLElement, { pointerEventsCheck: 0 });
    await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const HeaderMenuOpen: StoryObj = screen(ENG, {
  play: async () => {
    await userEvent.click(await headerMenu());
    await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const DetailsDialogOpen: StoryObj = screen(ENG, {
  play: async () => {
    await userEvent.click(await headerMenu());
    await userEvent.click(await page().findByRole("menuitem", { name: "Edit channel" }, { timeout: 5000 }));
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** An agent's page in the panel beside the conversation. */
export const AgentPanel: StoryObj = screen(`${ENG}?agent=${ADA_ID}`);

/** A finger held on a message: the message's menu as a phone opens it, with no hover bar. */
export const MessageLongPress: StoryObj = screen(ENG, {
  play: async () => {
    const [question] = await page().findAllByText(/login has been answering/, {}, { timeout: 5000 });
    const target = question as HTMLElement;
    await userEvent.pointer({ keys: "[TouchA>]", target });
    await new Promise((resolve) => setTimeout(resolve, 700));
    await userEvent.pointer({ keys: "[/TouchA]", target });
    await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** The workspace has no AI yet: the notice above the box, its Connect under the words on a phone. */
export const NoAi: StoryObj = screen(ENG, {
  state: (s) => {
    s.aiStatus = {
      any: false,
      agents: s.agents.map((a) => ({ agentId: a.id, state: "no_ai" as const, reason: "no_key" as const })),
    };
    return s;
  },
  play: async () => {
    await expect(await onPage(".noai-banner .ac-btn")).toBeVisible();
  },
});

/** Ada and Atlas wait on their monthly budget: #general's line over the box, Raise budget under it on a phone. */
export const TeamStalled: StoryObj = screen(`/org/${ORG_ID}/c/${GENERAL_ID}`, {
  state: (s) => {
    s.agentStatuses = s.agents.map((a) => ({
      agentId: a.id,
      presence: "online" as const,
      status: null,
      activeAt: null,
      ...(a.id === ADA_ID || a.id === ATLAS_ID ? { budgetPaused: true as const } : {}),
    }));
    return s;
  },
  play: async () => {
    await expect(await onPage(".noai-banner .ac-btn")).toBeVisible();
  },
});

/**
 * Ada waits for her plan: in the members column her line leads with the pause mark, on her words' capitals. A phone has
 * no column: its Details opens the members' sheet, with the same rows.
 */
export const MemberWaitingForPlan: StoryObj = screen(ENG, {
  state: (s) => {
    s.agentStatuses = [
      {
        agentId: ADA_ID,
        presence: "online",
        status: { by: "auto", text: null, kind: "waiting_plan", subject: null, emoji: null, until: null },
        activeAt: null,
      },
    ];
    return s;
  },
  play: async () => {
    if (matchMedia("(max-width: 760px)").matches) {
      const [details] = await page().findAllByRole("button", { name: "Details" }, { timeout: 5000 });
      await userEvent.click(details as HTMLElement);
    }
    await expect(await onPage(".members-side__line .status-line__icon")).toBeVisible();
  },
});

/** Stopped replies: each one's line sits where its words would start, under the name and time or under its words. */
export const StoppedReplies: StoryObj = screen(ENG, {
  state: stoppedReplies,
  play: async () => {
    await expect((await page().findAllByText("You stopped Ada", {}, { timeout: 5000 }))[0]).toBeVisible();
    await listStill();
  },
});

/** Two small questions under messages: letting João talk to Ada, and a report Ada wrote about the app. */
export const TalkRequestAndReport: StoryObj = screen(ENG, {
  state: (s) => {
    s.messages.push(
      said("msg-talk", { type: "person", id: "u-joao" }, "@ada can you look at the draft?", 4, {
        mentionedAgentIds: [ADA_ID],
      }),
      said("msg-report", { type: "agent", id: ADA_ID }, "The search didn't answer me twice today.", 2, {
        meta: {
          feedbackOffer: {
            id: "report-1",
            forUserId: "u-walter",
            summary: "Search timed out",
            text: "Two searches in a row ended with no answer.",
            state: "offered",
          },
        },
      } as never),
    );
    s.talkAsks = [
      {
        id: "ask-1",
        agentId: ADA_ID,
        channelId: ENG_ID,
        messageId: "msg-talk",
        requesterUserId: "u-joao",
        status: "pending",
        decidedByUserId: null,
        sentTo: [],
        canDecide: true,
        createdAt: new Date().toISOString(),
      },
    ];
    return s;
  },
  play: async () => {
    await expect(await page().findByRole("group", { name: /João/ }, { timeout: 5000 })).toBeVisible();
  },
});

/** A channel whose agents don't answer me: the message field says so the first time I write there. */
export const NobodyAnswers: StoryObj = screen(ENG, {
  state: (s) => {
    for (const a of s.agents) a.audience = { mode: "owner", userIds: [] };
    return s;
  },
  play: async () => {
    const box = await page().findByRole("combobox", { name: /Message/ }, { timeout: 5000 });
    await userEvent.type(box, "Has anyone seen the report?");
    await expect(await page().findByText(/No agent here answers you yet/)).toBeVisible();
  },
});

/** Writes a question, then picks an agent that isn't in #general from the "@" list (typed after it, words replace the pick). */
const askOutsider = async () => {
  const box = await page().findByRole("combobox", { name: "Message #general" }, { timeout: 5000 });
  await userEvent.type(box, "Why does this page load slowly on phones, @atl");
  await userEvent.click(await page().findByRole("option", { name: /Atlas/ }));
};

/** An agent named from outside the channel: over the field, ask it this once or add it. */
export const OutsideAgent: StoryObj = screen(`/org/${ORG_ID}/c/${GENERAL_ID}`, {
  play: async () => {
    await askOutsider();
    await expect(await page().findByRole("button", { name: "Ask once" })).toBeVisible();
  },
});

/** The same with a long name, once "Ask once" is pressed. */
export const OutsideAgentAskedOnce: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${GENERAL_ID}`, {
    state: (s) => {
      for (const a of s.agents) if (a.id === ATLAS_ID) a.name = "Atlas the performance and accessibility reviewer";
      return s;
    },
    play: async () => {
      await askOutsider();
      await userEvent.click(await page().findByRole("button", { name: "Ask once" }));
      await expect(await page().findByText(/will answer this message only/)).toBeVisible();
    },
  }),
  tags: ["long-text"],
};
