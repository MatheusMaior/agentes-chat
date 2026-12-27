import { CLI_UPDATE_COMMAND } from "@agenteschat/providers/cli-floors";
import type { TFunction } from "i18next";
import type { ApiClient } from "../api/client";
import type {
  Agent,
  AgentBrain,
  AiAccounts,
  AiComputer,
  AiStatus,
  BrainUnavailable,
  ConnectIntent,
  Edition,
  Machine,
  MachineAccount,
  MachineAccountKind,
  OrgStanding,
} from "../api/types";
import { ownsAgentMe } from "./agent-owner";
import { type ExistingAi, groupPlans, type OwnSignInRow, ownSignInReady, ownSignIns, planWordOf } from "./ai-accounts";
import { answersOthers, audienceOf, managesAgent } from "./audience";
import { type BillingHold, billingHoldOf } from "./billing";
import { type SetupView, setupPending } from "./computer";
import { maintenanceNamed, maintenanceOf } from "./computer-maintenance";
import { firstName, joinNames } from "./format";
import { brainTool, CLI_GIT_MISSING, CLI_HOME_ONLY, osName } from "./machines";
import { can } from "./permissions";
import { CODING_PLANS, isPlanId, loginPerAgent, PLAN_IDS, type PlanId } from "./plans";
import { isRightHand } from "./right-hand";

/**
 * No AI connected (ADR 0061): an agent's card when it can't answer, and the Connect step a person who
 * met it asked for. Platform-neutral (web and phone).
 */

/** A failed run's error, a routing decision's and a receipt's reason: nobody had an AI to think with. */
export const NO_AI = "no_ai";

/** `meta.noAi` of an agent's card (`bodyCode: "no_ai"`). */
export interface NoAiCard {
  agentId: string;
  /** Who asked: the Connect dialog may open by itself for them only. */
  forUserId: string | null;
  intent: ConnectIntent;
  /** With `api_key`: the provider the message named. */
  provider?: string;
  autoOpen?: boolean;
  /** Its plan's sign-in ended (`reason: not_signed_in`): the agent says so, and signing in again is the way back. */
  signedOut?: boolean;
  /**
   * Instead of `signedOut`: the computer's own sign-in of this CLI isn't there and the agent has no account, so the
   * way is an account of that CLI's plan (`planOfKind`), connected on the agent's page or from the card.
   */
  own?: MachineAccountKind;
  /** With `own`: the computer it isn't signed in on, by name. */
  computer?: string;
  /**
   * The team's right hand on a plan (ADR 0137 §7): why that plan can't think now, said as one line with the way to an
   * API key (its computer away or with a problem, the plan at its limit or its model's own, the region that model needs, commands off
   * there, a plan that answers only its owner, to someone else or to a request no person made, a runner to update
   * there, the plan's CLI offering tools of its own).
   */
  planLine?: RightHandPlanLine;
  /** With `model_limit`, `model_region` and `model_off`: the model's name. */
  model?: string;
  /** The cause its line names: with `cli_failed` what the plan's CLI said, with `plan_tools` the tool it reached for. */
  why?: string;
  /**
   * Not "no AI": its computer has no such CLI installed, it has no computer at all, or its provider put its account
   * on hold (`account_on_hold`: Connect picks another account, its owner appeals from the account's card).
   */
  missing?: "cli_missing" | "no_computer" | "account_on_hold";
  /** A billing hold stopped the run: the message is kept for after the plan (`keptCardState`). */
  held?: boolean;
  /** With `plans_not_yours`: whose the workspace's plans are (first name) and what they are ("Claude"). */
  owner?: string;
  plan?: string;
  /**
   * Not a card: the right hand answered with another AI than its plan (`postStandInLine`), a quiet line under its reply
   * with "See accounts" (`isStandInLine`). No banner, Connect or "Answer now" goes with it.
   */
  standIn?: StandIn;
}

/** Why the right hand's own plan didn't answer, as its stand-in line says it (`chat.standIn.{viaKind}.{why}`). */
export type StandInWhy = "needsComputer" | "away" | "notShared" | "limit" | "cant";
const STAND_IN_WHYS: ReadonlySet<string> = new Set<StandInWhy>(["needsComputer", "away", "notShared", "limit", "cant"]);

/**
 * What answered for the right hand (`via`, "Acme OpenAI"), the plan that couldn't ("Claude Max") and why. `viaKind`:
 * another maker's plan, or the workspace's API key (billed by use); a line from before it said neither reads as a plan.
 */
export interface StandIn {
  via: string;
  plan: string;
  why: StandInWhy;
  viaKind: "plan" | "key";
}

function standInOf(raw: unknown): StandIn | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.via !== "string" || typeof o.plan !== "string") return null;
  return {
    via: o.via,
    plan: o.plan,
    why: typeof o.why === "string" && STAND_IN_WHYS.has(o.why) ? (o.why as StandInWhy) : "cant",
    viaKind: o.viaKind === "key" ? "key" : "plan",
  };
}

/** Why the right hand's plan can't think for this message (`NoAiCard.planLine`). */
export type RightHandPlanLine =
  | "computer_away"
  | "computer_failed"
  | "cli_failed"
  | "plan_limit"
  | "model_limit"
  | "model_region"
  | "model_off"
  | "plan_inactive"
  | "commands_off"
  | "plan_not_shared"
  | "plans_not_yours"
  | "plan_unattended"
  | "runner_outdated"
  | "plan_tools";
export const RIGHT_HAND_PLAN_LINES: ReadonlySet<string> = new Set<RightHandPlanLine>([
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
  "plan_unattended",
  "runner_outdated",
  "plan_tools",
]);

const INTENTS: ReadonlySet<string> = new Set<ConnectIntent>(["claude", "chatgpt", "api_key", "any", "task"]);
const isIntent = (v: unknown): v is ConnectIntent => typeof v === "string" && INTENTS.has(v);

export function noAiCardOf(meta: Record<string, unknown> | null | undefined): NoAiCard | null {
  const raw = meta?.noAi;
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.agentId !== "string") return null;
  const standIn = standInOf(o.standIn);
  if (standIn) return { agentId: o.agentId, forUserId: null, intent: "task", standIn };
  const signedOut = o.reason === "not_signed_in";
  const own =
    signedOut &&
    (o.own === "claude_code" ||
      o.own === "codex" ||
      o.own === "cursor" ||
      o.own === "opencode" ||
      o.own === "grok" ||
      o.own === "antigravity" ||
      o.own === "devin")
      ? o.own
      : null;
  return {
    agentId: o.agentId,
    forUserId: typeof o.forUserId === "string" ? o.forUserId : null,
    intent: isIntent(o.intent) ? o.intent : "task",
    ...(typeof o.provider === "string" ? { provider: o.provider } : {}),
    ...(o.autoOpen === true ? { autoOpen: true } : {}),
    ...(own ? { own } : signedOut ? { signedOut: true } : {}),
    ...(own && typeof o.computer === "string" && o.computer ? { computer: o.computer } : {}),
    ...(typeof o.reason === "string" && RIGHT_HAND_PLAN_LINES.has(o.reason)
      ? { planLine: o.reason as RightHandPlanLine }
      : {}),
    ...(typeof o.model === "string" && o.model ? { model: o.model } : {}),
    ...((o.reason === "cli_failed" || o.reason === "plan_tools") && typeof o.why === "string" && o.why
      ? { why: o.why }
      : {}),
    ...(o.reason === "cli_missing" || o.reason === "no_computer" || o.reason === "account_on_hold"
      ? { missing: o.reason }
      : {}),
    ...(o.reason === "plan_hold" ? { held: true } : {}),
    ...(o.reason === "plans_not_yours" && typeof o.owner === "string" && o.owner
      ? { owner: firstName(o.owner), plan: typeof o.plan === "string" && o.plan ? o.plan : "Claude" }
      : {}),
  };
}

