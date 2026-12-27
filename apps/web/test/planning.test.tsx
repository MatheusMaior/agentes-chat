import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type Issue, type IssueActivity, type IssueWork } from "@agenteschat/client";
import { browserTimezone } from "@agenteschat/client/lib/routines";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { splitCriteria } from "@/pages/IssuesPage";
import { ADA_ID, ATLAS_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { openRoutine, renderApp, routineRow, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const key = async (el: Element, k: string) => {
  await act(async () => {
    fireEvent.keyDown(el, { key: k });
    fireEvent.keyUp(el, { key: k });
  });
  await act(() => new Promise((r) => setTimeout(r, 0)));
};
const pick = async (combobox: HTMLElement, option: string | RegExp) => {
  combobox.focus();
  await key(combobox, "Enter");
  await click(within(screen().getByRole("listbox")).getByRole("option", { name: option }));
  await settle(3);
};
const go = async (path: string, api = createFakeApi(seedState())) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api });
  await settle(8);
  return { ...r, api };
};
const column = (name: string) => screen().getByRole("region", { name });
/** Opens "Assignee" from its button, ticks or unticks each of `names` in its dialog, and hands the dialog back open. */
const pickWho = async (from: HTMLElement, names: string[]) => {
  await click(within(from).getByRole("button", { name: /^Responsável/ }));
  await settle(2);
  const picker = screen().getByRole("dialog", { name: "Responsável" });
  for (const name of names) {
    await click(within(picker).getByRole("checkbox", { name: new RegExp(`^${name}`) }));
    await settle(3);
  }
  return picker;
};
// The title after its number ("#131 Confirmação…" on one row).
const cardTitles = (el: HTMLElement) =>
  Array.from(el.querySelectorAll(".issue-card__title")).map((x) => x.textContent?.replace(/^#\d+ /, ""));
/** Radix tabs switch on mouse down. */
const tab = async (name: string | RegExp) => {
  await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name }), { button: 0 }));
  await settle(3);
};

