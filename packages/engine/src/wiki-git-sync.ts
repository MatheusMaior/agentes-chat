import { createHash } from "node:crypto";
import { holdEvents } from "@agenteschat/adapters";
import { and, type Database, eq, isNotNull, isNull, lte, ne, or, schema, sql } from "@agenteschat/db";
import type { ConnectorDeps } from "./connectors/connections";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { githubToken, hostConnectionToken } from "./git/branches";
import { basic, type GitHostId, gitHostOf } from "./git/hosts";
import { can, requireChangePermission, requirePermission } from "./organizations";
import { deleteWikiPage, updateWikiPage, type WikiDeps } from "./wiki";
import { wikiBranch, wikiDirectory, wikiRepositoryPath } from "./wiki-git-paths";
import { checkOutgoing, clearedConflict, eligible, fileOf, reconcileWiki, recordPublished } from "./wiki-git-reconcile";
import { checkNote, type WithGitRepository, withWikiGitRepository } from "./wiki-git-repository";

export { wikiGitPathOf } from "./wiki-git-paths";

const { connectorConnections, organizations, wikiGitSyncs, wikiGitSyncFiles: files, wikiPages: pages } = schema;
type Sync = typeof wikiGitSyncs.$inferSelect;
const clock = (deps: WikiGitSyncDeps) => deps.now?.() ?? new Date();
const missing = () => new NotFoundError("Git sync is not configured", "wiki.git_sync_missing");
const conflictMissing = () => new NotFoundError("Conflict not found", "wiki.git_conflict_missing");

async function requireManager(db: Database, userId: string, orgId: string, write = true) {
  const membership = await (write ? requireChangePermission : requirePermission)(db, userId, orgId, "edit_wiki");
  if (!can(membership, "manage_connectors")) throw new ForbiddenError();
  // A reset may be waiting on its job while a run fetches or prepares a push. Check the current mark at each write.
  if (write) {
    const [org] = await db
      .select({ resetting: organizations.resetRequestedAt })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    if (org?.resetting) {
      throw new ConflictError("The workspace is being reset", "org.resetting", { name: membership.orgName });
    }
  }
}

function assertIdle(sync: Sync, now: Date) {
  if (sync.syncingUntil && sync.syncingUntil > now) {
    throw new ConflictError("A Git sync is already running", "wiki.git_sync_running");
  }
}

export interface WikiGitSyncDeps {
  db: Database;
  connectors: ConnectorDeps;
  wiki: WikiDeps;
  /** GitHub App tokens are scoped to the repository and are preferred when present. */
  github?: {
    app: () => import("./git/github-app").GitHubAppConfig | null;
    http: import("./git/github-app").GitHubHttp;
  };
  now?: () => Date;
  withRepository?: WithGitRepository;
}

async function readConfiguration(deps: WikiGitSyncDeps, orgId: string) {
  const { db } = deps;
  const [sync] = await db.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).limit(1);
  if (!sync) return null;
  const scope = and(eq(files.syncId, sync.id), eq(files.orgId, orgId), eq(files.pageId, pages.id));
  const conflicts = await db
    .select({ id: files.id, path: files.filePath, pageId: pages.id, kind: files.conflictKind, at: files.conflictAt })
    .from(files)
    .innerJoin(pages, scope)
    .where(and(eligible(orgId), isNotNull(files.conflictAt)))
    .orderBy(files.conflictAt, files.filePath);
  const pending = await db
    .select({ id: pages.id, title: pages.title, folder: pages.folder, total: sql<number>`count(*) over()::integer` })
    .from(pages)
    .leftJoin(files, scope)
    .where(
      and(
        eligible(orgId),
        isNull(files.conflictAt),
        or(isNull(files.id), eq(files.conflictKind, "restore"), ne(pages.body, files.commonBody)),
      ),
    )
    .orderBy(pages.folder, pages.title, pages.id)
    .limit(10);
  return {
    id: sync.id,
    connectionId: sync.connectionId,
    host: sync.host as GitHostId,
    repoPath: sync.repoPath,
    branch: sync.branch,
    directory: sync.directory,
    enabled: sync.enabled,
    intervalMinutes: sync.intervalMinutes,
    lastSyncedAt: sync.lastSyncedAt?.toISOString() ?? null,
    lastCommit: sync.lastCommit,
    lastError: sync.lastError,
    running: !!sync.syncingUntil && sync.syncingUntil > clock(deps),
    pendingCount: pending[0]?.total ?? 0,
    pending: pending.map(({ id, title, folder }) => ({ id, title, folder })),
    conflicts: conflicts.flatMap((row) =>
      row.at ? [{ ...row, at: row.at.toISOString(), kind: row.kind ?? "content" }] : [],
    ),
  };
}
export type WikiGitSyncView = NonNullable<Awaited<ReturnType<typeof readConfiguration>>>;

