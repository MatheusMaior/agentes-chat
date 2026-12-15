import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import type { CallParticipantKind, CallPresence, CallView } from "./types";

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
};

/** False until the server says yes: nothing about calls shows before. */
export function useCallsAvailable(orgId: string | null | undefined): boolean {
  const api = useApi();
  const { data } = useQuery({
    queryKey: callKeys.available(orgId ?? ""),
    queryFn: () => api.calls.available(orgId ?? ""),
    enabled: !!orgId,
    staleTime: CALLS_AVAILABLE_REFRESH_MS,
    refetchInterval: CALLS_AVAILABLE_REFRESH_MS,
    retry: false,
    meta: { quiet: true },
  });
  return data?.available === true;
}

/** Live calls in conversations I can read (the sidebar's voice rooms and call marks). */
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

export function useRemoveAgentFromCall(orgId: string, callId: string) {
  const api = useApi();
  return useCallWrite(orgId, (agentId: string) => api.calls.removeAgent(orgId, callId, agentId));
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
