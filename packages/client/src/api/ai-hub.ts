import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import {
  type AiChoice,
  type AiChoiceRow,
  type AiChoiceTarget,
  aiChoiceBrainInput,
  aiChoiceEfforts,
  aiChoiceModels,
  aiChoiceOf,
  aiChoiceRows,
  aiChoiceSetup,
} from "../lib/ai-choice";
import type { EffortLevel } from "../lib/brain-advanced";
import type { ModelRow } from "../lib/brain-picker";
import { useApi } from "./context";
import { aiLists, keys } from "./keys";
import { useMissionBrain, useSetMissionBrain } from "./missions";
import {
  useAgentBrain,
  useAgents,
  useAiAccounts,
  useBrainMachines,
  useMe,
  useModels,
  useNewAgentSetup,
  useSettings,
  useUpdateSettings,
} from "./queries";
import type { AccountPermissions, AgentSetupResult, AiAccounts, BrainOption } from "./types";

/**
 * "Contas de IA" as one view (`GET …/ai-accounts`'s `hub`): every plan account on the workspace's computers with the
 * viewer's rights, the API keys, the order of use and the API-key switch. `hub` null: still loading, or an older server.
 */
export function useAiHub(orgId: string, enabled = true) {
  const query = useAiAccounts(orgId, enabled);
  return {
    hub: query.data?.hub ?? null,
    loading: query.isLoading,
    fetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
  };
}

/**
 * An account's Gerenciar, Usar em agentes and Atender todos. Agents moved off it change their "Quem pensa", so those
 * and the order refetch too.
 */
export function useSetAccountPermissions(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, permissions }: { accountId: string; permissions: Partial<AccountPermissions> }) =>
      api.machines.setAccountPermissions(orgId, accountId, permissions),
    onSuccess: (saved, { accountId }) => {
      qc.setQueryData<AiAccounts>(keys.aiAccounts(orgId), (old) =>
        old?.hub
          ? {
              ...old,
              hub: {
                ...old.hub,
                accounts: old.hub.accounts.map((a) =>
                  a.id === accountId || a.sameAs === accountId ? { ...a, permissions: saved.permissions } : a,
                ),
              },
            }
          : old,
      );
      void qc.invalidateQueries({ queryKey: keys.aiAccounts(orgId) });
      // Whom its agents answer (`brain.planOwnerOnly`) rides on the agents list.
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      if (saved.agentIds.length > 0) void qc.invalidateQueries({ queryKey: keys.agentPages(orgId) });
    },
  });
}

/**
 * "Usar créditos do ChatGPT" on a ChatGPT plan (`accountId`) or a computer's own sign-in (`machineId`): its owner's
 * switch, off by default. The meters' "Usando os créditos" rides on the usage views, so those refetch too.
 */
export function useSetPlanCredits(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ target, on }: { target: { accountId: string } | { machineId: string }; on: boolean }) =>
      api.machines.setPlanCredits(orgId, target, on),
    onSuccess: ({ on }, { target }) => {
      if ("accountId" in target)
        qc.setQueryData<AiAccounts>(keys.aiAccounts(orgId), (old) =>
          old?.hub
            ? {
                ...old,
                hub: {
                  ...old.hub,
                  accounts: old.hub.accounts.map((a) =>
                    a.id === target.accountId || a.sameAs === target.accountId ? { ...a, creditsOn: on } : a,
                  ),
                },
              }
            : old,
        );
      for (const key of [keys.aiAccounts(orgId), keys.planUsage(orgId), keys.agents(orgId)])
        void qc.invalidateQueries({ queryKey: key });
    },
  });
}

/** "Continuar com a chave de API quando todos os planos estiverem no limite" (admins). */
export function useSetKeyFallback(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => api.machines.setKeyFallback(orgId, on),
    onSuccess: ({ on }) => {
      qc.setQueryData<AiAccounts>(keys.aiAccounts(orgId), (old) =>
        old?.hub ? { ...old, hub: { ...old.hub, keyFallback: on } } : old,
      );
      qc.setQueryData<{ keyFallback?: boolean }>(keys.accountOrder(orgId), (old) =>
        old ? { ...old, keyFallback: on } : old,
      );
    },
  });
}

