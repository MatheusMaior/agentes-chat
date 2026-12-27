import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  createArtifact,
  createChannel,
  createFileArtifact,
  createFolder,
  DRIVE_ZIP_LIMITS,
  deleteArtifact,
  driveZip,
  inflateZipEntry,
  listZip,
  NotFoundError,
  renameArtifact,
  zipStream,
} from "../src";
import { addMember, addUser, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const me = () => ({ type: "person" as const, userId: f.owner.id });
const folder = async (name: string, parentId: string | null = null) =>
  (await createFolder(f.artifactDeps, me(), f.org.id, { name, parentId })).id;
const file = (name: string, text: string, folderId: string | null, channelId: string | null = null) =>
  createFileArtifact(f.artifactDeps, me(), f.org.id, {
    name,
    title: name,
    bytes: new TextEncoder().encode(text),
    folderId,
    channelId,
  });
/** The zip of what is picked, its uploads read back; made files (Word…) by their name alone. */
async function unzipped(picked: { files?: string[]; folders?: string[] }, userId = f.owner.id) {
  const made = await driveZip(f.artifactDeps, userId, f.org.id, { files: [], folders: [], ...picked });
  const zip = new Uint8Array(await new Response(zipStream(made.entries())).arrayBuffer());
  return {
    raw: new TextDecoder("latin1").decode(zip),
    name: made.name,
    files: made.files,
    bytes: made.bytes,
    paths: listZip(zip).map((e) => e.path),
    text: (path: string) => {
      const entry = listZip(zip).find((e) => e.path === path);
      return entry && new TextDecoder().decode(inflateZipEntry(zip, entry));
    },
  };
}

describe("driveZip", () => {
  test("a folder comes with the folders inside it, under its own name, each file as it downloads alone", async () => {
    f = await setup();
    const reports = await folder("Reports");
    const year = await folder("2026", reports);
    await folder("Empty", reports);
    await file("sales.csv", "a,b", year);
    await file("notes.txt", "hello", reports);
    await file("outside.txt", "no", null);
    const at = (title: string, content: Parameters<typeof createArtifact>[3]["content"]) =>
      createArtifact(f.artifactDeps, me(), f.org.id, { title, folderId: reports, content });
    await at("Plano: março", { kind: "document", markdown: "# Oi" });
    await at("Totals", { kind: "table", columns: ["Region"], rows: [["South"]] });

    const zip = await unzipped({ folders: [reports] });
    expect(zip.name).toBe("Reports.zip");
    expect(zip.files).toBe(4);
    expect(zip.bytes).toBeGreaterThan(8);
    expect(zip.paths.sort()).toEqual([
      "Reports/2026/sales.csv",
      "Reports/Plano- março.docx",
      "Reports/Totals.csv",
      "Reports/notes.txt",
    ]);
    expect(zip.raw).toContain("Reports/Empty/");
    expect(zip.text("Reports/2026/sales.csv")).toBe("a,b");
    expect(zip.text("Reports/Totals.csv")).toContain("South");
  });

  test("a selection keeps its folders beside its files, holds nothing twice, and tells equal names apart", async () => {
    f = await setup();
    const outer = await folder("Outer");
    const inner = await folder("Inner", outer);
    const deep = await file("deep.txt", "deep", inner);
    const one = await file("Same.txt", "1", null);
    const two = await file("same.txt", "2", null);
    const renamed = await file("original.txt", "r", null);
    await renameArtifact(f.artifactDeps, me(), f.org.id, renamed.id, "Final");

    const zip = await unzipped({ folders: [inner, outer], files: [deep.id, one.id, two.id, renamed.id] });
    expect(zip.name).toMatch(/^agentes-chat-files-\d{4}-\d\d-\d\d\.zip$/);
    expect(zip.paths.map((p) => p.toLowerCase()).sort()).toEqual([
      "final.txt",
      "outer/inner/deep.txt",
      "same (2).txt",
      "same.txt",
    ]);
  });

  test("only what the person sees goes in, and what is in the trash or gone from storage stays out", async () => {
    f = await setup();
    const bob = await addMember(f.db, f.org.id, "member", "bob");
    const shared = await folder("Shared");
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "secret", visibility: "private" });
    const hidden = await file("private.txt", "secret", shared, secret.id);
    await file("open.txt", "open", shared);
    const trashed = await file("old.txt", "old", shared);
    await deleteArtifact(f.artifactDeps, me(), f.org.id, trashed.id);
    const lost = await file("lost.txt", "lost", shared);
    const [v] = await f.db
      .select()
      .from(schema.artifactVersions)
      .where(eq(schema.artifactVersions.artifactId, lost.id));
    await (await f.artifactDeps.blobs.forConfig(f.org.id, null)).delete(v?.blobKey ?? "");

    expect((await unzipped({ folders: [shared], files: [hidden.id] })).paths).toEqual([
      "Shared/open.txt",
      "Shared/private.txt",
    ]);
    expect((await unzipped({ folders: [shared], files: [hidden.id] }, bob.id)).paths).toEqual(["Shared/open.txt"]);
    await expect(unzipped({ files: [hidden.id] }, bob.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(unzipped({})).rejects.toBeInstanceOf(NotFoundError);
    await expect(unzipped({ folders: [shared] }, (await addUser(f.db, "stranger")).id)).rejects.toThrow();
  });

  test("a file no longer theirs when the archive reaches it is left out", async () => {
    f = await setup();
    const bob = await addMember(f.db, f.org.id, "member", "bob");
    const a = await file("a.txt", "a", null);
    const b = await file("b.txt", "b", null);
    const made = await driveZip(f.artifactDeps, bob.id, f.org.id, { files: [a.id, b.id], folders: [] });
    await f.db.update(schema.artifacts).set({ share: "conversation" }).where(eq(schema.artifacts.id, b.id));
    const zip = new Uint8Array(await new Response(zipStream(made.entries())).arrayBuffer());
    expect(listZip(zip).map((e) => e.path)).toEqual(["a.txt"]);
  });

  test("names a computer can't have are changed", async () => {
    f = await setup();
    const files = [await file("CON.txt", "c", null), await file("report.", "r", null)];
    expect((await unzipped({ files: files.map((a) => a.id) })).paths).toEqual(["CON-.txt", "report"]);
  });

  test("folders nested past the path a computer can extract are refused; from further in, they download", async () => {
    f = await setup();
    const chain: string[] = [];
    for (let i = 0; i < 7; i++) chain.push(await folder(String(i).repeat(100), chain.at(-1) ?? null));
    const [top = "", inner = ""] = chain;
    await file("deep.txt", "deep", chain.at(-1) ?? null);
    await expect(unzipped({ folders: [top] })).rejects.toMatchObject({ code: "drive.zip_too_big" });
    expect((await unzipped({ folders: [inner] })).paths).toEqual([
      `${[1, 2, 3, 4, 5, 6].map((n) => String(n).repeat(100)).join("/")}/deep.txt`,
    ]);
  });

  test("a live file's pictures count toward the size", async () => {
    f = await setup();
    const doc = await createArtifact(f.artifactDeps, me(), f.org.id, {
      title: "Plan",
      content: { kind: "document", markdown: "Hi" },
    });
    const before = (await unzipped({ files: [doc.id] })).bytes;
    const picture = { orgId: f.org.id, artifactId: doc.id, contentType: "image/png", sha256: "x", source: "upload" };
    await f.db.insert(schema.liveAssets).values([
      { ...picture, blobKey: "one", size: 700 },
      { ...picture, blobKey: "two", size: 300 },
    ]);
    expect((await unzipped({ files: [doc.id] })).bytes).toBe(before + 1000);
    await f.db.update(schema.liveAssets).set({ size: DRIVE_ZIP_LIMITS.bytes / 2 });
    await expect(unzipped({ files: [doc.id] })).rejects.toMatchObject({ code: "drive.zip_too_big" });
  });

  test("more than one download may hold is refused, by its size and by its count", async () => {
    f = await setup();
    const a = await file("a.txt", "a", null);
    const b = await file("b.txt", "b", null);
    const limits = { ...DRIVE_ZIP_LIMITS };
    const tooBig = { code: "drive.zip_too_big" };
    try {
      DRIVE_ZIP_LIMITS.files = 1;
      await expect(unzipped({ files: [a.id, b.id] })).rejects.toMatchObject(tooBig);
      expect((await unzipped({ files: [a.id] })).paths).toEqual(["a.txt"]);
    } finally {
      Object.assign(DRIVE_ZIP_LIMITS, limits);
    }
    await f.db
      .update(schema.artifactVersions)
      .set({ size: limits.bytes })
      .where(eq(schema.artifactVersions.artifactId, a.id));
    await expect(unzipped({ files: [a.id, b.id] })).rejects.toMatchObject(tooBig);
  });
});
