import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { type FakeState, withChatPrefs } from "../../test/fake-api";
import { ORG_ID } from "../app";
import { dialogOpen, press, pressInRow } from "../plays";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Account and workspace dialogs",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: [
        "components/AccountSettings.tsx",
        "components/AddPassword.tsx",
        "components/AppIconPicker.tsx",
        "components/DeleteAccount.tsx",
        "components/DeleteWorkspace.tsx",
        "components/ApprovalsLevelDialog.tsx",
        "components/OpenOnPhone.tsx",
        "components/WallpaperDialog.tsx",
        "components/StorageSettings.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const ACCOUNT = `/org/${ORG_ID}/settings/account`;
/** Appearance: this device's look and the conversations' (the app icon, the background). */
const APPEARANCE = `/org/${ORG_ID}/settings/appearance`;
const GENERAL = `/org/${ORG_ID}/settings/general`;
const STORAGE = `/org/${ORG_ID}/settings/storage`;

/** A settings row that opens its dialog, by the words its name starts with. */
const openRow = (title: string) => press(new RegExp(`^${title}`));

/** The fold of the danger card ("Reset or delete") opened by its title: its contents. */
const openFold = async (title: string) => {
  const [summary] = await within(document.body).findAllByText(title, { selector: "summary *" }, { timeout: 5000 });
  await userEvent.click(summary as HTMLElement);
  return within(summary?.closest("details") as HTMLElement);
};

const rowDialog = (title: string, state?: (s: FakeState) => FakeState, path = ACCOUNT) =>
  settingsScreen(path, {
    state,
    play: async () => {
      await openRow(title);
      await dialogOpen();
    },
  });

/** Profile: name, handle, time zone and photo. */
export const Profile: StoryObj = rowDialog("Walter");

/** Email: the new address, then the code sent to the current one. */
export const ChangeEmail: StoryObj = rowDialog("Email");

/** An account that has a password: a new one in its place. */
export const NewPassword: StoryObj = rowDialog("Create a new password");

/** An account that signs in with Google only: a password to add. */
export const AddPassword: StoryObj = rowDialog("Add a password", (s) => {
  if (s.me) s.me.user = { ...s.me.user, hasPassword: false };
  return s;
});

/** Appearance › This device's app icon: the icons, then the workspace's agents drawn as one. */
export const AppIcon: StoryObj = rowDialog("App icon", undefined, APPEARANCE);

/** Delete account, from its row at the end of Your account. */
export const DeleteAccount: StoryObj = settingsScreen(ACCOUNT, {
  play: async () => {
    await openRow("Delete account");
    await dialogOpen("Delete your whole account?");
  },
});

/** General › Reset or delete › Delete workspace: its name typed, then the code. */
export const DeleteWorkspace: StoryObj = settingsScreen(GENERAL, {
  play: async () => {
    const fold = await openFold("Reset or delete");
    await userEvent.click(await fold.findByRole("button", { name: "Delete workspace" }, { timeout: 5000 }));
    await dialogOpen("Delete Acme?");
  },
});

/** General › Reset or delete › Reset workspace: everything goes but the people. */
export const ResetWorkspace: StoryObj = settingsScreen(GENERAL, {
  play: async () => {
    const fold = await openFold("Reset or delete");
    await userEvent.click(await fold.findByRole("button", { name: "Reset workspace" }, { timeout: 5000 }));
    await dialogOpen("Reset Acme?");
  },
});

/** General › Approvals › Change: the three levels for the whole workspace. */
export const ApprovalsLevel: StoryObj = settingsScreen(GENERAL, {
  play: async () => {
    await pressInRow("Approvals", "Change");
    await dialogOpen("Approvals");
  },
});

/** Open on another device: the QR code the phone app scans. */
export const OpenOnPhone: StoryObj = settingsScreen(ACCOUNT, {
  play: async () => {
    await press(/^Open on another device/);
    await dialogOpen("Open on another device");
  },
});

/** The same dialog's Computer tab: a code to type on the other computer's sign-in page. */
export const OpenOnComputer: StoryObj = settingsScreen(ACCOUNT, {
  play: async () => {
    await press(/^Open on another device/);
    const dialog = within(await dialogOpen("Open on another device"));
    await userEvent.click(await dialog.findByRole("tab", { name: "Computer" }, { timeout: 5000 }));
    await dialog.findByRole("tabpanel", {}, { timeout: 5000 });
  },
});

/** Appearance › Background: the one behind every conversation, chosen for oneself. */
export const Wallpaper: StoryObj = settingsScreen(APPEARANCE, {
  state: (s) => withChatPrefs(s),
  play: async () => {
    await pressInRow("Background", "Choose");
    await dialogOpen();
  },
});

const ownStorage = async () => {
  const page = within(document.body);
  await userEvent.click(await page.findByRole("radio", { name: /Your own storage/ }, { timeout: 5000 }));
  await press("Connect storage");
};

/** Storage: the services a workspace can keep its files in. */
export const StoragePickService: StoryObj = settingsScreen(STORAGE, {
  play: async () => {
    await ownStorage();
    await dialogOpen("Where is your storage?");
  },
});

/** Cloudflare R2's steps: the bucket, the key, and the test before it is used. */
export const StorageR2Steps: StoryObj = settingsScreen(STORAGE, {
  play: async () => {
    await ownStorage();
    const dialog = within(await dialogOpen("Where is your storage?"));
    await userEvent.click(await dialog.findByRole("button", { name: /Cloudflare R2/ }, { timeout: 5000 }));
    await within(await dialogOpen()).findByText("R2 address", {}, { timeout: 5000 });
  },
});
