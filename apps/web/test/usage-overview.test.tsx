import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { UsageOverviewPeriod } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { burnMarks } from "../src/components/usage/burn-marks";
import { createFakeApi, fakeUsageOverview, meWithRole, ORG_ID, seedState } from "./fake-api";
import { manyUsageRows, usageAtTheLimit } from "./fakes/usage-overview";
import { renderApp, screen, settle } from "./render";

/*
 * Configurações › IA e uso › Consumo (ADR 0296): it answers whether the agents' AI lasts until it renews, then
 * how much was used in a period, by account, model and agent; what bills per use stays under it. An account picked
 * there (addendum of 2026-12-14) narrows it all to that account: its window's chart, its limits, its own use.
 */

afterEach(() => cleanup());

/** Text with Intl's no-break spaces as plain ones ("US$ 77,00"). */
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s/g, " ");
/** An account's limit bars as they are read out: what is left of each window and when it renews. */
const bars = (el: Element) => [...el.querySelectorAll("[role=meter]")].map((m) => m.getAttribute("aria-label"));

/** Picks `name` in the select called `label`, as a person does with the keys. */
async function pick(label: string, name: string | RegExp) {
  const select = screen().getByRole("combobox", { name: label });
  select.focus();
  await act(async () => fireEvent.keyDown(select, { key: "Enter" }));
  await act(async () => fireEvent.click(screen().getByRole("option", { name })));
  await settle(6);
}

/** The rows of the list by account: each row's name, and the heading of the ones the period didn't use. */
const accountRows = (list: HTMLElement) =>
  [...list.querySelectorAll(".ac-setrow__title, .ac-grouphead")].map((el) =>
    el.matches(".ac-grouphead")
      ? `# ${el.querySelector(".ac-grouphead__title")?.firstChild?.textContent} ${el.querySelector(".ac-grouphead__count")?.textContent}`
      : el.textContent,
  );

test("Consumo: the answer, then how much was used by account, model and agent", async () => {
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api: createFakeApi(seedState()) });
  await settle(6);
  const tabs = within(screen().getByRole("tablist", { name: "IA e uso" })).getAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["Contas", "Agentes", "Consumo", "Pessoas"]);
  expect(tabs[2]?.getAttribute("aria-selected")).toBe("true");
  // Every account and this month, until one is picked.
  expect(screen().getByRole("combobox", { name: "Conta" }).textContent).toBe("Todas as contas");
  expect(screen().getByRole("combobox", { name: "Período" }).textContent).toBe("Este mês");

  const answer = screen().getByRole("region", { name: "Situação" });
  expect(text(answer)).toContain("Tudo certo");
  expect(within(answer).getByRole("heading", { level: 2 }).textContent).toMatch(/aguenta até renovar\.$/);
  // Its window's chart is the account's own view, a click away.
  expect(within(answer).queryByRole("img")).toBeNull();
  expect(within(answer).getByRole("button", { name: "Ver detalhes" })).toBeTruthy();
  // Nothing runs out: no way to connect another account here.
  expect(within(answer).queryByRole("button", { name: "Adicionar outra conta" })).toBeNull();

  const used = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(text(used)).toMatch(/tokens em \S+/);
  expect(text(used)).toContain("≈ US$ 77,00 pelo preço da API: US$ 1,00 pagos pela chave, o resto já vem nos planos.");
  expect(within(used).getByRole("img", { name: "Tokens por dia e por conta" })).toBeTruthy();
  // Every account by its share, in the chart's tones, with where it stands now; the one the period didn't use after.
  const accounts = within(used).getByRole("region", { name: "Por conta" });
  expect(accountRows(accounts)).toEqual([
    "A conta que os seus agentes dividem",
    "Chave de API",
    "# Sem uso nesse período 1",
    "ChatGPT",
  ]);
  const shared = within(accounts).getByRole("button", { name: /^A conta que os seus agentes dividem/ });
  expect(text(shared)).toContain("Max · usada por Ada e Atlas");
  // A bar for each window, the shortest first: what is left, in the account's tone, and when it renews.
  expect(bars(shared)).toEqual(["5 horas: 38% livre, renova em 2 h", "Semana: 59% livre, renova em 3 d"]);
  expect(shared.querySelectorAll("[role=meter][data-toned]")).toHaveLength(2);
  expect(text(shared)).toMatch(/96% · ≈ US\$ 76,00 · \d+ respostas/);
  expect(shared.querySelector(".uso-acc__lead i")).toBeTruthy();
  // One the period didn't use keeps its limits, in no tone of the chart's.
  const chatgpt = within(accounts).getByRole("button", { name: /^ChatGPT/ });
  expect(bars(chatgpt)).toEqual(["5 horas: 88% livre, renova em 3 h"]);
  expect(chatgpt.querySelector(".uso-acc__lead i, [data-toned]")).toBeNull();
  // The models' list has no tone of its own here: the chart is by account.
  const lists = within(used)
    .getAllByRole("list")
    .filter((l) => l.matches(".uso-parts"));
  expect(lists.map((l) => [...l.querySelectorAll(".uso-parts__name")].map((n) => n.textContent))).toEqual([
    ["Opus 5.5", "Sonnet 5.5"],
    ["Ada", "Atlas"],
  ]);
  expect(lists[0]?.querySelector(".uso-parts__lead i")).toBeNull();
  expect(within(used).queryByRole("button", { name: /Ver mais/ })).toBeNull();
  expect(text(used)).toContain("Lido do cache");
});

