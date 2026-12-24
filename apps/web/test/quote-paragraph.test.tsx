import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { holdToWords } from "@/lib/selection-words";
import { builtCss, declarations } from "./built-css";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(async () => {
  await act(async () => window.getSelection()?.removeAllRanges());
  cleanup();
});

const URL_OF = (search = "") => `/org/${ORG_ID}/c/${ENG_ID}${search}`;

/** Ada's answer in three paragraphs, before the rest of #eng. */
const withPlan = () => {
  const state = seedState();
  state.messages.unshift({
    id: "g-1",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Primeiro parágrafo do plano.\n\nParágrafo do meio, com o prazo.\n\nÚltimo parágrafo, com a decisão.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 3 * 60 * 60_000).toISOString(),
  } as Message);
  return state;
};

/** A message's words. */
const words = (id: string, root: ParentNode = document) =>
  root.querySelector(`[data-message-id="${id}"] .ac-msg__text`) as HTMLElement;
const paragraph = (id: string, n: number) => words(id).querySelectorAll("p")[n] as HTMLElement;

/** The first text node under `el` holding `text`. */
const textNode = (el: Node, text: string): Text => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(text)) return n as Text;
  throw new Error(`no text "${text}"`);
};

/**
 * Selects from `start` to `end` (two places, possibly in two messages), as a mouse would, then holds it to its words as
 * the app does once the pointer lets go (`holdSelectionsToWords`, installed by `main.tsx`, which tests don't run).
 */
