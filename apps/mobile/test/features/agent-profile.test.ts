import { describe, expect, test } from "bun:test";
import type {
  AgentAccess,
  AgentActionTarget,
  AgentForYouItem,
  AgentStatusLine,
  Memory,
  PlanUsage,
} from "@agenteschat/client";
import { mailLossText, widenQuestion } from "@agenteschat/client/lib/audience";
import { planMeterText } from "@agenteschat/client/lib/plan-usage";
import { planLine } from "@agenteschat/ui/plan-state";
import {
  byPlaybook,
  canEditMemories,
  dayWord,
  didLines,
  freeAppsOf,
  freeSections,
  knownAboutMe,
  lineAsked,
  memoryOrigin,
  modelRow,
  plainRole,
  profileAiRows,
  profileFormats,
  statusCardShown,
  teamLines,
  usesOf,
  type WorkItem,
} from "../../src/features/agents/logic";
import { agent, translator } from "./fixtures";

const NOW = new Date(2026, 9, 17, 15, 0);
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

const work = (agentId: string, since: string): WorkItem => ({
  key: `r:${agentId}`,
  agentId,
  kind: "run",
  what: "pesquisando os preços",
  channelId: "c1",
  threadId: null,
  where: { kind: "channel", name: "produto" },
  missionId: null,
  plan: null,
  since,
  waiting: false,
  forAgentId: null,
  messageId: null,
});

describe("Agentes: esperando você, trabalhando, livres", () => {
  const agents = [
    agent({ id: "theo", name: "Theo" }),
    agent({ id: "nina", name: "Nina" }),
    agent({ id: "iris", name: "Iris" }),
  ];

  test("an agent waiting on you goes first with the exact request, once, and leaves the other sections", () => {
    const { waiting, working, free } = teamLines(
      agents,
      [work("theo", ago(0.5)), work("nina", ago(0.4))],
      [],
      [
        { id: "a1", agentId: "theo", title: "Merge PR #128", createdAt: ago(0.1) },
        { id: "a2", agentId: "theo", title: "Deploy", createdAt: ago(0.2) },
        { id: "a3", agentId: "ghost", title: "x", createdAt: ago(0.2) },
      ],
    );
    expect(waiting.map((l) => [l.agent.id, l.approval?.title, l.waitingCount, l.at])).toEqual([
      ["theo", "Merge PR #128", 2, ago(0.1)],
    ]);
    expect(working.map((l) => l.agent.id)).toEqual(["nina"]);
    expect(free.map((l) => l.agent.id)).toEqual(["iris"]);
  });

  test("at work where you don't read: under Trabalhando by its work for you, once, never over what waits on you", () => {
    const atWork = new Map([
      ["iris", ago(0.3)],
      ["nina", ago(2)],
      ["theo", ago(0.2)],
    ]);
    const { waiting, working, free } = teamLines(
      agents,
      [work("nina", ago(1))],
      [],
      [{ id: "a1", agentId: "theo", title: "Merge PR #128", createdAt: ago(0.1) }],
      new Map(),
      atWork,
    );
    expect(waiting.map((l) => l.agent.id)).toEqual(["theo"]);
    // Nina's own item first, as Início lists it; Iris by its work for you alone, with since when.
    expect(working.map((l) => [l.agent.id, l.work?.what ?? null, l.at])).toEqual([
      ["nina", "pesquisando os preços", ago(1)],
      ["iris", null, ago(0.3)],
    ]);
    expect(free).toEqual([]);
  });

  test("Livres by the workspace's groups: the ones in none first, then each group in its order; empty ones left out", () => {
    const team = [...agents, agent({ id: "zoe", name: "Zoe" }), agent({ id: "ana", name: "Ana" })];
    const { working, free } = teamLines(team, [work("nina", ago(1))], []);
    const groups = [
      { id: "g1", name: "Integrations", agentIds: ["zoe", "nina", "theo"] },
      { id: "g2", name: "Produto", agentIds: ["nina"] },
      { id: "g3", name: "Lumen | Gestão e Financeiro", agentIds: ["ana"] },
    ];
    const sections = freeSections(free, groups);
    expect(sections.map((s) => [s.group?.name ?? null, s.lines.map((l) => l.agent.id)])).toEqual([
      [null, ["iris"]],
      ["Integrations", ["zoe", "theo"]],
      ["Lumen | Gestão e Financeiro", ["ana"]],
    ]);
    // A working agent stays under "Trabalhando agora", out of its group's section.
    expect(working.map((l) => l.agent.id)).toEqual(["nina"]);
    // No groups: Livres alone, as before.
    expect(freeSections(free, []).map((s) => [s.group, s.lines.length])).toEqual([[null, free.length]]);
    // Pinned ("Fixar no topo", the web's pins): first in their own section, so a setor keeps every agent in it.
    const pinned = freeSections(free, groups, ["theo", "nina", "ana"]);
    expect(pinned.map((s) => [s.group?.name ?? null, s.lines.map((l) => l.agent.id), s.pinnedCount])).toEqual([
      [null, ["iris"], 0],
      ["Integrations", ["theo", "zoe"], 1],
      ["Lumen | Gestão e Financeiro", ["ana"], 1],
    ]);
  });
});

