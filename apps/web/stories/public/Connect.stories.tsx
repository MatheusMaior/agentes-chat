import type { ApiClient, DeviceRequest } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { fakeDevicesOf, fakeMachinesOf, ORG_ID } from "../../test/fake-api";
import { screen } from "../app";
import { press } from "../plays";

const meta = {
  title: "Web/Public/Connect a computer",
  parameters: { covers: { route: "/conectar" } },
} satisfies Meta;
export default meta;

const CODE = "K7Q4ZP";
const path = `/conectar?code=${CODE}`;
const page = () => within(document.body);

/** A computer waiting for Walter to confirm its code. */
const waiting =
  (input: Partial<DeviceRequest> = {}, lends?: boolean) =>
  (api: ApiClient) => {
    fakeMachinesOf.get(api)?.addDevice(CODE, {
      name: "Walter's MacBook",
      hostname: "walter-mbp",
      approxLocation: "Lisbon, Portugal",
      ...input,
    });
    if (lends !== undefined) fakeDevicesOf.get(api)?.set({ devices: [], requests: [], lendsInternet: lends });
  };

/** The code, the computer, the warning, the workspace and its name, and the switch for helping out. */
export const CodeToConfirm: StoryObj = screen(path, { prepare: waiting() });

/** On a server that lends its internet: one more switch. */
export const LendsInternet: StoryObj = screen(path, { prepare: waiting({}, true) });

/** Connected now to another workspace: connecting it here takes it from there. */
export const MovesFromAnotherWorkspace: StoryObj = screen(path, {
  prepare: waiting({ connected: { orgId: "org-elsewhere" } }),
});

/** A computer coming back as the one it was: only "Reconnect". */
export const Reconnect: StoryObj = screen(path, {
  prepare: (api) => {
    const mac = fakeMachinesOf.get(api)?.pair({ name: "Office Mac", online: false });
    waiting({
      name: "Office Mac",
      hostname: "office-mac",
      reconnect: { machineId: mac?.id ?? "", name: "Office Mac", orgId: ORG_ID, orgName: "Acme" },
    })(api);
  },
});

/** A member who may not connect computers anywhere. */
export const NoWorkspaceToConnectTo: StoryObj = screen(path, {
  state: (s) => {
    const org = s.me?.organizations[0];
    if (org) org.permissions = ["read", "post"];
    return s;
  },
  prepare: waiting(),
});

export const Connected: StoryObj = screen(path, {
  prepare: waiting(),
  play: async () => {
    await press("Connect");
    await expect(await page().findByText("Computer connected.", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const ItWasntMe: StoryObj = screen(path, {
  prepare: waiting(),
  play: async () => {
    await press("This wasn't me");
    await expect(await page().findByText("Not connected.", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** A code the server no longer knows. */
export const CodeExpired: StoryObj = screen(path);

/** The link opened with no code in it. */
export const NoCode: StoryObj = screen("/conectar");

/** A computer with a very long name and place. */
export const LongNames: StoryObj = {
  ...screen(path, {
    prepare: waiting({
      name: "The shared build machine in the third floor meeting room by the window",
      hostname: "a-very-long-hostname-for-the-shared-build-machine.example.com",
      approxLocation: "Llanfairpwllgwyngyll, Isle of Anglesey, United Kingdom",
    }),
  }),
  tags: ["long-text"],
};