test("one account's view: its window's chart and who used it, its limits now, its own use by model", async () => {
  const asked: (string | null)[] = [];
  const api = createFakeApi(seedState());
  const overview = api.orgs.usageOverview;
  api.orgs.usageOverview = async (orgId, period, account) => {
    asked.push(account ?? null);
    return overview(orgId, period, account);
  };
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api });
  await settle(6);
  const all = Number(
    text(screen().getByRole("region", { name: "Quanto foi usado" }).querySelector(".uso-total__value"))
      .match(/[\d,]+/)?.[0]
      ?.replace(",", "."),
  );
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Ver detalhes" })));
  await settle(6);
  expect(screen().getByRole("combobox", { name: "Conta" }).textContent).toBe("A conta que os seus agentes dividem");
  const answer = screen().getByRole("region", { name: "Situação" });
  expect(within(answer).getByRole("heading", { level: 2 }).textContent).toMatch(/aguenta até renovar\.$/);
  expect(within(answer).getByRole("img", { name: /até agora e no ritmo de hoje$/ })).toBeTruthy();
  const who = within(answer).getByRole("list", { name: "Quem usou até agora" });
  expect(within(who).getAllByRole("listitem").map(text)).toEqual(["Ada 30%", "Atlas 11%"]);
  expect(within(answer).queryByRole("button", { name: "Ver detalhes" })).toBeNull();
  // Every window it has now, the five hours too.
  const limits = screen().getByRole("region", { name: "Limites agora" });
  expect(text(limits)).toContain("62%");
  expect(text(limits)).toContain("41%");
  // Its own use: by day and model, its models, no list by account.
  const used = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(within(used).getByRole("img", { name: "Tokens por dia e por modelo" })).toBeTruthy();
  expect(within(used).queryByRole("region", { name: "Por conta" })).toBeNull();
  const mine = Number(
    text(used.querySelector(".uso-total__value"))
      .match(/[\d,]+/)?.[0]
      ?.replace(",", "."),
  );
  expect(mine).toBeLessThan(all);
  expect(used.querySelector(".uso-parts__lead i")).toBeTruthy();
  // Back to every account.
  await pick("Conta", "Todas as contas");
  expect(screen().getByRole("region", { name: "Por conta" })).toBeTruthy();
  expect(asked).toEqual([null, `00000000-0000-4000-8000-0000000000d1:claude_code:computer`, null]);
});

