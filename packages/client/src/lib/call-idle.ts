import { type CallAgentActivity, isAtWork } from "./call-room";

/**
 * Idle auto-end on this device (ADR 0297): alone in a call (one person, any number of agents) with no speech or tap of
 * mine for 4 minutes, "Still here?" shows with a soft sound; at 5 minutes the device leaves. Two or more people never
 * see it. An agent speaking, thinking or at work on what was asked in the call counts as activity too (the device tells
 * the server, so the call isn't ended under it either). The server ends a call left idle anyway: this is the polite
 * part.
 */

export const CALL_IDLE_PROMPT_MS = 4 * 60_000;
export const CALL_IDLE_LEAVE_MS = 5 * 60_000;

export interface CallIdleState {
  /** My last speech or tap (ms). */
  lastActivityAt: number;
  /** Since when I am the only person in the call (ms), null with company. */
  aloneSince: number | null;
}

export type CallIdleStage = "active" | "prompt" | "leave";

export const callIdleStart = (now: number): CallIdleState => ({ lastActivityAt: now, aloneSince: null });

/** I spoke, tapped or pressed Stay. */
export const callIdleActivity = (state: CallIdleState, now: number): CallIdleState => ({
  ...state,
  lastActivityAt: now,
});

/** An agent in the call still busy for it: speaking, thinking, or at work on a job handed over in the call. */
export const agentKeepsCallAwake = (agent: { activity: CallAgentActivity | null | undefined; speaking: boolean }) =>
  agent.speaking || isAtWork(agent.activity);

/** How many people (not agents) are in the call now, me included. */
export function callIdlePeople(state: CallIdleState, people: number, now: number): CallIdleState {
  if (people > 1) return state.aloneSince === null ? state : { ...state, aloneSince: null };
  return state.aloneSince === null ? { ...state, aloneSince: now } : state;
}

/** Quiet since the later of my last activity and being left alone: silence with company never counts. */
function quietFor(state: CallIdleState, now: number): number | null {
  if (state.aloneSince === null) return null;
  return now - Math.max(state.lastActivityAt, state.aloneSince);
}

export function callIdleStage(state: CallIdleState, now: number): CallIdleStage {
  const quiet = quietFor(state, now);
  if (quiet === null || quiet < CALL_IDLE_PROMPT_MS) return "active";
  return quiet < CALL_IDLE_LEAVE_MS ? "prompt" : "leave";
}

/** In how many ms the stage can next change (null: not until people change). */
export function callIdleNextCheck(state: CallIdleState, now: number): number | null {
  const quiet = quietFor(state, now);
  if (quiet === null) return null;
  if (quiet < CALL_IDLE_PROMPT_MS) return CALL_IDLE_PROMPT_MS - quiet;
  if (quiet < CALL_IDLE_LEAVE_MS) return CALL_IDLE_LEAVE_MS - quiet;
  return 0;
}

/** Own speech tells the server at most this often (its activity route is rate limited). */
export const CALL_ACTIVITY_EVERY_MS = 30_000;
