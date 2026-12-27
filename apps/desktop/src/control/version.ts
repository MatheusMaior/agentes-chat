import { reconnectStep } from "@agenteschat/client/lib/backoff";
import { CLOUD_SERVER } from "@agenteschat/client/lib/server";
import { compareVersions, isNewer, parseVersion } from "@agenteschat/client/lib/versions";

export { compareVersions, isNewer };

/**
 * The "new version" check (ADR 0036 §9): `GET https://app.agentes.chat/api/desktop/latest?target=…&arch=…`
 * at start and every 6 hours, sooner after one that failed. A newer version shows the notes and "Update and reopen"
 * (the Tauri updater, `update_install`); the download link and the manual steps are the fallback.
 */

/** Where the app's own updates come from, whichever server it opens. */
export const SITE_URL = CLOUD_SERVER;
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const CHECK_AGAIN_MS = 15_000;

/** The wait before the next check, after `failures` in a row (a network not up yet at login): 15 s, 30 s, 1 min… */
export const nextCheckIn = (failures: number) =>
  failures ? reconnectStep(failures - 1, CHECK_AGAIN_MS, CHECK_EVERY_MS) : CHECK_EVERY_MS;

/** The release's target for Rust's OS name (`std::env::consts::OS`), as the updater names it too. */
export function targetParam(os: string): string {
  if (os === "macos" || os === "darwin") return "darwin";
  return os;
}

export interface LatestRelease {
  version: string;
  url: string;
  sha256?: string;
  notes?: string;
  publishedAt?: string;
  minVersion?: string;
}

/** Our arch names in the URL: Node's (`arm64`, `x64`), from Rust's (`aarch64`, `x86_64`). */
export function archParam(rustArch: string): string {
  if (rustArch === "aarch64" || rustArch === "arm64") return "arm64";
  if (rustArch === "x86_64" || rustArch === "x64") return "x64";
  return rustArch;
}

export function latestUrl(os: string, rustArch: string, site: string = SITE_URL): string {
  const query = new URLSearchParams({ target: targetParam(os), arch: archParam(rustArch) });
  return `${site}/api/desktop/latest?${query}`;
}

/** The endpoint's JSON, checked; null when it isn't a release we can use. */
export function parseLatest(json: unknown): LatestRelease | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  if (typeof o.version !== "string" || !parseVersion(o.version)) return null;
  // The download opens in the browser: only our site, over https.
  if (typeof o.url !== "string" || !(o.url === SITE_URL || o.url.startsWith(`${SITE_URL}/`))) return null;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  return {
    version: o.version,
    url: o.url,
    sha256: str(o.sha256),
    notes: str(o.notes),
    publishedAt: str(o.publishedAt),
    minVersion: str(o.minVersion),
  };
}

export interface UpdateState {
  latest: LatestRelease | null;
  /** A newer version exists. */
  available: boolean;
  /** Below `minVersion`: the app must be updated to keep working. */
  required: boolean;
}

export function updateStateOf(current: string, latest: LatestRelease | null): UpdateState {
  if (!latest) return { latest: null, available: false, required: false };
  const available = isNewer(latest.version, current);
  const required = !!latest.minVersion && compareVersions(current, latest.minVersion) < 0;
  return { latest, available, required };
}

/** The notes as list items: one per non-empty line, without a leading "-" or "*". */
export function noteLines(notes: string | undefined): string[] {
  return (notes ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*•]\s*/, "").trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
}

/**
 * App settings › Updates › "Install updates by itself, when nobody is using the computer": unset, on in every desktop
 * app. Headless runners and servers (CLI, VPS) have no such setting: they update when their owner does.
 */
export const AUTO_UPDATE_PREF = "autoUpdate";

export const autoUpdateOn = (pref: boolean | null) => pref ?? true;

/** The night's window, local time: from 03:00 until 05:00. */
const NIGHT_FROM = 3;
const NIGHT_UNTIL = 5;
/** Nobody touched the computer for this long: nobody is using it. */
const IDLE_SECS = 15 * 60;

/** What the app's own side knows of the moment (`update_moment` in comeback.rs). */
export interface UpdateMoment {
  /** Seconds since anyone touched the computer; null where the system doesn't say (Linux). */
  idleSecs: number | null;
  /** Closing would cut something in the page (a call, a text not sent); null: the page doesn't answer. */
  cuts: boolean | null;
  /** Started at login minutes ago, and nobody opened the window yet. */
  unopened: boolean;
  /** Something that closing would cut goes on on this computer: an agent's work, a terminal, an install. */
  busy: boolean;
  /** agentes.chat's own server runs here: people elsewhere use it, whoever is at this computer. */
  serverHere: boolean;
}

/** Whether an update may close and reopen the app now without anybody missing it. */
export function quietMoment(m: UpdateMoment, now: Date): boolean {
  if (m.busy || m.cuts) return false;
  const hour = now.getHours();
  if (hour >= NIGHT_FROM && hour < NIGHT_UNTIL) return true;
  if (m.serverHere) return false;
  if (m.unopened) return true;
  return m.cuts === false && m.idleSecs !== null && m.idleSecs >= IDLE_SECS;
}

/** The app's last try at a version, kept across its restarts: one that can't be installed never loops at login. */
export interface UpdateTry {
  version: string;
  /** Not again before then (ms). */
  next: number;
  /** It got to the install. Said right before it: the version that reads this and is still the old one was refused. */
  installed?: boolean;
}
/** Whether this computer refused to install `version` by itself, so the app says how to do it by hand. */
export const installRefused = (last: UpdateTry | null, version: string | undefined) =>
  last?.installed === true && last.version === version;
export const UPDATE_TRY_PREF = "updateTry";
export const TRY_EVERY_MS = 6 * 60 * 60 * 1000;
/** Downloaded and dropped, since someone came back meanwhile. */
export const DROPPED_WAIT_MS = 60 * 60 * 1000;

export const tryDue = (last: UpdateTry | null, version: string, now: number) =>
  // Further ahead than any wait: the clock was set back since.
  last?.version !== version || now >= last.next || last.next - now > TRY_EVERY_MS;
