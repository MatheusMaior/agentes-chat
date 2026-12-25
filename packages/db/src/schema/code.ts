import type { CodingAppId } from "@agenteschat/providers/coding";
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { channels } from "./chat";
import { connectorConnections } from "./connectors";
import { machines } from "./machines";
import { organizations } from "./tenancy";

/** One item of a code session's plan, in the mission plan's words (ADR 0215 §14). */
export interface CodeSessionPlanItem {
  title: string;
  status: "todo" | "doing" | "done";
}

/** The plan its CLI keeps (`TodoWrite`), the boxes pinned on top of the session; `at`: when it last changed. */
export interface CodeSessionPlan {
  items: CodeSessionPlanItem[];
  at: string;
}

/**
 * A phone a code session shows (ADR 0215 §18). `removed`: a person took it out, so the agent's next use doesn't add
 * it back.
 */
export interface CodeSessionDevice {
  phoneId: string;
  addedBy: { type: "person" | "agent"; id: string };
  at: string;
  removed?: { by: string; at: string };
}

/**
 * A code session (ADR 0215): one request worked on in its own git worktree on the agent's computer, with its own
 * conversation. The conversation is a channel of kind `code` (private, never listed) with one root message
 * (`meta.codeSession`); the session is that thread's replies, as a task's conversation is (ADR 0145). Its agent
 * answers there like in a DM, and its computer brain (Claude Code, Codex) works with the worktree as its folder.
 * The worktree is made by the runner's `mission.worktree` op (ADR 0044), from the repository's checkout in
 * `repo_dir`, on a branch under `agentes/<handle>/` (the only new branches the git proxy lets the agent push).
 */
export const codeSessions = pgTable(
  "code_sessions",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The session's conversation: a channel of kind `code`. */
    channelId: uuid().notNull(),
    /** The conversation's root message (`meta.codeSession`); the session is its replies. */
    rootMessageId: uuid().notNull(),
    /** Who works in it: its brain runs in the worktree. */
    agentId: uuid().notNull(),
    /** The computer the worktree is on (the agent's when the session started). */
    machineId: uuid().references(() => machines.id, { onDelete: "set null" }),
    /** `owner/name` on GitHub. */
    repo: text().notNull(),
    /** The repository's checkout on the computer, relative to the agent's folder (`repos/<owner>/<name>`). */
    repoDir: text().notNull(),
    /** Named from the request ("Linha do frete com cupom de frete"); people may rename it. */
    title: text().notNull(),
    /** `agentes/<handle>/<slug>`; null until the worktree is made. */
    branch: text(),
    /** The branch the worktree started from and its commit (the base of "everything since"). */
    baseBranch: text(),
    baseSha: text(),
    /** The worktree's folder, relative to the agent's folder (`.worktrees/c-<short id>`). */
    worktreePath: text(),
    /** `preparing | ready | failed | removed`; validated in code. Runs wait while `preparing`. */
    worktreeState: text().notNull().default("preparing"),
    /** Why it failed (the last lines), shown in the conversation. */
    worktreeError: text(),
    /** What the runner found to install the project (from its lockfile), told to the agent on its first turn. */
    setupCommand: text(),
    /** The pull request opened from the branch, when one is (GitHub only). */
    prNumber: integer(),
    prUrl: text(),
    /** The last known size of the change against the base (shown in the list): files, added and removed lines. */
    files: integer().notNull().default(0),
    added: integer().notNull().default(0),
    removed: integer().notNull().default(0),
    statAt: timestamp({ withTimezone: true }),
    /** The plan its CLI keeps, as the session pins it on top; null until it keeps one. */
    plan: jsonb().$type<CodeSessionPlan>(),
    /**
     * The phones its work shows (ADR 0215 §18), in the order they were added, with who added each and when. One a
     * person took out stays as `removed`, so the agent doesn't add it back. At most 4 are shown, and a phone gone from
     * the workspace is left out when read.
     */
    devices: jsonb().$type<CodeSessionDevice[]>().notNull().default([]),
    /**
     * The run whose turn changes the worktree's files now (ADR 0215 §15, one writer at a time); null: nobody does. No
     * foreign key: whether that run still holds it is always read from `agent_runs`.
     */
    writerRunId: uuid(),
    /**
     * The conversation (its root message) whose turn last pushed the branch (ADR 0215 §16): a failing check is told
     * there, and in the first conversation while this is null.
     */
    pushThreadId: uuid(),
    /**
     * What the worktree started from (ADR 0215 §3): the remote's default branch, as fetched just before (`remote`) or
     * as an earlier fetch left it (`remote_cached`), or the checkout's branch (`checkout`). Null before the worktree is
     * ready, for a project only on the agent's computer (no remote), and on a computer older than protocol 107.
     */
    baseFrom: text().$type<"remote" | "remote_cached" | "checkout">(),
    /**
     * The commit keeping what wasn't committed when the session closed (ADR 0215 §17), under
     * `refs/agentes/sessions/<id>/saved` on its computer. Null until closing has kept it, when there was nothing to
     * keep, and on a computer older than protocol 107, which removes the worktree with what wasn't committed in it.
     */
    savedSha: text(),
    /** How many conversations the session has (ADR 0215 §16): its first one, and each one people added. */
    conversations: smallint().notNull().default(1),
    createdBy: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /**
     * Closed by a person: out of the list. What wasn't committed is kept first (`saved_sha`, ADR 0215 §17), then the
     * worktree is removed from the computer.
     */
    archivedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    unique().on(t.orgId, t.channelId),
    index().on(t.orgId, t.createdBy),
    index().on(t.orgId, t.repo, t.branch),
    index().on(t.machineId),
  ],
);

