import type { PlanAccountInfo, UsageOutlook, UsageOverview } from "@agenteschat/client";
import { type FakeState, fakeSteps, fakeUsageOverview, withSources } from "../fake-api";

/** Both usage lists run past the chart's legend. Shares add up to the period's total in each list. */
export function manyUsageRows(state: FakeState) {
  const first = state.agents[0];
  if (!first) throw new Error("Expected the seeded team");
  const team = [
    ["Ada", "violet", 43],
    ["Atlas", "sky", 21],
    ["Bea", "rose", 12],
    ["Caio", "teal", 6],
    ["Dara", "amber", 5],
    ["Eli", "sky", 4],
    ["Fabi", "rose", 3],
    ["Gus", "teal", 2],
    ["Hana", "violet", 2],
    ["Ivo", "amber", 1],
    ["Jade", "sky", 1],
  ] as const;
  state.agents = team.map(([name, color], i) => ({
    ...(state.agents[i] ?? first),
    id: state.agents[i]?.id ?? `00000000-0000-4000-8000-00000000c${String(i).padStart(3, "0")}`,
    name,
    handle: name.toLowerCase(),
    appearance: { color, eyes: "round" },
  }));
  state.usageOverview = (money, period) => {
    const view = fakeUsageOverview(money, period);
    const part = (percent: number) => ({
      tokens: (view.tokens * percent) / 100,
      ...(money ? { usd: ((view.usd ?? 0) * percent) / 100 } : {}),
    });
    const models = [
      ["claude-opus-5-5", "Claude Opus 5.5", "anthropic", 58],
      ["gpt-5.5", "GPT-5.5", "openai", 23],
      ["claude-sonnet-5-5", "Claude Sonnet 5.5", "anthropic", 11],
      ["grok-4.7", "Grok 4.7", "xai", 5],
      ["gemini-3-pro", "Gemini 3 Pro", "gemini", 2],
      ["minimax-m3", "MiniMax M3", "minimax", 1],
    ] as const;
    return {
      ...view,
      models: models.map(([key, label, provider, percent]) => ({ key, label, provider, ...part(percent) })),
      days: view.days.map(({ date, tokens, sources }) => {
        const total = Object.values(tokens).reduce((sum, n) => sum + n, 0);
        return { date, sources, tokens: Object.fromEntries(models.map(([key, , , p]) => [key, (total * p) / 100])) };
      }),
      agents: state.agents.map(({ id, name }, i) => ({ agentId: id, name, ...part(team[i]?.[2] ?? 0) })),
    };
  };
  return state;
}

/** The same eleven agents in departments, some in none. */
export function usageByDepartment(state: FakeState) {
  manyUsageRows(state);
  const ids = state.agents.map((a) => a.id);
  state.agentGroups = [
    { id: "g-support", name: "Atendimento", agentIds: ids.slice(3, 9), color: "teal", icon: "message" },
    { id: "g-eng", name: "Engenharia", agentIds: ids.slice(0, 2), color: "violet", icon: "code" },
    { id: "g-new", name: "Jurídico", agentIds: [] },
  ];
  return state;
}

const HOUR = 3_600_000;
const at = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

/** The seeded team under these names, so a window's parts have faces. */
function team(state: FakeState, people: readonly (readonly [string, string])[]) {
  const first = state.agents[0];
  if (!first) throw new Error("Expected the seeded team");
  state.agents = people.map(([name, color], i) => ({
    ...(state.agents[i] ?? first),
    id: state.agents[i]?.id ?? `00000000-0000-4000-8000-00000000d${String(i).padStart(3, "0")}`,
    name,
    handle: name.toLowerCase(),
    appearance: { color, eyes: "round" },
  }));
  return Object.fromEntries(state.agents.map((a) => [a.name, { agentId: a.id, name: a.name }]));
}

/**
 * The workspace's API card with an agent past its budget, one near it and two well under, biggest first as the server
 * sends them: each row's percent takes its tone and every bar its agent's colour.
 */
