import { ApiError, useThreadInfo, useThreadMission } from "@agenteschat/client";
import { isOpenMission } from "@agenteschat/client/lib/missions";
import { threadTitle } from "@agenteschat/client/lib/threads";
import { Button, EmptyState, OPEN_LAYER } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/Loading";
import { FileOrigin, isFileThread, useFileThread } from "@/components/live/TalkBits";
import { Main } from "@/components/Main";
import { MissionJoinNote, MissionThreadHeader } from "@/components/missions/MissionHeader";
import { useOrg } from "@/components/org-context";
import { TaskConversationHeader } from "@/components/TaskConversationHeader";
import { ArchivedNote, ContextBlock, ThreadHeader, ThreadOrigin } from "@/components/threads/ThreadView";
import { useDirectory } from "@/hooks/useDirectory";
import { useEscClose } from "@/hooks/useEscClose";
import { usePageTitle } from "@/lib/page-title";
import { ChannelPage, ChannelSkeleton } from "./ChannelPage";

/**
 * A thread: its header, where it came from and its
 * context block on top, then its conversation with the channel's own rows,
 * live runs and composer (ChannelPage in thread mode). Archived: read only.
 * A mission's thread has the mission as its header (plan strip, what runs, sessions).
 * `onClose`: shown in the panel beside its channel, not as a page.
 */
export function ThreadPage({
  threadId,
  reply,
  focusMessageId,
  onClose,
  onGone,
  onBack,
  onSeeInChannel,
  escInside,
  headless,
}: {
  threadId: string;
  reply?: boolean;
  /** Open at this message (a card someone was sent to). */
  focusMessageId?: string;
  onClose?: () => void;
  /** In the panel: the thread doesn't exist or isn't mine to read (an old link), so the panel gives way. */
  onGone?: () => void;
  /** In the panel, opened from the search's results: back to them (Esc too). */
  onBack?: () => void;
  /** In the panel: "Ver em #canal" jumps to this message in the channel beside it instead of navigating (false: not
   * that channel's thread). */
  onSeeInChannel?: (messageId: string, channelId: string) => boolean;
  /** Docked beside what it is about (a live file's conversation, ADR 0199): Esc closes it only from inside it. */
  escInside?: boolean;
  /** No header of its own: the viewer around a file's comments (ADR 0208) has the file's name and its toggle. */
  headless?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  useEscClose(escInside ? undefined : (onBack ?? onClose));
  const info = useThreadInfo(org.id, threadId);
  const thread = info.data;
  const dir = useDirectory(org.id);
  // A thread's own page names the tab after it; in a panel, the page beside it keeps the tab.
  usePageTitle(onClose ? null : [thread && threadTitle(thread, dir.mentionName, t("channel.deleted"))]);
  // A live file's conversation (ADR 0199): named after the file's kind, with where the file was made on top.
  const file = useFileThread(thread);
  // A thread with a mission (ADR 0029): the mission header; who only reads gets a note.
  const mission = useThreadMission(org.id, threadId).data ?? null;
  const loaded = Boolean(thread);
  // "Responder" (a closed thread's line, a message in the channel): straight to the composer. Never out of a card,
  // menu or list the person opened meanwhile: losing the focus would close it under them.
  useEffect(() => {
    if (!reply || !loaded) return;
    const timer = setTimeout(() => {
      if (!document.activeElement?.closest(OPEN_LAYER)) document.getElementById(`composer-${threadId}`)?.focus();
    }, 80);
    return () => clearTimeout(timer);
  }, [reply, loaded, threadId]);
  const gone = info.error instanceof ApiError && (info.error.status === 404 || info.error.status === 403);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when found gone; the handler changes every render
  useEffect(() => {
    if (gone) onGone?.();
  }, [gone]);
  // Not in any list this device holds yet (a link, a notification): the thread's own skeleton, once.
  if (info.isPending) return <ChannelSkeleton thread panel={Boolean(onClose)} />;
  if (!thread) {
    const body = gone ? (
      <div className="page page--mid">
        <EmptyState
          icon="thread"
          size={onClose ? "panel" : "page"}
          title={t("threads.view.notFoundTitle")}
          actions={
            // In the side panel its close is the way out.
            onClose ? undefined : (
              <Button asChild>
                <Link to="/">{t("empty.goHome")}</Link>
              </Button>
            )
          }
        >
          {t("threads.view.notFound")}
        </EmptyState>
      </div>
    ) : (
      <ErrorState error={info.error} onRetry={() => void info.refetch()} />
    );
    return onClose ? <section className="thread-panel__missing">{body}</section> : <Main>{body}</Main>;
  }
  const archived = thread.state === "archived";
  // A task's conversation (ADR 0145): its own header and box; the task's screen around it is its title and state.
  // A live file's is the same (ADR 0199), the file beside it.
  const task = thread.channelKind === "task";
  const isFile = isFileThread(thread);
  const kind = file?.kind ?? "file";
  return (
    <ChannelPage
      channelId={thread.channelId}
      thread={thread}
      focusMessageId={focusMessageId}
      // A DM isn't in the channel list: the thread's own view of where it lives is enough here.
      fallback={{
        id: thread.channelId,
        name: thread.channelName,
        topic: "",
        visibility: "private",
        isMember: true,
        createdAt: thread.createdAt,
      }}
      chrome={{
        onSeeInChannel,
        // A mission's thread: its header is the mission's (no card floating over the messages).
        header: headless ? (
          () => null
        ) : isFile ? (
          <TaskConversationHeader
            thread={thread}
            onClose={onClose}
            title={t(`live.conversation.title.${kind}` as "live.conversation.title.file")}
            closeLabel={t("live.conversation.close")}
          />
        ) : task ? (
          <TaskConversationHeader thread={thread} onClose={onClose} />
        ) : mission && !onClose ? (
          <MissionThreadHeader thread={thread} mission={mission} />
        ) : (
          ({ session }) => (
            <ThreadHeader
              session={session}
              thread={thread}
              onClose={onClose}
              onBack={onBack}
              onSeeInChannel={onSeeInChannel}
            />
          )
        ),
        top: isFile ? (
          file && <FileOrigin artifactId={file.artifactId} kind={file.kind} />
        ) : (
          <>
            <ThreadOrigin thread={thread} />
            <ContextBlock thread={thread} />
          </>
        ),
        composerNote:
          mission && isOpenMission(mission) && mission.role === "none" ? (
            <MissionJoinNote mission={mission} />
          ) : undefined,
        composerLabel: isFile
          ? t(`live.conversation.placeholder.${kind}` as "live.conversation.placeholder.file")
          : task
            ? t("issues.commentPlaceholder")
            : t("threads.view.composer"),
        composerReplacement: archived ? <ArchivedNote thread={thread} /> : undefined,
        panel: Boolean(onClose),
        // A person's reply here makes it a "Responder" thread (its replies leave the channel's timeline),
        // except a mission's or a range's, which the channel already shows as their own card or marker.
        openThread: !task && !isFile && !thread.mission && !thread.context,
        task: task || isFile,
      }}
    />
  );
}
