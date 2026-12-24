import { type BrainSpeed, isBrainSpeed, type PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { AUTO_MODEL, type ContextLimit, isAutoModel, isContextLimit, parseCustomModel } from "@agenteschat/providers";
import { type CodingPlan, isClaudeListedName, planOf } from "@agenteschat/providers/plans";
import {
  type Agent,
  type AgentInput,
  rememberAgentSetup,
  setupOfAgent,
  updateAgent,
  validateAgentFields,
} from "./agents";
import { accountServes } from "./ai-accounts/serves";
import { answersOthers, audienceOf, managesAgent, ownsAgent } from "./audience";
import { recordAudit } from "./audit";
import {
  type AgentBrainInput,
  type BrainEffortSetting,
  brainModelLabel,
  brainOf,
  brainOptions,
  CLAUDE_CODE_MODELS,
  defaultBrainModel,
  isBrainEffortSetting,
  isBrainKind,
  normalizeBrainModel,
  planPersonOf,
  setAgentBrain,
} from "./brain-settings";
import { planIsOwners } from "./brains/select";
import { type BrainKind, isComputerBrain } from "./brains/types";
import { caches } from "./cache";
import { defaultCredentialId, modelInfoFor, usableCredentialRow } from "./credentials";
import { ValidationError } from "./errors";
import { publishOrgEvent } from "./events";
import {
  type AccountNameRow,
  accountDisplayName,
  accountNameColumns,
  defaultAccountLabel,
  listMachineAccounts,
  type MachineAccountView,
} from "./machine-accounts";
import { computerTargetRefusal, getMachine, shownOnline } from "./machines";
import { setAgentMissionApproval } from "./mission-settings";
import {
  agentMissionApproval,
  type CommandApproval,
  DEFAULT_MISSION_COMMAND_APPROVAL,
  isCommandApproval,
} from "./missions";
import { requirePermission } from "./organizations";

/*
 * One agent's "Quem pensa" and its Autonomia on others (ADR 0094): "Usar em outros agentes" applies them to each agent
 * picked, by that agent's own rules (who may change it, whose plan thinks for it), and says why the others can't take
 * them. The last one saved or used on others is what new agents start with (`rememberAgentSetup`).
 */

/** At most this many agents in one call. */
export const SETUP_AGENTS_MAX = 200;

/**
 * A setup as "Quem pensa" chose it; `onlyOwner` ("Atende outras pessoas" off) only where it moves onto the plan;
 * `autonomy`, the agent's Autonomia, goes with it (left out, each agent keeps its own).
 */
export interface AgentSetupInput {
  brain?: unknown;
  model?: unknown;
  key?: unknown;
  machineId?: unknown;
  account?: unknown;
  effort?: unknown;
  speed?: unknown;
  contextTokens?: unknown;
  onlyOwner?: unknown;
  autonomy?: unknown;
  /** An undo: the agent goes back to having no computer (`SetupBefore`). */
  noComputer?: unknown;
  /**
   * "Quem usa esta IA?": only the account or the key changes. Each agent keeps its model, effort, speed and context,
   * its model only where the new one runs it (as one agent's own switch does); the setup's are for the others.
   */
  accountOnly?: unknown;
}

/** `speed` goes to the agents picked, never into what new agents start with: Fast is off until someone turns it on. */
type Setup = schema.AgentSetup & {
  onlyOwner?: boolean;
  autonomy?: CommandApproval;
  speed?: BrainSpeed;
  noComputer?: true;
  accountOnly?: true;
};

/** Why an agent can't take the setup. */
export type SetupReason =
  /** Neither an admin nor its owner. */
  | "not_allowed"
  /** Its API model or key: only admins change them. */
  | "admins_only"
  /** The plan doesn't serve the agent's owner ("Usar em agentes", ADR 0059 §3; `params.owner`: whose plan, when not the caller's). */
  | "account_owner"
  /** That account's sign-in thinks for one agent, another one (`params.agent`). */
  | "account_single"
  /** It works on another computer (`params.computer`), or on none and the person can't give it this one. */
  | "other_computer"
  /** It keeps its own plan, which lacks the model (`params.plan`, `params.model`). */
  | "model_missing"
  | "failed";

export interface SetupResult {
  agentId: string;
  /** Its AI: `applied` (in a preview, would be); `same`: it already thinks this way; `skipped`: it can't take it. */
  status: "applied" | "same" | "skipped";
  /** It takes the rest with the account it has (another person's plan): its name, null for its computer's own. */
  keeps?: { account: string | null };
  /** It had no computer: it works on the account's from now on (in a preview, would). */
  computer?: { id: string; name: string };
  reason?: SetupReason;
  params?: Record<string, string>;
  /** Its Autonomia changes (in a preview, would), whatever its AI does. */
  autonomy?: { from: CommandApproval; to: CommandApproval };
  /**
   * It lets more people talk to it on its owner's plan, someone else's (in a preview, would): that owner gets an email
   * (ADR 0059 §5), so the apps ask first.
   */
  opensPlan?: true;
  /** Changed (not a preview): what it thought with before, as a setup that puts it back. */
  before?: SetupBefore;
  /**
   * An undo (`remember: false`): it took the setup, yet doesn't think as it says in every part (it kept an account of
   * its own, whom it answers, its Autonomia), so it isn't back as it was.
   */
  differs?: true;
}

/** An agent's AI as a setup that puts it back (`setupBefore`). */
export type SetupBefore = Omit<schema.AgentSetup, "autonomy"> & {
  speed?: BrainSpeed;
  onlyOwner?: boolean;
  autonomy?: CommandApproval;
  /** It had no computer before the change gave it one. */
  noComputer?: true;
};

const nullableId = (v: unknown, what: string): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string") throw new ValidationError(`${what} is an id`, "setup.invalid");
  return v;
};

