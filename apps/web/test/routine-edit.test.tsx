import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type Connection, type ConnectorDef, keys } from "@agenteschat/client";
import { browserTimezone } from "@agenteschat/client/lib/routines";
import { defaultScheduler, notifyManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, CATALOG, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { hintOf, shownText } from "./hint";
import { openRoutine, renderApp, routineRow, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const key = async (el: Element, k: string) => {
  await act(async () => {
    fireEvent.keyDown(el, { key: k });
    fireEvent.keyUp(el, { key: k });
  });
  await settle(1);
};
const open = async (
  prepare?: (api: ReturnType<typeof createFakeApi>, state: ReturnType<typeof seedState>) => Promise<unknown>,
) => {
  const state = seedState();
  const api = createFakeApi(state);
  await prepare?.(api, state);
  await renderApp(`/org/${ORG_ID}/routines`, { api });
  await settle(8);
  return { state, api };
};
/** The “Quando” field: the creation form's schedule and triggers, in a dialog of their own. */
const quando = async (page: HTMLElement) => {
  await click(within(page).getByRole("button", { name: /^Quando: / }));
  await settle(4);
};
const pick = async (combobox: HTMLElement, option: string | RegExp) => {
  combobox.focus();
  await key(combobox, "Enter");
  await click(within(screen().getByRole("listbox")).getByRole("option", { name: option }));
  await settle(3);
};
/** The row's own menu: a right click, or the menu key on it. */
const menu = async (name: string, item: string) => {
  await act(async () => fireEvent.contextMenu(within(routineRow(name)).getByRole("button")));
  await settle(3);
  await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: item }));
  await settle(4);
};

