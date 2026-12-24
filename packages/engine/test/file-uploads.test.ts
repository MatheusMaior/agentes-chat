import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createFakeS3, createS3BlobStore, singleStoreResolver } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { UPLOAD_PART_BYTES, uploadPartBytes } from "@agenteschat/tokens/files";
import {
  type ArtifactActor,
  type ArtifactDeps,
  cancelFileUpload,
  createFileArtifact,
  filePartSlot,
  finishFileUpload,
  getFileUpload,
  hashStoredFile,
  putFilePart,
  setOrgLimits,
  signFileParts,
  startFileUpload,
  sweepFileUploads,
} from "../src";
import { videoSizeIn } from "../src/image-size";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const MIB = 1024 * 1024;
const MAX = 10 * 1024 * MIB;
const deps = (): ArtifactDeps => ({ ...f.artifactDeps, maxFileBytes: MAX });
const person = (): ArtifactActor => ({ type: "person", userId: f.owner.id });
const mine = () => ({ userId: f.owner.id });
const rows = () => f.db.select().from(schema.fileUploads);
const versionOf = async (id: string) => {
  const [v] = await f.db.select().from(schema.artifactVersions).where(eq(schema.artifactVersions.artifactId, id));
  return v;
};

/** 17 MiB: two whole parts and one of 1 MiB, every byte telling where it is. */
const big = new Uint8Array(17 * MIB).map((_, i) => (i * 31 + (i >> 16)) & 0xff);
const partOf = (bytes: Uint8Array, n: number) => bytes.subarray((n - 1) * UPLOAD_PART_BYTES, n * UPLOAD_PART_BYTES);
const start = (input: Partial<Parameters<typeof startFileUpload>[4]> = {}, d = deps()) =>
  startFileUpload(d, person(), mine(), f.org.id, {
    name: "filme.bin",
    size: big.length,
    channelId: f.general.id,
    ...input,
  });
const put = async (id: string, n: number, bytes: Uint8Array = partOf(big, n), d = deps()) =>
  putFilePart(d, await filePartSlot(d, mine(), f.org.id, id, n), bytes);
const finish = (id: string, d = deps()) => finishFileUpload(d, person(), mine(), f.org.id, id);
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code,
  );

test("parts of 8 MiB, bigger only where a bucket's 10,000 parts wouldn't hold the file", () => {
  expect(uploadPartBytes(1)).toBe(8 * MIB);
  expect(uploadPartBytes(MAX)).toBe(8 * MIB);
  const huge = 100 * 1024 * MIB;
  expect(uploadPartBytes(huge)).toBe(11 * MIB);
  expect(Math.ceil(huge / uploadPartBytes(huge))).toBeLessThanOrEqual(10_000);
});

