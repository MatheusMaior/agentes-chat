import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { organizations } from "./tenancy";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * The core search index (docs/adr/0017-search-and-context.md):
 * one row per searchable thing (message, context item, issue,
 * file), fed by the outbox. Hybrid: full-text (`foldTsv`, `simple` config so
 * Portuguese and English both work) + pgvector (`embedding`, optional).
 * Visibility travels with the document: `channel_ids` are ALL required (the
 * most restrictive of the sources); empty = visible to the whole org.
 */
export const searchDocuments = pgTable(
  "search_documents",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    sourceId: uuid().notNull(),
    channelIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    title: text().notNull().default(""),
    body: text().notNull(),
    /** Read by nothing: search matches on `foldTsv`. */
    tsv: tsvector().generatedAlwaysAs(sql`to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, ''))`),
    /**
     * The words search matches and ranks on, accents folded (`search_fold`), stored so a search reads them instead of
     * folding every matching document's text again. Kept by a trigger (migration 0443) rather than generated: adding a
     * generated column rewrites the table. Null only on rows from before it, until the boot backfill reaches them.
     */
    foldTsv: tsvector(),
    embedding: vector({ dimensions: 1024 }),
    embeddingModel: text(),
    /** When the source was created (recency ranking). */
    sourceCreatedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.kind, t.sourceId),
    index().on(t.orgId, t.kind),
    // Searches listed by date (ADR 0123): a filter with no words, or newest/oldest first.
    index().on(t.orgId, t.kind, t.sourceCreatedAt),
    // The typo fallback reads a workspace's newest documents of every kind.
    index().on(t.orgId, t.sourceCreatedAt).concurrently(),
    // A workspace's documents that have a vector, few beside all of its messages.
    index("search_documents_org_embedded_idx").on(t.orgId).where(sql`${t.embedding} is not null`).concurrently(),
    // Migration 0421's index of the words folded from the text is left out here: `backfillFoldedSearch` drops it once
    // every row has its `fold_tsv`.
    index("search_documents_fold_tsv_idx").using("gin", t.foldTsv).concurrently(),
    // The rows the backfill has yet to reach: empty once it is done, which is how search knows it is.
    index("search_documents_fold_pending_idx").on(t.id).where(sql`fold_tsv is null`).concurrently(),
    index("search_documents_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
  ],
);

export const contextKindEnum = pgEnum("context_kind", [
  "thread_summary",
  "period_summary",
  "decision",
  "fact",
  "preference",
  "open_question",
  "entity_profile",
  "note",
  "lesson",
  /** A lasting rule a person gave an agent (a permission, a destination): in every run it acts for them (ADR 0120). */
  "rule",
]);
export const trustEnum = pgEnum("context_trust", ["high", "low"]);
export const contextStatusEnum = pgEnum("context_status", ["active", "archived"]);

/**
 * One piece of evidence behind an item. Weight order: outcome > human > agent = app > self. `app`: a person's text
 * sent through a connected AI app (`ref` is the person); outside content, so it never verifies an item (ADR 0119).
 */
export interface ContextEvidence {
  type: "outcome" | "human" | "agent" | "app" | "self";
  /** Message id, outcome id or approval id. */
  ref: string;
  /** For `agent`/`self`: the agent that made the claim. */
  agentId?: string;
  at: string;
  /**
   * `human` only: the item's content is this message's exact words, saved in a run that read outside content (ADR
   * 0167). Its title is the agent's wording, for people only: a model reads the quote alone.
   */
  quote?: boolean;
}

/**
 * Derived context (ADR 0017) and agent memories, in one table
 * (docs/adr/0017-search-and-context.md). Summaries, decisions, facts,
 * preferences, open questions, entity profiles; notes and lessons belong to
 * an agent (`agent_id`) or, with `agent_id` null and kind `lesson`, to the
 * team (playbook). Never overwritten: a new version supersedes the old one
 * (`superseded_by`). Visibility is inherited from the sources (most
 * restrictive): every channel in `channel_ids` is required.
 */
