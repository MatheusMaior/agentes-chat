import { afterEach, beforeEach, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiskBlobStore } from "../src";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "agentes-blobs-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const bytes = (s: string) => new TextEncoder().encode(s);

test("files live at their key with their content type; listed by prefix; deleted", async () => {
  const store = createDiskBlobStore(dir);
  await store.put("orgs/o1/artifacts/a1/v1", bytes("%PDF"), { contentType: "application/pdf" });
  await store.put("orgs/o1/artifacts/a1/v2", bytes("v2"), { contentType: "text/plain" });
  await store.put("avatars/u1/abc.png", bytes("png"), { contentType: "image/png" });

  expect(await store.get("orgs/o1/artifacts/a1/v1")).toEqual({ body: bytes("%PDF"), contentType: "application/pdf" });
  // A plain file on disk, as uploaded (backups, inspection), readable by the server's user alone.
  expect(await readFile(join(dir, "orgs/o1/artifacts/a1/v1"), "utf8")).toBe("%PDF");
  const mode = async (path: string) => (await stat(join(dir, path))).mode & 0o777;
  expect(await mode("orgs")).toBe(0o700);
  expect(await mode("orgs/o1/artifacts/a1")).toBe(0o700);
  expect(await mode("orgs/o1/artifacts/a1/v1")).toBe(0o600);
  expect(await mode("orgs/o1/artifacts/a1/v1.type")).toBe(0o600);
  expect(await store.get("orgs/o1/artifacts/a1/v9")).toBeNull();
  expect(await store.signedUrl("avatars/u1/abc.png", { expiresInSeconds: 60 })).toBeNull();

  expect(await store.list("orgs/o1/")).toEqual(["orgs/o1/artifacts/a1/v1", "orgs/o1/artifacts/a1/v2"]);
  expect(await store.list("orgs/o1/artifacts/a1/v1")).toEqual(["orgs/o1/artifacts/a1/v1"]);
  expect(await store.list("orgs/o1/", 1)).toEqual(["orgs/o1/artifacts/a1/v1"]);
  expect(await store.list("orgs/nobody/")).toEqual([]);

  await store.delete("orgs/o1/artifacts/a1/v1");
  await store.delete("orgs/o1/artifacts/a1/v1");
  expect(await store.get("orgs/o1/artifacts/a1/v1")).toBeNull();
  expect(await store.list("")).toEqual(["avatars/u1/abc.png", "orgs/o1/artifacts/a1/v2"]);
});

test("a folder goes whole, folders inside it too, and only when the prefix names it as written", async () => {
  const store = createDiskBlobStore(dir);
  await store.put("orgs/o1/skills/s1/v1/clientes/acme/notes.md", bytes("x"), { contentType: "text/markdown" });
  await store.put("orgs/o2/artifacts/a1/v1", bytes("y"), { contentType: "text/plain" });
  // Each would reach past one folder (or name none).
  for (const prefix of ["orgs//", "orgs/o2/../", "orgs/o1", "", "../"]) {
    await expect(store.deletePrefix?.(prefix)).rejects.toThrow();
  }
  await store.deletePrefix?.("orgs/o1/");
  await store.deletePrefix?.("orgs/o1/");
  expect(await readdir(join(dir, "orgs"))).toEqual(["o2"]);
});

test("a key never reaches outside the folder", async () => {
  const store = createDiskBlobStore(join(dir, "files"));
  for (const key of ["../outside", "orgs/o1/../../../outside", "/etc/passwd", ""]) {
    await expect(store.put(key, bytes("x"), { contentType: "text/plain" })).rejects.toThrow();
    await expect(store.get(key)).rejects.toThrow();
    await expect(store.delete(key)).rejects.toThrow();
  }
  expect(await readdir(dir)).toEqual([]);
});

