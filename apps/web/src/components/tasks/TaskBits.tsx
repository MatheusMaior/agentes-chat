import type { ManagedTask } from "@agenteschat/client";
import { useCatalog, useContinueTasks, useStopTasks } from "@agenteschat/client";
import { activityVerb, appLabel } from "@agenteschat/client/lib/activity";
import { capitalize, joinNames } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { brainName } from "@agenteschat/client/lib/outages";
import { playSound } from "@agenteschat/client/lib/sounds";
import {
  linePlace,
  pausedWithAll,
  programKey,
  type TaskProgram,
  type TaskWaitGroup,
  taskProgram,
  taskSince,
  taskState,
  taskTitle,
  taskWaitGroups,
  taskWaitGroupText,
  taskWaitWords,
  type WaitLead,
  waitLeadOf,
  waitsOnYou,
} from "@agenteschat/client/lib/task-manager";
import { callLogo } from "@agenteschat/client/lib/work";
import {
  Button,
  Chip,
  cx,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  Input,
  PixelStop,
  ProviderLogo,
  Spinner,
  Tip,
} from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import {
  type ButtonHTMLAttributes,
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { WorkingFace, withAgentFace } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { WaitMark } from "@/components/RequestCard";
import { useStopRoutine } from "@/components/StopRoutineDialog";
import { useCallLogo } from "@/components/ToolCalls";
import { useDirectory } from "@/hooks/useDirectory";
import { useNow } from "@/hooks/useNow";
import { softBreaks } from "@/lib/soft-breaks";
import { useToast } from "@/lib/toast";
import { useLiveStore } from "@/realtime/context";
import "./tasks.css";

/*
 * The task manager's pieces (ADR 0128), the same on its page and in an agent's panel beside its DM: a task's state,
 * what it uses now, its stop and the confirmation that stops several at once.
 */

/** A task's time on its clock, as the "Tempo" column shades it: full at 40 minutes. */
export const HEAT_FULL_MS = 40 * 60_000;
export const heatOf = (ms: number) => Math.min(1, Math.max(0, ms / HEAT_FULL_MS));

/** How long a task has been at it, in ms. */
export const taskAge = (task: Pick<ManagedTask, "startedAt" | "createdAt">, now: number) =>
  Math.max(0, now - taskSince(task));

/**
 * Stops tasks (one at once, several from a confirmation): the stop sound, "Parando…" on them here and on their live
 * block in a conversation, and a toast when some of several couldn't be stopped. `stopTask` is one task's Parar, with
 * the agents it asked: a routine's run asks first (render `dialog`), anything else stops at once.
 */
export function useTaskStop() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const live = useLiveStore();
  const toast = useToast();
  const mutation = useStopTasks(org.id);
  const { askStop, dialog: routineDialog } = useStopRoutine();
  // A routine's run that asked other agents: they stop with it, so its question counts them.
  const [chain, setChain] = useState<ManagedTask | null>(null);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(() => new Set());
  // The reason said with a stop, by task: what its panel shows once it stopped.
  const [said, setSaid] = useState<ReadonlyMap<string, string>>(() => new Map());
  const release = (runIds: string[]) =>
    setStopping((was) => {
      const next = new Set(was);
      for (const id of runIds) next.delete(id);
      return next;
    });
  const stop = (runIds: string[], reason?: string, chain?: boolean) => {
    if (runIds.length === 0) return;
    const why = reason?.trim() || undefined;
    playSound("stop");
    setStopping((was) => new Set([...was, ...runIds]));
    if (why) setSaid((was) => new Map([...was, ...runIds.map((id) => [id, why] as const)]));
    for (const id of runIds) live.stopping(id, me.user.id);
    mutation.mutate(
      { runIds, reason: why, ...(chain ? { chain } : {}) },
      {
        onSuccess: (out) => {
          if (out.failed === 0) return;
          toast.show(t("taskManager.failed"), "error");
          // Which ones failed isn't said: once the list is asked again, the stopped ones are gone and the rest
          // show as they are.
          setTimeout(() => release(runIds), 4_000);
        },
        // Refused as a whole: the app's own toast says why (the mutation isn't silent); they're back as they were.
        onError: () => {
          for (const id of runIds) live.unstopping(id);
          release(runIds);
        },
      },
    );
  };
  const stopTask = (task: ManagedTask) => {
    const go = () => stop([task.runId], undefined, Boolean(task.helpers));
    if (!task.background) return go();
    if (task.helpers) return setChain(task);
    askStop({
      title: task.routine?.name ?? taskTitle(t, task),
      agentId: task.agentId,
      atLimit: task.held === "plan" || task.held === "budget",
      onStop: go,
    });
  };
  const dialog = chain ? (
    <StopAllConfirm
      agentId={chain.agentId}
      runIds={[chain.runId]}
      helpers={chain.helpers}
      final
      onClose={() => setChain(null)}
      onStop={(reason) => stop([chain.runId], reason, true)}
    />
  ) : (
    routineDialog
  );
  return { stop, stopTask, askStop, dialog, stopping, said };
}

