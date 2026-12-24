import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Button } from "../src/components/Button";
import { EmojiPicker, type EmojiPickerLabels, EmojiPickerPopover } from "../src/components/EmojiPicker";

const labels: EmojiPickerLabels = {
  dialog: "Emojis",
  search: "Search emoji",
  clearSearch: "Clear search",
  recent: "Recently used",
  results: "Results",
  categories: {
    smileys: "Smileys",
    people: "People and gestures",
    nature: "Nature",
    food: "Food and drink",
    activities: "Activities",
    travel: "Travel and places",
    objects: "Objects",
    symbols: "Symbols",
  },
};

// Fixed recents, set before the picker mounts (it reads them once).
const seedRecent = (emojis: string[]) => {
  globalThis.localStorage?.setItem("agentes:emoji-recent", JSON.stringify(emojis));
  globalThis.localStorage?.removeItem("agentes:picker-tab");
};

const meta = {
  title: "Kit/Overlays/EmojiPicker",
  component: EmojiPicker,
  subcomponents: { EmojiPickerPopover },
  parameters: { layout: "centered" },
  args: { labels, onPick: fn(), autoFocus: false },
  loaders: [async () => seedRecent([])],
} satisfies Meta<typeof EmojiPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

// The app shows the picker only in its popover, 314 px inside (`.ac-emoji-popover`). Left to its content, a search
// with no results would be only as wide as its field.
const popoverWidth: Story["decorators"] = [
  (Story) => (
    <div style={{ width: 314, maxWidth: "calc(100vw - 48px)" }}>
      <Story />
    </div>
  ),
];

export const Default: Story = { decorators: popoverWidth };
export const WithRecent: Story = {
  name: "With recently used",
  loaders: [async () => seedRecent(["🎉", "👍", "🚀", "❤️", "😂"])],
  decorators: popoverWidth,
};
export const Searching: Story = {
  decorators: popoverWidth,
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("searchbox"), "heart");
    await expect(await within(canvasElement).findByText("Results")).toBeVisible();
  },
};
export const NoResults: Story = {
  name: "No results",
  decorators: popoverWidth,
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("searchbox"), "zzzzqqqq");
    await expect(await within(canvasElement).findByText(/^Nothing found for/)).toBeVisible();
  },
};

const trigger = <Button>React</Button>;
const popover = (open = true) => ({
  render: (args: { labels: EmojiPickerLabels; onPick: (e: string) => void }) => (
    <div style={{ minHeight: 460, minWidth: "min(360px, 100vw - 32px)", paddingTop: 420 }}>
      <EmojiPickerPopover
        trigger={trigger}
        labels={args.labels}
        onPick={args.onPick}
        open={open}
        side="top"
        align="start"
      />
    </div>
  ),
});

export const InPopover: Story = { name: "In a popover", ...popover() };
export const PopoverClosed: Story = { name: "Popover closed", ...popover(false) };
export const PopoverWithTabs: Story = {
  name: "Popover with extra tabs",
  render: (args) => (
    <div style={{ minHeight: 460, minWidth: "min(360px, 100vw - 32px)", paddingTop: 420 }}>
      <EmojiPickerPopover
        trigger={trigger}
        labels={args.labels}
        onPick={args.onPick}
        open
        side="top"
        align="start"
        tabLabels={{ dialog: "Emojis, GIFs and stickers", tabs: "Picker sections" }}
        tabs={[
          { id: "gifs", label: "GIFs", render: () => <p style={{ padding: 16 }}>GIFs for Acme go here.</p> },
          { id: "stickers", label: "Stickers", render: () => <p style={{ padding: 16 }}>Stickers go here.</p> },
        ]}
      />
    </div>
  ),
};
