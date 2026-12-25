import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentAccess, AppNotification, Member, Proposal, SearchHit, WorkingRun } from "@agenteschat/client";
import { briefCounts, inboxBrief } from "@agenteschat/client/lib/inbox-brief";
import { inboxFilterKey, isHistoryFilter } from "@agenteschat/client/lib/notifications";
import { resources } from "@agenteschat/i18n";
import i18next from "i18next";
import {
  ACTIVITY_FILTERS,
  activityFilter,
  activitySections,
  dayGroupOf,
  emojisOf,
  improvementHistory,
  type SayWords,
  subtitleOf,
  waitingRowWords,
  whoOf,
} from "../../src/features/activity/logic";
import {
  agoOf,
  busyAgents,
  busyChannels,
  canUse,
  spendOf,
  teamLines,
  workingNow,
} from "../../src/features/agents/logic";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";
import { notificationHref, waitingHref } from "../../src/features/links/logic";
import {
  fold,
  type HitResults,
  hitResults,
  isEmpty,
  localResults,
  localSearchIndex,
  matches,
  nameRank,
  type Talk,
} from "../../src/features/search/logic";
import { withMobileKeys } from "../../src/i18n/merge";
import { agent, mission, notification, translator } from "./fixtures";

const NOW = new Date(2026, 9, 17, 15, 0);
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

/** Says coded words as the screen does, in pt-BR. */
async function sayer(): Promise<SayWords> {
  const i18n = i18next.createInstance();
  await i18n.init({
    lng: "pt-BR",
    resources: withMobileKeys(resources, { "pt-BR": featureKeysPtBR, en: featureKeysEn }),
    interpolation: { escapeValue: false },
  });
  const tt = i18n.t as unknown as (key: string, options?: Record<string, unknown>) => string;
  return (w, otherwise = "") => tt(w.key, { ...w.values, defaultValue: w.fallback ? tt(w.fallback) : otherwise });
}

