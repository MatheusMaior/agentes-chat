import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message, OrgRole, PeopleUsage, PersonUsage } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADMIN_ROLE_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedRoles, seedState } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

const NOW = new Date().toISOString();
const click = async (el: Element, rounds = 6) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
/** Text with Intl's no-break spaces as plain ones ("US$ 30,00"). */
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s/g, " ");
const tab = async (name: string) => {
  await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name }), { button: 0 }));
  await settle(6);
};
const pickPeriod = async (name: string) => {
  const select = screen().getByRole("combobox", { name: "Período" });
  select.focus();
  await act(async () => fireEvent.keyDown(select, { key: "Enter" }));
  await click(screen().getByRole("option", { name }));
};

const people: PeopleUsage = {
  month: NOW.slice(0, 7),
  since: NOW,
  until: NOW,
  totalUsd: 36.3,
  totalPaidUsd: 36.3,
  plansOnly: false,
  limitsOn: true,
  live: [
    {
      personId: "u-joao",
      agentId: ATLAS_ID,
      routine: false,
      place: { kind: "private" },
      title: null,
      startedAt: NOW,
    },
  ],
  people: [
    {
      userId: "u-joao",
      name: "João",
      image: null,
      owner: false,
      roleIds: [],
      runs: 64,
      costUsd: 30,
      estimated: false,
      agents: [{ agentId: ATLAS_ID, share: 100 }],
      monthUsd: 30,
      limitUsd: 30,
      limitFrom: "default",
      limitRoleId: null,
      raiseToUsd: 45,
      percent: 100,
      state: "at",
      requested: true,
      reachedAt: NOW,
      caresFor: [],
      created: 1,
      lastActiveAt: NOW,
      now: { agentId: ATLAS_ID, place: { kind: "private" }, title: null, startedAt: NOW },
    },
    {
      userId: "u-walter",
      name: "Walter",
      image: null,
      owner: true,
      roleIds: [],
      runs: 0,
      costUsd: 0,
      estimated: false,
      agents: [],
      monthUsd: 0,
      limitUsd: null,
      limitFrom: "owner",
      limitRoleId: null,
      raiseToUsd: null,
      percent: null,
      state: "none",
      requested: false,
      reachedAt: null,
      caresFor: [ATLAS_ID],
      created: 0,
      lastActiveAt: null,
      now: null,
    },
  ],
};

const joaoMonth = (money: boolean): PersonUsage => ({
  userId: "u-joao",
  name: "João",
  image: null,
  roleIds: [],
  owner: false,
  money,
  estimated: false,
  renewsAt: NOW,
  since: NOW,
  until: NOW,
  limit: money
    ? {
        percent: 100,
        state: "at",
        requested: true,
        reachedAt: NOW,
        monthUsd: 30,
        limitUsd: 30,
        limitFrom: "default",
        limitRoleId: null,
        raiseToUsd: 45,
      }
    : { percent: 92, state: "near", requested: false, reachedAt: null },
  total: money ? 30 : 92,
  days: [{ date: NOW.slice(0, 10), agents: { [ATLAS_ID]: money ? 30 : 92 } }],
  agents: [{ agentId: ATLAS_ID, runs: 64, amount: money ? 30 : 92 }],
  recent: [
    {
      kind: "work",
      agentId: ATLAS_ID,
      place: { kind: "channel", channelId: ENG_ID, channelName: "eng" },
      title: "Proposta para a Lumen Tiles",
      startedAt: NOW,
      minutes: 14,
      amount: money ? 0.82 : 3,
    },
    { kind: "private", agentId: ATLAS_ID, runs: 6, amount: money ? 1.1 : 4, lastAt: NOW },
  ],
  created: [],
});

