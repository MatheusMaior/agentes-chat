import { AgentMailError, FileTooLargeError, type PubSub, type ReceivedMail } from "@agenteschat/adapters";
import {
  and,
  arrayContains,
  type Database,
  type Executor,
  eq,
  inArray,
  ne,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { cancelAgentApprovals, publishApproval } from "../approvals";
import { cleanFileName } from "../artifacts";
import { recordAudit } from "../audit";
import { forgetSummaries } from "../context/summaries";
import { stripInvisible } from "../email/inert";
import { ConflictError, GoneError, ValidationError } from "../errors";
import { publishListChanged, publishUserEvent } from "../events";
import { announceCanceled, cancelQuestionsOf } from "../questions";
import { indexAgain } from "../search";
import { type AgentAddress, agentMailFor } from "./addresses";
import { cutWork } from "./cut";
import { isGoneThread } from "./domains";
import { type AgentMailItem, answerAgain, BY_PERSON, fileReceived, type NotAnswered, STORED_NOW } from "./ingest";
import { LEFT_OUT, lockAgentMail } from "./limits";
import { settleUnanswered } from "./unanswered";
import {
  type AgentEmailConversation,
  emailAgent,
  isReleasable,
  noThread,
  readAgentEmailThread,
  unreadInInbox,
} from "./views";

/**
 * What a person does with an agent's email in the app (ADR 0333): read and unread, each for themselves, and Spam. Who
 * may is who reads it (`emailAgent`). None of this is a tool of an agent's or of a connected program's: a held email's
 * words leave here for a person's screen alone.
 */

const {
  agentAddresses,
  agentMailItems,
  agentMailReads,
  agentMailSpamSenders,
  agentMailThreads,
  contextItems,
  messages,
} = schema;

type Deps = { db: Database; pubsub?: PubSub };
type Conversation = { orgId: string; agentId: string; threadId: string };

// ── Read and unread ──────────────────────────────────────────────────────────

/** Told to who read it alone: their other devices show the same. */
const tellReader = ({ pubsub }: Deps, orgId: string, actorId: string) =>
  publishUserEvent(pubsub, orgId, actorId, { type: "email.changed" });

/** The line in somebody's inbox that counts such conversations (`tellUnanswered`). Failed, the next look at it is a sweep's. */
const settleLine = (deps: Deps, { orgId, agentId }: Omit<Conversation, "threadId">) =>
  settleUnanswered(deps, orgId, agentId).catch(() => {});

/** Never the future, and never before what the row says already. */
const readUpTo = (asOf: string | undefined) => sql`least(clock_timestamp(), ${asOf ?? "infinity"}::timestamptz)`;

/**
 * Marks these conversations read by a person, in one statement: `threads` is a query of their ids. It locks nothing a
 * run needs, so opening one never waits for an email that is being filed or sent. `asOf`: of the answer they were read
 * in, so what came in since stays unread.
 */
const markThem = (db: Executor, actorId: string, orgId: string, threads: SQL, asOf: string | undefined) =>
  db.execute(sql`insert into ${agentMailReads} as r (org_id, thread_id, user_id, read_at)
    select ${orgId}::uuid, t.thread_id, ${actorId}, ${readUpTo(asOf)} from (${threads}) t
    on conflict (thread_id, user_id) do update set read_at = greatest(r.read_at, excluded.read_at), unread = false
    returning r.thread_id`);

/** The conversation as a query of its id, empty for one of another agent's. */
const theThread = ({ orgId, agentId, threadId }: Conversation) => sql`select ${agentMailThreads.id} as thread_id
  from ${agentMailThreads} where ${agentMailThreads.id} = ${threadId}::uuid
    and ${agentMailThreads.agentId} = ${agentId} and ${agentMailThreads.orgId} = ${orgId}`;

/** A row of the reader's was written; none is, for a conversation that isn't there. */
const wrote = (rows: unknown) => rowsOf(rows as never).length > 0;

export async function markAgentEmailRead(deps: Deps, actorId: string, at: Conversation, asOf?: string): Promise<void> {
  await emailAgent(deps.db, actorId, at.orgId, at.agentId);
  const marked = await markThem(deps.db, actorId, at.orgId, theThread(at), asOf);
  if (!wrote(marked)) throw noThread();
  await tellReader(deps, at.orgId, actorId);
  await settleLine(deps, at);
}

export async function markAgentEmailUnread(deps: Deps, actorId: string, at: Conversation): Promise<void> {
  await emailAgent(deps.db, actorId, at.orgId, at.agentId);
  const marked = await deps.db.execute(sql`insert into ${agentMailReads} (org_id, thread_id, user_id, unread)
    select ${at.orgId}::uuid, t.thread_id, ${actorId}, true from (${theThread(at)}) t
    on conflict (thread_id, user_id) do update set unread = true returning thread_id`);
  if (!wrote(marked)) throw noThread();
  await tellReader(deps, at.orgId, actorId);
}

/** Every conversation in the agent's inbox that this person hasn't read. */
export async function markAllAgentEmailRead(
  deps: Deps,
  actorId: string,
  { orgId, agentId }: Omit<Conversation, "threadId">,
  asOf?: string,
): Promise<void> {
  const agent = await emailAgent(deps.db, actorId, orgId, agentId);
  await markThem(deps.db, actorId, orgId, unreadInInbox(actorId, agent), asOf);
  await tellReader(deps, orgId, actorId);
  await settleLine(deps, { orgId, agentId });
}

// ── Spam ─────────────────────────────────────────────────────────────────────

/** An email that was taken in before a person put it in Spam. */
const TAKEN_IN_ONCE = sql`${agentMailItems.setAside}->'was' is not null`;
const heldByPerson = and(eq(agentMailItems.state, "held"), eq(agentMailItems.reason, BY_PERSON));

/** A sender whose later email goes to Spam too: proven, or anyone could have a stranger's or a colleague's held. */
const BLOCKS_SENDER = sql`(${agentMailItems.verified} and not ${agentMailItems.internal})`;

/**
 * Hides from the agent what these emails left in their conversation's room, or shows it again: its history is what the
 * next run there reads, and what a search of the agent's finds. Of one that was said there twice (`answerAgain`), the
 * first stays hidden.
 */
async function hideInRoom(tx: Executor, orgId: string, roomId: string | null, itemIds: string[], hidden: boolean) {
  if (!roomId || itemIds.length === 0) return;
  const said = await tx
    .update(messages)
    .set({ deletedAt: hidden ? new Date() : null })
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, roomId),
        eq(messages.authorType, "app"),
        inArray(sql`${messages.meta}->'mail'->>'itemId'`, itemIds),
        hidden
          ? undefined
          : sql`not exists (select 1 from messages l where l.org_id = ${orgId}::uuid and l.channel_id = ${roomId}::uuid
              and l.author_type = 'app' and l.meta->'mail'->>'itemId' = ${messages.meta}->'mail'->>'itemId'
              and l.id > ${messages.id})`,
      ),
    )
    .returning({ id: messages.id });
  await indexAgain(
    tx,
    orgId,
    "message",
    said.map((m) => m.id),
  );
}

