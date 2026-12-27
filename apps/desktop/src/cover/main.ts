/**
 * The main window's cover (cover.rs): the boot sky with the agent, over the server's page while it
 * loads, so the window is never blank. Rust shows it and hides it (the page says when it painted); this page
 * only tells, while it shows, whether the server open now can be reached ("No internet connection…" or
 * "Can't reach {{host}}…"), and when it is back it asks to load the page again. Over the server here it says
 * that one's state instead (starting, updating, stopped, not starting), with the buttons that fix it: a start or an
 * update shows its time from 10 s, and Copy details once it takes longer than expected. The window opens the server
 * here at its loopback address, never through the tailnet (ADR 0265 §5), so Tailscale is never its reason. A server
 * out of reach offers another one; a workspace on a private network (a Tailscale address) while Tailscale is off here
 * says so with the button that turns it on (the system's Tailscale, ADR 0265 §4: its Mac app opens, or its download
 * page), never a command. Every state is the same stack (cover.html): the picture, a title (the wordmark while it
 * loads, what happened otherwise), one line, at most two buttons and a link.
 */

import { clockHour } from "@agenteschat/client/lib/format";
import { checkServer, isTailnet, serverHost } from "@agenteschat/client/lib/server";
import { drawAgent, idlePose } from "@agenteschat/ui/agent/engine";
import { bootSky, startSky } from "@agenteschat/ui/sky/engine";
import { invoke } from "@tauri-apps/api/core";
import "@fontsource-variable/source-sans-3/index.css";
import "./cover.css";
import {
  coverHere,
  isHereServer,
  type LocalServerStatus,
  STEP_SLOW_MS,
  stepClock,
  type Tailnet,
  UPDATE_SLOW_MS,
} from "../control/local-server";
import { platformOf } from "../control/platform";
import { type ServerWorkspaces, serverName, type VersionProblem, versionProblem } from "../control/server";
import { SITE_URL } from "../control/version";
import { loadDesktopStrings, systemLocale } from "../i18n/strings";
import type { CoverParts, ReportFacts } from "../report/report";
import { TAILSCALE_MARK } from "../ui/tailscale-mark";
import { elapsedClock, fillIn } from "../ui/time";
import { type NetworkFix, networkFix, networkWords, privateTitle } from "./network";
import "./private.css";
import { answeredAs, type CoverState, stuckAction } from "./stuck";
import { mountTitleBar } from "./title-bar";

// In a plain browser while designing (`bun run dev`, cover.html): answers in place of the app (src/dev/fake-cover.ts).
if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) await import("../dev/fake-cover");

/** How long the cover waits before it asks whether the site can be reached, and how often after. */
const CHECK_MS = 3000;

const strings = await loadDesktopStrings(systemLocale());
const words = strings.cover;
const platform = platformOf(navigator.userAgent);
const device = strings.device[platform];
const root = document.querySelector<HTMLElement>(".cover");
const heading = document.querySelector<HTMLElement>(".cover__title");
const line = document.querySelector<HTMLElement>(".cover__line");
const time = document.querySelector<HTMLElement>(".cover__time");
const sky = document.querySelector<HTMLCanvasElement>(".cover__sky");
const agent = document.querySelector<HTMLCanvasElement>(".cover__agent");
const acts = document.querySelector<HTMLElement>(".cover__acts");
const moreAct = document.querySelector<HTMLElement>(".cover__more");
const tile = document.querySelector<HTMLElement>(".cover__tile");
/** The wordmark, as cover.html first paints it: the title while nothing needs the person. */
const wordmark = heading?.querySelector(".cover__word")?.cloneNode(true) ?? null;
document.documentElement.lang = systemLocale();
// Windows: the window has no title bar of the system's, and the cover draws it (ADR 0306).
if (platform === "windows" && root) mountTitleBar(root, { ...strings.windowButtons, close: strings.common.close });

