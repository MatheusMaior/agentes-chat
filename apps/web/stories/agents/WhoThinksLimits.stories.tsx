import type { AgentBrain, AiComputer, ApiClient, MachineAccount } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";
import { fakeAgentBrain } from "../../test/fake-api";
import { ADA_ID, ORG_ID, screen } from "../app";
import { dialogOpen, onPage, press } from "../plays";
import { macWith, planAccount, used } from "./limits";

/*
 * "Who thinks" on the agent's page, under the account in use: what its runs do at the plan's limit (ADR 0041 §6). The
 * accounts they go on with, in order, or that it waits, with Connect an AI as the way out.
 */
const meta = {
  title: "Web/Agents/Who thinks at a limit",
  parameters: {
    covers: {
      route: "/org/$orgId/agents/$agentId/",
      files: ["components/ai/WhoThinksDialog.tsx", "pages/agent/brain/BrainDialog.tsx", "pages/agent/brain/state.tsx"],
    },
  },
} satisfies Meta;
export default meta;

/** Ada's page with "Who thinks" open past its "More options", as the header's picker opens it. */
const agent = `/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=brain&brain=more`;

/** Ada on Claude Code on Walter's MacBook, with these accounts there; `own`: the MacBook's own sign-in. */
const onMac =
  (accounts: MachineAccount[], patch: Partial<AgentBrain>, own?: AiComputer["own"]) => async (api: ApiClient) => {
    const mac = macWith(api, accounts, own);
    if (mac) await api.sandbox.setTarget(ORG_ID, ADA_ID, mac.id);
    api.agents.brain = async () =>
      fakeAgentBrain(ADA_ID, { brain: "claude_code", effectiveModel: "sonnet", accounts, ...patch });
  };

/** Back from "More options" to what the page says of the account: no words to find, any language. */
const opened = async () => {
  await dialogOpen();
  await userEvent.click(await onPage(".arrival-lede--row button"));
};

const work = planAccount("acct_work", "Work", 40);
const personal = planAccount("acct_personal", "Personal", 10);

/** The one dialog every place opens: the account, the model, the effort, and "More options". */
export const Choice: StoryObj = screen(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=brain&brain=model`, {
  prepare: onMac([work, personal], { account: work.id }),
  play: async () => void (await dialogOpen()),
});

/** Two accounts: at its limit Ada goes on with the next one. */
export const GoesOn: StoryObj = screen(agent, {
  prepare: onMac([work, personal], { account: work.id }),
  play: opened,
});

/** Four accounts: the next two by name, then how many more. */
export const GoesOnInOrder: StoryObj = {
  ...screen(agent, {
    prepare: onMac([work, personal, planAccount("acct_team", "Team", 5), planAccount("acct_spare", "Spare", 0)], {
      account: work.id,
    }),
    play: opened,
  }),
  tags: ["long-text"],
};

/** One account: it waits at its limit, and Connect an AI is the way out. */
export const Waits: StoryObj = {
  ...screen(agent, {
    prepare: onMac([work], { account: work.id }),
    play: opened,
  }),
  tags: ["long-text"],
};

/** The computer's own sign-in goes on with the accounts added beside it too. */
export const OwnSignInGoesOn: StoryObj = screen(agent, {
  prepare: onMac(
    [personal],
    { account: null, ownSignIn: true, ownUsage: { claude_code: used(30) } },
    { claude_code: { plan: "max", usage: used(30) } },
  ),
  play: opened,
});

/**
 * Alone on an added account beside the MacBook's own sign-in, which never takes a run from an account: that sign-in
 * first is the way out, this account after it.
 */
export const OwnSignInFirst: StoryObj = {
  ...screen(agent, {
    prepare: onMac(
      [work],
      { account: work.id, ownSignIn: true, ownUsage: { claude_code: used(30) } },
      { claude_code: { plan: "max", usage: used(30) } },
    ),
    play: opened,
  }),
  tags: ["long-text"],
};

/** At its limit now: the next account takes its runs meanwhile, so nothing is stuck. */
export const AtLimitGoesOn: StoryObj = screen(agent, {
  prepare: onMac([planAccount("acct_work", "Work", 100), personal], { account: work.id }),
  play: opened,
});

/** At its limit now with nothing to go on with: it waits, and one more account takes its runs at once. */
export const AtLimitWaits: StoryObj = {
  ...screen(agent, {
    prepare: onMac([planAccount("acct_work", "Work", 100)], { account: work.id }),
    play: opened,
  }),
  tags: ["long-text"],
};

/** Connect an AI, before any limit: the one flow, on Claude's sign-in, for one more account after its own. */
export const AddAnotherAccount: StoryObj = screen(agent, {
  prepare: onMac([work], { account: work.id }),
  play: async () => {
    await opened();
    await press("Connect an AI");
    await dialogOpen(/Your Claude plan/);
  },
});
