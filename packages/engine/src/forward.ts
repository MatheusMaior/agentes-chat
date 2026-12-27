import {
  and,
  arrayContains,
  type Database,
  type Executor,
  eq,
  inArray,
  isNull,
  rowsOf,
  schema,
  sql,
} from "@agenteschat/db";
import { type ArtifactDeps, bringArtifact, createFileArtifact, deleteArtifact } from "./artifacts";
import { requireAccessTo } from "./channels";
import { confidentialFiles, isConfidential, threadIsConfidential } from "./confidential";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { cutText } from "./format";
import { type Forwarded, forwardedOf } from "./forwarded";
import { appAuthorOf } from "./integrations/author";
import { type MessageMedia, mediaOf } from "./media";
import { relayedPersonMessage } from "./message-origin";
import { inMillisecondOf } from "./message-place";
import { voiceOf } from "./message-preview";
import type { Message } from "./messages";
import { carriesOutside } from "./outside";
import { routineBriefOf } from "./routine-brief";
import { voiceRecording } from "./voice";

const { agents, messageForwards, messages, messageVersions, users } = schema;

/** What a forwarded message brings to the one that carries it. */
export interface ForwardedParts {
  forwarded: Forwarded;
  /** Files anyone at the destination may open: the same ones, or copies placed there. */
  fileIds: string[];
  media: MessageMedia | null;
  /** Whose words and files these are, for `insertForwarding`. */
  from: Pick<typeof messageForwards.$inferSelect, "sourceIds" | "starts" | "brought">;
}

/** `meta` keys of a message the server wrote: no one's words to pass on. */
const SERVER_WRITTEN = ["notice", "bodyCode", "callMissed"] as const;

/** Someone else's words quoted under the words of who first passed them on. */
const asQuote = (f: Forwarded) =>
  `${f.authorName ? `**${f.authorName}:** ` : ""}${f.body}`
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");

/**
 * The message `messageId` as `userId` passes it on to `channelId` (ADR 0337): only one they can read now, never a
 * confidential one (ADR 0190), a deleted one or a line the server wrote. A message forwarded with nothing added goes on
 * as the original, with its first author. Files everyone at the destination may open already go as they are; any other
 * is copied there, as is a voice message's recording while it is kept.
 */