/** The setup as stored and applied: each field checked like `PUT …/agents/{id}/brain` checks it. */
function readSetup(input: AgentSetupInput): Setup {
  if (!isBrainKind(input.brain)) throw new ValidationError("Choose model, claude_code or codex", "brain.invalid");
  const contextTokens = input.contextTokens ?? null;
  if (contextTokens !== null && !isContextLimit(contextTokens)) {
    throw new ValidationError("Choose 200000, 400000 or 1000000 tokens", "brain.invalid_context");
  }
  if (input.autonomy !== undefined && !isCommandApproval(input.autonomy)) {
    throw new ValidationError("Choose always, low_risk_auto or never", "mission.invalid_command_approval");
  }
  const autonomy = isCommandApproval(input.autonomy) ? { autonomy: input.autonomy } : {};
  if (input.noComputer !== undefined && (input.noComputer !== true || input.brain !== "model"))
    throw new ValidationError("Only an agent on the API works on no computer", "setup.invalid");
  if (input.accountOnly !== undefined && input.accountOnly !== true)
    throw new ValidationError("Only the account changes, or the whole setup", "setup.invalid");
  const accountOnly = input.accountOnly === true ? { accountOnly: true as const } : {};
  if (input.brain === "model") {
    if (typeof input.model !== "string" || !input.model) {
      throw new ValidationError("The API brain needs a model", "brain.invalid_model");
    }
    return {
      brain: "model",
      model: input.model,
      ...(input.key !== undefined ? { key: nullableId(input.key, "key") } : {}),
      contextTokens,
      ...(input.noComputer === true ? { noComputer: true as const } : {}),
      ...accountOnly,
      ...autonomy,
    };
  }
  const machineId = nullableId(input.machineId, "machineId");
  if (!machineId) throw new ValidationError("A computer brain thinks on a computer", "setup.invalid");
  const effort = input.effort ?? null;
  if (effort !== null && !isBrainEffortSetting(effort)) {
    throw new ValidationError("Choose auto, low, medium, high, xhigh or max", "brain.invalid_effort");
  }
  if (input.speed !== undefined && !isBrainSpeed(input.speed)) {
    throw new ValidationError("Choose standard or fast", "brain.invalid_speed");
  }
  if (input.onlyOwner !== undefined && typeof input.onlyOwner !== "boolean")
    throw new ValidationError("A switch is on or off", "setup.invalid");
  return {
    brain: input.brain,
    model: normalizeBrainModel(input.brain, input.model),
    machineId,
    account: nullableId(input.account, "account"),
    effort,
    ...(input.speed !== undefined ? { speed: input.speed } : {}),
    contextTokens,
    ...(input.onlyOwner !== undefined ? { onlyOwner: input.onlyOwner as boolean } : {}),
    ...accountOnly,
    ...autonomy,
  };
}

