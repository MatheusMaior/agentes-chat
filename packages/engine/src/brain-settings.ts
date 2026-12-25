import {
  ACCOUNTS_PROTOCOL,
  type AccountKind,
  AGY_COPY_PROTOCOL,
  ANTIGRAVITY_MAC_PROTOCOL,
  ANTIGRAVITY_PROTOCOL,
  ANTIGRAVITY_WINDOWS_PROTOCOL,
  BRAIN_PROTOCOL,
  type BrainEffort,
  type BrainSpeed,
  CLI_COPIES_PROTOCOL,
  CODEX_WINDOWS_PROTOCOL,
  CURSOR_PROTOCOL,
  DEVIN_PROTOCOL,
  GROK_PROTOCOL,
  GROK_WINDOWS_PROTOCOL,
  isBrainEffort,
  isBrainSpeed,
  isContextTokens,
  OPENCODE_ACP_PROTOCOL,
  OPENCODE_PROTOCOL,
  type OwnPlanUsage,
  PLAN_KEYS_PROTOCOL,
  type PlanUsage,
  type PubSub,
} from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  type Executor,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  schema,
  sql,
} from "@agenteschat/db";
import {
  AUTO_MODEL,
  catalogModelOf,
  claudeFamilyOf,
  contextWindowOf,
  isAutoModel,
  isContextLimit,
  isImageModel,
  isNewerModel,
  looksLikeImageModel,
  MODEL_CATALOG,
  makerOfModel,
  modelLabelOf,
  modelProvider,
  newestClaudeModels,
  parseCustomModel,
} from "@agenteschat/providers";
import { CLI_UPDATE_COMMAND, cliVersionProblem, type FloorCli } from "@agenteschat/providers/cli-floors";
import {
  ANTIGRAVITY_MODELS,
  ANTIGRAVITY_NEON_CLI,
  ANTIGRAVITY_NEW_MODEL,
  ANTIGRAVITY_PAID_MODEL,
  accountOnlyBrain,
  antigravityBaseModel,
  claudeCodeModel,
  cliVersionAtLeast,
  DEVIN_MODELS,
  GROK_BUILD_MODELS,
  isAntigravityGemini,
  isClaudeListedName,
  isPlanModelId,
  OPENCODE_FREE_MODELS,
  planModel,
  planModelById,
  planOf,
  speedFits,
} from "@agenteschat/providers/plans";
import { type Agent, getAgent, rememberAgentSetup, setupOfAgent } from "./agents";
import { accountServes, accountsServing } from "./ai-accounts/serves";
import type { AiStatusDeps } from "./ai-status";
import {
  type AgentAudience,
  answersOthers,
  audienceChanged,
  audienceOf,
  dropMailIfWidened,
  managesAgent,
  OWNER_ONLY,
  ownsAgent,
  planOpened,
} from "./audience";
import { recordAudit } from "./audit";
import { BRAIN_NAMES, type BrainKind, brainRunsOn, type ComputerBrainKind, isComputerBrain } from "./brains/types";
import { caches } from "./cache";
import { fetchesCli } from "./cli-fetch";
import { defaultCredentials, modelInfoFor, providerKeyOf } from "./credentials";
import { ConflictError, ForbiddenError, isForeignKeyViolation, NotFoundError, ValidationError } from "./errors";
import {
  accountDisplayName,
  accountNameColumns,
  defaultAccountLabel,
  forgetAgents,
  getListedAccount,
  isPlanServes,
  LISTED_ACCOUNT_STATUSES,
  listMachineAccounts,
  type MachineAccountView,
  mayAddAccounts,
  type PlanServes,
  releaseAgents,
  sameLogins,
  servesOf,
  sharesSignIns,
  usageFor,
} from "./machine-accounts";
import {
  getMachine,
  type MachineRow,
  type machineOnline,
  mayBeHome,
  publishMachineAgentsChanged,
  setAgentComputerTarget,
  shownOnline,
  shownReachable,
} from "./machines";
import {
  agentMissionApproval,
  type CommandApproval,
  type MissionDeps,
  type MissionRow,
  machineExecutors,
  OPEN_MISSION_STATUSES,
  publishMissionEvent,
  recordMissionEvent,
  requireAct,
  requireMission,
  requireOpen,
} from "./missions";
import { planLentGroup, planModelDroppedGroup } from "./notification-producers";
import { resolveNotifications } from "./notifications";
import { can, getMembership, requirePermission } from "./organizations";
import { isRightHand, personalBrain, personalModel } from "./right-hand";
import { orgModelProvider } from "./router";
import { readRefusal } from "./standing";
import { agentsWaitingOn, paysExtraUsage, wakeAgentsBrainWaits, wakeAgentUsageWaits } from "./usage-pause";

/*
 * "Quem pensa" (ADR 0032 §5): the brain an agent thinks with and its model,
 * stored on the agent (`agents.brain*`), and a
 * mission's override (`missions.brain*`). This module stores and validates
 * the choice and says what the agent's computer can offer; the engine
 * resolves it per run (`brainFor`).
 */

export const BRAIN_KINDS: readonly BrainKind[] = [
  "model",
  "claude_code",
  "codex",
  "cursor",
  "opencode",
  "grok",
  "antigravity",
  "devin",
];
export const isBrainKind = (v: unknown): v is BrainKind =>
  typeof v === "string" && (BRAIN_KINDS as readonly string[]).includes(v);
/** An effort as stored: a level, or `auto` (the judge picks it per run). */
export type BrainEffortSetting = BrainEffort | typeof AUTO_MODEL;
export const isBrainEffortSetting = (v: unknown): v is BrainEffortSetting =>
  isBrainEffort(v) || isAutoModel(v as string);

/** A stored value read back (anything unknown is the model brain). */
export const brainOf = (v: unknown): BrainKind => (isBrainKind(v) ? v : "model");

export interface BrainModelOption {
  /** What is stored and passed to the CLI (`--model opus`, `-m gpt-…`). */
  value: string;
  label: string;
  /** The model id behind an alias (Claude Code's `opus` → `claude-opus-5-5`). */
  modelId?: string;
  recommended?: boolean;
  /** Its context window in tokens: which context limits are worth offering with it. */
  contextWindow?: number;
  /**
   * Cursor (ADR 0114): its CLI said the person's plan includes it. Other models Cursor bills at API prices; absent
   * when the CLI didn't say.
   */
  inPlan?: boolean;
  /** OpenCode (ADR 0132): a model of OpenCode's free tier (no key, no cost). Devin (ADR 0253): one its plan serves at no cost. */
  free?: boolean;
  /**
   * The effort levels its CLI says it takes: Devin's variants (ADR 0253; absent: every level), Codex's list (ADR 0041;
   * absent: up to high).
   */
  efforts?: BrainEffort[];
  /** Devin: it has a faster variant, which Velocidade's "Rápida" runs. */
  fast?: boolean;
}

/**
 * The Devin CLI's models (ADR 0253): the families its accounts listed on the agent's computer (`devin models list`),
 * else `DEVIN_MODELS`; each runs at the level the agent's effort names, on the variant the runner picks. Its levels as
 * the apps' efforts (`none` and `minimal` aren't offered: low is the least), its window, whether the plan serves it at
 * no cost, and whether Velocidade has a faster variant to run.
 */
export function devinModels(
  listed: readonly {
    id: string;
    label?: string;
    free?: boolean;
    efforts?: string[];
    fast?: boolean;
    contextWindow?: number;
  }[] = [],
): BrainModelOption[] {
  return (listed.length ? listed : DEVIN_MODELS).map((m) => {
    const efforts = "efforts" in m && Array.isArray(m.efforts) ? m.efforts.filter(isBrainEffort) : [];
    const window = "contextWindow" in m && typeof m.contextWindow === "number" ? m.contextWindow : 0;
    return {
      value: m.id,
      label: m.label || m.id,
      ...(m.free ? { free: true } : {}),
      ...(efforts.length ? { efforts } : {}),
      ...("fast" in m && m.fast ? { fast: true } : {}),
      ...(window > 0 ? { contextWindow: window } : {}),
    };
  });
}

/**
 * OpenCode's models: what its CLI listed on the agent's computer (`opencode models`, `provider/model`), else OpenCode's
 * free tier; the free ones first, but a free variant (`opencode/glm-5.3-flash-free`) right after its paid model when
 * that is listed too, as OpenCode's console shows them. With none chosen its CLI's own default runs. Any other
 * `provider/model` is accepted as typed (a key's paid models, which the computer's own CLI may not list).
 */
