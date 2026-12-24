import {
  type AgentCoding,
  type CodeChangeStatus,
  type CodeSession,
  type CodingProvider,
  type CodingTarget,
  type CodingTask,
  codingAppLabel,
  codingApps,
  codingIndicator,
  codingTargets,
  defaultCodingConnection,
  isCodingApp,
  isLocalPlace,
  type OpenConversationThread,
  readyCodingApps,
} from "@agenteschat/client";
import { formatInt } from "@agenteschat/client/lib/format";
import { threadMessageCount, threadTitle } from "@agenteschat/client/lib/threads";
import type { TFunction } from "i18next";
import type { IconName } from "@/ui";
import type { AppColors } from "@/ui/palette";
import { chatHref } from "../links/logic";

export { type CodingRoot, codingRequest, codingRoot, codingStatus } from "@agenteschat/client";

/** An app name from a link must never put a trusted logo on an address from that link. */
export function codingAddress(app: unknown, initialUrl: string, team: boolean) {
  if (!team || initialUrl || !isCodingApp(app)) return null;
  const info = codingApps[app];
  return info.target === "mcp" ? { ...info, id: app } : null;
}

/** In automatic mode suggest an app only if a single app is advertised. A computer alone doesn't imply an installed CLI. */
export function codingExampleApp(settings: AgentCoding, provider: CodingProvider | null) {
  if (provider) return codingTargets(settings, provider).length ? provider : null;
  const apps = readyCodingApps(settings);
  return apps.length === 1 ? apps[0] : null;
}

/** Return from the connection screen with the draft intact. Never carry a project to a different connection. */
export function codingResume(settings: AgentCoding, draft: CodingTarget): CodingTarget {
  const targets = codingTargets(settings, draft.provider);
  if (targets.some((target) => target.id === draft.connectionId)) return draft;
  const connectionId = draft.connectionId ? null : defaultCodingConnection(settings, draft.provider);
  return { provider: draft.provider, connectionId, projectId: null };
}

const STATUS_ICONS = {
  starting: "clock",
  working: "code",
  answer: "comment",
  approval: "shield",
  app: "out",
  completed: "checkc",
  failed: "x",
  stopped: "stop",
  disconnected: "plug",
  prOpen: "gitPull",
  prMerged: "checks",
  prClosed: "gitPull",
  ciPending: "clock",
  ciFailed: "x",
} as const satisfies Record<ReturnType<typeof codingIndicator>["kind"], IconName>;

const STATUS_COLOR = {
  active: "info",
  attention: "amberInk",
  danger: "danger",
  muted: "muted",
  success: "ok",
} as const satisfies Record<ReturnType<typeof codingIndicator>["tone"], keyof AppColors>;

/** The legacy task details disclosure retains its status icon. */
function codingSignal(task: Parameters<typeof codingIndicator>[0], readOnly: boolean) {
  const status = codingIndicator(task, readOnly);
  return { ...status, icon: STATUS_ICONS[status.kind], color: STATUS_COLOR[status.tone] };
}

/** A conversation list is informational. Only the full task establishes who can answer. */
export function openThreadLine(t: TFunction, { thread, task }: OpenConversationThread) {
  const label =
    thread?.title?.trim() || task?.title?.trim() || (thread && threadTitle(thread)) || t("mobile.chat.thread");
  if (task?.provider && task.state) {
    const signal = codingIndicator({ ...task, state: task.state }, true);
    return {
      label,
      sub: [codingAppLabel(task.provider), t(signal.key)].join(" · "),
      attention: signal.tone === "attention",
      provider: task.provider,
    };
  }
  const sub = thread?.needsYou
    ? t("threads.status.needsYou")
    : thread?.working
      ? t("threads.status.working")
      : thread?.wait
        ? t(`threads.status.${thread.wait}`)
        : thread
          ? t("threads.messages", { count: threadMessageCount(thread) })
          : t("threads.status.open");
  return { label, sub, attention: !!thread?.needsYou, provider: null };
}

/** Answer and open lead to the same thread. In an existing discussion the message only opens its own details. */
export function codingEntry(
  task: Parameters<typeof codingIndicator>[0] | undefined,
  opensThread: boolean,
  readOnly: boolean,
  replyCount?: number,
) {
  const signal = task ? codingSignal(task, readOnly) : null;
  const canAnswer = signal?.kind === "answer" && task?.text?.trim() && task.canControl && !readOnly;
  return {
    action: !opensThread ? "coding.details" : canAnswer ? "question.answer" : "coding.openThread",
    signal,
    replies: opensThread && replyCount && replyCount > 0 ? replyCount : undefined,
  } as const;
}

/** A connected task keeps the provider's full branch. Missing counts and a measured zero are distinct. */
export function codingContext(
  task: Pick<CodingTask, "branch" | "changes" | "provider" | "targetLabel">,
  locale: string,
) {
  const name = task.targetLabel?.trim();
  const machine = codingApps[task.provider]?.target === "computer";
  return {
    target: name
      ? ({
          name,
          label: machine ? "coding.computer" : "devices.facts.connection",
          icon: machine ? "laptop" : "cloud",
        } as const)
      : null,
    branch: task.branch?.trim() || null,
    changes: task.changes
      ? {
          added: `+${formatInt(locale, task.changes.additions)}`,
          removed: `−${formatInt(locale, task.changes.deletions)}`,
        }
      : null,
  };
}

