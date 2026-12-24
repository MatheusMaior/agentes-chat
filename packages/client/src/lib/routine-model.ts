import type { TFunction } from "i18next";
import type { AgentBrain, Model, Routine, RoutineModelView } from "../api/types";
import { apiKeyModels } from "./ai-choice";
import { type ModelRow, modelRows } from "./brain-picker";
import { planOf } from "./plans";
import { isAuto } from "./providers";

/*
 * "Modelo" of a routine (ADR 0331), web and phone alike: its agent's, or one of its own among what the agent's AI
 * offers.
 */

/** The row that keeps the agent's model (never sent: a routine without a model of its own sends null). */
export const AGENTS_MODEL = "agent";

type OfRoutine = Pick<Routine, "model" | "canManage" | "target">;

/** Where a routine's page shows its model: to who may change it, and to anyone while it has one of its own. */
export const routineModelSeen = (r: OfRoutine) =>
  r.model !== undefined &&
  (r.canManage || r.model !== null) &&
  // A plain reminder is a message at a time: nothing thinks.
  !(r.target.type === "conversation" && r.target.reminder === true);

/** What it thinks with, in words ("Sonnet 5.5", "Automático", "O mesmo de Clara"). */
export const routineModelText = (t: TFunction, r: Pick<Routine, "model">, agent: string) =>
  r.model
    ? isAuto(r.model.value)
      ? t("brain.auto.label")
      : (r.model.label ?? r.model.value)
    : t("routines.model.agents", { name: agent });

/** The model a pick saves (`PATCH …/routines/{id}`). */
export const pickedRoutineModel = (value: string) => (value === AGENTS_MODEL ? null : value);

/**
 * The list, one row checked: the agent's (with which one that is), Automático, then the models of the agent's AI.
 * `view` undefined while it loads: only the row in use.
 */
export function routineModelRows(
  t: TFunction,
  r: Pick<Routine, "model">,
  agent: string,
  view: RoutineModelView | undefined,
  catalog: readonly Model[],
): ModelRow[] {
  const own = r.model ?? null;
  const same = { value: AGENTS_MODEL, label: t("routines.model.agents", { name: agent }), checked: !own };
  const inUse = own ? [{ value: own.value, label: routineModelText(t, r, agent), checked: true }] : [];
  if (!view) return own ? inUse : [same];
  const offered = (model: string | null) => modelsOf(t, view, model, catalog);
  const agents = offered(view.agentModel).find((m) => m.checked)?.label;
  const rows = offered(own?.value ?? null).map((m) => (own ? m : { ...m, checked: false }));
  return [
    { ...same, ...(agents ? { sub: agents } : {}) },
    ...rows,
    // One its AI no longer lists stays, checked, until another is picked.
    ...(own && !rows.some((m) => m.checked) ? inUse : []),
  ];
}

function modelsOf(t: TFunction, view: RoutineModelView, model: string | null, catalog: readonly Model[]): ModelRow[] {
  if (view.brain === "model")
    return apiKeyModels(t, { provider: view.provider, endpointKey: view.endpointKey }, model, catalog);
  const account = view.provider ? "account" : null;
  return modelRows(
    t,
    {
      brain: view.brain,
      effectiveModel: model,
      options: view.options,
      account,
      accounts: (account ? [{ id: account, provider: view.provider }] : []) as AgentBrain["accounts"],
    },
    planOf(view.provider),
  );
}