let shownAt = performance.now();
// An old health check must never reopen the cover after it faded or the next page started loading.
let opening = new AbortController();
/** The site couldn't be reached: the sky calms down and the agent closes its eyes. */
let unreachable = false;
/** The server here wasn't up: once it answers, the page loads again. */
let hereWaiting = false;
/** Since when the cover sees the server here starting or updating. */
let waitSince: { state: "starting" | "migrating"; at: number } | null = null;
/** How many of the stuck page's steps were taken in this showing (`stuck.ts`). */
let stuckSteps = 0;
/** The server open now is the one here (the last check): Copy details copies its diagnostics, else the window's. */
let overHere = false;
/**
 * What the server open now says it is, asked once a showing while its page hasn't painted (`askItself`): null not
 * asked yet (or asked again after a move), "app" itself (or nothing this check can tell), "other" something else
 * answers there (said with a way out).
 */
let itself: "asking" | "app" | "other" | null = null;
/** The server open now speaks an app API this app doesn't: the cover says so and stays until the person chooses. */
let tooOld: VersionProblem | null = null;
/** A short word in the time's place ("Copied"), until then: the explanation above it stays as it is. */
let aside: { text: string; until: number } | null = null;
/** What turns the network on, as last read, and when: each read runs Tailscale's own command. */
let network: { at: number; fix: NetworkFix | null } | null = null;
const NETWORK_READ_MS = 10_000;

function sayAside(text: string, ms = 2500) {
  aside = { text, until: performance.now() + ms };
  tick();
}

/** The stack, the link last, and its parts the sky's agents pass behind, with the window's buttons on Windows. */
const stack = document.querySelector<HTMLElement>(".cover__in");
const parts = [
  document.querySelector(".cover__pic"),
  heading,
  line,
  time,
  acts,
  moreAct,
  document.querySelector(".cover__winbtns"),
];

function startAgent(agent: HTMLCanvasElement) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = 72;
  agent.width = agent.height = Math.round(size * dpr);
  const ctx = agent.getContext("2d");
  if (!ctx) return;
  const seed = Math.random() * 9;
  // With reduced motion the agent is drawn still (the sky does the same, packages/ui sky engine).
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Cap at ~24 fps (matching packages/ui/src/agent/live.ts) so the cover never competes at 120 Hz during cold boot.
  let lastDraw = -Infinity;
  const frame = (now: number) => {
    if (still || now - lastDraw >= 42) {
      lastDraw = now;
      const s = agent.width;
      const inner = s * 0.84;
      ctx.clearRect(0, 0, s, s);
      // Calm faces only: a cross or a spiral would read as something broken while it waits.
      const pose = idlePose(now / 1000, seed, { every: 10, expressions: ["happy", "wink"] });
      drawAgent(ctx, (s - inner) / 2, s - inner + s * 0.04, inner, {
        color: "sky",
        eyes: "round",
        cells: 12,
        pose: unreachable ? { ...pose, blink: false, expression: "closed" } : pose,
      });
    }
    if (!still) raf = requestAnimationFrame(frame);
  };
  let raf = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(raf);
}

// Rust keeps this page alive between openings. Leave the last frame in place for the fade.
let stop: (() => void) | undefined;
function syncActivity() {
  if (document.hidden || opening.signal.aborted) {
    stop?.();
    stop = undefined;
    return;
  }
  if (stop) return;
  // The wait is the person's: a window made hidden at login, opened hours later, isn't hours late.
  shownAt = performance.now();
  // The site's loading sky (bootSky), deep down to the stack's last line and light only under it: its white words read
  // at 4.5:1 or more however far the sky has filled, the pointer's light over them included.
  const stopSky =
    sky &&
    startSky(sky, () => ({
      ...bootSky(performance.now() - shownAt, unreachable),
      under: () => stack,
      behind: () => parts,
    }));
  const stopAgent = agent && startAgent(agent);
  const checks = setInterval(() => void check(), CHECK_MS);
  const clock = setInterval(tick, 1000);
  stop = () => {
    stopSky?.();
    stopAgent?.();
    clearInterval(checks);
    clearInterval(clock);
  };
}

function say(text: string) {
  if (line) line.textContent = text;
}

/** What the cover shows now, on its root: for what reads the page from outside (the catalog's pictures). */
function showing(state: CoverState | NonNullable<ReturnType<typeof coverHere>>) {
  root?.setAttribute("data-showing", state);
}

