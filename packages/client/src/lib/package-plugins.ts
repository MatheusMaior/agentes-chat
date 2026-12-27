import type { TFunction } from "i18next";
import { useAllAgents } from "../api/queries";
import type { Agent, PackageCard } from "../api/types";
import { usePluginCatalog, usePlugins } from "../plugins/hooks";
import { isPluginId, type PluginInstall, type PluginRecipe, pluginStopped, resumesPlugin } from "../plugins/types";
import { pluginName } from "./plugins";

/**
 * The plugins an .agentes package asked for (ADR 0301, addendum of 2026-12-15), as both apps draw them on Lodi's card:
 * each on the agent the package made for it, found by the receipt's id whatever its handle is now. Once the package is
 * in, its sender installs each through the plugin's own flow (ADR 0280), where they may: who manages that agent and the
 * workspace's connectors (`mayConnect`). A plugin this server doesn't know isn't drawn.
 */
export function packagePluginRows(
  t: TFunction,
  card: PackageCard,
  userId: string,
  recipes: readonly PluginRecipe[],
  installs: readonly PluginInstall[],
  agents: readonly Pick<Agent, "id" | "handle" | "canManage">[],
  mayConnect: boolean,
) {
  const installed = card.state === "installed" && card.forUserId === userId;
  return (card.plugins ?? []).flatMap((request) => {
    const plugin = request.plugin;
    if (!isPluginId(plugin)) return [];
    const recipe = recipes.find((r) => r.id === plugin) ?? null;
    const id = card.agentIds?.[card.agents.findIndex((a) => a.handle === request.agent)];
    const agent = agents.find((a) => a.id === id) ?? null;
    const install = agent ? (installs.find((p) => p.plugin === plugin && p.agentId === agent.id) ?? null) : null;
    const ready = installed && install?.status === "ready";
    const allowed = installed && !!agent && !!recipe && mayConnect && agent.canManage === true;
    const action = !allowed
      ? null
      : ready
        ? t("actionCard.connected")
        : !install
          ? t("agentPackage.installPlugin")
          : install.status === "broken"
            ? t("plugins.settings.reconnect")
            : pluginStopped(install, userId)
              ? t("plugins.flow.tryAgain")
              : // Someone else's under way: theirs to finish, so no button until it ends or runs out.
                resumesPlugin(install, userId)
                ? t("plugins.settings.resume")
                : null;
    // Why there's no button, once the package is in: someone else's to install, or gone (the agent, the plugin).
    const note =
      !installed || allowed ? null : agent && recipe ? t("agentPackage.pluginAsk") : t("agentPackage.unavailable");
    return [
      {
        key: `${plugin} ${request.agent}`,
        request,
        plugin,
        recipe,
        label: pluginName(t, plugin),
        handle: `@${agent?.handle ?? request.agent}`,
        agentId: agent?.id ?? null,
        install,
        // Under way or waiting on the person: the flow picks it up where it is; ready: its done screen. One that stopped
        // is installed again from the start.
        installId: install && !pluginStopped(install, userId) ? install.id : null,
        action,
        note,
        ready,
      },
    ];
  });
}

export type PackagePluginRow = ReturnType<typeof packagePluginRows>[number];

/** The card's plugin rows with what they read: the catalog, the workspace's installs (followed while one goes) and agents. */
export function usePackagePlugins(t: TFunction, orgId: string, userId: string, card: PackageCard, mayConnect: boolean) {
  const installed = card.state === "installed" && card.forUserId === userId;
  const asked = (card.plugins?.length ?? 0) > 0;
  const ids = new Set(card.agentIds ?? []);
  const catalog = usePluginCatalog(orgId, asked);
  const installs = usePlugins(orgId, installed && asked, (p) => ids.has(p.agentId));
  const agents = useAllAgents(orgId);
  const rows = packagePluginRows(
    t,
    card,
    userId,
    catalog.data?.plugins ?? [],
    installs.data ?? [],
    agents.data ?? [],
    mayConnect,
  );
  const queries = installed ? [catalog, installs, agents] : [catalog];
  const error = queries.find((q) => q.isError)?.error;
  // A query that won't run (a server without plugins) waits for nothing.
  const pending = queries.some((q) => q.isLoading) || (installed && agents.isFetching && rows.some((r) => !r.agentId));
  return {
    rows,
    recipes: catalog.data?.plugins ?? [],
    xCallbackUrl: catalog.data?.xCallbackUrl ?? "",
    error,
    pending,
    installed,
    ready: rows.filter((row) => row.ready).length,
    retry: () => Promise.all(queries.map((q) => q.refetch())),
  };
}
