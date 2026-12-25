import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { fakeAgentEmailOf } from "../../test/fake-api";
import { ADA_ID, ENG_ID, ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";
import { edited } from "../shell/shell";

const meta = {
  title: "Web/Chat/Profile cards",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: ["components/ProfileCard.tsx", "components/RemoveMember.tsx", "components/ReachLines.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const ENG = `/org/${ORG_ID}/c/${ENG_ID}`;
const page = () => within(document.body);

const openCard = async (name: string) => {
  await press(`Profile of ${name}`);
  return within(await dialogOpen("Profile"));
};

/** A person's card, from their name on a message: their roles, a message box. */
export const PersonCard: StoryObj = screen(ENG, {
  play: async () => {
    await openCard("João");
  },
});

/** An agent's card: whom it answers, who owns it, a message box. */
export const AgentCard: StoryObj = screen(ENG, {
  play: async () => {
    await openCard("Ada");
  },
});

/** An agent with an email address: under its name, with a button that copies it. */
export const AgentCardEmail: StoryObj = screen(ENG, {
  prepare: (api) => void fakeAgentEmailOf.get(api)?.on("@northwind-industries-ltd.agents.example.com"),
  play: async () => {
    await openCard("Ada");
  },
});

/** The ⋯ on a person's card: message them, mention them, remove them from the workspace. */
export const PersonCardMenu: StoryObj = screen(ENG, {
  play: async () => {
    const card = await openCard("João");
    await userEvent.click(await card.findByRole("button", { name: "More" }, { timeout: 5000 }));
    await page().findByRole("menuitem", { name: "Remove from workspace" }, { timeout: 5000 });
  },
});

/** Remove from workspace, from the card's ⋯: what goes with the person, said before they go. */
export const RemoveFromWorkspace: StoryObj = screen(ENG, {
  play: async () => {
    const card = await openCard("João");
    await userEvent.click(await card.findByRole("button", { name: "More" }, { timeout: 5000 }));
    await userEvent.click(await page().findByRole("menuitem", { name: "Remove from workspace" }, { timeout: 5000 }));
    await dialogOpen("Remove João from Acme?");
  },
});

/** Ada is João's, answers only him and thinks with his Claude plan. */
const adaOnJoaosPlan = edited((s) => {
  const ada = s.agents.find((a) => a.id === ADA_ID);
  if (!ada) return;
  ada.ownerUserId = "u-joao";
  ada.audience = { mode: "owner", userIds: [] };
  ada.brain = { kind: "claude_code", model: "Sonnet 4.5", account: "Claude Max" };
});

/** Opening an agent to everyone from its card, when it thinks with its owner's plan: it asks first. */
export const OpenToEveryoneOnOthersPlan: StoryObj = screen(ENG, {
  state: adaOnJoaosPlan,
  play: async () => {
    const card = await openCard("Ada");
    await userEvent.click(await card.findByRole("button", { name: "Edit" }, { timeout: 5000 }));
    const choice = within(await dialogOpen("Who can talk to Ada"));
    await userEvent.click(await choice.findByRole("radio", { name: /^Everyone in the workspace/ }, { timeout: 5000 }));
    await userEvent.click(await choice.findByRole("button", { name: "Save" }, { timeout: 5000 }));
    await dialogOpen("Use João's plan?");
  },
});

/** "Edit" beside "Who can talk" on an agent's card: its choice beside the card, never past the screen's edge. */
export const WhoCanTalkEditor: StoryObj = screen(ENG, {
  play: async () => {
    const card = await openCard("Ada");
    await userEvent.click(await card.findByRole("button", { name: "Edit" }, { timeout: 5000 }));
    await dialogOpen("Who can talk to Ada");
  },
});

/** The + beside a person's roles on their card: the roles to give, beside it, never past the screen's edge. */
export const RolesPickerOnCard: StoryObj = screen(ENG, {
  play: async () => {
    const card = await openCard("João");
    await userEvent.click(await card.findByRole("button", { name: "João's roles" }, { timeout: 5000 }));
    await page().findByRole("menu", {}, { timeout: 5000 });
  },
});
