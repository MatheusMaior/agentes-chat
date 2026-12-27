import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import type { FakeHost } from "../src/host/fake";
import type { LayerSection } from "../src/host/types";
import { desktopWindow, NEW_RELEASE, press, routeAt, scrollToEnd, type WindowOptions, words } from "./window";

// Settings › This computer (`src/layer/settings`): the kit's dialog over the site in the main window (a stand-in of
// the site behind it), on a Mac where agentes.chat runs and Acme's agents work.
const meta = {
  title: "Desktop/Settings",
  tags: ["fixed-size"],
  parameters: { layout: "fullscreen", covers: ["window/app", "layer/settings"] },
} satisfies Meta;
export default meta;

const settings = (section: LayerSection, more = "", options: WindowOptions = {}) =>
  desktopWindow(
    `window=app&scenario=here&mac=ready&requests=0${more}&${routeAt({ screen: "settings", section })}`,
    options,
  );

/** The runners don't answer requests of `type`. */
function refuse(host: FakeHost, type: string) {
  const send = host.send;
  host.send = async (home, line) => {
    if (JSON.parse(line).type === type) throw new Error("Offline");
    await send(home, line);
  };
}

export const Overview: StoryObj = {
  ...settings("overview", "", { covers: ["settings/overview"] }),
  tags: ["long-text"],
};

/** Screen Recording, Full Disk Access and notifications off. */
export const OverviewNeedsYou: StoryObj = desktopWindow(
  `window=app&scenario=here&requests=0&${routeAt({ screen: "settings", section: "overview" })}`,
);

/** Only the app is installed, with no agent workspace connected yet. */
export const OverviewEmpty: StoryObj = desktopWindow(
  `window=app&scenario=first&requests=0&${routeAt({ screen: "settings", section: "overview" })}`,
);

/** Two workspaces' agents work here, on a server elsewhere. */
export const OverviewTwoWorkspaces: StoryObj = desktopWindow(
  `window=app&scenario=selfhost&mac=ready&requests=0&${routeAt({ screen: "settings", section: "overview" })}`,
);

/** The access decision stays next to the right workspace, even with more offers than fit on screen. */
export const WorkspaceAccess: StoryObj = {
  ...desktopWindow(
    `window=app&scenario=selfhost&mac=notifications&requests=0&${routeAt({ screen: "settings", section: "overview" })}`,
    {
      setup: (host) => {
        const workspaces = host.workspaces;
        host.workspaces = async () =>
          (await workspaces()).map((ws, i) => {
            const offer = ws.orgs.find((org) => org.pair);
            if (i || !offer) return ws;
            const extra = Array.from({ length: 12 }, (_, n) => ({
              ...offer,
              id: `studio-${n}`,
              name: n ? `Estúdio ${n}` : "Estúdio de animação e produção audiovisual do litoral",
            }));
            return { ...ws, orgs: [...ws.orgs, ...extra] };
          });
      },
      play: async () => {
        const page = within(document.body);
        await userEvent.click(await page.findByText(words().settings.overview.withoutAccess));
        await page.findByText("Estúdio Norte");
      },
    },
  ),
  tags: ["long-text", "mid-width"],
};

export const RenameComputer: StoryObj = settings("overview", "", {
  play: async () => {
    const page = within(document.body);
    await userEvent.click(await page.findByRole("button", { name: words().settings.overview.rename }));
    await page.findByRole("textbox", { name: words().prefs.general.nameLabel });
  },
});

export const SearchSettings: StoryObj = settings("overview", "", {
  play: async () => {
    const page = within(document.body);
    const input = await page.findByRole("combobox", { name: words().settings.nav.search });
    await userEvent.type(input, "Codex");
    await page.findByRole("listbox", { name: words().settings.nav.label });
  },
});

/**
 * On a PC: the window has no title bar of the system's (ADR 0306), so the dialog starts under the window's bar, which
 * drags it, with the window's buttons in its corner.
 */