export const contextItems = pgTable(
  "context_items",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: contextKindEnum().notNull(),
    /** `thread`, `channel`, `org`, `agent` or `entity`. */
    scopeType: text().notNull(),
    scopeId: text(),
    /** Owner agent of notes and lessons; null = shared. */
    agentId: uuid(),
    /** Normalized subject, for dedupe and contradiction detection. */
    subjectKey: text().notNull().default(""),
    title: text().notNull().default(""),
    content: text().notNull(),
    /**
     * Where the full, current version lives (an issue, a doc, a ticket, a Drive file): a URL or the id its reading tool
     * takes. The item then keeps only the fact that matters, not a copy that goes stale.
     */
    link: text(),
    sourceIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    channelIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    trust: trustEnum().notNull().default("high"),
    /** `verified` needs an observed outcome or a person; agent claims alone stay `unverified`. */
    verified: boolean().notNull().default(true),
    evidence: jsonb().$type<ContextEvidence[]>().notNull().default([]),
    confidence: real().notNull().default(0.7),
    /** Grows when retrieved and used, decays with age and disuse. */
    relevance: real().notNull().default(0.5),
    useCount: integer().notNull().default(0),
    /** Times the same lesson/fact was seen again. */
    recurrence: integer().notNull().default(1),
    lastUsedAt: timestamp({ withTimezone: true }),
    pinned: boolean().notNull().default(false),
    /** Items the judge found on the same topic but kept apart (related, or in conflict) (ADR 0028). */
    relatedIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** Another item contradicts this one; shown to models as disputed until a person resolves it. */
    disputed: boolean().notNull().default(false),
    status: contextStatusEnum().notNull().default("active"),
    supersededBy: uuid(),
    version: integer().notNull().default(1),
    /** Summaries: the newest source they cover. */
    coversUntil: timestamp({ withTimezone: true }),
    /** `job`, `agent` or `person`. */
    createdByKind: text().notNull().default("job"),
    createdById: text(),
    /** A proposal was already made from this item. */
    proposedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    index().on(t.orgId, t.kind, t.status),
    index().on(t.orgId, t.scopeType, t.scopeId),
    index().on(t.agentId, t.status),
    index().on(t.orgId, t.subjectKey),
    // Speeds up `source_ids && $ids` (`memoriesFor`) on every conversation message list load.
    index("context_items_source_ids_gin_idx").using("gin", t.sourceIds),
  ],
);

/** Which items a run's context included: feeds relevance (and feedback). */
export const contextUsage = pgTable(
  "context_usage",
  {
    orgId: uuid().notNull(),
    runId: uuid().notNull(),
    itemId: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.itemId] }), index().on(t.itemId)],
);

export const proposalTargetEnum = pgEnum("proposal_target", [
  "agent_instructions",
  "org_context",
  "agent_role",
  "agent_access",
  "skill",
  "agent_settings",
]);
/** `undone`: applied, then put back by a person (ADR 0219). */
export const proposalStatusEnum = pgEnum("proposal_status", ["pending", "accepted", "rejected", "stale", "undone"]);

/**
 * An app turned on or off for an agent: `request_permission`'s unit (a built-in scope or `connector:<connectionId>`),
 * or a built-in area at a level (`area:<area>`, its scopes in `scopes`).
 */
export interface ProposedAccessLine {
  id: string;
  /** Its name when proposed (the connection's label, the scope's English label). */
  label: string;
  on: boolean;
  /** A connection turned on at a level: "read" grants `scopes`, "write" the whole connection. None: as "write". */
  level?: "read" | "write";
  /** With level "read": the connection's read scopes when proposed. */
  scopes?: string[];
  /**
   * A connection's grants before the change (denials aside; with `tools`, denials too), or a built-in area's (`area:`
   * lines), so Undo puts back exactly those.
   */
  before?: string[];
  /** A connection's tools turned on or off one by one (the Access tab's "Personalizado"), after its level. */
  tools?: { name: string; on: boolean }[];
  /** With `tools` and no level: the connection keeps its level, only those tools change. */
  keepLevel?: boolean;
  /** `scopes` become every grant on the connection, denials included (the Undo of a line with `tools`). */
  exact?: boolean;
}

