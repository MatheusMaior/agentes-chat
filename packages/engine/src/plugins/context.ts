/** An agent's plugins in its prompt and in searches (ADR 0280). */
import { and, type Database, eq, inArray, or, schema } from "@agenteschat/db";
import type { ToolContext } from "../tools/types";
import { isPluginId, PLUGIN_IDS, PLUGIN_NAMES, type PluginId, pluginRecipe } from "./catalog";
import { pluginCommand } from "./scripts";

const { agentPlugins, agents } = schema;
const native = PLUGIN_IDS.filter((id) => !pluginRecipe(id).program);

/** The same definition of ready everywhere. A program stays on the old computer when its agent moves. */
const readyHere = (orgId: string) =>
  and(
    eq(agentPlugins.orgId, orgId),
    eq(agents.orgId, orgId),
    eq(agentPlugins.status, "ready"),
    or(inArray(agentPlugins.plugin, native), eq(agentPlugins.machineId, agents.machineId)),
  );

/** The agent's own prompt also gets each recipe's instructions, program path and signed-in account. */
export async function pluginsContext(db: Database, orgId: string, agentId: string): Promise<string | null> {
  const rows = await db
    .select({ plugin: agentPlugins.plugin, account: agentPlugins.account })
    .from(agentPlugins)
    .innerJoin(agents, eq(agents.id, agentPlugins.agentId))
    .where(and(readyHere(orgId), eq(agentPlugins.agentId, agentId)));
  const parts: string[] = [];
  for (const row of rows) {
    if (!isPluginId(row.plugin)) continue;
    const recipe = pluginRecipe(row.plugin);
    const text = recipe.teach.replaceAll("{cmd}", pluginCommand(recipe));
    parts.push(
      `## ${PLUGIN_NAMES[row.plugin]} plugin\n${text}${row.account ? `\n- Signed in as ${row.account}.` : ""}`,
    );
  }
  if (parts.length === 0) return null;
  return [
    "# Plugins",
    "These are set up for you, signed in to the team's accounts. Their keys and sessions stay on your computer: never read, print or copy their files.",
    "Plugins belong to individual agents. A program listed here is how you use that plugin, even when no tool shares its name. Use the exact path given. If a feature is unavailable, explain which feature.",
    ...parts,
  ].join("\n\n");
}

/** A service, its program or a general request for plugins. Match whole words, especially the single letter X. */
export function matchingPlugins(query: string): readonly PluginId[] {
  const words = ` ${query.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const has = (s: string) => words.includes(` ${s} `);
  const matches = PLUGIN_IDS.filter((id) => {
    const program = pluginRecipe(id).program;
    return (
      has(id.replaceAll("-", " ")) ||
      (program && has(program.name)) ||
      (id === "x-api" && (has("x") || has("twitter"))) ||
      (id === "app-store-connect" && has("app store"))
    );
  });
  if (!matches.length && (has("plugin") || has("plugins"))) return PLUGIN_IDS;
  return matches;
}

/** Search only the caller's visible agents. A capability can be named without ever loading anyone's account. */
export async function pluginMatchesFor(db: Database, orgId: string, ids: string[], plugins: readonly PluginId[]) {
  const found = new Map<string, PluginId[]>();
  if (!plugins.length || !ids.length) return found;
  const rows = await db
    .select({ id: agentPlugins.agentId, plugin: agentPlugins.plugin })
    .from(agentPlugins)
    .innerJoin(agents, eq(agents.id, agentPlugins.agentId))
    .where(and(readyHere(orgId), inArray(agentPlugins.agentId, ids), inArray(agentPlugins.plugin, [...plugins])));
  for (const { id, plugin } of rows) {
    if (isPluginId(plugin)) found.set(id, [...(found.get(id) ?? []), plugin]);
  }
  return found;
}

/** A tool search can find installed programs without turning them into tools or granting access to them. */
export async function findPlugins(
  ctx: ToolContext,
  query: string,
  tools: ReadonlySet<string>,
  teammates: readonly { id: string; handle: string }[],
): Promise<string> {
  const wanted = matchingPlugins(query);
  if (!wanted.length || ctx.bridge?.taskId) return "";
  const { missionOfRun } = await import("../mission-context");
  if (await missionOfRun(ctx)) return "";
  const matches = await pluginMatchesFor(ctx.db, ctx.orgId, [ctx.agentId, ...teammates.map((a) => a.id)], wanted);
  const own = matches.get(ctx.agentId) ?? [];
  const lines = own.map((id) => {
    const recipe = pluginRecipe(id);
    const ready = `- ${PLUGIN_NAMES[id]} plugin ready for you.`;
    if (!recipe.program) return `${ready} Look for its granted telegram_* tools.`;
    if (!tools.has("run_code")) return `${ready} run_code is unavailable this turn.`;
    return `${ready} Use run_code with language "bash" and code starting with \`${pluginCommand(recipe)}\`. Explain the operation and target in why.`;
  });
  if (!own.length) {
    const what =
      wanted.length === PLUGIN_IDS.length ? "plugins" : `${wanted.map((id) => PLUGIN_NAMES[id]).join(", ")} plugin`;
    lines.push(
      `No ready ${what} for this agent here. Installations are per agent. A program found elsewhere does not establish a plugin connection.`,
    );
  }
  const others = teammates.flatMap((a) => {
    const ids = matches.get(a.id);
    return ids ? [`- @${a.handle} has ${ids.map((id) => PLUGIN_NAMES[id]).join(", ")} ready.`] : [];
  });
  if (others.length) lines.push("Other agents you can ask to do the work with their plugin", ...others.slice(0, 10));
  lines.push(
    "Respect the requested account and method. Never request cookies or use another agent's credentials. Confirm before substituting a different result.",
  );
  return lines.join("\n");
}
