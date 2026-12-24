import { type CallAgentAi, useAgentStatuses, useAiStatus, useCallsOnOwnAi } from "@agenteschat/client";
import {
  CALL_AI_ICON,
  callAiAsk,
  callAiBefore,
  callAiFix,
  callAiLine,
  callAiShort,
} from "@agenteschat/client/lib/call-ai";
import { Button, CallTileNotice, Popover, useHoverCard } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useConnectAi } from "@/components/connect-ai-context";
import { useOrg } from "@/components/org-context";
import { usePlanShare } from "@/components/PlanOwnerOnly";
import { HOVER_OPEN_MS } from "@/components/ProfileCard";
import { useDirectory } from "@/hooks/useDirectory";

/** The short words for why an agent's AI can't answer: "No AI", "Out of limit · back at 3:00 PM". */
export function useCallAiWords() {
  const { t, i18n } = useTranslation();
  return (ai: CallAgentAi) => callAiShort(t, ai, i18n.language);
}

/**
 * Before the call: the same words for an agent this person could call or invite, from the lists every face reads. Null
 * when nothing is known to stop it, and where the server's own AI answers for the agents in calls.
 */
export function useCallAiBefore(enabled = true): (agentId: string) => string | null {
  const { org } = useOrg();
  const ownAi = useCallsOnOwnAi(org.id);
  const ai = useAiStatus(org.id, enabled && ownAi).data;
  const statuses = useAgentStatuses(org.id, enabled && ownAi).data;
  const dir = useDirectory(org.id);
  const words = useCallAiWords();
  return (agentId) => {
    if (!ownAi) return null;
    const why = callAiBefore(
      dir.agentById.get(agentId),
      ai?.agents.find((a) => a.agentId === agentId),
      statuses?.find((s) => s.agentId === agentId),
    );
    return why && words(why);
  };
}

/** Why an agent isn't answering, on its tile: the chip, and its details on hover, focus or a press. */
export function CallAiNotice({
  agentId,
  name,
  ai,
  plain,
}: {
  agentId: string;
  name: string;
  ai: CallAgentAi;
  plain?: boolean;
}) {
  const words = useCallAiWords()(ai);
  const icon = CALL_AI_ICON[ai.code];
  if (plain) return <CallTileNotice plain icon={icon} words={words} />;
  return (
    <CallAiDetails agentId={agentId} name={name} ai={ai}>
      {(label) => <CallTileNotice icon={icon} words={words} aria-label={label} aria-haspopup="dialog" />}
    </CallAiDetails>
  );
}

/** The details of why an agent isn't answering, opened by `children`, a button given its accessible name. */
export function CallAiDetails({
  agentId,
  name,
  ai,
  children,
}: {
  agentId: string;
  name: string;
  ai: CallAgentAi;
  children: (label: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const card = useHoverCard(HOVER_OPEN_MS);
  const label = t("call.ai.details", { status: useCallAiWords()(ai), name });
  return (
    <Popover hover={card} label={label} side="top" trigger={children(label)}>
      {card.open && <Details agentId={agentId} name={name} ai={ai} onDone={card.close} />}
    </Popover>
  );
}

function Details({
  agentId,
  name,
  ai,
  onDone,
}: {
  agentId: string;
  name: string;
  ai: CallAgentAi;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const connect = useConnectAi();
  const navigate = useNavigate();
  const agent = dir.agentById.get(agentId);
  const share = usePlanShare(agent);
  const words = useCallAiWords()(ai);
  const fix = agent ? callAiFix(ai, agent, me.user.id, org) : null;
  const shared = fix === "share" ? share : null;
  const settings = (sec: "budget" | "computer") => {
    onDone();
    void navigate({
      to: "/org/$orgId/agents/$agentId",
      params: { orgId: org.id, agentId },
      search: { tab: "settings", sec },
    });
  };
  const act = (label: string, run: () => void) => (
    <Button size="sm" variant="primary" onClick={run}>
      {label}
    </Button>
  );
  const actions =
    fix === "connect" && connect
      ? act(t("connectAi.title.any"), () => {
          onDone();
          connect.open({ agentId });
        })
      : fix === "budget"
        ? act(t("usageCard.raiseBudget"), () => settings("budget"))
        : fix === "computer"
          ? act(t("outage.view"), () => settings("computer"))
          : shared?.actions;
  return (
    <div className="call-ai__body">
      <b className="call-ai__title">{words}</b>
      <p>
        {shared?.text ??
          callAiLine(t, ai, agent ?? { name, ownerUserId: null }, (id) => dir.memberById.get(id)?.name, dir.roleName)}
      </p>
      {agent && fix === "ask" && <p className="muted">{callAiAsk(t, ai, agent, dir.ownerName(agent))}</p>}
      {actions && <div className="call-ai__acts">{actions}</div>}
    </div>
  );
}
