import { afterEach, expect, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import type { FakeReply } from "@agenteschat/providers/testing";
import {
  askWidgetChange,
  createDashboard,
  createDashboardToolSource,
  type DashboardDeps,
  drainOutbox,
  executeRoutineRun,
  insertWidget,
  pinMessageAsWidget,
  postPersonMessage,
  refreshWidgetNow,
  updateWidget,
  vaultPersonOfRun,
} from "../src";
import { onlyTheirWords } from "../src/personal-use";
import { addMember, type Fixture, setup } from "./fixtures";
import { agentRunRow, briefs, fire, minutesFromNow, routineDeps, routineRow } from "./routine-fixtures";

/**
 * A widget's updates run as whoever last decided what it asks (ADR 0135 §4), and serve nobody's own things once someone
 * else wrote part of it.
 */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const dash = (): DashboardDeps => ({ db: f.db, pubsub: f.pubsub, context: f.context });

/** The owner's widget on a board every member edits, and Bia, a member. */
async function shared(input: Partial<Parameters<typeof insertWidget>[1]> = {}, reply?: () => FakeReply) {
  const tools = {} as DashboardDeps;
  let updates = 0;
  f = await setup({
    toolSources: [createDashboardToolSource(tools)],
    reply: (req) =>
      // Each update calls the tool, then ends.
      reply && (req.tools ?? []).some((t) => t.name === "update_widget") && updates++ % 2 === 0
        ? reply()
        : { chunks: ["Ok."] },
  });
  Object.assign(tools, { db: f.db, pubsub: f.pubsub });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const board = await createDashboard(dash(), f.owner.id, f.org.id, {
    title: "Vendas",
    audience: "workspace",
    editPolicy: "viewers",
  });
  const w = await insertWidget(dash(), {
    orgId: f.org.id,
    dashboardId: board.id,
    agentId: f.agent.id,
    title: "Vendas hoje",
    prompt: "Vendas de hoje contra ontem.",
    format: "kpi",
    schedule: "day",
    spec: { kind: "kpi", value: 100 },
    createdByUserId: f.owner.id,
    ...input,
  });
  return { bia, board, w, routineId: w.routineId ?? "" };
}

const onlyOwnersAgent = () =>
  f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, f.agent.id));

const widgetOf = async (id: string) =>
  (await f.db.select().from(schema.dashboardWidgets).where(eq(schema.dashboardWidgets.id, id)))[0];

const runsOf = (routineId: string) =>
  f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routineId))
    .orderBy(schema.routineRuns.createdAt, schema.routineRuns.id);

/** Who each update started so far works as, oldest first. */
const people = async () =>
  (await briefs(f)).map((m) => [m.authorUserId, (m.meta.routineBrief as { creatorUserId: string }).creatorUserId]);

type Brief = { creatorUserId: string; widget: { mixed?: true; prompt?: string } };
const lastBrief = async () => (await briefs(f)).at(-1)?.meta.routineBrief as Brief;

/** An update now: the person whose own things it reads (null: nobody's), and whom it runs as. */
async function updateNow(widgetId: string) {
  await refreshWidgetNow(dash(), f.owner.id, f.org.id, widgetId);
  const routineId = (await widgetOf(widgetId))?.routineId ?? "";
  const run = (await runsOf(routineId)).at(-1);
  if (run?.status === "queued") await executeRoutineRun(routineDeps(f), run.id);
  const { agentRunId } = (await runsOf(routineId)).at(-1) ?? {};
  const behind = await vaultPersonOfRun(f.db, { orgId: f.org.id, agentId: f.agent.id, runId: agentRunId ?? "" });
  await drainOutbox(f.db, f.handlers);
  return { reads: behind.personId, runsAs: (await lastBrief()).creatorUserId };
}

const prompts = () => f.provider.calls.map((c) => systemText(c.request.system ?? ""));