/*
 * Code sessions on the phone (ADR 0215): the web's Code page as pushed screens. The list, a new session, its
 * conversation (the chat's own thread screen, its root standing for the session), and the session's Git and Files.
 */

/** The phone's Code list, a new session, and where it works. */
export const CODING_HREF = "/coding";
export const CODING_NEW_HREF = "/coding/new";
export const CODING_WHERE_HREF = "/coding/where";

/** A session's conversation: its thread in its channel. */
export const sessionChatHref = (s: Pick<CodeSession, "channelId" | "rootId">) => chatHref(s.channelId, s.rootId);
/** A session's Git and Files. */
export const sessionCodeHref = (sessionId: string) => `/coding/${sessionId}`;
export const sessionPeopleHref = (sessionId: string) => `/coding/${sessionId}/people`;
/** A session's terminal: a shell in its worktree. */
export const sessionTerminalHref = (sessionId: string) => `/coding/${sessionId}/terminal`;
export const sessionFolderHref = (sessionId: string, dir: string) =>
  `/coding/${sessionId}/files?dir=${encodeURIComponent(dir)}`;
export const sessionFileHref = (sessionId: string, path: string) =>
  `/coding/${sessionId}/file?path=${encodeURIComponent(path)}`;
/** A diff: the whole branch since its base, one change not committed, or one commit. */
export type DiffOpen = { scope: "base" } | { scope: "uncommitted"; path: string } | { scope: "commit"; sha: string };
export const sessionDiffHref = (sessionId: string, d: DiffOpen) =>
  `/coding/${sessionId}/diff?scope=${d.scope}${"path" in d ? `&path=${encodeURIComponent(d.path)}` : ""}${"sha" in d ? `&sha=${d.sha}` : ""}`;

/**
 * A session's branch as the conversation's pill says it: without the `agentes/<handle>/` its agent's branches start
 * with (the pill already is that agent's session), so what is left is the change's own name.
 */
export const shortBranch = (branch: string) => branch.replace(/^agentes\/[^/]+\//, "");

/**
 * The branch a session's bars say (`shortBranch`), once its worktree stands: one that is being prepared or failed has
 * no branch to show yet.
 */
export const sessionBranch = (s: Pick<CodeSession, "branch" | "worktree">) =>
  s.branch && s.worktree.state === "ready" ? shortBranch(s.branch) : null;

/** A project only on the agent's computer: a name with no owner. */
export const isLocalRepo = (repo: string) => repo !== "" && isLocalPlace(repo);

/** The sessions by project, as the web's list groups them: the project of the newest first, each newest first. */
export function sessionsByRepo(
  list: readonly CodeSession[],
): { repo: string; local: boolean; sessions: CodeSession[] }[] {
  const groups = new Map<string, CodeSession[]>();
  const newest = [...list].sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
  for (const s of newest) groups.set(s.repo, [...(groups.get(s.repo) ?? []), s]);
  return [...groups.entries()].map(([repo, sessions]) => ({
    repo,
    local: sessions[0]?.local ?? isLocalRepo(repo),
    sessions,
  }));
}

/** A session's state in words (`codeSessions.state.*`), and its tone in a row: waiting on you reads amber. */
export function sessionStateKey(s: Pick<CodeSession, "work" | "pr">): {
  key: string;
  pr: number | null;
  waiting: boolean;
} {
  if (s.work === "idle" && s.pr) return { key: "codeSessions.state.pr", pr: s.pr.number, waiting: false };
  return { key: `codeSessions.state.${s.work}`, pr: null, waiting: s.work === "waiting" };
}

/** "+52 −10", nothing until the change was read once or when nothing changed. */
export function statWords(s: Pick<CodeSession, "stat">): string | null {
  if (!s.stat.at || s.stat.added + s.stat.removed === 0) return null;
  return `+${s.stat.added} −${s.stat.removed}`;
}

/** The letter `git status` gives each kind of change ("U": new, not tracked yet). */
export const CHANGE_LETTER: Record<CodeChangeStatus, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
};

/** A path as a row shows it: the file's name, then its folder. */
export function splitPath(path: string) {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? { name: path, dir: "" } : { name: path.slice(cut + 1), dir: path.slice(0, cut) };
}

/**
 * One folder's entries from the worktree's paths: its folders (each once, with how many files they hold) then its
 * files, by name. `dir` "" is the worktree's top.
 */
export function folderEntries(
  paths: readonly string[],
  dir: string,
): { folders: { name: string; path: string; count: number }[]; files: string[] } {
  const prefix = dir ? `${dir}/` : "";
  const folders = new Map<string, number>();
  const here: string[] = [];
  for (const p of paths) {
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    const cut = rest.indexOf("/");
    if (cut < 0) here.push(p);
    else folders.set(rest.slice(0, cut), (folders.get(rest.slice(0, cut)) ?? 0) + 1);
  }
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
  return {
    folders: [...folders.entries()]
      .sort(([a], [b]) => byName(a, b))
      .map(([name, count]) => ({ name, path: `${prefix}${name}`, count })),
    files: here.sort(byName),
  };
}
