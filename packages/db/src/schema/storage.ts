import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { channels } from "./chat";
import { organizations } from "./tenancy";

/**
 * Platform blob storage in Postgres: the fallback when the deployment has
 * neither a bucket (S3_*) nor a folder on disk (FILES_DIR). Keys start with
 * `orgs/{org_id}/` or `org-logos/{org_id}/` (the row carries that org and is
 * deleted with it) or `avatars/{user_id}/` (a person's photo, shown in every
 * org they are in, so org_id is null). Content is base64; an object written
 * in parts (ADR 0328) has none here, only how many `blob_parts` hold it.
 */
export const blobs = pgTable(
  "blobs",
  {
    key: text().primaryKey(),
    orgId: uuid().references(() => organizations.id, { onDelete: "cascade" }),
    contentType: text().notNull(),
    /** Of `content`: 0 for an object written in parts, whose rows say their own. */
    size: integer().notNull(),
    content: text().notNull(),
    /** Written in parts: how many rows of `blob_parts` are its bytes, in order. */
    parts: integer(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId)],
);

/**
 * The parts of an object in Postgres storage, base64 like `blobs`: there while its upload is under way, before the
 * `blobs` row that makes them a file. Number 0, empty, holds the upload open and says its content type.
 */
export const blobParts = pgTable(
  "blob_parts",
  {
    key: text().notNull(),
    number: integer().notNull(),
    orgId: uuid().references(() => organizations.id, { onDelete: "cascade" }),
    size: integer().notNull(),
    content: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.key, t.number] }), index().on(t.orgId)],
);

/**
 * `s3` = the org's own S3-compatible bucket. `google_drive` and `onedrive` stay in the type unused: no native storage
 * there is planned, those services connect through Conectores (ADR 0107).
 */
export const storageKindEnum = pgEnum("storage_kind", ["s3", "google_drive", "onedrive"]);
/**
 * `tested`: passed the probe, waiting to be switched on; `failed`: the probe
 * failed; `active`: where new files go (one per org; none = platform storage);
 * `inactive`: replaced, still read for the files written to it.
 */
export const storageStatusEnum = pgEnum("storage_status", ["tested", "failed", "active", "inactive"]);

/**
 * An organization's own storage. Rows are never edited after the probe: new
 * settings are a new row, so every stored object keeps pointing at the
 * settings it was written with. The secret is envelope-encrypted like
 * provider keys and bound to (org_id, id); only hints come back.
 */
export const storageConfigs = pgTable(
  "storage_configs",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: storageKindEnum().notNull(),
    /** `s3`: `{ endpoint, region, bucket, prefix, pathStyle, accessKeyId }` (no secret). */
    options: jsonb().$type<Record<string, unknown>>().notNull(),
    secretCiphertext: text(),
    wrappedDataKey: text(),
    kekId: text(),
    accessKeyHint: text().notNull().default(""),
    secretHint: text().notNull().default(""),
    /** SHA-256 of the settings and keys, to match a save with the test that passed. */
    fingerprint: text().notNull(),
    status: storageStatusEnum().notNull(),
    lastError: text(),
    verifiedAt: timestamp({ withTimezone: true }),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.orgId, t.status),
    uniqueIndex("storage_configs_one_active").on(t.orgId).where(sql`${t.status} = 'active'`),
  ],
);

export const storageMigrationStatusEnum = pgEnum("storage_migration_status", ["running", "failed", "done"]);

/**
 * Copying an org's existing objects to its current storage (admin-started
 * job `storage.migrate`). Resumable: objects already at the target are
 * skipped, and `cursor` remembers how far it got.
 */
export const storageMigrations = pgTable(
  "storage_migrations",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Target; null = platform storage. */
    toStorageConfigId: uuid(),
    status: storageMigrationStatusEnum().notNull().default("running"),
    copied: integer().notNull().default(0),
    total: integer().notNull().default(0),
    /** Last artifact version id copied (ids are time-ordered). */
    cursor: uuid(),
    error: text(),
    startedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.orgId, t.createdAt)],
);

