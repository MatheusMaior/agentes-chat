import {
  codingAcknowledged,
  codingAppLabel,
  codingIndicator,
  codingThreadLink,
  type Message,
  type ThreadInfo,
  useCodingTask,
} from "@agenteschat/client";
import { Disclosure, Icon, ProviderLogo } from "@agenteschat/ui";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { useChannelActions } from "@/components/channel-actions";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { OpenThread, OpenThreadContext } from "@/components/threads/ThreadLines";
import { CodingDetails } from "./CodingSideSection";
import { CodingStatus } from "./CodingThread";
import "./coding-task.css";

/** A launch in the main chat is a thread link. Existing discussions can have multiple launches,
 * each with its own details. No session is selected on behalf of someone writing in that discussion. */
export function CodingTaskCard({
  id,
  message,
  agent,
  fallback,
  readOnly,
  thread,
}: {
  id: string;
  message: Message;
  agent: string;
  fallback: string;
  readOnly: boolean;
  thread: ThreadInfo | undefined;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actions = useChannelActions();
  const openId = useContext(OpenThreadContext);
  const { data, task, act } = useCodingTask(org.id, id);
  const acknowledged = codingAcknowledged(message);
  // The acknowledgement itself owns the thread. Its link works before the first
  // reply, outside the loaded thread list, and even if the status read fails.
  if (
    actions?.openThread &&
    !message.threadId &&
    (acknowledged || thread?.id === message.id || data?.threadId === message.id)
  ) {
    const current = !task.isError && data?.id === id && data.threadId === message.id ? data : undefined;
    const status = current && codingIndicator(current, readOnly);
    const link = codingThreadLink(current, readOnly);
    const canReply = link === "threads.view.composer" && actions.reply;
    const via = current && t("coding.via", { agent, app: codingAppLabel(current.provider) });
    const title = thread?.title?.trim() || current?.title || fallback;
    const replies = thread?.replyCount ? t("threads.line.replies", { count: thread.replyCount }) : null;
    const words = t(link);
    const action =
      acknowledged && link !== status?.key ? words : t(canReply ? "threads.view.composer" : "coding.openThread");
    const details = [via, title, replies, status && t(status.key)].filter(Boolean).join(" · ");
    const label = [details, action].join(" · ");
    return (
      <OpenThread
        threadId={message.id}
        channelId={message.channelId}
        className="thread-line coding-thread-line"
        pressed={message.id === openId}
        label={label}
        title={details}
        answer={canReply ? message : undefined}
      >
        {current ? <ProviderLogo id={current.provider} size="xs" /> : <Icon name="thread" size={14} />}
        <span
          className="coding-entry__link"
          data-tone={canReply ? "attention" : status?.tone === "danger" ? "danger" : undefined}
        >
          {acknowledged ? words : title}
        </span>
        <Icon name="chevronRight" size={14} tone="muted" />
      </OpenThread>
    );
  }
  if (!data || data.id !== id)
    return (
      <div className="coding-entry">
        <strong>{fallback}</strong>
        {task.isError ? <ErrorState error={task.error} onRetry={() => void task.refetch()} /> : <LoadingLine />}
      </div>
    );
  if (data.threadId && data.threadId !== (message.threadId ?? message.id)) return <span>{fallback}</span>;
  return (
    <div className="coding-entry">
      <Disclosure
        summary={data.title}
        meta={<CodingStatus task={data} readOnly={readOnly} />}
        face={<ProviderLogo id={data.provider} size="sm" />}
      >
        <CodingDetails data={data} readOnly={readOnly} act={act} error={act.error ?? task.error} />
      </Disclosure>
      {!data.threadId && data.text && <span>{data.text}</span>}
    </div>
  );
}
