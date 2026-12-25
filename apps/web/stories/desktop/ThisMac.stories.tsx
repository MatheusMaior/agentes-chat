import type { ApiClient, Machine } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { type FakeState, fakeBrowserOf, fakeDevicesOf, fakeMachinesOf, NOW } from "../../test/fake-api";
import type { FakeDevices } from "../../test/fakes/devices";
import { acmeDevices, acmeState, MAC, SAM } from "../../test/fixtures/devices";
import { ADA_ID, ENG_ID, ORG_ID, screen } from "../app";
import type { DesktopApp } from "../desktop";
import { inEng } from "../files/page";
import { INVITED, out } from "../onboarding/setup";
import { dialogOpen, press, pressRow } from "../plays";

// The computer the desktop app runs on, as the site shows it there: "this Mac", its one-click pairing, and the way to
// This Mac's own settings wherever a choice is this computer's to make.
const meta = {
  title: "Desktop/Web app/This Mac",
  tags: ["fixed-size"],
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      desktop: [
        "components/Machines.tsx#FoldersCard",
        "components/Machines.tsx#ToolsCard",
        "components/Machines.tsx#GrantCard",
        "components/ThisMac.tsx#OpenThisMacButton",
        "components/ThisMac.tsx#ThisMacButton",
        "components/devices/ConnectDialog.tsx#Chooser",
        "components/devices/BrowserDevice.tsx#BrowserFlow",
        "components/AgentComputer.tsx#MachineTargetView",
        "components/devices/ToolOneClick.tsx#ToolOffWayOut",
        "pages/agent/Work.tsx#BrowserSteps",
        "pages/agent/Work.tsx#ThisMacReconnect",
        "pages/agent/Work.tsx#ComputerForm",
        "pages/agent/Work.tsx#BrowserForm",
        "components/MachineOutages.tsx#OutageNotice",
        "pages/InvitePage.tsx#EmailInvitation",
        "components/missions/MissionCards.tsx#TaskNoticeLine",
        "components/devices/ConnectPhone.tsx#WifiSteps",
        "components/ai/ProgramWayOut.tsx#ProgramWayOut",
      ],
    },
  },
} satisfies Meta;
export default meta;

const THIS_MAC = "machine_1";
const here = (machineId: string, connection = "online"): DesktopApp => ({
  status: { orgs: [{ orgId: ORG_ID, machineId, connection }] },
});

/** Ada works on the MacBook the app runs on, its browser switched off there. */
const adaOnThisMac =
  (machine: Partial<Machine> = {}) =>
  async (api: ApiClient) => {
    const mac = fakeMachinesOf.get(api)?.pair({
      id: THIS_MAC,
      name: "MacBook",
      os: "darwin",
      access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: false } },
      ...machine,
    });
    if (mac) await api.sandbox.setTarget(ORG_ID, ADA_ID, mac.id);
  };
const agent = `/org/${ORG_ID}/agents/${ADA_ID}`;

/** Ada may browse websites. */
const browses = (s: FakeState) => {
  s.scopes[ADA_ID] = [...(s.scopes[ADA_ID] ?? []), { connectionId: null, scope: "browser:use" }];
  return s;
};

/** The device page of this very Mac: folders and tools are granted in This Mac's settings, one click away. */
export const DevicePage: StoryObj = screen(`/org/${ORG_ID}/settings/devices/${MAC}`, {
  state: () => acmeState(),
  prepare: (api) => {
    fakeDevicesOf.get(api)?.set(acmeDevices(NOW));
    fakeMachinesOf.get(api)?.pair({ id: MAC, name: "Sam's MacBook Pro", os: "darwin", canManage: true });
  },
  desktop: here(MAC),
});
DevicePage.name = "This Mac's device page";

/** Connect a device: this Mac first, in one click. */
export const ConnectThisMac: StoryObj = screen(`/org/${ORG_ID}/settings/devices`, {
  state: () => acmeState(),
  prepare: (api) => {
    fakeDevicesOf.get(api)?.set(acmeDevices(NOW));
  },
  desktop: {},
  play: async () => {
    await press("Connect a device");
    await dialogOpen("Connect a device");
  },
});
ConnectThisMac.name = "Connect a device with this Mac first";

