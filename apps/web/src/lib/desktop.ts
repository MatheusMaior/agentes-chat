import type { AppNotification, SignInProvider } from "@agenteschat/client";
import { deviceNoticeOf } from "@agenteschat/client/lib/devices";
import { firstName, isUuid } from "@agenteschat/client/lib/format";
import { type NoticeElsewhere, noticeLine, titleFrom } from "@agenteschat/client/lib/island";
import { mediaWord } from "@agenteschat/client/lib/media";
import { openTarget, targetPath } from "@agenteschat/client/lib/notifications";
import { setWindowSeen } from "@agenteschat/ui";
import type { i18n as I18n, TFunction } from "i18next";
import { useEffect } from "react";
import { reloadWouldCut } from "./app-version";
import { pushOpenPath } from "./push-open";
import { titleUnderRing } from "./ring-title";
import type { DesktopServerWorkspaces } from "./workspaces";

/**
 * The site inside the agentes.chat desktop app (ADR 0036, ADR 0066): the app's main window loads it and
 * sets `window.__agentesDesktop` before it starts. The site gets nothing of the computer but how it draws
 * (`renderer`, and on Linux `system`: distribution, session, WebKitGTK, graphics card). It draws its own
 * title bar and sends Google/Apple sign-in to the browser (`apps/desktop/src-tauri/src/main_window.rs`).
 */
export const inDesktopApp = () =>
  typeof window !== "undefined" && Boolean((window as { __agentesDesktop?: unknown }).__agentesDesktop);

export type DesktopPlatform = "mac" | "windows" | "linux";

/** The system the app runs on; apps from before Windows and Linux say nothing, and were Macs. */
export function desktopPlatform(): DesktopPlatform | null {
  if (!inDesktopApp()) return null;
  const platform = (window as { __agentesDesktop?: { platform?: unknown } }).__agentesDesktop?.platform;
  return platform === "windows" || platform === "linux" ? platform : "mac";
}

/**
 * How the app's window paints: "cpu" when every frame is drawn in software (Linux's WebKitGTK without its graphics
 * card path). Apps from before say nothing, and on Linux they always painted on the CPU.
 */
export function desktopRenderer(): "gpu" | "cpu" | null {
  const platform = desktopPlatform();
  if (!platform) return null;
  const renderer = (window as { __agentesDesktop?: { renderer?: unknown } }).__agentesDesktop?.renderer;
  if (renderer === "gpu" || renderer === "cpu") return renderer;
  return platform === "linux" ? "cpu" : "gpu";
}

/**
 * Whether the app's window can be seen, where its page isn't told (Windows' WebView2 stays visible minimized, covered
 * or in the tray, ADR 0228): the app says it through `window.__agentesSeen` (`seen` in `window.__agentesDesktop`,
 * seen.rs). Until it does, and in Windows apps from before, which never do, a window without the focus counts as out of
 * sight: a start at login loads the page in a window nobody has opened.
 */
export function followWindowSeen() {
  if (desktopPlatform() !== "windows") return;
  const app = window as { __agentesDesktop?: { seen?: unknown }; __agentesSeen?: (seen: boolean) => void };
  if (app.__agentesDesktop?.seen === true) app.__agentesSeen = setWindowSeen;
  setWindowSeen(false);
}

/** The app asks this before it updates itself with nobody there (comeback.rs), as closing cuts what a reload cuts. */
export function offerReloadCuts() {
  if (inDesktopApp()) Object.assign(window, { __agentesReloadCuts: () => reloadWouldCut() });
}

/** The desktop app's own version ("1.4.0"), or null outside it. */
export function desktopVersion(): string | null {
  const version = (window as { __agentesDesktop?: { version?: unknown } }).__agentesDesktop?.version;
  return inDesktopApp() && typeof version === "string" && version ? version : null;
}

/**
 * The system's version (`15.1`, on a Mac only) and the chip the desktop app runs on (`aarch64`), for the error
 * reports; apps from before say neither.
 */
export function desktopMachine(): { osVersion?: string; arch?: string } {
  if (!inDesktopApp()) return {};
  const app = (window as { __agentesDesktop?: { osVersion?: unknown; arch?: unknown } }).__agentesDesktop;
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  return { osVersion: text(app?.osVersion), arch: text(app?.arch) };
}