describe("Perfil: a função numa frase", () => {
  test("skips the prompt's self-introduction and keeps what follows the comma", () => {
    expect(plainRole("Você é o Theo, desenvolvedor do Time Lumen. Cuida do repositório.")).toBe(
      "Desenvolvedor do Time Lumen",
    );
    expect(plainRole("Você é a Nina.\nPesquisa mercado e concorrentes. Responda em português.")).toBe(
      "Pesquisa mercado e concorrentes",
    );
    expect(plainRole("You are Iris")).toBeNull();
  });

  test("what someone typed when creating it, plain, upper case first, short", () => {
    expect(plainRole("responder clientes no **e-mail** e me avisar quando algo for urgente")).toBe(
      "Responder clientes no e-mail e me avisar quando algo for urgente",
    );
    const long = plainRole(`cuida ${"de muitas coisas diferentes ".repeat(10)}`) ?? "";
    expect(long.length).toBeLessThanOrEqual(91);
    expect(long.endsWith("…")).toBe(true);
    expect(plainRole("")).toBeNull();
    expect(plainRole(undefined)).toBeNull();
  });
});

describe("Perfil: memórias", () => {
  const mem = (over: Partial<Memory> & { id: string }): Memory => ({
    agentId: "theo",
    kind: "preference",
    text: "Prefere publicar correções depois das 18h",
    source: "",
    uses: 0,
    lastUsedAt: null,
    pinned: false,
    archived: false,
    lowTrust: false,
    verified: true,
    supersedes: null,
    editedByUserId: null,
    updatedAt: ago(1),
    ...over,
  });

  test("only the agent's owner or who reviews memory may change them", () => {
    const theo = { ownerUserId: "u1" };
    const member = { permissions: ["read", "post"] };
    const reviewer = { permissions: ["read", "review_memory"] };
    expect(canEditMemories(theo, { id: "u1", org: member })).toBe(true);
    expect(canEditMemories(theo, { id: "u2", org: reviewer })).toBe(true);
    expect(canEditMemories(theo, { id: "u2", org: member })).toBe(false);
    expect(canEditMemories(theo, { id: "u2", org: undefined })).toBe(false);
    expect(canEditMemories({ ownerUserId: null }, { id: "u2", org: member })).toBe(false);
    expect(canEditMemories(theo, { id: null, org: reviewer })).toBe(false);
  });

  test("where it came from: said in your DM, in a channel, written by you, or learned", () => {
    const at = ago(2);
    expect(
      memoryOrigin(mem({ id: "1", from: { messageId: "m", channelId: "d", threadId: null, dm: true, at } }), "u1"),
    ).toEqual({ kind: "saidDm", at });
    expect(
      memoryOrigin(
        mem({
          id: "2",
          origin: { by: "agent", name: null, channel: "produto", at: ago(30) },
          from: { messageId: "m", channelId: "c", threadId: null, dm: false, at },
        }),
        "u1",
      ),
    ).toEqual({ kind: "saidChannel", channel: "produto", at });
    expect(
      memoryOrigin(
        mem({ id: "3", editedByUserId: "u1", origin: { by: "person", name: "W", channel: null, at } }),
        "u1",
      ),
    ).toEqual({ kind: "wrote", at });
    expect(memoryOrigin(mem({ id: "4", origin: { by: "agent", name: null, channel: null, at } }), "u1")).toEqual({
      kind: "learned",
      at,
    });
  });

  test("active ones, pinned first, then the newest", () => {
    const list = knownAboutMe([
      mem({ id: "old", updatedAt: ago(30) }),
      mem({ id: "gone", archived: true }),
      mem({ id: "new", updatedAt: ago(1) }),
      mem({ id: "pin", pinned: true, updatedAt: ago(90) }),
    ]);
    expect(list.map((m) => m.id)).toEqual(["pin", "new", "old"]);
    expect(knownAboutMe(undefined)).toEqual([]);
  });

  test("its playbook apart from what matters to people, in the same order", () => {
    const { people, playbook } = byPlaybook([
      mem({ id: "pref" }),
      mem({ id: "howto", playbook: true }),
      mem({ id: "fact", playbook: false }),
      mem({ id: "lesson", playbook: true }),
    ]);
    expect(people.map((m) => m.id)).toEqual(["pref", "fact"]);
    expect(playbook.map((m) => m.id)).toEqual(["howto", "lesson"]);
  });

  test("today, yesterday or the date", () => {
    expect(dayWord(ago(1), NOW)).toEqual({ kind: "today" });
    expect(dayWord(ago(24), NOW)).toEqual({ kind: "yesterday" });
    expect(dayWord(ago(24 * 5), NOW)).toEqual({ kind: "date", iso: ago(24 * 5) });
  });
});

