import "./issue-work.css";
import {
  type Issue,
  type Message,
  useChannels,
  useIssue,
  useOpensConversation,
  useRoutineAction,
  useRoutineRun,
  useSetWorkThread,
  type WorkView,
  workRunOf,
} from "@agenteschat/client";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { type ConsultPairItem, workPairItem } from "@agenteschat/client/lib/consult-group";
import { errorText } from "@agenteschat/client/lib/errors";
import { timeAgo, upperFirst } from "@agenteschat/client/lib/format";
import { conversationIsWork, heldBack, lineWorkOf, runLineOf, STATUS_ICON } from "@agenteschat/client/lib/issues";
import {
  handedLine,
  handedRows,
  inWorkThread,
  type WorkTone,
  workDestination,
  workIsOver,
  workLine,
  workPlanProgress,
  workThreadAction,
  workWaitsOnPerson,
} from "@agenteschat/client/lib/long-work";
import { can } from "@agenteschat/client/lib/permissions";
import { type RoutineRunRef, routineRunLine, routineRunsOf } from "@agenteschat/client/lib/routine-run-line";
import { isRunAtWork } from "@agenteschat/client/lib/routine-view";
import { talkStateOfWork } from "@agenteschat/client/lib/talk-line";
import { workNow } from "@agenteschat/client/lib/work";
import {
  Button,
  Chip,
  Disclosure,
  Icon,
  type IconName,
  MenuItem,
  MoreMenu,
  Spinner,
  WorkLine,
  WorkLineAction,
  WorkPlan,
} from "@agenteschat/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, type RefObject, useContext, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { AgentTalkLine } from "@/chat/AgentTalkLine";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useChannelActions } from "@/components/channel-actions";
import { OpenDetailsContext } from "@/components/details-link";
import { Fold } from "@/components/Fold";
import { InTaskConversation, useInPlace } from "@/components/InPlace";
import { useNow } from "@/components/missions/MissionBits";
import { useOrg } from "@/components/org-context";
import { useStopRoutine } from "@/components/StopRoutineDialog";
import { StopTaskButton } from "@/components/tasks/TaskBits";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { useStreams } from "@/realtime/context";

/** The line of a long work (ADR 0121) and its actions, the same under the anchor and on the card. */
const useWorkLine = (work: WorkView, inUpdatesThread?: boolean) => useWorkLineOf(work)(work, inUpdatesThread);

/** `useWorkLine` for a task whose work may not have started: the line of `current`, once there is one. */
function useWorkLineOf(current: WorkView | null) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  // A live work's minutes move every half minute.
  const now = new Date(useNow(current?.status === "live" || current?.status === "queued", 30_000));
  const stop = useMutation({
    mutationFn: (runId: string) => api.agents.cancelRun(org.id, runId),
    onError: () => toast.show(t("work.stopFailed"), "error"),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["org", org.id, "channel", current?.channelId] }),
  });
  return (work: WorkView, inUpdatesThread = false) => {
    const agent = dir.agentById.get(work.agentId);
    // As `mayStopRun` decides (who asked, the agent's owner, who manages it); the server has the last word, said in a
    // toast.
    const canStop =
      managesAgent(agent) ||
      (!!agent && ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id))) ||
      work.requestedByUserId === me.user.id;
    const context = {
      locale: i18n.language,
      now,
      meId: me.user.id,
      agentName: agent?.name ?? t("channel.unknownAgent"),
      nameOf: (id: string) => dir.memberById.get(id)?.name ?? null,
      agentNameOf: (id: string) => dir.anyAgent(id)?.name,
      canStop,
      inUpdatesThread,
    };
    const view = workLine(t, work, context);
    /** How long it took, or since when it goes and at which step of its plan. A failure says why instead. */
    const time = workIsOver(work)
      ? work.status !== "failed" && view.text
      : // In line, it hasn't started: `startedAt` is when it was asked for.
        view.tone !== "queued" &&
        [
          t("issues.work.started", { when: timeAgo(t, work.startedAt, now.getTime()) }),
          work.planStep && t("work.handed.step", work.planStep),
        ]
          .filter(Boolean)
          .map((fact) => upperFirst(fact as string, i18n.language))
          .join(" · ");
    const runId = view.stop?.runId;
    const stopButton = runId && (
      <StopTaskButton
        label={t("work.stop")}
        title={work.title}
        stopping={stop.isPending}
        onClick={() => stop.mutate(runId)}
      />
    );
    return { view, handed: () => handedLine(t, work, context), stop, stopButton, time, t };
  };
}

