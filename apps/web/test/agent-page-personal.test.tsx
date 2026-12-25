import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* A personal workspace's agent page (ADR 0159 §3): a team's tabs and sections, what one person rarely needs under a fold. */

afterEach(() => cleanup());

const personal = () => {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org) org.mode = "personal";
  return state;
};
const go = async (query = "", state = personal()) => {
  const r = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}${query}`, { api: createFakeApi(state) });
  await settle(8);
  return r;
};
const bar = () => screen().getByRole("tablist", { name: "Seções da Ada" });
const tabNames = () =>
  within(bar())
    .getAllByRole("tab")
    .map((t) => t.textContent?.replace(/\d+$/, ""));
const heading = (name: string | RegExp) => screen().queryByRole("heading", { name });

describe("a personal workspace's agent page", () => {
  test("its bar and its sections are a team's, by the same names", async () => {
    await go("?tab=settings");
    const mine = tabNames();
    const sections = () =>
      within(screen().getByRole("navigation", { name: "Seções das configurações" }))
        .getAllByRole("button")
        .map((b) => b.textContent);
    const mySections = sections();
    expect(mine).toEqual([
      "Visão geral",
      "Aplicativos",
      "Instruções",
      "Skills",
      "Memória",
      "Atividade",
      "Arquivos",
      "Uso",
      "Configurações",
    ]);
    cleanup();
    await go("?tab=settings", seedState());
    expect(tabNames()).toEqual(mine);
    expect(sections()).toEqual(mySections);
  });

  test("an address to a section opens it alone, and the older Advanced address opens Settings", async () => {
    await go("?tab=settings&sec=owner");
    expect(heading("Responsável")).not.toBeNull();
    expect(heading("Identidade e jeito")).toBeNull();
    cleanup();
    await go("?tab=advanced");
    expect(within(bar()).getByRole("tab", { name: "Configurações" }).getAttribute("aria-selected")).toBe("true");
    expect(heading("Identidade e jeito")).not.toBeNull();
  });

  test("Apps shows its apps; the built-in areas and rules are under one fold, closed", async () => {
    await go("?tab=access");
    expect(heading("Os seus apps")).not.toBeNull();
    const fold = screen().getByText("Ferramentas e regras").closest("details") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.textContent).toContain("Nativos do agentes");
    // A level changed in there and not saved: the fold is open when the tab comes back.
    await act(async () =>
      fireEvent.click(
        within(within(fold).getByRole("radiogroup", { name: "Nível em Drive", hidden: true })).getByRole("radio", {
          name: "Ler e escrever",
          hidden: true,
        }),
      ),
    );
    for (const name of [/^Skills/, /^Aplicativos/]) {
      await act(async () => fireEvent.mouseDown(within(bar()).getByRole("tab", { name }), { button: 0 }));
      await settle(4);
    }
    const again = screen().getByText("Ferramentas e regras").closest("details") as HTMLDetailsElement;
    expect(again.open).toBe(true);
  });
});
