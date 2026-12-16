import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ArtifactDetail } from "@agenteschat/client";
import { filesShown, messageAlbum } from "@agenteschat/client/lib/artifacts";
import { pictureRatio } from "@agenteschat/client/lib/files";
import { CARD_H, CARD_W, capsDrop, PIC, picIn, picRadius } from "../../src/features/chat/attachment-size";
import { localRatio } from "../../src/features/files/local-files";
import {
  ALBUM_TALLEST,
  albumCounts,
  albumItemHeight,
  albumOffsets,
  albumRoute,
  BAR_TAP_MS,
  barsTookTap,
  decodeFileList,
  decodeRatios,
  driveWebUrl,
  encodeFileList,
  extensionOf,
  extLabel,
  fileFacts,
  fileInfo,
  fileRoute,
  isMediaFile,
  mediaViewOf,
  pageStep,
  photoCaption,
  resolveDownloadUrl,
  STRIP,
  safeFileName,
  shareSource,
  singleImageBox,
  singleImageHeight,
  stillAt,
  stripFrames,
  utf8Bytes,
  videoBox,
  videoClock,
  videoHeight,
  viewerControls,
  viewerHeading,
  viewerMenu,
  viewerToolbar,
  whereKnown,
  withExtension,
} from "../../src/features/files/logic";
import { albumLayout } from "../../src/features/files/mosaic";
import {
  awaySpeed,
  DISMISS_DISTANCE,
  DISMISS_MIN_SCALE,
  DISMISS_SHARE,
  doubleTapZoom,
  dragWithin,
  EDGE_RESISTANCE,
  fitted,
  maxZoom,
  PULL_PROJECTION,
  panRoom,
  pinchRest,
  pullCloses,
  pullDirection,
  pulledPlacement,
  pullProgress,
  pullProjection,
  resistedZoom,
  rubberBand,
  rubberClamp,
  unRubberBand,
  ZOOM_GIVE,
  zoomInAt,
  zoomInRect,
} from "../../src/features/files/zoom";
import { cropLine } from "../../src/ui/crop";
import { ICONS } from "../../src/ui/icons.data";
import { ownOptionsOf } from "../main-stack";
import { chatScreenSource } from "./chat-screen-source";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

type Input = Pick<ArtifactDetail, "kind" | "title" | "content">;
const upload = (name: string, contentType: string, size = 1000, text?: string): Input => ({
  kind: "file",
  title: name,
  content: { kind: "file", name, contentType, size, sha256: "x", ...(text !== undefined ? { text } : {}) },
});

test("a preview's line is cut at its box's edge, never at a whole word or with an ellipsis", () => {
  // Far wider than a card or a cell, on the side its alignment says: one line with Android's "clip" dropped the words
  // that didn't fit ("if (!" for "if (!cart.items.length)").
  expect(cropLine()).toEqual({ width: 4000, alignSelf: "flex-start", textAlign: "left" });
  expect(cropLine("c")).toEqual({ width: 4000, alignSelf: "center", textAlign: "center" });
  expect(cropLine("r")).toEqual({ width: 4000, alignSelf: "flex-end", textAlign: "right" });
  for (const file of [
    "features/drive/DriveCard.tsx",
    "features/live-files/shared/LiveCover.tsx",
    "features/live-files/spreadsheet/SheetGrid.tsx",
  ]) {
    const s = src(file);
    expect({ file, clip: s.includes('ellipsizeMode="clip"'), crop: s.includes("cropLine(") }).toEqual({
      file,
      clip: false,
      crop: true,
    });
  }
});

test("JSON media types and untyped source code reach the text viewer after richer previews", () => {
  expect(fileInfo(upload("response", "application/json")).view).toBe("text");
  expect(fileInfo(upload("catalog", "application/ld+json; charset=utf-8")).view).toBe("text");
  expect(fileInfo(upload("index.tsx", "application/octet-stream")).view).toBe("text");
  expect(fileInfo(upload("index.html", "text/html")).view).toBe("html");
  expect(fileInfo(upload("archive.py", "application/zip")).view).toBe("other");
});

describe("videos", () => {
  test("MP4 and MOV play in the app, as a video; other video types stay a card", () => {
    expect(fileInfo(upload("abertura.mp4", "video/mp4"))).toMatchObject({ view: "video", type: "video", ext: "MP4" });
    expect(fileInfo(upload("story.MOV", "video/quicktime")).view).toBe("video");
    expect(fileInfo(upload("antigo.avi", "video/x-msvideo")).view).toBe("other");
  });

  test("one box in a message whatever its shape, so nothing moves once it loads; its time as a clock", () => {
    expect(videoHeight(320)).toBe(180);
    expect(videoClock(7.9)).toBe("0:07");
    expect(videoClock(725)).toBe("12:05");
    expect(videoClock(3729)).toBe("1:02:09");
    expect(videoClock(Number.NaN)).toBe("0:00");
  });

  test("a video whose size the server read has its own shape from the first frame, an upright one narrowed to fit", () => {
    expect(videoBox(320, 16 / 9)).toEqual({ width: 320, height: 180 });
    expect(videoBox(320, 9 / 16)).toEqual({ width: 225, height: 400 });
    // Not read: the 16:9 box.
    expect(videoBox(320, undefined)).toEqual({ width: 320, height: 180 });
  });
});

describe("audio", () => {
  test("audio files play in the file screen's player; their tile stays a file card", () => {
    expect(fileInfo(upload("entrevista.mp3", "audio/mpeg"))).toMatchObject({ view: "audio", type: "file", ext: "MP3" });
    expect(fileInfo(upload("nota.m4a", "audio/x-m4a")).view).toBe("audio");
    expect(fileInfo(upload("faixa.wav", "audio/wav")).view).toBe("audio");
    expect(fileInfo(upload("midi.mid", "audio/midi")).view).toBe("other");
    // Stored as plain bytes (an agent's recording with no type given): by its name.
    expect(fileInfo(upload("entrevista.m4a", "application/octet-stream")).view).toBe("audio");
    expect(fileInfo(upload("nota.opus", "application/octet-stream")).view).toBe("audio");
    expect(fileInfo(upload("faixa.flac", "application/octet-stream")).view).toBe("audio");
  });
});

describe("file kind, tile and size", () => {
  test("raster pictures are images; SVG is not", () => {
    expect(fileInfo(upload("home.png", "image/png")).view).toBe("image");
    expect(fileInfo(upload("foto.JPG", "image/jpeg; charset=binary")).view).toBe("image");
    expect(fileInfo(upload("logo.svg", "image/svg+xml")).view).toBe("other");
    expect(fileInfo(upload("logo.svg", "image/svg+xml")).type).toBe("image");
  });

  test("PDF, Markdown and text open in the document screen; a CSV in the spreadsheet's grid (ADR 0198)", () => {
    const pdf = fileInfo(upload("Relatório.pdf", "application/pdf", 2048));
    expect(pdf).toMatchObject({ view: "pdf", type: "pdf", ext: "PDF", size: 2048, name: "Relatório.pdf" });
    expect(fileInfo(upload("notes.md", "application/octet-stream")).view).toBe("markdown");
    expect(fileInfo(upload("notes.md", "text/markdown")).type).toBe("document");
    const csv = fileInfo(upload("vendas.csv", "text/csv"));
    expect(csv).toMatchObject({ view: "sheet", type: "table", ext: "CSV" });
    expect(fileInfo(upload("log.txt", "text/plain")).type).toBe("text");
  });

  test("other files are cards with their type", () => {
    expect(fileInfo(upload("backup.zip", "application/zip"))).toMatchObject({
      view: "other",
      type: "archive",
      ext: "ZIP",
    });
    expect(fileInfo(upload("sem-extensao", "application/octet-stream"))).toMatchObject({ type: "file", ext: "" });
  });

  test("a document artifact: title with .md, size from its text", () => {
    const doc = fileInfo({
      kind: "document",
      title: "Resumo da home",
      content: { kind: "document", markdown: "Olá é" },
    });
    // A document is a live file (ADR 0200): it opens on its own screen.
    expect(doc).toMatchObject({ name: "Resumo da home.md", view: "live", type: "document", ext: "MD", size: 7 });
    const table = fileInfo({ kind: "table", title: "Vendas", content: { kind: "table", columns: [], rows: [] } });
    // An old table opens read-only in the spreadsheet's grid.
    expect(table).toMatchObject({ name: "Vendas.csv", view: "sheet", type: "table", size: null });
  });

  test("helpers", () => {
    expect(extensionOf("a.tar.GZ")).toBe("gz");
    expect(extensionOf("README")).toBe("");
    expect(extLabel("jpeg")).toBe("JPEG");
    expect(extLabel("markdown")).toBe("MARK");
    expect(withExtension("x.md", "md")).toBe("x.md");
    expect(withExtension("x", "md")).toBe("x.md");
    expect(utf8Bytes("a")).toBe(1);
    expect(utf8Bytes("ç")).toBe(2);
    expect(utf8Bytes("€")).toBe(3);
    expect(utf8Bytes("😀")).toBe(4);
  });
});