export async function forwardParts(
  deps: { db: Database; files?: ArtifactDeps },
  userId: string,
  orgId: string,
  messageId: string,
  channelId: string,
  maxBody: number,
): Promise<ForwardedParts> {
  const { db } = deps;
  const gone = () => new NotFoundError("The message to forward wasn't found", "message.forward_not_found");
  const [row] = await db
    .select({ m: messages, userName: users.name, agentName: agents.name })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorUserId))
    .leftJoin(agents, eq(agents.id, messages.authorAgentId))
    .where(and(eq(messages.orgId, orgId), eq(messages.id, messageId), isNull(messages.deletedAt)));
  if (!row) throw gone();
  const { m } = row;
  // One answer whether it doesn't exist or isn't theirs to read.
  await requireAccessTo(db, userId, orgId, m.channelId, gone);
  if (isConfidential(m.meta) || (await threadIsConfidential(db, orgId, m.threadId ?? m.id))) {
    throw new ForbiddenError("A confidential message can't be forwarded", "message.forward_confidential");
  }
  const nothing = () => new ValidationError("This message can't be forwarded", "message.forward_nothing");
  if (SERVER_WRITTEN.some((key) => m.meta[key] !== undefined) || routineBriefOf(m.meta)) throw nothing();

  const voice = voiceOf(m.meta);
  const words = voice?.noWords ? (voice.text ?? "") : m.body;
  const passed = forwardedOf(m.meta);
  // One deleted since has nothing to pass on: what is said beside it goes alone.
  const inner = passed?.deleted ? null : passed;
  const bare = inner !== null && !words.trim();
  const outside = carriesOutside(m.meta) || m.authorType === "app" || relayedPersonMessage(m);
  const forwarded: Forwarded =
    bare && inner
      ? inner
      : {
          messageId: m.id,
          author: { type: m.authorType, id: m.authorUserId ?? m.authorAgentId ?? null },
          authorName:
            (m.authorType === "person"
              ? row.userName
              : m.authorType === "app"
                ? appAuthorOf(m.meta)?.name
                : row.agentName) ?? "",
          body: cutText(inner?.body ? `${words}\n\n${asQuote(inner)}` : words, maxBody),
          createdAt: m.createdAt.toISOString(),
          ...(outside ? { outside: true as const } : {}),
          ...(voice || inner?.voice ? { voice: true as const } : {}),
        };

  const [its] = inner
    ? await db
        .select()
        .from(messageForwards)
        .where(and(eq(messageForwards.orgId, orgId), eq(messageForwards.messageId, m.id)))
    : [];
  // What it carried of one deleted since is gone from it already.
  const before = inner
    ? its
      ? { ids: its.sourceIds.slice(0, its.kept?.at), starts: its.starts.slice(0, its.kept?.at) }
      : { ids: [inner.messageId], starts: [0] }
    : { ids: [], starts: [] };
  const from: ForwardedParts["from"] = bare
    ? { sourceIds: before.ids, starts: before.starts, brought: { files: [] } }
    : {
        sourceIds: [m.id, ...before.ids],
        starts: [
          0,
          ...before.starts.map((n) =>
            n && inner ? words.length + 2 + asQuote({ ...inner, body: inner.body.slice(0, n) }).length : words.length,
          ),
        ],
        brought: { files: [] },
      };
  /** Whose a file or a GIF on it is, `of` being whose it was on `m`: undefined, its own. */
  const whose = (of: number | undefined) => {
    if (of !== undefined) return bare ? of : of + 1;
    if (!bare) return 0;
    const at = from.sourceIds.indexOf(m.id);
    if (at >= 0) return at;
    from.starts.push(forwarded.body.length);
    return from.sourceIds.push(m.id) - 1;
  };

  const actor = { type: "person" as const, userId };
  const fileIds: string[] = [];
  const carried = Array.isArray(m.meta.artifacts) ? (m.meta.artifacts as { id?: unknown }[]) : [];
  const ids = carried.flatMap((f) => (typeof f?.id === "string" ? [f.id] : []));
  if ((await confidentialFiles(db, orgId, ids)).size > 0) {
    throw new ForbiddenError("A confidential file can't be forwarded", "message.forward_confidential");
  }
  if (deps.files) {
    // One at a time: each copy is whole in memory.
    for (const id of ids) {
      const brought = await bringArtifact(deps.files, actor, orgId, id, channelId);
      if (!brought) continue;
      fileIds.push(brought);
      from.brought.files.push({
        id: brought,
        of: whose(its?.brought.files.find((f) => f.id === id)?.of),
        ...(brought === id ? {} : { copied: true as const }),
      });
    }
    // A recording no longer kept leaves its words.
    const recording = voice
      ? await voiceRecording(deps.files, null, orgId, voice.clipId).catch((error) => {
          if (error instanceof NotFoundError) return null;
          throw error;
        })
      : null;
    if (recording) {
      const file = await createFileArtifact(deps.files, actor, orgId, {
        title: recording.name,
        name: recording.name,
        bytes: await recording.read(),
        contentType: recording.contentType,
        channelId,
      });
      fileIds.push(file.id);
      from.brought.files.push({ id: file.id, of: 0, copied: true });
    }
  }
  const media = mediaOf(m.meta);
  if (!forwarded.body && fileIds.length === 0 && !media) throw nothing();
  if (media) from.brought.media = whose(its?.brought.media);
  return { forwarded, fileIds, media, from };
}

/**
 * Writes the message that passes `parts` on (`post`) and whose words it carries, in the caller's transaction. The
 * messages they come from are held, so that a delete that comes now waits, and finds this one to take them out of
 * (`followForwards`); one that came first leaves nothing to pass on.
 */
export async function insertForwarding<T extends { message: Message; duplicate: boolean }>(
  tx: Executor,
  orgId: string,
  parts: ForwardedParts,
  post: () => Promise<T>,
): Promise<T> {
  const sources = await tx
    .select({ deletedAt: messages.deletedAt })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), inArray(messages.id, parts.from.sourceIds)))
    .for("share");
  if (sources.some((m) => m.deletedAt)) {
    throw new NotFoundError("The message to forward wasn't found", "message.forward_not_found");
  }
  const posted = await post();
  const { id, channelId, createdAt } = posted.message;
  if (!posted.duplicate)
    await tx
      .insert(messageForwards)
      .values({ ...parts.from, messageId: id, orgId, channelId, messageCreatedAt: createdAt });
  return posted;
}

