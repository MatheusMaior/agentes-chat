import type { Agent, Approval, Member } from "@agenteschat/client";
import { useCancelApproval, useDecideApproval, useDecideApprovals, useRoutineZone } from "@agenteschat/client";
import { approveAlwaysKinds } from "@agenteschat/client/lib/approval-card";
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
  approvalAnswersTo,
  approvalTitle,
  approveAlwaysHint,
  approveAlwaysLabel,
  approveAlwaysOffWhy,
  approveAlwaysSeveralHint,
  decisionOutcome,
} from "@agenteschat/client/lib/approval-words";
import { formatTime, nextLabel, whenAt } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { Button, cx, Icon, MenuItem, MenuSeparator, MoreMenu } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type ReactNode, useContext, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useWhenAsksChoice } from "@/components/ApprovalsLevelDialog";
import { OpenDetailsContext } from "@/components/details-link";
import { prepareBurst } from "@/components/Sky";
import { softBreaks } from "@/lib/soft-breaks";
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
 * "Aprovar sempre" on a request: approves it and the agent's next calls of its kind, then `also` (the requests of that
 * kind waiting beside it, `approveAlwaysAlso`), and says in a toast where to undo it.
 */
function useApproveAlways(agent: Agent | undefined) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const navigate = useNavigate();
  const openPanel = useOpenAgentPanel();
  const decide = useDecideApproval(org.id);
  const others = useDecideApprovals(org.id);
  const details = useContext(OpenDetailsContext);
  const g = agentGrammar(agent?.name ?? t("channel.unknownAgent"));
  const run = (approval: Approval, also: string[], from: HTMLElement | null) => {
    // The burst leaves from the card's face: the menu's item is gone by the time the reply comes.
    const burst = from ? prepareBurst(from) : () => {};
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
  return { run, name: g.name, busy: decide.isPending || others.isPending, loading: decide.isPending };
}

/**
 * The ⋯ at the end of a request's one row of buttons: "Aprovar sempre" ("Aprovar sempre leituras" for a SQL tool's
 * reads) where the request offers it, saying under its name exactly what it covers and where to undo it, else faint
 * with why it's off for this person (ADR 0273, addendum of 2026-12-16), never hidden from who decides it; and "Mudar
 * quando perguntar" with the agent's choice now, for who may set it.
 *
 * "Aprovar sempre" approves this one and the agent's next calls of its kind, and with it `also` (the requests of that
 * kind waiting beside it, `approveAlwaysAlso`). `always: false` on a row whose card's ⋯ holds it already.
 */
export function ApprovalMore({
  approval,
  agent,
  also = [],
  always = true,
  when = true,
  children,
}: {
  approval: Approval;
  agent: Agent | undefined;
  also?: string[];
  always?: boolean;
  when?: boolean;
  /** More entries after its own, in groups of theirs: the inbox's open item has one ⋯ for the request and the item. */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const choice = useWhenAsksChoice(approval, agent);
  const forGood = useApproveAlways(agent);
  const spot = useRef<HTMLSpanElement>(null);
  const decides = always && approval.status === "pending" && approval.canDecide;
  const offered = decides && approveAlwaysOffered(approval);
  const why = decides && !offered ? approveAlwaysOffWhy(t, approval, forGood.name) : null;
  const changes = when && choice.shown;
  if (!offered && !why && !changes && !children) return null;
  return (
    <span ref={spot} className="ap-more">
      <MoreMenu
        disabled={forGood.busy || choice.saving}
        loading={forGood.loading}
        // First on a card's row of buttons, last on the inbox's header: the menu opens over what it is about.
        align={children ? "end" : "start"}
      >
        {(offered || why) && (
          <MenuItem
            icon={offered ? "check" : "lock"}
            disabled={!offered}
            description={why ?? approveAlwaysHint(t, approval, forGood.name)}
            onSelect={() => forGood.run(approval, also, spot.current)}
          >
            {approveAlwaysLabel(t, approval)}
          </MenuItem>
        )}
        {changes && (
          <MenuItem icon="shield" hint={choice.value} onSelect={choice.open}>
            {t("approvalsLevel.change")}
          </MenuItem>
        )}
        {children && (offered || why || changes) && <MenuSeparator />}
        {children}
      </MoreMenu>
      {changes && choice.dialog}
    </span>
  );
}

/**
 * The ⋯ at the foot of a card of several (ADR 0273, addendum of 2026-12-16), after "Aprovar tudo" and "Recusar todos":
 * "Aprovar sempre: <request>" for each kind offered there, approving the card's requests of that kind and the agent's
 * next ones (the other kinds keep waiting); faint with why when none is; and "Mudar quando perguntar".
 */
export function ApprovalGroupMore({
  items,
  agent,
  children,
}: {
  items: Approval[];
  agent: Agent | undefined;
  /** As `ApprovalMore`'s. */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { kinds, faint } = approveAlwaysKinds(items);
  const choice = useWhenAsksChoice(kinds[0]?.approval ?? faint ?? items[0], agent);
  const forGood = useApproveAlways(agent);
  const spot = useRef<HTMLSpanElement>(null);
  const why = faint ? approveAlwaysOffWhy(t, faint, forGood.name) : null;
  const own = kinds.length > 0 || Boolean(why) || choice.shown;
  if (!own && !children) return null;
  return (
    <span ref={spot} className="ap-more">
      <MoreMenu disabled={forGood.busy || choice.saving} loading={forGood.loading} align={children ? "end" : "start"}>
        {kinds.map(({ approval, also }) => (
          <MenuItem
            key={approval.id}
            icon="check"
            description={approveAlwaysSeveralHint(t, approval, also.length, forGood.name)}
            onSelect={() => forGood.run(approval, also, spot.current)}
          >
            {t("approval.valueLine", { label: approveAlwaysLabel(t, approval), value: approvalTitle(t, approval) })}
          </MenuItem>
        ))}
        {faint && why && (
          <MenuItem icon="lock" disabled description={why}>
            {approveAlwaysLabel(t, faint)}
          </MenuItem>
        )}
        {choice.shown && (
          <MenuItem icon="shield" hint={choice.value} onSelect={choice.open}>
            {t("approvalsLevel.change")}
          </MenuItem>
        )}
        {children && own && <MenuSeparator />}
        {children}
      </MoreMenu>
      {choice.shown && choice.dialog}
    </span>
  );
}

/**
 * What a yes covers besides the action, on its card and in its details: the later run of one prepared ahead, and when,
 * or the answer to someone outside that what it finds can go into.
 */
export function AheadLine({ approval, className }: { approval: Approval; className: string }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const zone = useRoutineZone(org.id, approval.routineId);
  const answers = approvalAnswersTo(t, approval);
  if (answers)
    return (
      <p className={cx(className, "ac-iconline")}>
        <Icon name="external" size={16} />
        <span>{softBreaks(answers, "@.")}</span>
      </p>
    );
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
