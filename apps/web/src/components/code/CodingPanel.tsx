import {
  type CodingNote,
  type CodingStep,
  type CodingTask,
  codingTaskView,
  type FlowDay,
  type FlowPart,
  linesOf,
  type SessionTalk,
  type Stretch,
  sessionApp,
  sessionNow,
  sessionStopped,
  stepText,
  useCodingSession,
  useMergeCodingSession,
  useSessionTalk,
  workGist,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { dayLabel } from "@agenteschat/client/lib/format";
import { joinDrafts } from "@agenteschat/client/lib/message-length";
import { Button, CloseButton, Composer, Disclosure, Icon, PixelSpinner } from "@agenteschat/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MessageBody } from "@/chat/MessageBody";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { SidePanel } from "@/components/SidePanel";
import { useDirectory } from "@/hooks/useDirectory";
import { useEscClose } from "@/hooks/useEscClose";
import { CodingFiles } from "./CodingFiles";
import { Answers, DecideButton, SessionTime } from "./CodingTaskCard";
import { ChecksFact, LineCounts, PullFact, SessionPlace } from "./SessionParts";
import { SessionTrace } from "./SessionTrace";
import type { OpenCodingSession } from "./session-context";
import "./coding-panel.css";

type Opened = OpenCodingSession & { press: number };
type Session = ReturnType<typeof useCodingSession>;
/** Which step to show, and which press asked for it: the same column can be pressed twice. */
interface Jump {
  at: number;
  press: number;
}

/** A coding session over the conversation: what was said, the work, what changed, and the word on it. */
export function CodingPanel({
  opened,
  onAt,
  onClose,
}: {
  opened: Opened;
  onAt: (position: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const session = useCodingSession(org.id, opened.id, { open: true });
  const [peek, setPeek] = useState<Stretch | null>(null);
  useEscClose(onClose);
  const { data, task, steps, live } = session;
  const app = data ? sessionApp(data).name : "";
  const url = data && codingTaskView(data).url;
  const { onThread } = opened;
  const waiting = data?.state === "waiting";
  return (
    <SidePanel
      className="coding-panel"
      label={data ? t("coding.sessionIn", { app }) : t("coding.sessions")}
      onClose={onClose}
    >
      <header className="coding-panel__head">
        <div className="coding-panel__title">
          <div className="ac-actline coding-panel__words">
            <h2>{data?.title ?? t("coding.sessions")}</h2>
            <span className="ac-acts">
              {onThread && (
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="thread"
                  aria-label={t("coding.session.thread")}
                  title={t("coding.session.thread")}
                  onClick={() => {
                    onClose();
                    onThread();
                  }}
                />
              )}
              {url && (
                <Button variant="ghost" size="sm" iconOnly asChild>
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("approval.openIn", { service: app })}
                    title={t("approval.openIn", { service: app })}
                  >
                    <Icon name="external" size={18} />
                  </a>
                </Button>
              )}
            </span>
          </div>
          <CloseButton onClick={onClose} />
        </div>
        {data && (
          <div className="coding-panel__place">
            <SessionPlace task={data} peek={peek} />
            <SessionTime session={session} data={data} />
          </div>
        )}
        {data?.tracksSteps && (steps.length > 0 || live) && (
          <SessionTrace
            steps={steps}
            live={live}
            asking={waiting}
            days
            onPeek={setPeek}
            onPick={(at) => at !== undefined && onAt(at)}
          />
        )}
      </header>
      {data ? (
        <Flow session={session} data={data} opened={opened} />
      ) : (
        <div className="coding-panel__scroll">
          <div className="coding-panel__flow">
            {task.isError ? <ErrorState error={task.error} onRetry={() => void task.refetch()} /> : <LoadingLine />}
          </div>
        </div>
      )}
    </SidePanel>
  );
}

function Flow({ session, data, opened }: { session: Session; data: CodingTask; opened: Opened }) {
  const { org } = useOrg();
  const { days, live, read } = session;
  const talk = useSessionTalk(org.id, session, data, !!opened.readOnly);
  const { asks, files, pending, question, asking } = talk;
  const jump = opened.at === undefined ? null : { at: opened.at, press: opened.press };

  const box = useRef<HTMLDivElement>(null);
  const changed = useRef<HTMLElement>(null);
  const [open, setOpen] = useState<string[]>([]);
  const reviewing = useRef(opened.review === true);
  const several = days.length > 1;
  const today = days.at(-1)?.key;
  const [unfolded, setUnfolded] = useState<string[]>([]);
  const jumpDay = jump && days.find((d) => d.steps.some((s) => s.position === jump.at))?.key;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each press on a column, not each read
  useEffect(() => {
    if (jumpDay) setUnfolded((d) => (d.includes(jumpDay) ? d : [...d, jumpDay]));
  }, [jumpDay, jump?.press]);

  // Opened to review: the files at the top and, when few, open. Otherwise at the end of a short session, and at the
  // start of one of days, whose end is a long way down.
  const ready = days.length > 0 || files.length > 0 || !!read.data;
  const landed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as its first content comes
  useEffect(() => {
    const el = box.current;
    if (!el || landed.current || !ready) return;
    if (reviewing.current) {
      if (!files.length || !talk.from) return;
      // From a pull request every file comes in one read. Told by its edits, each file is several.
      setOpen(files.length > 8 ? [] : (talk.from === "pull" ? files : files.slice(0, 1)).map((f) => f.path));
      if (changed.current)
        el.scrollTop += changed.current.getBoundingClientRect().top - el.getBoundingClientRect().top - 8;
    } else if (!several && !jump) el.scrollTop = el.scrollHeight;
    landed.current = true;
  }, [ready, talk.from]);
  // The end follows what arrives, but never takes the page from someone reading further up, or reading code.
  const stamp = `${days.reduce((n, d) => n + d.parts.length, 0)}:${session.steps.length}:${asks}:${pending ?? ""}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: by what arrived
  useEffect(() => {
    const el = box.current;
    if (!el || !landed.current) return;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (pending || (!open.length && left < (several ? 24 : 160)))
      el.scrollTo?.({ top: el.scrollHeight, behavior: "smooth" });
  }, [stamp]);

  const parts = (day: FlowDay) =>
    day.parts.map((part, i) =>
      part === asking ? (
        <Said key={part.key} text={question} />
      ) : (
        <Part
          key={part.key}
          part={part}
          live={live && !pending && day.key === today && i === day.parts.length - 1}
          jump={jump}
        />
      ),
    );
  const flow: ReactNode[] = several
    ? days.map((day) => (
        <Day
          key={day.key}
          day={day}
          open={day.key === today || unfolded.includes(day.key)}
          onToggle={
            day.key === today
              ? undefined
              : () => setUnfolded((d) => (d.includes(day.key) ? d.filter((k) => k !== day.key) : [...d, day.key]))
          }
        >
          {parts(day)}
        </Day>
      ))
    : days.flatMap(parts);
  // It comes last, right above its answers: the changes go before it.
  let asked: ReactNode = null;
  if (asking && !several) asked = flow.pop();
  else if (question && !asking) asked = <Said key="asked" text={question} />;
  if (files.length > 0)
    flow.push(
      <CodingFiles
        key="files"
        id={data.id}
        version={talk.version}
        files={files}
        total={talk.total}
        open={open}
        onOpen={setOpen}
        notes={talk.notes}
        onComment={talk.comment}
        sectionRef={changed}
      />,
    );
  if (asked) flow.push(asked);
  if (pending) flow.push(<Bubble key="pending" text={pending} pending />);
  if (talk.reading) flow.push(<Working key="now" session={session} data={data} read={talk.heard} />);
  if (!flow.length) flow.push(<Empty key="empty" session={session} data={data} />);

  return (
    <>
      <div className="coding-panel__scroll" ref={box}>
        <div className="coding-panel__flow" data-days={several || undefined}>
          {flow}
        </div>
      </div>
      <Foot session={session} data={data} talk={talk} />
    </>
  );
}

function Foot({ session, data, talk }: { session: Session; data: CodingTask; talk: SessionTalk }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const { act, live, steps } = session;
  const { view, answerable, permission } = talk;
  const { app, url, prUrl } = view;
  const merge = useMergeCodingSession(org.id, data.id);
  const [text, setText] = useState("");
  const error = merge.error ?? act.error;
  const quiet = data.state === "disconnected" || data.state === "failed" || data.state === "stopped";
  const rows: ReactNode[] = [];
  if (quiet)
    rows.push(
      <div key="quiet" className="coding-panel__row" data-quiet="">
        <span>{sessionStopped(t, data, steps)}</span>
        {data.state === "disconnected" && view.refresh && (
          <Button size="sm" icon="refresh" loading={act.isPending} onClick={() => act.mutate({ action: "refresh" })}>
            {t("coding.checkConnection")}
          </Button>
        )}
      </div>,
    );
  if (permission)
    rows.push(
      <div key="permission">
        <p>{t("coding.session.permission", { app })}</p>
        {view.canStop && url && <DecideButton app={app} url={url} />}
      </div>,
    );
  if (answerable && view.canSend) rows.push(<Answers key="answers" data={data} act={act} />);
  if (prUrl)
    rows.push(
      <div key="ship" className="coding-panel__row">
        <ChecksFact task={data} />
        {talk.unchecked && <span className="session-fact">{t("coding.session.checks.none")}</span>}
        <PullFact url={prUrl} />
        {talk.mergeable && (
          <Button
            variant="primary"
            disabled={data.ci === "failed" || data.ci === "pending" || merge.data?.queued}
            loading={merge.isPending}
            onClick={() => merge.mutate()}
          >
            {t(merge.data?.queued ? "coding.session.queued" : "coding.session.merge")}
          </Button>
        )}
      </div>,
    );
  if (error)
    rows.push(
      <p key="error" className="coding-panel__error" role="alert">
        {errorText(t, error, i18n.language)}
      </p>,
    );
  if (view.canSend)
    rows.push(
      <Composer
        key="composer"
        value={text}
        onChange={setText}
        label={t("coding.session.say", { app })}
        placeholder={t(`coding.session.${answerable ? "orAnswer" : live ? "steer" : "another"}` as const)}
        sendLabel={t("channel.send")}
        onSend={async (words) => {
          setText("");
          if (!(await talk.send(words))) setText((now) => joinDrafts(words, now));
        }}
        working={
          live && view.canStop
            ? {
                stopLabel: t("issues.work.stop"),
                onStop: () => act.mutate({ action: "stop" }),
                // Esc here closes the panel; one that something over the page held back stops nothing either.
                confirmEsc: () => false,
              }
            : null
        }
      />,
    );
  return rows.length ? <div className="coding-panel__foot">{rows}</div> : null;
}

/** Nothing told yet: what the app last said of itself. */
function Empty({ session, data }: { session: Session; data: CodingTask }) {
  const { t } = useTranslation();
  if (session.read.isPending) return <LoadingLine />;
  return data.text ? <Said text={data.text} /> : sessionStopped(t, data, session.steps);
}

function Working({ session, data, read }: { session: Session; data: CodingTask; read: boolean }) {
  const { t } = useTranslation();
  const words = read && data.state === "working" ? t("coding.session.reading") : sessionNow(t, data, session.steps);
  return (
    <p className="coding-work__now" role="status">
      <PixelSpinner size={16} />
      <span key={words}>{words}</span>
    </p>
  );
}

function Said({ text }: { text: string }) {
  return (
    <div className="coding-said">
      <MessageBody body={text} />
    </div>
  );
}

function Bubble({
  text,
  who,
  note,
  pending = false,
}: {
  text: string;
  who?: string | undefined;
  note?: CodingNote | null;
  pending?: boolean;
}) {
  return (
    <div className="coding-asked" data-pending={pending || undefined}>
      {who && <b>{who}</b>}
      {note && <code dir="ltr">{`${note.path}:${note.line}`}</code>}
      <p>{note?.text ?? text}</p>
    </div>
  );
}

function Part({ part, live, jump }: { part: FlowPart; live: boolean; jump: Jump | null }) {
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  if (part.kind === "work") return <Work steps={part.steps} live={live} jump={jump} />;
  if (part.who === "app") return <Said text={part.text} />;
  // Someone else's words say whose they are.
  const who = part.userId && part.userId !== me.user.id ? dir.memberById.get(part.userId)?.name : undefined;
  return <Bubble text={part.text} who={who} note={part.note} />;
}

function Day({
  day,
  open,
  onToggle,
  children,
}: {
  day: FlowDay;
  open: boolean;
  /** None: today's, always open. */
  onToggle: (() => void) | undefined;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const name = dayLabel(t, i18n.language, day.at);
  const head = (
    <>
      <b>{name}</b>
      {day.steps.length > 0 && <span>{t("chat.work.steps", { count: day.steps.length })}</span>}
      <LineCounts {...linesOf(day.steps)} />
    </>
  );
  return (
    <section className="coding-day" aria-label={name}>
      {onToggle ? (
        <Button variant="bare" className="coding-day__head" aria-expanded={open} onClick={onToggle}>
          {head}
          <Icon name={open ? "chevronDown" : "chevronRight"} size={16} tone="muted" />
        </Button>
      ) : (
        <div className="coding-day__head">{head}</div>
      )}
      {open && <div className="coding-day__body">{children}</div>}
    </section>
  );
}

const SHOWN = 40;
function Work({ steps, live, jump }: { steps: CodingStep[]; live: boolean; jump: Jump | null }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const here = jump !== null && steps.some((s) => s.position === jump.at);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each press on a column
  useEffect(() => {
    if (!here) return;
    setOpen(true);
    setAll(true);
    const timer = setTimeout(() => {
      const row = box.current?.querySelector(`[data-at="${jump.at}"]`);
      row?.scrollIntoView({ block: "center", behavior: "smooth" });
      row?.animate?.(
        [{ background: "color-mix(in srgb, var(--ink) 14%, transparent)" }, { background: "transparent" }],
        { duration: 1600, easing: "ease-in" },
      );
    }, 320);
    return () => clearTimeout(timer);
  }, [here, jump?.press]);
  const last = steps.at(-1);
  const hidden = all ? 0 : Math.max(0, steps.length - SHOWN);
  return (
    <div className="coding-work" ref={box}>
      {steps.length === 1 && last && !live ? (
        <Steps steps={steps} />
      ) : (
        <Disclosure open={open} onOpenChange={setOpen} summary={workGist(t, steps)} className="coding-work__fold">
          {hidden > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
              {t("coding.session.earlier", { count: hidden })}
            </Button>
          )}
          {open && <Steps steps={steps.slice(hidden)} />}
        </Disclosure>
      )}
      {live && last && (
        <p className="coding-work__now" role="status">
          <PixelSpinner size={16} />
          <span key={last.position}>{stepText(t, last)}</span>
        </p>
      )}
    </div>
  );
}

function Steps({ steps }: { steps: CodingStep[] }) {
  const { t } = useTranslation();
  return (
    <ol className="coding-steps">
      {steps.map((step) => (
        <li key={step.position} data-at={step.position} data-kind={step.status === "failed" ? "failed" : step.kind}>
          <span>{stepText(t, step)}</span>
          <LineCounts {...step} />
        </li>
      ))}
    </ol>
  );
}
