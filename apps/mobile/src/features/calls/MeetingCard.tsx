import {
  ApiError,
  type CallMeetingCard,
  type Channel,
  cacheCallMeeting,
  keys,
  type MeetingPlatform,
  type Message,
  useApi,
  useMessages,
} from "@agenteschat/client";
import {
  callMeetingOf,
  MEETING_PLATFORMS,
  recapStateOf,
  recordingLength,
  TEAMS_BOTS_SETTING,
} from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import { meetingAskTakesYes } from "@agenteschat/ui/meeting-link";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, LineIcon, PixelOrbit, Text, useFontScale, useTheme, useToast } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { AskButtons } from "../chat/asks";
import { requestComposerText } from "../chat/composer-request";
import { ConnectorIcon } from "../connectors/ConnectorIcon";
import { useArtifacts } from "../files/source";
import { useDirectory, useMeId, useNow, useOrgId } from "../shared/hooks";
import { copyText } from "../shared/parts";
import { callClock, callRecapOf } from "./logic";
import { type MeetingAct, meetingActs, meetingClockFrom, meetingThere, meetingWords } from "./meeting";
import { callKeys } from "./queries";
import { openRecap } from "./RecapCard";

const LABEL: Record<MeetingAct, string> = {
  cancel: "common.cancel",
  leave: "mobile.phoneCall.leave",
  stopShowing: "mobile.phoneCall.meeting.stopShowing",
  again: "mobile.phoneCall.meeting.again",
  link: "mobile.phoneCall.meeting.otherLink",
  sameLink: "mobile.phoneCall.meeting.sameLink",
  setting: "mobile.phoneCall.meeting.copySetting",
  recap: "mobile.phoneCall.recap.open",
};

/** Its sender's answer to something asked in the meeting. */
type Answer = { ask: string; yes: boolean };

/**
 * Lodi in a Google Meet or Teams meeting, in the conversation its link was sent in: where, how it is going with its
 * clock, where the host lets Lodi in while Lodi waits, what people there see, and the way out of each state. It changes
 * in place as the meeting goes on. What someone there asks for is quoted, for its sender alone to answer. Who can't write here (`canWrite` false) only reads it.
 */
