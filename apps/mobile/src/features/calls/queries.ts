import {
  ApiError,
  askedNow,
  callsWithoutMySeat,
  followMySeat,
  keys,
  type Me,
  type MeetingPlatform,
  presenceWithoutMySeat,
  useApi,
  withoutMySeat,
} from "@agenteschat/client";
import { answerWithin } from "@agenteschat/client/lib/errors";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { useRealtime } from "@/providers/realtime";
import { useOrgId } from "../shared/hooks";
import { callsApiOf } from "./api";
import { JOIN_LIMIT_MS } from "./logic";
import type { AgentVoicePatch, CallsApi } from "./routes";
import type { CallPresence, CallView } from "./types";

/** The calls' own query keys, under the workspace's. */
export const callKeys = {
  available: (orgId: string) => ["calls", orgId, "available"] as const,
  live: (orgId: string) => ["calls", orgId, "live"] as const,
  /** Under `live`, so what asks the live calls again asks this too. */
  presence: (orgId: string) => ["calls", orgId, "live", "presence"] as const,
  call: (orgId: string, callId: string) => ["calls", orgId, "call", callId] as const,
  transcript: (orgId: string, callId: string) => ["calls", orgId, "transcript", callId] as const,
  voices: (orgId: string) => ["calls", orgId, "voices"] as const,
  meetingWays: (orgId: string) => ["calls", orgId, "meeting-ways"] as const,
};

export function useCalls() {
  const api = useApi();
  return useMemo(() => callsApiOf(api), [api]);
}

/** The app can go to this workspace: one joined since this phone last asked for mine is asked for. Throws when it can't. */
export async function findWorkspace(qc: QueryClient, orgId: string) {
  const found = () => qc.getQueryData<Me | null>(keys.me)?.organizations.some((o) => o.id === orgId);
  if (found()) return;
  await answerWithin(qc.refetchQueries({ queryKey: keys.me, exact: true }, { throwOnError: true }), JOIN_LIMIT_MS);
  if (!found()) throw new ApiError(404, "call.not_found", "The call's workspace isn't among this person's");
}

/** What the server says of this workspace's calls; undefined while unknown or refused. */
function useAvailableAnswer() {
  const calls = useCalls();
  const orgId = useOrgId();
  return useQuery({
    queryKey: callKeys.available(orgId),
    queryFn: () => calls.available(orgId),
    staleTime: 60_000,
    retry: false,
    meta: { quiet: true },
  }).data;
}

/**
 * Whether this workspace has calls (ADR 0297: a server with the voice service, the workspace switched on, paying and in
 * good standing). Unknown or refused, no call button shows: a server without calls answers 404.
 */
export const useCallsAvailable = (): boolean => useAvailableAnswer()?.available === true;

/** Whether people outside a direct conversation can be invited into its call: false on a server that can't yet. */
export const useCallsTakeGuests = (): boolean => useAvailableAnswer()?.guests === true;

/** Whether agents here speak on their own AI in calls: one that has none can't answer there. */
export const useCallsOnOwnAi = (): boolean => useAvailableAnswer()?.ownAi === true;

/** Live calls in the conversations this person reads (who is in each). Asked again every half a minute while shown. */
export function useLiveCalls(enabled: boolean) {
  const calls = useCalls();
  const orgId = useOrgId();
  return useQuery({
    queryKey: callKeys.live(orgId),
    queryFn: async () => {
      const asked = askedNow();
      return callsWithoutMySeat(await calls.live(orgId), asked);
    },
    enabled,
    staleTime: 15_000,
    refetchInterval: enabled ? 30_000 : false,
    retry: false,
    meta: { quiet: true },
  });
}

/** The outside meetings Lodi can be sent to from here; none where the server has no calls. */
export function useMeetingWays(enabled = true): readonly MeetingPlatform[] {
  const api = useApi();
  const orgId = useOrgId();
  const q = useQuery({
    queryKey: callKeys.meetingWays(orgId),
    queryFn: () => api.calls.meetingWays(orgId),
    enabled,
    staleTime: 60_000,
    retry: false,
    meta: { quiet: true },
  });
  return q.data?.guest ?? [];
}

