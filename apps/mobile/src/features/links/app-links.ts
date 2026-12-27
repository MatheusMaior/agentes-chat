import type { ApiClient, MessageCard } from "@agenteschat/client";
import { emailFolder } from "@agenteschat/client/lib/agent-email";
import { messagePath } from "@agenteschat/client/lib/message-links";
import { isSurfaceLinkResult } from "@agenteschat/client/lib/surface-links";
import { liveActivityTargetOf } from "../live-activity/props";
import { isSafeId } from "../shared/logic";
import { chatHref, IMPROVEMENTS_HREF, notificationHref } from "./logic";
import { workspaceOnScreen } from "./on-screen";

/**
 * The web's addresses as the app's screens (iOS universal links, Android App Links): a link to the website that
 * opens the app lands where the website would. Which paths open the app at all is listed twice, for each store's
 * build: the server's `APP_LINK_PATHS` (apps/server/src/app-links.ts, read by iOS) and the Android intent filters
 * (`APP_LINK_PATTERNS` in app.config.ts). Keep the three in step.
 *
 * A workspace's page goes through `/link` (app/(app)/link.tsx), which switches to that workspace first and finds
 * what a web address names but the app's screen needs (a thread's conversation, a DM's channel). A page the app has
 * no screen for opens in the browser.
 */

/** Where a web address opens: an app path, the web page in the browser, or null when it isn't the web's. */
export type AppLink = { href: string } | { web: string } | null;

/** Settings sections the app has, by the web's section id (apps/web/src/pages/settings-sections.ts). */
export const SETTINGS_SCREENS: Record<string, string> = {
  account: "/me/account",
  appearance: "/me/appearance",
  notifications: "/me/notifications",
  links: "/me/linked-accounts",
  apps: "/settings/apps",
  general: "/settings/general",
  members: "/me/members",
  invites: "/settings/invites",
  audit: "/settings/audit",
  access: "/settings/access",
  connectors: "/connectors",
  skills: "/settings/skills",
  // The old AI accounts address still opens the accounts (ADR 0296).
  keys: "/ai-accounts",
  storage: "/settings/storage",
  computers: "/settings/devices",
  devices: "/settings/devices",
  usage: "/ai-accounts",
  import: "/settings/import",
  media: "/settings/media",
  approvals: "/me/approvals",
  right_hand: "/settings/right-hand",
  roles: "/settings/roles",
  vault: "/settings/vault",
  about: "/me/about",
};

/**
 * A settings address with a sign-in's result or an action only the website runs: the website, never the app's
 * section without it (the server's `APP_LINK_WEB_QUERIES`, which iOS already leaves out).
 */
export const WEB_ONLY_QUERIES = ["mail", "connected", "outcome", "review", "install", "delete"];

/** Paths outside a workspace the app has its own screen for, under the same path (expo-router opens them). */
const OWN_PATHS = /^\/(invite\/[^/]+|reset-password|signup)\/?$/;

/** `/link?…`: what the link screen needs, encoded. */
const linkHref = (params: Record<string, string | null | undefined>) =>
  `/link?${Object.entries(params)
    .filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== "")
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&")}`;

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return "";
  }
};

/** The query's values (React Native's URLSearchParams lacks `get`). */
function queryOf(query: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of query.split("&")) {
    const [k, v = ""] = pair.split("=");
    if (k) out[decode(k)] = decode(v.replace(/\+/g, " "));
  }
  return out;
}

/** The folder an email conversation was opened from, when its link says one. */
const mailFolder = (q: Record<string, string>) => (emailFolder(q.folder) ? `&folder=${q.folder}` : "");

