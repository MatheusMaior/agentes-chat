import type { CallPace } from "@agenteschat/adapters";
import { and, eq, inArray, isNull, ne, schema } from "@agenteschat/db";
import { type AgentInput, updateAgent } from "../agents";
import { ForbiddenError } from "../errors";
import type { CallsDeps } from "./calls";

const { callMeetings, callParticipants, calls } = schema;

type Pace = { orgId: string; agentId: string; pace: CallPace };

/**
 * The agent's pace changed: the live calls it is in hear it from its next sentence, but `knows`, which has it already,
 * and an outside meeting, where the right hand is as every workspace starts with it. One that can't be told has it at
 * the agent's next join.
 */
export async function tellPace(
  deps: Pick<CallsDeps, "db" | "voice">,
  { orgId, agentId, pace }: Pace,
  knows?: string,
): Promise<void> {
  const live = await deps.db
    .select({ id: calls.id })
    .from(calls)
    .innerJoin(callParticipants, eq(callParticipants.callId, calls.id))
    .leftJoin(callMeetings, eq(callMeetings.callId, calls.id))
    .where(
      and(
        eq(calls.orgId, orgId),
        eq(calls.state, "live"),
        knows ? ne(calls.id, knows) : undefined,
        isNull(callMeetings.id),
        eq(callParticipants.agentId, agentId),
        inArray(callParticipants.state, ["in", "joining"]),
      ),
    );
  await Promise.all(live.map(({ id }) => deps.voice.agentNow(orgId, id, agentId, { pace }).catch(() => {})));
}

/** Changes the agent as `userId`; false when they may not. */
export async function changedAs(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  userId: string,
  { orgId, agentId }: Omit<Pace, "pace">,
  patch: Pick<AgentInput, "callPace" | "voiceId">,
): Promise<boolean> {
  try {
    await updateAgent(deps.db, userId, orgId, agentId, patch, { pubsub: deps.pubsub });
    return true;
  } catch (error) {
    if (error instanceof ForbiddenError) return false;
    throw error;
  }
}

/** Saves the agent's pace for every call as `userId`; false when they may not change the agent. `knows`: `tellPace`. */
export async function keepPace(
  deps: Pick<CallsDeps, "db" | "pubsub" | "voice">,
  userId: string,
  to: Pace,
  knows?: string,
): Promise<boolean> {
  const kept = await changedAs(deps, userId, to, { callPace: to.pace });
  if (kept) await tellPace(deps, to, knows);
  return kept;
}