/** Of these agents' models, the ones the key runs too (null: the workspace's default key): they stay on it. */
async function modelsOnKey(db: Database, orgId: string, key: string | null, models: readonly string[]) {
  const id = key ?? (await defaultCredentialId(db, orgId));
  const cred = id ? await usableCredentialRow(db, orgId, id) : null;
  const runs = new Set<string>();
  if (!cred) return runs;
  for (const model of new Set(models)) {
    if (isAutoModel(model)) continue;
    const endpoint = parseCustomModel(model);
    if (
      endpoint ? endpoint.credentialId === cred.id : (await modelInfoFor(db, model, orgId))?.provider === cred.provider
    )
      runs.add(model);
  }
  return runs;
}

/**
 * Whether a model runs on an account: a coding plan runs its own models (and its aliases), Claude's sign-in Claude's,
 * a one-word name its CLI lists before our aliases know it included.
 */
export function modelFits(kind: BrainKind, model: string | null, plan: CodingPlan | undefined) {
  if (kind !== "claude_code" || model === null || isAutoModel(model)) return true;
  if (plan) return plan.claudeCode.models.some((m) => m.id === model || m.alias === model);
  return CLAUDE_CODE_MODELS.some((o) => o.value === model) || model.startsWith("claude-") || isClaudeListedName(model);
}

const sameModel = (kind: BrainKind, a: string | null, b: string | null) =>
  (a ?? defaultBrainModel(kind)) === (b ?? defaultBrainModel(kind));

type Plan =
  /** `ownAccount`: it thinks so with an account of its own, not the setup's. */
  | { status: "same"; ownAccount?: true }
  | { status: "skipped"; reason: SetupReason; params?: Record<string, string> }
  | {
      status: "applied";
      brain: AgentBrainInput;
      patch?: Partial<AgentInput>;
      keeps?: { account: string | null };
      /** The computer it is given before its AI changes, or the one it leaves after (`null`: an undo). */
      computer?: { id: string; name: string } | null;
    };

const skip = (reason: SetupReason, params?: Record<string, string>): Plan => ({
  status: "skipped",
  reason,
  ...(params ? { params } : {}),
});

/** A refusal of `setAgentBrain` or `updateAgent`, as the reason an agent can't take the setup. */
function refusal(error: unknown): Pick<SetupResult, "reason" | "params"> {
  const { code, params } = (error ?? {}) as { code?: unknown; params?: Record<string, unknown> };
  if (code === "agent.not_owner") return { reason: "not_allowed" };
  if (code === "account.not_owner") return { reason: "account_owner" };
  if (code === "account.in_use") {
    return {
      reason: "account_single",
      ...(typeof params?.agent === "string" ? { params: { agent: params.agent } } : {}),
    };
  }
  if (code === "account.invalid" || code === "brain.unavailable" || code === "brain.no_computer") {
    return { reason: "other_computer" };
  }
  if (code === "forbidden") return { reason: "admins_only" };
  return { reason: "failed" };
}

/** Thrown to roll a preview back: it ran every agent's change as it would, and keeps none. */
class PreviewOnly extends Error {}

/**
 * `POST …/agent-setup`: the setup on each agent picked, in the order asked, each by its own rules and in its own
 * savepoint, audited as its own change (`agent.brain`, `agent.mission_command_approval`, with `via: "setup"`). An agent
 * with no computer takes the account's, where the person may give it one: a plan thinks only there. The setup's
 * Autonomia goes to every agent the person may set it on by hand, through the editor that sets it on one agent ("Usar
 * como padrão": an admin or the agent's owner), even one that can't take the AI. With `preview`, the same run rolled
 * back: what each would do, nothing kept. Taken whole by one of them, it is what new agents start with, unless
 * `remember` is false (an undo puts agents back without changing that).
 */
