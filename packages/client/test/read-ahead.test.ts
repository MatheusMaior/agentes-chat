import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import {
  AHEAD_AGAIN_MS,
  AHEAD_GATHER_MS,
  type ApiClient,
  createReadAhead,
  keys,
  MESSAGES_PAGE,
  type Message,
  nextAhead,
  openConversation,
  readNews,
} from "../src/index";

/*
 * On a phone nothing says which conversation the finger is about to open, so what was said in the likely ones is read
 * before the tap: only what is new, each conversation no more often than it should, the most likely first.
 */

const AT = Date.parse("2026-12-23T18:00:00Z");
const msg = (n: number, over: Partial<Message> = {}): Message => ({
  id: `m${n}`,
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "u1" },
  body: `linha ${n}`,
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {},
  createdAt: new Date(AT + n * 60_000).toISOString(),
  ...over,
});

/** A server with these messages, and what it was asked. `hold` keeps its next answers until what it returns is run. */
function server(all: Message[]) {
  const asked: string[] = [];
  let answers: Promise<void> = Promise.resolve();
  const api = {
    chat: {
      messages: async (_org: string, _channel: string, { after }: { after?: string } = {}) => {
        asked.push(after ? `after ${after.slice(11, 16)}` : "whole");
        await answers;
        return all.filter((m) => !after || m.createdAt > after).slice(-MESSAGES_PAGE);
      },
    },
    threads: {
      inChannel: async () => {
        asked.push("threads");
        return { threads: [] };
      },
    },
    agents: {
      consultations: async () => {
        asked.push("questions");
        return [];
      },
    },
  } as unknown as ApiClient;
  const hold = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    answers = promise;
    return resolve;
  };
  return { api, asked, hold };
}

const page = keys.messages("o1", "c1");
/** A conversation kept from before: its page, read `at`, and what its rows wait for. */
function kept(qc: QueryClient, messages: Message[], at = AT) {
  qc.setQueryData(page, messages, { updatedAt: at });
  qc.setQueryData(keys.channelThreads("o1", "c1", "all"), { threads: [] });
  qc.setQueryData(keys.consultations("o1", "c1"), []);
}
const ids = (qc: QueryClient) => qc.getQueryData<Message[]>(page)?.map((m) => m.id);

test("news joins the page kept here, which is still read whole as it opens", async () => {
  const qc = new QueryClient();
  const { api, asked } = server([msg(1), msg(2), msg(3), msg(4)]);
  const mine = msg(5, { id: "sending", local: "pending", clientId: "c-1" });
  kept(qc, [msg(1), msg(2, { body: "como era" }), mine]);
  await readNews(qc, api, "o1", "c1");
  // From a minute before the newest one the server wrote: a message placed a little earlier is not missed.
  expect(asked).toEqual(["after 18:01"]);
  expect(ids(qc)).toEqual(["m1", "m2", "m3", "m4", "sending"]);
  const state = qc.getQueryState(page);
  expect(state?.isInvalidated).toBe(true);
  expect(state?.dataUpdatedAt).toBe(AT);
});

test("with nothing kept, a part of it missing or more news than a page holds, it is read whole", async () => {
  const qc = new QueryClient();
  const { api, asked } = server(Array.from({ length: MESSAGES_PAGE + 20 }, (_, i) => msg(i)));
  await readNews(qc, api, "o1", "c1");
  expect(asked.splice(0).sort()).toEqual(["questions", "threads", "whole"]);
  // With no screen on it nothing keeps it current (a reaction, a reply in a thread): its opening reads it again.
  expect(qc.getQueryState(page)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(keys.channelThreads("o1", "c1", "all"))?.isInvalidated).toBe(true);

  qc.clear();
  qc.setQueryData(page, [msg(1)]);
  await qc.invalidateQueries({ queryKey: page, refetchType: "none" });
  await readNews(qc, api, "o1", "c1");
  expect(asked.splice(0).sort()).toEqual(["questions", "threads", "whole"]);

  qc.clear();
  kept(qc, [msg(1)]);
  await qc.invalidateQueries({ queryKey: page, refetchType: "none" });
  await readNews(qc, api, "o1", "c1");
  expect(asked.slice(0, 2)).toEqual(["after 18:00", "whole"]);
  expect(ids(qc)).toHaveLength(MESSAGES_PAGE);
  expect(ids(qc)?.[0]).toBe("m20");
});

