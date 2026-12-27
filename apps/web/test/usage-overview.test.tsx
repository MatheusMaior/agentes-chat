import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { UsageOverviewPeriod } from "@agenteschat/client";
import { environmentManager, focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { fileSaver } from "@/components/artifacts/fileSaver";
import { type PosterShot, posterPicture } from "@/components/usage/poster-canvas";
import { STALE_MS } from "../src/app/query-client";
import { burnMarks } from "../src/components/usage/burn-marks";
import { ADA_ID, createFakeApi, fakeUsageOverview, meWithRole, ORG_ID, seedState } from "./fake-api";
import { manyUsageRows, usageAtTheLimit, usageByDepartment, usageFirstDay, usageNone } from "./fakes/usage-overview";
import { renderApp, screen, settle } from "./render";

/*
 * Configurações › IA e uso › Consumo (ADR 0296, addendum of 2026-12-23): in a line, whether the agents' AI lasts until
 * it renews; then the period as one page, its number and its days by agent, by model or by account, each of them a
 * press away from having the page to itself. An account opens with its limits now. The period leaves as a picture or as
 * a story, by the person's hand alone.
 */

const realPng = posterPicture.png;
const realSave = fileSaver.save;
const realObjectUrl = URL.createObjectURL;
const sizes = (["clientWidth", "clientHeight"] as const).map(
  (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const,
);
afterEach(() => {
  cleanup();
  posterPicture.png = realPng;
  fileSaver.save = realSave;
  URL.createObjectURL = realObjectUrl;
  for (const [name, was] of sizes) {
    if (was) Object.defineProperty(HTMLElement.prototype, name, was);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  }
});

/** The test page lays nothing out: the element with this class gets the size a screen would give it. */
function laidOut(className: string, width: number, height: number) {
  for (const [name, size] of [
    ["clientWidth", width],
    ["clientHeight", height],
  ] as const)
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get() {
        return (this as HTMLElement).classList.contains(className) ? size : 0;
      },
    });
}

/** Text with Intl's no-break spaces as plain ones ("US$ 77,00"). */
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s/g, " ");
/** An account's limit bars as they are read out: what is left of each window and when it renews. */
const bars = (el: Element) => [...el.querySelectorAll("[role=meter]")].map((m) => m.getAttribute("aria-label"));

/** The open list or menu's `name` in the select called `label`, as a person picks it with the keys. */
async function pick(label: string, name: string | RegExp) {
  const select = screen().getByRole("combobox", { name: label });
  select.focus();
  await act(async () => fireEvent.keyDown(select, { key: "Enter" }));
  await act(async () => fireEvent.click(screen().getByRole("option", { name })));
  await settle(6);
}

const press = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};

type Api = ReturnType<typeof createFakeApi>;
async function openUsage(api: Api = createFakeApi(seedState())) {
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api });
  await settle(6);
}
const status = () => screen().getByRole("region", { name: "Situação" });
const period = () => screen().getByRole("region", { name: "Quanto foi usado" });
const say = () => text(period().querySelector(".uso-say"));
const by = (name: string) => press(within(period()).getByRole("radio", { name }));
const rows = (name: string) =>
  within(within(period()).getByRole("list", { name }))
    .getAllByRole("listitem")
    .map((li) => text(li.querySelector(".uso-cut__name")));

/** The rows of the dialog with every account: each row's name, and the heading of the ones the period didn't use. */
const accountRows = (list: HTMLElement) =>
  [...list.querySelectorAll(".ac-setrow__title, .ac-grouphead")].map((el) =>
    el.matches(".ac-grouphead")
      ? `# ${el.querySelector(".ac-grouphead__title")?.firstChild?.textContent} ${el.querySelector(".ac-grouphead__count")?.textContent}`
      : el.textContent,
  );

