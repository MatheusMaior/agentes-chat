import { redactCommon } from "@agenteschat/adapters";
import type { schema } from "@agenteschat/db";
import type { McpCallResult } from "../connectors/mcp";
import { validBranch } from "../git/branches";
import type { ToolDefinition } from "../tools/types";
import type { ListedSession } from "./source";

/** A durable link to a turn in an external coding application. Never includes credentials. */
export interface CodingProject {
  id: string;
  name: string;
  /** Credential-free origin, e.g. github.com/owner/repo. */
  repository?: string;
  /** Checkout remote used to resolve the worktree base. Kept out of public project listings. */
  remoteName?: string;
  /** For exact, local matching only. Never put the checkout's path into tool output or chat. */
  path?: string;
}

export type CodingSession = schema.CodingTurn;

/** Only the paused run keeps the approved brief. Never put it on the model picker or in a tool result. */
export interface PendingCodingLaunch {
  taskId: string;
  prompt: string;
  approved: boolean;
  posted?: { messageId: string; text: string };
}

export interface CodingModelQuestion {
  kind: "coding";
  text: string;
  choices: string[] | null;
  requestedForUserId: string;
  launch: PendingCodingLaunch;
}

/** Only a known refusal can be distinguished from a lost reply. Never relay an MCP error body. */
export class CodingLaunchRejected extends Error {
  constructor(readonly reason: "worktree" | "missingModel" | "parameters") {
    super("The coding app rejected the launch");
  }
}

/** One step of a session: what it did and to what (`coding_steps`). */
export interface CodingStep {
  position: number;
  itemId: string;
  kind: schema.CodingStepKind;
  status: "running" | "done" | "failed";
  label: string;
  change?: schema.CodingStepChange;
  additions: number;
  deletions: number;
  body?: string;
  at: string;
}

export interface CodingActivity {
  /** The session's state as this read saw it. */
  state: CodingSession["state"];
  steps: CodingStep[];
  /** Read after this position next time. A step still running keeps it back. */
  after: number;
  behind: boolean;
}

export interface CodingProvider {
  projects(options?: { forLaunch: boolean }): Promise<CodingProject[]>;
  start(input: {
    projectId: string;
    project?: CodingProject;
    title: string;
    prompt: string;
    requestId: string;
    modelSelection?: { instanceId: string; model: string };
  }): Promise<CodingSession>;
  read(session: CodingSession): Promise<CodingSession>;
  send(session: CodingSession, prompt: string, requestId: string): Promise<CodingSession>;
  stop(session: CodingSession): Promise<CodingSession>;
  /** Apps that report each step. The others only say how the turn stands. */
  activity?(session: CodingSession, after: number): Promise<CodingActivity>;
  /** The code of these edits, read when a person opens the file and never kept. */
  edits?(session: CodingSession, itemIds: string[]): Promise<{ path: string; patch: string }[]>;
}

export type CodingOperation = "projects" | "start" | "read" | "send" | "stop";

export type CodingMcpCall = (name: string, args: Record<string, unknown>) => Promise<McpCallResult>;

export interface ProjectImport {
  canClone: boolean;
  asks(cloning: boolean): boolean;
  call: CodingMcpCall;
}

export interface ProjectImportTarget {
  prefix: string;
  key: string;
  targetId: string;
  label: string;
  tag: string;
}

export type ProjectImportActions = readonly [register: string] | readonly [register: string, clone: string];

/** Both access checks and the agent's managed tools use the adapter's own operation names. */
export interface McpCodingAdapter {
  target: "mcp";
  actions: Record<CodingOperation, string>;
  projectGuidance?: string;
  /** Always hide these raw actions, even when their grants preclude the managed import. */
  projectImport?: {
    actions: ProjectImportActions;
    tool(access: ProjectImport, target: ProjectImportTarget, provider: CodingProvider): ToolDefinition;
  };
  /** An optional write tool that may also read a question. Polls must never exercise an approval. */
  question?: { name: string; isReply: (args: Record<string, unknown>) => boolean };
  create: (call: CodingMcpCall) => CodingProvider;
  /** The sessions of whoever signed in, for `#`. An app without it has none to name. */
  sessions?: (call: CodingMcpCall, connectionId: string) => (query: string) => Promise<ListedSession[]>;
}

/** Some apps report a full ref. Never mistake a checkout path or detached HEAD for a branch. */
export function codingBranch(raw: string | null | undefined) {
  const name = raw?.replace(/^refs\/heads\//, "");
  return name && validBranch(name) && !/\p{Cf}/u.test(name) && redactCommon(name) === name ? name : undefined;
}