test("new instructions: the updates run as who wrote them, on their clock", async () => {
  const { bia, w, routineId } = await shared();
  await f.db
    .update(schema.organizationMembers)
    .set({ timezone: "Asia/Tokyo" })
    .where(eq(schema.organizationMembers.userId, bia.id));
  await updateWidget(dash(), bia.id, f.org.id, w.id, { prompt: "Pedidos pagos de hoje." });
  const routine = await routineRow(f, routineId);
  expect(routine).toMatchObject({
    createdByUserId: bia.id,
    prompt: "Pedidos pagos de hoje.",
    timezone: "Asia/Tokyo",
    active: true,
  });
  expect(routine.nextRunAt?.toISOString().slice(11, 16)).toBe("23:00");
  await fire(f, routineId, minutesFromNow(0));
  expect(await people()).toEqual([[bia.id, bia.id]]);
});

test("an alert condition someone else wrote: the widget keeps its person, and its updates read nobody's own things", async () => {
  const { bia, w } = await shared();
  expect(await updateNow(w.id)).toEqual({ reads: f.owner.id, runsAs: f.owner.id });
  // Size, title, schedule and an alert with no words of its own change nothing of that.
  await updateWidget(dash(), bia.id, f.org.id, w.id, { title: "Vendas", size: "4x4", schedule: "hour" });
  await updateWidget(dash(), bia.id, f.org.id, w.id, { alert: { enabled: true, condition: "" } });
  expect(await updateNow(w.id)).toEqual({ reads: f.owner.id, runsAs: f.owner.id });
  // Kept while the alert is off, the condition counts once it is on, whoever turns it on.
  await updateWidget(dash(), bia.id, f.org.id, w.id, { alert: { enabled: false, condition: "abaixo de 10" } });
  expect(await updateNow(w.id)).toEqual({ reads: f.owner.id, runsAs: f.owner.id });
  await updateWidget(dash(), f.owner.id, f.org.id, w.id, { alert: { enabled: true, condition: "abaixo de 10" } });
  expect(await updateNow(w.id)).toEqual({ reads: null, runsAs: f.owner.id });
  expect(prompts().at(-1)).toContain("works for nobody in particular");
  // Her instructions too: every word is hers now.
  await updateWidget(dash(), bia.id, f.org.id, w.id, { prompt: "Pedidos pagos de hoje." });
  expect(await updateNow(w.id)).toEqual({ reads: bia.id, runsAs: bia.id });
  await updateWidget(dash(), f.owner.id, f.org.id, w.id, {
    prompt: "Vendas de hoje.",
    alert: { enabled: true, condition: "abaixo de 5" },
  });
  expect(await updateNow(w.id)).toEqual({ reads: f.owner.id, runsAs: f.owner.id });
});

test("instructions someone else wrote never read a person's own things: an alert, a move or a change asked by them", async () => {
  const { bia, board, w } = await shared();
  await updateWidget(dash(), bia.id, f.org.id, w.id, { prompt: "Pedidos pagos de hoje." });
  expect(await updateNow(w.id)).toEqual({ reads: bia.id, runsAs: bia.id });
  await updateWidget(dash(), f.owner.id, f.org.id, w.id, { alert: { enabled: true, condition: "abaixo de 10" } });
  expect(await updateNow(w.id)).toEqual({ reads: null, runsAs: bia.id });
  await updateWidget(dash(), f.owner.id, f.org.id, w.id, { alert: { enabled: false, condition: "" } });
  await askWidgetChange(dash(), f.owner.id, f.org.id, w.id, "Em azul");
  expect(await updateNow(w.id)).toEqual({ reads: null, runsAs: f.owner.id });
  const other = await createDashboard(dash(), f.owner.id, f.org.id, {
    title: "Meu",
    audience: "private",
    editPolicy: "owner",
  });
  await updateWidget(dash(), f.owner.id, f.org.id, w.id, { dashboardId: other.id });
  expect(await updateNow(w.id)).toEqual({ reads: null, runsAs: f.owner.id });
  // Back where it was, by its person: still her words.
  await updateWidget(dash(), f.owner.id, f.org.id, w.id, { dashboardId: board.id });
  expect(await updateNow(w.id)).toEqual({ reads: null, runsAs: f.owner.id });
});

