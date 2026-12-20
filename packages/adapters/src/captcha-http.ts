import { type CaptchaDescriptor, CaptchaProviderError, type CaptchaSolver, type CaptchaSubmission } from "./captcha";
import type { CaptchaFetch } from "./captcha-clients";
import { readCapped } from "./read-capped";

const MAX_BODY = 256_000;

/** A self-hosted or managed service implementing the same small lifecycle, with no vendor SDK in core. */
export function createHttpCaptchaSolver(options: {
  id: string;
  url: string;
  apiKey: string;
  maxChargeNanoUsd: number;
  http?: CaptchaFetch;
}): CaptchaSolver {
  const base = new URL(options.url);
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
    throw new CaptchaProviderError(
      "invalid_request",
      "The verification endpoint must be an HTTPS URL without credentials or query parameters",
    );
  }
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(options.id))
    throw new CaptchaProviderError("invalid_request", "Invalid solver id");
  if (!Number.isSafeInteger(options.maxChargeNanoUsd) || options.maxChargeNanoUsd <= 0) {
    throw new CaptchaProviderError("invalid_request", "Invalid maximum solver charge");
  }
  base.pathname = `${base.pathname.replace(/\/$/, "")}/v1/captcha/`;
  const http = options.http ?? ((url: string, init: RequestInit) => fetch(url, init));
  const headers = { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" };
  async function call(path: string, init: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await http(new URL(path, base).href, {
        ...init,
        headers,
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      });
    } catch {
      throw new CaptchaProviderError("timeout", "The verification service did not answer");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new CaptchaProviderError(
        response.status === 402
          ? "insufficient_credits"
          : response.status === 401 || response.status === 403
            ? "authentication"
            : response.status === 429
              ? "rate_limited"
              : response.status === 400 || response.status === 422
                ? "invalid_request"
                : "provider_error",
        `The verification service returned HTTP ${response.status}`,
      );
    }
    const bytes = await readCapped(response, MAX_BODY).catch(() => null);
    if (!bytes)
      throw new CaptchaProviderError("invalid_response", "The verification service returned an invalid response");
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
      throw new CaptchaProviderError("invalid_response", "The verification service returned an invalid response");
    }
  }
  function submission(value: unknown): CaptchaSubmission {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new CaptchaProviderError("invalid_response", "The verification service returned an invalid response");
    }
    const item = value as Record<string, unknown>;
    const id = item.providerAttemptId;
    if (typeof id !== "string" || id.length < 1 || id.length > 256) {
      throw new CaptchaProviderError("invalid_response", "The verification service returned no attempt id");
    }
    if (item.status === "pending") return { status: "pending", providerAttemptId: id };
    if (
      item.status === "failed" ||
      item.status === "expired" ||
      item.status === "cancelled" ||
      item.status === "unsupported" ||
      item.status === "unknown"
    ) {
      const error = typeof item.error === "string" ? item.error : "unknown";
      const allowed = new Set([
        "invalid_request",
        "authentication",
        "insufficient_credits",
        "rate_limited",
        "timeout",
        "unknown",
        "unsupported",
        "provider_error",
        "invalid_response",
        "cancelled",
        "expired",
      ]);
      if (!allowed.has(error))
        throw new CaptchaProviderError("invalid_response", "The verification service returned an invalid error");
      return {
        status: item.status,
        providerAttemptId: id,
        error: error as Extract<CaptchaSubmission, { status: "failed" }>["error"],
      };
    }
    if (item.status !== "solved")
      throw new CaptchaProviderError("invalid_response", "The verification service returned an invalid state");
    const artifact = item.artifact;
    if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
      throw new CaptchaProviderError("invalid_response", "The verification service returned no artifact");
    }
    const a = artifact as Record<string, unknown>;
    if (typeof a.token !== "string" || a.token.length < 10 || a.token.length > 16_384) {
      throw new CaptchaProviderError("invalid_response", "The verification service returned no token");
    }
    if (a.userAgent !== undefined && (typeof a.userAgent !== "string" || a.userAgent.length > 500)) {
      throw new CaptchaProviderError("invalid_response", "The verification service returned an invalid user agent");
    }
    if (a.score !== undefined && (typeof a.score !== "number" || a.score < 0 || a.score > 1)) {
      throw new CaptchaProviderError("invalid_response", "The verification service returned an invalid score");
    }
    return {
      status: "solved",
      providerAttemptId: id,
      artifact: {
        token: a.token,
        ...(typeof a.userAgent === "string" ? { userAgent: a.userAgent } : {}),
        ...(typeof a.score === "number" ? { score: a.score } : {}),
      },
      ...(typeof item.chargedNanoUsd === "number" &&
      Number.isSafeInteger(item.chargedNanoUsd) &&
      item.chargedNanoUsd >= 0
        ? { chargedNanoUsd: item.chargedNanoUsd }
        : {}),
    };
  }
  return {
    id: options.id,
    capabilities: () => ({
      kinds: ["hcaptcha_standard", "recaptcha_v2", "recaptcha_v3", "turnstile"],
      disclosures: ["page_url", "sitekey", "action", "user_agent"],
      maxChargeNanoUsd: options.maxChargeNanoUsd,
    }),
    submit: async (input: CaptchaDescriptor) =>
      submission(await call("submit", { method: "POST", body: JSON.stringify(input) })),
    poll: async (providerAttemptId) =>
      submission(await call("poll", { method: "POST", body: JSON.stringify({ providerAttemptId }) })),
    async cancel(providerAttemptId) {
      const result = await call("cancel", { method: "POST", body: JSON.stringify({ providerAttemptId }) });
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw new CaptchaProviderError("invalid_response", "The verification service returned an invalid cancellation");
      }
      const status = (result as Record<string, unknown>).status;
      if (
        status !== "cancelled" &&
        status !== "already_terminal" &&
        status !== "not_found" &&
        status !== "unsupported"
      ) {
        throw new CaptchaProviderError("invalid_response", "The verification service returned an invalid cancellation");
      }
      return { status };
    },
  };
}
