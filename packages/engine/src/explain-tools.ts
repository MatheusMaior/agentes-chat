import { and, desc, eq, gt, isNull, or, schema } from "@agenteschat/db";
import { AGENT_EMAIL_FILTERS, agentEmails, listAgentEmail, readAgentEmailThread } from "./agent-mail/views";
import { agentsByHandle, getAgent } from "./agents";
import { type AiStatusDeps, agentAiState } from "./ai-status";
import { namesOf } from "./approvals";
import { canTalkTo, seesAgentDetails, speakerFor } from "./audience";
import { UUID } from "./authority";
import { readableChannelIds } from "./channels";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { cutText } from "./format";
import { inStandby, machineOnline } from "./machines";
import { getMembership } from "./organizations";
import { personBehindCall } from "./requester";
import { rightHandReader } from "./right-hand";
import { ROUTINE_CODE_TEXT } from "./routine-state";
import { listRoutineRuns, routineSeer } from "./routines";
import { runErrorDetail } from "./runs";
import type { JsonSchema } from "./tools/json-schema";
import type { ToolContext, ToolDefinition } from "./tools/types";
import { untrustedBlock } from "./untrusted";
import { agentBudgetState, budgetPercent, canViewCost, effectiveAgentBudget } from "./usage";
import { aiWayOut } from "./why-no-answer";

export const EXPLAIN_AGENT_TOOL = "explain_agent";
export const EXPLAIN_ROUTINE_TOOL = "explain_routine";

const { agentRuns, channelMembers, channels, machines, routines } = schema;

/** How far back an agent's last failure is looked for, and how many of a routine's firings are told. */
const FAILURE_DAYS = 30;
const FIRINGS = 8;
/** How many routines a name may match before the right hand asks which. */
const MATCHES = 5;
/** From this share of its month's budget, an agent's spend is worth a word. */
const BUDGET_WORD_PERCENT = 80;

/** What a routine paused for, and its one way out. */
const PAUSE_WAY_OUT: Record<string, string> = {
  creator_left: "take it over (offer_open_page routines: Assumir on the routine)",
  creator_no_access: "take it over (offer_open_page routines: Assumir on the routine)",
  audience: "take it over (offer_open_page routines: Assumir on the routine)",
  agent_not_in_channel: "add the agent to that channel (propose_settings_change channel_add)",
  agent_archived: "bring the agent back, or give the routine to another agent (offer_open_page routines)",
  failing: "fix the cause of its last failures below, then resume it (offer_open_page routines)",
  done: "nothing to fix; to have it watch again, resume it (offer_open_page routines)",
};

/** A failed or missed firing's code, in words, with its way out where it has one. */
const FIRING_WAY_OUT: Record<string, string> = {
  budget_exceeded: "the agent's monthly budget ran out. Way out: raise its budget (propose_settings_change)",
  waiting_budget: "it waited for the agent's budget. Way out: raise its budget (propose_settings_change)",
  waiting_budget_late: "the agent's budget renewed too late. Way out: raise its budget (propose_settings_change)",
  no_ai: "the agent had no AI to think with. Way out: offer_connect_ai",
  ai_late: "the agent still had no AI to think with. Way out: offer_connect_ai",
  not_logged_in: "the agent's AI account was signed out. Way out: sign it in again (offer_connect_ai)",
  person_limit: "its creator's monthly limit was reached",
  computer_failed: "the agent's computer had a problem. Way out: offer_open_page computers",
  computer_timeout: "the agent's computer took too long to answer. Way out: offer_open_page computers",
  cli_failed:
    "the AI program on the agent's computer stopped with an error. Way out: run it again (offer_open_page routines); if it keeps failing, offer_open_page computers",
  waiting_computer: "it waited for the agent's computer. Way out: offer_open_page computers",
  waiting_ai:
    "the agent's AI couldn't run on its computer (signed out, turned off or out of date there). Way out: offer_open_page computers",
  stale: "the agent's computer came back too late. Way out: offer_open_page computers",
  waiting_plan: "it waited for the AI plan's limit to reset",
  waiting_plan_late: "the AI plan's limit reset too late",
  no_report: "it ended without a report. Way out: make its instructions say what to report (offer_open_page routines)",
  handoff_blocked: "its report could not be delivered where it reports",
};

