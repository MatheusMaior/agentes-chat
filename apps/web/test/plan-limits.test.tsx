import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { join } from "node:path";
import { type AiAccounts, type AiComputer, ApiError, type PlanUsage } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { declarations, topLevel } from "./built-css";
import { ADA_ID, ATLAS_ID, createFakeApi, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { accountsTab, openOrder } from "./plan-rows";
import { renderApp, screen, settle } from "./render";

/*
 * Your plans' limits where the workspace's budget was (ADR 0063 §5): in Sua conta, in the account menu near a limit,
 * the budget only where the workspace uses the API; and the account card's lines on its face.
 */

afterEach(() => cleanup());

const LATER = "2099-01-01T15:40:00.000Z";
const used = (fiveHour: number, week: number): PlanUsage => ({
  windows: [
    { kind: "five_hour", usedPercent: fiveHour, resetsAt: LATER },
    { kind: "seven_day", usedPercent: week, resetsAt: LATER },
  ],
  source: "turn",
  at: new Date().toISOString(),
});
const MAC: AiComputer = {
  machineId: "machine_1",
  name: "MacBook",
  online: true,
  mine: true,
  canAdd: true,
  keys: true,
  brains: { claude_code: true, codex: true },
};
/** Walter's Claude Team account, with the automatic name: it goes by its email. */
const TEAM: AiAccounts["accounts"][number] = {
  id: "acct_team",
  kind: "claude_code",
  label: "Claude Team",
  email: "walt@acme.com",
  plan: "team",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: ["Ada", "Atlas"],
  usage: used(12, 40),
  provider: null,
  keyHint: null,
  machineId: "machine_1",
  computer: "MacBook",
};

type State = ReturnType<typeof seedState>;

/** Ada and Atlas think with Walter's Claude Team, and nothing went through the API this month. */
function onPlans(state: State = seedState()) {
  state.spentUsd = { [ADA_ID]: 0, [ATLAS_ID]: 0 };
  for (const a of state.agents)
    a.brain = { kind: "claude_code", model: "Sonnet", account: "Claude Team", usage: used(12, 40) };
  return state;
}

/** The app at `path` (under the workspace) with Walter's accounts. */
async function go(path: string, state: State, accounts: AiAccounts["accounts"] = [TEAM]) {
  const api = createFakeApi(state);
  fakeMachinesOf.get(api)?.setAiAccounts({ accounts, computers: [MAC] });
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api });
  await settle(6);
  return { ...r, api };
}

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const account = () => screen().getByRole("button", { name: /^Conta: / });
/** Radix menus open from the keyboard here (a pointer press, not a click, opens them with a mouse). */
const openMenu = async () => {
  account().focus();
  await act(async () => {
    fireEvent.keyDown(account(), { key: "Enter" });
    fireEvent.keyUp(account(), { key: "Enter" });
  });
  await settle(4);
  return screen().getAllByRole("menu")[0] as HTMLElement;
};
/** The menu's rows. */
const names = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent);

/** Sua conta's card of your plans, by its words (null: none). */
const plansCard = () => screen().queryByRole("region", { name: "Limites dos seus planos" })?.textContent ?? null;
/** Each time the app asked the computers to look your plans' usage up again. */
const refreshes = (state: State) =>
  state.calls.filter((c) => c.method === "machines.refreshAccountUsage").map((c) => c.args);

