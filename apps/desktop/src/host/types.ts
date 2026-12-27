import type { OsPermission } from "@agenteschat/adapters/machine-protocol";
import type { AppProgram, AppProgramInfo } from "@agenteschat/adapters/runner-control";
import type { ServerCheck } from "@agenteschat/client/lib/server";
import type { HelloLine } from "../control/client";
import type { Health, NotifyPermission } from "../control/essentials";
import type { Candidate } from "../control/first-run";
import type {
  AddressCheck,
  KeepRunning,
  LocalChoice,
  LocalServerStatus,
  PhoneLink,
  ReachResult,
  ReachStage,
  ReachWay,
  StepChange,
  Tailnet,
  TailscalePage,
} from "../control/local-server";
import type { LinkInfo, PairTarget } from "../control/pair";
import type { MacPermission, SetupState } from "../control/permissions";
import type { Platform } from "../control/platform";
import type { ServerList, ServerWorkspaces } from "../control/server";
import type { ThisMacRequest } from "../control/this-mac";
import type { TrayState } from "../control/tray";
import type { UpdateMoment } from "../control/version";
import type { CoverParts, ReportFacts } from "../report/report";

/**
 * The app's screens: the menu bar's popover and the notch (windows of their own), and the app layer (`app`), the
 * main window's web view of the app's own screens (ADR 0265; its Tauri label is `main-app`).
 */
export type WindowName = "popover" | "app" | "notch";
export const WINDOW_NAMES: readonly WindowName[] = ["popover", "app", "notch"];

/** This computer's settings, by section (the app layer's settings route). */
export type LayerSection = "overview" | "folders" | "server" | "activity" | "app";
export const LAYER_SECTIONS: readonly LayerSection[] = ["overview", "folders", "server", "activity", "app"];

/** What the app layer shows (app_layer.rs `Route` is the source). */
export type LayerRoute =
  | { screen: "firstRun"; mode?: "add" | "owner" | "servers" }
  | { screen: "settings"; section?: LayerSection; focus?: string }
  | { screen: "pairOffer"; target: PairTarget }
  | { screen: "prepare"; org: string; server: string; resumed?: boolean }
  | { screen: "pairLink"; server: string; code: string }
  /** A connect link is waiting: read it with `takeLink()`. */
  | { screen: "link" }
  | { screen: "iphone" }
  /** An OS permission an agent's work waits on (ADR 0255): the sheet reads the waits from the runners. */
  | { screen: "permissionAsk" };

/** How the layer shows: not at all, the whole window, or a sheet over the site (macOS only). */
export type LayerMode = "hidden" | "full" | "sheet";

/** What the layer draws from (`layer://state`); `seq` grows with every route shown or hidden. */
export interface LayerState {
  seq: number;
  mode: LayerMode;
  route: LayerRoute | null;
  /** `there`: a page of a server of the app's list shows, its cover out of the way; `org`: its workspace. */
  site: { there: boolean; org: string | null };
  fullScreen: boolean;
}

/** One organization home and its runner child, as the Rust side knows it. */
export interface RunnerInfo {
  homeId: string;
  dir: string;
  running: boolean;
  hello: HelloLine | null;
}

export interface RunnerStateChange {
  homeId: string;
  running: boolean;
  /** The home was deleted (left the organization). */
  removed: boolean;
}

/** The MacBook's notch, in points. */
export interface NotchInfo {
  width: number;
  height: number;
}

export interface AppInfo {
  version: string;
  /** Rust's name: `macos`, `windows` or `linux`. */
  os: string;
  /** Rust's name: `aarch64` or `x86_64`. */
  arch: string;
  /** The system's own version where the app reads it (macOS: `15.1`). */
  system?: string | null;
  renderer: "gpu" | "cpu";
  /** The line to copy: versions, and on Linux how it draws ("agentes.chat 0.8.9 · Linux · Ubuntu 26.04 LTS · …"). */
  details: string;
}

/** Linux's Compatibility mode (graphics.rs): drawing without the graphics card at the next opening. */
export interface CompatMode {
  on: boolean;
  /** This opening fell back: the last one, with the graphics card, never painted. True for the first ask only. */
  fellBack: boolean;
  /** WEBKIT_DISABLE_DMABUF_RENDERER was set when the app started: it decides (`on` says what it does), not the switch. */
  own: boolean;
}

