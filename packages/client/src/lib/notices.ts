import type { TFunction } from "i18next";
import type { ConsultationStatus, MessageConsultation } from "../api/types";
import { agentGrammar } from "./grammar";
import { reachOf } from "./reach";
import { routineReplyOf } from "./routines";

type Meta = Record<string, unknown> | undefined;

/** What reached the agent's conversation (packages/engine/src/notices.ts; a test keeps the two lists equal). */
export const NOTICE_KINDS = [
  "routine_handoff",
  "consult_reply",
  "agent_note",
  "wait_result",
  "talker_reply",
  "proposal_result",
  "poll_result",
  "follow_up",
  "wake_skipped",
  "work_check_in",
  "run_stopped",
  "github_event",
  "github_check",
  "work_follow_up",
  "channel_work",
  "hand_off",
  "joined",
  "left",
  "member_joined",
  "first_delivery",
  "code_session",
  "video_result",
  "coding_session",
  "call_ask",
  "call_missed",
  "call_answered",
  "thumbs_up",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/**
 * An event an agent's conversation got (`meta.notice`): its routine's report,
 * another agent's answer or note, the late result of a wait. The agent reads
 * it as an event, never as a person's words; people see one compact line,
 * the text on demand. `from` is written for the agent ("@infra"), so the app
 * prefers its own words.
 */
export interface MessageNotice {
  kind: NoticeKind | (string & {});
  text: string;
  from: string | null;
  refs: Record<string, string>;
}

/**
 * Notices only for the agent they are for (packages/engine/src/notices.ts): another agent's note, the late result of a
 * wait, what a person decided on its proposal (its card already says it). People never see them: what matters to
 * them, the agent says in its reply.
 */
export const AGENT_ONLY_NOTICES: ReadonlySet<string> = new Set<NoticeKind>([
  "channel_work",
  "agent_note",
  "wait_result",
  "proposal_result",
  "poll_result",
  "work_check_in",
  "work_follow_up",
  "member_joined",
  // The brief of a person's first delivery (ADR 0264 addendum): the agent's reply is what they read.
  "first_delivery",
  // A clip it started ended (ADR 0293): the clip posts by itself; a failure, the agent tells.
  "video_result",
  // A coding session it wrote to ended its turn (ADR 0320): the agent tells what came of it.
  "coding_session",
  // Work asked out loud in a call (ADR 0298): people heard the ask, and hear the answer.
  "call_ask",
  // A 👍 on a question it asked (ADR 0131): the reaction shows on the message.
  "thumbs_up",
]);

/** A message that is a notice only its agent reads: left out of the conversation. */
export const isAgentOnlyNotice = (meta: Meta) => {
  const kind = (meta?.notice as { kind?: unknown } | undefined)?.kind;
  return typeof kind === "string" && AGENT_ONLY_NOTICES.has(kind);
};

/** The notice card of a message, or null (none, or a fast reply that shows as a normal message). */
export function noticeOf(meta: Meta): MessageNotice | null {
  const n = meta?.notice as { kind?: unknown; text?: unknown; from?: unknown; refs?: unknown } | undefined;
  if (!n || typeof n !== "object" || typeof n.kind !== "string" || typeof n.text !== "string") return null;
  if (n.kind === "talker_reply" || isTalkerReply(meta)) return null;
  const refs: Record<string, string> = {};
  if (n.refs && typeof n.refs === "object") {
    for (const [k, v] of Object.entries(n.refs)) if (typeof v === "string") refs[k] = v;
  }
  return { kind: n.kind, text: n.text, from: typeof n.from === "string" && n.from ? n.from : null, refs };
}

/**
 * A short reply the agent gave while its task kept working (`meta.talker`, or a `talker_reply`
 * notice): shown as its normal message, with a quiet "enquanto trabalha".
 */
export function isTalkerReply(meta: Meta): boolean {
  const talker = meta?.talker as { runId?: unknown } | undefined;
  if (talker && typeof talker === "object") return true;
  return (meta?.notice as { kind?: unknown } | undefined)?.kind === "talker_reply";
}

/** A fast reply given while its task waited (its computer, a person), not while it worked: "enquanto espera". */
export const talkerWaited = (meta: Meta) => (meta?.talker as { waiting?: unknown } | undefined)?.waiting === true;

/** The routine a report came from: the notice's refs, or the «name» in `from`. */
export function noticeRoutineName(notice: MessageNotice): string | null {
  if (notice.refs.routineName) return notice.refs.routineName;
  return notice.from?.match(/«([^»]+)»/)?.[1] ?? null;
}

/** "@infra" in `from` (or `refs.agentHandle`): the other agent's handle, to show its name. */
export function noticeAgentHandle(notice: MessageNotice): string | null {
  const handle = notice.refs.agentHandle ?? notice.from?.match(/^@([\w.-]+)$/)?.[1];
  return handle ? handle.replace(/^@/, "") : null;
}

/** `wake_skipped`: the handles an agent's mention couldn't wake (ADR 0097), for the line's names. */
export const skippedHandles = (notice: MessageNotice) => (notice.refs.agentHandles ?? "").split(",").filter(Boolean);

/** Who joined or left a channel (`joined`, `left`): the members its line names, in order (`refs.members`). */
export interface JoinLine {
  kind: "joined" | "left";
  members: { type: "person" | "agent"; id: string }[];
  /** Who added them; absent when they joined by themselves. */
  byUserId: string | null;
}

export function joinLineOf(meta: Meta): JoinLine | null {
  const n = noticeOf(meta);
  if (!n || (n.kind !== "joined" && n.kind !== "left")) return null;
  const members = (n.refs.members ?? "").split(",").flatMap((ref) => {
    const [type, id] = ref.split(":");
    return (type === "person" || type === "agent") && id ? [{ type, id } as const] : [];
  });
  return { kind: n.kind === "joined" ? "joined" : "left", members, byUserId: n.refs.by ?? null };
}

/** What the server posts in its own words, whoever is stored as its author: the workspace speaking, not a voice. */
const SYSTEM_BODIES: ReadonlySet<unknown> = new Set([
  "call_recap",
  "call_recording",
  "call_meeting",
  "meeting_invite",
  "call_voice_capped",
  "call_missed",
  "call_answered",
]);

/**
 * A missed call's line, or an answered one's an agent placed: nobody's words, so it is nothing new to read and nobody's
 * last message.
 */
export const isMissedCall = (meta: Meta) => meta?.bodyCode === "call_missed" || meta?.bodyCode === "call_answered";

/**
 * A line the workspace posts itself (a call's recap or recording, a missed call, the month's voice time used up): drawn
 * with no sender, no face, name or time header, its time in the line or card. The author it is stored with stays for
 * data and audit.
 */
export const isSystemLine = (meta: Meta) => SYSTEM_BODIES.has(meta?.bodyCode);

/** An automatic line in the conversation (a notice, a system line): nothing groups with it. */
export const isEventLine = (meta: Meta) => noticeOf(meta) !== null || isSystemLine(meta);

/**
 * A return's line (`follow_up`, ADR 0037): the agent coming back to a conversation, set (`pending`, then `done` or
 * `canceled`) or the notice that woke it (`wake`). Never drawn in the conversation (the agent's reply says it, its run's
 * steps keep "Agendou a volta à conversa"): the bar above the composer holds the returns still to come.
 */
export const isReturnLine = (meta: Meta) => (meta?.notice as { kind?: unknown } | undefined)?.kind === "follow_up";

/**
 * What a person reads of a notice, on the web and the phone alike: its line (`key`/`values`) and what "Ver" opens
 * (`detail`). `notice.text` and a notice message's body are written for the agent, in English: never shown. The
 * detail is the app's own words built from the refs (`words`), or what the notice carried that people wrote or asked
 * for (`content`: a routine's report, another agent's own answer, what someone wrote on GitHub); null when the line
 * says it all.
 */
export interface NoticeView {
  key: string;
  values: Record<string, string>;
  detail: { words: { key: string; values: Record<string, string> } } | { content: string } | null;
  /** Someone the agent doesn't answer wrote it on GitHub: a person here may ask the agent to answer ("Pedir resposta"). */
  answer: boolean;
}

/** A GitHub event's line (packages/engine/src/git/github-events.ts), by what happened and to which kind of item. */
export function githubLineKey(r: Record<string, string>) {
  const issue = r.item === "issue";
  const discussion = r.item === "discussion";
  switch (r.event) {
    case "comment":
      return issue
        ? "chat.notice.github.commentIssue"
        : discussion
          ? "chat.notice.github.commentDiscussion"
          : "chat.notice.github.comment";
    case "opened":
      return "chat.notice.github.opened";
    case "review":
      return r.state === "approved"
        ? "chat.notice.github.approved"
        : r.state === "changes_requested"
          ? "chat.notice.github.changes"
          : "chat.notice.github.reviewed";
    case "review_requested":
      return "chat.notice.github.reviewRequested";
    case "merged":
      return "chat.notice.github.merged";
    case "closed":
      return issue ? "chat.notice.github.closedIssue" : "chat.notice.github.closed";
    default:
      return "chat.notice.other";
  }
}

export function noticeView(
  m: { body: string; meta?: Meta | null },
  names: {
    author: string;
    agentByHandle: (handle: string) => string | null;
    /** A member's or a person's name by id (`joined`, `left`); absent: the line names its author. */
    nameOf?: (member: { type: "person" | "agent"; id: string }) => string | null;
    /** The names as one list in the reader's language ("Iara, Bento e Ada"). */
    list?: (names: string[]) => string;
  },
): NoticeView | null {
  const notice = noticeOf(m.meta ?? undefined);
  if (!notice) return null;
  const line = (key: string, values: Record<string, string> = {}, detail: NoticeView["detail"] = null) => ({
    key,
    values,
    detail,
    answer: false,
  });
  const kind = notice.kind as NoticeKind;
  switch (kind) {
    case "routine_handoff": {
      const routine = noticeRoutineName(notice);
      // The report is what the routine found for people: the same words the agent's reply unfolds.
      const report = m.body.trim() || notice.text.trim();
      const detail = report ? { content: report } : null;
      return routine
        ? line("chat.notice.routineHandoff", { routine }, detail)
        : line("chat.notice.routineHandoffAnon", {}, detail);
    }
    case "consult_reply": {
      const handle = noticeAgentHandle(notice);
      // `from` is written for the agent ("@infra"): the app says the agent's name, without the @.
      const from = handle ? (names.agentByHandle(handle) ?? handle) : null;
      const answer = notice.refs.answer?.trim();
      const detail = answer ? { content: answer } : null;
      return from
        ? line("chat.notice.consultReply", { from }, detail)
        : line("chat.notice.consultReplyAnon", {}, detail);
    }
    case "wake_skipped": {
      const agents = skippedHandles(notice)
        .map((h) => names.agentByHandle(h) ?? h)
        .join(", ");
      if (!agents) return line("chat.notice.wakeSkippedAnon", { name: names.author });
      const values = { name: names.author, agents };
      // No app words name this cause (the agent has no AI connected): the line says who wasn't reached and stops.
      if (notice.refs.reason === "no_ai") return line("chat.notice.wakeSkipped", values);
      const why =
        notice.refs.reason === "callable" ? "chat.notice.wakeSkippedCallable" : "chat.notice.wakeSkippedAudience";
      return line("chat.notice.wakeSkipped", values, { words: { key: why, values } });
    }
    // Only their agent reads these (`AGENT_ONLY_NOTICES`), a fast reply is the agent's own message, a stopped task
    // has its own pill: a person never gets a line of them here. Their words, if they ever show, are the app's.
    case "agent_note": {
      const handle = noticeAgentHandle(notice);
      const from = handle ? (names.agentByHandle(handle) ?? handle) : null;
      return from ? line("chat.notice.agentNote", { from }) : line("chat.notice.agentNoteAnon");
    }
    case "wait_result":
      return line("chat.notice.waitResult", { name: names.author });
    // What happened on GitHub: "Ver" opens what they wrote there and the link. Once someone asked the agent to answer
    // a stranger, the new notice says who asked.
    case "github_event": {
      const r = notice.refs;
      const values = {
        who: r.who ?? r.login ?? "",
        number: r.number ?? "",
        repo: r.repo ?? "",
        name: names.author,
        asker: r.asker ?? "",
      };
      const said = [notice.text.trim(), r.url ?? ""].filter(Boolean).join("\n\n");
      const detail = said ? { content: said } : null;
      if (r.answerFor) return line("chat.notice.github.asked", values, detail);
      return { ...line(githubLineKey(r), values, detail), answer: r.outside === "1" && !r.answeredBy };
    }
    // A check that failed on a code session's branch (ADR 0215): which, and on which pull request or commit. "Ver"
    // opens what the check itself said and its page; the agent's reply says what it does about it.
    case "github_check": {
      const r = notice.refs;
      const values = {
        check: r.check ?? "",
        number: r.number ?? "",
        commit: (r.sha ?? "").slice(0, 7),
        repo: r.repo ?? "",
      };
      const said = [notice.text.trim(), r.url ?? ""].filter(Boolean).join("\n\n");
      const key = r.number ? "chat.notice.github.checkFailed" : "chat.notice.github.checkFailedCommit";
      return line(key, values, said ? { content: said } : null);
    }
    // A code session's milestone, told in the conversation it was opened from (ADR 0215 §19): its pull request opened
    // or merged, or the session closed. A session's newest one may show as its card (`newestCodeSessionNotices`).
    case "code_session": {
      const r = notice.refs;
      const key =
        r.milestone === "pr_merged"
          ? "chat.notice.codeSession.prMerged"
          : r.milestone === "closed"
            ? "chat.notice.codeSession.closed"
            : "chat.notice.codeSession.prOpened";
      return line(key, { title: r.title ?? "", number: r.number ?? "" });
    }
    // Another agent's request, in the DM of the agent it went to (the apps draw it as its pair row, `handOffOf`).
    case "hand_off": {
      const handle = noticeAgentHandle(notice);
      return line("chat.notice.handOff", {
        from: handle ? (names.agentByHandle(handle) ?? handle) : "",
        to: names.author,
      });
    }
    // Who joined or left the channel: everyone's line, with who added them.
    case "joined":
    case "left": {
      const join = joinLineOf(m.meta ?? undefined);
      const who = (join?.members ?? []).map((x) => names.nameOf?.(x) ?? null).filter((x): x is string => Boolean(x));
      const values = {
        who: who.length > 0 ? (names.list?.(who) ?? who.join(", ")) : names.author,
        count: String(Math.max(1, join?.members.length ?? 1)),
      };
      if (kind === "left") return line("chat.notice.left", values);
      const by = join?.byUserId ? names.nameOf?.({ type: "person", id: join.byUserId }) : null;
      return by ? line("chat.notice.joinedBy", { ...values, by }) : line("chat.notice.joined", values);
    }
    // Drawn as a system line (`callMissedOf`): the server writes it with no `text`.
    case "call_missed":
      return line("chat.body.call_missed");
    case "call_answered":
      return line("chat.body.call_answered");
    // A return's line is the bar's (`isReturnLine`), never one of the conversation's.
    case "follow_up":
    case "member_joined":
    case "proposal_result":
    case "poll_result":
    case "work_check_in":
    case "work_follow_up":
    case "channel_work":
    case "talker_reply":
    case "run_stopped":
    case "first_delivery":
    case "video_result":
    case "coding_session":
    case "call_ask":
    case "thumbs_up":
      return line("chat.notice.other", { name: names.author });
    default:
      kind satisfies never;
      return line("chat.notice.other", { name: names.author });
  }
}

/**
 * Notices left out of the conversation: a return's line in every state (`isReturnLine`: the bar holds the returns
 * still to come, the agent's reply says the rest), and an @mention that couldn't wake an agent when the message that
 * named it is here with its own line about it (`meta.reach`).
 */
export function settledNotices(messages: readonly { id: string; meta?: Meta | null }[]): Set<string> {
  const out = new Set<string>();
  const byId = new Map(messages.map((m) => [m.id, m]));
  for (const m of messages) {
    const notice = noticeOf(m.meta ?? undefined);
    if (!notice) continue;
    if (notice.kind === "follow_up") out.add(m.id);
    else if (notice.kind === "wake_skipped") {
      const named = byId.get(notice.refs.messageId ?? "");
      const told = new Set(reachOf(named?.meta).map((e) => e.handle.toLowerCase()));
      const handles = skippedHandles(notice);
      if (handles.length > 0 && handles.every((h) => told.has(h.toLowerCase()))) out.add(m.id);
    }
  }
  return out;
}

const CONSULTATION_STATUSES: ReadonlySet<string> = new Set<ConsultationStatus>(["answered", "expired", "failed"]);

/**
 * Another agent's answer that carries its consultation (`consult_reply` refs: who asked whom, the question and
 * the answer apart, and `kind` `note` for work handed off): the app shows it as the consultation card, not the
 * text written for the asking agent. Null for older notices without them.
 */
export function consultationOfNotice(meta: Meta): { askerId: string; consultation: MessageConsultation } | null {
  const notice = noticeOf(meta);
  const r = notice?.kind === "consult_reply" ? notice.refs : null;
  if (!r?.askerAgentId || !r.agentId || !r.question || !r.status || !CONSULTATION_STATUSES.has(r.status)) return null;
  return {
    askerId: r.askerAgentId,
    consultation: {
      agentId: r.agentId,
      consultationId: r.consultationId ?? "",
      ...(r.kind === "note" ? { kind: "note" as const } : {}),
      status: r.status as ConsultationStatus,
      question: r.question,
      answer: r.answer ?? null,
    },
  };
}

type Said = { id: string; author: { type: string }; body: string; meta?: Record<string, unknown> };

/**
 * The routine reports the agent already told people about (ADR 0053 §7): the `noticeId` of every agent
 * message that answers one. Such a `routine_handoff` notice folds into that message (hidden in the
 * timeline); a report nobody answered still shows as its compact line.
 */
export function answeredNotices(messages: readonly Said[]): Set<string> {
  const out = new Set<string>();
  for (const m of messages) {
    const noticeId = routineReplyOf(m)?.noticeId;
    if (noticeId) out.add(noticeId);
  }
  return out;
}

/** A routine report answered by an agent's message in `answered`: left out of the timeline. */
export const isAnsweredNotice = (m: Pick<Said, "id" | "meta">, answered: ReadonlySet<string>) =>
  answered.has(m.id) && noticeOf(m.meta)?.kind === "routine_handoff";

/** The report a routine's message answers (its notice's text), when that notice is loaded here. */
export function routineReportText(messages: readonly Said[], noticeId: string | null): string | null {
  if (!noticeId) return null;
  const found = messages.find((m) => m.id === noticeId);
  const notice = found ? noticeOf(found.meta) : null;
  if (!found || !notice) return null;
  return found.body.trim() || notice.text.trim() || null;
}

/**
 * A person stopped one of the agent's tasks (ADR 0128): the line "Você parou esta tarefa · Dev foi avisado", with the
 * reason when one was said. `runId` lets who stopped it add a reason later ("Dizer por quê").
 */
export interface StoppedNotice {
  runId: string;
  /** The person who stopped it, or at whose word `byAgentId` did. */
  byUserId: string;
  byName: string;
  /** The agent that stopped it at that person's word (the right hand), and its name then. */
  byAgentId: string | null;
  byAgentName: string;
  label: string;
  was: "working" | "waiting" | "queued";
  reason: string | null;
}

export function stoppedNoticeOf(meta: Meta): StoppedNotice | null {
  const n = meta?.notice as { kind?: unknown; refs?: Record<string, unknown> } | undefined;
  if (n?.kind !== "run_stopped" || !n.refs) return null;
  const r = n.refs;
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  if (!s(r.runId)) return null;
  const was = r.was === "working" || r.was === "queued" ? r.was : "waiting";
  return {
    runId: s(r.runId),
    byUserId: s(r.byUserId),
    byName: s(r.byName),
    byAgentId: s(r.byAgentId) || null,
    byAgentName: s(r.byAgentName),
    label: s(r.label),
    was,
    reason: s(r.reason) || null,
  };
}

/** Whom a stop's line names: the agent that stopped it, the viewer ("You"), another person, or nobody. */
export type Stopper = { kind: "agent"; agentId: string } | { kind: "you" } | { kind: "person"; userId: string } | null;

/**
 * Whom a stop's line names (ADR 0128): the agent that stopped it at a person's word (the right hand) is never "you",
 * "you" only for the person who stopped it, any other person by name, and nobody when no person did (the system: its
 * cause says why).
 */
export function stopperOf(
  stop: { byUserId?: string | null; byAgentId?: string | null },
  meId: string | null | undefined,
): Stopper {
  if (stop.byAgentId) return { kind: "agent", agentId: stop.byAgentId };
  if (!stop.byUserId) return null;
  return stop.byUserId === meId ? { kind: "you" } : { kind: "person", userId: stop.byUserId };
}

/** Looks up a stopper's name: the agent's (`agent`) or the person's (`person`); empty or missing when not known. */
export interface StopperNames {
  agent: (agentId: string) => string | null | undefined;
  person: (userId: string) => string | null | undefined;
}

/** The name a stop's line gives its stopper (`stopperOf`); null for "you", for nobody, or when the name isn't known. */
export function stopperName(stopper: Stopper, names: StopperNames): string | null {
  if (stopper?.kind === "agent") return names.agent(stopper.agentId) || null;
  if (stopper?.kind === "person") return names.person(stopper.userId) || null;
  return null;
}

/**
 * A stop pill's sentence (web and phone, the chat's pill and the task panel): "You stopped Ada", "Lodi stopped Ada" or
 * "Ana stopped Ada"; null when there is no one to name, and the caller's own words for the stop say it.
 */
export function stopLine(t: TFunction, agent: string, stopper: Stopper, names: StopperNames): string | null {
  const { context } = agentGrammar(agent);
  if (stopper?.kind === "you") return t("taskManager.stopped.line", { agent, context });
  const name = stopperName(stopper, names);
  return name ? t("taskManager.stopped.lineBy", { name, agent, context }) : null;
}
