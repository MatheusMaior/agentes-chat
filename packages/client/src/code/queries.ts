import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { cacheMessageMeta } from "../api/queries";
import type { CodeDiffScope, CodeSession, CodeSuggestion, CreateCodeSessionInput } from "./types";

/**
 * React Query hooks for code sessions (ADR 0215). The user event `code_session.updated` (a session's row changed:
 * its worktree, title, PR) refetches them (`applyCodeSessionEvent`); the conversation itself is the chat's.
 */
export const codeKeys = {
  all: (orgId: string) => ["org", orgId, "code"] as const,
  list: (orgId: string) => ["org", orgId, "code", "list"] as const,
  start: (orgId: string) => ["org", orgId, "code", "start"] as const,
  one: (orgId: string, sessionId: string) => ["org", orgId, "code", "one", sessionId] as const,
  diff: (orgId: string, sessionId: string, scope: CodeDiffScope, sha?: string) =>
    ["org", orgId, "code", "one", sessionId, "diff", scope, sha ?? ""] as const,
  git: (orgId: string, sessionId: string) => ["org", orgId, "code", "one", sessionId, "git"] as const,
  gitLog: (orgId: string, sessionId: string) => ["org", orgId, "code", "one", sessionId, "git", "log"] as const,
  files: (orgId: string, sessionId: string) => ["org", orgId, "code", "one", sessionId, "files"] as const,
  file: (orgId: string, sessionId: string, path: string) =>
    ["org", orgId, "code", "one", sessionId, "file", path] as const,
  /** A session's card in the conversation it was opened from (ADR 0215 §19): `code_session.updated` reads it again. */
  link: (orgId: string, sessionId: string, messageId: string) =>
    ["org", orgId, "code", "one", sessionId, "link", messageId] as const,
  /**
   * A session's terminals, read from its computer (ADR 0215 §4): outside the session's own keys, which
   * `code_session.updated` reads again, so a change to the session never asks its computer. Still under the org's
   * keys: the list is this person's (`mine`, `keep`), and another person signing in on this device resets those.
   */
  terminals: (orgId: string, sessionId: string) => ["org", orgId, "code", "terminals", sessionId] as const,
  /** The commands its agent ran (ADR 0215 §4): read again as each of its runs ends, not with the session's row. */
  commands: (orgId: string, sessionId: string) => ["org", orgId, "code", "commands", sessionId] as const,
};

type QC = ReturnType<typeof useQueryClient>;

/** A session came back: the one in the cache, and the list refetched. */
export function cacheCodeSession(qc: QC, orgId: string, session: CodeSession) {
  qc.setQueryData(codeKeys.one(orgId, session.id), session);
  void qc.invalidateQueries({ queryKey: codeKeys.list(orgId) });
}

/** `code_session.updated` (a user event): the list and that session refetch. */
export function applyCodeSessionEvent(qc: QC, orgId: string, event: { type: string; sessionId?: unknown }) {
  if (event.type !== "code_session.updated") return;
  void qc.invalidateQueries({ queryKey: codeKeys.list(orgId) });
  if (typeof event.sessionId === "string")
    void qc.invalidateQueries({ queryKey: codeKeys.one(orgId, event.sessionId), exact: false });
}

/** The sessions I take part in; live runs and what waits on me move with the chat, so it also refetches often. */
export const useCodeSessions = (orgId: string) => {
  const api = useApi();
  return useQuery({
    queryKey: codeKeys.list(orgId),
    queryFn: () => api.code.list(orgId),
    refetchInterval: 10_000,
    meta: { quiet: true },
  });
};

export const useCodeSession = (orgId: string, sessionId: string | null | undefined) => {
  const api = useApi();
  return useQuery({
    queryKey: codeKeys.one(orgId, sessionId ?? ""),
    queryFn: () => api.code.get(orgId, sessionId as string),
    enabled: Boolean(sessionId),
    // While its worktree is being made, the header follows it.
    refetchInterval: (q) => (q.state.data?.worktree.state === "preparing" ? 3_000 : 15_000),
  });
};

export const useCodeStart = (orgId: string) => {
  const api = useApi();
  return useQuery({ queryKey: codeKeys.start(orgId), queryFn: () => api.code.start(orgId), staleTime: 60_000 });
};