export function apiBudgets(state: FakeState) {
  const who = team(state, [
    ["Ada", "violet"],
    ["Atlas", "sky"],
    ["Bea", "rose"],
    ["Caio", "teal"],
  ]);
  const row = (name: string, spent: number, budget: number, tokens: number, money: boolean) => {
    const agent = who[name];
    if (!agent) throw new Error(`Expected ${name} in the team`);
    return {
      ...agent,
      tokens,
      budgetPercent: Math.round((spent / budget) * 1000) / 10,
      ...(money ? { costUsd: spent, budgetUsd: budget } : {}),
    };
  };
  state.planUsage = (money) => ({
    month: new Date().toISOString().slice(0, 7),
    money,
    accounts: [],
    api: [
      row("Ada", 52, 50, 4_800_000, money),
      row("Atlas", 84.2, 100, 6_100_000, money),
      row("Bea", 20.5, 50, 1_900_000, money),
      row("Caio", 0.6, 20, 90_000, money),
    ],
  });
  return state;
}

let machines = 0;
/** Every read of a fixture's overview numbers its accounts from the start, so an account keeps its key between reads. */
const freshKeys = () => {
  machines = 0;
};
/** A plan account as the overview lists it: someone else's unless said, on its own computer unless said. */
function info(over: Partial<PlanAccountInfo> & Pick<PlanAccountInfo, "kind">): PlanAccountInfo {
  machines += 1;
  const machineId = over.machineId ?? `00000000-0000-4000-8000-0000000e${String(machines).padStart(4, "0")}`;
  const accountId = `00000000-0000-4000-8000-0000000f${String(machines).padStart(4, "0")}`;
  return {
    key: `${machineId}:${over.kind}:${accountId}`,
    machineId,
    machineName: "MacBook",
    accountId,
    label: null,
    named: false,
    plan: null,
    provider: null,
    ownerName: "Walter Lima",
    mine: false,
    email: null,
    signedOut: false,
    seat: null,
    ...over,
  };
}

/**
 * A window's points by hour: flat while nobody used it, then climbing to `used` by `until`. Every hour adds a little,
 * more in busy hours than in quiet ones, so the line is a real day's and never goes down.
 */
function climb(start: number, quietUntil: number, used: number, until = Date.now()) {
  const steps = Math.max(1, Math.round((until - quietUntil) / HOUR));
  const step = (until - quietUntil) / steps;
  const weights = Array.from({ length: steps }, (_, i) => 0.3 + (1 + Math.sin(i * 0.9)) / 2);
  const total = weights.reduce((sum, w) => sum + w, 0);
  const points = [
    { at: new Date(start).toISOString(), percent: 0 },
    { at: new Date(quietUntil).toISOString(), percent: 0 },
  ];
  let sum = 0;
  for (const [i, w] of weights.entries()) {
    sum += w;
    points.push({ at: new Date(quietUntil + (i + 1) * step).toISOString(), percent: (used * sum) / total });
  }
  return points;
}

/**
 * The team's Claude at its week's limit since last night, renewing in two days, and the other accounts a workspace
 * gathers: one with room that several agents share, one whose maker doesn't tell its usage, three logins of one seat
 * on three computers read weeks ago, a ChatGPT plan last read at its limit, a coding plan's month, Antigravity, and
 * the API key with its month at this pace.
 */