/** The stack's title: what happened, when the person has something to do; the wordmark otherwise. */
function title(text: string | null) {
  if (!heading) return;
  if (text === null) {
    if (wordmark && !heading.querySelector(".cover__word")) heading.replaceChildren(wordmark.cloneNode(true));
  } else if (heading.querySelector(".cover__word") || heading.textContent !== text) {
    heading.textContent = text;
  }
}

/** A cover action: its label and what it does. */
type Act = [string, () => void];

function button(label: string, run: () => void, variant?: "primary") {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  if (variant) node.dataset.variant = variant;
  node.addEventListener("click", run);
  return node;
}

/**
 * The cover's buttons: at most two, bordered, with `main` (the one that moves forward) white and last; `link`, a third
 * way, as a link under them.
 */
function buttons(list: Act[], main?: Act, link?: Act) {
  if (!acts || !moreAct) return;
  const now = [...list, ...(main ? [main] : []), ...(link ? [link] : [])].map(([label]) => label).join("|");
  if (acts.dataset.now === now) return;
  acts.dataset.now = now;
  acts.replaceChildren(
    ...list.map(([label, run]) => button(label, run)),
    ...(main ? [button(main[0], main[1], "primary")] : []),
  );
  moreAct.replaceChildren(...(link ? [button(link[0], link[1])] : []));
}

/**
 * The wait's time from 10 s, and once it takes longer than expected (30 s starting, 2 minutes updating), that line
 * with Copy details. Another server is a way out the whole time.
 */
function tick() {
  const word = aside && performance.now() < aside.until ? aside.text : null;
  if (!waitSince) {
    if (time) time.textContent = word ?? "";
    return;
  }
  if (word) {
    if (time) time.textContent = word;
    return;
  }
  const ms = performance.now() - waitSince.at;
  const clock = stepClock(ms, waitSince.state === "migrating" ? UPDATE_SLOW_MS : STEP_SLOW_MS);
  if (time)
    time.textContent = clock.slow ? `${strings.here.slow} · ${elapsedClock(ms)}` : clock.time ? elapsedClock(ms) : "";
  if (clock.slow) buttons([[words.copy, copyDiagnostics], another], undefined, overHere ? report : undefined);
  else buttons([], undefined, another);
}

/** Shown again (cover.rs `show`): the sky fills again, nothing is said yet. */
function shown() {
  opening.abort();
  opening = new AbortController();
  shownAt = performance.now();
  unreachable = false;
  hereWaiting = false;
  waitSince = null;
  stuckSteps = 0;
  itself = null;
  tooOld = null;
  showing("loading");
  title(null);
  say("");
  tick();
  buttons([]);
  hidePrivate();
  root?.removeAttribute("data-fading");
  syncActivity();
  void checkVersion();
  void check();
}

/** On its way out (cover.rs `hide`): it fades, the site shows through. */
function fade() {
  opening.abort();
  root?.setAttribute("data-fading", "");
  syncActivity();
}

const w = window as { __coverShown?: () => void; __coverFade?: () => void };
w.__coverShown = shown;
w.__coverFade = fade;

/** The server the main window opens (servers.json, through Rust); agentes.chat before one is chosen. */
const currentServer = () =>
  invoke<string | null>("cover_server").then(
    (s) => s ?? SITE_URL,
    () => SITE_URL,
  );

/** Whether the server answers at all (any answer: the cover can't read it, only that it came). */
async function reachable(server: string, signal: AbortSignal): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    await fetch(`${server}/api/health`, { mode: "no-cors", cache: "no-store", signal });
    return true;
  } catch {
    return false;
  }
}

/** Why the page isn't there: no internet, or this server. */
const unreachableText = (server: string) =>
  navigator.onLine ? fillIn(words.unreachable, { host: serverHost(server) }) : words.offline;

const localStatus = () => invoke<LocalServerStatus>("local_server_status").catch(() => null);

/**
 * Copy details: the server here's diagnostics over it, the window's own story (its log) over any other server.
 * "Copied" or that it couldn't shows in the time's place, never over what the cover explains.
 */
const copyDiagnostics = () =>
  void invoke<string>(overHere ? "local_server_diagnostics" : "cover_details")
    .then((text) => navigator.clipboard.writeText(text))
    .then(
      () => sayAside(words.copied),
      () => sayAside(words.copyFailed),
    );

/**
 * Send a report (the server here only): what Copy details copies, as the problem report, shown in full over the cover
 * before it goes. Rust posts it, as the server may be what's failing.
 */
