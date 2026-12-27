import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AgentGroup } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const INTEGRATIONS = "00000000-0000-4000-8000-0000000000e1";

/** Acme with a group, Integrations, holding Atlas (Ada in none); `role`: mine. */
function withGroups(groups: AgentGroup[] = [{ id: INTEGRATIONS, name: "Integrations", agentIds: [ATLAS_ID] }]) {
  const state = seedState();
  state.agentGroups = groups;
  return state;
}
const asMember = (state = seedState()) => {
  if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
  return state;
};
const go = async (state = seedState(), path = `c/${GENERAL_ID}`) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
/** Equipe › Setores (ADR 0148): a card per group, the agents in none last. */
const view = () => screen().getByRole("region", { name: "Setores" });
const group = (title: string) => {
  const root = within(view()).getByRole("region", { name: title });
  const agents = () => [...root.querySelectorAll("[data-agent-row]")].map((el) => el.textContent);
  return { root, agents };
};
const groupTitles = () => [...view().querySelectorAll(".team-sector-card h3")].map((h) => h.textContent);
/** Opens a "…" menu (Radix: keyboard) and gives the menu. */
const openMenu = async (name: string, within$ = view()) => {
  const button = within(within$).getByRole("button", { name });
  button.focus();
  await act(async () => {
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
  });
  await settle(2);
  return screen().getByRole("menu");
};
/** Opens a menu's submenu (Radix: → on its item) and gives it. */
const openSub = async (menu: HTMLElement, name: string) => {
  const item = within(menu).getByRole("menuitem", { name });
  await act(async () => {
    item.focus();
    fireEvent.keyDown(item, { key: "ArrowRight" });
  });
  await settle(2);
  return screen().getAllByRole("menu").at(-1) as HTMLElement;
};
const calls = (state: ReturnType<typeof seedState>, method: string) =>
  state.calls.filter((c) => c.method === method).map((c) => c.args.slice(1));
/** Equipe on one of its views (remembered in this browser). */
const team = (state = seedState(), shown: "sectors" | "list" = "sectors") => {
  localStorage.setItem("agentes.team.view", shown);
  return go(state, "team");
};
const pick = async (label: string, option: string) => {
  const field = screen().getByRole("combobox", { name: label });
  field.focus();
  await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
  await click(screen().getByRole("option", { name: option }));
};