export async function getWikiGitSync(deps: WikiGitSyncDeps, userId: string, orgId: string) {
  await requireManager(deps.db, userId, orgId, false);
  return readConfiguration(deps, orgId);
}

export async function configureWikiGitSync(
  deps: WikiGitSyncDeps,
  userId: string,
  orgId: string,
  input: {
    connectionId: string;
    repoPath: string;
    branch: string;
    directory?: string;
    enabled?: boolean;
    intervalMinutes?: number;
  },
) {
  await requireManager(deps.db, userId, orgId);
  const branch = wikiBranch(input.branch);
  const directory = wikiDirectory(input.directory);
  const intervalMinutes = input.intervalMinutes ?? 5;
  if (![1, 5, 15, 30, 60].includes(intervalMinutes))
    throw new ValidationError("Choose a supported sync interval", "wiki.git_invalid_interval");
  const [connection] = await deps.db
    .select()
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.id, input.connectionId),
        eq(connectorConnections.orgId, orgId),
        isNull(connectorConnections.revokedAt),
        isNull(connectorConnections.ownerUserId),
      ),
    )
    .limit(1);
  const host = connection && gitHostOf(connection.connector);
  if (!connection || !host || connection.status !== "active") {
    throw new ValidationError("Choose an active team Git connection", "wiki.git_connection_unavailable");
  }
  const repoPath = wikiRepositoryPath(host.id, input.repoPath);
  const now = deps.now?.() ?? new Date();
  const saved = await deps.db.transaction(async (tx) => {
    const [existing] = await tx.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).for("update");
    if (existing) {
      assertIdle(existing, now);
      if (
        existing.connectionId !== connection.id ||
        existing.repoPath !== repoPath ||
        existing.branch !== branch ||
        existing.directory !== directory
      ) {
        throw new ConflictError(
          "Disconnect the current repository before choosing another",
          "wiki.git_sync_reconfigure",
        );
      }
      const [updated] = await tx
        .update(wikiGitSyncs)
        .set({ intervalMinutes, enabled: input.enabled, updatedAt: now, createdById: userId })
        .where(and(eq(wikiGitSyncs.id, existing.id), eq(wikiGitSyncs.orgId, orgId)))
        .returning();
      return updated;
    }
    const [created] = await tx
      .insert(wikiGitSyncs)
      .values({
        orgId,
        connectionId: connection.id,
        host: host.id,
        repoPath,
        branch,
        directory,
        intervalMinutes,
        enabled: input.enabled ?? true,
        createdById: userId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    return created;
  });
  if (!saved) throw new ConflictError("Git sync settings have changed", "wiki.git_sync_reconfigure");
  const current = await readConfiguration(deps, orgId);
  if (!current || current.id !== saved.id)
    throw new ConflictError("Git sync settings have changed", "wiki.git_sync_reconfigure");
  return current;
}

export async function removeWikiGitSync(deps: WikiGitSyncDeps, userId: string, orgId: string) {
  await requireManager(deps.db, userId, orgId);
  await deps.db.transaction(async (tx) => {
    const [sync] = await tx.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).for("update");
    if (!sync) return;
    assertIdle(sync, deps.now?.() ?? new Date());
    await tx.delete(wikiGitSyncs).where(and(eq(wikiGitSyncs.id, sync.id), eq(wikiGitSyncs.orgId, orgId)));
  });
}

export async function setWikiGitSyncEnabled(deps: WikiGitSyncDeps, userId: string, orgId: string, enabled: boolean) {
  await requireManager(deps.db, userId, orgId);
  await deps.db.transaction(async (tx) => {
    const [sync] = await tx.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).for("update");
    if (!sync) throw new NotFoundError("Git sync is not configured", "wiki.git_sync_missing");
    const now = deps.now?.() ?? new Date();
    assertIdle(sync, now);
    await tx
      .update(wikiGitSyncs)
      .set({ enabled, updatedAt: now, ...(enabled ? { createdById: userId } : {}) })
      .where(and(eq(wikiGitSyncs.id, sync.id), eq(wikiGitSyncs.orgId, orgId)));
  });
  return readConfiguration(deps, orgId);
}

const unavailable = () =>
  new ForbiddenError("Reconnect the workspace Git account to sync this repository", "wiki.git_auth_required");
async function teamConnection(db: Database, sync: Sync) {
  const [connection] = await db
    .select()
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.id, sync.connectionId),
        eq(connectorConnections.orgId, sync.orgId),
        isNull(connectorConnections.revokedAt),
        isNull(connectorConnections.ownerUserId),
        eq(connectorConnections.status, "active"),
        eq(connectorConnections.connector, sync.host),
      ),
    )
    .limit(1);
  if (!connection) throw unavailable();
  return connection;
}