/**
 * Under the reply of the agent that handed work over (`askerId`), or under a thread's root, every hand-off of the job
 * handed into that thread: one talk line per hand-off, each with its own asker ("Ada ⇄ Atlas", a
 * state word only until it is done), and two or more that failed for one reason as one line ("Ada ⇄ Atlas and
 * Rio", red, why in its tip) that opens each one's line under it. Their end is said here alone: the helper's own
 * report and the answer's notice give way to it (`handedReportsShown`, `consultNoticeFolds`).
 */
export function HandedWorkLines({
  works,
  askerId,
  before,
}: {
  works: readonly WorkView[];
  askerId: string;
  /** The exchanges right above that the first line stands for (`ConsultPlaces.earlier`). */
  before?: readonly ConsultPairItem[] | undefined;
}) {
  const { t } = useTranslation();
  return handedRows(t, works).map((row, i) =>
    row.kind === "one" ? (
      <HandedWorkLine
        key={row.work.id}
        work={row.work}
        earlier={row.earlier}
        before={i === 0 ? before : undefined}
        askerId={askerId}
      />
    ) : (
      <HandedFailedLine key={row.works[0]?.id} works={row.works} text={row.text} askerId={askerId} />
    ),
  );
}

function HandedFailedLine({ works, text, askerId }: { works: WorkView[]; text: string; askerId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <AgentTalkLine
      askers={[...new Set(works.map((w) => w.handedBy?.agentId ?? askerId))]}
      asked={works.map((w) => w.agentId)}
      state={{ key: "chat.consultPair.notFinished", tone: "failed" }}
      tip={text}
      expanded={open}
      onOpen={() => setOpen((o) => !o)}
      below={open ? works.map((w) => <HandedWorkLine key={w.id} work={w} askerId={askerId} />) : undefined}
    />
  );
}

/**
 * One hand-off as the one talk line: "Ada ⇄ Atlas", and while it isn't done, its state word in the delegate's
 * colour at work, amber when it waits on the reader, red when it failed (the reason in its tip). A click opens the two
 * agents' conversation (what was handed, how it ended, Stop while it runs); with no conversation of its own, its result.
 * `data-handoff` lets the bar above the composer leave it out while it is on screen.
 */
export function HandedWorkLine({
  work,
  earlier,
  before = [],
  askerId,
}: {
  work: WorkView;
  /** Done hand-offs to the same agent right before it: its dialog offers each. */
  earlier?: readonly WorkView[] | undefined;
  /** Answered exchanges between the same two right above it: its dialog offers each too. */
  before?: readonly ConsultPairItem[] | undefined;
  askerId: string;
}) {
  const actions = useChannelActions();
  const { me } = useOrg();
  const { handed } = useWorkLine(work, true);
  const h = handed();
  const talk = work.handedBy?.consultationId;
  // The report's copy is posted in the thread the work was handed from (`homeThreadId`), never a row of the timeline:
  // a jump there finds no such row. That thread opens at it, as the phone's line does.
  const seeResult = (messageId: string) => {
    if (work.homeThreadId && actions?.openThread) actions.openThread(work.homeThreadId, messageId);
    else actions?.jumpTo?.(messageId);
  };
  const result = h.result?.messageId;
  const own = [...before, ...[...(earlier ?? []), work].flatMap((w) => workPairItem(w) ?? [])];
  const group = own.length > 1 ? own : undefined;
  const open =
    talk && actions?.openConsultation
      ? () => actions.openConsultation?.(talk, group)
      : result
        ? () => seeResult(result)
        : undefined;
  return (
    <AgentTalkLine
      askers={[work.handedBy?.agentId ?? askerId]}
      asked={[work.agentId]}
      state={talkStateOfWork(work, me.user.id)}
      tip={h.why || null}
      onOpen={open}
      handoff={talk}
    />
  );
}

