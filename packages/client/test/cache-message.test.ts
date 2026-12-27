import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { ApiClient, Approval, Message, ThreadInfo, ThreadPage, WaitingList, WorkView } from "../src/index";
import {
  cacheContinued,
  cachedThreadInfo,
  cacheMessage,
  cacheMovedMessages,
  cacheReceipts,
  catchUpChannel,
  changeMessage,
  keys,
  loadThreadRange,
  MESSAGES_PAGE,
  messagesQuery,
  outbox,
  refreshRepliedThread,
  removeMessage,
  repliedThread,
  startThreadCache,
} from "../src/index";
import { withLocalCopies } from "../src/lib/timeline";

const msg = (over: Partial<Message>): Message => ({
  id: "m",
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "u1" },
  body: "muito bom",
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {},
  createdAt: "2026-10-16T04:24:00.000Z",
  ...over,
});

const replyTo = (messageId: string, excerpt: string) => ({
  messageId,
  threadId: null,
  author: { type: "person" as const, id: "u1" },
  authorName: "Ana",
  excerpt,
});

test("a deleted message leaves every list, with its pin and its words in the replies; a root its thread needs is a tombstone", () => {
  const qc = new QueryClient();
  const main = keys.messages("org", "c1");
  const thread = keys.thread("org", "c1", "root");
  const older = keys.olderPages("org", "c1");
  const root = msg({ id: "root" });
  const said = msg({ id: "said", body: "sai" });
  const reply = msg({ id: "reply", threadId: "root", meta: { replyTo: replyTo("said", "sai"), other: 1 } });
  const untouched = [msg({ id: "x" })];
  qc.setQueryData(main, [root, said]);
  qc.setQueryData(thread, [root, reply]);
  qc.setQueryData(older, { pages: [said, reply], done: true });
  qc.setQueryData(keys.pins("org", "c1"), [{ messageId: "said" }, { messageId: "root" }]);
  qc.setQueryData(keys.messages("org", "c2"), untouched);
  removeMessage(qc, "org", { channelId: "c1", threadId: null, messageId: "said" });
  expect(qc.getQueryData(main)).toEqual([root]);
  const gone = { ...reply, meta: { other: 1, replyTo: { ...replyTo("said", ""), authorName: "", deleted: true } } };
  expect(qc.getQueryData(thread)).toEqual([root, gone]);
  expect(qc.getQueryData(older)).toEqual({ pages: [gone], done: true });
  expect(qc.getQueryData(keys.pins("org", "c1"))).toEqual([{ messageId: "root" }]);
  expect(qc.getQueryData(keys.messages("org", "c2"))).toBe(untouched);
  const tombstone = msg({ id: "root", body: "Message deleted", deleted: true });
  removeMessage(qc, "org", { channelId: "c1", threadId: null, messageId: "root", tombstone });
  expect(qc.getQueryData(main)).toEqual([tombstone]);
  expect(qc.getQueryData(thread)).toEqual([tombstone, gone]);
  // Brought back, it is itself again in both, and nothing says it is gone.
  changeMessage(qc, "org", root);
  for (const key of [main, thread])
    expect((qc.getQueryData<Message[]>(key) ?? [])[0]).toEqual({ ...root, deleted: undefined } as Message);
  qc.clear();
});

test("an edited message says its new words where it is and in the replies to it, and enters no list it isn't in", () => {
  const qc = new QueryClient();
  const main = keys.messages("org", "c1");
  const thread = keys.thread("org", "c1", "root");
  const work = { id: "w" } as WorkView;
  const root = msg({ id: "root", body: "antes" });
  const reply = msg({ id: "reply", threadId: "root", meta: { replyTo: replyTo("root", "antes") } });
  qc.setQueryData(main, [root]);
  // Only the thread's own list carries the works handed into it.
  qc.setQueryData(thread, [{ ...root, handedWorks: [work] }, reply]);
  const edited = { ...root, body: "**depois**", editedAt: "2026-10-16T05:00:00.000Z" };
  changeMessage(qc, "org", edited);
  expect(qc.getQueryData<Message[]>(main)?.[0]).toMatchObject({ body: "**depois**", editedAt: edited.editedAt });
  expect(qc.getQueryData<Message[]>(thread)).toMatchObject([
    { body: "**depois**", handedWorks: [work] },
    { meta: { replyTo: { excerpt: "depois", authorName: "Ana" } } },
  ]);
  // Older than a full page: it comes with its own page, not on top of this one.
  const page = Array.from({ length: MESSAGES_PAGE }, (_, i) =>
    msg({ id: `p${i}`, createdAt: new Date(Date.UTC(2026, 9, 17, 0, i)).toISOString() }),
  );
  qc.setQueryData(main, page);
  changeMessage(qc, "org", { ...edited, id: "old" });
  expect(qc.getQueryData<Message[]>(main)).toHaveLength(MESSAGES_PAGE);
  changeMessage(qc, "org", { ...edited, id: "new", createdAt: "2026-10-17T00:00:30.000Z" });
  expect(qc.getQueryData<Message[]>(main)?.[1]?.id).toBe("new");
  qc.clear();
});