/** What `useAiChoice` gives a picker. */
export interface AiChoiceState {
  target: AiChoiceTarget;
  /** The "Conta" select's options, grouped (`AiChoiceRow.group`) and in order; dimmed ones say why. */
  rows: AiChoiceRow[];
  /** What the target thinks with now; null: nothing yet (a new agent, several agents). */
  current: AiChoice | null;
  /** The row of `current`. */
  selected: AiChoiceRow | null;
  /** The "Modelo" select for a row, worded with the app's `t`. */
  models: (row: AiChoiceRow, t: TFunction) => ModelRow[];
  /** The list that names a row's models is on its way: until then its model has only an id, which no picker shows. */
  naming: (row: AiChoiceRow) => boolean;
  /** The "Esforço" select for a row on `model` (as the choice stores it). */
  efforts: (row: AiChoiceRow, model: string | null | undefined) => readonly EffortLevel[];
  /** The choice a row makes (its model and effort kept while the brain stays). */
  choose: (row: AiChoiceRow) => AiChoice;
  /**
   * Saves a choice for the target. `newAgent`: nothing is saved, the caller applies it once the agent exists.
   * `agents`: each agent's result (`preview`: what it would do, nothing kept).
   */
  save: (choice: AiChoice, options?: { preview?: boolean }) => Promise<AgentSetupResult[] | null>;
  saving: boolean;
  loading: boolean;
  /** The caller may change it (an agent's owner or who manages it; a mission before Start). */
  canEdit: boolean;
  /**
   * Where the row thinks, its commands are held only in part (Codex on Windows without MXC, `BrainOption.sandbox`).
   * Never for Lodi: its turns run no commands.
   */
  sandboxPartial: (row: AiChoiceRow) => boolean;
}

const agentId = (t: AiChoiceTarget) => (t.kind === "agent" || t.kind === "lodi" ? t.agentId : "");
const missionId = (t: AiChoiceTarget) => (t.kind === "mission" ? t.missionId : null);

/**
 * The one "Quem pensa" choice for any target: an agent, Lodi (`mine`, with "A do workspace" first, or `workspace`), a
 * new agent, a mission, several agents ("Usar em outros agentes") or an Automático tier. Built from `useAiHub` and the
 * target's own view; `save` goes where each target's choice is kept.
 */
export function useAiChoice(orgId: string, target: AiChoiceTarget): AiChoiceState {
  const api = useApi();
  const qc = useQueryClient();
  const me = useMe();
  const { hub, loading } = useAiHub(orgId);
  const viewerId = me.data?.user.id ?? "";
  const brainTarget = target.kind === "agent" || target.kind === "lodi";
  const brain = useAgentBrain(
    orgId,
    agentId(target),
    brainTarget,
    false,
    target.kind === "lodi" ? target.scope : undefined,
  );
  const machines = useBrainMachines(orgId);
  const newSetup = useNewAgentSetup(orgId, target.kind === "newAgent");
  const mission = useMissionBrain(orgId, missionId(target), target.kind === "mission");
  const setMission = useSetMissionBrain(orgId, missionId(target) ?? "");
  const settings = useSettings(orgId);
  const updateSettings = useUpdateSettings(orgId);
  const models = useModels();
  // On the API an agent's model is its own field, which its brain's view leaves out.
  const listed = useAgents(orgId, target.kind === "agent").data;

  const current = currentOf(target, {
    brain: brain.data,
    newSetup: newSetup.data,
    mission: mission.data,
    autoModels: settings.data?.autoModels,
    ...(target.kind === "agent" ? { apiModel: listed?.find((a) => a.id === target.agentId)?.model } : {}),
  });
  const view = brain.data;
  const rows = aiChoiceRows(hub, {
    target,
    viewerId,
    current,
    // An agent's plan thinks on its computer; Lodi's on any.
    ...(target.kind === "agent" ? { machineId: view?.computer?.machineId ?? null } : {}),
    ...(target.kind === "agent" && view
      ? { usable: new Set(view.accounts.filter((a) => a.usable ?? a.serves !== "owner").map((a) => a.id)) }
      : {}),
    ...(mission.data ? { brains: mission.data.options } : {}),
  });
  const optionsFor = (row: AiChoiceRow): BrainOption[] => {
    if (target.kind === "mission") return mission.data?.options ?? [];
    if (target.kind === "agent" && view) return view.options;
    const machineId = row.account?.machineId;
    return machines.data?.find((m) => m.machineId === machineId)?.options ?? view?.options ?? [];
  };
  const catalog = models.data?.models ?? [];

  const mutation = useMutation({
    mutationFn: async ({ choice, preview }: { choice: AiChoice; preview?: boolean }) => {
      switch (target.kind) {
        case "agent":
        case "lodi": {
          const scope = target.kind === "lodi" ? target.scope : undefined;
          // On the API the model is the agent's own field (`…/brain` refuses one for the API brain); a person's own
          // Lodi on the API is the workspace's, whose model isn't theirs to change.
          if (choice.brain === "model") {
            const { model, ...rest } = choice;
            const modelChanged = !!model && model !== current?.model;
            const fields = {
              ...(choice.key !== undefined ? { credentialId: choice.key } : {}),
              ...(model && (choice.key !== undefined || modelChanged) ? { model } : {}),
            };
            if (scope !== "mine" && Object.keys(fields).length > 0)
              await api.agents.update(orgId, target.agentId, fields);
            await api.agents.setBrain(orgId, target.agentId, aiChoiceBrainInput(rest, scope));
            return null;
          }
          await api.agents.setBrain(orgId, target.agentId, aiChoiceBrainInput(choice, scope));
          return null;
        }
        case "mission":
          // Its brain stays what it follows (the executor) unless another was picked.
          await setMission.mutateAsync({
            ...(choice.brain !== current?.brain ? { brain: choice.brain } : {}),
            model: choice.model ?? null,
          });
          return null;
        case "agents":
          return api.agents.applySetup(orgId, {
            setup: aiChoiceSetup(choice),
            agentIds: [...target.agentIds],
            ...(preview ? { preview } : {}),
          });
        case "autoTier": {
          const all = settings.data?.autoModels ?? {};
          await updateSettings.mutateAsync({
            autoModels: {
              ...all,
              [target.provider]: { ...all[target.provider], [target.tier]: choice.model ?? undefined },
            },
          });
          return null;
        }
        case "newAgent":
          return null;
      }
    },
    onSuccess: () => {
      for (const key of brainTarget || target.kind === "agents" ? aiLists(orgId) : [keys.aiAccounts(orgId)])
        void qc.invalidateQueries({ queryKey: key });
    },
  });

  return {
    target,
    rows,
    current,
    selected: rows.find((r) => r.selected) ?? null,
    models: (row, t) => aiChoiceModels(t, row, { current, options: optionsFor(row), models: catalog }),
    // A plan's from its computer (an agent's own view, a mission's, already have it), a key's from the catalog.
    naming: (row) =>
      row.type === "key"
        ? models.isLoading
        : (target.kind === "agents" || target.kind === "newAgent") && machines.isLoading,
    efforts: (row, model) => aiChoiceEfforts(row, model, optionsFor(row), catalog),
    choose: (row) => aiChoiceOf(row, current),
    save: (choice, options) => mutation.mutateAsync({ choice, ...(options?.preview ? { preview: true } : {}) }),
    saving: mutation.isPending,
    loading:
      loading ||
      (brainTarget && brain.isLoading) ||
      (target.kind === "mission" && mission.isLoading) ||
      (target.kind === "newAgent" && newSetup.isLoading),
    canEdit:
      target.kind === "mission" ? (mission.data?.canSetModel ?? false) : brainTarget ? (view?.canEdit ?? false) : true,
    sandboxPartial: (row) =>
      target.kind !== "lodi" && optionsFor(row).find((o) => o.kind === row.brain)?.sandbox === "partial",
  };
}

