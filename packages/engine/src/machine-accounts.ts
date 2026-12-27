import {
  ACCOUNT_KINDS,
  ACCOUNT_LOGIN_TTL_MS,
  ACCOUNTS_PROTOCOL,
  type AccountKind,
  type AccountLoginFailure,
  type AccountLoginState,
  ANTIGRAVITY_MAC_PROTOCOL,
  ANTIGRAVITY_PROTOCOL,
  ANTIGRAVITY_WINDOWS_PROTOCOL,
  type AuthMethod,
  accountCodeAad,
  CLAUDE_AUTH_PROTOCOL,
  CLAUDE_RELOGIN_TOKEN_PROTOCOL,
  CLI_COPIES_PROTOCOL,
  type ClaudeLoginMethod,
  CURSOR_KEY_PROVIDER,
  CURSOR_PROTOCOL,
  claudeLoginMethodsOf,
  DEVIN_PROTOCOL,
  GROK_PROTOCOL,
  GROK_WINDOWS_PROTOCOL,
  isAccountId,
  isAccountKind,
  isAccountLoginFailure,
  isClaudeLoginMethod,
  isLoginEmail,
  MAX_MACHINE_ACCOUNTS,
  type MachineReplies,
  OPENCODE_KEY_PROVIDER,
  OPENCODE_PROTOCOL,
  OWN_USAGE_ID,
  type OwnPlanUsage,
  PLAN_KEYS_PROTOCOL,
  PLAN_RECHECK_MS,
  PLAN_RECHECK_PROTOCOL,
  PLAN_USAGE_PROTOCOL,
  type PlanUsage,
  type ProviderFailureCause,
  type PubSub,
  parseAccounts,
  parseSecretBox,
  providerAppealUrl,
  type RunnerAccountInfo,
  SHARED_ACCOUNTS_PROTOCOL,
  SHARED_CODEX_PROTOCOL,
  SHARED_GEMINI_PROTOCOL,
  SHARED_GROK_PROTOCOL,
  SHARED_OPENCODE_PROTOCOL,
  sharedLoginRefused,
  sharedLoginStarting,
  signInRefusal,
  TOKEN_RECHECK_MS,
  USAGE_PROBE_KINDS,
} from "@agenteschat/adapters";
import {
  and,
  count,
  type Database,
  type Executor,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  schema,
  sql,
} from "@agenteschat/db";
import {
  ACCOUNT_ONLY_BRAINS,
  GEMINI_ENTERPRISE_PROVIDER,
  isPlanId,
  loginPerAgent,
  NEXT_ACCOUNT_KINDS,
  type PlanId,
  planOf,
  SHARED_SIGN_INS,
  sharedSignIn,
} from "@agenteschat/providers/plans";
import {
  PLAN_PAUSE,
  PLAN_STALE_MS,
  planCheckedAt,
  planFull,
  planOwn,
  planState,
  resetSinceRead,
  windowReadAt,
  windowStale,
} from "@agenteschat/ui/plan-state";

export * from "./ai-accounts/name";

import { accountDisplayName, defaultAccountLabel, isNamedAccount } from "./ai-accounts/name";
import { accountPersonOf, accountServesSql, loginPermissions, managesAccount } from "./ai-accounts/serves";
import { type AudienceFields, audienceOf } from "./audience";
import { recordAudit } from "./audit";
import { liveModelLimits } from "./brains/select";
import { BRAIN_NAMES, brainRunsOn, planName } from "./brains/types";
import { caches } from "./cache";
import { claudeAuthMethodFor, claudeAuthPolicy } from "./claude-auth-policy";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { type MachineCaller, MachineRequestError, requireAwakeForPerson } from "./machine-hub";
import { getMachine, MACHINE_CONTROL_TOPIC, type MachineRow, publishMachineUpdated } from "./machines";
import { resolveNotifications } from "./notifications";
import { recordAccountFailure } from "./operator-events";
import { can, requirePermission } from "./organizations";
import { enqueue } from "./outbox";
import { mayBeNear, noticePlanNearLimit, ownPlanKey, toldReset } from "./plan-near-limit";
import { firstIn, productEvent } from "./product-events";
import { resumeRunsWaitingForMachine } from "./run-resume";
import { runState } from "./run-state";
import { runnerUpdateWay } from "./runner-update";
import { queueTeamWatch } from "./team-watch";
import { scrubSignIns } from "./tool-detail";
import { agentsWaitingOn, tryUnknownCredits, usageWaitKey, wakeAgentsBrainWaits, wakeOnRoom } from "./usage-pause";

const { machineAccounts, agents, machines, rightHandBrains, users } = schema;

/*
 * Accounts of the computer brains on a connected computer (ADR 0041, ADR
 * 0059): a folder on the machine where Claude Code or Codex keeps its own
 * sign-in. We keep metadata only (email, plan, signed in or not); the sign-in
 * itself goes through the provider's CLI on the computer, and a Claude code
 * typed in the browser reaches the runner sealed to the machine's key.
 *
 * An account belongs to the person who started its sign-in: its row is
 * written when the sign-in starts (`signing_in`), never inferred later from
 * who asked first. One the desktop app signed in is the computer's pairer's.
 * Only the owner sees its email, renames it, picks it for an agent or signs
 * in to it again; the owner or the computer's pairer removes it (an admin
 * too, when the computer or the account has no person). The pairer adds
 * accounts to a computer; on one nobody paired (the Cloud's, a server's own),
 * any member does. Removing leaves a tombstone (`removing`) until the runner
 * has signed the account out and deleted its folder, now or when it is back.
 *
 * Usage (protocol 19): what the runner says about each plan's limits, during
 * turns, as a sign-in ends or when someone looks (`refreshAiAccounts`), is
 * stored with the row (the computer's own sign-ins' in
 * `machines.executors.ownUsage`); pages hear of it only when they would show
 * something else (`usageMoved`).
 *
 * Key accounts (protocol 20): a coding plan on Claude Code (`provider`, a plan
 * of `@agenteschat/providers/plans`). The key goes sealed from the browser to
 * the computer and stays there; we keep its last 4 as the runner says them.
 *
 * One sign-in for all agents (protocol 29, ADR 0059 §2): a login the runner
 * says is `shared` thinks for every agent its owner gives it there. Any other
 * login thinks for one agent, and an account whose plan allows it
 * (`LOGIN_PER_AGENT`) may have one login per agent, the same account signed
 * in again. Logins of one account share one name, told apart by the account's
 * email or key's last 4 (`sameAccountWhere`), and a rename renames them all.
 */

export type MachineAccountRow = typeof machineAccounts.$inferSelect;
export type MachineAccountStatus = "active" | "signed_out";

/** Rows that are accounts: not a sign-in still in progress, not a tombstone. */
export const LISTED_ACCOUNT_STATUSES = ["active", "signed_out"];

export interface MachineAccountView {
  id: string;
  kind: AccountKind;
  label: string;
  /** Its owner gave it its name (`isNamedAccount`): else the apps show it by its email. */
  named: boolean;
  /** Its owner's eyes only. */
  email: string | null;
  plan: string | null;
  status: MachineAccountStatus;
  /** False: the computer's last look at its status said nothing for sure (protocol 50); `status` is the last known. */
  statusKnown: boolean;
  /**
   * Signed out by a refusal the computer saw: when, the HTTP status, and (its owner's eyes only) the CLI's words. Null
   * while signed in, or where the computer didn't say.
   */
  signedOut: AccountSignOutView | null;
  /**
   * Its provider put it on hold or restricted it (a turn's refusal said so): since when, and the provider's appeal
   * link when its CLI printed one. No turn goes to it while held. Null: not held.
   */
  hold: AccountHoldView | null;
  /** Whose it is; null: nobody's (its person was deleted, or the desktop app signed it in where nobody paired). */
  ownerId: string | null;
  ownerName: string | null;
  /** The viewer owns it. */
  mine: boolean;
  /** Names of the agents that think with it. */
  usedBy: string[];
  /** Their ids, in the same order. */
  usedByIds: string[];
  /** The plan's usage limits as last reported (protocol 19); null: not known yet. */
  usage: PlanUsage | null;
  /** A key account's coding plan (`zai`, `kimi`…); null: the CLI's own sign-in. */
  provider: string | null;
  /** The last 4 of a key account's key, for its owner's eyes only. */
  keyHint: string | null;
  /** It thinks for every agent its owner gives it on that computer (protocol 29); else for one. */
  shared: boolean;
  /** Claude's organization it is signed in to (opaque, protocol 50), for its owner's eyes only; null: not known. */
  providerOrgId: string | null;
  /** Who it thinks for (ADR 0059 §3), as older apps read it: `everyone` while "Usar em agentes" is everyone, else `owner`. */
  serves: PlanServes;
  /** A ChatGPT plan's agents go on into its credits once its windows are full (`setAccountCredits`), off by default. */
  creditsOn: boolean;
  /** In an agent's "Quem pensa": it may think for that agent (`accountServesSql` for the agent's owner). */
  usable?: boolean;
  /** Its place in the order of use of its computer's accounts of its kind (ADR 0041 §6); null: after the placed ones, oldest first. */
  useOrder: number | null;
  /**
   * The id of the oldest login of the same account on its computer (`sameAccountWhere`), itself where it is the
   * oldest or nothing tells it apart: the same for every login of one account, so anyone can group them, the email
   * and key staying its owner's.
   */
  sameAs: string;
  /**
   * A run at another account's limit may go on with it (`nextAccountPlan`): Claude Code's or Codex's own sign-in (never
   * a key), shared between agents and signed in. Only these have a place in the order of use.
   */
  movable: boolean;
}

/** Who a plan thinks for (`machine_accounts.serves`, ADR 0059 §3). */
export type PlanServes = "everyone" | "owner";
export const isPlanServes = (v: unknown): v is PlanServes => v === "everyone" || v === "owner";
export const servesOf = (v: string | null | undefined): PlanServes => (v === "owner" ? "owner" : "everyone");

/** A reading as `mine` (the account's owner) or anyone else sees it: how many credits are left is the owner's alone. */
export function usageFor<U extends PlanUsage | null | undefined>(usage: U, mine: boolean): U {
  if (mine || usage?.credits?.balance === undefined) return usage;
  const { balance: _, ...credits } = usage.credits;
  return { ...usage, credits };
}

/**
 * A ChatGPT plan's reading as its sign-in's switch has it (`credits_on`, off by default): only stamped `creditsOn` do
 * its agents go on into its credits (`paidUsage`), which OpenAI's Automatic Reload may charge to its owner's card.
 * The stamp is the server's, so every reader of the stored reading agrees without the switch's column.
 */
export function withCreditsSwitch<U extends PlanUsage | null | undefined>(usage: U, kind: string, on: boolean): U {
  if (!usage || kind !== "codex") return usage;
  const { creditsOn: _, ...rest } = usage;
  return (on ? { ...rest, creditsOn: true } : rest) as U;
}

/** How much a plan has left in its tightest window (100: unknown or unused), below 0 while it is at its limit. */
export function planRoom(usage: PlanUsage | null | undefined, now = Date.now()): number {
  if (!usage) return 100;
  const s = planState(usage, now, false);
  return s.state === "limited" ? -1 : 100 - s.used;
}

/** An account on a computer, by what the runner needs to remove it. */
export interface MachineAccountRef {
  kind: AccountKind;
  id: string;
}

export const MACHINE_ACCOUNT_LIMITS = { labelChars: 40 };
/** A sign-in started from the app stays one this long without the runner listing it (its TTL, plus a reply on its way). */
const SIGNING_IN_KEEP_MS = ACCOUNT_LOGIN_TTL_MS + 60_000;
/**
 * An account the computer's list leaves out stays, with its agents, this long (`missingSince`): a runner that is still
 * starting, or a computer paired again, says it again in its next list (`accounts.changed`). Released and gone after.
 */
export const ACCOUNT_MISSING_GRACE_MS = 15 * 60_000;

export interface MachineAccountDeps {
  db: Database;
  pubsub?: PubSub;
}

export interface MachineAccountHubDeps extends MachineAccountDeps {
  hub: Pick<MachineCaller, "call" | "status" | "wake">;
  /** A sign-in that failed on the computer is logged here (an error line is reported, ADR 0104). */
  log?: {
    error(message: string, data?: Record<string, unknown>): void;
    warn(message: string, data?: Record<string, unknown>): void;
  };
}

/** What the apps are told when a computer refuses to start a sign-in, by why (`signInRefusal`). */
const SIGN_IN_REFUSED: Readonly<Record<NonNullable<ReturnType<typeof signInRefusal>>, string>> = {
  missing: "account.cli_missing",
  no_link: "account.cli_no_link",
  offline: "account.cli_offline",
  hash_mismatch: "account.cli_hash_mismatch",
  no_build: "account.cli_no_build",
  disk_full: "account.cli_disk_full",
  failed: "account.cli_not_fetched",
};

const kindOf = (row: Pick<MachineAccountRow, "kind">): AccountKind =>
  isAccountKind(row.kind) ? row.kind : "claude_code";

/** The names of an owner's accounts in the organization (`exceptId`'s aside). */
async function takenLabels(db: Executor, orgId: string, ownerId: string | null, exceptId: string) {
  const rows = await db
    .select({ label: machineAccounts.label })
    .from(machineAccounts)
    .where(
      and(
        eq(machineAccounts.orgId, orgId),
        ownerId ? eq(machineAccounts.createdBy, ownerId) : isNull(machineAccounts.createdBy),
        inArray(machineAccounts.status, LISTED_ACCOUNT_STATUSES),
        ne(machineAccounts.id, exceptId),
      ),
    );
  return rows.map((r) => r.label);
}

const statusOf = (v: string): MachineAccountStatus => (v === "active" ? "active" : "signed_out");

/** `MachineAccountView.signedOut`. */
export interface AccountSignOutView {
  at: string;
  httpStatus: number | null;
  said: string | null;
}

/** `MachineAccountView.hold`. */
export interface AccountHoldView {
  at: string;
  appealUrl: string | null;
}

const holdView = (row: MachineAccountRow): AccountHoldView | null =>
  row.providerHold ? { at: row.providerHold.at, appealUrl: row.providerHold.appealUrl ?? null } : null;

const signOutView = (row: MachineAccountRow, mine: boolean): AccountSignOutView | null =>
  row.status === "signed_out" && row.signedOut
    ? {
        at: row.signedOut.at,
        httpStatus: row.signedOut.httpStatus ?? null,
        said: mine ? (row.signedOut.said ?? null) : null,
      }
    : null;

function accountView(
  row: MachineAccountRow,
  using: { id: string; name: string }[],
  viewerId: string | null,
  ownerName: string | null,
  sameAs = row.id,
): MachineAccountView {
  const mine = viewerId !== null && row.createdBy === viewerId;
  return {
    id: row.id,
    kind: kindOf(row),
    label: row.label,
    named: isNamedAccount(row),
    email: mine ? row.email : null,
    plan: row.plan,
    status: statusOf(row.status),
    statusKnown: !row.statusUnknown,
    signedOut: signOutView(row, mine),
    hold: holdView(row),
    ownerId: row.createdBy,
    ownerName,
    mine,
    usedBy: using.map((a) => a.name),
    usedByIds: using.map((a) => a.id),
    usage: usageFor(row.usage ?? null, mine),
    provider: row.provider,
    keyHint: mine ? row.keyHint : null,
    shared: row.shared,
    providerOrgId: mine ? row.providerOrgId : null,
    serves: servesOf(row.serves),
    creditsOn: row.creditsOn,
    useOrder: row.useOrder,
    sameAs,
    movable: runMayMoveTo(row),
  };
}

