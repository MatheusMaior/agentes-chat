import {
  and,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  gte,
  inArray,
  lt,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { contentWords } from "./stopwords";

export type SearchKind = "message" | "context_item" | "issue" | "file" | "wiki" | "action";

export interface SearchDocument {
  orgId: string;
  kind: SearchKind;
  sourceId: string;
  /**
   * Visibility travels with the document (ADR 0017): a reader must see EVERY
   * channel listed (most restrictive of the sources). Empty = whole org.
   */
  channelIds: string[];
  title?: string;
  body: string;
  /** Words it is also found by, never shown (a memory's English key, ADR 0167): matched like its title. */
  keywords?: string;
  /** Optional vector (EMBEDDING_DIMENSIONS); without it the doc is full-text only. */
  embedding?: number[] | null;
  embeddingModel?: string | null;
  createdAt: Date;
}

export interface SearchQuery {
  text: string;
  /** Query vector, when an embedding provider is configured. */
  embedding?: number[] | null;
  /** The model that made `embedding`: only documents it embedded are compared, so a reindex half done never mixes two. */
  embeddingModel?: string;
  /** The two above still being made (never rejects): the words are searched meanwhile. */
  embedded?: Promise<{ vectors: number[][]; model: string } | null>;
  /** Channels the reader can see. Enforced by every implementation. */
  visibleChannelIds: string[];
  /** Scopes the reader sees on tasks' documents only: a DM's id here reaches its tasks, never its messages. */
  visibleIssueScopes?: string[];
  /** Files' documents the reader sees by their own id (`sourceId`), past their channels: shared with them (ADR 0157). */
  visibleFileScopes?: string[];
  kinds?: SearchKind[];
  limit?: number;
  /**
   * `all` (default): every word must match (websearch syntax). `any`: at least one word that says something (stopwords
   * left out), ranked by how dense the matches are in the document, with a match in its title first (retrieval).
   */
  match?: "all" | "any";
  /**
   * With `any`, for retrieval that must say nothing when nothing fits (a run's context): a full-text hit is kept only
   * when its matches' density (`ts_rank_cd` normalization 2|32) reaches this and it matches two of the words or one in
   * its title. Vector hits then only reorder those: alone they bring nothing.
   */
  minTextRank?: number;
  /** Vector hits farther than this cosine distance are dropped (default 0.75, i.e. similarity < 0.25). */
  maxDistance?: number;
  /** Only documents whose source was created at or after `after` and before `before` (ADR 0123). */
  after?: Date;
  before?: Date;
  /** Only message documents whose message passes every filter (ADR 0123). */
  messages?: MessageFilter;
  /**
   * `relevance` (default): text and vector ranks fused. `newest` / `oldest`: full-text matches by date, or every
   * document that passes the filters when there is no text (no text and `relevance` lists the newest).
   */
  sort?: "relevance" | "newest" | "oldest";
}

/** What a message has (ADR 0123): a link in its text, a file, an image (an image file, a GIF or a sticker), a card. */
export type MessageHas = "link" | "file" | "image" | "card";
export const MESSAGE_HAS: readonly MessageHas[] = ["link", "file", "image", "card"];

/** Message filters (ADR 0123). Within `from` and within `mentions` any one matches; everything else must match. */
export interface MessageFilter {
  fromUserIds?: string[];
  fromAgentIds?: string[];
  authorType?: "person" | "agent";
  mentionsUserIds?: string[];
  mentionsAgentIds?: string[];
  has?: MessageHas[];
  pinned?: boolean;
}

export interface SearchHit {
  kind: SearchKind;
  sourceId: string;
  channelIds: string[];
  title: string;
  snippet: string;
  /** Fused rank score (higher is better); comparable only within one query. */
  score: number;
  createdAt: Date;
}

/** A search backend for one organization: Postgres (core) or Turbopuffer (Cloud). */
export interface SearchIndex {
  readonly backend: string;
  upsert(docs: SearchDocument[]): Promise<void>;
  delete(refs: { kind: SearchKind; sourceId: string }[]): Promise<void>;
  query(q: SearchQuery): Promise<SearchHit[]>;
}

/**
 * Picks the search backend per organization (ADR 0002). The core always answers
 * Postgres and knows nothing about plans; the Cloud billing module replaces
 * this resolver.
 */
export interface SearchIndexResolver {
  forOrg(orgId: string): Promise<SearchIndex>;
}

/** `meta` keys of the messages that carry a card (approvals, questions, proposals, mission and browser cards). */
const CARD_META_KEYS = [
  "approvalId",
  "questionId",
  "secretRequest",
  "actionCard",
  "browserHandoff",
  "missionPlan",
  "missionCommand",
  "missionDelivery",
  "missionReport",
  "longWork",
];

const uuids = (ids: string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

/** The SQL condition on `messages m` for a filter, or null when it filters nothing. */
function messageConditions(f: MessageFilter) {
  const m = schema.messages;
  const parts = [];
  const from = [
    f.fromUserIds?.length ? sql`${m.authorUserId} = any(${sql`${`{${f.fromUserIds.join(",")}}`}::text[]`})` : null,
    f.fromAgentIds?.length ? sql`${m.authorAgentId} = any(${uuids(f.fromAgentIds)})` : null,
  ].filter((x) => x !== null);
  if (from.length) parts.push(sql`(${sql.join(from, sql` or `)})`);
  if (f.authorType) parts.push(sql`${m.authorType} = ${f.authorType}`);
  const mentions = [
    f.mentionsUserIds?.length
      ? sql`${m.mentionedUserIds} && ${sql`${`{${f.mentionsUserIds.join(",")}}`}::text[]`}`
      : null,
    f.mentionsAgentIds?.length ? sql`${m.mentionedAgentIds} && ${uuids(f.mentionsAgentIds)}` : null,
  ].filter((x) => x !== null);
  if (mentions.length) parts.push(sql`(${sql.join(mentions, sql` or `)})`);
  for (const has of new Set(f.has ?? [])) {
    if (has === "link") parts.push(sql`${m.body} ~* 'https?://'`);
    // A deleted file stays in `meta.artifacts` (only `artifacts.deleted_at` says it is gone). Polls, choice cards
    // and blocks ride in `meta.artifacts` too, and they are not files.
    if (has === "file") {
      const a = schema.artifacts;
      parts.push(sql`exists (select 1 from jsonb_path_query(${m.meta}, '$.artifacts[*].id') as f(id)
        where not exists (select 1 from ${a} where ${a.orgId} = ${m.orgId} and ${a.id}::text = f.id #>> '{}'
          and (${a.deletedAt} is not null or ${a.kind} in ('block', 'poll', 'choices'))))`);
    }
    if (has === "card") {
      const a = schema.artifacts;
      parts.push(sql`(jsonb_exists_any(${m.meta}, ${sql`${`{${CARD_META_KEYS.join(",")}}`}::text[]`}) or exists (
        select 1 from ${a} where ${a.orgId} = ${m.orgId} and ${a.deletedAt} is null and ${a.kind} in ('poll', 'choices')
          and ${a.id}::text in (select jsonb_path_query(${m.meta}, '$.artifacts[*].id') #>> '{}')))`);
    }
    if (has === "image") {
      const a = schema.artifacts;
      const v = schema.artifactVersions;
      parts.push(sql`(jsonb_path_exists(${m.meta}, '$.media.kind') or exists (
        select 1 from ${a} join ${v} on ${v.artifactId} = ${a.id} and ${v.version} = ${a.currentVersion}
        where ${a.orgId} = ${m.orgId} and ${a.deletedAt} is null and ${v.contentType} like 'image/%'
          and ${a.id}::text in (select jsonb_path_query(${m.meta}, '$.artifacts[*].id') #>> '{}')))`);
    }
  }
  if (f.pinned) {
    const p = schema.messagePins;
    parts.push(sql`exists (select 1 from ${p} where ${p.channelId} = ${m.channelId} and ${p.messageId} = ${m.id})`);
  }
  return parts.length ? sql.join(parts, sql` and `) : null;
}

/** Reciprocal-rank fusion constant: dampens the weight of top ranks. */
const RRF_K = 60;

const vectorLiteral = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? x : 0)).join(",")}]`;

/**
 * One HNSW index holds every workspace's vectors, and by default pgvector takes the 40 nearest before any filter: a
 * small workspace could get almost none of its own. An iterative scan (pgvector 0.8) reads on until enough rows pass.
 */
const ITERATIVE_SCAN = sql`select set_config('hnsw.iterative_scan', 'relaxed_order', true),
  set_config('hnsw.ef_search', '100', true)`;

/**
 * The typo fallback's newest documents come off the date index as it lists them. Postgres misjudges how few pass the
 * channel filter, and would read and sort the whole workspace's instead.
 */
const DATE_ORDER_SCAN = sql`select set_config('enable_sort', 'off', true), set_config('enable_bitmapscan', 'off', true)`;

const t = schema.searchDocuments;

/**
 * A document's words, accents folded: the exact expression `search_documents_fold_idx` indexes (migration 0421, until
 * the backfill is done) and the trigger stores in `fold_tsv` (0443). Computed only for rows it has yet to reach.
 */
export const foldedTsv = sql`to_tsvector('simple', search_fold(coalesce(${t.title}, '') || ' ' || coalesce(${t.body}, '')))`;

/** What a hit is made of: not the vectors, nor the stored words, which can be far bigger than the text. */
const hitColumns = {
  id: t.id,
  kind: t.kind,
  sourceId: t.sourceId,
  channelIds: t.channelIds,
  title: t.title,
  body: t.body,
  sourceCreatedAt: t.sourceCreatedAt,
};
type HitRow = { [K in keyof typeof hitColumns]: (typeof t.$inferSelect)[K] };

/** Whether every document has its folded words stored. */
const allStored = async (db: Database) =>
  rowsOf<{ ok: boolean }>(
    await db.execute(sql`select not exists (select 1 from ${t} where ${t.foldTsv} is null) as ok`),
  )[0]?.ok === true;

/**
 * Fills `fold_tsv` on rows from before migration 0443, a batch at a time (the trigger computes it on any write of
 * `title`). Rows written meanwhile already have it and are skipped. Returns how many it filled.
 *
 * Each row update re-inserts the row into every index, the HNSW vector one included (about 2 ms a row with an
 * embedding), so it rests at least as long as each batch took: half a database core at most, and a built-in database
 * (PGlite, one query at a time) keeps answering between batches. `order by id` keeps the pick on the partial index.
 *
 * At the end it drops the index of the words folded from the text, which served only the rows without stored ones.
 */
export async function backfillFoldedSearch(db: Database, batch = 500, minPauseMs = 250): Promise<number> {
  let filled = 0;
  for (;;) {
    const started = Date.now();
    const rows = rowsOf(
      await db.execute(sql`update ${t} set title = title where ${t.id} in (
        select ${t.id} from ${t} where ${t.foldTsv} is null order by ${t.id} limit ${batch})
        and ${t.foldTsv} is null returning 1`),
    );
    // An empty batch may be one another process filled while this one waited for its rows: only no row left is the end.
    if (rows.length === 0 && (await allStored(db))) {
      await db.execute(sql`drop index concurrently if exists search_documents_fold_idx`);
      return filled;
    }
    filled += rows.length;
    await Bun.sleep(Math.max(minPauseMs, Date.now() - started));
  }
}

/** Words of 4+ letters also match as prefixes ("anúncio" finds "anúncios"); shorter ones would match too much. */
const PREFIX_MIN = 4;

/** `words` joined by `op`, each accent-folded and quoted, so no word is read as tsquery syntax. */
const wordsQuery = (words: string[], op: "&" | "|", prefix: boolean) =>
  sql`to_tsquery('simple', (select string_agg(quote_literal(search_fold(w))
    || ${prefix ? sql.raw(`case when char_length(w) >= ${PREFIX_MIN} then ':*' else '' end`) : sql.raw("''")}, ${` ${op} `})
    from unnest(${`{${words.map((w) => `"${w}"`).join(",")}}`}::text[]) w))`;

/** Below this `word_similarity` a typo fallback hit is noise ("anucio" against "anúncio" is 0.5). */
const FUZZY_MIN = 0.5;
// ponytail: the typo fallback reads only the newest documents in scope, as no index serves the comparison; a trigram GIN
// index on the folded text when typos in older ones matter.
const FUZZY_SCAN = 5000;
/**
 * With `any`, only the newest this many matches are ranked. A run's request of up to 30 words, long ones as prefixes,
 * can match most of a big workspace's documents, and each match costs a few `ts_rank_cd` and its title folded again:
 * the work would grow with the workspace instead of with what is asked.
 */
export const ANY_RANK_CANDIDATES = 1000;

/**
 * Hybrid search on Postgres (`search_documents`): full-text on accent-folded words, long words matching as prefixes
 * too, and, when vectors exist, cosine distance with pgvector; the two rankings are fused with reciprocal-rank fusion,
 * plus a small recency bonus. When the words match nothing, a typo-tolerant pass (pg_trgm, when installed) stands in
 * for full-text. Every query is scoped to the org and filtered by visibility in SQL (`channel_ids <@ visible`).
 */
export function createPostgresSearchResolver(
  db: Database,
  { anyRankCandidates = ANY_RANK_CANDIDATES }: { anyRankCandidates?: number } = {},
): SearchIndexResolver {
  /** A yes/no about the server, asked once (again after an error). */
  const once = (question: SQL) => {
    let answer: Promise<boolean> | undefined;
    return () =>
      (answer ??= db.execute(question).then(
        (r) => rowsOf<{ ok: boolean }>(r)[0]?.ok === true,
        () => {
          answer = undefined;
          return false;
        },
      ));
  };
  // Older pgvector (0.7 and before) has no iterative scans: its vector queries run without them.
  const iterativeScans = once(sql`select string_to_array(extversion, '.')::int[] >= array[0, 8] as ok
    from pg_extension where extname = 'vector'`);
  // Optional (migration 0421): without it, no typo fallback.
  const trigrams = once(sql`select true as ok from pg_extension where extname = 'pg_trgm'`);
  // Asked again until the backfill is done: until then, rows without stored words are matched on their text.
  let allFolded = false;
  const folded = async () => (allFolded ||= await allStored(db));
  /** The documents `ranked` finds (their `id`s, a few dozen at most), by `order` of its columns, in one statement. */
  const rowsOfRanked = (on: Executor, ranked: SQL, order: SQL): Promise<HitRow[]> =>
    on.select(hitColumns).from(t).innerJoin(sql`(${ranked}) ranked`, sql`${t.id} = ranked.id`).orderBy(order).execute();
  return {
    async forOrg(orgId) {
      return {
        backend: "postgres",
        async upsert(docs) {
          for (const d of docs) {
            if (d.orgId !== orgId) throw new Error("document belongs to another organization");
            const values = {
              orgId,
              kind: d.kind,
              sourceId: d.sourceId,
              channelIds: d.channelIds,
              // Keywords ride on the title's second line: indexed and ranked as the title, cut off every hit.
              title: d.keywords?.trim()
                ? `${(d.title ?? "").replace(/\n/g, " ")}\n${d.keywords.trim()}`
                : (d.title ?? ""),
              body: d.body,
              embedding: d.embedding ?? null,
              embeddingModel: d.embedding ? (d.embeddingModel ?? null) : null,
              sourceCreatedAt: d.createdAt,
              updatedAt: new Date(),
            };
            await db
              .insert(t)
              .values(values)
              .onConflictDoUpdate({ target: [t.kind, t.sourceId], set: values });
          }
        },
        async delete(refs) {
          for (const r of refs) {
            await db.delete(t).where(and(eq(t.orgId, orgId), eq(t.kind, r.kind), eq(t.sourceId, r.sourceId)));
          }
        },
        async query(q) {
          const limit = Math.min(q.limit ?? 20, 100);
          const text = q.text.trim();
          const filtered = Boolean(q.messages || q.after || q.before);
          if (!text && !q.embedding && !filtered) return [];
          const issues = q.visibleIssueScopes?.length
            ? [sql`(${t.kind} = 'issue' and ${t.channelIds} <@ ${uuids(q.visibleIssueScopes)})`]
            : [];
          const files = q.visibleFileScopes?.length
            ? [sql`(${t.kind} = 'file' and ${t.sourceId} = any(${uuids(q.visibleFileScopes)}))`]
            : [];
          const visible = sql`(${sql.join([sql`${t.channelIds} <@ ${uuids(q.visibleChannelIds)}`, ...issues, ...files], sql` or `)})`;
          const kinds = q.messages
            ? eq(t.kind, "message")
            : q.kinds && q.kinds.length > 0
              ? inArray(t.kind, q.kinds)
              : undefined;
          const m = schema.messages;
          const onMessage = q.messages ? messageConditions(q.messages) : null;
          const pins = schema.messagePins;
          const scope = and(
            eq(t.orgId, orgId),
            visible,
            kinds,
            q.after ? gte(t.sourceCreatedAt, q.after) : undefined,
            q.before ? lt(t.sourceCreatedAt, q.before) : undefined,
            // `messages` is partitioned on `created_at` (ADR 0009): bounding it prunes the probe to one partition.
            // The document's copy went through a JS Date, so it is the message's time cut to the millisecond.
            onMessage
              ? sql`exists (select 1 from ${m} where ${m.orgId} = ${t.orgId} and ${m.id} = ${t.sourceId}
                  and ${m.createdAt} >= ${t.sourceCreatedAt}
                  and ${m.createdAt} < ${t.sourceCreatedAt} + interval '1 millisecond' and ${onMessage})`
              : undefined,
            // Pins are few: the search starts from them instead of walking every message document.
            q.messages?.pinned
              ? sql`${t.sourceId} in (select ${pins.messageId} from ${pins}
                  where ${pins.channelId} = any(${uuids(q.visibleChannelIds)}) and ${pins.orgId} = ${orgId})`
              : undefined,
          );
          const backfilled = text ? await folded() : true;
          const matches = (query: SQL) =>
            backfilled
              ? sql`${t.foldTsv} @@ ${query}`
              : sql`(${t.foldTsv} @@ ${query} or (${t.foldTsv} is null and ${foldedTsv} @@ ${query}))`;
          const anyWords = contentWords(text);
          const useAny = q.match === "any" && anyWords.length > 0;
          const allWords = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
          // `exact`: the words as typed (websearch syntax with `all`). `loose`, what a document must match: the same
          // with long words as prefixes too, except where a phrase or an excluded word is (a bag of words loses them).
          const exact = useAny
            ? wordsQuery(anyWords, "|", false)
            : sql`websearch_to_tsquery('simple', search_fold(${text}))`;
          const loose = useAny
            ? wordsQuery(anyWords, "|", true)
            : allWords.length > 0 && !/"|(?:^|\s)-\S/.test(text)
              ? sql`(${exact} || ${wordsQuery(allWords, "&", true)})`
              : exact;
          // Ranks read `hit` (the text query below): a document's stored words.
          const words = sql.raw("hit.fts");
          // A word found as typed counts twice (in `exact` and `loose`): it ranks above one found by its prefix.
          const allRank = sql`(ts_rank_cd(${words}, ${loose}) + ts_rank_cd(${words}, ${exact}))`;
          // Retrieval: matches per word of the document (a long one mentioning a word in passing doesn't outrank a
          // short one about it), doubled when the title has one. The title only multiplies: a common word in many
          // titles ("empresa") doesn't lift a page that barely mentions it.
          const density = sql`ts_rank_cd(${words}, ${loose}, 2|32)`;
          // "Pasta/Título" would parse as one path token: the slash goes, so the title's first word counts.
          const titleMatches = (query: SQL) =>
            sql`(to_tsvector('simple', search_fold(replace(hit.title, '/', ' '))) @@ ${query})`;
          const inTitle = titleMatches(loose);
          const anyRank = sql`((${density} + ts_rank_cd(${words}, ${exact}, 2|32)) * (1 + ${inTitle}::int))`;
          // A run's context takes a page on a word as typed only: a prefix in its title ("fornecedor" in
          // "Fornecedores e contratos") would bring it into small talk that merely names the subject.
          const relevant =
            useAny && q.minTextRank
              ? sql`(${density} >= ${q.minTextRank} and (${titleMatches(exact)} or (${sql.join(
                  anyWords.map((w) => sql`(${words} @@ ${wordsQuery([w], "|", false)})::int`),
                  sql` + `,
                )}) >= 2))`
              : undefined;
          const toHit = (row: HitRow, score: number): SearchHit => ({
            kind: row.kind as SearchKind,
            sourceId: row.sourceId,
            channelIds: row.channelIds,
            title: row.title.split("\n")[0] ?? "",
            snippet: row.body.slice(0, 300),
            score,
            createdAt: row.sourceCreatedAt,
          });
          // By date: the full-text matches (or everything the filters let through), no vectors.
          if ((!text && !q.embedding) || (q.sort && q.sort !== "relevance")) {
            if (text && q.match === "any" && !useAny) return [];
            const rows = await db
              .select(hitColumns)
              .from(t)
              .where(and(scope, text ? matches(loose) : undefined))
              .orderBy(q.sort === "oldest" ? asc(t.sourceCreatedAt) : desc(t.sourceCreatedAt))
              .limit(limit);
            return rows.map((row) => toHit(row, 0));
          }

          const ranks = new Map<string, { score: number; row: HitRow }>();
          const add = (rows: HitRow[]) => {
            rows.forEach((row, i) => {
              const hit = ranks.get(row.id) ?? { score: 0, row };
              hit.score += 1 / (RRF_K + i + 1);
              ranks.set(row.id, hit);
            });
          };
          // Full-text and vector rankings run in parallel (one round trip each, not in sequence).
          // `offset 0` keeps the subquery whole: Postgres would otherwise compute `fts` again for every rank using it.
          // Searched by any word, kinds an org holds few of (memory, wiki, issues, files) match their words outside it:
          // Postgres estimates a many-word OR query as rare and ANDs the org's rows with the words' GIN bitmap, which
          // covers every workspace's messages (seconds of CPU a query, and a run's context waits on two). Messages,
          // and every-word searches (a small bitmap, while a workspace may hold thousands of issues), keep the GIN.
          const fewPerOrg = useAny && !q.messages && !!q.kinds?.length && !q.kinds.includes("message");
          const found = sql`select ${t.id} as id, ${t.title} as title, ${t.sourceCreatedAt} as at,
              coalesce(${t.foldTsv}, ${foldedTsv}) as fts
            from ${t} where ${scope} ${fewPerOrg ? sql`` : sql`and ${matches(loose)}`} offset 0`;
          const candidates = useAny
            ? sql`select * from (${found}) c ${fewPerOrg ? sql`where c.fts @@ ${loose}` : sql``}
                order by c.at desc limit ${anyRankCandidates}`
            : found;
          const textRows =
            text && (q.match !== "any" || useAny)
              ? rowsOfRanked(
                  db,
                  sql`select hit.id, hit.at, ${useAny ? anyRank : allRank} as rank from (${candidates}) hit
                    ${relevant ? sql`where ${relevant}` : sql``} order by rank desc, hit.at desc limit 50`,
                  sql`ranked.rank desc, ranked.at desc`,
                )
              : Promise.resolve([]);
          const vectorRows = async () => {
            const made = await q.embedded;
            const embedding = made?.vectors[0] ?? q.embedding;
            const embeddingModel = made?.model ?? q.embeddingModel;
            if (!embedding) return [];
            const vec = sql`${vectorLiteral(embedding)}::vector`;
            // pgvector's shape for a filtered search with a distance cut: the filters inside, the cut outside.
            const nearest = sql`with nearest as materialized (
                    select ${t.id} as id, ${t.embedding} <=> ${vec} as distance from ${t}
                    where ${scope} and ${t.embedding} is not null
                      ${embeddingModel ? sql`and ${t.embeddingModel} = ${embeddingModel}` : sql``}
                    order by distance limit 50
                  ) select id, distance from nearest where distance < ${q.maxDistance ?? 0.75}`;
            // `+ 0`: Postgres 17+ would trust the relaxed scan's order and skip the sort.
            const closest = sql`ranked.distance + 0`;
            return (await iterativeScans())
              ? db.transaction(async (tx) => {
                  await tx.execute(ITERATIVE_SCAN);
                  return rowsOfRanked(tx, nearest, closest);
                })
              : rowsOfRanked(db, nearest, closest);
          };
          // Typos: when the words match nothing, the documents that hold something close to them. Never for a run's
          // context (`minTextRank`), which must stay empty when nothing fits.
          const fuzzyRows = async () => {
            const typed = contentWords(text).join(" ");
            if (!typed || q.minTextRank || !(await trigrams())) return [];
            const close = sql`select id, similarity from (
                select id, word_similarity(search_fold(${typed}), search_fold(title || ' ' || body)) as similarity
                from (select ${t.id} as id, ${t.title} as title, left(${t.body}, 2000) as body from ${t}
                  where ${scope} order by ${t.sourceCreatedAt} desc limit ${FUZZY_SCAN}) newest
              ) d where similarity >= ${FUZZY_MIN} order by similarity desc limit 20`;
            return db.transaction(async (tx) => {
              await tx.execute(DATE_ORDER_SCAN);
              return rowsOfRanked(tx, close, sql`ranked.similarity desc`);
            });
          };
          const [byText, byVector] = await Promise.all([
            textRows.then((rows) => (rows.length > 0 || !text ? rows : fuzzyRows())),
            vectorRows(),
          ]);
          add(byText);
          const passed = new Set(byText.map((r) => r.id));
          add(q.minTextRank ? byVector.filter((r) => passed.has(r.id)) : byVector);
          const now = Date.now();
          return [...ranks.values()]
            .map(({ score, row }) => {
              // Up to +10% for recent items (half-life ~30 days).
              const ageDays = (now - row.sourceCreatedAt.getTime()) / 86_400_000;
              return { score: score * (1 + 0.1 * 0.5 ** (ageDays / 30)), row };
            })
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map(({ score, row }) => toHit(row, score));
        },
      };
    },
  };
}
