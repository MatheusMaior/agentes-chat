import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type {
  AccountReleaseResult,
  Agent,
  AgentBrain,
  AgentSetupResult,
  AiComputer,
  AiHubAccount,
  AiHubKey,
} from "../src/api/types";
import {
  agentAi,
  freeModelsOn,
  handAi,
  type WhoInput,
  type WhoStart,
  whoAction,
  whoAll,
  whoAnswers,
  whoChanges,
  whoLine,
  whoName,
  whoRows,
  whoSaid,
  whoSetAll,
  whoSetup,
} from "../src/lib/who-uses";

const t = ((key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key)) as TFunction;
const agent = (id: string, over: Partial<Agent> = {}) => ({ id, name: id, model: "auto", ...over }) as Agent;
const takes = (id: string): AgentSetupResult => ({ agentId: id, status: "applied" });
const moves = (id: string): AccountReleaseResult => ({ agentId: id, status: "moved", to: { kind: "api" } });

/** Ana is on it, Bia and Caio can take it (Bia has no AI), Davi works on another computer. */
const input = (over: Partial<WhoInput> = {}): WhoInput => ({
  agents: ["davi", "bia", "caio", "ana"].map((id) => agent(id)),
  on: new Set(["ana"]),
  into: new Map([
    ["bia", takes("bia")],
    ["caio", takes("caio")],
    ["davi", { agentId: "davi", status: "skipped", reason: "other_computer", params: { computer: "Mac" } }],
  ]),
  out: new Map([["ana", moves("ana")]]),
  releases: true,
  start: "none",
  idle: new Set(["bia"]),
  picked: null,
  ...over,
});
const checked = (over: Partial<WhoInput>) =>
  whoRows(input(over))
    .filter((r) => r.checked)
    .map((r) => r.agent.id);

describe("whoRows", () => {
  test("who uses it first, then who can, then who can't", () => {
    expect(whoRows(input()).map((r) => [r.agent.id, r.fixed])).toEqual([
      ["ana", false],
      ["bia", false],
      ["caio", false],
      ["davi", true],
    ]);
  });

  test("who starts checked comes before the others who can, and a check never moves a row", () => {
    const order = (over: Partial<WhoInput>) => whoRows(input(over)).map((r) => r.agent.id);
    expect(order({ start: ["caio", "davi"] })).toEqual(["ana", "caio", "bia", "davi"]);
    expect(order({ start: ["caio"], picked: new Set(["bia"]) })).toEqual(["ana", "caio", "bia", "davi"]);
  });

  test("the way in decides who starts checked, never someone who can't take it", () => {
    const by = (start: WhoStart) => checked({ start });
    expect(by("none")).toEqual(["ana"]);
    expect(by("idle")).toEqual(["ana", "bia"]);
    expect(by(["caio", "davi"])).toEqual(["ana", "caio"]);
  });

  test("an agent that would keep its own account doesn't take this one", () => {
    const into = new Map([["bia", { ...takes("bia"), keeps: { account: "Pessoal" } }]]);
    expect(whoRows(input({ into })).find((r) => r.agent.id === "bia")?.fixed).toBe(true);
  });

  test("a key's agents stay on it here", () => {
    const [ana] = whoRows(input({ releases: false, out: new Map(), picked: new Set() }));
    expect(ana).toMatchObject({ on: true, checked: true, fixed: true });
  });
});

describe("Select all", () => {
  test("checks everyone it can reach, counts them, and clears them again", () => {
    const rows = whoRows(input());
    expect(whoAll(rows)).toEqual({ checked: "indeterminate", count: 1, total: 3, free: true });
    const every = whoRows(input({ picked: whoSetAll(rows, rows, true) }));
    expect(whoAll(every)).toEqual({ checked: true, count: 3, total: 3, free: true });
    expect(whoChanges(every)).toEqual({ added: ["bia", "caio"], removed: [] });
    const nobody = whoRows(input({ picked: whoSetAll(every, every, false) }));
    expect(whoAll(nobody)).toMatchObject({ checked: false, count: 0 });
    expect(whoChanges(nobody)).toEqual({ added: [], removed: ["ana"] });
  });

  test("while searching it reaches only the rows shown", () => {
    const rows = whoRows(input());
    const found = rows.filter((r) => r.agent.id === "caio");
    expect([...whoSetAll(rows, found, true)].sort()).toEqual(["ana", "caio"]);
  });
});

