import type { PubSub } from "@agenteschat/adapters";
import { and, type Executor, eq, gte, inArray, isNull, schema, sql } from "@agenteschat/db";
import { announceCodeSession } from "./code-session-events";
import type { CodeSessionRow } from "./code-sessions";
import { pausedByAdminSql } from "./runs";

/**
 * One writer per code session (ADR 0215 §15): the worktree's files change one turn or task at a time. A run in the
 * session claims the write as it starts (`claimCodeSessionWrite`), under the same lock as the computer's line of
 * tasks; a turn that doesn't hold it only reads there: a computer brain thinks in plan mode
 * (`codeSessionTurnPermissions`), an API brain's tools refuse what changes files (`READ_ONLY`, the sandbox's session
 * gate), and its turn reads why (`codeSessionTurnBlock`). Claude Code and Codex tasks wait for the worktree in the
 * computer's line (`claimQueuedTask`) and start when the writer's run ends (`codeSessionQueueToKick`). Nothing
 * releases the write: a writer whose run ended, or moved out of the session, is free. Imports only types from
 * code-sessions.ts and nothing from machine-tasks.ts, which imports this module.
 */

const { agentRuns, agents, codeSessions, machineTasks, messages } = schema;

/** A run in these holds its session's write while it is still in the session (its channel). */
export const WRITE_HOLDING_STATUSES = ["queued", "running", "waiting_approval", "waiting_input"] as const;

/** A task's live states: machine-tasks.ts's `LIVE_TASK_STATUSES`, kept here since that module imports this one. */
const LIVE_TASK_STATUSES = ["queued", "running", "interrupted"] as const;

const quoted = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ");
const liveTaskAs = (alias: string) =>
  sql.raw(`${alias}.ended_at is null and ${alias}.status in (${quoted(LIVE_TASK_STATUSES)})`);

/** Who has a session's worktree for changes now (ADR 0215 §15): a turn in one of its conversations, or a task. */
export type CodeSessionWriter =
  | {
      kind: "conversation";
      /** Its conversation: 1 for the session's main one (ADR 0215 §16). */
      n: number;
      /** The conversation's root message. */
      threadId: string;
      /** The turn waits on a person: their approval, or what it asked them. */
      waits: "approval" | "input" | null;
      runId: string;
    }
  | {
      kind: "task";
      n: number;
      threadId: string;
      taskId: string;
      title: string;
      /** Still waiting in the computer's line. */
      queued: boolean;
    };

type SessionOf = Pick<CodeSessionRow, "orgId" | "channelId" | "rootMessageId" | "createdAt">;

/**
 * Claims the session's write for `runId` (ADR 0215 §15) and says whether the run writes, and whether it just took it
 * from no one or someone else. It writes when it already did, or when no other run in the session holds it and no
 * Claude Code or Codex task of the session is live (waiting in line counts: it goes first). One claim at a time per
 * computer: the lock `claimQueuedTask` takes, so a task never starts while a turn takes the worktree. Never touches
 * `updated_at`. `pubsub`: the session's people are told when it changed hands in a session with more than one
 * conversation, where the session's page shows who writes.
 */