/**
 * Under the agent's "Vou cuidar disso": how the work stands, its last update or what it asks, Tarefa #, Parar, Ver
 * resultado. Once its thread has replies, the thread's own line under it opens the thread (`threaded`): no second way
 * in, unless it waits on someone, who goes straight to the card in the panel. In a thread view (`inThread`) its
 * updates are the messages right under it: the line doesn't repeat the last one.
 */
export function MessageWorkLine({
  message,
  threaded,
  inThread,
  readOnly,
}: {
  message: Message;
  threaded?: boolean;
  inThread?: boolean;
  readOnly?: boolean;
}) {
  const work = message.longWork;
  if (!work) return null;
  return (
    <AnchorLine
      work={work}
      threaded={Boolean(threaded)}
      inThread={Boolean(inThread)}
      readOnly={readOnly || !!message.threadId || !!message.meta?.confidential}
    />
  );
}

/** The work below a reply: its line, with its latest question or update and its actions inside. */
function AnchorLine({
  work,
  threaded,
  inThread,
  readOnly,
}: {
  work: WorkView;
  threaded: boolean;
  inThread: boolean;
  readOnly: boolean;
}) {
  const { org, me } = useOrg();
  const toast = useToast();
  const move = useSetWorkThread(org.id, work.channelId);
  const { i18n } = useTranslation();
  const actions = useChannelActions();
  const { view, handed, stop, stopButton, time, t } = useWorkLine(work, inThread);
  const inTask = useContext(InTaskConversation);
  const inPlace = useInPlace();
  const state = handed();
  const destination = workDestination(work, inThread);
  const here = !view.threadId || inThread;
  const movedAway = !inThread && inWorkThread(work);
  const destinationChange =
    !readOnly && actions?.canMoveWork && (inThread ? actions.openMain : actions.openThread)
      ? workThreadAction(work, me.user.id, inThread)
      : null;
  const changePlace = async () => {
    if (!destinationChange || move.isPending) return;
    // The live event can regroup the messages and unmount this row before the HTTP response.
    try {
      const { work: fresh } = await move.mutateAsync(destinationChange);
      const target = workDestination(fresh);
      if (target.threadId) actions?.openThread?.(target.threadId, target.pending ?? undefined);
      else actions?.openMain?.(target.pending ?? fresh.anchorMessageId);
    } catch (error) {
      toast.show(errorText(t, error), "error");
    }
  };
  // An inline question already has its full card in this conversation. Keep just one copy of the question.
  const question = movedAway || (here && destination.pending) ? null : (view.question?.text ?? null);
  // At work: what it does now, from its run as this app hears it, in place of its last update (ADR 0121).
  const working = work.status === "live" && work.state === "working";
  const run = useStreams((s) => (working ? workRunOf(s, work.runId) : undefined));
  const steps = working && !movedAway ? workNow(t, run, i18n.language) : null;
  // The work's thread is its task's conversation too: with a task, it opens in the task, where all of it is. Read only
  // while the line is open: a conversation can hold many of them, and closed none needs it.
  const [open, setOpen] = useState(false);
  const task = useIssue(org.id, view.task?.number ?? 0, Boolean(open && view.task && view.threadId && !inThread));
  const openTalk = () => {
    const threadId = view.threadId as string;
    const at = destination.pending ?? undefined;
    if (inPlace && view.task && task.data?.conversation?.rootId === threadId) inPlace.issue(view.task.number, { at });
    else actions?.openThread?.(threadId, at);
  };
  const seeResult = () => {
    const id = view.result?.messageId;
    if (!id) return;
    if (work.homeThreadId && !inThread) actions?.openThread?.(work.homeThreadId, id);
    else actions?.jumpTo?.(id);
  };
  const talksAway =
    !inThread &&
    view.threadId &&
    (movedAway ? !workIsOver(work) : !threaded || workWaitsOnPerson(work)) &&
    actions?.openThread;
  // One way in: the result, else what waits, else the conversation it goes on in, else the task it stands for.
  const way = view.result ? (
    <WayIn onClick={seeResult}>{view.result.label}</WayIn>
  ) : here && destination.pending && actions?.jumpTo ? (
    <span className="task-line__ask">
      <WayIn onClick={() => actions.jumpTo?.(destination.pending as string)}>{t(destination.label)}</WayIn>
    </span>
  ) : talksAway ? (
    <WayIn onClick={openTalk}>{t("work.openConversation")}</WayIn>
  ) : (
    view.task && !inTask && <OpenTask number={view.task.number} label={t("chat.issueWork.view")} />
  );
  // What it last said in a thread the person hasn't opened. Its report is a message right here, unless it moved there.
  const away = Boolean(view.threadId) && !inThread && !question && !steps;
  const said = !away ? null : !workIsOver(work) ? work.lastUpdate : movedAway ? resultSaid(work) : null;
  return (
    <div className="task-lines work-slot">
      <TaskLineRow
        number={view.task?.number}
        title={((view.task || work.threadId === work.homeThreadId) && work.title) || t("work.working")}
        tone={state.tone}
        asks={waitsOnReader(work, me.user.id)}
        state={upperFirst(state.state, i18n.language)}
        way={way}
        // Where it posts is a setting of the job, seldom changed: in the menu, never beside the way in.
        menu={
          destinationChange && (
            <MoreMenu loading={move.isPending} disabled={move.isPending || stop.isPending}>
              <MenuItem icon={destinationChange.inThread ? "thread" : "comment"} onSelect={() => void changePlace()}>
                {t(destinationChange.label)}
              </MenuItem>
            </MoreMenu>
          )
        }
        stop={stopButton}
        time={time}
        onOpenChange={setOpen}
      >
        {state.why && <p className="task-line__update">{upperFirst(state.why, i18n.language)}</p>}
        {question ? (
          <p className="task-line__question">{question}</p>
        ) : steps ? (
          <WorkSteps now={steps.now ?? view.update} recent={steps.recent} />
        ) : said ? (
          <LastSaid {...said} />
        ) : (
          view.update && !movedAway && <p className="task-line__update">{view.update}</p>
        )}
      </TaskLineRow>
    </div>
  );
}

