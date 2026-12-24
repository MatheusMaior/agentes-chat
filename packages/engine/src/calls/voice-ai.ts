import {
  type BrainTurnRequest,
  brainTopic,
  parseBrainEvent,
  VOICE_BRAIN_PROTOCOL,
  type VoiceTurn,
  type WireBrainEvent,
} from "@agenteschat/adapters";
import { and, eq, inArray, isNotNull, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { AUTO_MODEL, ensureOpenRouterModels, isAutoModel, modelInfo } from "@agenteschat/providers";
import { autoPlanModel, OWN_SIGN_IN, ownLimitsModel } from "@agenteschat/providers/plans";
import { type Agent, getAgent } from "../agents";
import { planKeyFallbackOn } from "../ai-accounts/fallback";
import { planOnlyOwnerNameSql } from "../ai-accounts/reply";
import { NO_AI_REASONS, type NoAiReason } from "../ai-status";
import { canTalkTo, speakerFor } from "../audience";
import { autoApplied, autoLine, autoModelFor, fallbackChoice, orgAutoModels, withAuto } from "../auto-model";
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
import { BudgetExceededError, ConflictError, MissingCredentialError, PersonLimitError } from "../errors";
import { escapeRegExp } from "../format";
import type { GatewayCall, ModelGateway } from "../gateway";
import { publishAccountsChanged } from "../machine-accounts";
import { computerBackSoon, type MachineStatus } from "../machine-hub";
import { reconnectEnds } from "../machines";
import { enqueue } from "../outbox";
import { assertPersonUnderLimit } from "../person-usage";
import { isRightHand, rightHandNoAiReason, rightHandStandIn, thinkingAgent } from "../right-hand";
import type { AgentRun } from "../runs";
import { nextAccountPlan } from "../spill";
import { tellSurfaceMeeting } from "../surfaces/deliveries";
import { agentBudgetState, withEffectiveBudget } from "../usage";
import { CALL_AI_JOB, type CallsDeps, outsideMeetingOf, publishCall, voiceConfig } from "./calls";
import type { CallAgentAi, CallAiCode } from "./types";
import type { WhoInput } from "./who";

const { agents, callParticipants, calls, users } = schema;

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
const CALLS_KEPT = 1_000;

export interface VoiceAiDeps extends CallsDeps {
  gateway: Pick<ModelGateway, "stream" | "hasModelCredential">;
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
  /** The processes that speak for it, by session: whether each has answered or said it is open, and what closes it. */
  open: Map<string, { ready: boolean; close: () => Promise<unknown> }>;
  /** `calls.fresh_at` as those processes were opened. */
  freshAt?: number;
  /** What who sent it to an outside meeting was told already. */
  told: Set<string>;
}

// ponytail: per process; another replica finds the same again at the cost of one refused try.
const seen = new Map<string, Seen>();

function seenOf(callId: string, agentId: string): Seen {
  const key = `${callId}:${agentId}`;
  let s = seen.get(key);
  if (!s) {
    s = { ais: new Map(), refused: new Map(), misses: 0, open: new Map(), told: new Set() };
    seen.set(key, s);
    // The oldest goes: calls whose end never came back here.
    for (const old of seen.keys()) {
      if (seen.size <= CALLS_KEPT) break;
      seen.delete(old);
    }
  }
  return s;
}

/**
 * Whether the workspace's agents speak on their own AI: only where the voice service's switch lists it. A voice service
 * older than the list, or one never read since this process started, turns it on for nobody.
 */
export async function ownAi(deps: Pick<CallsDeps, "voice" | "now">, orgId: string) {
  const { ownAiOrgs } = await voiceConfig(deps);
  return ownAiOrgs === "all" || !!ownAiOrgs?.includes(orgId);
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
  const gateway: Pick<ModelGateway, "hasModelCredential"> = {
    hasModelCredential: (agent) => deps.gateway.hasModelCredential(agent, true),
  };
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
    plan: spokenModel(thinker, plan) as ComputerPlan,
    machineId: machineId as string,
    protocol: status?.protocol ?? 0,
    personId,
  };
}

