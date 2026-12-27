import {
  type BrainTurnRequest,
  brainTopic,
  parseBrainEvent,
  VOICE_BRAIN_PROTOCOL,
  VOICE_YIELDS_PROTOCOL,
  type VoiceTurn,
  type WireBrainEvent,
} from "@agenteschat/adapters";
import { and, asc, eq, inArray, isNotNull, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { AUTO_MODEL, ensureOpenRouterModels, isAutoModel, type ModelTier, modelInfo } from "@agenteschat/providers";
import { autoPlanModel, OWN_SIGN_IN, ownLimitsModel } from "@agenteschat/providers/plans";
import { type Agent, getAgent } from "../agents";
import { planKeyFallbackOn } from "../ai-accounts/fallback";
import { planOnlyOwnerNameSql } from "../ai-accounts/reply";
import { NO_AI_REASONS, type NoAiReason } from "../ai-status";
import { canTalkTo, speakerFor } from "../audience";
import { autoLine, autoModelFor, brainModelForTier, fallbackChoice, orgAutoModels } from "../auto-model";
import {
  accountFields,
  agentScopeFromDb,
  brainSessionId,
  claudeCodeCallError,
  recordPlanUsage,
  WARM_CALL_MS,
} from "../brains/claude-code";
import { noteModelRefusal, skipRefusedModel, withFailureCause } from "../brains/failure-causes";
import {
  type BrainPlan,
  type BrainUnavailability,
  NO_INTERNET_CODES,
  notePlanLimit,
  notePlanRefusal,
  resolveBrain,
  UNAVAILABLE_CODES,
} from "../brains/select";
import { BRAIN_NAMES, type BrainEvent, type BrainTurn, type ComputerBrainKind, planName } from "../brains/types";
import { TtlCache } from "../cache";
import { BudgetExceededError, ConflictError, MissingCredentialError, PersonLimitError } from "../errors";
import { splitLines } from "../format";
import { type GatewayCall, type ModelGateway, ownKeysOnly } from "../gateway";
import type { Judge } from "../judge";
import { publishAccountsChanged } from "../machine-accounts";
import { computerBackSoon, type MachineStatus } from "../machine-hub";
import { reconnectEnds } from "../machines";
import { enqueue } from "../outbox";
import { assertPersonUnderLimit } from "../person-usage";
import { isRightHand, rightHandNoAiReason, rightHandStandIn, thinkingAgent } from "../right-hand";
import type { AgentRun } from "../runs";
import { nextAccountPlan } from "../spill";
import { assertCanWork, operatorRefusal } from "../standing";
import { tellSurfaceMeeting } from "../surfaces/deliveries";
import { validateJson } from "../tools/json-schema";
import { agentBudgetState, withEffectiveBudget } from "../usage";
import { CALL_AI_JOB, type CallsDeps, callsOnOwnAi, outsideMeetingOf, publishCall } from "./calls";
import type { CallAgentAi, CallAiCode } from "./types";
import {
  nameAt,
  parseAside,
  parseWho,
  WHO_LIST_SYSTEM,
  WHO_MAX_TOKENS,
  WHO_TIMEOUT_MS,
  type WhoDecision,
  type WhoInput,
  whoByRule,
  whoPrompt,
} from "./who";

const { agents, callParticipants, calls, callUtterances, users } = schema;

/** How long an answer may take, in milliseconds. */
const DEADLINES = {
  /** To the first word: a process already open here, one that may have to start, and a CLI that starts each time. */
  open: 5_000,
  first: 8_000,
  each: 15_000,
  /** Between words. */
  gap: 3_000,
  /** For a computer that is coming back, before the agent says so. */
  back: 5_000,
  /** For what is written after the call: nobody waits for it, but its job holds a worker. */
  write: 5 * 60_000,
  /** For who answers next, whatever the AI that decides. */
  who: WHO_TIMEOUT_MS,
};
/** Where a spoken answer is cut, however much more its AI writes: a CLI has no cap of its own to rely on. */
export const VOICE_MAX_CHARS = 2_400;
/** Room to think before the words, on a model that can't turn thinking off (`voiceWho` gives as much). */
const THINKING_TOKENS = 2_048;
/** After an answer ends, how long its computer may still say what it used; its words are dropped. */
const USAGE_WAIT_MS = 1_000;
/** Between a computer's word that the turn ended and its last events, on their way through the pub/sub. */
const LAST_EVENTS_MS = 1_500;
const BUSY_MS = 500;
const AI_KEPT_MS = 30_000;
/** How long a refusal nothing reports the end of holds: a sign-in that ended, a program missing. */
const REFUSED_MS = 60_000;
/** An agent whose AI can't answer is looked at again this often while it is in the call. */
export const CALL_AI_EVERY_MS = 15_000;
/** The same for one whose computer is getting ready, which takes a moment: past `READY_SOON_MS`, as any other. */
export const CALL_READY_EVERY_MS = 5_000;
const READY_SOON_MS = 3 * 60_000;
const CALLS_KEPT = 1_000;

export interface VoiceAiDeps extends CallsDeps {
  gateway: Pick<ModelGateway, "stream" | "hasModelCredential">;
  /** Reads whether a person's own words ask for a call (`asksForCall`); absent: none count once outside text was read. */
  judge?: Pick<Judge, "ask">;
  /** Tests: shorter waits. */
  voiceDeadlines?: Partial<typeof DEADLINES>;
}

type CallRow = typeof calls.$inferSelect;
type ComputerPlan = BrainPlan & { kind: ComputerBrainKind };
/** The AI an agent answers with: the workspace's key, or a plan on a computer. `personId`: whose month it counts on. */
type OnKey = { on: "key"; agent: Agent; personId: string | null };
type OnComputer = {
  on: "computer";
  plan: ComputerPlan;
  machineId: string;
  protocol: number;
  os: string;
  personId: string | null;
};
/** Why it can't answer, and its own line for it. `personal`: only this person. `machineId`: the computer it waits for. */
interface Cannot {
  code: CallAiCode;
  reason?: NoAiReason;
  resetsAt?: string;
  personal?: true;
  machineId?: string;
  line: { key: string; params?: Record<string, string> };
}
export type VoiceAi = OnKey | OnComputer | { on: null; cannot: Cannot };

/** What a call has seen of one agent's AI. */
interface Seen {
  /** By speaker, `AI_KEPT_MS`. */
  ais: Map<string, { at: number; ai: Promise<VoiceAi> }>;
  /** Accounts that refused an answer: passed over for the rest of the call while another one takes it. */
  refused: Map<string, { why: BrainUnavailability; until: number }>;
  /** The key's refusal for want of budget: it stands until something is raised or freed. */
  budget?: { spent: number; budget: number };
  /** Answers in a row with no word in time. */
  misses: number;
  /** Since when its computer has been getting ready. */
  readyingAt?: number;
  /** The processes that speak for it, by session: whether each has answered or said it is open, and what closes it. */
  open: Map<
    string,
    { ready: boolean; usedAt: number; close: () => Promise<unknown>; standing?: VoiceStanding | undefined }
  >;
  /** `calls.fresh_at` as those processes were opened. */
  freshAt?: number;
  /** In an outside meeting, what its answers there are given: a member met later is made ready for with it. */
  given?: { system: string; own?: string };
  /** What who sent it to an outside meeting was told already. */
  told: Set<string>;
  /** As the AI that decides who answers: times too slow in a row, the last one, and until when it is passed over. */
  deciding: { misses: number; missedAt: number; until: number };
  /** See `asksAgain`. */
  nobodys: { times: number; last?: string };
}

// ponytail: per process; another replica finds the same again at the cost of one refused try.
const seen = new Map<string, Seen>();
/** The agents that just came into a call or left it, by `seen`'s key, and when: their seat says so only a moment later. */
const moves = new TtlCache<{ left: boolean; at: number }>(REFUSED_MS, CALLS_KEPT);
const gone = (callId: string, agentId: string | null) => moves.get(`${callId}:${agentId}`)?.left === true;

function seenOf(callId: string, agentId: string): Seen {
  const key = `${callId}:${agentId}`;
  let s = seen.get(key);
  if (!s) {
    s = {
      ais: new Map(),
      refused: new Map(),
      misses: 0,
      open: new Map(),
      told: new Set(),
      deciding: { misses: 0, missedAt: 0, until: 0 },
      nobodys: { times: 0 },
    };
    seen.set(key, s);
    // The oldest goes: calls whose end never came back here.
    for (const old of seen.keys()) {
      if (seen.size <= CALLS_KEPT) break;
      seen.delete(old);
    }
  }
  return s;
}

/** The agent came into that call; or left it: what this process opened for it there closes, and it opens nothing more. */
function moved(key: string, left: boolean, at: number) {
  moves.set(key, { left, at });
  if (!left) return;
  const open = seen.get(key)?.open.values() ?? [];
  seen.delete(key);
  for (const process of open) void process.close().catch(() => {});
}

/** Pub/sub topic on which every process of the server hears that an agent came into a call, or left it. */
const CALL_AGENTS_TOPIC = "system:call-agents";
const THIS_PROCESS = crypto.randomUUID();

/**
 * Any process of the server may be the one asked who answers, or told that an agent left: each closes what it opened for
 * that agent itself. Word of a move from before the last one known says nothing. Returns the way to stop.
 */
export const shareCallAgents = (pubsub: Pick<VoiceAiDeps["pubsub"], "subscribe">) =>
  pubsub.subscribe(CALL_AGENTS_TOPIC, ({ from, key, left, at }) => {
    if (from === THIS_PROCESS || typeof key !== "string" || typeof at !== "number") return;
    if (at > (moves.get(key)?.at ?? 0)) moved(key, left === true, at);
  });

/** How many lines in a row that nobody's tile was lit for are asked for again: past them its page isn't telling. */
const SAY_AGAIN = 2;

/**
 * Whether who said a line in an outside meeting that nobody's tile was lit for is asked to say it again. `line`: one
 * more, as what its answer is given (the same asked for again is no other line); null: somebody's was.
 */
export function asksAgain(callId: string, agentId: string, line?: string | null) {
  const s = seenOf(callId, agentId);
  if (line === null) s.nobodys = { times: 0 };
  else if (line !== undefined && line !== s.nobodys.last) s.nobodys = { times: s.nobodys.times + 1, last: line };
  return s.nobodys.times <= SAY_AGAIN;
}

/**
 * The AI an agent answers `speaker` with in a call now (null: nobody's words), or why it can't: the one a message of
 * theirs would get (`resolveBrain`, `nextAccountPlan`), at the lowest effort, with "Automático" on its everyday model
 * and never a judge's. Kept `AI_KEPT_MS`, and dropped at any refusal; `fresh`: looked at again.
 */
export function voiceAi(
  deps: VoiceAiDeps,
  call: Pick<CallRow, "id" | "orgId" | "channelId">,
  agentId: string,
  speaker: string | null,
  fresh = false,
): Promise<VoiceAi> {
  const s = seenOf(call.id, agentId);
  const key = speaker ?? "";
  const kept = s.ais.get(key);
  if (kept && !fresh && Date.now() - kept.at < AI_KEPT_MS) return kept.ai;
  const ai = findAi(deps, call, agentId, speaker, s);
  s.ais.set(key, { at: Date.now(), ai });
  ai.catch(() => s.ais.delete(key));
  return ai;
}

/** The one CLI whose process stays open between answers (`brain-voice.ts`); any other starts anew for each. */
const staysOpen = (plan: ComputerPlan) => plan.kind === "claude_code";

const cannot = (c: Cannot): VoiceAi => ({ on: null, cannot: c });
const NO_KEY: Cannot = { code: "no_ai", reason: "no_key", line: { key: "chat.body.no_ai" } };
const NOT_THEM: Cannot = { code: "not_yours", personal: true, line: { key: "call.aiSay.notYours" } };
const NO_ANSWER: Cannot = { code: "failing", line: { key: "call.aiSay.failing" } };

/** Refusals another account of the plan's order may answer past, as a run's (`moveToNextAccount`). */
const movesOn = (u: BrainUnavailability, lodi: boolean) =>
  (u.code === "plan_limit" && !u.scope) ||
  u.code === "not_logged_in" ||
  u.code === "account_on_hold" ||
  (u.code === "plan_not_shared" && !lodi);

async function findAi(
  deps: VoiceAiDeps,
  call: Pick<CallRow, "id" | "orgId" | "channelId">,
  agentId: string,
  speaker: string | null,
  s: Seen,
): Promise<VoiceAi> {
  const { db, hub } = deps;
  const given = await getAgent(db, call.orgId, agentId);
  if (!given) return cannot(NO_KEY);
  // In a call with it, someone it isn't set to answer still gets none of its AI.
  if (speaker && !canTalkTo(given, speaker, await speakerFor(db, call.orgId, speaker))) return cannot(NOT_THEM);
  const lodi = isRightHand(given);
  // The right hand's help counts on nobody's month, as its runs'.
  const personId = lodi ? null : speaker;
  const gateway = ownKeysOnly(deps.gateway);
  // The run these words would start, as far as its brain goes: nothing of it is written.
  const id = crypto.randomUUID();
  const run = {
    id,
    orgId: call.orgId,
    agentId,
    channelId: call.channelId,
    threadRootId: id,
    triggerMessageId: id,
    replyInThread: false,
    background: false,
    brain: null,
  } as unknown as AgentRun;
  let plan = await resolveBrain({ db, gateway, ...(hub ? { machines: hub } : {}) }, given, run, call.channelId, {
    fresh: true,
    peek: true,
    codeSession: null,
    person: speaker,
  });
  if (plan.kind === "model") return keyAi(deps, given, personId, s);
  const thinker = await thinkingAgent(db, given, speaker);
  const at = plan.account?.id ?? OWN_SIGN_IN;
  const before = s.refused.get(at);
  let why = plan.unavailable;
  if (!why && before && (before.until > Date.now() || movesOn(before.why, lodi))) why = before.why;
  if (why && movesOn(why, lodi)) {
    const next = await nextAccountPlan(
      { db, ...(hub ? { machines: hub } : {}) },
      thinker,
      plan,
      [at, ...[...s.refused].flatMap(([id, r]) => (r.why.code === "plan_limit" || r.until > Date.now() ? [id] : []))],
      { forPerson: speaker, asker: lodi || speaker === given.ownerUserId ? null : speaker },
    );
    if (next.plan) {
      plan = next.plan;
      why = undefined;
    } else {
      const keyTakesOver =
        why.code === "plan_limit" &&
        (lodi
          ? (await rightHandStandIn({ db, gateway }, thinker, speaker, why.code, { keyOnly: true })) !== null
          : await planKeyFallbackOn(db, call.orgId));
      if (keyTakesOver) {
        const key = await keyAi(deps, given, personId, s);
        if (key.on) return key;
      }
      // Nothing else takes it, and nothing says it still can't: it is asked again.
      if (!plan.unavailable && before && before.until <= Date.now()) why = undefined;
      else if (next.resetsAt && (!why.resetsAt || next.resetsAt < why.resetsAt))
        why = { ...why, resetsAt: next.resetsAt };
    }
  }
  const machineId = plan.session?.machineId ?? null;
  const status = machineId && hub ? await hub.status(machineId).catch(() => null) : null;
  if (!why && !machineId) why = { code: "no_computer", message: "The agent has no computer." };
  if (!why && (status?.protocol ?? 0) < VOICE_BRAIN_PROTOCOL)
    why = { code: "runner_outdated", message: "The computer's program doesn't answer in calls yet." };
  if (why) return cannot(await cannotOf(deps, why, plan, given, status));
  const over = await personOver(deps, call.orgId, personId);
  if (over) return cannot(over);
  return {
    on: "computer",
    plan: spokenModel(plan) as ComputerPlan,
    machineId: machineId as string,
    protocol: status?.protocol ?? 0,
    os: status?.os ?? "",
    personId,
  };
}

/** The plan on the model it speaks with: the one chosen, else the everyday one its plan runs now. */
function spokenModel(given: BrainPlan): BrainPlan {
  const plan: BrainPlan = { ...given, model: given.model ?? AUTO_MODEL };
  if (isAutoModel(plan.model)) {
    const everyday = brainModelForTier(plan.kind, fallbackChoice("none").tier);
    const model = autoPlanModel(plan.account?.provider, everyday, plan.usage);
    if (model) plan.model = model;
    else delete plan.model;
  }
  const { model: _, ...rest } = plan;
  const { model } = skipRefusedModel(plan.kind, plan as Pick<BrainTurn, "model" | "session" | "account">);
  return { ...rest, ...(model ? { model } : {}), effort: "low" };
}

/** The model of that size on the line of the key an agent uses; null: it has none now. */
async function lineModel(db: VoiceAiDeps["db"], agent: Agent, tier: ModelTier) {
  const { provider, endpoint } = await autoLine(db, agent);
  if (provider === "openrouter") await ensureOpenRouterModels();
  const tiers = (await orgAutoModels(db, agent.orgId))[provider];
  return { provider, model: autoModelFor(provider, tier, tiers, endpoint) };
}

/** The workspace's key, on the agent's model or the everyday one of its line; never the platform's key. */
async function keyAi(deps: VoiceAiDeps, given: Agent, personId: string | null, s: Seen): Promise<VoiceAi> {
  const { db } = deps;
  let agent = given;
  if (isAutoModel(agent.model)) {
    const { provider, model } = await lineModel(db, agent, fallbackChoice("none").tier);
    // OpenRouter's list couldn't be read: its own outage.
    if (!model) return cannot(provider === "openrouter" ? NO_ANSWER : NO_KEY);
    agent = { ...agent, model };
  }
  if (!(await deps.gateway.hasModelCredential(agent, true))) return cannot(NO_KEY);
  const [{ monthlyBudgetNanoUsd: budget }, { spentNanoUsd: spent }] = await Promise.all([
    withEffectiveBudget(db, agent),
    agentBudgetState(db, agent.orgId, agent.id),
  ]);
  const refused = s.budget && spent >= s.budget.spent && budget <= s.budget.budget;
  if (spent >= budget || refused) return cannot({ code: "budget", line: { key: "call.aiSay.budget" } });
  const over = await personOver(deps, agent.orgId, personId);
  return over ? cannot(over) : { on: "key", agent, personId };
}

const PERSON_OVER: Cannot = { code: "budget", personal: true, line: { key: "call.aiSay.personLimit" } };

async function personOver(deps: VoiceAiDeps, orgId: string, personId: string | null): Promise<Cannot | null> {
  if (!personId) return null;
  try {
    await assertPersonUnderLimit(deps.db, orgId, personId);
    return null;
  } catch (error) {
    if (error instanceof PersonLimitError) return PERSON_OVER;
    throw error;
  }
}

/** A computer this server runs: it wakes, comes back and updates its program by itself. */
const oursToRun = (status: MachineStatus | null) => status?.kind === "managed" || status?.kind === "host";

/** A computer that comes back by itself: asleep, ours, being worked on, or just gone. */
const comingBack = (status: MachineStatus | null) =>
  !!status &&
  (status.standby === true ||
    status.moving === true ||
    status.maintenance?.away === true ||
    oursToRun(status) ||
    Date.now() < reconnectEnds(status));

/** A computer brain's refusal as the call shows it and the agent says it. */
async function cannotOf(
  deps: Pick<VoiceAiDeps, "db">,
  u: BrainUnavailability,
  plan: BrainPlan,
  agent: Agent,
  status: MachineStatus | null,
): Promise<Cannot> {
  const card = u.code === "plan_not_owner" ? "no_key" : rightHandNoAiReason(u.code, u.scope);
  const found = NO_AI_REASONS.find((r) => r === card);
  const reason = found ? { reason: found } : {};
  const line = (key: string, params?: Record<string, string>) => ({ line: { key, ...(params ? { params } : {}) } });
  const resetsAt = u.resetsAt ? { resetsAt: u.resetsAt } : {};
  const machine = plan.session?.machineId ? { machineId: plan.session.machineId } : {};
  if ((u.code === "machine_offline" && comingBack(status)) || (u.code === "runner_outdated" && oursToRun(status)))
    return { code: "getting_ready", ...machine, ...line("call.aiSay.gettingReady") };
  if (u.code === "machine_offline" || u.code === "machine_paused" || NO_INTERNET_CODES.has(u.code))
    return { code: "offline", reason: "computer_away", ...machine, ...line("chat.body.no_ai_computer_away") };
  if (u.code === "plan_limit") {
    const model = ownLimitsModel(plan.account?.provider, plan.model)?.label ?? plan.model ?? "";
    return { code: "limit", ...reason, ...resetsAt, ...line(`chat.body.no_ai_${card}`, { model }) };
  }
  if (u.code === "plan_not_shared" || u.code === "plan_unattended") {
    const [row] = await deps.db
      .select({ owner: planOnlyOwnerNameSql("agents") })
      .from(agents)
      .where(and(eq(agents.orgId, agent.orgId), eq(agents.id, agent.id)));
    if (!row?.owner) return { ...NOT_THEM, ...reason };
    const said = isRightHand(agent)
      ? line("chat.body.no_ai_plans_not_yours", {
          owner: row.owner,
          plan: planName(plan.kind, plan.account?.provider),
        })
      : line("chat.body.no_ai_plan_not_shared", { owner: row.owner });
    return { code: "not_yours", personal: true, ...reason, ...said };
  }
  if (u.code === "busy" || !UNAVAILABLE_CODES.has(u.code)) return NO_ANSWER;
  if (card === "no_key") return NO_KEY;
  // The computer's own sign-in, or an account of the agent's that ended.
  if (card === "not_signed_in")
    return plan.account
      ? { code: "no_ai", ...reason, ...line("chat.body.no_ai_signed_out") }
      : {
          code: "no_ai",
          ...reason,
          ...line("chat.body.no_ai_not_signed_in", { brain: BRAIN_NAMES[plan.kind as ComputerBrainKind] }),
        };
  return { code: "no_ai", ...reason, ...line(`chat.body.no_ai_${card}`) };
}

// ── An answer ────────────────────────────────────────────────────────────────

/** What a computer's refusal is to whoever looks for another AI: no room, a sign-in that is gone. */
const SAME_AS: Readonly<Record<string, string>> = { no_slot: "busy", account_missing: "not_logged_in" };

type Failure = Extract<BrainEvent, { type: "error" }> & { resetsAt?: string };
const failure = (code: string, message: string): Failure => ({ type: "error", code, message, retryable: false });
/** `late`: no word in time; `silent`: it stopped midway; `hung_up`: the call no longer wants it. */
type Ended = "done" | "late" | "silent" | "hung_up" | { failed: Failure };

/** One try's words on their way to the call, held to its deadlines and its length: once over, nothing it says counts. */
function listen(input: { until: number; gapMs: number; signal?: AbortSignal; say: (text: string) => void }) {
  const stop = new AbortController();
  let settle!: (ended: Ended) => void;
  const ended = new Promise<Ended>((resolve) => {
    settle = resolve;
  });
  let said = 0;
  let over = false;
  let timer = setTimeout(() => end("late"), Math.max(0, input.until - Date.now()));
  const hungUp = () => end("hung_up");
  function end(how: Ended) {
    if (over) return;
    over = true;
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", hungUp);
    settle(how);
    // Whatever still runs stops; a request already answered hears nothing of it.
    stop.abort();
  }
  if (input.signal?.aborted) hungUp();
  else input.signal?.addEventListener("abort", hungUp, { once: true });
  return {
    signal: stop.signal,
    ended,
    end,
    said: () => said,
    hear(text: string) {
      if (over || !text) return;
      input.say(text.slice(0, VOICE_MAX_CHARS - said));
      said += text.length;
      clearTimeout(timer);
      if (said >= VOICE_MAX_CHARS) return end("done");
      timer = setTimeout(() => end("silent"), input.gapMs);
    },
  };
}

/**
 * Whose words a process of an outside meeting may hold: one member's (`u:<id>`), who alone hears what it was told for
 * them, or everyone's (`room`). A CLI remembers its last answers with all it was given, so no two of them share one.
 * `after`: what is written once the call is over (`writeOnOwnAi`), from the whole call. `who`: who answers next
 * (`decideOnOwnAi`), never what is said.
 */
type VoiceStanding = "room" | "after" | "who" | `u:${string}`;

export const memberStanding = (speaker: { userId: string }): VoiceStanding => `u:${speaker.userId}`;

/** A process keeps what it heard in memory: a guest coming in gives the agent a session of its own from there on. */
const sessionOf = (
  call: Pick<CallRow, "id" | "freshAt">,
  agentId: string,
  plan: BrainPlan,
  standing: VoiceStanding | undefined,
) => ({
  id: brainSessionId(
    agentId,
    `voice:${call.id}:${plan.account?.id ?? "own"}${standing ? `:${standing}` : ""}${call.freshAt ? `:${call.freshAt.getTime()}` : ""}`,
    plan.kind,
  ),
  resume: false,
});

/**
 * Closes the processes from before the last guest came in: nothing answers with what they remember. A row read before
 * that guest closes none.
 */
function closeStale(s: Seen, call: Pick<CallRow, "freshAt">) {
  const freshAt = call.freshAt?.getTime() ?? 0;
  if (freshAt <= (s.freshAt ?? 0)) return;
  s.freshAt = freshAt;
  for (const process of s.open.values()) void process.close().catch(() => {});
  s.open.clear();
}

/** What the turn and the warm start share, so the turn finds the process the warm start opened. */
async function requestOf(
  deps: VoiceAiDeps,
  call: CallRow,
  agentId: string,
  ai: OnComputer,
  standing: VoiceStanding | undefined,
) {
  const scope = await agentScopeFromDb(deps.db)({ orgId: call.orgId, agentId } as BrainTurn);
  return {
    kind: ai.plan.kind,
    session: sessionOf(call, agentId, ai.plan, standing),
    cwd: "",
    ...(ai.plan.model ? { model: ai.plan.model } : {}),
    permissions: { mode: "chat" as const },
    ...accountFields(ai.protocol, { account: ai.plan.account, model: ai.plan.model, effort: "low" }),
    agent: scope,
  };
}

/** What a computer keeps open for one agent's calls (`VOICE_MAX_PROCESSES` there): one more closes an idle one. */
const AGENT_PROCESSES = 3;
/** How long a computer keeps one that is asked nothing (`VOICE_IDLE_MS` there). It tells nobody it closed it. */
const PROCESS_IDLE_MS = 10 * 60_000;
/** An outside meeting's processes for one member each, beside everyone's and the one that decides: the newest kept. */
const MEMBER_PROCESSES = 1;

/** An agent's processes, in every call it is in. Those its computer closed by now are forgotten. */
function processesOf(agentId: string) {
  const all = [...seen].flatMap(([key, s]) =>
    key.endsWith(`:${agentId}`) ? [...s.open].map(([id, process]) => ({ s, id, process })) : [],
  );
  return all.filter(({ s, id, process }) => {
    const open = Date.now() - process.usedAt < PROCESS_IDLE_MS;
    if (!open) s.open.delete(id);
    return open;
  });
}

/** Closes the process a request started, or would have: it is found by its session, whoever opened it. */
const closerOf =
  (deps: VoiceAiDeps, callId: string, ai: OnComputer, r: Awaited<ReturnType<typeof requestOf>>) => async () =>
    deps.hub?.call<"brain.warm">(
      ai.machineId,
      { op: "brain.warm", ...r, voice: { callId, system: "", end: true } },
      { timeoutMs: WARM_CALL_MS },
    );

/** Remembers the process a request starts, which the agent's leaving closes. The CLIs that start each time keep none. */
function starts(
  deps: VoiceAiDeps,
  s: Seen,
  callId: string,
  agentId: string,
  ai: OnComputer,
  r: Awaited<ReturnType<typeof requestOf>>,
  standing: VoiceStanding | undefined,
) {
  if (!staysOpen(ai.plan)) return;
  const all = processesOf(agentId);
  const known = s.open.get(r.session.id);
  if (known) {
    known.usedAt = Date.now();
    return;
  }
  const close = closerOf(deps, callId, ai, r);
  const ofMember = (of: VoiceStanding | undefined) => of?.startsWith("u:") === true;
  const members = ofMember(standing) ? [...s.open].filter(([, p]) => ofMember(p.standing)) : [];
  for (const [id, process] of members.slice(0, Math.max(0, members.length - MEMBER_PROCESSES + 1))) {
    s.open.delete(id);
    void process.close().catch(() => {});
  }
  // The one that decides makes room for one that speaks, never the other way round (`decider`). Its computer, which
  // knows of the processes others here opened too, holds to the same (`VoiceTurn.yields`).
  const full = standing !== "who" && all.filter((p) => p.s.open.has(p.id)).length >= AGENT_PROCESSES;
  const gives = full && all.find((p) => p.process.standing === "who");
  if (gives) {
    gives.s.open.delete(gives.id);
    void gives.process.close().catch(() => {});
  }
  s.open.set(r.session.id, { ready: false, usedAt: Date.now(), close, standing });
}

/**
 * One turn of the plan's CLI on its computer (`BrainTurnRequest.voice`), counted on the plan: all it said, or why it
 * failed. `hear`: its words as they come.
 */
async function turnOnComputer(
  deps: VoiceAiDeps & { hub: NonNullable<VoiceAiDeps["hub"]> },
  call: CallRow,
  agentId: string,
  ai: OnComputer,
  voice: VoiceTurn,
  standing: VoiceStanding | undefined,
  { signal, hear }: { signal: AbortSignal; hear?: (text: string) => void },
): Promise<{ text: string } | { failed: Failure }> {
  const { plan, machineId } = ai;
  const common = await requestOf(deps, call, agentId, ai, standing);
  const s = seenOf(call.id, agentId);
  // Its agent left meanwhile: nothing would close what opens now.
  const over = signal.aborted || (standing === "who" && gone(call.id, agentId));
  if (over) return { failed: failure("canceled", "Canceled") };
  starts(deps, s, call.id, agentId, ai, common, standing);
  const runId = crypto.randomUUID();
  let resetsAt: string | undefined;
  let streamed!: () => void;
  const streamEnd = new Promise<void>((resolve) => {
    streamed = resolve;
  });
  const off = deps.pubsub.subscribe(brainTopic(runId), (e) => {
    // Only the agent's own computer speaks for this answer.
    if (e.machineId !== machineId) return;
    if (e.type === "brain.done") return streamed();
    const event = e.type === "brain.event" ? parseBrainEvent(e.event) : null;
    if (event?.type === "text_delta") hear?.(event.text);
    else if (event?.type === "limit") resetsAt = event.resetsAt;
    else if (event?.type === "usage" && event.source === "plan")
      void recordPlanUsage(deps.db, {
        orgId: call.orgId,
        agentId,
        kind: "voice",
        personId: ai.personId,
        provider: plan.kind,
        machineId,
        accountId: plan.account?.id ?? null,
        ...(event.model ? { model: event.model } : {}),
        inputTokens: event.input,
        outputTokens: event.output,
        cacheReadTokens: event.cacheRead ?? 0,
        cacheWriteTokens: event.cacheWrite ?? 0,
      }).catch(() => {});
  });
  const failed = (event: BrainEvent) => {
    const failure = withFailureCause(event) as Failure;
    const code = SAME_AS[failure.code] ?? failure.code;
    return { failed: { ...failure, code, ...(resetsAt ? { resetsAt } : {}) } };
  };
  const request: BrainTurnRequest = {
    ...common,
    runId,
    system: "",
    prompt: ".",
    mcp: { token: "" },
    inCall: true,
    voice,
  };
  try {
    const reply = await deps.hub.call<"brain.turn">(
      machineId,
      { op: "brain.turn", ...request },
      { signal, whilePaused: standing === "after" },
    );
    const final: WireBrainEvent | null = parseBrainEvent(reply?.final);
    await Promise.race([streamEnd, Bun.sleep(LAST_EVENTS_MS)]);
    if (final?.type !== "done")
      return failed((final as BrainEvent | null) ?? claudeCodeCallError(new Error("The answer has no end")));
    const process = s.open.get(common.session.id);
    if (process) process.ready = true;
    return { text: final.text };
  } catch (error) {
    return failed(claudeCodeCallError(error));
  } finally {
    const process = s.open.get(common.session.id);
    if (process) process.usedAt = Date.now();
    setTimeout(off, USAGE_WAIT_MS);
  }
}

/** What a voice reply hands over, once core knows it is live and what holds now. */
export interface OwnVoiceInput {
  call: CallRow;
  agentId: string;
  seat: { ai: unknown; invitedByUserId: string | null };
  /** The right hand thinks on each person's own AI: what stops it for one says nothing of the others. */
  lodi: boolean;
  /** Whose words it answers; null: nobody's the service named. */
  speaker: string | null;
  /** The outside meeting the call is, whose people hear the answer and never a reason. */
  meeting: { byUserId: string | null; seesPeople: boolean } | null;
  /** In an outside meeting, whose turn it answers. */
  standing?: VoiceStanding;
  system: string;
  messages: VoiceTurn["messages"];
  notes: string;
  pictures: NonNullable<VoiceTurn["pictures"]>;
  /** The same turn as a model called on a key reads it. */
  onKey: (model: string) => Pick<GatewayCall, "messages" | "tools"> & { maxTokens: number };
  /** The language its line is said in when it can't answer. */
  locale: () => Promise<AppLocale>;
  signal?: AbortSignal;
}

/** Whose AI rules hold: who spoke, else who brought the agent; in an outside meeting, who sent it there. */
const askerOf = (input: Pick<OwnVoiceInput, "speaker" | "meeting" | "seat">) =>
  input.meeting ? input.meeting.byUserId : (input.speaker ?? input.seat.invitedByUserId);

const opensWithOwn = (meeting: OwnVoiceInput["meeting"]) => !meeting || meeting.seesPeople;

/** An agent's prompt and what it is told of the call, as one text a CLI's process reads once. */
const wholeSystem = (system: string, own?: string) => [system, own].filter(Boolean).join("\n\n");

/** Refused before a word: sent again to another AI, once. The rest would only fail again. */
const TRY_AGAIN: ReadonlySet<string> = new Set([
  "busy",
  "plan_limit",
  "not_logged_in",
  "account_on_hold",
  "machine_offline",
]);

/**
 * An agent's spoken answer on its own AI (ADR 0298): the plan it thinks with, on its computer, or the workspace's key.
 * Its deadlines are held here, and so is its end: at most one more try, only while nothing was said, the first one
 * stopped before it. When its AI can't answer it is refused with `call.ai`, the cause and the line to say.
 */
export async function ownVoiceReply(deps: VoiceAiDeps, input: OwnVoiceInput, onDelta: (text: string) => void) {
  const { call, agentId } = input;
  const s = seenOf(call.id, agentId);
  closeStale(s, call);
  const asker = askerOf(input);
  const deadlines = { ...DEADLINES, ...deps.voiceDeadlines };
  let ai = await voiceAi(deps, call, agentId, asker);
  let waited = false;
  let startedAt = Date.now();
  for (let again = true; ; again = false) {
    if (!waited && !ai.on && ai.cannot.code === "getting_ready" && ai.cannot.machineId) {
      waited = true;
      await computerBackSoon(deps.hub, ai.cannot.machineId, {
        waitMs: deadlines.back,
        wakeWaitMs: deadlines.back,
        why: "call",
        ...(input.signal ? { signal: input.signal } : {}),
        canceled: () => input.signal?.aborted === true,
      });
      ai = await voiceAi(deps, call, agentId, asker, true);
      startedAt = Date.now();
    }
    if (input.signal?.aborted) throw left();
    if (!ai.on) return refuse(deps, input, ai.cannot);
    const warm = ai.on === "computer" && s.open.get(sessionOf(call, agentId, ai.plan, input.standing).id)?.ready;
    const each = ai.on === "computer" && !staysOpen(ai.plan);
    const a = listen({
      until: startedAt + (each ? deadlines.each : warm ? deadlines.open : deadlines.first),
      gapMs: deadlines.gap,
      ...(input.signal ? { signal: input.signal } : {}),
      say: onDelta,
    });
    if (ai.on === "computer") {
      const [first, ...rest] = input.messages;
      // Its own prompt opens the conversation: a CLI reads it once, with the system. A voice service that tells nobody
      // apart in an outside meeting sends none, and its first words are a stranger's.
      const own = opensWithOwn(input.meeting) && first?.role === "user" && rest.length > 0 ? first.content : null;
      const voice: VoiceTurn = {
        callId: call.id,
        system: wholeSystem(input.system, own ?? undefined),
        messages: own === null ? input.messages : rest,
        notes: input.notes,
        ...(input.pictures.length ? { pictures: input.pictures } : {}),
      };
      const { hub } = deps;
      if (hub)
        turnOnComputer({ ...deps, hub }, call, agentId, ai, voice, input.standing, a).then(
          (turn) => {
            if ("failed" in turn) return a.end(turn);
            if (a.said() === 0) a.hear(turn.text);
            a.end("done");
          },
          (error) => a.end({ failed: claudeCodeCallError(error) as Failure }),
        );
    } else {
      const { agent, personId } = ai;
      const { maxTokens, ...turn } = input.onKey(agent.model);
      deps.gateway
        .stream({
          ...turn,
          orgId: call.orgId,
          agentId,
          agent,
          kind: "voice",
          ownKeyOnly: true,
          personId,
          effort: "none",
          system: input.system,
          maxTokens: modelInfo(agent.model)?.leastThinking === "off" ? maxTokens : Math.max(maxTokens, THINKING_TOKENS),
          signal: a.signal,
          onDelta: a.hear,
        })
        .then(
          () => a.end("done"),
          (error: unknown) => a.end({ failed: keyFailure(error, s) }),
        );
    }
    const ended = await a.ended;
    if (ended === "hung_up") throw left();
    if (ended === "done") {
      const failing = s.misses > 1;
      s.misses = 0;
      if (input.seat.ai || failing) void lookAtSeat(deps, call, agentId, true).catch(() => {});
      return;
    }
    if (a.said() > 0) {
      if (typeof ended === "object" && ai.on === "computer")
        await refused(deps, call, agentId, s, ai, ended.failed, input.standing);
      await missed(deps, call, agentId);
      throw new ConflictError("The answer stopped midway", typeof ended === "object" ? ended.failed.code : "timeout");
    }
    if (ended === "late" || ended === "silent") return refuse(deps, input, NO_ANSWER);
    const { failed } = ended;
    const plan = ai.on === "computer" ? ai.plan : null;
    if (ai.on === "computer") await refused(deps, call, agentId, s, ai, failed, input.standing);
    else s.ais.clear();
    // No room there this instant: a moment for something to end.
    if (failed.code === "busy") await Bun.sleep(BUSY_MS);
    ai = await voiceAi(deps, call, agentId, asker);
    const modelGone = failed.cause === "model_unavailable" && ai.on === "computer" && ai.plan.model !== plan?.model;
    if (!ai.on || (again && plan && (TRY_AGAIN.has(failed.code) || modelGone))) continue;
    return refuse(deps, input, NO_ANSWER);
  }
}

/** What the agent's answers in an outside meeting are given, once its voice service said (`ownVoiceWarm`). */
export const givenInMeeting = (callId: string, agentId: string) => seen.get(`${callId}:${agentId}`)?.given;

/** Once is a slow moment; twice in a row, everyone sees it. */
async function missed(deps: VoiceAiDeps, call: CallRow, agentId: string) {
  if (++seenOf(call.id, agentId).misses > 1) await writeSeat(deps, call, agentId, { code: "failing" }).catch(() => {});
}

const left = () => new ConflictError("The voice service hung up", "call.hung_up");

/** A key's call that failed: a budget or a limit it met is what the next look finds. */
function keyFailure(error: unknown, s: Seen): Failure {
  if (error instanceof BudgetExceededError && !error.byReservations)
    s.budget = { spent: error.spentNanoUsd, budget: error.budgetNanoUsd };
  const code =
    error instanceof MissingCredentialError
      ? "no_key"
      : error instanceof PersonLimitError || error instanceof BudgetExceededError
        ? "budget"
        : "model_failed";
  return failure(code, (error as Error)?.message ?? String(error));
}

/** A computer's refusal, kept where the next look finds it. */
async function refused(
  deps: VoiceAiDeps,
  call: CallRow,
  agentId: string,
  s: Seen,
  ai: OnComputer,
  failure: Failure,
  standing: VoiceStanding | undefined,
) {
  const { plan, machineId } = ai;
  s.ais.clear();
  const process = s.open.get(sessionOf(call, agentId, plan, standing).id);
  if (process) process.ready = false;
  noteModelRefusal(plan.kind, plan as Pick<BrainTurn, "model" | "session" | "account">, failure);
  const { code, message } = failure;
  const why: BrainUnavailability = { code, message };
  const at = plan.account?.id ?? OWN_SIGN_IN;
  if (code === "plan_limit") {
    const limit = await notePlanRefusal(deps.db, call.orgId, machineId, plan, failure);
    // A model's own limit is kept on its account, where the next look reads it.
    if (limit.scope) return publishAccountsChanged(deps.pubsub, call.orgId, machineId).catch(() => {});
    notePlanLimit(machineId, plan.kind, limit.resetsAt, Date.now(), plan.account?.id);
    s.refused.set(at, { why: { ...why, ...limit }, until: 0 });
  } else if (
    UNAVAILABLE_CODES.has(code) &&
    code !== "busy" &&
    code !== "machine_offline" &&
    code !== "machine_paused"
  ) {
    s.refused.set(at, { why, until: Date.now() + REFUSED_MS });
  }
}

/** The agent can't answer: its seat says so, who sent it to an outside meeting hears why, and the service its line. */
async function refuse(deps: VoiceAiDeps, input: OwnVoiceInput, why: Cannot): Promise<never> {
  const { call, agentId, meeting } = input;
  const s = seenOf(call.id, agentId);
  if (why.code === "failing") await missed(deps, call, agentId);
  else await lookAtSeat(deps, call, agentId).catch(() => {});
  const { key, params } = why.line;
  if (meeting?.byUserId && why.code !== "failing" && why.code !== "getting_ready" && !s.told.has(why.code)) {
    s.told.add(why.code);
    const at = { orgId: call.orgId, channelId: call.channelId, userId: meeting.byUserId };
    await tellSurfaceMeeting(deps, at, (locale) => serverText(locale, key, params ?? {})).catch(() => {});
  }
  const locale = await input.locale();
  const say = meeting ? serverText(locale, "call.aiSay.outside") : serverText(locale, key, params ?? {});
  throw unanswered(why.code, say, !meeting && (why.personal === true || input.lodi));
}

const unanswered = (ai: CallAiCode, say: string, forYou: boolean) =>
  new ConflictError(`The agent's AI can't answer now (${ai})`, "call.ai", { ai, say, forYou });

/** The agent answers only people someone chose, and this one isn't among them. */
export const notTheirs = (locale: AppLocale) => unanswered(NOT_THEM.code, serverText(locale, NOT_THEM.line.key), true);

/** An admin paused every agent while it was in the call: it says so, or in an outside meeting that it can't answer. */
export const pausedInCall = (locale: AppLocale, outside: boolean) =>
  unanswered("failing", serverText(locale, outside ? "call.aiSay.outside" : "standing.agentsPaused"), false);

// ── After the call ───────────────────────────────────────────────────────────

/**
 * The CLIs that take the prompt as one argument of the command line: how much of one the computer's program sends
 * (`cursorPrompt`; past it the start is dropped), in characters on Windows and in bytes on Linux, which refuses more. A
 * longer call is read there in parts.
 */
const ARGUMENT_KINDS: ReadonlySet<string> = new Set(["cursor", "antigravity", "grok"]);
const ARGUMENT_MAX = 120_000;
const WINDOWS_ARGUMENT_MAX = 24_000;
/** What the computer's program adds around what it is given (`voicePrompt`). */
const ARGUMENT_WRAP = 500;

export interface WrittenAsk {
  system: string;
  /** What comes before `text`, whole for whoever reads only a part of it. */
  head: string;
  /** What is read, line by line. */
  text: string;
  /** What its JSON answer must be. */
  schema: Record<string, unknown>;
  /** Output tokens on a key, a try each: an answer cut off is asked for again with more room. */
  maxTokens: readonly [number, number];
}
/** Why an agent's AI writes nothing now. */
export type CannotWrite = CallAgentAi & { agentId: string };
/**
 * `parts`: an answer for each part `text` was read in, in order, one when its AI read it whole. `cannot`: nobody's AI
 * could, and why each; `error`: one was asked, and failed.
 */
export type Written = { parts: Record<string, unknown>[] } | { cannot: CannotWrite[]; error?: unknown };

/** How many times an agent's AI may fail at the same text, whatever another one's is waited for: the job's own tries. */
const WRITE_TRIES = 4;
// ponytail: per process; a replica that never saw it fail asks as many times again.
const writeFailures = new TtlCache<{ times: number; error: unknown }>(12 * 3600_000, CALLS_KEPT);

/** The answer's JSON when it is what was asked for, else null. A field nobody asked for is no reason to refuse it. */
function asAsked(text: string, schema: Record<string, unknown>) {
  try {
    const value = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
    const loose = JSON.parse(JSON.stringify(schema), (key, v) => (key === "additionalProperties" ? undefined : v));
    return validateJson(loose, value).length ? null : (value as Record<string, unknown>);
  } catch {
    return null;
  }
}

/**
 * Whose AI may write for each agent of a call that is over: who brought it, whom it answered, then whoever was there with
 * it. Not the last for the right hand, which would think on the plan of someone who never asked it anything.
 */
async function writesFor(deps: VoiceAiDeps, call: CallRow) {
  const { db } = deps;
  const meeting = await outsideMeetingOf(db, call);
  const seats = await db
    .select({
      agentId: callParticipants.agentId,
      userId: callParticipants.userId,
      invitedBy: callParticipants.invitedByUserId,
      guest: callParticipants.guest,
      joinedAt: callParticipants.joinedAt,
      leftAt: callParticipants.leftAt,
    })
    .from(callParticipants)
    .where(eq(callParticipants.callId, call.id));
  const lines = await db
    .select({ speaker: callUtterances.speaker })
    .from(callUtterances)
    .where(eq(callUtterances.callId, call.id))
    .orderBy(asc(callUtterances.startMs));
  const people = seats.flatMap((p) => (p.userId && p.joinedAt && !p.guest ? [{ ...p, userId: p.userId }] : []));
  const over = (call.endedAt ?? new Date()).getTime();
  return (agent: Agent): (string | null)[] => {
    if (meeting) return [meeting.byUserId];
    const seat = seats.find((p) => p.agentId === agent.id);
    const asked = new Set(
      lines.flatMap((_, i) => (lines[i + 1]?.speaker === `a:${agent.id}` ? [lines[i]?.speaker] : [])),
    );
    const answered = people.filter((p) => asked.has(`u:${p.userId}`));
    const { joinedAt, leftAt } = seat ?? {};
    const beside =
      isRightHand(agent) || !joinedAt
        ? []
        : people.filter(
            (p) =>
              (p.joinedAt?.getTime() ?? over) <= (leftAt?.getTime() ?? over) &&
              joinedAt.getTime() <= (p.leftAt?.getTime() ?? over),
          );
    const all = [seat?.invitedBy ?? null, ...[...answered, ...beside].map((p) => p.userId)];
    const named = [...new Set(all.filter((id) => id !== null))];
    return named.length ? named : [null];
  };
}

/**
 * What a call leaves written once it is over, on the AI of an agent that was in it (ADR 0298): each one's in turn, as
 * its spoken answers' is chosen (`voiceAi`), for each of the people it may write for (`writesFor`). Never on the server's
 * key. A pause of all agents doesn't stop it: the call is over, and no agent acts in it.
 */
export async function writeOnOwnAi(
  deps: VoiceAiDeps,
  call: CallRow,
  agentIds: string[],
  ask: WrittenAsk,
): Promise<Written> {
  const { db } = deps;
  await assertCanWork(db, call.orgId);
  const peopleOf = await writesFor(deps, call);
  const cannot: CannotWrite[] = [];
  let error: unknown;
  for (const agentId of agentIds) {
    const agent = await getAgent(db, call.orgId, agentId);
    if (!agent || agent.archivedAt || (await operatorRefusal(db, call.orgId, agentId))) continue;
    const key = `${call.id}:${agentId}`;
    const before = writeFailures.get(key);
    if (before && before.times >= WRITE_TRIES) {
      error = before.error;
      continue;
    }
    try {
      for (const person of peopleOf(agent)) {
        const written = await writeAs(deps, call, agentId, person, ask);
        if ("parts" in written) return written;
        // Each person's, as one of them may have an AI that comes back.
        const { code, reason, resetsAt } = written.cannot;
        cannot.push({ agentId, code, ...(reason ? { reason } : {}), ...(resetsAt ? { resetsAt } : {}) });
        // The same for whoever asks, but for the right hand, which thinks on each person's own.
        if (!written.cannot.personal && !isRightHand(agent)) break;
      }
    } catch (e) {
      error = e;
      writeFailures.set(key, { times: (before?.times ?? 0) + 1, error });
    } finally {
      // Its process read the whole call: nothing keeps it open.
      for (const p of seenOf(call.id, agentId).open.values()) void p.close().catch(() => {});
      seen.delete(key);
    }
  }
  return { cannot, ...(error === undefined ? {} : { error }) };
}

/** One agent's try for one person: its next account or the workspace's key where its first one refuses. */
async function writeAs(
  deps: VoiceAiDeps,
  call: CallRow,
  agentId: string,
  person: string | null,
  ask: WrittenAsk,
): Promise<{ parts: Record<string, unknown>[] } | { cannot: Cannot }> {
  const s = seenOf(call.id, agentId);
  for (let refusals = 0; ; refusals++) {
    const ai = await voiceAi(deps, call, agentId, person, true);
    if (!ai.on) {
      if (ai.cannot.machineId) void deps.hub?.wake?.(ai.cannot.machineId, "call").catch(() => {});
      return ai;
    }
    let failed: Failure | undefined;
    const parts: Record<string, unknown>[] = [];
    const texts = readIn(ai, ask);
    for (const [i, text] of texts.entries()) {
      const part =
        texts.length > 1 ? `This is part ${i + 1} of ${texts.length} of the call, and only this part is yours.` : "";
      const written = await writePart(deps, call, agentId, ai, ask, text, part);
      if ("failed" in written) {
        failed = written.failed;
        break;
      }
      parts.push(written.value);
    }
    if (!failed) return { parts };
    if (ai.on === "computer") await refused(deps, call, agentId, s, ai, failed, "after");
    // No room on its computer this moment.
    if (failed.code === "busy") return { cannot: NO_ANSWER };
    // What refused it is what the next look finds, and passes over.
    const passed = TRY_AGAIN.has(failed.code) || WRITE_AGAIN.has(failed.code) || failed.cause === "model_unavailable";
    if (refusals > 2 || !passed) throw new Error(`the agent's AI failed: ${failed.code}`);
  }
}

/** A key's refusals that the next look knows of, beside `TRY_AGAIN`. */
const WRITE_AGAIN: ReadonlySet<string> = new Set(["no_key", "budget"]);

/** The text as this AI can read it: whole, or in the parts its CLI's command line has room for, each with `head`. */
function readIn(ai: OnKey | OnComputer, ask: WrittenAsk): string[] {
  if (ai.on === "key" || !ARGUMENT_KINDS.has(ai.plan.kind)) return [ask.head + ask.text];
  // Grok's prompt goes in a file there.
  const windows = ai.os === "windows" && ai.plan.kind !== "grok";
  const sizeOf = windows ? (text: string) => text.length : (text: string) => Buffer.byteLength(text);
  const taken = sizeOf(ask.system) + sizeOf(askedAs(ask.schema)) + sizeOf(ask.head) + ARGUMENT_WRAP;
  const room = Math.max(2_000, (windows ? WINDOWS_ARGUMENT_MAX : ARGUMENT_MAX) - taken);
  return splitLines(ask.text, room, sizeOf).map((t) => ask.head + t);
}

/** In words too: a CLI takes no schema, nor does every model on a key. */
const askedAs = (schema: Record<string, unknown>) =>
  `The call is over. Answer now with one JSON object and nothing else: no words around it, no code fence. It must be valid for this JSON Schema:\n${JSON.stringify(schema)}`;

/** One text's answer, asked for once more when it isn't the JSON asked for. */
async function writePart(
  deps: VoiceAiDeps,
  call: CallRow,
  agentId: string,
  ai: OnKey | OnComputer,
  ask: WrittenAsk,
  text: string,
  part: string,
): Promise<{ value: Record<string, unknown> } | { failed: Failure }> {
  const how = [part, askedAs(ask.schema)].filter(Boolean).join("\n");
  for (const maxTokens of ask.maxTokens) {
    const again = maxTokens !== ask.maxTokens[0];
    const said = again ? `Your last answer was not that JSON object, whole and valid. Write it again.\n${how}` : how;
    const turn = await writeOnce(deps, call, agentId, ai, ask, text, said, maxTokens);
    if ("failed" in turn) return turn;
    const value = asAsked(turn.text, ask.schema);
    if (value) return { value };
  }
  throw new Error("the answer was not the JSON asked for");
}

async function writeOnce(
  deps: VoiceAiDeps,
  call: CallRow,
  agentId: string,
  ai: OnKey | OnComputer,
  ask: WrittenAsk,
  text: string,
  how: string,
  maxTokens: number,
): Promise<{ text: string } | { failed: Failure }> {
  const signal = AbortSignal.timeout({ ...DEADLINES, ...deps.voiceDeadlines }.write);
  if (ai.on === "key") {
    try {
      const { text: written } = await deps.gateway.stream({
        orgId: call.orgId,
        agentId,
        agent: ai.agent,
        kind: "voice",
        ownKeyOnly: true,
        whilePaused: true,
        personId: ai.personId,
        system: ask.system,
        messages: [{ role: "user", content: `${text}\n\n${how}` }],
        maxTokens,
        ...(modelInfo(ai.agent.model)?.structuredOutput === false ? {} : { outputSchema: ask.schema }),
        signal,
        onDelta: () => {},
      });
      return { text: written };
    } catch (error) {
      return { failed: keyFailure(error, seenOf(call.id, agentId)) };
    }
  }
  const { hub } = deps;
  if (!hub) return { failed: failure("machine_offline", "No computers here") };
  const voice: VoiceTurn = {
    callId: call.id,
    system: ask.system,
    messages: [{ role: "user", content: text }],
    notes: how,
  };
  return turnOnComputer({ ...deps, hub }, call, agentId, ai, voice, "after", { signal });
}

// ── The seat ─────────────────────────────────────────────────────────────────

const here = inArray(callParticipants.state, ["in", "joining"]);

/** What the call shows of an agent's AI (null: nothing); told to it when it changed. */
async function writeSeat(deps: VoiceAiDeps, call: CallRow, agentId: string, ai: CallAgentAi | null) {
  const changed = await deps.db
    .update(callParticipants)
    .set({ ai })
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.agentId, agentId),
        here,
        ai ? sql`${callParticipants.ai} is distinct from ${JSON.stringify(ai)}::jsonb` : isNotNull(callParticipants.ai),
      ),
    )
    .returning({ id: callParticipants.id });
  if (changed.length) await publishCall(deps, call, "call.updated");
}

