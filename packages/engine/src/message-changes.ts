import { holdEvents, type PubSub } from "@agenteschat/adapters";
import {
  and,
  arrayContains,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  rowsOf,
  type SQL,
  schema,
  sql,
  type Transaction,
  untimedTransaction,
} from "@agenteschat/db";
import { mentionsEveryone } from "@agenteschat/i18n/everyone";
import { currentHandles } from "./agents";
import { ARTIFACT_TRASH_DAYS, type ArtifactDeps, deleteArtifact, restoreArtifact } from "./artifacts";
import { recordAudit } from "./audit";
import { rewriteHandoffNotes } from "./browser/handoff";
import { MESSAGE_DELETED } from "./changed-messages";
import { postRefusal, requireAccessTo } from "./channels";
import { renameSessionOf } from "./code-sessions";
import { isConfidential, threadIsConfidential, unsealed } from "./confidential";
import { correctsReply, requoteCorrections } from "./context/feedback";
import { goesWithSources, notForgottenSql } from "./context/items";
import {
  type ForgottenProposal,
  forgetProposals,
  isOffered,
  type Proposal,
  proposalCard,
  proposalSettled,
  proposalsBack,
  restoreProposals,
} from "./context/proposals";
import { forgetSummariesOf } from "./context/summaries";
import { eligibleChannelAgents, mentionRequester, startOrJoinRun } from "./dispatch";
import { requireDmWriter } from "./dms";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent, publishListChanged, publishMessageChanged, publishMessageCreated } from "./events";
import { eraseForwards, type Followed, followForwards, followSources, noteTrashed } from "./forward";
import { forwardedOf, wordsGone, wordsGoneSql } from "./forwarded";
import { inMillisecondOf, PLACE_KEPT_MS } from "./message-place";
import { voiceOf } from "./message-preview";
import { versionsOf, withoutSecrets } from "./message-versions";
import { stillWaits } from "./message-waits";
import {
  channelRefsSql,
  copiesOf,
  fileIdsOf,
  freshCopies,
  getMessage,
  isThreadArchived,
  MAX_MESSAGE_LENGTH,
  type Message,
  type MessageView,
  messageView,
  parseChannelNames,
  parseMentionHandles,
  type QuoteRef,
  quotedRows,
  quotesKept,
  type ReplyRef,
  threadRoot,
  withMessageDetails,
} from "./messages";
import { didWork, tellRestarted } from "./no-ai";
import type { Notice } from "./notices";
import { cardGroups, dropQuestionContext } from "./notification-producers";
import { requoteNotifications } from "./notifications";
import { can } from "./organizations";
import { enqueue } from "./outbox";
import { maySql } from "./permissions";
import { rewriteAnswer } from "./questions";
import { renamedStop } from "./run-stopped";
import type { AgentRun } from "./runs";
import { indexAgain } from "./search";
import { closedRefusal } from "./standing";
import { conversationReaderSql } from "./task-access";
import { followThreadName, renameRangesOf, renewThreadTitle } from "./threads";
import { dropMessageVoice, type VoiceDeps } from "./voice";
import { syncWikiLinks } from "./wiki-links";
import { rewriteWorkUpdate } from "./works";
import { keptOrg } from "./workspace-deletion";

const {
  agentActions,
  agentRunSteps,
  agentMailItems,
  agentRuns,
  approvals,
  artifacts,
  channelMembers,
  channels,
  contextItems,
  issues,
  liveDocs,
  messages,
  messageVersions,
  missionDeliveries,
  messageForwards,
  missionReviews,
  organizations,
} = schema;

/**
 * Editing, deleting and bringing back a message (ADR 0336). The row in `messages` always says what the message says
 * now; what it said before is in `message_versions`, and a deleted row holds no words at all (the database's own
 * trigger, `messages_keep_deleted_empty`). Everything that copied its words is written again in the same transaction:
 * the replies and quotes, the inboxes, the search index, the summaries and what was remembered from it alone. A
 * message that passed it on elsewhere follows a delete, never an edit. Neither starts a run or tells anybody anew.
 */

/** How long a deleted message waits for Undo before its words are erased: as long as a file in the trash. */
export const DELETED_MESSAGE_DAYS = ARTIFACT_TRASH_DAYS;

/** The job that writes again the copies too far down a channel to be reached in the change's own transaction. */
export const MESSAGE_COPIES_JOB = "message.copies";

export interface MessageChangeDeps {
  db: Database;
  pubsub: PubSub;
  /** The files' store: a deleted message's own files go to the trash. Absent: this server keeps no files. */
  artifacts?: ArtifactDeps;
}

/** What else went with a deleted message, in its version's `meta.undo`. */
interface DeletedWith {
  mentionedUserIds: string[];
  /** What was learned from it: memory that came from other messages too is in the version of each of them. */
  learned: Forgotten[];
  /** Files uploaded for it alone. */
  fileIds: string[];
}

type ContextItem = typeof contextItems.$inferSelect;

/** One memory, or one note of an entity's profile, that went because all the messages it came from are deleted. */
interface Forgotten {
  /** Where it was: the lines it took out of each row, by their place among `of`. The place stays, empty. */
  rows: (Pick<ContextItem, "id" | "status" | "scopeId" | "subjectKey" | "title" | "link"> & {
    of: number;
    lines: [at: number, text: string][];
  })[];
  /** What the receipts of that memory said, by their id. */
  receipts?: Record<string, Record<string, unknown>>;
  proposals?: ForgottenProposal[];
  /** The right hand's messages that asked about those proposals, quoting the memory. */
  cards?: Pick<Message, "id" | "body" | "meta" | "mentionedUserIds">[];
}

const wrote = (m: Pick<Message, "authorType" | "authorUserId">, userId: string) =>
  m.authorType === "person" && m.authorUserId === userId;

/**
 * Who may delete a message: the person who wrote it; in a channel, whoever has `administrator` too, whoever wrote it, an
 * agent or an app included. Never somebody else's in a DM, a task's, a file's or a code session's conversation. `kind`:
 * the conversation's. Mirrored in packages/client (`lib/message-changes.ts`).
 */
export const mayDelete = (
  m: Pick<Message, "authorType" | "authorUserId">,
  who: { userId: string; administrator: boolean; kind: string },
) => wrote(m, who.userId) || (who.administrator && who.kind === "channel");

/** Roots the server writes in a person's name, which stand for a thread, a task, a file, a mission or a session. */
const STANDS_FOR = ["threadStart", "missionStart", "taskConversation", "fileConversation", "codeSession"];
export const standsForSomething = (m: Pick<Message, "meta">) => STANDS_FOR.some((key) => m.meta[key]);

/** Its words are the server's, a recording's, or an answer whose card keeps its own copy of it. */
const NOT_TYPED = ["routine", "routineBrief", "bodyCode", "choiceReply", "blockReply", "answersQuestionId"];
const editable = (m: Message) =>
  m.body.trim() !== "" &&
  !voiceOf(m.meta) &&
  !isConfidential(m.meta) &&
  !standsForSomething(m) &&
  !NOT_TYPED.some((key) => m.meta[key]);