/** When an agent asks a person before acting (`agents.approvals_level`). */
const APPROVALS: Record<string, string> = {
  always: "asks before every action",
  risky: "asks before risky actions",
  never: "never asks",
};

const firingWords = (code: string | null) =>
  code ? (FIRING_WAY_OUT[code] ?? ROUTINE_CODE_TEXT[code] ?? `code ${code}`) : "";

/**
 * The right hand's answers to "what's wrong with @leo?" and "why didn't my report come?": facts about one agent or one
 * routine the person behind the call may see, each with its one way out (a card the right hand posts). Never their
 * instructions nor any message's words. Companions of `why_no_answer`, which explains one message.
 */
export function explainTools(deps: { ai?: Pick<AiStatusDeps, "gateway" | "machines"> }): ToolDefinition[] {
  const explainAgent: ToolDefinition = {
    name: EXPLAIN_AGENT_TOOL,
    description:
      "Find out what stands in an agent's way: its AI account and its last failure, its month's budget, whether its computer is reachable, the channels it is in (the ones the person reads) and whether it answers there on its own, who may talk to it, when it asks before acting, and its paused routines with why, each with its way out. Give `agent`: its @handle. Only an agent whose setup the person who asked may see.",
    scope: "setup:write",
    inputSchema: {
      type: "object",
      properties: { agent: { type: "string", minLength: 1, maxLength: 64, description: "Its @handle." } },
      required: ["agent"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: "Check an agent's setup", detail: String(input.agent ?? "") }),
    async execute(input, ctx) {
      const person = await personBehindCall(ctx);
      if (!person) return { content: "Only a person's request checks an agent's setup.", isError: true };
      const { db, orgId } = ctx;
      const named = (await agentsByHandle(db, orgId, [input.agent])).rows[0];
      const agent = named ? await getAgent(db, orgId, named.id) : null;
      const membership = await getMembership(db, person, orgId);
      if (!agent || !seesAgentDetails(agent, person, membership))
        return { content: `No agent ${String(input.agent)} whose setup the person who asked may see.`, isError: true };
      const since = new Date(Date.now() - FAILURE_DAYS * 86_400_000);
      const [ai, failed, budget, spent, money, computer, seats, led, talks, owner, paused, sees] = await Promise.all([
        deps.ai ? agentAiState({ db, ...deps.ai }, agent, undefined, person) : null,
        db
          .select({ error: agentRuns.error, at: agentRuns.createdAt })
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.orgId, orgId),
              eq(agentRuns.agentId, agent.id),
              gt(agentRuns.createdAt, since),
              eq(agentRuns.status, "failed"),
            ),
          )
          .orderBy(desc(agentRuns.createdAt))
          .limit(1),
        effectiveAgentBudget(db, agent),
        agentBudgetState(db, orgId, agent.id),
        canViewCost(db, person, orgId),
        agent.machineId
          ? db
              .select({
                name: machines.name,
                kind: machines.kind,
                online: machines.online,
                lastSeenAt: machines.lastSeenAt,
                deletedAt: machines.deletedAt,
                standbyAt: machines.standbyAt,
              })
              .from(machines)
              .where(and(eq(machines.orgId, orgId), eq(machines.id, agent.machineId)))
          : [],
        db
          .select({ id: channels.id, name: channels.name, autoReply: channelMembers.autoReply })
          .from(channelMembers)
          .innerJoin(channels, eq(channels.id, channelMembers.channelId))
          .where(
            and(
              eq(channelMembers.orgId, orgId),
              eq(channelMembers.agentId, agent.id),
              eq(channels.kind, "channel"),
              isNull(channels.archivedAt),
            ),
          ),
        db
          .select({ id: channels.id })
          .from(channels)
          .where(and(eq(channels.orgId, orgId), eq(channels.leadAgentId, agent.id), isNull(channels.archivedAt))),
        speakerFor(db, orgId, person),
        agent.ownerUserId ? namesOf(db, [agent.ownerUserId]) : [],
        db
          .select({
            id: routines.id,
            name: routines.name,
            agentId: routines.agentId,
            createdByUserId: routines.createdByUserId,
            pausedReason: routines.pausedReason,
            active: routines.active,
            failuresInRow: routines.failuresInRow,
          })
          .from(routines)
          .where(
            and(
              eq(routines.orgId, orgId),
              eq(routines.agentId, agent.id),
              isNull(routines.deletedAt),
              or(eq(routines.active, false), gt(routines.failuresInRow, 0)),
            ),
          ),
        routineSeer(db, orgId, person),
      ]);

      const lines = [`${agent.name} (@${agent.handle})${owner[0] ? `, responsible person ${owner[0]}` : ""}.`];
      if (agent.operatorHoldAt)
        lines.push("Held by the server's operators: it does no work until they release it. Nobody here can lift it.");
      if (ai)
        lines.push(
          ai.state === "ready"
            ? "AI: ready."
            : `AI: ${ai.state}${ai.reason ? ` (${ai.reason})` : ""}. Way out: ${aiWayOut(ai)}.`,
        );
      const lastFailure = failed[0];
      if (lastFailure)
        lines.push(
          `Last failure: ${lastFailure.at.toISOString()}, ${runErrorDetail(lastFailure.error)?.errorCode ?? "run.failed"}.`,
        );
      else lines.push(`No failure in the last ${FAILURE_DAYS} days.`);

      const percent = budgetPercent(spent.spentNanoUsd, budget);
      const usd = (nano: number) => `US$ ${(nano / 1e9).toFixed(2)}`;
      const spend = money ? `${usd(spent.spentNanoUsd)} of ${usd(budget)}` : `${percent}%`;
      lines.push(
        percent >= 100
          ? `Budget: spent this month (${spend}), so it does no paid work until the month ends. Way out: raise its budget (propose_settings_change).`
          : `Budget: ${spend} used this month${percent >= BUDGET_WORD_PERCENT ? ", close to its end. Way out: raise its budget (propose_settings_change)" : ""}.`,
      );

      const machine = computer[0];
      if (agent.machineId && !machine)
        lines.push("Computer: the one it worked on is gone. Way out: offer_open_page agent.");
      else if (machine?.deletedAt)
        lines.push(`Computer: ${machine.name} was removed. Way out: give it another computer (offer_open_page agent).`);
      else if (machine)
        lines.push(
          machineOnline(machine) || inStandby(machine)
            ? `Computer: ${machine.name}, reachable.`
            : `Computer: ${machine.name}, not reachable${machine.lastSeenAt ? ` since ${machine.lastSeenAt.toISOString()}` : ""}. Way out: open agentes.chat on that computer, or give the agent another one (offer_open_page computers).`,
        );

      const readable = await readableChannelIds(
        db,
        orgId,
        person,
        seats.map((s) => s.id),
      );
      const leads = new Set(led.map((c) => c.id));
      const shown = seats.filter((s) => readable.has(s.id)).sort((a, b) => a.name.localeCompare(b.name));
      lines.push(
        shown.length === 0
          ? "Channels: none the person who asked reads."
          : `Channels: ${shown
              .map(
                (s) =>
                  `#${s.name} (${s.autoReply ? "answers on its own" : 'only when mentioned. Way out: turn on "On its own" here (propose_settings_change reply_mode)'}${leads.has(s.id) ? ", responsible for the channel" : ""})`,
              )
              .join(", ")}.`,
      );

      const audience = { everyone: "everyone", people: "only some people and roles", owner: "only its owner" }[
        agent.audienceMode
      ];
      lines.push(
        canTalkTo(agent, person, talks)
          ? `Who may talk to it: ${audience}, the person who asked included.`
          : `Who may talk to it: ${audience}, not the person who asked. Way out: ask ${owner[0] ?? "its responsible person"} to add them (propose_settings_change audience).`,
      );
      lines.push(
        `Approvals: ${APPROVALS[agent.approvalsLevel] ?? agent.approvalsLevel}${agent.approvalsLevelOwn ? " (its own choice)" : " (the workspace's)"}. Way out to change it: workspace_action set_agent_approvals_level.`,
      );

      const theirs = paused.filter(sees);
      for (const r of theirs) {
        if (r.active)
          lines.push(
            `Routine "${r.name}": active, ${r.failuresInRow} failures in a row. Way out: explain_routine for why.`,
          );
        else
          lines.push(
            `Routine "${r.name}": paused, ${r.pausedReason ? `${ROUTINE_CODE_TEXT[r.pausedReason] ?? r.pausedReason}. Way out: ${PAUSE_WAY_OUT[r.pausedReason] ?? "explain_routine"}` : "by a person. Way out: resume it (offer_open_page routines)"}.`,
          );
      }
      return { content: lines.join("\n") };
    },
  };

  const explainRoutine: ToolDefinition = {
    name: EXPLAIN_ROUTINE_TOOL,
    description:
      "Find out why a routine didn't run, didn't report, failed or paused: its state, why it paused, and its last firings with how each ended, each with its way out. Give `routine`: its name (or part of it) or id. Only a routine the person who asked may see.",
    scope: "setup:write",
    inputSchema: {
      type: "object",
      properties: {
        routine: { type: "string", minLength: 1, maxLength: 200, description: "Its name, part of it, or its id." },
      },
      required: ["routine"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: "Check a routine", detail: String(input.routine ?? "") }),
    async execute(input, ctx) {
      const person = await personBehindCall(ctx);
      if (!person) return { content: "Only a person's request checks a routine.", isError: true };
      const { db, orgId } = ctx;
      const asked = String(input.routine ?? "").trim();
      const [rows, sees] = await Promise.all([
        db
          .select()
          .from(routines)
          .where(and(eq(routines.orgId, orgId), isNull(routines.deletedAt))),
        routineSeer(db, orgId, person),
      ]);
      const seen = rows.filter(sees);
      const lower = asked.toLowerCase();
      const exact = seen.filter((r) => r.id === asked || r.name.toLowerCase() === lower);
      const found = exact.length > 0 ? exact : seen.filter((r) => r.name.toLowerCase().includes(lower));
      if (found.length === 0) return { content: `No routine "${asked}" the person who asked may see.`, isError: true };
      if (found.length > 1)
        return {
          content: `${found.length} routines match: ${found
            .slice(0, MATCHES)
            .map((r) => `"${r.name}"`)
            .join(", ")}. Ask which one, then call again with its name.`,
        };
      const r = found[0] as (typeof found)[number];
      const [agents, firings, creator, place] = await Promise.all([
        db
          .select({ name: schema.agents.name, handle: schema.agents.handle })
          .from(schema.agents)
          .where(eq(schema.agents.id, r.agentId)),
        listRoutineRuns(db, person, orgId, r.id),
        r.createdByUserId ? namesOf(db, [r.createdByUserId]) : [],
        typeof r.target.channelId === "string"
          ? db
              .select({ id: channels.id, name: channels.name, kind: channels.kind })
              .from(channels)
              .where(and(eq(channels.orgId, orgId), eq(channels.id, r.target.channelId)))
          : [],
      ]);
      const agent = agents[0];
      const channel = place[0]?.kind === "channel" ? place[0] : null;
      const reads = channel ? (await readableChannelIds(db, orgId, person, [channel.id])).has(channel.id) : false;
      const where = channel
        ? reads
          ? `#${channel.name}`
          : "a channel the person who asked doesn't read"
        : r.target.type === "dm"
          ? "a DM"
          : "its conversation";
      const lines = [
        `Routine "${r.name}" of ${agent ? `${agent.name} (@${agent.handle})` : "an agent that is gone"}, ${r.triggerType === "event" ? `on ${r.event ?? "an event"}` : (r.phrase ?? r.cron ?? "on a schedule")}, reports to ${where}, created by ${creator[0] ?? "someone who left"}.`,
      ];
      if (r.active)
        lines.push(
          `Active${r.nextRunAt ? `, next run ${r.nextRunAt.toISOString()}` : ""}${r.failuresInRow > 0 ? `, ${r.failuresInRow} failures in a row (it pauses itself after a few)` : ""}.`,
        );
      else
        lines.push(
          r.pausedReason
            ? `Paused: ${ROUTINE_CODE_TEXT[r.pausedReason] ?? r.pausedReason}. Way out: ${PAUSE_WAY_OUT[r.pausedReason] ?? "offer_open_page routines"}.`
            : "Paused by a person. Way out: resume it (offer_open_page routines).",
        );
      if (firings.length === 0) lines.push("It has never fired.");
      else lines.push("Last firings, newest first:");
      for (const f of firings.slice(0, FIRINGS)) {
        const why = firingWords(f.code);
        const said = f.codeParams?.detail ? ` It said: "${cutText(f.codeParams.detail, 160)}"` : "";
        lines.push(`- ${f.at}: ${f.status}${why ? `, ${why}` : ""}.${said}`);
      }
      return { content: lines.join("\n") };
    },
  };

  return [explainAgent, explainRoutine];
}

