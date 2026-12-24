import { afterEach, describe, expect, mock, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Composer, type ComposerProps } from "../src";

afterEach(cleanup);

const body = () => within(document.body);
const tick = () => act(() => new Promise((r) => setTimeout(r, 0)));

const EMOJI = {
  button: "Emoji",
  dialog: "Emojis",
  search: "Buscar emoji",
  noResults: "Nenhum emoji encontrado.",
  recent: "Usados recentemente",
  results: "Resultados",
  categories: {
    smileys: "Carinhas",
    people: "Pessoas e gestos",
    nature: "Natureza",
    food: "Comida e bebida",
    activities: "Atividades",
    travel: "Viagens e lugares",
    objects: "Objetos",
    symbols: "Símbolos",
  },
};
const ADD = {
  button: "Adicionar",
  tip: "Anexar, emoji, agente ou comando",
  mention: "Chamar um agente",
};

function Box({ start = "", ...rest }: { start?: string } & Partial<ComposerProps>) {
  const [v, setV] = useState(start);
  return (
    <Composer
      value={v}
      onChange={setV}
      onSend={() => {}}
      label="Mensagem para #eng"
      sendLabel="Enviar"
      attachLabel="Anexar arquivo"
      onFiles={() => {}}
      emoji={EMOJI}
      mentions={{
        listLabel: "Pessoas e agentes",
        search: (q) =>
          [
            { key: "agent:a1", insert: "ada", label: "Ada" },
            { key: "agent:a2", insert: "atlas", label: "Atlas" },
          ].filter((s) => s.insert.startsWith(q)),
      }}
      commands={{ listLabel: "Comandos", list: [{ key: "report", label: "/relatório", insert: "/relatório " }] }}
      add={ADD}
      {...rest}
    />
  );
}
const field = () => body().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
const plus = () => body().getByRole("button", { name: "Adicionar" });
const openAdd = async () => {
  plus().focus();
  await act(async () => {
    fireEvent.keyDown(plus(), { key: "Enter" });
    fireEvent.keyUp(plus(), { key: "Enter" });
  });
  await tick();
  return body().getByRole("menu", { name: "Adicionar" });
};
const items = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent);
const pick = async (menu: HTMLElement, name: RegExp) => {
  await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name })));
  await tick();
};

