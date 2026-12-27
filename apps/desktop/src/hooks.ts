import type { ControlAgent } from "@agenteschat/adapters/runner-control";
import type { WifiIphone } from "@agenteschat/client";
import { WIFI_IPHONES_POLL_MS } from "@agenteschat/client/lib/devices";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useHost } from "./app";
import { visibleInterval } from "./control/visible-interval";
import { prefKey, readPref, writePref } from "./prefs";

export { readPref, writePref };

import { siteApi } from "./control/devices";
import { type LocalServerStatus, NO_SERVER, type Tailnet } from "./control/local-server";
import type { ServerWorkspaces } from "./control/server";
import type { Home } from "./control/store";
import {
  type LatestRelease,
  latestUrl,
  nextCheckIn,
  parseLatest,
  type UpdateState,
  updateStateOf,
} from "./control/version";
import type { AppInfo, Host, LayerState, WindowName } from "./host/types";
import { settingsRouteOf } from "./layer/routes";

/**
 * The iPhones on this Mac's Wi-Fi that trust it, from its server (`GET …/wifi-iphones`, for who may manage the Mac),
 * asked every `WIFI_IPHONES_POLL_MS` while `on`. `pick` picks one (and throws what the server said); `using` is the one
 * being picked.
 */
export function useWifiIphones(
  at: { server: string | null; orgId: string | null; machineId: string | null },
  on: boolean,
) {
  const host = useHost();
  const { server, orgId, machineId } = at;
  const [available, setAvailable] = useState<WifiIphone[]>([]);
  const [using, setUsing] = useState<string | null>(null);
  useEffect(() => {
    if (!on || !server || !orgId || !machineId) {
      setAvailable([]);
      return;
    }
    let live = true;
    const ask = () =>
      siteApi(host, server)
        .devices.wifiIphones(orgId, machineId)
        .then((r) => live && setAvailable(r.available))
        .catch(() => live && setAvailable([]));
    void ask();
    const stop = visibleInterval(ask, WIFI_IPHONES_POLL_MS);
    return () => {
      live = false;
      stop();
    };
  }, [host, server, orgId, machineId, on]);
  const pick = async (serial: string) => {
    if (!server || !orgId || !machineId) return;
    setUsing(serial);
    try {
      setAvailable((await siteApi(host, server).devices.pickIphoneOverWifi(orgId, machineId, serial)).available);
    } finally {
      setUsing(null);
    }
  };
  return { available, pick, using };
}

// Version, architecture and renderer cannot change during a launch. Share the pending call too.
const appInfo = new WeakMap<Host, Promise<AppInfo>>();
export function readAppInfo(host: Host): Promise<AppInfo> {
  let result = appInfo.get(host);
  if (!result) {
    result = host.appInfo().catch((error) => {
      appInfo.delete(host);
      throw error;
    });
    appInfo.set(host, result);
  }
  return result;
}

export function useAppInfo(): AppInfo | null {
  const host = useHost();
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    let live = true;
    void readAppInfo(host)
      .then((i) => live && setInfo(i))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [host]);
  return info;
}

export interface UpdateCheck {
  state: UpdateState;
  checkedAt: number | null;
  checking: boolean;
  failed: boolean;
  check: () => Promise<UpdateState | null>;
  version: string | null;
}

/**
 * The "Versão nova" check against our server (ADR 0036 §9): once at the start. `auto`: again every 6 hours, sooner
 * after one that failed (the popover window, which owns the tray icon); otherwise only when asked (Preferences).
 */
export function useUpdateCheck(auto: boolean): UpdateCheck {
  const info = useAppInfo();
  const [latest, setLatest] = useState<LatestRelease | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const version = info?.version ?? null;
  const arch = info?.arch ?? null;
  const os = info?.os ?? null;

  const check = useCallback(async (): Promise<UpdateState | null> => {
    if (!version || !arch || !os) return null;
    setChecking(true);
    setFailed(false);
    // A check that hasn't answered in 15 s failed. A timer, not `AbortSignal.timeout`, which macOS 11's WebKit lacks.
    const quit = new AbortController();
    const timer = setTimeout(() => quit.abort(), 15_000);
    try {
      const res = await fetch(latestUrl(os, arch), { headers: { accept: "application/json" }, signal: quit.signal });
      // 404: no release published yet (or the server can't read them): nothing to offer.
      const found = res.ok ? parseLatest(await res.json()) : null;
      if (!res.ok && res.status !== 404) throw new Error(String(res.status));
      setLatest(found);
      setCheckedAt(Date.now());
      return updateStateOf(version, found);
    } catch {
      setFailed(true);
      return null;
    } finally {
      clearTimeout(timer);
      setChecking(false);
    }
  }, [version, arch, os]);

  useEffect(() => {
    if (!version) return;
    let live = true;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      failures = (await check()) ? 0 : failures + 1;
      if (auto && live) timer = setTimeout(look, nextCheckIn(failures));
    };
    void look();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [auto, version, check]);

  return { state: updateStateOf(version ?? "0.0.0", latest), checkedAt, checking, failed, check, version };
}

