import { afterEach, expect, test } from "bun:test";
import type { PlanUsage } from "@agenteschat/adapters";
import { and, eq, inArray, schema } from "@agenteschat/db";
import { customModelId } from "@agenteschat/providers";
import {
  agentPlanUsage,
  budgetPeriodOf,
  createAgent,
  forecastOf,
  orgPlanUsage,
  orgUsageOverview,
  overviewSpan,
  RIGHT_HAND,
  recordPlanUsage,
  setAgentAudience,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * Configurações › IA e uso › Uso (ADR 0296): whether the agents' AI lasts until it renews (the plan window, or the
 * API's month against the budgets, at its pace so far), and how much was used in a period by day, model, agent and
 * kind. Tokens and percentages for everyone; money only with `view_usage`.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const PESSOAL = "0193eeee-0000-4000-8000-000000000002";
const HOUR = 3_600_000;
const hours = (n: number) => new Date(Date.now() + n * HOUR).toISOString();
const usage = (windows: PlanUsage["windows"]): PlanUsage => ({ windows, source: "turn", at: new Date().toISOString() });

/** A MacBook with a "Pessoal" Claude account Dev thinks with; Atlas thinks with the computer's own sign-in. */
async function scene(week = 30, options: Parameters<typeof setup>[0] = {}) {
  f = await setup(options);
  const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "MacBook",
    exec: true,
  });
  await f.db.insert(schema.machineAccounts).values({
    id: PESSOAL,
    orgId: f.org.id,
    machineId,
    kind: "claude_code",
    label: "Pessoal",
    email: "ana@example.com",
    plan: "max",
    status: "active",
    createdBy: f.owner.id,
    // The week started 4 days ago and renews in 3.
    usage: usage([
      { kind: "five_hour", usedPercent: 60, resetsAt: hours(2) },
      { kind: "seven_day", usedPercent: week, resetsAt: hours(72) },
    ]),
  });
  const atlas = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Atlas", handle: "atlas", role: "Ops", instructions: "Run ops.", credentialId: f.agent.credentialId },
    { model: "claude-sonnet-5-5" },
  );
  const think = (agentId: string, accountId: string | null) =>
    f.db
      .update(schema.agents)
      .set({ brain: "claude_code", machineId, brainAccountId: accountId })
      .where(eq(schema.agents.id, agentId));
  await think(f.agent.id, PESSOAL);
  await think(atlas.id, null);
  const run = async (agentId: string) => {
    const [row] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId,
        channelId: f.general.id,
        threadRootId: crypto.randomUUID(),
        triggerMessageId: crypto.randomUUID(),
        trigger: "mention",
        hop: 1,
      })
      .returning({ id: schema.agentRuns.id });
    return row?.id ?? "";
  };
  const spend = async (agentId: string, accountId: string | null, model: string, input: number, output = 0) =>
    recordPlanUsage(f.db, {
      orgId: f.org.id,
      agentId,
      runId: await run(agentId),
      provider: "claude_code",
      machineId,
      accountId,
      model,
      inputTokens: input,
      outputTokens: output,
    });
  return { machineId, atlas, spend };
}

/** A call through the API key: `usd` charged, at `at` (default now). */
const apiCall = (agentId: string, input: number, usd: number, at?: Date, model = "claude-sonnet-5-5") =>
  f.db.insert(schema.usageRecords).values({
    orgId: f.org.id,
    agentId,
    kind: "agent",
    provider: "anthropic",
    model,
    requestedModel: model,
    inputTokens: input,
    outputTokens: 0,
    costNanoUsd: Math.round(usd * 1e9),
    ...(at ? { createdAt: at } : {}),
  });

/**
 * Every use recorded so far moved to `at`, the instant the overview is then read at: rows stamped by the database's
 * clock and a "now" read apart from them can fall on two sides of midnight (or of an hour, or a month).
 */
const pinUsage = (at: Date) =>
  f.db.update(schema.usageRecords).set({ createdAt: at }).where(eq(schema.usageRecords.orgId, f.org.id));

test("a period's span, its chart's last day, and the span before it to compare with", () => {
  const now = new Date("2026-12-11T15:00:00Z");
  const iso = (s: { from: number; until: number }) => [new Date(s.from).toISOString(), new Date(s.until).toISOString()];
  const month = overviewSpan("month", now);
  // To now, its own millisecond in: a row recorded in it carries now itself.
  expect(iso(month.span)).toEqual(["2026-12-01T00:00:00.000Z", "2026-12-11T15:00:00.001Z"]);
  expect(month.last).toBe("2026-12-31");
  // The same days of the month before, to the same hour.
  expect(iso(month.before)).toEqual(["2026-11-01T00:00:00.000Z", "2026-11-11T15:00:00.001Z"]);
  const week = overviewSpan("last7", now);
  expect(iso(week.span)).toEqual(["2026-12-05T00:00:00.000Z", "2026-12-11T15:00:00.001Z"]);
  expect(week.last).toBe("2026-12-11");
  expect(iso(week.before)).toEqual(["2026-11-28T00:00:00.000Z", "2026-12-05T00:00:00.000Z"]);
  const last = overviewSpan("lastMonth", now);
  expect(iso(last.span)).toEqual(["2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"]);
  expect(last.last).toBe("2026-11-30");
  expect(iso(last.before)).toEqual(["2026-10-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"]);
});