test("a late answer to an edit covers no newer words and brings back nothing deleted; an Undo does", () => {
  const qc = new QueryClient();
  const main = keys.messages("org", "c1");
  const older = keys.olderPages("org", "c1");
  const at = (s: number) => `2026-10-16T05:00:0${s}.000Z`;
  const said = msg({ id: "said", body: "newer", editedAt: at(2) });
  const old = msg({ id: "old", createdAt: "2026-10-15T00:00:00.000Z" });
  const root = msg({ id: "root", createdAt: "2026-10-16T04:23:00.000Z", body: "", deleted: true });
  qc.setQueryData(main, [root, said]);
  qc.setQueryData(older, { pages: [old], done: true });
  changeMessage(qc, "org", { ...said, body: "older", editedAt: at(1) }, false);
  expect(qc.getQueryData<Message[]>(main)?.[1]).toBe(said);
  const answer = { ...root, body: "edited", deleted: undefined, editedAt: at(3) };
  changeMessage(qc, "org", answer, false);
  expect(qc.getQueryData<Message[]>(main)?.[0]).toBe(root);
  removeMessage(qc, "org", { channelId: "c1", threadId: null, messageId: "said" });
  changeMessage(qc, "org", { ...said, editedAt: at(4) }, false);
  expect(qc.getQueryData<Message[]>(main)).toEqual([root]);
  changeMessage(qc, "org", answer);
  changeMessage(qc, "org", said);
  expect(qc.getQueryData<Message[]>(main)).toMatchObject([{ body: "edited" }, { body: "newer" }]);
  qc.clear();
});

test("a message whose forwarded original was deleted loses its words where it is and in the replies to it, until Undo", () => {
  const qc = new QueryClient();
  const main = keys.messages("org", "c1");
  const card = (left: object) => ({ forwarded: { messageId: "far", author: { type: "person", id: "u2" }, ...left } });
  const alone = msg({ id: "alone", body: "", meta: card({ authorName: "Bia", body: "the draft" }) });
  const beside = { ...alone, id: "beside", body: "look at this" };
  const replies = [alone, beside].map((m) =>
    msg({ id: `to-${m.id}`, meta: { replyTo: replyTo(m.id, m.body || "the draft") } }),
  );
  qc.setQueryData(main, [alone, beside, ...replies]);
  qc.setQueryData(keys.channels("org"), [{ id: "c1", name: "eng" }]);
  const gone = card({ authorName: "", body: "", deleted: true });
  for (const m of [alone, beside]) changeMessage(qc, "org", { ...m, meta: gone });
  expect(qc.getQueryData<Message[]>(main)).toMatchObject([
    { body: "", meta: { forwarded: { body: "", deleted: true } } },
    { body: "look at this", meta: { forwarded: { body: "", deleted: true } } },
    { meta: { replyTo: { excerpt: "", authorName: "", deleted: true } } },
    { meta: { replyTo: { excerpt: "look at this", authorName: "Ana" } } },
  ]);
  // The thread of one with nothing left has a deleted first message.
  expect(cachedThreadInfo(qc, "org", "alone")?.rootDeleted).toBe(true);
  expect(cachedThreadInfo(qc, "org", "beside")?.rootDeleted).toBeUndefined();
  // The answer to an edit asked before the original went carries its words still.
  changeMessage(qc, "org", { ...beside, body: "look", editedAt: "2026-10-16T05:00:00.000Z" }, false);
  expect(JSON.stringify(qc.getQueryData(main))).not.toContain("the draft");
  changeMessage(qc, "org", alone);
  expect(qc.getQueryData<Message[]>(main)?.[0]).toMatchObject({ meta: alone.meta });
  // Only the server has the name its reply lost.
  expect(qc.getQueryState(main)?.isInvalidated).toBe(true);
  qc.clear();
});

test("a thread opened on a deleted root says so before the server's answer", () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.channels("org"), [{ id: "c1", name: "eng" }]);
  qc.setQueryData(keys.messages("org", "c1"), [msg({ id: "root", deleted: true }), msg({ id: "other" })]);
  expect(cachedThreadInfo(qc, "org", "root")?.rootDeleted).toBe(true);
  expect(cachedThreadInfo(qc, "org", "other")?.rootDeleted).toBeUndefined();
  qc.clear();
});