/** Share one initial read and one subscription among all the sections in a window. */
function localServerStore(host: Host) {
  let value = NO_SERVER;
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) {
      let live = true;
      let received = false;
      const update = (next: LocalServerStatus) => {
        if (!live) return;
        received = true;
        value = next;
        for (const notify of listeners) notify();
      };
      const off = host.onLocalServer(update);
      // A state change during the initial read is newer than its reply.
      void host
        .localServer()
        .then((first) => {
          if (!received) update(first);
        })
        .catch(() => {});
      stop = () => {
        live = false;
        off();
      };
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        stop?.();
        stop = undefined;
      }
    };
  }
  return { subscribe, get: () => value };
}

const localServers = new WeakMap<Host, ReturnType<typeof localServerStore>>();
export function useLocalServer(): LocalServerStatus {
  const host = useHost();
  let store = localServers.get(host);
  if (!store) {
    store = localServerStore(host);
    localServers.set(host, store);
  }
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Every server's workspaces, read again whenever they change. Null until the first answer. */
export function useWorkspaces(): ServerWorkspaces[] | null {
  const host = useHost();
  const [list, setList] = useState<ServerWorkspaces[] | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      void host
        .workspaces()
        .then((l) => live && setList(l))
        .catch(() => live && setList((last) => last ?? []));
    read();
    const off = host.onWorkspaces(read);
    return () => {
      live = false;
      off();
    };
  }, [host]);
  return list;
}

/**
 * What Tailscale is doing on this computer, read again each time the window comes to the front (the person may
 * have just connected it). Null until the first read answers, which can take a couple of seconds: guessing a state
 * before that would show its line, then take it back.
 */
export function useTailnet(): Tailnet | null {
  const host = useHost();
  const [tailnet, setTailnet] = useState<Tailnet | null>(null);
  useEffect(() => {
    let readAt = 0;
    const read = () => {
      // Each read runs `tailscale status`: a window brought up again and again reads at most every 15 s.
      if (Date.now() - readAt < TAILNET_READ_GAP_MS) return;
      readAt = Date.now();
      void host
        .tailscale()
        .then(setTailnet)
        .catch(() => setTailnet({ state: "missing" }));
    };
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [host]);
  return tailnet;
}

const TAILNET_READ_GAP_MS = 15_000;

/** Runs `fn` whenever the shell brings this window up (the popover, the notch; the app layer has `useLayerShown`). */
export function useOnShown(name: WindowName, fn: () => void) {
  const host = useHost();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(
    () =>
      host.onShown((shown) => {
        if (shown === name) ref.current();
      }),
    [host, name],
  );
}

/**
 * Runs `fn` whenever the app layer puts a route on screen (a new `seq` with the layer showing): what `useOnShown` was
 * for the windows it replaced. Not for the state it starts with: the screen reads that when it mounts.
 */
export function useLayerShown(fn: (state: LayerState) => void) {
  const host = useHost();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let last: number | null = null;
    void host
      .layerState()
      .then((s) => {
        last ??= s.seq;
      })
      .catch(() => {});
    return host.onLayer((state) => {
      if (state.mode === "hidden" || state.route === null || state.seq === last) return;
      last = state.seq;
      ref.current(state);
    });
  }, [host]);
}

/** The agent's look from its organization's agents list (jobs and requests carry only id and name). */
export function agentOf(home: Home | undefined, agent: { id: string; name: string }): ControlAgent {
  const known = home?.status?.agents.find((a) => a.id === agent.id);
  return known ?? { id: agent.id, handle: agent.name.toLowerCase(), name: agent.name };
}

/** A small per-viewer preference kept in the web view's storage (survives restarts). */
export function usePref<T>(key: string, fallback: T): [T, (value: T) => void] {
  const read = (): T => {
    try {
      const raw = localStorage.getItem(prefKey(key));
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  };
  const [value, setValue] = useState<T>(read);
  const set = useCallback(
    (v: T) => {
      setValue(v);
      try {
        localStorage.setItem(prefKey(key), JSON.stringify(v));
      } catch {
        // Not kept; still applies now.
      }
    },
    [key],
  );
  return [value, set];
}

/** This computer's settings (the app layer, ADR 0265), on the section an old Preferences tab name became. */
export function useOpenPrefs() {
  const host = useHost();
  return useCallback(
    (tab?: string) => {
      void host.showLayer(settingsRouteOf(tab)).catch(() => {});
    },
    [host],
  );
}

/**
 * The action running now, by name: its button shows `loading` and no other starts until it ends, so a second press
 * never sends it twice. Each action says its own errors.
 */
export function usePending<K extends string>() {
  const [pending, setPending] = useState<K | null>(null);
  const running = useRef(false);
  const run = useCallback(async (key: K, action: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true;
    setPending(key);
    try {
      await action();
    } finally {
      running.current = false;
      setPending(null);
    }
  }, []);
  return [pending, run] as const;
}

/**
 * Whether the person signed in to the server at `address` has no password (the owner signs in on this computer
 * without one, the app's one-time sign-in): elsewhere they need one, or a code from a device signed in. Asked while
 * `on`; false until known.
 */
export function useNoPassword(address: string, on: boolean): boolean {
  const host = useHost();
  const [noPassword, setNoPassword] = useState(false);
  useEffect(() => {
    if (!on || !address) return;
    let live = true;
    void host
      .siteFetch(address, "GET", "/api/app/me")
      .then((a) => {
        const me = a.status === 200 ? (JSON.parse(a.body) as { user?: { hasPassword?: boolean } }) : null;
        if (live) setNoPassword(me?.user?.hasPassword === false);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [host, address, on]);
  return noPassword;
}