describe("Perfil: o que fez por você", () => {
  const action = (kind: string, target: AgentActionTarget, params: Record<string, unknown> = {}) =>
    ({
      type: "action",
      at: ago(1),
      channelId: "c1",
      action: {
        id: `x-${kind}`,
        kind,
        agentId: "theo",
        messageId: "m1",
        requestedByUserId: "u1",
        target,
        params,
        createdAt: ago(1),
        undoableUntil: ago(0.9),
        undoneAt: null,
        undoneByUserId: null,
        redoneAt: null,
      },
    }) as AgentForYouItem;

  test("receipts in the third person, files and approvals, each opening its place", () => {
    const lines = didLines([
      action("issue.created", { type: "issue", id: "i1", number: 131, title: "Login no Safari 15" }),
      action("memory.saved", { type: "memory", id: "k1" }, { text: "x" }),
      action("thread.closed", { type: "thread", id: "t1", title: "Erro" }),
      {
        type: "file",
        at: ago(2),
        file: { id: "f1", kind: "document", title: "Erros da semana", channelId: "c1", threadId: null },
      },
      {
        type: "approval",
        at: ago(0.1),
        approval: {
          id: "a1",
          title: "Merge PR #128",
          status: "pending",
          channelId: "c1",
          threadId: "t1",
          waitingOnYou: true,
        },
      },
      {
        type: "approval",
        at: ago(3),
        approval: {
          id: "a2",
          title: "Deploy",
          status: "refused",
          channelId: "c1",
          threadId: "t1",
          waitingOnYou: false,
        },
      },
    ]);
    expect(lines.map((l) => [l.title.key, l.title.values, l.sub, l.href, l.waiting])).toEqual([
      ["action.issueCreated", { number: "131" }, { text: "Login no Safari 15" }, { kind: "issue", number: 131 }, false],
      ["action.threadClosed", { title: "Erro" }, null, { kind: "chat", channelId: "c1", threadId: "t1" }, false],
      ["file", { title: "Erros da semana" }, { key: "fileKind.document" }, { kind: "file", id: "f1" }, false],
      ["approval", { title: "Merge PR #128" }, { key: "waitingOnYou" }, { kind: "approval", id: "a1" }, true],
      ["approval", { title: "Deploy" }, { key: "youRefused" }, { kind: "approval", id: "a2" }, false],
    ]);
    expect(didLines(undefined)).toEqual([]);
  });
});