const NO_PRESENCE: ReadonlyMap<string, CallPresence> = new Map();
const byWho = (list: CallPresence[]) => new Map(list.map((p) => [`${p.kind}:${p.id}`, p]));

/** Everyone in a live call now, by `kind:id`, for the members' "In a call" line. Asked again every half a minute. */
export function useCallPresence(): ReadonlyMap<string, CallPresence> {
  const calls = useCalls();
  const orgId = useOrgId();
  const available = useCallsAvailable();
  const q = useQuery({
    queryKey: callKeys.presence(orgId),
    queryFn: async () => {
      const asked = askedNow();
      return presenceWithoutMySeat(orgId, await calls.presence(orgId), asked);
    },
    enabled: available,
    select: byWho,
    staleTime: 15_000,
    refetchInterval: available ? 30_000 : false,
    retry: false,
    meta: { quiet: true },
  });
  return q.data ?? NO_PRESENCE;
}

/** One call as its screens read it. */
export async function readCall(calls: CallsApi, orgId: string, callId: string) {
  const asked = askedNow();
  return withoutMySeat(await calls.get(orgId, callId), asked);
}

/** This phone's own seat, taken or given up, in what every screen reads of the calls. */
export function useMySeat() {
  const qc = useQueryClient();
  useEffect(() => followMySeat(qc, callKeys), [qc]);
}

/** One call, kept current by its conversation's `call.*` events; a guest in it, who may not follow that, by their own. */
export function useCall(callId: string | null) {
  const calls = useCalls();
  const orgId = useOrgId();
  const qc = useQueryClient();
  const { connection } = useRealtime();
  const q = useQuery({
    queryKey: callKeys.call(orgId, callId ?? ""),
    queryFn: () => readCall(calls, orgId, callId ?? ""),
    enabled: Boolean(callId),
    retry: false,
    meta: { quiet: true },
  });
  const channelId = q.data?.channelId;
  const guest = q.data?.guest === true;
  useEffect(() => {
    if (!connection || !channelId || !callId) return;
    const changed = (event: unknown) => {
      const type = (event as { type?: string }).type ?? "";
      if (!type.startsWith("call.")) return;
      const call = (event as { call?: CallView }).call;
      if (call?.id === callId) qc.setQueryData(callKeys.call(orgId, callId), withoutMySeat(call));
      else void qc.invalidateQueries({ queryKey: callKeys.call(orgId, callId) });
      void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
    };
    return guest ? connection.onUserEvent(changed) : connection.subscribe(channelId, changed);
  }, [connection, channelId, guest, callId, orgId, qc]);
  return q;
}

export function useTranscript(callId: string, enabled: boolean) {
  const calls = useCalls();
  const orgId = useOrgId();
  return useQuery({
    queryKey: callKeys.transcript(orgId, callId),
    queryFn: () => calls.transcript(orgId, callId),
    enabled,
    retry: false,
  });
}

export function useVoices(enabled: boolean) {
  const calls = useCalls();
  const orgId = useOrgId();
  return useQuery({
    queryKey: callKeys.voices(orgId),
    queryFn: () => calls.voices(orgId),
    enabled,
    staleTime: 10 * 60_000,
  });
}

/** An agent's voice, how it reacts on camera or its camera's room, saved at once; the agents' lists read again after it. */
export function useSetAgentVoice(agentId: string) {
  const calls = useCalls();
  const orgId = useOrgId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: AgentVoicePatch) => calls.setAgentVoice(orgId, agentId, patch),
    meta: { silent: true },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agentDetail(orgId, agentId) });
    },
  });
}

/** "Make tasks" on a recap: once, for everyone; the recap message comes back changed on its conversation's events. */
export function useMakeTasks(callId: string) {
  const calls = useCalls();
  const orgId = useOrgId();
  return useMutation({ mutationFn: () => calls.makeTasks(orgId, callId), meta: { silent: true } });
}
