import {
  type CodingAppId,
  codingAppIds,
  codingApps,
  isCodingApp,
  isDirectCodingApp,
  isPairedCodingApp,
} from "@agenteschat/providers/coding";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import { keys } from "../api/keys";
import type { Message, ThreadInfo } from "../api/types";
import { quoteExcerpt } from "../lib/reply";

export { codingApps, isCodingApp };
export type CodingProvider = CodingAppId;
export function codingAppLabel(provider: CodingProvider) {
  return isCodingApp(provider) ? codingApps[provider].label : provider;
}
export const CODING_PROMPT_LIMIT = 16_000;
export interface CodingTarget {
  provider: CodingProvider | null;
  connectionId: string | null;
  projectId: string | null;
}
export interface AgentCoding extends CodingTarget {
  connections: { id: string; label: string; providers?: CodingProvider[] }[];
  computers: { id: string; label: string }[];
  pairings?: { provider: CodingProvider; id: string; label: string }[];
  hasComputer: boolean;
  defaultComputerId: string | null;
}
export interface ConversationCodingTask {
  id: string;
  agentId: string;
  threadId: string | null;
  title?: string;
  state?: CodingTask["state"];
  provider?: CodingProvider;
  project?: string;
  threadState?: ThreadInfo["state"] | null;
  waitingFor?: CodingTask["waitingFor"];
  ci?: CodingTask["ci"];
  prState?: CodingTask["prState"];
  updatedAt?: string;
}
/** The app a session is in. `id` null: a server that declares its sessions, with the name and picture it gave. */
export interface SessionApp {
  id: CodingProvider | null;
  name: string;
  icon: string | null;
}
/** An older server names the app by its id alone. */
export const sessionApp = ({ app, provider }: Pick<CodingTask, "app" | "provider">): SessionApp =>
  app ?? {
    id: provider === "mcp" ? null : provider,
    name: provider === "mcp" ? "" : codingAppLabel(provider),
    icon: null,
  };
export interface CodingTask {
  threadId?: string | null;
  branch?: string | null;
  targetLabel?: string | null;
  changes?: { additions: number; deletions: number; files?: number } | null;
  id: string;
  provider: CodingProvider | "mcp";
  app?: SessionApp;
  title: string;
  project: string;
  state: "starting" | "working" | "waiting" | "completed" | "failed" | "stopped" | "disconnected";
  waitingFor?: "answer" | "approval" | "app" | null;
  text: string | null;
  url: string | null;
  prUrl: string | null;
  prState: "open" | "merged" | "closed" | null;
  ci: "pending" | "passed" | "failed" | null;
  canControl: boolean;
  /** Its app takes a stop from here. Absent on an older server, where whoever writes to it stops it. */
  canStop?: boolean;
  /** Started here by an agent, or a session a person mentioned with `@`. Absent on an older server. */
  kind?: "task" | "link";
  startedAt?: string;
  /** Its app says what it does step by step. */
  tracksSteps?: boolean;
  canMerge?: boolean;
  updatedAt: string;
}
export type CodingAction = { action: "send"; prompt: string } | { action: "stop" | "refresh" };

