import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./context";
import { keys } from "./keys";
import type { EmailDomain } from "./types";

/** How often a domain that waits for its records, or whose agents are moving, is read again while someone looks. */
const WATCHED_MS = 5000;

const moves = (d: EmailDomain | null) => d && [d.state, d.inUse, d.moving].join();

/** The agents' addresses, and what a new one's ends with (`GET /me`), follow the domain: read again when it moved on. */
function followDomain(qc: QueryClient, orgId: string, now: EmailDomain | null) {
  const had = qc.getQueryData<EmailDomain | null>(keys.emailDomain(orgId));
  if (had === undefined || moves(had) === moves(now)) return;
  for (const queryKey of [keys.me, keys.agents(orgId), keys.workspaceEmail(orgId), keys.agentsEmail(orgId)])
    void qc.invalidateQueries({ queryKey });
}

/** The workspace's own domain for its agents' email (ADR 0333); null without one. `watch`: its screen is open. */
export function useEmailDomain(orgId: string, { enabled = true, watch = false } = {}) {
  const api = useApi();
  const qc = useQueryClient();
  return useQuery({
    queryKey: keys.emailDomain(orgId),
    queryFn: async () => {
      const now = (await api.emailDomain?.get(orgId)) ?? null;
      followDomain(qc, orgId, now);
      return now;
    },
    enabled: enabled && Boolean(api.emailDomain),
    refetchInterval: ({ state: { data } }) =>
      watch && data && (data.state === "pending" || data.moving > 0) ? WATCHED_MS : false,
  });
}

export function useEmailDomainMutations(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const domain = () => {
    if (!api.emailDomain) throw new Error("This server has no domains for agents' email");
    return api.emailDomain;
  };
  const onSuccess = (now: EmailDomain | null) => {
    followDomain(qc, orgId, now);
    qc.setQueryData(keys.emailDomain(orgId), now);
  };
  return {
    add: useMutation({
      // Refused, the field it was typed in says why.
      meta: { silent: true },
      mutationFn: (name: string) => domain().add(orgId, name),
      onSuccess,
    }),
    check: useMutation({ mutationFn: () => domain().check(orgId), onSuccess }),
    use: useMutation({ mutationFn: (inUse: boolean) => domain().use(orgId, inUse), onSuccess }),
    remove: useMutation({ mutationFn: () => domain().remove(orgId), onSuccess }),
  };
}
