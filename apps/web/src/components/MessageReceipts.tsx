import type { DecidedBy, Message, SteerState } from "@agenteschat/client";
import {
  type MessageReceipt,
  type ReceiptPhase,
  type ReceiptView,
  receiptTicks,
  receiptView,
  steerWords,
  useAiStatus,
  useApi,
  useReactions,
  useSteerState,
} from "@agenteschat/client";
import { errorText, PLAN_NO_ACCESS, planLinkOf, runErrorText, runFailureParts } from "@agenteschat/client/lib/errors";
import { joinNames, sentAtLine } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { receiptBesideWork } from "@agenteschat/client/lib/long-work";
import { mayConnectAi, noAiReceiptLine, plansNotYoursOf } from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { retryAnswer } from "@agenteschat/client/lib/retry-answer";
import { deciderOf, everyoneLineOf } from "@agenteschat/client/lib/routing";
import { AvatarStack, Button, HintLine, Icon, type IconName, PixelSpinner, Popover } from "@agenteschat/ui";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar, AgentAvatar } from "@/components/AgentAvatar";
import { brainLinkFor, useAgentBrainOpener, useAnswerOnceConnected } from "@/components/agent-brain-opener";
import { usePlanHold } from "@/components/ai/plan-hold";
import { useOpenBilling } from "@/components/BillingLinkButton";
import { FanOutStrip } from "@/components/ComputerQueue";
import { useConnectAi } from "@/components/connect-ai-context";
import { HelpLink } from "@/components/HelpLink";
import { FailedRunFix, useFailedRunFix } from "@/components/NoAi";
import { ReportProblem, useProblemReports } from "@/components/ReportProblem";
import { useDirectory } from "@/hooks/useDirectory";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { useLive } from "@/realtime/context";
import { CallAgentMenu, useChannelActions } from "./channel-actions";
import { useOrg } from "./org-context";

const TICK_ICON = { clock: "waiting", check: "check", checks: "checks" } as const satisfies Record<string, IconName>;

/** Which icon the receipt shows: alert for a failure, else its ticks (`receiptTicks`). */
export function receiptIcon(view: ReceiptView, receipt: MessageReceipt | undefined): IconName {
  const kind = view.status?.kind;
  if (kind === "failed" || kind === "no_ai") return "alert";
  return TICK_ICON[receiptTicks(receipt)];
}

/** A rule's line leads with what it follows: the reply, the one person with the agent, the talk. */
const RULE_ICON: Record<Exclude<Extract<DecidedBy, { step: "rule" }>["rule"], "alone">, IconName> = {
  reply: "reply",
  only_agent: "person",
  follow_up: "thread",
  default: "check",
};

/** A dot and the action after it: one piece, which wraps whole. */
function ReceiptAction({ children }: { children: ReactNode }) {
  return (
    <span className="ac-receipt__then">
      <span className="ac-receipt__dot" aria-hidden="true">
        ·
      </span>
      {children}
    </span>
  );
}

/** The hold's way to the plans, on a kept message's line. */
function ReceiptPlanAction() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const open = useOpenBilling(org.id, "hold");
  return (
    <ReceiptAction>
      <Button variant="bare" className="ac-receipt__action" disabled={open.isPending} onClick={() => open.mutate()}>
        {t("standing.billing.cta.payment")}
      </Button>
    </ReceiptAction>
  );
}

/**
 * A channel message kept on a hold, once the plan and an AI are here: its author opening the conversation routes it,
 * once per tab, with "Responder agora" if that was refused. Until then, or anyone else's, the line as usual.
 */
