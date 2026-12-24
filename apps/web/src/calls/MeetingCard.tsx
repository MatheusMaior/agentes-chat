import {
  ApiError,
  type CallMeetingCard,
  cacheCallMeeting,
  type Message,
  type OrgSummary,
  useApi,
  useArtifact,
  useMessages,
} from "@agenteschat/client";
import {
  callMeetingOf,
  callRecapOf,
  MEETING_PLATFORMS,
  meetingClock,
  meetingLine,
  meetingWay,
  TEAMS_BOTS_SETTING,
} from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import { messagePath } from "@agenteschat/client/lib/message-links";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, Card, CardHeader, Notice, PixelSpinner, useNow } from "@agenteschat/ui";
import { meetingAskTakesYes } from "@agenteschat/ui/meeting-link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type CSSProperties, lazy, Suspense, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { BillingLinkButton } from "@/components/BillingLinkButton";
import { ConnectorIcon } from "@/components/ConnectorIcon";
import { useChannelActions } from "@/components/channel-actions";
import { useBillingAccess } from "@/components/Limits";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { TYPED_VALUES } from "@/i18n";
import { copyText } from "@/lib/context-menu";
import { CallClock } from "./CallStage";
import { useCallName } from "./CallTile";
import { useIsDm, useOpenCall } from "./conversation";

const AgentScreen = lazy(() => import("./AgentScreen"));

type Act = "leave" | "again" | "stop" | "do" | "notNow";

/**
 * Lodi in a meeting held elsewhere, in the conversation it was sent from: on the way, asking to be let in (and where
 * its host does that), in, what people there are shown, and why it ended. One card that changes in place, always with
 * a way on.
 */
