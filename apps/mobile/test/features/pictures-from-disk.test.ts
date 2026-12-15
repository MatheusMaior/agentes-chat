import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { makesSmall, messagePicture, tileKey, tileWidthFor, viewerVersion } from "../../src/features/files/logic";
import { sentMedia } from "../../src/features/files/sent-media";

test("the local original is only for the uploading account, workspace and version", () => {
  let place = "one";
  const sent = sentMedia(() => place, 2);
  sent.remember("team", "file", "first", 1);
  expect(sent.get("team", "file", 1)).toBe("first");
  expect(sent.get("team", "file")).toBeUndefined();
  expect(sent.get("team", "file", 2)).toBeUndefined();
  expect(sent.get("other", "file", 1)).toBeUndefined();
  place = "two";
  expect(sent.get("team", "file", 1)).toBeUndefined();
  place = "one";
  sent.remember("team", "file", "replacement", 1);
  sent.forget("team", "file", "first", 1);
  expect(sent.get("team", "file", 1)).toBe("replacement");
  sent.remember("team", "local-photo", "draft");
  expect(sent.get("team", "local-photo")).toBe("draft");
  sent.remember("team", "next", "next", 1);
  expect(sent.get("team", "file", 1)).toBeUndefined();
  sent.forget("team", "next", "next", 1);
  expect(sent.get("team", "next", 1)).toBeUndefined();
});

test("album thumbnails wait for a revision and open the same bytes in the lightbox", () => {
  const file = { id: "a", title: "photo.jpg" };
  const detail = {
    kind: "file" as const,
    title: file.title,
    content: { kind: "file" as const, name: file.title, contentType: "image/jpeg", size: 10, sha256: "x" },
    version: 3,
    shownVersion: 3,
  };
  expect(messagePicture(file).id).toBeNull();
  const opens = { ...file, detail, version: detail.shownVersion };
  expect(messagePicture(opens)).toEqual({ id: file.id, version: 3, small: true });
  expect(viewerVersion(opens)).toBe(messagePicture(opens).version);
  const changed = { ...detail, version: 4, shownVersion: 4, content: { ...detail.content, contentType: "image/gif" } };
  expect(messagePicture({ ...file, detail: changed })).toEqual({ id: file.id, version: 4, small: false });
  expect(messagePicture(opens).version).toBe(3);
});

const src = (f: string) => readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8").replace(/\s+/g, " ");

test("a picture already in the phone's image cache is drawn from there, with no request for a link", () => {
  const source = src("features/files/source.ts");
  expect(source).toContain("const askServer = Boolean(id) && (local || fromServer || (disk.isFetched && !disk.data));");
  expect(source).toContain("const link = useRemoteFile(orgId, askServer ? id : null, version);");
  expect(source).toContain("await Image.getCachePathAsync(key)");
  // A copy the system removed meanwhile: the link, as before (true: the viewer waits for it instead of failing).
  expect(source).toContain("if (cached) { setFromServer(true); return true; } setFailed(true); return false; },");
});

test("every picture tile reads the server's small copy at its pixels, the whole file only when there is none", () => {
  for (const file of [
    "features/files/MessageFiles.tsx",
    "features/files/AttachmentTile.tsx",
    "features/drive/DriveCard.tsx",
  ]) {
    const tile = src(file);
    expect({ file, small: tile.includes("useTilePicture(") }).toEqual({ file, small: true });
    // No link and no look at the disk for a tile: its small copy has an address of its own.
    expect({ file, whole: tile.includes("usePicture(") || tile.includes("useRemoteFile(orgId, near") }).toEqual({
      file,
      whole: false,
    });
  }
  const source = src("features/files/source.ts");
  // Straight from its address with the session, under its own entry: no link asked for, no disk look first.
  expect(source).toContain("uri: api.artifacts.thumbUrl(orgId, id, { version, width }),");
  expect(source).toContain("headers: appHeaders(cookie),");
  expect(source).toContain("cacheKey: tileKey(id, version, width),");
  // The whole file for one just sent from this phone, one the server doesn't make small, or whose small copy failed.
  expect(source).toContain(
    "const thumb = id !== null && version !== undefined && tile.small && !whole && !localCopies.get(orgId, id, version);",
  );
  expect(source).toContain("const picture = usePicture(orgId, thumb ? null : id, version);");
  expect(source).toContain("onError: () => { setWhole(true); return true; },");
  // The whole picture keeps one entry per version (the lightbox and the viewer read it).
  expect(source).toContain("export const pictureKey = (id: string, version?: number) =>");
  expect(source).toContain('export const diskUri = (path: string) => (path.startsWith("/") ?');
});

test("a tile's small copy: 480 wide while that covers its pixels, else 960, one entry per file, version and width", () => {
  // Two to a row on a 3× screen (146 points), a lone picture (up to 300 points) on 2× and 3×.
  expect(tileWidthFor(146, 3)).toBe(480);
  expect(tileWidthFor(160, 3)).toBe(480);
  expect(tileWidthFor(161, 3)).toBe(960);
  expect(tileWidthFor(300, 2)).toBe(960);
  expect(tileWidthFor(240, 2)).toBe(480);
  expect(tileKey("a1", 3, 480)).toBe("a1@3@480");
});

test("the server makes JPEG, PNG and WebP small; a GIF keeps its frames and a HEIC shows as its own file", () => {
  const file = (contentType: string, name = "x") => ({
    title: name,
    content: { kind: "file" as const, contentType, name, size: 1 },
  });
  // By its type once its details are here.
  expect(makesSmall(file("image/jpeg") as never, "x")).toBe(true);
  expect(makesSmall(file("image/png; charset=binary") as never, "x")).toBe(true);
  expect(makesSmall(file("image/webp") as never, "x")).toBe(true);
  expect(makesSmall(file("image/gif", "a.png") as never, "a.png")).toBe(false);
  expect(makesSmall(file("image/heic") as never, "x")).toBe(false);
  // An upload stored as plain bytes, or no details yet: by its name.
  expect(makesSmall(file("application/octet-stream", "print.PNG") as never, "print.PNG")).toBe(true);
  expect(makesSmall(undefined, "foto.jpeg")).toBe(true);
  expect(makesSmall(undefined, "loop.gif")).toBe(false);
  expect(makesSmall(undefined, "IMG_0001.HEIC")).toBe(false);
});

test("the lightbox and the viewer open on the tile's small copy and draw the whole picture over it", () => {
  const lightbox = src("features/lightbox/Lightbox.tsx");
  expect(lightbox).toContain("const still = video ? (handed?.frame ?? null) : (small ?? picture.source ?? null);");
  expect(lightbox).toContain("const standIn = pictureWasDrawn(small?.cacheKey);");
  expect(lightbox).toContain("standIn={standIn}");
  const viewer = src("features/files/ImageViewer.tsx");
  expect(viewer).toContain("{standIn && !whole && !video ? (");
  const zoom = src("features/files/ZoomPicture.tsx");
  // Over the small copy: no fade (it takes its place at once) and no spinner over it; a failure still says so.
  expect(zoom).toContain("transition={standIn ? 0 : pictureFade(cacheKey)}");
  expect(zoom).toContain("if (!failed && standIn) return null;");
  // Recorded once drawn, by the whole picture's entry, for the viewer opened from a tile with no lightbox.
  expect(src("features/files/source.ts")).toContain("standIns.set(pictureKey(id, version), source);");
});