test("a row of the list by account opens its view; the API's and one never read say why there is no answer", async () => {
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api: createFakeApi(seedState()) });
  await settle(6);
  const accounts = () => screen().getByRole("region", { name: "Por conta" });
  await act(async () => fireEvent.click(within(accounts()).getByRole("button", { name: /^Chave de API/ })));
  await settle(6);
  expect(screen().getByRole("combobox", { name: "Conta" }).textContent).toBe("Chave de API");
  expect(screen().queryByRole("region", { name: "Situação" })).toBeNull();
  expect(screen().getByText("Nenhum agente pensa pela API agora.")).toBeTruthy();
  expect(screen().queryByRole("region", { name: "Limites agora" })).toBeNull();
  expect(text(screen().getByRole("region", { name: "Quanto foi usado" }))).toContain(
    "US$ 1,00 cobrados pela chave de API.",
  );

  // An account the period didn't use: its limits now, and no use to show.
  await pick("Conta", /^ChatGPT/);
  expect(screen().getByRole("combobox", { name: "Conta" }).textContent).toBe("ChatGPT");
  expect(text(screen().getByRole("region", { name: "Limites agora" }))).toContain("12%");
  expect(text(screen().getByRole("region", { name: "Quanto foi usado" }))).toContain("Nenhum uso de IA nesse período.");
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
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api: createFakeApi(state) });
  await settle(6);
  await pick("Conta", /^ChatGPT/);
  expect(screen().getByRole("combobox", { name: "Conta" }).textContent).toBe("Todas as contas");
  expect(screen().getByRole("region", { name: "Por conta" })).toBeTruthy();
});

test("each summary stops at five rows and opens its own list, with the chart's other models separated", async () => {
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api: createFakeApi(manyUsageRows(seedState())) });
  await settle(6);
  const models = within(screen().getByRole("region", { name: "Por modelo" }));
  const agents = within(screen().getByRole("region", { name: "Por agente" }));
  expect(models.getAllByRole("listitem")).toHaveLength(5);
  expect(models.getByText("Outros 2 modelos")).toBeTruthy();
  expect(agents.getAllByRole("listitem")).toHaveLength(5);
  expect(agents.getByText("Dara")).toBeTruthy();
  expect(agents.queryByText("Eli")).toBeNull();

  const byModel = models.getByRole("button", { name: /Ver mais.*Por modelo/ });
  byModel.focus();
  await act(async () => fireEvent.click(byModel));
  await settle();
  const everyModel = screen().getByRole("dialog", { name: "Por modelo" });
  expect(within(everyModel).getAllByRole("listitem")).toHaveLength(6);
  expect(within(everyModel).queryByRole("searchbox")).toBeNull();
  expect(text(everyModel)).not.toContain("Outros");
  expect(text(everyModel)).toContain("Gemini 3 Pro");
  expect(text(within(everyModel).getByText("MiniMax M3").closest("li"))).toContain("1% · ≈ US$ 0,77");
  await act(async () => fireEvent.keyDown(everyModel, { key: "Escape" }));
  await settle();
  expect(screen().queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(byModel);

  const byAgent = agents.getByRole("button", { name: /Ver mais.*Por agente/ });
  await act(async () => fireEvent.click(byAgent));
  await settle();
  const everyAgent = within(screen().getByRole("dialog", { name: "Por agente" }));
  expect(everyAgent.getAllByRole("listitem")).toHaveLength(11);
  expect(everyAgent.getByRole("region", { name: "Por agente" }).tabIndex).toBe(0);
  const search = everyAgent.getByRole("searchbox", { name: "Buscar agente" });
  await act(async () => fireEvent.change(search, { target: { value: "JADE" } }));
  expect(everyAgent.getAllByRole("listitem")).toHaveLength(1);
  expect(text(everyAgent.getByText("Jade").closest("li"))).toContain("1% · ≈ US$ 0,77");
  await act(async () => fireEvent.change(search, { target: { value: "zzzz" } }));
  expect(everyAgent.getByText("Nada com esse nome.")).toBeTruthy();
  await act(async () => fireEvent.click(everyAgent.getByRole("button", { name: "Fechar" })));
  await settle();
  expect(screen().queryByRole("dialog")).toBeNull();
  await act(async () => fireEvent.click(byAgent));
  await settle();
  expect(within(screen().getByRole("dialog")).getAllByRole("listitem")).toHaveLength(11);
});