/** An agent's message is the right hand's stand-in line (`NoAiCard.standIn`), not a card that it has no AI. */
export const isStandInLine = (meta: Record<string, unknown> | null | undefined) =>
  noAiCardOf(meta)?.standIn !== undefined;

/** A real no-AI card: one that says the agent has no AI, never the stand-in line. */
export const noAiCardShown = (meta: Record<string, unknown> | null | undefined) => {
  const card = noAiCardOf(meta);
  return card && !card.standIn ? card : null;
};

/** The stand-in line's words (`chat.standIn.{viaKind}.{why}`, with `via` and `plan`). */
export const standInKey = (s: Pick<StandIn, "why" | "viaKind">) => `chat.standIn.${s.viaKind}.${s.why}` as const;

/**
 * "O Claude daqui é só de Walter" (`plans_not_yours`, ADR 0059 §3): whose the workspace's plans are when none serves
 * this person, from the AI status, for the receipt under their message. Null for any other reason.
 */
export function plansNotYoursOf(status: AiStatus | undefined, agentId: string | undefined) {
  const a = agentId ? status?.agents.find((x) => x.agentId === agentId) : undefined;
  return a?.reason === "plans_not_yours" && a.owner ? { owner: firstName(a.owner), plan: a.plan ?? "Claude" } : null;
}

/**
 * Where a kept message stands, from the plan to its answer: the wall (`held`), back from paying with the hold still
 * on (`paid`, the banner speaks), the plan active with no AI yet (`connect`), and an AI there (`answer`: opening the
 * conversation starts the answer, with no click). A key saved before reads as ready, so the hold comes first.
 */
export function keptCardState(s: { hold: BillingHold | null; paid: boolean; ready: boolean }) {
  if (s.hold) return s.paid ? ("paid" as const) : ("held" as const);
  return s.ready ? ("answer" as const) : ("connect" as const);
}

/**
 * The key of a plan line's sentence (`name`, `model` and `why` fill it): the CLI's failure with what it said, a
 * guard's stop with the tool it reached for.
 */
export const planLineKey = (line: RightHandPlanLine, why?: string) =>
  why && (line === "cli_failed" || line === "plan_tools")
    ? (`noAi.rightHand.${line}Why` as const)
    : (`noAi.rightHand.${line}` as const);

/** A missing piece's sentence (it names the agent): Connect is still the way out. */
const MISSING_LINES = {
  cli_missing: "noAi.cliMissing",
  no_computer: "noAi.noComputer",
  not_signed_in: "noAi.signedOut",
  account_on_hold: "noAi.accountOnHold",
} as const;

/**
 * Under a message one agent won't answer for want of an AI (`why`: its run's reason, the receipt's `failures` entry):
 * what is really in the way, filled with `agentGrammar(name)` and `model`. A plan it has that can't think now (its
 * computer, its CLI, its limit) says so, with no Connect (`connect` false): picking an account again changes nothing,
 * and its card in the conversation has the way out. A plan that doesn't serve this person keeps Connect, for their own.
 * A missing piece (the CLI, a computer, a sign-in) says which, and Connect stays. Null: "falta uma IA".
 */
export function noAiReceiptLine(why: { code: string; params?: Record<string, string> } | undefined): {
  key: ReturnType<typeof planLineKey> | (typeof MISSING_LINES)[keyof typeof MISSING_LINES];
  model?: string;
  connect: boolean;
} | null {
  if (!why) return null;
  if (Object.hasOwn(MISSING_LINES, why.code))
    return { key: MISSING_LINES[why.code as keyof typeof MISSING_LINES], connect: true };
  // Whose the plans are comes from the AI status (`plansNotYoursOf`).
  if (!RIGHT_HAND_PLAN_LINES.has(why.code) || why.code === "plans_not_yours") return null;
  const model = why.params?.model;
  if (why.code.startsWith("model_") && !model) return null;
  return {
    key: planLineKey(why.code as RightHandPlanLine),
    ...(model ? { model } : {}),
    connect: why.code === "plan_not_shared",
  };
}

/** A plan line that passes by itself: once the agent can think again, its card offers "Responder agora". */
export const planLinePasses = (line: RightHandPlanLine | undefined) =>
  line === "computer_away" || line === "computer_failed" || line === "cli_failed" || line === "plans_not_yours";

/**
 * The key of a card's line while the agent still can't think (`agentGrammar(name)` fills it): the computer's own
 * sign-in of that CLI missing, its sign-in ended, its computer with no such CLI, no computer, else no AI at all.
 */
export const noAiLineKey = (card: Pick<NoAiCard, "own" | "computer" | "signedOut" | "missing">) =>
  card.own
    ? card.computer
      ? (`noAi.notSignedInOn.${card.own}` as const)
      : (`noAi.notSignedIn.${card.own}` as const)
    : card.signedOut
      ? "noAi.signedOut"
      : card.missing === "cli_missing"
        ? "noAi.cliMissing"
        : card.missing === "no_computer"
          ? "noAi.noComputer"
          : card.missing === "account_on_hold"
            ? "noAi.accountOnHold"
            : "noAi.agent";

type ConnectingAgent = {
  ownerUserId?: string | null;
  owns?: boolean;
  builtin?: "right_hand" | null;
  canManage?: boolean;
};

/**
 * Who can set an agent's own AI: its owner (a plan), who manages it (`managesAgent`: a workspace key, ADR 0085 addendum
 * of 2026-11-17) or keys. On the right hand that is the workspace's AI, the one its background work (a widget's
 * build) thinks with.
 */
export const maySetAgentAi = (
  agent: ConnectingAgent | null | undefined,
  meId: string | null | undefined,
  org: Parameters<typeof can>[0],
) => ownsAgentMe(agent, meId) || managesAgent(agent) || can(org, "manage_credentials");

/**
 * Who connects an agent's AI, for a person who may not: an admin, or its owner (`owner`: the person's name, said by
 * first name, or with `ownerRoleId` the role's, ADR 0085 addendum of 2026-11-21: whoever holds it).
 */
export const noAiLockedLine = (
  t: TFunction,
  agent: { name: string; ownerRoleId?: string | null },
  owner: string | null | undefined,
) =>
  !owner
    ? t("noAi.lockedAdmins")
    : agent.ownerRoleId
      ? t("noAi.lockedRole", { name: agent.name, role: owner })
      : t("noAi.locked", { name: agent.name, owner: firstName(owner) });

/**
 * Who can do something about an agent with no AI: who sets its AI, and on the right hand any member, for their own
 * plan (ADR 0137 §11). Anyone else reads who can (`noAi.locked`) in place of a Connect that leads nowhere. Mirrors
 * `ConnectAiDialog`.
 */
