import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiClient } from "../api/client";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import { type PluginInstall, type PluginInstallInput, pluginBusy } from "./types";

/*
 * Plugins in the apps (ADR 0280). A key typed into an install goes in its mutation only, forgotten as soon as nothing
 * watches it (`gcTime: 0`), as the Vault's are: no answer ever brings it back.
 */

function pluginsOf(api: ApiClient): NonNullable<ApiClient["plugins"]> {
  if (!api.plugins) throw new Error("This server has no plugins");
  return api.plugins;
}

/** How often an install mid-way is read again: a code to scan changes every few seconds. */
export const PLUGIN_POLL_MS = 1500;

export const usePluginCatalog = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.pluginCatalog(orgId),
    queryFn: () => pluginsOf(api).catalog(orgId),
    staleTime: 10 * 60_000,
    enabled: enabled && Boolean(api.plugins),
  });
};

/** How often a list that follows an install under way is read again (`usePlugins`' `follow`). */
export const PLUGIN_FOLLOW_MS = 5000;

/**
 * The workspace's plugins, every agent's. `follow`: read again while an install it picks is under way, for a screen that
 * shows how one goes without its flow open (the phone hears no `plugins.changed`).
 */
export const usePlugins = (orgId: string, enabled = true, follow?: (p: PluginInstall) => boolean) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.pluginList(orgId),
    queryFn: () => pluginsOf(api).list(orgId),
    staleTime: 30_000,
    enabled: enabled && Boolean(api.plugins),
    refetchInterval: (q) =>
      follow && q.state.data?.some((p) => follow(p) && pluginBusy(p)) ? PLUGIN_FOLLOW_MS : false,
  });
};

/** One install, read again while the server works on it or a person has something to do. */
export const usePlugin = (orgId: string, id: string | null) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.plugin(orgId, id ?? ""),
    queryFn: () => pluginsOf(api).get(orgId, id as string),
    enabled: Boolean(id && api.plugins),
    refetchInterval: (q) => (q.state.data && !pluginBusy(q.state.data) ? false : PLUGIN_POLL_MS),
  });
};

function usePluginsRefresh(orgId: string) {
  const qc = useQueryClient();
  return (install?: PluginInstall) => {
    if (install) qc.setQueryData(keys.plugin(orgId, install.id), install);
    return Promise.all([
      qc.invalidateQueries({ queryKey: keys.pluginList(orgId) }),
      // A plugin adds keys to the Vault, and Telegram's a connection and a routine.
      qc.invalidateQueries({ queryKey: keys.vault(orgId) }),
      qc.invalidateQueries({ queryKey: keys.connections(orgId) }),
    ]);
  };
}

export function useInstallPlugin(orgId: string) {
  const api = useApi();
  const refresh = usePluginsRefresh(orgId);
  return useMutation({
    mutationFn: (input: PluginInstallInput) => pluginsOf(api).install(orgId, input),
    onSuccess: (install) => refresh(install),
    gcTime: 0,
    // The flow says a refusal in place (the form's alert, or the screen it stopped on): not again in a toast.
    meta: { silent: true },
  });
}

/** A new code to scan (or with `phone` one to type), a new sign-in page, or look at an invitation again. */
export function useRestartPlugin(orgId: string) {
  const api = useApi();
  const refresh = usePluginsRefresh(orgId);
  return useMutation({
    mutationFn: ({ id, phone }: { id: string; phone?: string }) =>
      pluginsOf(api).restart(orgId, id, phone ? { phone } : {}),
    onSuccess: (install) => refresh(install),
  });
}

export function useRemovePlugin(orgId: string) {
  const api = useApi();
  const refresh = usePluginsRefresh(orgId);
  return useMutation({
    mutationFn: (id: string) => pluginsOf(api).remove(orgId, id),
    onSuccess: () => refresh(),
  });
}

/** The phone app finishes an X sign-in it opened, with the query X's return brought to the app's link. */
export function useFinishXSignIn(orgId: string) {
  const api = useApi();
  const refresh = usePluginsRefresh(orgId);
  return useMutation({
    mutationFn: (search: string) => pluginsOf(api).finishXSignIn(orgId, search),
    onSuccess: (install) => refresh(install),
    // The flow says a refusal in place: not again in a toast.
    meta: { silent: true },
  });
}
