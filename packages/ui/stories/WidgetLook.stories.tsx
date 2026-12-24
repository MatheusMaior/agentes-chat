import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { WIDGET_GROUNDS, WIDGET_VOICES, type WidgetLook } from "../src/widgets/look";
import { BOARD_GAP, BOARD_ROW, type KpiWidgetSpec } from "../src/widgets/spec";
import { WidgetCard } from "../src/widgets/WidgetCard";
import { agent, DAYS, LAUNCH, LOOK_WORDS, WORDS } from "./widget-samples";

const SUN: WidgetLook = { ground: "sun", voice: "display", texture: "plain" };

const KPI: KpiWidgetSpec = {
  kind: "kpi",
  value: 18420,
  prefix: "$",
  delta: { text: "+12%", up: true },
  note: "Up on the same day last week.",
  spark: [12, 14, 13, 18, 16, 21, 24, 22, 27],
  sparkLabels: ["Oct 6", "Oct 7", "Oct 8", "Oct 9", "Oct 10", "Oct 11", "Oct 12", "Oct 13", "Oct 14"],
};

const press = { press: fn(), go: fn() };

const meta = {
  title: "Kit/Widgets/WidgetLook",
  component: WidgetCard,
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
    look: SUN,
    custom: press,
  },
  decorators: [
    (Story, { parameters }) => (
      <div style={{ width: parameters.width ?? 280, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof WidgetCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Alone (its panel, a reply), a widget always shows its look. */
export const InItsLook: Story = { name: "In its look" };

/** The clock at a narrow width with its agent beside it. */
export const Launch: Story = {
  name: "Countdown in the panel",
  args: {
    title: "Acme 2.0",
    spec: LAUNCH,
    inPanel: true,
    look: { ground: "night", voice: "display", texture: "dots" },
  },
};

export const Scoreboard: Story = {
  args: {
    title: "Tickets resolved",
    inPanel: true,
    spec: { kind: "kpi", value: 128, delta: { text: "+12%", up: true }, note: "The queue is clear." },
    look: { ground: "lime", layout: "score", voice: "mono", texture: "plain" },
  },
};
export const PairedScore: Story = {
  args: {
    title: "Inbox today",
    inPanel: true,
    spec: {
      kind: "stats",
      items: [
        { label: "Resolved", value: 28 },
        { label: "Open", value: 4 },
      ],
      note: "I took the last four.",
    },
    look: { ground: "lime", layout: "score", voice: "mono", texture: "plain" },
  },
};
/** The separator stays with its number. Both readings share a type size and a thin fold. */
export const GroupedScore: Story = {
  args: {
    ...PairedScore.args,
    title: "Atendimento",
    locale: "pt-BR",
    spec: {
      kind: "stats",
      items: [
        { label: "Resolvidos", value: 1280 },
        { label: "Abertos", value: 12 },
      ],
      note: "Cuidei dos últimos quatro.",
    },
  },
};
/** Keep the middle row of dots distinct from the hinge, even on a narrow card. */
export const DottedScore: Story = {
  parameters: { width: 242 },
  args: {
    ...PairedScore.args,
    look: { ground: "lime", layout: "score", voice: "dots", texture: "plain" },
  },
};
/** Currency and grouping marks share one flap with the reading. */
export const Amount: Story = {
  parameters: { width: 284 },
  args: {
    title: "Receita",
    locale: "pt-BR",
    inPanel: true,
    spec: { kind: "kpi", value: 12686532, prefix: "R$", note: "Fechamos o trimestre." },
    look: { ground: "sea", layout: "score", voice: "dots", texture: "plain" },
  },
};
/** The two values and their labels in a small square slot. */
export const Match: Story = {
  parameters: { width: 202 },
  args: {
    title: "Matches",
    inPanel: true,
    spec: {
      kind: "stats",
      items: [
        { label: "Wins", value: 4 },
        { label: "Losses", value: 2 },
      ],
      note: "67% won",
    },
    look: { ground: "lime", layout: "score", voice: "mono", texture: "plain" },
  },
};
export const LongLabels: Story = {
  parameters: { width: 260 },
  args: {
    title: "Atendimento",
    inPanel: true,
    locale: "pt-BR",
    spec: {
      kind: "stats",
      items: [
        { label: "Resolvidos hoje", value: 28 },
        { label: "Em atendimento", value: 4 },
      ],
      note: "Eu cuido dos últimos quatro.",
    },
    look: { ground: "lime", layout: "score", voice: "mono", texture: "plain" },
  },
};
export const NewSignups: Story = {
  args: {
    title: "New signups",
    inPanel: true,
    spec: { kind: "kpi", value: 128, delta: { text: "+12%", up: true }, note: "Best day this month!" },
    look: { ground: "sun", layout: "agent", voice: "display", texture: "plain" },
  },
};
export const LongReading: Story = {
  parameters: { width: 308 },
  args: {
    title: "Pedidos confirmados esta semana",
    spec: {
      kind: "kpi",
      value: 128430,
      prefix: "R$",
      delta: { text: "+12%", up: true },
      note: "Já conferi os pedidos de ontem. Faltam só os de hoje.",
    },
    locale: "pt-BR",
    look: { ground: "sea", layout: "agent", voice: "sans", texture: "plain" },
  },
};
export const Simple: Story = { args: { ...Launch.args, look: { ...SUN, layout: "simple" } } };
export const SplitClock: Story = { args: { ...Launch.args, look: { ...SUN, layout: "score" } } };

/** The same reading in a fixed-height reply, including the agent's words and both actions. */
export const LaunchReply: Story = {
  name: "Countdown in a narrow reply",
  args: {
    ...Launch.args,
    inPanel: false,
    className: "wg--reply",
    board: { seeMore: "See more", hidden: (count) => `${count} more` },
    onOpen: fn(),
  },
};

/** On a board it rests in the standard card, with the button plated. */
export const AtRest: Story = { name: "At rest on a board", args: { boardMode: "clean", onOpen: fn() } };

/** The actual height of two board rows, including the gap between them. */
const onBoard = {
  boardMode: "clean" as const,
  inPanel: false,
  board: { seeMore: "See more", hidden: (count: number) => `${count} more` },
  style: { height: BOARD_ROW * 2 + BOARD_GAP },
  onOpen: fn(),
};

export const BoardPair: Story = {
  parameters: { width: 218 },
  args: { ...PairedScore.args, ...onBoard },
};

export const ColorfulBoardPair: Story = {
  parameters: { width: 218 },
  args: { ...PairedScore.args, ...onBoard, boardMode: "colorful" },
};

/** Without a fixed row height the numbers and their labels give the card its height. */
export const AutoHeightBoardPair: Story = {
  parameters: { width: 218 },
  args: { ...PairedScore.args, inPanel: false, boardMode: "colorful" },
};

export const ColorfulBoardNumber: Story = {
  parameters: { width: 218 },
  args: {
    ...onBoard,
    title: "Signups",
    spec: { kind: "kpi", value: 128, delta: { text: "+12%", up: true }, note: "Our best day this month." },
    look: { ground: "lime", voice: "mono", texture: "plain", layout: "score" },
    boardMode: "colorful",
  },
};

export const BoardPairStandard: Story = {
  name: "Grouped values without a saved look",
  parameters: { width: 218 },
  args: { ...GroupedScore.args, ...onBoard, look: null },
};

export const BoardPairLongLabels: Story = {
  parameters: { width: 198 },
  args: { ...LongLabels.args, ...onBoard },
};

export const BoardFourReadings: Story = {
  parameters: { width: 198 },
  args: {
    ...onBoard,
    title: "Inbox today",
    look: null,
    spec: {
      kind: "stats",
      items: [
        { label: "Resolved", value: 1280 },
        { label: "Open", value: 4 },
        { label: "Pending", value: 13 },
        { label: "Closed", value: 22 },
      ],
      note: "I took the last four.",
    },
  },
};

export const BoardClock: Story = {
  parameters: { width: 448 },
  args: { ...Launch.args, ...onBoard, size: { w: 4, h: 2 } },
};

export const BoardCounter: Story = {
  parameters: { width: 218 },
  args: {
    ...onBoard,
    title: "Coffees today",
    spec: {
      kind: "custom",
      parts: [
        { type: "number", key: "cups" },
        { type: "caption", text: "The whole team" },
      ],
      buttons: [{ label: "+1 coffee", action: { add: { cups: 1 } } }],
      data: { cups: 14 },
    },
  },
};

/** On a board while its panel is open, the same quiet corner as on hover. */
export const OpenOnABoard: Story = { name: "Open on a board", args: { boardMode: "clean", on: true, onOpen: fn() } };

/** A kind of the twelve in a look: its line and its number take the ground's accent. */
export const NumberInALook: Story = {
  name: "Number in a look",
  args: { title: "Revenue today", spec: KPI, look: { ground: "sea", voice: "mono", texture: "plain" } },
};

/** The same at rest: the standard card, its line in the ground's resting tone. */
export const NumberAtRest: Story = {
  name: "Number at rest",
  args: { ...NumberInALook.args, boardMode: "clean", onOpen: fn() },
};

export const Dithered: Story = {
  args: { look: { ground: "night", voice: "dots", texture: "dots" } },
};

const gallery = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
  gap: 12,
  width: "calc(100vw - 32px)",
} as const;

/** Every ground, in the app's type. */
export const Grounds: Story = {
  name: "Every ground",
  parameters: { layout: "padded" },
  decorators: [],
  render: (args) => (
    <div style={gallery}>
      {WIDGET_GROUNDS.map((ground) => (
        <WidgetCard
          key={ground}
          {...args}
          title={LOOK_WORDS.grounds[ground]}
          look={{ ground, voice: "sans", texture: "plain" }}
        />
      ))}
    </div>
  ),
};

/** Every voice on one ground. */
export const Voices: Story = {
  name: "Every type",
  parameters: { layout: "padded" },
  decorators: [],
  render: (args) => (
    <div style={gallery}>
      {WIDGET_VOICES.map((voice) => (
        <WidgetCard
          key={voice}
          {...args}
          title={LOOK_WORDS.voices[voice]}
          look={{ ground: "graphite", voice, texture: "plain" }}
        />
      ))}
    </div>
  ),
};
