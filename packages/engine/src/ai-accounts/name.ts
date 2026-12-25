import { type AccountKind, isAccountKind } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import { planOf, withPlan } from "@agenteschat/providers/plans";
import { BRAIN_PLAN_NAMES } from "../brains/types";

const { machineAccounts } = schema;

const labelBase = (kind: AccountKind, provider?: string | null) => planOf(provider)?.label ?? BRAIN_PLAN_NAMES[kind];

/**
 * What a new account is called until its owner names it: the maker ("Claude",
 * "ChatGPT") or a coding plan's name ("GLM Coding"), numbered among the names
 * its owner already has ("Claude 2"). Never the plan, which the apps show beside
 * the name and which changes (an upgrade, a plan renamed), and never the email
 * (others see the name).
 */
export function defaultAccountLabel(kind: AccountKind, taken: readonly string[] = [], provider?: string | null) {
  const base = labelBase(kind, provider);
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base} ${n}`)) return `${base} ${n}`;
}

/** Words older automatic names carried: the plan, before ADR 0059's 2026-10-30 amendment ("Claude Max 2"), or "Code". */
const OLD_LABEL_WORDS = /^(code|pro\+?|max|ultra|team|teams|enterprise|plus|business|free)$/i;

/**
 * Whether a name is still one `defaultAccountLabel` gives ("Claude", "Claude 2", an older "Claude Max 2"), so the apps
 * show the account by its email (or as unnamed, where its sign-in says no email), never as "Claude 2". Any other name
 * is its owner's.
 */
export function isDefaultAccountLabel(kind: AccountKind, label: string, provider?: string | null): boolean {
  const base = labelBase(kind, provider);
  if (!label.startsWith(base)) return false;
  const rest = label.slice(base.length).trim().split(/\s+/).filter(Boolean);
  if (rest.length > 0 && /^\d+$/.test(rest[rest.length - 1] ?? "")) rest.pop();
  return rest.length === 0 || (rest.length === 1 && OLD_LABEL_WORDS.test(rest[0] ?? "") && label[base.length] === " ");
}

/** Whether its name is its owner's: typed by a person (`named`), or one no automatic name reads like. */
export const isNamedAccount = (a: { kind: string; label: string; provider: string | null; named: boolean }): boolean =>
  a.named || !isDefaultAccountLabel(isAccountKind(a.kind) ? a.kind : "claude_code", a.label, a.provider);

/** What `accountDisplayName` reads of an account's row: spread into a select. */
export const accountNameColumns = {
  kind: machineAccounts.kind,
  label: machineAccounts.label,
  named: machineAccounts.named,
  provider: machineAccounts.provider,
  plan: machineAccounts.plan,
  email: machineAccounts.email,
  ownerId: machineAccounts.createdBy,
};

export interface AccountNameRow {
  kind: string;
  label: string;
  named: boolean;
  provider: string | null;
  plan: string | null;
  email: string | null;
  ownerId: string | null;
}

/**
 * An AI account as the server names it to people (inbox rows, pushes, emails, run errors, a run's details), as the
 * apps title it (`accountTitle` in the client): the name its owner gave it, else its email for its owner (`viewerId`),
 * else its maker ("Claude"); then its plan ("ana@example.com · Team"). Never the automatic "Claude 2", which tells
 * nobody which account it is, and never its email in text anyone else may read (`viewerId` null).
 */
export function accountDisplayName(a: AccountNameRow, viewerId: string | null = null): string {
  const kind = isAccountKind(a.kind) ? a.kind : "claude_code";
  const name = isNamedAccount(a)
    ? a.label
    : (viewerId !== null && a.ownerId === viewerId && a.email) || labelBase(kind, a.provider);
  return withPlan(name, a.plan);
}

/**
 * The account a usage row spent, for everyone in a conversation: its display name, or its maker's when the account is
 * gone, was the computer's own sign-in (`kind`, the row's provider) or its owner typed an email as its name.
 */
export function publicAccountName(a: AccountNameRow | null, kind: string): string {
  const row = a ?? { kind, label: "", named: false, provider: null, plan: null, email: null, ownerId: null };
  const known = isAccountKind(row.kind) ? row.kind : "claude_code";
  const label = !row.label || row.label.includes("@") ? labelBase(known, row.provider) : row.label;
  return accountDisplayName({ ...row, label });
}
