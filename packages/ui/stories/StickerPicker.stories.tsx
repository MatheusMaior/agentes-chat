import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { StickerPicker, type StickerPickerLabels } from "../src/components/MediaPicker";

const moods: StickerPickerLabels["moods"] = {
  celebrate: "Celebrating",
  love: "In love",
  deal: "Deal",
  thinking: "Thinking",
  wow: "Wow",
  dizzy: "Dizzy",
  wave: "Waving",
};

const labels: StickerPickerLabels = {
  search: "Search stickers",
  clearSearch: "Clear search",
  empty: "No stickers found.",
  noAgents: "Add an agent to get its stickers.",
  moods,
  moodWords: { celebrate: "party congrats" },
  sticker: (agent, mood) => `Sticker of ${agent}: ${moods[mood]}`,
};

const agents = [
  {
    id: "ada",
    name: "Ada",
    appearance: { color: "sky", eyes: "round" },
    avatar: <Avatar size="xs" kind="agent" name="Ada" />,
  },
  {
    id: "atlas",
    name: "Atlas",
    appearance: { color: "violet", eyes: "dots", accessory: "hat" },
    avatar: <Avatar size="xs" kind="agent" name="Atlas" />,
  },
] as const;

const meta = {
  title: "Kit/Media/StickerPicker",
  component: StickerPicker,
  parameters: { layout: "centered" },
  decorators: [
    (Story) => (
      <div style={{ width: 340, maxWidth: "100%", height: 480, display: "flex", flexDirection: "column" }}>
        <Story />
      </div>
    ),
  ],
  args: { labels, agents: agents.map((a) => ({ ...a })), onPick: fn() },
} satisfies Meta<typeof StickerPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Searching: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("searchbox"), "party");
    await expect(within(canvasElement).getAllByRole("button", { name: /Celebrating/ })).toHaveLength(2);
  },
};
export const NothingFound: Story = {
  name: "Nothing found",
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("searchbox"), "zzzz");
    await expect(within(canvasElement).getByText("No stickers found.")).toBeVisible();
  },
};
export const OneAgent: Story = { name: "One agent", args: { agents: [{ ...agents[0] }] } };
export const NoAgents: Story = { name: "No agents", args: { agents: [] } };
export const Large: Story = { args: { size: 96 } };
export const LongName: Story = {
  name: "Long name",
  args: {
    agents: [
      {
        id: "long",
        name: "Maximiliano Bartholomew Featherstonehaugh of the Acme finance workspace",
        appearance: { color: "amber", eyes: "happy" },
      },
    ],
  },
};
