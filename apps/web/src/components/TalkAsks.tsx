import {
  type Agent,
  type AppNotification,
  type Message,
  useAskToTalk,
  useCallsAgentsHere,
  useDecideTalkAsk,
  useTalkAsks,
  useWidenAudience,
} from "@agenteschat/client";
import { audienceWith, canTalk, planKeepsOut, unavailableNotice } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { lockedMentions, type TalkLine, talkLinesOf, talkRefusal } from "@agenteschat/client/lib/talk-asks";
import { Button, Icon, MenuItem, MoreMenu } from "@agenteschat/ui";
import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { PlanOwnerOnlyRow, usePlanShare } from "@/components/PlanOwnerOnly";
import { useWidenAsk } from "@/components/ReachLines";
import { RequestNote } from "@/components/RequestCard";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { useLive } from "@/realtime/context";
import "./agent-actions.css";

/**
 * "Pedir para falar" under a person's message (`talkLinesOf`): to its author, why an agent it named stays quiet and
 * the way to ask; to whoever looks after that agent, the ask to decide in place. Nobody else sees a thing.
 */
export function TalkAskLines({ message }: { message: Message }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const asks = useTalkAsks(org.id, message.channelId).data;
  const refusal = talkRefusal(can(org, "talk_to_agents"), useCallsAgentsHere(org.id, message.channelId));
  // Just sent, the live notice says it already (`LiveNotices`); this is what stays after it.
  const saidLive = useLive((s) => s.notices[message.channelId]?.some((n) => n.messageId === message.id) ?? false);
  const lines = talkLinesOf(message, me.user.id, dir.agentById, asks, refusal).filter(
    (l) => l.kind !== "refused" || !saidLive,
  );
  if (lines.length === 0) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div className="ag-rcs ag-rcs--stack" role="group" aria-label={t("talkAsk.ask")}>
      {lines.map((line) => (
        <TalkRow key={`${line.kind}:${line.agentId}`} line={line} message={message} />
      ))}
    </div>
  );
}

