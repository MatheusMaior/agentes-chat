import type { AgentProposalCard, Message, TeamProposalCard, WorkspaceActionCard } from "@agenteschat/client";
import type { TeamWeekCard } from "@agenteschat/client/lib/team-week";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { type FakeState, LODI_ID, seedDm, withRightHand } from "../../test/fake-api";
import { ADA_ID, ENG_ID, GENERAL_ID, NOW, ORG_ID, screen, storyI18n } from "../app";
import { dialogOpen, press } from "../plays";
import {
  bundle,
  heygenOn,
  installedStudio,
  installedVideo,
  largerStudio,
  longNames,
  packageStory,
  studioApps,
  studioVideo,
} from "./agent-package";
import { dailySummary } from "./daily-summary";

const meta = {
  title: "Web/Chat/Lodi cards",
  parameters: {
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: [
        "components/TeamPlan.tsx",
        "components/TeamWeekCard.tsx",
        "components/ActionCard.tsx",
        "components/RightHandCards.tsx",
        "components/AgentPackageCard.tsx",
        "components/PackageReview.tsx",
        "components/plugins/PluginFlow.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const DM = `/org/${ORG_ID}/dm/agent/${LODI_ID}`;

const routine = (name: string) => ({
  name,
  prompt: name,
  schedule: "every day at 9:00 AM",
  rule: null,
  cron: "0 9 * * *",
  timezone: "America/New_York",
  description: "Every day at 9:00 AM",
  report: "when_new" as const,
  access: "read" as const,
});

const TEAM: TeamProposalCard = {
  kind: "team_proposal",
  forUserId: "u-walter",
  params: {
    lead: "2 agents for Acme, each in its own channel.",
    agents: [
      {
        name: "Iris",
        handle: "iris",
        role: "Support",
        line: "Answers customers by chat and email.",
        instructions: "Support",
        appearance: { color: "rose", eyes: "happy", accessory: "flower" },
        channel: "support",
        routines: [routine("Daily summary")],
        firstTask: "Answer the oldest message waiting",
      },
      {
        name: "Max",
        handle: "max",
        role: "Developer",
        line: "Fixes the bugs customers report.",
        instructions: "Developer",
        appearance: null,
        channel: "eng",
        routines: [],
        firstTask: "Look at the newest bug",
      },
    ],
    newChannels: ["support"],
    skills: [{ name: "tone", title: "Tone of voice", description: "how Acme writes", body: "", agents: ["iris"] }],
    weekly: routine("The team's week"),
    approvals: "Iris's replies wait for your approval.",
    invite: ["João"],
  },
  state: "pending",
  decidedByUserId: null,
  decidedAt: null,
  expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
};

/** One new agent, as `propose_agent` posts it for the person who asked: a first task to try it on. */
const AGENT: AgentProposalCard = {
  kind: "agent_proposal",
  forUserId: "u-walter",
  params: {
    draft: {
      name: "Nora",
      handle: "nora",
      role: "Bug triage",
      instructions: "Sorts new bug reports.",
      appearance: { color: "amber", eyes: "happy", accessory: "bow" },
      channelIds: [ENG_ID, GENERAL_ID],
      access: [{ connectionId: "conn-gh", level: "read" }],
      ai: { kind: "model" },
      routine: { ...routine("Morning triage"), prompt: "Read the new issues, flag duplicates and list missing steps." },
    },
    why: "New bug reports wait unread until Walter sorts them on Fridays.",
    firstTask: "Sort this week's new issues",
  },
  state: "pending",
  agentId: null,
  decidedByUserId: null,
  decidedAt: null,
  expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
};

const WEEK: TeamWeekCard = {
  kind: "team_week",
  forUserId: "u-walter",
  from: "2026-10-07",
  to: "2026-10-14",
  timezone: "America/New_York",
  stats: { done: 46, stuck: 3, waiting: 0, spentNanoUsd: 41_000_000_000, budgetNanoUsd: 80_000_000_000 },
  worked: [{ kind: "runs", agentId: ADA_ID, channelId: GENERAL_ID, count: 38 }],
  rows: [
    {
      id: "routine:ada",
      kind: "routine",
      agentId: ADA_ID,
      channelId: "dm",
      dm: true,
      text: "Send the day's summary",
      count: 3,
      hour: 18,
    },
    {
      id: "stalled:t",
      kind: "stalled",
      issueId: "t-10",
      number: 10,
      title: "The team's skills",
      steps: [12, 13, 14],
      onNumber: 11,
      hours: 4,
      agentId: ADA_ID,
    },
  ],
  proposalIds: [],
  done: {},
  dismissedAt: null,
};

const DEPARTMENT: WorkspaceActionCard = {
  kind: "workspace_action",
  forUserId: "u-walter",
  params: {
    action: "department",
    input: { op: "create", name: "Support", leadUserId: "u-joao", color: "rose", icon: "message" },
    words: { name: "Support", variant: "create", lead: "João", color: "rose", icon: "message" },
    needs: "manage_agents",
    why: "The support agents have no department yet.",
  },
  state: "pending",
  decidedByUserId: null,
  decidedAt: null,
};

/** Lodi's DM with one card from it: the team it proposes, or the team's week. */
const lodiWith =
  (
    bodyCode: string,
    body: string,
    card: TeamProposalCard | TeamWeekCard | AgentProposalCard | WorkspaceActionCard,
    bodyParams: Record<string, string>,
  ) =>
  (s: FakeState) => {
    withRightHand(s);
    const channelId = seedDm(s, { type: "agent", id: LODI_ID }, { ago: 10, body: "Hi" });
    s.messages.push({
      id: "m-card",
      channelId,
      threadId: null,
      author: { type: "agent", id: LODI_ID },
      body,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
      meta: { ...(bodyCode ? { bodyCode, bodyParams } : {}), actionCard: structuredClone(card) },
    } as Message);
    return s;
  };

const proposal = lodiWith("team_proposal", "Proposed a team: Iris, Max.", TEAM, { names: "Iris, Max" });
const week = lodiWith("team_week", "Your team's week is ready", WEEK, { from: WEEK.from, to: WEEK.to });
const agent = lodiWith("agent_proposal", "Proposed a new agent, Nora.", AGENT, { name: "Nora" });

/** A department to create: its mark, who leads it and its color, all it sets before the tap. */
export const CreateDepartment: StoryObj = screen(DM, {
  state: lodiWith("action_workspace", "Proposed department (name: Support)", DEPARTMENT, {}),
});

/** Lodi proposes one agent: its why, the agent and its role, Create and test. What it gets stays folded. */
export const AgentProposal: StoryObj = screen(DM, { state: agent });

/** The same, unfolded: the AI it would think with, its channels, apps and routine, a line each. */
export const AgentProposalOpen: StoryObj = screen(DM, {
  state: agent,
  play: async () => {
    await press("What Nora gets");
  },
});

/** Lodi's team card: the agents, their channels and routines, Create the team. */
export const TeamProposal: StoryObj = screen(DM, { state: proposal });

/** Adjust one agent of the proposed team before it is made. */
export const AdjustAgent: StoryObj = screen(DM, {
  state: proposal,
  play: async () => {
    await press("Adjust Iris");
    await dialogOpen("Adjust Iris");
  },
});

/** The proposed team as a map: a column per channel, the people on top. */
export const TeamMap: StoryObj = screen(DM, {
  state: proposal,
  play: async () => {
    await press("See as a map");
    await dialogOpen("The team as a map");
  },
});

export const DailySummary: StoryObj = { ...screen(DM, { state: dailySummary }), tags: ["long-text"] };

/** Lodi's weekly card with two suggestions for the same agent. */
export const TeamWeek: StoryObj = screen(DM, { state: week });

/** When the weekly card comes, changed from its foot. */
export const TeamWeekSchedule: StoryObj = screen(DM, {
  state: week,
  play: async (context) => {
    const { t } = storyI18n(context);
    await press(t("teamWeek.change"));
    await dialogOpen(t("teamWeek.schedule.title"));
  },
});

export const AgentPackage: StoryObj = { ...screen(DM, packageStory(bundle)), tags: ["long-text"] };
export const PackageWithApps: StoryObj = screen(DM, packageStory(studioApps));
export const PackageAuthorize: StoryObj = screen(DM, packageStory(installedStudio));
export const PackageSignIn: StoryObj = screen(DM, {
  ...packageStory(installedStudio),
  play: async () => {
    await press("Connect · Notion");
    await dialogOpen("Connect Notion");
  },
});
/** A package that asks for HeyGen on Luma: the request before it is in, then Install on the sender's card. */
export const PackageWithPlugin: StoryObj = screen(DM, packageStory(studioVideo));
export const PackagePlugin: StoryObj = screen(DM, packageStory(installedVideo));
export const PackagePluginInstall: StoryObj = screen(DM, {
  ...packageStory(installedVideo),
  play: async () => {
    await press("Install · HeyGen · @luma");
    await dialogOpen("HeyGen on Luma");
  },
});
export const PackagePluginReady: StoryObj = screen(
  DM,
  packageStory(installedVideo, [
    heygenOn("a-luma", { status: "ready", step: null, account: "luma@example.com", version: "0.13.0", detail: {} }),
  ]),
);
export const SoloPackage: StoryObj = screen(DM, packageStory({ ...bundle, agents: bundle.agents.slice(0, 1) }));
export const LargerPackage: StoryObj = screen(DM, packageStory(largerStudio));
export const PackageLongNames: StoryObj = {
  ...screen(DM, packageStory(longNames)),
  tags: ["narrow"],
};
export const PackageReview: StoryObj = screen(DM, {
  ...packageStory(bundle),
  play: async (context) => {
    await press(storyI18n(context).t("agentPackage.review"));
    await dialogOpen(bundle.name);
  },
});
/** Cadu renamed where he stands: his @ follows him into his task's line and Luma's instructions. */
export const PackageReviewEdit: StoryObj = screen(DM, {
  ...packageStory(bundle),
  play: async (context) => {
    const { t } = storyI18n(context);
    await press(t("agentPackage.review"));
    const dialog = within(await dialogOpen(bundle.name));
    const [, cadu] = await dialog.findAllByRole("button", { name: t("agentPackage.edit") }, { timeout: 5000 });
    await userEvent.click(cadu as HTMLElement);
    const name = dialog.getByLabelText(t("agentPackage.name"));
    await userEvent.clear(name);
    await userEvent.type(name, "Beto");
    await userEvent.click(dialog.getByRole("button", { name: t("agentPackage.showText", { name: "Luma" }) }));
    await dialog.findByText(/to @beto\.$/, {}, { timeout: 5000 });
  },
});
/** Luma and the board left out: her routine goes with her, the tasks with the board, and Cadu's box can't go. */
export const PackageReviewLeftOut: StoryObj = screen(DM, {
  ...packageStory(bundle),
  play: async (context) => {
    const { t } = storyI18n(context);
    await press(t("agentPackage.review"));
    const dialog = within(await dialogOpen(bundle.name));
    const bring = (name: string) => dialog.getByRole("checkbox", { name: t("agentPackage.bring", { name }) });
    await userEvent.click(bring("Luma"));
    await userEvent.click(bring("Studio projects"));
    await dialog.findByText(t("agentPackage.onlyWith", { name: "Luma" }), {}, { timeout: 5000 });
  },
});
export const PackageInstalled: StoryObj = screen(DM, packageStory({ ...bundle, state: "installed" }));
export const InvalidPackage: StoryObj = screen(
  DM,
  packageStory({
    ...bundle,
    name: "studio.agentes",
    description: "",
    agents: [],
    schedules: [],
    totals: { columns: 0, pages: 0, routines: 0, skills: 0, tasks: 0, scripts: 0 },
    state: "invalid",
    problem: "manifest",
  }),
);