/** How the desktop app draws on this computer, for the error reports' tags (`desktop_*`); nothing outside the app. */
export function desktopReportTags(): Record<string, string> {
  const renderer = desktopRenderer();
  if (!renderer) return {};
  const system = (window as { __agentesDesktop?: { system?: unknown } }).__agentesDesktop?.system;
  const tags: Record<string, string> = { desktop_renderer: renderer };
  if (system && typeof system === "object")
    for (const [key, value] of Object.entries(system))
      if (typeof value === "string" && value) tags[`desktop_${key}`] = value;
  return tags;
}

/**
 * `{{device}}` in the site's words about this computer ("Use this Mac", "Use this computer"), in the
 * page's language, kept right when the language changes.
 */
export function applyDesktopDevice(i18n: I18n, platform: DesktopPlatform) {
  const apply = () => {
    const interpolation = i18n.options.interpolation ?? {};
    interpolation.defaultVariables = {
      ...interpolation.defaultVariables,
      device: i18n.t(`machines.thisMac.device.${platform}`),
    };
    i18n.options.interpolation = interpolation;
  };
  apply();
  i18n.on("languageChanged", apply);
}

/** What a phone gets pushed (apps/server push.ts), and so what the desktop app shows while in the background. */
const NOTICE_KINDS = [
  "mention",
  "dm",
  "agent_reply",
  "agent_question",
  "approval",
  "mission_stopped",
  "routine_failed",
  "run_failed",
  "routine_paused",
  "browser_handoff",
  "secret_request",
  "call_incoming",
  "call_missed",
] as const;
type NoticeKind = (typeof NOTICE_KINDS)[number];
const isNoticeKind = (kind: string): kind is NoticeKind => (NOTICE_KINDS as readonly string[]).includes(kind);
const NOTICE_TITLE_MAX = 80;
const NOTICE_BODY_MAX = 180;
/** Of the title: a long workspace name leaves room for what happened. */
const NOTICE_WORKSPACE_MAX = 40;

const oneLine = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

/**
 * The desktop app's notification for one that just arrived (`notification.upserted`): new and unread, of a
 * kind a phone would get pushed, or waiting on the person. Its page, which its click opens, is where the inbox
 * opens it (the message itself, in its conversation or thread), or the inbox when it has no page of its own. Merged
 * into one already there, read, or done: none. Someone's agent using a phone of the person's: "Lia is using Pixel 8",
 * what it does for whom, the phone's page, and `phoneId` for the notification's Stop (`agentName` names the agent).
 * A call ringing the person: "Ana is calling" (`personName` names them), and `ring`, which keeps the app's icon
 * calling for them until they come (ADR 0298). One they missed: "Missed call", and who called.
 */
export function desktopNotice(
  t: TFunction,
  orgId: string,
  n: AppNotification,
  agentName?: (agentId: string) => string | undefined,
  personName?: (userId: string) => string | undefined,
): { title: string; body: string; path: string; phoneId?: string; ring?: boolean } | null {
  if (n.readAt || n.doneAt || n.count > 1) return null;
  if (n.kind === "call_incoming" || n.kind === "call_missed") {
    const rings = n.kind === "call_incoming";
    const from = n.actors[0];
    const name = from ? (from.type === "agent" ? agentName?.(from.id) : personName?.(from.id)) : undefined;
    const target = openTarget(n);
    return {
      title: oneLine(
        !rings ? t("chat.body.call_missed") : name ? t("call.ring.title", { name }) : t("desktopNotice.call_incoming"),
        NOTICE_TITLE_MAX,
      ),
      body: oneLine(rings ? t("call.ring.dm") : (name ?? ""), NOTICE_BODY_MAX),
      path: target ? targetPath(orgId, target) : `/org/${encodeURIComponent(orgId)}/notifications`,
      ...(rings ? { ring: true } : {}),
    };
  }
  const device = n.kind === "device.in_use" ? deviceNoticeOf(n) : null;
  if (device?.phoneId) {
    const agent = device.agentId ? agentName?.(device.agentId) : undefined;
    const person = device.forName ? firstName(device.forName) : null;
    const doing = device.text?.trim() || null;
    const deviceName = device.device;
    return {
      title: oneLine(
        agent
          ? t("desktopNotice.deviceInUse", { agent, deviceName })
          : t("desktopNotice.deviceInUseAny", { deviceName }),
        NOTICE_TITLE_MAX,
      ),
      body: oneLine(
        doing && person
          ? t("desktopNotice.deviceDoingFor", { doing, person })
          : person
            ? t("desktopNotice.deviceFor", { person })
            : (doing ?? ""),
        NOTICE_BODY_MAX,
      ),
      path: `/org/${encodeURIComponent(orgId)}/settings/devices/phones/${encodeURIComponent(device.phoneId)}`,
      phoneId: device.phoneId,
    };
  }
  const kind = isNoticeKind(n.kind) ? n.kind : n.waiting ? "waiting" : null;
  if (!kind) return null;
  const target = openTarget(n);
  return {
    title: oneLine(t(`desktopNotice.${kind}`), NOTICE_TITLE_MAX),
    // The snippet, an approval's action, or the word for a GIF, a sticker or a voice message (ADR 0091, 0100).
    body: oneLine(
      noticeLine(n, (media) => mediaWord(t, media)),
      NOTICE_BODY_MAX,
    ),
    path: target ? targetPath(orgId, target) : `/org/${encodeURIComponent(orgId)}/notifications`,
  };
}