/**
 * One setting of an agent the team's right hand proposes to change (ADR 0137): its value then (`from`) and the one
 * proposed (`to`). `channel_add` / `channel_remove` / `reply_mode` name their channel in `channelId`, `skill` (on or
 * off) its skill in `skillId`; `label` is what the card shows for a value that is an id (a model's, an account's, a
 * person's or a channel's name, the skill's). `group` holds its department's name, or null for none. `effort` holds how
 * hard it thinks as `agents.brain_effort` stores it (null: its default).
 */
export interface ProposedSettingLine {
  field:
    | "model"
    | "effort"
    | "ai_account"
    | "budget"
    | "owner"
    | "audience"
    | "channel_add"
    | "channel_remove"
    | "reply_mode"
    | "skill"
    | "name"
    | "look"
    | "group"
    | "reports_to"
    | "handle"
    | "owner_role"
    | "editors"
    | "media_replies"
    | "learns_skills"
    | "archive"
    | "delete";
  from: unknown;
  to: unknown;
  channelId?: string;
  skillId?: string;
  label?: { from?: string; to?: string };
  /** `budget`: at or below what the agent spent this month, so applying it stops the agent at once. */
  pausesNow?: boolean;
  /** The team's right hand's `model` or `effort`: the person whose own AI (`right_hand_brains`) it changes. */
  person?: string;
}

/**
 * A proposed change to an agent's instructions, role or access, or to the org
 * context: made from a recurring or high-confidence verified item, or by an
 * agent a person asked in conversation (`proposed_by_agent_id`). Text changes
 * are stored as a diff, access as lines. Never applied without a person who
 * may make that change. Stale when what it was made against changed since.
 */
export const contextProposals = pgTable(
  "context_proposals",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    target: proposalTargetEnum().notNull(),
    agentId: uuid(),
    /** The agent that proposed it; null for memory promotions with no agent and older rows (their target agent). */
    proposedByAgentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    /** SHA-256 of the text the diff applies to (`agent_access`: of the agent's grants). */
    baseHash: text().notNull(),
    proposedText: text().notNull(),
    diff: text().notNull(),
    /** `agent_access` only. */
    access: jsonb().$type<ProposedAccessLine[]>(),
    /** `agent_settings` only. */
    settings: jsonb().$type<ProposedSettingLine[]>(),
    /** The person who asked for it in conversation; null for memory promotions and older rows. */
    requestedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    /** When the person who asked sent it to whoever may decide it ("Pedir a um admin"). */
    askedAt: timestamp({ withTimezone: true }),
    rationale: text().notNull(),
    /** `skill` only: the skill's file it changes (its whole text in `proposed_text`); null: its body. */
    skillPath: text(),
    itemIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    status: proposalStatusEnum().notNull().default("pending"),
    decidedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    /** The agent that decided it after its review (ADR 0219); null when a person did. */
    decidedByAgentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    /**
     * The review's one line on why it was applied or left out, for the people who look after the agent and for the
     * agent: in `review_locale`, or, on a row from before it had one, in English or in the language of the text it
     * changed.
     */
    review: text(),
    /**
     * The app language `review` was written in for people (a code of `@agenteschat/i18n/locale`): the person who asked
     * for the change, else who looks after the agent, else the workspace's first owner (ADR 0219). Null on a row the
     * review never wrote for people: the apps show none of its line there but on a text change, whose language it took.
     */
    reviewLocale: text(),
    decidedAt: timestamp({ withTimezone: true }),
    undoneByUserId: text().references(() => users.id, { onDelete: "set null" }),
    undoneAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    index().on(t.orgId, t.status),
  ],
);

