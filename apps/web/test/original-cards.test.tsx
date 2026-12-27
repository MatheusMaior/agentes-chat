import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ChannelEvent, Message } from "@agenteschat/client";
import { draftKeyOf } from "@agenteschat/client/lib/composer-drafts";
import { forgetQuotes, rememberQuote } from "@agenteschat/client/lib/quotes";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, type FakeState, ORG_ID, seedState } from "./fake-api";
import { CARD, ORIGINAL, PLAN, withOriginalCards } from "./fakes/original-cards";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  forgetQuotes(draftKeyOf(ENG_ID));
  cleanup();
});

const row = (id: string) => document.querySelector(`article[data-message-id="${id}"]`) as HTMLElement;
const cards = (id: string) => [...row(id).querySelectorAll<HTMLElement>(".fwd")];
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};
async function open(change: (s: FakeState) => void = () => {}) {
  const state = withOriginalCards(seedState());
  change(state);
  const { sockets } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(10);
  const socket = sockets.last();
  await act(async () => socket.open());
  await act(async () => socket.push({ type: "subscribed", channelId: ENG_ID }));
  await settle(4);
  const hear = async (event: ChannelEvent) => {
    await act(async () => socket.push({ type: "event", channelId: ENG_ID, event }));
    await settle(4);
  };
  return { state, hear };
}

test("a reply shows whose words it answers, when they were written and what they say, as one link", async () => {
  await open();
  const card = within(row(CARD.reply)).getByRole("button", { name: /^Resposta a Ada: The 401 is the clock/ });
  expect(card.querySelector(".ac-avatar")).toBeTruthy();
  expect(card.querySelector("time")?.dateTime).toBe(new Date(Date.UTC(2026, 9, 14, 12, 14)).toISOString());
  await click(card);
  expect(row(ORIGINAL).hasAttribute("data-message-focus")).toBe(true);
});

test("what had no words says what it was", async () => {
  await open();
  const says = (id: string) => cards(id)[0]?.textContent;
  expect(says(CARD.file)).toContain("kitchen-plan-second-floor.png");
  expect(says(CARD.voice)).toContain("Mensagem de voz");
  expect(says(CARD.gif)).toContain("GIF");
  expect(says(CARD.sticker)).toContain("Figurinha");
});

test("quoted passages are cards where their lines were, my own words around them as written", async () => {
  await open();
  const words = row(CARD.quotes).querySelector(".md") as HTMLElement;
  expect([...words.children].map((el) => el.tagName)).toEqual(["BLOCKQUOTE", "P", "BLOCKQUOTE", "P"]);
  expect(cards(CARD.quotes).length).toBe(2);
  expect(cards(CARD.quotes).every((c) => c.textContent?.includes("Atlas"))).toBe(true);
  expect(words.children[3]?.querySelector("strong")?.textContent).toBe("ask");
  await click(cards(CARD.quotes)[1] as HTMLElement);
  expect(row(PLAN).hasAttribute("data-message-focus")).toBe(true);
  // Lines that aren't the passage any more are the writer's, as they typed them.
  expect(cards(CARD.unmatched)).toEqual([]);
  expect(row(CARD.unmatched).querySelector("blockquote")?.textContent).toBe("Something I read elsewhere.");
});

test("a deleted original's words show nowhere, answered or quoted; one changed since says so", async () => {
  await open();
  for (const id of [CARD.gone, CARD.passageGone]) {
    const [card] = cards(id);
    expect(card?.textContent).toBe("Mensagem original apagada");
    expect(card?.tagName).toBe("SPAN");
    expect(card?.querySelector("time, .ac-avatar")).toBeNull();
  }
  expect(row(CARD.passageGone).textContent).not.toContain("shared note");
  expect(row(CARD.passageGone).textContent).toContain("Which note?");
  expect(cards(CARD.passageEdited)[0]?.textContent).toContain("Editada");
  expect(cards(CARD.quotes)[0]?.textContent).not.toContain("Editada");
});

test("a passage's card follows its message at once: edited, deleted and brought back", async () => {
  const { state, hear } = await open();
  const plan = structuredClone(state.messages.find((m) => m.id === PLAN) as Message);
  const change = (body: string) =>
    hear({
      type: "message.created",
      channelId: ENG_ID,
      messageId: PLAN,
      changed: true,
      changedMessage: { ...plan, body },
    });
  const says = () => cards(CARD.quotes).map((c) => c.textContent ?? "");
  // The first passage still stands in the new words, whatever their marks; the second is gone from them.
  await change(
    plan.body.replace("First the staging server", "First **the staging** server").split("\n\n")[0] as string,
  );
  expect(says().map((c) => c.includes("Editada"))).toEqual([false, true]);
  await hear({ type: "message.deleted", channelId: ENG_ID, threadId: null, messageId: PLAN });
  expect(says()).toEqual(["Mensagem original apagada", "Mensagem original apagada"]);
  expect(row(CARD.quotes).textContent).toContain("Ten minutes is short.");
  await change(plan.body);
  expect(says().every((c) => c.includes("Atlas") && !c.includes("Editada"))).toBe(true);
});

test("a quote is its card from the moment it is sent", async () => {
  let answer = () => {};
  const { state } = await open((s) => {
    s.holdPosts = new Promise<void>((done) => {
      answer = done;
    });
  });
  rememberQuote(draftKeyOf(ENG_ID), "ten minutes apart", { kind: "message", messageId: PLAN });
  const box = screen().getByRole("combobox", { name: "Mensagem para #eng" });
  await act(async () => fireEvent.change(box, { target: { value: "> ten minutes apart\nMake it twenty." } }));
  await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
  await settle(4);
  const last = () => [...document.querySelectorAll<HTMLElement>("article")].at(-1) as HTMLElement;
  const card = () => last().querySelector("blockquote")?.innerHTML;
  expect(last().className).toContain("ac-msg--pending");
  const sending = card();
  expect(sending).toContain("Atlas");
  await act(async () => answer());
  await settle(8);
  expect(state.messages.at(-1)?.body).toContain("Make it twenty.");
  expect(last().className).not.toContain("ac-msg--pending");
  expect(card()).toBe(sending as string);
});
