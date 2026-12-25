import { describe, expect, test } from "bun:test";
import type { AgentWork } from "@agenteschat/client";
import {
  filterCounts,
  filterRows,
  LIST_FILTERS,
  showing,
  showingMore,
  unreadIds,
  wholeList,
} from "../../src/features/chats/filter";
import { type ConversationRow, LIST_FIRST, LIST_MAX, moreRows, starred } from "../../src/features/chats/logic";
import type { RowState } from "../../src/features/chats/now";
import { faceMark, type RowContext, rowFacts, waitsOnMe } from "../../src/features/chats/rowFacts";
import { agent, at, translator } from "./fixtures";

const row = (over: Partial<Extract<ConversationRow, { kind: "channel" }>> = {}): ConversationRow => ({
  kind: "channel",
  key: `c:${over.channelId ?? "c1"}`,
  channelId: "c1",
  name: "vendas",
  topic: "",
  groupId: null,
  last: null,
  at: at(5),
  unread: 0,
  mentions: 0,
  ...over,
});
const dm = (id: string, over: Partial<Extract<ConversationRow, { kind: "dm" }>> = {}): ConversationRow => ({
  kind: "dm",
  key: `d:${id}`,
  channelId: `d-${id}`,
  with: { type: "agent", id, name: id, handle: id },
  last: null,
  at: at(5),
  unread: 0,
  working: false,
  ...over,
});
const keys = (rows: readonly ConversationRow[]) => rows.map((r) => r.key);

describe("the words over the list of conversations", () => {
  const read = row({ channelId: "read" });
  const fresh = row({ channelId: "fresh", unread: 3 });
  const called = row({ channelId: "called", muted: true, mentions: 1 });
  const asked = row({ channelId: "asked" });
  const rows = [read, fresh, called, asked];
  const waits = (r: ConversationRow) => r === asked;

  test("all of them, the ones with something new, the ones waiting on me, each in the list's order", () => {
    expect([...LIST_FILTERS]).toEqual(["all", "unread", "waiting"]);
    expect(filterRows(rows, "all", waits)).toEqual(rows);
    expect(keys(filterRows(rows, "waiting", waits))).toEqual(["c:asked"]);
  });

  test("a channel only in bold is unread, and so is a mention of me in one I silenced", () => {
    expect(keys(filterRows(rows, "unread", waits))).toEqual(["c:fresh", "c:called"]);
  });

  test("reading everything reads the ones that look unread, with a number or not, in the list's order", () => {
    expect(unreadIds([...rows, dm("luma", { unread: 2 }), dm("otto")])).toEqual(["fresh", "called", "d-luma"]);
    expect(unreadIds([read, asked])).toEqual([]);
  });

  test("a word says how many conversations it keeps, not how many messages; the whole list's says none", () => {
    expect(filterCounts(rows, waits)).toEqual({ all: 0, unread: 2, waiting: 1 });
    expect(filterCounts([], waits)).toEqual({ all: 0, unread: 0, waiting: 0 });
  });
});

describe("the list opens with a screen of rows and grows as its end comes near", () => {
  test("a dozen at a time up to its most; from there the whole list opens apart", () => {
    const steps = [LIST_FIRST];
    while (steps.length < 10) steps.push(moreRows(steps.at(-1) ?? 0));
    expect(steps.slice(0, 5)).toEqual([12, 24, 36, 48, 60]);
    expect(steps.at(-1)).toBe(LIST_MAX);
  });

  test("each word's list grows on its own, from the first rows each time it is chosen; the whole one keeps its rows", () => {
    const grown = showingMore(showingMore(wholeList("studio"), "all"), "all");
    const unread = showing(grown, "unread", "all");
    expect(unread).toEqual({ of: "studio", filter: "unread", held: { all: 36, unread: 12, waiting: 12 } });
    const back = showing(showingMore(unread, "unread"), "all", "unread");
    expect(back.held).toEqual({ all: 36, unread: 24, waiting: 12 });
    expect(showing(back, "unread", "all").held).toEqual({ all: 36, unread: 12, waiting: 12 });
    // The same word again changes nothing under the finger.
    expect(showing(grown, "all", "all")).toBe(grown);
  });

  test("back on a word before the list left it, its rows are the ones still on screen", () => {
    const grown = showingMore(showing(wholeList("studio"), "unread", "all"), "unread");
    expect(showing(showing(grown, "waiting", "unread"), "unread", "unread")).toEqual(grown);
  });

  test("a list at its most stays as it is, however often its end is near", () => {
    let view = wholeList("studio");
    for (let i = 0; i < 4; i++) view = showingMore(view, "all");
    expect(view.held.all).toBe(LIST_MAX);
    expect(showingMore(view, "all")).toBe(view);
  });
});

