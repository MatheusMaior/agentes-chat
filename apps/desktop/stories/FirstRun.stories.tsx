import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { desktopWindow, press, quiet, routeAt, type WindowOptions, words } from "./window";

// The main window's first run (`src/layer/first-run`), each state on its card over the team's sky, as `?first=`
// opens it (`src/dev/first-run-start.ts`).
const meta = {
  title: "Desktop/First run",
  tags: ["fixed-size"],
  parameters: { layout: "fullscreen", covers: ["window/app", "layer/firstRun"] },
} satisfies Meta;
export default meta;

const first = (start: string, more = "", options: WindowOptions = {}) =>
  desktopWindow(`window=app&scenario=first&first=${start}${more}`, options);

export const Welcome: StoryObj = {
  ...first("welcome", "", { covers: ["first-run/welcome"] }),
  tags: ["long-text"],
};

/** On Windows: "this PC". */
export const WelcomeOnWindows: StoryObj = desktopWindow("window=app&scenario=windows&first=welcome");

/** A company's server, by its address. */
export const Company: StoryObj = first("company", "", { covers: ["first-run/company"] });

/** Installing for the team on a server. */
export const Install: StoryObj = first("install", "", { covers: ["first-run/install"] });

/** Run here: the owner and where the server can be used. */
export const Owner: StoryObj = {
  ...first("owner", "", { covers: ["first-run/owner"] }),
  tags: ["long-text"],
};

export const OwnerInvalid: StoryObj = first("owner", "", {
  play: async () => {
    await userEvent.type(await within(document.body).findByLabelText(words().here.email), "ana{Enter}");
  },
});

export const StatusUnavailable: StoryObj = first("owner", "", {
  setup: (host) => {
    host.localServer = async () => {
      throw new Error("Local status unavailable");
    };
  },
});

/** A stopped server with an owner needs only its access choice. */
export const Where: StoryObj = desktopWindow(
  `window=app&scenario=here&first=where&run=0&${routeAt({ screen: "firstRun" })}`,
  { covers: ["first-run/where"] },
);

export const TerminalStopped: StoryObj = first("owner", "&installed=terminal&serving=0");

export const TerminalRunning: StoryObj = first("owner", "&installed=terminal");

/** Run here: how the phone and the team get here, through Tailscale. */
export const Network: StoryObj = first("net", "", { covers: ["first-run/net"] });

export const NetworkTailscaleMissing: StoryObj = first("net", "&tailscale=missing");

export const NetworkTailscaleOff: StoryObj = first("net", "&tailscale=off");

export const NetworkUnavailable: StoryObj = first("net", "", {
  setup: (host) => {
    host.tailscale = async () => {
      throw new Error("Tailscale unavailable");
    };
  },
});

export const NetworkOnLinux: StoryObj = desktopWindow("window=app&scenario=linux&first=net&tailscale=off");

/** Run here: through an address of the person's own. */
export const Address: StoryObj = first("address", "", { covers: ["first-run/address"] });

export const Programs: StoryObj = {
  ...first("programs", "&programs=missing", { covers: ["first-run/programs"] }),
  tags: ["long-text"],
};

export const ProgramsLinux: StoryObj = desktopWindow("window=app&scenario=linux&first=programs&programs=missing");
export const ProgramsLinuxManual: StoryObj = desktopWindow("window=app&scenario=linux&first=programs&programs=manual");
export const ProgramsManual: StoryObj = first("programs", "&programs=manual");
export const ProgramFailed: StoryObj = first("programs", "&programs=failed", {
  play: async () => {
    await press(words().programs.install);
    await quiet(4000);
  },
});

/** Its first step takes a second and a half before the step held or failed shows. */
const stepped = { play: () => quiet(2500) };

/** Setting up, held on its second step. */
export const SettingUp: StoryObj = first("setup", "&hold=start", { ...stepped, covers: ["first-run/setup"] });

export const SetupFailed: StoryObj = first("setup", "&fail=database", stepped);
export const ComputerFailed: StoryObj = first("setup", "&fail=computer", { play: () => quiet(5000) });

/** A database another build migrated in the data folder: Quit, or a new database in the app's own folder. */
export const SetupForeign: StoryObj = first("setup", "&fail=foreign", stepped);

/** Another app's data in the data folder: used here, or a new database in the app's own folder. */
export const SetupOtherApp: StoryObj = first("setup", "&fail=otherApp", stepped);

/** This computer's processor can't run the server: another one is the way on. */
export const OldProcessor: StoryObj = first("setup", "&fail=oldProcessor", stepped);

/** The phone's code, once the server here is reached. */
export const Done: StoryObj = desktopWindow(
  `window=app&scenario=here&reach=1&first=done&${routeAt({ screen: "firstRun" })}`,
  {
    covers: ["first-run/done"],
  },
);

/** The desktop is ready even if the one-time sign-in code could not be issued. */
export const CodeUnavailable: StoryObj = desktopWindow(
  `window=app&scenario=here&reach=1&first=done&${routeAt({ screen: "firstRun" })}`,
  {
    setup: (host) => {
      host.phoneLink = async () => {
        throw new Error("Phone link unavailable");
      };
    },
  },
);

/** agentes.chat runs here with no account left: the first run opens on Run here's form. */
export const NoOwnerLeft: StoryObj = desktopWindow("window=app&scenario=here&owner=0");

/** Another server or workspace, from a window that has one. */
export const OtherServer: StoryObj = desktopWindow(
  `window=app&scenario=selfhost&mac=ready&${routeAt({ screen: "firstRun", mode: "servers" })}`,
);

/** A connect link waiting, alone in its sheet. */
export const ConnectLink: StoryObj = desktopWindow(`window=app&scenario=link&${routeAt({ screen: "link" })}`, {
  covers: ["layer/link"],
});

/** Tailscale waits for HTTPS to be allowed on its page: the one click left there. */
export const OneClickLeft: StoryObj = first("setup", "&approve=1", stepped);

/** Types `text` in the field labelled `label` (the app's words) and presses Return, then waits for what follows. */
const typed = (label: () => string, text: string) => async () => {
  await userEvent.type(await within(document.body).findByLabelText(label()), `${text}{Enter}`);
  await quiet(2500);
};

const ADDRESS = () => words().reach.addressLabel;
const COMPANY = () => words().connect.label;

export const AddressInvalid: StoryObj = first("address", "", {
  play: typed(ADDRESS, "https://agentes.example.com/path"),
});

/** Run here through an address of the person's own that doesn't answer: the setup ends on it. */
export const AddressUnreachable: StoryObj = first("address", "&addr=unreachable", {
  play: typed(ADDRESS, "https://agentes.example.com"),
});

/** An address that leads to another server. */
export const AddressOtherServer: StoryObj = first("address", "&addr=other", {
  play: typed(ADDRESS, "https://agentes.example.com"),
});

/** A company's server that speaks an older app API than this app. */
export const CompanyServerTooOld: StoryObj = first("company", "", { play: typed(COMPANY, "old.example.com") });

/** A company's server that doesn't answer. */
export const CompanyUnreachable: StoryObj = first("company", "", { play: typed(COMPANY, "chat.example.com") });

/** Something other than agentes.chat at the address. */
export const CompanyNotAgentes: StoryObj = first("company", "", { play: typed(COMPANY, "example.com") });

/** A server installed and waiting for its owner. */
export const CompanyWaitsForOwner: StoryObj = first("company", "", { play: typed(COMPANY, "noowner.tail1234.ts.net") });
