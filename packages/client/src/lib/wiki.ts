import type { WikiAudience, WikiBulkTarget, WikiImportSource, WikiPageSummary } from "../api/types";
import { headingId, parseMarkdown, wikiLinksIn } from "./markdown";

/** "Guia de deploy" → "guia-de-deploy" (unique in the org, like the backend; the folder isn't in it). */
export const wikiSlug = (title: string) =>
  leafTitle(title)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** `Página#seção` → { title: "Página", section: "seção" }. */
export function splitSection(title: string) {
  const at = title.indexOf("#");
  return at < 0 ? { title, section: null } : { title: title.slice(0, at).trim(), section: title.slice(at + 1).trim() };
}

/** The last part of a path title: "Processos/Deploy" → "Deploy". */
export function leafTitle(title: string) {
  return title.split("/").pop()?.trim() || title;
}

/** The title a page's slug spells, for a link to a page that doesn't exist yet: "processos/deploy-final" → "deploy final". */
export const titleOfSlug = (slug: string) => leafTitle(slug.split("/").pop()?.replace(/-/g, " ") ?? "");

/** Resolves a `[[link]]` title against the pages: by title (case and accents ignored) or by slug. */
export function resolveWikiLink<T extends { slug: string; title: string; folder: string }>(
  pages: T[],
  title: string,
): T | undefined {
  const fold = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();
  const want = fold(splitSection(title).title);
  const slug = wikiSlug(splitSection(title).title);
  return (
    pages.find((p) => fold(p.title) === want) ??
    pages.find((p) => fold(p.folder ? `${p.folder}/${p.title}` : p.title) === want) ??
    pages.find((p) => p.slug === slug)
  );
}

export { wikiLinksIn };

/** The outline: headings with their anchor ids. */
export const outlineOf = (body: string) =>
  parseMarkdown(body)
    .filter((b): b is { type: "heading"; level: number; text: string } => b.type === "heading")
    .map((b) => ({ level: b.level, text: b.text, id: `h-${headingId(b.text)}` }));

/** Folders as a tree: { name, path, folders, pages }. */
export interface WikiFolder<T> {
  name: string;
  path: string;
  folders: WikiFolder<T>[];
  pages: T[];
}

export function wikiTree<T extends { folder: string; title: string }>(pages: T[]): WikiFolder<T> {
  const root: WikiFolder<T> = { name: "", path: "", folders: [], pages: [] };
  for (const p of pages) {
    let node = root;
    for (const part of p.folder.split("/").filter(Boolean)) {
      const path = node.path ? `${node.path}/${part}` : part;
      let next = node.folders.find((f) => f.name === part);
      if (!next) {
        next = { name: part, path, folders: [], pages: [] };
        node.folders.push(next);
      }
      node = next;
    }
    node.pages.push(p);
  }
  const sort = (f: WikiFolder<T>) => {
    f.folders.sort((a, b) => a.name.localeCompare(b.name));
    f.pages.sort((a, b) => a.title.localeCompare(b.title));
    f.folders.forEach(sort);
  };
  sort(root);
  return root;
}

// The editor (web and phone): the `[[` being typed, and the toolbar's marks.

/** `[[que` right before the caret (no `]]` yet): the link being typed. */
export function wikiQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("[[");
  if (at < 0) return null;
  const query = before.slice(at + 2);
  if (/[\]\n[]/.test(query) || query.length > 80) return null;
  return { start: at, query };
}

/** Wraps the selection (or inserts a placeholder) and returns the new text and selection. */
export function wrapSelection(text: string, start: number, end: number, before: string, after = before, empty = "") {
  const selected = text.slice(start, end) || empty;
  const next = text.slice(0, start) + before + selected + after + text.slice(end);
  return { text: next, start: start + before.length, end: start + before.length + selected.length };
}

/** Prefixes each selected line ("## ", "- ", "- [ ] "). */
export function prefixLines(text: string, start: number, end: number, prefix: string) {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const block = text.slice(lineStart, end);
  const prefixed = block
    .split("\n")
    .map((l) => (l.startsWith(prefix) ? l : prefix + l))
    .join("\n");
  const next = text.slice(0, lineStart) + prefixed + text.slice(end);
  return { text: next, start: start + prefix.length, end: lineStart + prefixed.length };
}