test("the answer in a line, then the period: its number, who used it, its numbers and its hours", async () => {
  await openUsage();
  const tabs = within(screen().getByRole("tablist", { name: "IA e uso" })).getAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["Contas", "Agentes", "Consumo", "Pessoas"]);
  expect(tabs[2]?.getAttribute("aria-selected")).toBe("true");
  // Every account and this month, until one is picked.
  expect(screen().getByRole("combobox", { name: "Conta" }).textContent).toBe("Todas as contas");
  expect(screen().getByRole("combobox", { name: "Período" }).textContent).toBe("Este mês");

  expect(text(status())).toMatch(/^Tudo certo .+ aguenta até renovar\.$/);
  // Nothing runs out: nothing to press.
  expect(within(status()).queryAllByRole("button")).toHaveLength(0);

  expect(say()).toMatch(/ até agora[\d,]+ (mil|mi)tokens em [\d.]+ respostas\d+% a mais que nos mesmos dias de /);
  expect(within(period()).getByRole("img", { name: "Tokens por dia e por agente" })).toBeTruthy();
  expect(rows("Por agente")).toEqual(["Ada", "Atlas"]);
  // Both fit: no list to open.
  expect(within(period()).queryByRole("button", { name: /Ver mais/ })).toBeNull();
  const facts = [...document.querySelectorAll(".uso-facts > div")].map(text);
  expect(facts.map((f) => f.match(/^(Dia recorde|Da meia-noite às 7h|Por resposta|Pago pela chave)/)?.[0])).toEqual([
    "Dia recorde",
    "Da meia-noite às 7h",
    "Por resposta",
    "Pago pela chave",
  ]);
  expect(facts[3]).toBe("Pago pela chaveUS$ 1,00");
  expect(text(document.body)).not.toContain("≈");
  expect(text(screen().getByRole("region", { name: "Quando o time trabalha" }))).toMatch(
    /Pico: .+, \d\d:00\. \d+% das respostas saem fora do horário comercial\./,
  );
  expect(text(screen().getByRole("region", { name: "Por dentro dos tokens" }))).toContain("Lido do cache");

  await by("Modelos");
  expect(rows("Por modelo")).toEqual(["Opus 5.5", "Sonnet 5.5"]);
  expect(within(period()).getByRole("img", { name: "Tokens por dia e por modelo" })).toBeTruthy();
  await by("Contas");
  expect(rows("Por conta")).toEqual(["A conta que os seus agentes dividem", "Chave de API"]);
  // An account's row says its tightest limit now.
  expect(text(within(period()).getByRole("button", { name: /^A conta que os seus/ }))).toMatch(/38%.+renova em 2 h/);
});

test("a press leaves one agent alone on the page, another press gives the page back", async () => {
  await openUsage();
  const all = say();
  const ada = () => within(period()).getByRole("button", { name: /^Ada/ });
  await press(ada());
  expect(ada().getAttribute("aria-pressed")).toBe("true");
  expect(say()).toMatch(/^Ada[\d,]+ (mil|mi)tokens em [\d.]+ respostas80% do uso do time/);
  expect(within(period()).getByRole("link", { name: "Ver detalhes" }).getAttribute("href")).toContain(
    `/agents/${ADA_ID}?tab=usage`,
  );
  expect(screen().getByRole("region", { name: "Quando Ada trabalha" })).toBeTruthy();
  // The pointer on another one shows it for as long as it is there.
  const atlas = within(period()).getByRole("button", { name: /^Atlas/ });
  await act(async () => fireEvent.pointerEnter(atlas, { pointerType: "mouse" }));
  expect(say()).toStartWith("Atlas");
  await act(async () => fireEvent.pointerLeave(within(period()).getByRole("list", { name: "Por agente" })));
  expect(say()).toStartWith("Ada");
  await press(ada());
  expect(say()).toBe(all);
  // Another way to look starts whole.
  await press(ada());
  await by("Modelos");
  expect(say()).toBe(all);
});

test("the days' chart: the keys walk it, each day says its own total and who used it", async () => {
  laidOut("uso-days", 600, 400);
  await openUsage(createFakeApi(manyUsageRows(seedState())));
  await pick("Período", "Últimos 7 dias");
  const chart = within(period()).getByRole("img", { name: "Tokens por dia e por agente" });
  const tip = () => text(chart.querySelector(".uso-tip"));
  expect(tip()).toBe("");
  await act(async () => fireEvent.focus(chart));
  // From today, the biggest first; the folded agents are one part.
  expect(tip()).toContain("Ada");
  expect(tip()).toContain("+7 agentes");
  const today = tip();
  await act(async () => fireEvent.keyDown(chart, { key: "ArrowLeft" }));
  expect(tip()).not.toBe(today);
  expect(chart.querySelector(".uso-days__record")).toBeNull();
  await act(async () => fireEvent.blur(chart));
  // With nobody on it, the record day's face and number are back.
  expect(text(chart.querySelector(".uso-days__record"))).toMatch(/\d+ mil$/);
});