export function MeetingCard({
  message,
  card,
  time,
  canWrite,
}: {
  message: Message;
  card: CallMeetingCard;
  time?: string;
  canWrite: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const toast = useToast();
  const router = useRouter();
  const api = useApi();
  const qc = useQueryClient();
  const orgId = useOrgId();
  const meId = useMeId();
  const dir = useDirectory();
  const now = useNow(60_000);
  const over = card.state === "ended";
  const place = MEETING_PLATFORMS[card.platform].name;
  // What the conversation already holds: this card asks for none of it.
  const messages = useMessages(orgId, message.channelId, false).data;
  const recap = over
    ? (messages?.map((m) => callRecapOf(m.meta)).find((r) => r?.callId === card.callId) ?? null)
    : null;
  const later = over && messages?.some((m) => m.createdAt > message.createdAt && callMeetingOf(m.meta));
  // Kept by the app, not the card: scrolled away and back, it still knows a press is on its way.
  const mutationKey = ["call-meeting", card.meetingId];
  const sending = useIsMutating({ mutationKey }) > 0;
  const act = useMutation({
    mutationKey,
    mutationFn: (what: MeetingAct | Answer) =>
      typeof what === "object"
        ? api.calls.decideMeetingAsk(orgId, card.meetingId, what.ask, what.yes)
        : what === "again"
          ? api.calls.meetingAgain(orgId, card.meetingId)
          : what === "stopShowing"
            ? api.calls.showInMeeting(orgId, card.meetingId, null)
            : api.calls.leaveMeeting(orgId, card.meetingId),
    meta: { silent: true },
    onSuccess: (next, what) => {
      // Asked again, the new meeting has a card of its own; this one stays as it ended.
      if (what !== "again")
        cacheCallMeeting(qc, orgId, { channelId: message.channelId, messageId: message.id, meeting: next });
    },
    onError: (error) => {
      // Lodi is already in a call or in that meeting: the way there, where this person reads it.
      const there = meetingThere(error instanceof ApiError ? error.params : undefined);
      const open = there && { label: t("callMeeting.openIt"), onPress: () => router.push(there) };
      toast({ title: errorText(t, error, i18n.language), icon: "x", ...(open ? { action: open } : {}) });
    },
  });
  const press = (what: MeetingAct) => {
    if (what === "link" || what === "sameLink") {
      // In a channel, a link that names nobody sends nobody.
      const channel = qc.getQueryData<Channel[]>(keys.channels(orgId))?.some((c) => c.id === message.channelId);
      const handle = dir.agentById.get(card.agentId)?.handle;
      requestComposerText(message.channelId, channel && handle ? `@${handle} ` : "");
    } else if (what === "recap") recap && openRecap(recap);
    else if (what === "setting")
      void copyText(TEAMS_BOTS_SETTING, { confirm: () => toast({ title: t("common.copied"), icon: "copy" }) });
    else act.mutate(what);
  };
  const askedAgain = act.isSuccess && act.variables === "again";
  const acts = meetingActs(askedAgain ? { ...card, againUntil: null } : card, {
    meId,
    now,
    writes: canWrite,
    later: askedAgain || Boolean(later),
    recap: recap !== null,
  });
  const button = (what: MeetingAct | undefined, main: boolean) =>
    what ? (
      <Button
        variant={main ? "primary" : "secondary"}
        size="card"
        wide
        wrap
        label={t(LABEL[what])}
        loading={act.isPending && act.variables === what}
        disabled={sending || (what === "recap" && recap !== null && recapStateOf(recap) === "writing")}
        onPress={() => press(what)}
      />
    ) : null;
  const decides = canWrite && card.byUserId !== null && card.byUserId === meId;
  const answer = (ask: string, yes: boolean) => (
    <Button
      variant={yes ? "primary" : "secondary"}
      size="card"
      wide
      wrap
      label={t(yes ? "callMeeting.doIt" : "callMeeting.notNow")}
      loading={
        act.isPending && typeof act.variables === "object" && act.variables.ask === ask && act.variables.yes === yes
      }
      disabled={sending}
      onPress={() => act.mutate({ ask, yes })}
    />
  );
  const stayed =
    over && card.joinedAt && card.endedAt
      ? recordingLength(Date.parse(card.endedAt) - Date.parse(card.joinedAt))
      : null;
  const facts = [
    time,
    card.byUserId ? dir.nameOf({ type: "person", id: card.byUserId }) : "",
    stayed ? t(`mobile.phoneCall.recap.${stayed.unit}`, { count: stayed.count }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const from = meetingClockFrom(card);
  const clock = from ? <Clock from={from} /> : null;
  // At the largest text sizes the clock beside them would leave the words less than a word's width.
  const big = useFontScale() > CHROME_MAX_SCALE;
  return (
    <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.line }]}>
      <MeetingHead platform={card.platform} facts={facts} />
      <View style={styles.state}>
        <View style={styles.line}>
          {over ? null : card.state === "in" ? (
            <LineIcon name="call" variant="subhead" size={16} color={colors.ok} />
          ) : (
            <LineIcon variant="subhead" size={14} mark>
              <PixelOrbit color="sky" size={14} />
            </LineIcon>
          )}
          <Text variant="subhead" tone={over ? "muted" : "ink"} style={styles.words} accessibilityLiveRegion="polite">
            {t(`mobile.phoneCall.meeting.${meetingWords(card)}`, { place })}
            {over && card.reason === "page_changed" ? <OtherPlace card={card} /> : null}
          </Text>
          {big ? null : clock}
        </View>
        {big ? clock : null}
        {over || card.state === "in" ? null : (
          <Text variant="footnote" tone="muted">
            {t(`mobile.phoneCall.meeting.admit.${card.platform}`)}
          </Text>
        )}
        {card.shown && card.state === "in" ? <Shown shown={card.shown} /> : null}
      </View>
      {card.state === "in"
        ? card.asks.map(({ id, text }) => (
            <View key={id} style={styles.state}>
              <Text variant="subhead" accessibilityLiveRegion="polite">
                {t("callMeeting.asked", { words: text })}
              </Text>
              {!decides ? null : meetingAskTakesYes(text) ? (
                <AskButtons primary={answer(id, true)} secondary={answer(id, false)} />
              ) : (
                <>
                  <Text variant="footnote" tone="muted">
                    {t("callMeeting.askLong")}
                  </Text>
                  {answer(id, false)}
                </>
              )}
            </View>
          ))
        : null}
      {acts.length > 1 ? (
        <AskButtons primary={button(acts[0], true)} secondary={button(acts[1], false)} />
      ) : (
        button(acts[0], false)
      )}
    </View>
  );
}

