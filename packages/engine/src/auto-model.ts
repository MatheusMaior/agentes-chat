import { and, type Database, desc, type Executor, eq, isNull, schema } from "@agenteschat/db";
import {
  endpointModelId,
  isAutoModel,
  MODEL_TIERS,
  type ModelTier,
  modelForTier,
  modelInfo,
  parseCustomModel,
} from "@agenteschat/providers";
import type { Agent } from "./agents";
import { agentBrainSummaries, brainOf, CLAUDE_CODE_MODELS } from "./brain-settings";
import type { BrainPlan } from "./brains/select";
import type { BrainKind } from "./brains/types";
import { caches } from "./cache";
import { defaultCredentials, usableCredentialRow } from "./credentials";
import { cutText } from "./format";
import type { Judge, JudgeGroup } from "./judge";
import { missionOfThread } from "./missions";
import { isRightHand } from "./right-hand";
import { orgModelProvider } from "./router";
import type { PreviousRun } from "./tool-loading";

/**
 * "Automático": an agent whose model (or effort) is `auto` gets them
 * picked per run. Before the first model call the judge reads the task and
 * answers two choices, the model tier (small, medium, large) and the effort
 * (low, medium, high); this module maps that one decision onto the brain the
 * run thinks with, the same way for all of them: the API model from the
 * catalog (Haiku, Sonnet, Opus; the OpenAI line when the agent's key is
 * OpenAI's), Claude Code's aliases, Codex's models. Auto never changes the
 * brain (API ↔ computer), never grants anything, and never blocks a run: no
 * answer in time is the medium tier with medium effort. The choice is kept on
 * the run's transcript (`autoModel`), so a run resumed after an approval or a
 * wait thinks with the same model; a new run decides again.
 */

export type AutoEffort = "low" | "medium" | "high";
export const AUTO_EFFORTS: readonly AutoEffort[] = ["low", "medium", "high"];

/**
 * The judge answers within this (or until the run's context is built, when later), or the run starts on the medium
 * tier with medium effort.
 */
export const AUTO_MODEL_TIMEOUT_MS = 800;

export const AUTO_SOURCES = ["judge", "timeout", "error", "none", "kept", "conversation"] as const;

/** What the judge decided for a run (or why it fell back). */
export interface AutoChoice {
  tier: ModelTier;
  effort: AutoEffort;
  /** One line, for the run's `context` step. */
  reason: string;
  /**
   * "judge", or why it is medium/medium ("timeout", "error", "none": no judge, "kept": resumed without one), or
   * "conversation": the previous run's here, kept (`keptAutoChoice`).
   */
  source: (typeof AUTO_SOURCES)[number];
  /** The judge's probability for `tier`, where it gave one. */
  tierP?: number;
  /** The judge's probability for `effort`, where it gave one and its pick stood. */
  effortP?: number;
  /** When the judge chose what this run thinks with (ms): a kept choice carries its run's (`keptAutoChoice`). */
  chosenAt?: number;
}

/** Kept on the transcript: the choice and the API model it mapped to (stable if the keys change mid-run). */
export interface AutoModelRecord extends AutoChoice {
  apiModel?: string;
}

/** What a run that couldn't ask thinks with: the everyday model, ordinary effort. */
export function fallbackChoice(source: Exclude<AutoChoice["source"], "judge" | "conversation">): AutoChoice {
  const why: Record<typeof source, string> = {
    timeout: "The judge didn't answer in time",
    error: "The judge failed",
    none: "No judge on this server",
    kept: "Resumed without a choice",
  };
  return { tier: "medium", effort: "medium", reason: `${why[source]}: medium tier, medium effort.`, source };
}

/** Never the small tier: with a long tool list, the smallest models miss tools they have and give up on the task. */
const ACTING =
  "acting for the person with tools (opening a site, taking a screenshot, clicking or filling in a page, running a command, changing files, sending something)";

/** Never the small tier either: a doubt reads like a short question, yet the answer means checking the work again. */
const CHECKING = 'doubting or questioning an earlier answer or result ("are you sure?", "why did that happen?")';

/** Never the small tier either: a short message that moves work along reads like a quick turn and is not one. */
const GOING_ON =
  'a go-ahead or \'continue\' ("ok", "next", "pode seguir"), the next step of work already under way, setting up, configuring or testing something, or handing work to others and following it';

