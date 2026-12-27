import type { TFunction } from "i18next";
import { ApiError } from "../api/http";
import type {
  Agent,
  AgentEmailConversation,
  AgentEmailFilter,
  AgentEmailHealth,
  AgentEmailItem,
  AgentEmailPage,
  AgentEmailQuestion,
  AgentEmailSettings,
  AgentEmailThread,
  AgentEmailWriters,
  EmailDomain,
  EmailDomainRecord,
} from "../api/types";
import { hasAgentOwner } from "./agent-owner";
import { audienceNames, audienceNotice, modeOf } from "./audience";
import { errorCode } from "./errors";
import { formatShare, formatWeekdayTime } from "./format";
import { agentGrammar } from "./grammar";
import { sentLine as oneLine, visibleText } from "./text";

const HELD = {
  phishing: "phishing",
  injection: "orders",
  virus: "virus",
  risky_attachment: "file",
  failed_auth: "sender",
  unauthenticated_sender: "sender",
  not_allowlisted: "allowlist",
  unscreened: "unchecked",
  screening_cap: "unchecked",
  // A person here moved it.
  person: "person",
} as const;

const heldKey = (reason: string | null) =>
  (reason && Object.hasOwn(HELD, reason) && HELD[reason as keyof typeof HELD]) || "unsafe";

/** Why an email is in Spam, in one sentence. One this build doesn't know: it wasn't found safe. */
export const heldLine = (t: TFunction, reason: string | null, agent: string) =>
  t(`agentEmail.spam.${heldKey(reason)}`, agentGrammar(agent));

/** The names of the workspace, its people and its agents, each with the addresses it may write from. */
export type EmailNames = ReadonlyMap<string, ReadonlySet<string>>;
const nameKey = (name: string) => name.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

export function emailNames(known: Iterable<{ name: string; email?: string }>): EmailNames {
  const names = new Map<string, Set<string>>();
  for (const { name, email } of known) {
    const its = names.get(nameKey(name)) ?? new Set();
    names.set(nameKey(name), email ? its.add(email.toLowerCase()) : its);
  }
  return names;
}

/**
 * Who an email is from or to, in a line with no room for the address. Whoever writes picks the name, so the real
 * address stands in for one that itself reads as an address, and for one that is somebody's here (`ours`) from an
 * address that isn't theirs.
 */
export function emailWho(name: string | null, address: string, ours?: EmailNames): string {
  const said = oneLine(name ?? "");
  const its = ours?.get(nameKey(said));
  return said && !/[@＠﹫]/.test(said) && (!its || its.has(address.toLowerCase())) ? said : visibleText(address);
}

/** The folders of an agent's email, as every mail app has them. */
export const EMAIL_FOLDERS = ["inbox", "sent", "spam"] as const;
export type EmailFolder = (typeof EMAIL_FOLDERS)[number];
/** A folder named in an address; undefined for anything else. */
export const emailFolder = (value: unknown): EmailFolder | undefined => EMAIL_FOLDERS.find((f) => f === value);
/** Each folder as the server lists it. */
export const EMAIL_FILTER = { inbox: "inbox", sent: "sent", spam: "held" } satisfies Record<
  EmailFolder,
  AgentEmailFilter
>;

type InFolder = Pick<AgentEmailItem, "direction" | "state">;

/** Where a conversation opened by its address alone belongs. */
export function emailFolderOf(items: readonly InFolder[]): EmailFolder {
  const cameIn = items.filter((item) => item.direction === "in");
  if (cameIn.length === 0) return items.length > 0 ? "sent" : "inbox";
  return cameIn.every((item) => item.state === "held") ? "spam" : "inbox";
}

/** A longer conversation opens on its last emails, the older ones behind one line. */
const LAST_SHOWN = 3;

/**
 * The first email a conversation shows as it opens: its last ones, and as far back as what the person came for, the
 * oldest one held in Spam or not read yet anywhere else. One email alone is never what is left out.
 */
export function firstShown(items: readonly (InFolder & Pick<AgentEmailItem, "unread">)[], folder: EmailFolder): number {
  const came = items.findIndex((item) =>
    folder === "spam" ? item.state === "held" : item.unread && item.state !== "held",
  );
  const from = Math.min(Math.max(0, items.length - LAST_SHOWN), came < 0 ? items.length : came);
  return from < 2 ? 0 : from;
}

const UNANSWERED = {
  automatic: "automatic",
  unverified: "sender",
  archived: "archived",
  workspace_paused: "workspace",
  audience: "audience",
  plan: "plan",
  limit: "limit",
  sending_paused: "sending",
  undeliverable: "undeliverable",
  sender_left: "senderLeft",
  expired: "noApproval",
  refused: "refused",
  canceled: "requestCanceled",
  not_sent: "notSent",
  not_needed: "notNeeded",
} as const;

