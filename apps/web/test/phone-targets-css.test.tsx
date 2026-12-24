import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { DatePicker, Select } from "@agenteschat/ui";
import { applyStyles, finger, px, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { appCss } from "./app-css";
import { createFakeApi, seedState } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const css = await appCss("components/auth.css");
/** Links between words, on a line taller than the one they have now. */
const LINKS = [".auth__who-change", ".auth__place-change", ".auth__fine a"];
const TALLER = `${LINKS.join()} { line-height: 24px !important }`;
/**
 * Each of the page's controls matching `selector`, by its class, and whether a finger's target on it is whole. On a
 * `taller` line it is no more than whole: it grows by what the line lacks, and past that it takes its neighbours' presses.
 */
function reach(selector: string, taller = false) {
  const undo = applyStyles(taller ? `${css} ${TALLER}` : css, { touch: true, width: 390 });
  try {
    const target = px(styleOf(document.documentElement, "--touch-target"));
    expect(target).toBeGreaterThanOrEqual(44);
    const found = [...document.querySelectorAll(selector)];
    expect([selector, found.length > 0]).toEqual([selector, true]);
    return found.map((el): [string, boolean] => [
      el.className,
      taller ? finger(el).height === target : finger(el).height >= target,
    ]);
  } finally {
    undo();
  }
}
const whole = (reached: [string, boolean][]) => reached.map(([name]): [string, boolean] => [name, true]);

test("under a finger the sign-in's small controls and links reach the touch target", async () => {
  const api = createFakeApi(
    seedState({
      me: null,
      // A server of one's own: the page says which it is, with Trocar.
      instance: { cloud: false },
      authConfig: { termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy" },
    }),
  );
  api.account.signInOptions = async () => ({ account: true, password: true, providers: [], canSignUp: false });
  await renderApp("/login", { api, auth: createFakeAuth().auth });
  await settle(4);
  const email = screen().getByLabelText("E-mail");
  await act(async () => fireEvent.change(email, { target: { value: "marina@gmial.com" } }));
  /** Every one of them, each on the step that shows it. */
  const reaches = (selectors: string[]) => {
    for (const selector of selectors)
      for (const taller of LINKS.includes(selector) ? [false, true] : [false]) {
        const reached = reach(selector, taller);
        expect([selector, taller, reached]).toEqual([selector, taller, whole(reached)]);
      }
  };
  reaches([".auth__fix", ".auth__place-change", ".auth__fine a"]);
  await act(async () => fireEvent.change(email, { target: { value: "marina@example.com" } }));
  await act(async () => fireEvent.click(screen().getByRole("button", { name: /^Continuar(?! com)/ })));
  await settle(6);
  reaches([".auth__who-change", ".auth__quiet"]);
});

test("under a finger a small select and a small date reach it too", () => {
  render(
    <>
      <Select size="sm" aria-label="Cor" value="a" onValueChange={() => {}} options={[{ value: "a", label: "Azul" }]} />
      <DatePicker
        size="sm"
        value="2026-12-15"
        onChange={() => {}}
        locale="pt-BR"
        labels={{ previousMonth: "Mês anterior", nextMonth: "Próximo mês", choose: "Escolher data" }}
      />
    </>,
  );
  const small = reach(".ac-select__trigger, .ac-date__trigger");
  expect(small).toHaveLength(2);
  expect(small).toEqual(whole(small));
});
