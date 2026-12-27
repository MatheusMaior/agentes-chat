import type { CatchUpClosed, Message } from "@agenteschat/client";
import { keys, useApi, useRetryUsageQueue, useUsageQueue } from "@agenteschat/client";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { clockAt } from "@agenteschat/client/lib/format";
import { planOfKind } from "@agenteschat/client/lib/no-ai";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import {
  answerAnywayOpen,
  mayAnswerAnyway,
  mayContinueUsage,
  planLimitNote,
  type UsagePauseCard,
  type UsageWait,
  usageCheckedText,
  usagePauseText,
  usageWaitFix,
  usageWaitTitle,
} from "@agenteschat/client/lib/usage-pause";
import { EventPillAction, Locked, MenuItem, useNow } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ButtonHTMLAttributes, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConnectAi } from "@/components/connect-ai-context";
import { useOrg } from "@/components/org-context";
import { RequestDone, RequestOpen } from "@/components/RequestCard";
import { useStopRoutine } from "@/components/StopRoutineDialog";
import { SeeUsageQueue, UsageQueueDialog } from "@/components/UsageQueue";
import { useWhoThinks } from "@/components/who-thinks-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

/**
 * A minor action under a note or in a queue row ("Não rodar", "Responder mesmo assim", "Ver fila"): words only, in the
 * agent's color, lined up with the text above. Greyed with its reason in `title` when the viewer may not press it.
 */
export function TextAction({
  pending,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { pending?: boolean }) {
  return (
    <button
      type="button"
      className="cq-link"
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      {...rest}
    />
  );
}

/**
 * "Don't run it" on what waits for a plan's or budget's limit: cancels the run (`cancelRun`), so nothing runs when the
 * limit is back. For the person behind it, the agent's owner and admins; anyone else sees it greyed. The agent's
 * status and its queue follow.
 */
export function useDontRun(runId: string | null) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const run = async () => {
    if (!runId) return;
    setPending(true);
    try {
      await api.agents.cancelRun(org.id, runId);
      toast.show(t("usageCard.canceled"));
    } catch (error) {
      toast.show(errorText(t, error), "error");
    } finally {
      setPending(false);
      void qc.invalidateQueries({ queryKey: keys.agentStatus(org.id) });
    }
  };
  return { run, pending };
}

export function DontRunButton({
  runId,
  may,
  count = 1,
  state,
  routine,
}: {
  runId: string | null;
  may: boolean;
  count?: number;
  /** A card that locks its other buttons on it keeps the state itself. */
  state?: ReturnType<typeof useDontRun>;
  /** The run is this routine's: it asks first, as every stop of one does. */
  routine?: { title: string | null; agentId: string };
}) {
  const { t } = useTranslation();
  const own = useDontRun(runId);
  const dontRun = state ?? own;
  const { askStop, dialog } = useStopRoutine();
  if (!runId) return null;
  return (
    <>
      <TextAction
        pending={dontRun.pending}
        disabled={!may}
        title={t(may ? "usageCard.dontRunHint" : "usageCard.dontRunForbidden")}
        onClick={routine ? () => askStop({ ...routine, atLimit: true, onStop: dontRun.run }) : dontRun.run}
      >
        {count > 1 ? t("usageCard.dontRunThese", { count }) : t("usageCard.dontRun")}
      </TextAction>
      {dialog}
    </>
  );
}

/**
 * Under an agent's "I'll answer when the plan resets", one waiting pill: the waiting square and who waits until when
 * ("Ada volta às 9:00"), everything else behind its ⋯: "Tentar agora" at a plan's limit, the way out for whoever may
 * take it (`usageWaitFix`: another account of its AI or another AI it has, another model, a higher budget), "Ver fila"
 * and "Não rodar". When the plan was last read shows on hover.
 */
