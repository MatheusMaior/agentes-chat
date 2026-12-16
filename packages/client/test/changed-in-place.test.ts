import { describe, expect, test } from "bun:test";
import type { ChannelEvent, Message } from "../src/api/types";
import { applyReceiptEvent, receiptView, seedReceipt } from "../src/realtime/receipts";
import { applyChannelEvent, emptyStreams, runsInChannel, type StreamsState } from "../src/realtime/streams";

/**
 * A run's line that changes in place while the run works on (its provider or its internet is back: "My AI is back")
 * reaches the apps as a `message.created` of a message already there, marked `changed`. It is no answer of the run and
 * no end of it: taken for its end, the row went while the agent worked, and its next calls were dropped.
 */
describe("a run's line changed in place", () => {
  type Ev = Parameters<typeof applyChannelEvent>[1];
  const ev = (e: Record<string, unknown> & { type: string }) => ({ channelId: "c1", ...e }) as unknown as Ev;
  const base = { threadId: "p1", runId: "r1", agentId: "otto" };
  const note = (changed?: true) =>
    ev({
      type: "message.created",
      messageId: "n1",
      message: {
        id: "n1",
        channelId: "c1",
        threadId: "p1",
        author: { type: "agent", id: "otto" },
        body: "My AI is back.",
        mentionedAgentIds: [],
        agentRunId: "r1",
        meta: { bodyCode: "provider_back" },
        createdAt: "2026-12-15T23:00:00.000Z",
      } as unknown as Message,
      ...(changed ? { changed } : {}),
    });
  const play = (events: Ev[], from: StreamsState = emptyStreams) =>
    events.reduce((s, e) => applyChannelEvent(s, e), from);
  // Back from the outage: the run is claimed again and writes.
  const working = () => play([ev({ type: "agent.thinking", ...base }), ev({ type: "agent.typing", ...base })]);

  test("leaves the run's row as it was: its next calls show on it, its reply ends it", () => {
    let s = working();
    expect(applyChannelEvent(s, note(true))).toBe(s);
    s = play([ev({ type: "agent.tool", ...base, tool: "github_get_build", toolUseId: "t1" })], s);
    expect(runsInChannel(s, "c1")[0]?.work).toMatchObject([{ kind: "call", tool: "github_get_build", running: true }]);
    s = play([ev({ type: "agent.tool", ...base, tool: null, toolUseId: "t1" })], s);
    s = applyChannelEvent(
      s,
      ev({
        type: "message.created",
        messageId: "m2",
        message: {
          id: "m2",
          channelId: "c1",
          threadId: "p1",
          author: { type: "agent", id: "otto" },
          body: "O build 812 passou.",
          agentRunId: "r1",
          meta: {},
        } as unknown as Message,
      }),
    );
    expect(runsInChannel(s, "c1")).toEqual([]);
  });

  test("from a server that doesn't say so, it ends the row as before", () => {
    expect(runsInChannel(applyChannelEvent(working(), note()), "c1")).toEqual([]);
  });

  test("the person's message it works on still reads as being answered", () => {
    const asked = {
      id: "p1",
      channelId: "c1",
      threadId: null,
      author: { type: "person", id: "u1" },
      body: "@otto o build passou?",
      mentionedAgentIds: ["otto"],
      agentRunId: null,
      meta: {},
      createdAt: "2026-12-15T22:59:00.000Z",
    } as unknown as Message;
    const receiptEv = (e: Record<string, unknown> & { type: string }) =>
      ({ channelId: "c1", ...e }) as unknown as ChannelEvent;
    let s = seedReceipt({}, asked);
    s = applyReceiptEvent(
      s,
      receiptEv({
        type: "message.routed",
        messageId: "p1",
        seenBy: ["otto"],
        pickedBy: ["otto"],
        runs: [{ agentId: "otto", runId: "r1" }],
      }),
    );
    s = applyReceiptEvent(s, receiptEv({ type: "agent.run", ...base, status: "running" }));
    expect(receiptView(s.p1).status).toEqual({ kind: "claimed", agents: ["otto"] });
    expect(applyReceiptEvent(s, note(true) as ChannelEvent)).toBe(s);
  });
});
