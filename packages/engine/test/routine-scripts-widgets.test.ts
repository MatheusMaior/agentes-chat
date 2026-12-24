import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import { noteLimitFor, type WidgetHeight, type WidgetSpec } from "@agenteschat/ui/widgets/spec";
import {
  askWidgetChange,
  createAgent,
  createDashboard,
  createDashboardToolSource,
  createWebToolSource,
  type DashboardDeps,
  drainOutbox,
  getOrCreateHome,
  getRoutineScript,
  getRoutineView,
  getWidget,
  handRoutinesTo,
  insertWidget,
  listRoutineRuns,
  listRoutines,
  namedTools,
  operatorRoutines,
  operatorRunTrace,
  PROMOTE_AFTER,
  PROPOSE_SCRIPT_TOOL,
  queueRoutineRun,
  RETIRE_AFTER_FAILURES,
  runRoutineNow,
  saveDashboardLayout,
  saveScript,
  setRoutineActive,
  shareDashboard,
  takeOverRoutine,
  undoRoutineScript,
  updateRoutine,
  updateWidget,
} from "../src";
import { scriptWork } from "../src/routine-scripts/guards";
import { scriptRepair } from "../src/routine-scripts/repair";
import { SCRIPT_LIMITS, setScriptSliceMs } from "../src/routine-scripts/sandbox";
import {
  NUMBER_TOLERANCE,
  notesApart,
  ownUpdate,
  widgetDataDiff,
  widgetFingerprint,
  widgetMismatch,
} from "../src/routine-scripts/widget";
import { addRunStep } from "../src/runs";
import { addMember, type Fixture, setup } from "./fixtures";
import { notificationsOf, routineRow, routineRunRow } from "./routine-fixtures";

/**
 * ADR 0317, its widgets addendum: a widget's agent writes its scheduled update as a script, tried at once against the
 * update it just made; the script proves itself beside the agent on the next scheduled updates, its data compared
 * with the agent's by code, then updates the widget with no AI. It hands the agent what it can't do, retires when
 * its data differ or its widget changes, and never touches a widget a script may not redo.
 */

const DAY = 86_400_000;
const api = "https://loja.example.com/vendas.json";
const page = "https://loja.example.com/pro";
const { dashboardWidgetUpdates: updates, dashboardWidgetRecipes: recipes, routineScripts } = schema;

/** What an agent would write for "sales per product, the best first". */
const SCRIPT = `export default async function ({ tools, update, escalate }) {
  const { vendas, parcial } = (await tools.web_fetch({ url: "${api}" })).json();
  if (parcial) return escalate("Os dados de hoje ainda são parciais.", { produtos: vendas.length });
  const rows = vendas.map((v) => ({ label: v.produto, value: v.total })).sort((a, b) => b.value - a.value);
  return update({ kind: "rank", rows, unit: "vendas" }, rows[0].label + " lidera com " + rows[0].value + " vendas");
}`;

/** The same, its unit in other words: not the data the agent gave. */
const OTHER_UNIT = SCRIPT.replace('unit: "vendas"', 'unit: "unidades"');

/** A KPI read from a page (ADR 0308's kind of widget). */
const KPI_SCRIPT = `export default async function ({ tools, update }) {
  const found = /R\\$ ([\\d.]+),(\\d+)/.exec((await tools.web_fetch({ url: "${page}" })).text);
  const value = Number(found[1].replace(".", "") + "." + found[2]);
  return update({ kind: "kpi", value, prefix: "R$" }, "R$ " + value);
}`;

const ASKED = "# A script for this widget";

interface Plan {
  /** The scripts it proposes when asked, one per call; none: it says why not. */
  answer?: string[];
  /** A note it adds to its update. */
  note?: string;
  /** Its update names the price field as its recipe (ADR 0308). */
  recipe?: boolean;
}

// The slice is wall time a loaded runner's pause can trip; routine-script-sandbox.test.ts tests it.
beforeAll(() => setScriptSliceMs(SCRIPT_LIMITS.wallMs));
afterAll(() => setScriptSliceMs());

let f: Fixture;
let plan: Plan = {};
/** What the judge answers when asked whether two notes say the same (default: no). */
let judged: number | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
  plan = {};
  judged = undefined;
});

const isWidget = (req: ModelRequest) => (req.tools ?? []).some((t) => t.name === "update_widget");
const widgetCalls = () => f.provider.calls.filter((c) => isWidget(c.request));
const proposalsIn = (req: ModelRequest) =>
  JSON.stringify(req.messages).split(`"name":"${PROPOSE_SCRIPT_TOOL}"`).length - 1;
/** Everything the last widget turn read: its system prompt and its messages. */
const lastRead = () => {
  const req = widgetCalls().at(-1)?.request;
  return req ? `${systemText(req.system)}\n${JSON.stringify(req.messages)}` : "";
};
const lastTools = () =>
  widgetCalls()
    .at(-1)
    ?.request.tools?.map((t) => t.name) ?? [];

async function scriptCodes(runId: string | null) {
  const trace = await operatorRunTrace(f.db, runId ?? "", { limit: 100, secret: "fake-operator-secret" });
  return trace?.steps.map((s) => s.code).filter((code) => code?.startsWith("script."));
}

type Kind = "rank" | "kpi" | "text";

