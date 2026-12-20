import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { fakeDevicesOf, fakeMachinesOf, NOW } from "../../test/fake-api";
import { acmeDevices, acmeState, BUILD_PC, IMAC, IPHONE, MAC, ORG_ID, PIXEL } from "../../test/fixtures/devices";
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

const withDevices = (path: string, play?: StoryObj["play"]) =>
  screen(path, {
    state,
    prepare: (api) => {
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

/** Phones only. */
export const PhonesOnly: StoryObj = withDevices(devices, async () => {
  await userEvent.click(await page().findByRole("radio", { name: /Phones/ }, { timeout: 5000 }));
});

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

/** A Mac's page: its specs, toolchains, who can use it and its phones. */
export const Computer: StoryObj = {
  ...withDevices(`${devices}/${MAC}`),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings/devices/$deviceId" } },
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

/** A computer that ran a connect link asks to join: its facts and its name, then Let it join or Deny. */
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
