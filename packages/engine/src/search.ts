import type {
  MessageFilter,
  SearchDocument,
  SearchHit,
  SearchIndexResolver,
  SearchKind,
  SearchQuery,
} from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  rowsOf,
  schema,
  sql,
} from "@agenteschat/db";
import type { EmbeddingResult } from "@agenteschat/providers";
import { agentIdsSeen, isPlaybook } from "./audience";
import { runAuthorityById } from "./authority";
import { caches } from "./cache";
import { CONFIDENTIAL_STUB, isConfidential } from "./confidential";
import { ACCESS_WORD, HOW_TO_WORD } from "./context/items";
import { personAgentDmKey } from "./dms";
import { cutText, wordCount } from "./format";
import { forwardedOf, withForwarded } from "./forwarded";
import type { ModelGateway } from "./gateway";
import { mediaOf } from "./media";
import { readableBody, voiceOf } from "./message-preview";
import { type Message, replyExcerpt } from "./messages";
import { isQuietNotice } from "./notices";
import { can, requirePermission } from "./organizations";
import { enqueue } from "./outbox";
import { rightHandId } from "./right-hand";
import { isHiddenRoomKey, isRoutineRoomKey, routineBriefOf } from "./routine-brief";
import { openOrg } from "./standing";
import { adminChannelSql, fileSeenSql, fileSharedSql, taskSeenSql } from "./task-access";
import { visibleWikiPageIds } from "./wiki-links";

const { messages, channelMembers, channels, contextItems, organizationMembers, routines, searchDocuments } = schema;

export interface SearchDeps {
  db: Database;
  search: SearchIndexResolver;
  gateway: Pick<ModelGateway, "embed">;
}

/** Builds the search document of one source, or null when it should not be in the index. */
export type DocumentBuilder = (db: Database, orgId: string, sourceId: string) => Promise<SearchDocument | null>;

const builders = new Map<SearchKind, DocumentBuilder>();

/** Registers how a kind of source becomes a search document (messages, context items, issues, files). */
export function registerDocumentBuilder(kind: SearchKind, builder: DocumentBuilder) {
  builders.set(kind, builder);
}

registerDocumentBuilder("message", async (db, orgId, id) => {
  const [row] = await db
    .select({ m: messages, channelDeletedAt: channels.deletedAt })
    .from(messages)
    .innerJoin(channels, eq(channels.id, messages.channelId))
    .where(and(eq(messages.id, id), eq(messages.orgId, orgId)));
  if (!row || row.channelDeletedAt) return null;
  const { m } = row;
  // A notice only its agent reads, or one written for the agent that is never news, is nobody's to find. Nor is a
  // message of a confidential thread (ADR 0190): the job that asks for it deletes what was indexed before the mark.
  // Nor a routine's brief: every firing writes the same instructions again, and the copies would bury what was said.
  if (m.deletedAt || isQuietNotice(m.meta) || isConfidential(m.meta) || routineBriefOf(m.meta)) return null;
  // Found by the words it passes on too (ADR 0337), but for a voice message's, which no list shows (ADR 0100).
  const passed = forwardedOf(m.meta);
  const body = passed && !passed.voice ? [m.body, passed.body].filter(Boolean).join("\n\n") : m.body;
  return { orgId, kind: "message", sourceId: m.id, channelIds: [m.channelId], body, createdAt: m.createdAt };
});

registerDocumentBuilder("context_item", async (db, orgId, id) => {
  const [c] = await db
    .select()
    .from(contextItems)
    .where(and(eq(contextItems.id, id), eq(contextItems.orgId, orgId)));
  // Archived and superseded items leave the index; `expand` still reaches them by id.
  if (c?.status !== "active" || c.supersededBy) return null;
  return {
    orgId,
    kind: "context_item",
    sourceId: c.id,
    channelIds: c.channelIds,
    title: `${c.kind}${c.title ? `: ${c.title}` : ""}`,
    body: c.content,
    // Its key is English (`KEY_DESCRIPTION`): a request in another language still finds it by those words (ADR 0167).
    keywords: c.subjectKey
      .split(" ")
      .filter((w) => w !== HOW_TO_WORD && w !== ACCESS_WORD)
      .join(" "),
    createdAt: c.createdAt,
  };
});

/** Enqueues (re)indexing of one source, in the caller's transaction. */
export async function enqueueIndex(tx: Executor, input: { orgId: string; kind: SearchKind; sourceId: string }) {
  await enqueue(tx, {
    orgId: input.orgId,
    kind: "search.index",
    payload: { kind: input.kind, sourceId: input.sourceId },
  });
}

