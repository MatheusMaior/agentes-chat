import type { CallMissedLine, Message } from "@agenteschat/client";
import { missedCallWords } from "@agenteschat/client/lib/call-card";
import { formatTime } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { EventPill, EventPillAction, Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { NO_QUOTE } from "@/components/QuoteSelection";
import { useCallPress } from "./CallButton";

/**
 * A call nobody picked up, in the conversation of the two: "Missed call" for who missed it, "No answer" for who called,
 * each with the way to call. No way to while calls are off, this tab is in that conversation's call, or for someone who
 * may not write here, whom the server refuses the call.
 */
export function MissedCall({ message, line }: { message: Message; line: CallMissedLine }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const call = useCallPress(message.channelId);
  const words = missedCallWords(line, me.user.id);
  return (
    <EventPill
      className="cn-pill"
      mark={<Icon name="call" size={14} />}
      time={formatTime(i18n.language, message.createdAt)}
      actions={
        call && !call.here && !call.outside && can(org, "post") ? (
          <EventPillAction onClick={call.press}>{t(words.call)}</EventPillAction>
        ) : undefined
      }
      data-message-id={message.id}
      {...{ [NO_QUOTE]: "" }}
    >
      {t(words.said)}
    </EventPill>
  );
}