/** Inside a workspace (`/org/<id>/…`): the app's screen, or null when the app has none. */
function workspaceScreen(rest: string[], q: Record<string, string>): Record<string, string | null> | string | null {
  const [page = "", id, sub] = rest;
  const m = isSafeId(q.m) ? q.m : null;
  const open = isSafeId(q.open) ? q.open : null;
  // A widget open on Home or on its dashboard (`?widget=`, ADR 0135): its own screen.
  const widget = isSafeId(q.widget) ? q.widget : null;
  // The thread open in a conversation's panel (`?thread=`, with `tm` for the panel's message): its own screen here.
  if ((page === "c" || page === "dm") && isSafeId(q.thread))
    return { thread: q.thread, m: isSafeId(q.tm) ? q.tm : null };
  switch (page) {
    case "":
    case "home":
      return widget ? `/widget/${widget}` : "/";
    case "dashboards":
      if (widget) return `/widget/${widget}`;
      if (id === undefined) return "/dashboards";
      return isSafeId(id) ? `/board/${id}` : null;
    case "c":
      return isSafeId(id) ? { to: m ? `/chat/${id}?m=${m}` : `/chat/${id}` } : null;
    case "dm":
      if (!isSafeId(sub)) return null;
      return id === "agent" ? { agent: sub, m } : id === "person" ? { person: sub, m } : null;
    case "threads":
      if (id === undefined) return open ? { thread: open } : "/conversations/threads";
      return isSafeId(id) ? { thread: id, m } : null;
    case "agents":
      if (id === "new") return "/new-agent";
      if (!isSafeId(id)) return null;
      if (!sub && q.tab === "usage") return `/agent-usage/${id}`;
      // Its email, or one conversation of it (`mail`, ADR 0333).
      if (!sub && q.tab === "email")
        return isSafeId(q.mail) ? `/agent-email-thread/${id}?thread=${q.mail}${mailFolder(q)}` : `/agent-email/${id}`;
      return sub === "memory" ? `/memory?agent=${id}` : `/agent/${id}`;
    case "approvals":
      return open ? `/approval/${open}` : "/activity";
    case "notifications":
      if (open) return { notification: open };
      return q.filter === "proposals" ? IMPROVEMENTS_HREF : "/activity";
    case "issues": {
      const number = id ?? open;
      if (number === undefined || number === null) return "/issues";
      return /^\d{1,9}$/.test(number) ? `/issues/${number}` : null;
    }
    case "proposals":
      return IMPROVEMENTS_HREF;
    case "task-manager":
      return isSafeId(q.task) ? `/task-manager/${q.task}` : "/task-manager";
    case "routines":
      return open ? `/routines/${open}` : "/routines";
    case "team":
      return "/team";
    case "search":
      return "/search";
    case "drive":
      // A file's link (`filePath`): the file itself, at its version when named.
      if (isSafeId(q.artifact))
        return /^\d{1,9}$/.test(q.v ?? "") ? `/file/${q.artifact}?v=${q.v}` : `/file/${q.artifact}`;
      // A live file's own page on the web (ADR 0196 §9): the file here, which goes on to its kind's screen; with `m`,
      // its conversation at that message (ADR 0199).
      if (id !== undefined) return isSafeId(id) ? (m ? `/file/${id}?m=${m}` : `/file/${id}`) : null;
      return "/drive";
    case "wiki":
      if (id === undefined) return "/wiki";
      return id && id.length <= 200 ? `/wiki/${encodeURIComponent(id)}` : null;
    case "members":
      return "/me/members";
    case "settings":
      if (id === undefined) return "/settings";
      if (WEB_ONLY_QUERIES.some((key) => key in q)) return null;
      // IA e uso, on the tab the link names (Contas without one, as on the web), or a person's own month.
      if (id === "usage") {
        if (isSafeId(q.person)) return `/person-usage/${q.person}`;
        if (q.tab === "usage") return "/usage";
        if (q.tab === "agents" || q.tab === "people") return `/usage?view=${q.tab}`;
      }
      // A join request's Approve/Refuse in its email: that request, on top of the requests (Convites on the web now).
      if ((id === "members" || id === "invites") && isSafeId(q.request)) return `/join-requests?request=${q.request}`;
      // A surface's link sheet, open: the chat app's (`asked`: from a link request's email, which says when it ran out,
      // and its old address on Notificações too), or the one a surface's sign-in page sent the person back to.
      if ((id === "links" || id === "notifications") && (q.link !== undefined || q.surface !== undefined))
        return linkedAccountsHref(q);
      if ((id === "computers" || id === "devices") && sub !== undefined) {
        // A phone's guide (the web's and the desktop app's QR codes name it `computer`), for the computer it plugs into.
        if (sub === "android-setup" || sub === "iphone-setup") {
          const machine = isSafeId(q.machine) ? q.machine : isSafeId(q.computer) ? q.computer : null;
          return machine ? `/settings/devices/${sub}?machine=${machine}` : `/settings/devices/${sub}`;
        }
        return isSafeId(sub) ? `/settings/devices/${sub}` : null;
      }
      // An agent open on Agents and access: its own screen here.
      if (id === "access" && isSafeId(q.agent)) return `/settings/access/${q.agent}`;
      // The app store over Apps (ADR 0016, addendum of 2026-12-13): the phone's own store screen.
      if (id === "connectors" && q.apps === "store") return "/connectors/store";
      return SETTINGS_SCREENS[id] ?? null;
    default:
      return null;
  }
}

/** Linked accounts with a surface's sheet open, from a web address's query: `surface` (with `result`) or `link`. */
function linkedAccountsHref(q: Record<string, string>): string {
  if (q.surface !== undefined) {
    if (!q.surface) return "/me/linked-accounts";
    const result = isSurfaceLinkResult(q.result) ? `&result=${q.result}` : "";
    return `/me/linked-accounts?surface=${encodeURIComponent(q.surface)}${result}`;
  }
  return `/me/linked-accounts?link=${q.link === "asked" ? "asked" : 1}`;
}

/**
 * A URL the app was opened with → where it goes. Only the web's addresses (`https://<host>/…`) change: the app's own
 * scheme (`agenteschat://chat/…`) and paths stay as they are (null). A screen of `current` (the workspace on screen)
 * that needs nothing looked up opens straight away; anything else goes through `/link`, which switches workspace or
 * asks the server first.
 */
