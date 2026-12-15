import { Outlet, useRouterState } from "@tanstack/react-router";
import { Activity, memo, Suspense, useDeferredValue, useState } from "react";
import { inDesktopApp } from "@/lib/desktop";
import { preloadable } from "@/lib/lazy-dialog";

/** Number of recently visited conversations kept warm inside React `<Activity mode="hidden">` panes. */
const POOL_MAX = 6;

const LazyChannelPage = preloadable(() => import("@/pages/ChannelPage").then((m) => m.ChannelPage));
const LazyDmPage = preloadable(() => import("@/pages/DmPage").then((m) => m.DmPage));

/** The workspace prepares both pages in its first quiet batch. Sidebar intent can load either one sooner. */
export const conversationChunks = [LazyChannelPage.load, LazyDmPage.load] as const;

/** Preload on sidebar intent. A failed speculative fetch can be tried again on the next visit. */
export function preloadConversationChunk(kind: "channel" | "dm") {
  const page = kind === "channel" ? LazyChannelPage : LazyDmPage;
  void page.load().catch(() => undefined);
}

function ConversationLoadingShell() {
  return (
    <main className="shell__main shell__main--chat" aria-busy="true">
      <header className="channel__header" />
    </main>
  );
}

type PoolEntry =
  | { key: string; kind: "channel"; id: string }
  | { key: string; kind: "dm-agent"; id: string }
  | { key: string; kind: "dm-person"; id: string };

// A pool entry keeps its identity until eviction. Switching Activity mode alone needs no new target
// object or render of the other conversations in the pool.
const Conversation = memo(function Conversation({ item }: { item: PoolEntry }) {
  return (
    <Suspense fallback={<ConversationLoadingShell />}>
      {item.kind === "channel" ? (
        <LazyChannelPage channelId={item.id} />
      ) : (
        <LazyDmPage target={item.kind === "dm-agent" ? { agentId: item.id } : { userId: item.id }} />
      )}
    </Suspense>
  );
});

interface RouteMatch {
  entry: PoolEntry | null;
  evictKey: string | null;
}

function selectConversationKey(
  orgId: string,
  leaf: { routeId?: string; params?: unknown; search?: unknown } | undefined,
): string {
  if (!leaf) return "";
  const params = (leaf.params ?? {}) as Record<string, unknown>;
  if (params.orgId !== orgId) return "";
  const search = (leaf.search ?? {}) as Record<string, unknown>;
  const hasJump =
    (typeof search.m === "string" && search.m.length > 0) ||
    (typeof search.adjust === "string" && search.adjust.length > 0);
  const prefix = hasJump ? "evict:" : "";

  if (leaf.routeId === "/org/$orgId/c/$channelId" && typeof params.channelId === "string" && params.channelId) {
    return `${prefix}c:${params.channelId}`;
  }
  if (leaf.routeId === "/org/$orgId/dm/agent/$agentId" && typeof params.agentId === "string" && params.agentId) {
    return `${prefix}dm-agent:${params.agentId}`;
  }
  if (leaf.routeId === "/org/$orgId/dm/person/$userId" && typeof params.userId === "string" && params.userId) {
    return `${prefix}dm-person:${params.userId}`;
  }
  return "";
}

function parseConversationKey(routeKey: string): RouteMatch {
  if (!routeKey) return { entry: null, evictKey: null };
  if (routeKey.startsWith("evict:")) return { entry: null, evictKey: routeKey.slice("evict:".length) };
  if (routeKey.startsWith("c:")) {
    return { entry: { key: routeKey, kind: "channel", id: routeKey.slice("c:".length) }, evictKey: null };
  }
  if (routeKey.startsWith("dm-agent:")) {
    return { entry: { key: routeKey, kind: "dm-agent", id: routeKey.slice("dm-agent:".length) }, evictKey: null };
  }
  if (routeKey.startsWith("dm-person:")) {
    return { entry: { key: routeKey, kind: "dm-person", id: routeKey.slice("dm-person:".length) }, evictKey: null };
  }
  return { entry: null, evictKey: null };
}

/** Keep recent conversations mounted, with their effects paused and the DOM hidden when inactive. */
export function ConversationOutlet({ orgId }: { orgId: string }) {
  // A saved desktop session can have both its module and history ready on the very first render.
  // Let the workspace commit while React prepares that first conversation. This value stays true
  // for the life of the workspace, so switching chats never waits on a deferred route or a timer.
  const showConversation = useDeferredValue(true, !inDesktopApp());
  // Follow the exact committed leaf match in `s.matches` (the exact array `<Outlet />` renders), returning a
  // primitive string so `useRouterState`'s referential equality never triggers extra renders or store loops.
  const routeKey = useRouterState({
    select: (s) => selectConversationKey(orgId, s.matches[s.matches.length - 1]),
  });
  const { entry: active, evictKey } = parseConversationKey(routeKey);

  const [poolState, setPoolState] = useState<{ orgId: string; entries: PoolEntry[]; order: string[] }>({
    orgId,
    entries: [],
    order: [],
  });

  // Synchronize pool during render so the active conversation renders on the very first commit frame.
  let entries = poolState.orgId === orgId ? poolState.entries : [];
  let order = poolState.orgId === orgId ? poolState.order : [];
  let changed = poolState.orgId !== orgId;

  if (evictKey && entries.some((e) => e.key === evictKey)) {
    entries = entries.filter((e) => e.key !== evictKey);
    order = order.filter((k) => k !== evictKey);
    changed = true;
  }

  if (active) {
    const exists = entries.some((e) => e.key === active.key);
    const alreadyNewest = order[order.length - 1] === active.key;
    if (!exists || !alreadyNewest) {
      const nextOrder = [...order.filter((k) => k !== active.key), active.key];
      let nextEntries = exists ? entries : [...entries, active];
      // Preserve DOM order of kept entries (never reorder siblings in JSX, which resets WebKit scrollTop)
      // and evict only the least recently used entry when exceeding `POOL_MAX`.
      while (nextOrder.length > POOL_MAX) {
        const oldest = nextOrder.shift();
        if (oldest) nextEntries = nextEntries.filter((e) => e.key !== oldest);
      }
      entries = nextEntries;
      order = nextOrder;
      changed = true;
    }
  }

  if (changed) {
    setPoolState({ orgId, entries, order });
  }

  if (active && !showConversation) return <ConversationLoadingShell />;

  // Recency controls eviction only. Moving even a hidden sibling can reset WebKit scroll positions
  // and makes the browser detach and reinsert entire message lists on the way to the active one.
  return (
    <>
      {active === null && <Outlet />}
      {entries.map((item) => (
        <Activity key={`${orgId}:${item.key}`} mode={active?.key === item.key ? "visible" : "hidden"}>
          <Conversation item={item} />
        </Activity>
      ))}
    </>
  );
}
