import { afterEach, describe, expect, test } from "bun:test";
import { type ApiClient, ApiError, type Message } from "@agenteschat/client";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { above, layOut, message, openChat, pansOf, pass } from "../chat";
import { given } from "../native";
import {
  ADA_ID,
  asked,
  ENG_ID,
  type FakeState,
  GENERAL_ID,
  on,
  phone,
  press,
  pressable,
  seedState,
  show,
  toPress,
  until,
  words,
} from "../render";

const { ForwardScreen } = await import("../../src/features/forward/ForwardScreen");
const { HoldMenu } = await import("../../src/features/chat/hold/HoldMenu");
const { forwardingNow, setForwarding } = await import("../../src/features/forward/draft");

const PASSED = {
  forwarded: {
    messageId: "m-away",
    author: { type: "agent", id: ADA_ID },
    authorName: "Ada",
    body: "The build is green again.",
    createdAt: "2026-10-14T13:05:00.000Z",
  },
};
const mine = (state: FakeState) => ({ type: "person" as const, id: state.me?.user.id ?? "" });
const posts = (state: FakeState) =>
  asked(state, "chat.post").map((args) => args as unknown as [string, string, Record<string, unknown>]);

describe("the Forward sheet", () => {
  let forwarding: Message;
  const open = async (server?: (api: ApiClient) => void) => {
    const state = seedState();
    forwarding = message({ body: "Deploy at three" });
    state.messages.push(forwarding);
    setForwarding(forwarding);
    await show(<ForwardScreen />, { state, ...(server ? { server } : {}) });
    await until(() => expect(pressable(/^general/)).not.toBeNull());
    return { state };
  };

  test("takes the message to every conversation picked, never offering the one it is in", async () => {
    const { state } = await open();
    expect(words()).toContain("Deploy at three");
    expect(pressable(/^eng/)).toBeNull();
    await press(/^general/);
    await press(/^João/);
    await press("Forward");
    await until(() => expect(posts(state)).toHaveLength(2));
    for (const [, , body] of posts(state)) expect(body.forward).toBe(forwarding.id);
    expect(new Set(posts(state).map(([, channel]) => channel)).size).toBe(2);
    await until(() => expect(phone.back).toBe(1));
    expect(words()).toContain("Forwarded to #general and João");
  });

  test("the one it couldn't reach stays checked, and only that one is tried again", async () => {
    let refuses = true;
    const { state } = await open((api) => {
      const { post } = api.chat;
      api.chat.post = async (orgId, channelId, input) => {
        const sent = await post(orgId, channelId, input);
        if (refuses && channelId === GENERAL_ID) throw new ApiError(403, "channel.read_only", "no");
        return sent;
      };
    });
    await press(/^general/);
    await press(/^João/);
    await press("Forward");
    await until(() => expect(words()).toContain("Not forwarded to #general"));
    expect(phone.back).toBe(0);
    refuses = false;
    await press("Forward");
    await until(() => expect(phone.back).toBe(1));
    const [first, , again] = posts(state);
    expect(posts(state)).toHaveLength(3);
    expect(again).toEqual(first as never);
  });
});

describe("a message passed on", () => {
  afterEach(() => {
    phone.width = 390;
  });

  test("shows whose words they are, once, under what its sender said", async () => {
    const state = seedState();
    state.messages = [
      message({ body: "Good news", author: mine(state), meta: PASSED }),
      message({ body: "", meta: PASSED, channelId: ENG_ID }),
    ];
    await openChat({ state });
    const shown = words();
    expect(shown.split("The build is green again.")).toHaveLength(3);
    expect(shown.split("Forwarded from")).toHaveLength(3);
    expect(shown.indexOf("Good news")).toBeLessThan(shown.indexOf("The build is green again."));
  });
});

test("the menu passes a message on, and copies the words of one that only passes another on", async () => {
  const state = seedState();
  state.messages = [message({ body: "", meta: PASSED })];
  await openChat({ state, over: <HoldMenu /> });
  const held = async () => {
    const hold = pansOf(on().getByText("The build is green again.")).find((pan) => pan.activateAfterLongPress);
    await act(async () => hold?.onActivate({ absoluteX: 0, absoluteY: 0 }));
    await pass();
    const sized = [...above(toPress("Close"))].find((at) => given.get(at)?.onLayout) as Element;
    await act(async () => layOut(sized, { width: 390, height: 844 }));
    await pass();
  };
  await held();
  await press("Copy text");
  await until(() => expect(phone.copied).toEqual(["The build is green again."]));
  await pass(400);
  await held();
  await press("Forward");
  await until(() => expect(phone.opened).toContain("/forward"));
  expect(forwardingNow()?.id).toBe(state.messages[0]?.id);
});
