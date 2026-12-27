import { and, asc, type Executor, eq, inArray, isNull, ne, schema } from "@agenteschat/db";
import { ensureOpenRouterModels, isAutoModel, routerModelOf } from "@agenteschat/providers";
import type { Agent } from "./agents";
import { type AutoLine, autoLine, autoModelFor, autoProvider } from "./auto-model";
import { brainOf } from "./brain-settings";
import { brainAccountFor, computerBrainUnavailable, NO_AI_CODES, planIsOwners } from "./brains/select";
import {
  BRAIN_PLAN_NAMES,
  type BrainAccount,
  type BrainKind,
  type ComputerBrainKind,
  isComputerBrain,
} from "./brains/types";
import type { ModelGateway } from "./gateway";
import type { MachineStatus } from "./machine-hub";
import { reconnectEnds } from "./machines";
import { missionTurnFor } from "./missions-engine";
import {
  isRightHand,
  membersAmong,
  rightHandNoAiReason,
  rightHandPerson,
  rightHandStandIn,
  thinkingAgent,
} from "./right-hand";
import { orgKeyProviders, orgModelProvider, type RoutingSetup } from "./router";
import { planSignInsOf } from "./router-plan";
import type { AgentRun } from "./runs";
import { nextAccountPlan } from "./spill";

/**
 * Whether an agent has an AI to think with (ADR 0061), from what the engine already uses: a key for its
 * model brain, or its computer brain's availability (the API never stands in for it). `waiting`:
 * its computer is away for now (offline, paused, a plan limit), which is not "no AI". Computed per
 * request, with no cache and no secrets: no key is decrypted.
 */
export type AiState = "ready" | "no_ai" | "waiting";

/**
 * Why an agent has no AI, as its card and the Connect dialog put it (`cli_missing`: its computer has no such CLI). The
 * team's right hand on a plan also says its computer is away or had a problem, its plan is at its limit (or its model's own limit, or
 * the region that model needs), the plan answers only its owner, agentes.chat on the computer needs an update, commands or
 * the CLI are off there, or the plan's CLI there offers tools of its own (`rightHandNoAiReason`).
 */
export const NO_AI_REASONS = [
  "no_key",
  "not_signed_in",
  "no_computer",
  "cli_missing",
  "computer_away",
  "computer_failed",
  "cli_failed",
  "plan_limit",
  "model_limit",
  "model_region",
  "model_off",
  "plan_inactive",
  "commands_off",
  "plan_not_shared",
  "plans_not_yours",
  "runner_outdated",
  "plan_tools",
  "account_on_hold",
] as const;
export type NoAiReason = (typeof NO_AI_REASONS)[number];

export interface AgentAi {
  state: AiState;
  /** With `no_ai`. */
  reason?: NoAiReason;
  /**
   * With `not_signed_in`: the CLI whose own sign-in isn't there on the computer, the agent having no account of its
   * own (ADR 0041 §1).
   */
  own?: "claude_code" | "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin";
  /**
   * Ready on an API key with Automático: the maker of the key it thinks with, which the apps name it by ("Claude"), as
   * the right hand's panel names its key. Asked with no run only (the apps' question).
   */
  provider?: string;
  /**
   * With `plans_not_yours`: the workspace has plans, but each serves only the person who connected it. `owner` is that
   * person's name and `plan` what the plan is ("Claude"), for "o Claude daqui é só do Walter".
   */
  owner?: string;
  plan?: string;
  /**
   * Ready only through a stand-in (`rightHandStandIn`): the right hand's own plan can't think now (`code`), so `via`
   * answers for it, and its reply carries one line saying so.
   */
  standIn?: { via: string; plan: string; code: string };
  /**
   * Its own account's sign-in ended (`not_signed_in` on an account, not the computer's own): which account, on which
   * computer and whose. `via`: the next account of the order that thinks for it meanwhile, by which it is ready; none
   * when it is pinned to its account or no other has room.
   */
  signedOut?: {
    accountId: string;
    label: string;
    machineId: string;
    ownerUserId: string | null;
    via?: string;
    /** Not signed out: its provider put it on hold (`account_on_hold`), with the appeal link when there is one. */
    hold?: { appealUrl?: string };
  };
}

