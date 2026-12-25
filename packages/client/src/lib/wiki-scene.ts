import type { WikiGraph } from "../api/types";

/** How the wiki's map draws. Mirrored in packages/engine/src/chat-prefs.ts (`WIKI_VIEWS`), where the choice is kept. */
export const WIKI_VIEWS = ["brain", "town", "lines", "shelves", "graph"] as const;
export type WikiView = (typeof WIKI_VIEWS)[number];
/** Every way but the plain graph: one of them stands beside it, the others in the map's "…". */
export type WikiSceneKind = Exclude<WikiView, "graph">;
export const WIKI_SCENES = WIKI_VIEWS.filter((v): v is WikiSceneKind => v !== "graph");
/** Owner's decision: the brain, until the person picks another; then the last one they used, on every device. */
export const DEFAULT_WIKI_VIEW: WikiView = "brain";
export const wikiViewOf = (prefs: { wikiView?: WikiView } | undefined): WikiView =>
  prefs?.wikiView && WIKI_VIEWS.includes(prefs.wikiView) ? prefs.wikiView : DEFAULT_WIKI_VIEW;

/**
 * Folder colours, [light, deep]: the agent colours' pairs (packages/ui/src/agent/engine.js `AGENT_GRADIENTS`), fixed
 * so a folder keeps its colour whatever the workspace's accent.
 */
export const FOLDER_COLORS: readonly (readonly [string, string])[] = [
  ["#8cc3ff", "#0063d1"],
  ["#ae8cf7", "#6e45d1"],
  ["#f58aa6", "#c9406a"],
  ["#5fcf8b", "#1f8a4c"],
  ["#7d8bff", "#3f4fd6"],
  ["#f3c25c", "#c07d0b"],
  ["#4cd0c0", "#0f8f86"],
];
/** The other folder's colour (graphite): the root and the smaller folders. */
const OTHER_COLOR = ["#9a9a95", "#4a4a47"] as const;
/** Named folders a view draws apart, one colour each; the rest, and pages at the root, share one more. */
export const SCENE_FOLDERS = FOLDER_COLORS.length;
/** Pages a view draws at most, the most linked and the latest kept: past it a canvas stops being quick. */
export const SCENE_PAGES = { web: 1200, phone: 500 } as const;
/** Lines of the live feed kept. */
const SCENE_EVENTS = 40;
/** How far back the feed and the agents' places look: the server's window for reads, edits held to the same. */
const RECENT_MS = 7 * 86_400_000;

export interface SceneFolder {
  name: string;
  /** Its first letter, for a metro line's badge. */
  key: string;
  color: string;
  deep: string;
  count: number;
}
export interface ScenePage {
  slug: string;
  title: string;
  folder: number;
  /** Indexes of the linked pages, both directions. */
  links: number[];
  /** The most linked page of its folder: its main building, station or book. */
  hub: boolean;
  /** Epoch ms of the last save; 0 when the server doesn't say. */
  editedAt: number;
  editorAgentId: string | null;
}
export interface SceneAgent {
  id: string;
  name: string;
  /** An agent colour, preset or `#rrggbb`. */
  color?: string;
  eyes?: string;
  accessory?: string;
}
export interface SceneEvent {
  agentId: string;
  page: number;
  kind: "read" | "edited";
  at: number;
}
export interface WikiScene {
  folders: SceneFolder[];
  pages: ScenePage[];
  /** The agents with recent work here, each at the page of its newest event. */
  agents: (SceneAgent & { page: number; at: number })[];
  /** What agents read and edited lately, the newest first. */
  events: SceneEvent[];
  /** Pages the wiki has past the cap, left out of the drawing. */
  hidden: number;
}

/** A stable small hash, so a folder keeps its colour and a page its place between visits. */
export function hashOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The colour slot of each folder: its own hash's, or the next free one. */
function colorSlots(names: string[]): number[] {
  const taken = new Set<number>();
  return names.map((name) => {
    let slot = hashOf(name) % FOLDER_COLORS.length;
    for (let k = 0; k < FOLDER_COLORS.length && taken.has(slot); k++) slot = (slot + 1) % FOLDER_COLORS.length;
    taken.add(slot);
    return slot;
  });
}

