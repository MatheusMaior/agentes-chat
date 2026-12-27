import { wholeIn } from "./format";

/**
 * Domain errors. The HTTP layer maps them to status codes (`apps/server/src/http/errors.ts`).
 * Each may carry a stable `code` and `params` the app translates (`t(code, params)`);
 * `message` is the English fallback.
 */
export type ErrorParams = Record<string, string | number | boolean | string[] | null>;

export class ForbiddenError extends Error {
  constructor(
    message = "You don't have permission to do this",
    readonly code: string = "forbidden",
    readonly params?: ErrorParams,
  ) {
    super(message);
    this.name = "ForbiddenError";
  }
}

/** No account to act for (HTTP 401): it was deleted while a cached session cookie still names it. */
export class UnauthorizedError extends Error {
  constructor(
    message = "Sign in to continue",
    readonly code: string = "unauthorized",
  ) {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class NotFoundError extends Error {
  constructor(
    message = "Not found",
    readonly code: string = "not_found",
    readonly params?: ErrorParams,
  ) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends Error {
  /** The API error code (`conflict`, `version_conflict`, `slug_taken`…). */
  constructor(
    message: string,
    readonly code: string = "conflict",
    readonly params?: ErrorParams,
  ) {
    super(message);
    this.name = "ConflictError";
  }
}

export class ValidationError extends Error {
  constructor(
    message: string,
    readonly code: string = "invalid_request",
    readonly params?: ErrorParams,
  ) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * What applying an agent's card was refused with. A refusal of its values with no code of its own gets one: the
 * person filled nothing in there, so "check what you filled in" would send them nowhere.
 */
export const cardRefusal = (error: unknown) =>
  error instanceof ValidationError && error.code === "invalid_request"
    ? new ValidationError(error.message, "card.not_applicable", error.params)
    : error;

/** It was here and is gone for good (HTTP 410). */
export class GoneError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "GoneError";
  }
}

/** Too many of something for now (HTTP 429). */
export class TooManyError extends Error {
  constructor(
    message: string,
    readonly code: string = "rate_limited",
    readonly params?: ErrorParams,
  ) {
    super(message);
    this.name = "TooManyError";
  }
}

/**
 * This server's own setup is wrong where only whoever runs it can fix it (a provider refused its OAuth app's client id
 * or secret), so no retry helps. The apps say why by its code, and it is reported like a failure, never logged quietly
 * as a refusal.
 */
export class MisconfiguredError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly params?: ErrorParams,
  ) {
    super(message);
    this.name = "MisconfiguredError";
  }
}

/** The agent reached its monthly budget. Checked before every model call. */
export class BudgetExceededError extends Error {
  constructor(
    public readonly agentId: string,
    public readonly spentNanoUsd: number,
    public readonly budgetNanoUsd: number,
    /** Only other calls' reservations left no room: spend is under budget and there is room again soon. */
    public readonly byReservations = false,
  ) {
    super("This agent has used its monthly budget");
    this.name = "BudgetExceededError";
  }
}

/** The person behind a run reached their monthly AI limit (ADR 0141). Checked before every call made for them. */
export class PersonLimitError extends Error {
  constructor(
    public readonly personId: string,
    public readonly spentNanoUsd: number,
    public readonly limitNanoUsd: number,
  ) {
    super("This person has used their monthly AI limit");
    this.name = "PersonLimitError";
  }
}

/** No usable provider credential (none configured, revoked, or no platform key in this edition). */
export class MissingCredentialError extends Error {
  /** A job that hits it fails at once: retrying can't add a key (the outbox reads this flag). */
  readonly retryable = false;

  constructor(message = "This agent has no usable provider credential") {
    super(message);
    this.name = "MissingCredentialError";
  }
}

/**
 * A saved provider key this server can't open (`SealedValueError`): almost always one saved under another
 * AGENTES_SECRET. Stored as the run's error and matched by `runErrorDetail`.
 */
