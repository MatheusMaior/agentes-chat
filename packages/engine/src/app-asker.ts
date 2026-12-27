import { and, type Executor, eq, gte, inArray, isNull, or, schema, sql } from "@agenteschat/db";
import { asksPerson } from "./app-answers";
import { appBehindRun, returnsTo, runChain } from "./authority";
import { PLACE_KEPT_MS, postedAtOf } from "./message-place";
import type { NewMessage } from "./messages";
import { isAgentAnswerNotice } from "./notices";

const { agentQuestions, agentRuns, agentRunSteps, messages } = schema;

/** The run whose words a message is, or that a line the server wrote for it (an answer, a task's end) goes back to. */
function runOf(input: NewMessage, meta: Record<string, unknown>): string | null {
  if (input.author.type !== "agent") return null;
  const own = input.author.runId ?? input.author.forRunId;
  if (own) return own;
  const notice = (meta.notice as { kind?: unknown } | undefined)?.kind;
  return isAgentAnswerNotice(meta) || notice === "talker_reply" || meta.machineTask ? returnsTo(meta) : null;
}

/**
 * The person whose connected AI app the message `input` answers, for its `answersAppOf`: its run's chain roots in a
 * message that app sent. Null for what is theirs to hear anyway: something they have to do, a DM the agent sends for
 * someone, a routine's result, and anything once they took part themselves (`tookPart`), since it answers them too.
 */
export async function askedByAppOf(db: Executor, input: NewMessage): Promise<string | null> {
  const meta = input.meta ?? {};
  const runId = runOf(input, meta);
  if (!runId || asksPerson(meta) || meta.agentDm || meta.viaRoutine || meta.routine) return null;
  const app = await appBehindRun(db, input.orgId, runId);
  if (!app || (await tookPart(db, input, runId, app))) return null;
  return app.personId;
}

/**
 * Whether the person whose app asked also wrote themselves (typed, or from an outside chat) into what the app started,
 * so the answer is theirs too: into a run of the request (the app's own, or one it was passed on to), in the thread the
 * answer goes to since the app asked, or as the answer to a run's question, which leaves no message. Also what waited on
 * the same run as the app's message: a run that ends unread hands both on to one that answers them together, triggered
 * by the last (`releaseInbox`). Anything else they type meanwhile, loose in the same channel or DM, starts work of its
 * own, whose answers reach them by themselves: it says nothing about the app's.
 */
async function tookPart(
  db: Executor,
  input: NewMessage,
  runId: string,
  app: { personId: string; messageId: string; channelId: string },
): Promise<boolean> {
  const asked = new Date(postedAtOf(app.messageId));
  const chain = (await runChain(db, input.orgId, runId))?.runIds ?? [runId];
  const found = await db
    .select({
      id: agentRuns.id,
      createdAt: agentRuns.createdAt,
      channelId: agentRuns.channelId,
      triggerId: agentRuns.triggerMessageId,
      // Where it was asked too: a run sent on elsewhere (`moveRun`) keeps what reached it there.
      askedIn: messages.channelId,
    })
    .from(agentRuns)
    .leftJoin(messages, and(eq(messages.orgId, agentRuns.orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .where(
      and(
        eq(agentRuns.orgId, input.orgId),
        or(
          inArray(agentRuns.id, chain),
          eq(agentRuns.triggerMessageId, app.messageId),
          sql`${agentRuns.id} = any(array(select jsonb_array_elements_text(a.meta->'steeredRunIds')::uuid
            from ${messages} a where a.org_id = ${input.orgId}::uuid and a.id = ${app.messageId}::uuid))`,
        ),
      ),
    );
  // Up to the run the app's message woke: past it is the work an ask was passed on to, which others asked for.
  const first = chain.findIndex((id) => found.find((r) => r.id === id)?.triggerId === app.messageId);
  const before = new Set(first < 0 ? [] : chain.slice(first + 1));
  const runs = found.filter((r) => !before.has(r.id));
  const runIds = [...new Set([runId, ...runs.map((r) => r.id)])];
  const [answered] = await db
    .select({ id: agentQuestions.id })
    .from(agentQuestions)
    .where(
      and(
        eq(agentQuestions.orgId, input.orgId),
        inArray(agentQuestions.runId, runIds),
        eq(agentQuestions.status, "answered"),
        eq(agentQuestions.answeredByUserId, app.personId),
        gte(agentQuestions.answeredAt, asked),
      ),
    )
    .limit(1);
  if (answered) return true;
  // One that joined a run after it was posted (the router's pick, a mention) is only in what the run read.
  const steps = await db
    .select({ ids: sql<unknown>`${agentRunSteps.data}->'steeredMessageIds'` })
    .from(agentRunSteps)
    .where(
      and(
        inArray(agentRunSteps.runId, runIds),
        eq(agentRunSteps.kind, "context"),
        sql`jsonb_typeof(${agentRunSteps.data}->'steeredMessageIds') = 'array'`,
      ),
    );
  const read = [...new Set(steps.flatMap((s) => s.ids as string[]))];
  // How far back what reached a run can be: the table is split by month.
  const since = Math.min(asked.getTime(), ...runs.map((r) => r.createdAt.getTime()), ...read.map(postedAtOf));
  const [wrote] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, input.orgId),
        inArray(messages.channelId, [
          ...new Set([input.channelId, app.channelId, ...runs.flatMap((r) => [r.channelId, r.askedIn ?? r.channelId])]),
        ]),
        eq(messages.authorUserId, app.personId),
        gte(messages.createdAt, new Date(since - PLACE_KEPT_MS)),
        sql`${messages.origin} in ('app', 'surface')`,
        // A routine's call is stored under its creator's name.
        sql`${messages.meta}->'routine' is null`,
        isNull(messages.deletedAt),
        or(
          sql`${messages.meta}->'steeredRunIds' ?| ${`{${runIds.join(",")}}`}::text[]`,
          read.length ? inArray(messages.id, read) : undefined,
          input.threadId
            ? and(
                eq(messages.channelId, input.channelId),
                eq(messages.threadId, input.threadId),
                gte(messages.createdAt, asked),
              )
            : undefined,
        ),
      ),
    )
    .limit(1);
  return wrote !== undefined;
}
