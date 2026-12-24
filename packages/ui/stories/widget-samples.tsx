/**
 * What the widget stories share (ADR 0324): an agent's face, the words a custom widget draws with, the looks' names
 * and a few custom widgets, all made up.
 */
import { Avatar } from "../src/components/Avatar";
import type { CustomWidgetSpec, CustomWords } from "../src/widgets/custom";
import type { WidgetLookWords } from "../src/widgets/look";
import type { WidgetWords } from "../src/widgets/WidgetBody";

export const face = <Avatar kind="agent" name="Ada" size="xs" appearance={{ color: "sky" }} />;
export const agent = {
  face,
  name: "Ada",
  portrait: (dark: boolean) => (
    <Avatar
      kind="agent"
      name="Ada"
      size="fill"
      framed={false}
      ground={dark ? "dark" : "light"}
      appearance={{ color: "sky", accessory: "headphones" }}
    />
  ),
};

export const CUSTOM_WORDS: CustomWords = {
  units: { d: "days", h: "hours", m: "min", s: "sec" },
  leftDone: "Now",
  stars: (value) => `${value} of 5`,
  checked: (done, total) => `${done} of ${total}`,
};

export const WORDS: WidgetWords = {
  went: (pct) => `${pct} went on`,
  fewer: "fewer",
  more: "more",
  custom: CUSTOM_WORDS,
};

export const LOOK_WORDS: WidgetLookWords = {
  standard: "Standard",
  ground: "Background",
  voice: "Type",
  texture: "Texture",
  layout: "Layout",
  layouts: { agent: "Agent", score: "Scoreboard", simple: "Simple" },
  grounds: {
    paper: "Paper",
    graphite: "Graphite",
    night: "Night",
    sea: "Sea",
    leaf: "Leaf",
    lime: "Lime",
    sun: "Sun",
    clay: "Clay",
    plum: "Plum",
    sand: "Sand",
  },
  voices: { sans: "Sans", display: "Display", mono: "Mono", dots: "Dots" },
  textures: { plain: "Plain", dots: "Dithered" },
};

/** A count a button sets back to zero, its record in a caption, a tape along its foot. */
export const DAYS: CustomWidgetSpec = {
  kind: "custom",
  parts: [
    { type: "number", key: "days", unit: "days" },
    { type: "caption", text: "Record: {record} days" },
    { type: "tape" },
  ],
  buttons: [{ label: "Reset", action: { set: { days: 0 } } }],
  data: { days: 12, record: 41 },
};

/** Three days and some hours to a launch (the catalog's clock is 2026-10-14 13:44 UTC), and its page. */
export const LAUNCH: CustomWidgetSpec = {
  kind: "custom",
  parts: [
    { type: "countdown", to: "2026-10-17T18:00:00Z", done: "We're live" },
    { type: "caption", text: "Acme 2.0 launches at 6 pm" },
  ],
  note: "I sent the invitations.",
  buttons: [
    { label: "Open the plan", primary: true, action: { open: "https://example.com/launch" } },
    { label: "Ask Ada", action: { ask: "@ada", text: "What's left before the launch?" } },
  ],
};

/** A checklist with who each item is for, its progress, and a button that asks its agent. */
export const RELEASE: CustomWidgetSpec = {
  kind: "custom",
  parts: [
    { type: "progress", key: "done", max: 4 },
    { type: "checklist", key: "steps" },
  ],
  buttons: [{ label: "Ask Ada for the notes", action: { ask: "@ada", text: "Write the release notes" } }],
  data: {
    done: 2,
    steps: [
      { text: "Freeze the branch", done: true, who: "Walter Lima" },
      { text: "Run the migration on staging", done: true, who: "João Reis" },
      { text: "Check the billing export", done: false, who: "Ana Souza" },
      { text: "Tell the support team", done: false },
    ],
  },
};

/** Who's on duty: a name picked at random from a list, the people it picks from. */
export const DUTY: CustomWidgetSpec = {
  kind: "custom",
  parts: [
    { type: "caption", text: "On lunch duty today" },
    { type: "word", key: "who" },
    { type: "people", key: "team", caption: "Picked from 5 people" },
  ],
  buttons: [{ label: "Pick someone", primary: true, action: { pick: "team", into: "who" } }],
  data: { who: "João Reis", team: ["Ana Souza", "João Reis", "Walter Lima", "Marina Costa", "Lucas Prado"] },
};

/** A week's builds as dots, a rating and a short list with its tones. */
export const HEALTH: CustomWidgetSpec = {
  kind: "custom",
  parts: [
    { type: "dots", values: [1, 1, 1, 0.5, 1, 1, 0, 1, 1, 1, 1, 0.5, 1, 1], columns: 14 },
    { type: "caption", text: "Builds in the last two weeks" },
    { type: "stars", value: 4 },
    {
      type: "list",
      rows: [
        { text: "Checkout", meta: "ok", tone: "ok" },
        { text: "Search", meta: "slow", tone: "warn" },
      ],
    },
  ],
};

/** Bars and a line, with a number on top: a week of sign-ups. */
export const SIGNUPS: CustomWidgetSpec = {
  kind: "custom",
  parts: [
    { type: "number", value: 1284, unit: "sign-ups" },
    { type: "bars", values: [120, 160, 140, 220, 260, 190, 194], labels: ["M", "T", "W", "T", "F", "S", "S"] },
    { type: "line", values: [3, 4, 3.5, 5, 6.2, 5.8, 7] },
  ],
  buttons: [{ label: "Open the board", action: { go: "home" } }],
};
