import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { join } from "node:path";
import type { Message } from "@agenteschat/client";
import { markedPieces, markFaced, markInk } from "@agenteschat/client/lib/activity";
import { mentionsHandle } from "@agenteschat/client/lib/markdown";
import { apiProviderOf } from "@agenteschat/client/lib/providers";
import { splitAtNames, wordIndex } from "@agenteschat/client/lib/text";
import { Button, PixelSpinner } from "@agenteschat/ui";
import { applyStyles, hover, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { ActorWho, withAgentFace, withAgentFaces } from "@/components/AgentAvatar";
import { boldNames } from "@/components/WorkingLine";
import { appCss } from "./app-css";
import { declarations, topLevel } from "./built-css";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, renderPage, screen, settle } from "./render";

afterEach(() => cleanup());

const ROOT = join(import.meta.dir, "../../..");
const sheet = async (...paths: string[]) =>
  topLevel((await Promise.all(paths.map((p) => Bun.file(join(ROOT, p)).text()))).join("\n"));
const value = (css: string, selector: string, property: string) =>
  declarations(css, selector).findLast(([p]) => p === property)?.[1];

const row = (id: string) => document.querySelector(`article[data-message-id="${id}"]`) as HTMLElement;

describe("a message that mentions me", () => {
  test("its row is tinted and my chip stands out; a mention of someone else stays plain", async () => {
    const state = seedState();
    state.messages.push({
      id: "m-me",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: "u-joao" },
      body: "@walter pode revisar o PR? @ada já olhou",
      mentionedAgentIds: [ADA_ID],
      agentRunId: null,
      createdAt: new Date().toISOString(),
    } as Message);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    expect(row("m-me").classList.contains("ac-msg--mentions-me")).toBe(true);
    const chips = [...row("m-me").querySelectorAll(".ac-mention")].map((c) => [c.textContent, c.className]);
    expect(chips).toEqual([
      ["@Walter", "ac-mention ac-mention--me"],
      ["@Ada", "ac-mention ac-mention--agent"],
    ]);
    // Ada's chip carries her tone for both themes; a person's has none.
    const [walter, ada] = [...row("m-me").querySelectorAll<HTMLElement>(".ac-mention")];
    expect(walter?.style.getPropertyValue("--mention-bg")).toBe("");
    expect(ada?.style.getPropertyValue("--mention-bg")).toMatch(/^#[0-9a-f]{6}$/);
    expect(ada?.style.getPropertyValue("--mention-ink-dark")).toMatch(/^#[0-9a-f]{6}$/);
    // m-1 mentions only Ada.
    expect(row("m-1").classList.contains("ac-msg--mentions-me")).toBe(false);
  });

  test("the handle matches as the backend reads it: any case, never inside an email", () => {
    expect(mentionsHandle("oi @Walter, tudo bem?", "walter")).toBe(true);
    expect(mentionsHandle("mande para walter@acme.com", "walter")).toBe(false);
    expect(mentionsHandle("@walterx", "walter")).toBe(false);
  });

  test("only a mention of me tints a row: my own, one row like anyone's, gets no plate even under the pointer", async () => {
    const state = withChatPrefs(seedState(), { channelStyle: "left" });
    state.messages.push({
      id: "m-mine",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: "u-walter" },
      body: "@joao consegue olhar?",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date().toISOString(),
    } as Message);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const mine = row("m-mine");
    expect(mine.classList.contains("ac-msg--mentions-me")).toBe(false);
    expect(mine.dataset.own).toBe("true");
    const unstyle = applyStyles(await appCss());
    const plateUnder = (id: string) => {
      const leave = hover(row(id));
      const plate = styleOf(row(id), "background");
      leave();
      return plate;
    };
    expect(plateUnder("m-mine")).toMatch(/^none/);
    expect(plateUnder("m-1")).not.toMatch(/^none/);
    unstyle();
  });
});