test("only the longer list offers more, and a member still sees shares without amounts", async () => {
  const state = manyUsageRows(seedState());
  meWithRole(state, []);
  const usage = state.usageOverview;
  state.usageOverview = (money, period) => {
    const view = (usage ?? fakeUsageOverview)(money, period);
    return { ...view, models: view.models.slice(0, 5) };
  };
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api: createFakeApi(state) });
  await settle(6);
  const more = screen().getByRole("button", { name: /Ver mais/ });
  expect(within(screen().getByRole("region", { name: "Por agente" })).getByRole("button")).toBe(more);
  await act(async () => fireEvent.click(more));
  await settle();
  const dialog = screen().getByRole("dialog", { name: "Por agente" });
  expect(text(dialog)).toContain("43%");
  expect(text(dialog)).not.toContain("$");
});

test("a member with no visible agents can still search a long model list, including uncatalogued ids", async () => {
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
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api: createFakeApi(state) });
  await settle(6);
  expect(screen().queryByRole("region", { name: "Por agente" })).toBeNull();
  expect(screen().getByText(long)).toBeTruthy();
  await act(async () => fireEvent.click(screen().getByRole("button", { name: /Ver mais.*Por modelo/ })));
  await settle();
  const dialog = within(screen().getByRole("dialog", { name: "Por modelo" }));
  expect(dialog.getAllByRole("listitem")).toHaveLength(40);
  const search = dialog.getByRole("searchbox", { name: "Buscar modelos" });
  await act(async () => fireEvent.change(search, { target: { value: "model-39" } }));
  expect(text(dialog.getByRole("listitem"))).toContain("2,5%");
});

test("a plan that runs out says when, and offers another account", async () => {
  const state = seedState();
  state.usageOverview = (money, period) => {
    const view = fakeUsageOverview(money, period);
    const outlook = view.outlook;
    if (!outlook) return view;
    return {
      ...view,
      billedUsd: 0,
      outlook: {
        ...outlook,
        short: true,
        used: 80,
        ends: 140,
        full: new Date(Date.now() + 26 * 3_600_000).toISOString(),
      },
    };
  };
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api: createFakeApi(state) });
  await settle(6);
  const answer = screen().getByRole("region", { name: "Situação" });
  expect(text(answer)).toContain("Vai faltar");
  expect(within(answer).getByRole("heading", { level: 2 }).textContent).toMatch(/chega ao limite .+, por volta das/);
  expect(within(answer).getByRole("button", { name: "Adicionar outra conta" })).toBeTruthy();
  const used = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(text(used)).toContain("≈ US$ 77,00 pelo preço da API, que os planos já cobrem.");
});