export async function applyAgentSetup(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  input: { setup: AgentSetupInput; agentIds: readonly string[]; preview?: boolean; remember?: boolean },
): Promise<SetupResult[]> {
  const membership = await requirePermission(deps.db, userId, orgId, "read");
  // An admin of each agent, not of the workspace: who manages it (`managesAgent`, ADR 0085 addendum of 2026-11-17).
  const admin = (t: Agent) => managesAgent(t, userId, membership);
  // Its owner, or who holds its owner role (ADR 0085, addendum of 2026-11-21).
  const ownsIt = (t: Agent) => ownsAgent(t, userId, membership.roleIds);
  const setup = readSetup(input.setup);
  const ids = [...new Set(input.agentIds)];
  if (ids.length > SETUP_AGENTS_MAX) throw new ValidationError(`At most ${SETUP_AGENTS_MAX} agents`, "setup.invalid");
  if (setup.brain === "model") {
    await validateAgentFields(deps.db, orgId, { model: setup.model ?? undefined, credentialId: setup.key ?? null });
  }
  const rows = ids.length
    ? await deps.db
        .select()
        .from(schema.agents)
        .where(and(eq(schema.agents.orgId, orgId), inArray(schema.agents.id, ids), isNull(schema.agents.archivedAt)))
    : [];
  const rowById = new Map(rows.map((r) => [r.id, r]));
  // In the order asked: the first one asked takes a sign-in made for one agent.
  const targets = ids.flatMap((id) => rowById.get(id) ?? []);
  const machine = setup.machineId ? await getMachine(deps.db, orgId, setup.machineId) : null;
  const theirs = machine ? await listMachineAccounts(deps, orgId, machine.id, userId) : [];
  const account = setup.account ? theirs.find((a) => a.id === setup.account) : undefined;
  // Whose agents the account serves, by "Usar em agentes" as on one agent (`setAgentBrain`): an owner once, however many.
  const serves = new Map<string, boolean>();
  if (account) {
    for (const person of new Set(targets.map((t) => planPersonOf(t, userId)))) {
      serves.set(person, await accountServes(deps.db, orgId, account.id, person));
    }
  }
  // The computer's own sign-in is its pairer's plan: who else may pick it says whose it is.
  const pairer = machine?.pairedByUserId && machine.pairedByUserId !== userId ? machine.pairedByUserId : null;
  const [paired] = pairer
    ? await deps.db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, pairer))
    : [];
  // What the agents that keep their own accounts think with now, and the computers the others work on.
  const ownIds = targets.map((t) => t.brainAccountId).filter((id): id is string => id !== null);
  const [owns, computers] = await Promise.all([
    ownIds.length
      ? deps.db
          .select({ id: schema.machineAccounts.id, ...accountNameColumns })
          .from(schema.machineAccounts)
          .where(and(eq(schema.machineAccounts.orgId, orgId), inArray(schema.machineAccounts.id, ownIds)))
      : Promise.resolve([]),
    deps.db
      .select({ id: schema.machines.id, name: schema.machines.name })
      .from(schema.machines)
      .where(and(eq(schema.machines.orgId, orgId), isNull(schema.machines.deletedAt))),
  ]);
  const ownById = new Map(owns.map((o) => [o.id, o]));
  const computerName = new Map(computers.map((c) => [c.id, c.name]));
  const onKey =
    setup.brain === "model" && setup.accountOnly
      ? await modelsOnKey(
          deps.db,
          orgId,
          setup.key ?? null,
          targets.map((t) => t.model),
        )
      : new Set<string>();
  const plan = (t: Agent) =>
    planFor(t, {
      setup,
      admin: admin(t),
      owns: ownsIt(t),
      userId,
      machine,
      account,
      serves: serves.get(planPersonOf(t, userId)) === true,
      ownById,
      computerName,
      sourcePlan: account?.provider ?? null,
      pairerName: paired?.name ?? null,
      // One with no computer takes the account's, from who may give it one.
      gives: !t.machineId && machine !== null && computerTargetRefusal(t, machine, userId, membership) === null,
      onKey,
    });

  const results = new Map<string, SetupResult>();
  const applied: string[] = [];
  try {
    await deps.db.transaction(async (tx) => {
      // A preview's changed rows stay locked until it rolls back: it gives up on a row someone else holds rather
      // than keep the others locked while it waits.
      if (input.preview) await tx.execute(sql`set local lock_timeout = '1s'`);
      // What new agents start with: the first one that took the AI whole or already thought so, as saved.
      let whole: string | undefined;
      for (const t of targets) {
        const p = plan(t);
        // Its result says what it does with the AI, not how (the plan's brain, patch and own account).
        const ai: Omit<SetupResult, "agentId"> =
          p.status === "skipped"
            ? p
            : {
                status: p.status,
                ...(p.status === "applied" && p.keeps ? { keeps: p.keeps } : {}),
                ...(p.status === "applied" && p.computer ? { computer: p.computer } : {}),
              };
        const from = agentMissionApproval(t);
        // Its Autonomia wherever the person may set it by hand, whatever its AI can take.
        const mayManage = admin(t) || ownsIt(t);
        const autonomy = mayManage && setup.autonomy && setup.autonomy !== from ? setup.autonomy : null;
        if (p.status !== "applied" && !autonomy) {
          results.set(t.id, { agentId: t.id, ...ai });
          continue;
        }
        let opensPlan = false;
        try {
          await tx.transaction(async (sp) => {
            if (p.status === "applied") {
              if (p.computer) await pointAt(sp, userId, t, p.computer);
              if (p.patch) await updateAgent(sp, userId, orgId, t.id, p.patch, { remember: false });
              let opened = false;
              await setAgentBrain({ db: sp }, userId, orgId, t.id, p.brain, {
                remember: false,
                audit: { via: "setup" },
                onPlanOpened: () => {
                  opened = true;
                },
              });
              if (p.computer === null) await pointAt(sp, userId, t, null);
              // The email goes only where its owner's plan thinks (the job checks again): the question says so too.
              if (opened) {
                const [after] = await sp
                  .select({ machineId: schema.agents.machineId, account: schema.agents.brainAccountId })
                  .from(schema.agents)
                  .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, t.id)));
                opensPlan =
                  !!after?.machineId &&
                  (await planIsOwners(sp, t, after.machineId, after.account ? { id: after.account } : undefined));
              }
            }
            if (autonomy) {
              await setAgentMissionApproval({ db: sp }, userId, orgId, t.id, autonomy, { audit: { via: "setup" } });
            }
          });
          applied.push(t.id);
          const was = input.preview ? null : setupBefore(t, autonomy ? from : null);
          const before = was && ai.computer ? { ...was, noComputer: true as const } : was;
          results.set(t.id, {
            agentId: t.id,
            ...ai,
            ...(before ? { before } : {}),
            ...(autonomy ? { autonomy: { from, to: autonomy } } : {}),
            ...(opensPlan ? { opensPlan: true as const } : {}),
          });
          // Not one that kept its own account (even one that already thought so), nor one that took only the Autonomia.
          if (p.status === "applied" ? !p.keeps : p.status === "same" && !p.ownAccount) whole ??= t.id;
        } catch (error) {
          results.set(t.id, { agentId: t.id, status: "skipped", ...refusal(error) });
        }
      }
      if (input.preview) throw new PreviewOnly();
      if (input.remember === false) {
        const now = await tx
          .select()
          .from(schema.agents)
          .where(and(eq(schema.agents.orgId, orgId), inArray(schema.agents.id, ids)));
        for (const row of now) {
          const r = results.get(row.id);
          const p = r && r.status !== "skipped" ? plan(row) : null;
          const back =
            p?.status === "same" &&
            // One back on a plan lent to it (ADR 0059 §3) thinks so with "its own" account: back if that is the setup's.
            (!p.ownAccount || row.brainAccountId === (setup.account ?? null)) &&
            (!setup.autonomy || agentMissionApproval(row) === setup.autonomy);
          if (r && p && !back) results.set(row.id, { ...r, differs: true });
        }
      }
      const [saved] = whole
        ? await tx
            .select()
            .from(schema.agents)
            .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, whole)))
        : [];
      if (saved && input.remember !== false) await rememberAgentSetup(tx, membership, setupOfAgent(saved));
    });
  } catch (error) {
    if (!(error instanceof PreviewOnly)) throw error;
  }
  // The rows changed in the transaction: what was read meanwhile goes too.
  for (const id of applied) caches.agents.delete(`${orgId}:${id}`);
  if (applied.length) caches.agents.delete(`${orgId}:team`);
  if (!input.preview && deps.pubsub) {
    for (const t of targets) {
      const given = results.get(t.id)?.computer;
      if (!applied.includes(t.id) || (!given && !setup.noComputer)) continue;
      await publishOrgEvent(deps.pubsub, {
        type: "org.broadcast",
        orgId,
        event: {
          type: "agent.computer",
          agentId: t.id,
          target:
            given && machine
              ? { kind: "machine", machineId: given.id, name: given.name, online: shownOnline(machine) }
              : { kind: "none" },
        },
      });
    }
  }
  return ids.flatMap((id) => results.get(id) ?? []);
}

