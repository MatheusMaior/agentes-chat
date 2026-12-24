import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn } from "storybook/test";
import { WidgetLookPicker } from "../src/widgets/LookPicker";
import { WIDGET_READING_LAYOUTS, type WidgetLook } from "../src/widgets/look";
import { LOOK_WORDS } from "./widget-samples";

const meta = {
  title: "Kit/Widgets/WidgetLookPicker",
  component: WidgetLookPicker,
  parameters: { layout: "centered" },
  args: { look: null, color: "sky", words: LOOK_WORDS, onChange: fn() },
  decorators: [
    (Story) => (
      <div style={{ width: 400, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
  // Each choice shows at once, as in the widget's panel.
  render: function Render(args) {
    const [look, setLook] = useState<WidgetLook | null>(args.look);
    return (
      <WidgetLookPicker
        {...args}
        look={look}
        onChange={(next) => {
          setLook(next);
          args.onChange(next);
        }}
      />
    );
  },
} satisfies Meta<typeof WidgetLookPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The standard look: no type or texture to pick. */
export const Standard: Story = {};

/** A ground picked, with its type and its texture. */
export const Ground: Story = { args: { look: { ground: "sun", voice: "display", texture: "dots" } } };

/** A single reading offers layouts even before the person picks a ground. */
export const ReadingLayouts: Story = {
  args: {
    layouts: WIDGET_READING_LAYOUTS,
    look: { ground: "night", layout: "score", voice: "display", texture: "plain" },
  },
};
export const StandardReading: Story = { args: { layouts: WIDGET_READING_LAYOUTS } };

/** Shown, not changed: a change on its way. */
export const Disabled: Story = { args: { look: { ground: "night", voice: "mono", texture: "plain" }, disabled: true } };