/**
 * Who changed what (storage settings, artifacts…) and every tool call an
 * agent made that matters (`tool.call`, from the Tool Gateway). Append-only;
 * read by admins (`listAudit`). No foreign key to agents, runs or people: the
 * record outlives them.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** `person`, `agent` or `system`. */
    actorType: text().notNull(),
    actorId: text(),
    /** e.g. `storage.activated`, `artifact.version_created`, `tool.call`. */
    action: text().notNull(),
    targetType: text().notNull(),
    targetId: text(),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** An agent's: the run it happened in. */
    runId: uuid(),
    /** An agent's: the conversation it belongs to (a routine's: where it delivers). */
    channelId: uuid(),
    /** An agent's: the person behind the run (ADR 0053); null for a routine or nobody. */
    onBehalfOfUserId: text(),
    /** A tool call's: `done`, `failed`, `refused` or `pending` (waiting for a person). Null for the rest. */
    outcome: text().$type<AuditOutcome>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  // The reader pages newest first by id (UUIDv7, so in time order): one index for the whole log, one per actor.
  (t) => [
    index().on(t.orgId, t.createdAt),
    index().on(t.orgId, t.id),
    index().on(t.orgId, t.actorType, t.actorId, t.id),
    // A run's rows of one action (`othersPersonalTools`, whenever a run's steps are opened): the org's indexes read
    // every row of the workspace for it. Built concurrently: every tool call is a row here.
    index("audit_log_run_action_idx").on(t.runId, t.action).where(sql`${t.runId} is not null`).concurrently(),
  ],
);

export type AuditOutcome = "done" | "failed" | "refused" | "pending";

export const artifactKindEnum = pgEnum("artifact_kind", [
  "document",
  "table",
  "diff",
  "html",
  "diagram",
  "file",
  "block",
  "poll",
  "choices",
  // Live files, edited together through `live_docs` (ADR 0196).
  "spreadsheet",
  "slides",
  "canvas",
]);

/**
 * The Drive's folders: the shared Drive's own structure, so everyone in the workspace sees every folder. A file in one
 * keeps its own visibility (where it lives and its sharing): a folder never shows a file to anyone more. Deleting a
 * folder deletes the folders inside it; its files fall back to the Drive's top level (`set null`).
 */
export const driveFolders = pgTable(
  "drive_folders",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Null: at the Drive's top level. */
    parentId: uuid(),
    name: text().notNull(),
    createdByType: text().notNull(),
    createdById: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.orgId, t.parentId),
    foreignKey({ columns: [t.parentId], foreignColumns: [t.id] }).onDelete("cascade"),
  ],
);

/**
 * Files people and agents make (Drive): documents, tables, diffs, HTML
 * pages, diagrams, and binary files as is (`file`, ADR 0025). Visibility comes from the channel of origin (null =
 * the whole organization), widened by `share` (ADR 0157). Content lives in the blob store, one object per
 * version (`artifact_versions`).
 */
export const artifacts = pgTable(
  "artifacts",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: artifactKindEnum().notNull(),
    title: text().notNull(),
    channelId: uuid(),
    threadId: uuid(),
    /** The Drive folder it is in; null = the Drive's top level. */
    folderId: uuid().references(() => driveFolders.id, { onDelete: "set null" }),
    /** `html` is always untrusted: the app renders it only in a sandboxed iframe on another origin. */
    untrusted: boolean().notNull().default(false),
    /** Listed in the Drive and found by search. False for what lives in a conversation (ADR 0113): blocks and polls. */
    inDrive: boolean().notNull().default(true),
    /** Text for search (first part of the latest version). */
    excerpt: text().notNull().default(""),
    /**
     * Who sees it past its conversation (ADR 0157): `conversation` adds nobody, `people` adds `shareUserIds`, whoever
     * holds one of `shareRoleIds` and administrators, `everyone` the whole workspace.
     */
    share: text().$type<"conversation" | "people" | "everyone">().notNull().default("conversation"),
    shareUserIds: text().array().notNull().default(sql`'{}'::text[]`),
    shareRoleIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /**
     * Who edits it among the people who see it (ADR 0202): when `editorsLimited`, only `editorUserIds`, whoever holds
     * one of `editorRoleIds`, its maker, administrators and (`conversationEdits`) who reads it in its conversation; the
     * others only read it. Not limited: whoever sees it edits.
     */
    editorsLimited: boolean().notNull().default(false),
    editorUserIds: text().array().notNull().default(sql`'{}'::text[]`),
    editorRoleIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** With limited editors, whether who reads it in its conversation still edits it (a file in a conversation). */
    conversationEdits: boolean().notNull().default(true),
    /**
     * Agents' access (ADR 0202): `agentBase` is every agent's level (a file of the Drive) or every agent's in its
     * conversation; null keeps the rule from before, by where the file lives. `agentEditIds` edit and `agentViewIds`
     * read it whatever the base; the agent that made it always edits.
     */
    agentBase: text().$type<"none" | "view" | "edit">(),
    agentViewIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    agentEditIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    currentVersion: integer().notNull().default(1),
    /**
     * A live file's conversation (ADR 0199): a channel of kind `file` and the thread root in it, made on first use. No
     * foreign key to the root (`messages` is partitioned).
     */
    conversationChannelId: uuid().references((): AnyPgColumn => channels.id, { onDelete: "set null" }),
    conversationRootId: uuid(),
    createdByType: text().notNull(),
    createdById: text().notNull(),
    updatedByType: text().notNull(),
    updatedById: text().notNull(),
    deletedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.orgId, t.updatedAt),
    index().on(t.channelId),
    index().on(t.folderId),
    uniqueIndex().on(t.conversationChannelId),
    // Recent files per conversation (`useRecentFiles` in channel and DM sidebars).
    index("artifacts_org_channel_recent_idx")
      .on(t.orgId, t.channelId, t.updatedAt)
      .where(sql`${t.deletedAt} is null and ${t.inDrive} = true`),
  ],
);