/** Checks or unchecks the task on line `line` (`- [ ]` ↔ `- [x]`); the text as it was when that line is no task. */
export function toggleTask(body: string, line: number): string {
  const lines = body.split("\n");
  const at = lines[line];
  if (at === undefined) return body;
  const next = at.replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]/, (_m, open: string, mark: string) =>
    mark === " " ? `${open}x]` : `${open} ]`,
  );
  if (next === at) return body;
  lines[line] = next;
  return lines.join("\n");
}

export interface Placed {
  slug: string;
  x: number;
  y: number;
}

/** Room a layout keeps inside its box on each side, in the box's units. */
export interface GraphPad {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * A small force-directed layout (no library): nodes repel and never overlap, links pull, a pull to the middle keeps
 * pages with no links in the cloud instead of on the box's walls. The cloud takes the box's shape, then is fitted
 * whole inside it, `pad` in from each side, never blown up past 1.5x (two pages stay a link apart, not a screen).
 * Deterministic (starts on a golden-angle spiral), so the same graph always lands the same way.
 */
export function layoutGraph(
  graph: { nodes: { slug: string }[]; edges: { from: string; to: string }[] },
  width = 720,
  height = 460,
  steps = 240,
  pad: Partial<GraphPad> = {},
): Placed[] {
  const n = graph.nodes.length;
  if (n === 0) return [];
  const { top = 24, right = 24, bottom = 24, left = 24 } = pad;
  const w = Math.max(1, width - left - right);
  const h = Math.max(1, height - top - bottom);
  if (n === 1) return [{ slug: graph.nodes[0]?.slug ?? "", x: Math.round(left + w / 2), y: Math.round(top + h / 2) }];
  const stretch = Math.sqrt(Math.min(3, Math.max(1 / 3, w / h)));
  const index = new Map(graph.nodes.map((node, i) => [node.slug, i]));
  const edges = graph.edges
    .map((e) => [index.get(e.from), index.get(e.to)] as const)
    .filter((e): e is readonly [number, number] => e[0] !== undefined && e[1] !== undefined && e[0] !== e[1]);
  const degree = new Array<number>(n).fill(0);
  for (const [i, j] of edges) {
    degree[i] = (degree[i] ?? 0) + 1;
    degree[j] = (degree[j] ?? 0) + 1;
  }
  /** A link's rest length: the box's room per page, at least room for a name between two linked pages. */
  const link = Math.min(90, Math.max(44, Math.sqrt((w * h) / n) * 0.5));
  /** How close two pages may sit: their dots (drawn 5 + 2.4 * sqrt(links)) and a gap, a name's line for linked ones. */
  const size = degree.map((d) => 5 + Math.sqrt(d) * 2.4 + (d > 0 ? 18 : 6));
  const pos = graph.nodes.map((node, i) => {
    const r = link * 0.7 * Math.sqrt(i + 0.5);
    const a = i * 2.399963;
    return { slug: node.slug, x: Math.cos(a) * r * stretch, y: (Math.sin(a) * r) / stretch, vx: 0, vy: 0 };
  });
  /** Pushes apart every two dots closer than their sizes, last in each step so none ends on another. */
  const collide = () => {
    for (let i = 0; i < n; i++) {
      const a = pos[i] as (typeof pos)[number];
      for (let j = i + 1; j < n; j++) {
        const b = pos[j] as (typeof pos)[number];
        const min = (size[i] ?? 0) + (size[j] ?? 0);
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || 0.01;
        const push = ((min - d) / d) * 0.5;
        a.x += dx * push;
        a.y += dy * push;
        b.x -= dx * push;
        b.y -= dy * push;
      }
    }
  };
  // ponytail: every step is two n² passes, so past about 400 pages a wiki gets fewer (a second or two at the server's 5,000 pages, a
  // rougher layout); a grid or Barnes-Hut pass would keep the full count if big wikis become common.
  const rounds = Math.min(steps, Math.max(20, Math.floor(4e7 / (n * n))));
  const decay = 1 - 0.001 ** (1 / rounds);
  let alpha = 1;
  for (let step = 0; step < rounds; step++) {
    alpha *= 1 - decay;
    for (let i = 0; i < n; i++) {
      const a = pos[i] as (typeof pos)[number];
      for (let j = i + 1; j < n; j++) {
        const b = pos[j] as (typeof pos)[number];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1e-4) {
          dx = (i - j) * 0.01;
          dy = 0.01;
          d2 = dx * dx + dy * dy;
        }
        const f = ((link * link) / Math.max(d2, link * link * 0.04)) * alpha * 0.3;
        a.vx += dx * f;
        a.vy += dy * f;
        b.vx -= dx * f;
        b.vy -= dy * f;
      }
    }
    for (const [i, j] of edges) {
      const a = pos[i] as (typeof pos)[number];
      const b = pos[j] as (typeof pos)[number];
      const dx = b.x + b.vx - a.x - a.vx;
      const dy = b.y + b.vy - a.y - a.vy;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      // A hub's links pull it less than a leaf's, as d3's link force does: hubs keep their place, leaves come in.
      const f = ((d - link) / d) * alpha * 0.5;
      const bias = (degree[i] ?? 1) / ((degree[i] ?? 1) + (degree[j] ?? 1));
      b.vx -= dx * f * bias;
      b.vy -= dy * f * bias;
      a.vx += dx * f * (1 - bias);
      a.vy += dy * f * (1 - bias);
    }
    for (const p of pos) {
      p.vx -= (p.x * alpha * 0.06) / stretch;
      p.vy -= p.y * alpha * 0.06 * stretch;
      p.vx *= 0.6;
      p.vy *= 0.6;
      p.x += p.vx;
      p.y += p.vy;
    }
    collide();
  }
  const xs = pos.map((p) => p.x);
  const ys = pos.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const scale = Math.min(1.5, w / Math.max(x1 - x0, 1), h / Math.max(y1 - y0, 1));
  const cx = left + w / 2 - ((x0 + x1) / 2) * scale;
  const cy = top + h / 2 - ((y0 + y1) / 2) * scale;
  for (const p of pos) {
    p.x = cx + p.x * scale;
    p.y = cy + p.y * scale;
  }
  // A cloud bigger than the box comes in shrunk, and its dots with their room for a name: give it back at the box's
  // scale, inside the box.
  for (let k = 0; k < Math.min(60, rounds); k++) {
    // Links stay short: a page pushed out by a collision brings its linked pages along instead of stretching the line.
    for (const [i, j] of edges) {
      const a = pos[i] as (typeof pos)[number];
      const b = pos[j] as (typeof pos)[number];
      const rest = ((size[i] ?? 0) + (size[j] ?? 0)) * 1.2;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      if (d <= rest) continue;
      const f = ((d - rest) / d) * 0.1;
      a.x += dx * f;
      a.y += dy * f;
      b.x -= dx * f;
      b.y -= dy * f;
    }
    collide();
    for (const p of pos) {
      p.x = Math.max(left, Math.min(left + w, p.x));
      p.y = Math.max(top, Math.min(top + h, p.y));
    }
  }
  return pos.map(({ slug, x, y }) => ({ slug, x: Math.round(x), y: Math.round(y) }));
}

