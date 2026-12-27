import {
  type Agent,
  type ConnectorDef,
  type PluginDetail,
  type PluginId,
  type PluginInstall,
  type PluginRecipe,
  pluginBusy,
  pluginStopped,
  resumesPlugin,
} from "@agenteschat/client";
import type { CodingTile } from "@agenteschat/client/lib/coding-store";
import { pairingCode, pluginKey } from "@agenteschat/client/lib/plugins";
import { isRightHand } from "@agenteschat/client/lib/right-hand";

/**
 * Plugins (ADR 0280) in Conectores on the phone, as on the web: programs set up on one agent's computer from the
 * store, beside the catalog's services. Pure pieces the screens and the tests share. No React Native imports.
 */

/** A plugin as a row of the store: its key (`plugin:<id>`), its mark, its category, and the agents it is on. */
export interface PluginTile {
  id: string;
  iconUrl: string;
  brandColor: string | null;
  category: PluginRecipe["category"];
  recipe: PluginRecipe;
  /** The agents it is on already, whatever its state: another one is offered first. */
  on: ReadonlySet<string>;
}

export type { CodingTile };

export type StoreDef = ConnectorDef | PluginTile | CodingTile;

export const isPluginTile = (d: StoreDef): d is PluginTile => "recipe" in d;

/** A plugin's mark: one of ours in `/connectors/`, in its brand's color (the web's `pluginMark`). */
export const pluginMarkOf = (recipe: Pick<PluginRecipe, "brand" | "brandColor">) => ({
  iconUrl: `/connectors/${recipe.brand}.svg`,
  brandColor: recipe.brandColor,
});

/** The agents each plugin is on. */
export function pluginsOn(installs: readonly Pick<PluginInstall, "plugin" | "agentId">[]) {
  const on = new Map<PluginId, Set<string>>();
  for (const p of installs) {
    const agents = on.get(p.plugin) ?? new Set<string>();
    agents.add(p.agentId);
    on.set(p.plugin, agents);
  }
  return on;
}

/** The store's plugins, in the catalog's order, each with the agents it is on. */
export function pluginTiles(
  recipes: readonly PluginRecipe[],
  installs: readonly Pick<PluginInstall, "plugin" | "agentId">[],
): PluginTile[] {
  const on = pluginsOn(installs);
  return recipes.map((recipe) => ({
    id: pluginKey(recipe.id),
    ...pluginMarkOf(recipe),
    category: recipe.category,
    recipe,
    on: on.get(recipe.id) ?? new Set<string>(),
  }));
}

/** The plugin a store key names (`plugin:<id>`), when it is one. */
export const pluginOfKey = (tiles: readonly PluginTile[], key: string) => tiles.find((p) => p.id === key);

/** The agents a plugin goes on: the team's that this person manages; a right hand is someone's own. */
export const pluginAgents = <T extends Pick<Agent, "canManage" | "builtin">>(agents: readonly T[]) =>
  agents.filter((a) => a.canManage === true && !isRightHand(a));

/** The agent the install offers first: the one picked, else the first without the plugin, else the first. */
export function defaultPluginAgent<T extends { id: string }>(
  agents: readonly T[],
  on: ReadonlySet<string>,
  picked: string | null,
): T | null {
  return agents.find((a) => a.id === picked) ?? agents.find((a) => !on.has(a.id)) ?? agents[0] ?? null;
}

/**
 * Where an installed plugin's row goes: one of this person's under way (`flow`, its install picked up again), one that
 * stopped (`again`, installed from the start), else its own screen (`page`), someone else's under way too.
 */
export function installOpens(
  install: Pick<PluginInstall, "status" | "detail" | "installedByUserId">,
  userId: string,
): "flow" | "again" | "page" {
  if (pluginStopped(install, userId)) return "again";
  return resumesPlugin(install, userId) ? "flow" : "page";
}

/**
 * What an installed plugin's row says under its name, by its state: in amber when it needs the person. A sign-in waits
 * for who started it: to anyone else, the install is under way until its code runs out, and stopped then.
 */
export function installLine(
  install: Pick<PluginInstall, "status" | "account" | "detail" | "installedByUserId">,
  userId: string,
  words: { ready: string; installing: string; waiting: string; stopped: string },
): { text: string; amber: boolean } {
  if (pluginStopped(install, userId)) return { text: words.stopped, amber: true };
  if (install.status === "waiting" && resumesPlugin(install, userId)) return { text: words.waiting, amber: true };
  if (pluginBusy(install)) return { text: words.installing, amber: false };
  return { text: [install.account, words.ready].filter(Boolean).join(" · "), amber: false };
}

/**
 * What a sign-in with a code typed on the service's page shows (HeyGen's, ADR 0280): the agent at work until the code
 * comes, then the code, and a new one once it ran out.
 */
export function deviceStage(detail: Pick<PluginDetail, "code" | "expired">): "waiting" | "code" | "expired" {
  if (detail.expired) return "expired";
  return pairingCode(detail.code) ? "code" : "waiting";
}

/**
 * Where X's sign-in comes back to the app (the server's `X_APP_RETURN`), when the app opened it: the app finishes it
 * with its own session (`…/plugins/x-api/return`).
 */
export const X_RETURN_URL = "agenteschat://connectors/plugin-return";

/** The query X's return brought to the app's link (`?state=…&code=…`), or null for another link. */
export function xReturnSearch(url: string): string | null {
  if (!url.startsWith(X_RETURN_URL)) return null;
  const at = url.indexOf("?");
  return at < 0 ? null : url.slice(at);
}
