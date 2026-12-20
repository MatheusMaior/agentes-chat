import type { CaptchaChallengeKind } from "@agenteschat/db";

export type CaptchaKind = CaptchaChallengeKind;

export type CaptchaDescriptor = {
  attemptId: string;
  kind: CaptchaKind;
  origin: string;
  pageUrl: string;
  sitekey: string;
  action?: string;
  minScore?: number;
};

export type CaptchaErrorKind =
  | "invalid_request"
  | "authentication"
  | "insufficient_credits"
  | "rate_limited"
  | "timeout"
  | "unknown"
  | "unsupported"
  | "provider_error"
  | "invalid_response"
  | "cancelled"
  | "expired";

/** Sanitized failures only: provider response bodies, credentials and solution artifacts never become error text. */
export class CaptchaProviderError extends Error {
  constructor(
    public kind: CaptchaErrorKind,
    message: string,
    public options?: { providerAttemptId?: string; retryAfterMs?: number; chargedNanoUsd?: number },
  ) {
    super(message);
    this.name = "CaptchaProviderError";
  }
}

export type CaptchaSubmission =
  | { status: "pending"; providerAttemptId: string }
  | {
      status: "solved";
      providerAttemptId: string;
      artifact: { token: string; userAgent?: string; score?: number; scoreReasons?: string[] };
      chargedNanoUsd?: number;
    }
  | {
      status: "failed" | "expired" | "cancelled" | "unsupported" | "unknown";
      providerAttemptId?: string;
      error: CaptchaErrorKind;
      retryAfterMs?: number;
    };

export interface CaptchaSolver {
  /** Stable for persisted attempts and billing. A custom or managed HTTP implementation has its own id. */
  readonly id: string;
  capabilities(): { kinds: CaptchaKind[]; disclosures: string[]; maxChargeNanoUsd: number };
  submit(input: CaptchaDescriptor): Promise<CaptchaSubmission>;
  poll(providerAttemptId: string): Promise<CaptchaSubmission>;
  cancel(
    providerAttemptId: string,
  ): Promise<{ status: "cancelled" | "already_terminal" | "not_found" | "unsupported" }>;
}

export function requireCaptchaArtifact(
  submission: CaptchaSubmission,
): Extract<CaptchaSubmission, { status: "solved" }> {
  if (submission.status === "solved") return submission;
  if (submission.status === "pending") {
    throw new CaptchaProviderError("unknown", "Captcha attempt is still pending", {
      providerAttemptId: submission.providerAttemptId,
    });
  }
  throw new CaptchaProviderError(
    submission.error,
    `Captcha attempt did not produce an artifact (${submission.status})`,
    {
      providerAttemptId: submission.providerAttemptId,
      retryAfterMs: submission.retryAfterMs,
    },
  );
}
