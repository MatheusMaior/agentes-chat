import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type {
  AccountOrderGroup,
  AgentBrainLine,
  AiAccounts,
  AiComputer,
  AiStatus,
  PlanAccountUsage,
  PlanUsage,
} from "../src/api/types";
import {
  accountKinds,
  accountOwner,
  accountShares,
  apiBudgetShare,
  budgetLevel,
  groupUsageAccounts,
  loginsText,
  notSharedText,
  noWindowsText,
  ownPlanLines,
  planMeterText,
  planModelUsage,
  SHARES_SHOWN,
  servesText,
  shareCells,
  splitUsage,
  usageOrderSections,
  usageShown,
  workspaceUsesApi,
} from "../src/lib/plan-usage";

const usage = (windows: PlanUsage["windows"]): PlanUsage => ({
  windows,
  source: "turn",
  at: "2026-10-30T12:00:00.000Z",
});
const HOURS = usage([{ kind: "five_hour", usedPercent: 12 }]);
const onPlan = (over: Partial<AgentBrainLine> = {}): AgentBrainLine => ({
  kind: "claude_code",
  model: "Sonnet",
  account: "Claude Team",
  usage: HOURS,
  ...over,
});

describe("what an agent's usage shows where its budget did (ADR 0063 §5)", () => {
  test("on a plan: its account's limits, and no budget while it spent nothing through the API", () => {
    expect(usageShown(onPlan(), 0)).toEqual({ plan: { account: "Claude Team", usage: HOURS }, budget: false });
    expect(usageShown(onPlan({ kind: "codex", account: "ChatGPT Plus" }), 0).plan?.account).toBe("ChatGPT Plus");
  });

  test("on the API: its budget, even at 0%", () => {
    expect(usageShown({ kind: "model" }, 0)).toEqual({ plan: null, budget: true });
    expect(usageShown(undefined, 41.5)).toEqual({ plan: null, budget: true });
  });

  test("a plan that also spent through the API (its fallback, or the workspace's model this month): both", () => {
    expect(usageShown(onPlan(), 3.5)).toEqual({ plan: { account: "Claude Team", usage: HOURS }, budget: true });
  });

  test("no window known yet: no limits rather than 0%", () => {
    expect(usageShown(onPlan({ usage: undefined }), 0)).toEqual({ plan: null, budget: false });
    expect(usageShown(onPlan({ usage: usage([]) }), 0)).toEqual({ plan: null, budget: false });
    expect(usageShown(onPlan({ usage: undefined }), 2)).toEqual({ plan: null, budget: true });
  });

  test("a plan that refused a request before any window was known: its line, which says it is at the limit", () => {
    const refused: PlanUsage = { ...usage([]), limited: true };
    expect(usageShown(onPlan({ usage: refused }), 0)).toEqual({
      plan: { account: "Claude Team", usage: refused },
      budget: false,
    });
  });
});

test("the compact line names a window short; a known label in the app's words, another by its name", () => {
  const t = ((key: string) => key) as unknown as TFunction;
  const text = planMeterText(t, "en");
  expect(text.short({ kind: "five_hour" })).toBe("aiAccounts.usage.short.five_hour");
  expect(text.short({ kind: "seven_day_opus" })).toBe("aiAccounts.usage.short.seven_day_opus");
  expect(text.short({ kind: "other", label: "Extra usage" })).toBe("aiAccounts.usage.short.extraUsage");
  expect(text.window({ kind: "other", label: "OAuth apps" })).toBe("aiAccounts.usage.window.oauthApps");
  expect(text.window({ kind: "other", label: "Fable" })).toBe("Fable");
  expect(text.window({ kind: "other", label: "constructor" })).toBe("constructor");
  expect(text.short({ kind: "other" })).toBe("aiAccounts.usage.short.other");
  expect(text.window({ kind: "seven_day" })).toBe("aiAccounts.usage.window.seven_day");
});