export const mayConnectAi = (
  agent: ConnectingAgent | null | undefined,
  meId: string | null | undefined,
  org: Parameters<typeof can>[0],
) => (!!meId && isRightHand(agent)) || maySetAgentAi(agent, meId, org);

/**
 * Whether this person has an AI to add, whoever for: the workspace's key, a plan for an agent they have or may make, or
 * their own for the right hand. Nobody else is shown a way in that leads nowhere.
 */
export const hasAiToAdd = (
  org: Parameters<typeof can>[0],
  meId: string | null | undefined,
  agents: readonly ConnectingAgent[],
) =>
  can(org, "manage_credentials") ||
  can(org, "create_agents") ||
  agents.some((a) => ownsAgentMe(a, meId) || (!!meId && isRightHand(a)));

/**
 * Whom Connect signs a plan in for, of the agents it was opened for: the person's own, the right hand (everyone's, ADR
 * 0137 §11) and one they manage, with a plan of their own lent to it. Someone else's agent they don't manage gets who
 * connects it instead (`noAiLockedLine`).
 */
export const connectsPlanFor = (agent: ConnectingAgent | null | undefined, meId: string | null | undefined) =>
  !!agent && (ownsAgentMe(agent, meId) || isRightHand(agent) || managesAgent(agent));

/**
 * What opens when an AI is asked for (ADR 0061, addendum of 2026-12-21): `connect`, for agents that wait for one, so
 * nothing asks who uses it; `add`, "Conectar uma IA", which asks; `key`, the same on the workspace's key alone, for someone
 * else's agent whose plan isn't this person's to connect; `locked`, who sets that agent's AI.
 */
export type ConnectWay = "connect" | "add" | "key" | "locked";

/**
 * Which way it opens: `adds` when it was asked for as an add, whoever waits; `one` the one agent it was asked for;
 * `waits` whether, asked for a team or for nobody, one of the person's agents has no AI.
 */
export function connectWay(
  ask: { adds: boolean; one?: ConnectingAgent | undefined; waits: boolean },
  meId: string | null | undefined,
  org: Parameters<typeof can>[0],
): ConnectWay {
  if (ask.adds) return "add";
  if (!ask.one) return ask.waits ? "connect" : "add";
  if (connectsPlanFor(ask.one, meId)) return "connect";
  return maySetAgentAi(ask.one, meId, org) ? "key" : "locked";
}

/**
 * The way out of a plan line for this person: their own plan when the workspace's doesn't serve them, or when a key
 * isn't theirs to set (an API key is always the workspace's, §11), else an API key. A request no person made thinks
 * with no one's own plan: only a key helps there. A guard's stop (`plan_tools`) is one turn, not the plan: trying
 * again is the way out, never leaving the plan for a key. Null: neither is theirs to do.
 */
export function planLineFix(
  line: RightHandPlanLine,
  agent: ConnectingAgent | null | undefined,
  meId: string | null | undefined,
  org: Parameters<typeof can>[0],
): "connectMine" | "useKey" | "retry" | null {
  if (line === "plan_tools") return "retry";
  if (line === "plan_unattended") return maySetAgentAi(agent, meId, org) ? "useKey" : null;
  if (!mayConnectAi(agent, meId, org)) return null;
  return line === "plan_not_shared" || line === "plans_not_yours" || !maySetAgentAi(agent, meId, org)
    ? "connectMine"
    : "useKey";
}

/**
 * Where Connect opens for a widget waiting on the right hand's plan (`reason` one of its plan lines): the key step,
 * since a build is nobody's ask and that plan never waits, so only a key builds it (`planLineFix`'s `useKey`).
 */
export const planKeyIntent = (agent: ConnectingAgent | null | undefined, reason: string | null | undefined) =>
  isRightHand(agent) && reason && RIGHT_HAND_PLAN_LINES.has(reason) ? { intent: "api_key" as const } : {};

/** The key of an agent's line from why it has no AI (`noAiLineKey`). */
export const noAiReasonKey = (reason: string | null | undefined) =>
  noAiLineKey({
    signedOut: reason === "not_signed_in",
    ...(reason === "cli_missing" || reason === "no_computer" || reason === "account_on_hold"
      ? { missing: reason }
      : {}),
  });

/** The key of an agent's line from its AI status, for a banner with no card. */
export const noAiStatusKey = (status: AiStatus | undefined, agentId: string) =>
  noAiReasonKey(status?.agents.find((a) => a.agentId === agentId)?.reason);

/**
 * The dialog opens by itself only where the server marked it (Jev at 0.9 or more) and at a step: never
 * for `any` or `task`, where a guess opened dialogs nobody asked for.
 */
export const opensByItself = (x: { intent?: string; autoOpen?: boolean }) =>
  x.autoOpen === true && (x.intent === "claude" || x.intent === "chatgpt" || x.intent === "api_key");

/**
 * The brain a plan thinks with, on the agent's computer: a Claude plan through Claude Code, ChatGPT's through Codex,
 * OpenCode's (`zen`: its free tier or an OpenCode key, ADR 0132) through OpenCode's CLI, a SuperGrok or X Premium+ plan
 * through Grok Build (ADR 0142), a Google AI Pro or Ultra plan or Gemini Enterprise through the Antigravity CLI (ADR
 * 0143), a Devin plan through the Devin CLI (ADR 0253).
 */
export const PLAN_BRAIN: Record<
  "claude" | "chatgpt" | "cursor" | "zen" | "grok" | "gemini" | "devin",
  MachineAccountKind
> = {
  claude: "claude_code",
  chatgpt: "codex",
  cursor: "cursor",
  zen: "opencode",
  grok: "grok",
  gemini: "antigravity",
  devin: "devin",
};
/** The plan a CLI signs in to by itself (`PLAN_BRAIN` the other way): ChatGPT's for Codex, Claude's for Claude Code. */
export const planOfKind = (
  kind: MachineAccountKind,
): "claude" | "chatgpt" | "cursor" | "zen" | "grok" | "gemini" | "devin" =>
  kind === "codex"
    ? "chatgpt"
    : kind === "cursor"
      ? "cursor"
      : kind === "opencode"
        ? "zen"
        : kind === "grok"
          ? "grok"
          : kind === "antigravity"
            ? "gemini"
            : kind === "devin"
              ? "devin"
              : "claude";

type AiState = AiStatus["agents"][number]["state"];

/** An agent's state in the AI status; undefined while it loads or for an agent it doesn't list. */
export const aiStateOf = (status: AiStatus | undefined, agentId: string): AiState | undefined =>
  status?.agents.find((a) => a.agentId === agentId)?.state;

/**
 * A plan a person signs in with, on the agent's computer: Claude's, ChatGPT's, Cursor's (a sign-in or its API key,
 * ADR 0114), OpenCode's (`zen`, its free tier or an OpenCode key, ADR 0132), or a coding plan's key.
 */
export type PlanChoice = "claude" | "chatgpt" | "cursor" | "zen" | "grok" | "gemini" | "devin" | PlanId;
/** What the picker offers: a plan, or the workspace's API key. */
export type AiChoice = PlanChoice | "key";
/**
 * Every picker's order, the most used first: Claude (chosen first), ChatGPT, Gemini, Grok, Cursor, Devin, OpenCode, then
 * the coding plans.
 */
