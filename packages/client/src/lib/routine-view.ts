import type { TFunction } from "i18next";
import type {
  ApiRule,
  AppNotification,
  Routine,
  RoutineEvent,
  RoutineRun,
  RoutineRunStatus,
  RoutineTarget,
  WebhookProvider,
} from "../api/types";
import { clockAt, whenAt } from "./format";

/** How a run went, as its pixel and words say it. */
export type RunStatus = "ok" | "silent" | "failed" | "skipped";

/**
 * How Rotinas says a routine (ADR 0053 §11), as pure rules: its state and the one-tap fix for a pause,
 * the week's health, where it runs, its usage, and each run's outcome in plain words. No React, no
 * i18n: each answer is an i18n key (under `routines.*`) with its values, and the page says it.
 */

/** Words to say: an i18n key, its values, and a key to fall back on when the first one is unknown. */
export interface Words {
  key: string;
  values: Record<string, string | number>;
  fallback?: string;
}

// ── Runs ─────────────────────────────────────────────────────────────────────

/** A run still at work: queued, running, or waiting for a person or the computer; not one waiting days for an AI. */
export const isRunAtWork = (status: RoutineRunStatus, code?: string | null) =>
  (status === "queued" && code !== "waiting_ai_back") || status === "running" || status === "waiting";

/** Parar, not "Rodar agora": a run working now, or one waiting on its plan or budget (it picks up again by itself). */
export const isStoppable = (r: Pick<Routine, "state">) => r.state === "running" || r.state === "usage_paused";

/** Parar's words: a run waiting on its limit hasn't started its work, so stopping it is "Don't run it". */
export const stopWordsKey = (r: Pick<Routine, "state">) =>
  r.state === "usage_paused" ? "routines.usagePause.dontRun" : "routines.stop";

/** Continuar agora is offered only for a pause near the limit, never at the limit itself (nothing is left to use). */
export const usageContinueOffered = (r: Pick<Routine, "usagePause">) => r.usagePause?.limit !== true;

/**
 * A run as the pixel strip and the calendar draw it: told people (`ok`), nothing new (`silent`),
 * `failed`, or it didn't run (`skipped`: stopped, replaced, too late or never started). Null while at
 * work: the strip shows a run in progress on its own.
 */
export function runPixelStatus(status: RoutineRunStatus): RunStatus | null {
  switch (status) {
    case "reported":
      return "ok";
    case "silent":
      return "silent";
    case "failed":
      return "failed";
    case "canceled":
    case "superseded":
    case "missed":
    case "skipped":
      return "skipped";
    default:
      return null;
  }
}

/** The finished runs as pixels (newest first, as the API sends them). */
export function runPixels(runs: readonly RoutineRun[]): { status: RunStatus; weight?: number; at: string }[] {
  return runs.flatMap((r) => {
    const status = runPixelStatus(r.status);
    return status ? [{ status, at: r.at, ...(r.weight !== undefined ? { weight: r.weight } : {}) }] : [];
  });
}

/**
 * Run codes said with their own words (`routines.code.<code>`): every code the routine ledger writes
 * (routines, firing, ledger, hand-off) and the run errors a failed run carries. Any other (a computer's
 * own failure, a plain `error`) falls back to the status.
 */
export const RUN_CODES = [
  "previous_running",
  "previous_waiting",
  "waiting_computer",
  "waiting_ai",
  "waiting_plan",
  "waiting_budget",
  "superseded",
  "stale",
  "waiting_plan_late",
  "waiting_budget_late",
  "ai_late",
  "stopped",
  "declined",
  "stalled",
  "no_report",
  "handoff_blocked",
  "deleted",
  "paused",
  "lost",
  "creator_left",
  "creator_no_access",
  "audience",
  "agent_not_in_channel",
  "budget_exceeded",
  "provider_error",
  "provider_unavailable",
  "gave_up",
  "empty_reply",
  "empty_reply_limit",
  "model_refused",
  "runner_outdated",
  "too_many_tool_calls",
  "stuck",
  "missing_credential",
  "credential_revoked",
  "credential_unreadable",
  "credential_wrong_provider",
  "model_unlisted",
  "agent_archived",
  "interrupted",
  "no_ai",
  "person_limit",
  "org_paused",
  "org_suspended",
  "org_deleting",
  "agent_paused",
  "computer_busy",
  "computer_failed",
  "computer_timeout",
  "disk_full",
  "cli_failed",
  "account_missing",
  "our_error",
] as const;

