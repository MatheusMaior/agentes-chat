import type { TFunction } from "i18next";
import type { CatchUpClosed, UsageQueue } from "../api/types";
import { timeAgo } from "./format";
import { usageWhen } from "./plan-usage";

/**
 * Long work paused near a plan's or a budget's limit (ADR 0118, `meta.actionCard` `usage_paused`): it picks up by
 * itself when the limit resets, and Continuar agora (`api.chat.answerNow` on the card) lets it go on now. Shared by
 * the web and the phone.
 */
export interface UsagePauseCard {
  kind: "usage_paused";
  state: "paused" | "continued" | "resumed" | "ended" | "canceled";
  /** The paused run: "Don't run it" cancels it. */
  runId: string | null;
  agentId: string;
  /** The person behind the work: with the agent's owner and admins, who may press Continuar agora. */
  forUserId: string | null;
  source: "plan" | "budget";
  percent: number;
  window: string | null;
  plan: string;
  resetsAt: string | null;
  /** The ChatGPT plan's credits ran out too. */
  creditsEnded: boolean;
  continuedByUserId: string | null;
  continuedAt: string | null;
}

/** A wait's words (`meta.usageWait`), and that the plan's credits ran out too when it says so. */
export const creditsEnded = (t: TFunction, wait: unknown, plan: unknown, text: string) =>
  (wait as { creditsEnded?: unknown } | undefined)?.creditsEnded === true
    ? `${text} ${t("chat.body.usage_credits_ended", { plan: String(plan ?? ""), defaultValue: "" })}`.trim()
    : text;

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

export function usagePauseCardOf(meta: Record<string, unknown> | null | undefined): UsagePauseCard | null {
  const raw = meta?.actionCard as Record<string, unknown> | undefined;
  if (raw?.kind !== "usage_paused" || typeof raw.agentId !== "string" || typeof raw.percent !== "number") return null;
  return {
    kind: "usage_paused",
    state:
      raw.state === "continued" || raw.state === "resumed" || raw.state === "ended" || raw.state === "canceled"
        ? raw.state
        : "paused",
    runId: str(raw.runId),
    agentId: raw.agentId,
    forUserId: str(raw.forUserId),
    source: raw.source === "budget" ? "budget" : "plan",
    percent: raw.percent,
    window: str(raw.window),
    plan: str(raw.plan) ?? "",
    resetsAt: str(raw.resetsAt),
    creditsEnded: raw.creditsEnded === true,
    continuedByUserId: str(raw.continuedByUserId),
    continuedAt: str(raw.continuedAt),
  };
}

/** "das 5 horas", "of its week": a plan's window as the card says it. */
export const usageWindowText = (t: TFunction, window: string) =>
  (t as unknown as (key: string, o: Record<string, unknown>) => string)(`usageCard.window.${window}`, {
    defaultValue: "",
  });

/** The card's title and its line ("Ada pausou este trabalho · plano do Claude em 96% das 5 horas", "Retoma às 15:40…"). */
export function usagePauseText(t: TFunction, locale: string, card: UsagePauseCard, agent: string) {
  const say = t as unknown as (key: string, o: Record<string, unknown>) => string;
  const title =
    card.source === "budget"
      ? say("chat.body.usage_paused_budget", { agent, percent: card.percent })
      : say("chat.body.usage_paused", {
          agent,
          plan: card.plan,
          percent: card.percent,
          window: card.window ? usageWindowText(t, card.window) : "",
        }).trim();
  const when = card.resetsAt ? usageWhen(t, locale, card.resetsAt) : null;
  const line =
    card.source === "budget"
      ? say("usageCard.lineBudget", { when: when ?? "" })
      : when
        ? say("usageCard.line", { when })
        : say("usageCard.lineUnknown", {});
  return { title, line: creditsEnded(t, card, card.plan, line) };
}

/**
 * "As 3 contas do Claude chegaram ao limite. Respondo às 14:00, quando a primeira renovar.": a plan's line with every
 * account of the order at its limit (`UsageQueue.chain`, ADR 0041 §6), in the words of the agent's note. Null for any
 * other line.
 */