describe("Perfil: o que pode usar", () => {
  const tool = (scope: string, state: string, sensitive = false) => ({
    name: scope,
    label: scope,
    description: "",
    readOnly: scope.endsWith("read"),
    connectionId: "c1",
    scope,
    sensitive,
    state,
  });

  test("apps and areas with their level in plain words; whether an action still asks", () => {
    const access = {
      all: false,
      builtins: [
        { scope: "drive:read", label: "Ler o Drive", state: "granted", tools: [tool("drive:read", "granted")] },
        { scope: "drive:write", label: "Escrever", state: "granted", tools: [tool("drive:write", "granted")] },
        { scope: "issues:read", label: "Ler issues", state: "off", tools: [tool("issues:read", "off")] },
      ],
      connectors: [
        {
          connectionId: "c1",
          connector: "github",
          label: "GitHub",
          custom: false,
          state: "granted",
          scopes: [
            { scope: "github:repo.read", label: "Ler", state: "granted", tools: [tool("github:repo.read", "granted")] },
            {
              scope: "github:pr.merge",
              label: "Merge",
              state: "granted",
              tools: [tool("github:pr.merge", "granted", true)],
            },
          ],
        },
        {
          connectionId: "c2",
          connector: "sentry",
          label: "Sentry",
          custom: false,
          state: "off",
          scopes: [
            {
              scope: "sentry:issues.read",
              label: "Ler",
              state: "granted",
              tools: [tool("sentry:issues.read", "granted")],
            },
            { scope: "sentry:issues.write", label: "Mudar", state: "off", tools: [tool("sentry:issues.write", "off")] },
          ],
        },
      ],
    } as unknown as AgentAccess;
    const { lines, asks } = usesOf(access);
    expect(lines.map((l) => [l.label, l.level])).toEqual([
      [{ text: "GitHub" }, "write"],
      [{ text: "Sentry" }, "read"],
      [{ area: "drive" }, "write"],
    ]);
    expect(asks).toBe(true);
    expect(usesOf(access, "never").asks).toBe(false);
    expect(usesOf(null)).toEqual({ lines: [], asks: false });
    // Each line carries the levels its picker offers: an app with a read tool all three.
    expect(lines[0]?.levels).toEqual(["none", "read", "write"]);
  });

  // The workspace's apps: GitHub given, Linear and PostHog not yet (PostHog's one tool writes), the viewer's own Notion.
  const connector = (connectionId: string, label: string, scopes: [string, string][], ownerUserId?: string) => ({
    connectionId,
    connector: label.toLowerCase(),
    label,
    custom: false,
    state: "off",
    ...(ownerUserId ? { ownerUserId } : {}),
    scopes: scopes.map(([scope, state]) => ({
      scope,
      label: scope,
      state,
      tools: [{ ...tool(scope, state), connectionId }],
    })),
  });
  const workspace = {
    all: false,
    builtins: [],
    connectors: [
      connector("c9", "Notion", [["notion:pages.read", "off"]], "u-me"),
      connector("c1", "GitHub", [["github:repo.read", "granted"]]),
      connector("c2", "Linear", [
        ["linear:issues.read", "off"],
        ["linear:issues.write", "off"],
      ]),
      connector("c3", "PostHog", [["posthog:exec", "off"]]),
    ],
  } as unknown as AgentAccess;

  test("Add an app: the team's apps it doesn't use yet, then the viewer's own, each at its first level", () => {
    expect(freeAppsOf(workspace).map((a) => [a.name, a.first])).toEqual([
      ["Linear", "read"],
      ["PostHog", "write"],
      ["Notion", "read"],
    ]);
    expect(freeAppsOf(workspace)[0]).toMatchObject({ key: "connector:c2", connectionId: "c2" });
    expect(freeAppsOf(undefined)).toEqual([]);
  });

  test("a level picked in its row shows while it saves; No access keeps the row until the save is done", () => {
    const [github] = usesOf(workspace).lines;
    if (!github) throw new Error("GitHub is used");
    expect(github.level).toBe("read");
    expect(lineAsked(github, { "connector:c1": "write" }).level).toBe("write");
    expect(lineAsked(github, { "connector:c1": "none" })).toBe(github);
    expect(lineAsked(github, { "connector:c2": "write" })).toBe(github);
    expect(lineAsked(github, undefined)).toBe(github);
  });
});