/**
 * Puts back emails that were in Spam for a person, as they were. One whose work a move to Spam ended (`cutWork`) is
 * given to a run of its own, whether the ended one is over by now or not: nobody else will go on with it. No other
 * starts a run.
 */
async function putBack(tx: Executor, orgId: string, roomId: string | null, which: SQL, more: object = {}) {
  const owed = await tx
    .select({ id: agentMailItems.id, by: sql<string[]>`${agentMailItems.setAside}->'owedBy'` })
    .from(agentMailItems)
    .where(and(which, heldByPerson, sql`${agentMailItems.setAside} ? 'owedBy'`))
    .orderBy(agentMailItems.at, agentMailItems.id);
  const back = await tx
    .update(agentMailItems)
    .set({
      state: "received",
      reason: sql`${agentMailItems.setAside}->'was'->>'reason'`,
      text: sql`${agentMailItems.setAside}->>'text'`,
      attachments: sql`${agentMailItems.setAside}->'attachments'`,
      setAside: null,
      ...more,
    })
    .where(and(which, heldByPerson))
    .returning();
  if (back.length === 0) return 0;
  for (const { id, by } of owed) {
    const item = back.find((i) => i.id === id);
    if (item) await answerAgain(tx, item, by, new Date());
  }
  await hideInRoom(
    tx,
    orgId,
    roomId,
    back.map((i) => i.id),
    false,
  );
  return back.length;
}

/** Lets the senders of a conversation in again, but for those another one that a person moved to Spam holds too. */
const forgetSenders = (tx: Executor, { agentId, threadId }: Conversation, addresses: (string | null)[]) =>
  tx.delete(agentMailSpamSenders).where(
    and(
      eq(agentMailSpamSenders.agentId, agentId),
      inArray(
        agentMailSpamSenders.address,
        addresses.flatMap((a) => a ?? []),
      ),
      sql`${agentMailSpamSenders.address} not in (${tx
        .select({ from: sql`coalesce(${agentMailItems.fromAddress}, '')` })
        .from(agentMailItems)
        .where(
          and(
            eq(agentMailItems.agentId, agentId),
            ne(agentMailItems.threadId, threadId),
            heldByPerson,
            TAKEN_IN_ONCE,
            BLOCKS_SENDER,
          ),
        )})`,
    ),
  );