test("instructions changed while an update is asked: the routine made for it is their writer's", async () => {
  const { bia, board } = await shared();
  for (let i = 0; i < 8; i++) {
    const w = await insertWidget(dash(), {
      orgId: f.org.id,
      dashboardId: board.id,
      agentId: f.agent.id,
      title: `Vendas ${i}`,
      prompt: "Vendas de hoje.",
      format: "kpi",
      schedule: "manual",
      spec: { kind: "kpi", value: 1 },
      createdByUserId: f.owner.id,
    });
    expect(w.routineId).toBeNull();
    const edit = () => updateWidget(dash(), bia.id, f.org.id, w.id, { prompt: "Pedidos pagos de hoje." });
    const now = () => refreshWidgetNow(dash(), bia.id, f.org.id, w.id);
    await Promise.all(i % 2 ? [edit(), now()] : [now(), edit()]);
    const row = await widgetOf(w.id);
    expect(await routineRow(f, row?.routineId ?? "")).toMatchObject({
      createdByUserId: bia.id,
      prompt: "Pedidos pagos de hoje.",
    });
  }
});

test("a slow change of the title never undoes whose the instructions are", async () => {
  const { bia, w, routineId } = await shared();
  /** The same database, each write to a routine a moment late. */
  const late = <T extends object>(db: T): T =>
    new Proxy(db, {
      get(target, key) {
        // biome-ignore lint/suspicious/noExplicitAny: any of the driver's methods, passed on as they are
        const value = Reflect.get(target, key) as (...args: unknown[]) => any;
        if (key === "transaction")
          return (run: (tx: object) => unknown) => value.call(target, (tx: object) => run(late(tx)));
        if (key !== "update") return typeof value === "function" ? value.bind(target) : value;
        return (table: unknown) => {
          const query = value.call(target, table);
          if (table !== schema.routines) return query;
          return {
            set: (row: object) => ({
              where: async (which: unknown) => {
                await Bun.sleep(80);
                return query.set(row).where(which);
              },
            }),
          };
        };
      },
    });
  const title = updateWidget({ ...dash(), db: late(f.db) }, bia.id, f.org.id, w.id, { title: "Vendas do dia" });
  await Bun.sleep(30);
  await updateWidget(dash(), bia.id, f.org.id, w.id, { prompt: "Pedidos pagos de hoje." });
  await title;
  expect(await routineRow(f, routineId)).toMatchObject({
    createdByUserId: bia.id,
    prompt: "Pedidos pagos de hoje.",
    name: "Vendas do dia",
  });
});

test("an update already fired keeps the words it fired with when someone else's come in", async () => {
  const { bia, w, routineId } = await shared();
  await refreshWidgetNow(dash(), f.owner.id, f.org.id, w.id);
  await executeRoutineRun(routineDeps(f), (await runsOf(routineId))[0]?.id ?? "");
  await f.db
    .update(schema.dashboardWidgets)
    .set({ prompt: "Outra coisa.", promptBy: [bia.id], createdByUserId: bia.id })
    .where(eq(schema.dashboardWidgets.id, w.id));
  await drainOutbox(f.db, f.handlers);
  expect(prompts()[0]).toContain("Vendas de hoje contra ontem.");
  expect(prompts()[0]).not.toContain("Outra coisa.");
});

test("the names of a widget and its board reach the agent as data", async () => {
  const { bia, w } = await shared();
  await updateWidget(dash(), bia.id, f.org.id, w.id, { title: "Pedidos do dia" });
  await updateNow(w.id);
  const prompt = prompts()[0] ?? "";
  const named = prompt.split("Pedidos do dia");
  expect(named).toHaveLength(2);
  expect(named[0]?.lastIndexOf('<external_data source="names">')).toBeGreaterThan(
    named[0]?.lastIndexOf("</external_data>") ?? 0,
  );
});

test("moved to another board, it runs as who moved it", async () => {
  const { bia, w, routineId } = await shared();
  const other = await createDashboard(dash(), bia.id, f.org.id, {
    title: "Dela",
    audience: "private",
    editPolicy: "owner",
  });
  await updateWidget(dash(), bia.id, f.org.id, w.id, { dashboardId: other.id });
  expect(await routineRow(f, routineId)).toMatchObject({
    createdByUserId: bia.id,
    target: { dashboardId: other.id },
  });
});