/**
 * A run's outcome in plain words (`routines.outcome.<status>`, or `routines.code.<code>` for why it
 * ended): "Contou o que achou", "Nada novo", "Pulada: a anterior ainda estava rodando", "Parada por
 * Walter" (`stopped`: `by`, the person; `nameOf` turns their id into a name). A waiting run says what it
 * waits for: an approval, or the computer.
 */
export function runOutcome(
  run: Pick<RoutineRun, "status" | "code" | "codeParams" | "approvalId">,
  nameOf: (userId: string) => string | null = () => null,
): Words {
  if (run.status === "waiting") {
    if (run.code === "waiting_computer") return { key: "routines.outcome.waitingComputer", values: {} };
    if (run.code === "waiting_ai") return { key: "routines.outcome.waitingAi", values: {} };
    if (run.code === "waiting_plan") return { key: "routines.outcome.waitingPlan", values: {} };
    if (run.code === "waiting_budget") return { key: "routines.outcome.waitingBudget", values: {} };
    return { key: run.approvalId ? "routines.outcome.waitingApproval" : "routines.outcome.waiting", values: {} };
  }
  // In line behind another routine of the same agent: which one it waits for.
  if (run.status === "queued" && run.code === "waiting_routine" && run.codeParams?.routine)
    return { key: "routines.outcome.queuedBehind", values: { name: run.codeParams.routine } };
  if (run.status === "queued" && run.code === "waiting_ai_back")
    return { key: "routines.outcome.waitingAiBack", values: {} };
  const fallback = `routines.outcome.${run.status}`;
  // A run that told people says so, whatever its code (`auto_report`: its final text became the report).
  if (!run.code || isRunAtWork(run.status) || run.status === "reported" || run.status === "silent")
    return { key: fallback, values: {} };
  // Stopped, or the plan's owner said No to this one firing: by whom.
  if (run.code === "stopped" || run.code === "declined") {
    const by = run.codeParams?.by;
    const name = by ? (nameOf(by) ?? by) : null;
    const key = `routines.code.${run.code}`;
    return name ? { key: `${key}By`, values: { name } } : { key, values: {} };
  }
  // A provider's failure by its cause, in the words the conversation uses for it.
  if (run.code.startsWith("provider_") && run.codeParams?.provider)
    return { key: `agentPage.activity.errors.${run.code}`, values: run.codeParams, fallback };
  // The AI program on the computer the same way: which one, and what it said.
  if (run.code === "cli_failed" && run.codeParams?.brain && run.codeParams.error)
    return {
      key: `agentPage.activity.errors.${run.codeParams.error}`,
      values: run.codeParams,
      fallback: `routines.code.${run.code}`,
    };
  if ((RUN_CODES as readonly string[]).includes(run.code))
    return { key: `routines.code.${run.code}`, values: { ...(run.codeParams ?? {}) }, fallback };
  return { key: fallback, values: {} };
}

/** The run it has in line while none of its runs is working; undefined once one is. */
function runInLine(runs: readonly RoutineRun[]) {
  if (runs.some((x) => x.status === "running")) return undefined;
  return runs.find((x) => x.status === "queued" && x.code !== "waiting_ai_back");
}

