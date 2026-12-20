import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, meWithRole, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/*
 * The model picker in a DM's header: one click opens the agent's AIs and the shown AI's models, a pick saves at once
 * (Desfazer in the toast), and another AI only shows its models until one is picked.
 */

afterEach(() => cleanup());

test("who can't change it reads what it thinks with, with nothing to press", async () => {
  const state = seedState();
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) ada.ownerUserId = "someone_else";
  meWithRole(state, []);
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(8);
  const header = document.querySelector(".channel__header") as HTMLElement;
  expect(within(header).queryByRole("button", { name: "Mudar o modelo de Ada" })).toBeNull();
  expect(header.querySelector(".mp-label")?.textContent).toBeTruthy();
});

test("the mark alone keeps the AI's words, clipped, never removed: the tip says them, the read-only label is named", () => {
  // The read-only label's words are its only name for screen readers, and the product's tip says a button's words
  // whole only while they are laid out (`data-tip-whole`): the mark's form clips them, no rule removes them.
  const css = readFileSync(new URL("../src/components/ai/model-picker.css", import.meta.url), "utf8");
  const removing = [...css.matchAll(/([^{}]+)\{[^}]*display:\s*none/g)].map((m) => m[1] ?? "");
  expect(removing.filter((sel) => sel.includes(".mp-label__text"))).toEqual([]);
});

test("an agent with no AI: its header's button says so in the model's place, under the line saying it won't reply", async () => {
  const state = seedState();
  state.aiStatus = {
    any: true,
    agents: state.agents.map((a) =>
      a.id === ADA_ID
        ? { agentId: a.id, state: "no_ai" as const, reason: "no_key" as const }
        : { agentId: a.id, state: "ready" as const },
    ),
  };
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
  await settle(8);
  const header = document.querySelector(".channel__header") as HTMLElement;
  const button = within(header).getByRole("button", { name: "Mudar o modelo de Ada" });
  expect(button.querySelector(".mp-label__text")?.textContent).toBe("Sem IA");
  expect(button.querySelector(".mp-trigger__none")).not.toBeNull();
});