describe("Fixar mensagem", () => {
  test("from the right click it pins through the pins API and says so; a pinned one offers Desafixar", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const pins: [string, string, string][] = [];
    api.pins = {
      list: async () => [],
      pin: async (_orgId, channelId, messageId) => {
        pins.push(["pin", channelId, messageId]);
        const m = state.messages.find((x) => x.id === messageId);
        if (m) m.pinned = true;
        return { messageId, channelId, pinnedBy: "u-walter", pinnedAt: new Date().toISOString() } as never;
      },
      unpin: async (_orgId, channelId, messageId) => {
        pins.push(["unpin", channelId, messageId]);
      },
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    await act(async () => fireEvent.contextMenu(row("m-1"), { clientX: 40, clientY: 60 }));
    await settle(2);
    await act(async () =>
      fireEvent.click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Fixar mensagem" })),
    );
    await settle(6);
    expect(pins).toEqual([["pin", ENG_ID, "m-1"]]);
    expect(document.body.textContent).toContain("Mensagem fixada.");
    await act(async () => fireEvent.contextMenu(row("m-1"), { clientX: 40, clientY: 60 }));
    await settle(2);
    await act(async () =>
      fireEvent.click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Desafixar mensagem" })),
    );
    await settle(4);
    expect(pins.at(-1)).toEqual(["unpin", ENG_ID, "m-1"]);
  });

  const menuNames = () =>
    within(screen().getByRole("menu"))
      .getAllByRole("menuitem")
      .map((i) => i.getAttribute("aria-label") ?? i.textContent);

  test("someone else's pin, live: the menu offers Desafixar, and Fixar again once it's unpinned", async () => {
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(6);
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(2);
    const push = (event: Record<string, unknown>) =>
      act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
    await push({
      type: "message.pinned",
      messageId: "m-1",
      threadId: null,
      pinnedByUserId: "u-joao",
      pinnedAt: new Date().toISOString(),
    });
    await settle(2);
    await act(async () => fireEvent.contextMenu(row("m-1"), { clientX: 40, clientY: 60 }));
    await settle(2);
    expect(menuNames()).toContain("Desafixar mensagem");
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await push({ type: "message.unpinned", messageId: "m-1" });
    await settle(2);
    await act(async () => fireEvent.contextMenu(row("m-1"), { clientX: 40, clientY: 60 }));
    await settle(2);
    expect(menuNames()).toContain("Fixar mensagem");
  });

  test("someone who can't post there gets no Fixar (the server would refuse it)", async () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) org.permissions = ["read"];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await act(async () => fireEvent.contextMenu(row("m-1"), { clientX: 40, clientY: 60 }));
    await settle(2);
    const names = menuNames();
    expect(names).toContain("Copiar link da mensagem");
    expect(names).not.toContain("Fixar mensagem");
  });
});

describe("right click in the browser", () => {
  const withLink = () => {
    const state = seedState();
    state.messages.push({
      id: "m-link",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: "u-joao" },
      body: "o doc está em https://example.com/doc e o trecho é `npm run build`",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date().toISOString(),
    } as Message);
    return state;
  };
  const rightClick = async (target: Element) => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 60 });
    await act(async () => void target.dispatchEvent(event));
    await settle(2);
    return event;
  };

  test("a link or code in a message keeps the browser's menu; the message's own space gets ours", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(withLink()) });
    await settle(8);
    const link = row("m-link").querySelector('a[href^="https://example.com"]') as HTMLElement;
    expect((await rightClick(link)).defaultPrevented).toBe(false);
    expect(screen().queryByRole("menu")).toBeNull();
    const code = row("m-link").querySelector("code") as HTMLElement;
    expect((await rightClick(code)).defaultPrevented).toBe(false);
    expect(screen().queryByRole("menu")).toBeNull();
    expect((await rightClick(row("m-link"))).defaultPrevented).toBe(true);
    expect(screen().getByRole("menu")).toBeTruthy();
  });

  test("on touch, a long press keeps selecting text: no menu", async () => {
    const real = window.matchMedia.bind(window);
    const media = spyOn(window, "matchMedia").mockImplementation((query: string) =>
      query === "(pointer: coarse)"
        ? ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList)
        : real(query),
    );
    try {
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
      await settle(8);
      expect((await rightClick(row("m-1"))).defaultPrevented).toBe(false);
      expect(screen().queryByRole("menu")).toBeNull();
    } finally {
      media.mockRestore();
    }
  });
});