async function destination(deps: WikiGitSyncDeps, sync: Sync) {
  const connection = await teamConnection(deps.db, sync);
  const host = gitHostOf(connection.connector);
  if (!host) throw unavailable();
  const repoPath = wikiRepositoryPath(host.id, sync.repoPath);
  const at = host.at(connection.serverUrl, deps.connectors.http ?? fetch);
  const [owner, repo] = repoPath.split("/");
  const token =
    host.id === "github" && deps.github && owner && repo
      ? await githubToken(
          { connectors: deps.connectors, app: deps.github.app() },
          deps.github.http,
          { db: deps.db, orgId: sync.orgId },
          connection,
          { owner, repo },
          { contents: "write" },
        )
      : await hostConnectionToken(deps.connectors, connection).catch(() => null);
  if (!token) throw unavailable();
  return {
    remote: host.remote(at, repoPath),
    branch: sync.branch,
    directory: sync.directory,
    authorization: basic(host.gitLogin(token)),
    resolveHost: deps.connectors.resolveHost,
  };
}

const idle = (now: Date) => or(isNull(wikiGitSyncs.syncingUntil), lte(wikiGitSyncs.syncingUntil, now));
const nextRun = sql`(case when ${wikiGitSyncs.lastError} is not null then ${wikiGitSyncs.updatedAt}
  else coalesce(${wikiGitSyncs.lastSyncedAt}, ${wikiGitSyncs.updatedAt}) end)
  + ${wikiGitSyncs.intervalMinutes} * interval '1 minute'`;
const due = (now: Date) =>
  and(eq(wikiGitSyncs.enabled, true), idle(now), sql`${nextRun} <= ${now.toISOString()}::timestamptz`);
const leaseLost = () => new ConflictError("Git sync settings have changed", "wiki.git_sync_reconfigure");

async function run(deps: WikiGitSyncDeps, userId: string, orgId: string, scheduledId?: string) {
  const { db } = deps;
  const now = clock(deps);
  const until = new Date(now.getTime() + 20 * 60_000);
  const [sync] = await db
    .update(wikiGitSyncs)
    .set({ syncingUntil: until })
    .where(
      and(
        eq(wikiGitSyncs.orgId, orgId),
        scheduledId ? and(eq(wikiGitSyncs.id, scheduledId), eq(wikiGitSyncs.createdById, userId), due(now)) : idle(now),
      ),
    )
    .returning();
  if (!sync) {
    if (scheduledId) return null;
    const [configured] = await db
      .select({ id: wikiGitSyncs.id })
      .from(wikiGitSyncs)
      .where(eq(wikiGitSyncs.orgId, orgId));
    if (!configured) throw missing();
    throw new ConflictError("A Git sync is already running", "wiki.git_sync_running");
  }
  // A stale worker can neither advance the bases nor release the next worker's lease.
  const lease = and(eq(wikiGitSyncs.id, sync.id), eq(wikiGitSyncs.orgId, orgId), eq(wikiGitSyncs.syncingUntil, until));
  const check = async (db: Database, lock = false) => {
    const query = db
      .select({ id: wikiGitSyncs.id })
      .from(wikiGitSyncs)
      .where(and(lease, eq(wikiGitSyncs.connectionId, sync.connectionId)));
    const [owned] = await (lock ? query.for("update") : query);
    if (!owned || until <= clock(deps)) throw leaseLost();
    await requireManager(db, userId, orgId);
    await teamConnection(db, sync);
  };
  try {
    await requireManager(db, userId, orgId);
    const open = deps.withRepository ?? withWikiGitRepository;
    return await open(await destination(deps, sync), async (repo) => {
      const events = holdEvents(deps.wiki.pubsub);
      const { outgoing, pulled, conflicts } = await db.transaction(async (tx) => {
        await check(tx, true);
        return reconcileWiki({ ...deps.wiki, db: tx, pubsub: events.pubsub }, sync, userId, repo, clock(deps));
      });
      await events.flush();
      const changes = new Map(outgoing.map(({ page, path }) => [path, page.body]));
      const lastCommit = await repo.publish(changes, async () => {
        await check(db);
        await checkOutgoing(db, orgId, outgoing);
      });
      await db.transaction(async (tx) => {
        await check(tx, true);
        const at = clock(deps);
        await recordPublished(tx, sync, repo, outgoing, at);
        await tx
          .update(wikiGitSyncs)
          .set({ lastSyncedAt: at, lastCommit, lastError: null, updatedAt: at, syncingUntil: null })
          .where(lease);
      });
      return { pulled, pushed: changes.size, conflicts, lastCommit };
    });
  } catch (error) {
    const code =
      error instanceof ForbiddenError ||
      error instanceof ValidationError ||
      error instanceof ConflictError ||
      error instanceof NotFoundError
        ? error.code
        : "wiki.git_sync_failed";
    await db
      .update(wikiGitSyncs)
      .set({ lastError: code, updatedAt: clock(deps), syncingUntil: null })
      .where(lease);
    throw error;
  }
}

