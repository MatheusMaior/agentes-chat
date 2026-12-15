import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_PREVIEW_BYTES } from "@agenteschat/client/lib/files";
import { documentPage, documentText, documentTooLarge } from "../../src/features/files/document-preview";
import { fileInfo, textChunks } from "../../src/features/files/logic";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

test("a page opens as a page: an HTML file or an agent's page, never its source", () => {
  const file = (name: string, contentType: string) =>
    fileInfo({ kind: "file", title: name, content: { kind: "file", name, contentType, size: 1 } } as never);
  expect(file("painel.html", "text/html").view).toBe("html");
  expect(file("painel.htm", "application/octet-stream").view).toBe("html");
  expect(file("notes.txt", "text/plain").view).toBe("text");
  expect(fileInfo({ kind: "html", title: "Painel", content: { kind: "html", html: "<p>x</p>" } } as never).view).toBe(
    "html",
  );
  const viewer = src("features/files/DocumentViewer.tsx");
  expect(viewer).toMatch(/info\.view === "html" \? \(\s*<HtmlPage detail=\{detail\} \/>/);
  // Apart from the app, as every page an agent writes: the blocks' isolated web view, the network cut off.
  expect(viewer).toContain("isolatedPage(html, PAGE_HEAD)");
  expect(viewer).toContain("{...ISOLATED_WEB_VIEW}");
  expect(src("features/blocks/LiveBlock.tsx")).toContain("{...ISOLATED_WEB_VIEW}");
  // A page that touches the storage it has none of here keeps drawing: stand-ins run before its own head.
  expect(viewer).toMatch(/const PAGE_HEAD = `<meta name="viewport"[^`]*\$\{STORAGE_STANDINS\}`;/);
  const blocks = src("features/blocks/logic.ts");
  for (const what of ['["localStorage","sessionStorage"]', 'Object.defineProperty(document,"cookie"'])
    expect(blocks).toContain(what);
});

test("a page's end clears the home indicator and Android's navigation bar", () => {
  const viewer = src("features/files/DocumentViewer.tsx");
  const page = viewer.slice(
    viewer.indexOf("function HtmlPage("),
    viewer.indexOf("\n}\n", viewer.indexOf("function HtmlPage(")),
  );
  // Android: a web view has no content inset, so the page stops over a band as tall as the bar, on the page's white.
  expect(page).toContain('Platform.OS === "android" && html !== undefined ? (');
  expect(page).toContain("<View style={[styles.white, { height: insets.bottom }]} />");
  // iOS: the page scrolls under the home indicator and ends above it.
  const html = viewer.slice(viewer.indexOf("function IsolatedHtml("));
  expect(html).toContain('contentInsetAdjustmentBehavior="automatic"');
});

test("a long text shows in pieces the phone can draw, nothing lost", () => {
  const text = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join("\n");
  const pieces = textChunks(text);
  expect(pieces.length).toBeGreaterThan(5);
  expect(pieces.join("\n")).toBe(text);
  expect(textChunks("")).toEqual([""]);
  expect(textChunks("a\nb")).toEqual(["a\nb"]);
});

test("a line longer than a piece (minified, data on one line) is cut into pieces too, never inside one character", () => {
  const long = "x".repeat(20_000);
  const pieces = textChunks(`${long}\nend`);
  expect(pieces.every((p) => p.length <= 6000)).toBe(true);
  expect(pieces).toEqual(["x".repeat(6000), "x".repeat(6000), "x".repeat(6000), `${"x".repeat(2000)}\nend`]);
  // Cut inside a line only between pieces: what is drawn is the text, nothing lost.
  expect(pieces.join("").replace("\nend", "end")).toBe(`${long}end`);
  // An emoji where the cut falls stays whole, in the next piece.
  const emoji = textChunks(`${"a".repeat(5999)}😀bc`);
  expect(emoji).toEqual(["a".repeat(5999), "😀bc"]);
});

test("a JSON file opens formatted, in chunks just like its source, keeping long numbers intact", () => {
  const source = `[${Array.from({ length: 400 }, () => '{"id":99999999999999999999}').join(",")}]`;
  for (const [name, type] of [
    ["records.json", ""],
    ["records", "application/json"],
  ] as const) {
    const { language, formatted } = documentText(name, type, source);
    expect(language).toBe("json");
    expect(formatted).toContain('"id": 99999999999999999999');
    const pieces = textChunks(formatted ?? "");
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("\n")).toBe(formatted);
    expect(textChunks(source).join("")).toBe(source);
  }
});

test("the source toggle only appears when formatting changes the file", () => {
  expect(documentText("a.json", "", '{\n  "a": 1\n}')).toEqual({ language: "json", formatted: null });
  expect(documentText("a.json", "", "{broken")).toEqual({ language: "json", formatted: null });
  expect(documentText("a.txt", "", "[1,2]")).toEqual({ language: "", formatted: null });
  expect(documentText("a.ts", "", "const i = 0").language).toBe("ts");
});

test("an HTML or Word preview can recover from eviction once and never loops through a crash", () => {
  const restored = documentPage("open", "discarded");
  expect(restored).toBe("restored");
  expect(documentPage(restored, "discarded")).toBe("failed");
  expect(documentPage("open", "error")).toBe("failed");
  expect(documentPage("failed", "discarded")).toBe("failed");
  expect(documentPage("failed", "retry")).toBe("open");
});

test("only previews that load the full text become download-only beyond the shared byte limit", () => {
  for (const view of ["text", "markdown", "html"] as const) {
    expect(documentTooLarge({ view, size: MAX_PREVIEW_BYTES })).toBe(false);
    expect(documentTooLarge({ view, size: MAX_PREVIEW_BYTES + 1 })).toBe(true);
  }
  for (const view of ["audio", "video", "pdf", "word", "sheet", "deck", "live"] as const)
    expect(documentTooLarge({ view, size: MAX_PREVIEW_BYTES + 1 })).toBe(false);
  expect(documentTooLarge(null)).toBe(false);
  expect(documentTooLarge({ view: "html", size: null }, "<p>small page</p>")).toBe(false);
  expect(documentTooLarge({ view: "html", size: null }, "界".repeat(Math.ceil(MAX_PREVIEW_BYTES / 3)))).toBe(true);
});

test("costly JSON stays readable as raw highlighted source without allocating a formatted copy", () => {
  const dense = `["${"x".repeat(300000)}"]`;
  const deep = `${"[".repeat(800)}1${"]".repeat(800)}`;
  for (const source of [dense, deep]) {
    expect(documentText("a.json", "", source)).toEqual({ language: "json", formatted: null });
    expect(textChunks(source).join("")).toBe(source);
  }
  // Indentation only follows structure. Brackets and escaped quotes in strings do not increase depth.
  const quoted = JSON.stringify({ brackets: '"['.repeat(800) });
  expect(documentText("a.json", "", quoted).formatted).toContain('"brackets": ');
});
