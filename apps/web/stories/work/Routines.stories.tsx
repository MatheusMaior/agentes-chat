import type { RoutineModelView } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { meWithRole } from "../../test/fake-api";
import { FAKE_BRAIN_OPTIONS } from "../../test/fakes/missions";
import { routineRun } from "../../test/fakes/planning";
import { ORG_ID, screen, storyI18n } from "../app";
import { allowHabits, SCRIPT_RUNS, SCRIPTED, scripted } from "./routine-script";

const meta = {
  title: "Web/Work/Routines",
  parameters: { covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx"] } },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/routines`;
const page = () => within(document.body);

/** Scheduled, event-driven and paused routines in one list, the calendar page's other half. */
export const List: StoryObj = screen(path);

/**
 * A member whose roles give no extra rights, on routines others made: no Create, and each one's details read only, as
 * the server says with `canManage`.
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

/** The computer is there and the agent's AI can't run on it: the row's chip says that, not that it waits for the computer. */
export const AiCannotRun: StoryObj = screen(path, {
  prepare: (api) => {
    const list = api.routines.list;
    api.routines.list = async (orgId) =>
      (await list(orgId)).map((r) => ({
        ...r,
        active: true,
        state: "waiting_computer",
        waitingFor: { machineId: "mac-1", machineName: "Studio Mac", since: new Date().toISOString(), ai: true },
      }));
  },
});

type Context = { loaded: Record<string, unknown> };

/** Two picked: the bar pauses or deletes them together. */
export const BulkSelection: StoryObj = screen(path, {
  play: async (context) => {
    const { t } = storyI18n(context);
    const boxes = await page().findAllByRole("checkbox", {}, { timeout: 5000 });
    for (const box of boxes.slice(0, 2)) await userEvent.click(box);
    await expect(
      await page().findByRole("button", { name: t("drive.clearSelection") }, { timeout: 5000 }),
    ).toBeVisible();
  },
});

/** Delete pressed on the ones picked: asked once for all of them. */
export const BulkDelete: StoryObj = screen(path, {
  play: async (context) => {
    const { t } = storyI18n(context);
    const boxes = await page().findAllByRole("checkbox", {}, { timeout: 5000 });
    for (const box of boxes.slice(0, 2)) await userEvent.click(box);
    await userEvent.click(await page().findByRole("button", { name: t("routines.delete") }, { timeout: 5000 }));
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

const running: NonNullable<Parameters<typeof screen>[1]>["prepare"] = (api) => {
  const list = api.routines.list;
  api.routines.list = async (orgId) => (await list(orgId)).map((r) => ({ ...r, state: "running" as const }));
};

/** Pause pressed on some at work: asked first, their runs end too. */
export const BulkPauseAsks: StoryObj = screen(path, {
  prepare: running,
  play: async (context) => {
    const { t } = storyI18n(context);
    const boxes = await page().findAllByRole("checkbox", {}, { timeout: 5000 });
    for (const box of boxes.slice(0, 2)) await userEvent.click(box);
    await userEvent.click(await page().findByRole("button", { name: t("routines.pause") }, { timeout: 5000 }));
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Stop on a run at work, asked first: that run can't be continued. */
export const StopAsks: StoryObj = {
  ...screen(path, {
    prepare: running,
    play: async (context) => {
      const { t } = storyI18n(context);
      await openWeekly();
      await userEvent.click(await page().findByRole("button", { name: t("routines.stop") }));
      await expect(
        await page().findByRole("dialog", { name: t("routines.stopTitle", { title: "Weekly summary" }) }),
      ).toBeVisible();
    },
  }),
  parameters: {
    layout: "fullscreen",
    covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx", "components/StopRoutineDialog.tsx"] },
  },
};

/** The list by what each routine used this week, a failing one's state beside its tokens. */
export const MostUsed: StoryObj = screen(path, {
  prepare: (api) => {
    const list = api.routines.list;
    api.routines.list = async (orgId) =>
      (await list(orgId)).map((r, i) => ({
        ...r,
        usage: { runs: 7, tokens: [48_000, 2_350_000, 0][i % 3] ?? 0, costNanoUsd: 0, billedTo: "plan" },
      }));
  },
  play: async (context) => {
    const { t } = storyI18n(context);
    const name = `${t("drive.sortBy")}, ${t("routines.order.next")}`;
    await userEvent.click(await page().findByRole("button", { name }, { timeout: 5000 }));
    await userEvent.click(await page().findByRole("menuitem", { name: t("routines.order.used") }));
  },
});

async function openNew(context: Context) {
  const { t } = storyI18n(context);
  // On a phone the button is a plus alone, named by what it makes.
  const create = (name: string) => [t("calendar.create"), t("routines.new")].includes(name);
  const [button] = await page().findAllByRole("button", { name: create }, { timeout: 5000 });
  await userEvent.click(button as HTMLElement);
  await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
}

export const NewRoutineDialog: StoryObj = screen(path, { play: openNew });

/** Trigger choices show an example only while the list is open. */
export const TriggerChoices: StoryObj = screen(path, {
  play: async (context) => {
    const { t } = storyI18n(context);
    await openNew(context);
    await userEvent.click(await page().findByRole("combobox", { name: t("routines.form.when") }));
    await expect(await page().findByRole("option", { name: t("routines.form.start.event") })).toBeVisible();
  },
});

/** Saved Telegram routines that hear no bot: each row says what is missing, and the open one has the way out. */
export const TelegramNotHeard: StoryObj = {
  ...screen(path, {
    prepare: (api) => {
      const list = api.routines.list;
      api.routines.list = async (orgId) =>
        (await list(orgId)).map((r, i) => ({
          ...r,
          active: true,
          state: "active",
          trigger: { type: "event", event: "telegram.message", lacks: i % 2 ? "bot" : "access" },
        }));
    },
    play: async (context) => {
      const { t } = storyI18n(context);
      await openWeekly();
      await expect(await page().findByRole("dialog")).toHaveTextContent(t("routines.form.start.telegram"));
    },
  }),
  parameters: {
    layout: "fullscreen",
    covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx", "components/TelegramTrigger.tsx"] },
  },
};

/** Telegram picked with no bot connected, back from the app store: what is missing and the way to it. */
export const TelegramWithoutABot: StoryObj = {
  ...screen(path, {
    play: async (context) => {
      const { t } = storyI18n(context);
      await openNew(context);
      await userEvent.click(await page().findByRole("combobox", { name: t("routines.form.when") }));
      await userEvent.click(await page().findByRole("option", { name: t("routines.form.start.telegram") }));
      const store = await page().findByRole("dialog", { name: t("appStore.title") }, { timeout: 5000 });
      await userEvent.click(within(store).getByRole("button", { name: t("common.close") }));
      await expect(await page().findByText(t("routines.form.noTelegram"))).toBeVisible();
    },
  }),
  parameters: {
    layout: "fullscreen",
    covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx", "components/TelegramTrigger.tsx"] },
  },
};

async function openWeekly() {
  const row = await page().findByText("Weekly summary", {}, { timeout: 5000 });
  await userEvent.click(row);
  await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
}

/** A row opened: its instructions and settings, with Runs beside them. */
export const RoutineDetails: StoryObj = screen(path, { play: openWeekly });

/** A weekly run found no AI: another waits in Runs, above the failed one, with nothing to stop. */
export const RunWaitsForAi: StoryObj = screen(path, {
  prepare: (api) => {
    const list = api.routines.list;
    api.routines.list = async (orgId) =>
      (await list(orgId)).map((r) => ({ ...r, state: "failing" as const, failuresInRow: 1 }));
    api.routines.runs = async () => [
      routineRun({ at: "2026-10-12T12:01:00Z", status: "queued", code: "waiting_ai_back" }),
      routineRun({ at: "2026-10-12T12:00:00Z", status: "failed", code: "no_ai" }),
    ];
  },
  play: async (context) => {
    const { t } = storyI18n(context);
    await openWeekly();
    await userEvent.click(page().getByRole("tab", { name: new RegExp(`^${t("routines.panel.tabs.runs")}`) }));
    await expect(await page().findByText(t("routines.outcome.waitingAiBack"))).toBeVisible();
  },
});

/** The models a routine can think with: its agent's first, with which one that is, then those of the agent's AI. */
export const RoutineModelChoices: StoryObj = screen(path, {
  prepare: (api) => {
    const { list, model } = api.routines;
    api.routines.list = async (orgId) =>
      (await list(orgId)).map((r) => ({ ...r, brain: { kind: "claude_code", machineName: null } }));
    api.routines.model = async (orgId, id) => ({ ...(await model(orgId, id)), ...onClaudeCode });
  },
  play: async (context) => {
    const { t } = storyI18n(context);
    await openWeekly();
    const field = await page().findByRole("combobox", { name: t("routines.panel.model") });
    await waitFor(() => expect(field).toBeEnabled());
    await userEvent.click(field);
    await expect(await page().findByRole("option", { name: "Haiku" })).toBeVisible();
  },
});

/** An agent on a Claude account of a computer: what its list holds. */
const onClaudeCode: RoutineModelView = {
  brain: "claude_code",
  agentModel: null,
  options: FAKE_BRAIN_OPTIONS.filter((o) => o.kind === "claude_code"),
  provider: null,
  endpointKey: null,
};

export const LongRoutineDetails: StoryObj = screen(path, {
  state: (s) => {
    for (const agent of s.agents) agent.name = "OperationsAndCustomerExperienceAcrossInternationalMarkets";
    return s;
  },
  prepare: (api) => {
    const list = api.routines.list;
    api.routines.list = async (org) =>
      (await list(org)).map((r) => ({
        ...r,
        prompt:
          "Review the week in the support and product channels.\n\nSummarize what changed, list unresolved issues and identify who will follow up. Keep the report short and link to each discussion.",
      }));
  },
  play: openWeekly,
});

async function openWhen(context: Context) {
  const { t } = storyI18n(context);
  await openWeekly();
  await userEvent.click(await page().findByRole("button", { name: new RegExp(`^${t("routines.panel.when")}: `) }));
  await expect(await page().findByRole("dialog", { name: t("routines.panel.when") })).toBeVisible();
}

export const EditSchedule: StoryObj = screen(path, { play: openWhen });

/** Switching from a schedule to an event: the routine and the service have separate save actions. */
export const EditEventTrigger: StoryObj = {
  ...screen(path, {
    play: async (context) => {
      const { t } = storyI18n(context);
      await openWhen(context);
      await userEvent.click(await page().findByRole("combobox", { name: t("routines.form.when") }));
      await userEvent.click(await page().findByRole("option", { name: t("routines.form.start.event") }));
      await expect(await page().findByRole("combobox", { name: t("routines.form.event") })).toBeVisible();
    },
  }),
  parameters: {
    layout: "fullscreen",
    covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx", "components/EventWebhookSetup.tsx"] },
  },
};

export const AdjustSchedule: StoryObj = screen(path, {
  play: async (context) => {
    const { t } = storyI18n(context);
    await openWhen(context);
    await userEvent.click(await page().findByRole("button", { name: t("routines.form.adjust") }));
  },
});

/** Its details opened, then what `then` opens in them. */
const openScripted = (then?: (context: Context) => Promise<void>) => async (context: Context) => {
  await userEvent.click(await page().findByText(SCRIPTED, {}, { timeout: 5000 }));
  await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  await then?.(context);
};

async function showHabit(context: Context) {
  const { t } = storyI18n(context);
  await userEvent.click(
    await page().findByRole("tab", { name: new RegExp(`^${t("routines.panel.tabs.runs")}`) }, { timeout: 5000 }),
  );
  await expect(await page().findByRole("region", { name: t("routines.script.title") })).toBeVisible();
}

async function habitActions(context: Context) {
  const { t } = storyI18n(context);
  await showHabit(context);
  const habit = within(await page().findByRole("region", { name: t("routines.script.title") }));
  await userEvent.click(habit.getByRole("button", { name: t("common.more") }));
}

const scriptCovers = {
  covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx", "components/RoutineScript.tsx"] },
};

/** The habit permission and the date it became active. */
export const RoutineRunsAsScript: StoryObj = {
  ...screen(path, { prepare: scripted(), play: openScripted() }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** The run history shows the habit’s results and offers its actions in one menu. */
export const HabitDetails: StoryObj = {
  ...screen(path, { prepare: scripted(), play: openScripted(showHabit) }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** A script tested beside its agent: how many runs matched so far, and Stop the test. */
export const RoutineTestingAScript: StoryObj = {
  ...screen(path, {
    prepare: scripted({ status: "shadow", agreements: 1, finished: 0, escalated: 0, promotedAt: null }),
    play: openScripted(showHabit),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** A routine a habit fits, as every new one is: its switch off, and what turning it on lets its agent do. */
export const RoutineMayBecomeAHabit: StoryObj = {
  ...screen(path, {
    prepare: allowHabits(false),
    play: openScripted(async (context) => {
      const { t } = storyI18n(context);
      await expect(
        await page().findByRole("switch", { name: t("routines.script.allow") }, { timeout: 5000 }),
      ).not.toBeChecked();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** Habits turned on, none written yet: its agent is asked after a later run. */
export const RoutineHabitsOn: StoryObj = {
  ...screen(path, {
    prepare: allowHabits(true),
    play: openScripted(async (context) => {
      const { t } = storyI18n(context);
      await expect(
        await page().findByRole("switch", { name: t("routines.script.allow") }, { timeout: 5000 }),
      ).toBeChecked();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** The script's code, with what it does in its agent's words and the reads it names. */
export const RoutineScriptCode: StoryObj = {
  ...screen(path, {
    prepare: scripted(),
    play: openScripted(async (context) => {
      const { t } = storyI18n(context);
      await habitActions(context);
      await userEvent.click(await page().findByRole("menuitem", { name: t("routines.script.see") }, { timeout: 5000 }));
      await expect(
        await page().findByRole(
          "dialog",
          { name: t("routines.script.codeTitle", { name: SCRIPTED }) },
          { timeout: 5000 },
        ),
      ).toBeVisible();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** Back to the agent, asked once. */
export const RoutineScriptBackToAgent: StoryObj = {
  ...screen(path, {
    prepare: scripted(),
    play: openScripted(async (context) => {
      const { t } = storyI18n(context);
      await habitActions(context);
      await userEvent.click(
        await page().findByRole("menuitem", { name: t("routines.script.undo") }, { timeout: 5000 }),
      );
      await expect(
        await page().findByRole(
          "dialog",
          { name: t("routines.script.undoTitle", { name: SCRIPTED }) },
          { timeout: 5000 },
        ),
      ).toBeVisible();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** Its runs, newest first: done by the script without AI, handed to the agent, tested beside it, before it. */
export const RoutineScriptRuns: StoryObj = {
  ...screen(path, {
    prepare: scripted({}, SCRIPT_RUNS),
    play: openScripted(async (context) => {
      const { t } = storyI18n(context);
      await userEvent.click(
        await page().findByRole("tab", { name: new RegExp(`^${t("routines.panel.tabs.runs")}`) }, { timeout: 5000 }),
      );
      // Both runs the habit did alone carry the mark: its silence and its report.
      const alone = await page().findAllByText(t("routines.script.run.alone"), {}, { timeout: 5000 });
      await expect(alone).toHaveLength(2);
      await expect(alone[0]).toBeVisible();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};
