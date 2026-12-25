import {
  type ApiClient,
  agentDetailQuery,
  agentGroupsQuery,
  agentsQuery,
  type Channel,
  channelMembersQuery,
  channelsQuery,
  channelThreadsQuery,
  consultationsQuery,
  type DirectMessage,
  dmsQuery,
  followUpsQuery,
  formerAgentsQuery,
  keys,
  membersQuery,
  messagesQuery,
  pinsQuery,
  readBoot,
  rolesQuery,
  routinesQuery,
  sidebarItemsQuery,
  type ThreadInfo,
  unlessBooting,
  usageQuery,
} from "@agenteschat/client";
import { opensInConversation } from "@agenteschat/client/lib/threads";
import type {
  FetchQueryOptions,
  QueryClient,
  QueryFunction,
  QueryFunctionContext,
  QueryKey,
} from "@tanstack/react-query";
import { preloadConversationChunk } from "@/components/ConversationPool";
import { hydrateSavedChat } from "@/lib/snapshot-store";

/** Filter passed to `useArtifacts` for a conversation's recent-files sidebar section (skips expensive Drive counts). */
export const recentFilesFilters = (channelId: string) => ({ channelId, limit: 5, counts: false as const });

/**
 * Route loaders' reads: they run on a link's hover (`defaultPreload: "intent"`), pointerdown, and on the navigation
 * itself, are never awaited (the page shows at once and fills in), and ask only for what isn't fresh in the cache
 * already.
 */

/**
 * What the workspace's shell draws from before anything in it shows (the sidebar's lists, and the people and agents
 * every row names), asked for in one boot request (ADR 0268) alongside the few lists outside boot.
 */
export function prefetchShell(qc: QueryClient, api: ApiClient, orgId: string) {
  if (api.orgs.boot) {
    void readBoot(qc, api, orgId);
  } else {
    void qc.prefetchQuery(channelsQuery(api, orgId));
    void qc.prefetchQuery(dmsQuery(api, orgId));
    void qc.prefetchQuery(membersQuery(api, orgId));
    void qc.prefetchQuery(agentsQuery(api, orgId));
    void qc.prefetchQuery(formerAgentsQuery(api, orgId));
    void qc.prefetchQuery(rolesQuery(api, orgId));
  }
  // After the page's own loader, which the router starts right after this one: its messages are asked for first.
  queueMicrotask(() => {
    // A channel in a sector (ADR 0240) would show under Canais until the sectors are in.
    void qc.prefetchQuery(agentGroupsQuery(api, orgId));
    void qc.prefetchQuery(sidebarItemsQuery(api, orgId));
    // The approvals level in them decides whether a line promises that sensitive actions ask (`asksLine`): known before
    // such a screen opens, it never shows a promise it then takes back.
    void qc.prefetchQuery({ queryKey: keys.settings(orgId), queryFn: () => api.orgs.settings(orgId) });
  });
}

/**
 * What a conversation opens with. Its messages are what a person waits for: they are asked for first, and what shows
 * beside them (threads, consultations, returns, pins, files) once they answer, so no slower list stands before them on
 * the server. A screen that mounts meanwhile joins these reads. With a copy kept, which shows at once, nothing waits.
 * Returns how another read waits the same way.
 */
export function prefetchConversation(qc: QueryClient, api: ApiClient, orgId: string, channelId: string) {
  hydrateSavedChat(orgId, channelId);
  const kept = qc.getQueryData(keys.messages(orgId, channelId)) !== undefined;
  const messages = qc.prefetchQuery(messagesQuery(api, orgId, channelId));
  const shown = kept ? undefined : messages;
  const beside = <T, K extends QueryKey>(options: FetchQueryOptions<T, Error, T, K>) => {
    const read = options.queryFn as QueryFunction<T, K>;
    void qc.prefetchQuery({
      ...options,
      queryFn: async (context: QueryFunctionContext<K>) => {
        await shown;
        return read(context);
      },
    });
  };
  void qc.prefetchQuery(channelMembersQuery(api, orgId, channelId));
  beside(channelThreadsQuery(api, orgId, channelId, "all"));
  beside(channelThreadsQuery(api, orgId, channelId, "archived"));
  beside(consultationsQuery(api, orgId, channelId));
  beside(followUpsQuery(api, orgId, channelId));
  if (api.pins) beside(pinsQuery(api, orgId, channelId));
  const filesFilter = recentFilesFilters(channelId);
  void qc.prefetchInfiniteQuery({
    queryKey: keys.artifactList(orgId, filesFilter),
    queryFn: async ({ pageParam }) => {
      await shown;
      return api.artifacts.page(orgId, filesFilter, pageParam || undefined);
    },
    initialPageParam: "",
  });
  return beside;
}

