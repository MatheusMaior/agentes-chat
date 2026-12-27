import { type BlobStore, type PartedUpload, StorageError, type StoredPart } from "@agenteschat/adapters";
import { and, asc, type Database, eq, inArray, isNotNull, isNull, lt, or, schema, sql } from "@agenteschat/db";
import { uploadPartBytes } from "@agenteschat/tokens/files";
import {
  ARTIFACT_LIMITS,
  type ArtifactActor,
  type ArtifactDeps,
  type ArtifactDetailView,
  addFileVersion,
  assertFileSize,
  checkFilePlace,
  cleanFileName,
  createFileArtifact,
  fileContentType,
  fontTypeOf,
  getArtifact,
  versionedFile,
  type WrittenBlob,
} from "./artifacts";
import { ConflictError, ForbiddenError, NotFoundError, TooManyError, ValidationError } from "./errors";
import { sniffFont } from "./fonts/sfnt";
import { imageSize, videoSizeIn } from "./image-size";
import { assertStorageRoom } from "./limits";
import { can, getMembership } from "./organizations";
import { enqueue } from "./outbox";

const { fileUploads, artifactVersions } = schema;

/**
 * Files uploaded in parts (ADR 0328): `startFileUpload` checks who, where, the size and the workspace's room, and
 * keeps that room; the parts go straight to the bucket by signed links (`signFileParts`) or through this server one at
 * a time (`putFilePart`); `finishFileUpload` has the store put them together and makes the Drive file. No step holds
 * the file whole.
 */
export type FileUploadRow = typeof fileUploads.$inferSelect;

/** An upload nobody touched for this long is given up: its parts and its room go back. */
export const FILE_UPLOAD_TTL_MS = 24 * 60 * 60_000;
/** A signed link's life: a part's time on a slow connection. */
export const PART_LINK_TTL_SECONDS = 60 * 60;
/** The most links one request asks for. */
export const PART_LINKS_MAX = 100;
/** A finish that hasn't renewed its hold for this long died with its process: another request takes it over. */
const FINISH_LEASE_MS = 3 * 60_000;
/** A finish under way renews its hold this often: a slow bucket may take longer than the lease. */
const FINISH_RENEW_MS = 60_000;
/** Uploads one person may have open in a workspace. */
const OPEN_MAX = 200;
/** What the picture's or font's own header is read from. */
const HEAD_BYTES = 512 * 1024;
/** The largest font read whole to check it; the big CJK families are under it. */
const FONT_BYTES = 64 * 1024 * 1024;
/** `hashStoredFile` lets the server do something else each time it has read this much (about 10 ms). */
const HASH_TURN_BYTES = 4 * 1024 * 1024;
export const FILE_HASH_JOB = "file.hash";

export interface FileUploadView {
  id: string;
  size: number;
  partSize: number;
  parts: number;
  /** The parts the store holds, by number. */
  received: number[];
  /** Links straight to the bucket may be asked for; otherwise the parts come through this server. */
  direct: boolean;
}

/** What the upload says about who may go on with it: the person who started it, or the computer's upload it is of. */
export type UploadOwner = { userId: string } | { artifactUploadId: string };

const partCount = (row: Pick<FileUploadRow, "size" | "partSize">) => Math.ceil(row.size / row.partSize);
const partLength = (row: Pick<FileUploadRow, "size" | "partSize">, number: number) =>
  Math.min(row.partSize, row.size - (number - 1) * row.partSize);
const atStore = (row: FileUploadRow): PartedUpload => ({
  key: row.blobKey,
  id: row.storeUploadId,
  partSize: row.partSize,
});
const storeGone = (error: unknown) => error instanceof StorageError && error.code === "not_found";
const notFound = () => new NotFoundError("Upload not found", "upload.not_found");

