import { expect, jest, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { ApiClient, Message, WorkspaceBoot } from "../src/index";
import {
  catchUpWorkspace,
  channelsQuery,
  conversationKept,
  dmsQuery,
  keys,
  markFileDeleted,
  messagesQuery,
  notifyOncePerFrame,
  openConversation,
  readBoot,
  rememberWorkspace,
  seedCards,
} from "../src/index";
import { LiveQueryClient } from "../src/lib/live-query-client";

/*
 * Coming back to the app, and opening it, read as little as the screens need: the lists every screen shares in one
 * read, the open conversation and what is on screen, the rest marked for when it shows.
 */

const msg = (over: Partial<Message>): Message => ({
  id: "m",
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "u1" },
  body: "oi",
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {},
  createdAt: "2026-11-08T21:00:00.000Z",
  ...over,
});

const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(done()).toBe(true);
};

/** An API whose reads are counted by path; `boot` answers from `parts`, or fails. */
function countingApi(parts: WorkspaceBoot["parts"] | Error | null) {
  const reads: string[] = [];
  const answer = <T>(path: string, value: T) => {
    reads.push(path);
    return Promise.resolve(value);
  };
  let held: (() => void) | null = null;
  const api = {
    chat: {
      channels: () => answer("channels", [{ id: "c1", name: "geral", own: true }]),
      messages: (_o: string, channelId: string, options: { after?: string } = {}) =>
        answer(`messages:${channelId}${options.after ? ":after" : ""}`, [msg({ id: "m-1", channelId })]),
    },
    dms: { list: () => answer("dms", [{ channelId: "d1", own: true }]) },
    orgs: {
      ...(parts === null
        ? {}
        : {
            boot: (_o: string) => {
              reads.push("boot");
              if (parts instanceof Error) return Promise.reject(parts);
              return new Promise<WorkspaceBoot>((resolve) => {
                held = () => resolve({ parts });
              });
            },
          }),
    },
  } as unknown as ApiClient;
  return { api, reads, release: () => held?.() };
}

/** The read leaves after what its caller's own turn asks for. */
const sent = () => Promise.resolve();

const ok = (body: unknown) => ({ status: 200, body });

test("the first screen's lists come in one read; a screen mounting meanwhile waits for it instead of asking", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { api, reads, release } = countingApi({
    channels: ok({ channels: [{ id: "c1", name: "geral", fromBoot: true }] }),
    dms: { status: 500, body: { error: { code: "internal_error" } } },
  });
  // The saved copy of an earlier run: old, so a screen would read it again on mounting.
  qc.setQueryData(keys.channels("o1"), [{ id: "c1", name: "velho" }], { updatedAt: 1 });
  qc.setQueryData(keys.dms("o1"), [{ channelId: "d1" }], { updatedAt: 1 });
  const booted = readBoot(qc, api, "o1");
  const channels = new QueryObserver(qc, channelsQuery(api, "o1"));
  const dms = new QueryObserver(qc, dmsQuery(api, "o1"));
  const offs = [channels.subscribe(() => {}), dms.subscribe(() => {})];
  // Asked once more while on its way: the same read.
  expect(readBoot(qc, api, "o1")).toBe(booted);
  await sent();
  expect(reads).toEqual(["boot"]);
  release();
  expect(await booted).toBe(true);
  expect(qc.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1", name: "geral", fromBoot: true }]);
  // A part that failed is read by its own hook, now that it shows.
  await until(() => reads.includes("dms"));
  expect(reads.filter((r) => r === "channels")).toEqual([]);
  // Landed moments ago: opening the workspace again reads nothing.
  expect(await readBoot(qc, api, "o1")).toBe(true);
  expect(reads.filter((r) => r === "boot")).toHaveLength(1);
  for (const off of offs) off();
});