test("a window goes on at the pace it had since it started: when it reaches its limit, else where it ends", () => {
  const start = 0;
  const end = 168 * HOUR;
  // 30% in 96 hours, 72 to go: about 52.5% when it renews.
  const ok = forecastOf(30, start, end, 96 * HOUR);
  expect(ok.full).toBeNull();
  expect(ok.ends).toBeCloseTo(52.5, 5);
  // 80% in 96 hours: the last 20% in 24 more.
  const short = forecastOf(80, start, end, 96 * HOUR);
  expect(short.full).toBe(120 * HOUR);
  // At the limit already: full now.
  expect(forecastOf(100, start, end, 96 * HOUR).full).toBe(96 * HOUR);
  // Under an hour in, a pace says nothing yet.
  expect(forecastOf(5, start, end, 30 * 60_000)).toMatchObject({ full: null, ends: 5 });
});

test("the month by model, agent, day and kind; what the API keys charged for who sees money, never a price for the plans' use", async () => {
  const { atlas, spend } = await scene();
  await spend(f.agent.id, PESSOAL, "claude-opus-5-5", 20_000, 2_000);
  await spend(atlas.id, null, "claude-sonnet-5-5", 10_000);
  await apiCall(f.agent.id, 1_000, 2);
  const now = new Date();
  await pinUsage(now);

  const view = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now);
  const today = now.toISOString().slice(0, 10);
  expect(view).toMatchObject({ period: "month", money: true, tokens: 33_000, today, responses: 2, billedUsd: 2 });
  expect(view.kinds).toEqual({ input: 31_000, output: 2_000, cacheRead: 0, cacheWrite: 0 });
  expect(view.from.endsWith("-01")).toBe(true);
  expect(view.days.at(-1)?.date).toBe(today);
  expect(view.days.at(-1)?.tokens).toEqual({ "claude-opus-5-5": 22_000, "claude-sonnet-5-5": 11_000 });
  expect(view.models.map((m) => [m.key, m.label, m.provider, m.tokens])).toEqual([
    ["claude-opus-5-5", "Claude Opus 5.5", "anthropic", 22_000],
    ["claude-sonnet-5-5", "Claude Sonnet 5.5", "anthropic", 11_000],
  ]);
  // Opus ran on a plan alone, so it has no amount. Sonnet ran on both, and has the $2 the key was charged.
  expect(view.models.map((m) => [m.usd, m.estimate])).toEqual([
    [null, false],
    [2, false],
  ]);
  expect(view.agents.map((a) => a.usd)).toEqual([2, null]);
  expect([view.usd, view.savedUsd]).toEqual([2, 0]);
  expect(view.agents.map((a) => [a.name, a.tokens])).toEqual([
    ["Dev", 23_000],
    ["Atlas", 10_000],
  ]);

  // A member: the same tokens, no money anywhere.
  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  const seen = await orgUsageOverview(f.db, bia.id, f.org.id, "month", now);
  expect(seen).toMatchObject({ money: false, tokens: 33_000 });
  expect(JSON.stringify(seen)).not.toMatch(/usd|cost|ana@example/i);
});

test("a model only a plan lists has that plan's name and maker; one a brain didn't name keeps its brain's", async () => {
  const { spend } = await scene();
  // MiniMax M3 on a plan through Claude Code: the row's provider is the account's kind, never the maker.
  await spend(f.agent.id, PESSOAL, "minimax-m3", 3_000);
  await spend(f.agent.id, PESSOAL, "opencode", 1_000);
  const now = new Date();
  await pinUsage(now);

  const view = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now);
  expect(view.models.map((m) => [m.key, m.label, m.provider])).toEqual([
    ["minimax-m3", "MiniMax M3", "minimax"],
    ["opencode", null, "claude_code"],
  ]);
});

test("known custom deployments share the CLI and API model bucket while unknowns keep their own connection", async () => {
  const { atlas, spend } = await scene();
  const model = "claude-sonnet-5-5";
  await spend(atlas.id, null, `${model}[1m]`, 4_000);
  const [firstCall] = await f.db
    .select({ runId: schema.usageRecords.runId })
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.agentId, atlas.id));
  await spend(atlas.id, null, "claude-sonnet-5", 1_500);
  await apiCall(atlas.id, 2_000, 0.01);
  const keys = [crypto.randomUUID(), crypto.randomUUID()];
  const unknowns = keys.map((id) => customModelId(id, "claude-sonnet-999"));
  await f.db.insert(schema.usageRecords).values(
    [...keys.map((id) => customModelId(id, model)), ...unknowns].map((id) => ({
      orgId: f.org.id,
      agentId: atlas.id,
      runId: firstCall?.runId,
      kind: "agent" as const,
      provider: "custom",
      model: id,
      requestedModel: id,
      inputTokens: 1_000,
      outputTokens: 0,
      costNanoUsd: 0,
    })),
  );
  const view = await orgUsageOverview(f.db, f.owner.id, f.org.id);
  expect(view.models).toHaveLength(4);
  expect(view.models[0]).toMatchObject({
    key: model,
    label: "Claude Sonnet 5.5",
    provider: "anthropic",
    tokens: 8_000,
    responses: 1,
  });
  expect(view.models[0]?.usd).toBe(0.01);
  expect(view.models.find((m) => m.key === "claude-sonnet-5")?.tokens).toBe(1_500);
  expect(view.models.filter((m) => unknowns.includes(m.key))).toMatchObject([
    { tokens: 1_000, responses: 1 },
    { tokens: 1_000, responses: 1 },
  ]);
  expect(view.days.at(-1)?.tokens[model]).toBe(8_000);
  expect(view.models.reduce((sum, m) => sum + m.tokens, 0)).toBe(view.tokens);
  expect(view.billedUsd).toBe(0.01);
});

