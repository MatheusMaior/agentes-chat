import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { setSoundGroupOn, setSoundVolume } from "@/lib/sounds";
import { withChatPrefs } from "../../test/fake-api";
import { ORG_ID } from "../app";
import { press } from "../plays";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Appearance",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: ["components/AppearanceSettings.tsx", "components/ChatLookSettings.tsx"],
    },
  },
} satisfies Meta;
export default meta;

/**
 * Settings › Appearance: this device's theme, icon and sounds, then how conversations look (channels and DMs side by
 * side as they are now, one control per choice), then the sidebar's list.
 */
export const Appearance: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/appearance`);

/** Bubbles in both kinds, Strong in the DMs and the biggest text: each kind's tone row under its style, nested. */
export const BubblesEverywhere: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/appearance`, {
  state: (s) => withChatPrefs(s, { channelStyle: "bubbles", dmStyle: "bubbles", dmTone: "strong", textSize: "xl" }),
});
BubblesEverywhere.name = "Bubbles everywhere, the biggest text";

/** Compact channels and comfortable DMs, every message in full, opening at the newest. */
export const CompactChannels: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/appearance`, {
  state: (s) =>
    withChatPrefs(s, { channelStyle: "compact", dmStyle: "comfortable", fullMessages: true, openAt: "latest" }),
});
CompactChannels.name = "Compact channels, comfortable DMs";

/** Sounds chosen: loud, and the mic's sounds turned off. The rest of the card stays as it was. */
export const SoundsChosen: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/appearance`, {
    play: async () => {
      await press("Loud", "radio");
      await userEvent.click(
        await within(document.body).findByText("Which sounds", { selector: "summary *" }, { timeout: 5000 }),
      );
      await press("Mute and unmute", "switch");
    },
  }),
  beforeEach: () => () => {
    setSoundVolume("normal");
    setSoundGroupOn("mic", true);
  },
};
SoundsChosen.name = "Sounds: loud, mic sounds off";
