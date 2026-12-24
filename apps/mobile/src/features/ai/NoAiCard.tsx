import {
  type Message,
  keys as queryKeys,
  useAiAccounts,
  useAiStatus,
  useApi,
  useMessages,
  useThreadMessages,
} from "@agenteschat/client";
import { managesAgent } from "@agenteschat/client/lib/audience";
import type { BillingHold } from "@agenteschat/client/lib/billing";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  aiStateOf,
  keptCardState,
  kindOf,
  mayConnectAi,
  type NoAiCard as NoAiCardMeta,
  noAiCardOf,
  noAiLineKey,
  noAiLockedLine,
  type OwnSignInElsewhere,
  ownSignInElsewhere,
  planLabel,
  planLineFix,
  planLineKey,
  planLinePasses,
  planOfKind,
  type StandIn,
  signInAgainPlan,
  standInKey,
  thinkOnOwnSignIn,
} from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { paysHere } from "@/lib/store";
import { useOrg } from "@/providers/org";
import { Button, EventPill, EventPillAction, EventPillText, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { AskButtons, AskDone, AskFoot, AskNote, AskWaiting } from "../chat/asks";
import { openTeamTemplates } from "../right-hand/TeamTemplates";
import { useFailed } from "../routines/hooks";
import { useDirectory, useEdition, useMeId, useOwnerRoles } from "../shared/hooks";
import { ownerNameIn, ownsIn } from "../shared/owner";
import { type ConnectAiAsk, connectAiStartHref } from "./connect-flow";
import { usePlanHold } from "./parts";

type Answer = "pending" | "answering" | "still_missing";

/**
 * Opens "Conectar uma IA" (the web's `connect.open`), the one flow every door that adds an AI goes through: for the
 * agent, the plan, the key or the sign-in in `request` (`ConnectAiAsk`), else for whoever of the team waits for one.
 */
export const openConnectAi = (request: ConnectAiAsk = {}) => router.push(connectAiStartHref(request) as never);

/**
 * The right hand answered with another maker's plan or the workspace's key (ADR 0137 §7, amended 2026-11-15), as the
 * web's: a quiet pill saying which and why, and "See accounts", the workspace's AI accounts.
 */
function StandInLine({ standIn }: { standIn: StandIn }) {
  const { t } = useTranslation();
  return (
    <EventPill
      mark="info"
      actions={
        <EventPillAction label={t("chat.standIn.accounts")} onPress={() => router.push("/ai-accounts" as never)} />
      }
    >
      {t(standInKey(standIn), { via: standIn.via, plan: standIn.plan })}
    </EventPill>
  );
}

/**
 * The web's no-AI request under an agent's "I have no AI" reply (`meta.noAi`), as a waiting pill: Connect (tinted, for
 * who may connect) opens the key sheet; anyone else reads who can. Once the agent has an AI, a decided request's pill
 * with "Answer now" has it answer what it couldn't (who asked, its owner or an admin).
 */
export function NoAiCard({ message: m }: { message: Message }) {
  const { t } = useTranslation();
  const api = useApi();
  const { orgId, org } = useOrg();
  const dir = useDirectory();
  const status = useAiStatus(orgId);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const meId = useMeId();
  const roles = useOwnerRoles();
  const hold = usePlanHold(orgId, org);
  const failed = useFailed();
  // On a self-hosted server, the agent's owner may move it to a computer of theirs whose Claude Code or Codex is
  // signed in, in one press (`ownSignInElsewhere`), as on the web.
  const qc = useQueryClient();
  const edition = useEdition();
  const ownerId = dir.agentById.get(noAiCardOf(m.meta)?.agentId ?? "")?.ownerUserId;
  const computers = useAiAccounts(orgId, edition === "selfhost" && !!ownerId && ownerId === meId).data?.computers;
  const [moving, setMoving] = useState(false);
  const card = noAiCardOf(m.meta);
  if (!card || m.author.type !== "agent") return null;
  if (card.standIn) return <StandInLine standIn={card.standIn} />;
  // Any card on a billing hold is the wall: a Connect or a key from before it leads nowhere until the plan.
  if (card.held || hold) return <KeptCard message={m} card={card} hold={hold} />;
  const agent = dir.agentById.get(card.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  // A message that asked for a key gets the key, whatever its agent was on.
  const again = card.intent === "api_key" ? null : signInAgainPlan(card, agent);
  const out = status.data?.agents.find((a) => a.agentId === card.agentId)?.signedOut;
  const signIn = again && out && !out.hold && out.ownerUserId === meId ? out.accountId : undefined;
  // The computer's own sign-in isn't there: Conectar opens on an account of that CLI's plan.
  const plan = card.own ? planOfKind(card.own) : again;
  const state = aiStateOf(status.data, card.agentId);
  const ready = state !== undefined && state !== "no_ai" && answer !== "still_missing";
  // Who asked, its owner (or one who holds the role that answers for it, ADR 0085, addendum of 2026-11-21) or an admin.
  const mayAnswer = card.forUserId === meId || ownsIn(dir.memberById, meId, agent) || managesAgent(agent);
  const answering = answer === "answering";
  // The team's right hand on a plan that can't think now (ADR 0137 §7): one plain line, and the way to an API key.
  const planLine = card.planLine && !(planLinePasses(card.planLine) && state === "ready") ? card.planLine : null;
  const mayConnect = mayConnectAi(agent, meId, org);
  const fix = planLine ? planLineFix(planLine, agent, meId, org) : null;
  const locked = (
    <EventPillText>
      <Text variant="footnote" tone="muted">
        {!planLine && agent
          ? noAiLockedLine(t, agent, ownerNameIn(agent, dir.memberById, roles))
          : t("noAi.lockedAdmins")}
      </Text>
    </EventPillText>
  );
  const title = answering
    ? t("noAi.card.answering", { name })
    : planLine
      ? t(planLineKey(planLine, card.why), {
          name,
          model: card.model,
          why: card.why,
          owner: card.owner,
          plan: card.plan,
        })
      : ready
        ? t("noAi.card.connected", { name })
        : answer === "still_missing"
          ? t("noAi.card.stillMissing", { name })
          : t(noAiLineKey(card), { ...agentGrammar(name), computer: card.computer });
  const answerNow = async () => {
    setAnswer("pending");
    try {
      await api.chat.answerNow(orgId, m.id);
      setAnswer("answering");
    } catch (error) {
      const code = (error as { code?: string }).code;
      // Still no AI: the pill says so. Anything else failed: the toast says why, and "Answer now" is back.
      if (code !== "ai.still_missing") failed(error);
      setAnswer(code === "ai.still_missing" ? "still_missing" : null);
    }
  };
  const offer =
    mayConnect && !planLine
      ? ownSignInElsewhere({ agent, meId, computers, edition, kind: card.own ?? (plan && kindOf(plan)) })
      : null;
  const moveToOwn = async (to: OwnSignInElsewhere) => {
    setMoving(true);
    try {
      await thinkOnOwnSignIn(api, orgId, card.agentId, to);
      for (const key of [
        queryKeys.aiStatus(orgId),
        queryKeys.agentBrain(orgId, card.agentId),
        queryKeys.computer(orgId, card.agentId),
        queryKeys.agents(orgId),
      ])
        void qc.invalidateQueries({ queryKey: key });
      await answerNow();
    } catch (error) {
      failed(error);
    } finally {
      setMoving(false);
    }
  };
  // Its agent has an AI now (or is answering): a decided request, one pill with "Answer now" in it.
  if (answering || (!planLine && (ready || answer === "pending")))
    return (
      <AskDone
        done
        words={title}
        actions={
          !answering && mayAnswer ? (
            <EventPillAction
              key="answer"
              label={t("noAi.card.answerNow")}
              loading={answer === "pending"}
              onPress={() => void answerNow()}
            />
          ) : null
        }
      />
    );
  // Still waiting for an AI: the waiting pill, Connect (or the plan's fix) tinted for who may press it, at the step the
  // card asked for: a key on the key's page, a plan on its sign-in, their own account signed out on signing it in again.
  const action = planLine ? (
    fix === "retry" ? (
      mayAnswer ? (
        <EventPillAction
          key="retry"
          primary
          label={t("common.retry")}
          loading={answer === "pending"}
          onPress={() => void answerNow()}
        />
      ) : null
    ) : fix ? (
      <EventPillAction
        key="connect"
        primary
        label={t(fix === "connectMine" ? "connectAi.title.any" : "noAi.rightHand.useKey")}
        onPress={() =>
          openConnectAi({
            from: m.id,
            agentId: card.agentId,
            ...(fix === "connectMine" ? {} : { intent: "api_key" }),
          })
        }
      />
    ) : null
  ) : mayConnect ? (
    <EventPillAction
      key="connect"
      primary={!offer}
      disabled={moving}
      label={t(again ? "agentPage.work.brain.signInAgain" : "connectAi.title.any")}
      onPress={() =>
        openConnectAi(
          signIn
            ? { again: signIn, from: m.id }
            : {
                from: m.id,
                intent: card.intent,
                provider: card.provider,
                agentId: card.agentId,
                ...(plan ? { plan } : {}),
              },
        )
      }
    />
  ) : null;
  const ownAction = offer ? (
    <EventPillAction
      key="own"
      primary
      loading={moving}
      label={t("noAi.useOwn", { plan: planLabel(t, planOfKind(offer.kind)), computer: offer.name })}
      onPress={() => void moveToOwn(offer)}
    />
  ) : null;
  return (
    <AskWaiting
      forMe={action !== null}
      mark="bolt"
      words={title}
      actions={ownAction ? [ownAction, action] : action}
      below={action || fix === "retry" ? null : locked}
    />
  );
}

/**
 * The web's wall (ADR 0079 §6): the agent kept the message for after the plan, as a note in words only, since paying
 * has no button or link here (`keptCardState`). Once an AI is there, opening the conversation starts the answer.
 */
function KeptCard({ message: m, card, hold }: { message: Message; card: NoAiCardMeta; hold: BillingHold | null }) {
  const { t } = useTranslation();
  const api = useApi();
  const { orgId, org } = useOrg();
  const dir = useDirectory();
  const status = useAiStatus(orgId);
  const meId = useMeId();
  // A card in a thread is answered there.
  const channel = useMessages(orgId, m.channelId, !m.threadId).data;
  const thread = useThreadMessages(orgId, m.threadId ? m.channelId : undefined, m.threadId ?? "");
  const messages = m.threadId ? thread.data : channel;
  const started = useRef(false);
  const failed = useFailed();
  const [answer, setAnswer] = useState<Answer | null>(null);
  const agent = dir.agentById.get(card.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const ai = aiStateOf(status.data, card.agentId);
  const state = keptCardState({ hold, paid: false, ready: ai !== undefined && ai !== "no_ai" });
  // Who asked, its owner (or one who holds the role that answers for it, ADR 0085, addendum of 2026-11-21) or an admin.
  const mayAnswer = card.forUserId === meId || ownsIn(dir.memberById, meId, agent) || managesAgent(agent);
  const replied = messages?.some(
    (x) => x.author.id === card.agentId && x.createdAt > m.createdAt && !noAiCardOf(x.meta),
  );
  /** `tapped`: the person pressed "Answer now", so a refusal says why; the start on opening fails quietly. */
  const start = (tapped: boolean) => {
    setAnswer("pending");
    api.chat.answerNow(orgId, m.id).then(
      () => setAnswer("answering"),
      (error: unknown) => {
        if (tapped) failed(error);
        setAnswer(null);
      },
    );
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per card here
  useEffect(() => {
    if (state !== "answer" || !mayAnswer || replied !== false || started.current) return;
    started.current = true;
    start(false);
  }, [state, mayAnswer, replied]);
  const answering = !replied && answer !== null;
  // Not known yet: no moment of "Plano ativo" on a card an AI has long answered.
  if (state === "connect" && !status.data) return null;
  const code = hold ?? "payment";
  // With no team yet, the way to one needs no model.
  const noTeam = isRightHand(agent) && can(org, "create_agents") && dir.agents.every(isRightHand);
  if (state === "answer") {
    const title = t(answering ? "noAi.card.answering" : "noAi.card.connected", { name });
    return (
      <AskDone
        done
        words={title}
        actions={
          // The start refused: never a promise with nothing behind it.
          !answering && !replied && mayAnswer ? (
            <EventPillAction key="answer" label={t("noAi.card.answerNow")} onPress={() => start(true)} />
          ) : null
        }
      />
    );
  }
  if (state === "connect") {
    const mine = mayConnectAi(agent, meId, org);
    return (
      <AskNote
        agentId={card.agentId}
        title={t("noAi.kept.activeTitle")}
        text={mine ? t("noAi.kept.activeLine", { name }) : t("noAi.lockedAdmins")}
        foot={
          mine ? (
            <AskFoot>
              <AskButtons
                primary={
                  <Button
                    variant="primary"
                    size="card"
                    wide
                    label={t("connectAi.title.any")}
                    onPress={() => openConnectAi({ from: m.id })}
                  />
                }
              />
            </AskFoot>
          ) : null
        }
      />
    );
  }
  // Paying has no button here: the sentence says where, or who can.
  return (
    <AskNote
      agentId={card.agentId}
      title={t("noAi.kept.title")}
      hint={t(code === "payment" ? "noAi.kept.plan" : "standing.billing.sub")}
      text={
        paysHere(can(org, "manage_billing"))
          ? t("common.joinSentences", { a: t(`noAi.kept.wait.${code}`), b: t("connectAi.billingWeb") })
          : t("noAi.kept.askAdmin")
      }
      foot={
        state === "held" && noTeam ? (
          <AskFoot>
            <AskButtons
              primary={
                <Button
                  variant="primary"
                  size="card"
                  wide
                  label={t(modeKey(org, "teamPlan.start.templates"))}
                  onPress={() => openTeamTemplates()}
                />
              }
            />
          </AskFoot>
        ) : null
      }
    />
  );
}
