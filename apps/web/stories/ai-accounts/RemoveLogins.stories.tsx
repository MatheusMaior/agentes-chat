import type { Meta, StoryObj } from "@storybook/react-vite";
import { ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";
import { account, thinking, WORK, withAccounts } from "./shared";

const meta = {
  title: "Web/AI accounts/Remove logins",
  parameters: {
    covers: { route: "/org/$orgId/settings/$section", files: ["components/PlanUsage.tsx"] },
  },
} satisfies Meta;
export default meta;

/** One Grok login per agent, as connecting the same account for every agent leaves them. */
const grok = (id: string, label: string) =>
  account(id, { kind: "grok", label, email: "walter@example.com", plan: null, usedBy: [label] });

/** Disconnect all Grok logins: one confirmation takes every one of the viewer's, on every computer. */
export const RemoveAllGrok: StoryObj = screen(`/org/${ORG_ID}/settings/usage?tab=accounts`, {
  state: thinking,
  prepare: withAccounts([WORK, grok("grok-ada", "Ada"), grok("grok-atlas", "Atlas"), grok("grok-lodi", "Lodi")]),
  play: async () => {
    await press("Disconnect all Grok logins");
    await dialogOpen("Disconnect all 3 Grok logins?");
  },
});
