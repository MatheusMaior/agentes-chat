import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChatGif } from "../src/components/ChatGif";

const svg = (fill: string, text: string, w: number, h: number) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${fill}"/><text x="50%" y="50%" fill="white" font-size="28" text-anchor="middle" dominant-baseline="middle">${text}</text></svg>`,
  )}`;

const meta = {
  title: "Kit/Chat/ChatGif",
  component: ChatGif,
  parameters: { layout: "centered" },
  args: {
    src: svg("#5b6ee1", "dancing cat", 320, 180),
    still: svg("#5b6ee1", "still", 320, 180),
    width: 320,
    height: 180,
    label: "GIF: dancing cat",
    title: "Dancing cat",
    gone: "GIF no longer available",
    mark: "GIF",
    source: "GIPHY",
  },
} satisfies Meta<typeof ChatGif>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Small: Story = {
  args: { src: svg("#2f9e6b", "ok", 120, 120), still: svg("#2f9e6b", "ok", 120, 120), width: 120, height: 120 },
};
export const Wide: Story = {
  args: {
    src: svg("#c2410c", "wide", 1200, 300),
    still: svg("#c2410c", "wide", 1200, 300),
    width: 1200,
    height: 300,
  },
};
export const Tall: Story = {
  args: { src: svg("#7c3aed", "tall", 200, 480), still: svg("#7c3aed", "tall", 200, 480), width: 200, height: 480 },
};
export const Failed: Story = {
  name: "File no longer loads",
  args: { src: "data:image/gif;base64,AAAA", still: "data:image/gif;base64,AAAA" },
};
export const FailedLongTitle: Story = {
  name: "File no longer loads, long title",
  args: {
    src: "data:image/gif;base64,AAAA",
    still: "data:image/gif;base64,AAAA",
    title: "An extremely long GIF title from the provider that goes on and on without any sensible end in sight",
  },
};
export const FailedNoTitle: Story = {
  name: "File no longer loads, no title",
  args: { src: "data:image/gif;base64,AAAA", still: "data:image/gif;base64,AAAA", title: undefined },
};