test("a deleted root this client took out without knowing of its replies gets its place back, in the page it belongs to", () => {
  const qc = new QueryClient();
  const main = keys.messages("org", "c1");
  const older = keys.olderPages("org", "c1");
  const at = (minute: number) => new Date(Date.UTC(2026, 9, 17, 0, minute)).toISOString();
  const ids = (key: readonly unknown[]) => {
    const data = qc.getQueryData<Message[] | { pages: Message[] }>(key);
    return (Array.isArray(data) ? data : (data?.pages ?? [])).map((m) => m.id);
  };
  const page = Array.from({ length: MESSAGES_PAGE }, (_, i) => msg({ id: `p${i}`, createdAt: at(100 + i) }));
  qc.setQueryData(main, page);
  qc.setQueryData(older, {
    pages: [msg({ id: "o1", createdAt: at(1) }), msg({ id: "o2", createdAt: at(3) })],
    done: false,
  });
  const gone = (id: string, minute: number) => {
    const tombstone = msg({ id, createdAt: at(minute), body: "Message deleted", deleted: true });
    removeMessage(qc, "org", { channelId: "c1", threadId: null, messageId: id });
    removeMessage(qc, "org", { channelId: "c1", threadId: null, messageId: id, tombstone });
  };
  gone("p5", 105);
  expect(ids(main)[5]).toBe("p5");
  expect(ids(main)).toHaveLength(MESSAGES_PAGE);
  gone("mid", 2);
  expect(ids(older)).toEqual(["o1", "mid", "o2"]);
  // Undo of one in an older page.
  removeMessage(qc, "org", { channelId: "c1", threadId: null, messageId: "o2" });
  changeMessage(qc, "org", msg({ id: "o2", createdAt: at(3) }));
  expect(ids(older)).toEqual(["o1", "mid", "o2"]);
  // Older than all that is loaded: on top of a list it would hide everything in between.
  gone("ancient", 0);
  changeMessage(qc, "org", msg({ id: "ancient", createdAt: at(0) }));
  cacheMessage(qc, "org", msg({ id: "ancient", createdAt: at(0) }));
  expect([ids(older)[0], ids(main)[0]]).toEqual(["o1", "p0"]);
  // A page that lost a row is still a page: only the server knows what comes before it.
  removeMessage(qc, "org", { channelId: "c1", threadId: null, messageId: "p7" });
  changeMessage(qc, "org", msg({ id: "ancient", createdAt: at(0) }));
  expect(ids(main)[0]).toBe("p0");
  expect(qc.getQueryState(main)?.isInvalidated).toBe(true);
  qc.clear();
});

test("a reply under a message that left deleted brings its place back, in its list and at the top of its thread", () => {
  const qc = new QueryClient();
  const [main, thread] = [keys.messages("org", "c1"), keys.thread("org", "c1", "root")];
  const root = msg({ id: "root", createdAt: "2026-10-16T04:25:00.000Z" });
  const ids = (key: readonly unknown[]) => qc.getQueryData<Message[]>(key)?.map((m) => [m.id, m.deleted ?? false]);
  const others = [msg({ id: "first" }), msg({ id: "last", createdAt: "2026-10-16T04:26:00.000Z" })] as const;
  qc.setQueryData(main, [others[0], root, others[1]]);
  startThreadCache(qc, "org", root);
  removeMessage(qc, "org", { channelId: "c1", threadId: null, messageId: "root" });
  const reply = msg({ id: "late", threadId: "root", createdAt: "2026-10-16T04:27:00.000Z" });
  cacheMessage(qc, "org", reply);
  refreshRepliedThread(qc, "org", "root");
  expect(ids(main)).toEqual([
    ["first", false],
    ["root", true],
    ["last", false],
  ]);
  expect(ids(thread)).toEqual([
    ["root", true],
    ["late", false],
  ]);
  // Back by Undo, another reply leaves it as it is.
  changeMessage(qc, "org", root);
  refreshRepliedThread(qc, "org", "root");
  expect(ids(main)?.[1]).toEqual(["root", false]);
  qc.clear();
});

test("catching up takes a message deleted, brought back or without its forward as it is now, never over what came live", async () => {
  const qc = new QueryClient();
  const key = keys.messages("o1", "c1");
  const forwarded = { messageId: "far", body: "o preço" };
  const at = (n: number) => `2026-10-16T04:2${n}:00.000Z`;
  const held = [
    msg({ id: "back", createdAt: at(1), body: "", deleted: true }),
    msg({ id: "gone", createdAt: at(2) }),
    msg({ id: "passed", createdAt: at(3), body: "olha", editedAt: at(4), meta: { forwarded: { deleted: true } } }),
    msg({ id: "live", createdAt: at(4) }),
  ];
  const server = [
    msg({ id: "back", createdAt: at(1), body: "de volta" }),
    msg({ id: "gone", createdAt: at(2), body: "", deleted: true }),
    msg({ id: "passed", createdAt: at(3), body: "olha", editedAt: at(4), meta: { forwarded } }),
    msg({ id: "live", createdAt: at(4) }),
  ];
  const api = {
    chat: {
      messages: async () => {
        // Deleted live while this read, made before it, is on its way.
        const tombstone = msg({ id: "live", createdAt: at(4), body: "", deleted: true });
        removeMessage(qc, "o1", { channelId: "c1", threadId: null, messageId: "live", tombstone });
        return structuredClone(server);
      },
    },
  } as unknown as ApiClient;
  qc.setQueryData(key, held);
  const options = { queryKey: key, queryFn: async () => [], staleTime: Number.POSITIVE_INFINITY };
  const off = new QueryObserver(qc, options).subscribe(() => {});
  await catchUpChannel(api, qc, "o1", "c1");
  const now = qc.getQueryData<Message[]>(key) ?? [];
  expect(now.map((m) => [m.id, m.body, m.deleted ?? false])).toEqual([
    ["back", "de volta", false],
    ["gone", "", true],
    ["passed", "olha", false],
    ["live", "", true],
  ]);
  expect(now[2]?.meta).toEqual({ forwarded });
  off();
});

