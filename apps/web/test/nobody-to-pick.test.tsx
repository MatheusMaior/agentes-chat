import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ptBR } from "@agenteschat/i18n/pt-BR";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const nobody = ptBR.aiHub.detail.nobody;

/** A workspace with me alone, no agents. */
async function alone(path: string) {
  const state = seedState({ agents: [] });
  state.members = state.members.filter((m) => m.userId === "u-walter");
  await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
}

test("a new event's guests with nobody else here: said so, and what was typed only once something is", async () => {
  await alone("calendar");
  await click(screen().getByRole("button", { name: "Criar" }));
  const guests = within(screen().getByRole("dialog", { name: "Novo evento" })).getByRole("combobox", {
    name: "Participantes",
  });
  const type = (value: string) => act(async () => fireEvent.change(guests, { target: { value } }));
  const list = () => within(document.body).getByRole("listbox", { name: "Buscar pessoas e agentes" });
  await type(" ");
  expect(list().textContent).toBe(nobody);
  await type("Zoe");
  expect(list().textContent).toBe("Nada encontrado com “Zoe”.");
});

test("a new channel's members with nobody else here: the same words", async () => {
  await alone("home");
  await act(async () => fireEvent.keyDown(screen().getByRole("button", { name: "Novo canal" }), { key: "Enter" }));
  await settle(2);
  await click(screen().getByRole("menuitem", { name: "Novo canal" }));
  expect(document.querySelector(".people-picker__results")?.textContent).toBe(nobody);
});
