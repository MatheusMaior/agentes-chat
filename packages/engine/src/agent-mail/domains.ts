import { randomBytes } from "node:crypto";
import { domainToASCII } from "node:url";
import {
  type AgentMail,
  type AgentMailDomain,
  AgentMailError,
  isUnderDomain,
  MailAuthError,
  siteDomain,
} from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  type Executor,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { type AuditEntry, recordAudit } from "../audit";
import { ConflictError, NotFoundError, TooManyError, ValidationError } from "../errors";
import { adminsOf } from "../notification-producers";
import { type NotificationDeps, notify, resolveNotifications } from "../notifications";
import { requirePermission } from "../organizations";
import { enqueue } from "../outbox";
import {
  type AgentAddress,
  agentMailFor,
  agentMailServer,
  FIRST_ID,
  holdAgents,
  inboxAt,
  type OwnDomains,
  ownDomainAllowed,
  releaseAddresses,
  releasing,
  settleAddress,
} from "./addresses";
import { lockWorkspaceMail } from "./limits";
import { rememberName, workspaceMailSlug } from "./names";

/**
 * A workspace's own domain for its agents' addresses (ADR 0333). DNS alone says who has one. Its row waits (`pending`),
 * giving no right and keeping nobody out, until every record is there; from the moment a second workspace asks for the
 * name, one of those records is a code only that workspace was shown.
 */

const { agentAddresses, agentMailDomains, agentMailItems, agentMailThreads, agents, auditLog } = schema;

type DomainRow = typeof agentMailDomains.$inferSelect;
type DomainRecord = NonNullable<DomainRow["records"]>[number];

/** Looks at one domain: at the provider and in DNS. */
export const AGENT_MAIL_DOMAIN_JOB = "agent_mail.domain";
/** Deletes a domain nobody here has any more at the provider. */
export const AGENT_MAIL_DOMAIN_RELEASE_JOB = "agent_mail.domain_release";
/** Brings a workspace's agents onto the domain it uses. */
export const AGENT_MAIL_MOVE_JOB = "agent_mail.move";
/** Tells who configures the workspace that its domain broke, or that this is over: `{ domainId, domain, since }`. */
export const AGENT_MAIL_DOMAIN_NEWS_JOB = "agent_mail.domain_news";

const MINUTE_MS = 60_000;
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
/** The provider deletes a domain it never verified after this, and gives other records when it is added again. */
const PENDING_MS = 3 * DAY_MS;
/** Checked every minute at first, while whoever adds the records waits for them. */
const EAGER_MS = 10 * MINUTE_MS;
/** One look at the provider in this long for a workspace, however often it asks. */
const CHECK_EVERY_MS = 10_000;
/** Broken for this long, a domain is let go: whoever has it now may be somebody else. */
const GIVEN_UP_MS = 30 * DAY_MS;
const ADDED_PER_DAY = 5;
/** Labels a name may have under its site: each is one more DNS lookup, and the person picks the name. */
const LABELS_UNDER_SITE = 4;
const DUE_PER_TURN = 50;
const AGENTS_PER_PAGE = 100;
/** About three days, like an inbox's. */
const RELEASE_ATTEMPTS = 30;

const AUDIT_ACTION = "workspace.email_domain_changed";
const HELD = ["ready", "broken"] as const;
/** Mailboxes for anyone: by the name before the suffix, so `yahoo.co.uk` too. */
const PUBLIC_MAIL =
  /^(gmail|googlemail|outlook|hotmail|live|msn|icloud|me|mac|yahoo|ymail|aol|gmx|proton|protonmail|zoho|yandex|mail|qq|163|126)\./;

export interface OwnDomainRecord extends DomainRecord {
  /** `name` as most DNS providers want it typed: without the zone it is in, `@` for the zone itself. */
  host: string;
}

export interface OwnDomain {
  domain: string;
  state: DomainRow["state"];
  inUse: boolean;
  /** Agents whose address is still on its way to where the workspace wants it. */
  moving: number;
  zone: string;
  /** The zone's name servers, as of the last look that got an answer: they tell where it is managed. */
  nameServers: string[] | null;
  /**
   * Null while the provider doesn't have the domain. On a `ready` or `broken` one that is for good, whatever its DNS
   * has: it has to be removed and added again, which gives other records.
   */
  records: OwnDomainRecord[] | null;
  checkedAt: Date | null;
  /** When a pending one is given up. */
  expiresAt: Date | null;
  /** Its records were all there once: an `expired` one was in use and let go, not never finished. */
  wasReady: boolean;
}

/** Whether emails from an address wait: it is on an own domain whose records are gone. Receiving goes on. */
export async function sendingWaits(db: Executor, address: Pick<AgentAddress, "domainId">): Promise<boolean> {
  if (!address.domainId) return false;
  const [row] = await db
    .select({ state: agentMailDomains.state })
    .from(agentMailDomains)
    .where(eq(agentMailDomains.id, address.domainId));
  return row?.state !== "ready";
}

