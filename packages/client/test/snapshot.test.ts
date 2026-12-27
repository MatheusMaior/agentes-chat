import { expect, spyOn, test } from "bun:test";
import { MutationObserver, onlineManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import type { ApiClient, Me, Message, SnapshotStorage } from "../src/index";
import {
  cacheMessage,
  createSnapshot,
  keys,
  MISSIONS_WAITING_COUNT,
  messagesQuery,
  readSnapshot,
  SNAPSHOT_MAX_AGE_MS,
  SNAPSHOT_VERSION,
} from "../src/index";
import { recentConversations } from "../src/lib/recent";

const memory = () => {
  let value: string | null = null;
  const store: SnapshotStorage & { value: () => string | null } = {
    read: async () => value,
    write: async (v) => {
      value = v;
    },
    remove: async () => {
      value = null;
    },
    value: () => value,
  };
  return store;
};

const me = (id: string): Me => ({ user: { id, name: id, email: `${id}@acme.test` } as Me["user"], organizations: [] });

const msg = (id: string, over: Partial<Message> = {}): Message => ({
  id,
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "u1" },
  body: id,
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {},
  createdAt: "2026-10-21T10:00:00.000Z",
  ...over,
});

const tick = () => new Promise((r) => setTimeout(r, 0));

test("keeps the lists and the latest messages of a chat, without anything off the list or still sending", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  qc.setQueryData(keys.sidebarItems("o1"), { wiki: "always" });
  qc.setQueryData(keys.sidebarView("o1"), { favorites: ["agent:a1"] });
  qc.setQueryData(keys.overview("o1"), { approvalsWaitingForMe: 2 });
  const waiting = keys.missionList("o1", JSON.stringify(MISSIONS_WAITING_COUNT));
  qc.setQueryData(waiting, { missions: [], counts: { waitingYou: 1 } });
  const missoes = keys.missionList("o1", JSON.stringify({ status: "open" }));
  qc.setQueryData(missoes, { missions: [], counts: { waitingYou: 1 } });
  qc.setQueryData(keys.credentials("o1"), [{ id: "secret" }]);
  const many = Array.from({ length: 60 }, (_, i) => msg(`m${i}`));
  qc.setQueryData(keys.messages("o1", "c1"), [...many, msg("local", { local: "pending" })]);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  expect(next.getQueryData<Me>(keys.me)?.user.id).toBe("u1");
  expect(next.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1" }]);
  // Where I put the sidebar's tools and the counts that list one "when there's something": none moves in when the
  // server answers. The Missões tab's lists aren't kept.
  expect(next.getQueryData(keys.sidebarItems("o1"))).toEqual({ wiki: "always" });
  expect(next.getQueryData<unknown>(keys.sidebarView("o1"))).toEqual({ favorites: ["agent:a1"] });
  expect(next.getQueryData(keys.overview("o1"))).toEqual({ approvalsWaitingForMe: 2 });
  expect(next.getQueryData(waiting)).toEqual({ missions: [], counts: { waitingYou: 1 } });
  expect(next.getQueryData(missoes)).toBeUndefined();
  expect(next.getQueryData(keys.credentials("o1"))).toBeUndefined();
  const kept = next.getQueryData<Message[]>(keys.messages("o1", "c1")) ?? [];
  expect(kept).toHaveLength(50);
  expect(kept[0]?.id).toBe("m10");
  expect(kept.at(-1)?.id).toBe("m59");
});

test("a request that waits for the network isn't kept: what it carries stays in memory", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  onlineManager.setOnline(false);
  try {
    const connect = new MutationObserver(qc, { mutationFn: async (_typed: { apiKey: string }) => null });
    void connect.mutate({ apiKey: "fake-typed-key" }).catch(() => {});
    await tick();
    expect(connect.getCurrentResult().isPaused).toBe(true);
    await createSnapshot(qc, store).flush();
    expect(store.value()).toContain("u1");
    expect(store.value()).not.toContain("fake-typed-key");
  } finally {
    onlineManager.setOnline(true);
  }
});