/** Its state is "running", but what it has is still in line: no words or motion may say it is working. */
export const isInLine = (r: Pick<Routine, "state"> & Partial<Pick<Routine, "recentRuns">>) =>
  r.state === "running" && Boolean(runInLine(r.recentRuns ?? []));

/**
 * What a routine at work says on its line: "Rodando agora", or, while its run is still in line, "Na fila" (behind
 * another routine of the same agent: "Na fila: espera a rotina X terminar").
 */
export function atWorkWords(r: Pick<Routine, "recentRuns">): Words {
  const queued = runInLine(r.recentRuns);
  return queued ? runOutcome(queued) : { key: "routines.runningNow", values: {} };
}

/** "Abrir na conversa": the agent's message for this run (a thread opens as a thread). */
export function runMessageLink(run: Pick<RoutineRun, "link">) {
  const l = run.link;
  if (!l) return null;
  return l.threadId && l.threadId !== l.messageId
    ? { channelId: l.channelId, threadId: l.threadId, messageId: l.messageId }
    : { channelId: l.channelId, threadId: null, messageId: l.messageId };
}

/**
 * Why a routine's notification came, in words: a pause by its coded reason ("Pausada: o agente não está
 * mais no canal"), a failed run by its code ("O orçamento do mês acabou", else "Não deu certo"). Null for
 * other notifications, and for a pause without a reason (its text says it).
 */
export function routineNotificationWords(n: Pick<AppNotification, "kind" | "latest">): Words | null {
  if (n.kind === "routine_failed") return runOutcome({ status: "failed", code: n.latest.reason ?? null });
  if (n.kind === "routine_paused" && n.latest.reason)
    return { key: `routines.pausedReason.${n.latest.reason}`, values: {} };
  return null;
}

// ── State ────────────────────────────────────────────────────────────────────

/** The one-tap fix for a paused routine. */
export type RoutineFix = "add_agent" | "take_over" | "resume";

/** The conversation a routine reports to, when it is a channel or a thread (a DM, the Drive: none). */
export function routineChannelOf(target: RoutineTarget): string | null {
  return target.type === "channel" || target.type === "conversation" ? target.channelId : null;
}

/**
 * How to bring a paused routine back in one tap: the agent left the channel → add it back; its creator
 * left or can't post there anymore → someone takes it over; failing, or paused by a person → resume.
 * An archived agent has no fix here (null), nor does an active routine.
 */
export function pausedFix(r: Pick<Routine, "active" | "pausedReason" | "target">): RoutineFix | null {
  if (r.active) return null;
  switch (r.pausedReason) {
    case "agent_not_in_channel":
      return routineChannelOf(r.target) ? "add_agent" : null;
    case "creator_left":
    case "creator_no_access":
    case "audience":
      return "take_over";
    case "agent_archived":
      return null;
    default:
      return "resume";
  }
}

// ── What it waits for, and when it runs next ─────────────────────────────────

/** Started by something happening (an event, an email, a webhook call), not by the clock. */
export const isEventDriven = (r: Pick<Routine, "trigger">) =>
  r.trigger.type !== "schedule" && r.trigger.type !== "once";
/** A run of it is working now (Parar stops it). */
export const isRunning = (r: Pick<Routine, "state">) => r.state === "running";
/** A one-off that already fired (or was cancelled): no switch, no "Rodar agora", nothing left to run. */
export const hasFired = (r: Pick<Routine, "trigger" | "active">) => r.trigger.type === "once" && !r.active;

/** What a routine started by something happening waits for (a connector's mail is an email too); null: the clock. */
export function waitsFor(r: Pick<Routine, "trigger">): "email" | "webhook" | "event" | null {
  if (!isEventDriven(r)) return null;
  if (r.trigger.type === "email" || r.trigger.type === "connector") return "email";
  return r.trigger.type === "webhook" ? "webhook" : "event";
}