describe("Sua conta: your plans' limits", () => {
  test("each plan your agents think with: its mark, its name and its compact line, opening Uso", async () => {
    const { router } = await go("settings/account", onPlans());
    const card = screen().getByRole("region", { name: "Limites dos seus planos" });
    const plan = within(card).getByRole("button", { name: /^walt@acme\.com/ });
    expect(plan.querySelector(".ac-setrow__lead .ac-brand")?.getAttribute("data-mark")).toBeTruthy();
    expect(plan.querySelector(".ac-setrow__title")?.textContent).toBe("walt@acme.com");
    // Its tightest windows and one bar for the fullest: the line the agents' facts and AI accounts draw.
    expect(plan.querySelector(".ac-planmeter__line")?.textContent).toBe("semana 40% · 5h 12%");
    expect(
      within(plan)
        .getAllByRole("meter")
        .map((m) => m.getAttribute("aria-valuenow")),
    ).toEqual(["40"]);
    await click(plan);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/usage`);
  });

  test("no window known yet, or no agent thinks with it: no card, never 0%", async () => {
    await go("settings/account", onPlans(), [{ ...TEAM, usage: null }]);
    expect(plansCard()).toBeNull();
    cleanup();
    await go("settings/account", onPlans(), [{ ...TEAM, usedBy: [] }]);
    expect(plansCard()).toBeNull();
  });

  test("opening it asks your computers to look your plans' usage up again", async () => {
    const state = onPlans();
    await go("settings/account", state);
    expect(refreshes(state)).toEqual([[ORG_ID]]);
  });
});

describe("IA e uso: budget only where the workspace uses the API", () => {
  const BUDGET = ["API do workspace", "Gastos da API por tipo", "Orçamento padrão dos agentes"];
  const regions = () => BUDGET.filter((name) => screen().queryByRole("region", { name }));

  test("on plans alone: Uso first with no budget, then the accounts and the keys, never a budget", async () => {
    await go("settings/usage", onPlans());
    // Uso first (ADR 0296): whether the plans last and how much was used, with nothing billed per use under it.
    const tabs = within(screen().getByRole("tablist", { name: "IA e uso" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Uso", "Contas de IA", "Pessoas"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(regions()).toEqual([]);
    await accountsTab();
    expect(screen().getByRole("region", { name: "Contas" })).toBeTruthy();
    expect(
      within(screen().getByRole("region", { name: "Contas" })).getByRole("region", { name: "Chaves de API" }),
    ).toBeTruthy();
    expect(regions()).toEqual([]);
    const body = document.querySelector(".settings__body")?.textContent ?? "";
    expect(body).not.toMatch(/orçamento|US\$/i);
  });

  test("on plans alone with no key: only the accounts, and the first key is added from Add account", async () => {
    const state = onPlans();
    state.credentials = [];
    await go("settings/usage?tab=accounts", state);
    expect(screen().getByRole("region", { name: "Contas" })).toBeTruthy();
    expect(screen().queryByRole("region", { name: "Chaves de API" })).toBeNull();
    expect(regions()).toEqual([]);
    await click(screen().getByRole("button", { name: "Adicionar conta" }));
    expect(within(screen().getByRole("dialog")).getByRole("button", { name: "Chave de API" })).toBeTruthy();
  });

  test("one agent on the API with a key: the API per agent, its spend by kind and the default budget", async () => {
    const state = seedState();
    state.spentUsd = { [ADA_ID]: 0, [ATLAS_ID]: 0 };
    // Ada stays on the API (her key is the workspace's); Atlas thinks with Claude Team.
    const atlas = state.agents.find((a) => a.id === ATLAS_ID);
    if (atlas) atlas.brain = { kind: "claude_code", model: "Sonnet", account: "Claude Team", usage: used(12, 40) };
    await go("settings/usage", state);
    expect(regions()).toEqual(BUDGET);
    expect(screen().getByLabelText("Orçamento mensal por agente (US$)")).toBeTruthy();
  });
});

describe("IA e uso › Contas with many accounts and long names", () => {
  // The worst case the list is built for: a dozen accounts, names that run past any row, two near their limit.
  const LONG = "Assinatura corporativa compartilhada do time de atendimento e operações";
  const MANY: AiAccounts["accounts"] = Array.from({ length: 12 }, (_, i) => ({
    ...TEAM,
    id: `acct_${i}`,
    label: `${LONG} ${i + 1}`,
    email: `conta-${i + 1}-com-um-endereco-bem-comprido@subdominio.example.com`,
    ownerName: "Maximiliano Albuquerque de Vasconcelos",
    usedBy: i === 0 ? ["Ada", "Atlas"] : [],
    usage: i === 11 ? null : used(5 * i, i < 2 ? 96 - 10 * i : 7 * i),
  }));

  test("each is one row of Contas de IA, its name whole in a tooltip; one opens its detail with its email", async () => {
    await go("settings/usage?tab=accounts", onPlans(), MANY);
    // The computer's own sign-in, a line of its own, comes after the accounts.
    const rows = [...document.querySelectorAll(".aa-list .plan-row:not(.plan-row--own)")] as HTMLElement[];
    expect(rows).toHaveLength(12);
    expect(rows.map((r) => r.querySelector(".plan-row__title")?.getAttribute("title"))).toEqual(
      MANY.map((a) => a.label),
    );
    await click(rows[2]?.querySelector(".plan-row__head") as HTMLElement);
    const detail = screen().getAllByRole("dialog").at(-1) as HTMLElement;
    expect(detail.textContent).toContain("conta-3-com-um-endereco-bem-comprido@subdominio.example.com");
  });
});

describe("the account menu", () => {
  test("holds no AI account, near its limit or at it: one line each, that plan's state is in Configurações › Uso", async () => {
    for (const usage of [used(12, 79), used(86, 40), used(100, 40)]) {
      await go("settings", onPlans(), [{ ...TEAM, usage }]);
      expect(names(await openMenu())).toEqual([
        "Definir status",
        "Editar perfil",
        "Configurações",
        "Abrir em outro dispositivo",
        "Sair",
      ]);
      cleanup();
    }
  });
});

const ROOT = join(import.meta.dir, "../../..");
const read = (file: string) => Bun.file(join(ROOT, file)).text();
/** A selector's last value for a property in a stylesheet, as written. */
const of = (css: string, selector: string, prop: string) =>
  declarations(css, selector).findLast(([p]) => p === prop)?.[1] ?? "";
const px = (value: string | undefined) => Number.parseFloat(value ?? "");

describe("the account card", () => {
  test("with a line under the name, the face starts at its capitals; a name alone centres on the face", async () => {
    await go("settings", seedState());
    expect(account().classList.contains("ac-faceline")).toBe(true);
    expect(account().querySelector(".sidebar__user-name")?.classList.contains("ac-captop")).toBe(true);
    // The name keeps one line, cut where it must: the button says it whole as its label, and its tip when cut (no
    // title repeating the row).
    const name = account().querySelector(".sidebar__user-name")?.textContent ?? "";
    expect(name).not.toBe("");
    expect(account().hasAttribute("title")).toBe(false);
    expect(account().querySelector(".sidebar__user-name")?.hasAttribute("data-tip-whole")).toBe(true);
    expect(account().getAttribute("aria-label")?.startsWith(`Conta: ${name} · `)).toBe(true);
    cleanup();
    // How you appear isn't known yet: no line under the name.
    const api = createFakeApi(seedState());
    api.orgs.people = () => new Promise<never>(() => {});
    await renderApp(`/org/${ORG_ID}/settings`, { api });
    await settle(6);
    expect(account().querySelector(".sidebar__user-line")).toBeNull();
    expect(account().classList.contains("ac-faceline")).toBe(false);
    expect(account().querySelector(".sidebar__user-name")?.classList.contains("ac-captop")).toBe(false);
  });

  test("as much room over the face and the name's capitals as under the face and the last baseline", async () => {
    const layout = topLevel(await read("apps/web/src/layout.css"));
    const presence = topLevel(await read("apps/web/src/components/presence.css"));
    const tokens = await read("packages/ui/src/styles/tokens.css");
    // `ex` follows the app's font-size-adjust; a line's capitals' top and middle sit that many ex over its middle.
    const adjust = px(/--font-size-adjust:\s*([\d.]+)/.exec(await read("apps/web/src/styles.css"))?.[1]);
    const token = (name: string) => px(new RegExp(`${name}:\\s*([\\d.]+)ex`).exec(tokens)?.[1]);
    const capTop = token("--cap-top");
    const capMid = token("--cap-mid");
    const type = (css: string, selector: string) => ({
      size: px(of(css, selector, "font-size")),
      line: px(of(css, selector, "line-height")),
    });
    const name = type(layout, ".sidebar__user-name");
    const line = type(presence, ".sidebar__user-line");
    // The name's capitals start the lines (`.ac-captop`); the line's baseline ends them.
    expect(of(presence, ".sidebar__user-line", "margin-bottom")).toBe(
      `calc(var(--cap-top) - 2 * var(--cap-mid) - ${line.line / 2}px)`,
    );
    const lines =
      name.line / 2 + capTop * adjust * name.size + line.line / 2 + (capTop - 2 * capMid) * adjust * line.size;
    const face = px(of(layout, ".sidebar__me-face", "height"));
    expect(Math.abs(lines - face)).toBeLessThan(0.5);
    // A name alone is no taller than the face: the card keeps its height while your line loads.
    expect(name.line).toBeLessThanOrEqual(face);
    const [top, , bottom] = of(layout, ".sidebar__me > .sidebar__user", "padding").split(/\s+/);
    expect(top).toBe(bottom);
  });

  test("in the narrow sidebar, as tall as the workspace's button above it", async () => {
    const layout = topLevel(await read("apps/web/src/layout.css"));
    const height = (selector: string) => px(of(layout, selector, "height"));
    const padding = (selector: string) => px(of(layout, selector, "padding"));
    expect(height(".sidebar__me-face") + 2 * padding('.sidebar[data-rail="true"] .sidebar__user')).toBe(
      height(".sidebar__org-mark") + 2 * padding('.sidebar[data-rail="true"] .sidebar__org .sidebar__org-button'),
    );
  });
});

describe("IA e uso › Contas: the quota per model", () => {
  const AT = new Date().toISOString();
  const OPENCODE: AiAccounts["accounts"][number] = {
    ...TEAM,
    id: "acct_oc",
    label: "OpenCode",
    plan: null,
    provider: "opencode",
    keyHint: "9f3c",
    usage: {
      ...used(10, 20),
      models: { "glm-5.3": { at: AT, until: LATER }, "minimax-m3": { at: AT, off: true } },
    },
  };
  /** A plan account of "Contas de IA", its detail open. */
  const openRow = async (name: string): Promise<HTMLElement> => {
    const row = [...document.querySelectorAll(".aa-list .plan-row")].find((r) =>
      r.textContent?.includes(name),
    ) as HTMLElement;
    await click(row.querySelector(".plan-row__head") as HTMLElement);
    return screen().getAllByRole("dialog").at(-1) as HTMLElement;
  };

  test("one line per model at a limit of its own inside the account's detail", async () => {
    await go("settings/usage?tab=accounts", onPlans(), [OPENCODE]);
    const row = await openRow("OpenCode");
    const rows = [...row.querySelectorAll(".plan-model")].map((r) => [
      r.querySelector(".plan-model__name")?.textContent,
      r.querySelector(".plan-model__text")?.textContent,
    ]);
    expect(rows.map((r) => r[0])).toEqual(["MiniMax M3", "GLM-5.3"]);
    expect(rows[0]?.[1]).toBe("Desligado");
    expect(rows[1]?.[1]).toMatch(/^Sem cota · renova /);
  });

  test("an account whose plan's maker shares no usage names the maker, never a number", async () => {
    const minimax: AiAccounts["accounts"][number] = {
      ...TEAM,
      id: "acct_mm",
      label: "MiniMax",
      plan: null,
      provider: "minimax",
      keyHint: "1b2c",
      usage: null,
    };
    await go("settings/usage?tab=accounts", onPlans(), [minimax]);
    const row = await openRow("MiniMax");
    expect(row.textContent).toContain("MiniMax não mostra o uso por aqui.");
    expect(row.textContent).not.toContain("%");
  });

  test("a Gemini account says Google doesn't share its usage and where to see it, never a number", async () => {
    const gemini: AiAccounts["accounts"][number] = {
      ...TEAM,
      id: "acct_gemini",
      kind: "antigravity",
      label: "Gemini",
      email: "ana@example.com",
      plan: null,
      usage: null,
    };
    await go("settings/usage?tab=accounts", onPlans(), [gemini]);
    const row = await openRow("ana@example.com");
    expect(row.textContent).toContain("O Google não mostra o uso por aqui. Veja no app do Antigravity.");
    expect(row.textContent).not.toContain("%");
  });
});

describe("IA e uso › Contas: the order of use at a limit (ADR 0041 §6)", () => {
  const claude = (id: string, label: string, over: Partial<AiAccounts["accounts"][number]> = {}) => ({
    ...TEAM,
    id,
    label,
    email: `${id}@example.com`,
    usedBy: [],
    usage: used(10, 20),
    shared: true,
    ...over,
  });
  const ORDER: AiAccounts["accounts"] = [
    claude("acct_b", "Pessoal", { useOrder: 1 }),
    claude("acct_a", "Trabalho", { useOrder: 0 }),
    claude("acct_j", "Conta do João", { mine: false, ownerId: "u-joao", ownerName: "João", email: null }),
    { ...claude("acct_x", "ChatGPT Plus"), kind: "codex" },
  ];
  const plans = () => screen().getByRole("dialog", { name: "Ordem de uso" });
  const order = () => plans().querySelector(".plan-order") as HTMLElement | null;
  const places = () =>
    [...(order()?.querySelectorAll(".plan-row") ?? [])].map((r) => [
      r.querySelector(".plan-row__place")?.textContent,
      r.querySelector(".plan-row__title")?.textContent?.trim(),
    ]);

  test("a plan's accounts come together under one heading, first to last, each with its place; an order of one has none", async () => {
    await go("settings/usage?tab=accounts", onPlans(), ORDER);
    await openOrder();
    const group = order();
    if (!group) throw new Error("no order");
    // The seeded workspace has accounts on two computers: the heading says which one.
    expect(group.querySelector(".plan-order__title .ac-hintline > span")?.textContent).toBe("Claude · MacBook");
    // The plan's mark leads the heading, the rows start with their places.
    expect(group.querySelector(".plan-order__title .ac-brand")).toBeTruthy();
    expect(group.querySelectorAll(".plan-row__head .ac-brand")).toHaveLength(0);
    expect(within(group).getByRole("button", { name: "Sobre Claude · MacBook" })).toBeTruthy();
    expect(places()).toEqual([
      ["1", "Trabalho"],
      ["2", "Pessoal"],
      ["3", "Conta do João"],
    ]);
    // Only whoever may move an account gets its grip: João's is a number.
    const grips = [...group.querySelectorAll("button.plan-row__place")].map((b) => b.getAttribute("aria-label"));
    expect(grips).toEqual(["Mover Trabalho, número 1 na ordem", "Mover Pessoal, número 2 na ordem"]);
    // ChatGPT has one account: its own box, the account first and alone, nothing to move it past.
    const boxes = plans().querySelectorAll(".plan-order");
    expect(boxes).toHaveLength(2);
    expect(boxes[1]?.querySelectorAll("button.plan-row__place")).toHaveLength(0);
    // Its automatic name ("ChatGPT Plus") says nothing: the row goes by its email.
    expect(boxes[1]?.querySelector(".plan-row__title")?.textContent).toBe("acct_x@example.com");
  });

  test("an account a run never moves to keeps its row in the order with no number, starting where the others do", async () => {
    await go("settings/usage?tab=accounts", onPlans(), [
      ...ORDER,
      claude("acct_solo", "Só da Ada", { useOrder: 0, shared: false }),
      claude("acct_out", "Saiu", { status: "signed_out" }),
    ]);
    await openOrder();
    expect(places()).toEqual([
      ["1", "Trabalho"],
      ["2", "Pessoal"],
      ["3", "Conta do João"],
      ["", "Só da Ada"],
      ["", "Saiu"],
    ]);
    const group = order() as HTMLElement;
    const grips = [...group.querySelectorAll("button.plan-row__place")].map((b) => b.getAttribute("aria-label"));
    // Only the placed ones have a grip, and their names count only the placed ones.
    expect(grips).toEqual(["Mover Trabalho, número 1 na ordem", "Mover Pessoal, número 2 na ordem"]);
  });

  test("Mover para baixo from the place's menu saves the new place and the list follows", async () => {
    const state = onPlans();
    await go("settings/usage?tab=accounts", state, ORDER);
    await openOrder();
    const grip = within(order() as HTMLElement).getByRole("button", { name: "Mover Trabalho, número 1 na ordem" });
    await click(grip);
    const menu = screen().getByRole("menu", { name: "Ações" });
    // The first can't go up.
    expect(within(menu).getByRole("menuitem", { name: "Mover para cima" }).getAttribute("aria-disabled")).toBe("true");
    await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: "Mover para baixo" })));
    await settle(6);
    expect(state.calls.filter((c) => c.method === "machines.moveAccountInOrder").map((c) => c.args.slice(1))).toEqual([
      ["acct_a", 1],
    ]);
    expect(places().map(([, name]) => name)).toEqual(["Pessoal", "Trabalho", "Conta do João"]);
  });

  const moveDown = async (name: string) => {
    await click(within(order() as HTMLElement).getByRole("button", { name }));
    const menu = screen().getByRole("menu", { name: "Ações" });
    await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: "Mover para baixo" })));
    await settle(6);
  };

  test("after a move the keyboard stays on the moved account's grip, which says its new place", async () => {
    await go("settings/usage?tab=accounts", onPlans(), ORDER);
    await openOrder();
    await moveDown("Mover Trabalho, número 1 na ordem");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Mover Trabalho, número 2 na ordem");
    expect(document.activeElement?.getAttribute("aria-haspopup")).toBe("menu");
  });

  test("a move the server refuses says why; while one is saving, no grip takes another", async () => {
    const { api } = await go("settings/usage?tab=accounts", onPlans(), ORDER);
    await openOrder();
    api.machines.moveAccountInOrder = async () => {
      throw new ApiError(403, "account.order_forbidden", "Only the account's owner or an admin may move it");
    };
    await moveDown("Mover Trabalho, número 1 na ordem");
    expect(
      screen().getByText("Só quem conectou esta conta ou um admin pode mudar o lugar dela na ordem."),
    ).toBeTruthy();
    expect(places().map(([, name]) => name)).toEqual(["Trabalho", "Pessoal", "Conta do João"]);

    api.machines.moveAccountInOrder = () => new Promise(() => {});
    await moveDown("Mover Trabalho, número 1 na ordem");
    const grips = [...(order() as HTMLElement).querySelectorAll<HTMLElement>("button.plan-row__place")];
    expect(grips.map((g) => [g.getAttribute("aria-disabled"), g.getAttribute("draggable")])).toEqual([
      ["true", "false"],
      ["true", "false"],
    ]);
    // Pressed while saving, a grip opens nothing.
    await click(grips[1] as HTMLElement);
    expect(screen().queryByRole("menu", { name: "Ações" })).toBeNull();
  });

  test("an admin moves a teammate's account; twelve accounts keep one width of place, long names included", async () => {
    const many: AiAccounts["accounts"] = [
      claude("acct_j", "Conta do João", {
        mine: false,
        ownerId: "u-joao",
        ownerName: "João",
        email: null,
        useOrder: 0,
      }),
      ...Array.from({ length: 11 }, (_, i) =>
        claude(`acct_${i}`, i === 10 ? "Assinatura corporativa compartilhada da equipe de produto" : `Conta ${i + 2}`, {
          useOrder: i + 1,
        }),
      ),
    ].map((a, i) => (i === 0 ? ({ ...a, canMove: true } as never) : a));
    await go("settings/usage?tab=accounts", onPlans(), many);
    await openOrder();
    expect(
      within(order() as HTMLElement).getByRole("button", { name: "Mover Conta do João, número 1 na ordem" }),
    ).toBeTruthy();
    expect(places().map(([n]) => n)).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 1)));
    expect(places().at(-1)?.[1]).toBe("Assinatura corporativa compartilhada da equipe de produto");
  });

  test("an account signed in once per agent is one row with one place; moving it moves all its logins", async () => {
    const state = onPlans();
    // Trabalho signed in three times for all agents (a run may move to each), with Pessoal placed between two of them.
    const team = (id: string, useOrder: number) =>
      claude(id, "Trabalho", { email: "trabalho@example.com", sameAs: "acct_t1", useOrder, shared: true });
    await go("settings/usage?tab=accounts", state, [
      team("acct_t1", 0),
      claude("acct_p", "Pessoal", { useOrder: 1, sameAs: "acct_p" }),
      team("acct_t2", 2),
      team("acct_t3", 3),
    ]);
    await openOrder();
    expect(places()).toEqual([
      ["1", "Trabalho"],
      ["2", "Pessoal"],
    ]);
    await moveDown("Mover Trabalho, número 1 na ordem");
    expect(state.calls.filter((c) => c.method === "machines.moveAccountInOrder").map((c) => c.args.slice(1))).toEqual([
      ["acct_t1", 1],
    ]);
    expect(places()).toEqual([
      ["1", "Pessoal"],
      ["2", "Trabalho"],
    ]);
  });

  test("a row that goes by a login with no place moves its account by one of its logins that has one", async () => {
    const state = onPlans();
    // Trabalho's first login thinks for one agent alone (no place); its second serves everyone and has one.
    await go("settings/usage?tab=accounts", state, [
      claude("acct_t1", "Trabalho", { email: "trabalho@example.com", sameAs: "acct_t1", shared: false }),
      claude("acct_t2", "Trabalho", { email: "trabalho@example.com", sameAs: "acct_t1", useOrder: 1 }),
      claude("acct_p", "Pessoal", { useOrder: 0, sameAs: "acct_p" }),
    ]);
    await openOrder();
    expect(places()).toEqual([
      ["1", "Pessoal"],
      ["2", "Trabalho"],
    ]);
    const grip = within(order() as HTMLElement).getByRole("button", { name: "Mover Trabalho, número 2 na ordem" });
    // The row goes by the login that has the place.
    expect(grip.getAttribute("data-order-grip")).toBe("acct_t2");
    await click(grip);
    const menu = screen().getByRole("menu", { name: "Ações" });
    await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: "Mover para cima" })));
    await settle(6);
    expect(state.calls.filter((c) => c.method === "machines.moveAccountInOrder").map((c) => c.args.slice(1))).toEqual([
      ["acct_t2", 0],
    ]);
    expect(places()).toEqual([
      ["1", "Trabalho"],
      ["2", "Pessoal"],
    ]);
  });

  test("a drop before another row moves the account there", async () => {
    const state = onPlans();
    await go("settings/usage?tab=accounts", state, ORDER);
    await openOrder();
    const rows = [...(order() as HTMLElement).querySelectorAll<HTMLElement>(".plan-row")];
    const grip = rows[1]?.querySelector("button.plan-row__place") as HTMLElement;
    const target = rows[0] as HTMLElement;
    target.getBoundingClientRect = () =>
      ({ top: 0, height: 40, bottom: 40, left: 0, right: 400, width: 400 }) as DOMRect;
    const data = { setData: () => {}, setDragImage: () => {}, effectAllowed: "", dropEffect: "" };
    await act(async () => {
      fireEvent.dragStart(grip, { dataTransfer: data });
      fireEvent.dragOver(target, { dataTransfer: data, clientY: 5 });
    });
    expect(target.dataset.drop).toBe("before");
    await act(async () => fireEvent.drop(target, { dataTransfer: data, clientY: 5 }));
    await settle(6);
    expect(state.calls.filter((c) => c.method === "machines.moveAccountInOrder").map((c) => c.args.slice(1))).toEqual([
      ["acct_b", 0],
    ]);
  });
});