describe("official provider logos", () => {
  const models = [
    { id: "claude-sonnet-5-5", label: "Sonnet", provider: "anthropic", available: true },
    { id: "gpt-5", label: "GPT-5", provider: "openai", available: false },
  ].map((m) => ({ ...m, inputUsdPerMTok: 1, outputUsdPerMTok: 1 }));

  test("whose API a model runs on; Automático, the one provider the workspace can use", () => {
    expect(apiProviderOf("gpt-5", models)).toBe("openai");
    expect(apiProviderOf("auto", models)).toBe("anthropic");
    expect(
      apiProviderOf(
        "auto",
        models.map((m) => ({ ...m, available: true })),
      ),
    ).toBeUndefined();
    expect(apiProviderOf("unknown", models)).toBeUndefined();
  });

  test("the DM header shows the API model's maker, not a generic brain", async () => {
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const brain = document.querySelector(".channel__brain") as HTMLElement;
    expect(brain.querySelector(".ac-brand")).toBeTruthy();
    expect(brain.textContent).toContain("Claude Sonnet 5.5");
  });

  test("the agent page's Pensa com shows the API model's maker", async () => {
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api: createFakeApi(seedState()) });
    await settle(10);
    const rows = [...document.querySelectorAll(".ac-setrow")] as HTMLElement[];
    const brain = rows.find((c) => c.textContent?.includes("Claude Sonnet 5.5"));
    expect(brain?.querySelector(".ac-setrow__lead .ac-brand")).toBeTruthy();
  });
});

describe("agent faces in a line of text", () => {
  test(".ac-who: a person's letters out of the flow, so the face's bottom is its baseline as an agent's canvas is", async () => {
    const css = await sheet("packages/ui/src/styles/components.css");
    expect(value(css, ".ac-who > .ac-avatar > :is(img, .ac-avatar__initials)", "position")).toBe("absolute");
    const letters = ".ac-who > .ac-avatar > .ac-avatar__initials";
    // Centred in the tile, still trimmed to their capitals by the tile's own rule.
    expect(value(css, letters, "margin")).toBe("auto");
    expect(value(css, letters, "height")).toBe("fit-content");
    expect(value(css, ".ac-avatar__initials", "text-box")).toBe("trim-both cap alphabetic");
    await renderPage(
      <p>
        <ActorWho actor={{ type: "person", id: "u-joao" }} name="João" /> e{" "}
        <ActorWho actor={{ type: "agent", id: ADA_ID }} name="Ada" />
      </p>,
      { api: createFakeApi(seedState()), org: true },
    );
    await settle(2);
    const [person, agent] = [...document.querySelectorAll<HTMLElement>("p .ac-who")];
    expect(person?.querySelector(".ac-avatar[data-kind='person'] .ac-avatar__initials")?.textContent).toBe("J");
    expect(person?.querySelector("b")?.textContent).toBe("João");
    expect(person?.hasAttribute("data-lead")).toBe(true);
    expect(agent?.querySelector(".ac-avatar--agent canvas")).not.toBeNull();
    expect(agent?.hasAttribute("data-lead")).toBe(false);
  });

  test(".ac-who: the face sits a word's space apart on both sides, none before it where it opens the line", async () => {
    const css = await sheet("packages/ui/src/styles/components.css");
    expect(value(css, ".ac-who > .ac-avatar", "margin-inline")).toBe("0.2em var(--who-gap, 0.4em)");
    expect(value(css, ".ac-who[data-lead] > .ac-avatar", "margin-inline-start")).toBe("0");
    await renderPage(
      <>
        <p>{withAgentFace("Você no controle · o Theo espera", "Theo")}</p>
        <p>{withAgentFace("Theo espera", "Theo")}</p>
      </>,
      { api: createFakeApi(seedState()), org: true },
    );
    await settle(2);
    const [mid, lead] = [...document.querySelectorAll("p .ac-who")];
    expect(mid?.hasAttribute("data-lead")).toBe(false);
    expect(lead?.hasAttribute("data-lead")).toBe(true);
  });

  test("the face goes before the name as a word, never inside another word", async () => {
    expect(wordIndex("Maximizando a janela · Max está abrindo", "Max")).toBe(23);
    expect(wordIndex("Anadia", "Ana")).toBe(-1);
    expect(wordIndex("Ana: pronto", "Ana")).toBe(0);
    await renderPage(<p>{withAgentFace("Maximizando a janela · Max está abrindo", "Max")}</p>, {
      api: createFakeApi(seedState()),
      org: true,
    });
    await settle(2);
    const line = document.querySelector("p") as HTMLElement;
    expect(line.firstChild?.textContent).toBe("Maximizando a janela · ");
    expect(line.querySelector(".ac-who b")?.textContent).toBe("Max");
  });
});

