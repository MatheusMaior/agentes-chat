import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import {
  apiBudgets,
  manyUsageRows,
  usageAtTheLimit,
  usageByDepartment,
  usageFirstDay,
  usageNone,
  usageRunsOut,
} from "../../test/fakes/usage-overview";
import { ORG_ID } from "../app";
import { dialogOpen, onPage } from "../plays";
import { asMember, settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Usage",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: [
        "components/usage/UsageOverview.tsx",
        "components/usage/CutList.tsx",
        "components/usage/AccountRows.tsx",
        "components/usage/UsageShare.tsx",
        "components/usage/SendPicture.tsx",
        "components/usage/UsageRecap.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const URL_OF = `/org/${ORG_ID}/settings/usage?tab=usage`;

/** Settings › Usage, as the workspace's owner sees it. */
export const Usage: StoryObj = { ...settingsScreen(URL_OF), tags: ["long-text"] };

/** The same section for a member with no extra permissions. */
export const Member: StoryObj = settingsScreen(URL_OF, { state: asMember });

/** The ways to look, by place: agents, departments where there are any, models, accounts. Found by where they are: long-text stories play in German too. */
const lookBy = async (at: 1 | 2 | 3) => {
  await onPage(".uso-cuts");
  await userEvent.click(await onPage(`.uso-by [role="radio"]:nth-of-type(${at})`));
};

/** Eleven agents: the biggest ones with a tone each in the days' chart, the others folded in one gray part. */
export const Summaries: StoryObj = {
  ...settingsScreen(URL_OF, { state: manyUsageRows }),
  tags: ["long-text", "mid-width"],
};

/** The same period by department, for a workspace that has them: each in its own colour, the agents in none last. */
export const ByDepartment: StoryObj = {
  ...settingsScreen(URL_OF, { state: usageByDepartment, play: () => lookBy(2) }),
  tags: ["long-text", "mid-width"],
};

/** The same period by model: tones of one ink, never a colour an agent has. */
export const ByModel: StoryObj = {
  ...settingsScreen(URL_OF, { state: manyUsageRows, play: () => lookBy(2) }),
  tags: ["long-text"],
};

/** By account, each row with its tightest limit now: red at it, and one whose maker doesn't tell. */
export const ByAccount: StoryObj = {
  ...settingsScreen(URL_OF, { state: usageAtTheLimit, play: () => lookBy(3) }),
  tags: ["long-text", "mid-width"],
};

/** One agent pressed: the page is its own, in its colour. */
export const OneAgent: StoryObj = {
  ...settingsScreen(URL_OF, {
    state: manyUsageRows,
    play: async () => {
      await userEvent.click(await onPage(".uso-cuts > li:nth-child(3) > .uso-cut"));
      await onPage('.uso-cut[aria-pressed="true"]');
    },
  }),
  tags: ["long-text"],
};

/** The full list opened from under the short one. */
const everyRow = (at: 1 | 2 | 3, state = manyUsageRows): StoryObj => ({
  ...settingsScreen(URL_OF, {
    state,
    play: async () => {
      if (at > 1) await lookBy(at);
      await userEvent.click(await onPage(".uso-list > .ac-link"));
      await dialogOpen();
    },
  }),
  tags: ["long-text", "mid-width"],
});
export const AllAgents = everyRow(1);
export const AllModels = everyRow(2);
/** Every account with each of its limits, and the ones the period didn't use under their own heading. */
export const AllAccounts = everyRow(3, usageAtTheLimit);

/** The answer's account at its limit until it renews. */
export const AtTheLimit: StoryObj = {
  ...settingsScreen(URL_OF, { state: usageAtTheLimit }),
  tags: ["long-text"],
};

/** The account picker open: every account, then each one with its logo, its plan and what tells two apart. */
export const PickAccount: StoryObj = settingsScreen(URL_OF, {
  state: usageAtTheLimit,
  play: async () => {
    const [select] = await within(document.body).findAllByRole("combobox", { name: "Account" }, { timeout: 5000 });
    await userEvent.click(select as HTMLElement);
    await within(document.body).findByRole("listbox", {}, { timeout: 5000 });
  },
});

/** The answer's account opened from its See details: its limits now, its week at the limit drawn and its own use. */
export const AccountAtTheLimit: StoryObj = {
  ...settingsScreen(URL_OF, {
    state: usageAtTheLimit,
    play: async () => {
      await userEvent.click(await onPage(".uso-status .ac-acts > button:last-child"));
      await onPage(".uso-burn");
    },
  }),
  tags: ["long-text"],
};

/** The first day anyone used it: one column, and what each of its squares is worth. */
export const FirstDay: StoryObj = { ...settingsScreen(URL_OF, { state: usageFirstDay }), tags: ["long-text"] };

/** A period nobody used: the accounts' limits now, and no picture to share. */
export const NoUse: StoryObj = { ...settingsScreen(URL_OF, { state: usageNone }), tags: ["long-text"] };

/** In the toolbar, or on a phone beside the number: the last button opens the pictures; the one before it, the story. */
const SHARE = ":is(.ac-toolbar__actions, .uso-say__head > .ac-acts) > button:last-of-type";

/** The pictures, opened. Without motion they open finished. */
const told = (then?: () => Promise<unknown>): StoryObj => ({
  ...settingsScreen(URL_OF, {
    state: manyUsageRows,
    play: async () => {
      await userEvent.click(await onPage(SHARE));
      await dialogOpen();
      await then?.();
    },
  }),
  tags: ["long-text", "mid-width"],
});

/** The month's city at night, what it tells of the workspace, and the three ways out. */
export const Share = told();

/** Where the picture goes: the person's conversations, the latest first. */
export const SharedInAConversation = told(async () => {
  await userEvent.click(await onPage(".uso-share__acts > button:last-child"));
  await onPage(".uso-share__lead");
});

/** The month told as a story: its first picture. */
export const Recap: StoryObj = {
  ...settingsScreen(URL_OF, {
    state: manyUsageRows,
    play: async () => {
      const [recap] = await within(document.body).findAllByRole("button", { name: "Recap" }, { timeout: 5000 });
      await userEvent.click(recap as HTMLElement);
      await dialogOpen();
      await onPage(".uso-recap canvas");
    },
  }),
};

/** A climb after quiet days that, at this pace, reaches the limit before it renews. */
export const RunsOut: StoryObj = settingsScreen(URL_OF, { state: usageRunsOut });

/** The workspace's API card: one agent past its budget, one near it, two well under, each bar in its agent's colour. */
export const ApiBudgets: StoryObj = settingsScreen(URL_OF, {
  state: apiBudgets,
  play: async () => {
    (await onPage('[aria-labelledby="sec-usage-api"]')).scrollIntoView({ block: "center" });
  },
});