test("by department, only where the workspace has them: tokens and shares, each under its own mark", async () => {
  laidOut("uso-days", 600, 400);
  await openUsage(createFakeApi(manyUsageRows(seedState())));
  const ways = () =>
    within(period())
      .getAllByRole("radio")
      .map((r) => r.textContent);
  expect(ways()).toEqual(["Agentes", "Modelos", "Contas"]);
  cleanup();

  // Departments that hold only channels split nothing.
  const channelsOnly = usageByDepartment(seedState());
  channelsOnly.agentGroups = channelsOnly.agentGroups?.map((g) => ({ ...g, agentIds: [] }));
  await openUsage(createFakeApi(channelsOnly));
  expect(ways()).toEqual(["Agentes", "Modelos", "Contas"]);
  cleanup();

  await openUsage(createFakeApi(usageByDepartment(seedState())));
  expect(ways()).toEqual(["Agentes", "Setores", "Modelos", "Contas"]);
  const all = say();
  await by("Setores");
  expect(rows("Por setor")).toEqual(["Engenharia", "Atendimento", "Sem setor"]);
  // The same month and the same total.
  expect(say()).toBe(all);
  const list = within(period()).getByRole("list", { name: "Por setor" });
  const shares = [...list.querySelectorAll(".uso-cut__share")].map(text);
  expect(shares).toEqual(["64%", "22%", "14%"]);
  expect(list.querySelectorAll(".uso-cut__lead > .ac-rolemark")).toHaveLength(3);
  expect(text(list)).not.toContain("$");
  const chart = within(period()).getByRole("img", { name: "Tokens por dia e por setor" });
  expect(chart.querySelector(".uso-days__record > .ac-rolemark")).toBeTruthy();

  await press(within(list).getByRole("button", { name: /^Engenharia/ }));
  expect(say()).toMatch(/^Engenharia.+ respostas64% do uso do time\s*$/);
  expect(within(period()).queryByRole("link", { name: "Ver detalhes" })).toBeNull();
  expect(text(document.querySelector(".uso-facts"))).not.toContain("$");
});

test("one account's view: its limits now with its window's chart, its own use by agent and by model", async () => {
  const asked: (string | null)[] = [];
  const api = createFakeApi(seedState());
  const overview = api.orgs.usageOverview;
  api.orgs.usageOverview = async (orgId, period, account) => {
    asked.push(account ?? null);
    return overview(orgId, period, account);
  };
  await openUsage(api);
  await by("Contas");
  await press(within(period()).getByRole("button", { name: /^A conta que os seus/ }));
  expect(screen().getByRole("combobox", { name: "Conta" }).textContent).toBe("A conta que os seus agentes dividem");
  expect(text(status())).toMatch(/aguenta até renovar\.$/);
  // Every window it has now, and the tightest one's line so far with who used it.
  const limits = screen().getByRole("region", { name: "Limites agora" });
  expect(text(limits)).toContain("62%");
  expect(text(limits)).toContain("41%");
  expect(within(limits).getByRole("img", { name: /até agora e no ritmo de hoje$/ })).toBeTruthy();
  const who = within(limits).getByRole("list", { name: "Quem usou até agora" });
  expect(within(who).getAllByRole("listitem").map(text)).toEqual(["Ada 30%", "Atlas 11%"]);
  // Its own use, with no list by account; the pictures are of the whole workspace.
  expect(
    within(period())
      .getAllByRole("radio")
      .map((r) => r.textContent),
  ).toEqual(["Agentes", "Modelos"]);
  await press(within(period()).getByRole("button", { name: /^Ada/ }));
  expect(say()).toContain("80% do uso desta conta");
  expect(screen().queryByRole("button", { name: "Compartilhar" })).toBeNull();
  // Back to every account.
  await pick("Conta", "Todas as contas");
  expect(screen().getByRole("button", { name: "Compartilhar" })).toBeTruthy();
  expect(asked).toEqual([null, `00000000-0000-4000-8000-0000000000d1:claude_code:computer`, null]);
});

test("the API's view and one never used say why there is no answer", async () => {
  await openUsage();
  await by("Contas");
  await press(within(period()).getByRole("button", { name: /^Chave de API/ }));
  expect(screen().getByRole("combobox", { name: "Conta" }).textContent).toBe("Chave de API");
  expect(screen().queryByRole("region", { name: "Situação" })).toBeNull();
  expect(screen().getByText("Nenhum agente pensa pela API agora.")).toBeTruthy();
  expect(screen().queryByRole("region", { name: "Limites agora" })).toBeNull();
  // What a key charged is a price, never an estimate.
  expect(text(document.querySelector(".uso-facts > div:last-child"))).toBe("Pago pela chaveUS$ 1,00");

  await pick("Conta", /^ChatGPT/);
  expect(text(screen().getByRole("region", { name: "Limites agora" }))).toContain("12%");
  expect(screen().getByText("Nenhum uso de IA nesse período.")).toBeTruthy();
});