/** `MachineAccountView.movable`, as `chainWhere` in `spill.ts` reads it, short of whom the account serves. */
const runMayMoveTo = (
  row: Pick<MachineAccountRow, "kind" | "provider" | "authMethod" | "shared" | "status" | "providerHold">,
) =>
  NEXT_ACCOUNT_KINDS.includes(row.kind) &&
  row.provider === null &&
  row.authMethod !== "api_key" &&
  row.shared &&
  row.status === "active" &&
  !row.providerHold;

/** The accounts of an order of use that have a place in it (`MachineAccountView.movable`). */
const movableRow = and(
  eq(machineAccounts.shared, true),
  eq(machineAccounts.status, "active"),
  isNull(machineAccounts.providerHold),
);

/**
 * People would see a difference: a window moved a point or more, its reset moved, it was read again or carried over
 * (`PlanWindow.at`), one came or went, the limit, or its credits.
 */
export function usageMoved(prev: PlanUsage | null | undefined, next: PlanUsage | null | undefined): boolean {
  if (!prev || !next) return Boolean(prev) !== Boolean(next);
  if (Boolean(prev.limited) !== Boolean(next.limited) || prev.windows.length !== next.windows.length) return true;
  const [was, is] = [prev.credits, next.credits];
  if (
    was?.left !== is?.left ||
    was?.ended !== is?.ended ||
    Math.round(was?.balance ?? -1) !== Math.round(is?.balance ?? -1)
  )
    return true;
  return next.windows.some((w) => {
    const p = prev.windows.find((x) => x.kind === w.kind && x.label === w.label);
    // A window read again after its number went out of date shows a number again, not how old it is.
    return !p || Math.abs(p.usedPercent - w.usedPercent) >= 1 || p.resetsAt !== w.resetsAt || p.at !== w.at;
  });
}

/**
 * The accounts on a machine, both kinds, oldest first, with whose each is and
 * the agents that use it; emails only of the viewer's own. No permission check.
 */
export async function listMachineAccounts(
  deps: Pick<MachineAccountDeps, "db">,
  orgId: string,
  machineId: string,
  viewerId: string | null,
): Promise<MachineAccountView[]> {
  const rows = await deps.db
    .select({ account: machineAccounts, ownerName: users.name })
    .from(machineAccounts)
    .leftJoin(users, eq(users.id, machineAccounts.createdBy))
    .where(
      and(
        eq(machineAccounts.orgId, orgId),
        eq(machineAccounts.machineId, machineId),
        inArray(machineAccounts.status, LISTED_ACCOUNT_STATUSES),
      ),
    )
    .orderBy(machineAccounts.createdAt, machineAccounts.id);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.account.id);
  const [using, people] = await Promise.all([
    deps.db
      .select({ id: agents.id, name: agents.name, accountId: agents.brainAccountId })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), inArray(agents.brainAccountId, ids), isNull(agents.archivedAt)))
      .orderBy(agents.name),
    // People's own AI for the team's right hand (ADR 0137 §11): their plan is its too, shown like any agent's.
    deps.db
      .select({ id: agents.id, name: agents.name, accountId: rightHandBrains.brainAccountId })
      .from(rightHandBrains)
      .innerJoin(agents, and(eq(agents.orgId, rightHandBrains.orgId), isNotNull(agents.builtin)))
      .where(and(eq(rightHandBrains.orgId, orgId), inArray(rightHandBrains.brainAccountId, ids))),
  ]);
  return rows.map(({ account, ownerName }) => {
    const on = [...using, ...people].filter((a) => a.accountId === account.id);
    // Oldest first, as `sameLogins` orders them.
    const first = rows.find((r) => sameAccountRow(r.account, account))?.account.id;
    return accountView(
      account,
      on.filter((a, i) => on.findIndex((b) => b.id === a.id) === i),
      viewerId,
      ownerName,
      first,
    );
  });
}

/** One computer's accounts in their order of use, whatever their kind (ADR 0041 §6). `kind`: the first one's. */
export interface AccountOrderGroup {
  machineId: string;
  computer: string;
  kind: AccountKind;
  /** First to last: by `useOrder`, the unplaced after, oldest first. `canMove`: the viewer owns it or is an admin. */
  accounts: (MachineAccountView & { canMove: boolean })[];
}

/** Accounts a run may go on with at its plan's limit (`nextAccountPlan`): the CLI's own sign-in, never a key. */
const inOrder = (orgId: string) =>
  and(
    eq(machineAccounts.orgId, orgId),
    inArray(machineAccounts.kind, [...NEXT_ACCOUNT_KINDS]),
    inArray(machineAccounts.status, LISTED_ACCOUNT_STATUSES),
    isNull(machineAccounts.provider),
    sql`${machineAccounts.authMethod} is distinct from 'api_key'`,
  );

const orderOfUse = [
  sql`${machineAccounts.useOrder} asc nulls last`,
  machineAccounts.createdAt,
  machineAccounts.id,
] as const;

/**
 * `GET …/ai-accounts/order` (any member): every computer's Claude, ChatGPT and Gemini accounts in the workspace's order
 * of use, one order per computer. Owner-only ones are listed too: they keep their place for their owner's agents. Those
 * a run never moves to (a login for one agent, one signed out) come last, with no place. A computer with Gemini accounts
 * alone has no order: a run never goes from one to another.
 */
export async function listAccountOrder(
  deps: Pick<MachineAccountDeps, "db">,
  userId: string,
  orgId: string,
): Promise<AccountOrderGroup[]> {
  const membership = await requirePermission(deps.db, userId, orgId, "read");
  const admin = can(membership, "configure");
  const rows = await deps.db
    .select({ id: machineAccounts.id, machineId: machineAccounts.machineId, computer: machines.name })
    .from(machineAccounts)
    .innerJoin(machines, and(eq(machines.id, machineAccounts.machineId), isNull(machines.deletedAt)))
    .where(inOrder(orgId))
    .orderBy(machines.createdAt, machines.id, sql`${movableRow} desc`, ...orderOfUse);
  const views = new Map<string, MachineAccountView>();
  for (const machineId of new Set(rows.map((r) => r.machineId))) {
    for (const v of await listMachineAccounts(deps, orgId, machineId, userId)) views.set(v.id, v);
  }
  const groups: AccountOrderGroup[] = [];
  for (const r of rows) {
    const view = views.get(r.id);
    if (!view) continue;
    let group = groups.find((g) => g.machineId === r.machineId);
    if (!group) {
      group = { machineId: r.machineId, computer: r.computer, kind: view.kind, accounts: [] };
      groups.push(group);
    }
    group.accounts.push({ ...view, canMove: view.mine || admin });
  }
  return groups.filter((g) => g.accounts.some((a) => a.kind !== "antigravity"));
}

/**
 * `PUT …/ai-accounts/{id}/order`: the account takes place `index` (0 first) among its computer's accounts
 * that have a place (`movableRow`), the others keeping theirs in order. An account signed in once per agent is one
 * place: its logins with a place (`sameAccountWhere`) move together, and `index` counts accounts, not logins. Its owner
 * or an admin (`account.order_forbidden`). Audited as `account.order`.
 */
export async function moveAccountInOrder(
  deps: MachineAccountDeps,
  userId: string,
  orgId: string,
  accountId: string,
  index: unknown,
): Promise<AccountOrderGroup> {
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
    throw new ValidationError("The place is a whole number from 0", "account.invalid_order");
  }
  const membership = await requirePermission(deps.db, userId, orgId, "read");
  const [row] = await deps.db
    .select()
    .from(machineAccounts)
    .where(and(inOrder(orgId), movableRow, eq(machineAccounts.id, accountId)));
  if (!row) throw new NotFoundError("Account not found", "account.not_found");
  if (row.createdBy !== userId && !can(membership, "configure")) {
    throw new ForbiddenError(
      "Only the person who connected this account or an admin can change its place in the order",
      "account.order_forbidden",
    );
  }
  await deps.db.transaction(async (tx) => {
    const group = await tx
      .select()
      .from(machineAccounts)
      .where(and(inOrder(orgId), movableRow, eq(machineAccounts.machineId, row.machineId)))
      .orderBy(...orderOfUse)
      .for("update");
    const accounts: MachineAccountRow[][] = [];
    for (const g of group) {
      const account = accounts.find((a) => a[0] && sameAccountRow(g, a[0]));
      if (account) account.push(g);
      else accounts.push([g]);
    }
    const others = accounts.filter((a) => !a.some((g) => g.id === row.id));
    others.splice(Math.min(index, others.length), 0, accounts.find((a) => a.some((g) => g.id === row.id)) ?? [row]);
    const ids = others.flat().map((g) => g.id);
    for (const [place, id] of ids.entries()) {
      if (group.find((g) => g.id === id)?.useOrder === place) continue;
      await tx.update(machineAccounts).set({ useOrder: place }).where(eq(machineAccounts.id, id));
    }
  });
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: userId },
    action: "account.order",
    target: { type: "machine_account", id: row.id },
    details: { machineId: row.machineId, kind: row.kind, index },
  });
  await publishAccountsChanged(deps.pubsub, orgId, row.machineId);
  const groups = await listAccountOrder(deps, userId, orgId);
  const found = groups.find((g) => g.machineId === row.machineId);
  if (!found) throw new NotFoundError("Account not found", "account.not_found");
  return found;
}

async function accountViewOf(db: Database, orgId: string, row: MachineAccountRow, viewerId: string) {
  const views = await listMachineAccounts({ db }, orgId, row.machineId, viewerId);
  return views.find((v) => v.id === row.id) ?? accountView(row, [], viewerId, null);
}

/**
 * Agents that used these accounts lose them: to another account of the same kind that the account's owner has on that
 * computer, signed in and made for all agents (`shared`), first in the order of use, where it serves the agent's owner;
 * else back to the computer's own sign-in when that is their owner's and can think for them, else to the API (a plan
 * thinks only for its owner's agents, ADR 0059 §3). A plan taken back from some agents (`only`) never moves them to
 * another of its owner's. Their cache goes with `forgetAgents`.
 */
export async function releaseAgents(
  db: Executor,
  orgId: string,
  accountIds: string[],
  now = new Date(),
  /** Only these agents (a plan taken back from them); omitted = every agent on the accounts. */
  only?: readonly string[],
  /**
   * `next`: `only` go first to another account of their account's owner, as when the account is removed (an account's
   * "Agentes" taking agents off it); a plan taken back never does.
   */
  options: { next?: boolean } = {},
) {
  if (accountIds.length === 0 || only?.length === 0) return [];
  // People's own AI for the right hand (ADR 0137 §11) goes too: their DM is back on the workspace's, not on a sign-in
  // that waits for its runner to remove it.
  if (!only) {
    await db
      .delete(rightHandBrains)
      .where(and(eq(rightHandBrains.orgId, orgId), inArray(rightHandBrains.brainAccountId, accountIds)));
  }
  const moved = only && !options.next ? [] : await moveToNextAccount(db, orgId, accountIds, now, only);
  // Gemini, Grok and Devin never think with the computer's own sign-in (`accountOnlyBrain`): without an account, the API.
  const ownSignIn = sql`(exists (select 1 from ${machines} m where m.id = "agents"."machine_id"
    and m.paired_by_user_id = "agents"."owner_user_id")
    and "agents"."brain" not in (${sql.join(
      ACCOUNT_ONLY_BRAINS.map((k) => sql`${k}`),
      sql`, `,
    )}))`;
  const lent = sql`"agents"."brain_account_lent_by" is not null`;
  const on = and(
    eq(agents.orgId, orgId),
    inArray(agents.brainAccountId, accountIds),
    only ? inArray(agents.id, [...only]) : undefined,
  );
  const narrowed = await db
    .select({
      id: agents.id,
      ownerUserId: agents.ownerUserId,
      ownerRoleId: agents.ownerRoleId,
      brain: agents.brain,
      audienceMode: agents.audienceMode,
      audienceUserIds: agents.audienceUserIds,
      audienceRoleIds: agents.audienceRoleIds,
      consultable: agents.consultable,
    })
    .from(agents)
    .where(and(on, sql`${lent} and ${ownSignIn}`, ne(agents.audienceMode, "owner")));
  const rows = await db
    .update(agents)
    .set({
      brainAccountId: null,
      brainAccountLentBy: null,
      brain: sql`case when ${ownSignIn} then "agents"."brain" else 'model' end`,
      // Someone else's plan leaves with its switch: its owner's own sign-in doesn't answer others.
      audienceMode: sql`case when ${lent} and ${ownSignIn} then 'owner' else "agents"."audience_mode" end`,
      updatedAt: now,
    })
    .where(on)
    .returning({ id: agents.id });
  await audienceNarrowed(db, orgId, narrowed, now);
  return [...moved, ...rows.map((r) => r.id)];
}

/** The outbox job telling an agent's owner that only they talk to it now (`notifyAudienceNarrowed`). */
export const AUDIENCE_NARROWED_JOB = "agent.audience_narrowed";

/**
 * Agents `releaseAgents` narrowed to their owner, off someone else's plan: each change is audited as a save of it
 * would be (`via: "plan_left"`) and told to the agent's owner, never silent.
 */
async function audienceNarrowed(db: Executor, orgId: string, narrowed: (AudienceFields & { id: string })[], now: Date) {
  for (const a of narrowed) {
    const from = audienceOf(a);
    await recordAudit(db, {
      orgId,
      actor: { type: "system", id: null },
      action: "agent.audience_changed",
      target: { type: "agent", id: a.id },
      details: {
        from,
        to: { ...from, mode: "owner" },
        ...(a.ownerUserId ? { planOwner: a.ownerUserId } : {}),
        via: "plan_left",
      },
    });
    await enqueue(db, {
      orgId,
      kind: AUDIENCE_NARROWED_JOB,
      payload: { agentId: a.id },
      dedupeKey: `audience-narrowed:${a.id}:${now.getTime()}`,
    });
  }
}

/** `releaseAgents`' first step: the agents that another account of their account's owner takes. */
async function moveToNextAccount(
  db: Executor,
  orgId: string,
  accountIds: string[],
  now: Date,
  only?: readonly string[],
) {
  const next = sql`(select ${machineAccounts.id} from ${machineAccounts}
    join ${machineAccounts} gone on gone.org_id = ${machineAccounts.orgId} and gone.machine_id = ${machineAccounts.machineId}
      and gone.kind = ${machineAccounts.kind} and gone.created_by = ${machineAccounts.createdBy}
      and gone.provider is not distinct from ${machineAccounts.provider}
    where gone.org_id = ${orgId} and gone.id = "agents"."brain_account_id"
      and ${machineAccounts.status} = 'active' and ${machineAccounts.shared}
      and ${notInArray(machineAccounts.id, accountIds)}
      and ${accountServesSql(sql`"agents"."owner_user_id"`)}
    order by ${sql.join([...orderOfUse], sql`, `)} limit 1)`;
  const rows = await db
    .update(agents)
    .set({ brainAccountId: next, updatedAt: now })
    .where(
      and(
        eq(agents.orgId, orgId),
        inArray(agents.brainAccountId, accountIds),
        only ? inArray(agents.id, [...only]) : undefined,
        sql`${next} is not null`,
      ),
    )
    .returning({ id: agents.id });
  return rows.map((r) => r.id);
}

export const forgetAgents = (orgId: string, ids: string[]) => {
  for (const id of ids) caches.agents.delete(`${orgId}:${id}`);
};

/** The page that shows a machine's accounts refetches them (no emails in the event). */
export const publishAccountsChanged = (pubsub: PubSub | undefined, orgId: string, machineId: string) =>
  publishMachineUpdated(pubsub, orgId, machineId, { accounts: true });