describe("the pinned bar under the channel header", () => {
  const pinOf = (messageId: string, pinnedAt: string) => {
    const message = seedState().messages.find((m) => m.id === messageId) as Message;
    return { messageId, channelId: ENG_ID, threadId: null, pinnedByUserId: "u-joao", pinnedAt, message };
  };
  const button = () => screen().getByRole("button", { name: /^Mensagens fixadas \(/ });

  test("the latest pin and the count, the list (face, words, time), a row goes to the message, Desafixar unpins; live", async () => {
    const api = createFakeApi(seedState());
    let pinned = [pinOf("m-2", "2026-11-01T10:05:00.000Z"), pinOf("m-1", "2026-11-01T10:00:00.000Z")];
    const unpinned: string[] = [];
    api.pins = {
      list: async () => pinned,
      pin: async () => ({}) as never,
      unpin: async (_orgId, _channelId, messageId) => {
        unpinned.push(messageId);
        pinned = pinned.filter((p) => p.messageId !== messageId);
      },
    };
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    expect(button().getAttribute("aria-label")).toBe("Mensagens fixadas (2)");
    expect(button().classList.contains("pinbar")).toBe(true);
    expect(button().querySelector(".pinbar__text b")?.textContent).toBe("Ada");
    expect(button().querySelector(".pinbar__text")?.textContent).toContain("Achei a causa");
    expect(button().querySelector(".ac-countchip")?.textContent).toBe("2");
    await act(async () => fireEvent.click(button()));
    await settle(2);
    const list = screen().getByRole("dialog", { name: "Mensagens fixadas em #eng" });
    const rows = [...list.querySelectorAll(".pins-pop__item")] as HTMLElement[];
    expect(rows.map((row) => row.querySelector(".thread-pop__name b")?.textContent)).toEqual(["Ada", "João"]);
    // A MediaRow: the face at 32px (no size class), the name and its time on one line, what it says under them; the ×
    // inside the row's card.
    expect(rows[0]?.querySelector(".thread-pop__row")?.classList.contains("ac-mediarow")).toBe(true);
    expect(rows[0]?.querySelector(".ac-avatar")?.className).not.toMatch(/ac-avatar--(xs|sm)/);
    expect(rows[0]?.querySelector("button[aria-label='Desafixar a mensagem de Ada']")?.parentElement).toBe(rows[0]);
    const css = await Bun.file(new URL("../src/components/threads/threads.css", import.meta.url).pathname).text();
    expect(css.split("\n.pins-pop__item:hover,")[1]?.split("}")[0]).toContain("background: var(--plate);");
    expect(rows[0]?.querySelector(".ac-mediarow__body.thread-pop__sub")?.textContent).toContain("Achei a causa");
    expect(rows[0]?.querySelector(".pins-pop__time")?.textContent).toBeTruthy();

    await act(async () => fireEvent.click(rows[1]?.querySelector(".thread-pop__row") as HTMLElement));
    await settle(2);
    expect(row("m-1").hasAttribute("data-message-focus")).toBe(true);

    await act(async () => fireEvent.click(button()));
    await settle(2);
    const again = screen().getByRole("dialog", { name: "Mensagens fixadas em #eng" });
    await act(async () => fireEvent.click(within(again).getByRole("button", { name: "Desafixar a mensagem de Ada" })));
    await settle(4);
    expect(unpinned).toEqual(["m-2"]);
    expect(button().getAttribute("aria-label")).toBe("Mensagens fixadas (1)");
    expect(button().querySelector(".pinbar__text b")?.textContent).toBe("João");
    expect(button().querySelector(".ac-countchip")).toBeNull();

    // Someone else pins one: the count follows the event.
    pinned = [pinOf("m-2", "2026-11-01T10:10:00.000Z"), ...pinned];
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: {
          type: "message.pinned",
          channelId: ENG_ID,
          messageId: "m-2",
          threadId: null,
          pinnedByUserId: "u-joao",
          pinnedAt: "2026-11-01T10:10:00.000Z",
        },
      }),
    );
    await settle(4);
    expect(button().getAttribute("aria-label")).toBe("Mensagens fixadas (2)");
  });

  test("nothing pinned: no bar", async () => {
    const api = createFakeApi(seedState());
    api.pins = { list: async () => [], pin: async () => ({}) as never, unpin: async () => {} };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    expect(screen().queryByRole("button", { name: /^Mensagens fixadas \(/ })).toBeNull();
    expect(document.querySelector(".pinbar")).toBeNull();
  });
});