export interface AiStatusDeps {
  db: Executor;
  gateway: Pick<ModelGateway, "hasModelCredential">;
  /** Computers' status (the machine hub); absent: a computer brain with a computer counts as ready. */
  machines?: { status(machineId: string): Promise<MachineStatus | null> } | null;
}

type AiAgent = Pick<Agent, "orgId" | "model" | "credentialId" | "brain" | "brainAccountId" | "machineId"> &
  Partial<Pick<Agent, "builtin" | "ownerUserId" | "ownerRoleId" | "planForOthers" | "brainAccountPinned">>;

/** The run being checked: a mission's turn thinks with the mission's brain. */
type AiRun = Pick<AgentRun, "id" | "orgId" | "agentId" | "threadRootId" | "triggerMessageId">;

const READY: AgentAi = { state: "ready" };

/** The model brain can be called. `auto` isn't in the catalog: its line's everyday model stands for it. */
export async function modelReady(deps: AiStatusDeps, agent: AiAgent): Promise<boolean> {
  if (!isAutoModel(agent.model)) return deps.gateway.hasModelCredential(agent);
  const { provider, endpoint } = await autoLine(deps.db, agent).catch((): AutoLine => ({ provider: "anthropic" }));
  // OpenRouter's line is its list.
  if (provider === "openrouter") await ensureOpenRouterModels();
  const model = autoModelFor(provider, "medium", undefined, endpoint);
  // OpenRouter's list not read: `autoLine` found its key, and a run waits the outage out.
  if (!model) return provider === "openrouter";
  return deps.gateway.hasModelCredential({ ...agent, model });
}

/** The card's reason for an unavailable code in `NO_AI_CODES` (`account_on_hold`: its provider holds its account). */
export const noAiReasonOf = (code: string): NoAiReason =>
  code === "not_logged_in"
    ? "not_signed_in"
    : code === "account_on_hold"
      ? "account_on_hold"
      : code === "no_computer"
        ? "no_computer"
        : "cli_missing";

/** `not_logged_in` with no account of the agent's: the computer's own sign-in of that CLI isn't there (`own`). */
export const ownNotSignedIn = (code: string, kind: BrainKind, account: unknown): Pick<AgentAi, "own"> =>
  code === "not_logged_in" && !account && isComputerBrain(kind) ? { own: kind } : {};

/**
 * One agent (for one run, when given: right after its row is read, before any judge or model call). `viewer`: with no
 * run, whose DM with the right hand it is asked for (its AI is each person's own, §11). `background`: for work no
 * person is behind (`backgroundAiState`).
 */
