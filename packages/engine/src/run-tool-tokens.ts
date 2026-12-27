import { randomBytes } from "node:crypto";
import { isRunToolToken, RUN_TOOL_TOKEN_PREFIX } from "@agenteschat/adapters";
import { and, type Executor, eq, isNull, schema, sql } from "@agenteschat/db";
import { sha256 } from "./crypto";
import { type RunRow, runColumns } from "./run-state";

const { runToolTokens, agentRuns, machineTasks } = schema;

/** A computer-brain turn's token lives as long as a long run may (it dies with the run anyway). */
export const RUN_TOOL_TOKEN_TTL_MS = 24 * 3600_000;
/** A task can run for days (resumes get a new task, and a new token). */
export const TASK_TOOL_TOKEN_TTL_MS = 7 * 24 * 3600_000;

/**
 * Who calls through the runner's MCP bridge (ADR 0032). Same shape as the
 * engine's `RunIdentity`, plus `taskId` when the token is a mission task's:
 * then the tools are that task's mission tools, and `runId` is the run that
 * started the task ("" when the server started it).
 */
export interface BridgeIdentity {
  orgId: string;
  agentId: string;
  runId: string;
  machineId: string;
  /** The run's token this call came with (its row): checked again as the call goes on record (`addRunStep`). */
  tokenId?: string;
  taskId?: string;
  /**
   * A task outside a mission: its tools are the agent's own (its gateway, with its scopes and approval rules), not a
   * mission's.
   */
  agentTools?: true;
  /**
   * The run already waits on a card its computer brain's call posted, in the same turn: only another call that needs an
   * approval may still be made, and it joins that card (`joinsPause` in `suspendRunForTool`). Anything else, a question
   * or a secret's ask included, is refused.
   */
  askOnly?: true;
}

export type RunToolTokenCheck =
  /** `run`: the token's run as this check read it, for whoever serves the frame to read it no more. */
  | { ok: true; identity: BridgeIdentity; run?: RunRow }
  /** `run`: the token's run, when it names one, so the refusal shows in that run's steps. */
  | { ok: false; error: { code: string; message: string }; run?: { id: string; orgId: string } };

const refuse = (code: string, message: string, run?: { id: string; orgId: string }): RunToolTokenCheck => ({
  ok: false,
  error: { code, message },
  ...(run ? { run } : {}),
});

/**
 * Issues the bridge token for a computer-brain run or a background task, bound
 * to org, agent, machine and that run (or task). Only its SHA-256 is kept.
 */
