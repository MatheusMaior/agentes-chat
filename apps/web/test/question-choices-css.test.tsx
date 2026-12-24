import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { applyStyles, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { island } from "@/lib/island";
import { appCss } from "./app-css";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, settle } from "./render";

afterEach(() => {
  cleanup();
  island.clear();
});

test("the island's open list ends above the window's foot and scrolls to its last item", async () => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await act(async () => {
    for (let i = 0; i < 12; i++)
      island.arrive(
        notification({
          id: `n-${i}`,
          kind: "agent_reply",
          actors: [{ type: "agent", id: ADA_ID }],
          source: { channelId: GENERAL_ID, messageId: `m-${i}` },
          latest: { text: `Resposta ${i}` },
        }),
      );
  });
  await settle(3);
  await act(async () => fireEvent.click(document.querySelector(".ni__pill") as HTMLElement));
  await settle(3);
  const items = [...document.querySelectorAll(".ni__item")];
  expect(items.length).toBeGreaterThan(1);
  const undo = applyStyles(await appCss("components/notice-island.css"));
  try {
    const list = items[0]?.parentElement as Element;
    expect(items.every((item) => item.parentElement === list)).toBe(true);
    // Of the window, so a short one still holds the whole list.
    expect(styleOf(list, "max-height")).toMatch(/\d[ds]?vh/);
    expect(["auto", "scroll"]).toContain(styleOf(list, "overflow-y"));
  } finally {
    undo();
  }
});
