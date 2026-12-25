import { type CallMissedLine, type Message, useApi } from "@agenteschat/client";
import {
  callMeetingOf,
  callMissedOf,
  callRecapOf,
  meetingInviteOf,
  missedCallWords,
} from "@agenteschat/client/lib/call-card";
import type { ConsultNoticeFold } from "@agenteschat/client/lib/consult-group";
import { agentsByAnyHandle } from "@agenteschat/client/lib/directory";
import { errorText } from "@agenteschat/client/lib/errors";
import { joinNames } from "@agenteschat/client/lib/format";
import { serverBody } from "@agenteschat/client/lib/message-body";
import { isSystemLine, joinLineOf, stoppedNoticeOf } from "@agenteschat/client/lib/notices";
import { plainWords, type TalkNotice, talkNoticeOf, talkSides } from "@agenteschat/client/lib/talk-line";
import { WAVE_SECONDS } from "@agenteschat/ui/agent/stickers";
import { useSyncLayout } from "@legendapp/list/react-native";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StickerCanvas } from "@/agent/StickerCanvas";
import {
  Button,
  DecisionRow,
  EventPill,
  EventPillAction,
  EventPillText,
  ProviderLogo,
  useReducedMotion,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { fullLook } from "../agents/edit";
import { useCallEntry, useStartCall } from "../calls/entry";
import { MeetingCard } from "../calls/MeetingCard";
import { MeetingInviteCard } from "../calls/MeetingInviteCard";
import { RecapCard } from "../calls/RecapCard";
import { RecordingCard } from "../calls/RecordingCard";
import { callRecordingOf } from "../calls/recording";
import { Face } from "../shared/Face";
import { useMeId, useOrgId, useWhen } from "../shared/hooks";
import { AgentTalkCard } from "./AgentTalkCard";
import { useRowGrows } from "./ClippedMessage";
import { ConsultPairRow } from "./ConsultGroup";
import { keepOpen, keptOpen } from "./kept-sizes";
import { eventLineOf, eventRowFrame, talkMentionHref } from "./logic";
import { MessageText } from "./MessageText";
import { useRowDirectory } from "./row-data";
import { StoppedLine } from "./StoppedLine";

/**
 * An automatic line of the conversation, not a voice (the web's `NoticeLine`): what reached an agent's
 * conversation ("Rotina «Sentry» entregou um relatório" while the agent hasn't told it yet, "Infra
 * respondeu", "Nota de Dev", "Chegou o resultado que Ada esperava"), as one pill (`EventPill`) with its time; the
 * text opens under it on "Show". The agent's own reply, if it has one, follows as a normal message.
 * An answer the reply that asked shows (`ConsultGroup`, `fold`): nothing when that reply is close, the two agents'
 * talk line when it is farther up (a tap opens their conversation).
 * A task a person stopped has its own pill (`StoppedLine`), drawn in the stopped reply's when that reply is here.
 * Drawn again only when what it shows changes (the conversation redraws its rows when a receipt or a thread changes),
 * and opened, it comes back open when its row comes back into view (`keptOpen`).
 * `canWrite`: this person may write in the conversation.
 */
export const EventLine = memo(function EventLine({
  message,
  fold,
  talk,
  gap,
  canWrite = false,
}: {
  message: Message;
  fold?: ConsultNoticeFold;
  talk?: TalkNotice[];
  gap: number;
  canWrite?: boolean;
}) {
  const { t } = useTranslation();
  const dir = useRowDirectory();
  const when = useWhen();
  const keep = `event:${message.id}`;
  const [open, setOpen] = useState(() => keptOpen(keep));
  const grows = useRowGrows();
  const syncLayout = useSyncLayout();
  // What the workspace posts itself (a call's recap, the voice time used up): no sender, whoever it is stored as.
  if (isSystemLine(message.meta)) return <SystemLine message={message} gap={gap} canWrite={canWrite} />;
  // A person stopped one of the agent's tasks (ADR 0128): its own line, with the reason, or a way to give one.
  const stopped = stoppedNoticeOf(message.meta);
  if (stopped) return <StoppedLine message={message} notice={stopped} gap={gap} />;
  if (fold?.fold === "hide") return null;
  // Agents asking one another, folded into one line with the rows right after it ("Theo and Iris ⇄ Atlas").
  if (talk && talk.length > 1) {
    const first = talk[0] as TalkNotice;
    return (
      <View style={{ marginTop: gap }}>
        <ConsultPairRow
          askerId={first.askerId}
          askers={talkSides(talk).askers}
          channelId={message.channelId}
          items={talk.map((x) => x.item)}
          handed={first.handed}
        />
      </View>
    );
  }
  // Farther up than the reply that asked: the same talk line where the answer arrived, opening their conversation.
  if (fold?.fold === "line")
    return (
      <View style={{ marginTop: gap }}>
        <ConsultPairRow askerId={fold.consultation.agentId} channelId={message.channelId} items={[fold.consultation]} />
      </View>
    );
  // Another agent's request in this agent's DM, or an answer from another agent with its question, its reply not here:
  // the one talk line, never the text written for the agents; a tap opens what they said.
  const notice = talkNoticeOf(message.meta);
  // An agent's @mention in a channel that woke this DM's agent: a tap opens it where it was written.
  const mentionHref = notice && talkMentionHref(notice);
  if (notice && mentionHref)
    return (
      <View style={{ marginTop: gap }}>
        <AgentTalkCard
          askers={[notice.askerId]}
          asked={[notice.askedId]}
          question={plainWords(notice.item.question) || null}
          foot={null}
          onOpen={() => router.push(mentionHref)}
        />
      </View>
    );
  if (notice)
    return (
      <View style={{ marginTop: gap }}>
        <ConsultPairRow
          askerId={notice.askerId}
          channelId={message.channelId}
          items={[notice.item]}
          handed={notice.handed}
        />
      </View>
    );
  const line = eventLineOf(message, {
    author: dir.nameOf(message.author) || t("channel.unknownAgent"),
    agentByHandle: (handle) => agentsByAnyHandle([...dir.agentById.values()]).get(handle.toLowerCase())?.name ?? null,
    nameOf: (m) => (m.type === "agent" ? (dir.anyAgent(m.id)?.name ?? null) : (dir.memberById.get(m.id)?.name ?? null)),
    list: (names) => joinNames(names, t),
  });
  if (!line) return null;
  const join = joinLineOf(message.meta);
  const show = line.detail
    ? {
        label: open ? t("chat.notice.hide") : t("chat.notice.show"),
        expanded: open,
        onPress: () => {
          grows?.(!open);
          keepOpen(keep, !open);
          setOpen(!open);
          // Measure the new height in the same update, before the footer can cover the next event.
          syncLayout();
        },
      }
    : null;
  // "Ver" is a quiet word and its chevron on every event, a GitHub card's too: never a plated button beside it.
  const more = show ? <EventPillAction {...show} /> : null;
  const footer = line.kind === "card" ? <DecisionRow main={<AnswerGitHub messageId={message.id} />} /> : null;
  return (
    <View style={eventRowFrame(gap, line.kind)}>
      <EventPill
        mark={
          join ? (
            // A person: the people mark, as the web's line. An agent: its face.
            join.members[0]?.type === "person" ? (
              "person"
            ) : (
              <JoinFace message={message} />
            )
          ) : line.icon === "github" ? (
            <ProviderLogo id="github" size="xs" />
          ) : (
            line.icon
          )
        }
        time={when.time(message.createdAt)}
        actions={line.kind === "summary" ? null : more}
        trailing={line.kind === "summary" ? more : null}
        footer={footer}
        below={
          open && line.detail ? (
            <EventPillText>
              <MessageText
                body={
                  "content" in line.detail ? line.detail.content : t(line.detail.words.key, line.detail.words.values)
                }
              />
            </EventPillText>
          ) : null
        }
      >
        {/* A join's line has plural forms: their count is a number. */}
        {t(line.key, { ...line.values, ...(join ? { count: Number(line.values.count) } : {}) })}
      </EventPill>
    </View>
  );
});

/**
 * A line the workspace posts itself (the web's `SystemLine`): a call's recap, its recording, an outside meeting and
 * an invitation to one are cards, their time in their facts; a missed call and the month's voice time used up are pills
 * with their time.
 */
function SystemLine({ message, gap, canWrite }: { message: Message; gap: number; canWrite: boolean }) {
  const { t, i18n } = useTranslation();
  const when = useWhen();
  const time = when.time(message.createdAt);
  if (callRecapOf(message.meta))
    return (
      <View style={eventRowFrame(gap, "card")}>
        <RecapCard message={message} time={time} />
      </View>
    );
  const recording = callRecordingOf(message.meta);
  if (recording)
    return (
      <View style={eventRowFrame(gap, "card")}>
        <RecordingCard card={recording} time={time} />
      </View>
    );
  const meeting = callMeetingOf(message.meta);
  if (meeting)
    return (
      <View style={eventRowFrame(gap, "card")}>
        <MeetingCard message={message} card={meeting} time={time} canWrite={canWrite} />
      </View>
    );
  const invite = meetingInviteOf(message.meta);
  if (invite)
    return (
      <View style={eventRowFrame(gap, "card")}>
        <MeetingInviteCard message={message} card={invite} time={time} canWrite={canWrite} />
      </View>
    );
  const missed = callMissedOf(message.meta);
  if (missed)
    return (
      <View style={eventRowFrame(gap)}>
        <MissedCall message={message} line={missed} canWrite={canWrite} />
      </View>
    );
  return (
    <View style={eventRowFrame(gap)}>
      <EventPill mark="micOff" time={time}>
        {serverBody(t, message.body, message.meta, i18n.language)}
      </EventPill>
    </View>
  );
}

/**
 * A call nobody picked up (the web's `MissedCall`): "Missed call" for who missed it, "No answer" for who called, each
 * with the way to call, where the conversation offers one.
 */
function MissedCall({ message, line, canWrite }: { message: Message; line: CallMissedLine; canWrite: boolean }) {
  const { t } = useTranslation();
  const when = useWhen();
  const { channelId } = message;
  const offered = useCallEntry({ channelId, thread: false, dm: true, voice: false }) !== null;
  const { start, pending } = useStartCall();
  const words = missedCallWords(line, useMeId());
  return (
    <EventPill
      mark="call"
      time={when.time(message.createdAt)}
      actions={
        offered && canWrite ? (
          <EventPillAction label={t(words.call)} loading={pending} onPress={() => void start(channelId)} />
        ) : null
      }
    >
      {t(words.said)}
    </EventPill>
  );
}

/** How long after a join its line still arrives with the newcomer waving. */
const JUST_JOINED_MS = 15_000;
const JOIN_FACE = 18;

/**
 * The first newcomer's face on a join's line (the web's `JoinLine`): arriving now, an agent waves a moment (the kit's
 * wave sticker); a person shows their face.
 */
function JoinFace({ message }: { message: Message }) {
  const dir = useRowDirectory();
  const reduced = useReducedMotion();
  // Decided when it mounts: a line read later stays still.
  const [fresh] = useState(() => Date.now() - Date.parse(message.createdAt) < JUST_JOINED_MS);
  const join = joinLineOf(message.meta);
  const first = join?.members[0];
  if (!first) return null;
  const agent = dir.anyAgent(first.id);
  if (agent && fresh && !reduced && join?.kind === "joined")
    return (
      <StickerCanvas
        look={fullLook(agent?.appearance)}
        mood="wave"
        size={JOIN_FACE}
        seed={first.id}
        live
        playFor={WAVE_SECONDS}
        from={Date.parse(message.createdAt)}
      />
    );
  return <Face who={first} size={JOIN_FACE} live={false} />;
}

/**
 * "Pedir resposta" on what someone the agent doesn't answer wrote on GitHub: the agent answers them there, with this
 * person behind it. The card changes in place once the server has it; a refusal says why.
 */
function AnswerGitHub({ messageId }: { messageId: string }) {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="secondary"
      size="ask"
      wide
      wrap
      label={t("chat.notice.github.ask")}
      loading={busy}
      onPress={() => {
        setBusy(true);
        void api.chat
          .answerGitHub(orgId, messageId)
          .catch((error: unknown) => toast({ title: errorText(t, error), icon: "x" }))
          .finally(() => setBusy(false));
      }}
    />
  );
}
