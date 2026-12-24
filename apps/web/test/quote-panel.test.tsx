import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { draftKeyOf } from "@agenteschat/client/lib/composer-drafts";
import { draftQuotes, forgetQuotes } from "@agenteschat/client/lib/quotes";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(async () => {
  await act(async () => window.getSelection()?.removeAllRanges());
  forgetQuotes(draftKeyOf(ENG_ID));
  cleanup();
});

/** The first text node under `el` holding `text`. */
const textNode = (el: Node, text: string): Text => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(text)) return n as Text;
  throw new Error(`no text "${text}"`);
};

/** Selects `words` inside `el`, as a drag would. */
const select = async (el: Element, words: string) => {
  const node = textNode(el, words);
  const at = node.data.indexOf(words);
  await act(async () => {
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + words.length);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await settle(2);
};

const composer = () => screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;

test("words of a panel a message carries are quoted with the panel as their source; the message's own, with it", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  const panel = await state.drive?.create(ORG_ID, {
    title: "Painel do projeto",
    channelId: ENG_ID,
    content: { kind: "block", spec: { parts: [{ type: "text", text: "Revisão do projeto na sexta-feira" }] } },
  });
  if (!panel) throw new Error("no panel");
  state.messages.push({
    id: "p-1",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Montei o painel com o prazo.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    meta: { artifacts: [{ id: panel.id, version: 1 }] },
  } as Message);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(12);

  const card = document.querySelector(`[data-quote-file="${panel.id}"]`) as HTMLElement;
  expect(card.closest('[data-message-id="p-1"]')).toBeTruthy();
  await select(card, "Revisão do projeto");
  await act(async () => fireEvent.click(screen().getByRole("button", { name: /Citar/ })));
  await settle(2);
  expect(composer().value).toBe("> Revisão do projeto\n");

  const words = document.querySelector('[data-message-id="p-1"] .ac-msg__text') as HTMLElement;
  await act(async () => composer().setSelectionRange(composer().value.length, composer().value.length));
  await select(words, "com o prazo");
  await act(async () => fireEvent.keyDown(document.body, { key: "q" }));
  await settle(2);
  expect(composer().value).toBe("> Revisão do projeto\n\n> com o prazo\n");
  expect(draftQuotes(draftKeyOf(ENG_ID), composer().value)).toEqual([
    { text: "Revisão do projeto", source: { kind: "file", artifactId: panel.id } },
    { text: "com o prazo", source: { kind: "message", messageId: "p-1" } },
  ]);
});
