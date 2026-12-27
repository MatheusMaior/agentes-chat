import type { TFunction } from "i18next";
import { previewOf } from "./consultations";
import { dateFormat, firstName, formatTime } from "./format";
import { autoUpdateText, talkerStatusText, workEndBody } from "./long-work";
import { mediaKindOf, mediaWord } from "./media";
import { RIGHT_HAND_PLAN_LINES } from "./no-ai";
import { githubLineKey } from "./notices";
import { brainName } from "./outages";
import { usageWhen } from "./plan-usage";
import { isReminderMessage, reminderBody, reminderWords } from "./routines";
import { weekDay } from "./team-week";
import { closedNoteText, creditsEnded, usageWaitOf, usageWindowText } from "./usage-pause";
import { isVoiceMeta, voiceLength, voiceOf, voiceWord } from "./voice";

/** Notes of an agent waiting on its plan's limit or its budget (`meta.usageWait`): `{{when}}` from its reset. */
const USAGE_NOTES = new Set([
  "plan_limit_cut",
  "plan_limit_cut_unknown",
  "plan_limit_wait",
  "plan_limit_wait_unknown",
  "plan_limit_wait_reset",
  "plan_limit_all_wait",
  "plan_limit_all_wait_unknown",
  "plan_model_limit_wait",
  "plan_model_limit_wait_unknown",
  "plan_model_region_wait",
  "plan_model_off_wait",
  "plan_inactive_wait",
  "budget_wait",
  // A skipped ask's note where its run had none of its own to say it on: always `usageWait.closed`.
  "catch_up_closed",
]);

type Meta = Record<string, unknown> | undefined;

/** `meta.noInternet` of an agent's no-internet line (`bodyCode` `no_internet`, `agentsReach`). */
export interface NoInternetLine {
  cause: "lent_offline" | "lent_stalled" | "ours" | "own";
  key: string;
  /** The computer cut off: the one lent "only" for a lent cause, else the agent's own. */
  computerId: string | null;
  agentId: string | null;
  /** A turn went through since: the line is an ended card ("Back online"). */
  backAt: string | null;
}

const CUT_CAUSES: ReadonlySet<string> = new Set(["lent_offline", "lent_stalled", "ours", "own"]);

/** The no-internet line in a message's meta, when it is one. */
export function noInternetOf(meta: Record<string, unknown> | null | undefined): NoInternetLine | null {
  const raw = meta?.bodyCode === "no_internet" ? meta.noInternet : null;
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.cause !== "string" || !CUT_CAUSES.has(o.cause) || typeof o.key !== "string") return null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    cause: o.cause as NoInternetLine["cause"],
    key: o.key,
    computerId: str(o.computerId),
    agentId: str(o.agentId),
    backAt: str(o.backAt),
  };
}

/** The footer of a no-internet line that ended: "Back online · 15:17". Null while it still waits. */
export const noInternetBack = (t: TFunction, line: Pick<NoInternetLine, "backAt">, locale: string) =>
  line.backAt ? t("chat.noInternet.back", { time: formatTime(locale, line.backAt) }) : null;

/**
 * A computer brain's wait (`meta.brainUnavailable.code`) that isn't its computer gone or busy, by the words that say
 * it: paused by whoever connected it, its CLI or commands off there, a program to update, a plan not the owner's, its
 * shared Claude login that can't run there.
 */
const WAIT_CAUSES: Record<string, string> = {
  machine_paused: "paused",
  exec_disabled: "commands_off",
  tool_off: "commands_off",
  runner_outdated: "outdated",
  codex_too_old: "outdated",
  // Its CLI at a version agentes.chat holds back: "the program on my computer needs an update".
  cli_outdated: "outdated",
  plan_not_owner: "plan_owner",
  shared_login_off: "shared_login",
  // ADR 0237: its agents use only a person's computer's internet, offline now.
  lent_offline: "lent_offline",
  // Online, but it passes nothing on.
  lent_stalled: "lent_stalled",
};
const waitCauseOf = (code: unknown) =>
  typeof code === "string" && Object.hasOwn(WAIT_CAUSES, code) ? WAIT_CAUSES[code] : null;