/**
 * Moves what came in a conversation to Spam, and with it later email from who wrote it, or undoes that. Their words go
 * where nothing that reads emails looks (`AgentMailSetAside`), and out of the room its runs work in. A run at work there
 * ends by its next turn (`cutWork`), its answers and requests refused meanwhile, and what it asked a person is off. Back,
 * each email is as it was, and one that was held as it came in stays there.
 */
export async function setAgentEmailSpam(
  deps: Deps,
  actorId: string,
  at: Conversation,
  spam: boolean,
): Promise<AgentEmailConversation> {
  const { orgId, agentId, threadId } = at;
  await emailAgent(deps.db, actorId, orgId, agentId);
  const { moved, canceled, questions } = await deps.db.transaction(async (tx) => {
    await lockAgentMail(tx, at);
    const roomId = await roomOf(tx, at);
    const its = and(eq(agentMailItems.threadId, threadId), eq(agentMailItems.direction, "in")) as SQL;
    const { n, work } = spam
      ? await toSpam(tx, actorId, at, roomId, its)
      : { n: await outOfSpam(tx, at, roomId, its), work: [] };
    if (n > 0)
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: actorId },
        action: "agent.email_spam",
        target: { type: "agent", id: agentId },
        details: { threadId, spam, emails: n },
      });
    // Once its runs are marked: one that waits for a person goes on, and ends there.
    const off = work.length > 0 ? await cancelAgentApprovals(tx, orgId, { runIds: work }, actorId) : [];
    return { moved: n, canceled: off, questions: await cancelQuestionsOf(tx, orgId, work) };
  });
  for (const row of canceled) await publishApproval(deps, row, "approval.decided").catch(() => {});
  await announceCanceled(deps, questions);
  if (moved > 0) await publishListChanged(deps.pubsub, orgId, "email");
  await settleLine(deps, at);
  return readAgentEmailThread(deps.db, actorId, orgId, agentId, threadId);
}

/** `work`: every run that worked on them. */
async function toSpam(
  tx: Executor,
  actorId: string,
  { orgId, agentId }: Conversation,
  roomId: string | null,
  its: SQL,
): Promise<{ n: number; work: string[] }> {
  const moved = await tx
    .update(agentMailItems)
    .set({
      state: "held",
      reason: BY_PERSON,
      text: null,
      attachments: [],
      setAside: sql`jsonb_build_object('text', ${agentMailItems.text}, 'attachments', ${agentMailItems.attachments},
        'was', jsonb_build_object('reason', ${agentMailItems.reason}))`,
    })
    .where(and(its, ne(agentMailItems.state, "held")))
    .returning({ id: agentMailItems.id, from: agentMailItems.fromAddress, blocks: sql<boolean>`${BLOCKS_SENDER}` });
  const senders = [...new Set(moved.flatMap(({ from, blocks }) => (blocks && from) || []))];
  if (senders.length > 0)
    await tx
      .insert(agentMailSpamSenders)
      .values(senders.map((address) => ({ orgId, agentId, address, userId: actorId })))
      .onConflictDoNothing();
  await hideInRoom(
    tx,
    orgId,
    roomId,
    moved.map((i) => i.id),
    true,
  );
  if (!roomId || moved.length === 0) return { n: moved.length, work: [] };
  await forgetSummaries(tx, orgId, arrayContains(contextItems.channelIds, [roomId]));
  return { n: moved.length, work: await cutWork(tx, orgId, roomId) };
}

async function outOfSpam(tx: Executor, at: Conversation, roomId: string | null, its: SQL) {
  const senders = await tx
    .selectDistinct({ from: agentMailItems.fromAddress })
    .from(agentMailItems)
    .where(and(its, heldByPerson));
  await forgetSenders(
    tx,
    at,
    senders.map((s) => s.from),
  );
  return putBack(tx, at.orgId, roomId, and(its, TAKEN_IN_ONCE) as SQL);
}

