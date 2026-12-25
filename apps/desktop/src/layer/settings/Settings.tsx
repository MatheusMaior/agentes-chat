/**
 * Settings › This computer on the main window's app layer (ADR 0265 §6): the kit's dialog over the workspace's page, on
 * a ground of its own with a calm horizon low behind it (the workspace menu's, `backdrop`), its sections
 * (`DialogSections`) in a list beside the page: Overview, Folders and tools, Server on this computer (only
 * while the app runs it), Activity and App settings. The head holds the title, the open section's actions and ×; the
 * page scrolls under it. The workspace's own settings stay on its page. ×, a press outside, Esc and ⌘W close it;
 * without the site behind it (offline, its server down, signed out) it stays, and a row on top says what waits for the
 * connection. Everything about this computer acts
 * through its own runners and the app; nothing is granted from the site.
 */
import { Button, CalmHorizon, Dialog, DialogSections, Icon, SettingRow } from "@agenteschat/ui";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useSnapshot } from "../../app";
import { type PairTarget, pairingKnown, unpairedWorkspaces } from "../../control/pair";
import { homeServer, serverName } from "../../control/server";
import { type Home, orgName, pairedHomes } from "../../control/store";
import { type UpdateCheck, useLocalServer, useUpdateCheck, useWorkspaces } from "../../hooks";
import type { LayerSection, LayerState } from "../../host/types";
import { type Essentials, useEssentials } from "../../ui/essentials";
import { HeadActions, hintFor } from "../../ui/settings";
import { useWindowBar } from "../window-bar";
import { Access } from "./Access";
import { Activity } from "./Activity";
import { AppSettings } from "./AppSettings";
import { Overview } from "./Overview";
import { ServerHere } from "./Server";
import { SECTION_ICONS, SettingsSearch } from "./SettingsSearch";
import { sectionFor, sectionsOf } from "./sections";
import "./settings.css";
import { useFailed } from "../../ui/Toast";

/** The site's part of the layer's state, kept current (`layer://state`). Uses `AppLayer`'s live state when passed to avoid Frame-1 FOUC. */
function useLayerSite(initial?: LayerState["site"]): LayerState["site"] {
  const host = useHost();
  const [site, setSite] = useState<LayerState["site"]>(initial ?? { there: false, org: null });
  useEffect(() => {
    if (initial !== undefined) return;
    let live = true;
    let seq = -1;
    const take = (state: LayerState) => {
      if (!live || state.seq < seq) return;
      seq = state.seq;
      setSite(state.site);
    };
    const off = host.onLayer(take);
    host
      .layerState()
      .then(take)
      .catch(() => {});
    return () => {
      live = false;
      off();
    };
  }, [host, initial]);
  return initial ?? site;
}

/** What every section draws from, computed once for the screen. */
export interface SettingsContext {
  homes: Home[];
  /** Shared by search and Overview. Null until the app can distinguish offered and connected workspaces. */
  offers: PairTarget[] | null;
  essentials: Essentials;
  update: UpdateCheck;
  /** The workspace whose page is there (its invite page). */
  org: string | null;
  siteThere: boolean;
  /** Moves the site to one of its pages and steps the layer aside (only paths the site listed, or its settings). */
  siteGo: (path: string) => void;
  /** The row the route asked for (`focus`) while the person hasn't picked a section themselves. */
  focus?: string;
  /** Opens a section on one of its rows, as a route would (the Overview's way to reach's chooser). */
  show: (section: LayerSection, focus?: string) => void;
}

/**
 * `section`/`focus`: what the layer's route asks for; `shownAt`: the layer's `seq` when it was put on screen, a new one
 * is the settings shown again (the asked section, a fresh update check).
 */