test("the answer: the plan the agents think with, lasting until it renews or not, and the other accounts in use", async () => {
  const { spend } = await scene(30);
  await spend(f.agent.id, PESSOAL, "claude-opus-5-5", 20_000);

  const lasts = await orgUsageOverview(f.db, f.owner.id, f.org.id);
  expect(lasts.outlook).toMatchObject({
    kind: "plan",
    window: "seven_day",
    short: false,
    full: null,
    used: 30,
    agents: [{ agentId: f.agent.id, name: "Dev" }],
  });
  expect(lasts.outlook?.account).toMatchObject({ label: "Pessoal" });
  expect(lasts.outlook?.ends).toBeCloseTo(52.5, 0);
  // Who used the week so far: Dev alone, all of its 30%.
  expect(lasts.outlook?.parts).toEqual([{ agentId: f.agent.id, name: "Dev", percent: 30 }]);
  // From the window's start at 0 to now at its percent.
  expect(lasts.outlook?.points[0]?.percent).toBe(0);
  expect(lasts.outlook?.points.at(-1)?.percent).toBe(30);
  // Atlas's computer sign-in, no window known: another account in use.
  expect(lasts.accounts.map((a) => [a.account.label, a.usage, a.agents.map((x) => x.name)])).toEqual([
    [null, null, ["Atlas"]],
  ]);
  expect(lasts.api).toBeNull();

  await f.close();
  const { spend: again } = await scene(80);
  await again(f.agent.id, PESSOAL, "claude-opus-5-5", 20_000);
  const short = await orgUsageOverview(f.db, f.owner.id, f.org.id);
  expect(short.outlook).toMatchObject({ kind: "plan", short: true, used: 80 });
  // 80% in 96 hours: full a day from now, two before it renews.
  const full = Date.parse(short.outlook?.full ?? "");
  expect(Math.abs(full - (Date.now() + 24 * HOUR))).toBeLessThan(HOUR);
});

test("on the API alone the answer is the month's spend against the agents' budgets; dollars only for who sees money", async () => {
  f = await setup();
  await f.db
    .update(schema.agents)
    .set({ brain: "model", monthlyBudgetNanoUsd: 10_000_000_000 })
    .where(eq(schema.agents.id, f.agent.id));
  const now = new Date();
  await apiCall(f.agent.id, 5_000, 4, now);
  // What the gateway counts against the budget as it records the call.
  await f.db
    .insert(schema.agentBudgetPeriods)
    .values({ orgId: f.org.id, agentId: f.agent.id, periodStart: budgetPeriodOf(now), spentNanoUsd: 4e9 })
    .onConflictDoUpdate({
      target: [schema.agentBudgetPeriods.agentId, schema.agentBudgetPeriods.periodStart],
      set: { spentNanoUsd: 4e9 },
    });

  const view = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now);
  expect(view.outlook).toMatchObject({ kind: "api", account: null, window: null, spentUsd: 4 });
  const budget = view.outlook?.budgetUsd ?? 0;
  expect(budget).toBeGreaterThanOrEqual(10);
  expect(view.outlook?.used).toBeCloseTo((4 / budget) * 100, 0);
  expect(view.outlook?.agents.map((a) => a.agentId)).toContain(f.agent.id);
  // Its spend is the whole of what was used.
  expect(view.outlook?.parts.map((p) => [p.agentId, p.percent])).toEqual([[f.agent.id, view.outlook?.used ?? -1]]);
  expect(view.accounts).toEqual([]);
  expect(view.api).toBeNull();

  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  const seen = await orgUsageOverview(f.db, bia.id, f.org.id, "month", now);
  expect(seen.outlook).toMatchObject({ kind: "api" });
  expect(seen.outlook?.spentUsd).toBeUndefined();
  expect(seen.outlook?.budgetUsd).toBeUndefined();
});