export const opencodeModels = (listed: readonly { id: string; label?: string; free?: boolean }[] = []) => {
  const all = listed.length ? listed : OPENCODE_FREE_MODELS.map((m) => ({ ...m, free: true }));
  const variantOf = (m: { id: string }) => all.find((f) => f.free && f.id === `${m.id}-free`);
  const paired = new Set(all.map(variantOf));
  return all
    .filter((m) => !paired.has(m))
    .sort((a, b) => Number(b.free === true) - Number(a.free === true))
    .flatMap((m) => [m, variantOf(m)].filter((x) => x !== undefined))
    .map(
      (m): BrainModelOption => ({
        value: m.id,
        label: m.label || m.id.replace(/^opencode\//, ""),
        ...(m.free ? { free: true } : {}),
      }),
    );
};

/**
 * Cursor's models: what its CLI listed on the agent's computer (`agent models`), the plan's own first (its CLI's
 * default runs when none is chosen). Any other name is accepted as typed.
 */
export const cursorModels = (listed: readonly { id: string; label?: string; inPlan?: boolean }[] = []) =>
  [...listed]
    .sort((a, b) => Number(b.inPlan === true) - Number(a.inPlan === true))
    .map(
      (m): BrainModelOption => ({
        value: m.id,
        label: m.label || m.id,
        ...(catalogModelOf(m.id) ? { modelId: m.id } : {}),
        ...(m.inPlan ? { inPlan: true } : {}),
      }),
    );

/** Grok Build's models (ADR 0142): what its CLI listed on the agent's computer (`grok models`), else `GROK_BUILD_MODELS`. */
export const grokModels = (listed: readonly { id: string; label?: string }[] = []): BrainModelOption[] =>
  (listed.length ? listed : GROK_BUILD_MODELS).map((m) => ({
    value: m.id,
    label: m.label || m.id,
    ...(catalogModelOf(m.id) ? { modelId: m.id } : {}),
  }));

/** The newest Gemini the plan offers: the picker says why when it isn't among an Antigravity computer's models. */
const ANTIGRAVITY_NEON = "gemini-4-neon";

/**
 * The Antigravity CLI's Gemini models (ADR 0143): what it listed on the agent's computer (`agy models`), its other
 * makers' models left out, else `ANTIGRAVITY_MODELS`. A listing an older CLI took (a folder lent to an agent is never
 * looked at again) shows a paid plan by its Argon and has no Neon or Hydrogen: with a CLI that runs them now
 * (`version`, its `--version` line) they come first. A CLI known to predate them gets no reserve row it can't run. A
 * slug is a model at one thinking level (`gemini-4-argon-high`): its catalog model is the base.
 */
export function antigravityModels(
  listed: readonly { id: string; label?: string }[] = [],
  version?: string | null,
): BrainModelOption[] {
  const knowsNew = cliVersionAtLeast(version, ANTIGRAVITY_NEON_CLI) !== false;
  const reserve = ANTIGRAVITY_MODELS.filter((m) => knowsNew || !ANTIGRAVITY_NEW_MODEL.test(m.id));
  const gemini = listed.filter((m) => isAntigravityGemini(m.id));
  const olderListing =
    knowsNew &&
    gemini.some((m) => ANTIGRAVITY_PAID_MODEL.test(m.id)) &&
    !gemini.some((m) => ANTIGRAVITY_NEW_MODEL.test(m.id));
  const list = !gemini.length
    ? reserve
    : olderListing
      ? [...reserve.filter((r) => ANTIGRAVITY_NEW_MODEL.test(r.id)), ...gemini]
      : gemini;
  return list.map((m) => {
    const base = antigravityBaseModel(m.id);
    return { value: m.id, label: m.label || m.id, ...(catalogModelOf(base) ? { modelId: base } : {}) };
  });
}

/**
 * Why the newest Gemini isn't among an Antigravity computer's models (`BrainOption.missing`): its CLI predates it
 * (where the app brings its own from `AGY_COPY_PROTOCOL` on, an older app is the reason; the workspace's own computer
 * gets it with its image, so nothing is said there), or what the accounts there listed has no paid Gemini 4 model.
 * None while nothing was listed (the reserve shows).
 */
function antigravityMissing(
  models: readonly BrainModelOption[],
  machine: { kind?: string; protocol: number; executors?: schema.MachineExecutors | null } | null,
): BrainOption["missing"] {
  const cli = machine?.executors?.antigravity;
  if (!machine || !cli || models.some((m) => m.modelId === ANTIGRAVITY_NEON)) return undefined;
  const label = MODEL_CATALOG[ANTIGRAVITY_NEON]?.label ?? ANTIGRAVITY_NEON;
  if (cliVersionAtLeast(cli.version, ANTIGRAVITY_NEON_CLI) === false) {
    if (machine.kind === "managed") return undefined;
    const system = machine.executors?.mode === "system";
    const why = !system && machine.protocol < AGY_COPY_PROTOCOL ? "app_old" : "cli_old";
    return { modelId: ANTIGRAVITY_NEON, label, why };
  }
  return cli.models?.some((m) => isAntigravityGemini(m.id))
    ? { modelId: ANTIGRAVITY_NEON, label, why: "plan" }
    : undefined;
}

/**
 * Claude Code's aliases (`--model fable|opus|sonnet|haiku`), mapped to today's ids in the catalog. Each is named by
 * its catalog row without the maker ("Opus 5.5"), so moving an alias to a new id renames it with no copy change.
 * Fable, the strongest, first: Claude's plans run it in Claude Code under its own alias.
 */
export const CLAUDE_CODE_MODELS: readonly BrainModelOption[] = (
  [
    { value: "fable", modelId: "claude-fable-5-2" },
    { value: "opus", modelId: "claude-opus-5-5" },
    { value: "sonnet", modelId: "claude-sonnet-5-5", recommended: true },
    { value: "haiku", modelId: "claude-haiku-5-5" },
  ] as const
).map((o) => ({ ...o, label: modelLabelOf(o.modelId) }));

/**
 * What a Claude Code release's aliases run when its computer lists none for them (a runner before protocol 110, or a
 * list that failed): from 2.1.354 on, `opus` and `sonnet` run the 5.6 models (Claude Code's changelog). Its own list
 * wins where it has one: an Enterprise plan can keep both on 5.5.
 */
const CLAUDE_CODE_ALIAS_MOVES = [
  { version: "2.1.354", alias: "opus", model: "claude-opus-5-6" },
  { version: "2.1.354", alias: "sonnet", model: "claude-sonnet-5-6" },
] as const;

/** What a computer's Claude Code lists, with what its version's aliases run where the list leaves them out. */
function claudeListed(claude: schema.MachineExecutors["claude"] | undefined) {
  const listed = claude?.models ?? [];
  const moved = CLAUDE_CODE_ALIAS_MOVES.filter(
    (m) => cliVersionAtLeast(claude?.version, m.version) === true && !listed.some((l) => l.id === m.alias),
  ).map((m) => ({ id: m.alias, resolved: m.model }));
  return [...moved, ...listed];
}

/** Codex's models: the OpenAI rows of the catalog (any other name is accepted as typed). */
export const codexModels = (): BrainModelOption[] =>
  Object.entries(MODEL_CATALOG)
    .filter(([, m]) => m.provider === "openai")
    .map(([id, m]) => ({ value: id, label: m.label, modelId: id, ...(m.recommended ? { recommended: true } : {}) }));

/**
 * A brain's own choices (`CLAUDE_CODE_MODELS`, `codexModels`) with what its CLI lists on the agent's computer (runner
 * protocol 110), so a model newer than the catalog shows the day the CLI offers it:
 * - the reserve in its order. An alias the CLI says runs another model now (`resolved`) takes the CLI's name and that
 *   model's catalog row (none: no price or window until a row lands), and the model it ran before follows it by its
 *   full id, so an agent can stay on it.
 * - then each listed model none of those runs, by the CLI's name. Its older ones (`overflow`) only when it is
 *   `current`, the agent's own choice.
 *
 * A choice takes the effort levels its CLI lists for it. A runner that lists none shows the reserve alone.
 */
export function withListed(
  reserve: readonly BrainModelOption[],
  listed: readonly { id: string; label?: string; resolved?: string; overflow?: boolean; efforts?: string[] }[] = [],
  current?: string | null,
): BrainModelOption[] {
  // The levels the CLI says a model takes (protocol 110 and later), in the apps' words: its picker shows only those.
  const levelsOf = (value: string) => {
    const efforts = listed.find((m) => m.id === value)?.efforts?.filter(isBrainEffort) ?? [];
    return efforts.length ? { efforts } : {};
  };
  const out: BrainModelOption[] = [];
  /** The model each choice runs now. */
  const runs: string[] = [];
  for (const r of reserve) {
    const resolved = listed.find((m) => m.id === r.value)?.resolved;
    if (!resolved || !r.modelId || (catalogModelOf(resolved) ?? resolved) === r.modelId) {
      out.push({ ...r, ...levelsOf(r.value) });
      runs.push(r.modelId ?? r.value);
      continue;
    }
    const { modelId: before, ...alias } = r;
    const now = catalogModelOf(resolved);
    // Claude Code calls an alias by its family alone ("Opus"): named by the model it runs, never the bare alias.
    const said = listed.find((m) => m.id === r.value)?.label;
    const label = modelLabelOf(resolved, said && said.toLowerCase() !== r.value ? said : undefined);
    out.push(
      { ...alias, label, ...(now ? { modelId: now } : {}), ...levelsOf(r.value) },
      { value: before, label: r.label, modelId: before },
    );
    runs.push(resolved, before);
  }
  const shown = listed.filter((m) => !m.overflow || m.id === current);
  // A full id the CLI also lists under a new alias shows once, as the alias.
  const aliased = new Set(shown.flatMap((m) => (m.resolved ? [m.resolved] : [])));
  for (const m of shown) {
    if (out.some((o) => o.value === m.id) || runs.includes(m.id)) continue;
    if (!m.resolved && aliased.has(m.id) && m.id !== current) continue;
    const modelId = catalogModelOf(m.resolved ?? m.id);
    // A variant of a model (`claude-fable-5-2[1m]`, which Claude Code just calls "Fable") by its model's name and
    // the variant, so it isn't read as a second Fable.
    const variant = m.id.match(/\[(\w+)\]$/)?.[1];
    // An alias it names by itself alone ("Zephyr" for `zephyr`) by the model it runs.
    const bare = m.resolved && (!m.label || m.label.toLowerCase() === m.id);
    const name = modelLabelOf(m.resolved ?? m.id, bare ? undefined : m.label);
    // Its CLI's own name where it says a version ("Sonnet 5.5 (dated)"), not just a family.
    const label = variant
      ? `${name} · ${variant.toUpperCase()}`
      : !bare && m.label && /\d/.test(m.label)
        ? m.label
        : name;
    out.push({ value: m.id, label, ...(modelId ? { modelId } : {}), ...levelsOf(m.id) });
  }
  return out;
}

/**
 * Claude Code's choices with each family's newest Claude model no choice runs yet, by its full id, before that
 * family's alias: Claude Code runs a full id it doesn't know of yet, so a new model is chosen the day a row names it,
 * not when the computer's CLI moves its alias. Never one older than what an alias runs (one moved to a model with no
 * row yet).
 */
function withNewestClaude(choices: BrainModelOption[], listed: readonly { resolved?: string }[]): BrainModelOption[] {
  const runs = [...choices.flatMap((o) => [o.value, o.modelId ?? o.value]), ...listed.flatMap((m) => m.resolved ?? [])];
  const out = [...choices];
  for (const [family, id] of newestClaudeModels()) {
    if (runs.some((r) => claudeFamilyOf(r) === family && !isNewerModel(id, r))) continue;
    const at = out.findIndex((o) => o.value === family);
    // A family Claude Code has no alias for (one offered to verified organizations only) is never offered.
    if (at < 0) continue;
    out.splice(at, 0, { value: id, label: modelLabelOf(id), modelId: id });
  }
  return out;
}

/**
 * The model choices of a brain (none for the model brain: it uses the agent's model). A coding plan's are in its
 * catalog (`@agenteschat/providers/plans`), which the apps read.
 */
export function brainModelOptions(
  kind: BrainKind,
  machine?: { executors?: schema.MachineExecutors | null } | null,
  current?: string | null,
): BrainModelOption[] {
  return modelChoices(kind, machine, current).map((o) => {
    if (!o.modelId) return o;
    // A `[1m]` variant thinks with a 1M-token window, not its model's own.
    const contextWindow = /\[1m\]$/i.test(o.value)
      ? 1_000_000
      : contextWindowOf(catalogModelOf(o.modelId) ?? o.modelId);
    return { ...o, contextWindow };
  });
}

function modelChoices(
  kind: BrainKind,
  machine?: { executors?: schema.MachineExecutors | null } | null,
  current?: string | null,
) {
  if (kind === "claude_code") {
    const listed = claudeListed(machine?.executors?.claude);
    return withNewestClaude(withListed(CLAUDE_CODE_MODELS, listed, current), listed);
  }
  if (kind === "codex") return withListed(codexModels(), machine?.executors?.codex?.models, current);
  if (kind === "cursor") return cursorModels(machine?.executors?.cursor?.models);
  if (kind === "opencode") return opencodeModels(machine?.executors?.opencode?.models);
  if (kind === "grok") return grokModels(machine?.executors?.grok?.models);
  if (kind === "antigravity")
    return antigravityModels(machine?.executors?.antigravity?.models, machine?.executors?.antigravity?.version);
  if (kind === "devin") return devinModels(machine?.executors?.devin?.models);
  return [];
}

/** What a computer brain runs with when nobody chose a model (Cursor, OpenCode, Grok, Antigravity, Devin: its CLI's own default, null). */
export function defaultBrainModel(kind: BrainKind): string | null {
  if (
    kind === "model" ||
    kind === "cursor" ||
    kind === "opencode" ||
    kind === "grok" ||
    kind === "antigravity" ||
    kind === "devin"
  )
    return null;
  const options = brainModelOptions(kind);
  return (options.find((o) => o.recommended) ?? options[0])?.value ?? (kind === "codex" ? "gpt-6.2-sol" : "sonnet");
}

/** The model id behind a stored value (an alias resolved; anything else as is). */
export function brainModelId(kind: BrainKind, model: string | null | undefined): string | undefined {
  const value = model ?? defaultBrainModel(kind);
  if (!value) return undefined;
  return brainModelOptions(kind).find((o) => o.value === value)?.modelId ?? value;
}

const FREE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
/** What the runner passes as `--model` (mirrors `MODEL` in apps/server/runner/brain.ts). */
const CLI_MODEL = /^[A-Za-z0-9._:[\]-]{1,100}$/;

/** The one maker whose models a CLI runs (the catalog's `provider`); Cursor and OpenCode run many makers' models. */
const ONE_MAKER: Partial<Record<BrainKind, string>> = {
  claude_code: "anthropic",
  codex: "openai",
  antigravity: "gemini",
  grok: "xai",
};
/** The CLI that runs a maker's models alone (`ONE_MAKER` read backwards): null for a maker none does. */
export const brainOfMaker = (maker: string) =>
  (Object.entries(ONE_MAKER).find(([, m]) => m === maker)?.[0] as ComputerBrainKind | undefined) ?? null;
/** The plan a maker's models think on, for the refusal's words. */
const PLAN_OF_MAKER: Record<string, string> = { anthropic: "Claude", openai: "ChatGPT", gemini: "Gemini", xai: "Grok" };

/** Each maker's model names, catalog or not ("gpt-6.1", a Claude Code alias). */
/**
 * A model for a brain, as stored: null = the brain's default. Claude Code
 * takes its aliases, a full Claude id, a coding plan's model or a one-word
 * name its CLI may list before our aliases know it; Codex any
 * model name (a new one may come out before our catalog knows it) but another
 * maker's (Codex, Antigravity and Grok Build run their maker's alone); the
 * model brain none. `machine`: the agent's computer, whose CLI says which
 * model each alias runs now and which one-word names it takes.
 */
export function normalizeBrainModel(
  kind: BrainKind,
  value: unknown,
  stored?: string | null,
  machine?: { executors?: schema.MachineExecutors | null } | null,
): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new ValidationError("The model is a name", "brain.invalid_model");
  const v = value.trim();
  if (kind === "model") {
    throw new ValidationError("The API brain uses the agent's model", "brain.invalid_model");
  }
  // Image models never think (ADR 0197): a run on one fails its first turn every time. Before the stored check, so a
  // save that repeats one doesn't keep it.
  if (isImageModel(v) || looksLikeImageModel(v) || /nano-?banana/i.test(v)) {
    throw new ValidationError(
      `${v} is an image model: an agent thinks with a chat model and makes pictures with generate_image (the workspace's image AI) or its CLI's own image tool. Leave its model on auto.`,
      "brain.invalid_model",
      { brain: kind, model: v },
    );
  }
  // The apps send the model with every save, and a plan's list may have dropped it since: repeating it is no new choice.
  if (v === stored) return v;
  // "Automático": each run picks the tier (`auto-model.ts`).
  if (v.toLowerCase() === AUTO_MODEL) return AUTO_MODEL;
  if (kind === "claude_code") {
    // A full id is kept as the alias that runs it on the computer (`withListed`): one its alias moved on from stays.
    const alias = brainModelOptions(kind, machine).find(
      (o) => CLAUDE_CODE_MODELS.some((a) => a.value === o.value) && (o.value === v.toLowerCase() || o.modelId === v),
    );
    if (alias) return alias.value;
    // Anything the computer's CLI lists runs there, a variant like `claude-fable-5-2[1m]` too.
    const listed = CLI_MODEL.test(v) && machine?.executors?.claude?.models?.some((m) => m.id === v) === true;
    if (!listed) {
      if (/^claude-[a-z0-9.-]{1,60}$/.test(v) || isPlanModelId(v)) return v;
      // A name its CLI may list that our aliases don't know yet (`withListed`): one word, as Claude Code names its
      // models, and on a computer only one its CLI lists (another maker's is refused below, saying whose it is).
      if (!isClaudeListedName(v) || (machine && !makerOfModel(v))) {
        const brain = { brain: kind };
        throw new ValidationError(
          "Choose Fable, Opus, Sonnet, Haiku or one of the plan's models",
          "brain.invalid_model",
          brain,
        );
      }
    }
  } else if (!FREE_MODEL.test(v))
    throw new ValidationError("That isn't a model name", "brain.invalid_model", { brain: kind });
  const maker = makerOfModel(v);
  const runs = ONE_MAKER[kind];
  if (runs && maker && maker !== runs) {
    const label = MODEL_CATALOG[catalogModelOf(v) ?? ""]?.label ?? v;
    throw new ValidationError(
      `${label} doesn't run on ${BRAIN_NAMES[kind as ComputerBrainKind]}: it needs an AI account of ${PLAN_OF_MAKER[maker] ?? maker} first`,
      "brain.invalid_model",
      { brain: kind, model: v, maker },
    );
  }
  // OpenCode runs `--model provider/model` (its runner refuses anything else).
  if (kind === "opencode" && !/^[\w.-]{1,40}\/[\w.:-]{1,79}$/.test(v)) {
    throw new ValidationError("OpenCode's models are provider/model, like opencode/big-pickle", "brain.invalid_model", {
      brain: kind,
    });
  }
  return v;
}

/** Why a computer brain can't be chosen right now. */
export type BrainUnavailable =
  | "no_computer"
  | "exec_off"
  | "runner_old"
  | "tool_off"
  | "not_installed"
  /** Its runner hasn't said which CLIs it has yet (`detectedAt`): nobody knows whether this one is there. */
  | "not_reported"
  /** It is there and can't start (`executors.broken`, with its own error): not missing, so installing it won't help. */
  | "cant_start"
  /** No build of its CLI for the computer's system (`brainRunsOn`, the pin list). */
  | "system"
  /** It is there at a version agentes.chat holds back (`CLI_FLOORS`): too old, or a blocked one. Updating it helps. */
  | "cli_outdated"
  /** Codex on a Windows computer where no sandbox could hold its commands (`executors.codex.sandbox` is `none`). */
  | "windows_sandbox";

export interface BrainOption {
  kind: BrainKind;
  available: boolean;
  reason?: BrainUnavailable;
  models: BrainModelOption[];
  defaultModel: string | null;
  /**
   * `partial`: Codex on a Windows computer without MXC, in Codex's own `unelevated` sandbox: its commands write only in
   * the agent's folders, but the internet is kept from them only in part (ADR 0053's addendum of 2026-11-24).
   */
  sandbox?: "partial";
  /**
   * Antigravity: the newest Gemini (`ANTIGRAVITY_NEON`) isn't among its models, and why: the computer's agentes.chat
   * is too old to bring a CLI that runs it (`app_old`), its CLI predates it where the computer's setup installs it
   * (`cli_old`, system mode), or no account signed in there has a plan that includes it (`plan`).
   */
  missing?: { modelId: string; label: string; why: "app_old" | "cli_old" | "plan" };
  /**
   * With `cli_outdated`: the version it reported, the floor it is under (none: a blocked version), and the command that
   * updates it where its own updater is the way (`CLI_UPDATE_COMMAND`).
   */
  outdated?: { version: string; min?: string; command?: string };
}

