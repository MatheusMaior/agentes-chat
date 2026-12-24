import { findPullRequestUrl, redactCommon } from "@agenteschat/adapters";
import { z } from "zod";
import { projectPath, repositoryKey } from "./projects";
import {
  CodingLaunchRejected,
  type CodingMcpCall,
  type CodingProject,
  type CodingProvider,
  type CodingSession,
  codingBranch,
  type McpCodingAdapter,
} from "./provider";
import { t3ProjectImport } from "./t3-project-import";

export const t3Adapter = {
  target: "mcp",
  actions: {
    projects: "t3_project_list",
    start: "t3_thread_launch",
    read: "t3_thread_read",
    send: "t3_thread_send",
    stop: "t3_thread_interrupt",
  },
  question: { name: "t3_pending_request", isReply: (args) => args.action === "respond" },
  projectImport: t3ProjectImport,
  create: t3Provider,
} satisfies McpCodingAdapter;

// The outside-agent MCP contract. A caller outside T3 has no parent thread, so it
// launches a top-level thread and addresses it explicitly on every subsequent call.
const id = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\p{Cc}]+$/u);
const link = z.string().nullish();
const identity = z.object({
  canonicalKey: z.string().nullish(),
  locator: z.object({ remoteName: z.string().nullish(), remoteUrl: z.string().nullish() }).nullish(),
  webUrl: z.string().nullish(),
  origin: z.object({ canonicalKey: z.string().nullish(), remoteUrl: z.string().nullish() }).nullish(),
});
const page = z.object({
  projects: z.array(
    z.object({
      id,
      title: z.string(),
      workspaceRoot: z.string().nullish(),
      repositoryIdentity: identity.nullish(),
      deletedAt: z.string().nullish(),
      archivedAt: z.string().nullish(),
    }),
  ),
  nextCursor: z.number().int().nonnegative().nullish(),
});

// A fork can share T3's primary identity with upstream. Match the checkout's origin when known.
function projectRepository(repo: z.infer<typeof identity> | null | undefined) {
  if (!repo) return;
  if (repo.locator?.remoteName === "origin") {
    const origin = repositoryKey(repo.locator.remoteUrl);
    if (origin) return origin;
  }
  if (repo.origin) return repositoryKey(repo.origin.canonicalKey) ?? repositoryKey(repo.origin.remoteUrl);
  if (repo.locator?.remoteName && repo.locator.remoteName !== "origin") return;
  return repositoryKey(repo.canonicalKey) ?? repositoryKey(repo.locator?.remoteUrl) ?? repositoryKey(repo.webUrl);
}

// A fork's primary locator may describe upstream. Start from the checkout's own origin when present.
function projectRemote(repo: z.infer<typeof identity> | null | undefined, repository: string | undefined) {
  if (repo?.origin || repository) return "origin";
  const name = repo?.locator?.remoteName;
  if (name && /^[\w.-]+$/.test(name) && codingBranch(name) === name) return name;
}

const turn = z.object({ threadId: id, runId: id.nullish(), link });
const pr = z.object({ url: z.string() });
const detail = z.object({
  thread: z.object({
    threadId: id,
    link,
    status: z.enum([
      "idle",
      "preparing",
      "queued",
      "starting",
      "running",
      "waiting",
      "completed",
      "failed",
      "cancelled",
      "interrupted",
      "rolled_back",
    ]),
    branch: z.string().nullish(),
    latestRunId: id.nullish(),
    activeRunId: id.nullish(),
    pendingRequestCount: z.number().int().nonnegative().optional(),
    pendingQuestionRequestIds: z.array(id).optional(),
    blockedOnThreadWait: z.boolean().optional(),
    pendingBackgroundTasks: z.array(z.unknown()).optional(),
    linkedPullRequest: pr.nullish(),
    pullRequests: z.array(pr).nullish(),
  }),
  items: z.array(
    z.object({
      position: z.number(),
      type: z.string(),
      runId: id.nullish(),
      sourceThreadId: id.optional(),
      visibility: z.string().optional(),
      subagentId: id.nullish(),
      text: z.string().nullish(),
    }),
  ),
});
const question = z.object({
  id,
  question: z.string().min(1),
  options: z.array(z.object({ label: z.string(), value: z.string().optional() })).default([]),
  allowCustomAnswer: z.boolean().optional(),
  multiSelect: z.boolean().optional(),
});
const pending = z.object({ requestId: id, questions: z.array(question) });
const interrupted = z.object({
  threadId: id,
  status: z.enum([
    "interrupt_requested",
    "no_active_run",
    "completed",
    "failed",
    "cancelled",
    "interrupted",
    "rolled_back",
  ]),
});

function https(value?: string): string | undefined {
  if (!value || value.length > 2048 || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol === "https:" && !url.username && !url.password) return url.href;
}