export async function agentAiState(
  deps: AiStatusDeps,
  given: AiAgent,
  run?: AiRun,
  viewer?: string,
  background = false,
): Promise<AgentAi> {
  const person = run ? await rightHandPerson(deps.db, given, run) : (viewer ?? null);
  const agent = await thinkingAgent(deps.db, given, person);
  const mission = run ? await missionTurnFor(deps.db, run).catch(() => null) : null;
  // The right hand never stays without an AI while another can think for it (ADR 0137 §7, amended 2026-11-15). A
  // mission's turn keeps its session's computer (`resolveBrain`): only the key may take it over.
  const standIn = async (code: string): Promise<AgentAi | null> => {
    if (!isRightHand(agent)) return null;
    const s = await rightHandStandIn(deps, agent, person, code, { keyOnly: Boolean(mission) }).catch(() => null);
    return s ? { state: "ready", standIn: { via: s.via, plan: s.plan, code: s.code } } : null;
  };
  // The workspace's plan while it serves only its owner: it thinks for nobody else, so for no work nobody is behind
  // either (its run refuses that as `plan_unattended`). A person it doesn't serve had no plan that does
  // (`servingPlanFor`): the line names whose the plans are.
  // A plan with no account names no computer: it has no owner to serve, and says so below (`no_computer`).
  if (isRightHand(agent) && brainOf(agent.brain) !== "model" && agent.brainAccountId && !agent.planForOthers) {
    if (person && person !== agent.ownerUserId)
      return (
        (await standIn("plan_not_shared")) ??
        (await plansNotYours(deps.db, agent.orgId, person)) ?? { state: "no_ai", reason: "plan_not_shared" }
      );
    if (!person && background)
      return (await standIn("plan_unattended")) ?? { state: "no_ai", reason: "plan_not_shared" };
  }
  const kind = mission?.brain ?? brainOf(agent.brain);
  if (kind === "model") {
    if (!(await modelReady(deps, agent))) {
      const notYours = person && isRightHand(agent) ? await plansNotYours(deps.db, agent.orgId, person) : null;
      return notYours ?? { state: "no_ai", reason: "no_key" };
    }
    if (run || !isAutoModel(agent.model)) return READY;
    const provider = await autoProvider(deps.db, agent).catch(() => null);
    return provider ? { state: "ready", provider } : READY;
  }
  const machineId = mission?.session?.machineId ?? agent.machineId ?? null;
  const [status, account] = await Promise.all([
    machineId && deps.machines ? deps.machines.status(machineId).catch(() => null) : null,
    brainAccountFor(deps.db, agent, kind, machineId),
  ]);
  const unavailable =
    machineId && !deps.machines
      ? null
      : computerBrainUnavailable(
          kind,
          machineId,
          status,
          Date.now(),
          account,
          background && machineId
            ? await planIsOwners(deps.db, { ...agent, ownerUserId: agent.ownerUserId ?? null }, machineId, account)
            : true,
        );
  if (!unavailable) return READY;
  // A person's run waits for its owner to pick a plan; background work ends with no AI there.
  if (unavailable.code === "plan_not_owner" && !isRightHand(agent)) return { state: "no_ai", reason: "no_key" };
  const signedOut =
    (unavailable.code === "not_logged_in" || unavailable.code === "account_on_hold") &&
    account &&
    machineId &&
    isComputerBrain(kind)
      ? await accountSignedOut(deps, agent, kind, machineId, account)
      : undefined;
  if (signedOut?.via) return { state: "ready", signedOut };
  if (NO_AI_CODES.has(unavailable.code))
    return (
      (await standIn(unavailable.code)) ?? {
        state: "no_ai",
        reason: noAiReasonOf(unavailable.code),
        ...ownNotSignedIn(unavailable.code, kind, account),
        ...(signedOut ? { signedOut } : {}),
      }
    );
  // The right hand's background work has no AI while its plan can't think (ADR 0137 §7), except at that plan's limit,
  // which its run waits out as any agent's, or when its run waits for the computer first (`computerBackSoon`): one in
  // standby, which it wakes, or one still reconnecting (`reconnectEnds`: its runner dialing again). The codes left here
  // are never `plan_hold` or `plan_unattended`.
  const backSoon =
    status?.standby ||
    (unavailable.code === "machine_offline" && status !== null && Date.now() < reconnectEnds(status));
  if (isRightHand(agent) && !backSoon) {
    const stood = await standIn(unavailable.code);
    if (stood) return stood;
    // With nothing to stand in, its run waits for a computer away for what we do to it (a restart, a move, its server's
    // maintenance) and for the workspace's own computer, which only our own work takes away and which comes back by
    // itself: as the executor's run does (`waitsQuietly`).
    const ours = unavailable.code === "machine_offline" && (status?.moving === true || status?.kind === "managed");
    if (background && !ours && unavailable.code !== "plan_limit")
      return { state: "no_ai", reason: rightHandNoAiReason(unavailable.code) as NoAiReason };
  }
  return { state: "waiting" };
}

