import type { Meta, StoryObj } from "@storybook/react-vite";
import { LODI_ID, withRightHand } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";

const meta = {
  title: "Web/Agents/Right hand dialogs",
  parameters: {
    covers: { route: "/org/$orgId/agents/$agentId/", files: ["components/RightHandSettings.tsx"] },
  },
} satisfies Meta;
export default meta;

const LODI = `/org/${ORG_ID}/agents/${LODI_ID}`;

/** How it works: whose permissions it acts with, and what only it does. */
export const HowItWorks: StoryObj = screen(LODI, {
  state: (s) => withRightHand(s),
  play: async () => {
    await press(/^How it works/);
    await dialogOpen("How it works");
  },
});

/** Its look, from its face beside its name: color, eyes, accessory. */
export const ChangeLook: StoryObj = screen(LODI, {
  state: (s) => withRightHand(s),
  play: async () => {
    await press(/^Change .*look/);
    await dialogOpen("Change look");
  },
});
