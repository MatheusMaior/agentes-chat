import type { Message } from "@agenteschat/client";
import { keys, useAiAccounts, useAiStatus, useAuthConfig, useMessages, useThreadMessages } from "@agenteschat/client";
import { ownsAgentAs, ownsAgentMe } from "@agenteschat/client/lib/agent-owner";
import { type FoundKey, withoutApiKeys } from "@agenteschat/client/lib/api-key-text";
import { managesAgent } from "@agenteschat/client/lib/audience";
import type { BillingHold } from "@agenteschat/client/lib/billing";
import { errorText, FIX_BRAIN_SCREEN, failedRunFix } from "@agenteschat/client/lib/errors";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  aiStateOf,
  keptCardState,
  kindOf,
  mayConnectAi,
  NO_AI,
  type NoAiCard as NoAiCardMeta,
  noAiCardOf,
  noAiLineKey,
  noAiLockedLine,
  noAiStatusKey,
  type OwnSignInElsewhere,
  opensByItself,
  ownSignInElsewhere,
  type PlanChoice,
  planLabel,
  planLineFix,
  planLineKey,
  planLinePasses,
  planOfKind,
  type RightHandPlanLine,
  type StandIn,
  signInAgainPlan,
  standInKey,
  thinkOnOwnSignIn,
} from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  Chip,
  Dialog,
  DialogFooter,
  EventPill,
  EventPillAction,
  Icon,
  InfoHint,
  Notice,
} from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { brainLinkFor, useAgentBrainOpener, useAnswerOnceConnected } from "@/components/agent-brain-opener";
import type { AgentPanelOpener } from "@/components/agent-panel-context";
import { usePlanHold } from "@/components/ai/plan-hold";
import { useOpenBilling } from "@/components/BillingLinkButton";
import { type ConnectAiRequest, useConnectAi } from "@/components/connect-ai-context";
import { useOrg } from "@/components/org-context";
import { RequestDone, RequestNote, RequestOpen } from "@/components/RequestCard";
import { TeamTemplatesDialog } from "@/components/TeamPlan";
import { useComputerEdition } from "@/components/WorkspaceComputer";
import { useDirectory } from "@/hooks/useDirectory";
import { usePaidReturn } from "@/lib/paid-return";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { useChannelEvents } from "@/realtime/context";
import "./no-ai.css";
import { lazyDialog } from "@/lib/lazy-dialog";

// The vault's form comes when a key is kept there: this card shows under messages, on the Home's first steps too.
const VaultNewDialog = lazyDialog(() => import("@/components/vault/VaultNewDialog").then((m) => m.VaultNewDialog));

/*
 * No AI connected (ADR 0061), wherever it shows: above the composer, the agent's card in the
 * conversation, a "Sem IA" chip by its name, and the check before a message with an API key goes out.
 */

/**
 * Above the composer: this DM's agent has no AI, or (anywhere with agents) the organization has none, its ⓘ saying
 * it can also be asked for in the chat. Everyone sees it; the dialog says what each person may connect. The DM's agent,
 * for who owns or manages it: its own "Who thinks", in the panel beside the conversation, on its account list
 * ("Add AI" at its foot). The right hand, or someone else's agent: Connect, which says who connects it.
 */