function KeptAnswer({ message, kept, children }: { message: Message; kept: boolean; children: ReactNode }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const connect = useConnectAi();
  const ready = useAiStatus(org.id).data?.any === true;
  const starts = kept && ready && connect !== null && message.author.id === me.user.id;
  const answer = connect?.answered[message.id];
  // biome-ignore lint/correctness/useExhaustiveDependencies: `connect` changes with each answer; once per message here
  useEffect(() => {
    if (!starts) return;
    const key = `${STORAGE_KEYS.noAiOpened}.answer.${message.id}`;
    if (sessionStore.get(key)) return;
    sessionStore.set(key, "1");
    void connect?.answer(message.id);
  }, [starts, message.id]);
  if (!starts) return children;
  return (
    <span className="ac-receipt__words">
      {answer === "pending" || answer === "answering" ? (
        <span>{t("receipts.picking")}</span>
      ) : (
        <Button variant="bare" className="ac-receipt__action" onClick={() => void connect?.answer(message.id)}>
          {t("noAi.card.answerNow")}
        </Button>
      )}
    </span>
  );
}

/**
 * What became of a message sent into a task at work: the double check every read message has once it was read (who
 * read it is in the mark's description and its popover, never a face in the bubble), else the bolt when it stopped to
 * read, a check once handed over, the clock while an approval holds it. One that waits for the next pause wears no
 * mark (`MessageReceipts`).
 */
function SteerMark({ steer, size }: { steer: SteerState; size?: 14 }) {
  if (steer.state === "read" || steer.state === "resolved") return <Icon name="checks" size={size} />;
  return <Icon name={steer.state === "now" ? "bolt" : steer.state === "delivered" ? "check" : "waiting"} size={size} />;
}

/**
 * A person's message's receipt (and an agent's that mentions agents: whom it handed work to, and "Só mencionado"
 * with "Chamar um agente" for one it only mentioned, ADR 0089): a small muted mark at the end of its first line, or of
 * the time's line under my own turn (`part="check"`), never a line of its own, so it never changes the message's
 * height or the room before the next one. Clicking or focusing it opens a popover with each agent and its status, and
 * the rule that picked them. The mark is the clock, one tick or two (`receiptTicks`). While the author's own plan
 * picks, and when no agent will answer or every one it was for passed (an agent's reaction counts as acting), "Chamar
 * um agente" is in its popover: never a line in the timeline, which read as wrong beside an agent's reaction. A
 * message sent into a task at work wears what became of it there instead of the check ("Ada leu" is the double check,
 * said in its description), the words said to screen readers as they change. Words only for what you can act on (a
 * failure, no AI connected) or what nobody can (the AI provider is down, it retries by itself; the plan or budget has to renew): then the whole
 * receipt is a line under the message (`part="line"`), so the text still follows the name.
 */
export function MessageReceipts({
  message,
  part,
  reportedFailures,
}: {
  message: Message;
  part: "check" | "line";
  reportedFailures?: ReadonlySet<string> | undefined;
}) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const actions = useChannelActions();
  const receipt = receiptBesideWork(
    useLive((s) => s.receipts[message.id]),
    reportedFailures,
  );
  const steer = useSteerState(org.id, message.channelId, part === "check" ? message.id : "");
  // Waiting for the agent's next pause: no mark at all. It was sent, and a spinner or a clock beside its time reads as
  // a message that never arrived; the agent's row says when it reads it.
  const waits = steer?.state === "waiting";
  const steerName = steer ? dir.agentById.get(steer.agentId)?.name : undefined;
  const steered = steer && steerName ? steer : null;
  const view = receiptView(receipt);
  const status = view.status;
  // "Tentar de novo" answers my message again: never an agent's.
  const worded =
    status?.kind === "outage" ||
    status?.kind === "queued" ||
    status?.kind === "away" ||
    status?.kind === "offline" ||
    status?.kind === "reconnecting" ||
    status?.kind === "plan" ||
    status?.kind === "budget" ||
    status?.kind === "no_ai" ||
    status?.kind === "platform_cap" ||
    (status?.kind === "failed" && actions !== null && message.author.type === "person");
  // An agent's message that called several: one strip says where each stands once they start (`fanShows`).
  const fanned = part === "line" && message.author.type === "agent" && message.mentionedAgentIds.length > 1;
  const everyoneRow =
    part === "line" && message.meta?.everyoneShape ? <EveryoneLine message={message} view={view} /> : null;
  // The mark stays where a line says the rest (a failure, no AI): what became of it in the task is its own news.
  if (part === "line" ? !worded && !fanned : waits || (worded && !steered)) return everyoneRow || null;
  const marked = view.seen.length > 0 || view.picking === true || steered !== null;
  if (!marked && status?.kind !== "no_ai" && status?.kind !== "platform_cap") return everyoneRow || null;

  if (fanned && !worded) return <FanOutStrip message={message} />;

  // Each message mounts both parts. Only a receipt with something to show needs the queries behind its actions.
  const props = { message, receipt, view, part, steered, marked };
  const words =
    status?.kind === "no_ai" ? <NoAiReceipt {...props} agents={status.agents} /> : <ShownReceipt {...props} />;
  if (fanned) return <FanOutStrip message={message} otherwise={words} />;
  return everyoneRow ? (
    <>
      {words}
      {everyoneRow}
    </>
  ) : (
    words
  );
}

