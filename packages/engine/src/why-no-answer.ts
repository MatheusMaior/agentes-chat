import type { Database } from "@agenteschat/db";
import { type AiStatusDeps, agentAiStates } from "./ai-status";
import { readableChannelIds } from "./channels";
import { describeMessages, messageIdOf } from "./message-links";
import { operatorExplainMessage } from "./operator-runs";
import { personBehindCall } from "./requester";
import { DEFAULT_CAP, UNDER_NEED_GATE } from "./router";
import { stopsWork } from "./standing";
import type { ToolDefinition } from "./tools/types";

export const WHY_NO_ANSWER_TOOL = "why_no_answer";

/** What `hop_limit` is checked against here: the server's own limit only tells a chain apart from a person. */
const MAX_HOPS = 100;

/**
 * What each routing marker of a decision for nobody means, and its way out. A function: the setup tools load this
 * module while the router's may still be loading.
 */
const markerWords = (): Record<string, string> => ({
  [UNDER_NEED_GATE]: "the router read it as needing no agent. Way out: mention the agent.",
  "held back": "the router read it as an ok or a thanks, which gets a reaction, not a reply.",
  "for people": "it mentions people, so it is for them. Way out: mention the agent too.",
  "already answered by another agent": "another agent already answered it in this conversation.",
  [DEFAULT_CAP]: "the channel reached its hour's cap of answers nobody asked for by name. Way out: mention the agent.",
});

/**
 * The right hand's answer to "why didn't @ada answer?" (or stop): what routing decided on one message, each agent's
 * state there now and its run's end, with one way out per cause. Built on the operators' `operatorExplainMessage`, for
 * a message the person behind the call reads. Never the message's words: only facts and codes.
 */
