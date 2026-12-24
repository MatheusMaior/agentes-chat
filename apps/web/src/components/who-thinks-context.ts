import { createContext, useContext } from "react";
import type { AgentPanelOpener } from "@/components/agent-panel-context";

/** An agent's "Who thinks" from anywhere in the workspace, over the page it was asked on (`WhoThinksHost`). */
export interface WhoThinks {
  /** `list`: with its account list shown (another account was asked for). */
  open(agentId: string, o?: { list?: boolean }): void;
  /** The agent's page in the panel, over a page that has no conversation's. */
  panel: AgentPanelOpener;
}

/** Null outside the workspace shell. */
export const WhoThinksContext = createContext<WhoThinks | null>(null);

export const useWhoThinks = () => useContext(WhoThinksContext);