/** The message, for who reads its conversation: to anyone else there is none. */
async function readBy(db: Database, userId: string, orgId: string, messageId: string) {
  const missing = () => new NotFoundError("Message not found");
  const message = await getMessage(db, orgId, messageId);
  if (!message) throw missing();
  return { message, ...(await requireAccessTo(db, userId, orgId, message.channelId, missing)) };
}

/** The message, for someone who may edit or delete it (or undo that), in a place still open to them. */
async function changeableBy(db: Database, userId: string, orgId: string, messageId: string, change: "edit" | "delete") {
  const { message, ...access } = await readBy(db, userId, orgId, messageId);
  const closed = closedRefusal(access.membership.standing);
  if (closed) throw closed;
  const administrator = can(access.membership, "administrator");
  if (change === "edit" && !wrote(message, userId))
    throw new ForbiddenError("Only the person who wrote a message changes it");
  if (!mayDelete(message, { userId, administrator, kind: access.channel.kind }))
    throw new ForbiddenError("Only the person who wrote a message or an administrator of its channel deletes it");
  if (await isThreadArchived(db, orgId, message.threadId ?? message.id)) {
    throw new ConflictError("This thread is archived: unarchive it to change it", "thread.archived");
  }
  return { message, ...access };
}

/** The row, locked, as it is now. */
async function locked(tx: Executor, m: Message): Promise<Message> {
  const [row] = await tx
    .select()
    .from(messages)
    .where(and(eq(messages.id, m.id), eq(messages.orgId, m.orgId), inMillisecondOf(messages.createdAt, m.createdAt)))
    .for("update");
  if (!row) throw new NotFoundError("Message not found");
  return row;
}

const NOW = sql`clock_timestamp()`;
const versionOf = (m: Message, kind: "edit" | "delete" | "restore", byUserId: string) => ({
  orgId: m.orgId,
  channelId: m.channelId,
  messageId: m.id,
  messageCreatedAt: m.createdAt,
  kind,
  byUserId,
  createdAt: NOW,
});

/** Changes what a message says. Its earlier words stay readable to whoever reads the conversation (`messageVersions`). */
export async function editMessage(
  deps: MessageChangeDeps,
  userId: string,
  orgId: string,
  messageId: string,
  input: { body: string },
): Promise<MessageView> {
  const { db } = deps;
  const { message, channel, membership, workspace } = await changeableBy(db, userId, orgId, messageId, "edit");
  if (message.deletedAt) throw new NotFoundError("Message not found");
  if (!can(membership, "post")) throw postRefusal(workspace);
  await requireDmWriter(db, orgId, membership, channel);
  if (!editable(message) || (await threadIsConfidential(db, orgId, message.threadId ?? message.id))) {
    throw new ConflictError("This message can't be edited", "message.not_editable");
  }
  const body = input.body.trim();
  if (body === "" && fileIdsOf(message.meta).length === 0 && !forwardedOf(message.meta))
    throw new ValidationError("Message is empty");
  if (body.length > MAX_MESSAGE_LENGTH) {
    throw new ValidationError(`Message is longer than ${MAX_MESSAGE_LENGTH} characters`, "message.too_long", {
      length: body.length,
      max: MAX_MESSAGE_LENGTH,
    });
  }
  const events = holdEvents(deps.pubsub);
  const edited = await db.transaction(async (tx) => {
    const before = await locked(tx, message);
    if (before.deletedAt) throw new NotFoundError("Message not found");
    if (before.body === body) return null;
    await tx
      .insert(messageVersions)
      .values({ ...versionOf(before, "edit", userId), body: withoutSecrets(before.body) });
    const everyone = before.meta.mentionsEveryone === true && mentionsEveryone(body);
    const named = await peopleNamed(tx, before, body);
    const [row] = await tx
      .update(messages)
      .set({
        body,
        meta: await metaFor(tx, before, body, everyone),
        // Only people: the agents it named were asked then, and an edit asks nobody.
        mentionedUserIds: everyone ? [...new Set([...before.mentionedUserIds, ...named])] : named,
        editedAt: NOW,
      })
      .where(and(eq(messages.id, before.id), inMillisecondOf(messages.createdAt, before.createdAt)))
      .returning();
    const after = row ?? (await locked(tx, before));
    const renamed = await settle({ db: tx, pubsub: events.pubsub }, before, after);
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "message.edited",
      target: { type: "message", id: before.id },
      details: { channelId: before.channelId },
    });
    return { after, renamed };
  });
  await events.flush();
  for (const root of edited?.renamed ?? []) await tell(deps, root, true);
  return tell(deps, edited?.after ?? message, edited !== null);
}

/** People an edited message names, by the rule of a new one (`mentioned_people` in `insertMessageWithRuns`). */
async function peopleNamed(tx: Executor, m: Message, body: string): Promise<string[]> {
  const handles = await currentHandles(tx, m.orgId, parseMentionHandles(body));
  if (handles.length === 0) return [];
  const { organizationMembers: om } = schema;
  const rows = await tx
    .select({ userId: om.userId })
    .from(om)
    .innerJoin(channels, eq(channels.id, m.channelId))
    .where(
      and(
        eq(om.orgId, m.orgId),
        inArray(om.handle, handles),
        m.authorUserId ? ne(om.userId, m.authorUserId) : undefined,
        or(
          sql`exists (select 1 from ${channelMembers} cm where cm.channel_id = ${channels.id} and cm.user_id = ${om.userId})`,
          and(eq(channels.kind, "channel"), maySql(om.orgId, om.userId, "administrator")),
          and(
            inArray(channels.kind, ["task", "file"]),
            conversationReaderSql(sql`${m.channelId}::uuid`, sql`${om.userId}`),
          ),
        ),
      ),
    );
  return rows.map((r) => r.userId);
}

/** What an edited message's meta says of its words, written again: its channels, its passages, the whole room. */
async function metaFor(tx: Executor, m: Message, body: string, everyone: boolean): Promise<Message["meta"]> {
  const { channelRefs: known, quotes, mentionsEveryone: _, ...meta } = m.meta;
  const names = parseChannelNames(body);
  const [found] =
    names.length > 0
      ? rowsOf<{ refs: { channelRefs?: Record<string, string> } }>(
          await tx.execute(sql`select ${channelRefsSql(m.orgId, m.channelId, names)} as refs`),
        )
      : [];
  // A channel renamed since keeps its link under the name written here.
  const refs = {
    ...Object.fromEntries(Object.entries((known ?? {}) as Record<string, string>).filter(([n]) => names.includes(n))),
    ...found?.refs.channelRefs,
  };
  const kept = Array.isArray(quotes) ? quotesKept(quotes as QuoteRef[], body) : [];
  return {
    ...meta,
    ...(everyone ? { mentionsEveryone: true } : {}),
    ...(Object.keys(refs).length > 0 ? { channelRefs: refs } : {}),
    ...(kept.length > 0 ? { quotes: kept } : {}),
  };
}

