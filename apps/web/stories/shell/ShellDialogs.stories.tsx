import type { ApiClient } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { fakeMachinesOf } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";
import { openNav } from "./shell";

const meta = {
  title: "Web/Shell/Shell dialogs",
  parameters: {
    covers: {
      route: "/org/$orgId/home",
      files: ["components/NewChannelDialog.tsx", "components/MachineOutages.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const HOME = `/org/${ORG_ID}/home`;
const page = () => within(document.body);

const newChannel = async () => {
  await openNav();
  const [add] = await page().findAllByRole("button", { name: "New channel" }, { timeout: 5000 });
  await userEvent.click(add as HTMLElement, { pointerEventsCheck: 0 });
  await userEvent.click(await page().findByRole("menuitem", { name: "New channel" }, { timeout: 5000 }));
};

/** New channel, from the + beside Channels: its name, who can join, the agents in it. */
export const NewChannel: StoryObj = screen(HOME, {
  play: async () => {
    await newChannel();
    await dialogOpen("Create channel");
  },
});

/** New channel open to some roles only: the roles to pick. */
export const NewChannelRoles: StoryObj = {
  ...screen(HOME, {
    play: async () => {
      await newChannel();
      const dialog = within(await dialogOpen("Create channel"));
      await userEvent.click(await dialog.findByRole("combobox", { name: /^Who sees it/ }, { timeout: 5000 }));
      await userEvent.click(await page().findByRole("option", { name: /^Only some roles/ }, { timeout: 5000 }));
      await dialogOpen("Roles that see the channel");
    },
  }),
  tags: ["narrow"],
};

/** The MacBook Ada and Atlas think on went offline, a Linux box online to move them to. */
const outage = (api: ApiClient) =>
  fakeMachinesOf.get(api)?.setOutages({
    outages: [
      {
        machineId: "m-mac",
        name: "Walter's MacBook",
        platform: "darwin",
        offlineSince: new Date(NOW.getTime() - 12 * 60_000).toISOString(),
        agents: [
          { agentId: ADA_ID, name: "Ada", brain: "claude_code", waiting: { routines: 1, conversations: 2 } },
          { agentId: ATLAS_ID, name: "Atlas", brain: "codex", waiting: { routines: 0, conversations: 1 } },
        ],
        waitingRuns: 3,
      },
    ],
    targets: [
      {
        kind: "machine",
        machineId: "m-linux",
        name: "Build box",
        platform: "linux",
        online: true,
        brains: ["claude_code", "codex"],
        reasonOff: null,
      },
      {
        kind: "machine",
        machineId: "m-imac",
        name: "Office iMac",
        platform: "darwin",
        online: false,
        brains: ["claude_code"],
        reasonOff: "offline",
      },
    ],
  });

/** A computer agents think on is offline: the notice on top of the work area. */
export const ComputerOffline: StoryObj = {
  ...screen(HOME, { prepare: outage }),
  tags: ["long-text", "narrow"],
};

/** Switch computer, from that notice: where the waiting agents go now. */
export const SwitchComputer: StoryObj = {
  ...screen(HOME, {
    prepare: outage,
    play: async () => {
      await press("Switch computer");
      await dialogOpen("Switch the computer");
    },
  }),
  tags: ["narrow"],
};