export const PLAN_CHOICES: readonly PlanChoice[] = [
  "claude",
  "chatgpt",
  "gemini",
  "grok",
  "cursor",
  "devin",
  "zen",
  ...PLAN_IDS,
];
/** The plans whose marks stand on the scene over "Conectar uma IA": the three most used. */
export const SCENE_PLANS = ["claude", "chatgpt", "gemini"] as const satisfies readonly PlanChoice[];
/**
 * Which AI, web and phone (ADR 0160): the two plans most people have, the others behind a row of their own, and
 * OpenCode's free models last, as the way in without a plan.
 */
export const FIRST_PLANS: readonly PlanChoice[] = ["claude", "chatgpt"];
export const FREE_PLAN: PlanChoice = "zen";
export const OTHER_PLANS: readonly PlanChoice[] = PLAN_CHOICES.filter(
  (c) => !FIRST_PLANS.includes(c) && c !== FREE_PLAN,
);
/** The account a plan signs in as: ChatGPT's through Codex, Cursor's and OpenCode's through their CLIs; the rest through Claude Code. */
export const kindOf = (choice: PlanChoice): MachineAccountKind =>
  choice === "chatgpt" ||
  choice === "cursor" ||
  choice === "zen" ||
  choice === "grok" ||
  choice === "gemini" ||
  choice === "devin"
    ? PLAN_BRAIN[choice]
    : PLAN_BRAIN.claude;
/** The plan an account signs in with: a coding plan's key, ChatGPT's through Codex, Cursor's, else Claude's. */
export const planOfAccount = (a: Pick<MachineAccount, "kind" | "provider">): PlanChoice =>
  isPlanId(a.provider) ? a.provider : planOfKind(a.kind);
/**
 * What an agent's brain view thinks with, as the picker's choice: the API key on the model brain, else the plan of the
 * account it thinks with (the computer's own sign-in: Claude's or ChatGPT's).
 */
export const aiChoiceOf = (view: Pick<AgentBrain, "brain" | "account" | "accounts">): AiChoice =>
  view.brain === "model"
    ? "key"
    : planOfAccount({ kind: view.brain, provider: view.accounts.find((a) => a.id === view.account)?.provider ?? null });
/**
 * The sign-in a row of what the person already has asks for (`existingAi`), in its plan's panel: one more login of
 * that account for the agent (`email`, Claude's hint), or a free login of it signed back in (`again`). `from`: the
 * row's login.
 */
export interface ExistingSignIn {
  choice: PlanChoice;
  from: string;
  again?: string;
  email?: string | null;
}
/** A plan's maker mark (a `ProviderLogo` id): ChatGPT's is OpenAI's, OpenCode's CLI OpenCode's. */
export const planMark = (choice: PlanChoice) =>
  choice === "chatgpt" ? "openai" : choice === "zen" ? "opencode" : choice;
/** A plan's short name, as its tile and its accounts say it: "Claude", "ChatGPT", "GLM Coding"… */
export const planLabel = (t: TFunction, choice: PlanChoice) =>
  isPlanId(choice) ? CODING_PLANS[choice].label : t(`aiAccounts.connect.${kindOf(choice)}`);
/**
 * The viewer's plan on a computer as people say it ("Claude Max"): its own sign-in there first, else an account of
 * theirs signed in there; null with none.
 */
export function devicePlanName(t: TFunction, view: AiAccounts | undefined, machineId: string): string | null {
  const own = ownSignIns(view).find((o) => o.machineId === machineId);
  const a = own ?? view?.accounts.find((x) => x.machineId === machineId && x.mine && x.status === "active");
  if (!a) return null;
  const choice = planOfAccount({ kind: a.kind, provider: "provider" in a ? a.provider : null });
  return [planLabel(t, choice), planWordOf(a.plan)].filter(Boolean).join(" ");
}
/** A plan's name in its panel, as its maker sells it: "Your Claude plan", "GLM Coding Plan"… */
export const planTitle = (t: TFunction, choice: PlanChoice) =>
  isPlanId(choice) ? CODING_PLANS[choice].name : t(`connectAi.plan.${choice}.title`);
/** Other names people search a plan by: the CLIs it goes by ("codex" finds ChatGPT). Product names, not translated. */
const PLAN_SEARCH_NAMES: Partial<Record<PlanChoice, string>> = {
  claude: "Claude Code",
  chatgpt: "Codex",
  gemini: "Gemini CLI Antigravity",
  grok: "Grok Build",
  devin: "Devin CLI Cognition Windsurf",
  zen: "OpenCode Zen",
};
export const planSearchNames = (choice: PlanChoice) => PLAN_SEARCH_NAMES[choice] ?? "";
/** What a search for a plan finds it by: its name, its maker, what it is sold as, its tiers and its CLIs. */
export const planPickText = (t: TFunction, choice: PlanChoice) =>
  [
    planLabel(t, choice),
    planMark(choice),
    planTitle(t, choice),
    t(`connectAi.plan.${choice}.tiers`),
    planSearchNames(choice),
  ].join(" ");
/** The marks overlapped on the computer's plan line, and on the API key row. */
export const PLAN_MARKS = ["claude", "openai", "zai", "kimi"] as const;
export const KEY_MARKS = ["claude", "openai", "gemini", "openrouter"] as const;

/**
 * The billing hold that stops a plan: only the Cloud has an agentes.chat plan, so a self-hosted server never has one.
 * Not known yet (`edition` null) it counts: no moment of Connect or "Plano ativo" on a workspace on hold.
 */
export const planHoldOf = (
  edition: Edition | null,
  standing: Pick<OrgStanding, "state" | "reason"> | null | undefined,
) => (edition === "selfhost" ? null : billingHoldOf(standing));

/** What a plan's panel can do now for one agent: sign in, or why not yet. */
export type PlanGate =
  | { state: "loading" }
  /** The Cloud's computer on its way; `view` null: it said ready and the agent gets it on the next refresh. */
  | { state: "preparing"; view: SetupView | null }
  | { state: "offline" }
  /** No computer for the agent: none connected (self-host), or the Cloud's said ready and still gave it none. */
  | { state: "missing" }
  /** `overdue`: on the Cloud, it should have passed by itself by now and didn't. */
  | {
      state: "unsupported";
      reason: BrainUnavailable | "keys";
      overdue?: boolean;
      /** `reason` "system": the computer's system, which the picker names before a plan is picked. */
      os?: string;
    }
  /**
   * `owner`: the viewer doesn't own the agent and can't sign a plan of theirs in for it there; `computer`: only whoever
   * connected it adds a sign-in there.
   */
  | { state: "locked"; who: "owner" | "computer" }
  /** The Cloud's workspace is on a billing hold: it has no computer to sign in on until its agentes.chat plan is active. */
  | { state: "billing"; hold: BillingHold }
  | { state: "ready" };

/**
 * How long past its computer being ready a CLI that isn't there may still be on its way. Nothing tells the apps an
 * install is running: past this, "it changes by itself" would be a guess.
 */
export const CLOUD_INSTALL_WAIT_MS = 20 * 60_000;

/** The same for the Cloud's computer offline: a restart takes minutes, so past this it isn't one. */
export const CLOUD_AWAY_MS = 20 * 60_000;

/** The computer has been ready for longer than an install takes, or nobody knows since when. */
const installOverdue = (setup: SetupView | null, now: number) =>
  !setup?.since || now - setup.since >= CLOUD_INSTALL_WAIT_MS;