interface ReceiptProps {
  message: Message;
  receipt: MessageReceipt | undefined;
  view: ReceiptView;
}

interface ShownProps extends ReceiptProps {
  steered: SteerState | null;
  part: "check" | "line";
  marked: boolean;
}

function useReceiptWords() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const name = (id: string) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent");
  return { t, i18n, org, me, dir, name };
}

/** A mention of everyone one agent answered for all: one quiet line under it, never one reply each. */
function EveryoneLine({ message, view }: { message: Message; view: ReceiptView }) {
  const { t, name } = useReceiptWords();
  const everyone = everyoneLineOf(t, message.meta, view, { agent: name });
  if (!everyone) return null;
  return (
    <div className="ac-receipt ac-receipt--everyone">
      <AvatarStack aria-hidden="true">
        {everyone.faces.slice(0, 5).map((id) => (
          <AgentAvatar key={id} agentId={id} size="xs" name={name(id)} />
        ))}
      </AvatarStack>
      <span className="ac-receipt__words">
        <HintLine name={t("common.about", { label: t("receipts.everyone.who") })} hint={everyone.hint}>
          {everyone.text}
        </HintLine>
      </span>
    </div>
  );
}

function NoAiReceipt({ agents, ...props }: ShownProps & { agents: string[] }) {
  const { message, receipt } = props;
  const { t, org, me, dir, name } = useReceiptWords();
  const connect = useConnectAi();
  const held = usePlanHold() !== null;
  const aiStatus = useAiStatus(org.id).data;
  // The one agent with no AI it waited on: Connect opens that agent's "Who thinks", and the message is answered once it
  // thinks.
  const only = agents.length === 1 ? agents[0] : undefined;
  const brainOf = useAgentBrainOpener();
  useAnswerOnceConnected(message.id, only);
  const mayConnect = mayConnectAi(only ? dir.agentById.get(only) : null, me.user.id, org);
  // Every plan here serves only someone else: the agent's card has the way out, so the line only says whose.
  const notYours = plansNotYoursOf(aiStatus, only);
  // What is really in the way, when its run said (a plan it has that can't think now, its CLI missing…).
  const noAiLine = only ? noAiReceiptLine(receipt?.failures?.[only]) : null;
  const noAiText = notYours
    ? t("noAi.notYours.receipt", notYours)
    : noAiLine && only
      ? t(noAiLine.key, { ...agentGrammar(name(only)), model: noAiLine.model })
      : t("noAi.receipt");
  return (
    <ShownReceipt {...props} noAi={{ held, text: noAiText }}>
      {/* On a billing hold the message is kept: the agent's card says so, or with none, this line does. */}
      {held && (
        <span className="ac-receipt__words">
          <span>{t(agents.length > 0 ? "noAi.kept.receipt" : "noAi.kept.channel")}</span>
          {agents.length === 0 && can(org, "manage_billing") && <ReceiptPlanAction />}
        </span>
      )}
      {!held && (
        <KeptAnswer message={message} kept={receipt?.server?.kept === true}>
          <span className="ac-receipt__words">
            <span>{noAiText}</span>
            {connect && mayConnect && !notYours && (noAiLine?.connect ?? true) && (
              <ReceiptAction>
                <Button
                  variant="bare"
                  className="ac-receipt__action"
                  onClick={
                    brainOf(only, brainLinkFor(receipt?.noAi?.intent, receipt?.noAi?.provider), message.id) ??
                    (() =>
                      connect.open({
                        intent: receipt?.noAi?.intent,
                        provider: receipt?.noAi?.provider,
                        agentId: only,
                        from: message.id,
                      }))
                  }
                >
                  {t("noAi.action")}
                </Button>
              </ReceiptAction>
            )}
          </span>
        </KeptAnswer>
      )}
    </ShownReceipt>
  );
}

