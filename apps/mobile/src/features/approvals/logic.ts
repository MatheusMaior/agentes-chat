import type { Approval } from "@agenteschat/client";
import { approvalCards, approveAlwaysKinds } from "@agenteschat/client/lib/approval-card";
import { approveAlwaysOffered } from "@agenteschat/client/lib/approval-kind";
import { type ApprovalChangeKind, approvalChange } from "@agenteschat/client/lib/approval-review";
import {
  approvalLetter,
  approvalValues,
  approveAlwaysLabel,
  approveAlwaysMenuHint,
  approveAlwaysOffWhy,
  approveAlwaysSeveralHint,
} from "@agenteschat/client/lib/approval-words";
import type { TFunction } from "i18next";
import { genderOf } from "../shared/logic";

/**
 * A request an agent makes before a sensitive action: how risky it is (high
 * risk takes a hold, never a tap), the facts the sheet lists, and the order
 * of what waits on you.
 */

// The verb, the risk and the chips are the web's own rules (`@agenteschat/client/lib/approval-kind`).
export {
  type ApprovalAction,
  type ApprovalTrait,
  approvalAction,
  approvalRisk,
  approvalTraits,
  approveAlwaysOffered,
} from "@agenteschat/client/lib/approval-kind";
export { approveAlwaysHint, approveAlwaysLabel, approveAlwaysOffWhy } from "@agenteschat/client/lib/approval-words";

/** "Aprovar sempre" in a request's ⋯: its words, what it covers or why it's off, and whether it may be picked. */
export interface AlwaysEntry {
  label: string;
  sub: string;
  offered: boolean;
}

/**
 * "Aprovar sempre" in a request's ⋯ for this person (ADR 0273, addendum of 2026-12-16): offered, with what it covers
 * under its name, waiting requests too; else faint with why it is off for them, never hidden from who decides it.
 * Nothing for who doesn't decide it, or once it's decided.
 */
export function approveAlwaysEntry(t: TFunction, a: Approval, name: string): AlwaysEntry | null {
  if (a.status !== "pending" || !a.canDecide) return null;
  const offered = approveAlwaysOffered(a);
  const why = offered ? null : approveAlwaysOffWhy(t, a, name);
  if (!offered && !why) return null;
  return { label: approveAlwaysLabel(t, a), sub: why ?? approveAlwaysMenuHint(t, a, name), offered };
}

/**
 * "Aprovar sempre" in the ⋯ of a card of several, as the web's foot (ADR 0273, addendum of 2026-12-16): "Aprovar
 * sempre: <request>" (`title`, as the card's rows say it) for each kind offered there, with how many of the card's it
 * approves now (`also`, the others of its kind); none offered, the faint one with why.
 */
export function approveAlwaysGroupEntries(
  t: TFunction,
  items: readonly Approval[],
  name: string,
  title: (a: Approval) => string,
  now = Date.now(),
): (AlwaysEntry & { approval: Approval; also: string[] })[] {
  const { kinds, faint } = approveAlwaysKinds(items, now);
  const entries = kinds.map(({ approval, also }) => ({
    approval,
    also,
    label: t("approval.valueLine", { label: approveAlwaysLabel(t, approval), value: title(approval) }),
    sub: approveAlwaysSeveralHint(t, approval, also.length, name),
    offered: true,
  }));
  const why = faint ? approveAlwaysOffWhy(t, faint, name) : null;
  if (!faint || !why) return entries;
  return [...entries, { approval: faint, also: [], label: approveAlwaysLabel(t, faint), sub: why, offered: false }];
}

/**
 * The toast after "Aprovar sempre": the agent won't ask for this again, and where to undo it (its profile). With
 * `routine` ("Sempre nesta rotina"): that routine won't, and the place is its settings.
 */
export function approveAlwaysToast(t: TFunction, name: string, routine?: string | null) {
  if (routine) {
    return { title: t("approval.always.doneRoutine", { routine }), subtitle: t("approval.always.undoRoutine") };
  }
  return { title: t("approval.always.done", { name }), subtitle: t(`mobile.approval.alwaysUndo${genderOf(name)}`) };
}

/** Waiting on you: pending ones you may decide, in the order the agents asked (the web's `approvalCards` order). */
export function waitingApprovals(list: Approval[], now = Date.now()): Approval[] {
  return approvalCards(
    list.filter((a) => a.status === "pending" && a.canDecide && new Date(a.expiresAt).getTime() > now),
  ).flat();
}

/**
 * The details table of a request: where it goes
 * (`via`: the connector and its account) first, then the exact values it runs with, in words and one level
 * into objects (the web's `approvalValues`: one sent empty has an empty value, which its row says). Only what
 * the request carries; nothing is made up. `label: null` is the "Por onde" row (its label is translated).
 * `long`: every value whole (the request's sheet); else values over 60 characters stay out (cards).
 */
export function approvalTable(
  a: Pick<Approval, "tool" | "title" | "scope" | "detail" | "params" | "connector" | "connectorAccount" | "email">,
  max = 3,
  connectorName: (id: string) => string = (id) => id,
  long = false,
  /** What a post's files are called (`ValueOptions.files`). */
  files?: string,
): { label: string | null; value: string }[] {
  const via = a.connector ? [connectorName(a.connector), a.connectorAccount].filter(Boolean).join(" · ") : "";
  const rows: { label: string | null; value: string }[] = via ? [{ label: null, value: via }] : [];
  for (const [label, value] of approvalValues(a, { max, long, files })) rows.push({ label, value });
  return rows.slice(0, max);
}

/**
 * The text a request will write, for its screens (ADR 0273): what `approvalChange` finds (a description, a comment, a
 * message), else a message a connector sends (`approvalLetter`), its subject in bold over its text. Null when it
 * writes none, and for an email, which shows as the email.
 */
export function approvalWrites(
  a: Pick<Approval, "tool" | "params" | "email" | "connector">,
): { kind: ApprovalChangeKind; text: string } | null {
  const change = approvalChange(a);
  if (change) return { kind: change.kind, text: change.text };
  const letter = approvalLetter(a);
  if (!letter?.body) return null;
  return { kind: "message", text: letter.subject ? `**${letter.subject}**\n\n${letter.body}` : letter.body };
}
