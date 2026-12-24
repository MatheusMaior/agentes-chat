import {
  ApiError,
  cacheMeetingInvite,
  type MeetingInviteCard as Invite,
  type MeetingInviteAnswer,
  type Message,
  readMeetingInvite,
  useApi,
  useMessages,
} from "@agenteschat/client";
import {
  answerRepeats,
  inviteAnswers,
  inviteStateAt,
  inviteTime,
  inviteWords,
  meetingInviteOf,
} from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, Text, useTheme, useToast } from "@/ui";
import { weights } from "@/ui/type-scale";
import { AskButtons } from "../chat/asks";
import { markedParts, markName } from "../chat/logic";
import { useNow, useWhen } from "../shared/hooks";
import { MeetingHead, styles } from "./MeetingCard";
import { meetingThere } from "./meeting";

/**
 * Lodi put on someone's calendar event, in that person's own conversation with Lodi: which meeting and when, whether
 * Lodi goes, and what they may answer now. It changes in place. An invitation that has a newer message here takes its
 * answers there, and who can't write here (`canWrite` false) only reads it. The title and the organizer are a
 * stranger's words: plain text, never Markdown.
 */
export function MeetingInviteCard({
  message,
  card,
  time,
  canWrite,
}: {
  message: Message;
  card: Invite;
  time?: string;
  canWrite: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const toast = useToast();
  const router = useRouter();
  const api = useApi();
  const qc = useQueryClient();
  const when = useWhen();
  const { orgId, org, orgs } = useOrg();
  const now = useNow(60_000);
  const later = useMessages(orgId, message.channelId, false).data?.some(
    (m) => m.createdAt > message.createdAt && meetingInviteOf(m.meta)?.inviteId === card.inviteId,
  );
  const at = { channelId: message.channelId, messageId: message.id };
  const openMeeting = (params: Record<string, unknown> | undefined) => {
    const there = meetingThere(params);
    return there ? { label: t("callMeeting.openIt"), onPress: () => router.push(there) } : null;
  };
  // Kept by the app, not the card: scrolled away and back, it still knows a press is on its way.
  const mutationKey = ["meeting-invite", card.inviteId];
  const sending = useIsMutating({ mutationKey }) > 0;
  const act = useMutation({
    mutationKey,
    mutationFn: (answer: MeetingInviteAnswer) => api.calls.answerMeetingInvite(orgId, card.inviteId, answer),
    meta: { silent: true },
    onSuccess: (next, answer) => {
      cacheMeetingInvite(qc, orgId, { ...at, invite: next });
      if (answer === "ask_first") toast({ title: t("meetingInvite.asksNext"), icon: "check" });
    },
    onError: (error) => {
      const action = openMeeting(error instanceof ApiError ? error.params : undefined);
      toast({ title: errorText(t, error, i18n.language), icon: "x", ...(action ? { action } : {}) });
      // It moved on without this card: what it says now is the way on.
      if (error instanceof ApiError && error.code === "meeting.invite_changed")
        void readMeetingInvite(api, qc, orgId, at).catch(() => {});
    },
  });
  const state = inviteStateAt(card, now);
  const { key, named } = inviteWords(card, state);
  const title = card.title || t("meetingInvite.untitled");
  const { error } = card;
  // Only the title's place: a title with braces in it would be filled in as if it were the sentence's own.
  const sentence = t(`meetingInvite.${key}`, {
    title: markName("title"),
    organizer: card.organizer ?? "",
    when: inviteTime(t, when.locale, card.startsAt, new Date(now)),
    time: when.time(card.startsAt),
  }).replace(/<\/?b>/g, "");
  const note =
    state === "asked" && answerRepeats(card)
      ? t("meetingInvite.repeats")
      : state !== "failed"
        ? null
        : error
          ? errorText(t, new ApiError(409, error.code, "", error.params), i18n.language)
          : t("meetingInvite.failedHere");
  const facts = [time, named ? "" : title, orgs.length > 1 ? org?.name : ""].filter(Boolean).join(" · ");
  const answers = canWrite && !later ? inviteAnswers(card, now) : [];
  const [first, second, ...rest] = answers.map((answer) => (
    <Button
      key={answer}
      variant={answer === "yes" ? "primary" : "secondary"}
      size="card"
      wide
      wrap
      label={t(`meetingInvite.answer.${answer}`)}
      loading={act.isPending && act.variables === answer}
      disabled={sending}
      onPress={() => act.mutate(answer)}
    />
  ));
  const failedThere = state === "failed" ? openMeeting(error?.params) : null;
  return (
    <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.line }]}>
      <MeetingHead platform={card.platform} facts={facts} />
      <View style={styles.state}>
        <Text
          variant="subhead"
          tone={state === "asked" || state === "going" ? "ink" : "muted"}
          accessibilityLiveRegion="polite"
        >
          {markedParts(sentence).map((p, i) =>
            p.bold ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
              <Text key={i} variant="subhead" style={{ fontWeight: weights.semibold }}>
                {title}
              </Text>
            ) : (
              p.text
            ),
          )}
        </Text>
        {note ? (
          <Text variant="footnote" tone="muted">
            {note}
          </Text>
        ) : null}
      </View>
      {second ? <AskButtons primary={first} secondary={second} /> : first}
      {rest}
      {failedThere ? <Button variant="secondary" size="card" wide wrap {...failedThere} /> : null}
    </View>
  );
}