/** It waits for an answer or an approval the reader gives, the only wait that has a colour. */
const waitsOnReader = (work: WorkView, meId: string) => talkStateOfWork(work, meId)?.tone === "waiting";

/**
 * A long work's live line: what it does now, changed in place as it goes, never a new message. With steps behind it,
 * the line opens them under it, newest first.
 */
function WorkSteps({ now, recent }: { now: string | null; recent: string[] }) {
  const [open, setOpen] = useState(false);
  if (!recent.length) return now ? <p className="task-line__update task-line__now">{now}</p> : null;
  return (
    <>
      <Button
        variant="bare"
        className="task-line__update task-line__now task-line__now--opens"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{now ?? recent.at(-1)}</span>
        <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
      </Button>
      {open && (
        <ol className="task-line__steps">
          {[...(now ? recent : recent.slice(0, -1))].reverse().map((step, i) => (
            // Steps repeat ("Consultou o GitHub"), so their place is their key.
            // biome-ignore lint/suspicious/noArrayIndexKey: a list rebuilt whole, never reordered
            <li key={i}>{step}</li>
          ))}
        </ol>
      )}
    </>
  );
}

/** What a work ended with, as something its agent said. */
const resultSaid = (work: WorkView) => work.result && { text: work.result.text, at: work.finishedAt ?? work.startedAt };

