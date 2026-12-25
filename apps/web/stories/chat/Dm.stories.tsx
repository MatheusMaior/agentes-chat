import type { ManagedTask } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";
import { COMPACT_QUERY } from "@/components/NavDrawer";
import { fakeAgentBrain, LODI_ID, seedDm, withRightHand } from "../../test/fake-api";
import { fakeVoiceCalls } from "../../test/fakes/calls";
import { account, withAccounts } from "../ai-accounts/shared";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { withoutAi } from "../onboarding/setup";
import { dialogOpen, onPage, pressInHead } from "../plays";

const meta = {
  title: "Web/Chat/Direct messages",
  parameters: {
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: ["pages/DmPage.tsx", "components/FirstRun.tsx"],
    },
  },
} satisfies Meta;
export default meta;

/** A direct message with an agent that has said something. */
export const WithAgent: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`, {
  state: (s) => {
    seedDm(s, { type: "agent", id: ATLAS_ID }, { ago: 12, body: "The nightly backup finished without errors." });
    return s;
  },
});

/** The agent has no AI yet: the line over the box, Connect under its words on a phone. */
export const WithAgentNoAi: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`, {
  state: (s) => {
    seedDm(s, { type: "agent", id: ATLAS_ID }, { ago: 12, body: "The nightly backup finished without errors." });
    s.aiStatus = {
      any: true,
      agents: s.agents.map((a) =>
        a.id === ATLAS_ID
          ? { agentId: a.id, state: "no_ai" as const, reason: "no_key" as const }
          : { agentId: a.id, state: "ready" as const },
      ),
    };
    return s;
  },
  play: async () => {
    await expect(await onPage(".noai-banner")).toBeVisible();
  },
});

/** "/" typed: the commands, then the skills the agent has on. */
export const Commands: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  prepare: async (api) => {
    const skills = await api.skills.list(ORG_ID);
    await api.skills.setForAgent(
      ORG_ID,
      ADA_ID,
      skills.map((s) => ({ skillId: s.id, enabled: true })),
    );
  },
  play: async () => {
    await userEvent.type(await onPage("textarea"), "/");
    await waitFor(() => expect(document.querySelectorAll(".ac-suggest__item").length).toBeGreaterThan(5), {
      timeout: 5000,
    });
  },
});

/**
 * The agent waits for its plan: under its name in Details, its own line leads with the pause mark, in its role's place.
 * A phone opens Details over the conversation.
 */