test("the setup of an account keeps its computer, a default key is the workspace's, and only the AI changes", () => {
  const only = { accountOnly: true as const };
  const account = { id: "acct", kind: "codex", machineId: "m1" } as AiHubAccount;
  expect(whoSetup({ account })).toEqual({ brain: "codex", model: null, machineId: "m1", account: "acct", ...only });
  const key = { id: "k1", provider: "anthropic", isDefault: true } as AiHubKey;
  expect(whoSetup({ key })).toEqual({ brain: "model", model: "auto", key: null, ...only });
  expect(whoSetup({ key: { ...key, isDefault: false } })).toMatchObject({ key: "k1", ...only });
});

test("an agent's line: nothing while it stays, where it goes, why it can't, or what it thinks with now", () => {
  const lines = (over: Partial<WhoInput>) =>
    Object.fromEntries(whoRows(input(over)).map((r) => [r.agent.id, whoLine(t, r, { now: "now" })]));
  expect(lines({})).toEqual({
    ana: "",
    bia: "now",
    caio: "now",
    davi: 'agentPage.work.brain.copy.reasons.other_computer {"computer":"Mac"}',
  });
  expect(lines({ picked: new Set() }).ana).toBe("aiHub.detail.movesApi");
  const left = new Map([["ana", { ...moves("ana"), to: { kind: "none" as const } }]]);
  expect(lines({ picked: new Set(), out: left }).ana).toBe("aiFlow.none");
  expect(lines({ out: new Map([["ana", { agentId: "ana", status: "skipped", reason: "not_allowed" }]]) }).ana).toBe(
    "aiHub.detail.cantMove",
  );
});

test("the team's right hand says whose choice it is: the viewer's on an account, everyone's with none on a key", () => {
  const hand = agent("lodi", { builtin: "right_hand" });
  const into = new Map([["lodi", takes("lodi")]]);
  const [row] = whoRows(input({ agents: [hand], on: new Set(), into, out: new Map() }));
  if (!row) throw new Error("no row");
  const on = { ...row, on: true, checked: true };
  // Checked says it uses it; whose it is stays in words.
  for (const r of [row, on]) {
    expect(whoLine(t, r, { now: "now", hand: "mine" })).toBe("aiFlow.onlyYou");
    expect(whoLine(t, r, { now: "now", hand: "rest" })).toBe("aiFlow.onKey");
  }
  const off = { ...on, checked: false };
  expect(whoLine(t, off, { now: "now", hand: "mine" })).toBe("aiHub.detail.leaves");
  // With none chosen for it, it thinks with the person's own AI, whichever: it is never left without one.
  const none = { agentId: "lodi", status: "moved" as const, to: { kind: "none" as const } };
  expect(whoLine(t, { ...off, out: none }, { now: "now", hand: "mine" })).toBe("aiFlow.yours");
  // So the only AI there is keeps it, and says why. Someone else's say on it is another reason.
  const stays = { ...on, fixed: true, out: { agentId: "lodi", status: "skipped" as const } };
  expect(whoLine(t, stays, { now: "now", hand: "mine" })).toBe("aiFlow.onlyAi");
  expect(whoLine(t, stays, { now: "now" })).toBe("aiHub.detail.cantMove");
  // The workspace's AI for it on this account: any agent's line.
  expect(whoLine(t, on, { now: "now" })).toBe("");
  // Checked for good: its check can't say why it takes no press.
  expect(whoLine(t, { ...on, fixed: true }, { now: "now" })).toBe("aiFlow.uses");
});