describe("agent faces in more lines", () => {
  test("each name gets its face where it stands as a word, in order, whatever order they come in", () => {
    expect(splitAtNames("Atlas respondeu à pergunta da Ada", ["Ada", "Atlas"])).toEqual([
      1,
      " respondeu à pergunta da ",
      0,
    ]);
    expect(splitAtNames("Ninguém aqui", ["Ada"])).toEqual(["Ninguém aqui"]);
    // The same name twice: one face.
    expect(splitAtNames("Ada e Ada", ["Ada", "Ada"])).toEqual([0, " e Ada"]);
  });

  test("an answer line far from its question: a face before each agent", async () => {
    await renderPage(
      <p>
        {withAgentFaces("Atlas respondeu à pergunta da Ada", [
          { name: "Atlas", agentId: "a-atlas" },
          { name: "Ada", agentId: ADA_ID },
        ])}
      </p>,
      { api: createFakeApi(seedState()), org: true },
    );
    await settle(2);
    const names = [...document.querySelectorAll("p .ac-who")].map((w) => w.querySelector("b")?.textContent);
    expect(names).toEqual(["Atlas", "Ada"]);
    expect(document.querySelector("p")?.textContent).toBe("Atlas respondeu à pergunta da Ada");
  });

  test("a faced name draws the agent's face before it; other names stay in ink", async () => {
    const said = `${markFaced("Ada", ADA_ID)}: Achei a área`;
    expect(markedPieces(said)[0]).toEqual({ text: "Ada", bold: true, agentId: ADA_ID });
    expect(markedPieces(`${markInk("Theo")} e ${markInk("Iris")}`)).toEqual([
      { text: "Theo", bold: true },
      { text: " e ", bold: false },
      { text: "Iris", bold: true },
    ]);
    await renderPage(<p>{boldNames(said)}</p>, { api: createFakeApi(seedState()), org: true });
    await settle(2);
    expect(document.querySelector("p .ac-who b")?.textContent).toBe("Ada");
  });

  test("a toast that names an agent draws its face; a plain one stays plain", async () => {
    const r = await renderPage(<p />, { api: createFakeApi(seedState()) });
    await act(async () => {
      r.services.toasts.show({ text: "Devolvido à Ada.", who: { name: "Ada" } });
      r.services.toasts.show("Salvo");
    });
    const toasts = [...document.querySelectorAll(".ac-toast")] as HTMLElement[];
    expect(toasts.map((x) => x.textContent)).toEqual(["Devolvido à Ada.", "Salvo"]);
    expect(toasts[0]?.querySelector(".ac-who .ac-avatar--xs")).toBeTruthy();
    expect(toasts[0]?.querySelector(".ac-who b")?.textContent).toBe("Ada");
    expect(toasts[1]?.querySelector(".ac-who")).toBeNull();
  });
});