/** A plan that can't sign in on the Cloud's computer, and whether that is past waiting for (`CLOUD_INSTALL_WAIT_MS`). */
export const unsupportedGate = (
  reason: BrainUnavailable | "keys",
  edition: Edition | null,
  setup: SetupView | null,
  now = Date.now(),
): PlanGate => ({
  state: "unsupported",
  reason,
  ...(edition === "cloud" && reason !== "tool_off" && installOverdue(setup, now) ? { overdue: true } : {}),
});

/** A plan that doesn't run on the computer's system carries that system (`os`), for the picker to name it. */
const withSystem = (gate: PlanGate, os: string | undefined): PlanGate =>
  gate.state === "unsupported" && gate.reason === "system" && os ? { ...gate, os } : gate;

/**
 * The system a plan doesn't run on, as a picker names it before the plan is picked ("Windows",
 * `connectAi.offSystem`); null for any other gate.
 */
export const planOffSystem = (t: TFunction, gate: PlanGate) =>
  gate.state === "unsupported" && gate.reason === "system" && gate.os ? osName(t, gate.os) : null;

/** Under the other plans' row: those of them that don't run on the computer's system; undefined when they all do. */
export function othersOffSystem(t: TFunction, offSystem: (choice: PlanChoice) => string | null) {
  const off = OTHER_PLANS.filter((c) => offSystem(c) !== null);
  const [first] = off;
  if (!first) return undefined;
  const names = joinNames(
    off.map((c) => planLabel(t, c)),
    t,
  );
  return t("connectAi.offSystemSome", { count: off.length, names, system: offSystem(first) });
}

/**
 * The gate, first match wins. `brain` is the chosen agent's view (undefined while it loads); `computer` is that
 * computer's `/ai-accounts` row, which says whether it takes a coding plan's key. `caughtUp`: the view was asked
 * again after the Cloud's computer said ready (`catchUp`), so a view with no computer still has none, and nothing is
 * coming.
 */
export function planGate({
  choice,
  edition,
  setup,
  brain,
  computer,
  caughtUp = false,
  standing,
  now = Date.now(),
}: {
  choice: PlanChoice;
  edition: Edition | null;
  setup: SetupView | null;
  brain: AgentBrain | undefined;
  computer: AiComputer | undefined;
  caughtUp?: boolean;
  standing?: Pick<OrgStanding, "state" | "reason"> | null;
  now?: number;
}): PlanGate {
  const hold = planHoldOf(edition, standing);
  if (hold) return { state: "billing", hold };
  if (edition === "cloud" && setupPending(setup)) return { state: "preparing", view: setup };
  if (!brain || !edition) return { state: "loading" };
  // Who manages someone else's agent signs a plan of their own in for it wherever they may add one (`canManageAccounts`).
  if (!brain.canUsePlans && !brain.canManageAccounts) return { state: "locked", who: "owner" };
  if (!brain.computer)
    return edition === "cloud" && !caughtUp ? { state: "preparing", view: null } : { state: "missing" };
  if (!brain.computer.online) return { state: "offline" };
  const option = brain.options.find((o) => o.kind === kindOf(choice));
  if (!option?.available)
    return withSystem(unsupportedGate(option?.reason ?? "not_reported", edition, setup, now), brain.computer.os);
  if (!brain.accountsSupported) return unsupportedGate("runner_old", edition, setup, now);
  if (isPlanId(choice) && !computer?.keys) return unsupportedGate("keys", edition, setup, now);
  if (!brain.canManageAccounts) return { state: "locked", who: "computer" };
  return { state: "ready" };
}

/**
 * `planGate` for a person who owns no agent yet: a plan signs in on a computer they may add accounts to, and the
 * account then thinks for the agents they create there. Read off the computers' `/ai-accounts` rows (no agent, no
 * brain view) and `machines` (who connected each, its switches); `computer`: where it signs in, or the computer the
 * gate is about. `machineId`: that computer only (an agent's, whose order of use the account joins), never another
 * one that fits.
 */
export function planGateWithoutAgent({
  choice,
  edition,
  setup,
  computers: all,
  machines,
  machineId,
  standing,
  now = Date.now(),
}: {
  choice: PlanChoice;
  edition: Edition | null;
  setup: SetupView | null;
  computers: readonly AiComputer[] | undefined;
  machines?: readonly Pick<Machine, "id" | "pairedBy">[] | undefined;
  machineId?: string;
  standing?: Pick<OrgStanding, "state" | "reason"> | null;
  now?: number;
}): { gate: PlanGate; computer?: AiComputer } {
  const hold = planHoldOf(edition, standing);
  if (hold) return { gate: { state: "billing", hold } };
  if (edition === "cloud" && setupPending(setup)) return { gate: { state: "preparing", view: setup } };
  if (!all || !edition) return { gate: { state: "loading" } };
  const computers = machineId ? all.filter((c) => c.machineId === machineId) : all;
  const kind = kindOf(choice);
  const machineOf = (c: AiComputer) => machines?.find((m) => m.id === c.machineId);
  const fits = (c: AiComputer) => c.online && c.brains[kind] === true && (!isPlanId(choice) || c.keys);
  const addable = computers.filter((c) => c.canAdd);
  const computer = addable.find(fits) ?? addable.find((c) => c.online) ?? addable[0];
  if (!computer) {
    // `canAdd` is also false on a runner too old for accounts: one they connected, or nobody did, is that.
    const old = computers.find((c) => c.mine || machineOf(c)?.pairedBy === null);
    if (old)
      return {
        gate: old.online ? unsupportedGate("runner_old", edition, setup, now) : { state: "offline" },
        computer: old,
      };
    const first = computers[0];
    if (!first) return { gate: edition === "cloud" ? { state: "preparing", view: null } : { state: "missing" } };
    return { gate: { state: "locked", who: "computer" }, computer: first };
  }
  if (!computer.online) return { gate: { state: "offline" }, computer };
  if (computer.brains[kind] !== true)
    return {
      gate: withSystem(unsupportedGate(computer.off?.[kind] ?? "not_reported", edition, setup, now), computer.os),
      computer,
    };
  if (isPlanId(choice) && !computer.keys) return { gate: unsupportedGate("keys", edition, setup, now), computer };
  return { gate: { state: "ready" }, computer };
}

/**
 * The computer's own sign-in can think for the agent with this plan (`ownSignInReady`): Claude's or ChatGPT's, never
 * a coding plan's, which signs in with its key.
 */
export const ownSignInFor = (choice: PlanChoice, brain: AgentBrain | undefined, computer: AiComputer | undefined) =>
  !isPlanId(choice) && ownSignInReady(brain, computer, kindOf(choice));

/** A computer the viewer connected whose own Claude Code or Codex sign-in can think for their agent there. */
export interface OwnSignInElsewhere {
  machineId: string;
  name: string;
  kind: "claude_code" | "codex";
}

/**
 * The one-click way out of "no AI" on a self-hosted server (`thinkOnOwnSignIn`): a computer the viewer connected,
 * online, whose Claude Code or Codex is signed in on its own (`AiComputer.own`, which only whoever connected it sees).
 * New agents live on the server's own computer, where usually no CLI is signed in, and a computer's own sign-in thinks
 * only for its pairer's agents on that computer: so only for the agent's owner. Not on the Cloud, where agents live on
 * the workspace's computer only (`mayBeHome`). Not for the right hand: the server refuses to move it, and each
 * person's own computer's sign-in already thinks for them there (`thinkingAgent`). `kind` (the plan the card asked
 * for) goes first.
 */