/** Starts a file's upload: everything that could refuse it is asked here, before a byte is sent. */
export async function startFileUpload(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  owner: UploadOwner,
  orgId: string,
  input: {
    name: string;
    size: number;
    contentType?: string | null;
    /** The new file's id, chosen before (an app's link, `apps/file-links.ts`). */
    newId?: string;
  } & schema.FileUploadTarget,
): Promise<FileUploadView> {
  const { db } = deps;
  if (!Number.isSafeInteger(input.size) || input.size < 1) throw new ValidationError("size must be the file's bytes");
  assertFileSize(input.size, deps.maxFileBytes ?? ARTIFACT_LIMITS.fileBytes);
  const name = cleanFileName(input.name);
  const title = input.title?.trim() || name;
  if (input.artifactId) await versionedFile(deps, actor, orgId, input.artifactId);
  else await checkFilePlace(deps, actor, orgId, { ...input, title });

  const artifactId = input.artifactId ?? input.newId ?? Bun.randomUUIDv7();
  const location = await deps.blobs.forOrg(orgId);
  const partSize = uploadPartBytes(input.size);
  const contentType = fileContentType(name, input.contentType);
  const key = `${location.prefix}artifacts/${artifactId}/u-${Bun.randomUUIDv7()}`;
  const upload: PartedUpload = { key, partSize, id: await location.store.parts.start(key, { contentType }) };
  try {
    const row = await db.transaction(async (tx) => {
      // One start at a time per workspace, so two can't both take the last of its room.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`file-uploads:${orgId}`}))`);
      if (location.storageConfigId === null) await assertStorageRoom(tx, orgId, input.size);
      if ("userId" in owner) {
        const [open] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(fileUploads)
          .where(and(eq(fileUploads.orgId, orgId), eq(fileUploads.userId, owner.userId), isUnfinished));
        if ((open?.n ?? 0) >= OPEN_MAX) throw new TooManyError("Too many uploads at once", "upload.too_many");
      }
      const [made] = await tx
        .insert(fileUploads)
        .values({
          orgId,
          ...owner,
          artifactId,
          name,
          contentType: input.contentType ?? null,
          size: input.size,
          partSize,
          target: {
            title,
            channelId: input.channelId ?? null,
            threadId: input.threadId ?? null,
            folderId: input.folderId ?? null,
            note: input.note ?? null,
            artifactId: input.artifactId ?? null,
          },
          storageConfigId: location.storageConfigId,
          blobKey: key,
          storeUploadId: upload.id,
          expiresAt: new Date(Date.now() + FILE_UPLOAD_TTL_MS),
        })
        .returning();
      if (!made) throw new Error("file upload insert returned nothing");
      return made;
    });
    return await viewOf(location.store, row, []);
  } catch (error) {
    await location.store.parts.abort(upload).catch(() => undefined);
    throw error;
  }
}

const isUnfinished = inArray(fileUploads.status, ["open", "stored"]);

async function viewOf(store: BlobStore, row: FileUploadRow, received: StoredPart[]): Promise<FileUploadView> {
  return {
    id: row.id,
    size: row.size,
    partSize: row.partSize,
    parts: partCount(row),
    received: received.filter((p) => p.size === partLength(row, p.number)).map((p) => p.number),
    direct: (await store.parts.signedUrl(atStore(row), 1, { expiresInSeconds: 60 })) !== null,
  };
}

/** The upload, for whoever started it and may still add files here; nothing about it for anyone else. */
async function ownUpload(db: Database, owner: UploadOwner, orgId: string, uploadId: string): Promise<FileUploadRow> {
  const mine =
    "userId" in owner ? eq(fileUploads.userId, owner.userId) : eq(fileUploads.artifactUploadId, owner.artifactUploadId);
  const [row] = await db
    .select()
    .from(fileUploads)
    .where(and(eq(fileUploads.id, uploadId), eq(fileUploads.orgId, orgId), mine));
  if (!row) throw notFound();
  if ("userId" in owner) {
    const membership = await getMembership(db, owner.userId, orgId);
    if (!membership) throw notFound();
    if (!can(membership, "upload_files")) throw new ForbiddenError();
  }
  return row;
}

/** An upload still taking parts, its expiry moved on (at most once an hour). */
async function openUpload(db: Database, owner: UploadOwner, orgId: string, uploadId: string) {
  const row = await ownUpload(db, owner, orgId, uploadId);
  if (row.status !== "open" || row.expiresAt.getTime() <= Date.now()) {
    throw new ConflictError("This upload no longer takes parts", "upload.closed");
  }
  const later = Date.now() + FILE_UPLOAD_TTL_MS;
  if (later - row.expiresAt.getTime() > 60 * 60_000) {
    await db
      .update(fileUploads)
      .set({ expiresAt: new Date(later) })
      .where(and(eq(fileUploads.id, row.id), eq(fileUploads.status, "open")));
  }
  return row;
}

const checkPart = (row: FileUploadRow, number: number) => {
  if (!Number.isInteger(number) || number < 1 || number > partCount(row)) {
    throw new ValidationError(`this file has parts 1 to ${partCount(row)}`, "upload.no_such_part");
  }
};

