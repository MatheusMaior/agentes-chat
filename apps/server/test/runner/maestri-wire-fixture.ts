import { expect } from "bun:test";
import type { MaestriReply, MaestriSession } from "@agenteschat/adapters/machine-protocol";
import { maestriSession, type WireCall } from "../../runner/maestri-session";

export const uuid = () => Bun.randomUUIDv7();
export const workspace = uuid();
export const locked = uuid();
export const capabilities = [
  "terminalChat",
  "terminalDrafts",
  "feedSnapshots",
  "canvasWrites",
  "floorManagement",
  "terminalProcesses",
];
export const info = { role: "owner", protocolVersion: 1, capabilities };
export const makeStart = (prompt = "Fix checkout.") => ({
  kind: "start" as const,
  projectId: workspace,
  title: "Fix checkout",
  prompt,
  requestId: uuid(),
});
export const workspaces = [
  { id: workspace, name: "Shop", workingDirectory: "/dev/shop" },
  { id: locked, name: "Hidden", workingDirectory: "/dev/hidden", isLocked: true },
];
export const codex = { id: "codex-default", agentType: "codex", isManager: false, isDefault: true, command: "codex" };
export const claude = { id: uuid(), agentType: "claudeCode", isManager: false, isDefault: false };
export const workspacePath = `/api/workspaces/${workspace}`;
export const sessionOf = (reply: MaestriReply) => {
  if (!reply.ok || !reply.session) throw new Error("Expected a session");
  return reply.session;
};

type Snapshot = {
  terminalId: string;
  conversationId: string;
  enabled: boolean;
  status: string;
  entries: Record<string, unknown>[];
  turnInterrupted?: boolean;
};

// Wire shapes from https://www.themaestri.app/en/docs/wire. A feed includes unrelated
// messages and terminals. New work must always have its own floor and conversation.
export function wire() {
  const state = {
    git: true,
    pending: false,
    presets: [codex, claude] as Record<string, unknown>[],
    initialApproval: false,
    dropCorrelation: false,
    loseAck: false,
  };
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  const floors = new Map<
    string,
    { id: string; isGitIsolated: boolean; branch?: string; pullRequest?: { url: string } }
  >();
  const terminals = new Map<
    string,
    {
      terminal: {
        id: string;
        agentType: string;
        floorId: string;
        isManager: boolean;
        isRunning: boolean;
        preview: string[];
      };
      chat: Snapshot;
      approval: boolean;
    }
  >();
  const other = { id: uuid(), floorId: uuid(), preview: ["private unrelated terminal text"] };
  const call: WireCall = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === "GET" && path === "/api/workspaces") return { workspaces };
    if (method === "GET" && path === "/api/agent-presets") return { presets: state.presets };
    if (method === "POST" && path === `${workspacePath}/floors`) {
      const id = uuid();
      floors.set(id, { id, isGitIsolated: state.git, ...(state.git ? { branch: `work/${body?.name}` } : {}) });
      return { ok: true, floorId: id, isGitIsolated: state.git, isPending: state.pending };
    }
    if (method === "GET" && path.startsWith(`${workspacePath}/feed?floor=`)) {
      return {
        workspace: { id: workspace },
        floors: [...floors.values()],
        items: [
          { kind: "pendingPrompt", terminal: other, prompt: "Approve another terminal?" },
          ...Array.from(terminals.values(), ({ terminal, approval }) =>
            approval
              ? { kind: "pendingPrompt", terminal, prompt: "Approve a sensitive command?" }
              : { kind: "terminal", terminal },
          ),
        ],
      };
    }
    if (method === "POST" && path === `${workspacePath}/terminals`) {
      const id = uuid(),
        floorId = String(body?.floorId);
      expect(floors.has(floorId)).toBe(true);
      terminals.set(id, {
        terminal: {
          id,
          floorId,
          agentType: String(body?.command).split(" ")[0] ?? "",
          isManager: false,
          isRunning: true,
          preview: ["never share a terminal preview"],
        },
        chat: { terminalId: id, conversationId: uuid(), enabled: false, status: "idle", entries: [] },
        approval: state.initialApproval,
      });
      return { ok: true, nodeId: uuid(), terminalId: id };
    }
    const [, , , id, action] = path.split("/");
    const t = terminals.get(id ?? "");
    if (!t) throw new Error("Unrecognized Wire path");
    if (action === "processes" && method === "GET")
      return { processes: t.terminal.isRunning ? [{ name: t.terminal.agentType, pid: 101 }] : [] };
    if (action === "chat" && method === "PUT") {
      expect(body).toEqual({ enabled: true });
      t.chat.enabled = true;
      return t.chat;
    }
    if (action === "chat" && method === "GET") return t.chat;
    if (action === "kill" && method === "POST") {
      t.terminal.isRunning = false;
      return { ok: true };
    }
    if (action === "prompt" && method === "POST") {
      expect(t.chat.enabled).toBe(true);
      t.chat.status = "working";
      t.chat.entries.push({
        id: uuid(),
        role: "user",
        kind: "message",
        text: body?.text,
        clientMessageId: state.dropCorrelation ? undefined : String(body?.clientMessageId).toUpperCase(),
      });
      if (state.loseAck) throw new Error("Lost response");
      return { ok: true };
    }
    throw new Error("Unexpected operation");
  };
  function target(session: MaestriSession) {
    const terminal = terminals.get(session.id);
    if (!terminal) throw new Error("No such terminal");
    return terminal;
  }
  const start = async (prompt?: string) => sessionOf(await maestriSession(makeStart(prompt), call, info));
  const read = async (session: MaestriSession) =>
    sessionOf(await maestriSession({ kind: "read", session }, call, info));
  const reply = async (session: MaestriSession, prompt = "Yes, cover both.") =>
    sessionOf(await maestriSession({ kind: "send", session, prompt, requestId: uuid() }, call, info));
  const stop = async (session: MaestriSession) =>
    sessionOf(await maestriSession({ kind: "stop", session }, call, info));
  const prompts = () => calls.filter((c) => c.path.endsWith("/prompt"));
  return { start, read, reply, stop, target, state, call, calls, floors, terminals, prompts };
}