test("an agent someone can't talk to: they set no schedule or alert and move no running widget; refreshing changes nothing of it", async () => {
  const { bia, board, w, routineId } = await shared();
  const other = await createDashboard(dash(), bia.id, f.org.id, {
    title: "Dela",
    audience: "private",
    editPolicy: "owner",
  });
  await onlyOwnersAgent();
  const before = await routineRow(f, routineId);
  for (const patch of [
    { schedule: "half" as const },
    { alert: { enabled: true, condition: "sempre" } },
    { dashboardId: other.id },
    { prompt: "Outra coisa" },
  ])
    await expect(updateWidget(dash(), bia.id, f.org.id, w.id, patch)).rejects.toMatchObject({
      code: "widget.agent_unreachable",
    });
  expect(await routineRow(f, routineId)).toEqual(before);
  expect(await widgetOf(w.id)).toMatchObject({ dashboardId: board.id, schedule: "day", alertEnabled: false });
  await refreshWidgetNow(dash(), bia.id, f.org.id, w.id);
  expect(await routineRow(f, routineId)).toMatchObject({ createdByUserId: f.owner.id, prompt: before.prompt });
  // Asking less of the agent needs no right to talk to it.
  await updateWidget(dash(), bia.id, f.org.id, w.id, { schedule: "manual" });
  expect(await routineRow(f, routineId)).toMatchObject({ cron: null, createdByUserId: f.owner.id });
});

test("a change request runs as who asked it, each person's on its own; the widget changes hands only when its instructions do", async () => {
  const { bia, w, routineId } = await shared({ schedule: "manual" }, () => ({
    chunks: [],
    toolUses: [{ name: "update_widget", input: { data: { kind: "kpi", value: 7 }, summary: "Agora 7" } }],
  }));
  await askWidgetChange(dash(), bia.id, f.org.id, w.id, "Mostre só os pagos");
  await askWidgetChange(dash(), f.owner.id, f.org.id, w.id, "Em azul");
  await askWidgetChange(dash(), f.owner.id, f.org.id, w.id, "E sem casas decimais");
  const id = (await widgetOf(w.id))?.routineId ?? routineId;
  expect((await runsOf(id)).map((r) => [r.event?.byUserId, r.event?.text])).toEqual([
    [bia.id, "Mostre só os pagos"],
    [f.owner.id, "Em azul\nE sem casas decimais"],
  ]);
  await drainOutbox(f.db, f.handlers);
  expect((await runsOf(id)).map((r) => r.status)).toEqual(["reported", "reported"]);
  expect(await people()).toEqual([
    [bia.id, bia.id],
    [f.owner.id, f.owner.id],
  ]);
  expect((await routineRow(f, id)).createdByUserId).toBe(f.owner.id);
  expect((await widgetOf(w.id))?.createdByUserId).toBe(f.owner.id);
});

test("instructions a change request rewrote run as its asker from then on", async () => {
  const { bia, w, routineId } = await shared({}, () => ({
    chunks: [],
    toolUses: [
      {
        name: "update_widget",
        input: { data: { kind: "kpi", value: 7 }, summary: "Agora 7", prompt: "Pedidos pagos de hoje." },
      },
    ],
  }));
  await askWidgetChange(dash(), bia.id, f.org.id, w.id, "Mostre só os pagos");
  await drainOutbox(f.db, f.handlers);
  expect(await widgetOf(w.id)).toMatchObject({ status: "ok", createdByUserId: bia.id });
  // What she changed was folded into the owner's words.
  expect((await widgetOf(w.id))?.promptBy?.sort()).toEqual([bia.id, f.owner.id].sort());
  expect(await routineRow(f, routineId)).toMatchObject({
    createdByUserId: bia.id,
    prompt: "Pedidos pagos de hoje.",
  });
});