/** A state's mark, in front of its word on the line's chip. */
const TONE_ICON: Record<Exclude<WorkTone, "working">, IconName> = {
  waiting: "clock",
  queued: "clock",
  done: "check",
  failed: "alert",
  stopped: "close",
};

/** What it last said, and when. */
function LastSaid({ text, at }: { text: string; at: string }) {
  const { t } = useTranslation();
  return (
    <div>
      <p className="task-line__when">{t("work.lastSaid", { time: timeAgo(t, at) })}</p>
      <p className="task-line__said">{text}</p>
    </div>
  );
}

/**
 * Work in a chat, whoever does it, as one line: its name, who has it when the message around it isn't theirs, and how
 * it stands. Pressed, it opens under itself with the rest. Always closed at first, also when it waits on the reader:
 * several lines at once would bury the one word that matters.
 */
function TaskLineRow({
  number,
  title,
  agentId,
  tone,
  icon,
  asks = false,
  state,
  children,
  way,
  menu,
  stop,
  time,
  onOpenChange,
}: {
  number?: number;
  title: string;
  agentId?: string | null;
  tone: WorkTone;
  /** In place of the tone's own mark. */
  icon?: IconName;
  asks?: boolean;
  /** Null until it is known, and for a task that is gone or out of the reader's reach. */
  state: string | null;
  /** What it said, does or asks. */
  children?: ReactNode;
  /** The one way in. */
  way: ReactNode;
  /** What else can be done with it, quieter than the way in. */
  menu?: ReactNode;
  stop?: ReactNode;
  time?: ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  const { org } = useOrg();
  const agent = useDirectory(org.id).anyAgent(agentId ?? "");
  const id = useId();
  const [open, setOpen] = useState(false);
  const line = useRef<HTMLDivElement>(null);
  const hold = useLineInView(line, open);
  return (
    <div className="task-line" data-open={open || undefined} ref={line}>
      {/* Only the line itself is told as it changes: what it holds has minutes that move. */}
      <div role="status">
        <Disclosure
          className="task-line__head"
          controls={id}
          open={open}
          onOpenChange={(next) => {
            hold();
            setOpen(next);
            onOpenChange?.(next);
          }}
          summary={
            <>
              <Icon name="issues" size={14} className="task-line__mark" />
              <span className="task-line__t">
                {number && (
                  <>
                    <span className="tabular">#{number}</span>{" "}
                  </>
                )}
                <bdi>{title}</bdi>
              </span>
              {agent && (
                <span className="task-line__who">
                  <AgentAvatar agentId={agent.id} name={agent.name} state="idle" size="xs" />
                  <span className="task-line__name">{agent.name}</span>
                </span>
              )}
              {state && (
                <span className="task-line__state">
                  <Chip
                    tone={asks ? "waiting" : undefined}
                    {...(tone === "working" ? { lead: <Spinner size={14} /> } : { icon: icon ?? TONE_ICON[tone] })}
                  >
                    {state}
                  </Chip>
                </span>
              )}
            </>
          }
        />
      </div>
      <Fold id={id} open={open}>
        <div className="task-line__body">
          {children}
          <div className="task-line__foot">
            {way}
            {stop}
            {menu}
            {time && <span className="task-line__time">{time}</span>}
          </div>
        </div>
      </Fold>
    </div>
  );
}

/**
 * A line stays where it was pressed while it opens or closes, and goes up only by what it holds that would end under
 * the conversation's foot. Returns what to call as it is pressed.
 */
function useLineInView(line: RefObject<HTMLElement | null>, open: boolean) {
  const actions = useChannelActions();
  const pressed = useRef(false);
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    let frame = 0;
    const keep = () => {
      if (open) line.current?.scrollIntoView?.({ block: "nearest" });
      if (line.current?.querySelector(".fold")?.getAnimations?.().length) frame = requestAnimationFrame(keep);
      else actions?.followAgain?.();
    };
    keep();
    return () => cancelAnimationFrame(frame);
  }, [line, open, actions]);
  return () => {
    pressed.current = true;
    actions?.letGo?.();
  };
}