async function widgetWith(kind: Kind = "rank", extra: { alert?: boolean; allowed?: boolean; home?: boolean } = {}) {
  const shop = {
    during: undefined as undefined | (() => Promise<unknown>),
    sales: [
      { produto: "Pro", total: 12 },
      { produto: "Max", total: 30 },
      { produto: "Mini", total: 5 },
    ],
    partial: false,
    fail: false,
    price: "100,00",
  };
  const deps = {} as DashboardDeps;
  /** The data the agent works out from what it read, as the script would. */
  const ranked = () => shop.sales.map((v) => ({ label: v.produto, value: v.total })).sort((a, b) => b.value - a.value);
  const agentUpdate = () => {
    if (kind === "kpi") {
      const value = Number(shop.price.replace(".", "").replace(",", "."));
      return {
        data: { kind: "kpi", value, prefix: "R$" },
        summary: `R$ ${value}`,
        ...(plan.recipe ? { recipe: { tool: "web_fetch", line: "Plano Pro mensal: R$ {value}", decimal: "," } } : {}),
      };
    }
    if (kind === "text") return { data: { kind: "text", items: ["Max segue na frente."] }, summary: "Max na frente" };
    const rows = ranked();
    return {
      data: { kind: "rank", rows, unit: "vendas", ...(plan.note ? { note: plan.note } : {}) },
      summary: `${rows[0]?.label} lidera com ${rows[0]?.value} vendas`,
      sources: ["Loja"],
    };
  };
  f = await setup({
    routineScripts: true,
    judge: (kind, id) => (kind === "routine_script_report" && id === "same" ? judged : undefined),
    toolSources: [
      createWebToolSource({
        resolveHost: async () => ["93.184.216.34"],
        fetch: async (address) => {
          await shop.during?.();
          if (shop.fail) throw new Error("connection reset");
          if (String(address) === api)
            return new Response(JSON.stringify({ vendas: shop.sales, parcial: shop.partial }), {
              headers: { "Content-Type": "application/json" },
            });
          if (String(address) === page)
            return new Response(`<p>Plano Pro mensal: R$ ${shop.price}</p>`, {
              headers: { "Content-Type": "text/html" },
            });
          throw new Error("unexpected URL");
        },
      }),
      createDashboardToolSource(deps),
    ],
    reply(req) {
      if (!isWidget(req)) return { chunks: ["OK"] };
      const seen = JSON.stringify(req.messages);
      if (seen.includes(ASKED)) {
        const code = plan.answer?.[proposalsIn(req)];
        if (code !== undefined)
          return {
            chunks: [],
            toolUses: [
              {
                name: PROPOSE_SCRIPT_TOOL,
                input: { code, summary: "Ordena as vendas por produto, a maior primeiro." },
              },
            ],
          };
        return { chunks: [proposalsIn(req) > 0 ? "Escrevi o script." : "Sem script: cada nota pede julgamento."] };
      }
      if (seen.includes("Updated:") || seen.includes("Recorded:") || seen.includes("already updated"))
        return { chunks: ["Conferi as vendas."] };
      if (!seen.includes('"type":"tool_result"'))
        return { chunks: [], toolUses: [{ name: "web_fetch", input: { url: kind === "kpi" ? page : api } }] };
      return { chunks: [], toolUses: [{ name: "update_widget", input: agentUpdate() }] };
    },
  });
  Object.assign(deps, { db: f.db, pubsub: f.pubsub, context: f.context });
  const board = extra.home
    ? await getOrCreateHome(deps, f.owner.id, f.org.id)
    : await createDashboard(deps, f.owner.id, f.org.id, {
        title: "Loja",
        audience: "private",
        editPolicy: "owner",
      });
  const first: Record<Kind, WidgetSpec> = {
    rank: { kind: "rank", rows: [{ label: "Max", value: 1 }], unit: "vendas" },
    kpi: { kind: "kpi", value: 99, prefix: "R$" },
    text: { kind: "text", items: ["Ainda sem vendas."] },
  };
  const w = await insertWidget(deps, {
    orgId: f.org.id,
    dashboardId: board.id,
    agentId: f.agent.id,
    title: "Vendas por produto",
    prompt: "Vendas de hoje por produto, a maior primeiro.",
    format: kind,
    schedule: "hour",
    spec: first[kind],
    ...(extra.alert ? { alert: { enabled: true, condition: "Max abaixo de 10", userId: f.owner.id } } : {}),
    createdByUserId: f.owner.id,
  });
  const routineId = w.routineId ?? "";
  // Off by default while habits are tried out (ADR 0317 §5), a widget's routine too: a person turned them on.
  if (extra.allowed !== false)
    await f.db.update(schema.routines).set({ scriptsAllowed: true }).where(eq(schema.routines.id, routineId));
  let slot = 0;
  /** One firing (scheduled by default, each a minute after the last, all in the past hour), run to its end. */
  const fire = async (trigger: "schedule" | "manual" = "schedule") => {
    const before = widgetCalls().length;
    const at = new Date(Date.now() - 3_600_000 + ++slot * 60_000);
    const queued = await queueRoutineRun({ db: f.db }, await routineRow(f, routineId), at, trigger);
    if (!queued) throw new Error("slot taken");
    await drainOutbox(f.db, f.handlers);
    const rows = await f.db.select().from(updates).where(eq(updates.routineRunId, queued.id));
    return {
      run: await routineRunRow(f, queued.id),
      updates: rows,
      view: await getWidget(deps, f.owner.id, f.org.id, w.id),
      turns: widgetCalls().length - before,
    };
  };
  const script = async () => (await f.db.select().from(routineScripts).orderBy(routineScripts.createdAt)).at(-1);
  /** The firing whose agent, asked once its update is done, writes the script. */
  const write = async () => {
    plan = { answer: [SCRIPT] };
    const fired = await fire();
    plan = {};
    return fired;
  };
  /** Written, then made active as if it had agreed in shadow. */
  const promoted = async () => {
    await write();
    await f.db.update(routineScripts).set({ status: "active", agreements: PROMOTE_AFTER, promotedAt: new Date() });
  };
  /** A script put in place directly, proved on the widget as it is now. */
  const install = async (code: string, status: "shadow" | "active") => {
    const [row] = await f.db.select().from(schema.dashboardWidgets).where(eq(schema.dashboardWidgets.id, w.id));
    if (!row) throw new Error("no widget");
    const saved = await saveScript(f.db, {
      orgId: f.org.id,
      routineId,
      agentId: f.agent.id,
      code,
      summary: "Lê o número da página.",
      tools: namedTools(code),
      state: {},
      sourceRunId: crypto.randomUUID(),
      replaces: null,
      work: scriptWork(await routineRow(f, routineId)),
      widgetFingerprint: widgetFingerprint(row),
    });
    if (!saved) throw new Error("habits are off");
    if (status === "active")
      await f.db
        .update(routineScripts)
        .set({ status: "active", agreements: PROMOTE_AFTER, promotedAt: new Date() })
        .where(eq(routineScripts.id, saved.id));
  };
  return { w, deps, shop, routineId, fire, script, write, promoted, install };
}

