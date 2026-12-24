import { inboundSource } from "./connector-triggers";
import { WRITERS } from "./git/github-routines";
import type { RoutineEvent } from "./routines";

type Payload = Record<string, unknown>;

const record = (v: unknown): Payload | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Payload) : null;

/** The events a run carries: one, or the list it gathered (`mergeEvents`). */
const eventsOf = (event: Payload): Payload[] =>
  Array.isArray(event.events) ? event.events.map((e) => record(e) ?? {}) : [event];

/** A pull request event only people with write access to its repository wrote, nobody from a fork. */
function githubFromTeam(event: Payload): boolean {
  const trust = record(event.trust);
  if (!trust || trust.fromFork === true) return false;
  const writer = (v: unknown) => typeof v === "string" && WRITERS.includes(v);
  if (trust.openedByOurAgent !== true && !writer(trust.prAuthorAssociation)) return false;
  return !("commentAuthorAssociation" in trust) || writer(trust.commentAuthorAssociation);
}

/**
 * Who writes what each routine event carries (ADR 0294): `outside`, anyone (an email, a message to the workspace's
 * Telegram bot, an end user's input in a Sentry error); `team`, only the workspace's people and systems (an issue a
 * person filed, a deploy); `hook`, its routine's webhook settings decide (`inboundOfRun`); a function, per event, from
 * what the provider verified. A run outside text fed is `RoutineBrief.inbound`: its reads of other people's records
 * ask, and servers are told (`fed: "event"`). A new event takes a side here.
 */
export const ROUTINE_EVENT_TEXT: Record<RoutineEvent, "outside" | "team" | "hook" | ((event: Payload) => boolean)> = {
  "sentry.issue_created": "outside",
  "github.pr_opened": (e) => !githubFromTeam(e),
  "github.pr_updated": (e) => !githubFromTeam(e),
  "github.pr_comment": (e) => !githubFromTeam(e),
  "github.pr_closed": (e) => !githubFromTeam(e),
  "issue.created": "team",
  "issue.updated": "team",
  "deploy.succeeded": "team",
  "email.received": "outside",
  "webhook.received": "hook",
  "telegram.message": "outside",
};

/** Whether outside text fed a routine's run (`RoutineBrief.inbound`). */
export function inboundOfRun(event: Payload | null, hook: { source: unknown; trusted: boolean } | null): boolean {
  const type = event?.type as RoutineEvent | undefined;
  const side = type && ROUTINE_EVENT_TEXT[type];
  if (!event || !side || side === "team") return false;
  // A plain webhook is `webhook`; a hook the team marked as its own is no outside text.
  if (side === "hook") return !!hook?.source && !hook.trusted && inboundSource(hook.source);
  if (typeof side === "function") return eventsOf(event).some(side);
  return true;
}