/** Outside clients receive a hosted URL. Local ones may see a Markdown link or autolink. */
function threadUrl(link?: string | null): string | undefined {
  if (!link) return;
  const url = link.match(/\]\(([^()\s]+)\)$/)?.[1] ?? link;
  const target = url.replace(/^<([^<>]+)>$/, "$1");
  if (target.length <= 2048 && /^t3-thread:\/\/v2\/(?:[\w.:-]|%3A)+\/(?:[\w.:-]|%3A)+$/.test(target)) return target;
  return https(target);
}

function stateOf(thread: z.infer<typeof detail>["thread"]): CodingSession["state"] {
  if (thread.pendingRequestCount || thread.pendingQuestionRequestIds?.length) return "waiting";
  switch (thread.status) {
    case "waiting":
      // The provider may be waiting on another agent, with nobody to answer.
      return thread.blockedOnThreadWait || thread.pendingBackgroundTasks?.length ? "working" : "waiting";
    case "completed":
    case "idle":
      return "completed";
    case "failed":
      return "failed";
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return "stopped";
    default:
      return "working";
  }
}

/** One reply can answer one question. Leave approvals and multi-field forms in T3. */
function singleQuestion(response: z.infer<typeof pending>, requestId: string) {
  const [first] = response.questions;
  if (response.requestId !== requestId || response.questions.length !== 1 || !first || first.multiSelect) return;
  if (!first.question.trim() || (first.allowCustomAnswer === false && !first.options.length)) return;
  return first;
}

// MCP can reject the parameters at the protocol layer or as a tool result. Only
// translate known validation failures. A transport error leaves the outcome unknown.
const invalidRequest = z.object({
  code: z.union([z.literal(-32602), z.literal("invalid_request")]),
  message: z.string(),
});
function checkLaunchRejection(error: unknown, text: string) {
  const invalid = invalidRequest.safeParse(error).data;
  // Outside callers have no parent model. Only T3 knows the effective project and environment defaults.
  if (invalid?.message.startsWith("Pass modelSelection: the project has no default model."))
    throw new CodingLaunchRejected("missingModel");
  if (invalid || text.includes("Invalid parameters for tool 't3_thread_launch'"))
    throw new CodingLaunchRejected(/\bbase ?ref\b/i.test(invalid?.message ?? text) ? "worktree" : "parameters");
}

