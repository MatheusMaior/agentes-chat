import { extname } from "node:path";
import { and, asc, eq, inArray, isNull, or, schema, sql } from "@agenteschat/db";
import {
  type ArtifactDeps,
  type ArtifactFileFormat,
  artifactFile,
  artifactScope,
  storedArtifactFile,
} from "./artifacts";
import { type FolderView, listFolders } from "./drive-folders";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { artifactCol } from "./task-access";
import { type ZipStreamEntry, zipPaths } from "./zip";

const { artifacts, artifactVersions, channels, liveAssets } = schema;

/**
 * `folderPath`, in UTF-8 bytes: with a file's name (255) and where it is extracted, a path stays under the 1,024 macOS
 * takes. Past those its `ditto` extracts nothing at all.
 */
export const DRIVE_ZIP_LIMITS = { files: 5000, bytes: 2 * 1024 ** 3, folderPath: 640 };

/** What is stored as our own JSON goes in as what other apps open; the rest as it downloads alone. */
const FORMATS: Partial<Record<string, ArtifactFileFormat>> = { table: "csv", diff: "patch" };

/** Types whose bytes are compressed already. */
const PACKED = /^(image\/(?!svg|bmp)|video\/|audio\/(?!wav|x-wav)|application\/(zip|gzip|pdf|x-7z|vnd\.(rar|openxml)))/;

type Place = ReturnType<typeof zipPaths>;

function childrenOf(all: FolderView[]) {
  const children = new Map<string | null, FolderView[]>();
  for (const f of all) {
    const beside = children.get(f.parentId);
    if (beside) beside.push(f);
    else children.set(f.parentId, [f]);
  }
  return children;
}

/**
 * The path of each of `roots` and of the folders inside them. One past the longest `folderPath` takes what `tooDeep`
 * answers, before the folders inside it are placed: each holds the whole path again, so a deep chain fills the memory.
 */
function folderPaths(
  children: Map<string | null, FolderView[]>,
  roots: FolderView[],
  place: Place,
  top: string,
  tooDeep: (parent: string) => string,
) {
  const paths = new Map<string, string>();
  const add = (f: FolderView, parent: string) => {
    const own = place(parent && `${parent}/`, f.name);
    const path = Buffer.byteLength(own) > DRIVE_ZIP_LIMITS.folderPath ? tooDeep(parent) : own;
    paths.set(f.id, path);
    for (const child of children.get(f.id) ?? []) add(child, path);
  };
  for (const f of roots) add(f, top);
  return paths;
}

type ZippedRow = Pick<typeof artifacts.$inferSelect, "id" | "kind" | "title" | "updatedAt">;

/** A file as it downloads alone, checked again as it is read; null when it is gone or no longer theirs. */
async function zippedFile(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  a: ZippedRow,
  place: Place,
  folder: string | undefined,
): Promise<ZipStreamEntry | null> {
  const open = async () => {
    try {
      if (a.kind !== "file") {
        const made = await artifactFile(deps, userId, orgId, a.id, { format: FORMATS[a.kind] });
        return { ...made, data: made.body, size: made.body.length };
      }
      const file = await storedArtifactFile(deps, userId, orgId, a.id);
      if (!file) return null;
      const data = file.store.stream ? await file.store.stream(file.key) : (await file.store.get(file.key))?.body;
      return data ? { ...file, data } : null;
    } catch (error) {
      // Bytes that no longer parse read as a missing file everywhere in the Drive.
      if (error instanceof NotFoundError || error instanceof SyntaxError) return null;
      throw error;
    }
  };
  const file = await open();
  if (!file) return null;
  // The title is the name the Drive shows; a renamed upload may have lost its extension there.
  const extension = extname(file.filename);
  const named = extension !== "" && a.title.toLowerCase().endsWith(extension.toLowerCase());
  return {
    path: place(
      folder ? `${folder}/` : "",
      named ? a.title.slice(0, -extension.length) : a.title,
      named ? a.title.slice(-extension.length) : extension,
    ),
    data: file.data,
    size: file.size,
    packed: PACKED.test(file.contentType),
    modified: a.updatedAt,
  };
}

/**
 * Drive folders and files as one zip (ADR 0019): the folders with everything inside them, their names kept, and the
 * files picked beside them. Only what the person sees in the Drive: the rest is left out without a word, as its lists
 * do. Past `DRIVE_ZIP_LIMITS` it is refused before anything is read. `bytes` is what is stored, a live file's pictures
 * included, before compression.
 */