/** These accounts are being removed: their agents are released now, the rows wait for the runner. */
async function tombstone(db: Executor, orgId: string, ids: string[], now = new Date()) {
  if (ids.length === 0) return [];
  await db
    .update(machineAccounts)
    .set({ status: "removing", updatedAt: now })
    .where(and(eq(machineAccounts.orgId, orgId), inArray(machineAccounts.id, ids)));
  return releaseAgents(db, orgId, ids, now);
}

/** The runner removed it (or never had it): the tombstone goes. */
export async function forgetRemovedAccount(db: Executor, orgId: string, accountId: string) {
  await db
    .delete(machineAccounts)
    .where(
      and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId), eq(machineAccounts.status, "removing")),
    );
}

/** The tombstones on a machine: what its runner still has to sign out and delete. */
export async function accountsToRemove(db: Executor, orgId: string, machineId: string): Promise<MachineAccountRef[]> {
  const rows = await db
    .select({ id: machineAccounts.id, kind: machineAccounts.kind })
    .from(machineAccounts)
    .where(
      and(
        eq(machineAccounts.orgId, orgId),
        eq(machineAccounts.machineId, machineId),
        eq(machineAccounts.status, "removing"),
      ),
    );
  return rows.map((r) => ({ id: r.id, kind: kindOf(r) }));
}

/** Signs these out and deletes their folders on the computer now; offline, it happens at its next hello. */
async function removeOnComputer(
  deps: MachineAccountHubDeps,
  orgId: string,
  machineId: string,
  refs: MachineAccountRef[],
) {
  for (const ref of refs) {
    try {
      await deps.hub.call(machineId, { op: "account", action: "remove", kind: ref.kind, accountId: ref.id });
    } catch (error) {
      if (!(error instanceof MachineRequestError && error.code === "not_found")) continue;
    }
    await forgetRemovedAccount(deps.db, orgId, ref.id);
  }
}

type AccountKey = Pick<MachineAccountRow, "orgId" | "machineId" | "kind" | "createdBy" | "provider">;
type AccountIdentity = { email?: string | null; keyHint?: string | null; providerOrgId?: string | null };

/**
 * The logins of one account on this computer, its owner's: the same CLI, plan and email, or for a key account
 * the same key's last 4 (the key never leaves the computer). Never the label, which any rename can repeat.
 * One email may be in several of Claude's organizations: where both logins know theirs, it must be the same one.
 * Undefined while neither is known.
 */
function sameAccountWhere(row: AccountKey, same: AccountIdentity) {
  // ponytail: a key account is told apart by its last 4 only; a fingerprint from the runner if two keys ever share them.
  const match = row.provider
    ? same.keyHint
      ? eq(machineAccounts.keyHint, same.keyHint)
      : null
    : same.email
      ? and(
          sql`lower(${machineAccounts.email}) = ${same.email.toLowerCase()}`,
          same.providerOrgId
            ? or(isNull(machineAccounts.providerOrgId), eq(machineAccounts.providerOrgId, same.providerOrgId))
            : undefined,
        )
      : null;
  if (!match) return undefined;
  return and(
    eq(machineAccounts.orgId, row.orgId),
    eq(machineAccounts.machineId, row.machineId),
    eq(machineAccounts.kind, row.kind),
    row.createdBy ? eq(machineAccounts.createdBy, row.createdBy) : isNull(machineAccounts.createdBy),
    row.provider ? eq(machineAccounts.provider, row.provider) : isNull(machineAccounts.provider),
    inArray(machineAccounts.status, LISTED_ACCOUNT_STATUSES),
    match,
  );
}

/** `sameAccountWhere` between two listed rows of one computer, in memory: `row` is a login of the same account as `same`. */
function sameAccountRow(row: MachineAccountRow, same: MachineAccountRow) {
  if (row.id === same.id) return true;
  if (
    row.orgId !== same.orgId ||
    row.machineId !== same.machineId ||
    row.kind !== same.kind ||
    row.createdBy !== same.createdBy ||
    row.provider !== same.provider
  ) {
    return false;
  }
  if (row.provider) return Boolean(same.keyHint) && row.keyHint === same.keyHint;
  return (
    Boolean(same.email) &&
    row.email?.toLowerCase() === same.email?.toLowerCase() &&
    (!same.providerOrgId || !row.providerOrgId || row.providerOrgId === same.providerOrgId)
  );
}

/** Every login of this account on its computer (`sameAccountWhere`), itself included, oldest first. */
export const sameLogins = (db: Executor, row: MachineAccountRow) =>
  db
    .select()
    .from(machineAccounts)
    .where(sameAccountWhere(row, row) ?? and(eq(machineAccounts.orgId, row.orgId), eq(machineAccounts.id, row.id)))
    .orderBy(machineAccounts.createdAt, machineAccounts.id);

/**
 * What names an account in the keys of its near-limit rows, the same for all its logins, whatever their computer: its
 * CLI, plan and email, or a key's last 4, else the login itself (as `sameAccountWhere` tells accounts apart).
 */
const nearLimitName = sql<string>`concat_ws(':', ${machineAccounts.kind}, ${machineAccounts.provider}, coalesce(case when ${machineAccounts.provider} is null then lower(${machineAccounts.email}) else ${machineAccounts.keyHint} end, ${machineAccounts.id}::text))`;
/** With Claude's organization where it is known: one email may be in several, each a plan of its own. */
const nearLimitKey = sql<string>`concat_ws(':', ${nearLimitName}, ${machineAccounts.providerOrgId})`;

/**
 * An account's reading changed from `was` to what `row` holds: its owner hears when it is almost at its limit
 * (`noticePlanNearLimit`), once for all its logins, whatever their computer: they share its limits. Never inside a
 * transaction, which it would tell people of before it is committed. Best effort.
 */
const accountNearLimit = (deps: MachineAccountDeps, row: MachineAccountRow, was: MachineAccountRow["usage"]) =>
  noticePlanNearLimit(
    deps,
    {
      orgId: row.orgId,
      userId: row.createdBy,
      name: accountDisplayName({ ...row, ownerId: row.createdBy }, row.createdBy),
      provider: row.provider ?? row.kind,
      machineId: row.machineId,
      accountId: row.id,
      keys: async () => {
        const rows = await deps.db
          .select({ key: nearLimitKey, name: nearLimitName })
          .from(machineAccounts)
          .where(and(eq(machineAccounts.orgId, row.orgId), eq(machineAccounts.id, row.id)));
        // `name`: told before its organization was known.
        return rows.flatMap((r) => (row.provider ? [r.key] : [r.key, r.name, ownPlanKey(row.kind)]));
      },
    },
    was,
    row.usage,
  ).catch(() => undefined);

/**
 * `accountNearLimit` for a computer's own sign-ins: whoever connected the computer hears it, once where the same plan
 * is signed in on several of their computers, or as an account too.
 */
export async function ownNearLimit(
  deps: MachineAccountDeps,
  machine: Pick<MachineRow, "id" | "orgId" | "pairedByUserId">,
  was: OwnPlanUsage,
  next: OwnPlanUsage,
) {
  const { orgId, pairedByUserId: userId } = machine;
  if (!userId) return;
  for (const kind of ACCOUNT_KINDS)
    await noticePlanNearLimit(
      deps,
      {
        orgId,
        userId,
        name: planName(kind),
        provider: kind,
        machineId: machine.id,
        keys: async () => {
          const accounts = await deps.db
            .selectDistinct({ key: nearLimitKey, name: nearLimitName })
            .from(machineAccounts)
            .where(
              and(
                eq(machineAccounts.orgId, orgId),
                eq(machineAccounts.createdBy, userId),
                eq(machineAccounts.kind, kind),
                isNull(machineAccounts.provider),
                inArray(machineAccounts.status, LISTED_ACCOUNT_STATUSES),
              ),
            );
          return [ownPlanKey(kind), ...new Set(accounts.flatMap((a) => [a.key, a.name]))];
        },
      },
      was[kind],
      next[kind],
    ).catch(() => undefined);
}

/**
 * Closes near-limit rows with nothing left to say: the limit's reset passed with no reading since, or no login its
 * person has on a computer may still be near it (`mayBeNear`). Asked by reading, not by name: a computer's own sign-in
 * never says whose account it is, and either may go while the other stays. The number closed.
 */
export async function settlePlanNearLimits(deps: MachineAccountDeps, now = new Date()) {
  const { notifications: n } = schema;
  const rows = await deps.db
    .select({ id: n.id, orgId: n.orgId, userId: n.userId, latest: n.latest })
    .from(n)
    .where(and(isNull(n.doneAt), eq(n.kind, "plan_near_limit")));
  if (rows.length === 0) return 0;
  const orgs = [...new Set(rows.map((r) => r.orgId))];
  const people = [...new Set(rows.map((r) => r.userId))];
  const accounts = await deps.db
    .select({
      orgId: machineAccounts.orgId,
      userId: machineAccounts.createdBy,
      plan: sql<string>`coalesce(${machineAccounts.provider}, ${machineAccounts.kind})`,
      usage: machineAccounts.usage,
    })
    .from(machineAccounts)
    .innerJoin(machines, eq(machines.id, machineAccounts.machineId))
    .where(
      and(
        inArray(machineAccounts.orgId, orgs),
        inArray(machineAccounts.createdBy, people),
        inArray(machineAccounts.status, LISTED_ACCOUNT_STATUSES),
        isNull(machines.deletedAt),
      ),
    );
  const own = await deps.db
    .select({
      orgId: machines.orgId,
      userId: machines.pairedByUserId,
      usage: sql<OwnPlanUsage | null>`${machines.executors}->'ownUsage'`,
    })
    .from(machines)
    .where(and(inArray(machines.orgId, orgs), inArray(machines.pairedByUserId, people), isNull(machines.deletedAt)));
  const over = rows.filter((row) => {
    const { provider, window, resetsAt } = row.latest;
    const resets = toldReset(resetsAt, now.getTime());
    const near = (usage: PlanUsage | null | undefined) => mayBeNear(usage, { window, resets }, now.getTime());
    const theirs = (login: { orgId: string; userId: string | null }) =>
      login.orgId === row.orgId && login.userId === row.userId;
    return (
      !resets ||
      !(
        accounts.some((a) => theirs(a) && a.plan === provider && near(a.usage)) ||
        own.some((m) => {
          const usage = theirs(m) ? m.usage?.[provider as AccountKind] : null;
          return usage && near(usage);
        })
      )
    );
  });
  for (const orgId of new Set(over.map((r) => r.orgId)))
    await resolveNotifications(deps, orgId, { ids: over.filter((r) => r.orgId === orgId).map((r) => r.id) });
  return over.length;
}

/** Another login of the same account (`sameAccountWhere`), the oldest; `forAll`: only one made for all agents. */
async function sameAccount(
  db: Executor,
  row: AccountKey & Pick<MachineAccountRow, "id">,
  same: AccountIdentity,
  forAll = false,
) {
  const where = sameAccountWhere(row, same);
  if (!where) return null;
  const [other] = await db
    .select()
    .from(machineAccounts)
    .where(and(where, ne(machineAccounts.id, row.id), forAll ? eq(machineAccounts.shared, true) : undefined))
    .orderBy(machineAccounts.createdAt, machineAccounts.id)
    .limit(1);
  return other ?? null;
}

/**
 * The login of this account its owner already has here, which makes this one a duplicate: any where the account
 * has one login (`LOGIN_PER_AGENT` off). Where it may have one per agent, only for a new login for all agents
 * (`forAll`), and only one made for all agents too: one made for one agent can't think for the others.
 */
const duplicateOf = async (
  db: Executor,
  row: AccountKey & Pick<MachineAccountRow, "id">,
  same: AccountIdentity,
  forAll: boolean,
) =>
  !loginPerAgent(row.kind, row.provider)
    ? sameAccount(db, row, same)
    : forAll
      ? sameAccount(db, row, same, true)
      : null;

interface Settled {
  /** The account as stored now; null: it isn't this computer's. */
  row: MachineAccountRow | null;
  /** Its owner already has it on this computer: this one is a tombstone now, for the runner to remove. */
  duplicate?: MachineAccountRow;
  /**
   * Signed in again, but as another account: `email`, or `duplicate`, one its owner already has here. It stays as it
   * was, signed out, with its agents.
   */
  other?: { email: string | null; duplicate?: MachineAccountRow };
  /** Agents released (a duplicate that some agent already used). */
  released: string[];
  /** Something people see changed. */
  changed: boolean;
}

/**
 * What a report says of how an account signs in and whether it is signed in (protocol 50). An inconclusive look
 * (`statusUnknown`) leaves a listed account's status as it was; the method and Claude's organization stay as last
 * known when the report doesn't say them.
 */
function reportedState(
  info: RunnerAccountInfo,
  row?: Pick<MachineAccountRow, "status" | "authMethod" | "providerOrgId" | "orgName" | "signedOut">,
) {
  const listed = row?.status === "active" || row?.status === "signed_out";
  const kept = info.statusUnknown && listed;
  return {
    status: (kept ? row.status : info.loggedIn ? "active" : "signed_out") as MachineAccountStatus,
    statusUnknown: info.statusUnknown === true,
    signedOut: kept ? (row.signedOut ?? null) : info.loggedIn ? null : (info.signedOut ?? null),
    authMethod: info.authMethod ?? row?.authMethod ?? null,
    providerOrgId: info.providerOrgId ?? row?.providerOrgId ?? null,
    orgName: info.orgName ?? row?.orgName ?? null,
  };
}

/**
 * What the runner says about an account whose row exists: a sign-in started
 * from the app finishes (named by `defaultAccountLabel`, audited for its owner, who
 * never changes), a known one is refreshed. `dedupe` (the person who signed
 * in is asking, so they hear why): one their own account on this computer
 * already is becomes a tombstone. A known account that signed in as another
 * one (`other`) keeps what it was, signed out.
 */