/**
 * Whom an agent in the call can't answer now, and why, on its seat for everyone to see: looked at as it joins, as a
 * person joins, when an answer was refused and every `CALL_AI_EVERY_MS` (`CALL_READY_EVERY_MS`) while something is wrong.
 * One cause at a time.
 * `answered`: it just answered, so it no longer counts as failing. Its computer is wanted from here on.
 */
export async function lookAtSeat(deps: VoiceAiDeps, call: CallRow, agentId: string, answered = false) {
  const { db } = deps;
  const rows = await db
    .select({
      agentId: callParticipants.agentId,
      userId: callParticipants.userId,
      ai: callParticipants.ai,
      invitedBy: callParticipants.invitedByUserId,
      builtin: agents.builtin,
    })
    .from(callParticipants)
    .leftJoin(agents, eq(agents.id, callParticipants.agentId))
    .where(and(eq(callParticipants.callId, call.id), here));
  const seat = rows.find((r) => r.agentId === agentId);
  if (!seat) return;
  if (!(await callsOnOwnAi(deps, call.orgId))) return writeSeat(deps, call, agentId, null);
  const meeting = await outsideMeetingOf(db, call);
  const inside = meeting ? [meeting.byUserId] : rows.flatMap((r) => (r.userId ? [r.userId] : []));
  const people = inside.length ? inside : [seat.invitedBy];
  const s = seenOf(call.id, agentId);
  const unable: { person: string | null; why: Cannot }[] = [];
  let machineId: string | undefined;
  let everyone = false;
  for (const person of people) {
    const ai = await voiceAi(deps, call, agentId, person, true);
    machineId ??= ai.on === "computer" ? ai.machineId : ai.on ? undefined : ai.cannot.machineId;
    // A slow moment of its AI is an answer's to find (`missed`), not a look's.
    if (ai.on || ai.cannot.code === "failing") continue;
    unable.push({ person, why: ai.cannot });
    // The same for whoever asks, but for the right hand, which thinks on each person's own.
    everyone = !ai.cannot.personal && !isRightHand(seat);
    if (everyone) break;
  }
  if (machineId) void deps.hub?.wake?.(machineId, "call").catch(() => {});
  const why = (unable.find((u) => !u.why.personal) ?? unable[0])?.why;
  if (why?.code !== "getting_ready") delete s.readyingAt;
  if (!why) {
    if ((seat.ai as CallAgentAi | null)?.code !== "failing" || answered) await writeSeat(deps, call, agentId, null);
    return;
  }
  const them = unable.flatMap((u) => (u.why.code === why.code && u.person ? [u.person] : []));
  if (!why.personal && them.length === people.length) everyone = true;
  await writeSeat(deps, call, agentId, {
    code: why.code,
    ...(why.reason ? { reason: why.reason } : {}),
    ...(why.resetsAt ? { resetsAt: why.resetsAt } : {}),
    ...(everyone || !them.length ? {} : { people: them.sort() }),
  });
  if (why.code === "getting_ready") s.readyingAt ??= Date.now();
  const soon = s.readyingAt !== undefined && Date.now() - s.readyingAt < READY_SOON_MS;
  await lookAgain(deps, call, soon ? CALL_READY_EVERY_MS : CALL_AI_EVERY_MS);
}

