import type { PubSub } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { planState, planWindows, windowReadAt } from "@agenteschat/ui/plan-state";
import { zoneOf } from "./context";
import { ago } from "./format";
import { defaultAccountLabel } from "./machine-accounts";
import { place } from "./places";
import { type AgentPlanUsageView, type ApiAgentUsage, agentUsageFor, type PlanAccountUsage } from "./plan-usage";
import { personBehindCall } from "./requester";
import { thinkingAgent } from "./right-hand";
import { describeWhen } from "./schedule";
import type { ToolDefinition, ToolSource } from "./tools/types";
import { grantUsageOverride, IGNORE_LIMIT_TOOL } from "./usage-pause";

export const USAGE_TOOL = "get_my_usage";

/** The apps' English names of a plan's windows (`aiAccounts.usage.window`). */
const WINDOW_NAMES: Record<string, string> = {
  five_hour: "5 hours",
  seven_day: "Week",
  seven_day_opus: "Week · Opus",
  seven_day_sonnet: "Week · Sonnet",
  monthly: "Month",
};

/** `Claude plan "Pessoal" (Max), Ana's`; a computer's own sign-in by its maker. */
function planName(a: PlanAccountUsage) {
  const maker = defaultAccountLabel(a.kind, [], a.provider);
  const plan = a.plan ? ` (${a.plan.charAt(0).toUpperCase()}${a.plan.slice(1)})` : "";
  const whose = a.ownerName ? `, ${a.ownerName}'s` : "";
  return a.label ? `${maker} plan "${a.label}"${plan}${whose}` : `the computer's own ${maker} sign-in${plan}${whose}`;
}

/** The plan it thinks with: its windows as the apps draw them (tightest first, a reset one empty), with its part. */
function planText(a: PlanAccountUsage, agentId: string, zone: string, now: Date) {
  const head = `In this conversation you think with ${planName(a)}${a.signedOut ? ", signed out on its computer" : ""}: what you use here counts against that plan's limits, not against an API budget.`;
  const usage = a.usage;
  if (!usage || (usage.windows.length === 0 && !usage.limited)) {
    return `${head} Its limits aren't known yet: its computer reports them while you think.`;
  }
  const at = now.getTime();
  const when = (iso: string) => describeWhen(new Date(iso), zone, now);
  const lines = planWindows(usage, at).map((w) => {
    const name = WINDOW_NAMES[w.kind] ?? w.label ?? "Other limit";
    const resets = w.resetsAt && Date.parse(w.resetsAt) > at ? `, resets ${when(w.resetsAt)}` : "";
    // Null: a window of unknown length has no estimate.
    const part = w.used > 0 && w.agents ? (w.agents.find((p) => p.agentId === agentId)?.percent ?? 0) : null;
    // Read too long ago it may have reset early (the apps show only its age): never a number to plan on.
    if (w.stale)
      return `- ${name}: ${w.used}% used when last read ${ago(new Date(windowReadAt(usage, w) ?? usage.at), at)}; it may have reset since.`;
    return `- ${name}: ${w.used}% used${resets}.${part === null ? "" : ` Your part: about ${part}%.`}`;
  });
  const { state, until, paid } = planState(usage, at);
  return [
    head,
    lines.length > 0
      ? `Its limits, shared by everyone who thinks with it (your part is an estimate), as its computer reported them ${ago(new Date(usage.at), at)}:\n${lines.join("\n")}`
      : "",
    state === "limited"
      ? `At the limit${until ? ` until ${when(until)}` : " now"}.`
      : paid
        ? `At the limit of its windows. Its owner's own agents go on into ${paid === "credits" ? "its credits" : "its paid extra usage"}; on a plan lent to you, you wait for the reset.`
        : state === "almost"
          ? "Almost at the limit."
          : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** This month's tokens, plans and API apart. */
function tokensText(view: AgentPlanUsageView) {
  const plan = view.sources.filter((s) => s.type === "plan").reduce((n, s) => n + s.tokens, 0);
  const api = view.tokens - plan;
  const split =
    plan > 0 && api > 0
      ? ` (${plan.toLocaleString("en-US")} on plans, ${api.toLocaleString("en-US")} through the API)`
      : plan > 0
        ? " (all on plans)"
        : api > 0
          ? " (all through the API)"
          : "";
  return `Tokens this month (UTC), in all your conversations: ${view.tokens.toLocaleString("en-US")}${split}.`;
}

function budgetText(api: ApiAgentUsage, zone: string, now: Date) {
  const resets = describeWhen(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)), zone, now);
  return `API budget this month: ${api.budgetPercent}% used (only use through the API counts, never a plan's). It resets ${resets}.`;
}

