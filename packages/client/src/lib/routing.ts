import type { TFunction } from "i18next";
import type { AiRouting, DecidedBy } from "../api/types";
import type { ReceiptView } from "../realtime/receipts";
import { agentGrammar } from "./grammar";

/**
 * Whether something reads this person's messages that mention nobody (Jev, a small model, or their own plan), so an
 * agent set to answer on its own can join in (ADR 0074). An older server says nothing: as before, yes.
 */
export const picksForMe = (routing: AiRouting | undefined) =>
  !routing || routing.mine === "jev" || routing.mine === "model" || routing.mine === "plan";

/**
 * Whether the channel's responsible agent, set to answer on its own, takes what a person says to the room: with any
 * router on, also rules alone (no key, plans only). Only with the router off does it wait for a mention.
 */
export const leadTakesRoom = (routing: AiRouting | undefined) => routing?.mine !== "off";

/** What "On its own" means for this person's messages: the topic, only replies and follow-ups, or only mentions. */
export const replyAloneKey = (routing: AiRouting | undefined) =>
  picksForMe(routing)
    ? "channelMembers.replyAloneHelp"
    : routing?.mine === "off"
      ? "channelMembers.replyAloneOff"
      : "channelMembers.replyAloneRules";

/** Why the agent was picked, as the receipt's last line: the rule it followed (ADR 0074). */
export interface Decider {
  rule: Exclude<Extract<DecidedBy, { step: "rule" }>["rule"], "alone">;
  text: string;
}

/**
 * The receipt's last line, once a rule picked an agent ("Uma resposta para a Ada"). Null when an AI picked (Jev, a
 * small model, a plan: which one means nothing to most people, the decision stays stored), for `alone` (a person with
 * nobody else here: the reason adds nothing for them, it stays stored), for a decision for nobody (the line under the
 * message says it) and one made before the server said who decided.
 */
export function deciderOf(t: TFunction, view: ReceiptView, names: { agent: (id: string) => string }): Decider | null {
  const by = view.decidedBy;
  const status = view.status;
  const first =
    status && status.kind !== "nobody" && status.kind !== "no_ai" && status.kind !== "platform_cap"
      ? status.agents[0]
      : undefined;
  if (by?.step !== "rule" || by.rule === "alone" || first === undefined) return null;
  return { rule: by.rule, text: t(`receipts.by.${by.rule}`, agentGrammar(names.agent(first))) };
}

/**
 * A person's mention of everyone that one agent answered for all of them, or that asked nothing of them
 * (`meta.everyoneShape`): one quiet line under the message, "5 agentes viram · Ada respondeu por todos", never one
 * reply each. Its words and who it shows, or null for any other message.
 */
export function everyoneLineOf(
  t: TFunction,
  meta: Record<string, unknown> | null | undefined,
  view: ReceiptView,
  names: { agent: (id: string) => string },
): { text: string; hint: string; faces: string[] } | null {
  const shape = meta?.everyoneShape as { answer?: unknown; by?: unknown } | undefined;
  if (shape?.answer !== "one" && shape?.answer !== "none") return null;
  if (view.seen.length < 2) return null;
  const by = shape.answer === "one" && typeof shape.by === "string" && view.seen.includes(shape.by) ? shape.by : null;
  const seen = t("receipts.everyone.seen", { count: view.seen.length });
  if (!by) return { text: seen, hint: t("receipts.everyone.hintNone"), faces: view.seen };
  const answered = view.status?.kind === "handled" && view.status.agents.includes(by);
  const name = names.agent(by);
  const who = t(answered ? "receipts.everyone.answered" : "receipts.everyone.answering", { name });
  return {
    text: `${seen} · ${who}`,
    hint: t("receipts.everyone.hintOne", { name }),
    // The one who answers first.
    faces: [by, ...view.seen.filter((id) => id !== by)],
  };
}
