import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ReactNode, useLayoutEffect } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { installTitleTips, TITLE_TIP_ID } from "../src/title-tips";

/**
 * The page's tip layer for every DOM `title` (`installTitleTips`), mounted with the story and gone with it: before the
 * story's play hovers its row.
 */
function Tips({ children }: { children: ReactNode }) {
  useLayoutEffect(() => installTitleTips(), []);
  return <>{children}</>;
}

/** A list row as the sidebar draws one: a face, a name and a line under it, each one line, cut with "…" short of room. */
function Row({ title, line }: { title?: string; line: string }) {
  return (
    <a href="/dm/ada" title={title} className="ac-faceline" style={{ width: 200, padding: 8, color: "inherit" }}>
      <Avatar kind="agent" name="Ada" size="md" />
      <span className="ac-captop" style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <span data-tip-whole="" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          Ada
        </span>
        <span
          data-tip-whole=""
          style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13, opacity: 0.7 }}
        >
          {line}
        </span>
      </span>
    </a>
  );
}

const meta = {
  title: "Kit/Overlays/Title tips",
  component: Row,
  parameters: { layout: "centered" },
  args: { line: "Out of plan, back Friday at 10:00" },
  decorators: [
    (Story) => (
      <Tips>
        <div style={{ padding: "64px min(160px, 10vw)" }}>
          <Story />
        </div>
      </Tips>
    ),
  ],
} satisfies Meta<typeof Row>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Hovers the row and waits for its tip (none comes for a row that says nothing). By its id: one that only says the
 * row's own words whole is hidden from screen readers, which read the words already.
 */
const hover =
  (tip: boolean): Story["play"] =>
  async ({ canvasElement }) => {
    await userEvent.hover(within(canvasElement).getByRole("link"));
    if (tip) await waitFor(() => expect(document.getElementById(TITLE_TIP_ID)).toBeVisible(), { timeout: 3000 });
  };

/** Its line cut short: the tip says that line whole, once, and nothing the row already shows. */
export const CutLine: Story = { name: "A cut line, said whole", play: hover(true) };

/** Everything on the row shows whole: no tip at all. */
export const WholeRow: Story = {
  name: "A whole row says nothing",
  args: { line: "Done" },
  play: hover(false),
};

/** A title says what the row doesn't show (where and how long it works), never what it does. */
export const WithTitle: Story = {
  name: "A title adds what the row doesn't show",
  args: { line: "Reviewing", title: "Reviewing PR #231 in #sales · 22 min" },
  play: hover(true),
};
