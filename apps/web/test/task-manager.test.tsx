import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type {
  AiAccounts,
  Approval,
  CanceledReturn,
  ComputerQueue,
  EndedTask,
  ManagedTask,
  Message,
  PendingReturn,
  RunStep,
  TaskManagerView,
  TaskSteps,
  TaskWait,
  WorkingRun,
} from "@agenteschat/client";
import { keys, TASK_MANAGER_POLL_MS } from "@agenteschat/client";
import { formatTime, formatWeekday, keepWhole } from "@agenteschat/client/lib/format";
import { usageWhenShort } from "@agenteschat/client/lib/plan-usage";
import { applyStyles, seen, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { appCss } from "./app-css";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  fakeMachinesOf,
  LODI_ID,
  meWithRole,
  ORG_ID,
  seedState,
  withRightHand,
} from "./fake-api";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
  setSystemTime();
});

/** For what "ended today" lists: an hour after midnight, what ended 84 minutes ago says "Ontem". */
const MIDDAY = new Date(2026, 9, 21, 12);

const DM_ADA = "dm-ada";
const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const in_ = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};
/** A header's meta line, its parts without the "·" between them (`MetaLine`). */
const metaParts = (panel: Element) => {
  const meta = panel.querySelector(".thread-head__meta");
  if (!meta) return [];
  const walker = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT);
  const out: string[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    if (!n.parentElement?.closest("[aria-hidden='true'], .thread-head__dot")) out.push(n.textContent ?? "");
  return out;
};
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

const using = (tool: string, detail: string | null, connector: string | null = null) => ({
  tool,
  detail,
  connector,
  service: connector,
  serviceIcon: null,
  at: ago(0),
});

const task = (over: Partial<ManagedTask> & Pick<ManagedTask, "runId" | "agentId">): ManagedTask => ({
  channelId: ENG_ID,
  channelKind: "channel",
  channelName: "eng",
  threadId: null,
  status: "running",
  startedAt: ago(5),
  createdAt: ago(5),
  label: null,
  background: false,
  routine: null,
  plan: null,
  requester: { userId: "u-walter", name: "Walter" },
  brain: "model",
  machine: null,
  now: null,
  steps: 1,
  pendingMessageIds: [],
  canStop: true,
  ...over,
});

const ended = (over: Partial<EndedTask> & Pick<EndedTask, "runId" | "agentId" | "status">): EndedTask => ({
  channelId: ENG_ID,
  channelKind: "channel",
  channelName: "eng",
  threadId: null,
  label: null,
  background: false,
  routine: null,
  startedAt: ago(90),
  finishedAt: ago(84),
  stoppedBy: null,
  ...over,
});

/**
 * Ada fixes a link in her DM with me (Claude Code, in her browser, on the MacBook), waits for an ok on a PR in #eng
 * and runs her backups routine; Atlas looks into a slow API on our servers, for 41 minutes now.
 */
function busy(): TaskManagerView {
  const line = (peak: number) => Array.from({ length: 60 }, (_, i) => (i % 7 === 0 ? peak : 1));
  return {
    tasks: [
      task({
        runId: "r-link",
        agentId: ADA_ID,
        channelId: DM_ADA,
        channelKind: "dm",
        channelName: null,
        label: "Corrigir o link de cancelar",
        brain: "claude_code",
        machine: { id: "machine_1", name: "MacBook" },
        now: using("browser_do", "página de cancelar"),
        startedAt: ago(6),
        createdAt: ago(6),
      }),
      task({
        runId: "r-pr",
        agentId: ADA_ID,
        status: "waiting_approval",
        label: "Revisar o PR #231",
        requester: { userId: "u-joao", name: "João" },
        now: using("github_merge_pull_request", "PR #231", "github"),
        startedAt: ago(18),
        createdAt: ago(18),
      }),
      task({
        runId: "r-api",
        agentId: ATLAS_ID,
        label: "Investigar a lentidão da API",
        now: using("run_code", "consultas lentas"),
        startedAt: ago(41),
        createdAt: ago(41),
      }),
      task({
        runId: "r-backup",
        agentId: ADA_ID,
        background: true,
        routine: { id: "rt-backup", name: "Backups" },
        channelName: null,
        requester: null,
        now: using("run_code", "conferindo arquivos"),
        startedAt: ago(10),
        createdAt: ago(10),
      }),
    ],
    ended: [
      ended({ runId: "r-week", agentId: ATLAS_ID, status: "done", label: "Resumo da semana" }),
      ended({
        runId: "r-tickets",
        agentId: ADA_ID,
        status: "canceled",
        label: "Responder os tickets",
        stoppedBy: { userId: "u-joao", name: "João" },
        // A minute before the summary: two `ago(84)` read on either side of a millisecond would swap the rows.
        startedAt: ago(91),
        finishedAt: ago(85),
      }),
    ],
    activity: { [ADA_ID]: line(4), [ATLAS_ID]: line(2) },
  };
}

/** Ada's steps on the link so far: her browser, done; the issues she reads now (no result yet). */
function linkSteps(): TaskSteps {
  const step = (seq: number, kind: string, data: Record<string, unknown>): RunStep => ({
    seq,
    kind,
    data,
    createdAt: ago(6 - seq),
  });
  return {
    run: { createdAt: ago(6), finishedAt: null },
    steps: [
      step(1, "tool_call", { name: "browser_do", toolUseId: "u1", detail: "página de cancelar" }),
      step(2, "tool_result", { toolUseId: "u1", content: "Abriu a página." }),
      step(3, "tool_call", { name: "list_issues", toolUseId: "u2" }),
    ],
  };
}

/**
 * Busy, plus Ada's checkout waiting for room on the MacBook (1º of 3, mine, due in about 3 min) and Atlas's report
 * waiting on a full computer whose line isn't known; the MacBook's line as the server says it: Ada's link working,
 * then my checkout, João's request and a turn Ada asked Atlas for.
 */
function withLine() {
  const view = busy();
  view.tasks.push(
    task({
      runId: "r-checkout",
      agentId: ADA_ID,
      status: "waiting_input",
      held: "computer_busy",
      line: { machineId: "machine_1", position: 1, of: 3, people: true, estimatedStartAt: in_(3) },
      label: "Ajustar o texto do checkout",
      machine: { id: "machine_1", name: "MacBook" },
      startedAt: ago(4),
      createdAt: ago(4),
    }),
    task({
      runId: "r-report",
      agentId: ATLAS_ID,
      status: "waiting_input",
      held: "computer_busy",
      label: "Gerar o relatório",
      machine: { id: "machine_2", name: "Servidor" },
      startedAt: ago(2),
      createdAt: ago(2),
    }),
  );
  view.computers = [
    { id: "machine_1", name: "MacBook", working: 1, inLine: 3 },
    { id: "machine_2", name: "Servidor", working: 0, inLine: 0 },
  ];
  const where = { channelId: ENG_ID, threadId: null };
  const me = { kind: "person" as const, userId: "u-walter" };
  const queue: ComputerQueue = {
    machineId: "machine_1",
    name: "MacBook",
    working: [
      {
        runId: "r-link",
        agentId: ADA_ID,
        purpose: me,
        where: { channelId: DM_ADA, threadId: null },
        startedAt: ago(6),
        estimatedEndAt: in_(3),
      },
    ],
    waiting: [
      {
        runId: "r-checkout",
        agentId: ADA_ID,
        purpose: me,
        where,
        people: true,
        position: 1,
        estimatedStartAt: in_(3),
        after: [ADA_ID],
      },
      {
        runId: "r-other",
        agentId: ATLAS_ID,
        purpose: { kind: "person", userId: "u-joao" },
        where,
        people: true,
        position: 2,
        estimatedStartAt: null,
        after: [ADA_ID],
      },
      {
        runId: "r-asked",
        agentId: ATLAS_ID,
        purpose: { kind: "agent", agentId: ADA_ID },
        where,
        people: false,
        position: 3,
        estimatedStartAt: null,
        after: [ADA_ID, ATLAS_ID],
      },
    ],
  };
  return { view, queue };
}

const NOVA_ID = "00000000-0000-4000-8000-0000000000a9";
const NOVA_NAME = "Assistente de Atendimento Internacional";
const LONG_TITLE = "Levantar as cobranças duplicadas do último trimestre e preparar um resumo ao time";
const LONG_NAME = "Maria Eduarda Albuquerque";

/**
 * Busy, with everything long: an agent with a long name, a title of 80 characters asked in a long channel by someone
 * with a long name, with its plan and helpers; work it asked of Atlas; a routine and a computer with long names; one
 * that ended, stopped by that person.
 */
function worstCase() {
  const view = busy();
  view.tasks.push(
    task({
      runId: "r-long",
      agentId: NOVA_ID,
      label: LONG_TITLE,
      channelName: "atendimento-internacional-e-cobrancas",
      requester: { userId: "u-maria", name: LONG_NAME },
      plan: { done: 9, total: 14 },
      helpers: 3,
      brain: "claude_code",
      now: using("run_code", "bun scripts/cobrancas-duplicadas.ts --desde 2026-07-01 --formato csv --saida rel"),
      startedAt: ago(73),
      createdAt: ago(73),
    }),
    task({
      runId: "r-asked-long",
      agentId: ATLAS_ID,
      label: "Conferir as notas fiscais emitidas para clientes do exterior neste mês",
      requester: null,
      delegation: { agentId: NOVA_ID, origin: { kind: "person", userId: "u-maria", name: LONG_NAME } },
      status: "waiting_input",
      held: "plan",
      wait: {
        code: "usage_pause",
        key: "plan:atlas",
        plan: "Claude",
        model: null,
        scope: null,
        percent: 95,
        window: "seven_day",
        resetsAt: in_(3 * 24 * 60),
        since: ago(30),
        canContinue: false,
      },
      startedAt: ago(30),
      createdAt: ago(30),
    }),
    task({
      runId: "r-routine-long",
      agentId: NOVA_ID,
      background: true,
      routine: { id: "rt-long", name: "Conciliação diária das cobranças internacionais" },
      channelName: null,
      requester: null,
      now: using("browser_do", "loja.example/checkout/pedidos/2026/11/confirmacao-de-pagamento-pendente-de-revisao"),
      startedAt: ago(12),
      createdAt: ago(12),
    }),
    task({
      runId: "r-routine-ok",
      agentId: ADA_ID,
      status: "waiting_approval",
      background: true,
      routine: { id: "rt-refunds", name: "Revisão semanal das devoluções internacionais pendentes de aprovação" },
      channelName: null,
      requester: null,
      now: using("send_email", "clientes do exterior com devolução pendente"),
      startedAt: ago(26),
      createdAt: ago(26),
    }),
  );
  view.ended.push(
    ended({
      runId: "r-ended-long",
      agentId: NOVA_ID,
      status: "canceled",
      label: "Responder os clientes que pediram reembolso em dobro no último fim de semana",
      channelName: "atendimento-internacional-e-cobrancas",
      stoppedBy: { userId: "u-maria", name: LONG_NAME },
    }),
  );
  view.computers = [
    { id: "machine_1", name: "MacBook Pro da equipe de atendimento internacional", working: 2, inLine: 3 },
  ];
  const state = seedState({ taskManager: view });
  const base = state.agents[0];
  if (base) state.agents.push({ ...base, id: NOVA_ID, name: NOVA_NAME, handle: "atendimento" });
  return { state, view };
}

/** Me with a DM with Ada (`dm-ada`), and the task manager when given. */
function withDm(over: Partial<FakeState> = {}) {
  const state = seedState(over);
  state.dms.push({ channelId: DM_ADA, with: { type: "agent", id: ADA_ID, name: "Ada", handle: "ada" } });
  state.channelMembers[DM_ADA] = [
    { type: "person", id: "u-walter" },
    { type: "agent", id: ADA_ID },
  ];
  return state;
}

/** The page at `path`; `queue`: a computer's line, as its dialog reads it. */
const open = async (state: FakeState, path: string, queue?: ComputerQueue) => {
  const api = createFakeApi(state);
  if (queue) fakeMachinesOf.get(api)?.setQueue(queue);
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api });
  await settle(6);
  return r;
};
/** A task's row on the page, by its title (the button that picks it). */
const rowOf = (title: string) => screen().getByRole("button", { name: title }).closest(".tm-row") as HTMLElement;
/** An agent's row in the table (in `inside`, when two sections both have it), and the press that opens its tasks. */
const agentToggle = (name: string, inside: HTMLElement = document.body) =>
  within(inside).getByRole("button", { name: `Mostrar ou esconder as tarefas de ${name}` });