/**
 * The desktop app's notification of another workspace (ADR 0071), of what `desktopNotice` tells of the open one: named
 * after it, and its click opens it there.
 */
export function elsewhereNotice(n: Omit<NoticeElsewhere, "at">) {
  if (!n.waiting && !isNoticeKind(n.kind) && !(n.kind === "device.in_use" && n.phoneId)) return null;
  const workspace = oneLine(n.orgName, NOTICE_WORKSPACE_MAX);
  const room = NOTICE_TITLE_MAX - titleFrom("", workspace).length;
  return {
    title: titleFrom(oneLine(n.title, room), workspace),
    body: oneLine(n.body, NOTICE_BODY_MAX),
    path: pushOpenPath(n.orgId, n.notificationId),
    stop: n.kind === "device.in_use" && n.phoneId ? { orgId: n.orgId, phoneId: n.phoneId } : undefined,
  };
}

/**
 * A connector's OAuth started in the app's window: the provider opens in the browser, which isn't signed in, so
 * the server hands what it sent back to the app (`agenteschat://desktop/connectors/oauth`), which opens
 * `/desktop/connector` in its window to finish there (packages/engine oauth-return.ts). Apps from before say
 * nothing and keep the web's return.
 */
export const takesConnectorReturn = () =>
  (window as { __agentesDesktop?: { connectorReturn?: unknown } }).__agentesDesktop?.connectorReturn === true;

export const oauthReturnPath = (path: string) => (takesConnectorReturn() ? `desktop:${path}` : path);

/** A mailbox's return in that link: `state=mail`, `code=connected|failed` (packages/engine oauth-return.ts). */
export const DESKTOP_MAIL_STATE = "mail";

/** A GitHub App return in that link: `state=github_app`, `code=installed|created` or `error=` (packages/engine oauth-return.ts). */
export const DESKTOP_GITHUB_APP_STATE = "github_app";

/** The window opens this in the browser instead of loading it (main_window.rs). */
export const BROWSER_SIGN_IN_PATH = "/desktop/sign-in";
/** Loading this brings the window to the front (main_window.rs), then goes on to `to`. */
export const SIGNED_IN_PATH = "/desktop/signed-in";

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** 32 random bytes (base64url): kept by the window, never sent until it redeems. */
export function newVerifier() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** The verifier's SHA-256 (base64url): what travels through the browser. */
export async function challengeOf(verifier: string) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

/**
 * The app's link that only brings it forward (deep_link.rs), for the browser's page once a sign-in for it is done. Apps
 * that take it say `signedInLink` in `window.__agentesDesktop`; older ones would show it as a link that isn't one.
 */
export const APP_FRONT_LINK = "agenteschat://desktop/signed-in";
export const takesSignedInLink = () =>
  (window as { __agentesDesktop?: { signedInLink?: unknown } }).__agentesDesktop?.signedInLink === true;

/**
 * The app's link a page's fragment carries (packages/engine oauth-return.ts `desktopBackPage`): only the desktop app's
 * own `agenteschat://desktop/…`, null for any other.
 */