/** What a line opens for the rest: the conversation, the result, the question. */
function WayIn({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button size="sm" onClick={onClick}>
      {children}
    </Button>
  );
}

/**
 * A task an agent took or was handed, live from the task itself, to its end. Its work starting changes the line it has,
 * open or not: one component for both.
 */
export function TaskLine({
  issueId,
  number,
  title,
  agentId,
}: {
  issueId: string;
  number: number;
  title: string;
  agentId: string | null;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const read = useIssue(org.id, number);
  const issue = read.data?.id === issueId ? read.data : null;
  const work = issue && lineWorkOf(issue);
  const lineOf = useWorkLineOf(work);
  const reads = useOpensConversation(org.id, work?.channelId);
  if (!issue || !work) {
    const run = issue && runLineOf(issue);
    return (
      <TaskLineRow
        number={number}
        title={issue?.title ?? title}
        agentId={issue?.work?.agentId ?? agentId}
        tone={run?.tone ?? "queued"}
        {...(issue && !run ? { icon: STATUS_ICON[issue.status] } : {})}
        state={run ? upperFirst(t(run.state), i18n.language) : issue && t(`issues.status.${issue.status}`)}
        way={<OpenTask number={number} label={t("work.openConversation")} />}
      />
    );
  }
  const { view, handed, stopButton, time } = lineOf(work);
  const state = handed();
  const over = workIsOver(work);
  const said = over ? resultSaid(work) : work.lastUpdate;
  const { pending, messageId } = workDestination(work);
  const threadId = over ? work.homeThreadId : work.threadId;
  const target = view.result?.messageId ?? pending;
  // Work that goes on in another conversation opens there: nothing of it is in the task's own. So does what a work in
  // the main timeline asked or answered there: the task's conversation is the thread under its card.
  const inTask = conversationIsWork(issue) && (!target || threadId === issue.conversation?.rootId);
  // A task everyone sees can go on in a conversation only some people do: for the others, the task is all there is.
  const away = !reads && !conversationIsWork(issue);
  const elsewhere = inTask || away ? null : { channelId: work.channelId, threadId };
  const at = away ? null : (target ?? (elsewhere ? messageId : null));
  return (
    <TaskLineRow
      number={number}
      title={issue.title}
      agentId={work.agentId}
      tone={state.tone}
      asks={waitsOnReader(work, me.user.id)}
      state={upperFirst(state.state, i18n.language)}
      way={
        <OpenTask
          number={number}
          elsewhere={elsewhere}
          at={at ?? undefined}
          label={(!away && view.result?.label) || t("work.openConversation")}
        />
      }
      stop={state.tone === "working" && stopButton}
      time={time}
    >
      {state.why && <p className="task-line__update">{upperFirst(state.why, i18n.language)}</p>}
      {view.question ? <p className="task-line__question">{view.question.text}</p> : said && <LastSaid {...said} />}
    </TaskLineRow>
  );
}

/**
 * Opens a task on its conversation: over this one, or on the task's page where nothing opens over it. `elsewhere`: the
 * conversation its work goes on in, when that isn't the task's own.
 */
function OpenTask({
  number,
  elsewhere,
  at,
  label,
}: {
  number: number;
  elsewhere?: { channelId: string; threadId: string | null } | null;
  at?: string;
  label: string;
}) {
  const { org } = useOrg();
  const inPlace = useInPlace();
  const openThread = useChannelActions()?.openThread;
  const navigate = useNavigate();
  const orgId = org.id;
  const open = () => {
    if (!elsewhere) {
      if (inPlace) inPlace.issue(number, { at });
      else void navigate({ to: "/org/$orgId/issues/$number", params: { orgId, number: String(number) } });
      return;
    }
    const { channelId, threadId } = elsewhere;
    const search = at ? { m: at } : {};
    if (!threadId) void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId, channelId }, search });
    else if (openThread) openThread(threadId, at);
    else void navigate({ to: "/org/$orgId/threads/$threadId", params: { orgId, threadId }, search });
  };
  return <WayIn onClick={open}>{label}</WayIn>;
}

