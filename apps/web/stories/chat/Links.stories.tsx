import type { Meta, StoryObj } from "@storybook/react-vite";
import { type FakeState, seedDm, withChatPrefs } from "../../test/fake-api";
import { ATLAS_ID, ORG_ID, screen } from "../app";
import { said } from "./said";

const meta = {
  title: "Web/Chat/Links",
  parameters: {
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: ["chat/LinkPill.tsx", "components/browser/SiteIcon.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const DM = `/org/${ORG_ID}/dm/agent/${ATLAS_ID}`;

/**
 * Atlas answers with two sites nobody named (their globe), a known service's address and a link with its own words;
 * mine answers with the same kinds and a channel, in my bubble's colors.
 */
const withLinks = (s: FakeState) => {
  const dm = seedDm(
    s,
    { type: "agent", id: ATLAS_ID },
    {
      ago: 30,
      body: [
        "Two fares that fit the dates:",
        "",
        "- Madrid on Air China, R$3,241 round trip, on Trip.com: https://br.trip.com/flights/showfarefirst?dcity=sao&acity=mad",
        "- Orlando on Copa Airlines, R$2,923 round trip, as a package at CVC: https://www.cvc.com.br/pacotes/ORL",
        "",
        "The booking script is in https://github.com/acme/trips/pull/42, and the [fare rules](https://example.com/rules) say a change costs R$400.",
      ].join("\n"),
    },
  );
  s.messages.push(
    said(
      "links-mine",
      { type: "person", id: s.me?.user.id ?? "" },
      "Going with Orlando: https://www.cvc.com.br/pacotes/ORL. I left a note on https://github.com/acme/trips/pull/42, read the [fare rules](https://example.com/rules) and told #general.",
      10,
      {},
      dm,
    ),
  );
  return s;
};

/** Bubbles, mine in the conversation's light color (the default): every address reads as a link, in mine too. */
export const InBubbles: StoryObj = screen(DM, { state: withLinks });

/** Mine in ink, solid: every pill takes the bubble's words. */
export const InNeutralBubbles: StoryObj = screen(DM, {
  state: (s) => withChatPrefs(withLinks(s), { dmTone: "ink" }),
});

/** Mine in the conversation's color, solid. */
export const InStrongBubbles: StoryObj = screen(DM, {
  state: (s) => withChatPrefs(withLinks(s), { dmTone: "strong" }),
});

/** Comfortable rows, no bubbles: an address keeps its plate. */
export const InRows: StoryObj = screen(DM, {
  state: (s) => withChatPrefs(withLinks(s), { dmStyle: "comfortable" }),
});