/** Whose email it is, for the sentences that name them. `writers`: absent until its settings are read. */
export interface EmailOwner {
  agent: string;
  org: string;
  writers: AgentEmailWriters | undefined;
}

/**
 * Why the last email that came in got no answer; null for a run that failed and for a reason this build doesn't know.
 * `writers`: who may write now, which may have changed since.
 */
export function unansweredReason(
  t: TFunction,
  reason: string | null,
  { agent, org, writers }: EmailOwner,
): string | null {
  const values = { ...agentGrammar(agent), org };
  if (reason === "not_allowed")
    return t(`agentEmail.reason.${writers === "list" || writers === "team" ? writers : "notAllowed"}`, values);
  if (!reason || !Object.hasOwn(UNANSWERED, reason)) return null;
  return t(`agentEmail.reason.${UNANSWERED[reason as keyof typeof UNANSWERED]}`, values);
}

/**
 * What a conversation says of the email it left without an answer: a run that failed or an answer nobody let out is the
 * conversation's to tell. Null when the email carries a reason of its own, or there is nothing to add.
 */
export function unansweredLine(
  t: TFunction,
  thread: Pick<AgentEmailConversation, "state" | "reason"> | undefined,
  lastIn: Pick<AgentEmailItem, "reason"> | undefined,
  owner: EmailOwner,
): string | null {
  if (thread?.state !== "not_answered" || lastIn?.reason) return null;
  if (thread.reason === "run_failed") return t("agentEmail.runFailed", agentGrammar(owner.agent));
  const reason = unansweredReason(t, thread.reason, owner);
  return reason && t("agentEmail.unanswered", { reason });
}

const NOT_SENT = {
  bounced: "bounced",
  soft_bounce: "cameBack",
  address_gone: "addressGone",
  off: "off",
  archived: "archived",
  workspace_paused: "workspacePaused",
  sending_paused: "sendingPaused",
  expired: "expired",
  private_code: "secret",
  loop_guard: "loop",
  loop_burst: "loop",
  reply_to_redirect: "redirect",
  not_found: "gone",
  suppressed: "refused",
  all_recipients_suppressed: "refused",
  canceled: "canceled",
  failed: "service",
  held_by_provider: "service",
} as const;

/** Nearly every email arrives in seconds: one on its way for less than this says nothing of it. */
const ON_ITS_WAY_AFTER_MS = 5 * 60_000;
/** The server asks what became of an email for 3 days (`readStatuses` in the engine): after that nobody knows. */
const ON_ITS_WAY_UNTIL_MS = 3 * 86_400_000;

/**
 * What became of an email the agent sent, when that is something to know; null for one that arrived or has just left.
 * The mail service's word may say more after a colon (`loop_guard:auto_reply`); one this build doesn't know only says
 * it wasn't sent. `readAt`: when the item was read from the server, in ms.
 */
export function sentLine(
  t: TFunction,
  item: Pick<AgentEmailItem, "state" | "reason" | "at">,
  readAt: number,
): string | null {
  if (item.state === "sending") return t("agentEmail.sent.sending");
  if (item.state === "sent") {
    const age = readAt - Date.parse(item.at);
    return age >= ON_ITS_WAY_AFTER_MS && age < ON_ITS_WAY_UNTIL_MS ? t("agentEmail.sent.onItsWay") : null;
  }
  if (item.state === "bounced") return t(`agentEmail.sent.${item.reason === "soft_bounce" ? "cameBack" : "bounced"}`);
  if (item.state === "complained") return t("agentEmail.sent.spam");
  if (item.state !== "failed") return null;
  const why = item.reason?.split(":")[0] ?? "";
  return t(`agentEmail.sent.${Object.hasOwn(NOT_SENT, why) ? NOT_SENT[why as keyof typeof NOT_SENT] : "failed"}`);
}

/**
 * The one small line under an email: why one that came in got no answer, or who let one of the agent's out and what
 * became of it. `answers`: something came in before it. `readAt`: when it was read from the server, in ms. `nameOf`: a
 * member's name, none for who left.
 */
