import type { Agent, Approval, Member } from "@agenteschat/client";
import { useCancelApproval, useDecideApproval, useDecideApprovals, useRoutineZone } from "@agenteschat/client";
import {
  type ApprovalAction,
  aheadPhase,
  approvalAction,
  approvalEndedAt,
  approvalRisk,
  approvalTraits,
  approveAlwaysOffered,
} from "@agenteschat/client/lib/approval-kind";
import {
  alwaysRoutineName,
  approveAlwaysHint,
  approveAlwaysLabel,
  decisionOutcome,
} from "@agenteschat/client/lib/approval-words";
import { formatTime, nextLabel, whenAt } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { Button, cx, Icon, MenuItem, MoreMenu } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useContext, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useWhenAsksChoice } from "@/components/ApprovalsLevelDialog";
import { OpenDetailsContext } from "@/components/details-link";
import { prepareBurst } from "@/components/Sky";
import { useToast } from "@/lib/toast";
import { useOpenAgentPanel } from "./agent-panel-context";
import { useOrg } from "./org-context";

// Its title, what it wants to do, whether it only looks and its values: the phone's own rules too.
export {
  approvalDoing,
  approvalReadsOnly,
  approvalTitle,
  approvalValues,
} from "@agenteschat/client/lib/approval-words";
export { type ApprovalAction, approvalAction, approvalRisk, approvalTraits };

/**
 * "Aprovado por você · agora" / "Recusado por João · ontem 18:02" / "Expirou · ontem". `clock`: under a day's heading
 * ("Ontem"), the time alone.
 */
export function decisionLabel(
  t: TFunction,
  locale: string,
  approval: Approval,
  meId: string,
  members: Map<string, Member>,
  { clock = false, now = new Date() } = {},
) {
  // Expired at its deadline (one approved ahead, at its time), not when someone decided it.
  const at = approvalEndedAt(approval);
  const when = !at ? t("common.now") : clock ? formatTime(locale, at) : whenAt(t, locale, at, now);
  if (approval.status === "expired") return t("approval.expiredChip", { when });
  if (approval.status === "canceled") return t("approval.canceledChip", { when });
  // Decided by someone covering (ADR 0139) or through an AI app: "Aprovado por Bruno, cobrindo Ana · agora".
  if (approval.decidedForUserId || approval.decidedViaApp)
    return `${decisionOutcome(t, approval, meId, (id) => members.get(id)?.name)} · ${when}`;
  const mine = approval.decidedByUserId === meId;
  const name = members.get(approval.decidedByUserId ?? "")?.name ?? "";
  if (approval.status === "approved")
    return mine ? t("approval.approvedByYou", { when }) : t("approval.approvedBy", { name, when });
  return mine ? t("approval.refusedByYou", { when }) : t("approval.refusedBy", { name, when });
}

/**
 * The ⋯ at the end of a request's one row of buttons: "Aprovar sempre" ("Aprovar sempre leituras" for a SQL tool's
 * reads) where the request offers it, saying under its name exactly what it covers and where to undo it, and "Mudar
 * quando perguntar" with the agent's choice now, for who may set it. Nothing when neither applies.
 *
 * "Aprovar sempre" approves this one and the agent's next calls of its kind, and with it `also` (the requests of that
 * kind waiting beside it, `approveAlwaysAlso`). `always: false` on a row whose run's ⋯ holds it already.
 */
export function ApprovalMore({
  approval,
  agent,
  also = [],
  always = true,
  when = true,
}: {
  approval: Approval;
  agent: Agent | undefined;
  also?: string[];
  always?: boolean;
  when?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const navigate = useNavigate();
  const openPanel = useOpenAgentPanel();
  const decide = useDecideApproval(org.id);
  const others = useDecideApprovals(org.id);
  const details = useContext(OpenDetailsContext);
  const choice = useWhenAsksChoice(approval, agent);
  // The burst leaves from the card's face: the menu's item is gone by the time the reply comes.
  const spot = useRef<HTMLSpanElement>(null);
  const offered = always && approval.canDecide && approveAlwaysOffered(approval);
  const changes = when && choice.shown;
  if (!offered && !changes) return null;
  const g = agentGrammar(agent?.name ?? t("channel.unknownAgent"));
  const kind = approval.approveAlways;
  const routine = alwaysRoutineName(t, approval);
  // In a conversation: the agent's Acesso in the panel beside it; elsewhere, its page.
  const open = () =>
    openPanel
      ? openPanel(approval.agentId, "access")
      : void navigate({
          to: "/org/$orgId/agents/$agentId",
          params: { orgId: org.id, agentId: approval.agentId },
          search: { tab: "access" },
        });
  const approveAlways = () => {
    const burst = spot.current ? prepareBurst(spot.current) : () => {};
    // Not `mutate`'s own onSuccess: the decided event can unmount this menu before the reply, and that callback
    // would then never send `also`. A failure is shown by the query client's mutation cache.
    decide.mutateAsync({ id: approval.id, decision: "approve", always: true }).then(
      () => {
        burst();
        if (also.length) others.mutate({ ids: also, decision: "approve" });
        if (routine && kind?.routineId) {
          const id = kind.routineId;
          toast.show(
            t("approval.always.doneRoutine", { routine }),
            "info",
            {
              label: t("approval.always.open"),
              run: () =>
                details
                  ? details({ kind: "routine", id })
                  : void navigate({ to: "/org/$orgId/routines", params: { orgId: org.id }, search: { open: id } }),
            },
            t("approval.always.undoRoutine"),
          );
          return;
        }
        toast.show(
          t("approval.always.done", { name: g.name }),
          "info",
          { label: t("approval.always.open"), run: open },
          t("approval.always.undoHere", { context: g.context, name: g.name }),
        );
      },
      () => {},
    );
  };
  return (
    <span ref={spot} className="ap-more">
      <MoreMenu disabled={decide.isPending || others.isPending || choice.saving} loading={decide.isPending}>
        {offered && (
          <MenuItem icon="check" description={approveAlwaysHint(t, approval, g.name)} onSelect={approveAlways}>
            {approveAlwaysLabel(t, approval)}
          </MenuItem>
        )}
        {changes && (
          <MenuItem icon="shield" hint={choice.value} onSelect={choice.open}>
            {t("approvalsLevel.change")}
          </MenuItem>
        )}
      </MoreMenu>
      {changes && choice.dialog}
    </span>
  );
}

/** A request for an action prepared ahead: that approving covers a later run, and when (its card, its details). */
export function AheadLine({ approval, className }: { approval: Approval; className: string }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const zone = useRoutineZone(org.id, approval.routineId);
  if (aheadPhase(approval) !== "asking" || !approval.runAt) return null;
  return (
    <p className={cx(className, "ac-iconline")}>
      <Icon name="calendar" size={16} />
      <span>{t("approval.ahead.line", { when: nextLabel(i18n.language, approval.runAt, zone) })}</span>
    </p>
  );
}

/** Withdraws an action approved ahead before its time (`canCancel`): its card in the chat, its routine's page. */
export function CancelAhead({ id }: { id: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const cancel = useCancelApproval(org.id);
  return (
    <Button
      size="sm"
      variant="ghost"
      icon="close"
      disabled={cancel.isPending}
      loading={cancel.isPending}
      onClick={(e) => {
        // Inside a row that opens its details: canceling stays a click of its own.
        e.stopPropagation();
        cancel.mutate(id, { onSuccess: () => toast.show(t("approval.ahead.canceled"), "info") });
      }}
    >
      {t("approval.ahead.cancel")}
    </Button>
  );
}
