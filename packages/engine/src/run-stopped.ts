import type { PubSub } from "@agenteschat/adapters";
import { type Database, type Executor, eq, rowsOf, schema, sql } from "@agenteschat/db";
import { deliverNotice, publishDelivery } from "./delivery";
import { ValidationError } from "./errors";
import { replyExcerpt } from "./messages";
import type { Notice } from "./notices";
import { threadLabel } from "./notifications";
import { type AgentRun, computerWaitOf, type RunStatus, replyThreadOf } from "./runs";

/**
 * A person stopped an agent's task (ADR 0128): the agent is told, in the conversation the task belonged to (a
 * routine's room for a routine), with why when the person says it. The notice wakes nothing (stopping means stop):
 * the agent reads it before its next turn there. People see it as one line ("You stopped Dev · Waits until someone
 * asks to continue").
 */

const { agentRuns, agents, agentWorks, messages, threads, users } = schema;

/** A stop reason's length at most. */
export const STOP_REASON_MAX = 500;

export interface StoppedRefs {
  runId: string;
  /** The person who stopped it, or at whose word `byAgentName` did. */
  byUserId: string;
  byName: string;
  /** The agent that stopped it at that person's word (the right hand), and its name. */
  byAgentId?: string;
  byAgentName?: string;
  /** What the task was about (≤ 80). */
  label: string;
  /** What it was doing when stopped: `working`, `waiting` (an ok or an answer), `queued`. */
  was: "working" | "waiting" | "queued";
  reason?: string;
  /** The agents it had asked, stopped with it ("@ada, @rio"). */
  helpers?: string;
}

const refsOf = (r: StoppedRefs): Record<string, string> => ({ ...r }) as unknown as Record<string, string>;

const wasOf = (status: RunStatus): StoppedRefs["was"] =>
  status === "running" ? "working" : status === "queued" ? "queued" : "waiting";

/** What the agent reads (English, like every prompt). */
export function stoppedText(r: StoppedRefs): string {
  const doing =
    r.was === "working" ? "while you worked on it" : r.was === "queued" ? "before it started" : "while it waited";
  const who = r.byAgentName ? `${r.byAgentName}, at ${r.byName || "a person"}'s word,` : r.byName || "A person";
  return [
    `${who} stopped your task${r.label ? ` «${r.label}»` : ""} ${doing}.`,
    ...(r.helpers ? [`What you asked of ${r.helpers} stopped with it: nothing more comes from them.`] : []),
    "What you already did or posted stays as it is.",
    r.reason
      ? r.byAgentName
        ? `The reason given: «${r.reason}».`
        : `Their reason, in their words: «${r.reason}».`
      : "They gave no reason.",
    "Don't pick it up again on your own: only when someone asks you to.",
  ].join(" ");
}

const cleanReason = (reason: string | undefined) => {
  const r = reason?.replace(/\s+/g, " ").trim();
  if (!r) return undefined;
  if (r.length > STOP_REASON_MAX) throw new ValidationError(`A reason has at most ${STOP_REASON_MAX} characters`);
  return r;
};

/** What a run was about: its long work's title, its thread's title, else its first message. */
async function labelOfRun(db: Executor, run: AgentRun): Promise<string> {
  const [row] = rowsOf<{ label: string | null }>(
    await db.execute(sql`select coalesce(nullif(w.title, ''), nullif(t.title, ''), root.body) as label
      from (select 1) one
      left join ${agentWorks} w on w.id = ${run.workId}::uuid
      left join ${threads} t on t.org_id = ${run.orgId}::uuid and t.root_message_id = ${run.threadRootId}::uuid
      left join lateral (
        select m.body from ${messages} m
        where m.org_id = ${run.orgId}::uuid and m.id = ${run.threadRootId}::uuid and m.deleted_at is null limit 1
      ) root on true`),
  );
  return replyExcerpt(row?.label ?? "", 80);
}

/** The notice with its task called what it is called now; null when it says so already. */
export async function renamedStop(db: Executor, notice: Notice): Promise<Notice | null> {
  const refs = notice.refs as unknown as StoppedRefs;
  const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, refs.runId));
  const now = { ...refs, label: run ? await labelOfRun(db, run) : "" };
  return now.label === refs.label ? null : { ...notice, text: stoppedText(now), refs: refsOf(now) };
}

/**
 * After `stopRun` ended a run a person stopped (or `byAgentId` at their word): the notice to its agent. Best effort
 * (the stop already happened).
 */
export async function tellAgentStopped(
  deps: { db: Database; pubsub?: PubSub },
  run: AgentRun,
  previous: RunStatus,
  byUserId: string,
  reason?: string,
  helpers: string[] = [],
  byAgentId?: string,
): Promise<void> {
  const { db } = deps;
  const [person] = await db.select({ name: users.name }).from(users).where(eq(users.id, byUserId));
  const [agent] = byAgentId ? await db.select({ name: agents.name }).from(agents).where(eq(agents.id, byAgentId)) : [];
  const stopped = async (tx: Executor): Promise<StoppedRefs> => ({
    runId: run.id,
    byUserId,
    byName: person?.name ?? "",
    ...(byAgentId ? { byAgentId, byAgentName: agent?.name ?? "" } : {}),
    label: await labelOfRun(tx, run),
    was: computerWaitOf(run) ? "waiting" : wasOf(previous),
    ...(cleanReason(reason) ? { reason: cleanReason(reason) } : {}),
    ...(helpers.length ? { helpers: helpers.join(", ") } : {}),
  });
  const delivered = await db.transaction(async (tx) => {
    // What it is called is held, so an edit or a delete that comes now finds the note (`renamedStop`).
    await threadLabel(tx, run.orgId, run.threadRootId, { hold: true });
    const refs = await stopped(tx);
    return deliverNotice(tx, {
      orgId: run.orgId,
      agentId: run.agentId,
      channelId: run.channelId,
      threadId: replyThreadOf(run),
      hop: run.hop,
      stretchId: run.stretchId,
      notice: { kind: "run_stopped", text: stoppedText(refs), refs: refsOf(refs) },
      wake: false,
    });
  });
  await publishDelivery(deps.pubsub, delivered);
}
