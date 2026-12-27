import type { AppLocale } from "@agenteschat/i18n/locale";
import type { ApprovalView } from "./approvals";

/**
 * An approval's title in a person's language, where the server itself says it to them: a push, the email of what still
 * waits, a line on an outside chat surface. The words are the apps' own (their cards' title), which live with the apps,
 * so the server process hands them in once at boot. Unset (the engine alone, its tests): the title as stored, which is
 * the tool's, in English.
 */

export type WordedApproval = Pick<
  ApprovalView,
  "tool" | "scope" | "title" | "detail" | "params" | "email" | "connector" | "why"
>;
export type ApprovalWording = (locale: AppLocale, approval: WordedApproval) => string;

let current: ApprovalWording | null = null;

export function setApprovalWording(wording: ApprovalWording | null): void {
  current = wording;
}

/** Whether titles come out in the person's language: without it only an English reader gets the stored one. */
export const approvalWordingOn = (): boolean => current !== null;

export const approvalTitleIn = (locale: AppLocale, approval: WordedApproval): string =>
  current?.(locale, approval).trim() || approval.title;