test("asked once its update is done, the agent's script must give that update's data; it proves itself in shadow, then updates the widget with no AI", async () => {
  const s = await widgetWith();
  plan = { answer: [OTHER_UNIT, SCRIPT] };
  const first = await s.fire();
  plan = {};
  // The update is the agent's own, and the only one: the trials' data were held back.
  expect(first.run.status).toBe("reported");
  expect(first.updates).toHaveLength(1);
  expect(first.updates[0]).toMatchObject({ agentRunId: first.run.agentRunId, summary: "Max lidera com 30 vendas" });
  expect(first.view.spec).toEqual({
    kind: "rank",
    rows: [
      { label: "Max", value: 30 },
      { label: "Pro", value: 12 },
      { label: "Mini", value: 5 },
    ],
    unit: "vendas",
  });
  // The question came in a turn of its own, after the update.
  const calls = widgetCalls();
  expect(JSON.stringify(calls[1]?.request.messages)).not.toContain(ASKED);
  expect(JSON.stringify(calls[3]?.request.messages)).toContain(ASKED);
  expect(JSON.stringify(calls[3]?.request.messages)).toContain("the very data you just gave update_widget");
  expect(calls[3]?.request.tools?.map((t) => t.name)).toContain(PROPOSE_SCRIPT_TOOL);
  // A script never redoes a widget from what it couldn't read: it hands that update back.
  expect(calls[3]?.request.tools?.find((t) => t.name === PROPOSE_SCRIPT_TOOL)?.description).toContain(
    "When it can't read or find what it needs (a field missing, an answer of another shape), it escalates: it never updates from what it couldn't read.",
  );
  // A trial whose data differ from the update is refused with where; the next is saved.
  const told = lastRead();
  expect(told).toContain("The trial's data aren't the ones you gave update_widget");
  expect(told).toContain("unidades");
  expect(told).toContain("(2 left in this run)");
  expect(told).toContain("Trial: It gave the same data as your update.");
  expect(await scriptCodes(first.run.agentRunId)).toEqual(["script.trial.differs"]);
  expect(await s.script()).toMatchObject({
    status: "shadow",
    agentId: f.agent.id,
    tools: ["web_fetch"],
    agreements: 0,
    sourceRunId: first.run.agentRunId,
  });
  expect((await s.script())?.widgetFingerprint).toMatch(/^[0-9a-f]{64}$/);

  // In shadow the agent updates as always, the script beside it: nothing of it reaches the agent.
  for (let i = 1; i <= PROMOTE_AFTER; i++) {
    const shadow = await s.fire();
    expect(shadow.turns).toBe(3);
    expect(shadow.updates).toHaveLength(1);
    expect(shadow.run.script).toEqual(
      expect.objectContaining({ mode: "shadow", outcome: "report", calls: 1, verdict: "agreed" }),
    );
    // Its data left the routine run once compared.
    expect(shadow.run.script).not.toHaveProperty("data");
    expect(lastRead()).not.toContain("# Your script");
    expect(lastRead()).not.toContain(ASKED);
    expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  }
  expect(await s.script()).toMatchObject({ status: "active", agreements: PROMOTE_AFTER });
  const notices = await notificationsOf(f, "routine_script");
  expect(notices.map((n) => n.userId)).toEqual([f.owner.id]);

  // Active: the script updates the widget, through update_widget, with no model call.
  s.shop.sales = [
    { produto: "Pro", total: 40 },
    { produto: "Max", total: 31 },
  ];
  const served = await s.fire();
  expect(served.turns).toBe(0);
  expect(served.run).toMatchObject({ status: "reported", summary: "Pro lidera com 40 vendas" });
  expect(served.run.script).toMatchObject({ mode: "active", outcome: "report", calls: 1 });
  expect(served.updates).toHaveLength(1);
  expect(served.updates[0]).toMatchObject({
    status: "ok",
    summary: "Pro lidera com 40 vendas",
    agentRunId: served.run.agentRunId,
  });
  expect(served.view.spec).toEqual({
    kind: "rank",
    rows: [
      { label: "Pro", value: 40 },
      { label: "Max", value: 31 },
    ],
    unit: "vendas",
  });
  // Its sources stay the ones the agent named.
  expect(served.view.sources).toEqual(["Loja"]);
  expect(await s.script()).toMatchObject({ status: "active", finished: 1, escalated: 0 });
});

test("what a script's data are held to is the agent's own update of that firing, its last, by the widget's index", async () => {
  const s = await widgetWith();
  const { run, updates: made } = await s.fire();
  const [mine] = made;
  if (!mine?.routineRunId || !mine.agentRunId) throw new Error("no update");
  expect(await ownUpdate(f.db, f.org.id, s.w.id, run.id)).toEqual(mine.spec);
  expect(await ownUpdate(f.db, f.org.id, s.w.id, run.id, mine.agentRunId)).toEqual(mine.spec);
  // Another agent run's, another widget's or a failed one: not this agent's update.
  expect(await ownUpdate(f.db, f.org.id, s.w.id, run.id, crypto.randomUUID())).toBeNull();
  expect(await ownUpdate(f.db, f.org.id, crypto.randomUUID(), run.id)).toBeNull();
  await f.db.update(updates).set({ status: "failed" }).where(eq(updates.id, mine.id));
  expect(await ownUpdate(f.db, f.org.id, s.w.id, run.id)).toBeNull();
  // Two (a run updates its widget once, but should two ever stand): what the widget was left showing.
  const later = { kind: "rank", rows: [{ label: "Pro", value: 40 }], unit: "vendas" };
  await f.db.update(updates).set({ status: "ok" }).where(eq(updates.id, mine.id));
  await f.db.insert(updates).values({
    orgId: f.org.id,
    widgetId: s.w.id,
    routineRunId: mine.routineRunId,
    agentRunId: mine.agentRunId,
    status: "ok",
    spec: later,
    createdAt: new Date(mine.createdAt.getTime() + 1000),
  });
  expect(await ownUpdate(f.db, f.org.id, s.w.id, run.id)).toEqual(later);
});

test("an active widget script hands its agent the update it can't make, the read that failed and data the widget refuses", async () => {
  const s = await widgetWith();
  await s.promoted();
  s.shop.partial = true;
  const handed = await s.fire();
  expect(handed.turns).toBe(3);
  expect(handed.run.status).toBe("reported");
  expect(handed.updates[0]?.agentRunId).toBe(handed.run.agentRunId);
  expect(handed.run.script).toMatchObject({ mode: "active", outcome: "escalate", calls: 1 });
  expect(lastRead()).toContain("# Your script handed you this update");
  expect(lastRead()).toContain("People know this script as the widget's habit");
  expect(lastRead()).toContain("Os dados de hoje ainda são parciais.");
  // That update may write a better script.
  expect(lastTools()).toContain(PROPOSE_SCRIPT_TOOL);
  s.shop.partial = false;

  // Data update_widget would refuse are the script's failure: the agent updates.
  const bad = SCRIPT.replace("value: v.total", 'value: "muitas"');
  await f.db.update(routineScripts).set({ code: bad });
  const refused = await s.fire();
  expect(refused.run.script).toMatchObject({ mode: "active", outcome: "error", code: "script.data" });
  expect(refused.updates).toHaveLength(1);
  expect(refused.updates[0]?.agentRunId).toBe(refused.run.agentRunId);
  expect(refused.view.spec).toMatchObject({ rows: [{ label: "Max", value: 30 }, { label: "Pro" }, { label: "Mini" }] });
  expect(lastRead()).toContain("# Your script failed this update");
  await f.db.update(routineScripts).set({ code: SCRIPT });

  s.shop.fail = true;
  for (let i = 2; i <= RETIRE_AFTER_FAILURES; i++) {
    const failed = await s.fire();
    expect(failed.run.script).toMatchObject({ mode: "active", outcome: "error", code: "script.tool" });
    expect(lastRead()).toContain("# Your script failed this update");
  }
  expect(lastRead()).toContain("so it was retired and the widget is yours again");
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "failing" });
});