test("an account that is gone shows every account again", async () => {
  const state = seedState();
  // The account was removed between the list and the pick: the server knows nothing of it.
  state.usageOverviewOf = (money, period, account) => {
    const view = fakeUsageOverview(money, period);
    return {
      ...view,
      account,
      tokens: 0,
      outlook: null,
      sources: view.sources?.filter((s) => s.key !== account),
    };
  };
  await openUsage(createFakeApi(state));
  await pick("Conta", /^ChatGPT/);
  expect(screen().getByRole("combobox", { name: "Conta" }).textContent).toBe("Todas as contas");
  expect(rows("Por agente")).toEqual(["Ada", "Atlas"]);
});

test("a long list folds past five rows and opens whole, with a search and what the keys charged for each", async () => {
  await openUsage(createFakeApi(manyUsageRows(seedState())));
  expect(rows("Por agente")).toEqual(["Ada", "Atlas", "Bea", "Caio", "+7 agentes"]);
  const more = within(period()).getByRole("button", { name: /Ver mais.*Por agente/ });
  more.focus();
  await press(more);
  const agents = within(screen().getByRole("dialog", { name: "Por agente" }));
  expect(agents.getAllByRole("listitem")).toHaveLength(11);
  const search = agents.getByRole("searchbox", { name: "Buscar agente" });
  await act(async () => fireEvent.change(search, { target: { value: "JADE" } }));
  expect(agents.getAllByRole("listitem")).toHaveLength(1);
  expect(text(agents.getByText("Jade").closest("li"))).toContain("1% · US$ 0,01");
  await act(async () => fireEvent.change(search, { target: { value: "zzzz" } }));
  expect(agents.getByText("Nada encontrado com “zzzz”.")).toBeTruthy();
  await press(agents.getByRole("button", { name: "Fechar" }));
  expect(screen().queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(more);

  await by("Modelos");
  expect(rows("Por modelo")).toEqual(["Opus 5.5", "GPT-5.5", "Sonnet 5.5", "Grok 4.7", "Outros 2 modelos"]);
  await press(within(period()).getByRole("button", { name: /Ver mais.*Por modelo/ }));
  const models = within(screen().getByRole("dialog", { name: "Por modelo" }));
  expect(models.getAllByRole("listitem")).toHaveLength(6);
  // Six names are read at a glance.
  expect(models.queryByRole("searchbox")).toBeNull();
  expect(text(models.getByText("MiniMax M3").closest("li"))).toContain("1% · US$ 0,01");
});

test("a member sees shares and no amount, and searches a long list of raw model ids", async () => {
  const state = seedState();
  meWithRole(state, []);
  const long = `custom-${"ab".repeat(30)}`;
  state.usageOverview = (money, period) => {
    const view = fakeUsageOverview(money, period);
    const models = Array.from({ length: 40 }, (_, i) => ({
      key: i === 0 ? long : `model-${i}`,
      label: null,
      provider: "openai",
      tokens: view.tokens / 40,
    }));
    return { ...view, models, agents: [] };
  };
  await openUsage(createFakeApi(state));
  // No agent in their sight: the period by model.
  expect(within(period()).queryByRole("radio", { name: "Agentes" })).toBeNull();
  expect(rows("Por modelo")[0]).toBe(long);
  expect(text(document.querySelector(".uso-page"))).not.toContain("$");
  await press(within(period()).getByRole("button", { name: /Ver mais.*Por modelo/ }));
  const dialog = within(screen().getByRole("dialog", { name: "Por modelo" }));
  expect(dialog.getAllByRole("listitem")).toHaveLength(40);
  const search = dialog.getByRole("searchbox", { name: "Buscar modelos" });
  await act(async () => fireEvent.change(search, { target: { value: "model-39" } }));
  expect(text(dialog.getByRole("listitem"))).toContain("2,5%");
  expect(text(dialog.getByRole("listitem"))).not.toContain("$");
});

test("a plan that runs out says when, leaves connecting another to the page header and opens its own limits", async () => {
  const state = seedState();
  state.usageOverview = (money, period) => {
    const view = fakeUsageOverview(money, period);
    const outlook = view.outlook;
    if (!outlook) return view;
    const full = new Date(Date.now() + 26 * 3_600_000).toISOString();
    return { ...view, billedUsd: 0, outlook: { ...outlook, short: true, used: 80, ends: 140, full } };
  };
  await openUsage(createFakeApi(state));
  expect(text(status())).toMatch(/^Vai faltar .+ chega ao limite .+, por volta das .+ Só renova /);
  expect(within(status()).queryByRole("button", { name: "Conectar uma IA" })).toBeNull();
  // The plans cover it all: no amount paid by a key.
  expect(text(document.querySelector(".uso-facts"))).not.toContain("$");
  await press(within(status()).getByRole("button", { name: "Ver detalhes" }));
  expect(screen().getByRole("combobox", { name: "Conta" }).textContent).toBe("A conta que os seus agentes dividem");
  expect(within(status()).queryByRole("button", { name: "Ver detalhes" })).toBeNull();
});

test("another period asks for its own numbers, for the account picked too", async () => {
  const asked: [UsageOverviewPeriod, string | null][] = [];
  const api = createFakeApi(manyUsageRows(seedState()));
  const overview = api.orgs.usageOverview;
  api.orgs.usageOverview = async (orgId, period, account) => {
    asked.push([period ?? "month", account ?? null]);
    return overview(orgId, period, account);
  };
  await openUsage(api);
  await pick("Período", "Últimos 7 dias");
  expect(say()).toStartWith("Últimos 7 dias");
  await press(within(period()).getByRole("button", { name: /Ver mais.*Por agente/ }));
  expect(text(screen().getByRole("dialog", { name: "Por agente" }))).toContain("Últimos 7 dias");
  await act(async () => fireEvent.keyDown(screen().getByRole("dialog"), { key: "Escape" }));
  await settle();
  await pick("Conta", /^ChatGPT/);
  expect(asked).toEqual([
    ["month", null],
    ["last7", null],
    ["last7", `00000000-0000-4000-8000-0000000000d2:codex:00000000-0000-4000-8000-0000000000e1`],
  ]);
});

test("the usage summary refreshes while open and skips polling in a hidden browser tab", async () => {
  const api = createFakeApi(seedState());
  const overview = spyOn(api.orgs, "usageOverview");
  const workspace = spyOn(api.orgs, "overview");
  const plans = spyOn(api.orgs, "planUsage");
  const breakdown = spyOn(api.orgs, "usageReport");
  // The two that add up the whole period's calls on every read, then the two light ones.
  const reads = () => [overview, plans, workspace, breakdown].map((read) => read.mock.calls.length);
  const MINUTE = 60_000;

  // Run the callbacks scheduled every `every` ms without advancing the rest of the app's timers.
  const scheduled = spyOn(globalThis, "setInterval");
  const cleared = spyOn(globalThis, "clearInterval");
  const tick = (every: number) =>
    act(async () => {
      const active = scheduled.mock.calls.filter(([, ms], i) => {
        const timer = scheduled.mock.results[i]?.value;
        return ms === every && !cleared.mock.calls.some(([id]) => id === timer);
      });
      for (const [callback] of active) callback();
    });
  const isServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  focusManager.setFocused(true);
  try {
    const { services } = await renderApp(`/org/${ORG_ID}/settings/usage?tab=people`, { api });
    // As the app runs, set before the tab mounts: what was just read is not read again (the test's client leaves it out).
    const { queries } = services.queryClient.getDefaultOptions();
    services.queryClient.setDefaultOptions({ queries: { ...queries, staleTime: STALE_MS } });
    await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name: "Consumo" }), { button: 0 }));
    await settle();
    const first = reads();
    expect(first.every((n) => n > 0)).toBe(true);
    await tick(MINUTE);
    await settle();
    expect(reads()).toEqual(first.map((n, i) => n + (i < 2 ? 0 : 1)));
    await tick(5 * MINUTE);
    await settle();
    const refreshed = first.map((n) => n + 1);
    expect(reads()).toEqual(refreshed);

    focusManager.setFocused(false);
    await tick(MINUTE);
    await tick(5 * MINUTE);
    expect(reads()).toEqual(refreshed);
    // Back at once: nothing is stale yet. Back a minute later: everything is.
    await act(async () => focusManager.setFocused(true));
    await settle();
    expect(reads()).toEqual(refreshed);
    focusManager.setFocused(false);
    setSystemTime(Date.now() + MINUTE);
    await act(async () => focusManager.setFocused(true));
    await settle();
    expect(reads()).toEqual(refreshed.map((n) => n + 1));

    await pick("Conta", /^ChatGPT/);
    const picked = overview.mock.calls.at(-1);
    expect(picked?.[2]).toContain(":codex:");
    // One account's view shows no API cards: only the overview, and the read that says whether they would show.
    const accountReads = reads();
    await tick(MINUTE);
    await tick(5 * MINUTE);
    await settle();
    expect(overview.mock.calls.at(-1)).toEqual(picked);
    expect(reads()).toEqual(accountReads.map((n, i) => n + (i % 2 ? 0 : 1)));

    const people = screen().getByRole("tab", { name: "Pessoas" });
    await act(async () => fireEvent.mouseDown(people, { button: 0 }));
    expect(people.getAttribute("aria-selected")).toBe("true");
    const left = reads();
    await tick(MINUTE);
    await tick(5 * MINUTE);
    expect(reads()).toEqual(left);
  } finally {
    cleanup();
    setSystemTime();
    focusManager.setFocused(undefined);
    environmentManager.setIsServer(() => isServer);
    scheduled.mockRestore();
    cleared.mockRestore();
  }
});

