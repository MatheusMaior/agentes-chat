/**
 * The app layer (ADR 0265): the app's own screens in the main window, a web view of their own over the site
 * (app_layer.rs). Rust keeps the route and how it shows (`LayerState`); this draws it, says once it painted each route
 * (the layer appears only then, never with the screen it showed before), and sets `body[data-mode]`: `full` takes the
 * window (opaque), `sheet` is transparent over the site with a scrim and a card (macOS only), `hidden` draws nothing.
 *
 * Until the new screens land, each route shows today's: the first run, the settings' tabs, and the pairing, Prepare,
 * link and iPhone screens in a sheet's card.
 */
import { holdSkies } from "@agenteschat/ui";
import { lazy, type ReactNode, startTransition, useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useHost } from "../app";
import { readAppInfo } from "../hooks";
import type { LayerMode, LayerRoute, LayerState } from "../host/types";
import { isSheet, routeKey } from "./routes";
import { SheetFrame } from "./sheets/SheetFrame";
import { LayerWindowButtons, useWindowBar } from "./window-bar";
import "./layer.css";

const FirstRun = lazy(() => import("./first-run/FirstRun").then((m) => ({ default: m.FirstRun })));
const Settings = lazy(() => import("./settings/Settings").then((m) => ({ default: m.Settings })));
const IphoneSheet = lazy(() => import("./sheets/IphoneSheet").then((m) => ({ default: m.IphoneSheet })));
const PairLinkSheet = lazy(() => import("./sheets/PairLinkSheet").then((m) => ({ default: m.PairLinkSheet })));
const PermissionAskSheet = lazy(() =>
  import("./sheets/PermissionAskSheet").then((m) => ({ default: m.PermissionAskSheet })),
);
const PrepareSheet = lazy(() => import("./sheets/PrepareSheet").then((m) => ({ default: m.PrepareSheet })));
const ReadySheet = lazy(() => import("./sheets/ReadySheet").then((m) => ({ default: m.ReadySheet })));

export function AppLayer() {
  const host = useHost();
  // WebKitGTK in software mode repaints the entire first-run window for each frame of the sky.
  useEffect(() => {
    if (host.platform !== "linux") return;
    void readAppInfo(host)
      .then((info) => holdSkies(info.renderer === "cpu"))
      .catch(() => {});
  }, [host]);
  const [state, setState] = useState<LayerState | null>(null);
  useEffect(() => {
    let live = true;
    // A site/full-screen change can share the route's sequence. Its event wins over a late initial read.
    let newestEvent = -1;
    const take = (next: LayerState) => {
      if (!live || next.seq < newestEvent) return;
      newestEvent = next.seq;
      const show = () => setState((prev) => (prev && prev.seq > next.seq ? prev : next));
      // Keep the current route while the next screen loads under WindowView's Suspense boundary. Hide immediately.
      if (next.route) startTransition(show);
      else show();
    };
    const off = host.onLayer(take);
    host
      .layerState()
      .then((state) => {
        if (state.seq > newestEvent) take(state);
      })
      .catch(() => {});
    return () => {
      live = false;
      off();
    };
  }, [host]);

  const route = state?.route ?? null;
  const mode: LayerMode = route ? (state?.mode ?? "hidden") : "hidden";
  const fullScreen = state?.fullScreen === true;
  const mac = host.platform === "mac";
  // The window's top bar is the layer's (a Mac's, Windows' without the system's title bar): `--window-top` keeps it.
  const bar = useWindowBar();
  useLayoutEffect(() => {
    document.body.dataset.mode = mode;
    document.body.toggleAttribute("data-mac", mac);
    document.body.toggleAttribute("data-bar", bar);
    document.documentElement.toggleAttribute("data-fullscreen", fullScreen);
  }, [mode, fullScreen, mac, bar]);

  const hide = useCallback(() => void host.hideLayer().catch(() => {}), [host]);

  // ⌘W / Ctrl+W, and Esc where the screen has no Esc of its own: settings and sheets step aside (the site, or its
  // cover saying why it isn't there, comes back; with no server at all, Rust puts the first run back). The first run
  // stays: its own Esc goes back a step.
  const screen = route?.screen;
  useEffect(() => {
    if (!screen || screen === "firstRun") return;
    // This computer's settings are the kit's dialog: Esc and a press outside are its own.
    const ownEscape = screen === "link" || screen === "iphone" || screen === "settings";
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const close = e.key.toLowerCase() === "w" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey;
      const escapes = e.key === "Escape" && !ownEscape;
      if (!close && !escapes) return;
      e.preventDefault();
      hide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [screen, hide]);

  if (!route || !state) return <div className="dk-layer" data-mode="hidden" />;
  const shown = <RouteScreen key={routeKey(route)} route={route} seq={state.seq} site={state.site} onClose={hide} />;
  return (
    <>
      {/* This computer's settings: the kit's dialog, its own scrim over the site (or over the app's background without
          it). A sheet: a card over the site (a Mac with the site there), else the same card on the app's background.
          Every card is as large as what it holds, a connect link from the first run too. */}
      {route.screen === "settings" ? (
        shown
      ) : isSheet(route) ? (
        <SheetFrame mode={mode === "sheet" ? "sheet" : "full"} bar={bar}>
          {shown}
        </SheetFrame>
      ) : (
        <LayerFrame bar={bar}>{shown}</LayerFrame>
      )}
      {mode !== "hidden" && <LayerWindowButtons onSky={route.screen === "firstRun"} />}
    </>
  );
}

/**
 * The layer's frame for a screen of the whole window, with the window's 48pt bar on top where the layer covers it (it
 * drags the window and keeps the room for its buttons, as the site's own title bar does). Sheets have theirs
 * (`SheetFrame`).
 */
function LayerFrame({ bar, children }: { bar: boolean; children: ReactNode }) {
  return (
    <div className="dk-layer" data-mode="full">
      {bar && <div className="dk-layer__bar" data-tauri-drag-region />}
      <div className="dk-layer__page">{children}</div>
    </div>
  );
}

/** Today's screen for a route. */
function RouteScreen({
  route,
  seq,
  site,
  onClose,
}: {
  route: LayerRoute;
  seq: number;
  site: LayerState["site"];
  onClose: () => void;
}) {
  const host = useHost();
  // The route and its portals must have committed before Rust reveals the layer. The web view is still
  // hidden so animation frames may be suspended until that very reveal. Cancel superseded commits.
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live) void host.layerPainted(seq).catch(() => {});
    });
    return () => {
      live = false;
    };
  }, [host, seq]);

  switch (route.screen) {
    case "firstRun":
      return <FirstRun mode={route.mode} shownAt={seq} />;
    // The first run takes the waiting link itself (`takeLink`) and shows it in large type, alone in its sheet.
    case "link":
      return <FirstRun shownAt={seq} linkOnly />;
    case "settings":
      return <Settings section={route.section} focus={route.focus} shownAt={seq} initialSite={site} />;
    case "pairOffer":
      return <ReadySheet target={route.target} onClose={onClose} />;
    case "prepare":
      return <PrepareSheet org={route.org} server={route.server} resumed={route.resumed} onClose={onClose} />;
    case "pairLink":
      return <PairLinkSheet server={route.server} code={route.code} onClose={onClose} />;
    case "iphone":
      return <IphoneSheet onClose={onClose} />;
    case "permissionAsk":
      return <PermissionAskSheet onClose={onClose} />;
  }
}
