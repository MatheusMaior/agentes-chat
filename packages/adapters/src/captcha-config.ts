import type { CaptchaSolver } from "./captcha";
import { createCapmonsterSolver, createImagetyperzSolver, createNinetileSolver } from "./captcha-clients";
import { createHttpCaptchaSolver } from "./captcha-http";

export interface CaptchaSolverConfiguration {
  ninetileApiKey?: string;
  capmonsterApiKey?: string;
  imagetyperzApiKey?: string;
  custom?: { id: string; url: string; apiKey: string; maxChargeNanoUsd: number };
}

export interface CaptchaSolverRegistry {
  solvers: Record<string, CaptchaSolver>;
  providerOrder(kind: "hcaptcha_standard" | "recaptcha_v2" | "recaptcha_v3" | "turnstile"): string[];
}

/** Deployment defaults; an edition or installation may supply its own solver map and order through this interface. */
export function createCaptchaSolverRegistry(config: CaptchaSolverConfiguration): CaptchaSolverRegistry {
  const solvers: Record<string, CaptchaSolver> = {};
  if (config.ninetileApiKey) solvers.ninetile = createNinetileSolver({ apiKey: config.ninetileApiKey });
  if (config.capmonsterApiKey) solvers.capmonster = createCapmonsterSolver({ apiKey: config.capmonsterApiKey });
  if (config.imagetyperzApiKey) solvers.imagetyperz = createImagetyperzSolver({ apiKey: config.imagetyperzApiKey });
  if (config.custom) solvers[config.custom.id] = createHttpCaptchaSolver(config.custom);
  return {
    solvers,
    providerOrder(kind) {
      if (config.custom) return [config.custom.id];
      if (kind === "hcaptcha_standard") {
        return ["ninetile", "imagetyperz"].filter((id) => solvers[id]);
      }
      return ["capmonster", "imagetyperz"].filter((id) => solvers[id]);
    },
  };
}