const GONE = "gone:";
/**
 * Whether the provider has none of a conversation, so nobody can answer in it: its address was on a domain that was
 * removed, or its one email never left (`failSends`). What was said stays, and a new email starts another.
 */
export const isGoneThread = (thread: { providerThreadId: string }) => thread.providerThreadId.startsWith(GONE);

/**
 * Says of the emails `which` names (as `i`) that are still on their way that they won't leave. A new one gets a
 * conversation of its own, under its id: a person finds it in Sent, as one that failed.
 */
export const failSends = (tx: Executor, which: SQL, reason: string) =>
  tx.execute(sql`with failed as (
      update ${agentMailItems} i set state = 'failed', reason = ${reason},
        thread_id = coalesce(i.thread_id, case when i.address_id is not null then i.id end)
      where i.state = 'sending' and ${which} returning i.*)
    insert into ${agentMailThreads}
      (id, org_id, agent_id, address_id, provider_thread_id, participants, subject, counterpart, outsider, last_at)
    select id, org_id, agent_id, address_id, ${GONE}::text || id::text, to_addresses || cc_addresses, subject, to_addresses[1],
      not internal, at from failed where thread_id = id`);

const off = () => new NotFoundError("Agents have no email of their own here", "agent_mail.off");
const invalid = () => new ValidationError("That isn't a domain you can use here", "agent_mail.domain_invalid");
/** Never says who has it, or whether anybody here does. */
const taken = () => new ConflictError("That domain is already in use", "agent_mail.domain_taken");

const domainRow = async (db: Executor, orgId: string) =>
  (await db.select().from(agentMailDomains).where(eq(agentMailDomains.orgId, orgId)))[0] ?? null;

/** Two transactions about one name go one after the other. */
const lockName = (tx: Executor, domain: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agent_mail_domain:${domain}`}))`);