export async function issueRunToolToken(
  db: Executor,
  input: {
    orgId: string;
    agentId: string;
    machineId: string;
    runId?: string | null;
    taskId?: string | null;
    ttlMs?: number;
    now?: Date;
  },
): Promise<string> {
  if (!input.runId && !input.taskId) throw new Error("A run tool token needs a run or a task");
  const token = `${RUN_TOOL_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const now = input.now ?? new Date();
  await db.insert(runToolTokens).values({
    orgId: input.orgId,
    agentId: input.agentId,
    machineId: input.machineId,
    runId: input.runId ?? null,
    taskId: input.taskId ?? null,
    tokenHash: sha256(token),
    expiresAt: new Date(
      now.getTime() + (input.ttlMs ?? (input.taskId ? TASK_TOOL_TOKEN_TTL_MS : RUN_TOOL_TOKEN_TTL_MS)),
    ),
  });
  return token;
}

/**
 * Checks a token the runner sent (ADR 0032): known, not revoked or expired,
 * issued to the machine holding this socket, and its run still running (or
 * its task not ended). Every refusal is `bridge.*`.
 */
export async function verifyRunToolToken(
  db: Executor,
  machineId: string,
  token: string,
  now = new Date(),
): Promise<RunToolTokenCheck> {
  if (!isRunToolToken(token)) return refuse("bridge.invalid_token", "Not allowed: unknown tool token.");
  const [read] = await db
    .select({
      row: runToolTokens,
      task: {
        machineId: machineTasks.machineId,
        endedAt: machineTasks.endedAt,
        runId: machineTasks.runId,
        missionId: machineTasks.missionId,
      },
      run: runColumns,
      // Mirrors `joinsPause` (run-tools `suspendRunForTool`): parked on a bridged call, not on its computer.
      joinable: sql<boolean>`(coalesce(jsonb_typeof(${agentRuns.transcript}->'waitingForBrain'), 'null') = 'null' and coalesce(jsonb_path_exists(${agentRuns.transcript}, '$.pending.calls[*] ? (@.bridged == true)'), false))`,
    })
    .from(runToolTokens)
    .leftJoin(machineTasks, eq(machineTasks.id, runToolTokens.taskId))
    .leftJoin(agentRuns, and(isNull(runToolTokens.taskId), eq(agentRuns.id, runToolTokens.runId)))
    .where(eq(runToolTokens.tokenHash, sha256(token)));
  if (!read) return refuse("bridge.invalid_token", "Not allowed: unknown tool token.");
  const { row, task, run } = read;
  const of = row.runId ? { id: row.runId, orgId: row.orgId } : undefined;
  if (row.revokedAt) return refuse("bridge.invalid_token", "Not allowed: unknown tool token.", of);
  if (row.machineId !== machineId) {
    return refuse("bridge.wrong_machine", "Not allowed: this token belongs to another computer.");
  }
  if (row.expiresAt.getTime() <= now.getTime()) return refuse("bridge.expired", "This run's tool token expired.");
  if (row.taskId) {
    if (!task || task.machineId !== machineId) return refuse("bridge.invalid_token", "Not allowed: unknown task.");
    if (task.endedAt) return refuse("mission.task_ended", "This task already ended.");
    return {
      ok: true,
      identity: {
        orgId: row.orgId,
        agentId: row.agentId,
        runId: task.runId ?? "",
        machineId,
        taskId: row.taskId,
        ...(task.missionId ? {} : { agentTools: true as const }),
      },
    };
  }
  if (!row.runId) return refuse("bridge.invalid_token", "Not allowed: unknown tool token.");
  if (!run || run.orgId !== row.orgId || run.agentId !== row.agentId) {
    return refuse("bridge.invalid_token", "Not allowed: unknown run.");
  }
  // Parked while this computer's link was down: the turn the runner held goes on once the run is claimed again.
  if (run.status === "waiting_input" && run.waitingMachineId === machineId) {
    return refuse(
      "bridge.reconnecting",
      "This computer is reconnecting to the server: wait a few seconds, then make the same call again.",
      of,
    );
  }
  const identity = { orgId: row.orgId, agentId: row.agentId, runId: row.runId, machineId, tokenId: row.id };
  if ((run.status === "waiting_approval" || run.status === "waiting_input") && read.joinable) {
    return { ok: true, identity: { ...identity, askOnly: true }, run };
  }
  if (run.status === "waiting_approval" || run.status === "waiting_input") {
    return refuse("bridge.run_waiting", "This run is waiting for a person: stop now and end your turn.");
  }
  if (run.status !== "running") return refuse("bridge.run_ended", "This run has ended: stop now.");
  return { ok: true, identity, run };
}

/** Whether a run's token is dead (`tokenId`: its row): its turn ended, whatever a call of that turn still does. */
export async function runTokenRevoked(db: Executor, tokenId: string): Promise<boolean> {
  const [row] = await db
    .select({ revokedAt: runToolTokens.revokedAt })
    .from(runToolTokens)
    .where(eq(runToolTokens.id, tokenId));
  return !row || row.revokedAt !== null;
}

/**
 * Revokes a run's (or a task's) tokens: call it when the run finishes or the task ends, and before reading what a turn
 * that ended had called, when the work goes on: from then on a call of that turn is on record or refused (`addRunStep`).
 */
export async function revokeRunToolTokens(db: Executor, of: { runId: string } | { taskId: string }) {
  await db
    .update(runToolTokens)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        "runId" in of ? eq(runToolTokens.runId, of.runId) : eq(runToolTokens.taskId, of.taskId),
        isNull(runToolTokens.revokedAt),
      ),
    );
}
