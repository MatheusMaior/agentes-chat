import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import type { CallParticipantKind, CallPresence, CallView, CallWork, MeetingPlatform } from "./types";

/**
 * React Query hooks around calls (ADR 0297). Joining, leaving and the media are the call session's (one per device);
 * these read the lists and the call rows and make the few writes a screen does on its own.
 */

/** Whether calls show is asked again this often: the voice service's switch turns them off within a minute. */
export const CALLS_AVAILABLE_REFRESH_MS = 60_000;

export const callKeys = {
  all: (orgId: string) => ["org", orgId, "calls"] as const,
  available: (orgId: string) => ["org", orgId, "calls", "available"] as const,
  live: (orgId: string) => ["org", orgId, "calls", "live"] as const,
  /** Under `live`, so what asks the live calls again asks this too. */
  presence: (orgId: string) => ["org", orgId, "calls", "live", "presence"] as const,
  one: (orgId: string, callId: string) => ["org", orgId, "calls", "one", callId] as const,
  transcript: (orgId: string, callId: string) => ["org", orgId, "calls", "transcript", callId] as const,
  voices: (orgId: string) => ["org", orgId, "calls", "voices"] as const,
  ways: (orgId: string) => ["org", orgId, "calls", "ways"] as const,
};

/** `GET …/calls/available`: whether calls are on here, and whether the server records them. */
function useAvailableAnswer(orgId: string | null | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: callKeys.available(orgId ?? ""),
    queryFn: () => api.calls.available(orgId ?? ""),
    enabled: !!orgId,
    staleTime: CALLS_AVAILABLE_REFRESH_MS,
    refetchInterval: CALLS_AVAILABLE_REFRESH_MS,
    retry: false,
    meta: { quiet: true },
  }).data;
}

/** False until the server says yes: nothing about calls shows before. */
export function useCallsAvailable(orgId: string | null | undefined): boolean {
  return useAvailableAnswer(orgId)?.available === true;
}

/** Whether the server records calls: false (or a server from before) hides Record. */
export function useCallsRecordable(orgId: string | null | undefined): boolean {
  return useAvailableAnswer(orgId)?.recording === true;
}

/** Whether people outside a direct conversation can be invited into its call: false on a server that can't yet. */
export function useCallsTakeGuests(orgId: string | null | undefined): boolean {
  return useAvailableAnswer(orgId)?.guests === true;
}

/** Whether agents here speak on their own AI in calls: one that has none can't answer there. */
export function useCallsOnOwnAi(orgId: string | null | undefined): boolean {
  return useAvailableAnswer(orgId)?.ownAi === true;
}

/** Live calls in conversations I can read, and those I am a guest in (the sidebar's voice rooms and call marks). */
export function useLiveCalls(orgId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: callKeys.live(orgId),
    queryFn: () => api.calls.live(orgId),
    enabled,
    meta: { quiet: true },
  });
}

/** Everyone in a live call now, by `kind:id` (one query for every row and card that says "In a call"). */
export function useCallPresence(orgId: string): ReadonlyMap<string, CallPresence> {
  const api = useApi();
  const available = useCallsAvailable(orgId);
  const { data } = useQuery({
    queryKey: callKeys.presence(orgId),
    queryFn: () => api.calls.presence(orgId),
    enabled: available,
    select: byWho,
    meta: { quiet: true },
  });
  return data ?? NO_PRESENCE;
}
const NO_PRESENCE: ReadonlyMap<string, CallPresence> = new Map();
const byWho = (list: CallPresence[]) => new Map(list.map((p) => [`${p.kind}:${p.id}`, p]));

/** Where someone is in a call: undefined when not in one, `channelId` null when the call isn't named to me. */
export function useInCallWhere(orgId: string, kind: CallParticipantKind, id: string): CallPresence | undefined {
  return useCallPresence(orgId).get(`${kind}:${id}`);
}

/** The live call of a conversation, if any. */
export function useChannelCall(orgId: string, channelId: string | null | undefined, enabled = true): CallView | null {
  const { data } = useLiveCalls(orgId, enabled && !!channelId);
  return data?.find((c) => c.channelId === channelId && c.state === "live") ?? null;
}

/** The outside meetings Lodi can be sent to from here; none where the server has no calls. */
export function useMeetingWays(orgId: string, enabled = true): readonly MeetingPlatform[] {
  const api = useApi();
  const { data } = useQuery({
    queryKey: callKeys.ways(orgId),
    queryFn: () => api.calls.meetingWays(orgId),
    enabled,
    retry: false,
    meta: { quiet: true },
  });
  return data?.guest ?? [];
}