test("only the most recently updated chats are kept, with their roster", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  for (let i = 0; i < 12; i++) {
    qc.setQueryData(keys.messages("o1", `c${i}`), [msg(`m${i}`)], { updatedAt: 1_000 + i });
    qc.setQueryData(keys.roster("o1", `c${i}`), [], { updatedAt: 1_000 + i });
  }
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  await createSnapshot(next, store).restore();
  expect(next.getQueryData(keys.messages("o1", "c11"))).toBeDefined();
  expect(next.getQueryData(keys.roster("o1", "c2"))).toBeDefined();
  expect(next.getQueryData(keys.messages("o1", "c1"))).toBeUndefined();
  expect(next.getQueryData(keys.roster("o1", "c1"))).toBeUndefined();
});

test("nothing is saved without a signed-in person", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  await createSnapshot(qc, store).flush();
  expect(store.value()).toBeNull();
});

test("clearing the cache (sign-out, sign-in, 401) drops the snapshot", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  const snapshot = createSnapshot(qc, store);
  const stop = snapshot.start();
  await snapshot.flush();
  expect(store.value()).not.toBeNull();
  qc.clear();
  await tick();
  expect(store.value()).toBeNull();
  stop();
});

test("an account waiting for its deletion is never kept: its screen is the server's to say, and what was saved goes", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  const snapshot = createSnapshot(qc, store);
  await snapshot.flush();
  expect(store.value()).not.toBeNull();
  const waiting = me("u1");
  waiting.user.deletion = { dueAt: "2026-11-18T10:00:00.000Z", requestedAt: "2026-11-11T10:00:00.000Z" };
  qc.setQueryData(keys.me, waiting);
  await snapshot.flush();
  expect(store.value()).toBeNull();
});

test("a saved account that waits for its deletion isn't put back: the snapshot goes", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  await createSnapshot(qc, store).flush();
  const saved = JSON.parse(store.value() ?? "");
  saved.state.queries[0].state.data.user.deletion = {
    dueAt: "2026-11-18T10:00:00.000Z",
    requestedAt: "2026-11-11T10:00:00.000Z",
  };
  await store.write(JSON.stringify(saved));

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(false);
  expect(next.getQueryData(keys.me)).toBeUndefined();
  expect(store.value()).toBeNull();
});

test("someone else on this device: the snapshot and the previous person's workspace data go", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  const snapshot = createSnapshot(next, store);
  const stop = snapshot.start();
  await snapshot.restore();
  next.setQueryData(keys.me, me("u2"));
  await tick();
  expect(store.value()).toBeNull();
  expect(next.getQueryData(keys.channels("o1"))).toBeUndefined();
  stop();
});

test("an old or other-version snapshot is ignored and dropped", async () => {
  const store = memory();
  const state = { mutations: [], queries: [] };
  await store.write(JSON.stringify({ v: SNAPSHOT_VERSION + 1, savedAt: Date.now(), owner: "u1", state }));
  expect(await createSnapshot(new QueryClient(), store).restore()).toBe(false);
  expect(store.value()).toBeNull();

  const savedAt = Date.now() - SNAPSHOT_MAX_AGE_MS - 1;
  await store.write(JSON.stringify({ v: SNAPSHOT_VERSION, savedAt, owner: "u1", state }));
  expect(await createSnapshot(new QueryClient(), store).restore()).toBe(false);
  expect(store.value()).toBeNull();
});