async function roomOf(tx: Executor, { orgId, agentId, threadId }: Conversation) {
  const [thread] = await tx
    .select({ roomId: agentMailThreads.roomId })
    .from(agentMailThreads)
    .where(
      and(eq(agentMailThreads.id, threadId), eq(agentMailThreads.agentId, agentId), eq(agentMailThreads.orgId, orgId)),
    );
  if (!thread) throw noThread();
  return thread.roomId;
}

type Email = Conversation & { itemId: string };

/** One email that came in, with the address it is at. */
async function emailAt(db: Executor, { orgId, agentId, threadId, itemId }: Email) {
  const [row] = await db
    .select({ item: agentMailItems, address: agentAddresses, providerThreadId: agentMailThreads.providerThreadId })
    .from(agentMailItems)
    .innerJoin(agentMailThreads, eq(agentMailThreads.id, agentMailItems.threadId))
    .leftJoin(agentAddresses, eq(agentAddresses.id, agentMailItems.addressId))
    .where(
      and(
        eq(agentMailItems.id, itemId),
        eq(agentMailItems.threadId, threadId),
        eq(agentMailItems.agentId, agentId),
        eq(agentMailItems.orgId, orgId),
        eq(agentMailItems.direction, "in"),
      ),
    );
  if (!row) throw noThread();
  return row;
}

const gone = () => new GoneError("The email service no longer keeps this email", "agent_mail.held_gone");
const stillHeld = () => new ConflictError("The email service holds this email all the same", "agent_mail.still_held");
const releaseOff = () => new ConflictError("This agent takes no email now", "agent_mail.release_off");

/** A held email as the provider has it, its words with it. */
async function atProvider(orgId: string, item: AgentMailItem, address: AgentAddress | null): Promise<ReceivedMail> {
  const mail = agentMailFor(orgId);
  const email =
    address?.inboxId && item.providerEmailId
      ? await mail?.received(item.providerEmailId, address.inboxId, { held: true })
      : null;
  if (!email) throw gone();
  return email;
}

/** What a held email says, for a person who asked to see it: audited, and stored nowhere. */
export async function readHeldEmail(db: Database, actorId: string, at: Email): Promise<{ text: string }> {
  const { orgId, agentId, threadId, itemId } = at;
  await emailAgent(db, actorId, orgId, agentId);
  const { item, address } = await emailAt(db, at);
  if (item.state !== "held") return { text: item.text ?? "" };
  const { text } = item.setAside ?? (await atProvider(orgId, item, address));
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "agent.email_held_read",
    target: { type: "agent", id: agentId },
    details: { threadId, itemId, reason: item.reason },
  });
  return { text: text ?? "" };
}

const fileGone = () => new GoneError("The email service no longer keeps this file", "agent_mail.file_gone");
const fileHeld = () => new ConflictError("This email is held back, and its files with it", "agent_mail.file_held");

/**
 * A file of an email that came in, for a person who pressed it: `n` is its place among the email's. Asked of the
 * provider each time and stored nowhere, and none of an email that is held once it has come. Whole or not at all, so one
 * that stops halfway is a refusal and never half a file.
 */
export async function openEmailFile(
  db: Database,
  actorId: string,
  at: Email & { n: number },
): Promise<{ name: string; data: Uint8Array<ArrayBuffer> }> {
  await emailAgent(db, actorId, at.orgId, at.agentId);
  const { item, address, providerThreadId } = await emailAt(db, at);
  if (item.state === "held") throw fileHeld();
  const file = item.attachments[at.n];
  const mail = agentMailFor(at.orgId);
  const { providerEmailId } = item;
  if (!file || !mail || !providerEmailId || !address?.inboxId || isGoneThread({ providerThreadId })) throw fileGone();
  const { inboxId } = address;
  try {
    // Not held here, whatever the provider still thinks of it.
    const { data } = await mail.attachment(inboxId, providerEmailId, file.id, { suspicious: true });
    // Someone may have moved it to Spam meanwhile.
    if ((await emailAt(db, at)).item.state === "held") throw fileHeld();
    return { name: cleanFileName(stripInvisible(file.name), "attachment"), data: new Uint8Array(data) };
  } catch (error) {
    if (error instanceof FileTooLargeError)
      throw new ValidationError("The file is too large to open here", "agent_mail.file_too_large", {
        maxMb: error.maxBytes / 1024 / 1024,
      });
    if (!(error instanceof AgentMailError)) throw error;
    if (error.code === "email_blocked")
      throw new ConflictError("The email has a virus, so its files stay closed", "agent_mail.file_virus");
    if (error.code !== "not_found") throw error;
    // It says the same of an email it holds and of one it no longer has.
    const there = await mail.received(providerEmailId, inboxId, { held: true });
    throw there?.verdict === "quarantined" || there?.verdict === "pending" ? fileHeld() : fileGone();
  }
}