/** The words for what it waits for, while nothing came in this week. */
export const WAITING_KEYS = {
  email: "mail.routine.waiting",
  webhook: "routines.webhook.waiting",
  event: "routines.waitingEvent",
} as const;

/**
 * The line under the "when": working now, fired at (a one-off), paused, an event's or an email's week, or the
 * next run (in minutes within the hour, hours and minutes within 20 hours, else the day and time).
 */
export type NextLine =
  | { kind: "running" }
  | { kind: "fired"; at: string }
  | { kind: "canceled" }
  | { kind: "paused" }
  | { kind: "event" | "email" | "webhook"; week: number }
  | { kind: "none" }
  | { kind: "soon" }
  | { kind: "minutes"; minutes: number }
  | { kind: "hours"; h: number; m: number }
  | { kind: "at"; iso: string };

export function nextLine(
  r: Pick<Routine, "state" | "trigger" | "active" | "lastRun" | "recentRuns" | "nextRunAt">,
  now: Date,
  listed?: readonly string[],
): NextLine {
  if (isRunning(r)) return { kind: "running" };
  if (hasFired(r)) return r.lastRun ? { kind: "fired", at: r.lastRun.at } : { kind: "canceled" };
  if (!r.active) return { kind: "paused" };
  const waits = waitsFor(r);
  if (waits) {
    const week = r.recentRuns.filter((x) => now.getTime() - new Date(x.at).getTime() < 7 * 86_400_000).length;
    return { kind: waits, week };
  }
  if (!r.nextRunAt) return { kind: "none" };
  const next = Date.parse(r.nextRunAt);
  const ms = next - now.getTime();
  if (ms <= 60_000) return { kind: "soon" };
  if (ms < 3_600_000) return { kind: "minutes", minutes: Math.floor(ms / 60_000) };
  if (ms < 20 * 3_600_000)
    return { kind: "hours", h: Math.floor(ms / 3_600_000), m: Math.floor((ms % 3_600_000) / 60_000) };
  // The detail screen already lists its dated runs. Relative countdowns and live statuses still add information.
  if (listed?.some((iso) => Date.parse(iso) === next)) return { kind: "none" };
  return { kind: "at", iso: r.nextRunAt };
}

/**
 * The time word in the state chip: when a run paused near its limit picks up ("14:00", "24 out 14:00"), or since when
 * it waits for its computer ("hoje 09:12"); '' when neither.
 */
export function routineStateTime(
  t: TFunction,
  locale: string,
  r: Pick<Routine, "state" | "waitingFor" | "usagePause">,
  now = new Date(),
) {
  if (r.state === "usage_paused") return r.usagePause?.resetsAt ? clockAt(locale, r.usagePause.resetsAt, now) : "";
  return r.waitingFor ? whenAt(t, locale, r.waitingFor.since, now) : "";
}

/**
 * Milliseconds until the earliest reset among routines waiting on a limit, so the list is read again then; a reset
 * already past (its run picks up within a minute or two) is read again every 30 s. False: nothing to wait for.
 */
export function usagePauseRefetchMs(
  list: readonly Pick<Routine, "state" | "usagePause">[] | undefined,
  now = Date.now(),
) {
  const resets = (list ?? [])
    .map((r) => (r.state === "usage_paused" && r.usagePause?.resetsAt ? Date.parse(r.usagePause.resetsAt) : Number.NaN))
    .filter((at) => Number.isFinite(at));
  if (resets.length === 0) return false as const;
  const next = Math.min(...resets) - now;
  return next > 0 ? next + 1000 : 30_000;
}

/**
 * Why Continuar agora on a run paused near its limit is greyed for this viewer (`routines.usagePause.<reason>`):
 * only its creator, the agent's owner and admins (`canManage`) may press it, and not once the plan's window is used
 * up while the agent's long work may not use paid extra usage (`extra_off`) or the plan has none left
 * (`extra_used_up`). Null: they may.
 */