/** Deletes a message: its words leave the row at once and wait 30 days for Undo. Deleted already: nothing happens. */
export async function deleteMessage(deps: MessageChangeDeps, userId: string, orgId: string, messageId: string) {
  const { message } = await changeableBy(deps.db, userId, orgId, messageId, "delete");
  if (standsForSomething(message)) {
    throw new ConflictError("This message stands for something else and can't be deleted", "message.not_deletable");
  }
  const events = holdEvents(deps.pubsub);
  const gone = await deps.db.transaction(async (tx) => {
    const before = await locked(tx, message);
    if (before.deletedAt) return null;
    if (before.authorType !== "person" && (await stillWaits(tx, before)))
      throw new ConflictError("This message still waits for someone: settle it first", "message.waiting");
    const held = { db: tx, pubsub: events.pubsub };
    const [after] = await tx
      .update(messages)
      .set({ deletedAt: NOW })
      .where(and(eq(messages.id, before.id), inMillisecondOf(messages.createdAt, before.createdAt)))
      .returning();
    if (!after) throw new NotFoundError("Message not found");
    const own = await forgetLearned(held, before);
    const passedOn = await followForwards(tx, before);
    const renamed = await settle(held, before, after);
    const theirs = await settlePassedOn(held, passedOn);
    renamed.push(...theirs.renamed);
    const learned = [...own.learned, ...theirs.learned];
    const proposals = [...own.proposals, ...theirs.proposals];
    const files = deps.artifacts && { ...deps.artifacts, ...held };
    const fileIds: string[] = [];
    // Once no message that passed it on shows its files anymore. One this person may not delete stays.
    if (files)
      for (const id of await filesOfItsOwn(tx, before))
        if (await deleteArtifact(files, userId, orgId, id).catch(refusedOnly)) fileIds.push(id);
    const undo: DeletedWith = {
      mentionedUserIds: before.mentionedUserIds,
      learned,
      fileIds,
    };
    await tx
      .insert(messageVersions)
      .values({ ...versionOf(before, "delete", userId), body: before.body, meta: { ...before.meta, undo } });
    if (files) for (const copy of passedOn) await trashCopies(files, copy);
    if (learned.length > 0) await publishListChanged(events.pubsub, orgId, "memory");
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "message.deleted",
      target: { type: "message", id: before.id },
      details: { channelId: before.channelId, author: messageView(before).author },
    });
    await tellGone(held, after);
    return { renamed, proposals };
  });
  await events.flush();
  for (const root of gone?.renamed ?? []) await tell(deps, root, true);
  for (const p of gone?.proposals ?? []) await proposalSettled(deps, { ...p, status: "stale" }).catch(() => {});
}

/** Whoever deletes a message may not delete the files made for it: those stay in the Drive. */
const refusedOnly = (error: unknown) => {
  if (error instanceof ForbiddenError || error instanceof NotFoundError) return null;
  throw error;
};

/** What copied the words that left these forwarded messages follows, as for a message of its own (`settle`). */
async function settlePassedOn(held: { db: Transaction; pubsub: PubSub }, passedOn: Followed[]) {
  const renamed: Message[] = [];
  const learned: Forgotten[] = [];
  const proposals: Proposal[] = [];
  for (const { before, after } of passedOn) {
    renamed.push(after, ...(await settle(held, before, after)));
    if (!wordsGone(after)) continue;
    const its = await forgetLearned(held, after);
    learned.push(...its.learned);
    proposals.push(...its.proposals);
  }
  return { renamed, learned, proposals };
}

/** Undo of a delete, for who deleted it, while its words are kept. Not deleted: it is answered as it is. */
export async function restoreMessage(
  deps: MessageChangeDeps,
  userId: string,
  orgId: string,
  messageId: string,
): Promise<MessageView> {
  const { message } = await changeableBy(deps.db, userId, orgId, messageId, "delete");
  const events = holdEvents(deps.pubsub);
  const back = await deps.db.transaction(async (tx) => {
    const before = await locked(tx, message);
    if (!before.deletedAt) return null;
    const [kept] = await tx
      .select()
      .from(messageVersions)
      .where(
        and(
          eq(messageVersions.orgId, orgId),
          eq(messageVersions.messageId, before.id),
          eq(messageVersions.kind, "delete"),
          // Of what it passed on, not of the message itself.
          sql`not ${messageVersions.meta} ? 'passedOn'`,
        ),
      )
      .orderBy(desc(messageVersions.createdAt))
      .limit(1);
    // The last delete alone counts: its writer may have deleted it once before, and brought it back.
    if (kept && kept.byUserId !== userId)
      throw new ForbiddenError("Only the person who deleted a message brings it back");
    // Its thread became confidential meanwhile (ADR 0190): its words would come back unsealed.
    const sealed = !kept?.meta.confidential && (await threadIsConfidential(tx, orgId, before.threadId ?? before.id));
    if (!kept || sealed) throw new NotFoundError("This message can't come back", "message.erased");
    const { undo, ...meta } = kept.meta as Record<string, unknown> & { undo: DeletedWith };
    const [restored] = await tx
      .update(messages)
      .set({
        deletedAt: null,
        body: kept.body,
        meta: { ...meta, ...(await freshCopies(tx, orgId, meta)) },
        mentionedUserIds: undo.mentionedUserIds,
      })
      .where(and(eq(messages.id, before.id), inMillisecondOf(messages.createdAt, before.createdAt)))
      .returning();
    if (!restored) throw new NotFoundError("Message not found");
    // What it passes on may be gone meanwhile.
    const own = await followSources(tx, restored, undo.fileIds);
    const after = own?.after ?? restored;
    // That it was deleted and came back stays on record; its words are in the row again.
    await tx.update(messageVersions).set({ body: "", meta: {} }).where(eq(messageVersions.id, kept.id));
    await tx.insert(messageVersions).values(versionOf(before, "restore", userId));
    const held = { db: tx, pubsub: events.pubsub };
    const renamed = await settle(held, before, after);
    const passedOn = await followForwards(tx, after);
    for (const copy of passedOn) renamed.push(copy.after, ...(await settle(held, copy.before, copy.after)));
    const files = deps.artifacts && { ...deps.artifacts, ...held };
    if (files) for (const copy of [...(own ? [own] : []), ...passedOn]) await trashCopies(files, copy);
    const { proposals, cards } = await rememberAgain(held, orgId, undo.learned);
    const asked: Awaited<ReturnType<typeof askAgain>> = [];
    for (const m of [after, ...passedOn.map((copy) => copy.after)])
      if (!wordsGone(m)) asked.push(...(await askAgain(tx, m)));
    if (undo.learned.length > 0) await publishListChanged(events.pubsub, orgId, "memory");
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "message.restored",
      target: { type: "message", id: before.id },
      details: { channelId: before.channelId },
    });
    const shown = new Set(fileIdsOf(after.meta));
    return {
      after,
      fileIds: undo.fileIds.filter((id) => shown.has(id)),
      copies: [own, ...passedOn].flatMap((copy) => copy?.back ?? []),
      changed: [...renamed, ...cards],
      proposals,
      asked,
    };
  });
  await events.flush();
  for (const m of back?.changed ?? []) await tell(deps, m, true);
  if (back) await proposalsBack(deps, back.proposals).catch(() => {});
  // One that can't come back (deleted for good meanwhile, no storage left) says so on the message, as any removed file.
  if (deps.artifacts) {
    for (const id of back?.fileIds ?? [])
      await restoreArtifact(deps.artifacts, userId, orgId, id).catch(() => undefined);
    // Of whoever passed it on, who may not be here to open them anymore.
    for (const id of back?.copies ?? []) await restoreArtifact(deps.artifacts, null, orgId, id).catch(() => undefined);
  }
  const view = await tell(deps, back?.after ?? message, back !== null);
  for (const { old, ...started } of back?.asked ?? []) await tellRestarted(deps, old, started);
  return view;
}