/**
 * Under the reply of an agent that started one of its routines (`meta.routineRuns`): each run's line, the same as its
 * own long work's. The routine works in its own room (ADR 0053 §4), so this line is all the conversation sees of it
 * until it reports: the routine's name, its state and time, Stop for who manages the routine, then how it ended and
 * "See the result".
 */
export function RoutineRunLines({ message }: { message: Message }) {
  const runs = routineRunsOf(message.meta);
  return runs.map((ref) => <RoutineRunLine key={ref.runId} routineRef={ref} channelId={message.channelId} />);
}

function RoutineRunLine({ routineRef, channelId }: { routineRef: RoutineRunRef; channelId: string }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const actions = useChannelActions();
  const openDetails = useContext(OpenDetailsContext);
  const { routine, run } = useRoutineRun(org.id, routineRef);
  const stop = useRoutineAction(org.id);
  const toast = useToast();
  const atWork = run ? isRunAtWork(run.status) : false;
  const { askStop, dialog } = useStopRoutine(atWork ? routineRef.runId : null);
  // A run at work moves its minutes every half minute.
  const now = useNow(atWork, 30_000);
  if (!routine || !run) return null;
  const line = routineRunLine(t, run, now, (id) => dir.memberById.get(id)?.name ?? null);
  // A length of time alone doesn't say of what, so it is said as a task's is.
  const [took] = line.facts;
  const time = !took
    ? null
    : line.atWork
      ? upperFirst(t("issues.work.started", { when: timeAgo(t, run.at, now) }), i18n.language)
      : run.status === "reported"
        ? t("work.line.done", { duration: took })
        : line.facts.join(" · ");
  const result = line.result;
  const seeResult = () => {
    if (!result) return;
    if (result.channelId === channelId && result.threadId && actions?.openThread)
      actions.openThread(result.threadId, result.messageId);
    else if (result.channelId === channelId && !result.threadId && actions?.jumpTo) actions.jumpTo(result.messageId);
    else if (result.threadId)
      void navigate({
        to: "/org/$orgId/threads/$threadId",
        params: { orgId: org.id, threadId: result.threadId },
        search: { m: result.messageId },
      });
    else
      void navigate({
        to: "/org/$orgId/c/$channelId",
        params: { orgId: org.id, channelId: result.channelId },
        search: { m: result.messageId },
      });
  };
  const openRoutine = () =>
    openDetails
      ? openDetails({ kind: "routine", id: routine.id })
      : void navigate({ to: "/org/$orgId/routines", params: { orgId: org.id }, search: { open: routine.id } });
  const stopRun = () =>
    stop.mutate({ type: "stop", id: routine.id }, { onError: () => toast.show(t("work.stopFailed"), "error") });
  return (
    <>
      <div className="task-lines work-slot">
        <TaskLineRow
          tone={line.tone}
          title={t("channel.routineTag", { name: routine.name })}
          state={upperFirst(line.state, i18n.language)}
          asks={run.status === "waiting" && Boolean(run.approvalId)}
          time={time}
          way={
            result ? (
              <WayIn onClick={seeResult}>{t("work.result")}</WayIn>
            ) : (
              <WayIn onClick={openRoutine}>{t("channel.routineTagTip")}</WayIn>
            )
          }
          stop={
            line.atWork &&
            routine.canManage && (
              <StopTaskButton
                label={t("work.stop")}
                title={routine.name}
                stopping={stop.isPending}
                onClick={() =>
                  askStop({
                    title: routine.name,
                    agentId: routine.agentId,
                    atLimit: routine.state === "usage_paused",
                    onStop: stopRun,
                  })
                }
              />
            )
          }
        />
      </div>
      {dialog}
    </>
  );
}