/**
 * The agent's signed-out account, and the account its runs go on with meanwhile (`nextAccountPlan`, as the executor
 * moves them): never for the right hand, whose stand-in is its own (`rightHandStandIn`).
 */
async function accountSignedOut(
  deps: AiStatusDeps,
  agent: AiAgent,
  kind: ComputerBrainKind,
  machineId: string,
  account: BrainAccount,
): Promise<NonNullable<AgentAi["signedOut"]>> {
  const [row] = await deps.db
    .select({ ownerUserId: schema.machineAccounts.createdBy })
    .from(schema.machineAccounts)
    .where(and(eq(schema.machineAccounts.orgId, agent.orgId), eq(schema.machineAccounts.id, account.id)));
  const out = {
    accountId: account.id,
    label: account.label,
    machineId,
    ownerUserId: row?.ownerUserId ?? null,
    ...(account.hold ? { hold: account.hold } : {}),
  };
  if (isRightHand(agent) || !agent.ownerUserId) return out;
  const next = await nextAccountPlan(
    { db: deps.db, ...(deps.machines ? { machines: deps.machines } : {}) },
    {
      orgId: agent.orgId,
      ownerUserId: agent.ownerUserId,
      brainAccountPinned: agent.brainAccountPinned ?? false,
      builtin: agent.builtin ?? null,
    },
    { kind, account, session: { id: "", resume: false, machineId, cwd: "" } },
    [account.id],
  ).catch(() => null);
  const to = next?.plan?.account;
  if (!next?.plan || !to) return out;
  // Someone else's account is named with its owner, as the run's details name it.
  return { ...out, via: next.lenderName ? `${to.label} (${next.lenderName})` : to.label };
}

/**
 * `plans_not_yours` for `person`: the workspace has a signed-in plan, but each serves only the person who connected it
 * (ADR 0059 §3), named with the oldest one's owner. Null when there is none.
 */
async function plansNotYours(db: Executor, orgId: string, person: string): Promise<AgentAi | null> {
  const { machineAccounts, organizationMembers, users } = schema;
  const [row] = await db
    .select({ kind: machineAccounts.kind, owner: users.name })
    .from(machineAccounts)
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.orgId, machineAccounts.orgId),
        eq(organizationMembers.userId, machineAccounts.createdBy),
      ),
    )
    .innerJoin(users, eq(users.id, machineAccounts.createdBy))
    .where(
      and(
        eq(machineAccounts.orgId, orgId),
        eq(machineAccounts.status, "active"),
        eq(machineAccounts.serves, "owner"),
        ne(machineAccounts.createdBy, person),
      ),
    )
    .orderBy(asc(machineAccounts.createdAt))
    .limit(1);
  if (!row) return null;
  const plan = isComputerBrain(row.kind as BrainKind) ? BRAIN_PLAN_NAMES[row.kind as ComputerBrainKind] : "Claude";
  return { state: "no_ai", reason: "plans_not_yours", owner: row.owner, plan };
}

/**
 * What an agent's background work (a routine, a widget's build) thinks with: for the right hand the workspace's own AI,
 * nobody's (ADR 0137 §11), which
 * neither answers work nobody asked for while it serves only its owner nor waits for its computer. Work a person set
 * up thinks for them first (`rightHandWorkAi`).
 */
export const backgroundAiState = (deps: AiStatusDeps, agent: AiAgent) =>
  agentAiState(deps, agent, undefined, undefined, true);

/**
 * Whose AI the right hand's work nobody is behind thinks with (ADR 0137 §11): of the people who set it up, first to
 * last, the first still in the workspace for whom it can think now (their own AI, else the workspace's as it answers
 * them), else the first whose AI it waits for (a plan at its limit, a computer coming back), else the workspace's for
 * nobody (`person` null). No AI at all: the first person's state, who it is for.
 */