export function UsageWaitCancel({ message, wait }: { message: Message; wait: UsageWait }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const agentId = message.author.id ?? "";
  const agent = dir.agentById.get(agentId);
  // Its owner: the person, or whoever holds the role that answers for it (ADR 0085, addendum of 2026-11-21).
  const owns = !!agent && ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id));
  const admin = managesAgent(agent);
  const fix = usageWaitFix(message.meta, { admin, owner: owns });
  const may = mayContinueUsage(wait, me.user.id, owns ? me.user.id : null, admin);
  const dontRun = useDontRun(wait.runId);
  const toast = useToast();
  const retry = useRetryUsageQueue(org.id, agentId);
  // Refused again it looks as before, so the toast says the press was heard; not tried at all, the error says why.
  const tryNow = async () => {
    try {
      const { resumed } = await retry.mutateAsync();
      if (resumed > 0) toast.show(t("usageCard.trying"));
    } catch (error) {
      toast.show(errorText(t, error), "error");
    }
  };
  const now = useNow(60_000);
  const atPlanLimit = planLimitNote(message.meta);
  const queue = useUsageQueue(org.id, agentId, atPlanLimit);
  const [queueOpen, setQueueOpen] = useState(false);
  const connect = useConnectAi();
  const thinks = useWhoThinks();
  const navigate = useNavigate();
  const sentence = usageWaitTitle(
    t,
    i18n.language,
    message.meta,
    wait,
    agent?.name ?? t("channel.unknownAgent"),
    new Date(now),
  );
  // At a plan's limit, one more AI for it, on that plan's sign-in when it is Claude's or ChatGPT's.
  const brain = agent?.brain;
  const plan = !brain?.provider && (brain?.kind === "claude_code" || brain?.kind === "codex") ? brain.kind : null;
  const addAi = connect && agent && !isRightHand(agent);
  const onFix = !fix
    ? null
    : fix === "addAccount"
      ? addAi
        ? () => connect.open({ account: true, agentIds: [agentId], ...(plan ? { start: planOfKind(plan) } : {}) })
        : null
      : fix === "changeModel"
        ? () => thinks?.open(agentId)
        : () =>
            void navigate({
              to: "/org/$orgId/agents/$agentId",
              params: { orgId: org.id, agentId },
              search: { tab: "settings", sec: "budget" },
            });
  return (
    <>
      <RequestOpen
        mine={!!onFix}
        icon="square"
        label={sentence}
        title={usageCheckedText(t, message.meta, queue.data?.checkedAt, now) ?? undefined}
        menu={
          <>
            {may && atPlanLimit && (
              <MenuItem disabled={retry.isPending || dontRun.pending} onSelect={() => void tryNow()}>
                {t("usageCard.tryNow")}
              </MenuItem>
            )}
            {fix && onFix && <MenuItem onSelect={onFix}>{t(`usageCard.${fix}`)}</MenuItem>}
            {fix === "addAccount" && thinks && (
              <MenuItem onSelect={() => thinks.open(agentId)}>{t("usageCard.chooseBrain")}</MenuItem>
            )}
            {agentId && <MenuItem onSelect={() => setQueueOpen(true)}>{t("queue.see")}</MenuItem>}
            {may && wait.runId && (
              <MenuItem disabled={retry.isPending || dontRun.pending} onSelect={() => void dontRun.run()}>
                {wait.count > 1 ? t("usageCard.dontRunThese", { count: wait.count }) : t("usageCard.dontRun")}
              </MenuItem>
            )}
          </>
        }
      >
        {sentence}
      </RequestOpen>
      {queueOpen && <UsageQueueDialog agentId={agentId} open={queueOpen} onOpenChange={setQueueOpen} />}
    </>
  );
}

/**
 * "Responder mesmo assim" on a catch-up skipped as already handled (ADR 0136): the agent answers now, reading what was
 * posted since. Anyone who asked in it, the agent's owner and admins, for a week; anyone else sees it greyed.
 */