export function NoAiBanner({ agentIds, dmAgentId }: { agentIds: string[]; dmAgentId?: string }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const status = useAiStatus(org.id);
  const connect = useConnectAi();
  const brainOf = useAgentBrainOpener();
  const held = usePlanHold() !== null;
  // On a billing hold an AI comes after the plan: the agent's card and the hold's banner say so.
  if (!status.data || !connect || held) return null;
  if (dmAgentId) {
    if (aiStateOf(status.data, dmAgentId) !== "no_ai") return null;
    const agent = dir.agentById.get(dmAgentId);
    const name = agent?.name ?? t("channel.unknownAgent");
    const toBrain = brainOf(dmAgentId, "switch");
    return (
      <Notice
        icon="plug"
        className="noai-banner"
        title={t(noAiStatusKey(status.data, dmAgentId), agentGrammar(name))}
        action={
          mayConnectAi(agent, me.user.id, org) && (
            <Button size="sm" onClick={toBrain ?? (() => connect.open({ agentId: dmAgentId, chat: true }))}>
              {t("noAi.action")}
            </Button>
          )
        }
      />
    );
  }
  if (status.data.any || agentIds.length === 0) return null;
  const action = t("noAi.banner.orgAction");
  // The workspace has no AI at all: Connect for the whole team, whoever is in the channel (ADR 0160, "For the whole
  // team"). Only someone else's agent alone in it opens its own dialog: its "Who thinks" for who manages it, else
  // Connect, which says who connects it.
  const lone = agentIds.length === 1 ? dir.agentById.get(agentIds[0] ?? "") : undefined;
  const theirs = lone !== undefined && !ownsAgentMe(lone, me.user.id) && !isRightHand(lone);
  const toBrain = theirs ? brainOf(lone.id, "switch") : null;
  return (
    <Notice
      icon="plug"
      className="noai-banner"
      action={
        <Button size="sm" onClick={toBrain ?? (() => connect.open(theirs ? { agentId: lone.id } : {}))}>
          {action}
        </Button>
      }
    >
      {/* Asking in the chat is understood only where Jev reads the message (`ai-intent.ts`). */}
      {status.data.routing?.by === "jev" ? (
        <span className="ac-hintline">
          <b>{t("noAi.banner.org")}</b>
          {/* Named by its topic, the button's: the line beside it is a whole sentence. */}
          <InfoHint name={t("common.about", { label: action })}>{t("noAi.banner.orgHint")}</InfoHint>
        </span>
      ) : (
        <b>{t("noAi.banner.org")}</b>
      )}
    </Notice>
  );
}

/**
 * The agent's pill in the conversation (`meta.noAi`): it won't answer, waiting for the viewer with "Connect" at the
 * step the message asked for, or for whoever may connect (a quiet mark and who that is, under it). "Connect" opens, for
 * who owns or manages the agent, "Add AI" on the plan or key asked for, or its own "Who thinks", else Connect; its own
 * account signed out, the person's: that account's sign-in again. Once its agent has an AI, a decided request's pill
 * with "Answer now" (it answers by itself when connected from here).
 */
