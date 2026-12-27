import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { agentGroups, agents } from "./agents";
import { users } from "./auth";
import { organizationMembers, organizations, orgRoles } from "./tenancy";

export const channelVisibilityEnum = pgEnum("channel_visibility", ["public", "private"]);
/**
 * `channel`: a named channel. `dm`: a direct conversation (person↔person or person↔agent), participants only.
 * `task`: a task's conversation (ADR 0145): read by whoever sees the task, never listed; only agents are members.
 * `file`: a live file's conversation (ADR 0199): read by whoever reads the file, never listed; only agents are members.
 * `forum` is unused: the forum was removed (migration 0216), and Postgres drops an enum value only by recreating the
 * type, which would rewrite `channels` under a lock.
 */
export const channelKindEnum = pgEnum("channel_kind", ["channel", "dm", "forum", "task", "file", "code"]);
/** The kinds a channel has: no row is `forum` since migration 0216. */
export type ChannelKind = Exclude<(typeof channelKindEnum.enumValues)[number], "forum">;

/** A conversation space. `public`: any member of the organization may join; `private`: invite only. */
export const channels = pgTable(
  "channels",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Lower-case, unique per organization, e.g. `engineering`. */
    name: text().notNull(),
    topic: text().notNull().default(""),
    visibility: channelVisibilityEnum().notNull().default("public"),
    /**
     * A private channel limited to departments or roles (ADR 0125): whoever holds one of these roles at the time
     * also sees it and may join; losing them takes the person out. Empty: invite only. Always empty when public.
     */
    audienceRoleIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    kind: channelKindEnum().notNull().default("channel"),
    /** DMs: the sorted participants (`a:<agentId>|u:<userId>`), unique per org, so a DM is opened, not duplicated. */
    dmKey: text(),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp({ withTimezone: true }),
    /**
     * Deleted by an owner or admin (archived too, so nothing lists it): its contents are purged by the `channel.delete`
     * job and the row stays as a tombstone, named `deleted-<id>`, for its runs, usage and audit. Never undone.
     */
    deletedAt: timestamp({ withTimezone: true }),
    /** Its sector (ADR 0240; channels only); null: under Canais, with none. Deleting the sector clears it. */
    groupId: uuid().references(() => agentGroups.id, { onDelete: "set null" }),
    /** Order inside its sector (or among the channels with none), from 0. */
    position: integer().notNull().default(0),
    /**
     * Agents asked in the main timeline answer in the thread under the message that called them (ADR 0214). Off by
     * default (ADR 0261 addendum of 2026-12-02); read for regular channels only, so the value on other kinds means
     * nothing. Each run keeps the value it was created with (`agent_runs.reply_in_thread`).
     */
    replyInThreads: boolean().notNull().default(false),
    /**
     * The agent responsible for the channel (ADR 0095, addendum of 2026-11-23): one of its member agents, or none.
     * What a person says to the room goes to it, and it is given the turn when work it didn't hand off ends here.
     * Regular channels only; cleared when the agent leaves the channel.
     */
    leadAgentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    /** A voice channel (ADR 0298): a regular channel whose page is a call people and agents drop into. */
    voice: boolean().notNull().default(false),
  },
  (t) => [unique().on(t.orgId, t.name), unique().on(t.orgId, t.id), unique().on(t.orgId, t.dmKey)],
);

/** Where each person stopped reading a channel (unread counts). */
export const channelReads = pgTable(
  "channel_reads",
  {
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastReadAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /**
     * The furthest this person had read when they marked it unread (`lastReadAt` moves back then): the other people's
     * "Visto" never goes back. Null until then.
     */
    seenAt: timestamp({ withTimezone: true }),
    /** Muted by this person: never looks unread to them; mentions of them still count. */
    muted: boolean().notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.userId] }),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
  ],
);

/**
 * Where each person stopped reading a thread's replies (the thread list's unread). A followed thread's reply stays
 * unread until this passes it, whatever the channel's read (`channel_reads`) says. Keyed by the root message (no
 * foreign key to the partitioned `messages`).
 */
export const threadReads = pgTable(
  "thread_reads",
  {
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    rootMessageId: uuid().notNull(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastReadAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.rootMessageId, t.userId] }),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
  ],
);

