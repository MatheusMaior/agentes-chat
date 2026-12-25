import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { addKey, chooseAi } from "./ai-picker";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

/** An endpoint the workspace has already. */
const SAVED = {
  id: "cred-gw",
  provider: "custom",
  label: "OpenGateway",
  keyHint: "4567",
  endpoint: { style: "openai" as const, baseURL: "https://gw.example/v1", models: [{ id: "m-1" }] },
  createdAt: "2026-11-01T10:00:00.000Z",
  revokedAt: null,
};

describe("Outro provedor in Conectar uma IA", () => {
  /** "Conectar uma IA" › Chave de API, on "Outro provedor". */
  const openForm = async (state = seedState()) => {
    const api = createFakeApi(state);
    await renderApp(`/org/${ORG_ID}/settings/keys`, { api });
    await settle(5);
    const add = await addKey();
    await chooseAi(add, "Outro provedor", true);
    return { add, api };
  };

  test("named, its models fetched and typed, prices on one, saved and tested: each model's result shows", async () => {
    const state = seedState({
      endpointList: { baseURL: "https://gw.example/v1", models: [{ id: "llama-4", images: true }, { id: "qwen-3" }] },
      endpointChecks: { "qwen-3": { model: "qwen-3", check: "no_tools" } },
    });
    const { add } = await openForm(state);
    // Its save comes up once there is something to save, never greyed before.
    const save = () => within(add).queryByRole("button", { name: "Salvar e testar" });
    expect(save()).toBeNull();
    await type(within(add).getByLabelText("Nome"), "OpenGateway");
    await type(within(add).getByLabelText("Endereço"), "https://gw.example/v1/");
    await type(within(add).getByLabelText("Chave de API", { selector: "input" }), "gw-key-1234567");
    await click(within(add).getByRole("button", { name: "Buscar modelos" }));
    expect(state.calls.find((c) => c.method === "agents.endpointModels")?.args[1]).toMatchObject({
      style: "openai",
      baseURL: "https://gw.example/v1/",
      apiKey: "[redacted]",
    });
    // Listed models start off: nothing to save yet.
    expect(save()).toBeNull();
    await click(within(add).getByRole("checkbox", { name: "llama-4" }));
    await type(within(add).getByLabelText("llama-4: preço de entrada"), "1");
    expect(add.textContent).toContain("Preencha entrada e saída, ou nenhum dos dois.");
    await type(within(add).getByLabelText("llama-4: preço de saída"), "2,5");
    // The list said it reads pictures: on already, with an ⓘ that says what it does.
    const reads = within(add).getByRole("checkbox", { name: "llama-4 lê imagens" });
    expect(reads.getAttribute("aria-checked")).toBe("true");
    expect(within(add).getAllByRole("button", { name: "Sobre Lê imagens" })).toHaveLength(1);
    await type(within(add).getByLabelText("Adicionar um modelo"), "qwen-3");
    await click(within(add).getByRole("button", { name: "Adicionar" }));
    expect(add.textContent).toContain("Um modelo sem preço não custa nada nos orçamentos");
    await click(save() as Element);
    await settle(4);

    expect(state.calls.find((c) => c.method === "agents.addCredential")?.args[1]).toEqual({
      provider: "custom",
      label: "OpenGateway",
      apiKey: "[redacted]",
      endpoint: {
        style: "openai",
        baseURL: "https://gw.example/v1",
        models: [
          { id: "llama-4", prices: { input: 1, output: 2.5 }, images: true },
          { id: "qwen-3", images: false },
        ],
      },
    });
    expect(add.textContent).toContain("llama-4 · Funciona, com ferramentas");
    expect(add.textContent).toContain("qwen-3 · Responde, mas não usou ferramenta.");
    // Read, then who uses it, as any AI added.
    await click(within(add).getByRole("button", { name: "Concluir" }));
    await settle(4);
    expect(within(add).getByRole("heading", { name: "Quem usa OpenGateway?" })).toBeTruthy();
  });

  test("the same endpoint and key saved again: the saved one is updated, and the results say so", async () => {
    const state = seedState({ credentials: [SAVED] });
    const { add } = await openForm(state);
    await type(within(add).getByLabelText("Nome"), "OpenGateway");
    await type(within(add).getByLabelText("Endereço"), "https://gw.example/v1");
    await type(within(add).getByLabelText("Chave de API", { selector: "input" }), "gw-key-1234567");
    await type(within(add).getByLabelText("Adicionar um modelo"), "m-1");
    await click(within(add).getByRole("button", { name: "Adicionar" }));
    await click(within(add).getByRole("button", { name: "Salvar e testar" }));
    expect(add.textContent).toContain("Essa chave já estava salva. Atualizei os dados.");
    expect(state.credentials.map((c) => c.id)).toEqual(["cred-gw"]);
  });

  test("its parts: the provider's mark, the API as a field, Buscar modelos on the label's line, the + inside the field", async () => {
    const { add } = await openForm();
    expect(add.querySelector(".ac-brand__initial")).toBeNull();
    expect(add.querySelector('.ac-brand[data-mark="custom"]')).not.toBeNull();
    expect(within(add).getByRole("radiogroup", { name: "API" }).closest(".ac-field")).not.toBeNull();
    const fetch = within(add).getByRole("button", { name: "Buscar modelos" });
    expect(fetch.closest(".ac-field__label-row")?.textContent).toContain("Adicionar um modelo");
    expect(fetch.className).not.toContain("ac-btn");
    expect(within(add).getByRole("button", { name: "Adicionar" }).closest(".ac-input-affix")).not.toBeNull();
  });

  test("a saved one's models, from its row's ⋯: a dialog with Cancelar then the save in its footer", async () => {
    const api = createFakeApi(seedState({ credentials: [SAVED] }));
    await renderApp(`/org/${ORG_ID}/settings/keys`, { api });
    await settle(5);
    const more = screen().getByRole("button", { name: "Ações de OpenGateway" });
    more.focus();
    await act(async () => fireEvent.keyDown(more, { key: "Enter" }));
    await settle(2);
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Modelos" }));
    const models = screen().getByRole("dialog", { name: "Modelos de OpenGateway" });
    expect(within(models).getByRole("checkbox", { name: "m-1" }).getAttribute("aria-checked")).toBe("true");
    const foot = models.querySelector(".ac-dialog__foot") as HTMLElement;
    expect([...foot.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Cancelar",
      "Salvar e testar de novo",
    ]);
    await click(within(foot).getByRole("button", { name: "Cancelar" }));
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  test("by keyboard: Enter adds without saving, the + and a × leave the focus in the field, Buscar modelos comes before it", async () => {
    const { add, api } = await openForm();
    const typed = within(add).getByLabelText("Adicionar um modelo") as HTMLInputElement;
    await type(within(add).getByLabelText("Endereço"), "https://gw.example/v1");
    let saves = 0;
    (api.agents as { addCredential: unknown }).addCredential = () => {
      saves += 1;
      return new Promise(() => {});
    };
    await type(typed, "llama-4");
    await act(async () => fireEvent.keyDown(typed, { key: "Enter" }));
    await settle();
    expect(saves).toBe(0);
    expect(add.isConnected).toBe(true);
    expect(within(add).queryByRole("checkbox", { name: "llama-4" })).not.toBeNull();

    await type(typed, "qwen-3");
    const plus = within(add).getByRole("button", { name: "Adicionar" });
    await act(async () => plus.focus());
    await click(plus);
    expect(document.activeElement).toBe(typed);
    const remove = within(add).getByRole("button", { name: "Remover qwen-3" });
    await act(async () => remove.focus());
    await click(remove);
    expect(document.activeElement).toBe(typed);

    const fetch = within(add).getByRole("button", { name: "Buscar modelos" }) as HTMLButtonElement;
    expect(fetch.disabled).toBe(false);
    expect(fetch.compareDocumentPosition(typed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("a long list gets a search over it: ticked models stay on top, the rest filter by their id, no select-all", async () => {
    const ids = [
      ...["deepseek-v4", "deepseek-r2", "kimi-k2", "glm-5", "minimax-m2"],
      ...Array.from({ length: 10 }, (_, i) => `qwen3-${i + 1}b`),
    ];
    const { add } = await openForm(
      seedState({ endpointList: { baseURL: "https://gw.example/v1", models: ids.map((id) => ({ id })) } }),
    );
    await type(within(add).getByLabelText("Endereço"), "https://gw.example/v1");
    await click(within(add).getByRole("button", { name: "Buscar modelos" }));
    const rows = () => [...add.querySelectorAll(".endpoint-model > label")].map((l) => l.textContent);
    expect(rows()).toHaveLength(15);
    await click(within(add).getByRole("checkbox", { name: "kimi-k2" }));
    const search = within(add).getByRole("searchbox", { name: "Buscar modelo" });
    await type(search, "QWEN3-1");
    // What is ticked stays on top, whatever is typed.
    expect(rows()).toEqual(["kimi-k2", "qwen3-1b", "qwen3-10b"]);
    // Ticking a match doesn't move it under the pointer.
    await click(within(add).getByRole("checkbox", { name: "qwen3-10b" }));
    expect(rows()).toEqual(["kimi-k2", "qwen3-1b", "qwen3-10b"]);
    await type(search, "nada");
    expect(rows()).toEqual(["kimi-k2", "qwen3-10b"]);
    expect(within(add).queryByRole("checkbox", { name: /todos/i })).toBeNull();
    await click(within(add).getByRole("button", { name: "Limpar busca" }));
    expect(rows()).toHaveLength(15);
  });

  test("twelve models or fewer: no search over them", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `m-${i}`);
    const { add } = await openForm(
      seedState({ endpointList: { baseURL: "https://gw.example/v1", models: ids.map((id) => ({ id })) } }),
    );
    await type(within(add).getByLabelText("Endereço"), "https://gw.example/v1");
    await click(within(add).getByRole("button", { name: "Buscar modelos" }));
    expect(add.querySelectorAll(".endpoint-model")).toHaveLength(12);
    expect(within(add).queryByRole("searchbox")).toBeNull();
  });

  test("Enter adds a typed model, its × takes it off, and while saving every control is off", async () => {
    const { add, api } = await openForm();
    await type(within(add).getByLabelText("Nome"), "OpenGateway");
    await type(within(add).getByLabelText("Endereço"), "https://gw.example/v1");
    const typed = within(add).getByLabelText("Adicionar um modelo");
    for (const id of ["llama-4", "qwen-3"]) {
      await type(typed, id);
      await act(async () => fireEvent.keyDown(typed, { key: "Enter" }));
      await settle();
    }
    expect((typed as HTMLInputElement).value).toBe("");
    await click(within(add).getByRole("button", { name: "Remover qwen-3" }));
    expect(within(add).queryByRole("checkbox", { name: "qwen-3" })).toBeNull();
    expect(within(add).getByRole("checkbox", { name: "llama-4" })).toBeDefined();

    (api.agents as { addCredential: unknown }).addCredential = () => new Promise(() => {});
    await click(within(add).getByRole("button", { name: "Salvar e testar" }));
    expect(add.textContent).toContain("Testando cada modelo…");
    expect(typed.closest("fieldset[disabled]")).not.toBeNull();
    expect(within(add).getByLabelText("Nome").closest("fieldset[disabled]")).not.toBeNull();
  });
});
