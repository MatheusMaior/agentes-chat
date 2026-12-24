import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { type AgentsBulkResult, setupsBefore } from "../lib/agents-bulk";
import { hubAccountsInOrder } from "../lib/ai-choice";
import { keyAgents } from "../lib/ai-hub";
import { aiStateOf } from "../lib/no-ai";
import { autoMakerOf } from "../lib/providers";
import { isRightHand, rightHandOnKey } from "../lib/right-hand";
import {
  type AgentAi,
  type AiSource,
  agentAi,
  freeModelsOn,
  handAi,
  type WhoAi,
  type WhoRow,
  type WhoStart,
  whoAll,
  whoChanges,
  whoRows,
  whoSetAll,
  whoSetup,
} from "../lib/who-uses";
import { useAiHub } from "./ai-hub";
import { useApi } from "./context";
import { aiLists, keys } from "./keys";
import {
  useAgentBrain,
  useAgents,
  useAgentsBulk,
  useAiAccounts,
  useAiStatus,
  useModels,
  usePlanUsage,
  useSetupPreview,
} from "./queries";
import type { Agent, AgentBrain, AgentBrainInput, AiHub, AiHubAccount, AiHubKey } from "./types";

/**
 * What each agent thinks with, by name ("Claude · Trabalho", "Sem IA"), for every list that says it: the team's right
 * hand by what it thinks with for the viewer.
 */
export function useAgentAi(orgId: string) {
  const { hub } = useAiHub(orgId);
  const status = useAiStatus(orgId);
  const models = useModels();
  const hand = useAgents(orgId).data?.find((a) => isRightHand(a));
  const mine = useAgentBrain(orgId, hand?.id ?? "", hand !== undefined);
  return (t: TFunction, agent: Agent, from: AiHub | null = hub): AgentAi => {
    const idle = aiStateOf(status.data, agent.id) === "no_ai";
    if (isRightHand(agent) && !idle) return handAi(t, from, mine.data);
    return agentAi(t, from, agent, {
      idle,
      modelLabel: models.data?.models.find((m) => m.id === agent.model)?.label,
      maker: autoMakerOf(status.data, agent.id),
    });
  };
}

/** How Salvar went: the agents that changed, the ones that didn't, and what puts everything back. */
interface WhoSaved {
  changed: number;
  missed: number;
  /** The name of the only agent asked, put on this AI. */
  one?: string | undefined;
  /** What the server answered where the right hand didn't change. */
  refused?: unknown;
  undo: (() => Promise<AgentsBulkResult>) | null;
}

/** The person's own AI for their conversation with the team's right hand, as it was. */
const mineBefore = (b: AgentBrain | undefined): AgentBrainInput =>
  b && b.brain !== "model"
    ? { scope: "mine", brain: b.brain, account: b.account, model: b.model, effort: b.effort }
    : { scope: "mine", brain: "model" };

/**
 * "Quem usa esta IA?" for an account, a key or a computer's own sign-in: every agent with a check, what each would do
 * (the server's previews), and Salvar. The team's right hand thinks with each person's own AI (ADR 0137 §11), so on an
 * account its row is the person's own choice for it; on a key, the workspace's AI for it, which only who manages it
 * changes; a computer's own sign-in leaves it out. `source` null: nothing asked yet.
 */
