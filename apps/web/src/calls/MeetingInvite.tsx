import {
  ApiError,
  cacheMeetingInvite,
  type MeetingInviteAnswer,
  type MeetingInviteCard,
  type Message,
  readMeetingInvite,
  useApi,
  useMessages,
} from "@agenteschat/client";
import {
  answerRepeats,
  inviteAnswers,
  inviteMayChange,
  inviteStateAt,
  inviteTime,
  inviteWords,
  MEETING_PLATFORMS,
  meetingInviteOf,
} from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatTime } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, Card, CardHeader, Notice, useNow } from "@agenteschat/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ConnectorIcon } from "@/components/ConnectorIcon";
import { useOrg } from "@/components/org-context";
import { TYPED_VALUES } from "@/i18n";
import { Trans } from "@/i18n/Trans";
import { useToast } from "@/lib/toast";
import { WayOut } from "./MeetingCard";

/**
 * The event's title, a stranger's words: as they are, never read for placeholders or tags as `Trans` reads its values,
 * and in their own direction.
 */
const Title = ({ words }: { words: string }) => <b dir="auto">{words}</b>;

/**
 * Lodi put on someone's calendar event, in their own chat with Lodi: whether Lodi goes, and what they may still answer.
 * One card that changes in place; once a later message speaks of the same invitation, the answers are there.
 */
export function MeetingInvite({
  message,
  card,
  time,
}: {
  message: Pick<Message, "id" | "channelId" | "createdAt">;
  card: MeetingInviteCard;
  /** Posted with no sender: its time is its head's. */
  time?: string;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const now = useNow(60_000);
  const state = inviteStateAt(card, now);
  const later = useMessages(org.id, message.channelId, false).data?.some(
    (m) => m.createdAt > message.createdAt && meetingInviteOf(m.meta)?.inviteId === card.inviteId,
  );
  const at = { channelId: message.channelId, messageId: message.id };
  const queryKey = ["org", org.id, "meeting-invite", card.inviteId, message.id];
  const act = useMutation({
    // Where it was pressed: a refusal said in one state is no word on the next.
    mutationFn: ({ answer }: { answer: MeetingInviteAnswer; state: MeetingInviteCard["state"] }) =>
      api.calls.answerMeetingInvite(org.id, card.inviteId, answer),
    onSuccess: (next, { answer }) => {
      cacheMeetingInvite(qc, org.id, { ...at, invite: next });
      if (answer === "ask_first") toast.show(t("meetingInvite.asksNext"));
    },
    // Refused too: an answer that no longer fits means the card here is old. A read from before it is dropped.
    onSettled: () => void qc.invalidateQueries({ queryKey }),
  });
  // Its events alone move the card, and one may be missed: it is read as it shows and after each reconnect.
  useQuery({
    queryKey,
    queryFn: ({ signal }) => readMeetingInvite(api, qc, org.id, at, signal),
    enabled: inviteMayChange(card, now) && !later,
    staleTime: 0,
  });
  const platform = MEETING_PLATFORMS[card.platform];
  const name = `Lodi · ${platform.name}`;
  // Someone who only reads here answers nothing.
  const answers = later || !can(org, "post") ? [] : inviteAnswers(card, now);
  const press = (answer: MeetingInviteAnswer) => ({
    loading: act.isPending && act.variables.answer === answer,
    disabled: act.isPending,
    onClick: () => act.mutate({ answer, state: card.state }),
  });
  const words = inviteWords(card, state);
  const title = card.title || t("meetingInvite.untitled");
  const undo = answers.includes("undo");
  const buttons = answers.filter((a) => a !== "undo");
  const error =
    act.isError && act.variables.state === card.state
      ? act.error
      : state === "failed" && card.error
        ? new ApiError(409, card.error.code, "", card.error.params)
        : null;
  return (
    <Card className="call-meeting" aria-label={name}>
      <CardHeader
        mark={<ConnectorIcon def={{ iconUrl: platform.mark, brandColor: null }} label={platform.name} size="line" />}
        title={name}
        subtitle={[time, !words.named && title, me.organizations.length > 1 && org.name].filter(Boolean).join(" · ")}
      />
      <p className="call-meeting__line">
        <span role="status">
          <Trans
            i18nKey={`meetingInvite.${words.key}`}
            values={{
              title: "",
              when: inviteTime(t, i18n.language, card.startsAt, new Date(now)),
              time: formatTime(i18n.language, card.startsAt),
              organizer: card.organizer ?? "",
            }}
            components={{ b: <Title words={title} /> }}
            {...TYPED_VALUES}
          />
        </span>
        {undo && (
          <>
            {" "}
            <Button variant="link" {...press("undo")}>
              {t("meetingInvite.answer.undo")}
            </Button>
          </>
        )}
      </p>
      {state === "asked" && answerRepeats(card) && <p className="call-meeting__how">{t("meetingInvite.repeats")}</p>}
      {state === "failed" && !card.error && <p className="call-meeting__how">{t("meetingInvite.failedHere")}</p>}
      {error && (
        <Notice tone="warn" icon="alert" action={<WayOut error={error} channelId={message.channelId} />}>
          {errorText(t, error)}
        </Notice>
      )}
      {buttons.length > 0 && (
        <div className="ac-acts">
          {buttons.map((a) => (
            <Button key={a} size="sm" wrap variant={a === "yes" ? "primary" : undefined} {...press(a)}>
              {t(`meetingInvite.answer.${a}`)}
            </Button>
          ))}
        </div>
      )}
    </Card>
  );
}
