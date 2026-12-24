import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { applyStyles, hover, seen, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { appCss } from "./app-css";
import { ADA_ID, comfortable, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const ROOT = new URL("../../../", import.meta.url).pathname;

/** A message in #eng, `minutes` before now; people by user id ("u-walter" is me), agents by agent id. */
const said = (id: string, who: string, body: string, minutes: number, extra: Partial<Message> = {}) =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author: who.startsWith("u-") ? { type: "person", id: who } : { type: "agent", id: who },
    body,
    mentionedAgentIds: [],
    agentRunId: who.startsWith("u-") ? null : `r-${id}`,
    createdAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
    ...extra,
  }) as Message;

async function open(messages: Message[], change?: (api: ReturnType<typeof createFakeApi>) => void) {
  const api = createFakeApi(comfortable(seedState({ messages })));
  change?.(api);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
}

const row = (id: string) => {
  const el = document.querySelector<HTMLElement>(`article[data-message-id="${id}"]`);
  if (!el) throw new Error(`no row ${id}`);
  return el;
};

describe("my own messages sit on the right", () => {
  test("mine get the own class and their place in the run; others' rows stay as they were", async () => {
    await open([
      said("j1", "u-joao", "Bom dia!", 10),
      said("w1", "u-walter", "Vi o alerta também", 9),
      said("w2", "u-walter", "Estou no celular", 9),
      said("w3", "u-walter", "@ada consegue olhar?", 8, { mentionedAgentIds: [ADA_ID] }),
      said("a1", ADA_ID, "Olhando.", 7),
      said("w4", "u-walter", "Valeu", 6),
    ]);
    expect(
      ["w1", "w2", "w3", "w4"].map((id) => [row(id).classList.contains("ac-msg--own"), row(id).dataset.run]),
    ).toEqual([
      [true, "start"],
      [true, "mid"],
      [true, "end"],
      [true, "solo"],
    ]);
    for (const id of ["j1", "a1"]) {
      expect(row(id).classList.contains("ac-msg--own")).toBe(false);
      expect(row(id).dataset.run).toBeUndefined();
    }
    // No face; the name and time stay for screen readers, and the bar is still named after me.
    expect(row("w1").querySelector(".ac-msg__avatar")).toBeNull();
    const head = row("w1").querySelector(".ac-msg__body > div");
    expect(head?.className).toBe("ac-visually-hidden");
    expect(head?.textContent).toContain("Walter");
    expect(within(row("w1")).getByRole("toolbar", { name: "Ações da mensagem de Walter" })).toBeTruthy();
    // The time once per run, under its last row (never read twice).
    expect(["w1", "w2", "w3", "w4"].map((id) => Boolean(row(id).querySelector(".ac-msg__own-time")))).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(row("w3").querySelector(".ac-msg__own-time")?.getAttribute("aria-hidden")).toBe("true");
  });

  test("the receipt follows the time under the turn's last bubble, and no time hangs in the far-left column", async () => {
    await open([
      said("w1", "u-walter", "Vi o alerta também", 9),
      said("w2", "u-walter", "Estou no celular", 9),
      said("w3", "u-walter", "@ada consegue olhar?", 8, {
        mentionedAgentIds: [ADA_ID],
        receipts: { seenBy: [ADA_ID], pickedBy: [], handled: [] },
      }),
    ]);
    // Time, then the check, one line under the turn's last bubble ("8:39 PM ✓"); nothing left of the bubble.
    const foot = row("w3").querySelector(".ac-msg__own-foot") as HTMLElement;
    expect([...foot.children].map((part) => part.className)).toEqual(["ac-msg__own-time", "ac-msg__aside"]);
    expect(foot.querySelector(".ac-msg__aside .ac-receipt__check")?.tagName).toBe("BUTTON");
    expect(row("w3").querySelector(".ac-msg__gutter--aside")).toBeNull();
    // The rows before a run's last: no hover time in the far-left column, where everyone else's grouped rows have it.
    for (const id of ["w1", "w2", "w3"]) expect(row(id).querySelector(".ac-msg__gutter, .ac-msg__bar-time")).toBeNull();
    for (const id of ["w1", "w2"]) expect(row(id).querySelector(".ac-msg__own-foot")).toBeNull();
  });

  test("something under a bubble ends the run's look: the next bubble doesn't square off against it", async () => {
    await open([
      said("w1", "u-walter", "Vi o alerta também", 9, {
        reactions: [{ reaction: "+1", count: 1, userIds: ["u-joao"] }] as Message["reactions"],
      }),
      said("w2", "u-walter", "Estou no celular", 9),
      said("w3", "u-walter", "Já volto", 8),
    ]);
    // The rule finds what hangs as the bubble's later siblings (its style is checked in Chrome: happy-dom's :has is
    // unreliable): the reactions here, and on the rows under it only the bar and an empty foot, which don't count.
    expect(row("w1").querySelector(".ac-msg__text ~ .ac-reacts")).toBeTruthy();
    for (const id of ["w2", "w3"])
      expect(
        [...row(id).querySelectorAll(".ac-msg__text ~ *")].every(
          (e) => e.matches(".ac-msg__actions") || e.childNodes.length === 0,
        ),
      ).toBe(true);
    expect(["w1", "w2", "w3"].map((id) => row(id).dataset.run)).toEqual(["start", "mid", "end"]);
  });

  test("a code block or a table takes the whole width; plain words stay a bubble", async () => {
    await open([
      said("w1", "u-walter", "Assim:\n\n```ts\nconst a = 1;\n```", 9),
      said("j1", "u-joao", "ok", 8),
      said("w2", "u-walter", "| a | b |\n| --- | --- |\n| 1 | 2 |", 7),
      said("j2", "u-joao", "ok", 6),
      said("w3", "u-walter", "só texto, com `código` e a | barra", 5),
    ]);
    expect(["w1", "w2", "w3"].map((id) => row(id).classList.contains("ac-msg--wide"))).toEqual([true, true, false]);
  });

  test("sending says so in the time's place; a send that failed keeps its words and Tentar de novo", async () => {
    await open([
      said("w1", "u-walter", "Mandando o resumo", 2, { local: "failed", clientId: "c-1" }),
      said("j1", "u-joao", "ok", 1),
      said("w2", "u-walter", "E o link", 0, { local: "pending", clientId: "c-2" }),
    ]);
    expect(row("w1").classList.contains("ac-msg--failed")).toBe(true);
    // No reason kept (a row from before a reload): it still says more than "Não enviada".
    expect(row("w1").textContent).toContain("Não enviada. Algo deu errado.");
    expect(within(row("w1")).getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    expect(row("w2").classList.contains("ac-msg--pending")).toBe(true);
    const status = row("w2").querySelector(".ac-msg__own-time");
    expect(status?.classList.contains("ac-msg__status")).toBe(true);
    expect(status?.textContent).toContain("enviando");
    expect(status?.getAttribute("aria-hidden")).toBeNull();
  });
});

describe("own message styles", () => {
  test("the bar stands wholly left of the bubble, in room its row keeps at any width; on touch it sits over its edge", async () => {
    await open([said("w1", "u-walter", "Vi o alerta também", 9)]);
    const css = await appCss();
    const bar = row("w1").querySelector(".ac-msg__actions") as HTMLElement;
    const buttons = [...bar.querySelectorAll("button")];
    /** How far left of the bubble's left edge the bar ends, or null for one over the bubble. */
    const past = () => styleOf(bar, "right").match(/^calc\(100% \+ ([\d.]+)px\)$/)?.[1] ?? null;
    for (const width of [1280, 420]) {
      const undo = applyStyles(css, { width });
      const room = buttons.reduce((sum, b) => sum + Number.parseFloat(styleOf(b, "width")), Number(past()));
      expect(past()).not.toBeNull();
      expect(room).toBeGreaterThan(0);
      expect(Number.parseFloat(styleOf(row("w1"), "padding-left"))).toBeGreaterThanOrEqual(room);
      undo();
    }
    // A finger has no hover to bring the bar in with and a phone's row keeps less room beside it.
    for (const width of [1280, 420]) {
      const undo = applyStyles(css, { width, touch: true });
      expect(past()).toBeNull();
      undo();
    }
  });

  test("the time and the check under my words stay on screen, hovered, focused or with the menu open", async () => {
    await open([said("w1", "u-walter", "Vi o alerta também", 9)]);
    const unstyle = applyStyles(await appCss());
    const foot = row("w1").querySelector(".ac-msg__own-foot") as HTMLElement;
    const shown = () => seen(foot) && !/^0/.test(styleOf(foot, "opacity"));
    expect(shown()).toBe(true);
    const leave = hover(row("w1"));
    expect(shown()).toBe(true);
    act(() => (row("w1").querySelector(".ac-msg__actions button") as HTMLElement).focus());
    expect(shown()).toBe(true);
    row("w1").dataset.menuOpen = "true";
    expect(shown()).toBe(true);
    leave();
    unstyle();
  });

  test("every bar keeps Reagir first; only beside my bubble does the screen reverse it, and nowhere on touch", async () => {
    await open([said("j1", "u-joao", "Bom dia!", 10), said("w1", "u-walter", "Vi o alerta também", 9)]);
    const names = (id: string) =>
      within(row(id))
        .getAllByRole("button")
        .filter((b) => b.closest(".ac-msg__actions"))
        .map((b) => b.getAttribute("aria-label"));
    expect(names("w1")).toEqual(["Reagir", "Responder", "Mais ações da mensagem"]);
    expect(names("j1")).toEqual(["Reagir", "Responder", "Mais ações da mensagem"]);
    const css = await Bun.file(`${ROOT}packages/ui/src/styles/components.css`).text();
    const blocks = css.split(/\n@media /).map((b) => b.split("\n}\n")[0] ?? "");
    const reversing = blocks.filter((b) => /\.ac-msg--own[^{]*\.ac-msg__actions \{[^}]*row-reverse/.test(b));
    // The left-of-bubble block is the touch block's exact complement, so no pointer setup gets neither.
    expect(reversing.map((b) => b.split(" {")[0])).toEqual(["not ((hover: none) or (pointer: coarse))"]);
    expect(blocks.some((b) => b.startsWith("(hover: none), (pointer: coarse) {\n  .ac-msg--own"))).toBe(true);
  });
});

describe("code, tables and reactions on my bubble", () => {
  test("words and a code block in one message are one bubble, the code inside it", async () => {
    await open([
      said("j1", "u-joao", "Alguém olhou?", 9),
      said("w1", "u-walter", "Achei a consulta:\n\n```sql\ncreate index orders_idx on orders (created_at);\n```", 8),
    ]);
    const bubbles = row("w1").querySelectorAll(".ac-msg__text");
    expect(bubbles.length).toBe(1);
    expect(bubbles[0]?.querySelector("p")?.textContent).toBe("Achei a consulta:");
    expect(bubbles[0]?.querySelector(".code-card pre")?.textContent).toContain("create index");
    expect(row("w1").classList.contains("ac-msg--wide")).toBe(true);
  });

  test("the reactions' add button shows on touch screens, for everyone's rows; with a mouse, on hover", async () => {
    await open([
      said("j1", "u-joao", "Alguém olhou?", 9, {
        reactions: [{ reaction: "+1", count: 1, userIds: ["u-walter"] }] as Message["reactions"],
      }),
      said("w1", "u-walter", "Olhei agora", 8, {
        reactions: [{ reaction: "+1", count: 1, userIds: ["u-joao"] }] as Message["reactions"],
      }),
    ]);
    const css = await appCss();
    const add = (id: string) => styleOf(row(id).querySelector(".ac-reacts .ac-react--add") as HTMLElement, "opacity");
    for (const id of ["j1", "w1"]) {
      const mouse = applyStyles(css);
      expect(add(id)).toBe("0");
      const leave = hover(row(id));
      expect(add(id)).toBe("1");
      leave();
      mouse();
      const finger = applyStyles(css, { touch: true });
      expect(add(id)).toBe("1");
      finger();
    }
  });
});

describe("the bar hugs my message, a GIF or a picture too", () => {
  const GIF = { kind: "gif", provider: "giphy", id: "gif-party", title: "party cat", width: 498, height: 280 };
  /** What takes room in a row's body: its hidden head, the bar (which floats) and empty parts left out. */
  const taking = (el: HTMLElement) =>
    [...(el.querySelector(".ac-msg__body")?.children ?? [])]
      .filter((c) => !c.matches(".ac-visually-hidden, .ac-msg__actions") && c.childNodes.length > 0)
      .map((c) => c.className);

  test("my GIF's row holds the GIF and its time only, the bar beside them; someone else's row keeps its bar", async () => {
    await open([
      said("j1", "u-joao", "", 9, { meta: { media: GIF } }),
      said("w1", "u-walter", "nao ne amigao", 8),
      said("j2", "u-joao", "ok", 7),
      said("w2", "u-walter", "", 6, { meta: { media: GIF } }),
    ]);
    for (const id of ["w1", "w2"]) {
      // Off touch the bar stands at `right: calc(100% + 2px)` of the body: the body is the bubble's (or GIF's) width.
      expect(row(id).querySelector(".ac-msg__body > .ac-msg__actions")?.getAttribute("role")).toBe("toolbar");
    }
    expect(taking(row("w1"))).toEqual(["ac-msg__text", "ac-msg__own-foot"]);
    expect(taking(row("w2"))).toEqual(["ac-gif", "ac-msg__own-foot"]);
    expect((row("w2").querySelector(".ac-gif") as HTMLElement).style.getPropertyValue("--gif-w")).toBe("300px");
    // Someone else's GIF: their face and the bar on the row's right, as before.
    expect(row("j1").classList.contains("ac-msg--own")).toBe(false);
    expect(row("j1").querySelector(".ac-msg__avatar")).toBeTruthy();
    expect(row("j1").querySelector(".ac-msg__body > .ac-msg__actions")).toBeTruthy();
  });

  test("a GIF and a picture cap their width with a length, so a row sized to what it holds is no wider than they are", async () => {
    // A percentage (`min(100%, 300px)`) counts as no cap while a box sizes to its content: my row would take the
    // file's whole width (498px here) and its bar would stand that far left of a 300px GIF.
    const LENGTH = /^\d+px$/;
    const PNG = { id: "a-1", version: 1, title: "tela.png", name: "tela.png", contentType: "image/png", size: 3 };
    await open(
      [
        said("w1", "u-walter", "", 9, { meta: { media: GIF } }),
        said("j1", "u-joao", "ok", 8),
        said("w2", "u-walter", "", 7, { meta: { artifacts: [PNG] } }),
      ],
      // Its details still on their way: the message's own facts draw it.
      (api) => {
        api.artifacts.get = () => new Promise(() => {});
      },
    );
    const unstyle = applyStyles(await appCss("components/artifacts/attachment-tiles.css"));
    expect(styleOf(row("w1").querySelector(".ac-gif") as HTMLElement, "width")).toMatch(LENGTH);
    expect(styleOf(row("w2").querySelector(".artifact-tile") as HTMLElement, "width")).toMatch(LENGTH);
    unstyle();
  });
});

describe("a message I send keeps its size when the server has it", () => {
  /** Everything about a row that sets its size: its classes but the sending ones, its place in the run, its parts. */
  const shape = (el: HTMLElement) => ({
    row: [...el.classList].filter((c) => c !== "ac-msg--local" && c !== "ac-msg--pending").sort(),
    run: el.dataset.run,
    parts: [...(el.querySelector(".ac-msg__body")?.children ?? [])]
      .filter((c) => !c.matches(".ac-msg__actions") && c.childNodes.length > 0)
      .map((c) => c.className),
  });
  // By the message's own words: a row's hidden head also reads its day ("segunda-feira, 9 de novembro").
  const rowWith = (text: string) =>
    [...document.querySelectorAll<HTMLElement>("article")].find((a) =>
      a.querySelector(".ac-msg__text")?.textContent?.includes(text),
    ) as HTMLElement;

  test("sending and sent: the same row, the same parts, the time in the sending state's box; nothing scrolls", async () => {
    const state = comfortable(seedState({ messages: [said("j1", "u-joao", "Bom dia!", 10)] }));
    const api = createFakeApi(state);
    // Release each write explicitly. Two timers can fire in the same millisecond on a busy runner,
    // leaving the fake's random client ids to decide the order instead of the server's write times.
    const writeFirst = Promise.withResolvers<void>();
    const writeSecond = Promise.withResolvers<void>();
    const post = api.chat.post;
    const postedAt = Date.now();
    let sent = 0;
    api.chat.post = async (...args: Parameters<typeof post>) => {
      const index = sent++;
      await (index === 0 ? writeFirst : writeSecond).promise;
      const message = await post(...args);
      message.createdAt = new Date(postedAt + index).toISOString();
      return message;
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const composer = screen().getByRole("combobox", { name: /Mensagem para/ });
    // Two quick ones: the first is still on its way when the second goes (a run's first row and its last).
    for (const text of ["primeira", "segunda"]) {
      await act(async () => fireEvent.change(composer, { target: { value: text } }));
      await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
    }
    await settle(2);
    const [first, last] = [rowWith("primeira"), rowWith("segunda")];
    expect(sent).toBe(2);
    expect(last.classList.contains("ac-msg--pending")).toBe(true);
    const before = [shape(first), shape(last)];
    expect(before.map((s) => s.run)).toEqual(["start", "end"]);
    // The run's first row has no line under its bubble while it sends either (its state is read in its hidden head).
    expect(before[0]?.parts).toEqual(["ac-visually-hidden", "ac-msg__text"]);
    expect(first.querySelector(".ac-visually-hidden")?.textContent).toContain("enviando");
    expect(before[1]?.parts).toEqual(["ac-visually-hidden", "ac-msg__text", "ac-msg__own-foot"]);
    const foot = last.querySelector(".ac-msg__own-foot");
    expect(foot?.querySelector(".ac-msg__status")?.textContent).toContain("enviando");
    const list = screen().getByRole("region", { name: "Mensagens" });
    const scrolled: unknown[] = [];
    list.scrollTo = ((opts: ScrollToOptions) => scrolled.push(opts)) as typeof list.scrollTo;
    const top = list.scrollTop;
    await act(async () => writeFirst.resolve());
    await settle(4);
    expect(rowWith("primeira")).toBe(first);
    expect(rowWith("segunda")).toBe(last);
    expect(first.classList.contains("ac-msg--pending")).toBe(false);
    expect(last.classList.contains("ac-msg--pending")).toBe(true);
    expect([shape(first), shape(last)]).toEqual(before);
    await act(async () => writeSecond.resolve());
    await settle(4);
    expect(rowWith("primeira")).toBe(first);
    expect(rowWith("segunda")).toBe(last);
    expect(last.classList.contains("ac-msg--pending")).toBe(false);
    expect([shape(first), shape(last)]).toEqual(before);
    // The time took the sending state's place in the same box.
    expect(last.querySelector(".ac-msg__own-foot") === foot).toBe(true);
    expect(foot?.querySelector(".ac-msg__own-time")?.textContent).toMatch(/\d/);
    expect(scrolled).toEqual([]);
    expect(list.scrollTop).toBe(top);
  });
});