/** One conversation's emails handed to the model, the newest whole first. */
const EMAIL_CHARS = 20_000;

/**
 * `explain_agent` where agents have their own email (ADR 0333): it says the agent's address, and reads its email for
 * the person behind the call, only where they alone read the answer (`rightHandReader`) and only what its page would
 * show them (`listAgentEmail`).
 */
export function explainsEmail(tool: ToolDefinition): ToolDefinition {
  return {
    ...tool,
    description: `${tool.description} With \`email\`, it reads the agent's own email instead, for who edits the agent, in their own chat with you.`,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...(tool.inputSchema.properties as JsonSchema),
        email: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          description: "`all`, `waiting` or `held` lists its email conversations; a conversation's id reads it.",
        },
      },
    },
    async execute(input, ctx) {
      const asked = String(input.email ?? "").trim();
      const named = (await agentsByHandle(ctx.db, ctx.orgId, [input.agent])).rows[0];
      if (!asked) {
        const said = await tool.execute(input, ctx);
        const own = named && !said.isError ? (await agentEmails(ctx.db, ctx.orgId, named.id)).get(named.id) : null;
        return own
          ? { ...said, content: `${said.content}\nIts own email address: ${own.address} (${own.state}).` }
          : said;
      }
      const reader = await rightHandReader(ctx);
      if (!reader)
        return { content: "An agent's email is read only for a person in their own chat with you.", isError: true };
      if (!named) return { content: `No agent ${String(input.agent)} here.`, isError: true };
      try {
        return { content: await emailText(ctx, reader, named.id, asked), outside: true };
      } catch (error) {
        if (error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof ValidationError)
          return { content: error.message, isError: true };
        throw error;
      }
    },
  };
}