type MachineLike = Parameters<typeof machineExecutors>[0] & {
  id: string;
  name: string;
  /** `managed`: the workspace's own computer, whose CLIs come with its image. */
  kind?: string;
  /** Its system (`hello.os`): a Windows runner before `CODEX_WINDOWS_PROTOCOL` can't think with Codex. */
  os?: string;
  /** Protocol 10: what the machine allows (the app's Ferramentas); absent on older runners. */
  access?: {
    tools?: {
      claude?: boolean;
      codex?: boolean;
      cursor?: boolean;
      opencode?: boolean;
      grok?: boolean;
      antigravity?: boolean;
      devin?: boolean;
    };
  } | null;
} & Parameters<typeof machineOnline>[0];

/**
 * A CLI the computer doesn't list: gone only once its runner has looked (the same check the turns make), and there but
 * unable to start where the runner says so.
 */
const missingCli = (
  machine: MachineLike,
  cli: keyof NonNullable<schema.MachineExecutors["broken"]>,
): BrainUnavailable =>
  machine.executors?.broken?.[cli] ? "cant_start" : machine.executors?.detectedAt ? "not_installed" : "not_reported";

/** A CLI the computer reports at a version agentes.chat holds back (`CLI_FLOORS`), with how to update it; else null. */
function outdatedCli(machine: MachineLike, cli: FloorCli): NonNullable<BrainOption["outdated"]> | null {
  const problem = cliVersionProblem(cli, machine.executors?.[cli]?.version);
  if (!problem) return null;
  const command = CLI_UPDATE_COMMAND[cli];
  return {
    version: problem.version,
    ...(problem.kind === "too_old" ? { min: problem.min } : {}),
    ...(command ? { command } : {}),
  };
}

/**
 * What the agent's computer can think with; the model brain always. A
 * computer brain needs the runner's `brain.turn` (`BRAIN_PROTOCOL`, the same
 * check the engine makes per run): an older runner is `runner_old`.
 * (Missions' legacy executor tasks keep their own check, `machineExecutors`.)
 * `chat`: for turns that run no commands (the team's right hand, `RIGHT_HAND_TURN`), which no sandbox has to hold.
 * `current`: the model the agent has, listed by its CLI's name even when the CLI lists it among its older ones.
 */
export function brainOptions(
  machine: MachineLike | null,
  { chat = false, current }: { chat?: boolean; current?: string | null } = {},
): BrainOption[] {
  // Only which CLIs are installed: `machineExecutors` lists none with commands off, but commands are judged below.
  const found = machine ? machineExecutors({ ...machine, execAllowed: true }) : null;
  const computer = (kind: "claude_code" | "codex", executor: "claude" | "codex"): BrainOption => {
    let reason: BrainUnavailable | undefined;
    // What holds Codex's commands on Windows, once its runner checked (`CODEX_UNELEVATED_PROTOCOL`).
    const sandbox =
      !chat && executor === "codex" && machine?.os === "windows" ? machine.executors?.codex?.sandbox : undefined;
    // A runner that reports its tools (protocol 10) runs a coding CLI by that CLI's own switch, commands off or not
    // (`toolOff` in brains/claude-code.ts, `toolOn` on the runner); only an older one follows commands (`exec`).
    if (!machine) reason = "no_computer";
    else if (!machine.access?.tools && !machine.execAllowed) reason = "exec_off";
    else if (machine.protocol < BRAIN_PROTOCOL) reason = "runner_old";
    else if (executor === "codex" && machine.os === "windows" && machine.protocol < CODEX_WINDOWS_PROTOCOL)
      reason = "runner_old";
    // Its runner fetches the pinned CLI itself (ADR 0228 §6): missing, too old or broken there is no reason.
    else if (!found?.available.includes(executor) && !fetchesCli(machine, executor))
      reason = missingCli(machine, executor);
    else if (outdatedCli(machine, executor) && !fetchesCli(machine, executor)) reason = "cli_outdated";
    else if (machine.access?.tools && machine.access.tools[executor] !== true) reason = "tool_off";
    else if (sandbox === "none") reason = "windows_sandbox";
    const outdated = reason === "cli_outdated" && machine ? outdatedCli(machine, executor) : null;
    return {
      kind,
      available: !reason,
      ...(reason ? { reason } : {}),
      ...(outdated ? { outdated } : {}),
      ...(!reason && sandbox === "unelevated" ? { sandbox: "partial" as const } : {}),
      models: brainModelOptions(kind, machine, current),
      defaultModel: defaultBrainModel(kind),
    };
  };
  return [
    { kind: "model", available: true, models: [], defaultModel: null },
    computer("claude_code", "claude"),
    computer("codex", "codex"),
    cliOption(machine, "cursor"),
    cliOption(machine, "opencode"),
    cliOption(machine, "grok"),
    cliOption(machine, "antigravity"),
    cliOption(machine, "devin"),
  ];
}

/**
 * Cursor (ADR 0114, runner protocol 36) or OpenCode (ADR 0132, protocol 39): the runner's protocol, its switch (or
 * Codex's on a runner before it) and its CLI found there.
 */
function cliOption(
  machine: MachineLike | null,
  kind: "cursor" | "opencode" | "grok" | "antigravity" | "devin",
): BrainOption {
  const tools = machine?.access?.tools;
  let reason: BrainUnavailable | undefined;
  if (!machine) reason = "no_computer";
  else if (!tools && !machine.execAllowed) reason = "exec_off";
  else if (
    machine.protocol <
    {
      cursor: CURSOR_PROTOCOL,
      opencode: OPENCODE_PROTOCOL,
      grok: GROK_PROTOCOL,
      antigravity: ANTIGRAVITY_PROTOCOL,
      devin: DEVIN_PROTOCOL,
    }[kind]
  )
    reason = "runner_old";
  // On Windows a runner before `OPENCODE_ACP_PROTOCOL` refuses every OpenCode turn.
  else if (kind === "opencode" && machine.os === "windows" && machine.protocol < OPENCODE_ACP_PROTOCOL)
    reason = "runner_old";
  // On a Mac a runner before `ANTIGRAVITY_MAC_PROTOCOL` refuses every Gemini sign-in and turn.
  else if (kind === "antigravity" && machine.os === "darwin" && machine.protocol < ANTIGRAVITY_MAC_PROTOCOL)
    reason = "runner_old";
  // On Windows a runner before the CLI's `WINDOWS_FROM` refuses every sign-in and turn of it (ADR 0228 §7).
  else if (isWindowsLate(kind, machine)) reason = "runner_old";
  else if (!brainRunsOn(kind, machine.os)) reason = "system";
  else if (!machine.executors?.[kind] && !fetchesCli(machine, kind)) reason = missingCli(machine, kind);
  else if (outdatedCli(machine, kind) && !fetchesCli(machine, kind)) reason = "cli_outdated";
  else if (tools && (tools[kind] ?? tools.codex) !== true) reason = "tool_off";
  const models = brainModelOptions(kind, machine);
  const missing = kind === "antigravity" ? antigravityMissing(models, machine) : undefined;
  const outdated = reason === "cli_outdated" && machine ? outdatedCli(machine, kind) : null;
  return {
    kind,
    available: !reason,
    ...(reason ? { reason } : {}),
    ...(outdated ? { outdated } : {}),
    models,
    defaultModel: null,
    ...(missing ? { missing } : {}),
  };
}

/** "Usar um computador": the agent's machine as the brain section shows it. */
export interface BrainComputer {
  machineId: string;
  name: string;
  online: boolean;
  /** Its system (`machines.os`): the apps name it where a plan doesn't run there (`brainRunsOn`). */
  os: string;
}

/** A computer the caller may give the agent, with what it offers (the page moves the agent to one that has a brain). */
export interface BrainMachineOptions extends BrainComputer {
  options: BrainOption[];
}

/**
 * Which AI of the team's right hand (ADR 0137 §11): `mine`, the caller's own, which their DM thinks with; `workspace`,
 * what everyone's DM thinks with while they have none (admins set it). Every other agent has one.
 */
export type BrainScope = "mine" | "workspace";

/** With `mine`: what the caller's DM with the right hand thinks with while they have no AI of their own. */
export interface RightHandWorkspaceAi {
  /** `model`: an API key; else the plan's brain. */
  brain: BrainKind;
  /** The plan's owner; null on a key. */
  ownerId: string | null;
  /** It thinks for the caller: a key, a plan its owner lets serve everyone ("Atende outras pessoas"), or theirs. */
  servesYou: boolean;
  /** On a key: the workspace's key it thinks with, by its provider and name; null with none (the server's may serve). */
  key?: { provider: string; label: string } | null;
}

export interface AgentBrainView {
  agentId: string;
  /** The team's right hand only: which of its AIs this is. */
  scope?: BrainScope;
  /** The team's right hand, `mine` only. */
  workspaceAi?: RightHandWorkspaceAi;
  brain: BrainKind;
  /** As stored (null = the brain's default). */
  model: string | null;
  /** What it runs with (`model ?? defaultModel`), null for the model brain: its model is the agent's own `model`. */
  effectiveModel: string | null;
  /**
   * Deprecated, read-only: phone builds without the switches' removal still draw them from these, so they say what
   * happens. Always false: the API never stands in for a computer brain (ADR 0032's 2026-11-15 addendum).
   */
  fallback: false;
  /** Whether it may go on past the plan's windows into what the plan's owner pays (`paysExtraUsage`). */
  extraUsage: boolean;
  computer: BrainComputer | null;
  options: BrainOption[];
  /** Every computer the caller may give the agent (admins: all; its owner: the ones they connected), with its options. */
  machines: BrainMachineOptions[];
  /** The caller may change it (an admin or the agent's owner). */
  canEdit: boolean;
  /** The account its computer brain runs with (ADR 0041); null = the computer's own sign-in. */
  account: string | null;
  /** "Só esta conta" (ADR 0041 §6): at its plan's limit it waits for this account instead of going on with the next. */
  accountPinned: boolean;
  /** How hard its computer brain thinks; `auto` = picked per run; null = the CLI's default. */
  effort: BrainEffortSetting | null;
  /** How fast it answers in conversations (ADR 0149): kept whatever it thinks with, applied only where it fits. */
  speed: BrainSpeed;
  /** Include a previously stored non-preset limit so it can be seen and cleared. New choices use CONTEXT_LIMITS. */
  contextTokens: number | null;
  /**
   * The accounts on its computer it may think with, both kinds ([] without a computer): its owner's, every one that
   * serves the whole workspace (ADR 0059 §3), and the one it thinks with; emails only of the caller's own.
   */
  accounts: MachineAccountView[];
  /**
   * The caller may add an account there for this agent: its owner or who manages it (their own plan, lent to it), on a
   * computer where they add accounts.
   */
  canManageAccounts: boolean;
  /** The computer's runner knows accounts (protocol 13). */
  accountsSupported: boolean;
  /** Nobody but its owner talks to it ("Atende outras pessoas" off, ADR 0059 §5). */
  onlyOwner: boolean;
  /**
   * The caller owns the agent, so its plans are the caller's own: they sign one in for it. Admins choose among its
   * owner's accounts and whom it answers too.
   */
  canUsePlans: boolean;
  /**
   * Always true since plans serve the whole workspace (ADR 0059 §3, amended 2026-11-12): `accounts` lists every plan
   * there that serves everyone, whoever connected it, and the caller may give it any of them. Older apps read it.
   */
  canUseOthersPlans: boolean;
  /** The computer's own sign-in can think for it: the person who connected the computer owns the agent. */
  ownSignIn: boolean;
  /** The computer's own sign-ins' plan usage, by brain (protocol 19; empty: not known). */
  ownUsage: OwnPlanUsage;
  /** Its Autonomia (the autonomy its missions start with): "Usar em outros agentes" takes it along (ADR 0094). */
  autonomy: CommandApproval;
  /**
   * The workspace's live API keys, their id and provider only (`GET …/brain`): which providers its owner may move it
   * onto in the model picker, since only admins list the keys themselves.
   */
  keys?: { id: string; provider: string }[];
  /**
   * On the API: the workspace's key its calls take now (`keyInUse`: its own, else its provider's), so the picker shows
   * it chosen even when it isn't the default; null with none (the server's own key may serve) or on a plan.
   */
  keyId?: string | null;
  /**
   * On the API: the agent's stored model (`auto`, a catalog id, or `custom:<credentialId>:<model>`), so the picker
   * shows it chosen when reopened; null on a plan or for the right hand's personal view.
   */
  apiModel?: string | null;
}

/** The account part of the brain view. */
interface BrainAccounts {
  accounts: MachineAccountView[];
  canManageAccounts: boolean;
  accountsSupported: boolean;
  /** The account it thinks with answers only the agent's owner ("Atender todos"), which older apps show as `onlyOwner`. */
  replyOwnerOnly?: boolean;
}

const NO_ACCOUNTS: BrainAccounts = { accounts: [], canManageAccounts: false, accountsSupported: false };

/**
 * Whose plans may think for the agent: its owner's, or with no one person as its owner (none, or a role several hold),
 * the plans that serve whoever is choosing.
 */
export const planPersonOf = (agent: Pick<Agent, "ownerUserId">, userId: string) => agent.ownerUserId ?? userId;

/**
 * The accounts on the agent's computer it may think with: its owner's, every one that serves the whole workspace
 * (ADR 0059 §3), and the one it uses; and whether the caller adds one there for it (`manages`: who manages the agent).
 */
async function brainAccounts(
  db: Database,
  userId: string,
  orgId: string,
  agent: Pick<Agent, "ownerUserId" | "ownerRoleId" | "brainAccountId" | "builtin">,
  machine: Pick<MachineRow, "id" | "protocol" | "pairedByUserId" | "kind"> | null,
  manages = false,
  roleIds: readonly string[] = [],
): Promise<BrainAccounts> {
  if (!machine) return NO_ACCOUNTS;
  const supported = machine.protocol >= ACCOUNTS_PROTOCOL;
  const accounts = await listMachineAccounts({ db }, orgId, machine.id, userId);
  const [serving, [current]] = await Promise.all([
    accountsServing(
      db,
      orgId,
      planPersonOf(agent, userId),
      accounts.map((a) => a.id),
    ),
    agent.brainAccountId
      ? db
          .select({ replyMode: schema.machineAccounts.replyMode })
          .from(schema.machineAccounts)
          .where(and(eq(schema.machineAccounts.orgId, orgId), eq(schema.machineAccounts.id, agent.brainAccountId)))
      : Promise.resolve([]),
  ]);
  return {
    replyOwnerOnly: current?.replyMode === "owner",
    accounts: accounts
      .filter((a) => serving.has(a.id) || a.id === agent.brainAccountId)
      .map((a) => ({ ...a, usable: serving.has(a.id) })),
    canManageAccounts: supported && (manages || ownsAgent(agent, userId, roleIds)) && mayAddAccounts(machine, userId),
    accountsSupported: supported,
  };
}