/** A checkout as the last `git.sync` of it answered, with its tries since the last good one (`agentCheckouts`). */
export interface KnownCheckout {
  repo: string;
  dir: string;
  path?: string;
  status: "cloned" | "updated" | "missing" | "failed" | "cloning";
  head?: string;
  branch?: string;
  defaultBranch?: string;
  message?: string;
  /** Failed updates in a row. */
  failures?: number;
  /** Epoch ms before which it isn't synced again (the backoff after a failure). */
  retryAt?: number;
}

/**
 * An agent's checkouts on its computer as their last sync left them (`prepareAgentCode`): a chat turn starts from
 * these at once while the next sync runs beside it, and every process reads the same times, so a repository is
 * synced at most once every few minutes whichever one runs the turn.
 */
export const agentCheckouts = pgTable(
  "agent_checkouts",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    machineId: uuid()
      .notNull()
      .references(() => machines.id, { onDelete: "cascade" }),
    repos: jsonb().$type<KnownCheckout[]>().notNull().default([]),
    /** When the last sync of the checkouts started (claimed by one process); null before the first. */
    syncStartedAt: timestamp({ withTimezone: true }),
    /** When the last sync answered. */
    syncedAt: timestamp({ withTimezone: true }),
    /** When the computer last got a fresh proxy credential for the agent (every sync, a mission turn's too). */
    credentialAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.agentId, t.machineId] }),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
  ],
);

/** Where this agent delegates coding. A grant is always checked separately (ADR 0320). */
export const codingDestinations = pgTable(
  "coding_destinations",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    provider: text().$type<CodingAppId>().notNull(),
    /** An authorized workspace MCP connection, computer or coding app pairing. */
    targetId: uuid().notNull(),
    projectId: text(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.agentId] }),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
  ],
);

/** The remote turn as of the last successful read. Opaque IDs stay on the server. */
export interface CodingTurn {
  id: string;
  cursor?: string;
  url?: string;
  state: "working" | "waiting" | "completed" | "failed" | "stopped";
  /** Only set when the app explicitly reports a native permission prompt. */
  approvalRequired?: true;
  text?: string;
  branch?: string;
  prUrl?: string;
  /** Totals on the last known head of this PR. The working tree may contain further edits. */
  prDetails?: { branch?: string; changes?: { additions: number; deletions: number; files?: number } };
  /** A temporary GitHub error while discovering an open pull request. */
  checkRetry?: boolean;
}

