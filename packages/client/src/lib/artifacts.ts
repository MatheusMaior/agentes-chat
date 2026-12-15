import type { ArtifactContent, ArtifactKind, ArtifactRef } from "../api/types";
import { isLiveFileKind } from "../live/types";
import { mediaKindOfArtifact, mediaKindOfType } from "./files";

/**
 * What the Drive filters by, in its order (the server's `sort: "kind"` mirrors it): a block or a poll lives in its
 * conversation (ADR 0113); spreadsheets, presentations and canvases are files like the rest (ADR 0196 §9).
 */
export const ARTIFACT_KINDS: ArtifactKind[] = [
  "document",
  "spreadsheet",
  "slides",
  "canvas",
  "table",
  "diff",
  "diagram",
  "html",
  "file",
];

/** Each kind's design system icon (names from `@agenteschat/ui`'s `IconName`). */
export const KIND_ICON = {
  document: "document",
  table: "table",
  diff: "code",
  diagram: "diagram",
  html: "page",
  file: "file",
  block: "page",
  poll: "check",
  choices: "check",
  spreadsheet: "spreadsheet",
  slides: "slides",
  canvas: "canvas",
} as const satisfies Record<ArtifactKind, string>;

export const isArtifactKind = (v: unknown): v is ArtifactKind => ARTIFACT_KINDS.includes(v as ArtifactKind);

/** What lives in its conversation as a card, never a file's tile (ADR 0113): its height is what it holds. */
export const isCardKind = (v: unknown): v is "block" | "poll" | "choices" =>
  v === "block" || v === "poll" || v === "choices";

/**
 * The whole text a viewer's "Copiar texto" takes: a document's Markdown, an HTML page's source, a diagram's Mermaid,
 * a text file's text (code, JSON, Markdown, HTML…, as the server sends it for a file small enough to show). None for
 * anything else: a live file's content is only its card's preview, never its whole text (ADR 0196 §7).
 */
export function artifactText(content: ArtifactContent): string | undefined {
  if (content.kind === "document") return content.markdown;
  if (content.kind === "html") return content.html;
  if (content.kind === "diagram") return content.mermaid;
  return content.kind === "file" ? content.text : undefined;
}

/**
 * Files a message shows before "+ N files", which opens the viewer on the rest: a message that carries dozens (a
 * person's batch of photos, an older reply) stays readable and loads only these. The web and the phone share it.
 */
export const MESSAGE_FILES_SHOWN = 5;
/** An album keeps four photos or videos in view. Extra files keep their own rows below it. */
export const ALBUM_TILES = 4;

export function messageAlbum<T>(items: readonly T[], isMedia: (item: T) => boolean) {
  const media: T[] = [];
  const files: T[] = [];
  for (const item of items) (isMedia(item) ? media : files).push(item);
  if (media.length < 2) return null;
  const tiles = media.slice(0, ALBUM_TILES);
  const rows = files.slice(0, 2);
  return { media, tiles, rows, moreMedia: media.length - tiles.length, moreFiles: files.length - rows.length };
}

/** How many of `count` files show: all of them up to one past `max` ("+ 1" would only take the last one's place). */
export const filesShown = (count: number, max = MESSAGE_FILES_SHOWN) => (count > max + 1 ? max : count);

/**
 * `message.meta.artifacts` entries we can show: each file once, at its newest version (where it first came). A live
 * file may come without one (it is drawn as it is now, ADR 0196 §7) when the entry says its kind.
 */
export function artifactRefs(meta: Record<string, unknown> | undefined): ArtifactRef[] {
  const list = meta?.artifacts;
  if (!Array.isArray(list)) return [];
  const byId = new Map<string, ArtifactRef>();
  for (const r of list) {
    if (!r || typeof r !== "object" || typeof r.id !== "string") continue;
    if (typeof r.version !== "number" && r.deleted !== true && !isLiveFileKind(r.kind)) continue;
    const seen = byId.get(r.id) as { version?: number } | undefined;
    // Same file again: the newer version wins, in the first one's place.
    if (!seen || (typeof r.version === "number" && r.version >= (seen.version ?? 0))) byId.set(r.id, r as ArtifactRef);
  }
  return [...byId.values()];
}

/**
 * The file whose comments are a message's talk (ADR 0199, addendum of 2026-12-14): the one picture, video, PDF or page
 * it carries, when it carries only that. Such a message shows the file's comments line and no thread line, and
 * "Responder" opens the comments. `artifactOf` reads a file as the app holds it: a page is told only by it.
 */
export function talkFileOf(
  refs: ArtifactRef[],
  artifactOf: (id: string) => Parameters<typeof mediaKindOfArtifact>[0],
): string | null {
  const [one, ...rest] = refs;
  if (!one || rest.length > 0 || one.deleted) return null;
  return (mediaKindOfType(one.contentType) ?? mediaKindOfArtifact(artifactOf(one.id))) ? one.id : null;
}

// ── Diffs ────────────────────────────────────────────────────────────────────

export type PatchLine =
  | { kind: "same" | "add" | "del"; text: string; old: number | null; new: number | null }
  | { kind: "hunk"; text: string; old: null; new: null };