export function Settings({
  section,
  focus,
  shownAt,
  initialSite,
}: {
  section?: LayerSection;
  focus?: string;
  shownAt?: number;
  initialSite?: LayerState["site"];
}) {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const snap = useSnapshot();
  const local = useLocalServer();
  const update = useUpdateCheck(false);
  const site = useLayerSite(initialSite);
  const bar = useWindowBar();
  const [current, setCurrent] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once on show and when the local address changes
  useEffect(() => {
    let live = true;
    void host
      .servers()
      .then((list) => {
        if (live) setCurrent(list.current);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [host, shownAt, local.run, local.publicUrl]);
  const homes = pairedHomes(snap);
  const workspaces = useWorkspaces();
  const essentials = useEssentials(update.state, homes);
  const needs = essentials.needs;
  const shown = sectionsOf({
    works: homes.length > 0,
    server: local.run || (local.installed === "app" && local.owner),
  });
  const [asked, setAsked] = useState<{ section?: LayerSection; focus?: string; search?: boolean }>({ section, focus });
  // The head's own line, where a section puts its actions (`PageHead`).
  const [acts, setActs] = useState<HTMLSpanElement | null>(null);
  const open = sectionFor(asked, shown);

  // Shown again, maybe on another section or row (the site's rows, the popover's menu).
  const firstShown = useRef(shownAt);
  const again = useRef(() => {});
  again.current = () => {
    setAsked({ section, focus });
    void update.check();
    essentials.reread();
  };
  useLayoutEffect(() => {
    if (shownAt === undefined || shownAt === firstShown.current) return;
    firstShown.current = shownAt;
    again.current();
  }, [shownAt]);

  // A route scrolls to the requested row. Picking a search result also takes keyboard focus there.
  const pageRef = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new request starts at the top, even on the same page
  useLayoutEffect(() => {
    pageRef.current?.parentElement?.scrollTo?.({ top: 0 });
  }, [open, asked]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: again once another section drew its rows
  useEffect(() => {
    const askedFocus = asked.focus;
    if (!askedFocus) {
      if (asked.search) pageRef.current?.focus({ preventScroll: true });
      return;
    }
    const row = /^[a-z][a-z-]*$/i.test(askedFocus) ? `[data-focus="${askedFocus}"]` : null;
    if (!row && !asked.search) return;
    let waiting: MutationObserver | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let follow: ResizeObserver | undefined;
    let target: HTMLElement | undefined;
    const stop = () => {
      clearTimeout(timeout);
      waiting?.disconnect();
      follow?.disconnect();
      target?.removeAttribute("data-search-target");
      for (const type of PERSON_ACTS) window.removeEventListener(type, stop, true);
    };
    const find = () => {
      const page = pageRef.current;
      // A workspace's id can contain punctuation. Look it up literally, only within this page.
      const el =
        (row && page?.querySelector<HTMLElement>(row)) ?? (asked.search ? document.getElementById(askedFocus) : null);
      if (!page || !el || !page.contains(el)) return false;
      waiting?.disconnect();
      clearTimeout(timeout);
      if (asked.search) {
        // A search can name an installed or uninstalled tool, or an advanced setting.
        const fold = el.closest("details") ?? el.querySelector<HTMLDetailsElement>(":scope > details:only-child");
        if (fold) fold.open = true;
        target = el.querySelector<HTMLElement>(":scope > details > summary, h2, h3") ?? el;
        target.setAttribute("data-search-target", "");
        if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      const center = () => {
        const viewport = page.parentElement;
        if (!viewport) return;
        if (asked.search) {
          // Leave the top intact when the result already fits with a line of context on either side.
          const box = el.getBoundingClientRect();
          const view = viewport.getBoundingClientRect();
          if (box.top - box.height >= view.top && box.bottom + box.height <= view.bottom) return;
        }
        el.scrollIntoView?.({ block: el.clientHeight > viewport.clientHeight ? "start" : "center" });
      };
      center();
      // Rows the host answers later can move this one. Follow until the person scrolls, presses or types.
      if (typeof ResizeObserver !== "undefined") {
        follow = new ResizeObserver(center);
        follow.observe(page);
      }
      return true;
    };
    for (const type of PERSON_ACTS) window.addEventListener(type, stop, { capture: true, passive: true });
    if (!find()) {
      // The dialog portal or a row depending on a host answer can mount later.
      waiting = new MutationObserver(find);
      waiting.observe(pageRef.current ?? document.body, { childList: true, subtree: true });
      timeout = setTimeout(stop, 2000);
    }
    return stop;
  }, [asked, open, shownAt]);

  // With no site behind it, ⌘W keeps the settings (the layer's own keys would step it aside onto nothing). Esc is the
  // dialog's own.
  useEffect(() => {
    if (site.there) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "w" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) e.preventDefault();
    };
    // Before the layer's own keys, which take a key whose default was prevented as handled.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [site.there]);

  // The workspace the window opens, by its name when this computer works for it; else its server.
  const awayName =
    (current && homes.find((h) => homeServer(h) === current && orgName(h))?.status?.org?.name) ||
    (current ? serverName(current) : null);
  const siteGo = (path: string) => void host.siteGo(path).catch(failed);
  const show = (id: LayerSection, rowFocus?: string) => {
    setAsked({ section: id, focus: rowFocus });
  };
  const ctx: SettingsContext = {
    homes,
    offers: workspaces && pairingKnown(snap) ? unpairedWorkspaces(workspaces, snap) : null,
    essentials,
    update,
    org: site.there ? site.org : null,
    siteThere: site.there,
    siteGo,
    focus: asked.focus,
    show,
  };

  let body: ReactNode;
  if (open === "folders") body = <Access />;
  else if (open === "server") body = <ServerHere ctx={ctx} />;
  else if (open === "activity") body = <Activity />;
  else if (open === "app") body = <AppSettings ctx={ctx} />;
  else body = <Overview ctx={ctx} />;

  const sections = shown.map((id) => ({
    value: id,
    icon: <Icon name={SECTION_ICONS[id]} size={18} />,
    label:
      id === "overview" && needs > 0 ? (
        <>
          {t(`desktop.settings.nav.${id}`)}
          {open !== "overview" && (
            <span className="dk-sx__attention">
              <Icon name="alert" tone="warn" size={16} inline />
            </span>
          )}
          <span className="ac-visually-hidden">{t("desktop.settings.nav.needs", { count: needs })}</span>
        </>
      ) : (
        t(`desktop.settings.nav.${id}`)
      ),
  }));

  return (
    <>
      {bar && <WindowDrag />}
      <Dialog
        open
        // With the site behind it a press outside, Esc and × step it aside; without it there is nothing under it, so it
        // stays (and shows no ×).
        onOpenChange={(next) => !next && site.there && void host.hideLayer().catch(() => {})}
        title={t("desktop.settings.nav.thisDevice")}
        sectionTitle={t(`desktop.settings.nav.${open}`)}
        size="lg"
        backdrop={<CalmHorizon />}
        closable={site.there}
        className={site.there ? "dk-sx" : "dk-sx dk-sx--stay"}
        onEscapeKeyDown={(e) => {
          if (e.target instanceof Element && e.target.closest("[data-own-escape]")) e.preventDefault();
        }}
        actions={HEAD_ACTIONS.has(open) ? <span ref={setActs} className="ac-acts" /> : undefined}
      >
        <DialogSections
          label={t("desktop.settings.nav.label")}
          sections={sections}
          search={
            <SettingsSearch
              key={`${shownAt}-${open}`}
              shown={shown}
              ctx={ctx}
              onPick={(section, focus) => {
                setAsked({ section, focus, search: true });
              }}
            />
          }
          value={open}
          onValueChange={(section) => setAsked({ section })}
        >
          <HeadActions.Provider value={acts}>
            <div className="dk-page" ref={pageRef} tabIndex={-1}>
              {!site.there && awayName && (
                <SettingRow
                  lead={<Icon name="alert" size={16} />}
                  title={<span className="dk-sx__warn">{t("desktop.settings.away.title", { name: awayName })}</span>}
                  hint={hintFor(
                    t,
                    t("desktop.settings.away.title", { name: awayName }),
                    t("desktop.settings.away.body"),
                  )}
                >
                  <Button size="sm" onClick={() => current && void host.chooseServer(current).catch(failed)}>
                    {t("desktop.common.retry")}
                  </Button>
                </SettingRow>
              )}
              {body}
            </div>
          </HeadActions.Provider>
        </DialogSections>
      </Dialog>
    </>
  );
}

/** What the person does that ends keeping an asked row in view. */
const PERSON_ACTS = ["wheel", "touchstart", "pointerdown", "keydown", "click"] as const;

/** The sections whose actions sit on the dialog's head, beside ×. */
const HEAD_ACTIONS: ReadonlySet<LayerSection> = new Set(["activity", "server"]);

/**
 * The window's top 48pt still drag it while the dialog is up, as the site's own title bar does (a Mac, Windows without
 * the system's title bar). Over the scrim, and its press never reaches the dialog as a press outside.
 */
function WindowDrag() {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const stop = (e: Event) => e.stopPropagation();
    el.addEventListener("pointerdown", stop);
    return () => el.removeEventListener("pointerdown", stop);
  }, []);
  return <div ref={strip} className="dk-sx__drag" data-tauri-drag-region />;
}