/** One saved version of an artifact: where its bytes are, who made it and why. */
export const artifactVersions = pgTable(
  "artifact_versions",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid().notNull(),
    artifactId: uuid()
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    version: integer().notNull(),
    /** The storage it was written to (null = platform). Never changes except by a migration. */
    storageConfigId: uuid(),
    blobKey: text().notNull(),
    contentType: text().notNull(),
    size: bigint({ mode: "number" }).notNull(),
    /** Empty for a file uploaded in parts until `file.hash` read it (ADR 0328). */
    sha256: text().notNull(),
    /** `file` versions: the original file name (`report.pdf`). */
    fileName: text(),
    /** A picture's own size, from its header when it was stored: drawn in its proportions before it loads. */
    width: integer(),
    height: integer(),
    /** An audio file's wave and length, measured once by the first app that played it: every app draws the same one. */
    wave: jsonb().$type<{ peaks: number[]; durationMs: number }>(),
    note: text(),
    authorType: text().notNull(),
    authorId: text().notNull(),
    runId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique().on(t.artifactId, t.version), index().on(t.orgId, t.storageConfigId)],
);

/**
 * A one-time upload of a file from an agent's computer to the Drive
 * (`upload_file`, ADR 0025): pending until the machine pushes the bytes
 * (`PUT /api/machines/uploads/{id}`), then `done` with the artifact and
 * version it became. Expires after 10 minutes.
 */
export const artifactUploads = pgTable(
  "artifact_uploads",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    runId: uuid(),
    /** The run's channel and thread: completion acts as the agent there. */
    channelId: uuid().notNull(),
    threadId: uuid(),
    /** `machine:<machine id>`. */
    computer: text().notNull(),
    /** Only this machine may complete it. */
    machineId: uuid(),
    /** Workspace-relative path on the computer. */
    path: text().notNull(),
    title: text(),
    note: text(),
    /** Set: the upload is a new version of this `file` artifact. */
    targetArtifactId: uuid(),
    /** `pending`, `storing` (bytes arrived, being saved), `done` or `failed`. */
    status: text().notNull().default("pending"),
    maxBytes: bigint({ mode: "number" }).notNull(),
    artifactId: uuid(),
    version: integer(),
    error: text(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.orgId, t.createdAt),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
  ],
);

/** What a file uploaded in parts becomes once it is whole. */
export interface FileUploadTarget {
  title?: string | null;
  channelId?: string | null;
  threadId?: string | null;
  folderId?: string | null;
  note?: string | null;
  /** A new version of this file instead of a new file. */
  artifactId?: string | null;
}

/**
 * A file on its way in parts (ADR 0328), from a person's app (`user_id`) or an agent's computer (`artifact_upload_id`):
 * its size is taken from the workspace's storage from the start. The parts themselves are the store's to list. A done
 * row stays until it expires, so an app that lost the answer asks again and gets the same file.
 */