/** What a person typed as a domain, as DNS has it; null for what is none, or belongs to everyone. */
function domainName(typed: string): string | null {
  const host = typed
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/[/?#].*$/s, "")
    .replace(/^@/, "")
    .replace(/\.$/, "");
  const name = domainToASCII(host).toLowerCase();
  const labels = name.split(".");
  if (!labels.every((label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  const site = siteDomain(name);
  if (!site || PUBLIC_MAIL.test(site) || labels.length - site.split(".").length > LABELS_UNDER_SITE) return null;
  return name;
}

/** `typed` as a domain a workspace here may ask for; throws for one it may not. */
function ownable(typed: string, { mail, own }: { mail: AgentMail; own: OwnDomains }): string {
  const domain = domainName(typed);
  const ours = [mail.domain, own.appHost];
  if (!domain || ours.some((name) => isUnderDomain(domain, name) || isUnderDomain(name, domain))) throw invalid();
  return domain;
}

/** Refuses a domain whose email goes somewhere else. No answer is no reason to: `look` asks before it is ready. */
async function refuseElsewhere(domain: string, { mail, own }: { mail: AgentMail; own: OwnDomains }): Promise<void> {
  const [mx, home] = await Promise.all([own.dns.mx(domain).catch(() => []), mail.receivingMx().catch(() => null)]);
  if (!home || !mx.some((r) => r.host && r.host !== home.host)) return;
  const suggestion = `agents.${domain}`;
  throw new ConflictError(
    `Email for ${domain} already goes somewhere else: use a name under it, such as ${suggestion}`,
    "agent_mail.domain_has_email",
    { suggestion },
  );
}

/** What `addOwnDomain` with `later` leaves out, for its caller to ask before the transaction: it waits on the network. */
export async function checkNewDomain(typed: string): Promise<void> {
  const server = agentMailServer();
  if (!server?.own) throw off();
  const { mail, own } = server;
  await refuseElsewhere(ownable(typed, { mail, own }), { mail, own });
}

/**
 * The zone a name is managed in: the closest name up that has name servers, else its registrable domain, whose name
 * servers nobody told then.
 */
async function zoneOf(own: OwnDomains, name: string): Promise<{ zone: string; nameServers: string[] | null }> {
  const site = siteDomain(name) ?? name;
  const labels = name.split(".");
  const up = labels.slice(site.split(".").length - 1).map((_, n) => labels.slice(n).join("."));
  const servers = await Promise.all(up.map((zone) => own.dns.ns(zone).catch(() => [])));
  const n = servers.findIndex((hosts) => hosts.length > 0);
  return { zone: up[n] ?? site, nameServers: servers[n] ?? null };
}

/** The proof's record; `found` as of the last look. */
const proofRecord = (row: DomainRow): DomainRecord => ({
  type: "TXT",
  name: `_agentes.${row.domain}`,
  value: `agentes-verify=${row.proof}`,
  priority: null,
  purpose: "proof",
  optional: false,
  found: row.proofFound,
});

/** What a person has to add, from what the provider asks for and where email for it goes. */
const recordsOf = (
  domain: string,
  provider: AgentMailDomain,
  mx: { host: string; priority: number },
  seen: Pick<DomainRecord, "found" | "conflict">,
): DomainRecord[] => [
  ...provider.records.filter((r) => r.purpose !== "receive").map((r) => ({ ...r, optional: r.purpose === "policy" })),
  // The provider lists it only once receiving is on, and the person adds every record in one go.
  {
    type: "MX",
    name: domain,
    value: mx.host,
    priority: mx.priority,
    purpose: "receive",
    optional: false,
    ...seen,
  },
];

async function view(db: Executor, row: DomainRow): Promise<OwnDomain> {
  const records = row.records && [...row.records, ...(row.needsProof ? [proofRecord(row)] : [])];
  return {
    domain: row.domain,
    state: row.state,
    inUse: row.inUse,
    // While it is broken nobody moves, so nobody is on the way.
    moving: row.inUse && row.state !== "ready" ? 0 : await db.$count(...unsettled(row.orgId, row)),
    zone: row.zone,
    nameServers: row.nameServers,
    records:
      records?.map((r) => ({
        ...r,
        host: r.name === row.zone ? "@" : r.name.slice(0, -row.zone.length - 1),
      })) ?? null,
    checkedAt: row.checkedAt,
    expiresAt: row.state === "pending" ? row.expiresAt : null,
    wasReady: row.readyAt !== null,
  };
}

/** The current addresses of a workspace's agents that are not on the domain it uses now (`row`; null: the server's). */
function unsettled(orgId: string, row: Pick<DomainRow, "id" | "inUse"> | null) {
  return [
    agentAddresses,
    and(
      eq(agentAddresses.orgId, orgId),
      agentAddresses.isCurrent,
      sql`${agentAddresses.domainId} is distinct from ${row?.inUse ? row.id : null}::uuid`,
      sql`exists (select 1 from ${agents} where ${agents.id} = ${agentAddresses.agentId} and ${agents.deletedAt} is null)`,
    ),
  ] as const;
}

async function configurable(db: Executor, userId: string, orgId: string) {
  await requirePermission(db, userId, orgId, "configure");
  if (!agentMailFor(orgId)) throw off();
}

const byPerson = (id: string) => ({ type: "person" as const, id });

const audited = (tx: Executor, orgId: string, actor: AuditEntry["actor"], op: string, domain: string) =>
  recordAudit(tx, {
    orgId,
    actor,
    action: AUDIT_ACTION,
    target: { type: "organization", id: orgId },
    details: { op, domain },
  });

/** The workspace's own domain, with the DNS records it needs; null without one. */
export async function getOwnDomain(db: Database, userId: string, orgId: string): Promise<OwnDomain | null> {
  await configurable(db, userId, orgId);
  const row = await domainRow(db, orgId);
  return row && view(db, row);
}

/**
 * Asks for a domain, or starts one that expired again. It gives no right to it: the records it answers with have to be
 * in its DNS first. Refused where the name is another workspace's, or its email already goes somewhere else.
 * `later`: a job asks the provider, for a caller inside a transaction, which could still be rolled back and holds a
 * connection: nothing is asked over the network then (`checkNewDomain`).
 */
export async function addOwnDomain(
  db: Database,
  userId: string,
  orgId: string,
  typed: string,
  { later = false } = {},
): Promise<OwnDomain> {
  await configurable(db, userId, orgId);
  const server = agentMailServer();
  if (!server?.own || !ownDomainAllowed(orgId)) throw off();
  const { mail, own } = server;
  const domain = ownable(typed, { mail, own });
  const had = await domainRow(db, orgId);
  if (had && had.domain !== domain) {
    throw new ConflictError("Remove the domain you have first", "agent_mail.domain_exists", { domain: had.domain });
  }
  if (had && had.state !== "expired") return view(db, had);
  if (await holder(db, domain)) throw taken();
  await underDailyLimit(db, orgId);
  if (!later) await refuseElsewhere(domain, { mail, own });

  const row = await db.transaction(async (tx) => {
    await lockName(tx, domain);
    if (await holder(tx, domain)) throw taken();
    const now = new Date();
    const [other] = await tx
      .update(agentMailDomains)
      .set({ needsProof: true, nextCheckAt: now })
      .where(and(eq(agentMailDomains.domain, domain), ne(agentMailDomains.orgId, orgId)))
      .returning({ id: agentMailDomains.id });
    // Asked for before, even by one that gave up since: its records may still be in DNS.
    const isFirst = await rememberName(tx, `domain:${domain}`);
    const needsProof = Boolean(other) || (had ? had.needsProof : !isFirst);
    const start = {
      state: "pending" as const,
      needsProof,
      // Until `attach` has looked.
      zone: siteDomain(domain) ?? domain,
      nameServers: null,
      proofFound: false,
      readyAt: null,
      createdAt: now,
      // Counts as a look, so no other one asks the provider for the same name while this does.
      checkedAt: later ? null : now,
      expiresAt: new Date(now.getTime() + PENDING_MS),
      nextCheckAt: new Date(now.getTime() + MINUTE_MS),
    };
    const [made] = had
      ? await tx
          .update(agentMailDomains)
          .set(start)
          .where(and(eq(agentMailDomains.id, had.id), eq(agentMailDomains.state, "expired")))
          .returning()
      : await tx
          .insert(agentMailDomains)
          .values({ ...start, orgId, domain, proof: randomBytes(20).toString("hex"), createdBy: userId })
          .onConflictDoNothing({ target: agentMailDomains.orgId })
          .returning();
    if (made) await audited(tx, orgId, byPerson(userId), "added", domain);
    if (made && later) await enqueue(tx, checkJob(made.id));
    return made ?? null;
  });
  if (row && !later) {
    try {
      await attach(db, mail, own, row);
    } catch (error) {
      if (error instanceof ConflictError || error instanceof ValidationError) {
        await db
          .delete(agentMailDomains)
          .where(and(eq(agentMailDomains.id, row.id), eq(agentMailDomains.state, "pending")));
        throw error;
      }
      // The provider's trouble, not the person's: the sweep asks again, and reports what won't pass.
      if (!(error instanceof AgentMailError || error instanceof MailAuthError)) throw error;
    }
  }
  const now = await domainRow(db, orgId);
  // Removed while the provider was asked.
  if (!now) throw new NotFoundError("The domain was removed", "agent_mail.no_domain");
  return view(db, now);
}

async function holder(db: Executor, domain: string): Promise<boolean> {
  const [row] = await db
    .select({ id: agentMailDomains.id })
    .from(agentMailDomains)
    .where(and(eq(agentMailDomains.domain, domain), inArray(agentMailDomains.state, [...HELD])));
  return Boolean(row);
}

/** Counted from the audit log, which adding and removing over and over doesn't empty. */
async function underDailyLimit(db: Executor, orgId: string) {
  const added = await db.$count(
    auditLog,
    and(
      eq(auditLog.orgId, orgId),
      gt(auditLog.createdAt, new Date(Date.now() - DAY_MS)),
      eq(auditLog.action, AUDIT_ACTION),
      sql`${auditLog.details}->>'op' = 'added'`,
    ),
  );
  if (added >= ADDED_PER_DAY)
    throw new TooManyError("Too many domains today, try again tomorrow", "agent_mail.domain_limit");
}

/**
 * Has the provider know a pending domain, and keeps the records it wants. One domain there serves every workspace that
 * waits for the name; one that is there and that no row of ours asked for is somebody else's, never taken over.
 */
async function attach(db: Database, mail: AgentMail, own: OwnDomains, row: DomainRow): Promise<void> {
  const { domain } = row;
  const its = eq(agentMailDomains.id, row.id);
  const others = and(eq(agentMailDomains.domain, domain), ne(agentMailDomains.id, row.id), agentMailDomains.asked);
  const asked = async (which = others) => (await db.$count(agentMailDomains, which)) > 0;
  // An earlier one of ours is being deleted there, with its inboxes: the sweep comes back.
  if (!(await asked()) && (await releasing(db, AGENT_MAIL_DOMAIN_RELEASE_JOB, { domain }))) return;

  const refuse = async (error: Error) => {
    await db.update(agentMailDomains).set({ asked: false }).where(its);
    return error;
  };
  let provider: AgentMailDomain | null;
  // Whether it is there because of us. Vouched for only by an ask whose answer never came, someone else may have added it.
  let ours = true;
  const there = await mail.findDomain(domain);
  if (there) {
    // Read after the provider answered: whoever added it had said so here first.
    ours = await asked();
    const unsure = and(eq(agentMailDomains.domain, domain), isNotNull(agentMailDomains.providerId));
    if (!ours && !(await asked(or(unsure, and(its, agentMailDomains.asked))))) throw taken();
    provider = await mail.verifyDomain(there);
  } else {
    await db.update(agentMailDomains).set({ asked: true }).where(its);
    try {
      provider = await mail.addDomain(domain);
    } catch (error) {
      if (!(error instanceof AgentMailError) || error.retryable) throw error;
      if (error.code === "validation_error") throw await refuse(invalid());
      if (error.code !== "domain_exists") throw await refuse(error);
      // Another workspace's request got there first, or it is not ours at all.
      const since = (await asked()) ? await mail.findDomain(domain) : null;
      if (!since) throw await refuse(taken());
      provider = await mail.verifyDomain(since);
    }
  }
  if (!provider) return;
  const records = recordsOf(domain, provider, await mail.receivingMx(), { found: false });
  // One it verified, for another workspace that waits for the name, it keeps.
  const gone = provider.verified ? Number.POSITIVE_INFINITY : new Date(provider.createdAt).getTime() + PENDING_MS;
  const expiresAt = new Date(Math.min(row.expiresAt.getTime(), gone));
  const managed = await zoneOf(own, domain);
  const [kept] = await db
    .update(agentMailDomains)
    .set({
      providerId: provider.id,
      asked: ours,
      records,
      ...managed,
      expiresAt,
      ...(ours ? {} : { needsProof: true }),
    })
    .where(and(its, eq(agentMailDomains.state, "pending")))
    .returning({ id: agentMailDomains.id });
  if (!kept) await releaseDomain(db, { domain, providerId: provider.id, asked: ours });
}

/**
 * Queues the deletion of a domain at the provider, if it was ever asked for there. One that may be somebody else's goes
 * without its id: then only an unfinished one is deleted (`removeAtProvider`).
 */
async function releaseDomain(
  tx: Executor,
  { domain, providerId, asked }: Pick<DomainRow, "domain" | "providerId" | "asked">,
) {
  if (!asked && !providerId) return;
  await enqueue(tx, {
    // Outlives the workspace's rows.
    orgId: null,
    kind: AGENT_MAIL_DOMAIN_RELEASE_JOB,
    payload: { domain, providerId: asked ? providerId : null },
    maxAttempts: RELEASE_ATTEMPTS,
  });
}

/** The workspace's own domain goes at the provider too: for a transaction that deletes its row, after its addresses'. */
export async function releaseOwnDomain(tx: Executor, orgId: string): Promise<void> {
  const row = await domainRow(tx, orgId);
  if (row) await releaseDomain(tx, row);
}

/**
 * The job of `releaseDomain`. Nothing goes while another row of ours asked for the name or found it there
 * (`providerId`): they share it, and it would come back with other records than the ones that workspace was shown.
 */
export async function removeAtProvider(db: Database, domain: string, providerId: string | null): Promise<void> {
  const server = agentMailServer();
  if (!server) throw new AgentMailError("AGENT_MAIL_* is not set: this domain can't be deleted", true, "off");
  const shared = or(agentMailDomains.asked, isNotNull(agentMailDomains.providerId));
  if ((await db.$count(agentMailDomains, and(eq(agentMailDomains.domain, domain), shared))) > 0) return;
  if (providerId) return server.mail.removeDomain(providerId);
  // Asked for, and the answer never came. One that is verified was never waiting for this row: it is somebody's.
  const found = await server.mail.findDomain(domain);
  if (found && !(await server.mail.verifyDomain(found))?.verified) await server.mail.removeDomain(found);
}

const nextCheck = (row: DomainRow, now: Date) => {
  const eager = now.getTime() - row.createdAt.getTime() < EAGER_MS;
  const wait =
    row.state === "pending"
      ? eager
        ? MINUTE_MS
        : EAGER_MS
      : row.state === "broken" || row.failingSince
        ? HOUR_MS
        : DAY_MS;
  return new Date(now.getTime() + wait);
};

/** One try: the next look is a job of its own. */
const checkJob = (domainId: string) => ({
  orgId: null,
  kind: AGENT_MAIL_DOMAIN_JOB,
  payload: { domainId },
  maxAttempts: 1,
});

/** Queues a look at each domain that is due one. Returns how many. */
export async function queueDomainChecks(db: Database, now = new Date()): Promise<number> {
  const server = agentMailServer();
  if (!server?.own) return 0;
  const due = await db
    .select()
    .from(agentMailDomains)
    .where(
      and(
        ne(agentMailDomains.state, "expired"),
        lte(agentMailDomains.nextCheckAt, now),
        server.onlyOrgs ? inArray(agentMailDomains.orgId, server.onlyOrgs) : undefined,
      ),
    )
    .orderBy(asc(agentMailDomains.nextCheckAt))
    .limit(DUE_PER_TURN);
  for (const row of due) {
    await db.transaction(async (tx) => {
      await tx
        .update(agentMailDomains)
        .set({ nextCheckAt: nextCheck(row, now) })
        .where(eq(agentMailDomains.id, row.id));
      await enqueue(tx, checkJob(row.id));
    });
  }
  return due.length;
}

/** `Check now`, at most once in `CHECK_EVERY_MS`; sooner, it answers what the last look found. */
export async function checkOwnDomain(db: Database, userId: string, orgId: string): Promise<OwnDomain> {
  await configurable(db, userId, orgId);
  const row = await domainRow(db, orgId);
  if (!row) throw new NotFoundError("This workspace has no domain of its own", "agent_mail.no_domain");
  await checkDomain(db, row.id).catch((error) => {
    // The provider's trouble: the job reports it.
    if (!(error instanceof AgentMailError || error instanceof MailAuthError)) throw error;
  });
  return view(db, (await domainRow(db, orgId)) ?? row);
}

/** Looks at a domain at the provider and in DNS, and moves it on: `pending` to `ready`, `ready` to `broken`, back. */
export async function checkDomain(db: Database, id: string, now = new Date()): Promise<void> {
  const server = agentMailServer();
  if (!server?.own) return;
  const [row] = await db
    .update(agentMailDomains)
    .set({ checkedAt: now })
    .where(
      and(
        eq(agentMailDomains.id, id),
        ne(agentMailDomains.state, "expired"),
        or(
          isNull(agentMailDomains.checkedAt),
          lt(agentMailDomains.checkedAt, new Date(now.getTime() - CHECK_EVERY_MS)),
        ),
      ),
    )
    .returning();
  if (!row) return;
  try {
    await look(db, server.mail, server.own, row, now);
  } catch (error) {
    if (error instanceof ConflictError || error instanceof ValidationError) return expire(db, row);
    if (!(error instanceof AgentMailError && error.retryable)) throw error;
    const wait = Math.max(error.retryAfterMs ?? 0, nextCheck(row, now).getTime() - now.getTime());
    await db
      .update(agentMailDomains)
      .set({ nextCheckAt: new Date(now.getTime() + wait) })
      .where(eq(agentMailDomains.id, row.id));
  }
}

async function look(db: Database, mail: AgentMail, own: OwnDomains, row: DomainRow, now: Date): Promise<void> {
  const its = and(eq(agentMailDomains.id, row.id), eq(agentMailDomains.state, row.state));
  if (row.state === "pending" && now >= row.expiresAt) return expire(db, row);
  if (!row.providerId) return attach(db, mail, own, row);
  const provider = await mail.verifyDomain(row.providerId);
  if (!provider && row.state === "pending") {
    // Deleted there: the next look adds it again.
    await db.update(agentMailDomains).set({ providerId: null, records: null }).where(its);
    return;
  }
  let refused: AgentMailError | null = null;
  if (provider?.verified && !provider.receiving) {
    try {
      await mail.receiveOn(row.providerId);
      provider.receiving = true;
      // It lists the receiving record only from then on.
      provider.records = (await mail.verifyDomain(row.providerId))?.records ?? provider.records;
    } catch (error) {
      if (!(error instanceof AgentMailError) || error.retryable) throw error;
      // Not verified there any more, which the next look finds; anything else is thrown once what we saw is kept.
      if (error.code !== "validation_error") refused = error;
    }
  }
  const home = await mail.receivingMx();
  const proof = proofRecord(row);
  // Together, since each may take seconds and a person waits for both. Null: no answer, which is never read as missing.
  const [mx, proofs, servers] = await Promise.all([
    own.dns.mx(row.domain).catch(() => null),
    row.needsProof ? own.dns.txt(proof.name).catch((): string[] => []) : ([] as string[]),
    own.dns.ns(row.zone).catch((): string[] => []),
  ]);
  const nameServers = servers.length > 0 ? servers : row.nameServers;
  const best = mx?.filter((r) => r.priority === Math.min(...mx.map((m) => m.priority)));
  // "Nothing there" may be what a resolver here remembers from before the record was added, where the domain's own name
  // servers can't be reached: the provider looks from elsewhere.
  const seenThere = mx?.length === 0 && provider?.records.some((r) => r.purpose === "receive" && r.found);
  // Every one of the most wanted, since senders pick any of a tie.
  const receives = seenThere || (best ? best.length > 0 && best.every((r) => r.host === home.host) : null);
  const other = best?.find((r) => r.host !== home.host);
  const proofFound = proofs.includes(proof.value);
  const before = row.records?.find((r) => r.purpose === "receive");
  const seen =
    receives === null
      ? { found: before?.found ?? false, ...(before?.conflict ? { conflict: before.conflict } : {}) }
      : // A record that says "no email here" has no host.
        // Ours may be there beside another's: then only that one has to go.
        {
          found: Boolean(seenThere || mx?.some((r) => r.host === home.host)),
          ...(other ? { conflict: other.host || "." } : {}),
        };
  // One it lost or gave up it never verifies again, whatever its DNS has.
  const lost = !provider || (provider.failed && row.state !== "pending");
  const records = lost ? null : recordsOf(row.domain, provider, home, seen);
  const sends = Boolean(
    provider?.verified && provider.receiving && records?.every((r) => r.found || r.optional || r.purpose === "receive"),
  );
  const works = sends && receives === true;

  if (row.state === "pending") {
    if (works) return becomeReady(db, { ...row, records, proofFound, nameServers }, now);
    await db.update(agentMailDomains).set({ records, proofFound, nameServers }).where(its);
    if (refused) throw refused;
    return;
  }
  const failed = !sends || receives === false;
  const since = failed ? (row.failingSince ?? now) : row.failingSince;
  const failingMs = failed && since ? now.getTime() - since.getTime() : 0;
  // Not for what the server's own key was refused: that says nothing of whose the domain is.
  if (row.state === "broken" && !refused && failingMs >= GIVEN_UP_MS) return giveUp(db, row, now);
  const found = works
    ? { state: "ready" as const, failingSince: null, nextCheckAt: new Date(now.getTime() + DAY_MS) }
    : {
        ...(failingMs >= HOUR_MS ? { state: "broken" as const } : {}),
        failingSince: since,
        nextCheckAt: new Date(now.getTime() + HOUR_MS),
      };
  await db.transaction(async (tx) => {
    const [kept] = await tx
      .update(agentMailDomains)
      .set({ records, nameServers, ...found })
      .where(its)
      .returning();
    // Brings along an agent the last move missed, onto the domain or off it; nobody moves onto a broken one.
    if (kept && (works || !kept.inUse)) await queueMove(tx, row.orgId);
    if (kept && kept.state !== row.state) await queueNews(tx, kept);
  });
  if (refused) throw refused;
}

/** The one step that gives a workspace its domain: with the name locked, by what its row asks for at that moment. */
async function becomeReady(db: Database, looked: DomainRow, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await lockName(tx, looked.domain);
    const [row] = await tx
      .select()
      .from(agentMailDomains)
      .where(
        and(
          eq(agentMailDomains.id, looked.id),
          eq(agentMailDomains.state, "pending"),
          eq(agentMailDomains.providerId, looked.providerId ?? ""),
        ),
      )
      .for("update");
    if (!row) return;
    const { records, proofFound, nameServers } = looked;
    // Asked for by another workspace since we looked: the next look has the proof to look for.
    const ready = (!row.needsProof || proofFound) && !(await holder(tx, row.domain));
    await tx
      .update(agentMailDomains)
      .set({
        records,
        proofFound,
        nameServers,
        // With its proof there, it is this workspace's to delete too.
        ...(ready
          ? { state: "ready" as const, asked: true, readyAt: now, nextCheckAt: new Date(now.getTime() + DAY_MS) }
          : {}),
      })
      .where(eq(agentMailDomains.id, row.id));
    if (!ready) return;
    // One let go before and added again.
    await queueNews(tx, row);
    await tx
      .update(agentMailDomains)
      .set(EXPIRED)
      .where(and(eq(agentMailDomains.domain, row.domain), ne(agentMailDomains.id, row.id)));
  });
}

/** Its workspace may have lost the domain long ago: as when someone removes it, with its row left to say so. */
async function giveUp(db: Database, row: DomainRow, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const had = await domainToEnd(tx, row.orgId);
    // Back since we looked, or removed.
    if (had?.id !== row.id || had.state !== "broken" || !had.failingSince) return;
    await letGo(tx, had, now);
    await tx
      .update(agentMailDomains)
      .set({ ...EXPIRED, inUse: false, failingSince: null })
      .where(eq(agentMailDomains.id, had.id));
    await audited(tx, row.orgId, { type: "system", id: null }, "given_up", row.domain);
    await queueNews(tx, had);
  });
}

