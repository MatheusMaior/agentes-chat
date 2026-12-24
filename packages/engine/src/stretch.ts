import { type Executor, eq, rowsOf, schema, sql } from "@agenteschat/db";
import { corvusPriorityWebhookRoutines } from "./corvus";
import type { Message } from "./messages";
import { recordOperatorEvent } from "./operator-events";
import type { AgentRun } from "./runs";

const { agentRuns, messages } = schema;

/**
 * A stretch (ADR 0089): the work agents do on their own since a person last acted on it. A person's message opens
 * one (it is its own), and so does work nobody asked for (a routine's report). A run that reads a person's
 * message, answer, approval or secret gets a fresh one. Messages and runs carry their stretch next to their hop. No
 * count of runs, self-wakes or spend in a stretch holds agents: a stretch only orders a crowded computer's line (work
 * a person asked for lately goes first, ADR 0032 "Calm wakes").
 */

/**
 * How long work a person asked for (a stretch they opened) goes before agents' own in a computer's line
 * (`transcript.roomAsked`, ADR 0032 "Calm wakes").
 */
export const PERSON_ASKED_MS = 4 * 3600_000;

/** Nobody asked for the stretch's work: an agent wrote its first message, or it is a routine's brief. */
const unattendedSql = (orgId: string, stretchId: string) => {
  const priority = corvusPriorityWebhookRoutines();
  const excluded =
    priority.length > 0
      ? sql`and coalesce(m.meta->'routineBrief'->>'name', '') not in (${sql.join(
          priority.map((name) => sql`${name}`),
          sql`, `,
        )})`
      : sql``;
  return sql`exists (select 1 from ${messages} m
    where m.org_id = ${orgId}::uuid and m.id = ${stretchId}::uuid and (m.author_type = 'agent' or (m.meta ? 'routineBrief' ${excluded})))`;
};

/**
 * Whether a stretch is work a person asked for (their message or decision opened it) within
 * `PERSON_ASKED_MS`. Stretch ids are UUIDv7: their first 48 bits are when it opened.
 */
export async function personAskedLately(db: Executor, orgId: string, stretchId: string): Promise<boolean> {
  const [row] = rowsOf<{ asked: boolean | string }>(
    await db.execute(sql`select (not ${unattendedSql(orgId, stretchId)}
      and ('x' || left(replace(${stretchId}::text, '-', ''), 12))::bit(48)::bigint > ${Date.now() - PERSON_ASKED_MS}) as asked`),
  );
  return row?.asked === true || row?.asked === "t";
}

/**
 * How many links up a chain of questions and hand-offs between agents the walk to where people read goes
 * (`consultationOrigin`).
 */
export const MAX_HANDOFF_LINKS = 10;

/** A message's stretch: the one it carries, else (a root: a person's message, a routine's report) its own id. */
export const stretchOf = (m: Pick<Message, "id" | "stretchId">) => m.stretchId ?? m.id;

/** A run's stretch: the one it carries, else (an older row) its trigger. */
export const runStretchOf = (r: Pick<AgentRun, "stretchId" | "triggerMessageId">) => r.stretchId ?? r.triggerMessageId;

/**
 * A person acted on this run's work (it read their message, they decided what it waited on):
 * hop 1 and a fresh stretch, in the row and on `run`, so the hop backstop counts from here.
 */
export async function rerootRun(
  db: Executor,
  run: { id: string; hop?: number; stretchId?: string | null },
  stretchId: string,
) {
  await db.update(agentRuns).set({ hop: 1, stretchId }).where(eq(agentRuns.id, run.id));
  run.hop = 1;
  run.stretchId = stretchId;
}

/**
 * The depth backstop (`AGENT_MAX_HOPS`) holds a message: agents handing work to each other this many links deep with
 * no person in between. Nothing is posted; the operator hears of it.
 */
export async function hopLimitReached(
  db: Executor,
  message: Pick<Message, "id" | "orgId" | "hop">,
  maxHops: number,
): Promise<boolean> {
  if (message.hop < maxHops) return false;
  await recordOperatorEvent(db, {
    type: "run.hop_limit",
    orgId: message.orgId,
    data: { messageId: message.id, hop: message.hop },
  });
  return true;
}