/**
 * The agents whose run ended because the message was gone (`MESSAGE_DELETED`) are asked again: a run that did nothing
 * gives its place to a new one, as one message starts one run per agent. Not one that did something, which would be done
 * twice; nor an agent the person no longer reaches there; nor a day later, when nobody waits for that answer anymore.
 */
const ASK_AGAIN_MS = 86_400_000;
async function askAgain(tx: Executor, m: Message) {
  const ended = await tx
    .select({
      run: agentRuns,
      // Spelled out: a one-table select renders its columns unqualified.
      askedOnce: sql<boolean>`exists (select 1 from ${agentRunSteps} s where s.run_id = "agent_runs".id
        and s.data ? 'askedOnce')`,
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, m.orgId),
        eq(agentRuns.triggerMessageId, m.id),
        eq(agentRuns.status, "done"),
        gt(agentRuns.finishedAt, new Date(Date.now() - ASK_AGAIN_MS)),
        sql`exists (select 1 from ${agentRunSteps} s where s.run_id = ${agentRuns.id}
          and s.data->'continuation'->>'rule' = ${MESSAGE_DELETED})`,
      ),
    );
  const asked: { old: AgentRun; runId: string; created: AgentRun | null }[] = [];
  if (ended.length === 0) return asked;
  const reached = await eligibleChannelAgents(
    tx,
    m.orgId,
    m.channelId,
    ended.map((r) => r.run.agentId),
    {
      requesterUserId: m.authorUserId ?? (await mentionRequester(tx, m)),
      askedOnce: ended.flatMap((r) => (r.askedOnce ? [r.run.agentId] : [])),
    },
  );
  for (const { run: old } of ended) {
    if (!reached.some((a) => a.id === old.agentId) || (await didWork(tx, old.id, true))) continue;
    await tx.delete(agentRuns).where(eq(agentRuns.id, old.id));
    const next = await startOrJoinRun(tx, m, old.agentId, old.trigger, { after: old });
    if (!next) continue;
    if ("created" in next) asked.push({ old, runId: next.created.id, created: next.created });
    else asked.push({ old, runId: next.joined, created: null });
  }
  return asked;
}

/** What a message has said, its words now first: for whoever reads the conversation. */
export async function messageVersionsOf(
  db: Database,
  userId: string,
  orgId: string,
  messageId: string,
): Promise<{ body: string; at: string }[]> {
  const { message } = await readBy(db, userId, orgId, messageId);
  if (message.deletedAt || isConfidential(message.meta)) throw new NotFoundError("Message not found");
  return versionsOf(db, message);
}

// ── What depends on it ───────────────────────────────────────────────────────

/** Where the lists show a message: a root whose thread goes on is a row of Threads too. */
const listedAt = (m: Message) => ({ channelId: m.channelId, threadId: m.threadId ?? m.id });

async function tell(deps: MessageChangeDeps, message: Message, changed: boolean): Promise<MessageView> {
  const [view = messageView(message)] = await withMessageDetails(deps.db, message.orgId, [message]);
  if (changed) {
    await publishMessageCreated(deps.pubsub, view, { changed: true, byWriter: true, activity: false });
    await publishMessageChanged(deps.pubsub, listedAt(message));
  }
  return view;
}

/** A message is gone from the screens. With a reply still there it leaves its place, for its thread. */
async function tellGone(deps: { db: Database; pubsub: PubSub }, m: Message) {
  const replied = m.threadId === null && (await threadRoot(deps.db, m.orgId, m.id)) !== null;
  await publishChannelEvent(deps.pubsub, {
    type: "message.deleted",
    channelId: m.channelId,
    threadId: m.threadId,
    messageId: m.id,
    ...(replied ? { tombstone: messageView(m) } : {}),
  });
  await publishMessageChanged(deps.pubsub, listedAt(m));
}

/**
 * Everything that holds a copy of a message's words says what it says now. Same steps for each of the three changes.
 * Returns the first messages of threads named by its words, whose own words changed with them.
 */
async function settle(deps: { db: Database; pubsub: PubSub }, before: Message, after: Message): Promise<Message[]> {
  const { db: tx } = deps;
  const { orgId, id } = after;
  // First: some of what follows is named by the title.
  await renewThreadTitle(tx, after);
  const next = await rewriteCopies(tx, after, null);
  if (next) await enqueue(tx, { orgId, kind: MESSAGE_COPIES_JOB, payload: { messageId: id, after: next } });
  await syncWikiLinks(tx, orgId, { type: "message", id, channelId: after.channelId }, after.body);
  await indexAgain(tx, orgId, "message", [id]);
  await forgetSummariesOf(tx, after);
  await rewriteAnswers(deps, before, after);
  await renameSessionOf(deps, before, after);
  // Brought back, a message has no news to give again: its items went with it.
  if (!wordsGone(before)) await requoteNotifications(deps, after, cardGroups(before));
  if (after.deletedAt && before.authorType === "agent") {
    await dropQuestionContext(tx, before);
    await requoteCorrections(tx, before, true);
    await rewriteWorkUpdate(deps, before, null);
  } else if (before.deletedAt && after.authorType === "agent") {
    await requoteCorrections(tx, after, false);
    await rewriteWorkUpdate(deps, after, after.body);
  }
  await followThreadName(deps, { ...after, id: after.threadId ?? id });
  const renamed: Message[] = [];
  for (const root of await renameRangesOf(tx, before, after))
    renamed.push(root.after, ...(await settle(deps, root.before, root.after)));
  return renamed;
}

