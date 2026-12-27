import type { AgentMail, PubSub } from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  ne,
  or,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import type { ArtifactDeps } from "../artifacts";
import { publishListChanged } from "../events";
import { type EnqueueInput, enqueueBatch } from "../outbox";
import { claimSweep } from "../server-tasks";
import { openOrg } from "../standing";
import { type AgentAddress, agentMailServer, FIRST_ID, giveAddress, provisionAgain } from "./addresses";
import { AGENT_MAIL_RECEIVED_JOB, BY_PERSON } from "./ingest";
import { mailJobError } from "./jobs";
import { HELD_LOOKED_AT_MS } from "./limits";
import { deliver, readAgain } from "./send";
import { setSentStatus } from "./status";

const { agentAddresses, agentMailDomains, agentMailItems, organizations } = schema;

/** Inboxes asked for in one turn: at one a minute, half of what the provider creates in an hour stays for new agents. */
export const INBOXES_PER_TURN = 5;
/** An address still being made after this has no job left (`PROVISION_ATTEMPTS`). */
const STUCK_MS = 15 * 60_000;
const ATTEMPTS = 6;
const FAILED_RETRY_MS = 86_400_000;
/** Agents looked at in one turn, a page at a time. */
export const BACKFILL_PAGE = 500;
export const BACKFILL_PAGES = 4;

/**
 * The sweep of agents' addresses, a turn a minute: inboxes whose job gave up are asked for again, and agents without
 * an address (made before the feature, or outside `createAgent`) get one, `INBOXES_PER_TURN` in all. It walks the
 * agents by id, a few pages a turn, once for workspaces at work this week and then for all: finding who has none costs
 * the same on any number of agents. Where it stopped is this process's memory; starting over only looks again. While
 * agents get no address by themselves (`givesAddresses`), only the first half runs.
 */
export function createAgentMailSweep(db: Database) {
  let after = FIRST_ID;
  let activeOnly = true;

  return async function turn(now = new Date()): Promise<number> {
    const server = agentMailServer();
    if (!server) return 0;
    const { onlyOrgs } = server;
    let left = INBOXES_PER_TURN - (await retryInboxes(db, onlyOrgs, now));
    const failures: unknown[] = [];
    for (let page = 0; server.automatic && page < BACKFILL_PAGES && left > 0; page++) {
      const rows = await agentsAfter(db, after, { activeOnly, onlyOrgs });
      for (const row of rows) {
        if (row.lacks && left === 0) break;
        after = row.id;
        if (!row.lacks) continue;
        left--;
        // A transaction each: none holds a name or a row another agent's creation waits for longer than its own.
        await db.transaction((tx) => giveAddress(tx, row)).catch((error) => failures.push(error));
      }
      if (rows.length === BACKFILL_PAGE || after !== (rows.at(-1)?.id ?? after)) continue;
      after = FIRST_ID;
      activeOnly = !activeOnly;
      if (activeOnly) break;
    }
    if (failures.length > 0) throw failures[0];
    return INBOXES_PER_TURN - left;
  };
}

/** The next page of agents by id, each marked if it should have an address and has none. */
async function agentsAfter(
  db: Database,
  after: string,
  { activeOnly, onlyOrgs }: { activeOnly: boolean; onlyOrgs: string[] | null },
) {
  // Laterals with a limit, so each agent is a few index lookups whatever the planner makes of the tables' sizes.
  const atWork = sql`exists (select 1 from agent_runs r where r.org_id = a.org_id
    and r.finished_at > now() - interval '7 days')`;
  const has = onlyOrgs ? sql`a.org_id in ${onlyOrgs.length > 0 ? onlyOrgs : [FIRST_ID]}` : sql`true`;
  const rows = await db.execute(sql`
    select a.id, a.org_id as "orgId", l.lacks is not null as lacks
    from (select id, org_id, deleted_at, archived_at from agents
      where id > ${after}::uuid order by id limit ${BACKFILL_PAGE}) a
    left join lateral (
      select true as lacks from organizations
      left join organization_settings s on s.org_id = organizations.id
      where organizations.id = a.org_id and a.deleted_at is null and a.archived_at is null and ${has}
        and ${openOrg} and organizations.reset_requested_at is null
        and s.mail_new_agents is not false
        and not exists (select 1 from agent_addresses x where x.agent_id = a.id and x.is_current)
        and ${activeOnly ? atWork : sql`true`}
      limit 1) l on true
    order by a.id`);
  return rowsOf<{ id: string; orgId: string; lacks: boolean }>(rows);
}

