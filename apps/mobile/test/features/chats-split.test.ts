import { describe, expect, test } from "bun:test";
import type { ConversationRow } from "../../src/features/chats/logic";
import {
  chatOfHref,
  chatOfRow,
  chooseChat,
  chosenChat,
  chosenKey,
  firstChatOf,
  handoffOf,
  pushedChatOf,
  sameChat,
} from "../../src/features/chats/split";

/** Only what the split reads of a row of Conversas. */
const row = (kind: ConversationRow["kind"], channelId: string, threadId?: string) =>
  ({ kind, key: `${kind}:${channelId}:${threadId ?? ""}`, channelId, threadId }) as unknown as ConversationRow;

describe("the conversation open beside the list (ADR 0212)", () => {
  test("a row opens its conversation, a thread's or a mission's at that thread; an agent with none opens nothing", () => {
    expect(chatOfRow(row("channel", "c1"))).toEqual({ channelId: "c1", threadId: null });
    expect(chatOfRow(row("dm", "d1"))).toEqual({ channelId: "d1", threadId: null });
    expect(chatOfRow(row("thread", "c1", "t1"))).toEqual({ channelId: "c1", threadId: "t1" });
    expect(chatOfRow(row("mission", "c1", "t2"))).toEqual({ channelId: "c1", threadId: "t2" });
    expect(chatOfRow(row("dm", ""))).toBeNull();
    expect(sameChat({ channelId: "c1", threadId: null }, { channelId: "c1", threadId: null })).toBe(true);
    expect(sameChat({ channelId: "c1", threadId: null }, { channelId: "c1", threadId: "t1" })).toBe(false);
    expect(sameChat(null, null)).toBe(true);
  });

  test("with nothing open yet, the list's first conversation: agents never talked to are skipped", () => {
    expect(firstChatOf([row("dm", ""), row("thread", "c2", "t9"), row("channel", "c3")])).toEqual({
      channelId: "c2",
      threadId: "t9",
    });
    expect(firstChatOf([row("dm", "")])).toBeNull();
    expect(firstChatOf([])).toBeNull();
  });

  test("the choice is kept per workspace; a new visit of the same conversation draws its pane afresh", () => {
    expect(chosenChat("org-split-a")).toBeNull();
    expect(chosenKey("org-split-a")).toBeNull();
    chooseChat("org-split-a", { channelId: "c1", threadId: null });
    expect(chosenChat("org-split-a")).toEqual({ channelId: "c1", threadId: null });
    const first = chosenKey("org-split-a");
    // The same conversation again keeps its pane (a redraw, a second tap on its row).
    chooseChat("org-split-a", { channelId: "c1", threadId: null });
    expect(chosenKey("org-split-a")).toBe(first);
    // Handed over from a pushed screen, it opens afresh at the place handed with it.
    chooseChat("org-split-a", { channelId: "c1", threadId: null }, true);
    expect(chosenKey("org-split-a")).not.toBe(first);
    expect(chosenKey("org-split-a")?.startsWith("c1::")).toBe(true);
    chooseChat("org-split-a", { channelId: "c1", threadId: "t1" });
    expect(chosenChat("org-split-a")).toEqual({ channelId: "c1", threadId: "t1" });
    // Another workspace has its own.
    expect(chosenChat("org-split-b")).toBeNull();
  });

  test("the conversation pushed over the tabs is the main stack's chat route on top, and nothing else", () => {
    const chat = ["(app)", "(main)", "chat", "[channelId]"];
    expect(pushedChatOf(chat, { channelId: "c1" })).toEqual({ channelId: "c1", threadId: null });
    expect(pushedChatOf(chat, { channelId: "c1", thread: "t1", m: "m1" })).toEqual({ channelId: "c1", threadId: "t1" });
    // A thread id equal to its channel's is the channel (as `chatHref` writes it).
    expect(pushedChatOf(chat, { channelId: "c1", thread: "c1" })).toEqual({ channelId: "c1", threadId: null });
    expect(pushedChatOf(chat, { channelId: "../x" })).toBeNull();
    expect(pushedChatOf(["(app)", "(main)", "(tabs)", "(chats)"], { channelId: "c1" })).toBeNull();
    expect(pushedChatOf(["(app)", "(main)", "agent", "[id]"], { id: "a1" })).toBeNull();
    expect(pushedChatOf(["(app)", "consultation", "[id]"], { channelId: "c1" })).toBeNull();
  });

  test("a conversation's address opens in the split; an agent's request for help stays on its pushed screen", () => {
    expect(chatOfHref("/chat/c1")).toEqual({ channelId: "c1", threadId: null });
    expect(chatOfHref("/chat/c1?thread=t1")).toEqual({ channelId: "c1", threadId: "t1" });
    expect(chatOfHref("/chat/c1?thread=t1&m=m2")).toEqual({ channelId: "c1", threadId: "t1" });
    expect(chatOfHref("/chat/c1?m=m2&still=1")).toEqual({ channelId: "c1", threadId: null });
    expect(chatOfHref("/chat/c1?handoff=h1")).toBeNull();
    expect(chatOfHref("/agent/a1")).toBeNull();
    expect(chatOfHref("/chat/c1/x")).toBeNull();
    expect(chatOfHref("/routines")).toBeNull();
  });

  test("closing the device pushes the open conversation; opening it shows the pushed one in the split", () => {
    const open = { channelId: "c1", threadId: null };
    const pushed = { channelId: "c2", threadId: "t2" };
    // Wide to compact with the split on screen: the conversation it shows is pushed.
    expect(handoffOf(true, false, { splitShown: true, chosen: open, pushed: null })).toEqual({
      kind: "push",
      chat: open,
    });
    // Another tab, or a screen pushed over the split: nothing moves.
    expect(handoffOf(true, false, { splitShown: false, chosen: open, pushed: null })).toBeNull();
    expect(handoffOf(true, false, { splitShown: true, chosen: null, pushed: null })).toBeNull();
    // Compact to wide with a conversation pushed over the tabs: back on the tabs, it opens in the split.
    expect(handoffOf(false, true, { splitShown: false, chosen: open, pushed })).toEqual({
      kind: "split",
      chat: pushed,
    });
    expect(handoffOf(false, true, { splitShown: true, chosen: open, pushed: null })).toBeNull();
    // No change of size class: nothing.
    expect(handoffOf(true, true, { splitShown: true, chosen: open, pushed })).toBeNull();
    expect(handoffOf(false, false, { splitShown: true, chosen: open, pushed })).toBeNull();
  });
});