/** The large tier: what a person publishes or hands a client reads as everyday writing to the judge and is not. */
const CONTENT =
  "writing or revising content for publication or for a client (a post, a caption, a script, a video or design brief, copy)";

/** The large tier too: a short "I didn't like it" reads as everyday work, yet the tier just used fell short. */
const REWORK =
  "redoing work the person rejected, corrected or asked to change, or a brief that says an earlier result was rejected";

const TIER_CRITERIA: Record<ModelTier, string> = {
  small: `A quick, simple turn that only answers: a greeting or thanks, a short factual answer, a status, a yes/no to a plain question. Little reasoning. Never ${GOING_ON}. Never ${CHECKING}. Never ${ACTING}.`,
  medium: `Everyday work: an answer that needs some care, ${ACTING}, ${GOING_ON}, a few tool calls, a summary, an ordinary fix, document or routine check. Never ${CONTENT}. Never ${REWORK}.`,
  large: `Hard or high-stakes work: deep reasoning, a long multi-step task, planning, a subtle bug, writing or reviewing substantial code, ${CONTENT}, ${REWORK}, or a mistake would be costly.`,
};

const EFFORT_CRITERIA: Record<AutoEffort, string> = {
  low: "Answer right away: the task is clear and short.",
  medium: "Think enough for an ordinary task.",
  high: "Think carefully and check the work: the task is hard, ambiguous or long, or the person rejected an earlier result.",
};

const TIER_REASON: Record<ModelTier, string> = {
  small: "a quick, simple turn",
  medium: "everyday work",
  large: "hard or long work",
};

const percent = (p: number | undefined) => (typeof p === "number" ? ` (${Math.round(p * 100)}%)` : "");

/**
 * The tier and effort for a run, in one judge request. Inputs: what the run
 * answers, the last messages, the agent's role, and what kind of run it is (a
 * routine's background work, a mission, a computer brain with code tools).
 * Never throws: without an answer in time it is the medium tier, medium effort.
 */
export async function chooseAutoModel(
  judge: Judge,
  input: {
    orgId: string;
    agentId?: string;
    runId?: string;
    agent: { name: string; role: string; instructions: string };
    message: string;
    /** The latest messages where it answers, oldest first ("person: text"). */
    recent: string[];
    /** Started by a routine (background work, nobody waiting on the answer). */
    routine: boolean;
    /** Part of a mission (its main session works through a plan). */
    mission: boolean;
    /** Thinks on a computer (Claude Code, Codex), with files and a shell. */
    computer: boolean;
    /** It has tools beyond the conversation. */
    tools: boolean;
    timeoutMs?: number;
    /** The judge has until this settles too (the run's context is built): the run waits for it anyway. */
    until?: Promise<void>;
    /** Asked with the run's other start judgments (`JudgeGroup`). */
    group?: JudgeGroup;
    /**
     * The same work every time (a routine's prompt, `routineAutoModel`'s key): a choice the judge made for it stands
     * for a day, unasked.
     */
    cacheKey?: string;
  },
): Promise<AutoChoice> {
  if (!input.cacheKey) return askAutoChoice(judge, input);
  let asked = false;
  const choice = (await caches.routineAutoModel.getOrLoad(
    input.cacheKey,
    () => {
      asked = true;
      return askAutoChoice(judge, input);
    },
    (c) => (c as AutoChoice).source === "judge",
  )) as AutoChoice;
  if (!asked) input.group?.skip("auto_model");
  return choice;
}

