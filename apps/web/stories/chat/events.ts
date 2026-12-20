import { ADA_ID, ENG_ID, type FakeState, withChatPrefs } from "../../test/fake-api";
import { lineOf } from "./open-page";

/** An agent's merge belongs to its reply. GitHub comments and a teammate's merge stand on their own. */
export function channelEvents(state: FakeState) {
  withChatPrefs(state, { channelStyle: "bubbles" });
  const agent = { type: "agent", id: ADA_ID } as const;
  const repo = "acme/storefront";
  const reply = lineOf("merge", ENG_ID, agent, "The tests passed. The new checkout is ready.", 90);
  reply.actions = [
    {
      id: "merge-action",
      kind: "pr.merged",
      agentId: ADA_ID,
      messageId: reply.id,
      requestedByUserId: "u-walter",
      target: { type: "repository", id: repo, title: repo },
      params: { repo, number: 42 },
      createdAt: reply.createdAt,
      undoableUntil: reply.createdAt,
      undoneAt: null,
      undoneByUserId: null,
      redoneAt: null,
    },
  ];
  const comment = (number: string, who: string, minutes: number) => {
    const text = "Could you review the latest changes?";
    const refs = { event: "comment", item: "pull_request", who, number, repo, outside: "1" };
    return lineOf(`comment-${number}`, ENG_ID, agent, text, minutes, {
      meta: { notice: { kind: "github_event", text, refs } },
    });
  };
  const merged = {
    event: "merged",
    item: "pull_request",
    who: "river",
    number: "43",
    repo,
    url: `https://github.com/${repo}/pull/43`,
  };
  state.messages = [
    reply,
    comment("43", "river", 45),
    comment("123456", "alexandra-reviewing-checkout", 38),
    lineOf("pr-merged", ENG_ID, agent, "river merged PR #43", 5, {
      meta: { notice: { kind: "github_event", text: "", refs: merged } },
    }),
    lineOf("next", ENG_ID, agent, "I’ll check the payment flow next.", 1),
  ];
  return state;
}