async function settleAccount(
  db: Executor,
  orgId: string,
  machine: Pick<MachineRow, "id">,
  info: RunnerAccountInfo,
  dedupe: boolean,
  now = new Date(),
): Promise<Settled> {
  const [row] = await db
    .select()
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, info.id)));
  if (!row || row.machineId !== machine.id || row.kind !== info.kind)
    return { row: null, released: [], changed: false };
  if (row.status === "removing") {
    const duplicate = await duplicateOf(db, row, row, row.shared);
    return { row, ...(duplicate ? { duplicate } : {}), released: [], changed: false };
  }
  // A signed-out CLI may not say its email or plan any more: keep what we knew. A token says neither.
  const email = info.email ?? row.email;
  const plan = info.plan ?? row.plan;
  const keyHint = info.keyHint ?? row.keyHint;
  const state = reportedState(info, row);
  const { status } = state;
  const shared = info.shared === true;
  const signingIn = row.status === "signing_in";
  // Signed in again as another account (an email other than its own, or one its owner already has here where an
  // account has one login): it stays signed out with what it was, so its agents never think with an account nobody
  // chose for them, and Try again signs in to it once more. The account that came back, where its owner has it here,
  // goes with the answer (theirs to think with instead). Checked on every report, not only when its owner asks: the
  // runner reports a new login at once.
  // ponytail: that login stays in the account's folder on the computer until it signs in again or is removed (nothing
  // thinks with a signed-out account); a runner sign-out that keeps the folder, if a stray login there ever matters.
  if (!signingIn && info.loggedIn && (email !== row.email || keyHint !== row.keyHint)) {
    const otherEmail = Boolean(row.email && info.email && row.email.toLowerCase() !== info.email.toLowerCase());
    const duplicate = await sameAccount(db, row, { email, keyHint, providerOrgId: state.providerOrgId });
    if (otherEmail || (duplicate && !loginPerAgent(row.kind, row.provider))) {
      const [kept] =
        row.status === "signed_out" && row.shared === shared
          ? [row]
          : await db
              .update(machineAccounts)
              .set({ status: "signed_out", shared, updatedAt: now })
              .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, row.id)))
              .returning();
      const released = await unshare(db, orgId, row, shared, now);
      return {
        row: kept ?? row,
        other: { email: info.email ?? null, ...(duplicate ? { duplicate } : {}) },
        released,
        changed: row.status !== "signed_out" || row.shared !== shared,
      };
    }
  }
  // Signed in again, a login is never the duplicate of one for all agents: it keeps its agents.
  const identity = { email, keyHint, providerOrgId: state.providerOrgId };
  const duplicate = dedupe ? await duplicateOf(db, row, identity, shared && signingIn) : null;
  if (duplicate) {
    const [gone] = await db
      .update(machineAccounts)
      .set({ status: "removing", email, plan, keyHint, shared, updatedAt: now })
      .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, row.id)))
      .returning();
    const released = await releaseAgents(db, orgId, [row.id], now);
    return { row: gone ?? row, duplicate, released, changed: !signingIn };
  }
  // The runner says it when it knows it; one that just started doesn't yet (the last stays). A reading belongs to the
  // plan and key it was read on: another plan or key with no reading of its own starts with none, so long work never
  // pauses on, nor a card quotes, a percentage the plan in force doesn't have.
  const reading = info.usage;
  const replaced = Boolean(row.usage) && !reading && (plan !== row.plan || keyHint !== row.keyHint);
  const usage = reading
    ? { usage: withCreditsSwitch(accountReading(row.provider, row.usage, reading), row.kind, row.creditsOn) }
    : replaced
      ? { usage: null }
      : {};
  if (signingIn) {
    // A login of an account its owner already has here (one per agent) takes that account's name and permissions.
    const sibling = await sameAccount(db, row, identity);
    const label =
      sibling?.label ??
      defaultAccountLabel(kindOf(row), await takenLabels(db, orgId, row.createdBy, row.id), row.provider);
    const [done] = await db
      .update(machineAccounts)
      .set({
        email,
        plan,
        keyHint,
        ...state,
        label,
        named: sibling?.named ?? false,
        ...(sibling ? loginPermissions(sibling) : {}),
        shared,
        ...usage,
        ...(status === "active" ? { signedInAt: now } : {}),
        updatedAt: now,
      })
      .where(
        and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, row.id), eq(machineAccounts.status, "signing_in")),
      )
      .returning();
    // Finished meanwhile by the other path (the runner's report, the person's poll): as it is now.
    if (!done) return settleAccount(db, orgId, machine, info, false, now);
    await recordAudit(db, {
      orgId,
      actor: { type: "person", id: row.createdBy },
      action: "account.added",
      target: { type: "machine_account", id: row.id },
      details: { machineId: machine.id, kind: row.kind, plan, ...(row.provider ? { provider: row.provider } : {}) },
    });
    // Product analytics: a plan signed in for good (the guarded update above lets one path through).
    if (done.status === "active")
      await productEvent(db, {
        orgId,
        userId: row.createdBy,
        event: "ai_account_connected",
        props: {
          kind: row.kind,
          ...(row.provider ? { provider: row.provider } : {}),
          ...(plan ? { plan } : {}),
        },
        first: { event: "first_ai_account_connected", is: firstIn.aiAccount(orgId) },
      });
    return { row: done, released: [], changed: true };
  }
  const same =
    email === row.email &&
    plan === row.plan &&
    keyHint === row.keyHint &&
    status === row.status &&
    shared === row.shared &&
    state.statusUnknown === row.statusUnknown &&
    (state.signedOut?.at ?? null) === (row.signedOut?.at ?? null) &&
    state.authMethod === row.authMethod &&
    state.providerOrgId === row.providerOrgId &&
    state.orgName === row.orgName;
  if (same && !reading) return { row, released: [], changed: false };
  const [fresh] = await db
    .update(machineAccounts)
    .set({
      email,
      plan,
      keyHint,
      ...state,
      shared,
      ...usage,
      ...(row.status !== "active" && status === "active" ? { signedInAt: now } : {}),
      updatedAt: now,
    })
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, row.id)))
    .returning();
  // Its people hear it at once, not at the sweep's next look, and signed in again what told them leaves as fast.
  if (status !== row.status) await queueTeamWatch(db, orgId, `${status}:${row.id}:${now.getTime()}`);
  const released = await unshare(db, orgId, row, shared, now);
  const moved = usageMoved(row.usage, usage.usage);
  // No reading is room: what paused on the old plan's reading goes on.
  const room = usage.usage ?? (replaced ? { windows: [], source: "turn" as const, at: now.toISOString() } : null);
  if (moved && room) await wakeOnRoom(db, orgId, machine.id, kindOf(row), row.id, room, now.getTime(), row.usage);
  return { row: fresh ?? row, released, changed: !same || moved };
}

/**
 * The reading the runner reported for an account, as it is kept: the models still at a limit of their own stay (the
 * engine keeps them, `noteModelLimit`), and on a plan whose models have their own limits a refusal with no window
 * full is a model's (`refusalScope`), not the account's.
 */
function accountReading(
  provider: string | null,
  prev: (PlanUsage & { checkedAt?: string }) | null | undefined,
  next: PlanUsage,
): PlanUsage & { checkedAt?: string } {
  const { limited, models: _, answered: __, ...rest } = next;
  const models = liveModelLimits(prev);
  const perModel = planOf(provider)?.limitsPerModel === true;
  return {
    ...rest,
    ...(limited && !(perModel && !planFull(next)) ? { limited } : {}),
    ...(models ? { models } : {}),
    ...(perModel && prev?.answered ? { answered: prev.answered } : {}),
    // The sweep's last ask outlives a reading: it tells whether an out-of-date window was asked about already.
    ...(prev?.checkedAt ? { checkedAt: prev.checkedAt } : {}),
  };
}

/**
 * `hello.accounts` (protocol 13): the machine says which accounts it has.
 * Sign-ins started from the app finish, known accounts get their email, plan
 * and status, ones it signed in by itself (the desktop app) are added as its
 * pairer's, and the ones it no longer has are removed (their agents are
 * released, `releaseAgents`). A sign-in still in progress is kept until
 * it would have expired. An id that belongs to a disconnected machine of the
 * organization (this computer, paired again as a new one) moves here with its
 * name and owner; one that belongs to a live machine is ignored. A list as
 * long as `MAX_MACHINE_ACCOUNTS` may be cut, so nothing is removed from it.
 * Returns the accounts the runner must still remove (tombstones it listed,
 * duplicates of its pairer's that it signed in by itself).
 */
export async function syncMachineAccounts(
  deps: MachineAccountDeps,
  orgId: string,
  machineId: string,
  accounts: RunnerAccountInfo[],
  /**
   * `hello`: the list a runner sends as it connects, which may still miss an account it finds a moment later: one
   * it leaves out waits `ACCOUNT_MISSING_GRACE_MS` instead of going (a later list, `accounts.changed`, is the runner's
   * own word that it is gone).
   */
  options: { hello?: boolean } = {},
): Promise<MachineAccountRef[]> {
  const reported = new Map<string, RunnerAccountInfo>();
  for (const a of accounts) if (isAccountId(a.id) && isAccountKind(a.kind)) reported.set(a.id, a);
  const now = new Date();
  const out = await deps.db.transaction(async (tx) => {
    const [machine] = await tx
      .select()
      .from(machines)
      .where(and(eq(machines.orgId, orgId), eq(machines.id, machineId)));
    if (!machine) return null;
    const existing = await tx
      .select()
      .from(machineAccounts)
      .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.machineId, machineId)));
    let changed = false;
    const released: string[] = [];
    const remove: MachineAccountRef[] = [];
    const read: { row: MachineAccountRow; was: MachineAccountRow["usage"] }[] = [];
    const signedIn: MachineAccountRow[] = [];
    if (accounts.length < MAX_MACHINE_ACCOUNTS) {
      const left = existing.filter(
        (r) =>
          !reported.has(r.id) &&
          !(r.status === "signing_in" && now.getTime() - r.createdAt.getTime() < SIGNING_IN_KEEP_MS),
      );
      // A listed account a hello leaves out keeps its agents for a while (`ACCOUNT_MISSING_GRACE_MS`): releasing
      // them would hand them to another plan or the API and, off someone else's plan, narrow who talks to them.
      const waits = options.hello
        ? left.filter((r) => LISTED_ACCOUNT_STATUSES.includes(r.status) && !missingLongEnough(r, now))
        : [];
      const newlyMissing = waits.filter((r) => !r.missingSince).map((r) => r.id);
      if (newlyMissing.length > 0) {
        await tx
          .update(machineAccounts)
          .set({ missingSince: now })
          .where(and(eq(machineAccounts.orgId, orgId), inArray(machineAccounts.id, newlyMissing)));
      }
      const gone = left.filter((r) => !waits.includes(r));
      if (gone.length > 0) {
        released.push(...(await dropAccounts(tx, orgId, machineId, gone, now)));
        changed ||= gone.some((r) => LISTED_ACCOUNT_STATUSES.includes(r.status));
      }
    }
    const back = existing.filter((r) => r.missingSince && reported.has(r.id)).map((r) => r.id);
    if (back.length > 0) {
      await tx
        .update(machineAccounts)
        .set({ missingSince: null })
        .where(and(eq(machineAccounts.orgId, orgId), inArray(machineAccounts.id, back)));
    }
    for (const a of reported.values()) {
      const row = existing.find((r) => r.id === a.id);
      if (row?.status === "removing") {
        remove.push({ kind: kindOf(row), id: row.id });
        continue;
      }
      if (row) {
        const settled = await settleAccount(tx, orgId, machine, a, false, now);
        if (settled.changed) changed = true;
        if (settled.row) read.push({ row: settled.row, was: row.usage });
        if (settled.row && signedInAgain(row, settled.row)) signedIn.push(settled.row);
        released.push(...settled.released);
        continue;
      }
      const [elsewhere] = await tx
        .select()
        .from(machineAccounts)
        .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, a.id)));
      if (!elsewhere) {
        // Signed in on the computer itself (the desktop app): its pairer's.
        const owner = machine.pairedByUserId;
        const provider =
          isPlanId(a.provider) ||
          (a.kind === "cursor" && a.provider === CURSOR_KEY_PROVIDER) ||
          (a.kind === "opencode" && a.provider === OPENCODE_KEY_PROVIDER)
            ? a.provider
            : null;
        const candidate = { orgId, machineId, id: a.id, kind: a.kind, createdBy: owner, provider };
        const same = await sameAccount(tx, candidate, a);
        if (same && (await duplicateOf(tx, candidate, a, a.shared === true))) {
          remove.push({ kind: a.kind, id: a.id });
          continue;
        }
        const inserted = await tx
          .insert(machineAccounts)
          .values({
            ...candidate,
            label: same?.label ?? defaultAccountLabel(a.kind, await takenLabels(tx, orgId, owner, a.id), provider),
            named: same?.named ?? false,
            ...(same ? loginPermissions(same) : {}),
            email: a.email ?? null,
            plan: a.plan ?? null,
            keyHint: a.keyHint ?? null,
            ...reportedState(a),
            usage: a.usage ?? null,
            shared: a.shared === true,
          })
          .onConflictDoNothing()
          .returning();
        read.push(...inserted.map((r) => ({ row: r, was: null })));
        changed ||= inserted.length > 0;
        continue;
      }
      // Taken: by a machine that was disconnected (this computer before it was paired again), it comes here.
      const [moved] = await tx
        .update(machineAccounts)
        .set(
          elsewhere.status === "removing"
            ? { machineId, updatedAt: now }
            : {
                machineId,
                email: a.email ?? elsewhere.email,
                plan: a.plan ?? elsewhere.plan,
                keyHint: a.keyHint ?? elsewhere.keyHint,
                ...reportedState(a, elsewhere),
                shared: a.shared === true,
                ...(a.usage ? { usage: a.usage } : {}),
                missingSince: null,
                updatedAt: now,
              },
        )
        .where(
          and(
            eq(machineAccounts.orgId, orgId),
            eq(machineAccounts.id, a.id),
            eq(machineAccounts.kind, a.kind),
            inArray(
              machineAccounts.machineId,
              tx
                .select({ id: machines.id })
                .from(machines)
                .where(and(eq(machines.orgId, orgId), isNotNull(machines.deletedAt))),
            ),
          ),
        )
        .returning();
      // Its near-limit row closed with the computer it left: null, so a limit still almost full brings it back.
      if (moved) read.push({ row: moved, was: null });
      if (moved?.status === "removing") remove.push({ kind: a.kind, id: a.id });
      else if (moved) changed = true;
    }
    return { changed, released, remove, read, signedIn };
  });
  if (!out) return [];
  forgetAgents(orgId, out.released);
  await wakeAgentsBrainWaits(deps, orgId, out.released);
  for (const row of out.signedIn) await resumeSignedInWaits(deps, row);
  if (out.changed) await publishAccountsChanged(deps.pubsub, orgId, machineId);
  for (const { row, was } of out.read) await accountNearLimit(deps, row, was);
  return out.remove;
}

const signedInAgain = (was: MachineAccountRow, now: MachineAccountRow) =>
  was.status !== "active" && now.status === "active";

/** The account signed in: the runs that waited for it on its computer go on, a turn cut after it ran tools included. */
const resumeSignedInWaits = (deps: MachineAccountDeps, row: MachineAccountRow) =>
  resumeRunsWaitingForMachine(deps.db, row.machineId, {
    pubsub: deps.pubsub,
    ai: { kind: kindOf(row), accountId: row.id },
  }).catch(() => []);

const missingLongEnough = (r: Pick<MachineAccountRow, "missingSince">, now: Date) =>
  r.missingSince !== null && now.getTime() - r.missingSince.getTime() >= ACCOUNT_MISSING_GRACE_MS;

/** Accounts the computer no longer has: their agents are released (and what waited on them goes on), the rows go. */
async function dropAccounts(
  tx: Executor,
  orgId: string,
  machineId: string,
  rows: Pick<MachineAccountRow, "id">[],
  now: Date,
) {
  const ids = rows.map((r) => r.id);
  const released = [...(await releaseAgents(tx, orgId, ids, now)), ...(await agentsWaitingOn(tx, orgId, ids))];
  await tx
    .delete(machineAccounts)
    .where(
      and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.machineId, machineId), inArray(machineAccounts.id, ids)),
    );
  return released;
}

/**
 * Accounts the computer's lists left out for `ACCOUNT_MISSING_GRACE_MS` with no list since that had them (a runner
 * that sent none after its hello): they go now, as a list would have taken them (`syncMachineAccounts`). The number
 * gone.
 */
