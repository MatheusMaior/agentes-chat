import type { MessagePin, OpenConversationThread, ThreadInfo } from "@agenteschat/client";
import {
  codingAppLabel,
  codingIndicator,
  openConversationThreads,
  useChannelThreads,
  useConversationCoding,
  usePins,
  useThreadInfo,
} from "@agenteschat/client";
import { threadWorkWord } from "@agenteschat/client/lib/agent-work";
import { relativeTime } from "@agenteschat/client/lib/format";
import { pinPreview } from "@agenteschat/client/lib/pins";
import { threadMessageCount, threadTitle } from "@agenteschat/client/lib/threads";
import { Button, Icon, ProviderLogo } from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AuthorFace } from "@/components/AgentAvatar";
import { useChannelActions } from "@/components/channel-actions";
import { useOrg } from "@/components/org-context";
import { SideSection } from "@/components/SideColumn";
import { useThreadControls, useThreadWork } from "@/components/threads/ThreadBits";
import { useDirectory } from "@/hooks/useDirectory";
import { useNow } from "@/hooks/useNow";
import { contextMenuHandler } from "@/lib/context-menu";

/** Threads listed before "See all". */
const THREADS = 3;

/**
 * What a channel's right column reads for its threads and pins, once: the column waits on both (with its files) before
 * it shows, so no section comes in over another one already showing.
 */
interface ThreadSideRead {
  threads: OpenConversationThread[];
  openOnly: boolean;
  /** More threads than the first page holds. */
  moreThreads: boolean;
  pending: boolean;
}

export interface ChannelSideRead extends ThreadSideRead {
  pins: MessagePin[];
}

/** Reuse the timeline's native threads. Only one summary read for the conversation,
 * including sessions above the chat's scrollback. No request per row. */
export function useThreadSideRead(channelId: string, place: "dm" | "channel", member = true): ThreadSideRead {
  const { org } = useOrg();
  const list = useChannelThreads(org.id, channelId, "all", member);
  const native = member && !list.isError ? (list.data?.threads ?? []) : [];
  const moreThreads = Boolean(member && list.data?.nextCursor);
  const enrich = member && !list.isError && (moreThreads || native.some((thread) => thread.state === "open"));
  const coding = useConversationCoding(org.id, channelId, enrich);
  const tasks = enrich && !coding.isError ? (coding.data ?? []) : [];
  const threads = openConversationThreads(native, tasks, channelId);
  // The channel column also lists closed discussions. Agent DMs show only open threads.
  if (place === "channel") {
    for (const thread of native) {
      if (thread.state === "closed") threads.push({ id: thread.id, thread, task: undefined });
    }
  }
  // App status is optional. It never blocks the computer or ordinary conversations.
  return { threads, moreThreads, openOnly: place === "dm", pending: list.isLoading };
}

/** The channel's threads (its newest activity first) and pins, for a member; nothing for anyone else. */
export function useChannelSideRead(channelId: string, member: boolean): ChannelSideRead {
  const { org } = useOrg();
  const read = useThreadSideRead(channelId, "channel", member);
  const pins = usePins(org.id, channelId, member);
  return {
    ...read,
    pins: pins.data ?? [],
    // Loading, not pending: a read that never runs (not a member, no pins here) waits on nothing.
    pending: read.pending || pins.isLoading,
  };
}

/**
 * The channel's threads, the newest activity first: each opens beside the conversation, as from its line in it; "See
 * all" opens Threads on this channel. None: no section.
 */
