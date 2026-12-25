import type { ReceivedMail } from "@agenteschat/adapters";

/** Mailboxes no person reads: an answer to one is lost, or starts a loop. */
const NO_REPLY =
  /^(?:mailer-daemon|postmaster|no-?reply|do-?not-?reply|nao-?responda|noresponder|bounces?|notifications?)(?:[+._-]|$)/i;
const SUBJECT =
  /^(?:auto:|automatic reply|auto-reply|out of (?:the )?office|resposta autom[aá]tica|ausente\b|aus[eê]ncia\b|respuesta autom[aá]tica|fuera de la oficina|abwesenheitsnotiz|r[ée]ponse automatique)/i;

/** Their presence alone says it. */
const MARKED = [
  "list-id",
  "list-unsubscribe",
  "list-post",
  "list-help",
  "x-autoreply",
  "x-autorespond",
  "x-autoreply-from",
  "x-mail-autoreply",
  "feedback-type",
];

/**
 * Whether a program wrote it: a list, an automatic answer, a bounce, a sender nobody reads. The rules MillionSend
 * refuses to answer by (its `packages/core/src/receiving/automated.ts`).
 */
export function isAutomatic({ headers, from, subject }: Pick<ReceivedMail, "headers" | "from" | "subject">): boolean {
  // A repeated header's values come joined by newlines.
  const some = (name: string, test: (value: string) => boolean) =>
    Boolean(headers[name]?.split("\n").some((value) => test(value.trim())));
  return (
    some("return-path", (v) => v === "<>" || v === "") ||
    some("auto-submitted", (v) => v !== "" && v.toLowerCase() !== "no") ||
    some("precedence", (v) => /^(?:bulk|list|junk|auto_reply)$/i.test(v)) ||
    some("x-auto-response-suppress", (v) => /\b(?:all|autoreply|oof)\b/i.test(v)) ||
    some("content-type", (v) => /^multipart\/report\b/i.test(v)) ||
    MARKED.some((name) => headers[name] !== undefined) ||
    NO_REPLY.test(from.address.slice(0, from.address.lastIndexOf("@"))) ||
    SUBJECT.test(subject.trim())
  );
}