function TalkRow({ line, message }: { line: TalkLine; message: Message }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const ask = useAskToTalk(org.id, message.channelId);
  const agent = dir.agentById.get(line.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  if (line.kind === "decide") return agent ? <DecideRow line={line} agent={agent} /> : null;
  if (line.kind === "plan") return agent ? <PlanOwnerOnlyRow agent={agent} resend /> : null;
  const sentence =
    line.kind === "refused"
      ? unavailableNotice(t, line, agent, () => undefined)
      : line.kind === "locked"
        ? t("talkAsk.locked", { name })
        : line.kind === "denied"
          ? t("talkAsk.denied", { name })
          : line.ask.sentTo.length === 1
            ? t("talkAsk.sent", { name, person: dir.memberById.get(line.ask.sentTo[0] ?? "")?.name ?? name })
            : t("talkAsk.sentTeam", { name });
  return (
    <div className="ag-rc ac-msgcard" role="status">
      <span className="ag-rc__ic" aria-hidden="true">
        <Icon name={line.kind === "sent" ? "check" : "lock"} size={16} />
      </span>
      <span className="ac-actline">
        <span className="ag-rc__tx">
          <span className="ag-rc__sentence">{sentence}</span>
        </span>
        {line.kind === "locked" && (
          <span className="ac-acts">
            <Button
              size="sm"
              loading={ask.isPending}
              onClick={() =>
                ask.mutate(
                  { messageId: message.id, agentId: line.agentId },
                  { onError: (error) => toast.show(errorText(t, error), "error") },
                )
              }
            >
              {t("talkAsk.ask")}
            </Button>
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * Deciding an ask, for its card under the message and its inbox row: "Responder esta vez" lets this one message
 * through, "Deixar sempre" first adds the person to the agent's "Quem pode falar" (with the questions every widening
 * asks), "Agora não" keeps it quiet.
 */
function useTalkDecision(agent: Agent, ask: { id: string; requesterUserId: string; channelId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const decide = useDecideTalkAsk(org.id, ask.channelId);
  const widen = useWidenAudience(org.id, agent.id);
  const asks = useWidenAsk(agent);
  const run = (decision: "once" | "always" | "denied") =>
    decide.mutate({ askId: ask.id, decision }, { onError: (error) => toast.show(errorText(t, error), "error") });
  const always = () => {
    const audience = audienceWith(agent, ask.requesterUserId);
    if (!audience) return run("always");
    widen
      .saveAsync(audience, asks.ask(audience))
      .then((saved) => saved && run("always"))
      .catch((error: unknown) => toast.show(errorText(t, error), "error"));
  };
  return { run, always, busy: decide.isPending || widen.busy, dialog: asks.dialog };
}

/** For whoever looks after the agent, under the person's message: who asks, and the three answers. */
function DecideRow({ line, agent }: { line: TalkLine & { kind: "decide" }; agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const { run, always, busy, dialog } = useTalkDecision(agent, line.ask);
  const person = dir.memberById.get(line.ask.requesterUserId)?.name ?? t("channel.unknownPerson");
  return (
    <>
      <RequestNote
        title={t("talkAsk.requestTitle", { person, name: agent.name })}
        actions={
          <>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => run("once")}>
              {t("talkAsk.once")}
            </Button>
            <Button size="sm" disabled={busy} onClick={always}>
              {t("talkAsk.always")}
            </Button>
            <MoreMenu disabled={busy}>
              <MenuItem onSelect={() => run("denied")}>{t("talkAsk.notNow")}</MenuItem>
            </MoreMenu>
          </>
        }
      >
        {t("common.joinSentences", {
          a: t("talkAsk.requestSub"),
          b: t("talkAsk.onlyYou", { name: agent.name }),
        })}
      </RequestNote>
      {dialog}
    </>
  );
}

/** `talk_request` in the inbox: the same three answers as the card under the message. */
export function TalkRequestActions({ n }: { n: AppNotification }) {
  const { org } = useOrg();
  const agent = useDirectory(org.id).agentById.get(n.source.agentId ?? "");
  const { requestId, channelId } = n.source;
  const requester = n.actors[0]?.type === "user" ? n.actors[0].id : undefined;
  if (n.kind !== "talk_request" || n.doneAt || !agent || !requestId || !channelId || !requester) return null;
  return <TalkRequestButtons agent={agent} ask={{ id: requestId, requesterUserId: requester, channelId }} />;
}

function TalkRequestButtons({
  agent,
  ask,
}: {
  agent: Agent;
  ask: { id: string; requesterUserId: string; channelId: string };
}) {
  const { t } = useTranslation();
  const { run, always, busy, dialog } = useTalkDecision(agent, ask);
  const stop = (e: MouseEvent) => e.stopPropagation();
  return (
    <div className="nt-steprow ac-acts">
      <Button
        size="sm"
        variant="primary"
        disabled={busy}
        onClick={(e) => {
          stop(e);
          run("once");
        }}
      >
        {t("talkAsk.once")}
      </Button>
      <Button
        size="sm"
        disabled={busy}
        onClick={(e) => {
          stop(e);
          always();
        }}
      >
        {t("talkAsk.always")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={(e) => {
          stop(e);
          run("denied");
        }}
      >
        {t("talkAsk.notNow")}
      </Button>
      {dialog}
    </div>
  );
}

/** The agents the draft names that don't answer me (none when my roles don't talk to agents at all). */
export function useLockedMentions(text: string): Agent[] {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return can(org, "talk_to_agents") ? lockedMentions(text, dir.agents) : [];
}

/** Over the composer while the draft names agents that don't answer me: said before sending, one line each. */
export function TalkComposerHint({ agents }: { agents: readonly Agent[] }) {
  return (
    <>
      {agents.map((a) => (
        <ComposerHintLine key={a.id} agent={a} />
      ))}
    </>
  );
}

/**
 * Whether a message that names nobody would get silence here: the channel has agents of its own (`here`), and none
 * answers me. The right hand counts for neither: the router never leaves it a message as the only one left.
 */
export const nobodyAnswers = (here: readonly Agent[]) => {
  const own = here.filter((a) => !isRightHand(a));
  return own.length > 0 && !own.some((a) => canTalk(a) && !planKeepsOut(a));
};

/** Over the composer, the first time I write in such a channel: silence would leave me waiting. */
export function NobodyAnswersHint() {
  const { t } = useTranslation();
  return (
    <div className="composer-hint ac-iconline" role="status">
      <Icon name="lock" size={16} />
      <span>{t("talkAsk.nobodyHere")}</span>
    </div>
  );
}

/** One agent's line: its plan's, with the way out (`usePlanShare`), else that I may ask after sending. */
function ComposerHintLine({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const share = usePlanShare(agent, { row: true });
  return (
    <div className="composer-hint ac-iconline" role="status">
      <Icon name="lock" size={16} />
      <span>{share ? share.text : t("talkAsk.composer", { name: agent.name })}</span>
      {share?.actions && <span className="ac-acts">{share.actions}</span>}
    </div>
  );
}