/**
 * A message that answered an agent's card is kept on it: the question it answered (`meta.answersQuestionId`), or the
 * browser help it ended (its note, of a run it went into).
 */
async function rewriteAnswers(deps: { db: Database; pubsub: PubSub }, before: Message, after: Message) {
  const { answersQuestionId, steeredRunIds } = (after.deletedAt ? before : after).meta;
  if (typeof answersQuestionId === "string") {
    const answer = after.deletedAt ? null : unsealed(after).body;
    await rewriteAnswer(deps, after.orgId, answersQuestionId, answer);
  }
  if (Array.isArray(steeredRunIds) && steeredRunIds.length > 0)
    await rewriteHandoffNotes(deps, after.orgId, steeredRunIds.map(String), [
      unsealed(before).body,
      unsealed(after).body,
    ]);
}

/** Messages of a channel looked at in one statement. */
const COPIES_PAGE = 5_000;

type CopiesCursor = { at: string; id: string };

/**
 * The replies to a message, the messages that quote it and the notes that a task of its thread was stopped (named by
 * the thread, `renamedStop`), all in its own channel and after it, say what it says now: agents read them from the row,
 * so nothing patched at read time is enough. One page of the channel, in the order of its index on
 * `(channel_id, created_at)`: a page costs the same however long the channel, and the job walks the rest
 * (`rewriteAllCopies`). No index leads to a message's copies: one on `meta` would make every update of any message's
 * `meta` rewrite all its indexes, for something as rare as this. Returns where the next page starts, or null at the end.
 */
async function rewriteCopies(tx: Executor, m: Message, after: CopiesCursor | null): Promise<CopiesCursor | null> {
  const from = after ?? { at: new Date(m.createdAt.getTime() - PLACE_KEPT_MS).toISOString(), id: m.id };
  const [page] = rowsOf<{
    n: number;
    end: CopiesCursor | null;
    hits: { id: string; at: string; replyTo?: ReplyRef; quotes?: QuoteRef[]; stop?: Notice }[];
  }>(await tx.execute(copiesPageSql(m, from, after !== null)));
  if (!page) return null;
  if (page.hits.length > 0) {
    // Held: a delete that comes now writes these again after this page did.
    const [source] = await quotedRows(tx, m.orgId, [m.id], { hold: true });
    for (const hit of page.hits) {
      const stop = hit.stop ? await renamedStop(tx, hit.stop) : null;
      const now = stop ? { notice: stop } : copiesOf(hit, m.id, source);
      if (!now) continue;
      await tx
        .update(messages)
        .set({ meta: sql`${messages.meta} || ${JSON.stringify(now)}::jsonb`, ...(stop ? { body: stop.text } : {}) })
        .where(
          and(eq(messages.id, hit.id), sql`${messages.createdAt} = ${hit.at}::timestamptz`, isNull(messages.deletedAt)),
        );
    }
  }
  return Number(page.n) < COPIES_PAGE ? null : page.end;
}

/** The page `rewriteCopies` reads: how many messages, where it ends, and those that name `m`. */
export const copiesPageSql = (
  m: Pick<Message, "id" | "orgId" | "channelId" | "threadId">,
  from: CopiesCursor,
  past: boolean,
) =>
  sql`with page as materialized (
      select c.id, c.created_at, c.meta->'replyTo' as reply, c.meta->'quotes' as quotes,
        case when c.meta->'notice'->>'kind' = 'run_stopped' then c.meta->'notice' end as stop from ${messages} c
      where c.org_id = ${m.orgId}::uuid and c.channel_id = ${m.channelId}::uuid and c.created_at >= ${from.at}::timestamptz
        ${past ? sql`and (c.created_at, c.id) > (${from.at}::timestamptz, ${from.id}::uuid)` : sql``}
      order by c.created_at, c.id limit ${COPIES_PAGE}
    )
    select (select count(*)::int from page) as n,
      (select json_build_object('at', created_at::text, 'id', id) from page order by created_at desc, id desc limit 1) as "end",
      coalesce((select json_agg(json_build_object('id', id, 'at', created_at::text, 'replyTo', reply, 'quotes', quotes, 'stop', stop))
        from page where reply->>'messageId' = ${m.id}
          or quotes @> ${JSON.stringify([{ source: { messageId: m.id } }])}::jsonb
          or (stop is not null and exists (select 1 from ${agentRuns} r where r.id = (stop->'refs'->>'runId')::uuid
            and r.thread_root_id = ${m.threadId ?? m.id}::uuid))), '[]'::json) as hits`;

/** Job `MESSAGE_COPIES_JOB`: the rest of a long channel, a page at a time, from the message as it is at each. */
export async function rewriteAllCopies(db: Database, orgId: string, messageId: string, after: CopiesCursor) {
  for (let at: CopiesCursor | null = after; at; ) {
    const message = await getMessage(db, orgId, messageId);
    if (!message) return;
    const from: CopiesCursor = at;
    at = await db.transaction((tx) => rewriteCopies(tx, message, from));
  }
}

const SUMMARIES = ["thread_summary", "period_summary"] as const;

/**
 * Empties what was remembered from this message, unless it came from another one still there too or it is the agent's
 * own (`goesWithSources`): people and agents open archived memory. Every version of it, and what quotes it. Kept for
 * Undo in the version of every message it came from, as the lines it took: any of them back brings it back, and
 * nothing another message's delete took. Returns what it is for this message, and the proposals that went.
 */
