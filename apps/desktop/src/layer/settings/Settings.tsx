/**
 * Settings › This computer on the main window's app layer (ADR 0265 §6): the kit's dialog over the workspace's page,
 * its sections (`DialogSections`) in a list beside the page: Overview, Folders and tools, Server on this computer (only
 * while the app runs it), Activity and App settings. The head holds the title, the open section's actions and ×; the
 * page scrolls under it. The workspace's own settings stay on its page. ×, a press outside, Esc and ⌘W close it;
 * without the site behind it (offline, its server down, signed out) it stays, and a row on top says what waits for the
 * connection. Everything about this computer acts
 * through its own runners and the app; nothing is granted from the site.
 */
import { Button, Dialog, DialogSections, SettingRow } from "@agenteschat/ui";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useSnapshot } from "../../app";
import { homeServer, serverName } from "../../control/server";
import { type Home, orgName, pairedHomes } from "../../control/store";
import { type UpdateCheck, useLocalServer, useUpdateCheck } from "../../hooks";
import type { LayerSection, LayerState } from "../../host/types";
import { type Essentials, useEssentials } from "../../ui/essentials";
import { HeadActions, hintFor } from "../../ui/settings";
import { useWindowBar } from "../window-bar";
import { Access } from "./Access";
import { Activity } from "./Activity";
import { AppSettings } from "./AppSettings";
import { Overview } from "./Overview";
import { ServerHere } from "./Server";
import { sectionFor, sectionsOf } from "./sections";
import "./settings.css";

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
  const essentials = useEssentials(update.state, homes);
  const needs = essentials.needs;
  const shown = sectionsOf({
    works: homes.length > 0,
    server: local.run || (local.installed === "app" && local.owner),
  });
  const [asked, setAsked] = useState(() => ({ section, focus }));
  const [picked, setPicked] = useState<LayerSection | null>(null);
  // The head's own line, where a section puts its actions (`PageHead`).
  const [acts, setActs] = useState<HTMLSpanElement | null>(null);
  const open = picked && shown.includes(picked) ? picked : sectionFor(asked, shown);

  // Shown again, maybe on another section or row (the site's rows, the popover's menu).
  const firstShown = useRef(shownAt);
  const again = useRef(() => {});
  again.current = () => {
    setAsked({ section, focus });
    setPicked(null);
    void update.check();
    essentials.reread();
  };
  useLayoutEffect(() => {
    if (shownAt === undefined || shownAt === firstShown.current) return;
    firstShown.current = shownAt;
    again.current();
  }, [shownAt]);

  // The asked row, brought into view once its section drew it. No ring: a ring is for keyboard focus alone.
  const askedFocus = picked ? undefined : asked.focus;
  const pageRef = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: again once another section drew its rows
  useEffect(() => {
    // The site's and the popover's row names are plain words (main_window.rs checks them).
    if (!askedFocus || !/^[a-z]+$/i.test(askedFocus)) return;
    let waiting: MutationObserver | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let follow: ResizeObserver | undefined;
    const stop = () => {
      clearTimeout(timeout);
      waiting?.disconnect();
      follow?.disconnect();
      for (const type of PERSON_ACTS) window.removeEventListener(type, stop, true);
    };
    const find = () => {
      const page = pageRef.current;
      const el = page?.querySelector<HTMLElement>(`[data-focus="${askedFocus}"]`);
      if (!page || !el) return false;
      waiting?.disconnect();
      clearTimeout(timeout);
      const center = () => el.scrollIntoView?.({ block: "center" });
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
  }, [askedFocus, open, shownAt]);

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
  const siteGo = (path: string) => void host.siteGo(path).catch(() => {});
  const show = (id: LayerSection, rowFocus?: string) => {
    setPicked(null);
    setAsked({ section: id, focus: rowFocus });
  };
  const ctx: SettingsContext = {
    homes,
    essentials,
    update,
    org: site.there ? site.org : null,
    siteThere: site.there,
    siteGo,
    focus: askedFocus,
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
    label:
      id === "overview" && needs > 0 ? (
        <>
          {t(`desktop.settings.nav.${id}`)}
          <span className="dk-sx__dot">
            <span className="ac-visually-hidden">{t("desktop.settings.nav.needs", { count: needs })}</span>
          </span>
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
        size="lg"
        closable={site.there}
        className={site.there ? "dk-sx" : "dk-sx dk-sx--stay"}
        onEscapeKeyDown={(e) => {
          if (e.target instanceof Element && e.target.closest("[data-own-escape]")) e.preventDefault();
        }}
        actions={HEAD_ACTIONS.has(open) ? <span ref={setActs} className="dk-sx__acts" /> : undefined}
      >
        <DialogSections
          label={t("desktop.settings.nav.label")}
          sections={sections}
          value={open}
          onValueChange={(id) => {
            setPicked(id);
            setAsked({ section: id, focus: undefined });
          }}
        >
          <HeadActions.Provider value={acts}>
            <TopOnChange value={open} />
            <div className="dk-page" ref={pageRef}>
              {!site.there && awayName && (
                <SettingRow
                  // In the waiting colour: this Mac's "All set" under it is about the Mac, this is what is wrong.
                  title={<span className="dk-sx__warn">{t("desktop.settings.away.title", { name: awayName })}</span>}
                  hint={hintFor(
                    t,
                    t("desktop.settings.away.title", { name: awayName }),
                    t("desktop.settings.away.body"),
                  )}
                >
                  <Button size="sm" onClick={() => current && void host.chooseServer(current).catch(() => {})}>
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

/** Another section starts at its top, not where the last one was scrolled to. */
function TopOnChange({ value }: { value: string }) {
  const mark = useRef<HTMLSpanElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: again on each section
  useLayoutEffect(() => {
    mark.current?.closest(".ac-dialog__page")?.scrollTo?.({ top: 0 });
  }, [value]);
  return <span ref={mark} hidden />;
}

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
