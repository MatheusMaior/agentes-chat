import type { TFunction } from "i18next";
import type { Agent, AgentStatus, AiStatus } from "../api/types";
import type { CallAgentAi, CallAiCode, CallRecapCard } from "../calls/types";
import { ownsAgentMe } from "./agent-owner";
import { audienceNotice, canTalk, managesAgent, planKeepsOut, planOwnerOnlyText } from "./audience";
import { firstName } from "./format";
import { agentGrammar } from "./grammar";
import {
  mayConnectAi,
  noAiLockedLine,
  noAiReasonKey,
  planLineKey,
  RIGHT_HAND_PLAN_LINES,
  type RightHandPlanLine,
} from "./no-ai";
import { agentStatusShort, isOutOfOffice, LIMIT_ICON } from "./presence";
import { isRightHand } from "./right-hand";

/**
 * Why an agent's AI can't answer in a call (`CallParticipant.ai`), as both apps say it: a chip's short words, one
 * sentence behind it, and the one way out for whoever may take it.
 */

type CallAgent = Pick<
  Agent,
  "name" | "builtin" | "ownerUserId" | "ownerRoleId" | "owns" | "canManage" | "canTalk" | "brain"
>;

/** What this person sees of it: null when the agent answers them, whoever else it can't. */
export const callAiFor = (ai: CallAgentAi | null | undefined, meId: string): CallAgentAi | null =>
  ai && (!ai.people || ai.people.includes(meId)) ? ai : null;

/** It answers nobody in the call: its microphone looks off and its face stops following who speaks. */
export const callAiSilent = (ai: CallAgentAi | null | undefined) => Boolean(ai && !ai.people);

/** One icon per cause, wherever the words don't fit. */
export const CALL_AI_ICON = {
  no_ai: "plug",
  limit: LIMIT_ICON,
  budget: LIMIT_ICON,
  not_yours: "lock",
  getting_ready: "clock",
  offline: "computerLinux",
  failing: "info",
} as const satisfies Record<CallAiCode, string>;

/** The chip's words: "No AI", "Out of limit · back at 3:00 PM". `when: false` leaves the time to the details. */
export function callAiShort(
  t: TFunction,
  ai: CallAgentAi,
  locale?: string,
  { now = new Date(), when = true }: { now?: Date; when?: boolean } = {},
): string {
  switch (ai.code) {
    case "no_ai":
      return t("noAi.chip");
    case "limit":
      return (
        agentStatusShort(
          t,
          {
            by: "auto",
            text: null,
            kind: "out_of_plan",
            subject: null,
            emoji: null,
            until: (when && ai.resetsAt) || null,
          },
          locale,
          now,
        )?.text ?? ""
      );
    case "budget":
      return t("presence.agent.out_of_budgetShort");
    case "not_yours":
      return t("call.ai.notYou");
    case "getting_ready":
      return t("call.ai.gettingReady");
    case "offline":
      return t("presence.offline");
    case "failing":
      return t("call.ai.failing");
  }
}

/** Lines that name what a call doesn't say (which model, whose plan): the plain line stands in for them. */
const NAMES_MORE: ReadonlySet<string> = new Set<RightHandPlanLine>([
  "model_limit",
  "model_region",
  "model_off",
  "plans_not_yours",
]);

/** The one sentence behind the chip. `nameOf`, `roleName`: a person's and a role's name by their id. */
export function callAiLine(
  t: TFunction,
  ai: CallAgentAi,
  agent: CallAgent,
  nameOf: (userId: string) => string | undefined,
  roleName?: (roleId: string) => string | undefined,
): string {
  const g = agentGrammar(agent.name);
  switch (ai.code) {
    case "limit":
      return t("noAi.rightHand.plan_limit", g);
    case "budget":
      // One person's own limit, or the agent's.
      return ai.people
        ? t("errors.images.personLimit")
        : t("notifications.teamWatch.budget_out", { names: agent.name, count: 1 });
    case "not_yours":
      // Whom it answers keeps them out, or their own roles do: nothing about its plan.
      if (!canTalk(agent)) return audienceNotice(t, agent as Agent, nameOf, roleName) || t("audience.notice.noTalk");
      return isRightHand(agent)
        ? t("noAi.rightHand.plan_not_shared", g)
        : planOwnerOnlyText(t, agent, nameOf) || t("audience.notice.planOwnerOnly", g);
    case "getting_ready":
      return t("call.ai.gettingReadyLine", g);
    case "failing":
      return t("call.ai.failingLine", g);
    default:
      return ai.reason && RIGHT_HAND_PLAN_LINES.has(ai.reason) && !NAMES_MORE.has(ai.reason)
        ? t(planLineKey(ai.reason as RightHandPlanLine), g)
        : t(ai.code === "offline" ? "noAi.rightHand.computer_away" : noAiReasonKey(ai.reason), g);
  }
}