describe("Rotinas: editar, duplicar, apagar", () => {
  test("Faz sozinha: taking an action away from the routine's page undoes Sempre nesta rotina", async () => {
    const { state } = await open();
    await menu("Resumo da semana", "Editar");
    const page = screen().getByRole("dialog", { name: "Resumo da semana" });
    const remove = within(page).getByRole("button", { name: /^Voltar a pedir antes de: / });
    await click(remove);
    await settle(4);
    const update = state.calls.find((c) => c.method === "routines.update");
    expect(update?.args[1]).toEqual({ ownActions: [] });
    expect(within(page).queryByRole("button", { name: /^Voltar a pedir antes de: / })).toBeNull();
  });

  test("Editar opens the routine's page; Quando opens its schedule and Salvar sends only what changed", async () => {
    const { state } = await open();
    await menu("Resumo da semana", "Editar");
    const page = screen().getByRole("dialog", { name: "Resumo da semana" });
    expect(screen().queryByRole("dialog", { name: "Editar rotina" })).toBeNull();
    await quando(page);
    const dialog = screen().getByRole("dialog", { name: "Quando" });
    // Only the schedule: what it does, its name and its agent stay on the page.
    expect(within(dialog).queryByLabelText("O que fazer")).toBeNull();
    expect(within(dialog).queryByLabelText("Título")).toBeNull();
    expect((within(dialog).getByLabelText("Frequência") as HTMLInputElement).value).toBe("toda segunda às 9h");
    expect(dialog.textContent).toContain("Toda segunda às 09:00");
    await type(within(dialog).getByLabelText("Frequência"), "dias úteis às 8h30");
    await settle(4);
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    await settle(6);
    const call = state.calls.find((c) => c.method === "routines.update");
    const patch = call?.args[1] as { trigger?: { type: string; rule?: unknown } };
    expect(Object.keys(patch)).toEqual(["trigger"]);
    // The phrase filled the picker; the rule is what's sent.
    expect(patch.trigger).toMatchObject({
      type: "schedule",
      rule: {
        freq: "daily",
        byWeekday: ["MO", "TU", "WE", "TH", "FR"],
        times: ["08:30"],
        timezone: "America/Sao_Paulo",
      },
    });
    expect(screen().getByText(/Rotina salva\. Próxima: /)).toBeTruthy();
    expect(screen().queryByRole("dialog", { name: "Quando" })).toBeNull();
    // The page under it shows the saved schedule.
    expect(page.textContent).toContain("De segunda a sexta, às 08:30");
  });

  test("When explains the choices while open and saves only the selected trigger", async () => {
    const { state } = await open();
    await menu("Resumo da semana", "Editar");
    await quando(screen().getByRole("dialog", { name: "Resumo da semana" }));
    const dialog = within(screen().getByRole("dialog", { name: "Quando" }));
    const trigger = dialog.getByRole("combobox", { name: "Quando" });
    expect(trigger.textContent).toBe("Em um horário definido");
    expect(dialog.queryByText(/um PR no GitHub/)).toBeNull();
    trigger.focus();
    await key(trigger, "Enter");
    const options = within(screen().getByRole("listbox"));
    await click(options.getByRole("option", { name: "Quando um evento acontecer", description: /um PR no GitHub/ }));
    await settle(3);
    expect(trigger.textContent).toBe("Quando um evento acontecer");
    expect(dialog.queryByLabelText("Frequência")).toBeNull();
    expect(dialog.queryByLabelText("Fuso horário")).toBeNull();
    expect(dialog.getByRole("combobox", { name: "Evento" })).toBeTruthy();
    expect(state.calls.some((c) => c.method === "routines.update")).toBe(false);
    await click(dialog.getByRole("button", { name: "Salvar" }));
    await settle(5);
    expect(state.calls.find((c) => c.method === "routines.update")?.args[1]).toEqual({
      trigger: { type: "event", event: "sentry.issue_created" },
    });
  });

  test("When keeps the saved schedule on Cancelar", async () => {
    const { state } = await open();
    await menu("Resumo da semana", "Editar");
    const page = screen().getByRole("dialog", { name: "Resumo da semana" });
    await quando(page);
    const dialog = within(screen().getByRole("dialog", { name: "Quando" }));
    await pick(dialog.getByRole("combobox", { name: "Quando" }), /^Quando o webhook for chamado/);
    await click(dialog.getByRole("button", { name: "Cancelar" }));
    await settle(3);
    expect(screen().queryByRole("dialog", { name: "Quando" })).toBeNull();
    expect(page.textContent).toContain("Toda segunda às 09:00");
    expect(state.calls.some((call) => call.method === "routines.update")).toBe(false);
  });

  test("cancelling the new routine discards its instructions and trigger together", async () => {
    const { state } = await open();
    const create = async () => {
      await click(screen().getByRole("button", { name: "Criar" }));
      await settle(3);
      return within(screen().getByRole("dialog", { name: "Nova rotina" }));
    };
    const first = await create();
    await type(first.getByLabelText("O que fazer"), "Resuma os pedidos.");
    await pick(first.getByRole("combobox", { name: "Quando" }), /^Quando o webhook for chamado/);
    await click(first.getByRole("button", { name: "Cancelar" }));
    await settle(3);
    const next = await create();
    expect((next.getByLabelText("O que fazer") as HTMLTextAreaElement).value).toBe("");
    expect(next.getByRole("combobox", { name: "Quando" }).textContent).toBe("Em um horário definido");
    expect(state.calls.some((c) => c.method === "routines.create")).toBe(false);
  });

  test("what it does on its own in connected apps: on its page, and in the new-routine form", async () => {
    await open();
    // "Editar" opens the routine's page, where everything edits in place; Faz sozinha is under what it does.
    await menu("Resumo da semana", "Editar");
    const page = screen().getByRole("dialog", { name: "Resumo da semana" });
    expect(within(page).getByRole("list", { name: "Faz sozinha" }).textContent).toBe("Enviar mensagem (Slack)");
    expect(shownText(page)).toContain("Cada execução faz isso sem pedir.");
    expect(hintOf("Faz sozinha", page).text).toContain(
      "Outros envios, exclusões, pagamentos e convites pedem aprovação antes",
    );
    await click(within(page).getByRole("button", { name: "Fechar detalhes" }));
    await settle(3);
    await click(screen().getByRole("button", { name: "Criar" }));
    await settle(3);
    const fresh = screen().getByRole("dialog", { name: "Nova rotina" });
    expect(shownText(fresh)).toContain("Só pede aprovação antes de enviar, pagar ou apagar de vez.");
    expect(hintOf("Faz sozinha", fresh).text).toContain("Nos apps conectados, ela faz as mudanças comuns sem pedir");
  });

  test("a new phrase must be understood before Save can use it, even with a previous preview", async () => {
    const { state, api } = await open();
    const parse = api.routines.parseRule;
    const gate = Promise.withResolvers<void>();
    api.routines.parseRule = async (...args) => {
      if (args[1] === "dias úteis às 8h30") await gate.promise;
      return parse(...args);
    };
    await menu("Resumo da semana", "Editar");
    await quando(screen().getByRole("dialog", { name: "Resumo da semana" }));
    const dialog = within(screen().getByRole("dialog", { name: "Quando" }));
    const field = dialog.getByLabelText("Frequência");
    const save = dialog.getByRole("button", { name: "Salvar" }) as HTMLButtonElement;
    await type(field, "dias úteis às 18h");
    await settle(4);
    expect(save.disabled).toBe(false);
    await type(field, "dias úteis às 8h30");
    await settle(3);
    expect(save.disabled).toBe(true);
    await click(save);
    expect(state.calls.some((c) => c.method === "routines.update")).toBe(false);
    gate.resolve();
    await settle(4);
    expect(save.disabled).toBe(false);
    await click(save);
    await settle(4);
    expect(state.calls.find((c) => c.method === "routines.update")?.args[1]).toMatchObject({
      trigger: { type: "schedule", rule: { times: ["08:30"] } },
    });
  });

  test("a phrase that failed to load has a retry and cannot save the old schedule", async () => {
    const { api } = await open();
    const parse = api.routines.parseRule;
    api.routines.parseRule = async () => {
      throw new Error("offline");
    };
    await menu("Resumo da semana", "Editar");
    await quando(screen().getByRole("dialog", { name: "Resumo da semana" }));
    const dialog = within(screen().getByRole("dialog", { name: "Quando" }));
    const field = dialog.getByLabelText("Frequência");
    const save = dialog.getByRole("button", { name: "Salvar" }) as HTMLButtonElement;
    await type(field, "dia 1 às 8h");
    await settle(4);
    expect(save.disabled).toBe(true);
    api.routines.parseRule = parse;
    await click(dialog.getByRole("button", { name: "Tentar de novo" }));
    await settle(4);
    expect(save.disabled).toBe(false);
    await type(field, "!!!");
    await settle(4);
    expect(save.disabled).toBe(true);
    expect(field.getAttribute("aria-invalid")).toBe("true");
  });

  for (const trigger of [
    { type: "schedule", cron: "*/30 * * * *", description: "Every 30 minutes", timezone: "America/Sao_Paulo" },
    { type: "once", at: "2030-02-01T14:05:37.000Z", description: "Once", timezone: "America/Sao_Paulo" },
  ] as const) {
    test(`opening and saving an untouched ${trigger.type} keeps the exact schedule`, async () => {
      const { state } = await open(async (api) => {
        const list = api.routines.list;
        api.routines.list = async (org) =>
          (await list(org)).map((r) => (r.name === "Resumo da semana" ? { ...r, trigger } : r));
      });
      await menu("Resumo da semana", "Editar");
      await quando(screen().getByRole("dialog", { name: "Resumo da semana" }));
      const dialog = screen().getByRole("dialog", { name: "Quando" });
      if (trigger.type === "schedule") {
        expect(dialog.textContent).toContain("A cada 30 minutos");
        expect(dialog.textContent).not.toContain("Toda semana");
      }
      await click(within(dialog).getByRole("button", { name: "Salvar" }));
      await settle(4);
      expect(state.calls.some((c) => c.method === "routines.update")).toBe(false);
      expect(screen().queryByRole("dialog", { name: "Quando" })).toBeNull();
    });
  }

  test("nothing changed: Salvar just closes", async () => {
    const { state } = await open();
    await menu("Resumo da semana", "Editar");
    await quando(screen().getByRole("dialog", { name: "Resumo da semana" }));
    await click(within(screen().getByRole("dialog", { name: "Quando" })).getByRole("button", { name: "Salvar" }));
    await settle(3);
    expect(state.calls.some((c) => c.method === "routines.update")).toBe(false);
    expect(screen().queryByRole("dialog", { name: "Quando" })).toBeNull();
  });

  test("a routine in UTC starts in my zone, with a hint to keep UTC", async () => {
    const { state } = await open((api) =>
      api.routines.create(ORG_ID, {
        name: "Antiga em UTC",
        agentId: seedState().agents[0]?.id ?? "",
        prompt: "Faça algo.",
        target: { type: "dm" },
        trigger: { type: "schedule", phrase: "toda segunda às 9h", timezone: "UTC" },
      }),
    );
    // Its zone is named on a device elsewhere, which draws its next run in the device's zone.
    expect(routineRow("Antiga em UTC").textContent?.includes("(UTC)")).toBe(browserTimezone() !== "UTC");
    await menu("Antiga em UTC", "Editar");
    await quando(screen().getByRole("dialog", { name: "Antiga em UTC" }));
    const dialog = screen().getByRole("dialog", { name: "Quando" });
    expect(dialog.textContent).toContain("Esta rotina está em UTC. Quer usar o horário de Brasília?");
    expect(within(dialog).getByRole("combobox", { name: "Fuso horário" }).textContent).toContain(
      "Horário de Brasília · UTC−3",
    );
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    await settle(6);
    const patch = state.calls.find((c) => c.method === "routines.update")?.args[1] as Record<string, unknown>;
    expect(Object.keys(patch)).toEqual(["trigger"]);
    expect(patch.trigger).toMatchObject({
      type: "schedule",
      rule: { freq: "weekly", byWeekday: ["MO"], times: ["09:00"], timezone: "America/Sao_Paulo" },
    });
  });

  test("Manter em UTC hides the hint and keeps the zone", async () => {
    const { state } = await open((api) =>
      api.routines.create(ORG_ID, {
        name: "Antiga em UTC",
        agentId: seedState().agents[0]?.id ?? "",
        prompt: "Faça algo.",
        target: { type: "dm" },
        trigger: { type: "schedule", phrase: "toda segunda às 9h", timezone: "UTC" },
      }),
    );
    await menu("Antiga em UTC", "Editar");
    await quando(screen().getByRole("dialog", { name: "Antiga em UTC" }));
    const dialog = screen().getByRole("dialog", { name: "Quando" });
    await click(within(dialog).getByRole("button", { name: "Manter em UTC" }));
    await settle(3);
    expect(dialog.textContent).not.toContain("Esta rotina está em UTC");
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    await settle(4);
    expect(state.calls.some((c) => c.method === "routines.update")).toBe(false);
  });

  test("Duplicar adds a paused copy; Apagar asks, naming it, then removes it", async () => {
    const { state } = await open();
    await menu("Resumo da semana", "Duplicar");
    expect(state.calls.some((c) => c.method === "routines.duplicate")).toBe(true);
    expect(routineRow("Resumo da semana (cópia)").textContent).toContain("Pausada");
    await menu("Resumo da semana", "Apagar");
    const confirm = screen().getByRole("dialog", { name: "Apagar a rotina “Resumo da semana”?" });
    await click(within(confirm).getByRole("button", { name: "Apagar rotina" }));
    await settle(6);
    expect(state.calls.some((c) => c.method === "routines.remove")).toBe(true);
    expect(screen().queryByText("Resumo da semana", { selector: ".routine-row__name > span" })).toBeNull();
    expect(screen().getByText("Rotina apagada.")).toBeTruthy();
  });

  test("the row's agent is the living symbol with its look", async () => {
    const state = seedState();
    // "Resumo da semana" belongs to the 4th agent of the seed, round-robin.
    const agent = state.agents[3 % state.agents.length];
    if (agent) (agent as { appearance?: unknown }).appearance = { color: "amber", accessory: "hat" };
    await renderApp(`/org/${ORG_ID}/routines`, { api: createFakeApi(state) });
    await settle(8);
    const avatar = routineRow("Resumo da semana").querySelector(".ac-avatar--agent") as HTMLElement;
    expect(avatar.getAttribute("data-accessory")).toBe("hat");
    expect(avatar.style.getPropertyValue("--av-top")).toBeTruthy();
  });
});