/** Who is in a channel: exactly one of `user_id` (person) or `agent_id` (agent). */
export const channelMembers = pgTable(
  "channel_members",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid().references(() => agents.id, { onDelete: "cascade" }),
    /**
     * Agents only: the router may pick this agent for messages without a
     * mention in this channel. Off = the agent answers only when @mentioned here.
     */
    autoReply: boolean().notNull().default(true),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Composite FK: a membership can never point at another organization's channel.
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    unique().on(t.channelId, t.userId),
    unique().on(t.channelId, t.agentId),
    index().on(t.userId),
    index().on(t.agentId),
    check("channel_members_one_member", sql`(${t.userId} is null) <> (${t.agentId} is null)`),
  ],
);

/**
 * A channel's exceptions to the workspace's keys (ADR 0134): for one role (`everyone` too) or one person, keys
 * allowed or denied in this channel only. Only `post`, `talk_to_agents` and `manage_channels` (`CHANNEL_KEYS`).
 */
export const channelPermissionOverrides = pgTable(
  "channel_permission_overrides",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    roleId: uuid(),
    userId: text(),
    allow: text().array().notNull().default(sql`'{}'::text[]`),
    deny: text().array().notNull().default(sql`'{}'::text[]`),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.roleId], foreignColumns: [orgRoles.orgId, orgRoles.id] }).onDelete("cascade"),
    foreignKey({
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
    unique().on(t.channelId, t.roleId),
    unique().on(t.channelId, t.userId),
    check("channel_permission_overrides_one_target", sql`(${t.roleId} is null) <> (${t.userId} is null)`),
    check(
      "channel_permission_overrides_keys",
      sql`not (${t.allow} && ${t.deny}) and ${t.allow} <@ array['post', 'talk_to_agents', 'manage_channels']::text[]
        and ${t.deny} <@ array['post', 'talk_to_agents', 'manage_channels']::text[]`,
    ),
  ],
);

/** `app`: an integration app (ADR 0251), never a person; which one is in the server-set `meta.app`. */
export const authorTypeEnum = pgEnum("author_type", ["person", "agent", "app"]);

/**
 * How a message reached the server (ADR 0250). `app` (typed in our own web, desktop or phone app through a signed-in
 * session) is a person's own words; `mcp` (an AI app or a script with a personal token) and `surface` (an outside chat
 * bridged in, ADR 0187) are only with the server-set `meta.ownWords` (a `manage` connection, a linked sender's own
 * message), else they may carry anyone's text under the person's name. `system`: written by the server
 * (a routine's brief, a notice, a root). `integration`: posted by an integration app as itself (ADR 0251). `unknown`:
 * written before origins were recorded, never trusted as anyone's.
 */
export type MessageOrigin = "app" | "mcp" | "surface" | "agent" | "system" | "integration" | "unknown";

/**
 * Chat messages. Partitioned by month on `created_at` (see migration 0000 and
 * docs/adr/0009-messages-partitioning.md), so the primary key includes
 * `created_at` and no table can hold a foreign key to a message: references
 * such as `thread_id` and `agent_runs.trigger_message_id` are plain uuids.
 *
 * Author is polymorphic: a person (`author_user_id`), an agent (`author_agent_id`) or an integration app (neither;
 * `meta.app` names it).
 */
export const messages = pgTable(
  "messages",
  {
    /** UUIDv7, generated by the application, so ids sort by creation time. */
    id: uuid()
      .notNull()
      .$defaultFn(() => Bun.randomUUIDv7()),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    /** Root message of the thread this message replies in; null for a top-level message. */
    threadId: uuid(),
    authorType: authorTypeEnum().notNull(),
    authorUserId: text().references(() => users.id, { onDelete: "set null" }),
    authorAgentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    body: text().notNull(),
    /** Agents explicitly @mentioned in `body` (resolved at write time). */
    mentionedAgentIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** People mentioned by handle (`@ana`) who are members of the channel. */
    mentionedUserIds: text().array().notNull().default(sql`'{}'::text[]`),
    /**
     * Consecutive agent replies leading to this message in its thread: 0 for a
     * person's message, trigger hop + 1 for an agent's. Enforces AGENT_MAX_HOPS.
     */
    hop: integer().notNull().default(0),
    /**
     * The stretch it belongs to (ADR 0089): the work agents do on their own since a person last acted. An
     * agent's message carries its run's; null for a root (a person's message, a routine's report), whose
     * stretch is its own id.
     */
    stretchId: uuid(),
    /** The run that produced this message (agent messages only). */
    agentRunId: uuid(),
    /** Structured attachments, e.g. `{ "approvalId": "…" }` for an approval card. */
    meta: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** How it reached the server (`MessageOrigin`); set by the server, never by a client. */
    origin: text().$type<MessageOrigin>().notNull().default("unknown"),
    editedAt: timestamp({ withTimezone: true }),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.createdAt] }),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    index().on(t.channelId, t.createdAt),
    index().on(t.threadId, t.createdAt),
    // The Threads page: replies grouped by thread within the channels a person sees.
    index().on(t.channelId, t.threadId, t.createdAt).where(sql`${t.threadId} is not null`),
    // Deleting a person or an agent sets their messages' author to null: without these it scans every partition.
    index().on(t.authorUserId).where(sql`${t.authorUserId} is not null`),
    index().on(t.authorAgentId).where(sql`${t.authorAgentId} is not null`),
    // A run's messages (learning from its turn, the tools that look back at what it posted): no channel to bound by.
    index().on(t.agentRunId).where(sql`${t.agentRunId} is not null`),
    check(
      "messages_author",
      sql`(${t.authorType} = 'person' and ${t.authorAgentId} is null) or (${t.authorType} = 'agent' and ${t.authorUserId} is null) or (${t.authorType} = 'app' and ${t.authorUserId} is null and ${t.authorAgentId} is null)`,
    ),
  ],
);