/** The agent on that computer, or on none, with the audit entry a person's own choice of it leaves. */
async function pointAt(db: Executor, userId: string, t: Agent, to: { id: string; name: string } | null) {
  await db
    .update(schema.agents)
    .set({ machineId: to?.id ?? null, updatedAt: new Date() })
    .where(and(eq(schema.agents.orgId, t.orgId), eq(schema.agents.id, t.id)));
  caches.agents.delete(`${t.orgId}:${t.id}`);
  await recordAudit(db, {
    orgId: t.orgId,
    actor: { type: "person", id: userId },
    action: "agent.computer_target",
    target: { type: "agent", id: t.id },
    details: { from: t.machineId, to: to?.id ?? null, name: to?.name ?? null, via: "setup" },
  });
}

/**
 * An agent's AI as a setup that puts it back ("Desfazer" after a change to many agents): its speed with a computer
 * brain, "Atende outras pessoas" off where it answered its owner alone, on where it answered others on its computer's
 * own sign-in (a move back onto that sign-in would narrow it), never on with a plan account (that opens the account to
 * others, only its owner's to do; a move onto one keeps whom it answers), and its Autonomia only when the change moved
 * it (`autonomy`: what it was). Null when it could not be applied again (a computer brain with no computer).
 */
export function setupBefore(t: Agent, autonomy: CommandApproval | null): SetupBefore | null {
  const { autonomy: _, ...setup } = setupOfAgent(t);
  if (setup.brain !== "model" && !setup.machineId) return null;
  const computer = setup.brain !== "model";
  return {
    ...setup,
    ...(computer && isBrainSpeed(t.brainSpeed) ? { speed: t.brainSpeed } : {}),
    ...(computer && !answersOthers(audienceOf(t), t.ownerUserId)
      ? { onlyOwner: true }
      : computer && setup.account === null
        ? { onlyOwner: false }
        : {}),
    ...(autonomy ? { autonomy } : {}),
  };
}