/** About how wide `text` draws at 12px in the app's font: CJK and other wide scripts take a full em. */
export const labelWidth = (text: string, px = 12) => {
  let w = 0;
  for (const ch of text) w += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? px : px * 0.55;
  return Math.ceil(w);
};

/** A dot that may carry a label under it: its middle, its radius and how wide its label draws. */
export interface LabelCandidate {
  id: string;
  x: number;
  y: number;
  r: number;
  width: number;
  /** Always labelled (the dot under the pointer, the biggest hub): a free spot if there is one, else over what it covers. */
  always?: boolean;
  /** May take a new spot when `prior` is given (the hovered page's neighbours); the rest only keep theirs. */
  lit?: boolean;
}

/** Where a label goes: the middle of its box, and its box's top. */
export interface LabelSpot {
  x: number;
  top: number;
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/**
 * Which labels to draw, most important first (`items` in that order): under its dot, else over it, beside it, or
 * shifted to a side under or over it, kept off every label already placed and every dot in `dots`, whole inside
 * `width` x `height` (moved in at the sides). A dot outside the box gets none, and one that fits nowhere goes without.
 * With `prior` (the resting placement), labels stay where they were while the pointer moves: only `always` and `lit`
 * items look for a spot, the rest keep theirs while it is free and otherwise hide.
 */
export function placeLabels(
  items: LabelCandidate[],
  width: number,
  height: number,
  { line = 16, dots = items, prior }: { line?: number; dots?: LabelCandidate[]; prior?: Map<string, LabelSpot> } = {},
): Map<string, LabelSpot> {
  const placed: Box[] = [];
  const out = new Map<string, LabelSpot>();
  const gap = 4;
  const clear = (box: Box) =>
    box.y0 >= 0 &&
    box.y1 <= height &&
    !placed.some((b) => b.x0 < box.x1 && box.x0 < b.x1 && b.y0 < box.y1 && box.y0 < b.y1);
  // Its own dot too: a label beside it, moved in at the box's side, would land on it.
  const free = (box: Box) =>
    clear(box) &&
    !dots.some((o) => o.x + o.r > box.x0 && o.x - o.r < box.x1 && o.y + o.r > box.y0 && o.y - o.r < box.y1);
  for (const it of items) {
    if (it.x < 0 || it.x > width || it.y < 0 || it.y > height) continue;
    const half = it.width / 2;
    const inside = (x: number) => Math.max(half + gap, Math.min(width - half - gap, x));
    const under = it.y + it.r + 2;
    const over = it.y - it.r - 2 - line;
    const was = prior?.get(it.id);
    const search = !prior || it.always || it.lit;
    const spots: LabelSpot[] = [
      ...(was ? [was] : []),
      ...(search
        ? [
            { x: inside(it.x), top: under },
            { x: inside(it.x), top: over },
            { x: inside(it.x + it.r + gap + half), top: it.y - line / 2 },
            { x: inside(it.x - it.r - gap - half), top: it.y - line / 2 },
            { x: inside(it.x + half - it.r), top: under },
            { x: inside(it.x - half + it.r), top: under },
            { x: inside(it.x + half - it.r), top: over },
            { x: inside(it.x - half + it.r), top: over },
          ]
        : []),
    ];
    const boxOf = (s: LabelSpot) => ({ x0: s.x - half - gap, x1: s.x + half + gap, y0: s.top, y1: s.top + line });
    const spot =
      spots.find((s) => free(boxOf(s))) ?? (it.always ? (spots.find((s) => clear(boxOf(s))) ?? spots[0]) : undefined);
    if (!spot) continue;
    placed.push(boxOf(spot));
    out.set(it.id, spot);
  }
  return out;
}

/** What someone may do with a wiki page or folder. */
export type WikiLevel = "none" | "view" | "edit";

/** Who sees and who edits a page or a folder, as the server takes it: `null` lists mean everyone. */
export interface WikiAccess {
  audience: WikiAudience | null;
  agentIds: string[] | null;
  editors: WikiAudience | null;
  agentEditorIds: string[] | null;
}

/** The same as the "Quem vê" form holds it: a level for everyone, and one per role, person and agent. */
export interface WikiAccessDraft {
  people: WikiLevel;
  agents: WikiLevel;
  roles: Record<string, WikiLevel>;
  users: Record<string, WikiLevel>;
  agentRows: Record<string, WikiLevel>;
}

export const OPEN_WIKI_ACCESS: WikiAccess = { audience: null, agentIds: null, editors: null, agentEditorIds: null };

const rowLevels = (seen: string[] | null, editors: string[] | null) => {
  const rows: Record<string, WikiLevel> = {};
  for (const id of seen ?? []) rows[id] = !editors || editors.includes(id) ? "edit" : "view";
  if (!seen) for (const id of editors ?? []) rows[id] = "edit";
  return rows;
};

const baseLevel = (seen: unknown, editors: unknown): WikiLevel => (seen ? "none" : editors ? "view" : "edit");

export function wikiAccessDraft(a: WikiAccess): WikiAccessDraft {
  return {
    people: baseLevel(a.audience, a.editors),
    agents: baseLevel(a.agentIds, a.agentEditorIds),
    roles: rowLevels(a.audience?.roleIds ?? null, a.editors?.roleIds ?? null),
    users: rowLevels(a.audience?.userIds ?? null, a.editors?.userIds ?? null),
    agentRows: rowLevels(a.agentIds, a.agentEditorIds),
  };
}

const sameLevels = (a: Record<string, WikiLevel>, b: Record<string, WikiLevel>) =>
  [...Object.keys(a), ...Object.keys(b)].every((id) => (a[id] ?? "none") === (b[id] ?? "none"));

/** Whether two drafts give the same access: a row taken back to "none" is as one never added. */
export const sameWikiAccess = (a: WikiAccessDraft, b: WikiAccessDraft) =>
  a.people === b.people &&
  a.agents === b.agents &&
  sameLevels(a.roles, b.roles) &&
  sameLevels(a.users, b.users) &&
  sameLevels(a.agentRows, b.agentRows);

const idsAt = (rows: Record<string, WikiLevel>, levels: WikiLevel[]) =>
  Object.keys(rows).filter((id) => levels.includes(rows[id] ?? "none"));

/** The lists a draft saves as. With a list of who sees, an editors' list exists only if someone on it just views. */
export function wikiAccessOf(d: WikiAccessDraft): WikiAccess {
  const viewers = [...idsAt(d.roles, ["view"]), ...idsAt(d.users, ["view"])];
  const editors = { roleIds: idsAt(d.roles, ["edit"]), userIds: idsAt(d.users, ["edit"]) };
  const agentEditors = idsAt(d.agentRows, ["edit"]);
  return {
    audience:
      d.people === "none"
        ? { roleIds: idsAt(d.roles, ["view", "edit"]), userIds: idsAt(d.users, ["view", "edit"]) }
        : null,
    agentIds: d.agents === "none" ? idsAt(d.agentRows, ["view", "edit"]) : null,
    editors: d.people === "view" || (d.people === "none" && viewers.length > 0) ? editors : null,
    agentEditorIds:
      d.agents === "view" || (d.agents === "none" && idsAt(d.agentRows, ["view"]).length > 0) ? agentEditors : null,
  };
}

/**
 * A new level for every agent. Lowered from "edit", the agent that wrote most of the folder's pages (`writerId`) gets a
 * row that keeps it editing, unless it already has one: a row taken out stays as "none", so it isn't added again.
 */
export function withAgentsLevel(d: WikiAccessDraft, level: WikiLevel, writerId?: string | null): WikiAccessDraft {
  const keeps = writerId && d.agents === "edit" && level !== "edit" && !(writerId in d.agentRows);
  return { ...d, agents: level, ...(keeps ? { agentRows: { ...d.agentRows, [writerId]: "edit" } } : {}) };
}

/** Whether a draft limits anything. */
export const wikiAccessLimited = (a: WikiAccess) => Boolean(a.audience || a.agentIds || a.editors || a.agentEditorIds);

/** Levels for "everyone" that stay inside a limited folder: it can only be narrower. */
export function wikiBaseLevels(cap: WikiLevel): WikiLevel[] {
  return cap === "edit" ? ["edit", "view", "none"] : cap === "view" ? ["view", "none"] : ["none"];
}

/** The most one row may reach inside a limited folder (`base`: the folder's level for everyone). */
export function wikiRowCap(base: WikiLevel, row: WikiLevel | undefined): WikiLevel {
  if (base === "edit") return "edit";
  if (base === "view") return row === "edit" ? "edit" : "view";
  return row ?? "none";
}

type Imported = Pick<WikiPageSummary, "sourceType" | "sourceName" | "importId">;

const IMPORT_SOURCES: readonly string[] = ["obsidian", "github", "files"] satisfies WikiImportSource[];

/** Whether a page came from an import (a vault, a GitHub link, Markdown files), by its `sourceType`. */
export const isImportedPage = (sourceType: string | null | undefined): sourceType is WikiImportSource =>
  IMPORT_SOURCES.includes(sourceType ?? "");

/**
 * Everything `page`'s import brought, and the target that deletes it: by the import's id, or by vault for pages
 * imported before imports had ids. Null for a page that wasn't imported.
 */
export function wikiImportOf<T extends Imported>(
  pages: T[],
  page: Imported,
): { name: string; pages: T[]; target: WikiBulkTarget } | null {
  const name = page.sourceName;
  if (!isImportedPage(page.sourceType) || !name) return null;
  if (page.importId) {
    const importId = page.importId;
    return { name, pages: pages.filter((p) => p.importId === importId), target: { importId } };
  }
  return {
    name,
    pages: pages.filter((p) => p.sourceType === page.sourceType && p.sourceName === name && !p.importId),
    target: { source: { type: page.sourceType, name } },
  };
}
