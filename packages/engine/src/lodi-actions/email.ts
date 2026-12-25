import { eq, schema } from "@agenteschat/db";
import { agentMailFor } from "../agent-mail/addresses";
import {
  AGENT_EMAIL_WRITERS,
  type AgentEmailInput,
  type AgentEmailWriters,
  EMAIL_WRITER_RULES_MAX,
  emailSwitches,
  getAgentEmail,
  getWorkspaceEmail,
  updateAgentEmail,
  updateWorkspaceEmail,
} from "../agent-mail/views";
import { type Agent, agentsByHandle, getAgent } from "../agents";
import { hidesAgentPage } from "../audience";
import { NotFoundError } from "../errors";
import { normalizeAddressRule } from "../mail/text";
import { getMembership } from "../organizations";
import type { ToolContext } from "../tools/types";
import type { WorkspaceAction } from "../workspace-actions";
import { AlreadySoError, agentRef, fromTo, list, pickOf, same, str, words } from "./shared";

/** The agents' own email addresses (ADR 0333), as their page and the workspace's settings change them. */

const here = (orgId: string) => agentMailFor(orgId) !== null;
const NONE_HERE = "Agents have no email of their own here.";
/** A card and a receipt say one change: a second one in the same call would go unsaid. */
const ONE_CHANGE = "One change a call:";

/** An agent the person sees, by its @handle, or why not. */
async function agentSeen(ctx: ToolContext, person: string, handle: string): Promise<Agent | string> {
  const named = (await agentsByHandle(ctx.db, ctx.orgId, [handle])).rows[0];
  const agent = named ? await getAgent(ctx.db, ctx.orgId, named.id) : null;
  if (!agent || hidesAgentPage(agent, person, await getMembership(ctx.db, person, ctx.orgId)))
    return `No agent ${handle.startsWith("@") ? handle : `@${handle}`} here.`;
  return agent;
}

const emailInput = (input: Record<string, unknown>): AgentEmailInput => ({
  ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
  ...(input.writers !== undefined ? { writers: input.writers as AgentEmailWriters } : {}),
  ...(Array.isArray(input.writerRules) ? { writerRules: list(input.writerRules) } : {}),
});

/** Its sentence: `set_agent_email` with `_on` or `_off`, else who may write (`_anyone`, `_team`, `_list` naming them). */
const emailWords = (agent: string, { enabled, writers, writerRules }: AgentEmailInput) =>
  words({
    agent,
    variant: enabled !== undefined ? (enabled ? "on" : "off") : (writers ?? "list"),
    ...(writerRules ? { list: writerRules.join(", ") } : {}),
  });