/** The plan on the model it speaks with: the one chosen, else the everyday one its plan runs now. */
function spokenModel(agent: Agent, given: BrainPlan): BrainPlan {
  let plan: BrainPlan = { ...given, model: given.model ?? AUTO_MODEL };
  if (isAutoModel(plan.model)) {
    plan = withAuto(agent, plan, autoApplied(agent, plan, fallbackChoice("none"), "anthropic")).plan;
    const model = autoPlanModel(plan.account?.provider, plan.model, plan.usage);
    if (model) plan.model = model;
  }
  const { model: _, ...rest } = plan;
  const { model } = skipRefusedModel(plan.kind, plan as Pick<BrainTurn, "model" | "session" | "account">);
  return { ...rest, ...(model ? { model } : {}), effort: "low" };
}

/** The workspace's key, on the agent's model or the everyday one of its line; never the platform's key. */
async function keyAi(deps: VoiceAiDeps, given: Agent, personId: string | null, s: Seen): Promise<VoiceAi> {
  const { db } = deps;
  let agent = given;
  if (isAutoModel(agent.model)) {
    const { provider, endpoint } = await autoLine(db, agent);
    if (provider === "openrouter") await ensureOpenRouterModels();
    const tiers = (await orgAutoModels(db, agent.orgId))[provider];
    const model = autoModelFor(provider, fallbackChoice("none").tier, tiers, endpoint);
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

/** A computer that comes back by itself: asleep, ours, being worked on, or just gone. */
const comingBack = (status: MachineStatus | null) =>
  !!status &&
  (status.standby === true ||
    status.moving === true ||
    status.maintenance?.away === true ||
    status.kind === "managed" ||
    status.kind === "host" ||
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
  if (u.code === "machine_offline" && comingBack(status))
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
type Listening = ReturnType<typeof listen>;

/** A process keeps what it heard in memory: a guest coming in gives the agent a session of its own from there on. */
const sessionOf = (call: Pick<CallRow, "id" | "freshAt">, agentId: string, plan: BrainPlan) => ({
  id: brainSessionId(
    agentId,
    `voice:${call.id}:${plan.account?.id ?? "own"}${call.freshAt ? `:${call.freshAt.getTime()}` : ""}`,
    plan.kind,
  ),
  resume: false,
});

/** Closes the processes from before the last guest came in: nothing answers with what they remember. */
function closeStale(s: Seen, call: Pick<CallRow, "freshAt">) {
  const freshAt = call.freshAt?.getTime();
  if (s.freshAt === freshAt) return;
  s.freshAt = freshAt;
  for (const process of s.open.values()) void process.close().catch(() => {});
  s.open.clear();
}

/** What the turn and the warm start share, so the turn finds the process the warm start opened. */
async function requestOf(deps: VoiceAiDeps, call: CallRow, agentId: string, ai: OnComputer) {
  const scope = await agentScopeFromDb(deps.db)({ orgId: call.orgId, agentId } as BrainTurn);
  return {
    kind: ai.plan.kind,
    session: sessionOf(call, agentId, ai.plan),
    cwd: "",
    ...(ai.plan.model ? { model: ai.plan.model } : {}),
    permissions: { mode: "chat" as const },
    ...accountFields(ai.protocol, { account: ai.plan.account, model: ai.plan.model, effort: "low" }),
    agent: scope,
  };
}

/** Remembers the process a request starts, which the agent's leaving closes. The CLIs that start each time keep none. */
function starts(deps: VoiceAiDeps, s: Seen, callId: string, ai: OnComputer, r: Awaited<ReturnType<typeof requestOf>>) {
  if (ai.plan.kind !== "claude_code" || s.open.has(r.session.id)) return;
  const voice = { callId, system: "", end: true as const };
  const close = async () =>
    deps.hub?.call<"brain.warm">(ai.machineId, { op: "brain.warm", ...r, voice }, { timeoutMs: WARM_CALL_MS });
  s.open.set(r.session.id, { ready: false, close });
}

/** The plan's answer, through its CLI on the computer (`BrainTurnRequest.voice`). */
async function speakOnComputer(
  deps: VoiceAiDeps,
  call: CallRow,
  agentId: string,
  ai: OnComputer,
  voice: VoiceTurn,
  a: Listening,
) {
  const { plan, machineId } = ai;
  const common = await requestOf(deps, call, agentId, ai);
  if (!deps.hub || a.signal.aborted) return;
  const s = seenOf(call.id, agentId);
  starts(deps, s, call.id, ai, common);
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
    if (event?.type === "text_delta") a.hear(event.text);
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
  void a.ended.then(() => setTimeout(off, USAGE_WAIT_MS));
  const failed = (event: BrainEvent) => {
    const failure = withFailureCause(event) as Failure;
    const code = SAME_AS[failure.code] ?? failure.code;
    a.end({ failed: { ...failure, code, ...(resetsAt ? { resetsAt } : {}) } });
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
  deps.hub.call<"brain.turn">(machineId, { op: "brain.turn", ...request }, { signal: a.signal }).then(
    async (reply) => {
      const final: WireBrainEvent | null = parseBrainEvent(reply?.final);
      await Promise.race([streamEnd, Bun.sleep(LAST_EVENTS_MS)]);
      if (final?.type !== "done")
        return failed((final as BrainEvent | null) ?? claudeCodeCallError(new Error("The answer has no end")));
      if (a.said() === 0) a.hear(final.text);
      const process = s.open.get(common.session.id);
      if (process) process.ready = true;
      a.end("done");
    },
    (error: unknown) => failed(claudeCodeCallError(error)),
  );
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
  meeting: { byUserId: string | null } | null;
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
    const warm = ai.on === "computer" && s.open.get(sessionOf(call, agentId, ai.plan).id)?.ready;
    const each = ai.on === "computer" && ai.plan.kind !== "claude_code";
    const a = listen({
      until: startedAt + (each ? deadlines.each : warm ? deadlines.open : deadlines.first),
      gapMs: deadlines.gap,
      ...(input.signal ? { signal: input.signal } : {}),
      say: onDelta,
    });
    if (ai.on === "computer") {
      const [first, ...rest] = input.messages;
      // Its own prompt opens the conversation but in an outside meeting: a CLI reads it once, with the system.
      const own = !input.meeting && first?.role === "user" && rest.length > 0 ? first.content : null;
      const voice: VoiceTurn = {
        callId: call.id,
        system: wholeSystem(input.system, own ?? undefined),
        messages: own === null ? input.messages : rest,
        notes: input.notes,
        ...(input.pictures.length ? { pictures: input.pictures } : {}),
      };
      speakOnComputer(deps, call, agentId, ai, voice, a).catch((error) =>
        a.end({ failed: claudeCodeCallError(error) as Failure }),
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
      if (typeof ended === "object" && ai.on === "computer") await refused(deps, call, agentId, s, ai, ended.failed);
      await missed(deps, call, agentId);
      throw new ConflictError("The answer stopped midway", typeof ended === "object" ? ended.failed.code : "timeout");
    }
    if (ended === "late" || ended === "silent") return refuse(deps, input, NO_ANSWER);
    const { failed } = ended;
    const plan = ai.on === "computer" ? ai.plan : null;
    if (ai.on === "computer") await refused(deps, call, agentId, s, ai, failed);
    else s.ais.clear();
    // No room there this instant: a moment for something to end.
    if (failed.code === "busy") await Bun.sleep(BUSY_MS);
    ai = await voiceAi(deps, call, agentId, asker);
    const modelGone = failed.cause === "model_unavailable" && ai.on === "computer" && ai.plan.model !== plan?.model;
    if (!ai.on || (again && plan && (TRY_AGAIN.has(failed.code) || modelGone))) continue;
    return refuse(deps, input, NO_ANSWER);
  }
}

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
  return { type: "error", code, message: (error as Error)?.message ?? String(error), retryable: false };
}

/** A computer's refusal, kept where the next look finds it. */
async function refused(deps: VoiceAiDeps, call: CallRow, agentId: string, s: Seen, ai: OnComputer, failure: Failure) {
  const { plan, machineId } = ai;
  s.ais.clear();
  const process = s.open.get(sessionOf(call, agentId, plan).id);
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
 * person joins, when an answer was refused and every `CALL_AI_EVERY_MS` while something is wrong. One cause at a time.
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
  if (!(await ownAi(deps, call.orgId))) return writeSeat(deps, call, agentId, null);
  const meeting = await outsideMeetingOf(db, call);
  const inside = meeting ? [meeting.byUserId] : rows.flatMap((r) => (r.userId ? [r.userId] : []));
  const people = inside.length ? inside : [seat.invitedBy];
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
  await lookAgain(deps, call);
}

/** One look for the whole call at a time, however many agents and joins ask for it. */
async function lookAgain(deps: VoiceAiDeps, call: CallRow) {
  const at = (deps.now?.() ?? new Date()).getTime() + CALL_AI_EVERY_MS;
  await enqueue(deps.db, {
    orgId: call.orgId,
    kind: CALL_AI_JOB,
    payload: { callId: call.id },
    dedupeKey: `${CALL_AI_JOB}:${call.id}:${Math.floor(at / CALL_AI_EVERY_MS)}`,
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
  if (!(await ownAi(deps, call.orgId))) return new Set();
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
  const said = (name: string) =>
    name === input.possiblySaid ||
    new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name.trim())}(?![\\p{L}\\p{N}])`, "iu").test(input.turn);
  const out = await Promise.all(
    input.agents.map(async ({ agentId, name }) => {
      if (said(name)) return [];
      const ai = await voiceAi(deps, call, agentId, speaker).catch(() => null);
      return ai && !ai.on && ai.cannot.code !== "getting_ready" ? [agentId] : [];
    }),
  );
  return new Set(out.flat());
}

// ── Before it speaks, and after ──────────────────────────────────────────────

/**
 * The agent will speak (`system`, `own`: what its answers will be given), or no longer (`end`). Its computer is woken,
 * and Claude Code's process opened; the CLIs that start at each answer have nothing to open. What fails here says
 * nothing: the answer finds out.
 */
export async function ownVoiceWarm(
  deps: VoiceAiDeps,
  input: Pick<OwnVoiceInput, "call" | "agentId" | "seat" | "meeting" | "system"> & { own?: string; end?: boolean },
) {
  const { call, agentId, meeting } = input;
  const on = await ownAi(deps, call.orgId);
  // Turned off meanwhile: what was opened before is still closed.
  if (!on && !input.end) return;
  const s = seenOf(call.id, agentId);
  if (!input.end) closeStale(s, call);
  const asker = askerOf({ ...input, speaker: null });
  if (input.end) {
    // Opened by another process of this server: the one who brought it is whose it most likely is.
    if (on && s.open.size === 0) {
      const ai = await voiceAi(deps, call, agentId, asker);
      if (ai.on === "computer") starts(deps, s, call.id, ai, await requestOf(deps, call, agentId, ai));
    }
    seen.delete(`${call.id}:${agentId}`);
    await Promise.all([...s.open.values()].map((p) => p.close().catch(() => {})));
    return;
  }
  let ai = await voiceAi(deps, call, agentId, asker);
  if (!ai.on && ai.cannot.code === "getting_ready" && ai.cannot.machineId) {
    if (!(await computerBackSoon(deps.hub, ai.cannot.machineId, { why: "call" }))) return;
    ai = await voiceAi(deps, call, agentId, asker, true);
    await lookAtSeat(deps, call, agentId);
  }
  if (ai.on !== "computer" || ai.plan.kind !== "claude_code" || !deps.hub) return;
  const request = await requestOf(deps, call, agentId, ai);
  // It left meanwhile: nothing would close what opens now.
  if (seen.get(`${call.id}:${agentId}`) !== s) return;
  starts(deps, s, call.id, ai, request);
  const voice = { callId: call.id, system: wholeSystem(input.system, meeting ? undefined : input.own) };
  const reply = await deps.hub.call<"brain.warm">(
    ai.machineId,
    { op: "brain.warm", ...request, voice },
    { timeoutMs: WARM_CALL_MS },
  );
  const process = s.open.get(request.session.id);
  if (process && reply.open) process.ready = true;
}
