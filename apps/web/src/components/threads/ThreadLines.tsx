import type { Actor, Message, ThreadInfo, ThreadStartMeta } from "@agenteschat/client";
import { repliesUnder, runsInChannel, useChannelThreads, usePrefetchConversation } from "@agenteschat/client";
import {
  returnClock,
  type ThreadWorkState,
  threadWorkState,
  threadWorkTone,
  threadWorkWord,
  WORK_TICK_MS,
  workTime,
} from "@agenteschat/client/lib/agent-work";
import { formatTime, joinNames, relativeTime } from "@agenteschat/client/lib/format";
import { threadMessageCount, threadStatus, threadTitle } from "@agenteschat/client/lib/threads";
import { AvatarStack, Button, CountBadge, Icon } from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar, AuthorFace, WorkingFace } from "@/components/AgentAvatar";
import { actorKey, useActors } from "@/components/actors";
import { useChannelActions } from "@/components/channel-actions";
import { HeaderList } from "@/components/HeaderList";
import { useNow } from "@/components/missions/MissionBits";
import { useOrg } from "@/components/org-context";
import { WaitMark } from "@/components/RequestCard";
import { UnreadCount } from "@/components/Sidebar";
import { useDirectory } from "@/hooks/useDirectory";
import { useStorePart, type ValueStore } from "@/lib/value-store";
import { useStreams } from "@/realtime/context";
import { ThreadStatusChip, useThreadWork } from "./ThreadBits";
import "./threads.css";
import { ErrorState, LoadingList } from "@/components/Loading";

/**
 * What a channel shows of its threads:
 * the quiet marker where a range became a thread's context, the stub once it
 * left the channel, one line per closed thread, and "Threads (N)" in the header.
 */

export interface ChannelThreadsView {
  /** This channel's threads by root id (open and closed; archived ones aren't shown). */
  byId: Map<string, ThreadInfo>;
  /** "Responder" threads by the message their line sits under, with how many replies went to the panel. */
  lines: Map<string, { thread: ThreadInfo; count: number }>;
}

const NO_VIEW: ValueStore<ChannelThreadsView | null> = { get: () => null, subscribe: () => () => {} };
/**
 * The channel's threads (none in a thread view), as a store (`useValueStore`): each row reads its own thread
 * (`useChannelThread`), so a reply landing in one redraws the row it is under, not every row.
 */
export const ChannelThreadsContext = createContext<ValueStore<ChannelThreadsView | null>>(NO_VIEW);
/** The whole view, for what lays the rows out. */
export const useChannelThreadsView = () => useStorePart(useContext(ChannelThreadsContext), (view) => view);
/** The part of the view a row reads (its thread's line, whether the channel knows its thread). */
export const useChannelThread = <P,>(pick: (view: ChannelThreadsView | null) => P) =>
  useStorePart(useContext(ChannelThreadsContext), pick);
/** The thread open in the panel beside the channel: its line shows pressed. */
export const OpenThreadContext = createContext<string | null>(null);

/**
 * "Abrir" for a thread: in a channel, the panel beside it; elsewhere, the
 * thread's own page. `reply` goes straight to its composer.
 */
export function OpenThread({
  threadId,
  channelId,
  reply,
  pressed,
  label,
  title,
  answer,
  className,
  children,
}: {
  threadId: string;
  channelId: string;
  reply?: boolean;
  /** Open in the panel right now. */
  pressed?: boolean;
  label?: string;
  title?: string;
  /** A pending question can open with the usual reply field focused. */
  answer?: Message | undefined;
  className?: string;
  children: ReactNode;
}) {
  const { org } = useOrg();
  const actions = useChannelActions();
  // Pointed at or focused: its replies load before the click, so it opens on them, at its end, in one paint.
  const prefetch = usePrefetchConversation(org.id);
  const warm = () => prefetch(channelId, threadId);
  if (actions?.openThread) {
    return (
      <button
        type="button"
        className={className}
        aria-pressed={pressed}
        aria-label={label}
        title={title}
        onPointerEnter={warm}
        onFocus={warm}
        onClick={() => (answer && actions.reply ? actions.reply(answer) : actions.openThread?.(threadId))}
      >
        {children}
      </button>
    );
  }
  return (
    <Link
      onPointerEnter={warm}
      onFocus={warm}
      className={className}
      aria-label={label}
      title={title}
      to="/org/$orgId/threads/$threadId"
      params={{ orgId: org.id, threadId }}
      search={reply ? { reply: true } : undefined}
    >
      {children}
    </Link>
  );
}