describe("a star on a row", () => {
  test("adds it at the end, or takes off one the person had chosen", () => {
    expect(starred(["agent:ada"], "channel:c1", true)).toEqual(["agent:ada", "channel:c1"]);
    expect(starred(["agent:ada", "channel:c1"], "agent:ada", true)).toEqual(["channel:c1"]);
  });

  test("before any was chosen, an agent of mine becomes a favorite instead of leaving", () => {
    expect(starred(["agent:ada", "agent:otto"], "agent:ada", false)).toEqual(["agent:ada", "agent:otto"]);
    expect(starred(["agent:ada"], "agent:iris", false)).toEqual(["agent:ada", "agent:iris"]);
  });

  test("Favoritos full, nothing is added", () => {
    const full = Array.from({ length: 200 }, (_, i) => `agent:${i}`);
    expect(starred(full, "agent:ada", true)).toBeNull();
  });
});

describe("what waits on me is asked of every conversation without building its words", () => {
  const asks = (over: Partial<Extract<RowState, { kind: "waiting" }>> = {}): RowState => ({
    kind: "waiting",
    wait: "approval",
    title: "Publicar o post",
    agentId: "ada",
    ...over,
  });
  const work = (over: Partial<AgentWork>): AgentWork => ({
    state: "working",
    ask: null,
    since: at(3),
    runId: "r1",
    channelId: "d-ada",
    channelKind: "dm",
    channelName: null,
    threadId: null,
    messageId: null,
    forAgentId: null,
    routine: false,
    count: 1,
    ...over,
  });
  const context = async (job: AgentWork | null, joined: readonly string[] = []): Promise<RowContext> => {
    const ada = agent({ id: "ada", name: "Ada" });
    return {
      t: await translator("en"),
      locale: "en",
      now: Date.now(),
      dir: { agentById: new Map([["ada", ada]]), nameOf: () => "Ada" },
      presence: { person: () => null, agent: () => ({ presence: "available", line: null, work: job }) as never },
      channelName: () => undefined,
      org: null,
      short: () => "",
      joined: (id) => joined.includes(id),
    };
  };

  test("it agrees with what the row says, for a request, a question, work and nothing at all", async () => {
    const cases: [string, ConversationRow, RowState | undefined, AgentWork | null, boolean][] = [
      ["a request in a channel", row(), asks(), null, true],
      ["a request in a DM", dm("ada"), asks(), null, true],
      ["asked with no words", dm("ada"), asks({ title: "" }), null, true],
      ["its work waits on me here", dm("ada"), undefined, work({ state: "you", ask: "approval" }), true],
      ["it works", dm("ada"), undefined, work({}), false],
      ["it waits for someone else", dm("ada"), undefined, work({ state: "approval" }), false],
      ["its computer is offline", dm("ada"), { kind: "computer", computer: "MacBook" }, null, false],
      ["nothing", row(), undefined, null, false],
    ];
    for (const [name, r, state, job, expected] of cases) {
      const ctx = await context(job);
      expect({ name, waits: waitsOnMe(r, state, ctx) }).toEqual({ name, waits: expected });
      expect({ name, said: faceMark(rowFacts(r, state, ctx).line) === "wait" }).toEqual({ name, said: expected });
    }
  });

  test("what an agent asks in a channel of the list waits there, not on its DM too", async () => {
    const job = work({ state: "you", ask: "approval", channelId: "c1" });
    expect(waitsOnMe(dm("ada"), undefined, await context(job, ["c1"]))).toBe(false);
    // A channel I left has no row to say it: its DM does.
    expect(waitsOnMe(dm("ada"), undefined, await context(job))).toBe(true);
  });

  test("a call going on speaks over the wait on the row, and the wait still counts", async () => {
    const ctx = { ...(await context(work({ state: "you", ask: "answer" }))), inCall: () => "In a call" };
    expect(rowFacts(dm("ada"), undefined, ctx).line.kind).toBe("call");
    expect(waitsOnMe(dm("ada"), undefined, ctx)).toBe(true);
  });
});
