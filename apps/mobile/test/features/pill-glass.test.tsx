import { describe, expect, test } from "bun:test";
import type { ApiClient, WaitingItem } from "@agenteschat/client";
import { useQueryClient } from "@tanstack/react-query";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { above, Before, openChat, pass } from "../chat";
import { chatList, given, motion } from "../native";
import { ADA_ID, ENG_ID, pressable } from "../render";

motion.less = false;

/** Ada asks me something in a thread of #eng: a pill over the field leads there. */
const question: WaitingItem = {
  id: "w-1",
  kind: "agent_question",
  asker: { type: "agent", id: ADA_ID },
  source: { channelId: ENG_ID, threadId: "m-9", messageId: "q-1" },
  question: "Which logo?",
  since: new Date().toISOString(),
};
/** What the server says waits for me. */
const waiting = (items: () => WaitingItem[]) => (api: ApiClient) => {
  api.notifications.waiting = async () => ({ items: items(), count: items().length });
};
const pill = () => pressable("Question from Ada · Open thread") as Element;
const asked = (style: unknown) => (typeof style === "string" ? style : (style as { style: string }).style);
/** The pill's glass: what the system was asked for as it was first drawn, and now. */
function glass() {
  const at = [...pill().querySelectorAll("div")].map((el) => given.get(el)).find((p) => p?.glassEffectStyle);
  if (!at) throw new Error("the pill has no glass");
  return { first: asked(at.first), now: asked(at.glassEffectStyle) };
}
const nothingEnters = () => [...above(pill())].every((at) => !given.get(at)?.entering);

// The system draws no glass it is asked for under an opacity, and what enters by a layout animation starts at none: the
// pill's words then stand on the conversation's own.
describe("the glass of what waits out of view", () => {
  test("a conversation that opens with it asks for it at once", async () => {
    await openChat({
      over: <Before set={() => Object.assign(chatList, { ready: false })} />,
      server: waiting(() => [question]),
    });
    expect(glass()).toEqual({ first: "regular", now: "regular" });
    expect(nothingEnters()).toBe(true);
  });

  test("one that comes later brings it in by a transition of its own", async () => {
    let items: WaitingItem[] = [];
    let readAgain = () => {};
    const Live = () => {
      const client = useQueryClient();
      readAgain = () => void client.invalidateQueries();
      return null;
    };
    await openChat({
      over: <Live />,
      server: waiting(() => items),
    });
    items = [question];
    await act(async () => readAgain());
    await pass();
    expect(glass()).toEqual({ first: "none", now: "regular" });
    expect(nothingEnters()).toBe(true);
  });
});