export const fileUploads = pgTable(
  "file_uploads",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text().references(() => users.id, { onDelete: "set null" }),
    artifactUploadId: uuid().references(() => artifactUploads.id, { onDelete: "set null" }),
    /** The file it becomes, or gets a new version of: named before its bytes, whose key holds it. */
    artifactId: uuid().notNull(),
    name: text().notNull(),
    contentType: text(),
    size: bigint({ mode: "number" }).notNull(),
    partSize: integer().notNull(),
    target: jsonb().$type<FileUploadTarget>().notNull(),
    /** Where the bytes go (null: this server's storage), under which key, and the store's own id for the upload. */
    storageConfigId: uuid(),
    blobKey: text().notNull(),
    storeUploadId: text().notNull(),
    /** `open`: parts still coming; `stored`: the store has it whole; `done`: it is a file. */
    status: text().$type<"open" | "stored" | "done">().notNull().default("open"),
    /** Being finished since then, by one request at a time; null, or old: nobody is. */
    finishingAt: timestamp({ withTimezone: true }),
    /** The version it made, once done. */
    version: integer(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.status), index().on(t.expiresAt), index().on(t.artifactUploadId)],
);

/**
 * A poll's state (ADR 0113); its question and options are the artifact's content. Open until `closesAt`, or until
 * everyone in the conversation has voted; the agent that started it (`runId`) then hears the result.
 */
export const polls = pgTable(
  "polls",
  {
    artifactId: uuid()
      .primaryKey()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    runId: uuid().notNull(),
    closesAt: timestamp({ withTimezone: true }).notNull(),
    closedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId)],
);

/** One person's choice in a poll: a row per option they marked. */
export const pollVotes = pgTable(
  "poll_votes",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    artifactId: uuid()
      .notNull()
      .references(() => polls.artifactId, { onDelete: "cascade" }),
    userId: text().notNull(),
    option: integer().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("poll_votes_choice").on(t.artifactId, t.userId, t.option), index().on(t.orgId)],
);

/**
 * A choice card's answer (ADR 0124); its questions and options are the artifact's content. One answer per card, the
 * first one in: `picks` holds the option chosen for each question, in order. The person's reply message carries it
 * to the agent.
 */
export const choiceAnswers = pgTable(
  "choice_answers",
  {
    artifactId: uuid()
      .primaryKey()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text().notNull(),
    picks: integer().array().notNull(),
    messageId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId)],
);

/**
 * What the people in a conversation set in a live block (ADR 0113): one state for everyone, per version of the block,
 * so all who look at it see the same and the agent reads it. `changes` says who last set each value and when, and
 * whether the server drew it (`drawn`: among how many options).
 */
export const blockStates = pgTable(
  "block_states",
  {
    artifactId: uuid()
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    version: integer().notNull(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    state: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    changes: jsonb().$type<Record<string, { by: string; at: string; drawn?: number }>>().notNull().default({}),
    /** Goes up on every change: an app keeps the newest it heard (a reply and a socket event can cross). */
    rev: integer().notNull().default(0),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.artifactId, t.version] }), index().on(t.orgId)],
);

/** One revocable address per file. Legacy root and folder rows are invalid, including during a rolling deploy. */
export const drivePublicLinks = pgTable(
  "drive_public_links",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    artifactId: uuid().references(() => artifacts.id, { onDelete: "cascade" }),
    folderId: uuid().references(() => driveFolders.id, { onDelete: "cascade" }),
    createdBy: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text().notNull().unique(),
    /** NULL only when the publisher explicitly chose access until revoked. */
    expiresAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Set, the operator ended it. The row outlives its expiry and a trashed file: it is what refuses the file a new link. */
    endedAt: timestamp({ withTimezone: true }),
    /** Shown to whoever may share the file. */
    endedReason: text(),
  },
  (t) => [
    uniqueIndex().on(t.orgId, t.artifactId),
    uniqueIndex().on(t.orgId, t.folderId),
    uniqueIndex("drive_public_links_root").on(t.orgId).where(sql`${t.artifactId} is null and ${t.folderId} is null`),
    index().on(t.expiresAt),
  ],
);

/** The saved file version behind a public link. Its opaque item id is independent of the workspace ids. */
export const drivePublicItems = pgTable(
  "drive_public_items",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    linkId: uuid()
      .notNull()
      .references(() => drivePublicLinks.id, { onDelete: "cascade" }),
    artifactId: uuid()
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    version: integer().notNull(),
    title: text().notNull(),
    path: text().array().notNull(),
  },
  (t) => [uniqueIndex().on(t.linkId, t.artifactId), index().on(t.orgId, t.artifactId)],
);