async function askAutoChoice(
  judge: Judge,
  input: Omit<Parameters<typeof chooseAutoModel>[1], "cacheKey">,
): Promise<AutoChoice> {
  const about =
    "An AI agent of a team (`agent`) is about to work on `message` (`recent` is what was said before it; `run` says whether a routine started it in the background, whether it is part of a mission, whether it works on a computer with files and a shell, and whether it has tools). Missions, code work, content for publication and redoing rejected work usually need more; greetings and quick questions the least.";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(
      () => void Promise.resolve(input.until).then(() => resolve("timeout")),
      input.timeoutMs ?? AUTO_MODEL_TIMEOUT_MS,
    );
  });
  try {
    const answers = await Promise.race([
      judge.ask({
        orgId: input.orgId,
        agentId: input.agentId,
        runId: input.runId,
        kind: "auto_model",
        ...(input.group ? { group: input.group } : {}),
        state: {
          agent: {
            name: input.agent.name,
            role: input.agent.role,
            instructions: cutText(input.agent.instructions, 1500),
          },
          message: cutText(input.message, 2000),
          recent: input.recent.map((m) => cutText(m, 400)).join("\n"),
          run: {
            started_by_a_routine: input.routine,
            part_of_a_mission: input.mission,
            works_on_a_computer: input.computer,
            has_tools: input.tools,
          },
        },
        questions: {
          tier: {
            type: "choice",
            instructions: `${about} How capable a model does this task need?`,
            criteria: TIER_CRITERIA,
          },
          effort: {
            type: "choice",
            instructions: `${about} How hard should it think before and while answering?`,
            criteria: EFFORT_CRITERIA,
          },
        },
      }),
      timeout,
    ]);
    if (answers === "timeout") return fallbackChoice("timeout");
    const tier = answers.tier?.choice as ModelTier | undefined;
    const effort = answers.effort?.choice as AutoEffort | undefined;
    if (!tier || !MODEL_TIERS.includes(tier) || !effort || !AUTO_EFFORTS.includes(effort)) {
      return fallbackChoice("error");
    }
    const tierP = percent(answers.tier?.probabilities?.[tier]);
    const sure = answers.effort?.probabilities?.[effort];
    const unsureHigh =
      effort === "high" && tier !== "large" && !input.routine && !input.mission && (sure ?? 1) < AUTO_HIGH_P;
    const effortWhy = unsureHigh
      ? `medium effort (high not sure enough${percent(sure)})`
      : `${effort} effort${percent(sure)}`;
    const reason = `${TIER_REASON[tier]}${tierP}; ${effortWhy}.`;
    const p = answers.tier?.probabilities?.[tier];
    return flooredAutoChoice(
      {
        tier,
        effort: unsureHigh ? "medium" : effort,
        reason: reason.charAt(0).toUpperCase() + reason.slice(1),
        source: "judge",
        ...(typeof p === "number" ? { tierP: p } : {}),
        ...(typeof sure === "number" && !unsureHigh ? { effortP: sure } : {}),
      },
      input,
    );
  } catch {
    return fallbackChoice("error");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The small tier only when the judge is this sure of it, else the medium one. A miss there costs a turn that stops at
 * its first step (with a long tool list the smallest models give up on the task); a miss the other way costs a few
 * cents.
 */
export const AUTO_SMALL_P = 0.75;

/**
 * High effort below the large tier only when the judge is this sure of it, else medium, where a person waits on the
 * reply: higher effort thinks longer and makes more tool calls on the same task. Measured in production
 * (2026-11-24 to 26, a person's message on the medium tier): half of the judge's high picks came under 60%, and a
 * reply took a median 32 s at high against 21 s at medium on Claude Code, 52 s against 35 s on Codex. Medium is what
 * Claude's own guidance starts agentic work at on Sonnet 5.5 and Opus 5.5's default. Routines and missions, with
 * nobody waiting, keep the judge's pick, and the large tier keeps its effort.
 */
export const AUTO_HIGH_P = 0.6;

/**
 * The floor under a judged tier: a small one the judge isn't sure of, or one in a mission (its main session works
 * through a plan), runs medium. Every other choice stands.
 */
export function flooredAutoChoice(choice: AutoChoice, run: { mission: boolean }): AutoChoice {
  if (choice.source !== "judge" || choice.tier !== "small") return choice;
  if (!run.mission && (choice.tierP ?? 1) >= AUTO_SMALL_P) return choice;
  const why = run.mission ? "part of a mission" : `small not sure enough${percent(choice.tierP)}`;
  const { tierP: _, ...rest } = choice;
  return { ...rest, tier: "medium", reason: `Everyday work (${why}); ${choice.effort} effort.` };
}

/** How long a conversation keeps its "Automático" choice: the prompt cache's longest life (`cacheTtl` 1h). */
export const AUTO_KEEP_MS = 60 * 60_000;
/** A bigger tier, or more effort on the same tier, replaces the kept choice only when the judge is this sure. */
export const AUTO_UPGRADE_P = 0.6;

/**
 * Within `AUTO_KEEP_MS` of when the judge chose for the agent's earlier run in this conversation (not of that run's
 * end, so a busy conversation asks again every hour), that choice stands: another model or effort reads the whole
 * prompt again uncached. Replaced by a bigger tier, or more effort on the same tier, the judge is sure of, and by a
 * judged small tier (its uncached read costs about what the big tier's cached one does). A small tier is never kept:
 * its prompt is cheap to read again, and it is the tier that falls short. A medium one, less effort or a judge that
 * didn't answer waits for the hour.
 */
export function keptAutoChoice(
  choice: AutoChoice,
  previous: Pick<PreviousRun, "updatedAt" | "autoModel"> | null,
  now = Date.now(),
): AutoChoice {
  const judged = choice.source === "judge" ? { ...choice, chosenAt: now } : choice;
  const kept = previous?.autoModel;
  const tier = kept?.tier as ModelTier;
  const effort = kept?.effort as AutoEffort;
  // A fallback (timeout, error) is no choice the judge made: nothing to keep.
  if (!previous || (kept?.source !== "judge" && kept?.source !== "conversation")) return judged;
  // A choice kept from before `chosenAt` was recorded dates from its run's end.
  const chosenAt = typeof kept.chosenAt === "number" ? kept.chosenAt : previous.updatedAt.getTime();
  if (now - chosenAt >= AUTO_KEEP_MS) return judged;
  if (!MODEL_TIERS.includes(tier) || !AUTO_EFFORTS.includes(effort) || tier === "small") return judged;
  if (choice.source === "judge") {
    if (tier === choice.tier && effort === choice.effort) return judged;
    if (choice.tier === "small") return judged;
    const bigger = MODEL_TIERS.indexOf(choice.tier) > MODEL_TIERS.indexOf(tier);
    if (bigger && (choice.tierP ?? 1) >= AUTO_UPGRADE_P) return judged;
    const harder = choice.tier === tier && AUTO_EFFORTS.indexOf(choice.effort) > AUTO_EFFORTS.indexOf(effort);
    if (harder && (choice.effortP ?? 1) >= AUTO_UPGRADE_P) return judged;
  }
  return {
    tier,
    effort,
    reason: `Kept from the previous run here (asked: ${choice.tier} tier, ${choice.effort} effort).`,
    source: "conversation",
    chosenAt,
  };
}

// ── One decision, mapped per brain ───────────────────────────────────────────

type AutoAgent = Pick<Agent, "model" | "brain" | "brainModel" | "brainEffort"> & { builtin?: string | null };

/**
 * The agent's `auto` API model thinks in a run on `kind`: on the API brain, or as the right hand's stand-in on its key
 * (the only computer brain the API stands in for). A computer brain whose model and effort are both pinned asks nothing.
 */
const autoApiModelFor = (agent: AutoAgent, kind: BrainKind) =>
  isAutoModel(agent.model) && (kind === "model" || isRightHand(agent));

/** The agent's effort is `auto` and it applies to this brain (its own computer brain, like `brainEffortFor`). */
const autoEffortFor = (agent: AutoAgent, kind: BrainKind) =>
  kind !== "model" && brainOf(agent.brain) === kind && isAutoModel(agent.brainEffort);

/** Some setting of the agent is `auto`: the judge is asked early, while the run's context is built. */
export const autoWanted = (agent: AutoAgent) =>
  autoApiModelFor(agent, brainOf(agent.brain)) ||
  (brainOf(agent.brain) !== "model" && (isAutoModel(agent.brainModel) || isAutoModel(agent.brainEffort)));

/** This run needs a choice: its API model, its brain's model or effort. */
export const needsAutoChoice = (agent: AutoAgent, plan: Pick<BrainPlan, "kind" | "model">) =>
  autoApiModelFor(agent, plan.kind) || isAutoModel(plan.model) || autoEffortFor(agent, plan.kind);

/** A computer brain's model for a tier: Claude Code's alias (`haiku`, `sonnet`, `opus`), a Codex model. */
export function brainModelForTier(kind: BrainKind, tier: ModelTier): string | undefined {
  if (kind === "claude_code") {
    const id = modelForTier("anthropic", tier);
    // A tier's model no alias runs yet goes by its full id: Claude Code runs it, where "sonnet" would be another tier.
    return CLAUDE_CODE_MODELS.find((o) => o.modelId === id)?.value ?? id ?? "sonnet";
  }
  if (kind === "codex") return modelForTier("openai", tier) ?? undefined;
  return undefined;
}

/** What auto sets for a run with this plan. */
export interface AutoApplied {
  /** The API model, when the agent's model is `auto`. */
  apiModel?: string;
  /** The computer brain's model, when it is `auto` (undefined with `auto` set: the CLI's default). */
  brainModel?: string;
  /** The effort: the computer brain's when its effort is `auto`, the API's when its model is. */
  effort?: AutoEffort;
}

/** Per provider, the models a workspace chose for Automático's tiers (Settings, ADR 0087). */
export type AutoModels = Record<string, Partial<Record<ModelTier, string>>>;

/** The workspace's own models for Automático's tiers (`organization_settings.auto_models`), cached. */
export async function orgAutoModels(db: Executor, orgId: string): Promise<AutoModels> {
  return (await caches.orgs.getOrLoad(`${orgId}:auto-models`, async () => {
    const [row] = await db
      .select({ autoModels: schema.organizationSettings.autoModels })
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, orgId));
    return row?.autoModels ?? {};
  })) as AutoModels;
}