describe("Issues (board and list)", () => {
  test("board by status with counts, summary, PR, priority and due date", async () => {
    await go("issues");
    expect(screen().getByRole("heading", { level: 1, name: "Tarefas" })).toBeTruthy();
    expect(screen().getByText("5 em aberto · 3 com agentes")).toBeTruthy();
    expect(cardTitles(column("A fazer"))).toEqual([
      "Tabela de concorrentes atualizada",
      "Confirmação do agendamento por WhatsApp",
    ]);
    expect(column("Em revisão").textContent).toContain("PR #42");
    const wa = screen().getByRole("link", { name: "#131 Confirmação do agendamento por WhatsApp" });
    expect(wa.textContent).toContain("Alta");
    expect(wa.textContent).toContain("produto");
    expect(wa.textContent).toContain("João");
    expect(column("Feito").textContent).toContain("2");
    // The route title link goes to the detail.
    expect(wa.getAttribute("href")).toBe(`/org/${ORG_ID}/issues/131`);
    // An agent with a live run shows only on its card (its one state and the criteria done), never above the board.
    expect(screen().queryByRole("region", { name: "Agentes trabalhando agora" })).toBeNull();
    const timeout = screen().getByRole("link", {
      name: "#129 Timeout no agendamento em horários de pico, Trabalhando",
    });
    expect(timeout.querySelector('[title="1 de 2 critérios de aceite"]')?.textContent).toBe("1/2");
  });

  test("ten agents on tasks: the ones at work stay on the board, the stalled one is a count among the page's, and the board still ends its page", async () => {
    const state = seedState();
    const [ada] = state.agents;
    if (!ada) throw new Error("no agent");
    const names = ["Bento", "Cora", "Davi", "Elis", "Faro", "Gael", "Hana", "Iris", "Juno"];
    state.agents.push(
      ...names.map((name, k) => ({ ...ada, id: `agent-at-work-${k}`, name, handle: name.toLowerCase() })),
    );
    const states: IssueWork["state"][] = ["running", "waiting_approval", "running", "waiting_input", "running"];
    const api = createFakeApi(state);
    const list = api.issues.list;
    api.issues.list = async (orgId, filters) => {
      const all = await list(orgId, filters);
      const at = all.find((i) => i.work);
      const work = at?.work;
      if (!at || !work) return all;
      const extra = names.map(
        (name, k): Issue => ({
          ...at,
          id: `iss-at-work-${k}`,
          number: 200 + k,
          title: `${name} revisa a integração do agendamento com o calendário da clínica, etapa ${k + 1} de ${names.length}`,
          assignees: [{ type: "agent", id: `agent-at-work-${k}` }],
          pullRequests: [],
          work: {
            ...work,
            agentId: `agent-at-work-${k}`,
            state: k === names.length - 1 ? "stalled" : (states[k % states.length] ?? "running"),
            steps: [{ tool: "update_issue", detail: `#${200 + k}`, at: work.since }],
          },
        }),
      );
      return [...all, ...extra];
    };
    await go("issues", api);
    // Nobody at work gets a card above the board: their own cards on it already say so.
    expect(screen().queryByRole("region", { name: "Agentes trabalhando agora" })).toBeNull();
    // No strip over the board: one quiet count beside the page's others.
    expect(screen().queryByRole("region", { name: "Tarefas paradas" })).toBeNull();
    const stalled = screen().getByRole("button", { name: "1 parada" });
    expect(stalled.closest(".ac-pagehead__count")).toBeTruthy();
    // Nothing comes after the board's split, up to the work area: when what is above squeezes it, it keeps a window's
    // height and the page scrolls down to it (over-pages.css), with nothing for its columns to run over.
    let el: Element | null = document.querySelector(".issues-boardframe.page-split");
    expect(el).toBeTruthy();
    for (; el && !el.matches(".shell__main"); el = el.parentElement) {
      expect(el.nextElementSibling).toBeNull();
      expect(el.parentElement?.hasAttribute("data-has-split")).toBe(true);
    }
  });

  test("a click opens the details dialog (kept in the URL); Escape closes it", async () => {
    const { router } = await go("issues");
    await click(screen().getByRole("link", { name: "#131 Confirmação do agendamento por WhatsApp" }));
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Confirmação do agendamento por WhatsApp" });
    expect(dialog.textContent).toContain("#131");
    expect(within(dialog).getByRole("region", { name: "Pedir a um agente" })).toBeTruthy();
    expect(within(dialog).getByRole("group", { name: "Detalhes da tarefa" })).toBeTruthy();
    expect(within(dialog).queryByRole("complementary", { name: "Detalhes da tarefa" })).toBeNull();
    expect(router.state.location.href).toContain("?open=131");
    await act(async () => fireEvent.keyDown(document.body, { key: "Escape" }));
    await settle(2);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(router.state.location.href).not.toContain("open=");
  });

  test("the dialog's bar: #131 and the title, then one ⋯ beside the × with its page and Excluir", async () => {
    const { router } = await go("issues?open=131");
    const dialog = screen().getByRole("dialog", { name: "Confirmação do agendamento por WhatsApp" });
    const close = dialog.querySelector(".ac-details__close") as HTMLElement;
    expect([...close.querySelectorAll(".ac-btn")].map((b) => b.getAttribute("aria-label"))).toEqual([
      "Mais opções",
      "Fechar",
    ]);
    // Nothing else on the bar: no buttons above or beside the title to squeeze it.
    expect(dialog.querySelector(".ac-details__actions")).toBeNull();
    const more = within(close).getByRole("button", { name: "Mais opções" });
    more.focus();
    await key(more, "Enter");
    const items = within(screen().getByRole("menu")).getAllByRole("menuitem");
    expect(items.map((m) => m.textContent)).toEqual(["Abrir página da tarefa", "Excluir tarefa"]);
    await click(items[0] as HTMLElement);
    await settle(4);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/issues/131`);
  });

  test("an issue's link with ?open= reopens its details", async () => {
    await go("issues?open=131");
    expect(screen().getByRole("dialog", { name: "Confirmação do agendamento por WhatsApp" })).toBeTruthy();
  });

  test("Filtro: who has it and the priority, as chips; the search; the list from Exibição", async () => {
    const state = seedState();
    await go("issues", createFakeApi(state));
    const filterMenu = async (name: string) => {
      const trigger = screen().getByRole("button", { name });
      trigger.focus();
      await key(trigger, "Enter");
      return screen().getByRole("menu");
    };
    const pickIn = async (menu: HTMLElement, name: string) => {
      await click(within(menu).getByRole("menuitemcheckbox", { name }));
      await settle(3);
    };
    const closeMenu = async () => {
      await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
      await settle(2);
    };
    // Me first, then the agents and the people with a task here, then nobody; then the priorities; then the labels the
    // tasks here have.
    let menu = await filterMenu("Filtro");
    expect(
      within(menu)
        .getAllByRole("menuitemcheckbox")
        .map((o) => o.querySelector(".ac-menu__label")?.textContent),
    ).toEqual([
      "Eu",
      "Ada",
      "Atlas",
      "João",
      "Sem responsável",
      "Alta",
      "Normal",
      "Baixa",
      "agendamento",
      "bug",
      "ops",
      "pesquisa",
      "produto",
    ]);
    await pickIn(menu, "Ada");
    // An open menu hides the rest of the page from the accessibility tree: read the board once it closes.
    await closeMenu();
    expect(cardTitles(column("A fazer"))).toEqual(["Tabela de concorrentes atualizada"]);
    expect(cardTitles(column("Em andamento"))).toEqual(["Timeout no agendamento em horários de pico"]);
    // In use: a chip that reads it and opens the same menu; kept for me.
    expect(screen().getByRole("button", { name: "Responsável: Ada" })).toBeTruthy();
    expect(state.issuesView?.assignees).toEqual([`agent:${ADA_ID}`]);
    await click(screen().getByRole("button", { name: "Limpar Ada" }));
    await settle(3);
    expect(screen().queryByRole("button", { name: "Responsável: Ada" })).toBeNull();
    expect(state.issuesView?.assignees).toEqual([]);
    // Mine: none here.
    menu = await filterMenu("Filtro");
    await pickIn(menu, "Eu");
    expect(screen().getByText("Nenhuma tarefa com esses filtros.")).toBeTruthy();
    await pickIn(menu, "Eu");
    await pickIn(menu, "Alta");
    await closeMenu();
    expect(
      screen()
        .getAllByRole("link", { name: /^#\d+/ })
        .map((l) => l.getAttribute("aria-label")),
    ).toEqual(["#131 Confirmação do agendamento por WhatsApp", "#128 Login devolve 401 depois do deploy das 9h"]);
    await click(screen().getByRole("button", { name: "Limpar Alta" }));
    await settle(3);
    await type(screen().getByRole("searchbox", { name: "Buscar tarefas" }), "#128");
    await settle(4);
    expect(screen().getAllByRole("link", { name: /^#\d+/ })).toHaveLength(1);
    await type(screen().getByRole("searchbox", { name: "Buscar tarefas" }), "");
    await settle(4);
    await click(screen().getByRole("button", { name: "Exibição: Quadro · Etapa" }));
    await settle(2);
    await click(within(screen().getByRole("dialog", { name: "Exibição" })).getByRole("button", { name: "Lista" }));
    await settle(3);
    const rows = screen().getAllByRole("listitem");
    expect(rows).toHaveLength(7);
    expect(rows[0]?.textContent).toContain("#132");
    expect(rows.find((r) => r.textContent?.includes("#126"))?.textContent).toContain("Feito");
    // The list is a table: one line of column names, one for each thing "Display" has on (no task here has a
    // project, and "Project" still has its column), and every row's facts in those columns (issues.css gives each
    // fact its column by `data-fact`).
    const list = rows[0]?.closest(".issue-table") as HTMLElement;
    expect([...list.querySelectorAll(".issue-table__head > [data-column]")].map((c) => c.textContent)).toEqual([
      "Tarefa",
      "Responsável",
      "Projeto",
      "Rótulo",
      "Prioridade",
      "Prazo",
      "Critérios",
      "GitHub",
    ]);
    expect(state.issuesView?.layout).toBe("list");
  });

  test("Nova tarefa: title, criteria from '-' lines, assignee (each by its face), priority and a pasted print", async () => {
    const state = seedState();
    const [ada, atlas] = state.agents;
    if (ada) ada.appearance = { color: "green", accessory: "headphones" };
    if (atlas) atlas.appearance = { color: "rose", accessory: "crown" };
    const { api } = await go("issues", createFakeApi(state));
    await click(screen().getByRole("button", { name: "Nova tarefa" }));
    const dialog = screen().getByRole("dialog", { name: "Nova tarefa" });
    const create = within(dialog).getByRole("button", { name: "Criar tarefa" });
    expect(create.hasAttribute("disabled")).toBe(true);
    await type(within(dialog).getByLabelText("Título"), "Exportar agenda em PDF");
    const text = within(dialog).getByLabelText("Descrição e critérios de aceite");
    await type(text, "Pedido de 18 reviews.\n- Botão na agenda\n- PDF com o logo da clínica");
    expect(dialog.textContent).toContain("2 critérios de aceite");
    // A print pasted into the box goes to the Drive at once and shows under the text.
    const print = new File(["png"], "image.png", { type: "image/png" });
    await act(async () => fireEvent.paste(text, { clipboardData: { files: [print] } }));
    await settle(4);
    expect(within(dialog).getByRole("button", { name: "Remover image.png" })).toBeTruthy();
    // Who takes it: a small button that opens the people and agents, me first, each one by their face and a box.
    const picker = await pickWho(dialog, []);
    const leads = [...picker.querySelectorAll<HTMLElement>(".scope-row")].map((row) => {
      const face = row.querySelector<HTMLElement>(".ac-avatar");
      return [
        row.querySelector(".scope-row__text > span")?.textContent,
        face?.getAttribute("data-kind") === "agent" ? face.getAttribute("data-accessory") : face?.textContent,
      ];
    });
    expect(leads).toEqual([
      ["Walter", "W"],
      ["João", "J"],
      ["Ada", "headphones"],
      ["Atlas", "crown"],
    ]);
    expect(picker.textContent).toContain("0 selecionados");
    // Several can have it: an agent and a person, on top as tokens in the order they were picked.
    await click(within(picker).getByRole("checkbox", { name: /^Ada/ }));
    await click(within(picker).getByRole("checkbox", { name: /^João/ }));
    await settle(3);
    expect(picker.textContent).toContain("2 selecionados");
    expect(within(picker).getByRole("button", { name: "Remover João" })).toBeTruthy();
    await click(within(picker).getByRole("button", { name: "Pronto" }));
    await settle(3);
    expect(screen().queryByRole("dialog", { name: "Responsável" })).toBeNull();
    const who = within(dialog).getByRole("button", { name: "Responsável: Ada e João" });
    expect(within(who).getByRole("img", { name: "Ada e João" }).querySelectorAll(".ac-avatar")).toHaveLength(2);
    expect(who.lastChild?.textContent).toBe("Ada e João");
    expect(dialog.textContent).toContain("com a descrição, os critérios e os anexos");
    const priority = within(dialog).getByRole("button", { name: "Prioridade: Normal" });
    priority.focus();
    await key(priority, "Enter");
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Alta" }));
    await settle(3);
    await click(create);
    await settle(5);
    expect(screen().getByText("Tarefa #133 criada.")).toBeTruthy();
    // An agent picked at creation starts right away ("Pedir"): in progress.
    expect(cardTitles(column("Em andamento"))).toContain("Exportar agenda em PDF");
    const created = await api.issues.get(ORG_ID, 133);
    // The first agent picked starts and comes first; the person picked with it has the task too.
    expect(created).toMatchObject({
      description: "Pedido de 18 reviews.",
      priority: "high",
      assignees: [
        { type: "agent", id: ADA_ID },
        { type: "person", id: "u-joao" },
      ],
    });
    expect(created.criteria.map((c) => c.text)).toEqual(["Botão na agenda", "PDF com o logo da clínica"]);
    expect(created.artifacts).toHaveLength(1);
  });

  test("Nova tarefa with an agent that can't start: created, why it didn't start, and Pedir de novo starts it", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const ask = api.issues.askAgent;
    let refusals = 1;
    api.issues.askAgent = async (orgId, id, agentId) => {
      if (refusals-- > 0)
        throw new ApiError(403, "audience.only", "Ada only replies to Walter.", {
          agentName: "Ada",
          names: ["Walter"],
        });
      return ask(orgId, id, agentId);
    };
    await go("issues", api);
    await click(screen().getByRole("button", { name: "Nova tarefa" }));
    const dialog = screen().getByRole("dialog", { name: "Nova tarefa" });
    await type(within(dialog).getByLabelText("Título"), "Exportar agenda em PDF");
    await click(within(await pickWho(dialog, ["Ada"])).getByRole("button", { name: "Pronto" }));
    await settle(3);
    await click(within(dialog).getByRole("button", { name: "Criar tarefa" }));
    await settle(8);
    const toast = () => [...document.querySelectorAll<HTMLElement>(".ac-toast")].at(-1) as HTMLElement;
    expect(toast().textContent).toContain("Tarefa #133 criada, mas a Ada não começou.");
    expect(toast().textContent).toContain("A Ada só responde a Walter.");
    // It stays hers, waiting in A fazer.
    expect((await api.issues.get(ORG_ID, 133)).assignees).toEqual([{ type: "agent", id: ADA_ID }]);
    await click(within(toast()).getByRole("button", { name: "Pedir de novo" }));
    await settle(8);
    expect(toast().textContent).toContain("Pedido enviado. A Ada trabalha na conversa da tarefa");
    expect(cardTitles(column("Em andamento"))).toContain("Exportar agenda em PDF");
  });

  test("Nova tarefa: a stray press outside or Esc keeps what was written; × still closes it", async () => {
    await go("issues");
    await click(screen().getByRole("button", { name: "Nova tarefa" }));
    const dialog = screen().getByRole("dialog", { name: "Nova tarefa" });
    // Empty, Esc closes it as before.
    await key(within(dialog).getByLabelText("Título"), "Escape");
    await settle(2);
    expect(screen().queryByRole("dialog", { name: "Nova tarefa" })).toBeNull();
    await click(screen().getByRole("button", { name: "Nova tarefa" }));
    const again = screen().getByRole("dialog", { name: "Nova tarefa" });
    await type(within(again).getByLabelText("Título"), "Exportar agenda");
    await key(within(again).getByLabelText("Título"), "Escape");
    const scrim = document.querySelector(".ac-dialog__scrim") as HTMLElement;
    await act(async () => {
      fireEvent.pointerDown(scrim);
      fireEvent.click(scrim);
      await new Promise((r) => setTimeout(r, 0));
    });
    await settle(2);
    expect((within(again).getByLabelText("Título") as HTMLInputElement).value).toBe("Exportar agenda");
    await click(within(again).getByRole("button", { name: "Fechar" }));
    await settle(2);
    expect(screen().queryByRole("dialog", { name: "Nova tarefa" })).toBeNull();
  });

  test("Nova tarefa → formulário completo: the text splits into description and criteria, and comes back", async () => {
    await go("issues");
    await click(screen().getByRole("button", { name: "Nova tarefa" }));
    const dialog = screen().getByRole("dialog", { name: "Nova tarefa" });
    await type(within(dialog).getByLabelText("Título"), "Exportar agenda");
    await type(
      within(dialog).getByLabelText("Descrição e critérios de aceite"),
      "Pedido de clientes.\n- Botão na agenda",
    );
    await click(within(dialog).getByRole("button", { name: "Abrir o formulário completo" }));
    const field = (label: string, tag: string) =>
      within(dialog)
        .getAllByLabelText(label)
        .filter((e) => e.tagName === tag) as HTMLInputElement[];
    expect((within(dialog).getByLabelText("Título") as HTMLInputElement).value).toBe("Exportar agenda");
    expect(field("Descrição", "TEXTAREA")[0]?.value).toBe("Pedido de clientes.");
    expect(field("Critérios de aceite", "INPUT").map((e) => e.value)).toEqual(["Botão na agenda"]);
    // Its fields as the quick form's strip, under the title and over the description: no side column.
    expect(dialog.querySelector(".issue-new__side, aside")).toBeNull();
    const strip = dialog.querySelector(".issue-new__props") as HTMLElement;
    expect(strip.classList.contains("ac-props")).toBe(true);
    expect(strip.previousElementSibling?.getAttribute("aria-label")).toBe("Título");
    expect([...strip.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")?.replace(/:.*$/, ""))).toEqual(
      ["Projeto", "Responsável", "Prioridade", "Quem vê", "Prazo"],
    );
    const add = within(dialog).getByPlaceholderText("Adicionar critério");
    await type(add, "PDF com o logo");
    await key(add, "Enter");
    expect(field("Critérios de aceite", "INPUT").map((e) => e.value)).toEqual(["Botão na agenda", "PDF com o logo"]);
    expect(within(dialog).getByRole("region", { name: "Anexos" })).toBeTruthy();
    await click(within(dialog).getByRole("button", { name: "Voltar ao formulário rápido" }));
    expect((within(dialog).getByLabelText("Descrição e critérios de aceite") as HTMLTextAreaElement).value).toBe(
      "Pedido de clientes.\n\n- Botão na agenda\n- PDF com o logo",
    );
  });
});

describe("Tarefas: custom board columns", () => {
  const openMenu = async (name: string) => {
    const trigger = screen().getByRole("button", { name });
    trigger.focus();
    await key(trigger, "Enter");
    return screen().getByRole("menu");
  };

  test("Mais opções → Adicionar coluna: a name and the stage; the board then groups columns under stages", async () => {
    const { api } = await go("issues");
    // The default board: one column per stage, no stage headers.
    expect(screen().queryByRole("region", { name: "Ideias" })).toBeNull();
    await click(within(await openMenu("Mais opções")).getByRole("menuitem", { name: "Adicionar coluna" }));
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "Nova coluna" });
    const add = within(dialog).getByRole("button", { name: "Adicionar coluna" });
    expect(add.hasAttribute("disabled")).toBe(true);
    await type(within(dialog).getByLabelText("Nome"), "Ideias");
    await click(within(dialog).getByRole("radio", { name: /Em revisão/ }));
    expect(dialog.textContent).toContain("Fica no fim de Em revisão.");
    expect(dialog.textContent).toContain("primeira coluna de Em revisão");
    await click(add);
    await settle(5);
    expect(screen().getByText("Coluna Ideias criada")).toBeTruthy();
    const columns = await api.issues.columns(ORG_ID);
    expect(columns.filter((c) => c.stage === "in_review").map((c) => c.name)).toEqual([null, "Ideias"]);
    // Customized: the stage groups its two columns under a header.
    // (The stage comes first; its unnamed column carries the same name.)
    const stage = screen().getAllByRole("region", { name: "Em revisão" })[0] as HTMLElement;
    expect(within(stage).getByRole("region", { name: "Ideias" })).toBeTruthy();
  });

  test("a stage with the most columns says so in the dialog, before any refusal", async () => {
    const api = createFakeApi(seedState());
    for (let i = 1; i < 10; i++) await api.issues.addColumn(ORG_ID, { name: `C${i}`, stage: "todo" });
    await go("issues", api);
    await click(within(await openMenu("Mais opções")).getByRole("menuitem", { name: "Adicionar coluna" }));
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "Nova coluna" });
    await type(within(dialog).getByLabelText("Nome"), "Mais uma");
    await click(within(dialog).getByRole("radio", { name: /A fazer/ }));
    expect(dialog.textContent).toContain("A fazer já tem 10 colunas, o máximo de uma etapa. Exclua uma delas antes.");
    expect(within(dialog).getByRole("button", { name: "Adicionar coluna" }).hasAttribute("disabled")).toBe(true);
  });

  test("a column's menu: the first one says what lands there; the only one can't be deleted", async () => {
    await go("issues");
    const menu = await openMenu("Opções da coluna A fazer");
    expect(menu.textContent).toContain("Tarefas novas entram aqui.");
    expect(within(menu).getByRole("menuitem", { name: "Excluir coluna" }).getAttribute("aria-disabled")).toBe("true");
    expect(menu.textContent).toContain("Cada etapa precisa de pelo menos uma coluna.");
  });

  test("the task's column picker moves it (keyboard way); grouped by stage", async () => {
    const { api } = await go("issues");
    await api.issues.addColumn(ORG_ID, { name: "Esta semana", stage: "todo" });
    await click(screen().getByRole("link", { name: "#131 Confirmação do agendamento por WhatsApp" }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "Confirmação do agendamento por WhatsApp" });
    await pick(within(dialog).getByRole("combobox", { name: "Coluna" }), "Esta semana");
    await settle(4);
    const moved = await api.issues.get(ORG_ID, 131);
    const week = (await api.issues.columns(ORG_ID)).find((c) => c.name === "Esta semana");
    expect(moved.columnId).toBe(week?.id ?? "");
    expect(moved.status).toBe("todo");
  });
});

describe("Issue detail", () => {
  test("source, description, criteria with progress, its fields as one strip under who made it", async () => {
    await go("issues/131");
    expect(screen().getByRole("heading", { level: 1, name: "Confirmação do agendamento por WhatsApp" })).toBeTruthy();
    expect(screen().getByText(/#131 · criada por João/).textContent).toContain("a partir de uma mensagem no #eng");
    expect(screen().getByRole("link", { name: "uma mensagem no #eng" })).toBeTruthy();
    const criteria = screen().getByRole("region", { name: "Critérios de aceite" });
    expect(criteria.textContent).toContain("0 de 4");
    await click(within(criteria).getByLabelText("Paciente sem WhatsApp recebe SMS"));
    await settle(4);
    expect(screen().getByRole("region", { name: "Critérios de aceite" }).textContent).toContain("1 de 4");
    const strip = screen().getByRole("group", { name: "Detalhes da tarefa" });
    expect(within(strip).getByRole("combobox", { name: "Coluna" }).textContent).toContain("A fazer");
    expect(within(strip).getByRole("combobox", { name: "Prioridade" }).textContent).toContain("Alta");
    expect(strip.textContent).toContain("agendamento");
    // "Ver no calendário" went from under the field to the date's own popover.
    await click(within(strip).getByRole("button", { name: "Prazo" }));
    expect(screen().getByRole("link", { name: "Ver no calendário" }).getAttribute("href")).toBe(
      `/org/${ORG_ID}/calendar`,
    );
  });

  test("at every width the fields are one strip under who made it, in the order Coluna, Responsável, Prioridade, Prazo; what is not set waits behind Adicionar", async () => {
    await go("issues/131");
    // No side column, however wide the window.
    expect(screen().queryByRole("complementary", { name: "Detalhes da tarefa" })).toBeNull();
    expect(document.querySelector(".issue-aside, .issue-layout")).toBeNull();
    const strip = screen().getByRole("group", { name: "Detalhes da tarefa" });
    expect(strip.classList.contains("ac-props")).toBe(true);
    // Under "Criada por", over the tabs.
    expect(strip.previousElementSibling?.classList.contains("issue-details__head")).toBe(true);
    expect(strip.nextElementSibling?.querySelector('[role="tablist"]')).toBeTruthy();
    expect([...strip.querySelectorAll(".issue-prop")].map((p) => p.getAttribute("title"))).toEqual([
      "Coluna",
      "Responsável",
      "Prioridade",
      "Prazo",
    ]);
    const add = within(strip).getByRole("button", { name: "Adicionar" });
    await act(async () => fireEvent.keyDown(add, { key: "Enter" }));
    await settle(2);
    const menu = () => screen().getByRole("menu", { name: "Adicionar" });
    expect(
      within(menu())
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual(["Projeto", "Depois de uma tarefa", "Quem vê"]);
    // The field comes to the strip with its list already open.
    await click(within(menu()).getByRole("menuitem", { name: "Depois de uma tarefa" }));
    await settle(3);
    expect(strip.querySelector('[aria-label="Depois de uma tarefa"]')).toBeTruthy();
    expect(screen().getByRole("listbox", { name: "Depois de uma tarefa" })).toBeTruthy();
    await act(async () => fireEvent.keyDown(document.activeElement as Element, { key: "Escape" }));
    // A face in Responsável, the stage's mark in Coluna, the priority's in Prioridade.
    expect(within(strip).getByRole("button", { name: "Responsável: João" }).querySelector(".ac-avatar")).toBeTruthy();
    expect(within(strip).getByRole("combobox", { name: "Coluna" }).querySelector(".ac-icon")).toBeTruthy();
    expect(within(strip).getByRole("combobox", { name: "Prioridade" }).querySelector(".ac-icon")).toBeTruthy();
    // Then a hairline, its labels and "GitHub" to link one.
    expect(strip.querySelector(".ac-props__sep")).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "Adicionar link do GitHub" }).textContent).toBe("GitHub");
  });

  test("Coluna never shows an empty box: the task's stage until the board's columns come, then its column", async () => {
    const api = createFakeApi(seedState());
    const columns = api.issues.columns;
    let release: () => void = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    api.issues.columns = async (orgId) => {
      await held;
      return columns(orgId);
    };
    await go("issues/129", api);
    const coluna = () =>
      within(screen().getByRole("group", { name: "Detalhes da tarefa" })).getByRole("combobox", { name: "Coluna" });
    expect(coluna().textContent).toBe("Em andamento");
    await act(async () => release());
    await settle(6);
    expect(coluna().textContent).toBe("Em andamento");
    expect(coluna().hasAttribute("data-placeholder")).toBe(false);
  });

  test("on the plain board Coluna lists the columns alone: each is its stage, never its stage's name over it again", async () => {
    await go("issues/131");
    const coluna = within(screen().getByRole("group", { name: "Detalhes da tarefa" })).getByRole("combobox", {
      name: "Coluna",
    });
    coluna.focus();
    await key(coluna, "Enter");
    const list = screen().getByRole("listbox");
    expect(within(list).getByRole("option", { name: "Em andamento" })).toBeTruthy();
    expect(list.querySelector(".ac-menu__heading")).toBeNull();
  });

  test("title, description and criteria are edited where they are; leaving the field saves (Salvo)", async () => {
    const { api } = await go("issues/131");
    await click(screen().getByRole("heading", { level: 1, name: "Confirmação do agendamento por WhatsApp" }));
    const title = screen().getByRole("textbox", { name: "Título" });
    await type(title, "Confirmação por WhatsApp e SMS");
    await act(async () => fireEvent.blur(title));
    await settle(4);
    expect((await api.issues.get(ORG_ID, 131)).title).toBe("Confirmação por WhatsApp e SMS");
    expect(screen().getByRole("heading", { level: 1, name: "Confirmação por WhatsApp e SMS" })).toBeTruthy();
    expect(screen().getByText("Salvo")).toBeTruthy();

    await click(screen().getByRole("button", { name: "Editar a descrição" }));
    // The visual editor (contenteditable): its words are written in place, as typing would.
    const description = screen().getByRole("textbox", { name: "Descrição" });
    description.innerHTML = "<p>Mandar a confirmação 24 h antes da consulta.</p>";
    await act(async () => fireEvent.blur(description));
    await settle(4);
    expect((await api.issues.get(ORG_ID, 131)).description).toBe("Mandar a confirmação 24 h antes da consulta.");

    const criteria = () => screen().getByRole("region", { name: "Critérios de aceite" });
    await click(
      within(criteria()).getByRole("button", { name: 'Editar o critério "Paciente sem WhatsApp recebe SMS"' }),
    );
    const row = within(criteria()).getByRole("textbox", { name: "Critérios de aceite" });
    await type(row, "Paciente sem WhatsApp recebe um SMS");
    await act(async () => fireEvent.blur(row));
    await settle(4);
    const add = within(criteria()).getByRole("textbox", { name: "Adicionar critério" });
    await type(add, "Funciona no fim de semana");
    await key(add, "Enter");
    await settle(4);
    const saved = await api.issues.get(ORG_ID, 131);
    expect(saved.criteria).toHaveLength(5);
    expect(saved.criteria.map((c) => c.text)).toContain("Paciente sem WhatsApp recebe um SMS");
    expect(saved.criteria.at(-1)?.text).toBe("Funciona no fim de semana");
    expect(criteria().textContent).toContain("0 de 5");
  });

  test("in the dialog: the task's page at full height; Esc in the title being edited goes back and stays, Enter saves", async () => {
    const { api } = await go("issues?open=131");
    const dialog = screen().getByRole("dialog", { name: "Confirmação do agendamento por WhatsApp" });
    expect(dialog.className).toContain("ac-details--fill");
    expect(
      within(dialog).getByRole("heading", { level: 1, name: "Confirmação do agendamento por WhatsApp" }),
    ).toBeTruthy();
    expect(within(dialog).getByText(/^Criada por João/)).toBeTruthy();
    // "#131" and the title on one row, on the bar that never scrolls; "Criada por…" under it, in the body.
    const bar = dialog.querySelector(".ac-details__bar") as HTMLElement;
    const row = bar.querySelector(".issue-bartitle") as HTMLElement;
    expect(row.firstElementChild?.textContent).toBe("#131");
    expect(within(row).getByRole("heading", { level: 1 }).textContent).toBe("Confirmação do agendamento por WhatsApp");
    expect(dialog.querySelectorAll(".issue-details__title")).toHaveLength(1);
    expect(bar.textContent).not.toContain("Criada por");
    await click(within(dialog).getByRole("button", { name: "Editar o título" }));
    // Esc goes back to the title as it was, the dialog still open; Enter saves.
    const title = within(dialog).getByRole("textbox", { name: "Título" });
    await type(title, "Something else");
    await act(async () => fireEvent.keyDown(title, { key: "Escape" }));
    await settle(4);
    expect(screen().getByRole("dialog")).toBeTruthy();
    expect((await api.issues.get(ORG_ID, 131)).title).toBe("Confirmação do agendamento por WhatsApp");
    await click(within(dialog).getByRole("button", { name: "Editar o título" }));
    const again = within(dialog).getByRole("textbox", { name: "Título" });
    await type(again, "Confirmação por WhatsApp");
    await act(async () => fireEvent.keyDown(again, { key: "Enter" }));
    await settle(4);
    expect((await api.issues.get(ORG_ID, 131)).title).toBe("Confirmação por WhatsApp");
  });

  test("Assignee on the task page: a dialog ticks several, each change saved at once; the button says who", async () => {
    const { api } = await go("issues/131");
    const strip = screen().getByRole("group", { name: "Detalhes da tarefa" });
    const picker = await pickWho(strip, []);
    // Me too, first: a task is often mine.
    expect(
      within(picker)
        .getByRole("checkbox", { name: /^Walter/ })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(within(picker).getByRole("checkbox", { name: /^João/ }).getAttribute("aria-checked")).toBe("true");
    expect(picker.textContent).toContain("1 selecionado");
    // Each tick saves, with the dialog still open.
    await click(within(picker).getByRole("checkbox", { name: /^Walter/ }));
    await settle(4);
    expect((await api.issues.get(ORG_ID, 131)).assignees).toEqual([
      { type: "person", id: "u-joao" },
      { type: "person", id: "u-walter" },
    ]);
    await click(within(picker).getByRole("checkbox", { name: /^Atlas/ }));
    await settle(4);
    expect(picker.textContent).toContain("3 selecionados");
    // Taken off by its token on top.
    await click(within(picker).getByRole("button", { name: "Remover João" }));
    await settle(4);
    expect((await api.issues.get(ORG_ID, 131)).assignees).toEqual([
      { type: "person", id: "u-walter" },
      { type: "agent", id: ATLAS_ID },
    ]);
    await click(within(picker).getByRole("button", { name: "Pronto" }));
    await settle(4);
    expect(screen().queryByRole("dialog", { name: "Responsável" })).toBeNull();
    const who = within(strip).getByRole("button", { name: "Responsável: Walter e Atlas" });
    expect(who.lastChild?.textContent).toBe("Walter e Atlas");
    expect(within(who).getByRole("img", { name: "Walter e Atlas" })).toBeTruthy();
    // An agent has it now: nothing offers to ask one.
    expect(screen().queryByRole("region", { name: "Pedir a um agente" })).toBeNull();
    // The history names who each change was about.
    await tab("Histórico");
    const history = screen().getByRole("region", { name: "Histórico" }).textContent ?? "";
    expect(history).toContain("Walter atribuiu a tarefa a Atlas");
    expect(history).toContain("Walter tirou João da tarefa");
    await tab("Detalhes");
    // Everyone off: the field's name with the person glyph.
    const again = await pickWho(strip, ["Walter", "Atlas"]);
    await click(within(again).getByRole("button", { name: "Pronto" }));
    await settle(4);
    expect((await api.issues.get(ORG_ID, 131)).assignees).toEqual([]);
    expect(within(strip).getByRole("button", { name: "Responsável" }).querySelector(".ac-icon")).toBeTruthy();
  });

  test("Pedir à Ada: assigns the agent, moves to Em andamento and logs it", async () => {
    await go("issues/131");
    const ask = screen().getByRole("region", { name: "Pedir a um agente" });
    // Its buttons alone: no title over them, no sentence about how the agent works.
    expect(ask.textContent).not.toContain("comenta o plano aqui");
    await click(within(ask).getByRole("button", { name: "Pedir à Ada" }));
    await settle(6);
    expect(screen().queryByRole("region", { name: "Pedir a um agente" })).toBeNull();
    const aside = screen().getByRole("group", { name: "Detalhes da tarefa" });
    expect(within(aside).getByRole("combobox", { name: "Coluna" }).textContent).toContain("Em andamento");
    // The agent asked comes first; who had the task keeps it.
    expect(within(aside).getByRole("button", { name: "Responsável: Ada e João" })).toBeTruthy();
    await tab("Histórico");
    expect(screen().getByRole("region", { name: "Histórico" }).textContent).toContain("Walter pediu a Ada para fazer");
  });

  test("change the status: the history says it", async () => {
    await go("issues/131");
    const aside = screen().getByRole("group", { name: "Detalhes da tarefa" });
    await pick(within(aside).getByRole("combobox", { name: "Coluna" }), "Em revisão");
    await settle(4);
    await tab("Histórico");
    expect(screen().getByRole("region", { name: "Histórico" }).textContent).toContain("mudou o status para Em revisão");
  });

  test("the history of a merge: a GitHub account of nobody here by its name, and what keeps the task in review", async () => {
    const api = createFakeApi(seedState());
    const ada = { type: "agent" as const, id: ADA_ID };
    const row = { kind: "event" as const, author: ada, text: "", createdAt: new Date().toISOString() };
    api.issues.activity = async (): Promise<IssueActivity[]> => [
      { ...row, id: "m1", textCode: "pr_merged", textParams: { number: "40", login: "octocat" } },
      {
        ...row,
        id: "m2",
        textCode: "pr_merged_open_criteria",
        textParams: { number: "41", count: "1", status: "in_review" },
      },
      {
        ...row,
        id: "m3",
        textCode: "pr_merged_open_steps",
        textParams: { number: "42", count: "2", status: "in_review" },
      },
    ];
    await go("issues/129", api);
    await tab("Histórico");
    const history = screen().getByRole("region", { name: "Histórico" }).textContent ?? "";
    expect(history).toContain("octocat fez o merge do PR #40");
    expect(history).toContain(
      "Ada fez o merge do PR #41. Ainda há 1 critério em aberto, então a tarefa continua Em revisão",
    );
    expect(history).toContain("Ainda há 2 subtarefas em aberto");
  });

  test("the conversation is the task's first tab, with chat's own box", async () => {
    const { api } = await go("issues?open=131");
    const dialog = screen().getByRole("dialog", { name: "Confirmação do agendamento por WhatsApp" });
    expect(within(dialog).getAllByRole("tab")[0]?.textContent).toBe("Conversa");
    await tab("Conversa");
    await settle(6);
    // The chat's composer, never locked while sending; the message shows above it, oldest first.
    const box = within(dialog).getByRole("combobox", { name: "Comentar na tarefa · use @ para chamar um agente" });
    await type(box, "Começo amanhã.");
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await settle(5);
    expect((box as HTMLTextAreaElement).disabled).toBe(false);
    const at = (await api.issues.get(ORG_ID, 131)).conversation;
    expect(at).toBeTruthy();
    const posted = (await api.chat.messages(ORG_ID, at?.channelId ?? "", { threadId: at?.rootId })).map((m) => m.body);
    expect(posted.at(-1)).toBe("Começo amanhã.");
    expect(within(dialog).getByText("Começo amanhã.")).toBeTruthy();
    // Its root stands for the task: never drawn in the conversation.
    expect(within(dialog).queryByText(/^Task #131/)).toBeNull();
  });

  test("a card with new replies counts its messages among its facts; a turn live in it is the card's one state", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    // Something new in it for me: a conversation all read is no news on a card.
    state.unreadTasks = [{ issueId: (await api.issues.get(ORG_ID, 131)).id, unread: 1, mentions: 0 }];
    const list = api.issues.list;
    const conversation = {
      channelId: "task_c",
      rootId: "root_r",
      count: 6,
      lastAt: new Date().toISOString(),
      participants: [
        { type: "person" as const, id: "u-joao" },
        { type: "agent" as const, id: ADA_ID },
      ],
      working: true,
    };
    api.issues.list = async (orgId, filters) =>
      (await list(orgId, filters)).map((i) => (i.number === 131 ? { ...i, conversation } : i));
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      await go("issues", api);
      expect(logged.mock.calls.some((c) => String(c[0]).includes('unique "key"'))).toBe(false);
    } finally {
      logged.mockRestore();
    }
    const card = document.querySelector('[data-card="131"]') as HTMLElement;
    expect(card.querySelector('.ac-factline__fact[title="6 mensagens"]')?.textContent).toBe("6");
    expect(card.querySelector(".issue-card__state")?.textContent).toBe("Trabalhando");
    // The faces and the time of the old thread line live in the task's details now.
    expect(card.querySelector(".thread-line")).toBeNull();
    expect(document.querySelector('[data-card="132"] .ac-factline__fact[title$="mensagens"]')).toBeNull();
  });

  test("a link with a message opens the task's conversation at it", async () => {
    const api = createFakeApi(seedState());
    const at = await api.issues.conversation(ORG_ID, (await api.issues.get(ORG_ID, 131)).id);
    const said = await api.chat.post(ORG_ID, at.channelId, { body: "Olhem isto", threadId: at.rootId });
    await go(`issues/131?m=${said.id}`, api);
    expect(screen().getByRole("tab", { name: "Conversa" }).getAttribute("aria-selected")).toBe("true");
    expect(screen().getByText("Olhem isto")).toBeTruthy();
  });

  test("a missing issue says so on a quiet page, the way back above it", async () => {
    await go("issues/999");
    expect(screen().getByText("Tarefa não encontrada")).toBeTruthy();
    expect(screen().getByText("Esta tarefa não existe ou você não tem acesso.")).toBeTruthy();
    // Not an error's red strip: nothing broke.
    expect(document.querySelector(".ac-alert")).toBeNull();
  });

  test("a delegated task links to the review instead of asking to restart its parent", async () => {
    const api = createFakeApi(seedState());
    const get = api.issues.get;
    api.issues.get = async (org, number) => ({
      ...(await get(org, number)),
      work: null,
      downstream: [{ number: 49, title: "Review copy", state: "in_review", agentId: ADA_ID }],
    });
    await go("issues/129", api);
    const link = document.querySelector(".issue-handoffs a");
    expect(link?.getAttribute("href")).toBe(`/org/${ORG_ID}/issues/49`);
    expect(link?.textContent).toContain("Em revisão");
    expect(link?.textContent).toContain("Review copy");
    expect(document.querySelector(".issue-work.is-stalled")).toBeNull();
  });

  test("the agent's work: the same step in a row once with how many; a refused command says so", async () => {
    const api = createFakeApi(seedState());
    const get = api.issues.get;
    const step = (detail: string, minutes: number, outcome?: "refused") => ({
      tool: "permission_prompt",
      detail,
      at: new Date(Date.now() - minutes * 60_000).toISOString(),
      ...(outcome ? { outcome } : {}),
    });
    api.issues.get = async (orgId, number) => {
      const issue = await get(orgId, number);
      if (!issue.work) return issue;
      const steps = [3, 2, 1].map((m) => step("Run the unit tests", m)).concat(step("rm /etc/agentes", 0, "refused"));
      return { ...issue, work: { ...issue.work, steps } };
    };
    await go("issues/129", api);
    const lines = [...document.querySelectorAll(".issue-work__steps li")];
    // Each line: its mark, its words, its time.
    expect(lines.map((li) => li.children[1]?.textContent)).toEqual([
      "Rodou: Run the unit tests ×3",
      "Recusado: rm /etc/agentes",
    ]);
  });

  test("Parar on a task's work asks first only when the run is a routine's", async () => {
    const page = async (background: boolean) => {
      const api = createFakeApi(seedState());
      const get = api.issues.get;
      api.issues.get = async (orgId, number) => {
        const issue = await get(orgId, number);
        return issue.work
          ? { ...issue, work: { ...issue.work, state: "running", runId: "r-work", background } }
          : issue;
      };
      const cancel = spyOn(api.agents, "cancelRun");
      await go("issues/129", api);
      const work = document.querySelector(".issue-work") as HTMLElement;
      await click(within(work).getByRole("button", { name: "Parar" }));
      return cancel;
    };
    const chat = await page(false);
    expect(screen().queryByRole("dialog", { name: "Parar a execução desta rotina?" })).toBeNull();
    expect(chat).toHaveBeenCalledTimes(1);
    cleanup();
    const routine = await page(true);
    const ask = screen().getByRole("dialog", { name: "Parar a execução desta rotina?" });
    expect(routine).not.toHaveBeenCalled();
    await click(within(ask).getByRole("button", { name: "Parar" }));
    expect(routine).toHaveBeenCalledTimes(1);
  });

  test("the agent's work never names the task's own number; another task's stays", async () => {
    const api = createFakeApi(seedState());
    const get = api.issues.get;
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    api.issues.get = async (orgId, number) => {
      const issue = await get(orgId, number);
      if (!issue.work) return issue;
      const steps = [
        { tool: "update_issue", detail: "#7", at: at(2) },
        { tool: "update_issue", detail: `#${number}`, at: at(1) },
      ];
      return { ...issue, work: { ...issue.work, steps } };
    };
    await go("issues/129", api);
    const lines = [...document.querySelectorAll(".issue-work__steps li")];
    // "Updated a task" on that very task says nothing: no line.
    expect(lines.map((li) => li.children[1]?.textContent)).toEqual(["Atualizou uma tarefa · #7"]);
  });
});