export async function dropMissingAccounts(deps: MachineAccountDeps, now = new Date()) {
  const due = await deps.db
    .select({ id: machineAccounts.id, orgId: machineAccounts.orgId, machineId: machineAccounts.machineId })
    .from(machineAccounts)
    .where(
      and(
        isNotNull(machineAccounts.missingSince),
        lte(machineAccounts.missingSince, new Date(now.getTime() - ACCOUNT_MISSING_GRACE_MS)),
        inArray(machineAccounts.status, LISTED_ACCOUNT_STATUSES),
      ),
    )
    .limit(200);
  const byMachine = new Map<string, typeof due>();
  for (const r of due)
    byMachine.set(`${r.orgId}:${r.machineId}`, [...(byMachine.get(`${r.orgId}:${r.machineId}`) ?? []), r]);
  for (const rows of byMachine.values()) {
    const [{ orgId, machineId }] = rows as [(typeof rows)[number]];
    const released = await deps.db.transaction(async (tx) => {
      // Listed again since it was read: it stays.
      const still = await tx
        .select({ id: machineAccounts.id, missingSince: machineAccounts.missingSince })
        .from(machineAccounts)
        .where(
          and(
            eq(machineAccounts.orgId, orgId),
            inArray(
              machineAccounts.id,
              rows.map((r) => r.id),
            ),
          ),
        )
        .for("update");
      const gone = still.filter((r) => missingLongEnough(r, now));
      return gone.length > 0 ? dropAccounts(tx, orgId, machineId, gone, now) : [];
    });
    forgetAgents(orgId, released);
    await wakeAgentsBrainWaits(deps, orgId, released);
    await publishAccountsChanged(deps.pubsub, orgId, machineId);
  }
  return due.length;
}

/**
 * The computer's own sign-ins' usage (protocol 19, `accounts.changed`), over the last known of each brain;
 * the pages hear it when they would show something else.
 */
export async function storeOwnUsage(deps: MachineAccountDeps, orgId: string, machineId: string, own: OwnPlanUsage) {
  if (!ACCOUNT_KINDS.some((k) => own[k])) return;
  const where = and(eq(machines.orgId, orgId), eq(machines.id, machineId));
  const [row] = await deps.db
    .select({
      executors: machines.executors,
      ownCreditsOn: machines.ownCreditsOn,
      pairedByUserId: machines.pairedByUserId,
    })
    .from(machines)
    .where(where);
  if (!row) return;
  const prev = row.executors?.ownUsage ?? {};
  const stamped = ownUsageSwitched(own, row.ownCreditsOn);
  const next = { ...prev, ...stamped };
  // Only this key: what `hello` wrote meanwhile (the CLIs, the browser) stays.
  await deps.db
    .update(machines)
    .set({ executors: sql`${machines.executors} || ${JSON.stringify({ ownUsage: next })}::jsonb` })
    .where(where);
  const moved = ACCOUNT_KINDS.filter((k) => usageMoved(prev[k], next[k]));
  for (const k of moved) {
    const usage = stamped[k];
    if (usage) await wakeOnRoom(deps.db, orgId, machineId, k, undefined, usage, Date.now(), prev[k]).catch(() => []);
  }
  if (moved.length) await publishAccountsChanged(deps.pubsub, orgId, machineId);
  await ownNearLimit(deps, { id: machineId, orgId, pairedByUserId: row.pairedByUserId }, prev, next);
}

/** A computer's own sign-ins' readings with its ChatGPT sign-in's switch (`machines.own_credits_on`). */
export const ownUsageSwitched = <O extends OwnPlanUsage>(own: O, on: boolean): O =>
  own.codex ? { ...own, codex: withCreditsSwitch(own.codex, "codex", on) } : own;

/**
 * Turns on or off going on into a ChatGPT plan's credits once its windows are full (ADR 0118, 2026-12-09), off by
 * default: OpenAI's Automatic Reload may charge them to its owner's card, so only the person who connected it does,
 * for every login of the account. Turned on, the work waiting on its limit goes on now (`wakeOnRoom`). Audited as
 * `account.credits`.
 */
export async function setAccountCredits(
  deps: MachineAccountDeps,
  userId: string,
  orgId: string,
  accountId: string,
  on: boolean,
): Promise<{ on: boolean }> {
  await requirePermission(deps.db, userId, orgId, "read");
  const [row] = await deps.db
    .select()
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId)));
  if (!row || !LISTED_ACCOUNT_STATUSES.includes(row.status)) throw new NotFoundError("Account not found");
  if (row.kind !== "codex" || row.provider)
    throw new ValidationError("Only a ChatGPT plan has credits", "account.no_credits");
  if (row.createdBy !== userId)
    throw new ForbiddenError("Only the person who connected this plan turns its credits on", "account.not_owner");
  const logins = await sameLogins(deps.db, row);
  const ids = logins.map((l) => l.id);
  await deps.db
    .update(machineAccounts)
    .set({
      creditsOn: on,
      usage: on
        ? sql`${machineAccounts.usage} || '{"creditsOn":true}'::jsonb`
        : sql`${machineAccounts.usage} - 'creditsOn'`,
    })
    .where(and(eq(machineAccounts.orgId, orgId), inArray(machineAccounts.id, ids)));
  for (const l of logins) {
    if (l.creditsOn === on) continue;
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "account.credits",
      target: { type: "machine_account", id: l.id },
      details: { on },
    });
    const usage = withCreditsSwitch(l.usage, "codex", on);
    if (on && usage)
      await wakeOnRoom(deps.db, orgId, l.machineId, "codex", l.id, usage, Date.now(), l.usage).catch(() => []);
  }
  for (const machineId of new Set(logins.map((l) => l.machineId)))
    publishAccountsChanged(deps.pubsub, orgId, machineId);
  return { on };
}

/** `setAccountCredits` for a computer's own ChatGPT sign-in ("Conta deste computador"): only its pairer's to turn on. */
export async function setOwnCredits(
  deps: MachineAccountDeps,
  userId: string,
  orgId: string,
  machineId: string,
  on: boolean,
): Promise<{ on: boolean }> {
  await requirePermission(deps.db, userId, orgId, "read");
  const where = and(eq(machines.orgId, orgId), eq(machines.id, machineId), isNull(machines.deletedAt));
  const [row] = await deps.db
    .select({ pairedByUserId: machines.pairedByUserId, executors: machines.executors, was: machines.ownCreditsOn })
    .from(machines)
    .where(where);
  if (!row) throw new NotFoundError("Computer not found");
  if (row.pairedByUserId !== userId)
    throw new ForbiddenError("Only the person who connected this computer turns its credits on", "account.not_owner");
  const path = sql`'{ownUsage,codex}'::text[]`;
  await deps.db
    .update(machines)
    .set({
      ownCreditsOn: on,
      executors: on
        ? sql`case when ${machines.executors} #> ${path} is null then ${machines.executors}
            else jsonb_set(${machines.executors}, ${path}, (${machines.executors} #> ${path}) || '{"creditsOn":true}'::jsonb) end`
        : sql`${machines.executors} #- '{ownUsage,codex,creditsOn}'::text[]`,
    })
    .where(where);
  if (row.was !== on) {
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "account.credits",
      target: { type: "machine", id: machineId },
      details: { on, own: true },
    });
    const prev = row.executors?.ownUsage?.codex;
    const usage = withCreditsSwitch(prev, "codex", on);
    if (on && usage)
      await wakeOnRoom(deps.db, orgId, machineId, "codex", undefined, usage, Date.now(), prev).catch(() => []);
  }
  publishAccountsChanged(deps.pubsub, orgId, machineId);
  return { on };
}

/**
 * `POST …/ai-accounts/refresh` (an accounts screen opened): the caller's accounts, and the own sign-ins of
 * the computers they connected, look their usage up again on each online computer that can. The runner
 * decides how often each really is (`list.fresh`); what it finds comes back as `accounts.changed`.
 */
export async function refreshAiAccounts(deps: MachineAccountHubDeps, userId: string, orgId: string) {
  await requirePermission(deps.db, userId, orgId, "read");
  const mine = await deps.db
    .select({ id: machineAccounts.id, machineId: machineAccounts.machineId })
    .from(machineAccounts)
    .where(
      and(
        eq(machineAccounts.orgId, orgId),
        eq(machineAccounts.createdBy, userId),
        inArray(machineAccounts.status, LISTED_ACCOUNT_STATUSES),
        inArray(machineAccounts.kind, [...USAGE_PROBE_KINDS]),
      ),
    );
  const paired = await deps.db
    .select({ id: machines.id })
    .from(machines)
    .where(and(eq(machines.orgId, orgId), eq(machines.pairedByUserId, userId), isNull(machines.deletedAt)));
  const fresh = new Map<string, string[]>();
  for (const a of mine) fresh.set(a.machineId, [...(fresh.get(a.machineId) ?? []), a.id]);
  // A computer's own Gemini sign-in isn't read: the runner reads Gemini's only in an account's folder.
  const own = [OWN_USAGE_ID.claude_code, OWN_USAGE_ID.codex];
  for (const m of paired) fresh.set(m.id, [...(fresh.get(m.id) ?? []), ...own]);
  await Promise.all([...fresh].map(([machineId, ids]) => askUsage(deps, machineId, ids)));
}

/**
 * Asks a computer to read these accounts' limits now, in the background there (`list.fresh`); each comes back as
 * `machine.updated`. Nothing goes to an offline computer nor to a runner that doesn't know usage.
 */
async function askUsage(deps: Pick<MachineAccountHubDeps, "hub">, machineId: string, ids: string[]) {
  const status = await deps.hub.status(machineId);
  if (!status?.online || status.protocol < PLAN_USAGE_PROTOCOL) return;
  await deps.hub.call(machineId, { op: "account", action: "list", fresh: ids }).catch(() => undefined);
}

/**
 * The sweep (every minute) that notices a plan freed before its stored reset (Claude's "reset for free", extra usage
 * bought, a new week): every account of a kind whose usage its computer reads (`USAGE_PROBE_KINDS`) whose last reading
 * is at its limit, or at the long-work pause line (`PLAN_PAUSE`)
 * with work waiting on it, is read again on its computer, and so, once, is one whose window reset since its reading
 * (`resetSinceRead`), so the meter doesn't keep a day-old reading. Also read again, while turns ran on the account
 * since: once, a window whose own reading went out of date (`windowStale`: a turn's event that doesn't name a window
 * keeps its old number, and a provider can start a new week early); and, for `PLAN_STALE_MS` after a refusal for
 * the limit that a turn since got past, a window read before that refusal. A CLI login or a key gets the free probe every
 * `PLAN_RECHECK_MS`; a Claude setup token, which can't read its usage without a model call, a one-shot check on the
 * cheapest model every `TOKEN_RECHECK_MS` (`list.recheck`, protocol 62), refused while still full. A computer's own
 * sign-ins (`executors.ownUsage`, asked as `OWN_USAGE_ID`s) get the free probe too. A reading with room goes on from
 * there (`wakeOnRoom`). The ids asked about are returned.
 */
export async function recheckStuckPlans(deps: Pick<MachineAccountHubDeps, "db" | "hub">, now = Date.now()) {
  const { db, hub } = deps;
  const rows = await db
    .select({
      id: machineAccounts.id,
      orgId: machineAccounts.orgId,
      machineId: machineAccounts.machineId,
      kind: machineAccounts.kind,
      authMethod: machineAccounts.authMethod,
      usage: machineAccounts.usage,
      lastSuccessAt: machineAccounts.lastSuccessAt,
      lastFailureAt: machineAccounts.lastFailureAt,
      lastFailureCause: machineAccounts.lastFailureCause,
    })
    .from(machineAccounts)
    .where(
      and(
        eq(machineAccounts.status, "active"),
        inArray(machineAccounts.kind, [...USAGE_PROBE_KINDS]),
        isNotNull(machineAccounts.usage),
        sql`(${machineAccounts.usage}->>'limited' = 'true' or exists (
          select 1 from jsonb_array_elements(coalesce(${machineAccounts.usage}->'windows', '[]'::jsonb)) w
          where (w->>'usedPercent')::numeric >= ${PLAN_PAUSE}
            or (w->>'resetsAt' <= ${new Date(now).toISOString()}
              and w->>'resetsAt' > greatest(${machineAccounts.usage}->>'at', ${machineAccounts.usage}->>'checkedAt'))
            or (coalesce(w->>'at', ${machineAccounts.usage}->>'at') < ${new Date(now - PLAN_STALE_MS).toISOString()}
              and ${machineAccounts.lastSuccessAt} > (coalesce(w->>'at', ${machineAccounts.usage}->>'at'))::timestamptz)
            or (${machineAccounts.lastFailureCause} = 'quota'
              and ${machineAccounts.lastFailureAt} > ${new Date(now - PLAN_STALE_MS).toISOString()}::timestamptz
              and ${machineAccounts.lastSuccessAt} > ${machineAccounts.lastFailureAt})))`,
      ),
    );
  const owned = (
    await db
      .select({ id: machines.id, orgId: machines.orgId, executors: machines.executors })
      .from(machines)
      .where(and(isNull(machines.deletedAt), sql`${machines.executors}->'ownUsage' is not null`))
  ).flatMap((m) =>
    USAGE_PROBE_KINDS.flatMap((kind) => {
      const usage = m.executors?.ownUsage?.[kind];
      return usage ? [{ machineId: m.id, orgId: m.orgId, kind, usage }] : [];
    }),
  );
  if (rows.length === 0 && owned.length === 0) return [];
  const { agentRuns } = schema;
  const waitKey = sql<string>`${runState}->'waitingForBrain'->>'waitKey'`;
  const waiting = new Set(
    (
      await db
        .selectDistinct({ key: waitKey })
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.status, "waiting_input"),
            inArray(agentRuns.orgId, [...new Set([...rows, ...owned].map((r) => r.orgId))]),
            sql`${runState}->'waitingForBrain'->>'code' in ('plan_limit', 'usage_pause')`,
          ),
        )
    ).map((r) => r.key),
  );
  const byMachine = new Map<string, { fresh: string[]; tokens: string[]; own: AccountKind[] }>();
  const untried: (() => Promise<string[]>)[] = [];
  const consider = (
    orgId: string,
    machineId: string,
    kind: AccountKind,
    accountId: string | undefined,
    usage: NonNullable<(typeof rows)[number]["usage"]>,
    token: boolean,
    turns?: Pick<(typeof rows)[number], "lastSuccessAt" | "lastFailureAt" | "lastFailureCause">,
  ) => {
    const { state, used } = planState(usage, now, false);
    const key = usageWaitKey({ code: "plan_limit", machineId, kind, accountId });
    if (waiting.has(key)) untried.push(() => tryUnknownCredits(db, orgId, machineId, kind, accountId, usage, now));
    const every = token ? TOKEN_RECHECK_MS : PLAN_RECHECK_MS;
    const asked = Date.parse(usage.checkedAt ?? "") || 0;
    const stuck = state === "limited" || (used >= PLAN_PAUSE && waiting.has(key)) || resetSinceRead(usage, now);
    if (!stuck || now - (Date.parse(planCheckedAt(usage) ?? "") || 0) < every) {
      if (!turns || !outdated(usage, turns, asked, every, now)) return;
    }
    const m = byMachine.get(machineId) ?? { fresh: [], tokens: [], own: [] };
    m.fresh.push(accountId ?? OWN_USAGE_ID[kind]);
    if (token && accountId) m.tokens.push(accountId);
    if (!accountId) m.own.push(kind);
    byMachine.set(machineId, m);
  };
  for (const r of rows)
    if (r.usage) consider(r.orgId, r.machineId, kindOf(r), r.id, r.usage, r.authMethod === "setup_token", r);
  for (const o of owned) consider(o.orgId, o.machineId, o.kind, undefined, o.usage, false);
  for (const go of untried) await go().catch(() => []);
  const asked: string[] = [];
  await Promise.all(
    [...byMachine].map(async ([machineId, { fresh, tokens, own }]) => {
      const status = await hub.status(machineId).catch(() => null);
      if (!status?.online || status.protocol < PLAN_USAGE_PROTOCOL) return;
      // An older runner can't check a token: only what it can read is asked, and only that counts as checked.
      const recheck = status.protocol >= PLAN_RECHECK_PROTOCOL ? tokens : [];
      const ids = fresh.filter((id) => !tokens.includes(id) || recheck.includes(id));
      if (ids.length === 0) return;
      await hub
        .call(machineId, { op: "account", action: "list", fresh: ids, ...(recheck.length ? { recheck } : {}) })
        .catch(() => undefined);
      const at = new Date(now).toISOString();
      const accountIds = ids.filter((id) => !own.some((k) => OWN_USAGE_ID[k] === id));
      if (accountIds.length > 0)
        await db
          .update(machineAccounts)
          .set({ usage: sql`jsonb_set(${machineAccounts.usage}, '{checkedAt}', to_jsonb(${at}::text))` })
          .where(and(eq(machineAccounts.machineId, machineId), inArray(machineAccounts.id, accountIds)));
      for (const kind of own)
        await db
          .update(machines)
          .set({
            executors: sql`jsonb_set(${machines.executors}, array['ownUsage', ${kind}::text, 'checkedAt'], to_jsonb(${at}::text))`,
          })
          .where(eq(machines.id, machineId));
      asked.push(...ids);
    }),
  );
  return asked;
}

