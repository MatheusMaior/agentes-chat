import {
  type CaptchaDescriptor,
  type CaptchaErrorKind,
  CaptchaProviderError,
  type CaptchaSolver,
  type CaptchaSubmission,
} from "./captcha";
import { readCapped } from "./read-capped";

const MAX_BODY = 256_000;
const MAX_TOKEN = 16_384;
const MAX_USER_AGENT = 500;
const MAX_PROVIDER_ATTEMPT_ID = 256;

export type CaptchaFetch = (url: string, init: RequestInit) => Promise<Response>;

function httpError(status: number, retryAfterMs?: number): CaptchaProviderError {
  const kind: CaptchaErrorKind =
    status === 401 || status === 403
      ? "authentication"
      : status === 402
        ? "insufficient_credits"
        : status === 429
          ? "rate_limited"
          : status === 404
            ? "unknown"
            : status === 400 || status === 409 || status === 422
              ? "invalid_request"
              : "provider_error";
  return new CaptchaProviderError(kind, `Provider returned HTTP ${status}`, {
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get("retry-after");
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Math.min(Number(value) * 1000, 24 * 60 * 60_000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, Math.min(at - Date.now(), 24 * 60 * 60_000)) : undefined;
}

async function request(url: string, init: RequestInit, http: CaptchaFetch, timeoutMs = 30_000): Promise<string> {
  let response: Response;
  try {
    response = await http(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
  } catch {
    throw new CaptchaProviderError("timeout", "Provider request failed or timed out");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw httpError(response.status, retryAfterMs(response));
  }
  let bytes: Uint8Array | null;
  try {
    bytes = await readCapped(response, MAX_BODY);
  } catch {
    throw new CaptchaProviderError("timeout", "Provider response could not be read");
  }
  if (!bytes) throw new CaptchaProviderError("invalid_response", "Provider response exceeded limit");
  return new TextDecoder().decode(bytes);
}

async function jsonRequest(url: string, init: RequestInit, http: CaptchaFetch): Promise<unknown> {
  const text = await request(url, init, http);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CaptchaProviderError("invalid_response", "Provider returned a non-JSON response");
  }
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CaptchaProviderError("invalid_response", "Provider returned an unexpected response shape");
  }
  return value as Record<string, unknown>;
}

function asArrayObject(value: unknown): Record<string, unknown> {
  return object(Array.isArray(value) ? value[0] : value);
}

function providerId(value: unknown): string {
  if ((typeof value !== "string" && typeof value !== "number") || String(value).length > MAX_PROVIDER_ATTEMPT_ID) {
    throw new CaptchaProviderError("invalid_response", "Provider did not return a usable attempt id");
  }
  const id = String(value);
  if (!id) throw new CaptchaProviderError("invalid_response", "Provider did not return a usable attempt id");
  return id;
}

function token(value: unknown, prefix?: string): string {
  if (
    typeof value !== "string" ||
    value.length < 10 ||
    value.length > MAX_TOKEN ||
    (prefix !== undefined && !value.startsWith(prefix))
  ) {
    throw new CaptchaProviderError("invalid_response", "Provider returned no usable token");
  }
  return value;
}

function userAgent(value: unknown, required = false): string | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || !value || value.length > MAX_USER_AGENT) {
    throw new CaptchaProviderError("invalid_response", "Provider returned no usable user agent");
  }
  return value;
}

function charge(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100
    ? Math.round(value * 1e9)
    : undefined;
}

function score(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined;
}

function providerError(value: unknown): CaptchaErrorKind {
  const code = String(object(value).code ?? "");
  if (code === "insufficient_credits") return "insufficient_credits";
  if (code === "rate_limited" || code === "capacity_exhausted") return "rate_limited";
  if (code === "authentication" || code === "invalid_api_key") return "authentication";
  if (code === "validation_error" || code === "invalid_request") return "invalid_request";
  return "provider_error";
}

function namedProviderError(value: unknown, name: string): CaptchaProviderError {
  const text = String(value ?? "");
  const kind = /ZERO_BALANCE|INSUFFICIENT|CREDIT/i.test(text)
    ? "insufficient_credits"
    : /AUTH|KEY_NOT|ACCESS_KEY/i.test(text)
      ? "authentication"
      : /LIMIT|OVERLOAD|TOO_MANY/i.test(text)
        ? "rate_limited"
        : /INVALID|WRONG|BAD_|MISSING/i.test(text)
          ? "invalid_request"
          : "provider_error";
  return new CaptchaProviderError(kind, `${name} rejected the request`);
}

function legacyError(text: string, name: string): CaptchaProviderError {
  const code = text.slice("ERROR:".length).trim();
  return namedProviderError(code, name);
}

export interface NinetileSolver extends CaptchaSolver {
  readonly id: "ninetile";
  report(providerAttemptId: string, outcome: "accepted" | "rejected" | "unknown" | "unused" | "error"): Promise<void>;
}

