import { AgentMailError, MailAuthError, type PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, isNull, schema } from "@agenteschat/db";
import { publishAgentsChanged, publishListChanged } from "../events";
import type { ModelGateway } from "../gateway";
import type { NotificationDeps } from "../notifications";
import { BusyJobError, enqueue, type JobContext, type JobHandlers, type OutboxJob, PermanentJobError } from "../outbox";
import { claimSweep } from "../server-tasks";
import { openOrg } from "../standing";
import {
  AGENT_MAIL_PROVISION_JOB,
  AGENT_MAIL_RELEASE_JOB,
  AGENT_MAIL_RENAME_JOB,
  agentMailFor,
  agentMailServer,
  releaseLate,
  releasing,
  renameJob,
  settleAddress,
} from "./addresses";
import {
  AGENT_MAIL_DOMAIN_JOB,
  AGENT_MAIL_DOMAIN_NEWS_JOB,
  AGENT_MAIL_DOMAIN_RELEASE_JOB,
  AGENT_MAIL_MOVE_JOB,
  checkDomain,
  moveAgents,
  removeAtProvider,
  tellOfDomain,
} from "./domains";
import { AGENT_MAIL_RECEIVED_JOB, receiveMail } from "./ingest";
import { AGENT_MAIL_PAUSED_JOB, AGENT_MAIL_UNANSWERED_JOB } from "./limits";
import { fromNames } from "./names";
import { AGENT_MAIL_REFUSED_JOB } from "./send";
import { AGENT_MAIL_STATUS_JOB, type SentStatus, setSentStatus, tellMailPaused } from "./status";
import { tellUnanswered } from "./unanswered";

const { agentAddresses, agentMailDomains, agents, organizations } = schema;

const REPORTED_EVERY_MS = 3600_000;
/** An inbox being deleted takes a call or two. */
const LEAVING_RETRY_MS = 30_000;

/**
 * `error`, to throw from a job. A refused key, a limit of the account or an outage fails every job of every workspace
 * alike: each cause is reported once an hour, the others only fail. `final`: the job's last attempt.
 */
export async function mailJobError(db: Database, error: unknown, final = false): Promise<unknown> {
  const cause = error instanceof MailAuthError ? "key" : error instanceof AgentMailError ? error.code : null;
  // An attempt that is made again is not reported, so it doesn't take the hour's turn.
  if (!cause || (error instanceof AgentMailError && error.retryable && !final)) return error;
  if (await claimSweep(db, `agentMail:${cause}`, REPORTED_EVERY_MS)) return error;
  return Object.assign(error as Error, { reported: true });
}

async function addressWithNames(db: Database, addressId: string) {
  const [row] = await db
    .select({
      id: agentAddresses.id,
      orgId: agentAddresses.orgId,
      agentId: agentAddresses.agentId,
      domainId: agentAddresses.domainId,
      domainState: agentMailDomains.state,
      isCurrent: agentAddresses.isCurrent,
      address: agentAddresses.address,
      inboxId: agentAddresses.inboxId,
      enabled: agentAddresses.enabled,
      open: openOrg,
      agent: agents.name,
      workspace: organizations.name,
    })
    .from(agentAddresses)
    .innerJoin(agents, eq(agents.id, agentAddresses.agentId))
    .innerJoin(organizations, eq(organizations.id, agentAddresses.orgId))
    .leftJoin(agentMailDomains, eq(agentMailDomains.id, agentAddresses.domainId))
    .where(eq(agentAddresses.id, addressId));
  return row ?? null;
}

type AddressNames = NonNullable<Awaited<ReturnType<typeof addressWithNames>>>;

