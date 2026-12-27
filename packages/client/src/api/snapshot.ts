import { type DehydratedState, dehydrate, hashKey, hydrate, type Query, type QueryClient } from "@tanstack/react-query";
import type { DashboardList } from "../dashboards/types";
import { artifactRefs, isCardKind } from "../lib/artifacts";
import { markSaved } from "../lib/timeline";
import { keys, ME_HASH } from "./keys";
import { MISSIONS_WAITING_COUNT } from "./missions";
import type { Artifact, Me, Message } from "./types";

/**
 * A snapshot of the conversations on this device: opening the app shows the
 * last lists and recent chats at once, then they revalidate (the server stays
 * the source of truth; `SnapshotOptions.revalidate` says when). Each app brings
 * its own storage (IndexedDB on the web, a key-value file the phone reads
 * before its first frame).
 *
 * Only an allow-list is kept: the signed-in person, the conversation lists,
 * agents and people, the sidebar's tools and counts, and the latest messages
 * of the most recent chats. It belongs to one person: dropped when `me` leaves
 * the cache (`qc.clear()` on sign-out, sign-in or a 401), comes back as
 * someone else, or waits for its deletion.
 */
export interface SnapshotStorage {
  read(): Promise<string | null>;
  /**
   * The saved string at once, where the storage can answer synchronously (the phone's key-value file): the app puts it
   * in the cache before its first frame (`restoreSaved`).
   */
  readNow?(): string | null;
  write(value: string): Promise<void>;
  remove(): Promise<void>;
  /**
   * Optional per-conversation storage (tier 2): keeps each chat's messages, threads, consultations, and cards in its
   * own key so cold start parses only the lightweight home shell. A chat outside the initial memory
   * budget can still arrive from disk while the server request is in flight.
   */
  chats?: {
    readNow(chat: string): string | null;
    read?(chat: string): Promise<string | null>;
    write(chat: string, value: string): Promise<void>;
    remove(chat: string): Promise<void>;
  };
}

/** Bump when a cached shape changes: older snapshots are ignored. */
export const SNAPSHOT_VERSION = 1;
/** Conversations kept, most recently updated first. */
export const SNAPSHOT_CHATS = 10;
/** Messages kept per conversation (the newest). */
export const SNAPSHOT_MESSAGES = 50;
/** Older snapshots are ignored (the app loads from the server). */
export const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** A change's longest wait to be saved, unless the app asks for another (`SnapshotOptions.saveAfterMs`). */
const SAVE_DELAY_MS = 2_000;
/** A save that is due waits for a quiet moment of the thread, never longer than this. */
const IDLE_WAIT_MS = 5_000;

export interface SnapshotOptions {
  /**
   * How long after a change the next save runs; the changes in between ride along with it. A save is the whole
   * snapshot (every list and the recent chats turned into one string) on the thread that draws, so an app where that
   * thread also moves the screens (the phone) saves less often and on `flush` when it goes to the background.
   */
  saveAfterMs?: number;
  /**
   * What a restored query reads again. "all" (the default): every one, as it mounts, whatever its `staleTime` (a change
   * saved right before a reload, or made elsewhere, never sits behind a fresh snapshot). "stale": each keeps when it
   * was fetched, so its `staleTime` decides as it mounts, and the app asks for the rest itself once it is in view
   * (`revalidateRestored`): a launch's first frames draw from the snapshot without a request for every list.
   */
  revalidate?: "all" | "stale";
  /** Maximum conversations kept (defaults to `SNAPSHOT_CHATS`). Tier-2 storage can keep more at zero startup cost. */
  maxChats?: number;
}

type IdleCallbacks = {
  requestIdleCallback?: (run: () => void, options: { timeout: number }) => unknown;
  cancelIdleCallback?: (handle: unknown) => void;
};

/**
 * Runs `run` once the thread is idle (at the latest after `waitMs`) where the platform says when (a browser, the
 * phone), else on the next turn. Never at once, so the caller holds the returned cancel before `run` can start.
 */