export function createNinetileSolver(options: { apiKey: string; http?: CaptchaFetch }): NinetileSolver {
  const http = options.http ?? ((url: string, init: RequestInit) => fetch(url, init));
  const auth = { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" };
  const baseUrl = "https://api.ninetile.io/v1";
  async function submit(input: CaptchaDescriptor): Promise<CaptchaSubmission> {
    if (input.kind !== "hcaptcha_standard")
      throw new CaptchaProviderError("unsupported", "Ninetile supports Standard hCaptcha only");
    const created = object(
      await jsonRequest(
        `${baseUrl}/solves`,
        {
          method: "POST",
          headers: auth,
          body: JSON.stringify({ type: "hcaptcha", sitekey: input.sitekey, url: input.pageUrl }),
        },
        http,
      ),
    );
    return { status: "pending", providerAttemptId: providerId(created.id) };
  }
  async function poll(providerAttemptId: string): Promise<CaptchaSubmission> {
    const id = encodeURIComponent(providerId(providerAttemptId));
    const current = object(await jsonRequest(`${baseUrl}/solves/${id}?wait=5`, { headers: auth }, http));
    if (current.status === "pending" || current.status === "solving") return { status: "pending", providerAttemptId };
    if (current.status === "failed" || current.status === "cancelled" || current.status === "expired") {
      const error = object(current.error ?? {});
      return {
        status: current.status,
        providerAttemptId,
        error:
          current.status === "cancelled"
            ? "cancelled"
            : current.status === "expired"
              ? "expired"
              : providerError(current.error),
        ...(typeof error.retryAfterMs === "number" && Number.isFinite(error.retryAfterMs)
          ? { retryAfterMs: Math.max(0, Math.min(error.retryAfterMs, 24 * 60 * 60_000)) }
          : {}),
      };
    }
    if (current.status !== "solved") return { status: "unknown", providerAttemptId, error: "unknown" };
    return {
      status: "solved",
      providerAttemptId,
      artifact: { token: token(current.token, "P1_"), userAgent: userAgent(current.user_agent, true) },
      ...(charge(current.charged_usd) === undefined ? {} : { chargedNanoUsd: charge(current.charged_usd) }),
    };
  }
  return {
    id: "ninetile",
    capabilities: () => ({
      kinds: ["hcaptcha_standard"],
      disclosures: ["page_url", "sitekey", "user_agent"],
      maxChargeNanoUsd: 1_000_000,
    }),
    submit,
    poll,
    async cancel(providerAttemptId) {
      const id = encodeURIComponent(providerId(providerAttemptId));
      try {
        await request(`${baseUrl}/solves/${id}`, { method: "DELETE", headers: auth }, http);
        return { status: "cancelled" };
      } catch (error) {
        if (error instanceof CaptchaProviderError && error.kind === "invalid_request")
          return { status: "already_terminal" };
        if (error instanceof CaptchaProviderError && error.kind === "unknown") return { status: "not_found" };
        throw error;
      }
    },
    async report(providerAttemptId, outcome) {
      const id = encodeURIComponent(providerId(providerAttemptId));
      await request(
        `${baseUrl}/solves/${id}/feedback`,
        {
          method: "POST",
          headers: auth,
          body: JSON.stringify({ outcome }),
        },
        http,
      );
    },
  } satisfies NinetileSolver;
}

export function createCapmonsterSolver(options: { apiKey: string; http?: CaptchaFetch }): CaptchaSolver {
  const http = options.http ?? ((url: string, init: RequestInit) => fetch(url, init));
  const baseUrl = "https://api.capmonster.cloud";
  async function submit(input: CaptchaDescriptor): Promise<CaptchaSubmission> {
    if (input.kind === "hcaptcha_standard")
      throw new CaptchaProviderError("unsupported", "CapMonster is not configured for hCaptcha");
    if (input.kind === "recaptcha_v3" && (!input.action || input.minScore === undefined)) {
      throw new CaptchaProviderError("invalid_request", "reCAPTCHA v3 requires an action and target score");
    }
    const created = object(
      await jsonRequest(
        `${baseUrl}/createTask`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clientKey: options.apiKey,
            task: {
              type:
                input.kind === "turnstile"
                  ? "TurnstileTask"
                  : input.kind === "recaptcha_v3"
                    ? "RecaptchaV3TaskProxyless"
                    : "RecaptchaV2Task",
              websiteURL: input.pageUrl,
              websiteKey: input.sitekey,
              ...(input.kind === "recaptcha_v3" ? { pageAction: input.action, minScore: input.minScore } : {}),
            },
          }),
        },
        http,
      ),
    );
    if (created.errorId !== 0) throw namedProviderError(created.errorCode ?? created.errorId, "CapMonster");
    return { status: "pending", providerAttemptId: providerId(created.taskId) };
  }
  async function poll(providerAttemptId: string): Promise<CaptchaSubmission> {
    const current = object(
      await jsonRequest(
        `${baseUrl}/getTaskResult`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientKey: options.apiKey, taskId: Number(providerAttemptId) }),
        },
        http,
      ),
    );
    if (current.errorId !== 0) throw namedProviderError(current.errorCode ?? current.errorId, "CapMonster");
    if (current.status === "processing") return { status: "pending", providerAttemptId };
    if (current.status !== "ready") return { status: "unknown", providerAttemptId, error: "unknown" };
    const solution = object(current.solution);
    return {
      status: "solved",
      providerAttemptId,
      artifact: {
        token: token(solution.token ?? solution.gRecaptchaResponse),
        ...(userAgent(solution.userAgent) === undefined ? {} : { userAgent: userAgent(solution.userAgent) }),
      },
      ...(charge(current.cost) === undefined ? {} : { chargedNanoUsd: charge(current.cost) }),
    };
  }
  return {
    id: "capmonster",
    capabilities: () => ({
      kinds: ["recaptcha_v2", "recaptcha_v3", "turnstile"],
      disclosures: ["page_url", "sitekey", "action", "user_agent"],
      maxChargeNanoUsd: 2_000_000,
    }),
    submit,
    poll,
    cancel: async () => ({ status: "unsupported" }),
  };
}

