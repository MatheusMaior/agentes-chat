import { and, eq, inArray, isNotNull, isNull, or, schema, sql } from "@agenteschat/db";
import type { EngineDeps } from "./executor";
import { isRightHand, RIGHT_HAND, thinkingAgent } from "./right-hand";

const { agents, channelMembers, channels, machines } = schema;

/**
 * Waking the workspace's computer on a guess (ADR 0161, the addendum on guesses): what a person does in the app says a message to an agent comes
 * soon, so the computer its agents work on, asleep in standby, is asked back before the message is sent
 * (`wantMachine` with `intent`). Each sign weighs (`INTENT_WEIGHTS`); a conversation's signs add up over
 * `INTENT_WINDOW_MS`, with the app's opening counted in each, and at `INTENT_THRESHOLD` its agents' computers wake once.
 * Opening the app alone never wakes one, nor does a channel opened while reading around; the app opening straight in
 * a conversation (its first one within `LAUNCH_MS`: a link, the route it restored, a notification tapped, a cold
 * start on the desktop or the phone), opening a DM with an agent, typing `@` and an agent, or recording a voice message
 * does at once; the rest takes two signs.
 */
export type IntentSignal = "app" | "open" | "focus" | "typing" | "mention" | "voice";

export const INTENT_WEIGHTS = {
  app: 1,
  channel: 2,
  thread: 3,
  dm: 4,
  focus: 3,
  typing: 3,
  mention: 4,
  voice: 4,
} as const;
export const INTENT_THRESHOLD = 4;
export const INTENT_WINDOW_MS = 3 * 60_000;
/**
 * The first conversation opened this soon after the app's socket connects is the one the app opened in: a sign as
 * strong as a DM with an agent, so it alone reaches `INTENT_THRESHOLD`.
 */
export const LAUNCH_MS = 20_000;

export type IntentWhere = {
  orgId: string;
  userId: string;
  channelId?: string | null;
  threadId?: string | null;
  /** `mention`: the agent named. */
  agentId?: string | null;
};

// ponytail: per process; a person's socket sits on one replica, so their signs reach one count.
const appOpenedAt = new Map<string, number>();
/** People whose app connected and opened no conversation yet (`LAUNCH_MS`), by when it connected. */
const launching = new Map<string, number>();
const scores = new Map<string, { since: number; score: number; fired: boolean }>();

/** Tests: forgets every sign. */
export const resetWakeIntents = () => {
  appOpenedAt.clear();
  launching.clear();
  scores.clear();
};

/** What opening this conversation weighs: a DM, a thread, or any other channel. */
async function openWeight(deps: Pick<EngineDeps, "db">, where: IntentWhere) {
  if (where.threadId) return INTENT_WEIGHTS.thread;
  const [row] = await deps.db
    .select({ kind: channels.kind })
    .from(channels)
    .where(and(eq(channels.orgId, where.orgId), eq(channels.id, where.channelId ?? "")));
  return row?.kind === "dm" ? INTENT_WEIGHTS.dm : INTENT_WEIGHTS.channel;
}

/**
 * The workspace's own computers in standby that its agents in the conversation (and the agent named) work on: agents
 * not archived nor held by the operator. The right hand's is where the plan that thinks for this person is signed in.
 */
async function standbyComputers(deps: Pick<EngineDeps, "db">, where: IntentWhere & { channelId: string }) {
  const member = sql`exists (select 1 from ${channelMembers} where ${channelMembers.orgId} = ${where.orgId}
    and ${channelMembers.channelId} = ${where.channelId} and ${channelMembers.agentId} = ${agents.id})`;
  const here = await deps.db
    .select({
      orgId: agents.orgId,
      builtin: agents.builtin,
      machineId: agents.machineId,
      ownerUserId: agents.ownerUserId,
      brain: agents.brain,
      brainModel: agents.brainModel,
      brainEffort: agents.brainEffort,
      brainAccountId: agents.brainAccountId,
      brainAccountLentBy: agents.brainAccountLentBy,
      credentialId: agents.credentialId,
    })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, where.orgId),
        isNull(agents.archivedAt),
        isNull(agents.operatorHoldAt),
        or(isNotNull(agents.machineId), eq(agents.builtin, RIGHT_HAND)),
        where.agentId ? or(eq(agents.id, where.agentId), member) : member,
      ),
    );
  const on = await Promise.all(
    here.map(async (a) => (isRightHand(a) ? (await thinkingAgent(deps.db, a, where.userId)).machineId : a.machineId)),
  );
  const ids = [...new Set(on.filter((id) => id !== null))];
  if (ids.length === 0) return [];
  const rows = await deps.db
    .select({ id: machines.id })
    .from(machines)
    .where(
      and(
        eq(machines.orgId, where.orgId),
        inArray(machines.id, ids),
        eq(machines.kind, "managed"),
        isNull(machines.deletedAt),
        isNotNull(machines.standbyAt),
      ),
    );
  return rows.map((r) => r.id);
}

/**
 * A sign from a person's app (`app` on its socket, the rest in a conversation it reads): the computers woken for it, if
 * it took the conversation to `INTENT_THRESHOLD`. Each conversation wakes them at most once a window.
 */
export async function noteWakeIntent(
  deps: Pick<EngineDeps, "db" | "machines">,
  signal: IntentSignal,
  where: IntentWhere,
  now = Date.now(),
): Promise<string[]> {
  const person = `${where.orgId}:${where.userId}`;
  if (signal === "app" || !where.channelId) {
    if (appOpenedAt.size >= 50_000) appOpenedAt.clear();
    if (launching.size >= 50_000) launching.clear();
    appOpenedAt.set(person, now);
    if (signal === "app") launching.set(person, now);
    return [];
  }
  const launchedAt = signal === "open" ? launching.get(person) : undefined;
  if (launchedAt !== undefined) launching.delete(person);
  const launch = launchedAt !== undefined && now - launchedAt < LAUNCH_MS;
  if (!deps.machines?.wake) return [];
  const key = `${person}:${where.channelId}:${where.threadId ?? ""}`;
  let entry = scores.get(key);
  if (!entry || now - entry.since >= INTENT_WINDOW_MS) {
    const app = appOpenedAt.get(person);
    entry = {
      since: now,
      score: app !== undefined && now - app < INTENT_WINDOW_MS ? INTENT_WEIGHTS.app : 0,
      fired: false,
    };
    if (scores.size >= 50_000) scores.clear();
    scores.set(key, entry);
  }
  if (entry.fired) return [];
  entry.score += launch ? INTENT_THRESHOLD : signal === "open" ? await openWeight(deps, where) : INTENT_WEIGHTS[signal];
  if (entry.score < INTENT_THRESHOLD) return [];
  entry.fired = true;
  const ids = await standbyComputers(deps, { ...where, channelId: where.channelId });
  await Promise.all(ids.map((id) => deps.machines?.wake?.(id, "intent").catch(() => {})));
  return ids;
}
