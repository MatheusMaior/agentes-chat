import type { EmailDomainRecord } from "@agenteschat/client";
import { EMAIL_START_MAX, type emailLine } from "@agenteschat/client/lib/agent-email";
import { isolate } from "@agenteschat/client/lib/format";
import { sentLine } from "@agenteschat/client/lib/text";
import { clipText } from "@agenteschat/ui/widgets/spec";
import type { TFunction } from "i18next";
import type { IconName } from "@/ui";

/*
 * What the phone's screens of an agent's own email (ADR 0333) decide before they draw. Its folders, names, lines and
 * records are the web's own (`@agenteschat/client/lib/agent-email`). Pure, so it is unit-tested.
 */

/** The icon of the small line under an email (`emailLine`). */
export const LINE_ICON = {
  info: "info",
  clock: "clock",
  alert: "x",
  approve: "check",
  reply: "replyTo",
} as const satisfies Record<NonNullable<ReturnType<typeof emailLine>>["sign"], IconName>;

/** How an email starts, for its row: cut at a word with no "…", a hint of it however wide the list. */
export const startOf = (snippet: string) => clipText(sentLine(snippet), EMAIL_START_MAX).replace(/…$/, "");

/** The longest subject said inside one of our own lines. */
const SUBJECT_MAX = 60;
/** A stranger's subject inside our words, kept from turning their direction. */
export const quotedSubject = (t: TFunction, subject: string) =>
  isolate(clipText(sentLine(subject), SUBJECT_MAX) || t("approval.email.noSubject"));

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
 * What is left to do with the records as one text, to paste or to send to who manages the domain: what it is about
 * first (the records' names are only the part before the domain), then a block each, for a message has no columns.
 * Another server's to remove is named by its own value, never by ours.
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
        `${t("agentEmail.domain.records.value")}: ${r.conflict ?? r.value}`,
        r.priority === null || r.conflict ? null : t("agentEmail.domain.records.priority", { number: r.priority }),
        recordNote(t, r),
      ]
        .filter((line) => line !== null)
        .join("\n"),
    ),
  ].join("\n\n");