export const OverviewOnWindows: StoryObj = desktopWindow(
  `window=app&scenario=windows&requests=0&${routeAt({ screen: "settings", section: "overview" })}`,
);

/** The site isn't there (offline): This computer's sections alone, with the line that says so. */
export const OverviewWithoutTheSite: StoryObj = settings("overview", "&site=0");

export const Folders: StoryObj = settings("folders", "", { covers: ["settings/folders"] });
/** The workspaces' server and their accounts didn't answer: each says so, with Try again. */
export const FoldersUnreachable: StoryObj = settings("folders", "", {
  setup: (host) => {
    refuse(host, "accounts.list");
    host.siteFetch = async () => {
      throw new Error("Offline");
    };
  },
  play: async () => {
    await within(document.body).findByText(words().prefs.accounts.loadFailed);
    scrollToEnd();
  },
});
export const ToolsMissing: StoryObj = settings("folders", "&programs=missing&tools=none");
/** Every combination of install button, command menu and access switch, including the Linux desktop. */
export const ToolsMissingOnLinux: StoryObj = settings("folders", "&programs=missing&tools=none", {
  setup: (host) => Object.assign(host, { platform: "linux" }),
});
export const ToolsBeforePairing: StoryObj = desktopWindow(
  `window=app&scenario=first&programs=missing&tools=none&${routeAt({ screen: "settings", section: "folders" })}`,
);

export const Server: StoryObj = {
  ...settings("server", "", { covers: ["settings/server"] }),
  tags: ["long-text"],
};

export const ServerReachOn: StoryObj = settings("server", "&reach=1");

export const ServerFailing: StoryObj = settings("server", "&phase=failing");

/** This computer's processor can't run it: another server. */
export const ServerOldProcessor: StoryObj = settings("server", "&phase=failing&old=1");

/** Another app's data in its folder: use it, or start with a new database (Linux opens here, it has no cover). */
export const ServerOtherApp: StoryObj = settings("server", "&phase=foreign&keepable=1");

export const ServerBackupFailed: StoryObj = settings("server", "&backup=failed");

/** Reach on, but Tailscale isn't connected here: the head says nobody outside reaches it, and the fix beside. */
export const ServerReachStuck: StoryObj = settings("server", "&reach=1&health=down");

/** Starting: the portrait's screen coming on, no line under it yet. */
export const ServerStarting: StoryObj = settings("server", "&phase=starting");

/** Stopped by the person: Start it beside the line. */
export const ServerStopped: StoryObj = settings("server", "&phase=stopped");

/** Opens one of "Use on another device"'s tabs, in the app's words. */
const deviceTab = (name: () => string) => ({
  play: async () => {
    await userEvent.click(await within(document.body).findByRole("tab", { name: name() }));
  },
});

/** Another computer: the code its sign-in page asks for under "Have a code?", with the link. */
export const ServerAnotherComputer: StoryObj = settings(
  "server",
  "&reach=1",
  deviceTab(() => words().settings.server.tabComputer),
);

/** Someone from the team: invited to the workspace, then given this Mac in Tailscale. */
export const ServerSomeoneFromTheTeam: StoryObj = settings(
  "server",
  "&reach=1",
  deviceTab(() => words().settings.server.tabTeam),
);

/** Change, under the head: the ways in, to choose again, with Cancel. */
export const ServerChangeWay: StoryObj = settings("server", "&reach=1", {
  play: () => press(words().settings.server.changeWay),
});

/** The page's ⋯: restart, stop, copy details, access off and running it elsewhere. */
export const ServerMenu: StoryObj = settings("server", "&reach=1", {
  play: async () => {
    const more = await waitFor(() => {
      const button = document.querySelector<HTMLElement>(".dk-sx .ac-dialog__head .ac-acts .ac-more");
      if (!button) throw new Error("the page's ⋯ isn't there yet");
      return button;
    });
    await userEvent.click(more);
    await within(document.body).findByRole("menuitem", { name: words().settings.server.reachOffItem });
  },
});