export async function syncWikiGitRepository(deps: WikiGitSyncDeps, userId: string, orgId: string) {
  await requireManager(deps.db, userId, orgId);
  const result = await run(deps, userId, orgId);
  if (!result) throw missing();
  return result;
}

export async function runDueWikiGitSyncs(deps: WikiGitSyncDeps, limit = 20) {
  const rows = await deps.db
    .select({ id: wikiGitSyncs.id, createdById: wikiGitSyncs.createdById, orgId: wikiGitSyncs.orgId })
    .from(wikiGitSyncs)
    .innerJoin(organizations, eq(organizations.id, wikiGitSyncs.orgId))
    .where(and(isNull(organizations.resetRequestedAt), due(clock(deps))))
    .orderBy(nextRun, wikiGitSyncs.id)
    .limit(limit);
  let synced = 0;
  for (const config of rows) {
    try {
      if (await run(deps, config.createdById, config.orgId, config.id)) synced++;
    } catch {
      // The run stores a stable error code. Count failed attempts toward the batch limit too.
    }
  }
  return synced;
}

async function loadConflict(db: Database, orgId: string, fileId: string, lock = false) {
  const query = db
    .select({ file: files, body: pages.body, version: pages.version })
    .from(files)
    .innerJoin(pages, and(eq(files.pageId, pages.id), eligible(orgId)))
    .where(and(eq(files.orgId, orgId), eq(files.id, fileId), isNotNull(files.conflictAt)));
  const [row] = await (lock ? query.for("update") : query);
  if (!row?.file.conflictAt || !row.file.pageId) throw conflictMissing();
  const { file, body, version } = row;
  const revision = createHash("sha256")
    .update(JSON.stringify([file.id, file.conflictAt, file.conflictKind, file.conflictRemote, version]))
    .digest("hex");
  return {
    id: file.id,
    pageId: row.file.pageId,
    path: file.filePath,
    kind: file.conflictKind ?? "content",
    at: row.file.conflictAt.toISOString(),
    revision,
    wikiBody: body,
    gitBody: file.conflictRemote ?? "",
    baseBody: file.conflictBase,
    version,
    syncId: file.syncId,
  };
}

/** The settings response contains paths only. Only the person reviewing one file needs its full text. */
export async function getWikiGitConflict(deps: WikiGitSyncDeps, userId: string, orgId: string, fileId: string) {
  await requireManager(deps.db, userId, orgId, false);
  const { syncId: _, version: __, ...detail } = await loadConflict(deps.db, orgId, fileId);
  return detail;
}

export async function resolveWikiGitConflict(
  deps: WikiGitSyncDeps,
  userId: string,
  orgId: string,
  fileId: string,
  resolution: { choice: "wiki" | "git" | "merge"; revision: string; body?: string },
) {
  await requireManager(deps.db, userId, orgId);
  const events = holdEvents(deps.wiki.pubsub);
  await deps.db.transaction(async (tx) => {
    const [sync] = await tx.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).for("update");
    if (!sync) throw missing();
    const now = clock(deps);
    assertIdle(sync, now);
    const conflict = await loadConflict(tx, orgId, fileId, true);
    if (conflict.syncId !== sync.id) throw conflictMissing();
    if (resolution.revision !== conflict.revision) {
      throw new ConflictError("This conflict changed. Review it again.", "wiki.git_conflict_changed");
    }
    const wiki = { ...deps.wiki, db: tx, pubsub: events.pubsub };
    const actor = { type: "person" as const, userId };
    const where = fileOf(sync, conflict.path);
    if (conflict.kind === "deleted" && resolution.choice === "git") {
      await deleteWikiPage(wiki, actor, orgId, conflict.pageId);
      await tx.delete(files).where(where);
      return;
    }
    if (resolution.choice !== "wiki") {
      const body = resolution.choice === "merge" ? resolution.body : conflict.gitBody;
      if (body === undefined) throw new ValidationError("Enter the combined Markdown", "wiki.git_invalid_markdown");
      checkNote(body);
      await updateWikiPage(wiki, actor, orgId, conflict.pageId, {
        baseVersion: conflict.version,
        body,
        note: "Resolved Git conflict",
      });
    }
    await tx
      .update(files)
      .set({
        ...clearedConflict,
        commonBody: conflict.gitBody,
        blobSha: null,
        conflictKind: conflict.kind === "deleted" ? "restore" : null,
        updatedAt: now,
      })
      .where(where);
  });
  await events.flush();
  return readConfiguration(deps, orgId);
}
