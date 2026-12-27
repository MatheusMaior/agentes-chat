import { type CallMissedLine, type Message, useCloseAgentCall } from "@agenteschat/client";
import { agentMissedText, missedCallWords } from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatTime } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, EventPill, EventPillAction, Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { NO_QUOTE } from "@/components/QuoteSelection";
import { useToast } from "@/lib/toast";
import { useCallPress } from "./CallButton";

/**
 * The way to call from a missed call's line. None while calls are off, this tab is in that conversation's call, or for
 * someone who may not write here, whom the server refuses the call.
 */
function useCallBack(channelId: string) {
  const { org } = useOrg();
  const call = useCallPress(channelId);
  return call && !call.here && !call.outside && can(org, "post") ? call.press : null;
}

/**
 * A call nobody picked up, in the conversation of the two: "Missed call" for who missed it, "No answer" for who called,
 * each with the way to call.
 */
export function MissedCall({ message, line }: { message: Message; line: CallMissedLine }) {
  const { t, i18n } = useTranslation();
  const { me } = useOrg();
  const callBack = useCallBack(message.channelId);
  const words = missedCallWords(line, me.user.id);
  return (
    <EventPill
      className="cn-pill"
      mark={<Icon name="call" size={14} />}
      time={formatTime(i18n.language, message.createdAt)}
      actions={callBack && <EventPillAction onClick={callBack}>{t(words.call)}</EventPillAction>}
      data-message-id={message.id}
      {...{ [NO_QUOTE]: "" }}
    >
      {t(words.said)}
    </EventPill>
  );
}

/**
 * "Don't call me for this", quiet, on what a call an agent placed left here, for whom it called: one press, then its
 * Undo in the same place. Nothing on anything else.
 */
export function DontCall({ message }: { message: Pick<Message, "id" | "channelId" | "meta"> }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const dont = useCloseAgentCall(org.id, me.user.id, message);
  if (!dont) return null;
  return (
    // One item of its row, so what it says and its Undo wrap together (an `.ac-acts` right inside another joins it).
    <span>
      {/* There before its words, so a screen reader says them as they come. */}
      <span role="status" className="ac-visually-hidden">
        {dont.closed && t("call.dontCall.done")}
      </span>
      <span className="ac-acts">
        {dont.closed && (
          <span className="call-dont" aria-hidden="true">
            {t("call.dontCall.done")}
          </span>
        )}
        <Button
          size="sm"
          variant="ghost"
          // Not `disabled`, which drops the focus from it just as it turns into Undo.
          aria-disabled={dont.pending || undefined}
          onClick={() => !dont.pending && dont.press({ onError: (error) => toast.show(errorText(t, error), "error") })}
        >
          {t(dont.closed ? "call.dontCall.undo" : "call.dontCall.ask")}
        </Button>
      </span>
    </span>
  );
}

/**
 * Over an agent's message, when it is what it called to say: how its call ended and why it called, with the way to call
 * back and to have no more calls for it. Alone, for a call that was answered and has no recap. Whoever else reads the
 * conversation sees the line without them.
 */
export function AgentMissedCall({ message, line }: { message: Message; line: CallMissedLine }) {
  const { t, i18n } = useTranslation();
  const { me } = useOrg();
  const mine = line.to?.id === me.user.id;
  const callBack = useCallBack(message.channelId);
  return (
    <EventPill
      className="cn-pill"
      mark={<Icon name="call" size={14} />}
      time={formatTime(i18n.language, message.createdAt)}
      actions={
        mine && (
          <>
            {callBack && <EventPillAction onClick={callBack}>{t("call.missed.callBack")}</EventPillAction>}
            <DontCall message={message} />
          </>
        )
      }
      data-message-id={line.how === "answered" ? message.id : undefined}
      {...{ [NO_QUOTE]: "" }}
    >
      {agentMissedText(t, line)}
    </EventPill>
  );
}