test("the button says what it saves, and saving says what it did", () => {
  expect(whoAction(t, { added: [], removed: [] })).toBe("common.save");
  expect(whoAction(t, { added: ["bia", "caio"], removed: [] })).toBe('agentPage.work.brain.copy.use {"count":2}');
  expect(whoAction(t, { added: ["bia"], removed: ["ana"] })).toBe('aiHub.detail.saveChanges {"count":2}');
  const said = { missed: 0, removed: [], name: "Trabalho" };
  expect(whoSaid(t, { ...said, changed: 2 })).toEqual({
    done: 'agentPage.work.brain.copy.done {"count":2,"setup":"Trabalho"}',
    missed: null,
  });
  // One agent alone by its name, never "1 agente".
  expect(whoSaid(t, { ...said, changed: 1, one: "Bia" }).done).toBe(
    'aiAccounts.done.savedAgent {"agent":"Bia","label":"Trabalho"}',
  );
  expect(whoSaid(t, { ...said, changed: 1, removed: ["ana"] }).done).toBe('aiHub.detail.agentsSaved {"count":1}');
  expect(whoSaid(t, { ...said, changed: 0, missed: 1 })).toEqual({
    done: null,
    missed: 'agentPage.work.brain.copy.missed {"count":1}',
  });
});

test("an agent's AI by name: its account, a key with its maker, or none", () => {
  const plan = agent("a", { brain: { kind: "claude_code", model: null, account: "Trabalho" } });
  expect(agentAi(t, null, plan, { idle: false })).toMatchObject({ mark: "claude", name: "Trabalho" });
  const key = { id: "k", provider: "openai", label: "Time", usedBy: [{ id: "a", name: "a" }] } as AiHubKey;
  const hub = { accounts: [], keys: [key], order: [], keyFallback: false, canManageKeys: true, canConfigure: true };
  expect(agentAi(t, hub, agent("a"), { idle: false })).toMatchObject({ mark: "openai", text: "OpenAI · Time", key });
  // A workspace's own endpoint goes by its name alone.
  const own = { ...key, provider: "custom", label: "Gateway" };
  expect(agentAi(t, { ...hub, keys: [own] }, agent("a"), { idle: false }).text).toBe("Gateway");
  expect(agentAi(t, hub, agent("a"), { idle: true })).toEqual({
    mark: null,
    name: "aiFlow.none",
    text: "aiFlow.none",
    none: true,
  });
});

test("the team's right hand by what it thinks with for the viewer: their own AI, else the workspace's", () => {
  const mine = { id: "acct", kind: "codex", label: "Pessoal", named: true, provider: null } as unknown as AiHubAccount;
  const hub = { accounts: [mine], keys: [], order: [], keyFallback: false, canManageKeys: true, canConfigure: true };
  const view = (over: Partial<AgentBrain>) => ({ brain: "model", account: null, ...over }) as AgentBrain;
  const key = { provider: "openai", label: "Time" };
  const shared = { brain: "model" as const, ownerId: null, servesYou: true, key };
  expect(handAi(t, hub, view({ brain: "codex", account: "acct", workspaceAi: shared }))).toMatchObject({
    name: "Pessoal",
    account: mine,
  });
  expect(handAi(t, hub, view({ workspaceAi: shared }))).toMatchObject({ mark: "openai", text: "OpenAI · Time" });
  const plan = { brain: "claude_code" as const, ownerId: "u", servesYou: true };
  expect(handAi(t, hub, view({ workspaceAi: plan })).mark).toBe("claude");
  // Not known yet, or nothing answers them.
  for (const v of [undefined, view({ workspaceAi: { ...plan, servesYou: false } })])
    expect(handAi(t, hub, v)).toEqual({ mark: null, name: "aiFlow.yours", text: "aiFlow.yours" });
});

test("an account with no name goes by its maker in a sentence, and an agent on it reads so too", () => {
  const unnamed = {
    id: "acct",
    kind: "claude_code",
    label: "Claude 2",
    named: false,
    mine: true,
    email: null,
    keyHint: null,
    provider: null,
    usedByIds: ["a"],
  } as unknown as AiHubAccount;
  const maker = "aiAccounts.connect.claude_code";
  expect(whoName(t, { account: unnamed })).toEqual({ title: "aiAccounts.unnamed", inline: maker });
  const hub = { accounts: [unnamed], keys: [], order: [], keyFallback: false, canManageKeys: true, canConfigure: true };
  const plan = agent("a", { brain: { kind: "claude_code", model: null } });
  expect(agentAi(t, hub, plan, { idle: false }).name).toBe(maker);
  const mine = { ...unnamed, email: "ana@example.com" };
  expect(whoName(t, { account: mine })).toEqual({ title: "ana@example.com", inline: "ana@example.com" });
});

