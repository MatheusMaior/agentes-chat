import type { Message } from "@agenteschat/client";
import { type FakeState, LODI_ID, NOW, seedDm, withRightHand } from "../../test/fake-api";

/** Made-up reasons for Lodi's offers to open a screen. */
export const OPEN_PAGE_WHY = {
  vault: "Share the GitHub token with Ada in the Vault, so she can open pull requests while you're away.",
  roles: "Let the Reviewers role merge pull requests, so Ada's changes can ship.",
  // Near the longest the tool takes (300 characters).
  long: "Connect Linear for the whole team, so Ada can file the bugs she finds in the nightly checks and Atlas can close the ones a deploy fixed, without asking you for the board. Sign in with the workspace's Linear account, then give each of them access to the Support and Platform projects only.",
  agent: "Tell Ada which repositories she may change.",
  channel: "Add Ada to #general, so she answers questions there.",
} as const;

/** A message `minutes` before the fake clock's now. */
export const lineOf = (
  id: string,
  channelId: string,
  author: Message["author"],
  body: string,
  minutes: number,
  extra: Partial<Message> = {},
) =>
  ({
    id,
    channelId,
    threadId: null,
    author,
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
    ...extra,
  }) as Message;

/**
 * What `offer_open_page` posts a minute before now: Lodi's card (`params`), with the words every offer carries for
 * pushes unless `meta`.
 */
const openPageOffer = (
  id: string,
  channelId: string,
  params: Record<string, string>,
  meta: Record<string, unknown> = { bodyCode: "action_open_page" },
) =>
  lineOf(
    id,
    channelId,
    { type: "agent", id: LODI_ID },
    params.why ? `Open ${params.page}: ${params.why}` : `Open ${params.page}`,
    1,
    {
      meta: { ...meta, actionCard: { kind: "open_page", forUserId: "u-walter", params: { why: "", ...params } } },
    },
  );

/** Lodi's DM: Walter's ask, Lodi's answer, then its offer to open a screen. */
export function lodiOffers(state: FakeState, params: Record<string, string>, meta?: Record<string, unknown>) {
  withRightHand(state);
  const channelId = seedDm(
    state,
    { type: "agent", id: LODI_ID },
    { ago: 12, body: "Hi Walter. What should we set up?" },
  );
  state.messages.push(
    lineOf(
      "m-ask",
      channelId,
      { type: "person", id: "u-walter" },
      "Ada should open pull requests on GitHub while I'm away.",
      3,
    ),
    lineOf(
      "m-said",
      channelId,
      { type: "agent", id: LODI_ID },
      "Ada has the GitHub app already. Its token is yours to share.",
      2,
    ),
    openPageOffer("m-card", channelId, params, meta),
  );
  return state;
}