async function emailText(ctx: ToolContext, reader: string, agentId: string, asked: string): Promise<string> {
  const who = (name: string | null, address: string) => (name ? `${name} <${address}>` : address);
  const filter = AGENT_EMAIL_FILTERS.find((f) => f === asked);
  if (filter) {
    const { threads, counts } = await listAgentEmail(ctx.db, reader, ctx.orgId, agentId, { filter });
    const lines = threads.map(
      (t) =>
        `- id ${t.id}, ${t.at}${t.state ? `, ${t.state}${t.reason ? ` (${t.reason})` : ""}` : ""}: ${who(t.name, t.address)}: ${t.subject}: ${t.lastIsOurs ? "(the agent) " : ""}${t.snippet}`,
    );
    return `Email conversations, the newest first (${counts.waiting} wait for an approval, ${counts.held} held unread):\n${
      lines.length ? untrustedBlock("email", lines.join("\n"), EMAIL_CHARS) : "None."
    }`;
  }
  if (!UUID.test(asked)) throw new ValidationError("`email` is all, waiting, held or a conversation's id.");
  const { items } = await readAgentEmailThread(ctx.db, reader, ctx.orgId, agentId, asked);
  const emails = items
    .reverse()
    .map(
      (i) =>
        `${i.at}, ${i.direction === "in" ? "received" : "from the agent"}, ${i.state}${i.reason ? ` (${i.reason})` : ""}\nFrom: ${who(i.fromName, i.fromAddress)}\nTo: ${i.to.join(", ")}\n\n${i.text ?? "(held: not shown)"}`,
    );
  return `The conversation, the newest email first:\n${untrustedBlock("email", emails.join("\n\n---\n\n"), EMAIL_CHARS)}`;
}