/** Paused (near its plan's limit, or with every other agent), or in line. */
const waitIcon = (task: ManagedTask) => (task.wait?.code === "usage_pause" || pausedWithAll(task) ? "pause" : "clock");

/**
 * A wait: what holds the task and what comes next, in as many lines as they take ("Pausada: plano a 99% da semana",
 * "Volta sáb às 18:00"). Amber only for what waits on you; someone else's ok or answer, a computer, a plan or a budget
 * stay grey. `line`: only what holds it, on one line (a table's row, whose tip says what comes next). Pressed, it opens
 * what it waits on (`WaitLeads`).
 */
function WaitState({ task, line = false }: { task: ManagedTask; line?: boolean }) {
  const { t, i18n } = useTranslation();
  const now = useNow(30_000);
  const words = taskWaitWords(t, i18n.language, task, now);
  if (!words) return null;
  const yours = waitsOnYou(task);
  return (
    <WaitLeads task={task} className="tm-state ac-iconline" data-wait={yours || undefined}>
      {yours ? <WaitMark /> : <Icon name={waitIcon(task)} size={14} />}
      <span className="tm-state__text">
        <b>{words.state}</b>
        {words.next && !line && <small>{words.next}</small>}
      </span>
    </WaitLeads>
  );
}

/**
 * What the page opens a computer's line with ("Ver fila"), for a wait in that line to open it too. Outside the task
 * manager a wait in line opens the computer's page.
 */
export const OpenQueue = createContext<((machineId: string) => void) | null>(null);

/**
 * `children` (a task's wait in words), pressable to open what it waits on (`waitLeadOf`): the card, the usage page, its
 * computer's line or page, or the task's own place. As they are when it leads nowhere.
 */
export function WaitLeads({
  task,
  className,
  children,
  ...rest
}: {
  task: ManagedTask;
  className?: string;
  children: ReactNode;
  "data-wait"?: boolean;
}) {
  const { t } = useTranslation();
  const follow = useFollowWait();
  const lead = waitLeadOf(task);
  if (!lead)
    return (
      <span className={className} {...rest}>
        {children}
      </span>
    );
  return (
    <Button
      variant="bare"
      className={cx(className, "tm-lead")}
      title={
        lead.to === "usage"
          ? t("taskManager.capacity.usage")
          : lead.to === "queue"
            ? t("queue.see")
            : lead.to === "computer"
              ? (task.machine?.name ?? t("taskManager.capacity.computers"))
              : t("taskManager.actions.open")
      }
      onClick={() => follow(task, lead)}
      {...rest}
    >
      {children}
    </Button>
  );
}

/** Opens what a wait waits on (`waitLeadOf`). */
function useFollowWait() {
  const { org } = useOrg();
  const navigate = useNavigate();
  const openTask = useOpenTask();
  const openQueue = useContext(OpenQueue);
  return (task: ManagedTask, lead: WaitLead) => {
    if (lead.to === "card") return openTask({ ...task, messageId: lead.messageId });
    if (lead.to === "task") return openTask(task);
    if (lead.to === "usage")
      return void navigate({
        to: "/org/$orgId/settings/$section",
        params: { orgId: org.id, section: "usage" },
        search: { tab: "usage" },
      });
    if (lead.to === "queue" && openQueue) return openQueue(lead.machineId);
    if (lead.machineId)
      return void navigate({
        to: "/org/$orgId/settings/computers/$machineId",
        params: { orgId: org.id, machineId: lead.machineId },
      });
    void navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section: "computers" } });
  };
}