describe("Atividade", () => {
  const items = [
    notification({ id: "approval", kind: "approval", waiting: true, updatedAt: ago(1) }),
    notification({ id: "question", kind: "agent_question", waiting: true, updatedAt: ago(3) }),
    notification({ id: "today", updatedAt: ago(1) }),
    notification({ id: "yesterday", updatedAt: ago(24) }),
    notification({ id: "week", updatedAt: ago(24 * 4) }),
    notification({ id: "old", updatedAt: ago(24 * 30) }),
    notification({ id: "done", updatedAt: ago(1), doneAt: ago(0.5) }),
    notification({ id: "snoozed", updatedAt: ago(1), snoozedUntil: new Date(NOW.getTime() + 3_600_000).toISOString() }),
  ];

  test("waiting on top (a question before an approval), the rest by day; done and snoozed leave", () => {
    const s = activitySections(items, "all", NOW);
    expect(s.waiting.map((n) => n.id)).toEqual(["question", "approval"]);
    expect(s.days.map(([g, list]) => [g, list.map((n) => n.id)])).toEqual([
      ["today", ["today"]],
      ["yesterday", ["yesterday"]],
      ["week", ["week"]],
      ["older", ["old"]],
    ]);
  });

  test("the summary counts open requests and today's updates without done, snoozed or legacy notices", async () => {
    const t = await translator("pt-BR");
    const old = notification({ id: "legacy", kind: "proposal_waiting", waiting: true });
    const { waiting, days } = activitySections([...items, old], "all", NOW);
    const brief = inboxBrief(waiting, days, 3, false);
    expect(briefCounts(t, brief)).toBe("2 coisas esperando você · 1 atualização");
    expect(brief.updates.map((n) => n.id)).toEqual(["today"]);
    expect(brief.first?.id).toBe("question");
    const question = notification({
      id: "q",
      waiting: true,
      kind: "agent_question",
      latest: { text: "Qual lista?" },
      source: { label: "#avisos" },
    });
    expect(waitingRowWords(t, question, "pt-BR", "Ada", "Qual lista?", null)).toEqual({
      title: "Qual lista?",
      sub: "Ada · #avisos",
      badge: "Resposta",
      label: "Qual lista?, Ada · #avisos, Resposta",
    });
  });

  test("a request and a question open on screens of their own; anything else opens where it happened", () => {
    const ask = notification({
      id: "n2",
      kind: "agent_question",
      waiting: true,
      source: { questionId: "q1", channelId: "c1" },
    });
    expect(waitingHref(ask)).toBe("/question/n2");
    expect(notificationHref(ask)).toBe("/chat/c1");
    expect(waitingHref({ ...ask, source: { channelId: "c1" } })).toBe("/chat/c1");
    expect(waitingHref({ ...ask, id: "bad/path" })).toBe("/chat/c1");
    const request = notification({ id: "n1", kind: "approval", waiting: true, source: { approvalId: "ap1" } });
    expect(waitingHref(request)).toBe("/approval/ap1");
    for (const route of ["(main)/question/[id].tsx", "approval/[id].tsx"])
      expect({ route, there: existsSync(join(import.meta.dir, "../../app/(app)", route)) }).toEqual({
        route,
        there: true,
      });
    // The question's screen answers with a suggestion's tap or the person's own words, then goes back to the inbox.
    const question = readFileSync(join(import.meta.dir, "../../src/features/activity/QuestionScreen.tsx"), "utf8");
    expect(question).toContain("onPress={() => answer(s, true)}");
    expect(question).toContain("onPress={() => answer(draft)}");
    expect(question).toMatch(/onSuccess: \(\) => \{[\s\S]*?goBack\(\);/);
  });

  test("every filter of the menu has its word; decided requests are their own list", async () => {
    expect([...ACTIVITY_FILTERS]).toEqual(["all", "waiting", "mentions", "unread", "requests", "proposals", "done"]);
    // Every filter has its word in both languages.
    for (const lng of ["pt-BR", "en"] as const) {
      const t = (await translator(lng)) as unknown as (key: string) => string;
      for (const f of ACTIVITY_FILTERS) {
        const key = inboxFilterKey(f);
        expect({ lng, key, said: t(key) !== key && t(key) !== "" }).toEqual({ lng, key, said: true });
      }
    }
    expect((await translator("en"))("notifications.filter.requests")).toBe("Decided requests");
    // A list of their own, of what was decided.
    expect(ACTIVITY_FILTERS.filter(isHistoryFilter)).toEqual(["requests", "proposals"]);
    // The notifications behind them stay where they were: the other filters sort them as before.
    expect(activitySections(items, "requests", NOW).waiting.map((n) => n.id)).toEqual(["question", "approval"]);
  });

  test("an improvements link selects the inbox filter and its history is newest activity first", async () => {
    expect(activityFilter("proposals")).toBe("proposals");
    expect(activityFilter("waiting")).toBe("waiting");
    expect(activityFilter("unknown")).toBe("all");
    expect(activityFilter(["proposals"])).toBe("all");
    expect((await translator("pt-BR"))(inboxFilterKey("proposals"))).toBe("Melhorias dos agentes");
    const known: Partial<Proposal>[] = [
      { id: "pending", createdAt: ago(3) },
      { id: "stale", stale: true, createdAt: ago(2) },
      { id: "reviewed", createdAt: ago(24), decidedAt: ago(2) },
      { id: "undone", createdAt: ago(48), decidedAt: ago(12), undoneAt: ago(1) },
    ];
    const rows = known as Proposal[];
    expect(improvementHistory(rows).map((p) => p.id)).toEqual(["undone", "reviewed", "pending"]);
    expect(rows[0]?.id).toBe("pending");
  });

  test("the waiting filter shows only what waits", () => {
    const s = activitySections(items, "waiting", NOW);
    expect(s.waiting).toHaveLength(2);
    expect(s.days).toEqual([]);
  });

  test("Concluídas: only what is done, by when it was marked done, waiting or not", () => {
    const done = [
      notification({ id: "asked", kind: "approval", waiting: true, updatedAt: ago(1), doneAt: ago(30) }),
      notification({ id: "recent", updatedAt: ago(24 * 9), doneAt: ago(2) }),
    ];
    const s = activitySections([...items, ...done], "done", NOW);
    expect(s.waiting).toEqual([]);
    expect(s.days.map(([g, list]) => [g, list.map((n) => n.id)])).toEqual([
      ["today", ["done", "recent"]],
      ["yesterday", ["asked"]],
    ]);
  });

  test("day groups in local time", () => {
    expect(dayGroupOf(ago(2), NOW)).toBe("today");
    expect(dayGroupOf(ago(20), NOW)).toBe("yesterday");
  });

  test("who did it: up to two names and how many more", () => {
    const names: Record<string, string> = { u1: "Theo", u2: "Ana", u3: "Luíza", u4: "" };
    const nameOf = (a: { id: string }) => names[a.id] ?? "";
    expect(whoOf([{ type: "agent", id: "u1" }], nameOf)).toEqual({ first: "Theo", second: null, more: 0, total: 1 });
    expect(
      whoOf(
        [
          { type: "agent", id: "u1" },
          { type: "user", id: "u2" },
          { type: "user", id: "u3" },
          { type: "user", id: "u4" },
        ],
        nameOf,
      ),
    ).toEqual({ first: "Theo", second: "Ana", more: 1, total: 3 });
  });

  test("the line under the title", async () => {
    const say = await sayer();
    expect(
      subtitleOf(
        notification({ id: "r", kind: "reaction", latest: { quote: "a campanha bateu a meta", emojis: ["🎉"] } }),
        say,
      ),
    ).toBe("a campanha bateu a meta");
    expect(subtitleOf(notification({ id: "a", kind: "approval", latest: { title: "Publicar o ajuste" } }), say)).toBe(
      "Publicar o ajuste",
    );
    expect(emojisOf(notification({ id: "r", kind: "reaction", latest: { emojis: ["🎉", "👏"] } }))).toEqual([
      "🎉",
      "👏",
    ]);
  });

  test("a routine's trouble in the person's words, never the server's English", async () => {
    const say = await sayer();
    const routine = (kind: AppNotification["kind"], latest: AppNotification["latest"]) =>
      subtitleOf(notification({ id: kind, kind, source: { routineId: "rt1", label: "Sentry diário" }, latest }), say);
    expect(routine("routine_failed", { title: "Sentry diário", reason: "budget_exceeded" })).toBe(
      "O orçamento do mês acabou",
    );
    expect(routine("routine_failed", { title: "Sentry diário", reason: "creator_no_access" })).toBe(
      "Não pôde contar: quem criou não pode mais escrever ali",
    );
    // A code the app doesn't know, or none: the plain failure.
    expect(routine("routine_failed", { title: "Sentry diário", reason: "brand_new" })).toBe("Não deu certo");
    expect(routine("routine_failed", { title: "Sentry diário", text: "It failed several times" })).toBe(
      "Não deu certo",
    );
    expect(routine("routine_paused", { title: "Sentry diário", reason: "agent_not_in_channel" })).toBe(
      "Pausada: o agente não está mais no canal",
    );
  });

  test("an approval asked while nobody watched says who asked before the agent's why", async () => {
    const say = await sayer();
    const approval = (origin: AppNotification["latest"]["origin"]) =>
      subtitleOf(
        notification({
          id: "a",
          kind: "approval",
          waiting: true,
          latest: { title: "Fazer merge do PR #42", text: "Os testes passaram e a correção é pequena.", origin },
        }),
        say,
      );
    expect(approval({ kind: "routine", routineId: "rt1", routineName: "Revisar PRs" })).toBe(
      "Pedido pela rotina «Revisar PRs» enquanto ninguém acompanhava · Os testes passaram e a correção é pequena.",
    );
    expect(approval({ kind: "unattended" })).toBe(
      "Pedido enquanto ninguém acompanhava · Os testes passaram e a correção é pequena.",
    );
    // A person was there: only the agent's why, never the server's title.
    expect(approval(undefined)).toBe("Os testes passaram e a correção é pequena.");
  });
});

describe("who is working", () => {
  const run = (
    runId: string,
    agentId: string,
    status: WorkingRun["status"],
    threadId: string | null,
    createdAt = ago(1),
    over: Partial<WorkingRun> = {},
  ): WorkingRun => ({
    runId,
    agentId,
    status,
    threadId,
    channelId: "c1",
    channelKind: "channel",
    channelName: "vendas",
    label: "Cruzando as vendas",
    startedAt: null,
    createdAt,
    ...over,
  });

  test("active missions first, then runs in progress (newest first, one per agent and conversation)", () => {
    const work = workingNow(
      [
        run("r1", "nina", "running", "t9"),
        run("r2", "nina", "queued", "t9", ago(2)),
        run("r3", "dev", "running", "t1"),
        run("r5", "theo", "waiting_approval", null, ago(3), { channelId: "d1", channelKind: "dm", channelName: null }),
      ],
      [mission({ id: "m1", agentId: "dev", threadId: "t1" }), mission({ id: "m2", status: "paused", agentId: "iris" })],
    );
    expect(work.map((w) => w.key)).toEqual(["m:m1", "r:r1", "r:r5"]);
    expect([...busyAgents(work)]).toEqual(["dev", "nina", "theo"]);
  });

  test("a run stopped on a person is marked waiting (it isn't counted as working)", () => {
    const work = workingNow(
      [
        run("r1", "nina", "running", "t9"),
        run("r5", "theo", "waiting_approval", null, ago(3), { channelId: "d1", channelKind: "dm", channelName: null }),
        run("r6", "lisa", "waiting_input", null, ago(4), { channelId: "d2", channelKind: "dm", channelName: null }),
      ],
      [mission({ id: "m1", agentId: "dev", threadId: "t1" })],
    );
    expect(work.map((w) => [w.key, w.waiting])).toEqual([
      ["m:m1", false],
      ["r:r1", false],
      ["r:r5", true],
      ["r:r6", true],
    ]);
  });

  test("a routine's background run is never working (no row, the DM doesn't say trabalhando)", () => {
    const work = workingNow(
      [
        run("bg", "nina", "running", null, ago(1), { channelId: "d1", channelKind: "dm", background: true }),
        run("r1", "dev", "running", "t1"),
      ],
      [],
    );
    expect(work.map((w) => w.key)).toEqual(["r:r1"]);
    expect([...busyChannels(work)]).toEqual(["c1"]);
  });

  test("a run says what it works on, else where it is", () => {
    const [labeled, bare, dm] = workingNow(
      [
        run("r1", "nina", "running", "t9", ago(1)),
        run("r2", "dev", "running", null, ago(2), { label: "  " }),
        run("r3", "theo", "running", null, ago(3), {
          channelId: "d1",
          channelKind: "dm",
          channelName: null,
          label: null,
        }),
      ],
      [],
    );
    expect(labeled).toMatchObject({
      what: "Cruzando as vendas",
      threadId: "t9",
      where: { kind: "channel", name: "vendas" },
    });
    expect(bare).toMatchObject({ what: null, threadId: null, where: { kind: "channel", name: "vendas" } });
    expect(dm).toMatchObject({ what: null, channelId: "d1", where: { kind: "dm", name: null } });
  });

  test("since when: the run's start, else when it was queued; a mission's start, else its creation", () => {
    const [m, started, queued] = workingNow(
      [run("r1", "nina", "running", "t9", ago(5), { startedAt: ago(1) }), run("r2", "theo", "queued", null, ago(2))],
      [mission({ id: "m1", agentId: "dev", threadId: "t1", startedAt: null, createdAt: ago(3) })],
    );
    expect(m?.since).toBe(ago(3));
    expect(started?.since).toBe(ago(1));
    expect(queued?.since).toBe(ago(2));
  });

  test("Agentes: working ones with since when, then free ones by their last conversation, then by name", () => {
    const agents = [
      agent({ id: "bento", name: "Bento" }),
      agent({ id: "nina", name: "Nina" }),
      agent({ id: "iris", name: "Iris" }),
      agent({ id: "ana", name: "Ana" }),
      agent({ id: "theo", name: "Theo" }),
    ];
    const work = workingNow([run("r1", "theo", "running", "t9", ago(0.1)), run("r2", "ghost", "running", "t2")], []);
    const dm = (id: string, hours: number | null, body = "**Pronto**, mandei.") => ({
      with: { type: "agent" as const, id, name: id, handle: id },
      lastMessage: hours === null ? null : { id: `m-${id}`, body, createdAt: ago(hours), authorType: "agent" },
    });
    const { working, free } = teamLines(agents, work, [
      dm("nina", 5),
      dm("iris", 1),
      dm("theo", 0.5),
      dm("ana", null),
      { ...dm("x", 1), with: { type: "person" as const, id: "bento", name: "B", handle: null } },
    ]);
    expect(working.map((l) => [l.agent.id, l.at])).toEqual([["theo", ago(0.1)]]);
    expect(free.map((l) => [l.agent.id, l.at, l.preview])).toEqual([
      ["iris", ago(1), "Pronto, mandei."],
      ["nina", ago(5), "Pronto, mandei."],
      ["ana", null, null],
      ["bento", null, null],
    ]);
  });

  test("how long ago, in the largest whole unit", () => {
    const now = NOW.getTime();
    expect(agoOf(ago(0.001), now)).toEqual({ unit: "now" });
    expect(agoOf(new Date(now + 60_000).toISOString(), now)).toEqual({ unit: "now" });
    expect(agoOf(ago(4 / 60), now)).toEqual({ unit: "minutes", count: 4 });
    expect(agoOf(ago(2.5), now)).toEqual({ unit: "hours", count: 2 });
    expect(agoOf(ago(50), now)).toEqual({ unit: "days", count: 2 });
  });

  test("this month: money only when the API shows it, else the share of the budget", () => {
    expect(
      spendOf({
        budgetUsedPercent: 25,
        monthlyBudgetUsd: 50,
        usage: { agentId: "a", handle: "a", calls: 1, inputTokens: 1, outputTokens: 1, costUsd: 12.4 },
      }),
    ).toEqual({
      kind: "money",
      spentUsd: 12.4,
      budgetUsd: 50,
      fraction: 12.4 / 50,
    });
    const part = spendOf({ budgetUsedPercent: 41.6 });
    // As the server says it: the screen formats it ("42%", "<1%"), never rounding a little down to 0%.
    expect(part).toMatchObject({ kind: "percent", percent: 41.6 });
    expect(spendOf({ budgetUsedPercent: 0.3 })).toMatchObject({ kind: "percent", percent: 0.3 });
    expect(part.fraction).toBeCloseTo(0.416);
    expect(spendOf({ budgetUsedPercent: 140, usage: null })).toMatchObject({ kind: "percent", fraction: 1 });
  });

  test("what it may use: apps and built-in groups that are on", () => {
    const access = {
      all: false,
      builtins: [
        { scope: "drive", label: "Drive", state: "granted", tools: [] },
        { scope: "issues", label: "Issues", state: "off", tools: [] },
      ],
      connectors: [
        { connectionId: "c1", connector: "github", label: "GitHub", custom: false, state: "inherited", scopes: [] },
        { connectionId: "c2", connector: "stripe", label: "Stripe", custom: false, state: "off", scopes: [] },
      ],
    } as unknown as AgentAccess;
    expect(canUse(access).map((x) => x.label)).toEqual(["GitHub", "Drive"]);
    expect(canUse(null)).toEqual([]);
  });
});

describe("Busca", () => {
  test("accents and case don't matter", () => {
    expect(fold("Ação")).toBe("acao");
    expect(fold("  ACAO  ")).toBe("acao");
    expect(fold(" Ac\u0327a\u0303o ")).toBe("acao");
    expect(fold("東京")).toBe("東京");
    expect(matches("acao", "Nova Ação")).toBe(true);
    expect(matches("", "x")).toBe(true);
  });

  const actionLabels = { newConversation: "Nova conversa", newTask: "Pedir uma tarefa", newAgent: "Criar agente" };
  /** What the words find among `talks`, the agents and the people, by the names their rows say. */
  const find = (q: string, over: Partial<Parameters<typeof localSearchIndex>[0]> = {}, talks: Talk[] = []) => {
    const found = localResults(q, localSearchIndex({ actionLabels, agents: [], ...over }), talks);
    return {
      ...found,
      conversations: found.conversations.map(({ row, by }) => [row.kind === "channel" ? row.name : row.with.name, by]),
      agents: found.agents.map((a) => a.id),
      people: found.people.map((p) => p.userId),
    };
  };
  const member = (userId: string, name: string, handle = `m${userId}`) =>
    ({ userId, name, handle, email: `${handle}@example.com`, image: null, role: "member" }) as Member;
  const channel = (name: string, topic = ""): Talk => ({
    kind: "channel",
    key: `c:${name}`,
    channelId: name,
    name,
    topic,
    groupId: null,
    last: null,
    at: null,
    unread: 0,
    mentions: 0,
  });
  const dm = (type: "agent" | "person", id: string, name: string, handle: string | null = null): Talk => ({
    kind: "dm",
    key: `d:${id}`,
    channelId: `dm-${id}`,
    with: { type, id, name, handle },
    last: null,
    at: null,
    unread: 0,
    working: false,
  });

  test("a name that starts with the words, then one with a word that does, then one that has them inside", () => {
    expect(nameRank("entregas", "entr")).toBe(0);
    expect(nameRank("time-de-entregas", "entr")).toBe(1);
    expect(nameRank("bia.lopes", "lop")).toBe(1);
    // Inside first, at a word's start later: the start counts.
    expect(nameRank("reentrega entrega", "entr")).toBe(1);
    expect(nameRank("reentrega", "entr")).toBe(2);
    expect(nameRank("vendas", "entr")).toBeNull();
    // One letter alone is in almost every name, except where a letter is a word.
    expect(nameRank("bia lopes", "e")).toBeNull();
    expect(nameRank("estoque", "e")).toBe(0);
    expect(nameRank("bia estevam", "e")).toBe(1);
    expect(nameRank("中東", "東")).toBe(2);
  });

  test("my conversations come first by name, then by what else they say of themselves, which their row says", () => {
    const talks = [
      channel("geral", "Avisos e entregas da semana"),
      dm("agent", "ada", "Ada"),
      channel("time-de-entregas"),
      dm("person", "9", "Otto", "entrega"),
      channel("entregas"),
      channel("vendas"),
    ];
    const agents = [agent({ id: "ada", name: "Ada", role: "Entregas" })];
    expect(find("entr", { agents }, talks).conversations).toEqual([
      ["entregas", null],
      ["time-de-entregas", null],
      ["Ada", "Entregas"],
      ["geral", "Avisos e entregas da semana"],
      ["Otto", "@entrega"],
    ]);
    // Among equals, the lists' own order: the latest first.
    expect(find("e", { agents }, talks).conversations.map(([name]) => name)).toEqual([
      "entregas",
      "time-de-entregas",
      "Ada",
      "geral",
      "Otto",
    ]);
  });

  test("an agent and a person whose conversation is there aren't listed again, unless the row opens something else", () => {
    const agents = [
      agent({ id: "1", name: "Íris Um" }),
      agent({ id: "2", name: "Íris Dois" }),
      agent({ id: "3", name: "Íris Três" }),
    ];
    const people = [member("0", "Íris Eu"), member("8", "Íris Prado"), member("9", "Íris Alves")];
    const talks = [dm("agent", "1", "Íris Um"), dm("agent", "2", "Íris Dois"), dm("person", "8", "Íris Prado")];
    const found = find("IRIS ", { agents, people, meId: "0", opensDm: (a) => a.id !== "2" }, talks);
    expect(found.conversations.map(([name]) => name)).toEqual(["Íris Um", "Íris Dois", "Íris Prado"]);
    // The second's row opens its page: I can't write to it.
    expect(found.agents).toEqual(["2", "3"]);
    expect(found.people).toEqual(["9"]);
  });

  test("eight rows of a group at most, the best of the whole directory, people by name", () => {
    const people = Array.from({ length: 26 }, (_, i) => member(String(i), `Rui ${String.fromCharCode(90 - i)}`));
    people.push(member("ana", "Ana Rui"), member("rui", "Rui"));
    expect(find("rui", { people }).people).toEqual(["rui", "25", "24", "23", "22", "21", "20", "19"]);
    const agents = [
      ...Array.from({ length: 12 }, (_, i) => agent({ id: String(i), name: "Mara", role: "Revisão" })),
      agent({ id: "last", name: "Revisora" }),
    ];
    expect(find("revis", { agents }).agents).toEqual(["last", "0", "1", "2", "3", "4", "5", "6"]);
    expect(find("xyzq", { agents, people })).toMatchObject({ agents: [], people: [], conversations: [] });
  });

  test("changing the words searches every field again, whole words together", () => {
    const agents = [agent({ id: "last", name: "Aurora", handle: "revisao", role: "Operações" })];
    expect(find("OPERACOES", { agents }).agents).toEqual(["last"]);
    expect(find("revisão", { agents }).agents).toEqual(["last"]);
    expect(find("aurora revisao", { agents }).agents).toEqual([]);
  });

  test("an action answers only to the start of one of its words, never to a letter inside them", () => {
    expect(find("nova").actions).toEqual(["newConversation"]);
    expect(find("conv").actions).toEqual(["newConversation"]);
    expect(find("ag").actions).toEqual(["newAgent"]);
    expect(find("e").actions).toEqual([]);
    expect(find("efa").actions).toEqual([]);
    expect(find("").actions).toEqual(["newConversation", "newTask", "newAgent"]);
  });

  test("the server's hits: a message that opens a conversation, a file, a team's action where it happened (ADR 0064)", () => {
    const hit = (kind: SearchHit["kind"], sourceId: string, channelIds: string[] = ["c"]) =>
      ({ kind, sourceId, channelIds, title: "", snippet: "nova versão", score: 1, createdAt: "" }) as SearchHit;
    const hits = [
      hit("message", "m1"),
      hit("message", "m2", []),
      hit("issue", "i1"),
      hit("file", "f1", []),
      hit("action", "a1"),
      hit("action", "a2", []),
    ];
    const ids = (r: HitResults) => [r.messages, r.files, r.team].map((group) => group.map((h) => h.sourceId));
    expect(ids(hitResults("nova", hits))).toEqual([["m1"], ["f1"], ["a1"]]);
    // No words: no hits at all, whatever the API still holds.
    expect(ids(hitResults(" ", hits))).toEqual([[], [], []]);
  });

  test("empty is every group with nothing", () => {
    const none = {
      ...localResults("xyzq", localSearchIndex({ actionLabels, agents: [] }), []),
      ...hitResults("xyzq", []),
    };
    expect(isEmpty(none)).toBe(true);
    expect(isEmpty({ ...none, actions: ["newTask"] })).toBe(false);
  });
});