interface BrainDeps {
  db: Database;
  pubsub?: PubSub;
  /**
   * What the AI status reads besides the database (`ai-status.ts`): given, a person's right hand goes back to the
   * workspace's AI only where that AI answers them (`setPersonalBrain`).
   */
  ai?: Omit<AiStatusDeps, "db">;
}

/**
 * Who manages the agent (`managesAgent`, ADR 0085 addendum of 2026-11-17) and its owner see and change it; anyone else
 * gets a 403. The team's right hand's `mine` (ADR 0137 §11) is every member's own: theirs to see and change.
 */
async function agentBrainAccess(db: Database, userId: string, orgId: string, agentId: string, scope?: unknown) {
  const membership = await requirePermission(db, userId, orgId, "read");
  const agent = await getAgent(db, orgId, agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  const admin = managesAgent(agent, userId, membership);
  const which: BrainScope | undefined = isRightHand(agent) ? (scope === "mine" ? "mine" : "workspace") : undefined;
  if (which !== "mine" && !admin && !ownsAgent(agent, userId, membership.roleIds)) {
    throw new ForbiddenError("Only an admin or the agent's owner can see who thinks for it", "agent.not_owner");
  }
  return { agent, admin, membership, scope: which };
}

/**
 * The team's right hand as its AI settings see it (ADR 0137 §1, amended 2026-11-04): it is on no computer and its owner
 * is the workspace's, so on a plan (`account`, the one asked for else its own) the computer is that account's and the
 * plan is its owner's. With none yet, the computer a plan would sign in on for the caller: the workspace's own, else
 * the first one the caller connected, and the plan would be the caller's. Every other agent is itself.
 */
async function settingsAgent(db: Database, agent: Agent, userId: string, account?: unknown): Promise<Agent> {
  if (!isRightHand(agent)) return agent;
  const id = typeof account === "string" && account ? account : account === undefined ? agent.brainAccountId : null;
  if (id) {
    const [row] = await db
      .select({ machineId: schema.machineAccounts.machineId, ownerId: schema.machineAccounts.createdBy })
      .from(schema.machineAccounts)
      .where(and(eq(schema.machineAccounts.orgId, agent.orgId), eq(schema.machineAccounts.id, id)));
    return { ...agent, machineId: row?.machineId ?? null, ownerUserId: row?.ownerId ?? null };
  }
  const [machine] = await db
    .select({ id: schema.machines.id })
    .from(schema.machines)
    .where(
      and(
        eq(schema.machines.orgId, agent.orgId),
        isNull(schema.machines.deletedAt),
        sql`(${schema.machines.kind} in ('managed', 'host') or ${schema.machines.pairedByUserId} = ${userId})`,
      ),
    )
    .orderBy(sql`${schema.machines.kind} = 'managed' desc`, schema.machines.createdAt)
    .limit(1);
  return { ...agent, machineId: machine?.id ?? null, ownerUserId: userId };
}

/** The computers the caller may give the agent (the same rule as `setAgentComputerTarget`), with their options. */
async function candidateMachines(
  db: Database,
  userId: string,
  orgId: string,
  admin: boolean,
  current: string | null,
  model?: string | null,
): Promise<BrainMachineOptions[]> {
  const rows = await db
    .select()
    .from(schema.machines)
    .where(and(eq(schema.machines.orgId, orgId), isNull(schema.machines.deletedAt)));
  return rows
    .filter(
      (m) =>
        (admin || m.kind !== "connected" || m.pairedByUserId === userId || m.id === current) &&
        (mayBeHome(m) || m.id === current),
    )
    .map((m) => ({
      machineId: m.id,
      name: m.name,
      online: shownReachable(m),
      os: m.os,
      options: brainOptions(m, { current: model }),
    }));
}

async function agentMachine(db: Database, orgId: string, machineId: string | null) {
  if (!machineId) return null;
  const machine = await getMachine(db, orgId, machineId);
  return machine && !machine.deletedAt ? machine : null;
}

function view(
  agent: Agent,
  machine: MachineRow | null,
  machines: BrainMachineOptions[],
  accounts: BrainAccounts,
  userId: string,
  roleIds: readonly string[] = [],
  admin = false,
): AgentBrainView {
  const brain = brainOf(agent.brain);
  const { replyOwnerOnly, ...listed } = accounts;
  return {
    agentId: agent.id,
    brain,
    model: brain === "model" ? null : agent.brainModel,
    effectiveModel: brain === "model" ? null : (agent.brainModel ?? defaultBrainModel(brain)),
    apiModel: brain === "model" ? agent.model : null,
    fallback: false,
    extraUsage: paysExtraUsage(agent, userId),
    computer: machine
      ? { machineId: machine.id, name: machine.name, online: shownOnline(machine), os: machine.os }
      : null,
    options: brainOptions(machine, { chat: isRightHand(agent), current: agent.brainModel }),
    machines,
    canEdit: true,
    account: agent.brainAccountId,
    accountPinned: agent.brainAccountPinned,
    effort: isBrainEffortSetting(agent.brainEffort) ? agent.brainEffort : null,
    speed: isBrainSpeed(agent.brainSpeed) ? agent.brainSpeed : "standard",
    contextTokens: isContextTokens(agent.contextTokens) ? agent.contextTokens : null,
    ...listed,
    // The right hand keeps its audience: the switch says whether other people's DMs think with the plan. Any other
    // agent answers only its owner when it does itself, or when its plan's "Atender todos" does.
    onlyOwner: isRightHand(agent)
      ? !agent.planForOthers
      : !answersOthers(audienceOf(agent), agent.ownerUserId) || (brain !== "model" && replyOwnerOnly === true),
    // The plan's person (`planPersonOf`) is the caller when the agent has no one person as its owner: then an admin
    // outside its owner role signs their own plan in for it too, as `nextBrainAccount` lets them.
    canUsePlans: planPersonOf(agent, userId) === userId && (admin || ownsAgent(agent, userId, roleIds)),
    // Every plan that serves the workspace is listed for whoever chooses (ADR 0059 §3): no permission lends one.
    canUseOthersPlans: true,
    ownSignIn: Boolean(machine?.pairedByUserId) && machine?.pairedByUserId === agent.ownerUserId,
    ownUsage: Object.fromEntries(
      Object.entries(machine?.executors?.ownUsage ?? {}).map(([k, u]) => [
        k,
        usageFor(u, machine?.pairedByUserId === userId),
      ]),
    ),
    autonomy: agentMissionApproval(agent),
    ...(isRightHand(agent) ? { scope: "workspace" as const } : {}),
  };
}

/**
 * The team's right hand as the caller's own AI makes it (ADR 0137 §11): their row's plan, else no plan (the API brain,
 * which reads as "thinks with the workspace's"). Its plans are the caller's own, plus every one that serves the whole
 * workspace; on the computer of the account (asked for, else theirs), else where a plan would sign in.
 */
async function personalAgent(db: Database, agent: Agent, userId: string, account?: unknown): Promise<Agent> {
  const own = await personalBrain(db, agent.orgId, userId);
  const mine: Agent = {
    ...agent,
    brain: own?.brain ?? "model",
    brainModel: own ? personalModel(own, agent) : null,
    brainEffort: own?.brainEffort ?? null,
    brainAccountId: own?.brainAccountId ?? null,
    brainAccountLentBy: own?.brainAccountLentBy ?? null,
    planForOthers: false,
  };
  if (own && !own.brainAccountId && own.machineId && account === undefined) {
    return { ...mine, machineId: own.machineId, ownerUserId: userId };
  }
  // ponytail: the computer of their first plan, so plans on a second computer don't list here; loop over their
  // computers if self-hosted people connect plans on several.
  const [first] =
    account === undefined && !own
      ? await db
          .select({ id: schema.machineAccounts.id })
          .from(schema.machineAccounts)
          .where(
            and(
              eq(schema.machineAccounts.orgId, agent.orgId),
              eq(schema.machineAccounts.createdBy, userId),
              eq(schema.machineAccounts.status, "active"),
            ),
          )
          .orderBy(schema.machineAccounts.createdAt)
          .limit(1)
      : [];
  if (account === undefined && !own && !first) {
    // Nothing of theirs yet: the workspace's own computer (Cloud), else one they paired before the server's own, so
    // their computer's own sign-in is offered as for any agent they own.
    const [place] = await db
      .select({ id: schema.machines.id })
      .from(schema.machines)
      .where(
        and(
          eq(schema.machines.orgId, agent.orgId),
          isNull(schema.machines.deletedAt),
          sql`(${schema.machines.kind} = 'managed' or ${schema.machines.pairedByUserId} = ${userId})`,
        ),
      )
      .orderBy(sql`${schema.machines.kind} = 'managed' desc`, schema.machines.createdAt)
      .limit(1);
    if (place) return { ...mine, machineId: place.id, ownerUserId: userId };
  }
  return { ...(await settingsAgent(db, mine, userId, account ?? first?.id)), ownerUserId: userId };
}

/** The workspace's key the right hand's model thinks with, in the order its calls take: null where they'd find none. */
async function workspaceKey(db: Database, agent: Agent) {
  const key = await keyInUse(db, agent);
  return key ? { provider: key.provider, label: key.label } : null;
}

/**
 * The workspace's key an agent's model calls take: its own (a key it was given, a custom model's), else its
 * provider's default, else that provider's newest key (`providerKeyOf`); null where they'd find none.
 */
async function keyInUse(db: Database, agent: Agent) {
  const pinned = parseCustomModel(agent.model)?.credentialId ?? agent.credentialId;
  const [provider, defaults, rows] = await Promise.all([
    isAutoModel(agent.model)
      ? orgModelProvider(db, agent.orgId)
      : (modelProvider(agent.model) ?? modelInfoFor(db, agent.model, agent.orgId).then((m) => m?.provider)),
    defaultCredentials(db, agent.orgId),
    db
      .select({
        id: schema.providerCredentials.id,
        provider: schema.providerCredentials.provider,
        label: schema.providerCredentials.label,
        revokedAt: schema.providerCredentials.revokedAt,
      })
      .from(schema.providerCredentials)
      .where(eq(schema.providerCredentials.orgId, agent.orgId))
      .orderBy(asc(schema.providerCredentials.createdAt)),
  ]);
  return (pinned ? rows.find((r) => r.id === pinned && !r.revokedAt) : providerKeyOf(rows, defaults, provider)) ?? null;
}

/** What everyone's DM with the right hand thinks with while they have no AI of their own (its `agents` row). */
async function workspaceAi(db: Database, agent: Agent, userId: string): Promise<RightHandWorkspaceAi> {
  const brain = brainOf(agent.brain);
  if (brain === "model" || !agent.brainAccountId)
    return { brain: "model", ownerId: null, servesYou: true, key: await workspaceKey(db, agent) };
  const ownerId = await accountOwnerOf(db, agent.orgId, agent.brainAccountId);
  if (await accountServes(db, agent.orgId, agent.brainAccountId, userId)) return { brain, ownerId, servesYou: true };
  // A plan kept to its owner: the workspace's key answers this person instead (`rightHandStandIn`), so their row names
  // it rather than saying nobody answers.
  const key = await workspaceKey(db, agent);
  return key ? { brain: "model", ownerId: null, servesYou: true, key } : { brain, ownerId, servesYou: false };
}

async function personalView(db: Database, userId: string, orgId: string, agent: Agent): Promise<AgentBrainView> {
  const mine = await personalAgent(db, agent, userId);
  const machine = await agentMachine(db, orgId, mine.machineId);
  const [accounts, fallback] = await Promise.all([
    brainAccounts(db, userId, orgId, mine, machine),
    workspaceAi(db, agent, userId),
  ]);
  return {
    ...view(mine, machine, [], accounts, userId),
    apiModel: null,
    scope: "mine",
    workspaceAi: fallback,
    // It serves the caller alone: their own computer's sign-in too, as for any agent they own.
    onlyOwner: true,
    ownSignIn: Boolean(machine?.pairedByUserId) && machine?.pairedByUserId === userId,
  };
}

/**
 * `PUT …/agents/{id}/brain` for the right hand's `mine` (ADR 0137 §11): any member gives their own DM with it one of
 * their plans, or someone else's that serves the whole workspace (ADR 0059 §3); `brain: "model"` or `account: null`
 * goes back to the workspace's. Audited.
 */
async function setPersonalBrain(
  deps: BrainDeps,
  userId: string,
  orgId: string,
  agent: Agent,
  input: AgentBrainInput,
): Promise<AgentBrainView> {
  const { db } = deps;
  const current = await personalBrain(db, orgId, userId);
  if (input.brain !== undefined && !isBrainKind(input.brain)) {
    throw new ValidationError("Choose model, claude_code, codex or cursor", "brain.invalid");
  }
  const from = current
    ? { brain: current.brain, model: current.brainModel, account: current.brainAccountId, effort: current.brainEffort }
    : null;
  // Their DM's runs parked on a plan (its limit, its computer) go on with the new choice now, not at the old plan's reset.
  const audit = async (to: unknown) => {
    await recordAudit(db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "agent.brain",
      target: { type: "agent", id: agent.id },
      details: { scope: "mine", from, to },
    });
    await wakeAgentUsageWaits(db, orgId, agent.id, { person: userId }).catch(() => null);
  };
  // A model or effort alone on the computer's own sign-in stays on it: that row has no account to keep.
  const onSignIn =
    input.account === undefined &&
    current &&
    !current.brainAccountId &&
    (input.brain ?? current.brain) === current.brain;
  const signIn =
    onSignIn ||
    (input.account === null && typeof input.brain === "string" && isComputerBrain(input.brain as BrainKind));
  if (input.brain === "model" || (input.account === null && !signIn)) {
    if (current) {
      await db
        .delete(schema.rightHandBrains)
        .where(and(eq(schema.rightHandBrains.orgId, orgId), eq(schema.rightHandBrains.userId, userId)));
      // Their DM thinks with the workspace's AI from now on: where none answers them (no key, no plan that serves
      // them), the save would say it went through while every message of theirs fails with no AI. Refused, so they
      // keep their own and the screen says why. Asked after the delete, as their DM will read it; not in one
      // transaction, as the gateway reads keys on its own connection.
      if (deps.ai) {
        const refused = await refuseNoWorkspaceAi({ ...deps.ai, db }, agent, userId).catch((e: unknown) => e);
        if (refused) {
          await db.insert(schema.rightHandBrains).values(current).onConflictDoNothing();
          throw refused;
        }
      }
      await audit(null);
    }
    return personalView(db, userId, orgId, agent);
  }
  if (signIn) {
    const brain = (input.brain ?? current?.brain) as ComputerBrainKind;
    return setPersonalSignIn(deps, userId, orgId, agent, brain, input, current, audit);
  }
  const accountId = typeof input.account === "string" && input.account ? input.account : current?.brainAccountId;
  if (!accountId) {
    throw new ValidationError(
      "The team's right hand thinks with a plan signed in as an account",
      "brain.right_hand_account",
    );
  }
  const [placed] = await db
    .select({ machineId: schema.machineAccounts.machineId })
    .from(schema.machineAccounts)
    .where(and(eq(schema.machineAccounts.orgId, orgId), eq(schema.machineAccounts.id, accountId)));
  const account = placed ? await getListedAccount(db, orgId, placed.machineId, accountId) : null;
  const brain = (input.brain as BrainKind | undefined) ?? (account?.kind as BrainKind | undefined);
  if (!account || !brain || account.kind !== brain || !isComputerBrain(brain)) {
    throw new ValidationError("Choose an account of this brain", "account.invalid", { brain: brain ?? null });
  }
  const lent = account.createdBy !== userId;
  if (!(await accountServes(db, orgId, account.id, userId))) {
    throw new ForbiddenError("This plan thinks only for the person who connected it", "account.not_owner");
  }
  const changed = !current || current.brain !== brain || current.brainAccountId !== account.id;
  let moved: { id: string } | undefined;
  const machine = await agentMachine(db, orgId, account.machineId);
  if (changed) {
    const option = brainOptions(machine, { chat: true }).find((o) => o.kind === brain);
    if (!machine || !option?.available) {
      throw new ConflictError(
        machine ? `${BRAIN_NAMES[brain]} isn't available on ${machine.name}` : "The plan's computer is gone",
        machine ? "brain.unavailable" : "brain.no_computer",
        { brain, reason: option?.reason ?? "no_computer", computer: machine?.name ?? null },
      );
    }
    // A login made for one agent thinks for one: the right hand may share it only with nobody else.
    if (!account.shared) {
      const [other] = await db
        .select({ id: schema.agents.id, name: schema.agents.name })
        .from(schema.agents)
        .where(
          and(
            eq(schema.agents.orgId, orgId),
            eq(schema.agents.brainAccountId, account.id),
            ne(schema.agents.id, agent.id),
            isNull(schema.agents.archivedAt),
          ),
        );
      // Someone else's login stays with the agent that has it: only its owner moves it.
      if (other && (input.moveAccount !== true || lent)) {
        throw new ConflictError(`That account already thinks for ${other.name}`, "account.in_use", {
          agent: other.name,
          agentId: other.id,
        });
      }
      moved = other;
    }
  }
  const kindChanged = current?.brain !== brain;
  const carried = isAutoModel(current?.brainModel) ? AUTO_MODEL : null;
  const model =
    input.model !== undefined
      ? normalizeBrainModel(brain, input.model, kindChanged ? null : current?.brainModel, machine)
      : kindChanged
        ? carried
        : (current?.brainModel ?? null);
  if (input.effort !== undefined && input.effort !== null && !isBrainEffortSetting(input.effort)) {
    throw new ValidationError("Choose auto, low, medium, high, xhigh or max", "brain.invalid_effort");
  }
  const effort =
    input.effort !== undefined
      ? (input.effort as BrainEffortSetting | null)
      : kindChanged
        ? null
        : current?.brainEffort;
  const accountChanged = current?.brainAccountId !== account.id;
  const lentBy = !lent ? null : accountChanged ? userId : (current?.brainAccountLentBy ?? userId);
  const values = {
    brain,
    brainModel: model,
    brainAccountId: account.id,
    machineId: null,
    brainAccountLentBy: lentBy,
    brainEffort: effort ?? null,
    updatedAt: new Date(),
  };
  const released = await db.transaction(async (tx) => {
    const released = moved ? await releaseAgents(tx, orgId, [account.id], new Date(), [moved.id]) : [];
    await tx
      .insert(schema.rightHandBrains)
      .values({ orgId, userId, ...values })
      .onConflictDoUpdate({ target: [schema.rightHandBrains.orgId, schema.rightHandBrains.userId], set: values });
    return released;
  });
  forgetAgents(orgId, released);
  await wakeAgentsBrainWaits(deps, orgId, released);
  await audit({ brain, model, account: account.id, effort: effort ?? null });
  if (moved) {
    await recordAudit(db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "account.moved",
      target: { type: "machine_account", id: account.id },
      details: { from: moved.id, to: agent.id, scope: "mine" },
    });
  }
  if (lent && accountChanged) {
    await recordAudit(db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "account.lent",
      target: { type: "machine_account", id: account.id },
      details: { agentId: agent.id, owner: account.createdBy, scope: "mine" },
    });
  }
  return personalView(db, userId, orgId, agent);
}

