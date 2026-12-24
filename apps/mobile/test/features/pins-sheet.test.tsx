import { expect, test } from "bun:test";
import type { ApiClient, Message } from "@agenteschat/client";
import { controls, GENERAL_ID, meWithRole, ORG_ID, press, seedState, show } from "../render";

const { PinsSheet } = await import("../../src/features/chat/PinsSheet");

/** The pinned messages, one of them, for who the workspace lets do `permissions`; what was asked of its server. */
async function pinned(permissions: string[]) {
  const state = seedState();
  meWithRole(state, permissions);
  const everyone = state.roles?.find((r) => r.kind === "everyone");
  if (everyone) everyone.permissions = [];
  const message = { ...(state.messages[0] as Message), channelId: GENERAL_ID, threadId: null };
  const asked: unknown[] = [];
  const pin = { messageId: message.id, channelId: GENERAL_ID, threadId: null, pinnedByUserId: null };
  await show(<PinsSheet channelId={GENERAL_ID} threadId={null} onPick={() => {}} />, {
    state,
    server: (api) => {
      api.pins = {
        list: async () => [{ ...pin, pinnedAt: message.createdAt, message }],
        unpin: async (...input: unknown[]) => void asked.push(input),
      } as unknown as NonNullable<ApiClient["pins"]>;
    },
  });
  return asked;
}

test("only who may post unpins a message", async () => {
  await pinned(["read"]);
  expect(controls()).toHaveLength(1);
  const asked = await pinned(["read", "post"]);
  await press(/^Unpin the message from /);
  expect(asked).toEqual([[ORG_ID, GENERAL_ID, "m-1"]]);
});
