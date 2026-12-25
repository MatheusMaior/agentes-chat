import { codingApps, isPairedCodingApp } from "@agenteschat/providers/coding";
import { UUID } from "../authority";
import { customScope } from "../connectors/custom";
import { exposedToolName } from "../connectors/mcp";
import { sha256 } from "../crypto";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { personBehindCall } from "../requester";
import { RUN_CODE_TOOL } from "../sandbox";
import type { ToolDefinition, ToolSource } from "../tools/types";
import { untrustedBlock } from "../untrusted";
import { type CodingDeps, codingOptions } from "./access";
import { writeSessionTool } from "./bridge";
import { hasCodingSessions } from "./links";
import { codingRequestTexts } from "./project-request";
import { publicProject, requestedProject, resolveProject } from "./projects";
import { codingAdapters } from "./registry";
import { mentionedCodingSession } from "./sessions";
import { codingTasksHere, codingView, startCodingTask, taskFromChat } from "./tasks";

const text = (maxLength: number, description: string) => ({ type: "string", minLength: 1, maxLength, description });
const prompt = text(
  16_000,
  "The request and only the relevant context the coding app needs. No credentials or private conversation history.",
);
const task = text(36, "The coding task id in this conversation from coding_task_status.");
const project = text(
  4096,
  "Exact project title, owner/repo, Git URL or absolute folder as supplied by the person. Omit only if they did not specify one.",
);
const operations = {
  projects: {
    name: "coding_projects",
    description:
      "Find a project on this connection or computer. Pass the person's project reference unchanged. Only matched returns a selected projectId. For ambiguous or choose, ask_user with the distinct options. Missing and empty are different from unavailable.",
    properties: { project },
    required: [],
  },
  start: {
    name: "start_coding_task",
    description:
      "Start independent work in a new coding session. A request from the main chat gets a dedicated thread, and a request in an existing discussion stays there. In a coding thread, continue its existing task with send_coding_message. Pass the exact project reference and the matched id from coding_projects. Include the desired tests and whether a pull request was requested. Questions, results and PR updates arrive in the task thread automatically. When acknowledged is true, your message is already posted. End with an empty reply unless you have something else to say. Never poll or start the same request twice.",
    properties: {
      title: text(120, "Short task title in the person's language"),
      message: {
        type: "string",
        description:
          "One public first-person sentence in the person's language about what you will check (up to 200 characters). This opens the thread. Use plain text without links, mentions, private instructions, credentials or claims of success. The app name appears separately.",
      },
      prompt,
      project,
      project_id: text(512, "The matched projectId on this same destination. Never substitute another id."),
    },
    required: ["title", "prompt"],
  },
  read: {
    name: "coding_task_status",
    description:
      "Read a connected coding task or list recent ones in this conversation. Use to locate an existing task before answering a follow-up.",
    properties: { task_id: task },
    required: [],
  },
  send: {
    name: "send_coding_message",
    description:
      "Send the person's answer to a pending question or their requested change to the same coding session. Confirm the task with coding_task_status if needed. For a question to you, answer in chat without sending it to the coding app. If the target is ambiguous, ask the person first.",
    properties: { task_id: task, prompt },
    required: ["task_id", "prompt"],
  },
  stop: {
    name: "stop_coding_task",
    description: "Ask the connected coding app to stop this task's current turn. Only report a stop once confirmed.",
    properties: { task_id: task },
    required: ["task_id"],
  },
} as const;

/** Reads a session a person named. It asks its app as that person, so it takes no grant of the agent's. */
function readSessionTool(deps: CodingDeps): ToolDefinition {
  return {
    name: "read_coding_session",
    description:
      "Read a coding session someone named with # in this conversation: how it stands, what it said last, the files it changed and its pull request. The session belongs to the person who named it.",
    inputSchema: {
      type: "object",
      properties: { session_id: text(36, "The session id given under the message that names it.") },
      required: ["session_id"],
      additionalProperties: false,
    },
    scope: "",
    external: false,
    async execute(input, call) {
      const session = await mentionedCodingSession(deps, call.orgId, call.channelId, String(input.session_id ?? ""));
      return session
        ? { content: untrustedBlock("a coding app", JSON.stringify(session), 12_000) }
        : { content: "No coding session with this id was named in this conversation.", isError: true };
    },
  };
}

