import type { TeamWeekCard } from "@agenteschat/client/lib/team-week";
import { ADA_ID, type FakeState, GENERAL_ID, LODI_ID, seedDm, withRightHand } from "../../test/fake-api";
import { notification } from "../../test/fakes/notifications";
import { lineOf } from "./open-page";

/** The daily card in Lodi's DM, with one question still waiting in the reader's inbox. */
export function dailySummary(state: FakeState) {
  withRightHand(state);
  const author = { type: "agent", id: LODI_ID } as const;
  const channelId = seedDm(state, author, { ago: 10, body: "Hi" });
  const since = "2026-10-12T15:31:00Z";
  const question = notification({
    id: "n-brief",
    kind: "agent_question",
    waiting: true,
    actors: [{ type: "agent", id: ADA_ID }],
    source: { channelId: GENERAL_ID, questionId: "q-brief" },
    latest: { text: "When should I send the report?" },
    updatedAt: since,
  });
  state.notifications = [question];
  const card: TeamWeekCard = {
    kind: "team_week",
    period: "day",
    forUserId: "u-walter",
    from: "2026-10-13",
    to: "2026-10-14",
    timezone: "America/New_York",
    stats: { done: 0, stuck: 0, waiting: 1, spentNanoUsd: 0, budgetNanoUsd: 0 },
    worked: [],
    rows: [{ id: "waiting", kind: "waiting", count: 1, ids: [question.id], agentId: ADA_ID, since }],
    proposalIds: [],
    done: {},
    dismissedAt: null,
  };
  state.messages.push(
    lineOf("m-day", channelId, author, "Your daily summary", 1, {
      meta: {
        bodyCode: "team_week",
        bodyParams: { period: card.period, from: card.from, to: card.to },
        actionCard: card,
      },
    }),
  );
  return state;
}
