import { keys, useApi } from "@agenteschat/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { useRealtime } from "@/providers/realtime";
import { useOrgId } from "../shared/hooks";
import { callsApiOf } from "./api";
import type { CallLook, CallPresence, CallView } from "./types";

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

/**
 * Whether this workspace has calls (ADR 0297: a server with the voice service, the workspace switched on, paying and in
 * good standing). Unknown or refused, no call button shows: a server without calls answers 404.
 */
export function useCallsAvailable(): boolean {
  const calls = useCalls();
  const orgId = useOrgId();
  const q = useQuery({
    queryKey: callKeys.available(orgId),
    queryFn: () => calls.available(orgId),
    staleTime: 60_000,
    retry: false,
    meta: { quiet: true },
  });
  return q.data?.available === true;
}

/** Live calls in the conversations this person reads (who is in each). Asked again every half a minute while shown. */
export function useLiveCalls(enabled: boolean) {
  const calls = useCalls();
  const orgId = useOrgId();
  return useQuery({
    queryKey: callKeys.live(orgId),
    queryFn: () => calls.live(orgId),
    enabled,
    staleTime: 15_000,
    refetchInterval: enabled ? 30_000 : false,
    retry: false,
    meta: { quiet: true },
  });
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
    queryFn: () => calls.presence(orgId),
    enabled: available,
    select: byWho,
    staleTime: 15_000,
    refetchInterval: available ? 30_000 : false,
    retry: false,
    meta: { quiet: true },
  });
  return q.data ?? NO_PRESENCE;
}

/** One call, kept current by its conversation's `call.*` events. */
export function useCall(callId: string | null) {
  const calls = useCalls();
  const orgId = useOrgId();
  const qc = useQueryClient();
  const { connection } = useRealtime();
  const q = useQuery({
    queryKey: callKeys.call(orgId, callId ?? ""),
    queryFn: () => calls.get(orgId, callId ?? ""),
    enabled: Boolean(callId),
    retry: false,
    meta: { quiet: true },
  });
  const channelId = q.data?.channelId;
  useEffect(() => {
    if (!connection || !channelId || !callId) return;
    return connection.subscribe(channelId, (event) => {
      const type = (event as { type?: string }).type ?? "";
      if (!type.startsWith("call.")) return;
      const call = (event as { call?: CallView }).call;
      if (call?.id === callId) qc.setQueryData(callKeys.call(orgId, callId), call);
      else void qc.invalidateQueries({ queryKey: callKeys.call(orgId, callId) });
      void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
    });
  }, [connection, channelId, callId, orgId, qc]);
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
    mutationFn: (patch: { voiceId?: string; callLook?: CallLook; cameraScene?: string; shareOffice?: boolean }) =>
      calls.setAgentVoice(orgId, agentId, patch),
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
