import { expect, test } from "bun:test";
import type {
  ApiClient,
  CodeSession,
  ComputerDevice,
  Issue,
  ManagedTask,
  Memory,
  PhoneDevice,
  Routine,
  UsageQueueRow,
  WorkView,
} from "@agenteschat/client";
import type { ReactNode } from "react";
import { fakeDevicesOf, fakeMachinesOf } from "../../../web/test/fake-api";
import { ADA_ID, controls, ENG_ID, type FakeState, meWithRole, on, press, seedState, show, words } from "../render";
import { longWork, managedTask, message, notification } from "./fixtures";

const { MemoryFix } = await import("../../src/features/agents/AgentProfileScreen");
const { UsagePauseCard } = await import("../../src/features/ai/UsagePauseCard");
const { RowPartContext } = await import("../../src/features/chat/look");
const { MessageWorkLine } = await import("../../src/features/chat/WorkLine");
const { PeopleScreen } = await import("../../src/features/coding/PeopleScreen");
const { DeviceNoticeActions } = await import("../../src/features/devices/notices");
const { PhoneScreen } = await import("../../src/features/devices/PhoneScreen");
const { IssueScreen } = await import("../../src/features/issues/IssueScreen");
const { QueueSheet } = await import("../../src/features/queue/QueueSheet");
const { UsageQueueSheet } = await import("../../src/features/queue/UsageQueueSheet");
const { RoutineScreen } = await import("../../src/features/routines/RoutineScreen");
const { SheetHostProvider } = await import("../../src/features/shared/SheetHost");
const { AgentTasksScreen } = await import("../../src/features/task-manager/AgentTasksScreen");
const { TaskScreen } = await import("../../src/features/task-manager/TaskScreen");

const AT = new Date().toISOString();
const inSheet = (ui: ReactNode) => <SheetHostProvider>{ui}</SheetHostProvider>;

/** The seed's own answer to this read, with these changes. */
const running = (api: ApiClient) => {
  const { get } = api.issues;
  api.issues = {
    ...api.issues,
    get: async (...args) => {
      const issue: Issue = await get(...args);
      return { ...issue, work: issue.work && { ...issue.work, runId: "r1" } };
    },
  };
};
const routineIs = (over: Partial<Routine>) => (api: ApiClient) => {
  const { list } = api.routines;
  api.routines = { ...api.routines, list: async (org) => (await list(org)).map((r) => ({ ...r, ...over, id: "rt" })) };
};
const queued = (api: ApiClient) => {
  const machines = fakeMachinesOf.get(api);
  const where = { channelId: ENG_ID, threadId: null };
  const turn = { runId: "r1", agentId: ADA_ID, purpose: { kind: "person" as const, userId: "u-joao" }, where };
  machines?.pair({ id: "m1", name: "Studio" });
  machines?.setQueue({
    machineId: "m1",
    name: "Studio",
    working: [{ ...turn, startedAt: AT, estimatedEndAt: null, canStop: true }],
    waiting: [],
  });
};
const session = { id: "s1", channelId: ENG_ID, agentId: ADA_ID, createdBy: "u-walter", worktree: { state: "ready" } };
const coding =
  (over: Partial<CodeSession> = {}) =>
  (api: ApiClient) => {
    api.code = { ...api.code, get: async () => ({ ...session, ...over }) as CodeSession };
  };
const phoneInUse = (api: ApiClient) => {
  const phone = {
    id: "p1",
    platform: "android",
    phoneKind: "device",
    name: "Pixel 8",
    description: "",
    model: "Pixel 8",
    osVersion: "16",
    hostMachineId: "m1",
    ownerUserId: "u-walter",
    audience: { mode: "owner", userIds: [], roleIds: [] },
    status: { kind: "in_use", agentId: ADA_ID, agentName: "Ada", userId: null, userName: null, since: AT },
    transport: "usb",
    lastSeenAt: AT,
    mayUse: true,
    mayManage: true,
  } as PhoneDevice;
  const computer = { id: "m1", machineKind: "connected", name: "Studio", status: { kind: "ready" }, phones: [phone] };
  fakeDevicesOf.get(api)?.set({ devices: [computer as unknown as ComputerDevice], requests: [] });
};
const waitingRun = { runId: "r1", agentId: ADA_ID, forUserId: "u-walter", percent: 96, plan: "Claude", window: "week" };
const paused = message({
  id: "m1",
  channelId: ENG_ID,
  author: { type: "agent", id: ADA_ID },
  meta: { actionCard: { kind: "usage_paused", state: "paused", ...waitingRun } },
});
const inUse = notification({ id: "n1", kind: "device.in_use", source: { phoneId: "p1", label: "Pixel 8" } } as never);
const memory = { id: "k1", agentId: ADA_ID, text: "Invoices go out on Mondays" } as Memory;
const task = (over: Partial<ManagedTask>) => managedTask({ agentId: ADA_ID, channelId: ENG_ID, ...over });
const tasks =
  (...list: ManagedTask[]) =>
  (state: FakeState) => {
    state.taskManager = { tasks: list, ended: [], activity: {} };
  };
