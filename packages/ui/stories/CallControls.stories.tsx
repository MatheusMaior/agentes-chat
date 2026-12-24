import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { CallControls, type CallControlsWords } from "../src/components/CallControls";

const words: CallControlsWords = {
  mute: "Mute",
  cameraOff: "Turn off camera",
  share: "Share your screen",
  captions: "Captions",
  hand: "Raise your hand",
  record: "Record",
  stopRecording: "Stop recording",
  invite: "Invite an agent",
  leave: "Leave",
};

const meta = {
  title: "Kit/Calls/CallControls",
  component: CallControls,
  parameters: { layout: "padded" },
  args: {
    words,
    muted: false,
    onMute: fn(),
    cameraOff: true,
    onCamera: fn(),
    sharing: false,
    onShare: fn(),
    captions: true,
    onCaptions: fn(),
    recording: "off",
    onRecord: fn(),
    onInvite: fn(),
    onLeave: fn(),
    start: "12:14",
  },
  decorators: [
    (Story) => (
      <div style={{ width: 900, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CallControls>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement, args }) => {
    const bar = within(canvasElement);
    await userEvent.click(bar.getByRole("button", { name: "Mute" }));
    await expect(args.onMute).toHaveBeenCalled();
  },
};
export const MutedCameraOn: Story = { name: "Muted, camera on", args: { muted: true, cameraOff: false } };
export const Connecting: Story = {
  args: { connecting: true },
  play: async ({ canvasElement, args }) => {
    const bar = within(canvasElement);
    await expect(bar.getByRole("button", { name: "Mute" })).toBeDisabled();
    await userEvent.click(bar.getByRole("button", { name: "Leave" }));
    await expect(args.onLeave).toHaveBeenCalled();
  },
};
export const Sharing: Story = { args: { sharing: true, captions: false } };
export const NoAgentInTheCall: Story = {
  name: "No agent in the call",
  args: { onCaptions: undefined, captions: undefined },
};
export const HandRaised: Story = { name: "Hand raised", args: { hand: true, onHand: fn() } };
export const Recording: Story = { args: { recording: "on" } };
export const RecordingStarting: Story = { name: "Recording, starting", args: { recording: "starting" } };
export const Mini: Story = {
  name: "Mini window",
  args: {
    size: "sm",
    start: undefined,
    onShare: undefined,
    onCaptions: undefined,
    onRecord: undefined,
    onInvite: undefined,
  },
  decorators: [
    (Story) => (
      <div style={{ width: 320 }}>
        <Story />
      </div>
    ),
  ],
};
export const Narrow: Story = {
  name: "Narrow, 320",
  decorators: [
    (Story) => (
      <div style={{ width: 320 }}>
        <Story />
      </div>
    ),
  ],
};