const agentEmailAction: WorkspaceAction = {
  id: "set_agent_email",
  does: "One agent's own email address (Email on its page): turn it on or off, or set who may write to it (anyone, the team, or a list of addresses and @domains). One of the two a call.",
  input: {
    type: "object",
    properties: {
      agent: agentRef,
      on: { type: "boolean" },
      writers: { enum: [...AGENT_EMAIL_WRITERS] },
      list: {
        type: "array",
        items: { type: "string", minLength: 3, maxLength: 320 },
        maxItems: EMAIL_WRITER_RULES_MAX,
        description: "The whole list, in place of the one it has.",
      },
    },
    required: ["agent"],
    additionalProperties: false,
  },
  mode: "now",
  standing: true,
  needs: "manage_agents",
  here,
  async resolve(ctx, person, input) {
    if (!here(ctx.orgId)) return NONE_HERE;
    const agent = await agentSeen(ctx, person, str(input.agent));
    if (typeof agent === "string") return agent;
    const given = Array.isArray(input.list) ? list(input.list) : null;
    const bad = given?.find((entry) => !normalizeAddressRule(entry));
    if (bad) return `Not an address or @domain: ${bad}`;
    const writers = input.writers ?? (given ? "list" : undefined);
    if (typeof input.on !== "boolean" && writers === undefined) return "Say what changes.";
    if (typeof input.on === "boolean" && writers !== undefined)
      return `${ONE_CHANGE} on or off, or who may write to it.`;
    if (given && writers !== "list") return "A list goes with writers: list.";
    const change = emailInput({ enabled: input.on, writers, ...(given ? { writerRules: given } : {}) });
    return { input: { agentId: agent.id, ...change }, words: emailWords(agent.name, change) };
  },
  async run(deps, actorId, orgId, input) {
    const agent = await getAgent(deps.db, orgId, str(input.agentId));
    if (!agent) throw new NotFoundError("The agent is gone", "action.target_gone");
    const change = emailInput(input);
    const now = await getAgentEmail(deps.db, actorId, orgId, agent.id);
    const saved = await updateAgentEmail(deps.db, actorId, orgId, agent.id, change, deps.pubsub);
    const keys = { ...change } as Record<string, unknown>;
    const before = pickOf({ ...now }, keys);
    const after = pickOf({ ...saved }, keys);
    if (same(before, after) && saved.state === now.state)
      throw new AlreadySoError(`${agent.name} already is like that`);
    return {
      target: { type: "agent", id: agent.id, title: agent.name },
      words: emailWords(agent.name, change),
      before,
      after,
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const now = await getAgentEmail(deps.db, actorId, a.orgId, a.targetId);
    if (!same(pickOf({ ...now }, from), from)) throw changedSince();
    await updateAgentEmail(deps.db, actorId, a.orgId, a.targetId, emailInput(to), deps.pubsub);
    return undefined;
  },
};

const workspaceEmailAction: WorkspaceAction = {
  id: "set_workspace_email",
  does: "The agents' own email addresses, for the workspace: whether new agents get one that is on, or turning every agent's email (or several agents') on or off at once. One of the two a call.",
  input: {
    type: "object",
    properties: {
      new_agents: { type: "boolean", description: "Whether a new agent's email starts on." },
      on: { type: "boolean", description: "Every agent's email, or the ones in `agents`." },
      agents: { type: "array", items: agentRef, minItems: 1, maxItems: 50 },
    },
    additionalProperties: false,
  },
  mode: "now",
  standing: true,
  needs: "configure",
  here,
  async resolve(ctx, person, input) {
    if (!here(ctx.orgId)) return NONE_HERE;
    const on = typeof input.on === "boolean" ? input.on : undefined;
    const newAgents = typeof input.new_agents === "boolean" ? input.new_agents : undefined;
    if (on === undefined && newAgents === undefined) return "Say what changes.";
    if (on !== undefined && newAgents !== undefined) return `${ONE_CHANGE} the agents there are, or the ones to come.`;
    const named: Agent[] = [];
    for (const handle of list(input.agents)) {
      const agent = await agentSeen(ctx, person, handle);
      if (typeof agent === "string") return agent;
      named.push(agent);
    }
    if (named.length > 0 && on === undefined) return "Say whether their email goes on or off.";
    return {
      input: {
        ...(newAgents !== undefined ? { newAgents } : {}),
        ...(on !== undefined ? { enabled: on, agentIds: named.length ? named.map((a) => a.id) : "all" } : {}),
      },
      words: words({
        variant:
          on === undefined
            ? `new_${newAgents ? "on" : "off"}`
            : `${named.length ? "some" : "all"}_${on ? "on" : "off"}`,
        ...(named.length ? { agents: named.map((a) => a.name).join(", ") } : {}),
      }),
    };
  },
  async run(deps, actorId, orgId, input) {
    const { enabled } = emailInput(input);
    const agentIds = input.agentIds === "all" ? ("all" as const) : list(input.agentIds);
    const newAgents = typeof input.newAgents === "boolean" ? input.newAgents : undefined;
    const now = await getWorkspaceEmail(deps.db, actorId, orgId);
    const { changed } = await updateWorkspaceEmail(
      deps.db,
      actorId,
      orgId,
      { newAgents, ...(enabled !== undefined ? { enabled, agentIds } : {}) },
      deps.pubsub,
    );
    if (changed.length === 0 && (newAgents === undefined || newAgents === now.newAgents))
      throw new AlreadySoError("The workspace already is like that");
    const [org] = await deps.db
      .select({ name: schema.organizations.name })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, orgId));
    const kind = enabled === undefined ? "new" : agentIds === "all" ? "all" : "some";
    const names = new Set(list(input.agentIds));
    const rows = names.size
      ? await deps.db
          .select({ id: schema.agents.id, name: schema.agents.name })
          .from(schema.agents)
          .where(eq(schema.agents.orgId, orgId))
      : [];
    return {
      target: { type: "workspace", id: orgId, title: org?.name ?? "" },
      words: words({
        variant: `${kind}_${(enabled ?? newAgents) ? "on" : "off"}`,
        ...(kind === "some"
          ? {
              agents: rows
                .filter((r) => names.has(r.id))
                .map((r) => r.name)
                .join(", "),
            }
          : {}),
      }),
      before: {
        ...(newAgents !== undefined ? { newAgents: now.newAgents } : {}),
        ...(changed.length ? { enabled: !enabled, agentIds: changed } : {}),
      },
      after: {
        ...(newAgents !== undefined ? { newAgents } : {}),
        ...(changed.length ? { enabled, agentIds: changed } : {}),
      },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const now = await getWorkspaceEmail(deps.db, actorId, a.orgId);
    // An agent deleted since has nothing to put back.
    const still = await emailSwitches(deps.db, a.orgId, list(to.agentIds));
    if (
      (from.newAgents !== undefined && from.newAgents !== now.newAgents) ||
      [...still.values()].some((enabled) => enabled !== from.enabled)
    )
      throw changedSince();
    await updateWorkspaceEmail(
      deps.db,
      actorId,
      a.orgId,
      {
        ...(typeof to.newAgents === "boolean" ? { newAgents: to.newAgents } : {}),
        ...(still.size ? { enabled: to.enabled === true, agentIds: [...still.keys()] } : {}),
      },
      deps.pubsub,
      true,
    );
    return undefined;
  },
};

export const EMAIL_ACTIONS: readonly WorkspaceAction[] = [agentEmailAction, workspaceEmailAction];
