import type { AppNotification, Message } from "@agenteschat/client";
import { useApi, useSettings } from "@agenteschat/client";
import {
  mayContinueStretch,
  type StretchCard,
  stretchCardText,
  stretchPauseMessageOf,
} from "@agenteschat/client/lib/action-cards";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { clockAt } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, EventPillAction } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { usd } from "@/components/AgentFields";
import { useOrg } from "@/components/org-context";
import { RequestDone, RequestOpen } from "@/components/RequestCard";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

/**
 * A stretch's pause (ADR 0089), in place of its text, as a waiting pill: the agents did what they may do on their own
 * since a person last acted, and wait here. "Continue" (primary, for who may) starts exactly the wake-ups it holds,
 * with a fresh allowance; the pill then turns into a decided one saying who let them go on and when. Money only for
 * people who can see costs; everyone else reads the percentage.
 */
export function StretchCardView({ message, card }: { message: Message; card: StretchCard }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const api = useApi();
  const toast = useToast();
  const settings = useSettings(org.id);
  const [pending, setPending] = useState(false);
  const names = card.agentIds.map((id) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent"));
  // The share of one agent's budget it stopped at, in money, when that budget is known to this viewer.
  const [first] = card.agentIds;
  const budget = first ? (dir.agentById.get(first)?.monthlyBudgetUsd ?? settings.data?.defaultAgentBudgetUsd) : null;
  const cost =
    card.reason === "spend" && can(org, "view_usage") && typeof budget === "number" && card.agentIds.length === 1
      ? usd(t, i18n.language, (budget * card.limit) / 100)
      : null;
  const continued = card.state === "continued";
  const by = card.continuedByUserId;
  const time = card.continuedAt ? clockAt(i18n.language, card.continuedAt) : "";
  // Who manages every one of its agents (ADR 0085 addendum of 2026-11-17), as the server's `continueStretch` checks,
  // so a private agent on the card isn't restarted by who can't manage it; a card naming no agent, "Edit agents".
  const manages =
    card.agentIds.length > 0
      ? card.agentIds.every((id) => managesAgent(dir.agentById.get(id)))
      : can(org, "manage_agents");
  // Its owner reads as me when I hold the role that answers for it (ADR 0085, addendum of 2026-11-21).
  const ownerOf = (id: string) => {
    const a = dir.agentById.get(id);
    return a && ownsAgentAs(a, me.user.id, dir.rolesOf(me.user.id)) ? me.user.id : a?.ownerUserId;
  };
  const may = mayContinueStretch(card, me.user.id, ownerOf, manages);
  const go = async () => {
    setPending(true);
    try {
      await api.chat.answerNow(org.id, message.id);
    } catch (error) {
      toast.show(errorText(t, error), "error");
    } finally {
      setPending(false);
    }
  };
  const text = stretchCardText(t, card, names, cost);
  if (continued) {
    return (
      <RequestDone morphKey={`stretch:${message.id}`} done label={text}>
        {by === me.user.id
          ? t("stretchCard.continuedByYou", { time })
          : t("stretchCard.continued", {
              name: (by && dir.memberById.get(by)?.name) ?? t("channel.unknownPerson"),
              time,
            })}
      </RequestDone>
    );
  }
  return (
    <RequestOpen
      morphKey={`stretch:${message.id}`}
      mine={may}
      icon="pause"
      label={text}
      action={
        may ? (
          <EventPillAction primary disabled={pending} onClick={go}>
            {t("run.continueRun")}
          </EventPillAction>
        ) : undefined
      }
    >
      {text}
    </RequestOpen>
  );
}

/**
 * Continuar on an inbox row that tells of a pause card: the agents go on without opening the conversation. The row is
 * done once they do (the server resolves it), so the button leaves with it.
 */
export function StretchContinueNotice({ n }: { n: AppNotification }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const messageId = stretchPauseMessageOf(n);
  if (!messageId) return null;
  const go = async () => {
    setPending(true);
    try {
      await api.chat.answerNow(org.id, messageId);
    } catch (error) {
      toast.show(errorText(t, error), "error");
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="nt-steprow">
      <Button size="sm" variant="primary" loading={pending} onClick={() => void go()}>
        {t("run.continueRun")}
      </Button>
    </div>
  );
}