/**
 * How to update the program an agent waits on (`meta.brainUnavailable.update`): in the app on that computer, or by the
 * command there. Null where the note doesn't say (an older one, a computer that updates by itself).
 */
function updateLine(t: TFunction, wait: unknown): string | null {
  const update = (wait as { update?: { way?: unknown; computer?: unknown } | null } | null | undefined)?.update;
  const { way, computer } = update ?? {};
  if (typeof computer !== "string" || !computer) return null;
  if (way === "app") return t("chat.body.brain_update_app", { computer });
  if (way === "command") return t("chat.body.brain_update_command", { computer });
  return way === "installer" ? t("chat.body.brain_update_installer", { computer }) : null;
}

/** Why a computer brain's turn stopped after its tools ran (`meta.brainInterrupted.code`), as its note says it. */
const brainCutKey = (code: unknown) =>
  code === "timeout"
    ? "chat.body.brain_interrupted_timeout"
    : code === "canceled"
      ? "chat.body.brain_interrupted_computer"
      : "chat.body.brain_interrupted";

/**
 * The text of an agent message the server wrote itself (approval and secret
 * cards, "Done.", "File saved.", memory lines, a run cut by a deploy), in the
 * person's language: `meta.bodyCode` + `meta.bodyParams` → `chat.body.*`, and
 * `meta.interrupted` / `meta.brainInterrupted` → what the agent wrote plus the notice. Anything else (the
 * model's own text) is shown as is; the server's English body is the fallback. A body that says where something ran
 * (a task's end, a mission's plan: `bodyParams.computer`) names the computer only with `namesComputer`
 * (`namesComputers`), else it reads in its code's `…NoComputer` words. `locale` formats a usage wait's reset time.
 */
