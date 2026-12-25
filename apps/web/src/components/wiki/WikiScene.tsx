import type { WikiGraph } from "@agenteschat/client";
import { relativeTime } from "@agenteschat/client/lib/format";
import { buildWikiScene, SCENE_PAGES, type SceneAgent } from "@agenteschat/client/lib/wiki-scene";
import { Button, CloseButton, Disclosure, Segmented } from "@agenteschat/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { COMPACT_QUERY, useMediaQuery } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { nearerEsc } from "@/hooks/useEscClose";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { lookOf } from "@/lib/look";
import type { SceneHandle, SceneKind } from "@/wiki-scene";

/** Screen px the drawing keeps clear for what lies over it: the folders over its top, the live feed, the page's panel. */
const ROOM = {
  wide: { top: 64, bottom: 24, side: 24, panel: 320 },
  phone: { top: 64, bottom: 56, side: 12, panel: 0 },
};

/**
 * The wiki's map drawn as a brain, a town, metro lines or bookshelves (`src/wiki-scene`, loaded with the first one
 * shown): folders in their colours, pages, their links, and the agents at the pages they read and edited lately.
 * Clicking a page lights its links and opens a panel; its button opens the page.
 */
export function WikiSceneView({
  kind,
  graph,
  onOpen,
}: {
  kind: SceneKind;
  graph: WikiGraph;
  onOpen: (slug: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const phone = useMediaQuery(COMPACT_QUERY);
  const reduced = usePrefersReducedMotion();
  const agents = useMemo<SceneAgent[]>(
    () =>
      [...dir.agentById.values()].map((a) => {
        const look = lookOf(a);
        return { id: a.id, name: a.name, color: look?.color, eyes: look?.eyes, accessory: look?.accessory };
      }),
    [dir.agentById],
  );
  const scene = useMemo(
    () =>
      buildWikiScene(graph, agents, {
        otherLabel: t("wiki.scene.other"),
        maxPages: phone ? SCENE_PAGES.phone : SCENE_PAGES.web,
      }),
    [graph, agents, phone, t],
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<SceneHandle | null>(null);
  const latest = useRef(scene);
  latest.current = scene;
  const [focus, setFocus] = useState<string | null>(null);
  const [isolate, setIsolate] = useState(-1);
  const [paused, setPaused] = useState(false);
  const live = useRef({ isolate, paused, focus });
  live.current = { isolate, paused, focus };

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let gone = false;
    void import("@/wiki-scene").then(({ mountWikiScene }) => {
      if (gone) return;
      const h = mountWikiScene(kind, el, latest.current, {
        reduced,
        phone,
        room: phone ? ROOM.phone : ROOM.wide,
        onFocus: setFocus,
      });
      h.setIsolate(live.current.isolate);
      h.setPaused(live.current.paused);
      if (live.current.focus) h.setFocus(live.current.focus);
      handle.current = h;
    });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => handle.current?.resize());
    ro?.observe(el);
    return () => {
      gone = true;
      ro?.disconnect();
      handle.current?.destroy();
      handle.current = null;
    };
  }, [kind, reduced, phone]);
  useEffect(() => {
    handle.current?.setScene(scene);
    if (live.current.isolate >= scene.folders.length) setIsolate(-1);
  }, [scene]);
  useEffect(() => {
    if (!focus) return;
    // Before the window's own listeners (capture), and taken: Esc closes the page's panel first, the full screen next.
    // A menu or dialog open over the map keeps its Esc: taken here, it would stay open.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || nearerEsc(e)) return;
      e.preventDefault();
      setFocus(null);
      handle.current?.setFocus(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [focus]);

  const pages = scene.pages;
  const page = focus ? pages.find((p) => p.slug === focus) : undefined;
  const folderOf = (i: number) => scene.folders[i];
  /** A page picked from the feed or the panel: a folder filter that would hide it goes (the canvas lifts it too). */
  const choose = (slug: string | null) => {
    const folder = slug ? pages.find((p) => p.slug === slug)?.folder : undefined;
    if (folder !== undefined && isolate >= 0 && folder !== isolate) setIsolate(-1);
    setFocus(slug);
    handle.current?.setFocus(slug);
  };
  const agentName = (id: string | null) => (id ? (dir.agentById.get(id)?.name ?? "") : "");
  const viewName = t(`wiki.scene.${kind}`);
  const events = scene.events.slice(0, phone ? 2 : 5);

  return (
    <div className="wiki-scene" data-theme="dark" data-phone={phone || undefined}>
      <canvas
        ref={canvas}
        className="wiki-scene__canvas"
        role="img"
        aria-label={t("wiki.scene.label", { view: viewName, count: pages.length })}
        aria-description={t(kind === "brain" ? "wiki.scene.keysBrain" : "wiki.scene.keys")}
        tabIndex={0}
      />
      {scene.folders.length > 1 && (
        <Segmented
          size="sm"
          className="wiki-scene__folders"
          label={t("wiki.graphFilter")}
          value={String(isolate)}
          onValueChange={(v) => {
            const f = Number(v);
            setIsolate(f);
            handle.current?.setIsolate(f);
            if (page && f >= 0 && page.folder !== f) setFocus(null);
          }}
          options={[
            { value: "-1", label: t("wiki.allPages"), hint: pages.length },
            ...scene.folders.map((f, i) => ({
              value: String(i),
              label: f.name,
              hint: f.count,
              mark: <i className="wiki-scene__dot" style={{ background: f.color }} />,
            })),
          ]}
        />
      )}
      {!reduced && (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon={paused ? "play" : "pause"}
          className="wiki-scene__pause"
          aria-label={t(paused ? "wiki.scene.play" : "wiki.scene.pause")}
          aria-pressed={paused}
          onClick={() => {
            setPaused(!paused);
            handle.current?.setPaused(!paused);
          }}
        />
      )}
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon="home"
        className="wiki-scene__reset"
        aria-label={t("wiki.scene.reset")}
        onClick={() => handle.current?.reset()}
      />
      {scene.hidden > 0 && (
        <p className="wiki-scene__note">
          {t("wiki.scene.capped", { shown: pages.length, total: pages.length + scene.hidden })}
        </p>
      )}
      {events.length > 0 && !page && (
        // One line until it is opened: the drawing is behind it.
        <Disclosure summary={t("wiki.scene.live")} className="wiki-scene__feed">
          <ul>
            {events.map((e) => {
              const p = pages[e.page];
              if (!p) return null;
              return (
                <li key={`${e.agentId}:${e.page}:${e.at}`}>
                  <Button variant="bare" className="wiki-scene__row" onClick={() => choose(p.slug)}>
                    <AgentAvatar agentId={e.agentId} name={agentName(e.agentId)} size="xs" />
                    <span className="wiki-scene__what">
                      {t(e.kind === "edited" ? "wiki.scene.edited" : "wiki.scene.read", {
                        agent: agentName(e.agentId),
                        page: p.title,
                      })}
                    </span>
                    <span className="wiki-scene__when">
                      {relativeTime(t, i18n.language, new Date(e.at).toISOString())}
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
        </Disclosure>
      )}
      {page && (
        <aside className="wiki-scene__panel" aria-label={page.title}>
          <div className="wiki-scene__panelhead">
            <span className="wiki-scene__folder">
              <i className="wiki-scene__dot" style={{ background: folderOf(page.folder)?.color }} />
              {folderOf(page.folder)?.name}
            </span>
            <CloseButton onClick={() => choose(null)} />
          </div>
          <h2 className="wiki-scene__title">{page.title}</h2>
          {page.editedAt > 0 && (
            <p className="wiki-scene__meta">
              {[agentName(page.editorAgentId), relativeTime(t, i18n.language, new Date(page.editedAt).toISOString())]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          <Button variant="primary" block onClick={() => onOpen(page.slug)}>
            {t("wiki.scene.open")}
          </Button>
          {page.links.length > 0 && (
            // One piece: the heading stands on its list, without the panel's gap between them.
            <div>
              <h3 className="wiki-scene__head">{t("wiki.scene.linked", { count: page.links.length })}</h3>
              <ul className="wiki-scene__links">
                {page.links
                  .flatMap((i) => pages[i] ?? [])
                  .sort((a, b) => a.title.localeCompare(b.title))
                  .map((m) => (
                    <li key={m.slug}>
                      <Button variant="bare" className="wiki-scene__row" onClick={() => choose(m.slug)}>
                        <i className="wiki-scene__dot" style={{ background: folderOf(m.folder)?.color }} />
                        <span className="wiki-scene__what">{m.title}</span>
                      </Button>
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
