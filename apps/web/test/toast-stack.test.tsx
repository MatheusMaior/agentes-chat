import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { applyStyles, kitCss, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, render } from "@testing-library/react";
import { createToastStore, ToastProvider, toastLifts } from "@/lib/toast";
import { atRule } from "./built-css";
import { screen } from "./render";

let undo: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const u of undo.reverse()) u();
  undo = [];
});

test("each toast is lifted over the newer ones under it: their heights and a gap each", () => {
  expect(toastLifts([76, 104, 52])).toEqual([
    { y: 156, n: 2 },
    { y: 52, n: 1 },
    { y: 0, n: 0 },
  ]);
  expect(toastLifts([])).toEqual([]);
});

test("a toast given no tone is a done confirmation, green like the phone's, never the informational blue", () => {
  const store = createToastStore();
  store.show("Link copiado");
  store.show("Pedido enviado", "info");
  expect(store.get().map((x) => x.tone)).toEqual(["success", "info"]);
});

test("an older toast stands clear of the newer one, so its button can be pressed: coming in, shown and leaving", async () => {
  const HEIGHT = 44;
  const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight") as PropertyDescriptor;
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => HEIGHT });
  const kit = await kitCss();
  const motion = atRule(kit, "@media (prefers-reduced-motion: no-preference)");
  undo.push(() => Object.defineProperty(HTMLElement.prototype, "offsetHeight", own), applyStyles(kit));
  const store = createToastStore();
  render(
    <ToastProvider store={store} closeLabel="Fechar">
      <main />
    </ToastProvider>,
  );
  await act(async () => {
    store.show("Convite cancelado", "success", { label: "Desfazer", run: () => {} });
    store.show("Link copiado");
  });
  const toasts = screen().getAllByRole("status");
  /** How far `toast` is drawn above the stack's foot, in px. */
  const lift = (toast: Element) => {
    const y = /^translateY\(([-+*\d.\s()a-z]+)\)$/.exec(styleOf(toast, "transform"))?.[1] ?? "0";
    return -Number(new Function(`return ${y.replace(/calc|px/g, "")}`)());
  };
  const apart = () => {
    const [older = 0, newer = 0] = toasts.map(lift);
    expect(older - newer).toBeGreaterThan(HEIGHT);
  };
  // Both from the same foot: only the lift tells them apart.
  for (const toast of toasts)
    expect([styleOf(toast, "position"), Number.parseFloat(styleOf(toast, "bottom"))]).toEqual(["absolute", 0]);
  apart();
  // Coming in and leaving move it a little, from where it stands and not from the foot.
  const shown = toasts.map(lift);
  const entering = applyStyles(atRule(motion, "@starting-style"));
  apart();
  expect(toasts.map(lift)).not.toEqual(shown);
  entering();
  undo.push(applyStyles(motion));
  for (const toast of toasts) toast.setAttribute("data-leaving", "true");
  apart();
  expect(toasts.map(lift)).not.toEqual(shown);
});
