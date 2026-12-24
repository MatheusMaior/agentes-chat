import { useChannelCall } from "@agenteschat/client";
import { Button } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useCallAiBefore } from "./CallAi";
import { useCallState, useCalls } from "./CallProvider";
import { useOpenCall } from "./conversation";

/**
 * The conversation's call as a button acts on it: `press` starts, joins or opens it. `here`, this tab is in it;
 * `outside`, Lodi is in a meeting elsewhere from here, which its card in the conversation follows and stops. Null where
 * calls are off.
 */
export function useCallPress(channelId: string) {
  const calls = useCalls();
  const openCall = useOpenCall();
  const { org } = useOrg();
  const here = useCallState((s) => s.channelId === channelId && (s.callId !== null || s.status === "connecting"));
  const outside = Boolean(useChannelCall(org.id, channelId, Boolean(calls?.available))?.meetingId) && !here;
  if (!calls?.available) return null;
  return {
    here,
    outside,
    press: () => {
      openCall(channelId);
      if (!here) void calls.start(channelId);
    },
  };
}

/**
 * The header's call glyph: starts or joins the conversation's call; pressed while this tab is in it (opens it).
 * `agentId`: the DM's agent, whose AI not answering now its words say too; the call starts all the same.
 */
export function CallButton({ channelId, name, agentId }: { channelId: string; name?: string; agentId?: string }) {
  const { t } = useTranslation();
  const call = useCallPress(channelId);
  const before = useCallAiBefore(Boolean(agentId));
  if (!call) return null;
  const { here, outside, press } = call;
  const cantAnswer = agentId && !outside && !here ? before(agentId) : null;
  const start = name ? t("call.callName", { name }) : t("call.start");
  const label = outside
    ? t("callMeeting.busy")
    : here
      ? t("call.expand")
      : cantAnswer
        ? t("connectAi.team.why", { name: start, why: cantAnswer })
        : start;
  return (
    <Button
      size="sm"
      variant="ghost"
      iconOnly
      icon={"call"}
      className="channel__icon"
      aria-label={label}
      title={label}
      aria-pressed={here}
      disabled={outside}
      onClick={press}
    />
  );
}
