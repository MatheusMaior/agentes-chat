import type { TFunction } from "i18next";
import { ApiError } from "../api/http";
import type { AgentEmailHealth, AgentEmailItem, AgentEmailWriters, EmailDomain, EmailDomainRecord } from "../api/types";
import { errorCode } from "./errors";
import { formatShare, formatWeekdayTime } from "./format";
import { agentGrammar } from "./grammar";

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
} as const;

/** Why an email was set aside unread. One this build doesn't know: it wasn't found safe. */
export const heldReason = (t: TFunction, reason: string | null) =>
  t(`agentEmail.reason.${(reason && Object.hasOwn(HELD, reason) && HELD[reason as keyof typeof HELD]) || "unsafe"}`);

const UNANSWERED = {
  automatic: "automatic",
  unverified: "sender",
  archived: "archived",
  workspace_paused: "workspace",
  audience: "audience",
  limit: "limit",
  sending_paused: "sending",
  undeliverable: "undeliverable",
  sender_left: "senderLeft",
  expired: "noApproval",
  not_sent: "notSent",
  not_needed: "notNeeded",
} as const;

/**
 * Why the last email that came in got no answer; null for a run that failed and for a reason this build doesn't know.
 * `writers`: who may write now, which may have changed since.
 */
export function unansweredReason(
  t: TFunction,
  reason: string | null,
  { agent, org, writers }: { agent: string; org: string; writers: AgentEmailWriters | undefined },
): string | null {
  const values = { ...agentGrammar(agent), org };
  if (reason === "not_allowed")
    return t(`agentEmail.reason.${writers === "list" || writers === "team" ? writers : "notAllowed"}`, values);
  if (!reason || !Object.hasOwn(UNANSWERED, reason)) return null;
  return t(`agentEmail.reason.${UNANSWERED[reason as keyof typeof UNANSWERED]}`, values);
}

const NOT_SENT = {
  bounced: "bounced",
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

/** The records as a person goes through them: another mail server's to remove, those still to add, then the found ones. */
export function recordsInOrder(records: EmailDomainRecord[]): EmailDomainRecord[] {
  const place = (r: EmailDomainRecord) => (r.conflict ? 0 : r.found ? 3 : r.optional ? 2 : 1);
  return [...records].sort((a, b) => place(a) - place(b));
}

/** Whether all that is left to do is to remove another mail server's record. */
export const onlyConflict = (records: EmailDomainRecord[]) => missingRecords(records).every((r) => r.conflict);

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
    [t("agentEmail.domain.records.type"), t("agentEmail.domain.records.name"), t("agentEmail.domain.records.value")],
    ...records.map((r) => [r.type, r.host, r.priority === null ? r.value : `${r.priority} ${r.value}`]),
  ]
    .map((row) => row.join("\t"))
    .join("\n");