/**
 * "Trabalhando" in words (the agent's face beside it, in its aura, says it: ADR 0084 §26), a wait in its words
 * (`WaitState`), "Na fila", "Parando…". `line`: one line, for a table's row.
 */
export function TaskStateChip({
  task,
  stopping = false,
  line = false,
}: {
  task: ManagedTask;
  stopping?: boolean;
  line?: boolean;
}) {
  const { t } = useTranslation();
  if (stopping) return <Chip lead={<Spinner size={14} />}>{t("taskManager.state.stopping")}</Chip>;
  const state = taskState(task);
  if (state === "working") return <Chip>{t("taskManager.state.working")}</Chip>;
  if (state === "waiting") return <WaitState task={task} line={line} />;
  return <Chip icon="clock">{t("taskManager.state.queued")}</Chip>;
}

/**
 * A task's state and what it uses now, in words and whole: what a table's one-line row leaves to its tip ("Pausada:
 * plano a 99% da semana · Volta sáb às 18:00", "Claude Code · Terminal · bun test").
 */
export function useTaskStatus() {
  const { t, i18n } = useTranslation();
  const now = useNow(30_000);
  const programText = useProgramText();
  return (task: ManagedTask, stopping = false): string[] => {
    const state = taskState(task);
    const wait = taskWaitWords(t, i18n.language, task, now);
    const words = stopping
      ? t("taskManager.state.stopping")
      : state === "waiting"
        ? [wait?.state, wait?.next].filter(Boolean).join(" · ")
        : t(state === "working" ? "taskManager.state.working" : "taskManager.state.queued");
    const using = linePlace(task) ? null : programText(task);
    return [words, using ? [using.name, using.detail].filter(Boolean).join(" · ") : null].filter((s): s is string =>
      Boolean(s),
    );
  };
}

/** The lines over several tasks waiting on the same limit. */
export function TaskWaitLines({ tasks }: { tasks: ManagedTask[] }) {
  return taskWaitGroups(tasks).map((group) => <TaskWaitLine key={group.key} group={group} />);
}

/**
 * Why they wait, once, and Continuar agora on a pause for who may press it (the pause card's rule and hint): nobody
 * else sees the button. What the server refuses comes back as the app's own toast.
 */
function TaskWaitLine({ group }: { group: TaskWaitGroup }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const go = useContinueTasks(org.id);
  const now = useNow(30_000);
  return (
    <p className="tm-waitline">
      <span className="tm-waitline__text ac-iconline">
        <Icon name={group.wait.code === "usage_pause" ? "pause" : "clock"} size={14} />
        <span>{taskWaitGroupText(t, i18n.language, group, now)}</span>
      </span>
      {group.continuable.length > 0 && (
        <Button
          size="sm"
          variant="primary"
          loading={go.isPending}
          title={t(group.tasks[0]?.held === "budget" ? "usageCard.hintBudget" : "usageCard.hint")}
          onClick={() => go.mutate(group.continuable)}
        >
          {t("usageCard.continue")}
        </Button>
      )}
    </p>
  );
}

/**
 * The small mark before a task's title: its agent's face at work while it works (ADR 0084 §26), the waiting square, the
 * clock in the queue. `besideFace`: the agent's own face is beside it and says the work, so a working task shows none.
 */
export function TaskMark({ task, besideFace = false }: { task: ManagedTask; besideFace?: boolean }) {
  const state = taskState(task);
  if (state === "working" && besideFace) return null;
  return (
    <span className="tm-mark" aria-hidden="true">
      {state === "working" ? (
        <WorkingFace agentId={task.agentId} />
      ) : state === "waiting" && waitsOnYou(task) ? (
        <WaitMark />
      ) : (
        <Icon name={waitIcon(task)} size={14} />
      )}
    </span>
  );
}