export function usageAtTheLimit(state: FakeState) {
  const ids = team(state, [
    ["Mila", "violet"],
    ["Sol", "amber"],
    ["Didi", "teal"],
    ["Alf", "sky"],
    ["Nina", "rose"],
    ["Iris", "violet"],
    ["Bento", "teal"],
  ]);
  const agent = (name: string) => ids[name] ?? { agentId: name, name };
  state.usageOverview = (money, period) => {
    freshKeys();
    const view = fakeUsageOverview(money, period);
    const now = Date.now();
    const start = now - 5 * 24 * HOUR;
    const team = info({
      kind: "claude_code",
      label: "Claude (lena@example.com)",
      plan: "team",
      email: "lena@example.com",
      mine: true,
      machineName: "Servidor",
    });
    // Full since last night, and flat at the limit since.
    const points = [
      ...climb(start, start + 30 * HOUR, 100, now - 20 * HOUR),
      { at: new Date(now).toISOString(), percent: 100 },
    ];
    const outlook: UsageOutlook = {
      kind: "plan",
      short: true,
      account: team,
      window: "seven_day",
      start: new Date(start).toISOString(),
      end: at(44),
      used: 100,
      points,
      full: new Date(now).toISOString(),
      ends: 100,
      agents: [agent("Mila"), agent("Sol"), agent("Didi")],
      parts: [
        { ...agent("Mila"), percent: 62 },
        { ...agent("Sol"), percent: 30 },
        { ...agent("Didi"), percent: 8 },
      ],
    };
    outlook.steps = fakeSteps(outlook.points, outlook.parts ?? []);
    const fresh = new Date(now - 3 * 60_000).toISOString();
    const weeksAgo = (days: number) => new Date(now - days * 24 * HOUR).toISOString();
    const dora = (machineName: string, days: number): UsageOverview["accounts"][number] => ({
      account: info({ kind: "claude_code", label: "Claude (dora@example.com)", plan: "team", machineName }),
      usage: {
        source: "probe",
        at: weeksAgo(days),
        windows: [
          { kind: "five_hour", usedPercent: 40, resetsAt: weeksAgo(days - 0.1), agents: [] },
          { kind: "seven_day", usedPercent: 52, resetsAt: weeksAgo(days - 3), agents: [] },
        ],
      },
      agents: [],
    });
    const ana = info({ kind: "claude_code", label: "Claude (ana@example.com)", plan: "max", machineName: "Mac mini" });
    const doras = [dora("Servidor", 18), dora("Mac mini", 25), dora("MacBook", 16)];
    const accounts: UsageOverview["accounts"] = [
      {
        account: ana,
        usage: {
          source: "turn",
          at: fresh,
          windows: [
            {
              kind: "seven_day",
              usedPercent: 4,
              resetsAt: at(100),
              agents: [
                { ...agent("Alf"), percent: 3 },
                { ...agent("Nina"), percent: 1 },
              ],
            },
          ],
        },
        agents: [agent("Alf"), agent("Mila"), agent("Nina"), agent("Sol")],
      },
      {
        account: info({ kind: "grok", label: "Grok", mine: true, machineName: "MacBook" }),
        usage: null,
        agents: [agent("Iris")],
      },
      doras[0] as UsageOverview["accounts"][number],
      {
        account: info({ kind: "codex", label: "ChatGPT", named: true, plan: "plus" }),
        usage: {
          source: "probe",
          at: weeksAgo(16),
          windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: at(9 * 24 + 18), agents: [] }],
        },
        agents: [],
      },
      doras[1] as UsageOverview["accounts"][number],
      doras[2] as UsageOverview["accounts"][number],
      {
        account: info({ kind: "opencode", label: "OpenCode Go", named: true, provider: "opencode-go" }),
        usage: {
          source: "probe",
          at: new Date(now - 70 * 60_000).toISOString(),
          windows: [
            { kind: "monthly", usedPercent: 60, resetsAt: at(12 * 24), agents: [] },
            { kind: "seven_day", usedPercent: 14, resetsAt: at(4 * 24), agents: [] },
          ],
        },
        agents: [],
      },
      { account: info({ kind: "antigravity", label: "gemino", named: true }), usage: null, agents: [] },
    ];
    const api = {
      percent: 2.74,
      ends: 6.6,
      full: null,
      ...(money ? { spentUsd: 2.74, budgetUsd: 100 } : {}),
    };
    // As the server lists them: the period's biggest first, one seat's logins as one (the newest reading), the rest.
    const listed = (a: UsageOverview["accounts"][number] | undefined, share: number, logins = 1) => ({
      account: a?.account,
      usage: a?.usage ?? null,
      agents: a?.agents ?? [],
      share,
      logins,
    });
    const newest = doras.reduce((a, b) => (Date.parse(b.usage?.at ?? "") > Date.parse(a.usage?.at ?? "") ? b : a));
    const sources = withSources({ ...view, outlook }, [
      {
        account: team,
        share: 0.7,
        agents: outlook.agents,
        usage: {
          source: "turn",
          at: fresh,
          windows: [
            { kind: "five_hour", usedPercent: 35, resetsAt: at(3), agents: [] },
            { kind: "seven_day", usedPercent: 100, resetsAt: at(44), agents: outlook.parts ?? [] },
          ],
        },
      },
      listed(accounts[0], 0.18),
      { api: true, share: 0.08, agents: [agent("Bento"), agent("Iris")], budget: api },
      listed(accounts[1], 0.04),
      listed(newest, 0, 3),
      listed(accounts[3], 0),
      listed(accounts[6], 0),
      listed(accounts[7], 0),
    ]);
    return {
      ...sources,
      accounts,
      api: {
        ...api,
        agents: [agent("Bento"), agent("Iris")],
        parts: [
          { ...agent("Bento"), percent: 2.1 },
          { ...agent("Iris"), percent: 0.64 },
        ],
      },
    };
  };
  return state;
}

