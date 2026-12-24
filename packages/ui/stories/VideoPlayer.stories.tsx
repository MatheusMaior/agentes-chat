import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Button } from "../src/components/Button";
import { VideoPlayer, type VideoPlayerLabels } from "../src/components/VideoPlayer";

const labels: VideoPlayerLabels = {
  play: "Play",
  pause: "Pause",
  replay: "Watch again",
  seek: "Position in the video",
  volume: "Volume",
  mute: "Mute",
  unmute: "Unmute",
  speed: (speed) => `Speed ${speed}`,
  fullscreen: "Full screen",
  exitFullscreen: "Exit full screen",
  open: "Open",
};

const meta = {
  title: "Kit/Media/VideoPlayer",
  component: VideoPlayer,
  parameters: { layout: "padded" },
  args: { src: "/acme-demo.mp4", name: "acme-demo.mp4", labels, onOpen: fn(), onFailed: fn() },
  decorators: [
    (Story) => (
      <div style={{ width: 420, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof VideoPlayer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Tile: Story = {};
export const TileUpright: Story = { name: "Tile, upright phone video", args: { ratio: 9 / 16 } };
export const TileWide: Story = { name: "Tile, ultra wide", args: { ratio: 21 / 9 } };
export const TileWithActions: Story = {
  name: "Tile with actions",
  args: { actions: <Button size="sm" variant="ghost" icon="download" iconOnly aria-label="Download" /> },
};
const viewerBox: Story["decorators"] = [
  (Story) => (
    <div style={{ width: 640, maxWidth: "100%", aspectRatio: "16 / 9" }}>
      <Story />
    </div>
  ),
];

export const Viewer: Story = { args: { variant: "viewer", onOpen: undefined }, decorators: viewerBox };
export const ViewerWithOverlay: Story = {
  name: "Viewer with a button over the picture",
  args: {
    variant: "viewer",
    onOpen: undefined,
    children: (
      <div style={{ position: "absolute", top: "var(--space-2)", left: "var(--space-2)" }}>
        <Button size="sm">Back to Acme</Button>
      </div>
    ),
  },
  decorators: viewerBox,
};
