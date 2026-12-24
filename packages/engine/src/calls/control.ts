import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, or, schema, sql } from "@agenteschat/db";
import { plainLine } from "@agenteschat/ui/markdown";
import { ConflictError, ForbiddenError } from "../errors";
import { enqueue } from "../outbox";

/*
 * Control of an agent's desktop taken from a live call (ADR 0298): the people in that call who may already watch the
 * desktop go on watching while someone drives it. The control itself is a handoff like any other
 * (`browser/handoff.ts`); this is what the call adds to it.
 */

const { agentRuns, agents, browserHandoffs, callParticipants, calls, users } = schema;

/** A person's app is in the call before the voice service says it arrived. */
const HERE: ("in" | "joining")[] = ["in", "joining"];

type HandoffRow = typeof browserHandoffs.$inferSelect;

/**
 * Who looks at a desktop: a person, or a hidden view as its starter (`recording`: the call it records, or the outside
 * meeting it is shown in, which never sees a control).
 */
export interface ControlViewer {
  userId: string;
  recording?: string;
}

/** Whether a viewer sees the desktop while someone is in control of it, `inCall` being the people in the call it was taken from. */
export function seesControl(
  open: Pick<HandoffRow, "callId" | "controllerUserId">,
  viewer: ControlViewer,
  inCall: ReadonlySet<string>,
): boolean {
  // A film is everyone's in the call, also once who started it left: one's own private control isn't in it.
  if (viewer.recording) return viewer.recording === open.callId;
  return viewer.userId === open.controllerUserId || inCall.has(viewer.userId);
}

/** The people in the live call a control was taken from; nobody for a private one. */
export async function peopleOfControl(db: Executor, open: Pick<HandoffRow, "callId">): Promise<Set<string>> {
  if (!open.callId) return new Set();
  const rows = await db
    .select({ userId: callParticipants.userId })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .where(and(eq(calls.id, open.callId), eq(calls.state, "live"), inArray(callParticipants.state, HERE)));
  return new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])));
}

/** `seesControl`, asked now. Whether the viewer may watch that desktop at all is `requireDesktopAccess`. */
export const watchesControl = async (
  db: Executor,
  open: Pick<HandoffRow, "callId" | "controllerUserId">,
  viewer: ControlViewer,
) => seesControl(open, viewer, await peopleOfControl(db, open));

/**
 * What anyone in a live call may do to an agent there: the person is in it, and so is the agent. Control is taken from
 * a call only like this too, of the desktop of an agent in it.
 */
export async function requireInCallWith(
  db: Executor,
  input: { orgId: string; callId: string; userId: string; agentId: string },
) {
  const [call] = await db
    .select({ state: calls.state })
    .from(calls)
    .where(and(eq(calls.id, input.callId), eq(calls.orgId, input.orgId)));
  if (call?.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  const seats = await db
    .select({ userId: callParticipants.userId, agentId: callParticipants.agentId })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, input.callId),
        or(
          and(eq(callParticipants.userId, input.userId), inArray(callParticipants.state, HERE)),
          and(eq(callParticipants.agentId, input.agentId), eq(callParticipants.state, "in")),
        ),
      ),
    );
  if (!seats.some((s) => s.userId)) throw new ForbiddenError("You aren't in this call", "call.not_in");
  if (!seats.some((s) => s.agentId)) {
    throw new ConflictError("This agent isn't in the call", "call.agent_not_in_call");
  }
}

/** Who controls which agent's desktop in a call, by agent. */
export async function callControls(db: Executor, callId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ agentId: browserHandoffs.agentId, userId: browserHandoffs.controllerUserId })
    .from(browserHandoffs)
    .where(and(eq(browserHandoffs.callId, callId), eq(browserHandoffs.status, "active")));
  return new Map(rows.flatMap((r) => (r.userId ? [[r.agentId, r.userId] as const] : [])));
}

/**
 * Whether a run waits for a person to hand back the desktop they took from this call: everyone there sees who has it.
 * One it stopped for counts though handed back by now (`pending`): it goes on by itself.
 */
export async function waitsForHandBack(db: Executor, callId: string, runId: string): Promise<boolean> {
  const [held] = await db
    .select({ id: browserHandoffs.id })
    .from(browserHandoffs)
    .where(
      and(
        eq(browserHandoffs.callId, callId),
        or(
          and(eq(browserHandoffs.runId, runId), eq(browserHandoffs.status, "active")),
          sql`exists (select 1 from ${agentRuns}, jsonb_array_elements(${agentRuns.transcript}->'pending'->'calls') c
            where ${agentRuns.id} = ${runId}::uuid and c->>'waitId' = ${browserHandoffs.id}::text)`,
        ),
      ),
    )
    .limit(1);
  return held !== undefined;
}

/**
 * A control taken from a call began or ended: everyone in the call hears it at once, and once it ended the agent's
 * screen leaves its tile as it would after its own work (`callScreenIdle` left it there meanwhile).
 */
export async function callControlChanged(deps: { db: Database; pubsub?: PubSub }, row: HandoffRow) {
  if (!row.callId) return;
  const [call] = await deps.db.select().from(calls).where(eq(calls.id, row.callId));
  if (call?.state !== "live") return;
  // Here and not at the top: `browser/handoff.ts` loads this file, and these two load most of the engine.
  const [{ publishCall }, { callScreenOffJob }] = await Promise.all([import("./calls"), import("./tools")]);
  if (row.status !== "active") {
    const { orgId, callId, agentId, id } = { ...row, callId: row.callId };
    await enqueue(deps.db, callScreenOffJob({ orgId, callId, agentId, runId: id }, new Date()));
  }
  if (deps.pubsub) await publishCall({ db: deps.db, pubsub: deps.pubsub }, call, "call.updated");
}

/** Who is in control of whose computer in the call, for the talker's notes of each agent in it; null when nobody is. */
export async function controlNote(db: Executor, callId: string, agentId: string): Promise<string | null> {
  const rows = await db
    .select({ agentId: browserHandoffs.agentId, agent: agents.name, person: users.name })
    .from(browserHandoffs)
    .innerJoin(agents, eq(agents.id, browserHandoffs.agentId))
    .innerJoin(users, eq(users.id, browserHandoffs.controllerUserId))
    .where(and(eq(browserHandoffs.callId, callId), eq(browserHandoffs.status, "active")));
  if (rows.length === 0) return null;
  return rows
    .map((r) => {
      const person = plainLine(r.person, 200);
      if (r.agentId !== agentId) {
        const agent = plainLine(r.agent, 200);
        return `${person} is in control of ${agent}'s computer now, on the call's screen for everyone. ${agent} can't work on it until ${person} hands it back.`;
      }
      return `${person} is in control of your computer now, on the call's screen for everyone. You can't use it until they hand it back: never say you are working on it or did what they do there. You may talk about it and help with words.`;
    })
    .join("\n");
}