const select = async (start: [Node, number], end: [Node, number]) => {
  await act(async () => {
    const range = document.createRange();
    range.setStart(...start);
    range.setEnd(...end);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    if (selection) holdToWords(selection);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await settle(2);
};

/** Where a triple click puts the selection's end: the start of what comes after `el` (often past the message). */
const pastEnd = (el: Element): [Node, number] => {
  let at: Element | null = el;
  while (at && !at.nextElementSibling) at = at.parentElement;
  const next = at?.nextElementSibling;
  return next ? [next, 0] : [document.body, document.body.childNodes.length];
};
/** A triple click on `el`: from its first word to the start of what follows it. */
const tripleClick = (el: Element) => select([textNode(el, ""), 0], pastEnd(el));

const citar = () => screen().queryByRole("button", { name: /Citar/ });
/** The composer's text box: the thread panel's within it, else the conversation's own (outside any panel). */
const composer = (root?: HTMLElement) =>
  Array.from(document.querySelectorAll<HTMLTextAreaElement>("textarea[role='combobox']")).find((box) =>
    root ? root.contains(box) : !box.closest(".thread-panel"),
  ) as HTMLTextAreaElement;
/** Presses Citar and gives the composer's words. */
const quoteShown = async (root?: HTMLElement) => {
  await act(async () => fireEvent.click(citar() as HTMLElement));
  await settle(2);
  return composer(root).value;
};
/** Empties the main composer, as a person would before the next quote. */
const clear = async () => {
  await act(async () => fireEvent.change(composer(), { target: { value: "" } }));
  composer().setSelectionRange(0, 0);
};

// The time now sits inside the element that holds the words. The test DOM doesn't
// load the app stylesheet. Apply the built rule so the clock never becomes the last
// selected word, including in the cases that end directly after the text element.
const stamp = ".ac-msg__in-time";
const stampSelection = declarations(await builtCss(), stamp)
  .filter(([property]) => property === "user-select" || property === "-webkit-user-select")
  .map(([property, value]) => `${property}: ${value}`)
  .join("; ");

describe("Citar on a whole paragraph, taken with a triple click", () => {
  let clockStyle: HTMLStyleElement;
  beforeEach(() => {
    clockStyle = document.createElement("style");
    clockStyle.textContent = `${stamp} { ${stampSelection} }`;
    document.head.append(clockStyle);
  });
  afterEach(() => clockStyle.remove());

  test("the last paragraph, the only one and one in the middle all show Citar, and quote just their words", async () => {
    await renderApp(URL_OF(), { api: createFakeApi(withPlan()) });
    await settle(8);

    await tripleClick(paragraph("g-1", 2));
    expect(citar()).toBeTruthy();
    expect(await quoteShown()).toBe("> Último parágrafo, com a decisão.\n");

    await clear();
    await tripleClick(paragraph("g-1", 1));
    expect(citar()).toBeTruthy();
    expect(await quoteShown()).toBe("> Parágrafo do meio, com o prazo.\n");

    // A message of one paragraph: its end lands past it too.
    await clear();
    await tripleClick(words("m-2"));
    expect(citar()).toBeTruthy();
    expect(await quoteShown()).toBe("> Achei a causa: o refresh compara expires_at em segundos com milissegundos.\n");
  });

  test("made from the bottom up, it is quoted too", async () => {
    await renderApp(URL_OF(), { api: createFakeApi(withPlan()) });
    await settle(8);
    const last = paragraph("g-1", 2);
    const [after, at] = pastEnd(last);
    await act(async () => {
      const selection = window.getSelection();
      selection?.setBaseAndExtent(after, at, textNode(last, ""), 0);
      if (selection) holdToWords(selection);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await settle(2);
    expect(citar()).toBeTruthy();
    expect(await quoteShown()).toBe("> Último parágrafo, com a decisão.\n");
  });

  test("words of the next message still keep Citar away", async () => {
    await renderApp(URL_OF(), { api: createFakeApi(withPlan()) });
    await settle(8);
    await select([textNode(paragraph("g-1", 2), ""), 0], [textNode(words("m-1"), "login"), 3]);
    expect(citar()).toBeNull();
  });

  describe("with a message's chrome taking no selection, as the app's CSS has it", () => {
    /** The rows' chrome the app's CSS keeps out of a selection (components.css and looks.css). */
    const CHROME = `.ac-msg__avatar, .ac-msg__gutter, .ac-msg__reply, .ac-msg__head, .ac-msg__aside, .ac-msg__foot,
      .ac-msg__actions, .ac-msg .ac-visually-hidden, .ac-msg .ac-reacts, .ac-msg .ac-receipt, .ac-msg .thread-line,
      .ac-msg__own-time, .ac-msg__bubble-head, .ac-msg__bubble-time, .ac-msg__stamp, .ac-msg__clock { user-select: none; }`;
    let style: HTMLStyleElement;
    beforeEach(() => {
      style = document.createElement("style");
      style.textContent = CHROME;
      document.head.append(style);
    });
    afterEach(() => style.remove());

    /** Where Chrome puts a triple click's end: past the name and time it can't select, at the next words' start. */
    const nextWords = (id: string, root?: ParentNode): [Node, number] => [
      words(id, root).querySelector("p") ?? words(id, root),
      0,
    ];

    test("the last paragraph, its end at the next message's words past its name and time, shows Citar", async () => {
      await renderApp(URL_OF(), { api: createFakeApi(withPlan()) });
      await settle(8);
      // The next message's name or time sits between them, as in the app.
      const head = document.querySelector('[data-message-id="m-1"] .ac-msg__head');
      expect(head?.textContent?.trim()).toBeTruthy();

      await select([textNode(paragraph("g-1", 2), ""), 0], nextWords("m-1"));
      expect(citar()).toBeTruthy();
      expect(await quoteShown()).toBe("> Último parágrafo, com a decisão.\n");

      // The one paragraph of a message, its end at the next one's words, past Ada's name and time.
      await clear();
      const only = words("m-1");
      await select([only.querySelector("p") ?? only, 0], nextWords("m-2"));
      expect(citar()).toBeTruthy();
      expect(await quoteShown()).toBe("> @Ada o login está devolvendo 401 desde o deploy das 9h. Consegue olhar?\n");
    });

    test("words of the next message still keep Citar away", async () => {
      await renderApp(URL_OF(), { api: createFakeApi(withPlan()) });
      await settle(8);
      await select([textNode(paragraph("g-1", 2), ""), 0], [textNode(words("m-1"), "login"), 3]);
      expect(citar()).toBeNull();
    });

    test("in a thread's panel, the last reply's paragraph quotes into the thread's composer, not the channel's", async () => {
      const state = withPlan();
      for (const [id, body, minutes] of [
        ["t-1", "o token expira em 15 minutos.\n\nTroquei o relógio do refresh.", 30],
        ["t-2", "Valeu, vou testar.", 29],
      ] as const) {
        state.messages.push({
          id,
          channelId: ENG_ID,
          threadId: "m-1",
          author: { type: "agent", id: ADA_ID },
          body,
          mentionedAgentIds: [],
          agentRunId: null,
          createdAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
          meta: {},
        } as Message);
      }
      await renderApp(URL_OF("?thread=m-1"), { api: createFakeApi(state) });
      await settle(10);
      const panel = screen().getByRole("complementary", { name: "Thread" });
      const last = words("t-1", panel).querySelectorAll("p")[1] as HTMLElement;
      await select([textNode(last, ""), 0], nextWords("t-2", panel));
      expect(citar()).toBeTruthy();
      expect(await quoteShown(panel)).toBe("> Troquei o relógio do refresh.\n");
      expect(composer().value).toBe("");
    });
  });

  test("a selection taller than the window keeps Citar inside it", async () => {
    const real = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = () =>
      ({ left: 100, right: 300, top: -1312, bottom: 2060, width: 200, height: 3372, x: 100, y: -1312 }) as DOMRect;
    try {
      await renderApp(URL_OF(), { api: createFakeApi(seedState()) });
      await settle(8);
      await select([textNode(words("m-2"), "Achei"), 0], [textNode(words("m-2"), "Achei"), 5]);
      const pick = citar()?.closest<HTMLElement>(".quote-pick");
      const top = Number.parseFloat(pick?.style.top ?? "NaN");
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThanOrEqual(window.innerHeight);
    } finally {
      Range.prototype.getBoundingClientRect = real;
    }
  });
});
