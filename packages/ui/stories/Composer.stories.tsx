import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import {
  Composer,
  type ComposerAddLabels,
  type ComposerFormatLabels,
  type ComposerProps,
  ComposerStart,
} from "../src/components/Composer";
import { ComposerFile, ComposerFiles } from "../src/components/ComposerFile";

const FORMAT: ComposerFormatLabels = {
  toolbar: "Formatting",
  bold: "Bold",
  italic: "Italic",
  strike: "Strikethrough",
  code: "Code",
  codeBlock: "Code block",
  link: "Link",
  bulletList: "Bulleted list",
  numberedList: "Numbered list",
  quote: "Quote",
  linkText: "text",
};
const EMOJI = {
  button: "Emoji",
  dialog: "Emojis",
  search: "Search emoji",
  recent: "Recently used",
  results: "Results",
  categories: {
    smileys: "Smileys",
    people: "People",
    nature: "Nature",
    food: "Food and drink",
    activities: "Activities",
    travel: "Travel",
    objects: "Objects",
    symbols: "Symbols",
  },
};
const ADD: ComposerAddLabels = {
  button: "Add",
  tip: "Attach, emoji, agent or command",
  mention: "Mention an agent",
};
const PEOPLE = [
  { key: "agent:ada", insert: "ada", label: "Ada", description: "@ada · Agent · Research", group: "In this channel" },
  {
    key: "agent:atlas",
    insert: "atlas",
    label: "Atlas",
    description: "@atlas · Agent · Ops",
    group: "In this channel",
  },
  {
    key: "user:walter",
    insert: "walter",
    label: "Walter",
    description: "@walter · Person",
    group: "In the workspace",
    note: "not in the channel",
  },
];

/** A picked picture as the apps hand it over: a local object URL of a drawing, so the story needs no network. */
const local = (svg: string) =>
  typeof URL.createObjectURL === "function"
    ? URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))
    : undefined;