test("at the limit: every account says where it stands, one seat's logins as one, makers that don't tell say so", async () => {
  await openUsage(createFakeApi(usageAtTheLimit(seedState())));
  expect(text(status())).toMatch(/^No limite .+ está no limite até renovar, /);
  await by("Contas");
  await press(within(period()).getByRole("button", { name: /Ver mais.*Por conta/ }));
  const accounts = screen().getByRole("dialog", { name: "Por conta" });
  expect(accountRows(accounts)).toEqual([
    "lena@example.com",
    "Claude (ana@example.com)",
    "Chave de API",
    "Conta sem nome",
    "# Sem uso nesse período 4",
    "Claude (dora@example.com)",
    "ChatGPT",
    "OpenCode Go",
    "gemino",
  ]);
  const row = (name: RegExp) => within(accounts).getByRole("button", { name });
  // At its limit, in red.
  const lena = row(/^lena@/);
  expect(text(lena.querySelector(".uso-acc__state"))).toMatch(/^No limite até .+ · atualizado há /);
  expect(lena.querySelector(".uso-acc__state")?.getAttribute("data-level")).toBe("limited");
  expect(bars(lena)).toEqual(["5 horas: 65% livre, renova em 3 h", "Semana: 0% livre, renova em 1 d 20 h"]);
  expect(lena.querySelector("[role=meter][data-level=limited]")?.getAttribute("aria-valuenow")).toBe("0");
  // The API's month at this pace, after what it spent.
  expect(text(row(/^Chave de API/))).toContain("US$ 2,74 de US$ 100 · ~US$ 6,60 no fim do mês");
  expect(
    row(/^Chave de API/)
      .querySelector("[role=meter]")
      ?.getAttribute("aria-valuetext"),
  ).toBe("97% livre");
  // A maker that doesn't tell its usage says so, never an empty row.
  expect(text(row(/^Conta sem nome/))).toContain("não mostra o uso por aqui");
  // Gemini's usage is read: its row never says Google doesn't share it.
  expect(text(row(/^gemino/))).not.toContain("não mostra o uso por aqui");
  // The same seat's three logins on three computers are one row, its newest reading the one it shows.
  const dora = row(/^Claude \(dora@/);
  expect(text(dora)).toContain("Team · 3 logins");
  expect(text(dora)).toContain("números antigos");
  // A row opens the account's own view: the week at its limit, who used it.
  await press(lena);
  expect(screen().queryByRole("dialog")).toBeNull();
  const limits = screen().getByRole("region", { name: "Limites agora" });
  const who = within(limits).getByRole("list", { name: "Quem usou até agora" });
  expect(within(who).getAllByRole("listitem").map(text)).toEqual(["Mila 62%", "Sol 30%", "Didi 8%"]);
  // The line over the page says it is at the limit and until when: its limits don't say it again.
  expect(text(status())).toMatch(/^No limite .+ renovar/);
  expect(text(limits)).not.toContain("No limite");
});

test("the first day: what a square of its column is worth, and no numbers to compare yet", async () => {
  laidOut("uso-days", 600, 400);
  await openUsage(createFakeApi(usageFirstDay(seedState())));
  expect(say()).toMatch(/^Primeiro dia/);
  expect(text(period())).toMatch(/Cada quadrado são [\d.,]+( mil)? tokens/);
  expect(document.querySelector(".uso-facts")).toBeNull();
  expect(screen().queryByRole("button", { name: "Compartilhar" })).toBeNull();
});

test("a period nobody used keeps the accounts' limits now, and has no picture to share", async () => {
  await openUsage(createFakeApi(usageNone(seedState())));
  expect(screen().getByText("Nenhum uso de IA nesse período.")).toBeTruthy();
  expect(bars(screen().getByRole("button", { name: /^ChatGPT/ }))).toEqual(["5 horas: 88% livre, renova em 3 h"]);
  expect(screen().queryByRole("button", { name: "Retrospectiva" })).toBeNull();
});

/** Every picture asked for, answered at once. */
function pictures() {
  const asked: PosterShot[] = [];
  posterPicture.png = async (shot) => {
    asked.push(shot);
    return new Blob(["png"], { type: "image/png" });
  };
  return asked;
}

test("Compartilhar: the picture picked, for where and saying what the person chose, saved as a file", async () => {
  const asked = pictures();
  const saved: string[] = [];
  URL.createObjectURL = () => "blob:usage";
  fileSaver.save = (_url, name) => saved.push(name);
  await openUsage(createFakeApi(manyUsageRows(seedState())));
  await press(screen().getByRole("button", { name: "Compartilhar" }));
  const dialog = within(screen().getByRole("dialog", { name: "Compartilhar" }));
  expect(
    within(dialog.getByRole("radiogroup", { name: "Imagem" }))
      .getAllByRole("radio")
      .map(text),
  ).toEqual(["Cidade", "Time", "Madrugada", "Recibo"]);
  // Money stays out until it is asked for.
  const money = dialog.getByRole("switch", { name: "Valor em dólar" });
  expect(money.getAttribute("aria-checked")).toBe("false");
  await press(dialog.getByRole("radio", { name: "Time" }));
  await press(dialog.getByRole("radio", { name: "Story" }));
  await press(dialog.getByRole("radio", { name: "Dia" }));
  const says = () => dialog.getByRole("img").getAttribute("aria-label");
  expect(says()).toBe("Time: Ada carregou o time nas costas.");
  // Without the names, the picture's words for who can't see it name nobody either.
  await press(dialog.getByRole("switch", { name: "Nome dos agentes" }));
  expect(says()).toBe("Time: Um agente carregou o time nas costas.");
  await press(dialog.getByRole("button", { name: "Baixar" }));
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({
    id: "team",
    format: "story",
    look: { night: false, workspace: true, names: false, cost: false },
  });
  expect(saved).toEqual([expect.stringMatching(/^agentes-chat-\d{4}-\d\d-team\.png$/)]);
});

test("on a phone the pictures are offered beside the number, apart from the choices", async () => {
  const media = spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("max-width"),
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  try {
    await openUsage();
    const page = within(screen().getByRole("region", { name: "Quanto foi usado" }));
    expect(screen().getAllByRole("button", { name: "Compartilhar" })).toHaveLength(1);
    await press(page.getByRole("button", { name: "Compartilhar" }));
    expect(screen().getByRole("dialog", { name: "Compartilhar" })).toBeTruthy();
  } finally {
    media.mockRestore();
  }
});

test("a member's pictures never offer an amount", async () => {
  const state = seedState();
  meWithRole(state, []);
  await openUsage(createFakeApi(state));
  await press(screen().getByRole("button", { name: "Compartilhar" }));
  expect(screen().getByRole("switch", { name: "Nome do workspace" })).toBeTruthy();
  expect(screen().queryByRole("switch", { name: "Valor em dólar" })).toBeNull();
});

test("Mandar numa conversa posts the picture in the conversation picked, and in no other", async () => {
  pictures();
  const api = createFakeApi(seedState());
  const posted: { channel: string; body: string; files: number }[] = [];
  const post = api.chat.post;
  api.chat.post = async (orgId, channelId, input) => {
    posted.push({ channel: channelId, body: input.body, files: input.attachments?.length ?? 0 });
    return post(orgId, channelId, input);
  };
  await openUsage(api);
  await press(screen().getByRole("button", { name: "Compartilhar" }));
  await press(screen().getByRole("button", { name: "Mandar numa conversa" }));
  const places = within(screen().getByRole("dialog", { name: "Mandar numa conversa" }));
  expect(posted).toEqual([]);
  await press(places.getByRole("button", { name: /general/ }));
  expect(posted).toEqual([{ channel: expect.any(String), body: "", files: 1 }]);
  expect(screen().queryByRole("dialog", { name: "Mandar numa conversa" })).toBeNull();
  expect(screen().getByRole("dialog", { name: "Compartilhar" })).toBeTruthy();
});

test("Retrospectiva: the arrows turn its pictures, and the one on screen goes to be shared", async () => {
  await openUsage();
  await press(screen().getByRole("button", { name: "Retrospectiva" }));
  const recap = () => within(screen().getByRole("dialog", { name: "Retrospectiva" }));
  const picture = () => recap().getByRole("img").getAttribute("aria-label");
  expect(picture()).toStartWith("Cidade: ");
  expect((recap().getByRole("button", { name: "Anterior" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => fireEvent.keyDown(window, { key: "ArrowRight" }));
  await settle();
  expect(picture()).toBe("Time: Ada carregou o time nas costas.");
  await press(recap().getByRole("button", { name: "Próxima" }));
  expect(picture()).toMatch(/^Madrugada: \d+ respostas? enquanto a gente dormia\.$/);
  await press(recap().getByRole("button", { name: "Compartilhar esta" }));
  expect(screen().queryByRole("dialog", { name: "Retrospectiva" })).toBeNull();
  const share = within(screen().getByRole("dialog", { name: "Compartilhar" }));
  expect(share.getByRole("radio", { name: "Madrugada" }).getAttribute("aria-checked")).toBe("true");
});

test("an older server, which says neither who used each day nor the hours, still shows the period", async () => {
  const api = createFakeApi(seedState());
  const overview = api.orgs.usageOverview;
  api.orgs.usageOverview = async (orgId, period, account) => {
    const { hours: _h, savedUsd: _s, ...view } = await overview(orgId, period, account);
    return {
      ...view,
      days: view.days.map(({ agents: _a, ...day }) => day),
      agents: view.agents.map(({ hours: _1, kinds: _2, responses: _3, savedUsd: _4, ...a }) => a),
    };
  };
  await openUsage(api);
  expect(rows("Por agente")).toEqual(["Ada", "Atlas"]);
  expect(screen().queryByRole("region", { name: "Quando o time trabalha" })).toBeNull();
  await press(within(period()).getByRole("button", { name: /^Ada/ }));
  expect(say()).toMatch(/^Ada[\d,]+ (mil|mi)tokens80% do uso do time/);
});

test("under the line, a bar a day split by agent; the legend's pointer keeps one agent's pieces", async () => {
  laidOut("uso-burn__plot", 600, 0);
  await openUsage(createFakeApi(usageAtTheLimit(seedState())));
  await press(within(status()).getByRole("button", { name: "Ver detalhes" }));
  const limits = screen().getByRole("region", { name: "Limites agora" });
  const plot = limits.querySelector(".uso-burn__plot") as HTMLElement;
  // The bars stand for the area under the line: no shading under it.
  expect(plot.querySelector(".uso-burn__area")).toBeNull();
  const days = [...plot.querySelectorAll<HTMLElement>(".uso-burn__bar")];
  expect(days.length).toBeGreaterThan(1);
  // Each piece in its agent's tone, as tall as its share of the day.
  const pieces = (bar: HTMLElement | undefined) => [...(bar?.querySelectorAll<HTMLElement>(":scope > i") ?? [])];
  const day = days.find((b) => pieces(b).length === 3);
  expect(pieces(day).map((i) => i.style.getPropertyValue("--c") !== "")).toEqual([true, true, true]);
  const tall = pieces(day).reduce((sum, i) => sum + Number.parseFloat(i.style.height), 0);
  expect(tall).toBeCloseTo(100, 5);
  // The pointer on a face in the legend fades the other agents' pieces and faces.
  const who = within(limits).getByRole("list", { name: "Quem usou até agora" });
  const [mila, sol] = within(who).getAllByRole("listitem");
  await act(async () => fireEvent.pointerEnter(mila as HTMLElement));
  expect(sol?.dataset.dim).toBe("true");
  expect(mila?.dataset.dim).toBeUndefined();
  expect(pieces(day).map((i) => i.dataset.dim)).toEqual([undefined, "true", "true"]);
  await act(async () => fireEvent.pointerLeave(who));
  expect(pieces(day).every((i) => i.dataset.dim === undefined)).toBe(true);
});

test("the chart's words never land on each other: the end goes under its point, else nowhere", () => {
  const base = { width: 600, height: 220, line: 16, nowWidth: 80, endWidth: 70, renew: false, tag: null };
  // Far apart: each over its point.
  const apart = burnMarks({ ...base, now: [200, 120], end: [600, 60] });
  expect(apart.now).toMatchObject({ left: 112, top: 102 });
  // The end's words keep to the plot's right edge.
  expect(apart.end).toMatchObject({ left: 530, top: 34 });
  // Near each other at one height: the end goes under its point.
  const near = burnMarks({ ...base, now: [560, 60], end: [600, 58] });
  expect(near.end?.top).toBe(66);
  // Just under the limit: over its point the limit's line would run through the words.
  expect(burnMarks({ ...base, now: [200, 120], end: [600, 60], limit: 42 }).end?.top).toBe(68);
  // At the plot's left edge "agora" goes to the right of its point.
  expect(burnMarks({ ...base, now: [20, 120], end: null }).now?.left).toBe(28);
  // At the limit, when it renews goes low at the end, clear of "agora".
  const renew = burnMarks({ ...base, now: [300, 40], end: null, renew: true });
  expect(renew.end).toMatchObject({ left: 530, top: 196 });
  expect(burnMarks({ ...base, now: [590, 210], end: null, renew: true }).end).toBeNull();
  // Over today's bar, where the limit was reached, it goes just above the bar; a bar off to the side changes nothing.
  const today = { left: 540, top: 150, width: 30, height: 70 };
  const aside = { left: 400, top: 60, width: 30, height: 160 };
  expect(burnMarks({ ...base, now: [520, 40], end: null, renew: true, bars: [aside, today] }).end).toMatchObject({
    left: 530,
    top: 130,
  });
  expect(burnMarks({ ...base, now: [300, 40], end: null, renew: true, bars: [aside] }).end?.top).toBe(196);
});
