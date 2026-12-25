import type { Agent, Message, TalkAsk } from "../api/types";
import { planKeepsOut } from "./audience";
import { mentionsHandle } from "./markdown";

/**
 * "Pedir para falar" (`talk_request`): what shows under a message about the agents it named that don't answer its
 * author. The author sees why and asks (`locked`), then that it went out (`sent`) or was refused (`denied`); once let
 * through, nothing (the agent's receipt says the rest). Whoever looks after the agent sees the waiting ask (`decide`),
 * and nobody else sees anything: a person's reach is theirs to see.
 */
export type TalkLine =
  /** My roles, or this channel, keep me from agents (`TalkRefusal`): said once for all it named, never an ask. */
  | { kind: "refused"; agentId: string; code: TalkRefusal }
  | { kind: "locked"; agentId: string }
  /** Its audience takes me, but its plan answers only its owner (`planKeepsOut`): who decides, never an ask. */
  | { kind: "plan"; agentId: string }
  | { kind: "sent"; agentId: string; ask: TalkAsk }
  | { kind: "denied"; agentId: string; ask: TalkAsk }
  | { kind: "decide"; agentId: string; ask: TalkAsk };

/** Why no agent answers what I write, whoever it is: my roles don't talk to agents, or this channel's exceptions. */
export type TalkRefusal = "audience.no_talk" | "channel.agents_denied";

export const talkRefusal = (talks: boolean, here: boolean): TalkRefusal | null =>
  !talks ? "audience.no_talk" : !here ? "channel.agents_denied" : null;

export const isTalkRefusal = (code: string | undefined): code is TalkRefusal =>
  code === "audience.no_talk" || code === "channel.agents_denied";

type AgentFacts = Pick<Agent, "id" | "canTalk" | "brain">;

export function talkLinesOf(
  message: Pick<Message, "id" | "author" | "mentionedAgentIds" | "local" | "receipts">,
  me: string,
  agentById: ReadonlyMap<string, AgentFacts>,
  asks: readonly TalkAsk[] | undefined,
  /** With one, no agent's owner can change a thing, so I'm not offered to ask. */
  refusal: TalkRefusal | null,
): TalkLine[] {
  if (message.local) return [];
  const here = (asks ?? []).filter((a) => a.messageId === message.id);
  const out: TalkLine[] = here
    .filter((a) => a.canDecide && a.status === "pending")
    .map((ask) => ({ kind: "decide", agentId: ask.agentId, ask }));
  if (message.author.type !== "person" || message.author.id !== me) return out;
  for (const agentId of new Set(message.mentionedAgentIds)) {
    const ask = here.find((a) => a.agentId === agentId && a.requesterUserId === me);
    if (ask?.status === "pending") out.push({ kind: "sent", agentId, ask });
    else if (ask?.status === "denied") out.push({ kind: "denied", agentId, ask });
    // The server's receipt, once there, says whether it kept the agent out of this message (an old message it
    // answered before its audience changed isn't one to ask about).
    else if (!ask && !refusal && agentById.get(agentId)?.canTalk === false && !answeredBefore(message, agentId))
      out.push({ kind: "locked", agentId });
    else if (!ask && !refusal && planKeepsOut(agentById.get(agentId)) && message.receipts?.blocked?.includes(agentId))
      out.push({ kind: "plan", agentId });
    else if (!ask && refusal && message.receipts?.blocked?.includes(agentId) && !out.some((l) => l.kind === "refused"))
      out.push({ kind: "refused", agentId, code: refusal });
  }
  return out;
}

const answeredBefore = (message: Pick<Message, "receipts">, agentId: string) =>
  message.receipts?.blocked !== undefined && !message.receipts.blocked.includes(agentId);

/**
 * The agents a draft @mentions that don't answer me (`canTalk` false, or its plan keeps me out: `planKeepsOut`), in
 * the order the team lists them.
 */
export function lockedMentions<A extends Pick<Agent, "handle" | "canTalk" | "brain">>(
  text: string,
  agents: readonly A[],
): A[] {
  if (!text.includes("@")) return [];
  return agents.filter((a) => (a.canTalk === false || planKeepsOut(a)) && mentionsHandle(text, a.handle));
}