/** The files copied for a message that was not sent after all: nobody else has them. */
export async function dropForwardCopies(deps: ArtifactDeps, orgId: string, parts: ForwardedParts) {
  for (const f of parts.from.brought.files) if (f.copied) await deleteArtifact(deps, null, orgId, f.id).catch(() => {});
}

// ── When a source is deleted or comes back (ADR 0336) ────────────────────────

/** A forwarded message whose sources changed, as it was and as it is. */
export interface Followed {
  before: Message;
  after: Message;
  /** Copies placed there for it that it doesn't show anymore, and ones in the trash that it shows again. */
  hidden: string[];
  back: string[];
}

/**
 * `f` without the words of its sources from the `at`th on. Of the first one, nothing is left but which it was, not
 * whose: the apps find an author's name by its id.
 */
const cutForward = (f: Forwarded, starts: number[], at: number): Forwarded =>
  at > 0
    ? { ...f, body: f.body.slice(0, starts[at]) }
    : {
        messageId: f.messageId,
        author: { type: f.author.type, id: null },
        authorName: "",
        body: "",
        createdAt: f.createdAt,
        deleted: true,
        // What read it before is still marked by it.
        ...(f.outside ? { outside: true as const } : {}),
      };

/**
 * Makes a forwarded message (held by the caller) say of its sources what is left of them: from the first deleted one
 * on, no words, files or GIF. What went waits in its row for the source's Undo, and is written back from there alone,
 * so two deleted in any order never bring each other's words back. An edit changes nothing here: a forwarded message
 * is what its sender saw. `inTrash`: files of its own that went with it, when it comes back itself. Null: as it was.
 */
export async function followSources(
  tx: Executor,
  copy: Message,
  inTrash: readonly string[] = [],
): Promise<Followed | null> {
  const [row] = await tx.select().from(messageForwards).where(eq(messageForwards.messageId, copy.id)).for("update");
  // Deleted itself, it is followed when it comes back; emptied by its thread's prune (ADR 0190), it has no words.
  if (!row || copy.deletedAt || !forwardedOf(copy.meta)) return null;
  const sources = await tx
    .select({
      id: messages.id,
      // An email in Spam is hidden, not deleted.
      gone: sql<boolean>`${messages.deletedAt} is not null and not ${messages.meta} ? 'mail'`,
    })
    .from(messages)
    .where(and(eq(messages.orgId, copy.orgId), inArray(messages.id, row.sourceIds)));
  const gone = new Map(sources.map((m) => [m.id, m.gone]));
  // One not there at all went with its channel: what was taken out before that stays out.
  const at = row.sourceIds.findIndex((id) => gone.get(id) ?? row.kept !== null);
  if (at === (row.kept?.at ?? -1)) return null;

  const { files, media: gifOf } = row.brought;
  const { forwarded, artifacts, media, ...rest } = copy.meta;
  const refs = (Array.isArray(artifacts) ? artifacts : []) as { id: string }[];
  const of = new Map(files.map((f) => [f.id, f.of]));
  const shows = (place = 0) => at < 0 || place < at;
  const whole = row.kept ?? {
    forwarded: forwarded as Record<string, unknown>,
    ...(gifOf === undefined ? {} : { media }),
    artifacts: refs.filter((a) => of.has(a.id)),
    trashed: [],
  };
  const trashed = [...new Set([...whole.trashed, ...inTrash.filter((id) => of.has(id))])];
  const shown = [...refs.filter((a) => !of.has(a.id)), ...whole.artifacts.filter((a) => shows(of.get(a.id)))];
  const gif = gifOf === undefined ? media : shows(gifOf) ? whole.media : undefined;
  await tx
    .update(messageForwards)
    .set({ kept: at < 0 ? null : { ...whole, at, trashed: trashed.filter((id) => !shows(of.get(id))) } })
    .where(eq(messageForwards.messageId, copy.id));
  const meta = JSON.stringify({
    ...rest,
    forwarded: at < 0 ? whole.forwarded : cutForward(whole.forwarded as unknown as Forwarded, row.starts, at),
    ...(shown.length > 0 ? { artifacts: shown } : {}),
    ...(gif ? { media: gif } : {}),
  });
  const [after] = await tx
    .update(messages)
    .set({
      // By the database's clock, as `edited_at` and `deleted_at`: a summary's age is told by it.
      meta:
        at < 0
          ? sql`${meta}::jsonb`
          : sql`jsonb_set(${meta}::jsonb, '{forwarded,changedAt}', to_jsonb(clock_timestamp()))`,
    })
    .where(and(eq(messages.id, copy.id), inMillisecondOf(messages.createdAt, copy.createdAt)))
    .returning();
  if (!after) return null;
  // What the agents who read it are told by (`changed-messages.ts`): nobody's Undo, and none of its words.
  await tx.insert(messageVersions).values({
    orgId: copy.orgId,
    channelId: copy.channelId,
    messageId: copy.id,
    messageCreatedAt: copy.createdAt,
    kind: at >= 0 && (row.kept === null || at < row.kept.at) ? "delete" : "restore",
    meta: { passedOn: true },
    createdAt: sql`clock_timestamp()`,
  });
  return {
    before: copy,
    after,
    hidden: files.flatMap((f) => (f.copied && !shows(f.of) && !trashed.includes(f.id) ? [f.id] : [])),
    back: trashed.filter((id) => shows(of.get(id))),
  };
}