/**
 * A workspace endpoint's models as Automático reads them (ADR 0146): the credential whose key calls them, and the
 * models its admin chose with each one's last test call (`check`).
 */
export interface AutoEndpoint {
  credentialId: string;
  models: readonly { id: string; check?: "ok" | "no_tools" | "failed" }[];
}

/**
 * The API model for a tier on `provider`'s key: the workspace's own (`tiers`) while it is still on that line, else its
 * line's. A workspace endpoint has no line in the catalog (ADR 0146): one of its own models stands for the tier, since
 * only its key can call them and the Anthropic fallback below would be refused as no AI. Null for a `custom` provider
 * with no endpoint, and for OpenRouter before its list is read: its line is the list, and another provider's model
 * would need another key.
 */
export function autoModelFor(
  provider: string,
  tier: ModelTier,
  tiers?: Partial<Record<ModelTier, string>>,
  endpoint?: AutoEndpoint | null,
): string | null {
  const own = tiers?.[tier];
  // Another provider's (or another endpoint's) model needs another key: only this line's own pick stands.
  const ownHere = own
    ? provider === "custom"
      ? endpoint?.credentialId === parseCustomModel(own)?.credentialId
      : modelInfo(own)?.provider === provider && !modelInfo(own)?.estimated
    : false;
  if (own && ownHere) return own;
  // An endpoint declares no catalog tiers: its one best model answers for every tier.
  if (provider === "custom") return endpoint ? endpointModelId(endpoint.credentialId, endpoint.models) : null;
  return modelForTier(provider, tier) ?? (provider === "openrouter" ? null : modelForTier("anthropic", tier));
}

