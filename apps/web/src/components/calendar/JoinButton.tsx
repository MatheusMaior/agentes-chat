import type { CalItem } from "@agenteschat/client/lib/calendar";
import { Button } from "@agenteschat/ui";
import { eventMeeting } from "@agenteschat/ui/meeting-link";
import { useTranslation } from "react-i18next";
import { useCallPress } from "@/calls/CallButton";

/** Into what an event is held in: its channel's own call, or the outside meeting in a tab of its own. */
export function JoinButton({
  item,
  main,
}: {
  item: Pick<CalItem, "title" | "call" | "channelId" | "location">;
  main: boolean;
}) {
  const { t } = useTranslation();
  if (item.call) return item.channelId ? <JoinCall channelId={item.channelId} title={item.title} main={main} /> : null;
  const meeting = eventMeeting(item.location);
  if (!meeting) return null;
  return (
    <Button asChild className="cal-join" size="sm" variant={main ? "primary" : "default"}>
      <a href={meeting.url} target="_blank" rel="noreferrer" aria-label={`${t("call.join")}, ${item.title}`}>
        {t("call.join")}
      </a>
    </Button>
  );
}

function JoinCall({ channelId, title, main }: { channelId: string; title: string; main: boolean }) {
  const { t } = useTranslation();
  const call = useCallPress(channelId);
  if (!call) return null;
  const label = t(call.here ? "call.expand" : "call.join");
  return (
    <Button
      className="cal-join"
      size="sm"
      variant={main ? "primary" : "default"}
      disabled={call.outside}
      title={call.outside ? t("callMeeting.busy") : undefined}
      aria-label={`${label}, ${title}`}
      onClick={call.press}
    >
      {label}
    </Button>
  );
}