test("a move evicts only the old copy of each pending card before a refetch or a saved chat can replay it", () => {
  const qc = new QueryClient();
  const main = keys.messages("org", "c1");
  const thread = keys.thread("org", "c1", "anchor");
  const other = keys.messages("another", "c1");
  const anchor = msg({ id: "anchor" });
  const request = msg({ id: "request" });
  const pending = [anchor, request, msg({ id: "secret" })];
  qc.setQueryData(main, pending);
  qc.setQueryData(other, pending);
  cacheMovedMessages(qc, "org", "c1", "anchor", true, { messageIds: ["request", "secret"] });
  expect(qc.getQueryData(main)).toEqual([anchor]);
  expect(qc.getQueryData(other)).toBe(pending);
  expect(qc.getQueryData(thread)).toBeUndefined();
  const inThread = { ...request, threadId: "anchor" };
  const answered = msg({ id: "answered", threadId: "anchor" });
  qc.setQueryData(thread, [anchor, answered, inThread]);
  qc.setQueryData(main, [anchor, request]);
  cacheMovedMessages(qc, "org", "c1", "anchor", false, { messageIds: ["request"] });
  cacheMovedMessages(qc, "org", "c1", "anchor", false, { messageIds: ["request"] });
  expect(qc.getQueryData(thread)).toEqual([anchor, answered]);
  expect(qc.getQueryData(main)).toEqual([anchor, request]);
  qc.clear();
});

test("returning before the first reply refreshes a visit to that thread only", () => {
  const qc = new QueryClient();
  const recent = keys.recents("org");
  qc.setQueryData(recent, [{ channelId: "c1", threadId: "root" }]);
  cacheMovedMessages(qc, "org", "c1", "another", false, { messageIds: [] });
  cacheMovedMessages(qc, "org", "c1", "root", true, { messageIds: [] });
  expect(qc.getQueryState(recent)?.isInvalidated).toBe(false);
  cacheMovedMessages(qc, "org", "c1", "root", false, { messageIds: [] });
  expect(qc.getQueryState(recent)?.isInvalidated).toBe(true);
  qc.clear();
});

test("a confirmed empty work thread leaves the sidebar and every page, even before a first reply", () => {
  const qc = new QueryClient();
  const index = keys.channelThreads("org", "c1", "all");
  const list = keys.threadList("org", { channelId: "c1", tab: "open" });
  const other = keys.channelThreads("other", "c1", "all");
  const kept = { id: "kept", title: "Campanha", channelId: "c1" } as ThreadInfo;
  const root = { ...kept, id: "root", needsYou: true, replyCount: 1 };
  const page = { threads: [root, kept], nextCursor: "next" };
  const first = { threads: [kept], nextCursor: "first" };
  const pageParams = ["", "first"];
  for (const ids of [[], ["question"], undefined]) {
    qc.setQueryData(index, page);
    qc.setQueryData(other, page);
    qc.setQueryData(list, { pages: [first, page], pageParams });
    // Either client may get the event before the HTTP response. The conversation need not be loaded.
    cacheMovedMessages(qc, "org", "c1", root.id, false, { messageIds: ids, threadAfterReturn: null });
    cacheMovedMessages(qc, "org", "c1", root.id, false, { messageIds: ids, threadAfterReturn: null });
    const rest = { ...page, threads: [kept] };
    expect(qc.getQueryData(index)).toEqual(rest);
    expect(qc.getQueryData(list)).toEqual({ pages: [first, rest], pageParams });
    expect(qc.getQueryData(other)).toEqual(page);
  }
  qc.clear();
});

test("a previous discussion keeps its replies and only loses the moved job's wait when nothing else is pending", () => {
  const qc = new QueryClient();
  const index = keys.channelThreads("org", "c1", "all");
  const info = {
    id: "root",
    channelId: "c1",
    title: "Folhetos",
    replyCount: 2,
    working: true,
    needsYou: true,
    wait: "input",
    worker: "agent",
    since: "2026-01-01",
    lastMessage: { excerpt: "Qual papel?" },
  } as ThreadInfo;
  for (const idle of [true, false]) {
    qc.setQueryData(index, { threads: [info], nextCursor: null });
    qc.setQueryData(keys.threadInfo("org", info.id), info);
    const patch = { messageIds: ["paper"], threadAfterReturn: { replyCount: 1, idle } };
    cacheMovedMessages(qc, "org", "c1", info.id, false, patch);
    cacheMovedMessages(qc, "org", "c1", info.id, false, patch);
    const expected = {
      title: "Folhetos",
      replyCount: 1,
      lastMessage: null,
      needsYou: !idle,
      working: !idle,
      wait: idle ? null : "input",
      worker: idle ? null : "agent",
    };
    expect(qc.getQueryData<ThreadPage>(index)?.threads[0]).toMatchObject(expected);
    expect(qc.getQueryData(keys.threadInfo("org", info.id))).toMatchObject(expected);
  }
  qc.clear();
});