async function forgetLearned(deps: { db: Database; pubsub: PubSub }, m: Message) {
  const { db: tx } = deps;
  const { orgId } = m;
  const held = (which: SQL | undefined) =>
    tx
      .select()
      .from(contextItems)
      .where(and(eq(contextItems.orgId, orgId), notForgottenSql(), which))
      .orderBy(contextItems.id)
      .for("update");
  const learned = await held(
    and(arrayContains(contextItems.sourceIds, [m.id]), notInArray(contextItems.kind, [...SUMMARIES])),
  );
  if (learned.length === 0) return { learned: [], proposals: [] };
  // A profile keeps notes from many threads, a line each, in versions that share the name it is about.
  const entities = [...new Set(learned.flatMap((i) => (i.kind === "entity_profile" && i.scopeId ? [i.scopeId] : [])))];
  const profiles =
    entities.length > 0
      ? await held(and(eq(contextItems.kind, "entity_profile"), inArray(contextItems.scopeId, entities)))
      : [];
  // Asked once the rows are held: of two messages deleted at the same time, the second sees that the first is gone.
  const nothingLeft = await tx
    .select({ id: contextItems.id })
    .from(contextItems)
    .where(
      and(
        eq(contextItems.orgId, orgId),
        inArray(contextItems.id, [...new Set([...learned, ...profiles].map((i) => i.id))]),
        sql`not exists (select 1 from unnest(${contextItems.sourceIds}) as s(id) where not exists (
          select 1 from ${messages} g where g.org_id = ${orgId}::uuid and g.id = s.id and ${wordsGoneSql(sql`g`)}))`,
      ),
    );
  const gone = new Set(nothingLeft.map((i) => i.id));
  /** What goes: a whole row (`line` null), or a line of each of a profile's versions. */
  const goes: { sourceIds: string[]; rows: ContextItem[]; line: string | null }[] = learned
    .filter((i) => i.kind !== "entity_profile" && gone.has(i.id) && goesWithSources(i) && !correctsReply(i, m.id))
    .map((i) => ({ sourceIds: i.sourceIds, rows: [i], line: null }));
  // A version of a profile names the messages of its last line, which the later versions repeat. The line goes from all
  // of them, unless one still there says the same.
  for (const entity of entities) {
    const its = profiles.filter((i) => i.scopeId === entity);
    const notes = new Map<string, ContextItem[]>();
    for (const i of its) {
      // A person's version is their own words, and its last line may be any.
      if (i.sourceIds.length === 0 || i.createdByKind === "person") continue;
      const line = i.content.split("\n").at(-1) ?? "";
      notes.set(line, [...(notes.get(line) ?? []), i]);
    }
    // Its own note may be gone already, its place left empty.
    for (const [line, from] of notes)
      if (line && from.every((i) => gone.has(i.id)))
        goes.push({
          sourceIds: [...new Set(from.flatMap((i) => i.sourceIds))],
          rows: its.filter((i) => i.content.split("\n").includes(line)),
          line,
        });
  }
  const left = new Map<ContextItem, string[]>();
  const forgotten = goes.map(({ sourceIds, rows, line }) => {
    const kept: Forgotten = {
      rows: rows.map((item) => {
        const lines = left.get(item) ?? item.content.split("\n");
        left.set(item, lines);
        const taken = lines.flatMap((l, at): [number, string][] =>
          l && (line === null || l === line) ? [[at, l]] : [],
        );
        for (const [at] of taken) lines[at] = "";
        const { id, status, scopeId, subjectKey, title, link } = item;
        return { id, status, scopeId, subjectKey, title, link, of: lines.length, lines: taken };
      }),
    };
    return { sourceIds, line, kept };
  });
  const [changed, emptied]: [string[], string[]] = [[], []];
  for (const [{ id, kind }, lines] of left) {
    const stays = lines.some(Boolean);
    (stays ? changed : emptied).push(id);
    await tx
      .update(contextItems)
      .set({
        content: stays ? lines.join("\n") : "",
        updatedAt: new Date(),
        ...(stays
          ? {}
          : {
              status: "archived" as const,
              title: "",
              subjectKey: "",
              link: null,
              // A profile's is the name it is about.
              ...(kind === "entity_profile" ? { scopeId: null } : {}),
            }),
      })
      .where(eq(contextItems.id, id));
  }
  await indexAgain(tx, orgId, "context_item", [...changed, ...emptied]);

  const receipts = await forgetReceipts(tx, orgId, new Set(emptied), [...left.keys()]);
  const proposals = await forgetProposals(tx, orgId, emptied);
  for (const { line, kept } of forgotten) {
    const id = kept.rows[0]?.id;
    if (line !== null || !id) continue;
    kept.receipts = receipts.get(id);
    const its = proposals.filter((p) => p.itemIds.includes(id));
    kept.proposals = its.map(({ id, status, proposedText, diff, review }) => ({
      id,
      status,
      proposedText,
      diff,
      review,
    }));
    kept.cards = [];
    for (const p of its) {
      const card = isOffered(p) ? await proposalCard(tx, p) : null;
      const before = card ? await getMessage(tx, orgId, card.messageId) : null;
      if (!before || before.deletedAt) continue;
      const { id, body, meta, mentionedUserIds } = before;
      kept.cards.push({ id, body, meta, mentionedUserIds });
      const [after] = await tx.update(messages).set({ deletedAt: NOW }).where(eq(messages.id, id)).returning();
      if (!after) continue;
      await settle(deps, before, after);
      await tellGone(deps, after);
    }
  }
  for (const { sourceIds, kept } of forgotten) {
    const others = sourceIds.filter((id) => id !== m.id);
    if (others.length === 0) continue;
    // One that only passed a deleted message on has no version of its own: that one's Undo brings it back.
    const passed = await tx
      .select({ ids: messageForwards.sourceIds })
      .from(messageForwards)
      .where(and(eq(messageForwards.orgId, orgId), inArray(messageForwards.messageId, others)));
    others.push(...passed.flatMap((f) => f.ids).filter((id) => id !== m.id));
    await keepLearned(tx, orgId, others, [kept]);
  }
  return { learned: forgotten.map((f) => f.kept), proposals };
}

/** Adds what was remembered from messages deleted before to what their Undo brings back. */
const keepLearned = (tx: Executor, orgId: string, messageIds: string[], learned: Forgotten[]) =>
  tx
    .update(messageVersions)
    .set({
      meta: sql`jsonb_set(${messageVersions.meta}, '{undo,learned}', (${messageVersions.meta}->'undo'->'learned') || ${JSON.stringify(learned)}::jsonb)`,
    })
    .where(
      and(
        eq(messageVersions.orgId, orgId),
        inArray(messageVersions.messageId, messageIds),
        eq(messageVersions.kind, "delete"),
        // One that came back holds nothing.
        sql`${messageVersions.meta} ? 'undo'`,
      ),
    );

/**
 * The receipts under the agent's reply ("saved to memory: …") quote the memory, and the one it replaced. Returns what
 * they said, by the memory they quoted.
 */
async function forgetReceipts(
  tx: Executor,
  orgId: string,
  ids: Set<string>,
  items: ContextItem[],
): Promise<Map<string, Record<string, Record<string, unknown>>>> {
  const said = new Map<string, Record<string, Record<string, unknown>>>();
  if (ids.size === 0) return said;
  const targets = [...new Set([...ids, ...items.flatMap((i) => i.supersededBy ?? [])])];
  const rows = await tx
    .select()
    .from(agentActions)
    .where(
      and(
        eq(agentActions.orgId, orgId),
        eq(agentActions.targetType, "memory"),
        inArray(agentActions.targetId, targets),
      ),
    );
  for (const { id, targetId, params, before } of rows) {
    const gone: Record<string, string> = {};
    for (const key of ["text", "previousText"]) {
      const itemId = key === "text" ? targetId : String(before?.itemId);
      if (typeof params[key] !== "string" || !ids.has(itemId)) continue;
      const its = said.get(itemId) ?? {};
      said.set(itemId, { ...its, [id]: { ...its[id], [key]: params[key] } });
      gone[key] = "…";
    }
    if (Object.keys(gone).length > 0)
      await tx
        .update(agentActions)
        .set({ params: { ...params, ...gone } })
        .where(eq(agentActions.id, id));
  }
  return said;
}