test("with a plan as the answer, the API's line says where its month ends at this pace", async () => {
  const { atlas, spend } = await scene(30);
  await spend(f.agent.id, PESSOAL, "claude-opus-5-5", 20_000);
  await f.db
    .update(schema.agents)
    .set({ brain: "model", machineId: null, brainAccountId: null, monthlyBudgetNanoUsd: 10_000_000_000 })
    .where(eq(schema.agents.id, atlas.id));
  const now = new Date();
  await f.db
    .insert(schema.agentBudgetPeriods)
    .values({ orgId: f.org.id, agentId: atlas.id, periodStart: budgetPeriodOf(now), spentNanoUsd: 1e9 })
    .onConflictDoUpdate({
      target: [schema.agentBudgetPeriods.agentId, schema.agentBudgetPeriods.periodStart],
      set: { spentNanoUsd: 1e9 },
    });

  const view = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now);
  expect(view.outlook).toMatchObject({ kind: "plan" });
  const api = view.api;
  expect(api?.agents.map((a) => a.name)).toEqual(["Atlas"]);
  expect(api?.percent).toBeCloseTo(10, 0);
  // What was spent only grows by the month's end, and a pace that ends under the budget never reaches it.
  expect(api?.ends).toBeGreaterThanOrEqual(api?.percent ?? 0);
  if ((api?.ends ?? 0) < 100) expect(api?.full).toBeNull();
  else expect(Date.parse(api?.full ?? "")).toBeGreaterThan(Date.now() - HOUR);
});

test("an account no agent thinks with now still shows its limits under the other accounts", async () => {
  const { atlas, spend } = await scene(30);
  await spend(f.agent.id, PESSOAL, "claude-opus-5-5", 20_000);
  // Both agents moved to the API key: the answer is its month, the Pessoal account one of the others, idle.
  await f.db
    .update(schema.agents)
    .set({ brain: "model", machineId: null, brainAccountId: null, monthlyBudgetNanoUsd: 10_000_000_000 })
    .where(inArray(schema.agents.id, [f.agent.id, atlas.id]));
  await apiCall(f.agent.id, 5_000, 1);

  const view = await orgUsageOverview(f.db, f.owner.id, f.org.id);
  expect(view.outlook).toMatchObject({ kind: "api" });
  expect(
    view.accounts.map((a) => [a.account.label, a.usage?.windows.map((w) => w.usedPercent), a.agents.length]),
  ).toEqual([["Pessoal", [60, 30], 0]]);
  // Who used each window so far: Dev, before it moved to the API.
  expect(view.accounts[0]?.usage?.windows.map((w) => w.agents)).toEqual([
    [{ agentId: f.agent.id, name: "Dev", percent: 60 }],
    [{ agentId: f.agent.id, name: "Dev", percent: 30 }],
  ]);
});

test("the right hand on a person's own AI is among who uses their account, and never makes it the answer", async () => {
  const { machineId, atlas } = await scene(30, { rightHand: true });
  const [hand] = await f.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!hand) throw new Error("no right hand");
  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  const BIAS = "0193eeee-0000-4000-8000-000000000004";
  await f.db.insert(schema.machineAccounts).values({
    id: BIAS,
    orgId: f.org.id,
    machineId,
    kind: "claude_code",
    label: "Da Bia",
    status: "active",
    createdBy: bia.id,
    // Fuller than Pessoal: it would be the answer if an agent thought with it.
    usage: usage([{ kind: "seven_day", usedPercent: 90, resetsAt: hours(72) }]),
  });
  // Ana's right hand thinks with the account Dev is on, Bia's with an account no agent uses, Caio's with the
  // computer's own sign-in, where Atlas is.
  const caio = await addMember(f.db, f.org.id, "member", "Caio");
  const own = { orgId: f.org.id, brain: "claude_code" };
  await f.db.insert(schema.rightHandBrains).values([
    { ...own, userId: f.owner.id, brainAccountId: PESSOAL },
    { ...own, userId: bia.id, brainAccountId: BIAS },
    { ...own, userId: caio.id, machineId },
  ]);

  const view = await orgUsageOverview(f.db, f.owner.id, f.org.id);
  const who = new Map(view.sources.map((s) => [s.key, s.agents.map((a) => a.agentId)]));
  expect(who.get(`${machineId}:claude_code:${PESSOAL}`)).toEqual([f.agent.id, hand.id]);
  expect(who.get(`${machineId}:claude_code:${BIAS}`)).toEqual([hand.id]);
  expect(who.get(`${machineId}:claude_code:computer`)).toEqual([atlas.id, hand.id]);
  // The answer stays the team's: the account its agents think with, not one person's own.
  expect(view.outlook?.account).toMatchObject({ label: "Pessoal" });
  expect(view.outlook?.agents.map((a) => a.agentId)).toEqual([f.agent.id, hand.id]);
  // An older app's list says the same.
  expect(view.accounts.find((a) => a.account.label === "Da Bia")?.agents.map((a) => a.agentId)).toEqual([hand.id]);
});

test("with no key to call it, the API isn't among the places the tokens go, nor the answer", async () => {
  const { atlas } = await scene(30);
  await f.db
    .update(schema.agents)
    .set({ brain: "model", machineId: null, brainAccountId: null })
    .where(eq(schema.agents.orgId, f.org.id));
  const read = (keyed: boolean) =>
    orgUsageOverview(f.db, f.owner.id, f.org.id, "month", new Date(), null, { hasModelCredential: async () => keyed });
  const waiting = await read(false);
  expect(waiting.sources.map((s) => s.type)).toEqual(["plan"]);
  expect(waiting).toMatchObject({ outlook: null, api: null });

  const ready = await read(true);
  const onApi = ready.sources.find((s) => s.type === "api")?.agents.map((a) => a.agentId) ?? [];
  expect(onApi.sort()).toEqual([f.agent.id, atlas.id].sort());
  expect(ready.outlook).toMatchObject({ kind: "api" });

  // What was spent on it this month still counts, whoever paid for it.
  await apiCall(f.agent.id, 5_000, 1);
  expect((await read(false)).sources.find((s) => s.type === "api")).toMatchObject({ tokens: 5_000, agents: [] });
});