test("returning the only card clears its old waiting link while preserving discussion links and names", () => {
  const qc = new QueryClient();
  const index = keys.channelThreads("org", "c1", "all");
  const anchor = msg({ id: "root", longWork: { anchorMessageId: "root" } as WorkView });
  const request = msg({ id: "ask", threadId: "root" });
  const other = msg({ id: "history", threadId: "root" });
  const info = { id: "root", title: "Cartazes", channelId: "c1", needsYou: true, replyCount: 1 } as ThreadInfo;
  const thread = keys.thread("org", "c1", anchor.id);
  qc.setQueryData(keys.messages("org", "c1"), [anchor]);
  const back = (cached: Message[] | undefined, summary: ThreadInfo) => {
    qc.removeQueries({ queryKey: thread });
    if (cached) qc.setQueryData(thread, cached);
    qc.setQueryData<ThreadPage>(index, { threads: [summary], nextCursor: null });
    cacheMovedMessages(qc, "org", "c1", anchor.id, false, { messageIds: [request.id] });
    cacheMovedMessages(qc, "org", "c1", anchor.id, false, { messageIds: [request.id] });
    return qc.getQueryData<ThreadPage>(index)?.threads[0];
  };
  expect(back([anchor, request], info)).toMatchObject({ title: "Cartazes", needsYou: false, replyCount: 0 });
  expect(back(undefined, info)).toMatchObject({ needsYou: false, replyCount: 0 });
  expect(back([anchor, other, request], info)).toMatchObject({ needsYou: true, replyCount: 1 });
  expect(back([anchor, request], { ...info, replyCount: 2 })).toMatchObject({ replyCount: 2 });
  expect(back([anchor, request], { ...info, context: { count: 1 } as ThreadInfo["context"] })).toMatchObject({
    replyCount: 1,
  });
  expect(back([anchor, request], { ...info, mission: { id: "plan" } as ThreadInfo["mission"] })).toMatchObject({
    replyCount: 1,
  });
  // The same event also covers ordinary threads. Leave their summaries to the server.
  qc.setQueryData(keys.messages("org", "c1"), [msg({ id: "root" })]);
  expect(back(undefined, info)).toEqual(info);
  qc.clear();
});

test("a move retargets the composer's links immediately, including a pending approval on another device", () => {
  const qc = new QueryClient();
  const waiting = keys.waiting("org");
  const approvals = keys.approvals("org");
  const item = {
    id: "n1",
    kind: "agent_question",
    asker: null,
    source: { dmId: "c1", messageId: "request" },
    question: "Onde?",
    since: "2026-10-16T04:24:00.000Z",
  } satisfies WaitingList["items"][number];
  const other = { ...item, id: "n2", source: { channelId: "c2", messageId: "elsewhere" } };
  const approval = { id: "a", status: "pending", channelId: "c1", messageId: "decision", threadId: null } as Approval;
  const decided = { ...approval, id: "b", status: "approved" as const };
  qc.setQueryData<WaitingList>(waiting, { count: 2, items: [item, other] });
  qc.setQueryData<Approval[]>(approvals, [approval, decided]);
  for (const inThread of [true, true, false, false]) {
    cacheMovedMessages(qc, "org", "c1", "anchor", inThread, { messageIds: ["request", "decision"] });
    expect(qc.getQueryData<WaitingList>(waiting)?.items[0]?.source.threadId).toBe(inThread ? "anchor" : undefined);
    expect(qc.getQueryData<WaitingList>(waiting)?.items[1]).toBe(other);
    expect(qc.getQueryData<Approval[]>(approvals)?.[0]?.threadId).toBe(inThread ? "anchor" : null);
    expect(qc.getQueryData<Approval[]>(approvals)?.[1]).toBe(decided);
  }
  qc.clear();
});

test("Continue updates the right report across lists and devices without rewriting the saved message", () => {
  const qc = new QueryClient();
  const workEnd = { id: "w1", status: "failed", errorCode: "run.provider_down" };
  const meta = { bodyCode: "work_end_failed", workEnd };
  const report = msg({ id: "report", agentRunId: "r1", author: { type: "agent", id: "a1" }, meta });
  const other = msg({ id: "other", meta: { ...meta, workEnd: { ...workEnd, id: "w2" } } });
  const main = keys.messages("o1", "c1");
  const opened = keys.thread("o1", "c1", "report");
  const elsewhere = keys.messages("o2", "c1");
  for (const key of [main, opened, elsewhere]) qc.setQueryData(key, [report, other]);
  cacheContinued(qc, "o1", "c1", "report", "r2");
  cacheContinued(qc, "o1", "c1", "report", "r2");
  for (const key of [main, opened]) {
    const list = qc.getQueryData<Message[]>(key);
    expect(list?.[0]).toEqual({ ...report, meta: { ...meta, workEnd: { ...workEnd, continuedRunId: "r2" } } });
    expect(list?.[1]).toEqual(other);
  }
  expect(qc.getQueryData(elsewhere)).toEqual([report, other]);
  expect(report.meta?.workEnd).not.toHaveProperty("continuedRunId");
  qc.clear();
});