export function ownSignInElsewhere({
  agent,
  meId,
  computers,
  edition,
  kind,
}: {
  agent: Pick<Agent, "ownerUserId" | "builtin"> | undefined;
  meId: string | null | undefined;
  computers: readonly AiComputer[] | undefined;
  edition: Edition | null;
  kind?: MachineAccountKind | null;
}): OwnSignInElsewhere | null {
  if (edition !== "selfhost" || !meId || agent?.ownerUserId !== meId || isRightHand(agent)) return null;
  const kinds = kind === "codex" ? (["codex", "claude_code"] as const) : (["claude_code", "codex"] as const);
  for (const k of kinds) {
    const c = computers?.find((c) => c.mine && c.online && c.brains[k] && c.own?.[k] !== undefined);
    if (c) return { machineId: c.machineId, name: c.name, kind: k };
  }
  return null;
}

/** The agent onto that computer's own sign-in (`ownSignInElsewhere`): its computer first, then who thinks. */
export async function thinkOnOwnSignIn(
  api: Pick<ApiClient, "sandbox" | "agents">,
  orgId: string,
  agentId: string,
  to: Pick<OwnSignInElsewhere, "machineId" | "kind">,
) {
  await api.sandbox.setTarget(orgId, agentId, to.machineId);
  return api.agents.setBrain(orgId, agentId, { brain: to.kind, account: null });
}

/** A plan tile reads dimmed when its plan can't sign in there at all (it still opens its panel, which says why). */
export const gateDims = (gate: PlanGate) =>
  gate.state === "missing" || gate.state === "unsupported" || gate.state === "billing";

/**
 * The gate passes by itself, with nothing for the person to do: the computer reconnecting, or (the Cloud's, which is
 * ours) its programs being installed or updated there, or any computer's runner saying what it has. The panel asks
 * again while it shows, as events may not say it. A program not allowed there is ours to allow, and the rest of
 * self-host's wait for someone (their computers are people's own).
 */
export const gateRechecks = (gate: PlanGate, edition: Edition | null) =>
  gate.state === "offline" ||
  (gate.state === "unsupported" &&
    !gate.overdue &&
    (gate.reason === "not_reported" || (edition === "cloud" && gate.reason !== "tool_off")));

/**
 * How long the server's own computer may take to connect the first time: its runner asks for its token every minute,
 * every 3 seconds before the server's first workspace (`agentes-runner host`), the desktop app at once when the site
 * tells it of a new workspace and every five minutes otherwise. Past this, it is offline like any other computer.
 */
export const HOST_CONNECT_WAIT_MS = 5 * 60_000;

type HostRow = Pick<Machine, "kind" | "lastSeenAt" | "protocol" | "createdAt">;

/**
 * The server's own computer (ADR 0060 §3), added with a new workspace and not connected yet: its row exists before the
 * runner here gets its token, so a plan's panel says it is connecting, with its steps waiting, instead of offline.
 */
export const hostConnecting = (gate: PlanGate, machine: HostRow | null | undefined, now = Date.now()) =>
  gate.state === "offline" && hostJoining(machine, now);

/**
 * Never connected: `lastSeenAt` is null too for who may not read it (ADR 0025), so the row must also have the protocol
 * it was made with, 1, which no runner that serves a host says.
 */
const hostJoining = (machine: HostRow | null | undefined, now: number) =>
  machine?.kind === "host" &&
  machine.lastSeenAt === null &&
  (machine.protocol ?? 1) === 1 &&
  now - Date.parse(machine.createdAt) < HOST_CONNECT_WAIT_MS;

/**
 * A self-hosted agent with no computer, as its plan's panel reads it: on a computer of the workspace the person may
 * give it (`brain.machines`) and add accounts to, an online one first, then the server's own still connecting
 * (`hostConnecting`, before its token reaches the runner, while the agent has none), then an offline one. Saving the
 * account moves the agent there (`setAgentBrain`). Anything else is returned as it is.
 */
export function withHomeComputer(
  brain: AgentBrain | undefined,
  computers: readonly AiComputer[] | undefined,
  machines: readonly (HostRow & Pick<Machine, "id">)[] | undefined,
  edition: Edition | null,
  now = Date.now(),
): AgentBrain | undefined {
  if (!brain || brain.computer || edition !== "selfhost") return brain;
  const addable = (id: string) => computers?.some((c) => c.machineId === id && c.canAdd) === true;
  const joining = (id: string) =>
    hostJoining(
      machines?.find((m) => m.id === id),
      now,
    );
  const home =
    brain.machines.find((m) => m.online && addable(m.machineId)) ??
    brain.machines.find((m) => joining(m.machineId)) ??
    brain.machines.find((m) => addable(m.machineId));
  if (!home) return brain;
  const { options, ...computer } = home;
  // Whoever reads an agent's brain view manages or owns it, so an account they may add there is one for it.
  const supported = addable(home.machineId);
  return { ...brain, computer, options, accountsSupported: supported, canManageAccounts: supported };
}

/** The Cloud's line per reason a plan can't sign in on the workspace's computer (`aiAccounts.connect.needsCloud.*`). */
const CLOUD_REASON = {
  no_computer: "preparing",
  exec_off: "execOff",
  runner_old: "runnerOld",
  keys: "runnerOld",
  tool_off: "toolOff",
  not_installed: "installing",
  // Said only past the wait: before it, the line says the computer is still looking.
  not_reported: "stuck",
  // The Cloud's computers run Linux, where every CLI runs: never said there.
  system: "stuck",
  windows_sandbox: "stuck",
  cant_start: "stuck",
  // The Cloud's programs are updated with its image: said as being updated.
  cli_outdated: "installing",
} as const satisfies Record<BrainUnavailable | "keys", string>;

/** Past the wait on the Cloud: a program still missing is ours to install (`notInstalled`); anything else is stuck. */
const overdueLine = (reason: BrainUnavailable | "keys") => (reason === "not_installed" ? "notInstalled" : "stuck");

/**
 * Why a plan's panel can't sign in yet, in plain words, with what happens next: an offline computer, or a reason the
 * plan can't sign in there (`unsupported`). On the Cloud the computer is ours, so the line says what it's doing (a
 * program being installed or updated, a restart) and that it comes back by itself (`rechecks`), or that it's on our
 * side. The Cloud's computer that never reached this agent has no line of its own: nothing is coming, as past a wait.
 * `hold`: a workspace on hold (`holdText`) waits for that, not for the computer, so it speaks instead. Null for any
 * other gate. `computer`: its name as the panel says it; `machine`: its row. A computer a person connected to the
 * Cloud is theirs, not ours: it gets self-host's words. A program off there is said alone, its way out is a button
 * beside the line (`ToolOffWayOut`).
 */