/**
 * `enqueueIndex` for several whose words changed or went: out of the index with the caller's change, so nobody finds
 * the old ones meanwhile, and in it again by the job with what is left (it also sees to an index kept elsewhere).
 */
export async function indexAgain(tx: Executor, orgId: string, kind: SearchKind, ids: string[]) {
  if (ids.length > 0)
    await tx.delete(searchDocuments).where(and(eq(searchDocuments.kind, kind), inArray(searchDocuments.sourceId, ids)));
  for (const id of ids) await enqueueIndex(tx, { orgId, kind, sourceId: id });
}

/** Job `search.index`: builds the document (or removes it), embeds it if possible, upserts. */
export async function indexSource(deps: SearchDeps, input: { orgId: string; kind: SearchKind; sourceId: string }) {
  const builder = builders.get(input.kind);
  if (!builder) return;
  const index = await deps.search.forOrg(input.orgId);
  const doc = await builder(deps.db, input.orgId, input.sourceId);
  if (!doc) {
    await index.delete([{ kind: input.kind, sourceId: input.sourceId }]);
    return;
  }
  await upsertWithEmbeddings(deps, input.orgId, [doc]);
}

/**
 * Upserts documents, with vectors for the kinds that get them (`EMBEDDINGS_KINDS`). When the vectors fail, the
 * documents still go in, found by their words, and the failure is thrown so the job tries them again.
 */
async function upsertWithEmbeddings(deps: SearchDeps, orgId: string, docs: SearchDocument[]) {
  if (docs.length === 0) return;
  const withVectors: SearchDocument[] = [];
  let failed = false;
  let failure: unknown;
  for (const kind of new Set(docs.map((d) => d.kind))) {
    const group = docs.filter((d) => d.kind === kind);
    let embedded: EmbeddingResult | null = null;
    try {
      embedded = await deps.gateway.embed({
        orgId,
        texts: group.map((d) =>
          cutText(`${d.title ? `${d.title}\n` : ""}${d.body}${d.keywords ? `\n${d.keywords}` : ""}`, 8000),
        ),
        inputType: "document",
        kinds: [kind],
      });
    } catch (error) {
      failed = true;
      failure = error;
    }
    for (const [i, d] of group.entries()) {
      withVectors.push({ ...d, embedding: embedded?.vectors[i] ?? null, embeddingModel: embedded?.model ?? null });
    }
  }
  const index = await deps.search.forOrg(orgId);
  await index.upsert(withVectors);
  // What was deleted or changed since `docs` were built may have been indexed again before they went in: nothing else
  // takes its old words out.
  const gone: SearchDocument[] = [];
  for (const d of docs) {
    const now = await builders.get(d.kind)?.(deps.db, orgId, d.sourceId);
    if (!now) gone.push(d);
    else if (now.body !== d.body || now.title !== d.title) await enqueueIndex(deps.db, d);
  }
  if (gone.length > 0) await index.delete(gone.map(({ kind, sourceId }) => ({ kind, sourceId })));
  if (failed) throw failure;
}

/**
 * Job `search.reindex`: rebuilds an organization's index (messages, context items, then the kinds modules register),
 * in pages, embedding each page in one call. `kinds`: only those.
 */
export async function reindexOrg(
  deps: SearchDeps,
  orgId: string,
  options: { pageSize?: number; kinds?: readonly SearchKind[] } = {},
) {
  const page = options.pageSize ?? 200;
  const wanted = (kind: SearchKind) => !options.kinds?.length || options.kinds.includes(kind);
  let indexed = 0;
  let cursor = new Date(0);
  let cursorId = "";
  while (wanted("message")) {
    const rows = await deps.db
      .select({ id: messages.id, createdAt: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), isNull(messages.deletedAt), gt(messages.createdAt, cursor)))
      .orderBy(asc(messages.createdAt), asc(messages.id))
      .limit(page);
    const docs: SearchDocument[] = [];
    for (const r of rows) {
      if (r.id === cursorId) continue;
      const doc = await builders.get("message")?.(deps.db, orgId, r.id);
      if (doc) docs.push(doc);
    }
    await upsertWithEmbeddings(deps, orgId, docs);
    indexed += docs.length;
    if (rows.length < page) break;
    const last = rows.at(-1);
    if (!last) break;
    cursor = new Date(last.createdAt.getTime() - 1);
    cursorId = last.id;
  }
  const items = wanted("context_item")
    ? await deps.db
        .select({ id: contextItems.id })
        .from(contextItems)
        .where(and(eq(contextItems.orgId, orgId), eq(contextItems.status, "active"), isNull(contextItems.supersededBy)))
    : [];
  for (let i = 0; i < items.length; i += page) {
    const docs: SearchDocument[] = [];
    for (const it of items.slice(i, i + page)) {
      const doc = await builders.get("context_item")?.(deps.db, orgId, it.id);
      if (doc) docs.push(doc);
    }
    await upsertWithEmbeddings(deps, orgId, docs);
    indexed += docs.length;
  }
  for (const [kind, builder] of builders) {
    if (kind === "message" || kind === "context_item" || !wanted(kind)) continue;
    for (const id of (await extraSources.get(kind)?.(deps.db, orgId)) ?? []) {
      const doc = await builder(deps.db, orgId, id);
      if (doc) {
        await upsertWithEmbeddings(deps, orgId, [doc]);
        indexed++;
      }
    }
  }
  return indexed;
}

