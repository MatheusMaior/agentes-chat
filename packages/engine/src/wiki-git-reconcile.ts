import { and, type Database, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { ConflictError, ForbiddenError, ValidationError } from "./errors";
import { cleanFolder, createWikiPage, updateWikiPage, WIKI_LIMITS, type WikiDeps } from "./wiki";
import { mergeWikiText } from "./wiki-git-merge";
import { safeWikiPath, wikiGitPathOf } from "./wiki-git-paths";
import { checkNote, type GitNote, type GitSnapshot, MAX_NOTES, MAX_TOTAL_BYTES } from "./wiki-git-repository";
import { wikiSlug } from "./wiki-links";

const { wikiPages: pages, wikiGitSyncFiles: files } = schema;
type Mapping = typeof files.$inferSelect;
type Sync = typeof schema.wikiGitSyncs.$inferSelect;
type Page = Pick<typeof pages.$inferSelect, "id" | "title" | "folder" | "body" | "version">;
type Outgoing = { path: string; page: Page };

export const eligible = (orgId: string) =>
  and(
    eq(pages.orgId, orgId),
    isNull(pages.deletedAt),
    eq(pages.locked, false),
    eq(pages.restricted, false),
    eq(pages.agentsLimited, false),
    eq(pages.editorsLimited, false),
    eq(pages.agentEditorsLimited, false),
  );

export const clearedConflict = { conflictAt: null, conflictRemote: null, conflictBase: null, conflictKind: null };
export const fileOf = (sync: Sync, path: string) =>
  and(eq(files.orgId, sync.orgId), eq(files.syncId, sync.id), eq(files.filePath, path));

const tooLarge = () => new ValidationError("The wiki or repository is too large to sync", "wiki.git_too_large");

function pageName(path: string) {
  const parts = path.split("/");
  const leaf = parts.pop() ?? path;
  const raw = leaf
    .replace(/\.(md|markdown)$/i, "")
    .replace(/[-_[\]|#]+/g, " ")
    .trim();
  // Wiki slugs need at least one Latin letter or digit. Retain the exact Git path in the mapping.
  const title = wikiSlug(raw) ? raw : `Note ${raw}`.trim();
  const folder = cleanFolder(parts.join("/"));
  return { title: title.slice(0, WIKI_LIMITS.title), folder };
}

async function eligiblePages(db: Database, orgId: string) {
  const [size] = await db
    .select({
      notes: sql<number>`count(*)::integer`,
      bytes: sql<number>`coalesce(sum(octet_length(${pages.body})), 0)`,
    })
    .from(pages)
    .where(eligible(orgId));
  if (!size || size.notes > MAX_NOTES || Number(size.bytes) > MAX_TOTAL_BYTES) throw tooLarge();
  const rows = await db
    .select({
      id: pages.id,
      title: pages.title,
      folder: pages.folder,
      body: pages.body,
      version: pages.version,
    })
    .from(pages)
    .where(eligible(orgId))
    .orderBy(pages.createdAt, pages.id)
    .limit(MAX_NOTES + 1);
  if (rows.length > MAX_NOTES) throw tooLarge();
  return rows;
}

function mapping(sync: Sync, pageId: string, path: string, body: string, sha: string | null, now: Date) {
  return { orgId: sync.orgId, syncId: sync.id, pageId, filePath: path, commonBody: body, blobSha: sha, updatedAt: now };
}

/** Pull and record the observed remote bases together. A rejected push can then be retried without reapplying a merge. */
export async function reconcileWiki(wiki: WikiDeps, sync: Sync, userId: string, repo: GitSnapshot, now: Date) {
  const { db } = wiki;
  const { orgId } = sync;
  const actor = { type: "person" as const, userId };
  const active = await eligiblePages(db, orgId);
  const byPage = new Map(active.map((page) => [page.id, page]));
  const scope = and(eq(files.orgId, orgId), eq(files.syncId, sync.id));
  // Keep the paths of trashed and limited pages reserved. Never read their saved content or republish them.
  const reserved = await db.select({ path: files.filePath, pageId: files.pageId }).from(files).where(scope);
  const used = new Set(reserved.map((row) => row.path));
  const bound = new Set(reserved.map((row) => row.pageId));
  const tracked = await db
    .select({ file: files })
    .from(files)
    .innerJoin(pages, and(eq(pages.id, files.pageId), eligible(orgId)))
    .where(scope);
  const outgoing: Outgoing[] = [];
  let conflicts = 0;
  let pulled = 0;
  let bytes = 0;
  for (const page of active) bytes += checkNote(page.body);
  let count = active.length;

  async function conflict(page: Page, path: string, file: GitNote | undefined, prior?: Mapping) {
    conflicts++;
    const kind = file ? "content" : "deleted";
    if (prior?.conflictAt && prior.conflictKind === kind && prior.conflictRemote === (file?.body ?? null)) return;
    const state = {
      conflictKind: kind,
      conflictRemote: file?.body ?? null,
      conflictAt: now,
      updatedAt: now,
      conflictBase: prior?.conflictAt ? prior.conflictBase : (prior?.commonBody ?? null),
    };
    if (prior) await db.update(files).set(state).where(fileOf(sync, path));
    else await db.insert(files).values({ ...mapping(sync, page.id, path, "", null, now), ...state });
  }

  for (const { file: prior } of tracked) {
    const page = prior.pageId && byPage.get(prior.pageId);
    if (!page) continue;
    const path = prior.filePath;
    const remote = repo.files.get(path);
    if (!remote) {
      // The only way to recreate a missing file is to explicitly keep the wiki version in review.
      if (prior.conflictKind === "restore") outgoing.push({ path, page });
      else await conflict(page, path, undefined, prior);
      continue;
    }
    const merged =
      prior.conflictAt || prior.conflictKind === "restore"
        ? remote.body === page.body
          ? page.body
          : null
        : mergeWikiText(prior.commonBody, page.body, remote.body);
    if (merged === null) {
      await conflict(page, path, remote, prior);
      continue;
    }
    if (merged !== page.body) {
      bytes += checkNote(merged) - Buffer.byteLength(page.body);
      const [current] = await db
        .select({ id: pages.id })
        .from(pages)
        .where(and(eq(pages.id, page.id), eligible(orgId), eq(pages.version, page.version)))
        .for("update");
      if (!current) throw pageChanged();
      const updated = await updateWikiPage(wiki, actor, orgId, page.id, {
        baseVersion: page.version,
        body: merged,
        note: "Synced from Git",
      });
      page.body = merged;
      page.version = updated.version;
      pulled++;
    }
    if (prior.conflictKind || prior.blobSha !== remote.sha || prior.commonBody !== remote.body) {
      await db
        .update(files)
        .set({ ...clearedConflict, commonBody: remote.body, blobSha: remote.sha, updatedAt: now })
        .where(fileOf(sync, path));
    }
    if (merged !== remote.body) outgoing.push({ path, page });
  }

  // Match an existing page only once, including when one side uses spaces, case or the .markdown extension.
  const candidates = new Map<string, Page[]>();
  for (const page of active) {
    if (bound.has(page.id)) continue;
    const path = wikiGitPathOf(page);
    const group = candidates.get(path) ?? [];
    group.push(page);
    candidates.set(path, group);
  }
  for (const [path, remote] of repo.files) {
    if (used.has(path)) continue;
    used.add(path);
    const name = pageName(path);
    const group = candidates.get(wikiGitPathOf(name));
    const match = group?.find((page) => page.body === remote.body) ?? group?.[0];
    if (match && group) {
      group.splice(group.indexOf(match), 1);
      if (match.body !== remote.body) {
        // Neither side is a known ancestor on first contact, even if one side is empty.
        await conflict(match, path, remote);
      } else {
        await db.insert(files).values(mapping(sync, match.id, path, remote.body, remote.sha, now));
      }
      continue;
    }
    try {
      const created = await createWikiPage(
        wiki,
        actor,
        orgId,
        { ...name, body: remote.body, note: "Imported from Git" },
        { allowDuplicate: true, requireOpen: true },
      );
      await db.insert(files).values(mapping(sync, created.id, path, remote.body, remote.sha, now));
      pulled++;
      bytes += Buffer.byteLength(remote.body);
      count++;
    } catch (error) {
      if (!(error instanceof ForbiddenError && error.code === "wiki.git_folder_limited")) throw error;
    }
  }

  for (const [candidate, group] of candidates) {
    let suffix = 2;
    for (const page of group) {
      let path = candidate;
      while (used.has(path)) path = `${candidate.slice(0, -3)}-${suffix++}.md`;
      if (!safeWikiPath(path)) throw new ValidationError("Invalid wiki file path", "wiki.git_invalid_path");
      outgoing.push({ path, page });
      used.add(path);
    }
  }
  if (count > MAX_NOTES || bytes > MAX_TOTAL_BYTES) throw tooLarge();
  return { outgoing, pulled, conflicts };
}

const pageChanged = () => new ConflictError("A wiki page changed during sync", "wiki.git_page_changed");

export async function checkOutgoing(db: Database, orgId: string, outgoing: Outgoing[]) {
  if (!outgoing.length) return;
  const rows = await db
    .select({ id: pages.id, version: pages.version })
    .from(pages)
    .where(
      and(
        eligible(orgId),
        inArray(
          pages.id,
          outgoing.map(({ page }) => page.id),
        ),
      ),
    );
  const versions = new Map(rows.map((row) => [row.id, row.version]));
  if (outgoing.some(({ page }) => versions.get(page.id) !== page.version)) throw pageChanged();
}

export async function recordPublished(db: Database, sync: Sync, repo: GitSnapshot, outgoing: Outgoing[], now: Date) {
  if (!outgoing.length) return;
  const records = outgoing.map(({ page, path }) =>
    mapping(sync, page.id, path, page.body, repo.files.get(path)?.sha ?? null, now),
  );
  await db
    .insert(files)
    .values(records)
    .onConflictDoUpdate({
      target: [files.syncId, files.filePath],
      set: {
        ...clearedConflict,
        commonBody: sql`excluded.common_body`,
        blobSha: sql`excluded.blob_sha`,
        updatedAt: now,
      },
      setWhere: eq(files.orgId, sync.orgId),
    });
}