test("recent conversations: unread first, then the latest activity, channels I'm in and DMs", () => {
  const channel = (id: string, at: string, over: object = {}) =>
    ({ id, isMember: true, unreadCount: 0, lastMessage: { id: `in ${id}`, createdAt: at }, ...over }) as never;
  const dm = (channelId: string, at: string, unread = 0) =>
    ({ channelId, unread, lastMessage: { id: `in ${channelId}`, createdAt: at } }) as never;
  const recent = recentConversations(
    [
      channel("old", "2026-10-01T00:00:00Z"),
      channel("new", "2026-10-20T00:00:00Z"),
      channel("unread", "2026-09-01T00:00:00Z", { unreadCount: 3 }),
      channel("notMine", "2026-10-21T00:00:00Z", { isMember: false }),
      channel("empty", "", { lastMessage: null }),
    ],
    [dm("dm", "2026-10-19T00:00:00Z")],
    3,
  );
  expect(recent).toEqual([
    { id: "unread", lastId: "in unread" },
    { id: "new", lastId: "in new" },
    { id: "dm", lastId: "in dm" },
  ]);
  // A reply inside a thread is never on the conversation's own page: nothing to look for there.
  const inThread = { channelId: "dm", unread: 0, lastMessage: { id: "r9", threadId: "m1", createdAt: "" } } as never;
  expect(recentConversations([], [inThread], 3)).toEqual([{ id: "dm", lastId: null }]);
});

test("a chat's agents' questions and thread links are kept with its messages: opened from the snapshot, its rows are whole", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.messages("o1", "c1"), [msg("m1")]);
  qc.setQueryData(keys.consultations("o1", "c1"), [{ id: "q1" }]);
  qc.setQueryData(keys.channelThreads("o1", "c1", "all"), { threads: [{ id: "m1", replyCount: 2 }] });
  // Archived threads, and a chat whose messages aren't kept, are not.
  qc.setQueryData(keys.channelThreads("o1", "c1", "archived"), { threads: [] });
  qc.setQueryData(keys.consultations("o1", "c2"), [{ id: "q2" }]);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  expect(next.getQueryData(keys.consultations("o1", "c1"))).toEqual([{ id: "q1" }]);
  expect(next.getQueryData(keys.channelThreads("o1", "c1", "all"))).toEqual({ threads: [{ id: "m1", replyCount: 2 }] });
  // Counted as fetched: the conversation doesn't wait on them to show.
  expect(next.getQueryState(keys.consultations("o1", "c1"))?.dataUpdateCount ?? 0).toBeGreaterThan(0);
  expect(next.getQueryData(keys.channelThreads("o1", "c1", "archived"))).toBeUndefined();
  expect(next.getQueryData(keys.consultations("o1", "c2"))).toBeUndefined();
});

test("the conversation list's threads are kept, their first page only: a launch draws them with the channels and DMs", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  const list = keys.threadList("o1", { tab: "all", mine: true, limit: 50 });
  qc.setQueryData(list, {
    pages: [
      { threads: [{ id: "t1" }], nextCursor: "a" },
      { threads: [{ id: "t2" }], nextCursor: null },
    ],
    pageParams: ["", "a"],
  });
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  expect(next.getQueryData(list)).toEqual({ pages: [{ threads: [{ id: "t1" }], nextCursor: "a" }], pageParams: [""] });
});

test("the widgets the home shows are kept: my own board, or the one chosen for the home, and no other", async () => {
  const kept = async (homeDashboardId: string | null) => {
    const qc = new QueryClient();
    const store = memory();
    qc.setQueryData(keys.me, me("u1"));
    qc.setQueryData(keys.dashboardList("o1"), {
      home: null,
      dashboards: [{ id: "d1" }, { id: "d2" }],
      homeDashboardId,
    });
    qc.setQueryData(keys.dashboardHome("o1"), { id: "mine" });
    qc.setQueryData(keys.dashboard("o1", "d1"), { id: "d1" });
    qc.setQueryData(keys.dashboard("o1", "d2"), { id: "d2" });
    await createSnapshot(qc, store).flush();
    const next = new QueryClient();
    await createSnapshot(next, store).restore();
    const boards = [keys.dashboardHome("o1"), keys.dashboard("o1", "d1"), keys.dashboard("o1", "d2")];
    return boards.flatMap((key) => next.getQueryData<{ id: string }>(key)?.id ?? []);
  };
  expect(await kept(null)).toEqual(["mine"]);
  expect(await kept("d2")).toEqual(["d2"]);
});