/** Lists the source ids of other kinds for reindexing (registered by their modules). */
const extraSources = new Map<SearchKind, (db: Database, orgId: string) => Promise<string[]>>();
export function registerReindexSource(kind: SearchKind, list: (db: Database, orgId: string) => Promise<string[]>) {
  extraSources.set(kind, list);
}

/**
 * At boot (ADR 0167): each open workspace holding documents of `kinds` that `model` didn't embed gets one reindex of
 * those kinds, once per model and kinds (its dedupe key), and again at a later start when that one failed (the
 * provider was down, or its key wrong). Turning vectors on, changing the model or adding a kind takes no step of
 * anyone's; a workspace on hold gets it at a start after it opens again. Returns how many it queued.
 */
export async function queueEmbeddingBackfill(db: Database, input: { model: string; kinds: readonly SearchKind[] }) {
  const kinds = [...new Set(input.kinds)].sort();
  if (kinds.length === 0) return 0;
  const o = schema.organizations;
  const d = schema.searchDocuments;
  const queued = await db.execute(sql`insert into ${schema.outbox} (id, org_id, kind, payload, dedupe_key)
    select gen_random_uuid(), ${o.id}, 'search.reindex', ${JSON.stringify({ kinds })}::jsonb,
      'search.reindex:' || ${o.id} || ':' || ${input.model}::text || ':' || ${kinds.join(",")}::text
    from ${o}
    where ${openOrg} and exists (select 1 from ${d} where ${d.orgId} = ${o.id}
      and ${d.kind} = any(${`{${kinds.join(",")}}`}::text[]) and ${d.embeddingModel} is distinct from ${input.model}::text)
    on conflict (dedupe_key) do update
      set status = 'pending', attempts = 0, next_attempt_at = now(), last_error = null, locked_by = null
      where ${schema.outbox.status} = 'failed'
    returning id`);
  return rowsOf(queued).length;
}

/** Channels an agent can see: the ones it belongs to (resolved at query time, ADR 0017). */
export async function agentVisibleChannels(db: Database, orgId: string, agentId: string): Promise<string[]> {
  return caches.scopes.getOrLoad(`${orgId}:${agentId}:visible`, () => loadAgentChannels(db, orgId, agentId)) as Promise<
    string[]
  >;
}

async function loadAgentChannels(db: Database, orgId: string, agentId: string) {
  const rows = await db
    .select({ id: channelMembers.channelId })
    .from(channelMembers)
    .innerJoin(channels, eq(channels.id, channelMembers.channelId))
    .where(and(eq(channelMembers.orgId, orgId), eq(channelMembers.agentId, agentId), isNull(channels.archivedAt)));
  return rows.map((r) => r.id);
}

/**
 * Channels an agent's explicit search (`search_context`, `expand`) may read:
 * its public channels plus the run's own channel. Other private channels and
 * DMs it belongs to stay out, so a question in one place can't pull private
 * conversations from another. A routine's room (ADR 0053 §4) is read only by
 * that routine's own runs: never by another routine's run or a conversation's.
 * A routine's run also reads the conversation it reports to, private or a DM, its files included, while its creator
 * is still in it (`routineReportChannel`): everyone who reads its report reads them already (ADR 0053 §2).
 * `runId`: work heard apart from its conversation (`RunAuthority`) reads its thread alone there, so nothing of it here.
 */
