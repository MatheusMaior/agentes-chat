import {
  type AgentScope,
  findPullRequestUrl,
  MAESTRI_PROTOCOL,
  type MaestriAction,
  type MaestriReply,
  type MaestriSession,
} from "@agenteschat/adapters";
import { codingApps } from "@agenteschat/providers/coding";
import { z } from "zod";
import { machinePairing } from "../connectors/machine";
import { ValidationError } from "../errors";
import type { MachineCaller } from "../machine-hub";
import { projectPath } from "./projects";
import { type CodingProvider, codingBranch } from "./provider";

const inventory = z.array(
  z.object({ id: z.uuid(), name: z.string().max(1024), path: z.string().max(4096).optional() }),
);
const turn = z.object({
  id: z.uuid(),
  cursor: z.string().min(1).max(8192),
  state: z.enum(["working", "waiting", "completed", "failed", "stopped"]),
  text: z.string().max(8000).optional(),
  approvalRequired: z.literal(true).optional(),
  branch: z.string().max(255).optional(),
  prUrl: z.string().max(2048).optional(),
});

// Only the runner speaks Wire. Never forward the task's private GitHub check results or chat history.
function handle({ id, cursor, state, branch, prUrl }: MaestriSession) {
  return { id, cursor, state, branch, prUrl };
}

export function maestriProvider(
  hub: MachineCaller,
  machineId: string,
  agent: AgentScope,
  link: { id: string; revoked: () => Promise<void> },
): CodingProvider {
  async function invoke(action: Exclude<MaestriAction, { kind: "pair" | "forget" }>) {
    const result = await hub.call<"maestri">(machineId, { op: "maestri", agent, pairingId: link.id, action });
    if (result?.ok === false && result.reason === "revoked") await link.revoked();
    if (result?.ok !== true) throw new Error("Maestri is unavailable");
    return result;
  }
  async function run(action: Exclude<MaestriAction, { kind: "pair" | "forget" | "projects" }>) {
    const parsed = turn.safeParse((await invoke(action)).session);
    if (!parsed.success || ("session" in action && parsed.data.id !== action.session.id))
      throw new Error("Unexpected Maestri session");
    const session = parsed.data;
    return {
      ...session,
      branch: codingBranch(session.branch) ?? ("session" in action ? action.session.branch : undefined),
      prUrl:
        findPullRequestUrl(session.prUrl) ??
        findPullRequestUrl(session.text) ??
        ("session" in action ? action.session.prUrl : undefined),
    };
  }

  return {
    async projects(options) {
      const reply = await invoke({ kind: "projects", ...options });
      if (options?.forLaunch && reply.needsPreset === true)
        throw new ValidationError(
          "No task started. Ask the person to set a default Quick Start preset in Maestri using the built-in Codex preset or a plain claude, codex, opencode or gemini command.",
        );
      const result = inventory.safeParse(reply.projects);
      if (!result.success || new Set(result.data.map((p) => p.id.toLowerCase())).size !== result.data.length)
        throw new Error("Unexpected Maestri workspaces");
      return result.data.map(({ id, name, path }) => ({ id, name, path: projectPath(path) }));
    },
    start: ({ requestId, title, projectId, prompt }) => run({ kind: "start", requestId, title, projectId, prompt }),
    read: (session) => run({ kind: "read", session: handle(session) }),
    send: (session, prompt, requestId) => run({ kind: "send", session: handle(session), prompt, requestId }),
    stop: (session) => run({ kind: "stop", session: handle(session) }),
  };
}

const errors = {
  unavailable: "Check that the computer is online and Maestri Wire is on.",
  invalid_code: "Get a new pairing code from Maestri Wire.",
  read_only: "Maestri needs Full control without screen access.",
  untrusted: "Verify the Tailscale address and Maestri security key.",
  unsupported: "Update Maestri and the connected computer.",
  failed: "Maestri did not confirm pairing.",
} as const;
function refusal(reason: keyof typeof errors) {
  return new ValidationError(errors[reason], `maestri.${reason}`);
}

type Pair = Omit<Extract<MaestriAction, { kind: "pair" }>, "kind"> & { machineId: string };

export const maestriPairing = machinePairing("maestri", {
  label: codingApps.maestri.label,
  protocol: MAESTRI_PROTOCOL,
  refusal,
  forget: (hub, machineId, pairingId) =>
    hub.call<"maestri">(machineId, { op: "maestri", pairingId, action: { kind: "forget" } }),
  async pair(hub, machineId, pairingId, { host, port, code, securityKey }: Pair) {
    // Explicit remote targets must be a single Tailscale address with the Wire security key.
    if (host && host !== "127.0.0.1") {
      const octets = host.split(".").map(Number);
      if (
        octets.length !== 4 ||
        octets.join(".") !== host ||
        octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255) ||
        octets[0] !== 100 ||
        !(Number(octets[1]) >= 64 && Number(octets[1]) <= 127) ||
        host === "100.100.100.200" ||
        !securityKey ||
        !/^(?:[a-f0-9]{64}|(?:[a-f0-9]{2}:){31}[a-f0-9]{2})$/i.test(securityKey)
      )
        throw refusal("untrusted");
    }
    const reply: MaestriReply | null = await hub
      .call<"maestri">(machineId, {
        op: "maestri",
        pairingId,
        action: { kind: "pair", host, port, code, securityKey },
      })
      .catch(() => null);
    if (typeof reply?.ok !== "boolean") throw refusal("unavailable");
    if (!reply.ok) {
      throw refusal(reply.reason === "revoked" || !Object.hasOwn(errors, reply.reason) ? "failed" : reply.reason);
    }
  },
});