/** Throws `brain.workspace_no_ai` when the right hand, as `userId`'s DM sees it now, has no AI to answer them. */
async function refuseNoWorkspaceAi(deps: AiStatusDeps, agent: Agent, userId: string) {
  const { agentAiState } = await import("./ai-status");
  const ai = await agentAiState(deps, agent, undefined, userId);
  if (ai.state !== "no_ai") return null;
  throw new ConflictError(
    "The workspace's AI can't answer you: keep your own AI or add one first",
    "brain.workspace_no_ai",
    {
      reason: ai.reason ?? null,
    },
  );
}

/**
 * The right hand's `mine` on the plan the caller's own computer is signed in to (`account: null`), as any agent they
 * own may think with it: a computer they paired, where that plan is available.
 */
async function setPersonalSignIn(
  deps: BrainDeps,
  userId: string,
  orgId: string,
  agent: Agent,
  brain: ComputerBrainKind,
  input: AgentBrainInput,
  current: Awaited<ReturnType<typeof personalBrain>>,
  audit: (to: unknown) => Promise<unknown>,
): Promise<AgentBrainView> {
  if (accountOnlyBrain(brain)) {
    throw new ValidationError("Choose an account of this brain", "account.invalid", { brain });
  }
  const { db } = deps;
  // The computers they paired, the one it already uses first: the first where this plan is available.
  const theirs = await db
    .select()
    .from(schema.machines)
    .where(
      and(
        eq(schema.machines.orgId, orgId),
        eq(schema.machines.pairedByUserId, userId),
        isNull(schema.machines.deletedAt),
      ),
    )
    .orderBy(
      sql`${schema.machines.id} = ${current?.machineId ?? null}::uuid desc nulls last`,
      schema.machines.createdAt,
    );
  if (theirs.length === 0) {
    throw new ForbiddenError(
      "Only the person who connected a computer thinks with its own sign-in",
      "account.not_owner",
    );
  }
  const options = (m: MachineRow) => brainOptions(m, { chat: true }).find((o) => o.kind === brain);
  const machine = theirs.find((m) => options(m)?.available) ?? (theirs[0] as MachineRow);
  const option = options(machine);
  if (!option?.available) {
    throw new ConflictError(`${BRAIN_NAMES[brain]} isn't available on ${machine.name}`, "brain.unavailable", {
      brain,
      reason: option?.reason ?? "no_computer",
      computer: machine.name,
    });
  }
  const kindChanged = current?.brain !== brain;
  if (input.effort !== undefined && input.effort !== null && !isBrainEffortSetting(input.effort)) {
    throw new ValidationError("Choose auto, low, medium, high, xhigh or max", "brain.invalid_effort");
  }
  const model =
    input.model !== undefined
      ? normalizeBrainModel(brain, input.model, kindChanged ? null : current?.brainModel, machine)
      : kindChanged
        ? isAutoModel(current?.brainModel)
          ? AUTO_MODEL
          : null
        : (current?.brainModel ?? null);
  const effort =
    input.effort !== undefined
      ? (input.effort as BrainEffortSetting | null)
      : kindChanged
        ? null
        : current?.brainEffort;
  const values = {
    brain,
    brainModel: model,
    brainAccountId: null,
    machineId: machine.id,
    brainAccountLentBy: null,
    brainEffort: effort ?? null,
    updatedAt: new Date(),
  };
  await db
    .insert(schema.rightHandBrains)
    .values({ orgId, userId, ...values })
    .onConflictDoUpdate({ target: [schema.rightHandBrains.orgId, schema.rightHandBrains.userId], set: values });
  await audit({ brain, model, account: null, machine: machine.id, effort: effort ?? null });
  return personalView(db, userId, orgId, agent);
}

/** `GET …/agents/{id}/brain`: the choice, the computer and what it can offer. */
export async function getAgentBrain(
  deps: BrainDeps,
  userId: string,
  orgId: string,
  agentId: string,
  /** The team's right hand: `mine` or `workspace` (the default). Ignored for every other agent. */
  scope?: unknown,
): Promise<AgentBrainView> {
  const access = await agentBrainAccess(deps.db, userId, orgId, agentId, scope);
  if (access.scope === "mine") return personalView(deps.db, userId, orgId, access.agent);
  const { admin } = access;
  const { roleIds } = access.membership;
  const agent = await settingsAgent(deps.db, access.agent, userId);
  const machineLook = agentMachine(deps.db, orgId, agent.machineId);
  const { providerCredentials } = schema;
  const [machine, machines, accounts, keys, inUse] = await Promise.all([
    machineLook,
    candidateMachines(deps.db, userId, orgId, admin, agent.machineId, agent.brainModel),
    machineLook.then((m) => brainAccounts(deps.db, userId, orgId, agent, m, admin, roleIds)),
    deps.db
      .select({ id: providerCredentials.id, provider: providerCredentials.provider })
      .from(providerCredentials)
      .where(and(eq(providerCredentials.orgId, orgId), isNull(providerCredentials.revokedAt))),
    brainOf(agent.brain) === "model" ? keyInUse(deps.db, agent) : null,
  ]);
  return {
    ...view(agent, machine, machines, accounts, userId, roleIds, admin),
    keys,
    keyId: inUse?.id ?? null,
    ...(access.scope ? { workspaceAi: await workspaceAi(deps.db, access.agent, userId) } : {}),
  };
}

/**
 * `GET …/brain-machines`: what a new agent could think with ("Criar agente"), before it exists: the computers its
 * creator may give it, with what each offers. The choice is saved on the agent once created.
 */
export async function newAgentBrainMachines(
  deps: BrainDeps,
  userId: string,
  orgId: string,
): Promise<BrainMachineOptions[]> {
  const membership = await requirePermission(deps.db, userId, orgId, "create_agents");
  return candidateMachines(deps.db, userId, orgId, can(membership, "manage_agents"), null);
}

export interface AgentBrainInput {
  /** The team's right hand: `mine` (the caller's own AI) or `workspace` (the default). Ignored for any other agent. */
  scope?: unknown;
  brain?: unknown;
  /** Omitted = keep it (or the default when the brain changes); null = the brain's default. */
  model?: unknown;
  /** Ignored: older apps still send it (the API never stands in for a computer, ADR 0032). */
  fallback?: unknown;
  /** Ignored: older apps still send it (paid extra usage follows the plan, ADR 0118). */
  extraUsage?: unknown;
  /**
   * "Atende outras pessoas" turned off (ADR 0059 §5): true, only its owner talks
   * to it; false, whoever its "who can talk" list lets in (everyone with no
   * list). Omitted = keep it; a switch onto a plan makes it its owner's only,
   * until its owner or an admin lets more people in.
   */
  onlyOwner?: unknown;
  /**
   * The account its computer brain runs with (ADR 0041): an account on the
   * agent's computer of the brain's kind, or null for the computer's own
   * sign-in. One of the agent's owner's accounts, chosen by its owner or an admin.
   * Omitted = keep it (cleared when the brain kind changes).
   */
  account?: unknown;
  /** The account thinks for another agent: take it from that one, which loses it (`releaseAgents`). */
  moveAccount?: unknown;
  /** "Só esta conta" (ADR 0041 §6). Omitted = keep it. */
  accountPinned?: unknown;
  /** `low`…`max`, `auto` (picked per run), or null for the CLI's default. Omitted = keep it. */
  effort?: unknown;
  /** `standard` or `fast`, kept through any change of brain, account or model. Omitted = keep it. */
  speed?: unknown;
  /** One of `CONTEXT_LIMITS`, or null for the model's window; kept through brain switches. Omitted = keep it. */
  contextTokens?: unknown;
}

const EVERYONE: AgentAudience = { mode: "everyone", userIds: [], roleIds: [] };

/**
 * Who it answers after this change. A move onto a plan account keeps it: whom an agent there answers besides its owner
 * is the account's "Atender todos" (`replyAllowsSql`). A computer's own sign-in has no account, so a switch onto it
 * (`ontoOwnSignIn`) makes it its owner's only (ADR 0059 §5). Older apps' "Atende outras pessoas" (`onlyOwner`) still
 * narrows or widens the agent itself.
 */
function nextAudience(agent: Agent, ontoOwnSignIn: boolean, onlyOwner: boolean | undefined): AgentAudience {
  const current = audienceOf(agent);
  // One that already answers its owner alone keeps its mode: "Só algumas pessoas" with nobody picked stays that.
  const narrow = (a: AgentAudience) => (answersOthers(a, agent.ownerUserId) ? OWNER_ONLY : a);
  const base = ontoOwnSignIn ? narrow(current) : current;
  if (onlyOwner === undefined) return base;
  if (onlyOwner) return narrow(base);
  if (answersOthers(base, agent.ownerUserId)) return base;
  // Its "who can talk" list decides who comes back: it stays while the agent is its owner's only. One a person
  // restricted ("Só algumas pessoas ou cargos", even with nobody picked yet) stays restricted: never everyone.
  const kept = agent.audienceUserIds.length > 0 || agent.audienceRoleIds.length > 0 || agent.audienceMode === "people";
  return kept ? { mode: "people", userIds: agent.audienceUserIds, roleIds: agent.audienceRoleIds } : EVERYONE;
}

/**
 * `PUT …/agents/{id}/brain` (an admin or the agent's owner). Audited, with `options.audit` added to the entry. What it
 * thinks with becomes what new agents start with, unless `options.remember` is false.
 */
