import type { CaptchaPolicy, CaptchaUsage } from "../api/types";

export type CaptchaAvailability = "ready" | "disabled" | "unavailable" | "exhausted";

export function captchaAvailability(policy: CaptchaPolicy, usage: CaptchaUsage): CaptchaAvailability {
  if (!policy.enabled) return "disabled";
  if (!policy.providerConfigured) return "unavailable";
  return usage.remainingNanoUsd <= 0 ? "exhausted" : "ready";
}

export function captchaDollars(nanoUsd: number): number {
  return nanoUsd / 1_000_000_000;
}
