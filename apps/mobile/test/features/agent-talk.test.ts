import { expect, test } from "bun:test";
import { type TalkNotice, talkNoticeOf } from "@agenteschat/client/lib/talk-line";
import { talkMentionHref } from "../../src/features/chat/logic";

test("another agent's @mention in a channel draws the talk card in the DM; a tap opens it where it was written", () => {
  const mention = (refs: Record<string, string>) =>
    talkNoticeOf({
      notice: {
        kind: "hand_off",
        text: "x",
        refs: { askerAgentId: "theo", agentId: "atlas", question: "q", mention: "m1", mentionIn: "general", ...refs },
      },
    }) as TalkNotice;
  expect(talkMentionHref(mention({ mentionThread: "root" }))).toBe("/chat/general?thread=root&m=m1");
  expect(talkMentionHref(mention({}))).toBe("/chat/general?m=m1");
  const handOff = talkNoticeOf({
    notice: { kind: "hand_off", text: "x", refs: { consultationId: "c1", askerAgentId: "theo", agentId: "atlas" } },
  }) as TalkNotice;
  expect(talkMentionHref(handOff)).toBeNull();
});