export const usageContinueBlock = (r: Pick<Routine, "canManage" | "usagePause">) =>
  !r.canManage
    ? ("forbidden" as const)
    : r.usagePause?.extraOff
      ? ("extra_off" as const)
      : r.usagePause?.extraUsedUp
        ? ("extra_used_up" as const)
        : null;

/** Paused reasons with their own words (`routines.pausedReason.<reason>`). */
const PAUSED_REASONS = [
  "creator_left",
  "creator_no_access",
  "agent_archived",
  "agent_not_in_channel",
  "audience",
  "failing",
  "done",
] as const;

/**
 * The state chip: "Ativa", "Pausada: o agente saiu do canal" (`routines.pausedReason.<reason>`), "Falhando
 * (3 seguidas)", "Esperando o MacBook do Walter desde 09:12", "Esperando alguém", "Rodando", "Na fila". `since` is
 * said by the page (`whenAt`), so it comes in as a word. The computer goes by its name only where that tells
 * it apart (`namesComputer`, from `namesComputers`): else "Esperando o computador desde 09:12". A computer that is there
 * but can't run the agent's AI is not what it waits for: the chip says that instead, as the run's row does.
 */
export function routineStateWords(
  r: Pick<Routine, "state" | "active" | "pausedReason" | "failuresInRow" | "waitingFor" | "trigger" | "usagePause"> &
    Partial<Pick<Routine, "recentRuns">>,
  since = "",
  namesComputer = false,
): Words & { icon: "repeat" | "pause" | "alert" | "computer" | "waiting" | "spinner"; tone: "neutral" | "waiting" } {
  switch (r.state) {
    case "running":
      return isInLine(r)
        ? { key: "routines.outcome.queued", values: {}, icon: "waiting", tone: "neutral" }
        : { key: "routines.state.running", values: {}, icon: "spinner", tone: "neutral" };
    case "waiting_computer": {
      if (r.waitingFor?.ai) return { key: "routines.outcome.waitingAi", values: {}, icon: "computer", tone: "waiting" };
      const machine = namesComputer ? r.waitingFor?.machineName : "";
      if (machine)
        return {
          key: since ? "routines.state.waitingComputerSince" : "routines.state.waitingComputer",
          values: { machine, since },
          icon: "computer",
          tone: "waiting",
        };
      return {
        key: since ? "routines.state.waitingAnyComputerSince" : "routines.state.waitingAnyComputer",
        values: { since },
        icon: "computer",
        tone: "waiting",
      };
    }
    case "waiting_person":
      return { key: "routines.state.waitingPerson", values: {}, icon: "waiting", tone: "waiting" };
    // Quiet: it picks up by itself at the reset (`since` is that time here, `clockAt`). On a plan with a name: "Waiting
    // for the Claude plan · runs at 9:00".
    case "usage_paused":
      if (r.usagePause?.source !== "budget" && r.usagePause?.plan)
        return {
          key: since ? "routines.state.waitingPlan" : "routines.state.waitingPlanUnknown",
          values: { plan: r.usagePause.plan, until: since },
          icon: "pause",
          tone: "neutral",
        };
      return {
        key: `routines.state.${r.usagePause?.source === "budget" ? "usagePausedBudget" : "usagePaused"}${since ? "" : "Unknown"}`,
        values: { until: since },
        icon: "pause",
        tone: "neutral",
      };
    case "failing":
      return {
        key: "routines.state.failing",
        values: { count: Math.max(1, r.failuresInRow) },
        icon: "alert",
        tone: "waiting",
      };
    case "needs_webhook":
      return {
        key: "routines.state.needsWebhook",
        values: {
          provider: r.trigger.type === "event" && eventWebhook(r.trigger.event) === "sentry" ? "Sentry" : "GitHub",
        },
        icon: "alert",
        tone: "waiting",
      };
    case "paused": {
      const reason = (PAUSED_REASONS as readonly string[]).includes(r.pausedReason ?? "") ? r.pausedReason : null;
      return reason
        ? // One that ended because it was done asks nothing of anyone.
          {
            key: `routines.pausedReason.${reason}`,
            values: {},
            icon: "pause",
            tone: reason === "done" ? "neutral" : "waiting",
          }
        : { key: "routines.state.paused", values: {}, icon: "pause", tone: "neutral" };
    }
    default:
      return { key: "routines.state.active", values: {}, icon: "repeat", tone: "neutral" };
  }
}