const SUNSET = local(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 160 120">
  <defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="#e58f6f"/><stop offset="1" stop-color="#f7d29a"/></linearGradient></defs>
  <rect width="160" height="120" fill="url(#s)"/><circle cx="108" cy="52" r="14" fill="#fff1c9"/>
  <path d="M0 78 38 62 70 80 112 58 160 76V120H0Z" fill="#7a4a63"/><path d="M0 94 44 82 92 98 160 86V120H0Z" fill="#4b2f4d"/>
</svg>`);
const PORTRAIT = local(`<svg xmlns="http://www.w3.org/2000/svg" width="360" height="480" viewBox="0 0 90 120">
  <rect width="90" height="120" fill="#9bb7d4"/><path d="M0 70h90v50H0z" fill="#5d7d99"/>
  <path d="M14 120V44h20v76M40 120V26h22v94M66 120V54h16v66" fill="#2f4358"/>
</svg>`);
/** A PDF's first page as the app draws it on the paper (`page`): a white sheet with a title and lines. */
const PAGE = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="210" height="297" viewBox="0 0 210 297">
  <rect width="210" height="297" fill="#fff"/><rect x="18" y="22" width="120" height="14" rx="3" fill="#1f1f1d"/>
  <rect x="18" y="46" width="170" height="6" rx="3" fill="#b9b9b4"/><rect x="18" y="58" width="150" height="6" rx="3" fill="#b9b9b4"/>
  <rect x="18" y="80" width="174" height="60" rx="4" fill="#ecebe6"/><rect x="18" y="152" width="160" height="6" rx="3" fill="#b9b9b4"/>
</svg>`)}`;
const page = <img src={PAGE} alt="" style={{ display: "block", width: "100%" }} />;

// A controlled box holding its own text: what is typed stays, as in the app.
function Box(props: ComposerProps) {
  const [value, setValue] = useState(props.value);
  return <Composer {...props} value={value} onChange={setValue} />;
}

const meta = {
  title: "Kit/Chat/Composer",
  component: Composer,
  subcomponents: { ComposerFile, ComposerFiles, ComposerStart },
  parameters: { layout: "padded" },
  render: (args) => <Box {...args} />,
  args: {
    value: "",
    onChange: fn(),
    onSend: fn(),
    label: "Message to #acme-ops",
    sendLabel: "Send",
    sendText: "Send ↵",
    placeholder: "Message #acme-ops",
  },
  decorators: [
    (Story) => (
      <div style={{ width: 560, maxWidth: "100%", minHeight: 360 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

// By label, not role: the box is a combobox only when mentions, commands, links or channels are set.
const field = (root: HTMLElement) => within(root).getByLabelText("Message to #acme-ops") as HTMLTextAreaElement;

export const Empty: Story = {};
/** Before its conversation exists (a file's comments with none yet): the composer drawn, one press starts it. */
export const Start: Story = {
  render: () => <ComposerStart placeholder="Write about the picture…" onStart={fn()} />,
};
export const WithText: Story = {
  name: "With text",
  args: { value: "Deploy tomorrow at 9, Atlas will watch the rollout." },
};
export const WithAddMenuButton: Story = {
  name: "With add button",
  args: {
    add: ADD,
    emoji: EMOJI,
    onFiles: fn(),
    attachLabel: "Attach file",
    mentions: { listLabel: "People and agents", search: () => PEOPLE },
  },
};
export const Disabled: Story = { args: { disabled: true, value: "Locked for now" } };
export const SendBlocked: Story = {
  name: "Send blocked",
  args: { value: "Waiting for the upload", sendBlocked: true },
};
export const Working: Story = {
  args: { working: { stopLabel: "Stop Ada", stopText: "Stop Ada · Esc", onStop: fn() } },
};
export const AgentBusy: Story = { name: "Agent busy", args: { value: "Also check the invoices", agentBusy: true } };
export const WithPills: Story = {
  name: "With pills",
  args: { pills: <span className="ac-chip">Talking to Ada</span> },
};
export const WithHeader: Story = {
  name: "With header (reply)",
  args: {
    header: (
      <span>
        Replying to <strong>João</strong>: “Can we move the review to Friday?”
      </span>
    ),
  },
};
export const WithNotice: Story = {
  name: "With notice",
  args: {
    value: "A very long draft that goes past the limit",
    sendBlocked: true,
    notice: <span>This message is too long to send as text. Send it as a file instead.</span>,
  },
};
export const Attachments: Story = {
  args: {
    canSendEmpty: true,
    attachments: (
      <>
        <ComposerFile
          name="Launch film_1080p_light.mp4"
          detail="11 MB"
          length="1:24"
          status="done"
          removeLabel="Remove Launch film_1080p_light.mp4"
          onRemove={fn()}
        />
        <ComposerFile
          name="sunset.png"
          preview={SUNSET}
          detail="2.4 MB"
          status="done"
          removeLabel="Remove sunset.png"
          onRemove={fn()}
        />
        <ComposerFile
          name="Sales proposal 2027.pdf"
          page={page}
          detail="184 kB"
          status="done"
          removeLabel="Remove Sales proposal 2027.pdf"
          onRemove={fn()}
        />
        <ComposerFile
          name="budget-q1.xlsx"
          detail="48 kB"
          status="done"
          removeLabel="Remove budget-q1.xlsx"
          onRemove={fn()}
        />
      </>
    ),
  },
};
export const AttachmentStates: Story = {
  name: "Attachment states",
  args: {
    canSendEmpty: true,
    sendBlocked: true,
    attachments: (
      <>
        <ComposerFile
          name="city.jpg"
          preview={PORTRAIT}
          statusLabel="Uploading…"
          status="uploading"
          progress={0.42}
          removeLabel="Remove city.jpg"
          onRemove={fn()}
        />
        <ComposerFile
          name="notes.txt"
          statusLabel="Uploading…"
          status="uploading"
          removeLabel="Remove notes.txt"
          onRemove={fn()}
        />
        <ComposerFile
          name="Sales proposal 2027.pdf"
          statusLabel="Not sent"
          status="failed"
          retryLabel="Try again"
          onRetry={fn()}
          removeLabel="Remove Sales proposal 2027.pdf"
          onRemove={fn()}
        />
        <ComposerFile
          name="budget-q1.xlsx"
          statusLabel="Uploading…"
          status="uploading"
          progress={0.08}
          removeLabel="Remove budget-q1.xlsx"
          onRemove={fn()}
        />
      </>
    ),
  },
};
export const LongAttachmentName: Story = {
  name: "Long attachment name",
  args: {
    canSendEmpty: true,
    attachments: (
      <>
        <ComposerFile
          name="acme-quarterly-planning-review-walter-joao-ada-atlas-lodi-final-final-v12.pdf"
          detail="48.3 MB"
          status="done"
          removeLabel="Remove acme-quarterly-planning-review-walter-joao-ada-atlas-lodi-final-final-v12.pdf"
          onRemove={fn()}
        />
        <ComposerFile
          name="IMG20261216123456789012345678.webm"
          detail="120.5 MB"
          length="1:02:09"
          status="done"
          removeLabel="Remove IMG20261216123456789012345678.webm"
          onRemove={fn()}
        />
        <ComposerFile
          name="acme-quarterly-planning-review-walter-joao-ada-atlas-lodi-final-final-v12.docx"
          statusLabel="Not sent"
          status="failed"
          retryLabel="Try again"
          onRetry={fn()}
          removeLabel="Remove acme-quarterly-planning-review-walter-joao-ada-atlas-lodi-final-final-v12.docx"
          onRemove={fn()}
        />
        <ComposerFile name="README" detail="2 kB" status="done" removeLabel="Remove README" onRemove={fn()} />
      </>
    ),
  },
};
/** Ten files, the most a message takes: three rows in sight, the rest a scroll away under a fade. */
export const ManyAttachments: Story = {
  name: "Many attachments",
  args: {
    canSendEmpty: true,
    attachments: (
      <>
        {[
          "Launch film_1080p_light.mp4",
          "sunset.png",
          "city.jpg",
          "Sales proposal 2027.pdf",
          "budget-q1.xlsx",
          "script.docx",
          "sales-data.csv",
          "logo.svg",
          "contract-signed.pdf",
          "notes.txt",
        ].map((name) => (
          <ComposerFile
            key={name}
            name={name}
            preview={name === "sunset.png" ? SUNSET : name === "city.jpg" ? PORTRAIT : undefined}
            detail="1.2 MB"
            status="done"
            removeLabel={`Remove ${name}`}
            onRemove={fn()}
          />
        ))}
      </>
    ),
  },
};
export const LongText: Story = {
  name: "Long text",
  args: {
    value:
      "Here is the full plan for the quarter. First, Ada gathers every open question from the Acme workspace and groups them by owner. Then Atlas drafts the answers, Lodi reviews them with Walter and João, and we post the summary before Friday. If anything is blocked, say so in this thread and we will re-plan on Monday morning together.\n\nSecond paragraph to make the box grow taller than its first lines.",
  },
};
export const UnbreakableText: Story = {
  name: "Unbreakable text",
  args: {
    value:
      "walter.joao.ada.atlas.lodi.acme.quarterly.planning.notes.final.v12@example.com/very/long/path/that/never/breaks",
  },
};
export const Narrow: Story = {
  args: {
    value: "A phone-width box with some text in it",
    add: ADD,
    emoji: EMOJI,
    onFiles: fn(),
    attachLabel: "Attach file",
  },
  decorators: [
    (Story) => (
      <div style={{ width: 340, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
};
export const MentionsOpen: Story = {
  name: "Mentions open",
  args: { mentions: { listLabel: "People and agents", search: (q) => PEOPLE.filter((p) => p.insert.startsWith(q)) } },
  play: async ({ canvasElement }) => {
    await userEvent.type(field(canvasElement), "Hi @a");
    await expect(await within(document.body).findByRole("listbox", { name: "People and agents" })).toBeVisible();
  },
};
export const CommandsOpen: Story = {
  name: "Commands open",
  args: {
    commands: {
      listLabel: "Commands",
      list: [
        { key: "report", label: "/report", description: "Ada builds a document" },
        { key: "plan", label: "/plan", description: "Atlas drafts a plan" },
        {
          key: "release-notes",
          label: "/release-notes",
          description:
            "Reads the merged changes since the last release, groups them by what a person notices, and writes the notes in the team's voice. Use when somebody asks what changed or a release is about to go out.",
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    await userEvent.type(field(canvasElement), "/");
    await expect(await within(document.body).findByRole("listbox", { name: "Commands" })).toBeVisible();
  },
};
export const ChannelsOpen: Story = {
  name: "Channels open",
  args: {
    channels: {
      listLabel: "Channels",
      search: (q) => [{ key: "ops", insert: "acme-ops", label: "#acme-ops" }].filter((c) => c.insert.startsWith(q)),
    },
  },
  play: async ({ canvasElement }) => {
    await userEvent.type(field(canvasElement), "See #a");
    await expect(await within(document.body).findByRole("listbox", { name: "Channels" })).toBeVisible();
  },
};
export const AddMenuOpen: Story = {
  name: "Add menu open",
  args: {
    add: ADD,
    emoji: EMOJI,
    onFiles: fn(),
    attachLabel: "Attach file",
    mentions: { listLabel: "People and agents", search: () => PEOPLE },
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Add" }));
    await expect(await within(document.body).findByRole("menu")).toBeVisible();
  },
};
export const FormatBarOpen: Story = {
  name: "Format bar open",
  args: { value: "Deploy tomorrow", format: FORMAT },
  play: async ({ canvasElement }) => {
    const box = field(canvasElement);
    box.focus();
    box.setSelectionRange(0, 6);
    // A bare setSelectionRange does not reach the box's onSelect in headless Chrome; React's key up check does.
    await userEvent.keyboard("{Shift}");
    await expect(await within(canvasElement).findByRole("toolbar", { name: "Formatting" })).toBeVisible();
  },
};