export function NoAiCard({ message }: { message: Message }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const status = useAiStatus(org.id);
  const connect = useConnectAi();
  const brainOf = useAgentBrainOpener();
  const hold = usePlanHold();
  const card = noAiCardOf(message.meta);
  useAnswerOnceConnected(message.id, card?.agentId);
  const ownSignIn = useOwnSignInOffer(card, message.id);
  if (!card) return null;
  if (card.standIn) return <StandInLine standIn={card.standIn} />;
  // Any card on a billing hold is the wall: a Connect or a key from before it leads nowhere until the plan.
  if (card.held || hold) return <KeptCard message={message} card={card} hold={hold} />;
  if (card.planLine)
    return (
      <PlanLineCard
        message={message}
        agentId={card.agentId}
        line={card.planLine}
        forUserId={card.forUserId}
        model={card.model}
        why={card.why}
        owner={card.owner}
        plan={card.plan}
      />
    );
  const agent = dir.agentById.get(card.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  // A message that asked for a key gets the key, whatever its agent was on.
  const again = card.intent === "api_key" ? null : signInAgainPlan(card, agent);
  const out = status.data?.agents.find((a) => a.agentId === card.agentId)?.signedOut;
  const signIn = again && out && !out.hold && out.ownerUserId === me.user.id ? out.accountId : undefined;
  // The computer's own sign-in isn't there: Connect opens on an account of that CLI's plan.
  const plan = card.own ? planOfKind(card.own) : again;
  const answer = connect?.answered[message.id];
  const answering = answer === "answering";
  const state = aiStateOf(status.data, card.agentId);
  const ready = state !== undefined && state !== "no_ai" && answer !== "still_missing";
  // The same people as "Continuar": who asked, the agent's owner (or who holds its owner role, ADR 0085, addendum of
  // 2026-11-21) or who manages it.
  const mayAnswer =
    card.forUserId === me.user.id ||
    (!!agent && ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id))) ||
    managesAgent(agent);
  const title = answering
    ? t("noAi.card.answering", { name })
    : ready
      ? t("noAi.card.connected", { name })
      : answer === "still_missing"
        ? t("noAi.card.stillMissing", { name })
        : t(noAiLineKey(card), { ...agentGrammar(name), computer: card.computer });
  // Its agent has an AI now (or is answering): a decided request, one pill with "Answer now" in it.
  if (ready || answering || answer === "pending")
    return (
      <RequestDone
        done
        morphKey={`noai:${message.id}`}
        label={title}
        action={
          connect && !answering && mayAnswer ? (
            <EventPillAction disabled={answer === "pending"} onClick={() => connect.answer(message.id)}>
              {t("noAi.card.answerNow")}
            </EventPillAction>
          ) : undefined
        }
      >
        {title}
      </RequestDone>
    );
  const mine = connect !== null && mayConnectAi(agent, me.user.id, org);
  // Its own account signed out, not known which here: "Who thinks" signs it in again from its first screen.
  const toBrain = brainOf(card.agentId, again ? "model" : brainLinkFor(card.intent, card.provider), message.id);
  const offer = mine ? ownSignIn.offer(plan) : null;
  return (
    <RequestOpen
      mine={mine}
      morphKey={`noai:${message.id}`}
      icon="plug"
      label={title}
      action={
        connect && mine ? (
          <>
            {offer && (
              <EventPillAction primary disabled={ownSignIn.busy} onClick={() => void ownSignIn.move(offer)}>
                {t("noAi.useOwn", { plan: planLabel(t, planOfKind(offer.kind)), computer: offer.name })}
              </EventPillAction>
            )}
            <EventPillAction
              primary={!offer}
              disabled={ownSignIn.busy}
              onClick={
                signIn
                  ? () => connect.open({ again: signIn, from: message.id })
                  : (toBrain ??
                    (() =>
                      connect.open({
                        intent: card.intent,
                        provider: card.provider,
                        agentId: card.agentId,
                        from: message.id,
                        ...(plan ? { start: plan } : {}),
                      })))
              }
            >
              {t(again ? "agentPage.work.brain.signInAgain" : "noAi.action")}
            </EventPillAction>
          </>
        ) : undefined
      }
      below={
        connect && !mine ? (
          <span>{agent ? noAiLockedLine(t, agent, dir.ownerName(agent)) : t("noAi.lockedAdmins")}</span>
        ) : undefined
      }
    >
      {title}
    </RequestOpen>
  );
}

/**
 * "Use Claude on MacBook": on a self-hosted server, the agent's owner with a computer of theirs whose Claude Code or
 * Codex is signed in moves the agent there in one click (`ownSignInElsewhere`), then it answers the message.
 */
function useOwnSignInOffer(card: NoAiCardMeta | null, messageId: string) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const connect = useConnectAi();
  const dir = useDirectory(org.id);
  const edition = useComputerEdition(org.id);
  const agent = card ? dir.agentById.get(card.agentId) : undefined;
  const asks = edition === "selfhost" && agent?.ownerUserId === me.user.id;
  const computers = useAiAccounts(org.id, asks).data?.computers;
  const [busy, setBusy] = useState(false);
  const offer = (plan: PlanChoice | null) =>
    ownSignInElsewhere({ agent, meId: me.user.id, computers, edition, kind: card?.own ?? (plan && kindOf(plan)) });
  const move = async (to: OwnSignInElsewhere) => {
    if (!card) return;
    setBusy(true);
    try {
      await thinkOnOwnSignIn(api, org.id, card.agentId, to);
      for (const key of [
        keys.aiStatus(org.id),
        keys.agentBrain(org.id, card.agentId),
        keys.computer(org.id, card.agentId),
        keys.agents(org.id),
      ])
        void qc.invalidateQueries({ queryKey: key });
      await connect?.answer(messageId);
    } catch (e) {
      toast.show(errorText(t, e), "error");
    } finally {
      setBusy(false);
    }
  };
  return { offer, move, busy };
}