test("another period: its own days and the span before it; nothing used reads as no comparison", async () => {
  f = await setup();
  const now = new Date("2026-12-11T15:00:00Z");
  await apiCall(f.agent.id, 1_000, 0.5, new Date("2026-12-03T10:00:00Z"), "claude-opus-5-5");
  // In now's own millisecond: counted, as everything up to now.
  await apiCall(f.agent.id, 100, 0.1, now, "claude-opus-5-5");
  await apiCall(f.agent.id, 500, 0.25, new Date("2026-11-03T10:00:00Z"));
  // Past the same days of November: in last month, not in what this month compares with.
  await apiCall(f.agent.id, 700, 0.25, new Date("2026-11-20T10:00:00Z"));

  const month = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now);
  expect(month).toMatchObject({
    from: "2026-12-01",
    to: "2026-12-31",
    today: "2026-12-11",
    tokens: 1_100,
    before: 500,
  });
  expect(month.days).toHaveLength(11);
  expect(month.days[2]).toEqual({
    date: "2026-12-03",
    tokens: { "claude-opus-5-5": 1_000 },
    sources: { api: 1_000 },
    agents: { [f.agent.id]: 1_000 },
  });

  const last = await orgUsageOverview(f.db, f.owner.id, f.org.id, "lastMonth", now);
  expect(last).toMatchObject({
    from: "2026-11-01",
    to: "2026-11-30",
    today: "2026-11-30",
    tokens: 1_200,
    before: null,
  });
  expect(last.days).toHaveLength(30);
});

test("who used the window when: each agent's steps add up to its part, by hour over a week", async () => {
  const { atlas, spend } = await scene(30);
  await spend(f.agent.id, PESSOAL, "claude-opus-5-5", 30_000);
  await spend(atlas.id, PESSOAL, "claude-opus-5-5", 10_000);
  const now = new Date();
  await pinUsage(now);

  const outlook = (await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now)).outlook;
  expect(outlook?.parts.map((p) => [p.name, p.percent])).toEqual([
    ["Dev", 22.5],
    ["Atlas", 7.5],
  ]);
  // Both this hour: one step, from the hour's start, all of it named.
  expect(outlook?.steps).toHaveLength(1);
  const [step] = outlook?.steps ?? [];
  expect(Date.parse(step?.at ?? "") % HOUR).toBe(0);
  expect(step?.agents).toEqual({ [f.agent.id]: 22.5, [atlas.id]: 7.5 });
  expect(step?.others).toBeUndefined();
});

test("the API's month by UTC day: an agent out of the viewer's sight is only part of the others", async () => {
  f = await setup();
  const atlas = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Atlas", handle: "atlas", role: "Ops", instructions: "Run ops.", credentialId: f.agent.credentialId },
    { model: "claude-sonnet-5-5" },
  );
  await f.db
    .update(schema.agents)
    .set({ brain: "model", monthlyBudgetNanoUsd: 10_000_000_000 })
    .where(inArray(schema.agents.id, [f.agent.id, atlas.id]));
  // Atlas talks only to its owner: a member never sees what it spent.
  await f.db
    .update(schema.agents)
    .set({ ownerUserId: f.owner.id, audienceMode: "people", audienceUserIds: [f.owner.id] })
    .where(eq(schema.agents.id, atlas.id));
  const now = new Date("2026-12-11T15:00:00Z");
  const earlier = new Date("2026-12-11T10:00:00Z");
  await apiCall(f.agent.id, 5_000, 3, earlier);
  await apiCall(atlas.id, 5_000, 1, earlier);
  for (const [agentId, spent] of [
    [f.agent.id, 3e9],
    [atlas.id, 1e9],
  ] as const)
    await f.db
      .insert(schema.agentBudgetPeriods)
      .values({ orgId: f.org.id, agentId, periodStart: budgetPeriodOf(now), spentNanoUsd: spent })
      .onConflictDoUpdate({
        target: [schema.agentBudgetPeriods.agentId, schema.agentBudgetPeriods.periodStart],
        set: { spentNanoUsd: spent },
      });

  const owner = (await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now)).outlook;
  expect(owner?.kind).toBe("api");
  expect(owner?.steps).toHaveLength(1);
  expect(owner?.steps[0]?.at).toBe("2026-12-11T00:00:00.000Z");
  for (const p of owner?.parts ?? []) expect(owner?.steps[0]?.agents[p.agentId]).toBeCloseTo(p.percent, 1);

  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  const member = (await orgUsageOverview(f.db, bia.id, f.org.id, "month", now)).outlook;
  expect(member?.parts.map((p) => p.agentId)).toEqual([f.agent.id]);
  expect(Object.keys(member?.steps[0]?.agents ?? {})).toEqual([f.agent.id]);
  expect(member?.steps[0]?.others).toBeCloseTo(owner?.parts.find((p) => p.agentId === atlas.id)?.percent ?? -1, 1);
});