const agentRowOf = (name: string, inside?: HTMLElement) => agentToggle(name, inside).closest(".tm-row") as HTMLElement;
/** A row's ⋯ opened: its menu. */
const menuOf = async (row: HTMLElement) => {
  await act(async () =>
    fireEvent.pointerDown(within(row).getByRole("button", { name: /^Mais ações: / }), { button: 0, ctrlKey: false }),
  );
  await settle(2);
  return screen().getByRole("menu");
};
/** What a row's ⋯ holds, by name. */
const menuItems = async (row: HTMLElement) => {
  const items = within(await menuOf(row))
    .getAllByRole("menuitem")
    .map((i) => i.textContent);
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  await settle(2);
  return items;
};
/** An item of a row's ⋯, pressed. */
const pressIn = async (row: HTMLElement, item: string) => {
  await click(within(await menuOf(row)).getByRole("menuitem", { name: item }));
  await settle(2);
};
/** Its tasks start folded: opens them. */
const openAgent = (name: string, inside?: HTMLElement) => click(agentToggle(name, inside));
/** An agent's filter chip, by its name, and the press on it. */
function cardOf(name: string) {
  const chips = [...document.querySelectorAll<HTMLElement>(".tm-chip")];
  return chips.find((c) => c.querySelector(".ac-filter__text")?.textContent === name) as HTMLElement;
}
const cardPress = (name: string) => cardOf(name).querySelector("button") as HTMLElement;
/** What a row's one line leaves to its tip, as a screen reader hears it: its button's description, a fact a sentence. */
const tipOf = (row: HTMLElement) => row.querySelector(".tm-hit")?.getAttribute("aria-description") ?? "";
/** A waiting row's state: what holds it, on its line, then what comes next, in its tip. */
const stateOf = (row: HTMLElement) => {
  const state = [...row.querySelectorAll(".tm-cell--state .tm-state__text > *")].map((el) => el.textContent ?? "");
  const next = tipOf(row)
    .split(". ")
    .find((fact) => fact.startsWith(`${state[0]} · `))
    ?.slice(`${state[0]} · `.length);
  return next ? [...state, next] : state;
};
const stopCalls = (state: FakeState) =>
  state.calls.filter((c) => c.method === "agents.cancelRun").map((c) => c.args.slice(1));