test("a coding update refreshes only the task in that workspace, including one that stopped polling", () => {
  const qc = new QueryClient();
  const key = keys.codingTask("o1", "t1");
  const other = keys.codingTask("o2", "t1");
  const here = keys.conversationCoding("o1", "c1");
  const elsewhere = keys.conversationCoding("o1", "c2");
  qc.setQueryData(here, []);
  qc.setQueryData(elsewhere, []);
  qc.setQueryData(key, { state: "completed" });
  qc.setQueryData(other, { state: "completed" });
  const meta = { codingUpdate: { id: "t1" } };
  cacheMessage(qc, "o1", msg({ meta }));
  expect(qc.getQueryState(key)?.isInvalidated).toBe(false);
  cacheMessage(qc, "o1", msg({ id: "a", author: { type: "agent", id: "ada" }, meta }));
  expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(other)?.isInvalidated).toBe(false);
  expect(qc.getQueryState(here)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(elsewhere)?.isInvalidated).toBe(false);
  qc.setQueryData(here, []);
  qc.setQueryData(key, { state: "waiting" });
  cacheMessage(qc, "o1", msg({ id: "direct", threadId: "first", meta: { codingReply: { id: "t1" } } }));
  expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(here)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(elsewhere)?.isInvalidated).toBe(false);
  qc.clear();
});

test("a reply that starts a thread replaces its 'sending…' copy (which waits in the channel list)", () => {
  const qc = new QueryClient();
  const root = msg({ id: "root", body: "carrossel pronto", createdAt: "2026-10-16T04:19:00.000Z" });
  const local = msg({ id: "local-k1", threadId: "root", clientId: "k1", local: "pending" });
  qc.setQueryData(keys.messages("o1", "c1"), [root, local]);

  cacheMessage(qc, "o1", msg({ id: "real", threadId: "root", clientId: "k1" }));

  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.map((m) => m.id)).toEqual(["root"]);
});

test("a new top-level message starts its thread's list with itself; a list already there stays", () => {
  const qc = new QueryClient();
  const sticker = msg({ id: "s1", body: "", meta: { media: { kind: "sticker", agentId: "a1", mood: "love" } } });
  startThreadCache(qc, "o1", sticker);
  expect(qc.getQueryData<Message[]>(keys.thread("o1", "c1", "s1"))?.map((m) => m.id)).toEqual(["s1"]);
  const kept = [sticker, msg({ id: "r1", threadId: "s1" })];
  qc.setQueryData(keys.thread("o1", "c1", "s1"), kept);
  startThreadCache(qc, "o1", sticker);
  expect(qc.getQueryData<Message[]>(keys.thread("o1", "c1", "s1"))?.map((m) => m.id)).toEqual(["s1", "r1"]);
  // A reply starts no thread of its own.
  startThreadCache(qc, "o1", msg({ id: "r2", threadId: "s1" }));
  expect(qc.getQueryData(keys.thread("o1", "c1", "r2"))).toBeUndefined();
});

test("a live reply to a thread nobody read starts no list: one reply must not pass for the whole thread", () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.messages("o1", "c1"), [msg({ id: "root" })]);
  cacheMessage(qc, "o1", msg({ id: "r1", threadId: "root" }));
  expect(qc.getQueryData(keys.thread("o1", "c1", "root"))).toBeUndefined();
});

test("a live reply while the thread's first read is on its way: under its root, and that read keeps it", async () => {
  const qc = new QueryClient();
  const root = msg({ id: "old" });
  const reply = msg({ id: "r1", threadId: "old", createdAt: "2026-10-16T04:25:00.000Z" });
  qc.setQueryData(keys.messages("o1", "c1"), [msg({ id: "new" })]);
  qc.setQueryData(keys.olderPages("o1", "c1"), { pages: [root], done: false });
  let answer = (_: Message[]) => {};
  const read = new Promise<Message[]>((resolve) => {
    answer = resolve;
  });
  const key = keys.thread("o1", "c1", "old");
  const reading = qc.fetchQuery({
    queryKey: key,
    queryFn: async ({ client, queryKey }) => {
      const start = client.getQueryData<Message[]>(queryKey);
      return withLocalCopies(await read, client.getQueryData<Message[]>(queryKey), () => false, start);
    },
  });
  cacheMessage(qc, "o1", reply);
  expect(qc.getQueryData<Message[]>(key)?.map((m) => m.id)).toEqual(["old", "r1"]);
  answer([root]);
  await reading;
  expect(qc.getQueryData<Message[]>(key)?.map((m) => m.id)).toEqual(["old", "r1"]);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a live reply to a thread open on a read that failed: it reads again, nothing is lost", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = keys.thread("o1", "c1", "root");
  let up = false;
  const observer = new QueryObserver<Message[]>(qc, {
    queryKey: key,
    queryFn: async () => {
      if (!up) throw new Error("down");
      return [msg({ id: "root" }), msg({ id: "r1", threadId: "root" })];
    },
  });
  const off = observer.subscribe(() => {});
  await tick();
  expect(observer.getCurrentResult().isError).toBe(true);
  up = true;
  cacheMessage(qc, "o1", msg({ id: "r1", threadId: "root" }));
  await tick();
  expect(qc.getQueryData<Message[]>(key)?.map((m) => m.id)).toEqual(["root", "r1"]);
  off();
});