// ── The week ─────────────────────────────────────────────────────────────────

/**
 * The week's health: "12 de 14 OK esta semana · 2 puladas · 1 falhou". OK is a run that told people or
 * had nothing new; a skip is any slot that didn't run (replaced and missed ones count too, as in the run
 * strip). The server leaves the runs a person stopped out of the total, so it adds up. Null before its
 * first run.
 */
export function healthWords(h: Routine["health"]): Words[] | null {
  if (h.total <= 0) return null;
  const out: Words[] = [{ key: "routines.health.ok", values: { ok: h.ok + h.silent, total: h.total } }];
  const skipped = h.skipped + h.missed;
  if (skipped > 0) out.push({ key: "routines.health.skipped", values: { count: skipped } });
  if (h.failed > 0) out.push({ key: "routines.health.failed", values: { count: h.failed } });
  return out;
}

/**
 * Where it runs: its computer's name ("MacBook do Walter"), only where that tells it apart (`namesComputer`: the
 * workspace has more than one). Null otherwise, and on the API, so the section isn't shown.
 */
export const whereItRuns = (brain: Routine["brain"], namesComputer: boolean): string | null =>
  namesComputer ? brain.machineName : null;

/** The orders of Rotinas' list. */
export const ROUTINE_ORDERS = ["next", "used"] as const;
export type RoutineOrder = (typeof ROUTINE_ORDERS)[number];

/** Most tokens this week first (the plan's and the API's alike); equal use keeps the order they came in. */
export const byWeekUse = (a: Pick<Routine, "usage">, b: Pick<Routine, "usage">) => b.usage.tokens - a.usage.tokens;

/**
 * Its usage this week, in plain words ("14 execuções · 120 mil tokens do plano · US$ 0,42 na API"): the
 * runs, then tokens for a plan (Claude Code, Codex) and the cost for the API, both when mixed. People who
 * don't see money (`money` false) never get the cost. The page formats the numbers. Null before any run.
 */
export function usageParts(
  usage: Routine["usage"],
  money: boolean,
): { runs: number; tokens: number | null; costUsd: number | null } | null {
  if (usage.runs <= 0) return null;
  return {
    runs: usage.runs,
    tokens: usage.billedTo !== "api" && usage.tokens > 0 ? usage.tokens : null,
    costUsd: money && usage.billedTo !== "plan" ? usage.costNanoUsd / 1e9 : null,
  };
}

// ── How often ────────────────────────────────────────────────────────────────

/** From this many runs a day (hourly or more often), a routine on someone's computer gets a warning. */
export const BUSY_RUNS_PER_DAY = 24;

/**
 * How many times a rule runs on a day it runs: hourly every N hours → 24 / N; otherwise its times of
 * day. A cron-only routine (no rule) with a minute step (every 15 min) counts from the cron.
 */
export function runsPerDay(rule: Pick<ApiRule, "freq" | "interval" | "times"> | null, cron = ""): number {
  if (rule) {
    if (rule.freq === "once") return 1;
    if (rule.freq === "hourly") return Math.floor(24 / Math.max(1, rule.interval ?? 1));
    return Math.max(1, rule.times?.length ?? 1);
  }
  const [minute = "", hour = ""] = cron.trim().split(/\s+/);
  const step = (field: string, size: number) => {
    if (field === "*") return size;
    const m = /^\*\/(\d+)$/.exec(field);
    if (m) return Math.ceil(size / Math.max(1, Number(m[1])));
    return field.split(",").length;
  };
  if (!minute || !hour) return 1;
  return step(minute, 60) * step(hour, 24);
}