export function serverBody(t: TFunction, body: string, meta: Meta, locale?: string, namesComputer = false): string {
  const m = meta ?? {};
  const interrupted = m.interrupted as { text?: unknown } | undefined;
  if (interrupted && typeof interrupted === "object" && typeof interrupted.text === "string") {
    const note = `_${t("chat.body.interrupted", { defaultValue: "Interrupted by a server restart." })}_`;
    return interrupted.text ? `${interrupted.text}\n\n${note}` : note;
  }
  // A computer brain stopped mid-turn after its tools ran: what it wrote, then why it stopped (Continuar is under it: `cutAnswer`). Which tools
  // ran is for the agent's next turn (the server's English body), not for people.
  const cut = m.brainInterrupted as { brain?: unknown; text?: unknown; code?: unknown } | undefined;
  if (cut && typeof cut === "object" && typeof cut.text === "string") {
    const brain = brainName(typeof cut.brain === "string" ? cut.brain : null);
    const note = `_${t(brainCutKey(cut.code), { brain, defaultValue: `${brain} stopped before finishing.` })}_`;
    return cut.text ? `${cut.text}\n\n${note}` : note;
  }
  const code = typeof m.bodyCode === "string" ? m.bodyCode : null;
  if (!code) return body;
  // No internet (`agentsReach`): one line for both lent causes, so a lender going from offline to stalled reads the same.
  const cutOff = code === "no_internet" ? noInternetOf(m) : null;
  if (cutOff) {
    const computer = (m.bodyParams as { computer?: unknown } | undefined)?.computer;
    const key = cutOff.cause === "lent_offline" || cutOff.cause === "lent_stalled" ? "lent" : cutOff.cause;
    return t(`chat.body.no_internet_${key}`, {
      computer: typeof computer === "string" ? computer : "",
      defaultValue: body,
    });
  }
  if (code === "memory") {
    const updates = Array.isArray(m.memoryUpdates) ? (m.memoryUpdates as { action?: unknown; text?: unknown }[]) : [];
    const lines = updates.flatMap((u) =>
      u && typeof u.action === "string" && typeof u.text === "string"
        ? [t(`chat.body.memory.${u.action}`, { text: u.text, defaultValue: "" })]
        : [],
    );
    return lines.some(Boolean) ? lines.filter(Boolean).join("\n") : body;
  }
  const params =
    m.bodyParams && typeof m.bodyParams === "object" ? (m.bodyParams as Record<string, unknown>) : ({} as const);
  // A call's voice is back on the first of next month (ADR 0297): that day in the reader's words.
  if (code === "call_voice_capped" && typeof params.date === "string" && !Number.isNaN(Date.parse(params.date))) {
    const date = dateFormat(locale, { month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(params.date));
    return t("chat.body.call_voice_capped", { date, defaultValue: body });
  }
  // A routine's firing its plan's owner said No to: when it runs next, in the reader's zone.
  if (code === "routine_declined" && typeof params.at === "string" && !Number.isNaN(Date.parse(params.at)))
    return t("chat.body.routine_declined", { when: usageWhen(t, locale, params.at), defaultValue: body });
  // Waiting for room on a busy computer, not for one that went away; no AI because its sign-in ended, or because the
  // computer's own sign-in of that CLI isn't there (`own`), not none at all.
  const waitNote = code === "brain_unavailable" ? (m.brainUnavailable as { code?: unknown } | undefined) : undefined;
  const busy = waitNote?.code === "busy";
  const noAi =
    code === "no_ai"
      ? (m.noAi as
          | { reason?: unknown; own?: unknown; model?: unknown; why?: unknown; owner?: unknown; plan?: unknown }
          | undefined)
      : undefined;
  const signedOut = noAi?.reason === "not_signed_in";
  // The team's right hand on a plan (ADR 0137 §7): why its plan can't think now (`RIGHT_HAND_PLAN_LINES`); any agent's
  // computer with no such CLI, or no computer at all.
  const planLine =
    typeof noAi?.reason === "string" &&
    (RIGHT_HAND_PLAN_LINES.has(noAi.reason) ||
      noAi.reason === "cli_missing" ||
      noAi.reason === "no_computer" ||
      noAi.reason === "plan_hold" ||
      noAi.reason === "account_on_hold")
      ? `no_ai_${noAi.reason}`
      : null;
  // The plan's CLI failed: the line says what it said. A guard stopped it: the tool it reached for.
  const cause =
    (noAi?.reason === "cli_failed" || noAi?.reason === "plan_tools") && typeof noAi.why === "string" && noAi.why
      ? noAi.why
      : null;
  const own =
    signedOut &&
    (noAi?.own === "codex" ||
      noAi?.own === "claude_code" ||
      noAi?.own === "cursor" ||
      noAi?.own === "opencode" ||
      noAi?.own === "grok" ||
      noAi?.own === "antigravity" ||
      noAi?.own === "devin")
      ? noAi.own
      : null;
  if (own) {
    const brain = brainName(own);
    return t("chat.body.no_ai_not_signed_in", { brain, defaultValue: body });
  }
  if (USAGE_NOTES.has(code)) {
    // Skipped as already handled (ADR 0136): why, in place of the promise, and who asked for an answer anyway.
    const skipped = usageWaitOf(m)?.closed;
    if (skipped) {
      const line = closedNoteText(t, skipped);
      const by = (m.usageWait as { continuedByName?: unknown }).continuedByName;
      return typeof by === "string" && by
        ? `${line}\n\n_${t("chat.body.usage_wait_anyway", { name: by, defaultValue: "" })}_`
        : line;
    }
    const resetsAt = (m.usageWait as { resetsAt?: unknown } | undefined)?.resetsAt;
    const when = typeof resetsAt === "string" ? usageWhen(t, locale, resetsAt) : "";
    const said = t(`chat.body.${code}`, { ...params, when, defaultValue: body });
    const text = creditsEnded(t, m.usageWait, params.plan, said);
    // Someone said not to run it, its agent was archived, or it failed meanwhile: the promise above no longer holds.
    const wait = m.usageWait as { canceled?: unknown; reason?: unknown } | undefined;
    if (wait?.canceled !== true) return text;
    const why =
      wait.reason === "archived"
        ? t("chat.body.usage_wait_archived", { defaultValue: "It won't run: the agent was archived." })
        : wait.reason === "failed"
          ? t("chat.body.usage_wait_failed", {
              defaultValue: "It stopped on an error and won't run when the limit is back.",
            })
          : t("chat.body.usage_wait_canceled", { defaultValue: "Canceled. It won't run when the limit is back." });
    return `${text}\n\n_${why}_`;
  }
  // Long work paused near a limit (ADR 0118): its window in the reader's words.
  if (code === "usage_paused" || code === "usage_paused_budget") {
    const window = typeof params.window === "string" && params.window ? usageWindowText(t, params.window) : "";
    return creditsEnded(t, m.usageWait, params.plan, t(`chat.body.${code}`, { ...params, window, defaultValue: body }));
  }
  // Lodi's weekly card (ADR 0137 §9): its week in the reader's words; a list without the locale keeps the body, which
  // the server wrote in the person's language.
  if (code === "team_week")
    return locale && typeof params.from === "string" && typeof params.to === "string"
      ? params.period === "day"
        ? t("chat.body.team_day", { day: weekDay(locale, params.to), defaultValue: body })
        : t("chat.body.team_week", {
            from: weekDay(locale, params.from),
            to: weekDay(locale, params.to),
            defaultValue: body,
          })
      : body;
  // Long work's own update of a silent work (ADR 0121): what it does now, in the reader's words.
  // The right hand answered with another AI than its plan (`postStandInLine`): its line in the reader's words.
  if (code === "right_hand_stand_in" && typeof params.why === "string")
    return t(`chat.standIn.${params.viaKind === "key" ? "key" : "plan"}.${params.why}`, {
      via: params.via,
      plan: params.plan,
      defaultValue: body,
    });
  if (code === "work_auto_update") return autoUpdateText(t, params);
  // The autonomy brakes (ADR 0131): a working agent's status line, a proposal of costly work, the noise digest.
  if (code === "talker_status") return talkerStatusText(t, params, locale);
  if (code === "autonomy_proposal")
    return t(
      `chat.body.autonomy_proposal.${params.cost === "install" || params.cost === "long" ? params.cost : "pr"}`,
      {
        defaultValue: body,
      },
    );
  if (code === "autonomy_digest")
    return `${t("chat.body.autonomy_digest", { count: Number(params.count) || 0, defaultValue: body })}\n${typeof params.lines === "string" ? params.lines : ""}`;
  // A work that didn't finish or was stopped: why or by whom, and its last update.
  if (code === "work_end_failed" || code === "work_end_canceled") return workEndBody(t, code, params, m.workEnd, body);
  // An older note about a plan's limit (sent as the computer brain being unavailable): the plan's words.
  if (code === "brain_unavailable" && waitNote?.code === "plan_limit") {
    const plan = params.brain === "Codex" ? "ChatGPT" : "Claude";
    return t("chat.body.plan_limit_wait_unknown", { plan, defaultValue: body });
  }
  // Waiting on something that doesn't pass by itself: its cause and who fixes it, not "until it's back".
  const waitCause = code === "brain_unavailable" ? waitCauseOf(waitNote?.code) : null;
  if (waitCause) {
    const said = t(`chat.body.brain_unavailable_${waitCause}`, { ...params, defaultValue: body });
    const how = waitCause === "outdated" ? updateLine(t, m.brainUnavailable) : null;
    return how ? `${said}\n\n${how}` : said;
  }
  // A secret request posted before the body named its agent.
  const anon = code === "secret_request" && typeof params.agent !== "string";
  // Still in line after a long while, whatever holds the turn: one wording, older notes too.
  const shown = busy
    ? "brain_queued"
    : signedOut
      ? "no_ai_signed_out"
      : planLine
        ? `${planLine}${cause ? "Why" : ""}`
        : anon
          ? "secret_requestAnon"
          : code;
  const key = `chat.body.${shown}`;
  const model = typeof noAi?.model === "string" ? { model: noAi.model } : {};
  const notYours =
    noAi?.reason === "plans_not_yours" && typeof noAi.owner === "string"
      ? { owner: firstName(noAi.owner), plan: typeof noAi.plan === "string" ? noAi.plan : "Claude" }
      : noAi?.reason === "plan_not_shared" && typeof noAi.owner === "string"
        ? { owner: firstName(noAi.owner) }
        : {};
  // A card from before its line named whom the plan answers: its own words.
  if (noAi?.reason === "plan_not_shared" && typeof noAi.owner !== "string") return body;
  // i18next takes the first key that exists: a body with no `…NoComputer` words keeps its own.
  return t(params.computer && !namesComputer ? [`${key}NoComputer`, key] : key, {
    ...params,
    ...model,
    ...notYours,
    ...(cause ? { why: cause } : {}),
    defaultValue: body,
  });
}

/**
 * A conversation list's last-message line: a body the server wrote (`meta` from the list, same keys as
 * the message's) in the reader's language, as the chat shows it, on one plain line, never naming a computer; a GIF
 * or a sticker with no text as its word (ADR 0091: the list's `mediaKind`, or a kind its meta carries).
 */
export function previewBody(
  t: TFunction,
  text: string,
  meta: Meta | null,
  mediaKind?: unknown,
  threadId?: string,
): string {
  const words = previewText(t, text, meta, mediaKind);
  // A DM lists its latest activity anywhere. Say when the preview is in one of its threads.
  return threadId ? [t("threads.side.label"), words].filter(Boolean).join(" · ") : words;
}

function previewText(t: TFunction, text: string, meta: Meta | null, mediaKind?: unknown): string {
  // Never a voice message's words, even from a server that sent them: what was typed beside them, else its name
  // (ADR 0100).
  const typed = voiceOf(meta)?.text;
  if (typed) return previewOf(typed);
  if (isVoiceMeta(meta) || mediaKindOf(mediaKind) === "voice") return voiceWord(t, voiceLength(meta));
  // What happened on GitHub, as the chat's line says it: someone's words alone, under the agent's name, would read as
  // the agent's.
  if (meta?.bodyCode === "github_event") {
    const p = (meta.bodyParams ?? {}) as Record<string, string>;
    const line = t(p.answerFor ? "chat.notice.github.asked" : githubLineKey(p), { ...p, name: p.agent ?? "" });
    return previewOf(p.said ? `${line}: ${p.said}` : line);
  }
  // A reminder as its card says it: the reader's "Reminder" label, then its words without the server's prefix.
  if (isReminderMessage(meta ?? undefined))
    return previewOf(`${t("channel.reminder")}: ${reminderWords(reminderBody(text, meta ?? undefined))}`);
  if (!text.trim()) {
    const kind = mediaKindOf(mediaKind) ?? mediaKindOf(meta?.mediaKind) ?? mediaKindOf(meta?.media);
    if (kind) return mediaWord(t, kind);
  }
  return previewOf(meta ? serverBody(t, text, meta) : text);
}

/**
 * A message notification's snippet: a body the server wrote in the reader's language, else its text as it came; led by
 * whom an agent sent it for ("on behalf of Ana: …"), as the chat names them.
 */
export function latestText(t: TFunction, l: { text?: string; meta?: Meta | null; onBehalfOf?: string }) {
  const said = l.text && l.meta ? previewBody(t, l.text, l.meta) : l.text;
  return said && l.onBehalfOf ? `${t("chat.notice.askedBy", { person: l.onBehalfOf })}: ${said}` : said;
}
