import { isSecretRead, redactCommon } from "@agenteschat/adapters";
import { z } from "zod";
import { customScope } from "../connectors/custom";
import { exposedToolName, type McpCallResult } from "../connectors/mcp";
import type { ToolContext, ToolDefinition } from "../tools/types";
import { allowsRequestedApp, codingRequestTexts } from "./project-request";
import { projectPath, repositoryKey } from "./projects";
import type { CodingProvider, ProjectImport, ProjectImportTarget } from "./provider";

/** T3 owns its MCP action names, request shape and receipt checks. */
export const t3ProjectImport = {
  actions: ["t3_project_create", "t3_project_clone"],
  tool: projectImportTool,
} as const;
const [register, clone] = t3ProjectImport.actions;

// Never pass through arbitrary Git transports, userinfo, redirects, query strings or shell arguments.
function github(raw: unknown) {
  if (typeof raw !== "string") return;
  const slug = /^(?:(?:https:\/\/)?github\.com\/)?([a-z0-9][a-z0-9-]{0,38}\/[\w.-]{1,100})\/?$/i.exec(raw)?.[1];
  return slug ? repositoryKey(`github.com/${slug}`) : undefined;
}

/** Match whole references the requester supplied, including a quoted path containing spaces. A URL or a
 * longer folder name containing the requested path isn't permission to use that path on the computer. */
