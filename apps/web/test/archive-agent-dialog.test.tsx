import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ArchiveImpact } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(2);
};
/** The worst case: every group, three-digit counts, long names everywhere. */
const busy = (over: Partial<ArchiveImpact> = {}): ArchiveImpact => ({
  routines: { count: 999, names: ["Relatório semanal de vendas por região e canal", "Revisar PRs abertos", "Mais um"] },
  widgets: { count: 120, boards: ["Vendas e operação da América Latina", "Operação"] },
  tasks: {
    count: 999,
    items: [
      { number: 41, title: "Revisar o contrato de fornecimento com cláusulas novas de reajuste anual" },
      { number: 52, title: "Fechar o mês" },
    ],
  },
  channels: { count: 104, leads: ["suporte-ao-cliente-premium-internacional"], answers: ["vendas"] },
  approvals: { count: 999 },
  surfaces: [
    { plugin: "telegram", account: "@loja_bot" },
    { plugin: "whatsapp", account: "+55 11 90000-0000" },
  ],
  successors: [ATLAS_ID],
  suggested: ATLAS_ID,
  ...over,
});
/** Opens Ada's archive from Zona de perigo. */
const open = async (impact: ArchiveImpact | null | undefined) => {
  const state = seedState();
  state.archiveImpact = impact;
  const r = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=danger`, { api: createFakeApi(state) });
  await settle(8);
  await click(screen().getByRole("button", { name: "Arquivar" }));
  await settle(6);
  return { ...r, state, dialog: screen().getByRole("dialog", { name: "Arquivar a Ada?" }) };
};
const confirm = async (dialog: HTMLElement) => {
  await click(within(dialog).getByRole("button", { name: "Arquivar" }));
  await settle(6);
};
const archived = (state: ReturnType<typeof seedState>) => state.calls.find((c) => c.method === "agents.archive")?.args;

describe("the archive dialog", () => {
  test("every group that depends on the agent, counted, each title and count one unit; the suggested agent takes over", async () => {
    const { state, dialog } = await open(busy());
    expect(dialog.textContent).toContain("A Ada sai do time. Escolha o que fazer com o que depende dela.");
    const titles = [...dialog.querySelectorAll(".ac-titlecount")].map((el) => el.textContent);
    expect(titles).toEqual([
      "Rotinas999",
      "Widgets de painel120",
      "Tarefas abertas999",
      "Canais104",
      "Esperando aprovação999",
      "Telegram e WhatsApp",
    ]);
    // A title and its count are one box's two children: they never wrap apart (the geometry rule `titlecount`).
    for (const el of dialog.querySelectorAll(".ac-titlecount")) expect(el.children.length).toBeLessThanOrEqual(2);
    expect(dialog.textContent).toContain("#41 Revisar o contrato");
    expect(dialog.textContent).toContain("Conduz #suporte-ao-cliente-premium-internacional e atua em #vendas");
    expect(dialog.textContent).toContain("Vão com as rotinas");
    expect(dialog.textContent).toContain("São cancelados");
    expect(dialog.textContent).toContain("@loja_bot e +55 11 90000-0000 param de responder");
    expect(dialog.textContent).toContain("Volta tudo se você desarquivar.");
    const choices = within(dialog).getAllByRole("combobox");
    expect(choices.map((c) => c.getAttribute("aria-label"))).toEqual([
      "Quem assume: Rotinas",
      "Quem assume: Tarefas abertas",
      "Quem assume: Canais",
    ]);
    expect(choices.map((c) => c.textContent)).toEqual(["Passar para o Atlas", "Passar para o Atlas", "Atlas conduz"]);
    // Each choice ends its row after the row's words, so it goes under them when they don't fit beside it.
    for (const c of choices) {
      const row = c.closest(".ac-setrow") as HTMLElement;
      expect(row.lastElementChild?.classList.contains("ac-setrow__end")).toBe(true);
      expect(row.firstElementChild?.classList.contains("ac-setrow__text")).toBe(true);
      expect(row.classList.contains("ac-setrow--fit")).toBe(true);
    }

    await confirm(dialog);
    expect(archived(state)).toEqual([ORG_ID, ADA_ID, { routines: ATLAS_ID, tasks: ATLAS_ID, channels: ATLAS_ID }]);
    expect(document.body.textContent).toContain("A Ada foi arquivada.");
  });

  test("Deixar pausadas and Deixar sem ninguém are offered and sent as nobody", async () => {
    const { state, dialog } = await open(busy());
    const pick = async (label: string, option: string) => {
      const trigger = within(dialog).getByRole("combobox", { name: label });
      trigger.focus();
      await act(async () => fireEvent.keyDown(trigger, { key: "Enter" }));
      await settle(2);
      await click(screen().getByRole("option", { name: option }));
    };
    await pick("Quem assume: Rotinas", "Deixar pausadas");
    await pick("Quem assume: Tarefas abertas", "Deixar sem ninguém");
    await confirm(dialog);
    expect(archived(state)).toEqual([ORG_ID, ADA_ID, { routines: null, tasks: null, channels: ATLAS_ID }]);
  });

  test("with nobody to hand to, a group says what happens instead of offering a choice", async () => {
    const { state, dialog } = await open(busy({ successors: [], suggested: null }));
    expect(within(dialog).queryAllByRole("combobox")).toHaveLength(0);
    expect(dialog.textContent).toContain("Deixar pausadas");
    await confirm(dialog);
    expect(archived(state)).toEqual([ORG_ID, ADA_ID, { routines: null, tasks: null, channels: null }]);
  });

  test("nothing depending on it keeps the short confirm", async () => {
    const { dialog } = await open(undefined);
    expect(dialog.textContent).toContain("A Ada sai do time. Nada depende dela.");
    expect(dialog.querySelector(".ac-setrow")).toBeNull();
  });

  test("a server that can't say what depends on it archives as before", async () => {
    const { state, dialog } = await open(null);
    expect(dialog.textContent).toContain("A Ada sai da lista de agentes e dos canais");
    await confirm(dialog);
    expect(archived(state)).toEqual([ORG_ID, ADA_ID]);
  });

  test("the choice takes its own full-width line under the words when they don't fit beside it", () => {
    const kit = readFileSync(join(import.meta.dir, "../../../packages/ui/src/styles/components.css"), "utf8");
    expect(kit).toMatch(
      /\.ac-setrow:has\(> \.ac-setrow__end > \.ac-select:only-child\) > \.ac-setrow__text \{\s*flex-grow: 9999;/,
    );
    expect(kit).toMatch(/\.ac-setrow--fit > \.ac-setrow__text \{\s*flex: 9999 1 content;/);
  });
});