describe("a file in parts", () => {
  test("arrives in any order, cut and gone on with, and is the file it was", async () => {
    f = await setup();
    const up = await start();
    expect(up).toMatchObject({ parts: 3, partSize: UPLOAD_PART_BYTES, received: [], direct: false });
    // No bucket here: the parts come through the server.
    expect(await signFileParts(deps(), mine(), f.org.id, up.id, [1])).toBeNull();

    await put(up.id, 3);
    await put(up.id, 1);
    expect(await codeOf(finish(up.id))).toBe("upload.incomplete");
    expect((await getFileUpload(deps(), mine(), f.org.id, up.id)).received).toEqual([1, 3]);
    await put(up.id, 2);

    const file = await finish(up.id);
    expect(file).toMatchObject({ title: "filme.bin", channelId: f.general.id, shownVersion: 1 });
    expect(file.content).toMatchObject({ kind: "file", name: "filme.bin", size: big.length });
    const v = await versionOf(file.id);
    expect(Buffer.compare((await f.platformBlobs.get(v?.blobKey ?? ""))?.body ?? new Uint8Array(), big)).toBe(0);

    // The answer was lost: asked again, the same file, not another.
    expect((await finish(up.id)).id).toBe(file.id);
    expect(await f.db.select().from(schema.artifacts).where(eq(schema.artifacts.id, file.id))).toHaveLength(1);
    expect(await codeOf(put(up.id, 1))).toBe("upload.closed");

    // Its hash comes after, read from the store.
    expect(v?.sha256).toBe("");
    await hashStoredFile(deps(), file.id, 1);
    expect((await versionOf(file.id))?.sha256).toBe(new Bun.CryptoHasher("sha256").update(big).digest("hex"));
  });

  test("hashing a large file lets the server go on with everything else", async () => {
    f = await setup();
    const up = await start();
    for (let n = 1; n <= up.parts; n++) await put(up.id, n);
    const file = await finish(up.id);
    // A store that answers at once, as a disk does: chunks with no wait between them.
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const stream = async () =>
      new ReadableStream<Uint8Array>(
        { pull: (c) => (++sent > 64 ? c.close() : c.enqueue(chunk)) },
        { highWaterMark: 0 },
      );
    const blobs = singleStoreResolver({ ...f.platformBlobs, stream });
    let turns = 0;
    let done = false;
    const others = (async () => {
      while (!done) {
        await new Promise((go) => setImmediate(go));
        turns++;
      }
    })();
    await hashStoredFile({ db: f.db, blobs }, file.id, 1);
    const during = turns;
    done = true;
    await others;
    expect(during).toBeGreaterThanOrEqual(16);
  });

  test("a part of another size, or one the file doesn't have, is refused", async () => {
    f = await setup();
    const up = await start();
    expect(await codeOf(put(up.id, 1, new Uint8Array(10)))).toBe("upload.part_size");
    expect(await codeOf(put(up.id, 4))).toBe("upload.no_such_part");
    expect(await codeOf(put(up.id, 0))).toBe("upload.no_such_part");
  });

  test("two finishes at once make one file", async () => {
    f = await setup();
    const up = await start();
    for (const n of [1, 2, 3]) await put(up.id, n);
    const both = await Promise.allSettled([finish(up.id), finish(up.id)]);
    const made = both.flatMap((r) => (r.status === "fulfilled" ? [r.value.id] : []));
    expect(new Set(made).size).toBe(1);
    for (const r of both) if (r.status === "rejected") expect(r.reason.code).toBe("upload.finishing");
    expect((await finish(up.id)).id).toBe(made[0] ?? "");
  });

  test("a finish cut short after the store had it whole goes on from there", async () => {
    f = await setup();
    const up = await start();
    for (const n of [1, 2, 3]) await put(up.id, n);
    const [row] = await rows();
    // The process ended while finishing: the store's part done, the lease of a dead request still on the row.
    const store = f.platformBlobs;
    const at = { key: row?.blobKey ?? "", id: row?.storeUploadId ?? "", partSize: UPLOAD_PART_BYTES };
    await store.parts.complete(at, await store.parts.list(at));
    await f.db.update(schema.fileUploads).set({ finishingAt: new Date() });
    expect(await codeOf(finish(up.id))).toBe("upload.finishing");
    await f.db.update(schema.fileUploads).set({ finishingAt: new Date(Date.now() - 10 * 60_000) });
    expect((await finish(up.id)).content).toMatchObject({ size: big.length });
  });

  test("a new version of a file; a picture keeps none, said before a byte is sent", async () => {
    f = await setup();
    const made = await createFileArtifact(deps(), person(), f.org.id, {
      title: "Base",
      name: "base.bin",
      bytes: new Uint8Array([1]),
    });
    const up = await start({ name: "base.bin", artifactId: made.id, channelId: null, note: "maior" });
    for (const n of [1, 2, 3]) await put(up.id, n);
    expect(await finish(up.id)).toMatchObject({ id: made.id, title: "Base", shownVersion: 2 });

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const shot = await createFileArtifact(deps(), person(), f.org.id, { title: "x", name: "x.png", bytes: png });
    expect(await codeOf(start({ artifactId: shot.id }))).toBe("artifact.not_versioned");
  });

  test("a small text file sent in parts still shows its words", async () => {
    f = await setup();
    const words = new TextEncoder().encode("olá, mundo");
    const up = await start({ name: "nota.txt", size: words.length });
    await put(up.id, 1, words);
    expect((await finish(up.id)).content).toMatchObject({ text: "olá, mundo", size: words.length });
  });
});