export async function setAgentBrain(
  deps: BrainDeps,
  userId: string,
  orgId: string,
  agentId: string,
  input: AgentBrainInput,
  options: {
    remember?: boolean;
    audit?: Record<string, unknown>;
    /** Called in its transaction when the save lets more people talk to it on its owner's plan (`planOpened`). */
    onPlanOpened?: () => void;
  } = {},
): Promise<AgentBrainView> {
  const access = await agentBrainAccess(deps.db, userId, orgId, agentId, input.scope);
  const { admin, membership } = access;
  const { roleIds } = membership;
  if (access.scope === "mine") return setPersonalBrain(deps, userId, orgId, access.agent, input);
  const rightHand = isRightHand(access.agent);
  const asked = isBrainKind(input.brain) ? input.brain : brainOf(access.agent.brain);
  // Moved there only once the save's checks pass (`homeOnAccount` below); until then it is read as if it were there.
  const home =
    !rightHand && !access.agent.machineId && typeof input.account === "string" && input.account
      ? await accountHome(deps.db, orgId, input.account, asked)
      : null;
  const agent = await settingsAgent(
    deps.db,
    home ? { ...access.agent, machineId: home.id } : access.agent,
    userId,
    input.account,
  );
  const from = brainOf(agent.brain);
  if (input.brain !== undefined && !isBrainKind(input.brain)) {
    throw new ValidationError("Choose model, claude_code, codex or cursor", "brain.invalid");
  }
  if (input.onlyOwner !== undefined && typeof input.onlyOwner !== "boolean") {
    throw new ValidationError("onlyOwner is on or off", "brain.invalid");
  }
  if (input.accountPinned !== undefined && typeof input.accountPinned !== "boolean") {
    throw new ValidationError("accountPinned is on or off", "brain.invalid");
  }
  const pinned = (input.accountPinned as boolean | undefined) ?? agent.brainAccountPinned;
  const brain = (input.brain as BrainKind | undefined) ?? from;
  const changed = brain !== from;
  const [machine, machines] = await Promise.all([
    agentMachine(deps.db, orgId, agent.machineId),
    candidateMachines(deps.db, userId, orgId, admin, agent.machineId, agent.brainModel),
  ]);
  if (changed && isComputerBrain(brain)) {
    const option = brainOptions(machine, { chat: rightHand }).find((o) => o.kind === brain);
    if (!option?.available) {
      throw new ConflictError(
        machine
          ? `${BRAIN_NAMES[brain]} isn't available on ${machine.name}`
          : "The agent needs a connected computer first",
        machine ? "brain.unavailable" : "brain.no_computer",
        { brain, reason: option?.reason ?? "no_computer", computer: machine?.name ?? null },
      );
    }
  }
  // "Automático" is one choice for every brain: it stays through a switch (and while on the API brain, for
  // the next one), so an agent born automatic is automatic on Claude Code or Codex too. A fixed model belongs to
  // its brain: another brain starts on its default.
  const carried = isAutoModel(agent.brainModel) ? AUTO_MODEL : null;
  const model =
    input.model !== undefined
      ? normalizeBrainModel(brain, input.model, changed ? null : agent.brainModel, machine)
      : brain === "model" || changed
        ? carried
        : agent.brainModel;
  // The right hand put on a plan starts with "Atende outras pessoas" off: never carried over from whoever set it before
  // (an admin while it was on a key, or another plan's owner).
  const newPlan = rightHand && typeof input.account === "string" && input.account !== access.agent.brainAccountId;
  const next = await nextBrainAccount(deps.db, userId, orgId, agent, brain, changed, machine, input.account, {
    move: input.moveAccount === true,
    admin,
    roleIds,
  });
  const account = next.id;
  // On a plan the right hand thinks with an account, never a computer's own sign-in: that names its computer.
  if (rightHand && brain !== "model" && !account) {
    throw new ValidationError(
      "The team's right hand thinks with a plan signed in as an account",
      "brain.right_hand_account",
    );
  }
  // Its plan is whoever signed it in: they give it to the right hand, or someone who may use other people's plans.
  // "Atende outras pessoas" is as for any agent on its owner's plan (ADR 0059 §5): the plan's owner chooses, an admin
  // may override, and the plan's owner hears it by email (`planOpened` below).
  const handsOver =
    rightHand && agent.ownerUserId !== userId && account !== null && account !== access.agent.brainAccountId;
  if (handsOver && !(await accountServes(deps.db, orgId, account, null))) {
    throw new ForbiddenError("Only the plan's owner gives it to the team's right hand", "account.not_owner");
  }
  // Who gave it someone else's plan (ADR 0059 §3): kept while the account stays, else whoever gives one now.
  const accountChanged = account !== agent.brainAccountId;
  const lentBy = !accountChanged ? (agent.brainAccountLentBy ?? null) : next.lent || handsOver ? userId : null;
  const lentNow = accountChanged && lentBy !== null;
  const planOwner = lentBy && account ? await accountOwnerOf(deps.db, orgId, account) : agent.ownerUserId;
  // The plan changes hands (someone else's given now, or back from one): it starts as on a new plan.
  const ownerSwitch = accountChanged && (lentBy !== null || agent.brainAccountLentBy != null);
  if (input.effort !== undefined && input.effort !== null && !isBrainEffortSetting(input.effort)) {
    throw new ValidationError("Choose auto, low, medium, high, xhigh or max", "brain.invalid_effort");
  }
  const effort = input.effort === undefined ? agent.brainEffort : (input.effort as BrainEffortSetting | null);
  if (input.speed !== undefined && !isBrainSpeed(input.speed)) {
    throw new ValidationError("Choose standard or fast", "brain.invalid_speed");
  }
  // The right hand has no speed of its own: each person's DM thinks with their plan.
  const speed = rightHand || input.speed === undefined ? agent.brainSpeed : input.speed;
  if (input.contextTokens !== undefined && input.contextTokens !== null && !isContextLimit(input.contextTokens)) {
    throw new ValidationError("Choose 200000, 400000 or 1000000 tokens", "brain.invalid_context");
  }
  const contextTokens =
    input.contextTokens === undefined ? agent.contextTokens : (input.contextTokens as number | null);
  // The right hand keeps its audience: "Atende outras pessoas" is its own switch, off when it moves onto a plan.
  // Already on a plan, another kind of plan (Claude to ChatGPT) is not a move onto one: whoever its owner let in stays.
  const ontoOwnSignIn =
    isComputerBrain(brain) && account === null && (ownerSwitch || (changed && !isComputerBrain(from)));
  const to = rightHand ? audienceOf(agent) : nextAudience(agent, ontoOwnSignIn, input.onlyOwner as boolean | undefined);
  const audience = to.mode === agent.audienceMode ? null : to;
  const planForOthers = !rightHand
    ? agent.planForOthers
    : input.onlyOwner !== undefined
      ? !input.onlyOwner
      : (changed && isComputerBrain(brain)) || newPlan
        ? false
        : agent.planForOthers;
  if (home) await homeOnAccount(deps, userId, orgId, agentId, home);
  // Choosing a model its plan refused for this key (switched off there) asks the plan again: the next turn tries it.
  const picked = typeof input.model === "string" ? planModelById(input.model) : undefined;
  if (account && picked) {
    const { machineAccounts } = schema;
    await deps.db
      .update(machineAccounts)
      .set({ usage: sql`${machineAccounts.usage} #- ${`{models,${picked.id}}`}::text[]` })
      .where(
        and(
          eq(machineAccounts.orgId, orgId),
          eq(machineAccounts.id, account),
          sql`${machineAccounts.usage}->'models' ? ${picked.id}`,
        ),
      );
  }
  const accounts = await brainAccounts(deps.db, userId, orgId, agent, machine, admin, roleIds);
  const thinks =
    changed ||
    model !== agent.brainModel ||
    account !== agent.brainAccountId ||
    effort !== agent.brainEffort ||
    speed !== agent.brainSpeed ||
    contextTokens !== agent.contextTokens ||
    planForOthers !== agent.planForOthers ||
    pinned !== agent.brainAccountPinned;
  if (!thinks && !audience) return view(agent, machine, machines, accounts, userId, roleIds, admin);
  const { row, released } = await deps.db.transaction(async (tx) => {
    // A login made for one agent thinks for one: the check is taken again under its row's lock, so two agents
    // picking it at once can't both have it.
    if (account && account !== agent.brainAccountId) {
      const [locked] = await tx
        .select({ shared: schema.machineAccounts.shared })
        .from(schema.machineAccounts)
        .where(and(eq(schema.machineAccounts.orgId, orgId), eq(schema.machineAccounts.id, account)))
        .for("update");
      if (locked && !locked.shared) {
        const [other] = await tx
          .select({ id: schema.agents.id })
          .from(schema.agents)
          .where(
            and(
              eq(schema.agents.orgId, orgId),
              eq(schema.agents.brainAccountId, account),
              ne(schema.agents.id, agentId),
              isNull(schema.agents.archivedAt),
            ),
          );
        if (other && other.id !== next.from?.agentId) {
          throw new ConflictError("That account already thinks for another agent", "account.in_use");
        }
        // Nor for people's right hand (ADR 0137 §11) too: the screens said it moves here.
        if (!rightHand) {
          await tx
            .delete(schema.rightHandBrains)
            .where(and(eq(schema.rightHandBrains.orgId, orgId), eq(schema.rightHandBrains.brainAccountId, account)));
        }
      }
    }
    const released = next.from ? await releaseAgents(tx, orgId, [next.from.accountId]) : [];
    const [row] = await tx
      .update(schema.agents)
      .set({
        brain,
        brainModel: model,
        brainAccountId: account,
        brainAccountLentBy: lentBy,
        brainAccountPinned: pinned,
        brainEffort: effort,
        brainSpeed: speed,
        contextTokens,
        planForOthers,
        // The people and roles lists stay while it is its owner's only, for when it is let out again.
        ...(audience
          ? {
              audienceMode: audience.mode,
              ...(audience.mode === "everyone" ? { audienceUserIds: [], audienceRoleIds: [] } : {}),
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(schema.agents.id, agentId), eq(schema.agents.orgId, orgId)))
      .returning()
      .catch((error: unknown) => {
        // The account was removed meanwhile (the computer, its owner): the same answer as a stale choice.
        if (account && isForeignKeyViolation(error)) {
          throw new ValidationError("That account is no longer on this computer", "account.invalid");
        }
        throw error;
      });
    // A move onto a plan account opens it to nobody: its "Atender todos" does (`setAccountPermissions` tells its
    // owner). Onto a computer's own sign-in it answered nobody there before.
    const planFrom =
      (changed || ownerSwitch) && isComputerBrain(brain) && account === null ? OWNER_ONLY : audienceOf(agent);
    let opened = false;
    if (row && audience) {
      await dropMailIfWidened(tx, orgId, agentId, agent.ownerUserId, audienceOf(agent), audienceOf(row), userId);
      const to = { ...audience, consultable: agent.consultable };
      opened = await audienceChanged(tx, orgId, userId, row, audienceOf(agent), to, planFrom);
    } else if (row && rightHand) {
      if (planForOthers && !agent.planForOthers) {
        const plan = { id: row.id, brain: row.brain, ownerUserId: agent.ownerUserId };
        opened = await planOpened(tx, orgId, userId, plan, OWNER_ONLY, audienceOf(row));
      }
    } else if (row && changed) opened = await planOpened(tx, orgId, userId, row, planFrom, audienceOf(row));
    if (opened) options.onPlanOpened?.();
    return { row, released };
  });
  caches.agents.delete(`${orgId}:${agentId}`);
  if (audience) caches.agents.delete(`${orgId}:team`);
  forgetAgents(orgId, released);
  await wakeAgentsBrainWaits(deps, orgId, released);
  // Another model chosen: the note that its model left its plan's list is done.
  if (changed || model !== agent.brainModel || account !== agent.brainAccountId) {
    await resolveNotifications(deps, orgId, {
      groupKeyPrefix: planModelDroppedGroup(agentId),
      kind: "plan_model_dropped",
    });
  }
  if (thinks) {
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "agent.brain",
      target: { type: "agent", id: agentId },
      details: {
        from: {
          brain: from,
          model: agent.brainModel,
          account: agent.brainAccountId,
          effort: agent.brainEffort,
          speed: agent.brainSpeed,
          contextTokens: agent.contextTokens,
          accountPinned: agent.brainAccountPinned,
        },
        to: { brain, model, account, effort, speed, contextTokens, accountPinned: pinned },
        ...(rightHand ? { planForOthers: { from: agent.planForOthers, to: planForOthers } } : {}),
        ...options.audit,
      },
    });
  }
  if (lentNow && account) {
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "account.lent",
      target: { type: "machine_account", id: account },
      details: { agentId, owner: planOwner },
    });
  }
  if (next.from) {
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "account.moved",
      target: { type: "machine_account", id: next.from.accountId },
      details: { from: next.from.agentId, to: agentId },
    });
  }
  // Older apps' "Atende outras pessoas" turned on: the plan's "Atender todos" lets everyone in, where the caller may.
  if (input.onlyOwner === false && account && isComputerBrain(brain) && !rightHand) {
    const { openAccountReplies } = await import("./ai-accounts/permissions");
    if (await openAccountReplies(deps, userId, orgId, account)) options.onPlanOpened?.();
  }
  const saved = row ?? {
    ...agent,
    brain,
    brainModel: model,
    brainAccountId: account,
    brainAccountLentBy: lentBy,
    brainAccountPinned: pinned,
    brainEffort: effort,
    brainSpeed: speed,
    contextTokens,
    planForOthers,
    ...(audience ? { audienceMode: audience.mode } : {}),
  };
  // Never what new agents start with: its plan and its switch are its own.
  if (thinks && options.remember !== false && !rightHand) {
    await rememberAgentSetup(deps.db, membership, setupOfAgent(saved));
  }
  // Another AI, account or model: what waited on the old one (its plan, budget or computer) goes on now, in its line's
  // order. "Só esta conta" changed: a run waiting on its plan may go on with another account now, or comes back to this.
  if (changed || model !== agent.brainModel || account !== agent.brainAccountId || pinned !== agent.brainAccountPinned)
    await wakeAgentsBrainWaits(deps, orgId, [agentId]);
  // The account's `usedBy` changed with it.
  // The right hand's row is on no computer: shown as its settings see it again.
  const shown = rightHand ? await settingsAgent(deps.db, saved, userId) : saved;
  const shownMachine = shown.machineId === machine?.id ? machine : await agentMachine(deps.db, orgId, shown.machineId);
  const fresh =
    account !== agent.brainAccountId || shownMachine !== machine
      ? await brainAccounts(deps.db, userId, orgId, shown, shownMachine, admin, roleIds)
      : accounts;
  return view(shown, shownMachine, machines, fresh, userId, roleIds, admin);
}

/** The computer a plan's account of the brain asked lives on; null for an account of another brain, or none. */
async function accountHome(db: Database, orgId: string, accountId: string, brain: BrainKind) {
  const { machineAccounts, machines } = schema;
  const [home] = await db
    .select({ id: machines.id, kind: machines.kind, accountKind: machineAccounts.kind })
    .from(machineAccounts)
    .innerJoin(machines, eq(machines.id, machineAccounts.machineId))
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId)));
  return home && home.accountKind === brain ? { id: home.id, kind: home.kind } : null;
}

