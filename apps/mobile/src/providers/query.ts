import { catchUpWorkspace, notifyOncePerFrame } from "@agenteschat/client";
import { askNow } from "@agenteschat/client/lib/ask-now";
import { busyRetryDelay, retryBusy, serverBusy } from "@agenteschat/client/lib/busy-retry";
import { LiveQueryClient } from "@agenteschat/client/lib/live-query-client";
import { focusManager, notifyManager, onlineManager, type QueryClient } from "@tanstack/react-query";
import * as Network from "expo-network";
import { followAppActive, INACTIVE_GRACE_MS } from "@/lib/useAppActive";

/**
 * One query client for the app; what failed is read again when the phone is back on a network
 * (`bindOnlineToNetwork`). As on the web, coming back to the app reads nothing by itself: the workspace's socket
 * started again catches up (`catchUpQueries`), and only the queries that ask for it (`refetchOnWindowFocus`) read on
 * their own. Requests still go out with no network ("always"), as they did before the phone's network was known: a
 * screen says it couldn't load, a change says it failed, rather than waiting unseen.
 */
export function createQueryClient() {
  // What the cache tells the screens goes out once per frame: a burst of live events (an agent's steps, a list read
  // back) redraws each screen once, not once per event.
  notifyManager.setScheduler(notifyOncePerFrame());
  bindOnlineToNetwork();
  return new LiveQueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: retryBusy((count) => count < 1),
        retryDelay: busyRetryDelay,
        refetchOnWindowFocus: false,
        // TanStack leaves it off where requests go out with no network. Only what failed: every screen under the one
        // on top stays mounted, and what merely went stale is the socket's catch-up's (`catchUpQueries`).
        refetchOnReconnect: (query) => query.state.status === "error",
        networkMode: "always",
      },
      mutations: { retry: 0, networkMode: "always" },
    },
  });
}

/**
 * What the socket's catch-up reads again (`RealtimeConnection.onCatchUp`), `catchUpWorkspace`: every screen this
 * phone keeps under the one on top, and every tab it opened, stays mounted, so reading all that is mounted again was
 * 20 to 40 requests at each return. Now everything is marked, read when it is shown next; what every screen shares
 * comes in one read, and the open conversations, `me` and the inbox now. A read already on its way, a query's own
 * on the app's return, is joined rather than asked for again, unless all it does is wait for its next try (`askAgain`).
 */
export function catchUpQueries(queryClient: QueryClient, full: boolean) {
  askAgain(queryClient);
  return catchUpWorkspace(queryClient, full);
}

/**
 * Asks now for every read whose last try failed: its next one may be half a minute away (`busyRetryDelay`), and what
 * kept the server from answering is over. Not one the server itself told when to come back.
 */
function askAgain(queryClient: QueryClient) {
  const waiting = queryClient.getQueryCache().findAll({
    fetchStatus: "fetching",
    predicate: ({ state }) => state.fetchFailureCount > 0 && !serverBusy(state.fetchFailureReason),
  });
  void askNow(queryClient, ...waiting.map((query) => query.queryKey));
}

/**
 * Back on a network, what waits for its next try is asked now (`askAgain`); what had given up is TanStack's own to read
 * again (`refetchOnReconnect`). Returns the unsubscribe.
 */
export function askOnNetwork(queryClient: QueryClient): () => void {
  return onlineManager.subscribe((online) => {
    if (online) askAgain(queryClient);
  });
}

/**
 * React Query's "window focus" is the app in front: polls pause in the background, not for a glance away
 * (`INACTIVE_GRACE_MS`). Returns the unsubscribe.
 */
export function bindFocusToAppState(): () => void {
  return followAppActive((active) => focusManager.setFocused(active), INACTIVE_GRACE_MS);
}

/**
 * React Query's "online" is the phone being on a network, so what failed while it had none is read again as soon as it
 * has one. Any network counts (a team's server on the office Wi-Fi answers with no internet), and a state the system
 * can't tell counts as online. The manager keeps this and sets it up again whenever a client starts listening.
 */
export function bindOnlineToNetwork() {
  onlineManager.setEventListener((setOnline) => {
    const sub = Network.addNetworkStateListener((state) => setOnline(state.isConnected !== false));
    // The listener hears changes only: where the phone stands now, once.
    void Network.getNetworkStateAsync().then(
      (state) => setOnline(state.isConnected !== false),
      () => undefined,
    );
    return () => sub.remove();
  });
}