function sendReport() {
  if (!root || root.querySelector(".cover__report")) return;
  const host = document.createElement("div");
  host.className = "cover__report";
  root.append(host);
  let unmount = () => host.remove();
  const close = () => {
    unmount();
    host.remove();
  };
  void Promise.all([
    import("../report/panel"),
    import("../report/report"),
    invoke<CoverParts>("problem_report_parts").catch(() => null),
    // An app whose Rust is older than its page answers nothing: the report goes without this computer.
    invoke<ReportFacts>("problem_report_facts").catch(() => null),
    localStatus(),
    currentServer(),
  ]).then(([{ mountReportPanel }, { coverReport, knownServers }, parts, about, status, server]) => {
    if (!host.isConnected) return;
    const known = knownServers([server, status?.url, status?.publicUrl]);
    unmount = mountReportPanel(host, {
      words: strings.report,
      report: parts ? coverReport(parts, about, known, systemLocale()) : null,
      onClose: close,
    });
  });
}
const report: Act = [strings.report.button, sendReport];

/** Another server of the app's list than the one open (and the server here), to open instead. */
async function otherServer(status: LocalServerStatus | null): Promise<string | null> {
  const list = await invoke<{ current: string | null; servers: string[] }>("servers_get").catch(() => null);
  if (!list) return null;
  return list.servers.find((s) => s !== list.current && !(status && isHereServer(status, s))) ?? null;
}
/** The Cloud by a name of its own: "agentes.chat" alone is also what stopped on this computer. */
const cloudName = strings.prefs.thisMac.placeCloud;
const openServer = (server: string) => void invoke("server_choose", { server }).catch(() => {});

/** The server here's state on the cover, with what fixes it. */
function showHere(state: NonNullable<ReturnType<typeof coverHere>>, status: LocalServerStatus, other: string | null) {
  const start = () => void invoke("local_server_start").catch(() => {});
  const fill = (text: string) => fillIn(text, { device });
  hidePrivate();
  showing(state);
  if (state === "starting" || state === "migrating") {
    if (waitSince?.state !== state) waitSince = { state, at: performance.now() };
    title(null);
    say(fill(state === "starting" ? words.starting : words.migrating));
    tick();
    return;
  }
  waitSince = null;
  tick();
  if (state === "stopped") {
    // Stopped to stay stopped (Stop): until when, Start now, and another server of the list meanwhile.
    const until = status.held && status.heldUntil ? clockTime(status.heldUntil) : null;
    title(fill(words.stopped));
    say(
      until
        ? fillIn(words.heldUntil, { device, time: until })
        : status.held
          ? fill(words.held)
          : fill(strings.server.stoppedBody),
    );
    const others: Act[] = other
      ? [
          [
            fillIn(words.openOther, { server: other === SITE_URL ? cloudName : serverName(other) }),
            () => openServer(other),
          ],
        ]
      : [];
    buttons(others, [status.held ? words.startNow : words.start, start]);
  } else if (state === "foreign") {
    // Its folder isn't this app's to open. A folder of the app's own (the first run sets it up), that one never
    // touched; or another app's data used here, where this build may read it; else Quit, to keep using the other app.
    title(fill(words.failing));
    say(fillIn(status.keepable ? strings.here.otherApp : strings.here.foreign, { folder: status.dir }));
    const other: Act = status.keepable ? [strings.here.keepData, keepData] : [strings.tray.quit, quit];
    buttons([other], [strings.here.newDatabase, newDatabase], report);
  } else if (status.oldProcessor) {
    // Starting it again can't help.
    title(fill(strings.oldProcessor.title));
    say(fill(strings.oldProcessor.server));
    buttons([], another);
  } else {
    title(fill(words.failing));
    say(strings.settings.server.failingLine);
    // Its page in Settings has its logs, Restart and its backups. Its details go with the report, which copies them too.
    buttons([[fill(strings.tray.settings), serverSettings]], [words.start, start], report);
  }
}

const serverSettings = () =>
  void invoke("layer_show", { route: { screen: "settings", section: "server" } }).catch(() => {});
