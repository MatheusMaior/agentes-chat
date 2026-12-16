import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { ChannelEvent, Message } from "../src/api/types";
import { barStep } from "../src/lib/work";
import { applyReceiptEvent, receiptView, seedReceipt } from "../src/realtime/receipts";
import {
  agentStateIn,
  agentWorkingIn,
  applyChannelEvent,
  emptyStreams,
  expectReply,
  runsInChannel,
  type StreamsState,
  workingSinceOf,
} from "../src/realtime/streams";

/**
 * A run that posts an answer and goes on working (ADR 0112: an answer written while the person wrote again, an early
 * answer of a computer brain, a reply the turn's end sends back to work) keeps its working row: the server says so on
 * that message (`goesOn`), and the row starts over as a new stretch of work. Taken for the run's end, the row went
 * while the agent kept working, and every later event of the run was dropped: the sidebar said "Trabalhando" and the
 * conversation showed nothing.
 */

const T0 = Date.parse("2026-12-15T23:00:00.000Z");
const at = (ms: number) => setSystemTime(new Date(T0 + ms));
afterEach(() => setSystemTime());

type Ev = Parameters<typeof applyChannelEvent>[1];
// A DM: flat, its run answers in the main timeline (thread null).
const base = { channelId: "dm1", threadId: null, runId: "r1", agentId: "lia" };
const running = { type: "agent.run", ...base, status: "running" } as unknown as Ev;
const typing = { type: "agent.typing", ...base } as unknown as Ev;
const tool = (name: string | null, id: string) =>
  ({ type: "agent.tool", ...base, tool: name, toolUseId: id }) as unknown as Ev;
const reply = (id: string, body: string, goesOn?: true) =>
  ({
    type: "message.created",
    channelId: "dm1",
    messageId: id,
    message: {
      id,
      channelId: "dm1",
      threadId: null,
      agentRunId: "r1",
      author: { type: "agent", id: "lia" },
      body,
      meta: {},
    } as unknown as Message,
    ...(goesOn ? { goesOn } : {}),
  }) as ChannelEvent;
const play = (events: Ev[], from: StreamsState = emptyStreams) =>
  events.reduce((s, e) => applyChannelEvent(s, e), from);
/** The translator's key, so the bar's words read without a language. */
const words = ((key: string) => key) as never;

