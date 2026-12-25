import {
  type Message as ChatMessage,
  type CodingRoot,
  type CodingTask,
  codingAcknowledged,
  codingIndicator,
  codingProgressText,
  codingRequest,
  codingStatus,
  codingTaskView,
  sessionApp,
  useCachedMessages,
  useCodingTask,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatTime } from "@agenteschat/client/lib/format";
import { Button, Icon, Message, MessageText } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { MessageBody } from "@/chat/MessageBody";
import { ActorAvatar, AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { CodingIndicator } from "./CodingIndicator";
import { SessionLogo } from "./SessionLogo";
import { useOpenCodingSession } from "./session-context";
import "./coding-thread.css";

/** The request remains the original person's message. Only show text already visible in this channel.
 * Neither the agent's private brief nor a second editable copy is part of the thread. */
export function CodingOrigin({ root, requestId }: { root: ChatMessage; requestId: string | null }) {
  const { org, me } = useOrg();
  const { i18n } = useTranslation();
  const dir = useDirectory(org.id);
  const [cached] = useCachedMessages(org.id, root.channelId, null, requestId ? [requestId] : []);
  const request = codingRequest(cached, root.channelId, requestId);
  if (!request?.author.id) return null;
  const name = dir.authorName(request.author);
  return (
    <Message
      data-message-id={codingAcknowledged(root) ? request.id : root.id}
      author={name}
      own={me.user.id === request.author.id}
      avatar={<ActorAvatar actor={{ type: "person", id: request.author.id }} name={name} />}
      time={<time dateTime={request.createdAt}>{formatTime(i18n.language, request.createdAt)}</time>}
    >
      <MessageText>
        <MessageBody body={request.body} resolveMention={dir.mentionName} mentionTone={dir.mentionTone} />
      </MessageText>
    </Message>
  );
}

export function CodingStatus({
  task,
  agent,
  readOnly,
}: {
  task: CodingTask;
  agent?: string | undefined;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  return (
    <CodingIndicator status={codingIndicator(task, readOnly)}>{codingStatus(t, task, readOnly, agent)}</CodingIndicator>
  );
}

export function CodingSessionIdentity({ reference, readOnly }: { reference: CodingRoot; readOnly: boolean }) {
  const { org } = useOrg();
  const { t } = useTranslation();
  const agent = useDirectory(org.id).agentById.get(reference.agentId);
  const { data, task } = useCodingTask(org.id, reference.id);
  return (
    <>
      {agent && <AgentAvatar className="coding-identity__avatar" agentId={agent.id} name={agent.name} />}
      <span role="status" className="coding-identity">
        {data && !task.isError && data.id === reference.id && data.threadId === reference.threadId ? (
          <CodingStatus task={data} readOnly={readOnly} agent={agent?.name} />
        ) : (
          (agent?.name ?? t("coding.section"))
        )}
      </span>
    </>
  );
}

/** From its thread, the session opens over it: the steps, the changes, the merge. */
export function CodingDetailsButton({ reference, readOnly }: { reference: CodingRoot; readOnly: boolean }) {
  const { t } = useTranslation();
  const open = useOpenCodingSession();
  const label = t("coding.details");
  return (
    <Button
      variant="ghost"
      size="sm"
      iconOnly
      icon="sidebar"
      className="coding-details-toggle"
      aria-haspopup="dialog"
      onClick={() => open({ id: reference.id, readOnly })}
      aria-label={label}
      title={label}
    />
  );
}

/** A decision the app must handle, a broken connection or a review link can need attention.
 * The app may also report live progress between persisted messages. */
export function CodingNextAction({
  reference,
  readOnly,
  messages,
}: {
  reference: CodingRoot;
  readOnly: boolean;
  messages: ChatMessage[] | undefined;
}) {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  const { data, act, task } = useCodingTask(org.id, reference.id);
  if (task.isError || !data || data.id !== reference.id || data.threadId !== reference.threadId) return null;
  const { app, url, prUrl, refresh } = codingTaskView(data, readOnly);
  const progress = codingProgressText(data, messages);
  if (progress)
    return (
      <div className="coding-next" role="status">
        <SessionLogo app={sessionApp(data)} />
        <span>{progress}</span>
      </div>
    );
  if (data.state === "disconnected")
    return (
      <div className="coding-next" role="status">
        <span>{t("coding.connectionLost", { app })}</span>
        {refresh && (
          <Button size="sm" icon="refresh" loading={act.isPending} onClick={() => act.mutate({ action: "refresh" })}>
            {t("coding.checkConnection")}
          </Button>
        )}
        {act.error && <span role="alert">{errorText(t, act.error, i18n.language)}</span>}
      </div>
    );
  const decision = data.state === "waiting" && codingIndicator(data).kind !== "answer";
  const href = decision ? data.canControl && !readOnly && url : data.state === "completed" && prUrl;
  if (
    !href ||
    messages?.some(
      (m) =>
        m.author.type === "agent" &&
        (m.meta?.codingUpdate as { id?: unknown } | undefined)?.id === reference.id &&
        m.body.includes(href),
    )
  )
    return null;
  const number = !decision && /\/pull\/(\d+)\/?(?:[?#].*)?$/.exec(href)?.[1];
  return (
    <div className="coding-next">
      <Button asChild size="sm">
        <a href={href} target="_blank" rel="noopener noreferrer">
          <Icon name={decision ? "external" : "gitPull"} size={16} />
          {decision ? t("approval.openIn", { service: app }) : t("linkPills.pull")}
          {number && ` #${number}`}
        </a>
      </Button>
    </div>
  );
}
