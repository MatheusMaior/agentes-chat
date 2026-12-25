import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./context";
import { keys } from "./keys";
import type { AppConsentDecision, IntegrationAppInput, PersonalTokenInput } from "./types";

/** `/autorizar?req=`: the app asking and the workspaces it could get (ADR 0119). Asked once: it answers once. */
export const useAppConsent = (requestId: string) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.appConsent(requestId),
    queryFn: () => api.apps.consent(requestId),
    enabled: requestId.length > 0,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    meta: { quiet: true },
  });
};

/** Permitir or Cancelar on the consent page; the page goes to `redirectTo` once. */
export function useDecideAppConsent(requestId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AppConsentDecision) => api.apps.decide(requestId, input),
    meta: { silent: true },
    onSuccess: (_r, input) => {
      if (input.orgId) void qc.invalidateQueries({ queryKey: ["org", input.orgId, "apps"] });
    },
  });
}

/** Settings → AI apps. `pollMs`: also refetch this often (while waiting for an app to connect). */
export const useApps = (orgId: string, all = false, pollMs: number | false = false) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.apps(orgId, all),
    queryFn: () => api.apps.list(orgId, all),
    refetchInterval: pollMs,
    // "Show all" keeps the shorter list on screen until the whole one comes.
    placeholderData: (prev) => prev,
  });
};

/** Settings › Integrations (ADR 0251): the workspace's integration apps. */
export const useIntegrationApps = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.integrationApps(orgId),
    queryFn: () => api.integrationApps.list(orgId),
    enabled,
  });
};

/** Make, change, rotate and remove integration apps; what shows once comes back in each answer. */
export function useIntegrationAppActions(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: keys.integrationApps(orgId) });
  const silent = { meta: { silent: true }, onSuccess: done };
  return {
    create: useMutation({
      mutationFn: (input: IntegrationAppInput) => api.integrationApps.create(orgId, input),
      ...silent,
    }),
    update: useMutation({
      mutationFn: (v: { appId: string; input: Partial<IntegrationAppInput> }) =>
        api.integrationApps.update(orgId, v.appId, v.input),
      ...silent,
    }),
    newToken: useMutation({ mutationFn: (appId: string) => api.integrationApps.newToken(orgId, appId), ...silent }),
    revokeToken: useMutation({
      mutationFn: (appId: string) => api.integrationApps.revokeToken(orgId, appId),
      ...silent,
    }),
    newWebhookSecret: useMutation({
      mutationFn: (appId: string) => api.integrationApps.newWebhookSecret(orgId, appId),
      ...silent,
    }),
    remove: useMutation({ mutationFn: (appId: string) => api.integrationApps.remove(orgId, appId), ...silent }),
  };
}

/** Desconectar an app, Revogar a token, Criar token: both lists refresh. */
export function useAppActions(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ["org", orgId, "apps"] });
  return {
    disconnect: useMutation({ mutationFn: (grantId: string) => api.apps.disconnect(orgId, grantId), onSuccess: done }),
    revokeToken: useMutation({
      mutationFn: (grantId: string) => api.apps.revokeToken(orgId, grantId),
      onSuccess: done,
    }),
    createToken: useMutation({
      mutationFn: (input: PersonalTokenInput) => api.apps.createToken(orgId, input),
      meta: { silent: true },
      onSuccess: done,
    }),
  };
}