/** What arrived so far, for an app that goes on with an upload the connection cut. */
export async function getFileUpload(deps: ArtifactDeps, owner: UploadOwner, orgId: string, uploadId: string) {
  const row = await ownUpload(deps.db, owner, orgId, uploadId);
  const store = await deps.blobs.forConfig(orgId, row.storageConfigId);
  const all = Array.from({ length: partCount(row) }, (_, i) => ({
    number: i + 1,
    size: partLength(row, i + 1),
    etag: "",
  }));
  if (row.status !== "open") return viewOf(store, row, all);
  const received = await store.parts.list(atStore(row)).catch(async (error: unknown) => {
    if (!storeGone(error)) throw error;
    // A finish cut short after the parts were joined: nothing is left to send, only the finish to ask for again.
    if (await isStored(store, row.blobKey)) return all;
    throw notFound();
  });
  return viewOf(store, row, received);
}

/** Links that take these parts straight to the bucket; null where the store signs none (they come through us). */
export async function signFileParts(
  deps: ArtifactDeps,
  owner: UploadOwner,
  orgId: string,
  uploadId: string,
  numbers: number[],
): Promise<{ number: number; url: string }[] | null> {
  if (numbers.length > PART_LINKS_MAX) throw new ValidationError(`at most ${PART_LINKS_MAX} links at a time`);
  const row = await openUpload(deps.db, owner, orgId, uploadId);
  for (const n of numbers) checkPart(row, n);
  const store = await deps.blobs.forConfig(orgId, row.storageConfigId);
  const links: { number: number; url: string }[] = [];
  for (const number of numbers) {
    const url = await store.parts.signedUrl(atStore(row), number, { expiresInSeconds: PART_LINK_TTL_SECONDS });
    if (!url) return null;
    links.push({ number, url });
  }
  return links;
}

/** How many bytes a part must be: asked before its body is read. */
export async function filePartSlot(
  deps: ArtifactDeps,
  owner: UploadOwner,
  orgId: string,
  uploadId: string,
  number: number,
) {
  const row = await openUpload(deps.db, owner, orgId, uploadId);
  checkPart(row, number);
  return { row, number, bytes: partLength(row, number) };
}

/** Keeps a part that came through this server. */
export async function putFilePart(
  deps: ArtifactDeps,
  slot: Awaited<ReturnType<typeof filePartSlot>>,
  body: Uint8Array,
): Promise<void> {
  if (body.byteLength !== slot.bytes) {
    throw new ValidationError(`part ${slot.number} is ${slot.bytes} bytes`, "upload.part_size");
  }
  const store = await deps.blobs.forConfig(slot.row.orgId, slot.row.storageConfigId);
  try {
    await store.parts.put(atStore(slot.row), slot.number, body);
  } catch (error) {
    if (storeGone(error)) throw new ConflictError("This upload no longer takes parts", "upload.closed");
    throw error;
  }
}

/**
 * Puts the parts together and makes the file: `actor` adds it where the upload was started for. Asked again after it
 * was made (the answer was lost), the same file. 409 `upload.incomplete` when parts are missing (`getFileUpload` says which came); 409
 * `upload.finishing` while another request finishes it.
 */
export async function finishFileUpload(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  owner: UploadOwner,
  orgId: string,
  uploadId: string,
): Promise<ArtifactDetailView> {
  const { db } = deps;
  const row = await ownUpload(db, owner, orgId, uploadId);
  const made = (version: number | null) => getArtifact(deps, actor, orgId, row.artifactId, version ?? undefined);
  if (row.status === "done") return made(row.version);
  const [claimed] = await db
    .update(fileUploads)
    .set({ finishingAt: new Date() })
    .where(
      and(
        eq(fileUploads.id, row.id),
        isUnfinished,
        or(isNull(fileUploads.finishingAt), lt(fileUploads.finishingAt, new Date(Date.now() - FINISH_LEASE_MS))),
      ),
    )
    .returning();
  if (!claimed) throw new ConflictError("This upload is being finished", "upload.finishing");
  // Only while it is held: a renewal that lands after the end holds nothing again.
  const renew = () =>
    db
      .update(fileUploads)
      .set({ finishingAt: new Date() })
      .where(and(eq(fileUploads.id, claimed.id), isNotNull(fileUploads.finishingAt)))
      .catch(() => undefined);
  const store = await deps.blobs.forConfig(orgId, claimed.storageConfigId);
  const renewing = setInterval(() => void renew(), FINISH_RENEW_MS);
  try {
    if (claimed.status === "open") await storeWhole(db, store, claimed);
    // Made by a request whose process ended before it said so.
    const [already] = await db
      .select({ version: artifactVersions.version })
      .from(artifactVersions)
      .where(and(eq(artifactVersions.artifactId, claimed.artifactId), eq(artifactVersions.blobKey, claimed.blobKey)));
    const file = already ? await made(already.version) : await makeFile(deps, actor, store, claimed);
    await enqueue(db, {
      orgId,
      kind: FILE_HASH_JOB,
      payload: { artifactId: file.id, version: file.shownVersion },
    });
    await db
      .update(fileUploads)
      .set({ status: "done", version: file.shownVersion, finishingAt: null })
      .where(eq(fileUploads.id, claimed.id));
    return file;
  } catch (error) {
    if (refused(error)) {
      // It will never be a file (its place is gone, a font that can't be read): what was stored goes with it.
      if (!(await hasFile(db, claimed))) await store.delete(claimed.blobKey).catch(() => undefined);
      await db.delete(fileUploads).where(eq(fileUploads.id, claimed.id));
    } else {
      await db.update(fileUploads).set({ finishingAt: null }).where(eq(fileUploads.id, claimed.id));
    }
    throw error;
  } finally {
    clearInterval(renewing);
  }
}

