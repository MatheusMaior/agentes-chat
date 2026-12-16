/**
 * A plugin an .agentes package asked for (ADR 0301, addendum of 2026-12-15), installed from Lodi's card by the person
 * who installed the package: the ordinary install (ADR 0280), with all its checks, on the agent the package made for
 * it. The package's agents start without Run code (ADR 0301) and a plugin's program is something its agent runs on its
 * computer, so that click also turns Run code on for that agent, as connecting a package's MCP gives its agents that
 * account. Audited. Nothing else is granted, and a plugin without a program (Telegram's) grants nothing.
 */
import { type Database, schema } from "@agenteschat/db";
import { installedPackageCard } from "./agent-packages";
import { recordAudit } from "./audit";
import { caches } from "./cache";
import { NotFoundError } from "./errors";
import { isPluginId, pluginRecipe } from "./plugins/catalog";
import { installPlugin, type PluginDeps, type PluginInstallInput, type PluginInstallView } from "./plugins/installs";
import { SANDBOX_SCOPE } from "./sandbox-scope";

const { agentScopes } = schema;

export async function installPackagePlugin(
  deps: PluginDeps,
  actorId: string,
  orgId: string,
  messageId: string,
  input: PluginInstallInput,
  opts: { app?: boolean } = {},
): Promise<PluginInstallView> {
  const card = await installedPackageCard(deps.db, actorId, orgId, messageId);
  const agentOf = (handle: string) => card.agentIds?.[card.agents.findIndex((a) => a.handle === handle)];
  if (!card.plugins?.some((p) => p.plugin === input.plugin && agentOf(p.agent) === input.agentId))
    throw new NotFoundError("The package didn't ask for this plugin on this agent", "agent_package.plugin");
  const view = await installPlugin(deps, actorId, orgId, input, opts);
  if (isPluginId(input.plugin) && pluginRecipe(input.plugin).program)
    await giveRunCode(deps.db, actorId, orgId, input.agentId, input.plugin);
  return view;
}

/** Run code for the agent, given by who installed its plugin: once, with the plugin in the audit's line. */
async function giveRunCode(db: Database, actorId: string, orgId: string, agentId: string, plugin: string) {
  await db.transaction(async (tx) => {
    const added = await tx
      .insert(agentScopes)
      .values({ orgId, agentId, connectionId: null, scope: SANDBOX_SCOPE, grantedByUserId: actorId })
      .onConflictDoNothing()
      .returning({ id: agentScopes.id });
    if (added.length === 0) return;
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "agent.access_changed",
      target: { type: "agent", id: agentId },
      details: { scopes: [SANDBOX_SCOPE], plugin },
    });
  });
  caches.scopes.deletePrefix(`${orgId}:${agentId}`);
}
