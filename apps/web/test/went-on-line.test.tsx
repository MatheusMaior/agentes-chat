import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { cleanup } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/* A reply whose run went on with another AI account (ADR 0041 §6) names that account in a quiet chip under it. */

afterEach(() => cleanup());

const reply = (id: string, meta: Record<string, unknown>): Message =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: id === "r-1" ? "Pronto, resumi o canal." : "Feito.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date().toISOString(),
    meta,
  }) as Message;

test("the reply that went on with another account names it in a chip; any other reply says nothing", async () => {
  const state = seedState();
  state.messages.push(reply("r-1", { wentOn: { id: "acct_bia", name: "bia@example.com (Bia)" } }), reply("r-2", {}));
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(10);
  const text = document.body.textContent ?? "";
  expect(text).toContain("Seguiu com bia@example.com (Bia)");
  expect(text.match(/Seguiu com/g)).toHaveLength(1);
  // The account is a pill whose card says which plan it is.
  expect(document.querySelector(".cn-pill .channel-ref")?.textContent).toBe("bia@example.com (Bia)");
});