async function provision(
  { db, pubsub }: { db: Database; pubsub?: PubSub },
  addressId: string,
  address: string,
): Promise<void> {
  const row = await addressWithNames(db, addressId);
  // Its agent or workspace went, maybe with an attempt before this one having made the inbox.
  if (!row) return releaseLate(db, { id: addressId, address, inboxId: null });
  const mail = agentMailFor(row.orgId);
  // On hold or being deleted, a workspace uses none of the inboxes the provider makes in an hour for the whole server.
  // The sweep asks again once it is open.
  if (!mail) return;
  const settle = () => db.transaction((tx) => settleAddress(tx, { id: row.agentId, orgId: row.orgId }));
  // Made by an attempt that ended there, or turned off: the move to it that waited for the inbox goes on.
  if (row.inboxId || !row.enabled) {
    if (row.isCurrent) return;
    await settle();
    return publishAgentsChanged(pubsub, row.orgId);
  }
  if (!row.open) return;
  // On a domain that isn't working: the sweep asks again once it is.
  if (row.domainId && row.domainState !== "ready") return;
  const leaving = async (tx: Executor) => {
    // Only an own domain's address had an owner before this one, whose inbox and email go first.
    if (row.domainId && (await releasing(tx, AGENT_MAIL_RELEASE_JOB, { address: row.address }))) {
      throw new BusyJobError("the inbox that had this address is still there", LEAVING_RETRY_MS);
    }
  };
  await leaving(db);
  const unmade = and(eq(agentAddresses.id, addressId), isNull(agentAddresses.inboxId));
  let inboxId: string;
  try {
    ({ inboxId } = await mail.createInbox({ address: row.address, fromNames: fromNames(row.agent, row.workspace) }));
  } catch (error) {
    if (!(error instanceof AgentMailError)) throw error;
    if (row.domainId && error.code === "validation_error") {
      // Most likely the domain stopped working since our last look: looked at now, and the sweep asks for the inbox
      // again while it works.
      const now = new Date();
      await db.update(agentMailDomains).set({ nextCheckAt: now }).where(eq(agentMailDomains.id, row.domainId));
      await db.update(agentAddresses).set({ updatedAt: now }).where(unmade);
      return;
    }
    if (!error.retryable) {
      await db.update(agentAddresses).set({ state: "failed", updatedAt: new Date() }).where(unmade);
      await publishAgentsChanged(pubsub, row.orgId);
    } else if (error.retryAfterMs) {
      // Told when to come back: no attempt is spent, and until then the sweep doesn't take it for stuck.
      const until = new Date(Date.now() + error.retryAfterMs);
      await db.update(agentAddresses).set({ updatedAt: until }).where(unmade);
      throw new BusyJobError(error.message, error.retryAfterMs);
    }
    throw error;
  }
  await db.transaction(async (tx) => {
    await tx.update(agentAddresses).set({ inboxId, state: "ready", updatedAt: new Date() }).where(unmade);
    // Again with the row held, which that release looks at: one of us sees the other, or this could be its inbox.
    await leaving(tx);
  });
  const now = await addressWithNames(db, addressId);
  if (!now) return releaseLate(db, { id: addressId, address: row.address, inboxId });
  await renameIfChanged(db, row, now);
  if (!now.isCurrent) await settle();
  await publishAgentsChanged(pubsub, row.orgId);
}

/** Queues a rename for an inbox given the names of `sent` when it has others by now, however many jobs crossed. */
async function renameIfChanged(db: Database, sent: AddressNames, now: AddressNames | null) {
  if (now && (now.agent !== sent.agent || now.workspace !== sent.workspace)) await enqueue(db, renameJob(now.id));
}

async function rename(db: Database, addressId: string) {
  const row = await addressWithNames(db, addressId);
  const mail = row && agentMailFor(row.orgId);
  if (!row?.inboxId || !mail) return;
  await mail.renameInbox(row.inboxId, fromNames(row.agent, row.workspace));
  await renameIfChanged(db, row, await addressWithNames(db, addressId));
}

/**
 * Every refusal is tried again: with its row gone, only this job knows of what it deletes, and what refused it (a
 * narrower key, a proxy) may pass.
 */
const deleted = (work: Promise<void>) =>
  work.catch((error) => {
    throw error instanceof AgentMailError ? new AgentMailError(error.message, true, error.code) : error;
  });

