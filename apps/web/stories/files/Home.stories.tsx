import type { ApiClient, RecentPlace } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { fakeDashboardsOf } from "../../test/fake-api";
import { ADA_ID, ENG_ID, GENERAL_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen, onPage, press } from "../plays";

const meta = {
  title: "Web/Files/Home",
  tags: ["narrow"],
  parameters: {
    covers: {
      route: "/org/$orgId/home",
      files: [
        "pages/HomePage.tsx",
        "components/widgets/HomeMural.tsx",
        "components/widgets/WidgetBoard.tsx",
        "components/dashboards/DefaultDashboard.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const home = `/org/${ORG_ID}/home`;
const place = (title: string, channelId: string, excerpt: string, minutes: number): RecentPlace => {
  const at = new Date(NOW.getTime() - minutes * 60_000).toISOString();
  return {
    kind: "channel",
    channelId,
    threadId: null,
    title,
    channelName: null,
    with: null,
    issueNumber: null,
    artifactId: null,
    codeSessionId: null,
    at,
    did: "read",
    unread: false,
    lastMessage: {
      author: { type: "agent", id: ADA_ID },
      excerpt,
      meta: null,
      mediaKind: null,
      createdAt: at,
      mine: false,
    },
  };
};

const recents = [
  place("engineering", ENG_ID, "The build passed. I added the results to the release notes.", 3),
  place("general", GENERAL_ID, "The team meeting moved to Friday morning.", 8),
];

function prepare(api: ApiClient) {
  const fake = fakeDashboardsOf.get(api);
  fake?.addBoard({ id: "team", title: "Team overview", audience: "workspace" });
  fake?.addBoard({ id: "goals", title: "Quarterly goals", audience: "private" });
  fake?.addWidget("team", {
    agentId: ADA_ID,
    title: "Orders",
    layout: { position: 0, w: 4, h: 2 },
    spec: { kind: "kpi", value: 914, spark: [13, 18, 17, 20, 19, 22, 29] },
  });
}

export const Quiet: StoryObj = screen(home, { prepare });
export const RecentConversations: StoryObj = screen(home, { state: { recents }, prepare });

function following(api: ApiClient) {
  prepare(api);
  const fake = fakeDashboardsOf.get(api);
  if (fake) fake.defaultDashboardId = "team";
}

async function openPicker() {
  const page = within(document.body);
  await userEvent.click(await page.findByRole("combobox", { name: "Switch dashboard" }));
  return within(await page.findByRole("listbox"));
}

export const SwitchDashboard: StoryObj = screen(home, {
  prepare: following,
  play: async () => {
    await openPicker();
  },
});
export const ConfirmDefault: StoryObj = screen(home, {
  prepare(api) {
    prepare(api);
    const fake = fakeDashboardsOf.get(api);
    if (fake) fake.homeDashboardId = "team";
  },
  play: async () => {
    const head = await onPage(".ac-pagehead");
    await userEvent.click(await within(head).findByRole("button", { name: "More options" }, { timeout: 5000 }));
    await press("Set as default for everyone", "menuitem");
    await dialogOpen("Team overview");
  },
});

export const Folded: StoryObj = screen(home, {
  prepare: following,
  state: { recents },
  play: async () => {
    await press("Pick up where you left off");
    await press("Waiting for you");
    await press("Working now");
  },
});

export const LongTitle: StoryObj = screen(home, {
  locale: "de",
  prepare(api) {
    prepare(api);
    const fake = fakeDashboardsOf.get(api);
    if (!fake) return;
    const board = fake.addBoard({
      title: "Quartalsübersicht für die internationale Zusammenarbeit und Kundenbetreuung",
      audience: "workspace",
    });
    fake.defaultDashboardId = board.id;
  },
});