test("one failed read in shadow leaves the cursor and proof alone, and a recovered source can still promote", async () => {
  const s = await widgetWith();
  await s.write();
  expect((await s.fire()).run.script).toMatchObject({ mode: "shadow", verdict: "agreed" });
  const before = await s.script();
  s.shop.fail = true;
  const missed = await s.fire();
  expect(missed.run.script).toMatchObject({ mode: "shadow", outcome: "error", code: "script.tool" });
  expect(missed.run.script).not.toHaveProperty("verdict");
  expect(await scriptCodes(missed.run.agentRunId)).toEqual(["script.shadow.tool"]);
  expect(missed.updates).toHaveLength(1);
  expect(missed.updates[0]?.agentRunId).toBe(missed.run.agentRunId);
  expect(lastRead()).not.toContain(ASKED);
  expect(await s.script()).toMatchObject({
    status: "shadow",
    agreements: 1,
    failuresInRow: 1,
    state: before?.state,
    lastRunAt: before?.lastRunAt,
  });
  s.shop.fail = false;
  for (let i = 1; i < PROMOTE_AFTER; i++) {
    expect((await s.script())?.status).toBe("shadow");
    expect((await s.fire()).run.script).toMatchObject({ mode: "shadow", verdict: "agreed" });
  }
  expect(await s.script()).toMatchObject({ status: "active", agreements: PROMOTE_AFTER, failuresInRow: 0 });
  const active = await s.fire();
  expect(active.turns).toBe(0);
  expect(active.updates).toHaveLength(1);
}, 30_000);

test("failed reads in shadow stop at the consecutive failure limit, with only the agent updating", async () => {
  const s = await widgetWith();
  await s.write();
  s.shop.fail = true;
  for (let i = 0; i < RETIRE_AFTER_FAILURES; i++) {
    const failed = await s.fire();
    expect(failed.run.script).toMatchObject({ mode: "shadow", outcome: "error", code: "script.tool" });
    expect(failed.updates).toHaveLength(1);
    expect(failed.updates[0]?.agentRunId).toBe(failed.run.agentRunId);
    expect(lastRead()).not.toContain(ASKED);
  }
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "failing", agreements: 0 });
  expect((await s.fire()).run.script).toBeNull();
  s.shop.fail = false;
  await aDayLater();
  await s.write();
  expect(lastRead()).toContain("a source read failed");
  expect(await s.script()).toMatchObject({ status: "shadow", agreements: 0, failuresInRow: 0 });
}, 30_000);

/** Move the invitation, the script versions and their proofs back together without changing the scheduler clock. */
async function aDayLater() {
  const ago = sql`interval '25 hours'`;
  await f.db.update(schema.routines).set({ scriptAskedAt: sql`${schema.routines.scriptAskedAt} - ${ago}` });
  await f.db.update(routineScripts).set({
    createdAt: sql`${routineScripts.createdAt} - ${ago}`,
    retiredAt: sql`${routineScripts.retiredAt} - ${ago}`,
  });
  await f.db.update(schema.routineRuns).set({ createdAt: sql`${schema.routineRuns.createdAt} - ${ago}` });
}

test("one repair after a shadow mismatch uses a fresh trial and starts the proof over", async () => {
  const s = await widgetWith();
  await s.write();
  await s.fire();
  const version = await s.script();
  plan = { note: "Líder do dia" };
  const failed = await s.fire();
  expect(failed.run.script).toMatchObject({ mode: "shadow", verdict: "disagreed", mismatch: "widget_note" });
  expect(await scriptCodes(failed.run.agentRunId)).toEqual(["script.shadow.widget_note"]);
  const listed = await operatorRoutines(f.db, f.org.id, { limit: 10 });
  expect(listed?.routines.find((r) => r.id === s.routineId)?.script).toMatchObject({
    status: "retired",
    agreements: 1,
    lastAttemptRunId: failed.run.agentRunId,
    retiredReason: "disagreed",
  });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "disagreed" });
  expect((await s.fire()).turns).toBe(3);
  await aDayLater();
  plan.answer = [SCRIPT.replace('unit: "vendas"', 'unit: "vendas", note: "Líder do dia"')];
  const repair = await s.fire();
  expect(lastRead()).toContain(ASKED);
  expect(lastRead()).toContain("the widget note");
  expect(repair.updates).toHaveLength(1);
  expect(repair.updates[0]?.agentRunId).toBe(repair.run.agentRunId);
  expect((await s.script())?.id).not.toBe(version?.id);
  expect(await s.script()).toMatchObject({ status: "shadow", sourceRunId: repair.run.agentRunId, agreements: 0 });
  plan.answer = [];
  for (let i = 0; i < PROMOTE_AFTER; i++) {
    const proving = await s.fire();
    expect(proving.run.script).toMatchObject({ mode: "shadow", verdict: "agreed" });
    expect(proving.updates).toHaveLength(1);
    expect(lastRead()).not.toContain(ASKED);
  }
  const active = await s.fire();
  expect(active.turns).toBe(0);
  expect(active.view.spec).toMatchObject({ note: plan.note });
  expect(await scriptCodes(active.run.agentRunId)).toEqual(["script.active.report"]);
}, 30_000);

test("a pre-upgrade disagreement gets one offer even if the agent declines it", async () => {
  const s = await widgetWith();
  await s.write();
  plan.note = "Nota da primeira avaliação";
  const { run } = await s.fire();
  await f.db
    .update(schema.routineRuns)
    .set({ script: sql`${schema.routineRuns.script} - 'mismatch'` })
    .where(eq(schema.routineRuns.id, run.id));
  await aDayLater();
  const refused = await s.fire();
  expect(lastRead()).toContain(ASKED);
  expect(lastRead()).toContain("the data differed");
  expect(lastRead()).not.toContain("the widget note differed");
  expect((await routineRunRow(f, run.id)).script).toMatchObject({ repairRunId: refused.run.agentRunId });
  const history = await listRoutineRuns(f.db, f.owner.id, f.org.id, s.routineId);
  expect(history.find((r) => r.id === run.id)?.script).toEqual({
    mode: "shadow",
    outcome: "report",
    verdict: "disagreed",
  });
  await aDayLater();
  expect((await s.fire()).turns).toBe(3);
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
}, 30_000);

test("a failed replacement cannot start a cycle of early repairs", async () => {
  const s = await widgetWith();
  await s.write();
  plan.note = "Nota de hoje";
  await s.fire();
  await aDayLater();
  plan.answer = [OTHER_UNIT, SCRIPT.replace('unit: "vendas"', 'unit: "vendas", note: "Nota de hoje"')];
  const repaired = await s.fire();
  expect(await s.script()).toMatchObject({ status: "shadow", sourceRunId: repaired.run.agentRunId });
  plan = {};
  expect((await s.fire()).run.script).toMatchObject({ mismatch: "widget_note", verdict: "disagreed" });
  await aDayLater();
  expect((await s.fire()).turns).toBe(3);
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  expect(await f.db.select().from(routineScripts)).toHaveLength(2);
}, 30_000);

