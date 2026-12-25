import type { Meta, StoryObj } from "@storybook/react-vite";
import { type FakeState, LODI_ID, meWithRole } from "../../test/fake-api";
import { ADA_ID, GENERAL_ID, ORG_ID, screen } from "../app";
import { lodiOffers, OPEN_PAGE_WHY } from "./open-page";

const meta = {
  title: "Web/Chat/Open page offer",
  parameters: { covers: { route: "/org/$orgId/dm/agent/$agentId" } },
} satisfies Meta;
export default meta;

const DM = `/org/${ORG_ID}/dm/agent/${LODI_ID}`;
const offer = (params: Record<string, string>, meta?: Record<string, unknown>) => (s: FakeState) =>
  lodiOffers(s, params, meta);

/** Lodi's offer in its turn: the step the person takes there, then the button that names the screen. */
export const WithReason: StoryObj = {
  ...screen(DM, { state: offer({ page: "vault", why: OPEN_PAGE_WHY.vault }) }),
  tags: ["long-text"],
};

/** No reason given: it still reads as Lodi's offer. */
export const NoReason: StoryObj = screen(DM, { state: offer({ page: "vault" }) });

/** A member who may not change roles: who can open it, in the place of the button. */
export const NotAllowed: StoryObj = screen(DM, {
  state: (s) => {
    lodiOffers(s, { page: "roles", why: OPEN_PAGE_WHY.roles });
    meWithRole(s, []);
    return s;
  },
});

/** A reason near the longest the tool takes, wrapping in the card. */
export const LongReason: StoryObj = {
  ...screen(DM, { state: offer({ page: "connectors", why: OPEN_PAGE_WHY.long }) }),
  tags: ["long-text"],
};

/** An agent's page as where it goes: the button names the agent. */
export const AgentPage: StoryObj = {
  ...screen(DM, { state: offer({ page: "agent", agentId: ADA_ID, why: OPEN_PAGE_WHY.agent }) }),
  tags: ["long-text"],
};

/** A channel as where it goes. */
export const Channel: StoryObj = screen(DM, {
  state: offer({ page: "channel", channelId: GENERAL_ID, why: OPEN_PAGE_WHY.channel }),
});

/** Lodi's note on messages nobody answered: its words lead the card, which opens the agent's page. */
export const NoAnswerNote: StoryObj = screen(DM, {
  state: offer(
    { page: "agent", agentId: ADA_ID },
    { bodyCode: "no_reply_budget", bodyParams: { agent: "Ada", channel: "general" } },
  ),
});
