import {
  type CodingSessionView,
  type CodingTask,
  codingIndicator,
  codingQuestion,
  codingTaskView,
  type Message,
  type Stretch,
  sessionApp,
  sessionMs,
  sessionNow,
  sessionResult,
  sessionStopped,
  useCodingSession,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { durationText } from "@agenteschat/client/lib/format";
import { Button, Icon } from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChannelActions } from "@/components/channel-actions";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useNow } from "@/hooks/useNow";
import { ChecksFact, FilesFact, PullFact, SessionPlace } from "./SessionParts";
import { SessionTrace } from "./SessionTrace";
import { useOpenCodingSession } from "./session-context";
import "./coding-task.css";

/** A session an agent started, live under the message that started it. The whole of it opens beside the chat. */
export function CodingTaskCard({
  id,
  message,
  fallback,
  readOnly,
}: {
  id: string;
  message: Message;
  fallback: string;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actions = useChannelActions();
  const session = useCodingSession(org.id, id);
  const { data, task } = session;
  const root = message.threadId ?? message.id;
  const openThread = actions?.openThread;
  if (!data || data.id !== id)
    return (
      <div className="coding-card">
        {task.isError ? <ErrorState error={task.error} onRetry={() => void task.refetch()} /> : <LoadingLine />}
        {/* What was said about it is ours, and stays in reach. */}
        {task.isError && !message.threadId && openThread && (
          <div className="coding-card__acts">
            <Button icon="thread" block onClick={() => openThread(root)}>
              {t("coding.openThread")}
            </Button>
          </div>
        )}
      </div>
    );
  if (data.threadId && data.threadId !== root) return <span>{fallback}</span>;
  return (
    <SessionCard
      session={session}
      data={data}
      readOnly={readOnly}
      onThread={data.threadId && !message.threadId && openThread ? () => openThread(root) : undefined}
    />
  );
}

export function SessionTime({ session, data }: { session: CodingSessionView; data: CodingTask }) {
  const { t } = useTranslation();
  const now = useNow(session.live ? 1000 : false);
  const ms = sessionMs(data, session.steps, now);
  return ms === null ? null : <span className="session-fact">{durationText(t, ms)}</span>;
}

function SessionCard({
  session,
  data,
  readOnly,
  onThread,
}: {
  session: CodingSessionView;
  data: CodingTask;
  readOnly: boolean;
  onThread: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const openSession = useOpenCodingSession();
  const [peek, setPeek] = useState<Stretch | null>(null);
  const { act, steps, live, files, read } = session;
  const app = sessionApp(data).name;
  const view = codingTaskView(data, readOnly);
  const { state } = data;
  const now = sessionNow(t, data, steps);
  const open = (extra: { review?: boolean; at?: number | undefined } = {}) =>
    openSession({
      id: data.id,
      onThread,
      readOnly,
      ...(extra.review && { review: true }),
      ...(extra.at !== undefined && { at: extra.at }),
    });
  const send = (prompt: string) => act.mutate({ action: "send", prompt });
  const facts = (
    <>
      <ChecksFact task={data} />
      <FilesFact task={data} files={files} />
      <PullFact url={view.prUrl} />
    </>
  );
  const result = sessionResult(data);
  // Before its first steps came, the room they will take. Past that, an app that told none has no trace.
  const traced = data.tracksSteps && (steps.length > 0 || live || read.isPending);

  let body: ReactNode;
  if (live)
    body = (
      <>
        <p className="coding-card__now" aria-live="polite">
          <span key={now}>{now}</span>
        </p>
        <div className="coding-card__facts" data-live="">
          <SessionTime session={session} data={data} />
          <FilesFact task={data} files={files} />
          {view.canStop && (
            <Button
              variant="ghost"
              size="sm"
              className="coding-card__stop"
              loading={act.isPending && act.variables.action === "stop"}
              onClick={() => act.mutate({ action: "stop" })}
            >
              {t("issues.work.stop")}
            </Button>
          )}
        </div>
      </>
    );
  else if (state === "waiting") body = <Waiting data={data} view={view} act={act} onOpen={() => open()} />;
  else if (state === "completed") {
    const changed = !!view.prUrl || files.length > 0;
    const fix = data.ci === "failed" && data.prState === "open" && view.canSend;
    body = (
      <>
        {result && <p className="coding-card__words">{result}</p>}
        <div className="coding-card__facts">{facts}</div>
        {data.prState !== "merged" && data.prState !== "closed" && (changed || fix) && (
          <div className="coding-card__acts">
            {fix && (
              <Button
                variant="primary"
                block
                loading={act.isPending}
                onClick={() => send(t("coding.session.fixPrompt"))}
              >
                {t("coding.session.askFix")}
              </Button>
            )}
            {changed && (
              <Button variant={fix ? "default" : "primary"} block onClick={() => open({ review: true })}>
                {t("coding.session.review")}
              </Button>
            )}
          </div>
        )}
      </>
    );
  } else
    body = (
      <>
        <p className="coding-card__words" data-quiet="">
          {sessionStopped(t, data, steps)}
        </p>
        <div className="coding-card__facts">{facts}</div>
        {state === "disconnected" && view.refresh && (
          <div className="coding-card__acts">
            <Button icon="refresh" block loading={act.isPending} onClick={() => act.mutate({ action: "refresh" })}>
              {t("coding.checkConnection")}
            </Button>
          </div>
        )}
      </>
    );

  return (
    <section className="coding-card" data-state={state} aria-label={t("coding.sessionIn", { app })}>
      <Button variant="bare" className="coding-card__head" onClick={() => open()}>
        <span className="coding-card__title">
          <b>{data.title}</b>
          <Icon name="chevronRight" size={16} tone="muted" />
        </span>
        <SessionPlace task={data} peek={peek} />
      </Button>
      {traced && (
        <SessionTrace
          steps={steps}
          live={live}
          asking={state === "waiting"}
          onPeek={setPeek}
          onPick={(at) => open({ at })}
        />
      )}
      {body}
      {act.error && (
        <p className="coding-card__error" role="alert">
          {errorText(t, act.error, i18n.language)}
        </p>
      )}
    </section>
  );
}

function Waiting({
  data,
  view,
  act,
  onOpen,
}: {
  data: CodingTask;
  view: ReturnType<typeof codingTaskView>;
  act: CodingSessionView["act"];
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { kind } = codingIndicator(data);
  if (kind === "approval") return <p className="coding-card__words">{t("work.line.waitingApproval")}</p>;
  if (kind === "app") {
    const { app, url } = view;
    return (
      <>
        <p className="coding-card__words">{t("coding.session.permission", { app })}</p>
        {view.canStop && url && (
          <div className="coding-card__acts">
            <DecideButton app={app} url={url} />
          </div>
        )}
      </>
    );
  }
  const { question } = codingQuestion(data.text);
  return (
    <>
      <p className="coding-card__words">{question}</p>
      {view.canSend ? (
        <Answers data={data} act={act} onOther={onOpen} />
      ) : (
        <div className="coding-card__facts">
          <span className="session-fact">{t("coding.session.theirQuestion")}</span>
        </div>
      )}
    </>
  );
}

export function DecideButton({ app, url }: { app: string; url: string }) {
  const { t } = useTranslation();
  return (
    <Button variant="primary" block asChild>
      <a href={url} target="_blank" rel="noopener noreferrer">
        {t("coding.session.decide", { app })}
      </a>
    </Button>
  );
}

/** The app's own options, one press each. Without any, `onOther` leads to where words are written. */
export function Answers({
  data,
  act,
  onOther,
}: {
  data: CodingTask;
  act: CodingSessionView["act"];
  onOther?: () => void;
}) {
  const { t } = useTranslation();
  const { options } = codingQuestion(data.text);
  const sending = act.isPending && act.variables.action === "send" ? act.variables.prompt : null;
  if (!options.length && !onOther) return null;
  // Two short answers fit side by side.
  const pair = options.length === 2 && options.every((o) => o.length <= 22);
  return (
    <div className="coding-card__acts" data-pair={pair || undefined}>
      {options.map((option, i) => (
        <Button
          key={option}
          variant={i ? "default" : "primary"}
          block
          wrap
          loading={sending === option}
          disabled={sending !== null && sending !== option}
          onClick={() => act.mutate({ action: "send", prompt: option })}
        >
          {option}
        </Button>
      ))}
      {!options.length && (
        <Button variant="primary" block onClick={onOther}>
          {t("threads.view.composer")}
        </Button>
      )}
    </div>
  );
}