export function gateLine(
  t: TFunction,
  {
    gate,
    edition: asked,
    kind,
    computer,
    machine,
    hold,
    now = Date.now(),
  }: {
    gate: PlanGate;
    edition: Edition | null;
    kind: MachineAccountKind;
    computer: string;
    machine?: Partial<Pick<Machine, "lastSeenAt" | "kind" | "cliErrors" | "moving" | "maintenance">> | null;
    hold?: string | null;
    now?: number;
  },
): { text: string; rechecks: boolean } | null {
  const edition = asked === "cloud" && machine?.kind && machine.kind !== "managed" ? "selfhost" : asked;
  const rechecks = gateRechecks(gate, edition);
  const program = t(`brain.card.${kind}`);
  if (hold && (gate.state === "offline" || gate.state === "unsupported")) return { text: hold, rechecks: false };
  if (gate.state === "missing" && edition === "cloud")
    return { text: t("aiAccounts.connect.needsCloud.stuck", { computer, program }), rechecks };
  if (gate.state === "offline") {
    // Away for what we do to it (a move, a restart…): back by itself, never "use an API key for now".
    const away = maintenanceOf(machine);
    if (away?.away) return { text: maintenanceNamed(t, away, computer), rechecks };
    const seen = machine?.lastSeenAt ? Date.parse(machine.lastSeenAt) : null;
    if (edition === "cloud" && seen !== null && now - seen >= CLOUD_AWAY_MS)
      return { text: t("aiAccounts.connect.needsCloud.away", { computer }), rechecks };
    return {
      text:
        edition === "cloud"
          ? t("aiAccounts.connect.needsCloud.online", { computer })
          : t("brain.offline", { computer }),
      rechecks,
    };
  }
  if (gate.state !== "unsupported") return null;
  if (gate.reason === "not_reported" && !gate.overdue)
    return { text: t("brain.reasons.not_reported", { computer }), rechecks };
  if (edition === "cloud")
    return {
      text: t(`aiAccounts.connect.needsCloud.${gate.overdue ? overdueLine(gate.reason) : CLOUD_REASON[gate.reason]}`, {
        computer,
        program,
      }),
      rechecks,
    };
  if (gate.reason === "keys") return { text: t("aiAccounts.connect.needs.keys"), rechecks };
  if (gate.reason === "tool_off") return { text: t("brain.reasons.tool_offOne", { computer, program }), rechecks };
  if (gate.reason === "cant_start") {
    // The runner's error line for it, by the CLI's own name (Claude Code's is `claude`), or one of its codes.
    const said = machine?.cliErrors?.[brainTool(kind)] ?? machine?.cliErrors?.[kind];
    const words = { computer, program };
    if (said === CLI_HOME_ONLY) return { text: t("brain.reasons.home_only", words), rechecks };
    if (said === CLI_GIT_MISSING) return { text: t("connectAi.cli.gitMissing", words), rechecks };
    if (said) return { text: t("connectAi.cli.cantStart", { ...words, message: said }), rechecks };
  }
  // Too old for agentes.chat, or a blocked version: with the command that updates it where its own updater is the way.
  if (gate.reason === "cli_outdated") {
    const command = CLI_UPDATE_COMMAND[kind === "claude_code" ? "claude" : kind];
    return {
      text: command
        ? t("brain.reasons.cli_outdatedRun", { computer, program, command })
        : t("brain.reasons.cli_outdated", { computer, program }),
      rechecks,
    };
  }
  // The Devin CLI's pin has no Windows build (ADR 0253): its line says why, and the way out.
  if (gate.reason === "system" && kind === "devin" && gate.os === "windows")
    return { text: t("brain.reasons.systemDevin", { computer }), rechecks };
  return { text: t(`brain.reasons.${gate.reason}`, { computer, program }), rechecks };
}

/** The first account row of what the person has that its plan's gate dims (`gateDims`), with that gate. */
export function firstDimmed(rows: readonly ExistingAi[], gateOf: (choice: PlanChoice) => PlanGate) {
  for (const r of rows) {
    if (r.kind !== "account") continue;
    const gate = gateOf(planOfAccount(r.choice.login));
    if (gateDims(gate)) return { gate, kind: r.choice.login.kind };
  }
  return undefined;
}

/** Why a plan's rows are dimmed (`gateDims`), in one line under them. */
export function dimmedLine(
  t: TFunction,
  gate: PlanGate,
  where: {
    edition: Edition | null;
    kind: MachineAccountKind;
    computer: string;
    machine?: Partial<Pick<Machine, "lastSeenAt" | "kind">> | null;
  },
) {
  if (gate.state === "billing") return t("connectAi.billing");
  return gateLine(t, { gate, ...where })?.text ?? t("aiAccounts.connect.noComputer");
}

/** What a hold stops, said first on the phone: a plan's sign-in, the keys, or the team the onboarding just made. */
const HOLD_LEAD = {
  plan: "connectAi.billing",
  keys: "connectAi.key.closed",
  team: "standing.billing.teamReady",
} as const;

/**
 * The phone's words for what a billing hold stops: paying has no button or link there (ADR 0079 §6, App Store 3.1.1),
 * so whoever pays reads where, and anyone else who can.
 */
export const planHoldPhoneLine = (t: TFunction, mayPay: boolean, lead: keyof typeof HOLD_LEAD = "plan") =>
  t("common.joinSentences", {
    a: t(HOLD_LEAD[lead]),
    b: t(mayPay ? "connectAi.billingWeb" : "standing.billing.askAdmin"),
  });

/** The longest a plan's panel shows its sign-in loading while the agent's view is asked again (`catchUp`). */
const CATCH_UP_MS = 8000;

/**
 * The workspace's computer said ready while the agent's view from before has none (`behindComputer`): the reads asked
 * again, done when they settle or after `CATCH_UP_MS`, whichever comes first, so the sign-in never loads with no end.
 */
export const catchUp = (reads: readonly Promise<unknown>[], ms = CATCH_UP_MS): Promise<void> =>
  Promise.race([Promise.allSettled(reads).then(() => undefined), new Promise<void>((done) => setTimeout(done, ms))]);

/**
 * The Cloud's computer is ready and the agent's view says it has none: a view from before it was given that computer.
 */
export const behindComputer = (s: {
  edition: Edition | null;
  setup: SetupView | null;
  brain: Pick<AgentBrain, "computer"> | undefined;
}) => s.edition === "cloud" && s.setup?.phase === "ready" && s.brain !== undefined && !s.brain.computer;

/** The option a message asked for (Jev, a card); null for `any` and `task`. */
export const choiceOfIntent = (intent: ConnectIntent | undefined): AiChoice | null =>
  intent === "claude" || intent === "chatgpt" ? intent : intent === "api_key" ? "key" : null;

/** "For which agent": the one asked for, else the first with no AI, else the first. */
export const firstAgent = <A extends { id: string }>(
  agents: readonly A[],
  hasAi: (id: string) => boolean,
  asked?: string,
) => agents.find((a) => a.id === asked) ?? agents.find((a) => !hasAi(a.id)) ?? agents[0];

/** A plan signs in once per agent with the same account (`LOGIN_PER_AGENT`), so it can think for all of them. */
export const signsInPerAgent = (choice: PlanChoice) =>
  // OpenCode's account is its key alone (`zen`), like a coding plan's.
  loginPerAgent(kindOf(choice), isPlanId(choice) || choice === "zen" ? choice : null);

/** A plan's row in a computer's `shares` (`AiComputer`): Claude's and ChatGPT's sign-ins, or a coding plan's key. */
export const shareOf = (choice: PlanChoice): keyof NonNullable<AiComputer["shares"]> =>
  isPlanId(choice) ? "key" : kindOf(choice);

