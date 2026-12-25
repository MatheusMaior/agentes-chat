import { useAgentBrain } from "@agenteschat/client";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useOpenAgentPanel } from "@/components/agent-panel-context";
import { ProgramNotes } from "@/components/ai/ProgramWayOut";
import { PlanHold, usePlanHold } from "@/components/ai/plan-hold";
import { useConnectAi } from "@/components/connect-ai-context";
import { useOrg } from "@/components/org-context";
import { useWhoThinks } from "@/components/who-thinks-context";
import type { AiChoiceExtra } from "./AiChoice";
import { AiChoiceDialog } from "./AiChoiceDialog";

/**
 * "Who thinks for Ada", the one dialog every place opens for one agent (its page, a DM's header, its profile card, a
 * failed run, Team): the account, the model and the effort. "Add AI" and signing an account in again take its place, and
 * "More options" leads to the rest (`BrainDialog`).
 */
export function WhoThinksDialog({
  agent,
  open,
  onClose,
  onReopen,
  onMore,
  list = false,
  extra,
}: {
  agent: { id: string; name: string };
  open: boolean;
  onClose: () => void;
  /** This dialog again: where "Add AI" goes Back to. */
  onReopen: () => void;
  /** On the agent's own page, which holds the rest itself; elsewhere its panel, or its page, opens on it. */
  onMore?: () => void;
  /** Its account list opens shown. */
  list?: boolean;
  extra?: readonly AiChoiceExtra[];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const connect = useConnectAi();
  const hold = usePlanHold();
  const brain = useAgentBrain(org.id, agent.id, open).data;
  const beside = useOpenAgentPanel();
  const over = useWhoThinks();
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const page = `/org/${org.id}/agents/${agent.id}`;
  const more = () => {
    const panel = beside ?? (path === page || path.startsWith(`${page}/`) ? null : over?.panel);
    if (panel) return panel(agent.id, "settings", "brain:more");
    void navigate({
      to: "/org/$orgId/agents/$agentId",
      params: { orgId: org.id, agentId: agent.id },
      search: { tab: "settings", sec: "brain", brain: "more" },
    });
  };
  return (
    <AiChoiceDialog
      open={open}
      onClose={onClose}
      agent={agent}
      target={{ kind: "agent", agentId: agent.id }}
      title={t("agentPage.work.brain.v2.title", agentGrammar(agent.name))}
      note={t("brain.picker.applies")}
      list={list}
      accountNote={brain && !hold && <ProgramNotes view={brain} />}
      {...(extra ? { extra } : {})}
      {...(connect && !hold
        ? {
            onAdd: () => connect.open({ account: true, agentIds: [agent.id], onBack: onReopen }),
            onAgain: (accountId: string) => connect.open({ again: accountId }),
          }
        : {})}
      links={[
        {
          label: t("brain.picker.more"),
          onOpen:
            onMore ??
            (() => {
              onClose();
              more();
            }),
        },
      ]}
    >
      {hold && <PlanHold hold={hold} />}
    </AiChoiceDialog>
  );
}