/**
 * On the details of a task that tracks background work: its line, the agent's plan, Abrir conversa, Parar, Mostrar para
 * todos. `onConversation` shows the task's conversation, when that is where the work goes on.
 */
export function IssueWorkBlock({ issue, onConversation }: { issue: Issue; onConversation: () => void }) {
  const { t } = useTranslation();
  const work = issue.backgroundWork;
  if (!work) return null;
  const progress = workPlanProgress(work);
  return (
    <div className="issue-work-block">
      <IssueWorkLine issue={issue} work={work} onConversation={onConversation} />
      {work.plan.length > 0 && (
        <WorkPlan
          label={t("work.plan")}
          progress={progress ? t("work.planProgress", progress) : undefined}
          items={work.plan.map((p) => ({ key: p.id, text: p.text, state: p.state }))}
        />
      )}
    </div>
  );
}

/** Over the task's conversation: how its work stands, always in sight. What it said and asks is right under it. */
export function IssueWorkStatus({ issue }: { issue: Issue }) {
  const work = issue.backgroundWork;
  return work ? <IssueWorkLine issue={issue} work={work} /> : null;
}

function IssueWorkLine({
  issue,
  work,
  onConversation,
}: {
  issue: Issue;
  work: WorkView;
  /** From the task's details. Without it the line is over the conversation itself. */
  onConversation?: () => void;
}) {
  const { org, me } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const channels = useChannels(org.id);
  const { view, stop, t } = useWorkLine(work);
  const share = useMutation({
    mutationFn: () => api.issues.share(org.id, issue.id),
    onSuccess: () => {
      toast.show(t("work.shared"));
      void qc.invalidateQueries({ queryKey: ["org", org.id, "issues"] });
    },
    onError: () => toast.show(t("work.shareFailed"), "error"),
  });
  // Only a card a DM or a private channel holds back, for who may show it (who asked, its creator, an admin).
  const held = heldBack(issue, channels.data);
  const mayShare =
    work.requestedByUserId === me.user.id ||
    (issue.createdBy.type === "person" && issue.createdBy.id === me.user.id) ||
    can(org, "manage_agents");
  const destination = workDestination(work);
  // Its conversation is this task's: from the details it is a tab away, and from there the way out is its channel.
  const here = conversationIsWork(issue);
  const channel = channels.data?.find((c) => c.id === work.channelId);
  const openConversation = () =>
    destination.threadId
      ? void navigate({
          to: "/org/$orgId/threads/$threadId",
          params: { orgId: org.id, threadId: destination.threadId },
          search: destination.messageId ? { m: destination.messageId } : {},
        })
      : seeInChannel(destination.messageId ?? work.anchorMessageId);
  const seeInChannel = (messageId: string) =>
    void navigate({
      to: "/org/$orgId/c/$channelId",
      params: { orgId: org.id, channelId: work.channelId },
      search: { m: messageId },
    });
  return (
    <WorkLine
      tone={view.tone}
      text={view.text}
      update={onConversation && view.update ? `${t("work.lastUpdate")}: ${view.update}` : null}
      question={onConversation && view.question?.text}
      actions={
        <>
          {!here ? (
            <WorkLineAction onClick={openConversation}>{t(destination.label)}</WorkLineAction>
          ) : onConversation ? (
            <WorkLineAction onClick={onConversation}>{t("issues.openConversation")}</WorkLineAction>
          ) : (
            channel && (
              <WorkLineAction onClick={() => seeInChannel(work.anchorMessageId)}>
                {t("threads.view.seeInChannel", { channel: channel.name })}
              </WorkLineAction>
            )
          )}
          {view.stop && (
            <WorkLineAction danger disabled={stop.isPending} onClick={() => stop.mutate(view.stop?.runId as string)}>
              {t("work.stop")}
            </WorkLineAction>
          )}
          {held && mayShare && (
            <WorkLineAction disabled={share.isPending} onClick={() => share.mutate()}>
              {t("work.shareEveryone")}
            </WorkLineAction>
          )}
        </>
      }
    />
  );
}
