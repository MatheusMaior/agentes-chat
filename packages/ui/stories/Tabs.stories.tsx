import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { TabPanel, Tabs } from "../src/components/Tabs";

/** The column a page or a dialog holds its tabs in: the panel stands the column's gap under the strip. */
const column =
  (width?: number, minHeight?: number): Decorator =>
  (Story) => (
    <div style={{ display: "grid", gap: 16, width, maxWidth: "calc(100vw - 32px)", minHeight, alignContent: "start" }}>
      <Story />
    </div>
  );

const meta = {
  title: "Kit/Navigation/Tabs",
  component: Tabs,
  subcomponents: { TabPanel },
  decorators: [column()],
  args: {
    label: "Agent settings",
    value: "profile",
    onValueChange: fn(),
    items: [
      { value: "profile", label: "Profile" },
      { value: "tools", label: "Tools", count: 4 },
      { value: "memory", label: "Memory" },
      { value: "usage", label: "Usage" },
    ],
    children: (
      <>
        <TabPanel value="profile">Ada answers questions about the Acme roadmap.</TabPanel>
        <TabPanel value="tools">GitHub, Linear and the shared drive.</TabPanel>
        <TabPanel value="memory">Nothing remembered yet.</TabPanel>
        <TabPanel value="usage">US$ 12.40 this month.</TabPanel>
      </>
    ),
  },
} satisfies Meta<typeof Tabs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Line: Story = {};
export const Segmented: Story = { args: { variant: "segmented" } };
export const OtherChosen: Story = { name: "Other tab chosen", args: { value: "tools" } };
export const Narrow: Story = { decorators: [column(240)] };
export const SegmentedOther: Story = {
  name: "Segmented, other tab chosen",
  args: { variant: "segmented", value: "memory" },
};
export const ManyTabs: Story = {
  name: "Many tabs scroll sideways",
  args: {
    value: "audit",
    items: [
      { value: "profile", label: "Profile" },
      { value: "tools", label: "Tools", count: 4 },
      { value: "memory", label: "Memory" },
      { value: "usage", label: "Usage" },
      { value: "routines", label: "Routines", count: 12 },
      { value: "approvals", label: "Approvals" },
      { value: "audit", label: "An audit log with a very long name" },
    ],
  },
  decorators: [column(360)],
};
/** A strip with More never slides: what doesn't fit goes in the menu, the chosen tab (one of the menu's) stays whole. */
export const WithMore: Story = {
  name: "With More, in a narrow box",
  args: {
    value: "settings",
    more: {
      label: "More",
      items: [
        { value: "files", label: "Files" },
        { value: "settings", label: "Settings" },
      ],
    },
  },
  decorators: [column(280, 240)],
};
export const WithMoreOpen: Story = {
  ...WithMore,
  name: "With More open: the tabs that didn't fit, then its own",
  play: async () => {
    const body = within(document.body);
    await userEvent.click(await body.findByRole("button", { name: "More" }));
    await expect(await body.findByRole("menu", { name: "More" })).toBeVisible();
  },
};
/** The panel takes the height left under the strip, so what stands at its foot stays there. */
export const FillingPanel: Story = {
  name: "A panel that fills its box",
  args: {
    children: (
      <TabPanel value="profile" fill>
        <div style={{ flex: "1 1 auto" }}>Ada answers questions about the Acme roadmap.</div>
        <div>Always at the foot.</div>
      </TabPanel>
    ),
  },
  decorators: [
    (Story) => (
      <div style={{ display: "flex", flexDirection: "column", gap: 16, height: 320, width: "min(480px, 100%)" }}>
        <Story />
      </div>
    ),
  ],
};
