import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import type { PairMaestri } from "../code/api";

export type { MaestriDevices, PairMaestri } from "../code/api";

const devicesKey = (orgId: string) => ["org", orgId, "maestri"];

export function useMaestri(orgId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: devicesKey(orgId),
    queryFn: () => api.code.maestri(orgId),
    enabled,
    retry: false,
  });
}

function useRefreshMaestri(orgId: string) {
  const qc = useQueryClient();
  return async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: devicesKey(orgId) }),
      qc.invalidateQueries({ queryKey: ["org", orgId, "agent-coding"] }),
    ]);
  };
}

export function usePairMaestri(orgId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: (input: PairMaestri) => api.code.pairMaestri(orgId, input),
    onSuccess: useRefreshMaestri(orgId),
    // A one-time pairing code must never enter the offline retry queue.
    networkMode: "always",
    retry: false,
    gcTime: 0,
    meta: { silent: true },
  });
}

export function useForgetMaestri(orgId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: (linkId: string) => api.code.forgetMaestri(orgId, linkId),
    onSuccess: useRefreshMaestri(orgId),
    meta: { silent: true },
  });
}