/** Not `agentMailFor`: an inbox goes whichever workspaces have the feature now. */
async function release(db: Database, address: string, inboxId: string | null) {
  const server = agentMailServer();
  if (!server) throw new AgentMailError("AGENT_MAIL_* is not set: this inbox can't be deleted", true, "off");
  // An own domain's address may have a new owner by now, and the inbox may be that one's: held, so one being written
  // to its row this moment is seen.
  const [owner] = await db
    .select({ inboxId: agentAddresses.inboxId })
    .from(agentAddresses)
    .where(eq(agentAddresses.address, address))
    .for("share");
  if (owner?.inboxId && (!inboxId || owner.inboxId === inboxId)) return;
  await deleted(server.mail.deleteInbox(inboxId ?? address));
}

const idOrNull = (id: unknown) => (typeof id === "string" ? id : null);

/** The jobs of agents' own email, there with the feature off too: one queued before must not fail as unknown. */
export function agentMailJobHandlers({
  db,
  pubsub,
  gateway,
}: Pick<NotificationDeps, "db" | "pubsub"> & { gateway?: ModelGateway }): JobHandlers {
  const run = (work: (payload: OutboxJob["payload"]) => Promise<void>) => (job: OutboxJob, ctx: JobContext) =>
    work(job.payload).catch(async (error) => {
      throw await mailJobError(db, error, ctx.finalAttempt);
    });
  return {
    [AGENT_MAIL_PROVISION_JOB]: run((p) => provision({ db, pubsub }, String(p.addressId), String(p.address))),
    [AGENT_MAIL_RENAME_JOB]: run((p) => rename(db, String(p.addressId))),
    [AGENT_MAIL_RELEASE_JOB]: run((p) => release(db, String(p.address), idOrNull(p.inboxId))),
    [AGENT_MAIL_DOMAIN_JOB]: run((p) => checkDomain(db, String(p.domainId))),
    [AGENT_MAIL_DOMAIN_RELEASE_JOB]: run((p) =>
      deleted(removeAtProvider(db, String(p.domain), idOrNull(p.providerId))),
    ),
    [AGENT_MAIL_MOVE_JOB]: run((p) =>
      moveAgents(db, String(p.orgId)).finally(() => publishAgentsChanged(pubsub, String(p.orgId))),
    ),
    [AGENT_MAIL_DOMAIN_NEWS_JOB]: async ({ orgId, payload: { domainId, domain, since } }) => {
      if (orgId)
        await tellOfDomain({ db, pubsub }, orgId, {
          domainId: String(domainId),
          domain: String(domain),
          since: String(since),
        });
    },
    [AGENT_MAIL_RECEIVED_JOB]: run(async (p) => {
      const ref = { inboxId: String(p.inboxId), emailId: String(p.emailId) };
      const orgId = await receiveMail(db, ref, new Date(), gateway);
      if (orgId) await publishListChanged(pubsub, orgId, "email");
    }),
    [AGENT_MAIL_STATUS_JOB]: async ({ payload }, { finalAttempt }) => {
      const written = await setSentStatus(db, payload as unknown as SentStatus, new Date(), pubsub);
      // The sweep saves its id with its next attempt.
      if (written === "unknown" && !finalAttempt)
        throw new AgentMailError("No email here has this id yet", true, "unknown_email");
    },
    [AGENT_MAIL_REFUSED_JOB]: async ({ payload }) => {
      throw new PermanentJobError(`The provider refuses agents' email: ${String(payload.code)}`);
    },
    [AGENT_MAIL_PAUSED_JOB]: async ({ orgId, payload }) => {
      if (orgId) await tellMailPaused({ db, pubsub }, orgId, String(payload.since));
    },
    [AGENT_MAIL_UNANSWERED_JOB]: async ({ orgId, payload }) => {
      if (orgId) await tellUnanswered({ db, pubsub }, orgId, String(payload.agentId));
    },
  };
}
