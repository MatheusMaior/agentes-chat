import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Button } from "../src/components/Button";
import { VoiceConnection, VoiceToggle } from "../src/components/VoicePanel";

const devices = [
  { id: null, label: "System default" },
  { id: "mic-1", label: "MacBook Pro Microphone" },
  { id: "mic-2", label: "External USB Microphone with a very long name" },
];

const meta = {
  title: "Kit/Calls/VoicePanel",
  component: VoiceConnection,
  subcomponents: { VoiceToggle },
  parameters: { layout: "padded" },
  args: {
    label: "In the call",
    state: "connected",
    stateText: "Connected",
    quality: "good",
    qualityText: "Good connection, 42 ms round trip",
    place: "eng",
    placeLabel: "Open the call",
    onPlace: fn(),
    leaveLabel: "Leave",
    onLeave: fn(),
  },
  render: (args) => (
    <div style={{ width: 296, display: "grid", gap: 8 }}>
      <VoiceConnection {...args} card>
        <Button size="sm" variant="ghost" iconOnly icon="cameraOff" aria-label="Camera" aria-pressed={false} />
        <Button size="sm" variant="ghost" iconOnly icon="screenShare" aria-label="Share your screen" />
      </VoiceConnection>
      <div style={{ display: "flex", gap: 2 }}>
        <VoiceToggle
          icon="mic"
          offIcon="micOff"
          off={args.state === "reconnecting"}
          label="Mute"
          onToggle={fn()}
          moreLabel="Microphone options"
          heading="Input device"
          devices={devices}
          device={null}
          onDevice={fn()}
        />
        <VoiceToggle
          icon="headphones"
          offIcon="headphonesOff"
          off={false}
          label="Mute what you hear"
          onToggle={fn()}
          moreLabel="Sound options"
          heading="Output device"
          devices={devices.slice(0, 1)}
          device={null}
          onDevice={fn()}
          note="This browser plays calls through the computer's own speaker."
        />
      </div>
    </div>
  ),
} satisfies Meta<typeof VoiceConnection>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Connected: Story = {
  play: async ({ canvasElement, args }) => {
    const panel = within(canvasElement);
    await userEvent.click(panel.getByRole("button", { name: "eng" }));
    await expect(args.onPlace).toHaveBeenCalled();
  },
};
export const Connecting: Story = { args: { state: "connecting", stateText: "Connecting…", quality: null } };
export const Reconnecting: Story = {
  name: "Reconnecting, microphone off",
  args: { state: "reconnecting", stateText: "Reconnecting…", quality: null },
};
export const Slow: Story = { args: { quality: "fair", qualityText: "Slow connection, 220 ms round trip" } };
export const Poor: Story = { args: { quality: "poor", qualityText: "Poor connection, 480 ms round trip" } };
export const LongPlace: Story = {
  name: "Long place",
  args: { place: "engineering-platform-reliability-and-incident-review" },
};
export const Devices: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Microphone options" }));
  },
};