describe("the task manager page", () => {
  test("the agents as cards, then the tasks by agent with what each uses and how long; no money", async () => {
    const state = seedState({ taskManager: busy() });
    await open(state, "task-manager");
    expect(screen().getByRole("heading", { level: 1 }).textContent).toBe("Gerenciador de tarefas");
    expect(document.querySelector(".tm-sum")?.textContent).toBe("3 trabalhando");
    const calls = state.calls.filter((c) => c.method === "working.taskManager");
    expect(calls.length).toBeGreaterThan(0);
    // No today's count on the page: no call asks for one.
    expect(calls.every((c) => c.args[0] === ORG_ID && c.args[2] === false)).toBe(true);
    // No sentence under the title.
    expect(document.querySelector(".ac-page-header__meta")).toBeNull();

    // Todos first and chosen, then each agent as a filter chip: its face, its name, how many; no activity line.
    const chips = [...document.querySelectorAll<HTMLElement>(".tm-chip button")];
    expect(chips.map((c) => c.getAttribute("aria-label"))).toEqual([
      "Todos, 4 tarefas, 1 espera você",
      "Atlas, 1 tarefa",
      "Ada, 3 tarefas, 1 espera você",
    ]);
    expect(chips.map((c) => c.querySelector(".tm-chip__n")?.textContent)).toEqual(["4", "1", "3"]);
    expect(chips[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".tm .chart-spark")).toBeNull();

    // Asked by people, by agent; the routines apart. Four columns: where a task runs is no column.
    const columns = [...document.querySelectorAll(".tm-row--head > span")].map((s) => s.textContent);
    expect(columns).toEqual(["Tarefa", "Estado", "Usando agora", "Tempo"]);
    expect(document.querySelector(".tm-cell--where")).toBeNull();
    const asked = screen().getByRole("region", { name: "Pedidas por pessoas" });
    expect(asked.querySelector(".tm-sec")?.textContent).toBe("Pedidas por pessoas3");
    const background = screen().getByRole("region", { name: "Rotinas em segundo plano" });
    expect(within(background).getByRole("button", { name: "Backups" })).toBeTruthy();
    expect(rowOf("Backups").textContent).toContain("Ada · Rotina «Backups»");

    // Each agent folded: its count, how it stands and the time of the task that says it.
    const ada = agentRowOf("Ada", asked);
    expect(agentToggle("Ada").getAttribute("aria-expanded")).toBe("false");
    expect(ada.querySelector(".ac-countchip")?.getAttribute("aria-label")).toBe("2 tarefas");
    expect(ada.querySelector(".tm-cell--state")?.textContent).toBe("Trabalhando");
    expect(ada.querySelector(".tm-cell--time")?.textContent).toMatch(/^6:0\d$/);
    expect(agentRowOf("Atlas").querySelector(".tm-cell--time")?.textContent).toMatch(/^41:0\d$/);
    expect(screen().queryByRole("button", { name: "Corrigir o link de cancelar" })).toBeNull();
    await openAgent("Ada");
    await openAgent("Atlas");

    // Claude Code in Ada's browser, on her computer; the wait for my ok; Atlas in a terminal on our servers. A row is
    // one line: the program on it, what it does in it in the row's tip.
    const link = rowOf("Corrigir o link de cancelar");
    expect(link.textContent).toContain("Trabalhando");
    expect(link.querySelector(".tm-cell--use")?.textContent).toBe("Claude Code");
    expect(tipOf(link)).toBe("Conversa direta · Você pediu. Trabalhando. Claude Code · Navegador · página de cancelar");
    expect(link.textContent).not.toContain("MacBook");
    expect(link.querySelector(".tm-cell--time")?.textContent).toMatch(/^6:0\d$/);
    expect(rowOf("Revisar o PR #231").textContent).toContain("Esperando você");
    expect(rowOf("Revisar o PR #231").textContent).toContain("#eng · João pediu");
    // A wait says how long it has waited, as people say it: no clock.
    expect(rowOf("Revisar o PR #231").querySelector(".tm-cell--time")?.textContent).toBe("18 min");
    const api = rowOf("Investigar a lentidão da API");
    expect(api.querySelector(".tm-cell--use")?.textContent).toBe("Terminal");
    expect(tipOf(api)).toContain("Terminal · consultas lentas");
    expect(api.textContent).not.toContain("Nossos servidores");
    // "Tempo" warms with the time: full past 40 minutes, a little at 6.
    const warmth = (row: HTMLElement) =>
      (row.querySelector(".tm-cell--time") as HTMLElement).style.getPropertyValue("--h");
    expect(warmth(api)).toBe("1");
    expect(Number(warmth(link))).toBeLessThan(0.2);

    // People stop work here; spend stays in Usage.
    expect(document.querySelector(".tm")?.textContent).not.toMatch(/US\$|R\$|\$/);
  });

  test("an agent's chip is one press that filters, and a second press goes back to Todos", async () => {
    const state = seedState({ taskManager: busy() });
    await open(state, "task-manager");
    await click(cardPress("Ada"));
    expect(cardPress("Ada").getAttribute("aria-pressed")).toBe("true");
    expect(cardOf("Ada").classList.contains("ac-filter--active")).toBe(true);
    await click(cardPress("Ada"));
    expect(cardPress("Todos").getAttribute("aria-pressed")).toBe("true");
  });

  test("a row picked: Parar tarefa stops it at once, and it ends today", async () => {
    const state = seedState({ taskManager: busy() });
    await open(state, "task-manager");
    // Nothing picked: no greyed-out actions over the list (each row's ⋯ has them).
    expect(screen().queryByRole("button", { name: "Ver passos" })).toBeNull();
    expect(screen().queryByRole("button", { name: "Parar tarefa" })).toBeNull();

    await openAgent("Atlas");
    const slow = () => screen().getByRole("button", { name: "Investigar a lentidão da API" });
    await click(slow());
    expect(slow().getAttribute("aria-pressed")).toBe("true");
    expect(rowOf("Investigar a lentidão da API").hasAttribute("data-selected")).toBe(true);
    await click(screen().getByRole("button", { name: "Parar tarefa" }));
    await settle(4);
    // No question for one task, no reason sent: Atlas is told that I stopped it.
    expect(stopCalls(state)).toEqual([["r-api"]]);
    expect(screen().queryByRole("button", { name: "Investigar a lentidão da API" })).toBeNull();
    expect(screen().getByRole("button", { name: /Terminadas hoje/ }).textContent).toBe("Terminadas hoje3");
  });

  test("Ver passos opens the task's panel: what it does now, its facts, its steps; Abrir na conversa", async () => {
    const state = seedState({ taskManager: busy(), taskSteps: { "r-link": linkSteps() } });
    const { router, services } = await open(state, "task-manager");
    await openAgent("Ada");
    await click(screen().getByRole("button", { name: "Corrigir o link de cancelar" }));
    await click(screen().getByRole("button", { name: "Ver passos" }));
    await settle(4);
    const panel = screen().getByRole("complementary", { name: "Corrigir o link de cancelar" });
    expect(metaParts(panel)).toEqual(["Ada", "Conversa direta", "Você pediu"]);
    // Estado, Tempo, Usando agora; where it runs is nowhere, and no cost.
    const facts = [...panel.querySelectorAll(".tm-panel__facts dt")].map((d) => d.textContent);
    expect(facts).toEqual(["Estado", "Tempo", "Usando agora"]);
    expect(panel.textContent).toContain("Trabalhando");
    expect(panel.textContent).toContain("Claude Code");
    // The line says what it does now: Usando agora names the program running it, never that page again.
    expect(panel.querySelector(".tm-panel__now")?.textContent).toContain("página de cancelar");
    expect(panel.querySelector(".tm-panel__facts")?.textContent).not.toContain("página de cancelar");
    expect(panel.textContent).not.toContain("MacBook");
    expect(panel.textContent).not.toContain("Onde roda");
    expect(panel.textContent).not.toMatch(/US\$|R\$|\$/);
    // Its steps as a reply's block lists them: the one done, the one it is on.
    expect(state.calls.find((c) => c.method === "working.taskSteps")?.args).toEqual([ORG_ID, "r-link"]);
    const lines = [...panel.querySelectorAll(".ac-tools__line")].map((l) => l.getAttribute("data-s"));
    expect(lines).toEqual(["done", "run"]);
    // Asked again while it works.
    const every = services.queryClient
      .getQueryCache()
      .find({ queryKey: keys.taskSteps(ORG_ID, "r-link") })
      ?.observers.map((o) => o.options.refetchInterval);
    expect(every).toContain(TASK_MANAGER_POLL_MS);

    await click(within(panel).getByRole("button", { name: "Abrir na conversa" }));
    await settle(4);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
  });

  test("a row's ⋯: Abrir na conversa opens its conversation, before Ver passos and Parar tarefa; a routine's run has none", async () => {
    const { router } = await open(seedState({ taskManager: busy() }), "task-manager");
    await openAgent("Ada");
    expect(await menuItems(rowOf("Backups"))).not.toContain("Abrir na conversa");
    const row = rowOf("Corrigir o link de cancelar");
    // One button, its words on hover and, with the task's, for screen readers.
    const acts = [...row.querySelectorAll(":scope > .tm-cell--act button")];
    expect(acts.map((b) => [b.getAttribute("title"), b.getAttribute("aria-label")])).toEqual([
      ["Mais ações", "Mais ações: Corrigir o link de cancelar"],
    ]);
    expect(await menuItems(row)).toEqual(["Abrir na conversa", "Ver passos", "Parar tarefa"]);
    await pressIn(row, "Abrir na conversa");
    await settle(4);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
  });

  test("the panel's Parar tarefa: the stopped state, with no reason to add after it; Esc closes it", async () => {
    const state = seedState({ taskManager: busy() });
    await open(state, "task-manager");
    // Each row opens its own panel too.
    await openAgent("Atlas");
    await pressIn(rowOf("Investigar a lentidão da API"), "Ver passos");
    await settle(4);
    const panel = () => screen().getByRole("complementary", { name: "Investigar a lentidão da API" });
    expect(panel().textContent).toContain("Nenhum passo ainda.");
    // A tool it calls itself, no program running it: the line says it, so no Usando agora.
    expect([...panel().querySelectorAll(".tm-panel__facts dt")].map((d) => d.textContent)).toEqual(["Estado", "Tempo"]);
    expect(panel().querySelector(".tm-panel__now")?.textContent).toContain("consultas lentas");
    await click(within(panel()).getByRole("button", { name: "Parar tarefa" }));
    await settle(4);
    expect(stopCalls(state)).toEqual([["r-api"]]);
    // Still open once it stopped: who stopped it, and no field to add a reason afterwards.
    expect(panel().textContent).toContain("Parada");
    expect(panel().textContent).toContain("Você parou o Atlas");
    expect(within(panel()).queryByRole("button", { name: "Parar tarefa" })).toBeNull();
    expect(within(panel()).queryByRole("textbox")).toBeNull();

    await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
    expect(screen().queryByRole("complementary", { name: "Investigar a lentidão da API" })).toBeNull();
  });

  test("stopped with a reason from Parar tudo: the open panel says that reason and asks for none", async () => {
    const state = seedState({ taskManager: busy() });
    await open(state, "task-manager");
    await openAgent("Ada");
    await pressIn(rowOf("Revisar o PR #231"), "Ver passos");
    const panel = () => screen().getByRole("complementary", { name: "Revisar o PR #231" });
    // Ada's row's own stop, behind the panel.
    await pressIn(agentRowOf("Ada"), "Parar tudo de Ada");
    const ask = screen().getByRole("dialog", { name: "Parar as 2 tarefas de Ada?" });
    await type(within(ask).getByRole("textbox", { name: "Por quê? (opcional)" }), "Vou fazer eu mesmo");
    await click(within(ask).getByRole("button", { name: "Parar 2" }));
    await settle(4);
    expect(panel().textContent).toContain("Você parou a Ada");
    expect(panel().textContent).toContain("Motivo: «Vou fazer eu mesmo»");
    expect(within(panel()).queryByRole("textbox")).toBeNull();
  });

  test("a routine's run asks first, from its row and from its panel: it can't be continued", async () => {
    const state = seedState({ taskManager: busy() });
    await open(state, "task-manager");
    await pressIn(rowOf("Backups"), "Parar tarefa");
    const ask = () => screen().getByRole("dialog", { name: "Parar “Backups”?" });
    expect(ask().textContent).toContain("Esta execução não pode ser continuada.");
    await click(within(ask()).getByRole("button", { name: "Cancelar" }));
    expect(stopCalls(state)).toEqual([]);
    await pressIn(rowOf("Backups"), "Ver passos");
    await settle(4);
    const panel = screen().getByRole("complementary", { name: "Backups" });
    await click(within(panel).getByRole("button", { name: "Parar tarefa" }));
    expect(stopCalls(state)).toEqual([]);
    await click(within(ask()).getByRole("button", { name: "Parar" }));
    await settle(4);
    expect(stopCalls(state)).toEqual([["r-backup"]]);
  });

  test("an agent's card shows only its tasks; Parar tudo asks first, with the reason the agent reads", async () => {
    const state = seedState({ taskManager: busy() });
    await open(state, "task-manager");
    await click(cardPress("Ada"));
    expect(cardPress("Ada").getAttribute("aria-pressed")).toBe("true");
    expect(screen().getByRole("heading", { level: 2, name: "Tarefas de Ada" })).toBeTruthy();
    expect(screen().getByRole("button", { name: "Corrigir o link de cancelar" })).toBeTruthy();
    expect(screen().getByRole("button", { name: "Backups" })).toBeTruthy();
    expect(screen().queryByRole("button", { name: "Investigar a lentidão da API" })).toBeNull();

    await click(screen().getByRole("button", { name: "Parar tudo de Ada" }));
    const ask = screen().getByRole("dialog", { name: "Parar as 3 tarefas de Ada?" });
    expect(ask.textContent).toContain("O que já foi feito fica guardado, e Ada fica sabendo que você parou.");
    // Nothing stops before the confirmation.
    expect(stopCalls(state)).toEqual([]);
    const why = "Já resolvi por outro caminho";
    await type(within(ask).getByRole("textbox", { name: "Por quê? (opcional)" }), why);
    await click(within(ask).getByRole("button", { name: "Parar 3" }));
    await settle(4);
    expect(stopCalls(state).sort()).toEqual([
      ["r-backup", why],
      ["r-link", why],
      ["r-pr", why],
    ]);
    expect(screen().queryByRole("dialog", { name: "Parar as 3 tarefas de Ada?" })).toBeNull();
  });

  test("Cancelar leaves every task as it was", async () => {
    const state = seedState({ taskManager: busy() });
    await open(state, "task-manager");
    await pressIn(agentRowOf("Ada"), "Parar tudo de Ada");
    await click(within(screen().getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    expect(stopCalls(state)).toEqual([]);
    await openAgent("Ada");
    expect(screen().getByRole("button", { name: "Corrigir o link de cancelar" })).toBeTruthy();
  });

  test("an agent's row: folded at first, the whole row opens and folds it; its own Parar stops them all", async () => {
    const state = seedState({ taskManager: busy() });
    await open(state, "task-manager");
    const fold = agentToggle("Ada");
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(agentRowOf("Ada").hasAttribute("data-open")).toBe(false);
    expect(screen().queryByRole("button", { name: "Corrigir o link de cancelar" })).toBeNull();
    // Its press covers the row (its name's button reaches every edge), and no second button does the same.
    await click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(agentRowOf("Ada").hasAttribute("data-open")).toBe(true);
    expect(screen().getByRole("button", { name: "Corrigir o link de cancelar" })).toBeTruthy();
    expect(agentRowOf("Ada").querySelectorAll(".tm-cell--name button")).toHaveLength(2);
    await click(fold);
    expect(screen().queryByRole("button", { name: "Corrigir o link de cancelar" })).toBeNull();
    // The routines' run stays in its own section.
    expect(screen().getByRole("button", { name: "Backups" })).toBeTruthy();

    // Its ⋯, named for screen readers and on hover, holds the stop, which asks first.
    const more = within(agentRowOf("Ada")).getByRole("button", { name: "Mais ações: Ada" });
    expect(more.getAttribute("title")).toBe("Mais ações");
    expect(more.textContent).toBe("");
    expect(await menuItems(agentRowOf("Ada"))).toEqual(["Parar tudo de Ada"]);
    await pressIn(agentRowOf("Ada"), "Parar tudo de Ada");
    const ask = screen().getByRole("dialog", { name: "Parar as 2 tarefas de Ada?" });
    await click(within(ask).getByRole("button", { name: "Parar 2" }));
    await settle(4);
    expect(stopCalls(state).sort()).toEqual([["r-link"], ["r-pr"]]);
  });

  test("an agent with one task to stop has its stop on its row too, folded or not", async () => {
    const state = seedState({ taskManager: busy() });
    await open(state, "task-manager");
    await pressIn(agentRowOf("Atlas"), "Parar tudo de Atlas");
    const ask = screen().getByRole("dialog", { name: "Parar a tarefa de Atlas?" });
    await click(within(ask).getByRole("button", { name: "Parar" }));
    await settle(4);
    expect(stopCalls(state)).toEqual([["r-api"]]);
  });

  test("Terminadas hoje, folded at the end: how each ended and who stopped it", async () => {
    await open(seedState({ taskManager: busy() }), "task-manager");
    const more = screen().getByRole("button", { name: /Terminadas hoje/ });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen().queryByText("Resumo da semana")).toBeNull();
    await click(more);
    const rows = [...document.querySelectorAll(".tm-row--ended")].map((r) => r.textContent ?? "");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Resumo da semana");
    expect(rows[0]).toContain("Atlas · #eng");
    expect(rows[0]).toContain("Terminou");
    expect(rows[1]).toContain("Responder os tickets");
    expect(rows[1]).toContain("João parou");
  });

  test("Terminadas hoje never says I stopped what nobody did: the system plainly, the right hand by its name", async () => {
    const view = busy();
    view.ended = [
      ended({ runId: "r-archived", agentId: ADA_ID, status: "canceled", label: "Limpar os logs", finishedAt: ago(9) }),
      ended({
        runId: "r-lodi",
        agentId: ATLAS_ID,
        status: "canceled",
        label: "Fechar o mês",
        stoppedBy: { userId: "u-walter", name: "Walter", agentId: LODI_ID },
        finishedAt: ago(8),
      }),
    ];
    await open(withRightHand(seedState({ taskManager: view })), "task-manager");
    await click(screen().getByRole("button", { name: /Terminadas hoje/ }));
    const rows = [...document.querySelectorAll<HTMLElement>(".tm-row--ended")];
    const row = (label: string) => rows.find((r) => r.textContent?.includes(label)) as HTMLElement;
    expect(row("Limpar os logs").textContent).toContain("Parada");
    expect(row("Fechar o mês").textContent).toContain("Lodi parou");
    expect(rows.map((r) => r.textContent).join()).not.toContain("Você parou");
    await click(within(row("Fechar o mês")).getByRole("button", { name: "Fechar o mês" }));
    await settle(4);
    const panel = screen().getByRole("complementary", { name: "Fechar o mês" });
    expect(panel.textContent).toContain("Lodi parou o Atlas");
    // Stopped at my word: no reason to add after the stop.
    expect(within(panel).queryByRole("textbox")).toBeNull();
  });

  describe("what a lack of credit stopped", () => {
    const stopped = (runId: string, over: Partial<EndedTask> = {}) =>
      ended({ runId, agentId: ADA_ID, status: "failed", label: runId, stopped: "credit", canContinue: true, ...over });
    const calls = (state: ReturnType<typeof seedState>) =>
      state.calls.filter((c) => c.method === "working.continueTasks").map((c) => c.args[1]);
    const rowOf = (label: string) =>
      [...document.querySelectorAll<HTMLElement>(".tm-row--ended")].find((r) => r.textContent?.includes(label));

    test("the list opens by itself; each row says why and goes on, and the heading takes them all", async () => {
      const view = busy();
      view.ended.push(stopped("Notas"), stopped("Fatura"), stopped("Alheia", { canContinue: false }));
      const state = seedState({ taskManager: view });
      await open(state, "task-manager");
      expect(
        screen()
          .getByRole("button", { name: /Terminadas hoje/ })
          .getAttribute("aria-expanded"),
      ).toBe("true");
      expect(rowOf("Notas")?.textContent).toContain("Parou, sem crédito");
      // Someone else's says why too, with its time and no button.
      expect(rowOf("Alheia")?.textContent).toContain("Parou, sem crédito");
      expect(within(rowOf("Alheia") as HTMLElement).queryByRole("button", { name: /Continuar/ })).toBeNull();
      expect(rowOf("Alheia")?.querySelector(".tm-cell--time")).not.toBeNull();

      await click(within(rowOf("Notas") as HTMLElement).getByRole("button", { name: "Continuar: Notas" }));
      await settle(4);
      await click(screen().getByRole("button", { name: "Continuar todas (2)" }));
      await settle(4);
      expect(calls(state)).toEqual([["Notas"], ["Notas", "Fatura"]]);
    });

    test("one from the days before is in the same list, which no longer says today; alone, no button for all", async () => {
      const before = ago(4 * 24 * 60);
      const view = busy();
      view.stoppedEarlier = [stopped("Antiga", { startedAt: before, finishedAt: before })];
      const state = seedState({ taskManager: view });
      await open(state, "task-manager");
      expect(screen().queryByRole("button", { name: /Terminadas hoje/ })).toBeNull();
      expect(screen().getByRole("button", { name: /Encerradas/ }).textContent).toContain("3");
      expect(rowOf("Antiga")?.querySelector(".tm-hit__state")?.textContent).toBe(formatWeekday("pt-BR", before));
      expect(screen().queryByRole("button", { name: /Continuar todas/ })).toBeNull();
      await click(within(rowOf("Antiga") as HTMLElement).getByRole("button", { name: "Antiga" }));
      await settle(4);
      expect(screen().getByRole("complementary", { name: "Antiga" }).textContent).toContain("Parou, sem crédito");
    });
  });

  test("a finished row opens its panel like one still on: how it ended, how long as people say it, its message", async () => {
    setSystemTime(MIDDAY);
    const view = busy();
    view.ended = [
      ended({
        runId: "r-night",
        agentId: ATLAS_ID,
        status: "done",
        label: "Relatório das lojas",
        startedAt: ago(1315 + 5),
        finishedAt: ago(5),
      }),
      // No title of its own (never the message's words): its place names it, said once.
      ended({ runId: "r-hi", agentId: ADA_ID, status: "done" }),
    ];
    const { router } = await open(seedState({ taskManager: view }), "task-manager");
    await click(screen().getByRole("button", { name: /Terminadas hoje/ }));
    const [row, untitled] = [...document.querySelectorAll<HTMLElement>(".tm-row--ended")];
    if (!row || !untitled) throw new Error("no rows");
    expect(row.querySelector(".tm-cell--time")?.textContent).toBe("21 h 55 min");
    expect(untitled.querySelector(".tm-hit")?.textContent).toBe("#engAda");
    await click(within(row).getByRole("button", { name: "Relatório das lojas" }));
    await settle(4);
    const panel = screen().getByRole("complementary", { name: "Relatório das lojas" });
    expect(panel.textContent).toContain("Terminou");
    await click(within(panel).getByRole("button", { name: "Abrir na conversa" }));
    await settle(4);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
  });

  test("the search finds a task by its title, its agent or the program it uses, its agent opened", async () => {
    await open(seedState({ taskManager: busy() }), "task-manager");
    const search = screen().getByRole("searchbox", { name: "Buscar tarefa, agente ou programa" });
    await type(search, "terminal");
    expect(screen().getByRole("button", { name: "Investigar a lentidão da API" })).toBeTruthy();
    expect(screen().queryByRole("button", { name: "Corrigir o link de cancelar" })).toBeNull();
    // Folded while searching, it stays folded until the search ends; then every agent is as it was before.
    await click(agentToggle("Atlas"));
    expect(screen().queryByRole("button", { name: "Investigar a lentidão da API" })).toBeNull();
    await type(search, "");
    expect(agentToggle("Atlas").getAttribute("aria-expanded")).toBe("false");
    await type(search, "nada disso");
    expect(document.body.textContent).toContain("Nada encontrado com “");
  });

  test("nothing at work and nothing ended: the calm state alone, no fold that opens on nothing", async () => {
    await open(seedState({ taskManager: { tasks: [], ended: [], activity: {} } }), "task-manager");
    expect(document.body.textContent).toContain("Nenhum agente trabalhando agora");
    expect(document.querySelector(".tm-chip")).toBeNull();
    expect(screen().queryByRole("button", { name: /Terminadas hoje/ })).toBeNull();
  });

  test("Início's agents at work open it", async () => {
    const api = createFakeApi(seedState({ taskManager: busy() }));
    const run: WorkingRun = {
      runId: "r-api",
      agentId: ATLAS_ID,
      status: "running",
      channelId: ENG_ID,
      channelKind: "channel",
      channelName: "eng",
      threadId: null,
      startedAt: ago(3),
      createdAt: ago(3),
      label: null,
    };
    api.working = { list: async () => [run], taskManager: api.working?.taskManager };
    await renderApp(`/org/${ORG_ID}/home`, { api });
    await settle(6);
    const working = screen().getByRole("region", { name: "Trabalhando agora" });
    const link = within(working).getByRole("link", { name: "Abrir no gerenciador" });
    expect(link.getAttribute("href")).toBe(`/org/${ORG_ID}/task-manager`);
  });

  test("the worst case: a long name, a long title, a long command, a pause of days, whole in its tip in Portuguese and German", async () => {
    const NOVA = "00000000-0000-4000-8000-0000000000a9";
    const name = "Assistente de Atendimento Internacional";
    const title = "Levantar as cobranças duplicadas do último trimestre e preparar um resumo ao time";
    const command = "bun scripts/cobrancas-duplicadas.ts --desde 2026-07-01 --formato csv --saida rel";
    // A page's address, with nowhere to wrap: it breaks where it must.
    const site = "loja.example/checkout/pedidos/2026/11/confirmacao-de-pagamento-pendente-de-revisao";
    const view = busy();
    view.tasks.push(
      task({
        runId: "r-site",
        agentId: ATLAS_ID,
        label: "Ver o checkout",
        brain: "claude_code",
        now: using("browser_do", site),
      }),
      task({
        runId: "r-long",
        agentId: NOVA,
        label: title,
        brain: "claude_code",
        now: using("run_code", command),
        startedAt: ago(73),
        createdAt: ago(73),
      }),
      task({
        runId: "r-paused",
        agentId: NOVA,
        channelId: "dm-nova",
        channelKind: "dm",
        channelName: null,
        status: "waiting_input",
        held: "plan",
        wait: {
          code: "usage_pause",
          key: "plan:nova",
          plan: "Claude",
          model: null,
          scope: null,
          percent: 95,
          window: "seven_day",
          resetsAt: in_(3 * 24 * 60),
          since: ago(50 * 60),
          canContinue: true,
        },
        startedAt: ago(82 * 60 + 8),
        createdAt: ago(82 * 60 + 8),
      }),
    );
    const state = seedState({ taskManager: view });
    const base = state.agents[0];
    if (base) state.agents.push({ ...base, id: NOVA, name, handle: "atendimento" });
    const { services } = await open(state, "task-manager");
    for (const agent of ["Ada", "Atlas", name]) await openAgent(agent);
    const row = rowOf(title);
    // The program on the row's one line; what it does in it whole in the row's tip, the long command and the address too.
    expect(row.querySelector(".tm-use__text b")?.textContent).toBe("Claude Code");
    expect(row.querySelector(".tm-use__text small")).toBeNull();
    expect(tipOf(row)).toContain(`Claude Code · Terminal · ${command}`);
    expect(tipOf(rowOf("Ver o checkout"))).toContain(`Claude Code · Navegador · ${site}`);
    expect(rowOf("Conversa direta").querySelector(".tm-cell--time")?.textContent).toBe("2 dias");
    // Its row speaks for the task at work: its clock.
    expect(agentRowOf(name).querySelector(".tm-cell--time")?.textContent).toMatch(/^1:13:0\d$/);
    // Longer words in German, measured by the geometry check too.
    await showIn(services, "de");
    expect(rowOf("Direkte Unterhaltung").querySelector(".tm-cell--time")?.textContent).toBe("2 Tage");
    expect(tipOf(row)).toContain(`Claude Code · Terminal · ${command}`);
  });

  test("the worst case on one line a row: a long title, a long context, a long name; the rest in its tip", async () => {
    setSystemTime(MIDDAY);
    const { state } = worstCase();
    await open(state, "task-manager");
    const asked = () => screen().getByRole("region", { name: "Pedidas por pessoas" });
    for (const agent of ["Ada", "Atlas", NOVA_NAME]) await openAgent(agent, asked());
    await openAgent(NOVA_NAME, screen().getByRole("region", { name: "Pedidas por agentes" }));
    await click(screen().getByRole("button", { name: /Terminadas hoje/ }));
    // Every row says its words in one button: the title, then what it is about in quiet type, nothing under them.
    const rows = [...document.querySelectorAll<HTMLElement>(".tm-row:not(.tm-row--head)")];
    expect(rows).toHaveLength(15);
    for (const row of rows) {
      expect(row.querySelectorAll(".tm-hit")).toHaveLength(1);
      expect([...row.querySelectorAll("small")].every((s) => s.parentElement?.classList.contains("tm-hit"))).toBe(true);
    }
    const long = rowOf(LONG_TITLE);
    expect(long.querySelector(".tm-hit")?.firstChild?.textContent).toBe(LONG_TITLE);
    expect(long.querySelector(".tm-hit > small")?.textContent).toBe(
      `#atendimento-internacional-e-cobrancas · ${LONG_NAME} pediu · 9 de 14 feitos · 3 ajudantes`,
    );
    // Its state and its program on the line; what it runs, whole, only in its tip.
    expect(long.querySelector(".tm-cell--state")?.textContent).toBe("Trabalhando");
    expect(long.querySelector(".tm-cell--use")?.textContent).toBe("Claude Code");
    expect(tipOf(long)).toBe(
      `#atendimento-internacional-e-cobrancas · ${LONG_NAME} pediu · 9 de 14 feitos · 3 ajudantes. Trabalhando. ` +
        "Claude Code · Terminal · bun scripts/cobrancas-duplicadas.ts --desde 2026-07-01 --formato csv --saida rel",
    );
    // What it asked of Atlas: who asked and what started it on the line; when its pause ends in its tip.
    const asked2 = rowOf("Conferir as notas fiscais emitidas para clientes do exterior neste mês");
    expect(asked2.querySelector(".tm-hit > small")?.textContent).toContain(`começou com ${LONG_NAME}`);
    expect(stateOf(asked2)[0]).toBe("Pausada: plano a 95% da semana");
    expect(stateOf(asked2)[1]).toMatch(/^Volta /);
    expect(tipOf(rowOf("Conciliação diária das cobranças internacionais"))).toContain(
      "Navegador · loja.example/checkout/pedidos/2026/11/confirmacao-de-pagamento-pendente-de-revisao",
    );
    // A routine's run waiting for your ok, its agent's face first: the square leads its state's words where there is no
    // room for the columns.
    const routineOk = rowOf("Revisão semanal das devoluções internacionais pendentes de aprovação");
    expect(routineOk.querySelector(".tm-hit__state > .tm-mark .rq-wait")).not.toBeNull();
    // The agent's long name on its row, how it stands in its tip.
    expect(tipOf(agentRowOf(NOVA_NAME, asked()))).toMatch(/^1 tarefa\. Trabalhando\. Claude Code · Terminal · bun/);
    const refund = rows.find((r) => r.textContent?.includes("reembolso em dobro")) as HTMLElement;
    expect(tipOf(refund)).toBe(`${NOVA_NAME} · #atendimento-internacional-e-cobrancas. ${LONG_NAME} parou · 6 min`);
    // What holds the work, each cause on one line, its words whole in its tip; a computer with a line among them.
    const held = [...document.querySelectorAll(".tm-causes .tm-computer__text")].map((r) => r.textContent);
    expect(held[0]).toBe("2 esperam você");
    expect(held).toContain("MacBook Pro da equipe de atendimento internacional3 na fila · 2 trabalhando");
    // The keys' focus on the long row: its words whole in the tip, the command it runs too.
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "Tab" });
      screen().getByRole("button", { name: LONG_TITLE }).focus();
    });
    const tip = document.querySelector(".ac-tip.tm-tip") as HTMLElement;
    expect(tip.firstElementChild?.textContent).toBe(LONG_TITLE);
    expect(tip.textContent).toContain("--formato csv --saida rel");
  });

  test("More in the sidebar opens it", async () => {
    await open(seedState({ taskManager: busy() }), `c/${ENG_ID}`);
    const nav = document.getElementById("app-nav") as HTMLElement;
    await click(within(nav).getByRole("button", { name: "Mais" }));
    const more = screen().getByRole("dialog", { name: "Mais" });
    const link = within(more).getByRole("link", { name: /Gerenciador de tarefas/ });
    expect(link.getAttribute("href")).toBe(`/org/${ORG_ID}/task-manager`);
  });
});

