import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiClient } from "./client";
import { useApi } from "./context";
import { keys } from "./keys";
import type { AgentEmailFilter, AgentEmailInput, WorkspaceEmailInput } from "./types";

/** The agents' own email (ADR 0333). `OrgSummary.agentMail` says whether the workspace has it: ask only then. */
const emailOf = (api: ApiClient) => {
  if (!api.agentEmail) throw new Error("This server has no email for agents");
  return api.agentEmail;
};

/** A new address takes seconds to be ready: its screens ask again until it is. */
const CREATING_POLL_MS = 3_000;
/** The whole workspace's: thousands of agents get theirs a few a minute, and a workspace on hold gets none. */
const WORKSPACE_POLL_MS = 30_000;
/** Email comes in, and what was sent arrives or bounces, while a screen of it is open. */
const LIST_POLL_MS = 30_000;

/** An agent's email conversations, the newest first, a page at a time. `counts` and `notice` come with every page. */
export function useAgentEmail(
  orgId: string,
  agentId: string,
  { filter = "all", q = "", enabled = true }: { filter?: AgentEmailFilter; q?: string; enabled?: boolean } = {},
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: keys.agentEmailList(orgId, agentId, filter, q),
    queryFn: ({ pageParam }) =>
      emailOf(api).list(orgId, agentId, {
        filter,
        ...(q ? { q } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    enabled: enabled && Boolean(api.agentEmail),
    // The list stands while its next filter or words load; never another agent's.
    placeholderData: (previous, query) => (query?.queryKey.includes(agentId) ? previous : undefined),
    refetchInterval: LIST_POLL_MS,
    refetchOnWindowFocus: true,
  });
}

/** One conversation, the oldest email first; asks nothing while `threadId` is null. */
export function useAgentEmailThread(orgId: string, agentId: string, threadId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: keys.agentEmailThread(orgId, agentId, threadId ?? ""),
    queryFn: () => emailOf(api).thread(orgId, agentId, threadId ?? ""),
    enabled: threadId !== null && Boolean(api.agentEmail),
    refetchInterval: LIST_POLL_MS,
    refetchOnWindowFocus: true,
  });
}

export function useAgentEmailSettings(orgId: string, agentId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: keys.agentEmailSettings(orgId, agentId),
    queryFn: () => emailOf(api).settings(orgId, agentId),
    enabled: enabled && Boolean(api.agentEmail),
    refetchInterval: (query) => (query.state.data?.state === "creating" ? CREATING_POLL_MS : false),
  });
}

/** For who may `configure`. */
export function useWorkspaceEmail(orgId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: keys.workspaceEmail(orgId),
    queryFn: () => emailOf(api).workspace(orgId),
    enabled: enabled && Boolean(api.agentEmail),
    refetchInterval: (query) =>
      query.state.data?.agents.some((a) => a.state === "creating") ? WORKSPACE_POLL_MS : false,
  });
}

export function useAgentEmailMutations(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  /** The agents' own lines (`Agent.email`) follow either switch. */
  const refreshAgents = () => void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
  return {
    update: useMutation({
      mutationFn: ({ agentId, ...input }: AgentEmailInput & { agentId: string }) =>
        emailOf(api).update(orgId, agentId, input),
      onSuccess: (saved, { agentId }) => {
        qc.setQueryData(keys.agentEmailSettings(orgId, agentId), saved);
        void qc.invalidateQueries({ queryKey: keys.workspaceEmail(orgId) });
        refreshAgents();
      },
    }),
    updateWorkspace: useMutation({
      mutationFn: (input: WorkspaceEmailInput) => emailOf(api).updateWorkspace(orgId, input),
      onSuccess: (saved, input) => {
        qc.setQueryData(keys.workspaceEmail(orgId), saved);
        // Whether new agents get one is in `GET /me` (`OrgSummary.agentMail`), and so in "Create agent".
        if (input.newAgents !== undefined) void qc.invalidateQueries({ queryKey: keys.me });
        if (input.enabled === undefined) return;
        // Every agent's: the switch of them all reaches ones this list leaves out.
        void qc.invalidateQueries({ queryKey: keys.agentsEmail(orgId) });
        refreshAgents();
      },
    }),
  };
}
