/**
 * Development only (`bun run dev`, then `/cover.html` in a browser): the app's answers to the main window's cover,
 * so each of its states can be designed and captured without the app. Not product code: `cover/main.ts` loads it
 * only in development and outside the app.
 *
 * `?server=` picks what the window opens: `private` (the default: a workspace on a Tailscale address, out of reach),
 * `other` (a server on the internet, out of reach: "Can't reach…") or `here` (the server on this computer,
 * `?phase=starting|updating|stopped|failing|foreign`, `&keepable=1` with `foreign`: another app's data, `&old=1` with `failing`: a processor too old for it). For `private`: `?tailscale=off|missing|on` (the system's Tailscale, the
 * only one, ADR 0265 §4; off by default; `&app=0` a Mac with only its command-line tool), `?org=` (the workspace's
 * name, Acme by default; empty: several workspaces),
 * `?platform=mac|windows|linux` (the cover reads it from the browser's user agent). Dark: the browser's own dark
 * mode (the cover follows the system).
 */

const params = new URLSearchParams(location.search);
const kind = params.get("server") ?? "private";
const PRIVATE = "https://agentes.tail1234.ts.net";
const HERE = "http://127.0.0.1:4310";
/** `.invalid` never resolves: out of reach without a network to turn off. */
const server = kind === "other" ? "https://chat.example.invalid" : kind === "here" ? HERE : PRIVATE;

const platform = params.get("platform");
if (platform === "windows" || platform === "linux" || platform === "mac") {
  const agent =
    platform === "windows"
      ? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      : platform === "linux"
        ? "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36"
        : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
  Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => agent });
}

const system = (() => {
  const state = params.get("tailscale") ?? "off";
  if (state === "missing") return { state: "missing" };
  if (state === "on") return { state: "on", device: "ana-mac.tail1234.ts.net" };
  return { state: "off", app: params.get("app") !== "0" };
})();

const org = params.get("org") ?? "Acme";
const orgs = org ? [{ id: "org_acme", name: org, logo: null, unread: 0, waiting: 0 }] : [];

const phase = params.get("phase") ?? "running";
const local = {
  run: kind === "here",
  installed: kind === "here" ? "app" : null,
  phase: kind === "here" ? phase : "off",
  oldProcessor: params.get("old") === "1",
  keepable: params.get("keepable") === "1",
  url: HERE,
  localUrl: kind === "here" ? HERE : null,
  publicUrl: null,
  held: false,
  heldUntil: null,
  dir: "/Users/voce/.agentes",
};

/** Each command the cover asks, answered as the app would in that state. */
async function answer(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
  switch (command) {
    case "cover_server":
      return server;
    case "local_server_status":
      return local;
    case "servers_get":
      return { current: server, servers: [server, "https://app.agentes.chat"] };
    case "workspaces_get":
      return [{ server: PRIVATE, signedIn: true, orgs }];
    case "tailscale_status":
      return system;
    case "tailscale_open":
      console.info("[fake cover] opens Tailscale:", args.page);
      return null;
    case "layer_show":
      console.info("[fake cover] opens the app layer:", args.route);
      return null;
    case "local_server_keep_folder":
      local.phase = "starting";
      return null;
    case "local_server_new_folder":
      return "/Users/voce/Library/Application Support/chat.agentes.desktop/server";
    case "problem_report_on":
      return true;
    case "problem_report_parts":
      return {
        appVersion: "0.9.8",
        os: "macos",
        arch: "aarch64",
        phase,
        installedVersion: "0.8.5",
        serverVersion: null,
        reach: false,
        usage: true,
        steps: ["database: done", "start: failed"],
        serverLogTail: "starting agentes.chat 0.1.1\nthe database didn't answer in 30 s",
      };
    case "problem_report_facts":
      return { osVersion: "15.5", cpus: 8, memoryBytes: 16 * 2 ** 30, webviewBytes: 240_000_000, openingMs: 2300 };
    case "local_server_diagnostics":
    case "cover_details":
      return "agentes.chat (fake cover)";
    default:
      return null;
  }
}

(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => answer(command, args),
  transformCallback: () => 0,
  metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main-cover" } },
};