export const UNREADABLE_KEY =
  "This server can't open the saved API key, usually because AGENTES_SECRET changed after the key was saved. Paste the key again in the workspace's AI keys.";

/** Unique-violation detection that works with postgres.js and PGlite. */
export function isUniqueViolation(error: unknown): boolean {
  let e: unknown = error;
  for (let i = 0; i < 4 && e; i++) {
    if ((e as { code?: string }).code === "23505") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** Postgres `foreign_key_violation`, as the driver raises it or wrapped by Drizzle (`cause`). */
export function isForeignKeyViolation(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && typeof e === "object" && depth < 3; depth++) {
    if ((e as { code?: unknown }).code === "23503") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** A lock waited past `lock_timeout` (SQLSTATE 55P03), with postgres.js and PGlite. */
export const isLockTimeout = (error: unknown) => codedError(error)?.code === "55P03";

/** The first error in `error`'s cause chain with a string `code` (the driver's, under Drizzle's wrapper), or null. */
function codedError(error: unknown): { code: string; message?: string } | null {
  let e: unknown = error;
  for (let i = 0; i < 4 && e; i++) {
    if (typeof (e as { code?: unknown }).code === "string") return e as { code: string; message?: string };
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * The Postgres message of a data exception (SQLSTATE class 22: a value the database refuses), which fails the
 * same way on every try; null for anything else. Works with postgres.js and PGlite (Drizzle wraps the error).
 */
export function dataExceptionMessage(error: unknown): string | null {
  const e = codedError(error);
  return e?.code.startsWith("22") ? e.message || e.code : null;
}

/**
 * The message of the coded error under `error` (a driver's or a domain error's), never Drizzle's
 * "Failed query: <SQL> params: <values>" wrapper; null when nothing in the chain has a code.
 */
export const codedErrorMessage = (error: unknown): string | null => {
  const e = codedError(error);
  return e ? e.message || e.code : null;
};

/**
 * What a failed call says of itself: under Drizzle's "Failed query: <SQL> params: <values>" wrapper, the database's own
 * words and SQLSTATE (the SQL tells nobody why it failed, and the values are anyone's data); any other error's message
 * as it is.
 */
export function failureWords(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!message.startsWith("Failed query:")) return message;
  const coded = codedError(error);
  return coded
    ? `The database refused it (SQLSTATE ${coded.code}): ${coded.message || "no detail"}`
    : "The database query failed";
}

const DOMAIN_ERRORS = new Set([
  "ForbiddenError",
  "UnauthorizedError",
  "NotFoundError",
  "ConflictError",
  "ValidationError",
  "TooManyError",
  "MisconfiguredError",
  "BudgetExceededError",
  "PersonLimitError",
  "MissingCredentialError",
  "ToolOffError",
]);

/**
 * A tool refused because a switch is off on the agent's computer (`tool`: a key of its tools, `commands` included):
 * the gateway keeps the switch on the call's result (`data.toolOff`), and the reply carries it (`meta.toolOff`) so the
 * chat shows its one-click way out under the agent's words.
 */
export class ToolOffError extends Error {
  constructor(
    message: string,
    readonly toolOff: { machineId: string; tool: string },
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "ToolOffError";
  }
}

/**
 * An error nobody wrote for the caller: not one of the domain errors above, nor a plain `Error` (whose message a tool
 * wrote for the model). A `TypeError`, a database error, a timeout: the app itself failing.
 */
export function isUnexpectedError(error: unknown): boolean {
  if (!(error instanceof Error)) return true;
  return error.constructor !== Error && !DOMAIN_ERRORS.has(error.name);
}

/**
 * The whole number a thrown error carries under `name` (an HTTP status, a JSON-RPC error's code), when it is within
 * `min` to `max`, else null: a number says how something failed without any of its words.
 */
export const errorNumber = (error: unknown, name: "status" | "code", min: number, max: number) =>
  wholeIn((error as Record<string, unknown> | null)?.[name], min, max);