/**
 * What a change of owner did to an agent's AI, as the setup that puts it back once its owner is back: a plan thinks
 * only for its owner's agents (ADR 0059 §3), so a new owner sends it to the API, or makes it theirs alone on their own
 * plan. Null where its AI stayed as it was.
 */
export function aiBeforeOwnerChange(before: Agent, after: Agent): SetupBefore | null {
  if (!isComputerBrain(before.brain)) return null;
  const same =
    after.brain === before.brain &&
    after.brainAccountId === before.brainAccountId &&
    after.audienceMode === before.audienceMode;
  return same ? null : setupBefore(before, null);
}

/** What the setup does to one agent, from what is known before any change; `setAgentBrain` decides again. */
function planFor(
  t: Agent,
  c: {
    setup: Setup;
    admin: boolean;
    /** The caller answers for it (`ownsAgent`). */
    owns: boolean;
    userId: string;
    machine: Awaited<ReturnType<typeof getMachine>>;
    account: MachineAccountView | undefined;
    /** The setup's account may think for the agent's owner (`accountServes`). */
    serves: boolean;
    ownById: Map<string, AccountNameRow>;
    computerName: Map<string, string>;
    sourcePlan: string | null;
    /** Whoever connected the setup's computer, when not the caller. */
    pairerName: string | null;
    /** The agent has no computer, and the caller may give it the setup's. */
    gives: boolean;
    /** Only the key changes (`accountOnly`): the agents' models that it runs too. */
    onKey: ReadonlySet<string>;
  },
): Plan {
  const { setup, admin } = c;
  if (!admin && !c.owns) return skip("not_allowed");
  if (setup.brain === "model") {
    const model = c.onKey.has(t.model) ? t.model : setup.model;
    const contextTokens = setup.accountOnly ? t.contextTokens : (setup.contextTokens ?? null);
    const patch: Partial<AgentInput> = {
      ...(t.model !== model && model ? { model } : {}),
      ...("key" in setup && (t.credentialId ?? null) !== (setup.key ?? null)
        ? { credentialId: setup.key ?? null }
        : {}),
    };
    const changes = Object.keys(patch).length > 0;
    const leaves = setup.noComputer === true && t.machineId !== null;
    if (brainOf(t.brain) === "model" && !changes && !leaves && t.contextTokens === contextTokens)
      return { status: "same" };
    if (changes && !admin) return skip("admins_only");
    return {
      status: "applied",
      brain: { brain: "model", contextTokens },
      ...(changes ? { patch } : {}),
      ...(leaves ? { computer: null } : {}),
    };
  }
  const kind = setup.brain;
  const how = {
    model: setup.model,
    effort: setup.effort ?? null,
    ...(setup.speed ? { speed: setup.speed } : {}),
    contextTokens: setup.contextTokens ?? null,
  };
  const thinksSo = (account: string | null, onlyOwner?: boolean) =>
    brainOf(t.brain) === kind &&
    t.brainAccountId === account &&
    sameModel(kind, t.brainModel, how.model) &&
    t.brainEffort === how.effort &&
    (how.speed === undefined || t.brainSpeed === how.speed) &&
    t.contextTokens === how.contextTokens &&
    (onlyOwner === undefined || !answersOthers(audienceOf(t), t.ownerUserId) === onlyOwner);
  const takes = takesAccount(t, c);
  if (setup.accountOnly) {
    if (takes !== true) return takes;
    const account = setup.account ?? null;
    const sameKind = brainOf(t.brain) === kind;
    if (sameKind && t.brainAccountId === account && t.machineId === c.machine?.id) return { status: "same" };
    // Another plan on the same program (Claude's, then a coding plan's) has models of its own: it starts on its default.
    const from = t.brainAccountId ? (c.ownById.get(t.brainAccountId)?.provider ?? null) : null;
    const otherPlan = sameKind && from !== c.sourcePlan && !isAutoModel(t.brainModel);
    return {
      status: "applied",
      brain: { brain: kind, account, ...(otherPlan ? { model: null } : {}) },
      ...(c.gives && c.machine ? { computer: { id: c.machine.id, name: c.machine.name } } : {}),
    };
  }
  if (takes === true) {
    if (thinksSo(setup.account ?? null, setup.onlyOwner)) return { status: "same" };
    return {
      status: "applied",
      brain: {
        brain: kind,
        account: setup.account ?? null,
        ...how,
        ...(setup.onlyOwner !== undefined ? { onlyOwner: setup.onlyOwner } : {}),
      },
      ...(c.gives && c.machine ? { computer: { id: c.machine.id, name: c.machine.name } } : {}),
    };
  }
  // Already on this brain here with an account of its own (another person's plan, its own one-agent sign-in): it keeps
  // that and takes the rest. On another computer, or with a setup that can't think there, it takes nothing.
  const accountOnly =
    takes.status === "skipped" && (takes.reason === "account_owner" || takes.reason === "account_single");
  if (accountOnly && brainOf(t.brain) === kind) {
    const own = t.brainAccountId ? c.ownById.get(t.brainAccountId) : undefined;
    const ownPlan = kind === "claude_code" ? planOf(own?.provider) : undefined;
    if (!modelFits(kind, how.model, ownPlan)) {
      return skip("model_missing", {
        plan: ownPlan?.label ?? defaultAccountLabel(kind),
        model: brainModelLabel(kind, how.model, c.sourcePlan) ?? "",
      });
    }
    if (thinksSo(t.brainAccountId)) return { status: "same", ownAccount: true };
    return { status: "applied", brain: how, keeps: { account: own ? accountDisplayName(own, c.userId) : null } };
  }
  return takes;
}