export const Activity: StoryObj = settings("activity", "", { covers: ["settings/activity"] });

/** An unavailable runner must not look like an empty activity log. */
export const ActivityUnavailable: StoryObj = settings("activity", "", {
  setup: (host) => refuse(host, "activity"),
});

export const AppSettings: StoryObj = settings("app", "", { covers: ["settings/app"] });

/** Each section to its end: what the window shows below the fold. */
const toEnd = { play: async () => scrollToEnd() };

/** Open both groups so the platform choices and enabled settings appear in the catalog. */
export const OverviewEnd: StoryObj = settings("overview", "", {
  play: async () => {
    const page = within(document.body);
    await userEvent.click(await page.findByText(words().settings.essentials.optional));
    await userEvent.click(await page.findByText(words().settings.essentials.active));
    await page.findByText(words().settings.essentials.backup);
    scrollToEnd();
  },
  covers: ["essential/powerRestart", "essential/autoLogin"],
});

export const FoldersEnd: StoryObj = settings("folders", "", toEnd);

export const ServerEnd: StoryObj = settings("server", "", toEnd);

export const ActivityEnd: StoryObj = settings("activity", "", toEnd);

/** The limits couldn't be read: never the defaults in their place. */
export const AdvancedUnavailable: StoryObj = settings("app", "", {
  setup: (host) => refuse(host, "config.get"),
  play: async () => {
    await userEvent.click(await within(document.body).findByText(words().settings.app.advanced));
    await within(document.body).findByText(words().prefs.advanced.loadFailed);
    scrollToEnd();
  },
});

export const AppSettingsEnd: StoryObj = settings("app", "", toEnd);

/** Adding a Claude Code account: the CLI's sign-in open in the browser, waiting for the code Claude's page shows. */
export const AccountSigningIn: StoryObj = settings("folders", "", {
  play: async () => {
    const [add] = await within(document.body).findAllByRole("button", { name: words().prefs.accounts.add });
    add?.click();
    await within(document.body).findByRole("dialog", { name: words().prefs.accounts.signInClaude });
  },
});

/** App settings › Updates, the app's own update. */
const updates = (options: WindowOptions) =>
  desktopWindow(
    `window=app&scenario=here&mac=ready&requests=0&${routeAt({ screen: "settings", section: "app", focus: "updates" })}`,
    { answers: { "/api/desktop/latest": NEW_RELEASE }, ...options },
  );

/** With the server elsewhere the app updates itself at any quiet hour, and the switch says so. */
export const UpdatesServerElsewhere: StoryObj = desktopWindow(
  `window=app&scenario=cloud&${routeAt({ screen: "settings", section: "app", focus: "updates" })}`,
);

/** A newer version is out. */
export const UpdateAvailable: StoryObj = updates({
  play: async () => void (await within(document.body).findByRole("button", { name: words().prefs.updates.install })),
});

/** Update and reopen, downloading: its progress and Cancel. */
export const UpdateDownloading: StoryObj = updates({
  setup: (host) => {
    // Held at 40%: the fake's own download ends in a second and a half.
    const heard = new Set<(got: number, total: number | null) => void>();
    host.onUpdateProgress = (cb) => {
      heard.add(cb);
      return () => heard.delete(cb);
    };
    host.installUpdate = () => {
      for (const cb of heard) cb(19_200_000, 48_000_000);
      return new Promise(() => {});
    };
  },
  play: () => press(words().prefs.updates.install),
});

/** An update that couldn't install itself: the download and the steps by hand. */
export const UpdateByHand: StoryObj = updates({ play: () => press(words().prefs.updates.install) });

/** agentes.chat no longer runs here; its data is kept. */
export const ServerNotRunHere: StoryObj = settings("server", "&run=0");

/** People reach it through the person's own address, which no longer leads here. */
export const ServerAddressDown: StoryObj = settings("server", "&reach=1&way=address&health=address");