/** One look for the whole call at a time, however many agents and joins ask for it. */
async function lookAgain(deps: VoiceAiDeps, call: CallRow, everyMs: number) {
  const at = (deps.now?.() ?? new Date()).getTime() + everyMs;
  await enqueue(deps.db, {
    orgId: call.orgId,
    kind: CALL_AI_JOB,
    payload: { callId: call.id },
    dedupeKey: `${CALL_AI_JOB}:${call.id}:${Math.floor(at / everyMs)}`,
    runAt: new Date(at),
  });
}

/** The `call.ai` job: every agent in the call, looked at again. */
export async function lookAtCallAis(deps: VoiceAiDeps, callId: string) {
  const [call] = await deps.db.select().from(calls).where(eq(calls.id, callId));
  if (call?.state !== "live") return;
  const seats = await deps.db
    .select({ agentId: callParticipants.agentId })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, callId), eq(callParticipants.kind, "agent"), here));
  await Promise.all(seats.map((p) => p.agentId && lookAtSeat(deps, call, p.agentId)));
  // Whoever just came may be the first to leave it in doubt whom a line is for. The job never waits on a computer.
  void openDecider(deps, call).catch(() => {});
}

/**
 * The agents of a turn that can't answer its speaker now and weren't named in it. One whose computer is on its way
 * back stays: it says so. The service names the speaker as the call shows them: nobody by that name, or two, leaves
 * everyone in.
 */
