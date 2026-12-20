import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentAccess, AppNotification, Member, Proposal, WorkingRun } from "@agenteschat/client";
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
  filterResults,
  fold,
  isEmpty,
  localResults,
  localSearchIndex,
  matches,
  searchCounts,
  searchResults,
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
    expect(briefCounts(t, brief)).toBe("2 pendências · 1 atualização");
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

  test("what waits is rows of the list: who asks, when it came, what and where; nothing is decided on them", () => {
    const screen = readFileSync(join(import.meta.dir, "../../src/features/activity/ActivityScreen.tsx"), "utf8");
    const start = screen.indexOf("function WaitingRow(");
    const end = screen.indexOf("function DecidedRequests(");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const row = screen.slice(start, end);
    // ADR 0218 §6. Decisions stay on the opened item.
    expect(row).toContain("<ListRow");
    expect(row).toContain("title={words.title}");
    expect(row).toContain('[wants?.action, onCard > 1 ? t("approval.all.waitingCount", { count: onCard }) : null]');
    expect(row).toContain("sub={words.sub || null}");
    // When it came, never the time left (ADR 0273): nothing counts down, nothing turns amber near the deadline.
    expect(row).toContain("time={when.short(asked)}");
    for (const gone of ["timeLeft(", "timeWaiting", "URGENT_MS"])
      expect([gone, screen.includes(gone)]).toEqual([gone, false]);
    // The row reads whole to a screen reader: who, what and where.
    expect(row).toContain("accessibilityLabel={words.label}");
    // No request is approved or refused from the list.
    for (const gone of ["<Button", "<HoldButton", "decision="])
      expect([gone, row.includes(gone)]).toEqual([gone, false]);
    for (const gone of ["ApproveHere", "WaitingCardView", "ApprovalSource", "useDecideApproval"])
      expect([gone, screen.includes(gone)]).toEqual([gone, false]);
    // A device's notice is decided on its own card, so it keeps it among the rows.
    expect(screen).toMatch(/isDeviceNotice\(n\.kind\) \? \([\s\S]*?<DeviceNoticeCard item=\{n\} first=\{i === 0\} \/>/);
    // How many wait is said once, on the section, not again in the filters' menu.
    expect(screen).toContain("count={waitingCount}");
    expect(screen).not.toContain("count: waitingCount");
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
    for (const route of ["(main,sheet)/question/[id].tsx", "approval/[id].tsx"])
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

  test("the filters are the bar's menu, with what acts on the whole list; decided requests are their own list", async () => {
    expect([...ACTIVITY_FILTERS]).toEqual(["all", "waiting", "mentions", "unread", "requests", "proposals", "done"]);
    const screen = readFileSync(join(import.meta.dir, "../../src/features/activity/ActivityScreen.tsx"), "utf8");
    // One action in the bar: the system's menu on iOS, the app's sheet of the same items on Android. No pills.
    expect(screen).toContain("...ACTIVITY_FILTERS.map((f) => ({");
    expect(screen).toContain("onPress: () => setFilter(f),");
    expect(screen).toMatch(/const filters: HeaderAction = \{[\s\S]*?menu,\s*onPress: \(\) =>\s*chooseAction\(/);
    expect(screen).toContain("const header = { ...tabHeader, actions: [filters, ...tabHeader.actions] };");
    expect(screen).not.toContain("<Filters");
    // "Mark all as read" and "Clear all" close the same menu.
    const menu = screen.slice(
      screen.indexOf("const menu: HeaderMenuItem[] = ["),
      screen.indexOf("const filters: HeaderAction"),
    );
    expect(menu).toContain('label: t("notifications.readAll"),');
    expect(menu).toContain("label: clearAll.label, onPress: clearAll.onPress");
    // Every filter has its word in both languages.
    for (const lng of ["pt-BR", "en"] as const) {
      const t = (await translator(lng)) as unknown as (key: string) => string;
      for (const f of ACTIVITY_FILTERS) {
        const key = inboxFilterKey(f);
        expect({ lng, key, said: t(key) !== key && t(key) !== "" }).toEqual({ lng, key, said: true });
      }
    }
    expect((await translator("en"))("notifications.filter.requests")).toBe("Decided requests");
    // The decided requests come from the approvals' list, newest first, each opening the request with how it ended.
    expect(ACTIVITY_FILTERS.filter(isHistoryFilter)).toEqual(["requests", "proposals"]);
    const decided = screen.slice(screen.indexOf("function DecidedRequests("), screen.indexOf("function AllClear("));
    expect(decided).toContain('.filter((a) => a.status !== "pending")');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the screen's own template, read as source text
    expect(decided).toContain("onPress={() => router.push(`/approval/${a.id}`)}");
    // How it ended, in one word after what it was (the request screen's status lines are whole sentences).
    expect(decided).toContain("t(`approvals.status.");
    expect(decided).not.toContain("mobile.approval.status");
    // The notifications behind them stay where they were: the other filters sort them as before.
    expect(activitySections(items, "requests", NOW).waiting.map((n) => n.id)).toEqual(["question", "approval"]);
  });

  test("an improvements link selects the inbox filter and its history is newest activity first", async () => {
    expect(activityFilter("proposals")).toBe("proposals");
    expect(activityFilter("waiting")).toBe("waiting");
    expect(activityFilter("unknown")).toBe("all");
    expect(activityFilter(["proposals"])).toBe("all");
    expect((await translator("pt-BR"))(inboxFilterKey("proposals"))).toBe("Melhorias dos agentes");
    const rows = [
      { id: "pending", createdAt: ago(3) },
      { id: "stale", stale: true, createdAt: ago(2) },
      { id: "reviewed", createdAt: ago(24), decidedAt: ago(2) },
      { id: "undone", createdAt: ago(48), decidedAt: ago(12), undoneAt: ago(1) },
    ] as Proposal[];
    expect(improvementHistory(rows).map((p) => p.id)).toEqual(["undone", "reviewed", "pending"]);
    expect(rows[0]?.id).toBe("pending");
  });

  test("the tab is the inbox, in name and in mark", () => {
    const keys = { "pt-BR": featureKeysPtBR, en: featureKeysEn };
    expect([keys["pt-BR"].activity.title, keys.en.activity.title]).toEqual(["Caixa de entrada", "Inbox"]);
    expect([keys["pt-BR"].tabs.activity, keys.en.tabs.activity]).toEqual(["Caixa", "Inbox"]);
    const tabs = readFileSync(join(import.meta.dir, "../../src/features/tabs/SystemTabBar.tsx"), "utf8");
    expect(tabs).toContain('sf: { default: "tray", selected: "tray.fill" },');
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

  test("the same directory answers each keystroke, with the first eight names and only distinct conversations", () => {
    const people = ["Aa", "Z", "Y", "X", "W", "V", "U", "T", "S", "R", "B", "B"].map<Member>((name, i) => ({
      name: `${name} Íris`,
      handle: `m${i}`,
      userId: String(i),
      email: `m${i}@example.com`,
      image: null,
      role: "member",
      joinedAt: "",
      timezone: "UTC",
    }));
    const index = localSearchIndex({
      actionLabels: { newConversation: "Conversa", newTask: "Tarefa", newAgent: "Agente" },
      people: people.values(),
      meId: "0",
      agents: Array.from({ length: 10 }, (_, i) => agent({ id: String(i), name: `Íris ${i}` })),
      opensDm: (a) => a.id !== "1",
      channels: [],
      dms: (["person", "agent"] as const).flatMap((type) =>
        ["1", "2", "10"].map((id) => ({
          channelId: `${type}-${id}`,
          with: { type, id, name: "Íris", handle: null },
          lastMessage: null,
          unread: 0,
        })),
      ),
    });
    const rows = localResults(" IRIS ", index);
    expect(rows.people.map((p) => p.userId)).toEqual(["10", "11", "9", "8", "7", "6", "5", "4"]);
    expect(rows.agents.map((a) => a.id)).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);
    expect(rows.dms.map((d) => d.channelId)).toEqual(["person-1", "person-2", "agent-1", "agent-10"]);
    expect(localResults("M11", index).people).toEqual([people[11]]);
    expect(localResults("m0", index).people).toEqual([]);
    expect(localResults("íris", index)).toEqual(rows);
  });

  test("a miss scans past the first page, and changing the words searches every field again", () => {
    const tail = agent({ id: "last", name: "Aurora", handle: "revisao", role: "Operações" });
    const channel = {
      id: "c",
      name: "team",
      topic: "Ações",
      visibility: "public" as const,
      isMember: true,
      createdAt: "",
    };
    const directory = localSearchIndex({
      actionLabels: { newConversation: "Conversa", newTask: "Tarefa", newAgent: "Agente" },
      agents: [...Array.from({ length: 12 }, (_, i) => agent({ id: String(i), name: "Other" })), tail],
      channels: [channel],
      dms: [],
    });
    expect(localResults("other", directory).agents).toHaveLength(8);
    expect(localResults("xyzq", directory).channels).toEqual([]);
    expect(localResults("OPERACOES", directory).agents).toEqual([tail]);
    expect(localResults("revisão", directory).agents).toEqual([tail]);
    expect(localResults("acoes", directory).channels).toEqual([channel]);
    expect(localResults("aurora revisao", directory).agents).toEqual([]);
  });

  test("actions, agents, conversations and only message hits", () => {
    const r = searchResults("nova", {
      actionLabels: { newConversation: "Nova conversa", newTask: "Pedir uma tarefa", newAgent: "Criar agente" },
      agents: [agent({ id: "n", name: "Nina", role: "Dados" })],
      channels: [{ id: "c", name: "nova-loja", topic: "", visibility: "public", isMember: true, createdAt: "" }],
      dms: [],
      hits: [
        {
          kind: "message",
          sourceId: "m1",
          channelIds: ["c"],
          title: "",
          snippet: "nova versão",
          score: 1,
          createdAt: "",
        },
        { kind: "issue", sourceId: "i1", channelIds: [], title: "Nova issue", snippet: "", score: 1, createdAt: "" },
      ],
    });
    expect(r.actions).toEqual(["newConversation"]);
    expect(r.agents).toEqual([]);
    expect(r.channels.map((c) => c.id)).toEqual(["c"]);
    expect(r.messages.map((h) => h.sourceId)).toEqual(["m1"]);
    expect(r.files).toEqual([]);
    expect(isEmpty(r)).toBe(false);
  });

  test("files come from the search API too; chips count each group", () => {
    const file = {
      kind: "file" as const,
      sourceId: "f1",
      channelIds: [],
      title: "Nova proposta.pdf",
      snippet: "",
      score: 1,
      createdAt: "",
    };
    const r = searchResults("nova", {
      actionLabels: { newConversation: "Nova conversa", newTask: "Pedir uma tarefa", newAgent: "Criar agente" },
      agents: [agent({ id: "n", name: "Nova", role: "Dados" })],
      channels: [],
      dms: [],
      hits: [file, { ...file, kind: "message", sourceId: "m1", channelIds: ["c"] }],
    });
    expect(r.files.map((h) => h.sourceId)).toEqual(["f1"]);
    expect(searchCounts(r)).toEqual({ all: 3, chats: 1, team: 0, messages: 1, files: 1 });
    const onlyFiles = filterResults(r, "files");
    expect(onlyFiles.files).toHaveLength(1);
    expect(onlyFiles.actions.length + onlyFiles.agents.length + onlyFiles.messages.length).toBe(0);
    expect(filterResults(r, "chats").agents).toHaveLength(1);
    expect(filterResults(r, "all")).toBe(r);
    // No words: no hits at all, whatever the API still holds.
    expect(
      searchResults("", {
        actionLabels: { newConversation: "a", newTask: "b", newAgent: "c" },
        agents: [],
        channels: [],
        dms: [],
        hits: [file],
      }).files,
    ).toEqual([]);
  });

  test("the team's actions (ADR 0064): only those that open where they happened, with their own chip", () => {
    const action = {
      kind: "action" as const,
      sourceId: "a1",
      channelIds: ["c"],
      title: "open_pull_request",
      snippet: "GitHub · Nova tela de login",
      score: 1,
      createdAt: "",
      author: { type: "agent" as const, id: "ada", name: "Ada" },
    };
    const r = searchResults("nova", {
      actionLabels: { newConversation: "x", newTask: "y", newAgent: "z" },
      agents: [],
      channels: [],
      dms: [],
      hits: [action, { ...action, sourceId: "a2", channelIds: [] }],
    });
    expect(r.team.map((h) => h.sourceId)).toEqual(["a1"]);
    expect(searchCounts(r)).toMatchObject({ all: 1, team: 1 });
    expect(filterResults(r, "team").team).toHaveLength(1);
    expect(filterResults(r, "messages").team).toEqual([]);
  });
});