describe("Perfil: o mês, com os limites do plano (ADR 0063 §5)", () => {
  const formats = profileFormats("pt-BR");
  const usage = (windows: PlanUsage["windows"]): PlanUsage => ({ windows, source: "probe", at: NOW.toISOString() });

  test("the compact line in the plan's words, tightest first; near the limit, when it renews; nothing unknown", async () => {
    const pt = planMeterText(await translator("pt-BR"), "pt-BR", NOW);
    const en = planMeterText(await translator("en"), "en", NOW);
    const both = usage([
      { kind: "five_hour", usedPercent: 12 },
      { kind: "seven_day", usedPercent: 40 },
    ]);
    expect(planLine(both, pt, NOW.getTime())?.line).toBe("semana 40% · 5h 12% usado");
    expect(planLine(both, en, NOW.getTime())?.line).toBe("week 40% · 5h 12% used");
    expect(planLine(both, pt, NOW.getTime())?.alert).toBeNull();
    const profile = profileAiRows(await translator("pt-BR"), formats, NOW.getTime(), {
      brain: { kind: "claude_code", model: "Sonnet", usage: both },
      fallback: "Claude",
      name: "Lia",
      month: null,
      unpriced: false,
    });
    expect(profile.usage.sub).toBe("semana 40% · 5h 12% usado");
    const soon = new Date(NOW.getTime() + 90 * 60_000).toISOString();
    expect(planLine(usage([{ kind: "five_hour", usedPercent: 92, resetsAt: soon }]), pt, NOW.getTime())?.alert).toBe(
      "Quase no limite · renova às 16:30",
    );
    expect(planLine(usage([]), pt, NOW.getTime())).toBeNull();
    // Refused before any window was known: no bar, only that it is at the limit.
    expect(planLine({ ...usage([]), limited: true }, pt, NOW.getTime())).toMatchObject({
      line: "",
      alert: "No limite",
    });
  });

  test("the account and usage each get the whole text column, with the API budget below the plan", async () => {
    const t = await translator("pt-BR");
    const account = "conta.equipe.de.pesquisa@example.com · Team";
    const brain = {
      kind: "claude_code" as const,
      model: "Sonnet",
      account,
      usage: usage([{ kind: "seven_day", usedPercent: 67 }]),
    };
    const input = { brain, fallback: "Claude", name: "Lia", unpriced: false };
    const rows = profileAiRows(t, formats, NOW.getTime(), {
      ...input,
      month: {
        budgetUsedPercent: 1.16,
        defaultBudgetUsd: 50,
        usage: { agentId: "a1", handle: "lia", costUsd: 0.58, calls: 1, inputTokens: 10, outputTokens: 4 },
      },
    });
    const wrapped = "conta.equipe.de.pesquisa@example.com · Team".replace(/[.@]/g, "$&\u200b");
    expect(rows.thinks).toEqual({ label: "Pensa com", labelLines: 0, sub: wrapped, subLines: 0 });
    expect(rows.usage).toMatchObject({ label: "Uso", subLines: 0 });
    expect(rows.usage.sub?.replaceAll("\u00a0", " ")).toBe("semana 67% usado\nUS$ 0,58 de US$ 50,00");
    expect(rows.usage).not.toHaveProperty("value");
    const planOnly = profileAiRows(t, formats, NOW.getTime(), { ...input, month: { budgetUsedPercent: 0 } });
    expect(planOnly.usage.sub).toBe("semana 67% usado");
    const waiting = profileAiRows(t, formats, NOW.getTime(), {
      ...input,
      brain: { kind: "claude_code", model: "Sonnet", account },
      month: null,
    });
    expect(waiting.thinks.sub).toBe(wrapped);
    expect(waiting.usage).not.toHaveProperty("sub");
  });

  test("a refused plan keeps its alert, the API shows only the budget this viewer can read", async () => {
    const t = await translator("pt-BR");
    const rows = profileAiRows(t, formats, NOW.getTime(), {
      brain: { kind: "codex", model: null, usage: { ...usage([]), limited: true } },
      fallback: "ChatGPT",
      month: null,
      name: "Lia",
      unpriced: false,
    });
    expect(rows.thinks.sub).toBe("ChatGPT");
    expect(rows.usage.sub).toBe("No limite");
    const api = profileAiRows(t, formats, NOW.getTime(), {
      brain: { kind: "model", model: null },
      fallback: "Claude Sonnet",
      month: { budgetUsedPercent: 0.5 },
      name: "Lia",
      unpriced: true,
    });
    expect(api.thinks.sub).toBe("Claude Sonnet");
    expect(api.usage.sub).toBe(`<1% do orçamento do mês\n${t("endpoint.budgetUnpriced")}`);
  });
});