export async function claimCodeSessionWrite(
  db: Executor,
  row: Pick<CodeSessionRow, "id" | "orgId" | "channelId" | "machineId" | "conversations">,
  runId: string,
  pubsub?: PubSub,
): Promise<{ writes: boolean; took: boolean }> {
  const machineId = row.machineId;
  if (!machineId) return { writes: false, took: false };
  const claim = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`machine-queue:${machineId}`}))`);
    const [before] = await tx
      .select({ writerRunId: codeSessions.writerRunId })
      .from(codeSessions)
      .where(and(eq(codeSessions.orgId, row.orgId), eq(codeSessions.id, row.id)));
    const [claimed] = await tx
      .update(codeSessions)
      .set({ writerRunId: runId })
      .where(
        and(
          eq(codeSessions.orgId, row.orgId),
          eq(codeSessions.id, row.id),
          isNull(codeSessions.archivedAt),
          eq(codeSessions.worktreeState, "ready"),
          sql`(${codeSessions.writerRunId} = ${runId}::uuid or (
            not exists (select 1 from ${agentRuns} r
              where r.org_id = ${row.orgId}::uuid and r.id = ${codeSessions.writerRunId}
                and r.channel_id = ${row.channelId}::uuid and r.status in (${sql.raw(quoted(WRITE_HOLDING_STATUSES))}))
            and not exists (select 1 from ${machineTasks} t
              where t.org_id = ${row.orgId}::uuid and t.channel_id = ${row.channelId}::uuid and t.mission_id is null
                and t.mode = 'write' and ${liveTaskAs("t")})))`,
        ),
      )
      .returning({ id: codeSessions.id });
    const writes = Boolean(claimed);
    return { writes, took: writes && before?.writerRunId !== runId };
  });
  if (claim.took && row.conversations > 1) await announceCodeSession({ db, pubsub }, row).catch(() => undefined);
  return claim;
}

/**
 * How a computer brain's turn in a code session thinks (ADR 0215 §15): `plan` (it only reads) unless its run holds
 * the session's write; null outside a session.
 */
export async function codeSessionTurnPermissions(
  db: Executor,
  turn: { orgId: string; channelId: string; runId: string },
): Promise<"plan" | null> {
  const [row] = await db
    .select({ writerRunId: codeSessions.writerRunId })
    .from(codeSessions)
    .where(and(eq(codeSessions.orgId, turn.orgId), eq(codeSessions.channelId, turn.channelId)))
    .limit(1);
  if (!row) return null;
  return row.writerRunId === turn.runId ? null : "plan";
}

/**
 * Which of the session's conversations `threadId` is (ADR 0215 §16): 1 for its main one, else the number its root
 * carries. Its root is read from the session's start on (messages are partitioned by time, ADR 0009).
 */
export async function conversationOf(db: Executor, row: SessionOf, threadId: string): Promise<number> {
  if (threadId === row.rootMessageId) return 1;
  const [root] = await db
    .select({ n: sql<string | null>`${messages.meta}->'codeSession'->>'conversation'` })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, row.orgId),
        eq(messages.channelId, row.channelId),
        eq(messages.id, threadId),
        gte(messages.createdAt, row.createdAt),
      ),
    )
    .limit(1);
  const n = Number(root?.n);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/**
 * Who has the session's worktree for changes now (ADR 0215 §15): the run that claimed it, while it still holds it in
 * the session, else the session's live Claude Code or Codex task (one that holds it before those waiting in line,
 * then the oldest). Null: nobody.
 */
export async function codeSessionWriter(
  db: Executor,
  row: SessionOf & Pick<CodeSessionRow, "writerRunId">,
): Promise<CodeSessionWriter | null> {
  if (row.writerRunId) {
    const [run] = await db
      .select({
        id: agentRuns.id,
        threadRootId: agentRuns.threadRootId,
        status: agentRuns.status,
        paused: pausedByAdminSql,
      })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, row.orgId),
          eq(agentRuns.id, row.writerRunId),
          eq(agentRuns.channelId, row.channelId),
          inArray(agentRuns.status, [...WRITE_HOLDING_STATUSES]),
        ),
      )
      .limit(1);
    if (run) {
      return {
        kind: "conversation",
        n: await conversationOf(db, row, run.threadRootId),
        threadId: run.threadRootId,
        waits:
          run.status === "waiting_approval"
            ? "approval"
            : run.status === "waiting_input" && !run.paused
              ? "input"
              : null,
        runId: run.id,
      };
    }
  }
  const [task] = await db
    .select({
      id: machineTasks.id,
      title: machineTasks.title,
      threadRootId: machineTasks.threadRootId,
      status: machineTasks.status,
      startRequest: machineTasks.startRequest,
    })
    .from(machineTasks)
    .where(
      and(
        eq(machineTasks.orgId, row.orgId),
        eq(machineTasks.channelId, row.channelId),
        isNull(machineTasks.missionId),
        eq(machineTasks.mode, "write"),
        isNull(machineTasks.endedAt),
        inArray(machineTasks.status, [...LIVE_TASK_STATUSES]),
      ),
    )
    .orderBy(
      sql`(${machineTasks.startRequest} is null or ${machineTasks.startRequest}->>'claimedAt' is not null) desc`,
      machineTasks.createdAt,
      machineTasks.id,
    )
    .limit(1);
  if (!task) return null;
  const threadId = task.threadRootId ?? row.rootMessageId;
  return {
    kind: "task",
    n: await conversationOf(db, row, threadId),
    threadId,
    taskId: task.id,
    title: task.title,
    queued: task.status === "queued" && Boolean(task.startRequest) && !task.startRequest?.claimedAt,
  };
}

/**
 * The writer as a turn that only reads is told (ADR 0215 §15), from where it stands (`here`: its run and its
 * conversation): "your turn in this conversation", "your task …". Null (it ended meanwhile): another turn.
 */
export function whoWrites(writer: CodeSessionWriter | null, here: { runId?: string; threadRootId: string }): string {
  if (!writer) return "another turn in this session";
  if (writer.kind === "task") {
    return writer.queued ? `your task "${writer.title}", waiting to start,` : `your task "${writer.title}"`;
  }
  const turn =
    writer.threadId === here.threadRootId
      ? "your turn in this conversation"
      : writer.n === 1
        ? "your turn in this session's main conversation"
        : `your turn in this session's conversation ${writer.n}`;
  if (writer.waits === "approval") return `${turn}, which waits for a person's approval,`;
  if (writer.waits === "input") return `${turn}, which is waiting to go on,`;
  return turn;
}