test("a kept chat's cards are kept with what they show: opened from the snapshot, a card draws whole, never a file's tile first", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  const refs = [
    { id: "card", version: 2, title: "Próximo passo" },
    { id: "doc", version: 1, title: "Notas" },
  ];
  qc.setQueryData(keys.messages("o1", "c1"), [msg("m1", { meta: { artifacts: refs } })]);
  qc.setQueryData(keys.artifact("o1", "card", 2), { id: "card", kind: "choices", shownVersion: 2 });
  qc.setQueryData(keys.choices("o1", "card"), { id: "card", answer: null });
  // A file is a tile of one size, and a card no kept message shows is nobody's.
  qc.setQueryData(keys.artifact("o1", "doc", 1), { id: "doc", kind: "document", shownVersion: 1 });
  qc.setQueryData(keys.poll("o1", "elsewhere"), { id: "elsewhere", votes: [] });
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  expect(next.getQueryData(keys.artifact("o1", "card", 2))).toEqual({ id: "card", kind: "choices", shownVersion: 2 });
  expect(next.getQueryData(keys.choices("o1", "card"))).toEqual({ id: "card", answer: null });
  expect(next.getQueryData(keys.artifact("o1", "doc", 1))).toBeUndefined();
  expect(next.getQueryData(keys.poll("o1", "elsewhere"))).toBeUndefined();
});

test("leaving with nothing new since the last save writes nothing; leaving after a change writes it", async () => {
  const qc = new QueryClient();
  const store = memory();
  let writes = 0;
  const counting: SnapshotStorage = {
    ...store,
    write: async (v) => {
      writes++;
      await store.write(v);
    },
  };
  qc.setQueryData(keys.me, me("u1"));
  const snapshot = createSnapshot(qc, counting, { saveAfterMs: 60_000 });
  const stop = snapshot.start();
  await snapshot.flush();
  expect(writes).toBe(1);
  // The notification shade, a quick look at another app: nothing changed meanwhile.
  await snapshot.flush();
  await snapshot.flush();
  expect(writes).toBe(1);
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  await snapshot.flush();
  expect(writes).toBe(2);
  stop();
  // Not following the cache any more: a flush writes, as it can't know.
  await snapshot.flush();
  expect(writes).toBe(3);
});

test("restored snapshot queries show immediately and still revalidate on mount inside staleTime", async () => {
  const qc = new QueryClient();
  const store = memory();
  const staleAgent = { id: "a1", brain: { kind: "claude_code", model: "Opus 5.5" } };
  const freshAgent = { id: "a1", brain: { kind: "claude_code", model: "Fable 5.2" } };
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.agents("o1"), [staleAgent]);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  // Instant paint from the snapshot, marked stale so mounted queries revalidate right away.
  expect(next.getQueryData(keys.agents("o1"))).toEqual([staleAgent]);
  expect(next.getQueryState(keys.agents("o1"))?.isInvalidated).toBe(true);

  let fetches = 0;
  const obs = new QueryObserver(next, {
    queryKey: keys.agents("o1"),
    queryFn: async () => {
      fetches++;
      return [freshAgent];
    },
    staleTime: 30_000,
  });
  const unsub = obs.subscribe(() => {});
  await new Promise((r) => setTimeout(r, 20));
  unsub();

  expect(fetches).toBe(1);
  expect(next.getQueryData(keys.agents("o1"))).toEqual([freshAgent]);
});