describe("the workspace's budget only where it uses the API (ADR 0063 §5)", () => {
  const ready = (...ids: string[]): Pick<AiStatus, "agents"> => ({
    agents: ids.map((agentId) => ({ agentId, state: "ready" as const })),
  });
  const onApi = { kind: "model" as const, model: null };

  test("on plans alone, nothing spent through the API: no budget", () => {
    expect(workspaceUsesApi([{ id: "a1", brain: onPlan() }], ready("a1"), 0)).toBe(false);
  });

  test("an agent on the API with a key: the budget, even at 0%", () => {
    expect(
      workspaceUsesApi(
        [
          { id: "a1", brain: onPlan() },
          { id: "a2", brain: onApi },
        ],
        ready("a1", "a2"),
        0,
      ),
    ).toBe(true);
    // A server too old to say who thinks: the API, as an agent's own line reads it.
    expect(workspaceUsesApi([{ id: "a2" }], ready("a2"), 0)).toBe(true);
  });

  test("an agent on the API with no key thinks with nothing: no budget, nor while the AI status loads", () => {
    const noKey: Pick<AiStatus, "agents"> = { agents: [{ agentId: "a2", state: "no_ai", reason: "no_key" }] };
    expect(workspaceUsesApi([{ id: "a2", brain: onApi }], noKey, 0)).toBe(false);
    expect(workspaceUsesApi([{ id: "a2", brain: onApi }], undefined, 0)).toBe(false);
  });

  test("spent through the API this month (a plan's fallback, or a key removed since): the budget", () => {
    expect(workspaceUsesApi([{ id: "a1", brain: onPlan() }], ready("a1"), 1.2)).toBe(true);
    expect(workspaceUsesApi([], undefined, 0.1)).toBe(true);
  });
});