describe("returns agents set (Retornos)", () => {
  const ret = (over: Partial<PendingReturn> & Pick<PendingReturn, "messageId">): PendingReturn => ({
    agentId: ATLAS_ID,
    channelId: ENG_ID,
    channelKind: "channel",
    channelName: "eng",
    threadId: null,
    at: in_(33),
    about: "rever o deploy de hoje",
    runId: "r-1",
    replyMessageId: "m-reply",
    held: false,
    canCancel: true,
    ...over,
  });
  const canceled = (over: Partial<CanceledReturn> & Pick<CanceledReturn, "messageId">): CanceledReturn => ({
    agentId: ATLAS_ID,
    channelId: ENG_ID,
    channelKind: "channel",
    channelName: "eng",
    threadId: null,
    at: in_(20),
    about: "ver o deploy",
    canceledAt: ago(1),
    canceledBy: null,
    ...over,
  });
  test("after the routines, one line a return: her words and where, when it comes, how soon; ⋯ opens or cancels", async () => {
    const view = busy();
    // More than 12 h away and on the next day at any hour the suite runs: at 00:44, 23 h ahead is still today.
    const tomorrow = new Date(Math.max(Date.now() + 13 * 3600_000, new Date().setHours(24, 30, 0, 0))).toISOString();
    // Its own time, read back: one taken again later can fall in the next minute.
    const soon = ret({ messageId: "f-1" });
    view.followUps = [
      soon,
      ret({
        messageId: "f-2",
        agentId: ADA_ID,
        channelKind: "dm",
        channelName: null,
        about: "rever a fila do suporte",
        at: tomorrow,
        canCancel: false,
      }),
    ];
    const state = seedState({ taskManager: view });
    const r = await open(state, "task-manager");
    const sections = [...document.querySelectorAll(".tm-section")].map((el) => el.getAttribute("aria-label"));
    expect(sections.at(-1)).toBe("Retornos");
    const row = rowOf("rever o deploy de hoje");
    expect(row.querySelector(".tm-hit small")?.textContent).toBe("Atlas · #eng");
    expect(row.querySelector(".tm-cell--state")?.textContent).toBe(`Às ${formatTime("pt-BR", soon.at)}`);
    expect(row.querySelector(".tm-cell--time")?.textContent).toBe("em 33 min");
    expect(row.querySelector(".tm-cell--use")?.textContent).toBe("—");
    // One line: what it leaves out is in its tip.
    expect(tipOf(row)).toContain("Atlas · #eng");
    const other = rowOf("rever a fila do suporte");
    expect(other.querySelector(".tm-hit small")?.textContent).toBe("Ada · Conversa direta");
    expect(other.querySelector(".tm-cell--state")?.textContent).toBe(`Amanhã às ${formatTime("pt-BR", tomorrow)}`);

    // Who may cancel gets the item; everyone gets the way to the conversation.
    let menu = await menuOf(other);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Abrir na conversa"]);
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(2);
    menu = await menuOf(row);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Abrir na conversa", "Cancelar retorno"]);
    await click(within(menu).getByRole("menuitem", { name: "Cancelar retorno" }));
    expect(state.calls.filter((c) => c.method === "chat.cancelFollowUp").map((c) => c.args)).toEqual([[ORG_ID, "f-1"]]);

    // The row opens the conversation at the reply that set it.
    await click(screen().getByRole("button", { name: "rever o deploy de hoje" }));
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect((r.router.state.location.search as Record<string, unknown>).m).toBe("m-reply");
  });

  test("with no task on, the returns still list; canceled ones end today, by whom", async () => {
    const view: TaskManagerView = {
      tasks: [],
      ended: [],
      activity: {},
      followUps: [ret({ messageId: "f-1", held: true, at: ago(20) })],
      canceledFollowUps: [
        canceled({ messageId: "c-1", canceledBy: { kind: "person", userId: "u-joao", name: "João" } }),
        canceled({ messageId: "c-2", about: "ver o CI", canceledAt: ago(5) }),
        // The worst case (break-ui, measured by CI's geometry step): a long name, and her 80 characters.
        canceled({
          messageId: "c-4",
          about: "rever os pedidos de reembolso de outubro e responder quem pediu o valor em dobro",
          canceledAt: ago(7),
          canceledBy: { kind: "person", userId: "u-maria", name: LONG_NAME },
        }),
        canceled({
          messageId: "c-3",
          about: "ver o build",
          canceledAt: ago(3),
          canceledBy: { kind: "agent", agentId: ATLAS_ID },
        }),
      ],
    };
    await open(seedState({ taskManager: view }), "task-manager");
    const row = rowOf("rever o deploy de hoje");
    // Its time passed waiting on an answer: that is its state, and no time to wait for.
    expect(row.querySelector(".tm-cell--state")?.textContent).toBe("Esperando uma resposta");
    expect(row.querySelector(".tm-cell--time")?.textContent).toBe("");
    await click(screen().getByRole("button", { name: /Terminadas hoje/ }));
    const ends = [...document.querySelectorAll(".tm-row--ended")].map(
      (el) => el.querySelector(".tm-cell--state .ac-chip, .tm-cell--state > :first-child")?.textContent,
    );
    expect(ends).toEqual([
      "Retorno cancelado por João",
      "Retorno cancelado por Atlas",
      "Retorno cancelado",
      `Retorno cancelado por ${LONG_NAME}`,
    ]);
  });
});