test("restored with their own ages (revalidate: stale): staleTime decides on mount, and revalidateRestored reads what the snapshot drew", async () => {
  const qc = new QueryClient();
  const store = memory();
  const saved = { id: "a1", brain: { kind: "claude_code", model: "Opus 5.5" } };
  const fresh = { id: "a1", brain: { kind: "claude_code", model: "Fable 5.2" } };
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.agents("o1"), [saved]);
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  const snapshot = createSnapshot(next, store, { revalidate: "stale" });
  const stop = snapshot.start();
  expect(await snapshot.restore()).toBe(true);
  expect(next.getQueryState(keys.agents("o1"))?.isInvalidated).toBe(false);
  expect(next.getQueryState(keys.agents("o1"))?.dataUpdatedAt).toBe(qc.getQueryState(keys.agents("o1"))?.dataUpdatedAt);

  // Mounted inside its staleTime: drawn from the snapshot, no request yet.
  let fetches = 0;
  const agents = new QueryObserver(next, {
    queryKey: keys.agents("o1"),
    queryFn: async () => {
      fetches++;
      return [fresh];
    },
    staleTime: 30_000,
  });
  const unsub = agents.subscribe(() => {});
  await tick();
  expect(fetches).toBe(0);
  expect(next.getQueryData(keys.agents("o1"))).toEqual([saved]);

  // Once the app is in view: what is on screen reads again, the rest is marked to read as it mounts.
  await snapshot.revalidateRestored();
  expect(fetches).toBe(1);
  expect(next.getQueryData(keys.agents("o1"))).toEqual([fresh]);
  expect(next.getQueryState(keys.channels("o1"))?.isInvalidated).toBe(true);
  // Only once.
  await snapshot.revalidateRestored();
  expect(fetches).toBe(1);
  unsub();
  stop();
});

test("a restored query fetched since isn't read again by revalidateRestored; one the app only wrote into is", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.agents("o1"), [{ id: "a1" }]);
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  const snapshot = createSnapshot(next, store, { revalidate: "stale" });
  const stop = snapshot.start();
  await snapshot.restore();
  const counts = { agents: 0, channels: 0 };
  const watch = (key: readonly unknown[], name: keyof typeof counts) =>
    new QueryObserver(next, {
      queryKey: key,
      queryFn: async () => {
        counts[name]++;
        return [];
      },
      staleTime: 30_000,
    }).subscribe(() => {});
  const offAgents = watch(keys.agents("o1"), "agents");
  const offChannels = watch(keys.channels("o1"), "channels");
  // Fetched from the server since the launch, and written into by the app (a socket's event).
  await next.refetchQueries({ queryKey: keys.agents("o1") });
  next.setQueryData(keys.channels("o1"), [{ id: "c1" }, { id: "c2" }]);
  expect(counts).toEqual({ agents: 1, channels: 0 });
  await snapshot.revalidateRestored();
  expect(counts).toEqual({ agents: 1, channels: 1 });
  offAgents();
  offChannels();
  stop();
});

test("a snapshot read at once (readSnapshot) restores synchronously, before anything renders", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  await createSnapshot(qc, store).flush();

  const saved = readSnapshot(store.value());
  expect(saved?.owner).toBe("u1");
  const next = new QueryClient();
  createSnapshot(next, store, { revalidate: "stale" }).restoreSaved(saved as NonNullable<typeof saved>);
  expect(next.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1" }]);

  // Nothing, unreadable, another version, too old, or an account waiting for its deletion: nothing to restore.
  expect(readSnapshot(null)).toBeNull();
  expect(readSnapshot("{not json")).toBeNull();
  const raw = JSON.parse(store.value() ?? "");
  expect(readSnapshot(JSON.stringify({ ...raw, v: SNAPSHOT_VERSION + 1 }))).toBeNull();
  expect(readSnapshot(store.value(), raw.savedAt + SNAPSHOT_MAX_AGE_MS + 1)).toBeNull();
  raw.state.queries[0].state.data.user.deletion = { dueAt: "2026-11-18T10:00:00.000Z" };
  expect(readSnapshot(JSON.stringify(raw))).toBeNull();
});