/**
 * Maps a choice onto the run's brain (the one place that does): the API model
 * for the tier on `provider`'s key (`autoModelFor`), Claude Code's alias,
 * Codex's model, and the effort where the agent left it to auto. The API brain
 * takes the effort when its model is auto (a fixed model keeps the agent's own,
 * `brainEffortFor`). `apiModel` from a resumed run's record wins, so the run keeps its model.
 */
export function autoApplied(
  agent: AutoAgent,
  plan: Pick<BrainPlan, "kind" | "model">,
  choice: Pick<AutoModelRecord, "tier" | "effort" | "apiModel">,
  provider: string,
  tiers?: Partial<Record<ModelTier, string>>,
  endpoint?: AutoEndpoint | null,
): AutoApplied {
  const out: AutoApplied = {};
  if (autoApiModelFor(agent, plan.kind)) {
    const model = choice.apiModel ?? autoModelFor(provider, choice.tier, tiers, endpoint);
    if (model) out.apiModel = model;
  }
  if (plan.kind === "model") {
    if (isAutoModel(agent.model)) out.effort = choice.effort;
    return out;
  }
  if (isAutoModel(plan.model)) {
    const model = brainModelForTier(plan.kind, choice.tier);
    if (model) out.brainModel = model;
  }
  if (autoEffortFor(agent, plan.kind)) out.effort = choice.effort;
  return out;
}

/** The agent and plan a run thinks with: `auto` replaced by what was chosen (the cached agent row is not touched). */
export function withAuto<A extends AutoAgent>(
  agent: A,
  plan: BrainPlan,
  applied: AutoApplied,
): { agent: A; plan: BrainPlan } {
  const next: BrainPlan = { ...plan };
  if (isAutoModel(next.model)) {
    if (applied.brainModel) next.model = applied.brainModel;
    else delete next.model;
  }
  if (applied.effort) next.effort = applied.effort;
  return { agent: applied.apiModel ? { ...agent, model: applied.apiModel } : agent, plan: next };
}