describe("Perfil: agora, cada coisa uma vez", () => {
  const line = (by: AgentStatusLine["by"], kind: AgentStatusLine["kind"] = null) => ({ by, kind });
  const idle = { working: false, asking: false };

  test("its own words and out of office always; the server's work line only with no job row; a wait unless it is the request shown", () => {
    expect(statusCardShown(null, idle)).toBe(false);
    expect(statusCardShown(line("self"), { working: true, asking: true })).toBe(true);
    expect(statusCardShown(line("auto", "out_of_plan"), { working: true, asking: false })).toBe(true);
    expect(statusCardShown(line("auto", "coding"), { working: true, asking: false })).toBe(false);
    expect(statusCardShown(line("auto", "coding"), idle)).toBe(true);
    expect(statusCardShown(line("wait", "waiting_approval"), { working: false, asking: true })).toBe(false);
    expect(statusCardShown(line("wait", "waiting_approval"), idle)).toBe(true);
    expect(statusCardShown(line("wait", "waiting_plan"), { working: false, asking: true })).toBe(true);
  });
});

describe("an agent that doesn't answer me", () => {
  const kept = agent({ id: "ada", name: "Ada", canTalk: false });

  test("letting more people in asks first, naming whose mailboxes it would lose, each person once", async () => {
    const t = await translator("pt-BR");
    const box = (accountId: string, ownerName: string | null, address = `${accountId}@acme.com`) => ({
      accountId,
      address,
      ownerUserId: ownerName ? `u-${ownerName}` : null,
      ownerName,
    });
    expect(t("reach.mailLossTitle")).toBe("Tirar o acesso à caixa de e-mail?");
    expect(mailLossText(t, kept, [box("joao", "João"), box("vendas", "João"), box("bia", "Bia")])).toStartWith(
      "Ada tem acesso à caixa de e-mail de João e Bia. Com mais pessoas falando com ela,",
    );
    // Its connector left the workspace: the address names it.
    expect(mailLossText(t, { name: "Theo" }, [box("x", null, "suporte@acme.com")])).toStartWith(
      "Theo tem acesso à caixa de e-mail de suporte@acme.com. Com mais pessoas falando com ele,",
    );
  });

  test("on someone else's plan the one question names whose plan it uses and that they get an email, the mailboxes after", async () => {
    const t = await translator("pt-BR");
    const onPlan = { name: "Ada", brain: { kind: "codex" } as NonNullable<typeof kept.brain> };
    const box = { accountId: "joao", address: "joao@acme.com", ownerUserId: "u-joao", ownerName: "João" };
    expect(widenQuestion(t, onPlan, "João", [])).toEqual({
      title: "Usar o plano de João?",
      description:
        "As conversas com Ada vão usar o plano do ChatGPT de João e os limites dele. João vai receber um e-mail avisando.",
    });
    expect(widenQuestion(t, onPlan, "João", [box])?.description).toContain(
      "João vai receber um e-mail avisando. Ada tem acesso à caixa de e-mail de João.",
    );
    const screen = await Bun.file(new URL("../../src/features/chat/ReachLines.tsx", import.meta.url).pathname).text();
    expect(screen.match(/ask\(audience\)/g)).toHaveLength(2);
  });
});

describe("Perfil: the Modelo row says how it thinks on the value's line (#44)", () => {
  test("through the API: the model, then Pela API; on a plan: the plan's model, then the plan", async () => {
    const pt = await translator("pt-BR");
    expect(modelRow(pt, undefined, "Claude Sonnet 4.5")).toEqual({ value: "Claude Sonnet 4.5", valueNote: "Pela API" });
    expect(modelRow(pt, { kind: "model", model: null }, "Automático")).toEqual({
      value: "Automático",
      valueNote: "Pela API",
    });
    expect(modelRow(pt, { kind: "claude_code", model: "Sonnet" }, "Claude Sonnet 4.5")).toEqual({
      value: "Sonnet",
      valueNote: "Claude",
    });
    expect(modelRow(pt, { kind: "claude_code", model: "auto" }, "Claude Sonnet 4.5").value).toBe("Automático");
    // Automático through the API: the maker its models come from, then Automático.
    expect(modelRow(pt, { kind: "model", model: null, maker: "anthropic" }, "Automático")).toEqual({
      value: "Claude",
      valueNote: "Automático",
    });
    // The profile names Automático by its key's maker already (`apiModelName`): the note still says Automático.
    expect(modelRow(pt, { kind: "model", model: null, maker: "anthropic" }, "Claude").valueNote).toBe("Automático");
  });
});