describe("an answer its run posts and goes on from", () => {
  test("keeps the run's row: thinking again, counted from that answer, its work so far left to it", () => {
    at(0);
    let s = play([running, tool("list_routines", "t1"), tool(null, "t1"), typing]);
    expect(runsInChannel(s, "dm1")[0]?.status).toBe("running");
    at(40_000);
    s = applyChannelEvent(s, reply("m2", "Combinado: libero o grupo às 9h.", true));
    const [row] = runsInChannel(s, "dm1");
    expect(row).toMatchObject({ runId: "r1", status: "thinking" });
    // A new stretch: "Pensando…" from the answer, as the server counts it (`working_since`).
    expect(workingSinceOf(row ?? { startedAt: 0 })).toBe(T0 + 40_000);
    expect(row?.work ?? []).toEqual([]);
    expect(barStep(words, row ?? { status: "running" })).toBe("chat.wait.thinking");
    // The sidebar and the faces read the same row: still at work here.
    expect(agentWorkingIn(s, "lia")).toBe("dm1");
    expect(agentStateIn(s, "lia", "dm1")).toBe("thinking");
    expect(s.finished.r1).toBeUndefined();
  });

  test("its next calls show on that row, and its last reply ends it", () => {
    at(0);
    let s = play([running, typing, reply("m2", "Combinado.", true)]);
    at(5000);
    s = play([tool("gmail_list_scheduled", "t2")], s);
    expect(runsInChannel(s, "dm1")[0]?.work).toMatchObject([
      { kind: "call", tool: "gmail_list_scheduled", running: true },
    ]);
    s = play([tool(null, "t2"), typing], s);
    expect(runsInChannel(s, "dm1")[0]?.status).toBe("running");
    s = applyChannelEvent(s, reply("m3", "Sim: dois e-mails programados para amanhã."));
    expect(runsInChannel(s, "dm1")).toEqual([]);
    expect(s.finished.r1).toBeDefined();
  });

  test("an answer that says nothing of the kind still ends the run (an older server, or its last reply)", () => {
    const s = play([running, typing, reply("m2", "Combinado.")]);
    expect(runsInChannel(s, "dm1")).toEqual([]);
    expect(play([tool("gmail_list_scheduled", "t2")], s).runs.r1).toBeUndefined();
  });

  test("a late line of what it was about to do says nothing over the new stretch", () => {
    let s = play([running, typing, reply("m2", "Combinado.", true)]);
    s = applyChannelEvent(s, { type: "agent.intent", ...base, text: "Abrindo o grupo" } as unknown as Ev);
    expect(runsInChannel(s, "dm1")[0]?.intent).toBeUndefined();
  });

  test("the guess for the message the person sent meanwhile is that same run, not a second row", () => {
    let s = play([running, typing]);
    // Sent while it answered: the app guesses a "pensando…" for it.
    s = expectReply(s, { channelId: "dm1", threadId: "m4", agentId: "lia", messageId: "m4" });
    expect(runsInChannel(s, "dm1")).toHaveLength(2);
    s = applyChannelEvent(s, reply("m2", "Combinado.", true));
    expect(runsInChannel(s, "dm1").map((r) => r.runId)).toEqual(["r1"]);
  });

  test("a run this app took for ended (it missed its return from a wait) shows again", () => {
    let s = play([running, { type: "agent.run", ...base, status: "waiting_input" } as unknown as Ev]);
    expect(runsInChannel(s, "dm1")).toEqual([]);
    // Its return after the answer went by while this device wasn't listening.
    at(1000);
    s = applyChannelEvent(s, reply("m2", "Combinado.", true));
    expect(runsInChannel(s, "dm1")[0]).toMatchObject({
      runId: "r1",
      agentId: "lia",
      threadId: null,
      status: "thinking",
    });
    expect(s.finished.r1).toBeUndefined();
  });

  test("too big for its event: the row stays, and nothing waits on that answer as the run's end", () => {
    let s = play([running, typing]);
    s = applyChannelEvent(s, {
      type: "message.created",
      channelId: "dm1",
      messageId: "m2",
      threadId: null,
      agentRunId: "r1",
      authorUserId: null,
      goesOn: true,
    } as ChannelEvent);
    expect(runsInChannel(s, "dm1")[0]?.status).toBe("thinking");
    expect(s.landing?.r1).toBeUndefined();
  });

  test("in a thread, the person's messages it works on still read as being answered until its last reply", () => {
    // Asked in a channel, answered in that message's thread, with a second request steered into the same run.
    const asked = {
      id: "p1",
      channelId: "c1",
      threadId: null,
      author: { type: "person", id: "u1" },
      body: "@lia abre o grupo?",
      mentionedAgentIds: ["lia"],
      agentRunId: null,
      meta: {},
      createdAt: "2026-12-15T23:00:00.000Z",
    } as unknown as Message;
    const ev = (e: Record<string, unknown> & { type: string }) =>
      ({ channelId: "c1", ...e }) as unknown as ChannelEvent;
    const answer = (id: string, goesOn?: true) =>
      ev({
        type: "message.created",
        messageId: id,
        message: { ...asked, id, threadId: "p1", author: { type: "agent", id: "lia" }, agentRunId: "r1" },
        ...(goesOn ? { goesOn } : {}),
      });
    let s = seedReceipt({}, asked);
    s = seedReceipt(s, { ...asked, id: "p2", threadId: "p1", body: "e os e-mails programados?" } as Message);
    s = applyReceiptEvent(
      s,
      ev({
        type: "message.routed",
        messageId: "p1",
        seenBy: ["lia"],
        pickedBy: ["lia"],
        runs: [{ agentId: "lia", runId: "r1" }],
      }),
    );
    s = applyReceiptEvent(s, ev({ type: "agent.run", threadId: "p1", runId: "r1", agentId: "lia", status: "running" }));
    s = applyReceiptEvent(s, {
      type: "agent.run.steered",
      channelId: "c1",
      runId: "r1",
      agentId: "lia",
      messageId: "p2",
    });
    expect(receiptView(s.p2).status).toEqual({ kind: "claimed", agents: ["lia"] });
    // Its answer to the first: it still works on the second, as the server's receipts say until the run ends.
    expect(applyReceiptEvent(s, answer("m2", true))).toBe(s);
    s = applyReceiptEvent(s, answer("m3"));
    expect(receiptView(s.p1).status).toEqual({ kind: "handled", agents: ["lia"] });
    expect(receiptView(s.p2).status).toEqual({ kind: "handled", agents: ["lia"] });
  });

  test("a routine's run in the background never gets a row from it", () => {
    let s = applyChannelEvent(emptyStreams, { ...running, background: true } as unknown as Ev);
    s = applyChannelEvent(s, reply("m2", "Combinado.", true));
    expect(runsInChannel(s, "dm1")).toEqual([]);
  });
});
