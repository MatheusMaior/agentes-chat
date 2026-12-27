import type { PubSub } from "@agenteschat/adapters";
import {
  and,
  type Database,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  schema,
  sql,
} from "@agenteschat/db";
import { getAgentCached } from "./agents";
import { routineBriefOfRun } from "./background";
import { deliverNotice, publishDelivery } from "./delivery";
import { personAgentDmKey } from "./dms";
import { stillHere } from "./follow-through";
import { routineDeliveryBlock } from "./hand-off";
import { ENDED_TOLD_MS, HOLDS_RESTARTED_JOB, type HoldRow, notKeptAgain } from "./machine-holds";
import { getMachineById, shownOnline } from "./machines";
import type { Notice } from "./notices";
import { enqueue } from "./outbox";
import { deliverNoticeToRun, lateNoticeSent } from "./run-resume";

const { agentRuns, channelMembers, channels, machineHolds } = schema;

/** Restarts in a day that wake an agent: past them (a computer that keeps restarting) its next turn reads it instead. */
const MAX_RESTART_WAKES_A_DAY = 3;
const DAY_MS = 24 * 3600_000;
/** How soon, and how late at most, a computer that went away again is looked for. */
const LOOK_AGAIN_MS = { min: 60_000, max: 3600_000 };

/**
 * What the agent reads: only it does (`AGENT_ONLY_NOTICES`), but the message is served to every reader of its
 * conversation, so a program's command is never in it, nor the name of one kept in another conversation (`elsewhere`
 * counts them): `keep_running` gives both.
 */
function restartedText(computer: string, holds: HoldRow[], elsewhere = 0) {
  const lines = holds.map((h) => {
    const until = h.until ? `, until ${h.until.toISOString()}` : "";
    return `- "${h.what}" (${h.why})${until}${h.browser ? ": your browser, on the page it showed" : ""}`;
  });
  return [
    `"${computer}" restarted, and what you kept running on it stopped:`,
    ...lines,
    ...(elsewhere > 0 ? [`- and ${elsewhere} more you kept in other conversations: \`keep_running\` lists them`] : []),
    "First call `keep_running` with no arguments: it lists what you keep now and the command that starts each of these again (none: find how you started it). Look too at what already runs there: a service may have brought it back. Start again what doesn't run, then keep each one with `keep_running` again, with its `restart`. Leave out what is no longer needed, and all of it if you no longer work on that computer. Say nothing of this to anyone unless one doesn't start.",
  ].join("\n");
}

/**
 * Job `machine.holds_restarted` (ADR 0176): the agent whose programs, or browser, ended with a restart of its computer
 * is woken once to start them again, in the conversation of the run that last kept one (a routine's: where it
 * reports), for whoever is behind that run. When the agent can't answer there any more, in the DM it has with its
 * owner, for nobody; none is opened for it, since the owner would see an empty one, and its next turn reads it instead.
 * What it kept again by itself meanwhile is left out. People see nothing of it unless the agent writes.
 */