export async function unableToAnswer(
  deps: VoiceAiDeps,
  call: CallRow,
  input: Pick<WhoInput, "speaker" | "turn" | "agents" | "possiblySaid">,
): Promise<Set<string>> {
  if (!(await callsOnOwnAi(deps, call.orgId))) return new Set();
  const meeting = await outsideMeetingOf(deps.db, call);
  const named = meeting
    ? [{ id: meeting.byUserId }]
    : await deps.db
        .select({ id: callParticipants.userId })
        .from(callParticipants)
        .innerJoin(users, eq(users.id, callParticipants.userId))
        .where(and(eq(callParticipants.callId, call.id), here, eq(sql`trim(${users.name})`, input.speaker.trim())));
  const speaker = named[0]?.id;
  if (!speaker || named.length > 1) return new Set();
  const said = (name: string) => name === input.possiblySaid || nameAt(input.turn, name) >= 0;
  const out = await Promise.all(
    input.agents.map(async ({ agentId, name }) => {
      if (said(name)) return [];
      const ai = await voiceAi(deps, call, agentId, speaker).catch(() => null);
      return ai && !ai.on && ai.cannot.code !== "getting_ready" ? [agentId] : [];
    }),
  );
  return new Set(out.flat());
}

// ── Who answers next ─────────────────────────────────────────────────────────