export function emailLine(
  t: TFunction,
  item: Pick<AgentEmailItem, "direction" | "state" | "reason" | "sentBy" | "at">,
  { answers, readAt, nameOf }: { answers: boolean; readAt: number; nameOf: (userId: string) => string | undefined },
  owner: EmailOwner,
): { sign: "info" | "clock" | "alert" | "approve" | "reply"; text: string } | null {
  if (item.state === "held") return null;
  if (item.direction === "in") {
    const reason = unansweredReason(t, item.reason, owner);
    return reason ? { sign: "info", text: t("agentEmail.unanswered", { reason }) } : null;
  }
  const { state, sentBy } = item;
  const sent = sentLine(t, item, readAt);
  const by = sentBy && sentBy !== "itself" ? nameOf(sentBy.userId) : undefined;
  const letOut = !sentBy
    ? null
    : sentBy !== "itself"
      ? by
        ? t("agentEmail.approvedBy", { person: by })
        : t("agentEmail.approvedByGone")
      : // One that never left was let out by nobody.
        state === "sending" || state === "failed"
        ? null
        : t(answers ? "agentEmail.answeredItself" : "agentEmail.sentItself");
  const text = [letOut, sent].filter(Boolean).join(" · ");
  if (!text) return null;
  if (sent) return { sign: state === "sending" || state === "sent" ? "clock" : "alert", text };
  return { sign: sentBy === "itself" ? "reply" : "approve", text };
}

/** What waits for the person in an agent's email: a request of its to decide, or a question of its to answer. */
export type EmailAsk = { approvalId: string } | { question: AgentEmailQuestion };

/** The one of a conversation or of the inbox that has waited longest. An older server knows no questions. */
export const emailAsk = (
  from: { approvalId?: string; question?: AgentEmailQuestion } | null | undefined,
): EmailAsk | null =>
  from?.question ? { question: from.question } : from?.approvalId ? { approvalId: from.approvalId } : null;

/** What the line over the inbox says and opens; `subject`: the only email's, as the screen shows a stranger's words. */
export function asksLine(
  t: TFunction,
  { waits, asks }: Pick<AgentEmailPage, "waits" | "asks">,
  agent: string,
  shown: (subject: string) => string,
): { ask: EmailAsk; text: string } | null {
  const from = waits ?? asks;
  const ask = emailAsk(from);
  if (!from || !ask) return null;
  const g = agentGrammar(agent);
  if (from.count > 1)
    return { ask, text: t(waits?.questions ? "agentEmail.asksAny" : "agentEmail.asks", { ...g, count: from.count }) };
  const said = { ...g, subject: shown(from.subject) };
  return { ask, text: t("question" in ask ? "agentEmail.asksAnswer" : "agentEmail.asksOne", said) };
}

/** The same in the conversation it is about. */
export const waitsLine = (t: TFunction, ask: EmailAsk, agent: string) =>
  t("question" in ask ? "agentEmail.waitsAnswer" : "agentEmail.waits", agentGrammar(agent));

/**
 * The one mark a conversation has in the list, with what it says to a screen reader. In Sent one that didn't arrive
 * comes first, in the words the conversation has for it: nothing else says it, while a request that waits for the
 * reader is also in the inbox and over it.
 */
export function rowMark(
  t: TFunction,
  { state, reason, mine, at }: Pick<AgentEmailThread, "state" | "reason" | "mine" | "at">,
  folder: EmailFolder,
): { sign: "alert" | "waiting"; text: string } | null {
  if (folder === "sent" && state === "failed")
    return { sign: "alert", text: sentLine(t, { state, reason, at }, 0) ?? "" };
  return state === "waiting" && mine ? { sign: "waiting", text: t("agentEmail.waitingYou") } : null;
}

/** What the workspace has to know of how its agents' email fares; null while all is well. */
export function emailHealthNotice(
  t: TFunction,
  locale: string,
  health: AgentEmailHealth | undefined,
  org: string,
): { paused: boolean; title: string; text: string } | null {
  if (!health || health.status === "ok" || !health.metric) return null;
  const spam = health.metric === "complaint";
  const rate = formatShare(locale, health.rate);
  if (health.status === "warning")
    return {
      paused: false,
      title: t(spam ? "agentEmail.health.spam" : "agentEmail.health.bouncing", { org }),
      text: t(spam ? "agentEmail.health.spamText" : "agentEmail.health.bouncingText", { rate }),
    };
  return {
    paused: true,
    title: health.resumesAt
      ? t("agentEmail.health.paused", { when: formatWeekdayTime(locale, health.resumesAt) })
      : t("agentEmail.health.pausedOpen"),
    text: t(spam ? "agentEmail.health.pausedSpam" : "agentEmail.health.pausedBounce", {
      org,
      rate,
      limit: formatShare(locale, health.limit),
    }),
  };
}

/** More names than these say "some people": who they are is one press away. */
const ANSWERS_NAMED = 3;

/**
 * Whom an agent that doesn't answer everyone answers by email, for its page and its settings; empty for one that does.
 * What somebody outside can expect comes after it where they may write and only its audience stands in the way: not with
 * a plan that answers none of them, paused work, a server that doesn't say (`notice`), or nobody to answer at all.
 */