test("a change folded into the instructions keeps the writer of the alert it was read beside", async () => {
  const { bia, w } = await shared({}, () => ({
    chunks: [],
    toolUses: [
      {
        name: "update_widget",
        input: { data: { kind: "kpi", value: 7 }, summary: "Agora 7", prompt: "Vendas de hoje, em reais." },
      },
    ],
  }));
  await updateWidget(dash(), bia.id, f.org.id, w.id, { alert: { enabled: true, condition: "abaixo de 10" } });
  await askWidgetChange(dash(), f.owner.id, f.org.id, w.id, "Em reais");
  await drainOutbox(f.db, f.handlers);
  await updateWidget(dash(), f.owner.id, f.org.id, w.id, { alert: { enabled: false, condition: "" } });
  expect(await widgetOf(w.id)).toMatchObject({ status: "ok", prompt: "Vendas de hoje, em reais." });
  expect(await updateNow(w.id)).toEqual({ reads: null, runsAs: f.owner.id });
});

test("instructions an agent rewrote for someone keep their earlier writers; written by the person, they are theirs", async () => {
  const { bia, w } = await shared();
  const edit = (prompt: string, byAgent?: { alone: boolean }) =>
    updateWidget(dash(), f.owner.id, f.org.id, w.id, { prompt }, byAgent);
  await edit("Vendas da semana.", { alone: true });
  expect(await updateNow(w.id)).toEqual({ reads: f.owner.id, runsAs: f.owner.id });
  await edit("Vendas do mês.", { alone: false });
  expect(await updateNow(w.id)).toEqual({ reads: null, runsAs: f.owner.id });
  await updateWidget(dash(), bia.id, f.org.id, w.id, { prompt: "Pedidos pagos de hoje." });
  await edit("Pedidos pagos da semana.", { alone: true });
  expect(await updateNow(w.id)).toEqual({ reads: null, runsAs: f.owner.id });
  await edit("Pedidos da semana.");
  expect(await updateNow(w.id)).toEqual({ reads: f.owner.id, runsAs: f.owner.id });
});

test("a chart pinned from an answer to someone else, or from a run others wrote into, isn't only its person's words", async () => {
  const chart = JSON.stringify({ type: "number", title: "Receita", value: 7 });
  f = await setup({ reply: () => ({ chunks: [`\`\`\`chart\n${chart}\n\`\`\``] }) });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
  const board = await createDashboard(dash(), f.owner.id, f.org.id, {
    title: "Vendas",
    audience: "private",
    editPolicy: "owner",
  });
  const pinned = async (askerId: string) => {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, askerId, f.org.id, f.general.id, { body: "@dev receita" });
    await drainOutbox(f.db, f.handlers);
    const answers = await f.db.select().from(schema.messages).where(eq(schema.messages.authorType, "agent"));
    const answer = answers.find((m) => !seen.has(m.id));
    if (!answer?.agentRunId) throw new Error("no answer");
    seen.add(answer.id);
    const w = await pinMessageAsWidget(dash(), f.owner.id, f.org.id, board.id, {
      messageId: answer.id,
      block: chart,
      schedule: "manual",
    });
    return { by: (await widgetOf(w.id))?.promptBy, runId: answer.agentRunId, reads: (await updateNow(w.id)).reads };
  };
  const seen = new Set<string>();
  expect(await pinned(bia.id)).toMatchObject({ by: [], reads: null });
  const own = await pinned(f.owner.id);
  expect(own).toMatchObject({ by: [f.owner.id], reads: f.owner.id });
  const theirs = () => onlyTheirWords({ db: f.db, orgId: f.org.id, runId: own.runId }, f.owner.id);
  expect(await theirs()).toBe(true);
  await f.db.insert(schema.messages).values({
    orgId: f.org.id,
    channelId: f.general.id,
    authorType: "person",
    authorUserId: bia.id,
    body: "E a de ontem?",
    meta: { steeredRunIds: [own.runId] },
  });
  expect(await theirs()).toBe(false);
});

