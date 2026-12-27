import type { TFunction } from "i18next";

/** The longest label Rust takes (`app_menu_set` in menus.rs refuses the whole set past it). */
export const MAX_MENU_LABEL = 120;

/**
 * Everything Rust shows in the app's language: the menu bar, the tray's own menu on Windows and Linux (the
 * server here's line in it too), the system dialog before a page pairs this computer and the server here's
 * notifications (and their Stop). `{org}`, `{host}` and `{version}` are left for Rust to fill in.
 */
export function menuLabels(t: TFunction): Record<string, string> {
  return {
    // A group's key: only with a `defaultValue` does `t` take one its types don't list (patches/i18next@26.4.5.patch).
    ...(t("desktop.menu", { returnObjects: true, defaultValue: "" }) as unknown as Record<string, string>),
    // ⌘, opens the same page as the tray's item (menus.rs `prefs`).
    prefs: t("desktop.tray.thisMac"),
    serversAdd: t("desktop.servers.add"),
    serversManage: t("desktop.servers.manage"),
    trayOpen: t("desktop.tray.open"),
    // The tray's way to this computer's settings on Windows and Linux (tray.rs, ADR 0265).
    trayThisMac: t("desktop.tray.thisMac"),
    // The tray's tooltip, and its menu's first line on Windows and Linux, while an essential is off (tray.rs, ADR 0265).
    trayAttention: t("desktop.essentials.tray"),
    trayPause: t("desktop.tray.pause"),
    trayPause1h: t("desktop.tray.pause1h"),
    trayPauseTomorrow: t("desktop.tray.pauseTomorrow"),
    trayPauseManual: t("desktop.tray.pauseManual"),
    trayResume: t("desktop.tray.resume"),
    pairTitle: t("desktop.pair.title", { org: "{org}" }),
    pairBody: t("desktop.pair.body", { host: "{host}" }),
    pairAllow: t("desktop.pair.allow"),
    pairNotNow: t("desktop.pair.notNow"),
    serverTitle: t("desktop.server.title"),
    serverRunning: t("desktop.server.running"),
    serverStarting: t("desktop.server.starting"),
    serverStopped: t("desktop.server.stopped"),
    serverFailing: t("desktop.server.failing"),
    serverStart: t("desktop.server.start"),
    serverStop: t("desktop.server.stop"),
    // The Mac's Servers › this computer's server (menus.rs `here_menu`, ADR 0158).
    serverOpen: t("desktop.servers.open"),
    serverRestart: t("desktop.server.restart"),
    serverStop1h: t("desktop.server.stopFor1h"),
    serverStopHeld: t("desktop.server.stopUntilStart"),
    serverStartNow: t("desktop.server.startNow"),
    hereStopped: t("desktop.server.stoppedBanner"),
    hereStoppedBody: t("desktop.server.stoppedBody"),
    hereFailing: t("desktop.server.failingBanner"),
    hereFailingBody: t("desktop.server.failingBody"),
    hereOldProcessor: t("desktop.oldProcessor.title"),
    hereRestarted: t("desktop.server.restartedBanner"),
    hereRestartedBody: t("desktop.server.restartedBody"),
    hereBack: t("desktop.server.updateBack"),
    hereBackBody: t("desktop.server.updateBackBody", { version: "{version}" }),
    setupFailed: t("desktop.here.notifyFailed"),
    setupFailedBody: t("desktop.here.notifyFailedBody"),
    // Another server's new notifications (workspaces.rs, ADR 0154): "{count}" is left for Rust.
    serversCloud: t("desktop.servers.cloud"),
    // The main window's name while the app layer fills it (app_layer.rs), never a second "agentes.chat".
    windowWelcome: t("desktop.windowTitle.welcome"),
    windowSettings: t("desktop.windowTitle.settings"),
    // The first close's notification (background.rs): the Mac's words or the tray's.
    backgroundTitle: t("desktop.background.title"),
    backgroundBodyMac: t("desktop.background.bodyMac"),
    backgroundBodyTray: t("desktop.background.bodyTray"),
    workspaceNewsOne: t("desktop.servers.newsOne"),
    workspaceNewsMany: t("desktop.servers.newsMany", { n: "{count}" }),
    // The Stop on the notification of a phone someone's agent uses (main_window.rs `show_notice`).
    notifyStop: t("devices.stop"),
  };
}