/**
 * The way out for this person: `connect` an AI, `share` the plan with everyone (or ask its owner), raise the `budget`,
 * open its `computer`. `ask`: someone else's to fix (`callAiAsk`). Null: it comes back by itself, or the sentence says
 * who can.
 */
export type CallAiFix = "connect" | "share" | "budget" | "computer" | "ask";

export function callAiFix(
  ai: CallAgentAi,
  agent: CallAgent,
  meId: string,
  org: Parameters<typeof mayConnectAi>[2],
): CallAiFix | null {
  if (ai.code === "getting_ready" || ai.code === "failing") return null;
  if (ai.code === "not_yours" && !isRightHand(agent)) return planKeepsOut(agent) ? "share" : null;
  if (ai.code === "budget") return managesAgent(agent) && !ai.people ? "budget" : "ask";
  // Its computer is its owner's to choose too, and the right hand's each person's own.
  if (ai.code === "offline" || ai.reason === "runner_outdated" || ai.reason === "commands_off")
    return managesAgent(agent) || ownsAgentMe(agent, meId) || isRightHand(agent) ? "computer" : "ask";
  return mayConnectAi(agent, meId, org) ? "connect" : "ask";
}

/**
 * Why a call's recap has no summary (`CallRecapCard.ai`), in one sentence, and whether connecting an AI to `agent` (the
 * one whose AI that is) is a way out for this person. `now`: how that agent's AI is by now (`aiStateOf`): one connected
 * since is no longer the reason.
 */
export function recapWhy(
  t: TFunction,
  card: Pick<CallRecapCard, "ai" | "state">,
  agent: CallAgent | undefined,
  meId: string,
  org: Parameters<typeof mayConnectAi>[2],
  now: AiStatus["agents"][number]["state"] | undefined,
): { text: string; connect: boolean } {
  const { ai } = card;
  const waits = card.state === "writing";
  const none = ai?.code === "no_ai" && !(ai.reason && RIGHT_HAND_PLAN_LINES.has(ai.reason));
  if (none && now && now !== "no_ai") return { text: t("callRecap.failed"), connect: false };
  if (ai && (none || ai.code === "limit"))
    return {
      text: t(none ? "callRecap.noAi" : waits ? "callRecap.waitsLimit" : "callRecap.atLimit"),
      connect: agent !== undefined && callAiFix(ai, agent, meId, org) === "connect",
    };
  // Only while it is true: a card that is over says nothing of how a computer is now.
  const away = waits && ai?.code === "offline" && agent;
  return { text: away ? callAiLine(t, ai, agent, () => undefined) : t("callRecap.failed"), connect: false };
}

/** Who can fix it, for whoever can't (`ask`). `owner`: the name of the agent's owner, a person's or a role's. */
export function callAiAsk(t: TFunction, ai: CallAgentAi, agent: CallAgent, owner: string | undefined): string {
  if (ai.code === "no_ai" || ai.code === "limit") return noAiLockedLine(t, agent, owner);
  // A budget is for who manages agents to raise, and a person's own limit for an admin: never its owner.
  return owner && ai.code !== "budget"
    ? t("call.ai.fixOwner", { owner: agent.ownerRoleId ? owner : firstName(owner) })
    : t("call.ai.fixAdmins");
}

/**
 * The same before a call (the invite list, a DM's call button), from what the lists say of the agent. A computer away
 * for a moment says nothing: it wakes for the call.
 */
export function callAiBefore(
  agent: CallAgent | undefined,
  ai: AiStatus["agents"][number] | undefined,
  status: Pick<AgentStatus, "presence" | "status"> | undefined,
): CallAgentAi | null {
  if (status?.presence === "offline") return { code: "offline" };
  if (ai?.state === "no_ai")
    return ai.reason === "plan_not_shared" || ai.reason === "plans_not_yours"
      ? { code: "not_yours", reason: ai.reason }
      : { code: "no_ai", ...(ai.reason ? { reason: ai.reason } : {}) };
  if (planKeepsOut(agent)) return { code: "not_yours" };
  const line = status?.status;
  if (!line || !isOutOfOffice(line)) return null;
  return line.kind === "out_of_budget"
    ? { code: "budget" }
    : { code: "limit", ...(line.until ? { resetsAt: line.until } : {}) };
}