/**
 * The wall (ADR 0079 §6): an agent kept the person's message for after the plan. It follows the message from there
 * (`keptCardState`): a note with the way to the plans, then one with Connect for the whole team, and once an AI is
 * there, from wherever it was connected, opening the conversation starts the answer with no click.
 */
function KeptCard({ message, card, hold }: { message: Message; card: NoAiCardMeta; hold: BillingHold | null }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const status = useAiStatus(org.id);
  const connect = useConnectAi();
  // A card in a thread is answered there.
  const channel = useMessages(org.id, message.channelId, !message.threadId).data;
  const thread = useThreadMessages(org.id, message.threadId ? message.channelId : undefined, message.threadId ?? "");
  const messages = message.threadId ? thread.data : channel;
  const billingUrl = useAuthConfig().data?.billingUrl;
  const paid = usePaidReturn(org.id, hold !== null);
  const billing = useOpenBilling(org.id, "hold");
  const [templates, setTemplates] = useState(false);
  const agent = dir.agentById.get(card.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const ai = aiStateOf(status.data, card.agentId);
  const state = keptCardState({ hold, paid, ready: ai !== undefined && ai !== "no_ai" });
  const answer = connect?.answered[message.id];
  const mayAnswer =
    card.forUserId === me.user.id ||
    (!!agent && ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id))) ||
    managesAgent(agent);
  const replied = messages?.some(
    (m) => m.author.id === card.agentId && m.createdAt > message.createdAt && !noAiCardOf(m.meta),
  );
  const asked = `${STORAGE_KEYS.noAiOpened}.answer.${message.id}`;
  const starts =
    state === "answer" && mayAnswer && replied === false && !answer && connect !== null && !sessionStore.get(asked);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `connect` changes with each answer; once per card here
  useEffect(() => {
    if (!starts) return;
    sessionStore.set(asked, "1");
    void connect?.answer(message.id);
  }, [starts, message.id]);
  // Not known yet: no moment of "Plano ativo" on a card an AI has long answered.
  if (state === "connect" && !status.data) return null;
  if (state === "answer") {
    const answering = !replied && (starts || answer === "answering" || answer === "pending");
    const title = t(answering ? "noAi.card.answering" : "noAi.card.connected", { name });
    return (
      <RequestDone
        done
        label={title}
        action={
          // The start refused, or it isn't this person's to start: never a promise with nothing behind it.
          !answering && !replied && mayAnswer && connect ? (
            <EventPillAction onClick={() => connect.answer(message.id)}>{t("noAi.card.answerNow")}</EventPillAction>
          ) : undefined
        }
      >
        {title}
      </RequestDone>
    );
  }
  if (state === "connect") {
    const mine = connect !== null && mayConnectAi(agent, me.user.id, org);
    return (
      <RequestNote
        agent={agent}
        title={t("noAi.kept.activeTitle")}
        actions={
          connect && mine ? (
            <Button size="sm" variant="primary" onClick={() => connect.open({ from: message.id })}>
              {t("noAi.action")}
            </Button>
          ) : undefined
        }
      >
        {connect && !mine ? t("noAi.lockedAdmins") : t("noAi.kept.activeLine", { name })}
      </RequestNote>
    );
  }
  const code = hold ?? "payment";
  const canPay = can(org, "manage_billing") && Boolean(billingUrl);
  // With no team yet, the way to one needs no model.
  const noTeam = state === "held" && isRightHand(agent) && can(org, "create_agents") && dir.agents.every(isRightHand);
  const pays = state === "held" && canPay;
  return (
    <>
      <RequestNote
        agent={agent}
        title={t("noAi.kept.title")}
        hint={t(code === "payment" ? "noAi.kept.plan" : "standing.billing.sub")}
        actions={
          pays || noTeam ? (
            <>
              {pays && (
                <Button size="sm" variant="primary" loading={billing.isPending} onClick={() => billing.mutate()}>
                  {t(`standing.billing.cta.${code}`)}
                </Button>
              )}
              {noTeam && (
                <Button
                  size="sm"
                  variant={pays ? "ghost" : "primary"}
                  disabled={billing.isPending}
                  onClick={() => setTemplates(true)}
                >
                  {t(modeKey(org, "teamPlan.start.templates"))}
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        {state === "held" && !canPay ? t("noAi.kept.askAdmin") : t(`noAi.kept.wait.${code}`)}
      </RequestNote>
      {noTeam && <TeamTemplatesDialog open={templates} onClose={() => setTemplates(false)} />}
    </>
  );
}

/**
 * The right hand answered with another maker's plan or the workspace's key (ADR 0137 §7, amended 2026-11-15): a quiet
 * pill under its reply saying which and why, and "See accounts", the workspace's AI accounts with their meters.
 */
function StandInLine({ standIn }: { standIn: StandIn }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  return (
    <EventPill
      className="noai-standin"
      mark={<Icon name="info" size={14} />}
      actions={
        <EventPillAction
          onClick={() =>
            void navigate({
              to: "/org/$orgId/settings/$section",
              params: { orgId: org.id, section: "usage" },
              search: { tab: "accounts" },
            })
          }
        >
          {t("chat.standIn.accounts")}
        </EventPillAction>
      }
    >
      {t(standInKey(standIn), { via: standIn.via, plan: standIn.plan })}
    </EventPill>
  );
}

/**
 * The team's right hand on a plan that can't think now (ADR 0137 §7): one waiting pill saying why, with its way out
 * (`planLineFix`: an API key, the person's own plan, or trying again; on a billing hold the wall stands in its place,
 * `KeptCard`). Once it can think again, a decided pill with "Answer now".
 */
function PlanLineCard({
  message,
  agentId,
  line,
  forUserId,
  model,
  why,
  owner,
  plan,
}: {
  message: Message;
  agentId: string;
  line: RightHandPlanLine;
  forUserId: string | null;
  model?: string;
  why?: string;
  owner?: string;
  plan?: string;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const status = useAiStatus(org.id);
  const connect = useConnectAi();
  const agent = dir.agentById.get(agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const ready = aiStateOf(status.data, agentId) === "ready" && planLinePasses(line);
  const fix = planLineFix(line, agent, me.user.id, org);
  // It can think again: a decided request, one pill with "Answer now" in it.
  if (ready)
    return (
      <RequestDone
        done
        label={t("noAi.card.connected", { name })}
        action={
          connect ? (
            <EventPillAction onClick={() => connect.answer(message.id)}>{t("noAi.card.answerNow")}</EventPillAction>
          ) : undefined
        }
      >
        {t("noAi.card.connected", { name })}
      </RequestDone>
    );
  const answer = connect?.answered[message.id];
  // The same people as the card's "Answer now": who asked, the agent's owner or who manages it.
  const retry =
    fix === "retry" &&
    connect !== null &&
    (forUserId === me.user.id ||
      (!!agent && ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id))) ||
      managesAgent(agent));
  const sentence =
    answer === "answering"
      ? t("noAi.card.answering", { name })
      : t(planLineKey(line, why), { name, model, why, owner, plan });
  const mine = connect !== null && (fix === "connectMine" || fix === "useKey" || retry);
  return (
    <RequestOpen
      mine={mine}
      icon="plug"
      label={sentence}
      action={
        retry && connect && answer !== "answering" ? (
          <EventPillAction primary disabled={answer === "pending"} onClick={() => connect.answer(message.id)}>
            {t("common.retry")}
          </EventPillAction>
        ) : // The workspace's plan serves only its owner: the person's own plan answers them (ADR 0137 §11).
        connect && fix === "connectMine" ? (
          <EventPillAction primary onClick={() => connect.open({ agentId, from: message.id })}>
            {t("rightHand.settings.connectMine")}
          </EventPillAction>
        ) : connect && fix === "useKey" ? (
          <EventPillAction
            primary
            onClick={() => connect.open({ account: true, start: "key", agentIds: [agentId], from: message.id })}
          >
            {t("noAi.rightHand.useKey")}
          </EventPillAction>
        ) : undefined
      }
      below={
        connect && fix !== "connectMine" && fix !== "useKey" && fix !== "retry" ? (
          <span>{t("noAi.lockedAdmins")}</span>
        ) : undefined
      }
    >
      {sentence}
    </RequestOpen>
  );
}

/** The one fix for a failed run that this person can make (`failedRunFix`): null when there is none for them. */
export function useFailedRunFix(code: string | undefined, agentId: string | undefined) {
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const connect = useConnectAi();
  const held = usePlanHold() !== null;
  const agent = agentId ? dir.agentById.get(agentId) : undefined;
  const fix = agentId
    ? failedRunFix(code, {
        keys: can(org, "manage_credentials") && !held,
        admin: managesAgent(agent),
        owner: ownsAgentMe(agent, me.user.id),
      })
    : null;
  return fix === "useKey" && !connect ? null : fix;
}

/**
 * Beside a failed run's reason: the one thing that fixes it, for who can do it, a key, another model or another account
 * ("Who thinks" on that screen; a key for an agent the person doesn't manage, the Connect dialog). A button, or with
 * `className` words in a line (the receipt's action under the message).
 */
export function FailedRunFix({
  code,
  agentId,
  className,
}: {
  code: string | undefined;
  agentId: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const connect = useConnectAi();
  const brainOf = useAgentBrainOpener();
  const fix = useFailedRunFix(code, agentId);
  if (fix === "useKey" && connect) {
    const open = brainOf(agentId, "key") ?? (() => connect.open({ account: true, start: "key", agentIds: [agentId] }));
    return className ? (
      <Button variant="link" className={className} onClick={open}>
        {t("noAi.rightHand.useKey")}
      </Button>
    ) : (
      <Button size="sm" onClick={open}>
        {t("noAi.rightHand.useKey")}
      </Button>
    );
  }
  if (fix === "chooseTools")
    return (
      <Link
        to="/org/$orgId/agents/$agentId"
        params={{ orgId: org.id, agentId }}
        search={{ tab: "access" }}
        className={className ?? "ac-btn ac-btn--sm"}
      >
        {t("usageCard.chooseTools")}
      </Link>
    );
  if (fix !== "changeModel" && fix !== "changeAccount") return null;
  return (
    <Link
      to="/org/$orgId/agents/$agentId"
      params={{ orgId: org.id, agentId }}
      search={{ tab: "settings", sec: "brain", brain: FIX_BRAIN_SCREEN[fix] }}
      className={className ?? "ac-btn ac-btn--sm"}
    >
      {t(`usageCard.${fix}`)}
    </Link>
  );
}

/**
 * "No AI" by an agent's name (its page, its profile card): it opens the agent's "Who thinks" on its account list for
 * who owns or manages it, else Connect.
 */
export function NoAiChip({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const status = useAiStatus(org.id);
  const connect = useConnectAi();
  const brainOf = useAgentBrainOpener();
  const held = usePlanHold() !== null;
  if (held || aiStateOf(status.data, agentId) !== "no_ai") return null;
  const chip = (
    <Chip icon="plug" tone="waiting">
      {t("noAi.chip")}
    </Chip>
  );
  if (!connect) return chip;
  return (
    <button
      type="button"
      className="noai-chip"
      onClick={brainOf(agentId, "switch") ?? (() => connect.open({ agentId }))}
    >
      {chip}
    </button>
  );
}

/**
 * The agents of `agentIds` whose own account is signed out or held by its provider (`signedOut` of their AI status), on
 * an agent's page and on its computer's: it can't think, or another account thinks for it meanwhile. Whose account it
 * is signs it in again right here, or appeals a hold; a held one's agent can be given another account, in its own "Who
 * thinks" for whoever may change it there.
 */
export function SignedOutLines({ agentIds }: { agentIds: readonly string[] }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const status = useAiStatus(org.id);
  const connect = useConnectAi();
  const brainOf = useAgentBrainOpener();
  const rows = (status.data?.agents ?? []).filter((a) => a.signedOut && agentIds.includes(a.agentId));
  if (rows.length === 0) return null;
  return (
    <>
      {rows.map(({ agentId, signedOut }) => {
        if (!signedOut) return null;
        const agent = dir.agentById.get(agentId);
        const words = { ...agentGrammar(agent?.name ?? t("channel.unknownAgent")), account: signedOut.label };
        const mine = signedOut.ownerUserId === me.user.id;
        const { hold } = signedOut;
        if (hold)
          return (
            <Notice
              key={agentId}
              icon="alert"
              className="noai-banner"
              title={signedOut.via ? t("noAi.heldVia", { ...words, via: signedOut.via }) : t("noAi.heldAccount", words)}
              action={
                <span className="ac-acts">
                  {mine && hold.appealUrl && (
                    <Button asChild size="sm">
                      <a href={hold.appealUrl} target="_blank" rel="noopener noreferrer">
                        <Icon name="external" size={14} />
                        {t("aiAccounts.held.appeal")}
                      </a>
                    </Button>
                  )}
                  {connect && mayConnectAi(agent, me.user.id, org) && (
                    <Button size="sm" onClick={brainOf(agentId, "switch") ?? (() => connect.open({ agentId }))}>
                      {t("noAi.heldSwitch")}
                    </Button>
                  )}
                </span>
              }
            />
          );
        return (
          <Notice
            key={agentId}
            icon="plug"
            className="noai-banner"
            title={
              signedOut.via
                ? t("noAi.signedOutVia", { ...words, via: signedOut.via })
                : t("noAi.signedOutAccount", words)
            }
            action={
              connect &&
              mine && (
                <Button size="sm" onClick={() => connect.open({ again: signedOut.accountId })}>
                  {t("agentPage.work.brain.signInAgain")}
                </Button>
              )
            }
          />
        );
      })}
    </>
  );
}

/**
 * "Isso parece uma chave de API": before a message with a key goes out (everyone in the chat would read it). Nothing
 * is sent until the person picks. "Salvar no Cofre" (anyone) opens the Vault's new key on it, its name guessed from
 * its shape; an AI provider's key can instead become the workspace's AI key, for who manages those.
 */
export function KeyGuardDialog({
  ask,
  onSend,
  onEdit,
  onClose,
}: {
  ask: { text: string; found: FoundKey } | null;
  onSend: () => void;
  /** The text without the key, back in the composer. */
  onEdit: (text: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const connect = useConnectAi();
  const held = usePlanHold() !== null;
  const [vault, setVault] = useState<FoundKey | null>(null);
  // The last key asked about: the dialog keeps its title and width while it animates closed.
  const last = useRef(ask);
  if (ask) last.current = ask;
  const found = last.current?.found;
  const ai = found?.ai === true && connect !== null && can(org, "manage_credentials") && !held;
  return (
    <>
      <Dialog
        open={ask !== null}
        onOpenChange={(o) => !o && onClose()}
        title={t(found?.ai ? "keyGuard.title" : "keyGuard.titleSecret")}
        closeLabel={t("common.close")}
        size={ai ? "md" : "sm"}
      >
        <DialogFooter>
          <Button variant="ghost" onClick={onSend}>
            {t("keyGuard.send")}
          </Button>
          <Button onClick={() => ask && onEdit(withoutApiKeys(ask.text))}>{t("keyGuard.remove")}</Button>
          {ai && (
            <Button
              onClick={() => {
                if (!ask) return;
                onEdit(withoutApiKeys(ask.text));
                connect.open({ account: true, start: "key", apiKey: ask.found.key });
              }}
            >
              {t("keyGuard.useAsAi")}
            </Button>
          )}
          <Button
            variant="primary"
            icon="lock"
            onClick={() => {
              if (!ask) return;
              onEdit(withoutApiKeys(ask.text));
              setVault(ask.found);
            }}
          >
            {t("keyGuard.vault")}
          </Button>
        </DialogFooter>
      </Dialog>
      {vault && (
        <Suspense fallback={null}>
          <VaultNewDialog
            canManageTeam={can(org, "manage_credentials")}
            scope="personal"
            initial={{ keyName: vault.name, secret: vault.key }}
            onClose={() => setVault(null)}
            onCreated={(item) => {
              setVault(null);
              toast.show(
                t("vault.new.saved"),
                "success",
                undefined,
                t("keyGuard.saved", { name: item.keyName ?? item.title }),
              );
            }}
          />
        </Suspense>
      )}
    </>
  );
}

/**
 * The Connect dialog opens by itself where Jev was sure the person asked to connect an AI: at that step,
 * for the message's author only, once per message in this tab, in a window they're looking at, and never
 * over another dialog. Live events only, so a reload or another tab never opens it again. For an agent the person
 * owns or manages, its own "Who thinks" opens instead in the conversation's panel (`openPanel`), as the card's
 * "Connect" does; never a page of its own by itself.
 */
export function useNoAiAutoOpen(channelId: string, enabled: boolean, openPanel: AgentPanelOpener | null) {
  const { org, me } = useOrg();
  const connect = useConnectAi();
  const brainOf = useAgentBrainOpener(openPanel);
  const qc = useQueryClient();
  const authorOf = (messageId: string) => {
    for (const [, list] of qc.getQueriesData<Message[]>({ queryKey: ["org", org.id, "channel", channelId] })) {
      const found = Array.isArray(list) ? list.find((m) => m?.id === messageId && m.author) : undefined;
      if (found) return found.author.id;
    }
    return null;
  };
  useChannelEvents(channelId, enabled && connect !== null, (event) => {
    let target: { id: string; request: ConnectAiRequest } | null = null;
    if (event.type === "message.created" && event.message) {
      const card = noAiCardOf(event.message.meta);
      if (card && card.forUserId === me.user.id && opensByItself(card)) {
        const { intent, provider, agentId } = card;
        target = { id: event.message.id, request: { intent, provider, agentId, from: event.message.id } };
      }
    } else if (event.type === "message.routed" && event.reason === NO_AI && opensByItself(event)) {
      if (authorOf(event.messageId) === me.user.id) {
        const { intent, provider, messageId } = event;
        target = { id: messageId, request: { intent, provider, from: messageId } };
      }
    }
    if (!target || !connect || document.visibilityState !== "visible") return;
    if (document.querySelector('[role="dialog"]')) return;
    const key = `${STORAGE_KEYS.noAiOpened}.${target.id}`;
    if (sessionStore.get(key)) return;
    sessionStore.set(key, "1");
    const { intent, provider, agentId, from } = target.request;
    const toBrain = openPanel ? brainOf(agentId, brainLinkFor(intent, provider), from) : null;
    if (toBrain) toBrain();
    else connect.open({ ...target.request, auto: true });
  });
}
