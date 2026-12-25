import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ORG_ID, screen } from "../app";
import { newcomer, settingUp, usageNoted, withoutAi } from "./setup";

const meta = {
  title: "Web/Onboarding/Workspace onboarding",
  parameters: {
    covers: {
      route: "/onboarding",
      files: [
        "pages/OnboardingPage.tsx",
        "pages/onboarding/AreaStep.tsx",
        "pages/onboarding/AgentStep.tsx",
        "pages/onboarding/AiStep.tsx",
        "pages/onboarding/AskStep.tsx",
        "pages/onboarding/CelebrateStep.tsx",
        "pages/onboarding/Shell.tsx",
        "pages/onboarding/UsageNote.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const page = () => within(document.body);
const heading = async (name: string | RegExp) =>
  expect(await page().findByRole("heading", { name }, { timeout: 5000 })).toBeVisible();
const click = async (name: string | RegExp) =>
  userEvent.click((await page().findAllByRole("button", { name }, { timeout: 5000 }))[0] as HTMLElement);

/** Step 1: who the workspace is for. */
export const WhoIsItFor: StoryObj = screen("/onboarding", { state: () => newcomer() });
export const WhoIsItForOnCloud: StoryObj = screen("/onboarding", { state: () => newcomer(true) });
/** Product analytics, on from the start, and the question where the law asks first. */
export const UsageDataOn: StoryObj = screen("/onboarding", { state: () => usageNoted(false) });
export const UsageDataAsked: StoryObj = screen("/onboarding", { state: () => usageNoted(true) });

/** "For my team": its name, a logo and the time zone. */
export const NameYourWorkspace: StoryObj = screen("/onboarding", {
  state: () => newcomer(),
  play: async () => {
    // "For my team" is the one picked at first.
    await click("Continue");
    await heading("What's your workspace called?");
  },
});

/** Step 2: the work its first agent does. */
export const FirstAgentsWork: StoryObj = screen("/onboarding", { state: () => settingUp() });
export const FirstAgentsWorkPersonal: StoryObj = screen("/onboarding", { state: () => settingUp({ personal: true }) });
export const FirstAgentsWorkLongName: StoryObj = {
  ...screen("/onboarding", {
    state: () => settingUp({ name: "Cooperative of Agricultural Producers of the Upper River Valley and Districts" }),
  }),
  tags: ["long-text"],
};

export const StartFromWhatYouUseDialog: StoryObj = screen("/onboarding", {
  state: () => settingUp(),
  play: async () => {
    await click(/^Ask your AI/);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Another work than the listed ones: its agent is made on Continue. */
export const OtherWork: StoryObj = screen("/onboarding", {
  state: () => settingUp(),
  play: async () => {
    await click(/^Other/);
    await heading(/./);
  },
});

/** Step 3: meeting the agent and the apps it works in. */
export const MeetTheAgent: StoryObj = screen("/onboarding", { state: () => settingUp({ area: "support" }) });
export const MeetTheAgentFinance: StoryObj = screen("/onboarding", { state: () => settingUp({ area: "finance" }) });
export const MeetTheAgentPersonal: StoryObj = screen("/onboarding", {
  state: () => settingUp({ area: "life", personal: true }),
});

export const SearchAppsDialog: StoryObj = screen("/onboarding", {
  state: () => settingUp({ area: "support" }),
  play: async () => {
    await click(/^Search apps/);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Step 4: the AI the person already pays for. */
export const BringYourAi: StoryObj = screen("/onboarding", {
  state: () => withoutAi(settingUp({ area: "support", step: "agents" })),
});
export const BringYourAiAskedToLeave: StoryObj = screen("/onboarding", {
  state: () => withoutAi(settingUp({ area: "support", step: "agents" })),
  play: async () => {
    await click("Not now");
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** The last step: the team's photo and the first delivery on its way. */
export const TeamPhoto: StoryObj = screen("/onboarding", {
  state: () => withoutAi(settingUp({ area: "support", step: "ai" })),
});

/** Back from the workspace's plan page (`/org/<id>/onboarding`): the onboarding again, where it was left. */
export const BackFromThePlanPage: StoryObj = {
  ...screen(`/org/${ORG_ID}/onboarding`, { state: () => settingUp({ cloud: true }) }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/onboarding" } },
};

/** The same address for a workspace set up meanwhile: it opens as it is. */
export const BackWhenAlreadySetUp: StoryObj = screen(`/org/${ORG_ID}/onboarding`);