describe("setores on Equipe (ADR 0083, ADR 0148)", () => {
  test("no groups: an empty state that says what setores are, and a way to create one", async () => {
    await team();
    expect(view().textContent).toContain("Organize o time por área");
    expect(within(view()).getByRole("button", { name: "Criar setor" })).toBeTruthy();
    // One way in: the bar's own "Novo setor" waits for the first one.
    expect(within(view()).queryByRole("button", { name: "Novo setor" })).toBeNull();
  });

  test("each setor is a card; the agents in none are under Sem setor", async () => {
    await team(
      withGroups([
        { id: INTEGRATIONS, name: "Integrations", agentIds: [ATLAS_ID] },
        { id: "00000000-0000-4000-8000-0000000000e2", name: "Lumen | Gestão e Financeiro", agentIds: [] },
      ]),
    );
    expect(groupTitles()).toEqual(["Integrations", "Lumen | Gestão e Financeiro", "Sem setor"]);
    expect(group("Sem setor").agents()).toEqual(["Ada"]);
    expect(group("Integrations").agents()).toEqual(["Atlas"]);
    // Only what is filled in has a row; the lead is set from the link by the name.
    const labels = (title: string) => [...group(title).root.querySelectorAll("dt")].map((d) => d.textContent);
    expect(labels("Lumen | Gestão e Financeiro")).toEqual([]);
    expect(labels("Integrations")).not.toContain("Responsável");
    expect(within(group("Integrations").root).getByRole("button", { name: "Definir responsável" })).toBeTruthy();
  });

  test("owners and admins create, edit, reorder and delete setores; deleting puts its agents back", async () => {
    const { state } = await team(withGroups());
    await click(within(view()).getByRole("button", { name: "Novo setor" }));
    const dialog = screen().getByRole("dialog", { name: "Novo setor" });
    await type(within(dialog).getByLabelText("Nome"), "  Produto ");
    await click(within(dialog).getByRole("radio", { name: /green/ }));
    await click(within(dialog).getByRole("button", { name: "Criar setor" }));
    expect(calls(state, "agentGroups.create")).toEqual([[{ name: "Produto", color: "green", icon: "person" }]]);
    expect(groupTitles()).toEqual(["Integrations", "Produto", "Sem setor"]);

    await click(within(await openMenu("Opções de Produto")).getByRole("menuitem", { name: "Mover para cima" }));
    expect(groupTitles()).toEqual(["Produto", "Integrations", "Sem setor"]);

    await click(within(await openMenu("Opções de Integrations")).getByRole("menuitem", { name: "Editar" }));
    const edit = screen().getByRole("dialog", { name: "Editar setor" });
    const name = within(edit).getByLabelText("Nome") as HTMLInputElement;
    expect(name.value).toBe("Integrations");
    expect((within(edit).getByRole("button", { name: "Salvar" }) as HTMLButtonElement).disabled).toBe(true);
    await type(name, "APIs");
    await click(within(edit).getByRole("button", { name: "Salvar" }));
    expect(calls(state, "agentGroups.update").at(-1)).toEqual([
      INTEGRATIONS,
      { name: "APIs", color: "graphite", icon: "person" },
    ]);

    await click(within(await openMenu("Opções de APIs")).getByRole("menuitem", { name: "Excluir setor" }));
    const sure = screen().getByRole("dialog", { name: "Excluir o setor APIs?" });
    expect(sure.textContent).toContain("Os agentes dele vão para Sem setor.");
    await click(within(sure).getByRole("button", { name: "Excluir setor" }));
    expect(calls(state, "agentGroups.remove")).toEqual([[INTEGRATIONS]]);
    expect(groupTitles()).toEqual(["Produto", "Sem setor"]);
    expect(group("Sem setor").agents()).toEqual(["Ada", "Atlas"]);
  });

  test("two of one name: each card says so, and Juntar moves one into the other", async () => {
    const TWIN = "00000000-0000-4000-8000-0000000000e2";
    const { state } = await team(
      withGroups([
        { id: INTEGRATIONS, name: "Financeiro", agentIds: [ATLAS_ID] },
        { id: TWIN, name: "financeiro", agentIds: [ADA_ID] },
      ]),
    );
    expect(view().querySelectorAll(".team-sector-card__twin")).toHaveLength(2);
    expect(view().querySelector(".team-sector-card__twin")?.textContent).toContain("Outro setor tem este nome.");
    await click(within(await openMenu("Opções de financeiro")).getByRole("menuitem", { name: "Juntar com outro" }));
    const dialog = screen().getByRole("dialog", { name: "Juntar o setor financeiro" });
    expect(dialog.textContent).toContain("Os agentes e canais dele passam para o setor escolhido");
    expect(within(dialog).getByRole("combobox", { name: "Juntar com" }).textContent).toBe("Financeiro");
    await click(within(dialog).getByRole("button", { name: "Juntar" }));
    expect(calls(state, "agentGroups.merge")).toEqual([[TWIN, INTEGRATIONS]]);
    expect(groupTitles()).toEqual(["Financeiro"]);
    expect(group("Financeiro").agents()).toEqual(["Atlas", "Ada"]);
    expect(view().querySelector(".team-sector-card__twin")).toBeNull();
  });

  test("the lead and the substitute are picked on the card", async () => {
    const { state } = await team(withGroups());
    // Nobody yet: no row of either, a link for the lead and the "…" for the substitute bring theirs.
    expect(screen().queryByRole("combobox")).toBeNull();
    await click(within(view()).getByRole("button", { name: "Definir responsável" }));
    await pick("Responsável por Integrations", "João");
    expect(calls(state, "agentGroups.update").at(-1)).toEqual([INTEGRATIONS, { leadUserId: "u-joao" }]);
    expect(within(view()).queryByRole("button", { name: "Definir responsável" })).toBeNull();
    await click(within(await openMenu("Opções de Integrations")).getByRole("menuitem", { name: "Definir substituto" }));
    await pick("Substituto em Integrations", "Walter");
    expect(calls(state, "agentGroups.update").at(-1)).toEqual([INTEGRATIONS, { backupUserId: "u-walter" }]);
  });

  test("an agent moves by dragging between cards, and from its row's menu in Lista", async () => {
    const { state } = await team(withGroups());
    // Dragged onto Sem setor: out of any setor.
    const atlas = within(group("Integrations").root).getByRole("link", { name: /Atlas/ });
    expect(atlas.getAttribute("draggable")).toBe("true");
    const dataTransfer = { setData: () => {}, getData: () => "" };
    await act(async () => fireEvent.dragStart(atlas, { dataTransfer }));
    const none = group("Sem setor").root;
    await act(async () => fireEvent.dragOver(none, { dataTransfer }));
    expect(none.getAttribute("data-drop")).toBe("true");
    await act(async () => fireEvent.drop(none, { dataTransfer }));
    await settle(3);
    expect(calls(state, "agentGroups.move").at(-1)).toEqual([ATLAS_ID, { groupId: null }]);
    expect(group("Sem setor").agents()).toEqual(["Ada", "Atlas"]);
    cleanup();

    const list = await team(withGroups(), "list");
    const table = screen().getByRole("table");
    const menu = await openMenu("Opções de Ada", table);
    // What the bar does for several, for this one; then Setor ▸ and Responde a ▸ (ADR 0148 addendum), each its own list.
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((o) => o.textContent),
    ).toEqual(["Mudar IA", "Mudar responsável", "Setor", "Responde a"]);
    const sectors = await openSub(menu, "Setor");
    expect(
      within(sectors)
        .getAllByRole("menuitemradio")
        .map((o) => o.textContent),
    ).toEqual(["Sem setor", "Integrations"]);
    await click(within(sectors).getByRole("menuitemradio", { name: "Integrations" }));
    expect(calls(list.state, "agentGroups.move")).toEqual([[ADA_ID, { groupId: INTEGRATIONS }]]);
    // A new setor made from a row takes that agent.
    await click(
      within(await openSub(await openMenu("Opções de Atlas", table), "Setor")).getByRole("menuitem", {
        name: "Novo setor",
      }),
    );
    const dialog = screen().getByRole("dialog", { name: "Novo setor" });
    await type(within(dialog).getByLabelText("Nome"), "Ops");
    await click(within(dialog).getByRole("button", { name: "Criar setor" }));
    expect(calls(list.state, "agentGroups.create")).toEqual([
      // A new setor starts in a color no other setor has: Integrations is graphite.
      [{ name: "Ops", agentIds: [ATLAS_ID], color: "indigo", icon: "person" }],
    ]);
  });

  test("members read the setores and have nothing to change them", async () => {
    await team(asMember(withGroups()));
    expect(groupTitles()).toEqual(["Integrations", "Sem setor"]);
    expect(group("Integrations").agents()).toEqual(["Atlas"]);
    expect(within(view()).queryByRole("button", { name: "Novo setor" })).toBeNull();
    expect(within(view()).queryByRole("button", { name: "Opções de Integrations" })).toBeNull();
    expect(within(view()).queryByRole("combobox")).toBeNull();
    expect(within(view()).getByRole("link", { name: /Atlas/ }).getAttribute("draggable")).toBeNull();
  });

  test("a change made elsewhere shows at once (the workspace's realtime)", async () => {
    const { sockets, state } = await team(withGroups());
    const socket = sockets.last();
    await act(async () => socket.open());
    await settle(3);
    // Someone else moved Ada into Integrations: the event says the groups changed, Equipe reads them again.
    state.agentGroups = [{ id: INTEGRATIONS, name: "Integrations", agentIds: [ADA_ID, ATLAS_ID] }];
    await act(async () => socket.push({ type: "event", scope: "org", event: { type: "agent.groups" } }));
    await settle(3);
    expect(group("Integrations").agents()).toEqual(["Ada", "Atlas"]);
    expect(groupTitles()).toEqual(["Integrations"]);
  });
});

