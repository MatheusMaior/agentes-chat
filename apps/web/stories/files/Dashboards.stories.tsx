import type { ApiClient } from "@agenteschat/client";
import type { CustomWidgetSpec } from "@agenteschat/ui/widgets/custom";
import {
  defaultSize,
  type ExampleWords,
  exampleWidgetSpec,
  sizeToLayout,
  type WidgetKind,
  type WidgetSize,
} from "@agenteschat/ui/widgets/spec";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ADA_ID, ATLAS_ID, ENG_ID, fakeDashboardsOf, meWithRole, NOW, ORG_ID } from "../../test/fake-api";
import { dialogOpen, onPage, press } from "../plays";
import { filesScreen, inEng } from "./page";

const meta = {
  title: "Web/Files/Dashboards",
  parameters: {
    covers: {
      route: "/org/$orgId/dashboards/",
      files: [
        "pages/DashboardsPage.tsx",
        "pages/DashboardPage.tsx",
        "components/dashboards/parts.tsx",
        "components/dashboards/DefaultDashboard.tsx",
        "components/dashboards/NewDashboardDialog.tsx",
        "components/dashboards/NewWidgetDialog.tsx",
        "components/dashboards/ShareDialog.tsx",
        "components/widgets/WidgetBoard.tsx",
        "components/widgets/WidgetMode.tsx",
        "components/widgets/EditWidgetDialog.tsx",
        "components/widgets/RemoveWidgetDialog.tsx",
        "components/widgets/WidgetPanel.tsx",
        "components/widgets/PinToDashboard.tsx",
        "components/widgets/ReplyWidgets.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const WORDS: ExampleWords = {
  days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  vsYesterday: "vs. yesterday",
  goalLine: "248 of 400",
  goalNote: "On track for the month",
  lineNote: "Last 7 days",
  rows: ["Order 4371", "Order 4402", "Order 4410"],
  rowMeta: ["3 days", "2 days", "1 day"],
  items: ["Sales are up this week.", "Two orders are late."],
  stats: ["Orders", "Refunds", "Tickets"],
  rank: ["Ada", "Atlas", "Walter", "João", "Lodi"],
};

/** Each at its kind's size (ADR 0135 §23), a few at another one. */
const WIDGETS: [string, WidgetKind, WidgetSize?][] = [
  ["Revenue today", "kpi"],
  ["Monthly goal", "goal"],
  ["Orders by day", "bars"],
  ["Traffic", "line"],
  ["Late orders", "list", "2x3"],
  ["Notes", "text", "2x3"],
  ["Key numbers", "stats"],
  ["Top agents", "rank", "4x3"],
];

const BOARD = "dash-team";

const withBoards = filesScreen;

/** The workspace's boards page: one for the team, one for a role, one only Walter sees, and an empty one. */
const prepareBoards = (api: ApiClient) => {
  const fake = fakeDashboardsOf.get(api);
  if (!fake) throw new Error("no dashboards fake");
  fake.addBoard({
    id: BOARD,
    title: "Acme today",
    audience: "workspace",
    owner: { kind: "person", id: "u-walter", name: "Walter" },
  });
  fake.addBoard({ id: "dash-mine", title: "My goals", audience: "private" });
  fake.defaultDashboardId = BOARD;
  fake.addBoard({ id: "dash-empty", title: "Quarter plan", audience: "private" });
  WIDGETS.forEach(([title, kind, size], position) => {
    fake.addWidget(BOARD, {
      agentId: position % 2 ? ATLAS_ID : ADA_ID,
      title,
      layout: { position, ...sizeToLayout(size ?? defaultSize(kind)) },
      spec: exampleWidgetSpec(kind, WORDS),
    });
  });
  fake.addWidget("dash-mine", {
    agentId: ATLAS_ID,
    title: "Goal",
    layout: { position: 0, w: 4, h: 2 },
    spec: exampleWidgetSpec("goal", WORDS),
  });
};

/** The list: My Home, the workspace's boards and the viewer's own. */
export const List: StoryObj = withBoards(`/org/${ORG_ID}/dashboards`, { prepare: prepareBoards });

/** Nothing but My Home: what a dashboard is, and New dashboard. */
export const ListEmpty: StoryObj = filesScreen(`/org/${ORG_ID}/dashboards`, {});

/** New dashboard, opened from the list. */
export const NewDashboard: StoryObj = withBoards(`/org/${ORG_ID}/dashboards`, {
  prepare: prepareBoards,
  play: async () => {
    await press("New dashboard");
    await dialogOpen("New dashboard");
  },
});

/** A board with one of every widget kind. */
export const Board: StoryObj = {
  ...withBoards(`/org/${ORG_ID}/dashboards/${BOARD}`, { prepare: prepareBoards }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/dashboards/$dashboardId" } },
};

/**
 * A board while it is organized: Done is its header's main action, on the main action's own face (its hover and press
 * are the kit's Button stories, "Toggles on, hovered and held").
 */
export const BoardOrganizing: StoryObj = {
  ...withBoards(`/org/${ORG_ID}/dashboards/${BOARD}`, {
    prepare: prepareBoards,
    play: async () => {
      const head = await onPage(".ac-pagehead");
      await userEvent.click(await within(head).findByRole("button", { name: "More" }, { timeout: 5000 }));
      await press("Organize", "menuitem");
      await within(document.body).findByRole("button", { name: "Done" }, { timeout: 5000 });
    },
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/dashboards/$dashboardId" } },
};

/** A board still to be filled. */
export const BoardEmpty: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/dash-empty`, { prepare: prepareBoards });

/** A board where a widget is being built, one failed and one has a very long title: on a board of their own, so all three are in the window. */
export const BoardStates: StoryObj = {
  ...withBoards(`/org/${ORG_ID}/dashboards/dash-states`, {
    prepare: (api) => {
      prepareBoards(api);
      const fake = fakeDashboardsOf.get(api);
      fake?.addBoard({ id: "dash-states", title: "Renewals", audience: "private" });
      fake?.addWidget("dash-states", {
        agentId: ADA_ID,
        title: "Being built",
        layout: { position: 0, w: 2, h: 2 },
      });
      const failed = fake?.addWidget("dash-states", {
        agentId: ATLAS_ID,
        title: "Failed widget",
        layout: { position: 1, w: 2, h: 2 },
      });
      if (failed) fake?.finish(failed.id, { failure: "agent_reported", detail: "The source is not connected." });
      const lacking = fake?.addWidget("dash-states", {
        agentId: ADA_ID,
        title: "Waiting for permission",
        layout: { position: 3, w: 2, h: 2 },
      });
      if (lacking) {
        fake?.finish(lacking.id, { failure: "agent_reported", detail: "I need permission to run the report." });
        Object.assign(lacking.failure ?? {}, {
          allow: [{ key: "report", app: "Acme CRM", tool: "Run report", reads: false, target: null }],
        });
      }
      fake?.addWidget("dash-states", {
        agentId: ADA_ID,
        title: "Revenue from the quarterly enterprise renewals cohort compared with the previous fiscal year",
        layout: { position: 2, w: 2, h: 2 },
        spec: exampleWidgetSpec("kpi", WORDS),
      });
    },
  }),
  tags: ["long-text"],
};

/** The board's Add widget dialog. */
export const NewWidget: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${BOARD}`, {
  prepare: prepareBoards,
  play: async () => {
    await press("Add widget");
    await dialogOpen("New widget");
  },
});

/** Tested, then given to another agent: Changed since the test, with Test again under its words on a phone. */
export const NewWidgetStale: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${BOARD}`, {
  prepare: prepareBoards,
  play: async () => {
    await press("Add widget");
    const dialog = within(await dialogOpen("New widget"));
    await userEvent.type(dialog.getByLabelText("What do you want to follow?"), "Errors in production today");
    await userEvent.click(dialog.getByRole("button", { name: "Test" }));
    // While it tests, its clock and Stop stand where whose it is shows: the test's time says it is done.
    await onPage(".nwc-when");
    const who = await dialog.findByRole("button", { name: /^Who looks after it: / }, { timeout: 5000 });
    const other = who.getAttribute("aria-label")?.endsWith("Atlas") ? "Ada" : "Atlas";
    await userEvent.click(who);
    const picker = await dialogOpen("Who looks after it");
    const rows = await within(picker).findAllByRole("button", {}, { timeout: 5000 });
    const row = rows.find((b) => b.classList.contains("apk-row") && b.querySelector("b")?.textContent === other);
    await userEvent.click(row as HTMLElement);
    await expect(await onPage(".nwc__stale")).toBeVisible();
  },
});

/** The board's Share dialog. */
export const Share: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${BOARD}`, {
  prepare: prepareBoards,
  play: async () => {
    await press("Share");
    await dialogOpen();
  },
});

/** A member without the right to change the board sees it without Add widget and Share. */
export const BoardAsMember: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${BOARD}`, {
  prepare: (api) => {
    prepareBoards(api);
    const board = fakeDashboardsOf.get(api)?.boards.find((b) => b.id === BOARD);
    if (board)
      Object.assign(board, {
        ownerUserId: "u-joao",
        owner: { kind: "person", id: "u-joao", name: "João" },
        mine: false,
        canEdit: false,
        canManage: false,
      });
  },
  state: (s) => {
    meWithRole(s, []);
    return s;
  },
});

/** Opens the ⋯ of the board's first widget, as a person does. */
const widgetMenu = async () => {
  const card = await waitFor(
    () => {
      const found = document.querySelector<HTMLElement>("[data-widget]");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    },
    { timeout: 5000 },
  );
  await userEvent.click(await within(card).findByRole("button", { name: "More" }, { timeout: 5000 }));
  return within(await within(document.body).findByRole("menu", {}, { timeout: 5000 }));
};

/** A widget's ⋯: open, edit, update, ask for a change, remove. */
export const WidgetMenu: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${BOARD}`, {
  prepare: prepareBoards,
  play: async () => {
    await widgetMenu();
  },
});

/** Remove from dashboard, asked to confirm. */
export const RemoveWidget: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${BOARD}`, {
  prepare: prepareBoards,
  play: async () => {
    const menu = await widgetMenu();
    await userEvent.click(await menu.findByRole("menuitem", { name: "Remove from dashboard" }));
    await dialogOpen();
  },
});

/** A widget opened: who looks after it, how it updates, and asking for a change. */
export const WidgetDetails: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${BOARD}`, {
  prepare: prepareBoards,
  play: async () => {
    const menu = await widgetMenu();
    await userEvent.click(await menu.findByRole("menuitem", { name: "Open" }));
    await dialogOpen();
  },
});

const CHART = JSON.stringify({
  type: "bar",
  title: "Orders by day",
  labels: ["Mon", "Tue", "Wed", "Thu", "Fri"],
  series: [{ name: "Orders", values: [42, 38, 51, 47, 60] }],
});

/** Pin to a dashboard, from a chart an agent drew in #eng. */
export const PinChart: StoryObj = withBoards(`/org/${ORG_ID}/c/${ENG_ID}`, {
  prepare: prepareBoards,
  state: (s) => {
    s.messages.push(
      inEng(
        "chart-1",
        { type: "agent", id: ADA_ID },
        `Orders this week:\n\n\`\`\`chart\n${CHART}\n\`\`\``,
        new Date(NOW.getTime() - 60_000).toISOString(),
      ),
    );
    return s;
  },
  play: async () => {
    await press("Pin to a dashboard");
    await dialogOpen("Pin to a dashboard");
  },
});

/** A launch's countdown and its plan's address (ADR 0324 §4, §5). */
const LAUNCH: CustomWidgetSpec = {
  kind: "custom",
  parts: [
    { type: "countdown", to: "2026-10-17T18:00:00Z", done: "We're live" },
    { type: "caption", text: "Acme 2.0 goes live at 6 pm" },
  ],
  note: "I sent the invitations.",
  buttons: [{ label: "Open the plan", primary: true, action: { open: "https://example.com/launch" } }],
};

/** A count its button sets back to zero. */
const DAYS: CustomWidgetSpec = {
  kind: "custom",
  parts: [
    { type: "number", key: "days", unit: "days" },
    { type: "caption", text: "Record: {record} days" },
    { type: "tape" },
  ],
  buttons: [{ label: "Reset", action: { set: { days: 0 } } }],
  data: { days: 12, record: 41 },
};

/** A release's checklist, who each step is for, ticked in place, and a question for its agent. */
const RELEASE: CustomWidgetSpec = {
  kind: "custom",
  parts: [
    { type: "progress", key: "done", max: 3 },
    { type: "checklist", key: "steps" },
  ],
  buttons: [{ label: "Ask Atlas for the notes", action: { ask: "@atlas", text: "Write the release notes for 2.4" } }],
  data: {
    done: 1,
    steps: [
      { text: "Freeze the branch", done: true, who: "Walter" },
      { text: "Run the migration on staging", done: false, who: "João" },
      { text: "Tell the support team", done: false },
    ],
  },
};

const LOOKS = "dash-looks";
const LAUNCH_ID = "widget-launch";
const RELEASE_ID = "widget-release";

/** A board whose widgets have looks of their own, two of them custom, beside one in the standard look. */
const prepareLooks = (api: ApiClient) => {
  prepareBoards(api);
  const fake = fakeDashboardsOf.get(api);
  if (!fake) throw new Error("no dashboards fake");
  fake.addBoard({ id: LOOKS, title: "Launch week", audience: "workspace" });
  fake.addWidget(LOOKS, {
    id: LAUNCH_ID,
    agentId: ADA_ID,
    title: "Launch",
    format: "custom",
    layout: { position: 0, w: 2, h: 2 },
    spec: LAUNCH,
    look: { ground: "night", voice: "display", texture: "dots" },
  });
  fake.addWidget(LOOKS, {
    agentId: ATLAS_ID,
    title: "Days without an incident",
    format: "custom",
    layout: { position: 1, w: 2, h: 2 },
    spec: DAYS,
    look: { ground: "sun", voice: "display", texture: "plain" },
  });
  fake.addWidget(LOOKS, {
    agentId: ADA_ID,
    title: "Revenue today",
    layout: { position: 2, w: 4, h: 2 },
    spec: exampleWidgetSpec("kpi", WORDS),
    look: { ground: "sea", voice: "sans", texture: "dots" },
  });
  fake.addWidget(LOOKS, {
    id: RELEASE_ID,
    agentId: ATLAS_ID,
    title: "Release 2.4",
    format: "custom",
    layout: { position: 3, w: 4, h: 3 },
    spec: RELEASE,
    look: { ground: "leaf", voice: "sans", texture: "plain" },
  });
  fake.addWidget(LOOKS, {
    agentId: ADA_ID,
    title: "Orders by day",
    layout: { position: 4, w: 4, h: 2 },
    spec: exampleWidgetSpec("bars", WORDS),
  });
};

/** A board at rest: each widget in the standard card, its look only in its charts (ADR 0324 §3). */
export const BoardLooks: StoryObj = {
  ...withBoards(`/org/${ORG_ID}/dashboards/${LOOKS}`, { prepare: prepareLooks }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/dashboards/$dashboardId" } },
};

/** One widget in color alongside its neutral neighbors. */
export const ColorfulWidget: StoryObj = {
  ...withBoards(`/org/${ORG_ID}/dashboards/${LOOKS}`, {
    prepare: prepareLooks,
    play: async () => {
      const menu = await widgetMenu();
      await userEvent.click(await menu.findByRole("menuitem", { name: "Show in color" }));
      await waitFor(() => expect(document.querySelectorAll("[data-widget][data-lit]")).toHaveLength(1));
    },
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/dashboards/$dashboardId" } },
};

/** A custom widget opened: in its look, its board quiet behind the panel (ADR 0324 §1). */
export const WidgetLook: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${LOOKS}?widget=${LAUNCH_ID}`, {
  prepare: prepareLooks,
  play: async () => {
    await dialogOpen();
  },
});

/** Secondary actions live beside Edit in the header, leaving the history unobstructed. */
export const WidgetPanelMenu: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${LOOKS}?widget=${LAUNCH_ID}`, {
  prepare: prepareLooks,
  play: async () => {
    await dialogOpen();
    const panel = within(await within(document.body).findByRole("dialog", { name: "Launch" }));
    await userEvent.click(await panel.findByRole("button", { name: "More" }));
    await within(document.body).findByRole("menuitem", { name: "Organize" });
  },
});

/** Edit the title, schedule, footprint and look against a live preview. */
export const ChangeLook: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${LOOKS}?widget=${LAUNCH_ID}`, {
  prepare: prepareLooks,
  play: async () => {
    await dialogOpen();
    await userEvent.click(await within(document.body).findByRole("button", { name: "Edit widget" }));
    await onPage(".wd-edit .wlp");
  },
});

/** Choosing a footprint switches to the scaled board card. */
export const WidgetSizePreview: StoryObj = withBoards(`/org/${ORG_ID}/dashboards/${LOOKS}?widget=${LAUNCH_ID}`, {
  prepare: prepareLooks,
  play: async () => {
    await dialogOpen();
    await userEvent.click(await within(document.body).findByRole("button", { name: "Edit widget" }));
    await userEvent.click(await within(document.body).findByRole("button", { name: "4 × 3" }));
    await onPage(".wd-edit__preview[data-board]");
  },
});

/**
 * Widgets their agent made in a conversation, in its reply, drawn as they are now and as high as on their board: a
 * narrow one and a whole one three rows high, every part of it in sight (ADR 0324 §6).
 */
export const ReplyWidget: StoryObj = withBoards(`/org/${ORG_ID}/c/${ENG_ID}`, {
  prepare: prepareLooks,
  state: (s) => {
    s.messages.push({
      ...inEng(
        "widget-reply",
        { type: "agent", id: ADA_ID },
        "Done: the launch countdown and the release's checklist are on the Launch week board.",
        new Date(NOW.getTime() - 60_000).toISOString(),
      ),
      meta: {
        widgets: [
          { id: LAUNCH_ID, dashboardId: LOOKS, w: 2, h: 2 },
          { id: RELEASE_ID, dashboardId: LOOKS, w: 4, h: 3 },
        ],
      },
    });
    return s;
  },
  play: async () => {
    await onPage(".reply-widgets .wc-count");
  },
});