/** Unified patch hunks → lines with old/new line numbers. */
export function parsePatch(patch: string): PatchLine[] {
  const out: PatchLine[] = [];
  let oldN = 0;
  let newN = 0;
  for (const raw of patch.replace(/\r\n?/g, "\n").split("\n")) {
    if (raw.startsWith("--- ") || raw.startsWith("+++ ") || raw.startsWith("diff ") || raw.startsWith("index "))
      continue;
    const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunk) {
      oldN = Number(hunk[1]);
      newN = Number(hunk[2]);
      out.push({ kind: "hunk", text: raw, old: null, new: null });
      continue;
    }
    if (raw.startsWith("\\")) continue; // "\ No newline at end of file"
    if (raw.startsWith("+")) out.push({ kind: "add", text: raw.slice(1), old: null, new: newN++ });
    else if (raw.startsWith("-")) out.push({ kind: "del", text: raw.slice(1), old: oldN++, new: null });
    else if (raw.startsWith(" ") || (raw === "" && out.length > 0)) {
      out.push({ kind: "same", text: raw.slice(1), old: oldN++, new: newN++ });
    }
  }
  // A trailing newline in the patch is not a context line.
  while (out.length && out[out.length - 1]?.kind === "same" && out[out.length - 1]?.text === "") out.pop();
  return out;
}

export function patchCounts(patch: string) {
  let added = 0;
  let removed = 0;
  for (const l of parsePatch(patch)) {
    if (l.kind === "add") added++;
    if (l.kind === "del") removed++;
  }
  return { added, removed };
}

export interface SideRow {
  hunk?: string;
  left: { n: number; text: string; kind: "same" | "del" } | null;
  right: { n: number; text: string; kind: "same" | "add" } | null;
}

/** Pairs removed and added lines of each change block for the side-by-side view. */
export function sideBySide(lines: PatchLine[]): SideRow[] {
  const rows: SideRow[] = [];
  let dels: PatchLine[] = [];
  let adds: PatchLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
      const d = dels[i];
      const a = adds[i];
      rows.push({
        left: d ? { n: d.old ?? 0, text: d.text, kind: "del" } : null,
        right: a ? { n: a.new ?? 0, text: a.text, kind: "add" } : null,
      });
    }
    dels = [];
    adds = [];
  };
  for (const l of lines) {
    if (l.kind === "del") dels.push(l);
    else if (l.kind === "add") adds.push(l);
    else {
      flush();
      if (l.kind === "hunk") rows.push({ hunk: l.text, left: null, right: null });
      else
        rows.push({
          left: { n: l.old ?? 0, text: l.text, kind: "same" },
          right: { n: l.new ?? 0, text: l.text, kind: "same" },
        });
    }
  }
  flush();
  return rows;
}

// ── Tables ───────────────────────────────────────────────────────────────────

export function toCsv(columns: string[], rows: string[][]) {
  const q = (v: string) => (/[",\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [columns, ...rows].map((r) => r.map((c) => q(c ?? "")).join(",")).join("\n");
}

/** Number-aware sort ("1.234,5", "31", "2,6"), then text (locale). */
export function sortRows(rows: string[][], col: number, dir: "asc" | "desc", locale: string) {
  const num = (v: string) => {
    const s = v.trim().replace(/\s/g, "");
    if (!/^[-+]?[\d.,]+%?$/.test(s)) return null;
    const normalized = s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s;
    const n = Number.parseFloat(normalized);
    return Number.isNaN(n) ? null : n;
  };
  const sorted = [...rows].sort((a, b) => {
    const x = a[col] ?? "";
    const y = b[col] ?? "";
    const nx = num(x);
    const ny = num(y);
    const c = nx !== null && ny !== null ? nx - ny : x.localeCompare(y, locale, { sensitivity: "base" });
    return dir === "asc" ? c : -c;
  });
  return sorted;
}

// ── Files ────────────────────────────────────────────────────────────────────

/** The name a download gets. Without the content (a Drive list row), uploaded files go by their title. */
export function fileName(title: string, content: ArtifactContent | { kind: ArtifactKind }, table: "csv" = "csv") {
  // Uploaded files keep their original name.
  if (content.kind === "file") return "name" in content ? content.name : title;
  const slug =
    title
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^\w]+/g, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase() || "arquivo";
  const ext = {
    // A document is a live file (ADR 0200): it downloads as Word unless another format is asked for.
    document: "docx",
    table,
    diff: "patch",
    diagram: "mmd",
    html: "html",
    block: "html",
    poll: "json",
    choices: "json",
    // A live file downloads as what other apps open (ADR 0198).
    spreadsheet: "xlsx",
    slides: "pptx",
    canvas: "json",
  }[content.kind];
  return `${slug}.${ext}`;
}

/** The start of a document for a tile's cover: at most `max` characters, cut at a line (never half a block's marks). */
export function documentStart(markdown: string, max: number) {
  if (markdown.length <= max) return markdown;
  const cut = markdown.slice(0, max);
  const line = cut.lastIndexOf("\n");
  return line > max / 2 ? cut.slice(0, line) : cut;
}

/** The first `limit` lines of a CSV or TSV, quotes understood ("a, b" in quotes is one cell). */
export function parseDelimited(text: string, sep: string, limit: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length && rows.length < limit; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (rows.length < limit && (cell || row.length)) rows.push([...row, cell]);
  return rows;
}

/** First lines of a document, without Markdown marks or code (card preview). */
export function documentPreview(markdown: string, lines = 3) {
  const out: string[] = [];
  let fenced = false;
  for (const raw of markdown.split("\n")) {
    if (/^\s*```/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const l = raw
      .replace(/^#{1,6}\s+/, "")
      .replace(/^\s*([-*+>]|\d+[.)])\s+/, "")
      .replace(/[*_`]/g, "")
      .trim();
    if (l) out.push(l);
    if (out.length === lines) break;
  }
  return out;
}
