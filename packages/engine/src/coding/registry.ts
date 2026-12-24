import type { AgentScope } from "@agenteschat/adapters";
import {
  type CodingAppId,
  codingAppIds,
  type DirectCodingAppId,
  isDirectCodingApp,
  isPairedCodingApp,
  type PairedCodingAppId,
} from "@agenteschat/providers/coding";
import type { ToolAccess } from "../connectors/custom";
import type { MachinePairing } from "../connectors/machine";
import { ForbiddenError } from "../errors";
import type { MachineCaller } from "../machine-hub";
import { maestriPairing, maestriProvider } from "./maestri";
import { orcaProvider } from "./orca";
import type { CodingMcpCall, CodingProvider, McpCodingAdapter, ProjectImport, ProjectImportActions } from "./provider";
import { t3Adapter } from "./t3";
import { T3_MODELS, t3Models } from "./t3-models";

interface ComputerCodingAdapter {
  target: "computer";
  projectGuidance?: string;
  create: (hub: MachineCaller, machineId: string, agent: AgentScope) => CodingProvider;
}

/** Agent operations can discover and revoke a pairing, never initiate one. */
interface PairedCodingAdapter<Id extends PairedCodingAppId> {
  target: "computer";
  projectGuidance?: string;
  pairing: Pick<MachinePairing<{ machineId: string }, Id>, "provider" | "targets" | "revoke">;
  create: (
    hub: MachineCaller,
    machineId: string,
    agent: AgentScope,
    link: { id: string; revoked: () => Promise<void> },
  ) => CodingProvider;
}

/** Each public app must implement exactly the connection kind it advertises. */
export const codingAdapters: {
  [Id in CodingAppId]: Id extends PairedCodingAppId
    ? PairedCodingAdapter<Id>
    : Id extends DirectCodingAppId
      ? ComputerCodingAdapter
      : McpCodingAdapter;
} = {
  t3: t3Adapter,
  orca: {
    target: "computer",
    create: orcaProvider,
    projectGuidance:
      "A request for Orca enables a check on a computer. Confirm its project list before claiming it is installed.",
  },
  maestri: {
    target: "computer",
    pairing: maestriPairing,
    create: maestriProvider,
    projectGuidance:
      "Wire lists unlocked workspaces by name or absolute folder only. If missing, ask the person to open and unlock their workspace in Maestri and confirm its name or folder. Handle native permission prompts in Maestri.",
  },
};

export const directCodingApps = codingAppIds.filter(isDirectCodingApp);
export const pairedCodingApps = codingAppIds.filter(isPairedCodingApp);

/** Discovery is a hint. Verify every required tool again when the agent actually uses a connection. */
export const codingLaunchTools = codingAppIds.flatMap((provider) => {
  const adapter = codingAdapters[provider];
  return adapter.target === "mcp" ? [{ provider, name: adapter.actions.start }] : [];
});

export function bindCodingMcp(
  adapter: McpCodingAdapter,
  label: string,
  allowed: (name: string) => { access: ToolAccess; asks: boolean } | null,
  call: CodingMcpCall,
) {
  const { actions, question } = adapter;
  for (const [op, name] of Object.entries(actions)) {
    const grant = allowed(name);
    const read = op === "projects" || op === "read";
    if (!grant || (read ? grant.access !== "read" || grant.asks : grant.access === "read"))
      throw new ForbiddenError(`Check the agent's access to ${name} in the ${label} connector`);
  }
  const pending = question && allowed(question.name);
  const models = adapter === t3Adapter && allowed(T3_MODELS);
  return {
    projectImport: adapter.projectImport && bindProjectImport(adapter.projectImport.actions, allowed, call),
    ...(models &&
      models.access === "read" &&
      !models.asks && {
        listModels: (search?: string) => t3Models(call, search),
      }),
    asks: (op: "start" | "send" | "stop") => !!allowed(actions[op])?.asks || (op === "send" && !!pending?.asks),
    provider: adapter.create(async (name, args) => {
      if (question && name === question.name) {
        if (!pending || pending.access === "read" || (pending.asks && !question.isReply(args)))
          throw new ForbiddenError();
      } else if (!Object.values(actions).includes(name)) throw new ForbiddenError();
      return call(name, args);
    }),
  };
}

/** Registration is optional. Cloning without permission to register would leave a checkout behind. */
export function bindProjectImport(
  [registerAction, cloneAction]: ProjectImportActions,
  allowed: (name: string) => { access: ToolAccess; asks: boolean } | null,
  call: CodingMcpCall,
): ProjectImport | undefined {
  const writable = (name: string) => {
    const grant = allowed(name);
    return grant?.access === "write" || grant?.access === "approval" ? grant : null;
  };
  const registration = writable(registerAction);
  if (!registration) return;
  const cloning = cloneAction ? writable(cloneAction) : null;
  return {
    canClone: !!cloning,
    asks: (withClone) => registration.asks || (withClone && !!cloning?.asks),
    call: (name, args) => {
      if (name !== registerAction && !(cloning && name === cloneAction)) throw new ForbiddenError();
      return call(name, args);
    },
  };
}