test("catching up: only a reply it added refreshes the thread lists", async () => {
  const qc = new QueryClient();
  const key = keys.thread("o1", "c1", "root");
  const line = keys.channelThreads("o1", "c1", "all");
  const root = msg({ id: "root" });
  const reply = msg({ id: "r1", threadId: "root" });
  qc.setQueryData(key, [root]);
  qc.setQueryData(line, {});
  const observer = new QueryObserver(qc, { queryKey: key, queryFn: async () => [root], staleTime: Infinity });
  const off = observer.subscribe(() => {});
  let read = [root];
  const api = { chat: { messages: async () => read } } as unknown as ApiClient;
  await catchUpChannel(api, qc, "o1", "c1");
  expect(qc.getQueryState(line)?.isInvalidated).toBe(false);
  read = [root, reply];
  await catchUpChannel(api, qc, "o1", "c1");
  expect(qc.getQueryState(line)?.isInvalidated).toBe(true);
  off();
});

test("the event of a reply says its thread; too big for it too; an agent's sticker after its reply none", () => {
  const event = (over: object) => ({ type: "message.created" as const, channelId: "c1", messageId: "m", ...over });
  expect(repliedThread(event({ message: msg({ threadId: "t1" }) }))).toBe("t1");
  expect(repliedThread(event({ threadId: "t1" }))).toBe("t1");
  expect(repliedThread(event({ message: msg({}) }))).toBeNull();
  expect(repliedThread(event({ threadId: null }))).toBeNull();
  expect(repliedThread(event({ message: msg({ threadId: "t1", meta: { mediaInRun: true } }) }))).toBeNull();
});

test("a moved range reads what came before its root: its replies since can't push it out", async () => {
  const seen: unknown[] = [];
  const old = msg({ id: "moved", threadId: "root", createdAt: "2026-10-16T04:00:00.000Z" });
  const api = {
    chat: {
      messages: async (_o: string, _c: string, options: unknown) => {
        seen.push(options);
        return [msg({ id: "root", createdAt: "2026-10-16T05:00:00.000Z" }), old];
      },
    },
  } as unknown as ApiClient;
  const thread = {
    id: "root",
    channelId: "c1",
    createdAt: "2026-10-16T05:00:00.000Z",
    context: { moved: true },
  } as unknown as ThreadInfo;
  expect((await loadThreadRange(api, "o1", thread)).map((m) => m.id)).toEqual(["moved"]);
  expect(seen).toEqual([{ threadId: "root", before: thread.createdAt, limit: 200 }]);
});

test("a reply refreshes the thread lists and its own thread's header, no other; a task's also its count", () => {
  const qc = new QueryClient();
  const stale = (key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated;
  const line = keys.channelThreads("o1", "c1", "all");
  const mine = keys.threadInfo("o1", "t1");
  const other = keys.threadInfo("o1", "t2");
  const task = keys.issues("o1");
  for (const key of [line, mine, other, task]) qc.setQueryData(key, {});
  refreshRepliedThread(qc, "o1", "t1");
  expect([stale(line), stale(mine), stale(other), stale(task)]).toEqual([true, true, false, false]);
  qc.setQueryData(mine, { channelKind: "task" });
  refreshRepliedThread(qc, "o1", "t1");
  expect(stale(task)).toBe(true);
});

test("reading a conversation again (after a reconnect) keeps my messages still sending or waiting to go out, not one the server refused", async () => {
  const qc = new QueryClient();
  const before = msg({ id: "before", createdAt: "2026-10-16T04:10:00.000Z" });
  const waiting = msg({ id: "local-k1", clientId: "k1", local: "failed", createdAt: "2026-10-16T04:20:00.000Z" });
  const sending = msg({ id: "local-k2", clientId: "k2", local: "pending", createdAt: "2026-10-16T04:25:00.000Z" });
  const landed = msg({ id: "local-k3", clientId: "k3", local: "pending", createdAt: "2026-10-16T04:26:00.000Z" });
  const refused = msg({ id: "local-k4", clientId: "k4", local: "failed", createdAt: "2026-10-16T04:27:00.000Z" });
  qc.setQueryData(keys.messages("o1", "c1"), [before, waiting, sending, landed, refused]);
  outbox.add("o1", waiting);
  // The server has the third already (its own copy, by `clientId`), and a message written meanwhile.
  const server = [
    before,
    msg({ id: "other", author: { type: "person", id: "u2" }, createdAt: "2026-10-16T04:22:00.000Z" }),
    msg({ id: "real-k3", clientId: "k3", createdAt: "2026-10-16T04:26:01.000Z" }),
  ];
  const api = { chat: { messages: async () => structuredClone(server) } } as unknown as ApiClient;

  await qc.fetchQuery({ ...messagesQuery(api, "o1", "c1"), staleTime: 0 });
  outbox.remove("k1");

  // The one still on its way goes last: the server stamps it when it writes it, after everything it has.
  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.map((m) => m.id)).toEqual([
    "before",
    "local-k1",
    "other",
    "real-k3",
    "local-k2",
  ]);
});

