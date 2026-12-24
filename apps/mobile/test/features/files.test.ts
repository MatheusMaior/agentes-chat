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
  albumEdge,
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

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

type Input = Pick<ArtifactDetail, "kind" | "title" | "content">;
const upload = (name: string, contentType: string, size = 1000, text?: string): Input => ({
  kind: "file",
  title: name,
  content: { kind: "file", name, contentType, size, sha256: "x", ...(text !== undefined ? { text } : {}) },
});

test("a preview's line is cut on the side its alignment leaves", () => {
  expect(cropLine()).toEqual({ width: 4000, alignSelf: "flex-start", textAlign: "left" });
  expect(cropLine("c")).toEqual({ width: 4000, alignSelf: "center", textAlign: "center" });
  expect(cropLine("r")).toEqual({ width: 4000, alignSelf: "flex-end", textAlign: "right" });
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

  test("a video's cover is a moment into it, never its first frame (often black), and its name says it is one", () => {
    expect([stillAt(0), stillAt(10), stillAt(600)]).toEqual([0, 2, 2]);
    expect(stillAt(3)).toBeCloseTo(0.6, 9);
    expect(mediaViewOf({ id: "a", title: "clip.MOV" })).toBe("video");
    expect(mediaViewOf({ id: "a", title: "foto.heic" })).toBe("image");
    expect(mediaViewOf({ id: "a", title: "Plano" })).toBeUndefined();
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

  test("a file whose name doesn't say what it is gets its details before it opens: a video never flashes the file screen", () => {
    expect(whereKnown({ id: "a", title: "clip.mp4" })).toBe(true);
    expect(whereKnown({ id: "a", title: "notes.md" })).toBe(true);
    expect(whereKnown({ id: "a", title: "Video do lancamento" })).toBe(false);
    expect(whereKnown({ id: "a", title: "take.mkv" })).toBe(false);
    expect(whereKnown({ id: "a", title: "Plan", kind: "document" })).toBe(true);
    for (const f of ["drive/DriveCard.tsx", "search/SearchResults.tsx", "chat/FileRefText.tsx"])
      expect(src(`features/${f}`)).toContain("useOpenFile");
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
});

describe("a document's head", () => {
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

  test("fades under the bar down to where the first item rests, the status bar held", () => {
    // The bar 106 tall with a 62-point status bar, the first item 8 under it: the band ends on the item's top edge.
    expect(albumEdge(106, 62, 8)).toEqual({ band: 114, hold: 62 / 114 });
    expect(albumEdge(0, 62, 8)).toBeNull();
    expect(albumEdge(40, 62, 8)?.hold).toBe(1);
  });
});