/** Whether a file was made of the upload: the stored bytes are its own from then on. */
async function hasFile(db: Database, row: FileUploadRow): Promise<boolean> {
  const [version] = await db
    .select({ id: artifactVersions.id })
    .from(artifactVersions)
    .where(and(eq(artifactVersions.artifactId, row.artifactId), eq(artifactVersions.blobKey, row.blobKey)));
  return !!version;
}

/**
 * Refusals of the file itself. Not one a second try gets past: parts still missing, another version saved at the same
 * moment, the store or the database failing for a while.
 */
const refused = (error: unknown) =>
  (error instanceof ConflictError && error.code !== "upload.incomplete" && error.code !== "conflict") ||
  error instanceof ValidationError ||
  error instanceof NotFoundError ||
  error instanceof ForbiddenError;

async function storeWhole(db: Database, store: BlobStore, row: FileUploadRow) {
  const parts = await store.parts.list(atStore(row)).catch((error: unknown) => {
    // The bucket dropped the upload (a lifecycle rule), or an earlier finish got as far as making the object.
    if (storeGone(error)) return null;
    throw error;
  });
  if (parts) {
    const whole = parts.filter((p) => p.size === partLength(row, p.number));
    const missing = partCount(row) - new Set(whole.map((p) => p.number)).size;
    if (missing > 0) {
      throw new ConflictError("Some parts of this file didn't arrive", "upload.incomplete", {
        missing,
      });
    }
    try {
      await store.parts.complete(atStore(row), whole);
    } catch (error) {
      if (storeGone(error)) throw notFound();
      throw error;
    }
  } else if (!(await isStored(store, row.blobKey))) throw notFound();
  await db.update(fileUploads).set({ status: "stored" }).where(eq(fileUploads.id, row.id));
}

/** Whether the store has the object. One that can't say now throws: `false` is what gives an upload up for good. */
async function isStored(store: BlobStore, key: string): Promise<boolean> {
  if (!store.stream) return (await store.get(key)) !== null;
  const first = await store.stream(key, { start: 0, end: 0 });
  await first?.cancel();
  return first !== null;
}

/** Bytes `start` to `end` of a stored object, both included. */
async function readRange(store: BlobStore, key: string, start: number, end: number): Promise<Uint8Array> {
  const stream = await store.stream?.(key, { start, end });
  if (stream) return new Uint8Array(await new Response(stream).arrayBuffer());
  const whole = await store.get(key);
  if (!whole) throw new Error("the uploaded file is missing from the store");
  return whole.body.subarray(start, end + 1);
}

async function makeFile(deps: ArtifactDeps, actor: ArtifactActor, store: BlobStore, row: FileUploadRow) {
  const read = (start: number, end: number) => readRange(store, row.blobKey, start, end);
  const head = await read(0, Math.min(HEAD_BYTES, row.size) - 1);
  let fontType: string | null = null;
  if (sniffFont(head)) {
    if (row.size > FONT_BYTES) throw new ValidationError("This font is too large", "live.font_invalid");
    fontType = fontTypeOf(row.size > head.length ? await read(0, row.size - 1) : head);
  }
  const pixels = imageSize(head) ?? (await videoSizeIn(read, row.size));
  const written: WrittenBlob = {
    storageConfigId: row.storageConfigId,
    key: row.blobKey,
    contentType: fontType ?? fileContentType(row.name, row.contentType),
    size: row.size,
    // `file.hash` reads it whole for this, after the person has their file.
    sha: "",
    width: pixels?.width ?? null,
    height: pixels?.height ?? null,
  };
  const { target } = row;
  return target.artifactId
    ? addFileVersion(deps, actor, row.orgId, target.artifactId, {
        written,
        name: row.name,
        note: target.note,
        ...("agentId" in actor && target.title ? { title: target.title } : {}),
      })
    : createFileArtifact(deps, actor, row.orgId, {
        written,
        id: row.artifactId,
        title: target.title || row.name,
        name: row.name,
        channelId: target.channelId,
        threadId: target.threadId,
        folderId: target.folderId,
        note: target.note,
      });
}