/**
 * A channel's reads, only for a channel I'm in (the server refuses the rest until I join). With the channel list
 * cached (the sidebar's) that is known at once; without it (a cold open of a channel's address) the messages are asked
 * for and the list right after them, rather than one waiting for the other: a refused read of a channel I'm not in is
 * harmless (its page doesn't read the messages until I join).
 */
export function prefetchChannel(qc: QueryClient, api: ApiClient, orgId: string, channelId: string) {
  preloadConversationChunk("channel");
  const channels = qc.getQueryData<Channel[]>(keys.channels(orgId));
  if (!channels || channels.some((c) => c.id === channelId && c.isMember))
    prefetchConversation(qc, api, orgId, channelId);
  if (unlessBooting({ queryKey: keys.channels(orgId) })) void qc.prefetchQuery(channelsQuery(api, orgId));
}

/** The DM page's own query (`DmPage`): which conversation a DM with this agent or person is. */
export const dmKey = (orgId: string, kind: "agent" | "person", id: string) => ["org", orgId, "dm", kind, id] as const;

/**
 * A DM already in my list needs no `POST /dms` (which opens one) to know its conversation: the page's query gets it
 * from the list, and its messages (plus an agent DM's right sidebar reads) are read now. A DM not in the list is
 * opened by its page, as before; a hover never opens one.
 */
export function prefetchDm(qc: QueryClient, api: ApiClient, orgId: string, kind: "agent" | "person", id: string) {
  preloadConversationChunk("dm");
  const known = qc
    .getQueryData<DirectMessage[]>(keys.dms(orgId))
    ?.find((d) => d.with.type === kind && d.with.id === id);
  let beside: ReturnType<typeof prefetchConversation> = (options) => void qc.prefetchQuery(options);
  if (known) {
    const key = dmKey(orgId, kind, id);
    if (qc.getQueryData(key) === undefined) qc.setQueryData(key, { channelId: known.channelId });
    beside = prefetchConversation(qc, api, orgId, known.channelId);
  } else void qc.prefetchQuery(dmsQuery(api, orgId));
  if (kind !== "agent") return;
  beside(agentDetailQuery(api, orgId, id));
  beside(routinesQuery(api, orgId));
  beside(usageQuery(api, orgId));
  if (api.desktop?.status)
    beside({
      queryKey: keys.agentDesktop(orgId, id),
      queryFn: () => api.desktop.status(orgId, id, undefined, true),
      retry: false,
    });
}

/**
 * The thread a link names, when it opens in its conversation (`opensInConversation`) and that conversation is in my
 * lists (an archived channel's isn't: its page would say it isn't there): read once unless held already (awaited:
 * where it lives decides the page). Null: its own page, which also says when a thread is gone.
 */
export async function threadInConversation(
  qc: QueryClient,
  api: ApiClient,
  orgId: string,
  threadId: string,
): Promise<ThreadInfo | null> {
  const [thread, channels, dms] = await Promise.all([
    qc
      .ensureQueryData({
        queryKey: keys.threadInfo(orgId, threadId),
        queryFn: () => api.threads.get(orgId, threadId),
        staleTime: 15_000,
      })
      .then((found) => {
        // Where it opens is known: its messages needn't wait for the lists.
        if (opensInConversation(found)) prefetchConversation(qc, api, orgId, found.channelId);
        return found;
      })
      .catch(() => null),
    qc.ensureQueryData(channelsQuery(api, orgId)).catch((): Channel[] => []),
    qc.ensureQueryData(dmsQuery(api, orgId)).catch((): DirectMessage[] => []),
  ]);
  if (!thread || !opensInConversation(thread)) return null;
  const listed = channels.some((c) => c.id === thread.channelId) || dms.some((d) => d.channelId === thread.channelId);
  return listed ? thread : null;
}