describe("Organograma › Por setor with no setor", () => {
  const bySector = async (state: ReturnType<typeof seedState>) => {
    state.agentGroups = [];
    localStorage.setItem("agentes.team.view", "chart");
    await go(state, "team");
    await click(screen().getByRole("radio", { name: "Por setor" }));
  };

  test("says what setores give, and its button creates the first one in place", async () => {
    const state = seedState();
    await bySector(state);
    const empty = document.querySelector(".team-chart .ac-empty--page") as HTMLElement;
    expect(empty.textContent).toContain("Organize o time por área");
    expect(empty.querySelector(".ac-sticker")).not.toBeNull();
    await click(within(empty).getByRole("button", { name: "Criar setor" }));
    const dialog = screen().getByRole("dialog", { name: "Novo setor" });
    await type(within(dialog).getByLabelText("Nome"), "Vendas");
    await click(within(dialog).getByRole("button", { name: "Criar setor" }));
    expect(calls(state, "agentGroups.create")).toEqual([[{ name: "Vendas", color: "indigo", icon: "person" }]]);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".team-chart .ac-empty")).toBeNull();
    expect(screen().getByRole("region", { name: "Vendas" })).toBeTruthy();
  });

  test("who can't manage agents gets the honest line and no button", async () => {
    const state = asMember();
    await bySector(state);
    const empty = document.querySelector(".team-chart .ac-empty--page") as HTMLElement;
    expect(empty.textContent).toContain("Quem gerencia os agentes cria os setores");
    expect(within(empty).queryByRole("button")).toBeNull();
  });
});