export async function driveZip(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  picked: { files: readonly string[]; folders: readonly string[] },
) {
  const { db } = deps;
  const actor = { type: "person" as const, userId };
  const all = await listFolders(db, actor, orgId);
  const children = childrenOf(all);

  // A folder picked beside one that holds it is already in there.
  const inside = new Set<string>();
  const enter = (id: string) => {
    for (const f of children.get(id) ?? []) {
      if (inside.has(f.id)) continue;
      inside.add(f.id);
      enter(f.id);
    }
  };
  picked.folders.forEach(enter);

  const tooBig = () => new ValidationError("Too much for one download", "drive.zip_too_big");
  const place = zipPaths();
  const roots = all.filter((f) => picked.folders.includes(f.id) && !inside.has(f.id));
  const paths = folderPaths(children, roots, place, "", () => {
    throw tooBig();
  });

  const wanted = [
    ...(picked.files.length > 0 ? [inArray(artifacts.id, [...picked.files])] : []),
    ...(paths.size > 0 ? [inArray(artifacts.folderId, [...paths.keys()])] : []),
  ];
  const { where } = await artifactScope(db, actor, orgId, {});
  const rows =
    wanted.length === 0
      ? []
      : await db
          .select({
            id: artifacts.id,
            kind: artifacts.kind,
            title: artifacts.title,
            folderId: artifacts.folderId,
            updatedAt: artifacts.updatedAt,
            size: sql<number>`${artifactVersions.size} + (select coalesce(sum(${liveAssets.size}), 0) from ${liveAssets} where ${liveAssets.artifactId} = ${artifacts.id})`.mapWith(
              Number,
            ),
          })
          .from(artifacts)
          .innerJoin(
            artifactVersions,
            and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)),
          )
          .where(and(where, or(...wanted)))
          .orderBy(asc(sql`lower(${artifacts.title})`), asc(artifacts.id))
          .limit(DRIVE_ZIP_LIMITS.files + 1);
  if (rows.length === 0 && paths.size === 0) throw new NotFoundError("Nothing here to download");
  const bytes = rows.reduce((n, a) => n + a.size, 0);
  if (rows.length > DRIVE_ZIP_LIMITS.files || bytes > DRIVE_ZIP_LIMITS.bytes) {
    throw tooBig();
  }

  async function* entries(): AsyncGenerator<ZipStreamEntry> {
    for (const path of paths.values()) yield { path };
    for (const a of rows) {
      const file = await zippedFile(deps, userId, orgId, a, place, a.folderId ? paths.get(a.folderId) : undefined);
      if (file) yield file;
    }
  }

  const only = roots.length === 1 && picked.files.length === 0 ? roots[0] : undefined;
  const name = `${only ? only.name : `agentes-chat-files-${new Date().toISOString().slice(0, 10)}`}.zip`;
  return { name, files: rows.length, bytes, entries };
}

/**
 * The Drive as everyone in the workspace sees it, for its export: the files shared with all of it and those of public
 * channels, in their folders under `top`. Never one of a private channel, a direct message or a few people, even when
 * `userId` sees it. Any number of files: each is looked up, and checked, only as the archive reaches it. One whose bytes
 * can't be had is left out, whatever the reason, and its path returned: it may never be readable again (a bucket whose
 * key was revoked), and must not keep the rest in.
 */
export async function* openDrive(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  place: Place,
  top: string,
): AsyncGenerator<ZipStreamEntry, string[]> {
  const { db } = deps;
  const children = childrenOf(await listFolders(db, { type: "person", userId }, orgId));
  // An export is never refused for a folder: what is in one too deep to extract goes in the folder around it.
  const paths = folderPaths(children, children.get(null) ?? [], place, top, (parent) => parent);
  for (const path of new Set(paths.values())) yield { path };

  const open = and(
    eq(artifacts.orgId, orgId),
    isNull(artifacts.deletedAt),
    eq(artifacts.inDrive, true),
    or(
      eq(artifacts.share, "everyone"),
      sql`exists (select 1 from ${channels} pc where pc.id = ${artifactCol("channel_id")} and pc.kind = 'channel'
        and pc.visibility = 'public' and pc.archived_at is null)`,
    ),
  );
  const ids = await db.select({ id: artifacts.id }).from(artifacts).where(open).orderBy(asc(artifacts.id));
  const missing: string[] = [];
  for (const { id } of ids) {
    const [a] = await db
      .select()
      .from(artifacts)
      .where(and(eq(artifacts.id, id), open));
    if (!a) continue;
    const folder = (a.folderId && paths.get(a.folderId)) || top;
    const file = await zippedFile(deps, userId, orgId, a, place, folder).catch((error: unknown) => {
      // The person's own access ended, not the file's: that ends the archive.
      if (error instanceof ForbiddenError) throw error;
      return null;
    });
    if (file) yield file;
    else missing.push(`${folder}/${a.title}`);
  }
  return missing;
}