/** Asks again for the inboxes nobody made: stuck for a while, or failed a day ago. Returns how many it asked for. */
async function retryInboxes(db: Database, onlyOrgs: string[] | null, now: Date): Promise<number> {
  const before = (state: AgentAddress["state"], ms: number): SQL | undefined =>
    and(eq(agentAddresses.state, state), lt(agentAddresses.updatedAt, new Date(now.getTime() - ms)));
  const due = await db
    .select({ id: agentAddresses.id, state: agentAddresses.state, attempt: agentAddresses.attempt })
    .from(agentAddresses)
    .innerJoin(organizations, eq(organizations.id, agentAddresses.orgId))
    .where(
      and(
        isNull(agentAddresses.inboxId),
        agentAddresses.enabled,
        openOrg,
        onlyOrgs ? inArray(agentAddresses.orgId, onlyOrgs) : undefined,
        or(before("creating", STUCK_MS), before("failed", FAILED_RETRY_MS)),
        // On a domain that isn't working, no inbox can be made.
        sql`(${agentAddresses.domainId} is null or exists (select 1 from ${agentMailDomains}
          where ${agentMailDomains.id} = ${agentAddresses.domainId} and ${agentMailDomains.state} = 'ready'))`,
      ),
    )
    .orderBy(asc(agentAddresses.updatedAt))
    .limit(INBOXES_PER_TURN);
  let asked = 0;
  for (const { id, state, attempt } of due) {
    asked += await db.transaction(async (tx) => {
      // A job that waited long may have saved the inbox since the look above.
      const unmade = and(eq(agentAddresses.id, id), isNull(agentAddresses.inboxId));
      const [still] = await tx.select({ id: agentAddresses.id }).from(agentAddresses).where(unmade).for("update");
      if (!still) return 0;
      if (state === "creating" && attempt + 1 >= ATTEMPTS) {
        await tx.update(agentAddresses).set({ state: "failed", updatedAt: now }).where(unmade);
        return 0;
      }
      // One that failed still reads so while it is tried again.
      await provisionAgain(tx, id, state);
      return 1;
    });
  }
  return asked;
}

// ── What was missed ───────────────────────────────────────────────────────────

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
/** A send's own attempt is over by then. */
const SEND_AGAIN_MS = 2 * 60_000;
/** A webhook may still be on its way before this. */
const MISSED_AFTER_MS = 10 * 60_000;
/** The provider hands an email over within seconds: one it still has after this waits for something there. */
const WAITING_AT_PROVIDER_MS = 15 * 60_000;
const LOOK_BACK_MS = 2 * HOUR_MS;
/** At the start and once a day: the provider's webhooks may have been off for as long. */
const LOOK_FAR_BACK_MS = 3 * DAY_MS;
const PER_PASS = 50;

/** Throws a sweep's failure to have it logged: what fails every email alike, a sweep a minute, once an hour. */
async function throwOnceAnHour(db: Database, failure: unknown) {
  const error = await mailJobError(db, failure, true);
  if ((error as { reported?: boolean }).reported !== true) throw error;
}

/** Goes on with emails that couldn't leave when they were written. Returns how many it tried. */
export async function finishSends(
  db: Database,
  now = new Date(),
  { pubsub, artifacts }: { pubsub?: PubSub; artifacts?: ArtifactDeps } = {},
): Promise<number> {
  const started = Date.now();
  const waiting = (at: Date) =>
    and(
      eq(agentMailItems.state, "sending"),
      lt(agentMailItems.checkedAt, new Date(at.getTime() - SEND_AGAIN_MS)),
      // An answer to what a person put in Spam since waits there with it.
      sql`not exists (select 1 from agent_mail_items q
        where q.id = ${agentMailItems.answersId} and q.state = 'held')`,
    );
  const due = await db
    .select({ id: agentMailItems.id })
    .from(agentMailItems)
    .where(waiting(now))
    .orderBy(asc(agentMailItems.checkedAt))
    .limit(PER_PASS);
  const failures: unknown[] = [];
  let tried = 0;
  for (const { id } of due) {
    // Claimed one by one: with a provider that hangs a pass takes many minutes, and the next one starts beside it.
    const at = new Date(now.getTime() + Date.now() - started);
    const [item] = await db
      .update(agentMailItems)
      .set({ checkedAt: at })
      .where(and(eq(agentMailItems.id, id), waiting(at)))
      .returning();
    if (!item) continue;
    tried++;
    await deliver(db, item, readAgain(artifacts), at).then(
      () => publishListChanged(pubsub, item.orgId, "email"),
      (error) => failures.push(error),
    );
  }
  for (const failure of failures) await throwOnceAnHour(db, failure);
  return tried;
}

