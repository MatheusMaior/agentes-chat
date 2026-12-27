import type { AgentAction, Proposal } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { waitFor } from "storybook/test";
import { type FakeState, LODI_ID, seedDm, withChatPrefs, withRightHand } from "../../test/fake-api";
import { ADA_ID, NOW, ORG_ID, screen } from "../app";
import { said } from "./said";

const meta = {
  title: "Web/Chat/Changes",
  parameters: {
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: ["components/ChangeLine.tsx", "components/AgentActions.tsx", "components/RightHandCards.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const DM = `/org/${ORG_ID}/dm/agent/${LODI_ID}`;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** Lodi turning on Ada's video-editor skill (ADR 0137), how it stands as `over` says. */
const skillOn = (over: Partial<Proposal> = {}): Proposal => ({
  id: "set-video",
  agentId: ADA_ID,
  proposedByAgentId: LODI_ID,
  target: { type: "agent_settings", agentId: ADA_ID },
  settings: [{ field: "skill", skillId: "s-video", from: false, to: true, label: { to: "video-editor" } }],
  requestedBy: null,
  askedAt: null,
  undoActionId: null,
  title: "Change Ada's settings",
  why: "Ada edits the launch videos from now on.",
  evidence: [],
  before: "",
  after: "",
  status: "pending",
  stale: false,
  canDecide: true,
  decider: { type: "admins" },
  createdAt: ago(2),
  decidedBy: null,
  decidedByAgent: null,
  review: null,
  reviewed: false,
  undoable: false,
  undoneBy: null,
  undoneAt: null,
  decidedAt: null,
  ...over,
});

/** Made: Lodi's review applied it (ADR 0219), and I may undo it. */
const made = skillOn({
  status: "accepted",
  reviewed: true,
  decidedByAgent: { agentId: LODI_ID, name: "Lodi" },
  review: "Asked for by who looks after Ada.",
  reviewLocale: "en",
  undoable: true,
  decidedAt: ago(1),
});

/** The receipt the change left on Lodi's reply (`agent.settings_changed`, ADR 0037), naming its proposal. */
const receipt = (meId: string): AgentAction => ({
  id: "act-video",
  kind: "agent.settings_changed",
  agentId: LODI_ID,
  messageId: "m-change",
  requestedByUserId: meId,
  target: { type: "agent", id: ADA_ID, title: "Ada" },
  params: { proposalId: made.id, agentName: "Ada", fields: ["skills"] },
  createdAt: ago(1),
  undoableUntil: new Date(NOW.getTime() + 3_600_000).toISOString(),
  undoneAt: null,
  undoneByUserId: null,
  redoneAt: null,
});

/**
 * Lodi's DM: I ask for the skill and its reply carries the change, as its card (`card`), its receipt (`withReceipt`)
 * or both.
 */
const lodiChanged =
  (row: Proposal, { card = true, withReceipt = false } = {}) =>
  (s: FakeState): FakeState => {
    withRightHand(s);
    const dm = seedDm(s, { type: "agent", id: LODI_ID }, { ago: 10, body: "Hi Lodi" });
    const me = s.me?.user.id ?? "";
    s.proposals.push(row);
    s.messages.push(
      said("m-ask", { type: "person", id: me }, "Turn on the video-editor skill for Ada", 3, {}, dm),
      said(
        "m-change",
        { type: "agent", id: LODI_ID },
        // A card says the reply itself: only a reply with no card shows its words.
        card ? "" : "Done, Ada can edit the launch videos now.",
        1,
        {
          agentRunId: "r-change",
          meta: card ? { actionCard: { kind: "settings_proposal", forUserId: me, proposalIds: [row.id] } } : {},
          ...(withReceipt ? { actions: [receipt(me)] } : {}),
        },
        dm,
      ),
    );
    return s;
  };

/** Waits for the change's bubble, and for no receipt beside it that says it again. */
const saidOnce = async () => {
  await waitFor(
    () => {
      if (!document.querySelector(".ag-chg")) throw new Error("the change isn't in yet");
      if (document.querySelector(".ag-rcs")) throw new Error("a receipt says the change again");
    },
    { timeout: 5000 },
  );
};

/** Made from its card, its receipt on the same reply: one bubble says it (ADR 0092, amendment of 2026-12-08). */
export const MadeSaidOnce: StoryObj = screen(DM, {
  state: lodiChanged(made, { withReceipt: true }),
  play: saidOnce,
});

/** Its receipt alone, a reply with no card: the same bubble, with the setting's line and Undo. */
export const MadeFromItsReceipt: StoryObj = screen(DM, {
  state: lodiChanged(made, { card: false, withReceipt: true }),
  play: saidOnce,
});

/**
 * Lodi asks me before it makes the change (ADR 0092, amendment of 2026-12-07), with requests over the composer: the
 * change waits there and leaves a stub in its reply, as every request does.
 */
export const AskingDocked: StoryObj = screen(DM, {
  state: (s) => {
    const ready = lodiChanged(skillOn({ applicable: true }))(s);
    return withChatPrefs(ready, { ...ready.me?.organizations[0]?.chatPrefs, dockRequests: true });
  },
  play: async () => {
    await waitFor(
      () => {
        if (!document.querySelector(".rq-dock .ag-chg__what")) throw new Error("the change isn't over the composer");
        if (!document.querySelector("article .rq-stub")) throw new Error("its stub isn't in the reply");
      },
      { timeout: 5000 },
    );
  },
});

/** A skill its author shared, followed by a new skill whose audience only the requester can choose. */
export const SkillAudience: StoryObj = {
  ...screen(DM, {
    state: (s) => {
      withRightHand(s);
      const dm = seedDm(s, { type: "agent", id: LODI_ID }, { ago: 10, body: "Hi Lodi" });
      const me = s.me?.user.id ?? "";
      const person = { type: "person", id: me } as const;
      const agent = { type: "agent", id: LODI_ID } as const;
      s.messages.push(
        said("m-share", person, "Share my weekly-report skill with the team.", 6, {}, dm),
        said(
          "m-shared",
          agent,
          "Everyone can find it in Skills now.",
          5,
          {
            agentRunId: "r-share",
            actions: [
              {
                ...receipt(me),
                id: "act-share",
                kind: "skill.scope_changed",
                messageId: "m-shared",
                target: { type: "skill", id: "s-weekly", title: "weekly-report" },
                params: { name: "weekly-report", scope: "team" },
                createdAt: ago(5),
                undoableUntil: ago(5),
              },
            ],
          },
          dm,
        ),
        said("m-new", person, "Turn our release checklist into a skill too.", 3, {}, dm),
        said(
          "m-scope",
          agent,
          "",
          2,
          {
            agentRunId: "r-scope",
            meta: {
              question: {
                id: "q-scope",
                agentId: LODI_ID,
                runId: "r-scope",
                channelId: dm,
                threadId: null,
                messageId: "m-scope",
                text: "Who should be able to see and use the skill release-checklist?",
                choices: ["Just me", "The whole team"],
                requestedForUserId: me,
                status: "open",
                answer: null,
                answeredByUserId: null,
              },
            },
          },
          dm,
        ),
      );
      return s;
    },
    play: async () => {
      await waitFor(
        () => {
          if (!document.querySelector('.ag-rcs a[href$="/skills/s-weekly"]')) throw new Error("missing skill link");
          if (!document.querySelector(".rq")) throw new Error("missing audience question");
        },
        { timeout: 5000 },
      );
    },
  }),
  tags: ["narrow", "long-text"],
};

/** A routine its agent ended once what it waited for happened: said under its last report, with Undo. */
export const RoutineEnded: StoryObj = screen(DM, {
  state: (s) => {
    withRightHand(s);
    const dm = seedDm(s, { type: "agent", id: LODI_ID }, { ago: 10, body: "Hi Lodi" });
    const name = "Watch the domain transfer";
    s.messages.push(
      said(
        "m-ended",
        { type: "agent", id: LODI_ID },
        "The transfer of shop.example.com finished and the site opens normally.",
        1,
        {
          meta: { routine: { id: "rt-transfer", name, runId: "rr-transfer" } },
          actions: [
            {
              ...receipt(s.me?.user.id ?? ""),
              id: "act-ended",
              kind: "routine.updated",
              messageId: "m-ended",
              target: { type: "routine", id: "rt-transfer", title: name },
              params: { name, fields: ["active"], active: false, ended: true },
            },
          ],
        },
        dm,
      ),
    );
    return s;
  },
});