/**
 * Puts back what `forgetLearned` took, each line where it was. What is there already stays as it is: another of its
 * messages came back first. Returns the proposals that are there again and the messages to show again.
 */
async function rememberAgain(deps: { db: Database; pubsub: PubSub }, orgId: string, learned: Forgotten[]) {
  const { db: tx } = deps;
  const back: { proposals: Proposal[]; cards: Message[] } = { proposals: [], cards: [] };
  const ids = new Set<string>();
  // The last one says how it was most lately, when a message was deleted more than once.
  for (const { rows, receipts, proposals, cards } of [...learned].reverse()) {
    let restored = false;
    for (const { id, of, lines: taken, ...was } of rows) {
      const [item] = await tx
        .select()
        .from(contextItems)
        .where(and(eq(contextItems.orgId, orgId), eq(contextItems.id, id)))
        .for("update");
      if (!item) continue;
      const lines = item.content === "" ? Array<string>(of).fill("") : item.content.split("\n");
      const empty = taken.filter(([at]) => lines[at] === "");
      if (empty.length === 0) continue;
      for (const [at, text] of empty) lines[at] = text;
      await tx
        .update(contextItems)
        .set({
          content: lines.join("\n"),
          updatedAt: new Date(),
          ...(item.content === "" ? { ...was, ...(item.supersededBy ? { status: "archived" as const } : {}) } : {}),
        })
        .where(eq(contextItems.id, id));
      ids.add(id);
      restored = true;
    }
    if (!restored) continue;
    for (const [id, said] of Object.entries(receipts ?? {}))
      await tx
        .update(agentActions)
        .set({ params: sql`${agentActions.params} || ${JSON.stringify(said)}::jsonb` })
        .where(and(eq(agentActions.orgId, orgId), eq(agentActions.id, id)));
    back.proposals.push(...(await restoreProposals(tx, orgId, proposals ?? [])));
    for (const { id, ...said } of cards ?? []) {
      const before = await getMessage(tx, orgId, id);
      if (!before?.deletedAt) continue;
      const [after] = await tx
        .update(messages)
        .set({ ...said, deletedAt: null })
        .where(eq(messages.id, id))
        .returning();
      if (after) back.cards.push(after, ...(await settle(deps, before, after)));
    }
  }
  await indexAgain(tx, orgId, "context_item", [...ids]);
  return back;
}

/** An upload waits this long in a draft at most to count as made for the message that carries it. */
const DRAFT_MS = 86_400_000;
/** The most messages of the workspace looked at to tell that no other one carries a file. */
const FILE_SEARCH = 5_000;

/** What an agent makes for the Drive that nobody writes in afterwards: not a live file, nor a card of the conversation. */
const MADE_KINDS = ["table", "diff", "html", "diagram"] as const;

/**
 * The files made for this message and used nowhere else: its writer's (a person's upload, a file the agent made, never
 * a live one), in this conversation, never filed in a folder, changed, shared or talked about, on no other message of
 * the workspace, on no task, in no mission's delivery and in no email an agent sent or waits to send (ADR 0333). In
 * doubt it stays: it is still theirs to delete in the Drive. `ids`: only these of them.
 */
async function filesOfItsOwn(tx: Executor, m: Message, ids = fileIdsOf(m.meta)): Promise<string[]> {
  const author = m.authorUserId ?? m.authorAgentId;
  if (ids.length === 0 || !author) return [];
  const [task] = await tx
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.orgId, m.orgId), sql`${issues.source}->>'messageId' = ${m.id}`))
    .limit(1);
  if (task) return [];
  const files = await tx
    .select({ id: artifacts.id, createdAt: artifacts.createdAt })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.orgId, m.orgId),
        inArray(artifacts.id, ids),
        // A copy made to pass a message on may be of any kind: a live file nobody has written in since.
        sql`(${artifacts.kind} = 'file' or (${m.authorType === "agent"} and ${inArray(artifacts.kind, [...MADE_KINDS])})
          or (exists (select 1 from ${messageForwards} f where f.message_id = ${m.id}::uuid
            and f.brought->'files' @> jsonb_build_array(jsonb_build_object('id', ${artifacts.id}, 'copied', true)))
          and not exists (select 1 from ${liveDocs} d where d.artifact_id = ${artifacts.id} and d.edited_at > d.created_at)))`,
        eq(artifacts.channelId, m.channelId),
        eq(artifacts.createdByType, m.authorType),
        eq(artifacts.createdById, author),
        eq(artifacts.currentVersion, 1),
        eq(artifacts.share, "conversation"),
        isNull(artifacts.folderId),
        isNull(artifacts.conversationChannelId),
        isNull(artifacts.deletedAt),
        sql`${artifacts.createdAt} > ${new Date(m.createdAt.getTime() - DRAFT_MS).toISOString()}::timestamptz`,
      ),
    );
  const emailed = (file: { id: string; createdAt: Date }) => sql`exists (select 1 from ${agentMailItems} e
      where e.org_id = ${m.orgId}::uuid and e.direction = 'out' and e.at >= ${file.createdAt.toISOString()}::timestamptz
        and strpos(e.attachments::text, ${file.id}) > 0)
    or exists (select 1 from ${approvals} p where p.org_id = ${m.orgId}::uuid and p.status = 'pending'
      and strpos(p.params::text, ${file.id}) > 0)`;
  const own: string[] = [];
  for (const file of files) {
    const attached = (t: typeof issues | typeof missionReviews | typeof missionDeliveries) =>
      sql`exists (select 1 from ${t} t where t.org_id = ${m.orgId}::uuid and t.artifact_ids @> array[${file.id}::uuid])`;
    // Channel by channel, in the order of its index: no index leads to a workspace's messages by date.
    const [seen] = rowsOf<{ n: number; used: boolean | null }>(
      await tx.execute(sql`select count(*)::int as n, bool_or(x.files @> ${JSON.stringify([{ id: file.id }])}::jsonb)
          or ${attached(issues)} or ${attached(missionReviews)} or ${attached(missionDeliveries)} or ${emailed(file)} as used
        from (select o.files from ${channels} c cross join lateral (
            select o.meta->'artifacts' as files from ${messages} o
            where o.org_id = ${m.orgId}::uuid and o.channel_id = c.id
              and o.created_at >= ${file.createdAt.toISOString()}::timestamptz and o.id <> ${m.id}::uuid
              and o.deleted_at is null
            order by o.created_at limit ${FILE_SEARCH + 1}) o
          where c.org_id = ${m.orgId}::uuid limit ${FILE_SEARCH + 1}) x`),
    );
    if (Number(seen?.n ?? 0) <= FILE_SEARCH && !seen?.used) own.push(file.id);
  }
  return own;
}

/**
 * The copies made for a message that passed a deleted one on go to the trash with its words, by the rule of a message's
 * own files. By this server: who passed it on may not be here anymore.
 */