const EXPIRED = { state: "expired" as const, providerId: null, asked: false, records: null, proofFound: false };

async function expire(db: Database, row: DomainRow): Promise<void> {
  await db.transaction(async (tx) => {
    const waiting = and(eq(agentMailDomains.id, row.id), eq(agentMailDomains.state, "pending"));
    const [had] = await tx.select().from(agentMailDomains).where(waiting).for("update");
    if (!had) return;
    await tx.update(agentMailDomains).set(EXPIRED).where(waiting);
    await releaseDomain(tx, had);
  });
}

const queueMove = (tx: Executor, orgId: string) =>
  enqueue(tx, { orgId: null, kind: AGENT_MAIL_MOVE_JOB, payload: { orgId } });

const queueNews = (tx: Executor, { id, orgId, domain, failingSince }: DomainRow) =>
  enqueue(tx, {
    orgId,
    kind: AGENT_MAIL_DOMAIN_NEWS_JOB,
    payload: { domainId: id, domain, since: failingSince?.toISOString() ?? "" },
  });

/**
 * The job of `queueNews`: one notification when the domain breaks and one when it is let go, each in the other's place,
 * done once it works again or is removed. By what its row says now, since two of these may run in any order.
 */
export async function tellOfDomain(
  deps: NotificationDeps,
  orgId: string,
  { domainId, domain, since }: { domainId: string; domain: string; since: string },
): Promise<void> {
  const [row] = await deps.db
    .select({ state: agentMailDomains.state })
    .from(agentMailDomains)
    .where(eq(agentMailDomains.id, domainId));
  const reason = row?.state === "broken" ? "broken" : row?.state === "expired" ? "given_up" : null;
  const group = `mail_domain:${domainId}:`;
  if (reason !== "broken") await resolveNotifications(deps, orgId, { groupKeyPrefix: group });
  if (!reason || !since) return;
  await notify(deps, {
    orgId,
    userIds: await adminsOf(deps, orgId, "configure"),
    kind: "mail_domain",
    groupKey: `${group}${reason}:${since}`,
    source: {},
    latest: { reason, title: domain },
  });
}