test("opened while its news was on its way, a conversation keeps what it has now", async () => {
  const qc = new QueryClient();
  const world = server([msg(1), msg(2)]);
  kept(qc, [msg(1)]);
  const answer = world.hold();
  const reading = readNews(qc, world.api, "o1", "c1");
  const close = openConversation(qc, "o1", "c1");
  qc.setQueryData(page, [msg(1), msg(2, { body: "editada" })]);
  answer();
  await reading;
  expect(qc.getQueryData<Message[]>(page)?.[1]?.body).toBe("editada");
  expect(qc.getQueryState(page)?.isInvalidated).toBe(false);
  close();
});

test("opened while it was read whole, a conversation is as fresh as that read: its screen has it from there", async () => {
  const qc = new QueryClient();
  const world = server([msg(1)]);
  const answer = world.hold();
  const reading = readNews(qc, world.api, "o1", "c1");
  const close = openConversation(qc, "o1", "c1");
  answer();
  await reading;
  expect(ids(qc)).toEqual(["m1"]);
  expect(qc.getQueryState(page)?.isInvalidated).toBe(false);
  close();
});

test("the first one not ready comes next, one just read waits its turn, and none is asked twice for one message", () => {
  const rows = [
    { id: "open", lastId: "a2" },
    { id: "busy", lastId: "b9" },
    { id: "thread", lastId: "t1" },
    { id: "news", lastId: "n4" },
  ];
  const reads = new Map([
    ["busy", { lastId: "b8", at: AT - 1000 }],
    ["thread", { lastId: "t1", at: 0 }],
  ]);
  const here = (row: { id: string }) => row.id === "open";
  expect(nextAhead(rows, { here, reads, now: AT })).toEqual({ row: { id: "news", lastId: "n4" }, wait: 0 });
  // Only the busy one is left: in what remains of its wait.
  const left = rows.filter((r) => r.id !== "news");
  expect(nextAhead(left, { here, reads, now: AT })).toEqual({
    row: { id: "busy", lastId: "b9" },
    wait: AHEAD_AGAIN_MS - 1000,
  });
  expect(nextAhead(left, { here, reads, now: AT + AHEAD_AGAIN_MS })?.wait).toBe(0);
  expect(nextAhead([rows[0] as (typeof rows)[0]], { here, reads, now: AT })).toBeNull();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("lines said in a row are one read, taken from the device first, and nothing goes on once it stops", async () => {
  const has = new Map<string, string>();
  const onDevice = new Map([["a", "a1"]]);
  const did: string[] = [];
  const ahead = createReadAhead({
    here: (row) => has.get(row.id) === row.lastId,
    saved: (id) => {
      const copy = onDevice.get(id);
      if (!copy) return false;
      onDevice.delete(id);
      has.set(id, copy);
      did.push(`${id} from the device`);
      return true;
    },
    read: async (id) => {
      did.push(`${id} read`);
      has.set(id, id === "a" ? "a3" : "b1");
    },
    whenFree: (run) => {
      run();
      return () => {};
    },
  });
  ahead.follow([{ id: "a", lastId: "a2" }]);
  ahead.follow([
    { id: "a", lastId: "a3" },
    { id: "b", lastId: "b1" },
  ]);
  expect(did).toEqual([]);
  await wait(AHEAD_GATHER_MS + 60);
  expect(did).toEqual(["a from the device", "a read", "b read"]);
  ahead.follow([{ id: "c", lastId: "c1" }]);
  ahead.stop();
  await wait(AHEAD_GATHER_MS + 60);
  expect(did).toHaveLength(3);
});