describe("pictures in a message", () => {
  test("a bubble keeps the caption below a photo or album from the phone through delivery", () => {
    const image = { title: "photo.JPG", deleted: false };
    const local = { type: "image/jpeg" };
    expect(photoCaption([], [local])).toBe(true);
    expect(photoCaption([image], [])).toBe(true);
    expect(photoCaption([{ ...image, deleted: true }], [])).toBe(false);
    expect(photoCaption([image, image], [])).toBe(true);
    expect(photoCaption([], [local, local])).toBe(true);
    expect(photoCaption([{ title: "Desk", contentType: "image/heic" }, image])).toBe(true);
    expect(photoCaption([{ title: "Patio", name: "patio.webp" }, image])).toBe(true);
    expect(photoCaption([{ ...image, contentType: "application/pdf" }, image])).toBe(false);
    expect(photoCaption([{ ...image, deleted: true }, image])).toBe(false);
    expect(photoCaption([], [local, { type: "video/mp4" }])).toBe(true);
    expect(photoCaption([image, { title: "Clip", contentType: "video/mp4" }])).toBe(true);
    expect(photoCaption([image, { title: "Brief.pdf" }])).toBe(false);
    expect(photoCaption([image], [local])).toBe(false);
    expect(photoCaption([{ title: "brief.pdf", deleted: false }], [])).toBe(false);
    expect(photoCaption([], [{ type: "video/mp4" }])).toBe(false);
    expect(photoCaption([], [])).toBe(false);
  });

  test("the bubble picture fits the column before and after the send", () => {
    expect(singleImageBox(298, 1.6, true)).toEqual({ width: 240, height: 150 });
    expect(singleImageBox(192, 1.6, true)).toEqual({ width: 192, height: 120 });
    expect(singleImageBox(298, 0.25, true)).toEqual({ width: 188, height: 250 });
    expect(singleImageBox(298, undefined, true)).toEqual({ width: 240, height: 180 });
  });

  test("the file's second line keeps only the facts it has and respects the person's locale", () => {
    const size = 240 * 1024;
    expect(fileFacts("report.pdf", size, "en")).toMatch(/^PDF · 240\s*kB$/i);
    expect(fileFacts("report.PDF", undefined, "en")).toBe("PDF");
    expect(fileFacts("notes", undefined, "en")).toBe("");
    expect(fileFacts("notes", 1536, "pt-BR")).toMatch(/^1,5\s*kB$/i);
  });

  test("a lone picture of unknown size has one box whatever its shape, so nothing moves once it loads", () => {
    expect(singleImageHeight(300)).toBe(225);
    expect(singleImageBox(300, undefined)).toEqual({ width: 300, height: 225 });
  });

  test("squares and landscapes keep their own shape within the space of one album", () => {
    expect(singleImageBox(300, pictureRatio({ width: 1024, height: 1024 }))).toEqual({ width: 252, height: 252 });
    expect(singleImageBox(300, pictureRatio({ width: 1536, height: 1024 }))).toEqual({ width: 300, height: 200 });
    expect(pictureRatio({ width: 1024 })).toBeUndefined();
  });

  test("a long screenshot fills a portrait crop no taller than an album, even in a narrow reply", () => {
    for (const width of [160, 241.5, 298, 300]) {
      const album = albumLayout(4, width);
      for (const bubble of [false, true]) {
        for (const height of [1440, 1920, 7200, 32000]) {
          const file = { width: 1080, height };
          const preview = singleImageBox(width, pictureRatio(file), bubble);
          expect(preview).toEqual({ width: Math.round(album.height * 0.75), height: album.height });
          expect(singleImageBox(width, localRatio(file), bubble)).toEqual(preview);
        }
      }
    }
  });
});

describe("shared copies", () => {
  test("safe names: no folders, no refused characters, never empty, extension kept", () => {
    expect(safeFileName("../../etc/passwd")).toBe("-..-etc-passwd");
    expect(safeFileName('a:b*c?"d<e>f|g.png')).toBe("a-b-c--d-e-f-g.png");
    expect(safeFileName("  .hidden. ")).toBe("hidden");
    expect(safeFileName("line\nbreak\u0000.txt")).toBe("linebreak.txt");
    expect(safeFileName("   ")).toBe("file");
    const long = safeFileName(`${"a".repeat(300)}.pdf`);
    expect(long.length).toBe(120);
    expect(long.endsWith(".pdf")).toBe(true);
  });

  test("where the copy comes from", () => {
    expect(shareSource({ kind: "document", title: "Plano", content: { kind: "document", markdown: "# Oi" } })).toEqual({
      from: "text",
      text: "# Oi",
      name: "Plano.md",
      mime: "text/markdown",
    });
    expect(
      shareSource({ kind: "table", title: "Vendas", content: { kind: "table", columns: [], rows: [] } }),
    ).toMatchObject({ from: "export", format: "csv", name: "Vendas.csv" });
    expect(shareSource(upload("home/print.png", "image/png"))).toEqual({
      from: "download",
      name: "home-print.png",
      mime: "image/png",
    });
  });

  test("download links: signed links as they are, ours with the session", () => {
    expect(resolveDownloadUrl("https://app.agentes.chat", "https://bucket.s3/x?sig=1")).toEqual({
      uri: "https://bucket.s3/x?sig=1",
      needsSession: false,
    });
    expect(resolveDownloadUrl("https://app.agentes.chat", "https://app.agentes.chat.attacker.test/file")).toEqual({
      uri: "https://app.agentes.chat.attacker.test/file",
      needsSession: false,
    });
    expect(resolveDownloadUrl("https://app.agentes.chat", "https://app.agentes.chat/file")).toEqual({
      uri: "https://app.agentes.chat/file",
      needsSession: true,
    });
    expect(
      resolveDownloadUrl("https://app.agentes.chat/", "/api/app/organizations/o/artifacts/a/file?version=2"),
    ).toEqual({
      uri: "https://app.agentes.chat/api/app/organizations/o/artifacts/a/file?version=2",
      needsSession: true,
    });
  });

  test("the web Drive at the file", () => {
    expect(driveWebUrl("https://app.agentes.chat/", "org1", "a1")).toBe(
      "https://app.agentes.chat/org/org1/drive?artifact=a1",
    );
    expect(driveWebUrl("https://app.agentes.chat", "org1", "a1", 3)).toBe(
      "https://app.agentes.chat/org/org1/drive?artifact=a1&v=3",
    );
  });
});

