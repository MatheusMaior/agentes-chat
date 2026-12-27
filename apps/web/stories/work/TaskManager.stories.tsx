import type { EndedTask, ManagedTask, TaskManagerView, TaskSteps } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen, openMenu, openMenuOnHover, press } from "../plays";

const meta = {
  title: "Web/Work/Task manager",
  parameters: {
    covers: {
      route: "/org/$orgId/task-manager",
      files: ["components/tasks/TaskPanel.tsx", "components/tasks/TaskBits.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/task-manager`;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const using = (tool: string, detail: string, connector: string | null = null, service: string | null = null) => ({
  tool,
  detail,
  connector,
  service,
  serviceIcon: null,
  at: ago(0),
});

const task = (over: Partial<ManagedTask> & Pick<ManagedTask, "runId" | "agentId">): ManagedTask => ({
  channelId: ENG_ID,
  channelKind: "channel",
  channelName: "eng",
  threadId: null,
  status: "running",
  startedAt: ago(5),
  createdAt: ago(5),
  label: null,
  background: false,
  routine: null,
  plan: null,
  requester: { userId: "u-walter", name: "Walter" },
  brain: "model",
  machine: null,
  now: null,
  steps: 1,
  pendingMessageIds: [],
  canStop: true,
  ...over,
});

const ended = (over: Partial<EndedTask> & Pick<EndedTask, "runId" | "agentId" | "status">): EndedTask => ({
  channelId: ENG_ID,
  channelKind: "channel",
  channelName: "eng",
  threadId: null,
  label: null,
  background: false,
  routine: null,
  startedAt: ago(90),
  finishedAt: ago(84),
  stoppedBy: null,
  ...over,
});

const line = (peak: number) => Array.from({ length: 60 }, (_, i) => (i % 7 === 0 ? peak : 1));

/** Ada fixes a link and waits for an approval on a PR while a routine of hers runs; Atlas looks into a slow API. */
const busy = (): TaskManagerView => ({
  tasks: [
    task({
      runId: "r-link",
      agentId: ADA_ID,
      label: "Fix the cancel link",
      now: using("browser_do", "cancel page"),
      startedAt: ago(6),
      createdAt: ago(6),
    }),
    task({
      runId: "r-pr",
      agentId: ADA_ID,
      status: "waiting_approval",
      label: "Review PR #231",
      requester: { userId: "u-joao", name: "João" },
      now: using("github_merge_pull_request", "PR #231", "GitHub", "github"),
      startedAt: ago(18),
      createdAt: ago(18),
    }),
    task({
      runId: "r-api",
      agentId: ATLAS_ID,
      label: "Look into the slow API",
      now: using("run_code", "slow queries"),
      startedAt: ago(41),
      createdAt: ago(41),
    }),
    task({
      runId: "r-backup",
      agentId: ADA_ID,
      background: true,
      routine: { id: "rt-backup", name: "Backups" },
      channelName: null,
      requester: null,
      now: using("run_code", "checking files"),
      startedAt: ago(10),
      createdAt: ago(10),
    }),
  ],
  ended: [
    ended({ runId: "r-week", agentId: ATLAS_ID, status: "done", label: "Weekly summary" }),
    ended({
      runId: "r-tickets",
      agentId: ADA_ID,
      status: "canceled",
      label: "Answer the tickets",
      stoppedBy: { userId: "u-joao", name: "João" },
      startedAt: ago(91),
      finishedAt: ago(85),
    }),
  ],
  activity: { [ADA_ID]: line(4), [ATLAS_ID]: line(2) },
});

const linkSteps = (): TaskSteps => ({
  run: { createdAt: ago(6), finishedAt: null },
  steps: [
    {
      seq: 1,
      kind: "tool_call",
      data: { name: "browser_do", toolUseId: "u1", detail: "cancel page" },
      createdAt: ago(5),
    },
    { seq: 2, kind: "tool_result", data: { toolUseId: "u1", content: "Opened the page." }, createdAt: ago(4) },
    { seq: 3, kind: "tool_call", data: { name: "list_issues", toolUseId: "u2" }, createdAt: ago(3) },
  ],
});

export const Overview: StoryObj = screen(path, { state: { taskManager: { ...busy(), paused: null } } });

const noCredit = (runId: string, agentId: string, label: string) =>
  ended({ runId, agentId, label, status: "failed", stopped: "credit", canContinue: true });

/** What a lack of credit stopped, in the list of what ended: why, Continue on each and one button for all. */
export const StoppedNoCredit: StoryObj = screen(path, {
  state: {
    taskManager: {
      ...busy(),
      ended: [
        noCredit("r-cancel", ADA_ID, "Fix the cancel link"),
        noCredit("r-notes", ATLAS_ID, "Draft the release notes"),
        { ...noCredit("r-theirs", ADA_ID, "Review pull request 231"), canContinue: false },
        ...busy().ended,
      ],
      stoppedEarlier: [
        { ...noCredit("r-digest", ATLAS_ID, "Summarize the week's reviews"), finishedAt: ago(4 * 24 * 60) },
      ],
    },
  },
});

/** Ada's card chosen as the page opens (`?agent=`): her tasks alone. */
export const OneAgent: StoryObj = screen(`${path}?agent=${ADA_ID}`, { state: { taskManager: busy() } });

/** A task's steps open beside the list (`?task=`). */
export const StepsOpen: StoryObj = screen(`${path}?task=r-link`, {
  state: { taskManager: busy(), taskSteps: { "r-link": linkSteps() } },
});

export const NothingRunning: StoryObj = screen(path, {
  state: { taskManager: { tasks: [], ended: [], activity: {} } },
});

/** An admin paused every agent: who and since when first among what waits, with Resume; their tasks say Paused. */
export const EveryonePaused: StoryObj = screen(path, {
  state: {
    taskManager: {
      ...busy(),
      paused: { at: ago(2), by: { userId: "u-joao", name: "João" } },
      tasks: busy().tasks.map((t) =>
        t.status === "running"
          ? {
              ...t,
              status: "waiting_input" as const,
              held: "computer_busy" as const,
              work: null,
              wait: {
                code: "agents_paused",
                key: null,
                plan: null,
                model: null,
                scope: null,
                percent: null,
                window: null,
                resetsAt: null,
                canContinue: false,
              },
            }
          : t,
      ),
    },
  },
});

const menus = {
  layout: "fullscreen",
  covers: {
    route: "/org/$orgId/task-manager",
    files: ["pages/TaskManagerPage.tsx", "components/tasks/TaskBits.tsx"],
  },
};

/** An agent's row ⋯: stop everything it is doing. */
export const AgentMenu: StoryObj = {
  ...screen(path, {
    state: { taskManager: busy() },
    play: async () => {
      await openMenu("More actions: Ada");
    },
  }),
  parameters: menus,
};

/** Stop all of Ada's tasks asks first: what happens, and why, for her to read. */
export const StopAllAsks: StoryObj = {
  ...screen(path, {
    state: { taskManager: busy() },
    play: async () => {
      await openMenu("More actions: Ada");
      await press("Stop all of Ada's tasks", "menuitem");
      await dialogOpen(/^Stop Ada's \d+ tasks\?$/);
    },
  }),
  parameters: menus,
};

/** A task's ⋯: open it in its conversation, see its steps, stop it. */
export const TaskMenu: StoryObj = {
  ...screen(`${path}?agent=${ADA_ID}`, {
    state: { taskManager: busy() },
    play: async () => {
      await openMenuOnHover("More actions: Fix the cancel link", ".tm-row");
    },
  }),
  parameters: menus,
};

/** Ada's card chosen, and "Stop all of Ada's tasks" asking first: what happens, and a reason she reads. */
export const StopEverythingConfirm: StoryObj = screen(`${path}?agent=${ADA_ID}`, {
  state: { taskManager: busy() },
  play: async () => {
    const page = within(document.body);
    const [stop] = await page.findAllByRole("button", { name: "Stop all of Ada's tasks" }, { timeout: 5000 });
    await userEvent.click(stop as HTMLElement);
    await expect(await page.findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Atlas's task held by its plan's limit: its state is the way to what holds it (the usage page), underlined on hover. */
export const WaitLeadsToWhatHoldsIt: StoryObj = {
  ...screen(`${path}?agent=${ATLAS_ID}`, {
    state: {
      taskManager: {
        ...busy(),
        tasks: [
          ...busy().tasks,
          task({
            runId: "r-notes",
            agentId: ATLAS_ID,
            status: "waiting_input",
            held: "plan",
            label: "Draft the release notes",
            brain: "claude_code",
            startedAt: ago(30),
            createdAt: ago(30),
            wait: {
              code: "plan_limit",
              key: "plan:m1:claude_code:a1",
              plan: "Claude",
              model: null,
              scope: null,
              percent: null,
              window: null,
              resetsAt: new Date(NOW.getTime() + 3 * 3600_000).toISOString(),
              canContinue: false,
            },
          }),
        ],
      },
    },
  }),
  parameters: { pseudo: { hover: [".tm-lead"] } },
};

/** Ada's one task waits on you: her row's count opens it, underlined on hover, as the task's own wait does. */
export const OneWaitOnYouLeadsToIt: StoryObj = {
  ...screen(path, {
    state: {
      taskManager: { ...busy(), tasks: busy().tasks.filter((x) => x.agentId !== ADA_ID || x.runId === "r-pr") },
    },
  }),
  parameters: { pseudo: { hover: [".tm-row--agent .tm-lead"] } },
};