/** Whether the setup's account (or its computer's own sign-in) can think for the agent, else why not. */
function takesAccount(
  t: Agent,
  c: Pick<
    Parameters<typeof planFor>[1],
    "setup" | "machine" | "account" | "serves" | "computerName" | "pairerName" | "gives"
  >,
): true | Plan {
  const { setup, machine } = c;
  if (!machine || !brainOptions(machine).some((o) => o.kind === setup.brain && o.available)) return skip("failed");
  if (t.machineId !== machine.id && !c.gives) {
    const where = t.machineId ? c.computerName.get(t.machineId) : undefined;
    return skip("other_computer", where ? { computer: where } : undefined);
  }
  if (setup.account) {
    const a = c.account;
    if (!a || a.kind !== setup.brain) return skip("failed");
    // The same rule as one agent at a time (ADR 0059 §3): its owner's agents, and those of whom "Usar em agentes" names.
    if (!c.serves) return skip("account_owner", a.ownerName ? { owner: a.ownerName } : undefined);
    const other = a.shared ? -1 : a.usedByIds.findIndex((id) => id !== t.id);
    if (other >= 0) return skip("account_single", { agent: a.usedBy[other] ?? "" });
    return true;
  }
  // The computer's own sign-in thinks only for the agents of whoever connected it; on one nobody did, for none.
  if (!machine.pairedByUserId) return skip("failed");
  if (machine.pairedByUserId !== t.ownerUserId)
    return skip("account_owner", c.pairerName ? { owner: c.pairerName } : undefined);
  return true;
}

