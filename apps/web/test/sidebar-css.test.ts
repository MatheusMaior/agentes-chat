import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { applyStyles, hover, seen, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { askSidebarRoom } from "@/components/sidebar-state";
import { appCss } from "./app-css";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedDm, seedState, withRightHand } from "./fake-api";
import { renderApp, screen, settle } from "./render";

let unstyle = () => {};
afterEach(() => {
  cleanup();
  askSidebarRoom(false);
  unstyle();
  localStorage.clear();
});

const go = async (state = seedState()) => {
  unstyle = applyStyles(await appCss());
  await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
  await settle(8);
};
const nav = () => screen().getByRole("navigation", { name: "Navegação do workspace" });
const button = (name: string) => within(nav()).getByRole("button", { name });
/** #eng's row, which isn't the open one: its link and the buttons over its end. */
const channel = () => {
  const link = nav().querySelector(`a[href="/org/${ORG_ID}/c/${ENG_ID}"]`) as HTMLElement;
  return { link, acts: link.parentElement?.querySelector(".sidebar__row-acts") as HTMLElement };
};
const takesPresses = (acts: Element) => styleOf(acts, "pointer-events") !== "none";
/** The room the words leave at the row's end, in px. */
const room = (link: Element) => Number.parseFloat(styleOf(link, "padding-right")) || 0;

test("a row's buttons show under the pointer and on Tab, in room of their own; at rest they neither show nor take a press", async () => {
  await go();
  const { link, acts } = channel();
  const buttons = within(acts).getAllByRole("button");
  const rest = room(link);
  expect([seen(acts), takesPresses(acts)]).toEqual([false, false]);
  const open = () => {
    expect([seen(acts), takesPresses(acts)]).toEqual([true, true]);
    // The words stop before the buttons, 24px each.
    expect(room(link)).toBeGreaterThanOrEqual(24 * buttons.length);
    expect(room(link)).toBeGreaterThan(rest);
  };
  const leave = hover(link);
  open();
  leave();
  expect([seen(acts), takesPresses(acts)]).toEqual([false, false]);
  await act(async () => buttons[0]?.focus());
  open();
  await act(async () => buttons[0]?.blur());
  expect([seen(acts), takesPresses(acts)]).toEqual([false, false]);
  // Its menu open: the pointer and the focus are in the menu, away from the row.
  buttons[0]?.setAttribute("data-state", "open");
  open();
});

test("in the collapsed sidebar a row has no buttons over its icon, and keeps no room for them", async () => {
  await go();
  act(() => askSidebarRoom(true));
  expect(nav().dataset.rail).toBe("true");
  const { link, acts } = channel();
  const rest = room(link);
  const none = () => expect([styleOf(acts, "display"), room(link)]).toEqual(["none", rest]);
  none();
  const leave = hover(link);
  none();
  leave();
  await act(async () => link.focus());
  none();
});

test("closing Mensagens diretas leaves the right hand in sight, and the others not", async () => {
  const state = withRightHand(seedState());
  seedDm(state, { type: "agent", id: ADA_ID }, { ago: 5 });
  await go(state);
  const hand = nav().querySelector("a[data-right-hand]") as HTMLElement;
  const ada = nav().querySelector(`[data-agent-row="${ADA_ID}"]`) as HTMLElement;
  expect([seen(hand), seen(ada)]).toEqual([true, true]);
  await act(async () => fireEvent.click(button("Mensagens diretas")));
  await settle(4);
  expect([seen(hand), styleOf(ada, "display")]).toEqual([true, "none"]);
});
