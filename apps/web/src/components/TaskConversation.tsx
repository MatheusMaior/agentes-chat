import type { Issue } from "@agenteschat/client";
import { runsInChannel, useTaskConversation, useTaskUnread } from "@agenteschat/client";
import { badgeCount } from "@agenteschat/client/lib/unread";
import { CountBadge } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { InTaskConversation } from "@/components/InPlace";
import { useOrg } from "@/components/org-context";
import { ChannelSkeleton } from "@/pages/ChannelPage";
import { ThreadPage } from "@/pages/ThreadPage";
import { useStreams } from "@/realtime/context";

/*
 * A task's conversation (ADR 0145), the first tab of its dialog and page: the thread its work goes on in, or its
 * own (ADR 0334). Its messages, composer, runs, receipts and stop are the chat's; its card on the board has its count.
 */

/** Someone's turn is live in its conversation now (the card's `working` lags until it refetches). */
export function useTaskLive(issue: Pick<Issue, "conversation">) {
  const at = issue.conversation;
  // Its work's thread shares the channel with other talks.
  const live = useStreams((s) => !!at && runsInChannel(s, at.channelId).some((r) => r.threadId === at.rootId));
  return Boolean(issue.conversation?.working) || live;
}

/** Mentions of me in a task's conversation that I haven't read there: red, as a channel's in the sidebar. */
export function TaskMentions({ issue }: { issue: Pick<Issue, "id"> }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { mentions } = useTaskUnread(org.id, issue.id);
  if (mentions === 0) return null;
  return (
    <CountBadge className="task-talk__mentions" role="img" aria-label={t("shell.unreadMentions", { count: mentions })}>
      {badgeCount(mentions)}
    </CountBadge>
  );
}

/** "Conversation" on the task's tabs: a reply I haven't read there darkens it, a mention of me adds its red number. */
export function TaskConversationTab({ issue }: { issue: Pick<Issue, "id"> }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { unread } = useTaskUnread(org.id, issue.id);
  return (
    <span className="task-talk__tab" data-unread={unread > 0 || undefined}>
      {t("issues.conversation.button")}
      <TaskMentions issue={issue} />
    </span>
  );
}

/** The conversation in its tab: the thread itself, at `focusMessageId` when a link or a notice named one. */
export function TaskConversation({
  issue,
  focusMessageId,
  onClose,
}: {
  issue: Issue;
  focusMessageId?: string;
  onClose: () => void;
}) {
  const { org } = useOrg();
  const at = useTaskConversation(org.id, issue, true);
  return (
    <div className="task-talk">
      {at ? (
        <InTaskConversation.Provider value={true}>
          <ThreadPage threadId={at.rootId} focusMessageId={focusMessageId} onClose={onClose} escInside headless />
        </InTaskConversation.Provider>
      ) : (
        <ChannelSkeleton thread panel />
      )}
    </div>
  );
}