const usageLine = (state: FakeState) => {
  const row = { runId: "r1", kind: "conversation", channelId: ENG_ID, channelName: "eng", channelKind: "channel" };
  const asks = { askers: ["u-walter"], since: AT, after: { count: 0, names: [] }, state: "queued", mayStop: true };
  const rows = [{ ...row, ...asks, threadId: null, messageId: "m1", title: null } as UsageQueueRow];
  const line = { agentId: ADA_ID, reason: "plan" as const, plan: "Claude", resetsAt: null, sharedWith: [], hidden: 0 };
  state.usageQueues = { [ADA_ID]: { ...line, rows, mayStopAll: true, closed: [] } };
};
const inMessage = (work: WorkView) => (
  <RowPartContext.Provider value={0}>
    <MessageWorkLine message={{ ...message({ id: "m1", channelId: ENG_ID }), longWork: work }} canMove={false} />
  </RowPartContext.Provider>
);
const fix = (
  <MemoryFix memory={memory} agentId={ADA_ID} agentName="Ada" g="" source="" onSee={undefined} onDone={() => {}} />
);

interface Ask {
  ui: ReactNode;
  seed?: (state: FakeState) => void;
  server?: (api: ApiClient) => void;
  /** What is pressed, one after the other, to be asked. */
  press: (string | RegExp)[];
  title: string;
  /** What the alert's two buttons say. */
  keep?: string;
  yes: string;
  /** What goes to the server once agreed. */
  method: string;
  sent: unknown[][];
}
const stop = { yes: "Stop", method: "agents.cancelRun", sent: [["r1"]] };
/** A task's stop: the agents it asked stop with it. */
const stopTask = { ...stop, sent: [["r1", undefined, true]] };

