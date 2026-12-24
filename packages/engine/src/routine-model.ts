import { and, type Database, type Executor, eq, schema } from "@agenteschat/db";
import {
  AUTO_MODEL,
  isAutoModel,
  modelInfo,
  modelLabelOf,
  parseCustomModel,
  pricedModelOf,
  type TokenPrices,
} from "@agenteschat/providers";
import { planModel, planModelValue, planOf } from "@agenteschat/providers/plans";
import type { Agent } from "./agents";
import { autoLine } from "./auto-model";
import { type BrainOption, brainModelLabel, brainOf, brainOptions, normalizeBrainModel } from "./brain-settings";
import type { BrainKind } from "./brains/types";
import { modelInfoFor, pickerModels } from "./credentials";
import { ValidationError } from "./errors";
import { getMachine } from "./machines";
import { isRightHand } from "./right-hand";
import { type RoutineModel, withRoutineModel } from "./routine-brief";

/*
 * A routine's own model (ADR 0331): its runs think with it in place of the agent's, on the same brain, account and
 * key, so a check that repeats all day can cost less than the agent's conversations. `routines.model` keeps it with
 * the brain it was picked for; the brief carries it to the run (`RoutineBrief.model`).
 */

type Thinker = Pick<Agent, "orgId" | "brain" | "brainModel" | "model" | "credentialId">;

/** Whose models an API agent's key calls: a provider's, or one endpoint's of the workspace (ADR 0146). */
interface ApiLine {
  provider: string | null;
  endpointKey: string | null;
}

async function apiLine(db: Executor, agent: Pick<Thinker, "orgId" | "model" | "credentialId">): Promise<ApiLine> {
  if (isAutoModel(agent.model)) {
    const { provider, endpoint } = await autoLine(db, agent);
    return { provider, endpointKey: endpoint?.credentialId ?? null };
  }
  const info = await modelInfoFor(db, agent.model, agent.orgId);
  return { provider: info?.provider ?? null, endpointKey: parseCustomModel(agent.model)?.credentialId ?? null };
}

/** Whether the agent's key calls this model: another maker's (or another endpoint's) needs another key. */
async function keyCalls(db: Executor, agent: Pick<Thinker, "orgId" | "model" | "credentialId">, model: string) {
  if (isAutoModel(model)) return true;
  const [line, info] = await Promise.all([apiLine(db, agent), modelInfoFor(db, model, agent.orgId)]);
  return (
    info !== undefined &&
    info.provider === line.provider &&
    (parseCustomModel(model)?.credentialId ?? null) === line.endpointKey
  );
}

/**
 * The agent as a routine's run thinks: with the routine's model while it still means something to it (the brain it was
 * picked for, a model the agent's key calls), else as it is.
 */
export async function routineThinker<A extends Thinker & Pick<Agent, "brainEffort">>(
  db: Executor,
  agent: A,
  own: RoutineModel | null | undefined,
): Promise<A> {
  if (own?.brain === "model" && brainOf(agent.brain) === "model" && !(await keyCalls(db, agent, own.model)))
    return agent;
  return withRoutineModel(agent, own);
}

/**
 * A model picked for a routine, as stored (null: its agent's). `thinker`: the agent as its brain sees it
 * (`thinkingAgent`), whose brain, computer and key it runs on.
 */
export async function normalizeRoutineModel(
  db: Database,
  thinker: Agent,
  value: string | null,
  stored: RoutineModel | null,
): Promise<RoutineModel | null> {
  const model = value?.trim();
  if (!model) return null;
  const brain = brainOf(thinker.brain);
  if (isAutoModel(model)) return { brain, model: AUTO_MODEL };
  if (brain !== "model") {
    const machine = thinker.machineId ? ((await getMachine(db, thinker.orgId, thinker.machineId)) ?? null) : null;
    const kept = stored?.brain === brain ? stored.model : null;
    const chosen = normalizeBrainModel(brain, model, kept, machine);
    return chosen ? { brain, model: chosen } : null;
  }
  if (!(await keyCalls(db, thinker, model)))
    throw new ValidationError("Choose auto or one of the models the agent's key calls", "brain.invalid_model");
  return { brain, model };
}

/**
 * The model a routine's runs think with, for whoever reads it (`RoutineView.model`), by its name ("Sonnet 5.5"; null
 * for Automático, which the apps word); null while its agent's is used. The right hand's is as stored: whose AI it
 * thinks with is known only as it fires.
 */
export async function routineModelShown(
  db: Executor,
  agent: Pick<Thinker, "orgId" | "brain" | "model" | "credentialId"> & { builtin?: string | null },
  own: RoutineModel | null,
  provider?: string | null,
): Promise<{ value: string; label: string | null } | null> {
  if (!own) return null;
  if (!isRightHand(agent)) {
    if (brainOf(agent.brain) !== own.brain) return null;
    if (own.brain === "model" && !(await keyCalls(db, agent, own.model))) return null;
  }
  if (isAutoModel(own.model)) return { value: own.model, label: null };
  const label =
    own.brain === "model"
      ? ((await modelInfoFor(db, own.model, agent.orgId))?.label ?? modelLabelOf(own.model))
      : brainModelLabel(own.brain as BrainKind, own.model, provider);
  return { value: own.model, label };
}

/** What a routine may think with, for whoever changes it (`GET …/routines/{id}/model`). */
export interface RoutineModelView {
  /** What its runs think on: the agent's own brain, which a routine never changes. */
  brain: BrainKind;
  /** The agent's: `auto`, a model, or null for its brain's default. */
  agentModel: string | null;
  /** A computer brain's models there; empty on the API, whose models are the catalog's of `provider`. */
  options: BrainOption[];
  /** The coding plan of the agent's account; on the API, whose models its key calls. */
  provider: string | null;
  /** On the API through an endpoint of the workspace: the key its models belong to. */
  endpointKey: string | null;
}

