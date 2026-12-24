import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { type SetupBefore, setupBefore } from "../agent-setup";
import { type AiStatusDeps, shownAiState } from "../ai-status";
import { ownsOrManagesAgent } from "../audience";
import { recordAudit } from "../audit";
import { caches } from "../cache";
import { NotFoundError, ValidationError } from "../errors";
import { forgetAgents, LISTED_ACCOUNT_STATUSES, releaseAgents, sameLogins } from "../machine-accounts";
import { publishMachineAgentsChanged } from "../machines";
import { requirePermission } from "../organizations";
import { wakeAgentsBrainWaits } from "../usage-pause";
import { accountDisplayName, accountNameColumns } from "./name";
import { accountRights } from "./permissions";
import { accountPersonOf } from "./serves";

const { agents, machineAccounts } = schema;

/*
 * An account's "Agentes" (ADR 0059, addendum 2026-12-08): the agents taken off an account go where they would if it
 * were removed (`releaseAgents` with `next`), and a preview says where before anything changes. Agents put on it go
 * through `applyAgentSetup`, by each agent's own rules.
 */

/** At most this many agents in one call. */
export const RELEASE_AGENTS_MAX = 200;

/**
 * Where an agent taken off an account thinks then: another account, its computer's own sign-in, or the API. `none`:
 * with nothing, that sign-in out or no key there (asked only where the caller has the AI's state, `ai`).
 */
export type AccountReleaseTo =
  | { kind: "account"; accountId: string; name: string }
  | { kind: "own" }
  | { kind: "api" }
  | { kind: "none" };

export interface AccountReleaseResult {
  agentId: string;
  /** `moved`: off the account (in a preview, would be); `skipped`: it stays, for `reason`. */
  status: "moved" | "skipped";
  /** `not_allowed`: the caller neither manages the account nor owns or manages the agent. */
  reason?: "not_allowed" | "not_on_account";
  to?: AccountReleaseTo;
  /** Moved (not a preview): what it thought with before, as a setup that puts it back (`applyAgentSetup`). */
  before?: SetupBefore;
}

class PreviewOnly extends Error {}

/**
 * Takes agents off an account (every login of it): whoever manages the account takes any agent off it, anyone else
 * only the agents they own or manage. `preview`: what would happen, rolled back.
 */
export async function releaseAccountAgents(
  deps: { db: Database; pubsub?: PubSub; ai?: Omit<AiStatusDeps, "db"> },
  userId: string,
  orgId: string,
  accountId: string,
  input: { agentIds: readonly string[]; preview?: boolean },
): Promise<AccountReleaseResult[]> {
  const membership = await requirePermission(deps.db, userId, orgId, "read");
  const ids = [...new Set(input.agentIds)];
  if (ids.length > RELEASE_AGENTS_MAX) {
    throw new ValidationError(`At most ${RELEASE_AGENTS_MAX} agents`, "setup.invalid");
  }
  const [row] = await deps.db
    .select()
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId)));
  if (!row || !LISTED_ACCOUNT_STATUSES.includes(row.status)) {
    throw new NotFoundError("Account not found", "account.not_found");
  }
  const logins = (await sameLogins(deps.db, row)).map((l) => l.id);
  const manages = accountRights(row, accountPersonOf(userId, membership), true).canManage;
  const rows = ids.length
    ? await deps.db
        .select()
        .from(agents)
        .where(and(eq(agents.orgId, orgId), inArray(agents.id, ids), isNull(agents.archivedAt)))
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const results = new Map<string, AccountReleaseResult>();
  const going: string[] = [];
  for (const id of ids) {
    const t = byId.get(id);
    if (!t?.brainAccountId || !logins.includes(t.brainAccountId)) {
      results.set(id, { agentId: id, status: "skipped", reason: "not_on_account" });
    } else if (!manages && !ownsOrManagesAgent(t, userId, membership)) {
      results.set(id, { agentId: id, status: "skipped", reason: "not_allowed" });
    } else going.push(id);
  }
  let moved: string[] = [];
  try {
    await deps.db.transaction(async (tx) => {
      // A preview gives up on a row someone else holds rather than keep the others locked while it waits.
      if (input.preview) await tx.execute(sql`set local lock_timeout = '1s'`);
      moved = going.length ? await releaseAgents(tx, orgId, logins, new Date(), going, { next: true }) : [];
      const after = moved.length
        ? await tx
            .select({ id: agents.id, brain: agents.brain, account: agents.brainAccountId })
            .from(agents)
            .where(and(eq(agents.orgId, orgId), inArray(agents.id, moved)))
        : [];
      const nextIds = [...new Set(after.flatMap((a) => (a.account ? [a.account] : [])))];
      const names = nextIds.length
        ? await tx
            .select({ id: machineAccounts.id, ...accountNameColumns })
            .from(machineAccounts)
            .where(and(eq(machineAccounts.orgId, orgId), inArray(machineAccounts.id, nextIds)))
        : [];
      const nameOf = new Map(names.map((n) => [n.id, accountDisplayName(n, userId)]));
      for (const a of after) {
        const to: AccountReleaseTo = a.account
          ? { kind: "account", accountId: a.account, name: nameOf.get(a.account) ?? "" }
          : a.brain === "model"
            ? { kind: "api" }
            : { kind: "own" };
        const was = byId.get(a.id);
        const before = was && !input.preview ? setupBefore(was, null) : null;
        results.set(a.id, { agentId: a.id, status: "moved", to, ...(before ? { before } : {}) });
        if (input.preview) continue;
        await recordAudit(tx, {
          orgId,
          actor: { type: "person", id: userId },
          action: "agent.brain",
          target: { type: "agent", id: a.id },
          details: {
            from: { brain: was?.brain ?? null, account: was?.brainAccountId ?? null },
            to: { brain: a.brain, account: a.account },
            via: "account",
          },
        });
      }
      if (input.preview) throw new PreviewOnly();
    });
  } catch (error) {
    if (!(error instanceof PreviewOnly)) throw error;
  }
  const { ai } = deps;
  if (ai) {
    await Promise.all(
      [...results.values()].map(async (r) => {
        const was = byId.get(r.agentId);
        if (!was || !r.to || r.to.kind === "account") return;
        const left = { ...was, brain: r.to.kind === "api" ? "model" : was.brain, brainAccountId: null };
        if ((await shownAiState({ db: deps.db, ...ai }, left)).state === "no_ai") r.to = { kind: "none" };
      }),
    );
  }
  if (!input.preview && moved.length > 0) {
    forgetAgents(orgId, moved);
    caches.agents.delete(`${orgId}:team`);
    await wakeAgentsBrainWaits(deps, orgId, moved);
    await publishMachineAgentsChanged(deps.pubsub, orgId);
  }
  return ids.flatMap((id) => results.get(id) ?? []);
}
