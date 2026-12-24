import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { applyStyles, seen } from "@agenteschat/ui/testing";
import { cleanup } from "@testing-library/react";
import { appCss } from "./app-css";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** Whether each is seen at rest, and under a finger, which has no hover to reveal it. */
function shown(css: string, els: Element[]) {
  const on = (touch: boolean) => {
    const undo = applyStyles(css, { touch });
    try {
      return els.map(seen);
    } finally {
      undo();
    }
  };
  return { mouse: on(false), touch: on(true) };
}

test("touch: a criterion's pencil, shown only on hover elsewhere, is always there", async () => {
  const api = createFakeApi(seedState());
  const issue = (await api.issues.list(ORG_ID)).find((i) => i.criteria.length > 0);
  await renderApp(`/org/${ORG_ID}/issues/${issue?.number}`, { api });
  await settle(8);
  const pencil = screen().getAllByRole("button", { name: /^Editar o critério/ })[0] as Element;
  expect(shown(await appCss("pages/issues.css"), [pencil])).toEqual({ mouse: [false], touch: [true] });
});

test("touch: the checkbox a tap on a thread's face reaches is what shows there", async () => {
  const api = createFakeApi(seedState());
  await api.threads.create(ORG_ID, { channelId: ENG_ID, firstMessageId: "m1", lastMessageId: "m1", title: "Deploy" });
  await renderApp(`/org/${ORG_ID}/threads`, { api });
  await settle(8);
  const row = document.querySelector(".thread-row") as Element;
  const [check, face] = [".thread-row__check", ".thread-row__face"].map((s) => row.querySelector(s) as Element);
  expect(shown(await appCss("pages/threads.css"), [check as Element, face as Element])).toEqual({
    mouse: [false, true],
    touch: [true, false],
  });
});
