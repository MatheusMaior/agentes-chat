import { keys, useApi, useMe } from "@agenteschat/client";
import { hashKey, useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { usePlace } from "@/lib/server";
import { useOrgGate } from "@/providers/org";
import { useSession } from "@/providers/session";
import { useConnection, useDirectory } from "../shared/hooks";
import { cardLook } from "./appearance";
import { homeCard } from "./card";
import { type Change, type Choice, type HomeStore, inScope, onWidgetError, type WidgetScope } from "./logic";
import { homeWidgets } from "./store";
import { scheduleHomeWidgets } from "./task";

/** A cached workspace can arrive before its session. Never use another person's cache to fill these widgets. */
export function useWidgetScope(): WidgetScope | null {
  const place = usePlace();
  const session = useSession();
  const { state } = useOrgGate();
  const user = useMe().data?.user;
  const userId = user?.id === session.user?.id && !user?.deletion ? user?.id : null;
  const orgId = state?.org?.standing?.state === "suspended" ? null : state?.orgId;
  return useMemo(() => (userId && orgId ? { place, userId, orgId } : null), [place, userId, orgId]);
}

/** Mounted through sign-out and account changes. No dashboard queries unless the person has opted in. */
export function HomeWidgetWork() {
  return homeWidgets ? <ActiveWidgets store={homeWidgets} /> : null;
}

function ActiveWidgets({ store }: { store: HomeStore }) {
  const place = usePlace();
  const session = useSession();
  const gate = useOrgGate();
  const scope = useWidgetScope();
  const choices = useSyncExternalStore(store.subscribe, store.choices);
  const selected = useMemo(() => choices.filter((c) => inScope(c, scope)), [choices, scope]);
  useLayoutEffect(() => {
    if (session.pending) return;
    if (!session.signedIn) store.signOut(place);
    else if (!gate.loading) store.activate(scope);
  }, [store, place, scope, gate.loading, session.pending, session.signedIn]);
  const enabled = selected.length > 0;
  useEffect(() => {
    if (!session.pending && !gate.loading) scheduleHomeWidgets(enabled);
  }, [enabled, gate.loading, session.pending]);
  return scope && enabled ? <Follow store={store} scope={scope} selected={selected} /> : null;
}

/**
 * Share each widget's query with its screen. dashboard.widget events already invalidate that key. Re-read on
 * return even with the board closed, and after a board's audience changes. Never call the paid refresh action.
 */
function Follow({ store, scope, selected }: { store: HomeStore; scope: WidgetScope; selected: Choice[] }) {
  const api = useApi();
  const qc = useQueryClient();
  const connection = useConnection();
  const dir = useDirectory();
  const { t, i18n } = useTranslation();
  const { orgId } = scope;
  const changes = useQueries({
    queries: selected.map(({ widgetId }) => ({
      queryKey: keys.widget(orgId, widgetId),
      queryFn: () => api.dashboards.widget(orgId, widgetId),
      refetchOnWindowFocus: "always" as const,
      refetchOnMount: "always" as const,
      retry: false,
    })),
    combine: (results): Change[] => {
      const changes: Change[] = [];
      for (const [i, choice] of selected.entries()) {
        const result = results[i];
        const { key } = choice;
        if (result?.isError) {
          const action = onWidgetError(result.error);
          if (action !== "keep") changes.push({ key, action });
        } else if (result?.isFetchedAfterMount && result.data?.id === choice.widgetId) {
          const w = result.data;
          if (w.draft) {
            changes.push({ key, action: "forget" });
            continue;
          }
          const look = cardLook(dir, w.agentId);
          changes.push({ key, dashboardId: w.dashboardId, card: homeCard(key, w, look, i18n.language, (k) => t(k)) });
        }
      }
      return changes;
    },
  });

  useEffect(() => {
    if (changes.length) store.update(scope, changes);
  }, [store, scope, changes]);

  useEffect(() => {
    // Removing a widget (here or by live event) drops its query instead of refetching it.
    const cache = qc.getQueryCache();
    const byQuery = new Map(selected.map((c) => [hashKey(keys.widget(orgId, c.widgetId)), c]));
    const stop = cache.subscribe((event) => {
      if (event.type !== "removed") return;
      const gone = byQuery.get(event.query.queryHash);
      if (gone) store.update(scope, [{ key: gone.key, action: "forget" }]);
    });
    const off = connection?.onUserEvent((event) => {
      if (event.type !== "dashboard.changed" || !("dashboardId" in event)) return;
      for (const choice of selected) {
        if (choice.dashboardId === event.dashboardId)
          void qc.invalidateQueries({ queryKey: keys.widget(orgId, choice.widgetId) });
      }
    });
    return () => {
      stop();
      off?.();
    };
  }, [store, connection, orgId, qc, scope, selected]);

  return null;
}
