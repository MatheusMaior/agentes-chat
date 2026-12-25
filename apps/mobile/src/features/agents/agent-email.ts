import type { AgentEmailItem, AgentEmailThread, EmailDomainRecord } from "@agenteschat/client";
import { heldReason, sentLine, unansweredReason } from "@agenteschat/client/lib/agent-email";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { breaksAfterAt, sentLine as sentWords, visibleText } from "@agenteschat/client/lib/text";
import type { TFunction } from "i18next";
import type { IconName } from "@/ui";

/*
 * What the phone's screens of an agent's own email (ADR 0333) decide before they draw. Why an email was held or got no
 * answer, how the workspace's email fares and how an own domain stands are the web's own words
 * (`@agenteschat/client/lib/agent-email`). Pure, so it is unit-tested.
 */

/** Whose email it is, for the sentences that name them. `writers`: absent until its settings are read. */
export type EmailNames = Parameters<typeof unansweredReason>[2];

/**
 * Who a stranger's email is from, by the name they gave or their address, with every character that could make it pass
 * for another written out. `name`: only their own, empty with none.
 */
export function senderOf(given: string | null, from: string) {
  const name = sentWords(given ?? "");
  const address = visibleText(from);
  return { name, address, who: name || breaksAfterAt(address) };
}

export interface EmailMark {
  icon: IconName;
  text: string;
  /** It waits on a person, or it went wrong. */
  tone: "neutral" | "wait" | "danger";
}

/** How a conversation stands in the list; null when it goes on by itself. */
export function threadMark(
  t: TFunction,
  { state, reason, mine }: Pick<AgentEmailThread, "state" | "reason" | "mine">,
  names: EmailNames,
): EmailMark | null {
  switch (state) {
    case "waiting":
      return { icon: "wait", text: t(mine ? "agentEmail.waitingYou" : "work.line.waitingApproval"), tone: "wait" };
    case "held":
      return { icon: "eyeoff", text: heldReason(t, reason), tone: "neutral" };
    case "failed":
      return { icon: "x", text: t("agentEmail.notDelivered"), tone: "danger" };
    case "not_answered":
      return {
        icon: "info",
        text: unansweredReason(t, reason, names) ?? t("agentEmail.notAnswered"),
        tone: "neutral",
      };
    default:
      return null;
  }
}

/**
 * What a conversation says of the email it left without an answer, when that email carries no reason of its own. Null
 * when there is nothing to add.
 */
export function unansweredLine(
  t: TFunction,
  thread: Pick<AgentEmailThread, "state" | "reason"> | undefined,
  lastIn: Pick<AgentEmailItem, "reason"> | undefined,
  names: EmailNames,
): string | null {
  if (thread?.state !== "not_answered" || lastIn?.reason) return null;
  if (thread.reason === "run_failed") return t("agentEmail.runFailed", agentGrammar(names.agent));
  const reason = unansweredReason(t, thread.reason, names);
  return reason && t("agentEmail.unanswered", { reason });
}

/**
 * The lines under one email: why it was held or got no answer, or who let the agent's own out and what became of it.
 * `answers`: something came in before it. `readAt`: when it was read from the server, in ms. `nameOf`: a member's
 * name, null for one who left.
 */
export function itemMarks(
  t: TFunction,
  item: Pick<AgentEmailItem, "direction" | "state" | "reason" | "sentBy" | "at">,
  { answers, readAt, nameOf }: { answers: boolean; readAt: number; nameOf: (userId: string) => string | null },
  names: EmailNames,
): EmailMark[] {
  if (item.state === "held") {
    const facts = { ...agentGrammar(names.agent), reason: heldReason(t, item.reason) };
    return [{ icon: "eyeoff", text: t("agentEmail.heldBack", facts), tone: "neutral" }];
  }
  if (item.direction === "in") {
    const reason = unansweredReason(t, item.reason, names);
    return reason ? [{ icon: "info", text: t("agentEmail.unanswered", { reason }), tone: "neutral" }] : [];
  }
  const marks: EmailMark[] = [];
  const left = item.state !== "sending" && item.state !== "failed";
  if (item.sentBy === "itself") {
    if (left)
      marks.push({
        icon: "replyTo",
        text: t(answers ? "agentEmail.answeredItself" : "agentEmail.sentItself"),
        tone: "neutral",
      });
  } else if (item.sentBy) {
    const person = nameOf(item.sentBy.userId);
    marks.push({
      icon: "check",
      text: person ? t("agentEmail.approvedBy", { person }) : t("agentEmail.approvedByGone"),
      tone: "neutral",
    });
  }
  const sent = sentLine(t, item, readAt);
  if (sent)
    marks.push(
      item.state === "sending" || item.state === "sent"
        ? { icon: "clock", text: sent, tone: "neutral" }
        : { icon: item.state === "complained" ? "info" : "x", text: sent, tone: "danger" },
    );
  return marks;
}

/** The writers' list with what was typed added: each once, a domain's "@" as the server keeps it. */
export const withWriters = (rules: readonly string[], typed: readonly string[]) => [...new Set([...rules, ...typed])];

/** What a record needs said: another mail server in its way, or whose it proves the domain to be. */
export const recordNote = (t: TFunction, r: Pick<EmailDomainRecord, "conflict" | "purpose">): string | null =>
  r.conflict === "."
    ? t("agentEmail.domain.records.refuses")
    : r.conflict
      ? t("agentEmail.domain.records.conflict", { server: r.conflict })
      : r.purpose === "proof"
        ? t("agentEmail.domain.records.proof")
        : null;

/**
 * The records as one text to paste or to send to who manages the domain: what it is about first (the records' names
 * are only the part before the domain), then a block each, for a message has no columns.
 */
export const recordsMessage = (
  t: TFunction,
  about: { title: string; text: string },
  records: readonly EmailDomainRecord[],
) =>
  [
    `${about.title}\n${about.text}`,
    ...records.map((r) =>
      [
        r.type,
        `${t("agentEmail.domain.records.name")}: ${r.host}`,
        `${t("agentEmail.domain.records.value")}: ${r.value}`,
        r.priority === null ? null : t("agentEmail.domain.records.priority", { number: r.priority }),
        recordNote(t, r),
      ]
        .filter((line) => line !== null)
        .join("\n"),
    ),
  ].join("\n\n");