export const threadStateEnum = pgEnum("thread_state", ["open", "closed", "archived"]);

/**
 * State of a thread (ADR 0029). Threads stay implicit (`messages.thread_id` =
 * the root message id); a row exists only once a thread has state of its
 * own: created from a range of a conversation, closed, archived or titled.
 * Keyed by the root message (unique per org; no foreign key to `messages`,
 * which is partitioned).
 *
 * Context range (`context_*`): messages of `context_channel_id` from the
 * first to the last (by time), minus the excluded ones. The run's context
 * reads that range instead of "the channel messages before the root".
 * `context_moved`: the range left the channel and lives in the thread
 * (`thread_id` = root); `context_moved_message_ids` are exactly the moved
 * ones, so returning them never touches real replies.
 */
export const threads = pgTable(
  "threads",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    rootMessageId: uuid().notNull(),
    /** Null: the web shows the root message's text. */
    title: text(),
    /** The title was written by a model (`threads.assess`); a person's title is never overwritten. */
    titleAuto: boolean().notNull().default(false),
    /**
     * A cheap model judged the thread's matter done: the time of the last message
     * it read. Suggests "resolved?" while no newer message came (never closes).
     */
    resolvedSuggestedAt: timestamp({ withTimezone: true }),
    state: threadStateEnum().notNull().default("open"),
    /**
     * When someone first answered in it with "Responder" (the web's thread panel): replies from then
     * on live in the panel, and the channel shows one line where the thread left it. Null (an agent
     * answering the message that called it): the channel shows the replies in its own timeline.
     */
    openedByReplyAt: timestamp({ withTimezone: true }),
    createdBy: text().references(() => users.id, { onDelete: "set null" }),
    closedBy: text().references(() => users.id, { onDelete: "set null" }),
    closedAt: timestamp({ withTimezone: true }),
    archivedBy: text().references(() => users.id, { onDelete: "set null" }),
    archivedAt: timestamp({ withTimezone: true }),
    contextChannelId: uuid().references(() => channels.id, { onDelete: "set null" }),
    contextFirstMessageId: uuid(),
    contextLastMessageId: uuid(),
    /** Times of the first and last message of the range (the range query scans `(channel_id, created_at)`). */
    contextFirstAt: timestamp({ withTimezone: true }),
    contextLastAt: timestamp({ withTimezone: true }),
    contextExcludedMessageIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    contextMoved: boolean().notNull().default(false),
    contextMovedMessageIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    unique().on(t.orgId, t.rootMessageId),
    index().on(t.orgId, t.channelId, t.state),
  ],
);

/**
 * Threads that hold a confidential tool result (ADR 0190): a run there reads on and sends nothing elsewhere, the
 * thread's text reaches no model outside it, and what was kept of it is blanked after a while. A row from the first
 * such result on; `connection_ids` are the connections whose results set the mark, and `thinks_with` is what thought
 * for the run that read the first one (`model:<provider>`): the thread's words go to that and to nothing else. Keyed
 * by the root message (no foreign key to the partitioned `messages`).
 */
export const confidentialThreads = pgTable(
  "confidential_threads",
  {
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    rootMessageId: uuid().notNull(),
    connectionIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    thinksWith: text(),
    markedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.rootMessageId] }),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    index().on(t.markedAt),
  ],
);

/**
 * A person's explicit choice about a thread (the phone app's "Seguir"). No
 * row: they follow the threads they started or wrote in. `following`
 * true adds them (notified of replies, replies count as unread in the
 * channel); false mutes them even where they wrote. Keyed by the root
 * message (no foreign key to the partitioned `messages`).
 */
