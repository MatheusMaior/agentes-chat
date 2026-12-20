import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { meWithRole } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";
import { habitsOn, SCRIPT_RUNS, SCRIPTED, scripted } from "./routine-script";

const meta = {
  title: "Web/Work/Routines",
  parameters: { covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx"] } },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/routines`;
const page = () => within(document.body);

/** Scheduled, event-driven and paused routines in one list. */
export const List: StoryObj = screen(path);

/**
 * A member whose roles give no extra rights, on routines others made: no New routine, and each row read only (no
 * switch, no Run now), as the server says with `canManage`.
 */
export const MemberWithoutExtraRights: StoryObj = screen(path, {
  state: (s) => {
    meWithRole(s, []);
    return s;
  },
  prepare: (api) => {
    const list = api.routines.list;
    api.routines.list = async (orgId) => (await list(orgId)).map((r) => ({ ...r, canManage: false }));
  },
});

export const NewRoutineDialog: StoryObj = screen(path, {
  play: async () => {
    const [button] = await page().findAllByRole("button", { name: "New routine" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** A row opened: its details, with the Runs tab beside them. */
export const RoutineDetails: StoryObj = screen(path, {
  play: async () => {
    const row = await page().findByText("Weekly summary", {}, { timeout: 5000 });
    await userEvent.click(row);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Its details opened, then what `then` opens in them. */
const openScripted = (then?: () => Promise<void>) => async () => {
  await userEvent.click(await page().findByText(SCRIPTED, {}, { timeout: 5000 }));
  await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  await then?.();
};
const scriptCovers = {
  covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx", "components/RoutineScript.tsx"] },
};

/** A routine its script does without AI: since when, what it did alone and handed over, its code and the way back. */
export const RoutineRunsAsScript: StoryObj = {
  ...screen(path, { prepare: scripted(), play: openScripted() }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** A script tested beside its agent: how many runs matched so far, and Stop the test. */
export const RoutineTestingAScript: StoryObj = {
  ...screen(path, {
    prepare: scripted({ status: "shadow", agreements: 1, finished: 0, escalated: 0, promotedAt: null }),
    play: openScripted(),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** A routine a habit fits, as every new one is: its switch off, and what turning it on lets its agent do. */
export const RoutineMayBecomeAHabit: StoryObj = {
  ...screen(path, {
    play: openScripted(async () => {
      await expect(
        await page().findByRole("switch", { name: "Can become a habit" }, { timeout: 5000 }),
      ).not.toBeChecked();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** Habits turned on, none written yet: its agent is asked after a later run. */
export const RoutineHabitsOn: StoryObj = {
  ...screen(path, {
    prepare: habitsOn,
    play: openScripted(async () => {
      await expect(await page().findByRole("switch", { name: "Can become a habit" }, { timeout: 5000 })).toBeChecked();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** The script's code, with what it does in its agent's words and the reads it names. */
export const RoutineScriptCode: StoryObj = {
  ...screen(path, {
    prepare: scripted(),
    play: openScripted(async () => {
      await userEvent.click(await page().findByRole("button", { name: "See its code" }, { timeout: 5000 }));
      await expect(
        await page().findByRole("dialog", { name: `Habit of “${SCRIPTED}”` }, { timeout: 5000 }),
      ).toBeVisible();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** Back to the agent, asked once. */
export const RoutineScriptBackToAgent: StoryObj = {
  ...screen(path, {
    prepare: scripted(),
    play: openScripted(async () => {
      await userEvent.click(await page().findByRole("button", { name: "Back to the agent" }, { timeout: 5000 }));
      await expect(
        await page().findByRole("dialog", { name: `Send “${SCRIPTED}” back to its agent?` }, { timeout: 5000 }),
      ).toBeVisible();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** Its runs, newest first: done by the script without AI, handed to the agent, tested beside it, before it. */
export const RoutineScriptRuns: StoryObj = {
  ...screen(path, {
    prepare: scripted({}, SCRIPT_RUNS),
    play: openScripted(async () => {
      await userEvent.click(await page().findByRole("tab", { name: /^Runs/ }, { timeout: 5000 }));
      // Both runs the habit did alone carry the mark: its silence and its report.
      const alone = await page().findAllByText("Done by habit, without AI", {}, { timeout: 5000 });
      await expect(alone).toHaveLength(2);
      await expect(alone[0]).toBeVisible();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};