/**
 * Under a message someone answered with "Responder":
 * who is in it, "N respostas", how its work stands (ADR 0084 addendum: Esperando você, Trabalhando, what it waits on,
 * work handed off from it included) and for how long, else the last reply's time. Opens the thread in the panel beside
 * the channel; pressed while open there. Its unread for me wears the red count its channel has in the sidebar.
 */
export function ThreadReplyLine({ thread, count }: { thread: ThreadInfo; count: number }) {
  const { t } = useTranslation();
  const openId = useContext(OpenThreadContext);
  const work = useThreadWork(thread);
  const people = thread.participants.flatMap((p) => (p.id && p.type !== "app" ? [{ type: p.type, id: p.id }] : []));
  const at = thread.lastMessage?.createdAt ?? thread.lastActivityAt;
  const replies = t("threads.line.replies", { count });
  const open = openId === thread.id;
  const unread = open ? 0 : (thread.unread ?? 0);
  return (
    <OpenThread threadId={thread.id} channelId={thread.channelId} className="thread-line" pressed={open}>
      <ThreadLineBody people={people} label={replies} work={work} at={at} closed={thread.state === "closed"} />
      {unread > 0 && <UnreadCount count={unread} mentions />}
    </OpenThread>
  );
}

/**
 * Under a message in a channel that replies in threads (ADR 0214), while its agents work and no reply exists yet:
 * "Ada está respondendo na thread", opening the thread. Once a reply lands, the thread's own line takes its place.
 */
export function ThreadReplyingLine({ messageId, channelId }: { messageId: string; channelId: string }) {
  const { t } = useTranslation();
  const actors = useActors();
  const openId = useContext(OpenThreadContext);
  const agentIds = useStreams((s) =>
    [
      ...new Set(
        runsInChannel(s, channelId)
          .filter((r) => repliesUnder(r, messageId))
          .map((r) => r.agentId),
      ),
    ].join(","),
  );
  if (!agentIds) return null;
  const people = agentIds.split(",").map((id) => ({ type: "agent" as const, id }));
  return (
    <OpenThread threadId={messageId} channelId={channelId} className="thread-line" pressed={openId === messageId}>
      <ThreadLineBody
        people={people}
        replying
        label={t("threads.line.replying", {
          count: people.length,
          names: joinNames(
            people.map((p) => actors.name(p)),
            t,
          ),
        })}
      />
    </OpenThread>
  );
}

/** What a thread's work shows in its line: its state, since when, whose face is at work, a return's time. */
export interface ThreadLineWork {
  state: ThreadWorkState;
  since?: string | null;
  agentId?: string | null;
  laterAt?: string | null;
}

/**
 * The words of a thread line (inside `.thread-line`), for a "Responder" thread and a task's conversation alike: who
 * is in it (three framed faces, agents and people one size), the count, what it needs, when it last moved.
 */