test("another period asks for its own numbers, for the account picked too", async () => {
  const state = manyUsageRows(seedState());
  const asked: [UsageOverviewPeriod, string | null][] = [];
  const api = createFakeApi(state);
  const overview = api.orgs.usageOverview;
  api.orgs.usageOverview = async (orgId, period, account) => {
    asked.push([period ?? "month", account ?? null]);
    return overview(orgId, period, account);
  };
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api });
  await settle(6);
  expect(screen().queryAllByRole("radiogroup")).toHaveLength(0);
  await pick("Período", "Últimos 7 dias");
  const week = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(text(week)).toContain("tokens nos últimos 7 dias");
  expect(week.querySelectorAll(".uso-days__col")).toHaveLength(7);
  expect(week.querySelector(".uso-days__ghost")).toBeNull();
  await act(async () => fireEvent.click(screen().getByRole("button", { name: /Ver mais.*Por modelo/ })));
  await settle();
  expect(text(screen().getByRole("dialog", { name: "Por modelo" }))).toContain("tokens nos últimos 7 dias");
  await act(async () => fireEvent.keyDown(screen().getByRole("dialog"), { key: "Escape" }));
  await settle();
  await pick("Conta", /^ChatGPT/);
  expect(asked).toEqual([
    ["month", null],
    ["last7", null],
    ["last7", `00000000-0000-4000-8000-0000000000d2:codex:00000000-0000-4000-8000-0000000000e1`],
  ]);
});

test("at the limit: every account says where it stands, one seat's logins as one, makers that don't tell say so", async () => {
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api: createFakeApi(usageAtTheLimit(seedState())) });
  await settle(6);
  const answer = screen().getByRole("region", { name: "Situação" });
  expect(text(answer)).toContain("No limite");
  expect(text(answer)).not.toContain("Vai faltar");
  expect(within(answer).getByRole("heading", { level: 2 }).textContent).toMatch(/está no limite até renovar, /);

  const accounts = screen().getByRole("region", { name: "Por conta" });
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

  // Its view: the week at its limit, who used it.
  await act(async () => fireEvent.click(within(answer).getByRole("button", { name: "Ver detalhes" })));
  await settle(6);
  const own = screen().getByRole("region", { name: "Situação" });
  expect(within(own).getAllByRole("listitem").map(text)).toEqual(["Mila 62%", "Sol 30%", "Didi 8%"]);
  expect(text(screen().getByRole("region", { name: "Limites agora" }))).toContain("No limite");
});

test("under the line, a bar a day split by agent; the legend's pointer keeps one agent's pieces", async () => {
  // The test page lays nothing out: the plot gets the width a screen would give it.
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return (this as HTMLElement).classList.contains("uso-burn__plot") ? 600 : 0;
    },
  });
  try {
    await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api: createFakeApi(usageAtTheLimit(seedState())) });
    await settle(6);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Ver detalhes" })));
    await settle(6);
    const answer = screen().getByRole("region", { name: "Situação" });
    const plot = answer.querySelector(".uso-burn__plot") as HTMLElement;
    // The bars stand for the area under the line: no shading under it.
    expect(plot.querySelector(".uso-burn__area")).toBeNull();
    const bars = [...plot.querySelectorAll<HTMLElement>(".uso-burn__bar")];
    expect(bars.length).toBeGreaterThan(1);
    // Each piece in its agent's tone, as tall as its share of the day.
    const pieces = (bar: HTMLElement | undefined) => [...(bar?.querySelectorAll<HTMLElement>(":scope > i") ?? [])];
    const day = bars.find((b) => pieces(b).length === 3);
    expect(pieces(day).map((i) => i.style.getPropertyValue("--c") !== "")).toEqual([true, true, true]);
    const tall = pieces(day).reduce((sum, i) => sum + Number.parseFloat(i.style.height), 0);
    expect(tall).toBeCloseTo(100, 5);
    // The pointer on a face in the legend fades the other agents' pieces and faces.
    const who = within(answer).getByRole("list", { name: "Quem usou até agora" });
    const [mila, sol] = within(who).getAllByRole("listitem");
    await act(async () => fireEvent.pointerEnter(mila as HTMLElement));
    expect(sol?.dataset.dim).toBe("true");
    expect(mila?.dataset.dim).toBeUndefined();
    expect(pieces(day).map((i) => i.dataset.dim)).toEqual([undefined, "true", "true"]);
    await act(async () => fireEvent.pointerLeave(who));
    expect(pieces(day).every((i) => i.dataset.dim === undefined)).toBe(true);
  } finally {
    if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  }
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