/** What a target thinks with now, as its own view says it. */
export function currentOf(
  target: AiChoiceTarget,
  from: {
    brain?: {
      brain: AiChoice["brain"];
      account: string | null;
      model: string | null;
      apiModel?: string | null;
      effort: AiChoice["effort"];
      computer: { machineId: string } | null;
      keyId?: string | null;
    };
    newSetup?: {
      brain: AiChoice["brain"];
      model: string | null;
      key: string | null;
      account?: { id: string } | null;
      computer?: { machineId: string };
      effort?: AiChoice["effort"];
    } | null;
    mission?: { effectiveBrain: AiChoice["brain"]; effectiveModel: string | null };
    autoModels?: Partial<Record<string, Partial<Record<string, string>>>>;
    /** An agent's own model, what it thinks with on the API (its brain's view says null there). */
    apiModel?: string | undefined;
  },
): AiChoice | null {
  switch (target.kind) {
    case "agent":
    case "lodi": {
      const b = from.brain;
      if (!b) return null;
      return {
        brain: b.brain,
        account: b.brain === "model" ? null : b.account,
        machineId: b.computer?.machineId ?? null,
        model: b.brain === "model" ? (b.apiModel ?? from.apiModel ?? b.model) : b.model,
        effort: b.effort,
        ...(b.brain === "model" && b.keyId ? { usesKey: b.keyId } : {}),
      };
    }
    case "newAgent": {
      const s = from.newSetup;
      if (!s) return null;
      return {
        brain: s.brain,
        key: s.key,
        account: s.account?.id ?? null,
        machineId: s.computer?.machineId ?? null,
        model: s.model,
        ...(s.effort !== undefined ? { effort: s.effort } : {}),
      };
    }
    case "mission":
      return from.mission ? { brain: from.mission.effectiveBrain, model: from.mission.effectiveModel } : null;
    case "autoTier": {
      const model = from.autoModels?.[target.provider]?.[target.tier];
      return { brain: "model", model: model ?? null };
    }
    case "agents":
      return null;
  }
}