describe("whom they answer on a plan", () => {
  const plan = (mode: string, over: Partial<AiHubAccount> = {}) =>
    ({
      id: "acct_1",
      kind: "claude_code",
      provider: null,
      plan: "max",
      mine: true,
      permissions: { reply: { mode, userIds: [], roleIds: [] } },
      rights: { canReplyAll: true },
      ...over,
    }) as unknown as AiHubAccount;
  const mineOnly = [agent("ana", { ownerUserId: "me" })];
  const says = (account: AiHubAccount, o: { agents?: Agent[]; opened?: boolean } = {}) =>
    whoAnswers(t, { ai: { account }, agents: o.agents ?? mineOnly, meId: "me", opened: o.opened ?? false });

  test("a new account answers only its agents' owner, and opens to the team from the line", () => {
    expect(says(plan("owner"))).toMatchObject({
      on: false,
      line: "connectAi.team.audience.offAll",
      action: "connectAi.team.audience.share",
    });
    expect(says(plan("everyone"), { opened: true })).toMatchObject({
      on: true,
      line: "connectAi.team.audience.onAll",
      action: "connectAi.team.audience.unshare",
    });
  });

  test("someone else's agent among them: each one its own owner; the right hand counts for nobody", () => {
    const theirs = [...mineOnly, agent("bia", { ownerUserId: "bia-owner" })];
    expect(says(plan("owner"), { agents: theirs })?.line).toBe("aiFlow.eachOwner");
    const hand = [...mineOnly, agent("lodi", { ownerUserId: "admin", builtin: "right_hand" })];
    expect(says(plan("owner"), { agents: hand })?.line).toBe("connectAi.team.audience.offAll");
  });

  test("an account already set for more people says nothing", () => {
    expect(says(plan("everyone"))).toBeNull();
    expect(says(plan("people"))).toBeNull();
  });

  test("someone else's account, and a computer's own sign-in, only say it", () => {
    expect(says(plan("owner", { mine: false }))?.action).toBeNull();
    const own = whoAnswers(t, {
      ai: { own: { kind: "claude_code", plan: null, provider: null } },
      agents: mineOnly,
      meId: "me",
      opened: false,
    });
    expect(own).toMatchObject({ on: false, line: "connectAi.team.audience.offAll", action: null });
  });

  test("OpenCode's free models are nobody's subscription: no plan is named, nor the terms of one", () => {
    const free = whoAnswers(t, {
      ai: { own: { kind: "opencode", plan: null, provider: null } },
      agents: mineOnly,
      meId: "me",
      opened: false,
    });
    expect(free).toMatchObject({ on: false, line: "aiFlow.eachOwner", action: null, text: null });
  });
});

describe("OpenCode's free models before any agent uses them", () => {
  const computer = (over: Partial<AiComputer> = {}): AiComputer => ({
    machineId: "machine_1",
    name: "MacBook",
    online: true,
    mine: false,
    canAdd: true,
    keys: true,
    brains: { claude_code: true, codex: true, opencode: true },
    ...over,
  });

  test("a computer that runs them has them to use, on the account of nobody", () => {
    const own = freeModelsOn(computer());
    if (!own) throw new Error("not found");
    expect(whoSetup({ own })).toMatchObject({ brain: "opencode", account: null, machineId: "machine_1" });
    // On a computer nobody connected too, they read inside the question ("Quem usa os modelos grátis…?").
    expect(whoName(t, { own }).inline).toBe("connectAi.own.freeLower");
  });

  test("not where the program is missing, nor on a computer that takes no agent of the viewer's", () => {
    expect(freeModelsOn(computer({ brains: { claude_code: true, codex: true, opencode: false } }))).toBeNull();
    expect(freeModelsOn(computer({ canAdd: false }))).toBeNull();
    expect(freeModelsOn(undefined)).toBeNull();
  });
});