function ShownReceipt({
  message,
  receipt,
  view,
  part,
  steered,
  marked,
  noAi,
  children,
}: ShownProps & { noAi?: { held: boolean; text: string }; children?: ReactNode }) {
  const { t, me, dir, name } = useReceiptWords();
  const steerText = steered
    ? t(`run.steer.${steerWords(steered, receipt)}`, { name: name(steered.agentId) })
    : undefined;
  const names = (ids: string[]) => joinNames(ids.map(name), t);
  const steerId = useId();
  const status = view.status;
  const mentionNeeded = status?.kind === "nobody" && status.mentionNeeded === true;
  // My message named an agent that doesn't answer me: the same words as the line under it, not "no agent".
  const locked =
    status?.kind === "nobody" && message.author.type === "person" && message.author.id === me.user.id
      ? message.mentionedAgentIds.find((id) => dir.agentById.get(id)?.canTalk === false)
      : undefined;
  const statusText =
    status === null
      ? ""
      : locked
        ? t("talkAsk.locked", { name: name(locked) })
        : status.kind === "nobody"
          ? t(mentionNeeded ? "receipts.mentionNeeded" : "receipts.nobody")
          : status.kind === "no_ai"
            ? noAi?.held
              ? t("noAi.kept.receipt")
              : (noAi?.text ?? "")
            : status.kind === "platform_cap"
              ? t("receipts.platformCap")
              : t(`receipts.${status.kind}`, { count: status.agents.length, names: names(status.agents) });
  const label = [
    view.picking && t("receipts.picking"),
    view.seen.length > 0 && t("receipts.seenBy", { names: names(view.seen) }),
    statusText,
  ]
    .filter(Boolean)
    .join(". ");
  const check = marked && (
    <Popover
      label={t("receipts.popoverTitle")}
      trigger={
        <button
          type="button"
          className="ac-receipt__check"
          aria-label={label || steerText}
          aria-describedby={steered && label ? steerId : undefined}
          data-state-kind={steered ? undefined : (status?.kind ?? "seen")}
          data-steer={steered?.state}
        >
          {steered ? (
            // Keyed by the state: each new mark swaps in. No size of its own: the receipt's CSS sizes it as it sizes
            // the plain check (smaller in a bubble), so the two never differ.
            <SteerMark key={steered.state} steer={steered} />
          ) : (
            <Icon name={noAi?.held ? "waiting" : receiptIcon(view, receipt)} />
          )}
        </button>
      }
    >
      <ReceiptDetails
        message={message}
        receipt={receipt}
        view={view}
        steered={steered}
        steerText={steerText}
        statusText={statusText}
      />
    </Popover>
  );

  if (part === "check") {
    return (
      <div className="ac-receipt">
        {check}
        {steered && (
          <span id={steerId} className="ac-visually-hidden" aria-live="polite">
            {steerText}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="ac-receipt">
      {/* A failure is said in its color, with no mark before it. */}
      {status?.kind !== "failed" && check}
      {(status?.kind === "outage" ||
        status?.kind === "away" ||
        status?.kind === "offline" ||
        status?.kind === "reconnecting" ||
        status?.kind === "queued" ||
        status?.kind === "plan" ||
        status?.kind === "budget") && (
        <span className="ac-receipt__words">
          <span>{statusText}</span>
        </span>
      )}
      {status?.kind === "failed" && <FailureWords message={message} receipt={receipt} agents={status.agents} />}
      {status?.kind === "platform_cap" && (
        <span className="ac-receipt__words">
          <span>{t("receipts.platformCap")}</span>
        </span>
      )}
      {children}
    </div>
  );
}

/** Reactions, the decision and the sent time are read only while the popover is open. */
function ReceiptDetails({
  message,
  receipt,
  view,
  steered,
  steerText,
  statusText,
}: ReceiptProps & { steered: SteerState | null; steerText?: string; statusText: string }) {
  const { t, i18n, org, name } = useReceiptWords();
  const actions = useChannelActions();
  const held = usePlanHold() !== null;
  const status = view.status;
  const mentionNeeded = status?.kind === "nobody" && status.mentionNeeded === true;
  // The pills' list (live through `message.reactions`), else the message's: an agent's reaction is its answer.
  const reactions = useReactions(org.id, message.id, false).data ?? message.reactions;
  const callAgent =
    actions && actions.channelAgents.length > 0 ? (
      <ReceiptAction>
        <CallAgentMenu />
      </ReceiptAction>
    ) : null;
  // Nobody will answer, or every agent it was for ended without answering: a person can call one.
  const nobody = status?.kind === "nobody" || status?.kind === "passed";
  const phases = new Map<string, ReceiptPhase>(receipt?.agents ?? []);
  const reacted = new Set(reactions?.flatMap((r) => r.agentIds ?? []));
  const phaseText = (id: string) => {
    const phase = phases.get(id) ?? "seen";
    if (phase === "no_ai") return t(held ? "noAi.kept.receipt" : "noAi.chip");
    // A reaction was its answer, whatever its run's state says.
    if (reacted.has(id)) return t("receipts.status.reacted");
    return view.referenced.includes(id) && phase === "seen"
      ? t("receipts.status.referenced")
      : t(`receipts.status.${phase}`);
  };
  const by = deciderOf(t, view, { agent: name });
  return (
    <>
      <div className="ac-popover__title">{t("receipts.popoverTitle")}</div>
      {view.seen.map((id) => (
        <div key={id} className="ac-popover__row">
          <AgentAvatar agentId={id} size="xs" name={name(id)} />
          <span>{name(id)}</span>
          <span className="ac-popover__row-status">{phaseText(id)}</span>
        </div>
      ))}
      {/* An agent mentioned another and the judge read no hand-off (ADR 0089): a person can call it. */}
      {message.author.type === "agent" && view.referenced.length > 0 && actions && actions.channelAgents.length > 0 && (
        <div className="who-by">
          <CallAgentMenu />
        </div>
      )}
      {view.picking && (
        <div className="who-by ac-iconline">
          <Icon name="waiting" size={14} />
          <span className="ac-receipt__words">
            <span>{t("receipts.picking")}</span>
            {callAgent}
          </span>
        </div>
      )}
      {steered && (
        <div className="who-by ac-iconline">
          <SteerMark steer={steered} size={14} />
          <span>{steerText}</span>
        </div>
      )}
      {by && (
        <div className="who-by ac-iconline">
          <Icon name={RULE_ICON[by.rule]} size={14} />
          <span>{by.text}</span>
        </div>
      )}
      {nobody && (
        <div className="who-by">
          <span className="ac-receipt__words">
            <span>{statusText}</span>
            {callAgent}
          </span>
        </div>
      )}
      {mentionNeeded && (
        <div className="who-by">
          <span className="ac-receipt__words">{t("receipts.mentionNeededHint")}</span>
          <HelpLink slug="who-answers">{t("routing.how")}</HelpLink>
        </div>
      )}
      <div className="receipt-sent">{sentAtLine(t, i18n.language, message.createdAt)}</div>
    </>
  );
}

function FailureWords({
  message,
  receipt,
  agents,
}: {
  message: Message;
  receipt: MessageReceipt | undefined;
  agents: string[];
}) {
  const { t, i18n, org, me, name } = useReceiptWords();
  const actions = useChannelActions();
  const api = useApi();
  const toast = useToast();
  const [retrying, setRetrying] = useState(false);
  // One agent failed: this line says why, live and after a reload alike (its run's row says nothing of it then,
  // `failureSaidUnder`), and offers the fix to who can make it.
  const failedAgent = agents.length === 1 ? agents[0] : undefined;
  const failedRun = failedAgent ? receipt?.runOf?.[failedAgent] : undefined;
  const failure = failedAgent ? receipt?.failures?.[failedAgent] : undefined;
  const fixes = useFailedRunFix(failure?.code, failedAgent) !== null;
  const reports = useProblemReports();
  if (!actions) return null;
  const failed = failedAgent
    ? runFailureParts(t, name(failedAgent), failure, i18n.language)
    : { lead: t("receipts.failed", { count: agents.length, names: joinNames(agents.map(name), t) }), why: null };
  // A refused plan: the short reason on the line, the provider's full words behind its ⓘ, its link as a button.
  const fullWords = failure?.code === PLAN_NO_ACCESS ? runErrorText(t, failure.code, failure.params) : null;
  const link = planLinkOf(failure);
  return (
    <span className="ac-receipt__words">
      <span>
        <span className="ac-receipt__failed">{failed.lead}</span>
        {failed.why && " "}
        {failed.why && fullWords ? (
          <HintLine name={t("common.about", { label: failed.why })} hint={fullWords}>
            {failed.why}
          </HintLine>
        ) : (
          failed.why
        )}
      </span>
      {link && (
        <ReceiptAction>
          <Button asChild variant="link" className="ac-receipt__action">
            <a href={link} target="_blank" rel="noopener noreferrer">
              {t("receipts.openProviderLink")}
            </a>
          </Button>
        </ReceiptAction>
      )}
      {failedAgent && fixes && (
        <ReceiptAction>
          <FailedRunFix code={failure?.code} agentId={failedAgent} className="ac-receipt__action" />
        </ReceiptAction>
      )}
      {/* Only who asked: anyone else's click would be refused (`run.answer_forbidden`). */}
      {message.author.id === me.user.id && (
        <ReceiptAction>
          <Button
            variant="bare"
            className="ac-receipt__action"
            disabled={retrying}
            aria-busy={retrying || undefined}
            onClick={() => {
              setRetrying(true);
              void retryAnswer(api, org.id, message, () => actions.resend(message.body))
                .catch((error) => toast.show(errorText(t, error), "error"))
                .finally(() => setRetrying(false));
            }}
          >
            {retrying && <PixelSpinner size={14} />}
            {t(retrying ? "receipts.retrying" : "receipts.retry")}
          </Button>
        </ReceiptAction>
      )}
      {failedRun && reports && (
        <ReceiptAction>
          <ReportProblem place="run" context={{ runId: failedRun }} className="ac-receipt__action" />
        </ReceiptAction>
      )}
    </span>
  );
}

/**
 * "Visto" in a DM between people, in the receipt's place at the end of a turn's time line. The face is a button whose
 * popover says who read it, and its slot is a live region that is there before it, so screen readers hear it as it
 * shows.
 */
export function SeenMark({ personId }: { personId?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const name = personId ? (dir.memberById.get(personId)?.name ?? t("channel.unknownPerson")) : "";
  const words = t("receipts.seenBy", { names: name });
  const face = personId ? <ActorAvatar actor={{ type: "person", id: personId }} name={name} size="xs" /> : null;
  return (
    <span className="ac-receipt__seen" aria-live="polite">
      {face && (
        <Popover
          label={words}
          trigger={
            <button type="button" className="ac-receipt__check">
              {face}
              <span className="ac-visually-hidden">{words}</span>
            </button>
          }
        >
          <div className="ac-popover__row">
            {face}
            <span>{words}</span>
          </div>
        </Popover>
      )}
    </span>
  );
}