/** Connecting Orca from the store, on a Mac connected already: `commands` allowed on it or not yet. */
const orcaHere = (commands: boolean, after?: () => Promise<void>): StoryObj =>
  screen(`/org/${ORG_ID}/settings/connectors?apps=store&app=coding:orca`, {
    state: () => acmeState(),
    prepare: (api) => {
      const list = acmeDevices(NOW);
      const mac = list.devices.find((d) => d.id === MAC);
      if (mac) mac.commandsAllowed = commands;
      fakeDevicesOf.get(api)?.set(list);
      fakeMachinesOf.get(api)?.pair({
        id: MAC,
        name: "Sam's MacBook Pro",
        os: "darwin",
        accessAllow: true,
        pairedBy: { id: SAM, name: "Sam Rivera" },
        access: { folders: [], tools: { claude: true, codex: true, commands } },
      });
    },
    desktop: here(MAC),
    play: async () => {
      await press("Connect Orca");
      await dialogOpen("Connect Orca");
      await after?.();
    },
  });
/** Its commands are off: allowed right there. */
export const OrcaNeedsCommands: StoryObj = orcaHere(false, async () => {
  await expect(
    await within(document.body).findByRole("button", { name: "Allow and connect" }, { timeout: 5000 }),
  ).toBeVisible();
});
OrcaNeedsCommands.name = "Connect Orca, commands off on this Mac";
/** Orca isn't on it. */
export const OrcaMissing: StoryObj = orcaHere(true, async () => {
  await expect(await within(document.body).findByRole("link", { name: "Get Orca" }, { timeout: 5000 })).toBeVisible();
});
OrcaMissing.name = "Connect Orca, not found on this Mac";
/** Orca was found while the dialog was open: it ends on its own. */
export const OrcaConnected: StoryObj = screen(`/org/${ORG_ID}/settings/connectors?apps=store&app=coding:orca`, {
  state: () => acmeState(),
  prepare: (api) => {
    const list = acmeDevices(NOW);
    const mac = list.devices.find((d) => d.id === MAC);
    if (mac) mac.commandsAllowed = true;
    // Orca is there from the first look after the dialog showed it missing.
    const shown = () => within(document.body).queryByRole("link", { name: "Get Orca" });
    api.devices.list = async () => {
      if (mac && shown()) mac.toolchains = { ...mac.toolchains, orca: "present" };
      return structuredClone(list);
    };
  },
  desktop: here(MAC),
  play: async () => {
    await press("Connect Orca");
    await dialogOpen("Orca is connected");
  },
});
OrcaConnected.name = "Connect Orca, connected";

/**
 * The code to paste into the browser where the person installed the extension, for when the page the app opens in their
 * browser (kept closed here) is not enough.
 */
export const ConnectBrowser: StoryObj = screen(`/org/${ORG_ID}/settings/devices`, {
  state: () => acmeState(),
  prepare: (api) => {
    fakeDevicesOf.get(api)?.set(acmeDevices(NOW));
  },
  desktop: {},
  play: async () => {
    await press("Connect a device");
    await press(/^Browser/);
    const { navigation } = window as unknown as { navigation?: EventTarget };
    navigation?.addEventListener("navigate", (event) => event.preventDefault(), { once: true });
    await press("Continue in the browser");
    await press("Use a code");
    await expect(await within(document.body).findByText(/acbp_/, {}, { timeout: 5000 })).toBeVisible();
    await expect(within(document.body).getByRole("link", { name: "Add to Chrome" })).toBeVisible();
  },
});
ConnectBrowser.name = "Pair a separate browser with a code";

/** Ada may browse, and the browser's switch on this Mac is off: it is turned on in This Mac's settings. */
export const AgentOnThisMac: StoryObj = screen(agent, {
  state: browses,
  prepare: async (api) => {
    await adaOnThisMac()(api);
    fakeBrowserOf.get(api)?.settings.set(ADA_ID, {
      allowedDomains: null,
      available: false,
      reason: "switched_off",
      detail: null,
      machine: { id: THIS_MAC, name: "MacBook" },
    });
  },
  desktop: here(THIS_MAC),
});
AgentOnThisMac.name = "Agent on this Mac with its browser switched off";

/** Ada thinks with Claude Code on this Mac, which went offline: reconnect it from here. */
export const AgentOnThisMacOffline: StoryObj = screen(agent, {
  prepare: async (api) => {
    await adaOnThisMac({ online: false })(api);
    await api.agents.setBrain(ORG_ID, ADA_ID, { brain: "claude_code" });
  },
  desktop: here(THIS_MAC, "offline"),
});
AgentOnThisMacOffline.name = "Agent on this Mac, offline";

/** The agent's computer settings, this Mac offline there: reconnect it from here too. */
export const ComputerSettingsOffline: StoryObj = screen(`${agent}?tab=settings&sec=computer`, {
  prepare: adaOnThisMac({ online: false }),
  desktop: here(THIS_MAC, "offline"),
  play: async () => {
    await within(document.body).findByRole("button", { name: "Reconnect" }, { timeout: 5000 });
  },
});
ComputerSettingsOffline.name = "The agent's computer settings, this Mac offline";

