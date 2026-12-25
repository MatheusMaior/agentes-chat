import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";

const meta = {
  title: "Web/People/Invite dialog",
  parameters: { covers: { route: "/org/$orgId/settings/$section", files: ["components/invite/InviteDialog.tsx"] } },
} satisfies Meta;
export default meta;

const open = async () => {
  await press("Invite people");
  return dialogOpen("Invite to Acme");
};
const more = async () => userEvent.click(await within(document.body).findByText("Channels, agents and more"));

/** Members › Invite people, opened by its owner: who and their role. */
export const Open: StoryObj = screen(`/org/${ORG_ID}/settings/members`, {
  play: async () => {
    await open();
  },
});

/** The rest, one press away: channels, agents and the email's note. */
export const MoreOpen: StoryObj = screen(`/org/${ORG_ID}/settings/members`, {
  play: async () => {
    await open();
    await more();
    await expect(await within(document.body).findByRole("textbox", { name: "Note in the email" })).toBeVisible();
  },
});

/** By link: its address and the role, with the channels, the agents and its limits behind the same press. */
export const LinkMoreOpen: StoryObj = screen(`/org/${ORG_ID}/settings/members`, {
  play: async () => {
    await open();
    await press("Link", "radio");
    await more();
  },
});
