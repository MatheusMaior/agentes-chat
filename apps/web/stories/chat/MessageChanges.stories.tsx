import { type ApiClient, ApiError } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { withChatPrefs } from "../../test/fake-api";
import { openThreads, withMessageChanges } from "../../test/fakes/message-changes";
import { ENG_ID, ORG_ID, screen, storyI18n } from "../app";
import { dialogOpen, onPage, rightClick } from "../plays";
import { listStill } from "./still";

const meta = {
  title: "Web/Chat/Message changes",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: ["chat/MessageHistoryDialog.tsx", "components/MessageMore.tsx", "pages/ChannelPage.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const ENG = `/org/${ORG_ID}/c/${ENG_ID}`;
const page = () => within(document.body);
const words = (id: string) => onPage(`article[data-message-id="${id}"] .ac-msg__text`);

const changed = { state: withMessageChanges, prepare: (api: ApiClient) => openThreads(api) };

/** Opens a message's menu: a right click, or on a touch screen a phone's long press. A list still moving closes it. */
const openMenuOf = async (id: string) => {
  const row = await words(id);
  await listStill();
  if (matchMedia("(pointer: coarse)").matches) {
    const { left, top, width, height } = row.getBoundingClientRect();
    const at = { clientX: left + width / 2, clientY: top + height / 2 };
    row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, pointerType: "touch", ...at }));
  }
  await rightClick(row);
};

type Context = { loaded: Record<string, unknown> };
const choose = async (context: Context, id: string, key: "contextMenu.edit" | "contextMenu.delete") => {
  await openMenuOf(id);
  const item = await page().findByRole("menuitem", { name: storyI18n(context).t(key) }, { timeout: 5000 });
  await userEvent.click(item);
};
const history = (id: string) => async (context: Context) => {
  await userEvent.click(await onPage(`article[data-message-id="${id}"] .ac-msg__edited`));
  await dialogOpen(storyI18n(context).t("channel.editHistory"));
};

/** Edited messages say so beside their time, and a deleted one keeps its place while its thread goes on. */
export const EditedAndDeleted: StoryObj = screen(ENG, { ...changed });
EditedAndDeleted.tags = ["long-text"];

export const Comfortable: StoryObj = screen(ENG, {
  state: (s) => {
    withChatPrefs(s, { channelStyle: "comfortable" });
    return withMessageChanges(s);
  },
  prepare: changed.prepare,
});

export const Compact: StoryObj = screen(ENG, {
  state: (s) => {
    withChatPrefs(s, { channelStyle: "compact" });
    return withMessageChanges(s);
  },
  prepare: changed.prepare,
});

/** The menu of a message I sent. */
export const Menu: StoryObj = screen(ENG, {
  ...changed,
  play: async (context) => {
    await openMenuOf("mine");
    await page().findByRole("menuitem", { name: storyI18n(context).t("contextMenu.delete") }, { timeout: 5000 });
  },
});

/** For an administrator, the menu of a message an agent sent to the channel. */
export const MenuOfAnAgents: StoryObj = screen(ENG, {
  ...changed,
  play: async (context) => {
    await openMenuOf("agent");
    await page().findByRole("menuitem", { name: storyI18n(context).t("contextMenu.delete") }, { timeout: 5000 });
  },
});

/** Its words in the message field, to be changed. */
export const Editing: StoryObj = screen(ENG, {
  ...changed,
  play: async (context) => {
    await choose(context, "many", "contextMenu.edit");
    await page().findByText(storyI18n(context).t("channel.editing"), {}, { timeout: 5000 });
  },
});
Editing.tags = ["long-text"];

/** Just deleted: a toast that takes it back. */
export const Deleted: StoryObj = screen(ENG, {
  ...changed,
  play: async (context) => {
    await choose(context, "mine", "contextMenu.delete");
    await page().findByRole("button", { name: storyI18n(context).t("channelCategories.undo") }, { timeout: 5000 });
  },
});

/** Something on it isn't settled: it comes back, and a toast says why. */
export const StillOpen: StoryObj = screen(ENG, {
  ...changed,
  prepare: async (api) => {
    await changed.prepare(api);
    api.chat.deleteMessage = async () => {
      throw new ApiError(409, "message.waiting", "This message still waits for someone: settle it first");
    };
  },
  play: async (context) => {
    await choose(context, "agent", "contextMenu.delete");
    await page().findByText(storyI18n(context).t("errors.said.messageWaiting"), {}, { timeout: 5000 });
  },
});

export const HistoryOfOneEdit: StoryObj = screen(ENG, { ...changed, play: history("theirs") });
export const HistoryOfMany: StoryObj = screen(ENG, { ...changed, play: history("many") });
HistoryOfMany.tags = ["long-text"];
/** A very long message with one word changed: what changed first, the rest behind "See more". */
export const HistoryOfALongOne: StoryObj = screen(ENG, { ...changed, play: history("long") });