const quit = () => void invoke("quit_app").catch(() => {});
/** The server here starts on the data another app left in its folder. */
const keepData = () => void invoke("local_server_keep_folder").catch(() => {});
/** The server here in a folder of the app's own, then the first run to set it up there. */
const newDatabase = () =>
  void invoke("local_server_new_folder")
    .then(() => invoke("layer_show", { route: { screen: "firstRun", mode: "owner" } }))
    .catch(() => {});

/** The first run, to pick another server or workspace (the main window's app layer, ADR 0265). */
const otherWorkspace = () =>
  void invoke("layer_show", { route: { screen: "firstRun", mode: "servers" } }).catch(() => {});

/** What turns the network on here, read at most every few seconds unless `fresh` (a button was just pressed). */
async function readNetwork(fresh = false): Promise<NetworkFix | null> {
  if (!fresh && network && performance.now() - network.at < NETWORK_READ_MS) return network.fix;
  const system = await invoke<Tailnet>("tailscale_status").catch(() => null);
  const fix = networkFix(platform, system);
  network = { at: performance.now(), fix };
  return fix;
}

/** Tailscale's mark on its tile, the stack's picture over a private network, drawn once. */
function drawMark(tile: Element) {
  if (tile.firstChild) return;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("focusable", "false");
  for (const [d, opacity] of [
    [TAILSCALE_MARK.solid, "1"],
    [TAILSCALE_MARK.faded, "0.4"],
  ] as const) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill-opacity", opacity);
    svg.append(path);
  }
  tile.append(svg);
}

/** Says `text` in the time's place for a moment (Tailscale's page didn't open), never over the line. */
const note = (text: string) => sayAside(text, 5000);

/** Over a workspace on a private network: its name, what is off here, and what turns it on, in the same stack. */
async function showPrivate(server: string, fix: NetworkFix, signal: AbortSignal) {
  if (!root) return;
  const list = await invoke<ServerWorkspaces[]>("workspaces_get").catch(() => null);
  if (signal.aborted) return;
  const named = privateTitle(list?.find((w) => w.server === server)?.orgs);
  const { line: lineKey, button: turnOnKey } = networkWords(fix);
  if (tile) drawMark(tile);
  showing("private");
  title(named.key === "privateTitle" ? fillIn(words.privateTitle, { org: named.org ?? "" }) : words.privateTitleAny);
  say(fillIn(words[lineKey], { device }));
  buttons([another], turnOnKey ? [words[turnOnKey], () => turnOn(fix)] : undefined);
  root.setAttribute("data-private", "");
}

function hidePrivate() {
  root?.removeAttribute("data-private");
}

/**
 * Its main button: the system's Tailscale opens (its Mac app) or its official download page does. Once the network
 * is on here and the server answers, the page loads.
 */
function turnOn(fix: NetworkFix) {
  const openPage = (page: "app" | "download") =>
    void invoke("tailscale_open", { page }).catch(() => note(strings.common.error));
  if (fix.act === "openApp") openPage("app");
  else if (fix.act === "download") openPage("download");
}

const showAnyway: Act = [words.showAnyway, () => void invoke("cover_hide").catch(() => {})];
const another: Act = [words.otherServer, otherWorkspace];

/**
 * Each time a server of the list opens, whether this app still speaks its app API (`GET /api/instance`, as when it was
 * added): if not, what needs the update and who does it, over its page, as the popover says it, which Rust keeps covered (`cover_hold`)
 * until Show it anyway or another server.
 */
async function checkVersion() {
  // A version mismatch may hold this cover even after the site painted, but never a later opening.
  const checked = opening;
  const server = await currentServer();
  if (opening !== checked) return;
  const problem = versionProblem(await checkServer(server).catch(() => null));
  if (!problem || server !== (await currentServer()) || opening !== checked) return;
  tooOld = problem;
  showing("tooOld");
  void invoke("cover_hold").catch(() => {});
  const { tray } = strings;
  const app = problem === "app-too-old";
  title(fillIn(app ? tray.appTooOldTitle : tray.serverTooOldTitle, { host: serverName(server) }));
  say(app ? tray.appTooOldLine : tray.serverTooOldLine);
  const updates: Act = [
    strings.connect.checkUpdates,
    () =>
      void invoke("layer_show", { route: { screen: "settings", section: "overview", focus: "updates" } }).catch(
        () => {},
      ),
  ];
  if (app) buttons([another], updates, showAnyway);
  else buttons([], another, showAnyway);
}