describe("an agent's tasks beside its DM", () => {
  const PILL = "3 tarefas · 1 espera você";

  test("the header's pill says her tasks and who waits; it opens them in the thread's side panel", async () => {
    const view = busy();
    view.ended.push(ended({ runId: "r-price", agentId: ADA_ID, status: "done", label: "Atualizar o preço" }));
    const state = withDm({ taskManager: view });
    await open(state, `dm/agent/${ADA_ID}`);
    const pill = screen().getByRole("button", { name: PILL });
    // The pill and its panel count what ended themselves: the conversation never asks for today's count.
    const calls = state.calls.filter((c) => c.method === "working.taskManager");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.args[2] === false)).toBe(true);
    expect(pill.closest(".channel__header")).toBeTruthy();
    expect(pill.getAttribute("aria-expanded")).toBe("false");
    // The words on a computer; on a phone, or in a header short of room, the counts alone (its `data-form`).
    expect(pill.querySelector(".tm-pill__words")?.textContent).toBe(PILL);
    expect(pill.querySelector(".tm-pill__count")?.textContent).toBe("31");
    await click(pill);
    expect(pill.getAttribute("aria-expanded")).toBe("true");
    const panel = screen().getByRole("complementary", { name: "Tarefas de Ada" });
    expect(panel.classList.contains("thread-panel")).toBe(true);
    expect(metaParts(panel)).toEqual(["3 agora", "1 espera você"]);
    // The header's line says the counts: no tiles repeating them.
    expect(panel.querySelector(".tm-agentpanel__wells")).toBeNull();
    // People's tasks first, oldest first, then her routine's; this conversation's is marked.
    const cards = [...panel.querySelectorAll(".tm-taskcard")];
    expect(cards.map((c) => c.querySelector(".tm-taskcard__title b")?.textContent)).toEqual([
      "Revisar o PR #231",
      "Corrigir o link de cancelar",
      "Backups",
    ]);
    // A wait on a person is its mark's job: the line under the title stays quiet (where, the program, how long).
    const sub = (i: number) => cards[i]?.querySelector(".tm-taskcard__label small")?.textContent ?? "";
    expect(sub(0)).toMatch(/^#eng · /);
    expect(sub(0)).not.toContain("Esperando você");
    expect(cards[0]?.querySelector(".tm-taskcard__label small[data-wait]")).toBeNull();
    // This conversation's says so on its line, with no chip beside the title.
    expect(cards[1]?.querySelector(".tm-here")).toBeNull();
    expect(sub(1)).toMatch(/^Nesta conversa · Claude Code · /);
    // How long, kept whole: a narrow line breaks between its facts, never between a number and its unit.
    expect(sub(1)).toMatch(/ · \d+ \S+$/);
    expect(sub(2)).toMatch(/^Rotina «Backups» · /);
    // Parar says its word, named with its task for screen readers.
    expect(within(cards[0] as HTMLElement).getByRole("button", { name: "Parar: Revisar o PR #231" }).textContent).toBe(
      "Parar",
    );
    // Esc closes it, and stops nothing.
    await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
    expect(screen().queryByRole("complementary", { name: "Tarefas de Ada" })).toBeNull();
    expect(stopCalls(state)).toEqual([]);
  });

  test("a header short of room: the AI's button says its model, then its mark, then the pill its counts", async () => {
    const onPlan = () => {
      const state = withDm({ taskManager: busy() });
      const ada = state.agents.find((a) => a.id === ADA_ID);
      if (ada) ada.brain = { kind: "claude_code", model: "Sonnet", computer: "MacBook" };
      return state;
    };
    // No layout here: the glyphs share the name's row only in the form `room` says (a header's width, made up).
    let room = (line: Element) => line.querySelector(".channel__brain")?.getAttribute("data-form") === "model";
    const box = (top: number, height: number) =>
      ({ top, bottom: top + height, left: 0, right: 300, width: 300, height, x: 0, y: top, toJSON() {} }) as DOMRect;
    const rect = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const line = this.parentElement;
      if (!line?.classList.contains("channel__line")) return box(0, 0);
      return this.classList.contains("dm-who") ? box(0, 44) : box(room(line) ? 6 : 52, 32);
    });
    try {
      await open(onPlan(), `dm/agent/${ADA_ID}`);
      const brain = () => document.querySelector(".channel__header .channel__brain") as HTMLElement;
      const words = () => brain().querySelector(".mp-label__text") as HTMLElement;
      // The model alone, the whole line in its tip.
      expect(brain().getAttribute("data-form")).toBe("model");
      expect(words().textContent).toBe("Sonnet");
      expect(words().getAttribute("data-tip-whole")).toBe("Sonnet pelo plano do Claude");
      expect(words().hasAttribute("data-tip-cut")).toBe(true);
      cleanup();

      room = (line) => line.querySelector(".tm-pill")?.getAttribute("data-form") === "counts";
      await open(onPlan(), `dm/agent/${ADA_ID}`);
      // Its maker's mark alone, its words still there for a screen reader; the pill's counts, named by its words.
      expect(brain().getAttribute("data-form")).toBe("mark");
      expect(words().textContent).toBe("Sonnet pelo plano do Claude");
      expect(words().hasAttribute("data-tip-cut")).toBe(true);
      const pill = screen().getByRole("button", { name: PILL });
      expect(pill.getAttribute("data-form")).toBe("counts");
      expect(pill.querySelector(".tm-pill__count")?.getAttribute("data-tip-whole")).toBe(PILL);
    } finally {
      rect.mockRestore();
    }
  });

  test("a card: Passos opens its steps in place, Parar stops it; Parar todas confirms in the foot", async () => {
    const state = withDm({ taskManager: busy(), taskSteps: { "r-link": linkSteps() } });
    await open(state, `dm/agent/${ADA_ID}`);
    await click(screen().getByRole("button", { name: PILL }));
    const panel = screen().getByRole("complementary", { name: "Tarefas de Ada" });
    const card = (title: string) => {
      const cards = [...panel.querySelectorAll<HTMLElement>(".tm-taskcard")];
      return cards.find((c) => c.textContent?.includes(title)) as HTMLElement;
    };
    // Passos only while it works: not on the one waiting for my ok.
    expect(within(card("Revisar o PR #231")).queryByRole("button", { name: "Passos" })).toBeNull();
    await click(within(card("Corrigir o link de cancelar")).getByRole("button", { name: "Passos" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "working.taskSteps")?.args).toEqual([ORG_ID, "r-link"]);
    const lines = [...card("Corrigir o link de cancelar").querySelectorAll(".ac-tools__line")];
    expect(lines.map((l) => l.getAttribute("data-s"))).toEqual(["done", "run"]);
    await click(within(card("Corrigir o link de cancelar")).getByRole("button", { name: /^Parar: / }));
    await settle(4);
    expect(stopCalls(state)).toEqual([["r-link"]]);

    // Her routine's run asks first; Cancelar leaves it, and the panel stays open under the question.
    await click(within(card("Backups")).getByRole("button", { name: /^Parar: / }));
    const once = screen().getByRole("dialog", { name: "Parar “Backups”?" });
    await click(within(once).getByRole("button", { name: "Cancelar" }));
    expect(stopCalls(state)).toEqual([["r-link"]]);

    await click(within(panel).getByRole("button", { name: "Parar todas" }));
    const ask = within(panel).getByRole("alertdialog", { name: "Parar as 2 tarefas de Ada?" });
    // In place of the foot, not a card over the panel.
    expect(ask.closest(".tm-panel__foot")).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Abrir no gerenciador" })).toBeNull();
    const why = "Vou fazer eu mesmo";
    await type(within(ask).getByRole("textbox", { name: "Por quê? (opcional)" }), why);
    await click(within(ask).getByRole("button", { name: "Parar 2" }));
    await settle(4);
    expect(stopCalls(state).sort()).toEqual([["r-backup", why], ["r-link"], ["r-pr", why]]);
  });

  test("a task waiting on my ok shows the request with its decision; one waiting on my answer, Responder", async () => {
    const state = withDm({ taskManager: busy() });
    state.approvals[0] = { ...(state.approvals[0] as Approval), runId: "r-pr" };
    await open(state, `dm/agent/${ADA_ID}`);
    await click(screen().getByRole("button", { name: PILL }));
    const panel = screen().getByRole("complementary", { name: "Tarefas de Ada" });
    const pr = [...panel.querySelectorAll<HTMLElement>(".tm-taskcard")][0] as HTMLElement;
    const ask = pr.querySelector<HTMLElement>(".tm-taskcard__ask") as HTMLElement;
    expect(ask.textContent).toContain("Fazer um merge");
    expect(within(ask).getByRole("button", { name: "Aprovar merge" })).toBeTruthy();
    expect(within(ask).getByRole("button", { name: "Recusar" })).toBeTruthy();
    expect(within(ask).getByRole("button", { name: /detalhes/i })).toBeTruthy();
    // The request is right there: no button sending me away to it.
    expect(within(pr).queryByRole("button", { name: "Abrir na conversa" })).toBeNull();
    cleanup();

    const view = busy();
    view.tasks = view.tasks.map((x) => (x.runId === "r-pr" ? { ...x, status: "waiting_input" as const } : x));
    const r = await open(withDm({ taskManager: view }), `dm/agent/${ADA_ID}`);
    await click(screen().getByRole("button", { name: PILL }));
    const card = [...document.querySelectorAll<HTMLElement>(".tm-agentpanel .tm-taskcard")][0] as HTMLElement;
    expect(card.querySelector(".tm-taskcard__ask")).toBeNull();
    await click(within(card).getByRole("button", { name: "Responder" }));
    await settle(4);
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
  });

  test("Abrir no gerenciador opens the page with her card chosen", async () => {
    const { router } = await open(withDm({ taskManager: busy() }), `dm/agent/${ADA_ID}`);
    await click(screen().getByRole("button", { name: PILL }));
    await click(screen().getByRole("button", { name: "Abrir no gerenciador" }));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/task-manager`);
    expect(router.state.location.search).toEqual({ agent: ADA_ID });
    expect(screen().getByRole("heading", { level: 2, name: "Tarefas de Ada" })).toBeTruthy();
  });

  test("the panel floats over the DM, its scrim closes it; no pill in a channel, nor for an agent with nothing on", async () => {
    await open(withDm({ taskManager: busy() }), `dm/agent/${ADA_ID}`);
    await click(screen().getByRole("button", { name: PILL }));
    const panel = screen().getByRole("complementary", { name: "Tarefas de Ada" });
    await click(panel.previousElementSibling as HTMLElement);
    expect(screen().queryByRole("complementary", { name: "Tarefas de Ada" })).toBeNull();
    cleanup();
    await open(seedState({ taskManager: busy() }), `c/${ENG_ID}`);
    expect(document.querySelector(".tm-pill")).toBeNull();
    cleanup();
    await open(withDm({ taskManager: { tasks: [], ended: [], activity: {} } }), `dm/agent/${ADA_ID}`);
    expect(document.querySelector(".tm-pill")).toBeNull();
  });
});

describe("a computer's line", () => {
  test("a task waiting its turn says one line, with or without a place or an estimate", async () => {
    const { view } = withLine();
    await open(seedState({ taskManager: view }), "task-manager");
    await openAgent("Ada");
    await openAgent("Atlas");
    const checkout = rowOf("Ajustar o texto do checkout");
    expect(stateOf(checkout)).toEqual(["Na fila · começa em seguida"]);
    // Grey with the clock: it waits on its computer, not on me.
    expect(checkout.querySelector(".tm-state[data-wait]")).toBeNull();
    expect(checkout.querySelector(".tm-cell--use")?.textContent).toBe("—");
    const report = rowOf("Gerar o relatório");
    expect(stateOf(report)).toEqual(["Na fila · começa em seguida"]);
    expect(report.querySelector(".tm-cell--use")?.textContent).toBe("—");
    expect(document.querySelector(".tm-sum")?.textContent).toBe("3 trabalhando");
  });

  test("a computer with a line is a row of what holds the work; Ver fila opens its line in its dialog", async () => {
    const { view, queue } = withLine();
    view.tasks = view.tasks.filter((x) => x.runId !== "r-report");
    await open(seedState({ taskManager: view }), "task-manager", queue);
    // One block for what holds the work: no second "Computadores" list.
    expect(screen().queryByRole("region", { name: "Computadores" })).toBeNull();
    const list = screen().getByRole("region", { name: "Esperando" });
    const rows = [...list.querySelectorAll(".tm-computer__text")].map((r) => r.textContent);
    expect(rows).toContain("MacBook3 na fila · 1 trabalhando");
    // With room and nothing waiting on it, a computer isn't on the page.
    expect(rows.some((r) => r?.startsWith("Servidor"))).toBe(false);
    // The words take no focus: the keys' focus on Ver fila opens them whole in the kit's tip.
    const see = within(list).getByRole("button", { name: "Ver fila: MacBook" });
    expect(see.getAttribute("title")).toBeNull();
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "Tab" });
      see.focus();
    });
    const tip = document.querySelector(".ac-tip.tm-tip") as HTMLElement;
    expect([...tip.children].map((line) => line.textContent)).toEqual(["MacBook", "3 na fila · 1 trabalhando"]);
    await act(async () => see.blur());
    expect(document.querySelector(".ac-tip")).toBeNull();
    await click(see);
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Fila de MacBook" });
    const text = dialog.textContent ?? "";
    expect(text).not.toContain("começa em seguida");
    expect(text).toContain("Trabalhando agora · 1");
    expect(text).toContain("faltam ~3 min");
    expect(text).toContain("Na fila · 3");
    expect(text).toContain("respondendo você · #eng");
    expect(text).toContain("Você vai primeiro");
    // The rule says what the line waits for (free memory), never sizes or costs.
    expect(text).toContain("quando o computador tem memória livre");
    expect(text).not.toMatch(/US\$|GB/i);
  });

  test("a task's row says nothing of where it runs: its computer's line opens from what holds the work", async () => {
    const { view, queue } = withLine();
    await open(seedState({ taskManager: view }), "task-manager", queue);
    await openAgent("Ada");
    const link = rowOf("Corrigir o link de cancelar");
    expect(within(link).queryByRole("button", { name: /^Ver fila/ })).toBeNull();
    expect(link.textContent).not.toContain("MacBook");
    expect(
      within(screen().getByRole("region", { name: "Esperando" })).getByRole("button", {
        name: "Ver fila: MacBook",
      }),
    ).toBeTruthy();
  });

  test("a task in line on its computer: its wait opens that computer's line, as Ver fila does", async () => {
    const { view, queue } = withLine();
    await open(seedState({ taskManager: view }), "task-manager", queue);
    await openAgent("Ada");
    const wait = rowOf("Ajustar o texto do checkout").querySelector(".tm-lead");
    expect(wait?.getAttribute("title")).toBe("Ver fila");
    await click(wait as HTMLElement);
    await settle(4);
    expect(screen().getByRole("dialog", { name: "Fila de MacBook" })).toBeTruthy();
  });

  test("an agent whose one task waits on you: its row's count opens that task, as the task's own wait does", async () => {
    const view = busy();
    view.tasks = view.tasks.filter((x) => x.agentId !== ADA_ID || x.runId === "r-pr");
    const r = await open(seedState({ taskManager: view }), "task-manager");
    const count = agentRowOf("Ada").querySelector(".tm-cell--state .tm-lead");
    expect(count?.textContent).toBe("1 espera você");
    await click(count as HTMLElement);
    await settle(4);
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
  });

  test("in her DM's panel a task in line says the one line; Ver fila opens the line over the tasks", async () => {
    const { view, queue } = withLine();
    await open(withDm({ taskManager: view }), `dm/agent/${ADA_ID}`, queue);
    await click(screen().getByRole("button", { name: "4 tarefas · 1 espera você" }));
    const checkout = () => {
      const cards = [...document.querySelectorAll<HTMLElement>(".tm-agentpanel .tm-taskcard")];
      return cards.find((c) => c.textContent?.includes("Ajustar o texto do checkout")) as HTMLElement;
    };
    const sub = checkout().querySelector(".tm-taskcard__label small");
    expect(sub?.textContent).toBe("Na fila · começa em seguida · #eng");
    expect(sub?.hasAttribute("data-wait")).toBe(false);
    await click(within(checkout()).getByRole("button", { name: "Ver fila" }));
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Fila de MacBook" });
    expect(dialog.textContent).toContain("respondendo você · sua DM");
    // The tasks stay beside the conversation, under the dialog.
    expect(document.querySelectorAll(".tm-agentpanel .tm-taskcard")).toHaveLength(4);
  });
});

/** Atlas asked Ada in their private conversation, for me; Atlas's own run is on with one helper. */
function chain(): TaskManagerView {
  const view = busy();
  view.tasks = [
    task({ runId: "r-boss", agentId: ATLAS_ID, label: "Olhar os bugs", helpers: 1, requester: null }),
    task({
      runId: "r-helper",
      agentId: ADA_ID,
      channelId: "dm-agents",
      channelKind: "dm",
      channelName: null,
      betweenAgents: true,
      label: "Vê o log de ontem",
      requester: null,
      delegation: { agentId: ATLAS_ID, origin: { kind: "routine", name: "Triagem" } },
    }),
  ];
  return view;
}

describe("work agents asked of each other", () => {
  test("its own section: who asked, what started it, stopped from its row; no way into their conversation", async () => {
    await open(seedState({ taskManager: chain() }), "task-manager");
    const section = screen().getByRole("region", { name: "Pedidas por agentes" });
    await openAgent("Atlas", section);
    expect(section.textContent).toContain("Vê o log de ontem");
    expect(section.textContent).toContain("a pedido de Atlas · começou na rotina Triagem");
    expect(section.textContent).not.toContain("Conversa direta");
    await pressIn(rowOf("Vê o log de ontem"), "Ver passos");
    await settle(4);
    const panel = document.querySelector(".tm-panel") as HTMLElement;
    expect(panel.textContent).toContain("Se parar, Atlas fica sabendo que você parou");
    expect(within(panel).queryByRole("button", { name: "Abrir na conversa" })).toBeNull();
    expect(await menuItems(rowOf("Vê o log de ontem"))).not.toContain("Abrir na conversa");
  });

  test("the row of a run with helpers stops it and them in one action, after a confirmation", async () => {
    const state = seedState({ taskManager: chain() });
    await open(state, "task-manager");
    await openAgent("Atlas", screen().getByRole("region", { name: "Pedidas por pessoas" }));
    const row = rowOf("Olhar os bugs");
    expect(row.textContent).toContain("1 ajudante");
    await pressIn(row, "Parar todas");
    const ask = screen().getByRole("dialog", { name: "Parar Atlas e 1 ajudante?" });
    await click(within(ask).getByRole("button", { name: "Parar 2" }));
    await settle(4);
    expect(stopCalls(state)).toEqual([["r-boss", undefined, "chain"]]);
  });

  test("a routine's run with helpers: one question from its row, toolbar and steps, naming them and what is lost", async () => {
    const view = chain();
    view.tasks = view.tasks.map((x) =>
      x.runId === "r-boss" ? { ...x, background: true, routine: { id: "rt-1", name: "Triagem" } } : x,
    );
    const state = seedState({ taskManager: view });
    await open(state, "task-manager");
    const ask = () => screen().getByRole("dialog", { name: "Parar Atlas e 1 ajudante?" });
    const cancel = async () => {
      expect(ask().textContent).toContain("Esta execução não pode ser continuada.");
      await click(within(ask()).getByRole("button", { name: "Cancelar" }));
    };
    await pressIn(rowOf("Olhar os bugs"), "Parar todas");
    await cancel();
    await click(rowOf("Olhar os bugs").querySelector(".tm-hit") as HTMLElement);
    await click(screen().getByRole("button", { name: "Parar todas" }));
    await cancel();
    await pressIn(rowOf("Olhar os bugs"), "Ver passos");
    await settle(4);
    await click(within(document.querySelector(".tm-panel") as HTMLElement).getByRole("button", { name: /^Parar/ }));
    fireEvent.change(within(ask()).getByRole("textbox"), { target: { value: "já resolvido" } });
    await click(within(ask()).getByRole("button", { name: "Parar 2" }));
    await settle(4);
    expect(stopCalls(state)).toEqual([["r-boss", "já resolvido", "chain"]]);
  });

  test("an agent's Parar 2 takes what its tasks asked of others with them", async () => {
    const view = chain();
    view.tasks.push(task({ runId: "r-boss2", agentId: ATLAS_ID, label: "Ver o deploy", requester: null }));
    const state = seedState({ taskManager: view });
    await open(state, "task-manager");
    const asked = screen().getByRole("region", { name: "Pedidas por pessoas" });
    await pressIn(agentRowOf("Atlas", asked), "Parar tudo de Atlas");
    const ask = screen().getByRole("dialog", { name: "Parar Atlas e 1 ajudante?" });
    await click(within(ask).getByRole("button", { name: "Parar 3" }));
    await settle(4);
    expect(stopCalls(state).sort()).toEqual([
      ["r-boss", undefined, "chain"],
      ["r-boss2", undefined, "chain"],
    ]);
  });

  test("work out of sight: the page counts it, the agent's card isn't free, and nothing says what it is", async () => {
    const view = chain();
    view.tasks = view.tasks.filter((x) => x.runId === "r-boss");
    view.hidden = { total: 2, working: 2, byAgent: { [ADA_ID]: 2 } };
    view.computers = [{ id: "machine_1", name: "MacBook", working: 3, inLine: 0 }];
    await open(seedState({ taskManager: view }), "task-manager");
    expect(document.querySelector(".tm-sum")?.textContent).toContain("3 trabalhando");
    expect(cardPress("Ada").getAttribute("aria-label")).toContain("2 tarefas que você não vê");
    expect(cardPress("Ada").getAttribute("aria-label")).not.toContain("Livre");
    expect(screen().getByText("Mais 2 tarefas em conversas que você não vê.")).toBeTruthy();
  });
});

describe("the line's dialog", () => {
  const seeLine = async () => {
    await click(screen().getByRole("button", { name: "Ver fila: MacBook" }));
    await settle(4);
  };
  const line = () => {
    const { view, queue } = withLine();
    const [first] = queue.working;
    if (first)
      queue.working = [
        {
          ...first,
          where: { ...first.where, agents: true },
          purpose: { kind: "agent", agentId: ATLAS_ID },
          estimatedEndAt: null,
          overdue: true,
          canOpen: true,
          canStop: true,
        },
      ];
    return { view, queue };
  };

  test("says what fills the computer, and a turn past its usual time gives no estimate", async () => {
    const { view, queue } = line();
    await open(seedState({ taskManager: view }), "task-manager", queue);
    await seeLine();
    const text = screen().getByRole("dialog", { name: "Fila de MacBook" }).textContent ?? "";
    expect(text).toContain("1 pedida por agente");
    expect(text).toContain("passou do normal");
    expect(text).toContain("uma conversa entre agentes");
    expect(text).not.toContain("uma conversa privada");
  });

  test("a row opens its task and stops it, for who may; the others are plain", async () => {
    const { view, queue } = line();
    const state = seedState({ taskManager: view });
    const { router } = await open(state, "task-manager", queue);
    await seeLine();
    const dialog = screen().getByRole("dialog", { name: "Fila de MacBook" });
    // The rows of the line without access say nothing more than who waits.
    expect(within(dialog).getAllByRole("button", { name: /^Abrir tarefa/ })).toHaveLength(1);
    await click(within(dialog).getByRole("button", { name: "Parar: Ada" }));
    await settle(4);
    // A row doesn't know what its run asked of others: that stops with it.
    expect(stopCalls(state)).toEqual([["r-link", undefined, "chain"]]);
    await click(within(dialog).getByRole("button", { name: "Abrir tarefa: Ada" }));
    await settle(6);
    expect(router.state.location.search).toEqual({ task: "r-link" });
    expect(screen().queryByRole("dialog", { name: "Fila de MacBook" })).toBeNull();

    // Closed, the address forgets it: the same row opens it again.
    await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
    await settle(4);
    expect(document.querySelector(".tm-panel")).toBeNull();
    expect(router.state.location.search).toEqual({});
    await seeLine();
    await click(screen().getByRole("button", { name: "Abrir tarefa: Ada" }));
    await settle(6);
    expect(document.querySelector(".tm-panel")).toBeTruthy();
  });
});

describe("a routine's turn in a computer's line", () => {
  test("its Parar asks first, without a name: the line isn't told which routine it is", async () => {
    const { view, queue } = withLine();
    const [first] = queue.working;
    if (first) queue.working = [{ ...first, purpose: { kind: "routine" }, canStop: true }];
    const state = seedState({ taskManager: view });
    await open(state, "task-manager", queue);
    await click(screen().getByRole("button", { name: "Ver fila: MacBook" }));
    await settle(4);
    const line = screen().getByRole("dialog", { name: "Fila de MacBook" });
    await click(within(line).getByRole("button", { name: "Parar: Ada" }));
    const ask = screen().getByRole("dialog", { name: "Parar a execução desta rotina?" });
    expect(stopCalls(state)).toEqual([]);
    await click(within(ask).getByRole("button", { name: "Parar" }));
    await settle(4);
    expect(stopCalls(state)).toEqual([["r-link", undefined, "chain"]]);
  });
});

describe("what holds the waiting work", () => {
  /** Two of my tasks wait on Walter's Claude Team, at its limit until later today. */
  const onClaude = (runId: string, label: string) =>
    task({
      runId,
      agentId: ATLAS_ID,
      status: "waiting_input",
      held: "plan",
      brain: "claude_code",
      label,
      wait: {
        code: "plan_limit",
        key: "plan:machine_1:claude_code:acct_team",
        plan: "Claude",
        model: null,
        scope: null,
        percent: null,
        window: null,
        resetsAt: in_(600),
        since: ago(20),
        canContinue: false,
      },
    });
  const TEAM_FULL: AiAccounts["accounts"][number] = {
    id: "acct_team",
    kind: "claude_code",
    label: "Claude Team",
    email: "walter@example.com",
    plan: "team",
    status: "active",
    ownerId: "u-walter",
    ownerName: "Walter",
    mine: true,
    usedBy: ["Atlas"],
    usage: {
      windows: [{ kind: "seven_day", usedPercent: 100, resetsAt: in_(600) }],
      source: "turn",
      at: ago(1),
    },
    provider: null,
    keyHint: null,
    machineId: "machine_1",
    computer: "MacBook",
  };
  /** The line's view, two tasks on the full plan, 142 done today; Walter's accounts when given. */
  const openStrip = async (view: TaskManagerView, accounts = [TEAM_FULL]) => {
    const { queue } = withLine();
    const api = createFakeApi(seedState({ taskManager: view }));
    fakeMachinesOf.get(api)?.setQueue(queue);
    fakeMachinesOf.get(api)?.setAiAccounts({ accounts, computers: [] });
    const r = await renderApp(`/org/${ORG_ID}/task-manager`, { api });
    await settle(6);
    return r;
  };
  const strip = () => screen().queryByRole("region", { name: "Esperando" });
  const causes = () =>
    [...(strip()?.querySelectorAll(".tm-cause") ?? [])].map((row) =>
      [
        row.querySelector("b")?.textContent,
        row.querySelector("small")?.textContent,
        row.querySelector("button")?.textContent,
      ].filter((cell) => cell !== undefined),
    );
  const full = () => {
    const { view } = withLine();
    view.tasks.push(onClaude("r-c1", "Roteiro do vídeo 1"), onClaude("r-c2", "Roteiro do vídeo 2"));
    view.doneToday = 142;
    return view;
  };

  test("today's count, then the causes, the most held first, each with its count and one way out", async () => {
    await openStrip(full());
    // Its heading and how many causes, no "today" line.
    expect(strip()?.querySelector(".ac-grouphead")?.textContent).toBe("Esperando3");
    expect(strip()?.textContent).not.toContain("Hoje");
    const rows = causes();
    expect(rows).toHaveLength(3);
    // My own full plan in its tasks' words, as their rows and the phone say it: never the usage meter's.
    expect(rows[0]?.[0]).toBe("Plano do Claude no limite");
    expect(rows[0]?.[1]).toMatch(/^Volta .+ · 2 tarefas$/);
    expect(rows[0]?.[2]).toBe("Ver uso");
    // Turns in line are no cause, whatever holds them: their computer with a line closes the block, with Ver fila.
    expect(rows[1]).toEqual(["1 espera você", "Abrir na conversa"]);
    expect(rows[2]).toEqual(["MacBook", "3 na fila · 1 trabalhando", "Ver fila"]);
    expect(screen().queryByRole("region", { name: "Computadores" })).toBeNull();
    // The plan's official mark, never a generic icon.
    expect(strip()?.querySelector(".tm-cause .ac-brand")).not.toBeNull();
  });

  test("a task's wait opens what holds it: its plan, the usage page", async () => {
    const r = await openStrip(full());
    await openAgent("Atlas");
    const wait = rowOf("Roteiro do vídeo 1").querySelector(".tm-lead");
    expect(wait?.tagName).toBe("BUTTON");
    expect(wait?.getAttribute("title")).toBe("Ver uso");
    await act(async () => fireEvent.click(wait as Element));
    await settle(4);
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/usage`);
  });

  test("a plan's return is its wait's, when the work goes on, even where my usage meter reads another time", async () => {
    const later: typeof TEAM_FULL = {
      ...TEAM_FULL,
      usage: { source: "turn", at: ago(1), windows: [{ kind: "seven_day", usedPercent: 100, resetsAt: in_(2000) }] },
    };
    await openStrip(full(), [later]);
    await openAgent("Atlas");
    const [, back] = stateOf(rowOf("Roteiro do vídeo 1"));
    expect(causes()[0]?.[1]).toBe(`${back} · 2 tarefas`);
  });

  test("two computers, one with a line: it joins what holds the work; the other isn't on the page", async () => {
    const view = full();
    view.tasks = view.tasks.filter((x) => x.runId !== "r-report");
    view.computers = [
      { id: "machine_1", name: "MacBook", working: 1, inLine: 3 },
      { id: "machine_2", name: "Servidor", working: 1, inLine: 0 },
    ];
    await openStrip(view);
    expect(causes().map((r) => r[0])).toEqual(["Plano do Claude no limite", "1 espera você", "MacBook"]);
    expect(screen().queryByRole("region", { name: "Computadores" })).toBeNull();
    expect(document.querySelector(".tm")?.textContent).not.toContain("Servidor");
    expect(screen().getAllByRole("button", { name: "Ver fila: MacBook" })).toHaveLength(1);
  });

  test("Ver uso opens Consumo; Ver fila opens the computer's line in place", async () => {
    const { router } = await openStrip(full());
    const region = strip() as HTMLElement;
    await click(within(region).getByRole("button", { name: "Ver fila: MacBook" }));
    expect(screen().getByRole("dialog", { name: "Fila de MacBook" })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/task-manager`);
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(3);
    await click(within(region).getByRole("button", { name: "Ver uso: Plano do Claude no limite" }));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/usage`);
    expect(router.state.location.search).toMatchObject({ tab: "usage" });
  });

  test("a plan that isn't mine says the same words; a person's ok opens its conversation", async () => {
    await openStrip(full(), []);
    const rows = causes();
    expect(rows[0]?.[0]).toBe("Plano do Claude no limite");
    expect(rows[0]?.[1]).toMatch(/^Volta .+ · 2 tarefas$/);
    cleanup();
    const { router } = await openStrip(busy());
    expect(causes()).toEqual([["1 espera você", "Abrir na conversa"]]);
    await click(within(strip() as HTMLElement).getByRole("button", { name: "Abrir na conversa: 1 espera você" }));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
  });

  test("nothing waits: no strip", async () => {
    const view = busy();
    view.tasks = view.tasks.filter((x) => x.status === "running");
    await openStrip(view);
    expect(strip()).toBeNull();
  });
});