/**
 * A personal Claude that ran out: nobody used it for two days, then a busy stretch climbs to 49% and, at that pace,
 * to its limit five hours before it renews.
 */
export function usageRunsOut(state: FakeState) {
  const ids = team(state, [
    ["Ada", "violet"],
    ["Atlas", "sky"],
  ]);
  state.usageOverview = (money, period) => {
    freshKeys();
    const view = fakeUsageOverview(money, period);
    const now = Date.now();
    const start = now - 4.2 * 24 * HOUR;
    const end = now + 2.8 * 24 * HOUR;
    const account = info({
      kind: "claude_code",
      label: "Claude (ada@example.com)",
      plan: "max",
      email: "ada@example.com",
      mine: true,
    });
    const used = 49;
    // At this pace it reaches 100% five hours before it renews.
    const full = end - 5 * HOUR;
    const outlook: UsageOutlook = {
      kind: "plan",
      short: true,
      account,
      window: "seven_day",
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      used,
      points: climb(start, start + 2.4 * 24 * HOUR, used),
      full: new Date(full).toISOString(),
      ends: 104,
      agents: Object.values(ids),
      parts: Object.values(ids).map((a, i) => ({ ...a, percent: i === 0 ? 37 : 12 })),
    };
    outlook.steps = fakeSteps(outlook.points, outlook.parts ?? []);
    return withSources({ ...view, outlook }, [
      {
        account,
        share: 0.96,
        agents: outlook.agents,
        usage: {
          source: "turn",
          at: new Date(now).toISOString(),
          windows: [
            {
              kind: "seven_day",
              usedPercent: used,
              resetsAt: outlook.end,
              agents: outlook.parts ?? [],
            },
          ],
        },
      },
      { api: true, share: 0.04 },
    ]);
  };
  return state;
}

/** The first day anyone used the AI here: one column, and nothing before it to compare with. */
export function usageFirstDay(state: FakeState) {
  const usage = state.usageOverview;
  state.usageOverview = (money, period) => {
    const view = (usage ?? fakeUsageOverview)(money, period);
    const last = view.days.length - 1;
    const tokens = Object.values(view.days[last]?.tokens ?? {}).reduce((sum, n) => sum + n, 0);
    const k = tokens / view.tokens;
    const part = <T extends { tokens: number }>(p: T) => ({ ...p, tokens: p.tokens * k });
    return {
      ...view,
      before: null,
      tokens,
      responses: 12,
      days: view.days.map((d, i) => (i === last ? d : { ...d, tokens: {}, sources: {}, agents: {} })),
      models: view.models.map(part),
      agents: view.agents.map(part),
      sources: view.sources?.map(part),
    };
  };
  return state;
}

/** A period nobody used: the accounts keep their limits now. */
export function usageNone(state: FakeState) {
  state.usageOverview = (money, period) => {
    const view = fakeUsageOverview(money, period);
    return {
      ...view,
      before: null,
      tokens: 0,
      responses: 0,
      kinds: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      days: view.days.map((d) => ({ ...d, tokens: {}, sources: {}, agents: {} })),
      models: [],
      agents: [],
      sources: view.sources?.map((s) => ({ ...s, tokens: 0, responses: 0, usd: null })),
    };
  };
  return state;
}
