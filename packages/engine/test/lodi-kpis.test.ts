import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  actOnTeamWeek,
  createSetupToolSource,
  createToolGateway,
  decideWorkspaceAction,
  insertMessage,
  numberAfter,
  openPersonAgentDm,
  parseNumber,
  postPersonMessage,
  postTeamWeek,
  RIGHT_HAND,
  readKpis,
  type TeamWeekCard,
  type ToolContext,
  teamWeekCardOf,
  undoAgentAction,
  type WeekFacts,
  WORKSPACE_ACTION_TOOL,
  type WorkspaceActionCard,
  widgetNumber,
} from "../src";
import { connectDatabase, databaseSetup, giveDatabase } from "./database-fixtures";
import { type Fixture, setup } from "./fixtures";

/**
 * The two or three numbers that tell a person their week went well: named once in chat on one card, read by rule
 * from a widget, a routine's reports or a database at the card's slot, compared with the week before, and leading the
 * weekly card (and the daily one on a sharp move).
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const DAY = 86_400_000;
const ZONE = "America/Sao_Paulo";
/** Friday 2026-11-06, 17:00 in São Paulo. */
const FRIDAY = new Date("2026-11-06T20:00:00Z");
const NINE_MONDAY = new Date("2026-11-09T12:00:00Z");

const lodiOf = async (fx: Fixture) => {
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!lodi) throw new Error("no right hand");
  return lodi;
};

async function inZone(fx: Fixture) {
  await fx.db
    .insert(schema.organizationSettings)
    .values({ orgId: fx.org.id, timezone: ZONE })
    .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { timezone: ZONE } });
}

const cardOf = async (fx: Fixture, id: string): Promise<TeamWeekCard> => {
  const [m] = await fx.db.select().from(schema.messages).where(eq(schema.messages.id, id));
  const card = teamWeekCardOf(m?.meta);
  if (!card) throw new Error("no card");
  return card;
};

/** A widget on a board everyone sees, showing `value` now and `before` a week back. */
async function salesWidget(fx: Fixture, value: number, before: number | null, at = FRIDAY) {
  const [board] = await fx.db
    .insert(schema.dashboards)
    .values({ orgId: fx.org.id, title: "Vendas", ownerUserId: fx.owner.id, audience: "workspace" })
    .returning();
  const spec = (v: number) => ({ kind: "kpi", value: v, prefix: "R$" });
  const [widget] = await fx.db
    .insert(schema.dashboardWidgets)
    .values({
      orgId: fx.org.id,
      dashboardId: board?.id as string,
      agentId: fx.agent.id,
      title: "Receita",
      kind: "kpi",
      spec: spec(value),
      status: "ok",
      refreshedAt: new Date(at.getTime() - 3_600_000),
      createdAt: new Date(at.getTime() - 30 * DAY),
    })
    .returning();
  if (before !== null)
    await fx.db.insert(schema.dashboardWidgetUpdates).values({
      orgId: fx.org.id,
      widgetId: widget?.id as string,
      status: "ok",
      spec: spec(before),
      createdAt: new Date(at.getTime() - 7 * DAY - 3_600_000),
    });
  return { board: board as NonNullable<typeof board>, widget: widget as NonNullable<typeof widget> };
}

/** A run of Lodi on what the owner wrote in their DM with it. */
async function lodiRun(fx: Fixture, body: string): Promise<ToolContext> {
  const lodi = await lodiOf(fx);
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, lodi.id);
  const trigger = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body });
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, trigger.id));
  if (!run) throw new Error("no run");
  return {
    db: fx.db,
    orgId: fx.org.id,
    agentId: lodi.id,
    runId: run.id,
    channelId: dm.id,
    threadRootId: run.threadRootId,
    triggerMessageId: trigger.id,
  };
}

async function act(fx: Fixture, ctx: ToolContext, input: Record<string, unknown>) {
  const gateway = createToolGateway({ sources: [createSetupToolSource({ pubsub: fx.pubsub })] });
  const res = await gateway.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name: WORKSPACE_ACTION_TOOL, input });
  if (res.type !== "result") throw new Error(`not a result: ${res.type}`);
  return res.output;
}

const kpisOf = (fx: Fixture) =>
  fx.db.select().from(schema.workspaceKpis).where(eq(schema.workspaceKpis.userId, fx.owner.id));