export function desktopLinkIn(hash: string): string | null {
  try {
    const link = decodeURIComponent(hash.replace(/^#/, ""));
    return link.startsWith("agenteschat://desktop/") ? link : null;
  } catch {
    return null;
  }
}

/**
 * The same page here on the web, for a link that opens one in the app (the browser extension's, deep_link.rs
 * `front_page`): the extension may run on a computer without the app. Null for a link that names no page of this server.
 */
export function webPageOf(link: string, origins: readonly string[]): string | null {
  if (!link.startsWith(`${APP_FRONT_LINK}?`)) return null;
  const { server, org, agent } = Object.fromEntries(new URL(link).searchParams);
  if (!server || !origins.includes(server) || !org || !isUuid(org) || (agent && !isUuid(agent))) return null;
  return `/org/${org}/${agent ? `dm/agent/${agent}` : "settings/devices"}`;
}

/**
 * `access`: an early-access link's token, for the sign-up the browser makes (DesktopSignInPage). `back`: the app takes
 * `APP_FRONT_LINK`, so the browser's page hands the person back to it once done.
 */
export const browserSignInUrl = (provider: SignInProvider, requestId: string, access?: string) =>
  `${BROWSER_SIGN_IN_PATH}?${new URLSearchParams({
    provider,
    request: requestId,
    ...(access ? { access } : {}),
    ...(takesSignedInLink() ? { back: "1" } : {}),
  })}`;

/**
 * What the site may ask of this computer (ADR 0036, `this_mac` in main_window.rs): which of this server's
 * organizations it works for, pairing it with one (the app asks the person in its own dialog first; the site
 * then confirms the runner's code with its own session), reconnecting it, the app's settings for this computer on a
 * section (ADR 0265 §6), its access requests, the badge, notifications, the app's icon (ADR 0179) and the app's own
 * speed numbers. Nothing else reaches the computer.
 */
export interface ThisMacStatus {
  orgs: { orgId: string; machineId: string | null; connection: string }[];
  /** False where agents can't work on this computer for this server: a server on this computer itself. */
  agentsHere?: boolean;
  /** This server runs inside the app on this computer: the app signs its owner in ("Continue on this Mac"). */
  local?: boolean;
}

/**
 * What the app measures of itself for the site's speed reports (`vitals` in main_window.rs): its opening, from the
 * app's start to the site's first screen, told once (never for a reload of the page or a start at login), and the
 * memory of the processes behind this window's web view.
 */
export interface DesktopVitals {
  coldStartMs?: number;
  webviewBytes?: number;
}

/** This page's ring, for the app's window: it started, or how it ended (`declined` and `answered`: here). */
export type DesktopRing = "on" | "over" | "declined" | "answered";

type Invoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
const invoke = <T>(request: Record<string, unknown>): Promise<T> => {
  const tauri = (window as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  if (!inDesktopApp() || typeof tauri?.invoke !== "function") return Promise.reject(new Error("not in the app"));
  return tauri.invoke("this_mac", { request }) as Promise<T>;
};

/** The app shows nothing that comes within 3 seconds of the notification before it (`NOTIFY_GAP`, main_window.rs). */
export const NOTICE_GAP_MS = 3200;
/** A longer burst loses its last ones, instead of telling of them long after. */
const NOTICES_HELD_MAX = 10;
/** The app shows 60 an hour (main_window.rs), whatever they are: news that yields leaves half of them to the others. */
export const NEWS_AN_HOUR = 30;
let shownAt: number[] = [];
/** A notification went to the app now. */
const shown = () => {
  noticeSentAt = Date.now();
  shownAt = [...shownAt.filter((at) => at > noticeSentAt - 3600_000), noticeSentAt];
};
let held: { request: Record<string, unknown>; yields: boolean }[] = [];
let noticeSentAt = Number.NEGATIVE_INFINITY;
let noticeTurn: ReturnType<typeof setTimeout> | undefined;

/** One workspace's notification would silence another's: each waits its turn. A call's comes at once. */
async function notifyInTurn(request: Record<string, unknown>, yields: boolean) {
  const front = document.hasFocus();
  if (front || request.ring) {
    // In front the app shows none, and what waited is no news once they leave again.
    if (front) held = [];
    else shown();
    return invoke<unknown>(request);
  }
  const recent = shownAt.filter((at) => at > Date.now() - 3600_000).length;
  if (yields && recent + held.length >= NEWS_AN_HOUR) return;
  const at = yields ? -1 : held.findIndex((one) => one.yields);
  held.splice(at < 0 ? held.length : at, 0, { request, yields });
  held.length = Math.min(held.length, NOTICES_HELD_MAX);
  if (noticeTurn === undefined) nextNotice();
}

function nextNotice() {
  noticeTurn = undefined;
  if (document.hasFocus()) held = [];
  if (held.length === 0) return;
  const left = Math.min(noticeSentAt + NOTICE_GAP_MS - Date.now(), NOTICE_GAP_MS);
  if (left <= 0) {
    shown();
    void invoke(held.shift()?.request ?? {}).catch(() => {});
  }
  noticeTurn = setTimeout(nextNotice, left > 0 ? left : NOTICE_GAP_MS);
}

export const hasDesktopCache = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { cache?: unknown } }).__agentesDesktop?.cache === true;

/** Reads/writes the native Rust snapshot cache (`apps/desktop/src-tauri/src/cache.rs`) over `this_mac`. */
export const desktopCache = {
  takePreload(): Record<string, string> | null {
    if (!hasDesktopCache()) return null;
    const w = window as { __agentesDesktopCache?: Record<string, string> };
    const values = w.__agentesDesktopCache;
    // Consume the bridge's reference, leaving the injected dictionary itself untouched.
    if (!values || typeof values !== "object") return null;
    Reflect.deleteProperty(w, "__agentesDesktopCache");
    return values;
  },
  async get(key: string): Promise<string | null> {
    if (!hasDesktopCache()) return null;
    const res = await invoke<{ value?: string | null }>({ kind: "cacheGet", key }).catch(() => null);
    return typeof res?.value === "string" ? res.value : null;
  },
  async set(key: string, value: string): Promise<void> {
    if (!hasDesktopCache()) return;
    await invoke({ kind: "cacheSet", key, value }).catch(() => undefined);
  },
  async remove(key: string): Promise<void> {
    if (!hasDesktopCache()) return;
    await invoke({ kind: "cacheRemove", key }).catch(() => undefined);
  },
  async clear(): Promise<void> {
    if (!hasDesktopCache()) return;
    await invoke({ kind: "cacheClear" }).catch(() => undefined);
  },
};

/**
 * The site painted its first screen: the app's cover over the window goes and the app's opening ends (apps/desktop
 * cover.rs). The pages in the site's place (`unavailable.html`, the boot's fallback) say it without `site`: they lift
 * the cover and end no opening. `frame`: the site draws the window's buttons (`desktopWindowButtons`); a page that
 * doesn't say so gets the system's title bar back. Older apps don't have it; nothing happens there.
 */
export function pageReady() {
  const tauri = (window as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  if (!inDesktopApp() || typeof tauri?.invoke !== "function") return;
  void tauri.invoke("page_ready", { site: true, frame: desktopWindowButtons() }).catch(() => {});
}

/**
 * The window has no title bar of the system's and the site draws its minimize, maximize and close (Windows, ADR 0306):
 * the app says so (`windowButtons`, apps/desktop title_bar.rs). Apps from before keep the system's bar, and the site
 * draws no buttons there.
 */
export function desktopWindowButtons(): boolean {
  if (desktopPlatform() !== "windows") return false;
  return (window as { __agentesDesktop?: { windowButtons?: unknown } }).__agentesDesktop?.windowButtons === true;
}

export type WindowButton = "minimize" | "maximize" | "close";

/** One of the window's buttons, pressed in the site: the app minimizes, maximizes or restores, or closes the window. */
export function windowButton(button: WindowButton) {
  const tauri = (window as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  if (!inDesktopApp() || typeof tauri?.invoke !== "function") return;
  void tauri.invoke("window_button", { button }).catch(() => {});
}

/**
 * Links that open a new window (`target="_blank"`) in the app: the window's `on_new_window` sends them on, a page
 * of this server to the window and anything else to the browser (main_window.rs). The app's shell plugin adds
 * a click listener of its own to every page (on `body`, as the page loads) that takes these links, even one whose
 * click the page handled, and asks the app over IPC, which the site may not do, so a click did nothing. This one
 * takes the click at the last element under `body` on its way up (the React root, or what the site lays over it in
 * `body`: a dialog, a popover, a side panel, a toast): after the page's own handlers (one that handled the click
 * itself, a popup, keeps it) and before the plugin's, which never sees it. React handles the clicks in what it puts
 * in `body` on `body` itself, after the plugin: a link there that handles its own click does it in `onClickCapture`.
 */
export function routeNewWindowLinks(): () => void {
  const route = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (link?.target !== "_blank" || !/^(https?|mailto|tel):$/.test(link.protocol)) return;
    e.stopPropagation();
    if (e.defaultPrevented) return;
    e.preventDefault();
    window.open(link.href, "_blank", "noopener");
  };
  // Last on that element, after the page's own listeners there, for this click: one a click stopped on its way left
  // behind runs for the next click, which it checks like any other.
  const onClick = (e: MouseEvent) => {
    const path = e.composedPath();
    const top = path[path.indexOf(document.body) - 1] as HTMLElement | undefined;
    top?.removeEventListener("click", route);
    top?.addEventListener("click", route, { once: true });
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

/**
 * The sections of This {{device}}'s settings in the app's own layer (ADR 0265 §6): Overview, Folders and tools, Server
 * on this {{device}} (only while the server runs here), Activity and App settings.
 */
export type ThisDeviceSection = "overview" | "folders" | "server" | "activity" | "app";
export const THIS_DEVICE_SECTIONS: readonly ThisDeviceSection[] = ["overview", "folders", "server", "activity", "app"];

/** What a section opens scrolled to (the app's allowlist, `checked()` in main_window.rs). */
export type ThisDeviceFocus =
  | "tools"
  | "updates"
  | "reach"
  | "telemetry"
  | "phone"
  | "backups"
  | "notifications"
  | "servers";

/**
 * This computer's health as the app keeps it (`thisMacHealth`, ADR 0265 §2): how many of the things that keep agents
 * working need the person now, and whether the server runs on this computer.
 */
export interface ThisDeviceHealth {
  needs: number;
  server: boolean;
}

/** The app has This {{device}}'s settings in its own layer (`settings` in `window.__agentesDesktop`, ADR 0265). */
export const desktopHasSettingsLayer = () => {
  if (!inDesktopApp()) return false;
  const flag = (window as { __agentesDesktop?: { settings?: unknown } }).__agentesDesktop?.settings;
  return flag === 1 || flag === true;
};

/**
 * The Preferences tab of an app from before the layer (ADR 0036), for a section and focus of the layer's: only the ones
 * it had (`folders`, `tools`, `updates`, `servers`); null where it had none.
 */
export type PrefsTab = "folders" | "tools" | "updates" | "servers";
export function prefsTabFor(section?: ThisDeviceSection, focus?: ThisDeviceFocus): PrefsTab | null {
  if (section === "folders") return focus === "tools" ? "tools" : "folders";
  if (section === "overview") return focus === "updates" ? "updates" : null;
  if (section === "server") return "servers";
  if (section === "app") return focus === "servers" ? "servers" : null;
  return null;
}

export const thisMac = {
  status: () => invoke<ThisMacStatus>({ kind: "status" }),
  /**
   * The runner's code for the site to confirm; null when this computer is already in `orgId`. `orgName` is
   * what the app's own dialog names (display only).
   */
  connect: (orgId: string, orgName?: string) =>
    invoke<{ userCode: string | null }>({ kind: "connect", orgId, ...(orgName ? { orgName } : {}) }),
  /** The socket again (this Mac went offline for `orgId`). */
  reconnect: (orgId: string) => invoke<unknown>({ kind: "reconnect", orgId }),
  /**
   * This {{device}}'s settings in the app's layer, on `section` (Overview when none) and scrolled to `focus` (ADR 0265
   * §2). Only apps with the layer (`desktopHasSettingsLayer`); `openThisDeviceSettings` falls back for older ones.
   */
  openSettings: (section?: ThisDeviceSection, focus?: ThisDeviceFocus) =>
    invoke<unknown>({ kind: "settings", ...(section ? { section } : {}), ...(focus ? { focus } : {}) }),
  /** The Preferences window of an app from before the layer (ADR 0036): only as the fallback for those apps. */
  openPrefs: (tab: PrefsTab) => invoke<unknown>({ kind: "prefs", tab }),
  /** How many things need the person on this computer, and whether the server runs here (ADR 0265 §2). */
  health: () =>
    invoke<Partial<ThisDeviceHealth>>({ kind: "thisMacHealth" }).then(
      (h): ThisDeviceHealth => ({
        needs: typeof h?.needs === "number" && Number.isFinite(h.needs) && h.needs > 0 ? Math.floor(h.needs) : 0,
        server: h?.server === true,
      }),
    ),
  /**
   * The Local Network permission, asked just in time (an Android phone pairing over Wi-Fi): the system's own question
   * the first time, System Settings on that list after (ADR 0265 §7).
   */
  localNetwork: () => invoke<unknown>({ kind: "localNetwork" }),
  /** The menu bar's popover, where access requests are answered. */
  showRequests: () => invoke<unknown>({ kind: "requests" }),
  /** System Settings on the microphone's list (a voice message macOS refused); an older app refuses it. */
  openMicrophoneSettings: () => invoke<unknown>({ kind: "privacy", pane: "microphone" }),
  /**
   * The app icon on this computer (ADR 0179): one of the app's ids, or an agent with the Dock's and the windows'
   * pictures drawn here (PNG in base64); the app keeps and shows it, and answers the one kept (nothing asked: reads it).
   */
  appIcon: (
    pick?:
      | { icon: string }
      | { agent: { orgId: string; id: string; name: string; look: object; dock: string; window: string } },
  ) => invoke<{ icon?: string; agent?: unknown }>({ kind: "appIcon", ...pick }),
  /**
   * The call in this window alone, small and always on top (`on`), or the window back as it was: the site's "Pop out"
   * in a call. Only apps that say `callFloat`.
   */
  callFloat: (on: boolean) => invoke<unknown>({ kind: "callFloat", on }),
  /** The Dock's badge: how many wait on the person, and unread (a dot when nothing waits). */
  badge: (waiting: number, unread: number) => invoke<unknown>({ kind: "badge", waiting, unread }),
  /** The Mac's Go menu: the person's organizations (⌘⌥1–9). */
  orgs: (orgs: { id: string; name: string }[]) => invoke<unknown>({ kind: "orgs", orgs }),
  /**
   * The language the site shows: the app's own windows (This {{device}}, the menu bar's) follow it while no language
   * is picked in the app's settings. Only apps that say `locale`.
   */
  locale: (locale: string) => invoke<unknown>({ kind: "locale", locale }),
  /**
   * A notification while the app is in the background, in its turn (`notifyInTurn`; the app shows at most 60 an hour);
   * `path` opens on a click. With `phoneId` (a phone of the person's that someone's agent uses), it has a Stop button,
   * the same stop as the web's. `ring`: a call ringing the person, whose icon keeps calling until they come (an app from
   * before shows it once). `yields`: news that lets the others go first.
   */
  notify: (
    title: string,
    body: string,
    path: string,
    stop?: { orgId: string; phoneId: string },
    ring?: boolean,
    yields = false,
  ) => notifyInTurn({ kind: "notify", title, body, path, ...stop, ...(ring ? { ring: true } : {}) }, yields),
  /**
   * A call started or stopped ringing in this page: the app's window comes in front without taking the keyboard, and
   * goes back as it was when the ring ends without an answer here (ring.rs). An older app refuses.
   */
  ring: (state: DesktopRing) => invoke<unknown>({ kind: "ring", state }),
  /**
   * On the server the app runs here: the app signs its owner in (its owner key buys a one-time sign-in, which
   * this window trades at `/desktop/handover`; the key never reaches the page). The window moves there.
   */
  signIn: () => invoke<unknown>({ kind: "signIn" }),
  /** The app's own window to pick another server (its first run), from the sign-in page. */
  otherServer: () => invoke<unknown>({ kind: "servers" }),
  /** The folder where the server the app runs here keeps its files, in Finder or the file manager. */
  revealFiles: () => invoke<unknown>({ kind: "files" }),
  /** The other servers' workspaces, as the app read them with each one's session (ADR 0154). */
  workspaces: () => invoke<{ servers: DesktopServerWorkspaces[] }>({ kind: "workspaces" }).then((r) => r.servers),
  /**
   * The window goes to a workspace of another server of the app's list, already signed in there. `account`: which of
   * that server's accounts it belongs to, when the app read several (ADR 0183).
   */
  openWorkspace: (server: string, orgId: string, account?: string) =>
    invoke<unknown>({ kind: "openWorkspace", server, orgId, ...(account ? { account } : {}) }),
  /**
   * The server's support chat may load in this window's frame: the app asks the server where it is (never this page)
   * and answers its origin. Only apps that say `supportChat`; refused where the server has none.
   */
  supportChat: () => invoke<{ url: string }>({ kind: "supportChat" }),
  /** The app's own speed numbers (`DesktopVitals`); an older app refuses. */
  vitals: () => invoke<DesktopVitals>({ kind: "vitals" }),
  /** The app's own window to add a workspace: a new one on agentes.chat, or the team's server. */
  addWorkspace: () => invoke<unknown>({ kind: "addWorkspace" }),
  /**
   * The window goes to a server of the app's list on its own first page (its sign-in when the app has no session
   * there). An app without it refuses: the caller falls back to the app's servers window.
   */
  openServer: (server: string) => invoke<unknown>({ kind: "openServer", server }),
  /**
   * A sign-in through the computer (ADR 0299): the app listens on this computer's address for the return whose state
   * hashes to `stateHash`, and hands it to this window's server.
   */
  relayArm: (stateHash: string) => invoke<RelayAnswer>({ kind: "relayArm", stateHash }),
  /**
   * "Open on {{device}}" from another screen: the app whose id is `deviceId` listens as above and opens the sign-in's
   * page in this computer's browser; any other app does nothing.
   */
  relayOpen: (stateHash: string, url: string, deviceId: string) =>
    invoke<RelayAnswer>({ kind: "relayOpen", stateHash, url, deviceId }),
};

/** This computer's name, the app's id for this run, and `busy` when another program holds the relay's port. */
export interface RelayAnswer {
  device: string;
  deviceId: string;
  busy?: true;
}

/** The app catches sign-ins through the computer (`connectorRelay` in `window.__agentesDesktop`, ADR 0299). */
export const desktopRelays = () =>
  inDesktopApp() &&
  (window as { __agentesDesktop?: { connectorRelay?: unknown } }).__agentesDesktop?.connectorRelay === true;

/**
 * This {{device}}'s settings on `section`: the app's layer where it has one (ADR 0265), else the old Preferences on the
 * matching tab (`prefsTabFor`); an old app with no such tab opens Preferences on Folders, the closest it had.
 */
export function openThisDeviceSettings(section?: ThisDeviceSection, focus?: ThisDeviceFocus): Promise<unknown> {
  if (desktopHasSettingsLayer()) return thisMac.openSettings(section, focus);
  return thisMac.openPrefs(prefsTabFor(section, focus) ?? "folders");
}

/** The app's own windows follow the site's language (`locale` in `window.__agentesDesktop`); older apps refuse it. */
export const desktopFollowsLocale = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { locale?: unknown } }).__agentesDesktop?.locale === true;

/** The app frames the server's support chat once asked (`supportChat` in `window.__agentesDesktop`); older apps don't. */
export const desktopFramesSupportChat = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { supportChat?: unknown } }).__agentesDesktop?.supportChat === true;