describe("who and how much", () => {
  test("only who started it goes on with it, while they are in the workspace", async () => {
    f = await setup();
    const up = await start();
    const other = { userId: "someone-else" };
    expect(await codeOf(getFileUpload(deps(), other, f.org.id, up.id))).toBe("upload.not_found");
    expect(await codeOf(cancelFileUpload(deps(), other, f.org.id, up.id))).toBe("upload.not_found");
    expect(await codeOf(start({ channelId: crypto.randomUUID() }))).toBe("not_found");
  });

  test("over the server's limit is refused, and a limit under one request's holds there too", async () => {
    f = await setup();
    expect(await codeOf(start({ size: MAX + 1 }))).toBe("artifact.file_too_large");
    expect((await start({ size: MAX })).parts).toBe(1280);
    const small = { ...deps(), maxFileBytes: MIB };
    const over = { title: "x", name: "x.bin", bytes: new Uint8Array(MIB + 1) };
    expect(await codeOf(createFileArtifact(small, person(), f.org.id, over))).toBe("artifact.file_too_large");
  });

  test("an upload's room is taken from its start, and comes back when it is given up", async () => {
    f = await setup();
    const none = { members: null, membersMax: null, payerUserId: null, platformUsdPerMonth: null };
    await setOrgLimits(f.db, f.org.id, { ...none, storageBytes: 40 * MIB, uploadBytesPerDay: null });
    const [a, b, c] = await Promise.allSettled([start(), start(), start()]);
    const open = [a, b, c].flatMap((r) => (r?.status === "fulfilled" ? [r.value] : []));
    expect(open).toHaveLength(2);
    const first = open[0]?.id ?? "";
    await put(first, 1);
    await cancelFileUpload(deps(), mine(), f.org.id, first);
    expect(await rows()).toHaveLength(1);
    await start();
    expect(await codeOf(start())).toBe("storage.full");
  });

  test("an abandoned upload goes with its parts after a day; one still being sent stays", async () => {
    f = await setup();
    const left = await start();
    await put(left.id, 1);
    const [row] = await rows();
    const tomorrow = new Date(Date.now() + 25 * 60 * 60_000);
    expect(await sweepFileUploads(deps())).toEqual({ dropped: 0, failed: 0 });
    expect(await sweepFileUploads(deps(), tomorrow)).toEqual({ dropped: 1, failed: 0 });
    expect(await rows()).toEqual([]);
    const at = { key: row?.blobKey ?? "", id: row?.storeUploadId ?? "", partSize: UPLOAD_PART_BYTES };
    await expect(f.platformBlobs.parts.list(at)).rejects.toMatchObject({ code: "not_found" });
  });

  test("a finished one's row goes after a day and its file stays", async () => {
    f = await setup();
    const words = new TextEncoder().encode("fica");
    const up = await start({ name: "fica.txt", size: words.length });
    await put(up.id, 1, words);
    const file = await finish(up.id);
    await sweepFileUploads(deps(), new Date(Date.now() + 25 * 60 * 60_000));
    expect(await rows()).toEqual([]);
    expect(await f.platformBlobs.get((await versionOf(file.id))?.blobKey ?? "")).not.toBeNull();
  });
});

/** Files in a bucket; while `down`, it answers 503 to whoever asks for an object. */
function withBucket() {
  const account = { region: "auto", accessKeyId: "AK", secretAccessKey: "SK" };
  const s3 = createFakeS3({ host: "s3.example.com", buckets: ["files"], ...account });
  const settings = { endpoint: "https://s3.example.com", bucket: "files", pathStyle: false, ...account };
  const state = { down: false };
  const fetch: typeof s3.fetch = async (url, init) =>
    state.down && !new URL(url).searchParams.has("uploadId") && init.method !== "DELETE"
      ? new Response(null, { status: 503 })
      : s3.fetch(url, init);
  const store = createS3BlobStore(settings, { fetch, retryMs: [] });
  return { s3, state, store, d: { ...deps(), blobs: singleStoreResolver(store) } };
}

describe("a bucket's finish cut short after the parts were joined", () => {
  const joined = async () => {
    f = await setup();
    const bucket = withBucket();
    const words = new TextEncoder().encode("inteiro");
    const up = await start({ name: "nota.txt", size: words.length }, bucket.d);
    await put(up.id, 1, words, bucket.d);
    const [row] = await rows();
    const key = row?.blobKey ?? "";
    const at = { key, id: row?.storeUploadId ?? "", partSize: UPLOAD_PART_BYTES };
    // The process ended here: the bucket has the object, and the row still says `open`.
    await bucket.store.parts.complete(at, await bucket.store.parts.list(at));
    return { ...bucket, id: up.id, key, objects: bucket.s3.buckets.get("files") };
  };

  test("goes on from the object, and a bucket that can't answer meanwhile costs nothing", async () => {
    const { d, id, key, objects, state } = await joined();
    state.down = true;
    await expect(finish(id, d)).rejects.toMatchObject({ name: "StorageError" });
    expect(objects?.has(key)).toBe(true);
    expect(await rows()).toHaveLength(1);
    state.down = false;
    expect((await finish(id, d)).content).toMatchObject({ text: "inteiro" });
  });

  test("says every part came to an app that goes on with it", async () => {
    const { d, id, key, objects, state } = await joined();
    const received = () => getFileUpload(d, mine(), f.org.id, id).then((up) => up.received);
    expect(await received()).toEqual([1]);
    state.down = true;
    await expect(received()).rejects.toMatchObject({ name: "StorageError" });
    state.down = false;
    // Neither the parts nor the object: the app is told to start again.
    objects?.delete(key);
    expect(await codeOf(received())).toBe("upload.not_found");
  });

  test("is given up only when the object isn't there either", async () => {
    const { d, id, key, objects } = await joined();
    objects?.delete(key);
    expect(await codeOf(finish(id, d))).toBe("upload.not_found");
    expect(await rows()).toEqual([]);
  });

  test("leaves no object behind when nobody comes back to it", async () => {
    const { d, key, objects } = await joined();
    await sweepFileUploads(d, new Date(Date.now() + 25 * 60 * 60_000));
    expect(await rows()).toEqual([]);
    expect(objects?.has(key)).toBe(false);
  });
});