describe("reading a number by rule", () => {
  test("numbers as people write them", () => {
    expect(parseNumber("18.400,50")).toBe(18400.5);
    expect(parseNumber("18,400.50")).toBe(18400.5);
    expect(parseNumber("1.240")).toBe(1240);
    expect(parseNumber("3,600")).toBe(3600);
    expect(parseNumber("3,5")).toBe(3.5);
    expect(parseNumber("12 345")).toBe(12345);
    expect(parseNumber("41")).toBe(41);
    expect(parseNumber("0.125")).toBe(0.125);
  });

  test("the number after a label in a report, with its currency or percent", () => {
    const report = "Resumo de hoje\nVendas: R$ 18.400 em 12 pedidos\nConversão: 3,2%\nReembolsos 2";
    expect(numberAfter(report, "vendas")).toEqual({ value: 18400, prefix: "R$" });
    expect(numberAfter(report, "Conversão")).toEqual({ value: 3.2, suffix: "%" });
    expect(numberAfter(report, "reembolsos")).toEqual({ value: 2 });
    expect(numberAfter(report, "pedidos")).toBeNull();
    // A label inside a longer word is no label.
    expect(numberAfter("Revendas: 9", "vendas")).toBeNull();
    // A minus on the number is kept, a dash between words is not one.
    expect(numberAfter("Lucro: -R$ 1.200", "lucro")).toEqual({ value: -1200, prefix: "R$" });
    expect(numberAfter("Saldo: R$ -300", "saldo")).toEqual({ value: -300, prefix: "R$" });
    expect(numberAfter("Vendas - 300", "vendas")).toEqual({ value: 300 });
  });

  test("a widget's one number, or its item by label", () => {
    expect(widgetNumber({ kind: "kpi", value: 18420, prefix: "$" }, "x")).toEqual({ value: 18420, prefix: "$" });
    expect(widgetNumber({ kind: "goal", pct: 62, line: "62 of 100" }, "x")).toEqual({ value: 62, suffix: "%" });
    const stats = {
      kind: "stats",
      items: [
        { label: "Visitors", value: 900 },
        { label: "Sign-ups", value: 41 },
      ],
    };
    expect(widgetNumber(stats, "sign-ups")).toEqual({ value: 41 });
    expect(widgetNumber(stats, "orders")).toBeNull();
    expect(widgetNumber({ kind: "line", labels: ["a", "b"], values: [3, 7] }, "x")).toEqual({ value: 7 });
    expect(widgetNumber({ kind: "text", items: ["9 things"] }, "x")).toBeNull();
  });
});

describe("naming them on one card", () => {
  test("track_kpi is a card the person applies, with Undo. A widget with no number is refused", async () => {
    f = await setup({ rightHand: true });
    await salesWidget(f, 18400, 16000);
    const ctx = await lodiRun(f, "Vendas e inscrições dizem se a semana foi boa");
    const refused = await act(f, ctx, {
      action: "track_kpi",
      input: { kpis: [{ name: "Vendas", widget: "Nada assim" }] },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain("no widget");

    const out = await act(f, ctx, {
      action: "track_kpi",
      input: { kpis: [{ name: "Vendas", widget: "receita" }] },
      why: "Para abrir o seu cartão semanal",
    });
    expect(out.content).toContain("Posted a card");
    // Nothing is tracked before the person applies it.
    expect(await kpisOf(f)).toHaveLength(0);
    const [posted] = (await f.db.select().from(schema.messages).where(eq(schema.messages.orgId, f.org.id))).filter(
      (m) => (m.meta.actionCard as { kind?: string } | undefined)?.kind === "workspace_action",
    );
    const card = posted?.meta.actionCard as WorkspaceActionCard;
    expect(card.params).toMatchObject({ action: "track_kpi", words: { names: "Vendas" }, self: true });

    const deps = { db: f.db, pubsub: f.pubsub };
    await decideWorkspaceAction(deps, f.owner.id, f.org.id, posted?.id as string, "apply");
    const [kpi] = await kpisOf(f);
    expect(kpi).toMatchObject({ name: "Vendas", sourceKind: "widget", higherIsBetter: true });

    const [receipt] = await f.db
      .select()
      .from(schema.agentActions)
      .where(and(eq(schema.agentActions.orgId, f.org.id), eq(schema.agentActions.kind, "workspace.changed")));
    await undoAgentAction(deps, f.owner.id, f.org.id, receipt?.id as string);
    expect(await kpisOf(f)).toHaveLength(0);
  });

  test("a routine's reports give the number after its word, where the person reads them", async () => {
    f = await setup({ rightHand: true });
    const [routine] = await f.db
      .insert(schema.routines)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        name: "Resumo de vendas",
        prompt: "Some as vendas do dia",
        target: { type: "channel", channelId: f.general.id },
        triggerType: "schedule",
      })
      .returning();
    const report = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "Vendas de ontem: R$ 3.600\nPedidos: 41",
    });
    await f.db.insert(schema.routineRuns).values({
      orgId: f.org.id,
      routineId: routine?.id as string,
      at: new Date(),
      trigger: "schedule",
      status: "reported",
      messageId: report.id,
    });
    const ctx = await lodiRun(f, "Pedidos");
    const wrong = await act(f, ctx, {
      action: "track_kpi",
      input: { kpis: [{ name: "Pedidos", routine: "Resumo de vendas", label: "devoluções" }] },
    });
    expect(wrong.isError).toBe(true);
    const out = await act(f, ctx, {
      action: "track_kpi",
      input: { kpis: [{ name: "Pedidos", routine: "resumo de vendas" }] },
    });
    expect(out.isError).toBeFalsy();
  });
});

