import type { Agent, Message, RunAccount } from "@agenteschat/client";
import { useSurfaceLinks } from "@agenteschat/client";
import { APP_BRANDS } from "@agenteschat/client/lib/apps";
import { seesDetails } from "@agenteschat/client/lib/audience";
import {
  callMeetingOf,
  callMissedOf,
  callRecapOf,
  callRecordingOf,
  meetingInviteOf,
} from "@agenteschat/client/lib/call-card";
import type { TalkMention } from "@agenteschat/client/lib/consult-group";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatTime, joinNames } from "@agenteschat/client/lib/format";
import { serverBody } from "@agenteschat/client/lib/message-body";
import {
  joinLineOf,
  type NoticeView,
  noticeOf,
  noticeView,
  type StoppedNotice,
  stopLine,
  stoppedNoticeOf,
  stopperOf,
} from "@agenteschat/client/lib/notices";
import type { RoutineReply } from "@agenteschat/client/lib/routines";
import { surfaceEntryOf, surfaceViaName } from "@agenteschat/client/lib/surface-links";
import { type TalkNotice, talkNoticeOf } from "@agenteschat/client/lib/talk-line";
import type { AppVia, SurfaceVia } from "@agenteschat/client/lib/via";
import { stopsMovedOn } from "@agenteschat/client/lib/work";
import {
  AgentSticker,
  Button,
  cx,
  EventPill,
  EventPillAction,
  EventPillMore,
  Icon,
  type IconName,
  MessageLookContext,
  MessageVia,
  PixelStop,
  ProviderLogo,
  useMorph,
  WAVE_SECONDS,
} from "@agenteschat/ui";
import { createContext, type ReactNode, useContext, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { MeetingCard } from "@/calls/MeetingCard";
import { MeetingInvite } from "@/calls/MeetingInvite";
import { AgentMissedCall, MissedCall } from "@/calls/MissedCall";
import { RecapCard } from "@/calls/RecapCard";
import { RecordingCard } from "@/calls/RecordingCard";
import { AccountRef } from "@/chat/AccountRef";
import { AgentTalkLine } from "@/chat/AgentTalkLine";
import { MessageBody } from "@/chat/MessageBody";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOpenAgentPanel } from "@/components/agent-panel-context";
import { ConsultPairRow } from "@/components/ConsultGroup";
import { DetailsLink } from "@/components/details-link";
import { useOrg } from "@/components/org-context";
import { SurfaceMark } from "@/components/SurfaceLink";
import { useDirectory } from "@/hooks/useDirectory";
import { useOpenConversation } from "@/hooks/useOpenConversation";
import { Trans } from "@/i18n/Trans";
import { lookOf } from "@/lib/look";
import { useToast } from "@/lib/toast";
import "./chat-notices.css";

const NOTICE_ICON: Record<string, IconName> = {
  routine_handoff: "routines",
  consult_reply: "agent",
  agent_note: "message",
  wait_result: "check",
  wake_skipped: "alert",
};

/** A conversation event, with its details on demand. */
function EventLine({ message, kind, view }: { message: Message; kind: string; view: NoticeView }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const [open, setOpen] = useState(false);
  const github = kind === "github_event" || kind === "github_check";
  const mark = github ? <ProviderLogo id="github" size="xs" /> : <Icon name={NOTICE_ICON[kind] ?? "info"} size={14} />;
  const label = t(view.key as "chat.notice.other", view.values as { name: string });
  const time = formatTime(i18n.language, message.createdAt);
  const { detail, answer } = view;
  const text = detail
    ? "content" in detail
      ? detail.content
      : t(detail.words.key as "chat.notice.wakeSkippedAudience", detail.words.values as { name: string })
    : "";
  const toggle = () => setOpen((o) => !o);
  const toggleLabel = open ? t("chat.notice.hide") : t("chat.notice.show");
  const below =
    open && text ? (
      <div className="cn-line__body">
        <MessageBody body={text} resolveMention={dir.mentionName} mentionTone={dir.mentionTone} />
      </div>
    ) : null;
  if (github) {
    // A quiet word and its chevron, as every event's: never a plated button beside the sentence.
    const more = text && (
      <EventPillMore className="cn-github__more" open={open} onClick={toggle}>
        {toggleLabel}
      </EventPillMore>
    );
    return (
      <GitHubEventCard message={message} mark={mark} label={label} time={time} action={!answer && more}>
        {below}
        {answer && (
          <div className="cn-github__actions">
            {more}
            <AnswerGitHub messageId={message.id} />
          </div>
        )}
      </GitHubEventCard>
    );
  }
  return (
    <EventPill
      className="cn-pill"
      data-message-id={message.id}
      mark={mark}
      time={time}
      actions={
        text ? (
          <EventPillMore open={open} onClick={toggle}>
            {toggleLabel}
          </EventPillMore>
        ) : undefined
      }
      below={below}
    >
      {label}
    </EventPill>
  );
}