/** How far the session's steps were read (ADR 0320). Only read while someone watches it. */
const codingReading = {
  /** The app's position to read after. A step still running keeps it back: it is updated in place. */
  stepsAfter: integer().notNull().default(-1),
  /** The last read, taken before it starts, so replicas share one. */
  stepsAt: timestamp({ withTimezone: true }),
  /** Whether the app had more than the last read brought. */
  stepsBehind: boolean().notNull().default(true),
};

/** One chat request linked to one session, including follow-up turns and PR monitoring. */
export const codingTasks = pgTable(
  "coding_tasks",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    channelId: uuid().notNull(),
    threadId: uuid(),
    runId: uuid().notNull(),
    requestKey: text().notNull(),
    createdBy: text().references(() => users.id, { onDelete: "set null" }),
    provider: text().$type<CodingAppId>().notNull(),
    targetId: uuid().notNull(),
    projectId: text().notNull(),
    project: text().notNull(),
    title: text().notNull(),
    state: text().$type<CodingTurn["state"] | "starting" | "disconnected">().notNull().default("starting"),
    session: jsonb().$type<CodingTurn>(),
    prState: text().$type<"open" | "merged" | "closed">(),
    ci: text().$type<"pending" | "passed" | "failed">(),
    ...codingReading,
    /** Each successful change supersedes the previous poll. A lease serializes people and workers across replicas. */
    revision: integer().notNull().default(0),
    leaseUntil: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.orgId, t.runId, t.requestKey),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    index().on(t.orgId, t.channelId, t.threadId, t.agentId),
  ],
);

/** What a mentioned session takes from here, and whether its app says what it does step by step. */
export type CodingLinkCan = "send" | "stop" | "steps";

/** A session its own person mentioned in a conversation (ADR 0320): nobody here started it. */
export const codingLinks = pgTable(
  "coding_links",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid().notNull(),
    /** The workspace connection whose sign-in belongs to `sharedBy`. */
    connectionId: uuid()
      .notNull()
      .references(() => connectorConnections.id, { onDelete: "cascade" }),
    sharedBy: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** `mcp`: a server that declares its sessions, of no app we adapt. */
    provider: text().$type<CodingAppId | "mcp">().notNull(),
    /** The app as people saw it when the session was named, and what the session can take from here. */
    app: jsonb().$type<{ name: string; icon: string | null; can: CodingLinkCan[] }>().notNull(),
    /** The session's id in its app. */
    remoteId: text().notNull(),
    project: text().notNull(),
    title: text().notNull(),
    state: text().$type<CodingTurn["state"] | "disconnected">().notNull(),
    session: jsonb().$type<CodingTurn>().notNull(),
    prState: text().$type<"open" | "merged" | "closed">(),
    ci: text().$type<"pending" | "passed" | "failed">(),
    ...codingReading,
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.orgId, t.channelId, t.connectionId, t.remoteId),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
  ],
);

/** What a step did. `me`: words written in the app by the person a link belongs to. */
export type CodingStepKind = "read" | "search" | "run" | "edit" | "web" | "tool" | "agent" | "ship" | "say" | "me";

export type CodingStepChange = "create" | "edit" | "delete" | "move";

/** One step of a session, as its app reported it: what it did and to what. Never a command's output nor any code. */
export const codingSteps = pgTable(
  "coding_steps",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid().references(() => codingTasks.id, { onDelete: "cascade" }),
    linkId: uuid().references(() => codingLinks.id, { onDelete: "cascade" }),
    position: integer().notNull(),
    /** The app's id of the item, to read an edit's code when a person opens the file. */
    itemId: text().notNull(),
    kind: text().$type<CodingStepKind>().notNull(),
    status: text().$type<"running" | "done" | "failed">().notNull(),
    /** What it acted on: a path, a command, a search or a tool's name. */
    label: text().notNull(),
    /** Edits: what happened to the file. */
    change: text().$type<CodingStepChange>(),
    additions: integer().notNull().default(0),
    deletions: integer().notNull().default(0),
    /** `say` and `me`: the words. */
    body: text(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [unique().on(t.taskId, t.position), unique().on(t.linkId, t.position)],
);
