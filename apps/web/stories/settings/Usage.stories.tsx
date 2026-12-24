import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { apiBudgets, manyUsageRows, usageAtTheLimit, usageRunsOut } from "../../test/fakes/usage-overview";
import { ORG_ID } from "../app";
import { dialogOpen, onPage } from "../plays";
import { asMember, settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Usage",
  parameters: { covers: { route: "/org/$orgId/settings/$section", files: ["components/usage/UsageOverview.tsx"] } },
} satisfies Meta;
export default meta;

/** Settings › Usage, as the workspace's owner sees it. */
export const Usage: StoryObj = { ...settingsScreen(`/org/${ORG_ID}/settings/usage?tab=usage`), tags: ["long-text"] };

/** The same section for a member with no extra permissions. */
export const Member: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/usage?tab=usage`, { state: asMember });

/** The two summaries, or the full list opened from one of them. */
const breakdown = (open?: "model" | "agent"): StoryObj => ({
  ...settingsScreen(`/org/${ORG_ID}/settings/usage?tab=usage`, {
    state: manyUsageRows,
    play: async () => {
      const card = await onPage(`[aria-labelledby="uso-by-${open ?? "model"}"]`);
      card.scrollIntoView({ block: "center" });
      if (open) {
        await userEvent.click(within(card).getByRole("button"));
        await dialogOpen();
      }
    },
  }),
  tags: ["long-text", "mid-width"],
});

export const Summaries = breakdown();
export const AllModels = breakdown("model");
export const AllAgents = breakdown("agent");

/** The answer's account at its limit until it renews, and every kind of account the list by account can have. */
export const AtTheLimit: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/usage?tab=usage`, { state: usageAtTheLimit }),
  tags: ["long-text"],
};

/**
 * Every account's list, by its share of the period: the tone it has in the chart, where each stands now (amber near a
 * limit, red at it), and the accounts the period didn't use under their own heading.
 */
export const ByAccount: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/usage?tab=usage`, {
    state: usageAtTheLimit,
    play: async () => {
      (await onPage('[aria-labelledby="uso-by-account"]')).scrollIntoView({ block: "center" });
    },
  }),
  tags: ["long-text", "mid-width"],
};

/** The account picker open: every account, then each one with its logo, its plan and what tells two apart. */
export const PickAccount: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/usage?tab=usage`, {
  state: usageAtTheLimit,
  play: async () => {
    const [select] = await within(document.body).findAllByRole("combobox", { name: "Account" }, { timeout: 5000 });
    await userEvent.click(select as HTMLElement);
    await within(document.body).findByRole("listbox", {}, { timeout: 5000 });
  },
});

/**
 * The answer's account opened from its See details: its week at the limit drawn, its limits now and its own use. The
 * button and the account's chart are found by where they are, not by their words: the long-text stories play in German
 * too.
 */
export const AccountAtTheLimit: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/usage?tab=usage`, {
    state: usageAtTheLimit,
    play: async () => {
      await userEvent.click(await onPage(".uso-top .uso-act > button:last-child"));
      await onPage(".uso-top .uso-burn");
    },
  }),
  tags: ["long-text"],
};

/** A climb after quiet days that, at this pace, reaches the limit before it renews. */
export const RunsOut: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/usage?tab=usage`, { state: usageRunsOut });

/** The workspace's API card: one agent past its budget, one near it, two well under, each bar in its agent's colour. */
export const ApiBudgets: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/usage?tab=usage`, {
  state: apiBudgets,
  play: async () => {
    (await onPage('[aria-labelledby="sec-usage-api"]')).scrollIntoView({ block: "center" });
  },
});