/**
 * "Not spam": lets a held email out, to be read and answered like any other of its sender, a stranger's limits
 * included. One in the provider's quarantine is let out there first. Asked again, or for one that is out already, it
 * only answers with the conversation.
 */
export async function releaseHeldEmail(deps: Deps, actorId: string, at: Email): Promise<AgentEmailConversation> {
  const { db } = deps;
  const { orgId, agentId, threadId, itemId } = at;
  await emailAgent(db, actorId, orgId, agentId);
  const found = await emailAt(db, at);
  if (found.item.state === "held") {
    if (found.item.reason === "virus") throw stillHeld();
    if (!isReleasable(found.item, found)) throw releaseOff();
    // Null: our own row has it, taken in once, or held as it came in and since deleted by the provider.
    const there = found.item.setAside?.was
      ? null
      : await letOutThere(orgId, found.item, found.address).catch((error) => {
          if (found.item.setAside && error instanceof GoneError) return null;
          throw error;
        });
    const place = await db.transaction(async (tx) => {
      await lockAgentMail(tx, at);
      const [item] = await tx.select().from(agentMailItems).where(eq(agentMailItems.id, itemId));
      if (!item) throw noThread();
      const mine = eq(agentMailItems.id, itemId);
      // Out by now when somebody else pressed too, or the provider's own word that it let it go came first.
      const wasHeld = item.state === "held";
      if (wasHeld) {
        const which = there ? (and(mine, TAKEN_IN_ONCE) as SQL) : mine;
        const back = await putBack(tx, orgId, await roomOf(tx, at), which, {
          storedAt: STORED_NOW,
          // Taken in once, it is new again to who reads the mailbox, but whoever let it out has seen that it waits: who
          // decides for the agent isn't told of it a second time. Else what proved its sender went with the provider's
          // copy: it can be read, and is not answered.
          ...(item.setAside?.was
            ? { flags: sql`array_remove(${agentMailItems.flags}, ${LEFT_OUT})` }
            : { reason: "unverified" satisfies NotAnswered }),
        });
        // Whoever wrote it isn't of the workspace, as far as can be told now.
        if (back > 0 && !item.setAside?.was)
          await tx.update(agentMailThreads).set({ outsider: true }).where(eq(agentMailThreads.id, threadId));
        await forgetSenders(tx, at, [item.fromAddress]);
        const { address } = found;
        // Its address was turned off, or it was moved to Spam again, while the provider was asked.
        if (
          back === 0 &&
          !(there && address && (await fileReceived(tx, address, there.email, new Date(), { letIn: true })))
        )
          throw releaseOff();
      }
      // It may go on with another conversation than the one made for it while it was held.
      const [now] = await tx.select({ threadId: agentMailItems.threadId }).from(agentMailItems).where(mine);
      const place = { ...at, threadId: now?.threadId ?? threadId };
      // Who let it out has read it.
      await markThem(tx, actorId, orgId, theThread(place), undefined);
      // Once, for who let it out where it was held last.
      if (there?.letOut ?? wasHeld)
        await recordAudit(tx, {
          orgId,
          actor: { type: "person", id: actorId },
          action: "agent.email_released",
          target: { type: "agent", id: agentId },
          details: { threadId, itemId, reason: found.item.reason },
        });
      return place;
    });
    await publishListChanged(deps.pubsub, orgId, "email");
    await settleLine(deps, at);
    return readAgentEmailThread(db, actorId, orgId, agentId, place.threadId);
  }
  return readAgentEmailThread(db, actorId, orgId, agentId, threadId);
}

/**
 * Has the provider let go of an email it holds in quarantine, and reads it as it is then. `letOut`: whether this call
 * did; null for one nothing held there.
 */
async function letOutThere(
  orgId: string,
  item: AgentMailItem,
  address: AgentAddress | null,
): Promise<{ email: ReceivedMail; letOut: boolean | null }> {
  const email = await atProvider(orgId, item, address);
  if (email.verdict === "pending") throw stillHeld();
  // One it only marks suspicious it has delivered: nothing holds it but us.
  if (email.verdict !== "quarantined") return { email, letOut: null };
  const done = await agentMailFor(orgId)?.release(address?.inboxId ?? "", email.emailId);
  if (done === "held") throw stillHeld();
  const now = await atProvider(orgId, item, address);
  if (now.verdict === "quarantined") throw stillHeld();
  return { email: now, letOut: done === "released" };
}