export function whenIdle(run: () => void, waitMs = IDLE_WAIT_MS): () => void {
  const idle = globalThis as unknown as IdleCallbacks;
  if (typeof idle.requestIdleCallback === "function") {
    try {
      const handle = idle.requestIdleCallback(run, { timeout: waitMs });
      return () => idle.cancelIdleCallback?.(handle);
    } catch {
      // A platform that has the call but can't serve it: the next turn instead.
    }
  }
  const timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
}

/** A saved snapshot, read and checked (`readSnapshot`). */
export interface SavedSnapshot {
  v: number;
  savedAt: number;
  owner: string;
  /** Chat keys (`<orgId>/<channelId>`) stored individually in `storage.chats` (tier 2). */
  chats?: string[];
  state: DehydratedState;
}

/** A single chat's tier-2 snapshot (`storage.chats`). */
interface SavedChatSnapshot {
  v: number;
  savedAt: number;
  owner: string;
  state: DehydratedState;
}

function readChatSnapshot(raw: string | null, expectedOwner: string, now = Date.now()): SavedChatSnapshot | null {
  if (!raw) return null;
  let saved: SavedChatSnapshot;
  try {
    saved = JSON.parse(raw) as SavedChatSnapshot;
  } catch {
    return null;
  }
  if (!saved || saved.v !== SNAPSHOT_VERSION || saved.owner !== expectedOwner) return null;
  if (!(now - saved.savedAt <= SNAPSHOT_MAX_AGE_MS)) return null;
  if (!Array.isArray(saved.state?.queries)) return null;
  return saved;
}

/**
 * The saved string as a snapshot to restore: null when there is none, or it can't be read, is another version, is
 * older than `SNAPSHOT_MAX_AGE_MS`, or belongs to an account waiting for its deletion (such a snapshot is to be wiped).
 */
export function readSnapshot(raw: string | null, now = Date.now()): SavedSnapshot | null {
  if (!raw) return null;
  let snapshot: SavedSnapshot;
  try {
    snapshot = JSON.parse(raw) as SavedSnapshot;
  } catch {
    return null;
  }
  if (!snapshot || snapshot.v !== SNAPSHOT_VERSION || !(now - snapshot.savedAt <= SNAPSHOT_MAX_AGE_MS)) return null;
  if (!Array.isArray(snapshot.state?.queries)) return null;
  const saved = snapshot.state.queries.find((q) => q.queryHash === ME_HASH)?.state.data as Me | null | undefined;
  // `save` keeps no account that waits for its deletion, but a snapshot an older version of the app wrote can.
  if (saved?.user.deletion) return null;
  return snapshot;
}

/**
 * `["org", orgId, <list>]`: the lists the shell and the chat need right away. Where I put the sidebar's tools too, and
 * the overview with its count of the approvals waiting for me, so no tool moves in once the server answers; my
 * favorites, whose strip over the phone's conversations came in with the server's answer and pushed every row down, one
 * of them maybe under a finger, and the last places I was, above them too; and how I look at Tarefas, so the board
 * doesn't open as the default and then turn into my list.
 */
const ORG_LISTS = new Set([
  "channels",
  "dms",
  "agents",
  "members",
  "team",
  "detail",
  "sidebar-items",
  "sidebar-view",
  "recents",
  "overview",
  "issues-view",
]);
/**
 * `["org", orgId, "channel", channelId, <part>]`: kept for the chats in the snapshot. With its messages, what changes
 * their rows (the agents' questions to each other here, and the threads' links below, `chatThreads`): a chat opened
 * from the snapshot shows its rows whole, and none grows under the person once the server answers.
 */
const CHAT_PARTS = new Set(["messages", "roster", "members", "consultations"]);

const isMe = (key: readonly unknown[]) => key.length === 1 && key[0] === "me";
/** `["org", orgId, "threads", "channel", channelId, "all"]`: a chat's threads, for the links under their roots. */
const chatThreads = (key: readonly unknown[]) =>
  key.length === 6 && key[0] === "org" && key[2] === "threads" && key[3] === "channel" && key[5] === "all"
    ? { chat: `${key[1]}/${key[4]}`, part: "threads" }
    : null;
const chatPart = (key: readonly unknown[]) =>
  key.length === 5 && key[0] === "org" && key[2] === "channel" && CHAT_PARTS.has(key[4] as string)
    ? { chat: `${key[1]}/${key[3]}`, part: key[4] as string }
    : chatThreads(key);
