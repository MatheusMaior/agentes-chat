import type { TFunction } from "i18next";
import type { Agent, AgentBrainLine, AiStatus, BrainKind, BrainOption, Model } from "../api/types";
import { type PlanChoice, planLabel, planOfAccount } from "./no-ai";
import { apiModelName, apiProviderOf, autoMakerOf, isAuto } from "./providers";

/*
 * The engine an agent thinks and works with, as its icon draws it
 * (`BrainPortrait` / `BrainIcon` in packages/ui):
 * Claude Code or Codex on a computer, or the agent itself through the API.
 * Same names as the UI's `BrainPortraitKind` and `BrainPortraitState`.
 */
export type EngineKind = "claude_code" | "codex" | "agent";
/** `off`: not installed, not logged in, or the computer is offline. */
export type EngineState = "idle" | "working" | "off";

/** An agent's brain (`agents.brain`: model, claude_code, codex) as its engine; anything else is the agent (API). */
export function engineOfBrain(brain: BrainKind | string | null | undefined): EngineKind {
  // ponytail: Cursor, OpenCode, Grok, Antigravity and Devin draw Codex's terminal until they have a portrait of their own (`portrait.js`).
  return brain === "claude_code" || brain === "codex"
    ? brain
    : brain === "cursor" || brain === "opencode" || brain === "grok" || brain === "antigravity" || brain === "devin"
      ? "codex"
      : "agent";
}

/**
 * Whether a built-in area's level is "Run code" for an agent that thinks with a coding CLI on its computer: turned off,
 * its turns are locked to agentes.chat's tools, with no shell or files of the CLI's own (ADR 0252 addendum).
 */
export const runCodeLocksShell = (area: string | null | undefined, brain: BrainKind | string | null | undefined) =>
  area === "sandbox" && engineOfBrain(brain) !== "agent";

/**
 * The line under "Run code" for an agent that thinks with a coding CLI, by its level: off, our tools only; "Files only"
 * (`read`), its CLI's own file tools where the CLI can be held to them (Claude Code's tool allowlist), else ours, never a
 * shell (ADR 0252 addendum 2026-12-03). Null for any other area or agent.
 */
export function runCodeNote(
  t: TFunction,
  area: string | null | undefined,
  brain: BrainKind | string | null | undefined,
  level: string,
): string | null {
  if (!runCodeLocksShell(area, brain)) return null;
  if (level === "read") return t(brain === "claude_code" ? "access.filesOnlyShell" : "access.filesOnlyLocked");
  return t("access.lockedShell");
}

/** A mission's executor (claude, codex, agent) as its engine. */
export function engineOfExecutor(executor: string | null | undefined): EngineKind {
  return executor === "claude" ? "claude_code" : executor === "codex" ? "codex" : "agent";
}

/**
 * How a brain option shows: off when it can't run now (not installed, no
 * computer…) or its computer is offline; the API is always there.
 */
export function engineStateOfOption(
  option: Pick<BrainOption, "kind" | "available">,
  computer?: { online: boolean } | null,
): EngineState {
  if (option.kind === "model") return "idle";
  if (!option.available) return "off";
  return computer && !computer.online ? "off" : "idle";
}

/**
 * What thinks on a plan, in one sentence wherever it's said: the model by the plan that pays for it ("Sonnet pelo
 * plano do Claude", "DeepSeek V4.1 Flash pelo OpenCode Go"), never the program it runs in; the plan alone when
 * nobody chose its model ("Plano do Claude", no "Automático"); with `owner`, whose plan it is.
 */
export function thinksWith(t: TFunction, plan: PlanChoice, model: string | null, owner?: string | null): string {
  const kind =
    plan === "claude" ||
    plan === "chatgpt" ||
    plan === "cursor" ||
    plan === "zen" ||
    plan === "grok" ||
    plan === "gemini" ||
    plan === "devin"
      ? plan
      : "coding";
  const line = model ? kind : (`${kind}Auto` as const);
  return owner
    ? t(`brain.line.${line}Of`, { model: model ?? "", plan: planLabel(t, plan), owner })
    : t(`brain.line.${line}`, { model: model ?? "", plan: planLabel(t, plan) });
}

/**
 * What thinks for an agent, wherever it is shown (DM header, profile card, the phone's "Pensa com"): on a plan its
 * model by that plan (`thinksWith`), else the API model's label. Its computer only where it tells two apart, when
 * the organization's `agents` think on more than one ("… no mac"; a computer's name reaches only its owner and
 * admins). Whoever doesn't see its computer also reads whose plan it is (`owner`). `mark` is the maker's
 * (`ProviderLogo` id: a plan account's own provider when it has one); for the API, Automático's maker (`maker`), else
 * null: the model's own provider is the caller's to read.
 */
/**
 * Who thinks for an agent, web and phone alike: on a plan, the model by the plan that pays for it ("Sonnet pelo plano
 * do Claude"), else the API model, or on Automático the maker of the key it runs on ("Claude"). `mark` falls back to
 * the API's maker.
 */
export function agentThinks(
  t: TFunction,
  agent: Pick<Agent, "id" | "brain" | "model">,
  {
    owner,
    agents,
    models = [],
    status,
  }: {
    owner?: string | null;
    agents?: readonly { brain?: Pick<AgentBrainLine, "computer"> | null }[];
    models?: readonly Model[];
    status?: Pick<AiStatus, "agents">;
  },
) {
  const maker = autoMakerOf(status, agent.id);
  const model = apiModelName(t, agent.model, models.find((m) => m.id === agent.model)?.label, maker);
  const thinks = brainLine(t, agent.brain, model, { owner, ...(agents ? { agents } : {}) });
  return { ...thinks, mark: thinks.mark ?? maker ?? apiProviderOf(agent.model, models) ?? null };
}

/**
 * `short`: the model alone where the line says more ("Opus 5.5" of "Opus 5.5 pelo plano do Claude"), what a header
 * short of room shows (DmPage); null where the line is the model already, or names no model ("Plano do Claude").
 */
export function brainLine(
  t: TFunction,
  brain: AgentBrainLine | null | undefined,
  apiModelLabel: string,
  {
    owner,
    agents = [],
  }: { owner?: string | null; agents?: readonly { brain?: Pick<AgentBrainLine, "computer"> | null }[] } = {},
): { text: string; short: string | null; kind: EngineKind; mark: string | null } {
  if (!brain || brain.kind === "model")
    return { text: apiModelLabel, short: null, kind: "agent", mark: brain?.maker ?? null };
  const plan = planOfAccount({ kind: brain.kind, provider: brain.provider ?? null });
  const model = brain.model && !isAuto(brain.model) ? brain.model : null;
  const named = thinksWith(t, plan, model, brain.computer ? null : owner);
  const computers = new Set(agents.flatMap((a) => (a.brain?.computer ? [a.brain.computer] : [])));
  const text =
    brain.computer && computers.size > 1 ? t("brain.line.on", { line: named, computer: brain.computer }) : named;
  return {
    text,
    short: model && model !== text ? model : null,
    kind: engineOfBrain(brain.kind),
    mark: brain.provider ?? brain.kind,
  };
}