test("a save turns into text only the queries that changed since the last one", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  qc.setQueryData(keys.agents("o1"), [{ id: "a1" }]);
  const snapshot = createSnapshot(qc, store);
  await snapshot.flush();
  const first = JSON.parse(store.value() ?? "");
  await Bun.sleep(5);
  qc.setQueryData(keys.agents("o1"), [{ id: "a1" }, { id: "a2" }]);
  await snapshot.flush();
  const second = JSON.parse(store.value() ?? "");
  type Saved = { queryHash: string; dehydratedAt: number; state: { data: unknown } };
  const byHash = (s: { state: { queries: Saved[] } }) => new Map(s.state.queries.map((q) => [q.queryHash, q]));
  const [before, after] = [byHash(first), byHash(second)];
  const channels = JSON.stringify(keys.channels("o1"));
  const agents = JSON.stringify(keys.agents("o1"));
  // The same text for what didn't change (down to when it was first written), new text for what did.
  expect(after.get(channels)).toEqual(before.get(channels));
  expect(after.get(agents)?.dehydratedAt).toBeGreaterThan(before.get(agents)?.dehydratedAt ?? 0);
  expect(after.get(agents)?.state.data).toEqual([{ id: "a1" }, { id: "a2" }]);
  expect(second.savedAt).toBeGreaterThan(first.savedAt);

  // What it restores is the cache as it is now.
  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  expect(next.getQueryData(keys.agents("o1"))).toEqual([{ id: "a1" }, { id: "a2" }]);
  expect(next.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1" }]);
});

test("a tiered save dehydrates once and writes a shared card only to the chats that reference it in its workspace", async () => {
  const qc = new QueryClient();
  const blobs = new Map<string, string>();
  const writes: string[] = [];
  const store: SnapshotStorage = {
    ...memory(),
    chats: {
      readNow: (chat) => blobs.get(chat) ?? null,
      write: async (chat, value) => {
        writes.push(chat);
        blobs.set(chat, value);
      },
      remove: async (chat) => {
        blobs.delete(chat);
      },
    },
  };
  qc.setQueryData(keys.me, me("u1"));
  for (const channelId of ["c1", "c2", "c3"]) {
    const meta = channelId === "c3" ? {} : { artifacts: [{ id: "card", title: "Vote", version: 1 }] };
    qc.setQueryData(keys.messages("o1", channelId), [msg(channelId, { channelId, meta })]);
  }
  qc.setQueryData(keys.poll("o1", "card"), { votes: ["first"] });
  qc.setQueryData(keys.poll("o2", "card"), { votes: ["other workspace"] });
  const snapshot = createSnapshot(qc, store);
  const all = spyOn(qc.getQueryCache(), "getAll");
  try {
    await snapshot.flush();
    // One scan to pick the groups and one to dehydrate every changed query.
    expect(all).toHaveBeenCalledTimes(2);
    expect(blobs.get("o1/c1")).toContain("first");
    expect(blobs.get("o1/c1")).not.toContain("other workspace");
    expect(blobs.get("o1/c3")).not.toContain("first");
    writes.length = 0;
    qc.setQueryData(keys.poll("o1", "card"), { votes: ["second"] });
    await snapshot.flush();
    expect(writes.sort()).toEqual(["o1/c1", "o1/c2"]);
    for (const chat of writes) expect(blobs.get(chat)).toContain("second");
    writes.length = 0;
    await snapshot.flush();
    expect(writes).toHaveLength(0);
  } finally {
    all.mockRestore();
  }
});

test("an indexed cold chat reads once, never overtakes fresh messages and cannot survive a wipe", async () => {
  const qc = new QueryClient();
  const blobs = new Map<string, string>();
  const reads: string[] = [];
  const pending: (() => void)[] = [];
  const store: SnapshotStorage = {
    ...memory(),
    chats: {
      readNow: () => null,
      read: (chat) => {
        reads.push(chat);
        const captured = blobs.get(chat) ?? null;
        return new Promise((resolve) => pending.push(() => resolve(captured)));
      },
      write: async (chat, value) => {
        blobs.set(chat, value);
      },
      remove: async (chat) => {
        blobs.delete(chat);
      },
    },
  };
  qc.setQueryData(keys.me, me("u1"));
  for (const channelId of ["c1", "c2", "c3"]) {
    qc.setQueryData(keys.messages("o1", channelId), [msg("saved", { channelId })]);
  }
  await createSnapshot(qc, store).flush();
  const next = new QueryClient();
  const saved = createSnapshot(next, store);
  expect(await saved.restore()).toBe(true);
  for (const channel of ["c1", "c1", "c2", "c3", "absent"]) expect(saved.hydrateChat("o1", channel)).toBe(false);
  expect(reads).toEqual(["o1/c1", "o1/c2", "o1/c3"]);
  pending[0]?.();
  await tick();
  expect(next.getQueryData(keys.messages("o1", "c1"))).toEqual([msg("saved")]);
  next.setQueryData(keys.messages("o1", "c2"), [msg("server")]);
  pending[1]?.();
  await tick();
  expect(next.getQueryData(keys.messages("o1", "c2"))).toEqual([msg("server")]);
  await saved.wipe();
  pending[2]?.();
  await tick();
  expect(next.getQueryData(keys.messages("o1", "c3"))).toBeUndefined();
});