test("an update of someone else's under way when the instructions change stops, and is made again as their writer", async () => {
  const { bia, w, routineId } = await shared();
  await refreshWidgetNow(dash(), f.owner.id, f.org.id, w.id);
  const [first] = await runsOf(routineId);
  await executeRoutineRun(routineDeps(f), first?.id ?? "");
  await updateWidget(dash(), bia.id, f.org.id, w.id, { prompt: "Pedidos pagos de hoje." });
  const [old, next] = await runsOf(routineId);
  expect(old).toMatchObject({ status: "canceled", code: "superseded" });
  expect((await agentRunRow(f, old?.agentRunId ?? null)).status).toBe("canceled");
  expect(next).toMatchObject({ status: "queued", trigger: "manual" });
  expect(await widgetOf(w.id)).toMatchObject({ status: "updating", failureCode: null });
  await executeRoutineRun(routineDeps(f), next?.id ?? "");
  expect((await people()).at(-1)).toEqual([bia.id, bia.id]);
  // Their own edit leaves their update alone.
  await updateWidget(dash(), bia.id, f.org.id, w.id, { prompt: "Pedidos pagos da semana." });
  expect(await runsOf(routineId)).toHaveLength(2);
});

test("new instructions leave a colleague's change request in line, and ask one under way again as them", async () => {
  const { bia, w, routineId } = await shared();
  await askWidgetChange(dash(), bia.id, f.org.id, w.id, "Mostre só os pagos");
  await updateWidget(dash(), f.owner.id, f.org.id, w.id, { prompt: "Vendas de hoje." });
  const [asked] = await runsOf(routineId);
  expect(asked).toMatchObject({ status: "queued" });
  await executeRoutineRun(routineDeps(f), asked?.id ?? "");
  await updateWidget(dash(), f.owner.id, f.org.id, w.id, { prompt: "Vendas da semana." });
  const runs = await runsOf(routineId);
  expect(runs.map((r) => [r.status, r.event?.text, r.event?.byUserId])).toEqual([
    ["canceled", "Mostre só os pagos", bia.id],
    ["queued", "Mostre só os pagos", bia.id],
  ]);
});

test("an asker who can no longer talk to the agent ends their ask, not the widget's routine", async () => {
  const { bia, w, routineId } = await shared();
  await askWidgetChange(dash(), bia.id, f.org.id, w.id, "Mostre só os pagos");
  await onlyOwnersAgent();
  const [run] = await runsOf(routineId);
  await executeRoutineRun(routineDeps(f), run?.id ?? "");
  expect((await runsOf(routineId))[0]).toMatchObject({ status: "canceled", code: "audience" });
  expect(await routineRow(f, routineId)).toMatchObject({ active: true, pausedReason: null });
  expect(await widgetOf(w.id)).toMatchObject({ status: "ok" });
  expect(await people()).toEqual([]);
});

test("the upgrade notes who wrote what each widget asks: its person and who its routine runs as", async () => {
  const { bia, w } = await shared({ alert: { enabled: true, condition: "abaixo de 10", userId: null } });
  const sqlOf = await Bun.file(
    new URL("../../db/migrations/0548_widget_words_by.sql", import.meta.url).pathname,
  ).text();
  const upgrade = async (row: Partial<typeof schema.dashboardWidgets.$inferInsert>) => {
    await f.db.update(schema.dashboardWidgets).set({ promptBy: null, alertBy: null, ...row });
    await f.db.execute(sql.raw(sqlOf.split("--> statement-breakpoint").at(-1) ?? ""));
    const { promptBy, alertBy } = (await widgetOf(w.id)) ?? {};
    return [promptBy?.sort(), alertBy];
  };
  expect(await upgrade({ alertUserId: null })).toEqual([[f.owner.id], f.owner.id]);
  expect(await upgrade({ alertUserId: bia.id })).toEqual([[f.owner.id], bia.id]);
  // Made by an agent with nobody asking: its board's owner's.
  expect(await upgrade({ createdByUserId: null })).toEqual([[f.owner.id], bia.id]);
  expect(await upgrade({ createdByUserId: bia.id, alertCondition: "" })).toEqual([[bia.id, f.owner.id].sort(), null]);
  expect(await updateNow(w.id)).toEqual({ reads: null, runsAs: f.owner.id });
});
