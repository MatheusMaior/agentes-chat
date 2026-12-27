import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { type FakeState, seedDm, withChatPrefs } from "../../test/fake-api";
import { CARD, ORIGINAL, withOriginalCards } from "../../test/fakes/original-cards";
import { ENG_ID, ORG_ID, screen, storyI18n } from "../app";
import { onPage } from "../plays";

const meta = {
  title: "Web/Chat/Quotes",
  parameters: {
    covers: { route: "/org/$orgId/c/$channelId", files: ["chat/OriginalCard.tsx"] },
  },
} satisfies Meta;
export default meta;

const ENG = `/org/${ORG_ID}/c/${ENG_ID}`;
const shown = async () => void (await onPage(".fwd"));
const look = (channelStyle: "comfortable" | "compact") => (s: FakeState) =>
  withChatPrefs(withOriginalCards(s), { channelStyle });

/** Replies and quoted passages: of an agent, a file, a voice message, somebody who left, an outside post, a deleted one. */
export const RepliesAndPassages: StoryObj = {
  ...screen(ENG, { state: withOriginalCards, play: shown }),
  tags: ["narrow", "long-text"],
};

export const Comfortable: StoryObj = screen(ENG, { state: look("comfortable"), play: shown });
export const Compact: StoryObj = screen(ENG, { state: look("compact"), play: shown });

/** My bubbles in the darkest tone: the card is a plate of their words. */
export const SolidBubbles: StoryObj = screen(ENG, {
  state: (s) => withChatPrefs(withOriginalCards(s), { channelStyle: "bubbles", channelTone: "ink" }),
  play: shown,
});

/** Both sides of a direct message. */
export const DirectMessage: StoryObj = screen(`/org/${ORG_ID}/dm/person/u-joao`, {
  state: (s) => {
    withOriginalCards(s);
    const channelId = seedDm(s, { type: "person", id: "u-joao" });
    s.messages = s.messages.filter((m) => m.author.type === "person").map((m) => ({ ...m, channelId }));
    return s;
  },
  play: shown,
});

/** In a thread's narrow panel, answering one of its messages: it stands on one line over the field. */
export const Answering: StoryObj = {
  ...screen(`${ENG}?thread=${ORIGINAL}`, {
    state: (s) => {
      withOriginalCards(s);
      s.messages = s.messages.map((m) => (m.id === ORIGINAL ? m : { ...m, threadId: ORIGINAL }));
      return s;
    },
    play: async (context) => {
      const row = await onPage(`.thread-panel article[data-message-id="${CARD.quotes}"]`);
      const reply = await within(row).findByRole("button", { name: storyI18n(context).t("channel.reply") });
      await userEvent.click(reply, { pointerEventsCheck: 0 });
      await onPage(".composer-quote");
    },
  }),
  tags: ["narrow", "long-text"],
};