/**
 * An agent with no computer given a plan's account: a plan's panel signs it in on a computer the person may give the
 * agent (`withHomeComputer` in the apps), and the agent moves there. On one of the workspace's own computers (host,
 * managed) the workspace's other agents with none that the person may move there go too, as when the server's own
 * computer joins (`joined` in host-computer.ts); a person's own connected computer homes only the agent they chose.
 */
async function homeOnAccount(
  deps: BrainDeps,
  userId: string,
  orgId: string,
  agentId: string,
  home: { id: string; kind: string },
) {
  await setAgentComputerTarget(deps, userId, orgId, agentId, home.id, { wakeWaits: false });
  if (home.kind !== "host" && home.kind !== "managed") return;
  const { agents } = schema;
  const others = await deps.db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, orgId),
        isNull(agents.machineId),
        isNull(agents.archivedAt),
        isNull(agents.builtin),
        ne(agents.id, agentId),
      ),
    );
  for (const other of others) {
    await setAgentComputerTarget(deps, userId, orgId, other.id, home.id).catch((error: unknown) => {
      if (!(error instanceof ForbiddenError)) throw error;
    });
  }
}

/**
 * The account the agent will run with (ADR 0041 §4, ADR 0059 §1–3): kept
 * when nothing asks otherwise, cleared when the brain kind changes. The choice is among the
 * accounts on the agent's computer, of the brain's kind, that serve everyone in the workspace or are the agent's
 * owner's (one made for one agent that another uses only with `move`), or the computer's own sign-in when they
 * connected it. The agent's owner or an admin chooses. Another person's account (`lent`) is never taken from an
 * agent that thinks with it.
 */
async function nextBrainAccount(
  db: Database,
  userId: string,
  orgId: string,
  agent: Pick<Agent, "id" | "brainAccountId" | "ownerUserId" | "ownerRoleId">,
  brain: BrainKind,
  changed: boolean,
  machine: MachineRow | null,
  input: unknown,
  options: { move: boolean; admin: boolean; roleIds?: readonly string[] },
): Promise<{ id: string | null; lent?: boolean; from?: { accountId: string; agentId: string } }> {
  const kept = changed ? null : agent.brainAccountId;
  if (input === undefined) {
    if (kept === null && accountOnlyBrain(brain)) {
      throw new ValidationError("Choose an account of this brain on the agent's computer", "account.invalid", {
        brain,
      });
    }
    return { id: kept };
  }
  if (input !== null && typeof input !== "string") {
    throw new ValidationError("Choose an account on the agent's computer", "account.invalid");
  }
  const wanted = input || null;
  if (wanted === null && accountOnlyBrain(brain)) {
    throw new ValidationError("Choose an account of this brain on the agent's computer", "account.invalid", {
      brain,
    });
  }
  if (wanted === kept) return { id: kept };
  const chooses = options.admin || ownsAgent(agent, userId, options.roleIds ?? []);
  const owner = planPersonOf(agent, userId);
  if (wanted === null) {
    if (machine && !(chooses && machine.pairedByUserId === owner)) {
      throw new ForbiddenError(
        "The computer's own sign-in thinks only for the agents of whoever connected that computer",
        "account.not_owner",
      );
    }
    return { id: null };
  }
  const row = machine && isComputerBrain(brain) ? await getListedAccount(db, orgId, machine.id, wanted) : null;
  if (!row || row.kind !== brain) {
    throw new ValidationError("Choose an account of this brain on the agent's computer", "account.invalid", {
      brain,
    });
  }
  const lent = row.createdBy !== owner;
  if (!chooses || !(await accountServes(db, orgId, row.id, owner))) {
    throw new ForbiddenError("This plan thinks only for its owner's agents", "account.not_owner");
  }
  // Made for all of its owner's agents there (protocol 29): it thinks for this one too.
  if (row.shared) return { id: row.id, lent };
  const [other] = await db
    .select({ id: schema.agents.id, name: schema.agents.name })
    .from(schema.agents)
    .where(
      and(
        eq(schema.agents.orgId, orgId),
        eq(schema.agents.brainAccountId, row.id),
        ne(schema.agents.id, agent.id),
        isNull(schema.agents.archivedAt),
      ),
    );
  // Someone else's login stays with the agent that has it: only its owner moves it.
  if (other && (!options.move || lent)) {
    throw new ConflictError(`That account already thinks for ${other.name}`, "account.in_use", {
      agent: other.name,
      agentId: other.id,
    });
  }
  return { id: row.id, lent, ...(other ? { from: { accountId: row.id, agentId: other.id } } : {}) };
}

async function accountOwnerOf(db: Executor, orgId: string, accountId: string): Promise<string | null> {
  const [row] = await db
    .select({ ownerId: schema.machineAccounts.createdBy })
    .from(schema.machineAccounts)
    .where(and(eq(schema.machineAccounts.orgId, orgId), eq(schema.machineAccounts.id, accountId)));
  return row?.ownerId ?? null;
}

/**
 * `POST …/ai-accounts/{id}/take-back` (ADR 0059 §3, amended 2026-11-04): the plan's owner takes their account
 * back from an agent someone else gave it to (`agentId`), or from every such agent. Each goes back as when an account
 * goes (`releaseAgents`), its inbox note is done, and each is audited (`account.taken_back`).
 */
export async function takeBackPlan(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  accountId: string,
  agentId?: string,
): Promise<{ agentIds: string[] }> {
  await requirePermission(deps.db, userId, orgId, "read");
  const owner = await accountOwnerOf(deps.db, orgId, accountId);
  if (!owner) throw new NotFoundError("Account not found");
  if (owner !== userId) throw new ForbiddenError("Only the plan's owner takes it back", "account.not_owner");
  const lent = await deps.db
    .select({ id: schema.agents.id, lentBy: schema.agents.brainAccountLentBy })
    .from(schema.agents)
    .where(
      and(
        eq(schema.agents.orgId, orgId),
        eq(schema.agents.brainAccountId, accountId),
        isNotNull(schema.agents.brainAccountLentBy),
        agentId ? eq(schema.agents.id, agentId) : undefined,
      ),
    );
  const ids = await releaseAgents(
    deps.db,
    orgId,
    [accountId],
    new Date(),
    lent.map((a) => a.id),
  );
  forgetAgents(orgId, ids);
  await wakeAgentsBrainWaits(deps, orgId, ids);
  // People's own AI for the right hand (ADR 0137 §11) given this plan: back to the workspace's.
  const rightHand = agentId ? isRightHand(await getAgent(deps.db, orgId, agentId)) : true;
  const personal = rightHand
    ? await deps.db
        .delete(schema.rightHandBrains)
        .where(
          and(
            eq(schema.rightHandBrains.orgId, orgId),
            eq(schema.rightHandBrains.brainAccountId, accountId),
            isNotNull(schema.rightHandBrains.brainAccountLentBy),
            ne(schema.rightHandBrains.userId, userId),
          ),
        )
        .returning({ userId: schema.rightHandBrains.userId })
    : [];
  // Their right hand's user lets the sign-in go now, not at the next change (`machineAgents`), and what waited on
  // the plan's limit goes on with what they think with now.
  if (personal.length > 0) {
    await publishMachineAgentsChanged(deps.pubsub, orgId);
    await wakeAgentsBrainWaits(deps, orgId, await agentsWaitingOn(deps.db, orgId, [accountId]));
  }
  for (const p of personal) {
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "account.taken_back",
      target: { type: "machine_account", id: accountId },
      details: { scope: "mine", lentBy: p.userId },
    });
  }
  for (const a of lent.filter((x) => ids.includes(x.id))) {
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "account.taken_back",
      target: { type: "machine_account", id: accountId },
      details: { agentId: a.id, lentBy: a.lentBy },
    });
  }
  await resolveNotifications(deps, orgId, {
    groupKeyPrefix: planLentGroup(accountId, agentId),
    userIds: [userId],
    kind: "plan_lent",
  });
  return { agentIds: ids };
}

/** The inbox note that a plan serves the whole workspace now (`plan_serves`), with "Mudar para Só eu". */
export const planServesGroup = (accountId: string) => `plan_serves:${accountId}`;

/**
 * `PUT …/ai-accounts/{id}/serves` (ADR 0059 §3): who a plan thinks for, `everyone` in the workspace or only its
 * `owner`, as older apps choose it: "Usar em agentes" set to everyone or its owner alone (`setAccountPermissions`).
 * Only the person who connected it chooses here. Audited (`account.serves`); its `plan_serves` note is done.
 */
export async function setAccountServes(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  accountId: string,
  serves: unknown,
): Promise<{ serves: PlanServes; agentIds: string[] }> {
  if (!isPlanServes(serves)) throw new ValidationError("Choose everyone or owner", "account.invalid_serves");
  await requirePermission(deps.db, userId, orgId, "read");
  const [row] = await deps.db
    .select()
    .from(schema.machineAccounts)
    .where(and(eq(schema.machineAccounts.orgId, orgId), eq(schema.machineAccounts.id, accountId)));
  if (!row || !LISTED_ACCOUNT_STATUSES.includes(row.status)) throw new NotFoundError("Account not found");
  if (row.createdBy !== userId) {
    throw new ForbiddenError("Only the person who connected this plan chooses who it serves", "account.not_owner");
  }
  const logins = (await sameLogins(deps.db, row)).map((l) => l.id);
  const before = servesOf(row.serves);
  const { setAccountPermissions } = await import("./ai-accounts/permissions");
  const { agentIds } = await setAccountPermissions(deps, userId, orgId, accountId, {
    use: { mode: serves, userIds: [], roleIds: [] },
  });
  if (before !== serves) {
    for (const id of logins) {
      await recordAudit(deps.db, {
        orgId,
        actor: { type: "person", id: userId },
        action: "account.serves",
        target: { type: "machine_account", id },
        details: { serves, agents: agentIds },
      });
    }
  }
  for (const id of logins) {
    await resolveNotifications(deps, orgId, {
      groupKeyPrefix: planServesGroup(id),
      userIds: [userId],
      kind: "plan_serves",
    });
  }
  return { serves, agentIds };
}

// ── Missions ────────────────────────────────────────────────────────────────

/** The brain a mission's executor means (`claude` → Claude Code, `codex` → Codex, `agent` → the model). */
export const executorBrain = (executor: string): BrainKind =>
  executor === "codex" ? "codex" : executor === "agent" ? "model" : "claude_code";

export interface MissionBrainView {
  missionId: string;
  /** The override as stored (null = from the executor). */
  brain: BrainKind | null;
  model: string | null;
  effectiveBrain: BrainKind;
  /** What it runs with: the override, the agent's model for that brain, or the brain's default. */
  effectiveModel: string | null;
  options: BrainOption[];
  /** Before Start, the owner or someone who decides. */
  canSetBrain: boolean;
  /** Any time while it is open, the owner or someone who decides. */
  canSetModel: boolean;
}

async function missionBrainView(
  deps: Pick<MissionDeps, "db">,
  mission: MissionRow,
  role: string,
): Promise<MissionBrainView> {
  const [machine, agent] = await Promise.all([
    agentMachine(deps.db, mission.orgId, mission.machineId),
    getAgent(deps.db, mission.orgId, mission.agentId),
  ]);
  const effectiveBrain = isBrainKind(mission.brain) ? mission.brain : executorBrain(mission.executor);
  const agentModel = agent && brainOf(agent.brain) === effectiveBrain ? agent.brainModel : null;
  const actor = role === "owner" || role === "decide";
  const open = OPEN_MISSION_STATUSES.includes(mission.status);
  return {
    missionId: mission.id,
    brain: isBrainKind(mission.brain) ? mission.brain : null,
    model: mission.brainModel,
    effectiveBrain,
    effectiveModel:
      effectiveBrain === "model" ? null : (mission.brainModel ?? agentModel ?? defaultBrainModel(effectiveBrain)),
    options: brainOptions(machine, { current: mission.brainModel ?? agentModel }),
    canSetBrain: actor && mission.status === "proposed",
    canSetModel: actor && open,
  };
}

/** `GET …/missions/{id}/brain`, for whoever reads the mission's conversation. */
export async function getMissionBrain(deps: MissionDeps, userId: string, orgId: string, missionId: string) {
  const { mission, role } = await requireMission(deps, userId, orgId, missionId);
  return missionBrainView(deps, mission, role);
}

/**
 * `PUT …/missions/{id}/brain` (the owner or someone who decides): the brain
 * only before Start; its model any time while the mission is open (the next
 * session or task picks it up). Audited.
 */
export async function setMissionBrain(
  deps: MissionDeps,
  userId: string,
  orgId: string,
  missionId: string,
  input: { brain?: unknown; model?: unknown },
): Promise<MissionBrainView> {
  const { mission, role } = await requireMission(deps, userId, orgId, missionId);
  requireAct(role, "change who does the work");
  requireOpen(mission);
  if (input.brain !== undefined && input.brain !== null && !isBrainKind(input.brain)) {
    throw new ValidationError("Choose model, claude_code or codex", "brain.invalid");
  }
  const brain = input.brain === undefined ? mission.brain : (input.brain as BrainKind | null);
  const brainChanged = (brain ?? null) !== (mission.brain ?? null);
  if (brainChanged && mission.status !== "proposed") {
    throw new ConflictError("Who does the work is chosen before Start", "mission.wrong_status", {
      status: mission.status,
    });
  }
  const effective = isBrainKind(brain) ? brain : executorBrain(mission.executor);
  const machine =
    isComputerBrain(effective) && (brainChanged || input.model !== undefined)
      ? await agentMachine(deps.db, orgId, mission.machineId)
      : null;
  if (brainChanged && isComputerBrain(effective)) {
    const option = brainOptions(machine).find((o) => o.kind === effective);
    if (!option?.available) {
      throw new ConflictError(
        `${effective === "codex" ? "Codex" : "Claude Code"} isn't available on the mission's computer`,
        machine ? "brain.unavailable" : "brain.no_computer",
        { brain: effective, reason: option?.reason ?? "no_computer", computer: machine?.name ?? null },
      );
    }
  }
  const model =
    input.model !== undefined
      ? effective === "model" && (input.model === null || input.model === "")
        ? null
        : normalizeBrainModel(effective, input.model, brainChanged ? null : mission.brainModel, machine)
      : brainChanged
        ? null
        : mission.brainModel;
  // A mission names its model; "Automático" is the agent's own setting, which a mission without one follows.
  if (isAutoModel(model) && model !== mission.brainModel) {
    throw new ValidationError("Choose a model for the mission", "brain.invalid_model", { brain: effective });
  }
  if (!brainChanged && model === mission.brainModel) return missionBrainView(deps, mission, role);
  const row = await deps.db.transaction(async (tx) => {
    const [next] = await tx
      .update(schema.missions)
      .set({ brain: brain ?? null, brainModel: model, updatedAt: new Date() })
      .where(sql`${schema.missions.id} = ${mission.id}::uuid`)
      .returning();
    const details = {
      from: { brain: mission.brain, model: mission.brainModel },
      to: { brain: brain ?? null, model },
    };
    await recordMissionEvent(tx, mission, "brain_changed", { by: userId, ...details });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "mission.brain_changed",
      target: { type: "mission", id: mission.id },
      details,
    });
    return next;
  });
  const current = row ?? { ...mission, brain: brain ?? null, brainModel: model };
  await publishMissionEvent(deps, current, "settings", { brain: brain ?? null, brainModel: model });
  return missionBrainView(deps, current, role);
}