describe("Rotinas", () => {
  test("one quiet list: the agent's face and name, when it repeats and when it runs next, the next one first", async () => {
    await go("routines");
    const weekly = routineRow("Resumo da semana");
    // The row is one button, all of it: what can be done with it is one press further, or in its own menu.
    expect(within(weekly).getAllByRole("button")).toHaveLength(1);
    expect(weekly.querySelector(".ac-avatar--agent")).toBeTruthy();
    expect(weekly.textContent).toContain("Toda segunda às 09:00");
    expect(weekly.querySelector(".routine-row__next")?.textContent).not.toBe("");
    // Where it delivers and what it cost are in its details.
    expect(weekly.textContent).not.toContain("#eng");
    expect(weekly.textContent).not.toContain("US$");
    // Its zone (São Paulo, the profile's too) is named only on a device elsewhere, which draws the next run in its own.
    expect(weekly.textContent?.includes("(horário\u00a0de\u00a0Brasília)")).toBe(
      browserTimezone() !== "America/Sao_Paulo",
    );
    const pr = routineRow("Revisar PR aberto");
    expect(pr.textContent).toContain("PR aberto no GitHub");
    // It waits on something other than the clock: no next run to say.
    expect(pr.querySelector(".routine-row__next")?.textContent).toBe("");
    // Paused ones are last, and muted.
    const rows = [...document.querySelectorAll(".routines-list > li")];
    const monthly = routineRow("Relatório mensal de reviews");
    expect(rows.at(-1)).toBe(monthly);
    expect(monthly.hasAttribute("data-quiet")).toBe(true);
    expect(monthly.textContent).toContain("Pausada");
    expect(rows.indexOf(weekly)).toBeLessThan(rows.indexOf(pr));
  });

  test("pause, run and stop from the row's menu; its runs in the details", async () => {
    await go("routines");
    const weekly = () => routineRow("Resumo da semana");
    const menu = async (item: string) => {
      await act(async () => fireEvent.contextMenu(within(weekly()).getByRole("button")));
      await settle(3);
      await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: item }));
      await settle(5);
    };
    await menu("Pausar");
    expect(weekly().textContent).toContain("Pausada");
    expect(screen().getByText(/Rotina pausada\./)).toBeTruthy();
    await menu("Retomar");
    expect(weekly().textContent).not.toContain("Pausada");
    await menu("Rodar agora");
    expect(weekly().dataset.state).toBe("running");
    await menu("Parar");
    expect(weekly().dataset.state).toBe("running");
    const ask = screen().getByRole("dialog", { name: "Parar “Resumo da semana”?" });
    await click(within(ask).getByRole("button", { name: "Parar" }));
    await settle(5);
    expect(screen().getByText("Execução parada.")).toBeTruthy();
    expect(weekly().dataset.state).toBe("active");
    // Straight to its runs, in plain words.
    await menu("Ver execuções");
    const details = screen().getByRole("dialog", { name: "Resumo da semana" });
    expect(
      within(details)
        .getByRole("tab", { name: /^Execuções/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(details.textContent).toContain("Parada por");
    expect(details.textContent).toContain("O orçamento do mês acabou");
    expect(details.textContent).toContain("Resumo postado no canal");
    await click(within(details).getByRole("button", { name: "Fechar detalhes" }));
    expect(screen().queryByRole("dialog", { name: "Resumo da semana" })).toBeNull();
    expect((await openRoutine("Resumo da semana")).textContent).toContain("Resuma o que");
  });

  test("Nova rotina: natural-language schedule is parsed before creating", async () => {
    await go("routines");
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    expect((within(dialog).getByLabelText("Frequência") as HTMLInputElement).value).toBe("Toda segunda às 09:00");
    // The zone has its own select, so the person can change it.
    expect(within(dialog).getByRole("combobox", { name: "Fuso horário" }).textContent).toContain(
      "Horário de Brasília · UTC−3",
    );
    await type(within(dialog).getByLabelText("Frequência"), "quando der");
    await settle(4);
    expect(dialog.textContent).toContain("Não entendi.");
    expect(within(dialog).getByRole("button", { name: "Criar rotina" }).hasAttribute("disabled")).toBe(true);
    await type(within(dialog).getByLabelText("Frequência"), "dias úteis às 8h30");
    await settle(4);
    expect(dialog.textContent).toContain("De segunda a sexta, às 08:30");
    await click(within(dialog).getByRole("button", { name: "Criar rotina" }));
    expect(dialog.textContent).toContain("Diga o que o agente deve fazer.");
    await type(within(dialog).getByLabelText("O que fazer"), "Liste os PRs abertos há mais de 2 dias.");
    await type(within(dialog).getByLabelText("Nome (opcional)"), "PRs parados");
    await click(within(dialog).getByRole("button", { name: "Criar rotina" }));
    await settle(5);
    expect(routineRow("PRs parados").textContent).toContain("De segunda a sexta, às 08:30");
  });

  test("Nova rotina: a template from one search fills the form, and all of it stays editable", async () => {
    const { api } = await go("routines");
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    const select = within(dialog).getByRole("combobox", { name: "Começar de um modelo" });
    expect(select.textContent).toContain("Escolher um modelo");
    select.focus();
    await key(select, "Enter");
    await settle(3);
    // Sections by area, plain work first; PRs live under Tecnologia, the last one.
    const groups = within(screen().getByRole("listbox"))
      .getAllByRole("group")
      .map((g) => g.getAttribute("aria-label"));
    expect(groups[0]).toBe("Equipe e rotina do dia");
    expect(groups.at(-1)).toBe("Tecnologia");
    const search = screen().getByRole("combobox", { name: "Buscar modelos" });
    await type(search, "sentry");
    const found = within(screen().getByRole("listbox")).getAllByRole("option");
    expect(found.map((o) => o.textContent)).toEqual([expect.stringContaining("Vigiar erros novos")]);
    expect(found[0]?.textContent).toContain("Precisa deste app: Sentry");
    await type(search, "fechamento semana");
    await click(within(screen().getByRole("listbox")).getByRole("option", { name: /Fechamento da semana/ }));
    await settle(4);
    expect((within(dialog).getByLabelText("O que fazer") as HTMLTextAreaElement).value).toContain("Resuma a semana");
    expect((within(dialog).getByLabelText("Nome (opcional)") as HTMLInputElement).value).toBe("Fechamento da semana");
    expect((within(dialog).getByLabelText("Frequência") as HTMLInputElement).value).toBe("Toda sexta às 17:00");
    expect(within(dialog).getByRole("combobox", { name: "Quando posta" }).textContent).toBe("Toda vez");
    expect(select.textContent).toContain("Fechamento da semana");
    await type(within(dialog).getByLabelText("Nome (opcional)"), "Sexta da equipe");
    await click(within(dialog).getByRole("button", { name: "Criar rotina" }));
    await settle(5);
    expect(routineRow("Sexta da equipe").textContent).toContain("Toda sexta às 17:00");
    const made = (await api.routines.list(ORG_ID)).find((r) => r.name === "Sexta da equipe");
    expect(made?.report).toBe("always");
  });

  test("Nova rotina: a template's app says so once picked, with a way to connect one not connected", async () => {
    await go("routines");
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    await pick(within(dialog).getByRole("combobox", { name: "Começar de um modelo" }), /Vigiar erros novos/);
    expect(dialog.textContent).toContain("Precisa deste app: Sentry");
    expect((within(dialog).getByLabelText("Frequência") as HTMLInputElement).value).toBe(
      "A cada hora, a partir das 00:00",
    );
    // The fake workspace has Sentry on neither list, so its page in the app store is one click away, over this page.
    const toStore = new URL(
      within(dialog).getByRole("link", { name: "Abrir a loja de apps" }).getAttribute("href") ?? "",
      "https://chat.example.com",
    );
    expect([toStore.pathname, toStore.searchParams.get("apps"), toStore.searchParams.get("app")]).toEqual([
      `/org/${ORG_ID}/routines`,
      "store",
      "sentry",
    ]);
    await pick(within(dialog).getByRole("combobox", { name: "Começar de um modelo" }), /Resumo diário de um canal/);
    expect(dialog.textContent).not.toContain("Precisa deste app");
    expect((within(dialog).getByLabelText("Frequência") as HTMLInputElement).value).toBe(
      "De segunda a sexta, às 09:00",
    );
    await pick(within(dialog).getByRole("combobox", { name: "Começar de um modelo" }), /Organizar tarefas novas/);
    expect(within(dialog).getByRole("combobox", { name: "Quando" }).textContent).toContain(
      "Quando um evento acontecer",
    );
    expect(within(dialog).getByRole("combobox", { name: "Evento" }).textContent).toContain("Tarefa criada no agentes");
    // A mailbox is the email trigger's own: the workspace has none, so its note and its link say what to do.
    await pick(within(dialog).getByRole("combobox", { name: "Começar de um modelo" }), /Preparar respostas de e-mail/);
    expect(within(dialog).getByRole("combobox", { name: "Quando" }).textContent).toContain("Quando chegar um e-mail");
    expect(dialog.textContent).toContain("Conecte uma caixa de e-mail primeiro.");
    expect(within(dialog).getByRole("button", { name: "Criar rotina" }).hasAttribute("disabled")).toBe(true);
  });

  test("Nova rotina: a template never writes over the person's words unasked", async () => {
    await go("routines");
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    const what = within(dialog).getByLabelText("O que fazer") as HTMLTextAreaElement;
    const select = () => within(dialog).getByRole("combobox", { name: "Começar de um modelo" });
    await type(what, "Minhas palavras");
    await pick(select(), /Plano do dia/);
    const ask = screen().getByRole("dialog", { name: "Trocar o que você escreveu por este modelo?" });
    await click(within(ask).getByRole("button", { name: "Cancelar" }));
    await settle(2);
    expect(what.value).toBe("Minhas palavras");
    expect(select().textContent).toContain("Escolher um modelo");
    await pick(select(), /Plano do dia/);
    await click(
      within(screen().getByRole("dialog", { name: /Trocar o que você escreveu/ })).getByRole("button", {
        name: "Trocar",
      }),
    );
    await settle(2);
    expect(what.value).toContain("Liste as tarefas abertas");
    // Untouched, it changes for another with nothing to ask.
    await pick(select(), /Tarefas atrasadas/);
    expect(screen().queryByRole("dialog", { name: /Trocar o que você escreveu/ })).toBeNull();
    expect(what.value).toContain("prazo vencido");
  });

  test("Nova rotina: a template's part in brackets holds the routine back, and says so", async () => {
    const { api } = await go("routines");
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    await pick(within(dialog).getByRole("combobox", { name: "Começar de um modelo" }), /Vigiar uma página/);
    const before = (await api.routines.list(ORG_ID)).length;
    await click(within(dialog).getByRole("button", { name: "Criar rotina" }));
    await settle(3);
    expect(dialog.textContent).toContain("Troque o texto entre parênteses primeiro.");
    expect((await api.routines.list(ORG_ID)).length).toBe(before);
    await type(within(dialog).getByLabelText("O que fazer"), "Abra exemplo.com e diga se o preço mudou.");
    await click(within(dialog).getByRole("button", { name: "Criar rotina" }));
    await settle(5);
    expect((await api.routines.list(ORG_ID)).length).toBe(before + 1);
  });

  test("Nova rotina: the search finds templates by words of their instructions, without accents", async () => {
    await go("routines");
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    const select = within(dialog).getByRole("combobox", { name: "Começar de um modelo" });
    select.focus();
    await key(select, "Enter");
    await settle(3);
    const search = screen().getByRole("combobox", { name: "Buscar modelos" });
    const found = () =>
      within(screen().getByRole("listbox"))
        .queryAllByRole("option")
        .map((o) => o.textContent ?? "");
    await type(search, "reunioes");
    expect(found()).toEqual([expect.stringContaining("Plano do dia")]);
    await type(search, "CONCORRENCIA");
    expect(found()).toEqual([expect.stringContaining("De olho na concorrência")]);
    await type(search, "sem resultado aqui");
    expect(found()).toEqual([]);
    expect(screen().getByRole("listbox").textContent).toContain("Nada encontrado com");
  });

  test("Nova rotina: the templates work from the keyboard alone, and Esc leaves the form open", async () => {
    await go("routines");
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    const select = within(dialog).getByRole("combobox", { name: "Começar de um modelo" });
    select.focus();
    await key(select, "Enter");
    await settle(3);
    const search = screen().getByRole("combobox", { name: "Buscar modelos" });
    await key(search, "Escape");
    await settle(3);
    expect(screen().queryByRole("listbox")).toBeNull();
    expect(screen().getByRole("dialog", { name: "Nova rotina" })).toBe(dialog);
    await key(select, "ArrowDown");
    await settle(3);
    const again = screen().getByRole("combobox", { name: "Buscar modelos" });
    await type(again, "pagamento");
    await key(again, "ArrowDown");
    await key(again, "Enter");
    await settle(4);
    expect(screen().queryByRole("listbox")).toBeNull();
    expect((within(dialog).getByLabelText("Nome (opcional)") as HTMLInputElement).value).not.toBe("");
    expect(select.textContent).not.toContain("Escolher um modelo");
  });

  test("an event-driven routine", async () => {
    await go("routines");
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await pick(within(dialog).getByRole("combobox", { name: "Quando" }), /^Quando um evento acontecer/);
    // Where events come from: the Event field's ⓘ, which also describes the select.
    const about = within(dialog).getByRole("button", { name: "Sobre Evento" });
    expect(document.getElementById(about.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Vem pelos apps da Acme. O agente recebe o evento como contexto.",
    );
    await pick(within(dialog).getByRole("combobox", { name: "Evento" }), "Deploy concluído");
    await type(within(dialog).getByLabelText("O que fazer"), "Confira os erros depois do deploy.");
    await click(within(dialog).getByRole("button", { name: "Criar rotina" }));
    await settle(5);
    expect(document.querySelector(".routines-list")?.textContent).toContain("Deploy concluído");
  });
});

describe("sidebar", () => {
  test("Routines shares the calendar entry unless pinned separately", async () => {
    await go("routines");
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    expect(within(nav).queryByRole("link", { name: "Rotinas" })).toBeNull();
    expect(within(nav).getByRole("link", { name: "Calendário" }).getAttribute("aria-current")).toBe("page");
    for (const [name, path] of [
      ["Tarefas", "issues"],
      ["Calendário", "calendar"],
    ]) {
      expect(within(nav).getByRole("link", { name }).getAttribute("href")).toBe(`/org/${ORG_ID}/${path}`);
    }
  });
});

describe("planning helpers", () => {
  test("criteria come from list lines", () => {
    expect(splitCriteria("Contexto.\n- um\n* dois\n[ ] três")).toEqual({
      description: "Contexto.",
      criteria: ["um", "dois", "três"],
    });
  });
});