export async function routineModelView(
  db: Database,
  thinker: Agent,
  stored: RoutineModel | null,
): Promise<RoutineModelView> {
  const brain = brainOf(thinker.brain);
  if (brain === "model") return { brain, agentModel: thinker.model, options: [], ...(await apiLine(db, thinker)) };
  const { machineAccounts } = schema;
  const [machine, [account]] = await Promise.all([
    thinker.machineId ? getMachine(db, thinker.orgId, thinker.machineId) : undefined,
    thinker.brainAccountId
      ? db
          .select({ provider: machineAccounts.provider })
          .from(machineAccounts)
          .where(and(eq(machineAccounts.orgId, thinker.orgId), eq(machineAccounts.id, thinker.brainAccountId)))
      : [],
  ]);
  const current = stored?.brain === brain ? stored.model : thinker.brainModel;
  return {
    brain,
    agentModel: thinker.brainModel,
    options: brainOptions(machine ?? null, { current }).filter((o) => o.kind === brain),
    provider: account?.provider ?? null,
    endpointKey: null,
  };
}

/** A model a routine may think with, as an agent words it in the chat. */
export interface RoutineModelOffer {
  /** What the routine stores. */
  value: string;
  label: string;
  /** The model an alias runs, which a person may name instead. */
  modelId?: string;
  /** Its price per token against the agent's model's (0.5: half); null where either has no known price. */
  ratio: number | null;
}

export interface RoutineModelOffers {
  /** The agent's own model by its name; null on Automático and on its CLI's own default. */
  agents: string | null;
  /** The agent is on Automático, which already picks one for each run. */
  auto: boolean;
  offers: RoutineModelOffer[];
}

/** One figure to compare two models by: a run reads far more than it writes. */
const weigh = (p: TokenPrices | undefined) => (p && p.input + p.output > 0 ? 4 * p.input + p.output : null);

const weightOf = (model: string) => {
  const row = pricedModelOf(model);
  return weigh(row ? modelInfo(row.id)?.prices : undefined);
};

/** The models of a routine's view (`routineModelView`), each with its price against the agent's. */
export async function routineModelOffers(
  db: Executor,
  orgId: string,
  view: RoutineModelView,
): Promise<RoutineModelOffers> {
  const option = view.options[0];
  const plan = view.brain === "claude_code" ? planOf(view.provider) : undefined;
  const models: (Omit<RoutineModelOffer, "ratio"> & { weight: number | null })[] =
    view.brain === "model"
      ? (await pickerModels(db, [orgId]))
          .filter(([id, m]) =>
            view.endpointKey
              ? parseCustomModel(id)?.credentialId === view.endpointKey
              : m.provider === view.provider && m.pick !== false,
          )
          .map(([id, m]) => ({ value: id, label: m.label.replace(/^Claude /, ""), weight: weigh(m.prices) }))
      : plan
        ? plan.claudeCode.models.map((m) => ({
            value: planModelValue(m),
            label: m.label,
            modelId: m.id,
            weight: weightOf(m.id),
          }))
        : (option?.models ?? []).map((m) => ({
            value: m.value,
            label: m.label,
            ...(m.modelId ? { modelId: m.modelId } : {}),
            weight: weightOf(m.modelId ?? m.value),
          }));
  const chosen = view.agentModel ?? option?.defaultModel ?? null;
  const auto = isAutoModel(chosen);
  // On a coding plan an alias runs the plan's own model for it, `sonnet`'s where it has none.
  const current = plan && !auto ? planModelValue(planModel(plan, chosen)) : chosen;
  const own = models.find((m) => m.value === current || m.modelId === current);
  const base = auto ? null : (own?.weight ?? (current ? weightOf(current) : null));
  const label = own?.label ?? (view.brain === "model" ? null : brainModelLabel(view.brain, current, view.provider));
  return {
    agents: auto || !current ? null : (label ?? modelLabelOf(current)),
    auto,
    offers: models.map(({ weight, ...m }) => ({ ...m, ratio: weight !== null && base ? weight / base : null })),
  };
}

/** A price this close to the agent's saves nothing worth a question. */
const LIGHTER_BELOW = 0.85;

/** The models worth suggesting in place of the agent's, the closest to it first: one per price, the newest. */
export function lighterModels({ offers }: RoutineModelOffers): RoutineModelOffer[] {
  const prices = new Set<number>();
  return offers
    .filter((m): m is RoutineModelOffer & { ratio: number } => m.ratio !== null && m.ratio < LIGHTER_BELOW)
    .filter((m) => !prices.has(m.ratio) && prices.add(m.ratio))
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, 4);
}

/** "Claude Sonnet 5.5", "claude-sonnet-5-5" and "Sonnet 5.5" alike. */
const nameKey = (name: string) =>
  name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && w !== "claude")
    .join("-");

/** The models a name says: the one it is exactly, else every one it is part of ("sonnet" with two of them listed). */
export function modelsNamed(offers: readonly RoutineModelOffer[], name: string): RoutineModelOffer[] {
  const wanted = nameKey(name);
  if (!wanted) return [];
  const keysOf = (m: RoutineModelOffer) => [m.value, m.label, m.modelId ?? ""].map(nameKey);
  const exact = offers.find((m) => keysOf(m).includes(wanted));
  return exact ? [exact] : offers.filter((m) => keysOf(m).some((k) => `-${k}-`.includes(`-${wanted}-`)));
}