/** Puts the agents' addresses on the domain, or back on the server's: a job moves them. */
export async function setOwnDomainInUse(
  db: Database,
  userId: string,
  orgId: string,
  inUse: boolean,
): Promise<OwnDomain> {
  await configurable(db, userId, orgId);
  const row = await db.transaction(async (tx) => {
    const [had] = await tx.select().from(agentMailDomains).where(eq(agentMailDomains.orgId, orgId)).for("update");
    if (!had) throw new NotFoundError("This workspace has no domain of its own", "agent_mail.no_domain");
    if (had.inUse === inUse) return had;
    if (inUse && had.state !== "ready") {
      throw new ConflictError("The domain's records are not all there yet", "agent_mail.domain_not_ready");
    }
    const [changed] = await tx
      .update(agentMailDomains)
      .set({ inUse })
      .where(eq(agentMailDomains.id, had.id))
      .returning();
    await audited(tx, orgId, byPerson(userId), inUse ? "used" : "stopped", had.domain);
    await queueMove(tx, orgId);
    return changed ?? had;
  });
  return view(db, row);
}

/** The job of `queueMove`: a transaction each, so nobody waits for a whole workspace. */
export async function moveAgents(db: Database, orgId: string, now = new Date()): Promise<void> {
  const row = await domainRow(db, orgId);
  const failures: unknown[] = [];
  let asked = 0;
  for (let after = FIRST_ID; ; ) {
    const [table, which] = unsettled(orgId, row);
    const page = await db
      .select({ id: agentAddresses.agentId })
      .from(table)
      .where(and(which, gt(agentAddresses.agentId, after)))
      .orderBy(asc(agentAddresses.agentId))
      .limit(AGENTS_PER_PAGE);
    for (const { id } of page) {
      const isAsked = await db
        .transaction((tx) => settleAddress(tx, { id, orgId }, inboxAt(now, asked)))
        .catch((error) => void failures.push(error));
      if (isAsked) asked++;
    }
    after = page.at(-1)?.id ?? after;
    if (page.length < AGENTS_PER_PAGE) break;
  }
  if (failures.length > 0) throw failures[0];
}