/** Where the agent works: this Mac offered in one click. */
export const ChangeComputer: StoryObj = screen(agent, {
  desktop: {},
  play: async () => {
    await pressRow("Computer");
    await dialogOpen();
  },
});
ChangeComputer.name = "Where the agent works, with this Mac";

/** Who thinks, with Claude Code switched off on this Mac: it is turned on in This Mac's settings. */
export const BrainToolOff: StoryObj = screen(agent, {
  prepare: async (api) => {
    await adaOnThisMac({
      access: { folders: [], tools: { claude: false, codex: true, commands: true, browser: false } },
    })(api);
    const brain = api.agents.brain;
    api.agents.brain = async (orgId, agentId) => {
      const view = await brain(orgId, agentId);
      const options = view.options.map((o) =>
        o.kind === "claude_code" ? { ...o, available: false, reason: "tool_off" as const } : o,
      );
      return { ...view, computer: { machineId: THIS_MAC, name: "MacBook", online: true }, options };
    };
  },
  desktop: here(THIS_MAC),
  play: async () => {
    await pressRow("Account", "Thinks with");
    await dialogOpen();
  },
});
BrainToolOff.name = "Who thinks, a tool switched off on this Mac";

/** A browser needs a computer, and no computer is connected: this Mac is offered in one click. */
export const ChangeBrowser: StoryObj = screen(agent, {
  state: browses,
  desktop: {},
  play: async () => {
    await pressRow("Browser");
    await dialogOpen();
  },
});
ChangeBrowser.name = "The agent's browser with this Mac";

/** This Mac is offline and agents wait on it: reconnect it. */
export const Outage: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  prepare: async (api) => {
    await adaOnThisMac({ online: false })(api);
    fakeMachinesOf.get(api)?.setOutages({
      outages: [
        {
          machineId: THIS_MAC,
          name: "MacBook",
          platform: "darwin",
          offlineSince: "2026-10-14T13:20:00Z",
          agents: [{ agentId: ADA_ID, name: "Ada", brain: "claude_code", waiting: { routines: 0, conversations: 1 } }],
          waitingRuns: 1,
        },
      ],
      targets: [],
    });
  },
  desktop: here(THIS_MAC, "offline"),
});
Outage.name = "This Mac offline with work waiting";

/**
 * An invitation in the app's window: a name and a password, with no Google or GitHub under Continue as in a browser,
 * their sign-in being the browser's.
 */
export const Invitation: StoryObj = screen("/invite/inv", {
  state: { ...out(undefined, { socialProviders: { google: true, github: true } }), previews: { inv: INVITED } },
  desktop: {},
});
Invitation.name = "Invitation in the app";

/** Ada asks for a folder on this Mac: the request is answered in the app's menu bar, one click away. */
export const FolderRequest: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  state: (s) => {
    s.messages.push({
      ...inEng("m-folder-ask", { type: "agent", id: ADA_ID }, "Ada asked for the folder shop", "2026-10-14T13:43:00Z"),
      meta: {
        bodyCode: "machine_access_requested",
        bodyParams: { path: "/Users/walter/code/shop", computer: "MacBook" },
        machineAccess: { machineId: THIS_MAC, requestId: "req-folder" },
      },
    });
    return s;
  },
  prepare: adaOnThisMac(),
  desktop: here(THIS_MAC),
});
FolderRequest.name = "Folder request answered on this Mac";

let devices: FakeDevices | undefined;

/** A phone over Wi-Fi from this very Mac failed the way its Local Network permission causes: open that setting here. */
export const WifiLocalNetwork: StoryObj = screen(`/org/${ORG_ID}/settings/devices`, {
  state: () => acmeState(),
  prepare: (api) => {
    devices = fakeDevicesOf.get(api);
    devices?.set(acmeDevices(NOW));
  },
  desktop: here(MAC),
  play: async () => {
    await press("Connect a device");
    await press(/Android phone/);
    const dialog = within(await dialogOpen("Connect an Android phone"));
    await userEvent.click(await dialog.findByRole("radio", { name: "Over Wi-Fi" }, { timeout: 5000 }));
    // The pairing starts, then fails: the page reads it at its next look.
    await waitFor(
      () => {
        devices?.setPairing({ state: "failed", reason: "same_wifi" });
        expect(dialog.getByRole("button", { name: "Open Local Network" })).toBeVisible();
      },
      { timeout: 8000 },
    );
    dialog.getByRole("button", { name: "Open Local Network" }).scrollIntoView({ block: "center" });
  },
});
WifiLocalNetwork.name = "Phone over Wi-Fi failed on this Mac's Local Network";