test("invalid widget data retire immediately, and turning habits off blocks the later repair", async () => {
  const s = await widgetWith();
  // A new data shape the script didn't expect, after the successful trial.
  plan.answer = [SCRIPT.replace("value: v.total", 'value: v.total < 0 ? "n/a" : v.total')];
  await s.fire();
  plan = {};
  s.shop.sales.push({ produto: "Novo", total: -1 });
  const failed = await s.fire();
  expect(failed.run.script).toMatchObject({ mode: "shadow", outcome: "error", code: "script.data" });
  expect(failed.updates).toHaveLength(1);
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "failing", failuresInRow: 1 });
  await aDayLater();
  await updateRoutine(s.deps, f.owner.id, f.org.id, s.routineId, { scriptsAllowed: false });
  await s.fire();
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  expect(lastRead()).not.toContain(ASKED);
  expect((await routineRunRow(f, failed.run.id)).script).not.toHaveProperty("repairRunId");
}, 30_000);

test("only one firing can reserve a repair, for the same widget, agent and organization", async () => {
  const s = await widgetWith();
  await s.write();
  plan.note = "Uma nota";
  const { run } = await s.fire();
  await aDayLater();
  const routine = await routineRow(f, s.routineId);
  const fingerprint = (await s.script())?.widgetFingerprint ?? "";
  const now = new Date();
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const offer = (id: string) => scriptRepair(f.db, routine, fingerprint, id, now, "offer");
  expect(await scriptRepair(f.db, routine, "changed", first, now, "offer")).toBeNull();
  expect(
    await scriptRepair(f.db, { ...routine, agentId: crypto.randomUUID() }, fingerprint, first, now, "offer"),
  ).toBeNull();
  expect(
    await scriptRepair(f.db, { ...routine, orgId: crypto.randomUUID() }, fingerprint, first, now, "offer"),
  ).toBeNull();
  expect(await scriptRepair(f.db, routine, fingerprint, first, now, "ask")).toBeNull();
  if (!run.script) throw new Error("no proof");
  const proof = run.script;
  const setProof = (line: schema.RoutineRunScript) =>
    f.db.update(schema.routineRuns).set({ script: line }).where(eq(schema.routineRuns.id, run.id));
  // The agent acted on that update: no script mends it.
  await setProof({ ...proof, mismatch: "agent_action" });
  await addRunStep(f.db, { orgId: f.org.id, id: run.agentRunId ?? "" }, "tool_call", { name: "create_issue" });
  expect(await offer(first)).toBeNull();
  await setProof({ ...proof, mode: "recheck" });
  expect(await offer(first)).toBeNull();
  await setProof(proof);
  const results = await Promise.all([offer(first), offer(second)]);
  expect(results.filter(Boolean)).toHaveLength(1);
  const winner = results[0] ? first : second;
  expect((await routineRunRow(f, run.id)).script?.repairRunId).toBe(winner);
  expect(await scriptRepair(f.db, routine, fingerprint, winner, now, "ask")).toContain("the widget note");
  expect(await offer(crypto.randomUUID())).toBeNull();
}, 30_000);

test("in shadow an update whose data differ from the agent's retires the script, and the question waits", async () => {
  const s = await widgetWith();
  await s.write();
  // The agent words a note of its own: the script, which writes none, isn't the agent.
  plan = { note: "Semana boa para o Max." };
  const differed = await s.fire();
  expect(differed.run.script).toEqual(
    expect.objectContaining({ mode: "shadow", outcome: "report", verdict: "disagreed" }),
  );
  expect(differed.run.script).not.toHaveProperty("data");
  expect(differed.view.spec).toMatchObject({ note: "Semana boa para o Max." });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "disagreed" });

  plan = {};
  await f.db.update(schema.routines).set({ scriptAskedAt: new Date(Date.now() - 15 * DAY) });
  const waits = await s.fire();
  expect(waits.turns).toBe(3);
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  await f.db.update(routineScripts).set({ retiredAt: new Date(Date.now() - 8 * DAY) });
  const asked = await s.fire();
  expect(asked.turns).toBe(4);
  expect(lastRead()).toContain(ASKED);
  expect(lastRead()).toContain("its data differed from yours on an update");
});

test("new instructions retire the widget's script at once; the agent updates it again and may write another", async () => {
  const s = await widgetWith();
  await s.promoted();
  await updateWidget(s.deps, f.owner.id, f.org.id, s.w.id, { prompt: "Vendas da semana por produto." });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "edited" });
  expect((await routineRow(f, s.routineId)).scriptAskedAt).toBeNull();
  const edited = await s.fire();
  expect(edited.run.script).toBeNull();
  expect(edited.updates[0]?.agentRunId).toBe(edited.run.agentRunId);
  expect(lastRead()).not.toContain("# Your script");
  // New work, as for a routine whose instructions changed: asked again once its update is done.
  expect(edited.turns).toBe(4);
  expect(lastRead()).toContain(ASKED);
});

test("a change that skips the widget's routine retires the script at its next update all the same", async () => {
  const s = await widgetWith();
  await s.promoted();
  const [row] = await f.db.select().from(schema.dashboardWidgets).where(eq(schema.dashboardWidgets.id, s.w.id));
  if (!row) throw new Error("no widget");
  // Another width with another note limit, saved with the board's layout: its routine never hears of it.
  const w = row.w >= 4 ? 2 : 4;
  expect(noteLimitFor(w)).not.toBe(noteLimitFor(row.w));
  await saveDashboardLayout(s.deps, f.owner.id, f.org.id, row.dashboardId, {
    widgets: [{ id: row.id, position: row.position, w, h: row.h as WidgetHeight }],
  });
  expect(await s.script()).toMatchObject({ status: "active" });
  const resized = await s.fire();
  expect(resized.turns).toBe(3);
  expect(resized.run.script).toBeNull();
  expect(resized.updates[0]?.agentRunId).toBe(resized.run.agentRunId);
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "edited" });
});

test("an alert turned on retires a widget's script: whether to alert is the agent's call", async () => {
  const s = await widgetWith();
  await s.promoted();
  await updateWidget(s.deps, f.owner.id, f.org.id, s.w.id, {
    alert: { enabled: true, condition: "Max abaixo de 10" },
  });
  const alerting = await s.fire();
  expect(alerting.turns).toBe(3);
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "edited" });
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
});