/**
 * What thinks for an agent, for wherever the agent is shown (DM header,
 * profile, cards): the brain, its model's label ("Sonnet 5.5"; null for the
 * model brain, which shows the agent's model) and the computer's name, only
 * for those who may see it (admins and the agent's owner, like Quem pensa).
 * On a plan, the account it thinks with and that plan's limits, for everyone
 * (ADR 0063 §4, §5).
 */
export interface AgentBrainSummary {
  kind: BrainKind;
  model: string | null;
  computer?: string;
  /** A key account's coding plan (`zai`…): its maker's model thinks, through Claude Code. */
  provider?: string;
  /** The account's name ("Claude 2"); a computer's own sign-in by its maker and plan ("Claude Max"). */
  account?: string;
  /** That account's limits as the runner last reported them; absent: not known yet. */
  usage?: PlanUsage;
  /** Set to Rápida where that applies to what it thinks with (ADR 0149); absent: standard speed. */
  speed?: "fast";
  /** An API brain on Automático: the maker its models come from (`agentBrainLines`), whose logo the app shows. */
  maker?: string;
  /**
   * Never set: a plan whose "Atender todos" leaves the viewer out no longer keeps them from writing, since their run
   * thinks on their own plan or asks the plan's owner (`insertPlanAsk`). Kept in the shape the apps read.
   */
  planOwnerOnly?: { ownerUserId: string | null; canOpen: boolean; accountId?: string };
}

/**
 * The label of a computer brain's model ("opus" → "Opus 5.5", "GLM-5.3" on a plan; a typed Codex model as is): what it
 * runs, so a plan's model kept while Claude thinks reads as Sonnet.
 */
export function brainModelLabel(
  kind: BrainKind,
  model: string | null | undefined,
  provider?: string | null,
  machine?: { executors?: schema.MachineExecutors | null } | null,
): string | null {
  if (kind === "model") return null;
  const plan = kind === "claude_code" ? planOf(provider) : undefined;
  if (plan) return planModel(plan, isAutoModel(model) ? null : model).label;
  const stored = model ?? defaultBrainModel(kind);
  if (!stored) return null;
  const value = kind === "claude_code" && !isAutoModel(stored) ? claudeCodeModel(undefined, stored) : stored;
  // By the name its computer's CLI gives it (`withListed`); a full id by its alias's name while the alias runs it.
  const options = brainModelOptions(kind, machine, value);
  const option = options.find((o) => o.value === value) ?? options.find((o) => o.modelId === value);
  // A full id its computer doesn't list (a model pinned on an older CLI) by the catalog's name.
  return option?.label ?? modelLabelOf(value);
}

/**
 * Each agent's brain summary for this viewer (one query for the computers, one for the accounts). Its computer's name
 * shows to its owner and who manages it (`managesAgent`).
 */
export async function agentBrainSummaries(
  db: Database,
  viewerId: string,
  orgId: string,
  agents: readonly (Pick<Agent, "audienceMode" | "audienceUserIds" | "audienceRoleIds" | "consultable"> & {
    id: string;
    brain: string;
    brainModel: string | null;
    machineId: string | null;
    ownerUserId: string | null;
    /** Its owner role (ADR 0085, addendum of 2026-11-21); absent reads as none. */
    ownerRoleId?: string | null;
    brainAccountId?: string | null;
    brainSpeed?: string;
    builtin?: string | null;
  })[],
): Promise<Map<string, AgentBrainSummary>> {
  const out = new Map<string, AgentBrainSummary>();
  const computerIds = [
    ...new Set(agents.filter((a) => brainOf(a.brain) !== "model" && a.machineId).map((a) => a.machineId as string)),
  ];
  const accountIds = [
    ...new Set(
      agents.filter((a) => brainOf(a.brain) !== "model" && a.brainAccountId).map((a) => a.brainAccountId as string),
    ),
  ];
  const [membership, machines, accounts] = await Promise.all([
    computerIds.length || accountIds.length ? getMembership(db, viewerId, orgId) : Promise.resolve(null),
    computerIds.length
      ? db
          .select({
            id: schema.machines.id,
            name: schema.machines.name,
            deletedAt: schema.machines.deletedAt,
            pairer: schema.machines.pairedByUserId,
            executors: schema.machines.executors,
          })
          .from(schema.machines)
          .where(and(eq(schema.machines.orgId, orgId), inArray(schema.machines.id, computerIds)))
      : Promise.resolve([]),
    accountIds.length
      ? db
          .select({
            id: schema.machineAccounts.id,
            ...accountNameColumns,
            usage: schema.machineAccounts.usage,
            createdBy: schema.machineAccounts.createdBy,
          })
          .from(schema.machineAccounts)
          .where(and(eq(schema.machineAccounts.orgId, orgId), inArray(schema.machineAccounts.id, accountIds)))
      : Promise.resolve([]),
  ]);
  const live = new Map(machines.filter((m) => !m.deletedAt).map((m) => [m.id, m]));
  const accountById = new Map(accounts.map((r) => [r.id, r]));
  const reads = membership !== null && !readRefusal(membership.standing);
  for (const given of agents) {
    const a = { ...given, ownerRoleId: given.ownerRoleId ?? null };
    const kind = brainOf(a.brain);
    const machine = a.machineId ? live.get(a.machineId) : undefined;
    const manages = reads && managesAgent(a, viewerId, membership);
    const computer =
      machine && (manages || ownsAgent(a, viewerId, membership?.roleIds ?? [])) ? machine.name : undefined;
    const row = kind !== "model" && a.brainAccountId ? accountById.get(a.brainAccountId) : undefined;
    const provider = kind === "claude_code" ? (row?.provider ?? undefined) : undefined;
    const ownPlan = kind === "claude_code" ? machine?.executors?.claude?.plan : undefined;
    // With no account, the computer's own sign-in thinks only for its pairer's agents (ADR 0059 §3).
    const own =
      kind !== "model" && !a.brainAccountId && machine?.pairer && machine.pairer === a.ownerUserId
        ? {
            account: ownPlan
              ? `${defaultAccountLabel(kind)} ${ownPlan[0]?.toUpperCase()}${ownPlan.slice(1)}`
              : defaultAccountLabel(kind),
            usage: usageFor(machine.executors?.ownUsage?.[kind], machine.pairer === viewerId),
          }
        : null;
    const plan = row
      ? {
          account: accountDisplayName(row, viewerId),
          usage: usageFor(row.usage ?? undefined, row.createdBy === viewerId),
        }
      : own;
    out.set(a.id, {
      kind,
      model: brainModelLabel(kind, a.brainModel, provider, machine),
      ...(kind !== "model" && computer ? { computer } : {}),
      ...(provider ? { provider } : {}),
      ...(plan ? { account: plan.account } : {}),
      ...(plan?.usage ? { usage: plan.usage } : {}),
      ...(a.brainSpeed === "fast" &&
      !isRightHand(a) &&
      speedFits({ kind, provider: row?.provider, model: a.brainModel })
        ? { speed: "fast" as const }
        : {}),
    });
  }
  return out;
}

// ── Contas de IA ────────────────────────────────────────────────────────────

/** A computer of the organization as the AI accounts page needs it. */
export interface AiComputer {
  machineId: string;
  name: string;
  online: boolean;
  /** Its system (`machines.os`), as `BrainComputer.os`. */
  os: string;
  /** The caller connected it. */
  mine: boolean;
  /** The caller adds accounts there (they connected it, or nobody did), on a runner that knows accounts. */
  canAdd: boolean;
  /** Its runner takes coding plans' keys (protocol 20). */
  keys: boolean;
  /**
   * A new sign-in there thinks for all of the caller's agents on it (protocol 29): Claude's, ChatGPT's, Gemini's,
   * Grok Build's (protocol 67) and a coding plan's key.
   */
  shares: {
    claude_code: boolean;
    codex: boolean;
    cursor: boolean;
    opencode: boolean;
    grok: boolean;
    antigravity: boolean;
    devin: boolean;
    key: boolean;
  };
  /** Why a CLI of `brains` can't think there, as `brainOptions` says it. */
  off: Partial<Record<BrainKind, BrainUnavailable>>;
  /** What it can think with now: Claude Code (Claude and the coding plans), Codex (ChatGPT), Cursor, OpenCode, Grok, Antigravity. */
  brains: {
    claude_code: boolean;
    codex: boolean;
    cursor: boolean;
    opencode: boolean;
    grok: boolean;
    antigravity: boolean;
    devin: boolean;
  };
  /**
   * "Conta deste computador": each CLI's own sign-in there, on a computer the caller connected (it is theirs, and
   * the agents on it think with it when no account is picked). Claude Code when `claude auth status` said it is
   * signed in (or its plan's usage is known); Codex once its usage is known. Its plan and usage when known. Never
   * OpenCode: its CLI needs no sign-in, so its presence says nothing about anyone's account (`brains.opencode` and
   * `canAdd` say where its free tier can think, ADR 0132 §6).
   */
  own: Partial<Record<AccountKind, OwnSignIn>>;
}

/** A computer's own sign-in as the AI accounts page lists it. */
export interface OwnSignIn {
  /** The plan the CLI reported (`max`, `pro`…); absent when it didn't say. */
  plan?: string;
  usage?: PlanUsage;
}

export interface AiAccountsView {
  /** The caller's own accounts, on every computer, each with where it is. */
  accounts: (MachineAccountView & { machineId: string; computer: string })[];
  computers: AiComputer[];
}

/** `GET …/ai-accounts` (any member): the caller's plans and keys on the computers, and where they can add one. */
export async function listAiAccounts(deps: BrainDeps, userId: string, orgId: string): Promise<AiAccountsView> {
  await requirePermission(deps.db, userId, orgId, "read");
  const rows = await deps.db
    .select()
    .from(schema.machines)
    .where(and(eq(schema.machines.orgId, orgId), isNull(schema.machines.deletedAt)))
    .orderBy(schema.machines.createdAt);
  const accounts = await Promise.all(
    rows.map(async (m) =>
      (await listMachineAccounts(deps, orgId, m.id, userId))
        .filter((a) => a.mine)
        .map((a) => ({ ...a, machineId: m.id, computer: m.name })),
    ),
  );
  return {
    accounts: accounts.flat(),
    computers: rows.map((m) => {
      // A sign-in there thinks for the team's right hand too, whose turns no sandbox has to hold: what holds Codex's
      // commands on Windows gates an agent's own choice of it, never the sign-in.
      const options = brainOptions(m, { chat: true });
      const can = (kind: BrainKind) => options.some((o) => o.kind === kind && o.available);
      return {
        machineId: m.id,
        name: m.name,
        online: shownReachable(m),
        os: m.os,
        mine: m.pairedByUserId === userId,
        canAdd: mayAddAccounts(m, userId) && m.protocol >= ACCOUNTS_PROTOCOL,
        keys: m.protocol >= PLAN_KEYS_PROTOCOL,
        shares: {
          claude_code: sharesSignIns(m, "claude_code"),
          codex: sharesSignIns(m, "codex"),
          cursor: sharesSignIns(m, "cursor"),
          opencode: sharesSignIns(m, "opencode"),
          grok: sharesSignIns(m, "grok"),
          antigravity: sharesSignIns(m, "antigravity"),
          devin: sharesSignIns(m, "devin"),
          key: sharesSignIns(m, "key"),
        },
        off: Object.fromEntries(options.flatMap((o) => (o.reason ? [[o.kind, o.reason]] : []))),
        brains: {
          claude_code: can("claude_code"),
          codex: can("codex"),
          cursor: can("cursor"),
          opencode: can("opencode"),
          grok: can("grok"),
          antigravity: can("antigravity"),
          devin: can("devin"),
        },
        own: m.pairedByUserId === userId ? ownSignIns(m.executors, can) : {},
      };
    }),
  };
}

/** The CLIs' own sign-ins a computer reported (see `AiComputer.own`). */
function ownSignIns(
  executors: schema.MachineExecutors | null | undefined,
  can: (kind: BrainKind) => boolean,
): Partial<Record<AccountKind, OwnSignIn>> {
  const usage: OwnPlanUsage = executors?.ownUsage ?? {};
  const out: Partial<Record<AccountKind, OwnSignIn>> = {};
  const claude = executors?.claude;
  // A usage read stays after a sign-out (`ownUsage` is never cleared): `claude auth status` saying signed out wins,
  // as it does for the turns (`claudeCodeAvailability`).
  if (can("claude_code") && (claude?.loggedIn === true || (claude?.loggedIn !== false && usage.claude_code)))
    out.claude_code = {
      ...(claude?.plan ? { plan: claude.plan } : {}),
      ...(usage.claude_code ? { usage: usage.claude_code } : {}),
    };
  // Codex's own sign-in as its runner reads it (its app-server's `account/read`: a ChatGPT plan, an API key or a model
  // provider of the computer's own config), or its usage reading from before runners said it.
  const codex = executors?.codex;
  if (can("codex") && (codex?.loggedIn === true || (codex?.loggedIn !== false && usage.codex)))
    out.codex = {
      ...(codex?.plan ? { plan: codex.plan } : {}),
      ...(usage.codex ? { usage: usage.codex } : {}),
    };
  return out;
}

/**
 * The runner each CLI thinks on Windows from: Cursor's keeps each account's sign-in in its folder there (ADR 0228 §7),
 * Grok Build's keeps a turn to Grok's own rules (ADR 0142 §10), the Antigravity CLI's has one Gemini account a computer
 * (ADR 0143 §3). Claude Code, Codex and OpenCode have their own checks.
 */
const WINDOWS_FROM: Readonly<Record<string, number>> = {
  cursor: CLI_COPIES_PROTOCOL,
  grok: GROK_WINDOWS_PROTOCOL,
  antigravity: ANTIGRAVITY_WINDOWS_PROTOCOL,
};

/** A Windows runner too old for `kind` there (`WINDOWS_FROM`). */
export function isWindowsLate(kind: string, machine: { os?: string | null; protocol?: number | null }): boolean {
  const from = WINDOWS_FROM[kind];
  return from !== undefined && machine.os === "windows" && (machine.protocol ?? 0) < from;
}