/** Where a meeting of Lodi's is held, by its service's own mark and name, and the card's facts under it. */
export function MeetingHead({ platform, facts }: { platform: MeetingPlatform; facts: string }) {
  const { name, mark } = MEETING_PLATFORMS[platform];
  return (
    <View style={styles.head}>
      <View style={styles.line}>
        <LineIcon variant="cardTitle" size={20}>
          <ConnectorIcon def={{ iconUrl: mark, brandColor: null }} label={name} size={20} bare />
        </LineIcon>
        <Text variant="cardTitle" style={styles.words}>
          {`Lodi · ${name}`}
        </Text>
      </View>
      {facts ? (
        <Text variant="footnote" tone="muted">
          {facts}
        </Text>
      ) : null}
    </View>
  );
}

/** How long the state has gone on, alone so the card isn't drawn again each second. */
function Clock({ from }: { from: string }) {
  const now = useNow(1000);
  return (
    <Text variant="subhead" tone="muted" style={styles.clock}>
      {callClock(Math.max(0, now - Date.parse(from)))}
    </Text>
  );
}

/** What everyone in the meeting sees now: a file by its name when this person may read it, or an agent's screen. */
function Shown({ shown }: { shown: NonNullable<CallMeetingCard["shown"]> }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const title = useArtifacts(useOrgId(), shown.kind === "file" ? [{ id: shown.id }] : [])[0]?.data?.title;
  const name = shown.kind === "screen" ? dir.nameOf({ type: "agent", id: shown.id }) : "";
  return (
    <Text variant="subhead" accessibilityLiveRegion="polite">
      {name
        ? t("mobile.phoneCall.meeting.sees.screen", { name })
        : title
          ? t("mobile.phoneCall.meeting.sees.file", { title })
          : t(`mobile.phoneCall.meeting.sees.${shown.kind === "file" ? "someFile" : "someScreen"}`)}
    </Text>
  );
}

/** After a place Lodi can't get into: the other one, only while this server offers it. */
function OtherPlace({ card }: { card: CallMeetingCard }) {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const ways = useQuery({
    queryKey: callKeys.meetingWays(orgId),
    queryFn: () => api.calls.meetingWays(orgId),
    staleTime: 60_000,
    retry: false,
    meta: { quiet: true },
  });
  const other = ways.data?.guest.find((p) => p !== card.platform);
  return other ? ` ${t("mobile.phoneCall.meeting.otherWorks", { place: MEETING_PLATFORMS[other].name })}` : null;
}

export const styles = StyleSheet.create({
  card: {
    borderRadius: SPACE[3],
    borderWidth: StyleSheet.hairlineWidth,
    padding: SPACE[4],
    gap: SPACE[3],
  },
  head: { gap: SPACE[1] },
  state: { gap: SPACE[2] },
  line: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  words: { flex: 1, minWidth: 0 },
  clock: { fontVariant: ["tabular-nums"] },
});
