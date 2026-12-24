import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { island } from "@/lib/island";
import { fakeMachinesOf } from "../../test/fake-api";
import { notification } from "../../test/fakes/notifications";
import { ADA_ID, ENG_ID, ORG_ID, screen, storyI18n } from "../app";
import { dialogOpen, press, rightClick } from "../plays";
import { edited, openAccountMenu, openNav, openWorkspaceMenu } from "../shell/shell";

// The workspace in the desktop app's main window: the page draws the window's title bar (desktop.css), with room for
// a Mac's window buttons, which the system draws over its left end and no picture shows. On Windows the page draws the
// window's minimize, maximize and close too, at the bar's right end (ADR 0306).
const meta = {
  title: "Desktop/Web app/Workspace",
  tags: ["fixed-size"],
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      desktop: [
        "routes/org.$orgId.tsx#OrgLayout",
        "components/DesktopTitleBar.tsx#DesktopTitleBar",
        "components/DesktopWindowButtons.tsx#DesktopWindowButtons",
        "pages/ChannelPage.tsx#ChannelView",
        "components/WebPush.tsx#PushAskInline",
        "components/Sidebar.tsx#SettingsEntry",
        "components/Sidebar.tsx#AccountMenu",
        "components/Sidebar.tsx#WorkspaceMenu",
        "components/Sidebar.tsx#MenuWorkspaces",
        "css/:root",
        "css/html[data-desktop=mac]:not([data-fullscreen], :fullscreen), html[data-window-buttons]:not([data-system-bar], [data-fullscreen], :fullscreen)",
        "css/html[data-window-buttons]:not([data-system-bar], [data-fullscreen]) .ni-wrap",
        "css/html[data-desktop]",
        "css/.titlebar",
        "css/(min-width: 761px) html[data-desktop] .titlebar",
        "css/(min-width: 761px) html[data-desktop]",
        "css/(min-width: 761px) html[data-desktop] .shell .sidebar",
        "css/(min-width: 761px) html[data-desktop] .shell .sidebar :is(.sidebar__col, .sidebar__main)",
        "css/(min-width: 761px) html[data-desktop] .shell .workspace-sky--side",
        "css/(min-width: 761px) html[data-desktop] .shell .workspace-sky--side > .ac-sky, .titlebar[data-layout=column] .workspace-sky--bar.workspace-sky--rail > .ac-sky",
        "css/(min-width: 761px) html[data-desktop] .shell .sidebar[data-layout=column] .workspace-sky--side",
        "css/(min-width: 761px) html[data-desktop] .shell .sidebar[data-layout=column] > .sidebar__col",
        "css/.workspace-sky--bar",
        "css/.workspace-sky--bar.workspace-sky--rail",
        "css/.titlebar[data-layout=column] .workspace-sky--bar",
        "css/.titlebar[data-layout=column] .workspace-sky--bar.workspace-sky--rail",
        "css/.titlebar__nav",
        "css/html[data-desktop] .shell",
        "css/html[data-desktop] :is(.sidebar__collapse, .sidebar__head-collapse)",
        "css/html[data-fullscreen], html[data-desktop=windows], html[data-desktop=linux]",
        "css/html[data-desktop-renderer=cpu], html[data-desktop-renderer=cpu] [data-theme]",
        "css/html[data-desktop-renderer=cpu] *, html[data-desktop-renderer=cpu] *::before, html[data-desktop-renderer=cpu] *::after",
        "css/components/computer/computer.css (min-width: 761px) html[data-desktop] .ac-dialog.cmp-dialog:not(.is-full)",
      ],
    },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/c/${ENG_ID}`;
const page = () => within(document.body);
const personal = edited((s) => {
  const org = s.me?.organizations[0];
  if (org) org.mode = "personal";
});

/** A team's workspace on a Mac: the sidebar toggle, back and forward in the bar, the workspace's sky behind them. */
export const TitleBar: StoryObj = screen(path, { desktop: {} });
TitleBar.name = "Title bar with window buttons";

/** One person's own workspace: its sidebar has no tool column, so the bar's sky is the sidebar's width. */
export const PersonalWorkspace: StoryObj = screen(path, { state: personal, desktop: {} });
PersonalWorkspace.name = "Title bar over a personal workspace";

/**
 * On Windows the page's bar is the window's only one: the sidebar toggle at its start, the window's minimize, maximize
 * and close at its end, which the page draws (ADR 0306). A Mac's window in full screen starts the bar the same, its
 * buttons hidden.
 */
export const Windows: StoryObj = screen(path, { desktop: { platform: "windows" } });
Windows.name = "Title bar on Windows";

/** The window maximized: the middle button restores it. */
export const WindowsMaximized: StoryObj = screen(path, { desktop: { platform: "windows", maximized: true } });
WindowsMaximized.name = "Title bar on Windows, maximized";

/**
 * The system's own title bar back above the page (a page shown before it said it draws the window's buttons): the page
 * draws none, and what reaches the window's top starts there again.
 */
export const WindowsSystemBar: StoryObj = screen(path, { desktop: { platform: "windows", systemBar: true } });
WindowsSystemBar.name = "Title bar on Windows under the system's own";

/** Linux painting in software: glass turns solid (a menu over the messages, no blur) and the skies stand still. */
export const Linux: StoryObj = screen(path, {
  desktop: { platform: "linux" },
  play: async () => {
    const message = await waitFor(() => {
      const row = document.querySelector(".ac-msg");
      if (!row) throw new Error("no message");
      return row;
    });
    await rightClick(message);
    await expect((await page().findAllByRole("menuitem", {}, { timeout: 5000 }))[0]).toBeVisible();
  },
});
Linux.name = "Painted in software on Linux";

const toggleSidebar = async () => {
  const toggle = await waitFor(() => {
    const button = document.querySelector<HTMLElement>(".titlebar [data-sidebar-toggle]");
    if (!button) throw new Error("no sidebar toggle in the title bar");
    return button;
  });
  const before = toggle.getAttribute("aria-expanded");
  await userEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).not.toBe(before));
};

/** The bar's sidebar button folds the sidebar to its column. */
export const SidebarToggled: StoryObj = screen(path, { desktop: {}, play: toggleSidebar });
SidebarToggled.name = "Sidebar toggled from the title bar";

/** The same in a personal workspace: the sidebar folds to its icon rail. */
export const PersonalSidebarToggled: StoryObj = screen(path, { state: personal, desktop: {}, play: toggleSidebar });
PersonalSidebarToggled.name = "Personal sidebar toggled from the title bar";

/**
 * A personal workspace's settings gear, at the sidebar's foot: the workspace's settings, or This Mac's, which the app
 * draws in its own layer. A team's sidebar has no gear.
 */
export const SettingsTile: StoryObj = screen(path, {
  state: personal,
  desktop: {},
  play: async () => {
    await openNav();
    const [tile] = await page().findAllByRole("button", { name: "Settings" }, { timeout: 5000 });
    await userEvent.click(tile as HTMLElement);
    await expect(await page().findByText("This Mac", {}, { timeout: 5000 })).toBeVisible();
  },
});
SettingsTile.name = "Settings tile with This Mac";

/** The same on the server the app runs on this Mac: "This server", its settings being the server's too. */
export const SettingsTileServerHere: StoryObj = screen(path, {
  state: personal,
  desktop: { status: { local: true } },
  play: async () => {
    await openNav();
    const [tile] = await page().findAllByRole("button", { name: "Settings" }, { timeout: 5000 });
    await userEvent.click(tile as HTMLElement);
    await expect(await page().findByText("This server", {}, { timeout: 5000 })).toBeVisible();
  },
});
SettingsTileServerHere.name = "Settings tile on the server this Mac runs";

const otherServers = {
  status: { local: true },
  workspaces: [
    {
      server: "https://agentes.example.com",
      signedIn: true,
      orgs: [
        { id: "org-north", name: "North Studio", logo: null, unread: 3, waiting: 1 },
        { id: "org-labs", name: "Labs", logo: null, unread: 0, waiting: 0 },
      ],
    },
    { server: "https://team.example.com", signedIn: false, orgs: [] },
  ],
};
const openServers = async (context: { loaded: Record<string, unknown> }) => {
  await openWorkspaceMenu(context);
  await waitFor(() => expect(page().getByText("North Studio")).toBeVisible(), { timeout: 5000 });
};

/** A personal workspace lists both its account actions and the desktop app's other servers in the same menu. */
export const PersonalAccountMenu: StoryObj = screen(path, {
  desktop: otherServers,
  state: personal,
  play: async (context) => {
    await openAccountMenu(context);
    await waitFor(() => expect(page().getByText("North Studio")).toBeVisible(), { timeout: 5000 });
  },
});
PersonalAccountMenu.name = "Personal account menu with other servers";

/**
 * The workspace menu lists the workspaces of every server the app knows, each under its server's name; one the app
 * isn't signed in to is one line that signs in there.
 */
export const WorkspaceMenu: StoryObj = screen(path, { desktop: otherServers, play: openServers });
WorkspaceMenu.name = "Workspace menu with other servers";

/** Add workspace's ways, each saying what it does: create one on this server, sign in to another, another account. */
export const WorkspaceMenuAddWays: StoryObj = screen(path, {
  desktop: otherServers,
  play: async (context) => {
    const { t } = storyI18n(context);
    await openServers(context);
    await userEvent.click(page().getByRole("menuitem", { name: t("shell.addWorkspace") }));
    await waitFor(() => expect(page().getByText(t("shell.otherServer"))).toBeVisible());
  },
});
WorkspaceMenuAddWays.name = "Workspace menu, Add workspace open";

/**
 * A notice arrives on a page with no conversation header: on Windows, as on a Mac, the island stays in the bar's middle,
 * clear of the window's buttons. Held still: notices leave after a few seconds.
 */
export const IslandOnWindows: StoryObj = screen(`/org/${ORG_ID}/home`, {
  desktop: { platform: "windows" },
  play: async () => {
    island.pause("story", true);
    island.arrive(
      notification({
        id: "n-reply",
        kind: "agent_reply",
        actors: [{ type: "agent", id: ADA_ID }],
        source: { channelId: ENG_ID, messageId: "m-1" },
        latest: { text: "The release notes are ready for a look." },
        updatedAt: "2026-10-14T13:43:00Z",
      }),
    );
    await waitFor(() => expect(document.querySelector(".ni__pill")).not.toBeNull(), { timeout: 5000 });
  },
});
IslandOnWindows.name = "Notice island on Windows";

/** The agent's computer: its window centres in the room under the title bar, not in the whole window. */
export const ComputerWindow: StoryObj = screen(`/org/${ORG_ID}/agents/${ADA_ID}`, {
  desktop: {},
  // On a self-hosted server an agent with no computer has nothing to open: Ada gets one.
  prepare: async (api) => {
    const machine = fakeMachinesOf.get(api)?.pair({ id: "m-mini", name: "Mac mini", os: "darwin" });
    if (machine) await api.sandbox.setTarget(ORG_ID, ADA_ID, machine.id);
  },
  play: async () => {
    await press("Open Ada's computer");
    await dialogOpen();
  },
});
ComputerWindow.name = "The agent's computer under the title bar";