export function ThreadLineBody({
  people,
  label,
  work,
  at,
  replying = false,
  closed = false,
}: {
  people: Actor[];
  label: string;
  work?: ThreadLineWork | null;
  at?: string | null;
  /** Every agent in it is replying now: each face wears its own aura. */
  replying?: boolean;
  /** It closed (by itself, its work done): a check and "Fechada" where a state shows. */
  closed?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const actors = useActors();
  // While a state shows, how long it has held takes the place of the last reply's time: never two clocks.
  const now = useNow(Boolean(work?.since || work?.laterAt), WORK_TICK_MS);
  const held = work ? workTime(i18n.language, work.since, now) : null;
  const shown = people.slice(0, 3);
  // The agent at work wears its aura on its face here (ADR 0084 §26); its face not among the three, its small face at
  // work is the state's mark.
  const worker = work?.state === "working" ? (work.agentId ?? null) : null;
  const atWork = (p: Actor) => p.type === "agent" && (replying || p.id === worker);
  const workerShown = shown.some(atWork);
  return (
    <>
      <span className="thread-line__who" aria-hidden="true">
        <AvatarStack>
          {shown.map((p) => (
            <ActorAvatar key={actorKey(p)} actor={p} name={actors.name(p)} size="xs" framed running={atWork(p)} />
          ))}
        </AvatarStack>
      </span>
      <b>{label}</b>
      {work && (
        <span className={`thread-line__state thread-line__state--${threadWorkTone(work.state)}`}>
          {work.state === "needsYou" ? (
            <WaitMark still />
          ) : work.state === "working" ? (
            !workerShown && <WorkingFace agentId={worker} />
          ) : (
            <Icon name="clock" size={14} className="thread-line__clock" />
          )}
          <span className="thread-line__state-words">
            {threadWorkWord(t, work.state, { at: work.laterAt, locale: i18n.language, now })}
          </span>
        </span>
      )}
      {closed && !work && (
        <span className="thread-line__state thread-line__state--neutral">
          <Icon name="check" size={14} />
          <span className="thread-line__state-words">{t("threads.status.closed")}</span>
        </span>
      )}
      {/* Where the words go to screen readers (a phone-wide window), a return keeps its time in sight. */}
      {work?.state === "later" && work.laterAt && (
        <span className="thread-line__when thread-line__later-at" aria-hidden="true">
          <span className="thread-line__dot">·</span>
          <span className="thread-line__held">{returnClock(t, i18n.language, work.laterAt, now)}</span>
        </span>
      )}
      {(work ? held : at) && (
        <span className="thread-line__when">
          <span className="thread-line__dot" aria-hidden="true">
            ·
          </span>
          {work ? (
            <span className="thread-line__held">{held}</span>
          ) : (
            at && <time dateTime={at}>{relativeTime(t, i18n.language, at)}</time>
          )}
        </span>
      )}
    </>
  );
}

/**
 * The root of a thread made from a range. In context: "Este trecho virou
 * contexto da thread …" under the range. Moved: the stub "N mensagens
 * movidas para a thread …". Never a normal message.
 */
export function ThreadStartLine({
  message,
  start,
  thread,
}: {
  message: Message;
  start: ThreadStartMeta;
  thread?: ThreadInfo;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const title = thread ? threadTitle(thread, dir.mentionName, t("channel.deleted")) : start.title;
  const moved = thread?.context?.moved ?? start.moved;
  const open = (
    <Button size="sm" variant={moved ? "default" : "ghost"} asChild>
      <OpenThread threadId={message.id} channelId={message.channelId}>
        <Icon name="thread" size={16} />
        {t("threads.line.open")}
      </OpenThread>
    </Button>
  );
  if (moved) {
    const count = start.movedCount || thread?.replyCount || start.count;
    return (
      <div className="thread-stub" data-message-id={message.id}>
        <span className="thread-stub__icon" aria-hidden="true">
          <Icon name="thread" size={16} />
        </span>
        <span className="thread-stub__text">
          {t("threads.line.moved", { count, title })}
          <small>
            {t("threads.line.by", {
              name: dir.authorName(message.author, message.meta),
              time: formatTime(i18n.language, message.createdAt),
            })}
          </small>
        </span>
        {open}
      </div>
    );
  }
  // In context: one quiet line, its link as text (the range above stays the conversation).
  return (
    <div className="thread-marker ac-iconline" data-message-id={message.id}>
      <Icon name="link" size={14} />
      <span>{t("threads.line.context", { title })}</span>
      <span aria-hidden="true">·</span>
      <OpenThread className="thread-marker__open" threadId={message.id} channelId={message.channelId}>
        {t("threads.line.open")}
      </OpenThread>
    </div>
  );
}

/**
 * A thread someone closed is one compact line in its channel, in its root's place: "Thread fechada · título ·
 * N mensagens". One that closed by itself keeps its root and its replies' line (`ThreadReplyLine`).
 */
export function ClosedThreadLine({ thread }: { thread: ThreadInfo }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return (
    <div className="thread-closed" data-message-id={thread.id}>
      <span className="thread-closed__text ac-iconline">
        <Icon name="check" size={16} />
        <span>
          {t("threads.line.closed", {
            title: threadTitle(thread, dir.mentionName, t("channel.deleted")),
            count: threadMessageCount(thread),
          })}
        </span>
      </span>
      <span className="thread-closed__actions">
        <Button variant="link" asChild>
          <OpenThread threadId={thread.id} channelId={thread.channelId}>
            {t("threads.line.openShort")}
          </OpenThread>
        </Button>
        <Button variant="link" asChild>
          <OpenThread threadId={thread.id} channelId={thread.channelId} reply>
            {t("threads.line.reply")}
          </OpenThread>
        </Button>
      </span>
    </div>
  );
}

/** Under the timeline: archived threads aren't shown here, and where to find them. */
export function ArchivedThreadsNote({ channelId, count }: { channelId: string; count: number }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  if (count === 0) return null;
  return (
    <div className="thread-closed thread-closed--quiet">
      <span className="thread-closed__text ac-iconline">
        <Icon name="archiveBox" size={16} />
        <span>{t("threads.line.archived", { count })}</span>
      </span>
      <span className="thread-closed__actions">
        <Button variant="link" asChild>
          <Link to="/org/$orgId/threads" params={{ orgId: org.id }} search={{ tab: "archived", channel: channelId }}>
            {t("threads.line.see")}
          </Link>
        </Button>
      </span>
    </div>
  );
}

/** The channel header's "Threads (N)": a popover with this channel's threads and their state. `sheet`: on the members sheet. */
export function ChannelThreadsButton({
  channelId,
  channelName,
  sheet,
}: {
  channelId: string;
  channelName: string;
  sheet?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const actions = useChannelActions();
  const [open, setOpen] = useState(false);
  const list = useChannelThreads(org.id, channelId, "all");
  const archived = useChannelThreads(org.id, channelId, "archived");
  const threads = list.data?.threads ?? [];
  const more = Boolean(list.data?.nextCursor);
  const count = more ? t("threads.popover.many", { count: threads.length }) : String(threads.length);
  const archivedCount = archived.data?.threads.length ?? 0;
  const go = (threadId: string) => {
    setOpen(false);
    if (actions?.openThread) actions.openThread(threadId);
    else void navigate({ to: "/org/$orgId/threads/$threadId", params: { orgId: org.id, threadId } });
  };
  return (
    <HeaderList
      sheet={sheet}
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="thread-pop"
      label={t("threads.popover.label", { channel: channelName })}
      title={t("threads.popover.in", { channel: channelName })}
      head={
        <div className="thread-pop__head">
          <b>{t("threads.popover.in", { channel: channelName })}</b>
          <small>
            {archivedCount > 0
              ? t("threads.popover.countArchived", { count: threads.length, archived: archivedCount })
              : threads.length}
          </small>
        </div>
      }
      trigger={
        <button
          type="button"
          className="ac-btn ac-btn--ghost ac-btn--icon channel__icon channel__threads"
          aria-label={t("threads.popover.button", { count: threads.length })}
          title={t("threads.popover.title")}
        >
          <Icon name="thread" />
          {threads.length > 0 && <CountBadge className="channel__icon-count">{count}</CountBadge>}
        </button>
      }
    >
      {list.isLoading && <LoadingList count={3} />}
      {list.isError && !list.data && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {list.isSuccess && threads.length === 0 && <p className="thread-pop__empty">{t("threads.popover.empty")}</p>}
      <div className="thread-pop__list">
        {threads.map((thread) => (
          <button
            key={thread.id}
            type="button"
            className="thread-pop__row ac-mediarow ac-mediarow--beside"
            onClick={() => go(thread.id)}
          >
            <span className="ac-mediarow__face">
              <AuthorFace author={thread.rootAuthor} name={dir.authorName(thread.rootAuthor)} size="md" />
            </span>
            <span className="ac-mediarow__head thread-pop__name ac-captop">
              <b>{threadTitle(thread, dir.mentionName, t("channel.deleted"))}</b>
            </span>
            {(threadStatus(thread) !== "open" || threadWorkState(thread)) && (
              <span className="ac-mediarow__end ac-captop">
                <ThreadStatusChip thread={thread} face />
              </span>
            )}
            <small className="ac-mediarow__body thread-pop__sub">
              {t("threads.messages", { count: threadMessageCount(thread) })} ·{" "}
              {relativeTime(t, i18n.language, thread.lastActivityAt)}
            </small>
          </button>
        ))}
      </div>
      {/* TODO(missions): "Nova missão aqui" goes in this footer when missions land (ADR 0029 §3). */}
      <div className="thread-pop__foot">
        <Button size="sm" asChild>
          <Link
            to="/org/$orgId/threads"
            params={{ orgId: org.id }}
            search={{ channel: channelId }}
            onClick={() => setOpen(false)}
          >
            {t("threads.popover.seeAll")}
            <Icon name="chevronRight" size={16} />
          </Link>
        </Button>
      </div>
    </HeaderList>
  );
}