/** One sign-in of this plan on that computer thinks for all of the viewer's agents there (protocol 29). */
export const signsInOnce = (choice: PlanChoice, computer: Pick<AiComputer, "shares"> | undefined) =>
  computer?.shares?.[shareOf(choice)] === true;

/** What an agent thinks with now: a plan, the workspace's API key (`key`), or nothing yet (null). */
export type AgentAi = AiChoice | null;

/** What an agent thinks with (`AgentAi`), from its row's brain and its state in the AI status. */
export function agentAi(agent: Pick<Agent, "brain"> | undefined, state: AiState | undefined): AgentAi {
  const brain = agent?.brain;
  if (brain?.kind === "codex") return "chatgpt";
  if (brain?.kind === "cursor") return "cursor";
  if (brain?.kind === "opencode") return "zen";
  if (brain?.kind === "grok") return "grok";
  if (brain?.kind === "antigravity") return "gemini";
  if (brain?.kind === "devin") return "devin";
  if (brain?.kind === "claude_code") return isPlanId(brain.provider) ? brain.provider : "claude";
  return state === undefined || state === "no_ai" ? null : "key";
}

/** The plan an agent's computer brain signs in with, where its Connect opens; null on the model brain. */
export function agentPlan(agent: Pick<Agent, "brain"> | undefined): PlanChoice | null {
  const ai = agentAi(agent, undefined);
  return ai === "key" ? null : ai;
}

/**
 * The plan a card's Sign in again opens on: the agent's own, where the card says its sign-in ended and the agent
 * still thinks with a plan; null otherwise (Connect an AI, at the card's step).
 */
export const signInAgainPlan = (card: Pick<NoAiCard, "signedOut">, agent: Pick<Agent, "brain"> | undefined) =>
  card.signedOut ? agentPlan(agent) : null;

/** The "For" select's choice that signs a plan in for every agent of `allAgents`. */
export const ALL_AGENTS = "all";

/**
 * "All agents" for a plan: the viewer's agents that have no AI yet, and those already on this plan (they read as
 * done), on the computer of the first with no AI (else of the first on this plan). An agent on the API key stays
 * out, since a plan makes an agent answer only its owner and one on the key may be answering the team. One on
 * another plan keeps it. Empty where the plan's account thinks for one agent there (neither one sign-in for all,
 * `sharedOn`, nor one login per agent), and below two agents, where the choice is that one agent.
 */
export function allAgents<A extends { id: string }>({
  choice,
  agents,
  aiOf,
  machineOf,
  sharedOn,
}: {
  choice: PlanChoice;
  /** The viewer's agents, in team order. */
  agents: readonly A[];
  aiOf: (agentId: string) => AgentAi;
  /** The computer an agent works on; null or undefined while it has none. */
  machineOf: (agentId: string) => string | null | undefined;
  /** One sign-in of this plan thinks for all of the viewer's agents on that computer (`signsInOnce`). */
  sharedOn?: (machineId: string | null) => boolean;
}): A[] {
  const open = agents.filter((a) => {
    const ai = aiOf(a.id);
    return ai === null || ai === choice;
  });
  const first = open.find((a) => aiOf(a.id) === null) ?? open[0];
  const machine = first ? (machineOf(first.id) ?? null) : null;
  if (!signsInPerAgent(choice) && !sharedOn?.(machine)) return [];
  const set = open.filter((a) => (machineOf(a.id) ?? null) === machine);
  return set.length >= 2 ? set : [];
}

/**
 * Whom a plan's panel is for: the agent picked or asked for, all of `set` (`allAgents`) when picked or while two or
 * more of them have no AI yet, else the first agent with no AI (`host` before the others), else the first. "All
 * agents" picked where the plan signs in once per account is that same agent. With no set it is the agent whose
 * computer the panel reads, the same for "All agents", which is on that agent's computer.
 */
export function defaultTarget<A extends { id: string }>({
  agents,
  set,
  hasAi,
  asked,
  picked,
  host,
}: {
  agents: readonly A[];
  set: readonly { id: string }[];
  hasAi: (agentId: string) => boolean;
  asked?: string;
  /** What the "For" select says (`ALL_AGENTS` or an agent's id), once someone chose. */
  picked?: string;
  /** The agent whose face asks the question (the setup's AI step): the one the panel is for, while it has no AI. */
  host?: string;
}): string | undefined {
  const first = (agents.find((a) => a.id === host && !hasAi(a.id)) ?? firstAgent(agents, hasAi))?.id;
  if (picked === ALL_AGENTS) return set.length >= 2 ? ALL_AGENTS : first;
  for (const id of [picked, asked]) if (id && agents.some((a) => a.id === id)) return id;
  if (set.filter((a) => !hasAi(a.id)).length >= 2) return ALL_AGENTS;
  return first;
}

/**
 * Every agent with an AI is the viewer's and answers only them, so someone invited now has no agent to talk to (the
 * note before inviting). False while no agent has an AI.
 */
export function onlyOwnerReplies(agents: readonly Agent[], hasAi: (agentId: string) => boolean, viewerId: string) {
  const thinking = agents.filter((a) => hasAi(a.id));
  return (
    thinking.length > 0 &&
    thinking.every((a) => a.ownerUserId === viewerId && !answersOthers(audienceOf(a), a.ownerUserId))
  );
}

/**
 * Whether every one of these agents thinks (ready, or waiting for its computer: anything but "no AI"), read alike by
 * the onboarding's AI step and the arrival (ADR 0162, ADR 0160). Undefined while the status loads, and while it
 * doesn't list one of them yet: a status read before an agent was made says nothing about that agent, so the caller
 * waits for a fresh read instead of taking it as unanswered.
 */
export const teamThinks = (agentIds: readonly string[], status: AiStatus | undefined): boolean | undefined => {
  if (status === undefined) return undefined;
  const states = agentIds.map((id) => aiStateOf(status, id));
  if (states.some((s) => s === undefined)) return undefined;
  return states.length > 0 && states.every((s) => s !== "no_ai");
};

/**
 * Plans the right hand can't think with now, for the dialog that picks its AI (dimmed, each with why): a computer's own
 * sign-in, which names no account (it thinks only with a plan signed in as one), and an account whose computer is
 * away. Nothing to press there: it stands in on what can think meanwhile (ADR 0137 §7, amended 2026-11-15). One
 * entry per account (`groupPlans`), `ids` its logins, none for the one holding `inUse`.
 */
export type UnusablePlan = { id: string; ids: string[] } & (
  | { why: "computerOnly"; own: OwnSignInRow }
  | { why: "away"; account: AiAccounts["accounts"][number] }
);

export function rightHandUnusable(view: AiAccounts | null | undefined, inUse?: string | null): UnusablePlan[] {
  if (!view) return [];
  const away = new Set(view.computers.filter((c) => !c.online).map((c) => c.machineId));
  return [
    ...ownSignIns(view)
      .filter((own) => own.key !== inUse)
      .map((own): UnusablePlan => ({ id: own.key, ids: [own.key], why: "computerOnly", own })),
    ...groupPlans(view.accounts.filter((a) => a.status === "active" && away.has(a.machineId)))
      .filter((p) => !p.logins.some((l) => l.id === inUse))
      .flatMap(({ logins }): UnusablePlan[] => {
        const account = logins[0];
        return account ? [{ id: account.id, ids: logins.map((l) => l.id), why: "away", account }] : [];
      }),
  ];
}