test("every view lists where the period's tokens went: each account and the API, its day and its answers", async () => {
  const { machineId, atlas, spend } = await scene(30);
  await spend(f.agent.id, PESSOAL, "claude-opus-5-5", 20_000, 2_000);
  await spend(atlas.id, null, "claude-sonnet-5-5", 10_000);
  await apiCall(f.agent.id, 1_000, 2);
  const now = new Date();
  await pinUsage(now);
  const pessoal = `${machineId}:claude_code:${PESSOAL}`;
  const computer = `${machineId}:claude_code:computer`;

  const view = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now);
  expect(view.account).toBeNull();
  expect(
    view.sources.map((s) => [s.key, s.type, s.account?.label ?? null, s.tokens, s.agents.map((a) => a.name)]),
  ).toEqual([
    [pessoal, "plan", "Pessoal", 22_000, ["Dev"]],
    [computer, "plan", null, 10_000, ["Atlas"]],
    ["api", "api", null, 1_000, []],
  ]);
  // A run that called a model through it, each; the API's call had none.
  expect(view.sources.map((s) => s.responses)).toEqual([1, 1, 0]);
  // Its windows, as Contas de IA has them, with who used each so far.
  expect(view.sources[0]?.usage?.windows.map((w) => w.usedPercent)).toEqual([60, 30]);
  expect(view.sources[0]).toMatchObject({ logins: 1, removed: false, kind: "claude_code", budget: null });
  // The day by source, as the chart of every account stacks it.
  expect(view.days.at(-1)?.sources).toEqual({ [pessoal]: 22_000, [computer]: 10_000, api: 1_000 });
  // What the key charged; a plan has no amount.
  expect(view.sources.map((s) => s.usd)).toEqual([null, null, 2]);

  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  const seen = await orgUsageOverview(f.db, bia.id, f.org.id, "month", now);
  expect(seen.sources.map((s) => s.tokens)).toEqual([22_000, 10_000, 1_000]);
  expect(JSON.stringify(seen.sources)).not.toMatch(/usd|ana@example/i);
});

test("one account's view: its tokens, models, agents and window, whether agents think with it now or not", async () => {
  const { machineId, atlas, spend } = await scene(30);
  await spend(f.agent.id, PESSOAL, "claude-opus-5-5", 20_000);
  await spend(atlas.id, null, "claude-sonnet-5-5", 10_000);
  await apiCall(f.agent.id, 1_000, 2);
  const now = new Date();
  await pinUsage(now);
  const pessoal = `${machineId}:claude_code:${PESSOAL}`;

  const all = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now);
  const one = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now, pessoal);
  expect(one).toMatchObject({ account: pessoal, tokens: 20_000, responses: 1, billedUsd: 0, accounts: [], api: null });
  expect(one.models.map((m) => m.key)).toEqual(["claude-opus-5-5"]);
  expect(one.agents.map((a) => a.name)).toEqual(["Dev"]);
  expect(one.days.at(-1)?.tokens).toEqual({ "claude-opus-5-5": 20_000 });
  expect(one.outlook).toMatchObject({ kind: "plan", window: "seven_day", used: 30 });
  expect(one.outlook?.account?.key).toBe(pessoal);
  // The list stays whole: it is what the view is picked from. Only when the others' runs started isn't said.
  const listed = (sources: typeof all.sources) => sources.map(({ hours: _, ...s }) => s);
  expect(listed(one.sources)).toEqual(listed(all.sources));

  // The API's own: what the key charged.
  const api = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now, "api");
  expect(api).toMatchObject({ account: "api", tokens: 1_000, billedUsd: 2, responses: 0 });
  expect(api.agents.map((a) => a.name)).toEqual(["Dev"]);

  // No agent on Pessoal now: its window is still its view's answer, with nobody thinking with it.
  await f.db
    .update(schema.agents)
    .set({ brain: "model", machineId: null, brainAccountId: null })
    .where(eq(schema.agents.id, f.agent.id));
  const idle = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now, pessoal);
  expect(idle.outlook).toMatchObject({ kind: "plan", used: 30, agents: [] });
  expect(idle.sources.find((s) => s.key === pessoal)?.agents).toEqual([]);
  expect(idle.sources.find((s) => s.key === "api")?.agents.map((a) => a.name)).toEqual(["Dev"]);

  // An account that isn't there: nothing to show, the list to go back to.
  const gone = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now, `${machineId}:codex:computer`);
  expect(gone).toMatchObject({ tokens: 0, responses: 0, before: null, outlook: null, models: [], agents: [] });
  expect(gone.sources.length).toBeGreaterThan(0);
});