/** The panel's diff: read on demand from the computer, kept a few seconds (`sha`: one commit's, with "commit"). */
export const useCodeDiff = (orgId: string, sessionId: string, scope: CodeDiffScope, enabled: boolean, sha?: string) => {
  const api = useApi();
  return useQuery({
    queryKey: codeKeys.diff(orgId, sessionId, scope, sha),
    queryFn: () => api.code.diff(orgId, sessionId, scope, sha),
    enabled,
    staleTime: 3_000,
    retry: false,
  });
};

/** The Git tab's lists, read again every few seconds while the agent works (`live`). */
export const useCodeGitLog = (orgId: string, sessionId: string, enabled: boolean, live = false) => {
  const api = useApi();
  return useQuery({
    queryKey: codeKeys.gitLog(orgId, sessionId),
    queryFn: () => api.code.gitLog(orgId, sessionId),
    enabled,
    staleTime: 3_000,
    refetchInterval: live ? 8_000 : false,
    retry: false,
  });
};

/** The Files tab's list, read again every few seconds while the agent works (`live`). */
export const useCodeFiles = (orgId: string, sessionId: string, enabled: boolean, live = false) => {
  const api = useApi();
  return useQuery({
    queryKey: codeKeys.files(orgId, sessionId),
    queryFn: () => api.code.files(orgId, sessionId),
    enabled,
    staleTime: 5_000,
    refetchInterval: live ? 15_000 : false,
    retry: false,
  });
};

/** One file of the worktree, read again every few seconds while its agent works (`live`); nothing asked without a path. */
export const useCodeFile = (orgId: string, sessionId: string, path: string | null, live = false) => {
  const api = useApi();
  return useQuery({
    queryKey: codeKeys.file(orgId, sessionId, path ?? ""),
    queryFn: () => api.code.file(orgId, sessionId, path ?? ""),
    enabled: path !== null,
    staleTime: 3_000,
    refetchInterval: live ? 5_000 : false,
    retry: false,
  });
};

/** Saves a file of the worktree: what it holds now replaces what was read, and the lists of changes read again. */
export const useSaveCodeFile = (orgId: string, sessionId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { path: string; content: string; rev: string; overwrite?: boolean }) =>
      api.code.saveFile(orgId, sessionId, input),
    // The file's tab says a failed save itself (a file that changed asks which one stays).
    meta: { silent: true },
    onSuccess: (file) => {
      qc.setQueryData(codeKeys.file(orgId, sessionId, file.path), file);
      void qc.invalidateQueries({ queryKey: codeKeys.files(orgId, sessionId) });
      void qc.invalidateQueries({ queryKey: codeKeys.git(orgId, sessionId) });
      void qc.invalidateQueries({ queryKey: codeKeys.gitLog(orgId, sessionId) });
    },
  });
};

export const useCreateCodeSession = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateCodeSessionInput) => api.code.create(orgId, input),
    onSuccess: (session) => cacheCodeSession(qc, orgId, session),
  });
};

export const useRetryCodeSession = (orgId: string, sessionId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.code.retry(orgId, sessionId),
    onSuccess: (session) => cacheCodeSession(qc, orgId, session),
  });
};

export const useCloseCodeSession = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) => api.code.close(orgId, sessionId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: codeKeys.all(orgId) }),
  });
};

/** Adds a phone to the session (ADR 0215 §18): the session comes back showing it. */
export const useAddCodeSessionDevice = (orgId: string, sessionId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (phoneId: string) => api.code.addDevice(orgId, sessionId, phoneId),
    onSuccess: (session) => cacheCodeSession(qc, orgId, session),
  });
};

/** Takes a phone out of the session (ADR 0215 §18): the session comes back without it. */
export const useRemoveCodeSessionDevice = (orgId: string, sessionId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (phoneId: string) => api.code.removeDevice(orgId, sessionId, phoneId),
    onSuccess: (session) => cacheCodeSession(qc, orgId, session),
  });
};

/**
 * A session's terminals and the caps they count against (ADR 0215 §4), asked of its computer each time they are shown
 * (`enabled`): never fresh, since terminals open and end on the computer without a word to the app.
 */
export const useCodeTerminals = (orgId: string, sessionId: string, enabled: boolean) => {
  const api = useApi();
  return useQuery({
    queryKey: codeKeys.terminals(orgId, sessionId),
    queryFn: () => api.code.terminals(orgId, sessionId),
    enabled,
    staleTime: 0,
    retry: false,
  });
};

