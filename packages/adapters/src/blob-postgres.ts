import { and, asc, type Database, eq, gt, like, schema } from "@agenteschat/db";
import { type BlobStore, type ByteRange, StorageError } from "./blob";

const { blobs, blobParts } = schema;
/** An org's files (`orgs/{orgId}/…`) and its logo (`org-logos/{orgId}/…`). */
const ORG_KEY = /^(?:orgs|org-logos)\/([0-9a-f-]{36})\//i;
/** A person's photo (`avatars/{userId}/…`): theirs in every org, so it belongs to none. */
const PERSON_KEY = /^avatars\/[^/]+\//;
/**
 * A file added to a feedback (`feedback/{fileId}`): kept before any workspace is named, and removed by the
 * feedback's own purge and sweep, so it belongs to no org either.
 */
const FEEDBACK_KEY = /^feedback\/[0-9a-f-]{36}$/i;

/**
 * Platform storage in Postgres, for deployments without a bucket. A key
 * starts with `orgs/{orgId}/` or `org-logos/{orgId}/` (the row carries that
 * org and is deleted with it), `avatars/{userId}/` or is `feedback/{fileId}`
 * (no org); any other key is refused. Can't sign URLs: downloads are streamed
 * by the server after its checks.
 */
export function createPostgresBlobStore(db: Database): BlobStore {
  const orgOf = (key: string) => {
    const orgId = ORG_KEY.exec(key)?.[1];
    if (orgId) return orgId;
    if (PERSON_KEY.test(key) || FEEDBACK_KEY.test(key)) return null;
    throw new Error(
      `blob key must start with orgs/{orgId}/, org-logos/{orgId}/ or avatars/{userId}/, or be feedback/{fileId}: ${key}`,
    );
  };
  const bytesOf = (content: string) => new Uint8Array(Buffer.from(content, "base64"));

  /** An object's bytes, one part in memory at a time; only `range`'s when given. */
  function partsStream(key: string, sizes: { number: number; size: number }[], range?: ByteRange) {
    const wanted: { number: number; from: number; to: number }[] = [];
    let at = 0;
    for (const { number, size } of sizes) {
      const from = Math.max(0, (range?.start ?? 0) - at);
      const to = Math.min(size, range ? range.end + 1 - at : size);
      if (from < to) wanted.push({ number, from, to });
      at += size;
    }
    let next = 0;
    return new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const part = wanted[next++];
          if (!part) return controller.close();
          const [row] = await db
            .select({ content: blobParts.content })
            .from(blobParts)
            .where(and(eq(blobParts.key, key), eq(blobParts.number, part.number)));
          if (!row) throw new StorageError("not_found", "a part of this file is missing");
          controller.enqueue(bytesOf(row.content).subarray(part.from, part.to));
        },
      },
      { highWaterMark: 0 },
    );
  }

  /** The sizes of an object's parts, in order (number 0 holds the upload, not bytes). */
  const sizesOf = (key: string) =>
    db
      .select({ number: blobParts.number, size: blobParts.size })
      .from(blobParts)
      .where(and(eq(blobParts.key, key), gt(blobParts.number, 0)))
      .orderBy(asc(blobParts.number));

  /** The row that holds an upload open; `for share` keeps a finish or an abort from passing under a part. */
  const isOpen = async (tx: Pick<Database, "select">, key: string) => {
    const [head] = await tx
      .select({ type: blobParts.content })
      .from(blobParts)
      .where(and(eq(blobParts.key, key), eq(blobParts.number, 0)))
      .for("share");
    return head ?? null;
  };

  return {
    kind: "postgres",
    parts: {
      async start(key, { contentType }) {
        await db.insert(blobParts).values({ key, number: 0, orgId: orgOf(key), size: 0, content: contentType });
        return "postgres";
      },
      async put({ key }, number, body) {
        const content = Buffer.from(body).toString("base64");
        await db.transaction(async (tx) => {
          if (!(await isOpen(tx, key))) throw new StorageError("not_found", "no such upload");
          await tx
            .insert(blobParts)
            .values({ key, number, orgId: orgOf(key), size: body.byteLength, content })
            .onConflictDoUpdate({
              target: [blobParts.key, blobParts.number],
              set: { size: body.byteLength, content },
            });
        });
      },
      async signedUrl() {
        return null;
      },
      async list({ key }) {
        const [open, sizes] = [await isOpen(db, key), await sizesOf(key)];
        if (!open) throw new StorageError("not_found", "no such upload");
        return sizes.map((p) => ({ ...p, etag: "" }));
      },
      async complete({ key }, parts) {
        await db.transaction(async (tx) => {
          const [head] = await tx
            .delete(blobParts)
            .where(and(eq(blobParts.key, key), eq(blobParts.number, 0)))
            .returning({ type: blobParts.content });
          if (!head) {
            const [made] = await tx.select({ key: blobs.key }).from(blobs).where(eq(blobs.key, key));
            if (made) return;
            throw new StorageError("not_found", "no such upload");
          }
          await tx
            .insert(blobs)
            .values({ key, orgId: orgOf(key), contentType: head.type, size: 0, content: "", parts: parts.length });
        });
      },
      async abort({ key }) {
        await db.transaction(async (tx) => {
          const [head] = await tx
            .delete(blobParts)
            .where(and(eq(blobParts.key, key), eq(blobParts.number, 0)))
            .returning({ key: blobParts.key });
          if (head) await tx.delete(blobParts).where(eq(blobParts.key, key));
        });
      },
    },
    async put(key, body, { contentType }) {
      const row = {
        key,
        orgId: orgOf(key),
        contentType,
        size: body.byteLength,
        content: Buffer.from(body).toString("base64"),
      };
      await db
        .insert(blobs)
        .values(row)
        .onConflictDoUpdate({
          target: blobs.key,
          set: { contentType: row.contentType, size: row.size, content: row.content },
        });
    },
    async get(key) {
      const [row] = await db.select().from(blobs).where(eq(blobs.key, key));
      if (!row) return null;
      if (row.parts === null) return { body: bytesOf(row.content), contentType: row.contentType };
      const whole = await new Response(partsStream(key, await sizesOf(key))).arrayBuffer();
      return { body: new Uint8Array(whole), contentType: row.contentType };
    },
    async stream(key, range) {
      const [row] = await db.select({ parts: blobs.parts }).from(blobs).where(eq(blobs.key, key));
      if (!row) return null;
      if (row.parts !== null) return partsStream(key, await sizesOf(key), range);
      // ponytail: an object in one piece is read whole, at most one request's upload; parts are what grows.
      const [whole] = await db.select({ content: blobs.content }).from(blobs).where(eq(blobs.key, key));
      if (!whole) return null;
      const body = bytesOf(whole.content);
      return new Blob([range ? body.subarray(range.start, range.end + 1) : body]).stream();
    },
    async delete(key) {
      await db.transaction(async (tx) => {
        await tx.delete(blobParts).where(eq(blobParts.key, key));
        await tx.delete(blobs).where(eq(blobs.key, key));
      });
    },
    async list(prefix, limit = 1000) {
      const escaped = prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
      const rows = await db
        .select({ key: blobs.key })
        .from(blobs)
        .where(like(blobs.key, `${escaped}%`))
        .orderBy(blobs.key)
        .limit(limit);
      return rows.map((r) => r.key);
    },
    async signedUrl() {
      return null;
    },
  };
}
