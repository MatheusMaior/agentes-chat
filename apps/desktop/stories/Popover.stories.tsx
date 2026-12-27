import { readInstance } from "@agenteschat/client/lib/server";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { AUTO_UPDATE_PREF } from "../src/control/version";
import { writePref } from "../src/hooks";
import { desktopWindow, instanceAt, NEW_RELEASE, press, words } from "./window";

// The tray popover (`src/windows/Popover.tsx`): 380 wide and as tall as what it holds, its window the same size on
// every screen, so it is pictured on a desktop only.
const meta = {
  title: "Desktop/Popover",
  tags: ["fixed-size"],
  parameters: { layout: "fullscreen", covers: ["window/popover"] },
} satisfies Meta;
export default meta;

/** A server on Tailscale, two workspaces' agents at work here, a folder request and this Mac's permissions off. */
export const NeedsYou: StoryObj = {
  ...desktopWindow("window=popover&scenario=selfhost", { covers: ["popover/needs", "essential/notifications"] }),
  tags: ["long-text"],
};

export const AllSet: StoryObj = desktopWindow("window=popover&scenario=selfhost&mac=ready&requests=0", {
  covers: ["popover/allSet"],
});

export const Paused: StoryObj = desktopWindow("window=popover&scenario=selfhost&mac=ready&requests=0&paused=1", {
  covers: ["popover/paused"],
});

export const Offline: StoryObj = desktopWindow("window=popover&scenario=selfhost&mac=ready&requests=0&offline=1", {
  covers: ["popover/offline"],
});

/** Signed in to agentes.chat, nothing on this computer used yet. */
export const NothingUsedYet: StoryObj = desktopWindow("window=popover&scenario=cloud&mac=ready");

export const ServerHere: StoryObj = desktopWindow("window=popover&scenario=here&mac=ready&requests=0");

export const ServerHereStarting: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&phase=starting",
);

export const ServerHereUpdating: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&phase=updating",
);

export const ServerHereStopped: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&phase=stopped",
);

export const ServerHereFailing: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&phase=failing",
);

/** This computer's processor can't run the server here. */
export const ServerHereOldProcessor: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&phase=failing&old=1",
);

/** People reach the server here through Tailscale, whose admin hasn't allowed HTTPS yet. */
export const ReachWaitsForApproval: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&reach=1&health=approve",
  { covers: ["essential/reach"] },
);

export const BackupFailed: StoryObj = desktopWindow("window=popover&scenario=here&mac=ready&requests=0&backup=failed", {
  covers: ["essential/backup"],
});

/** Opening at login turned off: the banner turns it back on. */
export const OpeningAtLoginOff: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&autostart=0",
  { covers: ["essential/launchAtLogin"] },
);

export const ScreenRecordingOff: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=notifications,disk&requests=0",
  { covers: ["essential/screen"] },
);

export const FullDiskAccessOff: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=notifications,screen&requests=0",
  { covers: ["essential/disk"] },
);

/** Tailscale is down on this Mac: people can't reach the server here. */
export const ReachDown: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&reach=1&health=down",
);

/** The person's own address no longer leads to the server here. */
export const ReachAddressDown: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&reach=1&way=address&health=address",
);

/** The last backup didn't reach its copy. */
export const BackupCopyFailed: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&backup=copy",
);

export const BackupsOff: StoryObj = desktopWindow("window=popover&scenario=here&mac=ready&requests=0&backup=off");

/** Installing updates by itself turned off. */
export const AutoUpdateOff: StoryObj = desktopWindow("window=popover&scenario=here&mac=ready&requests=0", {
  setup: () => writePref(AUTO_UPDATE_PREF, false),
  covers: ["essential/autoUpdate"],
});

/** The server here lets this Mac sleep. */
export const AwakeOff: StoryObj = desktopWindow("window=popover&scenario=here&mac=ready&requests=0&awake=0", {
  covers: ["essential/awake"],
});

/** A newer version of the app is out. */
export const UpdateAvailable: StoryObj = desktopWindow("window=popover&scenario=here&mac=ready&requests=0", {
  answers: { "/api/desktop/latest": NEW_RELEASE },
});

/** This version can't keep working: the update is required. */
export const UpdateRequired: StoryObj = desktopWindow("window=popover&scenario=here&mac=ready&requests=0", {
  answers: { "/api/desktop/latest": { ...NEW_RELEASE, minVersion: "1.0.0" } },
});

/** The server open now speaks an app API this app no longer does. */
export const ServerTooOld: StoryObj = desktopWindow("window=popover&scenario=selfhost&mac=ready&requests=0", {
  setup: (host) => {
    host.checkServer = async (server) => readInstance(server, instanceAt(server, { api: 0, minApi: 0 }));
  },
});

/** The server open now needs a newer app. */
export const AppTooOld: StoryObj = desktopWindow("window=popover&scenario=selfhost&mac=ready&requests=0", {
  setup: (host) => {
    host.checkServer = async (server) => readInstance(server, instanceAt(server, { api: 3, minApi: 2 }));
  },
});

/** The server here's ··· menu, on Stop: for how long, and what it cuts off. */
export const StopMenu: StoryObj = desktopWindow("window=popover&scenario=here&mac=ready&requests=0", {
  play: async () => {
    document.querySelector<HTMLButtonElement>(".dk-trayhere__row .dk-trayhere__morebtn")?.click();
    await press(words().server.stop);
  },
});

/** Pause the agents, for one of two workspaces: its choices. */
export const PauseMenu: StoryObj = desktopWindow("window=popover&scenario=selfhost&mac=ready&requests=0", {
  play: async () => {
    await press(words().tray.pause);
    const acme = [...document.querySelectorAll<HTMLButtonElement>(".dk-pop__foot .dk-sub > button.dk-mi")].find(
      (b) => b.textContent === "Acme",
    );
    acme?.click();
  },
});

/** Quit while agentes.chat runs here: what it cuts off, asked first. */
export const QuitConfirm: StoryObj = desktopWindow("window=popover&scenario=here&mac=ready&requests=0", {
  play: async () => {
    // Its row's name ends with its shortcut: found by the words it starts with.
    const quit = [...document.querySelectorAll<HTMLButtonElement>("button.dk-mi")].find((b) =>
      b.textContent?.startsWith(words().tray.quit),
    );
    quit?.click();
  },
});

/** An update of the server here didn't start, and it went back to the version before. */
export const ServerHereWentBack: StoryObj = desktopWindow(
  "window=popover&scenario=here&mac=ready&requests=0&back=0.8.4",
);