/**
 * The wiki as the map's views draw it: top folders (the biggest apart, the rest as `otherLabel`), pages with their
 * links, and the agents' recent reads and edits. `maxPages` keeps the most linked and the latest pages.
 */
export function buildWikiScene(
  graph: WikiGraph,
  agents: SceneAgent[],
  opts: { otherLabel: string; maxPages?: number; now?: number },
): WikiScene {
  const since = (opts.now ?? Date.now()) - RECENT_MS;
  const degree = new Map<string, number>();
  for (const e of graph.edges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
  }
  const editedAt = (n: WikiGraph["nodes"][number]) => (n.updatedAt ? Date.parse(n.updatedAt) || 0 : 0);
  const max = opts.maxPages ?? SCENE_PAGES.web;
  const kept =
    graph.nodes.length <= max
      ? graph.nodes
      : [...graph.nodes]
          .sort(
            (a, b) =>
              (degree.get(b.slug) ?? 0) - (degree.get(a.slug) ?? 0) ||
              editedAt(b) - editedAt(a) ||
              a.slug.localeCompare(b.slug),
          )
          .slice(0, max);
  const top = (n: { folder: string }) => n.folder.split("/")[0]?.trim() ?? "";
  const sizes = new Map<string, number>();
  for (const n of kept) if (top(n)) sizes.set(top(n), (sizes.get(top(n)) ?? 0) + 1);
  const named = [...sizes.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, SCENE_FOLDERS)
    .map(([name]) => name)
    .sort((a, b) => a.localeCompare(b));
  const rest = kept.some((n) => !named.includes(top(n)));
  const names = rest ? [...named, opts.otherLabel] : named;
  const slots = colorSlots(named);
  const folderOf = (n: { folder: string }) => {
    const i = named.indexOf(top(n));
    return i < 0 ? named.length : i;
  };
  // Reading order inside a folder: by title.
  const ordered = [...kept].sort((a, b) => folderOf(a) - folderOf(b) || a.title.localeCompare(b.title));
  const index = new Map(ordered.map((n, i) => [n.slug, i]));
  const pages: ScenePage[] = ordered.map((n) => ({
    slug: n.slug,
    title: n.title,
    folder: folderOf(n),
    links: [],
    hub: false,
    editedAt: editedAt(n),
    editorAgentId: n.editorAgentId ?? null,
  }));
  const seen = new Set<string>();
  for (const e of graph.edges) {
    const a = index.get(e.from);
    const b = index.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pages[a]?.links.push(b);
    pages[b]?.links.push(a);
  }
  const folders: SceneFolder[] = names.map((name, i) => {
    const [color, deep] = (i < named.length ? FOLDER_COLORS[slots[i] ?? 0] : undefined) ?? OTHER_COLOR;
    return { name, key: [...name][0]?.toUpperCase() ?? "?", color, deep, count: 0 };
  });
  const hubs = new Map<number, number>();
  pages.forEach((p, i) => {
    const f = folders[p.folder];
    if (f) f.count++;
    const best = hubs.get(p.folder);
    if (best === undefined || p.links.length > (pages[best]?.links.length ?? 0)) hubs.set(p.folder, i);
  });
  for (const i of hubs.values()) if (pages[i]) pages[i].hub = true;

  const byId = new Map(agents.map((a) => [a.id, a]));
  const events: SceneEvent[] = [];
  for (const r of graph.reads ?? []) {
    const page = index.get(r.slug);
    const at = Date.parse(r.at) || 0;
    if (page !== undefined && at >= since && byId.has(r.agentId))
      events.push({ agentId: r.agentId, page, kind: "read", at });
  }
  pages.forEach((p, page) => {
    if (p.editorAgentId && p.editedAt >= since && byId.has(p.editorAgentId))
      events.push({ agentId: p.editorAgentId, page, kind: "edited", at: p.editedAt });
  });
  events.sort((a, b) => b.at - a.at);
  events.length = Math.min(events.length, SCENE_EVENTS);
  const placed = new Map<string, SceneEvent>();
  for (const e of events) if (!placed.has(e.agentId)) placed.set(e.agentId, e);
  const present = [...placed.values()].flatMap((e) => {
    const a = byId.get(e.agentId);
    return a ? [{ ...a, page: e.page, at: e.at }] : [];
  });
  return { folders, pages, agents: present, events, hidden: graph.nodes.length - kept.length };
}
