import type { ApiClient } from "@agenteschat/client";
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
        "components/widgets/RemoveWidgetDialog.tsx",
        "components/widgets/WidgetPanel.tsx",
        "components/widgets/PinToDashboard.tsx",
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
      await press("Organize");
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

/** A widget's ⋯: open, update, ask for a change, when it updates, remove. */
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