describe("IA e uso › Pessoas", () => {
  test("admins: each person's month with the limit, who uses agents now, the drawer with a DM as a count only", async () => {
    const state = seedState();
    state.peopleUsage = people;
    state.personUsage = { "u-joao": joaoMonth(true) };
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
    await settle(5);
    await tab("Pessoas");
    const table = screen().getByRole("table");
    const joao = within(table).getByText("João").closest("tr") as HTMLElement;
    expect(text(joao)).toContain("US$ 30,00");
    expect(text(joao)).toContain("No limite");
    expect(text(joao)).toContain("Em conversa privada com Atlas");
    // The counts are the filters' own, never a line repeating them.
    expect(text(screen().getByRole("button", { name: /^No limite/ }))).toContain("1");
    expect(text(screen().getByRole("button", { name: /^Sem uso/ }))).toContain("1");
    expect(text(document.body)).not.toContain("no limite ·");
    expect(text(document.body)).toContain("Agora");

    await click(joao);
    const drawer = screen().getByRole("dialog", { name: "João" });
    expect(text(drawer)).toContain("Limite deste mês: US$ 30,00");
    expect(text(drawer)).toContain("Proposta para a Lumen Tiles");
    expect(text(drawer)).toContain("Conversa privada com Atlas");
    expect(text(drawer)).toContain("6 pedidos");
    expect(within(drawer).getByRole("button", { name: /^Aumentar para US\$\s45,00 este mês$/ })).toBeTruthy();
  });

  test("plans and API keys in one month: a share for who used a plan, an amount only for what a key was charged", async () => {
    const state = seedState();
    const [joao, walter] = people.people as [PeopleUsage["people"][number], PeopleUsage["people"][number]];
    state.peopleUsage = {
      ...people,
      totalUsd: 12_345_708.9,
      totalPaidUsd: 12_345_682.9,
      people: [
        { ...joao, estimated: true, paidUsd: 4 },
        // On plans alone and with no limit: of everyone's use, however small.
        {
          ...joao,
          userId: "u-bia",
          name: "Bia",
          estimated: true,
          paidUsd: 0,
          costUsd: 3,
          monthUsd: 3,
          limitUsd: null,
          percent: null,
          state: "none",
          reachedAt: null,
        },
        // The worst case: a long name, an amount in the millions and runs in the thousands, on the API.
        {
          ...walter,
          name: "Aleksandra Wiśniewska-Kowalczyk",
          runs: 1284,
          costUsd: 12_345_678.9,
          monthUsd: 12_345_678.9,
        },
      ],
    };
    state.personUsage = { "u-joao": { ...joaoMonth(true), estimated: true, paidUsd: 4 } };
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
    await settle(5);
    await tab("Pessoas");
    const table = screen().getByRole("table");
    const row = (name: string) => within(table).getByText(name).closest("tr") as HTMLElement;
    expect(text(row("João"))).toContain("100% do limite · US$ 4,00 pagosNo limite");
    expect(text(row("João"))).not.toContain("30,00");
    expect(text(row("Bia"))).toContain("<1% do total");
    expect(text(row("Bia"))).not.toContain("$");
    const aleksandra = row("Aleksandra Wiśniewska-Kowalczyk");
    expect(text(aleksandra)).toContain("US$ 12.345.678,90");
    expect(text(aleksandra)).toContain("1.284");
    expect(text(document.querySelector(".pu-head__text"))).toContain("US$ 12.345.682,90 de IA");
    expect(text(document.body)).not.toContain("≈");

    await click(row("João"));
    const drawer = screen().getByRole("dialog", { name: "João" });
    // The limit is the admin's own number; the use against it, the days, the agents and the work are parts of it.
    expect(text(drawer)).toContain("Limite deste mês: US$ 30,00");
    expect(text(drawer)).toMatch(/Chegou ao limite em .+ · 100% usados · US\$ 4,00 pagos/);
    expect([...drawer.querySelectorAll(".pu-recent__amount")].map(text)).toEqual(["100%", "2,7%", "3,7%"]);
    expect(text(drawer.querySelector(".plan-legend"))).toBe("Atlas · 100%");
  });

  test("on plans alone: the month has no amount, and another period is compared by its own use, not this month's limit", async () => {
    const state = seedState();
    const [joao, walter] = people.people as [PeopleUsage["people"][number], PeopleUsage["people"][number]];
    state.peopleUsage = {
      ...people,
      totalUsd: 40,
      totalPaidUsd: 0,
      plansOnly: true,
      people: [
        { ...joao, estimated: true, paidUsd: 0 },
        { ...walter, paidUsd: 0 },
      ],
    };
    state.personUsage = {
      "u-joao": {
        ...joaoMonth(true),
        estimated: true,
        paidUsd: 0,
        limit: { percent: null, state: "none", requested: false, reachedAt: null, limitUsd: null, monthUsd: 30 },
        total: 60,
      },
    };
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
    await settle(5);
    await tab("Pessoas");
    const head = () => text(document.querySelector(".pu-head__text"));
    expect(head()).toEndWith("2 pessoas");
    expect(head()).not.toContain("$");
    const uses = () => [...document.querySelectorAll(".pu-use .pu-meter__line")].map(text);
    expect(uses()).toEqual(["100% do limiteNo limite", "0% do total"]);

    // The limit's filters are this month's: they leave with it, and the one that was on lets everyone back in.
    const chips = () =>
      ["Perto do limite", "No limite", "Sem uso"].filter((c) =>
        screen().queryByRole("button", { name: new RegExp(`^${c}`) }),
      );
    expect(chips()).toEqual(["Perto do limite", "No limite", "Sem uso"]);
    await click(screen().getByRole("button", { name: /^No limite/ }));
    expect(uses()).toEqual(["100% do limiteNo limite"]);
    await pickPeriod("Últimos 7 dias");
    expect(chips()).toEqual(["Sem uso"]);
    expect(uses()).toEqual(["75% do total", "0% do total"]);
    expect(screen().getByRole("columnheader", { name: "Últimos 7 dias" })).toBeTruthy();

    // No limit: parts of their own month.
    await click(screen().getByRole("table").querySelector(".pu-person") as HTMLElement);
    const drawer = screen().getByRole("dialog", { name: "João" });
    expect(text(drawer.querySelector(".pu-agents .pu-recent__amount"))).toBe("50%");
    expect(text(drawer)).not.toContain("$");
  });

  test("another period is read once, not again on every draw", async () => {
    const state = seedState();
    state.peopleUsage = people;
    const api = createFakeApi(state);
    const read = spyOn(api.orgs, "peopleUsage");
    await renderApp(`/org/${ORG_ID}/settings/usage?tab=people`, { api });
    await settle(5);
    const before = read.mock.calls.length;
    await pickPeriod("Últimos 7 dias");
    expect(read.mock.calls.length).toBe(before + 1);
  });

  test("only API keys: amounts as they are", async () => {
    const state = seedState();
    state.peopleUsage = people;
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
    await settle(5);
    await tab("Pessoas");
    const table = screen().getByRole("table");
    expect(text(table)).toContain("US$ 30,00de 30");
    expect(text(table)).not.toContain("%");
  });

  test("Limites: off by default; a default and an exception are saved", async () => {
    const state = seedState();
    state.peopleUsage = { ...people, limitsOn: false };
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
    await settle(5);
    await tab("Pessoas");
    await click(screen().getByRole("button", { name: "Defina um limite por pessoa em Limites" }));
    expect(screen().getByRole("heading", { name: "Limite de uso por pessoa" })).toBeTruthy();
    expect(text(document.body)).toContain(
      "Vale o limite da pessoa. Sem ele, o maior entre os cargos dela. Sem nenhum, o padrão. Donos não têm limite.",
    );
    // One list of settings rows. With no default, the default's select says Sem limite, never an empty box.
    const limits = document.querySelector(".pu-limits") as HTMLElement;
    expect(limits.querySelector(":scope .ac-setrows > .ac-setrow")).toBeTruthy();
    expect(limits.querySelector("#pu-default")?.textContent).toContain("Sem limite");
    // What happens at the limit is a short choice, its two sentences behind the row's ⓘ, and the 80% notice a switch.
    expect(limits.querySelector("#pu-when")?.textContent).toContain("Parar trabalho novo");
    expect(within(limits).getByRole("button", { name: "Sobre Quando alguém chega no limite" })).toBeTruthy();
    expect(within(limits).getByRole("switch", { name: "Avisar em 80%" }).getAttribute("aria-checked")).toBe("true");
    // The exceptions are a group of the list, its heading on the rows' words, "Adicionar pessoa" at its end.
    const exceptions = [...limits.querySelectorAll(".ac-setrows > .ac-grouphead")].find((h) =>
      h.textContent?.startsWith("Exceções"),
    );
    expect(exceptions?.querySelector(".ac-grouphead__aside")).toBeTruthy();
    await click(screen().getByRole("button", { name: "Salvar" }));
    expect(state.calls.find((c) => c.method === "orgs.setPersonLimits")?.args[1]).toEqual({
      defaultUsd: null,
      roles: {},
      people: {},
      onLimit: "block",
      warn: true,
    });
  });

  // The worst case for CI's geometry check: a long role and an exception, every select with a value, German then
  // Japanese words. Each row's control stays on the label's line, its ⓘ beside the label.
  test("Limites in German and Japanese, a long role and an exception: every row keeps its control on its line", async () => {
    const state = seedState();
    state.peopleUsage = { ...people, limitsOn: false };
    state.roles = [
      ...seedRoles(),
      {
        ...(seedRoles()[0] as OrgRole),
        id: "role-qa",
        name: "Kundenbetreuung und Qualitätssicherung",
        icon: "person",
        color: "teal",
        position: 1,
        permissions: [],
        hoist: false,
      },
    ];
    state.personLimits = {
      defaultUsd: 25,
      roles: { [ADMIN_ROLE_ID]: null, "role-qa": 40 },
      people: { "u-joao": 30 },
      onLimit: "notify",
      warn: false,
    };
    const { services } = await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
    await settle(5);
    await tab("Pessoas");
    await click(screen().getByRole("button", { name: "Defina um limite por pessoa em Limites" }));
    const limits = document.querySelector(".pu-limits") as HTMLElement;
    for (const [lang, byRole] of [
      ["de", "Nach Rolle"],
      ["ja", "ロール別"],
    ] as const) {
      await showIn(services, lang);
      expect(limits.querySelectorAll(".ac-setrows > .ac-grouphead")).toHaveLength(2);
      expect(text(limits)).toContain(byRole);
      expect(text(limits)).toContain("Kundenbetreuung und Qualitätssicherung");
    }
  });

  test("members: only Seu uso, in percentages, never money", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    state.personUsage = { "u-walter": { ...joaoMonth(false), userId: "u-walter", name: "Walter" } };
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
    await settle(5);
    expect(screen().queryByRole("tab", { name: "Pessoas" })).toBeNull();
    await tab("Seu uso");
    expect(text(document.body)).toContain("Você usou 92% do seu limite deste mês");
    expect(text(document.body)).toContain("4% do limite");
    expect(text(document.body)).not.toContain("US$");
  });

  test("alone in a personal workspace: the summary without tabs; with someone else here, the tabs (ADR 0159)", async () => {
    const personal = (alone: boolean) => {
      const state = seedState();
      const org = state.me?.organizations[0];
      if (org) org.mode = "personal";
      if (alone) state.members = state.members.filter((m) => m.userId === state.me?.user.id);
      state.peopleUsage = people;
      return state;
    };
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(personal(true)) });
    await settle(5);
    expect(screen().queryByRole("tab", { name: "Resumo" })).toBeNull();
    expect(screen().queryByRole("tab", { name: "Pessoas" })).toBeNull();
    cleanup();
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(personal(false)) });
    await settle(5);
    expect(screen().getByRole("tablist", { name: "IA e uso" })).toBeTruthy();
    expect(screen().getByRole("tab", { name: "Pessoas" })).toBeTruthy();
  });
});