describe("Rotinas: the routine's page, edited where it is", () => {
  const page = () => openRoutine("Resumo da semana");
  const fields = (dialog: HTMLElement) => within(dialog).getByRole("group", { name: /^Detalhes: / });
  const switchTab = async (dialog: HTMLElement, name: RegExp) => {
    await act(async () => fireEvent.mouseDown(within(dialog).getByRole("tab", { name }), { button: 0 }));
    await settle(2);
  };
  const lastPatch = (state: ReturnType<typeof seedState>) =>
    state.calls.filter((c) => c.method === "routines.update").at(-1)?.args[1];

  test("the bar holds run controls on both tabs, with labelled settings after the instructions in Details", async () => {
    await open();
    const dialog = await page();
    expect(dialog.className).toContain("ac-details--fill");
    expect(within(dialog).getByRole("heading", { level: 1, name: "Resumo da semana" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Rodar agora" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Editar" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Pausar" })).toBeNull();
    expect(within(dialog).getByRole("tab", { name: "Detalhes" }).getAttribute("aria-selected")).toBe("true");
    expect(within(dialog).getByRole("tab", { name: /^Execuções/ })).toBeTruthy();
    expect(within(fields(dialog)).getByRole("combobox", { name: "Quem faz" })).toBeTruthy();
    expect(within(dialog).queryByRole("complementary", { name: /^Detalhes: / })).toBeNull();
    const group = fields(dialog);
    const instructions = within(dialog).getByRole("textbox", { name: "O que fazer" });
    expect(instructions.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect([...group.querySelectorAll("label")].map((el) => el.textContent)).toEqual([
      "Quem faz",
      "Quando",
      "Onde entrega",
      "Quando posta",
      "Modelo",
    ]);
    for (const label of group.querySelectorAll("label")) expect(label.control).toBeTruthy();
    // The head says when it runs next, once, on its state's line: no kind word over its name, and the schedule only as
    // the Quando field's own words.
    const head = dialog.querySelector(".issue-details__head") as HTMLElement;
    const line = head.querySelector(".routine-page__line")?.textContent ?? "";
    expect(line).toMatch(/Próxima/);
    const when =
      within(group)
        .getByRole("button", { name: /^Quando: / })
        .getAttribute("aria-label")
        ?.slice(8) ?? "";
    expect(when).not.toBe("");
    expect(line).not.toContain(when);
    expect(dialog.querySelector(".ac-details__eyebrow")?.textContent).not.toContain("Rotina");
    await switchTab(dialog, /^Execuções/);
    expect(within(dialog).queryByRole("textbox", { name: "O que fazer" })).toBeNull();
    expect(within(dialog).queryByRole("combobox", { name: "Quem faz" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Rodar agora" })).toBeTruthy();
    expect(within(dialog).getByRole("switch", { name: "Ativa" })).toBeTruthy();
  });

  test("renaming in place: Enter saves it and Salvo shows in the bar", async () => {
    const { state } = await open();
    const dialog = await page();
    await click(within(dialog).getByRole("heading", { level: 1, name: "Resumo da semana" }));
    const field = within(dialog).getByRole("textbox", { name: "Nome da rotina" }) as HTMLInputElement;
    expect(field.value).toBe("Resumo da semana");
    await type(field, "Resumo de segunda");
    await key(field, "Enter");
    await settle(4);
    expect(lastPatch(state)).toEqual({ name: "Resumo de segunda" });
    expect(within(dialog).getByRole("heading", { level: 1, name: "Resumo de segunda" })).toBeTruthy();
    expect(within(dialog).getByText("Salvo")).toBeTruthy();
  });

  test("an empty name keeps the old one and sends nothing", async () => {
    const { state } = await open();
    const dialog = await page();
    await click(within(dialog).getByRole("button", { name: "Editar o nome" }));
    const field = within(dialog).getByRole("textbox", { name: "Nome da rotina" });
    await type(field, "   ");
    await act(async () => fireEvent.blur(field));
    await settle(3);
    expect(state.calls.some((c) => c.method === "routines.update")).toBe(false);
    expect(within(dialog).getByRole("heading", { level: 1, name: "Resumo da semana" })).toBeTruthy();
  });

  test("what it does, edited in place: leaving the box saves it", async () => {
    const { state } = await open();
    const dialog = await page();
    const box = within(dialog).getByRole("textbox", { name: "O que fazer" }) as HTMLTextAreaElement;
    expect(box.value).toContain("Resuma o que aconteceu na semana");
    await type(box, "Resuma a semana em cinco linhas.");
    await act(async () => fireEvent.blur(box));
    await settle(4);
    expect(lastPatch(state)).toEqual({ prompt: "Resuma a semana em cinco linhas." });
    expect(box.value).toBe("Resuma a semana em cinco linhas.");
    expect(within(dialog).getByText("Salvo")).toBeTruthy();
    await type(box, "Ainda estou escrevendo.");
    expect(within(dialog).queryByText("Salvo")).toBeNull();
  });

  test("Saved never appears over the old instructions while the list waits for its next frame", async () => {
    const { state } = await open();
    const dialog = await page();
    const box = within(dialog).getByRole("textbox", { name: "O que fazer" }) as HTMLTextAreaElement;
    const next = "Destaque as decisões e os prazos.";
    await type(box, next);
    // The app delivers query notifications once per frame. A fast write can finish before that frame.
    const queued: Array<() => void> = [];
    notifyManager.setScheduler((send) => queued.push(send));
    try {
      await act(async () => fireEvent.blur(box));
      await settle(3);
      expect(lastPatch(state)).toEqual({ prompt: next });
      expect(within(dialog).getByText("Salvo")).toBeTruthy();
      expect(box.value).toBe(next);
    } finally {
      notifyManager.setScheduler(defaultScheduler);
      await act(async () => {
        for (const send of queued) send();
      });
    }
    expect(box.value).toBe(next);
  });

  test("Run now waits for the instructions to save, including a blur already in flight", async () => {
    const { api } = await open();
    const dialog = await page();
    const update = api.routines.update;
    const run = api.routines.runNow;
    const gate = Promise.withResolvers<void>();
    const calls: string[] = [];
    api.routines.update = async (...args) => {
      calls.push("save");
      await gate.promise;
      return update(...args);
    };
    api.routines.runNow = async (...args) => {
      calls.push("run");
      return run(...args);
    };
    const box = within(dialog).getByRole("textbox", { name: "O que fazer" });
    await type(box, "Liste as decisões.");
    await act(async () => fireEvent.blur(box));
    await click(within(dialog).getByRole("button", { name: "Rodar agora" }));
    await settle(3);
    expect(calls).toEqual(["save"]);
    gate.resolve();
    await settle(6);
    expect(calls).toEqual(["save", "run"]);
  });

  test("closing while editing waits for the save and keeps the dialog open on failure", async () => {
    const { api } = await open();
    const dialog = await page();
    const gate = Promise.withResolvers<void>();
    api.routines.update = async () => {
      await gate.promise;
      throw new Error("offline");
    };
    const box = within(dialog).getByRole("textbox", { name: "O que fazer" }) as HTMLTextAreaElement;
    await type(box, "Liste as decisões.");
    await click(within(dialog).getByRole("button", { name: "Fechar detalhes" }));
    await settle(3);
    expect(dialog.isConnected).toBe(true);
    gate.resolve();
    await settle(5);
    expect(dialog.isConnected).toBe(true);
    expect(box.value).toBe("Liste as decisões.");
    expect(within(dialog).getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  test("an invalid draft stays available across tabs until corrected", async () => {
    const { state } = await open();
    const dialog = await page();
    const box = () => within(dialog).getByRole("textbox", { name: "O que fazer" }) as HTMLTextAreaElement;
    await type(box(), "   ");
    await switchTab(dialog, /^Execuções/);
    await switchTab(dialog, /^Detalhes/);
    expect(box().value).toBe("   ");
    expect(box().getAttribute("aria-invalid")).toBe("true");
    expect(dialog.textContent).toContain("Diga o que o agente deve fazer.");
    expect(lastPatch(state)).toBeUndefined();
    await type(box(), "Liste os destaques.");
    await switchTab(dialog, /^Execuções/);
    await settle(4);
    expect(lastPatch(state)).toEqual({ prompt: "Liste os destaques." });
  });

  test("a failed save keeps the instructions and offers a retry", async () => {
    const { state, api } = await open();
    const dialog = await page();
    const update = api.routines.update;
    api.routines.update = async () => {
      throw new Error("offline");
    };
    const box = within(dialog).getByRole("textbox", { name: "O que fazer" }) as HTMLTextAreaElement;
    await type(box, "Liste as decisões.");
    await act(async () => fireEvent.blur(box));
    await settle(5);
    expect(box.value).toBe("Liste as decisões.");
    expect(lastPatch(state)).toBeUndefined();
    api.routines.update = update;
    await click(within(dialog).getByRole("button", { name: "Tentar de novo" }));
    await settle(5);
    expect(lastPatch(state)).toEqual({ prompt: "Liste as decisões." });
    expect(within(dialog).queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  test("Ativa in the bar pauses the routine and says what that means", async () => {
    const { state } = await open();
    const dialog = await page();
    expect(dialog.textContent).toContain("Roda sozinha quando chega a hora");
    await click(within(dialog).getByRole("switch", { name: "Ativa" }));
    await settle(5);
    expect(state.calls.some((c) => c.method === "routines.setActive" && c.args[1] === false)).toBe(true);
    expect(within(dialog).getByRole("switch", { name: "Ativa" }).getAttribute("aria-checked")).toBe("false");
    expect(dialog.textContent).toContain("Não roda até você ligar");
    expect(screen().getByText(/Rotina pausada\./)).toBeTruthy();
  });

  test("Onde entrega changes at once in the form, with who sees it as its meaning", async () => {
    const { state } = await open();
    const dialog = await page();
    expect(fields(dialog).textContent).toContain("Todo mundo do canal vê");
    await pick(within(fields(dialog)).getByRole("combobox", { name: "Onde entrega" }), /^Minha DM com o agente/);
    await settle(3);
    expect(lastPatch(state)).toEqual({ target: { type: "dm" } });
    expect(fields(dialog).textContent).toContain("Só você vê");
    expect(fields(dialog).textContent).not.toContain("Todo mundo do canal vê");
  });

  test("Quando posta changes at once, its meaning behind the ⓘ", async () => {
    const { state } = await open();
    const dialog = await page();
    expect(within(fields(dialog)).getByRole("button", { name: "Sobre Quando posta" })).toBeTruthy();
    await pick(within(fields(dialog)).getByRole("combobox", { name: "Quando posta" }), /^Toda vez/);
    expect(lastPatch(state)).toEqual({ report: "always" });
  });

  test("Modelo offers the agent's AI and changes at once, back to the agent's too", async () => {
    const { state } = await open();
    const dialog = await page();
    const model = () => within(fields(dialog)).getByRole("combobox", { name: "Modelo" });
    const agents = model().textContent ?? "";
    expect(agents).toStartWith("O mesmo de ");
    await pick(model(), "Claude Haiku 5.5");
    expect(lastPatch(state)).toEqual({ model: "claude-haiku-5-5" });
    expect(model().textContent).toBe("Claude Haiku 5.5");
    await pick(model(), new RegExp(`^${agents}`));
    expect(lastPatch(state)).toEqual({ model: null });
    expect(model().textContent).toBe(agents);
  });

  test("Who can't change a routine reads the model it has of its own, and nothing about its agent's", async () => {
    const own = async (model: { value: string; label: string } | null) => {
      cleanup();
      await open(async (api) => {
        const list = api.routines.list;
        api.routines.list = async (orgId) => (await list(orgId)).map((r) => ({ ...r, canManage: false, model }));
      });
      return openRoutine("Resumo da semana");
    };
    const lighter = await own({ value: "haiku", label: "Haiku" });
    expect(fields(lighter).textContent).toContain("Haiku");
    expect(within(lighter).queryByRole("combobox", { name: "Modelo" })).toBeNull();
    expect(within(await own(null)).queryByText("Modelo")).toBeNull();
  });
});

describe("Quando: Telegram", () => {
  const bot: Connection = {
    id: "conn-tg",
    connector: "telegram",
    label: "Telegram",
    serverUrl: "https://api.telegram.org",
    authType: "api_key",
    accountLabel: "@acme_bot",
    tokenExpiresAt: null,
    createdAt: "2026-12-01T12:00:00.000Z",
    revokedAt: null,
  };
  const telegram: ConnectorDef = {
    ...(CATALOG.connectors.find((d) => d.id === "linear") as ConnectorDef),
    id: "telegram",
    label: "Telegram",
    category: "social",
    auth: ["api_key"],
    oauthConfigured: false,
    serverUrl: "https://api.telegram.org",
    iconUrl: "/connectors/telegram.svg",
  };
  type Api = ReturnType<typeof createFakeApi>;
  /** The bot is on these agents, as a first connection is on all of them. */
  const onAgents = (api: Api, ids: string[]) =>
    (api.access as Api["access"] & { connected: (id: string, agents: string[]) => void }).connected(bot.id, ids);
  /** Rotinas with (or without) a bot, a new routine's form open. */
  const newRoutine = async (bots: Connection[], agents: string[] = []) => {
    const state = seedState();
    state.connections.push(...bots);
    const api = createFakeApi(state);
    api.connectors.catalog = async () => ({ ...CATALOG, connectors: [telegram, ...CATALOG.connectors] });
    onAgents(api, agents);
    const { services } = await renderApp(`/org/${ORG_ID}/routines`, { api });
    await settle(8);
    await click(screen().getAllByRole("button", { name: "Criar" })[0] as HTMLElement);
    await settle(4);
    const form = screen().getByRole("dialog", { name: "Nova rotina" });
    await type(within(form).getByLabelText("O que fazer"), "Responda quem escrever.");
    return { state, api, form, qc: services.queryClient };
  };
  const when = (form: HTMLElement) => within(form).getByRole("combobox", { name: "Quando", hidden: true });
  const createButton = (form: HTMLElement) =>
    within(form).getByRole("button", { name: "Criar rotina", hidden: true }) as HTMLButtonElement;
  const NO_BOT = "Conecte um bot do Telegram primeiro.";

  test("it is a choice of its own with no bot connected, and no longer an event", async () => {
    const { form } = await newRoutine([]);
    when(form).focus();
    await key(when(form), "Enter");
    const options = within(screen().getByRole("listbox"));
    expect(
      options.getByRole("option", { name: "Quando chegar uma mensagem no Telegram", description: /conversa privada/ }),
    ).toBeTruthy();
    await click(options.getByRole("option", { name: "Quando um evento acontecer" }));
    await settle(3);
    const event = within(form).getByRole("combobox", { name: "Evento" });
    event.focus();
    await key(event, "Enter");
    expect(within(screen().getByRole("listbox")).queryByRole("option", { name: /Telegram/ })).toBeNull();
  });

  test("picking it with no bot opens Telegram in the app store, and the form goes on once one is connected", async () => {
    const { state, api, form, qc } = await newRoutine([]);
    await pick(when(form), /^Quando chegar uma mensagem no Telegram/);
    await settle(8);
    const page = screen().getByRole("dialog", { name: /^Telegram/ });
    expect(within(page).getByRole("button", { name: "Conectar Telegram" })).toBeTruthy();
    expect(form.textContent).toContain(NO_BOT);
    expect(createButton(form).disabled).toBe(true);
    // Closed with nothing connected: the form is as it was, with the way back in its own words.
    await key(page, "Escape");
    await settle(4);
    await key(document.querySelector(".app-store") as HTMLElement, "Escape");
    await act(() => new Promise((done) => setTimeout(done, 250)));
    await settle(4);
    expect(document.querySelector(".app-store") === null).toBe(true);
    expect((within(form).getByLabelText("O que fazer") as HTMLTextAreaElement).value).toBe("Responda quem escrever.");
    expect(within(form).getByRole("link", { name: "Abrir a loja de apps" })).toBeTruthy();
    state.connections.push(bot);
    onAgents(api, [ADA_ID]);
    await act(async () => {
      await qc.invalidateQueries({ queryKey: keys.connections(ORG_ID) });
      await qc.invalidateQueries({ queryKey: keys.access(ORG_ID) });
    });
    await settle(4);
    expect(form.textContent).not.toContain(NO_BOT);
    await click(createButton(form));
    await settle(5);
    expect((await api.routines.list(ORG_ID)).find((r) => r.prompt === "Responda quem escrever.")?.trigger).toEqual({
      type: "event",
      event: "telegram.message",
    });
  });

  test("a bot the routine's agent can't read says so with its way out, and opens no store", async () => {
    const { form } = await newRoutine([bot]);
    await pick(when(form), /^Quando chegar uma mensagem no Telegram/);
    await settle(6);
    expect(document.querySelector(".app-store")).toBeNull();
    expect(form.textContent).toContain("ainda não lê o Telegram.");
    expect(within(form).getByRole("link", { name: "Dar acesso" })).toBeTruthy();
    expect(createButton(form).disabled).toBe(true);
  });

  test("a saved Telegram routine opens on its own choice, and saving it as it was changes nothing", async () => {
    const { state } = await open(async (api, seeded) => {
      const list = api.routines.list;
      api.routines.list = async (orgId) =>
        (await list(orgId)).map((r) => ({ ...r, trigger: { type: "event", event: "telegram.message" } }));
      seeded.connections.push(bot);
      onAgents(
        api,
        (await list(ORG_ID)).map((r) => r.agentId),
      );
    });
    await menu("Resumo da semana", "Editar");
    await quando(screen().getByRole("dialog", { name: "Resumo da semana" }));
    const dialog = screen().getByRole("dialog", { name: "Quando" });
    expect(when(dialog).textContent).toBe("Quando chegar uma mensagem no Telegram");
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    await settle(3);
    expect(screen().queryByRole("dialog", { name: "Quando" }) === null).toBe(true);
    expect(state.calls.some((c) => c.method === "routines.update")).toBe(false);
  });

  /** "Resumo da semana" as a saved Telegram routine that lacks this, made by me or by someone else. */
  const saved = (lacks: "bot" | "access" | null, creator?: string) => async (api: Api) => {
    const list = api.routines.list;
    api.routines.list = async (orgId) =>
      (await list(orgId)).map((r) => ({
        ...r,
        active: true,
        state: "active",
        createdByUserId: creator ?? r.createdByUserId,
        trigger: { type: "event", event: "telegram.message", lacks },
      }));
  };

  test("a saved routine that hears no bot says why in the list and on its page, with the way out", async () => {
    await open(saved("access"));
    const row = routineRow("Resumo da semana");
    expect(row.textContent).toContain("Quando chegar uma mensagem no Telegram");
    expect(row.textContent).toContain("ainda não lê o Telegram.");
    await openRoutine("Resumo da semana");
    const page = screen().getByRole("dialog", { name: "Resumo da semana" });
    expect(page.textContent).toContain("ainda não lê o Telegram.");
    expect(within(page).getByRole("link", { name: "Dar acesso" })).toBeTruthy();
    cleanup();
    await open(saved("bot"));
    expect(routineRow("Resumo da semana").textContent).toContain(NO_BOT);
    cleanup();
    await open(saved(null));
    expect(routineRow("Resumo da semana").textContent).not.toMatch(/ainda não lê|Conecte um bot/);
  });

  test("someone else's routine on their own bot asks the viewer for none", async () => {
    await open(saved(null, "someone-else"));
    await menu("Resumo da semana", "Editar");
    await quando(screen().getByRole("dialog", { name: "Resumo da semana" }));
    const dialog = screen().getByRole("dialog", { name: "Quando" });
    expect(when(dialog).textContent).toBe("Quando chegar uma mensagem no Telegram");
    expect(dialog.textContent).not.toContain(NO_BOT);
  });

  test("the viewer's own bot doesn't count for someone else's routine", async () => {
    await open(async (api, seeded) => {
      const list = api.routines.list;
      api.routines.list = async (orgId) => (await list(orgId)).map((r) => ({ ...r, createdByUserId: "someone-else" }));
      seeded.connections.push({ ...bot, ownerUserId: seeded.me?.user.id });
      onAgents(
        api,
        (await list(ORG_ID)).map((r) => r.agentId),
      );
    });
    await menu("Resumo da semana", "Editar");
    await quando(screen().getByRole("dialog", { name: "Resumo da semana" }));
    const dialog = screen().getByRole("dialog", { name: "Quando" });
    await pick(when(dialog), /^Quando chegar uma mensagem no Telegram/);
    await settle(6);
    expect(dialog.textContent).toContain(NO_BOT);
    expect((within(dialog).getByRole("button", { name: "Salvar", hidden: true }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe("routine titles", () => {
  test("a name that is the whole prompt becomes a short title from its first line", async () => {
    const { routineTitle } = await import("@/pages/RoutinesPage");
    expect(routineTitle({ name: "Resumo da semana", prompt: "Resuma a semana." })).toBe("Resumo da semana");
    const prompt =
      "Relatório de visitantes do site com origem, páginas mais vistas e conversões da semana passada\nDetalhes: …";
    const title = routineTitle({ name: prompt, prompt });
    expect(title.length).toBeLessThanOrEqual(61);
    expect(title.endsWith("…")).toBe(true);
    expect(prompt.startsWith(title.slice(0, -1))).toBe(true);
    expect(routineTitle({ name: prompt, prompt }, "details")).toBe(title);
    const name = "Resumo das decisões da equipe de atendimento e sucesso do cliente para a reunião da segunda-feira";
    expect(routineTitle({ name, prompt }, "details")).toBe(name);
  });
});