async function check() {
  if (tooOld) return;
  const { signal } = opening;
  if (document.visibilityState !== "visible" || signal.aborted) return;
  const waited = performance.now() - shownAt;
  const server = await currentServer();
  if (signal.aborted) return;
  const here = await localStatus();
  if (signal.aborted) return;
  overHere = !!here && isHereServer(here, server);
  if (here && overHere) {
    const state = coverHere(here, server);
    if (state) {
      hereWaiting = true;
      unreachable = state === "stopped" || state === "failing" || state === "foreign";
      const other = state === "stopped" ? await otherServer(here) : null;
      if (signal.aborted) return;
      showHere(state, here, other);
      return;
    }
    if (hereWaiting) {
      // Up now: the page loads again; the cover stays until it painted.
      shown();
      void invoke("cover_retry").catch(() => {});
      return;
    }
  }
  if (waited < CHECK_MS) return;
  const online = await reachable(server, signal);
  if (signal.aborted) return;
  if (!online) {
    unreachable = true;
    // A workspace on a private network while the network is off here: what turns it on (ADR 0265).
    const fix = navigator.onLine && isTailnet(server) ? await readNetwork() : null;
    if (signal.aborted) return;
    if (fix) {
      await showPrivate(server, fix, signal);
      return;
    }
    hidePrivate();
    showing(navigator.onLine ? "unreachable" : "offline");
    title(unreachableText(server));
    say(words.trying);
    buttons([another]);
    return;
  }
  hidePrivate();
  if (unreachable) {
    // Back: the site loads again; the cover stays until it painted.
    shown();
    void invoke("cover_retry").catch(() => {});
    return;
  }
  if (itself === null) {
    itself = "asking";
    const answer = await askItself(server, signal);
    if (signal.aborted) return;
    itself = answer;
  }
  if (itself === "app") stuck(waited);
}

/**
 * Whether the server open now answers as itself (`GET /api/instance`). One on someone's computer that moved to another
 * port of its name says so (421 `server.moved`, followed by `checkServer`): the window opens it there and the app keeps
 * that address. Something else at that address (another program, an error page) is said with a way out, never loaded
 * again and again.
 */
async function askItself(server: string, signal: AbortSignal): Promise<"app" | "other" | null> {
  const answer = answeredAs(server, await checkServer(server).catch(() => null));
  if (server !== (await currentServer()) || signal.aborted) return null;
  if (answer.as === "moved") {
    const moved = await invoke("cover_moved", { to: answer.to }).then(
      () => true,
      () => false,
    );
    if (!moved || signal.aborted) return "app";
    // A new showing at the new address: asked again there.
    shown();
    return null;
  }
  if (answer.as === "app") return "app";
  showing("notApp");
  title(fillIn(words.notAppTitle, { host: serverHost(server) }));
  say("");
  buttons(
    [another],
    [
      words.retry,
      () => {
        shown();
        void invoke("cover_retry", { fresh: true, why: "try again" }).catch(() => {});
      },
    ],
    showAnyway,
  );
  return "other";
}

/** The server answers and the page never painted: load it again, then with the web cache cleared, then say so. */
function stuck(waited: number) {
  const next = stuckAction(waited, stuckSteps);
  if (!next) return;
  stuckSteps = next.step;
  if (next.action !== "say") {
    const why = `not painted after ${Math.round(waited / 1000)} s`;
    void invoke("cover_retry", { fresh: next.action === "fresh", why }).catch(() => {});
    return;
  }
  showing("stuck");
  title(words.stuck);
  say("");
  buttons(
    [[words.copy, copyDiagnostics]],
    [
      words.retry,
      () => {
        shown();
        void invoke("cover_retry", { fresh: true, why: "try again" }).catch(() => {});
      },
    ],
    showAnyway,
  );
}

/** "15:32": the hour and minute in the person's own way. */
function clockTime(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString(systemLocale(), { hour: clockHour(systemLocale()), minute: "2-digit" });
  } catch {
    return new Date(ms).toLocaleTimeString();
  }
}

document.addEventListener("visibilitychange", syncActivity);
syncActivity();