describe("the cards lead with them", () => {
  test("the weekly card leads with each number against last week, and the lead is told them", async () => {
    f = await setup({ rightHand: true });
    await inZone(f);
    const { widget, board } = await salesWidget(f, 18400, 16000);
    await f.db.insert(schema.workspaceKpis).values({
      orgId: f.org.id,
      userId: f.owner.id,
      name: "Vendas",
      sourceKind: "widget",
      sourceId: widget.id,
    });
    const sheets: WeekFacts[] = [];
    const id = await postTeamWeek(
      {
        db: f.db,
        pubsub: f.pubsub,
        writeLead: async ({ facts }) => {
          sheets.push(facts);
          return "Vendas da semana: R$ 18400, 15% acima da anterior. Foram 99 pedidos.";
        },
      },
      f.org.id,
      { userId: f.owner.id, slot: FRIDAY.toISOString(), period: "week" },
    );
    const card = await cardOf(f, id as string);
    const [row] = (card as unknown as { moreRows: Record<string, unknown>[] }).moreRows;
    expect(row).toMatchObject({
      kind: "kpi",
      name: "Vendas",
      value: 18400,
      prefix: "R$",
      before: 16000,
      change: 15,
      place: { to: "board", dashboardId: board.id },
    });
    expect(sheets[0]?.kpis).toEqual([
      { name: "Vendas", value: 18400, prefix: "R$", lastWeek: 16000, changePercent: 15, better: true },
    ]);
    // A number the sheet doesn't hold never reaches the person.
    expect(card.lead).toBe("Vendas da semana: R$ 18400, 15% acima da anterior.");

    // Which numbers matter is asked only of someone who named none.
    const messages = await f.db.select().from(schema.messages).where(eq(schema.messages.orgId, f.org.id));
    expect(messages.filter((m) => m.meta.bodyCode === "kpi_ask")).toHaveLength(0);

    // "Stop tracking" puts it away for good.
    const [kpi] = await kpisOf(f);
    const rowId = `kpi:${kpi?.id}`;
    expect(row?.id).toBe(rowId);
    const next = await actOnTeamWeek({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, id as string, {
      rowId,
      skip: true,
    });
    expect(next.skipped?.[rowId]).toBeDefined();
    expect(await kpisOf(f)).toHaveLength(0);
  });

  test("the first weekly card asks once which numbers matter, and never again", async () => {
    f = await setup({ rightHand: true });
    await inZone(f);
    await salesWidget(f, 10, null);
    const asks = async () =>
      (await f.db.select().from(schema.messages).where(eq(schema.messages.orgId, f.org.id))).filter(
        (m) => m.meta.bodyCode === "kpi_ask",
      );
    // An agent in no channel for days: a row on the admin's card, so the card goes out.
    await f.db.insert(schema.agents).values({
      orgId: f.org.id,
      name: "Radar",
      handle: "radar",
      role: "News",
      instructions: "",
      model: "claude-sonnet-5-5",
      ownerUserId: f.owner.id,
      createdAt: new Date(FRIDAY.getTime() - 5 * DAY),
    });
    await postTeamWeek({ db: f.db, pubsub: f.pubsub }, f.org.id, {
      userId: f.owner.id,
      slot: FRIDAY.toISOString(),
      period: "week",
    });
    const [ask] = await asks();
    expect(ask?.meta.replyChips).toMatchObject({ choices: [expect.any(String)] });
    await postTeamWeek({ db: f.db, pubsub: f.pubsub }, f.org.id, {
      userId: f.owner.id,
      slot: new Date(FRIDAY.getTime() + 7 * DAY).toISOString(),
      period: "week",
    });
    expect(await asks()).toHaveLength(1);
  });

  test("a week with nothing to say posts no card but still asks once which numbers matter", async () => {
    f = await setup({ rightHand: true });
    await inZone(f);
    await salesWidget(f, 10, null);
    const id = await postTeamWeek({ db: f.db, pubsub: f.pubsub }, f.org.id, {
      userId: f.owner.id,
      slot: FRIDAY.toISOString(),
      period: "week",
    });
    expect(id).toBeNull();
    const messages = await f.db.select().from(schema.messages).where(eq(schema.messages.orgId, f.org.id));
    expect(messages.filter((m) => m.meta.bodyCode === "kpi_ask")).toHaveLength(1);
    expect(messages.filter((m) => m.meta.actionCard)).toHaveLength(0);
  });

  test("a day's card comes for a sharp move, once each way it turns", async () => {
    f = await setup({ rightHand: true });
    await inZone(f);
    const { widget } = await salesWidget(f, 5000, 10000, NINE_MONDAY);
    await f.db.insert(schema.workspaceKpis).values({
      orgId: f.org.id,
      userId: f.owner.id,
      name: "Vendas",
      sourceKind: "widget",
      sourceId: widget.id,
    });
    const day = (slot: Date) =>
      postTeamWeek({ db: f.db, pubsub: f.pubsub }, f.org.id, {
        userId: f.owner.id,
        slot: slot.toISOString(),
        period: "day",
      });
    const id = await day(NINE_MONDAY);
    const card = await cardOf(f, id as string);
    expect((card as unknown as { moreRows: { kind: string; change: number }[] }).moreRows[0]).toMatchObject({
      kind: "kpi",
      change: -50,
    });
    // The next day it is still down by half: nothing new to say.
    expect(await day(new Date(NINE_MONDAY.getTime() + DAY))).toBeNull();
  });

  test("a database query reads its first cell under the agent's rules, and keeps the reading for next week", async () => {
    const d = await databaseSetup();
    try {
      const c = await connectDatabase(d);
      await giveDatabase(d, c.id, "read", { tables: ["public.orders"] });
      const { db, ...databases } = d.deps;
      const kpi = (name: string, query: string) =>
        d.f.db.insert(schema.workspaceKpis).values({
          orgId: d.f.org.id,
          userId: d.f.owner.id,
          name,
          sourceKind: "database",
          sourceId: c.id,
          agentId: d.f.agent.id,
          query,
        });
      await kpi("Pedidos pagos", "select count(*) from orders where status = 'paid'");
      // Outside the agent's tables: never read.
      await kpi("Contas", "select count(*) from users");
      const read = (at: Date) =>
        readKpis({ db, databases }, { orgId: d.f.org.id, userId: d.f.owner.id, admin: true }, at);
      const first = await read(FRIDAY);
      expect(first).toEqual([
        expect.objectContaining({ name: "Pedidos pagos", value: 467, before: null, change: null }),
      ]);
      expect(first[0]?.place).toEqual({ to: "agent", agentId: d.f.agent.id });
      // A clock change puts last week's slot an hour less than a week back: still last week's.
      const week = await read(new Date(FRIDAY.getTime() + 7 * DAY - 3_600_000));
      expect(week[0]).toMatchObject({ value: 467, before: 467, change: 0 });
      const logged = await d.f.db.select().from(schema.dbQueries).where(eq(schema.dbQueries.agentId, d.f.agent.id));
      expect(logged).toHaveLength(2);
      // The query tool turned off for every agent there: the number isn't read either.
      await d.f.db
        .update(schema.dbConnections)
        .set({ offActions: ["query"] })
        .where(eq(schema.dbConnections.id, c.id));
      expect(await read(new Date(FRIDAY.getTime() + 14 * DAY))).toEqual([]);
    } finally {
      await d.close();
    }
  });
});