/**
 * A reading that turns on the account outran (`recheckStuckPlans`): a window whose own reading went out of date
 * before the last turn, not asked about since it did; or, within `PLAN_STALE_MS` of a refusal for the limit that a
 * turn since got past, a window of the plan's own (`planOwn`) read before that refusal, asked at most every `every`.
 * `asked`: the sweep's last ask.
 */
function outdated(
  usage: PlanUsage & { checkedAt?: string },
  turns: { lastSuccessAt: Date | null; lastFailureAt: Date | null; lastFailureCause: string | null },
  asked: number,
  every: number,
  now = Date.now(),
) {
  const worked = turns.lastSuccessAt?.getTime() ?? 0;
  const readAt = (w: PlanUsage["windows"][number]) => Date.parse(windowReadAt(usage, w) ?? "") || 0;
  const stale = usage.windows.filter((w) => windowStale(usage, w, now) && readAt(w) < worked);
  if (stale.some((w) => asked < readAt(w) + PLAN_STALE_MS)) return true;
  const refused = turns.lastFailureCause === "quota" ? (turns.lastFailureAt?.getTime() ?? 0) : 0;
  return (
    refused > now - PLAN_STALE_MS &&
    worked > refused &&
    now - asked >= every &&
    // The plan's own: extra usage or a model's week the check never names again would ask every time.
    usage.windows.some((w) => planOwn(w) && readAt(w) < refused)
  );
}

/** The runner protocol from which a sign-in of that kind can be made for all agents where each is its own OS user. */
const sharedSignInProtocol = (kind: string) =>
  kind === "codex"
    ? SHARED_CODEX_PROTOCOL
    : kind === "antigravity"
      ? SHARED_GEMINI_PROTOCOL
      : kind === "grok"
        ? SHARED_GROK_PROTOCOL
        : kind === "opencode"
          ? SHARED_OPENCODE_PROTOCOL
          : SHARED_ACCOUNTS_PROTOCOL;

/**
 * Whether a new sign-in of that kind on the computer thinks for all of its owner's agents there (protocol 29):
 * every one where the agents are the runner's own user; where each is its own OS user (system mode), as
 * `SHARED_SIGN_INS` says (ChatGPT's from protocol 38, Gemini's from 58, Grok Build's from 67, an OpenCode key from
 * 104, never Cursor's nor Devin's).
 */
export function sharesSignIns(
  machine: Pick<MachineRow, "protocol" | "executors">,
  which: "claude_code" | "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin" | "key",
): boolean {
  if (machine.protocol < SHARED_ACCOUNTS_PROTOCOL) return false;
  if (machine.executors?.mode !== "system") return true;
  // Devin's (ADR 0253): one login per agent there, as Cursor's.
  if (which === "cursor" || which === "devin") return false;
  return machine.protocol >= sharedSignInProtocol(which) && SHARED_SIGN_INS[which];
}

/**
 * The runner no longer says the account thinks for all agents (signed in again for one, or an older runner): a
 * login for one agent never thinks for two, so when more than one does, they all let it go and their owner picks
 * again. The agents released.
 */
async function unshare(db: Executor, orgId: string, row: MachineAccountRow, shared: boolean, now: Date) {
  if (!row.shared || shared) return [];
  const [using] = await db
    .select({ n: count() })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.brainAccountId, row.id), isNull(agents.archivedAt)));
  return (using?.n ?? 0) > 1 ? releaseAgents(db, orgId, [row.id], now) : [];
}

/** A turn ran and answered with it (best effort, after the turn). */
export async function touchMachineAccount(db: Executor, orgId: string, accountId: string) {
  const now = new Date();
  await db
    .update(machineAccounts)
    .set({ lastUsedAt: now, lastSuccessAt: now, providerHold: null })
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId)));
}

/** Whether a turn ever answered with the account (`touchMachineAccount`). */
export async function accountEverWorked(db: Executor, orgId: string, accountId: string) {
  const [row] = await db
    .select({ at: machineAccounts.lastSuccessAt })
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId)));
  return Boolean(row?.at);
}

/**
 * Why a computer turn's failure was the provider's (or its sign-in's): the cause the runner said, else what its
 * code means (an older runner). Null: not the provider's (canceled, offline, a refused request…).
 */
export function accountFailureCause(code: string, cause?: ProviderFailureCause): ProviderFailureCause | null {
  if (cause) return cause;
  if (code === "not_logged_in") return "auth_rejected";
  if (code === "plan_limit") return "quota";
  if (code === "claude_failed") return "unknown";
  return null;
}

/**
 * A Claude Code turn on the account failed for `cause`: kept on its row, and told the operator (`account.failure`).
 * Shut off by Claude (`account_disabled`: on hold, restricted, suspended), or refused by Google for the Antigravity CLI
 * (no license, not eligible), every login of that account is held (`holdAccount`), with the provider's link. Returns
 * the computer of an account held just now, for its people to see it at once.
 */
export async function noteAccountFailure(
  db: Executor,
  failure: {
    orgId: string;
    accountId: string;
    code: string;
    cause: ProviderFailureCause;
    httpStatus?: number;
    /** What the CLI said: the provider's appeal link is read from it. */
    said?: string;
  },
): Promise<{ heldOn: string } | undefined> {
  const { said, ...told } = failure;
  const [row] = await db
    .update(machineAccounts)
    .set({ lastFailureCause: failure.cause, lastFailureAt: new Date() })
    .where(and(eq(machineAccounts.orgId, failure.orgId), eq(machineAccounts.id, failure.accountId)))
    .returning();
  if (!row) return;
  await recordAccountFailure(db, {
    ...told,
    machineId: row.machineId,
    kind: row.kind,
    authMethod: row.authMethod,
  });
  if (
    failure.cause === "account_disabled" &&
    (row.kind === "claude_code" || row.kind === "antigravity") &&
    (await holdAccount(db, row, said))
  )
    return { heldOn: row.machineId };
  // A refusal while its status can't be read may be a sign-in that ended: looked at now, once in 10 minutes.
  if (failure.cause === "auth_rejected")
    await queueTeamWatch(db, failure.orgId, `refused:${failure.accountId}:${Math.floor(Date.now() / 600_000)}`);
}

/**
 * Its provider holds the account: every login of it is held now, with the appeal link `said` carries, and its
 * people are told (`team_watch`). True when it wasn't held before.
 */
async function holdAccount(db: Executor, row: MachineAccountRow, said = "") {
  const appealUrl = providerAppealUrl(said);
  const hold = { at: new Date().toISOString(), ...(appealUrl ? { appealUrl } : {}) };
  const ids = (await sameLogins(db, row)).map((r) => r.id);
  const held = await db
    .update(machineAccounts)
    .set({ providerHold: hold })
    .where(
      and(eq(machineAccounts.orgId, row.orgId), inArray(machineAccounts.id, ids), isNull(machineAccounts.providerHold)),
    )
    .returning({ id: machineAccounts.id });
  if (held.length === 0) return false;
  await queueTeamWatch(db, row.orgId, `held:${row.id}:${hold.at}`);
  return true;
}

/**
 * "Tentar de novo" on a held account (its appeal went through, say): whoever manages it lifts the hold of every login
 * of it, and the next turn tries it. Still held, that turn holds it again.
 */
export async function retryHeldAccount(
  deps: MachineAccountDeps,
  userId: string,
  orgId: string,
  machineId: string,
  accountId: string,
): Promise<MachineAccountView> {
  const { membership, machine } = await memberMachine(deps.db, userId, orgId, machineId);
  const account = await getListedAccount(deps.db, orgId, machine.id, accountId);
  if (!account) throw new NotFoundError("Account not found", "account.not_found");
  if (!managesAccount(account, accountPersonOf(userId, membership))) {
    throw new ForbiddenError("Only whoever manages this account can try it again", "account.not_owner");
  }
  if (!account.providerHold) return accountViewOf(deps.db, orgId, account, userId);
  const ids = (await sameLogins(deps.db, account)).map((r) => r.id);
  await deps.db
    .update(machineAccounts)
    .set({ providerHold: null, updatedAt: new Date() })
    .where(and(eq(machineAccounts.orgId, orgId), inArray(machineAccounts.id, ids)));
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: userId },
    action: "account.hold_cleared",
    target: { type: "machine_account", id: account.id },
    details: { machineId: machine.id, kind: account.kind },
  });
  await publishAccountsChanged(deps.pubsub, orgId, machine.id);
  return accountViewOf(deps.db, orgId, { ...account, providerHold: null }, userId);
}

/** One row of the organization's accounts, on that machine, whatever its status. */
export async function getMachineAccount(db: Executor, orgId: string, machineId: string, accountId: string) {
  if (!isAccountId(accountId)) return null;
  const [row] = await db
    .select()
    .from(machineAccounts)
    .where(
      and(
        eq(machineAccounts.orgId, orgId),
        eq(machineAccounts.machineId, machineId),
        eq(machineAccounts.id, accountId),
      ),
    );
  return row ?? null;
}

/** An account on that machine (not a sign-in in progress, not one being removed). */
export async function getListedAccount(db: Executor, orgId: string, machineId: string, accountId: string) {
  const row = await getMachineAccount(db, orgId, machineId, accountId);
  return row && LISTED_ACCOUNT_STATUSES.includes(row.status) ? row : null;
}

// ── Who may ─────────────────────────────────────────────────────────────────

/**
 * Who adds accounts to a computer: the person who connected it (other
 * people's sign-ins on someone's own computer would need their consent, and
 * outlive it), or any member on the workspace's own (the Cloud's, nobody's;
 * a server's own, recorded as its owner's but nobody's own computer).
 */
export const mayAddAccounts = (machine: Pick<MachineRow, "pairedByUserId" | "kind">, userId: string) =>
  machine.pairedByUserId === null || machine.kind === "host" || machine.pairedByUserId === userId;

/** A member and the machine of the organization. */
async function memberMachine(db: Database, userId: string, orgId: string, machineId: string) {
  const membership = await requirePermission(db, userId, orgId, "read");
  const machine = await getMachine(db, orgId, machineId);
  if (!machine) throw new NotFoundError("Computer not found", "machine.not_found");
  return { membership, machine };
}

/** The workspace's own computer updates by itself (`machine.updates_itself`): nobody is told to update it. */
const runnerOld = (machine: Pick<MachineRow, "name" | "kind" | "executors">) =>
  new ConflictError(
    `The agentes.chat program on ${machine.name} is too old for accounts. ${runnerUpdateWay(machine)}`,
    machine.kind === "managed" ? "machine.updates_itself" : "account.runner_old",
    { name: machine.name },
  );

/**
 * On a runner that knows accounts (`protocol`: and what is asked of it), and online now (one in standby woken for it):
 * the protocol it speaks.
 */
async function requireLive(deps: MachineAccountHubDeps, machine: MachineRow, protocol = ACCOUNTS_PROTOCOL) {
  if (machine.protocol < protocol) throw runnerOld(machine);
  const status = await requireAwakeForPerson(deps.hub, machine);
  if (status.protocol < protocol) throw runnerOld(machine);
  return status.protocol;
}

const loginIdOf = (loginId: string) => {
  if (!isAccountId(loginId)) throw new NotFoundError("Sign-in not found", "account.login_not_found");
  return loginId;
};

/** The sign-in `loginId` on the machine, when `userId` started it: nobody else sends its code, follows or stops it. */
async function ownSignIn(db: Database, userId: string, orgId: string, machineId: string, loginId: string) {
  const row = await getMachineAccount(db, orgId, machineId, loginIdOf(loginId));
  if (!row || row.status === "removing") throw new NotFoundError("Sign-in not found", "account.login_not_found");
  if (row.createdBy !== userId) {
    throw new ForbiddenError("Only the person who started this sign-in can go on with it", "account.not_owner");
  }
  return row;
}

// ── The page ────────────────────────────────────────────────────────────────

/**
 * `GET …/machines/{id}/accounts`: the person who connected it, an admin, or
 * anyone on a computer nobody connected. Emails only of the caller's own.
 * `canManage`: the caller adds accounts there, on a runner that knows them.
 */
export async function getMachineAccounts(
  deps: Pick<MachineAccountDeps, "db">,
  userId: string,
  orgId: string,
  machineId: string,
) {
  const { membership, machine } = await memberMachine(deps.db, userId, orgId, machineId);
  const adds = mayAddAccounts(machine, userId);
  if (!adds && !can(membership, "configure")) {
    throw new ForbiddenError(
      "Only an admin or the person who connected this computer can see its accounts",
      "machine.forbidden",
    );
  }
  const supported = machine.protocol >= ACCOUNTS_PROTOCOL;
  return {
    accounts: await listMachineAccounts(deps, orgId, machine.id, userId),
    canManage: adds && supported,
    supported,
  };
}

// ── Signing in (ADR 0041 §2, ADR 0059 §1) ───────────────────────────────────

/** Where a person makes a Cursor API key (Cursor's dashboard, API Keys; cursor.com/docs/cli/reference/authentication). */
export const CURSOR_KEYS_URL = "https://cursor.com/dashboard?tab=integrations";

/** Where a person makes an OpenCode key (its console, API Keys; opencode.ai/docs/zen). */
export const OPENCODE_KEYS_URL = "https://opencode.ai/console";

export interface AccountLoginView {
  loginId: string;
  kind: AccountKind;
  /** The provider's page (Claude's sign-in, Codex's device page, or where a plan's key is made). */
  url: string;
  /** A key account's coding plan, `cursor` for a Cursor API key, or `zen` for an OpenCode key. */
  provider?: PlanId | typeof CURSOR_KEY_PROVIDER | typeof OPENCODE_KEY_PROVIDER;
  /** Claude Code: the key the browser seals the pasted code to (raw P-256, base64). */
  publicKey?: string;
  /** Codex: the one-time code to type on its page. */
  userCode?: string;
  expiresAt: string;
}

const PUBLIC_KEY = /^[A-Za-z0-9+/=_-]{20,200}$/;
const USER_CODE = /^[A-Za-z0-9-]{4,20}$/;

/** A sign-in started from the app that didn't finish: its row goes (the runner removes its folder). */
async function dropSignIn(db: Executor, orgId: string, loginId: string) {
  await db
    .delete(machineAccounts)
    .where(
      and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, loginId), eq(machineAccounts.status, "signing_in")),
    );
}

/**
 * Starts the CLI's sign-in on the computer, in a new account folder named
 * `loginId`, as the caller's account from this moment on.
 */