test("a list with nothing kept takes its part of the read on its way, and asks alone only when that part failed", async () => {
  const qc = new LiveQueryClient({ defaultOptions: { queries: { retry: false } } });
  const { api, reads, release } = countingApi({
    channels: ok({ channels: [{ id: "c1", name: "geral", fromBoot: true }] }),
    dms: { status: 503, body: { error: { code: "overloaded" } } },
  });
  const booted = readBoot(qc, api, "o1");
  const offs = [
    new QueryObserver(qc, channelsQuery(api, "o1")).subscribe(() => {}),
    new QueryObserver(qc, dmsQuery(api, "o1")).subscribe(() => {}),
  ];
  await sent();
  expect(reads).toEqual(["boot"]);
  release();
  expect(await booted).toBe(true);
  await until(() => qc.isFetching() === 0);
  expect(qc.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1", name: "geral", fromBoot: true }]);
  expect(qc.getQueryData(keys.dms("o1"))).toEqual([{ channelId: "d1", own: true }]);
  expect(reads).toEqual(["boot", "dms"]);
  for (const off of offs) off();
});

test("a list waiting for a read that fails asks for itself, once", async () => {
  const qc = new LiveQueryClient({ defaultOptions: { queries: { retry: false } } });
  const { api, reads } = countingApi(new Error("404"));
  const booted = readBoot(qc, api, "o1");
  const off = new QueryObserver(qc, channelsQuery(api, "o1")).subscribe(() => {});
  expect(await booted).toBe(false);
  await until(() => qc.isFetching() === 0);
  expect(qc.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1", name: "geral", own: true }]);
  expect(reads).toEqual(["boot", "channels"]);
  off();
});

test("a list waiting for a slow read asks for itself, and the late answer leaves it alone", async () => {
  // The read leaves three seconds before the list's own answer lands.
  jest.useFakeTimers({ now: Date.now() - 3_000 });
  const qc = new LiveQueryClient({ defaultOptions: { queries: { retry: false } } });
  const { api, reads, release } = countingApi({ channels: ok({ channels: [{ id: "late" }] }) });
  const booted = readBoot(qc, api, "o1");
  const off = new QueryObserver(qc, channelsQuery(api, "o1")).subscribe(() => {});
  await sent();
  expect(reads).toEqual(["boot"]);
  jest.advanceTimersByTime(3_000);
  jest.useRealTimers();
  await until(() => qc.isFetching() === 0);
  expect(reads).toEqual(["boot", "channels"]);
  release();
  expect(await booted).toBe(true);
  expect(qc.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1", name: "geral", own: true }]);
  off();
});

test("a list asked for once the read is slow asks at once: a server that doesn't answer is asked again there and then", async () => {
  jest.useFakeTimers({ now: Date.now() - 3_000 });
  const qc = new LiveQueryClient({ defaultOptions: { queries: { retry: false } } });
  const { api, reads, release } = countingApi({ channels: ok({ channels: [] }) });
  const booted = readBoot(qc, api, "o1");
  await sent();
  jest.useRealTimers();
  const off = new QueryObserver(qc, channelsQuery(api, "o1")).subscribe(() => {});
  await sent();
  expect(reads).toEqual(["boot", "channels"]);
  release();
  await booted;
  off();
});

test("a list that changed while the read is on its way is asked for at once", async () => {
  const qc = new LiveQueryClient({ defaultOptions: { queries: { retry: false } } });
  const { api, reads, release } = countingApi({ channels: ok({ channels: [] }), dms: ok({ dms: [] }) });
  qc.setQueryData(keys.channels("o1"), [{ id: "c1", name: "velho" }]);
  const off = new QueryObserver(qc, channelsQuery(api, "o1")).subscribe(() => {});
  const booted = readBoot(qc, api, "o1");
  await sent();
  await qc.invalidateQueries({ queryKey: keys.channels("o1") });
  expect(reads).toEqual(["boot", "channels"]);
  release();
  await booted;
  off();
});

test("the next person's lists never take the part of a read the one before left on its way", async () => {
  const qc = new LiveQueryClient({ defaultOptions: { queries: { retry: false } } });
  const { api, reads, release } = countingApi({ channels: ok({ channels: [{ id: "theirs" }] }) });
  qc.setQueryData(keys.me, { user: { id: "u1" } });
  const booted = readBoot(qc, api, "o1");
  await sent();
  qc.clear();
  const off = new QueryObserver(qc, channelsQuery(api, "o1")).subscribe(() => {});
  release();
  expect(await booted).toBe(false);
  await until(() => qc.isFetching() === 0);
  expect(qc.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1", name: "geral", own: true }]);
  expect(reads).toEqual(["boot", "channels"]);
  off();
});

test("a sign-out while the read is out never puts the person's lists back in the cleared cache", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { api, release } = countingApi({ channels: ok({ channels: [{ id: "c1", name: "geral" }] }) });
  qc.setQueryData(keys.me, { user: { id: "u1" } });
  const booted = readBoot(qc, api, "o1");
  await sent();
  // Signed out: the cache is cleared before the answer lands.
  qc.clear();
  release();
  expect(await booted).toBe(false);
  expect(qc.getQueryData(keys.channels("o1"))).toBeUndefined();
});

test("a server without the read, or one that fails it, leaves each list to its own read", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const without = countingApi(null);
  expect(await readBoot(qc, without.api, "o1")).toBe(false);
  const failing = countingApi(new Error("404"));
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  const observer = new QueryObserver(qc, { ...channelsQuery(failing.api, "o1"), staleTime: 60_000 });
  const off = observer.subscribe(() => {});
  expect(await readBoot(qc, failing.api, "o1", { force: true })).toBe(false);
  await until(() => failing.reads.includes("channels"));
  off();
});

test("a catch-up reads the shared lists in one go and the open conversation; the rest waits until it shows", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  const { api, reads, release } = countingApi({ channels: ok({ channels: [] }), dms: ok({ dms: [] }) });
  rememberWorkspace(qc, api, "o1");
  const close = openConversation(qc, "o1", "c1");
  const shown = (queryKey: readonly unknown[], name: string) => {
    qc.setQueryData(queryKey, []);
    return new QueryObserver(qc, {
      queryKey,
      queryFn: () => {
        reads.push(name);
        return [];
      },
    }).subscribe(() => {});
  };
  qc.setQueryData(keys.messages("o1", "c1"), [msg({ id: "m-1" })]);
  const offs = [
    new QueryObserver(qc, messagesQuery(api, "o1", "c1")).subscribe(() => {}),
    shown(keys.consultations("o1", "c1"), "consultations:c1"),
    // A screen under the one on top, and a tab opened earlier.
    shown(keys.agentDetail("o1", "a1"), "agent:a1"),
    shown(keys.issues("o1"), "issues"),
    shown(keys.notificationList("o1", "all"), "inbox"),
  ];
  const caught = catchUpWorkspace(qc, true);
  await sent();
  release();
  await caught;
  await until(() => reads.includes("messages:c1"));
  expect(reads.sort()).toEqual(["boot", "consultations:c1", "inbox", "messages:c1"]);
  // Marked: each one reads when it shows next.
  expect(qc.getQueryState(keys.agentDetail("o1", "a1"))?.isInvalidated).toBe(true);
  expect(qc.getQueryState(keys.issues("o1"))?.isInvalidated).toBe(true);
  for (const off of offs) off();
  close();
});

test("with no workspace remembered, a catch-up reads what is shown, as before", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let reads = 0;
  qc.setQueryData(["org", "o1", "x"], 1);
  const off = new QueryObserver(qc, {
    queryKey: ["org", "o1", "x"],
    queryFn: () => ++reads,
    staleTime: 60_000,
  }).subscribe(() => {});
  await catchUpWorkspace(qc, false);
  expect(reads).toBe(1);
  await catchUpWorkspace(qc, true);
  expect(reads).toBe(2);
  off();
});

