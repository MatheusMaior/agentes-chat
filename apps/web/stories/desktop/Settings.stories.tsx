import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ORG_ID } from "../app";
import { dialogOpen } from "../plays";
import { settingsScreen as screen } from "../settings/page";
import { edited } from "../shell/shell";

// Settings in the desktop app: This Mac's own sections (the app draws them), the right click's look, the app icon of
// the Dock, no browser notifications, and on the server the app runs here its folder and its owner's sign-in.
const meta = {
  title: "Desktop/Web app/Settings",
  tags: ["fixed-size"],
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      desktop: [
        "components/ThisMac.tsx#ThisDeviceSettingsGroup",
        "components/AppearanceSettings.tsx#DeviceLook",
        "components/AppIconPicker.tsx#AppIconDialog",
        "components/NoticePrefs.tsx#NoticePrefsSection",
        "components/AppsDownload.tsx#AppsDownloadSection",
        "components/StorageSettings.tsx#StorageSection",
        "components/DeleteAccount.tsx#DeleteAccountDialog",
        "components/ThisMac.tsx#LocalOnlyNote",
        "pages/SettingsPage.tsx#UsageStatisticsCard",
        "components/DeleteWorkspace.tsx#DeleteWorkspaceDialog",
        "components/DeleteWorkspace.tsx#ResetWorkspaceDialog",
      ],
    },
  },
} satisfies Meta;
export default meta;

const settings = (section: string) => `/org/${ORG_ID}/settings/${section}`;
const page = () => within(document.body);
const scrollTo = async (text: string | RegExp) => {
  const [found] = await page().findAllByText(text, {}, { timeout: 5000 });
  found?.scrollIntoView({ block: "center" });
};

/** The server's owner, who signs in with the app and has no password, on a server that sends no email. */
const ownerOnThisMac = edited((s) => {
  if (s.me) s.me.user = { ...s.me.user, confirmsOnThisMac: true, hasPassword: false };
  s.authConfig = { ...s.authConfig, passwordReset: false };
});

/** Opens a danger row's fold by its title, then its dialog with the button named `button`. */
const dangerDialog = (fold: string, button: string) => async () => {
  const [title] = await page().findAllByText(fold, {}, { timeout: 5000 });
  await userEvent.click(title as HTMLElement);
  const [press] = await page().findAllByRole("button", { name: button }, { timeout: 5000 });
  await userEvent.click(press as HTMLElement);
  await dialogOpen();
};

/** This Mac's sections at the end of the settings list, Overview marked while two things need the person. */
export const ThisMac: StoryObj = screen(settings("general"), {
  desktop: { health: { needs: 2, server: true } },
  play: () => scrollTo("Server on this Mac"),
});
ThisMac.name = "This Mac in the settings list";

/** Appearance: how a right click looks (the app's menu or the system's), only in the app. */
export const Account: StoryObj = screen(settings("appearance"), { desktop: {}, play: () => scrollTo("Right click") });
Account.name = "Appearance with the right click's look";

/** The app icon is the Dock's on a Mac. */
export const AppIcon: StoryObj = screen(settings("appearance"), {
  desktop: {},
  play: async () => {
    const [row] = await page().findAllByRole("button", { name: /App icon/ }, { timeout: 5000 });
    await userEvent.click(row as HTMLElement);
    await dialogOpen("App icon");
  },
});
AppIcon.name = "App icon for the Dock";

/** Notifications: the app shows them itself, so there is no browser's switch. */
export const Notifications: StoryObj = screen(settings("notifications"), { desktop: {} });
Notifications.name = "Notifications without the browser's";

/** Download: already in the computer app, so no download buttons. */
export const Download: StoryObj = screen(settings("download"), { desktop: {} });
Download.name = "Download inside the app";

/** Storage on the server this Mac runs: its folder opens in Finder. */
export const StorageServerHere: StoryObj = screen(settings("storage"), {
  state: edited((s) => {
    s.storagePlatform = { kind: "disk", folder: "/Users/walter/Library/Application Support/agentes.chat/files" };
  }),
  desktop: { status: { local: true } },
  play: async () => {
    await expect(await page().findByRole("button", { name: "Show the folder" }, { timeout: 5000 })).toBeVisible();
  },
});
StorageServerHere.name = "Storage on the server this Mac runs";

/** Deleting the account on the server this Mac runs: its owner proves it with the app, not a password. */
export const DeleteAccountServerHere: StoryObj = screen(settings("account"), {
  state: ownerOnThisMac,
  desktop: { status: { local: true } },
  play: async () => {
    const [row] = await page().findAllByRole("button", { name: /^Delete account/ }, { timeout: 5000 });
    await userEvent.click(row as HTMLElement);
    await dialogOpen();
  },
});
DeleteAccountServerHere.name = "Delete account on the server this Mac runs";

/** Inviting on a server only this Mac opens: other devices' access is turned on in This Mac's settings. */
export const InviteLocalOnly: StoryObj = screen(settings("members"), {
  state: edited((s) => {
    s.authConfig = { ...s.authConfig, localOnly: true };
  }),
  desktop: { status: { local: true } },
  play: async () => {
    const [invite] = await page().findAllByRole("button", { name: "Invite people" }, { timeout: 5000 });
    await userEvent.click(invite as HTMLElement);
    await dialogOpen();
  },
});
InviteLocalOnly.name = "Invite on a server only this Mac opens";

/** Usage statistics turned off in the app on this very Mac: turned on again in its Server on this Mac. */
export const UsageStatisticsServerHere: StoryObj = screen(settings("general"), {
  state: edited((s) => {
    s.telemetry = { enabled: true, envOff: true, report: { install: "desktop" } };
  }),
  desktop: { status: { local: true } },
  play: () => scrollTo("Usage statistics"),
});
UsageStatisticsServerHere.name = "Usage statistics on the server this Mac runs";

/** Deleting the workspace on the server this Mac runs: its owner proves it with the app. */
export const DeleteWorkspaceServerHere: StoryObj = screen(settings("general"), {
  state: ownerOnThisMac,
  desktop: { status: { local: true } },
  play: dangerDialog("Reset or delete", "Delete workspace"),
});
DeleteWorkspaceServerHere.name = "Delete workspace on the server this Mac runs";

/** Resetting the workspace there: the same proof. */
export const ResetWorkspaceServerHere: StoryObj = screen(settings("general"), {
  state: ownerOnThisMac,
  desktop: { status: { local: true } },
  play: dangerDialog("Reset or delete", "Reset workspace"),
});
ResetWorkspaceServerHere.name = "Reset workspace on the server this Mac runs";
