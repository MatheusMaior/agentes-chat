import { type ConnectIntent, useAiStatus } from "@agenteschat/client";
import { type BrainLink, brainLink, brainLinkParts } from "@agenteschat/client/lib/agent-edit";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { aiStateOf, PLAN_CHOICES } from "@agenteschat/client/lib/no-ai";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { useAgentBrainPanel } from "@/components/agent-brain-panel-context";
import { type AgentPanelOpener, useOpenAgentPanel } from "@/components/agent-panel-context";
import { type ConnectAiRequest, useConnectAi } from "@/components/connect-ai-context";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";

/** A message whose "Connect" opened its agent's "Who thinks" in this tab: answered once the agent can think. */
const openedFromKey = (messageId: string) => `${STORAGE_KEYS.noAiOpened}.from.${messageId}`;

/**
 * Where a notice's ask lands: a key on the key's step of "Adicionar IA" with its provider picked, a plan on its sign-in
 * there, anything else on the account list of "Who thinks" (what the workspace already has, one click away, "Add AI" at
 * its foot).
 */
export const brainLinkFor = (intent: ConnectIntent | undefined, provider?: string): BrainLink =>
  intent === "api_key"
    ? brainLink("key", provider)
    : intent === "claude" || intent === "chatgpt"
      ? brainLink("add", intent)
      : "switch";

/**
 * A link that asks for another AI (`add`, `add:<plan>`, `key`, `key:<provider>`) as "Adicionar IA" opened for that
 * agent (ADR 0061, addendum of 2026-12-21); null for a screen of "Who thinks".
 */
export function addAiRequest(agentId: string, link: BrainLink): ConnectAiRequest | null {
  const { screen, ai } = brainLinkParts(link);
  const request: ConnectAiRequest = { account: true, agentIds: [agentId] };
  if (screen === "key") return { ...request, start: "key", ...(ai ? { provider: ai } : {}) };
  if (screen !== "add") return null;
  const start = PLAN_CHOICES.find((c) => c === ai);
  return { ...request, ...(start ? { start } : {}) };
}

/**
 * An agent's AI from a notice about that one agent (ADR 0032 §5). What asks for another AI opens "Adicionar IA" for it,
 * over the page; anything else its own "Who thinks" on the screen asked for: in the panel beside the conversation, in the
 * same panel over any other page (`AgentBrainPanelHost`), or in place on its own page. Null where Connect stays the way:
 * the right hand (its own settings), an agent whose AI the person can't change on its page (neither who manages it nor
 * its owner, by name or by role, as the page's `viewer`: Connect says who connects it), or an agent not known here.
 * `from`: the message it was opened from, answered once the agent can think (`useAnswerOnceConnected`). `panel`: the
 * conversation's panel, for a caller above its provider.
 */
export function useAgentBrainOpener(panel?: AgentPanelOpener | null) {
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const shown = useOpenAgentPanel();
  const openPanel = panel === undefined ? shown : panel;
  const host = useAgentBrainPanel();
  const connect = useConnectAi();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  return (agentId: string | undefined, link: BrainLink, from?: string) => {
    const agent = agentId ? dir.agentById.get(agentId) : undefined;
    if (!agent || isRightHand(agent)) return null;
    if (!managesAgent(agent) && !ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id))) return null;
    const page = `/org/${org.id}/agents/${agent.id}`;
    const add = connect && addAiRequest(agent.id, link);
    return () => {
      if (from) sessionStore.set(openedFromKey(from), "1");
      if (add) connect.open(add);
      else if (openPanel) openPanel(agent.id, "settings", `brain:${link}`);
      else if (host && path !== page && !path.startsWith(`${page}/`)) host(agent.id, "settings", `brain:${link}`);
      else
        void navigate({
          to: "/org/$orgId/agents/$agentId",
          params: { orgId: org.id, agentId: agent.id },
          search: { tab: "settings", sec: "brain", brain: link },
        });
    };
  };
}

/**
 * A message whose "Connect" opened its agent's "Who thinks" (`useAgentBrainOpener`): once the agent can think, the
 * message is answered, as Connect answers the one it was opened from. Once per tab; "Answer now" stays if refused.
 */
export function useAnswerOnceConnected(messageId: string, agentId: string | undefined) {
  const { org } = useOrg();
  const status = useAiStatus(org.id);
  const connect = useConnectAi();
  const state = agentId ? aiStateOf(status.data, agentId) : undefined;
  const ready = state !== undefined && state !== "no_ai";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `connect` changes with each answer; once per message here
  useEffect(() => {
    const key = openedFromKey(messageId);
    if (!ready || !connect || !sessionStore.get(key)) return;
    sessionStore.remove(key);
    void connect.answer(messageId);
  }, [ready, messageId]);
}