const ASKS: [string, Ask][] = [
  [
    "stopping a task's work from its menu",
    {
      ...stop,
      ui: <IssueScreen number={129} />,
      server: running,
      press: ["More options", "Stop"],
      title: "Stop “Timeout no agendamento em horários de pico”?",
    },
  ],
  [
    "cancelling a task",
    {
      ui: <IssueScreen number={129} />,
      press: ["More options", "Cancel task"],
      title: "Cancel task #129?",
      keep: "Back",
      yes: "Cancel task",
      method: "issues.update",
      sent: [[expect.any(String), { status: "canceled" }]],
    },
  ],
  [
    "deleting a task",
    {
      ui: <IssueScreen number={129} />,
      press: ["More options", "Delete task"],
      title: "Delete task #129?",
      yes: "Delete",
      method: "issues.delete",
      sent: [[expect.any(String)]],
    },
  ],
  [
    "stopping a routine's run",
    {
      ui: <RoutineScreen id="rt" />,
      server: routineIs({ name: "Morning digest", state: "running" }),
      press: ["Stop"],
      title: "Stop “Morning digest”?",
      yes: "Stop",
      method: "routines.stop",
      sent: [["rt"]],
    },
  ],
  [
    "stopping a run in a computer's line",
    {
      ...stopTask,
      ui: inSheet(<QueueSheet machineId="m1" />),
      server: queued,
      press: ["Stop"],
      title: "Stop “answering João”?",
    },
  ],
  [
    "not running what waits for a limit",
    {
      ...stop,
      ui: inSheet(<UsagePauseCard message={paused} />),
      press: ["More options", "Don't run it"],
      title: "Don't run this request?",
      yes: "Don't run it",
    },
  ],
  [
    "not running one request of an agent's line",
    {
      ...stop,
      ui: inSheet(<UsageQueueSheet agentId={ADA_ID} />),
      seed: usageLine,
      press: ["Don't run it"],
      title: "Don't run this request?",
      yes: "Don't run it",
    },
  ],
  [
    "dropping an agent's whole line",
    {
      ui: inSheet(<UsageQueueSheet agentId={ADA_ID} />),
      seed: usageLine,
      press: ["Don't run any"],
      title: "Don't run this one?",
      keep: "Keep",
      yes: "Yes, don't run",
      method: "agents.cancelUsageQueue",
      sent: [[ADA_ID]],
    },
  ],
  [
    "taking someone out of a code session",
    {
      ui: <PeopleScreen sessionId="s1" />,
      server: coding(),
      press: [/João/],
      title: "Take João out of the session?",
      yes: "Take out",
      method: "chat.removeMember",
      sent: [[ENG_ID, { userId: "u-joao" }]],
    },
  ],
  [
    "leaving a code session",
    {
      ui: <PeopleScreen sessionId="s1" />,
      server: coding({ createdBy: "u-joao" }),
      press: [/Leave/],
      title: "Leave the session?",
      yes: "Leave",
      method: "chat.removeMember",
      sent: [[ENG_ID, { userId: "u-walter" }]],
    },
  ],
  [
    "stopping who uses a phone, on its page",
    {
      ui: <PhoneScreen phoneId="p1" />,
      server: phoneInUse,
      press: ["Stop Ada"],
      title: "Stop Ada on Pixel 8?",
      yes: "Stop",
      method: "devices.stopPhone",
      sent: [["p1"]],
    },
  ],
  [
    "stopping who uses a phone, from the inbox",
    {
      ui: <DeviceNoticeActions item={inUse} />,
      server: phoneInUse,
      press: ["Stop"],
      title: "Stop the use of Pixel 8?",
      yes: "Stop",
      method: "devices.stopPhone",
      sent: [["p1"]],
    },
  ],
  [
    "forgetting a memory",
    {
      ui: fix,
      press: ["Forget this"],
      title: "Forget this?",
      yes: "Forget",
      method: "memory.setArchived",
      sent: [["k1", true]],
    },
  ],
  [
    "stopping work from its card in a message",
    {
      ...stop,
      ui: inMessage(longWork({ agentId: ADA_ID, channelId: ENG_ID })),
      press: ["Stop"],
      title: "Stop “Move the reminders”?",
    },
  ],
  [
    "stopping a task on its screen",
    {
      ...stopTask,
      ui: <TaskScreen runId="r1" />,
      seed: tasks(task({})),
      press: ["Stop task"],
      title: "Stop “Check the invoices”?",
    },
  ],
  [
    "stopping every task of an agent, by how many",
    {
      ...stop,
      ui: <AgentTasksScreen agentId={ADA_ID} from={null} />,
      seed: tasks(task({}), task({ runId: "r2", label: "Send the report" }), task({ runId: "r3", canStop: false })),
      press: ["Stop all 2 tasks"],
      title: "Stop Ada's 2 tasks?",
      yes: "Stop 2",
      sent: [
        ["r1", undefined, undefined],
        ["r2", undefined, undefined],
      ],
    },
  ],
];

test.each(ASKS)("%s asks first, and sends nothing until agreed", async (_, ask) => {
  const calls: unknown[][] = [];
  const state = seedState();
  ask.seed?.(state);
  await show(ask.ui, {
    state,
    server: (api) => {
      ask.server?.(api);
      const [area, method] = ask.method.split(".") as [keyof ApiClient, string];
      const part = api[area] as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      const answer = part[method];
      const send = async (org: unknown, ...args: unknown[]) => {
        calls.push(args);
        return answer?.(org, ...args);
      };
      Object.assign(api, { [area]: { ...part, [method]: send } });
    },
  });
  for (const name of ask.press) await press(name);
  expect(on().getByRole("alertdialog").getAttribute("aria-label")).toBe(ask.title);
  await press(ask.keep ?? "Cancel");
  expect(calls).toEqual([]);
  for (const name of ask.press) await press(name);
  await press(ask.yes);
  expect(calls).toEqual(ask.sent);
});

test("nobody takes out the agent or who opened a code session, and only who runs it takes out the others", async () => {
  const offers = async (createdBy: string, permissions: string[]) => {
    const state = seedState();
    meWithRole(state, permissions);
    await show(<PeopleScreen sessionId="s1" />, { state, server: coding({ createdBy }) });
    expect(words()).toContain("Ada");
    return controls().filter((name) => /Take|Leave|Remove/.test(name));
  };
  expect(await offers("u-walter", [])).toEqual(["Remove João from the session", "Remove Atlas from the session"]);
  expect(await offers("u-joao", [])).toEqual([expect.stringContaining("Leave")]);
});