const isOrgList = (key: readonly unknown[]) => key.length === 3 && key[0] === "org" && ORG_LISTS.has(key[2] as string);
/** `["org", orgId, "missions", "list", <query>]`: only the sidebar's count of the missions waiting for me. */
const WAITING_COUNT = JSON.stringify(MISSIONS_WAITING_COUNT);
const isWaitingCount = (key: readonly unknown[]) =>
  key.length === 5 && key[0] === "org" && key[2] === "missions" && key[3] === "list" && key[4] === WAITING_COUNT;
/**
 * `["org", orgId, "threads", "list", <filters>]`: the threads and missions of the conversation list. Without them a
 * launch drew the list from its channels and DMs alone, and the threads came in from the server a moment later,
 * between them, moving every row under them (seen on a phone). Only their first page is written (`firstPage`).
 */
const isThreadList = (key: readonly unknown[]) =>
  key.length === 5 && key[0] === "org" && key[2] === "threads" && key[3] === "list";
/** `["org", orgId, "dashboards", <part>, …]`: the list of boards, my own board, any other one. */
const boardPart = (key: readonly unknown[]) => (key[0] === "org" && key[2] === "dashboards" ? key[3] : null);
/** Always kept (a chat's parts only for the most recent chats, a board only where the home shows it: `shellOf`). */
const isKept = (key: readonly unknown[]) =>
  isMe(key) || isOrgList(key) || isWaitingCount(key) || isThreadList(key) || boardPart(key) === "list";

/**
 * What a launch draws around the chats: the lists always kept, and the board each home shows, the one its list of
 * boards names or my own. Without it the phone held empty cards over the conversations at every opening, and for who has
 * no widget the one row that stands there pulled the whole list up once the server answered.
 */
function shellOf(loaded: Query[]): Query[] {
  const onHome = new Set<string>();
  for (const q of loaded) {
    if (boardPart(q.queryKey) !== "list") continue;
    const orgId = q.queryKey[1] as string;
    const chosen = (q.state.data as DashboardList).homeDashboardId;
    onHome.add(hashKey(chosen ? keys.dashboard(orgId, chosen) : keys.dashboardHome(orgId)));
  }
  return loaded.filter((q) => isKept(q.queryKey) || onHome.has(q.queryHash));
}

/** A paged list's first page only: the newest, what a launch shows; the rest loads as the person scrolls. */
export function firstPage(data: unknown): unknown {
  if (!data || typeof data !== "object") return data;
  const { pages, pageParams } = data as { pages?: unknown; pageParams?: unknown };
  if (!Array.isArray(pages) || !Array.isArray(pageParams)) return data;
  return { pages: pages.slice(0, 1), pageParams: pageParams.slice(0, 1) };
}

/** A kept chat's cards at most (`cardQueries`, each with its state): a block's page can be large. */
const SNAPSHOT_CARDS = 40;

/**
 * What the kept chats' cards show (a live block, a vote, a question card: `["org", orgId, "artifacts", "one", …]`,
 * `polls`, `choices`, `blocks`), so a chat opened from the snapshot draws them whole too, never a file's tile that
 * turns into the card when the server answers.
 */
function indexCardQueries(loaded: Query[]): Map<string, Query[]> {
  const index = new Map<string, Query[]>();
  for (const q of loaded) {
    const [org, orgId, list, a, b] = q.queryKey;
    if (org !== "org") continue;
    let id: string | null = null;
    if (list === "artifacts" && a === "one" && typeof b === "string" && isCardKind((q.state.data as Artifact).kind)) {
      id = b;
    } else if ((list === "polls" || list === "choices" || list === "blocks") && typeof a === "string") {
      id = a;
    }
    if (!id) continue;
    const key = `${orgId}/${id}`;
    let bucket = index.get(key);
    if (!bucket) {
      bucket = [];
      index.set(key, bucket);
    }
    bucket.push(q);
  }
  return index;
}