export function emailAudienceLine(
  t: TFunction,
  agent: Agent,
  { writers, notice }: Partial<Pick<AgentEmailSettings, "writers" | "notice">>,
  nameOf: (userId: string) => string | undefined,
  roleName: (roleId: string) => string | undefined,
): string {
  const mode = modeOf(agent);
  if (mode === "everyone") return "";
  const g = agentGrammar(agent.name);
  const picked = agent.audience && [...agent.audience.userIds, ...(agent.audience.roleIds ?? [])];
  if (!hasAgentOwner(agent) && (mode === "owner" || picked?.length === 0)) return t("audience.notice.nobody", g);
  const known = audienceNames(agent, nameOf, roleName).length;
  // With none known, the names may still be on their way.
  const some = known === 0 || known > ANSWERS_NAMED;
  const a = some ? t("audience.notice.some", g) : audienceNotice(t, agent, nameOf, roleName);
  // Null: the agent was open when it was read, and has been narrowed since.
  const only = notice === "audience" || notice === null;
  return only && writers !== "team" ? t("common.joinSentences", { a, b: t("agentEmail.notice.wroteFirst", g) }) : a;
}

/** How much of an email's start its row in the list says: a hint of it, however wide the list. */
export const EMAIL_START_MAX = 44;

/** The longest text the server searches an agent's email for. */
export const EMAIL_SEARCH_MAX = 200;

/** A name to type where a domain is asked for. */
export const EMAIL_DOMAIN_EXAMPLE = "agents.example.com";

/**
 * Where the workspace's own domain is, as its screens tell it. `making`: its records are on their way. `records`: they
 * wait to be added. `broken`: some are gone. `lost`: no record brings it back. `expired`: never finished. `letGo`: its
 * records were gone for 30 days.
 */
export type EmailDomainStage = "making" | "records" | "ready" | "used" | "broken" | "lost" | "expired" | "letGo";

export function emailDomainStage(d: EmailDomain): EmailDomainStage {
  if (d.state === "expired") return d.wasReady ? "letGo" : "expired";
  if (!d.records) return d.state === "pending" ? "making" : "lost";
  if (d.state === "pending") return "records";
  if (d.state === "broken") return "broken";
  return d.inUse ? "used" : "ready";
}

/** Whether new email to the domain doesn't arrive: its receiving record is gone, or another server comes before it. */
export const receivesNothing = (records: EmailDomainRecord[]) =>
  records.some((r) => r.purpose === "receive" && (!r.found || r.conflict));

/** What a person still has to put right: the records that are gone, or all of them when none says so. */
export function missingRecords(records: EmailDomainRecord[]): EmailDomainRecord[] {
  const missing = records.filter((r) => !r.optional && (!r.found || r.conflict));
  return missing.length > 0 ? missing : records;
}

/**
 * The records by what is left to do with them: another mail server's to remove, ours to add with the optional ones last,
 * ours that are there.
 */
export function recordsLeft(records: EmailDomainRecord[]) {
  const ours: EmailDomainRecord[] = records.map(({ conflict: _, ...r }) => r);
  return {
    remove: records.filter((r) => r.conflict),
    add: ours.filter((r) => !r.found).sort((a, b) => Number(a.optional) - Number(b.optional)),
    found: ours.filter((r) => r.found),
  };
}

/** The name to use in place of one whose email goes somewhere else already, as the refusal gives it. */
export const suggestedEmailDomain = (error: unknown): string | null =>
  errorCode(error) === "agent_mail.domain_has_email" && error instanceof ApiError
    ? String(error.params?.suggestion ?? "") || null
    : null;

/** The domain's line in Settings: one true sentence for where it is. */
export function emailDomainLine(t: TFunction, d: EmailDomain): string {
  const stage = emailDomainStage(d);
  if (stage === "used" || stage === "ready")
    return t(`agentEmail.domain.line.${d.moving ? "moving" : stage === "used" ? "used" : "unused"}`, {
      count: d.moving,
    });
  const needed = (d.records ?? []).filter((r) => !r.optional);
  if (needed.some((r) => r.conflict)) return t("agentEmail.domain.line.conflict");
  if (stage !== "records") return t(`agentEmail.domain.line.${stage}`);
  return t("agentEmail.domain.line.found", { found: needed.filter((r) => r.found).length, total: needed.length });
}

/** The records as one text, for whoever manages the domain: a tab between columns, so it pastes into a sheet too. */
export const recordsText = (t: TFunction, records: EmailDomainRecord[]) =>
  [
    (["type", "name", "value", "priorityName"] as const).map((column) => t(`agentEmail.domain.records.${column}`)),
    ...records.map((r) => [r.type, r.host, r.value, r.priority ?? ""]),
  ]
    .map((row) => row.join("\t"))
    .join("\n");
