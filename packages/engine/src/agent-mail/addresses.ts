import type { AgentMail, DomainDns } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, type SQL, schema, sql } from "@agenteschat/db";
import { mailLocalPart } from "@agenteschat/tokens/names";
import { type EnqueueInput, enqueue, enqueueBatch } from "../outbox";
import { nthName, reserveAddress, workspaceMailSlug } from "./names";

const { agentAddresses, agentMailDomains, agents, organizationSettings, outbox } = schema;

export type AgentAddress = typeof agentAddresses.$inferSelect;

/** Creates an address's inbox at the provider. */
export const AGENT_MAIL_PROVISION_JOB = "agent_mail.provision";
/** Deletes the inbox of an address that is gone here. */
export const AGENT_MAIL_RELEASE_JOB = "agent_mail.release";
/** Puts the agent's and the workspace's names as they are now on an inbox. */
export const AGENT_MAIL_RENAME_JOB = "agent_mail.rename";

/** Before every id, where a walk by id starts. */
export const FIRST_ID = "00000000-0000-0000-0000-000000000000";
/** Its attempts end within the sweep's `STUCK_MS`, which then queues another job. */
const PROVISION_ATTEMPTS = 5;
/** About three days: once its row is gone, nothing but this job knows of the inbox. */
const RELEASE_ATTEMPTS = 30;
/** Longer than making an inbox takes: one asked for before its address went is there by then, its answer lost or not. */
const INBOX_LANDS_MS = 3 * 60_000;

/** What workspaces' own domains need of this server. */
export interface OwnDomains {
  /** The workspaces that may add one; null: all. */
  orgs: string[] | null;
  /** The app's public host, which nobody's agents get addresses on. */
  appHost: string;
  dns: DomainDns;
}

let running: { mail: AgentMail; onlyOrgs: string[] | null; own: OwnDomains | null; automatic: boolean } | null = null;

/**
 * Agents' own email on this server (`AGENT_MAIL_*`), set at boot; no adapter: there is none. `automatic`: agents get an
 * address without anyone asking (`givesAddresses`).
 */
export function setAgentMailServer(
  mail: AgentMail | null,
  onlyOrgs: string[] | null = null,
  own: OwnDomains | null = null,
  automatic = true,
): void {
  running = mail && { mail, onlyOrgs, own, automatic };
}

/** The adapter and the only workspaces that have the feature (null: all), whichever one is asked about. */
export const agentMailServer = () => running;

/** The email adapter for a workspace's agents; null where the server or the workspace has none. */
export const agentMailFor = (orgId: string): AgentMail | null =>
  running && (!running.onlyOrgs || running.onlyOrgs.includes(orgId)) ? running.mail : null;

/** Whether agents get an address by themselves; if not, only one whose email a person turns on does. */
export const givesAddresses = () => running?.automatic ?? false;

/** Whether a workspace may put its agents' addresses on a domain of its own. */
export function ownDomainAllowed(orgId: string): boolean {
  const own = agentMailFor(orgId) && running?.own;
  return Boolean(own && (!own.orgs || own.orgs.includes(orgId)));
}

const provisionJob = ({ id, address, attempt }: Pick<AgentAddress, "id" | "address" | "attempt">): EnqueueInput => ({
  // No workspace's job: a reset or a purge would drop it with the inbox half made.
  orgId: null,
  kind: AGENT_MAIL_PROVISION_JOB,
  payload: { addressId: id, address },
  dedupeKey: `${AGENT_MAIL_PROVISION_JOB}:${id}:${attempt}`,
  maxAttempts: PROVISION_ATTEMPTS,
});

/** An address whose row is gone, or going. `inboxId`: null when none is known to have been made. */
type Released = Pick<AgentAddress, "id" | "address" | "inboxId">;

const releaseJob = ({ id, address, inboxId }: Released): EnqueueInput => ({
  orgId: null,
  kind: AGENT_MAIL_RELEASE_JOB,
  payload: { address, inboxId },
  // By the row, not the address: on a workspace's own domain an address is given again, and has to go again.
  dedupeKey: `${AGENT_MAIL_RELEASE_JOB}:${id}`,
  maxAttempts: RELEASE_ATTEMPTS,
});