describe("the agent's card at the person's limit", () => {
  const card = (state: "limited" | "raised", userId = "u-walter"): Message => ({
    id: "m-limit",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: "server text",
    mentionedAgentIds: [],
    agentRunId: "r-limit",
    meta: {
      bodyCode: "person_limit",
      actionCard: {
        kind: "person_limit",
        state,
        userId,
        agentId: ATLAS_ID,
        runId: "r-limit",
        renewsAt: "2026-12-01T00:00:00.000Z",
        ...(state === "raised" ? { byUserId: "u-joao" } : {}),
      },
    },
    createdAt: NOW,
  });

  test("its person asks for more; anyone else reads who reached it; a raise says go on", async () => {
    const state = seedState();
    state.messages = [card("limited")];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    expect(text(document.body)).toContain("Você chegou ao seu limite de uso deste mês");
    await click(screen().getByRole("button", { name: "Pedir mais" }));
    expect(state.calls.some((c) => c.method === "orgs.requestMoreUsage")).toBe(true);
    expect(screen().getByRole("button", { name: "Pedido enviado" })).toBeTruthy();
    expect(screen().getByRole("link", { name: "Ver meu uso" }).getAttribute("href")).toBe(
      `/org/${ORG_ID}/settings/usage?tab=people`,
    );
    cleanup();

    const other = seedState();
    other.messages = [card("limited", "u-joao")];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(other) });
    await settle(5);
    expect(text(document.body)).toContain("João chegou ao limite de uso deste mês");
    expect(screen().queryByRole("button", { name: "Pedir mais" })).toBeNull();
    cleanup();

    const raised = seedState();
    raised.messages = [card("raised")];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(raised) });
    await settle(5);
    expect(text(document.body)).toContain("João aumentou seu limite deste mês. Pode continuar.");
  });
});