export async function beginAccountLogin(
  deps: MachineAccountHubDeps,
  userId: string,
  orgId: string,
  machineId: string,
  kind: unknown,
  /** Sign in again to this account (signed out): same id, same folder, the agents that use it keep it. Its owner's. */
  accountId?: string,
  /** Claude Code: which account to sign in to, as the CLI's login hint. */
  email?: string,
  /** A coding plan's key account on Claude Code (protocol 20): the key comes next, sealed like a code. */
  provider?: string,
): Promise<AccountLoginView> {
  if (!isAccountKind(kind)) {
    throw new ValidationError(
      "Choose claude_code, codex, cursor, opencode, grok, antigravity or devin",
      "account.invalid_kind",
    );
  }
  if (email !== undefined && (kind !== "claude_code" || provider !== undefined || !isLoginEmail(email))) {
    throw new ValidationError("Use a plain email address, like ana@example.com", "account.invalid_email");
  }
  // A CLI's own API key: Cursor's (chosen), OpenCode's (its only sign-in).
  const cliKey =
    (kind === "cursor" && provider === CURSOR_KEY_PROVIDER) ||
    (kind === "opencode" && provider === OPENCODE_KEY_PROVIDER);
  // Not a key: Gemini Enterprise's sign-in (ADR 0143), kept as the account's provider.
  const enterprise = kind === "antigravity" && provider === GEMINI_ENTERPRISE_PROVIDER;
  if (provider !== undefined && !cliKey && !enterprise && (kind !== "claude_code" || !isPlanId(provider))) {
    throw new ValidationError("Choose one of the coding plans", "account.invalid_plan");
  }
  if (kind === "opencode" && !cliKey) {
    throw new ValidationError("OpenCode signs in with its API key", "account.invalid_plan");
  }
  const plan = planOf(provider);
  const { machine } = await memberMachine(deps.db, userId, orgId, machineId);
  // A CLI its runner won't run on this system would sign in and fail every turn.
  if (!brainRunsOn(kind, machine.os)) {
    throw new ConflictError(`${BRAIN_NAMES[kind]} doesn't run on ${machine.name}'s system yet.`, "account.system", {
      program: BRAIN_NAMES[kind],
      computer: machine.name,
    });
  }
  let existing: MachineAccountRow | null = null;
  if (accountId !== undefined) {
    existing = await getListedAccount(deps.db, orgId, machine.id, accountId);
    if (!existing || existing.kind !== kind || (existing.provider ?? undefined) !== provider) {
      throw new ValidationError("That account isn't on this computer", "account.invalid");
    }
    if (existing.createdBy !== userId) {
      throw new ForbiddenError("Only the account's owner can sign in to it again", "account.not_owner");
    }
  } else if (!mayAddAccounts(machine, userId)) {
    throw new ForbiddenError("Only the person who connected this computer can add accounts to it", "account.not_owner");
  }
  const protocol = await requireLive(
    deps,
    machine,
    kind === "cursor"
      ? machine.os === "windows"
        ? CLI_COPIES_PROTOCOL
        : CURSOR_PROTOCOL
      : kind === "antigravity"
        ? machine.os === "darwin"
          ? ANTIGRAVITY_MAC_PROTOCOL
          : machine.os === "windows"
            ? ANTIGRAVITY_WINDOWS_PROTOCOL
            : ANTIGRAVITY_PROTOCOL
        : kind === "grok"
          ? machine.os === "windows"
            ? GROK_WINDOWS_PROTOCOL
            : GROK_PROTOCOL
          : kind === "devin"
            ? DEVIN_PROTOCOL
            : kind === "opencode"
              ? OPENCODE_PROTOCOL
              : plan
                ? PLAN_KEYS_PROTOCOL
                : ACCOUNTS_PROTOCOL,
  );
  // On Windows the Antigravity CLI keeps its sign-in in the user's one Credential Manager (ADR 0143): a second
  // account would take the first one's place.
  if (kind === "antigravity" && machine.os === "windows" && accountId === undefined) {
    const [other] = await deps.db
      .select({ id: machineAccounts.id })
      .from(machineAccounts)
      .where(
        and(
          eq(machineAccounts.orgId, orgId),
          eq(machineAccounts.machineId, machine.id),
          eq(machineAccounts.kind, "antigravity"),
          inArray(machineAccounts.status, LISTED_ACCOUNT_STATUSES),
        ),
      )
      .limit(1);
    if (other) {
      throw new ConflictError(
        "On Windows a computer uses one Gemini account at a time. Remove the other Gemini account from this computer first.",
        "account.windows_one_gemini",
        { name: machine.name },
      );
    }
  }
  // Once for every agent of its owner there, where the runner can (protocol 29; ChatGPT's 38, Gemini's 58).
  const shared = protocol >= sharedSignInProtocol(kind) && sharedSignIn(kind, provider);
  const again = accountId !== undefined;
  // A Claude subscription sign-in for all agents (ADR 0150): a new one takes the policy's method once, kept on its
  // row; signing in again keeps the row's, whatever the policy says now (none known: the runner does as before).
  let method: ClaudeLoginMethod | undefined;
  let toToken = false;
  if (kind === "claude_code" && provider === undefined && (again || shared)) {
    const said = protocol >= CLAUDE_AUTH_PROTOCOL ? machine.executors?.claudeLoginMethods : undefined;
    // Only a system-mode runner offers setup-token alone (a single-user one refuses it), so believing it grants
    // nothing; the hub keeps a single-user machine's mode when its runner later moves to system mode.
    const system =
      machine.executors?.mode === "system" || (said?.includes("setup_token") === true && !said.includes("cli_login"));
    const kept = existing?.authMethod;
    // A one-agent login becoming one for all agents in system mode starts over the runner's way: its row's
    // cli_login was only read off its folder.
    const widens = system && shared && existing?.shared === false;
    method = again
      ? isClaudeLoginMethod(kept) && !widens
        ? kept
        : undefined
      : claudeAuthMethodFor(await claudeAuthPolicy(deps.db), orgId, system);
    const offered = claudeLoginMethodsOf(said, system);
    if (!again && method === "cli_login" && !offered.includes("cli_login")) {
      if (!offered.includes("setup_token")) {
        throw new ConflictError(
          "This computer can't connect Claude this way yet. Update the agentes.chat program on it, or use an API key.",
          "account.method_unsupported",
          { name: machine.name },
        );
      }
      // Not ready for it here yet (a self-check pending or failing, a runner from before): this one sign-in takes the
      // token its runner makes, kept on its row, rather than stopping the person. Reported, so a computer that stays
      // that way is seen.
      method = "setup_token";
      deps.log?.error("Claude sign-in used a setup token: the computer doesn't offer Claude's own login yet", {
        orgId,
        machineId: machine.id,
        protocol,
        reason: machine.executors?.claudeLoginBlocked ?? "pending",
      });
    }
    // Signing in again on Claude's own login while the computer doesn't offer it. A runner that can't switch to a
    // token is told to update. One that can switches only a login already signed out: a working one stays as it is,
    // and its runner waits for a check that is settling or says why it can't run (`claude_login_*` below).
    if (
      again &&
      method === "cli_login" &&
      system &&
      shared &&
      !offered.includes("cli_login") &&
      protocol >= CLAUDE_AUTH_PROTOCOL
    ) {
      if (protocol < CLAUDE_RELOGIN_TOKEN_PROTOCOL) {
        throw new ConflictError(
          "This computer can't connect Claude this way yet. Update the agentes.chat program on it, or use an API key.",
          "account.method_unsupported",
          { name: machine.name },
        );
      }
      if (existing?.status === "signed_out" && offered.includes("setup_token")) {
        method = "setup_token";
        toToken = true;
        deps.log?.error("Claude sign-in again used a setup token: the computer doesn't offer Claude's own login now", {
          orgId,
          machineId: machine.id,
          protocol,
          reason: machine.executors?.claudeLoginBlocked ?? "pending",
        });
      }
    }
  }
  // How it signs in, where nothing else can happen: a key, or a CLI's own sign-in.
  const authMethod: AuthMethod = plan || cliKey ? "api_key" : (method ?? "cli_login");
  const loginId = again ? accountId : crypto.randomUUID();
  const expiresAt = new Date(Date.now() + ACCOUNT_LOGIN_TTL_MS).toISOString();
  if (!again) {
    await deps.db.insert(machineAccounts).values({
      id: loginId,
      orgId,
      machineId: machine.id,
      kind,
      label: defaultAccountLabel(kind, [], provider),
      status: "signing_in",
      createdBy: userId,
      provider: plan || cliKey || enterprise ? provider : null,
      authMethod,
    });
  }
  const fail = async () => {
    await deps.hub.call(machine.id, { op: "account", action: "cancel", loginId }).catch(() => undefined);
    if (!again) await dropSignIn(deps.db, orgId, loginId);
  };
  let reply: MachineReplies["account"];
  try {
    reply = await deps.hub.call(machine.id, {
      op: "account",
      action: "begin",
      kind,
      loginId,
      ...(again ? { again: true } : {}),
      ...(email ? { email } : {}),
      ...(plan || cliKey || enterprise ? { provider } : {}),
      ...(shared ? { shared: true } : {}),
      ...(method && protocol >= CLAUDE_AUTH_PROTOCOL ? { method } : {}),
    });
  } catch (error) {
    await fail();
    // Claude's own login for all agents the computer can't run: its check still settling, or off or failing. A new
    // sign-in tried again in a while takes a token by itself once the computer stops offering that login.
    if (error instanceof MachineRequestError && sharedLoginRefused(error.code, error.message)) {
      const off = again && !sharedLoginStarting(error.code, error.message);
      const code = off ? "account.claude_login_off" : "account.claude_login_starting";
      throw new ConflictError(error.message, code, { computer: machine.name });
    }
    // Its CLI is missing there, couldn't be fetched or gave no link: the person reads which, and the server's log too.
    const why = error instanceof MachineRequestError ? signInRefusal(error.code, error.message) : null;
    if (why) {
      deps.log?.warn("account sign-in didn't start on the computer", { orgId, machineId: machine.id, kind, why });
      throw new ConflictError((error as Error).message, SIGN_IN_REFUSED[why], {
        program: BRAIN_NAMES[kind],
        computer: machine.name,
      });
    }
    throw error;
  }
  if (toToken) {
    await deps.db
      .update(machineAccounts)
      .set({ authMethod: "setup_token" })
      .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, loginId)));
  }
  const publicKey =
    typeof reply.publicKey === "string" && PUBLIC_KEY.test(reply.publicKey) ? reply.publicKey : undefined;
  if (plan && isPlanId(provider)) {
    // A plan's key: nothing signs in on the computer; the person makes the key on the plan's own page.
    if (!publicKey) {
      await fail();
      throw new ConflictError("The computer couldn't start the sign-in", "account.begin_failed", {
        name: machine.name,
      });
    }
    return { loginId, kind, url: plan.site, provider, publicKey, expiresAt };
  }
  if (cliKey) {
    // A Cursor or OpenCode API key: made on its own site, sealed to the computer like a plan's key.
    if (!publicKey) {
      await fail();
      throw new ConflictError("The computer couldn't start the sign-in", "account.begin_failed", {
        name: machine.name,
      });
    }
    return kind === "opencode"
      ? { loginId, kind, url: OPENCODE_KEYS_URL, provider: OPENCODE_KEY_PROVIDER, publicKey, expiresAt }
      : { loginId, kind, url: CURSOR_KEYS_URL, provider: CURSOR_KEY_PROVIDER, publicKey, expiresAt };
  }
  // Only a provider page the person can open: never another scheme.
  let url: URL | null = null;
  try {
    url = reply.url ? new URL(reply.url) : null;
  } catch {
    url = null;
  }
  if (url?.protocol !== "https:") {
    await fail();
    throw new ConflictError("The computer couldn't start the sign-in", "account.begin_failed", { name: machine.name });
  }
  const userCode = typeof reply.userCode === "string" && USER_CODE.test(reply.userCode) ? reply.userCode : undefined;
  return {
    loginId,
    kind,
    url: reply.url as string,
    ...(publicKey ? { publicKey } : {}),
    ...(userCode ? { userCode } : {}),
    expiresAt,
  };
}

/** The Claude code the person pasted, sealed in their browser to the computer's key; relayed, never kept. */
export async function sendAccountLoginCode(
  deps: MachineAccountHubDeps,
  userId: string,
  orgId: string,
  machineId: string,
  loginId: string,
  rawBox: unknown,
) {
  const box = parseSecretBox(rawBox);
  if (!box) throw new ValidationError("The sealed code is malformed", "account.invalid_code");
  const { machine } = await memberMachine(deps.db, userId, orgId, machineId);
  const row = await ownSignIn(deps.db, userId, orgId, machine.id, loginId);
  await requireLive(deps, machine);
  await deps.hub.call(machine.id, {
    op: "account",
    action: "code",
    loginId: row.id,
    aad: accountCodeAad(row.id, orgId),
    box,
  });
}

export interface AccountLoginStatus {
  state: AccountLoginState;
  account?: MachineAccountView;
  /** `failed`: why, for people. */
  error?: string;
  /** `failed` or `expired` on the computer: why, as a code (an older runner sends none). */
  code?: AccountLoginFailure;
  /** With `code`: what the CLI itself said, credentials masked. */
  message?: string;
  /**
   * `failed`: the account that signed in is one the person already has on this computer (a new sign-in is removed
   * there): its name, and the account itself, theirs to think with instead.
   */
  duplicate?: { label: string; account: MachineAccountView };
  /** `failed`: signing in again came back as another account, this email; the account stays signed out. */
  signedInAs?: string;
}

const LOGIN_STATES: readonly AccountLoginState[] = ["waiting", "done", "failed", "expired"];