export async function wakeForRestartedHolds(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  input: { agentId: string; holdIds: string[] },
) {
  const { db } = deps;
  const { agentId } = input;
  const mine = and(
    eq(machineHolds.orgId, orgId),
    eq(machineHolds.agentId, agentId),
    eq(machineHolds.endReason, "restarted"),
    or(isNotNull(machineHolds.pid), machineHolds.browser),
  );
  const holds = (
    await db
      .select()
      .from(machineHolds)
      .where(and(mine, inArray(machineHolds.id, input.holdIds)))
      .orderBy(desc(machineHolds.id))
  ).filter((h) => !h.until || h.until.getTime() > Date.now());
  const [newest] = holds;
  const agent = await getAgentCached(db, orgId, agentId);
  if (!newest?.endedAt || !agent || agent.archivedAt) return null;
  const [day] = await db
    .select({ restarts: sql<number>`count(distinct ${machineHolds.endedAt})::int` })
    .from(machineHolds)
    .where(
      and(
        mine,
        lte(machineHolds.endedAt, newest.endedAt),
        gt(machineHolds.endedAt, new Date(newest.endedAt.getTime() - DAY_MS)),
      ),
    );
  if ((day?.restarts ?? 0) > MAX_RESTART_WAKES_A_DAY) return null;
  const since = await db
    .select()
    .from(machineHolds)
    .where(
      and(
        eq(machineHolds.orgId, orgId),
        eq(machineHolds.agentId, agentId),
        gte(machineHolds.createdAt, newest.endedAt),
      ),
    );
  const stopped = notKeptAgain(holds, since);
  if (stopped.length === 0) return null;
  const machine = await getMachineById(db, newest.machineId);
  // Gone again: nothing can start there, and its next hello finds these holds ended already. Looked for less and less
  // often, for as long as the agent is told of them.
  if (machine && !shownOnline(machine)) {
    const since = Date.now() - newest.endedAt.getTime();
    const wait = Math.min(LOOK_AGAIN_MS.max, Math.max(LOOK_AGAIN_MS.min, since));
    if (since < ENDED_TOLD_MS)
      await enqueue(db, {
        orgId,
        kind: HOLDS_RESTARTED_JOB,
        payload: { ...input },
        runAt: new Date(Date.now() + wait),
      });
    return null;
  }
  const told = (holds: HoldRow[], elsewhere = 0): Notice => ({
    kind: "wait_result",
    from: "The computer's restart",
    text: restartedText(machine?.name ?? "Your computer", holds, elsewhere),
    refs: { waitId: newest.id },
  });
  const keptBy = stopped.find((h) => h.runId)?.runId;
  const delivered = await db.transaction(async (tx) => {
    const [run] = keptBy
      ? await tx
          .select()
          .from(agentRuns)
          .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, keptBy)))
      : [];
    const brief = run?.background ? await routineBriefOfRun(tx, run) : null;
    const channelId = brief?.deliverTo.channelId ?? run?.channelId;
    if (
      run &&
      channelId &&
      !(brief && (await routineDeliveryBlock(tx, brief))) &&
      (await stillHere(tx, run, channelId))
    ) {
      if (await lateNoticeSent(tx, { orgId, agentId, channelId }, newest.id)) return null;
      const same = new Set(
        (
          await tx
            .select({ id: agentRuns.id })
            .from(agentRuns)
            .where(
              and(
                inArray(
                  agentRuns.id,
                  stopped.flatMap((h) => h.runId ?? []),
                ),
                eq(agentRuns.channelId, run.channelId),
                run.threadRootId ? eq(agentRuns.threadRootId, run.threadRootId) : isNull(agentRuns.threadRootId),
              ),
            )
        ).map((r) => r.id),
      );
      const here = stopped.filter((h) => h.runId && same.has(h.runId));
      const notice = told(here, stopped.length - here.length);
      // One less: the run it wakes, which keeps the programs next, is no deeper than this one however many restarts.
      return deliverNoticeToRun(
        tx,
        { ...run, hop: Math.max(1, run.hop - 1) },
        { ...notice, refs: { ...notice.refs, runId: run.id } },
      );
    }
    if (!agent.ownerUserId) return null;
    const [dm] = await tx
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(
        channelMembers,
        and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, agent.ownerUserId)),
      )
      .where(
        and(
          eq(channels.orgId, orgId),
          eq(channels.dmKey, personAgentDmKey(agent.ownerUserId, agentId)),
          isNull(channels.archivedAt),
        ),
      );
    if (!dm) return null;
    if (await lateNoticeSent(tx, { orgId, agentId, channelId: dm.id }, newest.id)) return null;
    return deliverNotice(tx, {
      orgId,
      agentId,
      channelId: dm.id,
      threadId: null,
      hop: 1,
      stretchId: null,
      notice: told(stopped),
      trigger: "dm",
    });
  });
  if (delivered) await publishDelivery(deps.pubsub, delivered).catch(() => {});
  return delivered;
}
