import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ATLAS_ID, NOW, ORG_ID, screen } from "../app";
import { onPage } from "../plays";

const meta = {
  title: "Web/Work/Tasks",
  parameters: {
    covers: {
      route: "/org/$orgId/issues/",
      files: [
        "pages/IssuesPage.tsx",
        "pages/IssueBoard.tsx",
        "pages/IssuesToolbar.tsx",
        "pages/NewIssueDialog.tsx",
        "pages/IssueProjects.tsx",
        "components/ViewOptions.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/issues`;
const page = () => within(document.body);

/** The board by stage, as a person who never changed the view sees it. */
export const Board: StoryObj = screen(path);

export const List: StoryObj = screen(path, {
  state: { issuesView: { ...ISSUES_VIEW_DEFAULT, layout: "list" } },
});

export const GroupedByPriority: StoryObj = screen(path, {
  state: { issuesView: { ...ISSUES_VIEW_DEFAULT, layout: "list", group: "priority", showCanceled: true } },
});

export const DisplayMenuOpen: StoryObj = screen(path, {
  play: async () => {
    const [trigger] = await page().findAllByRole("button", { name: /^Display: / }, { timeout: 5000 });
    await userEvent.click(trigger as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const NewTaskDialog: StoryObj = screen(path, {
  play: async () => {
    const [button] = await page().findAllByRole("button", { name: "New task" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** A card opened in the details dialog (`?open=<number>`). */
export const TaskDetailsDialog: StoryObj = screen(`${path}?open=131`, {
  play: async () => {
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** The details dialog's ⋯: its conversation, its own page, and Delete task. */
export const TaskDetailsMenu: StoryObj = {
  ...screen(`${path}?open=131`, {
    play: async () => {
      await page().findByRole("dialog", {}, { timeout: 5000 });
      const [more] = await page().findAllByRole("button", { name: "More options" }, { timeout: 5000 });
      await userEvent.click(more as HTMLElement);
      await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
    },
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/issues/", files: ["pages/IssuePage.tsx"] } },
};

/** Ada's and Atlas's work stopped. */
const stalledWork: Parameters<typeof screen>[1] = {
  prepare: (api) => {
    const list = api.issues.list;
    const since = new Date(NOW.getTime() - 40 * 60_000).toISOString();
    api.issues.list = async (orgId, filters) =>
      (await list(orgId, filters)).map((i) =>
        i.work
          ? { ...i, work: { ...i.work, state: "stalled" as const } }
          : i.number === 131
            ? { ...i, work: { agentId: ATLAS_ID, runId: null, state: "stalled" as const, since, steps: [] } }
            : i,
      );
  },
};

/** Stopped work is a quiet count among the page's counts, never a strip over the board; each card says it quietly. */
export const Stalled: StoryObj = screen(path, {
  ...stalledWork,
  play: async () => {
    await expect(await onPage(".issues-countlink")).toBeVisible();
  },
});

/** The count opened: each stopped task, when it stopped and its own Continue, one Continue all at the foot. */
export const StalledOpen: StoryObj = screen(path, {
  ...stalledWork,
  play: async () => {
    await userEvent.click(await onPage(".issues-countlink"));
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Tasks nobody touched for a month, for so many days, beside work that stopped. */
const idleWork: Parameters<typeof screen>[1] = {
  prepare: (api) => {
    const list = api.issues.list;
    const days: Record<number, number> = { 128: 38, 131: 47, 132: 163 };
    api.issues.list = async (orgId, { idle, ...filters } = {}) =>
      (await list(orgId, filters))
        .map((i) => {
          const n = days[i.number];
          return n ? { ...i, idleSince: new Date(NOW.getTime() - n * 86_400_000).toISOString() } : i;
        })
        .filter((i) => !idle || i.idleSince);
    api.issues.idleCount = async () => Object.keys(days).length;
  },
};

/** Each idle task says for how long after who has it, and the page's counts say how many there are. */
export const Idle: StoryObj = screen(path, {
  ...idleWork,
  play: async () => {
    await expect(await onPage(".issues-countlink")).toBeVisible();
  },
});

export const IdleInTheList: StoryObj = screen(path, {
  ...idleWork,
  state: { issuesView: { ...ISSUES_VIEW_DEFAULT, layout: "list" } },
});

/** The count pressed: only the idle tasks, and the same place gives the board back. */
export const OnlyIdle: StoryObj = screen(`${path}?idle=1`, {
  ...idleWork,
  play: async () => {
    await expect(await onPage(".issues-countlink[aria-pressed=true]")).toBeVisible();
  },
});