test("a finish refused after its file was made leaves the file's bytes", async () => {
  f = await setup();
  const words = new TextEncoder().encode("fica");
  const up = await start({ name: "fica.txt", size: words.length });
  await put(up.id, 1, words);
  const file = await finish(up.id);
  // The process ended before the row said so, and the file went to the trash meanwhile.
  await f.db.update(schema.fileUploads).set({ status: "stored", version: null });
  await f.db.update(schema.artifacts).set({ deletedAt: new Date() }).where(eq(schema.artifacts.id, file.id));
  expect(await codeOf(finish(up.id))).toBe("not_found");
  expect(await f.platformBlobs.get((await versionOf(file.id))?.blobKey ?? "")).not.toBeNull();
});

test("a finish that takes longer than its lease keeps it", async () => {
  f = await setup();
  const up = await start({ size: 1 });
  await put(up.id, 1, new Uint8Array(1));
  const { parts } = f.platformBlobs;
  let joining = () => {};
  let join = () => {};
  const began = new Promise<void>((go) => {
    joining = go;
  });
  const slow = new Promise<void>((go) => {
    join = go;
  });
  const complete: typeof parts.complete = async (upload, list) => {
    joining();
    await slow;
    await parts.complete(upload, list);
  };
  const d = { ...deps(), blobs: singleStoreResolver({ ...f.platformBlobs, parts: { ...parts, complete } }) };
  const ticks: (() => void)[] = [];
  const timer = spyOn(globalThis, "setInterval").mockImplementation(((go: () => void) => {
    ticks.push(go);
    return 0;
  }) as unknown as typeof setInterval);
  const first = finish(up.id, d);
  try {
    await began;
  } finally {
    timer.mockRestore();
  }
  // The bucket takes longer than the lease, and the finish renews it meanwhile.
  await f.db.update(schema.fileUploads).set({ finishingAt: new Date(Date.now() - 10 * 60_000) });
  for (const tick of ticks) tick();
  expect(await codeOf(finish(up.id))).toBe("upload.finishing");
  join();
  expect((await first).shownVersion).toBe(1);
});

test("with a bucket, the parts go straight to it by signed links and never through the server", async () => {
  f = await setup();
  const { s3, d } = withBucket();
  const up = await start({}, d);
  expect(up.direct).toBe(true);
  const links = (await signFileParts(d, mine(), f.org.id, up.id, [1, 2])) ?? [];
  for (const { number, url } of links) await s3.fetch(url, { method: "PUT", body: partOf(big, number) });
  // A browser that can't reach the bucket sends one through the server: both kinds make one file.
  await put(up.id, 3, partOf(big, 3), d);
  const file = await finish(up.id, d);
  const stored = s3.buckets.get("files")?.get((await versionOf(file.id))?.blobKey ?? "");
  expect(Buffer.compare(stored?.body ?? new Uint8Array(), big)).toBe(0);
});

test("a video whose size is written after all its film is measured in a few short reads", async () => {
  const box = (type: string, ...inside: Uint8Array[]) => {
    const size = 8 + inside.reduce((n, b) => n + b.length, 0);
    const head = new Uint8Array(8);
    new DataView(head.buffer).setUint32(0, size);
    head.set(new TextEncoder().encode(type), 4);
    return new Uint8Array(Buffer.concat([head, ...inside]));
  };
  const tkhd = new Uint8Array(84);
  const view = new DataView(tkhd.buffer);
  view.setInt32(40, 65536);
  view.setInt32(56, 65536);
  view.setUint32(76, 1920 * 65536);
  view.setUint32(80, 1080 * 65536);
  const film = new Uint8Array(3 * MIB);
  const mp4 = Buffer.concat([
    box("ftyp", new Uint8Array(16)),
    box("mdat", film),
    box("moov", box("trak", box("tkhd", tkhd))),
  ]);
  let read = 0;
  const size = await videoSizeIn(async (from, to) => {
    read += to - from + 1;
    return new Uint8Array(mp4.subarray(from, to + 1));
  }, mp4.length);
  expect(size).toEqual({ width: 1920, height: 1080 });
  expect(read).toBeLessThan(1000);
  expect(await videoSizeIn(async () => new Uint8Array(16), 100)).toBeNull();
});