test("a widget's routine turns habits off too: its script retires, and its updates are the agent's, unasked", async () => {
  const s = await widgetWith();
  await s.promoted();
  const view = () => getRoutineView(f.db, f.owner.id, f.org.id, s.routineId);
  expect(await view()).toMatchObject({ scriptsAllowed: true, scriptable: true, script: { status: "active" } });
  // The switch is changed on the routine, as pausing it is: the rest is the widget's.
  const off = await updateRoutine(s.deps, f.owner.id, f.org.id, s.routineId, { scriptsAllowed: false });
  expect(off).toMatchObject({ scriptsAllowed: false, script: null });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "off" });
  await f.db.update(schema.routines).set({ scriptAskedAt: null });
  const update = await s.fire();
  expect(update.run.script).toBeNull();
  expect(update.updates[0]?.agentRunId).toBe(update.run.agentRunId);
  expect(update.turns).toBe(3);
  expect(lastRead()).not.toContain(ASKED);
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
});

test("a widget's routine is off by default too: its updates are its agent's, unasked", async () => {
  const s = await widgetWith("rank", { allowed: false });
  expect(await getRoutineView(f.db, f.owner.id, f.org.id, s.routineId)).toMatchObject({
    scriptsAllowed: false,
    scriptable: true,
    script: null,
  });
  const update = await s.fire();
  expect(update.run.script).toBeNull();
  expect(update.updates[0]?.agentRunId).toBe(update.run.agentRunId);
  expect(lastRead()).not.toContain(ASKED);
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  expect(await s.script()).toBeUndefined();
});

test("a widget a script may not redo has no room for a habit: its routine shows no switch", async () => {
  const alerting = await widgetWith("rank", { alert: true });
  expect(await getRoutineView(f.db, f.owner.id, f.org.id, alerting.routineId)).toMatchObject({
    scriptsAllowed: true,
    scriptable: false,
  });
});

test("a widget handed to another agent goes back to an agent: the script was the other one's", async () => {
  const s = await widgetWith();
  await s.promoted();
  const other = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops", role: "Operations", instructions: "", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await updateWidget(s.deps, f.owner.id, f.org.id, s.w.id, { agentId: other.id });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "agent_changed" });
  const moved = await s.fire();
  expect(moved.run.script).toBeNull();
  expect(moved.updates[0]?.agentRunId).toBe(moved.run.agentRunId);
  // The new agent is asked for a script of its own once its update is done.
  expect(moved.turns).toBe(4);
  expect(lastRead()).toContain(ASKED);
});

test("a person's Update now and a change request are the agent's, script or not", async () => {
  const s = await widgetWith();
  await s.promoted();
  const now = await s.fire("manual");
  expect(now.turns).toBe(3);
  expect(now.run.script).toBeNull();
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);

  await askWidgetChange(s.deps, f.owner.id, f.org.id, s.w.id, "Mostre também o Mini.");
  const before = widgetCalls().length;
  await drainOutbox(f.db, f.handlers);
  expect(widgetCalls().length - before).toBe(3);
  const [changed] = await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.trigger, "event"));
  expect(changed?.script).toBeNull();
  expect(await s.script()).toMatchObject({ status: "active", finished: 0 });
});

test("a widget whose alert is on or that shows sentences is never asked for a script", async () => {
  const alerting = await widgetWith("rank", { alert: true });
  const run = await alerting.fire();
  expect(run.turns).toBe(3);
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  expect((await routineRow(f, alerting.routineId)).scriptAskedAt).toBeNull();
  await f.close();

  const text = await widgetWith("text");
  const written = await text.fire();
  expect(written.run.status).toBe("reported");
  expect(written.turns).toBe(3);
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  expect((await routineRow(f, text.routineId)).scriptAskedAt).toBeNull();
});

test("a script beside the agent never stands in the way of the agent's verified read (ADR 0308)", async () => {
  const s = await widgetWith("kpi");
  await s.install(KPI_SCRIPT, "shadow");
  // The script reads the page first in the same run; the agent then reads it and names the field.
  plan = { recipe: true };
  const proved = await s.fire();
  expect(proved.run.script).toMatchObject({ mode: "shadow", outcome: "report", calls: 1, verdict: "agreed" });
  expect(await f.db.select().from(recipes)).toHaveLength(1);
  // The verified read does the next one, before any script: no model, no script line.
  plan = {};
  s.shop.price = "120,00";
  const read = await s.fire();
  expect(read.turns).toBe(0);
  expect(read.run.script).toBeNull();
  expect(read.view.spec).toMatchObject({ value: 120 });
  // And a widget a verified read keeps is asked for no script.
  expect((await routineRow(f, s.routineId)).scriptAskedAt).toBeNull();
});

test("a widget a verified read keeps is neither asked for a script nor served by one", async () => {
  const s = await widgetWith("kpi");
  plan = { recipe: true };
  const first = await s.fire();
  expect(first.turns).toBe(3);
  expect(await f.db.select().from(recipes)).toHaveLength(1);
  expect((await routineRow(f, s.routineId)).scriptAskedAt).toBeNull();
  await s.install(KPI_SCRIPT, "active");
  // Its read due a review: the agent does that update, and the active script stands aside.
  await f.db.update(recipes).set({ reviewedAt: new Date(Date.now() - 8 * DAY) });
  const reviewed = await s.fire();
  expect(reviewed.turns).toBe(3);
  expect(reviewed.run.script).toBeNull();
  expect(await s.script()).toMatchObject({ status: "active", finished: 0 });
});

test("data agree when their words and numbers do, whatever the spacing, case or a hair of difference", () => {
  const mine = { kind: "rank", rows: [{ label: "Max  ", value: 30 }], unit: "Vendas.", note: "Hoje" };
  expect(
    widgetDataDiff(mine, { kind: "rank", rows: [{ label: "max", value: 30.1 }], unit: "vendas", note: "hoje" }),
  ).toEqual([]);
  expect(30 * (1 + NUMBER_TOLERANCE)).toBeGreaterThan(30.1);
  expect(widgetDataDiff({ kind: "kpi", value: 100 }, { kind: "kpi", value: 101 })).toEqual(["value: 100 vs 101"]);
  expect(widgetDataDiff({ kind: "kpi", value: 0 }, { kind: "kpi", value: 0.001 })).toEqual(["value: 0 vs 0.001"]);
  expect(widgetDataDiff({ kind: "rank", rows: [1, 2] }, { kind: "rank", rows: [1] })).toEqual(["rows: 2 items vs 1"]);
  expect(widgetDataDiff({ kind: "kpi", value: 1 }, { kind: "kpi", value: 1, note: "x" })).toEqual([
    'note: none vs "x"',
  ]);
  expect(widgetDataDiff({ kind: "kpi", value: 1, up: true }, { kind: "kpi", value: 1, up: false })).toEqual([
    "up: true vs false",
  ]);
  expect(widgetDataDiff({ kind: "kpi" }, { kind: "line" })).toEqual(['kind: "kpi" vs "line"']);
  expect(widgetMismatch(mine, mine)).toBeUndefined();
  expect(widgetMismatch(mine, { ...mine, note: undefined })).toBe("widget_note");
  expect(widgetMismatch(mine, { ...mine, unit: "units" })).toBe("widget_text");
  expect(widgetMismatch(mine, { ...mine, rows: [] })).toBe("widget_structure");
  expect(widgetMismatch(mine, { ...mine, rows: [{ label: "Max", value: 31 }] })).toBe("widget_number");
  // The gravest first, and a text that differs in its numbers alone moved as they did.
  expect(widgetMismatch(mine, { ...mine, rows: [{ label: "Max", value: 31 }], unit: "units" })).toBe("widget_text");
  expect(widgetMismatch({ ...mine, note: "30 hoje" }, { ...mine, note: "31 hoje" })).toBe("widget_number");
  // Two notes are weighed only when nothing else sets the updates apart.
  expect(notesApart(mine, { ...mine, note: "Neste dia" })).toEqual({ mine: "Hoje", theirs: "Neste dia" });
  expect(notesApart(mine, { ...mine, note: "Neste dia", unit: "units" })).toBeNull();
  expect(notesApart(mine, { ...mine, note: undefined })).toBeNull();
  expect(notesApart(mine, mine)).toBeNull();
});