test("a saved copy that lands while the server's page is on its way gives way to it; what came live stays", async () => {
  const blobs = new Map<string, string>();
  let land = () => {};
  const store: SnapshotStorage = {
    ...memory(),
    chats: {
      readNow: () => null,
      read: (chat) => new Promise((resolve) => (land = () => resolve(blobs.get(chat) ?? null))),
      write: async (chat, value) => void blobs.set(chat, value),
      remove: async (chat) => void blobs.delete(chat),
    },
  };
  const at = (id: string, minute: number) => msg(id, { createdAt: `2026-10-21T10:0${minute}:00.000Z` });
  const qc = new QueryClient();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.messages("o1", "c1"), [at("m1", 1), at("deleted-since", 2), at("m3", 3)]);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  const saved = createSnapshot(next, store);
  await saved.restore();
  const page = Promise.withResolvers<Message[]>();
  const api = { chat: { messages: () => page.promise } } as unknown as ApiClient;
  const read = next.fetchQuery(messagesQuery(api, "o1", "c1"));
  saved.hydrateChat("o1", "c1");
  land();
  await tick();
  const ids = () => next.getQueryData<Message[]>(keys.messages("o1", "c1"))?.map((m) => m.id);
  expect(ids()).toEqual(["m1", "deleted-since", "m3"]);
  cacheMessage(next, "o1", at("live", 5));
  page.resolve([at("m1", 1), at("m3", 3), at("m4", 4)]);
  await read;
  expect(ids()).toEqual(["m1", "m3", "m4", "live"]);
});

test("a chat whose page left the memory unopened is shown from the device again at the next tap", async () => {
  let shell: string | null = null;
  const chatBlobs = new Map<string, string>();
  const store: SnapshotStorage = {
    read: async () => shell,
    readNow: () => shell,
    write: async (v) => {
      shell = v;
    },
    remove: async () => {
      shell = null;
    },
    chats: {
      readNow: (chat) => chatBlobs.get(chat) ?? null,
      write: async (chat, v) => {
        chatBlobs.set(chat, v);
      },
      remove: async (chat) => {
        chatBlobs.delete(chat);
      },
    },
  };
  const before = new QueryClient();
  before.setQueryData(keys.me, me("u1"));
  before.setQueryData(keys.messages("o1", "c1"), [msg("m1", { channelId: "c1" })]);
  await createSnapshot(before, store, { maxChats: 2 }).flush();

  const qc = new QueryClient();
  const saved = createSnapshot(qc, store, { maxChats: 2, revalidate: "stale" });
  saved.restoreSaved(readSnapshot(shell) as NonNullable<ReturnType<typeof readSnapshot>>);
  const stop = saved.start();
  // Read ahead of any tap, then let go as a page no screen asked for is.
  expect(saved.hydrateChat("o1", "c1")).toBe(true);
  qc.removeQueries({ queryKey: keys.messages("o1", "c1") });
  expect(saved.hydrateChat("o1", "c1")).toBe(true);
  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.map((m) => m.id)).toEqual(["m1"]);
  stop();
});