/** The app lists every server's workspaces (`workspaces` in `window.__agentesDesktop`, ADR 0154); older apps don't. */
export const desktopListsWorkspaces = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { workspaces?: unknown } }).__agentesDesktop?.workspaces === true;

/** The app takes `otherServer` (`servers` in `window.__agentesDesktop`); older apps refuse it. */
export const desktopPicksServer = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { servers?: unknown } }).__agentesDesktop?.servers === true;

/** The app keeps the person's app icon (`appIcon` in `window.__agentesDesktop`, ADR 0179); older apps refuse it. */
export const desktopPicksAppIcon = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { appIcon?: unknown } }).__agentesDesktop?.appIcon === true;

/** The app takes `revealFiles` (`files` in `window.__agentesDesktop`); older apps refuse it. */
export const desktopRevealsFiles = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { files?: unknown } }).__agentesDesktop?.files === true;

/**
 * The app's "Show QR code" (Server on this {{device}}) opens the site with `?open=phone`: "Open on your phone"
 * opens once the account button is on screen.
 */
const phone = { asked: false, listeners: new Set<() => void>() };
export const asksForPhone = (search: string) => new URLSearchParams(search).get("open") === "phone";
export function askForPhone() {
  phone.asked = true;
  for (const listener of phone.listeners) listener();
}
/** True once per ask. */
export function takePhoneAsk() {
  const asked = phone.asked;
  phone.asked = false;
  return asked;
}
export function onPhoneAsk(listener: () => void) {
  phone.listeners.add(listener);
  return () => {
    phone.listeners.delete(listener);
  };
}

let activeTitleOwner = 0;
let fallbackTitle: string | null = null;
let restoreQueued = false;

/**
 * The window's title in the app (and the tab's in a browser) while a screen shows; back when it goes.
 * Restoring the previous title waits one microtask so switching from one conversation to the next writes
 * `document.title` once instead of flashing back to the default title (which triggers extra AppKit title-bar
 * relayouts and traffic-light repositions on macOS).
 */
export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    if (fallbackTitle === null) fallbackTitle = titleUnderRing();
    const owner = ++activeTitleOwner;
    if (document.title !== title) document.title = title;
    return () => {
      if (activeTitleOwner !== owner) return;
      activeTitleOwner = 0;
      const restore = () => {
        restoreQueued = false;
        if (activeTitleOwner !== 0 || fallbackTitle === null) return;
        const prev = fallbackTitle;
        fallbackTitle = null;
        if (document.title !== prev) document.title = prev;
      };
      if (!inDesktopApp()) {
        restore();
        return;
      }
      if (restoreQueued) return;
      restoreQueued = true;
      queueMicrotask(restore);
    };
  }, [title]);
}