/** What a turn that only reads is told when a tool would change the session's worktree (ADR 0215 §15). */
export const READ_ONLY = {
  /** write_file, import_file and run_skill_script. */
  file: (who: string) =>
    `Not done: this turn only reads, because ${who} has this session's worktree for changes now. Say what you would change; it waits until that is done.`,
  /** run_code that doesn't only read. */
  command: (who: string) =>
    `Not run: this turn only reads, because ${who} has this session's worktree for changes now. Only shell commands that only read run now (git status, git diff, ls, cat, grep). Say what you would run; it waits until that is done.`,
  /** A shell start_task that doesn't only read. */
  shell: (who: string) =>
    `Not started: this turn only reads, because ${who} has this session's worktree for changes now. A command that only reads runs with run_code; start this one once that is done.`,
  /** A Claude Code or Codex start_task that names a `computer`. */
  elsewhere: (who: string) =>
    `Not started: this turn only reads, because ${who} has this session's worktree for changes now. Leave \`computer\` out to queue it for this session's worktree, or start it once that is done.`,
  /** A Claude Code or Codex start_task by the turn that has the worktree: queued behind the turn itself. */
  queuedHolder: () =>
    "Queued for this session's worktree: it starts as soon as you end this turn, since changes there go one at a time. You're woken here when it finishes: tell the person it's queued and end your turn.",
  /** A Claude Code or Codex start_task by a turn that only reads. */
  queuedPlanner: (who: string) =>
    `Queued for this session's worktree: ${who} has it for changes now, and this task starts once that is done. You're woken here when it finishes: tell the person it's queued and end your turn.`,
};

const turnBlock = (who: string) =>
  `# Changing files in this session\nFiles in this session's worktree change one at a time, and ${who} has that turn now, so this turn only reads: look at the code, run commands that only read (git status, git diff, ls, cat, grep), plan and answer. Don't change any file. Say in your reply what you would change and that it waits until that is done; the person asks again then.`;

const sharedLine = (k: number) =>
  `This session has ${k} conversations sharing this worktree and branch, and changes there go one at a time: what the others changed is already in the folder, so look at \`git status\` and \`git log\` before you change anything.`;

/**
 * What a turn of the session's own agent reads about changing the worktree (ADR 0215 §15, §16): that this turn only
 * reads, when it works in the worktree and its run doesn't hold the write, and, in a session with more than one
 * conversation, that they share the worktree. Null for anyone else (an agent called in works in its own folder) and
 * when neither applies.
 */
export async function codeSessionTurnBlock(
  db: Executor,
  orgId: string,
  channelId: string,
  agentId: string,
  run: { id: string; threadRootId: string },
): Promise<string | null> {
  const [found] = await db
    .select({ row: codeSessions, agentMachineId: agents.machineId })
    .from(codeSessions)
    .leftJoin(agents, and(eq(agents.orgId, codeSessions.orgId), eq(agents.id, codeSessions.agentId)))
    .where(and(eq(codeSessions.orgId, orgId), eq(codeSessions.channelId, channelId)))
    .limit(1);
  if (!found || found.row.archivedAt || found.row.agentId !== agentId) return null;
  const { row } = found;
  const parts: string[] = [];
  // Only a turn that works in the worktree (ready, on the computer its agent uses now) is held to reading there: while
  // it is being prepared, gone or on a computer the agent left, the session's own words say why nothing runs.
  const placed = row.worktreeState === "ready" && row.machineId !== null && row.machineId === found.agentMachineId;
  if (placed && row.writerRunId !== run.id) {
    const writer = await codeSessionWriter(db, row);
    parts.push(turnBlock(whoWrites(writer, { runId: run.id, threadRootId: run.threadRootId })));
  }
  if (row.conversations >= 2) parts.push(sharedLine(row.conversations));
  return parts.length > 0 ? parts.join("\n") : null;
}

/**
 * The computer whose line to walk now that `run` stopped holding its session's write (ADR 0215 §15): the session's,
 * when the run was its writer and a Claude Code or Codex task of the session waits in line there. Null otherwise.
 */
export async function codeSessionQueueToKick(
  db: Executor,
  run: { id: string; orgId: string; channelId: string },
): Promise<string | null> {
  const [row] = await db
    .select({ machineId: codeSessions.machineId })
    .from(codeSessions)
    .where(
      and(
        eq(codeSessions.orgId, run.orgId),
        eq(codeSessions.channelId, run.channelId),
        eq(codeSessions.writerRunId, run.id),
        isNull(codeSessions.archivedAt),
        sql`exists (select 1 from ${machineTasks} t
          where t.org_id = ${run.orgId}::uuid and t.channel_id = ${run.channelId}::uuid and t.mission_id is null
            and t.mode = 'write' and t.status = 'queued' and t.ended_at is null
            and t.start_request is not null and t.start_request->>'claimedAt' is null)`,
      ),
    )
    .limit(1);
  return row?.machineId ?? null;
}
