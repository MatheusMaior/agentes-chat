import { AgentMailError, type ReceivedMail } from "@agenteschat/adapters";
import {
  and,
  arrayContains,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  inArray,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { eligibleChannelAgents, startOrJoinRun } from "../dispatch";
import { cutText } from "../format";
import { cutBody, formatAddress, mailboxOf, matchesAddressRules, normalizeAddress, oneLine } from "../mail/text";
import { insertMessageWithRuns } from "../messages";
import { mailRoomKey } from "../routine-brief";
import { openHiddenRoom } from "../routine-room";
import { accountInUse, standingRefusal } from "../standing";
import { UNTRUSTED_MAX_CHARS } from "../untrusted";
import { type AgentAddress, agentMailFor, heldAddresses } from "./addresses";
import { isAutomatic } from "./automatic";
import {
  comesBack,
  emailHealth,
  lockAgentMail,
  outsiderRunLeft,
  recipientsSql,
  tellOfPause,
  writtenToInbox,
} from "./limits";
import { NOT_ADDRESSED } from "./self";

const { agentAddresses, agentMailDomains, agentMailItems, agentMailThreads, agents, organizationMembers, users } =
  schema;

export type AgentMailThread = typeof agentMailThreads.$inferSelect;
export type AgentMailItem = typeof agentMailItems.$inferSelect;

/** Files one email of an agent's inbox: `{ inboxId, emailId }`. Safe to repeat. */
export const AGENT_MAIL_RECEIVED_JOB = "agent_mail.received";

/** Why an email that arrived was not answered (`agent_mail_items.reason`). */
export type NotAnswered =
  | "automatic"
  | "not_allowed"
  | "unverified"
  | "archived"
  | "workspace_paused"
  | "audience"
  | "sending_paused"
  | "undeliverable"
  | "limit";

const TEXT_KEPT = 100_000;
/** What an email's message holds of the last one the agent sent: the new one comes after, in what is left of a prompt's. */
const EARLIER_CHARS = 2000;
/** The least said of an email's own words, however long what stands before them is. */
const LEAST_CHARS = 1000;

export const distinctAddresses = (list: readonly string[]) => [...new Set(list.map(normalizeAddress))].filter(Boolean);

/** Whether the From is proven to be who wrote. `known_thread` alone proves the thread, not the person. */
export const provesSender = ({ trust, authentication: { dkim, dmarc }, soleFrom }: ReceivedMail): boolean =>
  soleFrom &&
  dmarc !== "fail" &&
  (trust === "owner" ||
    trust === "allowlisted" ||
    trust === "external" ||
    (trust === "known_thread" && (dkim === "pass" || dmarc === "pass")));

export interface Teammates {
  /** By address: whose account it is, proven to be theirs or not. */
  members: ReadonlyMap<string, string>;
  /** Members' confirmed addresses, never an outside collaborator's, and the addresses of this workspace's agents. */
  inside: ReadonlySet<string>;
  /**
   * Its agents' addresses on a domain that doesn't work now. What they wrote is the workspace's, but whoever got hold
   * of the name could write from them, and reads what is sent there.
   */
  lapsed: ReadonlySet<string>;
}

/** Which of `addresses` belong to the workspace. */
export async function teammatesAt(db: Executor, orgId: string, addresses: string[]): Promise<Teammates> {
  const [people, ours] = await Promise.all([
    db
      .select({
        id: users.id,
        address: sql<string>`lower(${users.email})`,
        inside: sql<boolean>`(${users.emailVerified} and ${organizationMembers.outsideOf} is null and ${accountInUse})`,
      })
      .from(organizationMembers)
      .innerJoin(users, eq(users.id, organizationMembers.userId))
      .where(and(eq(organizationMembers.orgId, orgId), inArray(sql`lower(${users.email})`, addresses))),
    db
      .select({
        address: agentAddresses.address,
        works: sql<boolean>`(${agentAddresses.domainId} is null or ${agentMailDomains.state} = 'ready')`,
      })
      .from(agentAddresses)
      .leftJoin(agentMailDomains, eq(agentMailDomains.id, agentAddresses.domainId))
      .where(and(eq(agentAddresses.orgId, orgId), inArray(agentAddresses.address, addresses))),
  ]);
  return {
    members: new Map(people.map((p) => [p.address, p.id])),
    inside: new Set([...people.filter((p) => p.inside), ...ours.filter((a) => a.works)].map((row) => row.address)),
    lapsed: new Set(ours.filter((a) => !a.works).map((a) => a.address)),
  };
}

export interface MailSettings {
  /** What the person decided for the agent is on each of its addresses: it may be written to at one it had before. */
  address: AgentAddress;
  agent: { archivedAt: Date | null };
}

/** An address and its agent. Null: no such address, or its agent is gone. */
export async function mailSettings(
  db: Executor,
  where: { id: string } | { inboxId: string },
): Promise<MailSettings | null> {
  const [address] = await db
    .select()
    .from(agentAddresses)
    .where("id" in where ? eq(agentAddresses.id, where.id) : eq(agentAddresses.inboxId, where.inboxId));
  if (!address) return null;
  const [agent] = await db
    .select({ archivedAt: agents.archivedAt })
    .from(agents)
    .where(and(eq(agents.id, address.agentId), isNull(agents.deletedAt)));
  return agent ? { address, agent } : null;
}

/**
 * Reads one email an agent's inbox got and files it: held ones without their words, the others in their conversation,
 * with a run that answers when somebody may write to this agent. Whoever calls it, however often, and for however many
 * of the agent's addresses it reached, one email is filed once and starts one run.
 */
export async function receiveMail(db: Database, ref: { inboxId: string; emailId: string }, now = new Date()) {
  const found = await mailSettings(db, { inboxId: ref.inboxId });
  const mail = found?.address.enabled ? agentMailFor(found.address.orgId) : null;
  if (!found || !mail) return;
  const email = await mail.received(ref.emailId, ref.inboxId);
  if (!email) return;
  if (email.verdict === "pending") throw new AgentMailError("The email is still being checked", true, "pending");
  await db.transaction(async (tx) => {
    await lockAgentMail(tx, found.address);
    // Deleting the agent takes the same rows, and finds what is filed under them.
    const addresses = await heldAddresses(tx, { id: found.address.agentId, orgId: found.address.orgId });
    const settings = await mailSettings(tx, { inboxId: ref.inboxId });
    if (settings?.address.enabled && new Date(email.at) >= settings.address.receivesFrom)
      await file(tx, settings, addresses, email, now);
  });
}

/** `addresses`: every one the agent has. */
async function file(tx: Executor, reached: MailSettings, addresses: AgentAddress[], email: ReceivedMail, now: Date) {
  const { orgId, agentId } = reached.address;
  const held = email.verdict !== "clean" && email.verdict !== "released";
  const [seen] = await tx
    .select()
    .from(agentMailItems)
    .where(and(eq(agentMailItems.agentId, agentId), eq(agentMailItems.providerEmailId, email.emailId)));
  if (seen && (held || seen.state !== "held")) return;

  const from = normalizeAddress(email.from.address);
  const [to, cc] = [distinctAddresses(email.to), distinctAddresses(email.cc)];
  const others = distinctAddresses([...to, ...cc]);
  const { members, inside, lapsed } = await teammatesAt(tx, orgId, [from, ...others]);
  const member = members.get(from) ?? null;
  const proven = provesSender(email) && !lapsed.has(from);
  const verified = !held && proven;
  const at = new Date(email.at);

  // The same whichever of its inboxes told of the email first: where its sender's conversation is, else the address the
  // agent writes from.
  const places = addresses
    .flatMap((a) => {
      const threadId =
        a.id === reached.address.id ? email.threadId : email.copies.find((c) => c.inboxId === a.inboxId)?.threadId;
      return threadId ? [{ address: a, threadId }] : [];
    })
    .sort((a, b) => Number(b.address.isCurrent) - Number(a.address.isCurrent));
  let { address, threadId: providerThreadId } = places[0] ?? { address: reached.address, threadId: email.threadId };
  let thread: AgentMailThread | undefined;
  for (const place of places) {
    thread = await threadOf(tx, place.address.id, place.threadId, proven ? from : null, seen?.threadId);
    if (!thread) continue;
    ({ address, threadId: providerThreadId } = place);
    break;
  }
  const settings = { ...reached, address };
  if (!thread) {
    [thread] = await tx
      .insert(agentMailThreads)
      .values({
        orgId,
        agentId,
        addressId: address.id,
        providerThreadId,
        subject: email.subject,
        counterpart: from,
        counterpartName: email.from.name ?? null,
        outsider: false,
        lastAt: at,
      })
      .returning();
    if (!thread) throw new Error("thread insert returned nothing");
  }

  const ours = new Set(addresses.map((a) => a.address));
  // Whoever got a signed email can send it on unchanged, so only one written to this inbox speaks for its sender here.
  const written = writtenToInbox({ toAddresses: to, ccAddresses: cc }, address.address);
  /** Nobody from outside has a part in it. A colleague agent's is one too, though no member is behind it. */
  const ownWork = verified && written && [from, ...others].every((a) => inside.has(a) || ours.has(a));
  const memberId = ownWork && !thread.outsider ? member : null;
  // An email that doesn't prove who wrote it stays alone: nobody goes on with its conversation, its From neither.
  const joins = !verified ? [] : written && (await isFirst(tx, thread)) ? [from, ...others] : [from];
  [thread] = await tx
    .update(agentMailThreads)
    .set({
      // One made while its email was held may have been at another of the addresses.
      addressId: address.id,
      providerThreadId,
      participants: [...new Set([...thread.participants, ...joins])].filter((a) => !ours.has(a)),
      outsider: thread.outsider || (!held && !ownWork),
      lastAt: at > thread.lastAt ? at : thread.lastAt,
    })
    .where(eq(agentMailThreads.id, thread.id))
    .returning();
  if (!thread) throw new Error("the thread is gone");

  const values = {
    orgId,
    agentId,
    threadId: thread.id,
    addressId: address.id,
    direction: "in" as const,
    providerEmailId: email.emailId,
    fromAddress: from,
    fromName: email.from.name ?? null,
    toAddresses: to,
    ccAddresses: cc,
    replyTo: distinctAddresses(email.replyTo),
    subject: email.subject,
    text: email.text && cutBody(email.text, TEXT_KEPT),
    attachments: email.attachments,
    state: held ? ("held" as const) : ("received" as const),
    reason: held ? (email.heldReason ?? email.verdict) : null,
    verified,
    flags: [
      ...(held && !proven ? ["unauthenticated_sender"] : []),
      ...(email.verdict === "released" && email.heldReason ? [email.heldReason] : []),
      ...((member && proven ? others : to).some((a) => ours.has(mailboxOf(a))) ? [] : [NOT_ADDRESSED]),
      ...email.reasons,
    ],
    // As it was when it arrived: whose words a released one holds doesn't change with who has left since.
    memberId: member ?? seen?.memberId ?? null,
    internal: inside.has(from) || lapsed.has(from) || (seen?.internal ?? false),
    at,
    checkedAt: now,
  };
  const [item] = seen
    ? await tx.update(agentMailItems).set(values).where(eq(agentMailItems.id, seen.id)).returning()
    : await tx.insert(agentMailItems).values(values).returning();
  if (!item) throw new Error("item insert returned nothing");
  if (held) return;

  const reason = refusalOf(settings, email, { from, verified, insider: member !== null && inside.has(from) });
  const result = reason ? { reason } : await answer(tx, settings, thread, item, memberId, now);
  await tx.update(agentMailItems).set(result).where(eq(agentMailItems.id, item.id));
}

/**
 * The conversation an email goes on with. The provider puts it with any it quotes, whoever sent it, so only a
 * participant goes on with one here: a stranger who saw one header would otherwise be answered from someone else's.
 * Their first one, so nobody who names them in another takes their next email there. `from`: null when it isn't proven.
 */
async function threadOf(
  tx: Executor,
  addressId: string,
  providerThreadId: string,
  from: string | null,
  own?: string | null,
) {
  if (!from && !own) return undefined;
  const [thread] = await tx
    .select()
    .from(agentMailThreads)
    .where(
      or(
        from
          ? and(
              eq(agentMailThreads.addressId, addressId),
              eq(agentMailThreads.providerThreadId, providerThreadId),
              arrayContains(agentMailThreads.participants, [from]),
            )
          : undefined,
        // Made for this email while it was held.
        own ? and(eq(agentMailThreads.id, own), eq(agentMailThreads.participants, [])) : undefined,
      ),
    )
    .orderBy(desc(sql`${agentMailThreads.id} is not distinct from ${own ?? null}::uuid`), asc(agentMailThreads.id))
    .limit(1);
  return thread;
}

/**
 * Whether a conversation is the first here of its thread at the provider. Whom an email names joins only that one: a
 * later one began with somebody who quoted the first, and could draw into it whoever writes there next.
 */
async function isFirst(tx: Executor, { id, addressId, providerThreadId }: AgentMailThread): Promise<boolean> {
  const [earlier] = await tx
    .select({ id: agentMailThreads.id })
    .from(agentMailThreads)
    .where(
      and(
        eq(agentMailThreads.addressId, addressId),
        eq(agentMailThreads.providerThreadId, providerThreadId),
        lt(agentMailThreads.id, id),
      ),
    )
    .limit(1);
  return !earlier;
}

/** Why the email itself, or who sent it, gets no answer; null: that is no reason. */
function refusalOf(
  { address: { writers, writerRules } }: MailSettings,
  email: ReceivedMail,
  sender: { from: string; verified: boolean; insider: boolean },
): NotAnswered | null {
  if (isAutomatic(email)) return "automatic";
  const allowed =
    writers === "anyone" ||
    (sender.verified && (writers === "team" ? sender.insider : matchesAddressRules(writerRules, sender.from)));
  if (!allowed) return "not_allowed";
  return email.trust === "failed" || email.trust === "unauthenticated" ? "unverified" : null;
}

/** Starts the run that answers, or hands the email to the one at work on its sender's last one. */
async function answer(
  tx: Executor,
  { address, agent }: MailSettings,
  thread: AgentMailThread,
  item: AgentMailItem,
  memberId: string | null,
  now: Date,
): Promise<{ reason: NotAnswered } | { runId: string | null; reason: null }> {
  const { orgId, agentId } = address;
  const from = item.fromAddress ?? "";
  if (agent.archivedAt) return { reason: "archived" };
  if (await standingRefusal(tx, orgId, agentId)) return { reason: "workspace_paused" };
  const room = await openHiddenRoom(tx, { orgId, agentId, dmKey: mailRoomKey(agentId, thread.id), name: "mail" });
  if (thread.roomId !== room.id)
    await tx.update(agentMailThreads).set({ roomId: room.id }).where(eq(agentMailThreads.id, thread.id));
  const audience = await eligibleChannelAgents(tx, orgId, room.id, [agentId], { requesterUserId: memberId });
  if (audience.length === 0) return { reason: "audience" };
  if (!memberId) {
    // All an outsider's run may do by itself is answer.
    const health = await emailHealth(tx, orgId, now);
    if (health.status === "paused") {
      await tellOfPause(tx, orgId, health, now);
      return { reason: "sending_paused" };
    }
    if (!(item.verified && item.internal && item.memberId && writtenToInbox(item, address.address))) {
      if (await comesBack(tx, orgId, from, now)) return { reason: "undeliverable" };
      if (!(await outsiderRunLeft(tx, { orgId, agentId, from }, item.at))) return { reason: "limit" };
    }
  }
  const subject = oneLine(item.subject ?? "");
  const { message } = await insertMessageWithRuns(
    tx,
    {
      orgId,
      channelId: room.id,
      threadId: null,
      author: { type: "app", appId: address.id },
      body: await roomMessage(tx, thread, item),
      meta: {
        app: { id: address.id, name: "Email", sender: formatAddress(senderOf(item)) },
        readOutside: true,
        mail: {
          threadId: thread.id,
          itemId: item.id,
          verified: item.verified,
          flags: item.flags,
          ...(subject && { subject }),
          ...(memberId ? { memberId } : writerMark(item)),
        },
      },
    },
    // `handled`: a handle written in an email wakes nobody.
    { startRuns: false, deliver: false, handled: true },
  );
  const run = await startOrJoinRun(tx, message, agentId, "dm");
  return { runId: run && ("created" in run ? run.created.id : run.joined), reason: null };
}

/** Whose it is by proof, in an email with a stranger's limits: `mailRootOf` keeps each kind in a conversation apart. */
const writerMark = ({ verified, internal, memberId }: AgentMailItem) =>
  !verified
    ? {}
    : internal
      ? memberId
        ? { fromMember: memberId }
        : { fromAgent: true }
      : memberId
        ? { fromAccount: memberId }
        : {};

/**
 * Which emails of a conversation the writer of the email `itemId` may get, when proven to be who its From says: all of
 * them for a member or a colleague agent; for anyone else none that is the workspace's own (`internal`) nor another
 * account's, nor one that never left or is still leaving, unless it goes to them alone, and for who has an account
 * here theirs too.
 */
export const forWriterOf = (itemId: string): SQL => sql`exists (select 1 from ${agentMailItems} w
  where w.id = ${itemId}::uuid and ((w.verified and w.internal)
    or (${agentMailItems.state} <> 'failed'
      and (${agentMailItems.state} <> 'sending' or (w.verified and ${recipientsSql} <@ array[w.from_address]))
      and ((${agentMailItems.memberId} is null and not ${agentMailItems.internal})
        or (w.verified and ${agentMailItems.memberId} = w.member_id)))))`;

export const senderOf = (item: Pick<AgentMailItem, "fromAddress" | "fromName">) => ({
  address: item.fromAddress ?? "",
  ...(item.fromName ? { name: item.fromName } : {}),
});

/**
 * `max` characters of an email's words from `start`, a position in its text as it is kept. Where more is left, how much
 * and the call that goes on from there: nothing else opens an email.
 */
export function mailPart({ id, threadId, text }: AgentMailItem, max: number, start = 0): string {
  const rest = (text ?? "").slice(start);
  const part = cutText(rest, max);
  if (part.length === rest.length) return part;
  const next = `thread_id ${threadId}, email_id ${id} and start ${start + part.length}`;
  return `${part}\n[… ${rest.length - part.length} more characters: to read on, call mail_own_read with ${next}]`;
}

/**
 * An email as text, about `max` characters of it: who, when and what is in it, then its words from `start` (`mailPart`).
 */
export function mailLines(item: AgentMailItem, max = Number.POSITIVE_INFINITY, start = 0): string {
  const files = item.attachments.map((a) => `${oneLine(a.name)} (attachment id ${a.id}, ${a.size} bytes)`);
  const head = [
    `Email id: ${item.id}`,
    `From: ${formatAddress(senderOf(item))}`,
    `To: ${item.toAddresses.join(", ")}`,
    ...(item.ccAddresses.length > 0 ? [`Cc: ${item.ccAddresses.join(", ")}`] : []),
    `Date: ${item.at.toISOString()}`,
    `Subject: ${oneLine(item.subject ?? "", 500)}`,
    ...(files.length > 0 ? [`Attachments: ${files.join("; ")}`] : []),
    "\n",
  ].join("\n");
  return head + mailPart(item, Math.max(LEAST_CHARS, max - head.length), start);
}

/**
 * The email as its room holds it, below the last one this agent sent its sender since they last wrote: from any
 * conversation of the provider's thread, as who got a blind copy answers in one of their own.
 */
async function roomMessage(tx: Executor, thread: AgentMailThread, item: AgentMailItem) {
  const from = item.fromAddress ?? "";
  const [ours] = await tx
    .select()
    .from(agentMailItems)
    .where(
      and(
        // Whoever only says they are the one it went to doesn't get to read it.
        sql`${item.verified}::boolean`,
        sql`${agentMailItems.threadId} in (select t.id from ${agentMailThreads} t
          where t.address_id = ${thread.addressId} and t.provider_thread_id = ${thread.providerThreadId})`,
        eq(agentMailItems.direction, "out"),
        ne(agentMailItems.state, "failed"),
        sql`${from} = any(${recipientsSql})`,
        forWriterOf(item.id),
        sql`${agentMailItems.at} > coalesce((select max(i.at) from ${agentMailItems} i where i.thread_id = ${thread.id}
          and i.from_address = ${from} and i.run_id is not null), '-infinity')`,
      ),
    )
    .orderBy(desc(agentMailItems.at))
    .limit(1);
  const earlier = ours
    ? `What you sent them before this${ours.state === "sending" ? " (still on its way)" : ""}:\nSubject: ${oneLine(ours.subject ?? "", 500)}\n\n${cutBody(ours.text ?? "", EARLIER_CHARS)}\n\n--- Their email ---\n`
    : "";
  const before = `${earlier}Thread id: ${thread.id}\n`;
  return before + mailLines(item, UNTRUSTED_MAX_CHARS - before.length);
}