/** Where a sign-in is; once done, the account is stored (named by `defaultAccountLabel`) and returned. */
export async function accountLoginStatus(
  deps: MachineAccountHubDeps,
  userId: string,
  orgId: string,
  machineId: string,
  loginId: string,
): Promise<AccountLoginStatus> {
  const { machine } = await memberMachine(deps.db, userId, orgId, machineId);
  const row = await ownSignIn(deps.db, userId, orgId, machine.id, loginId);
  await requireLive(deps, machine);
  const reply = await deps.hub.call(machine.id, { op: "account", action: "status", loginId: row.id });
  const state: AccountLoginState = LOGIN_STATES.includes(reply.state as AccountLoginState)
    ? (reply.state as AccountLoginState)
    : "failed";
  const said = (v: unknown) => (typeof v === "string" ? scrubSignIns(v, "••••").text.slice(0, 300) : undefined);
  const error = said(reply.error);
  if (state === "waiting") return { state };
  if (state !== "done") {
    const code = isAccountLoginFailure(reply.code) ? reply.code : undefined;
    const message = code ? said(reply.message) : undefined;
    if (code && code !== "canceled") {
      const kind = kindOf(row);
      const fields = { orgId, userId, machineId: machine.id, accountKind: kind, code, message };
      if (state === "failed") {
        deps.log?.error("account sign-in failed on the computer", {
          ...fields,
          error: new Error(`${kind} sign-in failed: ${code}${message ? `: ${message}` : ""}`),
        });
      } else deps.log?.warn("account sign-in expired on the computer", fields);
    }
    // The runner removed the folder of a new sign-in that ended without signing in.
    await dropSignIn(deps.db, orgId, row.id);
    return {
      state,
      ...(state === "failed" && error ? { error } : {}),
      ...(code ? { code } : {}),
      ...(message ? { message } : {}),
    };
  }
  const [info] = parseAccounts(reply.account ? [reply.account] : []);
  if (!info) {
    return { state: "failed", error: "The computer didn't say which account signed in." };
  }
  if (info.id !== row.id) return { state: "failed", error: "The computer reported another account." };
  const settled = await deps.db.transaction((tx) => settleAccount(tx, orgId, machine, info, true));
  forgetAgents(orgId, settled.released);
  await wakeAgentsBrainWaits(deps, orgId, settled.released);
  if (settled.row && signedInAgain(row, settled.row)) await resumeSignedInWaits(deps, settled.row);
  if (settled.other) {
    if (settled.changed) await publishAccountsChanged(deps.pubsub, orgId, machine.id);
    const { email, duplicate } = settled.other;
    return {
      state: "failed",
      error: "That's another account. This one stays signed out.",
      ...(email ? { signedInAs: email } : {}),
      ...(duplicate
        ? {
            duplicate: {
              label: accountDisplayName({ ...duplicate, ownerId: duplicate.createdBy }, userId),
              account: await accountViewOf(deps.db, orgId, duplicate, userId),
            },
          }
        : {}),
    };
  }
  if (settled.duplicate) {
    await removeOnComputer(deps, orgId, machine.id, [{ kind: info.kind, id: info.id }]);
    if (settled.changed) await publishAccountsChanged(deps.pubsub, orgId, machine.id);
    const label = accountDisplayName({ ...settled.duplicate, ownerId: settled.duplicate.createdBy }, userId);
    return {
      state: "failed",
      error: `That account is already on this computer (${label}).`,
      duplicate: {
        label,
        account: await accountViewOf(deps.db, orgId, settled.duplicate, userId),
      },
    };
  }
  if (!settled.row || !LISTED_ACCOUNT_STATUSES.includes(settled.row.status)) {
    return { state: "failed", error: "The account was removed from this computer." };
  }
  // A new key: what the plan refused the old one (a model switched off, its region) is asked again.
  if (settled.row.usage?.models) {
    await deps.db
      .update(schema.machineAccounts)
      .set({ usage: sql`${schema.machineAccounts.usage} #- '{models}'` })
      .where(and(eq(schema.machineAccounts.orgId, orgId), eq(schema.machineAccounts.id, settled.row.id)));
  }
  if (settled.changed || settled.row.usage?.models) await publishAccountsChanged(deps.pubsub, orgId, machine.id);
  await accountNearLimit(deps, settled.row, row.usage);
  // Whoever signed in looks at the account next: its limits are read now, not at its first turn.
  if (USAGE_PROBE_KINDS.includes(info.kind)) void askUsage(deps, machine.id, [info.id]).catch(() => undefined);
  return { state, account: await accountViewOf(deps.db, orgId, settled.row, userId) };
}

/**
 * `POST …/accounts/{id}/use-signed-in` ("Usar esta conta para os agentes"): signing in again came back as another
 * account (`AccountLoginStatus.signedInAs`, `email`), and its owner keeps that one for the account's agents. Where they
 * already have it here made for all agents, the agents move there and this one is removed (its folder holds a second
 * copy); else this one becomes that account. The computer must still have `email` signed in there. Audited
 * (`account.replaced`).
 */
export async function keepSignedInAccount(
  deps: MachineAccountHubDeps,
  userId: string,
  orgId: string,
  machineId: string,
  accountId: string,
  email: unknown,
): Promise<MachineAccountView> {
  if (!isLoginEmail(email)) throw new ValidationError("The account's email is malformed", "account.invalid");
  const { machine } = await memberMachine(deps.db, userId, orgId, machineId);
  const row = await getListedAccount(deps.db, orgId, machine.id, accountId);
  if (!row) throw new NotFoundError("Account not found", "account.not_found");
  if (row.createdBy !== userId) {
    throw new ForbiddenError("Only the account's owner can sign in to it again", "account.not_owner");
  }
  await requireLive(deps, machine);
  const reply = await deps.hub.call(machine.id, { op: "account", action: "list" });
  const info = parseAccounts(reply.accounts ?? []).find((a) => a.id === row.id && a.kind === row.kind);
  if (!info?.loggedIn || info.email?.toLowerCase() !== email.toLowerCase()) {
    throw new ConflictError(`${email} isn't signed in there anymore. Sign in again.`, "account.signed_in_as_gone", {
      email,
    });
  }
  const identity = { email: info.email, keyHint: info.keyHint ?? null, providerOrgId: info.providerOrgId ?? null };
  const duplicate = await duplicateOf(deps.db, row, identity, row.shared);
  const now = new Date();
  const { kept, agentIds } = await deps.db.transaction(async (tx) => {
    if (duplicate) {
      // Only the agents the copy serves (its own "Usar em agentes"); the others are released as on any removal.
      const serves = sql`exists (select 1 from ${machineAccounts} where ${machineAccounts.orgId} = ${orgId}
        and ${machineAccounts.id} = ${duplicate.id} and ${accountServesSql(sql`"agents"."owner_user_id"`)})`;
      const moved = await tx
        .update(agents)
        .set({ brainAccountId: duplicate.id, updatedAt: now })
        .where(and(eq(agents.orgId, orgId), eq(agents.brainAccountId, row.id), serves))
        .returning({ id: agents.id });
      const released = await tombstone(tx, orgId, [row.id], now);
      return { kept: duplicate, agentIds: [...moved.map((a) => a.id), ...released] };
    }
    const [fresh] = await tx
      .update(machineAccounts)
      .set({
        email: info.email,
        plan: info.plan ?? null,
        keyHint: info.keyHint ?? null,
        ...reportedState(info, row),
        status: "active",
        shared: info.shared === true,
        usage: null,
        updatedAt: now,
      })
      .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, row.id)))
      .returning();
    const using = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.brainAccountId, row.id)));
    const released = await unshare(tx, orgId, row, info.shared === true, now);
    return { kept: fresh ?? row, agentIds: [...new Set([...using.map((a) => a.id), ...released])] };
  });
  forgetAgents(orgId, agentIds);
  await wakeAgentsBrainWaits(deps, orgId, agentIds);
  await resumeSignedInWaits(deps, kept);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: userId },
    action: "account.replaced",
    target: { type: "machine_account", id: row.id },
    details: { machineId: machine.id, kind: row.kind, by: kept.id, agents: agentIds },
  });
  await publishAccountsChanged(deps.pubsub, orgId, machine.id);
  if (duplicate) await removeOnComputer(deps, orgId, machine.id, [{ kind: kindOf(row), id: row.id }]);
  return accountViewOf(deps.db, orgId, kept, userId);
}

/**
 * Stops a sign-in (the runner kills the CLI and removes its folder). The row
 * stays until the runner's list goes without it: a sign-in that finished just
 * before is still reported, and is still this person's.
 */
export async function cancelAccountLogin(
  deps: MachineAccountHubDeps,
  userId: string,
  orgId: string,
  machineId: string,
  loginId: string,
) {
  const { machine } = await memberMachine(deps.db, userId, orgId, machineId);
  const row = await ownSignIn(deps.db, userId, orgId, machine.id, loginId);
  await requireLive(deps, machine);
  await deps.hub.call(machine.id, { op: "account", action: "cancel", loginId: row.id });
}

// ── Naming and removing ─────────────────────────────────────────────────────

export const cleanAccountLabel = (label: unknown) =>
  typeof label === "string"
    ? label
        .replace(/[\p{Cc}]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
    : "";

/**
 * What people call it (1 to 40 characters): its owner only, for every login of the account on that computer
 * (one per agent, `sameAccountWhere`). Works with the computer offline. Audited per login.
 */
export async function renameMachineAccount(
  deps: MachineAccountDeps,
  userId: string,
  orgId: string,
  machineId: string,
  accountId: string,
  rawLabel: unknown,
): Promise<MachineAccountView> {
  const label = cleanAccountLabel(rawLabel);
  if (!label || label.length > MACHINE_ACCOUNT_LIMITS.labelChars) {
    throw new ValidationError("Give the account a name of up to 40 characters", "account.invalid_label");
  }
  const { membership, machine } = await memberMachine(deps.db, userId, orgId, machineId);
  const account = await getListedAccount(deps.db, orgId, machine.id, accountId);
  if (!account) throw new NotFoundError("Account not found", "account.not_found");
  if (!managesAccount(account, accountPersonOf(userId, membership))) {
    throw new ForbiddenError("Only whoever manages this account can rename it", "account.not_owner");
  }
  const logins = await sameLogins(deps.db, account);
  const renamed = logins.filter((r) => r.label !== label || !r.named);
  if (renamed.length === 0) return accountViewOf(deps.db, orgId, account, userId);
  await deps.db
    .update(machineAccounts)
    .set({ label, named: true, updatedAt: new Date() })
    .where(
      and(
        eq(machineAccounts.orgId, orgId),
        inArray(
          machineAccounts.id,
          renamed.map((r) => r.id),
        ),
      ),
    );
  for (const r of renamed) {
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "account.renamed",
      target: { type: "machine_account", id: r.id },
      details: { machineId: machine.id, from: r.label, to: label },
    });
  }
  await publishAccountsChanged(deps.pubsub, orgId, machine.id);
  return accountViewOf(deps.db, orgId, { ...account, label, named: true }, userId);
}

/**
 * Removes an account (ADR 0041 §7, ADR 0059 §1): its owner, the computer's
 * pairer, or an admin when the computer or the account has no person. The
 * agents that used it are released now (`releaseAgents`); the runner
 * signs the CLI out there and deletes the folder now, or at its next hello
 * when the computer is off, and the row goes then. Audited.
 */
export async function removeMachineAccount(
  deps: MachineAccountHubDeps,
  userId: string,
  orgId: string,
  machineId: string,
  accountId: string,
) {
  const { membership, machine } = await memberMachine(deps.db, userId, orgId, machineId);
  const account = await getListedAccount(deps.db, orgId, machine.id, accountId);
  if (!account) throw new NotFoundError("Account not found", "account.not_found");
  const allowed =
    managesAccount(account, accountPersonOf(userId, membership)) ||
    machine.pairedByUserId === userId ||
    (can(membership, "configure") && (machine.pairedByUserId === null || account.createdBy === null));
  if (!allowed) {
    throw new ForbiddenError(
      "Only the account's owner or the person who connected this computer can remove it",
      "account.not_owner",
    );
  }
  const released = await deps.db.transaction((tx) => tombstone(tx, orgId, [account.id]));
  forgetAgents(orgId, released);
  await wakeAgentsBrainWaits(deps, orgId, [...released, ...(await agentsWaitingOn(deps.db, orgId, [account.id]))]);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: userId },
    action: "account.removed",
    target: { type: "machine_account", id: account.id },
    details: { machineId: machine.id, kind: account.kind, agents: released },
  });
  await publishAccountsChanged(deps.pubsub, orgId, machine.id);
  await removeOnComputer(deps, orgId, machine.id, [{ kind: kindOf(account), id: account.id }]);
}

// ── People who leave ────────────────────────────────────────────────────────

export interface ReleasedAccounts {
  /** The machines with new tombstones, by organization. */
  machines: { orgId: string; machineId: string }[];
  /** The agents released, by organization. */
  agents: { orgId: string; agentIds: string[] }[];
}

/**
 * A person left `orgId`, or deleted their account (`orgId` null: every
 * organization): their accounts become tombstones, never anyone else's, and
 * the agents that thought with them are released. Runs in the caller's
 * transaction; `announceReleasedAccounts` afterwards.
 */
export async function releaseMemberAccounts(
  db: Executor,
  userId: string,
  orgId: string | null,
): Promise<ReleasedAccounts> {
  const now = new Date();
  const rows = await db
    .update(machineAccounts)
    .set({ status: "removing", updatedAt: now })
    .where(
      and(
        eq(machineAccounts.createdBy, userId),
        ne(machineAccounts.status, "removing"),
        orgId ? eq(machineAccounts.orgId, orgId) : undefined,
      ),
    )
    .returning({ orgId: machineAccounts.orgId, id: machineAccounts.id, machineId: machineAccounts.machineId });
  const out: ReleasedAccounts = { machines: [], agents: [] };
  for (const org of new Set(rows.map((r) => r.orgId))) {
    const mine = rows.filter((r) => r.orgId === org);
    const ids = mine.map((r) => r.id);
    // What waited on their plans goes on too (`agentsWaitingOn`), not only the agents that pointed at them.
    const released = await releaseAgents(db, org, ids, now);
    out.agents.push({ orgId: org, agentIds: [...new Set([...released, ...(await agentsWaitingOn(db, org, ids))])] });
    for (const machineId of new Set(mine.map((r) => r.machineId))) out.machines.push({ orgId: org, machineId });
  }
  return out;
}

/**
 * A workspace is about to be deleted: every account on its computers becomes a tombstone (ADR 0059 §1), and the
 * machines are every one holding a tombstone of it, older ones included. Runs in the caller's transaction;
 * `announceReleasedAccounts` afterwards.
 */
export async function releaseOrgAccounts(db: Executor, orgId: string): Promise<ReleasedAccounts> {
  const live = await db
    .select({ id: machineAccounts.id })
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, orgId), ne(machineAccounts.status, "removing")));
  const agentIds = await tombstone(
    db,
    orgId,
    live.map((r) => r.id),
  );
  const held = await db
    .selectDistinct({ machineId: machineAccounts.machineId })
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.status, "removing")));
  return { machines: held.map((m) => ({ orgId, machineId: m.machineId })), agents: [{ orgId, agentIds }] };
}

/**
 * An agent is being deleted (ADR 0082): its login (the account it thinks with, which serves only it) becomes a
 * tombstone like one a person removes; the account's other logins stay with their agents, and so does a login made
 * for all of its owner's agents (`shared`), which serves no agent alone. Runs in the caller's transaction;
 * `announceReleasedAccounts` afterwards.
 */
export async function releaseAgentLogin(db: Executor, orgId: string, agentId: string): Promise<ReleasedAccounts> {
  const [login] = await db
    .select({ id: machineAccounts.id, machineId: machineAccounts.machineId, shared: machineAccounts.shared })
    .from(agents)
    .innerJoin(
      machineAccounts,
      and(eq(machineAccounts.orgId, agents.orgId), eq(machineAccounts.id, agents.brainAccountId)),
    )
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId), ne(machineAccounts.status, "removing")));
  if (!login || login.shared) return { machines: [], agents: [] };
  // An archived agent's login may have been given to a live agent since (one agent per login counts only those
  // not archived): it stays that agent's.
  const [live] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, orgId),
        eq(agents.brainAccountId, login.id),
        ne(agents.id, agentId),
        isNull(agents.archivedAt),
      ),
    );
  if (live) return { machines: [], agents: [] };
  const agentIds = await tombstone(db, orgId, [login.id]);
  return { machines: [{ orgId, machineId: login.machineId }], agents: [{ orgId, agentIds }] };
}

/**
 * After `releaseMemberAccounts`, `releaseOrgAccounts` or `releaseAgentLogin`: pages refetch, and the replica holding
 * each machine's runner removes them.
 */
export async function announceReleasedAccounts(
  deps: { db: Database; pubsub?: PubSub },
  released: ReleasedAccounts,
  /** false: the agents or the workspace are being deleted, nothing of theirs is left to answer. */
  options: { wakeWaits?: boolean } = {},
) {
  const { pubsub } = deps;
  for (const a of released.agents) {
    forgetAgents(a.orgId, a.agentIds);
    if (options.wakeWaits !== false) await wakeAgentsBrainWaits(deps, a.orgId, a.agentIds);
  }
  for (const m of released.machines) {
    await publishAccountsChanged(pubsub, m.orgId, m.machineId);
    await pubsub
      ?.publish(MACHINE_CONTROL_TOPIC, { type: "machine.accounts", machineId: m.machineId })
      .catch(() => undefined);
  }
}