function cardQueriesFromIndex(index: Map<string, Query[]>, chats: Query[]): Query[] {
  if (index.size === 0) return [];
  const out: Query[] = [];
  const seen = new Set<string>();
  for (const q of chats) {
    if (chatPart(q.queryKey)?.part !== "messages" || !Array.isArray(q.state.data)) continue;
    for (const m of trimMessages(q.state.data as Message[])) {
      for (const ref of artifactRefs(m.meta)) {
        const hits = index.get(`${q.queryKey[1]}/${ref.id}`);
        if (!hits) continue;
        for (const hit of hits) {
          if (seen.has(hit.queryHash)) continue;
          seen.add(hit.queryHash);
          out.push(hit);
          if (out.length >= SNAPSHOT_CARDS * 2) return out;
        }
      }
    }
  }
  return out;
}

function cardQueries(loaded: Query[], chats: Query[]): Query[] {
  return cardQueriesFromIndex(indexCardQueries(loaded), chats);
}

/** The queries worth keeping: the allow-list, loaded, and only the chats most recently updated, with their cards. */
export function pickSnapshotQueries(queries: Query[], chats = SNAPSHOT_CHATS): Query[] {
  const loaded = queries.filter((q) => q.state.status === "success" && q.state.data != null);
  const recent = loaded
    .filter((q) => chatPart(q.queryKey)?.part === "messages")
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
    .slice(0, chats)
    .map((q) => chatPart(q.queryKey)?.chat);
  const kept = new Set(recent);
  const picked = [
    ...shellOf(loaded),
    ...loaded.filter((q) => {
      const c = chatPart(q.queryKey);
      return c !== null && kept.has(c.chat);
    }),
  ];
  return [...picked, ...cardQueries(loaded, picked)];
}

/** A conversation's newest messages, without the ones still sending or that failed (they live in memory only). */
export const trimMessages = (list: Message[], max = SNAPSHOT_MESSAGES): Message[] =>
  list.filter((m) => !m.local).slice(-max);

/** A query as written in the snapshot: the dehydrated query, its messages and paged lists cut to what a launch shows. */
function trimmed(q: DehydratedState["queries"][number]): DehydratedState["queries"][number] {
  if (chatPart(q.queryKey)?.part === "messages" && Array.isArray(q.state.data))
    return { ...q, state: { ...q.state, data: trimMessages(q.state.data as Message[]) } };
  if (isThreadList(q.queryKey)) return { ...q, state: { ...q.state, data: firstPage(q.state.data) } };
  return q;
}

