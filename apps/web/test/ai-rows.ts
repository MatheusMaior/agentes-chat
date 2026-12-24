/**
 * IA e uso › Contas as drawn (`components/ai/AiHub.tsx`): one list with the accounts (the viewer's first), the
 * computers' own sign-ins and the API keys, each with who uses it at its end.
 */

/** The name of a computer's own sign-in on the list. */
const OWN = "A conta que os seus agentes dividem";

/** Every AI on the list, the agents with none included. */
export const aiRows = () => [...document.querySelectorAll<HTMLElement>(".ai-rows .ai-row")];

/** The accounts alone: no API key, no computer's own sign-in. */
export const accountRows = () => aiRows().filter((r) => rowMain(r) && !r.textContent?.includes(OWN));

/** What presses open: the row by its name (its detail) and the button at its end ("Quem usa?"). */
export const rowMain = (row: Element | undefined) => row?.querySelector(".ai-row__open") as HTMLElement;
export const rowUses = (row: Element | undefined) => row?.querySelector("button.ai-uses") as HTMLElement;

/** A row's name, its line under it, and its state (its window closest to the limit, or why it can't think). */
export const rowTitle = (row: Element | undefined) => row?.querySelector(".ai-row__text > b")?.textContent;
export const rowSub = (row: Element | undefined) =>
  row?.querySelector(".ai-row__text > .small")?.textContent?.replaceAll("\u00a0", " ");
export const rowState = (row: Element | undefined) => row?.querySelector(".ai-row__state")?.textContent;