export function appLinkFromUrl(url: string, current: string | null = null): AppLink {
  const match = /^https?:\/\/[^/?#]+(\/[^?#]*)?(?:\?([^#]*))?/i.exec(url.trim());
  if (!match) return null;
  const path = match[1] || "/";
  const query = match[2] ?? "";
  if (OWN_PATHS.test(path)) return { href: query ? `${path}?${query}` : path };
  // Back from a surface's own sign-in page (ADR 0322 §6): its sheet in Linked accounts, in the workspace on screen.
  if (/^\/surface-link\/?$/.test(path)) return { href: linkedAccountsHref({ surface: "", ...queryOf(query) }) };
  const web = { web: query ? `${path}?${query}` : path };
  const parts = path.split("/").filter(Boolean).map(decode);
  if (parts[0] !== "org" || !isSafeId(parts[1])) return web;
  const screen = workspaceScreen(parts.slice(2), queryOf(query));
  if (screen === null) return web;
  // The app's own path for it, when it needs nothing looked up first (`/link` opens `to` as it came).
  const to = typeof screen === "string" ? screen : (screen.to ?? null);
  if (to !== null && current !== null && parts[1] === current) return { href: to };
  // `web`: the address itself, opened in the browser when the person isn't in that workspace.
  const at = { org: parts[1], web: web.web };
  return { href: linkHref(typeof screen === "string" ? { ...at, to: screen } : { ...at, ...screen }) };
}

/**
 * A link in a message to a page of this server (`server`): the app's screen for it, straight away in `current` (the
 * workspace on screen), else through `/link`; null for any other site, or a page the app has no screen for (it opens
 * as a web page).
 */
export function ownLinkHref(url: string, server: string, current: string | null = workspaceOnScreen()): string | null {
  const origin = (u: string) => /^https?:\/\/[^/?#]+/i.exec(u.trim())?.[0].toLowerCase() ?? null;
  const here = origin(server);
  if (!here || origin(url) !== here) return null;
  const link = appLinkFromUrl(url, current);
  return link && "href" in link ? link.href : null;
}

/**
 * Where a message link's pill opens: the conversation at the message, or, for another workspace's message, through
 * `/link` (which switches to that workspace first: the card's ids mean nothing in the current one).
 */
export function messageRefHref(linkOrgId: string, card: MessageCard, orgId: string, server: string): string {
  if (linkOrgId === orgId) return chatHref(card.channelId, card.threadId, card.id);
  const link = appLinkFromUrl(`${server.replace(/\/+$/, "")}${messagePath(linkOrgId, card)}`);
  return link && "href" in link ? link.href : chatHref(card.channelId, card.threadId, card.id);
}

/**
 * The workspace a `/link` opens in: the link's when the person is in it, else the current one for a link naming none.
 * A workspace they aren't in (removed, another account) gives its web address back, or `/` without one: its ids
 * mean nothing in the current workspace.
 */
export function linkWorkspace(
  p: { org?: unknown; web?: unknown },
  orgIds: string[],
  current: string,
): { org: string } | { web: string } {
  if (!isSafeId(p.org)) return { org: current };
  if (orgIds.includes(p.org)) return { org: p.org };
  return { web: typeof p.web === "string" && p.web.startsWith("/") && !p.web.startsWith("//") ? p.web : "/" };
}

/** What `/link` was opened with (`appLinkFromUrl`), unchecked. */
export interface LinkParams {
  to?: unknown;
  thread?: unknown;
  agent?: unknown;
  person?: unknown;
  notification?: unknown;
  m?: unknown;
}

/**
 * The app path a `/link` opens, in the workspace already switched to: a path as it came, or the conversation a
 * thread, a DM or a notification is in (asked of the server). `/` when it names nothing the app can open.
 */
export async function resolveLink(
  api: { threads: Pick<ApiClient["threads"], "get">; dms: Pick<ApiClient["dms"], "open"> } & {
    notifications: Pick<ApiClient["notifications"], "read">;
  },
  orgId: string,
  p: LinkParams,
): Promise<string> {
  if (typeof p.to === "string" && p.to.startsWith("/") && !p.to.startsWith("//")) return p.to;
  const m = isSafeId(p.m) ? p.m : null;
  if (isSafeId(p.thread)) {
    const thread = await api.threads.get(orgId, p.thread);
    return chatHref(thread.channelId, thread.id, m);
  }
  const dm = isSafeId(p.agent) ? { agentId: p.agent } : isSafeId(p.person) ? { userId: p.person } : null;
  if (dm) return chatHref((await api.dms.open(orgId, dm)).channelId, null, m);
  // Opening a notification reads it, as the web's inbox does with `?open=`.
  if (isSafeId(p.notification))
    return notificationHref(await api.notifications.read(orgId, p.notification, true)) ?? "/activity";
  return "/";
}

/**
 * A tap on the agents' island (ADR 0210): the conversation it points at, straight away in `current` (the workspace on
 * screen), else through `/link`, which switches workspace first. Null for any other link.
 */
export function liveActivityLinkHref(url: string, current: string | null = null): string | null {
  const target = liveActivityTargetOf(url);
  if (!target || !isSafeId(target.orgId) || !isSafeId(target.channelId)) return null;
  const to = chatHref(target.channelId, target.threadId, target.messageId);
  return target.orgId === current ? to : linkHref({ org: target.orgId, to });
}
