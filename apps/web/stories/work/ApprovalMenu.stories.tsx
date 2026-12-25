import type { Approval } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { notification } from "../../test/fakes/notifications";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen } from "../plays";

const meta = {
  title: "Web/Work/Approval menu",
  parameters: {
    covers: {
      route: "/org/$orgId/notifications",
      files: ["components/ApprovalItem.tsx", "components/ApprovalsLevelDialog.tsx"],
    },
  },
} satisfies Meta;
export default meta;

/** Atlas's deploy request, open beside the inbox's list. */
const APPROVAL = `/org/${ORG_ID}/notifications?approval=ap-deploy`;
const page = () => within(document.body);
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const state = (s: FakeState) => {
  s.notifications = [
    notification({
      id: "n-ap",
      kind: "approval",
      waiting: true,
      actors: [{ type: "agent", id: ATLAS_ID }],
      source: { approvalId: "ap-deploy", channelId: ENG_ID },
      latest: { title: "Run deploy workflow", text: "The 500 errors came back after release 2.14." },
      createdAt: ago(5),
      updatedAt: ago(5),
    }),
  ];
  return s;
};

/** The open item's one ⋯: its request's entries, then the item's. */
const openMore = async () => {
  const more = await waitFor(
    () => {
      // The inbox can show its summary first, then replace the whole reading pane with the linked approval.
      const top = document.querySelector<HTMLElement>(".ib-read:has(.rqp__acts) .ib-read__top");
      if (!top) throw new Error("no request yet");
      return within(top).getByRole("button", { name: "More options" });
    },
    { timeout: 5000 },
  );
  await userEvent.click(more);
  return page().findByRole("menu", {}, { timeout: 5000 });
};

/** Approve always and Change when it asks, under a waiting request's ⋯. */
export const RequestMenu: StoryObj = screen(APPROVAL, {
  state,
  play: async () => {
    await openMore();
  },
});

/** Change when it asks, from the request: the agent's three levels. */
export const ChangeWhenItAsks: StoryObj = screen(APPROVAL, {
  state,
  play: async () => {
    const menu = await openMore();
    await userEvent.click(within(menu).getByRole("menuitem", { name: /^Change when it asks/ }));
    await dialogOpen();
  },
});

/**
 * Offered on the request, but not to this person (ADR 0273, addendum of 2026-12-16): they decide it covering someone,
 * so "Always approve" shows faint with why, never hidden.
 */
export const RequestMenuOff: StoryObj = screen(APPROVAL, {
  state: (s) => {
    const deploy = state(s).approvals.find((a) => a.id === "ap-deploy");
    if (deploy)
      Object.assign(deploy, { approveAlways: { tool: "run_workflow", actions: [] }, approveAlwaysOff: "cover" });
    return s;
  },
  play: async () => {
    await openMore();
  },
});

/**
 * Ada's card of several in #eng (ADR 0273, addendum of 2026-12-16): two requests of one kind and one of another, the
 * foot's ⋯ after Approve all and Refuse all with "Always approve: <request>" for each kind.
 */
function several(s: FakeState) {
  const merge = s.approvals.find((a) => a.id === "ap-merge");
  if (!merge) throw new Error("Missing sample approval");
  const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
  const goal = (id: string, month: string, minutes: number): Approval => ({
    ...merge,
    id,
    tool: "goal_upsert",
    scope: "",
    title: "Panel: Goal upsert",
    detail: `panel.goal_upsert · month=${month}`,
    connector: "panel",
    params: { month },
    approveAlways: { tool: "goal_upsert", actions: [] },
    createdAt: at(minutes),
  });
  const comment: Approval = {
    ...merge,
    id: "ap-c1",
    tool: "composio_COMPOSIO_MULTI_EXECUTE_TOOL",
    scope: "custom:conn-composio:write",
    title: "Composio: GITHUB_CREATE_AN_ISSUE_COMMENT",
    detail: 'COMPOSIO_MULTI_EXECUTE_TOOL · tools=[{"tool_slug":"GITHUB_CREATE_AN_ISSUE_COMMENT"}]',
    connector: "custom:conn-composio",
    params: {},
    approveAlways: { tool: "COMPOSIO_MULTI_EXECUTE_TOOL", actions: ["GITHUB_CREATE_AN_ISSUE_COMMENT"] },
    createdAt: at(2),
  };
  s.approvals.splice(s.approvals.indexOf(merge), 1, goal("ap-g1", "2026-11", 4), goal("ap-g2", "2026-12", 3), comment);
  const message = s.messages.find((m) => m.id === "msg-card");
  if (message) message.meta = { ...message.meta, approvalId: "ap-g1" };
  return s;
}

/** The ⋯ at the foot of a card of several, open. */
const openFootMore = async () => {
  const card = await page().findByRole("group", { name: "Approval request" }, { timeout: 5000 });
  const foot = card.querySelector<HTMLElement>(".rq__foot");
  if (!foot) throw new Error("no foot on the card");
  await userEvent.click(within(foot).getByRole("button", { name: "More options" }));
  await page().findByRole("menu", {}, { timeout: 5000 });
};

const inChannel = {
  route: "/org/$orgId/c/$channelId",
  files: ["components/ApprovalItem.tsx", "components/ApprovalAsk.tsx"],
};

export const SeveralMenu: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, { state: several, play: openFootMore }),
  parameters: { layout: "fullscreen", covers: inChannel },
};

/** None offered on the card, Ada now always asks: the foot's ⋯ shows "Always approve" faint with why. */
export const SeveralMenuOff: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: (s) => {
      for (const a of several(s).approvals) {
        if (a.messageId === "msg-card") Object.assign(a, { approveAlways: null, approveAlwaysOff: "level" });
      }
      const ada = s.agents.find((a) => a.id === ADA_ID);
      if (ada) Object.assign(ada, { approvalsLevel: "always", approvalsLevelOwn: true });
      return s;
    },
    play: openFootMore,
  }),
  parameters: { layout: "fullscreen", covers: inChannel },
};