describe("why a task waits", () => {
  const SATURDAY = new Date(Date.now() + 2.5 * 24 * 3600_000).toISOString();
  const wait = (over: Partial<TaskWait> = {}): TaskWait => ({
    code: "usage_pause",
    key: "plan:m1:claude_code:a1",
    plan: "Claude",
    model: null,
    scope: null,
    percent: 95,
    window: "seven_day",
    resetsAt: SATURDAY,
    canContinue: true,
    ...over,
  });
  const waiting = (runId: string, label: string, held: ManagedTask["held"], w: TaskWait | null, over = {}) =>
    task({
      runId,
      agentId: ADA_ID,
      label,
      status: "waiting_input",
      held,
      wait: w,
      background: true,
      requester: null,
      startedAt: ago(90),
      createdAt: ago(90),
      machine: { id: "machine_1", name: "Computador da Ada" },
      ...over,
    });
  const view = (tasks: ManagedTask[]): TaskManagerView => ({ tasks, ended: [], computers: [], activity: {} });
  const heat = (row: HTMLElement) => (row.querySelector(".tm-cell--time") as HTMLElement).style.getPropertyValue("--h");

  test("each wait says what holds it and what comes next, whole", async () => {
    const when = usageWhenShort(
      ((_key: string, v: Record<string, string>) => `${v.day} às ${v.time}`) as never,
      "pt-BR",
      SATURDAY,
    );
    await open(
      seedState({
        taskManager: view([
          waiting("r1", "Pausa do plano", "plan", wait()),
          waiting(
            "r2",
            "Pausa do orçamento",
            "budget",
            wait({ plan: null, window: null, percent: 96, key: "budget:a" }),
          ),
          waiting(
            "r3",
            "Limite do plano",
            "plan",
            wait({ code: "plan_limit", percent: null, window: null, key: "k3" }),
          ),
          waiting(
            "r4",
            "Limite do modelo",
            "plan",
            wait({ code: "plan_limit", scope: "model", model: "GLM-5.3", percent: null, resetsAt: null, key: "k4" }),
          ),
          waiting(
            "r5",
            "Região",
            "plan",
            wait({ code: "plan_limit", scope: "region", model: "DeepSeek V4 Pro", key: "k5" }),
          ),
          waiting("r6", "Orçamento no fim", "budget", wait({ code: "budget", percent: null, key: "k6" })),
          waiting("r7", "Fila de trabalhos", "computer_offline", wait({ code: "work_queue", key: null })),
          waiting("r8", "Computador longe", "computer_offline", wait({ code: "machine_offline", key: null })),
          waiting("r9", "Sem login", "computer_offline", wait({ code: "not_logged_in", key: null })),
          waiting("r10", "Falta o ok", null, null, { status: "waiting_approval" }),
          waiting("r11", "Falta a resposta", null, null),
        ]),
      }),
      "task-manager",
    );
    const back = `Volta ${keepWhole(when)}`;
    expect(stateOf(rowOf("Pausa do plano"))).toEqual(["Pausada: plano a 95% da semana", back]);
    expect(stateOf(rowOf("Pausa do orçamento"))).toEqual(["Pausada: orçamento a 96% do mês", back]);
    expect(stateOf(rowOf("Limite do plano"))).toEqual(["Plano do Claude no limite", back]);
    expect(stateOf(rowOf("Limite do modelo"))).toEqual(["GLM-5.3 no limite", "Volta quando renovar"]);
    expect(stateOf(rowOf("Região"))).toEqual([
      "DeepSeek V4 Pro precisa da região Global",
      "Ligue no OpenCode (Settings\u00a0›\u00a0Privacy)",
    ]);
    expect(stateOf(rowOf("Orçamento no fim"))).toEqual(["Orçamento do mês acabou", back]);
    expect(stateOf(rowOf("Fila de trabalhos"))).toEqual([
      "Na fila de trabalhos do agente",
      "Começa quando outro trabalho terminar",
    ]);
    expect(stateOf(rowOf("Computador longe"))).toEqual(["Computador desligado", "Volta quando ele ligar"]);
    expect(stateOf(rowOf("Sem login"))).toEqual(["Esperando o computador", "Volta quando ele estiver pronto"]);
    expect(stateOf(rowOf("Falta o ok"))).toEqual(["Esperando você"]);
    expect(stateOf(rowOf("Falta a resposta"))).toEqual(["Espera resposta"]);
  });

  test("a row is one line that ends in …; its words whole in the kit's tip on the keys' focus and a resting pointer", async () => {
    await open(seedState({ taskManager: view([waiting("r1", "Pausa do plano", "plan", wait())]) }), "task-manager");
    const row = rowOf("Pausa do plano");
    const state = row.querySelector(".tm-cell--state") as HTMLElement;
    expect(state.querySelector(".ac-chip")).toBeNull();
    // The title, its place and the state on the row cut at their end; the rest of the wait only in the tip.
    const read = (file: string) => readFileSync(join(import.meta.dir, "../src", file), "utf8");
    const css = read("pages/task-manager.css");
    // The row's words and press are the shared pieces' (Agora's rows are the same).
    expect(read("components/tasks/tasks.css")).toMatch(
      /\.tm-hit \{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/,
    );
    expect(css).toMatch(/\.tm-cell--state \.tm-state__text b,\s*\.tm-cell--use \.tm-use__text b \{[^}]*ellipsis/);
    // No row stacks its cells, not even with no room for the columns.
    expect(/line-clamp|grid-row/.test(css)).toBe(false);
    // A task's panel keeps them whole: the shared pieces never cut.
    expect(read("components/tasks/tasks.css")).not.toMatch(/\.tm-(use|state)[^{]*\{[^}]*(nowrap|text-overflow)/);
    expect(state.textContent).toBe("Pausada: plano a 95% da semana");
    const button = screen().getByRole("button", { name: "Pausa do plano" });
    // Never the browser's own tooltip.
    expect(button.getAttribute("title")).toBeNull();
    expect(document.querySelector(".ac-tip")).toBeNull();
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "Tab" });
      button.focus();
    });
    const tip = document.querySelector(".ac-tip.tm-tip") as HTMLElement;
    expect([...tip.children].map((line) => line.textContent)).toEqual([
      "Pausa do plano",
      "Ada · Em segundo plano",
      `Pausada: plano a 95% da semana · ${stateOf(row)[1]}`,
    ]);
    await act(async () => button.blur());
    expect(document.querySelector(".ac-tip")).toBeNull();
    await act(async () => {
      fireEvent.pointerEnter(button, { pointerType: "mouse" });
      await Bun.sleep(300);
    });
    expect(document.querySelector(".ac-tip.tm-tip")?.textContent).toContain("Pausa do plano");
  });

  test("a row says how it stands in words, a wait's square before them, when the columns don't fit", async () => {
    const routine = { id: "rt-send", name: "Envio semanal" };
    await open(
      seedState({
        taskManager: view([
          waiting("r1", "Aprovar o envio do relatório", undefined, null, { status: "waiting_approval", routine }),
          waiting("r2", "Montar o relatório da semana", undefined, null, { status: "running", routine }),
          waiting("r3", "Ler os e-mails da manhã", undefined, null, { status: "waiting_approval", background: false }),
        ]),
      }),
      "task-manager",
    );
    const asks = rowOf("Aprovar o envio do relatório");
    const works = rowOf("Montar o relatório da semana");
    await act(async () => fireEvent.click(agentToggle("Ada")));
    const alone = rowOf("Ler os e-mails da manhã");
    for (const row of [asks, works]) {
      expect(row.dataset.look).toBe("flat");
      expect(row.querySelector(".tm-cell--name > .tm-mark")).toBeNull();
    }
    // A wait on you and work under way read apart: the waiting square; at work, the face leading the row wears its
    // aura and no mark repeats it (ADR 0084 §26).
    const line = (row: HTMLElement) => row.querySelector(".tm-hit__state") as HTMLElement;
    expect(line(asks).querySelector(".tm-mark .rq-wait")).not.toBeNull();
    expect(line(works).querySelector(".tm-mark")).toBeNull();
    expect(works.querySelector(".tm-cell--name .ac-avatar--running")).not.toBeNull();
    // With room for the columns it is Estado's own; with none, a line under the row's words.
    const css = await appCss("components/tasks/tasks.css", "pages/task-manager.css");
    const takesRoom = (el: Element) => {
      const room = styleOf(el, "display") !== "none";
      expect(seen(el)).toBe(room);
      return room;
    };
    const rows = [asks, works, alone];
    const states = () => rows.map((row) => takesRoom(row.querySelector(".tm-cell--state") as Element));
    const lines = () => rows.map((row) => takesRoom(line(row)));
    const wide = applyStyles(css, { container: 1000 });
    expect([states(), lines()]).toEqual([
      [true, true, true],
      [false, false, false],
    ]);
    wide();
    const narrow = applyStyles(css, { container: 760 });
    expect([states(), lines()]).toEqual([
      [false, false, false],
      [true, true, true],
    ]);
    narrow();
  });

  test("a paused conversation says how long it has been paused, never a clock of days", async () => {
    const dm = waiting("r-dm", "", "plan", wait({ since: ago(50 * 60) }), {
      background: false,
      channelKind: "dm",
      channelName: null,
      startedAt: ago(82 * 60 + 8),
      createdAt: ago(82 * 60 + 8),
    });
    await open(seedState({ taskManager: view([dm]) }), "task-manager");
    const ada = agentRowOf("Ada");
    expect(ada.querySelector(".tm-cell--time")?.textContent).toBe("2 dias");
    await openAgent("Ada");
    const row = rowOf("Conversa direta");
    expect(row.querySelector(".tm-cell--time")?.textContent).toBe("2 dias");
    expect(document.querySelector(".tm")?.textContent).not.toMatch(/\d+:\d\d:\d\d/);
    // An older server says no since when: from when it started.
    cleanup();
    await open(seedState({ taskManager: view([{ ...dm, wait: wait() }]) }), "task-manager");
    expect(agentRowOf("Ada").querySelector(".tm-cell--time")?.textContent).toBe("3 dias");
  });

  test("Tempo warms for work taking long, not for a wait", async () => {
    const running = task({
      runId: "r2",
      agentId: ADA_ID,
      label: "Trabalho longo",
      background: true,
      startedAt: ago(40),
    });
    const stuck = task({
      runId: "r3",
      agentId: ADA_ID,
      label: "Nunca começou",
      background: true,
      status: "queued",
      startedAt: null,
      createdAt: ago(40),
    });
    await open(
      seedState({ taskManager: view([waiting("r1", "Pausa do plano", "plan", wait()), running, stuck]) }),
      "task-manager",
    );
    expect(heat(rowOf("Pausa do plano"))).toBe("0");
    expect(heat(rowOf("Trabalho longo"))).toBe("1");
    expect(heat(rowOf("Nunca começou"))).toBe("1");
  });

  test("an agent whose tasks are all paused says why, not Na fila", async () => {
    const asked = waiting("r1", "Pedido longo", "plan", wait(), { background: false });
    await open(seedState({ taskManager: view([asked]) }), "task-manager");
    const row = document.querySelector(".tm-row--agent") as HTMLElement;
    expect(stateOf(row)[0]).toBe("Pausada: plano a 95% da semana");
  });

  const paused = (canContinue: boolean) =>
    view([
      waiting("r1", "Resumo diário", "plan", wait({ canContinue })),
      waiting("r2", "Backups", "plan", wait({ canContinue, percent: 96 })),
      waiting("r3", "Fora do grupo", "budget", wait({ plan: null, key: "budget:b", window: null })),
    ]);

  test("rows on the same limit: one line says why; Continuar agora goes on with them", async () => {
    const state = seedState({ taskManager: paused(true) });
    await open(state, "task-manager");
    const lines = [...document.querySelectorAll(".tm-waitline")];
    expect(lines).toHaveLength(1);
    const line = lines[0] as HTMLElement;
    expect(line.textContent).toContain("2 rotinas pausadas: o plano do Claude está em 96% da semana e volta ");
    expect(line.textContent).toContain("O restante fica para as conversas.");
    await click(within(line).getByRole("button", { name: "Continuar agora" }));
    expect(state.calls.find((c) => c.method === "working.continueTasks")?.args).toEqual([ORG_ID, ["r1", "r2"]]);
    expect(document.querySelector(".tm-waitline")).toBeNull();
  });

  test("who may not continue reads the line, with no button", async () => {
    await open(seedState({ taskManager: paused(false) }), "task-manager");
    const line = document.querySelector(".tm-waitline") as HTMLElement;
    expect(line.textContent).toContain("2 rotinas pausadas");
    expect(within(line).queryByRole("button")).toBeNull();
  });
});