describe("viewer", () => {
  test("the route's file list round-trips and drops junk", () => {
    const list = [{ id: "a-1", version: 2 }, { id: "b_2" }];
    expect(decodeFileList(encodeFileList(list))).toEqual(list);
    // A picture or a video, when the place knew: the page draws it before its details load.
    const known = [
      { id: "a-1", version: 2, view: "video" as const },
      { id: "b_2", view: "image" as const },
    ];
    expect(encodeFileList(known)).toBe("a-1@2~v,b_2~i");
    expect(decodeFileList(encodeFileList(known))).toEqual(known);
    expect(decodeFileList("a@2~x,b~v")).toEqual([
      { id: "a", version: 2 },
      { id: "b", view: "video" },
    ]);
    expect(decodeFileList("a@0,../x,b@x,c@3")).toEqual([{ id: "a" }, { id: "b" }, { id: "c", version: 3 }]);
    expect(decodeFileList(undefined)).toEqual([]);
  });

  test("a video's cover is a moment into it, never its first frame (often black), and opens the viewer on it", () => {
    expect([stillAt(0), stillAt(10), stillAt(600)]).toEqual([0, 2, 2]);
    expect(stillAt(3)).toBeCloseTo(0.6, 9);
    expect(mediaViewOf({ id: "a", title: "clip.MOV" })).toBe("video");
    expect(mediaViewOf({ id: "a", title: "foto.heic" })).toBe("image");
    expect(mediaViewOf({ id: "a", title: "Plano" })).toBeUndefined();
    const viewer = src("features/files/ImageViewer.tsx");
    // In the lightbox, its tile's cover and link (while it has life ahead), before anything kept from before.
    expect(viewer).toContain("const poster = handed?.frame ?? keptStill(pictureKey(id, version));");
    expect(src("features/lightbox/Lightbox.tsx")).toContain("source: freshLink(tile?.video, Date.now()),");
    expect(viewer).toContain("const link = useRemoteFile(orgId, fromTile ? null : id, version, { once: true });");
    expect(viewer).toContain("onFailed={() => (fromTile ? setOwnLink(true) : setUnplayable(true))}");
    expect(viewer).toContain(
      'const video = info ? info.view === "video" : view ? view === "video" : artifact.isError ? false : null;',
    );
    const player = src("features/files/VideoPlayer.tsx");
    expect(player).toContain("onFirstFrameRender={() => setDrawn(true)}");
    // Drawn already in its message, or over its tile's small copy: no fade in the viewer.
    expect(src("features/files/ZoomPicture.tsx")).toContain("transition={standIn ? 0 : pictureFade(cacheKey)}");
  });

  test("a message's picture or video opens in the lightbox, growing out of its tile, with no route and no system zoom", () => {
    const message = src("features/files/MessageFiles.tsx");
    expect(message).toContain("<Animated.View ref={tileRef} style={StyleSheet.absoluteFill} collapsable={false}>");
    const player = src("features/files/VideoPlayer.tsx");
    // A video plays in place on a tap; its corner opens it in the lightbox, handing over its moment.
    expect(player).toContain("onPress={live ? undefined : start}");
    expect(player).toContain("openMedia(opens.file, opens.siblings, mediaFrom);");
    expect(player).toContain("video: { ...source, readAt: linkReadAt },");
    expect(player).toContain("handing.current = live ? (moments.get(stillKey) ?? null) : null;");
    const box = src("features/lightbox/Lightbox.tsx");
    expect(box).toContain("moment: tile?.handOff?.() ?? null,");
    expect(box).toContain("if (moment.current) tile?.handBack?.(moment.current.time);");
    // The cover over the player never stays once it plays.
    expect(player).toContain("const COVER_MAX_MS = 1500;");
    expect(player).toContain(
      'reportError(new Error("A video played with no frame drawn"), { where: "video.noFrame" });',
    );
    // The system's zoom and the hand-off on the touch are gone with the route they opened.
    for (const file of [
      message,
      player,
      src("features/files/ImageViewer.tsx"),
      src("../app/(app)/(main,sheet)/_layout.tsx"),
    ]) {
      expect(file).not.toContain("MediaLink");
      expect(file).not.toContain("ZoomTarget");
      expect(file).not.toContain("handVideo");
    }
    // Mounted over the app's screens, and in the sheet that shows the agents' conversations (it presents over them).
    expect(src("../app/(app)/_layout.tsx")).toContain("<Lightbox />");
    expect(src("features/chat/ConsultationScreen.tsx")).toContain("<Lightbox />");
  });

  test("fitting a picture restores controls hidden by zoom, even after repeated pinch notifications", () => {
    const shown = { chrome: true, zoomed: false, restore: false };
    const zoom = viewerControls(shown, "zoom");
    expect(zoom).toEqual({ zoomed: true, chrome: false, restore: true });
    expect(viewerControls(zoom, "zoom")).toBe(zoom);
    expect(viewerControls(zoom, "fit")).toEqual(shown);
    expect(viewerControls(shown, "fit")).toBe(shown);
  });

  test("an explicit choice before or during zoom survives going back to fit", () => {
    const hidden = { chrome: false, zoomed: false, restore: false };
    const full = viewerControls(hidden, "zoom");
    expect(viewerControls(full, "fit")).toEqual(hidden);
    const tapped = viewerControls(full, "tap");
    expect(viewerControls(tapped, "fit").chrome).toBe(true);
    const temporary = viewerControls(viewerControls(hidden, "show"), "zoom");
    expect(viewerControls(viewerControls(temporary, "hide"), "fit")).toEqual(hidden);
    const twice = viewerControls(viewerControls(temporary, "tap"), "tap");
    expect(viewerControls(twice, "fit")).toEqual(hidden);
  });

  test("a tap right after a touch on the bars is theirs, any later one the page's", () => {
    expect(barsTookTap(1000, null)).toBe(false);
    expect(barsTookTap(1000, 900)).toBe(true);
    expect(barsTookTap(1000 + BAR_TAP_MS, 1000)).toBe(true);
    expect(barsTookTap(1001 + BAR_TAP_MS, 1000)).toBe(false);
    expect(barsTookTap(60_000, 1000)).toBe(false);
  });

  test("‹ › go one picture at a time and never round past the first or the last", () => {
    expect(pageStep(1, 1, 4)).toBe(2);
    expect(pageStep(1, -1, 4)).toBe(0);
    expect(pageStep(0, -1, 4)).toBeNull();
    expect(pageStep(3, 1, 4)).toBeNull();
    expect(pageStep(0, 1, 1)).toBeNull();
  });

  test("the toolbar reserves full touch targets for paging, conversation and sending, even at 320", () => {
    expect(viewerToolbar(358, 44, "8 de 8", 1)).toEqual({ counter: 48, talk: "label" });
    expect(viewerToolbar(358, 44, "", 1)).toEqual({ counter: 0, talk: "preview" });
    for (const touch of [44, 48]) {
      const { counter, talk } = viewerToolbar(288, touch, "100 von 100", 1.3);
      expect(talk).toBe("icon");
      expect(counter).toBeGreaterThan(0);
      expect(counter + 4 * touch + 16).toBeLessThanOrEqual(288);
    }
  });

  test("both page directions use the same mirrored chevron", () => {
    expect(ICONS.left).toEqual([{ t: "path", d: "m15 6-6 6 6 6" }]);
    expect(ICONS.right).toEqual([{ t: "path", d: "m9 6 6 6-6 6" }]);
  });

  test("photos, videos and files go up as parts Expo's fetch sends, never React Native's { uri } part", () => {
    // Expo's fetch refuses `{ uri, name, type }` ("Unsupported FormDataPart implementation"): no upload ever left.
    const chat = chatScreenSource();
    expect(chat).toContain("api.artifacts.upload(orgId, uploadPart(file), {");
    expect(chat).not.toContain("as unknown as Parameters<typeof api.artifacts.upload>[1]");
    expect(src("features/drive/useDriveUpload.ts")).toContain(
      "api.artifacts.upload(orgId, uploadPart(file), folderId ? { folderId } : {})",
    );
    expect(src("features/files/upload-part.ts")).toContain("bytes: () => source.bytes()");
  });

  test("what waits in the field: one card for every file, its picture a square as tall as its words' three lines", () => {
    // The web's card: 248 wide on a phone, the next one's start in sight; a 48 picture, 8 from every edge.
    expect([CARD_W, CARD_H, PIC]).toEqual([248, 64, 48]);
    // The picture's corner is concentric with the card's, the padding between them (17 on iOS, 20 on Android).
    expect([picRadius(17), picRadius(20)]).toEqual([9, 12]);
    // A photo flying in from the panel lands on the card's picture.
    expect(picIn({ x: 16, y: 400, w: CARD_W, h: CARD_H })).toEqual({ x: 24, y: 408, w: 48, h: 48 });
    // The name's capitals start on the picture's top: a caption's 12/16 rises 3.74, grown with the text size.
    expect(capsDrop(12, 16)).toBeCloseTo(3.74, 2);
    expect(capsDrop(15.6, 20.8)).toBeCloseTo(4.86, 2);
    const strip = src("features/chat/AttachmentStrip.tsx");
    // No dashed card, no red of its own: one that didn't go takes the theme's danger.
    expect(strip).not.toContain("dashed");
    expect(strip).not.toMatch(/rgba\(2\d\d, ?\d{1,2}, ?\d{1,2}/);
    // Inside the field, on a row of its own across it.
    expect(src("ui/Composer.tsx")).toContain(
      "{attachments ? <View style={styles.attachRow}>{attachments}</View> : null}",
    );
  });

  test("sending with files is optimistic: the message shows at once with its files, the field is free", () => {
    const chat = chatScreenSource();
    // In the conversation at once, under the clientId the real message comes back with.
    expect(chat).toContain(
      "qc.setQueryData<Message[]>(keys.messages(orgId, channelId), (list) => upsertMessage(list, local));",
    );
    expect(chat).toContain("[LOCAL_FILES]: files.map(");
    // Then up, then sent with the same clientId; a failure turns it "Não foi enviada" and retry starts over.
    expect(chat).toContain("clientId: local.clientId ?? newClientId(),");
    expect(chat).toContain('? { ...m, local: "failed" as const, sendFailure: sendFailureOf(failed.reason) }');
    // (In its turn behind other files of mine still going up: what is sent goes in the order it was sent.)
    expect(chat).toContain("behindFiles(() => deliverFilesRef.current(m));");
    // No more waiting in the field while they upload.
    expect(chat).not.toContain("sendingFiles.current");
  });

  test("a file whose name doesn't say what it is gets its details before it opens: a video never flashes the file screen", () => {
    expect(whereKnown({ id: "a", title: "clip.mp4" })).toBe(true);
    expect(whereKnown({ id: "a", title: "notes.md" })).toBe(true);
    expect(whereKnown({ id: "a", title: "Video do lancamento" })).toBe(false);
    expect(whereKnown({ id: "a", title: "take.mkv" })).toBe(false);
    expect(whereKnown({ id: "a", title: "Plan", kind: "document" })).toBe(true);
    for (const f of ["drive/DriveCard.tsx", "search/SearchResults.tsx", "chat/FileRefText.tsx"])
      expect(src(`features/${f}`)).toContain("useOpenFile");
  });

  test("a video opens where the pictures do, from a message, the Drive or a file's link, and plays there", () => {
    expect(src("features/files/ImageViewer.tsx")).toContain("<ViewerVideo");
    const message = src("features/files/MessageFiles.tsx");
    expect(message).not.toContain('pathname: "/file/[id]"');
    expect(fileRoute({ id: "v1", version: 2, title: "abertura.mp4", kind: "file" }).pathname).toBe("/images");
    // A file's link that turns out to be one still goes on to the viewer, in the file screen's place.
    const document = src("features/files/DocumentViewer.tsx");
    // (A live file's too, on to its own screen, ADR 0196.)
    expect(document).toContain(
      'const media = info?.view === "image" || info?.view === "video" || info?.view === "live";',
    );
    expect(document).toContain("openFile({ id: detail.id, detail }, undefined, { replace: true });");
    expect(document).not.toContain("<VideoPlayer");
  });

  test("one way to open a file: a picture or a video straight in the viewer, among its neighbours; the rest in the file screen", () => {
    const png = upload("print.png", "image/png");
    const pdf = upload("Relatório.pdf", "application/pdf");
    // By its details once loaded; before, by its name (as an upload stored without a type); a document is never one.
    expect(isMediaFile({ id: "a", detail: { ...png, shownVersion: 1, version: 1 } })).toBe(true);
    expect(isMediaFile({ id: "a", detail: { ...pdf, shownVersion: 1, version: 1 } })).toBe(false);
    expect(isMediaFile({ id: "a", title: "story.MOV" })).toBe(true);
    expect(isMediaFile({ id: "a", title: "notes.png", kind: "document" })).toBe(false);
    expect(isMediaFile({ id: "a", title: "logo.svg" })).toBe(false);
    expect(isMediaFile({ id: "a" })).toBe(false);
    // A message with two pictures and a video: the tapped one is the viewer's place, the others on either side.
    const media = [
      { id: "p1", version: 1, title: "a.jpg" },
      { id: "p2", title: "b.png", detail: { ...png, shownVersion: 3, version: 3 } },
      { id: "v1", version: 2, title: "c.mp4" },
    ];
    expect(fileRoute(media[2] ?? { id: "" }, media)).toEqual({
      pathname: "/images",
      // Each says what it is, by its details or its name: its page draws it at once.
      params: { files: "p1@1~i,p2~i,v1@2~v", at: "2" },
    });
    // Alone (or not among the neighbours given), it opens by itself; a file that isn't one goes to the file screen.
    expect(fileRoute({ id: "x", title: "y.jpg" }, media)).toEqual({
      pathname: "/images",
      params: { files: "x~i", at: "0" },
    });
    expect(fileRoute({ id: "d", title: "Plano", kind: "document" }, media)).toEqual({
      pathname: "/document/[id]",
      params: { id: "d" },
    });
    // The file screen at an older version only when that's the one shown.
    expect(fileRoute({ id: "d", detail: { ...pdf, shownVersion: 1, version: 3 } }).params).toEqual({ id: "d", v: "1" });
    expect(fileRoute({ id: "d", detail: { ...pdf, shownVersion: 3, version: 3 } }).params).toEqual({ id: "d" });
    expect(fileRoute({ id: "d", version: 4, title: "log.txt" }).params).toEqual({ id: "d", v: "4" });
    // Every place that opens a file goes through it: no screen pushes the viewer or the file screen by itself.
    for (const file of [
      "features/drive/DriveCard.tsx",
      "features/files/AttachmentTile.tsx",
      "features/files/MessageFiles.tsx",
      "features/search/SearchResults.tsx",
      "features/chat/FileRefText.tsx",
      "features/issues/IssueScreen.tsx",
      "features/agents/AgentProfileScreen.tsx",
    ]) {
      const source = src(file);
      // `openFile`, or `useOpenFile` where only a name is known (its details come first when the name says nothing),
      // or a message's pictures and videos in the lightbox (`openMedia`, the viewer's screen when none is mounted).
      const opens = source.includes("openFile(") || source.includes("useOpenFile(") || source.includes("openMedia(");
      expect({ file, opens }).toEqual({ file, opens: true });
      expect({ file, own: /pathname: "\/(images|file\/\[id\])"/.test(source) }).toEqual({ file, own: false });
    }
    // The Drive's grid and a message's pictures and videos are the viewer's pages, in the order they show.
    expect(src("features/drive/DriveScreen.tsx")).toContain("siblings={shownRefs}");
  });

  test("the pictures page on the system's pager and zoom with the system's own zoom on iOS", () => {
    const viewer = src("features/files/ImageViewer.tsx");
    expect(viewer).toContain('import PagerView from "react-native-pager-view";');
    expect(viewer).not.toContain("zoom-toolkit");
    const zoom = src("features/files/ZoomPicture.tsx");
    // iOS: the scroll view's own pinch, bounce and momentum; a double tap zooms through it, at once with reduced motion.
    expect(zoom).toContain("maximumZoomScale={max}");
    expect(zoom).toContain("pinchGestureEnabled");
    expect(zoom).toContain("scroll.current?.scrollResponderZoomTo({ ...rect, animated: !reduced });");
    // Centered by the system's insets, worked out from the content's size: the content is the picture's own box (a
    // vertical scroll view stretches its content to its width, and a narrower picture sat at its left edge), and at
    // 1× the scroll view is put at those insets when a size changes.
    expect(zoom).toContain("centerContent");
    expect(zoom).toContain("contentContainerStyle={picture}");
    expect(zoom).toContain("scroll.current?.scrollTo({ x: -left, y: -top, animated: false })");
    // Android: a pinch of ours that gives a little past its limits and springs back, a drag that resists past the
    // edges, a fling that glides and bounces off an edge it hits; with reduced motion, no glide and no spring.
    expect(zoom).toContain('Platform.OS === "ios" ? <SystemZoom {...zoom} /> : <OwnZoom {...zoom} />');
    expect(zoom).toContain("const next = resistedZoom(from.scale * e.scale, 1, max);");
    expect(zoom).toContain(
      "settle(pinchRest(picture, screen, { scale: scale.value, x: x.value, y: y.value }, focal.value, max));",
    );
    expect(zoom).toContain("x.value = dragWithin(x.value, e.changeX, -room.x, room.x, screen.width);");
    expect(zoom).toContain("withDecay({ velocity, clamp: [-room, room], rubberBandEffect: true })");
    expect(zoom).toContain("if (reduced || room <= 0) return clamp(from, -room, room);");
    expect(zoom).toMatch(/if \(reduced\) \{\s*scale\.value = to\.scale;/);
    // The pull to close comes first, before the picture's own gestures.
    expect(zoom).toContain("useExclusiveGestures(pull, doubleTap, tap)");
    expect(zoom).toContain("useExclusiveGestures(pull, pinchAndPan, doubleTap, tap)");
  });

  test("a zoomed picture shows its own pixels, not a copy the screen's size magnified; the pages beside it stay light", () => {
    const zoom = src("features/files/ZoomPicture.tsx");
    expect(zoom).toContain("allowDownscaling={!(active && sharp)}");
    expect(zoom).toContain("if (now) setSharp(true);");
    expect(zoom).toContain("if (!active) setSharp(false);");
    expect(src("features/files/ImageViewer.tsx")).toContain("active={active}");
  });

  test("past its limits a zoom gives a little and comes back; past its edges a picture resists, never stops dead", () => {
    // The rubber band starts at its follow rate and never reaches its limit; undone, it gives the finger's travel back.
    expect(rubberBand(10, 400, EDGE_RESISTANCE)).toBeCloseTo(10 * EDGE_RESISTANCE, 0);
    expect(rubberBand(100_000, 400, EDGE_RESISTANCE)).toBeLessThan(400);
    expect(rubberBand(-100, 800, 0.8)).toBeCloseTo(-rubberBand(100, 800, 0.8));
    expect(unRubberBand(rubberBand(250, 400, EDGE_RESISTANCE), 400, EDGE_RESISTANCE)).toBeCloseTo(250);
    // Inside the edges a drag is the finger's own; past one it resists more and more; on an axis with no room, none.
    expect(rubberClamp(50, -100, 100, 400)).toBe(50);
    expect(rubberClamp(200, -100, 100, 400)).toBeGreaterThan(100);
    expect(rubberClamp(200, -100, 100, 400)).toBeLessThan(200);
    expect(rubberClamp(-200, -100, 100, 400)).toBeCloseTo(-rubberClamp(200, -100, 100, 400));
    expect(rubberClamp(30, 0, 0, 400)).toBe(0);
    expect(dragWithin(90, 5, -100, 100, 400)).toBe(95);
    expect(dragWithin(0, 30, 0, 0, 400)).toBe(0);
    // Step by step past the edge is the same as one long drag, and back in it comes out of the stretch as it went in.
    let at = 90;
    for (let i = 0; i < 10; i++) at = dragWithin(at, 10, -100, 100, 400);
    expect(at).toBeCloseTo(rubberClamp(190, -100, 100, 400));
    for (let i = 0; i < 10; i++) at = dragWithin(at, -10, -100, 100, 400);
    expect(at).toBeCloseTo(90);
    // A pinch gives at most `ZOOM_GIVE` of its limit more, under 1× or over its most.
    expect(resistedZoom(2, 1, 4)).toBe(2);
    expect(resistedZoom(8, 1, 4)).toBeGreaterThan(4);
    expect(resistedZoom(1000, 1, 4)).toBeLessThan(4 * (1 + ZOOM_GIVE));
    expect(resistedZoom(0.2, 1, 4)).toBeLessThan(1);
    expect(resistedZoom(0, 1, 4)).toBeGreaterThan(1 - ZOOM_GIVE);
    // Let go, it comes back inside its limits around the fingers, over the whole screen.
    const screen = { width: 400, height: 800 };
    const wide = { width: 400, height: 200 };
    const under = pinchRest(wide, screen, { scale: 0.8, x: 0, y: 0 }, { x: 50, y: 0 }, 4);
    expect(under.scale).toBe(1);
    expect(under.x).toBeCloseTo(0);
    expect(under.y).toBeCloseTo(0);
    const over = pinchRest(wide, screen, { scale: 5, x: 0, y: 0 }, { x: 100, y: 0 }, 4);
    expect(over.scale).toBe(4);
    // The spot between the fingers (100 from the middle) stays there: it was the picture's 20 at 5×, still at 4×.
    expect(over.x + over.scale * 20).toBeCloseTo(100);
    expect(pinchRest(wide, screen, { scale: 2, x: 900, y: 0 }, { x: 0, y: 0 }, 4).x).toBe(panRoom(wide, 2, screen).x);
  });

  test("the pull to close tracks the finger, can be caught again, and closes once", () => {
    const viewer = src("features/files/ImageViewer.tsx");
    expect(viewer).toContain("pullY.value = from.value.y + e.translationY;");
    expect(viewer).toContain("from.value = { x: pullX.value, y: pullY.value };");
    // A closing picture takes no other pull, and closing is one step back, never two (the conversation went too).
    expect(viewer).toContain("if (leaving.value) return;");
    expect(viewer).toContain("if (closed.current) return;");
    // Only the picture in sight, at 1×, while the pages are still.
    expect(viewer).toContain("enabled: active && !zoomed && !paging,");
    // It shrinks around the spot the finger took, from rest; caught mid-spring, around the one before.
    expect(viewer).toContain("if (resting)");
    expect(viewer).toContain("pulledPlacement(pullX.value, pullY.value, screen, grab.value)");
  });

  test("let go, a pull leaves or springs back from its own speed; with reduced motion it fades", () => {
    const viewer = src("features/files/ImageViewer.tsx");
    expect(viewer).toContain("if (pullCloses(travel, e.velocityY, screen.height)) {");
    expect(viewer).toContain("velocity: awaySpeed(direction, e.velocityY),");
    expect(viewer).toContain("pullX.value = withSpring(0, { ...BACK_SPRING, velocity: e.velocityX });");
    expect(viewer).toContain("pullY.value = withSpring(0, { ...BACK_SPRING, velocity: e.velocityY });");
    // A fade is an opacity change, kept with reduced motion (the system setting would skip it otherwise).
    expect(viewer).toContain("if (reducedMotion) shown.value = withTiming(0, FADE_OUT);");
    expect(viewer).toContain("const FADE_OUT = { duration: 180, reduceMotion: ReduceMotion.Never };");
  });

  test("a pull closes where it would come to rest far enough away: a flick or a long pull, never speed alone", () => {
    const tall = 800;
    const far = Math.max(DISMISS_DISTANCE, tall * DISMISS_SHARE);
    expect(far).toBe(120);
    expect(pullProjection(30, 1000)).toBeCloseTo(30 + 1000 * PULL_PROJECTION);
    // Slow: by distance, either way.
    expect(pullCloses(far + 1, 0, tall)).toBe(true);
    expect(pullCloses(-(far + 1), 0, tall)).toBe(true);
    expect(pullCloses(far - 1, 0, tall)).toBe(false);
    // A flick closes a short pull; an easy release (what used to close any outward pull) doesn't.
    expect(pullCloses(20, 2000, tall)).toBe(true);
    expect(pullCloses(-20, -2000, tall)).toBe(true);
    expect(pullCloses(20, 250, tall)).toBe(false);
    expect(pullCloses(60, 400, tall)).toBe(false);
    // Flung back toward the middle it stays; still far away when let go, it closes the way it was pulled.
    expect(pullCloses(300, -2000, tall)).toBe(false);
    expect(pullCloses(300, -500, tall)).toBe(true);
    expect(pullDirection(300, -500)).toBe(1);
    expect(pullDirection(20, -2000)).toBe(-1);
    expect(pullDirection(-150, 0)).toBe(-1);
    expect(pullDirection(150, 0)).toBe(1);
    // A closing picture leaves at its own speed, never first back toward the middle.
    expect(awaySpeed(1, 1500)).toBe(1500);
    expect(awaySpeed(1, -500)).toBe(0);
    expect(awaySpeed(-1, -1500)).toBe(-1500);
    expect(awaySpeed(-1, 300)).toBe(0);
  });

  test("a pulled picture stays under the finger up and down, follows it loosely sideways, and shrinks around it", () => {
    const screen = { width: 400, height: 800 };
    const grab = { x: 60, y: 250 };
    // At rest it stays where it is.
    expect(pulledPlacement(0, 0, screen, grab)).toEqual({ x: 0, y: 0, scale: 1 });
    // The spot the finger took, wherever it moves the picture and however small it gets: exactly the finger's travel
    // down and up, looser sideways (the spot on screen = the picture's move + its scale times the spot).
    for (const travel of [40, 180, 400, -260]) {
      const at = pulledPlacement(0, travel, screen, grab);
      expect(at.y + at.scale * grab.y).toBeCloseTo(grab.y + travel);
      expect(at.x + at.scale * grab.x).toBeCloseTo(grab.x);
    }
    const side = pulledPlacement(100, 0, screen, grab);
    expect(side.x + side.scale * grab.x - grab.x).toBeGreaterThan(0);
    expect(side.x + side.scale * grab.x - grab.x).toBeLessThan(100);
    // Half a screen away: three quarters of its size, the black gone.
    expect(pulledPlacement(0, 400, screen, grab).scale).toBeCloseTo(DISMISS_MIN_SCALE);
    expect(pullProgress(400, 800)).toBe(1);
    expect(pullProgress(-200, 800)).toBe(0.5);
  });

  test("a page still loading, or one that couldn't, is swiped away like a picture and says so, with Try again", () => {
    const viewer = src("features/files/ImageViewer.tsx");
    expect(viewer).toContain("failed={link.isError}");
    expect(viewer).toContain("retrying={link.isFetching}");
    const zoom = src("features/files/ZoomPicture.tsx");
    expect(zoom).toContain('{t("mobile.files.loadFailed")}');
    expect(zoom).toContain(
      '<Button variant="secondary" size="sm" label={t("mobile.common.retry")} loading={retrying} onPress={onRetry} />',
    );
    // Only the button takes a touch: the rest of the page keeps the pull.
    expect(zoom).toContain('pointerEvents="box-none"');
    // The spinner only once a picture keeps it waiting (one on the phone draws before it would flash), and never over
    // its tile's small copy, which shows under it meanwhile.
    expect(zoom).toContain(
      "{pixels || !(failed || (slow && !standIn)) ? null : <PageWait failed={failed} onRetry={retry} />}",
    );
    expect(zoom).toContain("const WAIT_SHOWN_MS = 350;");
  });

  test("a video and a PDF read their file once: the app coming back or a new link never starts them over", () => {
    const source = src("features/files/source.ts");
    expect(source).toContain('staleTime: "static" as const,');
    expect(source).toContain("refetchOnWindowFocus: false,");
    expect(source).toContain("refetchOnReconnect: false,");
    expect(source).toContain('queryKey: once ? [...shared, "once", view] : shared,');
    const viewer = src("features/files/ImageViewer.tsx");
    // Its own link once, unless its tile handed one (`handoff.ts`).
    expect(viewer).toContain("useRemoteFile(orgId, fromTile ? null : id, version, { once: true })");
    // One player per version, and a new one only when the tile's handed link gives way to its own.
    expect(viewer).toMatch(/key=\{`\$\{id\}@\$\{version \?\? "latest"\}\$\{fromTile \? "" : ":own"\}`\}/);
    const message = src("features/files/MessageFiles.tsx");
    expect(message).toContain("useRemoteFile(orgId, file.id, undefined, { once: true })");
    expect(message).toContain("key={file.id}");
    // A PDF: a copy in the cache per version, drawn from there (ADR 0208), read once while the screen stays; the same
    // copy its cards' first page is drawn from (`usePdfCopy`).
    expect(src("features/files/PdfPages.tsx")).toContain("const copy = usePdfCopy(detail);");
    const pdf = src("features/files/pdf-preview.tsx");
    expect(pdf).toContain("const path = await pdfCopy(api, orgId, detail);");
    expect(pdf).toContain("staleTime: Number.POSITIVE_INFINITY,");
    // Never keyed on the link itself, which changes every few minutes.
    for (const file of ["features/files/ImageViewer.tsx", "features/files/MessageFiles.tsx"])
      expect({ file, uri: /key=\{(video)?[sS]ource\.uri\}/.test(src(file)) }).toEqual({ file, uri: false });
  });

  test("on Android a video draws with the views around it, inside rounded corners and under a pull", () => {
    const player = src("features/files/VideoPlayer.tsx");
    expect(player).toContain('const SURFACE = "textureView";');
    // One live view, the player that plays (in a tile or in the viewer): one on its way up is a still.
    expect(player.match(/surfaceType=\{SURFACE\}/g)?.length).toBe(1);
  });

  test("a video in a message is a still: no player stays mounted per row, a few decoders at most at a time", () => {
    const player = src("features/files/VideoPlayer.tsx");
    // One player in the whole file stays mounted (the one that plays, `LiveVideo`, one at a time); the stills' players
    // are released once read.
    expect(player.match(/useVideoPlayer\(/g)?.length).toBe(1);
    expect(player.match(/<VideoView\b/g)?.length).toBe(1);
    expect(player).toContain("createVideoPlayer(source)");
    expect(player).toContain("player.generateThumbnailsAsync([stillAt(duration)], { maxWidth: STILL_PIXELS })");
    expect(player).toContain("player.release();");
    expect(player).toContain("const STILLS_AT_ONCE = 2;");
    // Read once per file version, whatever link it came from.
    expect(player).toContain("const stills = new BoundedMap<string, Still>(");
    expect(src("features/files/MessageFiles.tsx")).toContain("stillKey={pictureKey(file.id)}");
    for (const part of ["export function VideoPlayer(", "export function VideoFirstFrame("]) {
      const at = player.indexOf(part);
      const body = player.slice(at, player.indexOf("\n}\n", at));
      expect({ part, still: body.includes("useStill(") && body.includes("<Image") }).toEqual({ part, still: true });
    }
  });

  test("a slow video gets time to draw its cover and the album count stays clear while tiles load", () => {
    const player = src("features/files/VideoPlayer.tsx");
    const loaded = player.slice(
      player.indexOf('player.addListener("sourceLoad"'),
      player.indexOf("player.generateThumbnailsAsync"),
    );
    expect(loaded).toContain("if (done || loaded) return;");
    expect(loaded).toContain("clearTimeout(timer);");
    expect(loaded).toContain("timer = timeout(duration);");
    const tiles = src("features/files/MessageFiles.tsx");
    // The last tile already has the album count at its center.
    expect(tiles).toContain("!overflow && (failed || !detail)");
    expect(tiles).toContain("centered={!frame && !overflow}");
    expect(tiles).toContain("onError={() => setFailedFrame(key)}");
  });

  test("a video's length pill grows with the text size, never letting the time spill out", () => {
    for (const file of ["features/files/VideoPlayer.tsx", "features/files/MessageFiles.tsx"]) {
      const s = src(file);
      const pill = s.match(/\n {2}length: \{([^}]*)\}/)?.[1] ?? "";
      expect({ file, fixed: /\n\s+height: 20,/.test(pill), grows: pill.includes("minHeight: 20,") }).toEqual({
        file,
        fixed: false,
        grows: true,
      });
      expect({
        file,
        capped: s.includes("<RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.lengthText}>"),
      }).toEqual({
        file,
        capped: true,
      });
    }
  });

  test("a picture fits whole, zooms up to twice its own pixels, and a double tap zooms in at the spot", () => {
    const screen = { width: 400, height: 800 };
    // A wide picture is as wide as the screen; a tall one as tall.
    expect(fitted(2, screen)).toEqual({ width: 400, height: 200 });
    expect(fitted(0.25, screen)).toEqual({ width: 200, height: 800 });
    expect(fitted(null, screen)).toEqual(screen);
    expect(maxZoom(undefined, 400)).toBe(2);
    expect(maxZoom(1200, 400)).toBe(6);
    expect(maxZoom(100_000, 400)).toBe(10);
    const tall = fitted(1080 / 12000, screen);
    const limit = maxZoom(1080, tall.width);
    expect(limit).toBe(10);
    expect(doubleTapZoom(tall, screen, limit) * tall.width).toBeCloseTo(screen.width);
    expect(maxZoom(1080, 0)).toBe(2);
    // A wide picture zooms in enough to fill the screen's height.
    const wide = { width: 400, height: 200 };
    expect(doubleTapZoom(wide, screen, 10)).toBe(4);
    expect(doubleTapZoom(wide, screen, 3)).toBe(3);
    // iOS: the part to show keeps the tapped spot under the finger, inside the picture.
    const rect = zoomInRect(wide, screen, { x: 100, y: 400 }, 10);
    expect(rect.width).toBe(100);
    expect(rect.height).toBe(200);
    expect(rect.x).toBe(75);
    expect(rect.y).toBe(0);
    // Android: the same spot stays under the finger, the picture over the whole screen.
    const at = zoomInAt(wide, screen, { x: -100, y: 0 }, 10);
    expect(at.scale).toBe(4);
    expect(at.x).toBe(300);
    expect(at.y).toBeCloseTo(0);
    expect(panRoom(wide, 4, screen)).toEqual({ x: 600, y: 0 });
    expect(panRoom(wide, 1, screen)).toEqual({ x: 0, y: 0 });
  });

  test("a video plays with our controls over it, never the system's player, its full screen or its controls", () => {
    const player = src("features/files/VideoPlayer.tsx");
    // Our viewer is where it goes full screen: the system's would take the person out of it.
    expect(player).toContain("nativeControls={false}");
    expect(player).toContain("fullscreenOptions={{ enable: false }}");
    expect(player).not.toContain("enterFullscreen");
    expect(player).toContain("<VideoBar");
    // The viewer's video fills the screen under the bars, its controls over it, coming and going with them.
    const viewer = src("features/files/ImageViewer.tsx");
    expect(viewer).not.toContain("videoFrame");
    expect(viewer).toContain("<VideoChrome visible={chrome} drag={drag} bottom={barsBottom}>");
    expect(src("features/lightbox/Lightbox.tsx")).toContain("area={full}");
  });
});

describe("a document's head", () => {
  test("a file is a pushed screen: the native bar holds its name and its line, Send a copy and the ⋯", () => {
    // Pushed, never a full-screen modal: the app's sheets, menus and toasts live at the root, under a modal.
    expect(ownOptionsOf("file/[id]")).toBe("solid,");
    const viewer = src("features/files/DocumentViewer.tsx");
    expect(viewer).toContain("<PushedHeader");
    expect(viewer).toContain('title={info?.name ?? ""}');
    // Who sees a private one first, where a narrow bar's ellipsis can't take it, then what it is and who sent it.
    expect(viewer).toContain(
      '[keepWhole(whoSees(t, detail, dir.nameOf, meId) ?? ""), line(info, [dir.nameOf(detail.createdBy)])]',
    );
    expect(viewer).toContain("actions={bar}");
    // The system's share sheet says what it does; the ⋯ is the system's menu on iOS and the app's list on Android.
    expect(viewer).toContain('label: t("mobile.files.sendCopy")');
    expect(viewer).toContain("menu: choices,");
    expect(viewer).toContain('onPress: () => chooseAction(info?.name ?? "", choices, t("mobile.common.cancel"))');
    // No bar drawn by the screen, no toast host of its own, no buttons docked under the file.
    for (const gone of ["ToastHost", "styles.top", "styles.bar", "insets.top", 'icon="x"'])
      expect({ gone, there: viewer.includes(gone) }).toEqual({ gone, there: false });
  });

  test("Copiar texto says it copied, with a tap; it's in the ⋯ once the text is read", () => {
    const viewer = src("features/files/DocumentViewer.tsx");
    const copy = viewer.slice(viewer.indexOf("const copy = () => {"), viewer.indexOf("const inDrive ="));
    expect(copy).toContain("if (ok) successHaptic();");
    // Its word is copyText's to say, only where the system doesn't (Android 13 and later say it themselves).
    expect(copy).toContain('confirm: () => toast({ title: t("contextMenu.textCopied"), icon: "copy" })');
    // A refusal is said everywhere.
    expect(copy).toContain('else toast({ title: t("mobile.app.failed"), icon: "x" });');
    expect(viewer).toContain("...(textual && text.data !== undefined");
  });

  test("a file's link from its share sheet: the word that it copied is copyText's, a refusal is said everywhere", () => {
    const sheet = src("features/files/ShareSheet.tsx");
    const copy = sheet.slice(sheet.indexOf("const copy = async () => {"), sheet.indexOf("const keep = () =>"));
    expect(copy).toContain('confirm: () => toast({ title: t("share.copied"), icon: "link" }),');
    expect(copy).toContain("if (ok) successHaptic();");
    expect(copy).toContain('else toast({ title: t("mobile.app.failed"), icon: "x" });');
  });

  test("a generated filename stays out of the sender and date, with full details available to the reader", () => {
    const name = "image-20261017110000-332211.png";
    expect(viewerHeading("Ada", name, "Today 11:00", "Only you and Ada")).toEqual({
      title: "Ada",
      subtitle: "Today 11:00",
      spoken: `Ada, ${name}, Today 11:00, Only you and Ada`,
    });
    expect(viewerHeading("", name, "Yesterday", null)).toEqual({
      title: name,
      subtitle: "Yesterday",
      spoken: `${name}, Yesterday`,
    });
  });

  test("the viewer's ⋯: keeping it, where it lives, who sees it, in that order and only what applies", () => {
    const keys = (view: Parameters<typeof viewerMenu>[0], inDrive: boolean, canShow: boolean) =>
      viewerMenu(view, inDrive, canShow).map((c) => `${c.section}:${c.key}`);
    expect(keys("image", true, true)).toEqual([
      "keep:photos",
      "keep:copyImage",
      "keep:download",
      "where:show",
      "where:drive",
      "who:share",
    ]);
    // Over its own conversation there is nothing to show it in; a video has no picture to copy.
    expect(keys("video", true, false)).toEqual(["keep:photos", "keep:download", "where:drive", "who:share"]);
    expect(keys("image", false, false)).toEqual(["keep:photos", "keep:copyImage", "keep:download"]);
    expect(keys("other", false, true)).toEqual(["keep:download", "where:show"]);
    // Its details not come yet: only what works from the message's reference.
    expect(keys(null, true, true)).toEqual(["keep:download"]);
  });

  test("the viewer's strip: the one in sight at its own shape in the middle, its neighbours thin and even", () => {
    const { thin, apart, around, min, max } = STRIP.ios;
    const frames = stripFrames(5, 2, 1.5, 195, "ios");
    expect(frames[2]).toEqual({ left: 195 - 30, width: 60 });
    // The neighbours `around` from it, then `apart` from each other, all thin.
    expect(frames[1]).toEqual({ left: 165 - around - thin, width: thin });
    expect(frames[0]).toEqual({ left: 165 - around - thin - apart - thin, width: thin });
    expect(frames[3]).toEqual({ left: 225 + around, width: thin });
    expect(frames[4]).toEqual({ left: 225 + around + thin + apart, width: thin });
    // Very tall or very wide pictures keep the frame between its least and its most; unknown is square.
    expect(stripFrames(1, 0, 0.2, 100, "ios")[0]?.width).toBe(min);
    expect(stripFrames(1, 0, 9, 100, "ios")[0]?.width).toBe(max);
    expect(stripFrames(1, 0, null, 100, "ios")[0]?.width).toBe(40);
    // Android: even squares, the one in sight centred.
    const { size, step } = STRIP.android;
    expect(stripFrames(3, 1, 2, 180, "android")).toEqual([
      { left: 180 - size / 2 - step, width: size },
      { left: 180 - size / 2, width: size },
      { left: 180 - size / 2 + step, width: size },
    ]);
  });

  test("a file on its way into the Drive holds a card's place, its name and a spinner, until it's there", () => {
    const upload = src("features/drive/useDriveUpload.ts");
    expect(upload).toContain("setUploading(a.name);");
    expect(upload).toContain("return { busy: uploading !== null, uploading, pick: () => void pick() };");
    const screen = src("features/drive/DriveScreen.tsx");
    expect(screen).toContain("<UploadingCard name={uploader.uploading} />");
    const card = src("features/drive/DriveCard.tsx");
    expect(card).toContain('{t("mobile.chat.uploading")}');
    expect(card).toContain("<ActivityIndicator color={c.faint} />");
  });

  test("among files a picture is only the picture, a file keeps its name whole", () => {
    const tile = src("features/files/AttachmentTile.tsx");
    // The foot (icon, name, kind and size) only under a file; a picture's name and size are what VoiceOver says.
    expect(tile).toMatch(/\{picture \? null : \(\s*<View style=\{styles\.foot\}>/);
    expect(tile).toMatch(/accessibilityLabel=\{`\$\{name\}, \$\{meta\}`\}/);
    // Known to be a picture by its name before it loads, so it never sheds a foot once it does.
    expect(tile).toContain('const picture = info ? info.view === "image" : seen;');
    const foot = tile.slice(tile.indexOf("<View style={styles.foot}>"), tile.indexOf("function fileIconOf("));
    expect(foot).not.toContain("numberOfLines");
    expect(foot).toContain('<LineIcon name={icon} size={14} color={c.faint} variant="footnote" />');
  });

  test("the line under a file's name breaks between its facts, never inside one", () => {
    const files = readFileSync(join(import.meta.dir, "../../src/features/files/MessageFiles.tsx"), "utf8");
    expect(files.slice(files.indexOf("export function useFileLine("))).toMatch(
      /\]\s*\.map\(keepWhole\)\s*\.join\(" · "\)/,
    );
  });

  test("a chart opened whole: × alone on the bar, its title on a row of its own under it, never cut", () => {
    const chart = readFileSync(join(import.meta.dir, "../../src/features/chat/ChartCard.tsx"), "utf8");
    // The task sheets' bar with no title: × alone (the chart's own bar, not the one over "nothing to show").
    const shown = chart.indexOf("stickyHeaderIndices={[0]}");
    const bar = chart.slice(chart.indexOf("<SheetBar", shown), chart.indexOf("{chart.spec.title}", shown));
    expect(bar).toStartWith("<SheetBar onClose={() => router.back()} />");
    expect(bar).not.toContain("title=");
    expect(bar).not.toContain("numberOfLines");
    expect(chart).not.toContain("sheetSpacer");
    // The scroll view is the sheet's first child, the bar pinned in it: a form sheet sizes its first scroll view to
    // the whole sheet, and a bar standing before it was drawn over the chart.
    const sheet = chart.slice(
      chart.indexOf("export function ChartSheet()"),
      chart.indexOf("export function ChartView("),
    );
    expect(sheet.slice(sheet.lastIndexOf("return (")).trimStart()).toMatch(/^return \(\s*<ScrollView\b/);
    expect(sheet).toContain("stickyHeaderIndices={[0]}");
  });

  test("a browser profile's sign-in screen keeps its line whole: the bar says the title, the line wraps under it", () => {
    const screen = readFileSync(join(import.meta.dir, "../../src/features/browser/ProfileLoginScreen.tsx"), "utf8");
    // The native bar's title, and no drawn bar of its own.
    expect(screen).toContain("<PushedHeader");
    expect(screen).not.toContain("styles.top");
    // Where it runs and who waits: a line in the page, never the bar's one cut line.
    const line = screen.slice(screen.indexOf('<Text variant="footnote"'), screen.indexOf("<BrowserCard"));
    expect(line).toContain("browser.profiles.controlSubOn");
    expect(line).not.toContain("numberOfLines");
  });
});

describe("a message with many files", () => {
  test("folds long document batches and puts four videos in the same space as four photos", () => {
    expect([1, 5, 6, 7, 97].map((n) => filesShown(n))).toEqual([1, 5, 6, 5, 5]);
    const files = Array.from({ length: 97 }, (_, i) => ({ id: String(i), title: `${i}.mp4` }));
    const album = messageAlbum(files, isMediaFile);
    expect(album?.tiles).toEqual(files.slice(0, 4));
    expect(album?.moreMedia).toBe(93);
    expect(album?.media).toEqual(files);
  });
});

describe("an album's own screen", () => {
  const photo = (id: string) => ({ ref: { id, title: `${id}.jpg` }, ratio: 4 / 3 });
  test("names the files as the viewer does, their shapes, the one tapped and the message", () => {
    const route = albumRoute(
      [photo("a"), { ref: { id: "b", title: "b.mp4", version: 3 }, ratio: undefined }, photo("c")],
      1,
      { channelId: "ch", messageId: "m1", threadId: null },
    );
    expect(route.pathname).toBe("/album");
    expect(route.params).toEqual({ files: "a~i,b@3~v,c~i", r: "1.333,,1.333", at: "1", c: "ch", m: "m1" });
    expect(decodeFileList(route.params.files)).toEqual([
      { id: "a", view: "image" },
      { id: "b", version: 3, view: "video" },
      { id: "c", view: "image" },
    ]);
    expect(decodeRatios(route.params.r, 3)).toEqual([1.333, null, 1.333]);
  });

  test("keeps the tapped one inside the list and a thread's reply in its thread", () => {
    const from = { channelId: "ch", messageId: "m2", threadId: "root" };
    expect(albumRoute([photo("a"), photo("b")], 9, from).params).toMatchObject({ at: "1", t: "root" });
    expect(albumRoute([photo("a")], -3, null).params).toEqual({ files: "a~i", r: "1.333", at: "0" });
  });

  test("reads only sensible shapes back, one per file", () => {
    expect(decodeRatios("2,abc,,0,-1,99,0.01", 8)).toEqual([2, null, null, null, null, 4, 0.25, null]);
    expect(decodeRatios(undefined, 2)).toEqual([null, null]);
  });

  test("lays a picture out at its own shape, a tall one cropped, an unknown one square", () => {
    expect(albumItemHeight(358, 4 / 3)).toBe(269);
    expect(albumItemHeight(358, 9 / 16)).toBe(Math.round(358 * ALBUM_TALLEST));
    expect(albumItemHeight(358, null)).toBe(358);
    const at = albumOffsets([269, 201, 358], 8);
    expect(at).toEqual([
      { offset: 0, length: 269 },
      { offset: 277, length: 201 },
      { offset: 486, length: 358 },
    ]);
  });

  test("counts its pictures and videos", () => {
    expect(albumCounts(["image", "video", undefined, "image"])).toEqual({ photos: 3, videos: 1 });
    expect(albumCounts(["video", "video"])).toEqual({ photos: 0, videos: 2 });
  });
});