describe("your plans with their limits (Sua conta, the profile menu near a limit)", () => {
  const words: Record<string, string> = {
    "aiAccounts.connect.claude_code": "Claude",
    "aiAccounts.page.on": "on {{computer}}",
  };
  const t = ((key: string, o?: Record<string, string>) =>
    (words[key] ?? key).replace(/{{(\w+)}}/g, (_, k: string) => o?.[k] ?? "")) as unknown as TFunction;
  const ME = "u_ana";
  const computer = (own: AiComputer["own"], machineId = "m1", name = "MacBook"): AiComputer => ({
    machineId,
    name,
    online: true,
    mine: true,
    canAdd: true,
    keys: true,
    brains: { claude_code: true, codex: true },
    own,
  });
  const account = (id: string, over: Partial<AiAccounts["accounts"][number]> = {}): AiAccounts["accounts"][number] => ({
    id,
    kind: "claude_code",
    label: "Claude Team",
    email: `${id}@acme.com`,
    plan: "team",
    status: "active",
    ownerId: ME,
    ownerName: "Ana",
    mine: true,
    usedBy: ["Atlas"],
    usage: HOURS,
    provider: null,
    keyHint: null,
    machineId: "m1",
    computer: "MacBook",
    ...over,
  });
  /** One of Ana's agents on her MacBook's own sign-in (no account, no coding plan). */
  const onOwn = (name = "Ada", over: Partial<AgentBrainLine> = {}, ownerUserId: string | null = ME) => ({
    name,
    ownerUserId,
    brain: onPlan({ account: "Claude Max", computer: "MacBook", ...over }),
  });

  test("the computers' own sign-ins, then the accounts: each with its maker's mark, its name and its limits", () => {
    const glm = account("a2", {
      label: "GLM Coding",
      plan: null,
      provider: "zai",
      email: null,
      keyHint: "MnOp",
      usedBy: ["Iris"],
    });
    const view = {
      computers: [computer({ claude_code: { plan: "max", usage: HOURS } })],
      accounts: [account("a1"), account("a3", { label: "Trabalho", named: true }), glm],
    };
    // A computer's own sign-in by its maker and plan; an account by the name its owner gave it, else its email.
    expect(ownPlanLines(t, view, [onOwn()], ME)).toEqual([
      { key: "m1:claude_code", logo: "claude_code", name: "Claude · Max", usage: HOURS },
      { key: "a1", logo: "claude_code", name: "a1@acme.com", usage: HOURS },
      { key: "a3", logo: "claude_code", name: "Trabalho", usage: HOURS },
      { key: "a2", logo: "zai", name: "GLM Coding", usage: HOURS },
    ]);
  });

  test("no window known yet: nothing; a plan that refused a request before any window: its line", () => {
    const refused: PlanUsage = { ...usage([]), limited: true };
    const view = {
      computers: [computer({ codex: {} })],
      accounts: [
        account("a1", { usage: null }),
        account("a2", { usage: usage([]) }),
        account("a3", { usage: refused }),
      ],
    };
    expect(ownPlanLines(t, view, [onOwn("Ada", { kind: "codex" })], ME).map((p) => p.key)).toEqual(["a3"]);
    expect(ownPlanLines(t, undefined, [], ME)).toEqual([]);
  });

  test("an account's logins are one line, and every plan has its own", () => {
    const view = {
      computers: [],
      accounts: [account("a1"), account("a1b", { email: "a1@acme.com" }), account("a2"), account("a3"), account("a4")],
    };
    expect(ownPlanLines(t, view, [], ME).map((p) => p.key)).toEqual(["a1", "a2", "a3", "a4"]);
  });

  test("an account no agent thinks with, or signed out on every login, isn't one of the workspace's plans", () => {
    const view = {
      computers: [],
      accounts: [
        account("a1", { usedBy: [] }),
        account("a2", { status: "signed_out" }),
        // One login of a3 is still in: its agent thinks with it.
        account("a3", { status: "signed_out", usedBy: [] }),
        account("a3b", { email: "a3@acme.com" }),
      ],
    };
    expect(ownPlanLines(t, view, [], ME).map((p) => p.key)).toEqual(["a3"]);
  });

  test("a computer's own sign-in: while one of your agents there thinks with it, with no account", () => {
    const view = { computers: [computer({ claude_code: { plan: "max", usage: HOURS } })], accounts: [account("a1")] };
    const lines = (agents: ReturnType<typeof onOwn>[]) => ownPlanLines(t, view, agents, ME).map((p) => p.key);
    expect(lines([onOwn()])).toEqual(["m1:claude_code", "a1"]);
    // Nobody there, someone else's agent (the sign-in thinks only for its pairer's), an agent on one of your accounts
    // there, on a coding plan's key, on another computer, or on Codex.
    expect(lines([])).toEqual(["a1"]);
    expect(lines([onOwn("Ada", {}, "u_bia")])).toEqual(["a1"]);
    expect(lines([onOwn("Atlas", { account: "Claude Team" })])).toEqual(["a1"]);
    expect(lines([onOwn("Iris", { provider: "zai", account: "GLM Coding" })])).toEqual(["a1"]);
    expect(lines([onOwn("Ada", { computer: "iMac" })])).toEqual(["a1"]);
    expect(lines([onOwn("Ada", { kind: "codex" })])).toEqual(["a1"]);
  });

  test("two plans of one name say which: their computers, or on the same computer the account's email and plan", () => {
    const names = (view: AiAccounts, agents: ReturnType<typeof onOwn>[]) =>
      ownPlanLines(t, view, agents, ME).map((p) => p.name);
    const max = { claude_code: { plan: "max", usage: HOURS } };
    const own = { computers: [computer(max), computer(max, "m2", "iMac")], accounts: [] };
    const agents = [onOwn(), onOwn("Bia", { computer: "iMac" })];
    expect(names(own, agents)).toEqual(["Claude · Max on MacBook", "Claude · Max on iMac"]);
    expect(names({ ...own, computers: own.computers.slice(0, 1) }, agents)).toEqual(["Claude · Max"]);

    // The MacBook's own sign-in on Max and an account on Max: the account goes by its email, nothing to tell apart.
    const claude = account("a1", { label: "Claude", plan: "max", email: "ana@work.com" });
    const onMac = { computers: [computer(max)], accounts: [claude] };
    expect(names(onMac, [onOwn()])).toEqual(["Claude · Max", "ana@work.com"]);
    // Two accounts on one computer that their owner named alike: their emails and plans say which.
    const work = account("a1", { label: "Trabalho", named: true, plan: "max", email: "ana@work.com" });
    const home = { ...work, id: "a2", email: "ana@home.com" };
    expect(names({ computers: [], accounts: [work, home] }, [])).toEqual([
      "Trabalho · ana@work.com · Max",
      "Trabalho · ana@home.com · Max",
    ]);
    // The same account signed in on both computers.
    const both = { computers: [], accounts: [claude, { ...claude, id: "a2", machineId: "m2", computer: "iMac" }] };
    expect(names(both, [])).toEqual(["ana@work.com on MacBook", "ana@work.com on iMac"]);
  });
});