test("catching up a channel adds what its open lists lack and keeps what they hold; a read's receipts go on their copies", async () => {
  const qc = new QueryClient();
  const asked = msg({ id: "asked", body: "@ada e o login?", createdAt: "2026-10-16T04:20:00.000Z" });
  const agent = (id: string, body: string, createdAt: string, threadId: string | null = null) =>
    msg({ id, threadId, author: { type: "agent", id: "ada" }, body, createdAt });
  const live = agent("live", "Olhando agora.", "2026-10-16T04:30:00.000Z");
  const receipts = {
    seenBy: ["ada"],
    pickedBy: ["ada"],
    handled: [{ agentId: "ada", runId: "r1", status: "done" as const }],
    blocked: [],
  };
  // What the server has: what was written before the channel's events reached us, never `live` (its read was
  // made before it). Each read is new copies, as over HTTP.
  const server = [
    { ...asked, receipts },
    agent("missed", "Deploy revertido.", "2026-10-16T04:21:00.000Z"),
    agent("reply", "Corrigido.", "2026-10-16T04:22:00.000Z", "asked"),
  ];
  const api = {
    chat: {
      messages: async (_orgId: string, _channelId: string, options: { threadId?: string }) =>
        structuredClone(
          server.filter((m) =>
            options.threadId ? m.id === options.threadId || m.threadId === options.threadId : !m.threadId,
          ),
        ),
    },
  } as unknown as ApiClient;
  // The page's open lists: the latest page, with a message heard live since, and the thread under `asked`.
  qc.setQueryData(keys.messages("o1", "c1"), [asked, live]);
  qc.setQueryData(keys.thread("o1", "c1", "asked"), [asked]);
  const open = [keys.messages("o1", "c1"), keys.thread("o1", "c1", "asked")].map((queryKey) =>
    new QueryObserver(qc, { queryKey, queryFn: async () => [], staleTime: Number.POSITIVE_INFINITY }).subscribe(
      () => {},
    ),
  );
  const ids = (key: readonly unknown[]) => qc.getQueryData<Message[]>(key)?.map((m) => m.id);

  const read = await catchUpChannel(api, qc, "o1", "c1");
  expect(ids(keys.messages("o1", "c1"))).toEqual(["asked", "missed", "live"]);
  expect(ids(keys.thread("o1", "c1", "asked"))).toEqual(["asked", "reply"]);
  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.[0]?.receipts).toBeUndefined();

  cacheReceipts(qc, "o1", "c1", read);
  for (const key of [keys.messages("o1", "c1"), keys.thread("o1", "c1", "asked")]) {
    const copy = qc.getQueryData<Message[]>(key)?.[0];
    expect(copy?.receipts).toEqual(receipts);
    expect(copy?.body).toBe("@ada e o login?");
  }
  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.at(-1)).toBe(live);
  for (const off of open) off();
});

test("a call missed before a full page's first message waits for the page above, never a row with a gap under it", () => {
  const qc = new QueryClient();
  const key = keys.messages("org", "c1");
  const at = (minute: number) => new Date(Date.UTC(2026, 9, 16, 4, minute)).toISOString();
  const page = Array.from({ length: MESSAGES_PAGE }, (_, i) => msg({ id: `m${i}`, createdAt: at(i + 10) }));
  const missed = (minute: number) =>
    msg({ id: "missed", meta: { bodyCode: "call_missed" } as Message["meta"], createdAt: at(minute) });
  const ids = () => qc.getQueryData<Message[]>(key)?.map((m) => m.id);
  qc.setQueryData(key, page);
  cacheMessage(qc, "org", missed(5));
  expect(ids()).toEqual(page.map((m) => m.id));
  // The whole conversation is on screen: nothing is above it.
  qc.setQueryData(key, page.slice(0, 2));
  cacheMessage(qc, "org", missed(5));
  expect(ids()).toEqual(["missed", "m0", "m1"]);
  qc.setQueryData(key, page);
  cacheMessage(qc, "org", missed(11));
  expect(ids()?.slice(0, 4)).toEqual(["m0", "m1", "missed", "m2"]);
  qc.clear();
});