describe("the composer's +", () => {
  test("a round button first in the row, its tip naming what it holds", () => {
    render(<Box />);
    const row = document.querySelector(".ac-composer__row") as HTMLElement;
    const names = Array.from(row.querySelectorAll("button, textarea")).map((el) => el.getAttribute("aria-label"));
    expect(names).toEqual(["Adicionar", "Mensagem para #eng", "Enviar"]);
    expect(plus().getAttribute("title")).toBe("Anexar, emoji, agente ou comando");
    // No attach or emoji buttons of their own any more: both live in the menu.
    expect(body().queryByRole("button", { name: "Anexar arquivo" })).toBeNull();
    expect(body().queryByRole("button", { name: "Emoji" })).toBeNull();
  });

  test("each item one line, the key that does the same in the text after it; commands only while the box is empty", async () => {
    render(<Box />);
    const menu = await openAdd();
    expect(items(menu)).toEqual(["Anexar arquivo", "Emoji:", "Chamar um agente@", "Comandos/"]);
    expect(menu.querySelector(".ac-menu__desc")).toBeNull();
    expect([...menu.querySelectorAll(".ac-menu__hint > kbd")].map((k) => k.textContent)).toEqual([":", "@", "/"]);
    cleanup();
    render(<Box start="oi" />);
    expect(items(await openAdd())).toEqual(["Anexar arquivo", "Emoji:", "Chamar um agente@"]);
  });

  test("an item shows only where the box does it; with none, no +", async () => {
    render(<Box onFiles={undefined} mentions={undefined} commands={undefined} />);
    expect(items(await openAdd())).toEqual(["Emoji:"]);
    cleanup();
    render(<Box onFiles={undefined} mentions={undefined} commands={undefined} emoji={undefined} />);
    expect(body().queryByRole("button", { name: "Adicionar" })).toBeNull();
    cleanup();
    render(<Box add={undefined} />);
    expect(body().queryByRole("button", { name: "Adicionar" })).toBeNull();
  });

  test("Anexar arquivo opens the file picker", async () => {
    render(<Box />);
    const input = document.querySelector(".ac-composer input[type=file]") as HTMLInputElement;
    let opened = 0;
    input.click = () => {
      opened++;
    };
    await pick(await openAdd(), /Anexar arquivo/);
    expect(opened).toBe(1);
  });

  test("the emoji picker opens on the +, puts the emoji at the caret and gives the focus back to the box", async () => {
    render(<Box start="deploy" />);
    field().focus();
    field().setSelectionRange(6, 6);
    await pick(await openAdd(), /^Emoji/);
    expect(body().queryByRole("menu")).toBeNull();
    const picker = body().getByRole("dialog", { name: "Emojis" });
    // Placed on the "+": its place is inside the "+"'s own wrapper.
    expect(document.querySelector(".ac-composer__add .ac-composer__anchor")).not.toBeNull();
    await act(async () => fireEvent.click(within(picker).getByRole("button", { name: "rocket" })));
    await tick();
    expect(field().value).toBe("deploy🚀");
    expect(body().queryByRole("dialog", { name: "Emojis" })).toBeNull();
    expect(document.activeElement === field()).toBe(true);
  });

  test.each(["mouse", "keyboard"] as const)(
    "%s selection opens the tabbed picker after the menu closes and keeps the caret",
    async (input) => {
      const user = userEvent.setup({ document });
      const pickerTitle = "Emojis, GIFs e figurinhas";
      // Keep the menu mounted for its exit until the test dispatches animationend.
      render(
        <>
          <style>{'[role="menu"][data-state="closed"] { animation-name: menu-exit; }'}</style>
          <Box
            start="deploy hoje"
            emoji={{ ...EMOJI, button: pickerTitle }}
            pickerLabels={{ dialog: pickerTitle, tabs: "O que mandar" }}
            pickerTabs={[
              { id: "gifs", label: "GIFs", render: () => null },
              { id: "stickers", label: "Figurinhas", render: () => null },
            ]}
          />
        </>,
      );
      const box = field();
      const trigger = plus();
      await act(async () => box.focus());
      box.setSelectionRange(6, 6);
      if (input === "mouse") await user.click(trigger);
      else {
        await user.tab({ shift: true });
        await user.keyboard("{Enter}");
      }
      const menu = body().getByRole("menu", { name: "Adicionar" });
      const item = within(menu).getByRole("menuitem", { name: /^Emojis, GIFs e figurinhas/ });
      if (input === "mouse") {
        await user.click(item);
        // As the pointer leaves the selected item, Radix returns focus to the closing menu.
        await act(async () => fireEvent.pointerLeave(item, { pointerType: "mouse" }));
        expect(document.activeElement === menu).toBe(true);
      } else {
        await user.keyboard("{ArrowDown}");
        expect(document.activeElement === item).toBe(true);
        await user.keyboard("{Enter}");
      }
      expect(body().getByRole("menu", { hidden: true }).dataset.state).toBe("closed");
      expect(body().queryAllByRole("dialog", { hidden: true }).length).toBe(0);
      const onTriggerFocus = mock();
      trigger.addEventListener("focus", onTriggerFocus);
      await act(async () => fireEvent.animationEnd(menu, { animationName: "menu-exit" }));
      await tick();

      expect(menu.isConnected).toBe(false);
      expect(onTriggerFocus).not.toHaveBeenCalled();
      const picker = body().getByRole("dialog", { name: pickerTitle });
      expect(
        within(picker)
          .getAllByRole("tab")
          .map((tab) => tab.textContent),
      ).toEqual(["Emojis", "GIFs", "Figurinhas"]);
      expect(document.activeElement === within(picker).getByRole("searchbox", { name: "Buscar emoji" })).toBe(true);
      await user.keyboard("rocket{Enter}");
      await tick();
      expect(body().queryAllByRole("dialog").length).toBe(0);
      expect(box.value).toBe("deploy🚀 hoje");
      expect([box.selectionStart, box.selectionEnd]).toEqual([8, 8]);
      expect(document.activeElement === box).toBe(true);
    },
  );

  test("Chamar um agente puts an @ at the caret, after a space, and opens the list", async () => {
    render(<Box start="olha isso" />);
    field().focus();
    field().setSelectionRange(9, 9);
    await pick(await openAdd(), /Chamar um agente/);
    expect(field().value).toBe("olha isso @");
    const list = body().getByRole("listbox", { name: "Pessoas e agentes" });
    expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Ada", "Atlas"]);
    expect(document.activeElement === field()).toBe(true);
  });

  test("Comandos puts the / and opens the commands' list", async () => {
    render(<Box />);
    await pick(await openAdd(), /Comandos/);
    expect(field().value).toBe("/");
    expect(within(body().getByRole("listbox", { name: "Comandos" })).getAllByRole("option")).toHaveLength(1);
  });

  test("off, the + stays in place, disabled", () => {
    render(<Box disabled />);
    expect(plus().hasAttribute("disabled")).toBe(true);
  });
});