test("a lost acknowledgment after a widget commit cannot replay the update or call the agent", async () => {
  const s = await widgetWith();
  await s.promoted();
  const gateway = f.tools;
  if (!gateway) throw new Error("Missing test gateway");
  const invoke = gateway.invoke.bind(gateway);
  gateway.invoke = async (ctx, call, expected) => {
    const result = await invoke(ctx, call, expected);
    if (call.name === "update_widget" && ctx.scriptDelivery) throw new Error("Lost acknowledgment");
    return result;
  };
  s.shop.sales = [{ produto: "Pro", total: 80 }];
  const last = await s.fire();
  expect(last.run).toMatchObject({ status: "reported", script: { mode: "active", outcome: "report" } });
  expect(last.turns).toBe(0);
  expect(last.updates).toHaveLength(1);
  expect(last.view.spec).toMatchObject({ rows: [{ label: "Pro", value: 80 }] });
  expect(await s.script()).toMatchObject({ status: "active", finished: 1, failuresInRow: 0 });
}, 30_000);

test("a widget script cannot publish a reading after its instructions changed", async () => {
  const s = await widgetWith();
  await s.promoted();
  const prompt = "Apenas vendas de ontem, sem as de hoje.";
  s.shop.sales = [{ produto: "Produto antigo", total: 70 }];
  s.shop.during = async () => {
    s.shop.during = undefined;
    await updateWidget(s.deps, f.owner.id, f.org.id, s.w.id, { prompt });
  };
  const last = await s.fire();
  expect(last.view.prompt).toBe(prompt);
  expect((await s.script())?.retiredReason).toBe("edited");
  expect(last.run.status).toBe("superseded");
  expect(last.turns).toBe(0);
  expect(last.updates).toHaveLength(0);
  expect(JSON.stringify(last.view.spec)).not.toContain("Produto antigo");
}, 30_000);

test.each(["private", "home"])(
  "a %s board's script is private even for another administrator",
  async (kind) => {
    const s = await widgetWith("rank", { home: kind === "home" });
    await s.promoted();
    const admin = await addMember(f.db, f.org.id, "admin", "Ivo");
    await expect(getWidget(s.deps, admin.id, f.org.id, s.w.id)).rejects.toMatchObject({ code: "widget.not_found" });
    expect((await listRoutines(f.db, admin.id, f.org.id)).some((r) => r.id === s.routineId)).toBe(false);
    expect((await getRoutineScript(f.db, f.owner.id, f.org.id, s.routineId))?.code).toBe(SCRIPT);
    await expect(getRoutineScript(f.db, admin.id, f.org.id, s.routineId)).rejects.toMatchObject({
      code: "widget.not_found",
    });
    await expect(getRoutineView(f.db, admin.id, f.org.id, s.routineId)).rejects.toMatchObject({
      code: "widget.not_found",
    });
    await expect(listRoutineRuns(f.db, admin.id, f.org.id, s.routineId)).rejects.toMatchObject({
      code: "widget.not_found",
    });
  },
  30_000,
);

test("a draft widget's routine stays with its creator even when the board is shared", async () => {
  const s = await widgetWith();
  const admin = await addMember(f.db, f.org.id, "admin", "Ivo");
  await shareDashboard(s.deps, f.owner.id, f.org.id, s.w.dashboardId, {
    audience: "workspace",
    roleIds: [],
    editPolicy: "viewers",
  });
  await f.db.update(schema.dashboardWidgets).set({ draft: true }).where(eq(schema.dashboardWidgets.id, s.w.id));
  expect((await listRoutines(f.db, admin.id, f.org.id)).some((r) => r.id === s.routineId)).toBe(false);
  await expect(getRoutineView(f.db, admin.id, f.org.id, s.routineId)).rejects.toMatchObject({
    code: "widget.not_found",
  });
  await expect(updateRoutine(s.deps, admin.id, f.org.id, s.routineId, { scriptsAllowed: false })).rejects.toMatchObject(
    {
      code: "widget.not_found",
    },
  );
  expect((await getRoutineView(f.db, f.owner.id, f.org.id, s.routineId)).id).toBe(s.routineId);
  expect((await routineRow(f, s.routineId)).scriptsAllowed).toBe(true);
}, 30_000);

test("a private board's script cannot be retired by another administrator", async () => {
  const s = await widgetWith();
  await s.promoted();
  const admin = await addMember(f.db, f.org.id, "admin", "Ivo");
  await expect(getWidget(s.deps, admin.id, f.org.id, s.w.id)).rejects.toMatchObject({ code: "widget.not_found" });
  await expect(undoRoutineScript(s.deps, admin.id, f.org.id, s.routineId)).rejects.toMatchObject({
    code: "widget.not_found",
  });
  expect((await s.script())?.status).toBe("active");
}, 30_000);

test("another administrator cannot enable scripts on a private board", async () => {
  const s = await widgetWith("rank", { allowed: false });
  const admin = await addMember(f.db, f.org.id, "admin", "Ivo");
  await expect(getWidget(s.deps, admin.id, f.org.id, s.w.id)).rejects.toMatchObject({ code: "widget.not_found" });
  await expect(updateRoutine(s.deps, admin.id, f.org.id, s.routineId, { scriptsAllowed: true })).rejects.toMatchObject({
    code: "widget.not_found",
  });
  expect((await routineRow(f, s.routineId)).scriptsAllowed).toBe(false);
}, 30_000);

