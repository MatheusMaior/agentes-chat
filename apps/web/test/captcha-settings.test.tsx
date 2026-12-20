import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

async function go() {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/settings/general`, { api: createFakeApi(state) });
  await settle(8);
  return state;
}

describe("Workspace automatic verification switch", () => {
  test("the general section has only the switch and disclosure hint, with no allowance dashboard or secrets", async () => {
    const state = await go();
    const body = within(document.querySelector(".settings__body") as HTMLElement);
    expect(body.getByRole("switch", { name: "Resolução automática de CAPTCHA" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    const disclosureButton = within(document.querySelector(".settings__body") as HTMLElement).getByRole("button", {
      name: "Sobre Resolução automática de CAPTCHA",
    });
    const disclosureId = disclosureButton.getAttribute("aria-describedby");
    expect(disclosureId).toBeTruthy();
    expect(document.getElementById(disclosureId as string)?.textContent).toContain(
      "As tentativas podem compartilhar a URL da página",
    );
    expect(document.body.textContent).not.toContain("Franquia mensal");
    expect(document.body.textContent).not.toContain("Attempt outcomes");
    expect(document.body.textContent).not.toContain("operator blocklist");
    expect(document.body.textContent).not.toContain("sk-");
    expect(document.body.textContent).not.toContain("user agent value");
    expect(state.calls.some((call) => call.method === "captcha.get")).toBe(true);
  });

  test("opt-out sends only enabled", async () => {
    const state = await go();
    await act(async () =>
      fireEvent.click(
        within(document.querySelector(".settings__body") as HTMLElement).getByRole("switch", {
          name: "Resolução automática de CAPTCHA",
        }),
      ),
    );
    await settle(5);
    expect(state.calls.findLast((call) => call.method === "captcha.save")?.args).toEqual([ORG_ID, { enabled: false }]);
    expect(document.querySelector('[role="textbox"]')).toBeNull();
  });
});