/**
 * Which account answers this conversation, said once: what thinks for this run (`ToolContext.thinksWith`, a stand-in
 * key or plan included) over the agent's stored brain, and for the right hand the AI of the person it answers.
 */
function thinkerText(
  view: AgentPlanUsageView,
  agentId: string,
  runBrain: string | null,
  onApi: boolean,
  zone: string,
  now: Date,
) {
  if (runBrain === "model" && view.current)
    return `In this conversation you think through the API: a key stands in for ${planName(view.current)}, which can't think for you now. What you use here counts against your monthly API budget, not against the plan's limits.`;
  if (view.current) return planText(view.current, agentId, zone, now);
  if (runBrain && runBrain !== "model")
    return "In this conversation a plan of the workspace thinks for you, standing in for your key: what you use here counts against that plan's limits, not against your API budget.";
  return onApi
    ? "In this conversation you think through the API (a key, not a plan): what you use here counts against your monthly API budget, with no plan limits."
    : "No plan thinks for you right now.";
}

/**
 * `get_my_usage`: the agent's own usage as its page's Uso tab shows it (ADR 0063 §6): the windows of the plan it
 * thinks with and its part of each, its tokens this month, and how much of its API budget it used where it thinks
 * through the API (always on the model brain, on a plan once it spent through the API this month). Never another
 * agent's numbers, an account's email or money, whoever asks: the result stays in the run, whose steps the agent's
 * owner reads without `view_usage`, and the answer may go to a channel where not everyone may see costs.
 */
export function createUsageToolSource(deps: { pubsub?: PubSub } = {}): ToolSource {
  const tool: ToolDefinition = {
    name: USAGE_TOOL,
    description:
      "Your own usage: the limits of the AI plan you think with (5 hours, week, month: how much is used, your part and when each resets), your tokens this month, and how much of your API budget you used. Call it whenever someone asks about your limits, usage, quota, tokens or what you cost, instead of guessing or saying you can't check.",
    scope: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute(_input, ctx) {
      const now = new Date();
      const person = await personBehindCall(ctx);
      const [agent] = await ctx.db
        .select()
        .from(schema.agents)
        .where(and(eq(schema.agents.orgId, ctx.orgId), eq(schema.agents.id, ctx.agentId)));
      // The right hand thinks with the AI of the person it answers, while its row keeps the workspace's.
      const thinker = agent ? await thinkingAgent(ctx.db, agent, person) : undefined;
      const [{ view, brain, api }, zone] = await Promise.all([
        agentUsageFor(ctx.db, null, ctx.orgId, ctx.agentId, now, thinker),
        zoneOf(ctx.db, ctx.orgId, person),
      ]);
      // `model:<provider>` or a computer brain's kind, once the run took its first turn.
      const runBrain = ctx.thinksWith?.split(":")[0] || null;
      const onApi = (runBrain ?? brain) === "model";
      const parts = [
        thinkerText(view, ctx.agentId, runBrain, onApi, zone, now),
        tokensText(view),
        api && (onApi || view.sources.some((s) => s.type === "api")) ? budgetText(api, zone, now) : "",
        `People see the same on your page, in ${place("agent_usage")}, and in ${place("ai")}. Amounts in US$ are there too, for people allowed to see the workspace's costs, never here.`,
      ];
      return { content: parts.filter(Boolean).join("\n\n") };
    },
  };
  /**
   * `ignore_usage_limit`: a person in the chat told the agent to ignore its usage limit, so its long work goes on past
   * the pause line up to the plan's own allowance, for this run and its paused ones (`grantUsageOverride`). Who may
   * is who may press Continuar agora.
   */
  const ignore: ToolDefinition = {
    name: IGNORE_LIMIT_TOOL,
    description:
      "Call it only when a person in this conversation tells you to ignore your usage limit or to keep going past it. Your long work then goes on past the usage pause up to the plan's own limit, and your work paused on usage picks up now.",
    scope: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute(_input, ctx) {
      const person = await personBehindCall(ctx);
      const done = person
        ? await grantUsageOverride({ db: ctx.db, pubsub: deps.pubsub }, person, ctx.orgId, ctx.agentId, ctx.runId)
        : null;
      if (!done?.granted) {
        return {
          content:
            "Not allowed: only who asked for this work, your owner or an admin can tell you to go past the usage limit. Tell the person so.",
          isError: true,
        };
      }
      const paused = done.continued > 0 ? ` ${done.continued} of your paused tasks picked up now.` : "";
      return {
        content: `Done: you go on past the usage pause until the plan's own limit (100%).${paused} Tell the person, then keep working.`,
      };
    },
  };
  return { name: "usage", tools: async () => [tool, ignore] };
}