export function codingTaskId(meta: unknown): string | null {
  const id = (meta as { codingTask?: { id?: unknown } } | null)?.codingTask?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** Earlier launches contain a machine-generated status in the root, not the agent's words. */
export function codingAcknowledged(message: Pick<Message, "author" | "meta" | "threadId" | "local">) {
  return (
    !message.threadId &&
    !message.local &&
    message.author.type === "agent" &&
    !!codingTaskId(message.meta) &&
    (message.meta?.codingTask as { acknowledged?: unknown } | undefined)?.acknowledged === true
  );
}

/** A live update belongs inside the thread until it becomes a message there. */
export function codingProgressText(
  task: Pick<CodingTask, "state" | "title" | "text">,
  messages: readonly Pick<Message, "body">[] | undefined,
) {
  if (task.state !== "working" || !task.text?.trim() || !messages) return null;
  const text = quoteExcerpt(task.text, 110);
  if (!text || text === quoteExcerpt(task.title, 110) || messages.some((m) => quoteExcerpt(m.body, 110) === text))
    return null;
  return text;
}

/** Relays share the agent’s transport identity. Never attribute an ordinary reply to the app.
 * Older relays only carried the task id. An empty label asks the view for its localized fallback. */
export function codingUpdateLabel(
  message: Pick<Message, "author" | "local" | "meta">,
  fallbackProvider?: CodingTask["provider"] | null,
): string | null {
  const update = message.meta?.codingUpdate as { id?: unknown; provider?: unknown; statusOnly?: unknown } | undefined;
  if (
    message.local ||
    message.author.type !== "agent" ||
    message.meta?.readOutside !== true ||
    typeof update?.id !== "string" ||
    !update.id
  )
    return null;
  if (update.statusOnly === true) return "";
  const provider = isCodingApp(update.provider) ? update.provider : fallbackProvider;
  return isCodingApp(provider) ? codingAppLabel(provider) : "";
}

export const codingStateKeys = {
  starting: "issues.work.starting",
  working: "agentPage.activity.running",
  waiting: "coding.waiting",
  completed: "agentPage.activity.done",
  failed: "agentPage.activity.failed",
  stopped: "agentPage.activity.canceled",
  disconnected: "coding.disconnected",
} as const;

type CodingProgress = Pick<CodingTask, "state"> &
  Partial<Pick<CodingTask, "text" | "canControl" | "waitingFor" | "prState" | "ci">>;

/** A question, a confirmed approval and a native prompt are three different waits.
 * Older task details only supplied text for answerable questions. Lists carry no text. */
export function codingIndicator(task: CodingProgress, readOnly = false) {
  const { state, prState, ci } = task;
  const control = task.canControl && !readOnly;
  if (state === "waiting") {
    const kind = task.waitingFor ?? (task.text === undefined || task.text?.trim() ? "answer" : "app");
    const key =
      kind === "approval"
        ? "work.line.waitingApproval"
        : kind === "app"
          ? control
            ? "coding.reviewInApp"
            : "coding.inApp"
          : control
            ? "threads.status.needsYou"
            : "coding.waiting";
    return { kind, key, tone: "attention" } as const;
  }
  // A previous pull request can stay attached during a follow-up turn.
  if (state === "completed") {
    if (prState === "merged") return { kind: "prMerged", key: "coding.pr.merged", tone: "success" } as const;
    if (prState === "closed") return { kind: "prClosed", key: "coding.pr.closed", tone: "muted" } as const;
    if (ci === "failed") return { kind: "ciFailed", key: "coding.ci.failed", tone: "danger" } as const;
    if (ci === "pending") return { kind: "ciPending", key: "coding.ci.pending", tone: "active" } as const;
    if (prState === "open") return { kind: "prOpen", key: "coding.pr.open", tone: "success" } as const;
    return { kind: state, key: codingStateKeys[state], tone: "success" } as const;
  }
  const tone = state === "failed" || state === "disconnected" ? "danger" : state === "stopped" ? "muted" : "active";
  return { kind: state, key: codingStateKeys[state], tone } as const;
}

export interface OpenConversationThread {
  id: string;
  thread: ThreadInfo | undefined;
  task: ConversationCodingTask | undefined;
}

/** One entry per conversation, even when several tasks share it. A task finishing
 * does not close a thread. The channel list may only contain the first page. */
export function openConversationThreads(
  threads: readonly ThreadInfo[],
  tasks: readonly ConversationCodingTask[],
  channelId: string,
) {
  const rows = new Map<string, OpenConversationThread>();
  const hidden = new Set<string>();
  for (const thread of threads) {
    if (thread.channelId !== channelId || thread.state !== "open") hidden.add(thread.id);
    else rows.set(thread.id, { id: thread.id, thread, task: undefined });
  }
  for (const task of tasks) {
    const id = task.threadId;
    if (!id || hidden.has(id) || (task.threadState && task.threadState !== "open")) continue;
    const row = rows.get(id);
    if (!row && (task.threadState !== "open" || !task.title?.trim())) continue;
    if (row?.task && codingPriority(row.task) <= codingPriority(task)) continue;
    rows.set(id, { id, thread: row?.thread, task });
  }
  const rank = (row: OpenConversationThread) =>
    row.thread?.needsYou ? 0 : Math.min(codingPriority(row.task), row.thread?.working ? 1 : 2);
  const time = (row: OpenConversationThread) => row.thread?.lastActivityAt ?? row.task?.updatedAt ?? "";
  return [...rows.values()].sort((a, b) => rank(a) - rank(b) || time(b).localeCompare(time(a)));
}

function codingPriority(task?: ConversationCodingTask) {
  if (!task?.state) return 2;
  const { kind, tone } = codingIndicator({ ...task, state: task.state });
  if (tone === "attention" || kind === "disconnected" || kind === "ciFailed") return 0;
  return tone === "active" ? 1 : 2;
}

export type CodingRoot = { id: string; threadId: string; agentId: string; requestId: string | null };

/** Only a dedicated thread gets a session subtitle. Existing discussions keep their own title and options. */
export function codingRoot(
  messages: readonly Pick<Message, "id" | "author" | "threadId" | "meta" | "local" | "channelId">[],
  channelId: string,
  threadId: string,
): CodingRoot | null {
  let root: CodingRoot | null = null;
  for (const m of messages) {
    if (
      m.channelId !== channelId ||
      (m.threadId ?? m.id) !== threadId ||
      m.author.type !== "agent" ||
      !m.author.id ||
      m.local
    )
      continue;
    const id = codingTaskId(m.meta);
    if (!id) continue;
    if (m.threadId) return null;
    const requestId = (m.meta?.codingTask as { requestId?: unknown } | undefined)?.requestId;
    root = { id, agentId: m.author.id, threadId, requestId: typeof requestId === "string" ? requestId : null };
  }
  return root;
}

/** Show the person's own words if already available in this chat. A brief passed to an app can be private. */
export function codingRequest(
  request: Message | undefined,
  channelId: string,
  requestId: string | null,
): Message | null {
  if (
    !request ||
    request.id !== requestId ||
    request.channelId !== channelId ||
    request.threadId ||
    request.local ||
    request.author.type !== "person" ||
    !request.author.id ||
    !request.body.trim()
  )
    return null;
  const { id, body, createdAt, author, mentionedAgentIds } = request;
  return { id, body, createdAt, author, mentionedAgentIds, channelId, threadId: null, agentRunId: null };
}

/** A shared status is informative. Only a person with control should be asked to act. */
export function codingStatus(
  t: TFunction,
  task: CodingProgress & Pick<CodingTask, "provider" | "app">,
  readOnly: boolean,
  agent?: string,
) {
  const app = sessionApp(task).name;
  const { state } = task;
  if (state === "working" && agent) return t("coding.workingIn", { agent, app });
  const indicator = codingIndicator(task, readOnly);
  if (indicator.kind === "app" && task.canControl && !readOnly) return t("coding.needsApp", { app });
  const status = t(indicator.key);
  return [agent ? t("coding.via", { agent, app }) : app, status].join(" · ");
}

/** Session URLs are supplied by the external app. Never hand an arbitrary scheme to the browser or OS. */
export function codingLink(value: string | null, provider?: CodingTask["provider"]): string | null {
  if (!value) return null;
  if (provider === "t3" && value.startsWith("t3-thread://v2/") && value.length <= 2048) {
    const segments = value.slice("t3-thread://v2/".length).split("/");
    if (segments.length === 2 && segments.every((s) => s !== "." && s !== ".." && /^(?:[\w.:-]|%3A)+$/.test(s))) {
      // t3-thread is an internal Markdown link. The hosted thread link lets the reader choose their T3 app.
      const path = segments.map((s) => encodeURIComponent(s.replaceAll("%3A", ":")).replaceAll(".", "%2E"));
      return `https://app.t3.codes/threads/${path.join("/")}`;
    }
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function codingTaskView(task: CodingTask, readOnly = false) {
  const { state } = task;
  const canControl = task.canControl && !readOnly;
  const running = state === "working" || state === "waiting" || state === "disconnected";
  return {
    app: sessionApp(task).name,
    stateKey: codingStateKeys[state],
    canSend:
      canControl &&
      state !== "starting" &&
      state !== "disconnected" &&
      (state !== "waiting" || (codingIndicator(task).kind === "answer" && !!task.text?.trim())),
    canStop: !readOnly && (task.canStop ?? task.canControl) && running,
    refresh: canControl && state !== "starting",
    url: codingLink(task.url, task.provider),
    prUrl: codingLink(task.prUrl),
    interval: running || state === "starting" ? 5000 : task.prState === "open" || task.ci === "pending" ? 30000 : false,
  } as const;
}

function lostAccess(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

// A task can start inside a thread or long before the current page of conversation history.
export function useConversationCoding(orgId: string, channelId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: keys.conversationCoding(orgId, channelId),
    queryFn: () => api.code.conversationTasks(orgId, channelId),
    enabled,
    retry: false,
    meta: { quiet: true },
    // A resumed turn may have no new message. Reconcile the whole visible list
    // with one read, even when its cards are outside the loaded chat history.
    refetchInterval: (q) => {
      if (!q.state.data?.length || lostAccess(q.state.error)) return false;
      return q.state.data.some((task) => codingPriority(task) < 2) ? 15_000 : 60_000;
    },
  });
}

export function useCodingTask(orgId: string, id: string) {
  const api = useApi();
  const qc = useQueryClient();
  const queryKey = keys.codingTask(orgId, id);
  const task = useQuery({
    queryKey,
    queryFn: () => api.code.task(orgId, id),
    refetchInterval: (q) =>
      q.state.data && !lostAccess(q.state.error) ? codingTaskView(q.state.data).interval : false,
    meta: { quiet: true },
  });
  const act = useMutation({
    mutationKey: queryKey,
    mutationFn: (input: CodingAction) => api.code.act(orgId, id, input),
    meta: { silent: true },
    onSuccess: async (updated, input) => {
      await qc.cancelQueries({ queryKey });
      qc.setQueryData(queryKey, updated);
      void qc.invalidateQueries({ queryKey: keys.codingActivity(orgId, id) });
      if (input.action === "send" && updated.threadId) {
        // Reconcile a reply sent while the socket was reconnecting, including a follow-up to an old task.
        void qc.invalidateQueries({
          queryKey: ["org", orgId, "channel"],
          predicate: ({ queryKey: key }) => key[4] === "thread" && key[5] === updated.threadId,
        });
      }
    },
  });
  // A failed background read can leave old data in the cache after permission is revoked.
  return { task, act, data: lostAccess(task.error) ? undefined : task.data };
}

const settingsKey = (orgId: string, agentId: string) => ["org", orgId, "agent-coding", agentId];
export function useAgentCoding(orgId: string, agentId: string) {
  const api = useApi();
  return useQuery({
    queryKey: settingsKey(orgId, agentId),
    queryFn: () => api.code.agentCoding(orgId, agentId),
  });
}

/** A connection can advertise more than one app. Older servers only listed T3 connections. */
export function codingTargets(current: AgentCoding, provider: CodingProvider | null) {
  if (!isCodingApp(provider)) return [];
  // Re-pairing a computer creates a new target, even when its display name stays the same.
  if (isPairedCodingApp(provider)) return current.pairings?.filter((p) => p.provider === provider) ?? [];
  if (isDirectCodingApp(provider)) return current.computers;
  return current.connections.filter((c) => c.providers?.includes(provider) ?? provider === "t3");
}

/** Only an account or pairing advertises a specific app. A compatible computer may lack the CLI. */
export function readyCodingApps(current: AgentCoding) {
  return codingAppIds.filter((id) => !isDirectCodingApp(id) && codingTargets(current, id).length > 0);
}

/** Pick a target for a new preference. Only direct apps can use the agent's home computer. */
export function defaultCodingConnection(current: AgentCoding, provider: CodingProvider | null) {
  if (!isCodingApp(provider)) return null;
  const choices = codingTargets(current, provider);
  if (isDirectCodingApp(provider)) return choices.find((c) => c.id === current.defaultComputerId)?.id ?? null;
  return choices.length === 1 ? (choices[0]?.id ?? null) : null;
}

/** Read external projects only while editing, keyed by the exact connection. A new destination clears the old project. */
export function useCodingEditor(orgId: string, agentId: string, current: AgentCoding, initial?: CodingTarget) {
  const api = useApi();
  const qc = useQueryClient();
  const [draft, set] = useState<CodingTarget>(
    () =>
      initial ?? {
        provider: current.provider,
        connectionId: current.connectionId,
        projectId: current.projectId,
      },
  );
  const { provider, connectionId, projectId } = draft;
  const app = isCodingApp(provider) ? codingApps[provider] : null;
  const computer = app?.target === "computer";
  const apps = codingAppIds.map((value) => ({
    value,
    label: codingApps[value].label,
    disabled: codingApps[value].target === "computer" && codingTargets(current, value).length === 0,
  }));
  const targets = codingTargets(current, provider);
  const connected = !!provider && targets.some((c) => c.id === connectionId);
  const projects = useQuery({
    queryKey: [...settingsKey(orgId, agentId), provider, connectionId],
    queryFn: () => api.code.projects(orgId, agentId, { provider: provider as CodingProvider, connectionId }),
    enabled: !!provider && connected,
    retry: false,
    staleTime: 30_000,
  });
  const save = useMutation({
    mutationFn: () => api.code.setAgentCoding(orgId, agentId, draft),
    meta: { silent: true },
    onSuccess: (updated) => {
      qc.setQueryData(settingsKey(orgId, agentId), updated);
    },
  });
  const changed =
    current.provider !== provider || current.connectionId !== connectionId || current.projectId !== projectId;
  const options = projects.data?.map((p) => ({ value: p.id, label: p.name })) ?? [];
  const validProject = connected && (projectId ? options.some((p) => p.value === projectId) : options.length > 0);
  return {
    provider,
    connectionId,
    projectId,
    connected,
    targets,
    apps,
    app,
    targetLabel: computer ? "computer.target.label" : "devices.facts.connection",
    targetHint: connectionId
      ? "coding.disconnected"
      : computer
        ? "agentComputer.choose"
        : "wiki.gitSync.chooseConnection",
    projects,
    options,
    save,
    changed,
    validProject,
    canSave: changed && (!provider || (connected && projects.isSuccess && !projects.isFetching && validProject)),
    selectProvider: (id: string) => {
      if (id && !isCodingApp(id)) return;
      const value = isCodingApp(id) ? id : null;
      if (value === provider || apps.some((item) => item.value === value && item.disabled)) return;
      set({
        provider: value,
        connectionId: defaultCodingConnection(current, value),
        projectId: null,
      });
    },
    selectConnection: (id: string) => {
      if (id !== connectionId) set({ provider, connectionId: id, projectId: null });
    },
    selectProject: (id: string) => set({ provider, connectionId, projectId: id || null }),
  } as const;
}