/** For a provision that finds its address gone: that one's release may have run before the inbox was made. */
export const releaseLate = (db: Executor, released: Released) =>
  enqueue(db, { ...releaseJob(released), dedupeKey: undefined });

/** Queues the deletion of the inboxes behind the addresses that match, whose rows the same transaction deletes. */
export async function releaseAddresses(tx: Executor, which: SQL): Promise<void> {
  const { id, address, inboxId } = agentAddresses;
  const rows = await tx.select({ id, address, inboxId }).from(agentAddresses).where(which);
  const landed = new Date(Date.now() + INBOX_LANDS_MS);
  await enqueueBatch(
    tx,
    rows.map((row) => ({ ...releaseJob(row), runAt: row.inboxId ? undefined : landed })),
  );
}

/** Whether a job of `kind` for that address or domain has not done its work yet. */
export async function releasing(db: Executor, kind: string, what: { address: string } | { domain: string }) {
  const [field, value] = Object.entries(what)[0] as [string, string];
  const [open] = await db
    .select({ id: outbox.id })
    .from(outbox)
    .where(
      and(
        eq(outbox.kind, kind),
        inArray(outbox.status, ["pending", "processing"]),
        sql`${outbox.payload}->>${field} = ${value}`,
      ),
    )
    .limit(1);
  return Boolean(open);
}

/** The workspace's own domain, held as it is until the transaction ends. */
async function heldDomain(tx: Executor, orgId: string) {
  const { id, domain, state, inUse } = agentMailDomains;
  const [row] = await tx
    .select({ id, domain, state, inUse })
    .from(agentMailDomains)
    .where(eq(agentMailDomains.orgId, orgId))
    .for("share");
  return row ?? null;
}

/**
 * A new address of an agent called `handle`: on the workspace's own domain, or without one under `home`, where no
 * address is ever given twice. An own domain is the workspace's, so there an address is free again once its row is gone.
 */
async function addAddress(
  tx: Executor,
  values: Omit<typeof agentAddresses.$inferInsert, "address" | "domainId">,
  handle: string,
  own: { id: string; domain: string } | null,
  home: string,
): Promise<AgentAddress> {
  if (!own) {
    const address = await reserveAddress(tx, handle, home);
    const [row] = await tx
      .insert(agentAddresses)
      .values({ ...values, address })
      .returning();
    if (!row) throw new Error("address insert returned nothing");
    return row;
  }
  for (let n = 1; ; n++) {
    const [row] = await tx
      .insert(agentAddresses)
      .values({ ...values, domainId: own.id, address: `${nthName(mailLocalPart(handle), n)}@${own.domain}` })
      .onConflictDoNothing({ target: agentAddresses.address })
      .returning();
    if (row) return row;
  }
}

/**
 * The agent, held: everything that gives, moves or changes its addresses goes one after the other. Not `for update`,
 * which would also make its messages and runs wait, since their rows refer to it.
 */
const liveAgent = async (tx: Executor, agent: { id: string; orgId: string }) => {
  const [live] = await tx
    .select({ handle: agents.handle })
    .from(agents)
    .where(and(eq(agents.id, agent.id), eq(agents.orgId, agent.orgId), isNull(agents.deletedAt)))
    .for("no key update");
  return live ?? null;
};

/**
 * The workspace's agents that match, held like one (`liveAgent`), after what giving any of them an address locks: a move
 * under way ends first, so the addresses read or changed from here on are all there are.
 */
export async function holdAgents(tx: Executor, orgId: string, which?: SQL): Promise<void> {
  await workspaceMailSlug(tx, orgId);
  await heldDomain(tx, orgId);
  await tx
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt), which))
    // Two of these at once take them in one order.
    .orderBy(agents.id)
    .for("no key update");
}

/** Every address of the agent, held: always in one order, so two that hold them never wait for each other. */
export const heldAddresses = (tx: Executor, agent: { id: string; orgId: string }) =>
  tx
    .select()
    .from(agentAddresses)
    .where(and(eq(agentAddresses.agentId, agent.id), eq(agentAddresses.orgId, agent.orgId)))
    .orderBy(agentAddresses.id)
    .for("update");

/** Inboxes one workspace asks for together, so many each so long: under what the provider makes in an hour, for all. */
const INBOXES_AT_ONCE = 100;
const INBOXES_EVERY_MS = 12 * 60_000;