export async function agentSearchChannels(
  db: Database,
  orgId: string,
  agentId: string,
  conversationId: string,
  runId?: string | null,
) {
  const authority = runId ? await runAuthorityById(db, orgId, runId) : null;
  const currentChannelId = authority?.kind === "person" && authority.apart ? "" : conversationId;
  const rows = (await caches.scopes.getOrLoad(`${orgId}:${agentId}:visible-kind`, async () =>
    db
      .select({
        id: channelMembers.channelId,
        visibility: channels.visibility,
        kind: channels.kind,
        dmKey: channels.dmKey,
      })
      .from(channelMembers)
      .innerJoin(channels, eq(channels.id, channelMembers.channelId))
      .where(and(eq(channelMembers.orgId, orgId), eq(channelMembers.agentId, agentId), isNull(channels.archivedAt))),
  )) as { id: string; visibility: string; kind: string; dmKey: string | null }[];
  const room = rows.find((r) => r.id === currentChannelId && isRoutineRoomKey(r.dmKey));
  const reports = room?.dmKey ? await routineReportChannel(db, orgId, agentId, room.dmKey) : null;
  return rows
    .filter(
      (r) =>
        r.id === currentChannelId ||
        r.id === reports ||
        (r.visibility === "public" && r.kind === "channel" && !isHiddenRoomKey(r.dmKey)),
    )
    .map((r) => r.id);
}

/**
 * The conversation the routine of this room reports to, when its creator is still a member of it and of the
 * workspace: its runs summarize it, so they read what the creator reads there and nothing else. Null otherwise.
 */
async function routineReportChannel(db: Database, orgId: string, agentId: string, roomKey: string) {
  const routineId = roomKey.match(/\|r:([^|]+)$/)?.[1];
  if (!routineId) return null;
  const [routine] = await db
    .select({ target: routines.target, creator: routines.createdByUserId })
    .from(routines)
    .where(
      and(
        eq(routines.orgId, orgId),
        eq(routines.id, routineId),
        eq(routines.agentId, agentId),
        isNull(routines.deletedAt),
      ),
    );
  const creator = routine?.creator;
  if (!creator) return null;
  const target = routine.target as { type?: unknown; channelId?: unknown };
  const channelId =
    (target.type === "channel" || target.type === "conversation") && typeof target.channelId === "string"
      ? target.channelId
      : target.type === "dm"
        ? (
            await db
              .select({ id: channels.id })
              .from(channels)
              .where(and(eq(channels.orgId, orgId), eq(channels.dmKey, personAgentDmKey(creator, agentId))))
          )[0]?.id
        : undefined;
  if (!channelId) return null;
  const [reads] = await db
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .innerJoin(
      organizationMembers,
      and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, channelMembers.userId)),
    )
    .where(
      and(eq(channelMembers.orgId, orgId), eq(channelMembers.channelId, channelId), eq(channelMembers.userId, creator)),
    );
  return reads ? channelId : null;
}

/**
 * Channels a person can read: the ones they belong to and, for an administrator, every channel (never a DM).
 * `archived`: archived ones too; `"code"`: closed code sessions too, whose memory is still recalled where everyone
 * reads them (ADR 0215 §19), and no other archived channel.
 */
export async function userVisibleChannels(
  db: Database,
  orgId: string,
  userId: string,
  options: { archived?: boolean | "code" } = {},
) {
  const archived =
    options.archived === "code"
      ? or(isNull(channels.archivedAt), eq(channels.kind, "code"))
      : options.archived
        ? undefined
        : isNull(channels.archivedAt);
  const rows = await db
    .select({ id: channels.id })
    .from(channels)
    .leftJoin(channelMembers, and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, userId)))
    .where(
      and(
        eq(channels.orgId, orgId),
        archived,
        or(isNotNull(channelMembers.id), adminChannelSql(sql`${orgId}::uuid`, sql`${userId}::text`)),
      ),
    );
  return rows.map((r) => r.id);
}

/**
 * The tasks a person sees outside what `userVisibleChannels` gives them, as the ids their search documents carry: one
 * limited to people is its own scope, one tied to a conversation that conversation (for an administrator, a DM it never
 * reads). Only tasks' documents are searched with them (`visibleIssueScopes`).
 */
async function issueSearchScopes(db: Database, orgId: string, userId: string) {
  const rows = rowsOf<{ scope: string }>(
    await db.execute(sql`select coalesce(i.channel_id, i.id) as scope from ${schema.issues} i
      where i.org_id = ${orgId}::uuid and (i.restricted or i.channel_id is not null)
        and ${taskSeenSql("i", sql`${userId}::text`)}`),
  );
  return [...new Set(rows.map((r) => r.scope))];
}

/**
 * The files a list shares with this person (ADR 0157), by id: their documents carry their conversation, which they may
 * not read, so they're found by their own id (`visibleFileScopes`). So are the files of the Drive itself not shared
 * with everyone that they read, whose documents carry their own id (amendment 2026-11-17).
 */