function references(text: string) {
  if (projectPath(text.trim())) return [text.trim()];
  const words: string[] = [];
  for (const part of text.matchAll(/"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`|“([^”\n]+)”|[^\s"'`“”]+/gu)) {
    words.push(part[1] ?? part[2] ?? part[3] ?? part[4] ?? part[0].replace(/^[[(<]|[\])>,;.?!]$/g, ""));
  }
  return words;
}

// An answer may correct just the destination, leaving the repository in the original request.
function lastReference(messages: string[][], read: (word: string) => string | undefined) {
  for (const words of messages) {
    const values = [...new Set(words.map(read).filter(Boolean))];
    if (values.length) return values.length === 1 ? values[0] : undefined;
  }
}

async function requestedImport(access: ProjectImport, input: Record<string, unknown>, ctx: ToolContext) {
  if (ctx.confidential || ctx.background || ctx.codeSession || ctx.bridge?.taskId)
    return "Project import is unavailable here.";
  if (input.repository !== undefined && !access.canClone)
    return "Cloning is unavailable. Ask the person to open the repository in T3 Code.";
  const path = typeof input.path === "string" ? projectPath(input.path) : undefined;
  const title = path?.split("/").at(-1);
  if (
    !path ||
    !title ||
    title.length > 120 ||
    isSecretRead(path) ||
    /[\\`$*?<>|]/.test(path) ||
    /\/\.git(?:\/|$)/i.test(path) ||
    redactCommon(path) !== path
  )
    return "Ask the person for the exact absolute project folder on the T3 Code computer.";
  const repository = github(input.repository);
  if (input.repository !== undefined && !repository)
    return "Use a GitHub owner/repository or plain HTTPS repository URL without credentials.";
  const texts = await codingRequestTexts(ctx);
  if (!allowsRequestedApp(texts, "t3")) return "Ask before switching to T3 Code to import a project.";
  const supplied = texts.reverse().map(references);
  if (lastReference(supplied, projectPath) !== path)
    return "Ask the person for the exact folder on the T3 Code computer. Never invent a path.";
  if (repository && lastReference(supplied, github) !== repository)
    return "Ask the person for the GitHub repository to clone. Never guess one.";
  return { path, title, repository };
}

function receipt(result: McpCallResult) {
  if (result.isError) throw new Error("T3 Code refused the operation");
  return result.structuredContent ?? JSON.parse(result.content);
}

const cloned = z.object({ cwd: z.string(), remoteUrl: z.string() });
const registered = z.object({ id: z.string().min(1), workspaceRoot: z.string() });
const failure = (content: string) => ({ isError: true, content });

/** A single, scoped approval can cover both steps. Neither operation is idempotent: never retry a write
 * after an uncertain response or automatically remove a partially imported checkout. */
function projectImportTool(
  access: ProjectImport,
  target: ProjectImportTarget,
  provider: CodingProvider,
): ToolDefinition {
  const { prefix, key, targetId, label, tag } = target;
  return {
    name: `import_coding_project${tag}`,
    description: `[${label}] Register an existing project folder only when the person requests that import. ${access.canClone ? "To clone a GitHub repository first, also pass repository. The destination must be new or empty. " : ""}Ask for the exact folder on this computer. No implicit paths, no retries. After success list projects again before starting work.`,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        path: {
          type: "string",
          minLength: 1,
          maxLength: 4096,
          description: "Absolute folder provided by the person on this T3 Code computer.",
        },
        ...(access.canClone
          ? {
              repository: {
                type: "string",
                maxLength: 256,
                minLength: 1,
                description:
                  "Only to clone first: owner/repo or the HTTPS GitHub repository URL provided by the person.",
              },
            }
          : {}),
      },
      required: ["path"],
    },
    connectionId: targetId,
    connector: { key, via: "mcp", tool: register },
    connectorLabel: "T3 Code",
    scope: customScope(targetId, "write"),
    toolPrefix: prefix,
    wraps: [exposedToolName(prefix, register), exposedToolName(prefix, clone)],
    external: true,
    sensitive: access.asks(true),
    asksNobody: (input) => !access.asks(input.repository !== undefined),
    // A remembered registration must never approve cloning a different repository or into a different folder.
    rememberTarget: () => null,
    describe(input) {
      const repo = github(input.repository);
      const folder = typeof input.path === "string" && projectPath(input.path)?.split("/").at(-1);
      return {
        title: `${label} · ${repo ? "Clone and register" : "Register project"}`,
        detail: [repo, folder].filter(Boolean).join(" · "),
      };
    },
    async checkCall(input, ctx) {
      const request = await requestedImport(access, input, ctx);
      return typeof request === "string" ? { ok: false, message: request } : { ok: true };
    },
    async execute(input, ctx) {
      const request = await requestedImport(access, input, ctx);
      if (typeof request === "string") return failure(request);
      const { path, title, repository } = request;
      const projects = await provider.projects().catch(() => null);
      if (!projects) return failure("Couldn't check the project list in T3 Code. Check access before importing.");
      if (projects.some((p) => p.path === path || (repository && p.repository === repository)))
        return failure(
          "The folder or repository is already registered. Use coding_projects to confirm the existing project.",
        );
      if (repository) {
        try {
          const result = await access.call(clone, {
            destinationPath: path,
            remoteUrl: `https://${repository}.git`,
            protocol: "https",
          });
          const checkout = cloned.parse(receipt(result));
          if (projectPath(checkout.cwd) !== path || repositoryKey(checkout.remoteUrl) !== repository)
            return failure("T3 Code reported a different checkout. No registration requested. Verify it manually.");
        } catch {
          return failure(
            "T3 Code didn't confirm the clone. No registration requested. Don't retry. Ask the person to check the folder first.",
          );
        }
      }
      try {
        // Omitting workspaceRoot creates a new repository. Never create folders or install scripts.
        const result = await access.call(register, { title, workspaceRoot: path, createWorkspaceRootIfMissing: false });
        const project = registered.parse(receipt(result));
        if (projectPath(project.workspaceRoot) !== path)
          return failure("T3 Code reported another folder. Verify the project manually before continuing.");
        return {
          content:
            "T3 Code registered the project. List coding_projects again to confirm the exact project before launching.",
        };
      } catch {
        return failure(
          `${repository ? "Cloning succeeded. " : ""}T3 Code didn't confirm registration. Check coding_projects first. Never clone again. If missing, ask the person to verify the folder in T3 Code.`,
        );
      }
    },
  };
}