export function useCallTranscript(orgId: string, callId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: callKeys.transcript(orgId, callId),
    queryFn: () => api.calls.transcript(orgId, callId),
    enabled,
  });
}

export function useCallVoices(orgId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: callKeys.voices(orgId),
    queryFn: () => api.calls.voices(orgId),
    enabled,
    staleTime: 10 * 60_000,
  });
}

function useCallWrite<A>(orgId: string, fn: (a: A) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => void qc.invalidateQueries({ queryKey: callKeys.live(orgId) }),
  });
}

export function useInviteAgentToCall(orgId: string, callId: string) {
  const api = useApi();
  return useCallWrite(orgId, (agentId: string) => api.calls.inviteAgent(orgId, callId, agentId));
}

export function useInvitePersonToCall(orgId: string, callId: string) {
  const api = useApi();
  return useCallWrite(orgId, (userId: string) => api.calls.invitePerson(orgId, callId, userId));
}

export function useRemoveAgentFromCall(orgId: string, callId: string) {
  const api = useApi();
  return useCallWrite(orgId, (agentId: string) => api.calls.removeAgent(orgId, callId, agentId));
}

export function useQuietAgentInCall(orgId: string, callId: string) {
  const api = useApi();
  return useCallWrite(orgId, (v: { agentId: string; quiet: boolean }) =>
    api.calls.quietAgent(orgId, callId, v.agentId, v.quiet),
  );
}

export function useStopAgentScreenInCall(orgId: string, callId: string) {
  const api = useApi();
  return useCallWrite(orgId, (agentId: string) => api.calls.stopAgentScreen(orgId, callId, agentId));
}

/**
 * Tells this person that someone else in the call took over the computer they had control of (`onTaken`: which agent's,
 * and who has it now). A control handed back, or that ended, is nobody's taking.
 */
export function useControlTakenOver(
  call: Pick<CallView, "id" | "participants"> | null | undefined,
  meId: string,
  onTaken: (agentId: string, userId: string) => void,
) {
  const mine = useRef<{ callId: string; agents: string[] } | null>(null);
  const tell = useRef(onTaken);
  tell.current = onTaken;
  useEffect(() => {
    const had = mine.current?.callId === call?.id ? (mine.current?.agents ?? []) : [];
    for (const p of call?.participants ?? [])
      if (p.controlledBy && p.controlledBy !== meId && had.includes(p.id)) tell.current(p.id, p.controlledBy);
    mine.current = call
      ? { callId: call.id, agents: call.participants.filter((p) => p.controlledBy === meId).map((p) => p.id) }
      : null;
  }, [call, meId]);
}

export function useRemovePersonFromCall(orgId: string, callId: string) {
  const api = useApi();
  return useCallWrite(orgId, (userId: string) => api.calls.removePerson(orgId, callId, userId));
}

export function useMutePersonInCall(orgId: string, callId: string) {
  const api = useApi();
  return useCallWrite(orgId, (userId: string) => api.calls.mutePerson(orgId, callId, userId));
}

/** "Make tasks" on a recap card: the card's message is published again by the server; the list reads it anyway. */
export function useMakeRecapTasks(orgId: string, channelId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (callId: string) => api.calls.makeTasks(orgId, callId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.messages(orgId, channelId) }),
  });
}

/**
 * How long the stage keeps an agent's file after its presence left it, while the agent is still in the call: between
 * two edits, asking "are you seeing it?" and hearing the answer, the file stays up instead of blinking away.
 */
export const STAGE_LINGER_MS = 60_000;

type StageCall = {
  participants: readonly { kind: string; id: string; state: string }[];
  work?: CallWork | null;
};

/** The work the call's stage shows: the server's, or the last one for `STAGE_LINGER_MS` with its agent still in. */
export function useStageLinger(call: StageCall | null | undefined): CallWork | null {
  const work = call?.work ?? null;
  const [kept, setKept] = useState<CallWork | null>(work);
  const key = work ? `${work.agentId}:${work.fileId}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per file put on the stage or taken off (`key`)
  useEffect(() => {
    if (work) {
      setKept(work);
      return;
    }
    const timer = setTimeout(() => setKept(null), STAGE_LINGER_MS);
    return () => clearTimeout(timer);
  }, [key]);
  if (work) return work;
  const agentIn = call?.participants.some((p) => p.kind === "agent" && p.id === kept?.agentId && p.state === "in");
  return kept && agentIn ? kept : null;
}
