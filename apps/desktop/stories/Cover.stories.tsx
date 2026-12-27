import type { Meta, StoryObj } from "@storybook/react-vite";
import { cover } from "./cover";
import { instanceAt } from "./window";

// The main window's cover (`cover.html`, `src/cover`): the boot sky while the site loads, and what the person can do
// when it can't, at the main window's default size.
const meta = {
  title: "Desktop/Cover",
  // Its own sky in either theme.
  tags: ["fixed-size", "one-theme"],
  parameters: { layout: "fullscreen", covers: ["window/cover"] },
} satisfies Meta;
export default meta;

const HERE = "http://127.0.0.1:4310";
const PRIVATE = "https://agentes.tail1234.ts.net";
/** The server here answers as itself: the cover waits for its page to paint. */
const hereAnswers = { net: "notFound", answers: { "/api/instance": instanceAt(HERE) } } as const;

/** What every launch shows while the page loads: the sky and the wordmark, nothing to do. */
export const Loading: StoryObj = cover("server=here", {
  ...hereAnswers,
  waits: false,
  // Past the sky's first seconds, short of the page's first reload.
  play: () => new Promise((ok) => setTimeout(ok, 3000)),
  covers: ["cover/loading"],
});

/**
 * On Windows the window has no title bar of the system's and the cover draws its own (ADR 0306): a strip along the top
 * that drags the window, and its minimize, maximize and close.
 */
export const LoadingOnWindows: StoryObj = cover("server=here&platform=windows", {
  ...hereAnswers,
  waits: false,
  play: () => new Promise((ok) => setTimeout(ok, 3000)),
});

/** Maximized: the middle button puts the window back. */
export const LoadingOnWindowsMaximized: StoryObj = cover("server=here&platform=windows", {
  ...hereAnswers,
  waits: false,
  start: () => document.documentElement.setAttribute("data-maximized", ""),
  play: () => new Promise((ok) => setTimeout(ok, 3000)),
});

/** The server answers and its page never painted: loaded again twice, then said. */
export const PageNeverPainted: StoryObj = {
  ...cover("server=here", {
    ...hereAnswers,
    // Shown 40 s ago: each check from now takes the next step (`src/cover/stuck.ts`), one every 3 s. The showing moves
    // back, never the clock ahead: the sky's frames run on real time and would draw nothing until it caught up.
    start: () => {
      const now = performance.now.bind(performance);
      performance.now = () => now() - 40_000;
      (window as { __coverShown?: () => void }).__coverShown?.();
      performance.now = now;
    },
    covers: ["cover/stuck"],
  }),
  tags: ["long-text"],
};

/** The server open now speaks an older app API than this app. */
export const ServerTooOld: StoryObj = {
  ...cover("server=private", {
    answers: { "/api/instance": instanceAt(PRIVATE, { api: 0, minApi: 0 }) },
    start: () => (window as { __coverShown?: () => void }).__coverShown?.(),
    covers: ["cover/tooOld"],
  }),
  tags: ["long-text"],
};

/** The server open now needs a newer app. */
export const AppTooOld: StoryObj = cover("server=private", {
  answers: { "/api/instance": instanceAt(PRIVATE, { api: 3, minApi: 2 }) },
  start: () => (window as { __coverShown?: () => void }).__coverShown?.(),
});

/** No internet on this computer. */
export const Offline: StoryObj = cover("server=other", { net: "none", covers: ["cover/offline"] });

export const ServerHereStarting: StoryObj = cover("server=here&phase=starting", { covers: ["cover/starting"] });

export const ServerHereUpdating: StoryObj = cover("server=here&phase=updating", { covers: ["cover/migrating"] });

export const ServerHereStopped: StoryObj = cover("server=here&phase=stopped", { covers: ["cover/stopped"] });

export const ServerHereFailing: StoryObj = {
  ...cover("server=here&phase=failing", { covers: ["cover/failing"] }),
  tags: ["long-text"],
};

/** This computer's processor can't run it: another server. */
export const ServerHereOldProcessor: StoryObj = {
  ...cover("server=here&phase=failing&old=1", { covers: ["cover/failing"] }),
  tags: ["long-text"],
};

/** A database another build migrated in the data folder: Quit, or a new database in the app's own folder. */
export const ServerHereForeign: StoryObj = {
  ...cover("server=here&phase=foreign", { covers: ["cover/foreign"] }),
  tags: ["long-text"],
};

/** Another app's data in the data folder: used here, or a new database in the app's own folder. */
export const ServerHereOtherApp: StoryObj = {
  ...cover("server=here&phase=foreign&keepable=1", { covers: ["cover/foreign"] }),
  tags: ["long-text"],
};

/** Acme on a Tailscale address while Tailscale is off on this Mac. */
export const PrivateNetworkOff: StoryObj = {
  ...cover("server=private", { covers: ["cover/private"] }),
  tags: ["long-text"],
};

export const PrivateNetworkMissing: StoryObj = cover("server=private&tailscale=missing");

/** A Mac with only Tailscale's command-line tool. */
export const PrivateNetworkOffNoApp: StoryObj = cover("server=private&app=0");

/** Several workspaces on that server. */
export const PrivateNetworkSeveralWorkspaces: StoryObj = cover("server=private&org=");

export const PrivateNetworkOnWindows: StoryObj = cover("server=private&platform=windows");

/** A server on the internet that doesn't answer. */
export const Unreachable: StoryObj = cover("server=other", { covers: ["cover/unreachable"] });

/** Something other than agentes.chat answers at the server's address. */
export const SomethingElseAnswers: StoryObj = cover("server=other", { net: "notFound", covers: ["cover/notApp"] });