/** `followSources` for every message that passed `source` on, once it was deleted or came back. */
// ponytail: all in the change's own transaction, a page of their channel each. A job past some number if one message is ever passed on hundreds of times.
export async function followForwards(tx: Executor, source: Pick<Message, "id" | "orgId">): Promise<Followed[]> {
  const copies = await tx
    .select({ id: messageForwards.messageId, at: messageForwards.messageCreatedAt })
    .from(messageForwards)
    .where(and(eq(messageForwards.orgId, source.orgId), arrayContains(messageForwards.sourceIds, [source.id])))
    // Oldest first, as whoever deletes one of them holds it before those that passed it on.
    .orderBy(messageForwards.messageCreatedAt, messageForwards.messageId);
  const followed: Followed[] = [];
  for (const { id, at } of copies) {
    const [copy] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.id, id), eq(messages.orgId, source.orgId), inMillisecondOf(messages.createdAt, at)))
      .for("update");
    const done = copy ? await followSources(tx, copy) : null;
    if (done) followed.push(done);
  }
  return followed;
}

/** Copied files of `messageId` that went to the trash with the words, to come back with them. */
export const noteTrashed = (tx: Executor, messageId: string, ids: string[]) =>
  tx
    .update(messageForwards)
    .set({
      kept: sql`jsonb_set(${messageForwards.kept}, '{trashed}', (${messageForwards.kept}->'trashed') || ${JSON.stringify(ids)}::jsonb)`,
    })
    .where(eq(messageForwards.messageId, messageId));

/** The daily erase's part (`pruneMessageVersions`): what no Undo can bring back anymore leaves here too. */
export async function eraseForwards(db: Database) {
  const due = rowsOf<{ id: string; at: number }>(
    await db.execute(sql`select f.message_id as id, min(s.n)::int - 1 as at from ${messageForwards} f
      cross join lateral unnest(f.source_ids) with ordinality as s(id, n)
      where f.kept is not null and s.n - 1 < coalesce((f.kept->>'erased')::int, 2147483647)
        and not exists (select 1 from ${messages} m where m.org_id = f.org_id and m.id = s.id
          and (m.deleted_at is null or m.meta ? 'mail' or exists (select 1 from ${messageVersions} v
            where v.message_id = m.id and v.kind = 'delete')))
      group by f.message_id`),
  );
  for (const { id, at: from } of due) {
    const at = Number(from);
    await db.transaction(async (tx) => {
      const [row] = await tx.select().from(messageForwards).where(eq(messageForwards.messageId, id)).for("update");
      if (!row?.kept) return;
      const { media, ...kept } = row.kept;
      const stays = (fileId: string) => (row.brought.files.find((f) => f.id === fileId)?.of ?? 0) < at;
      await tx
        .update(messageForwards)
        .set({
          kept: {
            ...kept,
            erased: at,
            forwarded: { ...cutForward(kept.forwarded as unknown as Forwarded, row.starts, at) },
            ...(media !== undefined && (row.brought.media ?? 0) < at ? { media } : {}),
            artifacts: kept.artifacts.filter((a) => stays(a.id)),
            trashed: kept.trashed.filter(stays),
          },
        })
        .where(eq(messageForwards.messageId, id));
    });
  }
}