test("one seat's logins are one source and one view: both logins' use, its newest reading", async () => {
  const { machineId, atlas, spend } = await scene(30);
  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  const SECOND = "0193eeee-0000-4000-8000-000000000003";
  // Bia signed the same seat in on the MacBook, read later than Ana's: its week is the seat's.
  await f.db.insert(schema.machineAccounts).values({
    id: SECOND,
    orgId: f.org.id,
    machineId,
    kind: "claude_code",
    label: "Pessoal",
    email: "ANA@example.com",
    plan: "max",
    status: "active",
    createdBy: bia.id,
    usage: {
      ...usage([{ kind: "seven_day", usedPercent: 40, resetsAt: hours(72) }]),
      at: new Date(Date.now() + 1_000).toISOString(),
    },
  });
  await f.db.update(schema.agents).set({ brainAccountId: SECOND }).where(eq(schema.agents.id, atlas.id));
  await spend(f.agent.id, PESSOAL, "claude-opus-5-5", 30_000);
  await spend(atlas.id, SECOND, "claude-opus-5-5", 10_000);
  const now = new Date();
  await pinUsage(now);
  const first = `${machineId}:claude_code:${PESSOAL}`;
  const second = `${machineId}:claude_code:${SECOND}`;

  const all = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now);
  const seats = all.sources.filter((s) => s.type === "plan");
  expect(seats.map((s) => [s.key, s.logins, s.tokens, s.agents.map((a) => a.name)])).toEqual([
    [first, 2, 40_000, ["Dev", "Atlas"]],
  ]);
  expect(seats[0]?.usage?.windows.map((w) => w.usedPercent)).toEqual([40]);
  expect(all.days.at(-1)?.sources).toEqual({ [first]: 40_000 });

  // Either login narrows to the seat.
  const one = await orgUsageOverview(f.db, f.owner.id, f.org.id, "month", now, second);
  expect(one).toMatchObject({ account: first, tokens: 40_000, responses: 2 });
  expect(one.outlook).toMatchObject({ kind: "plan", used: 40 });
  expect(one.outlook?.parts.map((p) => [p.name, p.percent])).toEqual([
    ["Dev", 30],
    ["Atlas", 10],
  ]);
});

test("each part alone: its days, its runs by the hour they started on the reader's clock, its kinds of token", async () => {
  const { atlas, spend } = await scene();
  const at = async (iso: string, work: () => Promise<unknown>) => {
    const before = new Set(
      (await f.db.select({ id: schema.usageRecords.id }).from(schema.usageRecords)).map((r) => r.id),
    );
    await work();
    const made = (await f.db.select({ id: schema.usageRecords.id }).from(schema.usageRecords)).filter(
      (r) => !before.has(r.id),
    );
    await f.db
      .update(schema.usageRecords)
      .set({ createdAt: new Date(iso) })
      .where(
        inArray(
          schema.usageRecords.id,
          made.map((r) => r.id),
        ),
      );
  };
  // Tuesday 8 Dec: 01:30 in UTC is still Monday, 22:30, in São Paulo.
  await at("2026-12-08T01:30:00Z", () => spend(f.agent.id, PESSOAL, "claude-opus-5-5", 20_000, 2_000));
  await at("2026-12-08T18:10:00Z", () => spend(f.agent.id, PESSOAL, "claude-opus-5-5", 5_000));
  await at("2026-12-09T18:50:00Z", () => spend(atlas.id, null, "claude-sonnet-5-5", 10_000));
  // One run that goes on for hours counts once, when it started; its second call is another model's.
  const [run] = await f.db
    .select({ id: schema.usageRecords.runId })
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.agentId, atlas.id));
  await f.db.insert(schema.usageRecords).values({
    orgId: f.org.id,
    agentId: atlas.id,
    runId: run?.id,
    kind: "agent",
    provider: "anthropic",
    model: "claude-opus-5-5",
    requestedModel: "claude-opus-5-5",
    inputTokens: 0,
    cacheReadTokens: 4_000,
    outputTokens: 0,
    costNanoUsd: 1,
    createdAt: new Date("2026-12-09T21:00:00Z"),
  });
  const now = new Date("2026-12-10T12:00:00Z");
  const read = (userId: string, zone?: string, account: string | null = null) =>
    orgUsageOverview(f.db, userId, f.org.id, "month", now, account, undefined, zone);
  /** The hours with runs, as "weekday:hour" → how many. */
  const busy = (hours: number[]) =>
    Object.fromEntries(hours.flatMap((n, i) => (n > 0 ? [[`${Math.floor(i / 24)}:${i % 24}`, n]] : [])));

  const view = await read(f.owner.id, "America/Sao_Paulo");
  expect(view.hours).toHaveLength(168);
  expect(busy(view.hours)).toEqual({ "1:22": 1, "2:15": 1, "3:15": 1 });
  expect(view.responses).toBe(3);
  const part = (id: string) => view.agents.find((a) => a.agentId === id);
  expect(busy(part(f.agent.id)?.hours ?? [])).toEqual({ "1:22": 1, "2:15": 1 });
  expect(part(f.agent.id)).toMatchObject({ responses: 2, kinds: { input: 25_000, output: 2_000, cacheRead: 0 } });
  expect(part(atlas.id)).toMatchObject({ responses: 1, kinds: { input: 10_000, cacheRead: 4_000 } });
  // The run that used both models counts in both, and in both places its tokens went.
  const opus = view.models.find((m) => m.key === "claude-opus-5-5");
  expect(opus).toMatchObject({ responses: 3, agents: [f.agent.id, atlas.id] });
  expect(view.sources.map((s) => [s.type, s.responses, Object.keys(busy(s.hours)).length])).toEqual([
    ["plan", 2, 2],
    ["plan", 1, 1],
    ["api", 1, 1],
  ]);
  expect(view.days[7]?.agents).toEqual({ [f.agent.id]: 27_000 });
  expect(view.days[8]?.agents).toEqual({ [atlas.id]: 14_000 });
  // Reading 4,000 tokens from the cache costs a tenth of reading them anew, and saves only who pays by use.
  expect(view.savedUsd).toBeGreaterThan(0);
  expect(part(atlas.id)?.savedUsd).toBe(view.savedUsd);
  expect(part(f.agent.id)?.savedUsd).toBeNull();

  // No zone, or one nobody knows: UTC.
  expect(busy((await read(f.owner.id)).hours)).toEqual({ "2:1": 1, "2:18": 1, "3:18": 1 });
  expect(busy((await read(f.owner.id, "Nowhere/Land")).hours)).toEqual({ "2:1": 1, "2:18": 1, "3:18": 1 });

  // One account: its own runs, and how many the others had.
  const api = await read(f.owner.id, "America/Sao_Paulo", "api");
  expect(busy(api.hours)).toEqual({ "3:18": 1 });
  expect(api.sources.map((s) => s.responses)).toEqual([2, 1, 1]);
});

