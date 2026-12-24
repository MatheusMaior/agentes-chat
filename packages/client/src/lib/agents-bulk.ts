import type { TFunction } from "i18next";
import type { AccountReleaseResult, AgentGroup, AgentSetup, AgentSetupResult } from "../api/types";
import { groupOf } from "./agent-groups";
import type { AgentOwnerLike } from "./agent-owner";

/*
 * Many agents changed at once from Equipe's list (web) or Agentes (phone): their sector, who answers for them or their
 * AI, each agent by its own rules, with one Desfazer that puts every one back where it was.
 */

/** Who answers for an agent: a person, a role, or nobody (both null). */
export interface OwnerChange {
  agentId: string;
  ownerUserId: string | null;
  ownerRoleId: string | null;
}

/** An agent's sector (null: none), at `index` among its agents (the end without one). */
export interface SectorChange {
  agentId: string;
  groupId: string | null;
  index?: number;
}

/** An agent's AI as a setup. */
export interface SetupChange {
  agentId: string;
  setup: AgentSetup;
}

export type AgentsBulkAction =
  /** `setups` (a Desfazer): the AI each agent had before a new owner moved it, put back once its owner is. */
  | { type: "owner"; changes: OwnerChange[]; setups?: SetupChange[] }
  | { type: "sector"; changes: SectorChange[] }
  /** Desfazer after "Mudar IA": each agent back on its own setup, what new agents start with left as it is. */
  | { type: "setups"; changes: SetupChange[] };

/** The agents a change reached, and the ones it didn't (refused, or gone meanwhile). */
export interface AgentsBulkResult {
  done: string[];
  failed: string[];
  /** A Desfazer: the ones back but for their AI (their owner or Autonomia came back, their AI couldn't). */
  partial?: string[];
  /** A new owner: the AI it moved, each agent's from before (`aiBefore`), for Desfazer. */
  aiMoved?: SetupChange[];
  /** A new owner: the ones it sent to the API, their plan not the new owner's. */
  onApi?: string[];
  /** The first refusal, for its words. */
  error?: unknown;
}

/** Splits the picked agents into the ones the viewer may change and the others, keeping their order. */
export function splitByRight<T>(agents: readonly T[], may: (a: T) => boolean): { can: T[]; cannot: T[] } {
  return { can: agents.filter(may), cannot: agents.filter((a) => !may(a)) };
}

/** What puts each agent back on who answered for it. */
export const ownersBefore = (agents: readonly (AgentOwnerLike & { id: string })[]): OwnerChange[] =>
  agents.map((a) => ({ agentId: a.id, ownerUserId: a.ownerUserId ?? null, ownerRoleId: a.ownerRoleId ?? null }));

/**
 * What puts each agent back in its sector, at its place there: lowest places first, so each lands where it was once
 * the ones before it are back.
 */
export function sectorsBefore(groups: readonly AgentGroup[], agentIds: readonly string[]): SectorChange[] {
  return agentIds
    .map((agentId) => {
      const group = groupOf(groups, agentId);
      return group
        ? { agentId, groupId: group.id, index: group.agentIds.indexOf(agentId) }
        : { agentId, groupId: null };
    })
    .sort((a, b) => (a.index ?? -1) - (b.index ?? -1));
}

/**
 * Where "Mudar setor" starts: the sector every picked agent is in (`none` when they are in none), else the first
 * sector.
 */
export function sectorToStart(groups: readonly AgentGroup[], agentIds: readonly string[], none: string): string {
  const shared = new Set(agentIds.map((id) => groupOf(groups, id)?.id ?? none));
  const [only] = shared;
  return shared.size === 1 && only ? only : (groups[0]?.id ?? none);
}

/** The agents a "Mudar IA" changed (its AI, or only its Autonomia) or an account let go, each with the setup back. */
export const setupsBefore = (results: readonly (AgentSetupResult | AccountReleaseResult)[]): SetupChange[] =>
  results.flatMap((r) => (r.before ? [{ agentId: r.agentId, setup: r.before }] : []));

/** Agents that go back to the same setup, in one call each. */
export function sameSetups(changes: readonly SetupChange[]): { setup: AgentSetup; agentIds: string[] }[] {
  const by = new Map<string, { setup: AgentSetup; agentIds: string[] }>();
  for (const c of changes) {
    const key = JSON.stringify(c.setup);
    const group = by.get(key) ?? { setup: c.setup, agentIds: [] };
    group.agentIds.push(c.agentId);
    by.set(key, group);
  }
  return [...by.values()];
}

/** The owner patch an agent's PATCH takes: a role clears the person on the server, a person (or nobody) the role. */
export const ownerInput = (c: OwnerChange) =>
  c.ownerRoleId ? { ownerRoleId: c.ownerRoleId } : { ownerUserId: c.ownerUserId };

/**
 * How the setups of a Desfazer went (`results`: what came back, absent where the call failed): its AI back in every part,
 * or not. One whose AI didn't come back is `partial` where something else did (`restBack`: its owner; its Autonomia;
 * part of its AI), else `failed`.
 */
export function setupsOutcome(
  ids: readonly string[],
  results: readonly AgentSetupResult[],
  restBack: boolean,
): { done: string[]; partial: string[]; failed: string[] } {
  const by = new Map(results.map((r) => [r.agentId, r]));
  const out = { done: [] as string[], partial: [] as string[], failed: [] as string[] };
  for (const id of ids) {
    const r = by.get(id);
    if (r && r.status !== "skipped" && !r.differs) out.done.push(id);
    else if (restBack || r?.autonomy || r?.status === "applied") out.partial.push(id);
    else out.failed.push(id);
  }
  return out;
}

/**
 * What a new owner did (`who`: their name, null for the admins), and the agents it sent to the API (their plan not the
 * new owner's).
 */
export function ownerSaid(
  t: TFunction,
  r: AgentsBulkResult,
  who: string | null | undefined,
  names: (ids: string[]) => string,
) {
  const { done } = r;
  const set = who
    ? t("team.list.bulk.ownerSet", { count: done.length, names: names(done), owner: who })
    : t("team.list.bulk.ownerNone", { count: done.length, names: names(done) });
  const onApi = r.onApi ?? [];
  return onApi.length > 0 ? `${set} ${t("team.list.bulk.onApi", { count: onApi.length, names: names(onApi) })}` : set;
}

/**
 * What a Desfazer says, toast by toast: everyone back (`undone`), else the ones back (`undoneSome`, when any), then the
 * ones that didn't come back (`undoFailed`, with the first refusal) and the ones back but for their AI (`undoPartial`).
 */
export function undoToasts(
  r: AgentsBulkResult,
): { key: "undone" | "undoneSome" | "undoFailed" | "undoPartial"; ids: string[]; error?: unknown }[] {
  const partial = r.partial ?? [];
  if (r.failed.length === 0 && partial.length === 0) return [{ key: "undone", ids: r.done }];
  return [
    ...(r.done.length > 0 ? [{ key: "undoneSome" as const, ids: r.done }] : []),
    ...(r.failed.length > 0 ? [{ key: "undoFailed" as const, ids: r.failed, error: r.error }] : []),
    ...(partial.length > 0 ? [{ key: "undoPartial" as const, ids: partial }] : []),
  ];
}

/** Desfazer after a new owner: each agent it reached back on its owner, then on the AI the owner change moved. */
export const ownersBack = (before: readonly OwnerChange[], r: AgentsBulkResult): AgentsBulkAction => ({
  type: "owner",
  changes: before.filter((b) => r.done.includes(b.agentId)),
  setups: r.aiMoved ?? [],
});