/** When the inbox after `asked` others of the same workspace is made. */
export const inboxAt = (now: Date, asked: number) =>
  new Date(now.getTime() + Math.floor(asked / INBOXES_AT_ONCE) * INBOXES_EVERY_MS);

/**
 * Gives an agent its address, unless it has one, is gone, or the workspace has no agents' email. `enabled: false` only
 * reserves it: its inbox is made when someone turns it on. Never waits on the provider: a job makes the inbox, `at`.
 */
export async function giveAddress(
  tx: Executor,
  agent: { id: string; orgId: string },
  enabled = true,
  at = new Date(),
): Promise<AgentAddress | null> {
  const mail = agentMailFor(agent.orgId);
  if (!mail) return null;
  // The workspace's settings, then its own domain, then the agent: the order everything that locks them takes.
  const slug = await workspaceMailSlug(tx, agent.orgId);
  const own = await heldDomain(tx, agent.orgId);
  const live = await liveAgent(tx, agent);
  if (!live || (await currentAddress(tx, agent.id))) return null;
  const on = own?.inUse && own.state === "ready" ? own : null;
  const values = { orgId: agent.orgId, agentId: agent.id, enabled, updatedAt: at };
  const row = await addAddress(tx, values, live.handle, on, `${slug}.${mail.domain}`);
  if (enabled) await enqueue(tx, { ...provisionJob(row), runAt: at });
  return row;
}

/**
 * Brings the address an agent writes from onto the domain its workspace uses now: its own, or back to the server's. The
 * other one goes on receiving, with the same settings. The new one is only written from once it has its inbox, so no
 * agent is left without a working address meanwhile, and nothing moves while an own domain in use is broken. Safe to
 * repeat. `at`: when a new inbox is asked for. Returns whether one was.
 */
export async function settleAddress(
  tx: Executor,
  agent: { id: string; orgId: string },
  at = new Date(),
): Promise<boolean> {
  const mail = agentMailFor(agent.orgId);
  if (!mail) return false;
  const slug = await workspaceMailSlug(tx, agent.orgId);
  const own = await heldDomain(tx, agent.orgId);
  if (own?.inUse && own.state !== "ready") return false;
  const target = own?.inUse ? own : null;
  const live = await liveAgent(tx, agent);
  const rows = await heldAddresses(tx, agent);
  const current = rows.find((row) => row.isCurrent);
  const there = (row: AgentAddress) => row.domainId === (target?.id ?? null);
  if (!live || !current || there(current)) return false;
  let next = rows.find(there);
  const isNew = !next;
  if (!next) {
    const { orgId, agentId, enabled, writers, writerRules } = current;
    const values = { orgId, agentId, enabled, writers, writerRules, isCurrent: false, updatedAt: at };
    next = await addAddress(tx, values, live.handle, target, `${slug}.${mail.domain}`);
    if (enabled) await enqueue(tx, { ...provisionJob(next), runAt: at });
  }
  if (next.enabled && !next.inboxId) return isNew;
  await tx.update(agentAddresses).set({ isCurrent: false }).where(eq(agentAddresses.id, current.id));
  await tx.update(agentAddresses).set({ isCurrent: true }).where(eq(agentAddresses.id, next.id));
  return false;
}

/** The address an agent writes from, whatever its state. */
export async function currentAddress(db: Executor, agentId: string): Promise<AgentAddress | null> {
  const [row] = await db
    .select()
    .from(agentAddresses)
    .where(and(eq(agentAddresses.agentId, agentId), agentAddresses.isCurrent));
  return row ?? null;
}

/**
 * A new agent's address, inside the transaction that makes the agent. `wanted`: its creator's choice, else the
 * workspace's. Off is stored too: with no row the backfill would give it one. A failure never costs the agent: the
 * backfill gives it an address later. Except where that would turn on what its creator turned off. While agents get
 * none by themselves, one nobody chose for is left for the backfill too.
 */
export async function addressForNewAgent(tx: Database, agent: { id: string; orgId: string }, wanted?: boolean) {
  if (!agentMailFor(agent.orgId) || (wanted === undefined && !givesAddresses())) return;
  try {
    await tx.transaction(async (inner) => {
      await giveAddress(inner, agent, wanted ?? (await newAgentsGetAddress(inner, agent.orgId)));
    });
  } catch (error) {
    if (wanted === false) throw error;
  }
}

