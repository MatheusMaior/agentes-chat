import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { formatTime } from "@agenteschat/client/lib/format";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, NOW, ORG_ID, seedDm, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, settle } from "./render";

afterEach(cleanup);

const ME = "u-walter";
const AT = new Date(NOW.getTime() - 60_000).toISOString();

/** The direct conversation with João, with a call `from` one of the two that nobody picked up. */
async function openMissed(from: string, calls = true, change?: (s: ReturnType<typeof seedState>) => void) {
  const state = seedState();
  change?.(state);
  const channelId = seedDm(state, { type: "person", id: "u-joao" });
  if (calls) state.voiceCalls = fakeVoiceCalls();
  state.messages.push({
    id: "m-missed",
    channelId,
    threadId: null,
    author: { type: "person", id: from },
    body: "Verpasster Anruf",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: {
      bodyCode: "call_missed",
      callMissed: { v: 1, callId: "call-1", from: { kind: "person", id: from, name: "x" } },
      notice: { kind: "call_missed" },
    },
    createdAt: AT,
  } as Message);
  const r = await renderApp(`/org/${ORG_ID}/dm/person/u-joao`, { api: createFakeApi(state) });
  await settle(8);
  const line = document.querySelector<HTMLElement>('[data-message-id="m-missed"]');
  if (!line) throw new Error("no line");
  return { r, line, channelId };
}

test("who missed it reads Missed call and its time, no sender over it, and Call back calls", async () => {
  const { r, line, channelId } = await openMissed("u-joao");
  expect(line.classList.contains("ac-eventpill")).toBe(true);
  expect(line.closest(".ac-msg")).toBeNull();
  expect(line.textContent).toBe(`Chamada perdida${formatTime("pt-BR", AT)}Ligar de volta`);
  await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Ligar de volta" })));
  await settle(8);
  expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/call/${channelId}`);
});

test("who called reads the other side of the same line", async () => {
  const { line } = await openMissed(ME);
  expect(line.textContent).toBe(`Sem resposta${formatTime("pt-BR", AT)}Ligar de novo`);
});

test("where calls are off the line stays, with no way to call", async () => {
  const { line } = await openMissed("u-joao", false);
  expect(line.textContent).toContain("Chamada perdida");
  expect(within(line).queryByRole("button")).toBeNull();
});

test("nor for who may not write here: the server would refuse the call", async () => {
  const { line } = await openMissed("u-joao", true, (state) => {
    for (const org of state.me?.organizations ?? []) org.permissions = ["read"];
  });
  expect(line.textContent).toContain("Chamada perdida");
  expect(within(line).queryByRole("button")).toBeNull();
});

test("nobody said it, so its words selected offer no quote; a message's beside it do", async () => {
  const { line } = await openMissed("u-joao");
  const pick = async (el: Element | null | undefined) => {
    if (!el) throw new Error("nothing to select");
    const selection = window.getSelection();
    selection?.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(el);
    selection?.addRange(range);
    await act(async () => void document.dispatchEvent(new Event("selectionchange")));
    return within(document.body).queryByRole("button", { name: /^Citar/ }) !== null;
  };
  expect(await pick(document.querySelector('[data-message-id="m-dm-u-joao"] .ac-msg__text'))).toBe(true);
  expect(await pick(line.querySelector(".ac-eventpill__text"))).toBe(false);
  window.getSelection()?.removeAllRanges();
});