export const WithAgentWaitingForPlan: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`, {
  state: (s) => {
    seedDm(s, { type: "agent", id: ATLAS_ID }, { ago: 12, body: "The nightly backup finished without errors." });
    s.agentStatuses = [
      {
        agentId: ATLAS_ID,
        presence: "online",
        status: { by: "auto", text: null, kind: "waiting_plan", subject: null, emoji: null, until: null },
        activeAt: null,
      },
    ];
    return s;
  },
  play: async () => {
    if (!matchMedia("(min-width: 1100px)").matches) await pressInHead("Show details");
    await expect(await onPage(".dm-side__head .status-line__icon")).toBeVisible();
  },
});

/** A direct message nobody has written in yet. */
export const WithAgentEmpty: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);

/** A new agent with no AI yet: over its checklist, its band at night and the agent asleep there, in its headset. */
export const NewAgentAsleep: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: (state) => {
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) {
      ada.setup = { role: "dev", done: [] };
      ada.appearance = { color: "violet", eyes: "round", accessory: "headset" };
    }
    return withoutAi(state);
  },
});

/** The workspace's right hand, first time: the first-run card. */
export const RightHandFirstRun: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, {
  state: (s) => withRightHand(s),
});

export const RightHandWithHistory: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, {
  state: (s) => {
    withRightHand(s);
    seedDm(s, { type: "agent", id: LODI_ID }, { ago: 3, body: "Good morning. Two approvals are waiting for you." });
    return s;
  },
});

/** The viewer chose a model on OpenCode for their conversation with Lodi. */
const personalModel = (open: boolean) =>
  screen(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, {
    state: (s) => withRightHand(s),
    prepare: (api) => {
      const plan = account("work", { kind: "opencode", provider: "zen", label: "OpenCode", email: null, plan: null });
      const model = "opencode-go/claude-haiku-5-5";
      withAccounts([plan])(api);
      api.agents.brain = async () =>
        fakeAgentBrain(LODI_ID, {
          scope: "mine",
          brain: plan.kind,
          account: plan.id,
          accounts: [plan],
          model,
          effectiveModel: model,
        });
    },
    play: async () => {
      // A phone keeps the model behind the header's ⋯: named only in the dialog it opens.
      if (!matchMedia(COMPACT_QUERY).matches) {
        const button = await onPage(".channel__header .channel__brain");
        await waitFor(() => expect(button).toHaveTextContent("Claude Haiku 5.5"), { timeout: 5000 });
        if (open) await userEvent.click(button);
      } else if (open) await pressInHead("Change Lodi's model");
      if (open) {
        await dialogOpen();
        await expect(await onPage(".aa-pair")).toBeVisible();
      }
    },
  });

export const RightHandModel: StoryObj = { ...personalModel(false), tags: ["narrow", "mid-width"] };
export const RightHandModelPicker: StoryObj = {
  ...personalModel(true),
  parameters: {
    layout: "fullscreen",
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: ["components/RightHandSettings.tsx", "components/ai/AiChoiceDialog.tsx"],
    },
  },
  tags: ["narrow", "long-text"],
};

export const WithPerson: StoryObj = {
  ...screen(`/org/${ORG_ID}/dm/person/u-joao`, {
    state: (s) => {
      seedDm(s, { type: "person", id: "u-joao" }, { ago: 8, body: "Can you review the rollout plan before lunch?" });
      return s;
    },
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/dm/person/$userId", files: ["pages/DmPage.tsx"] } },
};

export const WithPersonEmpty: StoryObj = screen(`/org/${ORG_ID}/dm/person/u-joao`);

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const atlasTask = (over: Partial<ManagedTask> & Pick<ManagedTask, "runId" | "label">): ManagedTask => ({
  agentId: ATLAS_ID,
  channelId: ENG_ID,
  channelKind: "channel",
  channelName: "eng",
  threadId: null,
  status: "running",
  startedAt: ago(26),
  createdAt: ago(26),
  background: false,
  routine: null,
  plan: null,
  requester: { userId: "u-walter", name: "Walter" },
  brain: "model",
  machine: null,
  now: null,
  steps: 4,
  pendingMessageIds: [],
  canStop: true,
  ...over,
});

/**
 * The agent's tasks beside its DM (the header's "2 tasks"): a card each with its Stop at the row's end, whose hover
 * plate keeps the card's padding from its edge.
 */
export const AgentTasksOpen: StoryObj = {
  ...screen(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`, {
    state: (s) => {
      seedDm(s, { type: "agent", id: ATLAS_ID }, { ago: 12, body: "On it: two things running." });
      s.taskManager = {
        tasks: [
          // A task's label is at most 80 characters: the longest wraps whole, its Stop on its first line.
          atlasTask({
            runId: "r-api",
            label: "Find why the invoice export times out for workspaces with over 2,000 invoices",
          }),
          atlasTask({ runId: "r-report", label: "Weekly report", startedAt: ago(4), createdAt: ago(4) }),
        ],
        ended: [],
        activity: {},
      };
      return s;
    },
    // By the pill's and the panel's own classes: the story is pictured in German too.
    play: async () => {
      const pill = await waitFor(
        () => {
          const found = document.querySelector<HTMLElement>(".channel__header .tm-pill");
          if (!found) throw new Error("No tasks pill yet");
          return found;
        },
        { timeout: 5000 },
      );
      await userEvent.click(pill);
      await waitFor(() => expect(document.querySelector(".tm-agentpanel")).toBeVisible(), { timeout: 5000 });
    },
  }),
  parameters: {
    layout: "fullscreen",
    covers: { route: "/org/$orgId/dm/agent/$agentId", files: ["components/tasks/AgentTasksPanel.tsx"] },
  },
  tags: ["long-text"],
};
AgentTasksOpen.name = "Agent's tasks open";

/**
 * An agent on a Claude plan with a task waiting for you, its header short of room: the AI's button gives way to its
 * model alone, then to its maker's mark (the whole line in its tip), then the tasks to their counts, so the glyphs keep
 * the name's row and the line under the name stays whole.
 */
export const AgentHeaderShortOfRoom: StoryObj = {
  ...screen(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`, {
    state: (s) => {
      seedDm(s, { type: "agent", id: ATLAS_ID }, { ago: 12, body: "Version 2.3 is ready for the stores." });
      const atlas = s.agents.find((a) => a.id === ATLAS_ID);
      if (atlas) {
        atlas.role = "App store releases";
        atlas.brain = { kind: "claude_code", model: "Opus 5.5", computer: "MacBook" };
      }
      s.voiceCalls = fakeVoiceCalls();
      s.taskManager = {
        tasks: [
          atlasTask({
            runId: "r-release",
            label: "Publish version 2.3 to the stores",
            status: "waiting_approval",
            brain: "claude_code",
          }),
        ],
        ended: [],
        activity: {},
      };
      return s;
    },
  }),
  parameters: {
    layout: "fullscreen",
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: ["components/ai/ModelPicker.tsx", "components/tasks/AgentTasksPanel.tsx"],
    },
  },
  tags: ["mid-width", "long-text"],
};
AgentHeaderShortOfRoom.name = "Agent header short of room";