export const threadFollows = pgTable(
  "thread_follows",
  {
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    rootMessageId: uuid().notNull(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    following: boolean().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.rootMessageId, t.userId] }),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
  ],
);

/**
 * Messages pinned in a channel (anyone who can post there pins). The
 * message's `created_at` (its partition key) is kept for a direct lookup;
 * no foreign key to the partitioned `messages`.
 */
export const messagePins = pgTable(
  "message_pins",
  {
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    messageId: uuid().notNull(),
    messageCreatedAt: timestamp({ withTimezone: true }).notNull(),
    pinnedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.messageId] }),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    index().on(t.channelId, t.createdAt),
  ],
);

/**
 * What a message said before its writer edited or deleted it, and when (ADR 0336): one row per change, holding the
 * message as it was right before it. `edit`: the earlier words, with whatever looks like a credential masked, shown to
 * whoever reads the conversation. `delete`: everything the row held (`meta.undo`: what else went with it), for Undo and
 * nobody's to read. `restore`: only that it came back. `meta.passedOn`: no change of its own, but what it passes on was
 * deleted or came back (`messageForwards` keeps the words); agents are told by it. Deleted words are erased after 30 days
 * (`pruneMessageVersions`). `message_created_at` is the message's partition key; no foreign key to the partitioned
 * `messages`.
 */
export const messageVersions = pgTable(
  "message_versions",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    messageId: uuid().notNull(),
    messageCreatedAt: timestamp({ withTimezone: true }).notNull(),
    kind: text().$type<"edit" | "delete" | "restore">().notNull(),
    body: text().notNull().default(""),
    meta: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    byUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    index().on(t.messageId, t.createdAt),
    index().on(t.channelId, t.createdAt),
    // The daily prune.
    index("message_versions_due").on(t.createdAt).where(sql`${t.kind} <> 'edit'`),
    check("message_versions_kind", sql`${t.kind} in ('edit', 'delete', 'restore')`),
  ],
);

/** What a message brought from the ones it passes on, beside their words (`messageForwards.brought`). */
export interface ForwardBrought {
  /** Its files. `of`: whose, as a place in `source_ids`. `copied`: a copy placed there for this message alone. */
  files: { id: string; of: number; copied?: true }[];
  /** Whose GIF or sticker its `meta.media` is; absent when it is its own or there is none. */
  media?: number;
}

/** A forwarded message as it was before a source of its words was deleted (`messageForwards.kept`). */
export interface ForwardKept {
  /** The first of `source_ids` that is gone: the words shown end where that one's start. */
  at: number;
  /** `meta.forwarded`, `meta.media` and the files it brought, as `meta.artifacts` had them. */
  forwarded: Record<string, unknown>;
  media?: unknown;
  artifacts: { id: string }[];
  /** Copied files that went to the trash with the words. */
  trashed: string[];
  /** From this source on, the words were erased for good. */
  erased?: number;
}

/**
 * The messages whose words a forwarded one carries (`meta.forwarded`, ADR 0337), so that deleting one of them reaches it
 * (ADR 0336). Several when it passes on a message that quoted another under its comment: `starts` says where in the
 * forwarded text each one's words begin, and everything after belongs to that one too. No foreign key to the
 * partitioned `messages`; `message_created_at` is the partition key of the message that carries them.
 */
export const messageForwards = pgTable(
  "message_forwards",
  {
    messageId: uuid().primaryKey(),
    orgId: uuid().notNull(),
    channelId: uuid().notNull(),
    messageCreatedAt: timestamp({ withTimezone: true }).notNull(),
    sourceIds: uuid().array().notNull(),
    starts: integer().array().notNull(),
    brought: jsonb().$type<ForwardBrought>().notNull(),
    kept: jsonb().$type<ForwardKept>(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    index().using("gin", t.sourceIds),
    index().on(t.channelId),
  ],
);

/**
 * Idempotent sends: the `clientId` a person's app gave a message it posted. A resend with the same
 * (org, person, clientId), e.g. a retry after the response was lost, gets the message already written
 * instead of a second one (and second runs). Claimed in the same statement that writes the message
 * (`insertMessageWithRuns`); old rows are pruned (`pruneMessageClientIds`). No foreign key to the
 * partitioned `messages`.
 */
export const messageClientIds = pgTable(
  "message_client_ids",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text().notNull(),
    messageId: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId, t.clientId] }), index().on(t.createdAt)],
);