async function fileSearchScopes(db: Database, orgId: string, userId: string) {
  const user = sql`${userId}::text`;
  const rows = await db
    .select({ id: schema.artifacts.id })
    .from(schema.artifacts)
    .where(
      and(
        eq(schema.artifacts.orgId, orgId),
        isNull(schema.artifacts.deletedAt),
        or(
          and(eq(schema.artifacts.share, "people"), fileSharedSql(user)),
          and(isNull(schema.artifacts.channelId), ne(schema.artifacts.share, "everyone"), fileSeenSql(user)),
        ),
      ),
    );
  return rows.map((r) => r.id);
}

export type QueryEmbedding = Awaited<ReturnType<ModelGateway["embed"]>>;

/**
 * Retrieval that must say nothing when nothing fits takes a full-text hit only when its matches' density
 * (`SearchQuery.minTextRank`) reaches this, and it matches two of the words or one in its title: about one match every
 * 40 words. Measured on a 200-page pt-BR vault (`test/wiki-corpus.ts`): pages about the question pass at 0.003 and up,
 * long pages that mention it in passing stay under 0.002, and a message that shares one word with a page gets nothing.
 */
// ponytail: one fixed floor calibrated on pt/en pages; make it per-workspace if a wiki needs it looser.
export const MIN_TEXT_RANK = 0.0025;

/** The words of a memory item's kind, which its document's title starts with (`decision: …`, `thread_summary: …`). */
const KIND_TITLE_WORDS = new Set(schema.contextKindEnum.enumValues.flatMap((k) => k.split("_")));

/**
 * A query without the words of memory's kinds: searched by any word (`match: "any"`), one of them would match the
 * title of every item of that kind.
 */