export function useWhoUses(orgId: string, source: AiSource | null, o: { start?: WhoStart } = {}) {
  const api = useApi();
  const qc = useQueryClient();
  const bulk = useAgentsBulk(orgId);
  const on = source !== null;
  const { hub, loading: hubLoading, fetching, refetch: refetchHub } = useAiHub(orgId, on);
  const agents = useAgents(orgId, on);
  const status = useAiStatus(orgId, on);
  const asksOwn = source && "own" in source ? source.own : null;
  const used = usePlanUsage(orgId, asksOwn !== null);
  const asksFree = asksOwn?.kind === "opencode";
  const free = useAiAccounts(orgId, asksFree);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [saving, setSaving] = useState(false);

  // Every login of the account (`sameAs`): the agents on any of them use it. One shared by its agents speaks for it.
  const logins: AiHubAccount[] =
    source && "account" in source && hub
      ? (hubAccountsInOrder(hub.accounts, "").find((l) => l.some((a) => a.id === source.account)) ?? [])
      : [];
  const asked = source && "account" in source ? source.account : null;
  const account = logins.find((l) => l.shared === true) ?? logins.find((l) => l.id === asked) ?? null;
  const key: AiHubKey | null = (source && "key" in source && hub?.keys.find((k) => k.id === source.key)) || null;
  const own =
    asksOwn &&
    (used.data?.accounts.find(
      (a) => a.accountId === null && a.machineId === asksOwn.machineId && a.kind === asksOwn.kind,
    ) ??
      (asksFree ? freeModelsOn(free.data?.computers.find((c) => c.machineId === asksOwn.machineId)) : null));
  const ai: WhoAi | null = account ? { account } : key ? { key } : own ? { own } : null;

  const listed = (agents.data ?? []).filter((a) => a.listed !== false);
  const hand = listed.find((a) => isRightHand(a));
  const theirs = new Set(
    account
      ? logins.flatMap((l) => l.usedByIds ?? [])
      : own
        ? own.agents.filter((a) => a.now).map((a) => a.agentId)
        : keyAgents(key ?? {}, agents.data ?? []).map((a) => a.id),
  );
  // An account lists it for anyone's own choice as for its workspace AI, which only who manages it is told.
  const handHere = !!hand && !!account && theirs.has(hand.id);
  const handKey = hand?.canManage === true && key !== null;
  const mine = useAgentBrain(orgId, hand?.id ?? "", !!hand && (account !== null || handKey));
  const shared = useAgentBrain(
    orgId,
    hand?.id ?? "",
    hand?.canManage === true && (handHere || handKey),
    false,
    "workspace",
  );
  const models = useModels();
  const onLogin = (b: AgentBrain | undefined) => !!b?.account && logins.some((l) => l.id === b.account);
  // Its workspace AI on this account shows as any agent's; else the row is the person's own choice for it.
  const handShared = handHere && onLogin(shared.data);
  const handMine = !!hand && !!account && !handShared;
  const handOn = onLogin(mine.data);
  const handOnKey = handKey && shared.data?.brain === "model" && shared.data.keyId === key.id;
  const onIt = new Set(theirs);
  if (hand && (handOn || handOnKey)) onIt.add(hand.id);
  else if (hand && handMine) onIt.delete(hand.id);
  const shown = listed.filter(
    (a) => a !== hand || onIt.has(a.id) || (handMine && account?.rights.canUse === true) || (handKey && !!shared.data),
  );

  const setup = ai ? whoSetup(ai) : null;
  const off = shown.filter((a) => !onIt.has(a.id) && a !== hand).map((a) => a.id);
  const preview = useSetupPreview(orgId, setup, off);
  const onIds = account ? shown.filter((a) => onIt.has(a.id) && !(a === hand && handMine)).map((a) => a.id) : [];
  const release = useQuery({
    queryKey: [...keys.aiAccounts(orgId), "release", account?.id ?? "", onIds],
    queryFn: () => api.machines.releaseAccountAgents(orgId, account?.id ?? "", onIds, true),
    enabled: onIds.length > 0,
    retry: false,
  });

  const into = new Map((preview.data ?? []).map((r) => [r.agentId, r]));
  const out = new Map((release.data?.results ?? []).map((r) => [r.agentId, r]));
  // With nothing chosen for it, the workspace's AI thinks for the person: its key, or its plan where that serves them.
  // With neither it thinks by itself with a plan that does (`servingPlanFor`): it can't come off the only one there is,
  // and the status calls it ready as soon as this one signs in, so it starts checked with the others that had none.
  const left = mine.data?.workspaceAi;
  const onPlan = !!left && left.brain !== "model" && left.servesYou;
  const onNone = !!left && !onPlan && (left.brain !== "model" || status.data?.apiKey === false);
  const handOnly =
    handMine && onNone && !hub?.accounts.some((a) => a.status === "active" && a.rights.canUse && !logins.includes(a));
  const handIdle = handOnly && mine.data?.brain === "model";
  if (hand && handMine) {
    if (!handOn) into.set(hand.id, { agentId: hand.id, status: "applied" });
    else if (handOnly) out.set(hand.id, { agentId: hand.id, status: "skipped" });
    else {
      const to = !left || onPlan ? {} : { to: { kind: left.key ? ("api" as const) : ("none" as const) } };
      out.set(hand.id, { agentId: hand.id, status: "moved", ...to });
    }
  }
  if (hand && handKey && !onIt.has(hand.id)) into.set(hand.id, { agentId: hand.id, status: "applied" });
  const finding = hubLoading || (asksOwn !== null && used.isPending) || (asksFree && free.isPending);
  const loading =
    on &&
    (finding ||
      // Just added: the list that has it is on its way.
      (!ai && fetching) ||
      agents.isPending ||
      status.isPending ||
      mine.isLoading ||
      shared.isLoading ||
      (off.length > 0 && preview.isPending) ||
      (onIds.length > 0 && release.isPending));
  const rows = whoRows({
    agents: shown,
    // Nothing takes an agent off a key or an own sign-in here: one that would change nothing is on it already.
    on: account
      ? onIt
      : new Set([...onIt, ...[...into.values()].filter((r) => r.status === "same").map((r) => r.agentId)]),
    into,
    out,
    releases: account !== null,
    // Until the previews are here nobody is checked: a count of the few already known would be wrong.
    start: loading ? "none" : (o.start ?? "none"),
    idle: new Set(
      shown.filter((a) => aiStateOf(status.data, a.id) === "no_ai" || (a === hand && handIdle)).map((a) => a.id),
    ),
    picked: loading ? null : picked,
  });
  const { added, removed } = whoChanges(rows);

  const refetch = () => {
    for (const k of aiLists(orgId)) void qc.invalidateQueries({ queryKey: k });
  };

  const save = async (): Promise<WhoSaved> => {
    if (!setup) return { changed: 0, missed: 0, undo: null };
    setSaving(true);
    try {
      const isMine = (id: string) => (handMine || handKey) && id === hand?.id;
      const adds = added.filter((id) => !isMine(id));
      const outs = removed.filter((id) => !isMine(id));
      // Off its workspace AI's account, the viewer's own choice of it goes too.
      const handTurns =
        [...added, ...removed].some(isMine) || (handShared && handOn && !!hand && removed.includes(hand.id));
      const done = adds.length ? await api.agents.applySetup(orgId, { setup, agentIds: adds }) : [];
      const gone =
        account && outs.length ? (await api.machines.releaseAccountAgents(orgId, account.id, outs)).results : [];
      const handWas = mineBefore(mine.data);
      const sharedWas = shared.data;
      let handDone = false;
      let refused: unknown;
      if (handTurns && hand) {
        const turn = key
          ? rightHandOnKey(api, orgId, hand, key, models.data?.models ?? [])
          : account &&
            api.agents.setBrain(
              orgId,
              hand.id,
              handOn ? { scope: "mine", brain: "model" } : { scope: "mine", brain: account.kind, account: account.id },
            );
        handDone = await Promise.resolve(turn).then(
          () => true,
          (e) => {
            refused = e;
            return false;
          },
        );
      }
      const moved = gone.filter((r) => r.status === "moved");
      const changed = new Set([
        ...done.filter((r) => r.status !== "skipped" && !r.keeps).map((r) => r.agentId),
        ...moved.map((r) => r.agentId),
        ...(handDone && hand ? [hand.id] : []),
      ]).size;
      const back = setupsBefore([...done, ...moved]);
      // An older server says no `before` for those it took off: they go back onto the account.
      const older = moved.filter((r) => !r.before).map((r) => r.agentId);
      const undo = async (): Promise<AgentsBulkResult> => {
        const r: AgentsBulkResult =
          back.length > 0 ? await bulk.mutateAsync({ type: "setups", changes: back }) : { done: [], failed: [] };
        const also = async (ids: string[], run: () => Promise<readonly string[]>) => {
          if (ids.length === 0) return;
          try {
            const failed = new Set(await run());
            for (const id of ids) (failed.has(id) ? r.failed : r.done).push(id);
          } catch (e) {
            r.failed.push(...ids);
            r.error ??= e;
          }
        };
        await also(older, async () =>
          (await api.agents.applySetup(orgId, { setup, agentIds: older }))
            .filter((x) => x.status === "skipped")
            .map((x) => x.agentId),
        );
        if (handDone && hand)
          await also([hand.id], async () => {
            if (key && sharedWas) {
              const { brain, account: was, keyId } = sharedWas;
              const own = keyId && keyId !== hub?.keys.find((k) => k.isDefault)?.id ? keyId : null;
              await api.agents.update(orgId, hand.id, { credentialId: own, model: hand.model });
              if (brain !== "model")
                await api.agents.setBrain(orgId, hand.id, {
                  scope: "workspace",
                  brain,
                  account: was,
                  model: sharedWas.model,
                });
            }
            await api.agents.setBrain(orgId, hand.id, handWas);
            return [];
          });
        refetch();
        return r;
      };
      refetch();
      return {
        changed,
        missed: added.length + removed.length - changed,
        refused,
        one: added.length + removed.length === 1 ? rows.find((r) => r.agent.id === added[0])?.agent.name : undefined,
        undo: back.length > 0 || older.length > 0 || handDone ? undo : null,
      };
    } finally {
      setSaving(false);
    }
  };

  return {
    ai,
    rows,
    loading,
    /** It isn't there (removed meanwhile, or an older server lists none). */
    missing: on && !finding && !fetching && !ai,
    error: preview.error ?? release.error ?? agents.error ?? null,
    /** Asks again for what the list is made of, after a failure. */
    retry: () => {
      void refetchHub();
      void agents.refetch();
      if (off.length > 0 && setup) void preview.refetch();
      if (onIds.length > 0) void release.refetch();
    },
    added,
    removed,
    saving,
    toggle: (id: string, checked: boolean) => {
      const next = new Set(rows.filter((r) => r.checked).map((r) => r.agent.id));
      if (checked) next.add(id);
      else next.delete(id);
      setPicked(next);
    },
    /** Whose AI this is for the team's right hand (`whoLine`): the viewer's own, or whoever has none. Both: any's. */
    hand: handMine ? ("mine" as const) : key || (handShared && !handOn) ? ("rest" as const) : undefined,
    all: (visible: readonly WhoRow[]) => whoAll(visible),
    setAll: (visible: readonly WhoRow[], checked: boolean) => setPicked(whoSetAll(rows, visible, checked)),
    save,
  };
}

export type WhoUses = ReturnType<typeof useWhoUses>;