export function whyNoAnswerTool(deps: { ai?: Pick<AiStatusDeps, "gateway" | "machines"> }): ToolDefinition {
  return {
    name: WHY_NO_ANSWER_TOOL,
    description:
      "Find out why agents did not answer a message, or why their answer stopped: what the router decided, each agent's state in that conversation now (answers on its own or only when mentioned, may talk to the author, AI signed in, budget) and how its run ended, each with its way out. Give `message`: its id or link (read_conversation finds it). Only a message the person who asked can read.",
    scope: "setup:write",
    inputSchema: {
      type: "object",
      properties: { message: { type: "string", minLength: 1, maxLength: 300, description: "Its id or link." } },
      required: ["message"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Check why an agent didn't answer" }),
    async execute(input, ctx) {
      const person = await personBehindCall(ctx);
      if (!person) return { content: "Only a person's request checks why an agent didn't answer.", isError: true };
      const notFound = { content: "Not found, or not a conversation the person who asked can read.", isError: true };
      const id = messageIdOf(String(input.message ?? ""), ctx.orgId);
      const [m] = id ? await describeMessages(ctx.db, ctx.orgId, [id]) : [];
      if (!m || !(await readableChannelIds(ctx.db, ctx.orgId, person, [m.channelId])).has(m.channelId)) return notFound;
      const found = await operatorExplainMessage(ctx.db, m.id, { maxHops: MAX_HOPS });
      if (!found || found.message.orgId !== ctx.orgId) return notFound;
      const ai = deps.ai
        ? await agentAiStates(
            { db: ctx.db, ...deps.ai },
            ctx.orgId,
            found.agents.map((a) => a.agentId),
          )
        : new Map();
      return { content: whyNoAnswerText(found, ai) };
    },
  };
}

/** The way out of an agent's AI that isn't ready, as `why_no_answer` and `explain_agent` say it. */
export const aiWayOut = (state: { reason?: string | undefined }) =>
  state.reason === "not_signed_in"
    ? "sign its AI account in again (offer_connect_ai)"
    : "connect or fix its AI (offer_connect_ai)";

type Explained = NonNullable<Awaited<ReturnType<typeof operatorExplainMessage>>>;

/** Why no agent works in this workspace at all, when that is so. */
const workspaceStop = ({ workspace, skipped }: Explained) => {
  const held = workspace.deleting
    ? "being deleted"
    : workspace.billingHold
      ? `on hold (${workspace.billingHold})`
      : skipped === "workspace_paused" && stopsWork(workspace.standing)
        ? "paused"
        : null;
  if (held) return `The workspace is ${held}: agents don't work until that is settled.`;
  return workspace.agentsPaused ? ALL_PAUSED : null;
};
const ALL_PAUSED = "An admin paused all the agents of this workspace: none works until an admin resumes them.";

/** What routing left on the message, by its verdict. */
const VERDICT_WORDS: Partial<Record<Explained["verdict"], string>> = {
  no_ai: "No agent here had an AI to think with.",
  job_pending: "It is still waiting to be routed: give it a minute.",
  job_failed: "Routing it failed on the server. Way out: mention the agent.",
};

/** What keeps an agent out of the message's conversation as things are now. */
const agentStops = (now: Explained["agents"][number]["now"]) => [
  ...(now.archived ? ["archived"] : []),
  ...(now.held ? ["held by the operators"] : []),
  ...(now.inChannel ? [] : ["not in this conversation"]),
];

/**
 * Why no run answers a message, for the AI app that waits on it: the message's own facts and those of the agent it was
 * sent to, never another agent's; whether its author may talk to that agent, only to the author. Null when nothing
 * stored says.
 */
export async function noRunReason(
  db: Database,
  message: { id: string; authorUserId: string | null },
  agentId: string | null,
  readerId: string,
): Promise<string | null> {
  const found = await operatorExplainMessage(db, message.id, { maxHops: MAX_HOPS });
  if (!found) return null;
  const agent = found.agents.find((a) => a.agentId === agentId);
  const words = markerWords();
  const stops = agent ? agentStops(agent.now) : [];
  if (agent?.now.mayTalk === false && message.authorUserId === readerId)
    stops.push("not open to messages from the person who sent this");
  return (
    [
      workspaceStop(found),
      VERDICT_WORDS[found.verdict],
      ...(found.routing?.reasonCodes ?? []).map((code) => words[code] && `${code}: ${words[code]}`),
      agent && stops.length > 0 ? `@${agent.handle} is ${stops.join(", ")}.` : null,
    ]
      .filter(Boolean)
      .join(" ") || null
  );
}

/** The facts as lines the right hand turns into words for the person. */
export function whyNoAnswerText(
  found: Explained,
  ai: Map<string, { state: string; reason?: string | undefined }>,
): string {
  const { verdict, skipped, routing, message } = found;
  const handle = (agentId: string) => `@${found.agents.find((a) => a.agentId === agentId)?.handle ?? agentId}`;
  const lines = [`Message ${message.id} (${message.authorType}'s, in a ${message.channelKind ?? "conversation"}).`];
  lines.push(`Verdict: ${verdict}${skipped ? ` (${skipped})` : ""}.`);
  const stop = workspaceStop(found);
  if (stop)
    lines.push(
      `${stop} Way out: ${stop === ALL_PAUSED ? "an admin presses Resume in the task manager" : "offer_open_page to billing"}.`,
    );
  if (routing) {
    const picked = routing.selectedAgentIds.map(handle);
    lines.push(
      `Routing: ${routing.strategy}${picked.length ? `, gave it to ${picked.join(", ")}` : ", gave it to nobody"}${routing.reasonCodes.length ? ` (${routing.reasonCodes.join("; ")})` : ""}.`,
    );
    if (routing.strategy === "none" && !routing.error)
      lines.push(
        "Nothing in this workspace reads messages that mention nobody: no TypeSafe or OpenRouter key, no API key with a small model, and no plan picks for this person. So agents answer mentions, replies, follow-ups and what is said to the room (by the channel's responsible agent, else its oldest agent, up to the hour's default picks), but not an ok, what names a person or another agent, or people talking among themselves. Way out: mention the agent, set a responsible agent for the channel (set_channel_lead), or add one of those keys (offer_connect_ai).",
      );
    else if (routing.strategy === "none")
      lines.push("Every router step failed on it. Way out: mention the agent, and try again later.");
    const words = markerWords();
    for (const code of routing.reasonCodes) if (words[code]) lines.push(`- ${code}: ${words[code]}`);
  }
  const said = VERDICT_WORDS[verdict];
  if (said) lines.push(verdict === "no_ai" ? `${said} Way out: offer_connect_ai.` : said);
  if (skipped === "direct_conversation") lines.push("A direct conversation: its agent answers without routing.");
  if (skipped === "no_candidates")
    lines.push("No agent here answers this person's messages that mention nobody (see each agent below).");
  lines.push("Agents:");
  for (const a of found.agents) {
    const facts: string[] = [];
    const out: string[] = [];
    if (a.mentioned) facts.push("mentioned");
    if (a.selected) facts.push("picked");
    facts.push(...agentStops(a.now));
    if (!a.now.inChannel) {
      out.push("add it to the channel (propose_settings_change)");
    } else if (a.now.autoReply === false) {
      facts.push("answers here only when mentioned");
      out.push('mention it, or turn on "On its own" for it here (propose_settings_change)');
    }
    if (a.now.mayTalk === false) {
      facts.push("may not talk to the message's author");
      out.push("add that person to who may talk to it (propose_settings_change)");
    }
    if (a.now.overBudget) {
      facts.push("its monthly budget is spent");
      out.push("raise its budget (propose_settings_change)");
    }
    const state = ai.get(a.agentId);
    if (state && state.state !== "ready") {
      facts.push(`AI ${state.state}${state.reason ? ` (${state.reason})` : ""}`);
      out.push(aiWayOut(state));
    }
    const run = a.run;
    if (run) {
      facts.push(
        `run ${run.status}${run.errorCode ? ` (${run.errorCode})` : ""}${run.waitCode ? `, waiting on ${run.waitCode}` : ""}`,
      );
      if (run.status === "failed")
        out.push("Continuar where its message there shows that button, else mention it again");
    }
    lines.push(
      `- @${a.handle}: ${facts.join(", ") || "nothing stands in its way"}${out.length ? `. Way out: ${out.join("; ")}` : ""}.`,
    );
  }
  return lines.join("\n");
}