interface CaughtUp {
  queued: number;
  webhook?: "on" | "reenabled" | "missing";
  /** Emails waiting at the provider, of the `PER_PASS` a pass looks at. Said once an hour. */
  waiting?: { emailsSeen: number; oldestSeenMinutes: number };
}

/**
 * Finds what no webhook told: the provider keeps none of those it couldn't deliver. Emails that arrived, held ones an
 * operator has released since (their time of arrival stays old, so only looking at each says it), and what became of
 * those sent. `webhookUrl`: this server's, turned on again there when it was turned off. Returns how many emails it
 * queued, whether the provider knows the webhook, and the emails that wait there.
 */
export function createAgentMailCatchUp(db: Database, webhookUrl: string) {
  /** When this process last finished looking for missed ones: what arrived in an outage is older than the usual look. */
  let looked = 0;

  async function look(now: Date): Promise<CaughtUp> {
    const mail = agentMailServer()?.mail;
    if (!mail) return { queued: 0 };
    const farthest = now.getTime() - LOOK_FAR_BACK_MS;
    const farBack = await claimSweep(db, "agentMail:farBack", DAY_MS, now);
    const since = new Date(farBack ? farthest : Math.max(farthest, looked - LOOK_BACK_MS));
    const queued = (await queueMissed(db, mail, since, false, now)) + (await queueMissed(db, mail, since, true, now));
    looked = now.getTime();
    await queueHeld(db, now);
    const waiting = await readStatuses(db, mail, now);
    const found: CaughtUp = { queued };
    if (await claimSweep(db, "agentMail:webhook", HOUR_MS, now)) found.webhook = await mail.keepWebhookOn(webhookUrl);
    // Last: a claim taken before a call that fails would keep it unsaid for the hour.
    if (waiting && (await claimSweep(db, "agentMail:waiting", HOUR_MS, now))) found.waiting = waiting;
    return found;
  }

  return (now = new Date()) =>
    look(now).catch(async (error): Promise<CaughtUp> => {
      await throwOnceAnHour(db, error);
      return { queued: 0 };
    });
}

/** `why`: which look asks. The hour in the key: the webhook's own job may have failed for good, and still holds its key. */
const receivedJob = (inboxId: string, emailId: string, why: string, now: Date): EnqueueInput => ({
  orgId: null,
  kind: AGENT_MAIL_RECEIVED_JOB,
  payload: { inboxId, emailId },
  dedupeKey: `${AGENT_MAIL_RECEIVED_JOB}:${emailId}:${inboxId}:${why}:${now.toISOString().slice(0, 13)}`,
});

async function queueMissed(db: Database, mail: AgentMail, since: Date, held: boolean, now: Date): Promise<number> {
  let queued = 0;
  let after: string | undefined;
  do {
    const page = await mail.receivedSince({ since, held, after });
    after = page.next;
    const old = page.items.filter((i) => now.getTime() - Date.parse(i.at) > MISSED_AFTER_MS);
    if (old.length === 0) continue;
    const ours = await db
      .select({
        inboxId: agentAddresses.inboxId,
        agentId: agentAddresses.agentId,
        receivesFrom: agentAddresses.receivesFrom,
      })
      .from(agentAddresses)
      .where(
        and(
          agentAddresses.enabled,
          inArray(agentAddresses.inboxId, [...new Set(old.flatMap((i) => i.inboxIds))].concat(FIRST_ID)),
        ),
      );
    const filed = await db
      .select({ emailId: agentMailItems.providerEmailId, agentId: agentMailItems.agentId })
      .from(agentMailItems)
      .where(
        inArray(
          agentMailItems.providerEmailId,
          old.map((i) => i.emailId),
        ),
      );
    // Once for an agent, however many of its addresses it reached (`receiveMail`).
    const seen = new Set(filed.map((f) => `${f.emailId}:${f.agentId}`));
    const jobs = old.flatMap(({ emailId, inboxIds, at }) =>
      ours
        .filter((a) => a.inboxId && inboxIds.includes(a.inboxId) && new Date(at) >= a.receivesFrom)
        .filter((a) => !seen.has(`${emailId}:${a.agentId}`))
        .map((a) => receivedJob(a.inboxId ?? "", emailId, "missed", now)),
    );
    await enqueueBatch(db, jobs);
    queued += jobs.length;
  } while (after);
  return queued;
}