describe("the Group field on the agent's page", () => {
  test("owners and admins pick it in Configurações and it saves with the page", async () => {
    const { state } = await go(withGroups(), `agents/${ADA_ID}?tab=settings&sec=identity`);
    const field = screen().getByRole("combobox", { name: "Setor" });
    expect(field.textContent).toBe("Sem setor");
    field.focus();
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    await click(screen().getByRole("option", { name: "Integrations" }));
    const bar = screen().getByRole("region", { name: "Alterações não salvas" });
    expect(bar.textContent).toContain("Identidade e jeito");
    await click(within(bar).getByRole("button", { name: /^Salvar/ }));
    await settle(4);
    expect(calls(state, "agentGroups.move")).toEqual([[ADA_ID, { groupId: INTEGRATIONS }]]);
    expect(screen().getByRole("combobox", { name: "Setor" }).textContent).toBe("Integrations");
  });

  test("its last row opens Equipe › Setores, for who manages agents only", async () => {
    localStorage.setItem("agentes.team.view", "list");
    await go(withGroups(), `agents/${ADA_ID}?tab=settings&sec=identity`);
    const field = screen().getByRole("combobox", { name: "Setor" });
    field.focus();
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    await click(screen().getByRole("option", { name: "Gerenciar setores" }));
    await settle(6);
    expect(view().querySelectorAll(".team-sector-card h3")[0]?.textContent).toBe("Integrations");
  });

  test("with no groups there is no field; a member reads the agent's group", async () => {
    await go(seedState(), `agents/${ADA_ID}?tab=settings&sec=identity`);
    expect(screen().queryByRole("combobox", { name: "Setor" })).toBeNull();
    cleanup();
    await go(asMember(withGroups()), `agents/${ATLAS_ID}?tab=settings&sec=identity`);
    expect(screen().queryByRole("combobox", { name: "Setor" })).toBeNull();
    // Under the face and its name, the card's width.
    expect(document.querySelector(".agp-id__more")?.textContent).toContain("Integrations");
  });
});