/**
 * The workspace's domain, held for a transaction that ends it, in the order `settleAddress` locks: settings, domain,
 * agents. Before them its email, so nothing is filed or sent meanwhile at an address that goes.
 */
async function domainToEnd(tx: Executor, orgId: string): Promise<DomainRow | null> {
  await lockWorkspaceMail(tx, orgId);
  await workspaceMailSlug(tx, orgId);
  const [row] = await tx.select().from(agentMailDomains).where(eq(agentMailDomains.orgId, orgId)).for("update");
  return row ?? null;
}

/**
 * Lets the domain go; its row is the caller's to end. Its agents are back on the server's own at once, and what they
 * said by email stays readable there, though nobody can go on with it (`isGoneThread`): the provider deletes the inboxes
 * with the domain.
 */
async function letGo(tx: Executor, row: DomainRow, now = new Date()): Promise<void> {
  await tx.update(agentMailDomains).set({ inUse: false }).where(eq(agentMailDomains.id, row.id));
  const its = eq(agentAddresses.domainId, row.id);
  const onIt = tx.select({ id: agentAddresses.agentId }).from(agentAddresses).where(its);
  await holdAgents(tx, row.orgId, inArray(agents.id, onIt));
  const homeless = await tx
    .select({ id: agentAddresses.agentId })
    .from(agentAddresses)
    .where(
      and(
        its,
        sql`not exists (select 1 from ${agentAddresses} home
          where home.agent_id = ${agentAddresses.agentId} and home.domain_id is null)`,
      ),
    );
  // ponytail: one transaction for them all; only an agent made while it was in use has an address to be given here.
  let asked = 0;
  for (const { id } of homeless) {
    if (await settleAddress(tx, { id, orgId: row.orgId }, inboxAt(now, asked))) asked++;
  }
  // Whoever's other address has no inbox yet writes from it all the same: this one is going.
  const left = tx.select({ id: agentAddresses.agentId }).from(agentAddresses).where(and(its, agentAddresses.isCurrent));
  const others = and(
    isNull(agentAddresses.domainId),
    inArray(
      agentAddresses.agentId,
      (await left).map((a) => a.id),
    ),
  );
  await tx.update(agentAddresses).set({ isCurrent: false }).where(its);
  await tx.update(agentAddresses).set({ isCurrent: true }).where(others);

  const back = sql`from ${agentAddresses} old join ${agentAddresses} home
    on home.agent_id = old.agent_id and home.domain_id is null where old.domain_id = ${row.id}`;
  // First: a conversation this makes goes to the other address with the rest.
  await failSends(
    tx,
    sql`i.address_id in (select old.id from ${agentAddresses} old where old.domain_id = ${row.id})`,
    "address_gone",
  );
  await tx.execute(sql`update ${agentMailThreads} t set address_id = home.id,
    provider_thread_id = ${GONE} || t.provider_thread_id ${back} and t.address_id = old.id`);
  // One email to both addresses of an agent is there once already; the other copy keeps its conversation alone.
  await tx.execute(sql`update ${agentMailItems} i set address_id = home.id ${back} and i.address_id = old.id
    and not exists (select 1 from ${agentMailItems} same
      where same.address_id = home.id and same.provider_email_id = i.provider_email_id)`);
  await releaseAddresses(tx, its);
  await tx.delete(agentAddresses).where(its);
  await releaseDomain(tx, row);
}

/** Removes the workspace's own domain (`letGo`). */
export async function removeOwnDomain(db: Database, userId: string, orgId: string): Promise<void> {
  await configurable(db, userId, orgId);
  await db.transaction(async (tx) => {
    const row = await domainToEnd(tx, orgId);
    if (!row) return;
    await letGo(tx, row);
    await tx.delete(agentMailDomains).where(eq(agentMailDomains.id, row.id));
    await audited(tx, orgId, byPerson(userId), "removed", row.domain);
    await queueNews(tx, row);
  });
}
