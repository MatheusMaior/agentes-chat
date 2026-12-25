import type { Meta, StoryObj } from "@storybook/react-vite";
import { ORG_ID } from "../app";
import { dialogOpen, press } from "../plays";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Voice",
  parameters: { covers: { route: "/org/$orgId/settings/$section", files: ["components/VoiceSettings.tsx"] } },
} satisfies Meta;
export default meta;

/** Settings › Voice, which only a self-hosted server has, as the workspace's owner sees it. */
export const Voice: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/voice`, { state: { edition: "selfhost" } }),
  tags: ["long-text"],
};

/** Remove on a saved key: asked first, since what is saved can't be read back. */
export const RemoveKeyDialog: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/voice`, {
  state: (s) => ({
    ...s,
    edition: "selfhost",
    speechKey: { provider: "openai", hint: "9z9z", state: "ok", envProviders: [] },
  }),
  play: async () => {
    await press("Delete");
    await dialogOpen();
  },
});