/** The endpoint of a stored key, as Automático maps its tiers onto it; null for any other provider or a key without one. */
const endpointOf = (row: Awaited<ReturnType<typeof usableCredentialRow>>): AutoEndpoint | null => {
  const endpoint = row?.options.endpoint;
  return row?.provider === "custom" && endpoint ? { credentialId: row.id, models: endpoint.models } : null;
};

/**
 * The workspace's endpoint key behind `orgModelProvider`'s `custom` answer, in the order that reads the provider from:
 * its default key, else the newest one it has.
 */
async function orgEndpointKey(db: Executor, orgId: string) {
  const { legacy } = await defaultCredentials(db, orgId);
  const def = legacy ? await usableCredentialRow(db, orgId, legacy) : null;
  // A live default is where `orgModelProvider` read the provider from; a revoked one leaves the newest key.
  if (def) return def.provider === "custom" ? def : null;
  const [newest] = await db
    .select({ id: schema.providerCredentials.id })
    .from(schema.providerCredentials)
    .where(and(eq(schema.providerCredentials.orgId, orgId), isNull(schema.providerCredentials.revokedAt)))
    .orderBy(desc(schema.providerCredentials.createdAt))
    .limit(1);
  const row = newest ? await usableCredentialRow(db, orgId, newest.id) : null;
  return row?.provider === "custom" ? row : null;
}

/** What an `auto` API model thinks with: the provider of its key, and the endpoint whose own models stand for its tier. */
export interface AutoLine {
  provider: string;
  /** With `custom`: the workspace endpoint's models (ADR 0146). */
  endpoint?: AutoEndpoint;
}

/**
 * The line an `auto` API model comes from: the agent's own key's (unless revoked), else the organization's
 * (`orgModelProvider`: its default key's, its newest key's, else Anthropic) — with the workspace endpoint behind it, so a
 * `custom` key resolves to a model only that key can call.
 */
export async function autoLine(db: Executor, agent: Pick<Agent, "orgId" | "credentialId">): Promise<AutoLine> {
  if (agent.credentialId) {
    const own = await usableCredentialRow(db, agent.orgId, agent.credentialId);
    if (own) {
      const endpoint = endpointOf(own);
      return { provider: own.provider, ...(endpoint ? { endpoint } : {}) };
    }
  }
  const provider = await orgModelProvider(db, agent.orgId);
  if (provider !== "custom") return { provider };
  const endpoint = endpointOf(await orgEndpointKey(db, agent.orgId));
  return { provider, ...(endpoint ? { endpoint } : {}) };
}

/**
 * The provider whose line an `auto` API model comes from (`autoLine`): the agent's own key's (unless revoked), else the
 * organization's (`orgModelProvider`: its default key's, its newest key's, else Anthropic).
 */
export async function autoProvider(db: Executor, agent: Pick<Agent, "orgId" | "credentialId">): Promise<string> {
  return (await autoLine(db, agent)).provider;
}

/**
 * Each agent's brain summary for this viewer (`agentBrainSummaries`) and, for an API brain on Automático, the maker its
 * models come from (`autoProvider`), so the app shows that maker's logo and never a generic mark.
 */
export async function agentBrainLines(
  db: Database,
  viewerId: string,
  orgId: string,
  agents: readonly (Parameters<typeof agentBrainSummaries>[3][number] &
    Pick<Agent, "orgId" | "model" | "credentialId">)[],
) {
  const out = await agentBrainSummaries(db, viewerId, orgId, agents);
  for (const a of agents) {
    const line = out.get(a.id);
    if (line?.kind !== "model" || !isAutoModel(a.model)) continue;
    const { provider, endpoint } = await autoLine(db, a);
    // An endpoint key with no model to call fails every run as no AI (`modelReady`): it names no maker.
    if (provider === "custom" && !autoModelFor(provider, "medium", undefined, endpoint)) continue;
    out.set(a.id, { ...line, maker: provider });
  }
  return out;
}

/** Whether the run answers in a mission's thread for this agent (read-only; the brain plan says it later too). */
export async function inMission(
  db: Executor,
  run: { orgId: string; agentId: string; threadRootId: string; triggerMessageId: string },
): Promise<boolean> {
  if (!run.threadRootId || run.threadRootId === run.triggerMessageId) return false;
  const mission = await missionOfThread(db, run.orgId, run.threadRootId);
  return Boolean(mission && mission.agentId === run.agentId);
}