export async function rightHandWorkAi(
  deps: AiStatusDeps,
  agent: AiAgent,
  people: readonly (string | null | undefined)[],
): Promise<{ person: string | null; ai: AgentAi }> {
  const named = await membersAmong(deps.db, agent.orgId, people);
  const states: { person: string | null; ai: AgentAi }[] = [];
  for (const person of named) {
    const ai = await agentAiState(deps, agent, undefined, person, true);
    if (ai.state === "ready") return { person, ai };
    states.push({ person, ai });
  }
  const waits = states.find((s) => s.ai.state === "waiting");
  if (waits) return waits;
  const nobodys = { person: null, ai: await backgroundAiState(deps, agent) };
  return nobodys.ai.state === "no_ai" ? (states[0] ?? nobodys) : nobodys;
}

const agentFields = {
  id: schema.agents.id,
  orgId: schema.agents.orgId,
  model: schema.agents.model,
  credentialId: schema.agents.credentialId,
  brain: schema.agents.brain,
  brainAccountId: schema.agents.brainAccountId,
  machineId: schema.agents.machineId,
  builtin: schema.agents.builtin,
  planForOthers: schema.agents.planForOthers,
  ownerUserId: schema.agents.ownerUserId,
  brainAccountPinned: schema.agents.brainAccountPinned,
};

const activeAgents = (db: Executor, orgId: string) =>
  db
    .select(agentFields)
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), isNull(schema.agents.archivedAt)))
    .orderBy(asc(schema.agents.createdAt));

/**
 * An agent's state as the apps show it. Beside `agentAiState`, Codex's own sign-in on its computer reads as gone once
 * Codex itself said so there: a run on it still goes, and hears it from the CLI, so an old report never holds one.
 */
export async function shownAiState(deps: AiStatusDeps, agent: AiAgent, viewer?: string): Promise<AgentAi> {
  const ai = await agentAiState(deps, agent, undefined, viewer);
  if (ai.state !== "ready" || isRightHand(agent)) return ai;
  if (brainOf(agent.brain) !== "codex" || agent.brainAccountId || !agent.machineId) return ai;
  const status = await deps.machines?.status(agent.machineId).catch(() => null);
  return status?.executors?.codex?.loggedIn === false ? { state: "no_ai", reason: "not_signed_in", own: "codex" } : ai;
}

/**
 * Every agent that isn't archived, and `any`: at least one of them is ready or waiting for its computer. `background`:
 * its state for background work (`backgroundAiState`) where that differs from the one shown: the right hand's, shown
 * with `viewer`'s own AI.
 */
export async function orgAiStatus(deps: AiStatusDeps, orgId: string, viewer?: string) {
  const states = await Promise.all(
    (await activeAgents(deps.db, orgId)).map(async (a) => {
      const shown = await shownAiState(deps, a, viewer);
      const background = isRightHand(a) ? (await backgroundAiState(deps, a)).state : shown.state;
      return { agentId: a.id, ...shown, ...(background === shown.state ? {} : { background }) };
    }),
  );
  return { any: states.some((s) => s.state !== "no_ai"), agents: states };
}

/** These agents' states (`agentAiState`) by id; archived agents and other organizations' are left out. */
export async function agentAiStates(deps: AiStatusDeps, orgId: string, agentIds: string[]) {
  const rows =
    agentIds.length === 0
      ? []
      : await deps.db
          .select(agentFields)
          .from(schema.agents)
          .where(
            and(eq(schema.agents.orgId, orgId), inArray(schema.agents.id, agentIds), isNull(schema.agents.archivedAt)),
          );
  return new Map(await Promise.all(rows.map(async (a) => [a.id, await agentAiState(deps, a)] as const)));
}

