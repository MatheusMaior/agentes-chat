import type { AgentProposalCard, ApiClient, Message } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { type FakeState, fakeMachinesOf, LODI_ID, meWithRole, withRightHand } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { onPage, press } from "../plays";
import { MAC, noAi, saveClaudeKey, step, TEAM_ACCOUNTS, withComputer } from "./shared";

const meta = {
  title: "Web/AI accounts/Connect an AI",
  parameters: {
    covers: {
      route: "/org/$orgId",
      files: [
        "components/ConnectAi.tsx",
        "components/ai/ConnectAiSteps.tsx",
        "components/ai/CliMissing.tsx",
        "components/ai/EndpointForm.tsx",
        "components/ai/BandDialog.tsx",
        "components/ai/ConnectResult.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const PATH = `/org/${ORG_ID}?connect=ai`;

const connect = (play?: StoryObj["play"], computer = true, state: (s: FakeState) => FakeState = noAi): StoryObj =>
  screen(PATH, {
    state,
    prepare: (api) => {
      if (computer) withComputer()(api);
    },
    play,
  });

/** Waits for what a step shows last, so the picture is not taken while its reads are still out. */
const lands = (text: RegExp) => within(document.body).findAllByText(text, {}, { timeout: 5000 });

const shown = async () => {
  const dialogs = await within(document.body).findAllByRole("dialog", {}, { timeout: 5000 });
  await expect(dialogs.at(-1)).toBeVisible();
};

/** The team's Connect an AI, first step: which AI. */
export const Choose: StoryObj = connect(shown);

/** ChatGPT: its sign-in on the computer. */
export const ChatGPT: StoryObj = connect(async () => {
  await step(/^ChatGPT/);
  await lands(/^Sign in with ChatGPT/);
});

/** Another plan: the list of the other coding plans. */
export const AnotherPlan: StoryObj = connect(async () => {
  await step(/^Another plan/);
  await lands(/^Gemini$/);
});

/** An API key: pay as you go. */
export const ApiKey: StoryObj = connect(async () => {
  await step(/^API key/);
  await lands(/^Paste it here$/);
});

/** Claude with no computer of Walter's: each agent signs in on the workspace's computer, one after the other. */
export const ClaudePerAgent: StoryObj = connect(async () => {
  await step(/^Claude/);
  await lands(/^Sign in to Claude/);
}, false);

/** Walter's plans on the computer Ada and Atlas work on, nobody on them yet: one at its limit, two with room. */
const plans = (api: ApiClient) => {
  const machines = fakeMachinesOf.get(api);
  machines?.pair({
    id: MAC.machineId,
    name: MAC.name,
    agents: [
      { id: ADA_ID, name: "Ada", handle: "ada" },
      { id: ATLAS_ID, name: "Atlas", handle: "atlas" },
    ],
  });
  const accounts = TEAM_ACCOUNTS.map((a) => ({ ...a, usedBy: [] }));
  machines?.setAiAccounts({ accounts, computers: [MAC] });
  // What each agent may think with there, as its own page reads it.
  const brain = api.agents.brain;
  api.agents.brain = async (...args) => ({ ...(await brain(...args)), ownSignIn: false, accounts });
};
const withPlans = (play: StoryObj["play"]): StoryObj => screen(PATH, { state: noAi, prepare: plans, play });

/** What Walter has comes first, the plan with the most room picked: one press, and the team thinks with it. */
export const WhatTheyHave: StoryObj = withPlans(shown);

/** Choose, on the line that says for whom: the agents it is for. */
export const ChooseAgents: StoryObj = withPlans(async () => {
  await step("Choose");
  await onPage(".arrival-picks");
});

/** The team on that plan: the day is up, who thinks with what, and whom they answer. */
export const TeamAwake: StoryObj = withPlans(async () => {
  await step(/^Use /);
  await lands(/^The team is awake$/);
});

/** The right hand proposes Ada, who has no AI yet: Create opens Connect for that agent. */
const proposesAda = (s: FakeState) => {
  noAi(s);
  s.proposalAi = "none";
  const ada = s.agents.find((a) => a.id === ADA_ID);
  if (!ada) return s;
  const card: AgentProposalCard = {
    kind: "agent_proposal",
    forUserId: "u-walter",
    params: {
      draft: {
        name: ada.name,
        handle: ada.handle,
        role: ada.role,
        instructions: ada.instructions,
        appearance: { color: "violet", eyes: "round", accessory: "headset" },
        channelIds: [ENG_ID],
        access: [],
        ai: { kind: "none" },
      },
      why: "Bugs wait unread until Friday.",
    },
    state: "pending",
    agentId: null,
    decidedByUserId: null,
    decidedAt: null,
    expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
  };
  s.messages.push({
    id: "m-proposal",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: "Proposed a new agent, Ada.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    meta: { bodyCode: "agent_proposal", bodyParams: { name: ada.name }, actionCard: card },
  } as Message);
  return s;
};

/** One agent, others of Walter's waiting too: for all of them, or for this one alone. */
export const OneOrAll: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  state: proposesAda,
  prepare: plans,
  play: async () => {
    await press("Create Ada");
    await onPage(".arrival-for");
  },
});

/** One agent with no AI, from the line over its conversation: Connect for it, never its "Who thinks". */
export const FromConversation: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`, {
  state: (s) => noAi(s),
  prepare: plans,
  play: async () => {
    await press("Connect an AI");
    await shown();
  },
});

/** The right hand alone, from its conversation: each person's own AI thinks for it. */
export const RightHand: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, {
  state: (s) => {
    withRightHand(noAi(s));
    s.aiStatus?.agents.push({ agentId: LODI_ID, state: "no_ai", reason: "no_key" });
    return s;
  },
  prepare: plans,
  play: async () => {
    await press("Connect");
    await shown();
  },
});

/** Someone else's agent, for a member who can't set its AI: who connects it, and the way to them. */
export const WhoConnects: StoryObj = screen(`/org/${ORG_ID}/agents/${ATLAS_ID}`, {
  state: (s) => {
    meWithRole(s, []);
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
    await press("No AI");
    await lands(/^Message João$/);
  },
});

/** Saves a Claude key from the API key's step. */
async function saveKey() {
  await step(/^API key/);
  await saveClaudeKey();
}

/**
 * A key that thinks, saved for the team: what it came to is a screen of its own (ADR 0160, addendum of 2026-12-13),
 * the day up and the team with it, the title saying who thinks with it now, then Done.
 */
export const KeySaved: StoryObj = connect(async () => {
  await saveKey();
  await lands(/^It's for every agent without an AI of its own\.$/);
});

/** A key its provider refused: the night stays, the trail breaks in red, why and the page that fixes it, Try again. */
export const KeyRefused: StoryObj = connect(
  async () => {
    await saveKey();
    await lands(/^Open platform\.claude\.com$/);
  },
  true,
  (state) => ({
    ...noAi(state),
    keyRefusal: "provider_key_no_credit",
    keyRefusalParams: { provider: "Claude", said: "Your credit balance is too low." },
  }),
);