export function ChannelThreadsSection({
  channelId,
  read,
  onOpen,
}: {
  channelId: string;
  read: ThreadSideRead;
  onOpen?: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const actions = useChannelActions();
  const now = useNow(60_000);
  const controls = useThreadControls();
  const { threads, openOnly } = read;
  if (threads.length === 0 && !read.moreThreads) return null;
  const go = (threadId: string) => {
    onOpen?.();
    if (actions?.openThread) actions.openThread(threadId);
    else void navigate({ to: "/org/$orgId/threads/$threadId", params: { orgId: org.id, threadId } });
  };
  return (
    <SideSection
      id={openOnly ? "open-threads" : "threads"}
      title={t(openOnly ? "coding.openThreads" : "threads.popover.title")}
      {...(threads.length
        ? { count: read.moreThreads ? t("threads.popover.many", { count: threads.length }) : threads.length }
        : {})}
      action={
        <Link
          to="/org/$orgId/threads"
          params={{ orgId: org.id }}
          search={{ channel: channelId }}
          className="side-sec__all"
        >
          {t("sideColumn.seeAllThreads")}
        </Link>
      }
    >
      {threads.length > 0 && (
        <ul className="side-rows side-rows--threads">
          {threads.slice(0, THREADS).map(({ id, task, thread }) => {
            const authorName = thread ? dir.authorName(thread.rootAuthor as Parameters<typeof dir.authorName>[0]) : "";
            const title =
              thread?.title?.trim() ||
              task?.title?.trim() ||
              (thread && threadTitle(thread, undefined, t("channel.deleted"))) ||
              t("sideColumn.threadBy", { name: authorName });
            const status = task?.provider && task.state ? codingIndicator({ ...task, state: task.state }, true) : null;
            return (
              <SideThread key={id} id={id} thread={thread} title={title} onOpen={() => go(id)} controls={controls}>
                {status && task?.provider ? (
                  <>
                    <ProviderLogo id={task.provider} size="md" />
                    <span className="side-row__text">
                      <span className="side-row__title ac-captop">{title}</span>
                      <span className="side-row__sub">
                        {codingAppLabel(task.provider)}
                        {" · "}
                        <span data-tone={status.tone}>{t(status.key)}</span>
                      </span>
                    </span>
                  </>
                ) : (
                  thread && (
                    <SideLine
                      thread={thread}
                      author={thread.rootAuthor}
                      authorName={authorName}
                      title={title}
                      at={thread.lastActivityAt}
                      when={relativeTime(t, i18n.language, thread.lastActivityAt, new Date(now))}
                      sub={[
                        t("threads.messages", { count: threadMessageCount(thread) }),
                        thread.state === "closed" && t("threads.status.closed"),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    />
                  )
                )}
              </SideThread>
            );
          })}
        </ul>
      )}
      {controls.dialog}
    </SideSection>
  );
}

function SideThread({
  id,
  thread,
  title,
  onOpen,
  controls,
  children,
}: {
  id: string;
  thread: ThreadInfo | undefined;
  title: string;
  onOpen: () => void;
  controls: ReturnType<typeof useThreadControls>;
  children: ReactNode;
}) {
  const { org } = useOrg();
  const { t } = useTranslation();
  // A coding summary can point beyond the first page. Only those rows lack permissions and work state.
  const detail = useThreadInfo(org.id, thread ? null : id);
  const info = thread ?? detail.data;
  const action = info?.state === "closed" ? "reopen" : "close";
  const icon = action === "close" ? "check" : "refresh";
  const label = t(`threads.actions.${action}`);
  const run = info?.canManage && info.state !== "archived" ? () => controls.request([info], action) : null;
  return (
    <li
      className="side-thread"
      onContextMenu={contextMenuHandler(() =>
        run
          ? [
              { kind: "header", label: title },
              { kind: "item", id: action, icon, label, run, disabled: controls.pending },
            ]
          : [],
      )}
    >
      <Button variant="ghost" className="side-row side-row--press" title={title} onClick={onOpen}>
        {children}
      </Button>
      {run && (
        <Button
          className="side-thread__action"
          variant="ghost"
          size="sm"
          iconOnly
          icon={icon}
          aria-label={label}
          title={label}
          disabled={controls.pending}
          onClick={run}
        />
      )}
    </li>
  );
}

/**
 * The channel's pins, the latest first, every one (a pin is a choice, never a flood): its words on the line, who wrote
 * it under them; a press goes to the message (a thread's opens its thread at it). None: no section (the pinned bar
 * over the conversation still shows the latest).
 */
export function ChannelPinsSection({ read }: { read: ChannelSideRead }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const actions = useChannelActions();
  const now = useNow(60_000);
  const { pins } = read;
  if (pins.length === 0) return null;
  const go = (p: MessagePin) => {
    if (p.threadId && actions?.openThread) actions.openThread(p.threadId, p.messageId);
    else actions?.jumpTo?.(p.messageId);
  };
  return (
    <SideSection id="pins" title={t("channel.pins.title")} count={pins.length}>
      <ul className="side-rows">
        {pins.map((p) => (
          <li key={p.messageId}>
            <Button variant="ghost" className="side-row side-row--press" title={pinPreview(t, p)} onClick={() => go(p)}>
              <SideLine
                author={p.message.author}
                authorName={dir.authorName(p.message.author, p.message.meta)}
                title={pinPreview(t, p)}
                at={p.message.createdAt}
                when={relativeTime(t, i18n.language, p.message.createdAt, new Date(now))}
                sub={dir.authorName(p.message.author, p.message.meta)}
              />
            </Button>
          </li>
        ))}
      </ul>
    </SideSection>
  );
}

/**
 * In DM details ordinary threads use the same tile as the coding apps. Channel threads and pins keep the author.
 */
function SideLine({
  thread,
  author,
  authorName,
  title,
  at,
  when,
  sub,
}: {
  thread?: ThreadInfo;
  author: { type: string; id: string | null };
  authorName: string;
  title: string;
  at: string;
  when: string;
  sub: ReactNode;
}) {
  const work = useThreadWork(thread);
  const { t, i18n } = useTranslation();
  const face = thread ? ({ size: "md" } as const) : ({ size: "sm", className: "side-row__pin-face" } as const);
  const time = (
    <time className="side-row__time" dateTime={at}>
      {when}
    </time>
  );
  return (
    <>
      {thread?.channelKind === "dm" ? (
        <span className="ac-brand ac-brand--md ac-brand--mono" aria-hidden="true">
          <Icon name="thread" />
        </span>
      ) : (
        <AuthorFace author={author} name={authorName} {...face} running={work?.agentId === author.id} />
      )}
      <span className="side-row__text">
        <span className="side-row__line ac-captop">
          <span className="side-row__title">{title}</span>
          {!thread && time}
        </span>
        <span className="side-row__sub">
          {work ? threadWorkWord(t, work.state, { at: work.laterAt, locale: i18n.language }) : sub}
          {thread && !work && time}
        </span>
      </span>
    </>
  );
}