/**
 * The AI that decides who answers in a call: of the first agent to have joined whose AI works now and answers at once (a
 * key, or a process that stays open), asked for whoever brought it, so one process serves every speaker. On its plan's
 * everyday model or its key's small one, whatever the agent speaks with. Null: nobody's can.
 */
async function decider(deps: VoiceAiDeps, call: CallRow) {
  const { db } = deps;
  const meeting = await outsideMeetingOf(db, call);
  const seats = await db
    .select({ agentId: callParticipants.agentId, invitedByUserId: callParticipants.invitedByUserId })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), isNotNull(callParticipants.agentId), here))
    .orderBy(asc(callParticipants.joinedAt), asc(callParticipants.id));
  for (const { agentId, invitedByUserId } of seats) {
    if (!agentId || gone(call.id, agentId)) continue;
    const s = seenOf(call.id, agentId);
    if (s.deciding.until > Date.now()) continue;
    closeStale(s, call);
    const by = meeting ? meeting.byUserId : invitedByUserId;
    const ai = await voiceAi(deps, call, agentId, by).catch(() => null);
    if (ai?.on === "key") {
      const { model } = await lineModel(db, ai.agent, "small");
      const agent = { ...ai.agent, model: model ?? ai.agent.model };
      // A line with no small model of its own decides on the one it speaks with.
      const small = await deps.gateway.hasModelCredential(agent, true);
      return { agentId, s, ai: { ...ai, agent: small ? agent : ai.agent } };
    }
    if (ai?.on !== "computer" || !staysOpen(ai.plan) || ai.protocol < VOICE_YIELDS_PROTOCOL) continue;
    const { id } = sessionOf(call, agentId, ai.plan, "who");
    const full = processesOf(agentId).length >= AGENT_PROCESSES;
    if (full && !s.open.has(id)) continue;
    return { agentId, s, ai: { ...ai, plan: spokenModel({ ...ai.plan, model: AUTO_MODEL }) as ComputerPlan } };
  }
  return null;
}