export function createImagetyperzSolver(options: { apiKey: string; http?: CaptchaFetch }): CaptchaSolver {
  const http = options.http ?? ((url: string, init: RequestInit) => fetch(url, init));
  const baseUrl = "https://www.captchatypers.com/captchaapi";
  async function submit(input: CaptchaDescriptor): Promise<CaptchaSubmission> {
    if (input.kind === "recaptcha_v3" && (!input.action || input.minScore === undefined)) {
      throw new CaptchaProviderError("invalid_request", "reCAPTCHA v3 requires an action and target score");
    }
    const fields: Record<string, string> = { pageurl: input.pageUrl };
    let endpoint: string;
    if (input.kind === "hcaptcha_standard") {
      endpoint = "UploadHCaptchaUser.ashx";
      Object.assign(fields, { captchatype: "11", sitekey: input.sitekey });
    } else if (input.kind === "turnstile") {
      endpoint = "Uploadturnstile.ashx";
      fields.sitekey = input.sitekey;
    } else {
      endpoint = "UploadRecaptchaToken.ashx";
      Object.assign(fields, {
        googlekey: input.sitekey,
        recaptchatype: input.kind === "recaptcha_v3" ? "3" : "1",
        ...(input.kind === "recaptcha_v3" ? { captchaaction: input.action, score: String(input.minScore) } : {}),
      });
    }
    const text = await request(
      `${baseUrl}/${endpoint}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: options.apiKey, action: "UPLOADCAPTCHA", ...fields }).toString(),
      },
      http,
    );
    if (text.startsWith("ERROR:")) throw legacyError(text, "ImageTyperz");
    if (/^\d+$/.test(text)) return { status: "pending", providerAttemptId: text };
    let parsed: Record<string, unknown>;
    try {
      parsed = asArrayObject(JSON.parse(text));
    } catch {
      throw new CaptchaProviderError("invalid_response", "ImageTyperz did not return a captcha id");
    }
    return {
      status: "pending",
      providerAttemptId: providerId(parsed.CaptchaId ?? parsed.captchaid ?? parsed.captcha_id ?? parsed.id),
    };
  }
  async function poll(providerAttemptId: string): Promise<CaptchaSubmission> {
    const text = await request(
      `${baseUrl}/GetCaptchaResponseJson.ashx?${new URLSearchParams({ token: options.apiKey, action: "GETTEXT", captchaid: providerAttemptId })}`,
      {},
      http,
    );
    if (text.includes("NOT_DECODED")) return { status: "pending", providerAttemptId };
    if (text.startsWith("ERROR:")) throw legacyError(text, "ImageTyperz");
    let parsed: Record<string, unknown>;
    try {
      parsed = asArrayObject(JSON.parse(text));
    } catch {
      throw new CaptchaProviderError("invalid_response", "ImageTyperz returned an unexpected solve result");
    }
    if (String(parsed.Status).toLowerCase() === "pending") return { status: "pending", providerAttemptId };
    if (String(parsed.Status).toLowerCase() !== "solved")
      return { status: "failed", providerAttemptId, error: "provider_error" };
    const ua = userAgent(parsed.UserAgent);
    return {
      status: "solved",
      providerAttemptId,
      artifact: {
        token: token(parsed.Response),
        ...(ua === undefined ? {} : { userAgent: ua }),
        ...(score(parsed["Recaptcha score"]) === undefined ? {} : { score: score(parsed["Recaptcha score"]) }),
      },
    };
  }
  return {
    id: "imagetyperz",
    capabilities: () => ({
      kinds: ["hcaptcha_standard", "recaptcha_v2", "recaptcha_v3", "turnstile"],
      disclosures: ["page_url", "sitekey", "action", "user_agent"],
      maxChargeNanoUsd: 1_800_000,
    }),
    submit,
    poll,
    cancel: async () => ({ status: "unsupported" }),
  };
}