export function MeetingCard({
  message,
  card,
  time,
}: {
  message: Pick<Message, "id" | "channelId" | "createdAt">;
  card: CallMeetingCard;
  /** Posted with no sender: its time is its head's. */
  time?: string;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  // Its events alone move the card, and what the conversation catches up on is new messages: while it is live it is read
  // as it shows and after each reconnect, or one whose end was missed would run its clock on.
  useQuery({
    queryKey: ["org", org.id, "meeting", card.meetingId],
    queryFn: async () => {
      const meeting = await api.calls.meeting(org.id, card.meetingId);
      cacheCallMeeting(qc, org.id, { channelId: message.channelId, messageId: message.id, meeting });
      return meeting;
    },
    enabled: card.state !== "ended",
    staleTime: 0,
  });
  const platform = MEETING_PLATFORMS[card.platform];
  const title = `Lodi · ${platform.name}`;
  const asking = card.state === "starting" || card.state === "waiting";
  return (
    <Card className="call-meeting" aria-label={title}>
      <CardHeader
        mark={<ConnectorIcon def={{ iconUrl: platform.mark, brandColor: null }} label={platform.name} size="line" />}
        title={title}
        subtitle={time}
      />
      <div className="call-meeting__state">
        <p className={asking ? "ac-iconline" : undefined} role="status">
          {asking && <PixelSpinner size={14} />}
          <span>
            {meetingLine(t, card)}
            <OtherPlatform card={card} />
          </span>
        </p>
        <CallClock since={meetingClock(card)} />
      </div>
      {asking && (
        <p className="call-meeting__how">
          {t(card.platform === "meet" ? "callMeeting.admitMeet" : "callMeeting.admitTeams")}
        </p>
      )}
      {card.state === "in" && card.shown && <Shown key={card.shown.id} shown={card.shown} />}
      <Ways org={org} me={me.user.id} message={message} card={card} />
    </Card>
  );
}

/** " A Teams link works.", when Meet itself is the trouble and this server offers the other one. */
function OtherPlatform({ card }: { card: CallMeetingCard }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const down = card.state === "ended" && card.reason === "page_changed";
  const ways = useQuery({
    queryKey: ["org", org.id, "meeting-ways"],
    queryFn: () => api.calls.meetingWays(org.id),
    enabled: down,
  });
  const other = down && ways.data?.guest.find((p) => p !== card.platform);
  return other ? ` ${t("callMeeting.otherWorks", { platform: MEETING_PLATFORMS[other].name })}` : null;
}

/** What people in the meeting see now; an agent's screen with its live picture, as it may turn to anything. */
function Shown({ shown }: { shown: NonNullable<CallMeetingCard["shown"]> }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const name = useCallName()("agent", shown.id);
  const file = useArtifact(org.id, shown.kind === "file" ? shown.id : null);
  const [hidden, setHidden] = useState(false);
  const [shape, setShape] = useState<number>();
  // Still loading: no words that would change a moment later.
  if (shown.kind === "file" && file.isPending) return null;
  const what =
    shown.kind === "screen" ? t("callMeeting.screenOf", { name }) : (file.data?.title ?? t("callMeeting.aFile"));
  return (
    <>
      <p className="call-meeting__shown">
        <Trans i18nKey="callMeeting.sees" values={{ what }} components={{ b: <b /> }} {...TYPED_VALUES} />
      </p>
      {shown.kind === "screen" && !hidden && (
        <div className="call-meeting__screen" style={{ "--screen-shape": shape } as CSSProperties}>
          <Suspense fallback={null}>
            <AgentScreen
              agentId={shown.id}
              name={name}
              onView={(view) => setHidden(view === "forbidden")}
              onShape={setShape}
            />
          </Suspense>
        </div>
      )}
    </>
  );
}

function Ways({
  org,
  me,
  message,
  card,
}: {
  org: OrgSummary;
  me: string;
  message: Pick<Message, "id" | "channelId" | "createdAt">;
  card: CallMeetingCard;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const actions = useChannelActions();
  const dm = useIsDm()(message.channelId);
  const handle = useDirectory(org.id).anyAgent(card.agentId)?.handle;
  const [copied, setCopied] = useState(false);
  const now = useNow(card.againUntil ? 60_000 : false);
  // What the conversation already holds: the recap is posted in it as the meeting ends.
  const said = useMessages(org.id, message.channelId, false).data;
  const recap = said?.find((m) => callRecapOf(m.meta)?.callId === card.callId);
  // Lodi was sent to a meeting from here again since: that card is where it goes on, and this one asks for no link.
  const later = said?.some((m) => m.createdAt > message.createdAt && callMeetingOf(m.meta));
  const act = useMutation({
    // Where it was pressed: a refusal said in one state is no word on the next.
    mutationFn: ({ what, ask }: { what: Act; state: CallMeetingCard["state"]; ask?: string }) =>
      ask
        ? api.calls.decideMeetingAsk(org.id, card.meetingId, ask, what === "do")
        : what === "leave"
          ? api.calls.leaveMeeting(org.id, card.meetingId)
          : what === "again"
            ? api.calls.meetingAgain(org.id, card.meetingId)
            : api.calls.showInMeeting(org.id, card.meetingId, null),
    onSuccess: (next) => {
      // Asked again is a meeting of its own, with a card of its own.
      if (next.meetingId === card.meetingId)
        cacheCallMeeting(qc, org.id, { channelId: message.channelId, messageId: message.id, meeting: next });
    },
  });
  const press = (what: Act, ask?: string) => ({
    size: "sm" as const,
    loading: act.isPending && act.variables.what === what && act.variables.ask === ask,
    disabled: act.isPending,
    onClick: () => act.mutate({ what, state: card.state, ...(ask ? { ask } : {}) }),
  });
  const way = meetingWay(card, { me, now, recap: Boolean(recap && actions?.jumpTo) });
  const asked = act.isSuccess && act.variables.what === "again";
  // Someone who only reads here takes nothing out of a meeting and sends nothing.
  const writes = can(org, "post");
  const reads = way === "recap" || way === "setting";
  const button =
    asked || (later && way === "link") || !(writes || reads) ? null : way === "cancel" ? (
      <Button {...press("leave")}>{t("common.cancel")}</Button>
    ) : way === "leave" ? (
      <Button {...press("leave")}>{t("call.leave")}</Button>
    ) : way === "again" ? (
      <Button {...press("again")}>{t("callMeeting.askAgain")}</Button>
    ) : way === "setting" ? (
      <Button size="sm" icon="copy" onClick={() => void copyText(TEAMS_BOTS_SETTING, () => setCopied(true))}>
        {copied ? t("common.copied") : t("callMeeting.copySetting")}
      </Button>
    ) : way === "recap" ? (
      <Button size="sm" onClick={() => recap && actions?.jumpTo?.(recap.id)}>
        {t("callMeeting.seeRecap")}
      </Button>
    ) : actions ? (
      <Button size="sm" onClick={() => (dm || !handle ? actions.focusComposer() : actions.insertMention(handle))}>
        {t("callMeeting.anotherLink")}
      </Button>
    ) : null;
  const showing = writes && card.state === "in" && card.shown;
  const decides = writes && card.byUserId === me;
  return (
    <>
      {card.state === "in" &&
        card.asks.map((ask) => (
          <div key={ask.id} className="call-meeting__ask">
            <p>{t("callMeeting.asked", { words: ask.text })}</p>
            {decides && !meetingAskTakesYes(ask.text) && (
              <p className="call-meeting__how">{t("callMeeting.askLong")}</p>
            )}
            {decides && (
              <div className="ac-acts">
                {meetingAskTakesYes(ask.text) && (
                  <Button variant="primary" {...press("do", ask.id)}>
                    {t("callMeeting.doIt")}
                  </Button>
                )}
                <Button {...press("notNow", ask.id)}>{t("callMeeting.notNow")}</Button>
              </div>
            )}
          </div>
        ))}
      {act.isError && act.variables.state === card.state && (
        <Notice tone="warn" icon="alert" action={<WayOut error={act.error} channelId={message.channelId} />}>
          {errorText(t, act.error)}
        </Notice>
      )}
      {(button || showing) && (
        <div className="ac-acts">
          {showing && <Button {...press("stop")}>{t("callMeeting.stopShowing")}</Button>}
          {button}
        </div>
      )}
    </>
  );
}

/** Past a refusal the person can do something about: what Lodi is busy with, or the plans when voice time ran out. */
export function WayOut({ error, channelId }: { error: unknown; channelId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const openCall = useOpenCall();
  const pays = useBillingAccess();
  if (!(error instanceof ApiError)) return null;
  if (error.code === "meeting.voice_capped") {
    return pays ? (
      <BillingLinkButton orgId={org.id} from="settings" size="sm">
        {t("arrival.welcome.ready.rows.planAction")}
      </BillingLinkButton>
    ) : null;
  }
  const { channelId: there, messageId } = error.params ?? {};
  const card = typeof there === "string" && typeof messageId === "string" ? { channelId: there, id: messageId } : null;
  if (!card && error.code !== "meeting.call_live") return null;
  return (
    <Button size="sm" onClick={() => (card ? void navigate({ href: messagePath(org.id, card) }) : openCall(channelId))}>
      {t("callMeeting.openIt")}
    </Button>
  );
}