/** A server's answer to `siteFetch`: its status and body as text. */
export interface SiteAnswer {
  status: number;
  body: string;
}

/** What the site last put on the Dock's badge (`this_mac` `badge`). */
export interface BadgeCounts {
  waiting: number;
  unread: number;
}

/** The window's buttons the app's pages draw on Windows (title_bar.rs `window_button`). */
export type WindowButton = "minimize" | "maximize" | "close";

/**
 * What the web view may ask of the app around it: the Tauri shell in the real app, an in-browser fake
 * in development (`bun run dev`). Nothing here reaches the file system or a shell beyond these calls.
 */
export interface Host {
  readonly window: WindowName;
  /** The in-browser fake (design work), not the real app. */
  readonly fake: boolean;
  /** This computer's system: the copy's `{{device}}` and each system's own ways (tray, title bar). */
  readonly platform: Platform;
  listRunners(): Promise<RunnerInfo[]>;
  send(homeId: string, line: string): Promise<void>;
  /** A new, empty organization home with its runner started; resolves with its id. */
  addRunner(): Promise<string>;
  /** Stops the home's runner and deletes the home (the agents' folders stay). */
  removeRunner(homeId: string): Promise<void>;
  onLine(cb: (homeId: string, line: string) => void): () => void;
  onRunnerState(cb: (change: RunnerStateChange) => void): () => void;
  /** The popover or the notch was brought up (`show_window`). */
  onShown(cb: (name: WindowName) => void): () => void;
  /**
   * Puts a route on the app layer, in the main window (made if needed): from the layer itself, the popover, and the
   * cover (only `{ screen: "firstRun", mode: "servers" }`).
   */
  showLayer(route: LayerRoute): Promise<void>;
  /** The layer steps aside, now or once the site painted (`afterSitePaints`: a server was just chosen). */
  hideLayer(opts?: { afterSitePaints?: boolean }): Promise<void>;
  /** What the layer shows now (the layer only). */
  layerState(): Promise<LayerState>;
  /** Every change of the layer's state (the layer only). */
  onLayer(cb: (state: LayerState) => void): () => void;
  /** The layer painted route `seq`: it shows now. */
  layerPainted(seq: number): Promise<void>;
  /**
   * One of the main window's buttons, where the layer draws them (Windows, ADR 0306): minimize, maximize or restore,
   * close (the window goes to the background).
   */
  windowButton(button: WindowButton): Promise<void>;
  /** A workspace section of the layer's settings list: the layer steps aside and the site moves to `path`. */
  siteGo(path: string): Promise<void>;
  /** The first run's sign-in to agentes.chat: the window loads its sign-in, Google and Apple going to the browser. */
  firstRunSignIn(method: "google" | "apple" | "email"): Promise<void>;
  /** The popover's count of this computer's essentials that need the person, for the site (`thisMacHealth`). */
  publishHealth(health: { needs: number; server: boolean }): Promise<void>;
  /**
   * What only the system says about this computer's essentials (ADR 0265 §7): open at login, the macOS permissions,
   * what keeps the server here up and awake (the popover and the layer).
   */
  health(): Promise<Health>;
  /** The essentials read again: the main window gained focus or the app came to the front (at most every 15 s). */
  onHealth(cb: (health: Health) => void): () => void;
  /** macOS: the app's notifications, asking nothing; `granted` elsewhere. */
  notificationPermission(): Promise<NotifyPermission>;
  /** macOS: the system's prompt for the app's notifications while never asked (it asks once); the answer after. */
  requestNotifications(): Promise<NotifyPermission>;
  /**
   * A page of a server this app opens goes to the main window (switching to that server); a provider's
   * sign-in page opens in the person's browser. Nothing else opens.
   */
  openExternal(url: string): Promise<void>;
  /** The servers this app opens, and the one open now (`servers.json`). */
  servers(): Promise<ServerList>;
  /**
   * Opens the main window on `server`, which joins the list and becomes the one open now; on `page` when
   * given (`/login`, `/signup`, a link's handover or owner page).
   */
  chooseServer(server: string, page?: string): Promise<void>;
  /** Every server's workspaces, as the app last read them with each one's session (ADR 0154). */
  workspaces(): Promise<ServerWorkspaces[]>;
  /** The app read the workspaces again and something changed. */
  onWorkspaces(cb: () => void): () => void;
  /**
   * A pair link's workspace and maker, asked of its server by the app without a session (the app layer only);
   * rejects with `link_expired` (unknown, used or expired) or `unreachable`.
   */
  pairLinkInfo(server: string, code: string): Promise<LinkInfo>;
  /** The system's dialog before the app's settings pair this computer with `org` on `server`: false when declined. */
  askToPair(server: string, org: string): Promise<boolean>;
  /**
   * One request to a server of the app's list with the main window's session there (the app layer only): this
   * computer's devices, who can use them, a phone's Stop and confirming this computer's own pairing
   * code (`site_fetch` in workspaces.rs allows only those).
   */
  siteFetch(server: string, method: string, path: string, body?: string): Promise<SiteAnswer>;
  /** Takes `server` out of the list (the server and the account there stay as they are). */
  removeServer(server: string): Promise<void>;
  /** Signs the app out of `server`, which stays in the list (signed out); a window on it goes to its sign-in. */
  signOutServer(server: string): Promise<void>;
  /** Where a server may be: this computer and the person's Tailscale network, not checked yet. */
  discover(): Promise<Candidate[]>;
  /** Whether `server` is an agentes.chat server this app can use (`GET /api/instance`). */
  checkServer(server: string): Promise<ServerCheck>;
  /** The connect link (`agenteschat://connect…`) waiting for an answer, taken once; null when none. */
  takeLink(): Promise<string | null>;
  /** A connect link arrived (the app layer takes it). */
  onLink(cb: () => void): () => void;
  /** Shows a local folder in Finder. */
  revealFolder(path: string): Promise<void>;
  pickFolder(): Promise<string | null>;
  setTrayState(state: TrayState): Promise<void>;
  /**
   * The menu bar icon on a Mac while a window shows (Windows and Linux always keep theirs, `tray.rs`). `off`: the
   * person turned it off, so closing the window keeps the Dock icon instead (`background.rs`).
   */
  setTrayVisible(show: boolean, off: boolean): Promise<void>;
  /**
   * The popover (the notch's way to it); every other screen is the app layer's (`showLayer`). `keep`: the popover,
   * raised for a request rather than by the person, stays up when it loses focus until it is shown again without it
   * or hidden.
   */
  showWindow(name: Exclude<WindowName, "app">, o?: { keep?: boolean }): Promise<void>;
  hideWindow(name: Exclude<WindowName, "app">): Promise<void>;
  quit(): Promise<void>;
  /**
   * Asks with the system's own dialog whether to quit, and quits on yes (`quit_ask`): a window of its own, which stays
   * up while another window takes focus. True when the person chose to quit.
   */
  askQuit(words: { title: string; body: string; quit: string; cancel: string }): Promise<boolean>;
  appInfo(): Promise<AppInfo>;
  /** This computer's system, size and web view's memory, and this opening, for a problem report (vitals.rs). */
  reportFacts(): Promise<ReportFacts>;
  /** Linux: Compatibility mode as the next opening will have it. */
  compatMode(): Promise<CompatMode>;
  setCompatMode(on: boolean): Promise<void>;
  /** Quits and opens the app again, for a setting read only when it starts. */
  reopen(): Promise<void>;
  autostart(): Promise<boolean>;
  setAutostart(on: boolean): Promise<void>;
  notify(title: string, body: string): Promise<void>;
  /**
   * Downloads the newer version (its progress at `onUpdateProgress`), installs it and relaunches the app; false when
   * there is nothing to install. Rejects with "cancelled" after `cancelUpdate`.
   */
  installUpdate(): Promise<boolean>;
  /** What only the app's own side knows of whether it may update itself now (`quietMoment`). */
  updateMoment(): Promise<UpdateMoment>;
  /** Downloads the newer version for the app to install by itself; false when there is nothing it can install so. */
  fetchUpdate(): Promise<boolean>;
  /** Installs what `fetchUpdate` downloaded and reopens the app as it was, never in front; or drops it. */
  finishUpdate(install: boolean): Promise<void>;
  /** Drops the download under way: nothing is installed until it is whole. */
  cancelUpdate(): Promise<void>;
  /** The download's bytes so far, and its size when the server says it. */
  onUpdateProgress(cb: (got: number, total: number | null) => void): () => void;
  /** Creates (on) or destroys (off) the notch window. */
  setNotch(on: boolean): Promise<void>;
  /** The notch of this Mac's screen; null without one (an external display alone). */
  notchInfo(): Promise<NotchInfo | null>;
  /** Sizes and shows the notch window over the notch (0 × 0 hides it); null when there's no notch. */
  notchPlace(width: number, height: number): Promise<NotchInfo | null>;
  /** The popover's size in points (it follows its content); never the layer's, which is the main window's. */
  resize(width: number, height: number): Promise<void>;
  /** The site in the main window asking this computer (the popover answers, `this_mac` in main_window.rs). */
  onThisMac(cb: (id: number, request: ThisMacRequest) => void): () => void;
  thisMacReply(id: number, ok: boolean, data: unknown): Promise<void>;
  /**
   * The menu bar's labels, the tray menu's on Windows and Linux and the pairing dialog's, in the app's
   * language (only the popover sets them; `app_menu_set` in menus.rs).
   */
  setAppMenu(labels: Record<string, string>): Promise<void>;
  /** A menu choice the popover owns (`menu://action`). */
  onMenuAction(cb: (action: MenuAction) => void): () => void;
  /** The popover listens for the site's requests now (requests sent before that wait, main_window.rs). */
  thisMacListening(): Promise<void>;
  /** Preferences › "Let me know about messages and requests": whether the site's notifications show. */
  setSiteNotify(on: boolean): Promise<void>;
  /** The Dock's counts whenever the site changes them. */
  onBadge(cb: (counts: BadgeCounts) => void): () => void;
  /** The server here (`local_server.rs`): whether this build carries it, what `~/.agentes` holds, its state. */
  localServer(): Promise<LocalServerStatus>;
  /** Inspect the computer, or prepare just the programs chosen here, even before the first workspace. */
  appPrograms(install: AppProgram[]): Promise<AppProgramInfo[]>;
  onLocalServer(cb: (status: LocalServerStatus) => void): () => void;
  /**
   * "Run agentes.chat on this computer": sets it up, starts it, makes the owner, makes this computer its agents'
   * computer, turns reach on when asked, and opens the main window there, signed in. Rejects with the step that
   * failed, "foreign" or "otherApp" (whose data is in the folder), or "cancelled" after `cancelLocalSetup`; each step's progress arrives at `onSetupStep`.
   */
  installLocalServer(choice: LocalChoice): Promise<void>;
  /** Cancel while it is set up: what it started stops and the database it made goes, then it rejects. */
  cancelLocalSetup(): Promise<void>;
  onSetupStep(cb: (change: StepChange) => void): () => void;
  startLocalServer(): Promise<void>;
  /**
   * Stops it, and it stays stopped (also when the app opens again) until Start, or for `minutes` and then it starts
   * by itself. `forget`: the app no longer runs it here (its data stays).
   */
  stopLocalServer(forget: boolean, minutes?: number): Promise<void>;
  restartLocalServer(): Promise<void>;
  /**
   * Reach from the person's other devices, on or off (ADR 0265 §4): through the system's Tailscale or an address of the
   * person's own (`way`; on without one: the saved way, else Tailscale). The main window stays on the server here's
   * loopback address, signed in (ADR 0265 §5); the server starts again behind it.
   */
  setLocalReach(on: boolean, way?: ReachWay): Promise<ReachResult>;
  /** What `setLocalReach` is doing while it takes. */
  onLocalReach(cb: (stage: ReachStage) => void): () => void;
  /** Stops waiting for HTTPS to be allowed in the Tailscale network (`setLocalReach` then answers `stopped`). */
  stopLocalReach(): Promise<void>;
  /**
   * Whether an address of the person's own leads to the server here (`local_server_check_address`): its form, then the
   * server's id asked through it and at loopback (ADR 0265 §4). Needs the server running.
   */
  checkAddress(url: string): Promise<AddressCheck>;
  /** The usage-statistics switch (`TELEMETRY` in its settings; it starts again). */
  setLocalUsage(on: boolean): Promise<void>;
  /** "Back up now": the file it wrote. */
  backupLocalServer(): Promise<string>;
  /** The nightly backup's switch and the "Copy to" folder (null: none). */
  setLocalBackups(nightly: boolean, copyTo: string | null): Promise<void>;
  /** The server here goes back to one of its backups; rejects with `start` when that backup didn't start. */
  restoreLocalServer(file: string): Promise<void>;
  /**
   * "Erase and start over": it stops, its folder moves whole to `eraseTo`, the app forgets it and the first run
   * opens on Run here's form. Resolves with where its data went; when the folder couldn't move (its data stays where
   * it was), rejects with `held` (another server uses the folder), `move` (the move itself failed; it stays stopped) or `running` (it started
   * again meanwhile).
   */
  eraseLocalServer(): Promise<string>;
  /** Automatic login and start after a power failure (macOS). */
  keepRunning(): Promise<KeepRunning>;
  /** System Settings at Users & Groups or Energy (macOS). */
  openSystemSettings(page: "users" | "energy"): Promise<void>;
  /** What "Copy details" copies. */
  localDiagnostics(): Promise<string>;
  /** What "Send a report" about the server here is made of (`problem_report_parts`). */
  localReportParts(): Promise<CoverParts>;
  /**
   * "Start with a new database": another app's database is in the data folder, so the server here moves to a folder
   * of the app's own, empty until the first run sets it up there. The other folder isn't touched. The new folder.
   */
  newLocalFolder(): Promise<string>;
  /**
   * "Use this data": what another app left in the data folder is this app's from here on. The server starts on it when
   * the app runs it here; after a setup that stopped on it, setting up again goes on with it.
   */
  keepLocalFolder(): Promise<void>;
  /** The server here's homes again, with new tokens for the organizations in `rotate`. */
  syncLocalHomes(rotate: string[]): Promise<void>;
  /** The system's Tailscale on this computer (cheap: the first run reads it every 2 s while it waits for it). */
  tailscale(): Promise<Tailnet>;
  /**
   * Tailscale's app (a Mac), its official download page for this system, the admin page where HTTPS is turned on, or
   * its admin console.
   */
  openTailscale(page: TailscalePage): Promise<void>;
  /**
   * The phone's QR code: a one-time sign-in made with the main window's own session at the server here. Rejects with
   * `not_served` while nobody else reaches it, `signed_out` when the window isn't signed in there. The token lasts
   * a few minutes: asked again every ~150 s while the code is shown.
   */
  phoneLink(): Promise<PhoneLink>;
  /** A home the server here's sync just made (its first tools go on, `firstTools`). */
  onNewHostHome(cb: (homeId: string) => void): () => void;
  /** macOS: whether the app may record the screen (asks nothing). True elsewhere. */
  screenAccess(): Promise<boolean>;
  /**
   * macOS: the system's Screen Recording prompt, once a run of the app and after forgetting the app's own old entry;
   * System Settings's pane after that. It takes effect once the app opens again.
   */
  requestScreenAccess(): Promise<boolean>;
  /** macOS: whether the app has Full Disk Access (asks nothing, and no prompt can ask for it). True elsewhere. */
  diskAccess(): Promise<boolean>;
  /** macOS: whether the app, and the runners it starts, may use other apps' controls (asks nothing). True elsewhere. */
  accessibilityAccess(): Promise<boolean>;
  /** macOS: a short Bonjour browse, which raises the Local Network prompt the first time. Nothing says the answer. */
  askLocalNetwork(): Promise<void>;
  /** System Settings › Privacy & Security on the permission's own list (the microphone: for voice messages). */
  openPrivacy(pane: MacPermission | OsPermission): Promise<void>;
  /** The setup macOS may quit the app in the middle of, kept until it is finished (`prepare.rs`). */
  setupState(): Promise<SetupState | null>;
  /** Keeps it (with the main window's page, to open there again) or, null, forgets it. */
  setSetupState(state: SetupState | null): Promise<void>;
}

export type MenuAction =
  | "updates"
  | "quit"
  | "requests"
  | "thisMac"
  | "servers"
  | "pause1h"
  | "pauseTomorrow"
  | "pauseManual"
  | "resume"
  // The Mac's Servers › this computer's server › Restart (menus.rs `here_menu`).
  | "hereRestart";
