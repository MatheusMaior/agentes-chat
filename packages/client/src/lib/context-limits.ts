import {
  autoContextFor,
  CONTEXT_LIMITS,
  contextLimitsFor,
  isContextLimit,
} from "@agenteschat/providers/context-limits";
import type { TFunction } from "i18next";

export * from "@agenteschat/providers/context-limits";

/** A context size as the apps write it, in every language: `200K`, `400K`, `1M`. */
export const contextSize = (tokens: number) =>
  tokens >= 1_000_000 ? `${tokens / 1_000_000}M` : `${Math.round(tokens / 1000)}K`;

/** A coding plan's model id says a 1M window with Claude Code's `[1m]`; otherwise the catalog doesn't know it here. */
const planWindow = (modelId: string | undefined) => (modelId?.endsWith("[1m]") ? 1_000_000 : undefined);

/**
 * The limits "Configuração avançada" offers with a model: those under its window. "Automático" (or a model the
 * catalog doesn't know) may be any model of its line, so every limit; the smaller one wins at run time anyway.
 */
export function contextChoices(
  model: { contextWindow?: number; modelId?: string; id?: string } | undefined,
  saved?: number | null,
): readonly number[] {
  const window = model?.contextWindow ?? planWindow(model?.modelId ?? model?.id);
  const choices = window ? contextLimitsFor(window) : CONTEXT_LIMITS;
  // A saved non-preset limit still applies. Show it until the owner picks a preset or clears it.
  return saved && !isContextLimit(saved) && (!window || saved <= window)
    ? [saved, ...choices].sort((a, b) => a - b)
    : choices;
}

/** The line under "Automático" for an agent's program: where it summarises, when we set that, else the model's window. */
export function autoContextLine(t: TFunction, kind: string | null | undefined): string {
  const tokens = autoContextFor(kind);
  return tokens
    ? t("agentPage.work.brain.contextText.autoSummarizes", { size: contextSize(tokens) })
    : t("agentPage.work.brain.contextText.auto");
}
