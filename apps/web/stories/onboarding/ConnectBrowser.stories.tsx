import { EXTENSION_BROWSER, EXTENSION_STATE, type ExtensionState } from "@agenteschat/client/lib/browser-extension";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import type { BrowserInvite } from "@/lib/browser-extension";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";
import { ADA_ID, NOW, ORG_ID, screen } from "../app";
import { press } from "../plays";
import { out } from "./setup";

/** The page the desktop app opens in the person's browser to connect it. They may not be signed in there. */
const meta = {
  title: "Web/Onboarding/Connect this browser",
  parameters: {
    layout: "fullscreen",
    covers: { route: "/connect/browser", files: ["pages/ConnectBrowserPage.tsx"] },
  },
} satisfies Meta;
export default meta;

const INVITE: BrowserInvite = {
  id: "8a6f1f0e-2f6b-4b7e-8b53-0d5a7f3c9e21",
  code: `acbp_${"a".repeat(32)}`,
  org: ORG_ID,
  workspace: "Acme",
  agent: ADA_ID,
  until: NOW.getTime() + 300_000,
  app: true,
};

/** Opened with an invite, in a browser with the extension or without it. */
const opened = (
  title: string,
  here?: ExtensionState,
  invite: BrowserInvite | null = INVITE,
  first?: string,
): StoryObj => ({
  ...screen("/connect/browser", {
    state: out(),
    prepare: () => invite && sessionStore.set(STORAGE_KEYS.browserInvite, JSON.stringify(invite)),
    play: async () => {
      if (first) await press(first);
      await expect(await within(document.body).findByRole("heading", { name: title }, { timeout: 5000 })).toBeVisible();
    },
  }),
  beforeEach: () => {
    const root = document.documentElement;
    if (here) root.setAttribute(EXTENSION_STATE, here.state);
    if (here?.browser) root.setAttribute(EXTENSION_BROWSER, here.browser);
    return () => {
      root.removeAttribute(EXTENSION_STATE);
      root.removeAttribute(EXTENSION_BROWSER);
    };
  },
});

export const Install: StoryObj = opened("Add the extension to this browser");
/** An extension from before it told the page: the code, by hand. */
export const InstalledByHand: StoryObj = opened(
  "Paste this into the extension",
  undefined,
  INVITE,
  "I’ve installed it",
);
export const Ready: StoryObj = opened("Connect this browser", { state: "ready" });
export const Confirm: StoryObj = opened("Confirm in the extension", { state: "ready" }, INVITE, "Connect");
export const Connected: StoryObj = opened("Browser connected", { state: "connected", browser: INVITE.id });
export const Busy: StoryObj = opened("This browser is already connected", { state: "connected" });
export const Expired: StoryObj = opened("This request expired.", undefined, { ...INVITE, until: NOW.getTime() - 1 });
/** From the extension, signed out: which agents may use the browser is chosen in the app. */
export const FromExtension: StoryObj = opened("Go on in the app", { state: "ready" }, null);