/** "Criar agente": the setup new agents start with, as it stands now; null when there is none to start with. */
export interface NewAgentSetup {
  brain: BrainKind;
  model: string | null;
  /** The API brain's key, still the workspace's; null: the workspace's default. */
  key: string | null;
  contextTokens: ContextLimit | null;
  /** A computer brain: where it thinks. */
  computer?: { machineId: string; name: string };
  /** Its account there; null: that computer's own sign-in. */
  account?: {
    id: string;
    label: string;
    /** Its owner gave it its name (`isDefaultAccountLabel`); else the apps show it by its email. */
    named: boolean;
    /** The caller's own's only. */
    email: string | null;
    plan: string | null;
    provider: string | null;
    /** The caller's own: a plan thinks only for its owner's agents. */
    mine: boolean;
    /** It can think for one more agent: made for all of its owner's agents there, or thinking for none. */
    free: boolean;
  } | null;
  /** The computer's own sign-in thinks for the caller's agents there (they connected it). */
  ownSignIn?: boolean;
  effort?: BrainEffortSetting | null;
  /** Its Autonomia; null: the default. Set at creation only by an admin or the new agent's owner (`createAgent`). */
  autonomy: CommandApproval | null;
}

/**
 * `GET …/agent-setup` (whoever creates agents): what a new agent starts thinking with. Where it thinks (brain, computer,
 * account, key) follows the last setup; its model and effort start on "Automático" whatever that setup's were: a fixed
 * model is a pin on the agent it was picked for, never a default for the next one.
 */
export async function getNewAgentSetup(
  deps: { db: Database },
  userId: string,
  orgId: string,
): Promise<NewAgentSetup | null> {
  await requirePermission(deps.db, userId, orgId, "create_agents");
  const [row] = await deps.db
    .select({ setup: schema.organizationSettings.agentSetup })
    .from(schema.organizationSettings)
    .where(eq(schema.organizationSettings.orgId, orgId));
  const s = row?.setup;
  if (!s || !isBrainKind(s.brain)) return null;
  const contextTokens = isContextLimit(s.contextTokens) ? s.contextTokens : null;
  const autonomy = isCommandApproval(s.autonomy) && s.autonomy !== DEFAULT_MISSION_COMMAND_APPROVAL ? s.autonomy : null;
  if (s.brain === "model") {
    const [key] = s.key
      ? await deps.db
          .select({ id: schema.providerCredentials.id })
          .from(schema.providerCredentials)
          .where(
            and(
              eq(schema.providerCredentials.orgId, orgId),
              eq(schema.providerCredentials.id, s.key),
              isNull(schema.providerCredentials.revokedAt),
            ),
          )
      : [];
    return { brain: "model", model: AUTO_MODEL, key: key?.id ?? null, contextTokens, autonomy };
  }
  const machine = s.machineId ? await getMachine(deps.db, orgId, s.machineId) : null;
  if (!machine || !brainOptions(machine).some((o) => o.kind === s.brain && o.available)) return null;
  const listed = s.account
    ? (await listMachineAccounts(deps, orgId, machine.id, userId)).find((a) => a.id === s.account)
    : undefined;
  if (s.account && (!listed || listed.kind !== s.brain)) return null;
  return {
    brain: s.brain,
    model: AUTO_MODEL,
    key: null,
    contextTokens,
    computer: { machineId: machine.id, name: machine.name },
    account: listed
      ? {
          id: listed.id,
          label: listed.label,
          named: listed.named,
          email: listed.email,
          plan: listed.plan,
          provider: listed.provider,
          mine: listed.mine,
          free: listed.shared || listed.usedByIds.length === 0,
        }
      : null,
    ownSignIn: machine.pairedByUserId === userId,
    effort: AUTO_MODEL,
    autonomy,
  };
}
