import { afterEach, expect, test } from "bun:test";
import type { PubSub } from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import type { FakeReply } from "@agenteschat/providers/testing";
import {
  createDashboard,
  createDashboardToolSource,
  type DashboardDeps,
  drainOutbox,
  fireDueRoutines,
  insertWidget,
  refreshWidgetNow,
  retryStoppedWidgets,
} from "../src";
import { runTeamWatch } from "../src/team-watch";
import { type Fixture, setup } from "./fixtures";
import { notificationsOf, routineDeps, routineRow } from "./routine-fixtures";

/** ADR 0135 §6, addendum of 2026-12-24: a stopped widget gets one more try by itself. */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const HOUR = 3600_000;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR);
const dash = (): DashboardDeps => ({ db: f.db, pubsub: f.pubsub, context: f.context });
const update = (input: Record<string, unknown>): FakeReply => ({
  chunks: [],
  toolUses: [{ name: "update_widget", input }],
});
const GOOD = update({ data: { kind: "kpi", value: 7 }, summary: "7 orders" });
const DOWN = update({ failed: "The orders page didn't answer.", summary: "" });

/** What the agent does on each update from now on. */
let reply: FakeReply;
async function start(options: Parameters<typeof setup>[0] = {}) {
  const deps = { db: undefined as unknown as Database, pubsub: undefined as unknown as PubSub } as DashboardDeps;
  reply = DOWN;
  f = await setup({
    ...options,
    toolSources: [createDashboardToolSource(deps)],
    reply: (req: ModelRequest) => {
      const said = JSON.stringify(req.messages);
      return said.includes("Updated:") || said.includes("Recorded:") ? { chunks: ["Ok."] } : reply;
    },
  });
  deps.db = f.db;
  deps.pubsub = f.pubsub;
}

async function widget(schedule: "day" | "manual" = "day") {
  const board = await createDashboard(dash(), f.owner.id, f.org.id, {
    title: "Orders",
    audience: "private",
    editPolicy: "owner",
  });
  return insertWidget(dash(), {
    orgId: f.org.id,
    dashboardId: board.id,
    agentId: f.agent.id,
    title: "Orders today",
    prompt: "Orders today.",
    format: "kpi",
    schedule,
    spec: { kind: "kpi", value: 1 },
    createdByUserId: f.owner.id,
  });
}

const setRoutine = (id: string, set: Partial<typeof schema.routines.$inferInsert>) =>
  f.db.update(schema.routines).set(set).where(eq(schema.routines.id, id));

/** Its schedule comes due at `at`, and what it queued runs. */
async function runDue(at: Date) {
  await fireDueRoutines(routineDeps(f), new Date(at.getTime() + HOUR / 4));
  await drainOutbox(f.db, f.handlers);
}

/** A widget whose fifth failure in a row just stopped it, through a real update. */
async function stoppedWidget() {
  const w = await widget();
  const routineId = w.routineId ?? "";
  await setRoutine(routineId, { failuresInRow: 4, nextRunAt: new Date(Date.now() - HOUR) });
  await runDue(new Date());
  expect(await routineRow(f, routineId)).toMatchObject({ active: false, pausedReason: "failing", failuresInRow: 5 });
  return { id: w.id, routineId };
}

const widgetRow = async (id: string) =>
  (await f.db.select().from(schema.dashboardWidgets).where(eq(schema.dashboardWidgets.id, id)))[0];
const runsOf = async (routineId: string) =>
  (await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routineId))).length;

test("the try comes 20 hours after it stopped; a good update brings the schedule back with a clean count", async () => {
  await start();
  const w = await stoppedWidget();
  expect(await retryStoppedWidgets(dash(), inHours(19))).toBe(0);
  expect(await retryStoppedWidgets(dash(), inHours(24 * 31))).toBe(0);
  const at = inHours(21);
  expect(await retryStoppedWidgets(dash(), at)).toBe(1);
  expect(await routineRow(f, w.routineId)).toMatchObject({ active: true, nextRunAt: at, failuresInRow: 5 });
  const audit = (await f.db.select().from(schema.auditLog)).filter((a) => a.action === "routine.resumed");
  expect(audit).toMatchObject([{ actorType: "system", targetId: w.routineId }]);

  reply = GOOD;
  await runDue(at);
  expect(await widgetRow(w.id)).toMatchObject({ status: "ok", failureCode: null, spec: { value: 7 } });
  const routine = await routineRow(f, w.routineId);
  expect(routine).toMatchObject({ active: true, pausedReason: null, failuresInRow: 0 });
  expect(routine.nextRunAt?.getTime()).toBeGreaterThan(at.getTime());
});