/**
 * Closes one of the session's terminals (ADR 0215 §4). Its list is read again whatever the answer (one already gone
 * leaves it too), and the close stays pending until it is.
 */
export const useEndCodeTerminal = (orgId: string, sessionId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (terminalId: string) => api.code.endTerminal(orgId, sessionId, terminalId),
    onSettled: () => qc.invalidateQueries({ queryKey: codeKeys.terminals(orgId, sessionId) }),
  });
};

/**
 * New tab › Conversation (ADR 0215 §16): another conversation in the session, its root and its number. It resolves
 * once the session was read again, so its conversations already hold the new one.
 */
export const useNewCodeConversation = (orgId: string, sessionId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.code.newConversation(orgId, sessionId),
    onSuccess: () => qc.invalidateQueries({ queryKey: codeKeys.one(orgId, sessionId), exact: true }),
  });
};

/**
 * The commands the session's agent ran lately (ADR 0215 §4, the overview's Commands), oldest first. `version` changes
 * as its runs end (the caller counts them), which reads it again; the running ones are the chat's live events.
 */
export const useCodeCommands = (orgId: string, sessionId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: codeKeys.commands(orgId, sessionId),
    queryFn: () => api.code.commands(orgId, sessionId),
    enabled,
    staleTime: 30_000,
    meta: { quiet: true },
  });
};

/**
 * A conversation's name, closing it or opening it again (ADR 0215 §16). Each resolves once the session was read again,
 * so its tabs already show the change.
 */
export const useCodeConversationActions = (orgId: string, sessionId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  const reread = () => qc.invalidateQueries({ queryKey: codeKeys.one(orgId, sessionId), exact: true });
  return {
    rename: useMutation({
      mutationFn: ({ rootId, title }: { rootId: string; title: string }) =>
        api.code.renameConversation(orgId, sessionId, rootId, title),
      onSuccess: reread,
    }),
    close: useMutation({
      mutationFn: ({ rootId, stop }: { rootId: string; stop?: boolean }) =>
        api.code.closeConversation(orgId, sessionId, rootId, stop),
      onSuccess: reread,
    }),
    reopen: useMutation({
      mutationFn: (rootId: string) => api.code.reopenConversation(orgId, sessionId, rootId),
      onSuccess: reread,
    }),
  };
};

/**
 * A session's card in the conversation it was opened from (ADR 0215 §19), by its milestone notice there (`messageId`):
 * its state, pull request and change, for whoever reads that conversation. Never polled: the session's people get
 * `code_session.updated`, and anyone else reads it again when the page comes back into focus, once it is stale.
 */
export const useCodeSessionLink = (orgId: string, sessionId: string, messageId: string) => {
  const api = useApi();
  return useQuery({
    queryKey: codeKeys.link(orgId, sessionId, messageId),
    queryFn: () => api.code.link(orgId, messageId),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    retry: false,
    meta: { quiet: true },
  });
};

/**
 * A suggested session's card on the agent's reply (ADR 0215 §11), as the server says it (`code.suggestion`) or as a
 * decision here makes it: in every loaded list of its channel.
 */
export function cacheCodeSuggestion(
  qc: QC,
  orgId: string,
  channelId: string,
  messageId: string,
  suggestion: CodeSuggestion,
) {
  cacheMessageMeta(qc, orgId, channelId, messageId, () => ({ codeSuggestion: suggestion }));
}

/** What a decision on a suggestion names: its message, where it is, and the card as it was. */
export interface CodeSuggestionDecision {
  channelId: string;
  messageId: string;
  suggestion: CodeSuggestion;
  /** Who decides (the viewer): the card says it at once. */
  userId: string;
}

/** "Fazer aqui": the card says it at once; the agent goes on in the conversation. */
export const useKeepCodeSuggestionHere = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (d: CodeSuggestionDecision) => api.code.keepHere(orgId, d.messageId),
    onMutate: (d) =>
      cacheCodeSuggestion(qc, orgId, d.channelId, d.messageId, {
        ...d.suggestion,
        status: "here",
        by: d.userId,
        at: new Date().toISOString(),
      }),
    onSuccess: (res, d) => cacheCodeSuggestion(qc, orgId, d.channelId, d.messageId, res.suggestion),
    onError: (_error, d) => cacheCodeSuggestion(qc, orgId, d.channelId, d.messageId, d.suggestion),
  });
};
