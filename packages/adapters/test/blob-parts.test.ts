import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Database, eq, schema } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import {
  type BlobStore,
  createDiskBlobStore,
  createFakeS3,
  createMemoryBlobStore,
  createPostgresBlobStore,
  createS3BlobStore,
} from "../src";

let db: Database;
let close: () => Promise<void>;
let dir: string;
let orgId: string;
beforeAll(async () => {
  ({ db, close } = await createTestDatabase());
  const [org] = await db.insert(schema.organizations).values({ name: "Acme" }).returning();
  orgId = org?.id ?? "";
  dir = await mkdtemp(join(tmpdir(), "agentes-parts-"));
});
afterAll(async () => {
  await close();
  await rm(dir, { recursive: true, force: true });
});

const settings = {
  endpoint: "https://s3.example.com",
  region: "auto",
  bucket: "files",
  accessKeyId: "AK",
  secretAccessKey: "SK",
  pathStyle: false,
};
const s3 = createFakeS3({
  host: "s3.example.com",
  region: "auto",
  accessKeyId: "AK",
  secretAccessKey: "SK",
  buckets: ["files"],
});

const stores: Record<string, () => BlobStore> = {
  memory: () => createMemoryBlobStore(),
  disk: () => createDiskBlobStore(dir),
  postgres: () => createPostgresBlobStore(db),
  s3: () => createS3BlobStore(settings, { fetch: s3.fetch, retryMs: [] }),
};

const PART = 4;
const whole = new TextEncoder().encode("abcdefghijklmnopqr"); // 5 parts, the last of 2 bytes
const part = (n: number) => whole.slice((n - 1) * PART, n * PART);
const read = async (stream: ReadableStream<Uint8Array> | null | undefined) =>
  stream ? new TextDecoder().decode(await new Response(stream).arrayBuffer()) : null;

for (const [name, make] of Object.entries(stores)) {
  describe(name, () => {
    const begin = async () => {
      const store = make();
      const key = `orgs/${orgId}/artifacts/a1/v1-${Bun.randomUUIDv7()}`;
      const upload = { key, partSize: PART, id: await store.parts.start(key, { contentType: "video/mp4" }) };
      return { store, key, upload };
    };

    test("parts in any order, one sent twice, make the object once; before that nothing is there", async () => {
      const { store, key, upload } = await begin();
      await store.parts.put(upload, 3, new Uint8Array(PART));
      await Promise.all([5, 2, 3, 1].map((n) => store.parts.put(upload, n, part(n))));
      expect((await store.parts.list(upload)).map((p) => [p.number, p.size])).toEqual([
        [1, 4],
        [2, 4],
        [3, 4],
        [5, 2],
      ]);
      expect(await store.get(key)).toBeNull();
      expect(await store.list(key)).toEqual([]);

      await store.parts.put(upload, 4, part(4));
      const parts = await store.parts.list(upload);
      await store.parts.complete(upload, parts);
      // The answer was lost and the caller asks again.
      await store.parts.complete(upload, parts);
      expect(await store.get(key)).toEqual({ body: whole, contentType: "video/mp4" });
      expect(await store.list(key)).toEqual([key]);
      if (store.stream) {
        expect(await read(await store.stream(key))).toBe("abcdefghijklmnopqr");
        expect(await read(await store.stream(key, { start: 3, end: 12 }))).toBe("defghijklm");
        expect(await read(await store.stream(key, { start: 17, end: 17 }))).toBe("r");
      }
      // Late parts have nowhere to go, and giving it up now leaves the object alone.
      await expect(store.parts.put(upload, 1, part(1))).rejects.toMatchObject({ code: "not_found" });
      await expect(store.parts.list(upload)).rejects.toMatchObject({ code: "not_found" });
      await store.parts.abort(upload);
      expect(await store.get(key)).not.toBeNull();

      await store.delete(key);
      expect(await store.get(key)).toBeNull();
    });

    test("given up: its parts are gone, and finishing it is refused", async () => {
      const { store, key, upload } = await begin();
      await store.parts.put(upload, 1, part(1));
      const parts = await store.parts.list(upload);
      await store.parts.abort(upload);
      await store.parts.abort(upload);
      await expect(store.parts.complete(upload, parts)).rejects.toMatchObject({ code: "not_found" });
      expect(await store.get(key)).toBeNull();
    });
  });
}

test("nothing of an upload stays behind on the disk or in the database", async () => {
  const left = (await readdir(dir, { recursive: true })).filter((f) => f.includes(".parts"));
  expect(left).toEqual([]);
  expect(await db.select().from(schema.blobParts).where(eq(schema.blobParts.orgId, orgId))).toEqual([]);
});

test("s3: a signed link takes one part with no key of ours; an http or private bucket signs none", async () => {
  const store = createS3BlobStore(settings, { fetch: s3.fetch, retryMs: [] });
  const upload = {
    key: "big.mp4",
    partSize: PART,
    id: await store.parts.start("big.mp4", { contentType: "video/mp4" }),
  };
  const url = (await store.parts.signedUrl(upload, 1, { expiresInSeconds: 60 })) ?? "";
  expect(url).toContain("partNumber=1");
  expect(url).not.toContain("SK");
  expect((await s3.fetch(url, { method: "PUT", body: part(1) })).status).toBe(200);
  // Another part's bytes can't go on this link.
  const moved = url.replace("partNumber=1", "partNumber=2");
  expect((await s3.fetch(moved, { method: "PUT", body: part(2) })).status).toBe(403);
  expect((await store.parts.list(upload)).map((p) => p.number)).toEqual([1]);

  const closed = createS3BlobStore(settings, { fetch: s3.fetch, presign: false });
  expect(await closed.parts.signedUrl(upload, 1, { expiresInSeconds: 60 })).toBeNull();
  const plain = createS3BlobStore({ ...settings, endpoint: "http://minio:9000" }, { fetch: s3.fetch });
  expect(await plain.parts.signedUrl(upload, 1, { expiresInSeconds: 60 })).toBeNull();
});

test("s3: a finish asked again is refused as gone only when the bucket says the object isn't there", async () => {
  let head: number | null = null;
  const fetch: typeof s3.fetch = async (url, init) =>
    init.method === "HEAD" && head ? new Response(null, { status: head }) : s3.fetch(url, init);
  const store = createS3BlobStore(settings, { fetch, retryMs: [] });
  const upload = {
    key: "again.mp4",
    partSize: PART,
    id: await store.parts.start("again.mp4", { contentType: "video/mp4" }),
  };
  await store.parts.put(upload, 1, part(1));
  const list = await store.parts.list(upload);
  await store.parts.complete(upload, list);
  for (const [status, code] of [
    [503, "other"],
    [403, "permission"],
  ] as const) {
    head = status;
    await expect(store.parts.complete(upload, list)).rejects.toMatchObject({ code });
  }
  head = null;
  await store.parts.complete(upload, list);
  await store.delete("again.mp4");
  await expect(store.parts.complete(upload, list)).rejects.toMatchObject({ code: "not_found" });
});

test("s3: a finish the bucket fails inside a 200 is a failure", async () => {
  const store = createS3BlobStore(settings, { fetch: s3.fetch, retryMs: [] });
  const upload = {
    key: "bad.mp4",
    partSize: PART,
    id: await store.parts.start("bad.mp4", { contentType: "video/mp4" }),
  };
  await store.parts.put(upload, 1, part(1));
  const wrong = [{ number: 1, size: 4, etag: '"other"' }];
  await expect(store.parts.complete(upload, wrong)).rejects.toMatchObject({ name: "StorageError" });
  expect(await store.get("bad.mp4")).toBeNull();
});
