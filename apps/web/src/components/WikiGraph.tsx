import type { WikiGraph } from "@agenteschat/client";
import { useSetChatPrefs, useWikiGraph } from "@agenteschat/client";
import { can } from "@agenteschat/client/lib/permissions";
import {
  isImportedPage,
  type LabelCandidate,
  labelWidth,
  layoutGraph,
  type Placed,
  placeLabels,
} from "@agenteschat/client/lib/wiki";
import { WIKI_SCENES, type WikiSceneKind, type WikiView, wikiViewOf } from "@agenteschat/client/lib/wiki-scene";
import { isZoomed, panBy, stepZoom, type ZoomView, zoomAt } from "@agenteschat/client/lib/zoom";
import { appearanceStyle, Button, EmptyState, MenuItem, MoreMenu, PageHeader, Segmented } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { WindowFocus } from "@/components/WindowFocus";
import { WikiSceneView } from "@/components/wiki/WikiScene";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";

export { layoutGraph, type Placed };

const GRAPH_H = 560;
/** The home's preview: drawn this tall, so its dots read at about their size in the full graph. */
const MINI_H = 200;
/** Screen px the full graph keeps clear: the filter over its top, the legend and zoom bar over its foot, a label's half at the sides. */
const ROOM = { top: 60, bottom: 60, side: 48 };
const FIT: ZoomView = { scale: 1, x: 0, y: 0 };
/** A dot's radius: bigger with more links. */
const dotRadius = (links: number) => 5 + Math.sqrt(links) * 2.4;

/**
 * The graph's drawing width for a box of `width` x `height` px, drawn `drawHeight` tall: the viewBox takes the box's
 * shape, so the drawing fills it instead of sitting letterboxed in a wide window or a phone's tall one, and the layout
 * spreads into the extra room.
 */
export function graphWidth(width: number, height: number, drawHeight = GRAPH_H) {
  if (!(width > 0 && height > 0)) return Math.round(drawHeight * (960 / GRAPH_H));
  return Math.round(Math.min(4, Math.max(0.5, width / height)) * drawHeight);
}

/** Pages linked to `slug` (both directions). */
export const neighborsOf = (graph: WikiGraph, slug: string) =>
  new Set(graph.edges.flatMap((e) => (e.from === slug ? [e.to] : e.to === slug ? [e.from] : [])));

type Filter = "all" | "agent" | "obsidian" | `folder:${string}`;

interface GraphProps {
  onOpen?: () => void;
  /** An empty wiki's ways out, for whoever may edit it. */
  onNew?: () => void;
  onImport?: () => void;
  mini?: boolean;
}

/**
 * "Grafo": the wiki's map, drawn as the person last chose (`wikiView`, kept for them on every device): a brain, a
 * town, metro lines, bookshelves (`WikiSceneView`), or the plain graph, the only one with every name at rest and the
 * filters by author and source: pages and their links; hover lights the neighbors, click opens; filter by who wrote
 * them (agents), where they came from (Obsidian) or the top folder. `mini`: the home's preview, always the plain graph
 * (no filters, no labels, not interactive). Full screen shows the map alone over the whole window, every view and
 * control still there, without the browser's own full screen.
 */
export function WikiGraphView(props: GraphProps) {
  const [full, setFull] = useState(false);
  if (props.mini) return <GraphBody {...props} />;
  return (
    <WindowFocus on={full} onLeave={() => setFull(false)}>
      <GraphBody {...props} full={full} onFull={setFull} />
    </WindowFocus>
  );
}