test("tiered snapshot keeps the startup shell lightweight and hydrates each chat synchronously on demand", async () => {
  let shell: string | null = null;
  const chatBlobs = new Map<string, string>();
  const chatWrites: string[] = [];
  const store: SnapshotStorage = {
    read: async () => shell,
    readNow: () => shell,
    write: async (v) => {
      shell = v;
    },
    remove: async () => {
      shell = null;
    },
    chats: {
      readNow: (chat) => chatBlobs.get(chat) ?? null,
      write: async (chat, v) => {
        chatWrites.push(chat);
        chatBlobs.set(chat, v);
      },
      remove: async (chat) => {
        chatBlobs.delete(chat);
      },
    },
  };

  const qc = new QueryClient();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }, { id: "c2" }]);
  qc.setQueryData(keys.messages("o1", "c1"), [msg("m1", { channelId: "c1" })], { updatedAt: 2_000 });
  qc.setQueryData(keys.consultations("o1", "c1"), [{ id: "q1" }]);
  qc.setQueryData(keys.messages("o1", "c2"), [msg("m2", { channelId: "c2" })], { updatedAt: 1_000 });
  const first = createSnapshot(qc, store, { maxChats: 2, revalidate: "stale" });
  await first.flush();

  // Shell has home lists and chat index, never message bodies.
  expect(shell).not.toBeNull();
  expect(shell).not.toContain('"m1"');
  expect(shell).not.toContain('"m2"');
  expect(chatBlobs.has("o1/c1")).toBe(true);
  expect(chatBlobs.has("o1/c2")).toBe(true);
  expect(chatWrites).toEqual(["o1/c1", "o1/c2"]);

  // Updating only c1 rewrites only c1, not c2.
  qc.setQueryData(keys.messages("o1", "c1"), [msg("m1", { channelId: "c1" }), msg("m1b", { channelId: "c1" })], {
    updatedAt: 3_000,
  });
  chatWrites.length = 0;
  await first.flush();
  expect(chatWrites).toEqual(["o1/c1"]);

  // Fresh launch restores only the shell; chats hydrate on demand in <1ms.
  const next = new QueryClient();
  const second = createSnapshot(next, store, { maxChats: 2, revalidate: "stale" });
  const saved = readSnapshot(shell);
  expect(saved?.chats).toEqual(["o1/c1", "o1/c2"]);
  second.restoreSaved(saved as NonNullable<typeof saved>);
  expect(next.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1" }, { id: "c2" }]);
  expect(next.getQueryData(keys.messages("o1", "c1"))).toBeUndefined();
  expect(second.storedChats()).toEqual(["o1/c1", "o1/c2"]);

  // Flushing before opening c2 keeps c2 on disk instead of dropping un-hydrated chats.
  await second.flush();
  expect(chatBlobs.has("o1/c2")).toBe(true);

  // After launch revalidation, hydrating a chat paints it immediately and marks it invalidated to revalidate on mount.
  await second.revalidateRestored();
  expect(second.hydrateChat("o1", "c1")).toBe(true);
  expect(second.hydrateChat("o1", "c1")).toBe(false);
  expect(next.getQueryData<Message[]>(keys.messages("o1", "c1"))?.map((m) => m.id)).toEqual(["m1", "m1b"]);
  expect(next.getQueryData(keys.consultations("o1", "c1"))).toEqual([{ id: "q1" }]);
  expect(next.getQueryState(keys.messages("o1", "c1"))?.isInvalidated).toBe(true);

  // Eviction beyond maxChats removes the oldest tier-2 chat.
  next.setQueryData(keys.messages("o1", "c3"), [msg("m3", { channelId: "c3" })], { updatedAt: 4_000 });
  await second.flush();
  expect(chatBlobs.has("o1/c3")).toBe(true);
  expect(chatBlobs.has("o1/c1")).toBe(true);
  expect(chatBlobs.has("o1/c2")).toBe(false);

  // Wipe clears both shell and all remaining tier-2 chats.
  await second.wipe();
  expect(shell).toBeNull();
  expect(chatBlobs.size).toBe(0);
});