/** `orgAiStatus(…).any`, stopping at the first agent that has an AI (it runs before routing every message). */
export async function orgHasAi(deps: AiStatusDeps, orgId: string): Promise<boolean> {
  const agents = await activeAgents(deps.db, orgId);
  for (const agent of agents) {
    if ((await agentAiState(deps, agent)).state !== "no_ai") return true;
  }
  // A person's own AI for the right hand (§11) may be the only one: connecting a plan for it leaves its row on no AI.
  const rightHand = agents.find(isRightHand);
  if (!rightHand) return false;
  const people = await deps.db
    .select({ userId: schema.rightHandBrains.userId })
    .from(schema.rightHandBrains)
    .where(eq(schema.rightHandBrains.orgId, orgId));
  for (const { userId } of people) {
    if ((await agentAiState(deps, rightHand, undefined, userId)).state !== "no_ai") return true;
  }
  return false;
}

/**
 * Who picks the agents for a message nobody mentioned (ADR 0074), as Settings and the members menu say it:
 * `by` for the workspace, `mine` for the person asking (a plan picks only for its owner's own messages).
 */
export interface AiRouting {
  by: "jev" | "model" | "plans" | "rules" | "off";
  mine: "jev" | "model" | "plan" | "rules" | "off";
  /** The small model, while it picks. */
  model: string | null;
  /** With `rules`: the default key's provider, which has no small model (Kimi alone). */
  noSmallModel: string | null;
}

/**
 * What checks an agent's reply at the end of its turn (`decideTurnEnd`), as Settings says it: Jev, the small model
 * (`model`), or a plan where neither is set up (`withPlanCheck`): `plan` names the viewer's own that checks the replies
 * to them (`claude`, `chatgpt`), null for the plan each agent thinks with. `off`: nothing checks them.
 */
export interface AiChecks {
  by: "jev" | "model" | "plan" | "off";
  model: string | null;
  plan: "claude" | "chatgpt" | null;
}

/**
 * The first step of the chain that can pick for this workspace now, without asking any, and what checks replies
 * (`checks`, null with the router off: unknown here). `off`: the router is off. `apiKey`: a key of its own, or the
 * server's own Claude key. No key is decrypted.
 */
export async function orgRouting(
  deps: AiStatusDeps,
  routing: RoutingSetup | null,
  orgId: string,
  userId: string,
): Promise<{ routing: AiRouting; checks: AiChecks | null; apiKey: boolean }> {
  const keys = await orgKeyProviders(deps.db, orgId);
  const claude = routerModelOf("anthropic");
  const apiKey =
    keys.size > 0 ||
    (claude !== null && (await deps.gateway.hasModelCredential({ orgId, model: claude, credentialId: null })));
  const of = (
    by: AiRouting["by"],
    mine: AiRouting["mine"],
    model: string | null,
    noSmallModel: string | null,
    checks: AiChecks | null,
  ) => ({ routing: { by, mine, model, noSmallModel }, checks, apiKey });
  if (!routing) return of("off", "off", null, null, null);
  if (await routing.jev()) return of("jev", "jev", null, null, { by: "jev", model: null, plan: null });
  const model = await routing.smallModel(orgId);
  if (model) return of("model", "model", model, null, { by: "model", model, plan: null });
  const [plans, signedIn] = routing.plans
    ? await Promise.all([
        planSignInsOf(deps.db, routing.plans, orgId),
        planSignInsOf(deps.db, routing.plans, orgId, undefined, { routing: false }),
      ])
    : [[], []];
  // A plan checks where one is signed in (`withPlanCheck`): the viewer's own for replies to them, else the agent's.
  const own = signedIn.find((p) => p.ownerId === userId);
  const checks: AiChecks =
    signedIn.length > 0
      ? { by: "plan", model: null, plan: own ? (own.kind === "codex" ? "chatgpt" : "claude") : null }
      : { by: "off", model: null, plan: null };
  const mine = plans.some((p) => p.ownerId === userId) ? "plan" : "rules";
  if (plans.length > 0) return of("plans", mine, null, null, checks);
  return of("rules", mine, null, keys.size > 0 ? await orgModelProvider(deps.db, orgId) : null, checks);
}
