import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { ToolBlock, type ToolBlockItem, ToolLink } from "../src/components/ToolBlock";
import { Icon } from "../src/icons/Icon";

const logo = <Icon name="link" size={16} />;

const lines: ToolBlockItem[] = [
  {
    kind: "line",
    line: {
      key: "a",
      state: "done",
      logo,
      label: "Read the repository",
      target: "src/index.ts",
      hint: "read_file",
      time: "1.2 s",
    },
  },
  { kind: "note", key: "n", node: "Atlas found two places that need a change." },
  {
    kind: "line",
    line: {
      key: "b",
      state: "done",
      logo,
      label: "Ran the tests",
      target: "bun test",
      meta: "15 passed",
      time: "6 s",
      count: "×3",
      detail: <pre style={{ margin: 0 }}>15 passed, 0 failed</pre>,
    },
  },
  {
    kind: "line",
    line: {
      key: "c",
      state: "fail",
      logo,
      label: "Opened the pull request",
      why: "The branch has no commits yet.",
      time: "0.4 s",
    },
  },
  { kind: "line", line: { key: "d", state: "stop", logo, label: "Deploying to Acme", meta: "Stopped" } },
  { kind: "line", line: { key: "e", state: "run", logo, label: "Checking the logs…" } },
];

const meta = {
  title: "Kit/Chat/ToolBlock",
  component: ToolBlock,
  subcomponents: { ToolLink },
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 560 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    logos: [logo],
    // Done, as the app sends it: the words and the time, no mark (a mark says it still works, or how it stopped).
    head: { text: "Used 6 tools", time: "14 s" },
    items: lines,
    label: "What Atlas did",
    color: "violet",
    onToggle: fn(),
  },
} satisfies Meta<typeof ToolBlock>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = { args: { defaultOpen: true } };
export const OpenByClick: Story = {
  name: "Open by click",
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getAllByRole("button")[0] as HTMLElement);
    await expect(await within(canvasElement).findByText("Ran the tests")).toBeVisible();
  },
};
export const Working: Story = {
  args: {
    head: { text: "Checking the database…", count: "2 steps", state: "run" },
    items: lines.slice(0, 1).concat(lines.slice(-1)),
  },
};
export const WorkingOpen: Story = {
  name: "Working open",
  args: {
    defaultOpen: true,
    head: { text: "Checking the database…", count: "2 steps", state: "run" },
    items: lines.slice(0, 1).concat(lines.slice(-1)),
  },
};
export const Failed: Story = {
  args: {
    head: { text: "Used 2 tools", time: "3 s" },
    defaultOpen: true,
    items: [lines[0], lines[3]] as ToolBlockItem[],
  },
};
export const Stopped: Story = {
  args: { head: { text: "Stopped", state: "stop" }, defaultOpen: true, items: [lines[4]] as ToolBlockItem[] },
};
export const NoLogos: Story = { name: "No logos", args: { logos: [] } };
export const OneCall: Story = {
  name: "One call",
  args: {
    one: true,
    items: [
      { kind: "note", key: "n", node: "Created the routine you asked for." },
      {
        kind: "line",
        line: {
          key: "r",
          state: "done",
          logo,
          label: "Created a routine",
          target: "Every Monday at 9 am",
          time: "0.8 s",
          detail: <p style={{ margin: 0 }}>Lodi will post the weekly report.</p>,
        },
      },
    ],
  },
};
export const OneCallRunning: Story = {
  name: "One call running",
  args: {
    one: true,
    items: [
      { kind: "line", line: { key: "r", state: "run", logo, label: "Creating a routine…", target: "weekly-report" } },
    ],
  },
};
export const LongText: Story = {
  name: "Long text",
  args: {
    defaultOpen: true,
    head: {
      text: "Used a great many tools to read every file of the Acme monorepo and all of its pull requests",
      time: "1 h 2 min",
    },
    items: [
      {
        kind: "line",
        line: {
          key: "l",
          state: "done",
          logo,
          label: "Read a file with an extremely long name that goes past the edge of the block",
          target:
            "packages/very/deeply/nested/directory/with/a/path/that/never/stops/averyveryverylongfilename.test.tsx",
          hint: "read_file_with_a_very_long_tool_name",
          meta: "+1,284 −9,001",
          time: "12 min",
          why: "The file is larger than the limit of 1 MB and could not be opened, so Atlas tried again twice.",
        },
      },
    ],
  },
};
/** In a narrow card (a phone, a thread beside the conversation) what a call came to drops under its words. */
export const LongTextNarrow: Story = {
  ...LongText,
  name: "Long text, narrow",
  decorators: [
    (Story) => (
      <div style={{ width: 340, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
};
export const Link: Story = {
  render: () => (
    <ToolLink
      logo={logo}
      label="Started a code session"
      target="https://example.com/sessions/42"
      action="See on Screen"
      onClick={fn()}
    />
  ),
};
export const LinkLong: Story = {
  name: "Link long",
  render: () => (
    <ToolLink
      logo={logo}
      label="Started a code session on the shared computer of the Acme team"
      target={`https://example.com/sessions/${"averylongunbrokensegment".repeat(5)}`}
      action="See on Screen"
      onClick={fn()}
    />
  ),
};