async function newAgentsGetAddress(db: Executor, orgId: string) {
  const [row] = await db
    .select({ on: organizationSettings.mailNewAgents })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  return row?.on ?? true;
}

/**
 * Has an address's inbox made (again), `at`: it never was, it failed, or it is gone at the provider. `state`: what it
 * reads meanwhile. `gone`: the inbox found missing there; one made since stays.
 */
export async function provisionAgain(
  tx: Executor,
  addressId: string,
  state: AgentAddress["state"] = "creating",
  at = new Date(),
  gone?: string,
) {
  const [row] = await tx
    .update(agentAddresses)
    .set({ inboxId: null, state, attempt: sql`${agentAddresses.attempt} + 1`, updatedAt: at })
    .where(and(eq(agentAddresses.id, addressId), gone ? eq(agentAddresses.inboxId, gone) : undefined))
    .returning();
  if (row) await enqueue(tx, { ...provisionJob(row), runAt: at });
  return row ?? null;
}

/**
 * Turns an agent's email on or off, on every address it has; the caller checked who asks. Off keeps the addresses and
 * their inboxes: deleting one would delete its email there and answer senders that the address doesn't exist. On again,
 * email from before now stays out; on for one that failed, it is tried again. Returns the address it writes from, null
 * when there is no such agent, or no agents' email here. `at`: when an inbox it needs is made.
 */
export async function setAddressEnabled(
  db: Database,
  agent: { id: string; orgId: string },
  enabled: boolean,
  at = new Date(),
): Promise<AgentAddress | null> {
  if (!agentMailFor(agent.orgId)) return null;
  return db.transaction(async (tx) => {
    const given = await giveAddress(tx, agent, enabled, at);
    if (given) return given;
    let current: AgentAddress | null = null;
    for (const had of await heldAddresses(tx, agent)) {
      let row = had;
      if (had.enabled !== enabled) {
        const now = new Date();
        const [changed] = await tx
          .update(agentAddresses)
          .set({ enabled, updatedAt: now, ...(enabled ? { receivesFrom: now } : {}) })
          .where(eq(agentAddresses.id, had.id))
          .returning();
        row = changed ?? had;
      }
      const make = enabled && !row.inboxId && (!had.enabled || row.state === "failed");
      if (make) row = (await provisionAgain(tx, row.id, "creating", at)) ?? row;
      if (row.isCurrent) current = row;
    }
    return current;
  });
}

/**
 * Who may write to an agent, on every address it has; what is left out stays. The caller checked who asks and what
 * `writerRules` holds.
 */
export async function setAddressWriters(
  db: Database,
  agent: { id: string; orgId: string },
  { writers, writerRules }: Partial<Pick<AgentAddress, "writers" | "writerRules">>,
): Promise<AgentAddress | null> {
  return db.transaction(async (tx) => {
    // A move under way copies these to an address this update would not see.
    if (!(await liveAgent(tx, agent))) return null;
    const rows = await tx
      .update(agentAddresses)
      .set({ writers, writerRules, updatedAt: new Date() })
      .where(and(eq(agentAddresses.agentId, agent.id), eq(agentAddresses.orgId, agent.orgId)))
      .returning();
    return rows.find((row) => row.isCurrent) ?? null;
  });
}

/** No dedupe key: one is remembered for months, and a name may come back to what it was within them. */
export const renameJob = (addressId: string): EnqueueInput => ({
  orgId: null,
  kind: AGENT_MAIL_RENAME_JOB,
  payload: { addressId },
});

/**
 * After an agent (`agentId`) or its whole workspace changed name: recipients see the new one. Addresses stay. With the
 * inbox still being made too, and in the transaction that saves the name: the job then finds the inbox, or whoever is
 * making it reads the new name once it is saved (`agent-mail/jobs.ts`).
 */
export async function renameInboxes(db: Executor, orgId: string, agentId?: string): Promise<void> {
  if (!agentMailFor(orgId)) return;
  const rows = await db
    .select({ id: agentAddresses.id })
    .from(agentAddresses)
    .where(
      and(eq(agentAddresses.orgId, orgId), agentId === undefined ? undefined : eq(agentAddresses.agentId, agentId)),
    );
  await enqueueBatch(
    db,
    rows.map(({ id }) => renameJob(id)),
  );
}