describe("a plan account's agents in one list, its bar split by agent (Contas dos planos)", () => {
  const NOW = Date.parse("2026-11-02T12:00:00.000Z");
  const crew = ["ada", "rio", "nova", "lia", "theo", "bia", "caio"];
  const account = (over: Partial<PlanAccountUsage> = {}): Pick<PlanAccountUsage, "usage" | "agents"> => ({
    usage: {
      source: "turn",
      at: "2026-11-02T11:59:00.000Z",
      windows: [
        {
          kind: "five_hour",
          usedPercent: 9,
          resetsAt: "2026-11-02T14:00:00.000Z",
          agents: [{ agentId: "bia", name: "Bia", percent: 9 }],
        },
        {
          kind: "seven_day",
          usedPercent: 20,
          resetsAt: "2026-11-09T10:00:00.000Z",
          agents: crew.map((id, i) => ({ agentId: id, name: id, percent: 7 - i })),
        },
      ],
    },
    agents: crew.map((id, i) => ({ agentId: id, name: id, tokens: (i + 1) * 1000, now: false })),
    ...over,
  });

  test("the week's shares, biggest first; past five the rest fold with their share and tokens", () => {
    const shares = accountShares(account(), NOW);
    expect(shares.window?.kind).toBe("seven_day");
    expect(shares.shown.map((r) => [r.agentId, r.share])).toEqual([
      ["ada", 7],
      ["rio", 6],
      ["nova", 5],
      ["lia", 4],
      ["theo", 3],
    ]);
    expect(shares.rest.map((r) => r.agentId)).toEqual(["bia", "caio"]);
    expect([shares.restShare, shares.restTokens]).toEqual([3, 13_000]);
  });

  test("an agent in the week's parts but not this month's (last month, or archived) has no tokens and is not using it now", () => {
    const shares = accountShares(account({ agents: account().agents.filter((a) => a.agentId !== "ada") }), NOW);
    expect(shares.shown[0]).toMatchObject({ agentId: "ada", share: 7, tokens: 0, now: false });
  });

  test("one agent over five shows as itself; no week, the first window with parts; renewed, no shares", () => {
    const six = account({ agents: account().agents.slice(0, 6) });
    six.usage?.windows[1]?.agents?.splice(6);
    expect(accountShares(six, NOW)).toMatchObject({ rest: [], restShare: 0 });
    expect(accountShares(six, NOW).shown).toHaveLength(6);
    const hours = account();
    hours.usage?.windows.splice(1);
    expect(
      accountShares(hours, NOW)
        .shown.map((r) => [r.agentId, r.share])
        .slice(0, 2),
    ).toEqual([
      ["bia", 9],
      ["caio", 0],
    ]);
    const renewed = accountShares(account(), Date.parse("2026-11-10T00:00:00.000Z"));
    expect(renewed.window).toBeNull();
    expect(accountShares({ usage: null, agents: account().agents }, NOW)).toMatchObject({ window: null });
    // By tokens while no window says shares.
    expect(accountShares({ usage: null, agents: account().agents }, NOW).shown[0]?.agentId).toBe("caio");
  });

  test("each window's bar split by agent, in that agent's colours; a window without parts stays plain", () => {
    const base = account().usage;
    if (!base) throw new Error("no usage");
    const split = splitUsage(
      { ...base, windows: [...base.windows, { kind: "monthly", usedPercent: 3, agents: null }] },
      (id) => [`#light-${id}`, `#deep-${id}`],
    );
    expect(split.windows[0]?.segments).toEqual([{ key: "bia", value: 9, light: "#light-bia", deep: "#deep-bia" }]);
    expect(split.windows[1]?.segments?.map((g) => g.key)).toEqual(crew.slice(0, SHARES_SHOWN));
    expect(split.windows[2]).toEqual({ kind: "monthly", usedPercent: 3 });
  });

  test("15 small agents on a week at 3%: colours only for the ones the list shows, never more than the use", () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ agentId: `a${i}`, name: `A${i}`, percent: 0.2 }));
    const split = splitUsage(
      {
        source: "turn",
        at: "2026-11-02T11:59:00.000Z",
        windows: [{ kind: "seven_day", usedPercent: 3, agents: many }],
      },
      () => ["#light", "#deep"],
    );
    const segments = split.windows[0]?.segments ?? [];
    expect(segments).toHaveLength(SHARES_SHOWN);
    expect(segments.reduce((sum, g) => sum + g.value, 0)).toBeLessThanOrEqual(3);
  });
});