export function t3Provider(callTool: CodingMcpCall): CodingProvider {
  async function call<T>(name: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
    const result = await callTool(name, args).catch((error: unknown) => {
      if (name === t3Adapter.actions.start) checkLaunchRejection(error, error instanceof Error ? error.message : "");
      throw error;
    });
    // T3 can send a JSON failure in a text block without structuredContent.
    let data = result.structuredContent;
    if (data === undefined) {
      try {
        data = JSON.parse(result.content);
      } catch {
        // Plain-text errors are handled below. A missing success payload fails schema validation.
      }
    }
    // A refusal or a malformed result may echo credentials or a private prompt.
    if (result.isError) {
      if (name === t3Adapter.actions.start) checkLaunchRejection(data, result.content);
      throw new Error(`T3 Code refused ${name}`);
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new Error(`Invalid T3 Code response to ${name}`);
    return parsed.data;
  }

  async function readQuestion(threadId: string, requestId: string) {
    const response = await call(t3Adapter.question.name, { action: "read", threadId, requestId }, pending);
    return singleQuestion(response, requestId);
  }

  async function waiting(threadId: string, ids?: string[]): Promise<Pick<CodingSession, "cursor" | "text">> {
    // Older servers expose pendingRequestCount without pendingQuestionRequestIds.
    const requests =
      ids ??
      (await call(t3Adapter.question.name, { action: "list", threadId }, z.object({ requestIds: z.array(id) })))
        .requestIds;
    const [requestId] = requests;
    if (!requestId || requests.length !== 1) return {};
    const q = await readQuestion(threadId, requestId);
    if (!q) return {};
    return {
      // Keep the exact question that was shown. A stale reply must not answer a new question.
      cursor: JSON.stringify([requestId, q.id]),
      text: [q.question, ...q.options.map((option) => `• ${option.label}`)].join("\n"),
    };
  }

  async function read(session: CodingSession): Promise<CodingSession> {
    const threadId = session.id;
    const { thread, items } = await call(
      t3Adapter.actions.read,
      {
        threadId,
        view: "messages",
        limit: 8,
        maxCharsPerItem: 8000,
        runLimit: 1,
      },
      detail,
    );
    if (thread.threadId !== threadId) throw new Error("Unexpected T3 Code thread");
    const state = stateOf(thread);
    const result = {
      id: threadId,
      branch: codingBranch(thread.branch),
      url: threadUrl(thread.link) ?? session.url,
      prUrl: https(thread.linkedPullRequest?.url) ?? https(thread.pullRequests?.[0]?.url) ?? session.prUrl,
      state,
    };
    if (state === "waiting") {
      // Some connections do not grant access to the separate question tool.
      // The session still opens in T3 and remains observable with thread_read.
      return { ...result, ...(await waiting(threadId, thread.pendingQuestionRequestIds).catch(() => ({}))) };
    }
    const cursor =
      thread.activeRunId ?? thread.latestRunId ?? (session.state !== "waiting" ? session.cursor : undefined);
    const last = items
      .filter(
        (item) =>
          item.type === "assistant_message" &&
          item.text &&
          !item.subagentId &&
          (!cursor || item.runId === cursor) &&
          (!item.sourceThreadId || item.sourceThreadId === threadId) &&
          (!item.visibility || item.visibility === "local"),
      )
      .sort((a, b) => b.position - a.position)[0];
    const text = last?.text?.trim() || undefined;
    return { ...result, cursor, text, prUrl: result.prUrl ?? findPullRequestUrl(text) ?? undefined };
  }

  return {
    async projects() {
      const projects = new Map<string, CodingProject>();
      let cursor = 0;
      // A partial list can make an ambiguous project look unique. Only return a complete scan.
      for (let i = 0; i < 20; i++) {
        const result = await call(t3Adapter.actions.projects, { cursor, limit: 100 }, page);
        for (const project of result.projects) {
          if (project.deletedAt || project.archivedAt) {
            projects.delete(project.id);
            continue;
          }
          // The id travels to the agent and can be persisted. Reject unsafe ids instead of omitting a candidate.
          if (!/^[\p{L}\p{N}_.:-]+$/u.test(project.id) || redactCommon(project.id) !== project.id)
            throw new Error("Invalid T3 Code project identifier");
          const repository = projectRepository(project.repositoryIdentity);
          const remoteName = projectRemote(project.repositoryIdentity, repository);
          const path = projectPath(project.workspaceRoot);
          projects.set(project.id, {
            id: project.id,
            name: project.title.trim() || project.id,
            ...(repository && { repository }),
            ...(remoteName && { remoteName }),
            ...(path && { path }),
          });
        }
        if (result.nextCursor == null) return [...projects.values()];
        if (result.nextCursor <= cursor) break;
        cursor = result.nextCursor;
      }
      throw new Error("Incomplete T3 Code project list");
    },
    async start({ projectId, project, title, prompt, requestId, modelSelection }) {
      const remote = project?.remoteName;
      const opened = await call(
        t3Adapter.actions.start,
        {
          projectId,
          title,
          message: prompt,
          clientRequestId: requestId,
          runtimeMode: "approval-required",
          ...(modelSelection && { modelSelection }),
          // T3 requires baseRef but project_list doesn't name a default branch. Git's remote
          // HEAD follows that default even when the project checkout is on a feature branch.
          workspaceStrategy: {
            type: "worktree",
            baseRef: remote ? `${remote}/HEAD` : "HEAD",
            startFromOrigin: !!remote,
          },
        },
        turn.extend({ projectId: id }),
      );
      if (opened.projectId !== projectId) throw new Error("Unexpected T3 Code project");
      // Persist the handle first. Even a turn that finished during launch needs a read for its answer.
      return { id: opened.threadId, url: threadUrl(opened.link), cursor: opened.runId ?? undefined, state: "working" };
    },
    read,
    async send(session, prompt, requestId) {
      const threadId = session.id;
      if (session.state === "waiting") {
        if (!session.cursor) throw new Error("This request needs an answer in T3 Code");
        const [asked, questionId] = z.tuple([id, id]).parse(JSON.parse(session.cursor));
        const q = await readQuestion(threadId, asked);
        if (q?.id !== questionId) throw new Error("The T3 Code question changed");
        const matches = q.options.filter((o) => o.label === prompt.trim() || o.value === prompt);
        const choice = matches.length === 1 ? matches[0] : undefined;
        if (!choice && q.allowCustomAnswer === false) throw new Error("Choose one of the T3 Code options");
        await call(
          t3Adapter.question.name,
          {
            action: "respond",
            threadId,
            requestId: asked,
            answers: { [questionId]: choice?.value ?? choice?.label ?? prompt },
          },
          z.object({ sequence: z.number() }),
        );
        return { ...session, state: "working", cursor: undefined, text: undefined };
      }
      const sent = await call(
        t3Adapter.actions.send,
        { threadId, message: prompt, mode: "auto", clientRequestId: requestId },
        turn,
      );
      if (sent.threadId !== threadId) throw new Error("Unexpected T3 Code thread");
      return {
        ...session,
        url: threadUrl(sent.link) ?? session.url,
        cursor: sent.runId ?? undefined,
        state: "working",
        text: undefined,
      };
    },
    async stop(session) {
      const stopped = await call(t3Adapter.actions.stop, { threadId: session.id, stop: true }, interrupted);
      if (stopped.threadId !== session.id) throw new Error("Unexpected T3 Code thread");
      // An interrupt may race a final answer. Neither no_active_run nor interrupt_requested confirms cancellation.
      return read(session);
    },
  };
}
