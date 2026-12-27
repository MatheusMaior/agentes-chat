import type { ApiClient } from "@agenteschat/client";
import { EXTENSION_BROWSER, EXTENSION_STATE, type ExtensionState } from "@agenteschat/client/lib/browser-extension";
import { platformOf } from "@agenteschat/client/lib/machines";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { rememberPublicUrl } from "@/lib/public-origin";
import { fakeDevicesOf, fakeMachinesOf, NOW } from "../../test/fake-api";
import { acmeDevices, acmeState, BUILD_PC, IMAC, IPHONE, LIA, MAC, ORG_ID, PIXEL } from "../../test/fixtures/devices";
import { storyI18n } from "../app";
import { dialogOpen, openMenu, press } from "../plays";
import { filesScreen as screen } from "./page";

const meta = {
  title: "Web/Files/Devices",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: [
        "components/devices/DevicesSection.tsx",
        "components/devices/DevicePage.tsx",
        "components/devices/ConnectDialog.tsx",
        "components/devices/BrowserDevice.tsx",
        "components/devices/ConnectPhone.tsx",
        "components/devices/PhoneLive.tsx",
        "components/devices/WhoCanUse.tsx",
        "components/devices/flow.tsx",
        "components/devices/dialogs.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const devices = `/org/${ORG_ID}/settings/devices`;
const page = () => within(document.body);

/** The people and agents of the Devices fixture: a Mac with two phones, a Windows PC, a build box, an offline iMac. */
const state = () => acmeState();

const withDevices = (path: string, play?: StoryObj["play"], more?: (api: ApiClient) => void) =>
  screen(path, {
    state,
    prepare: (api) => {
      more?.(api);
      const fake = fakeDevicesOf.get(api);
      fake?.set(acmeDevices(NOW));
      const machines = fakeMachinesOf.get(api);
      // The workspace computer's page reads the machines list, which the devices fixture leaves empty.
      machines?.pair({
        id: "m-workspace",
        name: "Workspace computer",
        kind: "managed",
        pairedBy: null,
        canManage: false,
      });
      machines?.setRelease({
        version: "1.8.0",
        url: "/api/desktop/download/1.8.0/agentes.dmg",
        sha256: "0".repeat(64),
        publishedAt: "2026-11-01T12:00:00.000Z",
      });
    },
    play,
  });

/** Computers with their phones nested, one asking to join on top. */
export const List: StoryObj = withDevices(devices);

/** The workspace computer goes out through a proxy of its own, which doesn't answer. */
const withOwnProxy = (api: ApiClient) => {
  const label = "socks5://proxy.example.com:1080";
  api.agentProxies = {
    list: async () => ({ workspace: null, computers: { "m-workspace": { label, hasAuth: true } } }),
    test: async () => ({ ok: false, reason: "unreachable" }),
  } as unknown as NonNullable<typeof api.agentProxies>;
};

/** The proxy's line names the computer that has its own, though none is set for all. */
export const OwnProxyList: StoryObj = withDevices(devices, undefined, withOwnProxy);

/** That computer's page: its proxy, that it can't be reached, and Remove. */
export const OwnProxyPage: StoryObj = {
  ...withDevices(`${devices}/m-workspace`, undefined, withOwnProxy),
  tags: ["long-text"],
};

/** Phones only. */
export const PhonesOnly: StoryObj = withDevices(devices, async () => {
  await userEvent.click(await page().findByRole("radio", { name: /Phones/ }, { timeout: 5000 }));
});

/** Two profiles with the same default name and a paused browser whose name wraps on a phone. */
export const BrowsersOnly: StoryObj = {
  ...screen(devices, {
    state,
    prepare: (api) => {
      const profile = {
        name: "My browser",
        agentIds: ["guide"],
        online: true,
        paused: false,
        lastSeenAt: NOW.toISOString(),
      };
      fakeDevicesOf.get(api)?.set({
        devices: acmeDevices(NOW).devices,
        requests: [],
        browsers: [
          { ...profile, id: "home", online: false },
          { ...profile, id: "work" },
          { ...profile, id: "demo", name: "Browser for customer support and product demonstrations", paused: true },
        ],
        browserAgents: [{ id: "guide", name: "Guide" }],
      });
    },
    play: async (context) => {
      const { t } = storyI18n(context);
      const filter = await page().findByRole("radio", {
        name: (name) => name.startsWith(t("devices.filter.browsers")),
      });
      await userEvent.click(filter);
      const list = within(await page().findByRole("list", { name: t("settings.section.devices") }));
      const rows = list.getAllByRole("listitem");
      await expect(rows).toHaveLength(3);
      for (const row of rows) await expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);

      // A short name, its status and both controls share a centre. Narrow rows can wrap the status and omit access.
      const ready = await list.findByText(t("devices.status.ready"));
      const row = ready.closest<HTMLElement>('[role="listitem"]');
      if (!row) throw new Error("Missing browser row");
      const access = within(row).queryByRole("button", { name: t("devices.who.title") });
      if (access) {
        const middle = (element: HTMLElement) => {
          const box = element.getBoundingClientRect();
          return box.top + box.height / 2;
        };
        const name = within(row).getByRole("button", { name: "My browser" });
        const settings = within(row).getByRole("button", { name: t("devices.menu", { name: "My browser" }) });
        for (const part of [name, ready, access])
          await expect(Math.abs(middle(part) - middle(settings))).toBeLessThanOrEqual(1);
      }
    },
  }),
  tags: ["mid-width", "long-text"],
};

/** Online, yet nothing an agent runs starts there: its row and its page say so and what to do. */
const workFailed = (path: string) =>
  screen(path, {
    state,
    prepare: (api) => {
      const list = acmeDevices(NOW);
      fakeDevicesOf.get(api)?.set({
        ...list,
        devices: list.devices.map((device) =>
          device.id === MAC
            ? {
                ...device,
                status: { kind: "ready" as const },
                workFailed: { agentIds: [LIA], since: NOW.toISOString(), error: "Failed to listen at ::1" },
              }
            : device,
        ),
      });
    },
    play: async (context) => {
      const { t } = storyI18n(context);
      const said = path === devices ? t("devices.fix.work_failed") : /Failed to listen at ::1/;
      await expect(await page().findByText(said, {}, { timeout: 5000 })).toBeVisible();
    },
  });

export const WorkFailedList: StoryObj = workFailed(devices);
export const WorkFailedPage: StoryObj = workFailed(`${devices}/${MAC}`);

/** A search that finds nothing. */
export const NoMatch: StoryObj = withDevices(devices, async () => {
  const search = await page().findByRole("searchbox", { name: "Search devices" }, { timeout: 5000 });
  await userEvent.type(search, "zzzz-nothing");
});

/** Nothing connected yet. */
export const Empty: StoryObj = screen(devices, {
  state,
  prepare: (api) => {
    fakeDevicesOf.get(api)?.set({ devices: [], requests: [] });
  },
});

/** A computer's row menu: Settings, Rename, Remove. */
export const RowMenu: StoryObj = withDevices(devices, async () => {
  await press("Sam's MacBook Pro actions");
  await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
});

/** Connect a device: the computers and phones it can be. */
export const ConnectDialog: StoryObj = withDevices(devices, async () => {
  await press("Connect a device");
  await dialogOpen("Connect a device");
});

const browserStore = () => page().findByRole("link", { name: "Add to Chrome" });

export const BrowserInstall: StoryObj = withDevices(devices, async () => {
  await press("Connect a device");
  await press(/^Browser/);
  await expect(await browserStore()).toBeVisible();
  await expect(page().queryByRole("button", { name: "Back" })).not.toBeInTheDocument();
});

/** Back from the extension's Chrome Web Store page, opened in a new tab: I’ve installed it leads. */
export const BrowserStoreOpened: StoryObj = withDevices(devices, async () => {
  await press("Connect a device");
  await press(/^Browser/);
  const link = await browserStore();
  link.addEventListener("click", (event) => event.preventDefault(), { once: true });
  await userEvent.click(link);
  await waitFor(() => expect(page().getByRole("button", { name: "I’ve installed it" })).toHaveClass("ac-btn--primary"));
});

export const ConnectBrowser: StoryObj = withDevices(devices, async () => {
  await press("Connect a device");
  await press(/^Browser/);
  await press("I’ve installed it");
  await expect(await browserStore()).toBeVisible();
});

/** Connect a browser, with agents to choose: they go with the code, and the extension uses it at once here. */
const pairing = (play: () => Promise<void>, options: Parameters<typeof screen>[1] = {}, path = devices) =>
  screen(path, {
    state,
    ...options,
    prepare: (api) => {
      const fake = fakeDevicesOf.get(api);
      const list = {
        devices: [],
        requests: [],
        browserAgents: [
          { id: "guide", name: "Guide" },
          { id: "writing", name: "Writer" },
          { id: "support", name: "Customer support and product demonstrations" },
        ],
      };
      fake?.set(list);
      const pairBrowser = api.devices.pairBrowser;
      api.devices.pairBrowser = async (orgId, input) => {
        const pair = await pairBrowser(orgId, input);
        const browser = { id: pair.id, name: "My browser", online: true, paused: false, lastSeenAt: NOW.toISOString() };
        const agentIds = input?.agentIds ?? [];
        // Only the whole flow's story uses the code. The other one keeps it on screen.
        if (agentIds.length > 1) fake?.set({ ...list, browsers: [{ ...browser, agentIds }] });
        // The extension reads the code on a page of the server it is for alone.
        return document.documentElement.hasAttribute(EXTENSION_STATE)
          ? { ...pair, server: window.location.origin }
          : pair;
      };
    },
    play: async () => {
      if (path === devices) {
        await press("Connect a device");
        await press(/^Browser/);
      }
      const { dataset } = document.documentElement;
      if (!options.desktop && !dataset.agentesExtension) await press("I’ve installed it");
      // They start on. This person leaves the first alone.
      if (dataset.agentesExtension !== "connected")
        for (const name of ["Writer", /^Customer support/]) await press(name, "switch");
      await play();
    },
  });

/** With the browser extension in this browser, as it says on the page itself. */
const withExtension = (here: ExtensionState, story: StoryObj): StoryObj => ({
  ...story,
  beforeEach: () => {
    const root = document.documentElement;
    root.setAttribute(EXTENSION_STATE, here.state);
    if (here.browser) root.setAttribute(EXTENSION_BROWSER, here.browser);
    return () => {
      root.removeAttribute(EXTENSION_STATE);
      root.removeAttribute(EXTENSION_BROWSER);
    };
  },
});

export const BrowserAgents: StoryObj = pairing(async () => {
  await expect(page().getByRole("button", { name: "Continue" })).toBeEnabled();
});

/** This server's address and the code, together, to paste into the extension. */
export const BrowserCode: StoryObj = pairing(async () => {
  await press("Continue");
  await expect(await page().findByText(/acbp_/, {}, { timeout: 5000 })).toBeVisible();
});

export const BrowserReady: StoryObj = pairing(async () => {
  await press("Writer", "switch");
  await press("Continue");
  await expect(await page().findByRole("status", {}, { timeout: 5000 })).toHaveTextContent("Browser connected");
});

/** Where the extension sends its person, with it in this browser: the agents, then one button that opens it. */
export const BrowserOneClick: StoryObj = {
  ...withExtension(
    { state: "ready" },
    pairing(
      async () => {
        await expect(page().getByRole("button", { name: "Connect" })).toBeEnabled();
        await expect(page().queryByRole("button", { name: "Back" })).not.toBeInTheDocument();
      },
      {},
      `${devices}/browser-setup`,
    ),
  ),
  parameters: { covers: { route: "/org/$orgId/settings/devices/browser-setup" } },
};

export const BrowserConfirm: StoryObj = withExtension(
  { state: "ready" },
  pairing(async () => {
    await press("Connect");
    await expect(await page().findByRole("button", { name: "Open the extension" }, { timeout: 5000 })).toBeVisible();
  }),
);

/** Connected to another workspace: this browser works for one at a time. */
export const BrowserBusy: StoryObj = withExtension(
  { state: "connected" },
  pairing(async () => {
    await expect(page().getByRole("button", { name: "Connect another browser" })).toBeVisible();
  }),
);

/** From the desktop app: a page of this server opens in the person's browser, which this story keeps closed. */
export const BrowserFromApp: StoryObj = pairing(
  async () => {
    const { navigation } = window as unknown as { navigation?: EventTarget };
    navigation?.addEventListener("navigate", (event) => event.preventDefault(), { once: true });
    await press("Continue in the browser");
    await expect(await page().findByRole("button", { name: "Open again" }, { timeout: 5000 })).toBeVisible();
  },
  { desktop: {} },
);

export const BrowserAccess: StoryObj = screen(devices, {
  state,
  prepare: (api) =>
    fakeDevicesOf.get(api)?.set({
      devices: [],
      requests: [],
      browsers: [
        {
          id: "profile",
          name: "Work browser",
          agentIds: ["guide"],
          online: true,
          paused: false,
          lastSeenAt: NOW.toISOString(),
        },
      ],
      browserAgents: [
        { id: "guide", name: "Guide" },
        { id: "writing", name: "Writer" },
      ],
    }),
  play: async () => {
    await press("Work browser");
    await dialogOpen("Work browser");
  },
});

/** Connect another computer: the app to install on it. */
export const ConnectComputer: StoryObj = withDevices(devices, async () => {
  await press("Connect a device");
  await press(/^Another computer/);
  await waitFor(() => expect(page().queryByRole("button", { name: /^Another computer/ })).toBeNull(), {
    timeout: 5000,
  });
});

/**
 * This computer, from a browser. The app takes links to an https address only, so the story's server has one, and the
 * person's own computer runs this browser's system.
 */
const thisComputer = (joins: boolean): StoryObj => {
  const os = { mac: "darwin", windows: "windows", linux: "linux" }[platformOf(navigator.userAgent)];
  const list = acmeDevices(NOW);
  const mine = list.devices.filter((d) => d.id === MAC).map((d) => ({ ...d, os, phones: [] }));
  return screen(devices, {
    state,
    prepare: (api) => {
      rememberPublicUrl("https://app.agentes.chat");
      fakeDevicesOf.get(api)?.set({ devices: joins ? [] : mine, requests: [] });
      if (!joins) return;
      // The app on this computer pairs on its own while the dialog waits for its link.
      const read = api.devices.list;
      let reads = 0;
      api.devices.list = async (orgId) => ({ ...(await read(orgId)), ...(++reads > 2 ? { devices: mine } : {}) });
    },
    play: async () => {
      await press("Connect a device");
      await press(/^This (Mac|PC|computer)/);
      if (joins) await dialogOpen("Sam's MacBook Pro is connected");
      else await expect(await page().findByText(/^Already connected/)).toBeVisible();
    },
  });
};

/** One of the person's computers of this system works here already: named before anything else. */
export const ThisComputerAlready: StoryObj = thisComputer(false);

/** The app, opened by hand, connected this computer without the dialog's link. */
export const ThisComputerJoined: StoryObj = thisComputer(true);

/** A Mac's page: its specs, toolchains, who can use it and its phones. */
export const Computer: StoryObj = {
  ...withDevices(`${devices}/${MAC}`),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/$deviceId" } },
};

/** Its description at the most it holds (280 characters), which its agents read with its name. */
const MAC_ABOUT =
  "Build Mac for the iOS and Android apps. Xcode 27 and the Android SDK are set up here, with signing keys in the login keychain. Use it for all release builds, store uploads and test videos on the 2 phones plugged in. Ask Sam before updating Xcode or macOS, leave the simulators on.";
const PIXEL_ABOUT =
  "Test phone for the Android app, on Android 16 with a clean test account. It holds the staging build only, never the store one. Agents record the release videos here, so keep the screen at full brightness, notifications muted and the language set to English. Charge it every night.";

/** The devices fixture with descriptions on the Mac and its Pixel. */
const described = (path: string, mayManage = true, play?: StoryObj["play"]) =>
  screen(path, {
    state,
    play,
    prepare: (api) => {
      const list = acmeDevices(NOW);
      for (const d of list.devices) {
        if (d.id === MAC) Object.assign(d, { description: MAC_ABOUT, mayManage });
        for (const p of d.phones) if (p.id === PIXEL) Object.assign(p, { description: PIXEL_ABOUT, mayManage });
      }
      fakeDevicesOf.get(api)?.set(list);
    },
  });

/** A computer's description at its longest, in the field its owner edits. */
export const ComputerDescribed: StoryObj = {
  ...described(`${devices}/${MAC}`),
  tags: ["long-text"],
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/$deviceId" } },
};

/** The same description for someone who may use the computer but not change it: read only. */
export const ComputerDescribedReadOnly: StoryObj = {
  ...described(`${devices}/${MAC}`, false),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/$deviceId" } },
};

/** A phone's description at its longest, below its screen: brought into view. */
export const PhoneDescribed: StoryObj = {
  ...described(`${devices}/phones/${PIXEL}`, true, async () => {
    // By its id, which every language shares.
    const field = await waitFor(
      () => {
        const found = document.getElementById("dv-phone-about-field");
        if (!found) throw new Error("no description field yet");
        return found;
      },
      { timeout: 5000 },
    );
    field.scrollIntoView({ block: "center" });
  }),
  tags: ["long-text"],
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/phones/$phoneId" } },
};

/** A computer that is offline. */
export const ComputerOffline: StoryObj = {
  ...withDevices(`${devices}/${IMAC}`),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/$deviceId" } },
};

/** A Windows computer that a person connected for the workspace, busy with a task. */
export const ComputerBusy: StoryObj = {
  ...withDevices(`${devices}/${BUILD_PC}`),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/$deviceId" } },
};

/** The workspace's own computer. */
export const WorkspaceComputer: StoryObj = {
  ...withDevices(`${devices}/m-workspace`, async () => {
    await expect(page().queryByText("Computer not found")).toBeNull();
    await expect((await page().findAllByText("Workspace computer"))[0]).toBeVisible();
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/$deviceId" } },
};

/** A phone an agent is using. */
export const PhoneInUse: StoryObj = {
  ...withDevices(`${devices}/phones/${PIXEL}`),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/phones/$phoneId" } },
};

/** An iPhone that needs Developer Mode turned on. */
export const PhoneNeedsYou: StoryObj = {
  ...withDevices(`${devices}/phones/${IPHONE}`),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/phones/$phoneId" } },
};

/** The iPhone setup guide. */
export const IphoneSetup: StoryObj = {
  ...withDevices(`${devices}/iphone-setup?computer=${MAC}`),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/iphone-setup" } },
};

/** The Android setup guide. */
export const AndroidSetup: StoryObj = {
  ...withDevices(`${devices}/android-setup?computer=${MAC}`),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/android-setup" } },
};

/** A device's row menu, then the item named `item`, then its dialog. */
const fromRowMenu = (device: string, item: string, dialog: string) =>
  withDevices(devices, async () => {
    await openMenu(`${device} actions`);
    await press(item, "menuitem");
    await dialogOpen(dialog);
  });

/** Rename a computer: one field. */
export const RenameDialog: StoryObj = fromRowMenu("Sam's MacBook Pro", "Rename", "Rename the device");

/** Remove a computer, after one confirmation. */
export const RemoveDialog: StoryObj = fromRowMenu("Sam's MacBook Pro", "Remove", "Remove Sam's MacBook Pro?");

/** Forget a phone, after one confirmation. */
export const ForgetPhoneDialog: StoryObj = fromRowMenu("Pixel 8", "Forget", "Forget Pixel 8?");

/** A computer that ran a connect link asks to join: its facts and its name, then Let it join or Refuse. */
export const JoinRequestDialog: StoryObj = withDevices(devices, async () => {
  await press("Let it join");
  await dialogOpen("ci-runner wants to join Acme");
});

/** Let in: the computer as connected, and whether the whole workspace may use it. */
export const JoinedDialog: StoryObj = withDevices(devices, async () => {
  await press("Let it join");
  const dialog = await dialogOpen("ci-runner wants to join Acme");
  await userEvent.click(within(dialog).getByRole("button", { name: "Let it join" }));
  await dialogOpen("ci-runner is connected");
});

/** A computer's old address, from emails and notifications, opens its page. */
export const OldComputerAddress: StoryObj = {
  ...withDevices(`/org/${ORG_ID}/settings/computers/${MAC}`, async () => {
    await expect((await page().findAllByText("Sam's MacBook Pro"))[0]).toBeVisible();
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/computers/$machineId" } },
};
