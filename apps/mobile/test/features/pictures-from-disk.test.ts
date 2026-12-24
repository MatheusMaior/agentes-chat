import { expect, test } from "bun:test";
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