describe("a department where agents are picked", () => {
  /** Go to's rows of agents, for a typed query. */
  const found = async (query: string) => {
    await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
    await settle(4);
    await type(screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" }), query);
    await settle(2);
    return within(screen().getByRole("listbox", { name: "Resultados" }))
      .getAllByRole("option")
      .map((o) => o.textContent ?? "")
      .filter((o) => !o.startsWith("Pedir"));
  };

  test("typing it in Go to finds its agents, each row saying it", async () => {
    await go(withGroups());
    expect((await found("integrations"))[0]).toStartWith("Atlasagente · Ops · Integrations");
    cleanup();
    await go(seedState());
    expect((await found("integrations")).some((o) => o.startsWith("Atlas"))).toBe(false);
  });

  test("one I edit but can't write to is found by it on their page", async () => {
    const state = asMember(withGroups());
    const atlas = state.agents.find((a) => a.id === ATLAS_ID);
    const audience = { mode: "people", userIds: [] };
    Object.assign(atlas ?? {}, { audience, ownerUserId: "u-joao", canManage: false, canEdit: true });
    await go(state);
    expect((await found("integrations")).filter((o) => o.startsWith("Atlas"))).toEqual(["Atlas · Página do agente↵"]);
  });

  test("Equipe's search finds them too", async () => {
    localStorage.setItem("agentes.team.view", "list");
    await go(withGroups(), "team");
    await type(screen().getByRole("searchbox"), "integr");
    await settle(2);
    const rows = [...document.querySelectorAll(".team-table tbody tr:not(.team-table__section)")];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("Atlas");
  });

  /** The new agent's dialog on its last step, from a role. */
  const dialog = async (state: ReturnType<typeof seedState>) => {
    await go(state, "team");
    await click(
      within(document.querySelector(".ac-pagehead") as HTMLElement).getByRole("button", { name: "Criar agente" }),
    );
    const root = screen().getByRole("dialog", { name: "Criar agente" });
    await click(within(root).getByRole("option", { name: /^Iris/ }));
    await click(within(root).getByRole("button", { name: /^Continuar/ }));
    return root;
  };
  const moves = (state: ReturnType<typeof seedState>) =>
    state.calls.filter((c) => c.method === "agentGroups.move").map((c) => c.args.slice(1));
  const createdId = (state: ReturnType<typeof seedState>) => state.agents.find((a) => a.name === "Iris")?.id ?? "";

  test("a new agent: the field once there are departments, none at first; the one picked is where it goes", async () => {
    const state = withGroups();
    const root = await dialog(state);
    const field = within(root).getByRole("combobox", { name: "Setor" });
    expect(field.textContent).toBe("Sem setor");
    field.focus();
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    // No way out of the form in the list: leaving would throw it away.
    expect(
      screen()
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Sem setor", "Integrations"]);
    await click(screen().getByRole("option", { name: "Integrations" }));
    await click(within(root).getByRole("button", { name: /^Criar Iris/ }));
    await settle(8);
    expect(moves(state)).toEqual([[createdId(state), { groupId: INTEGRATIONS }]]);
  });

  test("left at none it goes nowhere; no departments, or no right to arrange agents, no field", async () => {
    const state = withGroups();
    const root = await dialog(state);
    await click(within(root).getByRole("button", { name: /^Criar Iris/ }));
    await settle(8);
    expect(createdId(state)).not.toBe("");
    expect(moves(state)).toEqual([]);
    cleanup();
    expect(within(await dialog(seedState())).queryByRole("combobox", { name: "Setor" })).toBeNull();
    cleanup();
    const maker = withGroups();
    const org = asMember(maker).me?.organizations[0];
    if (org) org.permissions = [...(org.permissions ?? []), "create_agents"].filter((p) => p !== "manage_agents");
    expect(within(await dialog(maker)).queryByRole("combobox", { name: "Setor" })).toBeNull();
  });
});