test("pausing, running or taking over a widget routine cannot bypass a private board", async () => {
  const s = await widgetWith();
  const admin = await addMember(f.db, f.org.id, "admin", "Ivo");
  const hidden = { code: "widget.not_found" };
  await expect(setRoutineActive(s.deps, admin.id, f.org.id, s.routineId, false)).rejects.toMatchObject(hidden);
  await expect(runRoutineNow(s.deps, admin.id, f.org.id, s.routineId)).rejects.toMatchObject(hidden);
  await expect(takeOverRoutine(s.deps, admin.id, f.org.id, s.routineId)).rejects.toMatchObject(hidden);
  expect(await routineRow(f, s.routineId)).toMatchObject({ active: true, createdByUserId: f.owner.id });
  expect(await listRoutineRuns(f.db, f.owner.id, f.org.id, s.routineId)).toHaveLength(0);
});

test("a widget's script follows changes to its board's audience and edit policy", async () => {
  const s = await widgetWith();
  await s.promoted();
  const admin = await addMember(f.db, f.org.id, "admin", "Ivo");
  const member = await addMember(f.db, f.org.id, "member", "Lia");
  const share = (audience: "workspace" | "private", editPolicy: "owner" | "viewers") =>
    shareDashboard(s.deps, f.owner.id, f.org.id, s.w.dashboardId, { audience, roleIds: [], editPolicy });
  await share("workspace", "owner");
  // The agent's editor may see its work, but the board still controls changes to its widget.
  await f.db
    .update(schema.agents)
    .set({ editorUserIds: [member.id] })
    .where(eq(schema.agents.id, f.agent.id));
  const view = () => getRoutineView(f.db, member.id, f.org.id, s.routineId);
  const listed = async () => (await listRoutines(f.db, member.id, f.org.id)).find((r) => r.id === s.routineId);
  expect((await getRoutineScript(f.db, admin.id, f.org.id, s.routineId))?.code).toBe(SCRIPT);
  expect(await view()).toMatchObject({ canManage: false });
  expect(await listed()).toMatchObject({ canManage: false });
  await expect(undoRoutineScript(s.deps, member.id, f.org.id, s.routineId)).rejects.toMatchObject({
    code: "dashboard.forbidden",
  });
  await share("workspace", "viewers");
  expect((await view()).canManage).toBe(true);
  expect((await listed())?.canManage).toBe(true);
  await share("private", "owner");
  await expect(getRoutineScript(f.db, admin.id, f.org.id, s.routineId)).rejects.toMatchObject({
    code: "widget.not_found",
  });
  expect(await listed()).toBeUndefined();
  expect((await s.script())?.status).toBe("active");
}, 30_000);

test("bulk reassignment retires a widget habit and lets the new agent propose its own", async () => {
  const s = await widgetWith();
  await s.promoted();
  const other = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops", role: "Operations", instructions: "", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  expect(await handRoutinesTo(s.deps, f.owner.id, f.org.id, f.agent.id, other.id)).toBe(1);
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "agent_changed" });
  expect(await routineRow(f, s.routineId)).toMatchObject({ agentId: other.id, scriptAskedAt: null });
  expect((await s.fire()).run.script).toBeNull();
  expect(lastRead()).toContain(ASKED);
}, 30_000);

test("a note that says the same in other words agrees, in the trial and beside the agent; one that doesn't, no", async () => {
  const s = await widgetWith();
  const noted = SCRIPT.replace('unit: "vendas"', 'unit: "vendas", note: "Max vende mais"');
  judged = 0.9;
  plan = { note: "O Max lidera as vendas", answer: [noted] };
  await s.fire();
  expect(await s.script()).toMatchObject({ status: "shadow" });
  plan = { note: "O Max está na frente" };
  expect((await s.fire()).run.script).toMatchObject({ mode: "shadow", verdict: "agreed" });
  expect(await s.script()).toMatchObject({ agreements: 1 });
  judged = 0.1;
  plan = { note: "O Mini parou de vender" };
  expect((await s.fire()).run.script).toMatchObject({ verdict: "disagreed", mismatch: "widget_note" });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "disagreed" });
}, 30_000);

test("a number that moved between the two reads starts the proof over; one that differs three times ends it", async () => {
  const s = await widgetWith();
  await s.write();
  await s.fire();
  expect(await s.script()).toMatchObject({ status: "shadow", agreements: 1 });
  /** A sale comes in between the script's read and its agent's. */
  const selling = () => {
    let reads = 0;
    s.shop.during = async () => {
      if (++reads === 2) s.shop.sales = s.shop.sales.map((v) => ({ ...v, total: v.total + 1 }));
    };
  };
  selling();
  const moved = await s.fire();
  expect(moved.run.script).toMatchObject({ mode: "shadow", verdict: "disagreed", mismatch: "widget_number" });
  expect(moved.updates).toHaveLength(1);
  expect(await s.script()).toMatchObject({ status: "shadow", agreements: 0, failuresInRow: 1 });
  s.shop.during = undefined;
  await s.fire();
  expect(await s.script()).toMatchObject({ status: "shadow", agreements: 1, failuresInRow: 0 });
  for (let i = 1; i <= RETIRE_AFTER_FAILURES; i++) {
    selling();
    await s.fire();
  }
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "disagreed" });
}, 60_000);

test("a script the older rule retired without comparing it is asked for again, a replacement or not", async () => {
  const s = await widgetWith();
  await s.write();
  // As production left it: retired for a command of its agent's computer, a version before it retired days ago too.
  const { run } = await s.fire();
  const script = await s.script();
  if (!run.script || !script) throw new Error("no proof");
  await f.db.insert(routineScripts).values({
    ...script,
    id: crypto.randomUUID(),
    status: "retired",
    retiredReason: "failing",
    retiredAt: new Date(script.createdAt.getTime() - DAY),
    createdAt: new Date(script.createdAt.getTime() - 2 * DAY),
  });
  await f.db
    .update(routineScripts)
    .set({ status: "retired", retiredReason: "disagreed", retiredAt: new Date(), agreements: 0 })
    .where(eq(routineScripts.id, script.id));
  await f.db
    .update(schema.routineRuns)
    .set({ script: { ...run.script, verdict: "disagreed", mismatch: "agent_action" } })
    .where(eq(schema.routineRuns.id, run.id));
  await addRunStep(f.db, { orgId: f.org.id, id: run.agentRunId ?? "" }, "context", {
    cliTool: { name: "Bash", verb: "run" },
  });
  await aDayLater();
  plan = { answer: [SCRIPT] };
  await s.fire();
  expect(lastRead()).toContain(ASKED);
  expect(lastRead()).toContain("its result was never compared with yours");
  expect(await s.script()).toMatchObject({ status: "shadow", agreements: 0 });
}, 30_000);