test("without money, an agent out of the viewer's sight is only what the others leave of each day", async () => {
  const { atlas, spend } = await scene();
  await spend(f.agent.id, PESSOAL, "claude-opus-5-5", 20_000);
  await spend(atlas.id, null, "claude-opus-5-5", 10_000);
  const now = new Date();
  await pinUsage(now);
  // Only its owner talks to Atlas.
  await f.db
    .update(schema.agents)
    .set({ audienceMode: "people", audienceUserIds: [f.owner.id], ownerUserId: f.owner.id })
    .where(eq(schema.agents.id, atlas.id));
  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  const seen = await orgUsageOverview(f.db, bia.id, f.org.id, "month", now);
  expect(seen.days.at(-1)).toMatchObject({
    tokens: { "claude-opus-5-5": 30_000 },
    agents: { [f.agent.id]: 20_000 },
  });
  expect(seen.models[0]?.agents).toEqual([f.agent.id]);
  expect(JSON.stringify(seen.days)).not.toContain(atlas.id);
  expect(JSON.stringify(seen.models)).not.toContain(atlas.id);
  expect(JSON.stringify(seen)).not.toMatch(/usd/i);
});

test("a teammate's private agent is named by no part of the usage views, on an account of someone else's or on the API", async () => {
  const { atlas, spend } = await scene();
  await spend(f.agent.id, PESSOAL, "claude-opus-5-5", 20_000);
  await spend(atlas.id, PESSOAL, "claude-opus-5-5", 10_000);
  await f.db.update(schema.agents).set({ brainAccountId: PESSOAL }).where(eq(schema.agents.id, atlas.id));
  const now = new Date();
  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  const views = async (userId: string) =>
    JSON.stringify([
      await orgUsageOverview(f.db, userId, f.org.id, "month", now),
      await orgPlanUsage(f.db, userId, f.org.id, now),
      await agentPlanUsage(f.db, userId, f.org.id, f.agent.id, now),
    ]);
  const named = async (userId: string) => {
    const said = await views(userId);
    return said.includes(atlas.id) || said.includes("Atlas");
  };
  const usersOf = async (userId: string) =>
    (await orgPlanUsage(f.db, userId, f.org.id, now)).accounts.find((a) => a.accountId === PESSOAL);
  expect(await named(f.owner.id)).toBe(true);
  expect(await named(bia.id)).toBe(false);
  // What it used still counts, unnamed.
  expect(await usersOf(bia.id)).toMatchObject({ monthTokens: 30_000, agents: [{ agentId: f.agent.id }] });
  // Whose account it is sees everyone who uses it.
  await f.db.update(schema.machineAccounts).set({ createdBy: bia.id }).where(eq(schema.machineAccounts.id, PESSOAL));
  expect((await usersOf(bia.id))?.agents.map((a) => a.agentId).sort()).toEqual([f.agent.id, atlas.id].sort());

  // On the API too, until it is shared.
  await f.db
    .update(schema.machineAccounts)
    .set({ createdBy: f.owner.id })
    .where(eq(schema.machineAccounts.id, PESSOAL));
  await f.db
    .update(schema.agents)
    .set({ brain: "model", brainAccountId: null, monthlyBudgetNanoUsd: 10_000_000_000 })
    .where(inArray(schema.agents.id, [f.agent.id, atlas.id]));
  await apiCall(atlas.id, 5_000, 1, now);
  expect(await named(bia.id)).toBe(false);
  await setAgentAudience(f.db, f.owner.id, f.org.id, atlas.id, { mode: "everyone", userIds: [] });
  expect(await named(bia.id)).toBe(true);
});