async function trashCopies(files: ArtifactDeps, { before, hidden }: Followed) {
  if (hidden.length === 0) return;
  const ids = await filesOfItsOwn(files.db, before, hidden);
  for (const id of ids) await deleteArtifact(files, null, before.orgId, id);
  if (ids.length > 0) await noteTrashed(files.db, before.id, ids);
}

// ── Erasing ──────────────────────────────────────────────────────────────────

const PRUNE_PAGE = 500;

/**
 * The daily erase: a message deleted more than `DELETED_MESSAGE_DAYS` ago loses every version of it, and its recording;
 * one that came back, only the note that it did. A workspace kept from deletion keeps its own. What an edited message
 * said before stays as long as the message does.
 */
export async function pruneMessageVersions(
  deps: { db: Database; blobs?: VoiceDeps["blobs"] },
  now = new Date(),
): Promise<number> {
  const { db } = deps;
  const cutoff = new Date(now.getTime() - DELETED_MESSAGE_DAYS * 86_400_000);
  let erased = 0;
  for (;;) {
    const due = await db
      .select({ version: messageVersions })
      .from(messageVersions)
      .innerJoin(organizations, eq(organizations.id, messageVersions.orgId))
      .where(and(ne(messageVersions.kind, "edit"), lt(messageVersions.createdAt, cutoff), sql`not ${keptOrg}`))
      .orderBy(messageVersions.createdAt)
      .limit(PRUNE_PAGE);
    for (const { version: v } of due) {
      const gone = await db.transaction(async (tx) => {
        // Held and asked again, as Undo holds it: one that came back since the page was read keeps what it has.
        const [m] = await tx
          .select({ deletedAt: messages.deletedAt })
          .from(messages)
          .where(
            and(
              eq(messages.orgId, v.orgId),
              eq(messages.id, v.messageId),
              inMillisecondOf(messages.createdAt, v.messageCreatedAt),
            ),
          )
          .for("update");
        const erase = v.kind === "delete" && !!m?.deletedAt && m.deletedAt <= cutoff;
        if (erase && v.meta.voice) await dropMessageVoice({ ...deps, db: tx }, v);
        await tx
          .delete(messageVersions)
          .where(erase ? eq(messageVersions.messageId, v.messageId) : eq(messageVersions.id, v.id));
        if (erase) await tx.delete(messageForwards).where(eq(messageForwards.messageId, v.messageId));
        return erase;
      });
      if (gone) erased++;
    }
    if (due.length < PRUNE_PAGE) break;
  }
  await eraseForwards(db);
  return erased;
}

// ── What was passed on before `message_forwards` ─────────────────────────────

/** Before it nothing was forwarded (ADR 0337). */
const FORWARDING_SINCE = "2026-12-25T00:00:00Z";
/** The longest the files of a forwarded message took to be copied before it was written. */
const COPYING_MS = 10 * 60_000;

/**
 * Once after an upgrade (`BootTask`): a message a server from before `message_forwards` passed on gets its row, by the
 * original its card names, and loses the words when that one was deleted meanwhile. Every file and GIF on it counts as
 * the original's: the apps never sent others with one. Returns how many.
 */
export async function recordOldForwards(deps: MessageChangeDeps): Promise<number> {
  const { db } = deps;
  const old = rowsOf<{ org: string; id: string; at: string; source: string }>(
    await untimedTransaction(db, (tx) =>
      tx.execute(sql`select o.org, o.id, o.at::text as at, o.source from (
          select m.org_id as org, m.id, m.created_at as at, m.meta->'forwarded'->>'messageId' as source from ${messages} m
          where m.created_at >= ${FORWARDING_SINCE}::timestamptz and m.meta ? 'forwarded'
          union all
          select v.org_id, v.message_id, v.message_created_at, v.meta->'forwarded'->>'messageId' from ${messageVersions} v
          where v.kind = 'delete' and v.meta ? 'forwarded') o
        where not exists (select 1 from ${messageForwards} f where f.message_id = o.id) order by o.at`),
    ),
  );
  const failed: unknown[] = [];
  for (const { org, id, at, source } of old) {
    const events = holdEvents(deps.pubsub);
    const tied = db.transaction(async (tx) => {
      // The original first, as its delete holds it: one that comes now waits, and finds the row.
      await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.orgId, org), eq(messages.id, source)))
        .for("share");
      const [copy] = await tx
        .select()
        .from(messages)
        .where(and(eq(messages.orgId, org), eq(messages.id, id), inMillisecondOf(messages.createdAt, new Date(at))))
        .for("update");
      if (!copy) return null;
      const [deleted] = copy.deletedAt
        ? await tx
            .select({ meta: messageVersions.meta })
            .from(messageVersions)
            .where(and(eq(messageVersions.messageId, id), eq(messageVersions.kind, "delete")))
            .orderBy(desc(messageVersions.createdAt))
            .limit(1)
        : [];
      const meta = deleted?.meta ?? copy.meta;
      const ids = fileIdsOf(meta);
      const copies = ids.length
        ? await tx
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(
              and(
                eq(artifacts.orgId, org),
                inArray(artifacts.id, ids),
                eq(artifacts.channelId, copy.channelId),
                eq(artifacts.createdByType, "person"),
                eq(artifacts.createdById, copy.authorUserId ?? ""),
                gte(artifacts.createdAt, new Date(copy.createdAt.getTime() - COPYING_MS)),
                // Read back cut to the millisecond.
                lt(artifacts.createdAt, new Date(copy.createdAt.getTime() + 1)),
              ),
            )
        : [];
      const copied = new Set(copies.map((a) => a.id));
      await tx
        .insert(messageForwards)
        .values({
          messageId: id,
          orgId: org,
          channelId: copy.channelId,
          messageCreatedAt: copy.createdAt,
          sourceIds: [source],
          starts: [0],
          brought: {
            files: ids.map((file) => ({ id: file, of: 0, ...(copied.has(file) ? { copied: true as const } : {}) })),
            ...(meta.media ? { media: 0 } : {}),
          },
        })
        .onConflictDoNothing();
      const gone = await followSources(tx, copy);
      if (!gone) return null;
      const held = { db: tx, pubsub: events.pubsub };
      const its = await settlePassedOn(held, [gone]);
      await keepLearned(tx, org, [source], its.learned);
      if (deps.artifacts) await trashCopies({ ...deps.artifacts, ...held }, gone);
      return its;
    });
    // One that can't be tied doesn't keep those after it from it, and is tried again at the next start.
    const followed = await tied.catch((error) => {
      failed.push(error);
    });
    if (followed === undefined) continue;
    await events.flush();
    for (const m of followed?.renamed ?? []) await tell(deps, m, true);
    for (const p of followed?.proposals ?? []) await proposalSettled(deps, { ...p, status: "stale" }).catch(() => {});
  }
  if (failed.length > 0) throw new AggregateError(failed, `${failed.length} forwarded messages weren't tied`);
  return old.length;
}