export function chainWaitText(
  t: TFunction,
  locale: string | undefined,
  queue: Pick<UsageQueue, "plan" | "resetsAt" | "chain">,
  now = new Date(),
): string | null {
  if (!queue.chain || !queue.plan) return null;
  const say = t as unknown as (key: string, o: Record<string, unknown>) => string;
  const words = { accounts: String(queue.chain), plan: queue.plan };
  return queue.resetsAt
    ? say("chat.body.plan_limit_all_wait", { ...words, when: usageWhen(t, locale, queue.resetsAt, now) })
    : say("chat.body.plan_limit_all_wait_unknown", words);
}

/** "A conta Trabalho chegou ao limite. Sigo na conta Pessoal.": a run that went on with the next account (ADR 0041 §6). */
export const accountMovedText = (t: TFunction, move: { from: string; to: string }) =>
  (t as unknown as (key: string, o: Record<string, unknown>) => string)("chat.body.plan_account_moved", move);

/**
 * Continuar agora and "Don't run it" are for the person behind the work, the agent's owner or an admin (the server's
 * `mayStopRun`); everyone else sees them greyed.
 */
export const mayContinueUsage = (
  card: Pick<UsagePauseCard, "forUserId">,
  meId: string | null,
  ownerId: string | null | undefined,
  admin: boolean,
) => admin || (meId !== null && (card.forUserId === meId || ownerId === meId));

export interface UsageWait {
  runId: string;
  /** The turns waiting behind it: its own and every later one in the conversation it speaks for (`usageWait.runIds`). */
  count: number;
  forUserId: string | null;
  canceled: boolean;
  /** Its run is back at work, or over: nothing waits to cancel. */
  ended: boolean;
  /** Skipped as already handled (ADR 0136): why, and who may answer it anyway. */
  closed: CatchUpClosed | null;
  /** Someone pressed "Responder mesmo assim": who. */
  continuedByUserId: string | null;
  /** When the limit it waits on resets, kept current by the server when it parks again. Null: unknown. */
  resetsAt: string | null;
}

/**
 * An agent's note that it waits on its plan or budget (`meta.usageWait`: "I'll answer at 9:00"), with the run it holds:
 * "Don't run it" cancels that run, and the later turns in its conversation it speaks for. Null: no such note, or one written before notes named their run.
 */
export function usageWaitOf(meta: Record<string, unknown> | null | undefined): UsageWait | null {
  const raw = meta?.usageWait as Record<string, unknown> | undefined;
  const runId = str(raw?.runId);
  if (!runId || usagePauseCardOf(meta)) return null;
  const joined = raw?.runIds;
  return {
    runId,
    count: 1 + (Array.isArray(joined) ? joined.length : 0),
    forUserId: str(raw?.forUserId),
    canceled: raw?.canceled === true,
    ended: raw?.ended === true,
    closed: closedOf(raw?.closed),
    continuedByUserId: str(raw?.continuedByUserId),
    resetsAt: str(raw?.resetsAt),
  };
}

/** Waits that no reset ends (a region or a model to turn on, a subscription to renew): their notes say what to do. */
const NO_RESET = new Set(["plan_model_region_wait", "plan_model_off_wait", "plan_inactive_wait"]);

/** The wait card's sentence under the note, as the queue's own title: "Ada volta às 9:00", "Ada volta quando o plano renovar". */
export function usageWaitTitle(
  t: TFunction,
  locale: string | undefined,
  meta: Record<string, unknown> | null | undefined,
  wait: Pick<UsageWait, "resetsAt">,
  agent: string,
  now = new Date(),
) {
  const say = t as unknown as (key: string, o: Record<string, unknown>) => string;
  if (NO_RESET.has(String(meta?.bodyCode))) return say("usageQueue.waits", { agent });
  if (wait.resetsAt) return say("usageQueue.back", { agent, when: usageWhen(t, locale, wait.resetsAt, now) });
  return say(meta?.bodyCode === "budget_wait" ? "usageQueue.backBudget" : "usageQueue.backPlan", { agent });
}

/**
 * The way out of a wait, for a note whose wait needn't be only time: another account of its AI for a whole plan's limit
 * and another model for a model's own limit or the region it needs (its owner or an admin), a higher limit for a spent
 * budget (an admin). Null for anyone who couldn't do it, and for a turn the plan cut, which only its own account ends.
 */