/** Opens the process that will decide, once a line may be for more than one: one person with one agent asks nothing. */
async function openDecider(deps: VoiceAiDeps, call: CallRow) {
  if (!(await callsOnOwnAi(deps, call.orgId))) return;
  const there = await deps.db
    .select({ agentId: callParticipants.agentId })
    .from(callParticipants)
    .innerJoin(calls, and(eq(calls.id, callParticipants.callId), eq(calls.state, "live")))
    .where(and(eq(callParticipants.callId, call.id), here));
  const stay = there.filter((p) => !gone(call.id, p.agentId));
  const doubt = stay.length > 2 && stay.some((p) => !p.agentId);
  if (!doubt && !(await outsideMeetingOf(deps.db, call))) return;
  const by = await decider(deps, call);
  if (by?.ai.on === "computer") await openProcess(deps, call, by.agentId, by.s, by.ai, "who", WHO_LIST_SYSTEM);
}

/**
 * Who answers a person's line, on the agents' own AI (`decider`), never the server's key: a rule where none can decide
 * now, or the one asked refuses. Too slow, or `hungUp`: it throws, and nobody answers. What fails here says nothing of
 * the agent's own answers, so its seat shows nothing of it; another agent decides the next lines meanwhile.
 */
export async function decideOnOwnAi(
  deps: VoiceAiDeps,
  call: CallRow,
  input: WhoInput,
  hungUp?: AbortSignal,
): Promise<WhoDecision> {
  const late = AbortSignal.timeout({ ...DEADLINES, ...deps.voiceDeadlines }.who);
  const signal = hungUp ? AbortSignal.any([late, hungUp]) : late;
  if (signal.aborted) throw left();
  const over = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(hungUp?.aborted ? left() : new Error("No answer in time")), {
      once: true,
    });
  });
  const decided = async () => {
    const by = await decider(deps, call);
    if (!by || signal.aborted) return whoByRule(input);
    const { s, ai } = by;
    const startedAt = Date.now();
    const passOver = (ms: number) => {
      s.deciding = { ...s.deciding, misses: 0, until: Date.now() + ms };
      void openDecider(deps, call).catch(() => {});
    };
    const { call: roster, turn, keys } = whoPrompt(input);
    const told = await askWho(deps, call, by.agentId, ai, roster, turn, signal);
    if (signal.aborted) {
      // Lines asked at once wait on one process: they are late together, for one slow moment.
      if (!hungUp?.aborted && startedAt >= s.deciding.missedAt) {
        s.deciding.missedAt = Date.now();
        if (++s.deciding.misses > 1) passOver(REFUSED_MS);
      }
      return whoByRule(input);
    }
    if ("failed" in told) {
      const { code } = told.failed;
      if (ai.on === "computer")
        noteModelRefusal(ai.plan.kind, ai.plan as Pick<BrainTurn, "model" | "session" | "account">, told.failed);
      passOver(code === "busy" || code === "machine_offline" ? CALL_READY_EVERY_MS : REFUSED_MS);
      return whoByRule(input);
    }
    s.deciding.misses = 0;
    const on = ai.on === "computer" ? "plan" : "key";
    if (parseAside(told.text)) return { answer: [], aside: true, reason: `${on} aside` };
    const answer = parseWho(told.text, keys);
    return { answer, reason: `${on} ${answer.length}` };
  };
  return Promise.race([decided(), over]);
}