/**
 * On a computer brain and hourly or more often: "Roda 24 vezes por dia no MacBook do Walter, que precisa ficar
 * ligado". Only where people connect their own computers (`selfHost`): the Cloud's own is always on. The computer
 * by its name only where that tells it apart (`namesComputer`), else "no computador".
 */
export function busyOnComputer(
  brain: { kind: string; machineName?: string | null } | null | undefined,
  perDay: number,
  where: { selfHost: boolean; namesComputer: boolean },
): Words | null {
  if (
    !where.selfHost ||
    !brain ||
    !["claude_code", "codex", "cursor", "opencode", "grok", "antigravity", "devin"].includes(brain.kind)
  )
    return null;
  if (perDay < BUSY_RUNS_PER_DAY) return null;
  const machine = where.namesComputer ? brain.machineName : null;
  return machine
    ? { key: "routines.busyComputer", values: { count: perDay, machine } }
    : { key: "routines.busyAnyComputer", values: { count: perDay } };
}

/** The service whose webhook brings an event (the engine's `EVENT_WEBHOOK`); null for one made here. */
export const eventWebhook = (event: RoutineEvent): WebhookProvider | null =>
  event === "sentry.issue_created"
    ? "sentry"
    : event.startsWith("github.") || event === "deploy.succeeded"
      ? "github"
      : null;

const CRON_DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/**
 * A simple cron (minute hour day month weekday: numbers, lists, an hour step) as the rule the server would keep for it
 * (`cronToRule` in packages/engine/src/rrule.ts), to say it in words before it exists; null when it doesn't map, or names
 * only dates no year has (February 30).
 */
export function cronRule(cron: string, timezone: string): ApiRule | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [mi, h, dom, mon, dow] = parts as [string, string, string, string, string];
  if (!/^\d+$/.test(mi)) return null;
  const pad = (x: number) => String(x).padStart(2, "0");
  const minute = pad(Number(mi));
  let days: number[] | null = null;
  if (dow !== "*") {
    days = [];
    for (const part of dow.split(",")) {
      const range = /^(\d)-(\d)$/.exec(part);
      if (range) for (let x = Number(range[1]); x <= Number(range[2]); x++) days.push(x % 7);
      else if (/^\d$/.test(part)) days.push(Number(part) % 7);
      else return null;
    }
  }
  const byWeekday = days ? [...new Set(days)].sort().map((d) => CRON_DAYS[d] as string) : undefined;
  const list = (field: string) => (/^\d+(,\d+)*$/.test(field) ? field.split(",").map(Number) : null);
  const step = /^\*\/(\d+)$/.exec(h);
  if (h === "*" || step) {
    if (dom !== "*" || mon !== "*") return null;
    return { freq: "hourly", interval: step ? Number(step[1]) : 1, times: [`00:${minute}`], timezone, byWeekday };
  }
  const hours = list(h);
  if (!hours) return null;
  const times = hours.map((x) => `${pad(x)}:${minute}`);
  if (mon !== "*") {
    const months = list(mon);
    const monthDays = list(dom);
    // 2024: a year with a February 29.
    const real = months?.some((m) => monthDays?.some((d) => d <= new Date(2024, m, 0).getDate()));
    return months && monthDays && real && !byWeekday
      ? { freq: "yearly", byMonth: months, byMonthDay: monthDays, times, timezone }
      : null;
  }
  if (dom !== "*") {
    const monthDays = list(dom);
    return monthDays && !byWeekday ? { freq: "monthly", byMonthDay: monthDays, times, timezone } : null;
  }
  return byWeekday ? { freq: "weekly", byWeekday, times, timezone } : { freq: "daily", times, timezone };
}
