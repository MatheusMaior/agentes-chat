import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { GifPicker, type GifPickerLabels, type PickerGif } from "../src/components/MediaPicker";

const labels: GifPickerLabels = {
  search: "Search GIFs",
  clearSearch: "Clear search",
  categories: "Categories",
  previous: "Previous",
  next: "Next",
  trending: "Trending",
  results: "GIFs",
  loading: "Loading GIFs",
  empty: "No GIFs found. Try another word.",
  error: "Couldn't load GIFs. Check your connection.",
  retry: "Try again",
  attribution: "GIFs from Acme GIFs",
};

const tile = (id: string, hue: number, width: number, height: number, label: string): PickerGif => ({
  id,
  width,
  height,
  label,
  src: `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="hsl(${hue},60%,60%)"/></svg>`,
  )}`,
});

const gifs = [
  tile("a", 210, 480, 270, "GIF: dancing cat"),
  tile("b", 20, 480, 480, "GIF: thumbs up"),
  tile("c", 280, 360, 480, "GIF: applause"),
  tile("d", 140, 480, 300, "GIF: high five"),
  tile("e", 330, 400, 400, "GIF: confetti"),
  tile("f", 50, 480, 240, "GIF: shrug"),
];

const meta = {
  title: "Kit/Media/GifPicker",
  component: GifPicker,
  parameters: { layout: "centered" },
  decorators: [
    (Story) => (
      <div style={{ width: 340, maxWidth: "100%", height: 480, display: "flex", flexDirection: "column" }}>
        <Story />
      </div>
    ),
  ],
  args: {
    labels,
    query: "",
    onQueryChange: fn(),
    categories: [
      { id: "reactions", label: "Reactions" },
      { id: "celebrate", label: "Celebrate" },
      { id: "animals", label: "Animals" },
      { id: "work", label: "Work" },
    ],
    category: null,
    onCategoryChange: fn(),
    gifs,
    status: "ready",
    hasMore: false,
    loadingMore: false,
    onLoadMore: fn(),
    onRetry: fn(),
    onPick: fn(),
  },
} satisfies Meta<typeof GifPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Trending: Story = {};
export const CategoryChosen: Story = { name: "Category chosen", args: { category: "celebrate" } };
export const Searching: Story = { args: { query: "cat" } };
export const Loading: Story = { args: { status: "loading", gifs: [] } };
export const LoadingMore: Story = { name: "Loading more", args: { hasMore: true, loadingMore: true } };
export const Stale: Story = { args: { query: "dog", stale: true } };
export const Empty: Story = { args: { query: "xyzzy", gifs: [] } };
export const Failed: Story = { name: "Error", args: { status: "error", gifs: [] } };
export const LongText: Story = {
  name: "Long text",
  args: {
    query: "averyveryveryverylongsearchwordwithnospacesatall",
    categories: [
      { id: "a", label: "Celebrating the quarterly launch of the Acme workspace" },
      { id: "b", label: "Reactions" },
    ],
    gifs: [tile("x", 200, 480, 270, "GIF: a very long accessible name for a dancing cat that goes on and on")],
    labels: { ...labels, attribution: "GIFs provided by Acme GIFs, used under the terms at example.com/terms" },
  },
};