describe("pausing every agent", () => {
  const pauseButton = () => screen().queryByRole("button", { name: "Pausar todos os agentes e rotinas" });
  const resumeButton = () => screen().queryByRole("button", { name: /^Retomar/ });
  const row = () => document.querySelector(".tm-causes .tm-cause") as HTMLElement;
  const stopped = () =>
    task({
      runId: "r-long",
      agentId: ATLAS_ID,
      label: "Tarefa longa",
      status: "waiting_input",
      held: "computer_busy",
      work: null,
      wait: { ...NO_WAIT, code: "agents_paused" },
      now: using("run_code", "consultas lentas"),
      background: true,
    });
  const NO_WAIT: TaskWait = {
    code: "",
    key: null,
    plan: null,
    model: null,
    scope: null,
    percent: null,
    window: null,
    resetsAt: null,
    canContinue: false,
  };

  test("an admin pauses them in one press and resumes from the first row of what waits", async () => {
    const state = seedState({ taskManager: { ...busy(), paused: null } });
    await open(state, "task-manager");
    expect(resumeButton()).toBeNull();
    await click(pauseButton() as HTMLElement);
    expect(state.calls.some((c) => c.method === "working.pauseAgents")).toBe(true);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(row().textContent).toContain("Todos os agentes e rotinas estão pausados");
    expect(row().textContent).toContain("Você pausou · ");
    expect(pauseButton()).toBeNull();
    await click(resumeButton() as HTMLElement);
    expect(state.calls.some((c) => c.method === "working.resumeAgents")).toBe(true);
    expect(pauseButton()).not.toBeNull();
  });

  test("a member reads who paused them and can neither pause nor resume", async () => {
    const by = { userId: "u-joao", name: "João" };
    const state = seedState({ taskManager: { ...busy(), paused: { at: ago(3), by } } });
    meWithRole(state, []);
    await open(state, "task-manager");
    expect(row().textContent).toContain(`João pausou · ${keepWhole("há 3 min")}`);
    expect(resumeButton()).toBeNull();
    cleanup();
    const working = seedState({ taskManager: { ...busy(), paused: null } });
    meWithRole(working, []);
    await open(working, "task-manager");
    expect(pauseButton()).toBeNull();
  });

  test("with no task on, it is offered and shown all the same; an older server that can't, never", async () => {
    const none = { tasks: [], ended: [], activity: {} };
    await open(seedState({ taskManager: { ...none, paused: null } }), "task-manager");
    expect(pauseButton()).not.toBeNull();
    cleanup();
    await open(seedState({ taskManager: { ...none, paused: { at: ago(3), by: null } } }), "task-manager");
    expect(row().textContent).toContain(keepWhole("há 3 min"));
    cleanup();
    await open(seedState({ taskManager: busy() }), "task-manager");
    expect(pauseButton()).toBeNull();
  });

  test("a paused task says Pausada, uses nothing now and isn't waiting for me", async () => {
    await open(seedState({ taskManager: { ...busy(), tasks: [stopped()], paused: null } }), "task-manager");
    const line = [...document.querySelectorAll<HTMLElement>(".tm-row")].find((r) =>
      r.textContent?.includes("Tarefa longa"),
    ) as HTMLElement;
    expect(line.querySelector(".tm-cell--state")?.textContent).toBe("Pausada");
    // The mark before its title, the only one a narrow screen has, is its state's.
    const icon = (at: string) => line.querySelector(`${at} svg`)?.innerHTML;
    expect(icon(".tm-mark")).toBe(icon(".tm-cell--state") as string);
    expect(line.querySelector(".tm-cell--use")?.textContent).toBe("—");
    expect(document.body.textContent).not.toContain("espera você");
  });
});

