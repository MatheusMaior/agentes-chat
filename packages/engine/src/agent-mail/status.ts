import type { AgentMailEvent, PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, gt, inArray, or, schema, sql } from "@agenteschat/db";
import { publishListChanged } from "../events";
import { adminsOf } from "../notification-producers";
import { type NotificationDeps, notify, resolveNotifications } from "../notifications";
import { recordOperatorEvent } from "../operator-events";
import { type EnqueueInput, enqueue } from "../outbox";
import { AGENT_MAIL_RECEIVED_JOB } from "./ingest";
import { emailHealth, lockWorkspaceMail, pausedJob, SOFT_BOUNCE, tellOfPause, UNASKED_ANSWER } from "./limits";

const { agentMailItems } = schema;

/** What became of an email that was sent: `{ emailId, kind, permanent? }`. */
export const AGENT_MAIL_STATUS_JOB = "agent_mail.status";

export interface SentStatus {
  emailId: string;
  kind: "delivered" | "bounced" | "complained";
  /** A bounce for good: the mailbox doesn't exist. */
  permanent?: boolean;
}

/** The job for what the provider's webhook tells; null when nothing here needs to know. */
export function mailEventJob(event: AgentMailEvent): EnqueueInput | null {
  if (event.kind === "other") return null;
  // No workspace's job, as the other jobs of agents' email: whose it is, only its rows say.
  if (event.kind === "received" || event.kind === "held") {
    const { inboxId, emailId, kind } = event;
    return {
      orgId: null,
      kind: AGENT_MAIL_RECEIVED_JOB,
      payload: { inboxId, emailId },
      dedupeKey: `${AGENT_MAIL_RECEIVED_JOB}:${emailId}:${inboxId}:${kind}`,
    };
  }
  return {
    orgId: null,
    kind: AGENT_MAIL_STATUS_JOB,
    payload: { ...event },
    // An email to two people may come back for one for good and for the other in passing: each says something.
    dedupeKey: `${AGENT_MAIL_STATUS_JOB}:${event.emailId}:${event.kind}${event.kind === "bounced" && event.permanent ? ":permanent" : ""}`,
  };
}

/** What each state may follow: webhooks come in any order, and none goes back. */
const AFTER = {
  delivered: ["sent"],
  bounced: ["sent", "delivered"],
  complained: ["sent", "delivered", "bounced"],
} as const;

/** Longer than an email may wait to leave. */
const SENDING_MS = 25 * 3600_000;

/**
 * Writes what became of a sent email. An id no agent here sent is somebody else's: nothing. `unknown`: it may be of an
 * email that left and whose answer was lost, so its id isn't known here yet, and it came back or was reported.
 */
export async function setSentStatus(
  db: Database,
  { emailId, kind, permanent }: SentStatus,
  now = new Date(),
  pubsub?: PubSub,
): Promise<"unknown" | undefined> {
  const [sent] = await db
    .select({ orgId: agentMailItems.orgId })
    .from(agentMailItems)
    .where(and(eq(agentMailItems.providerEmailId, emailId), eq(agentMailItems.direction, "out")));
  if (!sent) {
    if (kind === "delivered") return;
    const [leaving] = await db
      .select({ id: agentMailItems.id })
      .from(agentMailItems)
      .where(and(sql`${agentMailItems.state} = 'sending'`, gt(agentMailItems.at, new Date(now.getTime() - SENDING_MS))))
      .limit(1);
    return leaving && "unknown";
  }
  const { orgId } = sent;
  await db.transaction(async (tx) => {
    await lockWorkspaceMail(tx, orgId);
    const [item] = await tx
      .update(agentMailItems)
      .set({ state: kind, reason: kind === "bounced" && !permanent ? SOFT_BOUNCE : null })
      .where(
        and(
          eq(agentMailItems.providerEmailId, emailId),
          eq(agentMailItems.direction, "out"),
          or(
            inArray(agentMailItems.state, [...AFTER[kind]]),
            permanent ? and(eq(agentMailItems.state, "bounced"), eq(agentMailItems.reason, SOFT_BOUNCE)) : undefined,
          ),
        ),
      )
      .returning({ id: agentMailItems.id, agentId: agentMailItems.agentId, unasked: UNASKED_ANSWER });
    if (!item || kind === "delivered") return;
    await recordOperatorEvent(tx, {
      type: `mail.${kind}`,
      orgId,
      data: {
        agentId: item.agentId,
        itemId: item.id,
        ...(kind === "bounced" && { permanent: Boolean(permanent), ...(item.unasked && { unasked: true }) }),
      },
    });
    await tellOfPause(tx, orgId, await emailHealth(tx, orgId, now), now);
  });
  await publishListChanged(pubsub, orgId, "email");
}

/** Tells the workspace's admins that its agents can't send, once a pause; looks again when it should be over. */
export async function tellMailPaused(deps: NotificationDeps, orgId: string, since: string) {
  const now = deps.now?.() ?? new Date();
  const groupKey = `mail_paused:${since}`;
  const { status, metric, rate, resumesAt } = await emailHealth(deps.db, orgId, now);
  if (status !== "paused" || !resumesAt) {
    await resolveNotifications(deps, orgId, { groupKey });
    return;
  }
  await notify(deps, {
    orgId,
    userIds: await adminsOf(deps, orgId, "configure"),
    kind: "mail_paused",
    groupKey,
    source: {},
    latest: { reason: metric ?? undefined, percent: Math.round(rate * 10_000) / 100 },
  });
  await enqueue(deps.db, pausedJob(orgId, since, resumesAt));
}