export const withoutKindWords = (text: string) =>
  text
    .split(/\s+/)
    .filter((w) => w && !KIND_TITLE_WORDS.has(w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")))
    .join(" ");

/** A run's memory and wiki search the first this many characters of its trigger. */
export const RUN_QUERY_CHARS = 500;

/** Below this many words (mentions aside) a person's message says too little to search by alone ("and now?"). */
const THIN_QUERY_WORDS = 4;
/** A message with files and a caption shorter than this (in words) is mostly its files (a screenshot, "see the list"). */
const CAPTION_WORDS = 30;
/** How many messages before a thin trigger its search adds. */
const EARLIER_QUERY_MESSAGES = 3;

const fileTitles = (meta: Record<string, unknown> | null | undefined): string[] =>
  Array.isArray(meta?.artifacts)
    ? meta.artifacts.flatMap((f) => (typeof f?.title === "string" && f.title.trim() ? [cutText(f.title, 120)] : []))
    : [];

/** A person's message whose words alone say too little to search memory by: short, or mostly its files. */
export function thinTrigger(m: { body: string; authorType: string; meta?: Record<string, unknown> | null }) {
  // Past `CAPTION_WORDS` the rest can't change the answer: a long message isn't segmented whole on every run.
  const words = wordCount(m.body.slice(0, 1000).replace(/@\S+/g, " "));
  return (
    m.authorType === "person" && (words < THIN_QUERY_WORDS || (words < CAPTION_WORDS && fileTitles(m.meta).length > 0))
  );
}

/**
 * What a run's memory searches by (its wiki shares the vector): its trigger's words (cut to `RUN_QUERY_CHARS` where
 * searched), or for a thin one (`thinTrigger`) those plus its files' names and the last messages before it in the same
 * conversation, which say what it continues. Only messages its history shows anyway: the same channel and thread, none
 * confidential.
 */
export async function runQueryText(
  db: Executor,
  trigger: Pick<Message, "orgId" | "channelId" | "threadId" | "createdAt" | "body" | "authorType" | "meta">,
): Promise<string> {
  const own = withForwarded(trigger).trim();
  if (!thinTrigger(trigger)) return own;
  const earlier = await db
    .select({ body: messages.body })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, trigger.orgId),
        eq(messages.channelId, trigger.channelId),
        trigger.threadId
          ? or(eq(messages.threadId, trigger.threadId), eq(messages.id, trigger.threadId))
          : isNull(messages.threadId),
        lt(messages.createdAt, trigger.createdAt),
        isNull(messages.deletedAt),
        sql`coalesce(${messages.meta}->>'confidential', '') <> 'true'`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(EARLIER_QUERY_MESSAGES)
    .catch(() => []);
  return [own, ...fileTitles(trigger.meta), ...earlier.map((m) => cutText(m.body.trim(), 160))]
    .filter(Boolean)
    .join("\n")
    .slice(0, RUN_QUERY_CHARS);
}

/**
 * One query embedding for several searches of the same words (a run's memory and its wiki both search the trigger
 * message): asked by the first search that needs it, for every kind they search, then shared.
 */
export function sharedQueryEmbedding(
  deps: Pick<SearchDeps, "gateway">,
  orgId: string,
  text: string,
  kinds: SearchKind[],
) {
  let embedded: Promise<QueryEmbedding> | null = null;
  return () => {
    embedded ??= deps.gateway.embed({ orgId, texts: [text], inputType: "query", kinds }).catch(() => null);
    return embedded;
  };
}

/** Hybrid search with the query embedded when possible (else full-text only). */
export async function searchVisible(
  deps: SearchDeps,
  input: {
    orgId: string;
    text: string;
    visibleChannelIds: string[];
    kinds?: SearchKind[];
    limit?: number;
    match?: "all" | "any";
    /**
     * The query's words go to no embeddings provider: asked from a confidential thread (ADR 0190), they may repeat
     * what was read there.
     */
    wordsOnly?: boolean;
    /** The query's embedding from `sharedQueryEmbedding`, in place of its own. */
    queryEmbedding?: () => Promise<QueryEmbedding>;
  } & Pick<
    SearchQuery,
    "after" | "before" | "messages" | "sort" | "visibleIssueScopes" | "visibleFileScopes" | "minTextRank"
  >,
): Promise<SearchHit[]> {
  // A list by date ranks by no vector: no embedding to pay for. A provider that fails or is slow leaves the words.
  const embedded =
    !input.wordsOnly && input.text.trim() && (input.sort ?? "relevance") === "relevance"
      ? (input.queryEmbedding?.() ??
        deps.gateway
          .embed({
            orgId: input.orgId,
            texts: [input.text],
            inputType: "query",
            kinds: input.messages ? ["message"] : input.kinds,
          })
          .catch(() => null))
      : undefined;
  const index = await deps.search.forOrg(input.orgId);
  return index.query({
    text: input.text,
    embedded,
    visibleChannelIds: input.visibleChannelIds,
    visibleIssueScopes: input.visibleIssueScopes,
    visibleFileScopes: input.visibleFileScopes,
    kinds: input.kinds,
    limit: input.limit,
    match: input.match,
    minTextRank: input.minTextRank,
    after: input.after,
    before: input.before,
    messages: input.messages,
    sort: input.sort,
  });
}

/** The most hits an index gives (`SearchIndex.query`). */
const MOST_HITS = 100;

/**
 * Up to `limit` hits of `search` that `open` keeps. The index also ranks what the reader can't open: where some of it
 * came up, it searches again for all there is, so none of that takes the place of what the reader can open.
 */
// ponytail: the index ranks 50 documents by words and 50 by meaning: more closed ones than that before an open one still hide it. Leave them out in the index's query if it happens.
export async function openHits(
  limit: number,
  search: (limit: number) => Promise<SearchHit[]>,
  open: (hits: SearchHit[]) => Promise<SearchHit[]>,
): Promise<SearchHit[]> {
  const first = await search(limit);
  const kept = await open(first);
  return kept.length === first.length ? kept : (await open(await search(MOST_HITS))).slice(0, limit);
}

/** A person's search filters (ADR 0123): what `searchForUser` takes besides the words. */
export interface UserSearchFilters extends Pick<SearchQuery, "after" | "before" | "sort"> {
  /** Only these channels and DMs (`in:`); the ones the person can't read are dropped, never searched. */
  channelIds?: string[];
  /** What an agent reads for them, in place of `userVisibleChannels` (`personReach`). */
  reach?: string[];
  messages?: MessageFilter;
}

/** A person's search across what they can read. */
export async function searchForUser(
  deps: SearchDeps,
  userId: string,
  orgId: string,
  input: { text: string; kinds?: SearchKind[]; limit?: number; wordsOnly?: boolean } & UserSearchFilters &
    Pick<SearchQuery, "match" | "minTextRank">,
) {
  const membership = await requirePermission(deps.db, userId, orgId, "read");
  const { channelIds, reach, ...rest } = input;
  let visible = reach ?? (await userVisibleChannels(deps.db, orgId, userId));
  if (channelIds) {
    const wanted = new Set(channelIds);
    visible = visible.filter((id) => wanted.has(id));
    if (visible.length === 0) return [];
  }
  // A channel scope or a message filter searches messages alone (a workspace-wide wiki page is in no channel).
  const kinds = channelIds || input.messages ? (["message"] satisfies SearchKind[]) : input.kinds;
  const messages = input.messages ?? (channelIds ? {} : undefined);
  const [visibleIssueScopes, visibleFileScopes] = channelIds
    ? [[], []]
    : await Promise.all([
        issueSearchScopes(deps.db, orgId, userId),
        // An agent reading for them follows the wiki's rule for what sharing adds, which a person's list can't check.
        reach ? [] : fileSearchScopes(deps.db, orgId, userId),
      ]);
  let hits = await searchVisible(deps, {
    orgId,
    ...rest,
    kinds,
    messages,
    visibleChannelIds: visible,
    visibleIssueScopes,
    visibleFileScopes,
  });
  // An archived thread is out of search (ADR 0029 §11): its replies go, its root stays with the channel's timeline.
  const found = hits.filter((h) => h.kind === "message").map((h) => h.sourceId);
  if (found.length > 0) {
    const { messages: m, threads: t } = schema;
    const archived = await deps.db
      .select({ id: m.id })
      .from(m)
      .innerJoin(t, and(eq(t.orgId, m.orgId), eq(t.rootMessageId, m.threadId)))
      .where(and(eq(m.orgId, orgId), inArray(m.id, found), eq(t.state, "archived")));
    const gone = new Set(archived.map((r) => r.id));
    hits = hits.filter((h) => h.kind !== "message" || !gone.has(h.sourceId));
  }
  // A file's document follows its trip to the trash and a change of who sees it a moment later: the file decides.
  const files = hits.filter((h) => h.kind === "file").map((h) => h.sourceId);
  if (files.length > 0) {
    const shown = await deps.db
      .select({ id: schema.artifacts.id })
      .from(schema.artifacts)
      .where(
        and(inArray(schema.artifacts.id, files), isNull(schema.artifacts.deletedAt), fileSeenSql(sql`${userId}::text`)),
      );
    const seen = new Set(shown.map((f) => f.id));
    hits = hits.filter((h) => h.kind !== "file" || seen.has(h.sourceId));
  }
  // A task's document follows a change of who sees it a moment later: the task itself decides.
  const tasks = hits.filter((h) => h.kind === "issue").map((h) => h.sourceId);
  if (tasks.length > 0) {
    const shown = await deps.db
      .select({ id: schema.issues.id })
      .from(schema.issues)
      .where(and(inArray(schema.issues.id, tasks), taskSeenSql("issues", sql`${userId}::text`)));
    const seen = new Set(shown.map((t) => t.id));
    hits = hits.filter((h) => h.kind !== "issue" || seen.has(h.sourceId));
  }
  // Memory is indexed by channel only: the same rule as `listContextItems` for an agent's and a person's items.
  const items = hits.filter((h) => h.kind === "context_item").map((h) => h.sourceId);
  if (items.length > 0) {
    const [rows, agentsSeen, rightHand] = await Promise.all([
      deps.db
        .select({
          id: contextItems.id,
          agentId: contextItems.agentId,
          scopeType: contextItems.scopeType,
          scopeId: contextItems.scopeId,
          kind: contextItems.kind,
          createdByKind: contextItems.createdByKind,
        })
        .from(contextItems)
        .where(and(eq(contextItems.orgId, orgId), inArray(contextItems.id, items))),
      agentIdsSeen(deps.db, userId, orgId),
      rightHandId(deps.db, orgId),
    ]);
    const reviews = can(membership, "review_memory");
    const shown = new Set(
      rows
        .filter(
          (r) =>
            (!r.agentId || agentsSeen.details.has(r.agentId)) &&
            (!isPlaybook(r) || agentsSeen.playbook.has(r.agentId ?? "")) &&
            // What the right hand keeps for one person is theirs alone, reviewers included (ADR 0137).
            (r.scopeType !== "person" || r.scopeId === userId || (reviews && r.agentId !== rightHand)),
        )
        .map((r) => r.id),
    );
    hits = hits.filter((h) => h.kind !== "context_item" || shown.has(h.sourceId));
  }
  // Wiki pages are indexed for the whole workspace; a restricted one only reaches its audience.
  const pages = hits.filter((h) => h.kind === "wiki").map((h) => h.sourceId);
  if (pages.length === 0) return hits;
  const seen = await visibleWikiPageIds(deps.db, userId, pages);
  return hits.filter((h) => h.kind !== "wiki" || seen.has(h.sourceId));
}

export interface HitSource {
  /** Message hits: the message, its thread (null = main timeline) and its author. */
  messageId: string | null;
  threadId: string | null;
  /** Message hits in a thread: its title, else its root message's first line; null on the main timeline. */
  threadTitle: string | null;
  author: { type: "person" | "agent"; id: string; name: string } | null;
  /**
   * Message hits: a voice message (its snippet is empty: people hear it, ADR 0100), a GIF or a sticker (ADR 0091), so
   * the app says what it was where no words show. A search by filters alone lists messages with no words too.
   */
  mediaKind?: "voice" | "gif" | "sticker";
}

/** A thread named by its root's first line: as long as a search result's heading holds. */
const THREAD_TITLE_LENGTH = 80;

/** Adds where a message hit lives and who wrote it (an action hit: the agent that did it), so the app can jump to it. */
export async function describeHits<H extends SearchHit>(
  db: Database,
  orgId: string,
  hits: H[],
): Promise<(H & HitSource)[]> {
  const ids = hits.filter((h) => h.kind === "message").map((h) => h.sourceId);
  const rows = ids.length
    ? await db
        .select({
          id: messages.id,
          meta: messages.meta,
          threadId: messages.threadId,
          authorType: messages.authorType,
          userId: messages.authorUserId,
          agentId: messages.authorAgentId,
          userName: schema.users.name,
          agentName: schema.agents.name,
        })
        .from(messages)
        .leftJoin(schema.users, eq(schema.users.id, messages.authorUserId))
        .leftJoin(schema.agents, eq(schema.agents.id, messages.authorAgentId))
        .where(and(eq(messages.orgId, orgId), inArray(messages.id, ids)))
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  // Replies: their thread's title, else its root message's first line.
  const rootIds = [...new Set(rows.flatMap((r) => (r.threadId && r.threadId !== r.id ? [r.threadId] : [])))];
  const roots = rootIds.length
    ? await db
        .select({ id: messages.id, body: messages.body, meta: messages.meta, title: schema.threads.title })
        .from(messages)
        .leftJoin(schema.threads, and(eq(schema.threads.orgId, orgId), eq(schema.threads.rootMessageId, messages.id)))
        .where(and(eq(messages.orgId, orgId), inArray(messages.id, rootIds)))
    : [];
  const threadTitles = new Map(
    roots.map((r) => [r.id, r.title?.trim() || replyExcerpt(readableBody(r.body, r.meta), THREAD_TITLE_LENGTH)]),
  );
  // The team's outside actions (ADR 0064): the agent that did it.
  const actionIds = hits.filter((h) => h.kind === "action").map((h) => h.sourceId);
  const actionRows = actionIds.length
    ? await db
        .select({ id: schema.teamActions.id, agentId: schema.teamActions.agentId, agentName: schema.agents.name })
        .from(schema.teamActions)
        .leftJoin(schema.agents, eq(schema.agents.id, schema.teamActions.agentId))
        .where(and(eq(schema.teamActions.orgId, orgId), inArray(schema.teamActions.id, actionIds)))
    : [];
  const actionsById = new Map(actionRows.map((r) => [r.id, r]));
  return hits.map((h) => {
    const a = h.kind === "action" ? actionsById.get(h.sourceId) : undefined;
    if (a) {
      return {
        ...h,
        messageId: null,
        threadId: null,
        threadTitle: null,
        author: { type: "agent" as const, id: a.agentId, name: a.agentName ?? "" },
      };
    }
    const m = h.kind === "message" ? byId.get(h.sourceId) : undefined;
    if (!m) return { ...h, messageId: null, threadId: null, threadTitle: null, author: null };
    // A voice message is found by its words, and shows as its audio, or as the text typed beside it (ADR 0100).
    const voice = voiceOf(m.meta);
    // A hit's snippet is the index's own copy: one made before its thread turned confidential may still be there.
    const snippet = isConfidential(m.meta)
      ? CONFIDENTIAL_STUB
      : voice
        ? replyExcerpt(readableBody(h.snippet, m.meta))
        : readableBody(h.snippet, m.meta);
    const media = mediaOf(m.meta);
    const mediaKind = voice ? (voice.text ? undefined : ("voice" as const)) : media?.kind;
    const author =
      m.authorType === "agent" && m.agentId
        ? { type: "agent" as const, id: m.agentId, name: m.agentName ?? "" }
        : m.userId
          ? { type: "person" as const, id: m.userId, name: m.userName ?? "" }
          : null;
    const threadTitle = m.threadId && m.threadId !== m.id ? (threadTitles.get(m.threadId) ?? null) : null;
    return {
      ...h,
      snippet,
      messageId: m.id,
      threadId: m.threadId,
      threadTitle,
      author,
      ...(mediaKind ? { mediaKind } : {}),
    };
  });
}