export function createCodingToolSource(deps: CodingDeps): ToolSource {
  return {
    name: "coding",
    async tools(ctx, run) {
      if (
        ctx.background ||
        ctx.codeSession ||
        ctx.confidential ||
        ctx.bridge?.taskId ||
        !UUID.test(ctx.triggerMessageId)
      )
        return [];
      const userId = run ? (await run.authority)?.personId : await personBehindCall(ctx);
      if (!userId) return [];
      const [options, mentioned] = await Promise.all([
        codingOptions(deps, ctx, userId),
        hasCodingSessions(deps.db, ctx.orgId, ctx.channelId),
      ]);
      const reader = mentioned ? [readSessionTool(deps), writeSessionTool(deps, ctx)] : [];
      const own = options.flatMap(({ dest, access, preferred, target }) => {
        const app = codingApps[dest.provider].label;
        const { mcp } = access;
        // The approved action includes the exact tool name. Bind it to its original
        // destination and default project even for a computer, which has no connector id.
        const tag = `__${dest.provider}_${sha256(JSON.stringify([dest.targetId, dest.projectId])).slice(0, 16)}`;
        const label = target && target !== app ? `${app} · ${target}` : app;
        const tools = (Object.keys(operations) as (keyof typeof operations)[]).map((op): ToolDefinition => {
          const { name, description, properties, required } = operations[op];
          const reads = op === "read" || op === "projects";
          const guidance = op === "projects" && codingAdapters[dest.provider].projectGuidance;
          return {
            name: name + tag,
            connectorLabel: app,
            description: `[${label}${preferred ? ", preferred for new work" : ""}] ${description}${guidance ? ` ${guidance}` : ""}`,
            inputSchema: { type: "object", properties, required, additionalProperties: false },
            ...(mcp
              ? {
                  connectionId: dest.targetId,
                  scope: customScope(dest.targetId, reads ? "read" : "write"),
                  toolPrefix: mcp.prefix,
                  rememberAs: mcp.adapter.actions[op],
                  connector: { key: mcp.key, via: "mcp", tool: mcp.adapter.actions[op] },
                  wraps: [
                    exposedToolName(mcp.prefix, mcp.adapter.actions[op]),
                    ...(op === "projects" && mcp.adapter.projectImport
                      ? mcp.adapter.projectImport.actions.map((action) => exposedToolName(mcp.prefix, action))
                      : []),
                    ...(op === "send" && mcp.adapter.question
                      ? [exposedToolName(mcp.prefix, mcp.adapter.question.name)]
                      : []),
                  ] as const,
                }
              : {
                  scope: RUN_CODE_TOOL.scope,
                  needs: RUN_CODE_TOOL,
                  ...(isPairedCodingApp(dest.provider) && {
                    connector: { key: dest.provider, via: "native" as const, tool: name },
                  }),
                }),
            external: true,
            // Listing projects can run a local command and requires the computer's approval policy.
            sensitive: op === "projects" ? !mcp && access.asks("start") : op !== "read" && access.asks(op),
            describe: (input) => ({
              title: `${label} · ${input.title ?? input.task_id ?? name}`,
              detail: String(input.prompt ?? ""),
            }),
            async execute(input, call) {
              const id = String(input.task_id ?? "");
              const prompt = String(input.prompt ?? "").trim();
              const title = String(input.title ?? "").trim();
              try {
                if (call.confidential) throw new ForbiddenError();
                if (op === "projects") {
                  const projects = await access.provider.projects().catch(() => null);
                  if (!projects)
                    return {
                      isError: true,
                      content: JSON.stringify({
                        status: "unavailable",
                        target: label,
                        message:
                          "Couldn't list projects. Check the connection and access. Do not import or start a task.",
                      }),
                    };
                  const ref =
                    (input.project as string | undefined) ?? requestedProject(await codingRequestTexts(call), projects);
                  const result = resolveProject(projects, { project: ref, defaultProjectId: dest.projectId });
                  return {
                    content: JSON.stringify({
                      status: result.status,
                      target: label,
                      defaultProjectId: dest.projectId,
                      projectId: result.status === "matched" ? result.project.id : undefined,
                      projects: (ref === undefined
                        ? projects
                        : result.status === "matched"
                          ? [result.project]
                          : result.candidates
                      ).map(publicProject),
                      ...(access.projectImport ? { canRegister: true, canClone: access.projectImport.canClone } : {}),
                    }),
                  };
                }
                if (op === "read" && !id)
                  return { content: JSON.stringify(await codingTasksHere(deps.db, call, dest)) };
                if ((op === "start" && !title) || ((op === "start" || op === "send") && !prompt))
                  throw new ValidationError("Describe the request first");
                const opened =
                  op === "start"
                    ? await startCodingTask(deps, call, dest, access, {
                        title,
                        prompt,
                        message: input.message as string | undefined,
                        projectId: input.project_id as string | undefined,
                        project: input.project as string | undefined,
                      })
                    : null;
                const row =
                  opened?.row ??
                  (await taskFromChat(
                    deps,
                    call,
                    dest,
                    id,
                    op === "send" ? { action: "send", prompt } : op === "stop" ? { action: "stop" } : undefined,
                  ));
                const posted = opened?.posted;
                const { canControl: _, ...view } = codingView(row, false);
                return {
                  content: JSON.stringify({ ...view, error: opened?.error, ...(posted ? { acknowledged: true } : {}) }),
                  ...(opened?.modelQuestion && { waitForAnswer: opened.modelQuestion }),
                  data: {
                    codingTaskId: row.id,
                    state: row.state,
                    ...(posted ? { mediaSent: { kind: "coding", messageId: posted.messageId }, saidNow: posted } : {}),
                  },
                  isError: row.state === "failed",
                };
              } catch (error) {
                return {
                  content:
                    error instanceof ValidationError ||
                    error instanceof NotFoundError ||
                    error instanceof ForbiddenError
                      ? error.message
                      : `${app} didn't confirm the request. Check coding_task_status before trying again.`,
                  isError: true,
                };
              }
            },
          };
        });
        if (access.projectImport && mcp?.adapter.projectImport)
          tools.push(
            mcp.adapter.projectImport.tool(
              access.projectImport,
              { prefix: mcp.prefix, key: mcp.key, targetId: dest.targetId, label, tag },
              access.provider,
            ),
          );
        return tools;
      });
      return [...reader, ...own];
    },
  };
}