export interface ProgramText {
  name: string;
  detail: string | null;
}

/** "Navegador", "GitHub", "Claude Code"… and the line under it ("página de cancelar", "Navegador · testes"). */
export function useProgramText() {
  const { t, i18n } = useTranslation();
  const catalog = useCatalog();
  const connectors = catalog.data?.connectors ?? [];
  const named = (p: Exclude<TaskProgram, { kind: "none" } | { kind: "brain" }>): ProgramText => {
    const verb = capitalize(activityVerb(t, p.activity), i18n.language);
    switch (p.kind) {
      case "browser":
        return { name: t("taskManager.program.browser"), detail: p.detail ?? verb };
      case "screen":
        return { name: t("taskManager.program.screen"), detail: p.detail ?? verb };
      case "terminal":
        return { name: t("taskManager.program.terminal"), detail: p.detail ?? verb };
      case "agentes":
        return { name: t("taskManager.program.agentes"), detail: [verb, p.detail].filter(Boolean).join(" · ") };
      default: {
        const logo = callLogo(p.activity, connectors);
        const name =
          (logo.kind === "service" && logo.label) ||
          appLabel(p.activity) ||
          capitalize(p.activity.service ?? "", i18n.language) ||
          t("taskManager.program.agentes");
        return { name, detail: p.detail ?? verb };
      }
    }
  };
  return (task: ManagedTask): ProgramText | null => {
    const p = taskProgram(task);
    if (p.kind === "none") {
      // At work with no tool called yet, it thinks; queued or waiting on a person, it uses nothing.
      return task.status === "running" ? { name: t("taskManager.program.thinking"), detail: null } : null;
    }
    if (p.kind !== "brain") return named(p);
    const within = p.inner;
    const inner = within && within.kind !== "none" && within.kind !== "brain" ? named(within) : null;
    return {
      name: brainName(p.brain),
      detail: inner
        ? inner.detail
          ? t("taskManager.program.inside", { program: inner.name, detail: inner.detail })
          : inner.name
        : p.detail,
    };
  };
}

/** A program's logo as a 20px tile: the brain's maker, the connector's mark, or the icon of one of our tools. */
export function ProgramLogo({ program }: { program: TaskProgram }) {
  const logo = useCallLogo();
  if (program.kind === "none") return null;
  if (program.kind === "brain") return <ProviderLogo id={program.brain} size="chip" className="tm-logo" />;
  return <span className="tm-logo">{logo(program.activity)}</span>;
}

/**
 * "Usando agora": the logo, the program and what it does in it, whole; a dash queued or in a computer's line. `line`:
 * the logo and the program on one line (a table's row, whose tip says what it does in it).
 */
export function UsingNow({ task, line = false }: { task: ManagedTask; line?: boolean }) {
  const text = useProgramText()(task);
  if (!text || linePlace(task)) return <span className="tm-use tm-use--none">—</span>;
  return (
    <span className="tm-use ac-iconline">
      <ProgramLogo program={taskProgram(task)} />
      <span className="tm-use__text">
        <b>{text.name}</b>
        {text.detail && !line && <small>{softBreaks(text.detail)}</small>}
      </span>
    </span>
  );
}

/** What an agent's tasks use, each program once: their logos, overlapping (its row in the table). */
export function ProgramStack({ tasks }: { tasks: ManagedTask[] }) {
  const { t } = useTranslation();
  const text = useProgramText();
  const seen = new Map<string, { program: TaskProgram; name: string }>();
  for (const task of tasks) {
    const program = taskProgram(task);
    const key = programKey(program);
    const name = text(task)?.name;
    if (key && name && !seen.has(key)) seen.set(key, { program, name });
  }
  if (seen.size === 0) return null;
  const all = [...seen.values()];
  return (
    <span
      className="tm-logos"
      role="img"
      aria-label={t("taskManager.using", {
        names: joinNames(
          all.map((p) => p.name),
          t,
        ),
      })}
    >
      {[...seen.entries()].map(([key, p]) => (
        <ProgramLogo key={key} program={p.program} />
      ))}
    </span>
  );
}