test("a conversation kept up to its newest message isn't warmed again on start", () => {
  const qc = new QueryClient();
  expect(conversationKept(qc, "o1", "c1", "m-2")).toBe(false);
  qc.setQueryData(keys.messages("o1", "c1"), [msg({ id: "m-1" }), msg({ id: "m-2" })]);
  expect(conversationKept(qc, "o1", "c1", "m-2")).toBe(true);
  expect(conversationKept(qc, "o1", "c1", "m-3")).toBe(false);
  // The phone's screen waits for the thread lines and questions too.
  expect(conversationKept(qc, "o1", "c1", "m-2", true)).toBe(false);
  qc.setQueryData(keys.channelThreads("o1", "c1", "all"), { threads: [] });
  qc.setQueryData(keys.consultations("o1", "c1"), []);
  expect(conversationKept(qc, "o1", "c1", "m-2", true)).toBe(true);
});

test("a deleted file's cards say so in the lists that hold it, which aren't read again", () => {
  const qc = new QueryClient();
  const file = "9b1f8a54-0000-4000-8000-000000000001";
  qc.setQueryData(keys.messages("o1", "c1"), [
    msg({
      id: "m-1",
      meta: {
        artifacts: [
          { id: file, version: 2, title: "plano.pdf" },
          { id: "other", title: "x" },
        ],
      },
    }),
    msg({ id: "m-2" }),
  ]);
  expect(markFileDeleted(qc, "o1", "c1", file)).toBe(true);
  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.[0]?.meta?.artifacts).toEqual([
    { id: file, deleted: true, title: "plano.pdf" },
    { id: "other", title: "x" },
  ]);
  expect(markFileDeleted(qc, "o1", "c1", "nowhere")).toBe(false);
});

test("a page's approval cards land where each card reads its approval", () => {
  const qc = new QueryClient();
  seedCards(qc, "o1", {
    artifacts: [],
    polls: [],
    choices: [],
    blocks: [],
    approvals: [{ id: "ap-1", status: "pending" } as never],
  });
  expect(qc.getQueryData(keys.approval("o1", "ap-1"))).toEqual({ id: "ap-1", status: "pending" });
  // An older server's cards have none.
  seedCards(qc, "o1", { artifacts: [], polls: [], choices: [], blocks: [] });
});

test("the screens hear the cache once per frame, in order, and at most a short wait without frames", async () => {
  const frames: (() => void)[] = [];
  const schedule = notifyOncePerFrame((callback) => frames.push(callback), 20);
  const heard: number[] = [];
  schedule(() => heard.push(1));
  schedule(() => heard.push(2));
  expect(frames).toHaveLength(1);
  expect(heard).toEqual([]);
  frames[0]?.();
  expect(heard).toEqual([1, 2]);
  // No frame comes (in the background): the wait ends it.
  schedule(() => heard.push(3));
  await new Promise((r) => setTimeout(r, 40));
  expect(heard).toEqual([1, 2, 3]);
  // Without frames at all: right after the current task.
  const now = notifyOncePerFrame(undefined);
  now(() => heard.push(4));
  now(() => heard.push(5));
  await new Promise((r) => setTimeout(r, 5));
  expect(heard).toEqual([1, 2, 3, 4, 5]);
});