describe("the stopped notice in the conversation", () => {
  const notice = (refs: Record<string, string>): Message => ({
    id: "m-stopped",
    channelId: DM_ADA,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Walter stopped your task.",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: {
      notice: {
        kind: "run_stopped",
        text: "Walter stopped your task.",
        refs: { runId: "r-old", label: "Corrigir o link", was: "working", ...refs },
      },
    },
    createdAt: ago(2),
  });

  test("one calm line, with no reason to add after the stop", async () => {
    const state = withDm();
    state.messages.push(notice({ byUserId: "u-walter", byName: "Walter" }));
    await open(state, `dm/agent/${ADA_ID}`);
    const line = document.querySelector(".cn-stopped") as HTMLElement;
    expect(line.matches('.channel__messages > .cn-pill[data-message-id="m-stopped"]')).toBe(true);
    expect(line.textContent).toContain("Você parou a Ada");
    expect(line.textContent).not.toContain("Motivo");
    expect(within(line).queryByRole("button")).toBeNull();
    expect(within(line).queryByRole("textbox")).toBeNull();
  });

  test("someone else stopped it: their name and the reason they gave with the stop", async () => {
    const state = withDm();
    state.messages.push(notice({ byUserId: "u-joao", byName: "João", reason: "Mudou o plano" }));
    await open(state, `dm/agent/${ADA_ID}`);
    const line = document.querySelector(".cn-stopped") as HTMLElement;
    expect(line.textContent).toContain("João parou a Ada");
    expect(line.textContent).toContain("Motivo: «Mudou o plano»");
  });
});
