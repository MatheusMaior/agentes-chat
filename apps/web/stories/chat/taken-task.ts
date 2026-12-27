import type { ApiClient, Issue, Message } from "@agenteschat/client";
import { ADA_ID, ENG_ID, type FakeState, NOW, withChatPrefs } from "../../test/fake-api";
import { ORG_ID } from "../app";
import { workOf } from "./background-work";
import { said } from "./said";

const ada = { type: "agent", id: ADA_ID } as const;
const walter = { type: "person", id: "u-walter" } as const;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** The request a task came from. Its work goes on in this message's thread. */
const REQUEST = "checkout-request";
const TITLE = "Checkout fails when a coupon is applied";
const RESULT = "Coupons are now taken off once. I paid with and without one, and the total is right both times.";

/** The task `number` of the fake workspace, answered with `fields` on top. */
export async function setTask(api: ApiClient, number: number, fields: (issue: Issue) => Partial<Issue>) {
  const get = api.issues.get;
  api.issues.get = async (orgId, asked) => {
    const issue = await get(orgId, asked);
    return asked === number ? { ...issue, ...fields(issue) } : issue;
  };
  return api.issues.get(ORG_ID, number);
}

/** #eng with these messages alone, as bubbles. */
export function onlyInEng(state: FakeState, messages: Message[]) {
  withChatPrefs(state, { channelStyle: "bubbles" });
  state.approvals = [];
  state.messages = [...state.messages.filter((m) => m.channelId !== ENG_ID), ...messages];
  return state;
}

/**
 * Walter asked in #eng for a checkout fix, Ada took it as task #129 and works in the thread of the request. `done`:
 * she finished it four minutes ago. `own`: she answered him and works in the thread of her own words.
 */
export function takenTask({ done = false, own = false } = {}) {
  let messages: Message[] = [];
  const work = (issue: Issue) =>
    workOf("checkout-work", 70, {
      title: TITLE,
      status: "live",
      state: "working",
      finishedAt: null,
      threadId: REQUEST,
      homeThreadId: REQUEST,
      lastUpdate: { text: "Found it: the coupon is taken off twice when the cart is refreshed.", at: ago(6), seq: 3 },
      issue: { id: issue.id, number: issue.number },
      ...(done && {
        status: "done",
        state: null,
        finishedAt: ago(4),
        resultMessageId: "checkout-result",
        result: { text: RESULT, messageId: "checkout-result" },
      }),
    });
  return {
    state: (s: FakeState) => {
      const state = onlyInEng(s, [
        said(REQUEST, walter, "@ada Customers can't pay when they use a coupon. Can you fix it?", 71, {
          mentionedAgentIds: [ADA_ID],
        }),
      ]);
      messages = state.messages;
      return state;
    },
    prepare: async (api: ApiClient) => {
      const issue = await setTask(api, 129, (i) => ({
        title: TITLE,
        description: "Paying with a coupon ends in an error. Without one it works.",
        status: done ? "done" : "in_progress",
        assignees: [ada],
        work: done ? null : i.work,
        backgroundWork: work(i),
        conversation: {
          channelId: ENG_ID,
          rootId: REQUEST,
          count: done ? 4 : 3,
          lastAt: ago(done ? 4 : 5),
          participants: [ada, walter],
          working: !done,
        },
      }));
      if (own) {
        const thread = { anchorMessageId: "checkout-work", threadId: "checkout-work", homeThreadId: "checkout-work" };
        messages.push(
          said("checkout-work", ada, "I'll follow a coupon through the checkout and fix it.", 70, {
            longWork: { ...work(issue), ...thread },
          }),
        );
        return;
      }
      messages.push(
        said("checkout-taken", ada, `Took issue #129: ${TITLE}`, 70, {
          meta: {
            issueTaken: { issueId: issue.id, number: 129, title: TITLE, agentId: ADA_ID },
            bodyCode: "issue_taken",
            bodyParams: { number: 129 },
          },
        }),
        said("checkout-work", ada, "I'll follow a coupon through the checkout and fix it.", 70, {
          threadId: REQUEST,
          longWork: work(issue),
        }),
        said("checkout-found", ada, "Found it: the coupon is taken off twice when the cart is refreshed.", 6, {
          threadId: REQUEST,
        }),
        said("checkout-reply", walter, "Good catch. Please test it without a coupon too.", 5, { threadId: REQUEST }),
        ...(done ? [said("checkout-result", ada, RESULT, 4, { threadId: REQUEST })] : []),
      );
    },
  };
}