export function AnswerAnywayButton({
  runId,
  agentId,
  closed,
}: {
  runId: string;
  agentId: string | null;
  closed: CatchUpClosed;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const agent = dir.agentById.get(agentId ?? "");
  const owns = !!agent && ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id));
  const may = mayAnswerAnyway(closed, me.user.id, owns ? me.user.id : null, managesAgent(agent));
  if (!answerAnywayOpen(closed)) return null;
  return (
    <TextAction
      pending={pending}
      disabled={!may}
      title={t(may ? "usageCard.answerAnywayHint" : "usageCard.answerAnywayForbidden")}
      onClick={async () => {
        setPending(true);
        try {
          await api.agents.continueRun(org.id, runId);
        } catch (error) {
          toast.show(errorText(t, error), "error");
        } finally {
          setPending(false);
          void qc.invalidateQueries({ queryKey: keys.agentStatus(org.id) });
        }
      }}
    >
      {t("usageCard.answerAnyway")}
    </TextAction>
  );
}

/** Under a skipped catch-up's note: "Responder mesmo assim" until someone presses it, and "Ver fila" (on the skips). */
export function UsageWaitClosed({ message, wait }: { message: Message; wait: UsageWait & { closed: CatchUpClosed } }) {
  return (
    <span className="cq__acts">
      {!wait.continuedByUserId && (
        <AnswerAnywayButton runId={wait.runId} agentId={message.author.id ?? null} closed={wait.closed} />
      )}
      {message.author.id && <SeeUsageQueue agentId={message.author.id} tab="skipped" />}
    </span>
  );
}

/**
 * Long work paused near its plan's or budget's limit (ADR 0118), in place of its text, as a waiting pill: when it
 * picks up by itself under it, and "Continue now" (primary) for the person behind the work, the agent's owner and
 * admins, "Don't run it" behind its ⋯. Anyone else sees "Continue now" greyed, with who may press it. Continued, resumed, ended or
 * canceled, it turns into a decided pill saying so.
 */
export function UsagePauseCardView({ message, card }: { message: Message; card: UsagePauseCard }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const api = useApi();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const dontRun = useDontRun(card.runId);
  const agent = dir.agentById.get(card.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const { title, line } = usagePauseText(t, i18n.language, card, name);
  const owns = !!agent && ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id));
  const may = mayContinueUsage(card, me.user.id, owns ? me.user.id : null, managesAgent(agent));
  const by = card.continuedByUserId;
  const time = card.continuedAt ? clockAt(i18n.language, card.continuedAt) : "";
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
  if (card.state === "continued" && by)
    return (
      <RequestDone done label={title}>
        {by === me.user.id
          ? t("stretchCard.continuedByYou", { time })
          : t("stretchCard.continued", { name: dir.memberById.get(by)?.name ?? t("channel.unknownPerson"), time })}
      </RequestDone>
    );
  if (card.state === "resumed" || card.state === "ended" || card.state === "canceled")
    return (
      <RequestDone done={card.state === "resumed"} label={title}>
        {t(`usageCard.${card.state}`, { agent: name })}
      </RequestDone>
    );
  return (
    <RequestOpen
      mine={may}
      icon="pause"
      label={title}
      action={
        <Locked when={pending || dontRun.pending}>
          <EventPillAction
            primary={may}
            disabled={!may}
            title={
              may ? t(card.source === "budget" ? "usageCard.hintBudget" : "usageCard.hint") : t("usageCard.forbidden")
            }
            onClick={go}
          >
            {t("usageCard.continue")}
          </EventPillAction>
        </Locked>
      }
      menu={
        may && card.runId ? (
          <MenuItem disabled={pending || dontRun.pending} onSelect={() => void dontRun.run()}>
            {t("usageCard.dontRun")}
          </MenuItem>
        ) : undefined
      }
      below={
        <>
          <span>{line}</span>
          {!may && <span>{t("usageCard.forbidden")}</span>}
        </>
      }
    >
      {title}
    </RequestOpen>
  );
}
