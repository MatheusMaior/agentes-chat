import type { Message } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { withChatPrefs } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen, onPage, press } from "../plays";
import { edited } from "../shell/shell";
import { said } from "./said";

const meta = {
  title: "Web/Chat/Forward",
  parameters: {
    covers: { route: "/org/$orgId/c/$channelId", files: ["components/ForwardDialog.tsx"] },
  },
} satisfies Meta;
export default meta;

const ENG = `/org/${ORG_ID}/c/${ENG_ID}`;

const forwarded = (author: Message["author"], authorName: string, body: string, minutes: number) => ({
  forwarded: {
    messageId: `m-away-${minutes}`,
    author,
    authorName,
    body,
    createdAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
  },
});
const LONG = `The client confirmed the meeting on Monday at 10. Before that they want to see:

1. **The new pricing page**, with the yearly plan first
2. The list of what changes for whoever already pays
3. A link they can open on the phone: https://preview.example.com/pricing/2027/the-new-page-with-every-plan`;

const passedOn = edited((s) => {
  s.approvals = [];
  s.messages = [
    said("m-f1", { type: "person", id: "u-joao" }, "This is what Ada found last night", 40, {
      meta: forwarded(
        { type: "agent", id: ADA_ID },
        "Ada",
        "The 401 is the clock: `exp` compares seconds with ms.",
        700,
      ),
    }),
    said("m-f2", { type: "agent", id: ATLAS_ID }, "Thanks, I'll put it on the deploy's checklist.", 38),
    said("m-f3", { type: "person", id: "u-walter" }, "", 30, {
      meta: forwarded({ type: "person", id: "u-joao" }, "João", LONG, 95),
    }),
    said("m-f4", { type: "person", id: "u-walter" }, "Who can take the pricing page?", 29, {
      meta: forwarded({ type: "person", id: null }, "Bartholomew Featherstonehaugh Cavendish", "I can't.", 60 * 80),
    }),
  ];
});

/** Messages passed on, mine and a teammate's: with words over them and alone, a short one and a long one. */
export const Forwarded: StoryObj = {
  ...screen(ENG, { state: passedOn, play: async () => void (await onPage(".fwd")) }),
  tags: ["narrow", "long-text"],
};

/** The same in the compact look, where no bubble holds the block. */
export const ForwardedCompact: StoryObj = screen(ENG, {
  state: (s) => withChatPrefs(passedOn(s), { channelStyle: "compact" }),
  play: async () => void (await onPage(".fwd")),
});

const gone = (body: string, id: string, by: string, minutes: number, extra: Partial<Message> = {}) => {
  const { forwarded: f } = forwarded({ type: "person", id: null }, "", "", minutes + 60);
  return said(id, { type: "person", id: by }, body, minutes, {
    ...extra,
    meta: { forwarded: { ...f, deleted: true } },
  });
};
const originalDeleted = edited((s) => {
  s.approvals = [];
  s.messages = [
    gone("", "m-g1", "u-joao", 40),
    gone("Can you check the totals in this one?", "m-g2", "u-joao", 39),
    said("m-g3", { type: "agent", id: ATLAS_ID }, "The message you forwarded is gone. Paste the totals here?", 38),
    gone("", "m-g4", "u-walter", 20),
    gone("This is the one I meant, for whoever closes the month.", "m-g5", "u-walter", 19, {
      editedAt: new Date(NOW.getTime() - 60_000).toISOString(),
    }),
  ];
});

/** Forwarded, then deleted where they were written: only that is left, under the words that came with them. */
export const OriginalDeleted: StoryObj = {
  ...screen(ENG, { state: originalDeleted, play: async () => void (await onPage(".fwd .msg-quote--gone")) }),
  tags: ["narrow", "long-text"],
};

export const OriginalDeletedCompact: StoryObj = screen(ENG, {
  state: (s) => withChatPrefs(originalDeleted(s), { channelStyle: "compact" }),
  play: async () => void (await onPage(".fwd .msg-quote--gone")),
});

async function openForward() {
  const row = await onPage('article[data-message-id="m-1"]');
  await userEvent.hover(row);
  // A touch screen has no bar to hover: its buttons are there, unseen.
  const more = await within(row).findByRole("button", { name: "More message actions" }, { timeout: 5000 });
  await userEvent.click(more, { pointerEventsCheck: 0 });
  await press("Forward", "menuitem");
  return within(await dialogOpen("Forward message"));
}

/** Forward message: two conversations picked and a comment written. */
export const ForwardMessage: StoryObj = {
  ...screen(ENG, {
    play: async () => {
      const dialog = await openForward();
      await userEvent.click(await dialog.findByRole("checkbox", { name: /^general/ }, { timeout: 5000 }));
      await userEvent.click(await dialog.findByRole("checkbox", { name: /^Ada/ }, { timeout: 5000 }));
      await userEvent.type(dialog.getByRole("textbox", { name: "Write a comment" }), "Can you look at this today?");
    },
  }),
  tags: ["narrow"],
};

/** Ten picked, the most at once: the others step back and a line says why. */
export const ForwardToTheMost: StoryObj = screen(ENG, {
  state: edited((s) => {
    for (let i = 0; i < 11; i++) {
      const id = `c-more-${i}`;
      s.channels.push({
        id,
        name: ["design", "sales", "support", "launch", "finance", "people", "legal", "ideas", "mobile", "web", "ops"][
          i
        ] as string,
        topic: "",
        visibility: "public",
        isMember: true,
        createdAt: NOW.toISOString(),
      });
    }
  }),
  play: async () => {
    const dialog = await openForward();
    const boxes = await dialog.findAllByRole("checkbox", {}, { timeout: 5000 });
    for (const box of boxes.slice(0, 10)) await userEvent.click(box);
  },
});