/** "Parar": the stop square and the word; "Parando…" with the orbit once pressed. */
export function StopTaskButton({
  label,
  stopping = false,
  onClick,
  title,
  className,
}: {
  label: string;
  stopping?: boolean;
  onClick: () => void;
  /** The task it stops, for screen readers ("Parar: Corrigir o link"). */
  title?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <Button
      size="sm"
      className={cx("tm-stop", className)}
      disabled={stopping}
      aria-label={title && !stopping ? `${label}: ${title}` : undefined}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {stopping ? <Spinner size={14} /> : <PixelStop size={12} />}
      {stopping ? t("taskManager.state.stopping") : label}
    </Button>
  );
}

/** Where a task's steps show: its conversation (its thread, the DM), or the routine behind a background run. */
export function useOpenTask() {
  const { org } = useOrg();
  const navigate = useNavigate();
  return (
    task: Pick<ManagedTask, "agentId" | "channelId" | "threadId"> & {
      channelKind: ManagedTask["channelKind"] | "task" | "file" | "code";
      background?: boolean;
      routine?: ManagedTask["routine"];
      delegation?: ManagedTask["delegation"];
      /** The message to open at (a return's reply, the card a task waits on). */
      messageId?: string | null;
    },
  ) => {
    const orgId = org.id;
    // Work another agent handed it: where that was, at the reply that handed it (ADR 0084 addendum), or at its card,
    // which it posted where the person is.
    const from = task.delegation?.from;
    const own = task.messageId ? { m: task.messageId } : {};
    const at = task.messageId ? own : from?.messageId ? { m: from.messageId } : {};
    if (from?.threadId)
      void navigate({ to: "/org/$orgId/threads/$threadId", params: { orgId, threadId: from.threadId }, search: at });
    else if (from && from.channelKind === "dm" && task.delegation)
      void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId, agentId: task.delegation.agentId } });
    else if (from)
      void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId, channelId: from.channelId }, search: at });
    else if (task.background && task.routine)
      void navigate({ to: "/org/$orgId/routines", params: { orgId }, search: { open: task.routine.id } });
    else if (task.threadId)
      void navigate({ to: "/org/$orgId/threads/$threadId", params: { orgId, threadId: task.threadId }, search: own });
    else if (task.channelKind === "dm")
      void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId, agentId: task.agentId }, search: own });
    else void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId, channelId: task.channelId }, search: own });
  };
}

/** The optional reason, sent with the stop: Enter stops, Esc leaves it. */
function ReasonInput({
  value,
  onChange,
  onEnter,
  onEscape,
  placeholder,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  onEnter: () => void;
  onEscape?: () => void;
  placeholder: string;
  autoFocus?: boolean;
}) {
  return (
    <Input
      className="tm-why"
      data-esc-own={onEscape ? "" : undefined}
      value={value}
      maxLength={500}
      placeholder={placeholder}
      aria-label={placeholder}
      autoComplete="off"
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onEnter();
        } else if (e.key === "Escape" && onEscape) {
          e.preventDefault();
          e.stopPropagation();
          onEscape();
        }
      }}
    />
  );
}

/**
 * "Parar tudo de Dev": what happens ("O que já foi feito fica guardado, e Dev fica sabendo"), an optional reason the
 * agent reads, Cancelar and "Parar 3". `helpers`: one task and the agents it asked, stopped together ("Parar Dev e 3
 * ajudantes?"). `final`: that task is a routine's run, which can't be continued.
 */
