import type { ControlIphoneSetup } from "@agenteschat/adapters/runner-control";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { LayerRoute } from "../src/host/types";
import { desktopWindow, press, quiet, routeAt, type WindowOptions, words } from "./window";

// The app layer's sheets (`src/layer/sheets`): a card over the site in the main window, on a Mac whose agents work for
// two workspaces of a server on Tailscale.
const meta = {
  title: "Desktop/Sheets",
  tags: ["fixed-size"],
  parameters: { layout: "fullscreen", covers: ["window/app"] },
} satisfies Meta;
export default meta;

const SERVER = "https://agentes.tail1234.ts.net";
const sheet = (route: LayerRoute, more = "", options: WindowOptions = {}) =>
  desktopWindow(`window=app&scenario=selfhost&requests=0${more}&${routeAt(route)}`, options);

/** A workspace that lets this computer in: ready to pair. */
export const Ready: StoryObj = sheet(
  { screen: "pairOffer", target: { server: SERVER, orgId: "o-norte", name: "Estúdio Norte", logo: null } },
  "&mac=ready",
  { covers: ["layer/pairOffer"] },
);

/** Prepare this Mac: its permissions, one by one. */
export const Prepare: StoryObj = {
  ...sheet({ screen: "prepare", org: "Acme", server: SERVER }, "", { covers: ["layer/prepare"] }),
  tags: ["long-text"],
};

/** A pair link from a person of the workspace. */
export const PairLink: StoryObj = sheet({ screen: "pairLink", server: SERVER, code: "ABCDEFGH" }, "&mac=ready", {
  covers: ["layer/pairLink"],
});

export const PairLinkExpired: StoryObj = sheet({ screen: "pairLink", server: SERVER, code: "ZZZZZZZZ" }, "&mac=ready");

export const Iphone: StoryObj = sheet({ screen: "iphone" }, "&mac=ready", { covers: ["layer/iphone"] });

/** On a PC: the card on the app's background, under the window's bar and its buttons (ADR 0306). */
export const IphoneOnWindows: StoryObj = desktopWindow(
  `window=app&scenario=windows&requests=0&${routeAt({ screen: "iphone" })}`,
);

/**
 * An agent's work waits on Full Disk Access, still off on this Mac: one already on ends the wait as the sheet opens,
 * sooner or later depending on how fast the page draws.
 */
export const PermissionAsk: StoryObj = sheet({ screen: "permissionAsk" }, "&mac=notifications,screen&ask=disk", {
  covers: ["layer/permissionAsk"],
});

/** Prepare waits on Full Disk Access, asked in System Settings and still off. */
export const PrepareWaitsInSystemSettings: StoryObj = sheet(
  { screen: "prepare", org: "Acme", server: SERVER },
  "&mac=notifications,screen&asked=disk",
);

/** The link of a workspace this Mac works for already. */
export const PairLinkAlready: StoryObj = sheet({ screen: "pairLink", server: SERVER, code: "HEREHERE" }, "&mac=ready");

/** The link's maker said no. */
export const PairLinkDeclined: StoryObj = sheet(
  { screen: "pairLink", server: SERVER, code: "HGFEDCBA" },
  "&mac=ready",
  {
    play: async () => {
      await press(words().link.connect);
      await quiet(1500);
    },
  },
);

/** A link whose server doesn't answer: it can't be read. */
export const PairLinkUnreadable: StoryObj = sheet(
  { screen: "pairLink", server: "https://chat.example.com", code: "ABCDEFGH" },
  "&mac=ready",
);

/** The iPhone setup with this Mac's side at `iphone` (the fake runner's, `src/dev/fake-runner.ts`). */
const iphone = (setup: Partial<ControlIphoneSetup>) =>
  sheet({ screen: "iphone" }, "&mac=ready", {
    setup: (host) => {
      for (const runner of host.runners.values()) runner.iphone = { ...runner.iphone, ...setup };
    },
  });

export const IphoneNoXcode: StoryObj = iphone({ xcode: null });

/** Xcode is there, its license not agreed to yet. */
export const IphoneXcodeBlocked: StoryObj = iphone({ xcode: null, xcodeBlocked: "license" });

export const IphonePlatformDownloading: StoryObj = iphone({
  platform: { state: "downloading", percent: 40, done: "3.4 GB", total: "8.4 GB" },
});

export const IphoneNoAppleAccount: StoryObj = iphone({
  platform: { state: "installed", version: "27.1" },
  account: null,
});

/** The Mac's side done: the iPhone's own steps. */
export const IphoneMacReady: StoryObj = iphone({ platform: { state: "installed", version: "27.1" } });
