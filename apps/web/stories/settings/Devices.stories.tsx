import type { Meta, StoryObj } from "@storybook/react-vite";
import { NOW } from "../../test/fake-api";
import { acmeDevices } from "../../test/fixtures/devices";
import { ORG_ID } from "../app";
import { dialogOpen, press } from "../plays";
import { asMember, settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Devices",
  parameters: { covers: { route: "/org/$orgId/settings/$section", files: ["components/computer/AgentProxy.tsx"] } },
} satisfies Meta;
export default meta;

/** Settings › Devices, as the workspace's owner sees it. */
export const Devices: StoryObj = { ...settingsScreen(`/org/${ORG_ID}/settings/devices`), tags: ["long-text"] };

/** The same section for a member with no extra permissions. */
export const Member: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/devices`, { state: asMember });

/** Remove on the workspace's proxy for agents: asked first, since its address and sign-in can't be read back. */
export const RemoveProxyDialog: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/devices`, {
  prepare: (api) => {
    api.devices.list = async () => acmeDevices(NOW);
    api.agentProxies = {
      list: async () => ({ workspace: { label: "socks5://proxy.example.com:1080", hasAuth: true }, computers: {} }),
    } as unknown as NonNullable<typeof api.agentProxies>;
  },
  play: async () => {
    await press("Remove");
    await dialogOpen();
  },
});
