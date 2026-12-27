import { type InfiniteData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiClient } from "./client";
import { useApi } from "./context";
import { keys } from "./keys";
import type {
  AgentEmailConversation,
  AgentEmailFilter,
  AgentEmailInput,
  AgentEmailPage,
  WorkspaceEmailInput,
} from "./types";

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
    // The list stands while its next words load, and only its counts while another filter does: one folder's rows are
    // never another's. Never another agent's.
    placeholderData: (previous, query) =>
      !query?.queryKey.includes(agentId)
        ? undefined
        : query.queryKey.at(-2) === filter
          ? previous
          : previous && {
              ...previous,
              pages: previous.pages.slice(0, 1).map((page) => ({ ...page, threads: [], nextCursor: null })),
            },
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
    // Its row may have turned unread since it was last open.
    refetchOnMount: "always",
  });
}

/**
 * What a person does with one agent's conversations. Read and unread show at once, in every view of the list and in the
 * inbox's count.
 */
export function useAgentEmailActions(orgId: string, agentId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const lists = { queryKey: keys.agentEmailLists(orgId, agentId) };
  const thread = (id: string) => keys.agentEmailThread(orgId, agentId, id);
  const show = (id: string, unread: boolean) => {
    const inbox = keys.agentEmailList(orgId, agentId, "inbox", "").slice(0, -1);
    const turns = qc
      .getQueriesData<InfiniteData<AgentEmailPage>>({ queryKey: inbox })
      .some(([, data]) => data?.pages.some((p) => p.threads.some((t) => t.id === id && Boolean(t.unread) !== unread)));
    const step = turns ? (unread ? 1 : -1) : 0;
    qc.setQueriesData<InfiniteData<AgentEmailPage>>(
      lists,
      (data) =>
        data && {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            counts: { ...page.counts, unread: Math.max(0, (page.counts.unread ?? 0) + step) },
            threads: page.threads.map((t) => (t.id === id ? { ...t, unread } : t)),
          })),
        },
    );
  };
  return {
    markRead: useMutation({
      meta: { silent: true },
      mutationFn: ({ id, asOf }: { id: string; asOf?: string }) =>
        emailOf(api).markRead(orgId, agentId, id, true, asOf),
      onMutate: ({ id }) => {
        show(id, false);
        qc.setQueryData<AgentEmailConversation>(
          thread(id),
          (now) => now && { ...now, unread: false, items: now.items.map((item) => ({ ...item, unread: false })) },
        );
      },
      // A list asked for before the server knew still says unread.
      onSettled: () => void qc.invalidateQueries(lists),
    }),
    markUnread: useMutation({
      mutationFn: (id: string) => emailOf(api).markRead(orgId, agentId, id, false),
      onMutate: (id) => show(id, true),
      onSettled: (_, __, id) => {
        void qc.invalidateQueries(lists);
        // Read again when it is opened: what is kept of it says it is read.
        qc.removeQueries({ queryKey: thread(id), type: "inactive" });
      },
    }),
    markAllRead: useMutation({
      mutationFn: (asOf?: string) => emailOf(api).markAllRead(orgId, agentId, asOf),
      onSuccess: () => qc.removeQueries({ queryKey: thread("").slice(0, -1), type: "inactive" }),
      onSettled: () => void qc.invalidateQueries(lists),
    }),
    setSpam: useMutation({
      mutationFn: ({ id, spam }: { id: string; spam: boolean }) => emailOf(api).setSpam(orgId, agentId, id, spam),
      onSuccess: (now, { id }) => qc.setQueryData(thread(id), now),
      onSettled: () => void qc.invalidateQueries(lists),
    }),
    release: useMutation({
      mutationFn: ({ threadId, itemId }: { threadId: string; itemId: string }) =>
        emailOf(api).release(orgId, agentId, threadId, itemId),
      onSuccess: (now, { threadId }) => qc.setQueryData(thread(threadId), now),
      onSettled: () => void qc.invalidateQueries(lists),
    }),
    /** A file's bytes, to save or to pass on. Kept nowhere. */
    file: useMutation({
      gcTime: 0,
      mutationFn: ({ threadId, itemId, n }: { threadId: string; itemId: string; n: number }) =>
        emailOf(api).file(orgId, agentId, threadId, itemId, n),
      // Held back or gone since it was shown: the conversation says so too.
      onError: (_, { threadId }) => void qc.invalidateQueries({ queryKey: thread(threadId) }),
    }),
    /** Asked for each time, and kept nowhere: it goes with the screen that shows it. */
    heldText: useMutation({
      gcTime: 0,
      mutationFn: ({ threadId, itemId }: { threadId: string; itemId: string }) =>
        emailOf(api).heldText(orgId, agentId, threadId, itemId),
    }),
  };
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