/**
 * Ground truth about what an agent's actions led to (tests, CI, merges,
 * reverts, deploys, rollbacks, error spikes, reopened issues, refused
 * approvals), tied back to the run when known. Fed by tool results,
 * approvals and webhooks; the strongest evidence for lessons.
 */
export const outcomes = pgTable(
  "outcomes",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid(),
    runId: uuid(),
    stepSeq: integer(),
    kind: text().notNull(),
    /** `positive` or `negative`. */
    polarity: text().notNull(),
    /** What it is about, e.g. `acme/app#42` or `deploy:prod`. */
    subject: text().notNull().default(""),
    summary: text().notNull().default(""),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** `tool`, `approval`, `webhook`. */
    source: text().notNull(),
    channelId: uuid(),
    threadRootId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.agentId, t.createdAt), index().on(t.orgId, t.subject)],
);

/**
 * One agent's week as the weekly quality pass measured it, with no model call (`packages/engine/src/agent-quality.ts`):
 * its numbers, and the one measure far off its own usual of the four weeks before (`flag`), which its owner's next card
 * from the right hand shows once.
 */
export const agentQualityWeeks = pgTable(
  "agent_quality_weeks",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** The UTC Monday the measured week ended on: one row per agent and week. */
    week: date({ mode: "string" }).notNull(),
    numbers: jsonb().$type<Record<string, number | null>>().notNull(),
    flag: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique().on(t.agentId, t.week), index().on(t.orgId, t.createdAt)],
);

/** Reactions on messages (thumbs up/down on agent replies feed agent lessons and relevance). */
/** Reactions on messages: by a person (`user_id`) or by an agent (`agent_id`, the `react` tool), never both. */
export const messageReactions = pgTable(
  "message_reactions",
  {
    orgId: uuid().notNull(),
    messageId: uuid().notNull(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid().references(() => agents.id, { onDelete: "cascade" }),
    /** `+1`, `-1` or an emoji. */
    reaction: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("message_reactions_user").on(t.messageId, t.userId, t.reaction).where(sql`${t.userId} is not null`),
    uniqueIndex("message_reactions_agent").on(t.messageId, t.agentId, t.reaction).where(sql`${t.agentId} is not null`),
    index().on(t.orgId, t.messageId),
    check("message_reactions_one_reactor", sql`(${t.userId} is null) <> (${t.agentId} is null)`),
  ],
);

/** `context.learn` jobs per agent and day (UTC), against `LEARN_MAX_PER_AGENT_DAY` (ADR 0120). */
export const agentLearningDays = pgTable(
  "agent_learning_days",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    day: date().notNull(),
    jobs: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.day] }), index().on(t.orgId)],
);

/** Reflection bookkeeping per thread: bounded runs, never twice over the same messages. */
export const threadReflections = pgTable(
  "thread_reflections",
  {
    orgId: uuid().notNull(),
    threadRootId: uuid().primaryKey(),
    channelId: uuid().notNull(),
    runs: integer().notNull().default(0),
    /** Newest message covered by the last reflection. */
    coveredUntil: timestamp({ withTimezone: true }),
    lastAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.orgId)],
);

/**
 * An agent's notebook (ADR 0167, addendum of 2026-12-02): one Markdown page every run of the agent reads, and one per
 * person for what it notes in that person's own DM with it. Each save is a row; the newest is the page. Never indexed:
 * search, Drive and the wiki don't read it.
 */
export const agentNotebookVersions = pgTable(
  "agent_notebook_versions",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    /** Whose own page it is (their DM with the agent); null: the agent's shared page. */
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    content: text().notNull(),
    /** The run and the message it answered, when the agent wrote it; a person's edit in the app has neither. */
    runId: uuid(),
    triggerMessageId: uuid(),
    /** The person who wrote it in the app. */
    editedByUserId: text(),
    /** Written by a run that read outside content, or carried over from a version that was: read as data. */
    fromOutside: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    index().on(t.orgId, t.agentId, t.userId, t.createdAt),
  ],
);