/**
 * The question to the AI that decides. The call goes with each line, not with what a process reads once: people come and
 * go, and another text there would start another process.
 */
async function askWho(
  deps: VoiceAiDeps,
  call: CallRow,
  agentId: string,
  ai: OnKey | OnComputer,
  roster: string,
  turn: string,
  signal: AbortSignal,
): Promise<{ text: string } | { failed: Failure }> {
  if (ai.on === "computer") {
    const { hub } = deps;
    if (!hub) return { failed: failure("machine_offline", "No computers here") };
    const notes = `${roster}\n\n${turn}`;
    const voice: VoiceTurn = { callId: call.id, system: WHO_LIST_SYSTEM, messages: [], notes, yields: true };
    return turnOnComputer({ ...deps, hub }, call, agentId, ai, voice, "who", { signal });
  }
  try {
    return await deps.gateway.stream({
      orgId: call.orgId,
      agentId,
      agent: ai.agent,
      kind: "voice",
      ownKeyOnly: true,
      personId: ai.personId,
      effort: "none",
      system: WHO_LIST_SYSTEM,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: roster, cache: true },
            { type: "text", text: turn },
          ],
        },
      ],
      maxTokens: modelInfo(ai.agent.model)?.leastThinking === "off" ? WHO_MAX_TOKENS : THINKING_TOKENS,
      signal,
      onDelta: () => {},
    });
  } catch (error) {
    return { failed: failure("model_failed", (error as Error)?.message ?? String(error)) };
  }
}