export function usageWaitFix(
  meta: Record<string, unknown> | null | undefined,
  who: { admin: boolean; owner: boolean },
) {
  const code = typeof meta?.bodyCode === "string" ? meta.bodyCode : "";
  return waitFix(
    code === "budget_wait"
      ? "budget"
      : code.startsWith("plan_model_")
        ? "model"
        : PLAN_WAIT_NOTES.has(code)
          ? "plan"
          : null,
    who,
  );
}

/** Notes of a wait on a whole plan's limit that another account of its AI ends, the agent thinking with it at once. */
const PLAN_WAIT_NOTES = new Set([
  "plan_limit_wait",
  "plan_limit_wait_unknown",
  "plan_limit_wait_reset",
  "plan_limit_all_wait",
  "plan_limit_all_wait_unknown",
]);

/**
 * `usageWaitFix`'s rule, for a wait on a spent budget (`budget`), on one model's own refusal (`model`) or on a whole
 * plan's limit (`plan`).
 */
export function waitFix(on: "budget" | "model" | "plan" | null, who: { admin: boolean; owner: boolean }) {
  if (on === "budget") return who.admin ? ("raiseBudget" as const) : null;
  if (on === "plan") return who.admin || who.owner ? ("addAccount" as const) : null;
  return on === "model" && (who.admin || who.owner) ? ("changeModel" as const) : null;
}

const CLOSED_REASONS = new Set(["solved", "withdrawn", "task_canceled", "mixed"]);

function closedOf(raw: unknown): CatchUpClosed | null {
  const c = raw as Partial<CatchUpClosed> | null | undefined;
  if (!c || typeof c !== "object" || !CLOSED_REASONS.has(c.reason ?? "")) return null;
  return {
    reason: c.reason as CatchUpClosed["reason"],
    ...(c.who && typeof c.who.name === "string" ? { who: c.who } : {}),
    askers: Array.isArray(c.askers) ? c.askers.filter((a): a is string => typeof a === "string") : [],
    at: typeof c.at === "string" ? c.at : "",
  };
}

/** "Responder mesmo assim" stays this long after a skip (the server's `ANSWER_ANYWAY_MS`). */
export const ANSWER_ANYWAY_MS = 7 * 24 * 3600_000;

/** Who may press "Responder mesmo assim": anyone who asked in it, the agent's owner and admins, for 7 days. */
export const mayAnswerAnyway = (
  closed: CatchUpClosed,
  meId: string | null,
  ownerId: string | null | undefined,
  admin: boolean,
) => admin || (meId !== null && (closed.askers.includes(meId) || ownerId === meId));

/** Whether the skip is recent enough to answer it anyway. */
export const answerAnywayOpen = (closed: CatchUpClosed, now = Date.now()) =>
  now - Date.parse(closed.at) < ANSWER_ANYWAY_MS;

/** A skipped catch-up's line: "Não respondi: Nina já cuidou disso." */
export const closedNoteText = (t: TFunction, closed: CatchUpClosed) =>
  (t as unknown as (key: string, o?: Record<string, unknown>) => string)(
    `chat.body.usage_wait_closed_${closed.reason}`,
    {
      name: closed.who?.name ?? "",
    },
  );

const PLAN_LIMIT_NOTES = new Set([
  "plan_limit_wait",
  "plan_limit_wait_unknown",
  "plan_limit_wait_reset",
  "plan_limit_all_wait",
  "plan_limit_all_wait_unknown",
  "plan_limit_cut",
  "plan_limit_cut_unknown",
]);

/** A note waiting on a whole plan's limit, which the server reads again every few minutes ("Conferido há 4 min"). */
export const planLimitNote = (meta: Record<string, unknown> | null | undefined) =>
  typeof meta?.bodyCode === "string" && PLAN_LIMIT_NOTES.has(meta.bodyCode);

/**
 * "Conferido há 4 min" under a plan limit's wait note (web and phone): when its plan was last read or asked about
 * (`UsageQueue.checkedAt`). Null for any other note, or with no time known.
 */
export function usageCheckedText(
  t: TFunction,
  meta: Record<string, unknown> | null | undefined,
  checkedAt: string | null | undefined,
  now = Date.now(),
): string | null {
  if (!checkedAt || !planLimitNote(meta)) return null;
  return t("usageCard.checked", { when: timeAgo(t, checkedAt, now) });
}
