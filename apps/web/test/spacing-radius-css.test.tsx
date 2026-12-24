import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { applyStyles, seen } from "@agenteschat/ui/testing";
import { cleanup } from "@testing-library/react";
import { appCss } from "./app-css";
import { createFakeApi, ORG_ID, seedRoles, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

test("where nothing drags, on a phone's width or under a finger, a role's row shows its ⋯ in place of the grip", async () => {
  const state = seedState();
  const [admin, everyone] = seedRoles();
  if (!admin || !everyone) throw new Error("no roles seeded");
  state.roles = [
    admin,
    { ...admin, id: "role-support", name: "Suporte", position: 1, permissions: ["invite_people"] },
    { ...everyone, position: 2 },
  ];
  await renderApp(`/org/${ORG_ID}/settings/roles`, { api: createFakeApi(state) });
  await settle(8);
  const row = [...document.querySelectorAll(".roles-row")].find(
    (r) => r.querySelector(".roles-row__name")?.textContent === "Suporte",
  );
  const more = row?.querySelector(".roles-row__more > button") as Element;
  const grip = row?.querySelector(".roles-row__grip") as Element;
  const css = await appCss("components/roles/roles.css");
  const shown = (container: number, touch: boolean) => {
    const undo = applyStyles(css, { container, touch });
    try {
      return { more: seen(more), grip: seen(grip) };
    } finally {
      undo();
    }
  };
  expect(shown(900, false)).toEqual({ more: false, grip: true });
  expect(shown(900, true)).toEqual({ more: true, grip: false });
  expect(shown(400, false)).toEqual({ more: true, grip: false });
});
