import { act, fireEvent, within } from "@testing-library/react";
import { screen, settle } from "./render";

/** A usage list row's columns as one line ("Ada · 30% · 4,5 mi tokens"): its cells' words, joined. */
export const shareRow = (row: Element) =>
  [...row.children]
    .map((cell) => cell.textContent?.replaceAll(" ", " "))
    .filter(Boolean)
    .join(" · ");

/** A usage list's label, without the window's name over its shares column. */
export const shareLabel = (label: Element) => label.firstElementChild?.textContent;

/** Opens an account's "Detalhes" (a native `<details>`) as a click on its summary would. */
export function openDetails(within: Element) {
  const details = within.querySelector("details.plan-details") as HTMLDetailsElement;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
}

const tab = async (name: string) => {
  await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name }), { button: 0 }));
  await settle(4);
};

/** IA e uso's Consumo (ADR 0296): how much was used, and the API's budget. */
export const usageTab = () => tab("Consumo");

/** IA e uso opens on Contas, every AI and who uses it: its tab, clicked again. */
export const accountsTab = () => tab("Contas");

/** "Ordem de uso" from its row on Contas ("Quando uma conta chega no limite"): its dialog. */
export async function openOrder() {
  const limit = screen().getByRole("region", { name: "Quando uma conta chega no limite" });
  await act(async () => fireEvent.click(within(limit).getByRole("button", { name: /^Passar para a próxima conta/ })));
  await settle(4);
  return screen().getByRole("dialog", { name: "Ordem de uso" });
}
