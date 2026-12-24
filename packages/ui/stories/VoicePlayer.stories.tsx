import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { VoicePlayer, type VoicePlayerLabels } from "../src/components/VoicePlayer";

const labels: VoicePlayerLabels = {
  play: "Play",
  pause: "Pause",
  seek: "Position",
  speed: (s) => `Speed ${s}`,
  expired: "No longer available",
  cantPlay: "The audio could not be played.",
  retry: "Try again",
  more: "See more",
  less: "Show less",
};

const peaks = Array.from({ length: 48 }, (_, i) => 0.15 + 0.8 * Math.abs(Math.sin(i * 0.7) * Math.cos(i * 0.23)));

const meta = {
  title: "Kit/Media/VoicePlayer",
  component: VoicePlayer,
  parameters: { layout: "padded" },
  args: { src: "/voice/ada.ogg", peaks, durationMs: 12_000, labels },
  decorators: [
    (Story) => (
      <div style={{ width: 340, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof VoicePlayer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
/** What it says, whole under the wave: nothing to open. */
export const WithWords: Story = {
  name: "With words",
  args: { words: "Hi Walter, the plan is ready. I will send it over before lunch." },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/the plan is ready/)).toBeVisible();
  },
};
export const FasterSpeed: Story = { name: "Speed 1.5x", args: { speed: 1.5 } };
export const WithNote: Story = { name: "With a note", args: { note: "Sends as soon as the connection is back" } };
export const Expired: Story = { args: { expired: true } };
export const ExpiredWithWords: Story = {
  name: "Expired, with words",
  args: { expired: true, words: "Hi Walter, the plan is ready." },
};
export const Long: Story = { name: "Long recording", args: { durationMs: 3_725_000 } };
export const LongWords: Story = {
  name: "Long words",
  args: {
    words:
      "Hi Walter, here is everything I found about the Acme migration, in the order that I found it, with every caveat I could think of before the meeting on Thursday afternoon with João and the rest of the team.",
    note: "A note that is long enough to wrap onto a second line under the player",
  },
};