test("a second failure stops it after one run, and only a person starts it again", async () => {
  await start({ rightHand: true });
  const w = await stoppedWidget();
  const at = inHours(21);
  await retryStoppedWidgets(dash(), at);
  await runDue(at);
  const stopped = { active: false, nextRunAt: null, pausedReason: "failing", failuresInRow: 6 };
  expect(await routineRow(f, w.routineId)).toMatchObject(stopped);
  expect(await widgetRow(w.id)).toMatchObject({ status: "failed", failureCode: "failing" });
  expect(await runsOf(w.routineId)).toBe(2);
  expect(await notificationsOf(f, "widget_failed")).toHaveLength(1);

  // Nothing tries it again, even with every failure from outside.
  await f.db.update(schema.agentRuns).set({ status: "failed", error: "provider_error: down@Example: 529" });
  await f.db.insert(schema.routineRuns).values(
    [1, 2, 3].map((n) => ({
      orgId: f.org.id,
      routineId: w.routineId,
      at: inHours(-n),
      trigger: "schedule",
      status: "failed",
      code: "lost",
      finishedAt: inHours(-n),
    })),
  );
  await runTeamWatch(f.jobDeps, f.org.id, inHours(1));
  expect(await retryStoppedWidgets(dash(), inHours(48))).toBe(0);
  expect(await routineRow(f, w.routineId)).toMatchObject(stopped);

  await refreshWidgetNow(dash(), f.owner.id, f.org.id, w.id);
  expect(await routineRow(f, w.routineId)).toMatchObject({ active: true, failuresInRow: 0 });
});

test("a long outage doesn't spend the try early, and Update now while it waits starts the count over", async () => {
  await start({ rightHand: true });
  const w = await widget();
  const routineId = w.routineId ?? "";
  await setRoutine(routineId, { active: false, nextRunAt: null, pausedReason: "failing", failuresInRow: 5 });
  await f.db.insert(schema.routineRuns).values(
    [1, 2, 3, 4, 5].map((n) => ({
      orgId: f.org.id,
      routineId,
      at: inHours(-n),
      trigger: "schedule",
      status: "failed",
      code: "lost",
      finishedAt: inHours(-n),
    })),
  );
  await runTeamWatch(f.jobDeps, f.org.id, inHours(1));
  expect(await routineRow(f, routineId)).toMatchObject({ active: false, failuresInRow: 5 });
  expect(await retryStoppedWidgets(dash(), inHours(21))).toBe(1);
  expect(await routineRow(f, routineId)).toMatchObject({ active: true, pausedReason: null, failuresInRow: 5 });
  await refreshWidgetNow(dash(), f.owner.id, f.org.id, w.id);
  expect(await routineRow(f, routineId)).toMatchObject({ active: true, failuresInRow: 0 });
});

test("no try when only a person can fix it, whoever says so: the agent, a refused call or the run's error", async () => {
  await start();
  reply = update({ failed: "The shop isn't connected for me.", needs_person: true, summary: "" });
  const said = await stoppedWidget();
  reply = DOWN;
  const refused = await stoppedWidget();
  const noAccess = await stoppedWidget();
  const key = await stoppedWidget();
  const lastRun = async (routineId: string) =>
    (await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routineId)))[0]?.agentRunId ??
    "";
  for (const [routineId, data] of [
    [refused.routineId, { code: "tool.not_allowed", widgetGrant: { connectionId: "c" } }],
    [noAccess.routineId, { refusal: "noAccess" }],
  ] as const)
    await f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId: await lastRun(routineId),
      seq: 900,
      kind: "tool_result",
      data: { data },
    });
  await f.db
    .update(schema.agentRuns)
    .set({ status: "failed", error: "provider_error: invalid_key@Example: refused" })
    .where(eq(schema.agentRuns.id, await lastRun(key.routineId)));
  expect(await retryStoppedWidgets(dash(), inHours(21))).toBe(0);
  for (const { routineId } of [said, refused, noAccess, key])
    expect(await routineRow(f, routineId)).toMatchObject({ active: false, failuresInRow: 6 });
});

test("no try for one updated only when asked, one stopped for another reason, or with the team's care off", async () => {
  await start();
  const stop = { active: false, nextRunAt: null, pausedReason: "failing", failuresInRow: 5 };
  const manual = await widget("manual");
  const [routine] = await f.db
    .insert(schema.routines)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      name: "Orders today",
      prompt: "Orders today.",
      triggerType: "schedule",
      target: { type: "widget", widgetId: manual.id, dashboardId: manual.dashboardId },
      ...stop,
    })
    .returning();
  const left = await widget();
  await setRoutine(left.routineId ?? "", { ...stop, pausedReason: "creator_left" });
  expect(await retryStoppedWidgets(dash(), inHours(21))).toBe(0);
  expect((await routineRow(f, routine?.id ?? "")).active).toBe(false);

  await setRoutine(left.routineId ?? "", stop);
  const care = (teamWatch: boolean) =>
    f.db
      .insert(schema.organizationSettings)
      .values({ orgId: f.org.id, teamWatch })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { teamWatch } });
  await care(false);
  expect(await retryStoppedWidgets(dash(), inHours(21))).toBe(0);
  await care(true);
  expect(await retryStoppedWidgets(dash(), inHours(21))).toBe(1);
});

test("many stopped at once start again a few a pass", async () => {
  await start();
  for (let i = 0; i < 12; i++) {
    const w = await widget();
    await setRoutine(w.routineId ?? "", { active: false, pausedReason: "failing", failuresInRow: 5 });
  }
  expect(await retryStoppedWidgets(dash(), inHours(21))).toBe(10);
  expect(await retryStoppedWidgets(dash(), inHours(21))).toBe(2);
  expect(await retryStoppedWidgets(dash(), inHours(21))).toBe(0);
});
