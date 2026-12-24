import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { CustomBody, CustomButtons } from "../src/widgets/CustomBody";
import type { CustomWidgetSpec } from "../src/widgets/custom";
import { WidgetCard } from "../src/widgets/WidgetCard";
import { agent, DAYS, DUTY, face, HEALTH, LAUNCH, RELEASE, SIGNUPS, WORDS } from "./widget-samples";

const meta = {
  title: "Kit/Widgets/CustomWidget",
  component: WidgetCard,
  subcomponents: { CustomBody, CustomButtons },
  parameters: { layout: "centered" },
  args: {
    title: "Days without an incident",
    spec: DAYS,
    status: "ok",
    color: "sky",
    size: { w: 2, h: 2 },
    locale: "en",
    agent,
    when: "54 min ago",
    words: WORDS,
    custom: { press: fn(), go: fn(), face: (action) => ("ask" in action ? face : null) },
  },
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof WidgetCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A number a button sets back to zero. */
export const Counter: Story = {};

/** A countdown that ticks by itself, an address and a question for its agent. */
export const Countdown: Story = {
  args: { title: "Launch", spec: LAUNCH, look: { ground: "night", voice: "mono", texture: "plain" } },
};

/** A checklist with who each item is for, ticked in place. */
export const Checklist: Story = {
  args: {
    title: "Release 2.4",
    spec: RELEASE,
    size: { w: 2, h: 3 },
    look: { ground: "leaf", voice: "sans", texture: "plain" },
  },
};

/** One name picked at random from a list. */
export const Picker: Story = {
  args: { title: "Lunch duty", spec: DUTY, look: { ground: "clay", voice: "display", texture: "dots" } },
};

/** Dots, stars and a list with its tones, in the standard look. */
export const Mixed: Story = { args: { title: "Health", spec: HEALTH, size: { w: 2, h: 3 } } };

/** Bars and a line under a number, with a place of the app to go to. */
export const Charts: Story = {
  args: {
    title: "Sign-ups this week",
    spec: SIGNUPS,
    size: { w: 4, h: 3 },
    look: { ground: "lime", voice: "dots", texture: "plain" },
  },
  decorators: [
    (Story) => (
      <div style={{ width: 480, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
};

/** A change on its way: its buttons and ticks wait for it. */
export const Pending: Story = {
  args: { title: "Release 2.4", spec: RELEASE, custom: { press: fn(), go: fn(), pending: true } },
};

/** Where nothing carries its buttons out (a preview): they show, and wait. */
export const Preview: Story = { args: { custom: undefined } };

const LONG: CustomWidgetSpec = {
  kind: "custom",
  parts: [
    { type: "word", text: "Supercalifragilistic" },
    { type: "number", value: 123456789012, prefix: "US$", unit: "in the pipeline" },
    {
      type: "caption",
      text: "A caption that goes on and on about the Acme quarterly numbers until it has to wrap over several lines",
    },
    { type: "progress", value: 97, max: 100 },
    {
      type: "people",
      names: ["Ana Souza", "João Reis", "Walter Lima", "Marina Costa", "Lucas Prado", "Beatriz Nunes", "Caio Melo"],
      caption: "Seven people on it",
    },
    { type: "stars", value: 5 },
  ],
  buttons: [
    { label: "A very long label too", primary: true, action: { add: { n: 1 } } },
    { label: "Another long label", action: { go: "inbox" } },
  ],
  data: { n: 1 },
};

export const WorstCase: Story = {
  name: "Worst case",
  args: { title: "A custom widget title that is far too long for its card", spec: LONG, size: { w: 2, h: 4 } },
};