describe("a request for more, in the inbox of who decides", () => {
  test("Aumentar para US$ 45 este mês and Recusar answer it from the row", async () => {
    const state = seedState({
      notifications: [
        notification({
          id: "n-limit",
          kind: "usage_limit",
          waiting: true,
          actors: [{ type: "user", id: "u-joao" }],
          source: { userId: "u-joao" },
          latest: {
            statusTo: "request",
            percent: 100,
            limitUsd: 30,
            raiseToUsd: 45,
            limitFrom: "default",
            runs: 64,
            title: "Atlas",
            share: 80,
          },
        }),
      ],
    });
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
    await settle(6);
    await click(document.querySelector('.ib-list [data-n="n-limit"]') as HTMLElement);
    expect(text(document.body)).toContain("João chegou ao limite de US$ 30,00 e pediu mais");
    expect(text(document.body)).toContain("64 pedidos este mês, 80% com Atlas. Limite padrão do workspace.");
    await click(screen().getAllByRole("button", { name: /^Aumentar para US\$\s45,00 este mês$/ })[0] as HTMLElement);
    expect(state.calls.find((c) => c.method === "orgs.raisePersonLimit")?.args).toEqual([ORG_ID, "u-joao", 45]);
    await click(screen().getAllByRole("button", { name: "Recusar" })[0] as HTMLElement);
    expect(state.calls.some((c) => c.method === "orgs.refuseMoreUsage")).toBe(true);
  });
});