/** Gives an upload up: its parts leave the store and its room comes back. A finished one stays as it is. */
export async function cancelFileUpload(deps: ArtifactDeps, owner: UploadOwner, orgId: string, uploadId: string) {
  const row = await ownUpload(deps.db, owner, orgId, uploadId);
  if (row.status !== "done") await dropUpload(deps, row);
}

/** A workspace's uploads still open: their parts are in a store, under no file yet. */
export const openUploads = (db: Database, orgId: string) =>
  db
    .select()
    .from(fileUploads)
    .where(and(eq(fileUploads.orgId, orgId), eq(fileUploads.status, "open")));

/** Drops what the store holds of an upload that never finished. */
export async function abortParts(blobs: ArtifactDeps["blobs"], row: FileUploadRow) {
  const store = await blobs.forConfig(row.orgId, row.storageConfigId);
  await store.parts.abort(atStore(row));
}

/** Deletes an upload no request is finishing, then what the store holds of it. */
async function dropUpload(deps: Pick<ArtifactDeps, "db" | "blobs">, row: FileUploadRow): Promise<boolean> {
  const [gone] = await deps.db
    .delete(fileUploads)
    .where(
      and(
        eq(fileUploads.id, row.id),
        or(isNull(fileUploads.finishingAt), lt(fileUploads.finishingAt, new Date(Date.now() - FINISH_LEASE_MS))),
      ),
    )
    .returning();
  if (!gone) return false;
  if (gone.status === "done") return true;
  const store = await deps.blobs.forConfig(gone.orgId, gone.storageConfigId);
  if (gone.status === "open") await store.parts.abort(atStore(gone));
  // The object may be there even while `open` (a finish cut short), and be a file's already, with only the mark missing.
  if (!(await hasFile(deps.db, gone))) await store.delete(gone.blobKey);
  return true;
}

const SWEEP_PAGE = 100;

/** The hourly sweep: uploads past their time go, an abandoned one's parts with it. */
export async function sweepFileUploads(deps: Pick<ArtifactDeps, "db" | "blobs">, now = new Date()) {
  const result = { dropped: 0, failed: 0 };
  for (;;) {
    const page = await deps.db
      .select()
      .from(fileUploads)
      .where(lt(fileUploads.expiresAt, now))
      .orderBy(asc(fileUploads.expiresAt))
      .limit(SWEEP_PAGE);
    let dropped = 0;
    for (const row of page) {
      try {
        if (await dropUpload(deps, row)) dropped++;
      } catch {
        // Its row is gone; a bucket out of reach drops the parts by its own rule for unfinished uploads.
        result.failed++;
        dropped++;
      }
    }
    result.dropped += dropped;
    if (page.length < SWEEP_PAGE || dropped === 0) return result;
  }
}

/** Job `file.hash`: a file uploaded in parts gets its SHA-256, read as a stream. */
export async function hashStoredFile(deps: Pick<ArtifactDeps, "db" | "blobs">, artifactId: string, version: number) {
  const [v] = await deps.db
    .select()
    .from(artifactVersions)
    .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, version)));
  if (!v || v.sha256) return;
  const store = await deps.blobs.forConfig(v.orgId, v.storageConfigId);
  const stream = (await store.stream?.(v.blobKey)) ?? (await store.get(v.blobKey))?.body;
  if (!stream) return;
  const hasher = new Bun.CryptoHasher("sha256");
  if (stream instanceof Uint8Array) hasher.update(stream);
  else {
    let since = 0;
    for await (const chunk of stream) {
      hasher.update(chunk);
      since += chunk.byteLength;
      if (since < HASH_TURN_BYTES) continue;
      // A disk hands its chunks over with no wait between them: without a turn for everything else, a file of
      // gigabytes held the server still for as long as it took, and kept every chunk in memory until the end.
      since = 0;
      await new Promise((done) => setImmediate(done));
    }
  }
  // The same bytes whichever store they moved to meanwhile.
  await deps.db
    .update(artifactVersions)
    .set({ sha256: hasher.digest("hex") })
    .where(and(eq(artifactVersions.id, v.id), eq(artifactVersions.sha256, "")));
}