/** The GitHub summary, expanded comment and its controls stay together. Compact keeps its clock and mark columns. */
function GitHubEventCard({
  message,
  mark,
  label,
  time,
  action,
  children,
}: {
  message: Message;
  mark: ReactNode;
  label: string;
  time: string;
  action: ReactNode;
  children: ReactNode;
}) {
  const compact = useContext(MessageLookContext)?.style === "compact";
  const card = useRef<HTMLDivElement>(null);
  useMorph(card);
  const clock = (
    <time className="cn-github__time" dateTime={message.createdAt}>
      {time}
    </time>
  );
  return (
    <div className="cn-pill cn-pill--github" data-message-id={message.id}>
      <div className={cx("cn-github", Boolean(action) && "cn-github--inline")} ref={card}>
        {compact ? (
          <div className="ac-actline ac-actline--middle">
            <EventPill className="cn-github__compact ac-eventpill--start" mark={mark} time={time}>
              {label}
            </EventPill>
            {action}
          </div>
        ) : (
          <div className="cn-github__main">
            <span className={cx("cn-github__mark", !action && "ac-iconline")}>{mark}</span>
            {!action && clock}
            {label}
            {action && (
              <>
                {" "}
                <span className="cn-github__end">
                  {clock}
                  {action}
                </span>
              </>
            )}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

/**
 * In place of a conversation row, or a `part` of a message (a card, its receipts), that failed to draw
 * (`ErrorBoundary`): one pill, the rest keeps working.
 */
export function UnshownLine({ part = false }: { part?: boolean }) {
  const { t } = useTranslation();
  return (
    <EventPill className={cx("cn-pill", part && "cn-pill--part")} mark={<Icon name="alert" size={14} />}>
      {t(part ? "chat.unshownPart" : "chat.unshown")}
    </EventPill>
  );
}

/**
 * What reached an agent's conversation while it wasn't looking (`meta.notice`): "Rotina «Sentry»
 * entregou um relatório", "Infra respondeu", "Nota de Dev", "Chegou o resultado que Ada esperava".
 * The agent's own reply (if it has something to say) follows as a normal message.
 */
export function NoticeLine({ message }: { message: Message }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const notice = noticeOf(message.meta);
  if (!notice) return null;
  if (notice.kind === "joined" || notice.kind === "left") return <JoinLine message={message} />;
  // A person stopped one of the agent's tasks (ADR 0128): its pill. The conversation hides it while the stopped reply is
  // here: the reply's own pill says it (`Timeline`).
  const stopped = stoppedNoticeOf(message.meta);
  if (stopped) return <StoppedLine message={message} notice={stopped} />;
  // Another agent's request in this agent's DM, or another agent's answer with its question, its reply not here: the
  // one talk line ("Theo ⇄ Atlas"), never the text written for the agents; a click opens what they said.
  const talk = talkNoticeOf(message.meta);
  if (talk?.mention) return <MentionTalkLine talk={talk} mention={talk.mention} messageId={message.id} />;
  if (talk)
    return <ConsultPairRow askerId={talk.askerId} items={[talk.item]} handed={talk.handed} messageId={message.id} />;
  const view = noticeView(message, {
    author: dir.authorName(message.author, message.meta),
    agentByHandle: (handle) => dir.agentByHandle.get(handle.toLowerCase())?.name ?? null,
  });
  if (!view) return null;
  return <EventLine message={message} kind={notice.kind} view={view} />;
}

/** An agent's @mention in a channel that woke this DM's agent: the talk line, opening the mention where it was written. */
function MentionTalkLine({ talk, mention, messageId }: { talk: TalkNotice; mention: TalkMention; messageId: string }) {
  const open = useOpenConversation();
  return (
    <AgentTalkLine
      askers={[talk.askerId]}
      asked={[talk.askedId]}
      state={null}
      onOpen={() => open(mention)}
      messageId={messageId}
    />
  );
}

/**
 * A line the workspace posts itself (`isSystemLine`): no face, name or time header, whoever it is stored as. A call's
 * recap is its card, its time in the card's facts, and so are its recording, an outside meeting and an invitation to
 * one; a missed call and the month's voice time used up are pills with their time.
 */
export function SystemLine({ message }: { message: Message }) {
  const { t, i18n } = useTranslation();
  const time = formatTime(i18n.language, message.createdAt);
  const card = callRecapOf(message.meta);
  if (card)
    return (
      <div className="cn-system" data-message-id={message.id}>
        <RecapCard message={message} card={card} time={time} />
      </div>
    );
  const recording = callRecordingOf(message.meta);
  if (recording)
    return (
      <div className="cn-system" data-message-id={message.id}>
        <RecordingCard message={message} card={recording} time={time} />
      </div>
    );
  const meeting = callMeetingOf(message.meta);
  if (meeting)
    return (
      <div className="cn-system" data-message-id={message.id}>
        <MeetingCard message={message} card={meeting} time={time} />
      </div>
    );
  const invite = meetingInviteOf(message.meta);
  if (invite)
    return (
      <div className="cn-system" data-message-id={message.id}>
        <MeetingInvite message={message} card={invite} time={time} />
      </div>
    );
  const missed = callMissedOf(message.meta);
  if (missed) {
    const Line = missed.from.kind === "agent" ? AgentMissedCall : MissedCall;
    return <Line message={message} line={missed} />;
  }
  return (
    <EventPill className="cn-pill" mark={<Icon name="micOff" size={14} />} time={time} data-message-id={message.id}>
      {serverBody(t, message.body, message.meta, i18n.language)}
    </EventPill>
  );
}

/** How long after a join its line still arrives with the newcomer waving. */
const JUST_JOINED_MS = 15_000;

/**
 * Who joined or left the channel, and who added them: one pill for everyone, with the first newcomer's face. Arriving
 * now, an agent's face waves (the kit's wave sticker) for a moment.
 */
function JoinLine({ message }: { message: Message }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const join = joinLineOf(message.meta);
  // Decided when it mounts: a line read later stays still.
  const [fresh] = useState(() => Date.now() - Date.parse(message.createdAt) < JUST_JOINED_MS);
  if (!join) return null;
  const nameOf = (m: { type: "person" | "agent"; id: string }) =>
    m.type === "agent" ? (dir.anyAgent(m.id)?.name ?? null) : (dir.memberById.get(m.id)?.name ?? null);
  const view = noticeView(message, {
    author: dir.authorName(message.author, message.meta),
    agentByHandle: () => null,
    nameOf,
    list: (names) => joinNames(names, t),
  });
  if (!view) return null;
  const first = join.members[0];
  const agent = first?.type === "agent" ? dir.anyAgent(first.id) : undefined;
  const mark = agent ? (
    fresh && join.kind === "joined" ? (
      <AgentSticker appearance={lookOf(agent)} mood="wave" playFor={WAVE_SECONDS} size={JOIN_FACE} />
    ) : (
      <AgentAvatar agentId={agent.id} name={agent.name} size="xs" />
    )
  ) : (
    // A person: the people mark, as other lines' icons (their initials would read as the line's first letter).
    <Icon name={join.kind === "joined" ? "personAdd" : "person"} size={14} />
  );
  return (
    <EventPill
      className="cn-pill"
      mark={mark}
      time={formatTime(i18n.language, message.createdAt)}
      data-message-id={message.id}
    >
      {/* Its plural form needs the count as a number. */}
      {t(
        view.key as "chat.notice.left",
        { ...view.values, count: Number(view.values.count) } as unknown as { who: string },
      )}
    </EventPill>
  );
}

/** The waving face in a join's pill: the size of the pill's other marks' faces. */
const JOIN_FACE = 18;

/** Under a reply that came at standard speed because Fast was refused (`meta.speedFallback`), with the way to the agent. */
export function SpeedFallbackLine({ agent }: { agent: Agent | undefined }) {
  const { t } = useTranslation();
  const openPanel = useOpenAgentPanel();
  return (
    <EventPill
      className="cn-pill cn-pill--part"
      mark={<Icon name="info" size={14} />}
      actions={
        openPanel && agent && seesDetails(agent) ? (
          <EventPillAction onClick={() => openPanel(agent.id)}>{t("chat.speedFallback.action")}</EventPillAction>
        ) : undefined
      }
    >
      {t("chat.speedFallback.text")}
    </EventPill>
  );
}

/** Under a reply that thought on another computer because the agent's own was full or away (`meta.spilled`). */
export function SpilledLine({ text }: { text: string }) {
  return (
    <EventPill className="cn-pill cn-pill--part" mark={<Icon name="computer" size={14} />}>
      {text}
    </EventPill>
  );
}

/**
 * Under a reply whose run went on with another AI account at its plan's limit (`meta.wentOn`): that account as its pill,
 * whose card says which plan it is and whose.
 */
export function WentOnLine({ account }: { account: RunAccount }) {
  return (
    <EventPill className="cn-pill cn-pill--part cn-pill--account" mark={<Icon name="layers" size={14} />}>
      <Trans i18nKey="accountSwitch.wentOn" components={{ to: <AccountRef account={account} /> }} />
    </EventPill>
  );
}

/** Who stopped a task, as its pill says it: the notice when there is one, else what the stopped reply knows. */
export interface StopWho {
  /** The notice the agent got (ADR 0128): who, their name and the reason given with the stop. */
  notice?: StoppedNotice | null;
  /** When the notice came. */
  at?: string;
  /** Without a notice: the person in the reply's meta. */
  byUserId?: string | null;
  /** Without a notice: the agent that stopped it at that person's word (the right hand). */
  byAgentId?: string | null;
}

/**
 * A stopped task as one pill: "You stopped Ada" only for who stopped it, "Ana stopped Ada" for anyone else, "Lodi
 * stopped Ada" when the right hand did at someone's word (with the reason given with the stop), its time, and
 * Continuar (`cont`, where the task can pick up again). `fallback`: its words when no person stopped it (the step
 * limit, stuck, its cause). Under the stopped reply when it is here (`run-canceled`), else in the notice's place.
 */
export function StopPill({
  agent,
  who,
  fallback,
  cont,
  className,
  messageId,
}: {
  agent: string;
  who: StopWho;
  fallback?: string | null;
  cont?: ReactNode;
  className?: string;
  messageId?: string;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const notice = who.notice ?? null;
  const byUserId = notice?.byUserId || who.byUserId || null;
  const stopper = stopperOf({ byUserId, byAgentId: notice?.byAgentId || who.byAgentId }, me.user.id);
  const reason = notice?.reason;
  const sentence =
    stopLine(t, agent, stopper, {
      agent: (id) => notice?.byAgentName || dir.anyAgent(id)?.name,
      person: (id) => notice?.byName || dir.memberById.get(id)?.name,
    }) ?? (byUserId || !fallback ? t("run.stopped") : fallback);
  return (
    <EventPill
      className={cx("cn-pill", className)}
      data-message-id={messageId}
      mark={<PixelStop size={12} dim />}
      time={who.at ? formatTime(i18n.language, who.at) : undefined}
      actions={cont}
    >
      {sentence}
      {reason && ` · ${t("taskManager.stopped.reason", { reason })}`}
    </EventPill>
  );
}

/**
 * The stopped tasks of a conversation: each notice by run, the runs whose stopped reply is drawn here, and the
 * stopped runs with nothing left to continue (`stopsMovedOn`).
 */
export interface StopsHere {
  notices: ReadonlyMap<string, { notice: StoppedNotice; at: string }>;
  replied: ReadonlySet<string>;
  movedOn: ReadonlySet<string>;
}

const StopsContext = createContext<StopsHere>({ notices: new Map(), replied: new Set(), movedOn: new Set() });
export const StopsProvider = StopsContext.Provider;

/**
 * One stop, one pill: a notice whose stopped reply is here (a saved reply that says it was canceled, or the run's live
 * block) is drawn in that reply's pill, never as a line of its own.
 */
export function stopsOf(
  messages: readonly Message[],
  live: readonly { runId: string; agentId: string; provisional?: boolean; goneAt?: number | null }[],
): StopsHere {
  const notices = new Map<string, { notice: StoppedNotice; at: string }>();
  const replied = new Set<string>(live.map((r) => r.runId));
  for (const m of messages) {
    const notice = stoppedNoticeOf(m.meta);
    if (notice) notices.set(notice.runId, { notice, at: m.createdAt });
    else if (m.author.type === "agent" && m.agentRunId && m.meta?.canceled) replied.add(m.agentRunId);
  }
  return {
    notices,
    replied,
    // At work for real: not a guess at who will answer, nor a block that ended and waits for its message.
    movedOn: stopsMovedOn(
      messages,
      live.filter((r) => !r.provisional && !r.goneAt).map((r) => r.agentId),
    ),
  };
}

/** The notice of the run a stopped reply belongs to, when the conversation has it. */
export const useStopNotice = (runId: string | null | undefined) => {
  const stops = useContext(StopsContext);
  return runId ? stops.notices.get(runId) : undefined;
};

/** Whether a stopped run's agent went on here (it works now, or wrote again): nothing left for "Continuar". */
export const useStopMovedOn = (runId: string | null | undefined) => useContext(StopsContext).movedOn.has(runId ?? "");

/** Whether a stopped task's notice has its reply's pill here, so draws nothing. */
export const useStopShownInReply = (runId: string) => useContext(StopsContext).replied.has(runId);

/** A stopped task's notice where its reply isn't in the conversation (stopped before it wrote): its pill alone. */
function StoppedLine({ message, notice }: { message: Message; notice: StoppedNotice }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  if (useStopShownInReply(notice.runId)) return null;
  const agent =
    message.author.type === "agent" ? dir.authorName(message.author, message.meta) : t("channel.unknownAgent");
  return (
    <StopPill agent={agent} who={{ notice, at: message.createdAt }} className="cn-stopped" messageId={message.id} />
  );
}

/**
 * "Pedir resposta" on what someone the agent doesn't answer wrote on GitHub: the agent answers them there, with this
 * person behind it. The line changes in place once the server has it; a refusal says why.
 */
function AnswerGitHub({ messageId }: { messageId: string }) {
  const { t } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      className="cn-github__action"
      size="sm"
      wrap
      loading={busy}
      onClick={() => {
        setBusy(true);
        void api.chat
          .answerGitHub(org.id, messageId)
          .catch((error: unknown) => toast.show(errorText(t, error), "error"))
          .finally(() => setBusy(false));
      }}
    >
      {t("chat.notice.github.ask")}
    </Button>
  );
}

/**
 * The routine an agent's message answers (ADR 0053 §7), on its name's line as a done reply's work is (ADR 0273,
 * addendum of 2026-12-14, second round): the routine's name after its mark, quiet, opening the routine's details in
 * place (`DetailsLink`); with the report it answers loaded here, "Ver relatório" after it unfolds that report (the
 * report's own line is folded into this message).
 */
export function RoutineVia({
  routine,
  report,
  open,
  onToggle,
}: {
  routine: RoutineReply;
  report: string | null;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <DetailsLink
        item={{ kind: "routine", id: routine.id }}
        className="msg-reminder msg-reminder--link"
        title={t("channel.routineTagTip")}
      >
        <span className="ac-iconline">
          <Icon name="routines" size={14} />
          <span>{routine.name}</span>
        </span>
      </DetailsLink>
      {report && (
        <Button
          variant="bare"
          className="msg-reminder msg-reminder--link msg-reminder--then"
          aria-expanded={open}
          onClick={onToggle}
        >
          {open ? t("channel.routineReportHide") : t("channel.routineReport")}
        </Button>
      )}
    </>
  );
}

/**
 * A reminder, on its name's line as a routine is: "Lembrete", opening the routine behind it in place when it has one,
 * then whom it is for (`forName` null: the viewer). Its words lose the mentions they open with: this says it.
 */
export function ReminderVia({ routineId, forName }: { routineId: string | null; forName: string | null }) {
  const { t } = useTranslation();
  const words = (
    <>
      <Icon name="bell" size={14} />
      {t("channel.reminder")}
    </>
  );
  return (
    <>
      {routineId ? (
        <DetailsLink
          item={{ kind: "routine", id: routineId }}
          className="msg-reminder msg-reminder--link"
          title={t("channel.reminderTip")}
        >
          {words}
        </DetailsLink>
      ) : (
        <span className="msg-reminder">{words}</span>
      )}
      <span className="msg-reminder msg-reminder--then">
        {forName ? t("channel.reminderFor", { name: forName }) : t("channel.reminderForYou")}
      </span>
    </>
  );
}

/**
 * An integration app's message (ADR 0251): its name, the "App" tag, and the outside sender it passed on, if any. Never a
 * profile: an app is no member.
 */
export function AppAuthorTags({ name, sender }: { name: string; sender: string | null }) {
  const { t } = useTranslation();
  return (
    <>
      <span className="ac-msg__name" title={t("integrations.appTip", { name })}>
        {name}
      </span>
      <span className="msg-reminder">{t("integrations.badge")}</span>
      {sender && (
        <span className="msg-reminder" title={t("integrations.senderTip", { sender, name })}>
          {t("integrations.sender", { sender })}
        </span>
      )}
    </>
  );
}

/**
 * A person's message sent through a connected AI app (ADR 0119): "via Claude", with the app's mark when known. A quiet
 * line beside the message's time (`Message`'s `mark`) in every look, who sent it through what on hover or a tap.
 */
export function AppViaMark({ via, person }: { via: AppVia; person: string }) {
  const { t } = useTranslation();
  const mark = via.brand ? APP_BRANDS[via.brand] : undefined;
  return (
    <MessageVia
      glyph={mark ? <ProviderLogo id={mark} size="xs" /> : <Icon name="link" size={14} />}
      label={t("apps.via", { name: via.name })}
      tip={t("apps.viaTip", { person, name: via.name })}
    />
  );
}

/**
 * An agent's message sent here for a person from another conversation: "on behalf of Ana", so the reader never takes
 * it for the agent's own words to them.
 */
export function AskedByTag({ person, agent, mine }: { person: string; agent: string; mine: boolean }) {
  const { t } = useTranslation();
  return (
    <span className="msg-reminder msg-via" title={t("chat.notice.askedByTip", { person, agent })}>
      <Icon name="person" size={14} />
      {mine ? t("chat.notice.askedByYou") : t("chat.notice.askedBy", { person })}
    </span>
  );
}

/**
 * A person's message written on the outside chat surface (ADR 0187): as `AppViaMark`, "via <surface>", or
 * "forwarded via" for someone else's words they passed on. A public post's opens that post (ADR 0322).
 */
export function SurfaceViaMark({ via, person }: { via: SurfaceVia; person: string }) {
  const { t, i18n } = useTranslation();
  const surface = surfaceViaName(
    via.surface,
    surfaceEntryOf(useSurfaceLinks().data, via.surface)?.surface?.name,
    i18n.language,
  );
  const kind = via.forwarded ? "forwarded" : "via";
  return (
    <MessageVia
      glyph={via.forwarded ? <Icon name="quote" size={14} /> : <SurfaceMark id={via.surface} size={14} />}
      label={t(`surface.${kind}`, { surface })}
      tip={t(`surface.${kind}Tip`, { person, surface })}
      href={via.url ?? undefined}
    />
  );
}

/** The report a routine's message answers, unfolded under it (its words, as the notice had them). */
export function RoutineReport({ text }: { text: string }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return (
    <div className="cn-report ac-msgcard">
      <MessageBody body={text} resolveMention={dir.mentionName} mentionTone={dir.mentionTone} />
    </div>
  );
}