// ── Before it speaks, and after ──────────────────────────────────────────────

/** Its process there opened, or found open, before it is asked anything. The CLIs that start each time have none. */
async function openProcess(
  deps: VoiceAiDeps,
  call: CallRow,
  agentId: string,
  s: Seen,
  ai: OnComputer,
  standing: VoiceStanding | undefined,
  system: string,
) {
  if (!staysOpen(ai.plan) || !deps.hub) return;
  const request = await requestOf(deps, call, agentId, ai, standing);
  // It left meanwhile: nothing would close what opens now.
  if (seen.get(`${call.id}:${agentId}`) !== s) return;
  starts(deps, s, call.id, agentId, ai, request, standing);
  const reply = await deps.hub.call<"brain.warm">(
    ai.machineId,
    {
      op: "brain.warm",
      ...request,
      voice: { callId: call.id, system, ...(standing === "who" ? { yields: true as const } : {}) },
    },
    { timeoutMs: WARM_CALL_MS },
  );
  const process = s.open.get(request.session.id);
  if (process && reply.open) process.ready = true;
}

/**
 * The agent will speak (`system`, `own`: what its answers will be given), or no longer (`end`). Its computer is woken,
 * and Claude Code's process opened; the CLIs that start at each answer have nothing to open. What fails here says
 * nothing: the answer finds out.
 */
export async function ownVoiceWarm(
  deps: VoiceAiDeps,
  input: Pick<OwnVoiceInput, "call" | "agentId" | "seat" | "meeting" | "standing" | "system"> & {
    own?: string;
    end?: boolean;
  },
) {
  const { call, agentId, meeting, standing } = input;
  const key = `${call.id}:${agentId}`;
  const s = seenOf(call.id, agentId);
  const known = new Set(s.open.keys());
  const left = input.end === true;
  // After the last one known, though another computer's clock is ahead.
  const at = Math.max(Date.now(), (moves.get(key)?.at ?? 0) + 1);
  moved(key, left, at);
  void deps.pubsub
    .publish(CALL_AGENTS_TOPIC, { type: "call.agent", from: THIS_PROCESS, key, left, at })
    .catch(() => {});
  const on = await callsOnOwnAi(deps, call.orgId);
  const asker = askerOf({ ...input, speaker: null });
  if (input.end) {
    void openDecider(deps, call).catch(() => {});
    if (!on) return;
    // Opened by a process of this server that stopped since: the one who brought the agent is whose AI it most likely is.
    const ai = await findAi(deps, call, agentId, asker, s);
    if (ai.on !== "computer" || !staysOpen(ai.plan)) return;
    for (const as of [standing, "who"] as const) {
      const request = await requestOf(deps, call, agentId, ai, as);
      // Back in the call meanwhile, it may have opened the same again.
      if (!known.has(request.session.id) && gone(call.id, agentId))
        await closerOf(deps, call.id, ai, request)().catch(() => {});
    }
    return;
  }
  if (!on) return;
  closeStale(s, call);
  if (standing === "room") s.given = { system: input.system, ...(input.own ? { own: input.own } : {}) };
  let ai = await voiceAi(deps, call, agentId, asker);
  if (!ai.on && ai.cannot.code === "getting_ready" && ai.cannot.machineId) {
    if (!(await computerBackSoon(deps.hub, ai.cannot.machineId, { why: "call" }))) return;
    ai = await voiceAi(deps, call, agentId, asker, true);
    await lookAtSeat(deps, call, agentId);
  }
  if (ai.on !== "computer") return;
  const system = wholeSystem(input.system, opensWithOwn(meeting) ? input.own : undefined);
  await openProcess(deps, call, agentId, s, ai, standing, system);
}