export function StopAllConfirm({
  agentId,
  runIds,
  helpers = 0,
  final = false,
  onClose,
  onStop,
}: {
  agentId: string;
  runIds: string[];
  helpers?: number;
  final?: boolean;
  onClose: () => void;
  onStop: (reason: string) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const name = dir.anyAgent(agentId)?.name ?? t("channel.unknownAgent");
  const [reason, setReason] = useState("");
  const count = runIds.length + helpers;
  const confirm = () => {
    onClose();
    onStop(reason);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={
        helpers
          ? t("taskManager.confirm.chainTitle", { count: helpers, name })
          : t("taskManager.confirm.title", { count, name })
      }
      description={
        final
          ? withAgentFace(t("routines.stopBody", agentGrammar(name)), name, agentId)
          : helpers
            ? t("taskManager.confirm.chainBody")
            : t("taskManager.confirm.body", { name })
      }
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        <ReasonInput
          value={reason}
          onChange={setReason}
          onEnter={confirm}
          placeholder={t("taskManager.confirm.reason")}
        />
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="danger" onClick={confirm}>
          {t("taskManager.confirm.stop", { count })}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/**
 * The same confirmation in one line, in place of an agent's panel's foot: "Parar as 3 tarefas de Dev? Dev fica
 * sabendo que você parou." [Por quê?] Cancelar · Parar 3. `note`: what else a stop does, under it (work another agent
 * handed it: that agent is told too).
 */
export function StopAllInline({
  agentId,
  runIds,
  helpers = 0,
  note,
  className,
  onCancel,
  onStop,
}: {
  agentId: string;
  runIds: string[];
  helpers?: number;
  note?: string | null;
  className?: string;
  onCancel: () => void;
  onStop: (runIds: string[], reason: string) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const name = dir.anyAgent(agentId)?.name ?? t("channel.unknownAgent");
  const [reason, setReason] = useState("");
  const count = runIds.length + helpers;
  const title = helpers
    ? t("taskManager.confirm.chainTitle", { count: helpers, name })
    : t("taskManager.confirm.title", { count, name });
  const confirm = () => onStop(runIds, reason);
  return (
    <div className={cx("tm-cfm", className)} role="alertdialog" aria-label={title}>
      <span className="tm-cfm__text ac-iconline">
        <WorkingFace agentId={agentId} />
        <span>
          <b>{title}</b> {helpers ? t("taskManager.confirm.chainBody") : t("taskManager.confirm.short", { name })}
        </span>
      </span>
      {note && <small className="tm-cfm__note">{note}</small>}
      <span className="tm-cfm__acts">
        <ReasonInput
          value={reason}
          onChange={setReason}
          onEnter={confirm}
          onEscape={onCancel}
          placeholder={t("taskManager.confirm.reason")}
          autoFocus
        />
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" variant="danger" disabled={count === 0} onClick={confirm}>
          <PixelStop size={12} />
          {t("taskManager.confirm.stop", { count })}
        </Button>
      </span>
    </div>
  );
}

/** "#produto · 9 de 14 feitos": where a task is (`taskWhere`), and its plan's progress for a long work. */
export function taskSub(t: TFunction, task: Pick<ManagedTask, "plan">, where: string) {
  const plan = task.plan ? t("taskManager.plan", { done: task.plan.done, total: task.plan.total }) : null;
  return [where, plan].filter(Boolean).join(" · ");
}

/** A row's tip: its words whole, the title first, one fact a line. */
export const rowTip = (title: string, lines: string[]) => (
  <>
    <b>{title}</b>
    {lines.filter(Boolean).map((line) => (
      <span key={line}>{line}</span>
    ))}
  </>
);

/**
 * A row's words and its press (the task manager's rows, Agora's): the title, then what it is about in quiet type, on
 * one line that ends in "…" when it doesn't fit. Whole in its tip (a resting pointer, the keys' focus, a long press)
 * and, for screen readers, in the button's description: `tip` is what the row leaves out or cuts. `children` draws the
 * title (a name in bold, a face), `title` says it. `state`: how it stands (its mark, its words), on a line of its own
 * where the task manager has no room for its columns.
 */
export function RowName({
  title,
  sub,
  state,
  tip,
  children,
  ...button
}: { title: string; sub?: string | null; state?: ReactNode; tip: string[] } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Tip button look="ac-msg__tip tm-tip" tip={rowTip(title, tip)}>
      <button type="button" className="tm-hit" aria-label={title} aria-description={tip.join(". ")} {...button}>
        {children ?? title}
        {sub && <small>{sub}</small>}
        {state && <small className="tm-hit__state">{state}</small>}
      </button>
    </Tip>
  );
}