describe("an agent's line under an account's bars, and whose the account is", () => {
  const t = ((key: string, o?: Record<string, string>) =>
    `${key}${o ? `(${Object.values(o).join(",")})` : ""}`) as unknown as TFunction;

  test("the share only while a window has parts; tokens, else that it is on it now, else nothing", () => {
    const cells = shareCells(t, "en", "week", { share: 48, tokens: 1200 });
    expect(cells.share).toMatch(/^48\u00a0?%$/);
    expect(cells.tokens).toMatch(/^usageViews\.tokens\(/);
    expect(shareCells(t, "en", null, { share: 0, tokens: 0, now: true })).toEqual({
      share: null,
      tokens: "usageViews.usesNow",
    });
    expect(shareCells(t, "en", null, { share: 0, tokens: 0 })).toEqual({ share: null, tokens: null });
  });

  test("the owner by first name; no owner named, no words", () => {
    expect(accountOwner(t, { ownerName: "Ana  Souza Lima" })).toBe("usageViews.whose(Ana)");
    expect(accountOwner(t, { ownerName: null })).toBeNull();
  });
});

describe("the viewer's own logins of one account are one row (IA e uso › Contas)", () => {
  type Login = AiAccounts["accounts"][number];
  const login = (id: string, over: Partial<Login> = {}): Login => ({
    id,
    kind: "claude_code",
    label: "GLM Coding",
    email: null,
    plan: null,
    status: "active",
    ownerId: "u-1",
    ownerName: "Bia",
    mine: true,
    usedBy: [],
    usage: null,
    provider: "zai",
    keyHint: "4f2a",
    machineId: "m1",
    computer: "MacBook",
    ...over,
  });
  const row = (accountId: string | null, over: Partial<PlanAccountUsage> = {}): PlanAccountUsage => ({
    key: `m1:claude_code:${accountId ?? "computer"}`,
    machineId: "m1",
    machineName: "MacBook",
    kind: "claude_code",
    accountId,
    label: "GLM Coding",
    plan: null,
    provider: "zai",
    ownerName: "Bia",
    mine: true,
    email: null,
    signedOut: false,
    usage: null,
    agents: [],
    monthTokens: 0,
    ...over,
  });
  const week = (at: string, percent: number, agentId: string): NonNullable<PlanAccountUsage["usage"]> => ({
    source: "turn",
    at,
    windows: [{ kind: "seven_day", usedPercent: percent, agents: [{ agentId, name: agentId, percent: 5 }] }],
  });

  test("a login per agent: one row where the first was, the newest windows with every agent, the months summed", () => {
    const rows = groupUsageAccounts(
      [
        row(null, { label: null }),
        row("a", {
          usage: week("2026-11-02T10:00:00.000Z", 40, "ada"),
          agents: [{ agentId: "ada", name: "Ada", tokens: 1000, now: true }],
          monthTokens: 1000,
          equivalentUsd: 2,
        }),
        row("other", { mine: false, ownerName: "Caio" }),
        row("b", {
          usage: week("2026-11-02T11:00:00.000Z", 62, "theo"),
          agents: [{ agentId: "theo", name: "Theo", tokens: 500, now: false }],
          monthTokens: 500,
          equivalentUsd: 1,
          signedOut: true,
        }),
      ],
      { accounts: [login("a"), login("b")] },
    );
    expect(rows.map((r) => r.accountId)).toEqual([null, "a", "other"]);
    const [, glm] = rows;
    expect(glm?.usage?.at).toBe("2026-11-02T11:00:00.000Z");
    expect(glm?.usage?.windows[0]?.usedPercent).toBe(62);
    expect(glm?.usage?.windows[0]?.agents?.map((a) => a.agentId)).toEqual(["theo", "ada"]);
    expect(glm?.agents.map((a) => [a.agentId, a.tokens])).toEqual([
      ["ada", 1000],
      ["theo", 500],
    ]);
    expect([glm?.monthTokens, glm?.equivalentUsd]).toEqual([1500, 3]);
    // Out only when every login is.
    expect(glm?.signedOut).toBe(false);
  });

  test("two accounts of one name stay two rows, and so does everything while the viewer's plans load", () => {
    const list = [row("a"), row("b")];
    expect(groupUsageAccounts(list, { accounts: [login("a"), login("b", { keyHint: "9z9z" })] })).toHaveLength(2);
    expect(groupUsageAccounts(list, undefined)).toEqual(list);
  });

  test("one seat connected by two people is one row led by the viewer's own login, with how many logins it stands for", () => {
    const t = ((key: string, o?: Record<string, unknown>) =>
      o ? `${key} ${JSON.stringify(o)}` : key) as unknown as TFunction;
    const rows = groupUsageAccounts(
      [
        row("a", { provider: null, ownerName: "Bia", mine: false, seat: "s1", serves: "everyone" }),
        row("b", { provider: null, ownerName: "Caio", mine: true, seat: "s1", serves: "everyone" }),
        row("c", { provider: null, ownerName: "Caio", mine: true, seat: "s2", serves: "owner" }),
      ],
      undefined,
    );
    // Where Bia's login stood, but Caio's own leads, so he keeps "Quem usa" on it.
    expect(rows.map((r) => [r.accountId, r.mine, r.logins ?? 1])).toEqual([
      ["b", true, 2],
      ["c", true, 1],
    ]);
    expect(rows.map((r) => loginsText(t, r))).toEqual(['usageViews.logins {"count":2}', null]);
  });

  test("who uses a plan, in a few words: everyone, only you, only its owner; nothing for a computer's own sign-in", () => {
    const t = ((key: string, o?: Record<string, unknown>) =>
      o ? `${key} ${JSON.stringify(o)}` : key) as unknown as TFunction;
    expect(servesText(t, { serves: "everyone", ownerName: "Bia Lima", mine: false })).toBe(
      "usageViews.serves.everyone",
    );
    expect(servesText(t, { serves: "owner", ownerName: "Bia Lima", mine: true })).toBe("usageViews.serves.onlyYou");
    expect(servesText(t, { serves: "owner", ownerName: "Bia Lima", mine: false })).toBe(
      'usageViews.serves.only {"name":"Bia"}',
    );
    expect(servesText(t, { serves: null, ownerName: "Bia", mine: false })).toBeNull();
  });
});

describe("the quota per model of a plan whose models have limits of their own", () => {
  const NOW = new Date("2026-11-13T12:00:00.000Z");
  const LATER = "2026-11-14T18:00:00.000Z";
  const words: Record<string, string> = {
    "aiAccounts.usage.notShared": "{{maker}} doesn't share usage here.",
    "usageViews.noWindows": "No limits read yet.",
    "usageViews.models.exhausted": "No quota left · resets {{when}}",
    "usageViews.models.exhaustedUnknown": "No quota left",
    "usageViews.models.off": "Turned off",
    "usageViews.models.region": "Needs the Global region",
    "usageViews.models.inactive": "No active subscription",
    "chat.usageWhen.at": "at {{time}}",
    "chat.usageWhen.on": "on {{day}} at {{time}}",
    "chat.usageWhen.date": "on {{date}}",
  };
  const t = ((key: string, o?: Record<string, string>) =>
    (words[key] ?? key).replace(/{{(\w+)}}/g, (_, k: string) => o?.[k] ?? "")) as unknown as TFunction;
  const withModels = (models: PlanUsage["models"]): PlanUsage => ({
    ...usage([{ kind: "monthly", usedPercent: 20 }]),
    models,
  });

  test("one line per model at a limit of its own, in the plan's order, each with what remains", () => {
    const rows = planModelUsage(
      t,
      "en",
      withModels({
        "minimax-m3": { at: NOW.toISOString(), off: true },
        "glm-5.3": { at: NOW.toISOString(), until: LATER },
        // Its reset already passed: no line, never a stale "no quota left".
        "deepseek-v4.1-pro": { at: NOW.toISOString(), until: "2026-11-13T11:00:00.000Z" },
      }),
      "opencode",
      NOW,
    );
    expect(rows.map((r) => r.label)).toEqual(["MiniMax M3", "GLM-5.3"]);
    expect(rows[1]?.text).toContain("No quota left");
    expect(rows[1]?.text).toContain("resets");
  });

  test("an exhausted or switched-off model is said so, never 0% or a made-up number", () => {
    const rows = planModelUsage(
      t,
      "en",
      withModels({
        "glm-5.3": { at: NOW.toISOString(), until: LATER },
        "minimax-m3": { at: NOW.toISOString(), off: true },
      }),
      "opencode",
      NOW,
    );
    expect(rows.find((r) => r.id === "glm-5.3")?.text).toMatch(/^No quota left/);
    expect(rows.find((r) => r.id === "minimax-m3")?.text).toBe("Turned off");
    // No percentage at all: nobody read one.
    expect(rows.map((r) => r.text).join(" ")).not.toContain("%");
  });

  test("a plan with no usage source names its maker; another plan or no plan invents nothing", () => {
    // MiniMax publishes no usage endpoint (`plans.ts`): nothing to list, and the line says whose usage it is.
    expect(notSharedText(t, { kind: "claude_code", provider: "minimax" })).toBe("MiniMax doesn't share usage here.");
    expect(
      planModelUsage(t, "en", withModels({ "glm-5.3": { at: NOW.toISOString(), off: true } }), "minimax", NOW),
    ).toEqual([]);
    // Plans we do read, and a computer's own sign-in (its CLI reports it), aren't "no reading".
    expect(notSharedText(t, { kind: "claude_code", provider: "opencode" })).toBeNull();
    expect(notSharedText(t, { kind: "claude_code", provider: null })).toBeNull();
    expect(notSharedText(t, { kind: "codex", provider: null })).toBeNull();
    expect(planModelUsage(t, "en", withModels({ "glm-5.3": { at: NOW.toISOString() } }), null, NOW)).toEqual([]);
  });

  test("a sign-in whose limits no computer reads says so, never that they come after its next use", () => {
    // Grok Build, Cursor and Devin report no windows: only a refusal at the limit ever says anything about them.
    expect(notSharedText(t, { kind: "grok", provider: null })).toBe("Grok Build doesn't share usage here.");
    expect(notSharedText(t, { kind: "cursor", provider: null })).toBe("Cursor doesn't share usage here.");
    expect(noWindowsText(t, { kind: "devin", provider: null, agents: [{} as never] })).toBe(
      "Devin CLI doesn't share usage here.",
    );
  });

  test("a Gemini account, personal or an Enterprise seat, is read like Claude's: not read yet, it waits for its use", () => {
    for (const provider of [null, "enterprise"]) {
      expect(notSharedText(t, { kind: "antigravity", provider })).toBeNull();
      expect(noWindowsText(t, { kind: "antigravity", provider, agents: [{} as never] })).toBe("No limits read yet.");
    }
    expect(noWindowsText(t, { kind: "claude_code", provider: null, agents: [{} as never] })).toBe(
      "No limits read yet.",
    );
  });
});

describe("usageOrderSections: the usage list by order of use", () => {
  const row = (machineId: string, kind: "claude_code" | "codex", accountId: string | null) => ({
    machineId,
    kind,
    accountId,
  });
  const group = (machineId: string, kind: "claude_code" | "codex", ids: string[]): AccountOrderGroup => ({
    machineId,
    computer: "MacBook",
    kind,
    accounts: ids.map((id) => ({ id }) as AccountOrderGroup["accounts"][number]),
  });
  const ids = (sections: ReturnType<typeof usageOrderSections<ReturnType<typeof row>>>) =>
    sections.map((s) => [s.group ? `${s.group.machineId}:${s.group.kind}` : null, s.rows.map((r) => r.accountId)]);

  test("an order's rows come together first to last, where its first row was; the rest stay as they came", () => {
    const rows = [
      row("m1", "claude_code", null),
      row("m1", "claude_code", "b"),
      row("m1", "codex", "x"),
      row("m1", "claude_code", "a"),
      row("m1", "claude_code", "c"),
    ];
    const groups = [group("m1", "claude_code", ["a", "b", "c"]), group("m1", "codex", ["x"])];
    expect(ids(usageOrderSections(rows, groups))).toEqual([
      [null, [null]],
      ["m1:claude_code", ["a", "b", "c"]],
      [null, ["x"]],
    ]);
  });

  test("an order with one row shown is any other row, and no orders keep the list as it is", () => {
    const rows = [row("m1", "claude_code", "a"), row("m2", "claude_code", "b")];
    expect(ids(usageOrderSections(rows, [group("m1", "claude_code", ["a", "z"])]))).toEqual([[null, ["a", "b"]]]);
    expect(ids(usageOrderSections(rows, undefined))).toEqual([[null, ["a", "b"]]]);
  });

  test("a row stands at its account's place, whichever of the account's logins it goes by", () => {
    const placed: AccountOrderGroup = {
      machineId: "m1",
      computer: "MacBook",
      kind: "claude_code",
      accounts: [
        { id: "t1", sameAs: "t1" },
        { id: "p", sameAs: "p" },
        { id: "t2", sameAs: "t1" },
      ] as AccountOrderGroup["accounts"],
    };
    const rows = [row("m1", "claude_code", "p"), row("m1", "claude_code", "t2")];
    expect(ids(usageOrderSections(rows, [placed]))).toEqual([["m1:claude_code", ["t2", "p"]]]);
  });
});

describe("an account's use by kind", () => {
  const t = ((key: string, o?: Record<string, string>) =>
    `${key}${o ? `(${Object.values(o).join(" ")})` : ""}`) as unknown as TFunction;

  test("handoffs, people, routines, in that order whatever the server's; kinds with no tokens left out", () => {
    const kinds = accountKinds({
      kinds: [
        { kind: "routines", tokens: 1_400_000, percent: 7 },
        { kind: "people", tokens: 0, percent: 0 },
        { kind: "handoffs", tokens: 6_900_000, percent: 37 },
      ],
    });
    expect(kinds.map((k) => k.kind)).toEqual(["handoffs", "routines"]);
    expect(accountKinds({})).toEqual([]);
  });

  test("a kind with a share of the week but no tokens this month (a week that began last month) stays listed", () => {
    const kinds = accountKinds({ kinds: [{ kind: "handoffs", tokens: 0, percent: 37 }] });
    expect(kinds.map((k) => k.kind)).toEqual(["handoffs"]);
    const cells = shareCells(t, "en", "week", { share: 37, tokens: 0 });
    expect(cells.share).toMatch(/^37\u00a0?%$/);
    expect(cells.tokens).toBeNull();
  });

  test("each cell stays whole: no breaking space inside one", () => {
    const cells = shareCells(t, "en", "week", { share: 37, tokens: 6_900_000 });
    expect(cells.share).not.toContain(" ");
    expect(cells.tokens).not.toContain(" ");
    expect(shareCells(t, "en", null, { share: null, tokens: 0 })).toEqual({ share: null, tokens: null });
  });
});

describe("an agent's row in the workspace's API card", () => {
  test("its share comes from the money when the server sent it, else from the server's rounded percent", () => {
    expect(apiBudgetShare({ budgetPercent: 0, costUsd: 0.04, budgetUsd: 50 })).toBeCloseTo(0.08);
    expect(apiBudgetShare({ budgetPercent: 23, costUsd: 11.5, budgetUsd: 50 })).toBe(23);
    expect(apiBudgetShare({ budgetPercent: 12.5 })).toBe(12.5);
    expect(apiBudgetShare({ budgetPercent: 100, costUsd: 3, budgetUsd: 0 })).toBe(100);
  });

  test("its tone: none below the gateway's warning at 80%, almost from there, over from 100%", () => {
    expect([0, 79.9, 80, 99.9, 100, 140].map(budgetLevel)).toEqual([null, null, "almost", "almost", "over", "over"]);
  });
});