export function createSnapshot(qc: QueryClient, storage: SnapshotStorage, options: SnapshotOptions = {}) {
  const saveAfterMs = options.saveAfterMs ?? SAVE_DELAY_MS;
  const keepAges = options.revalidate === "stale";
  const maxChats = options.maxChats ?? SNAPSHOT_CHATS;
  let owner: string | null = null;
  /** A save waiting for its time, then for a quiet moment (`whenIdle`). */
  let timer: ReturnType<typeof setTimeout> | null = null;
  let idle: (() => void) | null = null;
  /** Counts the wipes: a write that was on its way while one ran is taken back. */
  let wipes = 0;
  /**
   * Whether something kept changed since the last save, as `start` follows the cache: a flush with nothing new writes
   * nothing. Not followed (no `start`), a flush always writes.
   */
  let dirty = true;
  let following = false;
  /**
   * Each kept query as last written, by hash, with the state it was written from: a save turns into text only the
   * queries that changed since (a query's state is a new object at every change), the rest is the text it had.
   */
  let written = new Map<string, { state: unknown; json: string }>();
  /** Restored with their own ages (`revalidate: "stale"`) and not fetched since: what `revalidateRestored` reads. */
  let restored = new Set<string>();
  /** Whether `revalidateRestored` has already run for this session (late tier-2 hydrations revalidate on mount). */
  let revalidated = false;
  /** Most-recently-used chat keys (`<orgId>/<channelId>`) currently persisted in tier-2 `storage.chats`. */
  let chatIndex: string[] = [];
  /** Chats already hydrated (or checked and absent) in this session so repeated calls are O(1) no-ops. */
  let hydratedChats = new Set<string>();
  /** Last serialized query-hash signature per tier-2 chat so unchanged chats are never re-written to storage. */
  let writtenChatKeys = new Map<string, string>();
  /** Last written shell query-hash signature + index so a chat-only change doesn't rewrite the shell unnecessarily. */
  let writtenShellKey = "";

  const currentOwner = () => qc.getQueryData<Me | null>(["me"])?.user.id ?? null;

  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    idle?.();
    idle = null;
  };

  /**
   * Dehydrate once per save. Each dehydrate walks the entire query cache, even with a filter. A card
   * shared by two chats is encoded only once, but a change to it must still mark both chats dirty.
   */
  const serializeQueries = (groups: Query[][]) => {
    const nextWritten = new Map<string, { state: unknown; json: string }>();
    const changed = new Map<string, unknown>();
    for (const queries of groups) {
      for (const q of queries) {
        const last = written.get(q.queryHash);
        if (last && last.state === q.state) nextWritten.set(q.queryHash, last);
        else changed.set(q.queryHash, q.state);
      }
    }
    if (changed.size > 0) {
      const state = dehydrate(qc, {
        shouldDehydrateQuery: (q) => changed.has(q.queryHash),
        // A request that waits for the network holds what it carries (a typed key, a header's value): never written.
        shouldDehydrateMutation: () => false,
      });
      for (const q of state.queries) {
        const json = JSON.stringify(trimmed(q));
        nextWritten.set(q.queryHash, { state: changed.get(q.queryHash), json });
      }
    }
    written = nextWritten;
    return {
      dirty: (queries: Query[]) => queries.some((q) => changed.has(q.queryHash)),
      parts: (queries: Query[]) => queries.map((q) => nextWritten.get(q.queryHash)?.json).join(","),
    };
  };

  /** The monolithic snapshot as one string (used when `storage.chats` is not provided). */
  const serialize = (who: string): string => {
    const picked = pickSnapshotQueries(qc.getQueryCache().getAll(), maxChats);
    const { parts } = serializeQueries([picked]);
    return `{"v":${SNAPSHOT_VERSION},"savedAt":${Date.now()},"owner":${JSON.stringify(who)},"state":{"mutations":[],"queries":[${parts(picked)}]}}`;
  };

  const removeAllTier2 = async (chats: readonly string[]) => {
    const store = storage.chats;
    if (!store || chats.length === 0) return;
    await Promise.all(chats.map((c) => store.remove(c).catch(() => {})));
  };

  const saveTiered = async (who: string) => {
    const chatStore = storage.chats;
    if (!chatStore) return;
    const loaded = qc
      .getQueryCache()
      .getAll()
      .filter((q) => q.state.status === "success" && q.state.data != null);
    const shellQueries = shellOf(loaded);
    const activeChats = loaded
      .filter((q) => chatPart(q.queryKey)?.part === "messages")
      .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
      .slice(0, maxChats)
      .map((q) => chatPart(q.queryKey)?.chat)
      .filter((c): c is string => Boolean(c));
    const activeSet = new Set(activeChats);
    // Preserve un-hydrated on-disk chats behind active ones so launching without opening a chat never drops it.
    const merged = [...activeChats, ...chatIndex.filter((c) => !activeSet.has(c))];
    const keptChats = merged.slice(0, maxChats);
    const evicted = merged.slice(maxChats);
    const byChat = new Map<string, Query[]>();
    for (const q of loaded) {
      const part = chatPart(q.queryKey);
      if (!part || !activeSet.has(part.chat)) continue;
      let list = byChat.get(part.chat);
      if (!list) {
        list = [];
        byChat.set(part.chat, list);
      }
      list.push(q);
    }

    const cardIndex = indexCardQueries(loaded);
    for (const group of byChat.values()) group.push(...cardQueriesFromIndex(cardIndex, group));
    const { parts, dirty: changed } = serializeQueries([shellQueries, ...byChat.values()]);
    const now = Date.now();
    const at = wipes;
    const writes: Promise<void>[] = [];

    for (const chat of activeChats) {
      const group = byChat.get(chat);
      if (!group || group.length === 0) continue;
      const signature = group.map((q) => q.queryHash).join("\0");
      if (changed(group) || writtenChatKeys.get(chat) !== signature) {
        const text = `{"v":${SNAPSHOT_VERSION},"savedAt":${now},"owner":${JSON.stringify(who)},"state":{"mutations":[],"queries":[${parts(group)}]}}`;
        writes.push(chatStore.write(chat, text).catch(() => {}));
        writtenChatKeys.set(chat, signature);
      }
    }

    const shellSig = `${who}\0${keptChats.join(",")}\0${shellQueries.map((q) => q.queryHash).join("\0")}`;
    if (changed(shellQueries) || writtenShellKey !== shellSig) {
      const shellText = `{"v":${SNAPSHOT_VERSION},"savedAt":${now},"owner":${JSON.stringify(who)},"chats":${JSON.stringify(keptChats)},"state":{"mutations":[],"queries":[${parts(shellQueries)}]}}`;
      writes.push(storage.write(shellText).catch(() => {}));
      writtenShellKey = shellSig;
    }

    if (evicted.length > 0) {
      for (const c of evicted) writtenChatKeys.delete(c);
      writes.push(removeAllTier2(evicted));
    }

    chatIndex = keptChats;
    await Promise.all(writes);
    if (wipes !== at) {
      await storage.remove().catch(() => {});
      await removeAllTier2(keptChats);
    }
  };

  const save = async () => {
    dirty = false;
    const me = qc.getQueryData<Me | null>(["me"]);
    if (!me) return;
    // Waiting for its deletion: the server alone says so at every opening, never a copy from disk whose session may
    // have ended since.
    if (me.user.deletion) return wipe();
    const who = me.user.id;
    owner = who;
    if (storage.chats) return saveTiered(who);
    const text = serialize(who);
    const at = wipes;
    await storage.write(text).catch(() => {});
    // Signed out while it was being written: nothing of that person stays.
    if (wipes !== at) await storage.remove().catch(() => {});
  };

  /** Time for the save that waited: it runs at the thread's next quiet moment. */
  const due = () => {
    timer = null;
    idle = whenIdle(() => {
      idle = null;
      void save();
    });
  };

  const wipe = async () => {
    const prevChats = chatIndex;
    owner = null;
    wipes += 1;
    written = new Map();
    writtenChatKeys = new Map();
    writtenShellKey = "";
    restored = new Set();
    revalidated = false;
    chatIndex = [];
    hydratedChats = new Set();
    cancel();
    await Promise.all([storage.remove().catch(() => {}), removeAllTier2(prevChats)]);
  };

  /** Hydrates a state slice into `qc` with the configured revalidation semantics. */
  const hydrateState = (state: DehydratedState, invalidateImmediately: boolean) => {
    for (const q of state.queries)
      if (chatPart(q.queryKey)?.part === "messages" && Array.isArray(q.state.data)) markSaved(q.state.data);
    if (!invalidateImmediately) {
      // Each query keeps when it was fetched: its `staleTime` decides as it mounts, and `revalidateRestored` reads the
      // rest once the app is in view.
      hydrate(qc, state);
      for (const q of state.queries) restored.add(q.queryHash);
      return;
    }
    // Show what was saved right away, then revalidate every restored query against the server on mount regardless of
    // its `staleTime` (a change saved right before a reload, or elsewhere, must never sit behind a fresh snapshot).
    hydrate(qc, {
      ...state,
      queries: state.queries.map((q) => ({ ...q, state: { ...q.state, isInvalidated: true } })),
    });
  };

  /** Puts a saved snapshot in the cache, synchronously. */
  const put = (snapshot: SavedSnapshot) => {
    owner = snapshot.owner;
    chatIndex = Array.isArray(snapshot.chats) ? [...snapshot.chats] : [];
    hydrateState(snapshot.state, !keepAges);
  };

  return {
    /** Puts the saved snapshot in the cache; false when there was none (or it was too old, or another version). */
    async restore(): Promise<boolean> {
      const at = wipes;
      const raw = await storage.read().catch(() => null);
      if (at !== wipes) return false;
      const snapshot = readSnapshot(raw);
      if (!snapshot) {
        if (raw) await wipe();
        return false;
      }
      put(snapshot);
      return true;
    },

    /**
     * Puts a snapshot already read (`readSnapshot`) in the cache at once, before the app's first frame: with a storage
     * that answers synchronously (`readNow`), the screens draw from it as they mount.
     */
    restoreSaved(snapshot: SavedSnapshot): void {
      put(snapshot);
    },

    /**
     * Returns true for an immediate hit. Start a single cold read for an indexed chat on a miss.
     * The user can leave, change accounts or get a fresh answer from the server before that read lands.
     */
    hydrateChat(orgId: string, channelId: string): boolean {
      const chatStore = storage.chats;
      if (!chatStore || !owner) return false;
      const chat = `${orgId}/${channelId}`;
      if (hydratedChats.has(chat)) return false;
      hydratedChats.add(chat);
      const key = ["org", orgId, "channel", channelId, "messages"];
      if (qc.getQueryData(key) !== undefined) return false;
      const who = owner;
      const restoreChat = (raw: string | null) => {
        const saved = readChatSnapshot(raw, who);
        if (!saved) {
          if (raw) void chatStore.remove(chat).catch(() => {});
          return false;
        }
        hydrateState(saved.state, !keepAges || revalidated);
        return true;
      };
      const warm = chatStore.readNow(chat);
      if (warm !== null) return restoreChat(warm);
      if (chatStore.read && chatIndex.includes(chat)) {
        const at = wipes;
        void chatStore
          .read(chat)
          .then((raw) => {
            if (at !== wipes || owner !== who || currentOwner() !== who || !chatIndex.includes(chat)) return;
            if (qc.getQueryData(key) === undefined) restoreChat(raw);
          })
          .catch(() => {});
      }
      return false;
    },

    /** Chat keys (`<orgId>/<channelId>`) known to be persisted in tier-2 storage, most recent first. */
    storedChats(): string[] {
      return [...chatIndex];
    },

    /**
     * Reads again what came from the snapshot and wasn't fetched since (`revalidate: "stale"`): what is on screen now,
     * the rest as it mounts. For once the app is in view: the launch drew from the snapshot without waiting on it.
     */
    revalidateRestored(): Promise<void> {
      revalidated = true;
      const hashes = restored;
      restored = new Set();
      if (hashes.size === 0) return Promise.resolve();
      return qc.invalidateQueries({ predicate: (q) => hashes.has(q.queryHash) }, { cancelRefetch: false });
    },

    /**
     * Saves after changes (`saveAfterMs` after the first one, at a quiet moment) and drops the snapshot with its owner.
     * Returns the stop.
     */
    start(): () => void {
      following = true;
      const off = qc.getQueryCache().subscribe((event) => {
        const q = event.query;
        if (q.queryHash === ME_HASH) {
          if (event.type === "removed") return void wipe();
          const who = currentOwner();
          if (event.type === "updated" && q.state.status === "success" && owner !== null && who !== owner) {
            // Signed out, or someone else on this device: nothing of the previous person stays.
            void wipe();
            if (who) void qc.resetQueries({ queryKey: ["org"] });
          }
        }
        if (event.type === "removed") {
          restored.delete(q.queryHash);
          // A page nobody opened leaves the memory in a while: its copy here is what the next tap shows.
          const page = chatPart(q.queryKey);
          if (page?.part === "messages") hydratedChats.delete(page.chat);
        }
        // Only new data is worth a save: a request starting, failing or marked stale changes nothing kept.
        if (event.type !== "updated" || (event.action.type !== "success" && event.action.type !== "setState")) return;
        // Fetched from the server (not written into the cache by the app): no longer the snapshot's.
        if (event.action.type === "success" && !event.action.manual) restored.delete(q.queryHash);
        if (!isKept(q.queryKey) && !chatPart(q.queryKey) && !boardPart(q.queryKey)) return;
        dirty = true;
        if (!timer && !idle) timer = setTimeout(due, saveAfterMs);
      });
      return () => {
        following = false;
        off();
      };
    },

    /**
     * Saves now (the page is being hidden or the app goes to the background), if anything kept changed since the last
     * save: a stay away right after a save (the notification shade, a quick look at another app) has nothing new to
     * write, and what is written turns into text only the queries that changed.
     */
    flush: () => {
      cancel();
      return dirty || !following ? save() : Promise.resolve();
    },

    wipe,
  };
}

export type SnapshotController = ReturnType<typeof createSnapshot>;