function GraphBody({
  onOpen,
  onNew,
  onImport,
  mini = false,
  full = false,
  onFull,
}: GraphProps & { full?: boolean; onFull?: (on: boolean) => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const shape: WikiView = mini ? "graph" : wikiViewOf(org.chatPrefs);
  const setPrefs = useSetChatPrefs(org.id);
  // The one scene in sight beside the graph: the one drawn, else the last one drawn here; the others in the ⋯.
  const [scene, setScene] = useState<WikiSceneKind>(shape === "graph" ? "brain" : shape);
  const shown = shape === "graph" ? scene : shape;
  const graph = useWikiGraph(org.id, true, shape !== "graph");
  const [hover, setHover] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const data = graph.data;
  const filtered = useMemo<WikiGraph | null>(() => {
    if (!data) return null;
    if (filter === "all") return data;
    const keep = new Set(
      data.nodes
        .filter((n) =>
          filter === "agent"
            ? Boolean(n.agentId)
            : filter === "obsidian"
              ? isImportedPage(n.sourceType)
              : (n.folder.split("/")[0] || "") === filter.slice("folder:".length),
        )
        .map((n) => n.slug),
    );
    return {
      nodes: data.nodes.filter((n) => keep.has(n.slug)),
      edges: data.edges.filter((e) => keep.has(e.from) && keep.has(e.to)),
    };
  }, [data, filter]);
  const [el, setEl] = useState<SVGSVGElement | null>(null);
  const H = mini ? MINI_H : GRAPH_H;
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  const W = graphWidth(box.w, box.h, H);
  /** Screen px per drawing unit (the viewBox is drawn whole, centred). */
  const unit = box.w > 0 && box.h > 0 ? Math.min(box.w / W, box.h / H) : 1;
  const placed = useMemo(() => {
    if (!filtered || shape !== "graph") return [];
    const pad = mini
      ? undefined
      : { top: ROOM.top / unit, bottom: ROOM.bottom / unit, left: ROOM.side / unit, right: ROOM.side / unit };
    return layoutGraph(filtered, W, H, 240, pad);
  }, [filtered, W, H, unit, mini, shape]);
  const [view, setView] = useState<ZoomView>(FIT);
  // A new layout (another filter, another size) opens fitted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on a new layout only
  useEffect(() => setView(FIT), [placed]);
  const stage = { w: W, h: H };
  // Pinch or Ctrl/⌘ + wheel zooms at the pointer, the wheel alone moves around (a canvas's keys, as in Figma). Native
  // and not passive: React's wheel listener can't keep the page from scrolling.
  /** A point on screen in drawing units (the viewBox is drawn whole, centred in the box). */
  const toStage = (x: number, y: number) => {
    const r = el?.getBoundingClientRect();
    if (!r) return { x: W / 2, y: H / 2 };
    return { x: (x - r.left - (r.width - W * unit) / 2) / unit, y: (y - r.top - (r.height - H * unit) / 2) / unit };
  };
  const live = useRef({ toStage, stage, zoomed: false });
  useEffect(() => {
    live.current = { toStage, stage, zoomed: isZoomed(view, stage, stage) };
  });
  useEffect(() => {
    if (!el || mini) return;
    const onWheel = (e: WheelEvent) => {
      const { toStage: at, stage: s, zoomed } = live.current;
      const zoom = e.ctrlKey || e.metaKey;
      // Fitted, the wheel alone is the page's.
      if (!zoom && !zoomed) return;
      e.preventDefault();
      const u = at(1, 0).x - at(0, 0).x;
      if (zoom) setView((v) => zoomAt(v, v.scale * Math.exp(-e.deltaY * 0.01), at(e.clientX, e.clientY), s, s));
      else setView((v) => panBy(v, -e.deltaX * u, -e.deltaY * u, s, s));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [el, mini]);
  // One finger (or the mouse) drags, two pinch: each move zooms by how far the fingers spread, at their middle.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const [panning, setPanning] = useState(false);
  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (mini || e.button !== 0 || (e.target as Element).closest(".wiki-graph__node")) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setPanning(true);
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const all = pointers.current;
    const was = all.get(e.pointerId);
    if (!was) return;
    const [a, b] = [...all.values()];
    all.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [a2, b2] = [...all.values()];
    if (a && b && a2 && b2) {
      const spread = Math.hypot(a2.x - b2.x, a2.y - b2.y) / (Math.hypot(a.x - b.x, a.y - b.y) || 1);
      const mid = toStage((a2.x + b2.x) / 2, (a2.y + b2.y) / 2);
      setView((v) => zoomAt(v, v.scale * spread, mid, stage, stage));
    } else setView((v) => panBy(v, (e.clientX - was.x) / unit, (e.clientY - was.y) / unit, stage, stage));
  };
  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) setPanning(false);
  };
  const degree = useMemo(() => {
    const out = new Map<string, number>();
    for (const e of filtered?.edges ?? []) {
      out.set(e.from, (out.get(e.from) ?? 0) + 1);
      out.set(e.to, (out.get(e.to) ?? 0) + 1);
    }
    return out;
  }, [filtered]);
  const at = useMemo(
    () => new Map(placed.map((p) => [p.slug, { x: p.x * view.scale + view.x, y: p.y * view.scale + view.y }])),
    [placed, view],
  );
  const near = useMemo(() => (filtered && hover ? neighborsOf(filtered, hover) : null), [filtered, hover]);
  /** A label's size in drawing units: 12 screen px however big the box draws. */
  const font = 12 / unit;
  const line = font * (4 / 3);
  /** Every dot on screen, the most linked first. */
  const dots = useMemo<LabelCandidate[]>(() => {
    if (mini || !filtered) return [];
    return [...filtered.nodes]
      .sort((a, b) => (degree.get(b.slug) ?? 0) - (degree.get(a.slug) ?? 0) || a.title.localeCompare(b.title))
      .flatMap((n) => {
        const p = at.get(n.slug);
        const r = dotRadius(degree.get(n.slug) ?? 0);
        return p && p.x > -r && p.x < W + r && p.y > -r && p.y < H + r
          ? [{ id: n.slug, ...p, r, width: labelWidth(n.title, font) }]
          : [];
      });
  }, [mini, filtered, at, degree, W, H, font]);
  // At rest: the names that fit, the most linked first and the biggest hub always (no more than fit a screen, so a
  // big wiki stays quick). None over another or over a dot.
  const resting = useMemo(() => {
    const first = dots[0];
    const top = dots.slice(0, 400);
    if (first && (degree.get(first.id) ?? 0) > 0) top[0] = { ...first, always: true };
    return placeLabels(top, W, H, { line, dots });
  }, [dots, degree, W, H, line]);
  // On hover the names stay put: the hovered page's and its neighbours' are added (over dimmed dots if need be), and
  // only the names they would cover hide.
  const labels = useMemo(() => {
    if (!hover || !near) return resting;
    const lit = dots
      .filter((d) => d.id === hover || near.has(d.id))
      .sort((a, b) => Number(b.id === hover) - Number(a.id === hover))
      .map((d) => ({ ...d, always: d.id === hover, lit: true }));
    const rest = dots.filter((d) => resting.has(d.id) && d.id !== hover && !near.has(d.id));
    return placeLabels([...lit, ...rest], W, H, { line, dots: lit, prior: resting });
  }, [hover, near, dots, resting, W, H, line]);
  if (graph.isLoading) return mini ? null : <LoadingCards count={2} />;
  if (!data || !filtered) return mini ? null : <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />;
  if (data.nodes.length === 0) {
    if (mini) return null;
    const edits = can(org, "edit_wiki");
    return (
      <section className="wiki-graph" aria-label={t("wiki.graph")}>
        <PageHeader title={t("wiki.graph")} meta={t("wiki.graphText")} />
        <EmptyState
          size="panel"
          sky
          title={t("wiki.emptyTitle")}
          actions={
            edits && (
              <div className="ac-acts">
                {onNew && (
                  <Button variant="primary" icon="plus" onClick={onNew}>
                    {t("wiki.newPage")}
                  </Button>
                )}
                {onImport && (
                  <Button icon="upload" onClick={onImport}>
                    {t("wiki.import.cta")}
                  </Button>
                )}
              </div>
            )
          }
        >
          {edits ? null : t("wiki.emptyViewer")}
        </EmptyState>
      </section>
    );
  }
  const open = (slug: string) => {
    onOpen?.();
    void navigate({ to: "/org/$orgId/wiki/$slug", params: { orgId: org.id, slug } });
  };
  const draw = (v: WikiView) => {
    if (v !== "graph") setScene(v);
    setPrefs.mutate({ wikiView: v });
  };
  const views = mini ? null : (
    <>
      <Segmented
        size="sm"
        label={t("wiki.scene.views")}
        value={shape}
        onValueChange={draw}
        options={([shown, "graph"] as const).map((v) => ({ value: v, label: t(`wiki.scene.${v}`) }))}
      />
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon={full ? "fullscreenExit" : "fullscreen"}
        aria-label={t(full ? "common.exitFullScreen" : "common.fullScreen")}
        aria-pressed={full}
        onClick={() => onFull?.(!full)}
      />
      <MoreMenu label={t("wiki.scene.views")}>
        {WIKI_SCENES.filter((v) => v !== shown).map((v) => (
          <MenuItem key={v} icon="diagram" onSelect={() => draw(v)}>
            {t(`wiki.scene.${v}`)}
          </MenuItem>
        ))}
      </MoreMenu>
    </>
  );
  const head = (
    <PageHeader
      title={t("wiki.graph")}
      meta={full || shape !== "graph" ? undefined : t("wiki.graphText")}
      actions={views}
    />
  );
  if (!mini && shape !== "graph")
    return (
      <section className="wiki-graph" aria-label={t("wiki.graph")}>
        {head}
        <WikiSceneView kind={shape} graph={data} onOpen={open} />
      </section>
    );
  const folders = [...new Set(data.nodes.map((n) => n.folder.split("/")[0] || ""))].filter(Boolean).sort();
  const hasObsidian = data.nodes.some((n) => isImportedPage(n.sourceType));
  const hasAgents = data.nodes.some((n) => n.agentId);
  const zoomed = isZoomed(view, stage, stage);
  const zoomBy = (dir: 1 | -1) =>
    setView((v) => zoomAt(v, stepZoom(v.scale, dir, 1), { x: W / 2, y: H / 2 }, stage, stage));
  const svg = (
    <svg
      ref={setEl}
      className="wiki-graph__svg"
      viewBox={`0 0 ${W} ${H}`}
      role={mini ? "presentation" : "img"}
      aria-label={mini ? undefined : t("wiki.graphLabel", { count: filtered.nodes.length })}
      aria-hidden={mini || undefined}
      data-panning={panning || undefined}
      data-zoomed={zoomed || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <g className="wiki-graph__edges">
        {filtered.edges.map((e) => {
          const a = at.get(e.from);
          const b = at.get(e.to);
          if (!a || !b) return null;
          const lit = hover !== null && (e.from === hover || e.to === hover);
          return (
            <line
              key={`${e.from}>${e.to}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              data-lit={lit || undefined}
              data-dim={(hover !== null && !lit) || undefined}
            />
          );
        })}
      </g>
      {filtered.nodes.map((node) => {
        const p = at.get(node.slug);
        if (!p) return null;
        const lit = hover === node.slug || near?.has(node.slug);
        const agent = node.agentId ? dir.agentById.get(node.agentId) : undefined;
        const r = dotRadius(degree.get(node.slug) ?? 0);
        const kind = isImportedPage(node.sourceType) ? "obsidian" : agent ? "agent" : "person";
        if (mini) {
          return (
            <circle
              key={node.slug}
              className="wiki-graph__dot"
              data-kind={kind}
              cx={p.x}
              cy={p.y}
              r={r * 0.8}
              style={agent ? appearanceStyle(lookOf(agent)) : undefined}
            />
          );
        }
        return (
          // biome-ignore lint/a11y/useSemanticElements: an SVG node acting as a link
          <g
            key={node.slug}
            className="wiki-graph__node"
            data-kind={kind}
            data-lit={lit || undefined}
            data-dim={(hover !== null && !lit) || undefined}
            data-agent={agent ? "" : undefined}
            style={agent ? appearanceStyle(lookOf(agent)) : undefined}
            transform={`translate(${p.x} ${p.y})`}
            role="link"
            tabIndex={0}
            aria-label={node.title}
            onPointerEnter={() => setHover(node.slug)}
            onPointerLeave={() => setHover(null)}
            onFocus={() => setHover(node.slug)}
            onBlur={() => setHover(null)}
            onClick={() => open(node.slug)}
            onKeyDown={(e) => {
              if (e.key === "Enter") open(node.slug);
            }}
          >
            <circle r={r} />
          </g>
        );
      })}
      {/* Names over every dot and line, so a dot drawn later never covers one. */}
      <g className="wiki-graph__labels">
        {filtered.nodes.map((node) => {
          const label = labels.get(node.slug);
          if (!label) return null;
          const lit = hover === node.slug || near?.has(node.slug);
          return (
            // Its baseline: the box's top, then a line's ascent (12 px type on a 16 px line).
            <text
              key={node.slug}
              x={label.x}
              y={label.top + font * 1.05}
              fontSize={font}
              textAnchor="middle"
              data-lit={lit || undefined}
              data-dim={(hover !== null && !lit) || undefined}
            >
              {node.title}
            </text>
          );
        })}
      </g>
    </svg>
  );
  if (mini) return svg;
  const chips: [Filter, string][] = [
    ["all", t("wiki.allPages")],
    ...(hasAgents ? ([["agent", t("wiki.graphAgents")]] as [Filter, string][]) : []),
    ...(hasObsidian ? ([["obsidian", t("wiki.legend.imported")]] as [Filter, string][]) : []),
    ...folders.map((f) => [`folder:${f}`, f] as [Filter, string]),
  ];
  return (
    <section className="wiki-graph" aria-label={t("wiki.graph")}>
      {head}
      <div className="wiki-graph__box">
        <Segmented
          size="sm"
          className="wiki-graph__filter"
          label={t("wiki.graphFilter")}
          value={filter}
          onValueChange={setFilter}
          options={chips.map(([value, label]) => ({ value, label }))}
        />
        {svg}
        <div className="wiki-graph__foot">
          <p className="wiki-graph__legend" aria-hidden="true">
            <span data-kind="person">{t("wiki.legend.people")}</span>
            {hasAgents && <span data-kind="agent">{t("wiki.legend.agents")}</span>}
            {hasObsidian && <span data-kind="obsidian">{t("wiki.legend.imported")}</span>}
          </p>
          <div className="wiki-graph__zoom ac-acts" role="toolbar" aria-label={t("files.zoom.toolbar")}>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="dash"
              aria-label={t("files.zoom.out")}
              disabled={!zoomed}
              onClick={() => zoomBy(-1)}
            />
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="plus"
              aria-label={t("files.zoom.in")}
              onClick={() => zoomBy(1)}
            />
            <Button size="sm" variant="ghost" disabled={!zoomed} onClick={() => setView(FIT)}>
              {t("files.zoom.fit")}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