describe("what is written on a dark or agent-colored surface", () => {
  const dress = async () => applyStyles(await appCss("components/browser/browser.css"));
  const WHITE = /^(#fff|white|rgba\(255, 255, 255, [\d.]+\))$/;

  test("a ghost button keeps white ink at rest, under the pointer, held down, pressed and disabled, in both themes", async () => {
    const unstyle = await dress();
    for (const theme of ["light", "dark"]) {
      render(
        <div data-theme={theme} className="ac-on-dark">
          <Button variant="ghost">Assumir</Button>
          <Button variant="ghost" aria-pressed="true">
            Fixado
          </Button>
          <Button variant="ghost" disabled>
            Parar
          </Button>
        </div>,
      );
      const [ghost, pressed, disabled] = screen().getAllByRole("button") as [HTMLElement, HTMLElement, HTMLElement];
      const ink = () => styleOf(ghost, "color");
      const inks = [ink(), styleOf(pressed, "color"), styleOf(disabled, "color")];
      const plates = [styleOf(pressed, "background")];
      const leave = hover(ghost);
      inks.push(ink());
      plates.push(styleOf(ghost, "background"));
      ghost.setAttribute("data-pointer-down", "");
      inks.push(ink());
      plates.push(styleOf(ghost, "background"));
      leave();
      for (const said of [...inks, ...plates]) expect(said).toMatch(WHITE);
      cleanup();
    }
    unstyle();
  });

  test("an agent's face and name in the frame's live line keep the line's white, not the page's ink or a silhouette", async () => {
    const unstyle = await dress();
    const { container } = await renderPage(
      <div className="brw-mf" data-theme="light">
        <div className="brw-mf__top ac-on-dark">
          <span className="brw-mf__now">
            <span>{withAgentFace("Ada abriu o site", "Ada", ADA_ID)}</span>
            <span className="brw-mf__hist" role="tooltip">
              <ol>
                <li className="ac-iconline is-now">
                  <PixelSpinner size={14} />
                  <span>Abrindo o site</span>
                </li>
              </ol>
            </span>
          </span>
        </div>
      </div>,
      { api: createFakeApi(), org: true },
    );
    const name = container.querySelector(".ac-who > b") as HTMLElement;
    expect(styleOf(name, "color")).toMatch(WHITE);
    // Neither the face's canvas nor the spinner in the steps' list, on the page's own ground, is turned white.
    const whitened = (el: Element | null) => /invert/.test(styleOf(el as Element, "filter"));
    expect(whitened(container.querySelector(".ac-pixspin"))).toBe(false);
    for (let el: Element | null = container.querySelector(".ac-who .ac-avatar"); el; el = el.parentElement)
      expect(whitened(el)).toBe(false);
    for (const el of container.querySelectorAll(".ac-who *")) expect(whitened(el)).toBe(false);
    unstyle();
  });
});