test("streamed: the file as it is read; nothing for a missing key", async () => {
  const store = createDiskBlobStore(dir);
  await store.put("orgs/o1/big", bytes("all of it"), { contentType: "application/zip" });
  expect(await new Response(await store.stream?.("orgs/o1/big")).text()).toBe("all of it");
  expect(await store.stream?.("orgs/o1/gone")).toBeNull();
  expect(store.stream?.("../outside")).rejects.toThrow("outside the files folder");
});

test("a range streams only its part, both ends included", async () => {
  const store = createDiskBlobStore(dir);
  await store.put("orgs/o1/clip", bytes("0123456789"), { contentType: "video/mp4" });
  expect(await new Response(await store.stream?.("orgs/o1/clip", { start: 2, end: 5 })).text()).toBe("2345");
  expect(await new Response(await store.stream?.("orgs/o1/clip", { start: 9, end: 9 })).text()).toBe("9");
  expect(await store.stream?.("orgs/o1/gone", { start: 0, end: 1 })).toBeNull();
});

test("saving again swaps the file whole: whoever has the old one open still reads all of it", async () => {
  const store = createDiskBlobStore(dir);
  await store.put("orgs/o1/doc", bytes("the old file"), { contentType: "text/plain" });
  const old = await open(join(dir, "orgs/o1/doc"));
  try {
    await store.put("orgs/o1/doc", bytes("new"), { contentType: "text/markdown" });
    expect(await old.readFile("utf8")).toBe("the old file");
  } finally {
    await old.close();
  }
  expect(await store.get("orgs/o1/doc")).toEqual({ body: bytes("new"), contentType: "text/markdown" });
  expect((await stat(join(dir, ".tmp"))).mode & 0o777).toBe(0o700);
  expect(await readdir(join(dir, ".tmp"))).toEqual([]);
});

test("a save that fails leaves nothing at its key, nor a temporary file", async () => {
  const store = createDiskBlobStore(dir);
  // A folder where the content type goes.
  await mkdir(join(dir, "orgs/o1/doc.type"), { recursive: true });
  await expect(store.put("orgs/o1/doc", bytes("x"), { contentType: "text/plain" })).rejects.toThrow();
  expect(await store.stream?.("orgs/o1/doc")).toBeNull();
  expect(await readdir(join(dir, ".tmp"))).toEqual([]);
});

test("what a stopped server left half saved is never listed, and goes once it is an hour old", async () => {
  await mkdir(join(dir, ".tmp"));
  const hoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
  for (const name of ["left", "left.type", "saving"]) await writeFile(join(dir, ".tmp", name), "half");
  for (const name of ["left", "left.type"]) await utimes(join(dir, ".tmp", name), hoursAgo, hoursAgo);
  const store = createDiskBlobStore(dir);
  expect(await store.list("orgs/")).toEqual([]);
  await store.put("orgs/o1/doc", bytes("x"), { contentType: "text/plain" });
  // Another server may still be writing the recent one.
  expect(await readdir(join(dir, ".tmp"))).toEqual(["saving"]);
  expect(await store.list("")).toEqual(["orgs/o1/doc"]);
});

const otherDisk = "/dev/shm";
const device = (path: string) => statSync(path, { throwIfNoEntry: false })?.dev;
test.skipIf(!device(otherDisk) || device(otherDisk) === device(tmpdir()))(
  "a folder inside that is on another disk still takes files",
  async () => {
    const elsewhere = await mkdtemp(join(otherDisk, "agentes-blobs-"));
    try {
      await symlink(elsewhere, join(dir, "orgs"));
      const store = createDiskBlobStore(dir);
      await store.put("orgs/o1/doc", bytes("x"), { contentType: "text/plain" });
      expect(await store.get("orgs/o1/doc")).toEqual({ body: bytes("x"), contentType: "text/plain" });
      expect((await stat(join(elsewhere, "o1/doc"))).mode & 0o777).toBe(0o600);
      expect(await readdir(join(dir, ".tmp"))).toEqual([]);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  },
);