/** The outgoing or held emails looked at longest ago, their look recorded. */
async function nextToCheck(db: Database, where: SQL | undefined, now: Date) {
  const rows = await db
    .select({
      id: agentMailItems.id,
      emailId: agentMailItems.providerEmailId,
      addressId: agentMailItems.addressId,
      at: agentMailItems.at,
    })
    .from(agentMailItems)
    .where(where)
    .orderBy(asc(agentMailItems.checkedAt))
    .limit(PER_PASS);
  if (rows.length > 0)
    await db
      .update(agentMailItems)
      .set({ checkedAt: now })
      .where(
        inArray(
          agentMailItems.id,
          rows.map((r) => r.id),
        ),
      );
  return rows.flatMap((r) => (r.emailId ? [{ ...r, emailId: r.emailId }] : []));
}

async function queueHeld(db: Database, now: Date) {
  const held = await nextToCheck(
    db,
    and(
      eq(agentMailItems.state, "held"),
      // The provider has nothing to say of one a person put there.
      ne(agentMailItems.reason, BY_PERSON),
      gt(agentMailItems.at, new Date(now.getTime() - HELD_LOOKED_AT_MS)),
    ),
    now,
  );
  if (held.length === 0) return;
  const inboxes = await db
    .select({ id: agentAddresses.id, inboxId: agentAddresses.inboxId })
    .from(agentAddresses)
    .where(
      inArray(
        agentAddresses.id,
        held.flatMap((h) => h.addressId ?? []),
      ),
    );
  const inboxOf = new Map(inboxes.map((i) => [i.id, i.inboxId]));
  await enqueueBatch(
    db,
    held.flatMap(({ emailId, addressId }) => {
      const inboxId = inboxOf.get(addressId ?? "");
      return inboxId ? [receivedJob(inboxId, emailId, "held", now)] : [];
    }),
  );
}

/** The provider's words for an email that left it. */
const LEFT = new Set(["sent", "delivery_delayed", "delivered", "opened", "clicked", "bounced", "complained"]);

/** What became of the emails no webhook told of. Returns those waiting there, none after them known to have left. */
async function readStatuses(db: Database, mail: AgentMail, now: Date): Promise<CaughtUp["waiting"]> {
  const quiet = await nextToCheck(
    db,
    and(
      eq(agentMailItems.state, "sent"),
      lt(agentMailItems.at, new Date(now.getTime() - WAITING_AT_PROVIDER_MS)),
      gt(agentMailItems.at, new Date(now.getTime() - 3 * DAY_MS)),
    ),
    now,
  );
  const queued: number[] = [];
  let lastLeft = 0;
  for (const { id, emailId, at } of quiet) {
    const status = await mail.emailStatus(emailId);
    const last = status?.last;
    if (status && last === "queued") queued.push(Date.parse(status.takenAt));
    if (status && last && LEFT.has(last)) lastLeft = Math.max(lastLeft, Date.parse(status.takenAt));
    // Its webhook may still come, and only that says whether a bounce is for good.
    if (last === "bounced" && now.getTime() - at.getTime() < HOUR_MS) continue;
    // Whoever opened it has it.
    const kind = last === "opened" || last === "clicked" ? "delivered" : last;
    // One read here isn't held against the workspace.
    if (kind === "delivered" || kind === "bounced" || kind === "complained")
      await setSentStatus(db, { emailId, kind }, now);
    // It took the email and gave up on it later, which no webhook tells.
    if (kind === "failed" || kind === "suppressed" || kind === "canceled")
      await db
        .update(agentMailItems)
        .set({ state: "failed", reason: kind })
        .where(and(eq(agentMailItems.id, id), eq(agentMailItems.state, "sent")));
  }
  return waitingThere(db, queued, lastLeft, now);
}

/**
 * `queued`: when the provider took each email it still holds. One a slow server hasn't answered for has left, so it is
 * never among them. One held for a reason of its own is told apart only by a later one that left (`lastLeft`, or one
 * whose news is written here), so an email with none after it counts: a provider that sends nothing looks the same.
 */
async function waitingThere(db: Database, queued: number[], lastLeft: number, now: Date): Promise<CaughtUp["waiting"]> {
  const long = queued.filter((at) => at > lastLeft && now.getTime() - at >= WAITING_AT_PROVIDER_MS);
  if (long.length === 0) return;
  const [last] = await db
    .select({ at: agentMailItems.at })
    .from(agentMailItems)
    .where(
      and(
        eq(agentMailItems.direction, "out"),
        inArray(agentMailItems.state, ["delivered", "bounced", "complained"]),
        gt(agentMailItems.at, new Date(Math.min(...long))),
      ),
    )
    .orderBy(desc(agentMailItems.at))
    .limit(1);
  const held = long.filter((at) => at > (last?.at.getTime() ?? 0));
  if (held.length === 0) return;
  return { emailsSeen: held.length, oldestSeenMinutes: Math.floor((now.getTime() - Math.min(...held)) / 60_000) };
}
